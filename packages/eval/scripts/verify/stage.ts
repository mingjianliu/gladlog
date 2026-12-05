/**
 * verify/stage.ts — where `verify/run.ts` may put things relative to `--out`
 * and to a kept walk, and what in a walk's directory is the runner's own.
 * Apart from the runner so the rules can be tested without starting it.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import type { IContextFile } from "./rounds";

/** what a kept walk says about itself; a join reads nothing else's states */
export const WALK_FILE = "walk.json";
/** the contexts of every chunk, cut once by the parent before any worker */
export const SPLIT_FILE = "split.json";
/** what a walk that has not finished says about itself: the walk's own
 * manifest and the code it runs (T518). A rerun of the same walk with the
 * same code walks only the chunks it lacks. */
export const RESUME_FILE = "resume.json";
/** the directory a walk is kept in when it is not joined from elsewhere:
 * beside `--out`, named after it, so a rerun with the same `--out` finds it
 * (T518) and a runner that clears `--out` leaves it */
export const resumableWalkDir = (out: string): string => {
  const abs = nodePath.resolve(out);
  return nodePath.join(
    nodePath.dirname(abs),
    `.verify-walk-${nodePath.basename(abs)}`,
  );
};
const STAGE_PREFIX = ".verify-out-";
/** the file the runner puts in every stage it makes (its pid inside): what
 * tells a stage from a directory that only carries the prefix. Never
 * published. */
export const STAGE_MARKER = ".verify-stage";

function isMarkedStage(dir: string): boolean {
  try {
    return lstatSync(nodePath.join(dir, STAGE_MARKER)).isFile();
  } catch {
    return false;
  }
}

/** `target` is `dir` itself or lies under it. Both are real paths of one
 * platform (`p`). `path.relative` across two Windows drives returns the
 * target's own absolute path: that is outside, not a path under `dir`. */
export function isInsideDir(
  dir: string,
  target: string,
  p: Pick<typeof nodePath, "relative" | "isAbsolute" | "sep"> = nodePath,
): boolean {
  const rel = p.relative(dir, target);
  if (rel === "") return true;
  return !(rel === ".." || rel.startsWith(`..${p.sep}`)) && !p.isAbsolute(rel);
}

/** A new staging directory inside the directory `--out` resolves to: the same
 * file system as the reports' destination whether `--out` is a symlink or a
 * mount point, so publishing is a rename that cannot cross devices. A stage a
 * hard-killed join left there goes first: one runner writes to an `--out` at a
 * time (the runner clears and publishes there on the same assumption), so any
 * other stage is a dead one, and its partial reports must not sit beside the
 * published ones. A stage is a directory with the prefix AND the runner's
 * marker in it; one without the marker is somebody else's and stays (a kept
 * walk restored as `.verify-out-recovery`). `keep` — the walk this run is
 * about to join — stays whatever it holds, and so does a directory it lies
 * in. */
