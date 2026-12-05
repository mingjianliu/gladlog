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
import { deserialize } from "node:v8";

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
 * one) and a part of a scan this walk did not run are not its own. The resume
 * manifest is named here too; `removeWalk` takes it only when it names the
 * walk being removed. */
export function isWalkFile(
  name: string,
  chunks: number,
  scans: readonly string[],
): boolean {
  if (name === WALK_FILE || name === SPLIT_FILE || isResumeFile(name))
    return true;
  const m = /^w(0|[1-9]\d*)\.bin(?:\.tmp|\.([^.]+)\.\d+)?$/.exec(name);
  if (m === null || Number(m[1]) >= chunks) return false;
  return m[2] === undefined || scans.includes(m[2]);
}

const isResumeFile = (name: string): boolean =>
  name === RESUME_FILE || name === `${RESUME_FILE}.tmp`;

/** a name any walk could have written, whatever its chunks and scans: what a
 * walk directory of this runner's own naming (`resumableWalkDir`) may hold
 * before it is cleared for another walk */
export const isAnyWalkFile = (name: string): boolean =>
  name === WALK_FILE ||
  name === SPLIT_FILE ||
  isResumeFile(name) ||
  /^w(0|[1-9]\d*)\.bin(?:\.tmp|\.[^.]+\.\d+)?$/.test(name);

/** chunk `k`'s state, written whole or not at all: a worker killed while
 * writing it leaves no state file (T518: a resume reads only whole ones) */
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

/** what binds a chunk's state to its own run of the split: a state is only
 * kept for the run it was walked over */
export const sliceKey = (run: readonly IContextFile[]): string =>
  createHash("sha256").update(JSON.stringify(run)).digest("hex");

/** the chunks of a recorded split a rerun keeps: a state file that reads,
 * was walked over that chunk's own run (`sliceKey`) and has every part it
 * counts for every scan of the walk. Anything short of that is walked again
 * (codex 85-tk-L5-T518-1 #9, #10). */
export function resumableChunks(
  walkDir: string,
  split: readonly IContextFile[][],
  scans: readonly string[],
): number[] {
  const out: number[] = [];
  split.forEach((run, k) => {
    const path = chunkStatePath(walkDir, k);
    try {
      const state = deserialize(readFileSync(path)) as {
        parts?: unknown;
        slice?: unknown;
      };
      if (state.slice !== sliceKey(run) || !Number.isInteger(state.parts))
        return;
      for (const scan of scans)
        for (let i = 0; i < (state.parts as number); i++)
          if (!existsSync(`${path}.${scan}.${i}`)) return;
      out.push(k);
    } catch {
      // no state, or one that does not read: walked again
    }
  });
  return out;
}

/** what a chunk about to be walked (again) left: its state, a half-written
 * one and the parts it flushed (every attempt writes them all from part 0) */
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
 * the whole working tree against it (asked from the top of the tree, so no
 * `diff.relative` narrows it) and every untracked file under `packages/` that
 * is not ignored (a walk's or a stage's own directory, and logs, left out: a
 * run inside the tree would otherwise change the identity it is resumed by).
 * Null when git cannot say (no repository, no git): such a walk is never
 * resumed. Chunk states of other code would join into a report no code
 * makes, so a resume asks for the same identity (`--join-from` does not: it
 * reruns the report writer on a finished walk). */
export function codeIdentity(dir: string): string | null {
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", ["-C", cwd, ...args], {
      encoding: "buffer",
      maxBuffer: 1 << 30,
    });
    return r.error || r.status !== 0 || !r.stdout ? null : r.stdout;
  };
  const top = git(dir, "rev-parse", "--show-toplevel");
  if (top === null) return null;
  const root = top.toString().trim();
  const head = git(root, "rev-parse", "HEAD");
  const diff = git(
    root,
    "diff",
    "HEAD",
    "--binary",
    "--no-ext-diff",
    "--no-textconv",
  );
  const untracked = git(
    root,
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    "packages",
  );
  if (head === null || diff === null || untracked === null) return null;
  const h = createHash("sha256");
  h.update(diff);
  const names = untracked
    .toString()
    .split("\0")
    .filter(
      (n) =>
        n &&
        !n.endsWith(".log") &&
        !n.split("/").some((seg) => seg.startsWith(".verify-")),
    )
    .sort();
  for (const name of names) {
    h.update(`\0${name}\0`);
    try {
      h.update(readFileSync(nodePath.join(root, name)));
    } catch {
      return null;
    }
  }
  return `${head.toString().trim()}+${h.digest("hex")}`;
}

/** what a walk has to match to be resumed: its manifest (`walk.json`'s
 * text), the code it runs and, for a capture with no hash of its own, the
 * contents of the contexts it reads */
export interface IResumeKey {
  walk: string;
  code: string;
  inputs: string;
}

/** recorded before the walk's first chunk, after its split */
export function writeResume(walkDir: string, key: IResumeKey): void {
  const path = nodePath.join(walkDir, RESUME_FILE);
  writeFileSync(`${path}.tmp`, JSON.stringify(key));
  renameSync(`${path}.tmp`, path);
}

/** the walk text a directory's resume manifest names, if it reads */
function resumeWalkOf(path: string): string | undefined {
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as { walk?: unknown };
    return typeof kept.walk === "string" ? kept.walk : undefined;
  } catch {
    return undefined;
  }
}

/** the split of the walk recorded in `walkDir` that a rerun can resume: when
 * the directory holds this walk (the same `key`) and its split cuts exactly
 * `selected`, in walk order, into `chunks` runs; undefined when it holds
 * anything else or nothing, and always when there is no key */
export function resumableSplit(
  walkDir: string,
  key: IResumeKey | null,
  chunks: number,
  selected: readonly IContextFile[],
): IContextFile[][] | undefined {
  if (key === null) return undefined;
  try {
    const kept = JSON.parse(
      readFileSync(nodePath.join(walkDir, RESUME_FILE), "utf8"),
    ) as Partial<IResumeKey>;
    if (
      kept.walk !== key.walk ||
      kept.code !== key.code ||
      kept.inputs !== key.inputs
    )
      return undefined;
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
 * stays, and so does the directory. A resume manifest goes only when it
 * names this walk (`walk`): another tool's `resume.json` is not the walk's
 * (codex 85-tk-L5-T518-1 #7). True when the directory is gone. */
export function removeWalk(
  dir: string,
  chunks: number,
  scans: readonly string[],
  walk?: string,
): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return true;
  }
  for (const e of entries) {
    if (!e.isFile() || !isWalkFile(e.name, chunks, scans)) continue;
    const path = nodePath.join(dir, e.name);
    if (
      isResumeFile(e.name) &&
      (walk === undefined || resumeWalkOf(path) !== walk)
    )
      continue;
    rmSync(path, { force: true });
  }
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
