import { Worker } from "node:worker_threads";

import type { FactsProducer } from "../shared/matchFacts";
import { mainEntryScript } from "./mainEntryScript";
import { factsNeeded, noteFactsFailure } from "./matchFactsFile";

const BUILD_TIMEOUT_MS = 180_000;
/** Between two builds, so a long queue (an update, an import) leaves the
 * machine room. A match just stored ends the rest. */
const REST_MS = 1_000;
/** A round whose end was never logged must not hold the work back for good. */
const ARENA_MAX_MS = 45 * 60_000;

export type FactsRun = (
  dir: string,
  producer: FactsProducer,
  /** Aborted: end the build; its result no longer matters. */
  signal: AbortSignal,
) => Promise<{ ok: true } | { ok: false; reason: string }>;

const runWorker: FactsRun = (dir, producer, signal) =>
  new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(
        mainEntryScript(import.meta.dirname, "matchFactsWorker.js"),
        {
          workerData: { dir, producer },
          resourceLimits: { maxOldGenerationSizeMb: 2048 },
        },
      );
    } catch (e) {
      resolve({ ok: false, reason: String(e) });
      return;
    }
    let settled = false;
    const finish = (r: Awaited<ReturnType<FactsRun>>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // the next build starts only once this thread's memory is back
      void worker
        .terminate()
        .catch(() => undefined)
        .then(() => resolve(r));
    };
    const timer = setTimeout(
      () => finish({ ok: false, reason: "timed out" }),
      BUILD_TIMEOUT_MS,
    );
    signal.addEventListener(
      "abort",
      () => finish({ ok: false, reason: "interrupted" }),
      { once: true },
    );
    worker.once("message", finish);
    worker.once("error", (e: Error) =>
      finish({ ok: false, reason: e.message }),
    );
    worker.once("exit", (code) =>
      finish({ ok: false, reason: `worker exited (${code})` }),
    );
  });

/**
 * Keeps every stored match's facts file current: a new match is built when it
 * lands, and after an update the library is rebuilt in the background, newest
 * first. One match at a time, and none while the player is in an arena: a
 * build under way when one starts is ended and done again later. Nothing runs
 * before the first `refresh()`.
 */
export function createMatchFactsService(deps: {
  producer: FactsProducer;
  /** Ids of every stored match, newest first. */
  ids: () => string[];
  dirOf: (id: string) => string | null;
  log: (line: string) => void;
  run?: FactsRun;
  restMs?: number;
}) {
  const run = deps.run ?? runWorker;
  const restMs = deps.restMs ?? REST_MS;
  const fresh: string[] = [];
  let old: string[] = [];
  let arenaUntil = 0;
  let started = false;
  let stopped = false;
  let running: AbortController | null = null;
  let working: Promise<void> | null = null;
  let wake: (() => void) | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wake = null;
        resolve();
      }
      wake = done;
    });

  async function build(id: string): Promise<"current" | "built" | "not"> {
    const dir = deps.dirOf(id);
    if (!dir || !factsNeeded(dir, deps.producer)) return "current";
    const mine = (running = new AbortController());
    const r = await run(dir, deps.producer, mine.signal);
    running = null;
    if (r.ok) return "built";
    if (mine.signal.aborted) fresh.push(id);
    else {
      deps.log(`[matchFacts] ${id}: ${r.reason}`);
      noteFactsFailure(dir, deps.producer, r.reason);
    }
    return "not";
  }

  async function work(): Promise<void> {
    let built = 0;
    while (!stopped) {
      const wait = arenaUntil - Date.now();
      if (wait > 0) {
        await sleep(wait);
        continue;
      }
      // the latest stored first: it is the one just played
      const id = fresh.pop() ?? old.shift();
      if (id === undefined) break;
      try {
        const outcome = await build(id);
        if (outcome === "built") built++;
        if (outcome === "current")
          // most of a library is: let the app in between checks
          await new Promise((resolve) => setImmediate(resolve));
        else if (!stopped) await sleep(restMs);
      } catch (e) {
        deps.log(`[matchFacts] ${id}: ${String(e)}`);
      }
    }
    if (built > 1) deps.log(`[matchFacts] built ${built} matches`);
  }

  function kick(): void {
    if (working || stopped || !started) return;
    working = work().finally(() => {
      working = null;
      if (fresh.length > 0 || old.length > 0) kick();
    });
  }

  return {
    /** A match has just been stored. */
    add(id: string): void {
      if (!fresh.includes(id)) fresh.push(id);
      wake?.();
      kick();
    },
    /** Go through the library for matches another version built, or none. */
    refresh(): void {
      started = true;
      old = [...deps.ids()];
      kick();
    },
    /** The log says an arena round or match began (true) or ended. A log that
     * stalls for minutes mid-match is reported as ended and not as begun
     * again: builds may then run during the rest of it. */
    inArena(now: boolean): void {
      arenaUntil = now ? Date.now() + ARENA_MAX_MS : 0;
      if (now) running?.abort();
      else wake?.();
    },
    stop(): void {
      stopped = true;
      running?.abort();
      wake?.();
    },
    /** Settles when nothing is left to do. */
    idle: (): Promise<void> => working ?? Promise.resolve(),
  };
}

export type MatchFactsService = ReturnType<typeof createMatchFactsService>;
