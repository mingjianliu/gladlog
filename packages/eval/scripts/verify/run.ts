/**
 * verify/run.ts — every corpus scan over one walk of a capture.
 *
 *   npx tsx packages/eval/scripts/verify/run.ts <captureDir> --out <dir>
 *     [--scans corpusFactScan3,fact2Scan] [--only <check,…>] [--workers N]
 *     [--archive-dir <dir>] [--files N] [--freeze] [--coverage] [--flush-mb N]
 *     [--chunks N] [--join-from <dir>]
 *
 * Each worker reads one contiguous run of the contexts (never cutting an
 * archive) and writes its accumulators; this process joins them in run order
 * and prints every report, to the file names the serial chains wrote. So the
 * reports compare with a serial run line for line, in the order of the walk.
 *
 * Reports are written to a staging directory and published only once the whole
 * run checked out: a dead worker, a truncated state file, a missing context or a
 * scan that failed its own report leaves no report, and the previous run's are
 * gone before this one starts, so nothing partial or stale can be mistaken for
 * a clean run. `--chunks N` cuts the walk into N runs (default four per
 * worker), `--workers` of them at a time (the wide corpus: a chunk that dies of
 * SIGILL is walked again alone, and no process holds a third of the corpus).
 * A walk that finished keeps its accumulators when the join after it throws,
 * and `--join-from <that directory>` joins them without walking again (same
 * capture, split and scan list — the code may differ: a fixed report writer is
 * what a join is rerun for); the reports do not depend on any of the three.
 * The parent cuts the walk once and records it (`split.json`) for every worker
 * and retry; a verdict takes the walk's own files out of its directory and
 * removes the directory only if that leaves it empty. A walk that did not finish
 * (a signal, a dead worker, the memory watch, a SIGKILL) keeps the chunks it
 * finished in `.verify-walk-<out's name>` beside `--out`; the next run with the
 * same capture, selection, split, scan list and code walks only the chunks
 * that directory lacks, then joins them all in run order (T518: a job cut by
 * the window's hard stop no longer walks the corpus again). `--files N` keeps the first N
 * contexts (a quick pass); `--freeze` deep-freezes the rows, which proves no
 * check writes to what the owners and scans share; `--coverage` writes
 * `coverage.json` for `verify/coverSet.ts`.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { deserialize, serialize } from "node:v8";

import { ensureAnalysisData } from "@gladlog/analysis";

import { operandsOf, workerArgv } from "./argv";
import { countsOf } from "./compare";
import {
  coverageGapsOf,
  CoverageTracker,
  type ICoverageRow,
  type IReported,
} from "./coverage";
import { FAILED_FILE } from "./failedReports";
import { type MergeRule, mergeState } from "./merge";
import {
  forEachContext,
  type IContextFile,
  listContextFiles,
  splitContexts,
  summarizeUnmapped,
} from "./rounds";
import { argOf, type IScan, type IScanOpts } from "./scan";
import {
  failedReportTails,
  kindsOfScans,
  reportPrinter,
  runIsolatedReport,
} from "./scanFailure";
import {
  chunkStatePath,
  clearChunk,
  codeIdentity,
  finishedChunks,
  type IResumeKey,
  isAnyWalkFile,
  isInsideDir,
  makeStageDir,
  readSplitRun,
  removeWalk,
  resumableChunks,
  resumableSplit,
  resumableWalkDir,
  sliceKey,
  STAGE_MARKER,
  WALK_FILE,
  writeChunkState,
  writeResume,
  writeSplit,
} from "./stage";
import { timed, timing } from "./timing";

/** every unmapped context, written when there is one (T452) */
const UNMAPPED_FILE = "unmapped.txt";

interface ISpec {
  name: string;
  /** the serial chains' file name */
  stem: string;
  examples: number;
  json: boolean;
  /** beside the scans, not in scripts/ */
  file?: string;
}

/** report order and the flags the chains ran each scan with */
const SPECS: ISpec[] = [
  { name: "corpusFactScan", stem: "corpusFactScan", examples: 5, json: true },
  { name: "corpusFactScan2", stem: "corpusFactScan2", examples: 5, json: true },
  { name: "corpusFactScan3", stem: "corpusFactScan3", examples: 5, json: true },
  { name: "corpusFactScan4", stem: "corpusFactScan4", examples: 5, json: true },
  { name: "corpusFactScan5", stem: "corpusFactScan5", examples: 5, json: true },
  { name: "fact2Scan", stem: "net-fact2Scan", examples: 20, json: false },
  {
    name: "pressFactScan",
    stem: "net-pressFactScan",
    examples: 20,
    json: false,
  },
  {
    name: "breakFactScan",
    stem: "net-breakFactScan",
    examples: 20,
    json: false,
  },
  {
    name: "gates",
    stem: "gates",
    examples: 0,
    json: true,
    file: "verify/gates",
  },
];

