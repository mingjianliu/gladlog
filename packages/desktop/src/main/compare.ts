import {
  buildExemplarLedPrompt,
  buildRetryPrompt,
  COMPARE_PROMPT_VERSION,
} from "@gladlog/analysis/src/compare/buildExemplarLedPrompt";
// Deliberately bypassing the @gladlog/analysis barrel (the rationale is in the
// comment at the top of analysis.ts): the top-level-await data modules would all
// be dragged into main through index.ts, and none of them are used here.
import {
  assignBuildGroup,
  corpusHasBuildGroup,
  lookupCell,
  REFERENCE_CELL_N_FLOOR,
} from "@gladlog/analysis/src/compare/cellLookup";
import {
  claimChecker,
  interpolate,
} from "@gladlog/analysis/src/compare/claimChecker";
import type { ReferenceCorpus } from "@gladlog/analysis/src/compare/corpusTypes";
import { verdictLabel } from "@gladlog/analysis/src/compare/metricLabels";
import {
  countedAsNow,
  incomparableMetrics,
  metricRevisionKey,
} from "@gladlog/analysis/src/compare/metricRevisions";
import {
  type VerifiedComparison,
  verifiedComparison,
} from "@gladlog/analysis/src/compare/verifiedComparison";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "fs";
import { join } from "path";

import { type AiModelSelection, resolveAiModel } from "../shared/aiModels";
import {
  type CompareDroppedReason,
  compareDroppedReason,
} from "../shared/compareDropped";
import type { Language } from "../shared/i18n/index";
import type { BatchCompare, CompareOutcome } from "../shared/protocol";
import {
  type AiBackend,
  type AnthropicLike,
  buildCoachSystemPrompt,
  resolveAiClient,
} from "./ai";
import { API_MAX_TOKENS } from "./aiBudgets";
import { recordAiDebug } from "./aiDebugLog";
import { AiError, aiErrorDetail, publicAiError } from "./aiErrors";
import { aiQuitting, freeToAsk, type Permit, withPermit } from "./aiQuit";
import {
  type AutoHold,
  BATCH_WAIT_MS,
  type BatchOwnership,
  createBatchOwnership,
} from "./batchOwnership";
import { asAiJob, cliCallsEnding } from "./localAiBackends";
import { quietEmit } from "./page";
import { replyOf } from "./replyOf";

export type CompareInput = {
  matchId: string;
  healerMetrics: Record<string, number | null>;
  /** P2: the enemy comp signature (enemyCompSignature); when it hits a comp
   *  cell the comparison gets more situational. */
  enemyComp?: string;
  spec: string;
  talents: number[];
  /** #37 缺口二: hero-tree group, computed RENDERER-side via heroBuildGroupOf
   * — the 3.2MB talent map must stay out of the main bundle. */
  heroGroup?: string;
  bracket: string;
  archetype: string;
  wowBuild: string;
  /** 本次是「对比自动补跑」触发的(打开有分析、无对比的对局时 renderer 自动
   * 发起),不是用户点按钮。只影响 running 状态的解释文案;住 main 是为了
   * 重挂载后不丢(agy review #2)。 */
  autoTriggered?: boolean;
  /** For one nobody pressed a button for: the language of the analysis it
   * belongs to. Not started when that is no longer the current one. */
  contentLang?: Language;
};
export type CompareResult = {
  verifiedComparison: VerifiedComparison;
  report: string | null;
  droppedReason: CompareDroppedReason | null;
  cellMeta: {
    spec: string;
    bracket: string;
    archetype: string;
    buildGroup: string;
    sampleN: number;
    fellBackTo: string;
  } | null;
};

