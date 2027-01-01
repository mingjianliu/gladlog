import type { CandidateEvent } from "@gladlog/analysis";
import { METRIC_REVISIONS } from "@gladlog/analysis/src/compare/metricRevisions";
import { mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it, vi } from "vitest";

import type { SentPayload } from "../../test/support/sentPayload";
import { selfReviewNote } from "../renderer/src/report/derive/selfReviewNote";
import { findingKey } from "../shared/findingKey";
import { translate } from "../shared/i18n";
import { pageFindings } from "../shared/pageFinding";
import { listAiDebug } from "./aiDebugLog";
import { createAnalysisService } from "./analysis";
import { createCompareService } from "./compare";
import type { Runner } from "./localAiBackends";
import { readMatchRecord } from "./matchRecord";

// The real Claude CLI adapter over a stand-in process.
const cli = vi.hoisted(() => ({ run: null as unknown }));
vi.mock("./localAiBackends", async (original) => {
  const real = await original<typeof import("./localAiBackends")>();
  return {
    ...real,
    claudeCliClientFactory: () =>
      real.claudeCliClientFactory({
        cmd: "/Users/someone/bin/claude",
        run: cli.run as Runner,
      }),
  };
});

// 未核对的文字不出主进程(用户裁决 2026-12-30),查的是**完整**外发载荷:每一个
// 事件(含完成与失败)、getState、getCached,外加重启后的再读。每条路径各埋
// 自己的标记,哪条漏了一眼看得出。

const candidates: CandidateEvent[] = [
  {
    id: "death:a:30",
    type: "death",
    t: 30,
    unitNames: ["Me-R"],
    facts: { t: "30", unit: "Me-R" },
  },
];
const input = {
  matchId: "m1",
  candidates,
  richContext: "ctx",
  spec: "Discipline Priest",
};
const finding = {
  eventIds: ["death:a:30"],
  severity: "med",
  category: "survival",
  title: "Death",
  explanation: "You died at {{t}}s.",
};

async function outgoing(
  replies: unknown[],
  o: { selfReview?: boolean; deepen?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "gl-out-"));
  const sent: Array<{ ch: string; p: SentPayload }> = [];
  let call = 0;
  const make = () =>
    createAnalysisService({
      getSettings: () => ({
        anthropicApiKey: "k",
        wowDirectory: null,
        aiSelfReview: o.selfReview,
      }),
      matchesDir: dir,
      clientFactory: () => ({
        async *stream() {
          const r = replies[call++];
          yield { delta: typeof r === "string" ? r : JSON.stringify(r) };
        },
      }),
      emit: (ch, p) => sent.push({ ch, p: p as SentPayload }),
    });
  const s = make();
  await s.run(input);
  const dones = () =>
    sent
      .filter((e) => e.ch === "gladlog:analysis:done")
      .map((e) => e.p.result);
  if (o.deepen)
    await s.deepen({
      matchId: "m1",
      findings: dones()[0].findings,
      packs: [],
      spec: input.spec,
      contentLang: "zh",
    });
  const later = make(); // a restart: only what is on disk
  const reads = [
    await s.getState("m1"),
    await s.getCached("m1"),
    await later.getState("m1"),
    await later.getCached("m1"),
  ] as const;
  return {
    dir,
    service: later,
    /** The service again, its next model call answering with `reply`. */
    redive: (reply: unknown) => {
      replies[call] = reply;
      return make();
    },
    stored: () => {
      const doc = JSON.parse(
        readFileSync(join(dir, "m1", "analysis-v2.zh.json"), "utf-8"),
      );
      return doc.slots[doc.lastSlotKey].result;
    },
    calls: call,
    done: dones()[0],
    dones: dones(),
    text: JSON.stringify([sent, reads]),
    reads,
  };
}

describe("首轮回答里多带的字段(复审 A2)", () => {
  it("夹带的 deepDive 和其他字段不出主进程;五个声明字段照旧", async () => {
    const r = await outgoing([
      [
        {
          ...finding,
          deepDive: { text: "MARK-DIVE 99999% {{madeUp}}", chips: [] },
          note: "MARK-EXTRA",
          eventIds: ["death:a:30", { text: "MARK-ID" }],
        },
      ],
    ]);
    expect(r.done.findings).toEqual([
      { ...finding, explanation: "You died at 30s." },
    ]);
    expect(r.reads[0]).toMatchObject({ cached: { hadNarration: true } });
    expect(r.text).not.toMatch(/MARK-|madeUp/);
  });

  it("不是对象的条目、类型不对的字段:只丢那一条,不让整次分析失败", async () => {
    const r = await outgoing([
      [
        null,
        "MARK-TEXT",
        { ...finding, severity: { a: "MARK-SEV" }, category: ["MARK-CAT"] },
      ],
    ]);
    expect(r.done.findings).toHaveLength(1);
    expect(r.done.dropped).toBe(2);
    expect(r.text).not.toMatch(/MARK-/);
  });
});