const FREE_STOP_PCT = 20;
const WORKER_HEAP_MB = 4096;
const FLUSH_MB = Number(argOf("--flush-mb") ?? 1000);
const DIR = process.argv[2];
const OUT = argOf("--out");
const WORKER = argOf("--worker");
const ARCHIVE_DIR = argOf("--archive-dir") ?? "";
const FREEZE = process.argv.includes("--freeze");
const COVERAGE = process.argv.includes("--coverage");
/** Three, not six: the desktop stays usable and a run costs minutes more.
 * Reports do not depend on the count. */
const WORKERS = Number(argOf("--workers") ?? 3);
/** contiguous runs the walk is cut into, `CHUNKS_PER_WORKER` per worker unless
 * told. One run per worker left the CPU idle at the end of every walk: the
 * static cost model in `splitContexts` misses, so one worker ran on alone
 * (2026-12-01, wsl2 --workers 8: one node at 100 %, 93 % idle). Smaller runs
 * pulled by the lanes as they free up keep every worker busy until the tail is
 * one small run. Reports do not depend on the count (the join is in run order). */
const CHUNKS_PER_WORKER = 4;
const CHUNKS_GIVEN = argOf("--chunks");
/** the directory a finished walk kept: join it, walk nothing */
const JOIN_FROM = argOf("--join-from");
/** the walk's chunk count: `--chunks`; else, joining a kept walk, the count it
 * recorded (a walk kept before the default changed joins with the same
 * arguments); else four per worker, capped in `main` at the archives selected
 * so no worker loads the scans to walk nothing */
let CHUNKS = Number(CHUNKS_GIVEN ?? WORKERS * CHUNKS_PER_WORKER);
if (JOIN_FROM && CHUNKS_GIVEN === undefined)
  try {
    const kept = JSON.parse(
      readFileSync(join(JOIN_FROM, WALK_FILE), "utf8"),
    ) as { chunks?: unknown };
    if (Number.isInteger(kept.chunks)) CHUNKS = kept.chunks as number;
  } catch {
    // no kept walk to read: the join below says so
  }
/** a chunk whose node died of SIGILL is walked this many times at most */
const SIGILL_ATTEMPTS = 3;
const FILES = argOf("--files");
const STATE = argOf("--state");
const only = argOf("--scans")?.split(",");
/** `--only <check,…>`: the checks a scan that takes the option keeps
 * (`corpusFactScan5` runs only the modules that own one — T208 / GH #218
 * 10.10: the flag was read by the scan's own CLI and dropped here, so a
 * one-check pass still walked every module). Handed to the workers with the
 * rest of the command line. */
const ONLY_CHECKS = argOf("--only")?.split(",").filter(Boolean);
const specs = SPECS.filter((s) => !only || only.includes(s.name));
// the capture is the first argument, never a flag: `run.ts --join-from --out
// reports` would otherwise take `--join-from` for the capture, skip it in the
// check below (which starts after the capture) and clear the reports
if (!DIR || DIR.startsWith("--") || !OUT) {
  console.error("usage: verify/run.ts <captureDir> --out <dir> [--scans a,b]");
  process.exit(2);
}
// a flag that is there with nothing after it is a mistake, not the default: an
// empty `--join-from "$kept"` would clear the reports and walk the corpus again.
// Every place the flag stands, not the first: a wrapper's default followed by
// the caller's own `--chunks` with nothing after it is the same mistake. And
// one value only — `argOf` reads the first, so two that differ would run on
// the one the caller did not mean (the same value twice is let through).
for (const flag of ["--out", "--join-from", "--chunks"]) {
  const operands = operandsOf(process.argv.slice(3), flag);
  for (const operand of operands)
    if (!operand || operand.startsWith("--")) {
      console.error(
        `usage: verify: ${flag} takes a value, got ${operand === undefined ? "nothing" : JSON.stringify(operand)}`,
      );
      process.exit(2);
    }
  if (new Set(operands).size > 1) {
    console.error(
      `usage: verify: ${flag} given more than once with different values: ${operands.join(", ")}`,
    );
    process.exit(2);
  }
}
for (const [flag, n] of [
  ["--workers", WORKERS],
  ["--chunks", CHUNKS],
] as const)
  if (!Number.isInteger(n) || n < 1) {
    console.error(`verify: ${flag} takes a whole number, 1 or more`);
    process.exit(2);
  }

const contextFiles = () => {
  const all = listContextFiles(DIR);
  return FILES ? all.slice(0, Number(FILES)) : all;
};

