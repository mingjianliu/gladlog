import type { ReferenceCorpus } from "@gladlog/analysis";
import { METRIC_REVISIONS } from "@gladlog/analysis/src/compare/metricRevisions";
import { existsSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it, vi } from "vitest";

import { sendRequest } from "./aiQuit";
import { BATCH_WAIT_MS, createBatchOwnership } from "./batchOwnership";
import { createCompareService } from "./compare";

// 对比的归属(第 6 单):一局同一时间只有一次;取消按场、可以只停批量自己起的、
// 真的中止调用;没人点按钮的(批量、打开时自动补)遇到在跑的或存好的就让开。

const cell = {
  spec: "Discipline Priest",
  bracket: "3v3",
  archetype: "*",
  buildGroup: "*",
  sampleN: 200,
  insufficient: false,
  metrics: { offensiveIndex: { p10: 0.2, p50: 0.4, p90: 0.6, n: 200 } },
  exemplarCrises: [],
};
/** A finer cell, which only a request with the hero group finds. */
const oracle = { ...cell, buildGroup: "Oracle" };
const corpus: ReferenceCorpus = {
  metricRevisions: METRIC_REVISIONS,
  wowPatchVersion: "12.1.0.68629",
  builtAt: "now",
  sourceFloor: 2300,
  buildGroups: {},
  cells: [cell, oracle],
};
const input = (matchId = "a", over = {}) => ({
  matchId,
  healerMetrics: { offensiveIndex: 0.31 },
  spec: "Discipline Priest",
  talents: [],
  bracket: "3v3",
  archetype: "hybrid",
  wowBuild: "12.1.0.68629",
  ...over,
});
const batch = { id: 1, again: false };
const tick = () => new Promise<void>((r) => setTimeout(r, 5));

function setup(
  o: { apiKey?: string | null; matchesDir?: string; auto?: string } = {},
) {
  const calls: Array<{
    signal: AbortSignal;
    answer(text: string): void;
    fail(why: Error): void;
  }> = [];
  const lang = { now: "zh" as "zh" | "en" };
  const sent: string[] = [];
  const dir = o.matchesDir ?? mkdtempSync(join(tmpdir(), "cmp-stop-"));
  const ownership = createBatchOwnership();
  const s = createCompareService({
    ownership,
    getSettings: () => ({
      anthropicApiKey: o.apiKey === undefined ? "k" : o.apiKey,
      wowDirectory: null,
      language: lang.now,
    }),
    clientFactory: () => ({
      // like a backend that does not react to its signal
      async *stream(p: { signal?: AbortSignal }) {
        if (!sendRequest()) throw new Error("aborted"); // as every client
        const text = new Promise<string>((answer, fail) =>
          calls.push({ signal: p.signal!, answer, fail }),
        );
        yield { delta: o.auto ?? (await text) };
      },
    }),
    loadCorpus: () => corpus,
    gameBuild: () => "12.1.0.68629",
    matchesDir: dir,
    emit: (ch, p) =>
      sent.push(`${ch.split(":").pop()} ${(p as { matchId: string }).matchId}`),
  });
  const saved = (id = "a") => existsSync(join(dir, id, "compare.json"));
  const phase = async (id = "a") => (await s.getState(id)).phase;
  return { s, calls, sent, saved, phase, dir, lang, ownership };
}
const good = "ok {{offensiveIndex}}";

