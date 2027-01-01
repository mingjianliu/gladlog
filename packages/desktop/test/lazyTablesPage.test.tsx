// @vitest-environment jsdom
/**
 * A report drawn before the analysis tables are in shows what a report drawn
 * after them shows, once they land — without the match being opened again —
 * and nothing built from some of the tables is sent to a model.
 *
 * The analysis caches drop what was read too early
 * (lazyTablesStale.test.ts), but a component keeps its own reading in a
 * `useMemo`. The real imports are held back under the real components.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const TALENTS = "../../analysis/src/data/talentIdMap.json";
const NAMES = "../../analysis/src/data/spellNames.json";
const HOOK = "../src/renderer/src/report/components/useAnalysisData";

function installBridge() {
  const surface = (ns: string) =>
    new Proxy(
      {},
      {
        get: (_t, prop: string) =>
          prop.startsWith("on")
            ? () => () => {}
            : async (arg: unknown) => {
                if (ns === "compare" && prop === "run") compareRuns.push(arg);
                if (ns === "analysis" && prop === "run")
                  analysisRuns.push(arg as (typeof analysisRuns)[number]);
                // the match has an analysis: the comparison runs by itself
                if (ns === "analysis" && prop === "getState" && analysed)
                  return { cached: {} };
                if (ns === "analysis" && prop === "getCached") return stored;
                if (ns === "settings" && prop === "get")
                  return { language: "zh", anthropicApiKey: "x" };
                return null;
              },
      },
    );
  (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture =
    new Proxy({}, { get: (_t, ns: string) => surface(ns) });
}

const compareRuns: unknown[] = [];
const analysisRuns: Array<{ richContext: string; candidates: unknown[] }> = [];
/** what `analysis.getState` / `getCached` answer: is there an analysis */
let analysed = true;
/** the stored analysis `getCached` hands back */
let stored: unknown = null;
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5));
  });

/** A module graph of its own; the `held` table arrives on `release()`.
 * `withoutHook`: the page as it was before it had one. */
async function session(o: {
  held?: typeof TALENTS | typeof NAMES;
  withoutHook?: boolean;
}) {
  vi.resetModules();
  let arrive!: () => void;
  const gate = new Promise<void>((r) => (arrive = r));
  const hold = async (load: () => Promise<unknown>) => {
    await gate;
    return (await load()) as Record<string, unknown>;
  };
  vi.doUnmock(TALENTS);
  vi.doUnmock(NAMES);
  vi.doUnmock(HOOK);
  if (o.held === TALENTS) vi.doMock(TALENTS, hold);
  if (o.held === NAMES) vi.doMock(NAMES, hold);
  if (o.withoutHook) vi.doMock(HOOK, () => ({
      useAnalysisData: () => true,
      useAnalysisDataState: () => "ready",
      useAnalysisDataEpoch: () => 7,
    }));
  const { ensureAnalysisData } = await import("@gladlog/analysis");
  const { analysisDataEpoch } =
    await import("@gladlog/analysis/src/data/ensure");
  await vi.waitFor(() =>
    expect(analysisDataEpoch()).toBe(
      o.held === TALENTS ? 1 : o.held === NAMES ? 6 : 7,
    ),
  );
  return async () => {
    arrive();
    await act(() => ensureAnalysisData());
    await settle();
  };
}

const source = () => loadRealMatchFixture() as unknown as ReportSource;

async function openReport(
  o: Parameters<typeof session>[0] & { view?: "report" | "replay" },
) {
  const release = await session(o);
  const { MatchReport } =
    await import("../src/renderer/src/report/components/MatchReport");
  let commits = 0;
  const { container } = render(
    <Profiler id="report" onRender={() => void commits++}>
      <MatchReport source={source()} initialView={o.view} />
    </Profiler>,
  );
  await settle();
  return {
    release,
    html: () => container.innerHTML,
    commits: () => commits,
    killWindows: () =>
      [...container.querySelectorAll(".rpt-window-t")].map(
        (e) => e.textContent,
      ),
  };
}

beforeAll(installBridge);
afterEach(cleanup);

