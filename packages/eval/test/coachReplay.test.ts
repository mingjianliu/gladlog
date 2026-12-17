import { buildFindingsPrompt } from "@gladlog/analysis";
import { describe, expect, it } from "vitest";

import { baseline } from "../scripts/coachReplay";
import { digest } from "../src/ab/coachingBatch";
import { replayCoach, replayCorpus, replayDelta } from "../src/ab/coachReplay";
import { archiveDecisions } from "../src/ab/decisionArchive";

const event = {
  id: "shield",
  type: "external-unused",
  t: 12.3,
  unitNames: ["Mage"],
  facts: { t: "12.3", external: "Life Cocoon" },
};
function input(prompt = buildFindingsPrompt([event], "CTX", "Priest")) {
  return { key: "a", prompt, promptHash: digest(prompt), decisionArchive: archiveDecisions(prompt, []) };
}
const reply = {
  promptHash: input().promptHash,
  raw: 'MATCHID: a\n[{"eventIds":["shield"],"title":"{{external}}","explanation":"At {{t}}s.","severity":"high","category":"cooldowns"}]',
  rendered:
    "MATCHID: a\n\n1. [high] Life Cocoon\n   At 12.3s.\n   [Cited event times — 12.3s]\n",
};

describe("下游回放证据", () => {
  it("逐事件保留合法模板、拒绝伪造，未回答不能算模型通过", () => {
    const r = replayCoach(input());
    expect(r).toMatchObject({
      rows: 1,
      citable: 1,
      exercised: 1,
      fields: 2,
      rejected: 3,
      reply: null,
      failures: [],
    });
  });
  it("空菜单仍拒绝伪造引用", () => {
    expect(
      replayCoach(input(buildFindingsPrompt([], "CTX", "Mage"))),
    ).toMatchObject({ citable: 0, rejected: 1, exercised: 0, failures: [] });
  });
  it("同 ID 沿用产品的最后一行，另记冲突", () => {
    const prompt = buildFindingsPrompt(
      [event, { ...event, facts: { t: "22" } }],
      "CTX",
      "Mage",
    );
    expect(replayCoach(input(prompt))).toMatchObject({
      rows: 2,
      citable: 1,
      duplicates: ["shield"],
      fields: 1,
    });
  });
  it("存档回答必须匹配对应回合和最终文字", () => {
    const row = { ...input(), matchId: "a", reply };
    expect(() => replayCoach({ ...row, matchId: "other" })).toThrow();
    expect(() =>
      replayCoach({ ...row, reply: { ...reply, promptHash: "other" } }),
    ).toThrow();
    expect(replayCoach(row)).toMatchObject({
      reply: { raw: 1, kept: 1, dropped: [] },
      failures: [],
    });
    expect(
      replayCoach({ ...row, reply: { ...reply, rendered: "drift" } }).failures,
    ).toContain("render-drift");
    for (const raw of [
      "MATCHID: other\n[]",
      "MATCHID: a\n[null]",
      "MATCHID: a\nwrong",
    ])
      expect(() => replayCoach({ ...row, reply: { ...reply, raw } })).toThrow();
  });
  it("摘要、菜单边界或行损坏时不能静默少测", () => {
    expect(() => replayCoach({ ...input(), promptHash: "bad" })).toThrow();
    for (const text of [
      "CTX",
      input().prompt.replace("facts={", "facts!{"),
      input().prompt.replace("Event legend:", ""),
    ])
      expect(() => replayCoach(input(text))).toThrow();
  });
  it("样本缺失、重复和分母漂移均失败", async () => {
    const line = JSON.stringify(input());
    await expect(replayCorpus([line, line], 2, () => {})).rejects.toThrow();
    await expect(replayCorpus([line], 2, () => {})).rejects.toThrow();
    await expect(replayCorpus([], 0, () => {})).rejects.toThrow();
  });
});

it("基于同局实值测试血量、打断技能、已落地控制的错误陈述与对照", () => {
  const prompt = buildFindingsPrompt(
    [
      {
        ...event,
        type: "kick-eaten",
        facts: { t: "12.3", interrupted: "Hex" },
      },
    ],
    "0:01  [STATE]   friends 1(Mage):89\n0:02  [CC ON ENEMY]   6(RDruid) ← Mortal Coil (by 2(DWarlock)) (1s)",
    "Mage",
  );
  const r = replayCoach(input(prompt));
  expect(r.challenges).toEqual([
    "answerGridHp",
    "answerInterruptedSkill",
    "answerLandedControlImmune",
  ]);
  expect(r.failures).toEqual([]);
});