// 类别和级别是界面上直接印出来的两个字段,审计不看它们的内容。只放行已知的
// 八类和三级(协调裁 2026-12-31);盘上仍是模型写的原样。
describe("写进类别和级别的一句话", () => {
  const odd = {
    ...finding,
    severity: "MARK-SEV You lost 99999% here",
    category: "MARK-CAT | the healer never pressed anything",
  };
  const paged = {
    ...finding,
    severity: "low",
    category: "other",
    explanation: "You died at 30s.",
    // a mark of the stored category, not its text
    flagKey: expect.stringMatching(/^~[0-9a-f]{14}\|death:a:30$/),
  };

  it("每一种外发载荷里都换成固定值;盘上保持原样", async () => {
    const r = await outgoing([[odd]]);
    expect(r.done.findings).toEqual([paged]);
    const [state, cached, stateLater, cachedLater] = r.reads;
    for (const c of [state.cached, cached, stateLater.cached, cachedLater])
      expect(c!.findings).toEqual([paged]);
    expect(r.text).not.toMatch(/MARK-/);
    expect(r.stored().findings).toEqual([
      { ...odd, explanation: "You died at 30s." },
    ]);
  });

  it("自查前的那一版也换;自查说明仍对得上同一条", async () => {
    const r = await outgoing(
      [
        [odd],
        {
          findings: [{ ...odd, explanation: "You died at 30s." }],
          changes: [],
        },
      ],
      { selfReview: true },
    );
    expect(r.done.selfReview).toMatchObject({
      status: "reviewed",
      original: [paged],
    });
    expect(r.text).not.toMatch(/MARK-/);
    expect(selfReviewNote(r.done)).toBe(
      translate("zh", "report.selfReview.noChanges"),
    );
  });

  it("深挖认得界面交回的那一版,写回盘上的仍是原样", async () => {
    const r = await outgoing([[odd]], { deepen: true });
    expect(r.dones).toHaveLength(2);
    expect(r.dones[1]).toMatchObject({ deepened: true, findings: [paged] });
    expect(r.text).not.toMatch(/MARK-/);
    const kept = [{ ...odd, explanation: "You died at 30s." }];
    expect(r.stored()).toMatchObject({ deepened: true, findings: kept });
    expect(readMatchRecord(r.dir, "m1")?.audit?.findings).toEqual(kept);
  });

  it("跨场的两份清单:并进同一个「其他」,跟进标记不丢", async () => {
    const r = await outgoing([[odd]]);
    // 旧标记:按盘上的类别存的
    const file = join(r.dir, "m1", "findingFlags.json");
    writeFileSync(file, JSON.stringify({ [findingKey(odd)]: "recurring" }));
    const views = async () => ({
      flags: await r.service.getFlags("m1"),
      agg: await r.service.aggregate(),
      nb: await r.service.notebook(),
    });
    const key = findingKey(r.done.findings[0]);
    const before = await views();
    expect(before.flags).toEqual({ [key]: "recurring" });
    expect(before.agg).toMatchObject([
      { category: "other", recurring: 1, recent: [{ severity: "low" }] },
    ]);
    expect(before.nb).toMatchObject([
      {
        category: "other",
        recurring: 1,
        entries: [{ flagKey: key, flag: "recurring", severity: "low" }],
      },
    ]);
    // 界面用换过的键改标记:改的是同一条
    expect(await r.service.setFlag("m1", key, "done")).toEqual({
      [key]: "done",
    });
    const after = await views();
    expect(after.agg).toMatchObject([{ recurring: 0, done: 1 }]);
    expect(await r.service.setFlag("m1", key, null)).toEqual({});
    expect(JSON.stringify([before, after])).not.toMatch(/MARK-/);
  });

  // 第 5 单第 3 轮复审 #3
  describe("显示成同一类的两条,标记各管各的", () => {
    const pairs: Array<[string, string, string]> = [
      ["两个不认识的类别", "macro-usage", "other"],
      ["两个不认识的长句", "MARK-A | x", "MARK-B | x"],
      ["旧说法和现在的写法", "生存", "survival"],
    ];
    it.each(pairs)("%s", async (_n, a, b) => {
      const r = await outgoing([[finding]]);
      // 旧缓存:审计那时不改类别
      const cache = join(r.dir, "m1", "analysis-v2.zh.json");
      const doc = JSON.parse(readFileSync(cache, "utf-8"));
      const [slot] = Object.values(doc.slots) as Array<{
        result: { findings: object[] };
      }>;
      const [one] = slot.result.findings;
      slot.result.findings = [a, b].map((category) => ({ ...one, category }));
      writeFileSync(cache, JSON.stringify(doc));
      const page = (await r.service.getCached("m1"))!.findings;
      const [ka, kb] = page.map(findingKey) as [string, string];
      expect(ka).not.toBe(kb);
      const file = join(r.dir, "m1", "findingFlags.json");
      const read = () => r.service.getFlags("m1");
      // 旧文件:按盘上的类别存的
      writeFileSync(
        file,
        JSON.stringify({ [`${a}|death:a:30`]: "done", [`${b}|death:a:30`]: "recurring" }),
      );
      expect(await read()).toEqual({ [ka]: "done", [kb]: "recurring" });
      expect(await r.service.aggregate()).toMatchObject([
        { count: 2, done: 1, recurring: 1 },
      ]);
      const [group] = await r.service.notebook();
      expect(
        group!.entries.map((e) => [e.flagKey, e.flag]).sort(),
      ).toEqual([[ka, "done"], [kb, "recurring"]].sort());
      // 清掉一条,另一条不动
      expect(await r.service.setFlag("m1", ka, null)).toEqual({
        [kb]: "recurring",
      });
      // 新标的也读得回来,同样只动自己
      expect(await r.service.setFlag("m1", ka, "recurring")).toEqual({
        [ka]: "recurring",
        [kb]: "recurring",
      });
      await r.service.setFlag("m1", kb, null);
      expect(await read()).toEqual({ [ka]: "recurring" });
      expect(JSON.stringify([page, await read(), group])).not.toMatch(
        /MARK-|macro-usage/,
      );
    });

    it("自查说明按同一个身份对:两条同事件的「其他」只改了一条", async () => {
      const two = ["macro-usage", "MARK-B"].map((category) => ({
        ...finding,
        category,
        explanation: "You died at 30s.",
      }));
      const page = pageFindings(two);
      expect(
        selfReviewNote({
          findings: [page[0]!, { ...page[1]!, title: "改过" }],
          selfReview: { status: "reviewed", original: page } as never,
        }),
      ).toContain("1");
    });
  });

  it.each([
    ["Survival", "survival"],
    ["目标选择", "target-selection"],
    ["other", "other"],
    ["", "other"],
    [undefined, "other"],
  ])("类别 %s → %s", async (category, want) => {
    const r = await outgoing([[{ ...finding, category }]]);
    expect(r.done.findings[0].category).toBe(want);
  });

  it.each([
    ["high", "high"],
    ["med", "med"],
    ["low", "low"],
    ["HIGH", "low"],
    [undefined, "low"],
  ])("级别 %s → %s", async (severity, want) => {
    const r = await outgoing([[{ ...finding, severity }]]);
    expect(r.done.findings[0].severity).toBe(want);
  });
});

