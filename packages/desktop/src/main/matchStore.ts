import {
  checkStructuralCompleteness,
  type CompletenessCode,
  type GladMatch,
  type GladShuffle,
} from "@gladlog/parser";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { Worker } from "worker_threads";

import {
  atomicWriteFileSync,
  renameWithRetrySync,
} from "../shared/atomicWrite";
import { roundOutcomeOf } from "../shared/matchOutcome";
import { nullFiller, type RoundHead } from "../shared/roundOffsets";
import { mainEntryScript } from "./mainEntryScript";
import { carryMatchRecord } from "./matchRecord";

/** rounds.idx.json shape (written by roundsIdxWorker; size/mtime guard the
 * offsets against any rewrite of match.json). */
interface RoundsIdx {
  /** 1 = offsets only; 2 adds `heads` (GH #255 M4). Both open lazily; the
   * startup backfill upgrades a v1 sidecar to v2. */
  v: 1 | 2;
  fileSize: number;
  mtimeMs: number;
  arrayOpenEnd: number;
  arrayClose: number;
  rounds: Array<[number, number]>;
  /** v2: each round's head (id = its analysis-cache directory name, own
   * start time and outcome), in `rounds` order. */
  heads?: RoundHead[];
}

/** One shuffle round as MatchStore.roundLobbyMap reports it. */
export interface RoundOfLobby {
  lobbyId: string;
  /** Position in the lobby's `rounds` (the renderer's round tab index). */
  index: number;
  startTime: number | null;
  win: boolean | null;
}

// slimStoredDoc moved to src/shared/slimDoc.ts (single-source predicate): the
// whole-library migration script, the self-heal worker (slimWorker.ts) and the
// preload parse fallback all consume the same function.

/** LRU total-byte ceiling. The old version kept 2 **fully parsed object
 * graphs** by count (2 p75-sized matches ≈ 1-2GB resident in main, 2026-07-26
 * audit); with raw byte pass-through we only keep the original Buffer and cap
 * by total bytes — 256MB ≈ median size (77MB)×3, or p75 (167MB) + median. */
const LRU_MAX_BYTES = 256 * 1024 * 1024;
const LRU_MAX_ENTRIES = 2;

interface CacheEntry {
  id: string;
  data: Buffer;
}

class MatchLruCache {
  private entries: CacheEntry[] = [];

  private totalBytes(): number {
    return this.entries.reduce((s, e) => s + e.data.length, 0);
  }

  get(id: string): Buffer | undefined {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx === -1) return undefined;
    const entry = this.entries[idx]!;
    this.entries.splice(idx, 1);
    this.entries.unshift(entry);
    return entry.data;
  }

  set(id: string, data: Buffer): void {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx !== -1) {
      this.entries.splice(idx, 1);
    }
    // Single item over the cap (442MB-class shuffle): don't cache, let disk
    // reads go through the OS page cache.
    if (data.length > LRU_MAX_BYTES) return;
    this.entries.unshift({ id, data });
    while (
      this.entries.length > LRU_MAX_ENTRIES ||
      this.totalBytes() > LRU_MAX_BYTES
    ) {
      this.entries.pop();
    }
  }

  delete(id: string): void {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx !== -1) this.entries.splice(idx, 1);
  }

  clear(): void {
    this.entries = [];
  }
}

/**
 * Stream out the n-th line (0-based, line delimiter = \n, byte-for-byte
 * equivalent to `content.split("\n")[n]`, keeping the trailing \r of CRLF
 * files as-is). The old implementation read all of raw.txt and split it — to
 * get one line it paid "median 12MB / max 74MB read + whole-file split" in
 * main-thread freeze and transient garbage (2026-07-26 audit); here we scan
 * for \n in 1MB chunks (\n is single-byte in UTF-8, so chunk boundaries are
 * safe) and stop early on a hit. Out-of-range line numbers return null
 * (equivalent to split's undefined).
 */
export async function readNthLine(
  filePath: string,
  n: number,
): Promise<string | null> {
  const fh = await fsp.open(filePath, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    let newlines = 0;
    let collecting = n === 0;
    const parts: Buffer[] = [];
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break; // EOF: still collecting = last line has no \n
      const view = buf.subarray(0, bytesRead);
      let pos = 0;
      while (pos <= view.length) {
        const nl = view.indexOf(0x0a, pos);
        if (collecting) {
          const end = nl === -1 ? view.length : nl;
          parts.push(Buffer.from(view.subarray(pos, end)));
          if (nl !== -1) return Buffer.concat(parts).toString("utf-8");
          break; // line not finished, read the next chunk
        }
        if (nl === -1) break; // no more line starts in this chunk
        newlines++;
        pos = nl + 1;
        if (newlines === n) collecting = true;
      }
    }
    return collecting ? Buffer.concat(parts).toString("utf-8") : null;
  } finally {
    await fh.close();
  }
}

/** Does a stored document still need the background self-heal (one pass,
 * shared/healStoredDoc): not slimmed, no `statedStartTime` (T200), absorb
 * rows not yet known to name their victim (GH #256 Pa5), or a shuffle whose
 * rounds lack their lobby's instant (T446). */
export function needsHeal(meta: StoredMatchMeta): boolean {
  return (
    !meta.slimmed ||
    !meta.statedInstant ||
    !meta.absorbVictims ||
    (meta.kind === "shuffle" && !meta.lobbyInstant)
  );
}

/** Spawn slimWorker (out/main/slimWorker.js, an electron-vite build entry).
 * When vitest runs src directly that build output does not exist → fail
 * gracefully (self-heal is best-effort only).
 * The main bundle is ESM ("type":"module"), so __dirname does not exist — we
 * must use import.meta.dirname (agy review F1: with __dirname the call throws
 * ReferenceError, gets swallowed by the catch, and self-heal silently stops
 * working in production). The entry is found through `mainEntryScript`:
 * this module is bundled into out/main/chunks/, one level below it. */
