// @vitest-environment jsdom
import type { ActionReview } from "@gladlog/analysis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import { ActionReviewPanel } from "../src/renderer/src/report/components/ActionReviewPanel";
import { MatchReport } from "../src/renderer/src/report/components/MatchReport";
import { RoundInspector } from "../src/renderer/src/report/components/RoundInspector";
import {
  buildSyntheticShuffle,
  loadRealMatchFixture,
} from "./fixtures/loadFixture";

const getActionReview = vi.fn();
const restorers: (() => void)[] = [];
beforeEach(() => {
  getActionReview.mockReset();
  vi.stubGlobal("__gladlogFixture", {
    matches: { getActionReview },
    settings: { get: async () => ({ language: "en" }) },
  });
  const proto = HTMLDialogElement.prototype;
  for (const method of ["showModal", "close"]) {
    const original = Object.getOwnPropertyDescriptor(proto, method);
    Object.defineProperty(proto, method, {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = method === "showModal";
      },
    });
    restorers.push(() => {
      if (original) Object.defineProperty(proto, method, original);
      else Reflect.deleteProperty(proto, method);
    });
  }
});
afterEach(() => {
  cleanup();
  for (const restore of restorers.splice(0)) restore();
  vi.unstubAllGlobals();
});

function sample(startMs = 10000, actorId = "a"): ActionReview {
  const window: ActionReview["windows"][number] = {
    fromMs: startMs + 1000,
    toMs: startMs + 3500,
    anchorMs: startMs + 3500,
    hpPct: 0,
    cause: "death",
    targetId: actorId,
    options: [
      {
        actorId,
        targetId: actorId,
        kind: "heal",
        spellId: "17",
        status: "conditional",
        snapshotMs: startMs + 1051,
        firstObservedMs: null,
        firstEvidenceMs: startMs + 1111,
        constraints: [
          {
            key: "castTime",
            state: "supported",
            required: true,
            lines: [1, 17],
            latestFinishMs: startMs + 3400,
          },
          {
            key: "cooldown",
            state: "unknown",
            required: true,
            lines: [],
            code: "variable-prefix-estimate",
          },
        ],
      },
    ],
  };
  return {
    startMs,
    endMs: startMs + 4000,
    windows: [
      {
        ...window,
        options: [
          ...window.options,
          {
            actorId,
            targetId: actorId,
            kind: "move",
            spellId: null,
            status: "observed",
            firstObservedMs: startMs + 1201,
            snapshotMs: null,
            firstEvidenceMs: null,
            constraints: [],
          },
        ],
      },
      { ...window, cause: "crisis", hpPct: null, options: [] },
    ],
  };
}

const props = {
  storageId: "lobby",
  roundId: "round",
  startMs: 10000,
  players: [{ id: "a", name: "Alice" }],
};

it("reads on demand, keeps the estimate in an editable review and seeks to evidence", async () => {
  const source = loadRealMatchFixture();
  const actor = source.units[source.playerId]!;
  const seek = vi.fn(),
    append = vi.fn();
  getActionReview.mockResolvedValue(sample(source.startTime, source.playerId));
  render(
    <RoundInspector
      source={source}
      actionStorageId="lobby"
      workbench
      draftReady
      append={append}
      seek={seek}
    />,
  );
  fireEvent.click(screen.getByTestId("round-launch"));
  const sheet = within(screen.getByRole("dialog"));
  const tab = await sheet.findByTestId("state-actions", {}, { timeout: 10000 });
  expect(getActionReview).not.toHaveBeenCalled();
  fireEvent.click(tab);
  fireEvent.click(await sheet.findByRole("button", { name: "加入复盘草稿" }));
  expect(getActionReview).toHaveBeenCalledWith(
    "lobby",
    source.id,
    source.startTime,
  );
  expect(getActionReview).toHaveBeenCalledTimes(1);
  const draft = (sheet.getByLabelText("复盘草稿") as HTMLTextAreaElement).value;
  for (const part of [
    actor.name,
    "行动窗口 1.00 秒–3.50 秒",
    "真言术：盾",
    "有条件估算",
    "原始回合行 1, 17",
    "经验模型估算",
    "100 毫秒",
    "不能据此判定失误",
  ])
    expect(draft).toContain(part);
  expect(append).not.toHaveBeenCalled();
  fireEvent.click(sheet.getByRole("button", { name: "放入教练草稿" }));
  expect(append).toHaveBeenCalledWith(draft);
  fireEvent.click(screen.getByTestId("round-launch"));
  fireEvent.click(await sheet.findByTestId("state-actions"));
  fireEvent.click(await sheet.findByRole("button", { name: "回放 1.111 秒" }));
  expect(seek).toHaveBeenCalledWith(1.111);
}, 15000);

