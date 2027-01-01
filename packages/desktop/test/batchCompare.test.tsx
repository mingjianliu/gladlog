// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { existsSync, mkdtempSync, readFileSync, chmodSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 批量在每一场的分析和深挖之后接着做同水平对比(第 6 单,用户裁决 2026-12-31:
// 批量跑完后首次打开不再自动付费)。真的批量驱动、真的两个主进程服务、真的两块
// 面板;只有模型回答、原始日志和分析输入是假的,每次模型调用都记一笔。

const prep = vi.hoisted(() => ({
  wait: null as null | (() => Promise<void>),
}));
vi.mock("../src/renderer/src/report/derive/rawStreamsCache", async (o) => ({
  ...(await o<object>()),
  ensureRawStreams: () => prep.wait?.() ?? Promise.resolve(),
}));
vi.mock("../src/renderer/src/report/derive/analysisInput", async (o) => ({
  ...(await o<object>()),
  buildAnalysisInput: (_s: unknown, matchId: string) => ({
    matchId,
    candidates: [
      {
        id: "death:a:30",
        type: "death",
        t: 30,
        unitNames: ["Me-R"],
        facts: { t: "30", unit: "Me-R" },
      },
    ],
    richContext: "ctx",
    spec: "Discipline Priest",
    ownerName: "Me-R",
  }),
  buildDeepenPacks: () => [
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
  ],
}));

import type { ReferenceCorpus } from "@gladlog/analysis";
import { METRIC_REVISIONS } from "@gladlog/analysis/src/compare/metricRevisions";

import { sendRequest } from "../src/main/aiQuit";
import { createAnalysisService } from "../src/main/analysis";
import {
  BATCH_WAIT_MS,
  createBatchOwnership,
} from "../src/main/batchOwnership";
import { createCompareService } from "../src/main/compare";
import { startAutoAnalyzeListener } from "../src/renderer/src/batch/autoAnalyze";
import {
  cancelBatch,
  dismissBatchSummary,
  getBatchStatus,
  startBatch,
} from "../src/renderer/src/batch/batchAnalysis";
import { BatchAnalyzeBar } from "../src/renderer/src/components/BatchAnalyzeBar";
import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import { ProComparisonVerified } from "../src/renderer/src/report/components/ProComparisonVerified";
import { StructuredAnalysisPanel } from "../src/renderer/src/report/components/StructuredAnalysisPanel";
import { buildDeepenPacks as realPacks } from "../src/renderer/src/report/derive/analysisInput";
import { buildCompareInput } from "../src/renderer/src/report/derive/compareInput";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

/** The mock above: it takes nothing. */
const buildDeepenPacks = realPacks as unknown as () => unknown[];
const source = loadRealMatchFixture();
const asked = buildCompareInput(source, "m1")!;
/** Two metrics the fixture's owner has a number for. */
const [ranked, other] = Object.keys(asked.healerMetrics).filter(
  (k) => k !== "healingGapSeconds" && asked.healerMetrics[k] !== null,
) as [string, string];
const dist = { p10: 0, p50: 1, p90: 2, n: 200 };
const corpus: ReferenceCorpus = {
  metricRevisions: METRIC_REVISIONS,
  wowPatchVersion: asked.wowBuild,
  builtAt: "now",
  sourceFloor: 2300,
  buildGroups: {},
  cells: [
    {
      spec: asked.spec,
      bracket: asked.bracket,
      archetype: "*",
      buildGroup: "*",
      sampleN: 200,
      insufficient: false,
      metrics: { [ranked]: dist, [other]: dist },
      exemplarCrises: [],
    },
  ],
};

type Kind = "analysis" | "dive" | "compare";
const good: Record<Kind, string> = {
  analysis: JSON.stringify([
    {
      eventIds: ["death:a:30"],
      severity: "high",
      category: "survival",
      title: "t",
      explanation: "You died at {{t}}s.",
    },
  ]),
  dive: JSON.stringify([
    {
      findingIndex: 0,
      title: "t",
      deepDive: "At {{p1.t}}s you ate {{p1.spell}}.",
      citedKeys: ["p1"],
    },
  ]),
  compare: `You are at {{${ranked}}}.`,
};
type Call = { kind: Kind; prompt: string; signal?: AbortSignal };

let dir: string;
let calls: Call[];
/** What a call of this kind waits for, or throws. */
let hold: Partial<Record<Kind, () => Promise<void>>>;
/** What this kind of call is answered with instead of `good`. */
let reply: Partial<Record<Kind, string>>;
let table: ReferenceCorpus;
let language: "zh" | "en";
let analysis: ReturnType<typeof createAnalysisService>;
let compare: ReturnType<typeof createCompareService>;
let ownership: ReturnType<typeof createBatchOwnership>;
let docs: Record<string, unknown>;
/** The index: round → lobby. */
let lobbies: Map<string, { lobbyId: string }>;
const listeners = new Map<string, Set<(d: never) => void>>();

