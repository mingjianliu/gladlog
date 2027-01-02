import { describe, expect, it } from "vitest";

import type { ChatEvidence } from "../shared/chatProtocol";
import {
  ANALYSIS_BLOCK_INSTRUCTION,
  chatEventMenu,
  citedByTurn,
  parseAnalysisSteps,
  readChatEvidence,
  splitAnalysisBlock,
  withAnalysisBlockInstruction,
} from "./coachChatAnalysis";

const evidence: ChatEvidence = {
  events: [
    { id: "death:a:30", type: "death", t: "30", unitNames: ["Me-R"] },
    { id: "cd-waste:b", type: "cd-waste", unitNames: ["Me-R"] },
  ],
  unitNames: ["Me-R", "Mate-R"],
  durationS: 95.4,
};
const block = (v: unknown) =>
  `<analysis-steps>${JSON.stringify(v)}</analysis-steps>`;

it("问题原文在前,指令在后;中英文用同一段指令", () => {
  expect(withAnalysisBlockInstruction("问")).toBe(
    `问\n\n${ANALYSIS_BLOCK_INSTRUCTION}`,
  );
});

it("正文与块分开:块不进正文", () => {
  const reply = `## 结论\n重叠了 2 秒。\n\n${block([{ text: "s", evidence: [] }])}\n`;
  const r = splitAnalysisBlock(reply);
  expect(r.answer).toBe("## 结论\n重叠了 2 秒。");
  expect(JSON.parse(r.block!)).toEqual([{ text: "s", evidence: [] }]);
});

it("没有块:正文原样,块为 null", () => {
  expect(splitAnalysisBlock("只有回答")).toEqual({
    answer: "只有回答",
    block: null,
  });
});

it("块被包在代码围栏里:围栏一起去掉", () => {
  const r = splitAnalysisBlock("回答\n\n```json\n" + block([]) + "\n```");
  expect(r).toEqual({ answer: "回答", block: "[]" });
});

it("块没写完(没有结束标记):正文到开始标记为止,不存步骤", () => {
  const r = splitAnalysisBlock('回答\n<analysis-steps>[{"text": "半截');
  expect(r).toEqual({ answer: "回答", block: null });
  expect(parseAnalysisSteps(r.block, evidence)).toEqual([]);
});

it("块后面还有话:留在正文里", () => {
  expect(splitAnalysisBlock(`回答\n${block([])}\n补充一句`).answer).toBe(
    "回答\n\n补充一句",
  );
});

it("引用逐条核对:事件 id 在菜单里、对象是本场玩家、区间在比赛内才保留", () => {
  const steps = parseAnalysisSteps(
    JSON.stringify([
      {
        text: " 对照两个减伤的生效区间 ",
        evidence: [
          { event: "death:a:30" },
          { event: "death:invented:99" },
          { unit: "Mate", from: 28, to: 30 },
          { unit: "Stranger-R", from: 1, to: 2 },
          { unit: "Me-R", from: 90, to: 120 },
          { unit: "Me-R", from: 31, to: 30 },
          { unit: "Me-R", from: "28", to: 30 },
          { unit: "Me-R", from: 90, to: 96 },
          "junk",
        ],
      },
      { text: "没有可定位的证据" },
      { text: "", evidence: [{ event: "death:a:30" }] },
      "junk",
    ]),
    evidence,
  );
  expect(steps).toEqual([
    {
      text: "对照两个减伤的生效区间",
      evidenceRefs: [
        { kind: "event", eventId: "death:a:30" },
        { kind: "hpRange", unit: "Mate-R", startS: 28, endS: 30 },
        { kind: "hpRange", unit: "Me-R", startS: 90, endS: 96 },
      ],
    },
    { text: "没有可定位的证据", evidenceRefs: [] },
  ]);
});

it("没有可核对的清单:步骤文本保留,引用全部为空", () => {
  expect(
    parseAnalysisSteps(
      JSON.stringify([{ text: "s", evidence: [{ event: "death:a:30" }] }]),
      undefined,
    ),
  ).toEqual([{ text: "s", evidenceRefs: [] }]);
});

it("块不是 JSON 数组:没有步骤", () => {
  expect(parseAnalysisSteps("not json", evidence)).toEqual([]);
  expect(parseAnalysisSteps('{"text":"x"}', evidence)).toEqual([]);
  expect(parseAnalysisSteps(null, evidence)).toEqual([]);
});

it("播种用的事件菜单:每个事件一行,整局事件写 whole-round", () => {
  expect(chatEventMenu(evidence)).toBe(
    "  - id=death:a:30 type=death t=30s units=Me-R\n" +
      "  - id=cd-waste:b type=cd-waste t=whole-round units=Me-R",
  );
  expect(chatEventMenu(undefined)).toBe("");
});

it("IPC 过来的清单只留形状对的部分;整体不对就当没有", () => {
  expect(readChatEvidence(null)).toBeUndefined();
  expect(readChatEvidence({ events: [], unitNames: [] })).toBeUndefined();
  expect(
    readChatEvidence({
      events: [
        { id: "a", type: "death", t: 3, unitNames: ["x", 1] },
        { id: 1 },
      ],
      unitNames: ["x", null],
      durationS: 10,
    }),
  ).toEqual({
    events: [{ id: "a", type: "death", unitNames: ["x"] }],
    unitNames: ["x"],
    durationS: 10,
  });
});

