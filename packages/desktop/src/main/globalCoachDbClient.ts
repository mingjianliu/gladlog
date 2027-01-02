import { statSync } from "node:fs";
import { join } from "node:path";

import type {
  CoachCoverage,
  CoachLedger,
  CoachMoment,
  CoachMomentDetail,
} from "../shared/globalCoach";
import type { FactsSource } from "./globalCoachDb";
import { FACTS_META_FILE } from "./matchFactsFile";

export type DbRequest = { id: number } & (
  | {
      op: "open";
      matchesDir: string;
      sources: FactsSource[];
      ledger: CoachLedger;
    }
  | { op: "query" | "moments"; sql: string }
  | {
      op: "details";
      dirs: Record<string, string>;
      ledger: CoachLedger;
      moments: CoachMoment[];
    }
);
export type DbReply = { id: number } & (
  | { value: unknown }
  | { error: string }
);

/** The process that holds the tables (globalCoachDbProcess.ts). */
export interface CoachDbProcess {
  onMessage(f: (m: DbReply) => void): void;
  /** It ended, by itself or through `kill`. */
  onExit(f: () => void): void;
  postMessage(m: DbRequest): void;
  kill(): void;
}

type OpenInput = {
  matchesDir: string;
  sources: FactsSource[];
  ledger: CoachLedger;
};
type Opened = { ledger: CoachLedger; coverage: CoachCoverage; schema: string };
export type QueryResult = {
  columns: string[];
  rows: unknown[][];
  total: number;
};

const QUERY_MS = 20_000;
/** A whole library is about ten seconds. */
const OPEN_MS = 120_000;
/** The tables take up to 830 MB (30 matches, every table): given back soon. */
const IDLE_MS = 3 * 60_000;

/** The coach's database, in a process of its own: a query that runs for ever
 * (two big tables joined without a condition) sits inside SQLite, where
 * ending a thread does not reach it; a process can be killed. */
export function createCoachDbClient(o: {
  spawn: () => CoachDbProcess;
  queryMs?: number;
  idleMs?: number;
}) {
  const queryMs = o.queryMs ?? QUERY_MS;
  const idleMs = o.idleMs ?? IDLE_MS;

  let worker: CoachDbProcess | null = null;
  /** The process `last` was opened in: `details` may have started another. */
  let home: CoachDbProcess | null = null;
  let nextId = 1;
  let stopped = false;
  let waiting: {
    id: number;
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
  } | null = null;
  let last: { input: OpenInput; key: string; opened: Opened } | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  /** One request at a time. */
  let queue: Promise<unknown> = Promise.resolve();

  const end = (why: string) => {
    clearTimeout(idle);
    const gone = worker;
    worker = null;
    const w = waiting;
    waiting = null;
    gone?.kill();
    w?.reject(new Error(why));
  };

  const ask = async (
    m: DbRequest extends infer T ? (T extends unknown ? Omit<T, "id"> : never) : never,
    limit: number,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    signal?.throwIfAborted();
    // what was still in the queue must not start a process again
    if (stopped) throw new Error("stopped");
    clearTimeout(idle);
    if (!worker) {
      const mine = (worker = o.spawn());
      mine.onMessage((reply) => {
        if (worker !== mine || waiting?.id !== reply.id) return;
        const w = waiting;
        waiting = null;
        if ("error" in reply) w.reject(new Error(reply.error));
        else w.resolve(reply.value);
      });
      mine.onExit(() => {
        if (worker === mine) end("the database stopped: read less at once");
      });
    }
    const id = nextId++;
    const target = worker;
    const answer = new Promise<unknown>((resolve, reject) => {
      waiting = { id, resolve, reject };
    });
    const timer = setTimeout(() => end("query took too long"), limit);
    const stop = () => waiting?.id === id && end("stopped");
    signal?.addEventListener("abort", stop, { once: true });
    target.postMessage({ ...m, id } as DbRequest);
    try {
      return await answer;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (worker) {
        idle = setTimeout(() => end("idle"), idleMs);
        idle.unref?.();
      }
    }
  };

  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = queue.then(work, work);
    queue = mine.catch(() => undefined);
    return mine;
  };

  /** Changes when a match joins or leaves, or its facts were rebuilt. */
  const keyOf = (i: OpenInput) =>
    i.sources
      .map((s) => {
        let at = 0;
        try {
          at = statSync(join(s.dir, FACTS_META_FILE)).mtimeMs;
        } catch {
          /* no facts yet */
        }
        return `${s.matchId}#${s.roundIndex ?? ""}@${at}`;
      })
      .join("|");

  const openNow = async (
    input: OpenInput,
    key: string,
    signal?: AbortSignal,
  ) => {
    home = null;
    const opened = (await ask(
      { op: "open", ...input },
      OPEN_MS,
      signal,
    )) as Opened;
    home = worker;
    // reopened with the numbers it gave out, so that they stay the same
    last = { input: { ...input, ledger: opened.ledger }, key, opened };
    return opened;
  };
  const read = (op: "query" | "moments", sql: string, signal?: AbortSignal) =>
    inTurn(async () => {
      signal?.throwIfAborted();
      if (!last) throw new Error("no database is open");
      if (!worker || worker !== home)
        await openNow(last.input, last.key, signal);
      return ask({ op, sql }, queryMs, signal);
    });

  // An aborted `signal` ends the process, and with it a query that runs on.
  return {
    open: (input: OpenInput, signal?: AbortSignal): Promise<Opened> =>
      inTurn(async () => {
        const key = keyOf(input);
        // the ledger may be another conversation's: same numbers or reopen
        if (
          last?.key === key &&
          JSON.stringify(last.opened.ledger) === JSON.stringify(input.ledger)
        )
          return last.opened;
        last = null;
        return openNow(input, key, signal);
      }),
    query: (sql: string, signal?: AbortSignal) =>
      read("query", sql, signal) as Promise<QueryResult>,
    moments: (sql: string, signal?: AbortSignal) =>
      read("moments", sql, signal) as Promise<{
        moments: CoachMoment[];
        dropped: number;
      }>,
    /** What happened around moments of an answer. Reads the files, not the
     * open database. */
    details: (i: {
      dirs: Record<string, string>;
      ledger: CoachLedger;
      moments: CoachMoment[];
    }) =>
      inTurn(() => ask({ op: "details", ...i }, OPEN_MS)) as Promise<
        (CoachMomentDetail | null)[]
      >,
    /** For good: the app is closing. */
    stop: () => {
      stopped = true;
      end("stopped");
    },
  };
}

export type CoachDbClient = ReturnType<typeof createCoachDbClient>;
