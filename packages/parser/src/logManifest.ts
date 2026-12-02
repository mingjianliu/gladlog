/**
 * The one reader of a manifest — a text file listing one combat-log path per
 * line — for every script and tool in the repo (pipeline T452, retro #1).
 *
 * Every reader used to spell it `readFileSync(m, "utf8").split("\n")
 * .map((s) => s.trim()).filter(Boolean)`, and that chain turns anything into
 * a list: a gzipped manifest into a few lines of binary "paths", a log handed
 * over as a manifest into a list of log lines, an empty file into no files at
 * all — and a scan over no files prints its counts as 0, which reads as a
 * pass (auraSplitScan printed "SPLIT 0"). This reader refuses each of those
 * with the manifest's path in the message; the entries it does return are
 * exactly that chain's.
 *
 * Node-only: NOT exported from the package index (see `logFile.ts`).
 */
import { readFileSync } from "node:fs";

import { isUsableLogLine } from "./logFile";

function refuse(code: string, message: string): Error {
  const e = new Error(message) as Error & { code: string };
  e.code = code;
  return e;
}

export interface ManifestOptions {
  /** an empty manifest is a list of no logs, not an error: only for a
   * caller whose own input was already checked (`verify/capture.ts` hands
   * an idle shard an empty one; `coverSet.ts --extra` may keep nothing) */
  allowEmpty?: boolean;
}

/**
 * The manifest's entries: its lines trimmed, blank ones dropped — the old
 * `.split("\n").map((s) => s.trim()).filter(Boolean)`. Throws (code, path
 * named) on
 * - `ERR_GZIP_MANIFEST`: the file is gzip — a manifest is plain text;
 * - `ERR_LOG_AS_MANIFEST`: the first entry is a combat-log line
 *   (`isUsableLogLine`) — a log was passed where its manifest belongs;
 * - `ERR_EMPTY_MANIFEST`: no entry at all (unless `allowEmpty`);
 * - `ERR_MANIFEST_TOO_LARGE`: past V8's string limit (a log, not a list);
 * and like `readFileSync` on a missing file.
 */
export function readManifest(
  path: string,
  opts: ManifestOptions = {},
): string[] {
  return parseManifest(path, readFileSync(path), opts);
}

/** `readManifest` of bytes already read (named by `path` in its errors):
 * for a caller that also hashes or keeps exactly the bytes it listed. */
export function parseManifest(
  path: string,
  raw: Buffer,
  opts: ManifestOptions = {},
): string[] {
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b)
    throw refuse(
      "ERR_GZIP_MANIFEST",
      `manifest ${path} is gzip: a manifest is a plain-text list of log paths (gunzip it, or pass the uncompressed manifest)`,
    );
  // The first entry is read on its own, before the rest is decoded: a log
  // passed as its manifest can be past V8's string limit (T452 codex #6).
  const first = firstEntry(raw);
  if (first !== undefined && isUsableLogLine(first))
    throw refuse(
      "ERR_LOG_AS_MANIFEST",
      `manifest ${path} is a combat log, not a list of log paths`,
    );
  let text: string;
  try {
    text = raw.toString("utf8");
  } catch (e) {
    throw refuse(
      "ERR_MANIFEST_TOO_LARGE",
      `manifest ${path} (${raw.length} bytes) cannot be read as text: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const entries = text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) {
    if (opts.allowEmpty) return entries;
    throw refuse(
      "ERR_EMPTY_MANIFEST",
      `manifest ${path} lists no log: every count over it would be 0`,
    );
  }
  return entries;
}

/** The first non-blank line of `raw`, trimmed, decoded alone. */
function firstEntry(raw: Buffer): string | undefined {
  let start = 0;
  while (start < raw.length) {
    let end = raw.indexOf(0x0a, start);
    if (end < 0) end = raw.length;
    const line = raw.toString("utf8", start, end).trim();
    if (line) return line;
    start = end + 1;
  }
  return undefined;
}
