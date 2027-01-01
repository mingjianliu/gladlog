import { type ChildProcess, execFile } from "node:child_process";
import { join } from "node:path";

/**
 * Killing a local AI CLI with everything it started. What gladlog spawns is
 * often only a launcher (npm's `.cmd` shim, a node wrapper): the process that
 * talks to the model, and is paid for, is its child or grandchild.
 *
 *  - macOS / Linux: the call is spawned as the leader of its own process
 *    group, and the group is killed.
 *  - Windows: `taskkill /T /F` from the launcher down.
 *
 * Never another process: a kill is sent only while we hold the live handle of
 * the launcher. Until its exit is collected the system gives its number to
 * nobody else; afterwards the number, and the group's, means nothing. So
 * there is no retry by number either. Whether the call is over is not asked
 * here: the caller sees it in the child's `close` event (it exited, and nobody
 * holds its pipes any more) and in `leftWorkerBehind`.
 */
export const treeSpawnOptions = (
  platform: NodeJS.Platform = process.platform,
): { detached?: true } => (platform === "win32" ? {} : { detached: true });

export interface ITreeOs {
  platform: NodeJS.Platform;
  /** process.kill: throws ESRCH when nothing with that id is left. */
  signal(pid: number, sig: NodeJS.Signals | 0): void;
  /** Resolves with what went wrong, null when nothing did. */
  taskkill(pid: number): Promise<string | null>;
}

const realOs: ITreeOs = {
  platform: process.platform,
  signal: (pid, sig) => void process.kill(pid, sig),
  taskkill: (pid) =>
    new Promise((res) =>
      execFile(
        // not from PATH: a cut-down one may lack System32
        join(process.env.SystemRoot ?? "C:\\Windows", "System32/taskkill.exe"),
        ["/pid", String(pid), "/T", "/F"],
        { windowsHide: true },
        (err) => res(err && err.message),
      ),
    ),
};

type Launcher = Pick<ChildProcess, "pid" | "exitCode" | "signalCode">;

/** Sends one kill to the launcher and all it started, if the launcher has not
 * exited; else does nothing. A failure is logged, not retried. */
export function killProcessTree(child: Launcher, os: ITreeOs = realOs): void {
  const { pid } = child;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null)
    return;
  const failed = (why: unknown) =>
    console.warn(`[ai] could not kill the process tree of ${pid}: ${why}`);
  if (os.platform === "win32") {
    void os.taskkill(pid).then((why) => why !== null && failed(why));
    return;
  }
  try {
    os.signal(-pid, "SIGKILL");
  } catch (e) {
    failed(e);
  }
}

/** Has the launcher, which exited, left a process of its group behind? Ask at
 * its exit, and again only while the answer was yes: the group keeps its number
 * as long as a member is left. Only asks (signal 0): never use it to decide a
 * kill. Windows has no such question: false. */
export function leftWorkerBehind(
  child: Pick<ChildProcess, "pid">,
  os: ITreeOs = realOs,
): boolean {
  if (os.platform === "win32" || child.pid === undefined) return false;
  try {
    os.signal(-child.pid, 0);
    return true;
  } catch (e) {
    // EPERM: something is there
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
