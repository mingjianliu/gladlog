import {
  existsSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  statSync,
} from "fs";
import path from "path";

/**
 * Filesystem reads the detection needs, injectable for tests. `readText` and
 * `listDir` return null / [] when the path cannot be read; `isDir` falls back
 * to `exists` when a probe lacks it.
 */
export interface FsProbe {
  exists(p: string): boolean;
  isDir?(p: string): boolean;
  readText?(p: string): string | null;
  listDir?(p: string): string[];
}
export function realFsProbe(): FsProbe {
  return {
    exists: (p) => existsSync(p),
    isDir: (p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    readText: (p) => {
      try {
        return readFileSync(p, "utf-8");
      } catch {
        return null;
      }
    },
    listDir: (p) => {
      try {
        return readdirSync(p);
      } catch {
        return [];
      }
    },
  };
}

type PathApi = Pick<typeof path, "join" | "dirname" | "basename">;

const isDir = (probe: FsProbe, p: string): boolean =>
  probe.isDir ? probe.isDir(p) : probe.exists(p);

/** The retail game's flavor folder and the product `.flavor.info` names for
 * it. Other flavors (`_classic_`, `_classic_era_`, `_ptr_`, `_beta_`, …)
 * carry other product codes (wow_classic_era, wowt, wow_beta, …). */
const RETAIL_FOLDER = "_retail_";
const RETAIL_PRODUCT = "wow";
const FLAVOR_INFO = ".flavor.info";
/** Present at an install's root, written by the Battle.net installer. */
const BUILD_INFO = ".build.info";
/** A flavor folder's name: `_retail_`, `_classic_era_`, … */
const FLAVOR_FOLDER = /^_[a-z0-9_]+_$/i;
/** How far up from a picked folder an install's flavor folder is looked for
 * (…\_retail_\Interface\AddOns\<addon>\<sub> is four levels below it). */
const WALK_UP_LEVELS = 6;

/**
 * The product a flavor folder's `.flavor.info` names: null when the file is
 * absent, "" when it is present but names none (such a folder is not taken
 * for retail by its name). The file is a one-row table in Blizzard's
 * pipe-separated layout: a header line of `Name!TYPE:size` columns
 * (`Product Flavor!STRING:0`) and a data line (`wow`); a header column whose
 * name holds "flavor" picks the value, else the first column does. A file
 * with no header line is read as its first non-`#` line. A leftover install
 * folder can lack the file (observed on a Windows host: `_retail_` and
 * `_classic_` with addon residue, no `.flavor.info`, no `.build.info`, no
 * `Logs`).
 */
export function flavorProduct(
  flavorDir: string,
  probe: FsProbe,
  p: PathApi = path,
): string | null {
  const text = probe.readText?.(p.join(flavorDir, FLAVOR_INFO)) ?? null;
  if (text === null) return null;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (!lines.length) return "";
  let col = 0;
  let row = lines[0]!;
  const header = lines[0]!.split("|");
  if (header.some((c) => c.includes("!"))) {
    if (lines.length < 2) return "";
    const named = header.findIndex((c) => /flavor/i.test(c.split("!")[0]!));
    col = named >= 0 ? named : 0;
    row = lines[1]!;
  } else {
    // no header row: the first token of the first line
    row = row.split(/\s+/)[0]!;
  }
  return (row.split("|")[col] ?? "").trim().toLowerCase();
}

/** A flavor folder is the retail game's: its `.flavor.info` names the retail
 * product, or — with no `.flavor.info` — it is named `_retail_`. */
function isRetailFlavorDir(dir: string, probe: FsProbe, p: PathApi): boolean {
  const product = flavorProduct(dir, probe, p);
  if (product !== null) return product === RETAIL_PRODUCT;
  return p.basename(dir) === RETAIL_FOLDER;
}

/** Folders of `root` that are the retail game, best first: those with a
 * `Logs` folder before those without; within each, `.flavor.info`-confirmed
 * ones before the bare `_retail_` name. Every child is considered, so a
 * renamed flavor folder is found by its `.flavor.info`. */
function retailFlavorsOf(root: string, probe: FsProbe, p: PathApi): string[] {
  const names = new Set(probe.listDir?.(root) ?? []);
  if (probe.exists(p.join(root, RETAIL_FOLDER))) names.add(RETAIL_FOLDER);
  const scored: Array<{ dir: string; score: number }> = [];
  for (const n of names) {
    const dir = p.join(root, n);
    if (!isDir(probe, dir) || !isRetailFlavorDir(dir, probe, p)) continue;
    const confirmed = flavorProduct(dir, probe, p) === RETAIL_PRODUCT;
    const logs = isDir(probe, p.join(dir, "Logs"));
    scored.push({ dir, score: (logs ? 2 : 0) + (confirmed ? 1 : 0) });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.dir);
}

/** A folder that is an install root: the installer's `.build.info`, a child
 * folder with `.flavor.info`, or a `_retail_` child with `Logs`. A bare
 * `_retail_` folder alone is not enough (an unrelated folder of that name
 * must not turn its parent into an install). */
function isInstallRoot(dir: string, probe: FsProbe, p: PathApi): boolean {
  if (probe.exists(p.join(dir, BUILD_INFO))) return true;
  if (isDir(probe, p.join(dir, RETAIL_FOLDER, "Logs"))) return true;
  return (probe.listDir?.(dir) ?? []).some((n) =>
    probe.exists(p.join(dir, n, FLAVOR_INFO)),
  );
}

/** A folder that is a flavor folder of an install: it has `.flavor.info`, or
 * it is named like one inside an install root. */
function isFlavorDir(dir: string, probe: FsProbe, p: PathApi): boolean {
  if (probe.exists(p.join(dir, FLAVOR_INFO))) return true;
  return (
    FLAVOR_FOLDER.test(p.basename(dir)) &&
    isInstallRoot(p.dirname(dir), probe, p)
  );
}

/**
 * The retail flavor folder a picked folder belongs to (T577, GH #151.2): the
 * install root → its retail flavor folder; the flavor folder itself, its
 * Logs, or anything below it (Interface\AddOns\…) → that flavor folder,
 * walking up at most WALK_UP_LEVELS. A folder with its own `Logs` folder is
 * taken as the player's log folder and kept, as is a folder outside any
 * install and one inside a non-retail flavor (the player chose it).
 */
export function resolveWowFlavorDir(
  picked: string,
  probe: FsProbe = realFsProbe(),
  p: PathApi = path,
): string {
  if (isFlavorDir(picked, probe, p)) return picked;
  if (isInstallRoot(picked, probe, p))
    return retailFlavorsOf(picked, probe, p)[0] ?? picked;
  if (isDir(probe, p.join(picked, "Logs"))) return picked;
  let dir = picked;
  for (let i = 0; i < WALK_UP_LEVELS; i++) {
    const up = p.dirname(dir);
    if (up === dir) break;
    dir = up;
    if (isFlavorDir(dir, probe, p)) return dir;
    // inside an install root but in no flavor folder (Data\…): the retail one
    if (isInstallRoot(dir, probe, p))
      return retailFlavorsOf(dir, probe, p)[0] ?? picked;
  }
  return picked;
}

/** Where installs are looked for on each drive (Windows): Battle.net's
 * default, the other Program Files, and two common custom roots. */
const WIN_INSTALL_ROOTS = [
  "Program Files (x86)\\World of Warcraft",
  "Program Files\\World of Warcraft",
  "World of Warcraft",
  "Games\\World of Warcraft",
];
/** Drives probed (A: / B: are floppy letters and can stall). */
export const WIN_DRIVES = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const MAC_INSTALL_ROOTS = ["/Applications/World of Warcraft"];
/** How long a drive root may take to answer before it is skipped: a
 * disconnected mapped or sleeping drive must not hold up detection. */
const DRIVE_PROBE_TIMEOUT_MS = 1500;

/**
 * The drive letters (of WIN_DRIVES) whose root answers within
 * DRIVE_PROBE_TIMEOUT_MS, probed in parallel off the main thread.
 */
export async function responsiveWindowsDrives(
  stat: (root: string) => Promise<unknown> = (r) => fsp.stat(r),
  timeoutMs = DRIVE_PROBE_TIMEOUT_MS,
): Promise<string[]> {
  const answered = await Promise.all(
    WIN_DRIVES.map(
      (d) =>
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), timeoutMs);
          stat(`${d}:\\`).then(
            () => {
              clearTimeout(timer);
              resolve(true);
            },
            () => {
              clearTimeout(timer);
              resolve(false);
            },
          );
        }),
    ),
  );
  return WIN_DRIVES.filter((_, i) => answered[i]);
}

