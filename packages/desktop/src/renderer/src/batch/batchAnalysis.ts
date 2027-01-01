import type { Finding } from "@gladlog/analysis";

import type { Language } from "../../../shared/i18n/index";
import { loadAnalysisData } from "../analysisData";
import { bridge } from "../bridge";
import {
  buildAnalysisInput,
  buildDeepenPacks,
} from "../report/derive/analysisInput";
import { ensureRawStreams } from "../report/derive/rawStreamsCache";
import type { ReportSource } from "../report/derive/types";
import type { BatchItemLabel } from "./itemLabel";

/** One entry in the batch queue (computed from the meta list on the UI side;
 * the driver knows nothing about meta). The label stays unformatted: the bar
 * words it in the current UI language (formatBatchItemLabel). */
export type BatchItem = { id: string; label: BatchItemLabel };

export type BatchStatus = {
  running: boolean;
  total: number;
  /** Matches processed so far (including skipped/failed). */
  done: number;
  ok: number;
  skipped: number;
  failed: number;
  /** Labels of the matches in flight, in start order (empty when none). */
  currentLabels: BatchItemLabel[];
  cancelled: boolean;
  /** End time of the most recent batch (drives showing/hiding the completion
   * summary); cleared when a new batch starts. */
  finishedAt: number | null;
  /** The analysis tables did not load: nothing was sent, every match counts
   * as failed, and the summary says why. */
  noData: boolean;
};

type CachedResult = {
  findings: Finding[];
  hadNarration: boolean;
  deepened?: boolean;
  /** Language the result was generated in (spec §6.13); absent from older
   * stubs, read as the current language. */
  contentLang?: Language;
} | null;

/** `r` when it was generated in `lang` (spec §6.13), else null. An unknown
 * `lang` (older stubs) or a result without `contentLang` passes. */
function inLang(r: CachedResult, lang: string | undefined): CachedResult {
  return r && (lang === undefined || (r.contentLang ?? lang) === lang)
    ? r
    : null;
}

const status: BatchStatus = {
  running: false,
  total: 0,
  done: 0,
  ok: 0,
  skipped: 0,
  failed: 0,
  currentLabels: [],
  cancelled: false,
  finishedAt: null,
  noData: false,
};

/** Concurrency (2026-08-01 production feedback "batch is too slow": switched
 * from serial to concurrent). 3 lanes is the compromise between speeding up the
 * local CLI backends (claude -p takes minutes per match) and API backend rate
 * limits / renderer memory (each lane independently holds a doc plus its
 * inflated legacy copy). Safety basis: CLI temp files are already isolated by
 * pid + incrementing sequence number (localAiBackends.ts), and main's
 * run/deepen buckets generations per matchId, so several matches in flight
 * never invalidate each other; shuffle rounds and cross-match units share one
 * queue, so rounds run in parallel too. */
const BATCH_CONCURRENCY = 3;

/** Ids of the analysis units currently in flight (used for targeted cancel);
 * empty when idle. */
const inFlight = new Set<string>();

const subscribers = new Set<() => void>();
const notify = () => {
  // Subscribers are React setState calls: hand out a shallow snapshot, never
  // the mutable singleton
  for (const cb of subscribers) cb();
};

export function getBatchStatus(): BatchStatus {
  return { ...status };
}

export function subscribeBatch(cb: () => void): () => void {
  subscribers.add(cb);
  return () => subscribers.delete(cb);
}

export function cancelBatch(): void {
  if (!status.running) return;
  status.cancelled = true;
  // Cancel each in-flight unit individually (main judges staleness by
  // generation, the run invoke resolves in place, and the worker then sees
  // cancelled and exits). NEVER call cancel with no argument — that would abort
  // an analysis the user started manually on another match (agy flash review
  // F1).
  for (const mid of inFlight) {
    try {
      void bridge().analysis.cancel(mid, true);
    } catch {
      /* the test stub has no such surface */
    }
  }
  notify();
}

/** Dismissing the completion summary must live on the singleton: kept in
 * component state, switching views would remount and pop it up again. */
export function dismissBatchSummary(): void {
  status.finishedAt = null;
  notify();
}

