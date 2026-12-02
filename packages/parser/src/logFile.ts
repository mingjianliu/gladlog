/**
 * The one reader of a combat log FILE (plain or `.gz`) for every script and
 * tool in the repo: its lines, never the whole file as one string (GH #228,
 * pipeline T451).
 *
 * `(gunzipSync(raw) | raw).toString("utf8")` fails past V8's string limit
 * (`buffer.constants.MAX_STRING_LENGTH`, 536,870,888 chars): one 12.1.x log
 * of the wide manifest decompresses to 569,766,147 bytes, and every reader
 * that decoded it whole threw ERR_STRING_TOO_LONG — and most of them caught
 * that as "no such file" (verify/rounds.ts mapped every context of it to
 * "(archive)"). A Buffer has no such limit, so the file is split at "\n"
 * bytes and each line decoded on its own. 0x0A never occurs inside a UTF-8
 * multi-byte sequence, so the lines are exactly `text.split("\n")` of the
 * whole-file decode — trailing "\r" and the final empty string after a
 * closing newline included; `{ crlf: true }` gives `text.split(/\r?\n/)`.
 *
 * Node-only: NOT exported from the package index (the renderer bundles the
 * parser; eslint.config.js keeps renderer deep imports to pure modules).
 * The product never decoded a log whole: desktop import streams the file
 * (`packages/desktop/src/main/importLogs.ts`).
 */
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { parseLine } from "./l1/parseLine";

export interface LogLineOptions {
  /** `text.split(/\r?\n/)`: drop the "\r" before each "\n" (a last line
   * with no "\n" after it keeps its "\r", as the regex split does) */
  crlf?: boolean;
  /** a stubbed limit for tests: a line of more bytes throws
   * ERR_STRING_TOO_LONG. Unset, each line is decoded and V8 itself throws
   * ERR_STRING_TOO_LONG past its own limit (counted in chars, not bytes:
   * codex 85-tk-L2-T451-1 #8). */
  maxLineBytes?: number;
}

/** gzip's magic bytes (RFC 1952): a gzip stream, whatever the file is
 * called. A combat log is text and never starts with them. */
export const isGzip = (raw: Buffer): boolean =>
  raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b;

/** The file as read and the log's bytes: gunzipped when the path ends in
 * `.gz` or the bytes are gzip (a path with no suffix — `/proc/self/fd/N` —
 * was gunzipped by the scripts that always gunzipped; codex
 * 85-tk-L2-T451-1 #4). A text log never starts with 0x1f. `fileBytes` is
 * the size read, compressed for a `.gz` (a pipe's `stat` size is 0; codex
 * #7). Throws like `readFileSync` / `gunzipSync` on a missing or corrupt
 * file. */
export function readLogFile(path: string): { fileBytes: number; log: Buffer } {
  const raw = readFileSync(path);
  return { fileBytes: raw.length, log: decodeLogBytes(path, raw) };
}

/** `readLogFile`'s second half, for a caller that keeps the bytes read even
 * when they do not gunzip (logCensus' size; codex 85-tk-L2-T451-2 #2). */
export function decodeLogBytes(path: string, raw: Buffer): Buffer {
  return path.endsWith(".gz") || isGzip(raw) ? gunzipSync(raw) : raw;
}

/** The log's bytes (`readLogFile`). */
export function readLogBytes(path: string): Buffer {
  return readLogFile(path).log;
}

function tooLong(bytes: number, max: number): Error {
  const e = new Error(
    `a log line of ${bytes} bytes is past the longest string this reader decodes (${max})`,
  ) as Error & { code: string };
  e.code = "ERR_STRING_TOO_LONG";
  return e;
}

/** Calls `onLine` for each line of `buf`, in order, as `buf.toString("utf8")
 * .split("\n")` (or `.split(/\r?\n/)` with `crlf`) would produce them.
 * Throws ERR_STRING_TOO_LONG on a single line past the limit — the caller
 * decides what that file is (`unreadableLog`). */
export function forEachLogLine(
  buf: Buffer,
  onLine: (line: string) => void,
  opts: LogLineOptions = {},
): void {
  const max = opts.maxLineBytes ?? Infinity;
  let start = 0;
  for (;;) {
    // Search and decode views from `start`, never pass `start` as an
    // offset: `buf.indexOf(0x0a, start)` clamps it to 2^31 - 1, so past
    // 2 GiB the walk found the same newline forever (GH #228 codex review).
    const rest = buf.subarray(start);
    const rel = rest.indexOf(0x0a);
    if (rel === -1) {
      if (rest.length > max) throw tooLong(rest.length, max);
      onLine(rest.toString("utf8"));
      return;
    }
    const end = opts.crlf && rel > 0 && rest[rel - 1] === 0x0d ? rel - 1 : rel;
    if (end > max) throw tooLong(end, max);
    onLine(rest.subarray(0, end).toString("utf8"));
    start += rel + 1;
  }
}

/**
 * A line the parser reads an event from: `parseLine` gives it a timestamp and
 * an event (the parser's own L1 reading, not a second regex). A log file with
 * none of these is not a log — a gzip read as text, a manifest handed over
 * as a log, an empty or truncated file — and every count over it would be 0
 * (pipeline T452, retro #1: auraSplitScan printed "SPLIT 0" on such a file,
 * which reads as a pass).
 */
export function isUsableLogLine(line: string): boolean {
  return parseLine(line) !== null;
}

