import { buildFindingsPrompt } from "@gladlog/analysis/src/analysis/buildFindingsPrompt";
// Deliberately bypassing the @gladlog/analysis barrel: index.ts drags the
// top-level awaits for spellNames (12MB) / talentIdMap (1.6MB) into main's
// module graph -- top-level await defeats tree-shaking, so main pays 13.6MB
// of disk reads + ~40MB of resident heap for nothing. deepDive is the only
// entry point that genuinely needs those two tables (via
// utils -> spellEffectData/talents), so its value import moved into
// deepenInner as an on-demand `await import`; only the type stays here.
import type {
  AuditDropInfo,
  DeepDivePack,
  DeepDiveResult,
} from "@gladlog/analysis/src/analysis/deepDive";
import { auditWithRepairs } from "@gladlog/analysis/src/analysis/findingRepair";
import {
  parseModelJsonArray,
  parseModelJsonObject,
} from "@gladlog/analysis/src/analysis/parseModelJson";
import {
  applySelfReview,
  buildSelfReviewPrompt,
  SELF_REVIEW_PROMPT_VERSION,
  type SelfReviewChange,
} from "@gladlog/analysis/src/analysis/selfReview";
import type {
  CandidateEvent,
  Finding,
  RawFinding,
} from "@gladlog/analysis/src/analysis/types";
import { recordProductionFailure } from "@gladlog/analysis/src/utils/productionDiagnostics";
import { randomUUID } from "crypto";
import {
  existsSync,
  mkdirSync,
  promises as fsp,
  readFileSync,
  renameSync,
  writeFileSync,
} from "fs";
import { basename, join } from "path";

import {
  AI_BACKENDS,
  type AiBackendCommands,
  type AiModelSelection,
  isCliAiBackend,
  isKnownModel,
  resolveAiModel,
} from "../shared/aiModels";
import {
  type AnalysisCacheDocV2,
  analysisCachePath,
  type AnalysisSlot,
  resolveActiveSlot,
  slotKeyOf,
  splitSlotKey,
  toSlottedDoc,
  upsertSlot,
} from "../shared/analysisCache";
import {
  type AnalysisFallbackReason,
  countsForLearning,
} from "../shared/analysisFallback";
import {
  type AnalysisStageEvent,
  type AnalysisStep,
  withStep,
} from "../shared/analysisStage";
import { deepDiveDue } from "../shared/deepDiveDue";
import { findingKey } from "../shared/findingKey";
import type { Language } from "../shared/i18n/index";
import { citedEvents } from "../shared/matchRecord";
import {
  pageFindings,
  pageFlagKey,
  pageFlags,
  usableFindings,
} from "../shared/pageFinding";
import type { AnalysisInput, BatchRun } from "../shared/protocol";
import {
  type AiBackend,
  type AnthropicLike,
  buildCoachSystemPrompt,
  PROMPT_VERSION,
  resolveAiClient,
} from "./ai";
import { API_MAX_TOKENS } from "./aiBudgets";
import { recordAiDebug } from "./aiDebugLog";
import { aiErrorDetail, publicAiError } from "./aiErrors";
import {
  aiQuitting,
  byClick,
  freeToAsk,
  type Permit,
  withPermit,
} from "./aiQuit";
import {
  BATCH_WAIT_MS,
  type BatchOwnership,
  createBatchOwnership,
} from "./batchOwnership";
import { asAiJob, cliCallsEnding, type ICliStop } from "./localAiBackends";
import { updateMatchRecord, writeMatchAudit } from "./matchRecord";
import { quietEmit } from "./page";
import { replyOf } from "./replyOf";

export type AnalysisResult = {
  findings: Finding[];
  dropped: number;
  hadNarration: boolean;
  /** Why there is no narration (when hadNarration=false and the audit dropped
   * nothing): one of the deterministic fallbacks, or `empty-reply` — the model
   * ran and returned an empty array. Older caches lack this field. */
  fallbackReason?: AnalysisFallbackReason;
  /** Deep-dive round already ran (regardless of how many it produced);
   * renderer uses it to guard against re-triggering. */
  deepened?: boolean;
  /** DIVE_AUDIT when every `deepDive` in `findings` was written by a deep-dive
   * round. Absent (older files): one may be the first reply's own, so none is
   * shown. */
  diveAudit?: number;
  /** coach chat (2026-08-02 spec): session id captured by a CLI-backend
   * analysis call, used to resume the chat. Absent for API backends, for a
   * failed capture, and for deterministic fallback results. When the AI
   * self-review succeeded it is the review call's session (its last reply is
   * the version the player sees; user 2026-10-15), else the first round's. */
  sessionId?: string;
  /** Only the accepted edit, so offline replay can repeat the same audit. */
  repairSentence?: string;
  /** AI self-review (setting `aiSelfReview`, default off). Absent = the run
   * had self-review off; present = it was on. Part of the cache identity, see
   * selfReviewMatches. */
  selfReview?: SelfReviewRecord;
};

const DIVE_AUDIT = 1;

/** What the page gets of a stored result: every field here is audited text, a
 * number or a fixed word (category and severity: pageFindings). */
export type PageAnalysisResult = Omit<
  AnalysisResult,
  "repairSentence" | "selfReview" | "diveAudit" | "sessionId"
> & {
  selfReview?: Pick<SelfReviewRecord, "version" | "status" | "original">;
};

/**
 * The only way a result leaves main (codex review of f4f91c325, A4). The
 * self-review's change log and the reasons a finding was put back quote text
 * the audit never passed; they stay in the cache file for offline replay.
 * Fields are listed one by one: a new one does not cross until added here.
 */
