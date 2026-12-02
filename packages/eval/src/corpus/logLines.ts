/**
 * Read an archived combat log (plain or `.gz`) and walk its lines without ever
 * decoding the whole file into one string (GH #228).
 *
 * `(gunzipSync(raw) | raw).toString("utf8")` fails past V8's string limit
 * (536,870,888 chars): one 12.1.x log in the 728-file wide manifest
 * decompresses to 569,766,147 bytes and was reported unreadable on every
 * machine. A Buffer has no such limit, so the file is split at "\n" bytes and
 * each line decoded on its own. 0x0A never occurs inside a UTF-8 multi-byte
 * sequence, so the lines are exactly `text.split("\n")` of the whole-file
 * decode — trailing "\r" and the final empty string after a closing newline
 * included (`test/logLines.test.ts`).
 *
 * The product never had this problem: desktop import streams the file
 * (`packages/desktop/src/main/importLogs.ts`).
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "fs";
import { join } from "path";
import { gunzipSync } from "zlib";

/** A gzip stream, whatever the file is called (magic bytes 1f 8b). A combat
 * log is text and never starts with them. */
export function isGzip(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

/** The log's bytes, gunzipped when the path ends in `.gz` or the bytes are a
 * gzip stream. Throws like `readFileSync` / `gunzipSync` on a missing or
 * corrupt file. */
export function readLogBytes(path: string): Buffer {
  const raw = readFileSync(path);
  return path.endsWith(".gz") || isGzip(raw) ? gunzipSync(raw) : raw;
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

/** The log's bytes for a raw-log scan, or the scan's exit 2 naming the file
 * when it cannot be read (a corrupt gzip is not a finding, codex
 * 85-gladlog-99-T422-1 #4). */
export function readLogForScan(scan: string, file: string): Buffer {
  try {
    return readLogBytes(file);
  } catch (e) {
    console.error(`${scan}: cannot read ${file}: ${(e as Error).message}`);
    process.exit(2);
  }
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

/** Calls `onLine` for each line of `buf`, in order, as `buf.toString("utf8")
 * .split("\n")` would produce them. Throws (ERR_STRING_TOO_LONG) on a single
 * line past V8's string limit -- the caller decides what that file is. */
export function forEachLogLine(
  buf: Buffer,
  onLine: (line: string) => void,
): void {
  let start = 0;
  for (;;) {
    // Search and decode views from `start`, never pass `start` as an
    // offset: `buf.indexOf(0x0a, start)` clamps it to 2^31 - 1, so past
    // 2 GiB the walk found the same newline forever (codex review).
    const rest = buf.subarray(start);
    const rel = rest.indexOf(0x0a);
    if (rel === -1) {
      onLine(rest.toString("utf8"));
      return;
    }
    onLine(rest.subarray(0, rel).toString("utf8"));
    start += rel + 1;
  }
}