describe("取消", () => {
  it("按场:只中止那一场;不等后端,迟到的回答不存;说一次已取消", async () => {
    const h = setup();
    h.ownership.begin(["a", "b"]);
    const a = h.s.run(input("a"), batch);
    const b = h.s.run(input("b"), batch);
    await tick();
    await h.s.cancel("a", true);
    expect(await a).toBe("stopped");
    expect(h.calls.map((c) => c.signal.aborted)).toEqual([true, false]);
    expect(await h.phase("a")).toBe("idle");
    expect(await h.phase("b")).toBe("running");
    h.calls[0]!.answer(good);
    await tick();
    expect(h.saved("a")).toBe(false);
    h.calls[1]!.answer(good);
    expect(await b).toBe("saved");
    expect(h.sent.filter((e) => !e.startsWith("delta"))).toEqual([
      "cancelled a",
      "done b",
    ]);
  });

  it("批量的取消不停用户起的;不带参数的停全部", async () => {
    const h = setup();
    h.ownership.begin(["a", "b"]);
    const mine = h.s.run(input("a"));
    const theirs = h.s.run(input("b"), batch);
    await tick();
    await h.s.cancel(undefined, true);
    expect(h.calls.map((c) => c.signal.aborted)).toEqual([false, true]);
    expect(await theirs).toBe("stopped");
    await h.s.cancel();
    expect(await mine).toBe("stopped");
    expect(await h.phase("a")).toBe("idle");
  });

  it("重做到一半取消:原来存着的还在", async () => {
    const h = setup();
    const first = h.s.run(input());
    await tick();
    h.calls[0]!.answer(good);
    await first;
    h.ownership.begin(["a", "b"]);
    const again = h.s.run(input(), { id: 1, again: true });
    await tick();
    expect(await h.phase()).toBe("running");
    await h.s.cancel("a", true);
    expect(await again).toBe("stopped");
    expect(await h.s.getState("a")).toMatchObject({
      phase: "done",
      result: { report: "ok 0.31" },
    });
  });

  it("没有在跑的:马上完成,什么也不说", async () => {
    const h = setup();
    await h.s.cancel("a", true);
    await h.s.cancel();
    expect(h.sent).toEqual([]);
  });
});

