// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAnalysisService } from "../src/main/analysis";
import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import { StructuredAnalysisPanel } from "../src/renderer/src/report/components/StructuredAnalysisPanel";
import { buildAnalysisInput } from "../src/renderer/src/report/derive/analysisInput";

vi.mock(
  "../src/renderer/src/report/derive/analysisInput",
  async (original) => ({
    ...(await original<object>()),
    buildAnalysisInput: vi.fn(() => null),
  }),
);

// 不是这个面板发起的分析(批量)在它开着时开始、取消(复审 B1 / B2)。
// 用真的主进程服务和真的面板,只有模型回答是假的。

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete window.__gladlogFixture;
});

const finding = (title: string) => ({
  eventIds: ["death:a:30"],
  severity: "med",
  category: "survival",
  title,
  explanation: "You died at {{t}}s.",
});
const input = (matchId = "m1") => ({
  matchId,
  candidates: [
    {
      id: "death:a:30",
      type: "death",
      t: 30,
      unitNames: ["Me-R"],
      facts: { t: "30", unit: "Me-R" },
    },
  ],
  richContext: "ctx",
  spec: "Discipline Priest",
});

function setup() {
  const listeners = new Map<string, Set<(d: unknown) => void>>();
  const on = (ch: string) => (cb: (d: unknown) => void) => {
    const set = listeners.get(ch) ?? new Set();
    listeners.set(ch, set.add(cb));
    return () => set.delete(cb);
  };
  /** One entry per model call, in order: answer it with the reply. */
  const calls: Array<(reply: string) => void> = [];
  const s = createAnalysisService({
    getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
    matchesDir: mkdtempSync(join(tmpdir(), "gl-outside-")),
    clientFactory: () => ({
      async *stream() {
        yield { delta: await new Promise<string>((r) => calls.push(r)) };
      },
    }),
    emit: (ch, p) =>
      act(() => {
        for (const cb of listeners.get(ch) ?? []) cb(structuredClone(p));
      }),
  });
  let shown: ReturnType<typeof render> | undefined;
  /** When set, getState answers only once released, in order. */
  const held: Array<() => void> = [];
  let hold = false;
  let holdSlots = false;
  window.__gladlogFixture = {
    settings: { get: async () => ({ language: "zh" }), save: async () => ({}) },
    analysis: {
      getState: async (id: string) => {
        const state = structuredClone(await s.getState(id));
        if (hold) await new Promise<void>((r) => held.push(r));
        return state;
      },
      getCached: async (id: string, key?: string) => {
        const slot = structuredClone(await s.getCached(id, key));
        if (holdSlots) await new Promise<void>((r) => held.push(r));
        return slot;
      },
      getFlags: async () => ({}),
      aggregate: async () => [],
      deepen: async () => {},
      onStage: on("gladlog:analysis:stage"),
      onDone: on("gladlog:analysis:done"),
      onError: on("gladlog:analysis:error"),
      onCancelled: on("gladlog:analysis:cancelled"),
    },
  } as never;
  return {
    s,
    send: (ch: string, p: unknown) => {
      for (const cb of listeners.get(ch) ?? []) cb(p);
    },
    answer: async (i: number, reply: unknown) => {
      await waitFor(() => expect(calls[i]).toBeTruthy());
      await act(async () => {
        calls[i]!(typeof reply === "string" ? reply : JSON.stringify(reply));
        await new Promise((r) => setTimeout(r, 5));
      });
    },
    holdQueries: (v: boolean) => (hold = v),
    holdSlots: (v: boolean) => (holdSlots = v),
    held,
    settle: () => act(() => new Promise<void>((r) => setTimeout(r, 10))),
    /** Shows a match, in place of the one shown. */
    open: async (matchId = "m1") => {
      const panel = (
        <LangProvider>
          <StructuredAnalysisPanel
            source={{ units: {}, startInfo: {} } as never}
            matchId={matchId}
          />
        </LangProvider>
      );
      if (shown) shown.rerender(panel);
      else shown = render(panel);
      await act(() => new Promise<void>((r) => setTimeout(r, 10)));
    },
  };
}

