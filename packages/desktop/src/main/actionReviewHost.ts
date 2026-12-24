import { Worker } from "node:worker_threads";

import type { ActionReview } from "@gladlog/analysis";

import type { ActionReviewRequest } from "./actionReviewArchive";
import { mainEntryScript } from "./mainEntryScript";

const MAX_PENDING = 4;
const REVIEW_TIMEOUT_MS = 90_000;

type RunWorker = (archiveDir: string, request: ActionReviewRequest) => Promise<ActionReview | null>;

const runWorker: RunWorker = (archiveDir, request) => new Promise((resolve, reject) => {
  let worker: Worker;
  try {
    worker = new Worker(mainEntryScript(import.meta.dirname, "actionReviewWorker.js"), {
      workerData: { archiveDir, request },
      // The capture parser rebuilds the whole shuffle before selecting a
      // round. A six-round archive exhausted 768 MiB during parsing.
      // Only one review runs at a time and termination precedes the next.
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    });
  } catch {
    reject(new Error("Action review worker unavailable"));
    return;
  }
  let settled = false;
  const finish = (review?: ActionReview | null, exited = false) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    const complete = () => {
      if (review === undefined) reject(new Error("Action review worker failed or timed out"));
      else resolve(review);
    };
    if (exited) complete();
    else void worker.terminate().catch(() => undefined).then(complete);
  };
  const timer = setTimeout(() => finish(), REVIEW_TIMEOUT_MS);
  worker.once("message", (review: ActionReview | null) => finish(review));
  worker.once("error", () => finish());
  worker.once("exit", () => finish(undefined, true));
});

function isId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

/** Share identical requests and serialize the bounded set of distinct archive reads. */
export function createActionReviewReader(
  dirOf: (storageId: string) => string | null,
  run = runWorker,
) {
  const pending = new Map<string, Promise<ActionReview | null>>();
  let tail: Promise<unknown> = Promise.resolve();
  return (storageId: unknown, roundId: unknown, startMs: unknown): Promise<ActionReview | null> => {
    if (!isId(storageId) || !isId(roundId) || typeof startMs !== "number" ||
        !Number.isSafeInteger(startMs) || startMs <= 0) return Promise.resolve(null);
    const key = JSON.stringify([storageId, roundId, startMs]);
    const running = pending.get(key);
    if (running) return running;
    if (pending.size >= MAX_PENDING) return Promise.reject(new Error("Action review queue full"));
    const result = tail.then(() => {
      const archiveDir = dirOf(storageId);
      return archiveDir ? run(archiveDir, { storageId, roundId, startMs }) : null;
    });
    pending.set(key, result);
    const release = () => { pending.delete(key); };
    tail = result.then(release, release);
    return result;
  };
}
