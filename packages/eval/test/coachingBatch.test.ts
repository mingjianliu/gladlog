import { buildFindingsPrompt } from "@gladlog/analysis";
import { EVENT_LEGEND } from "@gladlog/analysis/src/analysis/coachingBatches";
import { decisionLines } from "@gladlog/analysis/src/analysis/decisionNotes";
import type { ActionPoint, CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it } from "vitest";

import {
  acceptedSnapshot,
  digest,
  reviewPassed,
  stagePrompt,
  verifyReceipt,
} from "../src/ab/coachingBatch";
import { evidenceNotes } from "../src/ab/evidenceNotes";
import { readMenu } from "../src/ab/menuOf";

const menuOf = (prompt: string) => readMenu(prompt, undefined, "menu-only").rows;
import { summarizeActionPoints } from "../src/quality/actionWindow";

// Independent expected placement based on structured events. Production
// has no way to switch an experiment on.
function expectedBatch(events: CandidateEvent[], ctx: string, spec: string, ids: string[]) {
  const rows = evidenceNotes(events, ids).map((note) => note.instruction);
  const lines = buildFindingsPrompt(events, ctx, spec).split("\n");
  const legend = lines.lastIndexOf(EVENT_LEGEND);
  expect(legend).toBeGreaterThan(0);
  lines.splice(legend + 1 + decisionLines(events).length, 0, ...rows);
  return lines.join("\n");
}

const kick: CandidateEvent = {
  id: "kick:1",
  type: "kick-eaten",
  t: 78.2,
  unitNames: ["Mage", "Enemy"],
  facts: { t: "78.2", ourBurst: "Avenging Wrath" },
};
const id = "kick-ownership";
describe("逐批验收教练证据", () => {
  it("冻结输入与实验臂直接渲染同一批次逐字一致，多个命中只加一次说明", () => {
    const rows = [kick, { ...kick, id: "kick:2" }];
    const before = buildFindingsPrompt(rows, "CTX", "Fire Mage");
    const r = stagePrompt(before, id);
    expect(before).not.toContain("is team context");
    expect(r.events).toEqual(["kick:1", "kick:2"]);
    expect(r.treatment).toEqual(
      expectedBatch(rows, "CTX", "Fire Mage", [id]),
    );
    expect(r.treatment.split("is team context")).toHaveLength(2);
    expect(menuOf(r.treatment)).toEqual(menuOf(before));
    expect(() => stagePrompt(r.treatment, id)).toThrow(/already/);
  });
  it("空菜单、仅敌方爆发或不同事件类型不改字节", () => {
    for (const rows of [
      [],
      [{ ...kick, facts: { enemyBurst: "Avatar" } }],
      [{ ...kick, type: "death" }],
    ]) {
      const before = buildFindingsPrompt(rows, "CTX", "Fire Mage");
      expect(stagePrompt(before, id)).toMatchObject({
        bytes: 0,
        treatment: before,
        events: [],
      });
    }
  });
  it("拒绝未知批次、重复配置、重复事件与损坏的菜单", () => {
    const prompt = buildFindingsPrompt([kick], "CTX", "Fire Mage");
    for (const bad of ["nope", "constructor", "__proto__"])
      expect(() => stagePrompt(prompt, bad)).toThrow();
    expect(() => evidenceNotes([], [id, id])).toThrow();
    for (const bad of [
      prompt + prompt,
      prompt.replace(" facts={", " facts=?"),
      buildFindingsPrompt([kick, kick], "CTX", "Fire Mage"),
    ])
      expect(() => stagePrompt(bad, id)).toThrow();
  });
});
it("响应绑定输入、原文、模型和运行配置，同局换组也拒绝", () => {
  const receipt = {
    promptHash: digest("before"),
    responseHash: digest("raw"),
    model: "test",
    harness: "medium",
  };
  expect(verifyReceipt(receipt, digest("before"), "raw")).toBe(
    JSON.stringify(["test", "medium"]),
  );
  expect(() => verifyReceipt(receipt, digest("after"), "raw")).toThrow();
  expect(() => verifyReceipt(receipt, digest("before"), "edited")).toThrow();
});
it("拒绝漏审、错序、未通过、无理由或已过期的验收", () => {
  const review = {
    reviewer: "test",
    evidence: digest("v1"),
    decisions: [{ ordinal: 3, pass: true, reason: "example" }],
  };
  expect(reviewPassed(review, "v1", [3])).toBe(true);
  for (const ids of [[1], [3, 5], []])
    expect(reviewPassed(review, "v1", ids)).toBe(false);
  expect(reviewPassed(review, "v2", [3])).toBe(false);
  for (const d of [{ pass: false }, { reason: " " }])
    expect(
      reviewPassed(
        { ...review, decisions: [{ ...review.decisions[0], ...d }] },
        "v1",
        [3],
      ),
    ).toBe(false);
});
it("上批的输入清单、审计结果和裁定都绑定已验收快照", () => {
  const baseline = acceptedSnapshot(
    "index",
    ["a", "b"],
    "plan",
    "answers",
    "review",
  );
  expect(
    acceptedSnapshot("index", ["b", "a"], "plan", "answers", "review"),
  ).not.toEqual(baseline);
  expect(
    acceptedSnapshot("index", ["a", "b"], "plan", "other", "review"),
  ).not.toEqual(baseline);
  expect(
    acceptedSnapshot("index", ["a", "b"], "plan", "answers", "other"),
  ).not.toEqual(baseline);
});

