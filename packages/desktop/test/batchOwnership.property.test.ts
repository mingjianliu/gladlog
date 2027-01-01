import { METRIC_REVISIONS } from "@gladlog/analysis/src/compare/metricRevisions";
import { AsyncLocalStorage } from "async_hooks";
import { createHash } from "crypto";
import { EventEmitter } from "events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { basename, join } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// 第 6 单的四条不变量(协调人 2026-12-31),随机事件序列:
//  (i)  批量取消或应用退出之后,没有由自动路径发起的新付费调用;
//  (ii) 同一场、同一语言、同一步,一次批量里至多自动付一次;
//  (iii) 落盘的结果都来自正常结束的完整回答,学习目录也算;被拒绝的什么都不留;
//  (iv) 反过来也要对:没有理由拒绝的自动对比必须发出去;退出时传输马上断。
//        不作数的消息(别的窗口、别的代号、批量之外的对局)什么都不起,也什么都停不了。
// 付没付,只看假后端收到的请求,不看主进程自己怎么说。
//
// 真的:批量驱动、进程间消息的处理、两个主进程服务、归属模块、Anthropic SDK 和
// DeepSeek 客户端。假的:fetch、窗口、「页面」。假页面比真的更坏:什么都不看,拿着
// 旧快照随时来要,专门试主进程拦不拦得住。

const IDS = ["m1", "m2", "r1", "r2", "r3"];
const ROUNDS = ["r1", "r2", "r3"];
/** Tells the matches apart in the comparison's prompt, which names none: each
 * has a cohort of its own, whose example says this. */
const word = (id: string) => `Cohort${"ABCDE"[IDS.indexOf(id)]}only`;

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (ch: string, fn: (...a: unknown[]) => unknown) =>
      electron.handlers.set(ch, fn),
  },
  app: { getPath: () => "/tmp", getVersion: () => "0" },
  dialog: {},
  shell: {},
}));
/** The big tables and the stored matches load when the sequence says so: a deep
 * dive waits for the first between its permission and its request, the batch
 * for the second before it knows a lobby's rounds. */
const tables = vi.hoisted(() => ({
  slow: false as boolean | "clients",
  waiting: [] as Array<() => void>,
  asked: () => {},
}));
vi.mock("@gladlog/analysis/src/data/ensure", async (original) => {
  const real =
    await original<typeof import("@gladlog/analysis/src/data/ensure")>();
  return {
    ...real,
    ensureAnalysisData: async () => {
      tables.asked();
      await real.ensureAnalysisData();
      if (tables.slow) await new Promise<void>((r) => tables.waiting.push(r));
    },
  };
});
vi.mock("../src/renderer/src/report/derive/rawStreamsCache", async (o) => ({
  ...(await o<object>()),
  ensureRawStreams: () => Promise.resolve(),
}));
vi.mock("../src/renderer/src/report/derive/compareInput", () => ({
  buildCompareInput: (_s: unknown, matchId: string) => compareInput(matchId),
}));
vi.mock("../src/renderer/src/report/derive/analysisInput", async (o) => ({
  ...(await o<object>()),
  buildAnalysisInput: (_s: unknown, matchId: string) => analysisInput(matchId),
  buildDeepenPacks: () => packs,
}));

import {
  type AnthropicLike,
  realClientFactory,
  stopAllAiActivity,
} from "../src/main/ai";
import { createAnalysisService } from "../src/main/analysis";
import { createBatchOwnership } from "../src/main/batchOwnership";
import { createCompareService } from "../src/main/compare";
import { registerIpc } from "../src/main/ipc";
import { createLearningService } from "../src/main/learning";
import { __resetCliQuit } from "../src/main/localAiBackends";
import {
  cancelBatch,
  getBatchStatus,
  startBatch,
} from "../src/renderer/src/batch/batchAnalysis";
import { deepDiveDue } from "../src/shared/deepDiveDue";
import { type ApiCall, modelFetch } from "./support/modelApi";

const compareInput = (matchId: string) => ({
  matchId,
  healerMetrics: { offensiveIndex: 0.31 },
  spec: "Discipline Priest",
  talents: [],
  bracket: "3v3",
  archetype: matchId,
  wowBuild: "12.1.0.68629",
});
const analysisInput = (matchId: string) => ({
  matchId,
  candidates: [
    {
      id: "death:a:30",
      type: "death" as const,
      t: 30,
      unitNames: ["Me-R"],
      facts: { t: "30", unit: "Me-R" },
    },
  ],
  richContext: `MATCH=${matchId};`,
  spec: "Discipline Priest",
  // a deep dive's prompt names no match, but this
  ownerName: `${matchId}Owner-R`,
});
const packs = [
  {
    findingIndex: 0,
    anchorFrom: 10,
    anchorTo: 30,
    items: [
      {
        key: "p1",
        kind: "cc",
        t: 28,
        label: "Fear",
        unitNames: ["Me-R"],
        facts: { t: "28", spell: "Fear" },
      },
    ],
    facts: { "p1.t": "28", "p1.spell": "Fear" },
  },
];
const corpus = {
  metricRevisions: METRIC_REVISIONS,
  wowPatchVersion: "12.1.0.68629",
  builtAt: "now",
  sourceFloor: 2300,
  buildGroups: {},
  cells: IDS.map((id) => ({
    spec: "Discipline Priest",
    bracket: "3v3",
    archetype: id,
    buildGroup: "*",
    sampleN: 200,
    insufficient: false,
    metrics: { offensiveIndex: { p10: 0.2, p50: 0.4, p90: 0.6, n: 200 } },
    exemplarCrises: [[word(id)]],
  })),
};

const realImmediate = setImmediate;
const realTimeout = setTimeout;
/** Work that is loading a module: a dynamic import takes real time here, each
 * time, and a sequence must not depend on how much. Each is a token that says
 * what it is for. */
