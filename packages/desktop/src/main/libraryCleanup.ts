/**
 * Disk cleanup of the match library (T642, GH #152 §19, user ruling R202):
 * only data the app regenerates by itself is cleared, and a match's raw log
 * (`raw.txt`) is never touched — nor its parsed document and meta (the app
 * never re-parses a stored match), the player's own data (finding flags,
 * coach chats) or a model's paid comparison. What is cleared:
 *
 * - `rounds.idx.json`: the per-round index of a shuffle's `match.json`,
 *   rebuilt lazily the next time the lobby opens (MatchStore perf-1);
 * - window-analysis caches (`windowAnalysis.*.json`) whose every entry is
 *   for an older PROMPT_VERSION: such an entry misses on every read and only
 *   ages out of the file's LRU, and nothing else reads the file;
 * - leftovers of an interrupted write: a `<name>.tmp` inside a match folder
 *   whose `<name>` exists and is at least as new (the write it belonged to
 *   completed later), once TEMP_MIN_AGE_MS old. A `.tmp` with no target, or
 *   a newer one, may be the only copy of a completed write whose rename
 *   failed (a paid comparison's `compare.json.tmp`): it is kept.
 *
 * Not cleared (T642 review): whole-match analysis caches
 * (`analysis-v2*.json`) even when every slot is for an older PROMPT_VERSION
 * — the old slots are history the app still reads (getState's model slots,
 * the learning backfill's findings) and a new call cannot restore them; the
 * library root's `.tmp-*` / `.stage-*` staging folders — MatchStore.init()
 * clears them before the worker starts, and a folder a suspended worker is
 * about to commit holds the only raw log.
 *
 * `planLibraryCleanup` only reads and does not follow links (a linked match
 * folder or file is skipped); `runLibraryCleanup` re-checks every item just
 * before removing it — it must still be a regular file whose real parent is
 * a match folder inside the library, with the same kind — and a window
 * cache is renamed aside first and read again, so a fresh result renamed
 * over it in between is restored, not deleted.
 */
import { promises as fsp } from "fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "path";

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
/** Suffix a window cache carries while the run re-reads it. */
const ASIDE = ".cleanup";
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
    const st = await fsp.lstat(path);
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
  if (name.endsWith(".tmp")) {
    if (!oldEnough(mtimeMs, now)) return null;
    // only a leftover whose target exists and is at least as new
    try {
      const target = await fsp.lstat(join(dir, name.slice(0, -".tmp".length)));
      return target.isFile() && target.mtimeMs >= mtimeMs ? "temp" : null;
    } catch {
      return null;
    }
  }
  if (WINDOW_FILE.test(name)) {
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
      st = await fsp.lstat(path);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue; // a linked folder is not the library's
    if (!st.isDirectory()) {
      libraryBytes += st.size;
      continue;
    }
    if (top.startsWith(".tmp-") || top.startsWith(".stage-")) {
      // counted, never planned: MatchStore.init() owns staging folders
      libraryBytes += await sizeOf(path);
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
        fst = await fsp.lstat(file);
      } catch {
        continue;
      }
      if (!fst.isFile()) continue; // links and folders are not planned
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
  return (
    rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep) && !isAbsolute(rel)
  );
}

/** The file's real parent is a match folder directly inside the library's
 * real path — no link anywhere on the way (T642 review: a linked match
 * folder pointed the unlink at a backup outside the library). */
async function realParentIsMatchFolder(
  matchesDir: string,
  path: string,
): Promise<boolean> {
  try {
    const [root, parent] = await Promise.all([
      fsp.realpath(matchesDir),
      fsp.realpath(dirname(path)),
    ]);
    return (
      dirname(parent) === root &&
      basename(parent) === basename(dirname(path))
    );
  } catch {
    return false;
  }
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
      // folders are never removed (staging belongs to MatchStore.init())
      if (it.dir || !(await realParentIsMatchFolder(matchesDir, it.path))) {
        skipped++;
        continue;
      }
      const st = await fsp.lstat(it.path);
      if (!st.isFile()) {
        skipped++;
        continue;
      }
      const dir = dirname(it.path);
      const kind = await classify(dir, name, promptVersion, st.mtimeMs, now());
      if (kind !== it.kind) {
        skipped++;
        continue;
      }
      if (kind === "staleAnalysis") {
        // a writer may rename a fresh result over the file after the check:
        // move it aside, read it again, and put a fresh one back
        const aside = it.path + ASIDE;
        await fsp.rename(it.path, aside);
        const text = await fsp.readFile(aside, "utf-8").catch(() => "");
        if (isStaleAnalysisFile(name, text, promptVersion)) {
          await fsp.unlink(aside);
          removed++;
          freedBytes += st.size;
        } else {
          // put it back without replacing a newer file written meanwhile:
          // link() fails with EEXIST then (the newer one stays); on a volume
          // without hard links, rename it back
          try {
            await fsp.link(aside, it.path);
            await fsp.unlink(aside);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "EEXIST")
              await fsp.unlink(aside);
            else await fsp.rename(aside, it.path);
          }
          skipped++;
        }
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
