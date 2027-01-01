import type { Finding } from "@gladlog/analysis";
import { fmtTime, zoneMetadata } from "@gladlog/analysis";
import { interpolate } from "@gladlog/analysis/src/compare/claimChecker";
import { distillFacts } from "@gladlog/analysis/src/learning/distillRules";
import { habitBadgeText } from "@gladlog/analysis/src/learning/matchRules";
import {
  PATTERN_MIN_HITS,
  PATTERN_WINDOW_MATCHES,
  TREND_BUCKET_MATCHES,
} from "@gladlog/analysis/src/learning/patternScan";
import type {
  LearnedRule,
  RulesDoc,
} from "@gladlog/analysis/src/learning/types";
import { useEffect, useMemo, useRef, useState } from "react";

import type { LearningState } from "../../../main/learning";
import type { StoredMatchMeta } from "../../../main/matchStore";
import type { Language, MessageKey } from "../../../shared/i18n";
import { bridge } from "../bridge";
import { aiErrorText, type AiFailure } from "../i18n/aiErrorText";
import { formatDateTime } from "../i18n/format";
import { useT } from "../i18n/LangProvider";
import { ContentLangBadge } from "../report/components/ContentLangBadge";
import { specName } from "../report/data/gameConstants";
import { categoryLabel, severityLabel } from "../report/derive/findingDisplay";
import { shortUnitName } from "../report/derive/teamSide";
import { CharacterDetail, CharacterOverview } from "./CharacterStats";
import {
  type DashPeriod,
  deriveBracketLines,
  deriveCharacterCards,
  deriveCurrentRating,
  deriveDashboard,
  deriveRatingDeltas,
  listCharacters,
  periodStart,
  RATE_MIN_N_ROW,
  RATE_MIN_N_TOTAL,
  rateDisplay,
} from "./dashboard";
import { MatchListRow, SpecDot } from "./MatchListRow";

const PERIOD_KEY: Record<DashPeriod, MessageKey> = {
  today: "stats.period.today",
  week: "stats.period.week",
  all: "stats.period.all",
};

const SERIES_COLORS = ["#d9a842", "#60a5fa", "#34d399", "#f472b6"];

/** Series colors (1h): 3v3 = accent, Solo Shuffle = win, everything else falls
 * through to the old palette. */
const seriesColor = (bracket: string, i: number): string =>
  bracket === "3v3"
    ? "var(--accent)"
    : /shuffle/i.test(bracket)
      ? "var(--win)"
      : SERIES_COLORS[i % SERIES_COLORS.length]!;