/**
 * 哪些对比结论可以进磁盘缓存(`compare.json`)。判据一句话:
 * **结论只取决于(语料 + 本场输入)的才可缓存;取决于设置/环境的一律不缓存。**
 *
 * 生产反馈 GH #27(2026-08-22)里这条判据两侧都做反了:
 * - `NO_COHORT`(语料里没有这场的参照格子)明明只取决于语料+输入,却「故意不
 *   写盘」,只活在进程内存的 `states` Map 里。升级/重启一次内存就没了,而
 *   renderer 的自动补跑(打开「有分析、无对比」的对局就跑一次)于是每次重启
 *   后都再跑一遍 —— 用户看到的就是「升完级已经分析过的对局又被重新分析」。
 * - `NO_API_KEY` 只反映当时的设置,却**会**写盘:写下之后即使把 key 配好,
 *   `getCached` 照样命中这份「没有 key」的结论,面板被永久钉死(renderer 的
 *   自动补跑判据是 `result !== null`,也不会救场)。缓存键(corpusVersion /
 *   COMPARE_PROMPT_VERSION / language)里没有任何一项与 key、后端有关,所以
 *   它只能靠「不进缓存」来修。
 *
 * 读侧也用这个谓词,是为了**自愈存量**:老版本已经写在用户盘上的
 * `NO_API_KEY` 缓存必须判为未命中,否则只修写侧对存量用户等于没修。
 *
 * 留在缓存里的边界情况:解说两稿都被拒(`CLAIM_CHECK_FAILED`) —— 它虽然与模型输出
 * 有关,但那是一次**跑完了**的对比(实测表 `verifiedComparison` 完整可用),
 * 不缓存就意味着每次重启后为同一场再烧一次模型调用,代价方向反了。
 */
const UNCACHEABLE_DROPPED_REASONS = new Set<CompareDroppedReason>([
  "NO_API_KEY",
]);
function isCacheableCompareResult(result: CompareResult): boolean {
  return !(
    result.droppedReason &&
    UNCACHEABLE_DROPPED_REASONS.has(result.droppedReason)
  );
}

/**
 * Pullable comparison state (added 2026-08-02). Until now compare had exactly
 * two exits — the push events (gladlog:compare:done/error) and the compare.json
 * file cache — and both leak. Unmounting the AI tab (switching to report /
 * replay / events / video, and likewise changing shuffle rounds) leaves nobody
 * listening for `done`, and IPC events are not queued or replayed. Worse, the
 * NO_COHORT and compare:error terminal states are **never written to disk** at
 * all, and even finish()'s write is best-effort. Net result: a comparison that
 * already finished disappears for good once the user switches tabs and comes
 * back — and the renderer's runSignal guard means it will not re-run by itself.
 * This was the only root cause that survived adversarial verification of the
 * user's "the cohort panel sometimes doesn't show up" report.
 * Same shape as the neighbouring analysis.getState: main keeps the terminal
 * state, the renderer pulls it on mount and falls back to the file cache.
 *
 * 2026-08-22 / GH #27 更新:`NO_COHORT` 已按 isCacheableCompareResult 落盘,
 * 所以它不再依赖这个内存态跨重启存活;`compare:error` 仍然只在内存里 ——
 * 报错多是环境/瞬时的(CLI 超时、语料没载到),固化到盘上等于把一次超时变成
 * 永久结论。因此 getState 依旧内存优先、磁盘兜底。
 */
type CompareState =
  /** hold: nothing starts here by itself, and why (batchOwnership.ts). */
  | { phase: "idle"; hold?: AutoHold }
  /** startedAt(2026-08-05 生产反馈):CLI 后端整段返回、无中途 delta,跑一次
   * 是分钟级;renderer 靠这个时间戳在重挂载后仍能显示真实已耗时,证明
   * 「在跑」而不是「卡死」。autoTriggered 见 CompareInput。 */
  | { phase: "running"; startedAt: number; autoTriggered: boolean }
  | { phase: "done"; result: CompareResult }
  | { phase: "error"; message: string; resetAt?: number };

/** A terminal state as kept in memory: tagged with the language its run
 * pinned (spec §6.13, codex A#3), so getState never hands back another
 * language's commentary as the current result. */
type StoredCompareState =
  | Extract<CompareState, { phase: "running" }>
  | (Extract<CompareState, { phase: "done" | "error" }> & {
      contentLang: Language;
    });

/** `compare.json`'s metric-revision key: how the ranked spec's metrics were
 * counted on both sides. A result with no cell ranked nothing. */
const revisionKeyOf = (corpus: ReferenceCorpus, result: CompareResult) =>
  result.cellMeta ? metricRevisionKey(corpus, result.cellMeta.spec) : "";

const major = (v: string) => v.split(".").slice(0, 2).join(".");