const loading = new Set<{ what: string }>();
/** The deep dive a module is being loaded for. */
const diving = new AsyncLocalStorage<{ what: string }>();
const loaded = (what: string) => {
  for (const t of loading) if (t.what === what) loading.delete(t);
};
/** Runs everything that can run without the clock. */
const settle = async () => {
  let turns = 0;
  for (let i = 0; i < 6; i++) {
    await new Promise<void>((r) => realImmediate(r));
    await vi.advanceTimersByTimeAsync(0);
    // broken code may leave a token behind: the sequence goes on all the same
    if (loading.size === 0 || ++turns > 1_000) continue;
    await new Promise<void>((r) => realTimeout(r, 1));
    i = -1;
  }
};
/** The clock goes on by `ms` or a little more, from one timer to the next:
 * what a timer sets off is done before the clock moves again. */
const pass = async (ms: number) => {
  const until = Date.now() + ms;
  while (Date.now() < until && vi.getTimerCount() > 0) {
    await vi.advanceTimersToNextTimerAsync();
    await settle();
  }
  if (Date.now() < until) await vi.advanceTimersByTimeAsync(until - Date.now());
  await settle();
};
/** mulberry32: a fixed seed gives a fixed sequence. */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
  return { next, pick };
}

type Kind = "analysis" | "dive" | "compare" | "learn";
type Lang = "zh" | "en";
type Paid = {
  tag: string;
  kind: Kind;
  id: string;
  lang: Lang;
  api: ApiCall;
  open: boolean;
  /** The batch it was sent for; null: a click, or the page. */
  batch: number | null;
};
/** Letters only: the claim check takes digits for made-up numbers. */
const tagOf = (n: number) =>
  `TAG${[...String(n).padStart(4, "0")].map((d) => "abcdefghij"[+d]).join("")}Q`;

const weighted = <T extends string>(of: Record<T, number>): T[] =>
  (Object.entries(of) as [T, number][]).flatMap(([what, weight]) =>
    Array.from({ length: weight * 2 }, () => what),
  );
/** How a request ends. */
const ENDS = weighted({
  good: 12,
  /** Whole, and not past the check: it asks for a repair. */
  bad: 3,
  /** The connection closes half way. */
  drop: 1,
  /** The same after the stop reason: only the end mark is missing. */
  unended: 1,
  limit: 1,
  refuse: 1,
  /** Refused for now: the SDK asks again by itself. */
  busy: 1,
  /** Refused, and the error's own text never ends. */
  hang: 1,
  /** The service reports an error half way, then the usual end. */
  fail: 1,
  /** One frame of it arrives broken. */
  garble: 1,
  stall: 1,
  think: 1,
});
type End = (typeof ENDS)[number];
/** What happens next, by weight. */
const STEPS = weighted({
  batch: 3,
  cancel: 1,
  open: 4,
  close: 1,
  mail: 6,
  answer: 14,
  load: 3,
  language: 2.5,
  click: 2,
  index: 0.5,
  /** The worker publishes the index between two reads of it. */
  publish: 0.5,
  /** The user looks at one match in one language after the other. */
  tour: 1,
  wait: 0.5,
  quit: 0.5,
  /** The page is loaded anew, crashes, or its window is closed. */
  reload: 0.5,
  /** A window that is long gone reports its end, or something it sent while
   * it lived arrives now. */
  late: 1.5,
  /** A message that does not count, or one sent twice. */
  stray: 1.5,
});
/** From a window that is not the batch's; with the number before or after its
 * own; for a match it does not have; or what this page sent before, again. */
const STRAYS = ["window", "number", "match", "again"] as const;
type Stray = (typeof STRAYS)[number];
const PAGE_ENDS = ["did-navigate", "render-process-gone", "destroyed"] as const;

interface World {
  next(): number;
  batch(items: string[], skipAnalyzed?: boolean): void;
  cancel(): void;
  open(id: string): void;
  close(id: string): void;
  /** Sends what a page is about to send; no number: all of it. */
  mail(nth?: number): void;
  answer(which?: (c: Paid) => boolean, how?: End): void;
  load(): void;
  /** clients: every one of them, not now and then. */
  slow(on: boolean | "clients"): void;
  language(to: Lang): void;
  click(id: string, kind: "analysis" | "compare"): void;
  /** The user analyzed this match some other day, in this language, and no
   * page was open for the rest. */
  analyzed(id: string, lang: Lang): Promise<void>;
  index(known: boolean): void;
  publish(): void;
  end(event: (typeof PAGE_ENDS)[number]): Promise<void>;
  /** From a window that is gone; what: the channel. */
  late(what?: string): Promise<void>;
  stray(how?: Stray, what?: string, id?: string): Promise<void>;
  quit(): Promise<void>;
  settle(): Promise<void>;
}

/** The start of some sequences: what chance rarely puts in this order. The
 * rest of them goes on by chance. */
