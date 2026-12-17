// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RescuePanel } from "../src/renderer/src/report/components/RescuePanel";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const mocked = vi.hoisted(() => ({ inspectRescue: vi.fn() }));
vi.mock("../src/renderer/src/report/derive/roundInspector", () => ({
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
    positionEvidence: {
      actor: { state: "fresh", method: "interpolated", ageMs: 50, samples: [{ line: 14 }, { line: 20 }] },
      target: { state: "fresh", method: "nearest", ageMs: 200, samples: [{ line: 16 }] },
      rangeConflict: true,
      rangeReason: "position-conflict",
      sightReason: "height-ambiguous",
    },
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
  expect(screen.getByText("真实视线未知 · 缺少高度信息，无法判定遮挡")).toBeTruthy();
  expect(screen.getByText(/50 ms · 插值 · 日志行 #15, #21/)).toBeTruthy();
  expect(screen.getByText(/最近采样和插值结论不同/)).toBeTruthy();
  fireEvent.click(screen.getByTestId("append-rescue"));
  expect(append).toHaveBeenCalledWith(
    expect.stringContaining("5.00s · 赛后复盘"),
  );
  expect(append).toHaveBeenCalledWith(
    expect.stringContaining("甲 → 丙 · 真言术：盾"),
  );
  expect(append).toHaveBeenCalledWith(expect.stringContaining("回合行 14"));
  expect(append).toHaveBeenCalledWith(expect.stringContaining("两种位置读数不一致"));
});

it("asks for a target on ambiguous logged casts and supports presets from the overview", async () => {
  const source = loadRealMatchFixture();
  const players = [
    { id: "actor", name: "甲" },
    { id: "target", name: "乙" },
    { id: "target2", name: "丙" },
  ];
  const inspect = vi.fn().mockReturnValue({
    status: "observed",
    observedOnly: true,
    distance: 12,
    nominal: null,
    geometry: "unknown",
    cooldown: "unknown",
    cooldownBefore: "unknown",
    effectTargetId: null,
    locked: false,
    outOfRange: false,
    controls: [],
    observedMs: source.startTime + 5000,
    castLine: null,
    castLines: [13, 15],
    lastCast: null,
    actorSample: { ms: null, line: null },
    targetSample: { ms: null, line: null },
  });
  mocked.inspectRescue.mockResolvedValue({
    start: source.startTime,
    players,
    inspect,
    targets: () => players,
    firstDeath: () => null,
    observedTargets: () => ["target", "target2"],
    spells: () => [
      { id: "2061", name: "快速治疗" },
      { id: "47540", name: "苦修", observedOnly: true, observedNow: true },
    ],
  });
  const view = render(<RescuePanel source={source} at={5} index={0} review />);
  const picker = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "救援目标",
  });
  expect(picker.value).toBe("");
  expect(inspect).not.toHaveBeenCalled();
  expect(screen.getByText(/同一时刻记录了多个目标/)).toBeTruthy();
  fireEvent.change(picker, { target: { value: "target" } });
  expect(inspect).toHaveBeenLastCalledWith(
    5,
    "review",
    "actor",
    "47540",
    "target",
  );
  expect(screen.getByText(/回合行 14, 16（无法确定唯一行）/)).toBeTruthy();
  view.rerender(
    <RescuePanel
      source={source}
      at={5}
      index={0}
      review
      initialSkillId="2061"
      initialTargetId="target2"
    />,
  );
  await screen.findByRole("combobox", { name: "救援目标" });
  expect(inspect).toHaveBeenLastCalledWith(
    5,
    "review",
    "actor",
    "2061",
    "target2",
  );
});

it("shows a witnessed 0-yard self cast and carries the same wording into the draft", async () => {
  const source = loadRealMatchFixture();
  const actor = { id: "actor", name: "甲" };
  mocked.inspectRescue.mockResolvedValue({
    start: source.startTime,
    players: [actor],
    inspect: () => ({
      status: "observed", distance: 0, geometry: "self", nominal: 40,
      positionEvidence: { rangeReason: "self-observed" },
      cooldown: "unknown", cooldownBefore: "unknown", controls: [],
      observedMs: source.startTime + 5000, castLine: 13,
      actorSample: { ms: null, line: null }, targetSample: { ms: null, line: null },
    }),
    targets: () => [actor],
    firstDeath: () => null,
    spells: () => [{ id: "17", name: "真言术：盾" }],
  });
  const append = vi.fn();
  render(<RescuePanel source={source} at={5} index={0} review append={append} />);
  expect(await screen.findByText("本次自施已确认（0 码）")).toBeTruthy();
  expect(screen.getByText("实测距离证据")).toBeTruthy();
  expect(screen.queryByText("40.0 码")).toBeNull();
  fireEvent.click(screen.getByTestId("append-rescue"));
  expect(append).toHaveBeenCalledWith(expect.stringContaining("本次自施已确认（0 码）"));
});

it("shows distinct cooldown readings and keeps the copy recipient in the retrospective draft", async () => {
  const source = loadRealMatchFixture();
  const players = [
    { id: "actor", name: "甲" },
    { id: "logged", name: "乙" },
    { id: "recipient", name: "丙" },
  ];
  const inspect = vi.fn().mockReturnValue({
    status: "observed",
    distance: 12,
    nominal: null,
    geometry: "unknown",
    cooldownBefore: "unknown",
    cooldown: "on-cooldown-modeled",
    cooldownGap: { before: "clock", after: null },
    effectTargetId: "recipient",
    locked: false,
    outOfRange: false,
    controls: [],
    observedMs: source.startTime + 51171,
    castLine: 38,
    castLines: [38],
    actorSample: { ms: null, line: null },
    targetSample: { ms: null, line: null },
  });
  mocked.inspectRescue.mockResolvedValue({
    start: source.startTime,
    players,
    inspect,
    targets: () => players,
    firstDeath: () => null,
    observedTargets: () => ["logged"],
    spells: () => [{ id: "363916", name: "黑曜鳞片", observedNow: true }],
  });
  const append = vi.fn();
  const props = { source, at: 51.171, index: 0, append };
  const view = render(<RescuePanel {...props} review />);
  await screen.findByText("施法前冷却");
  expect(screen.getByText("施法前冷却").nextElementSibling?.textContent).toBe("日志时钟回退，恢复时间不确定");
  expect(screen.getByText("施法后冷却").nextElementSibling?.textContent).toBe("模型冷却中");
  expect(screen.getByText("日志目标").nextElementSibling?.textContent).toBe("乙");
  expect(screen.getByText("实际效果受益人").nextElementSibling?.textContent).toBe("丙");
  fireEvent.click(screen.getByTestId("append-rescue"));
  expect(append.mock.lastCall?.[0]).toContain("施法前冷却 · 日志时钟回退，恢复时间不确定\n施法后冷却 · 模型冷却中");
  expect(append.mock.lastCall?.[0]).toContain("日志目标 · 乙\n实际效果受益人 · 丙");
  expect(append.mock.lastCall?.[0]).toContain("回合行 39");

  view.rerender(<RescuePanel {...props} review={false} />);
  expect(screen.queryByText("实际效果受益人")).toBeNull();
  fireEvent.click(screen.getByTestId("append-rescue"));
  expect(append.mock.lastCall?.[0]).not.toContain("实际效果受益人");
  expect(append.mock.lastCall?.[0]).toContain("施法前冷却 · 日志时钟回退，恢复时间不确定");
});

it("does not replace an exact event link with another rescue ability or target", async () => {
  const source = loadRealMatchFixture();
  const players = [{ id: "a", name: "甲" }, { id: "b", name: "乙" }];
  const inspect = vi.fn();
  mocked.inspectRescue.mockResolvedValue({
    start: source.startTime,
    players,
    inspect,
    targets: () => players,
    firstDeath: () => null,
    spells: () => [{ id: "2061", name: "快速治疗", observedNow: true }],
  });
  render(<RescuePanel
    source={source} at={5} index={0} review append={vi.fn()}
    initialSkillId="not-on-menu" initialTargetId="not-a-target"
  />);
  const ability = await screen.findByRole<HTMLSelectElement>("combobox", { name: "救援技能" });
  expect(ability.value).toBe("");
  fireEvent.change(ability, { target: { value: "2061" } });
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "救援目标" }).value).toBe("");
  expect(inspect).not.toHaveBeenCalled();
  expect(screen.queryByTestId("append-rescue")).toBeNull();
});