describe("能不能起", () => {
  const auto = (over = {}) => input("a", { autoTriggered: true, ...over });
  it("打开时自动补:有一次在跑就让开,不作废它;已经存好的也不再做", async () => {
    const h = setup();
    const mine = h.s.run(input());
    await tick();
    expect(await h.s.run(auto())).toBe("refused");
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.signal.aborted).toBe(false);
    h.calls[0]!.answer(good);
    expect(await mine).toBe("saved");
    expect(await h.s.run(auto())).toBe("refused");
    expect(h.calls).toHaveLength(1);
  });

  // 规则 A / B(batchOwnership.ts)
  it("批量拥有的一场:自动补拒绝,不看语言;用户点的照起", async () => {
    const h = setup({ auto: good });
    h.ownership.begin(["a"]);
    expect(await h.s.getState("a")).toEqual({ phase: "idle", hold: "batch" });
    for (const now of ["zh", "en"] as const) {
      h.lang.now = now;
      expect(await h.s.run(auto())).toBe("refused");
    }
    expect(h.calls).toHaveLength(0);
    expect(await h.s.run(input())).toBe("saved");
  });

  it("取消之后:自动补仍拒绝,换语言也一样;用户点过才放开", async () => {
    const h = setup();
    h.ownership.begin(["a"]);
    h.ownership.end(true);
    h.lang.now = "en";
    expect(await h.s.getState("a")).toEqual({ phase: "idle", hold: "stopped" });
    expect(await h.s.run(auto())).toBe("refused");
    const mine = h.s.run(input());
    await tick();
    h.calls[0]!.answer(good);
    await mine;
    h.lang.now = "zh";
    void h.s.run(auto());
    await tick();
    expect(h.calls).toHaveLength(2);
    await h.s.cancel();
  });

  it.each([
    ["批量拥有之后", (h: ReturnType<typeof setup>) => h.ownership.begin(["a"])],
    [
      "取消之后",
      (h: ReturnType<typeof setup>) => {
        h.ownership.begin(["a"]);
        h.ownership.end(true);
      },
    ],
  ])("页面自动起的那一次在路上,%s:草稿没过核对也不再问", async (_n, take) => {
    for (const by of ["page", "user"] as const) {
      const h = setup();
      const run = h.s.run(by === "page" ? auto() : input());
      await tick();
      take(h);
      h.calls[0]!.answer("You are at 83%.");
      await tick();
      expect(h.calls).toHaveLength(by === "page" ? 1 : 2);
      h.calls[1]?.answer(good);
      expect(await run).toBe("saved");
    }
  });

  it("自动补失败过:这种语言不再自动起,隔着另一种语言也记得", async () => {
    const h = setup();
    const fail = async (now: "zh" | "en") => {
      h.lang.now = now;
      const run = h.s.run(auto());
      await tick();
      h.calls.at(-1)!.fail(new Error("boom"));
      expect(await run).toBe("unsaved");
    };
    await fail("zh");
    await fail("en");
    for (const now of ["zh", "en"] as const) {
      h.lang.now = now;
      expect(await h.s.run(auto())).toBe("refused");
    }
    expect(h.calls).toHaveLength(2);
  });

  it("批量遇到在跑的:等它;存好了就算有,不再起", async () => {
    const h = setup();
    h.ownership.begin(["a", "b"]);
    const mine = h.s.run(input());
    await tick();
    let answer = "";
    const theirs = h.s.run(input(), batch).then((o) => (answer = o));
    await tick();
    expect(answer).toBe("");
    h.calls[0]!.answer(good);
    expect(await mine).toBe("saved");
    expect(await theirs).toBe("saved");
    expect(h.calls).toHaveLength(1);
  });

  it("批量等的那一次失败了:它自己做一次;再失败就不做了", async () => {
    const h = setup();
    const mine = h.s.run(input());
    await tick();
    h.ownership.begin(["a"]);
    const theirs = h.s.run(input(), batch);
    h.calls[0]!.fail(new Error("boom"));
    expect(await mine).toBe("unsaved");
    await vi.waitFor(() => expect(h.calls).toHaveLength(2));
    h.calls[1]!.fail(new Error("boom"));
    expect(await theirs).toBe("unsaved");
    expect(await h.s.run(input(), batch)).toBe("unsaved");
    h.ownership.settle(["a"]);
    expect(await h.s.run(auto())).toBe("refused");
    expect(h.calls).toHaveLength(2);
    const id = h.ownership.begin(["a"]); // the next batch may
    void h.s.run(input(), { ...batch, id });
    await tick();
    expect(h.calls).toHaveLength(3);
    await h.s.cancel();
  });

  it("不在这一批里的、已经落定的:带着批量的代号也不起", async () => {
    const h = setup({ auto: good });
    h.ownership.begin(["a", "b"]);
    expect(await h.s.run(input("x"), batch)).toBe("stopped");
    h.ownership.settle(["a"]);
    expect(await h.s.run(input("a"), batch)).toBe("stopped");
    expect(h.calls).toHaveLength(0);
    expect(await h.s.run(input("b"), batch)).toBe("saved");
  });

  it("用户点的顶掉批量的那一次、又失败了:批量不付第二次", async () => {
    const h = setup();
    h.ownership.begin(["a"]);
    const theirs = h.s.run(input(), batch);
    await tick();
    const mine = h.s.run(input());
    await vi.waitFor(() => expect(h.calls).toHaveLength(2));
    h.calls[1]!.fail(new Error("boom"));
    expect(await mine).toBe("unsaved");
    expect(await theirs).toBe("unsaved");
    expect(h.calls).toHaveLength(2);
  });

  it("批量等别人的有上限:到时算没做成,不另起,也不停那一次", async () => {
    vi.useFakeTimers();
    try {
      const h = setup();
      const mine = h.s.run(input());
      await vi.advanceTimersByTimeAsync(5);
      h.ownership.begin(["a"]);
      let answer = "";
      void h.s.run(input(), batch).then((o) => (answer = o));
      await vi.advanceTimersByTimeAsync(BATCH_WAIT_MS - 1);
      expect(answer).toBe("");
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toBe("unsaved");
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.signal.aborted).toBe(false);
      h.calls[0]!.answer(good);
      expect(await mine).toBe("saved");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("另一种语言的在跑、或失败过:等它完,再做这一种的", async () => {
    const h = setup();
    h.ownership.begin(["a", "b"]);
    const zh = h.s.run(input());
    h.lang.now = "en";
    const en = h.s.run(input("a", { contentLang: "en" }), batch);
    await tick();
    expect(h.calls).toHaveLength(1);
    h.calls[0]!.fail(new Error("boom"));
    expect(await zh).toBe("unsaved");
    await vi.waitFor(() => expect(h.calls).toHaveLength(2));
    h.calls[1]!.answer(good);
    expect(await en).toBe("saved");
  });

  it("批量在等的时候取消:马上完,不碰等的那一次", async () => {
    const h = setup();
    const mine = h.s.run(input());
    h.ownership.begin(["a"]);
    const theirs = h.s.run(input(), batch);
    await tick();
    h.ownership.end(true);
    await h.s.cancel("a", true);
    expect(await theirs).toBe("stopped");
    expect(h.calls[0]!.signal.aborted).toBe(false);
    h.calls[0]!.answer(good);
    expect(await mine).toBe("saved");
  });

  it("分析不是现在这种语言的:批量和自动补都不起,用户点的照起", async () => {
    const h = setup({ auto: good });
    h.ownership.begin(["a", "b"]);
    const en = { contentLang: "en" };
    expect(await h.s.run(input("a", en), batch)).toBe("refused");
    expect(await h.s.run(auto(en))).toBe("refused");
    expect(h.calls).toHaveLength(0);
    expect(await h.s.run(input("a", en))).toBe("saved");
  });

  it("批量重新分析:批量开始之前存的要重做,之后存的不用", async () => {
    const h = setup({ auto: good });
    await h.s.run(input());
    h.ownership.begin(["a"]);
    expect(await h.s.run(input(), { id: 1, again: true })).toBe("saved");
    expect(h.calls).toHaveLength(2);
    const id = h.ownership.begin(["a"]);
    await h.s.run(input()); // the user, meanwhile
    expect(await h.s.run(input(), { id, again: true })).toBe("saved");
    expect(h.calls).toHaveLength(3);
  });

  it("用户点的:顶掉在跑的那一次,旧调用中止,只有一个结果", async () => {
    const h = setup();
    h.ownership.begin(["a", "b"]);
    const old = h.s.run(input(), batch);
    await tick();
    const mine = h.s.run(input());
    expect(h.calls[0]!.signal.aborted).toBe(true);
    expect(await h.phase()).toBe("running");
    await vi.waitFor(() => expect(h.calls).toHaveLength(2));
    h.calls[1]!.answer(good);
    expect(await mine).toBe("saved");
    expect(await old).toBe("saved"); // the batch waited for it
    expect(h.sent.filter((e) => !e.startsWith("delta"))).toEqual(["done a"]);
    expect(await h.s.run(input(), batch)).toBe("saved"); // it is there
    expect(h.calls).toHaveLength(2);
  });
});

describe("做成了没有", () => {
  it("没有参照格子:没调用,存下来就算做过", async () => {
    const h = setup();
    h.ownership.begin(["a", "b"]);
    expect(await h.s.run(input("a", { bracket: "2v2" }), batch)).toBe("saved");
    expect(h.calls).toHaveLength(0);
  });

  // 第 6 单复审 t6r1:缓存认的是参照表、口径、提示版本和语言,不认问法
  it("批量用细的参照格存的:重启后,天赋表还没载完的页面照认,不重做", async () => {
    const h = setup({ auto: good });
    h.ownership.begin(["a", "b"]);
    const { matchId } = input();
    expect(await h.s.run(input("a", { heroGroup: "Oracle" }), batch)).toBe(
      "saved",
    );
    const cold = setup({ auto: good, matchesDir: h.dir });
    expect(await cold.s.getState(matchId)).toMatchObject({
      phase: "done",
      result: { cellMeta: { buildGroup: "Oracle" } },
    });
    expect(
      await cold.s.run(input("a", { heroGroup: "*", autoTriggered: true })),
    ).toBe("refused");
    expect(cold.calls).toHaveLength(0);
  });

  it("没配 key:出了数字但不存,不算", async () => {
    const h = setup({ apiKey: null });
    h.ownership.begin(["a", "b"]);
    expect(await h.s.run(input(), batch)).toBe("unsaved");
    expect(h.saved()).toBe(false);
  });

  it("写不进磁盘:页面有结果,但不算", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cmp-stop-")), "file");
    writeFileSync(file, "");
    const h = setup({ matchesDir: file, auto: good });
    h.ownership.begin(["a", "b"]);
    expect(await h.s.run(input(), batch)).toBe("unsaved");
    expect(await h.phase()).toBe("done");
  });
});
