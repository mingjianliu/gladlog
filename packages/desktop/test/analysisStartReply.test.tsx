// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import { StructuredAnalysisPanel } from "../src/renderer/src/report/components/StructuredAnalysisPanel";

vi.mock(
  "../src/renderer/src/report/derive/analysisInput",
  async (original) => ({
    ...(await original<object>()),
    buildAnalysisInput: vi.fn(() => ({ matchId: "m", candidates: [] })),
  }),
);

// 「开始分析」的回复来晚了,或者干脆被拒绝(第 5 单第 4 轮复审 #2 / #3)。

type Deferred = {
  input: { evenIfUnstopped?: boolean };
  resolve(v: unknown): void;
  reject(e: Error): void;
};
let runs: Deferred[];
/** What getState says of each match; a function can throw. */
let states: Record<string, () => object>;
let listeners: Map<string, Set<(d: unknown) => void>>;
let asked: string[];

const cached = {
  findings: [],
  dropped: 0,
  hadNarration: false,
  fallbackReason: "no-candidates",
  contentLang: "zh",
};
const idle = (result: object | null = null) => ({
  cached: result,
  running: false,
  runningMeta: null,
  slots: [],
  activeKey: null,
});
const running = () => ({
  ...idle(),
  running: true,
  runningMeta: {
    since: Date.now(),
    backend: "anthropic",
    model: "claude-opus-5-5",
    steps: [{ stage: "writing", attempt: 1 }],
  },
});

beforeEach(() => {
  runs = [];
  asked = [];
  states = {};
  listeners = new Map();
  const on = (ch: string) => (cb: (d: unknown) => void) => {
    const set = listeners.get(ch) ?? new Set();
    listeners.set(ch, set.add(cb));
    return () => set.delete(cb);
  };
  window.__gladlogFixture = {
    settings: { get: async () => ({ language: "zh" }), save: async () => ({}) },
    analysis: {
      run: (input: object) =>
        new Promise((resolve, reject) => runs.push({ input, resolve, reject })),
      getState: async (id: string) => {
        asked.push(id);
        return (states[id] ?? idle)();
      },
      getCached: async () => null,
      getFlags: async () => ({}),
      aggregate: async () => [],
      deepen: async () => {},
      onStage: on("stage"),
      onDone: on("done"),
      onError: on("error"),
      onCancelled: on("cancelled"),
    },
  } as never;
});
afterEach(() => {
  cleanup();
  delete window.__gladlogFixture;
});

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 10)));
const send = (ch: string, p: object) =>
  act(async () => listeners.get(ch)?.forEach((cb) => cb(p)));
const primary = () =>
  document.querySelector<HTMLButtonElement>(".rpt-ai-primary")!;
const text = () => document.body.textContent;
let shown: ReturnType<typeof render>;
const panel = (matchId: string) => (
  <LangProvider>
    <StructuredAnalysisPanel
      source={{ units: {}, startInfo: {} } as never}
      matchId={matchId}
    />
  </LangProvider>
);
const open = async (id: string) => {
  shown = render(panel(id));
  await settle();
};
const switchTo = async (id: string) => {
  shown.rerender(panel(id));
  await settle();
};
const click = async () => {
  act(() => primary().click());
  await settle();
};
const FAILED = /这次没有完成,原因不明/;

describe("迟到的开始回复", () => {
  it("A 场点了开始、切到 B 场后才被拒:B 场不受影响", async () => {
    await open("A");
    await click();
    states.A = running;
    await switchTo("B");
    expect(primary().disabled).toBe(false);
    const before = asked.length;
    await act(async () => runs[0]!.resolve(false));
    await settle();
    expect(primary().disabled).toBe(false);
    expect(primary().textContent).toBe("AI 分析");
    expect(asked).toHaveLength(before);
    // B's own events still count
    states.B = running;
    await send("stage", { matchId: "B", stage: "writing", attempt: 1 });
    await settle();
    expect(primary().disabled).toBe(true);
    states.B = () => idle();
    await send("cancelled", { matchId: "B" });
    await settle();
    expect(primary().disabled).toBe(false);
  });

  it("切走又切回来:旧的回复也不算数", async () => {
    await open("A");
    await click();
    await switchTo("B");
    await switchTo("A");
    const before = asked.length;
    await act(async () => runs[0]!.resolve(false));
    await settle();
    expect(asked).toHaveLength(before);
    expect(primary().disabled).toBe(false);
  });

  it("A 场的开始出错、已切到 B 场:B 场不显示错误", async () => {
    await open("A");
    await click();
    await switchTo("B");
    const was = text();
    await act(async () => runs[0]!.reject(new Error("settings")));
    await settle();
    expect(text()).toBe(was);
    expect(primary().disabled).toBe(false);
  });
});

describe("开始直接出错(这一轮没有别的事件)", () => {
  it("转圈停下,显示固定的错误文字,可以再点", async () => {
    states.A = () => idle(cached);
    await open("A");
    await click();
    expect(primary().disabled).toBe(true);
    await act(async () => runs[0]!.reject(new Error("secret settings path")));
    await settle();
    expect(primary().disabled).toBe(false);
    expect(
      document.querySelector("[data-testid=analysis-running-status]"),
    ).toBe(null);
    expect(text()).toMatch(FAILED);
    expect(text()).not.toContain("secret");
    await click();
    expect(runs).toHaveLength(2);
    expect(text()).not.toMatch(FAILED);
  });
});