const kindOf = (prompt: string): Kind =>
  prompt.includes(`{{${ranked}`) || prompt.includes(`{{${other}`)
    ? "compare"
    : prompt.includes("key=p1 ")
      ? "dive"
      : "analysis";

/** The app starts: nothing is known but what is on disk. */
function boot() {
  listeners.clear();
  const deps = {
    getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null, language }),
    matchesDir: dir,
    clientFactory: () => ({
      async *stream(p: {
        messages: { content: string }[];
        signal?: AbortSignal;
      }) {
        const prompt = p.messages.map((m) => m.content).join("\n");
        const kind = kindOf(prompt);
        if (!sendRequest()) throw new Error("aborted"); // as every client
        calls.push({ kind, prompt, signal: p.signal });
        await hold[kind]?.();
        yield { delta: reply[kind] ?? good[kind] };
      },
    }),
    emit: (ch: string, payload: unknown) => {
      for (const cb of listeners.get(ch) ?? []) cb(payload as never);
    },
  };
  ownership = createBatchOwnership({
    lobbies: () => lobbies,
    roundsOf: (id) => {
      const rounds = [...lobbies].filter(([, l]) => l.lobbyId === id);
      return rounds.length > 0 ? rounds.map(([round]) => round) : [id];
    },
    changed: () => deps.emit("gladlog:batch:changed", undefined),
  });
  analysis = createAnalysisService({ ...deps, ownership });
  compare = createCompareService({
    ...deps,
    ownership,
    loadCorpus: () => table,
    gameBuild: () => asked.wowBuild,
  });
  const on = (ch: string) => (cb: (d: never) => void) => {
    const set = listeners.get(ch) ?? new Set();
    listeners.set(ch, set.add(cb));
    return () => void set.delete(cb);
  };
  window.__gladlogFixture = {
    settings: { get: async () => ({ language }), save: async () => ({}) },
    matches: { get: async (id: string) => docs[id] ?? null },
    analysis: {
      ...analysis,
      onStage: on("gladlog:analysis:stage"),
      onDone: on("gladlog:analysis:done"),
      onError: on("gladlog:analysis:error"),
      onCancelled: on("gladlog:analysis:cancelled"),
      onDeepened: on("gladlog:analysis:deepened"),
    },
    batch: {
      begin: async (ids: string[]) => ownership.begin(ids),
      own: async (_id: number, ids: string[], item: string) =>
        ownership.own(ids, item),
      settle: async (_id: number, ids: string[]) => ownership.settle(ids),
      end: async (_id: number, cancelled: boolean) => ownership.end(cancelled),
      onChanged: on("gladlog:batch:changed"),
    },
    compare: {
      ...compare,
      onDelta: on("gladlog:compare:delta"),
      onDone: on("gladlog:compare:done"),
      onError: on("gladlog:compare:error"),
      onCancelled: on("gladlog:compare:cancelled"),
    },
  } as never;
}
const kinds = () => calls.map((c) => c.kind);
const batch = (o?: { skipAnalyzed: boolean }) =>
  startBatch([{ id: "m1", label: "A" as never }], o);
const counts = () => {
  const { ok, skipped, failed, compareFailed, done } = getBatchStatus();
  return { ok, skipped, failed, compareFailed, done };
};
const file = (id = "m1") => join(dir, id, "compare.json");
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 60)));
/** Opens the AI page of a match: how many calls that starts by itself. */
async function open(id = "m1", keep = false) {
  const before = calls.length;
  render(
    <LangProvider firstRunPicker={false}>
      <StructuredAnalysisPanel source={source} matchId={id} />
      <ProComparisonVerified source={source} matchId={id} hideActions />
    </LangProvider>,
  );
  await settle();
  const started = kinds().slice(before);
  if (!keep) cleanup();
  return started;
}
/** A gate for `hold`. */
const gate = () => {
  let go!: () => void;
  const wait = new Promise<void>((r) => (go = r));
  return { go, wait: () => wait };
};
const reached = (n: number) =>
  vi.waitFor(() => expect(calls).toHaveLength(n), { timeout: 3_000 });

beforeEach(() => {
  expect(getBatchStatus().running).toBe(false);
  dir = mkdtempSync(join(tmpdir(), "gl-batchcmp-"));
  calls = [];
  hold = {};
  prep.wait = null;
  reply = {};
  table = corpus;
  language = "zh";
  lobbies = new Map();
  docs = { m1: { kind: "match", data: source } };
  boot();
});
afterEach(() => {
  cleanup();
  rmSync(dir, { recursive: true, force: true });
});