// 升级前写下的缓存(第 5 单复审 #2):当时的写入器把回答里多带的字段一起存了。
// 读的一侧按字段投影;深挖没有「审计过」的标记就不给,形状分不出真假。
describe("旧缓存里夹带的字段", () => {
  const chip = { t: 28, label: "Fear", unitNames: ["Me-R"] };
  const forged = {
    ...finding,
    explanation: "You died at 30s.",
    deepDive: { text: "MARK-FAKE 83%", chips: [chip] },
    hidden: "MARK-EXTRA",
    eventIds: ["death:a:30", { text: "MARK-ID" }],
  };
  const clean = { ...finding, explanation: "You died at 30s." };

  /** A first round's cache rewritten the way the old writer left it. */
  async function old(patch: Record<string, unknown>) {
    const r = await outgoing([[finding]]);
    const file = join(r.dir, "m1", "analysis-v2.zh.json");
    const doc = JSON.parse(readFileSync(file, "utf-8"));
    Object.assign(doc.slots[doc.lastSlotKey].result, patch);
    writeFileSync(file, JSON.stringify(doc));
    return { ...r, file, raw: readFileSync(file, "utf-8") };
  }
  const reads = async (s: Awaited<ReturnType<typeof old>>["service"]) => {
    const state = await s.getState("m1");
    return [state.cached, await s.getCached("m1"), await s.getCached("m1", state.activeKey!)];
  };

  it("深挖、多余字段、不是字符串的 id 都不外发;文件不改", async () => {
    const r = await old({ findings: [forged], deepened: true });
    const got = await reads(r.service);
    for (const c of got) expect(c!.findings).toEqual([clean]);
    const all = [got, await r.service.aggregate(), await r.service.notebook()];
    expect(JSON.stringify(all)).not.toMatch(/MARK-/);
    expect(readFileSync(r.file, "utf-8")).toBe(r.raw);
  });

  it("自查前的那一版也按字段来;那一版从来没有深挖", async () => {
    const r = await outgoing([[finding], { findings: [clean], changes: [] }], {
      selfReview: true,
    });
    const file = join(r.dir, "m1", "analysis-v2.zh.json");
    const doc = JSON.parse(readFileSync(file, "utf-8"));
    const result = doc.slots[doc.lastSlotKey].result;
    result.findings = result.selfReview.original = [forged];
    writeFileSync(file, JSON.stringify(doc));
    for (const c of await reads(r.service)) {
      expect(c!.selfReview!.original).toEqual([clean]);
      expect(JSON.stringify(c)).not.toMatch(/MARK-/);
    }
  });

  it("一条坏了只丢那一条", async () => {
    const r = await old({
      findings: [null, "MARK-TEXT", { ...finding, title: { a: "MARK-T" } }, clean],
    });
    for (const c of await reads(r.service)) expect(c!.findings).toEqual([clean]);
  });

  it("对旧结果补做深挖:真深挖给界面,夹带的不跟着变成「审计过」", async () => {
    const two = [forged, { ...forged, title: "Second" }];
    const r = await old({ findings: two });
    const s = r.redive([{ findingIndex: 0, deepDive: "Fear hit you.", citedKeys: ["p1"] }]);
    const shown = (await s.getCached("m1"))!.findings;
    await s.deepen({
      matchId: "m1",
      findings: shown,
      packs: [pack] as never,
      spec: input.spec,
      contentLang: "zh",
    });
    for (const c of await reads(s)) {
      expect(c!.findings).toEqual([
        { ...clean, deepDive: { text: "Fear hit you.", chips: [expect.objectContaining({ label: "Fear" })] } },
        { ...clean, title: "Second" },
      ]);
      expect(c!.deepened).toBe(true);
    }
  });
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

const cell = {
  spec: input.spec,
  bracket: "3v3",
  archetype: "*",
  buildGroup: "*",
  sampleN: 200,
  insufficient: false,
  metrics: { offensiveIndex: { p10: 0.2, p50: 0.4, p90: 0.6, n: 200 } },
  exemplarCrises: [],
};

describe("自查和单句修正的记录(复审 A4)", () => {
  const long = {
    ...finding,
    explanation:
      "At {{t}}s you were low. You died because you lost the trade. Check your positioning.",
  };
  const shown = "At 30s you were low. Review the trade. Check your positioning.";

  it("变更日志、被退回的理由、修正原句都不出主进程;落盘照旧", async () => {
    const r = await outgoing(
      [
        [long], // one sentence goes for repair
        { sentence: "Review the trade." },
        {
          findings: [
            {
              ...finding,
              explanation: "You died at 98765s MARK-REVERTED.", // no such fact
            },
          ],
          changes: [
            {
              finding: 1,
              action: "corrected",
              old: "MARK-OLD",
              new: "MARK-NEW",
            },
          ],
        },
      ],
      { selfReview: true },
    );
    expect(r.calls).toBe(3);
    // the number has no source, so the first round's text is what is shown
    expect(r.done.findings[0].explanation).toBe(shown);
    expect(r.text).not.toMatch(/MARK-|98765|repairSentence/);
    // what the page needs for its one-line note is there, on every way out
    const review = {
      version: expect.any(Number),
      status: "reviewed",
      original: [{ ...finding, explanation: shown }],
    };
    expect(r.done.selfReview).toEqual(review);
    const [state, cached, stateLater, cachedLater] = r.reads;
    for (const c of [state.cached, cached, stateLater.cached, cachedLater])
      expect(c!.selfReview).toEqual(review);
    // the stored record keeps all of it: offline replay reads it
    const file = readFileSync(
      join(r.dir, "m1", "analysis-v2.zh.json"),
      "utf-8",
    );
    for (const kept of ["MARK-OLD", "MARK-NEW", "98765", "Review the trade."])
      expect(file).toContain(kept);
  });

  it("深挖之后再发的完成事件也一样", async () => {
    const r = await outgoing(
      [
        [finding],
        {
          findings: [{ ...finding, explanation: "You died at 30s." }],
          changes: [
            { finding: 1, action: "deleted", old: "MARK-OLD", new: null },
          ],
        },
      ],
      { selfReview: true, deepen: true },
    );
    expect(r.dones).toHaveLength(2);
    expect(r.dones[1]).toMatchObject({ deepened: true });
    expect(r.dones[1].selfReview.status).toBe("reviewed");
    expect(r.text).not.toMatch(/MARK-/);
  });
});

/** Everything both services send and answer when the backend fails. */
async function failWith(run: Runner) {
  cli.run = run;
  const sent: Array<{ ch: string; p: SentPayload }> = [];
  const deps = {
    getSettings: () => ({
      anthropicApiKey: null,
      wowDirectory: null,
      aiBackend: "claudeCli" as const,
    }),
    matchesDir: mkdtempSync(join(tmpdir(), "gl-err-")),
    emit: (ch: string, p: unknown) =>
      void sent.push({ ch, p: p as SentPayload }),
  };
  const analysis = createAnalysisService(deps);
  const compare = createCompareService({
    ...deps,
    loadCorpus: () => ({
      metricRevisions: METRIC_REVISIONS,
      wowPatchVersion: "12.1.7.1",
      builtAt: "now",
      sourceFloor: 2300,
      buildGroups: {},
      cells: [cell],
    }),
    gameBuild: () => "12.1.7.1",
  });
  await analysis.run(input);
  await compare.run({
    matchId: "m1",
    healerMetrics: { offensiveIndex: 0.31 },
    spec: input.spec,
    talents: [],
    bracket: "3v3",
    archetype: "hybrid",
    wowBuild: "12.1.7.1",
  });
  const errors = sent.filter((e) => e.ch.endsWith(":error"));
  return {
    channels: errors.map((e) => e.ch),
    messages: errors.map((e) => e.p.message as string),
    resetAt: errors.map((e) => e.p.resetAt),
    compareState: await compare.getState("m1"),
    text: JSON.stringify([
      sent,
      await analysis.getState("m1"),
      await analysis.getCached("m1"),
      await compare.getState("m1"),
      await compare.getCached("m1"),
    ]),
  };
}

describe("后端失败的原文(复审 A3)", () => {
  const both = ["gladlog:analysis:error", "gladlog:compare:error"];

  it("CLI 流出一段文字后以错误结束:原文只进诊断", async () => {
    const run: Runner = async (_f, _a, _i, opts) => {
      for (const o of [
        {
          type: "stream_event",
          event: {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "MARK-CLI" },
          },
        },
        { type: "result", is_error: true, result: "bad output: MARK-CLI" },
      ])
        opts?.onStdoutLine?.(JSON.stringify(o));
      throw new Error("claude exited 1: MARK-STDERR");
    };
    const r = await failWith(run);
    expect(r.channels).toEqual(both);
    expect(r.text).not.toMatch(/MARK-|bad output|someone/);
    for (const kind of ["analysis", "compare"])
      expect(
        listAiDebug().some(
          (e) =>
            e.kind === kind && e.matchId === "m1" && /MARK-CLI/.test(e.raw),
        ),
      ).toBe(true);
  });

  // 额度恢复时间:出去的只有一个数,界面自己写成时间;读不懂就没有这个字段
  it.each([
    ["读得懂", "resets 3pm", true],
    ["读不懂", "resets 3pm MARK-X", false],
  ])("额度恢复时间%s", async (_n, tail, known) => {
    const result = `You've hit your limit · ${tail}`;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 5, 12, 0) });
    const r = await failWith(async (_f, _a, _i, opts) => {
      opts?.onStdoutLine?.(
        JSON.stringify({ type: "result", is_error: true, result }),
      );
      throw new Error("claude exited 1: ");
    }).finally(() => vi.useRealTimers());
    expect(r.channels).toEqual(both);
    const at = known ? new Date(2027, 0, 5, 15, 0).getTime() : undefined;
    expect(r.resetAt).toEqual([at, at]);
    expect((r.compareState as { resetAt?: number }).resetAt).toBe(at);
    expect(r.text).not.toMatch(/MARK-|3pm|resets/);
  });

  it.each([
    [
      "没登录",
      "Failed to authenticate MARK-X: this login reached its time limit.",
      /claude auth login/,
    ],
    ["额度用完", "You've hit your limit · resets 3pm MARK-X", /额度/],
  ])("用户能处理的失败各有各的说法:%s", async (_n, result, says) => {
    const run: Runner = async (_f, _a, _i, opts) => {
      opts?.onStdoutLine?.(
        JSON.stringify({ type: "result", is_error: true, result }),
      );
      throw new Error("claude exited 1: ");
    };
    const r = await failWith(run);
    expect(r.channels).toEqual(both);
    for (const m of r.messages) expect(m).toMatch(says);
    expect(r.text).not.toMatch(/MARK-/);
  });
});