export function makeStageDir(out: string, keep?: string): string {
  const real = realpathSync(out);
  let kept: string | undefined;
  try {
    if (keep !== undefined) kept = realpathSync(keep);
  } catch {
    // not there: nothing of it to delete
  }
  for (const e of readdirSync(real, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith(STAGE_PREFIX)) continue;
    const dir = nodePath.join(real, e.name);
    if (kept !== undefined && isInsideDir(dir, kept)) continue;
    if (!isMarkedStage(dir)) continue;
    rmSync(dir, { recursive: true, force: true });
  }
  const stage = mkdtempSync(nodePath.join(real, STAGE_PREFIX));
  try {
    writeFileSync(nodePath.join(stage, STAGE_MARKER), `${process.pid}\n`);
  } catch (e) {
    // unmarked it would never be cleared
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
  return stage;
}

/** the state file of chunk `k` in a walk's directory; a worker writes its
 * flushed parts beside it as `<this>.<scan>.<part>` */
export const chunkStatePath = (walkDir: string, k: number): string =>
  nodePath.join(walkDir, `w${k}.bin`);

/** a name a walk of `chunks` chunks over `scans` writes into its directory:
 * the two manifests, the state file of each of its chunks and that chunk's
 * parts of one of its scans. Another walk's chunk (`w27.bin` beside a walk of
 * one) and a part of a scan this walk did not run are not its own. */
export function isWalkFile(
  name: string,
  chunks: number,
  scans: readonly string[],
): boolean {
  if (name === WALK_FILE || name === SPLIT_FILE || name === RESUME_FILE)
    return true;
  const m = /^w(0|[1-9]\d*)\.bin(?:\.tmp|\.([^.]+)\.\d+)?$/.exec(name);
  if (m === null || Number(m[1]) >= chunks) return false;
  return m[2] === undefined || scans.includes(m[2]);
}

/** a name any walk could have written, whatever its chunks and scans: what a
 * walk directory of this runner's own naming (`resumableWalkDir`) may hold
 * before it is cleared for another walk */
export const isAnyWalkFile = (name: string): boolean =>
  name === WALK_FILE ||
  name === SPLIT_FILE ||
  name === RESUME_FILE ||
  /^w(0|[1-9]\d*)\.bin(?:\.tmp|\.[^.]+\.\d+)?$/.test(name);

/** chunk `k`'s state, written whole or not at all: a worker killed while
 * writing it leaves no state file, so a chunk with one is a finished chunk
 * (T518: a resume keeps exactly those) */
export function writeChunkState(statePath: string, data: Buffer): void {
  const tmp = `${statePath}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, statePath);
}

/** the chunks of `chunks` whose state file is in `walkDir` */
export const finishedChunks = (walkDir: string, chunks: number): number[] =>
  Array.from({ length: chunks }, (_, k) => k).filter((k) =>
    existsSync(chunkStatePath(walkDir, k)),
  );

/** what a chunk about to be walked again left: its state, a half-written one
 * and the parts it flushed (a retry writes them all again from part 0) */
export function clearChunk(walkDir: string, k: number): void {
  const prefix = `w${k}.bin`;
  for (const name of readdirSync(walkDir))
    if (
      name === prefix ||
      name === `${prefix}.tmp` ||
      new RegExp(`^w${k}\\.bin\\.[^.]+\\.\\d+$`).test(name)
    )
      rmSync(nodePath.join(walkDir, name), { force: true });
}

/** the code a walk runs: the commit checked out where `dir` lies, the diff of
 * the working tree against it and every untracked file under `packages/` that
 * is not ignored (a walk's or a stage's own directory left out: a run inside
 * the tree would otherwise change the identity it is resumed by).
 * Null when git cannot say (no repository, no git): such a walk is never
 * resumed. Chunk states of other code would join into a report no code
 * makes, so a resume asks for the same identity (`--join-from` does not: it
 * reruns the report writer on a finished walk). */
export function codeIdentity(dir: string): string | null {
  const git = (...args: string[]) =>
    spawnSync("git", ["-C", dir, ...args], {
      encoding: "buffer",
      maxBuffer: 1 << 30,
    });
  const head = git("rev-parse", "HEAD");
  const diff = git("diff", "HEAD", "--binary");
  const top = git("rev-parse", "--show-toplevel");
  const root = top.stdout.toString().trim();
  const untracked = spawnSync(
    "git",
    [
      "-C",
      root,
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "packages",
    ],
    { encoding: "buffer", maxBuffer: 1 << 30 },
  );
  if ([head, diff, untracked, top].some((r) => r.status !== 0 || r.error))
    return null;
  const h = createHash("sha256");
  h.update(diff.stdout);
  const names = untracked.stdout
    .toString()
    .split("\0")
    .filter((n) => n && !n.split("/").some((seg) => seg.startsWith(".verify-")))
    .sort();
  for (const name of names) {
    h.update(`\0${name}\0`);
    try {
      h.update(readFileSync(nodePath.join(root, name)));
    } catch {
      return null;
    }
  }
  return `${head.stdout.toString().trim()}+${h.digest("hex")}`;
}

/** what a walk records before its first chunk, so a rerun knows it is the
 * same walk: the walk's manifest (`walk.json`'s text) and its code */
export function writeResume(walkDir: string, walk: string, code: string): void {
  const path = nodePath.join(walkDir, RESUME_FILE);
  writeFileSync(`${path}.tmp`, JSON.stringify({ walk, code }));
  renameSync(`${path}.tmp`, path);
}

/** the chunks of the walk recorded in `walkDir` that a rerun can keep: the
 * recorded split when the directory holds this walk (`walk`, same code) and
 * that split cuts exactly `selected` (names in walk order) into `chunks`
 * runs; undefined when it holds anything else or nothing */
export function resumableSplit(
  walkDir: string,
  walk: string,
  code: string | null,
  chunks: number,
  selected: readonly IContextFile[],
): IContextFile[][] | undefined {
  if (code === null) return undefined;
  try {
    const kept = JSON.parse(
      readFileSync(nodePath.join(walkDir, RESUME_FILE), "utf8"),
    ) as { walk?: unknown; code?: unknown };
    if (kept.walk !== walk || kept.code !== code) return undefined;
    const runs = JSON.parse(
      readFileSync(nodePath.join(walkDir, SPLIT_FILE), "utf8"),
    ) as IContextFile[][];
    if (!Array.isArray(runs) || runs.length !== chunks) return undefined;
    const flat = runs.flat();
    if (
      flat.length !== selected.length ||
      flat.some((f, i) => JSON.stringify(f) !== JSON.stringify(selected[i]))
    )
      return undefined;
    return runs;
  } catch {
    return undefined;
  }
}

/** Take a walk out of `dir`: the files that walk wrote (`chunks` and `scans`
 * are the walk's own, as its `walk.json` records them) and nothing else, then
 * the directory itself when that leaves it empty. `--join-from` may name a
 * directory that holds more than the walk (the capture itself, restored
 * states beside its contexts, another walk's states): whatever else is there
 * stays, and so does the directory. True when the directory is gone. */
export function removeWalk(
  dir: string,
  chunks: number,
  scans: readonly string[],
): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return true;
  }
  for (const e of entries)
    if (e.isFile() && isWalkFile(e.name, chunks, scans))
      rmSync(nodePath.join(dir, e.name), { force: true });
  try {
    rmdirSync(dir);
    return true;
  } catch {
    // something that is not the walk's lives there
    return false;
  }
}

/** The walk's partition, written by the parent before the first worker: the
 * cut reads archive sizes, and a size that changed under a running walk gave
 * two chunks different cuts (one context skipped, one counted twice, the
 * total still right). Every worker, and every retry of one, reads this. */
export function writeSplit(walkDir: string, runs: IContextFile[][]): void {
  writeFileSync(nodePath.join(walkDir, SPLIT_FILE), JSON.stringify(runs));
}

/** chunk `k` of the `n` the parent recorded in `walkDir` */
export function readSplitRun(
  walkDir: string,
  k: number,
  n: number,
): IContextFile[] {
  const runs = JSON.parse(
    readFileSync(nodePath.join(walkDir, SPLIT_FILE), "utf8"),
  ) as IContextFile[][];
  if (!Array.isArray(runs) || runs.length !== n || !Array.isArray(runs[k]))
    throw new Error(
      `verify: ${nodePath.join(walkDir, SPLIT_FILE)} does not record chunk ${k} of ${n}`,
    );
  return runs[k];
}