const OPENINGS: Array<(w: World) => Promise<void>> = [
  // A page's own work is under way, a batch takes the match and is cancelled,
  // then the answers come and ask for a repair.
  async (w) => {
    await w.analyzed("m1", "zh");
    w.open("m1");
    await w.settle();
    w.mail();
    await w.settle();
    w.batch(["m1"]);
    await w.settle();
    w.cancel();
    await w.settle();
    w.answer(() => true, "bad");
    await w.settle();
  },
  // The same while the batch still has it.
  async (w) => {
    await w.analyzed("m1", "zh");
    w.open("m1");
    await w.settle();
    w.mail();
    await w.settle();
    w.batch(["m1", "m2"]);
    await w.settle();
    w.answer((c) => c.id === "m1", "bad");
    await w.settle();
    w.cancel();
    await w.settle();
  },
  // The page goes while the batch's own comparison is out.
  async (w) => {
    w.batch(["m1"]);
    for (let i = 0; i < 2; i++) {
      await w.settle();
      w.answer(() => true, "good");
    }
    await w.settle();
    await w.end("did-navigate");
    w.answer(() => true, "bad");
    await w.settle();
  },
  // A deep dive has its permission and waits for the tables.
  async (w) => {
    await w.analyzed("m1", "zh");
    w.slow(true);
    w.open("m1");
    await w.settle();
    w.mail();
    await w.settle();
    w.batch(["m1"]);
    await w.settle();
    w.cancel();
    await w.settle();
    for (let i = 0; i < 4; i++) {
      w.load();
      await w.settle();
    }
  },
  // A lobby the index lacks is cancelled before the batch has read it.
  async (w) => {
    await w.analyzed("r2", "zh");
    w.index(false);
    w.slow(true);
    w.batch(["r1"]);
    await w.settle();
    w.load(); // the tables; the lobby itself is still read
    await w.settle();
    w.cancel();
    await w.settle();
    w.open("r2");
    await w.settle();
    w.mail();
    await w.settle();
  },
  // A settled round is opened in one language after the other: there is room
  // for one comparison on disk. The batch itself has nothing to pay for.
  async (w) => {
    const serve = async () => {
      for (let i = 0; i < 4; i++) {
        await w.settle();
        w.answer((c) => c.id === "r1", "good");
      }
    };
    await w.analyzed("r1", "en");
    await w.analyzed("r1", "zh");
    w.click("r1", "compare");
    await serve();
    w.batch(["r1"]);
    await serve();
    for (const lang of ["en", "zh", "en"] as const) {
      w.language(lang);
      w.open("r1");
      await w.settle();
      w.mail();
      await serve();
    }
  },
  // The page has asked and its client still loads when a batch begins
  // elsewhere: what goes out then is on that batch's account.
  async (w) => {
    await w.analyzed("r1", "en");
    await w.analyzed("r1", "zh");
    w.language("zh");
    w.slow("clients");
    w.open("r1");
    await w.settle();
    w.mail();
    await w.settle();
    w.batch(["m2"]);
    w.slow(false);
    for (const lang of ["zh", "en", "zh"] as const) {
      w.language(lang);
      w.open("r1");
      await w.settle();
      w.mail();
      for (let i = 0; i < 4; i++) {
        w.load();
        await w.settle();
        w.answer((c) => c.id === "r1", "good");
      }
    }
  },
  // Messages that do not count, while the batch is at its first analyses.
  async (w) => {
    w.batch(["m1", "m2"]);
    await w.settle();
    for (const how of ["window", "number"] as const)
      for (const what of ["compare:run", "analysis:cancel", "batch:begin"])
        await w.stray(how, what, "m2");
    await w.stray("match", "compare:run", "r1");
    await w.stray("again", "batch:begin");
    // one fails while the other keeps the batch open, and is asked for again
    w.answer((c) => c.id === "m1", "refuse");
    await w.settle();
    await w.stray("again", "analysis:run", "m1");
  },
  // The same about a round that waits for its turn: nothing else is in the way.
  async (w) => {
    w.batch(["m1", "m2", "r1"]);
    await w.settle();
    for (const how of ["window", "number"] as const)
      for (const what of ["analysis:run", "analysis:deepen", "compare:run"])
        await w.stray(how, what, "r2");
  },
  // A match makes the learning due; its client still loads at the cancel.
  async (w) => {
    w.batch(["m1", "m2"]);
    await w.settle();
    w.slow("clients");
    w.answer((c) => c.id === "m1", "good");
    await w.settle();
    w.cancel();
    await w.settle();
    w.slow(false);
    for (let i = 0; i < 4; i++) {
      w.load();
      await w.settle();
    }
  },
  // The end mark is missing, step by step.
  async (w) => {
    w.batch(["m1"]);
    await w.settle();
    w.answer(() => true, "good");
    await w.settle();
    w.answer(() => true, "good");
    await w.settle();
    w.answer(() => true, "unended");
    await w.settle();
  },
];

