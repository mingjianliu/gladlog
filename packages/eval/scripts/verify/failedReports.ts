/**
 * verify/failedReports.ts — what a run directory says about a failed scan
 * (pipeline T452, T477). `run.ts` publishes a failed scan's report as
 * `<stem>.FAILED.txt` / `.json` and names it in FAILED.txt; a partial
 * `--scans` rerun clears only its own scans' files, so another scan's
 * `<stem>.FAILED.*` can outlive FAILED.txt. Every reader of a run directory
 * (`compare.ts`, `coverSet.ts`) refuses one that holds either: a failed
 * scan's numbers are not a report, and the coverage beside it lacks that
 * scan's rows.
 */
import { existsSync, readdirSync } from "node:fs";

/** the file naming every scan that failed in a run */
export const FAILED_FILE = "FAILED.txt";

/** a failed scan's own report (`<stem>.FAILED.txt` / `.json`) */
export const isFailedScanReport = (name: string): boolean =>
  name === FAILED_FILE || /\.FAILED\.(txt|json)$/.test(name);

/** the failed-scan files in a run directory, sorted; none for a clean run */
export function failedScanReports(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(isFailedScanReport).sort();
}
