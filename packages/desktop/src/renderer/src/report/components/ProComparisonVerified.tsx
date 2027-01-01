import {
  combatUpToRoundOver,
  computeDpsMetrics,
  computeHealerMetrics,
  enemyCompArchetype,
  enemyCompSignature,
  heroBuildGroupOf,
  isHealerSpec,
  specToString,
} from "@gladlog/analysis";
import datagenManifest from "@gladlog/analysis/src/data/datagen-manifest.json";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  type AiBackend,
  type AiModelSelection,
  resolveAiModel,
} from "../../../../shared/aiModels";
import {
  type CompareDroppedReason,
  compareDroppedReason,
} from "../../../../shared/compareDropped";
import type { Language, MessageKey } from "../../../../shared/i18n/index";
import { bridge } from "../../bridge";
import { aiErrorText } from "../../i18n/aiErrorText";
import { useT } from "../../i18n/LangProvider";
import { SPEC_NAMES_ZH } from "../data/specNames";
import { cliWaitHint, fmtElapsed } from "../derive/aiRunStatus";
import { resolveOwner } from "../derive/analysisInput";
import { cohortDims } from "../derive/cohortDims";
import { makeRichText } from "../derive/inlineRich";
import { toLegacySafe } from "../derive/legacySource";
import { backendModelLabel } from "../derive/slotLabel";
import type { ReportSource } from "../derive/types";
import { AnalysisDataNotice } from "./AnalysisDataNotice";
import { CohortDimsTable } from "./CohortDimsTable";
import { useAnalysisDataEpoch, useAnalysisDataState } from "./useAnalysisData";
import { useElapsedSince } from "./useElapsedSince";

type CompareResult = {
  verifiedComparison: {
    dims: Array<{
      key: string;
      value: number | null;
      p10: number;
      p50: number;
      p90: number;
      percentile: number;
      verdict: string;
    }>;
    facts: Record<string, string>;
    /** absent on a comparison stored before the field existed */
    pending?: Array<{ key: string; at: number }>;
  };
  report: string | null;
  droppedReason: string | null;
  cellMeta: {
    enemyComp?: string | null;
    durationP50?: number | null;
    firstKillTop?: { spec: string; pct: number } | null;
    spec: string;
    bracket: string;
    archetype: string;
    buildGroup: string;
    sampleN: number;
    fellBackTo: string;
  } | null;
};
type State = "idle" | "running" | "done" | "error";

const DROPPED_KEY: Record<CompareDroppedReason, MessageKey> = {
  NO_COHORT: "report.pro.notEnough",
  NO_DIMS: "report.pro.dropped.noDims",
  NO_API_KEY: "report.pro.dropped.noBackend",
  CLAIM_CHECK_FAILED: "report.pro.dropped.claimCheck",
};

const specZh = (spec: string): string => SPEC_NAMES_ZH[spec] ?? spec;

