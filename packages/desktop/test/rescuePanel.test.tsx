// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RescuePanel } from "../src/renderer/src/report/components/RescuePanel";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const mocked = vi.hoisted(() => ({ inspectRescue: vi.fn() }));
vi.mock("../src/renderer/src/report/derive/rescueState", () => ({
  inspectRescue: mocked.inspectRescue,
}));

it("queries a selected target and ability and appends only the localized evidence draft", async () => {
  const source = loadRealMatchFixture();
  const players = [
    { id: "actor", name: "甲" },
    { id: "target", name: "乙" },
    { id: "target2", name: "丙" },
  ];
  const inspect = vi.fn().mockReturnValue({
    status: "unknown",
    distance: 21,
    nominal: 40,
    geometry: "unknown",
    cooldown: "ready-modeled",
    locked: false,
    outOfRange: false,
    controls: [],
    observedMs: null,
    lastCast: null,
    actorSample: { ms: source.startTime + 4500, line: 13 },
    targetSample: { ms: source.startTime + 4750, line: 25 },
  });
  mocked.inspectRescue.mockResolvedValue({
    start: source.startTime,
    players,
    inspect,
    targets: () => players,
    firstDeath: () => null,
    spells: () => [
      { id: "2061", name: "快速治疗" },
      { id: "17", name: "真言术：盾" },
    ],
  });
  const append = vi.fn();
  render(
    <RescuePanel source={source} at={5} index={0} review append={append} />,
  );
  fireEvent.change(await screen.findByRole("combobox", { name: "救援目标" }), {
    target: { value: "target2" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "救援技能" }), {
    target: { value: "17" },
  });
  expect(inspect).toHaveBeenLastCalledWith(
    5,
    "review",
    "actor",
    "17",
    "target2",
  );
  expect(screen.getByText("真实视线未知")).toBeTruthy();
  fireEvent.click(screen.getByTestId("append-rescue"));
  expect(append).toHaveBeenCalledWith(
    expect.stringContaining("5.00s · 赛后复盘"),
  );
  expect(append).toHaveBeenCalledWith(
    expect.stringContaining("甲 → 丙 · 真言术：盾"),
  );
  expect(append).toHaveBeenCalledWith(expect.stringContaining("回合行 14"));
});