async function world(seed: number, steps: number) {
  const { next, pick } = random(seed);
  const dir = mkdtempSync(join(tmpdir(), "gl-own-"));
  const log: string[] = [];
  const broken: string[] = [];
  const breaks = (what: string) =>
    broken.push(`seed ${seed}: ${what}\n  ${log.join("\n  ")}`);
  const backend =
    seed % 4 === 0 ? ("deepseek" as const) : ("anthropic" as const);
  log.push(backend);

  let language: Lang = "zh";
  /** The rounds index has the lobby. */
  let indexed = seed % 3 !== 0;
  /** It had it since the app started. */
  let alwaysIndexed = indexed;
  /** It gets it right after the next read. */
  let publishing = false;
  const readIndex = () => {
    const was = indexed;
    if (publishing) indexed = true;
    publishing = false;
    return was;
  };
  tables.slow = false;
  tables.waiting = [];
  const calls: Paid[] = [];
  /** Tags of answers that ended as whole ones. */
  const whole = new Set<string>();
  /** Requests the client may send again by itself: not paid for yet. */
  const again = new Set<string>();
  /** Clicks whose work is not over. */
  const clicks = new Map<string, number>();
  const clicked = (id: string, kind: Kind) =>
    (clicks.get(`${id}|${kind}`) ?? 0) > 0;
  // The test's own account of what the batch owns, from what is sent to main.
  let owned = new Set<string>();
  const given = new Set<string>();
  /** Batches by number, and those that were given up. */
  let batchNo = 0;
  const gaveUp = new Set<number>();
  const giveUp = () => {
    if (inBatch) gaveUp.add(batchNo);
    for (const id of owned) given.add(id);
    owned = new Set();
    inBatch = false;
  };
  let quit = false;
  /** Automatic first requests of the batch in progress. */
  let paid = new Map<string, number>();
  let inBatch = false;
  /** All it has a request on its account for, a repair's and a repeated one's
   * included. */
  const billed = new Set<string>();
  /** Requests the page got by itself; what main refused it; repairs. */
  const seen = { byPage: 0, refused: 0, repairs: 0 };

  /** Which batch's analysis the running consolidation came from. */
  let learnFor: number | null = null;
  /** The analysis main stores at this moment. */
  let storing: Paid | null = null;
  /** What speaks against an automatic comparison: it failed, or ended we do
   * not know how. */
  const spoiled = new Set<string>();
  /** A message that does not count is being handled. */
  let late = false;
  /** The number main gave the batch in progress, or the last one. */
  let number = 0;
  /** The rules on disk, and that somebody was free to store them. */
  let rules = "";
  const read = (prompt: string) => {
    const lang: Lang = prompt.includes("Simplified Chinese") ? "zh" : "en";
    if (prompt.includes("RECURRING habits"))
      return { kind: "learn" as const, id: "*", lang, repair: false };
    const kind: Kind = prompt.includes("key=p1 ")
      ? "dive"
      : prompt.includes("MATCH=")
        ? "analysis"
        : "compare";
    const id =
      kind === "analysis"
        ? /MATCH=(\w+);/.exec(prompt)![1]!
        : kind === "dive"
          ? /(\w+)Owner/.exec(prompt)![1]!
          : IDS.find((i) => prompt.includes(word(i)))!;
    return { kind, id, lang, repair: prompt.includes("BADDRAFT") };
  };
  vi.stubGlobal(
    "fetch",
    modelFetch((api) => {
      const { kind, id, lang, repair } = read(api.prompt);
      loaded(api.prompt);
      const byClick = kind !== "dive" && clicked(id, kind);
      const resent = again.delete(api.prompt);
      const name = `${kind} ${id} ${lang}${repair ? " repair" : ""}${resent ? " resent" : ""}${byClick ? " (click)" : ""}`;
      log.push(`-> ${name}`);
      calls.push({
        tag: tagOf(calls.length),
        kind,
        id,
        lang,
        api,
        open: true,
        batch: inBatch && !byClick && owned.has(id) ? batchNo : null,
      });
      if (kind === "learn") {
        if (quit || (learnFor !== null && gaveUp.has(learnFor)))
          breaks(`(i) learning paid for after the cancel`);
        return;
      }
      if (late && !byClick)
        breaks(`(i) paid for a message that does not count: ${name}`);
      if (kind === "analysis" && !byClick && !owned.has(id))
        breaks(`(i) an analysis nobody asked for: ${name}`);
      if (repair) seen.repairs++;
      if (quit) breaks(`(i) paid after the quit: ${name}`);
      if (given.has(id) && !byClick)
        breaks(`(i) paid by itself after the cancel: ${name}`);
      if (byClick) return;
      if (inBatch) billed.add(`${id}|${kind}|${lang}`);
      if (!inBatch) seen.byPage++;
      else if (!repair && !resent) {
        const key = `${id}|${kind}|${lang}`;
        paid.set(key, (paid.get(key) ?? 0) + 1);
        if (paid.get(key)! > 1) breaks(`(ii) paid twice in one batch: ${name}`);
      }
    }),
  );

  /** The real client; the token is there while it loads the SDK. */
  const clientFactory = (key: string): AnthropicLike => ({
    stream(params) {
      const token = {
        what: [params.system, params.messages[0]!.content].join("\n"),
      };
      loading.add(token);
      if (token.what.includes("RECURRING habits"))
        learnFor = storing?.batch ?? null;
      return (async function* () {
        try {
          // the backend itself takes its time to load, now and then
          if (tables.slow === "clients" || (tables.slow && next() < 0.5)) {
            loading.delete(token);
            await new Promise<void>((go) => tables.waiting.push(go));
            loading.add(token);
          }
          yield* realClientFactory(key).stream(params);
        } finally {
          loading.delete(token); // it never got as far as the request
        }
      })();
    },
  });

  // ---- windows ----
  type Win = {
    sender: EventEmitter;
    dead: boolean;
    die(): void;
    /** What it asked for without a click, to arrive again when it is gone. */
    sent: Array<[string, unknown[]]>;
  };
  let win!: Win;
  const goneWindows: Win[] = [];
  const done = new Set<(d: never) => void>();
  /** Pages that are open, and what they are about to send. */
  let pages = new Set<string>();
  let mail: Array<() => void> = [];
  type Cached = {
    findings: never[];
    hadNarration: boolean;
    deepened?: boolean;
    contentLang: Lang;
  };

  const invoke = <T>(ch: string, ...a: unknown[]): Promise<T> =>
    Promise.resolve(
      electron.handlers.get(`gladlog:${ch}`)!(
        { sender: win.sender, senderFrame: {} },
        ...a,
      ),
    ) as Promise<T>;
  const note = (from: Win, ch: string, a: unknown[]) => {
    const auto =
      ch.startsWith("batch:") ||
      ch === "analysis:deepen" ||
      (ch === "analysis:run" && a[1] !== undefined) ||
      (ch === "compare:run" &&
        (a[1] !== undefined ||
          (a[0] as { autoTriggered?: boolean }).autoTriggered === true));
    if (auto) from.sent.push([ch, a]);
  };
  /** From the request to its model call a deep dive loads its modules. */
  const whileDiving = async (ask: () => Promise<unknown>) => {
    const token = { what: "dive" };
    loading.add(token);
    try {
      return await diving.run(token, ask);
    } finally {
      loading.delete(token);
    }
  };
  const deepen = async (input: unknown, byBatch?: unknown) => {
    note(win, "analysis:deepen", [input, byBatch]);
    await whileDiving(() => invoke("analysis:deepen", input, byBatch));
  };
  tables.asked = () => void loading.delete(diving.getStore()!);
  /** Comparisons the page waits for. */
  const asking = new Map<string, number>();
  /** Nothing the test knows of speaks against this automatic comparison. */
  const nothingAgainst = (id: string, lang: Lang): boolean => {
    const file = join(dir, id, "compare.json");
    return (
      lang === language &&
      !quit &&
      !owned.has(id) &&
      !given.has(id) &&
      (alwaysIndexed || !id.startsWith("r")) &&
      !clicked(id, "compare") &&
      !spoiled.has(`${id}|${lang}`) &&
      !(inBatch && billed.has(`${id}|compare|${lang}`)) &&
      !calls.some((c) => c.kind === "compare" && c.id === id && c.open) &&
      !tables.waiting.length &&
      !asking.get(id) &&
      !(
        existsSync(file) &&
        (JSON.parse(readFileSync(file, "utf8")) as { language: Lang })
          .language === lang
      )
    );
  };
  /** Whatever the page knows, it asks for both. */
  const wants = (id: string, cached: Cached | null) => {
    if (!cached || cached.contentLang !== language) return;
    if (deepDiveDue(cached))
      mail.push(() => {
        log.push(`page asks dive ${id}`);
        void deepen({
          ...analysisInput(id),
          findings: cached.findings,
          contentLang: cached.contentLang,
          packs,
        });
      });
    mail.push(() => {
      log.push(`page asks compare ${id}`);
      const lang = cached.contentLang;
      const input = {
        ...compareInput(id),
        autoTriggered: true,
        contentLang: lang,
      };
      note(win, "compare:run", [input]);
      const fine = nothingAgainst(id, lang);
      asking.set(id, (asking.get(id) ?? 0) + 1);
      void invoke<string>("compare:run", input).then((o) => {
        asking.set(id, asking.get(id)! - 1);
        if (o !== "refused") return;
        seen.refused++;
        if (fine && nothingAgainst(id, lang))
          breaks(`(iv) refused for no reason: compare ${id} ${lang}`);
      });
    });
  };

  const openWindow = (reuse?: EventEmitter) => {
    pages = new Set();
    mail = [];
    done.clear();
    let die = () => {};
    const gone = new Promise<never>((_, reject) => {
      die = () => reject(new Error("the page is gone"));
    });
    gone.catch(() => {});
    // a page that is loaded anew is sent from the same contents
    const sender = reuse ?? new EventEmitter();
    const mine: Win = { sender, dead: false, die, sent: [] };
    win = mine;
    /** What this page sends, and hears back, while it lives. */
    const send =
      (ch: string, first?: (...a: never[]) => void) =>
      (...a: unknown[]) => {
        if (mine.dead) return Promise.reject(new Error("the page is gone"));
        note(mine, ch, a);
        const answer = invoke(ch, ...a);
        (first as ((...x: unknown[]) => void) | undefined)?.(...a);
        return Promise.race([answer, gone]);
      };
    (globalThis as { window?: unknown }).window = {
      __gladlogFixture: {
        matches: {
          get: async (id: string) => {
            if (tables.slow)
              await new Promise<void>((go) => tables.waiting.push(go));
            return id === "r1"
              ? {
                  kind: "shuffle",
                  data: { rounds: ROUNDS.map((r) => ({ id: r })) },
                }
              : { kind: "match", data: { id } };
          },
        },
        batch: {
          begin: (items: string[]) => {
            // another batch's matches, if any, were given up before
            giveUp();
            inBatch = true;
            batchNo++;
            paid = new Map();
            billed.clear();
            for (const i of items)
              for (const u of i === "r1" ? ROUNDS : [i]) owned.add(u);
            for (const id of owned) given.delete(id);
            return send("batch:begin")(items).then((n) => {
              if (n === null) breaks("(iv) a batch refused for no reason");
              else number = n as number;
              return n;
            });
          },
          own: send("batch:own"),
          settle: send("batch:settle", (...a: unknown[]) => {
            for (const u of a.find(Array.isArray) as string[]) owned.delete(u);
          }),
          end: send("batch:end", (...a: unknown[]) => {
            const cancelled = a.at(-1) === true;
            if (cancelled) return giveUp();
            owned = new Set();
            inBatch = false;
          }),
        },
        analysis: {
          run: send("analysis:run"),
          cancel: send("analysis:cancel"),
          idle: send("analysis:idle"),
          getState: send("analysis:getState"),
          getCached: send("analysis:getCached"),
          deepen: (input: unknown, byBatch?: unknown) =>
            mine.dead
              ? Promise.reject(new Error("the page is gone"))
              : Promise.race([deepen(input, byBatch), gone]),
          onDone: (cb: (d: never) => void) => {
            done.add(cb);
            return () => done.delete(cb);
          },
        },
        compare: {
          run: send("compare:run"),
          cancel: send("compare:cancel"),
          getState: send("compare:getState"),
        },
      },
    };
  };
  /** The page's own code stops: nothing of it is sent or heard any more. */
  const killPage = async () => {
    win.dead = true;
    win.die();
    for (let i = 0; i < 20 && getBatchStatus().running; i++) {
      for (const go of tables.waiting.splice(0)) go();
      await settle();
    }
    if (getBatchStatus().running) breaks("the driver outlives its page");
  };

  const boot = () => {
    given.clear();
    owned = new Set();
    inBatch = false;
    quit = false;
    clicks.clear();
    goneWindows.length = 0;
    alwaysIndexed = indexed;
    asking.clear();
    publishing = false;
    spoiled.clear();
    gaveUp.clear();
    learnFor = null;
    storing = null;
    number = 0;
    rules = "";
    rmSync(join(`${dir}-learn`, "rules.json"), { force: true }); // due again
    const rounds = () =>
      new Map(readIndex() ? ROUNDS.map((r) => [r, { lobbyId: "r1" }]) : []);
    const ownership = createBatchOwnership({
      lobbies: rounds,
      lacksRounds: (id: string) => id === "r1" && !readIndex(),
      /** One read of it: a lobby's rounds, null when it lacks them. */
      roundsOf: (id: string) =>
        id !== "r1" ? [id] : readIndex() ? ROUNDS : null,
      listed: (id: string) => ["m1", "m2", "r1"].includes(id),
    } as never);
    const deps = {
      getSettings: () => ({
        anthropicApiKey: "k",
        deepseekApiKey: "k",
        aiBackend: backend,
        wowDirectory: null,
        language,
      }),
      matchesDir: dir,
      clientFactory,
      ownership,
      emit: (ch: string, p: unknown) => {
        if (ch !== "gladlog:analysis:done") return;
        const d = p as { matchId: string; result: object; contentLang: Lang };
        for (const cb of done) cb(d as never);
        if (pages.has(d.matchId))
          wants(d.matchId, {
            ...d.result,
            contentLang: d.contentLang,
          } as never);
      },
    };
    const learning = createLearningService({
      ...deps,
      learningDir: join(dir, "..", `${basename(dir)}-learn`),
      emit: () => {},
    });
    registerIpc({
      getWindow: () => ({ webContents: win.sender }),
      ownership,
      learning,
      analysis: createAnalysisService({
        ...deps,
        onFindings: (e) => {
          storing = calls
            .filter(
              (c) => c.kind === "analysis" && c.id === e.matchId && !c.open,
            )
            .at(-1)!;
          learning.recordAnalysis(e);
          storing = null;
        },
      }),
      compare: createCompareService({
        ...deps,
        loadCorpus: () => corpus,
        gameBuild: () => corpus.wowPatchVersion,
      }),
    } as never);
    openWindow();
  };

  const finish = (c: Paid, how: End) => {
    c.open = false;
    if (c.kind === "compare" && how !== "good" && how !== "bad")
      spoiled.add(`${c.id}|${c.lang}`);
    log.push(`${c.kind} ${c.id} ${c.lang}: ${how}`);
    const draft = {
      analysis: JSON.stringify([
        {
          eventIds: ["death:a:30"],
          severity: "high",
          category: "survival",
          title: "t",
          explanation: `You died at {{t}}s. ${c.tag}`,
        },
      ]),
      dive: JSON.stringify([
        {
          findingIndex: 0,
          title: "t",
          deepDive:
            how === "bad"
              ? `BADDRAFT at 77s ${c.tag}`
              : `At {{p1.t}}s you ate {{p1.spell}}. ${c.tag}`,
          citedKeys: ["p1"],
        },
      ]),
      compare:
        how === "bad"
          ? `BADDRAFT 83% ${c.tag}`
          : `At {{offensiveIndex}}. ${c.tag}`,
      learn: "[]",
    }[c.kind];
    const { api } = c;
    if (how === "good" || how === "bad") {
      if (!api.aborted()) whole.add(c.tag);
      return api.answer(draft);
    }
    if (how === "refuse") return api.refuse(400);
    if (how === "busy") {
      if (backend === "anthropic" && !api.aborted()) again.add(api.prompt);
      return api.refuse(503);
    }
    if (how === "hang") return api.refuse(400, true);
    api.start(how === "think" ? "thinking" : "text");
    if (how === "think") return;
    api.write(draft);
    if (how === "drop") api.drop();
    if (how === "fail") api.fail();
    if (how === "garble") api.garble();
    if (how === "unended") api.stop("end_turn", false);
    if (how === "limit") api.stop("max_tokens");
  };

  const check = () => {
    for (const id of readdirSync(dir))
      for (const f of readdirSync(join(dir, id)))
        for (const [tag] of readFileSync(join(dir, id, f), "utf8").matchAll(
          /TAG[a-j]{4}Q/g,
        ))
          if (!whole.has(tag)) breaks(`(iii) ${id}/${f} holds ${tag}`);
    const ended = (c: Paid) => whole.has(c.tag);
    for (const id of IDS)
      for (const lang of ["zh", "en"] as const) {
        const file = join(dir, id, `analysis-v2.${lang}.json`);
        if (
          existsSync(file) &&
          readFileSync(file, "utf8").includes('"deepened":true') &&
          !calls.some(
            (c) =>
              c.kind === "dive" && c.id === id && c.lang === lang && ended(c),
          )
        )
          breaks(`(iii) ${id} ${lang} counts as deepened without an answer`);
      }
    const rulesFile = join(`${dir}-learn`, "rules.json");
    const now = existsSync(rulesFile) ? readFileSync(rulesFile, "utf8") : "";
    const last = calls.filter((c) => c.kind === "learn").at(-1);
    // a failed call costs the rules' texts only; a refused one leaves nothing
    if (
      now !== rules &&
      (quit || (learnFor !== null && gaveUp.has(learnFor))) &&
      !(last && ended(last))
    )
      breaks("(iii) rules stored after the cancel");
    rules = now;
    for (const c of calls)
      if (c.batch !== null && gaveUp.has(c.batch) && c.kind !== "learn")
        if (!c.api.over() && !c.api.aborted())
          breaks(`(iv) still open after the cancel: ${c.kind} ${c.id}`);
  };
  const live = () => calls.filter((c) => c.open && !c.api.aborted());

  /** The app quits; `meanwhile` comes while it is at it. */
  const shutDown = async (meanwhile = async () => {}) => {
    log.push("quit");
    quit = true;
    const out = calls.filter((c) => !c.api.over());
    void stopAllAiActivity();
    await settle();
    for (const c of out)
      if (!c.api.aborted())
        breaks(`(iv) still open after the quit: ${c.kind} ${c.id} ${c.lang}`);
    await meanwhile();
    check();
    await killPage();
    for (const go of tables.waiting.splice(0)) go();
    await pass(700_000);
    __resetCliQuit();
  };

  const w: World = {
    next,
    batch(items, skipAnalyzed = true) {
      if (getBatchStatus().running) return;
      log.push(`batch ${items} ${skipAnalyzed ? "" : "again"}`);
      void startBatch(
        items.map((id) => ({ id, label: id as never })),
        { skipAnalyzed },
      );
    },
    cancel() {
      if (!getBatchStatus().running) return;
      log.push("cancel");
      cancelBatch();
      giveUp(); // from the click on, whatever main is told
    },
    open(id) {
      log.push(`open ${id}`);
      pages.add(id);
      const from = win;
      void invoke<{ cached: Cached | null }>("analysis:getState", id).then(
        (s) => void (from === win && wants(id, s.cached)),
      );
    },
    close: (id) => void pages.delete(id),
    mail(nth) {
      if (nth === undefined) for (const send of mail.splice(0)) send();
      else if (mail.length > 0) mail.splice(nth % mail.length, 1)[0]!();
    },
    answer(which, how) {
      const of = which ? live().filter(which) : live();
      if (of.length === 0) return;
      for (const c of which ? of : [pick(of)]) finish(c, how ?? pick(ENDS));
    },
    load() {
      const go = tables.waiting.splice(
        Math.floor(next() * tables.waiting.length),
        1,
      )[0];
      if (!go) return;
      log.push("loaded");
      go();
    },
    slow: (on) => void (tables.slow = on),
    language(to) {
      language = to;
      log.push(`language ${to}`);
    },
    click(id, kind) {
      log.push(`click ${kind} ${id}`);
      const k = `${id}|${kind}`;
      given.delete(id);
      // a new analysis is owed a deep dive of its own
      if (kind === "analysis")
        for (const l of ["zh", "en"]) paid.delete(`${id}|dive|${l}`);
      clicks.set(k, (clicks.get(k) ?? 0) + 1);
      const over = () => clicks.set(k, (clicks.get(k) ?? 1) - 1);
      void (
        kind === "analysis"
          ? invoke("analysis:run", analysisInput(id))
          : invoke("compare:run", compareInput(id))
      ).then(over, over);
    },
    async analyzed(id, lang) {
      w.language(lang);
      w.click(id, "analysis");
      await settle();
      w.answer((c) => c.id === id, "good");
      await settle();
    },
    index(known) {
      indexed = known;
      alwaysIndexed &&= known;
      log.push(known ? "index has the lobby" : "index lacks the lobby");
    },
    publish() {
      if (indexed) return;
      publishing = true;
      log.push("the index is about to have the lobby");
    },
    async late(what) {
      const from = goneWindows.at(-1);
      if (!from) return;
      if (!what && next() < 0.3) {
        // the contents are another page's now when it was only loaded anew
        if (from.sender !== win.sender) from.sender.emit("destroyed");
        return;
      }
      const of = from.sent.filter(([ch]) => !what || ch === what);
      if (of.length === 0) return;
      const [ch, a] = pick(of);
      // a page loaded anew may be drawn in the same frame: then only the
      // batch's number tells
      const sameFrame =
        ch !== "batch:begin" &&
        (ch.startsWith("batch:") || a[1] !== undefined) &&
        log.length % 2 === 0;
      log.push(`late: ${ch}${sameFrame ? " (same frame)" : ""}`);
      late = true;
      void Promise.resolve(
        electron.handlers.get(`gladlog:${ch}`)!(
          { sender: from.sender, senderFrame: sameFrame ? {} : null },
          ...a,
        ),
      ).catch(() => {});
      await settle();
      late = false;
    },
    async stray(how = pick(STRAYS), what, id = pick(IDS)) {
      let ch: string;
      let a: unknown[];
      if (how === "again") {
        const of = win.sent.filter(
          ([c, [first]]) =>
            (!what ||
              (c === what &&
                (c !== "analysis:run" || // whose
                  (first as { matchId: string }).matchId === id))) &&
            (c !== "batch:begin" || inBatch),
        );
        if (of.length === 0) return;
        [ch, a] = pick(of);
      } else {
        if (how === "match" && (!inBatch || owned.has(id))) return;
        ch =
          what ??
          pick([
            "analysis:run",
            "analysis:deepen",
            "compare:run",
            ...(how === "match"
              ? []
              : [
                  "batch:begin",
                  "batch:own",
                  "batch:settle",
                  "batch:end",
                  "analysis:cancel",
                  "compare:cancel",
                ]),
          ]);
        if (ch === "batch:begin" && how === "number") return; // it has none
        const no = how === "number" ? number + pick([-1, 1]) : number;
        const { cached } = await invoke<{ cached: Cached | null }>(
          "analysis:getState",
          id,
        );
        a = {
          "analysis:run": [analysisInput(id), { id: no, skipAnalyzed: false }],
          "analysis:deepen": [
            {
              ...analysisInput(id),
              findings: cached?.findings ?? [],
              contentLang: language,
              packs,
            },
            no,
          ],
          "compare:run": [compareInput(id), { id: no, again: true }],
          "batch:begin": [[id]],
          "batch:own": [no, [id], id],
          "batch:settle": [no, [id]],
          "batch:end": [no, true],
          "analysis:cancel": [id, true],
          "compare:cancel": [id, true],
        }[ch]!;
      }
      log.push(`stray (${how}): ${ch} ${id}`);
      const running = live();
      const sender = how === "window" ? new EventEmitter() : win.sender;
      const handler = electron.handlers.get(`gladlog:${ch}`);
      if (!handler) return;
      const ask = async () => handler({ sender, senderFrame: {} }, ...a);
      late = how !== "again";
      void (ch === "analysis:deepen" ? whileDiving(ask) : ask()).then(
        (r) => {
          if (ch === "batch:begin" && r !== null)
            breaks("(iv) a second batch begins");
        },
        () => {},
      );
      await settle();
      late = false;
      for (const c of running)
        if (c.open && c.api.aborted())
          breaks(`(iv) stopped by such a message: ${c.kind} ${c.id}`);
    },
    async end(event) {
      log.push(event);
      await killPage();
      giveUp(); // the batch ended with its page
      win.sender.emit(event);
      goneWindows.push(win);
      if (event === "destroyed") {
        // with the window the app itself ends
        await shutDown();
        log.push("start again");
        return boot();
      }
      openWindow(event === "did-navigate" ? win.sender : undefined);
    },
    async quit() {
      await shutDown(async () => {
        w.mail();
        for (const c of live()) finish(c, pick(ENDS));
        await settle();
      });
      log.push("start again");
      boot();
    },
    settle,
  };

  // four matches of old with the habit of these: one more makes it due
  const learnDir = `${dir}-learn`;
  mkdirSync(learnDir);
  const meta = (id: string) => {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(
      join(dir, id, "meta.json"),
      JSON.stringify({
        id,
        kind: "match",
        bracket: "3v3",
        startTime: 1,
        result: "win",
      }),
    );
  };
  for (const id of IDS) meta(id);
  const older = createLearningService({
    getSettings: () => ({ anthropicApiKey: null, wowDirectory: null }) as never,
    matchesDir: dir,
    learningDir: learnDir,
    emit: () => {},
  });
  for (const id of ["o1", "o2", "o3", "o4"]) {
    meta(id);
    older.recordAnalysis({
      matchId: id,
      findings: [
        {
          eventIds: ["death:a:30"],
          severity: "high",
          category: "survival",
          title: "t",
          explanation: "x",
        },
      ],
      candidates: analysisInput(id).candidates as never,
    });
  }
  writeFileSync(join(learnDir, "backfill-done.json"), "{}");

  boot();
  // what is on disk from other days
  if (next() < 0.5) {
    for (const id of IDS)
      for (const lang of ["zh", "en"] as const)
        if (next() < 0.4) await w.analyzed(id, lang);
    await shutDown();
    log.push("another day");
    boot();
  }
  const opening =
    seed % 4 === 1 ? OPENINGS[(seed >> 2) % OPENINGS.length] : undefined;
  await opening?.(w);
  check();
  // most sequences wait for the tables now and then
  tables.slow = next() < 0.6;
  for (let i = 0; i < steps && broken.length === 0; i++) {
    const step = pick(STEPS);
    if (step === "batch") {
      if (next() < 0.3) w.publish();
      const items = ["m1", "m2", "r1"].filter(() => next() < 0.6);
      if (items.length > 0 && next() < 0.2) items.push(pick(items)); // twice
      w.batch(items, next() < 0.7);
    } else if (step === "cancel") w.cancel();
    else if (step === "open") w.open(pick(IDS));
    else if (step === "close") w.close(pick(IDS));
    else if (step === "mail") w.mail(Math.floor(next() * 100));
    else if (step === "answer") w.answer();
    else if (step === "load") w.load();
    else if (step === "language") w.language(language === "zh" ? "en" : "zh");
    else if (step === "click")
      w.click(pick(IDS), pick(["analysis", "compare"] as const));
    else if (step === "index") w.index(!indexed);
    else if (step === "reload") await w.end(pick(PAGE_ENDS));
    else if (step === "late") await w.late();
    else if (step === "stray") await w.stray();
    else if (step === "publish") w.publish();
    else if (step === "tour") {
      const id = pick(IDS);
      for (let n = 0; n < 3; n++) {
        w.language(language === "zh" ? "en" : "zh");
        w.open(id);
        await settle();
        w.mail();
        for (let k = 0; k < 3; k++) {
          await settle();
          w.load();
          await settle();
          w.answer((c) => c.id === id, "good");
        }
      }
    } else if (step === "quit" && next() < 0.3) await w.quit();
    else if (step === "wait") {
      const ms = pick([61_000, 301_000, 601_000]);
      log.push(`wait ${ms}`);
      await pass(ms);
    }
    await settle();
    check();
  }
  // Nothing waits for ever: with every call left alone, the batch still ends.
  tables.slow = false;
  for (let i = 0; i < 40 && getBatchStatus().running; i++) {
    for (const go of tables.waiting.splice(0)) go();
    await settle();
    await pass(301_000);
  }
  if (getBatchStatus().running) breaks("the batch never ends");
  check();
  await shutDown(); // nothing of it reaches the next sequence
  rmSync(dir, { recursive: true, force: true });
  rmSync(learnDir, { recursive: true, force: true });
  const n = (kind: Kind) => calls.filter((c) => c.kind === kind).length;
  return {
    broken,
    log,
    analysis: n("analysis"),
    dive: n("dive"),
    compare: n("compare"),
    learn: n("learn"),
    ...seen,
  };
}

