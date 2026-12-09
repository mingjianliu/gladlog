import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, expect, it } from "vitest";

import { buildAnalysisInput } from "../src/renderer/src/report/derive/analysisInput";
import { buildChatEvidence } from "../src/renderer/src/report/derive/chatEvidence";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const m = loadRealMatchFixture();

beforeAll(async () => {
  await ensureAnalysisData();
});

it("问答可引用的清单(#262):事件 id 就是分析输入的事件菜单,对象名是比赛上下文里写的名字", () => {
  const input = buildAnalysisInput(m, "fix-1")!;
  const ev = buildChatEvidence(m, "fix-1")!;
  expect(ev.events.map((e) => e.id)).toEqual(input.candidates.map((c) => c.id));
  expect(ev.events.every((e) => e.type.length > 0)).toBe(true);
  expect(ev.unitNames.length).toBeGreaterThan(0);
  // every player the context names is citable under the name it prints
  const printed = ev.unitNames.filter(
    (n) =>
      input.richContext.includes(n) ||
      input.richContext.includes(n.split("-")[0]!),
  );
  expect(printed).toEqual(ev.unitNames);
  expect(ev.durationS).toBeGreaterThan(0);
});

it("坏 source 不抛,返回 null", () => {
  expect(
    buildChatEvidence({ units: null } as unknown as typeof m, "bad"),
  ).toBeNull();
});
