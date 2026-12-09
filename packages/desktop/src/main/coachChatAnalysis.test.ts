import { expect, it } from "vitest";

import type { ChatEvidence } from "../shared/chatProtocol";
import {
  ANALYSIS_BLOCK_INSTRUCTION,
  chatEventMenu,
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
