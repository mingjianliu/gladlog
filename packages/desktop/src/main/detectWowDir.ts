import { existsSync, readdirSync, readFileSync } from "fs";
import path from "path";

/**
 * Filesystem reads the detection needs, injectable for tests. `readText` and
 * `listDir` return null / [] when the path cannot be read.
 */
export interface FsProbe {
  exists(p: string): boolean;
  readText?(p: string): string | null;
  listDir?(p: string): string[];
}
export function realFsProbe(): FsProbe {
  return {
    exists: (p) => existsSync(p),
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
 * The product a flavor folder's `.flavor.info` names, or null when the file
 * is absent or names none. Read leniently (no format is assumed beyond
 * text): `#` lines are comments, and the product is the first remaining
 * token. A leftover install folder can lack the file (observed on a Windows
 * host: `_retail_` and `_classic_` with addon residue, no `.flavor.info`,
 * no `.build.info`, no `Logs`).
 */
export function flavorProduct(
  flavorDir: string,
  probe: FsProbe,
  p: PathApi = path,
): string | null {
  const text = probe.readText?.(p.join(flavorDir, FLAVOR_INFO)) ?? null;
  if (!text) return null;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    return t.split(/[\s|,;]+/)[0]!.toLowerCase();
  }
  return null;
}

/** A flavor folder is the retail game's: its `.flavor.info` names the retail
 * product, or — with no `.flavor.info` — it is named `_retail_`. */
function isRetailFlavorDir(dir: string, probe: FsProbe, p: PathApi): boolean {
  const product = flavorProduct(dir, probe, p);
  if (product !== null) return product === RETAIL_PRODUCT;
  return p.basename(dir) === RETAIL_FOLDER;
}

/** A folder that is a flavor folder of an install: it has `.flavor.info`,
 * or it is named like one and its parent looks like an install root. */
function isFlavorDir(dir: string, probe: FsProbe, p: PathApi): boolean {
  if (probe.exists(p.join(dir, FLAVOR_INFO))) return true;
  return (
    FLAVOR_FOLDER.test(p.basename(dir)) &&
    isInstallRoot(p.dirname(dir), probe, p)
  );
}

/** A folder that holds an install's flavor folders. */
function isInstallRoot(dir: string, probe: FsProbe, p: PathApi): boolean {
  if (probe.exists(p.join(dir, BUILD_INFO))) return true;
  if (probe.exists(p.join(dir, RETAIL_FOLDER))) return true;
  return (probe.listDir?.(dir) ?? []).some(
    (n) => FLAVOR_FOLDER.test(n) && probe.exists(p.join(dir, n, FLAVOR_INFO)),
  );
}

/** The retail flavor folder of an install root, or null. `_retail_` first;
 * otherwise any flavor folder whose `.flavor.info` names the retail product. */
function retailFlavorOf(
  root: string,
  probe: FsProbe,
  p: PathApi,
): string | null {
  const named = p.join(root, RETAIL_FOLDER);
  if (probe.exists(named) && isRetailFlavorDir(named, probe, p)) return named;
  for (const n of probe.listDir?.(root) ?? []) {
    if (!FLAVOR_FOLDER.test(n) || n === RETAIL_FOLDER) continue;
    const dir = p.join(root, n);
    if (flavorProduct(dir, probe, p) === RETAIL_PRODUCT) return dir;
  }
  return null;
}

/**
 * The retail flavor folder a picked folder belongs to (T577, GH #151.2): the
 * install root → its retail flavor folder; the flavor folder itself, its
 * Logs, or anything below it (Interface\AddOns\…) → that flavor folder,
 * walking up at most WALK_UP_LEVELS. A folder outside any install (a folder
 * the player keeps logs in) is returned unchanged, as is one inside a
 * non-retail flavor (the player chose it).
 */
export function resolveWowFlavorDir(
  picked: string,
  probe: FsProbe = realFsProbe(),
  p: PathApi = path,
): string {
  let dir = picked;
  for (let i = 0; i <= WALK_UP_LEVELS; i++) {
    if (isFlavorDir(dir, probe, p)) return dir;
    if (isInstallRoot(dir, probe, p))
      return retailFlavorOf(dir, probe, p) ?? picked;
    const up = p.dirname(dir);
    if (up === dir) break;
    dir = up;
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
const WIN_DRIVES = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const MAC_INSTALL_ROOTS = ["/Applications/World of Warcraft"];

/**
 * Retail flavor folders of installs found on this machine, best first: on
 * Windows every drive C:–Z: × WIN_INSTALL_ROOTS, on macOS /Applications. A
 * candidate needs a `Logs` folder (the game writes it; a leftover folder
 * without one is no install the watcher can read). Folders whose
 * `.flavor.info` confirms the retail product come before ones recognised by
 * the `_retail_` name alone.
 */
export function detectWowDirCandidates(opts: {
  platform: NodeJS.Platform;
  probe: FsProbe;
}): string[] {
  const { platform, probe } = opts;
  const p: PathApi = platform === "win32" ? path.win32 : path.posix;
  const roots =
    platform === "win32"
      ? WIN_DRIVES.filter((d) => probe.exists(`${d}:\\`)).flatMap((d) =>
          WIN_INSTALL_ROOTS.map((r) => `${d}:\\${r}`),
        )
      : platform === "darwin"
        ? MAC_INSTALL_ROOTS
        : [];
  const confirmed: string[] = [];
  const named: string[] = [];
  for (const root of roots) {
    if (!probe.exists(root)) continue;
    const flavor = retailFlavorOf(root, probe, p);
    if (!flavor || !probe.exists(p.join(flavor, "Logs"))) continue;
    (flavorProduct(flavor, probe, p) === RETAIL_PRODUCT
      ? confirmed
      : named
    ).push(flavor);
  }
  return [...confirmed, ...named];
}

/**
 * The folder the log watcher reads for a configured WoW directory: the
 * configured folder is first resolved to its retail flavor folder
 * (resolveWowFlavorDir: an install root or a folder inside the install both
 * work), then `<flavor>/Logs` when it exists, else that folder itself.
 */
export function resolveLogsDir(
  selectedDir: string,
  probe: FsProbe = realFsProbe(),
  p: PathApi = path,
): string {
  const dir = resolveWowFlavorDir(selectedDir, probe, p);
  const logs = p.join(dir, "Logs");
  return probe.exists(logs) ? logs : dir;
}
