import { readdirSync, statSync } from "fs";
import { basename, join } from "path";

import { stageMatch } from "../main/matchStore";
import type {
  FileStatus,
  MainToWorker,
  WorkerConfig,
  WorkerToMain,
} from "../shared/protocol";
import {
  type CheckpointRegistry,
  loadCheckpoints,
  saveCheckpoints,
} from "./checkpoints";
import { FilePipeline, type ParserLike } from "./pipeline";
import { type LogWatcher, startLogWatcher } from "./watcher";

export interface WorkerTransport {
  post(msg: WorkerToMain): void;
  onMessage(cb: (msg: MainToWorker) => void): void;
}

/** Segment quiet valve: a match segment is open but the file has produced no
 * new bytes for this long -> synthesize an aborted close for the recording
 * side. Watching is purely fs.watch event driven with zero polling, so when
 * no new combat events push WoW to flush after a match ends (the END is stuck
 * in the client buffer / the group disbands with no END / a new file leaves
 * the old segment dangling), the whole stop-recording chain freezes at hop 2
 * and the recording can only wait for the 40-minute safety valve (evidence
 * gathered 2026-08-02; the secondary root cause of "the match ended ages ago
 * and the recording will not stop" on a real machine). The threshold is far
 * larger than any normal in-match write gap (seconds during a fight, ~1
 * minute between shuffle rounds) and far smaller than the safety valve. It
 * only emits a signal and does not touch the parser: a late real END is still
 * stored normally, and the recorder idempotently absorbs the second close.
 * The startup catch-up reuses the same threshold, against the file's mtime,
 * as one of the two conditions for retiring a file that ends inside an open
 * segment (see configure()); that one does end the parser. */
const SEGMENT_QUIET_CLOSE_MS = 3 * 60_000;
const QUIET_CHECK_INTERVAL_MS = 30_000;

