/**
 * Disk cleanup of the match library (T642, GH #152 §19, user ruling R202):
 * only data the app regenerates by itself is cleared, and a match's raw log
 * (`raw.txt`) is never touched — nor its parsed document and meta (the app
 * never re-parses a stored match), the player's own data (finding flags,
 * coach chats) or a model's paid comparison. What is cleared:
 *
 * - `rounds.idx.json`: the per-round index of a shuffle's `match.json`,
 *   rebuilt lazily the next time the lobby opens (MatchStore perf-1);
 * - analysis caches whose every result is for an older PROMPT_VERSION
 *   (`analysis-v2*.json` whole-match slots, `windowAnalysis.*.json` window
 *   entries): no reader serves them any more — a re-analysis writes anew;
 * - leftovers of an interrupted write: `*.tmp` files inside a match folder,
 *   and `.tmp-*` / `.stage-*` folders at the library root — only once they
 *   are TEMP_MIN_AGE_MS old, so a write or an import in progress keeps its
 *   temporary file.
 *
 * `planLibraryCleanup` only reads; `runLibraryCleanup` re-checks every item
 * against the same predicate just before removing it (a match analysed in
 * between keeps its cache) and refuses any path outside the library or
 * named in NEVER_REMOVED.
 */
import { promises as fsp } from "fs";
import { basename, dirname, join, relative, sep } from "path";

import { toSlottedDoc } from "../shared/analysisSlots";
import { PROMPT_VERSION } from "../shared/promptVersion";

export type CleanupKind = "roundsIdx" | "staleAnalysis" | "temp";

export interface CleanupItem {
  path: string;
  kind: CleanupKind;
  bytes: number;
  /** A directory (a staging folder): removed recursively. */
  dir?: boolean;
}

export interface CleanupPlan {
  items: CleanupItem[];
  /** Bytes the plan frees, per kind and in all. */
  bytesByKind: Record<CleanupKind, number>;
  totalBytes: number;
  /** The library's size, and the share in raw logs (kept). */
  libraryBytes: number;
  rawBytes: number;
}

/** What the renderer sees of a plan: sizes only, never paths (the run
 * re-plans in main, so no path ever comes from the page). */
export interface CleanupSummary {
  count: number;
  bytesByKind: Record<CleanupKind, number>;
  totalBytes: number;
  libraryBytes: number;
  rawBytes: number;
}

export function summarizeCleanup(plan: CleanupPlan): CleanupSummary {
  return {
    count: plan.items.length,
    bytesByKind: plan.bytesByKind,
    totalBytes: plan.totalBytes,
    libraryBytes: plan.libraryBytes,
    rawBytes: plan.rawBytes,
  };
}

/** File names a cleanup never removes, whatever a predicate says. */
export const NEVER_REMOVED: ReadonlySet<string> = new Set([
  "raw.txt",
  "match.json",
  "meta.json",
  "findingFlags.json",
  "compare.json",
  "_index.ndjson",
]);

const isCoachChat = (name: string) => /^coachChat\./.test(name);
/** A temporary file or staging folder younger than this may belong to a
 * write in progress (an analysis being saved, a match being imported). */
export const TEMP_MIN_AGE_MS = 10 * 60_000;
const oldEnough = (mtimeMs: number, now: number) =>
  now - mtimeMs >= TEMP_MIN_AGE_MS;
const ANALYSIS_FILE = /^analysis-v2(\.(zh|en))?\.json$/;
const WINDOW_FILE = /^windowAnalysis\.(zh|en)\.json$/;

/** Every result in an analysis or window cache file is for an older
 * PROMPT_VERSION (an unreadable file is not judged: it is kept). */
export function isStaleAnalysisFile(
  name: string,
  text: string,
  promptVersion: number = PROMPT_VERSION,
): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return false;
  }
  if (ANALYSIS_FILE.test(name)) {
    const doc = toSlottedDoc<unknown>(raw, "legacy:unknown");
    const slots = doc ? Object.values(doc.slots) : [];
    return (
      slots.length > 0 && slots.every((s) => s.promptVersion < promptVersion)
    );
  }
  if (WINDOW_FILE.test(name)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const entries = Object.values(raw as Record<string, unknown>);
    return (
      entries.length > 0 &&
      entries.every((e) => {
        const v = (e as { promptVersion?: unknown } | null)?.promptVersion;
        return typeof v !== "number" || v < promptVersion;
      })
    );
  }
  return false;
}

async function sizeOf(path: string): Promise<number> {
  try {
    const st = await fsp.stat(path);
    if (!st.isDirectory()) return st.size;
    let total = 0;
    for (const n of await fsp.readdir(path))
      total += await sizeOf(join(path, n));
    return total;
  } catch {
    return 0;
  }
}