const area = () => screen.queryByTestId("analysis-running-status");
const statusLine = () => screen.getByTestId("ai-status").textContent;
const button = () => document.querySelector(".rpt-ai-primary")!.textContent;
const steps = () =>
  [...(area()?.querySelectorAll("li") ?? [])].map((li) => li.textContent);

describe("别处取消了在跑的分析(B1)", () => {
  it.each([
    ["批量逐场取消", "m1"],
    ["全部取消", undefined],
  ])("%s:面板退出运行中,可以重新点", async (_n, id) => {
    const h = setup();
    void h.s.run(input());
    await h.open();
    expect(button()).toBe("分析中…");
    expect(area()).toBeTruthy();
    await act(() => h.s.cancel(id));
    await h.settle();
    expect(area()).toBeNull();
    expect(button()).toBe("AI 分析");
  });

  it("已有结果的重跑被取消:回到原来的结果;别的场被取消不影响这场", async () => {
    const h = setup();
    const first = h.s.run(input());
    await h.answer(0, [finding("旧结论")]);
    await first;
    void h.s.run(input());
    void h.s.run(input("m2"));
    await h.open();
    expect(button()).toBe("分析中…");
    await act(() => h.s.cancel("m2"));
    await h.settle();
    expect(area()).toBeTruthy();
    await act(() => h.s.cancel("m1"));
    await h.settle();
    expect(area()).toBeNull();
    expect(button()).toBe("重新分析");
    expect(document.body.textContent).toContain("旧结论");
  });

  it("重跑期间旧结果留着,状态行说正在重新分析;取消后改回已缓存", async () => {
    const h = setup();
    const first = h.s.run(input());
    await h.answer(0, [finding("旧结论")]);
    await first;
    await h.open();
    expect(statusLine()).toBe("已缓存 · 1 条 findings · 最高严重度 中");
    const again = h.s.run(input());
    await h.settle();
    expect(document.body.textContent).toContain("旧结论");
    expect(statusLine()).toBe("正在重新分析 · 下面是之前的结果");
    await act(() => h.s.cancel("m1"));
    await again;
    await h.settle();
    expect(statusLine()).toContain("已缓存 · 1 条");
  });

  it("重跑做完:新结果换上来,标识消失", async () => {
    const h = setup();
    const first = h.s.run(input());
    await h.answer(0, [finding("旧结论")]);
    await first;
    await h.open();
    const again = h.s.run(input());
    await h.settle();
    expect(statusLine()).toContain("正在重新分析");
    await h.answer(1, [finding("新结论")]);
    await again;
    await h.settle();
    expect(document.body.textContent).toContain("新结论");
    expect(document.body.textContent).not.toContain("旧结论");
    expect(statusLine()).toContain("已缓存 · 1 条");
  });

  it("取消后马上又开始一轮:晚到的查询不会把新一轮盖成没在跑", async () => {
    const h = setup();
    void h.s.run(input());
    await h.open();
    h.holdQueries(true);
    await act(() => h.s.cancel("m1"));
    await waitFor(() => expect(h.held.length).toBeGreaterThan(0));
    const late = h.held.splice(0);
    h.holdQueries(false);
    void h.s.run(input());
    await h.settle();
    await act(async () => late.forEach((r) => r()));
    await h.settle();
    expect(area()).toBeTruthy();
    expect(steps()).toEqual(["生成分析"]);
    expect(button()).toBe("分析中…");
  });

  it("没在跑的场被取消:不发事件", async () => {
    const h = setup();
    const heard = vi.fn();
    window.__gladlogFixture!.analysis.onCancelled(heard);
    await h.s.cancel("m1");
    await h.s.cancel();
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("别处开始了这一场的分析(B2)", () => {
  it("面板开着时批量轮到这一场:显示计时、模型、步骤,按钮不能再点;跑完换成结果", async () => {
    const h = setup();
    await h.open();
    expect(button()).toBe("AI 分析");
    const run = h.s.run(input());
    await h.settle();
    expect(button()).toBe("分析中…");
    expect(
      (document.querySelector(".rpt-ai-primary") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(steps()).toEqual(["生成分析"]);
    expect(area()!.textContent).toMatch(/^0:0\d/); // the clock
    expect(area()!.textContent).toContain("Opus"); // the model main is using
    await h.answer(0, [finding("新结论")]);
    await run;
    await h.settle();
    expect(area()).toBeNull();
    expect(button()).toBe("重新分析");
    expect(document.body.textContent).toContain("新结论");
  });

  it("新一轮从头显示步骤,不接着上一轮的", async () => {
    const h = setup();
    void h.s.run(input());
    await h.open();
    await h.answer(0, "not json"); // on to the 2nd try
    expect(steps()).toEqual(["生成分析(第 2 次)"]);
    await act(() => h.s.cancel("m1"));
    void h.s.run(input());
    await h.settle();
    expect(steps()).toEqual(["生成分析"]);
    expect(area()).toBeTruthy();
  });

  it("已经跑完才回来的查询:不把结果盖回运行中", async () => {
    const h = setup();
    await h.open();
    h.holdQueries(true);
    const run = h.s.run(input());
    await waitFor(() => expect(h.held.length).toBeGreaterThan(0));
    h.holdQueries(false);
    await h.answer(0, [finding("新结论")]);
    await run;
    await act(async () => h.held.forEach((r) => r()));
    await h.settle();
    expect(area()).toBeNull();
    expect(button()).toBe("重新分析");
    expect(document.body.textContent).toContain("新结论");
  });

  it("面板刚打开、首次查询还没回来时开始:旧快照不把它改回跑完,旧结果照常显示", async () => {
    const h = setup();
    const first = h.s.run(input());
    await h.answer(0, [finding("旧结论")]);
    await first;
    h.holdQueries(true);
    await h.open(); // its query took the state before the new run
    const [mountQuery] = h.held.splice(0);
    h.holdQueries(false);
    void h.s.run(input());
    await h.settle();
    await act(async () => mountQuery!());
    await h.settle();
    expect(button()).toBe("分析中…");
    expect(area()).toBeTruthy();
    expect(document.body.textContent).toContain("旧结论");
  });

  it("查询在路上时步骤往前走:回来后是新步骤,也有模型名", async () => {
    const h = setup();
    await h.open();
    h.holdQueries(true);
    void h.s.run(input());
    await waitFor(() => expect(h.held.length).toBeGreaterThan(0));
    await h.answer(0, "not json"); // on to the 2nd try
    await act(async () => h.held.forEach((r) => r()));
    await h.settle();
    expect(steps()).toEqual(["生成分析(第 2 次)"]);
    expect(area()!.textContent).toContain("Opus");
  });

  it("上次失败的提示在新一轮开始时消失", async () => {
    const h = setup();
    await h.open();
    act(() =>
      h.send("gladlog:analysis:error", {
        matchId: "m1",
        message: "上次失败。",
        resetAt: new Date(2027, 0, 5, 9, 0).getTime(),
      }),
    );
    expect(document.body.textContent).toContain(
      "上次失败。额度预计 1月5日 9:00 恢复。",
    );
    void h.s.run(input());
    await h.settle();
    expect(document.body.textContent).not.toContain("上次失败");
    expect(area()).toBeTruthy();
  });
});

// 第 5 单第 3 轮复审 #1
describe("面板还不知道有没有在跑", () => {
  beforeEach(() => {
    // the button needs an input the bare source cannot give
    vi.mocked(buildAnalysisInput).mockReturnValue(input() as never);
  });
  afterEach(() => {
    vi.mocked(buildAnalysisInput).mockReturnValue(null);
  });
  const primary = () =>
    document.querySelector<HTMLButtonElement>(".rpt-ai-primary")!;

  it("首次查询回来之前按钮不能点;回来后显示在跑", async () => {
    const h = setup();
    void h.s.run(input());
    h.holdQueries(true);
    await h.open();
    expect(primary().disabled).toBe(true);
    await act(async () => h.held.forEach((r) => r()));
    await h.settle();
    expect(button()).toBe("分析中…");
  });

  it("换到另一场也一样:那一场的状态没问到之前不能点", async () => {
    const h = setup();
    await h.open();
    expect(primary().disabled).toBe(false);
    h.holdQueries(true);
    await h.open("m2");
    expect(primary().disabled).toBe(true);
    await act(async () => h.held.forEach((r) => r()));
    await h.settle();
    expect(primary().disabled).toBe(false);
  });

  it("查询失败也会放开按钮", async () => {
    const h = setup();
    window.__gladlogFixture!.analysis.getState = async () => {
      throw new Error("x");
    };
    await h.open();
    expect(primary().disabled).toBe(false);
  });

  it("点下去被主进程拒绝:改成跟着在跑的那一轮", async () => {
    const h = setup();
    const a = window.__gladlogFixture!.analysis;
    let runs = 0;
    a.run = async () => {
      runs++;
      return false;
    };
    await h.open();
    // it started without this panel hearing of it
    a.getState = async () => ({
      cached: null,
      running: true,
      runningMeta: {
        since: Date.now(),
        backend: "anthropic",
        model: "claude-opus-5-5",
        steps: [{ stage: "writing", attempt: 2 }],
      },
      slots: [],
      lang: "zh",
      activeKey: null,
    });
    act(() => primary().click());
    await h.settle();
    expect(runs).toBe(1);
    expect(steps()).toEqual(["生成分析(第 2 次)"]);
  });
});

describe("分析在跑时切到另一个模型的结果(第 5 单复审 #5)", () => {
  const withModel = (model: string) => ({
    ...input(),
    backendOverride: { backend: "anthropic", model },
  });
  /** Two saved slots on screen; the second is the active one. */
  async function twoSlots() {
    const h = setup();
    for (const [i, model] of ["claude-opus-4-8", "claude-sonnet-5"].entries()) {
      const run = h.s.run(withModel(model) as never);
      await h.answer(i, [finding(`结论 ${model}`)]);
      await run;
    }
    await h.open();
    const tab = (i: number) =>
      screen.getByTestId("analysis-slot-tabs").querySelectorAll("button")[i]!;
    return { h, tab, shown: () => document.body.textContent };
  }
  const primary = () =>
    document.querySelector<HTMLButtonElement>(".rpt-ai-primary")!;

  it("内容换过去,按钮仍锁着、步骤还在;做完后照常解锁", async () => {
    const { h, tab, shown } = await twoSlots();
    const run = h.s.run(input());
    await h.settle();
    act(() => tab(0).click());
    await h.settle();
    expect(shown()).toContain("结论 claude-opus-4-8");
    expect(button()).toBe("分析中…");
    expect(primary().disabled).toBe(true);
    expect(area()).toBeTruthy();
    await h.answer(2, [finding("新结论")]);
    await run;
    await h.settle();
    expect(shown()).toContain("新结论");
    expect(button()).toBe("重新分析");
  });

  it("点了槽之后才开始的分析:迟到的槽内容不解锁", async () => {
    const { h, tab, shown } = await twoSlots();
    h.holdSlots(true);
    act(() => tab(0).click());
    void h.s.run(input());
    await h.settle();
    await act(async () => h.held.forEach((r) => r()));
    await h.settle();
    expect(shown()).toContain("结论 claude-opus-4-8");
    expect(button()).toBe("分析中…");
  });

  it("切到别的槽后这一轮被取消:回到可以重新分析", async () => {
    const { h, tab, shown } = await twoSlots();
    void h.s.run(input());
    await h.settle();
    act(() => tab(0).click());
    await h.settle();
    await act(() => h.s.cancel("m1"));
    await h.settle();
    expect(shown()).toContain("结论 claude-opus-4-8");
    expect(button()).toBe("重新分析");
    expect(area()).toBeNull();
  });
});
