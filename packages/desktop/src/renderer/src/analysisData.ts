import {
  analysisDataReady,
  ensureAnalysisData,
  ensureHeroTalents,
  ensureSpellNames,
  ensureTalentData,
} from "@gladlog/analysis";

/**
 * The analysis tables (spell names, talents, hero talents) as the renderer
 * asks for them — one state, one wait, for every entry point:
 *
 *  - a component reads the state (`report/components/useAnalysisData.ts`);
 *  - an action whose result is sent to a model, stored, copied or exported
 *    awaits `loadAnalysisData()` and does nothing when it throws
 *    (`test/modelEntries.test.ts` lists them).
 *
 * A failed load does not heal by asking again: once the import of a file has
 * failed, this page's module map keeps the failure and a second import of it
 * sends no request (measured in the packaged app, Electron 38). What helps is
 * a fresh page — `reloadWindow()`.
 */
export type AnalysisDataState = "loading" | "ready" | "failed";

/** The tables are files next to the app and take about a second. Past this
 * the load counts as failed; if it lands after all, the state turns ready. */
export const ANALYSIS_DATA_TIMEOUT_MS = 30_000;

/** Thrown by `loadAnalysisData`. Tells the one failure the user can do
 * something about from whatever else an action may throw. */
export class AnalysisDataError extends Error {
  constructor(options?: ErrorOptions) {
    super("analysis data not loaded", options);
    this.name = "AnalysisDataError";
  }
}

let failed = false;
let attempt: Promise<void> | undefined;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of listeners) l();
};

export function analysisDataState(): AnalysisDataState {
  return analysisDataReady() ? "ready" : failed ? "failed" : "loading";
}

/** Resolves when every table is in; throws `AnalysisDataError` when one
 * cannot be loaded or none of it ends in time. */
export function loadAnalysisData(): Promise<void> {
  if (analysisDataReady()) return Promise.resolve();
  if (!attempt) {
    attempt = new Promise<void>((resolve, reject) => {
      const fail = (cause?: unknown) => {
        clearTimeout(timer);
        failed = true;
        console.error("[analysis-data] not loaded", cause ?? "timed out");
        notify();
        reject(new AnalysisDataError({ cause }));
      };
      const timer = setTimeout(fail, ANALYSIS_DATA_TIMEOUT_MS);
      ensureAnalysisData().then(() => {
        clearTimeout(timer);
        resolve();
        notify();
      }, fail);
    });
    // One table that cannot be loaded ends the wait for all three, not the
    // arrival of the others: what the page shows follows each of them.
    for (const table of [ensureSpellNames, ensureTalentData, ensureHeroTalents])
      table().then(notify, () => {});
    // whoever waits hears of it; nobody waiting is no unhandled rejection
    attempt.catch(() => {});
  }
  return attempt;
}

/** Hear of every change of `analysisDataState()` and of every table that
 * comes in (`analysisDataEpoch()`). Starts the wait. */
export function subscribeAnalysisData(listener: () => void): () => void {
  listeners.add(listener);
  void loadAnalysisData().catch(() => {});
  return () => {
    listeners.delete(listener);
  };
}