it("保留同名爆发的本人和队友来源，冻结输入和实验组合顺序一致", () => {
  const ourBurstSources = ["teammate", "self", "teammate"].map((source) => ({
    spell: "Avenging Wrath",
    spellId: "31884",
    source,
  })) as NonNullable<CandidateEvent["ourBurstSources"]>;
  const events = [{ ...kick, ourBurstSources }];
  const before = expectedBatch(events, "CTX", "Fire Mage", [id]);
  const after = expectedBatch(events, "CTX", "Fire Mage", [
    "kick-sources",
    id,
  ]);
  expect(after).toContain(
    "78.2s: Avenging Wrath [teammate] + Avenging Wrath [self]",
  );
  expect(
    stagePrompt(before, "kick-sources", [
      { id: kick.id, ourBurstSources: [...ourBurstSources] },
    ]).treatment,
  ).toEqual(after);
  expect(menuOf(after)).toEqual(menuOf(before));
});

it("来源不明保持未知，缺行、错技能或阵营冲突禁止对账", () => {
  const prompt = buildFindingsPrompt([kick], "CTX", "Fire Mage");
  const source = {
    spell: "Avenging Wrath",
    spellId: "31884",
    source: "unknown" as const,
  };
  const evidence = { id: kick.id, ourBurstSources: [source] };
  expect(stagePrompt(prompt, "kick-sources", [evidence]).treatment).toContain(
    "Avenging Wrath [unknown]",
  );
  expect(() => stagePrompt(prompt, "kick-sources")).toThrow();
  for (const wrong of [
    { ...source, spell: "Avatar" },
    { ...source, source: "opponent" as const },
  ])
    expect(() =>
      stagePrompt(prompt, "kick-sources", [
        { id: kick.id, ourBurstSources: [wrong] },
      ]),
    ).toThrow();
});

it("多技能与重复来源逐行对齐，默认提示不泄漏研究字段", () => {
  const facts = { t: "78.2", ourBurst: "Power Infusion + Dragonrage" };
  const first = { ...kick, facts };
  const next = { ...first, id: "kick:2", facts: { ...facts, t: "81.3" } };
  const teammate = {
    spell: "Power Infusion",
    spellId: "10060",
    source: "teammate" as const,
  };
  const self = {
    spell: "Dragonrage",
    spellId: "375087",
    source: "self" as const,
  };
  const rows = [first, next].map((e) => ({
    ...e,
    ourBurstSources: [teammate, self, teammate],
  }));
  const base = buildFindingsPrompt([first, next], "CTX", "Devastation Evoker");
  expect(buildFindingsPrompt(rows, "CTX", "Devastation Evoker")).toBe(base);
  const staged = stagePrompt(base, "kick-sources", rows);
  expect(staged.events).toEqual([first.id, next.id]);
  expect(staged.treatment).toEqual(
    expectedBatch(rows, "CTX", "Devastation Evoker", ["kick-sources"]),
  );
  expect(staged.treatment).toContain(
    "Power Infusion [teammate] + Dragonrage [self]",
  );
  expect(() => stagePrompt(base, "kick-sources", [rows[0]])).toThrow();
});