describe("批量跑完的一场", () => {
  it("一场 3 次调用,依次是分析、深挖、对比;重开应用后首次打开 0 次", async () => {
    await batch();
    expect(kinds()).toEqual(["analysis", "dive", "compare"]);
    expect(counts()).toEqual({
      ok: 1,
      skipped: 0,
      failed: 0,
      compareFailed: 0,
      done: 1,
    });
    expect(await open()).toEqual([]);
    boot();
    expect(await open()).toEqual([]);
    // the page does start what is missing: the count above can see it
    rmSync(file());
    boot();
    expect(await open()).toEqual(["compare"]);
  });

  // 第 6 单复审 t6r5
  it("深挖出错:首轮原样,不算深挖过;这次运行里不再自动起,重开应用后补一次", async () => {
    hold.dive = () => Promise.reject(new Error("boom"));
    await batch();
    expect(kinds()).toEqual(["analysis", "dive", "compare"]);
    const { cached } = await analysis.getState("m1");
    expect(cached).toMatchObject({ findings: [{ eventIds: ["death:a:30"] }] });
    expect(cached!.deepened).toBeUndefined();
    delete hold.dive;
    expect(await open()).toEqual([]);
    boot();
    expect(await open()).toEqual(["dive"]);
    expect((await analysis.getState("m1")).cached!.deepened).toBe(true);
  });

  it("同一场排了两次:只做一次,只算一场", async () => {
    docs.m2 = docs.m1;
    hold.analysis = () => Promise.reject(new Error("boom"));
    await startBatch(
      ["m1", "m1", "m2"].map((id) => ({ id, label: id as never })),
      { skipAnalyzed: false },
    );
    expect(kinds()).toEqual(["analysis", "analysis"]);
    expect(counts()).toMatchObject({ failed: 2, done: 2 });
  });

  it("主进程不收这一批:什么都不起,批量条收住", async () => {
    ownership.begin(["other"]);
    window.__gladlogFixture!.batch!.begin = async () => null;
    await batch();
    expect(calls).toEqual([]);
    expect(getBatchStatus()).toMatchObject({ running: false, done: 0 });
    expect(ownership.hold("other")).toBe("batch");
  });

  it("单排按轮:每轮 3 次;已分析缺对比的那一轮只补对比", async () => {
    const round = (id: string) => ({ ...source, id });
    docs.lobby = {
      kind: "shuffle",
      data: { rounds: [round("r1"), round("r2")] },
    };
    await startBatch([{ id: "lobby", label: "L" as never }]);
    expect(kinds().sort()).toEqual(
      ["analysis", "dive", "compare", "analysis", "dive", "compare"].sort(),
    );
    rmSync(file("r2"));
    calls = [];
    boot();
    await startBatch([{ id: "lobby", label: "L" as never }]);
    expect(kinds()).toEqual(["compare"]);
    expect(counts()).toMatchObject({ skipped: 1, compareFailed: 0, done: 1 });
    boot();
    for (const id of ["r1", "r2"]) expect(await open(id)).toEqual([]);
  });

  it("对比还没完:这一场不算做完", async () => {
    const g = gate();
    hold.compare = g.wait;
    const b = batch();
    await reached(3);
    expect(getBatchStatus()).toMatchObject({ running: true, done: 0 });
    g.go();
    await b;
    expect(getBatchStatus()).toMatchObject({ running: false, done: 1 });
  });

  it("等新参照表的指标:批量也不比,提问里没有它,结果里记着它", async () => {
    table = {
      ...corpus,
      metricRevisions: {
        [asked.spec]: { ...METRIC_REVISIONS[asked.spec], [other]: 9 },
      },
    };
    await batch();
    const prompt = calls.find((c) => c.kind === "compare")!.prompt;
    expect(prompt).toContain(`{{${ranked}`);
    expect(prompt).not.toContain(`{{${other}`);
    const { verifiedComparison: vc } = JSON.parse(
      readFileSync(file(), "utf-8"),
    ).result;
    expect(vc.dims.map((d: { key: string }) => d.key)).toEqual([ranked]);
    expect(vc.pending.map((p: { key: string }) => p.key)).toEqual([other]);
  });

  it("重新分析:对比也重做;途中别人刚做好的不再做一次", async () => {
    await batch();
    calls = [];
    await new Promise((r) => setTimeout(r, 5));
    await batch({ skipAnalyzed: false });
    expect(kinds()).toEqual(["analysis", "dive", "compare"]);

    calls = [];
    await new Promise((r) => setTimeout(r, 5));
    const g = gate();
    hold.dive = g.wait;
    const b = batch({ skipAnalyzed: false });
    await reached(2);
    await compare.run(asked);
    g.go();
    await b;
    expect(kinds()).toEqual(["analysis", "dive", "compare"]);
  });

  it("深挖途中换了界面语言:不起对比", async () => {
    hold.dive = async () => void (language = "en");
    await batch();
    expect(kinds()).toEqual(["analysis", "dive"]);
    expect(counts()).toMatchObject({ ok: 1, compareFailed: 0 });
  });
});