/** where the reports go until the run has checked out */
let reportDir: string = OUT;

const optsOf = (s: ISpec): IScanOpts => ({
  dir: DIR,
  examples: s.examples,
  ...(s.json ? { json: join(reportDir, `${s.stem}.json`) } : {}),
  ...(ONLY_CHECKS?.length ? { only: ONLY_CHECKS } : {}),
});

async function loadScans(): Promise<Array<{ spec: ISpec; scan: IScan }>> {
  await ensureAnalysisData();
  const out: Array<{ spec: ISpec; scan: IScan }> = [];
  for (const spec of specs) {
    const path = join(
      import.meta.dirname,
      "..",
      `${spec.file ?? spec.name}.ts`,
    );
    const scan = ((await import(path)) as { scan: IScan }).scan;
    scan.configure(optsOf(spec));
    out.push({ spec, scan });
  }
  return out;
}

/** the runner's pid, handed to each worker it starts: read from the
 * environment, not from `process.ppid` at some later point, so a runner that
 * died while the worker was still loading is noticed too */
const RUNNER_PID_ENV = "GLADLOG_VERIFY_RUNNER_PID";

async function worker(k: number, n: number, statePath: string): Promise<void> {
  /** a worker whose runner is gone stops before it writes again: a runner
   * killed alone (not its group) must not leave a worker that finishes into
   * the next run's walk of the same chunk (codex 85-tk-L5-T518-1 #2) */
  const parent = Number(process.env[RUNNER_PID_ENV] ?? process.ppid);
  const orphaned = (): void => {
    if (process.ppid === parent) return;
    // written before the exit: a pipe is written asynchronously on macOS
    writeSync(2, `verify: worker ${k}/${n}: its runner is gone, stopping\n`);
    process.exit(1);
  };
  const scans = await loadScans();
  orphaned();
  // the parent's cut, never this process's own: see `writeSplit`
  const run = readSplitRun(dirname(statePath), k, n);
  const unmapped: string[] = [];
  const tracker = COVERAGE ? new CoverageTracker() : undefined;
  const named = scans.map((x) => ({ name: x.spec.name, scan: x.scan }));
  const empty = scans.map((x) => serialize(x.scan.state()));
  let parts = 0;
  /** what the scans hold goes to disk and they start over: serializing copies
   * the strings, and a kept fragment of a raw line otherwise keeps its whole
   * archive's text alive (15 % free memory on the wide capture without this) */
  const flush = (): void => {
    orphaned();
    for (const { spec, scan } of scans)
      writeFileSync(
        `${statePath}.${spec.name}.${parts}`,
        serialize(scan.state()),
      );
    parts++;
    scans.forEach((x, i) => x.scan.load(deserialize(empty[i]!)));
    tracker?.restart();
  };
  let visited = 0;
  let archive = "";
  forEachContext(
    DIR!,
    run,
    (ctx) => {
      if (ctx.archive !== archive) {
        orphaned();
        tracker?.step(archive, named);
        if (archive && process.memoryUsage().heapUsed > FLUSH_MB * 1e6) flush();
        archive = ctx.archive;
      }
      visited++;
      for (const { spec, scan } of scans) timed(spec.name, () => scan.run(ctx));
    },
    unmapped,
    {
      archiveDir: ARCHIVE_DIR,
      freeze: FREEZE,
      textOnly: scans.every((x) => x.scan.textOnly),
    },
  );
  tracker?.step(archive, named);
  flush();
  orphaned();
  // last, and whole or not at all: a resume keeps a chunk by it, for the run
  // of the split it was walked over (T518)
  writeChunkState(
    statePath,
    serialize({
      unmapped,
      contexts: visited,
      parts,
      timing,
      coverage: tracker?.rows ?? [],
      slice: sliceKey(run),
    }),
  );
}

/** % of memory free as macOS counts it, undefined elsewhere */
function freeMemoryPct(): number | undefined {
  const out = spawnSync("memory_pressure", { encoding: "utf8" }).stdout ?? "";
  const m = /free percentage: (\d+)%/.exec(out);
  return m ? Number(m[1]) : undefined;
}

/** stop the whole run below `FREE_STOP_PCT` free: three machine freezes came
 * from corpus jobs, and a rerun with fewer workers costs minutes */
function watchMemory(
  children: ChildProcess[],
  onLow: () => void,
): () => number {
  let lowest = 100;
  const timer = setInterval(() => {
    const free = freeMemoryPct();
    if (free === undefined) return;
    lowest = Math.min(lowest, free);
    if (free >= FREE_STOP_PCT) return;
    console.error(`low memory: ${free}% free, stopping the workers`);
    onLow();
    for (const c of children) c.kill();
  }, 10_000);
  return () => {
    clearInterval(timer);
    return lowest;
  };
}

