import { buildFindingsPrompt } from "@gladlog/analysis";
import { describe, expect, it } from "vitest";

import { digest } from "../src/ab/coachingBatch";
import { replayCoach, replayCorpus } from "../src/ab/coachReplay";

const event = {
  id: "shield",
  type: "external-unused",
  t: 12.3,
  unitNames: ["Mage"],
  facts: { t: "12.3", external: "Life Cocoon" },
};
function input(prompt = buildFindingsPrompt([event], "CTX", "Priest")) {
  return { key: "a", prompt, promptHash: digest(prompt) };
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