it("两个连着的块:都从正文里去掉,步骤按顺序合并", () => {
  const r = splitAnalysisBlock(
    `回答\n${block([{ text: "一", evidence: [] }])}\n${block([{ text: "二", evidence: [] }])}`,
  );
  expect(r.answer).toBe("回答");
  expect(JSON.parse(r.block!)).toEqual([
    { text: "一", evidence: [] },
    { text: "二", evidence: [] },
  ]);
});

it("正文里提到标记本身:不当成块,后面的话不被截掉", () => {
  const reply = "A literal `<analysis-steps>` marks the start of the block.";
  expect(splitAnalysisBlock(reply)).toEqual({ answer: reply, block: null });
  const r = splitAnalysisBlock(`${reply}\n\n${block([])}`);
  expect(r).toEqual({ answer: reply, block: "[]" });
});

it("步骤文本里带着标记:整块照样读出来,正文不漏 JSON", () => {
  const steps = [
    {
      text: "the <analysis-steps> tag and </analysis-steps> too",
      evidence: [],
    },
  ];
  const r = splitAnalysisBlock(`回答\n${block(steps)}`);
  expect(r.answer).toBe("回答");
  expect(JSON.parse(r.block!)).toEqual(steps);
});

it("同名不同服:带服务器名必须完全对上;不带服务器名要只对上一个人", () => {
  const ev: ChatEvidence = {
    events: [],
    unitNames: ["Alex-One", "Alex-Two", "Solo-Realm-CN"],
    durationS: 60,
  };
  const cite = (unit: string) =>
    parseAnalysisSteps(
      JSON.stringify([{ text: "s", evidence: [{ unit, from: 1, to: 2 }] }]),
      ev,
    )[0]!.evidenceRefs;
  expect(cite("Alex-Missing")).toEqual([]);
  expect(cite("Alex")).toEqual([]);
  expect(cite("Alex-Two")).toEqual([
    { kind: "hpRange", unit: "Alex-Two", startS: 1, endS: 2 },
  ]);
  expect(cite("Solo")).toEqual([
    { kind: "hpRange", unit: "Solo-Realm-CN", startS: 1, endS: 2 },
  ]);
});

it("清单的形状再怪也不抛:当作没有清单", () => {
  const events = Object.assign([{ id: "a", type: "death" }], { flatMap: 7 });
  expect(
    readChatEvidence({ events, unitNames: [], durationS: 1 }),
  ).toBeUndefined();
});

it("标记里面的 JSON 又套了代码围栏:照样读出步骤,正文不漏", () => {
  const steps = [{ text: "s", evidence: [] }];
  const r = splitAnalysisBlock(
    "| a | b |\n|---|---|\n| 1 | 2 |\n\n<analysis-steps>\n```json\n" +
      JSON.stringify(steps, null, 1) +
      "\n```\n</analysis-steps>",
  );
  expect(r.answer).toBe("| a | b |\n|---|---|\n| 1 | 2 |");
  expect(JSON.parse(r.block!)).toEqual(steps);
});

it("坏块只去掉它自己:后面的话和后面的好块都留着", () => {
  const good = [{ text: "二", evidence: [] }];
  const r = splitAnalysisBlock(
    `回答\n<analysis-steps>[{"text": "一"},]</analysis-steps>\nKeep trinket for the next stun.\n${block(good)}`,
  );
  expect(r.answer).toBe("回答\n\nKeep trinket for the next stun.");
  expect(JSON.parse(r.block!)).toEqual(good);
});

describe("一轮问答留下所引事件的副本", () => {
  const evidence: ChatEvidence = {
    events: [
      { id: "a", type: "death", t: "3", unitNames: ["Me-R"], facts: { hp: "9" } },
      { id: "b", type: "death", unitNames: ["Me-R"] },
      { id: "c", type: "death", unitNames: ["Me-R"], facts: {} },
    ],
    unitNames: ["Me-R"],
    durationS: 60,
  };
  const step = (...ids: string[]) => ({
    text: "s",
    evidenceRefs: ids.map((eventId) => ({ kind: "event" as const, eventId })),
  });

  it("只留引用到的,各一份;没带事实的旧页面也能存", () => {
    expect(citedByTurn([step("a", "b"), step("a")], evidence)).toEqual([
      { id: "a", type: "death", t: "3", unitNames: ["Me-R"], facts: { hp: "9" } },
      { id: "b", type: "death", unitNames: ["Me-R"], facts: {} },
    ]);
    expect(citedByTurn([step()], evidence)).toEqual([]);
    expect(citedByTurn([step("a")], undefined)).toEqual([]);
  });

  it("过进程边界时事实里不是文字的值丢掉", () => {
    const read = readChatEvidence({
      ...evidence,
      events: [{ ...evidence.events[0], facts: { hp: "9", bad: 1 } }],
    });
    expect(read!.events[0]!.facts).toEqual({ hp: "9" });
  });
});