describe("页面先画、天赋表后到:不重开也更新", () => {
  it.each(["report", "replay"] as const)(
    "%s 视图:到齐后与一开始就有表的页面相同,只多渲染一次",
    async (view) => {
      const fresh = await openReport({ view });
      const want = fresh.html();
      cleanup();

      const page = await openReport({ held: TALENTS, view });
      // the premise: without the talents the page reads differently
      expect(page.html()).not.toBe(want);
      const before = page.commits();
      await page.release();
      expect(page.html()).toBe(want);
      expect(page.commits()).toBe(before + 1);
    },
    60_000,
  );

  it("凭空多出的三个击杀窗口在到齐后消失", async () => {
    expect((await openReport({})).killWindows()).toEqual([]);
    cleanup();
    const page = await openReport({ held: TALENTS });
    expect(page.killWindows()).toHaveLength(3);
    await page.release();
    expect(page.killWindows()).toEqual([]);
  }, 60_000);

  it("视频页:缓存的 AI 结论在到齐后出现,与新挂载相同", async () => {
    // Player1 dies at 80 s and a stored finding points at the external that
    // was not given: a candidate that exists only once the talents are in
    const src = () => {
      const m = loadRealMatchFixture() as unknown as {
        startTime: number;
        units: Record<string, { deaths: unknown[] }>;
      };
      m.units["Player-1-00000001"]!.deaths.push({
        timestamp: m.startTime + 80_000,
      });
      return m as unknown as ReportSource & { startTime: number };
    };
    stored = {
      findings: [
        {
          eventIds: ["external-unused:Player-1-00000003:Player-1-00000001:80"],
          title: "没给外减",
          explanation: "x",
        },
      ],
    };
    const openVideo = async (held?: typeof TALENTS) => {
      const release = await session({ held });
      const { VideoTab } =
        await import("../src/renderer/src/report/components/VideoTab");
      const m = src();
      const { container } = render(
        <VideoTab
          url="vod://x"
          startedAt={m.startTime}
          source={m}
          matchId="m1"
        />,
      );
      await settle();
      const findings = () =>
        (container.innerHTML.match(/没给外减/g) ?? []).length;
      return { release, findings };
    };
    try {
      const want = (await openVideo()).findings();
      expect(want).toBeGreaterThan(0);
      cleanup();
      const tab = await openVideo(TALENTS);
      expect(tab.findings()).toBe(0);
      await tab.release();
      expect(tab.findings()).toBe(want);
    } finally {
      stored = null;
    }
  }, 60_000);

  it("复制 Markdown:没到齐先等,复制的是到齐后的内容", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (s: string) => void copied.push(s) },
    });
    const copy = async (held?: typeof TALENTS) => {
      copied.length = 0;
      const page = await openReport({ held });
      fireEvent.click(screen.getByTestId("rpt-overflow-btn"));
      fireEvent.click(screen.getByRole("menuitem", { name: "复制 Markdown" }));
      await settle();
      const early = copied.length;
      await page.release();
      cleanup();
      return { early, text: [...copied] };
    };
    const want = await copy();
    expect(want.text).toHaveLength(1);
    expect(await copy(TALENTS)).toEqual({ early: 0, text: want.text });
  }, 60_000);

  it("表先到:渲染次数与没有这个 hook 时相同", async () => {
    const page = await openReport({});
    const commits = page.commits();
    await page.release();
    expect(page.commits()).toBe(commits);
    cleanup();
    const plain = await openReport({ withoutHook: true });
    expect(commits).toBe(plain.commits());
  }, 60_000);
});

describe("只有部分数据表时,什么都不发给模型", () => {
  const mount = async (o: {
    held?: typeof TALENTS | typeof NAMES;
    runSignal?: boolean;
  }) => {
    compareRuns.length = 0;
    const release = await session(o);
    const { ProComparisonVerified } =
      await import("../src/renderer/src/report/components/ProComparisonVerified");
    const src = source();
    const panel = (signal: number) => (
      <ProComparisonVerified source={src} matchId="m1" runSignal={signal} />
    );
    const { rerender } = render(panel(0));
    await settle();
    if (o.runSignal) rerender(panel(1));
    await settle();
    const early = compareRuns.length;
    await release();
    cleanup();
    return { early, runs: [...compareRuns] as Array<{ heroGroup: string }> };
  };

  it.each([
    ["自动补跑", true],
    ["分析按钮带起(runSignal)", false],
  ])("同水平对比,%s:到齐才发,英雄天赋分组正确", async (_n, auto) => {
    analysed = auto;
    try {
      const runSignal = !auto;
      const want = await mount({ runSignal });
      expect(want.runs.map((r) => r.heroGroup)).toEqual(["Oracle"]);
      for (const held of [TALENTS, NAMES] as const) {
        const got = await mount({ held, runSignal });
        expect(got.early).toBe(0);
        expect(got.runs).toEqual(want.runs);
      }
    } finally {
      analysed = true;
    }
  }, 120_000);

  /** the recorder pressed a spell only the name table knows, and died */
  const rollDice = () => {
    const m = loadRealMatchFixture() as unknown as {
      startTime: number;
      playerId: string;
      units: Record<
        string,
        { casts: Array<Record<string, unknown>>; deaths: unknown[] }
      >;
    };
    const me = m.units[m.playerId]!;
    me.casts.unshift({
      ...me.casts[0],
      timestamp: m.startTime + 500,
      spellId: 47770,
      spellName: "命运骰子",
      destId: m.playerId,
    });
    me.deaths.push({ timestamp: m.startTime + 80_000 });
    return m as unknown as ReportSource;
  };

  it("AI 分析:名字表没到按钮不可按,到了发出的提示与新拷贝相同", async () => {
    analysed = false;
    const click = async (held?: typeof NAMES) => {
      analysisRuns.length = 0;
      const release = await session({ held });
      const { StructuredAnalysisPanel } =
        await import("../src/renderer/src/report/components/StructuredAnalysisPanel");
      const { container } = render(
        <StructuredAnalysisPanel source={rollDice()} matchId="m1" />,
      );
      await settle();
      const button = () =>
        container.querySelector<HTMLButtonElement>(".rpt-ai-primary")!;
      if (held) {
        expect(button().disabled).toBe(true);
        fireEvent.click(button());
        await settle();
        expect(analysisRuns).toEqual([]);
      }
      await release();
      expect(button().disabled).toBe(false);
      fireEvent.click(button());
      await settle();
      cleanup();
      expect(analysisRuns).toHaveLength(1);
      return analysisRuns[0]!;
    };
    try {
      const want = await click();
      expect(want.richContext).toContain("Roll Dice");
      expect(want.richContext).not.toMatch(/\b47770\b/);
      expect(await click(NAMES)).toEqual(want);
    } finally {
      analysed = true;
    }
  }, 120_000);
});
