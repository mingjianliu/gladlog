/**
 * Streaming combat-log simulator (GH #151, pipeline T579): replays a
 * generated arena session the way a running client writes it, against the
 * real log worker, and compares what ends up in the store with a single
 * uninterrupted read of the same files.
 *
 * What it drives is the product's own chain, nothing re-implemented:
 * `createWorkerRuntime` (watcher -> tail reader -> FilePipeline -> stageMatch)
 * on the worker side, `MatchStore` + `createWorkerMessageHandler` on main's.
 * The simulator only decides WHEN things happen. From one seed it interleaves:
 *
 *  - appends of arbitrary byte length (a cut can fall inside a line, between
 *    `\r` and `\n`, inside a multi-byte character);
 *  - fs.watch events, some of them dropped (the OS coalesces them);
 *  - timer ticks, which are what make the watcher flush;
 *  - main handling the worker's messages late (acks arrive after more of the
 *    file was read);
 *  - a crash (main never handles what the worker posted) and a clean restart,
 *    each followed by the next start's catch-up;
 *  - the client moving on to a new log file, possibly leaving the old one
 *    inside an unfinished match, and the old file ageing past the quiet
 *    threshold so a later start retires it.
 *
 * The oracle is the product too: a fresh store and one start over the final
 * files with a live main. `runScenario` returns both sides; the test asserts
 * they agree (logStream.race.test.ts).
 *
 * Time: the caller installs vitest's fake timers; the simulator advances
 * them. The runtime compares file mtimes with that clock (its quiet
 * threshold), so every write here stamps the file with the simulated "now"
 * -- left to the real clock, the two drift apart by 120 ms per tick and after
 * a few hundred scenarios a file still being written looks minutes old.
 */
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { vi } from "vitest";

import { MatchStore } from "../../src/main/matchStore";
import { createWorkerMessageHandler } from "../../src/main/workerMessageHandler";
import type { MainToWorker, WorkerToMain } from "../../src/shared/protocol";
import {
  createWorkerRuntime,
  type WorkerTransport,
} from "../../src/worker/runtime";

/** Deterministic PRNG (mulberry32): one seed = one scenario, replayable. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The unit name carries multi-byte characters on purpose: a chunk boundary
// may fall inside one.
const CAST =
  'SPELL_CAST_SUCCESS,Player-1-A,"Alice-主宰之剑",0x512,0x80000000,0000000000000000,nil,0x80000000,0x80000000,2983,"Sprint",0x1,Player-1-A,0000000000000000,100,100,0,0,0,0,0,0,3,10,10,0,1.00,-1.00,0,1.0,70';

const stamp = (s: number): string => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `6/30/2026 ${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}.000`;
};

type Item = { kind: "match" | "shuffle"; lines: string[]; closed: boolean };

/** One arena item starting at second `t0`: a 3v3 match, or a six-round
 * shuffle lobby. `closed: false` leaves off the END (the client died, or
 * the session moved on). Returns the item and the second it ends at. */
function makeItem(
  rnd: () => number,
  t0: number,
  closed: boolean,
): { item: Item; t: number } {
  const lines: string[] = [];
  let t = t0;
  const casts = () => {
    const n = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) lines.push(`${stamp(++t)}  ${CAST}`);
  };
  if (rnd() < 0.3) {
    for (let r = 0; r < 6; r++) {
      lines.push(
        `${stamp(++t)}  ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0`,
      );
      casts();
      t += 20;
    }
    if (closed) lines.push(`${stamp(++t)}  ARENA_MATCH_END,1,30,1500,1501`);
    return { item: { kind: "shuffle", lines, closed }, t: t + 30 };
  }
  lines.push(`${stamp(++t)}  ARENA_MATCH_START,1825,41,3v3,1`);
  casts();
  if (closed) lines.push(`${stamp(++t)}  ARENA_MATCH_END,1,30,1500,1501`);
  return { item: { kind: "match", lines, closed }, t: t + 30 };
}

export type SessionFile = { name: string; bytes: Buffer };

/**
 * A session of one or two log files. Only the last item of a file may be
 * left open, and the last file may also end in half a line (the client is
 * still writing). Line endings are per file: CRLF as WoW writes them, or LF.
 */
export function generateSession(rnd: () => number): SessionFile[] {
  const fileCount = rnd() < 0.5 ? 1 : 2;
  const files: SessionFile[] = [];
  let t = 3600;
  for (let f = 0; f < fileCount; f++) {
    const last = f === fileCount - 1;
    const n = 1 + Math.floor(rnd() * 4);
    const items: Item[] = [];
    for (let i = 0; i < n; i++) {
      const closed = i < n - 1 || rnd() < 0.6;
      const made = makeItem(rnd, t, closed);
      items.push(made.item);
      t = made.t;
    }
    const eol = rnd() < 0.7 ? "\r\n" : "\n";
    let text =
      `${stamp(t - 1)}  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,12.1.7,PROJECT_ID,1${eol}` +
      items.flatMap((it) => it.lines).join(eol) +
      eol;
    if (last && rnd() < 0.3) text += `${stamp(t)}  SPELL_CAST_SUCC`;
    files.push({
      // The digits only make the names differ; the runtime orders by mtime.
      name: `WoWCombatLog-0630${26 + f}_0${f}0000.txt`,
      bytes: Buffer.from(text, "utf-8"),
    });
    t += 600;
  }
  return files;
}

