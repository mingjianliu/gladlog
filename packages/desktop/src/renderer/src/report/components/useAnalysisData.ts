import { analysisDataEpoch } from "@gladlog/analysis";
import { useSyncExternalStore } from "react";

import {
  type AnalysisDataState,
  analysisDataState,
  subscribeAnalysisData,
} from "../../analysisData";

/** Loading, ready or failed (analysisData.ts). */
export function useAnalysisDataState(): AnalysisDataState {
  // the third: `verify:vision` renders these components to a string
  return useSyncExternalStore(
    subscribeAnalysisData,
    analysisDataState,
    analysisDataState,
  );
}

/**
 * Whether the lazily loaded analysis tables (spell names, talents, hero
 * talents) are ALL in: whatever goes to a model, to disk or into an export is
 * built only when this is true. What the page shows does not wait for it, see
 * `useAnalysisDataEpoch`.
 */
export function useAnalysisData(): boolean {
  return useAnalysisDataState() === "ready";
}

/**
 * Which of the tables are in. A `useMemo` that reads the analysis layer for
 * display has it among its deps, so a page drawn before a table arrived reads
 * once more when it has. The app opens the newest match by itself at launch,
 * without waiting; the caches under the derives drop what was read too early
 * (analysis utils/epochCache.ts), a memo over them would go on showing it.
 *
 * Each table counts by itself: with the names failed for good, the talents
 * that land later still take back a kill window that was never there.
 *
 * It has its last value from the first render on when the tables came first,
 * so that path renders no more than without it.
 * `test/lazyTableReaders.test.ts` finds the memos that need it.
 */
export function useAnalysisDataEpoch(): number {
  return useSyncExternalStore(
    subscribeAnalysisData,
    analysisDataEpoch,
    analysisDataEpoch,
  );
}