/** The error `forEachLogFileLine` / `readLogLines` throw for a file with no
 * usable line (`isUsableLogLine`): code `ERR_NO_LOG_LINES`, the path and how
 * many lines it held in the message. Callers report it as any unreadable
 * log (`unreadableLog`), so it names the file and fails the run. */
export function noUsableLogLines(path: string, lines: number): Error {
  const e = new Error(
    `no combat-log line in ${lines} line(s) of ${path} (no timestamped event the parser reads: not a log, a gzip read as text, or an empty file)`,
  ) as Error & { code: string };
  e.code = "ERR_NO_LOG_LINES";
  return e;
}

/** Throws `noUsableLogLines` unless one of `lines` is usable — for a caller
 * that walks the bytes itself (`forEachLogLine`). Checks only until the
 * first usable line, so a real log costs one `parseLine`. */
export function assertUsableLogLines(
  path: string,
  lines: readonly string[],
): void {
  if (!lines.some(isUsableLogLine)) throw noUsableLogLines(path, lines.length);
}

/** `forEachLogLine` over the file at `path` (`readLogBytes`). Throws
 * `noUsableLogLines` after the walk when no line was usable: the lines are
 * already handed to `onLine` by then, so the caller drops what it built from
 * them, as for any unreadable file. */
export function forEachLogFileLine(
  path: string,
  onLine: (line: string) => void,
  opts: LogLineOptions = {},
): void {
  let usable = false;
  let n = 0;
  forEachLogLine(
    readLogBytes(path),
    (l) => {
      n++;
      if (!usable) usable = isUsableLogLine(l);
      onLine(l);
    },
    opts,
  );
  if (!usable) throw noUsableLogLines(path, n);
}

/** Every line of the file at `path`: the old `text.split("\n")` (or
 * `.split(/\r?\n/)` with `crlf`), without the whole-file string. Throws
 * `noUsableLogLines` for a file with no usable line. */
export function readLogLines(
  path: string,
  opts: LogLineOptions = {},
): string[] {
  const out: string[] = [];
  forEachLogFileLine(path, (l) => out.push(l), opts);
  return out;
}

/** The `text.split(/\r?\n/)` lines from the `text.split("\n")` ones: the
 * "\r" before each "\n" dropped, a last line's kept (no "\n" after it). */
export function withoutCr(lines: readonly string[]): string[] {
  const last = lines.length - 1;
  return lines.map((l, i) =>
    i < last && l.endsWith("\r") ? l.slice(0, -1) : l,
  );
}

/** sha256 (hex) of the text the lines were split from (`readLogLines`, no
 * `crlf`) — `createHash("sha256").update(text)` of the whole-file decode,
 * without the whole-file string. */
export function sha256OfLogLines(lines: readonly string[]): string {
  const h = createHash("sha256");
  lines.forEach((l, i) => {
    if (i > 0) h.update("\n");
    h.update(l);
  });
  return h.digest("hex");
}

/** Writes the lines to `path` as `lines.join("\n")` would, in bounded
 * batches — the joined text of a large log is past V8's string limit (codex
 * 85-tk-L2-T451-2 #1: abPairSelect's copy of the 569,766,147-byte log).
 * `writeFileSync` on the descriptor writes each batch whole or throws (a
 * bare `writeSync` can write part of it; codex -3 #1). */
export function writeLogLines(path: string, lines: readonly string[]): void {
  const fd = openSync(path, "w");
  try {
    let batch: string[] = [];
    let chars = 0;
    lines.forEach((l, i) => {
      batch.push(i > 0 ? `\n${l}` : l);
      chars += l.length + 1;
      if (chars >= 1 << 24) {
        writeFileSync(fd, batch.join(""));
        batch = [];
        chars = 0;
      }
    });
    if (batch.length) writeFileSync(fd, batch.join(""));
  } finally {
    closeSync(fd);
  }
}

/** `readLogLines`, or no lines when the file cannot be read — reported
 * (`unreadableLog`), never silent: for a reader whose catch skips the file. */
export function readLogLinesOrReport(
  path: string,
  opts: LogLineOptions = {},
): string[] {
  try {
    return readLogLines(path, opts);
  } catch (e) {
    unreadableLog(path, e);
    return [];
  }
}

let unreadable = 0;

/**
 * A log that could not be read is never an empty log. Every reader whose
 * catch used to skip the file in silence (or hand back no results) calls
 * this: it names the file and the error on stderr and, when the process
 * ends, says how many logs every count printed leaves out and exits non-zero
 * (an exit code already set is kept). Pipeline T451.
 */
export function unreadableLog(
  path: string,
  err: unknown,
  opts: {
    /** the caller states the file in its own result and exit status (the
     * verify walk's unmapped contexts, which its parent aggregates and fails
     * on): named here, not counted into this process's exit code (codex
     * 85-tk-L2-T451-1 #6: a worker exiting 1 read as a dead worker) */
    statedByCaller?: boolean;
  } = {},
): void {
  const code = (err as { code?: unknown } | null)?.code;
  const why =
    err instanceof Error
      ? typeof code === "string" && !err.message.startsWith(code)
        ? `${code}: ${err.message}`
        : err.message
      : String(err);
  console.error(`[unreadable log] ${path}: ${why}`);
  if (opts.statedByCaller) return;
  unreadable++;
  if (unreadable === 1)
    process.once("exit", (code) => {
      console.error(
        `[unreadable log] ${unreadable} log(s) could not be read; every count above leaves them out`,
      );
      if (code === 0) process.exitCode = 1;
    });
}

/** How many logs `unreadableLog` was told about in this process. */
export function unreadableLogCount(): number {
  return unreadable;
}