/** `work`, or the abort if that comes first. */
const orAborted = (work: Promise<unknown>, signal: AbortSignal) =>
  Promise.race([
    work,
    new Promise<void>((res) => {
      if (signal.aborted) res();
      signal.addEventListener("abort", () => res(), { once: true });
    }),
  ]);

export type CompareService = ReturnType<typeof createCompareService>;

export function createCompareService(deps: {
  getSettings: () => {
    anthropicApiKey: string | null;
    aiModels?: AiModelSelection | null;
    wowDirectory: string | null;
    aiBackend?: AiBackend;
    aiBackendCommand?: string | null;
    language?: Language | null;
  };
  clientFactory?: (key: string) => AnthropicLike;
  loadCorpus: () => ReferenceCorpus | null;
  gameBuild: () => string;
  matchesDir: string;
  emit: (channel: string, payload: unknown) => void;
  /** Shared with the analysis service. */
  ownership?: BatchOwnership;
}) {
  const ownership = deps.ownership ?? createBatchOwnership();
  const emit = quietEmit(deps.emit);
  /**
   * The comparison in flight, at most one **per matchId** (2026-08-02: one
   * counter for the whole service made a run on match B throw match A's away,
   * and A's panel stayed blank). Another run of the *same* match replaces it;
   * different matches never interfere.
   *
   * Cancelled or replaced = its signal is aborted, which stops the model call
   * for real, and `run` settles once a local CLI is over, or did not stop in
   * time (`replyOf`).
   */
  type Run = {
    by: "user" | "page" | "batch";
    permit: Permit & { refused?: boolean };
    ac: AbortController;
    settled: Promise<unknown>;
  };
  const runs = new Map<string, Run>();
  /** The signals of ended runs whose CLI was not known to be over then. */
  const left = new Map<string, Set<AbortSignal>>();
  const callsEnding = (matchId: string) => {
    const ending = cliCallsEnding(left.get(matchId) ?? []);
    if (!ending) left.delete(matchId);
    return ending;
  };
  const leave = (matchId: string, signal: AbortSignal) => {
    if (!cliCallsEnding([signal])) return;
    left.set(matchId, (left.get(matchId) ?? new Set()).add(signal));
  };
  const language = (): Language => deps.getSettings().language ?? "zh";
  /** Terminal comparison states known to this process (see CompareState). */
  const states = new Map<string, StoredCompareState>();

  /** Record the terminal state + emit, as one exit — miss a spot here and that
   * is one more result that can never be pulled back. Both carry the run's
   * pinned language (codex A#3): the renderer drops a completion that is not
   * in its current language. */
  const emitDone = (
    matchId: string,
    result: CompareResult,
    contentLang: Language,
  ) => {
    states.set(matchId, { phase: "done", result, contentLang });
    emit("gladlog:compare:done", { matchId, result, contentLang });
  };
  const emitError = (
    matchId: string,
    err: unknown,
    settings: ReturnType<typeof deps.getSettings>,
  ) => {
    const contentLang: Language = settings.language ?? "zh";
    recordAiDebug({
      kind: "compare",
      matchId,
      at: Date.now(),
      model: resolveAiModel(settings),
      prompt: "",
      raw: aiErrorDetail(err),
    });
    const { code, ...shown } = publicAiError(
      err,
      settings.aiBackend ?? "anthropic",
      contentLang,
    );
    states.set(matchId, { phase: "error", ...shown, contentLang });
    emit("gladlog:compare:error", {
      matchId,
      code,
      ...shown,
      contentLang,
    });
  };

  /** The analysis it belongs to is not in the current language. */
  const otherLanguage = ({ contentLang }: CompareInput) =>
    contentLang !== undefined && contentLang !== language();

  /**
   * The user's click always runs. One nobody pressed a button for is judged in
   * the tick that would start it, by what is so then and not by what the asker
   * saw: whether it may (`ownership`), and whether it is still needed.
   */
  async function run(
    input: CompareInput,
    batch?: BatchCompare,
  ): Promise<CompareOutcome> {
    if (batch) return runForBatch(input, batch);
    const { matchId } = input;
    if (!input.autoTriggered) {
      ownership.clicked(matchId, "compare");
      return start(input, "user", freeToAsk("comparison"));
    }
    if (
      otherLanguage(input) ||
      !ownership.mayAuto(matchId, "compare", language()) ||
      runs.has(matchId) ||
      callsEnding(matchId) ||
      readCached(matchId)
    )
      return "refused";
    return start(
      input,
      "page",
      ownership.permit(matchId, "compare", language()),
    );
  }

  /** The batch settles its unit with the answer, so it waits for a run that is
   * in its way (the user's; one the page or another language began before the
   * batch did) and then looks again. The wait has a limit, and stops nobody. */
  async function runForBatch(
    input: CompareInput,
    { id, again }: BatchCompare,
  ): Promise<CompareOutcome> {
    const { matchId } = input;
    const until = Date.now() + BATCH_WAIT_MS;
    const over = ownership.over();
    for (;;) {
      if (over?.aborted) return "stopped";
      if (otherLanguage(input)) return "refused";
      if (!ownership.owns(matchId)) return "stopped";
      const before = runs.get(matchId);
      if (before) {
        if (await ownership.waitFor(before.settled, until, over)) continue;
        return over?.aborted ? "stopped" : "unsaved";
      }
      const lang = language();
      if (
        readCached(matchId) &&
        (!again || ownership.fresh(matchId, "compare", lang))
      )
        return "saved";
      if (callsEnding(matchId) || !ownership.admits(matchId, "compare", lang))
        return "unsaved";
      const outcome = await start(
        input,
        "batch",
        ownership.batchPermit(id, matchId, "compare", lang),
      );
      // the user's click took its place
      if (outcome === "stopped" && runs.has(matchId)) continue;
      return outcome;
    }
  }

  /** Takes the match; a run in the way is stopped. */
  function start(
    input: CompareInput,
    by: Run["by"],
    permit: Run["permit"],
  ): Promise<CompareOutcome> {
    const { matchId } = input;
    const before = runs.get(matchId);
    const mine: Run = {
      permit,
      by,
      ac: new AbortController(),
      settled: Promise.resolve(),
    };
    runs.set(matchId, mine);
    if (before) {
      before.ac.abort();
      leave(matchId, before.ac.signal);
    }
    const result = own(input, mine);
    mine.settled = result.catch(() => {});
    return result;
  }

  async function own(input: CompareInput, mine: Run): Promise<CompareOutcome> {
    const { matchId } = input;
    const { signal } = mine.ac;
    try {
      // The commentary language is pinned once, here: the cache write, the
      // in-memory terminal state and the done event all carry this one value.
      const settings = deps.getSettings();
      const lang: Language = settings.language ?? "zh";
      states.set(matchId, {
        phase: "running",
        startedAt: Date.now(),
        autoTriggered: input.autoTriggered === true,
      });
      try {
        const ending = callsEnding(matchId);
        if (ending) await orAborted(ending.confirmed, signal);
        signal.throwIfAborted();
        const outcome = await withPermit(mine.permit, () =>
          runInner(input, mine, lang),
        );
        ownership.ended(matchId, "compare", lang, outcome === "saved");
        return outcome;
      } catch (err) {
        const refused = mine.permit.refused && !aiQuitting();
        if (!signal.aborted && !refused) {
          ownership.ended(matchId, "compare", lang, false);
          emitError(matchId, err, settings);
          return "unsaved";
        }
        // Replaced: that run has the state now. Cancelled: nothing is known
        // of this match but what is on disk.
        if (runs.get(matchId) === mine) {
          states.delete(matchId);
          emit("gladlog:compare:cancelled", { matchId });
        }
        return refused ? "refused" : "stopped";
      }
    } finally {
      leave(matchId, signal);
      if (runs.get(matchId) === mine) runs.delete(matchId);
    }
  }

  /**
   * The whole body runs inside the caller's try (fixed 2026-08-02). Only the
   * LLM call used to be guarded; the first half
   * (loadCorpus→lookupCell→verifiedComparison→resolveAiClient) ran bare, so
   * anything thrown there rejected the IPC invoke, leaving the renderer with an
   * unhandled rejection, the panel stuck on "running" and no error copy at all
   * — indistinguishable from "the panel didn't show up".
   */
  async function runInner(
    input: CompareInput,
    { permit, ac: { signal } }: Run,
    lang: Language,
  ): Promise<CompareOutcome> {
    const corpus = deps.loadCorpus();
    // 环境缺件(没装/没载到语料),不是这场对局的结论 → 不落盘,重启后重试。
    if (!corpus) throw new AiError("NO_CORPUS", "noCorpus");
    const settings = deps.getSettings();
    /** 磁盘缓存的唯一写入口(读侧是 readCached,判据共用
     *  isCacheableCompareResult)。best-effort:写不进去也还有内存终态兜着,
     *  但返回值会说没存上(下次启动还会再补)。 */
    const writeCache = (result: CompareResult): CompareOutcome => {
      if (!isCacheableCompareResult(result)) return "unsaved";
      const dir = join(deps.matchesDir, input.matchId);
      try {
        mkdirSync(dir, { recursive: true });
        const tmp = join(dir, "compare.json.tmp");
        writeFileSync(
          tmp,
          JSON.stringify({
            schemaVersion: 1,
            corpusVersion: corpus.wowPatchVersion,
            metricRevisions: revisionKeyOf(corpus, result),
            // The cohort comparison's own prompt version — NOT the findings
            // PROMPT_VERSION (see COMPARE_PROMPT_VERSION's doc comment)
            promptVersion: COMPARE_PROMPT_VERSION,
            language: lang,
            createdAt: Date.now(),
            result,
          }),
          "utf-8",
        );
        renameSync(tmp, join(dir, "compare.json"));
        return "saved";
      } catch {
        // best-effort — the in-memory terminal state still covers us
        return "unsaved";
      }
    };

    // fail-open build-group assignment
    const decl = corpus.buildGroups[input.spec];
    const staleCorpus =
      major(corpus.wowPatchVersion) !== major(deps.gameBuild());
    // #37 缺口二 + 用户裁定 2026-09-11: hero tree FIRST, keystone gate second.
    // Precedence must match the corpus builder (perMatchRecord.combatToRecords).
    //
    // …but the two sides do not have to agree about which corpus is loaded, and
    // that is the case that bites: a corpus built BEFORE the ruling keys
    // Discipline cells as offensive/standard, so asking it for "Oracle" finds
    // nothing and degrades all the way to the build-agnostic cell — strictly
    // worse than what that corpus can actually answer. So the candidates are
    // tried in ruling order against what the corpus REALLY carries, and only a
    // group with a usable cell for this spec is used. New corpus → hero group;
    // old corpus → its gate group; neither → "*", exactly as before.
    let buildGroup = "*";
    if (!staleCorpus) {
      const candidates = [
        input.heroGroup ?? "*",
        decl ? assignBuildGroup(input.talents, decl) : "*",
      ];
      buildGroup =
        candidates.find((g) =>
          corpusHasBuildGroup(
            corpus,
            { spec: input.spec, bracket: input.bracket, buildGroup: g },
            REFERENCE_CELL_N_FLOOR,
          ),
        ) ?? "*";
    }

    const { cell, fellBackTo } = lookupCell(
      corpus,
      {
        spec: input.spec,
        bracket: input.bracket,
        archetype: input.archetype,
        buildGroup,
        enemyComp: input.enemyComp,
      },
      REFERENCE_CELL_N_FLOOR,
    );
    if (!cell) {
      const result: CompareResult = {
        verifiedComparison: { dims: [], facts: {}, pending: [] },
        report: null,
        droppedReason: "NO_COHORT",
        cellMeta: null,
      };
      // 结论完全由(语料 + 本场输入)决定 → 可缓存,落盘。
      // 2026-08-22 之前这里「故意不写盘」,理由是重算很便宜;但便宜的是 CPU,
      // 贵的是它把「已经算过、算不出来」这件事只存在内存里:重启一次就退回
      // 未知,renderer 的自动补跑于是每次重启后重跑一遍(GH #27)。
      const outcome = writeCache(result);
      emitDone(input.matchId, result, lang);
      return outcome;
    }

    // a metric the corpus counts another way than this code is not ranked: an
    // older table in userData is loaded first and says nothing by its build
    const vc = verifiedComparison(
      input.healerMetrics,
      cell,
      incomparableMetrics(corpus, input.spec),
    );
    // P2 comp cell: attach the median duration and the first-kill distribution
    // (facts for the LLM to cite, cellMeta for the UI)
    let firstKillTop: { spec: string; pct: number } | null = null;
    if (cell.firstKill) {
      const entries = Object.entries(cell.firstKill).sort(
        (a, b) => b[1] - a[1],
      );
      const total = entries.reduce((sum, [, n]) => sum + n, 0);
      if (entries.length > 0 && total > 0) {
        firstKillTop = {
          spec: entries[0][0],
          pct: Math.round((100 * entries[0][1]) / total),
        };
      }
    }
    if (cell.enemyComp) {
      vc.facts["cohort.enemyComp"] = cell.enemyComp;
      if (cell.durationS)
        vc.facts["cohort.durationP50"] = String(Math.round(cell.durationS.p50));
      if (firstKillTop)
        vc.facts["cohort.firstKillTop"] =
          `${firstKillTop.spec} (${firstKillTop.pct}%)`;
    }
    const cellMeta = {
      spec: cell.spec,
      bracket: cell.bracket,
      archetype: cell.archetype,
      buildGroup: cell.buildGroup,
      enemyComp: cell.enemyComp ?? null,
      durationP50: cell.durationS ? Math.round(cell.durationS.p50) : null,
      firstKillTop,
      sampleN: cell.sampleN,
      fellBackTo,
    };
    const finish = (
      report: string | null,
      droppedReason: CompareDroppedReason | null,
    ): CompareOutcome => {
      const result: CompareResult = {
        verifiedComparison: vc,
        report,
        droppedReason,
        cellMeta,
      };
      const outcome = writeCache(result);
      emitDone(input.matchId, result, lang);
      return outcome;
    };

    if (vc.dims.length === 0) {
      return finish(null, "NO_DIMS");
    }
    const client = resolveAiClient(settings, deps.clientFactory);
    if (!client) {
      return finish(null, "NO_API_KEY");
    }

    const prompt = buildExemplarLedPrompt(vc, cell, input.spec);
    /** One attempt; throws once the run is stopped. `delta` only says the run
     * is alive: the text stays in main until claimChecker has passed it, and
     * `done` carries it (user ruling 2026-12-30). */
    const attempt = async (p: string): Promise<string> => {
      let raw = "";
      const stream = replyOf(client, {
        model: resolveAiModel(settings),
        max_tokens: API_MAX_TOKENS.compare,
        // The commentary language follows the coach reply-language setting
        // (the system prompt used to be missed here, so it was always English)
        system: buildCoachSystemPrompt(lang),
        messages: [{ role: "user", content: p }],
        signal,
      });
      for await (const ev of stream) {
        raw += ev.delta ?? "";
        if (ev.delta || ev.preview) {
          emit("gladlog:compare:delta", { matchId: input.matchId });
        }
      }
      signal.throwIfAborted();
      recordAiDebug({
        kind: "compare",
        matchId: input.matchId,
        at: Date.now(),
        model: resolveAiModel(settings),
        prompt: p,
        raw,
      });
      return raw;
    };
    let raw = await attempt(prompt);
    let check = claimChecker(raw, vc.facts);
    if (!check.ok && !cliCallsEnding([signal])) {
      // One repair round with the violations fed back (2026-08-12 probe:
      // 27/36 narrations died at this gate; the residual class the scrubbed
      // prompt can't prevent is model-authored numbers, which the retry
      // reliably reaches). Still hard-fail after the second strike — the gate
      // itself is never loosened. Not beside a CLI that still runs; the
      // page's own run may be refused it, and keeps the first answer's check.
      try {
        raw = await attempt(buildRetryPrompt(prompt, raw, check.violations));
        check = claimChecker(raw, vc.facts);
      } catch (err) {
        if (!permit.refused) throw err;
      }
    }
    // For Chinese commentary, verdict placeholders are substituted with the
    // Chinese text (placeholder resolution is still validated against the
    // English facts)
    const displayFacts =
      lang === "zh"
        ? Object.fromEntries(
            Object.entries(vc.facts).map(([k, v]) => [
              k,
              k.endsWith(".verdict") ? verdictLabel(v, "zh") : v,
            ]),
          )
        : vc.facts;
    if (!check.ok) {
      // The violations quote the rejected draft: diagnostics only.
      recordAiDebug({
        kind: "compare",
        matchId: input.matchId,
        at: Date.now(),
        model: resolveAiModel(settings),
        prompt: "",
        raw: `claimChecker: ${check.violations.join("; ")}`,
      });
      return finish(null, "CLAIM_CHECK_FAILED");
    }
    return finish(interpolate(raw, displayFacts), null);
  }

  /** The stored comparison, if it still holds. */
  function readCached(matchId: string): CompareResult | null {
    const fp = join(deps.matchesDir, matchId, "compare.json");
    if (!existsSync(fp)) return null;
    try {
      const doc = JSON.parse(readFileSync(fp, "utf-8"));
      // Cache key includes corpus version + COMPARE_PROMPT_VERSION: a rebuilt
      // corpus (new patch, new distributions) or a change to the *comparison*
      // prompt invalidates the stored report so we never serve numbers built
      // against old distributions. Note this is COMPARE_PROMPT_VERSION and
      // not the findings PROMPT_VERSION — they have no causal relation, and
      // what coupling them cost is documented on COMPARE_PROMPT_VERSION.
      const corpus = deps.loadCorpus();
      if (corpus && doc.corpusVersion !== corpus.wowPatchVersion) return null;
      if (doc.promptVersion !== COMPARE_PROMPT_VERSION) return null;
      // Language is part of the cache key: change the commentary language
      // and it regenerates (older caches have no language field → invalid)
      const lang = deps.getSettings().language ?? "zh";
      if (doc.language !== lang) return null;
      const result: CompareResult = {
        ...doc.result,
        droppedReason: compareDroppedReason(doc.result.droppedReason),
      };
      // The metrics are recounted between two builds of one game version
      // (`METRIC_REVISIONS`); a cache from before the key has none, which is
      // right for every spec with no revised metric.
      // With no table to ask (neither could be loaded) this code's own
      // count still has to match.
      const key: string = doc.metricRevisions ?? "";
      if (
        corpus
          ? key !== revisionKeyOf(corpus, result)
          : result.cellMeta && !countedAsNow(key, result.cellMeta.spec)
      )
        return null;
      // 读写同谓词:老版本写下的 NO_API_KEY 缓存(结论只反映当时的设置)在
      // 这里判为未命中,面板才能在 key 配好后重新跑 —— 修写侧对存量无效。
      if (!isCacheableCompareResult(result)) return null;
      return result;
    } catch {
      return null;
    }
  }

  /** Stops the comparison of one match, or of every match; `batch`: only
   * those the batch started. Resolves when they are over (`Run`). */
  async function cancel(matchId?: string, batch?: boolean): Promise<void> {
    const stopped = [...runs].filter(
      ([id, r]) =>
        (matchId === undefined || id === matchId) &&
        (!batch || r.by === "batch"),
    );
    for (const [, r] of stopped) r.ac.abort();
    await Promise.all(stopped.map(([, r]) => r.settled));
  }
  ownership.onGivenUp(() => void cancel(undefined, true));

  return {
    run: asAiJob(run),
    cancel,
    /**
     * The renderer pulls this on mount and falls back to the file cache when
     * it comes back idle — see CompareState's doc comment. In-memory wins over
     * disk on purpose: a NO_COHORT/error that just happened is not on disk at
     * all, while disk may still hold an older successful cache, so reading disk
     * first would paper over what actually just happened.
     */
    async getState(matchId: string): Promise<CompareState> {
      const live = states.get(matchId);
      // A terminal state from another language is not the current state
      // (codex A#3): fall through to the disk cache, which is keyed by
      // language. The panel has no other-language badge, so it is absent
      // rather than a labelled fallback. A run in flight shows as running
      // whatever its language (its done event is then dropped by the panel,
      // which re-reads this state).
      const lang: Language = deps.getSettings().language ?? "zh";
      if (live && (live.phase === "running" || live.contentLang === lang)) {
        if (live.phase === "running") return live;
        return live.phase === "done"
          ? { phase: "done", result: live.result }
          : {
              phase: "error",
              message: live.message,
              ...(live.resetAt ? { resetAt: live.resetAt } : {}),
            };
      }
      const cached = await this.getCached(matchId);
      if (cached) return { phase: "done", result: cached };
      const hold = ownership.hold(matchId);
      return { phase: "idle", ...(hold && { hold }) };
    },
    async getCached(matchId: string): Promise<CompareResult | null> {
      return readCached(matchId);
    },
  };
}
