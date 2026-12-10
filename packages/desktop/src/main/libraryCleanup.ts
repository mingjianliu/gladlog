/**
 * Disk cleanup of the match library (T642, GH #152 §19, user ruling R202):
 * only data the app regenerates by itself is cleared, and a match's raw log
 * (`raw.txt`) is never touched — nor its parsed document and meta (the app
 * never re-parses a stored match), the player's own data (finding flags,
 * coach chats) or a model's paid comparison. What is cleared:
 *
 * - `rounds.idx.json`: the per-round index of a shuffle's `match.json`,
 *   rebuilt lazily the next time the lobby opens (MatchStore perf-1).
 *
 * Not cleared (T642 review): `<name>.tmp` files — every writer reuses the
 * same `<target>.tmp` name, so a leftover however old can be rewritten by a
 * new write between the check and the unlink, and the write's rename then
 * fails (round 3 note, round 4); a lone or newer `.tmp` may also be the only
 * copy of a completed write whose rename failed (`compare.json.tmp`).
 * Analysis caches of any version — whole-match
 * `analysis-v2*.json` slots are history the app still reads (getState's
 * model slots, the learning backfill's findings) and a new call cannot
 * restore them; a `windowAnalysis.*.json` can gain a fresh entry from a
 * window finishing at any moment, and removing it under a writer loses
 * that paid result (round 2: two windows finishing around the cleanup),
 * while its stale entries only age out of the file's LRU; the library
 * root's `.tmp-*` / `.stage-*` staging folders — MatchStore.init() clears
 * them before the worker starts, and a folder a suspended worker is about
 * to commit holds the only raw log.
 *
 * `planLibraryCleanup` only reads and does not follow links (a linked match
 * folder or file is skipped); `runLibraryCleanup` re-checks every item just
 * before removing it — it must still be a regular file whose real parent is
 * a match folder inside the library, with the same kind.
 */
import { promises as fsp } from "fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "path";

export type CleanupKind = "roundsIdx";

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
function classify(name: string): CleanupKind | null {
  if (NEVER_REMOVED.has(name) || isCoachChat(name)) return null;
  if (name === "rounds.idx.json") return "roundsIdx";
  // a `.tmp` is never cleared (round 4): see the header
  // analysis caches (whole-match and window) are never cleared: see above
  return null;
}

/** What a cleanup would remove; reads only. */
export async function planLibraryCleanup(
  matchesDir: string,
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
      const kind = classify(name);
      if (kind) items.push({ path: file, kind, bytes: fst.size });
    }
  }
  const bytesByKind: Record<CleanupKind, number> = {
    roundsIdx: 0,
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
 * library or named in NEVER_REMOVED is refused, and so is a folder or a
 * link; a file is removed only if `classify` still gives it the same kind.
 */
export async function runLibraryCleanup(
  matchesDir: string,
  plan: Pick<CleanupPlan, "items">,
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
      const kind = classify(name);
      if (kind !== it.kind) {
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