/** cancelled = the batch was cancelled before this unit's round started: not
 * counted, like a match the batch never got to. */
type UnitOutcome = "ok" | "skipped" | "failed" | "cancelled";

/**
 * Run one source (a whole match, or a single shuffle round) through the full
 * single-match pipeline: getState for cache/running → buildAnalysisInput → run
 * → read the cache for the result → deep dive.
 * The output is identical to clicking "AI analysis" manually (it shares the
 * build predicates in analysisInput.ts, main's same run/deepen service, and the
 * same on-disk cache).
 */
async function processSource(
  source: ReportSource,
  matchId: string,
  skipAnalyzed: boolean,
  /** Intent guard (BACKLOG #26 Task 2): the on-disk storage id (`item.id` —
   * for a shuffle, the lobby directory; for a regular match, identical to
   * `matchId`) raw.txt actually lives under. Awaited (not fire-and-forget)
   * here: the batch driver has nothing better to do while it waits, and an
   * awaited guard is deterministic (no race with the main run) — unlike
   * MatchReport.tsx's UI path, where a user always takes seconds to click
   * "Analyze" after the report opens. */
  storageId: string,
): Promise<UnitOutcome> {
  const ai = bridge().analysis;
  const {
    cached: anyLangCached,
    running,
    lang,
  } = (await ai.getState(matchId)) as {
    cached: CachedResult;
    running: boolean;
    lang?: string;
  };
  // getState hands back the other language's result when the current one has
  // no hit (display only, spec §6.13). For the batch it is "not analyzed" --
  // the same per-language judgment as listAnalyzed.
  const cached = inLang(anyLangCached, lang);
  // Running elsewhere (the user clicked it manually): never double-run,
  // whatever the mode — two concurrent runs on one match id would race the
  // same cache file.
  if (running) return "skipped";
  // Already cached: skipped in the default mode; in re-analyze mode
  // (skipAnalyzed=false, the batch bar's 跳过已分析 unchecked) the run
  // proceeds and main overwrites the slot — same semantics as the panel's
  // 重新分析 button.
  if (skipAnalyzed && cached) return "skipped";

  await ensureRawStreams(source, storageId);
  // Reading the raw log can take seconds: the batch may be over by now.
  if (status.cancelled) return "cancelled";
  const input = buildAnalysisInput(source, matchId);
  if (!input) return "failed";
  inFlight.add(matchId);
  // This round's own completion (codex A#4): main emits done before the run
  // invoke resolves, carrying the result it wrote and the language it pinned
  // at the start. That -- not a later getCached under whatever language the
  // UI has switched to -- identifies the result to deep-dive. Stubs without
  // the onDone facet fall back to the getCached read below.
  let ownDone: {
    result: CachedResult;
    contentLang?: Language;
    persisted?: false;
  } | null = null;
  let unsubDone: (() => void) | null = null;
  try {
    if (typeof ai.onDone === "function")
      unsubDone = ai.onDone((d) => {
        if (d.matchId !== matchId) return;
        ownDone = {
          result: d.result as CachedResult,
          contentLang: d.contentLang,
          persisted: d.persisted,
        };
      });
  } catch {
    unsubDone = null;
  }
  try {
    // invoke only resolves once the whole round is done (including the disk
    // write and the done emit)
    // false: main refused, the user ran this match while it was prepared
    if ((await ai.run(input, { skipAnalyzed })) === false) return "skipped";
  } catch {
    return "failed";
  } finally {
    unsubDone?.();
  }
  if (status.cancelled) return "failed";
  // The language now: the user may have switched while the round ran (main
  // pins the start language, so the round wrote that language's cache, and
  // main's deepen refuses findings of another language).
  let langNow = lang;
  try {
    langNow = ((await ai.getState(matchId)) as { lang?: string }).lang ?? lang;
  } catch {
    /* keep the pre-run language */
  }
  let result: CachedResult;
  if (unsubDone) {
    // No done event = the round failed or was superseded: nothing of this
    // round to count or deep-dive (whatever getCached holds is an older
    // result).
    const done = ownDone as {
      result: CachedResult;
      contentLang?: Language;
      persisted?: false;
    } | null;
    if (!done?.result) return "failed";
    // The round ran but its cache write failed (GH #230): nothing on disk for
    // listAnalyzed / the report to find, so it is not a success.
    if (done.persisted === false) return "failed";
    const runLang = done.contentLang ?? (lang as Language | undefined);
    // Finished in the language it started in, which is no longer the current
    // one: counted, but no deep dive in the wrong language.
    if (langNow !== undefined && runLang !== undefined && runLang !== langNow)
      return "ok";
    result = { ...done.result, ...(runLang ? { contentLang: runLang } : {}) };
  } else {
    // Older stubs: read the result, *then* compare the language. Under a new
    // language getCached falls back to the fresh other-language result, and
    // deep-diving it would write it into the new language's cache.
    const anyLangResult = (await ai.getCached(matchId)) as CachedResult;
    const inCurrent = inLang(anyLangResult, langNow);
    if (!inCurrent) {
      if (anyLangResult && langNow !== lang && inLang(anyLangResult, lang))
        return "ok";
      // No cache = error path or cancelled; run already emitted the error,
      // this only counts it.
      return "failed";
    }
    result = inCurrent;
  }
  if (!result) return "failed";

  // The round is saved; a batch cancelled since starts no deep dive.
  if (status.cancelled) return "ok";
  // Deep-dive round: same trigger conditions as the panel (narration present,
  // findings present, not yet deepened)
  if (result.hadNarration && result.findings.length > 0 && !result.deepened) {
    // the chips' language = the language main's deepen pins (checked above:
    // the result is in langNow)
    const resultLang: Language =
      result.contentLang ?? (langNow === "en" ? "en" : "zh");
    const packs = buildDeepenPacks(
      source,
      result.findings,
      input.candidates,
      input.ownerName,
      resultLang,
    );
    try {
      await ai.deepen(
        {
          matchId,
          findings: result.findings,
          // main refuses the deep dive when this is not its current language
          contentLang: resultLang,
          packs,
          spec: input.spec,
          ownerName: input.ownerName,
        },
        true,
      );
    } catch {
      /* a failed deep dive isn't fatal; keep the first round */
    }
  }
  return "ok";
}

