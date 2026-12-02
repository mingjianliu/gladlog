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

/** How many of a scan's own last report lines a refused run prints. */
export const FAILED_TAIL_LINES = 5;

/** Keeps the last `n` lines of what a scan's own report printed (a printed
 * string with newlines is several lines; blank lines are skipped). `writeReport` stops feeding it
 * before it appends the run's unmapped summary, so the summary never pushes
 * the scan's own reason out (codex 85-tk-L2-T451-rb2 #2). */
export class ReportTail {
  private readonly lines: string[] = [];
  constructor(private readonly n = FAILED_TAIL_LINES) {}
  push(text: string): void {
    for (const l of text.split("\n")) {
      // a blank line says nothing and must not take a reason's place
      if (l.trim() === "") continue;
      this.lines.push(l);
      if (this.lines.length > this.n) this.lines.shift();
    }
  }
  get(): string[] {
    return [...this.lines];
  }
}

/** A report's printer: every line goes to `write`; only the scan's own
 * lines feed its tail, until `endOwn()` — after it come the run's lines (the
 * unmapped summary), which must not push the scan's reason out of the tail
 * (codex 85-tk-L2-T451-rb2 #2). */
export function reportPrinter(write: (line: string) => void): {
  print: (text: string) => void;
  endOwn: () => void;
  tail: () => string[];
} {
  const tail = new ReportTail();
  let own = true;
  return {
    print: (text) => {
      write(text);
      if (own) tail.push(text);
    },
    endOwn: () => {
      own = false;
    },
    tail: () => tail.get(),
  };
}

/** Each failed scan's own last report lines, as `  <name>: <line>`: the
 * reason a load failure or a scan over nothing wrote, said before a refused
 * run drops the stage with its report (T422; codex 85-tk-L2-T451-rb #2,
 * -rb2 #2). A scan with no tail (it threw before printing) gives nothing;
 * its exception is in the refusal's own reason list. */
export function failedReportTails(
  tails: ReadonlyMap<string, readonly string[]>,
  failed: Iterable<string>,
): string[] {
  const out: string[] = [];
  for (const name of failed)
    for (const l of tails.get(name) ?? []) out.push(`  ${name}: ${l}`);
  return out;
}
