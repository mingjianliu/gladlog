// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { CoachChatCard } from "../src/renderer/src/report/components/CoachChatCard";
import { ReplayView } from "../src/renderer/src/report/components/ReplayView";
import { RoundInspector } from "../src/renderer/src/report/components/RoundInspector";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const mock = vi.hoisted(() => ({ inspect: vi.fn(), at: vi.fn() }));
vi.mock("../src/renderer/src/report/derive/roundInspector", () => ({
  inspectRound: mock.inspect,
}));

const source = loadRealMatchFixture();
const start = source.startTime;
const players = [
  { id: "p1", name: "前排", spec: "专精甲" },
  { id: "p2", name: "治疗", spec: "专精乙" },
];
const replay = { players, start, duration: 60, at: mock.at };
const open = () => fireEvent.click(screen.getByTestId("inspect-round"));
const sheet = () => within(screen.getByRole("dialog", { name: "查询状态" }));

beforeEach(() => {
  // jsdom supplies the dialog element without the native modal methods.
  const dialog = HTMLDialogElement.prototype;
  if (!dialog.showModal || !dialog.close) {
    Object.defineProperties(dialog, {
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.setAttribute("open", "");
        },
      },
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.removeAttribute("open");
        },
      },
    });
  }
  mock.at.mockImplementation((second: number, mode: "live" | "review") => {
    const units = players.map((_, i) => ({
      hp: 72 - 35 * i,
      damage: 10 * i,
      heal: 20 * i,
      absorb: 30 * i,
      controls: [],
      dr: {},
      locks: [],
      casting: null,
      effects: [],
      cooldowns: [],
      sampleMs: start + second * 1000,
      sampleLine: 0,
    }));
    return { units,
      facts: (id: string) => ({
        vitals: units.find((_, i) => players[i].id === id),
        effects: [],
        control: {
          active: mode === "review" && id === "p2" ? [{ name: "后续证据控制" }] : [],
          dr: id === "p2" ? { stun: 0.5 } : {}, locks: id === "p2" ? [{ school: "冰霜" }] : [],
        },
        cast: second === 12.5 && id === "p2" ? { name: "真实时点读条" } : null,
        position: { past: { point: id === "p2" ? [12, 31] : null } },
        cooldowns: id === "p2"
          ? [{ name: "冷却证据", kind: "defensive", state: "unknown", readyMs: null }]
          : [],
        pressedShield: mode === "review" && id === "p2"
          ? { state: "covered", sources: [{ spellId: "17" }] }
          : { state: "unknown" },
      }),
    };
  });
  mock.inspect.mockResolvedValue(replay);
});

afterEach(() => {
  mock.inspect.mockReset();
  mock.at.mockReset();
  vi.unstubAllGlobals();
});

it("opens from the playback time and pauses the running replay", async () => {
  render(
    <ReplayView
      source={source}
      seekReq={{ tMs: start + 24500, unitNames: [], nonce: 1 }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /播放/ }));
  expect(screen.getByRole("button", { name: /暂停/ })).toBeTruthy();
  open();
  expect(screen.getByRole("button", { name: /播放/ })).toBeTruthy();
  const slider = (await sheet().findByRole("slider")) as HTMLInputElement;
  expect(Number(slider.value)).toBeCloseTo(24.5, 0);
  expect(mock.at).toHaveBeenLastCalledWith(Number(slider.value), "live");
  fireEvent.click(sheet().getByRole("button", { name: "关闭" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: /播放/ })).toBeTruthy();
});