describe("对比没做成", () => {
  it("报错:分析照样算成功,另记一场;同一次运行里不自动重来,重启后补", async () => {
    hold.compare = () => Promise.reject(new Error("boom"));
    await batch();
    expect(counts()).toEqual({
      ok: 1,
      skipped: 0,
      failed: 0,
      compareFailed: 1,
      done: 1,
    });
    expect(existsSync(file())).toBe(false);
    expect(await open()).toEqual([]);
    boot();
    delete hold.compare;
    expect(await open()).toEqual(["compare"]);
  });

  it("没有参照表:也记,不调用模型", async () => {
    table = null as never;
    await batch();
    expect(kinds()).toEqual(["analysis", "dive"]);
    expect(counts()).toMatchObject({ ok: 1, compareFailed: 1 });
  });

  it("批量正常结束:账也结了,这一批付过的不再挡着以后", async () => {
    hold.compare = () => Promise.reject(new Error("boom"));
    await batch();
    ownership.clicked("m1", "compare"); // it failed, too
    expect(ownership.mayAuto("m1", "compare", "zh")).toBe(true);
  });

  it("下一批从零记起", async () => {
    hold.compare = () => Promise.reject(new Error("boom"));
    await batch();
    delete hold.compare;
    await batch();
    expect(counts()).toMatchObject({ skipped: 1, compareFailed: 0 });
  });
});

