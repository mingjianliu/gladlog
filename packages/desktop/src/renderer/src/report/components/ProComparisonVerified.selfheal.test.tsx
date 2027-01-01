// @vitest-environment jsdom
//
// Finding 1 (whole-branch review): the useMemo for `rich` depends only on
// [source, lang], so if the 12MB spellNames table has not finished loading at
// evaluation time (englishNameIndex() === null), that match's comparison
// commentary stays plain text forever — violating the ensure contract that
// "display paths heal themselves on the next render". The fix copies
// StructuredAnalysisPanel's three-line dataReady pattern. This test uses
// vi.mock to control the ordering of
// analysisDataReady/ensureAnalysisData/englishNameIndex (so it does not depend
// on the microtask timing of the real 12MB load and can reproduce the
// "not loaded → healed" two-phase state deterministically).
import { act, cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadRealMatchFixture } from "../../../../../test/fixtures/loadFixture";

const mockState = vi.hoisted(() => ({
  ready: false,
  resolveEnsure: null as (() => void) | null,
}));

vi.mock("@gladlog/analysis", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    analysisDataReady: () => mockState.ready,
    analysisDataEpoch: () => (mockState.ready ? 7 : 0),
    ensureAnalysisData: () =>
      new Promise<void>((resolve) => {
        mockState.resolveEnsure = () => {
          mockState.ready = true;
          resolve();
        };
      }),
    // The real implementation returns null until the table is loaded (see
    // spellNameLookup.ts); controlling it directly instead of waiting on the
    // real dynamic JSON import keeps the ordering deterministic.
    englishNameIndex: () =>
      mockState.ready ? new Map([["Tranquility", ["740"]]]) : null,
    heroBuildGroupOf: () => (mockState.ready ? "Oracle" : "*"),
  };
});

let ProComparisonVerified: typeof import("./ProComparisonVerified").ProComparisonVerified;

const result = {
  verifiedComparison: { dims: [], facts: {} },
  report: "You should use Tranquility earlier in the fight.",
  droppedReason: null,
  cellMeta: {
    spec: "Discipline Priest",
    bracket: "3v3",
    archetype: "hybrid",
    buildGroup: "offensive",
    sampleN: 40,
    fellBackTo: "archetype×buildGroup",
  },
};

beforeEach(async () => {
  cleanup();
  mockState.ready = false;
  mockState.resolveEnsure = null;
  // Each cold start needs a fresh page, including its shared table promise.
  vi.resetModules();
  ({ ProComparisonVerified } = await import("./ProComparisonVerified"));
  (window as any).__gladlogFixture = {
    compare: {
      getCached: vi.fn().mockResolvedValue(result),
      run: vi.fn(),
      cancel: vi.fn(),
      onDelta: () => () => {},
      onDone: () => () => {},
      onError: () => () => {},
    },
  };
});

describe("ProComparisonVerified rich memo 自愈(dataReady 门)", () => {
  it("表未载完时纯文本展示;载完后下次渲染自动补内联图标,不需重开组件", async () => {
    const { container } = render(
      <ProComparisonVerified
        source={{ units: {}, startInfo: {} } as any}
        matchId="m1"
      />,
    );
    await screen.findByText(/Tranquility/);
    // First evaluation: dataReady=false → englishNameIndex() null → plain-text
    // degradation
    expect(container.querySelector('[title="Tranquility"]')).toBeNull();

    // Table loaded: ensureAnalysisData resolves → dataReady flips true → the
    // memo recomputes
    await act(async () => {
      mockState.resolveEnsure?.();
      await Promise.resolve();
    });

    expect(container.querySelector('[title="Tranquility"]')).not.toBeNull();
  });
});

// 第 6 单复审 t6r1:天赋表没载完时英雄天赋组是「*」,比批量问的那一格粗。
describe("ProComparisonVerified 冷启动", () => {
  it("表没载完:不自动补,按钮也按不了;载完后用算准的天赋组补一次", async () => {
    const run = vi.fn().mockResolvedValue("saved");
    const bridge = window.__gladlogFixture as unknown as {
      compare: Record<string, unknown>;
      analysis?: unknown;
    };
    bridge.compare.run = run;
    bridge.compare.getCached = vi.fn().mockResolvedValue(null);
    bridge.analysis = { getState: async () => ({ cached: { findings: [] } }) };
    render(
      <ProComparisonVerified source={loadRealMatchFixture()} matchId="m1" />,
    );
    const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
    await settle();
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole("button")).toHaveProperty("disabled", true);
    mockState.resolveEnsure?.();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({ heroGroup: "Oracle" });
  });
});