const fmtMD = (t: number): string => {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/** Single-pass [min, max]. `Math.min(...values)` pushes every element onto the
 * call stack and overflows on a long rating history; this walks the array
 * instead. Empty input yields [Infinity, -Infinity], the same as the spread
 * form (callers guard on length anyway). */
const minMax = (values: number[]): [number, number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
};

/** Win-rate bar color bands (shared by the comp and per-zone cards):
 * >=55 green, <=45 red, grey in between. */
const rateBarColor = (pct: number): string =>
  pct >= 55 ? "var(--win)" : pct <= 45 ? "var(--loss)" : "#9397ab";

/** The notebook entry's result label: a drawn Solo Shuffle lobby (the
 * recorder went 3-3, ruling R172) is neither a win nor a loss (T620). */
export function notebookResultKey(result: string): MessageKey {
  const r = result.toLowerCase();
  if (r === "win") return "stats.result.win";
  if (r === "draw") return "stats.result.draw";
  return "stats.result.loss";
}

function RatingCurve({
  series,
}: {
  series: ReturnType<typeof deriveDashboard>["ratingSeries"];
}) {
  const { lang, t } = useT();
  const W = 760;
  const H = 160;
  const PAD = { l: 44, r: 10, t: 10, b: 16 };
  const all = series.flatMap((s) => s.points);
  if (all.length < 2) {
    return <p className="dash-empty">{t("stats.curve.notEnough")}</p>;
  }
  const [t0, t1] = minMax(all.map((p) => p.t));
  const [r0, r1] = minMax(all.map((p) => p.rating));
  const pad = Math.max(20, (r1 - r0) * 0.1);
  const x = (t: number): number =>
    PAD.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - PAD.l - PAD.r);
  const y = (r: number): number =>
    H -
    PAD.b -
    ((r - (r0 - pad)) / (r1 + pad - (r0 - pad))) * (H - PAD.t - PAD.b);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="dash-curve"
      data-testid="dash-curve"
    >
      {/* Three y-axis levels + x-axis date ticks (1h) */}
      {[r0, (r0 + r1) / 2, r1].map((r) => (
        <g key={r}>
          <line
            x1={PAD.l}
            x2={W - PAD.r}
            y1={y(r)}
            y2={y(r)}
            className="rpt-tl-grid"
          />
          <text x={4} y={y(r) + 4} className="rpt-tl-axis">
            {Math.round(r)}
          </text>
        </g>
      ))}
      {[t0, (t0 + t1) / 2, t1].map((t, i) => (
        <text
          key={i}
          x={x(t)}
          y={H - 2}
          className="rpt-tl-axis"
          textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}
        >
          {fmtMD(t)}
        </text>
      ))}
      {series.map((s, i) => {
        const color = seriesColor(s.bracket, i);
        const last = s.points[s.points.length - 1]!;
        return (
          <g key={s.bracket}>
            <path
              fill="none"
              stroke={color}
              strokeWidth={1.6}
              d={s.points
                .map(
                  (p, j) =>
                    `${j === 0 ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.rating).toFixed(1)}`,
                )
                .join(" ")}
            />
            {s.points.map((p, j) => (
              <circle key={j} cx={x(p.t)} cy={y(p.rating)} r={2} fill={color}>
                <title>{`${s.bracket} · ${Math.round(p.rating)} · ${formatDateTime(p.t, lang)}`}</title>
              </circle>
            ))}
            {/* Endpoint dot + current-rating label */}
            <circle cx={x(last.t)} cy={y(last.rating)} r={3.5} fill={color} />
            <text
              x={x(last.t) + 5}
              y={y(last.rating) + 3.5}
              className="dash-series-label"
              fill={color}
            >
              {Math.round(last.rating)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** 44px rating sparkline (1e): lives in the KPI tower's "current rating" card
 * and opens the full RatingCurve on click.
 * The curve svg is stretched with preserveAspectRatio=none (pure trend
 * indication), so the first/last value labels (spec 3.5-4②) are absolutely
 * positioned in the HTML layer — inside an svg <text> they would be distorted
 * along with it. */
function RatingSparkline({
  points,
  color,
}: {
  points: { t: number; rating: number }[];
  color: string;
}) {
  if (points.length < 2) return null;
  const W = 240;
  const H = 44;
  const P = 3;
  const t0 = points[0]!.t;
  const t1 = points[points.length - 1]!.t;
  const [r0, r1] = minMax(points.map((p) => p.rating));
  const x = (t: number) => P + ((t - t0) / Math.max(1, t1 - t0)) * (W - 2 * P);
  const y = (r: number) =>
    H - P - ((r - r0) / Math.max(1, r1 - r0)) * (H - 2 * P);
  // Label vertical position tracks its endpoint's y (as a percentage), clamped
  // to [14%, 86%] so it cannot escape the box
  const topPct = (r: number) =>
    Math.min(86, Math.max(14, (y(r) / H) * 100)).toFixed(0);
  const first = points[0]!.rating;
  const lastR = points[points.length - 1]!.rating;
  return (
    <span className="dash-spark-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="dash-spark"
        data-testid="dash-sparkline"
        aria-hidden="true"
      >
        <path
          fill="none"
          stroke={color}
          strokeWidth={1.6}
          d={points
            .map(
              (pt, i) =>
                `${i === 0 ? "M" : "L"}${x(pt.t).toFixed(1)},${y(pt.rating).toFixed(1)}`,
            )
            .join(" ")}
        />
        <circle
          cx={x(t1)}
          cy={y(points[points.length - 1]!.rating)}
          r={2.5}
          fill={color}
        />
      </svg>
      <span
        className="dash-spark-lab"
        style={{ left: 2, top: `${topPct(first)}%` }}
      >
        {Math.round(first)}
      </span>
      <span
        className="dash-spark-lab"
        style={{ right: 2, top: `${topPct(lastR)}%`, color }}
      >
        {Math.round(lastR)}
      </span>
    </span>
  );
}

/**
 * Record dashboard (phase3 #1 → 1e redesign): two columns, KPI tower on the
 * left (270px) and coaching cards on the right. The full-width rating-curve
 * card is gone; the curve now lives in a modal opened from the "current rating"
 * sparkline. The mistakes notebook and long-term patterns are merged into a
 * single "what to practise this week" card. Clicking a comp row returns to the
 * match list with that spec's filter preset.
 */
interface NotebookEntry {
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
  /** Recording character (absent on older backends / stubs). */
  playerName?: string;
  /** A shuffle round: `matchId` is the round's own cache directory (flags
   * live there); opening goes to its lobby on this round (GH #255 M4). */
  lobbyId?: string;
  roundIndex?: number;
  /** Language the finding was generated in (spec §6.13); absent from older
   * stubs, read as the current language. */
  contentLang?: Language;
}
interface NotebookGroup {
  category: string;
  count: number;
  recurring: number;
  done: number;
  entries: NotebookEntry[];
}

export function StatsDashboard({
  onCompClick,
  onZoneClick,
  onOpenMatch,
}: {
  /** Comp row click: return to the list filtered by that comp's first specId. */
  onCompClick?: (specId: number) => void;
  /** Per-zone row click: return to the list filtered by that zoneId (spec 2-3). */
  onZoneClick?: (zoneId: string) => void;
  /** Clicking a recent instance under "most frequent mistakes" opens that match. */
  /** `roundIndex`: open a shuffle lobby on that round. */
  onOpenMatch?: (matchId: string, roundIndex?: number) => void;
}) {
  const { lang, t } = useT();
  const [metas, setMetas] = useState<StoredMatchMeta[]>([]);
  const [period, setPeriod] = useState<DashPeriod>("week");
  // Character filter (separates records for multi-character players;
  // undefined = all)
  const [character, setCharacter] = useState<string | undefined>(undefined);
  // 战绩页改版: the overview's bracket filter, and the bracket tab picked on
  // a character page (undefined = that character's most played bracket).
  const [overviewBracket, setOverviewBracket] = useState<string | undefined>(
    undefined,
  );
  const [detailBracket, setDetailBracket] = useState<string | undefined>(
    undefined,
  );
  const [notebook, setNotebook] = useState<NotebookGroup[]>([]);
  const [openCats, setOpenCats] = useState<Record<string, boolean>>({});
  const [rulesDoc, setRulesDoc] = useState<RulesDoc | null>(null);
  const [learnState, setLearnState] = useState<LearningState | null>(null);
  const [distillError, setDistillError] = useState<AiFailure | null>(null);
  const [learnError, setLearnError] = useState<string | null>(null);
  // Full rating-curve modal (1e): opened from the sparkline
  const [curveOpen, setCurveOpen] = useState(false);
  // Index rebuild (round 2, P0): the empty-comp state and legacy-row hints
  // rebuild in place instead of sending the user to the developer view.
  // Every match in the library goes through the worker, so hundreds of matches
  // take real time — there is no progress channel, only running/done states.
  // The concurrency guard lives in main (matchStore.rebuildIndex is
  // single-flight): switching pages unmounts and loses the running state here,
  // so clicking again only joins the in-flight run and never starts a second
  // loop.
  const [rebuild, setRebuild] = useState<{
    running: boolean;
    /** Outcome of the last run, rendered in the current language. */
    done: { updated: number; failed: number } | "error" | null;
  }>({ running: false, done: null });
  // Unmount guard: a rebuild takes minutes, so the component may be long gone
  // by the time it resolves (agy review #1)
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  const runRebuild = () => {
    if (rebuild.running) return;
    setRebuild({ running: true, done: null });
    void (async () => {
      try {
        const r = await bridge().matches.rebuildIndex();
        // A rebuild rewrites metaExtras/roundStats: refetch the list right
        // away so the comp/win-rate cards refresh in place
        const all = await bridge().matches.list();
        if (!aliveRef.current) return;
        setMetas(all);
        setRebuild({
          running: false,
          done: { updated: r.updated, failed: r.failed },
        });
      } catch {
        if (aliveRef.current) setRebuild({ running: false, done: "error" });
      }
    })();
  };
  const reloadLearning = () => {
    try {
      const api = (
        bridge() as unknown as {
          learning?: {
            getRules(): Promise<RulesDoc | null>;
            getState(): Promise<LearningState>;
          };
        }
      ).learning;
      if (!api) return;
      void api
        .getRules()
        .then(setRulesDoc)
        .catch(() => {});
      void api
        .getState()
        .then(setLearnState)
        .catch(() => {});
    } catch {
      /* the test stub does not expose this surface */
    }
  };

  useEffect(() => {
    reloadLearning();
    try {
      const api = (
        bridge() as unknown as {
          learning?: {
            onDone(
              cb: (d: { distillError?: AiFailure }) => void,
            ): () => void;
            onRoundsReady?(cb:()=>void):()=>void;
            onProgress(
              cb: (p: { scanned: number; total: number }) => void,
            ): () => void;
            onError(cb: (d: { message: string }) => void): () => void;
          };
        }
      ).learning;
      if (!api) return undefined;
      const offDone = api.onDone?.((d) => {
        setDistillError(d.distillError ?? null);
        setLearnError(null);
        reloadLearning();
      });
      // A sidecar can be rebuilt without any ledger change.
      const offRounds=api.onRoundsReady?.(reloadLearning);
      const offProgress = api.onProgress?.((p) => {
        if (p.scanned === p.total) {
          reloadLearning();
          return;
        }
        setLearnState((s) =>
          s
            ? { ...s, backfill: { running: true, ...p } }
            : {
                backfill: { running: true, ...p },
                consolidating: false,
                ledgerMatches: 0,
                badLines: 0,
                lastConsolidatedAt: null,
              },
        );
      });
      const offError = api.onError?.((d) => {
        setLearnError(d.message);
      });
      return () => {
        offDone?.();
        offRounds?.();
        offProgress?.();
        offError?.();
      };
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    const refresh = () => {
      void bridge()
        .matches.list()
        .then((all) => setMetas(all))
        .catch(() => {});
      // Refetch the mistakes notebook too: ingestion usually comes with
      // analysis-cache changes
      try {
        void bridge()
          .analysis.notebook()
          .then(setNotebook)
          .catch(() => setNotebook([]));
      } catch {
        setNotebook([]);
      }
    };
    refresh();
    // Records update live with ingestion (backlog #12): no longer stuck on the
    // snapshot taken at mount while the watcher backfills history or ingests in
    // real time. Debounced to coalesce bulk ingestion (a history import floods
    // in hundreds of matches at once).
    let timer: ReturnType<typeof setTimeout> | null = null;
    let un: (() => void) | undefined;
    try {
      un = bridge().logs.onMatchStored(() => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(refresh, 500);
      });
    } catch {
      /* the test stub has no logs surface */
    }
    return () => {
      if (timer) clearTimeout(timer);
      un?.();
    };
  }, []);

  const flagEntry = (e: NotebookEntry, flag: "done" | "recurring") => {
    const next = e.flag === flag ? null : flag;
    // Match on the stable key (matchId+flagKey = the backend setFlag key
    // semantics): reference equality breaks after a refresh or a double click
    // while the IPC is pending, decoupling the UI from persisted state
    // (agy review #1)
    const isTarget = (x: NotebookEntry) =>
      x.matchId === e.matchId && x.flagKey === e.flagKey;
    try {
      void bridge()
        .analysis.setFlag(e.matchId, e.flagKey, next)
        .then(() =>
          setNotebook((groups) =>
            groups.map((g) => ({
              ...g,
              recurring: g.entries.filter((x) =>
                isTarget(x) ? next === "recurring" : x.flag === "recurring",
              ).length,
              done: g.entries.filter((x) =>
                isTarget(x) ? next === "done" : x.flag === "done",
              ).length,
              entries: g.entries.map((x) =>
                isTarget(x) ? { ...x, flag: next } : x,
              ),
            })),
          ),
        )
        .catch(() => {});
    } catch {
      /* the test stub does not expose this surface */
    }
  };

  const characters = useMemo(() => listCharacters(metas), [metas]);
  // Rating deltas on the recent-matches card: the same algorithm as the App's
  // match list (single-sourced in dashboard.ts)
  const ratingDeltas = useMemo(() => deriveRatingDeltas(metas), [metas]);
  // On a character page the tables below follow the selected bracket tab.
  const effBracket = useMemo(() => {
    if (!character) return undefined;
    const lines = deriveBracketLines(metas, period, Date.now(), character);
    return (
      lines.find((l) => l.bracket === detailBracket)?.bracket ??
      lines[0]?.bracket
    );
  }, [metas, period, character, detailBracket]);
  const dash = useMemo(
    () => deriveDashboard(metas, period, Date.now(), character, effBracket),
    [metas, period, character, effBracket],
  );
  const overview = useMemo(
    () => deriveCharacterCards(metas, period, Date.now(), overviewBracket),
    [metas, period, overviewBracket],
  );
  const overviewTotals = useMemo(() => {
    const d = deriveDashboard(metas, period, Date.now(), undefined, overviewBracket);
    return { games: d.games, rateWins: d.rateWins, rateGames: d.rateGames };
  }, [metas, period, overviewBracket]);
  const bracketsInPeriod = useMemo(() => {
    const from = periodStart(period, Date.now());
    const seen = new Map<string, number>();
    for (const m of metas)
      if (m.startTime >= from && m.playerName)
        seen.set(m.bracket, (seen.get(m.bracket) ?? 0) + 1);
    return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([b]) => b);
  }, [metas, period]);
  // Characters exist once any row carries playerName: then the page is the
  // per-character one; a library of only legacy rows keeps the old layout.
  const perCharacter = characters.length > 0;
  const cur = useMemo(
    () =>
      deriveCurrentRating(metas, periodStart(period, Date.now()), character),
    [metas, period, character],
  );

  // Comp and map rows count shuffle per round.
  const rowKey =
    effBracket && /shuffle/i.test(effBracket)
      ? ("stats.row.rounds" as const)
      : ("stats.row.games" as const);
  // The mistakes notebook follows the page: every character on the overview,
  // one character on its page (entries carry the recording character). The
  // long-term patterns are computed over the whole ledger, so they stay on
  // the overview only.
  const shownNotebook = useMemo(() => {
    if (!character) return notebook;
    const out: NotebookGroup[] = [];
    for (const g of notebook) {
      const entries = g.entries.filter((e) => e.playerName === character);
      if (entries.length === 0) continue;
      out.push({
        ...g,
        count: entries.length,
        recurring: entries.filter((e) => e.flag === "recurring").length,
        done: entries.filter((e) => e.flag === "done").length,
        entries,
      });
    }
    return out.sort((a, b) => b.count - a.count);
  }, [notebook, character]);
  const showLearning = !character && !!(rulesDoc || learnState);
  // Shared between the legacy layout and the per-character pages.
  const practiceCard = (
    <>
        {(shownNotebook.length > 0 || showLearning) && (
          <div className="dash-card" data-testid="dash-practice">
            <span className="dash-card-head">
              <span className="rpt-card-label">
                {t("stats.practice.title")}
              </span>
              {showLearning && (
                <>
                  <button
                    className="dash-learning-run"
                    disabled={learnState?.consolidating}
                    onClick={() => {
                      try {
                        void (
                          bridge() as unknown as {
                            learning?: { consolidate(): Promise<void> };
                          }
                        ).learning?.consolidate();
                      } catch {
                        /* noop */
                      }
                    }}
                  >
                    {learnState?.consolidating
                      ? t("stats.learning.consolidating")
                      : t("stats.learning.consolidate")}
                  </button>
                </>
              )}
            </span>
            {/* "Sorted by impact": the two sources share no common unit
            (notebook = frequency, patterns = trend state), so the ordering is
            structural — cross-match stable patterns first (high impact),
            notebook entries by frequency behind them; no synthetic score is
            invented. */}
            {showLearning && (
              <div data-testid="dash-learning">
                <p className="dash-learning-meta">
                  {learnState?.backfill?.running
                    ? t("stats.learning.backfill", {
                        scanned: learnState.backfill.scanned,
                        total: learnState.backfill.total,
                      })
                    : t("stats.learning.ledger", {
                        n: learnState?.ledgerMatches ?? 0,
                      }) +
                      (learnState?.lastConsolidatedAt
                        ? t("stats.learning.lastConsolidated", {
                            when: formatDateTime(
                              learnState.lastConsolidatedAt,
                              lang,
                            ),
                          })
                        : t("stats.learning.notConsolidated"))}
                  {learnState && learnState.badLines > 0
                    ? t("stats.learning.badLines", { n: learnState.badLines })
                    : ""}
                  {distillError
                    ? t("stats.learning.distillFailed", {
                        error: aiErrorText(distillError, lang),
                      })
                    : ""}
                  {learnError
                    ? t("stats.learning.consolidateFailed", {
                        error: learnError,
                      })
                    : ""}
                </p>
                {(rulesDoc?.rules ?? []).map((r: LearnedRule) => {
                  const facts = distillFacts(r.stats);
                  // Model-written text. Each language falls back to the
                  // other one, labelled with the content's language (spec
                  // §6.13); the next consolidation fills in the current
                  // language lazily (see LearnedRule.description). The
                  // placeholder only shows when neither language exists.
                  // Blank text counts as missing (codex B3fix#1: the
                  // distillation audit accepts ""), and each badge follows
                  // the language actually picked.
                  const otherLang = lang === "en" ? "zh" : "en";
                  const pick = (field: Partial<Record<Language, string>>) => {
                    const has = (l: Language) => !!field[l]?.trim();
                    const l = has(lang)
                      ? lang
                      : has(otherLang)
                        ? otherLang
                        : null;
                    return l ? { text: field[l]!, lang: l } : null;
                  };
                  const descPick = pick(r.description);
                  const advPick = pick(r.advice);
                  const desc = descPick?.text;
                  const adv = advPick?.text;
                  const descFallback = descPick?.lang === otherLang;
                  const advFallback = advPick?.lang === otherLang;
                  const max = Math.max(1, ...r.stats.trend);
                  return (
                    <div key={r.ruleId} className="dash-learning-rule">
                      <span
                        className={`dash-learning-status ${r.status}`}
                        title={
                          r.status === "improved"
                            ? t("stats.rule.improvedTitle")
                            : t("stats.rule.activeTitle")
                        }
                      >
                        {r.status === "improved"
                          ? t("stats.rule.improved")
                          : t("stats.rule.active")}
                      </span>
                      <span className="dash-learning-cat">
                        {categoryLabel(r.category, lang)}
                        {r.eventTypes.length > 0
                          ? ` · ${r.eventTypes.join("+")}`
                          : ""}
                        {r.condition?.enemySpec
                          ? t("stats.rule.vsSpec", {
                              spec: r.condition.enemySpec,
                            })
                          : r.condition?.zoneId
                            ? t("stats.rule.onMap", {
                                zone: r.condition.zoneId,
                              })
                            : ""}
                      </span>
                      <span className="dash-learning-count">
                        {habitBadgeText(r, lang)}
                      </span>
                      <span
                        className="dash-learning-trend"
                        title={t("stats.rule.trendTitle", {
                          n: TREND_BUCKET_MATCHES,
                        })}
                      >
                        {r.stats.trend.map((h, i) => (
                          <i
                            key={i}
                            style={{ height: `${4 + (h / max) * 12}px` }}
                            className={h > 0 ? "hit" : ""}
                          />
                        ))}
                      </span>
                      <p
                        className="dash-learning-desc"
                        data-content-lang={
                          descFallback ? otherLang : undefined
                        }
                      >
                        {desc
                          ? interpolate(desc, facts)
                          : t("stats.rule.noDescription")}
                        {descFallback && (
                          <ContentLangBadge contentLang={otherLang} />
                        )}
                      </p>
                      {adv && (
                        <p
                          className="dash-learning-advice"
                          data-content-lang={
                            advFallback ? otherLang : undefined
                          }
                        >
                          💡 {interpolate(adv, facts)}
                          {advFallback && (
                            <ContentLangBadge contentLang={otherLang} />
                          )}
                        </p>
                      )}
                      <span className="dash-learning-evidence">
                        {r.evidence.map((id) => (
                          <button
                            key={id}
                            onClick={() => {
                              const round = rulesDoc?.evidenceRounds?.[id];
                              if (round) onOpenMatch?.(round.lobbyId, round.index);
                              else onOpenMatch?.(id);
                            }}
                          >
                            {t("stats.rule.viewExample")}
                          </button>
                        ))}
                      </span>
                    </div>
                  );
                })}
                {(rulesDoc?.rules ?? []).length === 0 &&
                  !learnState?.backfill?.running && (
                    <p className="dash-learning-empty">
                      {t("stats.rule.empty", {
                        window: PATTERN_WINDOW_MATCHES,
                        hits: PATTERN_MIN_HITS,
                      })}
                    </p>
                  )}
              </div>
            )}
            {character && (rulesDoc || learnState) && (
              <p className="dash-learning-meta">
                {t("stats.practice.patternsOnOverview")}
              </p>
            )}
            {shownNotebook.length > 0 && (
              <div data-testid="dash-notebook">
                {shownNotebook.map((g) => {
                  const open = !!openCats[g.category];
                  return (
                    <div key={g.category} className="dash-nb-group">
                      <button
                        className="dash-nb-head"
                        onClick={() =>
                          setOpenCats((o) => ({
                            ...o,
                            [g.category]: !o[g.category],
                          }))
                        }
                      >
                        <span className="dash-nb-caret">
                          {open ? "▼" : "▸"}
                        </span>
                        {/* Display goes through the Chinese vocabulary
                            (enum slugs and legacy free-form words are both
                            normalized); the aggregation key is untouched */}
                        <span className="dash-nb-cat">
                          {categoryLabel(g.category, lang)}
                        </span>
                        <span className="dash-nb-count">×{g.count}</span>
                        {g.recurring > 0 && (
                          <span className="dash-issue-rec">
                            ↻ {g.recurring}
                          </span>
                        )}
                        {g.done > 0 && (
                          <span className="dash-issue-done">✓ {g.done}</span>
                        )}
                      </button>
                      {open &&
                        g.entries.map((e, i) => (
                          <div
                            key={`${e.matchId}:${e.flagKey}:${i}`}
                            className="dash-nb-entry"
                          >
                            <span className="dash-nb-when">
                              {new Date(e.startTime).getMonth() + 1}/
                              {new Date(e.startTime).getDate()}
                            </span>
                            {!character && e.playerName && (
                              <span className="dash-nb-char">
                                {shortUnitName(e.playerName)}
                              </span>
                            )}
                            <span className="dash-nb-meta">
                              {e.zoneId
                                ? (zoneMetadata[e.zoneId]?.name ??
                                  e.bracket ??
                                  "")
                                : (e.bracket ?? "")}
                              {e.result
                                ? ` · ${t(notebookResultKey(e.result))}`
                                : ""}
                            </span>
                            <span
                              className={`dash-nb-sev rpt-finding-${e.severity}`}
                            >
                              <span className="rpt-finding-sev">
                                {severityLabel(
                                  e.severity as Finding["severity"],
                                  lang,
                                )}
                              </span>
                            </span>
                            <span
                              className="dash-nb-title"
                              title={e.explanation}
                              data-content-lang={
                                e.contentLang && e.contentLang !== lang
                                  ? e.contentLang
                                  : undefined
                              }
                            >
                              {e.title}
                            </span>
                            <ContentLangBadge
                              contentLang={e.contentLang ?? lang}
                            />
                            <span className="dash-nb-actions">
                              <button
                                className={e.flag === "done" ? "active" : ""}
                                title={t("stats.notebook.markFixed")}
                                onClick={() => flagEntry(e, "done")}
                              >
                                ✓
                              </button>
                              <button
                                className={
                                  e.flag === "recurring" ? "active rec" : ""
                                }
                                title={t("stats.notebook.markRecurring")}
                                onClick={() => flagEntry(e, "recurring")}
                              >
                                ↻
                              </button>
                              {onOpenMatch && (
                                <button
                                  className="dash-issue-recent"
                                  onClick={() =>
                                    e.lobbyId != null
                                      ? onOpenMatch(e.lobbyId, e.roundIndex)
                                      : onOpenMatch(e.matchId)
                                  }
                                >
                                  {t("stats.notebook.openMatch")}
                                </button>
                              )}
                            </span>
                          </div>
                        ))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
    </>
  );
  const detailTables = (
    <>
        <div className="dash-tables">
          <div className="dash-card">
            <span className="rpt-card-label">{t("stats.comps.title")}</span>
            <div className="dash-comps">
              {dash.comps.slice(0, 12).map((c) => {
                const pct = c.games > 0 ? (100 * c.wins) / c.games : 0;
                const r = rateDisplay(c.wins, c.games, RATE_MIN_N_ROW);
                // Below the row floor the bar stays neutral — a 1-0 row
                // must not read as a green 100%.
                const barColor = r.belowFloor ? "#9397ab" : rateBarColor(pct);
                return (
                  <div
                    key={c.specIds.join("+")}
                    className={
                      onCompClick ? "dash-comp dash-comp-click" : "dash-comp"
                    }
                    onClick={
                      onCompClick && c.specIds.length > 0
                        ? () => onCompClick(c.specIds[0]!)
                        : undefined
                    }
                    title={c.specIds.map((id) => specName(id)).join(" + ")}
                  >
                    <span className="dash-comp-specs">
                      {c.specIds.map((id, i) => (
                        <SpecDot key={i} specId={id} classId={0} />
                      ))}
                    </span>
                    <span className="dash-comp-track">
                      <span
                        className="dash-comp-bar"
                        style={{ width: `${pct}%`, background: barColor }}
                      />
                    </span>
                    <span
                      className="dash-comp-num"
                      style={{ color: barColor }}
                    >
                      {r.primary}
                      <span className="dash-comp-games">
                        {t(rowKey, { n: c.games })}
                      </span>
                    </span>
                  </div>
                );
              })}
              {dash.comps.length === 0 && (
                <div className="dash-empty">
                  {dash.games > 0 ? (
                    <>
                      {t("stats.comps.noIndex")}
                      <button
                        className="rpt-btn dash-rebuild"
                        data-testid="dash-rebuild"
                        disabled={rebuild.running}
                        onClick={runRebuild}
                      >
                        {rebuild.running
                          ? t("stats.rebuild.runningLong")
                          : t("stats.rebuild.button")}
                      </button>
                    </>
                  ) : (
                    t("stats.comps.empty")
                  )}
                </div>
              )}
            </div>
            <div className="dash-comp-foot">
              {dash.comps.length > 0 && t("stats.comps.clickHint")}
              {dash.legacyRows > 0 && dash.comps.length > 0 && (
                <>
                  {t("stats.comps.legacy", { n: dash.legacyRows })}
                  <button
                    className="dash-rebuild-inline"
                    data-testid="dash-rebuild"
                    disabled={rebuild.running}
                    onClick={runRebuild}
                  >
                    {rebuild.running
                      ? t("stats.rebuild.running")
                      : t("stats.rebuild.button")}
                  </button>
                </>
              )}
              {rebuild.done && (
                <span className="dash-rebuild-msg">
                  {rebuild.done === "error"
                    ? t("stats.rebuild.failed")
                    : t("stats.rebuild.done", {
                        updated: rebuild.done.updated,
                        failedPart:
                          rebuild.done.failed > 0
                            ? t("stats.rebuild.doneFailed", {
                                failed: rebuild.done.failed,
                              })
                            : "",
                      })}
                </span>
              )}
            </div>
          </div>

          <div className="dash-card">
            <span className="rpt-card-label">{t("stats.zones.title")}</span>
            {/* Row layout (spec 2-3, decided by the user): name + win-rate
                bar + n%·x matches; clicking returns to the list with the zone
                filter — same row structure and color bands as the comp card */}
            <div className="dash-comps" data-testid="dash-zones">
              {dash.zones.slice(0, 12).map((z) => {
                const pct = z.games > 0 ? (100 * z.wins) / z.games : 0;
                const r = rateDisplay(z.wins, z.games, RATE_MIN_N_ROW);
                const barColor = r.belowFloor ? "#9397ab" : rateBarColor(pct);
                const name =
                  zoneMetadata[z.zoneId]?.name ?? `zone ${z.zoneId}`;
                return (
                  <div
                    key={z.zoneId}
                    className={
                      onZoneClick ? "dash-comp dash-comp-click" : "dash-comp"
                    }
                    onClick={
                      onZoneClick ? () => onZoneClick(z.zoneId) : undefined
                    }
                    title={name}
                  >
                    <span className="dash-zone-name">{name}</span>
                    <span className="dash-comp-track">
                      <span
                        className="dash-comp-bar"
                        style={{ width: `${pct}%`, background: barColor }}
                      />
                    </span>
                    <span
                      className="dash-comp-num"
                      style={{ color: barColor }}
                    >
                      {r.primary}
                      <span className="dash-comp-games">
                        {t(rowKey, { n: z.games })}
                      </span>
                    </span>
                  </div>
                );
              })}
              {dash.zones.length === 0 && (
                <div className="dash-empty">{t("stats.zones.empty")}</div>
              )}
            </div>
            {dash.zones.length > 0 && onZoneClick && (
              <div className="dash-comp-foot">
                {t("stats.zones.clickHint")}
              </div>
            )}
          </div>
        </div>

        {/* Recent matches (round 2, P0): the main filler for the big empty
            right column at 4K. Reuses the match list's rich MatchListRow;
            clicking goes straight to the report. */}
        {dash.recent.length > 0 && (
          <div className="dash-card" data-testid="dash-recent">
            <span className="rpt-card-label">{t("stats.recent.title")}</span>
            <div className="dash-recent-list">
              {/* div role=button rather than <button>: MatchListRow is a
                  block-level div and a button may only contain phrasing
                  content, so neither axe nor HTML validation would pass
                  (agy review #3) */}
              {dash.recent.map((m) => (
                <div
                  key={m.id}
                  role="button"
                  tabIndex={0}
                  className="dash-recent-row"
                  title={t("stats.recent.open")}
                  onClick={onOpenMatch ? () => onOpenMatch(m.id) : undefined}
                  onKeyDown={
                    onOpenMatch
                      ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onOpenMatch(m.id);
                          }
                        }
                      : undefined
                  }
                >
                  <MatchListRow
                    meta={m}
                    ratingDelta={ratingDeltas.get(m.id)}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
    </>
  );

  return (
    <div className="dash" data-testid="stats-dashboard">
      {/* Title row (1h): record + character chips + period control on the right */}
      <div className="dash-head">
        <span className="dash-title">{t("stats.title")}</span>
        <div className="rpt-mode-seg dash-period">
          {(Object.keys(PERIOD_KEY) as DashPeriod[]).map((p) => (
            <button
              key={p}
              className={p === period ? "active" : ""}
              onClick={() => setPeriod(p)}
            >
              {t(PERIOD_KEY[p])}
            </button>
          ))}
        </div>
      </div>

      {perCharacter && character ? (
        <CharacterDetail
          metas={metas}
          period={period}
          character={character}
          characters={[...overview.cards, ...overview.minor].map((c) => c.name)}
          bracket={effBracket}
          onBracket={setDetailBracket}
          onBack={() => setCharacter(undefined)}
          onPick={(n) => {
            setCharacter(n);
            setDetailBracket(undefined);
          }}
        >
          {practiceCard}
          {detailTables}
        </CharacterDetail>
      ) : perCharacter ? (
        <>
          <CharacterOverview
            cards={overview.cards}
            minor={overview.minor}
            unnamed={overview.unnamed}
            totals={overviewTotals}
            brackets={bracketsInPeriod}
            bracket={overviewBracket}
            onBracket={setOverviewBracket}
            onShowAll={period !== "all" ? () => setPeriod("all") : undefined}
            onRebuild={runRebuild}
            rebuilding={rebuild.running}
            onPick={(n) => {
              setCharacter(n);
              setDetailBracket(overviewBracket);
            }}
          />
          {practiceCard}
        </>
      ) : (
      /* 1e two columns: KPI tower (270px) on the left + coaching card column
          on the right; the full-width curve card is gone */
      <div className="dash-grid">
        <div className="dash-kpi-col" data-testid="dash-band">
          <div className="dash-kpi-card">
            <span className="dash-kpi-v">{dash.games}</span>
            <span className="dash-kpi-k">{t("stats.kpi.games")}</span>
          </div>
          {(() => {
            // Small-N honesty (UI review #8): below RATE_MIN_N_TOTAL the
            // counts are the big numeral and the percentage is demoted.
            const r = rateDisplay(
              dash.rateWins,
              dash.rateGames,
              RATE_MIN_N_TOTAL,
            );
            return (
              <div className="dash-kpi-card" data-testid="dash-kpi-rate">
                <span
                  className="dash-kpi-v"
                  style={
                    !r.belowFloor &&
                    dash.rateGames > 0 &&
                    dash.rateWins * 2 >= dash.rateGames
                      ? { color: "#a8e6c4" }
                      : undefined
                  }
                >
                  {r.primary}
                </span>
                <span className="dash-kpi-k">
                  {t("stats.kpi.winRate")}
                  {r.secondary ? ` · ${r.secondary}` : ""}
                  {dash.rateGames !== dash.games ? t("stats.kpi.byRound") : ""}
                  {r.belowFloor && dash.rateGames > 0
                    ? t("stats.kpi.smallSample", { n: RATE_MIN_N_TOTAL })
                    : ""}
                </span>
              </div>
            );
          })()}
          <div className="dash-kpi-card">
            <span className="dash-kpi-v">
              {cur ? (
                <>
                  {cur.rating}
                  {cur.delta != null && cur.delta !== 0 && (
                    <span className="dash-band-sub">
                      {" "}
                      {cur.delta > 0 ? "↑" : "↓"}
                      {Math.abs(cur.delta)}
                    </span>
                  )}
                </>
              ) : (
                "—"
              )}
            </span>
            <span className="dash-kpi-k">
              {cur
                ? t("stats.kpi.currentRatingBracket", { bracket: cur.bracket })
                : t("stats.kpi.currentRating")}
            </span>
            {cur &&
              (() => {
                const idx = dash.ratingSeries.findIndex(
                  (sr) => sr.bracket === cur.bracket,
                );
                const pts = idx >= 0 ? dash.ratingSeries[idx]!.points : [];
                return pts.length >= 2 ? (
                  <button
                    type="button"
                    className="dash-spark-btn"
                    title={t("stats.kpi.sparkTitle")}
                    aria-label={t("stats.kpi.sparkAria")}
                    onClick={() => setCurveOpen(true)}
                  >
                    <RatingSparkline
                      points={pts}
                      color={seriesColor(cur.bracket, Math.max(0, idx))}
                    />
                  </button>
                ) : null;
              })()}
          </div>
          <div className="dash-kpi-card">
            <span className="dash-kpi-v">
              {dash.medianDurationS != null
                ? fmtTime(dash.medianDurationS)
                : "—"}
            </span>
            <span className="dash-kpi-k">{t("stats.kpi.medianDuration")}</span>
          </div>
        </div>
        <div className="dash-main-col">
          {practiceCard}

          {detailTables}
        </div>
      </div>
      )}

      {/* Full rating-curve modal (1e): opened from the sparkline; closed by
          clicking the backdrop or the ✕ */}
      {curveOpen && (
        <div
          className="dash-modal-backdrop"
          onClick={() => setCurveOpen(false)}
        >
          <div
            className="dash-modal"
            role="dialog"
            aria-label={t("stats.curve.title")}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="dash-card-head">
              <span className="rpt-card-label">
                {character
                  ? t("stats.curve.headingCharacter", {
                      name: shortUnitName(character),
                    })
                  : t("stats.curve.headingAll")}
              </span>
              <span className="dash-legend">
                {dash.ratingSeries.map((sr, i) => (
                  <span key={sr.bracket} className="dash-legend-item">
                    <span
                      className="dash-legend-line"
                      style={{ background: seriesColor(sr.bracket, i) }}
                    />
                    {sr.bracket}
                  </span>
                ))}
              </span>
              <button
                type="button"
                className="dash-modal-close"
                aria-label={t("stats.close")}
                onClick={() => setCurveOpen(false)}
              >
                ✕
              </button>
            </span>
            <RatingCurve series={dash.ratingSeries} />
          </div>
        </div>
      )}
    </div>
  );
}

export { periodStart };
