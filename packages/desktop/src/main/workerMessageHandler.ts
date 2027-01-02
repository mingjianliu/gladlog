import type { LogsStatusSnapshot } from "../preload/api";
import type { WorkerToMain } from "../shared/protocol";
import type { MatchStore, StoredMatchMeta } from "./matchStore";
import type { RecorderService } from "./recorder";

/**
 * worker → main message routing, extracted from index.ts to make it testable
 * (2026-08-01, auto-analysis of new matches): the only branch with product
 * meaning is the matchStored event emitted after a match/shuffle is stored
 * successfully — it must carry `live: true`, which is the renderer's only
 * signal for telling live matches from historical imports in the autoAnalyze
 * queue. The import path (importLogs.ts) uses its own emit and never goes
 * through this function, so it naturally lacks `live` and needs no extra check
 * here.
 */
interface WorkerMessageHandlerDeps {
  store: Pick<MatchStore, "store" | "commitStaged">;
  recorder: Pick<
    RecorderService,
    "associate" | "onSegmentOpen" | "onSegmentClose"
  > | null;
  emit: (channel: string, payload: unknown) => void;
  setStatus: (s: LogsStatusSnapshot) => void;
  logWarn: (msg: string) => void;
  /** Tell the worker a match it sent is on disk (MainToWorker `stored`). */
  ack: (fileKey: string, ackId: string) => void;
  /** A round or match is being played (background work waits), or is over. */
  inArena?: (now: boolean) => void;
}

export function createWorkerMessageHandler(
  deps: WorkerMessageHandlerDeps,
): (msg: WorkerToMain) => void {
  return (msg: WorkerToMain): void => {
    if (
      msg.type === "match" ||
      msg.type === "shuffle" ||
      msg.type === "matchStaged"
    ) {
      const r =
        msg.type === "matchStaged"
          ? deps.store.commitStaged(msg.staged)
          : deps.store.store(msg.payload);
      // On disk now (stored, or already there and deduped): the worker may
      // persist a checkpoint past this match. A store that throws sends no
      // ack, so the match is replayed after a restart instead of lost.
      deps.ack(msg.fileKey, msg.ackId);
      if (r.stored && r.meta) announceStored(deps, r.meta);
    } else if (msg.type === "segmentOpen") {
      deps.inArena?.(true);
      deps.recorder?.onSegmentOpen({
        startTime: msg.startTime,
        bracket: msg.bracket,
        fileKey: msg.fileKey,
      });
    } else if (msg.type === "segmentClose") {
      deps.inArena?.(false);
      deps.recorder?.onSegmentClose({
        endTime: msg.endTime,
        aborted: msg.aborted,
        fileKey: msg.fileKey,
      });
    } else if (msg.type === "status") {
      const status: LogsStatusSnapshot = {
        watching: msg.watching,
        logsDir: msg.logsDir,
        files: msg.files,
        latestQuarantinedFile: msg.latestQuarantinedFile,
      };
      deps.setStatus(status);
      deps.emit("gladlog:logs:statusChanged", status);
    } else if (msg.type === "diagnostic") {
      const entry = {
        fileKey: msg.fileKey,
        code: msg.code,
        detail: msg.detail,
        at: Date.now(),
      };
      deps.logWarn(`[worker diagnostic] ${JSON.stringify(entry)}`);
      deps.emit("gladlog:logs:diagnostic", entry);
    }
  };
}

/** What follows a match landing in the store: its recording is linked and
 * the renderer hears of it as a live match. */
function announceStored(
  deps: {
    recorder: Pick<RecorderService, "associate"> | null;
    emit: (channel: string, payload: unknown) => void;
  },
  meta: StoredMatchMeta,
): void {
  deps.recorder?.associate(meta);
  const live: StoredMatchMeta & { live: true } = { ...meta, live: true };
  deps.emit("gladlog:logs:matchStored", live);
}

/**
 * Commit the matches a previous run staged and died before committing (GH
 * #214), exactly as the handler above commits a live `matchStaged`: stored,
 * its recording linked, announced. Before this they were deleted at start
 * and the worker read them again from the log -- which loses the match when
 * the log no longer holds it -- so the same consumers must hear of them now
 * that the replay finds them already stored. There is no worker to ack: the
 * worker's replay dedups against the stored match by itself.
 *
 * Run it once the recorder exists and before the log worker starts. One
 * match failing (a rename Windows refuses) is logged and left for the next
 * start; the others still go through. Returns how many were stored.
 */
export function recoverStagedMatches(deps: {
  store: Pick<MatchStore, "takeStagedLeftBehind" | "commitStaged">;
  recorder: Pick<RecorderService, "associate"> | null;
  emit: (channel: string, payload: unknown) => void;
  logWarn: (msg: string) => void;
}): number {
  let stored = 0;
  for (const staged of deps.store.takeStagedLeftBehind()) {
    try {
      const r = deps.store.commitStaged(staged, { recovered: true });
      if (r.stored && r.meta) {
        stored++;
        announceStored(deps, r.meta);
      }
    } catch (e) {
      deps.logWarn(
        `[matchStore] staged match ${staged.id} not recovered: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return stored;
}