/** Which of a match folder's entries the cleanup removes (and why). */
async function classify(
  dir: string,
  name: string,
  promptVersion: number,
  mtimeMs: number,
  now: number,
): Promise<CleanupKind | null> {
  if (NEVER_REMOVED.has(name) || isCoachChat(name)) return null;
  if (name === "rounds.idx.json") return "roundsIdx";
  if (name.endsWith(".tmp")) return oldEnough(mtimeMs, now) ? "temp" : null;
  if (ANALYSIS_FILE.test(name) || WINDOW_FILE.test(name)) {
    try {
      const text = await fsp.readFile(join(dir, name), "utf-8");
      return isStaleAnalysisFile(name, text, promptVersion)
        ? "staleAnalysis"
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** What a cleanup would remove; reads only. */
export async function planLibraryCleanup(
  matchesDir: string,
  promptVersion: number = PROMPT_VERSION,
  now: number = Date.now(),
): Promise<CleanupPlan> {
  const items: CleanupItem[] = [];
  let libraryBytes = 0;
  let rawBytes = 0;
  let names: string[] = [];
  try {
    names = await fsp.readdir(matchesDir);
  } catch {
    names = [];
  }
  for (const top of names) {
    const path = join(matchesDir, top);
    let st;
    try {
      st = await fsp.stat(path);
    } catch {
      continue;
    }
    if (!st.isDirectory()) {
      libraryBytes += st.size;
      continue;
    }
    if (top.startsWith(".tmp-") || top.startsWith(".stage-")) {
      const bytes = await sizeOf(path);
      libraryBytes += bytes;
      if (oldEnough(st.mtimeMs, now))
        items.push({ path, kind: "temp", bytes, dir: true });
      continue;
    }
    if (top.startsWith(".") || top.startsWith("_")) continue;
    let files: string[] = [];
    try {
      files = await fsp.readdir(path);
    } catch {
      continue;
    }
    for (const name of files) {
      const file = join(path, name);
      let fst;
      try {
        fst = await fsp.stat(file);
      } catch {
        continue;
      }
      if (!fst.isFile()) continue;
      libraryBytes += fst.size;
      if (name === "raw.txt") rawBytes += fst.size;
      const kind = await classify(path, name, promptVersion, fst.mtimeMs, now);
      if (kind) items.push({ path: file, kind, bytes: fst.size });
    }
  }
  const bytesByKind: Record<CleanupKind, number> = {
    roundsIdx: 0,
    staleAnalysis: 0,
    temp: 0,
  };
  for (const it of items) bytesByKind[it.kind] += it.bytes;
  return {
    items,
    bytesByKind,
    totalBytes: items.reduce((s, i) => s + i.bytes, 0),
    libraryBytes,
    rawBytes,
  };
}

/** The path is inside `matchesDir` (and not the library itself). */
function insideLibrary(matchesDir: string, path: string): boolean {
  const rel = relative(matchesDir, path);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep);
}

/**
 * Remove a plan's items. Each is re-checked first: a path outside the
 * library or named in NEVER_REMOVED is refused; a file is removed only if
 * `classify` still gives it the same kind (a match analysed since the plan
 * keeps its cache); a staging folder only if it still exists at the root.
 */
export async function runLibraryCleanup(
  matchesDir: string,
  plan: Pick<CleanupPlan, "items">,
  promptVersion: number = PROMPT_VERSION,
  now: () => number = Date.now,
): Promise<{ removed: number; freedBytes: number; skipped: number }> {
  let removed = 0;
  let freedBytes = 0;
  let skipped = 0;
  for (const it of plan.items) {
    const name = basename(it.path);
    if (
      !insideLibrary(matchesDir, it.path) ||
      NEVER_REMOVED.has(name) ||
      isCoachChat(name)
    ) {
      skipped++;
      continue;
    }
    try {
      if (it.dir) {
        const atRoot = dirname(it.path) === matchesDir;
        const dst = await fsp.stat(it.path);
        if (
          !atRoot ||
          !(name.startsWith(".tmp-") || name.startsWith(".stage-")) ||
          !oldEnough(dst.mtimeMs, now())
        ) {
          skipped++;
          continue;
        }
        const bytes = await sizeOf(it.path);
        await fsp.rm(it.path, { recursive: true, force: true });
        removed++;
        freedBytes += bytes;
        continue;
      }
      const st = await fsp.stat(it.path);
      const kind = await classify(
        dirname(it.path),
        name,
        promptVersion,
        st.mtimeMs,
        now(),
      );
      if (kind !== it.kind || !st.isFile()) {
        skipped++;
        continue;
      }
      await fsp.unlink(it.path);
      removed++;
      freedBytes += st.size;
    } catch {
      skipped++;
    }
  }
  return { removed, freedBytes, skipped };
}