/**
 * Retail flavor folders of installs found on this machine, best first: on
 * Windows the given drives (default: every drive C:–Z: whose root exists;
 * main passes responsiveWindowsDrives) × WIN_INSTALL_ROOTS, on macOS
 * /Applications. A candidate needs a `Logs` folder (the game writes it; a
 * leftover folder without one is no install the watcher can read). Folders
 * whose `.flavor.info` confirms the retail product come before ones
 * recognised by the `_retail_` name alone.
 */
export function detectWowDirCandidates(opts: {
  platform: NodeJS.Platform;
  probe: FsProbe;
  drives?: string[];
}): string[] {
  const { platform, probe } = opts;
  const p: PathApi = platform === "win32" ? path.win32 : path.posix;
  const drives =
    opts.drives ?? WIN_DRIVES.filter((d) => probe.exists(`${d}:\\`));
  const roots =
    platform === "win32"
      ? drives.flatMap((d) => WIN_INSTALL_ROOTS.map((r) => `${d}:\\${r}`))
      : platform === "darwin"
        ? MAC_INSTALL_ROOTS
        : [];
  const confirmed: string[] = [];
  const named: string[] = [];
  for (const root of roots) {
    if (!isDir(probe, root)) continue;
    for (const flavor of retailFlavorsOf(root, probe, p)) {
      if (!isDir(probe, p.join(flavor, "Logs"))) continue;
      (flavorProduct(flavor, probe, p) === RETAIL_PRODUCT
        ? confirmed
        : named
      ).push(flavor);
    }
  }
  return [...confirmed, ...named];
}

/**
 * The folder the log watcher reads for a configured WoW directory: the
 * configured folder is first resolved to its retail flavor folder
 * (resolveWowFlavorDir: an install root or a folder inside the install both
 * work), then `<flavor>/Logs` when it is a folder, else that folder itself.
 */
export function resolveLogsDir(
  selectedDir: string,
  probe: FsProbe = realFsProbe(),
  p: PathApi = path,
): string {
  const dir = resolveWowFlavorDir(selectedDir, probe, p);
  const logs = p.join(dir, "Logs");
  return isDir(probe, logs) ? logs : dir;
}
