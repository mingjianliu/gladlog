// @vitest-environment jsdom
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 批量准备一场时(读原始日志可能要几秒)用户取消、或自己点了分析(第 5 单复审
// #6)。真的批量驱动 + 真的主进程服务,只有模型回答和原始日志是假的。

const prep = vi.hoisted(() => ({ wait: null as null | Promise<void> }));
vi.mock("../src/renderer/src/report/derive/rawStreamsCache", () => ({
  ensureRawStreams: () => prep.wait ?? Promise.resolve(),
}));
vi.mock("../src/renderer/src/report/derive/analysisInput", () => ({
  buildAnalysisInput: (_s: unknown, matchId: string) => input(matchId),
  buildDeepenPacks: () => [{ findingIndex: 0 }],
}));

import { createAnalysisService } from "../src/main/analysis";
import { createBatchOwnership } from "../src/main/batchOwnership";
import {
  cancelBatch,
  getBatchStatus,
  startBatch,
} from "../src/renderer/src/batch/batchAnalysis";
import type { SentPayload } from "./support/sentPayload";

const input = (matchId = "m1") => ({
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
  richContext: "ctx",
  spec: "Discipline Priest",
});
const pack = {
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
};
const reply = (title: string) =>
  JSON.stringify([
    {
      eventIds: ["death:a:30"],
      severity: "med",
      category: "survival",
      title,
      explanation: "You died at {{t}}s.",
    },
  ]);
const tick = () => new Promise<void>((r) => setTimeout(r, 5));

function setup(o: { aiSelfReview?: boolean } = {}) {
  /** Model calls whose stream was closed. */
  const closed = { n: 0 };
  /** Set: the settings cannot be read. */
  const broken = { settings: false };
  /** One entry per model call: answer it with a reply. */
  const calls: Array<(r: string) => void> = [];
  /** The abort signal each model call got. */
  const signals: Array<AbortSignal | undefined> = [];
  const done = new Set<(d: SentPayload) => void>();
  const cancelled: string[] = [];
  const ownership = createBatchOwnership();
  const s = createAnalysisService({
    ownership,
    getSettings: () => {
      if (broken.settings) throw new Error("settings");
      return { anthropicApiKey: "k", wowDirectory: null, ...o };
    },
    matchesDir: mkdtempSync(join(tmpdir(), "gl-batch-")),
    clientFactory: () => ({
      async *stream(p: { signal?: AbortSignal }) {
        signals.push(p.signal);
        try {
          yield { delta: await new Promise<string>((r) => calls.push(r)) };
        } finally {
          closed.n++;
        }
      },
    }),
    emit: (ch, payload) => {
      const p = payload as SentPayload;
      if (ch === "gladlog:analysis:done") for (const cb of done) cb(p);
      if (ch === "gladlog:analysis:cancelled") cancelled.push(p.matchId);
    },
  });
  const deepen = vi.fn(async () => {});
  let getState = (id: string) => s.getState(id);
  window.__gladlogFixture = {
    matches: {
      get: async () => ({ kind: "match", data: { units: {} } }),
    },
    batch: {
      begin: async (items: string[]) => ownership.begin(items),
      own: async (_id: number, units: string[], item: string) =>
        ownership.own(units, item),
      settle: async (_id: number, units: string[]) => ownership.settle(units),
      end: async (_id: number, cancelled: boolean) => ownership.end(cancelled),
    },
    analysis: {
      run: s.run,
      cancel: (...a: Parameters<typeof s.cancel>) => s.cancel(...a),
      idle: (id: string) => s.idle(id),
      getState: (id: string) => getState(id),
      getCached: (id: string) => s.getCached(id),
      deepen,
      onDone: (cb: (d: SentPayload) => void) => {
        done.add(cb);
        return () => done.delete(cb);
      },
    },
  } as never;
  const title = async () => (await s.getCached("m1"))?.findings[0]?.title;
  return {
    s,
    ownership,
    calls,
    signals,
    closed,
    broken,
    cancelled,
    deepen,
    title,
    holdState: (g: typeof getState) => (getState = g),
  };
}
const batch = (o?: { skipAnalyzed: boolean }) =>
  startBatch([{ id: "m1", label: "A" as never }], o);
const counts = () => {
  const { ok, skipped, failed, done } = getBatchStatus();
  return { ok, skipped, failed, done };
};

let release: () => void;
beforeEach(() => {
  expect(getBatchStatus().running).toBe(false);
  prep.wait = new Promise((r) => (release = r));
});

describe("批量正在准备一场", () => {
  it("这时取消:不发起分析,也不记成失败", async () => {
    const h = setup();
    const b = batch();
    await tick();
    cancelBatch();
    release();
    await tick();
    h.calls.forEach((c) => c(reply("批量")));
    await b;
    expect(h.calls).toHaveLength(0);
    expect(await h.title()).toBeUndefined();
    expect(counts()).toEqual({ ok: 0, skipped: 0, failed: 0, done: 0 });
  });

  it("这时用户自己点了分析:批量让开,只留手动那一轮", async () => {
    const h = setup();
    const b = batch();
    await tick();
    const mine = h.s.run(input());
    await tick();
    release();
    await tick();
    h.calls.forEach((c, i) => c(reply(i === 0 ? "手动" : "批量")));
    await Promise.all([b, mine]);
    expect(h.calls).toHaveLength(1);
    expect(await h.title()).toBe("手动");
    expect(counts()).toEqual({ ok: 0, skipped: 1, failed: 0, done: 1 });
  });

  it("手动那一轮已经做完:两种模式都不再跑,批量开始之后才做的不算旧结果", async () => {
    for (const skipAnalyzed of [true, false]) {
      const h = setup();
      prep.wait = new Promise((r) => (release = r));
      const b = batch({ skipAnalyzed });
      await tick();
      const mine = h.s.run(input());
      await tick();
      h.calls[0]!(reply("手动"));
      await mine;
      release();
      await tick();
      await b;
      expect(h.calls).toHaveLength(1);
      expect(await h.title()).toBe("手动");
    }
  });

  it("手动那一轮在深挖:重新分析也等它,不作废深挖", async () => {
    const h = setup();
    const mine = h.s.run(input());
    await tick();
    h.calls[0]!(reply("手动"));
    await mine;
    const dive = h.s.deepen({
      matchId: "m1",
      findings: (await h.s.getCached("m1"))!.findings,
      packs: [pack] as never,
      spec: "x",
      contentLang: "zh",
    });
    await vi.waitFor(() => expect(h.calls).toHaveLength(2)); // it is running
    release();
    const b = batch({ skipAnalyzed: false });
    await tick();
    expect(h.calls).toHaveLength(2);
    expect(h.signals[1]!.aborted).toBe(false);
    h.calls[1]!("[]");
    await dive;
    await vi.waitFor(() => expect(h.calls).toHaveLength(3)); // then its own
    h.calls[2]!(reply("批量"));
    await b;
    expect(counts()).toMatchObject({ ok: 1 });
  });
});

describe("批量的取消只停批量自己的那一轮", () => {
  beforeEach(() => (prep.wait = null));

  it("批量让开之后手动在跑:取消批量不碰手动那一轮", async () => {
    const h = setup();
    const mine = h.s.run(input());
    await tick();
    await h.s.cancel("m1", true);
    expect(h.cancelled).toEqual([]);
    h.calls[0]!(reply("手动"));
    await mine;
    expect(await h.title()).toBe("手动");
  });

  it("批量自己的那一轮照停,不留运行中", async () => {
    const h = setup();
    const b = batch();
    await tick();
    cancelBatch();
    await tick();
    expect(h.cancelled).toEqual(["m1"]);
    await b; // the backend has not answered
    h.calls[0]!(reply("批量"));
    await tick();
    expect(await h.title()).toBeUndefined();
    expect(await h.s.isRunning("m1")).toBe(false);
    expect(h.s.__ownedCount()).toBe(0);
  });

  it("首轮做完、深挖还没发起时取消:不再发起深挖", async () => {
    const h = setup();
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let n = 0;
    h.holdState(async (id) => {
      const st = await h.s.getState(id);
      if (++n === 2) await gate; // the query between the two rounds
      return st;
    });
    const b = batch();
    await tick();
    h.calls[0]!(reply("批量"));
    await tick();
    cancelBatch();
    go();
    await b;
    expect(h.deepen).not.toHaveBeenCalled();
    expect(await h.title()).toBe("批量");
  });
});

// 第 5 单第 3 轮复审 #1 #2:一局同一时间只有一件工作;取消 = 归属释放、后端收到
// 中止、调用方不再等,三件一起发生。
describe("一局同一时间只有一件工作", () => {
  beforeEach(() => (prep.wait = null));

  it("首轮在跑时再开首轮:谁开的都拒绝,只有一次模型调用", async () => {
    const h = setup();
    const b = batch();
    await tick();
    expect(await h.s.run(input())).toBe(false); // the user, over the batch's
    h.calls[0]!(reply("批量"));
    await b;
    const mine = h.s.run(input());
    await tick();
    expect(await h.s.run(input())).toBe(false); // the user twice
    h.calls[1]!(reply("手动"));
    expect(await mine).toBe(true);
    expect(h.calls).toHaveLength(2);
    expect(await h.title()).toBe("手动");
  });

  it("用户可以在深挖时重新分析:深挖的调用收到中止", async () => {
    const h = setup();
    const first = h.s.run(input());
    await tick();
    h.calls[0]!(reply("一"));
    await first;
    const dive = h.s.deepen(await diveInput(h));
    await vi.waitFor(() => expect(h.calls).toHaveLength(2));
    const again = h.s.run(input());
    await dive; // settles though its call never answered
    expect(h.signals[1]!.aborted).toBe(true);
    await vi.waitFor(() => expect(h.calls).toHaveLength(3));
    h.calls[2]!(reply("二"));
    await again;
    expect(await h.title()).toBe("二");
  });
});

// 第 5 单第 3 轮复审 #4
describe("界面点名的后端和模型", () => {
  it.each([
    ["anthropic", "--help"],
    ["anthropic", "gpt-6.2-astra"], // another backend's
    ["constructor", "claude-opus-5-5"],
    ["nobody", "claude-opus-5-5"],
    ["anthropic", undefined],
  ])("%s:%s 不在列表里:拒绝,不调用模型,不写缓存", async (backend, model) => {
    const h = setup();
    const backendOverride = { backend, model } as never;
    expect(await h.s.run({ ...input(), backendOverride })).toBe(false);
    expect(h.calls).toHaveLength(0);
    expect(await h.s.getCached("m1")).toBeNull();
    expect(await h.s.isRunning("m1")).toBe(false);
  });
});

const diveInput = async (h: ReturnType<typeof setup>) => ({
  matchId: "m1",
  findings: (await h.s.getCached("m1"))!.findings,
  packs: [pack] as never,
  spec: "x",
  contentLang: "zh" as const,
});

describe("取消在后端还没回答时就落定", () => {
  beforeEach(() => (prep.wait = null));

  it("批量的首轮:批量立刻结束,调用收到中止;再手动开只有一个在途", async () => {
    const h = setup();
    const b = batch();
    await tick();
    expect(h.signals[0]!.aborted).toBe(false);
    cancelBatch();
    await b;
    expect(getBatchStatus().running).toBe(false);
    expect(h.signals[0]!.aborted).toBe(true);
    const mine = h.s.run(input());
    await tick();
    expect(h.signals.map((x) => x!.aborted)).toEqual([true, false]);
    h.calls[0]!(reply("批量")); // too late
    await tick();
    expect(await h.title()).toBeUndefined();
    h.calls[1]!(reply("手动"));
    await mine;
    expect(await h.title()).toBe("手动");
  });

  it("第 2 次尝试、自查、深挖同样落定,不写缓存", async () => {
    for (const at of ["retry", "review", "dive"] as const) {
      const h = setup({ aiSelfReview: at === "review" });
      const first = h.s.run(input());
      await tick();
      h.calls[0]!(at === "retry" ? "not json" : reply("一"));
      let work: Promise<unknown> = first;
      if (at === "dive") {
        await first;
        work = h.s.deepen(await diveInput(h));
      }
      await vi.waitFor(() => expect(h.calls).toHaveLength(2));
      const before = JSON.stringify(await h.s.getCached("m1"));
      await h.s.cancel("m1");
      await work;
      expect(h.signals[1]!.aborted).toBe(true);
      h.calls[1]!("[]");
      await tick();
      expect(JSON.stringify(await h.s.getCached("m1"))).toBe(before);
      expect(h.s.__ownedCount()).toBe(0);
    }
  });

  it("取消后立刻再开一轮:旧一轮收尾时不放掉新一轮", async () => {
    const h = setup();
    const old = h.s.run(input());
    await tick();
    void h.s.cancel("m1");
    const mine = h.s.run(input());
    await old;
    expect(await h.s.isRunning("m1")).toBe(true);
    expect(await h.s.run(input())).toBe(false);
    await vi.waitFor(() => expect(h.calls).toHaveLength(2));
    h.calls[1]!(reply("新"));
    await mine;
    expect(await h.title()).toBe("新");
  });

  it("首轮一发出「完成」就能开深挖,不会被自己挡住", async () => {
    const h = setup();
    let dive: Promise<void> | undefined;
    window.__gladlogFixture!.analysis.onDone((d) => {
      dive ??= h.s.deepen({
        matchId: "m1",
        findings: (d as SentPayload).result.findings,
        packs: [pack] as never,
        spec: "x",
        contentLang: "zh",
      });
    });
    const first = h.s.run(input());
    await tick();
    h.calls[0]!(reply("一"));
    await first;
    await vi.waitFor(() => expect(h.calls).toHaveLength(2));
    h.calls[1]!("[]");
    await dive;
  });

  it("批量开的深挖,批量取消照停;用户开的深挖不碰", async () => {
    for (const byBatch of [true, false]) {
      const h = setup();
      const first = h.s.run(input());
      await tick();
      h.calls[0]!(reply("一"));
      await first;
      const dive = h.s.deepen(
        await diveInput(h),
        byBatch ? h.ownership.begin(["m1"]) : undefined,
      );
      await vi.waitFor(() => expect(h.calls).toHaveLength(2));
      await h.s.cancel("m1", true);
      expect(h.signals[1]!.aborted).toBe(byBatch);
      expect(h.cancelled).toEqual([]); // only a round's end is announced
      h.calls[1]!("[]");
      await dive;
    }
  });

  it("被停的调用随后回答了:它的流关掉,不挂着", async () => {
    const h = setup();
    const first = h.s.run(input());
    await tick();
    await h.s.cancel("m1");
    await first;
    expect(h.closed.n).toBe(0);
    h.calls[0]!(reply("一"));
    await tick();
    expect(h.closed.n).toBe(1);
  });

  it("一轮刚开头就出错:这场不会一直占着", async () => {
    const h = setup();
    h.broken.settings = true;
    expect(await h.s.run(input())).toBe(true); // it says so in an error event
    h.broken.settings = false;
    expect(h.s.__ownedCount()).toBe(0);
    const again = h.s.run(input());
    await tick();
    h.calls[0]!(reply("一"));
    expect(await again).toBe(true);
  });

  it("取消在模型调用发出之前到:不再发出", async () => {
    const h = setup();
    const first = h.s.run(input());
    await tick();
    h.calls[0]!(reply("一"));
    await first;
    const dive = h.s.deepen(await diveInput(h));
    await h.s.cancel(); // its tables are still loading
    await dive;
    expect(h.calls).toHaveLength(1);
  });
});