it("keeps the logged target caveat in the range display and the appended evidence", async () => {
  const source = loadRealMatchFixture();
  const players = [
    { id: "actor", name: "甲" },
    { id: "target", name: "乙" },
  ];
  const sample = { state: "missing", ageMs: null };
  mocked.inspectRescue.mockResolvedValue({
    start: source.startTime,
    players,
    targets: () => players,
    firstDeath: () => null,
    observedTargets: () => ["target"],
    spells: () => [
      { id: "1064", name: "治疗链", observedOnly: true, observedNow: true },
    ],
    inspect: () => ({
      status: "observed",
      observedOnly: true,
      distance: 52,
      nominal: null,
      geometry: "unknown",
      cooldown: "unknown",
      cooldownBefore: "unknown",
      controls: [],
      observedMs: source.startTime + 5000,
      castLine: 17,
      castLines: [17],
      lastCast: null,
      positionEvidence: {
        actor: sample,
        target: sample,
        rangeReference: { yards: 40, unitTarget: false, mismatch: true },
      },
      actorSample: { ms: null, line: null },
      targetSample: { ms: null, line: null },
    }),
  });
  const append = vi.fn();
  render(
    <RescuePanel
      source={source}
      at={5}
      index={0}
      review
      append={append}
      initialSkillId="1064"
      initialTargetId="target"
    />,
  );
  expect(await screen.findByText("技能射程参考")).toBeTruthy();
  expect(
    screen.getByText(/40.0 码.*无法确认该射程.*采样距离超过参考范围/),
  ).toBeTruthy();
  fireEvent.click(screen.getByTestId("append-rescue"));
  expect(append).toHaveBeenCalledWith(
    expect.stringContaining("无法确认该射程是否适用于记录的目标"),
  );
});

it("reports an absent inspection as failed instead of loading forever", async () => {
  mocked.inspectRescue.mockResolvedValueOnce(undefined);
  render(<RescuePanel source={loadRealMatchFixture()} at={5} index={0} review />);
  expect(await screen.findByText("救援证据暂不可读。")).toBeTruthy();
});