function mtimeOf(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/** The startup catch-up order: oldest modification first, so matches reach
 * the store in the order they were played. The raw names sort wrongly across
 * a year boundary (`WoWCombatLog-MMDDYY_HHMMSS.txt`: 123126 sorts after
 * 010127). A file that cannot be stat'ed sorts first; ties fall back to the
 * name. */
function startupOrder(
  logsDir: string,
  names: string[],
): { name: string; mtimeMs: number }[] {
  return names
    .map((name) => ({
      name,
      mtimeMs: mtimeOf(join(logsDir, name)) ?? -Infinity,
    }))
    .sort((a, b) =>
      a.mtimeMs !== b.mtimeMs
        ? a.mtimeMs - b.mtimeMs
        : a.name < b.name
          ? -1
          : a.name > b.name
            ? 1
            : 0,
    );
}

export function createWorkerRuntime(opts: {
  transport: WorkerTransport;
  watchFn?: typeof import("fs").watch;
  parserFactory?: () => ParserLike;
  fatal?: (msg: string) => void;
  /** Test-only overrides; never passed in production. */
  segmentQuietCloseMs?: number;
  quietCheckIntervalMs?: number;
}): { dispose(): void } {
  let watcher: LogWatcher | null = null;
  let pipelines = new Map<string, FilePipeline>();
  let registry: CheckpointRegistry = { files: {} };
  let config: WorkerConfig | null = null;
  const quietCloseMs = opts.segmentQuietCloseMs ?? SEGMENT_QUIET_CLOSE_MS;
  const quietCheckMs = opts.quietCheckIntervalMs ?? QUIET_CHECK_INTERVAL_MS;
  /** fileKey -> the last time new bytes were consumed. */
  const lastGrowthAt = new Map<string, number>();
  /** fileKeys for which a synthetic close has already been sent for the
   * current quiet period (cleared as soon as new bytes arrive, to avoid
   * sending it twice). */
  const quietClosed = new Set<string>();
  let quietTimer: ReturnType<typeof setInterval> | null = null;

  const post = opts.transport.post;
  const fatal =
    opts.fatal ??
    ((msg) => {
      console.error(msg);
      process.exit(1);
    });

  const fileStatuses = (): FileStatus[] => {
    if (!config) return [];
    const out: FileStatus[] = [];
    for (const [key, p] of pipelines) {
      let size = 0;
      try {
        size = statSync(join(config.logsDir, key)).size;
      } catch {
        /* gone */
      }
      out.push({
        fileKey: key,
        offset: p.currentOffset,
        size,
        quarantined: false,
      });
    }
    for (const q of config.quarantined)
      out.push({ fileKey: q, offset: 0, size: 0, quarantined: true });
    return out;
  };

  // Keep the most recent write separate from "current", which points to
  // whichever file the parser is processing (also during historical catch-up).
  const writeTimes = new Map<string, number>();
  let latestQuarantinedFile: string | undefined;
  const refreshQuarantineNotice = () => {
    let newest = Date.now() - quietCloseMs;
    let latest: string | undefined;
    for (const [name, mtime] of writeTimes) {
      if (mtime > newest) {
        newest = mtime;
        latest = name;
      } else if (mtime === newest) {
        latest = undefined; // No unique latest writer.
      }
    }
    latestQuarantinedFile =
      latest && config?.quarantined.includes(latest) ? latest : undefined;
  };

  const postStatus = (
    watching: boolean,
    current?: { fileKey: string; offset: number },
  ) => {
    post({
      type: "status",
      watching,
      logsDir: config?.logsDir ?? "",
      files: fileStatuses(),
      current,
      latestQuarantinedFile,
    });
  };

  // GH #149: a parsed match is written to the store's staging area here, in
  // the worker, and main is sent only its meta (`matchStaged`); main renames
  // the directory into place. Posting the document itself cost main a
  // structured clone plus a JSON.stringify of up to ~0.7 GB on its own
  // thread. Without a store root, or if staging throws, the old full-payload
  // message goes out instead, so a match is never dropped.
  const emitFromPipeline = (msg: WorkerToMain): void => {
    if (
      (msg.type === "match" || msg.type === "shuffle") &&
      config?.matchesDir
    ) {
      try {
        const staged = stageMatch(config.matchesDir, msg.payload, Date.now());
        if (staged)
          post({
            type: "matchStaged",
            fileKey: msg.fileKey,
            staged,
            ackId: msg.ackId,
          });
        // Nothing staged: the match is already on disk, so it is as good as
        // acknowledged.
        else pipelines.get(msg.fileKey)?.acknowledge(msg.ackId);
        return;
      } catch (e) {
        post({
          type: "diagnostic",
          fileKey: msg.fileKey,
          code: "stage-failed",
          detail: e instanceof Error ? e.message : String(e),
        });
      }
    }
    post(msg);
  };

  const pipelineFor = (fileKey: string): FilePipeline | null => {
    if (!config || config.quarantined.includes(fileKey)) return null;
    let p = pipelines.get(fileKey);
    if (!p) {
      p = new FilePipeline({
        fileKey,
        filePath: join(config.logsDir, fileKey),
        checkpoint: registry.files[fileKey] ?? null,
        emit: emitFromPipeline,
        parserFactory: opts.parserFactory,
      });
      pipelines.set(fileKey, p);
    }
    return p;
  };

  const flushFile = (fileKey: string): void => {
    const p = pipelineFor(fileKey);
    if (!p) return;
    postStatus(true, { fileKey, offset: p.currentOffset });
    const before = p.currentOffset;
    try {
      p.processFlush();
    } catch (e) {
      fatal(
        `[gladlog-worker] fatal parse error at ${fileKey}:${p.currentOffset}: ${e instanceof Error ? e.message : e}`,
      );
      return;
    }
    if (p.currentOffset !== before || !lastGrowthAt.has(fileKey)) {
      lastGrowthAt.set(fileKey, Date.now());
      quietClosed.delete(fileKey); // New bytes again: restart the quiet period
    }
    registry.files[fileKey] = p.checkpoint;
  };

  /** Segment quiet valve tick: see the SEGMENT_QUIET_CLOSE_MS comment. */
  const quietSweep = (): void => {
    if (latestQuarantinedFile) {
      refreshQuarantineNotice();
      if (!latestQuarantinedFile) postStatus(true);
    }
    const now = Date.now();
    for (const [key, p] of pipelines) {
      if (!p.hasOpenSegment) continue;
      if (quietClosed.has(key)) continue;
      const seen = lastGrowthAt.get(key);
      if (seen !== undefined && now - seen > quietCloseMs) {
        p.closeOpenSegment(); // Only emits the synthetic close signal; parser state untouched
        quietClosed.add(key);
      }
    }
  };

  const teardown = () => {
    watcher?.close();
    watcher = null;
    if (quietTimer) {
      clearInterval(quietTimer);
      quietTimer = null;
    }
    for (const p of pipelines.values()) p.closeOpenSegment();
    pipelines = new Map();
    lastGrowthAt.clear();
    quietClosed.clear();
  };

  const configure = (next: WorkerConfig): void => {
    teardown();
    config = next;
    writeTimes.clear();
    latestQuarantinedFile = undefined;
    registry = loadCheckpoints(next.checkpointsPath);
    let names: string[];
    try {
      names = readdirSync(next.logsDir).filter(
        (n) => n.includes("WoWCombatLog") && n.endsWith(".txt"),
      );
    } catch {
      post({
        type: "diagnostic",
        code: "LOGS_DIR_UNREADABLE",
        detail: next.logsDir,
      });
      postStatus(false);
      return;
    }
    const files = startupOrder(next.logsDir, names);
    if (next.quarantined.length) {
      for (const file of files) writeTimes.set(file.name, file.mtimeMs);
      refreshQuarantineNotice();
    }
    const newestMtimeMs = files.reduce(
      (m, f) => Math.max(m, f.mtimeMs),
      -Infinity,
    );
    for (const { name } of files) {
      const key = basename(name);
      flushFile(key);
      const p = pipelines.get(key);
      if (!p?.hasOpenSegment) continue;
      // A file that still ends inside an open segment after its catch-up is
      // retired when WoW will never write to it again (GH #211): it must be
      // quiet for the valve's own threshold *and* not be the most recently
      // modified log. Both are required -- two live clients can write two
      // files at once, and the newest file may simply be mid-match right
      // now. Judged by mtime, never by the MMDDYY in the name. Without this
      // the file's open segment (every round of a shuffle lobby) stayed in
      // its parser until teardown, and its checkpoint never got past it.
      const mtimeMs = mtimeOf(join(next.logsDir, key));
      if (mtimeMs === null || mtimeMs >= newestMtimeMs) continue;
      if (Date.now() - mtimeMs < quietCloseMs) continue;
      p.retire();
      registry.files[key] = p.checkpoint;
    }
    saveCheckpoints(next.checkpointsPath, registry);
    watcher = startLogWatcher({
      logsDir: next.logsDir,
      flushIntervalMs: next.flushIntervalMs,
      quietPeriodMs: next.quietPeriodMs,
      watchFn: opts.watchFn,
      onFlush: async (fileNames) => {
        if (next.quarantined.length) {
          for (const name of fileNames) {
            const mtime = mtimeOf(join(next.logsDir, name));
            if (mtime === null) writeTimes.delete(name);
            else writeTimes.set(name, mtime);
          }
          refreshQuarantineNotice();
        }
        for (const name of fileNames) flushFile(basename(name));
        if (config) saveCheckpoints(config.checkpointsPath, registry);
        postStatus(true);
      },
    });
    // Segment quiet valve: a permanent low-frequency timer independent of fs
    // events -- the watcher's own timer destroys itself once the dirty set is
    // empty, so it cannot be relied on; this needs its own heartbeat to act
    // in the quiet state where "no further events" ever arrive.
    quietTimer = setInterval(quietSweep, quietCheckMs);
    postStatus(true);
  };

  opts.transport.onMessage((msg) => {
    if (msg.type === "configure") configure(msg.config);
    else if (msg.type === "stored") {
      // An ack for a pipeline torn down since (reconfigure, or a previous
      // worker process) matches nothing: its checkpoint was persisted capped,
      // so that match is simply replayed and deduped.
      const p = pipelines.get(msg.fileKey);
      if (!config || !p?.acknowledge(msg.ackId)) return;
      registry.files[msg.fileKey] = p.checkpoint;
      saveCheckpoints(config.checkpointsPath, registry);
    }
  });

  return { dispose: teardown };
}