class WorkerDeath extends Error {
  constructor(
    k: number,
    code: number | null,
    readonly signal: NodeJS.Signals | null,
  ) {
    super(`worker ${k}: exit ${code ?? signal}`);
  }
}

function runWorker(
  k: number,
  n: number,
  statePath: string,
  children: ChildProcess[],
): Promise<void> {
  return new Promise((done, fail) => {
    const args = [
      ...process.execArgv,
      import.meta.filename,
      DIR!,
      ...workerArgv(process.argv.slice(3), OUT!, `${k}/${n}`, statePath),
    ];
    const p = spawn(process.execPath, args, {
      stdio: ["ignore", "inherit", "inherit"],
      // V8 grows lazily up to its limit: a worker holds one archive and a
      // share of the findings, and dies loudly rather than swap the machine
      env: {
        ...process.env,
        NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB}`,
        [RUNNER_PID_ENV]: String(process.pid),
      },
    });
    children.push(p);
    p.on("exit", (code, signal) => {
      if (code === 0) done();
      else fail(new WorkerDeath(k, code, signal));
    });
  });
}

/** each scan's own last report lines (`reportPrinter`), for a refused run */
const reportTails = new Map<string, string[]>();

function writeReport(spec: ISpec, scan: IScan, unmapped: string[]): void {
  const fd = openSync(join(reportDir, `${spec.stem}.txt`), "w");
  const log = console.log;
  const printer = reportPrinter((text) => writeSync(fd, `${text}\n`));
  console.log = (...a: unknown[]) => {
    printer.print(a.join(" ").replaceAll(reportDir, OUT!));
  };
  try {
    scan.report({ unmapped });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scans' common accumulator shape, as verify/coverage.ts reads it
    const filed = (scan.state() as any).violations as
      Array<{ check: string; kind: string }> | undefined;
    for (const v of filed ?? [])
      reportedKinds.add(`${spec.name}:${v.check}|${v.kind}`);
    // the run's summary, not the scan's: kept out of its tail
    printer.endOwn();
    if (unmapped.length > 0) {
      console.log(`UNMAPPED contexts: ${unmapped.length}`);
      for (const g of summarizeUnmapped(unmapped)) console.log(`    ${g}`);
    }
  } finally {
    reportTails.set(spec.name, printer.tail());
    console.log = log;
    closeSync(fd);
  }
}

/** every `<scan>:<check>|<kind>` the merged reports hold, read as each
 * report is written (its `report()` has filed its own by then) */
const reportedKinds = new Set<string>();

/** a check — or a kind of it — a report states that no archive's row
 * carries (`coverageGapsOf`) */
function coverageGaps(rows: ICoverageRow[], failed: Set<string>): string[] {
  const reported: IReported[] = [];
  for (const spec of specs.filter((s) => !failed.has(s.name)))
    for (const [check, n] of countsOf(join(reportDir, `${spec.stem}.txt`)))
      reported.push({ id: `${spec.name}:${check}`, ...n });
  // a failed scan's report may have filed kinds before it failed: none of
  // its kinds is a gap (T452 codex #7)
  return coverageGapsOf(rows, reported, kindsOfScans(reportedKinds, failed));
}

/** the last step: everything in `reportDir` has passed. All of it or none. */
function publish(): void {
  const done: string[] = [];
  try {
    for (const f of readdirSync(reportDir)) {
      // the stage's own marker is not a report
      if (f === STAGE_MARKER) continue;
      renameSync(join(reportDir, f), join(OUT!, f));
      done.push(f);
    }
  } catch (e) {
    for (const f of done) rmSync(join(OUT!, f), { force: true });
    throw e;
  }
}

async function main(): Promise<void> {
  if (WORKER) {
    const [k, n] = WORKER.split("/").map(Number);
    await worker(k!, n!, STATE!);
    return;
  }
  const t0 = Date.now();
  let lowestFree = 100;
  // a failed run must not leave the last good one looking like its result,
  // whatever it fails on
  mkdirSync(OUT!, { recursive: true });
  for (const name of [
    ...specs.flatMap((s) => [`${s.stem}.txt`, `${s.stem}.json`]),
    ...specs.flatMap((s) => [`${s.stem}.FAILED.txt`, `${s.stem}.FAILED.json`]),
    "timing.txt",
    "coverage.json",
    "coverage-gaps.json",
    FAILED_FILE,
    UNMAPPED_FILE,
  ])
    rmSync(join(OUT!, name), { force: true });
  const selected = contextFiles();
  if (CHUNKS_GIVEN === undefined && !JOIN_FROM)
    CHUNKS = Math.max(
      1,
      Math.min(
        CHUNKS,
        new Set(selected.map((f) => `${f.shard}/${f.fileNo}`)).size,
      ),
    );
  const expected = selected.length;
  if (expected === 0) {
    console.error(`verify: no contexts under ${DIR}`);
    process.exit(1);
  }
  // cut once, here, before the walk's manifest records the chunk count: no
  // worker and no retry reads an archive's size again. The weighted cut can
  // put two archives in one chunk and leave another empty; a default count
  // drops the empty ones, so no worker loads the scans for nothing (codex
  // 80-PIPE-268-M9-2 #1). A count the caller gave is kept as given.
  let split: IContextFile[][] | undefined;
  if (!JOIN_FROM) {
    split = splitContexts(DIR!, selected, CHUNKS, ARCHIVE_DIR);
    if (CHUNKS_GIVEN === undefined) {
      split = split.filter((c) => c.length > 0);
      CHUNKS = split.length;
    }
  }
  /** the capture's own hash, when it has one: the same path can hold another
   * capture by the time a kept walk is joined */
  let captureHash: string | null = null;
  try {
    captureHash = readFileSync(join(DIR!, "capture.sha256"), "utf8").trim();
  } catch {
    // a capture that did not pass, or a hand-made one
  }
  // which contexts, in walk order, and the archive each names on its first
  // line: `--files N` of the same capture laid out in other shards is another
  // selection under the same capture hash
  const order = createHash("sha256");
  const head = Buffer.alloc(4096);
  for (const f of selected) {
    const fd = openSync(join(DIR!, f.shard, "context", f.name), "r");
    const n = readSync(fd, head, 0, head.length, 0);
    closeSync(fd);
    const line = head.subarray(0, n).toString("utf8").split("\n", 1)[0];
    order.update(`${f.shard}/${f.name}\t${line}\n`);
  }
  const walk = JSON.stringify({
    capture: resolve(DIR!),
    captureHash,
    // the directory a relative archive path is read against: the working
    // directory when the flag is absent
    archiveDir: resolve(ARCHIVE_DIR),
    contexts: expected,
    selection: order.digest("hex"),
    files: FILES ?? null,
    chunks: CHUNKS,
    scans: specs.map((s) => s.name),
    only: ONLY_CHECKS ?? null,
    freeze: FREEZE,
    coverage: COVERAGE,
  });
  if (JOIN_FROM) {
    // states of another capture, split or scan list would join into a report
    // that looks like this run's
    let kept: string | undefined;
    try {
      kept = readFileSync(join(JOIN_FROM, WALK_FILE), "utf8");
    } catch {
      // no finished walk there
    }
    if (kept !== walk) {
      console.error(
        `verify: ${JOIN_FROM} does not hold a finished walk of this run\n  kept: ${kept ?? "nothing"}\n  this: ${walk}`,
      );
      process.exit(1);
    }
  }
  /** the code this walk runs; a walk of other code is never resumed */
  const code = JOIN_FROM ? null : codeIdentity(import.meta.dirname);
  /** what a rerun has to match to keep this walk's chunks (T518): for a
   * capture with no hash of its own, the contexts' whole text as well (an
   * edited context keeps its name and first line) */
  let resumeKey: IResumeKey | null = null;
  if (code !== null) {
    let inputs = "capture.sha256";
    if (captureHash === null) {
      const h = createHash("sha256");
      for (const f of selected)
        h.update(readFileSync(join(DIR!, f.shard, "context", f.name)));
      inputs = h.digest("hex");
    }
    resumeKey = { walk, code, inputs };
  }
  /** chunks a walk this one repeats finished before it stopped (T518) */
  let resumed: number[] = [];
  /** the walk's directory: the kept walk to join, or this run's own beside
   * `--out`, where a rerun finds the chunks it finished */
  const tmp = JOIN_FROM ? resolve(JOIN_FROM) : resumableWalkDir(OUT!);
  if (!JOIN_FROM) {
    let there: ReturnType<typeof lstatSync> | undefined;
    try {
      there = lstatSync(tmp);
    } catch {
      // nothing there yet
    }
    // a link or a file under the walk's name is not this runner's: nothing
    // in it is cleared through it (codex 85-tk-L5-T518-1 #6)
    if (there && !there.isDirectory()) {
      console.error(
        `verify: ${tmp} is not a directory this runner made, left as it is; move it away to run`,
      );
      process.exit(1);
    }
    const kept = there
      ? resumableSplit(tmp, resumeKey, CHUNKS, selected)
      : undefined;
    if (kept) {
      // the recorded cut, never a new one: the finished chunks were cut by it
      split = kept;
      resumed = resumableChunks(
        tmp,
        kept,
        specs.map((s) => s.name),
      );
    } else if (there) {
      // another walk's (other capture, scans, split or code): its chunks
      // cannot join this one. Cleared only when it holds nothing but walk
      // files, and only the names that were checked.
      const names = readdirSync(tmp);
      const foreign = names.filter((n) => !isAnyWalkFile(n));
      if (foreign.length > 0) {
        console.error(
          `verify: ${tmp} holds files that are not a walk's (${foreign.slice(0, 3).join(", ")}), left as it is; move it away to run`,
        );
        process.exit(1);
      }
      for (const n of names) rmSync(join(tmp, n), { force: true });
    }
    mkdirSync(tmp, { recursive: true });
  }
  // a kept walk and the reports joined from it stay apart (the directories
  // themselves, whatever the two paths spell). The verdict takes the walk's
  // own files out of the kept directory and nothing else (`removeWalk`).
  if (JOIN_FROM && isInsideDir(realpathSync(tmp), realpathSync(OUT!))) {
    console.error(`verify: --out is inside --join-from ${tmp}`);
    process.exit(2);
  }
  /** this process's staging directory, made for the join inside the directory
   * `--out` resolves to (one file system even through a symlink or a mount
   * point, so publishing is a rename) and so never inside a kept walk; gone
   * when the process ends, however it ends */
  let stage: string | undefined;
  /** the walk is on disk, whole: from here only a verdict removes it */
  let walked = Boolean(JOIN_FROM);
  /** the run reached its verdict, published or refused */
  let judged = false;
  /** a walk costs hours on the wide corpus and a join minutes: what a throw
   * in the join (or a signal during it) leaves is the walk, for
   * `--join-from`. Everything else leaves nothing of the walk: its own files
   * go, and the directory with them when nothing else is in it — never
   * recursively, a directory the caller named can be the capture itself.
   * The walk's own files are those of this run's chunks and scans: a joined
   * walk's `walk.json` is this run's, character for character (refused
   * above otherwise), so both are what the kept walk recorded. */
  /** the signal handler and the `finally` below both get here on a stop:
   * once is the whole of it */
  let dropped = false;
  const dropTmp = (): void => {
    if (dropped) return;
    dropped = true;
    if (stage) rmSync(stage, { recursive: true, force: true });
    if (walked && !judged)
      console.error(
        `verify: the walk finished and the join did not; kept its states, join them with --join-from ${tmp} (or rerun: the same run walks nothing again)`,
      );
    else if (
      !walked &&
      !JOIN_FROM &&
      resumeKey !== null &&
      existsSync(tmp) &&
      finishedChunks(tmp, CHUNKS).length > 0 &&
      // a chunk walked after the code changed carries the old identity: a
      // walk whose code moved under it is not kept (codex 85-tk-L5-T518-1 #5)
      codeIdentity(import.meta.dirname) === code
    )
      console.error(
        `verify: the walk did not finish; kept the ${finishedChunks(tmp, CHUNKS).length} of ${CHUNKS} chunks it finished in ${tmp}: a rerun with the same arguments and code walks only the others`,
      );
    else if (
      !removeWalk(
        tmp,
        CHUNKS,
        specs.map((s) => s.name),
        walk,
      ) &&
      !JOIN_FROM
    )
      console.error(`verify: ${tmp} holds files that are not the walk's, kept`);
  };
  const children: ChildProcess[] = [];
  let stopped: Promise<void> | undefined;
  /** a signal or the memory watch ended the walk: no lane takes another
   * chunk, and a walk that ends this way did not finish */
  let stopping = false;
  /** every worker gone, by SIGKILL after 5 s: the one shutdown, whichever of
   * a dead worker or a signal started it */
  const stopWorkers = (): Promise<void> =>
    (stopped ??= (async () => {
      stopping = true;
      const live = children.filter(
        (c) => c.exitCode === null && c.signalCode === null,
      );
      if (live.length === 0) return;
      const gone = Promise.all(
        live.map((c) => new Promise((done) => c.once("exit", done))),
      );
      for (const c of live) c.kill();
      const force = setTimeout(() => {
        for (const c of live) c.kill("SIGKILL");
      }, 5000);
      await gone;
      clearTimeout(force);
    })());
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => {
      void stopWorkers().then(() => {
        dropTmp();
        process.exit(1);
      });
    });
  try {
    const paths = Array.from({ length: CHUNKS }, (_, k) =>
      chunkStatePath(tmp, k),
    );
    // a fresh walk records its cut, then itself: a directory with
    // `resume.json` always has the split it names
    if (split && resumed.length === 0 && !JOIN_FROM) {
      writeSplit(tmp, split);
      if (resumeKey !== null) writeResume(tmp, resumeKey);
    }
    // the one shutdown: it also kills, after 5 s, a worker SIGTERM left
    const stopWatch = watchMemory(children, () => void stopWorkers());
    try {
      const kept = new Set(resumed);
      /** the chunks this run walks: all of them, or those a stopped walk of
       * the same run did not finish */
      const todo = Array.from({ length: CHUNKS }, (_, k) => k).filter(
        (k) => !kept.has(k),
      );
      if (!JOIN_FROM && resumed.length > 0)
        console.error(
          `verify: resuming the walk in ${tmp}: ${resumed.length} of ${CHUNKS} chunks finished before, walking ${todo.length}`,
        );
      let next = 0;
      let dead = false;
      const walkStart = Date.now();
      /** when each lane ran out of chunks, s after the walk began: the gap
       * between the first and the last is the tail the walk waited on */
      const laneEnds: number[] = [];
      /** one of `WORKERS` lanes: the next chunk not yet taken, until none is
       * left or a chunk died */
      const lane = async (): Promise<void> => {
        while (next < todo.length && !dead && !stopping) {
          const k = todo[next++]!;
          for (let attempt = 1; ; attempt++)
            try {
              // what an unfinished walk of this chunk, or the attempt SIGILL
              // ended, left goes first: no state of one attempt beside the
              // parts of another (codex 85-tk-L5-T518-1 #1)
              clearChunk(tmp, k);
              const c0 = Date.now();
              await runWorker(k, CHUNKS, paths[k]!, children);
              console.error(
                `verify: chunk ${k + 1}/${CHUNKS} done in ${((Date.now() - c0) / 1000).toFixed(0)} s`,
              );
              break;
            } catch (e) {
              // node on the WSL host dies of SIGILL at a fixed V8 address now
              // and then (2026-11-18, -20, -22). The chunk starts over and
              // writes every state file again; any other death ends the run.
              if (
                dead ||
                stopping ||
                attempt >= SIGILL_ATTEMPTS ||
                !(e instanceof WorkerDeath && e.signal === "SIGILL")
              ) {
                dead = true;
                throw e;
              }
              console.error(`chunk ${k}/${CHUNKS}: SIGILL, walking it again`);
            }
        }
        laneEnds.push(Math.round((Date.now() - walkStart) / 1000));
      };
      if (!JOIN_FROM) {
        const lanes = Math.min(WORKERS, todo.length);
        await Promise.all(Array.from({ length: lanes }, lane));
        console.error(
          `verify: ${CHUNKS} chunks on ${lanes} workers; workers finished at ${laneEnds.join(", ")} s (tail ${lanes > 0 ? laneEnds.at(-1)! - laneEnds[0]! : 0} s)`,
        );
        // a worker that exited 0 as the stop began fails no lane
        if (stopping) throw new Error("verify: the walk was stopped");
        writeFileSync(join(tmp, WALK_FILE), walk);
        walked = true;
      }
    } finally {
      lowestFree = stopWatch();
      // one dead worker ends the run: the others must not go on unattended
      await stopWorkers();
    }
    const walkEnd = Date.now();
    // the walk about to be read is never a dead stage, wherever it was kept
    stage = makeStageDir(OUT!, tmp);
    reportDir = stage;
    const scans = await loadScans();
    const unmapped: string[] = [];
    const totals = new Map<string, number>();
    const coverage: ICoverageRow[] = [];
    const partsOf = new Map<string, number>();
    let contexts = 0;
    for (const p of paths) {
      const part = deserialize(readFileSync(p)) as {
        unmapped: string[];
        contexts: number;
        parts: number;
        timing: Map<string, number>;
        coverage: ICoverageRow[];
      };
      partsOf.set(p, part.parts);
      // a walk kept by an older runner wrote its rows unsorted (codex
      // 80-PIPE-268-M9-2 #2): sort here too, so a join reports the bytes a
      // fresh walk would
      for (const row of part.coverage)
        coverage.push({
          ...row,
          hit: [...row.hit].sort(),
          fail: [...row.fail].sort(),
        });
      for (const [k, ms] of part.timing)
        totals.set(k, (totals.get(k) ?? 0) + ms);
      unmapped.push(...part.unmapped);
      contexts += part.contexts;
    }
    /** a scan whose report threw or set the exit code (a module that did
     * not load, a scan over 0 contexts): its report is published under
     * `<stem>.FAILED.txt` and named in FAILED.txt, the others as usual
     * (pipeline T452, retro #1: one scan's exit code published nothing) */
    const failed = new Map<string, string>();
    /** scans whose walk states could not be read (T452 codex #1): the walk
     * is kept for `--join-from`, as when the join itself throws */
    const unreadStates = new Set<string>();
    for (const { spec, scan } of scans) {
      const why = runIsolatedReport(() => mergeAndReport(spec, scan));
      if (!why) continue;
      failed.set(spec.name, why);
      for (const ext of ["txt", "json"]) {
        const from = join(reportDir, `${spec.stem}.${ext}`);
        if (existsSync(from))
          renameSync(from, join(reportDir, `${spec.stem}.FAILED.${ext}`));
      }
    }
    function mergeAndReport(spec: ISpec, scan: IScan): void {
      const rules = (scan.merge ?? {}) as Record<string, MergeRule>;
      const empty = serialize(scan.state());
      let merged: Record<string, unknown> | undefined;
      for (const p of paths)
        for (let i = 0; i < partsOf.get(p)!; i++) {
          const file = `${p}.${spec.name}.${i}`;
          let part: Record<string, unknown>;
          try {
            part = deserialize(readFileSync(file)) as Record<string, unknown>;
          } catch (e) {
            unreadStates.add(spec.name);
            throw e;
          }
          merged = merged ? mergeState(merged, part, rules) : part;
        }
      scan.load(merged);
      try {
        writeReport(spec, scan, unmapped);
      } finally {
        scan.load(deserialize(empty));
      }
    }
    writeFileSync(
      join(reportDir, "timing.txt"),
      [...totals]
        .sort((a, b) => b[1] - a[1])
        .map(([k, ms]) => `${(ms / 1000).toFixed(1).padStart(9)} s  ${k}`)
        .join("\n") + "\n",
    );
    if (COVERAGE) {
      writeFileSync(join(reportDir, "coverage.json"), JSON.stringify(coverage));
      writeFileSync(
        join(reportDir, "coverage-gaps.json"),
        JSON.stringify(coverageGaps(coverage, new Set(failed.keys()))),
      );
    }
    console.log(
      `verify: ${contexts}/${expected} contexts, ${specs.length} scans, walk ${((walkEnd - t0) / 60000).toFixed(1)} min, total ${((Date.now() - t0) / 60000).toFixed(1)} min, unmapped ${unmapped.length}, lowest free memory ${lowestFree}%`,
    );
    if (unmapped.length > 0) {
      // every one, beside the reports: a run that fails on them publishes
      // nothing else, and the reason is what has to be read (T452)
      writeFileSync(join(OUT!, UNMAPPED_FILE), `${unmapped.join("\n")}\n`);
      console.error(
        `verify: ${unmapped.length} unmapped contexts, by archive and reason (all in ${join(OUT!, UNMAPPED_FILE)}):`,
      );
      for (const g of summarizeUnmapped(unmapped)) console.error(`    ${g}`);
    }
    // a context short or unmapped is a hole in every scan: nothing is
    // published. A scan's own failure is its own: the others are published
    // and it is named (FAILED.txt), and the run still exits 1.
    if (contexts !== expected || unmapped.length > 0 || process.exitCode) {
      // the stage goes with this branch: every reason is said here (tk-L1
      // retro, T422: "no report published" said none of them)
      const why = [
        contexts !== expected ? `${contexts} of ${expected} contexts read` : "",
        unmapped.length > 0 ? `${unmapped.length} unmapped contexts` : "",
        ...[...failed].map(([n, w]) => `scan ${n} failed: ${w}`),
      ].filter((w) => w !== "");
      console.error(
        `verify: run failed, no report published: ${why.join("; ") || "exit code set before the reports"}`,
      );
      // the failed reports go with the stage: their reasons are the last
      // lines they wrote (T422; codex 85-tk-L2-T451-rb #2, -rb2 #2)
      for (const l of failedReportTails(reportTails, failed.keys()))
        console.error(l);
      process.exitCode = 1;
    } else {
      if (failed.size > 0) {
        writeFileSync(
          join(reportDir, FAILED_FILE),
          [...failed].map(([n, why]) => `${n}: ${why}`).join("\n") + "\n",
        );
        for (const [n, why] of failed)
          console.error(`verify: scan ${n} failed: ${why}`);
        console.error(
          `verify: ${failed.size} of ${scans.length} scans failed (${FAILED_FILE}); the other reports are published`,
        );
        process.exitCode = 1;
      }
      publish();
    }
    // a state that could not be read is the join's failure, not the
    // walk's: keep the walk so the join can be retried
    judged = unreadStates.size === 0;
  } finally {
    dropTmp();
  }
}

await main();
