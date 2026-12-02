// Vitest globalSetup for the desktop package (GH #253): every test run gets
// one private temp root, and every worker's `os.tmpdir()` points inside it.
//
// About 40 desktop test files create scratch directories under `os.tmpdir()`
// (`mkdtempSync(join(tmpdir(), "gl-store-"))` and friends) and none of them
// removed what they made: one `vitest run` left 443 entries behind, and the
// maintainer's Mac had collected 7,491 `gl-store-*` dirs (1.4 GB) alone. Rather
// than teach every file to clean up after itself (and rely on the next file
// remembering to), the run redirects TMPDIR / TEMP / TMP to a fresh root
// before any worker starts and removes that root on teardown. Workers inherit
// the environment the main process has when they are spawned, and
// `os.tmpdir()` re-reads those variables on every call (TMPDIR on POSIX,
// TEMP / TMP on Windows), so module-level constants such as
// `AGY_PROMPT_SPILL_DIR` land inside the root too.
//
// A run that dies before teardown (SIGKILL, a crashed runner) leaves its root
// behind; the next run sweeps every root it can prove was made by this setup
// on this host (marker file) and whose owning process is gone.
// `test/tmpSandbox.test.ts` is the check that the redirect is in force.
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

/** Basename prefix of a run root: `<prefix><pid>-<random>`. */
export const RUN_ROOT_PREFIX = "gladlog-desktop-vitest-";

/** Env var the setup publishes so a test can find its run's root. */
export const RUN_ROOT_ENV = "GLADLOG_TEST_TMP_ROOT";

const TMP_ENV_KEYS = ["TMPDIR", "TEMP", "TMP"] as const;

/** Ownership marker inside a run root: `{ pid, host }` of the run that made it. */
export const RUN_ROOT_MARKER = ".gladlog-vitest-root.json";

// Exactly what mkdtempSync makes of `${RUN_ROOT_PREFIX}${pid}-`: six
// characters from its random suffix alphabet. Anything else under the prefix
// (a hand-named file or folder) is never a run root.
const RUN_ROOT_RE = new RegExp(`^${RUN_ROOT_PREFIX}(\\d+)-[A-Za-z0-9]{6}$`);

/** Owning pid encoded in a run root's basename, or null if it is not one. */
export function runRootPid(name: string): number | null {
  const m = RUN_ROOT_RE.exec(name);
  return m ? Number(m[1]) : null;
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Remove run roots under `base` whose owning process is no longer alive.
 * Roots of live runs (another package or lane testing at the same time) are
 * left alone. Returns the names removed.
 */
export function sweepStaleRunRoots(
  base: string,
  isAlive: (pid: number) => boolean = defaultIsAlive,
): string[] {
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    const pid = runRootPid(name);
    if (pid === null || pid === process.pid || isAlive(pid)) continue;
    const path = join(base, name);
    try {
      // Only a root this setup made, on this host: a directory whose marker
      // names the same pid and hostname. A hand-made folder that happens to
      // fit the name, or a live root of a run in another container sharing
      // this temp dir (where its pid means nothing), is left alone.
      if (!lstatSync(path).isDirectory()) continue;
      const marker = JSON.parse(
        readFileSync(join(path, RUN_ROOT_MARKER), "utf-8"),
      ) as { pid?: unknown; host?: unknown };
      if (marker.pid !== pid || marker.host !== hostname()) continue;
      rmSync(path, { recursive: true, force: true });
      removed.push(name);
    } catch {
      // No readable marker, or a root we cannot remove (another user's, say):
      // leave it, and never keep this run from starting.
    }
  }
  return removed;
}

/**
 * Create the run root under `base` and point the temp-dir env vars at it.
 * Returns the root and a teardown that restores the env and removes the root.
 */
export function openRunRoot(base: string = tmpdir()): {
  root: string;
  teardown: () => void;
} {
  sweepStaleRunRoots(base);
  const root = mkdtempSync(join(base, `${RUN_ROOT_PREFIX}${process.pid}-`));
  writeFileSync(
    join(root, RUN_ROOT_MARKER),
    JSON.stringify({ pid: process.pid, host: hostname() }),
  );
  const saved = new Map<string, string | undefined>();
  for (const key of [...TMP_ENV_KEYS, RUN_ROOT_ENV]) {
    saved.set(key, process.env[key]);
  }
  for (const key of TMP_ENV_KEYS) process.env[key] = root;
  process.env[RUN_ROOT_ENV] = root;
  return {
    root,
    teardown: () => {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export default function setup(): () => void {
  return openRunRoot().teardown;
}
