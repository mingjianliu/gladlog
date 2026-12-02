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

/**
 * The manifest's entries: its lines trimmed, blank ones dropped — the old
 * `.split("\n").map((s) => s.trim()).filter(Boolean)`. Throws (code, path
 * named) on
 * - `ERR_GZIP_MANIFEST`: the file is gzip — a manifest is plain text;
 * - `ERR_LOG_AS_MANIFEST`: the first entry is a combat-log line
 *   (`isUsableLogLine`) — a log was passed where its manifest belongs;
 * - `ERR_EMPTY_MANIFEST`: no entry at all;
 * and like `readFileSync` on a missing file.
 */
export function readManifest(path: string): string[] {
  const raw = readFileSync(path);
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b)
    throw refuse(
      "ERR_GZIP_MANIFEST",
      `manifest ${path} is gzip: a manifest is a plain-text list of log paths (gunzip it, or pass the uncompressed manifest)`,
    );
  const entries = raw
    .toString("utf8")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0)
    throw refuse(
      "ERR_EMPTY_MANIFEST",
      `manifest ${path} lists no log: every count over it would be 0`,
    );
  if (isUsableLogLine(entries[0]!))
    throw refuse(
      "ERR_LOG_AS_MANIFEST",
      `manifest ${path} is a combat log, not a list of log paths`,
    );
  return entries;
}