describe("按视角和事件回放", () => {
  const noted = {
    ...event,
    decisionNotes: ["Control opener: 联盟 (teammate)."],
    decisionEvidence: [
      {
        kind: "control" as const,
        spell: "晕",
        spellId: "3",
        fromMs: 12,
        end: "unknown" as const,
      },
    ],
  };
  const { key, prompt, promptHash } = input(buildFindingsPrompt([noted], "CTX", "Priest"));
  const row = { key, prompt, promptHash };
  const bound = {
    ...row,
    decisionArchive: archiveDecisions(row.prompt, [noted]),
  };
  it("新归档缺失、文案孤立或校验不符时拒绝，不得静默降级", () => {
    expect(() => replayCoach(row)).toThrow(/Missing structured/);
    expect(replayCoach(row, { legacy: true })).toMatchObject({protocol: "legacy", noteChecks: null});
    expect(() => replayCoach({...row, reply}, {legacy: true})).toThrow(/Legacy/);
    expect(() => replayCoach(bound, {legacy: true})).toThrow(/Legacy/);
    expect(() => replayCoach(row, { structured: true })).toThrow(
      /Missing structured/,
    );
    expect(() =>
      replayCoach(
        { ...row, decisionArchive: archiveDecisions(row.prompt, []) },
        { structured: true },
      ),
    ).toThrow(/Unbound display/);
    expect(() =>
      replayCoach({
        ...bound,
        decisionArchive: { ...bound.decisionArchive, entries: [] },
      }),
    ).toThrow();
    expect(replayCoach(bound, { structured: true })).toMatchObject({
      noteChecks: 1,
      protocol: "structured",
      events: [{ unknown: ["control"] }],
    });
  });
  it("仅指定的视角携带明细，缺失选定视角时报错", async () => {
    expect(replayCoach(bound).events[0]).not.toHaveProperty("facts");
    expect(replayCoach(bound, { traceKey: "a" }).events[0]).toMatchObject({
      facts: event.facts,
      evidence: noted.decisionEvidence,
    });
    await expect(
      replayCorpus([JSON.stringify(bound)], 1, () => {}, {
        traceKey: "absent",
      }),
    ).rejects.toThrow();
  });
  it("结构改变但文本不变，也能按身份追查未知与证据", () => {
    const known = {
      ...noted,
      decisionEvidence: [{ ...noted.decisionEvidence[0], end: 33 }],
    };
    const a = replayCoach({
      ...row,
      decisionArchive: archiveDecisions(row.prompt, [known]),
    });
    const b = replayCoach(bound);
    expect(replayDelta(a, b)).toMatchObject({
      first: "evidence",
      evidence: ["shield"],
      unknownAdded: ["shield/control"],
      prompt: false,
    });
    expect(replayDelta(b, b).first).toBeNull();
    expect(() => replayDelta(a, { ...b, key: "other" })).toThrow();
    expect(() => replayDelta(a, { ...b, duplicates: ["shield"] })).toThrow();
    const changed = replayCoach(
      input(buildFindingsPrompt([{ ...event, id: "swap" }], "CTX", "Priest")),
    );
    expect(replayDelta(a, changed)).toMatchObject({
      first: "menu",
      lost: ["shield"],
      added: ["swap"],
    });
  });
  it("回答、修复结果、引用丢失和实际 token 使用量分开核对", () => {
    const a = replayCoach({
      ...input(),
      matchId: "a",
      reply,
      usage: { inputTokens: 50, outputTokens: 12 },
    });
    expect(a.reply?.citations).toEqual([["shield"]]);
    expect(() =>
      replayCoach({ ...input(), usage: { inputTokens: 1, outputTokens: 0 } }),
    ).toThrow();
    const b = {
      ...a,
      reply: { ...a.reply!, citations: [], outputHash: "other" },
    };
    expect(replayDelta(a, b)).toMatchObject({
      first: "audit",
      raw: false,
      lostCitations: ["shield"],
    });
    expect(
      replayDelta(a, { ...b, reply: { ...b.reply, rawHash: "different" } })
        .first,
    ).toBe("response");
  });
  it("对照必须有完整结尾且视角唯一", async () => {
    const line = JSON.stringify({ schema: 1, ...replayCoach(bound) });
    const end = JSON.stringify({ schema: 1, total: { views: 1 } });
    expect((await baseline([line, end], 1)).size).toBe(1);
    for (const lines of [
      [line],
      [line, line, end],
      [line, end, end],
      [end],
      [line, JSON.stringify({ total: { views: 1 } })],
    ])
      await expect(baseline(lines, 1)).rejects.toThrow();
  });
});

it("人工定性必须绑定最终回答，未审项目不能充作正确", () => {
  const v = {
    index: 0,
    fact: "supported",
    tactic: "infeasible",
    use: "misused",
    witness: "row 5",
  } as const;
  const review = { outputHash: digest(reply.rendered), items: [v] };
  const check = (value: {
    outputHash: string;
    items: Array<Omit<typeof v, "index"> & { index: number }>;
  }) =>
    replayCoach({
      ...input(),
      matchId: "a",
      reply: { ...reply, review: value },
    });
  expect(check(review).reply?.reviewed).toEqual([v]);
  expect(() => check({ ...review, outputHash: "wrong" })).toThrow();
  expect(() => check({ ...review, items: [v, v] })).toThrow();
  expect(() => check({ ...review, items: [{ ...v, index: 1 }] })).toThrow();
});

it("比较时忽略对象键序，保留证据发生顺序", () => {
  const a = {
    kind: "release",
    spellId: "12",
    spell: "控",
    atMs: 5,
    fromMs: 1,
    cause: "unknown",
  } as const;
  const b = { kind: "cover" } as const;
  const reordered = Object.fromEntries(Object.entries(a).reverse()) as typeof a;
  const test = (decisionEvidence: (typeof a | typeof b)[]) =>
    replayCoach({
      ...input(),
      decisionArchive: archiveDecisions(input().prompt, [
        { ...event, decisionEvidence },
      ]),
    });
  expect(replayDelta(test([a, b]), test([reordered, b])).first).toBeNull();
  expect(replayDelta(test([a, b]), test([b, a])).first).toBe("evidence");
});
