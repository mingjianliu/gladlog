// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { TimingPanel } from "../src/renderer/src/report/components/TimingPanel";
import { type Language, makeT } from "../src/shared/i18n";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const mock = vi.hoisted(() => ({ run: vi.fn(), lang: "zh" as Language }));
vi.mock("@gladlog/analysis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@gladlog/analysis")>()),
  analyzeMitigationTiming: mock.run,
}));
vi.mock("../src/renderer/src/i18n/LangProvider", () => ({
  useT: () => ({ lang: mock.lang, t: makeT(mock.lang) }),
}));

afterEach(() => {
  mock.run.mockReset();
  mock.lang = "zh";
});

function record(
  start: number,
  player: string,
  id: string,
  name: string,
  at: number,
  estimated: boolean,
) {
  return {
    unitId: player,
    unit: player,
    id,
    name,
    at: start + at * 1000,
    appLine: 13,
    endLine: 30,
    line: 12,
    baseline: estimated ? null : { n: 8, wape: 0.05, nullWape: 0.25 },
    variants: [-1000, 1000].map((movement) => ({
      at: start + at * 1000 + movement,
      movement,
      status: movement < 0 ? "uncertain" : "modeled",
      delta: movement < 0 ? -30000 : 12000,
      lostProtection: 0,
      gainedProtection: 30000,
      n: 3,
      excluded: 1,
      hp: 80,
      maxHp: 1000000,
      sampleMs: start + at * 1000 + movement,
      nextPress: null,
      events: [{ at: start + at * 1000 + 500, line: 15 }],
    })),
  };
}

it("switches players, skills and time, then adds the selected retrospective evidence to a draft", async () => {
  const source = loadRealMatchFixture();
  const start = source.startTime;
  mock.run.mockReturnValue({
    results: [
      record(start, "队友甲", "22812", "树皮术", 10, false),
      record(start, "队友甲", "871", "盾墙", 20, true),
      record(start, "队友乙", "498", "圣佑术", 30, false),
    ],
  });
  const append = vi.fn();
  const jump = vi.fn();
  render(<TimingPanel source={source} append={append} jump={jump} />);
  const skill = await screen.findByRole("combobox", { name: "实际施放" });
  expect(screen.getByText("用已发生的逐击减伤前伤害回代")).toBeTruthy();
  const role = screen.getByRole("combobox", { name: "角色" });
  fireEvent.change(role, { target: { value: "队友乙" } });
  expect((skill as HTMLSelectElement).value).toBe("498@" + (start + 30000));
  fireEvent.click(screen.getByRole("button", { name: "查看实际施放时的状态" }));
  expect(jump).toHaveBeenLastCalledWith(30, "队友乙");
  fireEvent.change(role, { target: { value: "队友甲" } });
  fireEvent.change(skill, { target: { value: "871@" + (start + 20000) } });
  expect(screen.getByText(/条件估算/)).toBeTruthy();
  expect(screen.queryByText("用已发生的逐击减伤前伤害回代")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "替代时点" }), {
    target: { value: "1000" },
  });
  fireEvent.click(screen.getByRole("button", { name: "查看实际施放时的状态" }));
  fireEvent.click(screen.getByRole("button", { name: "查看替代时点的状态" }));
  expect(jump.mock.calls).toEqual([
    [30, "队友乙"],
    [20, "队友甲"],
    [21, "队友甲"],
  ]);
  expect(append).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("append-timing"));
  expect(append).toHaveBeenCalledOnce();
  const draft = append.mock.calls[0]?.[0] as string;
  for (const text of [
    "队友甲",
    "20.00 秒 → 21.00 秒",
    "赛后试算",
    "条件估算",
    "#16",
  ])
    expect(draft).toContain(text);
});

it("renders an English empty state without a draft action", async () => {
  mock.lang = "en";
  mock.run.mockReturnValue({ results: [] });
  render(<TimingPanel source={loadRealMatchFixture()} />);
  expect(
    await screen.findByText(/No defensive cast in this round/),
  ).toBeTruthy();
  expect(screen.queryByTestId("append-timing")).toBeNull();
});

it("hides old evidence immediately on a same-id reload and allows retry", async () => {
  const source = loadRealMatchFixture();
  mock.run.mockReturnValueOnce({
    results: [record(source.startTime, "旧角色", "22812", "树皮术", 10, false)],
  }).mockImplementationOnce(() => {
    throw Error("temporarily unavailable");
  }).mockReturnValueOnce({ results: [] });
  const view = render(<TimingPanel source={source} />);
  expect(await screen.findByRole("combobox", { name: "角色" })).toBeTruthy();
  view.rerender(<TimingPanel source={{ ...source }} />);
  expect(screen.queryByRole("combobox", { name: "角色" })).toBeNull();
  const alert = await screen.findByRole("alert");
  fireEvent.click(alert.querySelector("button")!);
  expect(await screen.findByText(makeT("zh")("report.state.TimingPanel.empty"))).toBeTruthy();
  expect(mock.run).toHaveBeenCalledTimes(3);
});