it("switches player at the selected time and explicitly enables later evidence", async () => {
  render(<RoundInspector source={source} second={6} />);
  open();
  const chooser = await sheet().findByRole("combobox", { name: "角色" });
  expect(sheet().getByText("72%")).toBeTruthy();
  fireEvent.change(chooser, { target: { value: "1" } });
  expect(sheet().getByText("37%")).toBeTruthy();
  expect(sheet().queryByText("72%")).toBeNull();
  fireEvent.change(sheet().getByRole("slider"), { target: { value: "12.5" } });
  expect(mock.at).toHaveBeenLastCalledWith(12.5, "live");
  expect(sheet().getByText("真实时点读条")).toBeTruthy();
  expect(sheet().getByText("冰霜")).toBeTruthy();
  expect(sheet().getByText("stun 0.5")).toBeTruthy();
  expect(sheet().getByText("12.0, 31.0")).toBeTruthy();
  expect(sheet().getAllByText(/冷却证据/).length).toBeGreaterThan(0);
  expect(sheet().queryByText("后续证据控制")).toBeNull();
  fireEvent.click(sheet().getByRole("checkbox", { name: /赛后复核/ }));
  expect(mock.at).toHaveBeenLastCalledWith(12.5, "review");
  expect(sheet().getByText("后续证据控制")).toBeTruthy();
  expect(sheet().getByText("#17")).toBeTruthy();
  fireEvent.click(sheet().getByRole("checkbox", { name: /赛后复核/ }));
  expect(sheet().queryByText("#17")).toBeNull();
});

it("adds selected evidence to the existing AI draft without sending it", async () => {
  const send = vi.fn();
  vi.stubGlobal("__gladlogFixture", {
    chat: {
      getState: async () => ({
        status: "ready",
        backend: "claudeCli",
        model: "sonnet",
        messages: [],
        busy: false,
      }),
      send,
      cancel: async () => {},
    },
    analysis: { getCached: async () => ({ findings: [] }) },
  });
  render(<CoachChatCard source={source} matchId="round-state-m1" />);
  const input = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "已有的问题" } });
  open();
  fireEvent.change(await sheet().findByRole("combobox"), {
    target: { value: "1" },
  });
  fireEvent.change(sheet().getByRole("slider"), { target: { value: "12.5" } });
  fireEvent.click(sheet().getByRole("checkbox", { name: /赛后复核/ }));
  fireEvent.click(sheet().getByTestId("append-state"));
  expect(input.value).toMatch(/^已有的问题\n/);
  expect(input.value).toContain("治疗 · 12.50s · 赛后复核");
  expect(input.value).toContain("后续证据控制");
  expect(send).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows unavailable state and loads again on a fresh open", async () => {
  mock.inspect.mockRejectedValueOnce(new Error("no roster"));
  render(<RoundInspector source={source} second={65} />);
  open();
  expect(await sheet().findByText(/本回合缺少可用的状态数据/)).toBeTruthy();
  fireEvent.click(sheet().getByRole("button", { name: "关闭" }));
  open();
  const slider = (await sheet().findByRole("slider")) as HTMLInputElement;
  expect(slider.value).toBe("60");
  expect(mock.inspect).toHaveBeenCalledTimes(2);
});

it.each(["hpEstimate", "hpHistory"])(
  "shows %s only in the inspector and omits it from the draft",
  async (field) => {
    const append = vi.fn();
    const frame = mock.at(6, "live");
    frame.units[0].hp = null;
    frame.units[0][field] = { hp: 81.3, ageMs: 2250, line: 1 };
    mock.at.mockReturnValue(frame);
    render(<RoundInspector source={source} second={6} append={append} />);
    open();
    expect(await sheet().findByText(/81\.3%/)).toBeTruthy();
    fireEvent.click(sheet().getByTestId("append-state"));
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.lastCall?.[0]).not.toContain("81.3%");
  },
);

it("shows the charge count separately from the time until another press", async () => {
  const frameAt = mock.at.getMockImplementation()!;
  mock.at.mockImplementation((s, mode) => {
    const frame = frameAt(s, mode);
    return { ...frame, facts: (id: string) => ({
      ...frame.facts(id),
      cooldowns: [{
        id: "1249625", name: "Zenith", kind: "other",
        state: "on-cooldown-modeled", readyMs: start + 54621,
        chargeStock: { remaining: 1, capacity: 2, spacingUntilMs: start + 54621 },
      }],
    }) };
  });
  render(<RoundInspector source={source} second={39} />);
  open();
  expect(await sheet().findByText("预计剩余充能 1/2")).toBeTruthy();
  expect(sheet().getByText("连按间隔预计还剩 15.7 秒")).toBeTruthy();
  fireEvent.change(sheet().getByRole("slider"), { target: { value: "54" } });
  expect(sheet().getByText("连按间隔预计还剩 0.7 秒")).toBeTruthy();
});