it("死亡前的拒绝只绑定有记录的技能，冻结和直接渲染相同", () => {
  const d = {
    ...kick,
    type: "death",
    id: "death:A:53",
    facts: { t: "52.8", side: "friendly" },
  };
  const defensiveAttempts = [
    {
      spellId: "109304",
      spell: "Exhilaration",
      refused: [{ atMs: 51599, why: "not ready yet" }],
      successesMs: [],
    },
  ];
  const plain = buildFindingsPrompt([d], "CTX", "Hunter");
  const event = { ...d, defensiveAttempts };
  expect(buildFindingsPrompt([event], "CTX", "Hunter")).toEqual(plain);
  const staged = stagePrompt(plain, "death-attempts", undefined, [event]);
  expect(staged.treatment).toBe(
    expectedBatch([event], "CTX", "Hunter", ["death-attempts"]),
  );
  expect(staged.treatment).toContain("Exhilaration refused at 51.599s");
  expect(staged.treatment).toContain("rejection target not recorded");
  expect(staged.treatment).not.toContain("Aspect of the Turtle refused");
  expect(() => stagePrompt(plain, "death-attempts")).toThrow();
  expect(() =>
    stagePrompt(plain, "death-attempts", undefined, [
      { ...event, id: "another" },
    ]),
  ).toThrow();
  expect(
    stagePrompt(plain, "death-attempts", undefined, [
      { ...event, defensiveAttempts: [] },
    ]).bytes,
  ).toBe(0);
});

it("敌方死亡不能触发或接收友方防御证据", () => {
  const e = {
    ...kick,
    type: "death",
    facts: { side: "enemy", t: "78.2" },
    defensiveAttempts: [
      {
        spellId: "109304",
        spell: "Exhilaration",
        refused: [{ atMs: 78000, why: "not ready yet" }],
        successesMs: [],
      },
    ],
  };
  expect(evidenceNotes([e], ["death-attempts"])).toEqual([]);
  const prompt = buildFindingsPrompt([e], "CTX", "Hunter");
  expect(() => stagePrompt(prompt, "death-attempts", undefined, [e])).toThrow();
});