it("drops a pending request on archive switches and clears the old result on a source reload", async () => {
  let resolve!: (r: ActionReview) => void;
  getActionReview.mockReturnValueOnce(
    new Promise<ActionReview>((ok) => {
      resolve = ok;
    }),
  );
  const source = loadRealMatchFixture();
  const show = async () => {
    fireEvent.click(screen.getByTestId("round-launch"));
    const tab = await screen.findByTestId(
      "state-actions",
      {},
      { timeout: 10000 },
    );
    await act(async () => {
      fireEvent.click(tab);
    });
  };
  const { rerender } = render(
    <RoundInspector source={source} workbench actionStorageId="old" />,
  );
  await show();
  expect(screen.getByText("正在读取行动窗口…")).toBeTruthy();
  getActionReview
    .mockResolvedValueOnce({ ...sample(source.startTime), windows: [] })
    .mockResolvedValueOnce(null);
  rerender(<RoundInspector source={source} workbench actionStorageId="new" />);
  await show();
  await screen.findByText("这一回合没有检出的行动窗口。");
  await act(async () => resolve(sample(source.startTime)));
  expect(screen.getByText("这一回合没有检出的行动窗口。")).toBeTruthy();
  expect(screen.queryByLabelText("选择窗口")).toBeNull();
  rerender(
    <RoundInspector
      source={loadRealMatchFixture()}
      workbench
      actionStorageId="new"
    />,
  );
  expect(screen.queryByText("这一回合没有检出的行动窗口。")).toBeNull();
  await show();
  await screen.findByText("这一回合没有可读取的原始日志。");
}, 15000);

it("does not guess an absent lobby id", () => {
  render(<ActionReviewPanel {...props} storageId={null} />);
  expect(screen.getByRole("status").textContent).toMatch(/原始日志/);
  expect(getActionReview).not.toHaveBeenCalled();
});

it("retries errors, rejects another round and resets the selected option on window change", async () => {
  getActionReview
    .mockRejectedValueOnce(Error("private"))
    .mockResolvedValueOnce(sample(9999))
    .mockResolvedValueOnce(sample());
  render(<ActionReviewPanel {...props} />);
  for (let i = 0; i < 2; i++) {
    expect((await screen.findByRole("alert")).textContent).not.toContain(
      "private",
    );
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
  }
  const action = await screen.findByLabelText("选择行动");
  fireEvent.change(action, { target: { value: "1" } });
  expect(screen.getByText("首次观测 1.201 秒")).toBeTruthy();
  expect(screen.queryByText(/100 毫秒/)).toBeNull();
  expect(screen.getByText(/已观测/, { selector: "strong" })).toBeTruthy();
  const picker = screen.getByLabelText("选择窗口");
  fireEvent.change(picker, { target: { value: "1" } });
  expect(screen.getByText("这个窗口没有列出的行动。")).toBeTruthy();
  fireEvent.change(picker, { target: { value: "0" } });
  expect(screen.getByText(/100 毫秒/)).toBeTruthy();
  expect(screen.queryByText(/首次观测/)).toBeNull();
  expect(getActionReview).toHaveBeenCalledTimes(3);
});

it("localizes evidence and keeps negative margins signed", async () => {
  const review = sample();
  review.windows[0]!.options[0]!.constraints[0]!.latestFinishMs = 13501;
  review.windows[0]!.options[0]!.status = "unknown";
  const name = "LongPlayerName".repeat(5);
  getActionReview.mockResolvedValue(review);
  render(
    <LangProvider firstRunPicker={false}>
      <ActionReviewPanel {...props} players={[{ id: "a", name }]} />
    </LangProvider>,
  );
  await screen.findByLabelText("Choose a window");
  expect(
    screen.getByText(/Estimated finish margin to window end -1 ms/),
  ).toBeTruthy();
  const summary = screen.getByText(/Insufficient evidence/, {
    selector: "strong",
  }).textContent;
  expect(summary).toMatch(/^Insufficient evidence · .+ · /);
  expect(summary).toContain(name + " to " + name);
  expect(screen.getByText(/whether this action was feasible/)).toBeTruthy();
  expect(screen.getByText(/Empirical model estimate/)).toBeTruthy();
  expect(screen.queryByText(/variable-prefix-estimate/)).toBeNull();
});

it("uses the lobby archive on the report route and never substitutes a shuffle round id", async () => {
  vi.stubGlobal(
    "__gladlogFixture",
    new Proxy(
      {},
      {
        get: (_, surface) =>
          new Proxy(
            {},
            {
              get: (_, method) => {
                if (surface === "matches" && method === "getActionReview")
                  return getActionReview;
                if (surface === "chat" && method === "getState")
                  return async () => ({ status: "not-ready" });
                if (String(method).startsWith("on")) return () => () => {};
                return async () => null;
              },
            },
          ),
      },
    ),
  );
  getActionReview.mockResolvedValue(null);
  const source = buildSyntheticShuffle(loadRealMatchFixture()).rounds[0]!;
  const open = async () => {
    fireEvent.click(await screen.findByTestId("round-launch"));
    fireEvent.click(await screen.findByTestId("state-actions"));
    await screen.findByText("这一回合没有可读取的原始日志。");
  };
  const { rerender } = render(
    <MatchReport source={source} matchId={source.id} />,
  );
  await open();
  expect(getActionReview).not.toHaveBeenCalled();
  rerender(
    <MatchReport source={source} matchId={source.id} videoMatchId="lobby" />,
  );
  await open();
  expect(getActionReview).toHaveBeenCalledWith(
    "lobby",
    source.id,
    source.startTime,
  );
}, 15000);