describe("用户自己在分析这一场", () => {
  const mine = () =>
    analysis.run({
      matchId: "m1",
      candidates: [
        {
          id: "death:a:30",
          type: "death",
          t: 30,
          unitNames: ["Me-R"],
          facts: { t: "30", unit: "Me-R" },
        },
      ],
      richContext: "ctx",
      spec: "Discipline Priest",
    } as never);

  it("分析正在跑、取消批量之后又点了一次:点击算数,这一场不再停着", async () => {
    hold.analysis = () => new Promise(() => {});
    void mine();
    await settle();
    ownership.begin(["m1"]);
    ownership.end(true);
    expect(ownership.hold("m1")).toBe("stopped");
    expect(await mine()).toBe(false);
    expect(ownership.hold("m1")).toBeNull();
  });

  it.each([true, false])(
    "批量到时已经在跑:等它,再补深挖和对比,不重做分析(跳过已分析 %s)",
    async (skipAnalyzed) => {
      const g = gate();
      hold.analysis = g.wait;
      const run = mine();
      await reached(1);
      const b = batch({ skipAnalyzed });
      await settle();
      expect(calls).toHaveLength(1);
      expect(getBatchStatus()).toMatchObject({ running: true, done: 0 });
      g.go();
      await run;
      await b;
      expect(kinds()).toEqual(["analysis", "dive", "compare"]);
      expect(counts()).toMatchObject({ skipped: 1, compareFailed: 0 });
    },
  );

  it("批量准备的时候才点:也一样", async () => {
    const g = gate();
    prep.wait = g.wait;
    const b = batch({ skipAnalyzed: false });
    await settle();
    const run = mine();
    g.go();
    await run;
    await b;
    expect(kinds()).toEqual(["analysis", "dive", "compare"]);
    expect(counts()).toMatchObject({ skipped: 1, compareFailed: 0 });
  });

  it("批量准备的时候点、而且先做完了:重新分析也不再付一次分析", async () => {
    const g = gate();
    prep.wait = g.wait;
    const b = batch({ skipAnalyzed: false });
    await settle();
    await mine();
    g.go();
    await b;
    expect(kinds()).toEqual(["analysis", "dive", "compare"]);
    expect(counts()).toMatchObject({ skipped: 1, compareFailed: 0 });
  });

  it("一直没完:等到上限就不等了,不停它、不另起,记一场未完成", async () => {
    vi.useFakeTimers();
    try {
      hold.analysis = () => new Promise(() => {});
      void mine();
      await vi.advanceTimersByTimeAsync(5);
      const b = batch();
      await vi.advanceTimersByTimeAsync(BATCH_WAIT_MS - 1_000);
      expect(getBatchStatus().running).toBe(true);
      await vi.advanceTimersByTimeAsync(2_000);
      await b;
      expect(calls).toHaveLength(1);
      expect(calls[0]!.signal!.aborted).toBe(false);
      expect(counts()).toMatchObject({ skipped: 1, compareFailed: 1 });
      await analysis.cancel();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("取消", () => {
  it.each(["analysis", "dive"] as const)(
    "%s 在跑时取消:不再起对比",
    async (kind) => {
      hold[kind] = () => new Promise(() => {});
      const b = batch();
      await reached(kind === "analysis" ? 1 : 2);
      cancelBatch();
      await b;
      expect(kinds()).not.toContain("compare");
      expect(counts().compareFailed).toBe(0);
    },
  );

  it("对比在跑时取消:调用中止、不等后端,不存,不记失败;同一次运行里打开不补,重启后补", async () => {
    hold.compare = () => new Promise(() => {});
    const b = batch();
    await reached(3);
    cancelBatch();
    await b;
    expect(calls[2]!.signal!.aborted).toBe(true);
    expect(existsSync(file())).toBe(false);
    expect((await compare.getState("m1")).phase).toBe("idle");
    expect(counts()).toMatchObject({ ok: 1, failed: 0, compareFailed: 0 });
    delete hold.compare;
    expect(await open()).toEqual([]);
    boot();
    expect(await open()).toEqual(["compare"]);
  });

  it("这一场的页面正开着:取消后回到空态,不当场又起一次", async () => {
    hold.compare = () => new Promise(() => {});
    const b = batch();
    await reached(3);
    expect(await open("m1", true)).toEqual([]);
    const empty = () =>
      document.querySelector("[data-testid=cohort-empty]")!.textContent!;
    expect(empty()).toContain("正在与同水平高手对比");
    cancelBatch();
    await b;
    await waitFor(() => expect(empty()).toContain("本场还没有群体对比结果"));
    await settle();
    expect(calls).toHaveLength(3);
  });

  it("用户自己起的对比:批量等它,取消批量也不碰它", async () => {
    const dive = gate();
    const mine = gate();
    hold.dive = dive.wait;
    hold.compare = mine.wait;
    const b = batch();
    await reached(2);
    const run = compare.run(asked);
    await reached(3);
    dive.go();
    await settle();
    expect(getBatchStatus().running).toBe(true); // it waits for the user's
    cancelBatch();
    await b;
    expect(calls).toHaveLength(3);
    expect(counts()).toMatchObject({ ok: 1, compareFailed: 0 });
    expect(calls[2]!.signal!.aborted).toBe(false);
    mine.go();
    expect(await run).toBe("saved");
  });
});

// 第 6 单第 1 轮复审:四条各按它的复现来。
describe("复审 t6r1", () => {
  /** The page's next `analysis.getState`, answered late. */
  const lateState = () => {
    const late = gate();
    const { analysis: page } = window.__gladlogFixture as never as {
      analysis: { getState(id: string): Promise<unknown> };
    };
    const real = page.getState;
    let asked = false;
    page.getState = async (id) => {
      page.getState = real; // only this one
      const state = await real.call(page, id);
      asked = true;
      await late.wait();
      return state;
    };
    return {
      asked: () => vi.waitFor(() => expect(asked).toBe(true)),
      answer: late.go,
    };
  };
  const openComparison = (id = "m1") =>
    render(
      <LangProvider firstRunPicker={false}>
        <ProComparisonVerified source={source} matchId={id} hideActions />
      </LangProvider>,
    );

  /** An analysis with its deep dive, and no comparison; the app restarted. */
  const analyzedOnly = async () => {
    hold.compare = () => Promise.reject(new Error("boom"));
    await batch();
    delete hold.compare;
    calls = [];
    boot();
  };
  const lobby = () => {
    docs.lobby = {
      kind: "shuffle",
      data: { rounds: [{ ...source, id: "m1" }] },
    };
    lobbies.set("m1", { lobbyId: "lobby" });
    return startBatch([{ id: "lobby", label: "L" as never }]);
  };

  it("P1-1:页面正要自动补时批量开始又取消:迟到的那次不起;重启后打开才补", async () => {
    await analyzedOnly();
    const state = lateState();
    openComparison();
    await state.asked();
    const b = lobby();
    cancelBatch();
    await b;
    state.answer();
    await settle();
    expect(calls).toHaveLength(0);
    cleanup();
    expect(await open()).toEqual([]);
    boot();
    expect(await open()).toEqual(["compare"]);
  });

  it("P1-2:批量深挖时打开页面:自动补不起;批量自己的那次失败后也不再付", async () => {
    const dive = gate();
    hold.dive = dive.wait;
    hold.compare = () => Promise.reject(new Error("boom"));
    const b = batch();
    await reached(2);
    openComparison();
    await settle();
    expect(kinds()).toEqual(["analysis", "dive"]);
    expect(document.body.textContent).toContain("批量处理中");
    dive.go();
    await b;
    await settle();
    expect(kinds()).toEqual(["analysis", "dive", "compare"]);
    expect(counts()).toMatchObject({ ok: 1, compareFailed: 1 });
    cleanup();
    expect(await open()).toEqual([]);
  });

  it("P1-3a:中文对比在跑时切到英文:英文批量等它完、再做英文的;重启后打开 0 次", async () => {
    const zh = gate();
    hold.compare = zh.wait;
    const mine = compare.run(asked);
    await reached(1);
    language = "en";
    delete hold.compare;
    const b = batch();
    await reached(3);
    await settle();
    expect(kinds()).toEqual(["compare", "analysis", "dive"]);
    expect(getBatchStatus().running).toBe(true);
    zh.go();
    await mine;
    await b;
    expect(kinds()).toEqual(["compare", "analysis", "dive", "compare"]);
    expect(counts()).toMatchObject({ ok: 1, compareFailed: 0 });
    expect(JSON.parse(readFileSync(file(), "utf-8")).language).toBe("en");
    boot();
    expect(await open()).toEqual([]);
  });

  it("P1-3b:问完分析、对比还没到主进程时换语言:批量和页面都不起", async () => {
    const real = compare.run;
    const { compare: page } = window.__gladlogFixture as never as {
      compare: { run: typeof real };
    };
    page.run = (...a) => {
      language = "en";
      return real(...a);
    };
    await batch();
    expect(kinds()).toEqual(["analysis", "dive"]);
    expect(counts()).toMatchObject({ ok: 1, compareFailed: 0 });
    language = "zh";
    openComparison();
    await settle();
    expect(calls).toHaveLength(2);
    expect(existsSync(file())).toBe(false);
  });

  it("P2:上次取消留下、缺深挖的一轮:批量先补深挖再补对比,原来的分析不动;重启后打开 0 次", async () => {
    docs.lobby = {
      kind: "shuffle",
      data: { rounds: [{ ...source, id: "r1" }] },
    };
    const lobby = () => startBatch([{ id: "lobby", label: "L" as never }]);
    hold.dive = () => new Promise(() => {});
    const first = lobby();
    await reached(2);
    cancelBatch();
    await first;
    delete hold.dive;
    calls = [];
    boot();
    await lobby();
    expect(kinds()).toEqual(["dive", "compare"]);
    expect(counts()).toMatchObject({ ok: 0, skipped: 1, failed: 0 });
    boot();
    expect(await open("r1")).toEqual([]);
  });

  // ---- 第 2 轮(t6r2)----
  // ⑥ ⑦ 在 src/main/apiStream.test.ts;③ 的「同一毫秒」没有了:判断里不再有时钟

  it("t6r2 ①:批量在等中文对比时取消,挂着的页面重新同步:不起英文的,缓存不被盖", async () => {
    await batch(); // the Chinese analysis
    calls = [];
    const zh = gate();
    hold.compare = zh.wait;
    const mine = compare.run(asked);
    await reached(1);
    language = "en";
    hold.dive = undefined;
    const b = batch();
    await reached(3); // the English analysis and dive
    openComparison();
    await settle();
    cancelBatch();
    await b;
    zh.go();
    await mine;
    await settle();
    expect(kinds()).toEqual(["compare", "analysis", "dive"]);
    expect(JSON.parse(readFileSync(file(), "utf-8")).language).toBe("zh");
  });

  it("t6r2 ②:页面自动起的对比在路上,批量开始又取消,草稿没过核对:不再付修复", async () => {
    await analyzedOnly();
    const g = gate();
    hold.compare = g.wait;
    reply.compare = "You are at 83%.";
    openComparison();
    await reached(1);
    const b = lobby();
    cancelBatch();
    await b;
    g.go();
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("t6r2 ③:批量还没轮到的一轮,页面打开也不自动付;轮到时各付一次", async () => {
    const ids = ["r1", "r2", "r3", "r4", "r5"];
    docs.lobby = {
      kind: "shuffle",
      data: { rounds: ids.map((id) => ({ ...source, id })) },
    };
    for (const id of ids) lobbies.set(id, { lobbyId: "lobby" });
    const all = () => startBatch([{ id: "lobby", label: "L" as never }]);
    hold.compare = () => Promise.reject(new Error("boom"));
    await all();
    expect(counts()).toMatchObject({ ok: 1, compareFailed: 1 });
    calls = [];
    boot();
    const g = gate();
    hold.compare = async () => {
      await g.wait();
      throw new Error("boom");
    };
    const b = all();
    await reached(1); // one match is one lane: r1
    expect(await open("r5")).toEqual([]);
    language = "en";
    expect(await open("r5")).toEqual([]);
    language = "zh";
    g.go();
    await b;
    expect(calls).toHaveLength(5);
    expect(await open("r5")).toEqual([]);
  });

  it("索引里还没有的单排:批量打开它以后,后面的轮次也归批量;落定的一场放开", async () => {
    docs.lobby = {
      kind: "shuffle",
      data: { rounds: ["r1", "r2"].map((id) => ({ ...source, id })) },
    };
    const g = gate();
    hold.analysis = g.wait;
    const b = startBatch([{ id: "lobby", label: "L" as never }]);
    await reached(1);
    expect(await compare.getState("r2")).toEqual({
      phase: "idle",
      hold: "batch",
    });
    const second = gate();
    hold.analysis = second.wait;
    g.go();
    await reached(4); // r1's three, and r2's analysis
    expect(ownership.hold("r1")).toBeNull();
    expect(ownership.hold("r2")).toBe("batch");
    second.go();
    await b;
  });

  it.each([
    ["页面自动起的", 1],
    ["批量的", 2],
  ])("深挖的回答没过核对,%s:付 %i 次", async (by, paid) => {
    reply.dive = JSON.stringify([
      {
        findingIndex: 0,
        title: "t",
        deepDive: "You ate Fear at 40s.",
        citedKeys: ["p1"],
      },
    ]);
    if (by === "批量的") {
      await batch();
      expect(kinds()).toEqual(["analysis", "dive", "dive", "compare"]);
      return;
    }
    hold.dive = () => new Promise(() => {});
    const first = batch();
    await reached(2);
    cancelBatch();
    await first;
    calls = [];
    boot();
    const g = gate();
    hold.dive = g.wait;
    hold.compare = () => new Promise(() => {});
    await open("m1", true);
    const b = lobby();
    cancelBatch();
    await b;
    g.go();
    await settle();
    expect(kinds().filter((k) => k === "dive")).toHaveLength(paid);
  });

  it("页面早先起的深挖一直没完:批量等到上限,不起对比,记一场未完成", async () => {
    hold.dive = () => new Promise(() => {});
    const first = batch();
    await reached(2);
    cancelBatch();
    await first;
    calls = [];
    boot();
    await open("m1", true);
    await compare.cancel();
    calls = calls.filter((c) => c.kind === "dive");
    vi.useFakeTimers();
    try {
      const b = lobby();
      await vi.advanceTimersByTimeAsync(BATCH_WAIT_MS + 1_000);
      await b;
      expect(kinds()).toEqual(["dive"]);
      expect(counts()).toMatchObject({ skipped: 1, compareFailed: 1 });
      await analysis.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it("t6r2 ④:页面在批量深挖时打开、取消之后才拿到状态:不重起深挖", async () => {
    hold.dive = () => new Promise(() => {});
    const b = batch();
    await reached(2);
    const state = lateState();
    render(
      <LangProvider firstRunPicker={false}>
        <StructuredAnalysisPanel source={source} matchId="m1" />
      </LangProvider>,
    );
    await state.asked();
    cancelBatch();
    await b;
    state.answer();
    await settle();
    expect(kinds()).toEqual(["analysis", "dive"]);
  });

  it("t6r2 ⑤:批量读过这一轮之后,页面来要它缺的深挖、又出错:只付一次", async () => {
    hold.dive = () => new Promise(() => {});
    const first = batch();
    await reached(2);
    cancelBatch();
    await first;
    calls = [];
    boot();
    const g = gate();
    prep.wait = g.wait;
    hold.dive = () => Promise.reject(new Error("boom"));
    const b = lobby();
    await settle(); // it has read the round, and reads the raw log
    await open();
    g.go();
    await b;
    expect(kinds().sort()).toEqual(["compare", "dive"]);
  });

  it("批量拥有的一场,页面抢先来要:当场拒绝,不占着这一场,批量自己的照做", async () => {
    await analyzedOnly();
    rmSync(join(dir, "m1"), { recursive: true });
    hold.dive = () => new Promise(() => {});
    const first = batch();
    await reached(2);
    cancelBatch();
    await first;
    delete hold.dive;
    calls = [];
    boot();
    const { findings } = (await analysis.getState("m1")).cached!;
    const ask = (byBatch?: boolean) =>
      analysis.deepen(
        {
          matchId: "m1",
          findings,
          packs: buildDeepenPacks() as never,
          spec: "x",
          contentLang: "zh",
        },
        byBatch ? 1 : undefined,
      );
    ownership.begin(["m1"]);
    void ask();
    void compare.run({ ...asked, autoTriggered: true });
    expect((await compare.getState("m1")).phase).toBe("idle"); // not "running"
    await ask(true);
    expect(kinds()).toEqual(["dive"]);
  });

  it("批量的深挖没存下来:同一批不付第二次,下一批再付", async () => {
    hold.dive = () => new Promise(() => {});
    const first = batch();
    await reached(2);
    cancelBatch();
    await first;
    delete hold.dive;
    calls = [];
    boot();
    const { findings } = (await analysis.getState("m1")).cached!;
    const ask = (id: number) =>
      analysis.deepen(
        {
          matchId: "m1",
          findings,
          packs: buildDeepenPacks() as never,
          spec: "x",
          contentLang: "zh",
        },
        id,
      );
    chmodSync(join(dir, "m1"), 0o500);
    try {
      const id = ownership.begin(["m1"]);
      await ask(id);
      await ask(id);
      expect(kinds()).toEqual(["dive"]);
      await ask(ownership.begin(["m1"]));
      expect(kinds()).toEqual(["dive", "dive"]);
    } finally {
      chmodSync(join(dir, "m1"), 0o700);
    }
  });

  it("深挖已经放行、还在载入时批量取消:不付,也不记成深挖过;用户点过才补", async () => {
    hold.dive = () => new Promise(() => {});
    const first = batch();
    await reached(2);
    cancelBatch();
    await first;
    delete hold.dive;
    calls = [];
    boot();
    const ask = async () =>
      analysis.deepen({
        matchId: "m1",
        findings: (await analysis.getState("m1")).cached!.findings,
        packs: buildDeepenPacks() as never,
        spec: "x",
        contentLang: "zh",
      });
    const asked = ask();
    await Promise.resolve(); // it reads the state
    await Promise.resolve();
    ownership.begin(["m1"]);
    ownership.end(true);
    await asked;
    expect(calls).toHaveLength(0);
    const deepened = async () =>
      (await analysis.getState("m1")).cached!.deepened === true;
    expect(await deepened()).toBe(false);
    ownership.clicked("m1", "compare");
    await ask();
    expect(kinds()).toEqual(["dive"]);
    expect(await deepened()).toBe(true);
  });

  it("深挖过的一轮:谁拿着旧快照来要,主进程都不再付", async () => {
    hold.dive = () => new Promise(() => {});
    const first = batch();
    await reached(2);
    cancelBatch();
    await first;
    // it has nothing to add: the findings stay word for word the old copy's
    delete hold.dive;
    reply.dive = "[]";
    boot();
    const stale = (await analysis.getState("m1")).cached!;
    const ask = (batch?: number) =>
      analysis.deepen(
        {
          matchId: "m1",
          findings: stale.findings,
          packs: buildDeepenPacks() as never,
          spec: "x",
          contentLang: "zh",
        },
        batch,
      );
    calls = [];
    await ask();
    expect(kinds()).toEqual(["dive"]);
    const now = (await analysis.getState("m1")).cached!;
    expect(now).toMatchObject({ findings: stale.findings, deepened: true });
    await ask();
    await ask(ownership.begin(["m1"]));
    expect(calls).toHaveLength(1);
  });
});

// 第 6 单复审 t6r6:点「开始」要先查哪些分析过,查完才起
describe("点了「开始」、还没起的那一段", () => {
  /** The bar with m1 ticked; each look-up of what is analyzed waits for its
   * turn, and answers what was so when it was asked: nothing. */
  const bar = async () => {
    dismissBatchSummary(); // of the test before
    const lookUps: Array<() => void> = [];
    window.__gladlogFixture!.analysis!.listAnalyzed = () =>
      new Promise((res) => lookUps.push(() => res([])));
    const cleared = vi.fn();
    const meta = { id: "m1", kind: "match", bracket: "3v3", startTime: 1e12 };
    render(
      <LangProvider firstRunPicker={false}>
        <BatchAnalyzeBar
          metas={[meta] as never}
          selected={new Set(["m1"])}
          onClearSelected={cleared}
        />
      </LangProvider>,
    );
    await settle(); // the language
    const start = document.querySelector(".batch-start")!;
    return { lookUps, cleared, start };
  };
  /** 自动分析新对局 is on; a live m2 can arrive. */
  const autoAnalysis = () => {
    docs.m2 = docs.m1;
    let stored!: (meta: unknown) => void;
    Object.assign(window.__gladlogFixture!, {
      settings: { get: async () => ({ language, autoAnalyzeNew: true }) },
      logs: {
        onMatchStored: (cb: typeof stored) => {
          stored = cb;
          return () => {};
        },
      },
    });
    const stop = startAutoAnalyzeListener();
    const arrives = () => stored({ id: "m2", live: true, startTime: 2e12 });
    return { arrives, stop };
  };
  const over = () =>
    vi.waitFor(() => expect(getBatchStatus().running).toBe(false));

  it.each(["analysis", "compare"] as const)(
    "连点两下,%s 在跑时取消:第二下不再起一批",
    async (during) => {
      const g = gate();
      hold[during] = g.wait;
      const { lookUps, start } = await bar();
      fireEvent.click(start);
      fireEvent.click(start);
      await act(async () => lookUps[0]!());
      await vi.waitFor(() => expect(kinds()).toContain(during));
      const paid = kinds();
      fireEvent.click(screen.getByText("取消"));
      g.go();
      await act(over);
      await act(async () => lookUps[1]?.());
      await settle();
      await act(over);
      expect(kinds()).toEqual(paid);
    },
  );

  it("这时来了要自动分析的新对局:手动选的先跑,新的等它完,两批都做", async () => {
    const g = gate();
    hold.analysis = g.wait; // whichever is first is still running
    const live = autoAnalysis();
    const { lookUps, cleared, start } = await bar();
    fireEvent.click(start);
    await act(async () => live.arrives());
    await settle();
    expect(cleared).not.toHaveBeenCalled();
    await act(async () => lookUps[0]!());
    await settle();
    g.go();
    await act(() => vi.waitFor(() => expect(calls).toHaveLength(6)));
    await act(over);
    live.stop();
    expect(cleared).toHaveBeenCalledTimes(1);
    for (const id of ["m1", "m2"])
      expect((await analysis.getState(id)).cached).toMatchObject({
        deepened: true,
      });
    expect(calls).toHaveLength(6);
  });

  it("查完没有要跑的:放开,等着的新对局接着起", async () => {
    const live = autoAnalysis();
    const { start } = await bar();
    let answer!: (ids: string[]) => void;
    window.__gladlogFixture!.analysis!.listAnalyzed = () =>
      new Promise((res) => (answer = res));
    fireEvent.click(start);
    await act(async () => live.arrives());
    await settle();
    expect(calls).toHaveLength(0);
    await act(async () => answer(["m1"]));
    await act(() => vi.waitFor(() => expect(calls).toHaveLength(3)));
    await act(over);
    live.stop();
    expect((await analysis.getState("m2")).cached).toMatchObject({
      deepened: true,
    });
  });
});