function forPage(r: AnalysisResult): PageAnalysisResult {
  const { dropped, hadNarration } = r;
  return {
    findings: pageFindings(r.findings, r.diveAudit === DIVE_AUDIT),
    dropped,
    hadNarration,
    ...(r.fallbackReason ? { fallbackReason: r.fallbackReason } : {}),
    ...(r.deepened ? { deepened: true } : {}),
    ...(r.selfReview
      ? {
          selfReview: {
            version: r.selfReview.version,
            status: r.selfReview.status,
            ...(r.selfReview.original
              ? { original: pageFindings(r.selfReview.original) }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * A cached result as the read side hands it out: the page's part of the stored
 * AnalysisResult plus the language it was generated in (spec §6.13). `contentLang` is never
 * persisted -- it is derived from the cache file's name
 * (contentLangOfCacheFile), so it cannot disagree with where the result lives.
 */
export type CachedAnalysisResult = PageAnalysisResult & {
  contentLang: Language;
};

/**
 * A first-round reply holds the five fields the prompt asks for and nothing
 * else. The audit checks title, explanation and the cited ids, and passes any
 * other property along: a `deepDive` in the reply was shown as an audited deep
 * dive (codex review of f4f91c325, A2). Only deepenInner adds one.
 * An entry that is not an object keeps its place, for the audit to drop.
 */
function declaredFields(reply: readonly unknown[]): RawFinding[] {
  return reply.map((entry) => {
    const f = (entry ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    return {
      eventIds: Array.isArray(f.eventIds)
        ? f.eventIds.filter((id) => typeof id === "string")
        : undefined,
      severity: text(f.severity),
      category: text(f.category),
      title: text(f.title),
      explanation: text(f.explanation),
    } as RawFinding;
  });
}

export type SelfReviewRecord = {
  /** SELF_REVIEW_PROMPT_VERSION the run used. */
  version: number;
  /** reviewed = the shown findings are the reviewed ones; failed = the review
   * call errored / timed out / returned invalid JSON or broke the contract,
   * the shown findings are the first round's ("not reviewed"); skipped =
   * nothing to review (deterministic fallback or an empty reply). */
  status: "reviewed" | "failed" | "skipped";
  /** reviewed: the audited first-round findings as they were before review. */
  original?: Finding[];
  /** reviewed: the reviewer's own change log (unverified, for debugging). */
  changes?: SelfReviewChange[];
  /** reviewed: findings put back as they were after a per-finding check. */
  reverted?: Array<{ index: number; reason: string }>;
  /** failed: why. */
  failure?: string;
};

/** Overall deadline of the self-review call. The local CLI backends already
 * die at their own 300 s (localAiBackends TIMEOUT_MS); this gives the API
 * backends the same bound. */
const SELF_REVIEW_TIMEOUT_MS = 300_000;

/**
 * Single-source cache-identity predicate for the self-review setting: with it
 * off only a result that never had a review counts (every cache written
 * before the feature stays valid); with it on only a result written with it
 * on, by the current SELF_REVIEW_PROMPT_VERSION. So toggling the setting never
 * shows a result of the other kind.
 */
export function selfReviewMatches(
  result: AnalysisResult | null | undefined,
  selfReviewOn: boolean,
): boolean {
  const r = result?.selfReview;
  return selfReviewOn
    ? r?.version === SELF_REVIEW_PROMPT_VERSION
    : r === undefined;
}
/**
 * Single-source predicate: "which slot should we be reading", derived from
 * settings. getCached/getState use it as the legacySlotKey when lazily
 * migrating old files; it must be computed the same way as the backend/model
 * that resolveAiClient/resolveAiModel actually use (otherwise the read-side
 * and write-side default slot keys silently diverge).
 */
function currentSlotKey(settings: {
  aiBackend?: AiBackend | null;
  aiModels?: AiModelSelection | null;
}): string {
  return slotKeyOf(settings.aiBackend ?? "anthropic", resolveAiModel(settings));
}

/**
 * Read the named slot, or (when slotKey is omitted) the currently active one.
 * Never indexes doc.slots directly -- it reuses resolveActiveSlot as the
 * single judgment: to read a different slot, temporarily swap lastSlotKey for
 * the target key and feed that in, so the actual field access on doc.slots
 * stays in exactly one place, analysisCache.ts (analysisCache.test.ts already
 * uses this pattern).
 */
function resolveSlot<T>(
  doc: AnalysisCacheDocV2<T> | null,
  slotKey?: string,
): AnalysisSlot<T> | null {
  if (!doc) return null;
  return resolveActiveSlot(slotKey ? { ...doc, lastSlotKey: slotKey } : doc);
}

/**
 * Language a cache file's content was generated in, from its name alone (spec
 * §6.13): `analysis-v2.zh.json` is zh; `analysis-v2.en.json` and the legacy
 * unkeyed `analysis-v2.json` are en (the legacy file predates the language
 * system prompt, so the model answered in English -- the same convention
 * slottedDocCandidatePaths uses). Accepts a bare name or a full path.
 */
export function contentLangOfCacheFile(fileName: string): Language {
  return basename(fileName) === "analysis-v2.zh.json" ? "zh" : "en";
}

/** One parsed cache file: the v2 doc, the language its name says, and the
 * path it was read from (deepen compares it with the writable cache path). */
type SlottedRead = {
  doc: AnalysisCacheDocV2<AnalysisResult>;
  contentLang: Language;
  path: string;
};

/** Parse each existing file of `paths`, in order, into the v2 shape, tagged
 * with the language its name says. Missing and corrupt files are skipped.
 * Lazy: a caller that stops at the first file passing its check reads no
 * further. */
function* readSlottedDocs(
  paths: string[],
  legacySlotKey: string,
): Generator<SlottedRead> {
  for (const fp of paths) {
    if (!existsSync(fp)) continue;
    let doc: AnalysisCacheDocV2<AnalysisResult> | null = null;
    try {
      doc = toSlottedDoc<AnalysisResult>(
        JSON.parse(readFileSync(fp, "utf-8")),
        legacySlotKey,
      );
    } catch {
      doc = null;
    }
    if (doc) yield { doc, contentLang: contentLangOfCacheFile(fp), path: fp };
  }
}

/**
 * Shared read-side entry point for getCached/getState: locate the file
 * (language-keyed + en-only legacy fallback, same source as the write-side
 * analysisCachePath), parse it, and normalize to the v2 shape via
 * toSlottedDoc. legacySlotKey is currentSlotKey(settings) -- an old v1 file
 * has no record of which backend/model produced it, so the best we can do is
 * book it under "whatever the current settings select".
 *
 * Other-language fallback (spec §6.13): only for the unkeyed read (the
 * active slot, what getState / a plain getCached show) and only when the
 * current language's files give no hit (currentSlot, with the self-review
 * gate) does it read the other language's files, and only to display them --
 * nothing here ever writes. A keyed read (`slotKey`, the slot tabs) never
 * falls back: the tabs list the current language's doc, so a stale tab there
 * must read as stale (the panel's placeholder), not be answered with the
 * other language's same-named slot. When neither hits, the current
 * language's doc (if any, e.g. one whose slots are all stale) is returned so
 * getState can still list its slots.
 */
function readSlottedDoc(
  matchesDir: string,
  matchId: string,
  settings: {
    language?: Language | null;
    aiBackend?: AiBackend | null;
    aiModels?: AiModelSelection | null;
    aiSelfReview?: boolean;
  },
  slotKey?: string,
): SlottedRead | null {
  const lang: Language = settings.language ?? "zh";
  const legacySlotKey = currentSlotKey(settings);
  const selfReviewOn = settings.aiSelfReview === true;
  // A candidate counts only when it passes the same hit test getCached
  // applies (codex A#6): a stale analysis-v2.en.json must not hide a valid
  // legacy analysis-v2.json behind it.
  const passes = (
    r: { doc: AnalysisCacheDocV2<AnalysisResult> },
    key?: string,
  ): boolean => Boolean(currentSlot(r.doc, key, selfReviewOn)?.result);
  let firstOwn: SlottedRead | null = null;
  for (const r of readSlottedDocs(
    slottedDocCandidatePaths(matchesDir, matchId, lang),
    legacySlotKey,
  )) {
    firstOwn ??= r;
    if (passes(r, slotKey)) return r;
  }
  // Keyed reads stay within the current language (see above).
  if (slotKey !== undefined) return firstOwn;
  for (const r of readSlottedDocs(
    slottedDocCandidatePaths(matchesDir, matchId, lang === "zh" ? "en" : "zh"),
    legacySlotKey,
  ))
    if (passes(r)) return r;
  return firstOwn;
}

/**
 * Single-source file predicate for "which cache file does a read for `lang`
 * accept", in preference order: the language-keyed file, then -- for English
 * only -- the legacy `analysis-v2.json`. Compatibility: caches written before
 * the language-keyed filenames had no system prompt, so their output is
 * actually English; a Chinese request treats them as a miss (regenerate).
 * readSlottedDoc (sync, per-match) and listAnalyzed (async, whole-library
 * scan) both consume this list, so the batch "already analyzed" predicate
 * cannot drift from what the panel's getCached would hit.
 */
function slottedDocCandidatePaths(
  matchesDir: string,
  matchId: string,
  lang: Language,
): string[] {
  const paths = [analysisCachePath(matchesDir, matchId, lang)];
  if (lang === "en") paths.push(join(matchesDir, matchId, "analysis-v2.json"));
  return paths;
}

/**
 * Single-source hit predicate: the slot resolveSlot picks (the active one
 * unless slotKey names another), and only if it was produced by the current
 * PROMPT_VERSION. Shared by getCached and the whole-library scan. With
 * `selfReviewOn` given, the slot must also match the self-review setting
 * (selfReviewMatches) — getCached / listAnalyzed / getState pass it; the
 * cross-match views (aggregate, notebook) don't, so toggling the setting does
 * not empty them.
 */
function currentSlot(
  doc: AnalysisCacheDocV2<AnalysisResult> | null,
  slotKey?: string,
  selfReviewOn?: boolean,
): AnalysisSlot<AnalysisResult> | null {
  const slot = resolveSlot(doc, slotKey);
  if (!slot || slot.promptVersion !== PROMPT_VERSION) return null;
  if (
    selfReviewOn !== undefined &&
    !selfReviewMatches(slot.result, selfReviewOn)
  )
    return null;
  return slot;
}

/** Whether two finding lists are the same content (deepen's "these are the
 * findings this slot supplied" test). Both sides come from the same JSON
 * (disk, or the IPC copy of it), so a serialised comparison is exact. A list
 * the page sent back is compared with the stored one's pageFindings. */
function sameFindings(a: readonly Finding[], b: readonly Finding[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Bounded-concurrency map: at most `limit` calls in flight, results indexed
 * by input position (never by completion order). Every await inside is a
 * point where the main process yields to IPC / rendering, which is the whole
 * reason the library scans below are async.
 */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return out;
}

/** In-flight file reads for the whole-library scans. */
const SCAN_CONCURRENCY = 8;

/** The part of a finding the cross-match views read (aggregate / notebook,
 * findingKey). The scan keeps only this, so its memo does not hold every
 * match's whole result in memory. */
type ScannedFinding = Pick<Finding, "category" | "title" | "severity"> & {
  explanation?: string;
  eventIds?: string[];
  flagKey?: string;
};

type AnalyzedMatchDir = {
  /** Directory name under matchesDir (the round id for shuffle rounds). */
  dir: string;
  /** The active slot, already checked against PROMPT_VERSION, reduced to
   * what the whole-library views read. */
  slot: { createdAt: number; result: { findings: ScannedFinding[] } };
  /** Language the slot was generated in (contentLangOfCacheFile of the file
   * that was read). */
  contentLang: Language;
  /** findingFlags.json, `{}` when absent or unreadable. */
  flags: Record<string, string>;
  /** meta.json — for a shuffle's round 2+ the lobby's, with `id` set to
   * this directory — null when absent or unreadable. */
  meta: {
    id?: string;
    startTime?: number;
    zoneId?: string;
    result?: string;
    bracket?: string;
    playerName?: string;
    /** A shuffle round: its lobby's storage id and its index in the lobby. */
    lobbyId?: string;
    roundIndex?: number;
  } | null;
};

/** A shuffle round, as MatchStore.roundLobbyMap reports it. */
type ShuffleRoundRef = {
  lobbyId: string;
  index: number;
  startTime: number | null;
  win: boolean | null;
};

/**
 * The one whole-library scan behind aggregate / notebook / listAnalyzed:
 * every match directory under matchesDir (skipping `.`/`_` entries), the
 * first cache file from `candidates(dir)` that parses (toSlottedDoc) with its
 * active slot at the current PROMPT_VERSION -- a stale or corrupt earlier
 * candidate does not hide a valid later one -- plus the sidecar flags and
 * meta.
 *
 * Fully async with bounded concurrency: the previous per-method loops did
 * readdirSync + existsSync + readFileSync + JSON.parse for every directory
 * with no await inside, so a library of a few hundred matches froze the main
 * process for the whole call (same class as the rebuildIndex freeze in
 * matchStore.ts). Output order is the readdir order; a directory with no
 * candidate file, a stale or unparsable cache is simply absent.
 *
 * Memoised per directory (T574, GH #226.3): the stats page and its notebook
 * re-ran this scan on every entry, reading and parsing every analysis file
 * (~150 ms at 1,100 analysed matches). A directory's row is kept with the
 * stat signature of every file that decided it -- each candidate tried up to
 * the chosen one (a missing or failing earlier candidate can become the
 * chosen one), findingFlags.json, meta.json and the lobby's meta.json -- and
 * is reused only while every signature is unchanged and the inputs (candidate
 * paths, slot key, self-review switch, round ref) are the same. So an
 * analysis write, a flag change, a meta rewrite by MatchStore (store, index
 * rebuild), a deleted or a new match, a language switch (other candidate
 * paths) and a new PROMPT_VERSION (a new process) all re-read, with no
 * writer having to announce itself. The signature is taken before the read,
 * so a write racing the read is seen by the next scan.
 */
async function readAnalyzedMatchDirs(
  matchesDir: string,
  candidates: (dir: string) => string[],
  legacySlotKey: string,
  selfReviewOn?: boolean,
  roundLobby?: Map<string, ShuffleRoundRef>,
  memo?: ScanMemo,
): Promise<AnalyzedMatchDir[]> {
  let dirs: string[] = [];
  try {
    dirs = (await fsp.readdir(matchesDir)).filter(
      (d) => !d.startsWith(".") && !d.startsWith("_"),
    );
  } catch {
    memo?.clear();
    return [];
  }
  const rows = await mapLimit(
    dirs,
    SCAN_CONCURRENCY,
    async (dir): Promise<AnalyzedMatchDir | null> => {
      const round = roundLobby?.get(dir);
      const paths = candidates(dir);
      const key = JSON.stringify([
        paths,
        legacySlotKey,
        selfReviewOn ?? null,
        round ?? null,
      ]);
      const kept = memo?.get(dir);
      if (kept && kept.key === key) {
        const now = await Promise.all(kept.sigs.map(([p]) => fileSig(p)));
        if (now.every((sig, i) => sig === kept.sigs[i]![1])) return kept.row;
      }
      const sigs: Array<[string, FileSig]> = [];
      // A row is kept only when every file it read is settled: an I/O error
      // (EBUSY / EPERM while another process holds the file) is not a
      // property of the file's content, and a file modified within
      // RACY_WINDOW_NS of this scan can be rewritten again inside one
      // timestamp tick (1 s on HFS+, 2 s on FAT) with the same size, which
      // its signature would not show (git's "racily clean" rule). Such a row
      // is returned but re-read next time.
      let keep = true;
      const scanNs = BigInt(Date.now()) * 1_000_000n;
      const readJson = async (path: string): Promise<unknown> => {
        const st = await fileStat(path);
        const sig = st ? sigOfStat(st) : MISSING_FILE;
        sigs.push([path, sig]);
        if (!st) throw new Error(`missing ${path}`);
        if (scanNs - st.mtimeNs < RACY_WINDOW_NS) keep = false;
        let text: string;
        try {
          text = await fsp.readFile(path, "utf-8");
        } catch (e) {
          keep = false;
          throw e;
        }
        return JSON.parse(text);
      };
      const row = await readAnalyzedMatchDir(
        matchesDir,
        dir,
        paths,
        legacySlotKey,
        selfReviewOn,
        round,
        readJson,
      );
      if (keep) memo?.set(dir, { key, sigs, row });
      else memo?.delete(dir);
      return row;
    },
  );
  if (memo) {
    const present = new Set(dirs);
    for (const dir of [...memo.keys()]) if (!present.has(dir)) memo.delete(dir);
  }
  return rows.filter((r): r is AnalyzedMatchDir => r !== null);
}

/** A file's identity for the scan memo: MISSING_FILE, or its change time,
 * modification time (both ns), size and inode. Every writer here replaces
 * the file (tmp + rename: a new inode) or rewrites it (new mtime / ctime). */
type FileSig = string;
const MISSING_FILE: FileSig = "-";
/** Files modified this recently (ns) are not memoised (see the scan). */
const RACY_WINDOW_NS = 3_000_000_000n;
type FileStat = Awaited<ReturnType<typeof statBig>>;
const statBig = (path: string) => fsp.stat(path, { bigint: true });
async function fileStat(path: string): Promise<FileStat | null> {
  try {
    return await statBig(path);
  } catch {
    return null;
  }
}
const sigOfStat = (s: FileStat): FileSig =>
  `${s.ctimeNs}:${s.mtimeNs}:${s.size}:${s.ino}`;
async function fileSig(path: string): Promise<FileSig> {
  const s = await fileStat(path);
  return s ? sigOfStat(s) : MISSING_FILE;
}

/** readAnalyzedMatchDirs' per-directory memo, one per scan kind (a service
 * owns it): the row, the inputs it was computed for, and the signature of
 * every file it read, in read order. */
type ScanMemo = Map<
  string,
  { key: string; sigs: Array<[string, FileSig]>; row: AnalyzedMatchDir | null }
>;

/** One directory of readAnalyzedMatchDirs, read through `readJson` (which
 * records each file's signature and throws on a missing file). */
async function readAnalyzedMatchDir(
  matchesDir: string,
  dir: string,
  paths: string[],
  legacySlotKey: string,
  selfReviewOn: boolean | undefined,
  round: ShuffleRoundRef | undefined,
  readJson: (path: string) => Promise<unknown>,
): Promise<AnalyzedMatchDir | null> {
  // The first candidate whose active slot passes (codex A#6): a stale or
  // corrupt file earlier in the list must not hide a valid one after it.
  // "Passes" includes a stored result (codex F2#8), the same test
  // getCached / readSlottedDoc apply: a current-version slot with
  // `result: null` is skipped like a stale one.
  let file: string | undefined;
  let slot: AnalysisSlot<AnalysisResult> | null = null;
  for (const f of paths) {
    try {
      const found = currentSlot(
        toSlottedDoc<AnalysisResult>(await readJson(f), legacySlotKey),
        undefined,
        selfReviewOn,
      );
      if (found?.result) {
        file = f;
        slot = found;
        break;
      }
    } catch {
      /* missing or corrupt: try the next candidate */
    }
  }
  if (!file || !slot) return null;
  try {
    const base = join(matchesDir, dir);
    let flags: Record<string, string> = {};
    try {
      flags = pageFlags(
        (await readJson(join(base, "findingFlags.json"))) as Record<
          string,
          string
        >,
      );
    } catch {
      /* no flags */
    }
    let meta: AnalyzedMatchDir["meta"] = null;
    try {
      meta = (await readJson(
        join(base, "meta.json"),
      )) as AnalyzedMatchDir["meta"];
    } catch {
      /* no meta: callers fall back to the directory name */
    }
    // A shuffle round (GH #255 M4): rounds 2+ have no meta.json of their
    // own — read the lobby's (stored under round 1's id) — and every
    // round, round 1 included, takes its own start time and outcome: the
    // lobby meta carries the lobby's start and overall result. The id
    // stays this directory (flags are keyed there); `lobbyId` +
    // `roundIndex` are what opens the round.
    if (round) {
      if (!meta) {
        try {
          meta = (await readJson(
            join(matchesDir, round.lobbyId, "meta.json"),
          )) as NonNullable<AnalyzedMatchDir["meta"]>;
        } catch {
          /* lobby meta unreadable: the round's own facts below still hold */
        }
      }
      const { result: _lobbyResult, ...rest } = meta ?? {};
      meta = {
        ...rest,
        id: dir,
        ...(round.startTime != null ? { startTime: round.startTime } : {}),
        ...(round.win != null ? { result: round.win ? "Win" : "Lose" } : {}),
        lobbyId: round.lobbyId,
        roundIndex: round.index,
      };
    }
    // Without the deep dives (not read here). A damaged entry goes alone: it
    // must not drop the whole directory from the scan.
    const findings: ScannedFinding[] = pageFindings(slot.result.findings);
    return {
      dir,
      slot: { createdAt: slot.createdAt, result: { findings } },
      contentLang: contentLangOfCacheFile(file),
      flags,
      meta,
    };
  } catch {
    /* skip corrupt files */
    return null;
  }
}

/**
 * Candidate cache files for the cross-match views (aggregate / notebook):
 * when both language caches exist take one, preferring the current lang, so
 * nothing is double-counted; the legacy unkeyed file is the last resort.
 */
function crossMatchCandidatePaths(
  matchesDir: string,
  dir: string,
  lang: Language,
): string[] {
  const base = join(matchesDir, dir);
  return [
    join(base, `analysis-v2.${lang}.json`),
    join(base, `analysis-v2.${lang === "zh" ? "en" : "zh"}.json`),
    join(base, "analysis-v2.json"),
  ];
}

export type DeepenInput = {
  matchId: string;
  findings: Finding[];
  packs: DeepDivePack[];
  spec: string;
  ownerName?: string;
  /** Language `findings` were generated in (the caller's
   * CachedAnalysisResult.contentLang). deepenInner refuses a mismatch with
   * the language it pins (spec §6.13): it writes into that language's cache,
   * and must never merge the other language's findings into it. Required:
   * a call without it is refused too (it could carry either language). */
  contentLang: Language;
};
type WindowAnalyzeInput = {
  matchId: string;
  fromS: number;
  toS: number;
  pack: DeepDivePack;
  kind: "survival" | "offensive";
  spec: string;
  ownerName?: string;
  /** Language the pack's chip labels were built in (the renderer's UI
   * language at request time). analyzeWindow refuses a mismatch with the
   * language it pins (spec §6.13, same guard as DeepenInput.contentLang): the
   * entries would land in that language's cache carrying the other
   * language's chips. Required: a call without it is refused too. */
  contentLang: Language;
  /**
   * Review-round fix (#21 item11 addendum): an explicit retry must bypass
   * the cache and hit the model again -- it must not be swallowed by the
   * "same window" cache read. The cache exists so that re-selecting the same
   * window doesn't cost another model call, not so that it can eat a retry
   * the user deliberately clicked. This only affects the cache read (the hit
   * test); the write still happens, under the same windowKey/promptVersion
   * judgment, and the new result overwrites the old one (whether that was
   * "ok" or "empty").
   */
  force?: boolean;
};
/** One deep-dive entry inside a window-analysis "ok" result (window-multi-finding
 * Task 2): `title` is `null` when the model omitted it or the entry came from a
 * pre-Task-2 code path — window mode's auditDeepDives always sets it for a
 * fresh entry, but the type stays nullable rather than required so the
 * renderer's "null → don't render the heading row" branch has a real case to
 * handle instead of an unreachable one. */
type WindowAnalyzeEntry = {
  title: string | null;
  text: string;
  chips: DeepDiveResult["chips"];
};
type WindowAnalyzeResult =
  | {
      status: "ok";
      /** Up to 4 entries (auditDeepDives' window-mode cap), audited and ordered
       * independently — see auditDeepDives' `mode: "window"` doc comment. */
      entries: WindowAnalyzeEntry[];
      fromCache: boolean;
    }
  | { status: "audit-empty" } // nothing in the model output passed the audit (or it was empty) -> UI offers retry
  | { status: "no-client" } // no AI configured -> UI points at settings
  | { status: "busy" } // same match + same window already in flight (idempotency guard)
  | { status: "error" }; // network/stream failure (kept separate from audit-empty: that one is "the model answered but failed the audit", this one is "it never answered")

/** Cap on the window-analysis cache (#16): beyond it, evict the oldest by
 * `at` (write timestamp) to prevent unbounded growth over a long session
 * (a single match can have arbitrarily many windows selected). */
const WINDOW_CACHE_MAX = 20;

type WindowCacheEntry = {
  fromS: number;
  toS: number;
  /**
   * #21 item11: the model honestly returning an empty result (nothing passed
   * the audit) is also a terminal state and is worth caching -- an omitted
   * field means "ok" (backward compatible with entries written before this
   * upgrade). When "empty", `entries` is absent; reopening the same window
   * replays audit-empty straight from the cache instead of paying for another
   * model call.
   */
  status?: "ok" | "empty";
  /** Window-multi-finding Task 2: was a single `text`/`chips` pair, now a list
   * (up to 4, see auditDeepDives' `mode: "window"`). Old on-disk entries never
   * have this field -- they carry the pre-Task-2 `text`/`chips` shape instead
   * -- but PROMPT_VERSION 18 makes every one of them miss on read (see the
   * version-stamp check in analyzeWindow), so no migration code reads that old
   * shape back; it is simply never hit again and ages out via the LRU. */
  entries?: WindowAnalyzeEntry[];
  at: number;
  /** Important audit fix (#16, missing version stamp): stamped at write time so a later
   * PROMPT_VERSION bump doesn't let a stale entry serve forever. Stamped
   * per-entry (not per-file) because one windowAnalysis.<lang>.json holds
   * many independent windows — file-level stamping would nuke every entry
   * in the file on any bump instead of just letting the touched ones churn
   * naturally, which is needlessly destructive for a file that's already
   * an LRU of unrelated windows. `windowKey` already carries `backend:model`
   * (see analyzeWindow), so both cache-invalidation judgments — version drift
   * and backend/model switch — are already covered by the existing key
   * discipline; the empty-terminal-state entry reuses that same windowKey
   * unchanged, no new discipline needed. */
  promptVersion: number;
};

/**
 * Read-modify-write of the window cache (LRU eviction + atomic tmp+rename
 * replace). #21 item11 pulled this out of analyzeWindow's success branch so
 * the audit-empty terminal state can reuse the same logic instead of a copy
 * -- both call sites must "re-read the newest snapshot, then upsert" to avoid
 * cross-window lost updates (see the existing comment inside analyzeWindow
 * below).
 */
function upsertWindowCache(
  matchesDir: string,
  matchId: string,
  path: string,
  windowKey: string,
  entry: WindowCacheEntry,
): void {
  let latest: Record<string, WindowCacheEntry> = {};
  try {
    latest = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    /* first write, or the file was cleared */
  }
  latest[windowKey] = entry;
  const keys = Object.keys(latest);
  if (keys.length > WINDOW_CACHE_MAX) {
    const evict = keys
      .sort((a, b) => latest[a]!.at - latest[b]!.at)
      .slice(0, keys.length - WINDOW_CACHE_MAX);
    for (const k of evict) delete latest[k];
  }
  mkdirSync(join(matchesDir, matchId), { recursive: true });
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(latest), "utf-8");
  renameSync(tmp, path);
}

export function createAnalysisService(deps: {
  getSettings: () => {
    anthropicApiKey: string | null;
    aiModels?: AiModelSelection | null;
    wowDirectory: string | null;
    aiBackend?: AiBackend;
    aiBackendCommand?: string | null;
    aiBackendCommands?: AiBackendCommands;
    language?: Language | null;
    /** AI self-review (user 2026-10-15): default off; absent = off. */
    aiSelfReview?: boolean;
  };
  clientFactory?: (key: string) => AnthropicLike;
  matchesDir: string;
  emit: (channel: string, payload: unknown) => void;
  /** Round id → its lobby, index, start and outcome (MatchStore.roundLobbyMap):
   * the whole-library scans read a shuffle round's own facts and its lobby's
   * meta (GH #255 M4). Absent (tests, scripts) = no mapping. */
  roundLobbies?: () => Map<string, ShuffleRoundRef>;
  /** Learning-ledger write point (spec §1): invoked when the model actually
   * ran, or on a clean match (no-candidates); no-client/bad-json do not count
   * as analyzed. The receiver absorbs failures -- this is fire-and-forget. */
  onFindings?: (e: {
    matchId: string;
    findings: Finding[];
    candidates: CandidateEvent[];
  }) => void;
  /** Shared with the comparison service. */
  ownership?: BatchOwnership;
}) {
  const ownership = deps.ownership ?? createBatchOwnership();
  const emit = quietEmit(deps.emit);
  // readAnalyzedMatchDirs' memos (T574): one for the cross-match views
  // (aggregate / notebook share their inputs), one for listAnalyzed.
  const crossMatchScanMemo: ScanMemo = new Map();
  const analyzedScanMemo: ScanMemo = new Map();
  /**
   * Who is working on a match. At most one piece of work per match: a first
   * round or a deep dive, started by the user or by the batch.
   *
   *   start   round  refused while a round runs, whoever asks; the user's
   *                  replaces a deep dive, the batch's is refused by one
   *           dive   only on an idle match
   *   stop    the user's cancel: any work. The batch's: its own only
   *   unstopped      every start is refused, but a user's round that says
   *                  `evenIfUnstopped`
   *
   * Stopped: the signal is aborted (it goes to every model call of the work),
   * and the caller's promise settles without waiting for an API backend. So
   * `signal.aborted` is the one question a round asks before it writes or
   * emits anything. A local CLI is waited for, or the next round would be paid
   * for beside one that still runs: the match stays taken (`stopping`) until
   * the CLI is over, at most `STOP_CONFIRM_MS`. After that it is `unstopped`,
   * the page says so, and the user may go on all the same; when the CLI is
   * over after all, the match is free again by itself.
   *
   * One entry per match: work on another match never touches it.
   */
  type Work = {
    kind: "round" | "dive";
    batch: boolean;
    ac: AbortController;
    /** The match is free again, or known not to be (`unstopped`). */
    settled: Promise<void>;
    settle: () => void;
    /** `stopping`: a cancel waits for its CLI calls; the cancel gives the
     * match up, not the work. `unstopped`: the work is over, and one of its
     * CLI calls, stopped or ended by itself, is not known to be over. */
    left?: "stopping" | "unstopped";
    /** The signals of its model calls, and of the deep dive it replaced. */
    calls: Set<AbortSignal>;
    /** A round's display data: CLI 后端整段返回、无中途 delta,一次调用分钟级,
     * renderer 重挂载后靠 getState 里的这份显示「哪个后端/模型在跑、已跑多久、
     * 走到哪一步」。backend/model 是本轮实际生效值(含 backendOverride)。 */
    meta?: {
      since: number;
      backend: AiBackend;
      model: string;
      steps: AnalysisStep[];
    };
  };
  const works = new Map<string, Work>();
  const isUnstopped = (matchId: string) =>
    works.get(matchId)?.left === "unstopped";
  const isRound = (matchId: string) =>
    works.get(matchId)?.kind === "round" && !isUnstopped(matchId);
  /** Takes the match over; a deep dive in the way is stopped. The calls of an
   * unstopped work are left behind: the user went on without them. */
  const own = (matchId: string, kind: Work["kind"], batch: boolean): Work => {
    const before = works.get(matchId);
    before?.ac.abort();
    const ac = new AbortController();
    let settle = () => {};
    const settled = new Promise<void>((res) => (settle = res));
    before?.settle(); // whoever waits looks again
    const work: Work = {
      kind,
      batch,
      ac,
      settled,
      settle,
      calls: new Set([
        ...(before && before.left !== "unstopped" ? before.calls : []),
        ac.signal,
      ]),
    };
    works.set(matchId, work);
    return work;
  };
  /** The work is over. A replaced one no longer owns the match. */
  const release = (matchId: string, work: Work) => {
    if (works.get(matchId) !== work || work.left) return;
    const ending = cliCallsEnding(work.calls);
    if (ending) return leaveUnstopped(matchId, work, ending);
    works.delete(matchId);
    work.settle();
  };
  /** Nothing of the work goes on but a CLI call that is not over in time. */
  const leaveUnstopped = (matchId: string, work: Work, ending: ICliStop) => {
    work.left = "unstopped";
    work.settle();
    void ending.over.then(() => {
      if (works.get(matchId) !== work) return; // the user went on
      works.delete(matchId);
      emit("gladlog:analysis:cancelled", { matchId });
    });
    emit("gladlog:analysis:cancelled", { matchId, unstopped: true });
  };

  /** In-flight window analyses (#16), keyed `${matchId}:${windowKey}`. A
   * window analysis is a single request/response and never races run/deepen
   * for the analysis-v2 cache, so it is no `Work` -- this Set
   * alone is the idempotency guard, and a repeat trigger for the same match +
   * window is answered with busy. */
  const windowInFlight = new Set<string>();

  function cachedForPage(
    matchId: string,
    slotKey?: string,
  ): CachedAnalysisResult | null {
    const settings = deps.getSettings();
    const read = readSlottedDoc(deps.matchesDir, matchId, settings, slotKey);
    const slot = currentSlot(
      read?.doc ?? null,
      slotKey,
      settings.aiSelfReview === true,
    );
    if (!read || !slot?.result) return null;
    return { ...forPage(slot.result), contentLang: read.contentLang };
  }

  /** Resolves false when the round was refused: nothing was started. Decided in
   * the tick the round takes the match: the page asked for the state earlier
   * (the batch, seconds earlier), and another round may have started since. */
  async function run(input: AnalysisInput, batch?: BatchRun): Promise<boolean> {
    const { matchId, backendOverride: named, evenIfUnstopped } = input;
    if (named && !isKnownModel(named.backend, named.model)) return false;
    if (isRound(matchId) && !batch) ownership.clicked(matchId, "analysis");
    if (isRound(matchId) || (batch && works.has(matchId))) return false;
    if (isUnstopped(matchId) && !evenIfUnstopped) return false;
    const current = (): Language => deps.getSettings().language ?? "zh";
    if (batch && !ownership.admits(matchId, "analysis", current()))
      return false;
    // 重新分析: not what the user has analyzed since the batch began
    if (batch && ownership.fresh(matchId, "analysis", current())) return false;
    if (
      batch?.skipAnalyzed &&
      cachedForPage(matchId)?.contentLang === current()
    )
      return false;
    if (!batch) ownership.clicked(matchId, "analysis");
    const work = own(matchId, "round", !!batch);
    const { signal } = work.ac;
    try {
      // the CLI of the deep dive it replaces
      const ending = cliCallsEnding(work.calls);
      const free =
        !ending ||
        (await Promise.race([
          ending.confirmed,
          new Promise<boolean>((res) =>
            signal.addEventListener("abort", () => res(false), { once: true }),
          ),
        ]));
      if (free && !signal.aborted)
        await withPermit(
          batch
            ? ownership.batchPermit(batch.id, matchId, "analysis", current())
            : freeToAsk("analysis"),
          () => runRound(input, work),
        );
    } catch (err) {
      // before the round's own error handling
      if (signal.aborted) return true;
      release(matchId, work);
      recordAiDebug({
        kind: "analysis",
        matchId,
        at: Date.now(),
        model: "",
        prompt: "",
        raw: aiErrorDetail(err),
      });
      let settings: Partial<ReturnType<typeof deps.getSettings>> = {};
      try {
        settings = deps.getSettings();
      } catch {
        // perhaps the very thing that failed: the default language, then
      }
      // to the match, not to the caller: the page may have left and come back
      emit("gladlog:analysis:error", {
        matchId,
        ...publicAiError(
          err,
          named?.backend ?? settings.aiBackend ?? "anthropic",
          settings.language ?? "zh",
        ),
      });
    } finally {
      release(matchId, work);
    }
    return true;
  }

  async function runRound(input: AnalysisInput, work: Work): Promise<void> {
    const { signal } = work.ac;
    /** The round's signal for an optional call that also has a limit of its
     * own. Throws while an earlier one that ran into its limit may still run. */
    const orLimit = (limit: AbortController): AbortSignal => {
      if (cliCallsEnding(work.calls))
        throw new Error("an earlier call of this round may still run");
      const either = AbortSignal.any([signal, limit.signal]);
      work.calls.add(either);
      return either;
    };
    const settings = deps.getSettings();
    const lang: Language = settings.language ?? "zh";
    // Multi-model comparison (spec 2026-08-01): when backendOverride is
    // present the whole call chain (client resolution, the model value
    // actually sent, the persisted slot key) must switch with it. All three
    // must come from one source, or the "key says one thing, the run does
    // another" predicate splits again (see the same note at the top of
    // analyzeWindow).
    const backend: AiBackend =
      input.backendOverride?.backend ?? settings.aiBackend ?? "anthropic";
    const model = input.backendOverride?.model ?? resolveAiModel(settings);
    const slotKey = slotKeyOf(backend, model);
    // Read once with the rest of the snapshot: the record written below must
    // describe the setting this run actually used.
    const selfReviewOn = settings.aiSelfReview === true;
    const skippedReview: Pick<AnalysisResult, "selfReview"> = selfReviewOn
      ? {
          selfReview: {
            version: SELF_REVIEW_PROMPT_VERSION,
            status: "skipped",
          },
        }
      : {};
    const meta = { since: Date.now(), backend, model, steps: [] };
    work.meta = meta;
    /** Every step of this run starts here and nowhere else. It takes the fixed
     * words only: no variable that holds a reply reaches this event. */
    const enterStep = (step: AnalysisStep) => {
      // a superseded or cancelled round must not move the newer one's steps
      if (signal.aborted) return;
      work.meta = { ...meta, steps: withStep(work.meta?.steps ?? [], step) };
      emit("gladlog:analysis:stage", {
        matchId: input.matchId,
        stage: step.stage,
        attempt: step.attempt,
      } satisfies AnalysisStageEvent);
    };

    /** Everything is saved before anything is told (`page.ts`). */
    const finish = (result: AnalysisResult, record = false) => {
      const dir = join(deps.matchesDir, input.matchId);
      // One instant for the slot and for the match record's head, so the two
      // name the same report.
      const finishedAt = Date.now();
      let persisted = false;
      try {
        mkdirSync(dir, { recursive: true });
        // Slotted persistence (multi-model comparison): one matchId+lang file
        // holds several slots keyed by slotKeyOf(backend, model), none
        // overwriting another -- this closes the "key doesn't include
        // backend/model" gap left behind by the #16 window-cache fix above.
        //
        // legacySlotKey, review-round fix: it must be the backend:model of the
        // *current settings* (ignoring backendOverride) -- i.e.
        // currentSlotKey(settings) -- not the slotKey we are about to write.
        // Why: with slotKey, overriding to a backend that never ran before
        // would make toSlottedDoc temporarily hang the old v1 analysis under
        // the override key, and the upsertSlot right below would then
        // overwrite that very key with the new result -- the v1 content
        // vanishes into thin air. With currentSlotKey(settings), a normal
        // non-overridden rerun has legacySlotKey identical to slotKey anyway
        // (still the correct "overwrite the same key" semantics); only when
        // overriding to another backend/model do the migration target and the
        // write target diverge, and the result is that the v1 content stays
        // in the settings-default slot while the new result goes into the
        // override slot alone.
        const target = analysisCachePath(deps.matchesDir, input.matchId, lang);
        let raw: unknown = null;
        try {
          raw = JSON.parse(readFileSync(target, "utf-8"));
        } catch {
          /* first write, or corrupt file: treat as "no existing document" */
        }
        const doc = upsertSlot(
          toSlottedDoc<AnalysisResult>(raw, currentSlotKey(settings)),
          lang,
          slotKey,
          result,
          finishedAt,
        );
        const tmp = `${target}.tmp`;
        writeFileSync(tmp, JSON.stringify(doc), "utf-8");
        renameSync(tmp, target);
        persisted = true;
        ownership.ended(input.matchId, "analysis", lang, true);
      } catch {
        recordProductionFailure("analysis.writeResult");
        /* the result is still shown from the done event below; the event says
           it never reached disk (GH #230) */
      }
      // The match record's head (GH #262): the latest successful report, for
      // whichever language / backend / model ran it. "Successful" is the
      // learning ledger's own test (`record`): the model ran, or the round
      // had nothing to coach. A no-client or bad-json fallback, an error and
      // a cancelled run never reach here with `record`, so the previous
      // successful report stays. Best-effort like the ledger write below.
      if (record) {
        try {
          writeMatchAudit(deps.matchesDir, input.matchId, {
            auditedAt: finishedAt,
            backend,
            model,
            findings: result.findings,
            ...(result.fallbackReason
              ? { fallbackReason: result.fallbackReason }
              : {}),
            cited: citedEvents(
              result.findings.flatMap((f) => f.eventIds),
              input.candidates.map((c) => ({ ...c, t: c.facts.t })),
            ),
            promptVersion: PROMPT_VERSION,
          });
        } catch {
          recordProductionFailure("analysis.writeAudit");
          /* a failed record write must not affect the main analysis flow */
        }
      }
      if (record) {
        try {
          deps.onFindings?.({
            matchId: input.matchId,
            findings: result.findings,
            candidates: input.candidates,
          });
        } catch {
          recordProductionFailure("analysis.writeLedger");
          /* a failed ledger write must not affect the main analysis flow */
        }
      }
      // Before done is emitted: its handler may ask for the deep dive.
      release(input.matchId, work);
      // slotKey rides along on the done event (Task 4 handoff item): the slot
      // this run just wrote is exactly the lastSlotKey upsertSlot has just
      // set -- the renderer's onDone uses it as a defensive cross-check (it
      // should match the activeKey its own getState refresh returns), not as
      // the sole basis for the owner judgment (see the onDone comment in
      // StructuredAnalysisPanel.tsx).
      // contentLang: the language pinned at the start of this run (Review
      // Focus 4) -- a settings switch mid-run does not relabel the result.
      //
      // A failed write (GH #230) still emits done -- the panel shows the
      // in-memory result -- but without slotKey (nothing was written, so
      // there is no written slot; same rule as deepenInner's write-failure
      // branch) and with `persisted: false`, so the batch driver does not
      // count a round getCached() cannot return as a success.
      emit("gladlog:analysis:done", {
        matchId: input.matchId,
        result: forPage(result),
        ...(persisted ? { slotKey } : { persisted: false }),
        contentLang: lang,
      });
    };

    // deterministic fallback: no narration; `reason` lets the UI explain why
    // (so a 0-finding result is accountable)
    const fallback = (reason: Exclude<AnalysisFallbackReason, "empty-reply">) =>
      finish(
        {
          findings: [],
          dropped: 0,
          hadNarration: false,
          fallbackReason: reason,
          ...skippedReview,
        },
        countsForLearning(reason),
      );

    if (input.candidates.length === 0) return fallback("no-candidates");
    const client = resolveAiClient(settings, deps.clientFactory, backend);
    if (!client) return fallback("no-client");

    try {
      const prompt = buildFindingsPrompt(
        input.candidates,
        input.richContext,
        input.spec,
      );
      // coach chat (2026-08-02 spec): only CLI backends (claudeCli/agy/codex)
      // capture a session id; API backends (anthropic/deepseek) don't pass
      // these two stream parameters.
      // Single-source predicate (final review F3): the judgment comes from
      // CLI_AI_BACKENDS in shared/aiModels.ts, the same constant coachChat.ts
      // gates on.
      const isCliBackend = isCliAiBackend(backend);
      // One call + parse; `attempt` is stamped into the debug panel so
      // retries are distinguishable
      const callOnce = async (attempt: 1 | 2) => {
        enterStep({ stage: "writing", attempt });
        let raw = "";
        let capturedSession: string | undefined;
        // claudeCli gets a fresh UUID per attempt: seeding the same hint
        // twice collides with an already-existing session, so the bad-json
        // retry round must use a new one and cannot reuse attempt 1's id.
        const sessionIdHint =
          backend === "claudeCli" ? randomUUID() : undefined;
        for await (const ev of replyOf(client, {
          model,
          // 4-8 findings (widened 2026-07-24) plus their explanations; 4096
          // was sized for 3-5 and hit truncation in production -> whole
          // response fell back as bad-json. Opus 5 thinking counts against
          // this too (GH #92): budgets live in aiBudgets.ts.
          max_tokens: API_MAX_TOKENS.findings,
          system: buildCoachSystemPrompt(lang),
          messages: [{ role: "user", content: prompt }],
          signal,
          ...(isCliBackend && backend !== "claudeCli"
            ? { captureSession: true }
            : {}),
          ...(sessionIdHint ? { sessionIdHint } : {}),
        })) {
          if (ev.sessionId) capturedSession = ev.sessionId;
          // Keep raw model text in main. Only the completed audit decides
          // which findings can be shown, including on retries.
          if (ev.delta) raw += ev.delta;
        }
        recordAiDebug({
          kind: "analysis",
          matchId: attempt > 1 ? `${input.matchId}#retry` : input.matchId,
          at: Date.now(),
          model,
          prompt,
          raw,
        });
        // Fence/prose tolerance goes through the shared predicate
        // (parseModelJson): claude -p is observed to wrap perfectly valid
        // content in a ```json fence, and the old zero-tolerance
        // JSON.parse(raw.trim()) misjudged an entire good analysis as
        // bad-json. Truncation and a top-level object still return null ->
        // fail per contract.
        const reply = parseModelJsonArray(raw);
        return {
          parsed: reply && declaredFields(reply),
          capturedSession,
        };
      };

      /**
       * The AI self-review pass: one more call on the same client/model with
       * the self-review instructions, this run's prompt and the audited
       * findings. Never blocks the result — any failure (stream error,
       * timeout, invalid JSON, contract breach) comes back as status "failed"
       * and the caller shows the first round unchanged. It throws only when
       * the round itself was stopped.
       */
      const selfReview = async (
        firstPrompt: string,
        original: Finding[],
      ): Promise<{
        record: SelfReviewRecord;
        findings: Finding[];
        sessionId?: string;
      }> => {
        enterStep({ stage: "reviewing", attempt: 1 });
        const failed = (failure: string) => ({
          record: {
            version: SELF_REVIEW_PROMPT_VERSION,
            status: "failed" as const,
            failure,
          },
          findings: original,
        });
        const reviewPrompt = buildSelfReviewPrompt(firstPrompt, original);
        const deadline = new AbortController();
        const timer = setTimeout(
          () => deadline.abort(),
          SELF_REVIEW_TIMEOUT_MS,
        );
        let raw = "";
        let reviewSession: string | undefined;
        try {
          for await (const ev of replyOf(client, {
            model,
            max_tokens: API_MAX_TOKENS.selfReview,
            system: buildCoachSystemPrompt(lang),
            messages: [{ role: "user", content: reviewPrompt }],
            signal: orLimit(deadline),
            ...(isCliBackend && backend !== "claudeCli"
              ? { captureSession: true }
              : {}),
            ...(backend === "claudeCli" ? { sessionIdHint: randomUUID() } : {}),
          })) {
            if (ev.sessionId) reviewSession = ev.sessionId;
            if (ev.delta) raw += ev.delta;
          }
        } catch (err) {
          signal.throwIfAborted();
          const timedOut = deadline.signal.aborted;
          recordAiDebug({
            kind: "analysis",
            matchId: `${input.matchId}#selfreview#error`,
            at: Date.now(),
            model,
            prompt: reviewPrompt,
            raw: raw + `\n\n[${timedOut ? "timeout" : String(err)}]`,
          });
          return failed(timedOut ? "timeout" : "error");
        } finally {
          clearTimeout(timer);
        }
        recordAiDebug({
          kind: "analysis",
          matchId: `${input.matchId}#selfreview`,
          at: Date.now(),
          model,
          prompt: reviewPrompt,
          raw,
        });
        const parsedReview = parseModelJsonObject(raw);
        if (!parsedReview) return failed("bad-json");
        const outcome = applySelfReview(
          original,
          parsedReview,
          input.candidates,
          input.rosterSpecs ? { rosterSpecs: input.rosterSpecs } : {},
        );
        if (!outcome.ok) return failed(outcome.reason);
        return {
          record: {
            version: SELF_REVIEW_PROMPT_VERSION,
            status: "reviewed",
            original,
            changes: outcome.changes,
            ...(outcome.reverted.length > 0
              ? { reverted: outcome.reverted }
              : {}),
          },
          findings: outcome.findings,
          ...(reviewSession ? { sessionId: reviewSession } : {}),
        };
      };

      let call = await callOnce(1);
      // One retry on bad-json: model output is stochastic, so one failure is
      // not a stable failure. Production reports of "format error" were
      // mostly sporadic; a retry cuts the failure rate by roughly half an
      // order of magnitude, and the contract (no rescue for truncation or a
      // top-level object) is unchanged. Not beside a CLI that still runs.
      if (!call.parsed && !cliCallsEnding(work.calls)) {
        // 重试对用户可见(2026-08-05 生产反馈):CLI 后端单发已是分钟级,静默
        // 重试等于总时长翻倍还毫无解释——`attempt` 2 就是那句解释。
        call = await callOnce(2);
      }
      const parsed = call.parsed;
      if (!parsed) {
        return fallback("bad-json"); // invalid JSON → deterministic
      }
      const { audit, repaired, sentence } = await auditWithRepairs(
        parsed,
        input.candidates,
        input.rosterSpecs ? { rosterSpecs: input.rosterSpecs } : {},
        async (repairPrompt) => {
          const limit = new AbortController();
          const timer = setTimeout(() => limit.abort(), 60_000);
          let raw = "";
          let shown = 0;
          try {
            enterStep({ stage: "fixing", attempt: 1 });
            for await (const part of replyOf(client, {
              model,
              max_tokens: API_MAX_TOKENS.findings,
              system: buildCoachSystemPrompt(lang),
              messages: [{ role: "user", content: repairPrompt }],
              signal: orLimit(limit),
            })) {
              if (part.delta) raw += part.delta;
              // one sentence was asked for: the call is over, and failed
              shown += part.preview?.length ?? 0;
              if (Math.max(raw.length, shown) > 4096) limit.abort();
            }
          } finally {
            clearTimeout(timer);
          }
          recordAiDebug({
            kind: "analysis",
            matchId: input.matchId + "#sentence-repair",
            at: Date.now(),
            model,
            prompt: repairPrompt,
            raw,
          });
          return raw;
        },
      );
      // the repair keeps the local audit on any failure, a stop included
      signal.throwIfAborted();
      let findings = audit.findings;
      // Neither the first session nor the one-sentence edit contains the
      // complete repaired report. Reseed chat from the displayed findings.
      let sessionId = repaired ? undefined : call.capturedSession;
      let review: Pick<AnalysisResult, "selfReview"> = skippedReview;
      if (selfReviewOn && findings.length > 0) {
        const out = await selfReview(prompt, findings);
        review = { selfReview: out.record };
        if (out.record.status === "reviewed") {
          findings = out.findings;
          // The first round's session remembers the unreviewed wording; when
          // the review call's own session was not captured (agy / codex may
          // answer without one), store none so coach chat reseeds from the
          // findings as shown (codex review 50-SR-01 #3).
          sessionId = out.sessionId;
        }
      }
      finish(
        {
          findings,
          dropped: audit.dropped.length,
          ...(sentence ? { repairSentence: sentence } : {}),
          hadNarration: findings.length > 0,
          // The reply parsed and was an empty array: the model read the menu
          // and wrote no finding (the prompt asks for "up to N" on a small
          // menu). Not a fallback of ours and not an audit drop — without a
          // reason of its own the panel read it as a cache from before
          // `fallbackReason` existed. Still an analysis that ran: cached and
          // recorded like any other.
          ...(parsed.length === 0
            ? { fallbackReason: "empty-reply" as const }
            : {}),
          ...(sessionId ? { sessionId } : {}),
          ...review,
        },
        true,
      );
    } catch (err) {
      if (signal.aborted) return;
      release(input.matchId, work);
      recordAiDebug({
        kind: "analysis",
        matchId: input.matchId,
        at: Date.now(),
        model,
        prompt: "",
        raw: aiErrorDetail(err),
      });
      emit("gladlog:analysis:error", {
        matchId: input.matchId,
        ...publicAiError(err, backend, lang),
      });
    }
  }

  const flagsPath = (matchId: string) =>
    join(deps.matchesDir, matchId, "findingFlags.json");
  const storedFlags = (matchId: string): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(flagsPath(matchId), "utf-8")) ?? {};
    } catch {
      return {};
    }
  };

  /**
   * Deep-dive round (automatic follow-up questions): after the first round's
   * done, the renderer builds a deterministic evidence pack for high-severity
   * findings and calls this. This method runs a second LLM pass, audits via
   * auditDeepDives, merges deepDive into both the cache and the result, and
   * emits done once more. If nothing passes the audit -> silently keep the
   * first round.
   *
   * Idempotency guard: while a deep dive for this match is in flight, repeat
   * calls are dropped. The renderer triggers on `deepened` still being false
   * in the cache, and that flag only lands on disk when this round's
   * writeMerged runs -- so if the user navigates away and back during the
   * tens of seconds a deep dive takes, the panel remount would trigger
   * another round and burn tokens for nothing. The guard must live in the
   * main process: doing "check whether one runs, then call" in the renderer
   * is TOCTOU -- two remounts can both read false, and it stops nothing.
   *
   * A first round in flight refuses it too (codex F3#1): that round is paid
   * for. `run` gives the match up before it emits done, so a deep dive
   * requested from a done handler is not refused. A stopped deep dive holds
   * nothing (GH #230): the new result's own starts at once.
   *
   * Whether one is still owed is asked of the file, in the tick that would
   * start it: the asker's copy may be older (review t6r2).
   */
  async function deepen(
    input: DeepenInput,
    /** The number of the batch that asks. */
    batch?: number,
  ): Promise<void> {
    const { matchId } = input;
    const lang: Language = deps.getSettings().language ?? "zh";
    // The page asks for it by itself only (batchOwnership.ts).
    if (works.has(matchId)) return;
    if (
      batch === undefined
        ? !ownership.mayAuto(matchId, "dive", lang)
        : !ownership.admits(matchId, "dive", lang)
    )
      return;
    const work = own(matchId, "dive", batch !== undefined);
    const permit: Permit & { refused?: boolean } =
      batch === undefined
        ? ownership.permit(matchId, "dive", lang)
        : ownership.batchPermit(batch, matchId, "dive", lang);
    try {
      await withPermit(permit, () => deepenInner(input, work, permit));
    } finally {
      release(input.matchId, work);
    }
  }

  async function deepenInner(
    input: DeepenInput,
    { ac: { signal } }: Work,
    permit: { refused?: boolean },
  ): Promise<void> {
    const settings = deps.getSettings();
    const lang: Language = settings.language ?? "zh";
    // Defence in depth (spec §6.13): findings from the other language (e.g. a
    // batch whose language was switched mid-run, reading back the fallback)
    // would be written into this language's cache, stamped with the current
    // PROMPT_VERSION -- an unlabelled "current" hit in the wrong language.
    // Refuse outright: no write, and no done event carrying a wrong label.
    // A missing tag is refused as well (codex A#1): an untagged call could
    // carry either language, and the IPC boundary does not type-check.
    if (input.contentLang !== lang) return;
    // Path converged onto analysisCachePath (single-source predicate; this
    // used to hand-concatenate the string).
    const cachedPath = analysisCachePath(deps.matchesDir, input.matchId, lang);
    // The deep dive may only write into the exact file + slot that supplied
    // `input.findings` (codex F2#1). The reader getCached/getState use can
    // serve a fallback candidate -- the legacy analysis-v2.json, or the other
    // language's file -- while this language's file holds a stale slot;
    // writing into that slot would stamp someone else's findings with the
    // current PROMPT_VERSION and make it a "valid" hit. So: whatever the
    // reader serves must be this language's writable file, its active slot
    // must pass the same hit test, and its findings must be the ones handed
    // in. Otherwise refuse like the language mismatch above (no write, no
    // done). With nothing on disk at all there is no slot to
    // corrupt: the round still runs and emits its result in memory only.
    const supplier = readSlottedDoc(deps.matchesDir, input.matchId, settings);
    // `stored` = the slot's list as it is in the file, `source` = what this
    // round works on: the file's own text, not the page's copy of it, without
    // a deep dive nobody audited.
    let stored = input.findings;
    let source = input.findings;
    if (supplier) {
      if (supplier.path !== cachedPath) return;
      const supplied = currentSlot(
        supplier.doc,
        undefined,
        settings.aiSelfReview === true,
      );
      if (
        !supplied?.result ||
        !deepDiveDue(supplied.result) ||
        !sameFindings(forPage(supplied.result).findings, input.findings)
      )
        return;
      stored = supplied.result.findings;
      source = usableFindings(stored);
      if (supplied.result.diveAudit !== DIVE_AUDIT)
        source = source.map(({ deepDive: _unaudited, ...f }) => f);
    }
    // Review I-1: the deep dive must follow the backend/model of the slot
    // `lastSlotKey` points at, not the global default in settings -- after an
    // overridden round (say agy:flash), an automatic deep dive still hitting
    // the global default backend/model would write one model's output into
    // another model's override slot, breaking slot isolation (spec §1:
    // deepDive lives per-model inside its own slot). We read the existing
    // document once with legacySlotKey="legacy:unknown" just to get
    // lastSlotKey -- writeMerged below re-reads independently (it still needs
    // a "newest right before commit" snapshot to avoid cross-round lost
    // updates); this is only borrowing the same data early to decide "which
    // slot do we follow this time", and does not change writeMerged's
    // existing read/write rhythm.
    let preRaw: unknown = null;
    try {
      preRaw = JSON.parse(readFileSync(cachedPath, "utf-8"));
    } catch {
      /* no cache: no slot to follow, use the settings default (same as the
         behavior before this change) */
    }
    const preDoc = toSlottedDoc<AnalysisResult>(preRaw, "legacy:unknown");
    // The slot this round may write back into: the supplier checked above
    // (null when nothing was on disk -- then nothing is ever written).
    const targetSlotKey = supplier ? (preDoc?.lastSlotKey ?? null) : null;
    const targetSplit = preDoc ? splitSlotKey(preDoc.lastSlotKey) : null;
    let backend: AiBackend = settings.aiBackend ?? "anthropic";
    let slotModel: string | undefined;
    if (targetSplit) {
      if ((AI_BACKENDS as readonly string[]).includes(targetSplit.backend)) {
        backend = targetSplit.backend as AiBackend;
        slotModel = targetSplit.model;
      } else {
        // The slot key parses, but its backend segment is not a known
        // AiBackend (hand-edited config, the "legacy:unknown" placeholder
        // left by v1 lazy migration, etc.) -- don't push an unknown string
        // into resolveAiClient; fall back to the settings default backend and
        // leave a trace for debugging.
        console.warn(
          `[analysis] deepen: 槽 "${preDoc!.lastSlotKey}" 的后端 "${targetSplit.backend}" 不是已知 AiBackend,回退到 settings 默认后端`,
        );
      }
    }
    const model = resolveAiModel({
      aiBackend: backend,
      aiModels: {
        ...settings.aiModels,
        [backend]: slotModel ?? settings.aiModels?.[backend],
      },
    });
    // A slot whose model is retired is not deepened: another model's answer
    // would be stored, and shown, as that model's.
    const client =
      slotModel === undefined || slotModel === model
        ? resolveAiClient(settings, deps.clientFactory, backend)
        : null;
    // No client / no pack: mark deepened to prevent re-triggering, content
    // stays at the first round.
    // A deep dive belongs to the most recent analysis (spec decision): it
    // only modifies the slot lastSlotKey points at; other slots (historical
    // results left by multi-model comparison) are untouched. legacySlotKey is
    // "legacy:unknown" -- if what we read is a not-yet-upgraded v1 file we
    // have no idea which backend/model produced it; the value only exists so
    // it can pass through the single read path of
    // toSlottedDoc/resolveActiveSlot, and is otherwise irrelevant.
    const writeMerged = (findings: Finding[]) => {
      let raw: unknown = null;
      try {
        raw = JSON.parse(readFileSync(cachedPath, "utf-8"));
      } catch {
        /* cache missing/corrupt: fall through to the in-memory fallback below */
      }
      const doc = toSlottedDoc<AnalysisResult>(raw, "legacy:unknown");
      if (!doc) {
        ownership.ended(input.matchId, "dive", lang, false);
        emit("gladlog:analysis:done", {
          matchId: input.matchId,
          result: forPage({
            findings,
            dropped: 0,
            hadNarration: true,
            deepened: true,
            diveAudit: DIVE_AUDIT,
          }),
          contentLang: lang,
        });
        return;
      }
      // Re-check the supplier right before committing (codex F2#1): the
      // active slot must still be the one this round started from, at the
      // current PROMPT_VERSION, still holding the findings it deepened. If
      // another write moved it on, drop this round -- no write, and no done
      // that would replace what the panel now shows.
      const slot =
        targetSlotKey !== null && doc.lastSlotKey === targetSlotKey
          ? currentSlot(doc, targetSlotKey)
          : null;
      if (!slot?.result || !sameFindings(slot.result.findings, stored)) return;
      const merged: AnalysisResult = {
        ...slot.result,
        findings,
        deepened: true,
        diveAudit: DIVE_AUDIT,
      };
      try {
        const updated = upsertSlot(
          doc,
          doc.language,
          doc.lastSlotKey,
          merged,
          slot.createdAt, // a deep dive is not a new analysis; don't advance this slot's createdAt
        );
        const tmp = cachedPath + ".tmp";
        writeFileSync(tmp, JSON.stringify(updated), "utf-8");
        renameSync(tmp, cachedPath);
        ownership.ended(input.matchId, "dive", lang, true);
        // The match record's head follows (GH #262): its findings are "as
        // finally shown", and the deep dive just changed what this report
        // shows. Only when the head is still this very report -- the slot's
        // own instant (run() stamps the slot and the head with one), same
        // backend and model, the findings this round deepened; a newer
        // report (another language's, another model's) is left alone. Not a
        // new report: `auditedAt` stays.
        try {
          const split = splitSlotKey(doc.lastSlotKey);
          updateMatchRecord(deps.matchesDir, input.matchId, (r) =>
            r.audit &&
            split &&
            r.audit.auditedAt === slot.createdAt &&
            r.audit.backend === split.backend &&
            r.audit.model === split.model &&
            sameFindings(r.audit.findings, stored)
              ? { ...r, audit: { ...r.audit, findings } }
              : null,
          );
        } catch {
          recordProductionFailure("analysis.updateRecord");
          /* best-effort, as in run() */
        }
        // slotKey = doc.lastSlotKey: the deep dive only modifies this slot,
        // so it *is* "the slot this round wrote", matching the slotKey
        // semantics of run()'s finish() (see the comment inside run() above).
        emit("gladlog:analysis:done", {
          matchId: input.matchId,
          result: forPage(merged),
          slotKey: doc.lastSlotKey,
          contentLang: lang,
        });
      } catch {
        recordProductionFailure("analysis.writeMerged");
        ownership.ended(input.matchId, "dive", lang, false);
        // Disk write failed: emit the in-memory result only, **without
        // slotKey** (a misjudgment caught by agy flash review) --
        // `doc.lastSlotKey` here is merely the value from "the old file we
        // read"; this deep dive never actually wrote it back to disk. If we
        // still attached it, the activeKey the renderer refreshes (computed
        // via a different read path and a different legacySlotKey
        // placeholder) would very likely disagree and fire a false
        // "invariant violated" warning -- no write happened, so there is no
        // "slot that was written", and we must not fake one.
        emit("gladlog:analysis:done", {
          matchId: input.matchId,
          result: forPage({
            findings,
            dropped: 0,
            hadNarration: true,
            deepened: true,
            diveAudit: DIVE_AUDIT,
          }),
          persisted: false,
          contentLang: lang,
        });
      }
    };
    if (!client || input.packs.length === 0) return writeMerged(source);
    try {
      const dive = await loadDive();
      const prompt = dive.buildDeepDivePrompt(
        input.packs,
        source,
        input.spec,
        input.ownerName,
      );
      // Preserve the target slot's model. The global default can differ
      // during a backend override (review I-1), including on a repair.
      const dives = await auditedDive({
        dive,
        client,
        model,
        lang,
        matchId: input.matchId,
        kind: "deepen",
        packs: input.packs,
        prompt,
        signal,
      });
      const merged = source.map((f, i) => {
        const d = dives.find((x) => x.findingIndex === i);
        return d ? { ...f, deepDive: { text: d.text, chips: d.chips } } : f;
      });
      if (signal.aborted) return; // the audit repair keeps the first answer on any failure
      writeMerged(merged);
    } catch {
      recordProductionFailure("analysis.deepDive");
      // The first round stays as it is, and is still owed a deep dive. One that
      // failed is not tried again by itself while the app runs; cut off by the
      // quit, or refused before its first request, it has not failed.
      if (signal.aborted || aiQuitting() || permit.refused) return;
      ownership.ended(input.matchId, "dive", lang, false);
    }
  }

  // Keep the 13.6MB spell and talent tables out of main startup. Import
  // resolution alone does not guarantee that the background load is done.
  async function loadDive() {
    const [dive, { ensureAnalysisData }] = await Promise.all([
      import("@gladlog/analysis/src/analysis/deepDive"),
      import("@gladlog/analysis/src/data/ensure"),
    ]);
    await ensureAnalysisData();
    return dive;
  }

  // Both flows keep a single best-effort retry after an all-dropped audit.
  // Window mode uses one anchor with up to four titled findings. Deepen
  // keeps one result per finding and throws when it is stopped.
  async function auditedDive(
    options: {
      dive: Awaited<ReturnType<typeof loadDive>>;
      client: AnthropicLike;
      model: string;
      lang: Language;
      matchId: string;
      packs: DeepDivePack[];
      prompt: string;
    } & (
      | { kind: "window"; windowKey: string }
      | { kind: "deepen"; signal: AbortSignal }
    ),
  ): Promise<DeepDiveResult[]> {
    const { dive, client, model, lang, matchId, packs, prompt, kind } = options;
    // nothing stops a window analysis
    const signal =
      kind === "deepen" ? options.signal : new AbortController().signal;
    async function request(text: string, suffix: string) {
      let raw = "";
      for await (const ev of replyOf(client, {
        model,
        max_tokens:
          kind === "window" ? API_MAX_TOKENS.window : API_MAX_TOKENS.deepDive,
        system: buildCoachSystemPrompt(lang),
        messages: [{ role: "user", content: text }],
        signal,
      })) {
        if (ev.delta) raw += ev.delta;
      }
      recordAiDebug({
        kind: "analysis",
        matchId: matchId + "#" + suffix,
        at: Date.now(),
        model,
        prompt: text,
        raw,
      });
      return raw;
    }
    function audit(raw: string, drops?: AuditDropInfo[]) {
      const rows = dive.auditDeepDives(parseModelJsonArray(raw), packs, {
        mode: kind,
        onDrop: (drop) => drops?.push(drop),
      });
      return kind === "window"
        ? rows.filter((x) => x.findingIndex === 0)
        : rows;
    }
    const suffix =
      kind === "window" ? "window:" + options.windowKey : "deepdive";
    const raw = await request(prompt, suffix);
    const drops: AuditDropInfo[] = [];
    const first = audit(raw, drops);
    if (!dive.shouldAttemptAuditRepair(first.length, drops.length))
      return first;
    try {
      const repair = await request(
        dive.buildAuditRepairPrompt(prompt, raw, drops),
        "audit-repair",
      );
      return audit(repair);
    } catch (err) {
      recordProductionFailure("analysis.repair");
      // "nothing found" would be kept for good; next time it is asked again
      if (aiQuitting()) throw err;
      // refused too: while the first call may still run, and to the page's own
      // dive on a match the batch has taken or given up
      return first;
    }
  }

  const windowCachePath = (matchId: string, lang: Language) =>
    join(deps.matchesDir, matchId, `windowAnalysis.${lang}.json`);

  /**
   * Selected-window analysis (#16 Task 3): the user drags a window on the
   * replay, and each window is one request/response (unlike run/deepen, which
   * are whole-match rounds -- so it is no `Work` of the match and
   * never invalidates the analysis-v2 cache, nor vice versa). The
   * on-disk cache is one file per matchId+lang, one entry per windowKey, and
   * beyond WINDOW_CACHE_MAX the oldest by write timestamp (at) is evicted.
   */
  async function analyzeWindow(
    input: WindowAnalyzeInput,
  ): Promise<WindowAnalyzeResult> {
    // Read settings once and use that snapshot throughout the function (cache
    // key, client resolution, model resolution) -- the key must come from the
    // same source as the backend/model actually passed to client.stream, or
    // the "key says one thing, the run does another" predicate silently
    // splits again.
    const settings = deps.getSettings();
    const lang: Language = settings.language ?? "zh";
    // The language switched between the renderer building the pack and this
    // call: no model call, no cache write (the renderer remounts the report on
    // a language switch, so nothing is waiting for this answer).
    // A missing tag is refused too (codex A#1): it could carry either language.
    if (input.contentLang !== lang) return { status: "error" };
    // Important audit fix (#16, second of three): backend + model are part of
    // the cache key. The original key was just fromS-toS, so after switching
    // backend/model, rerunning the same window silently returned the old
    // backend's answer. The judgment uses the very same
    // resolveAiModel(settings) that run() uses when calling client.stream
    // (single-source predicate), and the backend default mirrors
    // resolveAiModel's internal `?? "anthropic"`. The main analysis-v2 cache
    // (run/deepen) has the same design gap, but we are not touching it today
    // -- see the one-line comment in finish().
    const backend: AiBackend = settings.aiBackend ?? "anthropic";
    const model = resolveAiModel(settings);
    // Important audit fix (#16, third of three): key precision changed from
    // whole-second floor to 0.1s rounding, matching the Timeline's drag
    // precision -- flooring to whole seconds crams two visibly different
    // drags (e.g. 30.2s-60.0s and 30.8s-60.0s) into the same entry, where
    // they evict each other.
    const round1 = (s: number) => Math.round(s * 10) / 10;
    const windowKey = `${backend}:${model}:${round1(input.fromS)}-${round1(input.toS)}`;
    const flight = `${input.matchId}:${windowKey}`;
    if (windowInFlight.has(flight)) return { status: "busy" };
    windowInFlight.add(flight);
    // The catch branch needs to record debug info (prompt/raw), but `prompt`
    // isn't assigned until buildDeepDivePrompt -- if we blow up before the
    // dynamic import / ensureAnalysisData it would still be undefined, so
    // declare it outside the try with an empty-string default rather than
    // letting catch touch an uninitialized variable.
    let prompt = "";
    try {
      const path = windowCachePath(input.matchId, lang);
      let cache: Record<string, WindowCacheEntry> = {};
      try {
        cache = JSON.parse(readFileSync(path, "utf-8"));
      } catch {
        /* first time */
      }
      // Review-round fix (#21 item11 addendum): force=true (an explicit
      // retry) bypasses the cache read -- the hit test is treated as a miss
      // and we fall through to hit the model again; writes (the two
      // upsertWindowCache calls below) are unaffected, and the new result
      // overwrites this windowKey as usual.
      const hit = input.force ? undefined : cache[windowKey];
      // Important audit fix (#16, first of three): version-stamp check -- if
      // prompt generation changed (PROMPT_VERSION bump), old entries must be
      // judged a miss and recomputed rather than serving an old version's
      // answer as a hit forever. Old caches (written before the upgrade, no
      // such field) naturally miss because undefined !== a number, so no
      // extra migration logic is needed.
      if (hit && hit.promptVersion === PROMPT_VERSION) {
        // #21 item11: a hit on the honest-empty terminal state -- don't pay
        // for another model call, just replay the same audit-empty shape,
        // which the renderer already understands.
        if (hit.status === "empty") return { status: "audit-empty" };
        return {
          status: "ok",
          entries: hit.entries!,
          fromCache: true,
        };
      }

      const client = resolveAiClient(settings, deps.clientFactory);
      if (!client) return { status: "no-client" };

      const dive = await loadDive();
      // The anchor is the prompt's instruction layer (spec §6.5): it follows
      // the language pinned above; zh stays byte-for-byte the old anchor.
      const anchor = dive.buildWindowAnchorFinding(
        input.pack,
        input.fromS,
        input.toS,
        input.kind,
        lang,
      );
      prompt = dive.buildDeepDivePrompt(
        [input.pack],
        [anchor],
        input.spec,
        input.ownerName,
        "window",
      );
      const found = await auditedDive({
        dive,
        client,
        model: resolveAiModel(settings),
        lang,
        matchId: input.matchId,
        kind: "window",
        packs: [input.pack],
        prompt,
        windowKey,
      });
      if (found.length === 0) {
        // #21 item11: the model honestly answering "no signal" is also a
        // terminal state and is worth caching -- headless simulation measured
        // ~22% of runnable windows landing on this path, and not caching
        // means reopening the same window (not clicking retry, just
        // reselecting/opening it) pays for another model call every time.
        // Review-round fix (#21 item11 addendum): this cache entry does not
        // swallow a retry the user explicitly clicked -- WindowAnalysisCard's
        // retry button passes force=true on audit-empty, and the hit test
        // above already bypasses the cache read on input.force, so a retry
        // always hits the model again; the entry written here only protects
        // the "reselect the same window without clicking retry" path.
        upsertWindowCache(deps.matchesDir, input.matchId, path, windowKey, {
          fromS: input.fromS,
          toS: input.toS,
          status: "empty",
          at: Date.now(),
          promptVersion: PROMPT_VERSION,
        });
        return { status: "audit-empty" };
      }

      // Cross-window lost-update fix: the idempotency guard keyed
      // `${matchId}:${windowKey}` only serializes concurrency for the *same*
      // window; different windows of the same match can still reach here
      // concurrently. The readFileSync at the top of the function is for the
      // cache-hit test only and must not double as the write-back base --
      // otherwise both sides hold the same stale snapshot and the later
      // writer's whole-file stringify silently erases the earlier writer's
      // entry. upsertWindowCache re-reads the newest file, upserts its own
      // key onto that newest snapshot, then does LRU eviction and
      // tmp+rename.
      const entries: WindowAnalyzeEntry[] = found.map((d) => ({
        title: d.title ?? null,
        text: d.text,
        chips: d.chips,
      }));
      upsertWindowCache(deps.matchesDir, input.matchId, path, windowKey, {
        fromS: input.fromS,
        toS: input.toS,
        status: "ok",
        entries,
        at: Date.now(),
        promptVersion: PROMPT_VERSION,
      });
      return { status: "ok", entries, fromCache: false };
    } catch (err) {
      // Important fix: the catch-all used to swallow the exception silently,
      // leaving neither prompt nor raw when the stream blew up mid-way, so a
      // failure during a real-machine smoke test was undiagnosable. Record an
      // error entry instead (windowKey gets an #error suffix to keep it apart
      // from normal success records); the debug record itself must not throw
      // -- wrap it in try/catch so a failed record still doesn't affect the
      // main flow's return.
      try {
        recordAiDebug({
          kind: "analysis",
          matchId: `${input.matchId}#window:${windowKey}#error`,
          at: Date.now(),
          model: resolveAiModel(deps.getSettings()),
          prompt,
          raw: String(err),
        });
      } catch {
        recordProductionFailure("analysis.debugRecord");
        /* a failed debug record must not affect the main flow */
      }
      return { status: "error" }; // network/stream failure: retryable, not
      // persisted (distinct from audit-empty: that is "the model answered but
      // failed the audit", this is "it never answered")
    } finally {
      windowInFlight.delete(flight);
    }
  }

  /** Stops the work on one match, or on every match. `batch`: the batch's
   * cancel, which stops only what the batch started. Resolves when the
   * matches are free, or known to be unstopped (`getState` says which). */
  async function cancel(matchId?: string, batch?: boolean): Promise<void> {
    const stopped = [...works].filter(
      ([id, work]) =>
        (matchId === undefined || id === matchId) &&
        (!batch || work.batch) &&
        work.left !== "unstopped",
    );
    for (const [, work] of stopped) {
      work.left = "stopping";
      work.ac.abort();
    }
    const giveUp = async ([id, work]: [string, Work]) => {
      const ending = cliCallsEnding(work.calls);
      const over = !ending || (await ending.confirmed);
      // a second cancel got here first
      if (works.get(id) !== work || work.left !== "stopping") return;
      if (!over) return leaveUnstopped(id, work, ending!);
      works.delete(id);
      work.settle();
      // A cancelled round ends with neither done nor error; an open panel
      // that did not ask for the cancel (batch mode) learns it from this.
      if (work.kind === "round")
        emit("gladlog:analysis:cancelled", { matchId: id });
    };
    await Promise.all(stopped.map(giveUp));
  }
  ownership.onGivenUp(() => void cancel(undefined, true));

  return {
    run: asAiJob(run),
    deepen: asAiJob(deepen),
    analyzeWindow: asAiJob(byClick("window analysis", analyzeWindow)),
    cancel,
    /** For the batch: waits until nobody works on this match (the user's round,
     * a deep dive the page began before the batch did), within limits. False:
     * somebody still does, or a CLI may still run. */
    async idle(matchId: string): Promise<boolean> {
      const until = Date.now() + BATCH_WAIT_MS;
      const over = ownership.over();
      for (;;) {
        const work = works.get(matchId);
        if (!work) return true;
        if (work.left === "unstopped") return false;
        if (!(await ownership.waitFor(work.settled, until, over))) return false;
      }
    },
    /** Whether the first-round analysis is running (queried on renderer
     * remount to show "analyzing…" and prevent a duplicate click). */
    async isRunning(matchId: string): Promise<boolean> {
      return isRound(matchId);
    },
    /** Finding follow-up flags (phase3 #3a). key = category|sorted(eventIds),
     * language-independent; each finding's own, also where two are shown under
     * one category (pageFinding.ts). */
    async getFlags(matchId: string): Promise<Record<string, string>> {
      return pageFlags(storedFlags(matchId));
    },
    /**
     * Cross-match aggregation (phase3 #3b): scan the findings of every
     * analyzed match and count by category (when both language caches exist,
     * take one, preferring the current lang, so nothing is double-counted),
     * attaching recent instances and flag statistics.
     */
    async aggregate(): Promise<
      Array<{
        category: string;
        count: number;
        recurring: number;
        done: number;
        recent: Array<{
          matchId: string;
          title: string;
          severity: string;
          createdAt: number;
          contentLang: Language;
        }>;
      }>
    > {
      const lang: Language = deps.getSettings().language ?? "zh";
      const rows = await readAnalyzedMatchDirs(
        deps.matchesDir,
        (dir) => crossMatchCandidatePaths(deps.matchesDir, dir, lang),
        "legacy:unknown",
        undefined,
        deps.roundLobbies?.(),
        crossMatchScanMemo,
      );
      const byCategory = new Map<
        string,
        {
          count: number;
          recurring: number;
          done: number;
          recent: Array<{
            matchId: string;
            title: string;
            severity: string;
            createdAt: number;
            contentLang: Language;
          }>;
        }
      >();
      for (const { dir, slot, contentLang, flags, meta } of rows) {
        const findings: Array<{
          category: string;
          title: string;
          severity: string;
          eventIds?: string[];
        }> = slot.result?.findings ?? [];
        const matchId = meta?.id ?? dir;
        for (const f of findings) {
          // Categories and flag keys come out of the scan as the page has
          // them, so historical spellings (SURVIVAL and its localized
          // variants) and every unknown category each share one group.
          const agg = byCategory.get(f.category) ?? {
            count: 0,
            recurring: 0,
            done: 0,
            recent: [],
          };
          agg.count++;
          const flag = flags[findingKey(f)];
          if (flag === "recurring") agg.recurring++;
          if (flag === "done") agg.done++;
          agg.recent.push({
            matchId,
            title: f.title,
            severity: f.severity,
            createdAt: slot.createdAt,
            contentLang,
          });
          byCategory.set(f.category, agg);
        }
      }
      return [...byCategory.entries()]
        .map(([category, a]) => ({
          category,
          count: a.count,
          recurring: a.recurring,
          done: a.done,
          recent: a.recent
            .sort((x, y) => y.createdAt - x.createdAt)
            .slice(0, 3),
        }))
        .sort((a, b) => b.count - a.count);
    },
    /**
     * Mistake notebook (cross-match): findings from every analyzed match,
     * grouped by category; each entry carries the match meta (time / map /
     * win-loss) and its follow-up flag, sorted newest-first within a group.
     */
    async notebook(): Promise<
      Array<{
        category: string;
        count: number;
        recurring: number;
        done: number;
        entries: Array<{
          matchId: string;
          flagKey: string;
          flag: string | null;
          title: string;
          explanation: string;
          severity: string;
          startTime: number;
          zoneId?: string;
          result?: string;
          bracket?: string;
          /** the recording character (meta.playerName): the record page
           * filters the notebook per character */
          playerName?: string;
          /** A shuffle round: open its lobby (`matchId` is the round's own
           * directory, where its flags live) on this round. */
          lobbyId?: string;
          roundIndex?: number;
          contentLang: Language;
        }>;
      }>
    > {
      const lang: Language = deps.getSettings().language ?? "zh";
      const rows = await readAnalyzedMatchDirs(
        deps.matchesDir,
        (dir) => crossMatchCandidatePaths(deps.matchesDir, dir, lang),
        "legacy:unknown",
        undefined,
        deps.roundLobbies?.(),
        crossMatchScanMemo,
      );
      type Entry = {
        matchId: string;
        flagKey: string;
        flag: string | null;
        title: string;
        explanation: string;
        severity: string;
        startTime: number;
        zoneId?: string;
        result?: string;
        bracket?: string;
        playerName?: string;
        lobbyId?: string;
        roundIndex?: number;
        contentLang: Language;
      };
      const byCategory = new Map<string, Entry[]>();
      for (const { dir, slot, contentLang, flags, meta: metaOrNull } of rows) {
        const findings: Array<{
          category: string;
          title: string;
          explanation?: string;
          severity: string;
          eventIds?: string[];
        }> = slot.result?.findings ?? [];
        if (findings.length === 0) continue;
        const meta = metaOrNull ?? {};
        for (const f of findings) {
          const key = findingKey(f);
          const list = byCategory.get(f.category) ?? [];
          list.push({
            matchId: meta.id ?? dir,
            flagKey: key,
            flag: flags[key] ?? null,
            title: f.title,
            explanation: f.explanation ?? "",
            severity: f.severity,
            startTime: meta.startTime ?? slot.createdAt,
            zoneId: meta.zoneId,
            result: meta.result,
            bracket: meta.bracket,
            ...(meta.playerName ? { playerName: meta.playerName } : {}),
            ...(meta.lobbyId != null && meta.roundIndex != null
              ? { lobbyId: meta.lobbyId, roundIndex: meta.roundIndex }
              : {}),
            contentLang,
          });
          byCategory.set(f.category, list);
        }
      }
      return [...byCategory.entries()]
        .map(([category, entries]) => ({
          category,
          count: entries.length,
          recurring: entries.filter((e) => e.flag === "recurring").length,
          done: entries.filter((e) => e.flag === "done").length,
          entries: entries.sort((a, b) => b.startTime - a.startTime),
        }))
        .sort((a, b) => b.count - a.count);
    },
    async setFlag(
      matchId: string,
      key: string,
      flag: "done" | "recurring" | null,
    ): Promise<Record<string, string>> {
      const cur = storedFlags(matchId);
      // An older file holds this flag under the category as stored.
      const same = Object.keys(cur).filter((k) => pageFlagKey(k) === key);
      for (const k of same) delete cur[k];
      if (flag !== null) cur[key] = flag;
      try {
        mkdirSync(join(deps.matchesDir, matchId), { recursive: true });
        const tmp = flagsPath(matchId) + ".tmp";
        writeFileSync(tmp, JSON.stringify(cur, null, 2), "utf-8");
        renameSync(tmp, flagsPath(matchId));
      } catch {
        recordProductionFailure("analysis.writeFlags");
        /* best-effort */
      }
      return pageFlags(cur);
    },
    /**
     * The **single atomic** query used on panel remount (weekly review P2#5).
     *
     * With two separate IPC calls (getCached -> isRunning), a round that
     * happens to finish between the two awaits falls through the crack: the
     * first read finds the cache not yet on disk -> null, the second finds
     * the round already over -> false, so the panel sits in the idle state
     * while the result is in fact already on disk (the user still sees "click
     * to analyze").
     *
     * Merged into one call, there is no await the renderer can slip into. The
     * order is deliberately running first, cached second: if async ever gets
     * introduced here, the later cached read still catches the round that
     * just finished; the other order would still leak.
     */
    /** Test-only: matches somebody works on. A leaked entry would lock its
     * match, and shows nowhere else until then. */
    __ownedCount(): number {
      return works.size;
    },
    /**
     * For batch analysis: one disk scan returning the ids of matches that
     * already have a valid cache (current language + PROMPT_VERSION). The hit
     * predicate must be exactly the one getCached uses (single-source
     * predicate) -- so this feeds the same slottedDocCandidatePaths /
     * currentSlotKey / currentSlot that readSlottedDoc + getCached use into
     * the shared async scan, instead of writing a second filename/version
     * judgment (it used to call the synchronous getCached per directory,
     * which froze main for the whole library). The id comes from meta.json's
     * id, falling back to the directory name (cache directories for
     * non-first shuffle rounds have no meta, and the directory name is the
     * round id).
     */
    async listAnalyzed(): Promise<string[]> {
      const settings = deps.getSettings();
      const lang: Language = settings.language ?? "zh";
      const rows = await readAnalyzedMatchDirs(
        deps.matchesDir,
        (dir) => slottedDocCandidatePaths(deps.matchesDir, dir, lang),
        currentSlotKey(settings),
        settings.aiSelfReview === true,
        deps.roundLobbies?.(),
        analyzedScanMemo,
      );
      // getCached returns `slot.result`, so a current slot whose stored
      // result is missing was never "analyzed" for the batch either.
      return rows
        .filter(({ slot }) => Boolean(slot.result))
        .map(({ dir, meta }) => meta?.id ?? dir);
    },
    async getState(matchId: string): Promise<{
      cached: CachedAnalysisResult | null;
      /** The language this state was resolved for (the current effective
       * language). `cached.contentLang !== lang` means `cached` is the other
       * language's result, read back for display only (spec §6.13). */
      lang: Language;
      running: boolean;
      /** 在跑一轮的起跑时间、实际后端/模型(含 backendOverride)和走过的步骤;
       * 不在跑时 null。见 `Work.meta`。 */
      runningMeta: {
        since: number;
        backend: AiBackend;
        model: string;
        steps: AnalysisStep[];
      } | null;
      /** The last work on it was stopped, but its CLI is not known to be over:
       * only a round with `evenIfUnstopped` starts. */
      unstopped?: true;
      /** Multi-model comparison: a summary of every slot for this match
       * (without the result body), ascending by createdAt. `stale` = getCached
       * would miss it (old PROMPT_VERSION, or written with the other
       * self-review setting). */
      slots: Array<{ key: string; createdAt: number; stale: boolean }>;
      /** doc.lastSlotKey; null when there is no document. */
      activeKey: string | null;
    }> {
      const runningNow = isRound(matchId);
      const meta = runningNow ? (works.get(matchId)?.meta ?? null) : null;
      const unstopped = isUnstopped(matchId) && { unstopped: true as const };
      const cached = await this.getCached(matchId);
      const settings = deps.getSettings();
      const lang: Language = settings.language ?? "zh";
      const doc = readSlottedDoc(deps.matchesDir, matchId, settings)?.doc;
      if (!doc)
        return {
          cached,
          lang,
          running: runningNow,
          runningMeta: meta,
          ...unstopped,
          slots: [],
          activeKey: null,
        };
      // Enumerating every slot is a need unique to getState
      // (resolveActiveSlot only yields the active one). doc.slots is a public
      // field of the exported AnalysisCacheDocV2 interface, and what we read
      // here is the shape itself, not a second judgment of "which slot to
      // read" -- that judgment still goes entirely through
      // resolveActiveSlot/toSlottedDoc and is not duplicated here.
      const slots = Object.entries(doc.slots)
        .map(([key, slot]) => ({
          key,
          createdAt: slot.createdAt,
          stale:
            slot.promptVersion !== PROMPT_VERSION ||
            !selfReviewMatches(slot.result, settings.aiSelfReview === true),
        }))
        .sort((a, b) => a.createdAt - b.createdAt);
      return {
        cached,
        lang,
        running: runningNow,
        runningMeta: meta,
        ...unstopped,
        slots,
        activeKey: doc.lastSlotKey,
      };
    },
    /** The slot's result tagged with the language it was generated in. With
     * no hit in the current language this is the other language's result,
     * read-only (spec §6.13); callers that act on the content (deep dive,
     * batch, coach reseed) compare `contentLang` with the current language. */
    async getCached(
      matchId: string,
      slotKey?: string,
    ): Promise<CachedAnalysisResult | null> {
      return cachedForPage(matchId, slotKey);
    },
  };
}
export type AnalysisService = ReturnType<typeof createAnalysisService>;