describe("取消之后查不到状态", () => {
  it.each([
    ["有旧结果", cached, "重新分析"],
    ["没有结果", null, "AI 分析"],
  ])("%s:照样退出运行中", async (_n, result, label) => {
    states.A = () => idle(result);
    await open("A");
    await click();
    states.A = () => {
      throw new Error("x");
    };
    await send("cancelled", { matchId: "A" });
    await settle();
    expect(primary().disabled).toBe(false);
    expect(primary().textContent).toBe(label);
  });

  it("开始被拒后查不到状态:仍显示在跑(确实有一轮在跑)", async () => {
    await open("A");
    await click();
    states.A = () => {
      throw new Error("x");
    };
    await act(async () => runs[0]!.resolve(false));
    await settle();
    expect(primary().disabled).toBe(true);
  });
});

describe("没能确认上一次分析已经停止", () => {
  const LEFT = /没能确认上一次分析已经停止。它可能还在运行,并继续消耗额度。/;
  const left =
    (result: object | null = null) =>
    () => ({
      ...idle(result),
      unstopped: true,
    });

  it("说明写出来,按钮改字;点了才带上明确的参数,说明随即消失", async () => {
    states.A = () => idle(cached);
    await open("A");
    await click();
    expect(runs[0]!.input.evenIfUnstopped).toBeUndefined();
    states.A = left(cached);
    await send("cancelled", { matchId: "A", unstopped: true });
    await settle();
    expect(text()).toMatch(LEFT);
    expect(primary().textContent).toBe("仍要重新分析");
    expect(primary().disabled).toBe(false);
    await click();
    expect(runs[1]!.input.evenIfUnstopped).toBe(true);
    expect(text()).not.toMatch(LEFT);
    expect(primary().disabled).toBe(true);
  });

  it("后来确认停了:说明和按钮一起恢复", async () => {
    states.A = left();
    await open("A");
    expect(text()).toMatch(LEFT); // also when the match is opened later
    states.A = () => idle();
    await send("cancelled", { matchId: "A" });
    await settle();
    expect(text()).not.toMatch(LEFT);
    expect(primary().textContent).toBe("AI 分析");
    await click();
    expect(runs[0]!.input.evenIfUnstopped).toBeUndefined();
  });

  it("超时:先收到没能确认、紧接着收到错误,两句都在", async () => {
    await open("A");
    await click();
    states.A = left();
    await act(async () => {
      listeners
        .get("cancelled")!
        .forEach((cb) => cb({ matchId: "A", unstopped: true }));
      listeners
        .get("error")!
        .forEach((cb) => cb({ matchId: "A", code: "timeout", message: "x" }));
    });
    await settle();
    expect(text()).toMatch(LEFT);
    expect(document.querySelectorAll(".rpt-ai-error")).toHaveLength(2);
    expect(primary().disabled).toBe(false);
  });

  it("结果出来了但有一步停不下来:结果和说明都在", async () => {
    await open("A");
    await click();
    states.A = left(cached);
    await send("cancelled", { matchId: "A", unstopped: true });
    await send("done", { matchId: "A", result: cached });
    await settle();
    expect(text()).toMatch(LEFT);
    expect(primary().textContent).toBe("仍要重新分析");
  });

  it("页面不知道时照普通开始去点,被拒:这时把说明显示出来", async () => {
    await open("A");
    await click();
    states.A = left();
    await act(async () => runs[0]!.resolve(false));
    await settle();
    expect(text()).toMatch(LEFT);
    expect(primary().textContent).toBe("仍要重新分析");
  });

  it("仍要重新分析、这一轮又出错:旧的说明不再出现", async () => {
    states.A = left();
    await open("A");
    await click();
    states.A = () => idle();
    await send("error", { matchId: "A", code: "network", message: "断网了" });
    expect(text()).toContain("断网了");
    expect(text()).not.toMatch(LEFT);
    expect(primary().textContent).toBe("AI 分析");
  });

  it("换到别的场、它的状态还没读回来:也不显示", async () => {
    states.A = left();
    await open("A");
    states.B = () => new Promise(() => {});
    await switchTo("B");
    expect(text()).not.toMatch(LEFT);
  });

  it("只属于那一场:换到别的场没有,别的场的事件也不带过来", async () => {
    states.A = left();
    await open("A");
    await switchTo("B");
    expect(text()).not.toMatch(LEFT);
    await send("cancelled", { matchId: "A", unstopped: true });
    await settle();
    expect(text()).not.toMatch(LEFT);
  });
});

it("清理期间切走再切回,这一轮启动失败:收到这一场的错误就停止转圈", async () => {
  await open("A");
  await click();
  states.A = running;
  await switchTo("B");
  await switchTo("A");
  expect(primary().disabled).toBe(true);
  states.A = () => idle();
  await send("error", { matchId: "A", code: "unknown", message: "出错了" });
  await act(async () => runs[0]!.resolve(true));
  await settle();
  expect(primary().disabled).toBe(false);
  expect(text()).toContain("出错了");
});
