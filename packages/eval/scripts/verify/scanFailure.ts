/**
 * One scan's report, run so that its failure is its own (pipeline T452,
 * retro #1): a scan fails by throwing or by setting `process.exitCode` (a
 * module that did not load, a scan over 0 contexts). `verify/run.ts` used to
 * read the process's exit code after every report and publish nothing when
 * one scan had set it; it now runs each report through this, publishes the
 * others and names the failed one.
 */

/** Runs `report` with the exit code cleared and gives back why it failed
 * (undefined when it did not). The exit code set before is restored either
 * way, so one scan's failure never reads as the next one's. */
export function runIsolatedReport(report: () => void): string | undefined {
  const before = process.exitCode;
  process.exitCode = undefined;
  let why: string | undefined;
  try {
    report();
    if (process.exitCode)
      why = `its report set exit code ${process.exitCode} (the report says why)`;
  } catch (e) {
    why = `its report threw — ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    process.exitCode = before;
  }
  return why;
}

/** the `<scan>:<check>|<kind>` keys of the scans that did not fail: a failed
 * scan's report may have filed kinds before it failed, and none of them is
 * a coverage gap (T452 codex #7) */
export function kindsOfScans(
  kinds: Iterable<string>,
  failed: ReadonlySet<string>,
): Set<string> {
  return new Set(
    [...kinds].filter((k) => !failed.has(k.slice(0, k.indexOf(":")))),
  );
}