/** Bookkeeping for one batch entry (a whole match, or one shuffle match): with
 * round-level concurrency an entry's units may be spread across several
 * workers, so the entry is only settled when its last unit lands. */
type ItemState = {
  item: BatchItem;
  pendingUnits: number;
  anyOk: boolean;
  anyFailed: boolean;
  settled: boolean;
};

/**
 * Batch analysis: a unit-level concurrency pool (BATCH_CONCURRENCY units in
 * flight at once). An analysis unit = a whole match or a single shuffle round;
 * cross-match units and same-match rounds share one queue, so the rounds of a
 * single shuffle run in parallel too. The output is identical to opening each
 * round manually (it shares processSource's single-match pipeline). A
 * module-level singleton: switching views does not interrupt it, and a repeated
 * start is simply ignored. The progress unit is unchanged:
 * done/ok/skipped/failed are still counted per **match**.
 */
export async function startBatch(
  items: BatchItem[],
  opts?: {
    /** Default true (the behavior before the option existed). False = 重新分析:
     * cached units run again and overwrite; in-flight units are still never
     * doubled. */
    skipAnalyzed?: boolean;
  },
): Promise<void> {
  if (status.running || items.length === 0) return;
  const skipAnalyzed = opts?.skipAnalyzed ?? true;
  status.running = true;
  status.total = items.length;
  status.done = 0;
  status.ok = 0;
  status.skipped = 0;
  status.failed = 0;
  status.cancelled = false;
  status.finishedAt = null;
  status.noData = false;
  status.currentLabels = [];
  notify();

  // Display: the matches in flight (several rounds of the same match show up
  // only once)
  const activeItems = new Set<BatchItem>();
  const updateLabel = () => {
    status.currentLabels = [...activeItems].map((it) => it.label);
  };

  const settleItem = (st: ItemState) => {
    if (st.settled) return;
    st.settled = true;
    activeItems.delete(st.item);
    updateLabel();
    if (st.anyFailed) status.failed++;
    else if (st.anyOk) status.ok++;
    else status.skipped++;
    status.done++;
    notify();
  };

  // Pending-unit queue + lazy per-match loading: match.json is tens of MB at
  // the median, so never preload everything; the next match is only loaded once
  // the queue drains, keeping resident memory to "units in flight + the match
  // just loaded".
  type MatchDoc = { kind?: string; data?: unknown };
  const unitQueue: Array<{
    st: ItemState;
    source: ReportSource;
    mid: string;
  }> = [];
  let nextItem = 0;
  const touched: ItemState[] = [];

  const takeUnit = async (): Promise<(typeof unitQueue)[number] | null> => {
    for (;;) {
      const u = unitQueue.shift();
      if (u) return u;
      if (status.cancelled || nextItem >= items.length) return null;
      const item = items[nextItem++];
      let doc: MatchDoc | null = null;
      try {
        doc = (await bridge().matches.get(item.id)) as MatchDoc | null;
      } catch {
        doc = null;
      }
      const st: ItemState = {
        item,
        pendingUnits: 0,
        anyOk: false,
        anyFailed: false,
        settled: false,
      };
      touched.push(st);
      if (!doc?.data) {
        st.anyFailed = true;
        settleItem(st);
        continue;
      }
      // A shuffle's analysis unit is a round (round.id is the cache key); a
      // whole match's unit is itself
      const units: Array<{ source: ReportSource; mid: string }> =
        doc.kind === "shuffle"
          ? (
              (doc.data as { rounds?: Array<ReportSource & { id: string }> })
                .rounds ?? []
            ).map((r) => ({ source: r, mid: r.id }))
          : [{ source: doc.data as ReportSource, mid: item.id }];
      if (units.length === 0) {
        settleItem(st); // no units (empty shuffle) = nothing to do, count skipped
        continue;
      }
      st.pendingUnits = units.length;
      for (const u of units) unitQueue.push({ st, ...u });
    }
  };

  // Load mutex: when several workers drain the queue at once, each match is
  // loaded exactly once and its units are never enqueued twice. A promise chain
  // serializes takeUnit; errors on the chain are swallowed so later callers
  // never inherit an already-rejected chain.
  let loadChain: Promise<unknown> = Promise.resolve();
  const takeUnitLocked = (): Promise<(typeof unitQueue)[number] | null> => {
    const p = loadChain.then(takeUnit, takeUnit);
    loadChain = p.catch(() => null);
    return p;
  };

  const worker = async (): Promise<void> => {
    while (!status.cancelled) {
      const u = await takeUnitLocked();
      if (!u) return;
      activeItems.add(u.st.item);
      updateLabel();
      notify();
      let r: UnitOutcome;
      try {
        r = await processSource(u.source, u.mid, skipAnalyzed, u.st.item.id);
      } catch {
        // An unexpected reject at the IPC layer only kills this one unit, not
        // the whole batch (agy flash review F3)
        r = "failed";
      } finally {
        inFlight.delete(u.mid);
      }
      if (r === "ok") u.st.anyOk = true;
      else if (r === "failed") u.st.anyFailed = true;
      if (r === "cancelled") return; // its match is settled below if any ran
      if (--u.st.pendingUnits === 0) settleItem(u.st);
      else notify();
    }
  };

  try {
    // Spell names in the prompt must never degrade: the tables have to be ready
    // before candidates are built (contract in analysis/data/ensure.ts)
    try {
      await loadAnalysisData();
    } catch {
      status.noData = true;
      status.failed = items.length;
      status.done = items.length;
      return; // nobody awaits a batch: the summary is where this is told
    }
    await Promise.all(
      Array.from({ length: Math.min(BATCH_CONCURRENCY, items.length) }, () =>
        worker(),
      ),
    );
    // Cancellation cleanup: matches that were worked on (any success/failure
    // recorded) settle as usual under the old accounting; untouched ones are
    // not counted.
    if (status.cancelled) {
      for (const st of touched) {
        if (!st.settled && (st.anyOk || st.anyFailed)) settleItem(st);
      }
    }
  } finally {
    inFlight.clear();
    status.running = false;
    status.currentLabels = [];
    status.finishedAt = Date.now();
    notify();
  }
}