export function ProComparisonVerified({
  source,
  matchId,
  runSignal,
  hideActions,
}: {
  source: ReportSource;
  matchId: string;
  /** Merged button: a change of the nonce triggers the comparison (so it runs
   * together with AI analysis from one click). */
  runSignal?: number;
  /** Hide this panel's own action row while in merged-button mode. */
  hideActions?: boolean;
}) {
  const [state, setState] = useState<State>("idle");
  const [result, setResult] = useState<CompareResult | null>(null);
  const [error, setError] = useState<string>("");
  // UI language, which is also the coach reply language: decides the
  // panel/table copy language (spec §6.12).
  const { lang, t } = useT();
  /** The mount check (getState → getCached) came back with nothing in flight
   * and nothing cached — the precondition for the auto-run backfill below. */
  const [emptyChecked, setEmptyChecked] = useState(false);
  // 「对比中」状态行(2026-08-05 生产反馈,同 StructuredAnalysisPanel 的
  // runMeta):起点本地点按钮时填,重挂载时由 getState 的 startedAt 回填;
  // compare 没有 backendOverride,后端/模型显示直接取 settings 现值。
  const [startedAt, setStartedAt] = useState<number | null>(null);
  // 本次 running 是下面的自动补跑触发的(而非用户点按钮)——文案要说明
  // 「为什么自己跑起来了」。
  const [autoRan, setAutoRan] = useState(false);
  const [aiCfg, setAiCfg] = useState<{
    backend: string;
    model: string;
  } | null>(null);
  const elapsedS = useElapsedSince(state === "running" ? startedAt : null);
  /** Bumped to re-run the mount check (a completion of another language). */
  const [resync, setResync] = useState(0);
  /** The current language for the event listeners, which subscribe once per
   * match. */
  const langRef = useRef(lang);
  langRef.current = lang;

  useEffect(() => {
    // The bridge surface may be missing (fixture stub)
    void (async () => {
      try {
        const s = await bridge().settings.get();
        const cfg = s as {
          aiBackend?: AiBackend | null;
          aiModels?: AiModelSelection | null;
        };
        if (cfg?.aiBackend)
          setAiCfg({ backend: cfg.aiBackend, model: resolveAiModel(cfg) });
      } catch {
        /* no settings facet: no backend/model label */
      }
    })();
  }, []);

  // Restore any existing result on mount / match change. Reset state on matchId
  // change (the panel is not remounted per match) and guard against a late
  // resolve from a previous match overwriting the current one.
  //
  // getState first, getCached as the fallback (root-cause fix, 2026-08-02):
  // unmounting the AI tab (switching to report / replay / events / video, and
  // likewise changing shuffle rounds) leaves nobody listening for the
  // compare:done the main process emits — IPC events are not queued or replayed,
  // so the result is lost for good. Meanwhile the runSignal effect below
  // initialises lastSignal to the current nonce on the new instance, so the
  // re-run branch never fires either. And NO_COHORT / compare:error are
  // **never written to compare.json** at all, so getCached cannot save us —
  // what the user sees is "switch a tab, come back, the cohort panel is gone".
  // (2026-08-22 / GH #27:NO_COHORT 现在会落盘了 —— 它只取决于语料+本场输入,
  // 属于可缓存的那类;compare:error 仍然只在内存里,所以 getState 依旧优先。)
  // getState is the terminal state main keeps in memory (see CompareState in
  // main/compare.ts): losing the event no longer means losing the result, and
  // we do not burn another round of tokens.
  // When the getState surface is missing (fixture stub / older preload) we fall
  // back to getCached silently.
  // `lang` is a dependency too: main keys the compare cache by language, so a
  // language switch must re-read it (same as StructuredAnalysisPanel).
  // `resync` re-runs it when a completion of another language arrives (see
  // the done listener below).
  useEffect(() => {
    let cancelled = false;
    setResult(null);
    setState("idle");
    setError("");
    setEmptyChecked(false);
    setStartedAt(null);
    setAutoRan(false);
    void (async () => {
      const st = await bridge()
        .compare.getState?.(matchId)
        .catch(() => null);
      if (cancelled) return;
      if (st && st.phase !== "idle") {
        if (st.phase === "done") {
          setResult(st.result as CompareResult);
          setState("done");
        } else if (st.phase === "error") {
          setError(aiErrorText(st, lang));
          setState("error");
        } else {
          setState("running");
          // 旧 stub 无 startedAt 时退化为从现在起计(只低估,不谎报)
          const run = st as { startedAt?: number; autoTriggered?: boolean };
          setStartedAt(run.startedAt ?? Date.now());
          // 自动补跑标注从 main 回填(agy review #2):重挂载后「为什么自己
          // 跑起来了」的解释不能丢
          setAutoRan(run.autoTriggered === true);
        }
        return;
      }
      const cached = (await bridge().compare.getCached(
        matchId,
      )) as CompareResult | null;
      if (cancelled) return;
      if (cached) {
        setResult(cached);
        setState("done");
      } else {
        // Both exits empty: nothing in flight, nothing on disk. Only now may
        // the auto-run below consider firing — flagging *after* the async
        // checks (rather than gating on state alone) is what stops the
        // auto-run from racing ahead of a cached result that is still
        // resolving.
        setEmptyChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [matchId, lang, resync]);

  // Subscribe to the (verified) done + error events. onDelta only says the
  // run is alive and carries no text: the claim-checked result comes with done.
  useEffect(() => {
    const offDelta = bridge().compare.onDelta((d) => {
      if (d.matchId === matchId) setState("running");
    });
    const offDone = bridge().compare.onDone(
      (d: { matchId: string; result: unknown; contentLang?: Language }) => {
        if (d.matchId !== matchId) return;
        // A run pinned to another language (codex A#3): its commentary is
        // not this panel's language and there is no badge here, so do not
        // show it -- re-read the state for the current language instead.
        if (d.contentLang !== undefined && d.contentLang !== langRef.current) {
          setResync((n) => n + 1);
          return;
        }
        setResult(d.result as CompareResult);
        setState("done");
        setError("");
        setStartedAt(null);
      },
    );
    const offError = bridge().compare.onError((d) => {
      if (d.matchId !== matchId) return;
      if (d.contentLang !== undefined && d.contentLang !== langRef.current) {
        setResync((n) => n + 1);
        return;
      }
      setState("error");
      setError(aiErrorText(d, langRef.current));
      setStartedAt(null);
    });
    return () => {
      offDelta();
      offDone();
      offError();
    };
  }, [matchId]);

  // Derive the compare input from the parsed match: the Friendly healer's
  // metrics, spec, talents, and the enemy-comp archetype. Defensive: any
  // shape mismatch yields null (button disabled) rather than crashing.
  // Nothing until the analysis tables are in: the comparison can start by
  // itself (the auto-run below), goes to the model and is stored, so an input
  // read without the talents — hero group "*" — would outlive this page.
  const dataState = useAnalysisDataState();
  const dataReady = dataState === "ready";
  const dataEpoch = useAnalysisDataEpoch();
  const input = useMemo(() => {
    if (!dataReady) return null;
    try {
      // toLegacySafe, not bare toLegacyMatch (desktop-dev rule): a doc with a
      // stripped event array throws inside the conversion, this useMemo's
      // catch turns that into input=null, and the comparison silently becomes
      // impossible for that match. Production docs are complete today
      // (measured 100/100 on the library), so this is hardening plus making
      // the trimmed test fixture usable — not a behavior change.
      const legacy = toLegacySafe(source);
      const players = Object.values(legacy.units).filter((u) => u.info);
      // owner = the player who recorded the log — the SAME predicate as the
      // AI panel (`resolveOwner`: playerId matched against a Friendly unit,
      // falling back to the friendly healer). Used to be an inline copy of
      // that chain (#10 residual, consolidated 2026-09-02); a DPS recorder
      // uses the DPS metric set (pro-comparison P1).
      const owner = resolveOwner(legacy);
      if (!owner) return null;
      const enemies = players.filter((u) => u.reaction !== owner.reaction);
      // Pipeline T507 (user ruling R137): the comparison's per-minute
      // numbers are taken over the analysed span — the round up to its first
      // untraded death or a leave, the round the prompt reads (branch review
      // 85-tk-L3-T490-2 #3: 3 control casts read 1.46 / min over the logged
      // 123.6 s and 1.85 over the analysed 97.4 s; the healer's value
      // differed in 194 | 64 rounds of 605 | 1215)
      const analysed = combatUpToRoundOver(legacy);
      const metrics = isHealerSpec(owner.spec)
        ? computeHealerMetrics(analysed, owner.name)
        : computeDpsMetrics(analysed, owner.name);
      const talents = (owner.info?.talents ?? [])
        .map((t: { id1: number }) => t.id1)
        .filter(Boolean);
      // #37 缺口二: same predicate as the corpus builder.
      const heroGroup = heroBuildGroupOf(owner.info?.talents);
      return {
        matchId,
        healerMetrics: metrics as unknown as Record<string, number | null>,
        enemyComp: enemyCompSignature(enemies.map((e) => specToString(e.spec))),
        spec: specToString(owner.spec),
        talents,
        heroGroup,
        bracket: legacy.startInfo?.bracket ?? "unknown",
        archetype: enemyCompArchetype(enemies),
        wowBuild: (datagenManifest as { build?: string }).build ?? "0.0.0.0",
      };
    } catch {
      return null;
    }
  }, [source, matchId, dataReady]);

  // Inline icons (#15): the spellNames table loads in the background and may
  // not be ready at first evaluation → englishNameIndex() is null and rich
  // rendering degrades to plain text permanently. Once the table is in we
  // rebuild the rich-text function so the display path heals itself (same
  // pattern as StructuredAnalysisPanel).
  const rich = useMemo(
    () => makeRichText(source, lang),
    [source, lang, dataEpoch],
  );

  const handleCompare = async (opts?: { auto?: boolean }) => {
    // Silent no-op fix (2026-08-02): when input is null (no owner resolved, or
    // the metric computation threw — see the useMemo's catch above) this used to
    // just return, setting neither an error nor a state. The panel stayed blank
    // and neither the user nor a developer got any clue. Now it says so.
    if (!input) {
      setError(t("report.pro.noInput"));
      setState("error");
      return;
    }
    setError("");
    setState("running");
    setStartedAt(Date.now());
    // The first half of the main-process compare.run (loadCorpus / lookupCell /
    // verifiedComparison) sits outside its own try, so anything thrown there
    // rejects this invoke. The call site is `void handleCompare()`, so not
    // catching it means an unhandled rejection plus a panel stuck on "running".
    try {
      // autoTriggered 随 run 落进 main 的 running 状态,重挂载后 getState 带回
      await bridge().compare.run({
        ...input,
        autoTriggered: opts?.auto === true,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState("error");
      setStartedAt(null);
    }
  };

  // Merged button (user feedback): a nonce change on the main AI-analysis
  // button also triggers the comparison
  const lastSignal = useRef(runSignal ?? 0);
  useEffect(() => {
    if (runSignal == null || runSignal === lastSignal.current) return;
    // a run asked for before the tables are in waits for them
    if (!dataReady) return;
    lastSignal.current = runSignal;
    void handleCompare();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runSignal, dataReady]);

  // Auto-run backfill (prod triage 2026-08-04): the runSignal nonce above was
  // the comparison's ONLY trigger in the whole product — hideActions removes
  // this panel's own button, and the batch / auto-analyze pipelines in main
  // never touch compare at all. So a match analyzed by any path other than the
  // merged button ends up with an analysis and no comparison, and no visible
  // way to ever get one ("分析生成了但没有同水平对比"). Disproven alternates,
  // measured on the real library: cohort coverage is not the cause (250/250
  // recent matches resolve a cell), nor is the bracket input (toLegacyMatch
  // synthesizes startInfo.bracket from the doc).
  //
  // When the mount check came back truly empty AND the match already has an
  // analysis, run once automatically. Gating on the analysis cache keeps the
  // model spend tied to "this match was analyzed" — opening the AI tab on a
  // never-analyzed match still runs nothing, exactly as before. One shot per
  // match id: an error outcome stays on screen rather than retry-looping.
  const autoRanFor = useRef<string | null>(null);
  useEffect(() => {
    if (!emptyChecked || state !== "idle" || result !== null || !input) return;
    if (autoRanFor.current === matchId) return;
    let cancelled = false;
    void (async () => {
      let hasAnalysis = false;
      try {
        const a = (await bridge().analysis.getState(matchId)) as {
          cached: { contentLang?: string } | null;
        } | null;
        // getState's `cached` is the analysis panel's own "an analysis exists"
        // judgment (active slot content, single source on the main side) --
        // in the current language: the other language's result is only read
        // back for display (spec §6.13) and does not start a comparison.
        hasAnalysis =
          a?.cached != null && (a.cached.contentLang ?? lang) === lang;
      } catch {
        // Stub bridge without the analysis surface (test bed / fixtures):
        // keep the old do-nothing behavior.
      }
      if (cancelled || !hasAnalysis) return;
      if (autoRanFor.current === matchId) return;
      autoRanFor.current = matchId;
      setAutoRan(true); // running 文案要解释「为什么自己跑起来了」
      void handleCompare({ auto: true });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emptyChecked, state, result, input, matchId, lang]);

  const dropped = compareDroppedReason(result?.droppedReason);

  const buttonText =
    state === "running"
      ? t("report.pro.running")
      : state === "done"
        ? t("report.pro.again")
        : t("report.pro.run");

  return (
    <div className="rpt-ai-panel">
      {error && <div className="rpt-ai-error">{error}</div>}
      {result && result.cellMeta && (
        <div className="rpt-ai-body">
          <h3>{t("report.pro.heading")}</h3>
          <p
            style={{
              color: "var(--ink-2)",
              fontSize: "12px",
              marginBottom: "12px",
            }}
          >
            {result.cellMeta.enemyComp
              ? t("report.pro.sameComp", { comp: result.cellMeta.enemyComp })
              : ""}
            {lang === "zh"
              ? specZh(result.cellMeta.spec)
              : result.cellMeta.spec}{" "}
            · {result.cellMeta.bracket} · {result.cellMeta.archetype} ·{" "}
            {result.cellMeta.buildGroup} build ·{" "}
            {t("report.pro.sampleN", { n: result.cellMeta.sampleN })}
            {result.cellMeta.enemyComp &&
              result.cellMeta.durationP50 != null && (
                <>
                  {t("report.pro.durationMedian")}
                  {Math.floor(result.cellMeta.durationP50 / 60)}:
                  {String(result.cellMeta.durationP50 % 60).padStart(2, "0")}
                  {result.cellMeta.firstKillTop
                    ? t("report.pro.firstKill", {
                        pct: result.cellMeta.firstKillTop.pct,
                        spec: result.cellMeta.firstKillTop.spec,
                      })
                    : ""}
                </>
              )}
          </p>
          <CohortDimsTable
            lang={lang}
            rows={cohortDims(result.verifiedComparison.dims, lang)}
            pending={result.verifiedComparison.pending}
          />
          {result.report !== null ? (
            <p style={{ whiteSpace: "pre-wrap", fontSize: "13px" }}>
              {rich(result.report)}
            </p>
          ) : (
            <div>
              <p
                style={{
                  color: "var(--mute)",
                  fontSize: "12px",
                  fontStyle: "italic",
                }}
              >
                {t("report.pro.measuredOnly")}
              </p>
              {dropped && (
                <p style={{ color: "var(--mute)", fontSize: "11px" }}>
                  {t("report.pro.reason")}
                  {t(DROPPED_KEY[dropped])}
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {result && !result.cellMeta && (
        <div className="rpt-ai-body">
          <p style={{ color: "var(--ink-2)", fontSize: "12px" }}>
            {t("report.pro.notEnough")}
          </p>
        </div>
      )}
      {/* Empty state (user report, 2026-08-02: "the cohort panel sometimes
          doesn't show up"): when result was null this component rendered not a
          single visible node — with hideActions it did not even render the
          action row — so the whole block was an empty box that reads as "the
          section disappeared". And a null result is the normal case, not an
          exceptional one: the compare cache is governed by three invalidation
          predicates (corpusVersion / prompt version / language), and after a
          remount lastSignal is initialised to the current nonce so the auto
          re-run branch never fires again — switch a tab and come back and it
          never returns. The empty state has to announce itself and offer a way
          out (the actions row below is forced to render when there is no
          result). */}
      {!result && !error && (
        <div className="rpt-ai-body">
          <h3>{t("report.pro.heading")}</h3>
          <p className="rpt-ai-none" data-testid="cohort-empty">
            {state === "running"
              ? [
                  t("report.pro.comparing"),
                  aiCfg
                    ? backendModelLabel(aiCfg.backend, aiCfg.model, lang)
                    : null,
                  elapsedS != null
                    ? t("report.pro.elapsed", { t: fmtElapsed(elapsedS) })
                    : null,
                  cliWaitHint(aiCfg?.backend, lang),
                  autoRan ? t("report.pro.autoRan") : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : t("report.pro.empty")}
          </p>
        </div>
      )}
      {input && typeof input.healerMetrics.healingGapCount === "number" && (
        // Healing gaps (#10 T3): not part of the cohort comparison (absent
        // from SCALAR_METRICS / the corpus), so we show the measured scalar
        // directly — the same lightweight copy as the cohort comparison rows.
        <p
          style={{
            color: "var(--ink-2)",
            fontSize: "12px",
            marginTop: "4px",
          }}
        >
          {t("report.pro.healingGaps", {
            s: (input.healerMetrics.healingGapSeconds ?? 0).toFixed(1),
            n: input.healerMetrics.healingGapCount,
          })}
        </p>
      )}
      {/* hideActions means "once there is a result, don't put a duplicate
          button next to the merged one" — not "never show a button". With no
          result this escape hatch has to stay, otherwise a blank block leaves
          the user with nothing to do but re-run the whole match analysis. */}
      <AnalysisDataNotice brief />
      {(!hideActions || !result) && (
        <div className="rpt-ai-actions">
          <button
            onClick={() => void handleCompare()}
            disabled={!input || state === "running"}
          >
            {dataState === "loading" ? t("report.ai.preparing") : buttonText}
          </button>
        </div>
      )}
    </div>
  );
}