describe("救援采样", () => {
  const open = {
    control: true,
    cooldown: true,
    gcd: true,
    mana: true,
    range: true,
    sight: true,
  };
  const points = [
    { ms: 73200, checks: { ...open, sight: false } },
    { ms: 73700, checks: { ...open, gcd: false, control: false, mana: null } },
    { ms: 74200, checks: { ...open, mana: null } },
  ];
  const save = {
    ...kick,
    type: "external-unused",
    id: "external-unused:1",
    facts: { t: "78.2", external: "Pain Suppression" },
  };
  const row = {
    id: save.id,
    deathS: save.t,
    spell: save.facts.external,
    points,
  };
  const batch = "external-window";
  const prompt = buildFindingsPrompt([save], "CTX", "Priest");
  it("不同时间的通过项不能拼起来，同一时刻多项限制只计一次", () => {
    const r = summarizeActionPoints(points, 78.2);
    expect(r).toMatchObject({ supported: 0, blocked: 2, unknown: 1 });
    expect([...r.blockedBy]).toEqual([
      ["sight", 1],
      ["control", 1],
      ["gcd", 1],
    ]);
    expect(
      summarizeActionPoints([...points, { ms: 74700, checks: open }], 78.2)
        .supported,
    ).toBe(1);
  });
  it("逐项以全部采样为分母，区分交集、未知、反应余量和实际冷却", () => {
    const points = Array.from({ length: 10 }, (_, i) => ({
      ms: 73200 + i * 500,
      checks: {
        ...open,
        mana: i >= 4,
        sight: i >= 2,
        range: i < 3 ? null : true,
        gcd: null,
        cooldown: i >= 3,
      },
      cooldownTiming: {
        reason: i === 0 ? "cooling" : i < 3 ? "recent-return" : "ready",
        readyAtInstant: i !== 0,
        readyInTime: i >= 3,
      },
    } as const));
    const render = (samples: ActionPoint[]) =>
      stagePrompt(prompt, batch, undefined, undefined, [{ ...row, points: samples }]).treatment;
    const note = render(points);
    expect(note).toContain("0 jointly supported, 4 restricted, 6 unresolved");
    expect(note).toContain("mana: 6/10 supported, 4/10 restricted, 0/10 unknown");
    expect(note).toContain("range: 7/10 supported, 0/10 restricted, 3/10 unknown");
    expect(note).toContain("global cooldown: 0/10 supported, 0/10 restricted, 10/10 unknown");
    expect(note).toContain("line of sight: 8/10 supported, 2/10 restricted");
    expect(note).toContain("1/10 still cooling, 2/10 ready but within reaction margin");
    expect(note).toContain("range and line of sight supported together at 7/10");
    const disjoint = [
      { ms: 73200, checks: { ...open, range: false } },
      { ms: 73700, checks: { ...open, sight: false } },
    ];
    expect(render(disjoint)).toContain("range and line of sight supported together at 0/2");
    expect(note).toContain("another spell");
    expect(note).toContain("rule out a missed save");
    expect(note).toContain("continuous");
    expect(render(row.points)).not.toContain("still cooling");
    expect(render([{ ms: 73200, checks: open }])).toContain(
      "Leave the time between samples unknown",
    );
    expect(note).not.toContain("Leave the time between samples unknown");
  });

  it("按精确死亡时间校验，显示值舍去的毫秒仍在窗口内", () => {
    const window = {
      ...row,
      deathS: 78.269,
      points: [{ ms: 78268, checks: open }],
    };
    expect(
      stagePrompt(prompt, batch, undefined, undefined, [window]).treatment,
    ).toContain("1 jointly supported");
    for (const deathS of [78.268, 78.3])
      expect(() =>
        stagePrompt(prompt, batch, undefined, undefined, [
          { ...window, deathS },
        ]),
      ).toThrow();
  });
  it("拒绝缺失、错配、越界、倒序和损坏的证据", () => {
    expect(() => stagePrompt(prompt, batch)).toThrow(/Incomplete/);
    for (const bad of [
      { ...row, id: "other" },
      { ...row, spell: "Other" },
      { ...row, points: points.slice().reverse() },
      ...[-1, 73199, 78200, 78300].map((ms) => ({
        ...row,
        points: [{ ms, checks: open }],
      })),
      {
        ...row,
        points: [
          { ms: 73200, checks: { ...open, gcd: 1 as unknown as boolean } },
        ],
      },
    ])
      expect(() =>
        stagePrompt(prompt, batch, undefined, undefined, [bad]),
      ).toThrow();
  });
  it("只给实验臂补说明，菜单不变，未建模的救援不加说明", () => {
    const result = stagePrompt(prompt, batch, undefined, undefined, [row]);
    expect(result.treatment).toContain(
      "0 jointly supported, 2 restricted, 1 unresolved",
    );
    expect(menuOf(result.treatment)).toEqual(menuOf(prompt));
    expect(
      buildFindingsPrompt([{ ...save, actionPoints: points }], "CTX", "Priest"),
    ).toBe(prompt);
    expect(
      expectedBatch(
        [{ ...save, actionPoints: points }],
        "CTX",
        "Priest",
        [batch],
      ),
    ).toBe(result.treatment);
    expect(
      stagePrompt(prompt, batch, undefined, undefined, [{ ...row, points: [] }])
        .treatment,
    ).toBe(prompt);
  });
});
