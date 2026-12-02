/**
 * Eval's door to the one log-file reader (`@gladlog/parser/src/logFile`,
 * GH #228 / pipeline T451): a log's lines, never the whole file as one
 * string. Plus the raw-streams file pass over those lines, for the readers
 * that handed the whole text to `roundRawStreams` / `candidatesAsTheAppRuns`,
 * and the raw-log scans' input and refusal helpers (pipeline T422): which
 * files an argument names, a log's bytes or the scan's exit 2, and a run that
 * parsed nothing refused.
 */
import {
  type RawStreamsAbsolute,
  rawStreamsAbsoluteCollector,
} from "@gladlog/analysis/src/utils/rawStreams";
import {
  forEachLogLine,
  isGzip,
  isUsableLogLine,
  noUsableLogLines,
  readLogBytes,
} from "@gladlog/parser/src/logFile";
import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "fs";
import { join } from "path";

export {
  assertUsableLogLines,
  decodeLogBytes,
  forEachLogFileLine,
  forEachLogLine,
  isGzip,
  isUsableLogLine,
  type LogLineOptions,
  noUsableLogLines,
  readLogBytes,
  readLogFile,
  readLogLines,
  readLogLinesOrReport,
  sha256OfLogLines,
  unreadableLog,
  unreadableLogCount,
  withoutCr,
  writeLogLines,
} from "@gladlog/parser/src/logFile";
export {
  type ManifestOptions,
  parseManifest,
  readManifest,
} from "@gladlog/parser/src/logManifest";

const passes = new WeakMap<readonly string[], RawStreamsAbsolute>();

/** The raw-streams file pass of a log's lines (`readLogLines`) — exactly
 * `parseRawStreamsAbsolute(text)` of the text they were split from, made
 * once per lines array: what `roundRawStreams` / `candidatesAsTheAppRuns`
 * take in place of the text. */
export function rawStreamsOfLines(
  lines: readonly string[],
): RawStreamsAbsolute {
  let abs = passes.get(lines);
  if (!abs) {
    const c = rawStreamsAbsoluteCollector();
    for (const l of lines) c.push(l);
    abs = c.result();
    passes.set(lines, abs);
  }
  return abs;
}

/** The first line of a file, read from its first 4 KiB (a manifest's lines
 * are paths, far shorter). */
function firstLine(path: string): string {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(4096);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (isGzip(buf.subarray(0, n))) return "";
    return (buf.subarray(0, n).toString("utf8").split("\n")[0] ?? "").trim();
  } finally {
    closeSync(fd);
  }
}

/**
 * The combat logs one `<raw.txt | archive.txt.gz | manifest | dir>` argument
 * of a raw-log scan names. A directory is walked for `raw.txt` (the match
 * library's layout) and `*.gz` (the archive corpus's); a manifest (a text file
 * whose first line is the path of an existing file) gives one path per line;
 * any other file is a log, plain or gzipped (`readLogBytes`).
 *
 * The tk-L3 retro (round 2026-11-24): auraSplitScan read a gzipped input as
 * text, parsed no rounds and printed "SPLIT 0", which reads as a pass. The
 * scans read their files through here and `readLogBytes`, and refuse a run
 * that parsed nothing (`scanReadProblem`).
 */
export function rawLogFiles(arg: string): string[] {
  if (statSync(arg).isDirectory()) {
    const out: string[] = [];
    for (const entry of readdirSync(arg).sort()) {
      const p = join(arg, entry);
      if (statSync(p).isDirectory()) out.push(...rawLogFiles(p));
      else if (entry === "raw.txt" || entry.endsWith(".gz")) out.push(p);
    }
    return out;
  }
  // a pipe or a device (`/dev/stdin`) is a log: it cannot be read twice
  // (codex 85-gladlog-99-T422-1 #3)
  if (!statSync(arg).isFile()) return [arg];
  // a library log or an archive is a log, whatever its first line names
  // (codex 85-gladlog-99-T422-1b #2)
  if (/(?:^|[\\/])raw\.txt$/.test(arg) || arg.endsWith(".gz")) return [arg];
  const head = firstLine(arg);
  if (head !== "" && isFile(head))
    return readFileSync(arg, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "");
  return [arg];
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** A short name for a log in a scan's per-file line: the match id of a
 * library `<id>/raw.txt`, the file name of an archive. */
export function logTag(file: string): string {
  const parts = file.split(/[\\/]/);
  const base = parts.at(-1) ?? file;
  return base === "raw.txt" ? (parts.at(-2) ?? base) : base;
}

/** Calls `onLine` for each line of a log held as text or as bytes: a scan's
 * parser takes either, and bytes never become one string (a wide archive
 * decompresses past V8's string limit, codex 85-gladlog-99-T422-1 #1). */
export function forEachLogLineOf(
  log: string | Buffer,
  onLine: (line: string) => void,
): void {
  if (typeof log === "string") for (const l of log.split("\n")) onLine(l);
  else forEachLogLine(log, onLine);
}

/** Why a log's bytes hold no usable combat-log line (`noUsableLogLines`'s
 * message: empty, not a log, a gzip read as text), or undefined at the first
 * usable line — a real log stops on its first line. */
export function unusableLogProblem(
  file: string,
  log: Buffer,
): string | undefined {
  const found = new Error("usable line");
  let lines = 0;
  try {
    forEachLogLine(log, (l) => {
      lines++;
      if (isUsableLogLine(l)) throw found;
    });
  } catch (e) {
    if (e === found) return undefined;
    throw e;
  }
  return noUsableLogLines(file, lines).message;
}

/** The log's bytes for a raw-log scan, or the scan's exit 2 naming the file
 * when it cannot be read (a corrupt gzip is not a finding, codex
 * 85-gladlog-99-T422-1 #4) or holds no usable line: one such file among good
 * ones must not pass on the others' rounds, as `readLogLines` refused it
 * before the T422 scans took this path (T452; codex 85-tk-L2-T451-rb #1). */
export function readLogForScan(scan: string, file: string): Buffer {
  let log: Buffer;
  try {
    log = readLogBytes(file);
  } catch (e) {
    console.error(`${scan}: cannot read ${file}: ${(e as Error).message}`);
    process.exit(2);
  }
  const why = unusableLogProblem(file, log);
  if (why !== undefined) {
    console.error(`${scan}: cannot read ${file}: ${why}`);
    process.exit(2);
  }
  return log;
}

/** Why a raw-log scan's totals are not a measurement, or undefined when they
 * are: no input files, or files that parsed to no rounds (a scan over nothing
 * printed a clean zero, tk-L3 retro). The scans print it and exit 2. */
export function scanReadProblem(
  files: number,
  rounds: number,
): string | undefined {
  if (files === 0)
    return "no input files (want raw.txt, a .gz archive, a manifest or a directory of them)";
  if (rounds === 0)
    return `${files} file(s) read and 0 rounds parsed: not a measurement (are the inputs combat logs?)`;
  return undefined;
}
