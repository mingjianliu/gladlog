// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RoundChecks } from "../src/renderer/src/report/components/RoundOverview";
import type { inspectEvidence } from "../src/renderer/src/report/derive/roundInspector";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const mocked = vi.hoisted(() => ({ inspectEvidence: vi.fn() }));
vi.mock("../src/renderer/src/report/derive/roundInspector", () => ({
  inspectEvidence: mocked.inspectEvidence,
}));

type Event = Awaited<ReturnType<typeof inspectEvidence>>[number];

it("keeps the effect recipient and evidence separate from the exact rescue query", async () => {
  const source = loadRealMatchFixture();
  const replay = {
    players: [
      { id: "a", name: "甲", spec: "Evoker", side: 0, healer: true },
      { id: "b", name: "乙", spec: "Warrior", side: 0, healer: false },
      { id: "c", name: "丙", spec: "Mage", side: 0, healer: false },
    ],
  };
  const cast: Event = {
    actor: "a", target: "b", id: "363916", name: "黑曜鳞片", second: 51.171,
    position: null, beforeRead: null, cooldownBefore: null, withinSlack: false, auraLine: null,
    kind: "cast", line: 0, healLine: null, triggerLine: null, effectLine: 12,
    effectTargetId: "c", rangeReference: null, distance: 9.1, observed: true, obstacle: false,
    outside: false, missing: false, observedOnly: false,
  };
  const missing: Event = {
    ...cast, id: "test-missing", name: "麦琳瑟拉的祝福", second: 53,
    line: 19, kind: "cast", effectLine: null, effectTargetId: null,
    observed: false, missing: true,
  };
  const spatial: Event = {
    ...cast, id: "2061", name: "快速治疗", second: 55, line: 21,
    effectLine: null, effectTargetId: null, obstacle: true,
  };
  const companion: Event = {
    ...missing, id: "194509", name: "耀", second: 56, line: 23,
    kind: "companion", triggerLine: 24, healLine: 25,
  };
  mocked.inspectEvidence.mockResolvedValue([
    cast, missing, spatial, companion,
    { ...companion, id: "1265991", line: 40, kind: "automatic", triggerLine: null, healLine: null },
    { ...companion, id: "test-replay", name: "重放技能", line: 26, kind: "replay", triggerLine: null, healLine: null },
    { ...companion, id: "test-uncertain", name: "待定技能", line: 27, kind: "uncertain", triggerLine: null, healLine: null },
  ]);
  const rescue = vi.fn();
  render(<RoundChecks source={source} replay={replay} rescue={rescue} />);

  expect(await screen.findByText("日志目标 · 乙 · 实际效果受益人 · 丙")).toBeTruthy();
  expect(screen.getByText(/日志行 #1 · 效果行 #13/)).toBeTruthy();
  expect(screen.getByText(/触发行 #25 · 同技能治疗 #26/)).toBeTruthy();
  const copyButton = screen.getByRole("button", { name: /51\.171s/ });
  fireEvent.click(copyButton);
  expect(rescue).toHaveBeenCalledTimes(1);
  expect(rescue).toHaveBeenCalledWith(expect.objectContaining({
    actor: "a", target: "b", id: "363916", second: 51.171,
  }));
  expect(screen.queryByRole("button", { name: /麦琳瑟拉|伴生效果|重放效果|主动施法未确认/ })).toBeNull();
  expect(screen.getAllByText(/需核对归属 · 技能表未收录/)).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "只看需复核 · 3" }));
  expect(screen.queryByText("伴生效果")).toBeNull();
  expect(screen.getByText(/地图连线有遮挡/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /黑曜鳞片/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "自动、伴生、重放与待定 · 4" }));
  for (const label of ["自动效果", "伴生效果", "重放效果", "主动施法未确认"]) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(screen.queryByRole("button", { name: /黑曜鳞片/ })).toBeNull();
  expect(screen.getAllByText("技能表未收录")).toHaveLength(1);
});
