// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import { StructuredAnalysisPanel } from "../src/renderer/src/report/components/StructuredAnalysisPanel";
import { type AnalysisStep, withStep } from "../src/shared/analysisStage";

// AI 分析等待区(用户裁决 2026-12-30):只显示走到哪一步和已用时间,没核对过的
// 文字一个字都不出现。

afterEach(() => {
  cleanup();
  delete window.__gladlogFixture;
});

const w1: AnalysisStep = { stage: "writing", attempt: 1 };
const w2: AnalysisStep = { stage: "writing", attempt: 2 };
const fix: AnalysisStep = { stage: "fixing", attempt: 1 };
const rev: AnalysisStep = { stage: "reviewing", attempt: 1 };

function mount(lang: "zh" | "en", getState: () => Promise<unknown>) {
  let stage!: (d: unknown) => void;
  window.__gladlogFixture = {
    settings: { get: async () => ({ language: lang }), save: async () => ({}) },
    analysis: {
      getState: vi.fn(getState),
      getFlags: async () => ({}),
      aggregate: async () => [],
      onStage: (cb: (d: unknown) => void) => {
        stage = cb;
        return () => {};
      },
      onDone: () => () => {},
      onError: () => () => {},
    },
  } as never;
  render(
    <LangProvider>
      <StructuredAnalysisPanel
        source={{ units: {}, startInfo: {} } as never}
        matchId="m1"
      />
    </LangProvider>,
  );
  return { stage: (d: unknown) => act(() => stage(d)) };
}

const running = (steps: AnalysisStep[]) => ({
  cached: null,
  running: true,
  runningMeta: {
    since: Date.now() - 65_000,
    backend: "agy",
    model: "pro",
    steps,
  },
  slots: [],
  activeKey: null,
});

const area = () => screen.getByTestId("analysis-running-status");
const shown = () =>
  [...area().querySelectorAll("li")].map((li) => [
    li.className,
    li.textContent,
  ]);

const TEXT = {
  zh: {
    w1: "生成分析",
    w2: "生成分析(第 2 次)",
    fix: "核对并修正",
    rev: "AI 自查",
    rest: "分析在后台跑,可以先去看战报或回放,切回来不会中断。",
  },
  en: {
    w1: "Writing the analysis",
    w2: "Writing the analysis (2nd try)",
    fix: "Checking and fixing",
    rev: "AI self-review",
    rest: "This runs in the background — read the report or the replay meanwhile; coming back does not interrupt it.",
  },
} as const;

describe.each(["zh", "en"] as const)("等待区 %s", (lang) => {
  const T = TEXT[lang];

  it("每一步开始时才出现,走完的标 done;事件里多带的文字不会显示", async () => {
    const h = mount(lang, async () => running([w1]));
    await waitFor(() => expect(shown()).toEqual([["now", T.w1]]));
    const at = [
      { step: w2, list: [["now", T.w2]] },
      {
        step: fix,
        list: [
          ["done", T.w2],
          ["now", T.fix],
        ],
      },
      {
        step: rev,
        list: [
          ["done", T.w2],
          ["done", T.fix],
          ["now", T.rev],
        ],
      },
    ];
    for (const { step, list } of at) {
      h.stage({ matchId: "m1", ...step, text: "你死得太早" });
      expect(shown()).toEqual(list);
      expect(area().querySelectorAll('[aria-current="step"]')).toHaveLength(1);
      // everything in the area is the clock, the model, the steps, the hint
      const left = [...list.map((l) => l[1]!), T.rest].reduce(
        (s, part) => s.replace(part, ""),
        area().textContent!,
      );
      expect(left).toMatch(/^1:0\d/);
      expect(left).not.toMatch(/你死|%|undefined/);
      expect(document.querySelector(".rpt-finding")).toBeNull();
    }
  });

  it("别的对局的步骤不算;切走再回来按 getState 恢复全部步骤", async () => {
    const h = mount(lang, async () => running([w2, fix, rev]));
    await waitFor(() =>
      expect(shown()).toEqual([
        ["done", T.w2],
        ["done", T.fix],
        ["now", T.rev],
      ]),
    );
    cleanup();
    const g = mount(lang, async () => running([w1]));
    await waitFor(() => expect(shown()).toEqual([["now", T.w1]]));
    g.stage({ matchId: "other", ...rev });
    expect(shown()).toEqual([["now", T.w1]]);
    expect(h).toBeTruthy();
  });
});

it("查询在路上时收到的步骤,不被晚到的旧快照盖掉", async () => {
  let answer!: (v: unknown) => void;
  const h = mount("zh", () => new Promise((r) => (answer = r)));
  await waitFor(() => expect(answer).toBeTruthy());
  h.stage({ matchId: "m1", ...fix });
  await act(async () => answer(running([w1])));
  expect(shown()).toEqual([
    ["done", TEXT.zh.w1],
    ["now", TEXT.zh.fix],
  ]);
});

it("withStep:每步一项,第 2 次替换第 1 次;重复叠加不变", () => {
  const all = [w1, w2, fix, rev].reduce(withStep, [] as AnalysisStep[]);
  expect(all).toEqual([w2, fix, rev]);
  expect([w1, w2, fix].reduce(withStep, all)).toEqual(all);
});