type World = {
  root: string;
  logsDir: string;
  config: {
    logsDir: string;
    checkpointsPath: string;
    matchesDir: string;
    quarantined: string[];
    flushIntervalMs: number;
    quietPeriodMs: number;
  };
};

function newWorld(tag: string): World {
  const root = mkdtempSync(join(tmpdir(), `gl-sim-${tag}-`));
  const logsDir = join(root, "Logs");
  mkdirSync(logsDir);
  return {
    root,
    logsDir,
    config: {
      logsDir,
      checkpointsPath: join(root, "cp.json"),
      matchesDir: join(root, "matches"),
      quarantined: [],
      flushIntervalMs: 50,
      quietPeriodMs: 100,
    },
  };
}

/** One running app: main's store and handler, the worker runtime, and the
 * messages the worker posted that main has not handled yet. */
class App {
  readonly store: MatchStore;
  private readonly inbox: WorkerToMain[] = [];
  private deliver: ((m: MainToWorker) => void) | null = null;
  private fsCb: ((ev: string, f: string) => void) | null = null;
  private readonly rt: { dispose(): void };
  private readonly handle: (m: WorkerToMain) => void;
  /** matchStaged messages this start posted. */
  staged = 0;

  constructor(
    w: World,
    private readonly notified: string[],
  ) {
    this.store = new MatchStore(w.config.matchesDir);
    this.store.init();
    this.handle = createWorkerMessageHandler({
      store: this.store,
      recorder: null,
      emit: (ch, payload) => {
        if (ch === "gladlog:logs:matchStored")
          this.notified.push((payload as { id: string }).id);
      },
      setStatus: () => {},
      logWarn: () => {},
      ack: (fileKey, ackId) =>
        this.deliver!({ type: "stored", fileKey, ackId }),
    });
    const transport: WorkerTransport = {
      post: (m) => {
        if (m.type === "matchStaged") this.staged++;
        this.inbox.push(m);
      },
      onMessage: (cb) => {
        this.deliver = cb;
      },
    };
    this.rt = createWorkerRuntime({
      transport,
      watchFn: ((_dir: string, cb: (ev: string, f: string) => void) => {
        this.fsCb = cb;
        return { close() {} };
      }) as unknown as typeof import("fs").watch,
    });
    this.deliver!({ type: "configure", config: w.config });
  }

  fileEvent(name: string): void {
    this.fsCb?.("change", name);
  }
  /** Main handles everything the worker has posted so far, in order. */
  drain(): void {
    for (const m of this.inbox.splice(0)) this.handle(m);
  }
  /** Mutation only: main tells the worker "stored" for what it was sent and
   * then dies before storing any of it. The product never does this (the
   * handler acks after the store call returns); the simulator must notice. */
  ackWithoutStoring(): void {
    for (const m of this.inbox.splice(0))
      if (
        m.type === "match" ||
        m.type === "shuffle" ||
        m.type === "matchStaged"
      )
        this.deliver!({ type: "stored", fileKey: m.fileKey, ackId: m.ackId });
  }
  /** The process is gone. Whatever main had not handled is lost. */
  stop(): void {
    this.inbox.length = 0;
    this.rt.dispose();
  }
}

export type StoredRow = string;

const rows = (store: MatchStore): StoredRow[] =>
  store
    .list()
    .map((m) => `${m.kind} ${m.id} ${m.startTime}-${m.endTime} ${m.result}`)
    .sort();

const stagings = (matchesDir: string): string[] => {
  try {
    return readdirSync(matchesDir).filter((n) => n.startsWith(".stage-"));
  } catch {
    return [];
  }
};

const age = (path: string, seconds: number): void => {
  const t = Date.now() / 1000 - seconds;
  utimesSync(path, t, t);
};

/** Older than the runtime's 3-minute quiet threshold. */
const OLD_S = 600;

/** The final state of the log directory, as both sides see it at the end:
 * every file complete, the last one fresh, the earlier ones old. */
function settleMtimes(w: World, files: SessionFile[]): void {
  files.forEach((f, i) =>
    age(join(w.logsDir, f.name), i === files.length - 1 ? 0 : OLD_S),
  );
}

export type ScenarioOptions = {
  /** Mutation check: at a crash, main acks what it was sent without storing
   * it. A correct simulator reports lost matches under this. */
  ackWithoutStoring?: boolean;
  /** Replay these files instead of a generated session (a real combat log,
   * for a local run): written one after the other, in this order. The seed
   * still decides every cut and every interleaving. */
  files?: SessionFile[];
};