beforeAll(async () => {
  await import("@anthropic-ai/sdk");
  await import("@gladlog/analysis/src/analysis/deepDive");
  const { ensureAnalysisData } =
    await import("@gladlog/analysis/src/data/ensure");
  await ensureAnalysisData();
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(Math, "random").mockReturnValue(0.5); // the SDK's jitter
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("批量的归属:随机事件序列", () => {
  // More of them, or others: GLADLOG_OWNERSHIP_SEEDS=from-to
  const [from, to] = (process.env["GLADLOG_OWNERSHIP_SEEDS"] ?? "1-300")
    .split("-")
    .map(Number) as [number, number];

  it("四条不变量都守住,批量总会结束", async () => {
    const seen = createHash("sha256");
    const total = {
      analysis: 0,
      dive: 0,
      compare: 0,
      learn: 0,
      byPage: 0,
      refused: 0,
      repairs: 0,
    };
    for (let seed = from; seed <= to; seed++) {
      const { broken, log, ...n } = await world(seed, 60);
      expect(broken[0]).toBeUndefined();
      seen.update(log.join("\n"));
      for (const k of Object.keys(total) as (keyof typeof total)[])
        total[k] += n[k];
    }
    // the same seeds are the same sequences: compare two runs of this
    if (process.env["GLADLOG_OWNERSHIP_SEEDS"])
      process.stdout.write(`${from}-${to} ${seen.digest("hex")}\n`);
    // it does get to every step; the page does get its own when it may, and
    // does ask when it may not
    for (const [k, n] of Object.entries(total))
      expect(n, k).toBeGreaterThan((to - from) / 5);
  }, 3_600_000);
});