function runSlimHealWorker(
  filePath: string,
  /** raw.txt beside it: the worker fills `statedStartTime` from its opening
   * lines; undefined = do not touch the field */
  rawPath?: string,
): Promise<{
  ok: boolean;
  changed?: boolean;
  statedComplete?: boolean;
  lobbyComplete?: boolean;
  absorbVictimsComplete?: boolean;
  roundLinesTotal?: Array<{ seq: number; lines: number }>;
}> {
  return new Promise((resolve) => {
    try {
      const worker = new Worker(
        mainEntryScript(import.meta.dirname, "slimWorker.js"),
        {
          workerData: { filePath, rawPath },
        },
      );
      worker.on("message", (msg) => {
        resolve(msg as { ok: boolean });
        void worker.terminate();
      });
      worker.on("error", () => {
        resolve({ ok: false });
        void worker.terminate();
      });
      worker.on("exit", (code) => {
        if (code !== 0) resolve({ ok: false });
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

function parseMatchFileInWorker(filePath: string): Promise<unknown | null> {
  return new Promise((resolve) => {
    const code = `
      const { parentPort, workerData } = require('worker_threads');
      const { readFileSync } = require('fs');
      try {
        const content = readFileSync(workerData.filePath, 'utf8');
        const parsed = JSON.parse(content);
        parentPort.postMessage({ success: true, data: parsed });
      } catch (err) {
        parentPort.postMessage({ success: false, error: err.message });
      }
    `;
    const worker = new Worker(code, {
      eval: true,
      workerData: { filePath },
    });
    worker.on("message", (msg) => {
      if (msg.success) {
        resolve(msg.data);
      } else {
        resolve(null);
      }
      worker.terminate();
    });
    worker.on("error", () => {
      resolve(null);
      worker.terminate();
    });
    worker.on("exit", (code) => {
      if (code !== 0) {
        resolve(null);
      }
    });
  });
}

export interface StoredMatchMeta {
  id: string;
  kind: "match" | "shuffle";
  bracket: string;
  zoneId: string;
  startTime: number;
  endTime: number;
  result: string;
  storedAt: number;
  // ── Rich-row fields (2026-07-17 backlog #7) — all optional; when an old
  //    index row lacks them the list falls back to the plain-text style.
  //    Old data can be backfilled once via rebuildIndex(). ──
  durationS?: number;
  /** Average personal rating of our team; null when no rating data. */
  avgRating?: number | null;
  /** The two spec groups [ours, theirs] (only the ids rendering needs, no
   * names). */
  teams?: Array<Array<{ specId: number; classId: number }>>;
  /** Recording character's name (to tell multi-character records apart; old
   * rows lack it → backfilled by rebuilding the index). */
  playerName?: string;
  /** The recorder's own personal rating (used for the rating curve; the team
   * average avgRating is kept as a fallback). */
  playerRating?: number | null;
  /** The recorder's spec / class in this match (the record page's character
   * avatar). Old rows lack it → backfilled by rebuildIndex. */
  playerSpecId?: number;
  playerClassId?: number;
  /** Number of events in this match (definition: see EVENT_ARRAY_FIELDS —
   * only the caster-side arrays are summed). Used by the developer page's fact
   * card: computing it on demand means walking the whole doc, exactly the long
   * task the lazily-expanded tree exists to avoid, so it is computed at write
   * time. Field missing = an old row that never computed it (rebuildIndex can
   * backfill); 0 = genuinely no events. */
  eventCount?: number;
  /** The doc has been slimmed per the slim predicate (slim at write time /
   * backfilled by the whole-library migration). Missing = old fat file, and
   * the read path uses that to trigger background self-heal. */
  slimmed?: boolean;
  /** The stored doc carries `statedStartTime` — written by the parser (a
   * document stored since 2026-11-11), or backfilled from raw.txt's opening
   * line by the self-heal worker (pipeline T200). Missing = stored before
   * the parser kept it: the read path queues the heal, and until it has run
   * analysis reads the document's dated rules through the zone-uncertainty
   * band. */
  statedInstant?: boolean;
  /** A stored Solo Shuffle's rounds carry `lobbyStatedStartTime` — written by
   * the parser (pipeline T268), or backfilled from round 0's
   * `statedStartTime` by the self-heal worker (T446). Missing on a shuffle =
   * stored before the parser kept it: the read path queues the heal, and
   * until it has run each round of the report reads its own opening as the
   * lobby. Not used for a match (it has no lobby). */
  lobbyInstant?: boolean;
  /** Every absorb row of the stored doc names its victim (`victimId`) —
   * written by the parser since 00ee71108 (2026-08-23), backfilled from
   * raw.txt by the self-heal worker for a document stored before
   * (GH #256 Pa5). Missing = not known yet: the read path queues the heal,
   * which checks the rows and only rewrites the doc when one lacks it. */
  absorbVictims?: boolean;
  /** Per-round {seq: sequenceNumber, lines: linesTotal} for a shuffle
   * (ascending seq) — used by rawLine provenance to compute the raw.txt line
   * offset (predicate: seq < roundSeq; round numbers are not guaranteed to
   * start at 0 or be contiguous, so seq must be carried), avoiding parsing the
   * whole doc just to fetch one line. */
  roundLinesTotal?: Array<{ seq: number; lines: number }>;
  /** Per-round win/loss + that round's enemy specs for a shuffle (ascending
   * seq; the 1e convention: win rate is per round and the matchup dimension
   * uses the round's enemy group — a shuffle swaps sides every round, and
   * meta.teams only holds the R1 roster).
   * Old rows lack it → backfilled by rebuildIndex. `undecided: true` marks a
   * round the log names no winner for (`roundWin` null; B290 review #1):
   * `win` is false there but it is no loss. Rows stored before B290c lack
   * the mark (an undecided round reads as a loss until rebuildIndex). */
  roundStats?: Array<{
    win: boolean;
    undecided?: true;
    enemySpecIds: number[];
  }>;
  /** `roundStats` was written with the `undecided` mark (B290c on): its
   * `win: false` rounds are losses. Absent on rows stored before — read as
   * 0.3.2 read them (`matchOutcome`, user ruling 12-10). */
  roundOutcomesMarked?: true;
  /** Structural completeness codes from the parser's
   * checkStructuralCompleteness (shuffle not 6 rounds, a round with no
   * decisive death, roster size off for the bracket, match with no result),
   * deduplicated. `[]` = checked and complete; missing = an old row that was
   * never checked (rebuildIndex backfills). Measured 2026-08-29 over the
   * 1245-match corpus: 15/494 docs flagged (14 partial shuffles, 1 2v2 with a
   * 3-player roster). The list row shows a "partial" badge when non-empty. */
  structuralIssues?: CompletenessCode[];
}

/** Distinct completeness codes for a doc (order of first occurrence). */
function structuralIssueCodes(
  doc: GladMatch | GladShuffle,
): CompletenessCode[] {
  const out: CompletenessCode[] = [];
  for (const i of checkStructuralCompleteness(doc)) {
    if (!out.includes(i.code)) out.push(i.code);
  }
  return out;
}

/**
 * id → on-disk directory name. Must be INJECTIVE (GH #38 hardening,
 * 2026-09-22): the old `replace(/[^A-Za-z0-9._-]/g, "_")` collapsed distinct
 * ids onto one directory, and store() of the second id rmSync'd the first
 * match's files while the index kept both rows — a phantom duplicate whose
 * raw.txt / match.json belonged to the other match.
 *
 * Production ids are 8-hex FNV-1a content hashes (parser `compose.ts`) and
 * pass through verbatim — 1,095/1,095 directories of the local library — so
 * the on-disk layout does not change. Only characters outside
 * `[A-Za-z0-9._-]` are `%xx`-escaped (`%` itself included, so the mapping
 * inverts; code units above 0xff as `%uXXXX`). A leading `.` or `_` is
 * escaped too, because init()'s reconcile skips hidden and `_`-prefixed
 * entries (`_index.ndjson`) and would otherwise never re-index such a match.
 */
const safeName = (id: string): string => {
  const esc = (c: string): string => {
    const code = c.charCodeAt(0);
    return code > 0xff
      ? `%u${code.toString(16).padStart(4, "0")}`
      : `%${code.toString(16).padStart(2, "0")}`;
  };
  const body = id.replace(/[^A-Za-z0-9._-]/g, esc);
  return /^[._]/.test(body) ? esc(body[0]!) + body.slice(1) : body;
};

interface RosterUnitLike {
  kind?: string;
  name?: string;
  specId?: number;
  classId?: number;
  info?: { teamId?: number; personalRating?: number } | null;
}

/**
 * What "event count" means (the developer page's fact card).
 *
 * **Only the caster-side arrays are summed**: one hit is stored twice — in the
 * caster's damageOut and in the target's damageIn — so counting both would
 * count every log line twice and the number could no longer be compared
 * against linesTotal. advancedSamples are periodic position/resource samples,
 * not log events, and are excluded too.
 *
 * Both store() and rebuildIndex() compute this through metaExtras: one
 * definition, two consumers — do not write another summation elsewhere.
 */
const EVENT_ARRAY_FIELDS = [
  "damageOut",
  "healOut",
  "absorbsOut",
  "casts",
  "petCasts",
  "auraEvents",
  "actionsOut",
  "deaths",
  "unconsciousEvents",
] as const;

/** Per-round win/loss + matchup specs for a shuffle (1e): shared by store and
 * rebuildIndex.
 * Degenerate rows missing playerTeamId: win=false, empty enemy group — the
 * consumer (dashboard) skips them as "no round data", so nothing is
 * miscounted. */
function shuffleRoundStats(
  rounds: Array<{
    winningTeamId?: number | null;
    playerTeamId?: number | null;
    sequenceNumber?: number;
    units?: Record<string, RosterUnitLike>;
  }>,
): Array<{ win: boolean; undecided?: true; enemySpecIds: number[] }> {
  return [...rounds]
    .sort((a, b) => (a.sequenceNumber ?? 0) - (b.sequenceNumber ?? 0))
    .map((r) => {
      const enemySpecIds: number[] = [];
      if (r.playerTeamId != null) {
        for (const u of Object.values(r.units ?? {})) {
          if (u.kind !== "Player" || !u.info) continue;
          if (u.info.teamId !== r.playerTeamId)
            enemySpecIds.push(u.specId ?? 0);
        }
      }
      enemySpecIds.sort((a, b) => a - b);
      // the one round reading (`roundOutcomeOf`): no winner in the log is
      // undecided, not a loss (B290 review #1)
      const outcome = roundOutcomeOf(r);
      return {
        win: outcome === "win",
        ...(outcome === "undecided" ? { undecided: true as const } : {}),
        enemySpecIds,
      };
    });
}

/** Extract the rich-row fields from a match doc (at store time the full doc is
 * already in hand, so this costs zero extra IO). */
function metaExtras(src: {
  startTime: number;
  endTime: number;
  playerTeamId?: number;
  playerId?: string;
  units?: Record<string, RosterUnitLike>;
}): Pick<
  StoredMatchMeta,
  | "durationS"
  | "avgRating"
  | "teams"
  | "playerName"
  | "playerRating"
  | "playerSpecId"
  | "playerClassId"
  | "eventCount"
> {
  const durationS = Math.max(
    0,
    Math.round((src.endTime - src.startTime) / 1000),
  );
  const own: Array<{ specId: number; classId: number }> = [];
  const foe: Array<{ specId: number; classId: number }> = [];
  const ratings: number[] = [];
  // Event count: sum of the caster-side arrays over all units (pets/NPCs
  // included); for the exact definition see EVENT_ARRAY_FIELDS
  let eventCount = 0;
  for (const u of Object.values(src.units ?? {})) {
    const bag = u as unknown as Record<string, unknown>;
    for (const f of EVENT_ARRAY_FIELDS) {
      const arr = bag[f];
      if (Array.isArray(arr)) eventCount += arr.length;
    }
    if (u.kind !== "Player" || !u.info) continue;
    const entry = { specId: u.specId ?? 0, classId: u.classId ?? 0 };
    if (u.info.teamId === src.playerTeamId) {
      own.push(entry);
      if (
        typeof u.info.personalRating === "number" &&
        u.info.personalRating > 0
      )
        ratings.push(u.info.personalRating);
    } else {
      foe.push(entry);
    }
  }
  const avgRating = ratings.length
    ? Math.round(ratings.reduce((s, r) => s + r, 0) / ratings.length)
    : null;
  // The recorder: character name (to tell characters apart) + personal rating
  // (so the curve no longer feeds on the team average)
  const recorder = src.playerId ? src.units?.[src.playerId] : undefined;
  const playerName = recorder?.name;
  const playerRating =
    typeof recorder?.info?.personalRating === "number" &&
    recorder.info.personalRating > 0
      ? recorder.info.personalRating
      : null;
  return {
    durationS,
    avgRating,
    teams: [own, foe],
    playerName,
    playerRating,
    ...(recorder?.specId ? { playerSpecId: recorder.specId } : {}),
    ...(recorder?.classId ? { playerClassId: recorder.classId } : {}),
    eventCount,
  };
}

/** A match whose files are written to a staging directory and await
 * `MatchStore.commitStaged` (GH #149). */
export interface StagedMatch {
  id: string;
  meta: StoredMatchMeta;
  /** absolute; under the store's root, `.`-prefixed so init() never indexes
   * it as it is. The worker's (`STAGED_PREFIX`) is complete by construction
   * and survives a crash (`takeStagedLeftBehind`); store()'s own `.tmp-` is
   * removed by init(). */
  stagingDir: string;
}

interface PreparedMatch {
  id: string;
  meta: StoredMatchMeta;
  data: unknown;
}

/** The meta row and the stored document of a parsed match — what store() and
 * the worker's stageMatch both write (one definition, two callers). Null for a
 * shuffle with no round. */
function prepareStoredMatch(
  item: GladMatch | GladShuffle,
  storedAt: number,
): PreparedMatch | null {
  if (item.kind === "shuffle") {
    const first = item.rounds[0];
    if (!first) return null;
    const id = first.id;
    const meta: StoredMatchMeta = {
      id,
      kind: "shuffle",
      bracket: first.bracket,
      zoneId: first.zoneId,
      startTime: item.startTime,
      endTime: item.endTime,
      result: String(item.result),
      storedAt,
      // Take the roster from round 1 (a shuffle swaps sides every round, so
      // round 1 is the entry roster); take the duration over the whole run.
      ...metaExtras(first as unknown as Parameters<typeof metaExtras>[0]),
      durationS: Math.max(
        0,
        Math.round((item.endTime - item.startTime) / 1000),
      ),
      // Slim at write time (the compose layer already trimmed params); the
      // offset table lets rawLine work without parsing
      slimmed: true,
      statedInstant: true, // the parser wrote statedStartTime on every round
      // and lobbyStatedStartTime (T268) — read off the rounds stored, not
      // assumed (codex 85-tk-L2-T446-1 #4: the field is optional on the
      // accepted input)
      lobbyInstant: item.rounds.every(
        (r) => r.lobbyStatedStartTime !== undefined,
      ),
      absorbVictims: true, // and every absorb row's victimId
      roundLinesTotal: [...item.rounds]
        .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
        .map((r) => ({ seq: r.sequenceNumber, lines: r.linesTotal })),
      roundStats: shuffleRoundStats(
        item.rounds as unknown as Parameters<typeof shuffleRoundStats>[0],
      ),
      roundOutcomesMarked: true,
      structuralIssues: structuralIssueCodes(item),
    };
    const data = {
      ...item,
      rawLines: undefined,
      rounds: item.rounds.map((r) => ({ ...r, rawLines: undefined })),
    };
    return { id, meta, data };
  }
  const id = item.id;
  const meta: StoredMatchMeta = {
    id,
    kind: "match",
    bracket: item.bracket,
    zoneId: item.zoneId,
    startTime: item.startTime,
    endTime: item.endTime,
    result: String(item.result),
    storedAt,
    ...metaExtras(item as unknown as Parameters<typeof metaExtras>[0]),
    slimmed: true, // slim at write time (compose already trimmed params)
    statedInstant: true, // the parser wrote statedStartTime
    absorbVictims: true, // and every absorb row's victimId
    structuralIssues: structuralIssueCodes(item),
  };
  return { id, meta, data: { ...item, rawLines: undefined } };
}

/** Does `<root>/<id>/meta.json` exist and parse? (store()'s dedup guard: an
 * indexed id whose meta.json is missing or corrupt is re-written.) */
function storedMetaIntact(rootDir: string, id: string): boolean {
  try {
    JSON.parse(readFileSync(join(rootDir, safeName(id), "meta.json"), "utf-8"));
    return true;
  } catch {
    return false;
  }
}

/** Does `<root>/<id>/meta.json` parse AND name this id — a directory init()
 * would index? (The worker's dedup; see stageMatch.) */
function storedMetaNamesId(rootDir: string, id: string): boolean {
  try {
    const meta = JSON.parse(
      readFileSync(join(rootDir, safeName(id), "meta.json"), "utf-8"),
    ) as { id?: unknown };
    return meta.id === id;
  } catch {
    return false;
  }
}

/** A meta.json read three ways: a usable row, not one (missing, not JSON, no
 * id), or a file that is there and could not be read. */
function readMetaFile(
  path: string,
):
  | { state: "ok"; meta: StoredMatchMeta }
  | { state: "none" }
  | { state: "unreadable" } {
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? { state: "none" }
      : { state: "unreadable" };
  }
  try {
    const meta = JSON.parse(text) as StoredMatchMeta | null;
    if (meta && typeof meta.id === "string" && meta.id)
      return { state: "ok", meta };
  } catch {
    /* not JSON */
  }
  return { state: "none" };
}

/** Is the file there? `unknown` when the lookup itself failed. */
function fileThere(path: string): "there" | "absent" | "unknown" {
  try {
    statSync(path);
    return "there";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "absent" : "unknown";
  }
}

function writeStagedFiles(
  stagingDir: string,
  prepared: PreparedMatch,
  rawLines: readonly string[],
): void {
  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(stagingDir, { recursive: true });
  writeFileSync(
    join(stagingDir, "meta.json"),
    JSON.stringify(prepared.meta, null, 2),
  );
  writeFileSync(
    join(stagingDir, "match.json"),
    JSON.stringify({
      schemaVersion: 1,
      storedAt: prepared.meta.storedAt,
      kind: prepared.meta.kind,
      data: prepared.data,
    }),
  );
  // Retention invariant (GH #100, docs/log-observability-audit.md "Raw-log
  // retention invariant"): raw.txt is the ONLY copy of what match.json does
  // not materialise — slim.ts trims params 13+, and L3 keeps no facing, no
  // periodic-energize, no enchant events, no undecoded advanced fields. Do
  // not drop, truncate or lossily replace it until every audit-listed field
  // has a verified lossless replacement.
  writeFileSync(join(stagingDir, "raw.txt"), rawLines.join("\n") + "\n");
}

let stageSeq = 0;

/** A staging directory the worker is still writing: init() removes one a
 * crash left behind. */
const STAGE_WRITING_PREFIX = ".stage-";
/** A staging directory whose three files are all written: the worker renames
 * `.stage-…` to `.staged-…` as its last step, so the name itself says the
 * copy is whole. init() leaves it; the start commits one a crash left
 * behind (`takeStagedLeftBehind`, GH #214). */
export const STAGED_PREFIX = ".staged-";

/**
 * The log worker's half of a store (GH #149, runs in the worker process):
 * write a parsed match's three files into a staging directory under the
 * store's root and return the meta for `MatchStore.commitStaged`. The worker
 * used to post the whole document to main — a structured clone of 405–669 MB
 * on the two largest archived shuffles, which main then deserialized
 * (1.3–1.5 s) and JSON.stringified to disk (0.7–2.0 s) on its own thread.
 *
 * Returns null when there is nothing to store: a shuffle with no round, or a
 * match already on disk whose meta.json names this id. That is store()'s
 * dedup read from the disk, because the worker has no index: a directory
 * whose meta.json carries its id is one init() indexes, so main holds it;
 * anything weaker (missing, corrupt, `{}`) is staged and main decides in
 * commitStaged (codex review 2026-11-06: a bare "parses" check skipped a
 * match init() could not recover). A failed write removes its own staging
 * directory before rethrowing, so the caller's full-payload fallback leaves
 * no copy behind.
 *
 * The files are written under `.stage-…` and the directory is renamed to
 * `.staged-…` once all three are down. From then on the copy does not depend
 * on the source log: if the app dies before main commits it, the next start
 * commits it (`takeStagedLeftBehind`; GH #214: the log could be overwritten
 * in that window and the checkpoint moved on, and init() used to delete the
 * only copy).
 */
export function stageMatch(
  rootDir: string,
  item: GladMatch | GladShuffle,
  storedAt: number,
): StagedMatch | null {
  const prepared = prepareStoredMatch(item, storedAt);
  if (!prepared || storedMetaNamesId(rootDir, prepared.id)) return null;
  const tail = `${safeName(prepared.id)}-${process.pid}-${++stageSeq}`;
  const writingDir = join(rootDir, `${STAGE_WRITING_PREFIX}${tail}`);
  const stagingDir = join(rootDir, `${STAGED_PREFIX}${tail}`);
  try {
    writeStagedFiles(writingDir, prepared, item.rawLines);
    renameWithRetrySync(writingDir, stagingDir);
  } catch (e) {
    try {
      rmSync(writingDir, { recursive: true, force: true });
    } catch {
      /* init() removes it on the next start */
    }
    throw e;
  }
  return { id: prepared.id, meta: prepared.meta, stagingDir };
}

export class MatchStore {
  private index = new Map<string, StoredMatchMeta>();
  private now: () => number;
  private lru = new MatchLruCache();
  private rebuildInFlight: Promise<{ updated: number; failed: number }> | null =
    null;

  constructor(
    private rootDir: string,
    opts?: { now?: () => number },
  ) {
    this.now = opts?.now ?? Date.now;
    mkdirSync(rootDir, { recursive: true });
  }

  private indexPath = () => join(this.rootDir, "_index.ndjson");

  private appendIndexLine(meta: StoredMatchMeta): void {
    appendFileSync(this.indexPath(), JSON.stringify(meta) + "\n");
  }

  private rewriteIndex(): void {
    atomicWriteFileSync(
      this.indexPath(),
      [...this.index.values()].map((m) => JSON.stringify(m)).join("\n") +
        (this.index.size ? "\n" : ""),
    );
  }

  init(): StoredMatchMeta[] {
    this.index.clear();
    this.lru.clear();
    // 1) Fast path: one read of the append-only index (dedup by id, last wins).
    try {
      const raw = readFileSync(this.indexPath(), "utf-8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const meta = JSON.parse(line) as StoredMatchMeta;
          if (typeof meta.id === "string") this.index.set(meta.id, meta);
        } catch {
          /* skip corrupt line */
        }
      }
    } catch {
      /* no index file → migrate below */
    }
    // 2) Reconcile with the per-dir source of truth (cheap: dir NAMES only).
    //    Use Sets so reconciliation is O(N), not O(N^2).
    let names: string[] = [];
    try {
      names = readdirSync(this.rootDir);
    } catch {
      /* empty */
    }
    // A staging directory left by a crash while it was being written
    // (store()'s `.tmp-`, the worker's `.stage-`, GH #149) is never a match:
    // remove it. init() runs before the log worker starts, so none is in
    // flight. Best effort: a directory Windows still holds open (EPERM /
    // EBUSY) is left for a later start rather than failing init(), which
    // runs before the window opens (codex review 2026-11-06).
    for (const n of names)
      if (n.startsWith(".tmp-") || n.startsWith(STAGE_WRITING_PREFIX))
        try {
          rmSync(join(this.rootDir, n), { recursive: true, force: true });
        } catch {
          /* retried on the next start */
        }
    const nameSet = new Set(
      names.filter((n) => !n.startsWith(".") && !n.startsWith("_")),
    );
    const indexedDirs = new Set(
      [...this.index.values()].map((m) => safeName(m.id)),
    );
    let repaired = false;
    // Recover dirs present on disk but missing from the index (crash between
    // dir write and index append).
    for (const name of nameSet) {
      if (indexedDirs.has(name)) continue;
      try {
        const meta = JSON.parse(
          readFileSync(join(this.rootDir, name, "meta.json"), "utf-8"),
        ) as StoredMatchMeta;
        if (typeof meta.id === "string") {
          this.index.set(meta.id, meta);
          this.appendIndexLine(meta);
          repaired = true;
        }
      } catch {
        /* corrupt directory → skip */
      }
    }
    // Drop index entries whose dir is gone.
    for (const [id] of [...this.index]) {
      if (!nameSet.has(safeName(id))) {
        this.index.delete(id);
        repaired = true;
      }
    }
    // No index file at all → write one (migration); or repair.
    if (!existsSync(this.indexPath()) || repaired) this.rewriteIndex();
    return this.list();
  }

  /**
   * Finished staging directories a previous run left behind (GH #214): the
   * worker staged a match and the app died before main committed it. Each is
   * a whole match and may be the only copy -- the log it came from can have
   * been overwritten and the checkpoint moved past it -- so the caller
   * commits it the way a live one is committed (`recoverStagedMatches` in
   * workerMessageHandler.ts: commitStaged, recording link, announcement).
   * Call it after init() and before the log worker starts, so no directory
   * listed here is one the worker is still about to post.
   *
   * What is not a staged match is removed: no meta.json, one that does not
   * parse or names no id, or a directory missing match.json or raw.txt (a
   * damaged or half-restored copy must not shadow a replay from the log).
   * What could not be READ is left where it is for the next start -- a
   * transient error (EMFILE, EACCES, EBUSY) says nothing about the copy --
   * and so is a staged copy whose match directory cannot be read: replacing
   * that directory would also drop the analysis files in it.
   */
  takeStagedLeftBehind(): StagedMatch[] {
    let names: string[];
    try {
      names = readdirSync(this.rootDir);
    } catch {
      return [];
    }
    const out: StagedMatch[] = [];
    for (const n of names.sort()) {
      if (!n.startsWith(STAGED_PREFIX)) continue;
      const stagingDir = join(this.rootDir, n);
      const staged = readMetaFile(join(stagingDir, "meta.json"));
      if (staged.state === "unreadable") continue;
      const payload = ["match.json", "raw.txt"].map((f) =>
        fileThere(join(stagingDir, f)),
      );
      // "cannot tell" is not "missing": the copy stays for the next start
      if (payload.includes("unknown")) continue;
      const whole = staged.state === "ok" && !payload.includes("absent");
      if (!whole) {
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          /* retried on the next start */
        }
        continue;
      }
      const inPlace = readMetaFile(
        join(this.rootDir, safeName(staged.meta.id), "meta.json"),
      );
      if (inPlace.state === "unreadable") continue;
      out.push({ id: staged.meta.id, meta: staged.meta, stagingDir });
    }
    return out;
  }

  store(item: GladMatch | GladShuffle): {
    stored: boolean;
    meta: StoredMatchMeta | null;
  } {
    const prepared = prepareStoredMatch(item, this.now());
    if (!prepared) return { stored: false, meta: null };
    const { id } = prepared;
    // Already indexed — dedup, UNLESS the on-disk meta.json is missing or
    // corrupt: then fall through and re-write to self-heal the files.
    if (this.index.has(id) && storedMetaIntact(this.rootDir, id))
      return { stored: false, meta: this.index.get(id)! };
    const stagingDir = join(this.rootDir, `.tmp-${safeName(id)}`);
    writeStagedFiles(stagingDir, prepared, item.rawLines);
    return this.commitStaged({ id, meta: prepared.meta, stagingDir });
  }

  /**
   * Second half of a store whose files were written elsewhere (GH #149: the
   * log worker stages a live match itself — `stageMatch` — and posts only the
   * meta, instead of a structured clone of the whole document that main then
   * had to deserialize and JSON.stringify on its own thread). Moves the
   * staging directory into place and indexes the meta: a rename and an index
   * append, milliseconds whatever the match size. Dedup is the same as
   * store()'s: an indexed id with an intact meta.json drops the staged copy.
   */
  commitStaged(
    staged: StagedMatch,
    opts?: {
      /** A copy a previous run left behind (`takeStagedLeftBehind`), not one
       * the worker just posted. Two differences. The match in place is read
       * three ways: one whose meta.json names this id wins and the copy
       * goes; one whose meta.json cannot be READ is not replaced -- the call
       * throws and both stay for the next start (replacing would drop the
       * analysis files beside it on a transient error); anything else is
       * replaced. And a shuffle's per-round sidecar is left to the startup
       * backfill (one worker at a time): several commits in a row before
       * the window is up would start one worker each. */
      recovered?: boolean;
    },
  ): {
    stored: boolean;
    meta: StoredMatchMeta | null;
  } {
    const { id, meta, stagingDir } = staged;
    if (opts?.recovered) {
      const inPlace = readMetaFile(
        join(this.rootDir, safeName(id), "meta.json"),
      );
      if (inPlace.state === "unreadable")
        throw new Error(`meta.json of stored match ${id} cannot be read`);
      if (inPlace.state === "ok" && inPlace.meta.id === id) {
        rmSync(stagingDir, { recursive: true, force: true });
        return { stored: false, meta: this.index.get(id) ?? inPlace.meta };
      }
    } else if (this.index.has(id) && storedMetaIntact(this.rootDir, id)) {
      rmSync(stagingDir, { recursive: true, force: true });
      return { stored: false, meta: this.index.get(id)! };
    }
    const finalDir = join(this.rootDir, safeName(id));
    // the same match's review record survives the replacement (GH #262)
    carryMatchRecord(finalDir, stagingDir);
    rmSync(finalDir, { recursive: true, force: true });
    renameWithRetrySync(stagingDir, finalDir);
    this.index.set(id, meta);
    this.appendIndexLine(meta);
    // perf-1: build the per-round sidecar right away — the user typically opens
    // a match moments after it lands, and the worker beats the click.
    if (meta.kind === "shuffle" && !opts?.recovered)
      this.queueRoundsIdxBuild(id);
    this.onStored?.(id);
    return { stored: true, meta };
  }

  /**
   * A one-shot backfill triggered by the user (DevPanel button): read
   * match.json directory by directory, re-extract the rich-row fields and
   * rewrite meta.json + the index. Old rows missing the fields is the normal
   * case (rendering falls back), so this never runs automatically.
   *
   * Parsing happens in a worker (the old synchronous version did
   * readFileSync + JSON.parse per match on the main thread: per the measured
   * distribution, 794 matches ≈ 83GB of disk reads + 6-10 minutes of pure
   * freeze — one click = the app hangs, 2026-07-26 audit); main only pays for
   * the structured clone + metaExtras, and yields naturally at the await
   * between matches. The IPC invoke semantics are unchanged (the handler
   * already returned a Promise).
   */
  async rebuildIndex(
    onProgress?: (p: { i: number; n: number; id: string }) => void,
  ): Promise<{ updated: number; failed: number }> {
    // Single-flight (agy review #1): a whole-library rebuild takes minutes; if
    // the records page unmounts and remounts, the button's running state is
    // lost, and another click would start a second concurrent rebuild — two
    // loops writing the same meta.json files and this.index at once. If one is
    // in flight, join it instead of starting a new loop (a joiner's onProgress
    // therefore receives nothing — there is only one loop, and only one
    // progress stream).
    if (this.rebuildInFlight) return this.rebuildInFlight;
    this.rebuildInFlight = this.doRebuildIndex(onProgress).finally(() => {
      this.rebuildInFlight = null;
    });
    return this.rebuildInFlight;
  }

  private async doRebuildIndex(
    onProgress?: (p: { i: number; n: number; id: string }) => void,
  ): Promise<{ updated: number; failed: number }> {
    this.lru.clear();
    let updated = 0;
    let failed = 0;
    const all = [...this.index];
    let i = 0;
    for (const [id, meta] of all) {
      i++;
      const next = await this.rebuiltMeta(id, meta);
      if (next) {
        this.index.set(id, next);
        updated++;
      } else {
        failed++;
      }
      onProgress?.({ i, n: all.length, id });
    }
    this.rewriteIndex();
    return { updated, failed };
  }

  /**
   * Re-derive a single match: read match.json → re-forge the rich-row fields
   * → write meta.json back. Returns the new meta on success (the caller is
   * responsible for putting it back into this.index), null on failure.
   * rebuildIndex (whole library) and reparse (developer page, single match)
   * share this one piece, so the two "rebuild meta" paths cannot each grow
   * their own version and drift apart later.
   */
  private async rebuiltMeta(
    id: string,
    meta: StoredMatchMeta,
  ): Promise<StoredMatchMeta | null> {
    try {
      const doc = (await parseMatchFileInWorker(
        join(this.rootDir, safeName(id), "match.json"),
      )) as { kind: string; data: Record<string, unknown> } | null;
      if (!doc) return null;
      const src =
        doc.kind === "shuffle"
          ? (doc.data as { rounds?: unknown[] }).rounds?.[0]
          : doc.data;
      if (!src) return null;
      const next: StoredMatchMeta = {
        ...meta,
        ...metaExtras(src as Parameters<typeof metaExtras>[0]),
        // The stored doc is the parsed doc minus rawLines, which the
        // completeness predicate never reads.
        structuralIssues: structuralIssueCodes(
          doc.data as unknown as GladMatch | GladShuffle,
        ),
      };
      if (doc.kind === "shuffle") {
        next.durationS = Math.max(
          0,
          Math.round((meta.endTime - meta.startTime) / 1000),
        );
        const rounds = (doc.data as { rounds?: unknown[] }).rounds;
        if (Array.isArray(rounds) && rounds.length > 0) {
          next.roundStats = shuffleRoundStats(
            rounds as Parameters<typeof shuffleRoundStats>[0],
          );
          next.roundOutcomesMarked = true;
        }
      }
      writeFileSync(
        join(this.rootDir, safeName(id), "meta.json"),
        JSON.stringify(next, null, 2),
      );
      return next;
    } catch {
      return null;
    }
  }

  /**
   * Developer page, right column "re-parse this match": re-derive only this
   * one match, touching nothing else.
   * The index line is persisted too — otherwise a restart falls back to the
   * old meta and the user thinks the button did nothing.
   */
  async reparse(id: string): Promise<{ ok: boolean }> {
    const meta = this.index.get(id);
    if (!meta) return { ok: false };
    const next = await this.rebuiltMeta(id, meta);
    if (!next) return { ok: false };
    this.index.set(id, next);
    this.lru.delete(id);
    this.rewriteIndex();
    return { ok: true };
  }

  /**
   * The on-disk directory of this match (used by the developer page's
   * "open matches/&lt;id&gt;/").
   * Only ids present in the index are accepted — no opening for the renderer
   * to turn an arbitrary string into a shell.openPath argument.
   */
  dirOf(id: string): string | null {
    if (!this.index.has(id)) return null;
    return join(this.rootDir, safeName(id));
  }

  /**
   * Intent guard (BACKLOG #26 Task 2): lazy, best-effort raw.txt read for the
   * rawStreams pipeline (candidateFindings.ts's `castFailedInWindow` guard).
   * Same directory-resolution rule as `dirOf`/`rawLine` (only indexed ids,
   * `safeName`-escaped). `null` covers every failure mode uniformly — missing
   * file (old archive predates raw.txt retention, or it was never written),
   * permission error, id not in the index — every caller must treat `null`
   * exactly like `parseRawStreams(null, ...)`'s `available:false`, never
   * throw (Global Constraint, docs/superpowers/plans/2026-08-15-raw-
   * streams.md).
   */
  async readRawText(id: string): Promise<string | null> {
    if (!this.index.has(id)) return null;
    try {
      return await fsp.readFile(
        join(this.rootDir, safeName(id), "raw.txt"),
        "utf-8",
      );
    } catch {
      return null;
    }
  }

  list(): StoredMatchMeta[] {
    return [...this.index.values()].sort((a, b) => b.startTime - a.startTime);
  }

  page(opts: { before?: number; limit: number }): StoredMatchMeta[] {
    const limit = Math.max(1, Math.min(500, Math.floor(opts.limit || 0)));
    const before = Number.isFinite(opts.before as number)
      ? (opts.before as number)
      : Infinity;
    return this.list()
      .filter((m) => m.startTime < before)
      .slice(0, limit);
  }

  /**
   * Raw byte pass-through for the doc (the 2026-07-26 audit's root fix):
   * return the **raw bytes** of match.json, and parse only at the final
   * consumer (JSON.parse in the preload layer + the slimStoredDoc fallback).
   * The old path materialized one median-77MB doc on three separate heaps —
   * worker/main/renderer (a 426MB match measured ~5GB peak across the three) —
   * and main's LRU also kept 2 full object graphs resident; now main holds only
   * the Buffer read by async IO, and the LRU is capped by bytes.
   *
   * Self-healing of old fat files (meta without the slimmed flag) is pushed
   * down into slimWorker: parse → slim → atomic rewrite → update meta, all in
   * the background, no longer blocking the open path — this call still returns
   * the fat bytes, and the consumer runs them through the shared slim
   * predicate after parsing, so what the product sees matches the old path.
   */
  async get(id: string): Promise<Buffer | null> {
    if (!this.index.has(id)) return null;
    const cached = this.lru.get(id);
    if (cached !== undefined) return cached;
    try {
      const file = join(this.rootDir, safeName(id), "match.json");
      // taken before the read: a backfill that finishes while this open is
      // reading the old file must still be waited for (codex T469-1d)
      const pendingBefore = this.absorbBackfillPending(id);
      const inFlightBefore = this.healing.get(id);
      const buf = await fsp.readFile(file);
      this.noteAbsorbVictims(id, buf);
      const meta = this.index.get(id);
      // decided before the heal is queued (queueing records the attempt);
      // bytes that name a victim need nothing, whatever was pending
      const backfill =
        !buf.includes('"victimId"') &&
        (pendingBefore || this.absorbBackfillPending(id));
      const heal =
        (meta && needsHeal(meta) ? this.queueSlimHeal(id) : undefined) ??
        inFlightBefore;
      // GH #256 Pa5 (codex T469-1 #1): a doc whose absorb rows name no victim
      // would show no shield credit until reopened — this open waits for the
      // backfill and hands over the healed bytes. Only a doc stored before
      // 00ee71108 ever waits, once a session at most (2 of 203 in the local
      // library); a heal that cannot backfill (no raw.txt, already tried this
      // session) is not waited for (codex T469-1b #3).
      if (backfill) {
        if (heal) await heal;
        // whatever the pass wrote, hand over (and cache) the doc as it is on
        // disk now, never the bytes read before it ran (codex T469-1b #1)
        const now = await fsp.readFile(file);
        this.lru.set(id, now);
        return now;
      }
      this.lru.set(id, buf);
      return buf;
    } catch {
      return null;
    }
  }

  /**
   * Lazy per-round open path (perf-1): with a valid rounds.idx.json sidecar,
   * return only the shell (rounds replaced by null placeholders) plus round
   * 0's bytes — the consumer (preload composeLazyDoc) parses ~1/6 of a
   * shuffle's bytes instead of all of them. No sidecar (or a stale one, or a
   * non-shuffle) falls back to the whole-doc byte pass-through, queueing a
   * background sidecar build so the NEXT open is fast. Nothing here is cached
   * in the byte LRU: positional reads of a recently-read file are served by
   * the OS page cache, and a stale-sidecar bug then only costs a rebuild.
   */
  async getLazy(
    id: string,
  ): Promise<
    | { mode: "full"; bytes: Buffer }
    | { mode: "perRound"; shell: Buffer; round0: Buffer; roundCount: number }
    | null
  > {
    const meta = this.index.get(id);
    if (!meta) return null;
    // T446 (codex 85-tk-L2-T446-1 #1): a round read alone cannot reach
    // round 0's instant, so a shuffle whose rounds do not all carry their
    // lobby's yet opens whole (the consumer backfills it from round 0,
    // parseDocBytes) and heals in the background (get() queues it)
    if (meta.kind === "shuffle" && meta.lobbyInstant) {
      // taken before the read (codex T469-1d): see get()
      const lazyPendingBefore = this.absorbBackfillPending(id);
      const idx = this.readRoundsIdx(id);
      if (idx && idx.rounds.length > 0) {
        try {
          const parts = await this.readIdxRanges(id, idx, [
            [0, idx.arrayOpenEnd],
            [idx.arrayClose, idx.fileSize],
            idx.rounds[0]!,
          ]);
          if (parts) {
            const [prefix, suffix, round0] = parts as [Buffer, Buffer, Buffer];
            const shell = Buffer.concat([
              prefix,
              Buffer.from(nullFiller(idx.rounds.length)),
              suffix,
            ]);
            // Same self-heal hook as get(): a foreign fat doc stays readable
            // and heals in the background (the rewrite bumps mtime, which
            // invalidates this sidecar; the guard rebuilds it).
            this.noteAbsorbVictims(id, round0);
            const now = this.index.get(id) ?? meta;
            const r0Victims = round0.includes('"victimId"');
            // GH #256 Pa5: round 0 names no victim and a backfill can run —
            // open the whole doc, whose read decides (and, for an old doc,
            // waits for the backfill); the sidecar is rebuilt after the
            // rewrite. One that cannot be backfilled keeps the lazy path
            // (codex T469-1b #2).
            if (
              !r0Victims &&
              (lazyPendingBefore || this.absorbBackfillPending(id))
            ) {
              const bytes = await this.get(id);
              return bytes ? { mode: "full", bytes } : null;
            }
            if (needsHeal(now)) this.queueSlimHeal(id);
            return {
              mode: "perRound",
              shell,
              round0,
              roundCount: idx.rounds.length,
            };
          }
        } catch {
          /* fall through to the whole-doc path */
        }
      } else {
        this.queueRoundsIdxBuild(id);
      }
    }
    const bytes = await this.get(id);
    return bytes ? { mode: "full", bytes } : null;
  }

  /** One lazily-requested round's raw bytes (renderer round switch). Null when
   * the sidecar is missing/stale — the renderer falls back to re-opening the
   * match via the whole-doc path. */
  async getRound(id: string, roundIndex: number): Promise<Buffer | null> {
    const idx = this.readRoundsIdx(id);
    const range = idx?.rounds[roundIndex];
    if (!idx || !range) return null;
    try {
      return (await this.readIdxRanges(id, idx, [range]))?.[0] ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Read byte ranges of match.json that a validated sidecar names — from the
   * file the sidecar was written for, or not at all.
   *
   * `readRoundsIdx` validates by a stat of the PATH; the file is opened after
   * it. A self-heal that replaces match.json between the two leaves offsets
   * that address other bytes, and those can be valid JSON of another round
   * (rounds of equal serialized length; T220 codex #1). So the opened handle
   * is checked against the sidecar's size and mtime — a rename cannot change
   * what an open handle reads — and a short read is refused. Null = the
   * caller's fallback (whole-doc path / re-open), and the sidecar is dropped.
   */
  private async readIdxRanges(
    id: string,
    idx: RoundsIdx,
    ranges: ReadonlyArray<readonly [number, number]>,
  ): Promise<Buffer[] | null> {
    const fh = await fsp.open(
      join(this.rootDir, safeName(id), "match.json"),
      "r",
    );
    try {
      const st = await fh.stat();
      if (st.size !== idx.fileSize || st.mtimeMs !== idx.mtimeMs) {
        this.idxCache.delete(id);
        return null;
      }
      const out: Buffer[] = [];
      for (const [start, end] of ranges) {
        const buf = Buffer.allocUnsafe(end - start);
        const { bytesRead } = await fh.read(buf, 0, buf.length, start);
        if (bytesRead !== buf.length) return null;
        out.push(buf);
      }
      return out;
    } finally {
      await fh.close();
    }
  }

  private roundsIdxPath = (id: string) =>
    join(this.rootDir, safeName(id), "rounds.idx.json");

  /** Parsed-sidecar cache; every use re-stats match.json and discards the
   * sidecar when size/mtime moved (slim self-heal rewrites the file). */
  private idxCache = new Map<string, RoundsIdx>();

  private readRoundsIdx(id: string): RoundsIdx | null {
    const idx = this.loadValidRoundsIdx(id);
    if (idx) this.idxCache.set(id, idx);
    else {
      this.idxCache.delete(id);
      this.queueRoundsIdxBuild(id);
    }
    return idx;
  }

  /** Load + validate the sidecar with NO side effects (single predicate for
   * the open path, the backfill probe, and the cache guard). */
  private loadValidRoundsIdx(id: string): RoundsIdx | null {
    try {
      const st = statSync(join(this.rootDir, safeName(id), "match.json"));
      const validate = (idx: RoundsIdx | null): RoundsIdx | null =>
        idx &&
        (idx.v === 1 || idx.v === 2) &&
        idx.fileSize === st.size &&
        idx.mtimeMs === st.mtimeMs &&
        Array.isArray(idx.rounds)
          ? idx
          : null;
      const cached = validate(this.idxCache.get(id) ?? null);
      if (cached) return cached;
      return validate(
        JSON.parse(readFileSync(this.roundsIdxPath(id), "utf-8")) as RoundsIdx,
      );
    } catch {
      return null;
    }
  }

  /** A match is in place (live, imported, or recovered at start). */
  onStored?: (id: string) => void;
  /** Dedup in-flight sidecar builds (mirrors queueSlimHeal). */
  onRoundsIndexed?: () => void;
  private idxBuilding = new Map<string, Promise<boolean>>();
  private queueRoundsIdxBuild(id: string): void {
    void this.runRoundsIdxBuild(id);
  }
  private runRoundsIdxBuild(id: string): Promise<boolean> {
    const meta = this.index.get(id);
    if (!meta || meta.kind !== "shuffle") return Promise.resolve(false);
    const inFlight = this.idxBuilding.get(id);
    if (inFlight) return inFlight;
    const p = new Promise<{ ok: boolean }>((resolve) => {
      try {
        const worker = new Worker(
          mainEntryScript(import.meta.dirname, "roundsIdxWorker.js"),
          {
            workerData: {
              filePath: join(this.rootDir, safeName(id), "match.json"),
              outPath: this.roundsIdxPath(id),
            },
          },
        );
        worker.on("message", (msg) => {
          resolve(msg as { ok: boolean });
          void worker.terminate();
        });
        worker.on("error", () => {
          resolve({ ok: false });
          void worker.terminate();
        });
        worker.on("exit", (code) => {
          if (code !== 0) resolve({ ok: false });
        });
      } catch {
        resolve({ ok: false });
      }
    })
      .then((r) => {
        this.idxCache.delete(id);
        if (r.ok) this.onRoundsIndexed?.();
        return r.ok;
      })
      .finally(() => this.idxBuilding.delete(id));
    this.idxBuilding.set(id, p);
    return p;
  }

  /**
   * perf-2 startup backfill: serially build the per-round sidecar for every
   * shuffle that lacks a valid one (newest first — those are the ones the
   * user actually opens). One-time cost per library (~0.1-0.5s scan per
   * match, one worker at a time); later startups stat-validate and skip. The
   * `stop` gate lets app-quit interrupt between matches.
   */
  async backfillRoundsIdx(stop?: () => boolean): Promise<{ built: number }> {
    const shuffles = [...this.index.values()]
      .filter((m) => m.kind === "shuffle")
      .sort((a, b) => b.startTime - a.startTime);
    let built = 0;
    for (const meta of shuffles) {
      if (stop?.()) break;
      // A v1 sidecar still opens lazily but carries no round ids: rebuild it
      // so roundLobbyMap can see the lobby's rounds (GH #255 M4).
      if (this.loadValidRoundsIdx(meta.id)?.v === 2) continue;
      if (await this.runRoundsIdxBuild(meta.id)) built++;
    }
    return { built };
  }

  /** The analysis units of a match: a shuffle's rounds, or itself. One read of
   * the index; null: a shuffle it lacks, or has only part of. */
  roundsOf(id: string): string[] | null {
    if (this.index.get(id)?.kind !== "shuffle") return [id];
    const idx = this.loadValidRoundsIdx(id);
    const ids = Array.isArray(idx?.heads) ? idx.heads.map((h) => h.id) : [];
    return ids.length > 0 &&
      ids.length === idx?.rounds.length &&
      ids.every((round): round is string => !!round)
      ? ids
      : null;
  }
  /** An id of the match list (a round's own id, but round 1's, is not). */
  isListed(id: string): boolean {
    return this.index.has(id);
  }

  /**
   * Round id → its lobby, its index in the lobby and its own start time and
   * outcome, for every shuffle whose sidecar records round heads (v2). A
   * shuffle's rounds 2+ keep their analysis cache in a directory named by the
   * round id, which has no meta.json of its own; the lobby's meta.json lives
   * under round 1's id and carries the lobby's start and overall result, not
   * a round's (GH #255 M4). Round 1 is included (its id is the lobby's). No
   * side effects (no sidecar builds).
   */
  roundLobbyMap(): Map<string, RoundOfLobby> {
    const out = new Map<string, RoundOfLobby>();
    for (const meta of this.index.values()) {
      if (meta.kind !== "shuffle") continue;
      const heads = this.loadValidRoundsIdx(meta.id)?.heads;
      if (!Array.isArray(heads)) continue;
      heads.forEach((h, index) => {
        if (h?.id)
          out.set(h.id, {
            lobbyId: meta.id,
            index,
            startTime: h.startTime,
            win: h.win,
          });
      });
    }
    return out;
  }

  /** perf-2 warm-up: make the next open of this match fast — ensure the
   * per-round sidecar exists (queue the worker if not) and touch the file so
   * the OS page cache is warm. Fire-and-forget, never throws. */
  async prefetch(id: string): Promise<void> {
    const meta = this.index.get(id);
    if (!meta) return;
    try {
      if (meta.kind === "shuffle") {
        const idx = this.readRoundsIdx(id); // miss → queues the worker build
        if (idx && idx.rounds.length > 0) {
          // Warm shell + round0 pages without materializing anything for keeps
          await this.getLazy(id);
          return;
        }
      }
      // Non-shuffle (or sidecar still building): warm the byte LRU like a
      // normal open would.
      await this.get(id);
    } catch {
      /* best-effort */
    }
  }

  /** GH #256 Pa5: would the self-heal pass run the absorb backfill for this
   * doc now? Not marked, raw.txt beside it, not tried this session (the
   * once-per-session rule `queueSlimHeal` applies to raw-backed passes). */
  private absorbBackfillPending(id: string): boolean {
    const meta = this.index.get(id);
    if (!meta || meta.absorbVictims) return false;
    // one already running (a hover prefetch started it): the click waits for
    // it too (codex T469-1c)
    if (this.rawHealing.has(id)) return true;
    return (
      !this.statedTried.has(id) &&
      existsSync(join(this.rootDir, safeName(id), "raw.txt"))
    );
  }
  /** Docs whose raw-backed self-heal pass is running now. */
  private rawHealing = new Set<string>();

  /**
   * GH #256 Pa5: mark a doc's absorb rows as naming their victims from bytes
   * the open already read, with no parse. The parser writes `victimId` on
   * every absorb row since 00ee71108 and on none before (the 2 affected docs
   * of the local library: 0 of 6,820 rows; the other 201: every row), so
   * one `"victimId"` in the bytes means the doc needs no backfill. Only a doc
   * without one is left to the self-heal worker, which parses it — without
   * this, every doc stored before the mark existed would be parsed once in
   * the background on its first open, to learn that it is fine.
   */
  private noteAbsorbVictims(id: string, bytes: Buffer): void {
    const meta = this.index.get(id);
    if (!meta || meta.absorbVictims || !bytes.includes('"victimId"')) return;
    const next: StoredMatchMeta = { ...meta, absorbVictims: true };
    this.index.set(id, next);
    try {
      writeFileSync(
        join(this.rootDir, safeName(id), "meta.json"),
        JSON.stringify(next, null, 2),
      );
      this.appendIndexLine(next);
    } catch {
      /* best-effort: the mark is set again on the next open */
    }
  }

  /** Dedup in-flight self-heals; once the worker finishes, set the meta flag
   * and invalidate the byte cache (which still holds the fat copy). */
  private healing = new Map<string, Promise<void>>();
  /** The self-heal worker (a field so tests can stand in for the build
   * output vitest does not have). */
  private runSlimHeal = runSlimHealWorker;
  /**
   * B284 #3 (T446 x T461): a heal that rewrote a shuffle's match.json moved
   * its size / mtime, so the rounds sidecar no longer validates and
   * `roundLobbyMap` silently drops the lobby — rounds 2+ lose their lobby id
   * and index until the next open or startup. Rebuild it now, after any build
   * already in flight (that one read the bytes before the heal).
   */
  private rebuildRoundsIdxAfterHeal(id: string): Promise<boolean> {
    this.idxCache.delete(id);
    const inFlight = this.idxBuilding.get(id);
    const rebuild = () => this.runRoundsIdxBuild(id);
    return inFlight ? inFlight.then(rebuild, rebuild) : rebuild();
  }
  private statedTried = new Set<string>();
  private lobbyTried = new Set<string>();
  /** Queue the heal (deduped); the promise settles when it is done, and is
   * undefined when there is nothing to run. */
  private queueSlimHeal(id: string): Promise<void> | undefined {
    const inFlight = this.healing.get(id);
    if (inFlight) return inFlight;
    const dir = join(this.rootDir, safeName(id));
    const before = this.index.get(id);
    // T200: a document stored before the parser kept statedStartTime gets
    // it from raw.txt's opening lines, in the same pass
    // (once per session: a document whose raw.txt does not have one opening
    // line per stored round stays unmarked, and is not parsed again on every
    // read)
    // (GH #256 Pa5: the absorb rows' victims come from the same raw.txt
    // read, under the same once-per-session rule; a doc without raw.txt is
    // left as it is)
    const rawPath =
      (before?.statedInstant && before?.absorbVictims) ||
      this.statedTried.has(id) ||
      !existsSync(join(dir, "raw.txt"))
        ? undefined
        : join(dir, "raw.txt");
    if (rawPath !== undefined) this.statedTried.add(id);
    // T446: a shuffle's rounds without their lobby's instant (no raw.txt
    // needed: round 0's statedStartTime), once per session like the above
    const lobbyPass =
      before?.kind === "shuffle" &&
      !before.lobbyInstant &&
      !this.lobbyTried.has(id);
    if (lobbyPass) this.lobbyTried.add(id);
    // nothing to slim, nothing to read the instants from, no lobby to write:
    // no pass
    if (before?.slimmed && rawPath === undefined && !lobbyPass)
      return undefined;
    if (rawPath !== undefined) this.rawHealing.add(id);
    const run = this.runSlimHeal(join(dir, "match.json"), rawPath)
      .then((res) => {
        if (!res.ok) return;
        const meta = this.index.get(id);
        if (!meta) return;
        if (res.changed && meta.kind === "shuffle")
          void this.rebuildRoundsIdxAfterHeal(id);
        const next: StoredMatchMeta = {
          ...meta,
          slimmed: true,
          ...(res.statedComplete ? { statedInstant: true } : {}),
          ...(res.lobbyComplete && meta.kind === "shuffle"
            ? { lobbyInstant: true }
            : {}),
          ...(res.absorbVictimsComplete ? { absorbVictims: true } : {}),
          ...(res.roundLinesTotal
            ? { roundLinesTotal: res.roundLinesTotal }
            : {}),
        };
        this.index.set(id, next);
        try {
          writeFileSync(join(dir, "meta.json"), JSON.stringify(next, null, 2));
          this.appendIndexLine(next);
        } catch {
          /* best-effort */
        }
        this.lru.delete(id);
      })
      .catch(() => {
        /* best-effort: the next read queues it again */
      })
      .finally(() => {
        this.healing.delete(id);
        this.rawHealing.delete(id);
      });
    this.healing.set(id, run);
    return run;
  }

  /**
   * B2 provenance deep link: event lineIndex → the raw line in raw.txt.
   * lineIndex is the index within the parsed segment (within the round for a
   * shuffle); the offset into the whole-match raw.txt is the sum of the
   * preceding rounds' linesTotal — same source of order as compose's
   * concatenation of rawLines (rounds in order + a trailing ARENA_MATCH_END
   * line, which does not affect any prefix offset).
   */
  async rawLine(
    id: string,
    opts: { roundSeq?: number | null; lineIndex: number },
  ): Promise<{ line: string; fileLine: number } | null> {
    if (!this.index.has(id)) return null;
    if (!Number.isInteger(opts.lineIndex) || opts.lineIndex < 0) return null;
    try {
      let offset = 0;
      if (opts.roundSeq != null) {
        // Prefer meta's line-offset table (written by store / migration /
        // self-heal); only fall back to one worker parse when an old meta
        // lacks it — get() now passes bytes through, so main no longer has a
        // parsed object around.
        let pairs = this.index.get(id)?.roundLinesTotal;
        if (!Array.isArray(pairs) || typeof pairs[0]?.seq !== "number") {
          const doc = (await parseMatchFileInWorker(
            join(this.rootDir, safeName(id), "match.json"),
          )) as {
            data?: {
              rounds?: { sequenceNumber: number; linesTotal: number }[];
            };
          } | null;
          const rounds = doc?.data?.rounds;
          if (!Array.isArray(rounds)) return null;
          pairs = rounds.map((r) => ({
            seq: r.sequenceNumber,
            lines: r.linesTotal,
          }));
        }
        for (const p of pairs) {
          if (p.seq < opts.roundSeq) offset += p.lines;
        }
      }
      const fileLine = offset + opts.lineIndex;
      const line = await readNthLine(
        join(this.rootDir, safeName(id), "raw.txt"),
        fileLine,
      );
      return line === null || line === "" ? null : { line, fileLine };
    } catch {
      return null;
    }
  }
}