export type ScenarioResult = {
  seed: number;
  /** What happened, in order: enough to replay a failing seed by hand. */
  trace: string[];
  /** Store rows after one uninterrupted start over the final files. */
  expected: StoredRow[];
  /** Store rows after the simulated session and one last clean start. */
  actual: StoredRow[];
  /** Ids main announced as newly stored, over every start of the session. */
  notified: string[];
  /** `.stage-*` directories left under the store root at the end. */
  leftoverStagings: string[];
  /** matchStaged messages posted by one more start after everything was
   * stored: a session that settled re-stages nothing. */
  restagedAfterSettle: number;
  starts: number;
  crashes: number;
  appends: number;
};

export async function runScenario(
  seed: number,
  opts: ScenarioOptions = {},
): Promise<ScenarioResult> {
  const rnd = prng(seed);
  const files = opts.files ?? generateSession(rnd);
  // A generated session is a few kB; a real log is MBs, and is cut into a
  // comparable number of appends rather than tens of thousands.
  const total = files.reduce((n, f) => n + f.bytes.length, 0);
  const scale = Math.max(1, Math.round(total / 6000));
  const w = newWorld(`s${seed}`);
  const trace: string[] = [];
  const notified: string[] = [];
  let starts = 0;
  let crashes = 0;
  let appends = 0;

  // Held in an object: `start` assigns it from a closure, which a bare
  // `let` would hide from the type narrowing below.
  const live: { app: App | null } = { app: null };
  const start = () => {
    live.app = new App(w, notified);
    starts++;
    trace.push("start");
  };
  const tick = async () => {
    await vi.advanceTimersByTimeAsync(120);
    trace.push("tick");
  };

  if (rnd() < 0.7) start();
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi]!;
    const path = join(w.logsDir, f.name);
    writeFileSync(path, "");
    age(path, 0);
    let at = 0;
    while (at < f.bytes.length) {
      const roll = rnd();
      if (roll < 0.55) {
        // An append: mostly small, sometimes a whole burst.
        const max = (rnd() < 0.8 ? 180 : 4000) * scale;
        const n = Math.min(f.bytes.length - at, 1 + Math.floor(rnd() * max));
        appendFileSync(path, f.bytes.subarray(at, at + n));
        age(path, 0);
        at += n;
        appends++;
        const seen = rnd() < 0.8;
        if (seen) live.app?.fileEvent(f.name);
        trace.push(`append ${f.name} +${n}${seen ? "" : " (no event)"}`);
      } else if (roll < 0.75) {
        if (live.app) await tick();
      } else if (roll < 0.9) {
        if (live.app) {
          live.app.drain();
          trace.push("main handles its inbox");
        }
      } else if (roll < 0.95) {
        if (live.app) {
          if (opts.ackWithoutStoring) live.app.ackWithoutStoring();
          live.app.stop();
          live.app = null;
          crashes++;
          trace.push("crash");
        }
        if (rnd() < 0.8) start();
      } else {
        if (live.app) {
          await tick();
          live.app.drain();
          live.app.stop();
          live.app = null;
          trace.push("quit");
        }
        start();
      }
    }
    // The client moves on (or the session ends). The file it leaves behind
    // may age past the quiet threshold before the app next starts.
    if (fi < files.length - 1 && rnd() < 0.6) {
      age(path, OLD_S);
      trace.push(`${f.name} goes quiet`);
    }
  }

  // Let the running app (if any) see the end of the session, then stop it
  // the way the scenario decides: cleanly, or by a last crash.
  if (live.app) {
    const running: App = live.app;
    for (const f of files) running.fileEvent(f.name);
    await tick();
    if (rnd() < 0.3) {
      if (opts.ackWithoutStoring) running.ackWithoutStoring();
      crashes++;
      trace.push("crash");
    } else {
      running.drain();
      trace.push("quit");
    }
    running.stop();
    live.app = null;
  }

  // Settle: the next start (or two, when the first one's stored matches move
  // a checkpoint that lets the second read on) catches everything up.
  settleMtimes(w, files);
  for (let i = 0; i < 2; i++) {
    const a = new App(w, notified);
    starts++;
    await vi.advanceTimersByTimeAsync(120);
    a.drain();
    a.stop();
    trace.push("settle start");
  }
  const last = new App(w, notified);
  const restagedAfterSettle = last.staged;
  last.drain();
  const actual = rows(last.store);
  last.stop();

  // The oracle: the same final files, read once by a fresh install.
  const o = newWorld(`o${seed}`);
  for (const f of files) writeFileSync(join(o.logsDir, f.name), f.bytes);
  settleMtimes(o, files);
  const oracleNotified: string[] = [];
  const oa = new App(o, oracleNotified);
  oa.drain();
  const expected = rows(oa.store);
  oa.stop();

  const leftoverStagings = stagings(w.config.matchesDir);
  for (const dir of [w.root, o.root])
    rmSync(dir, { recursive: true, force: true });

  return {
    seed,
    trace,
    expected,
    actual,
    notified,
    leftoverStagings,
    restagedAfterSettle,
    starts,
    crashes,
    appends,
  };
}
