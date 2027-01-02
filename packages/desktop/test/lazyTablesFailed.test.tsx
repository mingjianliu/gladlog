// @vitest-environment jsdom
/**
 * One of the analysis tables cannot be loaded (analysisData.ts): nothing is
 * sent to a model, stored, copied or exported, and every entry point says so
 * and offers the one way back, a fresh window. The import of
 * `spellNames.json` really rejects; the talent tables are in.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const NAMES = "../../analysis/src/data/spellNames.json";
const TALENTS = "../../analysis/src/data/talentIdMap.json";
const RELOAD = "../src/renderer/src/reloadWindow";
const WHY = "技能和天赋数据没有加载成功";

const reload = vi.fn();
const copied = vi.fn(async (_text: string) => {});
/** every call of the bridge that is not a read, as `surface.method` */
let sent: string[] = [];
const SENDS = new Set([
  "analysis.run",
  "analysis.deepen",
  "analysis.analyzeWindow",
  "compare.run",
  "chat.send",
  "matches.exportImage",
  "learning.consolidate",
]);

const source = () => loadRealMatchFixture() as unknown as ReportSource;
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5));
  });

beforeEach(() => {
  sent = [];
  reload.mockClear();
  copied.mockClear();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copied },
  });
  const answer = (call: string): unknown => {
    if (call === "settings.get")
      return { language: "zh", anthropicApiKey: "x" };
    // analysed already: the comparison would run by itself
    if (call === "analysis.getState") return { cached: { findings: [] } };
    if (call === "chat.getState")
      return {
        status: "ready",
        backend: "claudeCli",
        model: "sonnet",
        messages: [],
        busy: false,
      };
    if (call === "matches.get") return { kind: "match", data: source() };
    if (call === "batch.begin") return 1;
    return null;
  };
  const surface = (ns: string) =>
    new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop.startsWith("on")) return () => () => {};
          return async () => {
            const call = `${ns}.${prop}`;
            if (SENDS.has(call)) sent.push(call);
            return answer(call);
          };
        },
      },
    );
  (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture =
    new Proxy({}, { get: (_t, ns: string) => surface(ns) });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.doUnmock(NAMES);
  vi.doUnmock(TALENTS);
  vi.doUnmock(RELOAD);
});

/** A module graph of its own. `fails`: the name table's import rejects;
 * `talentsHeld`: the talents wait for `arrive()`. */
async function session(
  names: "fails" | "never" | "loads",
  { talentsHeld = false } = {},
) {
  vi.resetModules();
  vi.doUnmock(NAMES);
  vi.doUnmock(TALENTS);
  let arrive!: () => void;
  const gate = new Promise<void>((r) => (arrive = r));
  if (names === "fails")
    vi.doMock(NAMES, () => {
      throw new Error("chunk missing");
    });
  if (names === "never")
    vi.doMock(NAMES, async (load) => {
      await gate;
      return (await load()) as Record<string, unknown>;
    });
  if (talentsHeld)
    vi.doMock(TALENTS, async (load) => {
      await gate;
      return (await load()) as Record<string, unknown>;
    });
  vi.doMock(RELOAD, () => ({ reloadWindow: reload }));
  const data = await import("../src/renderer/src/analysisData");
  const { analysisDataEpoch } =
    await import("@gladlog/analysis/src/data/ensure");
  await vi.waitFor(() =>
    expect(analysisDataEpoch()).toBe(
      (names === "loads" ? 1 : 0) + (talentsHeld ? 0 : 6),
    ),
  );
  if (names === "fails") {
    await data.loadAnalysisData().catch(() => {});
    expect(data.analysisDataState()).toBe("failed");
  }
  return { ...data, arrive, epoch: analysisDataEpoch };
}
const C = "../src/renderer/src/report/components/";

const shown = async (ui: ReactElement) => {
  const view = render(ui);
  await settle();
  return view;
};
const clickReload = (root: Element | Document = document) => {
  fireEvent.click(root.querySelector('[data-testid="data-reload"]')!);
  expect(reload).toHaveBeenCalledTimes(1);
};

describe("数据表加载失败:不发、不存、说了原因", () => {
  beforeEach(() => session("fails"));

  it("报告页顶部说明,给重新载入", async () => {
    const { MatchReport } = await import(C + "MatchReport");
    await shown(<MatchReport source={source()} />);
    const notice = screen.getByTestId("data-notice");
    expect(notice.textContent).toContain(WHY);
    expect(notice.textContent).toContain(`${WHY}。页面上的部分判断可能不准`);
    expect(notice.textContent).toContain(
      "清掉还没发出的对话草稿,并停掉进行中的批量。",
    );
    expect(notice.textContent).toContain("AI 分析、对比和整页导出不能用。");
    clickReload(notice);
    expect(sent).toEqual([]);
  });

  it("AI 分析:按钮不可按,不再写「正在准备」", async () => {
    const { StructuredAnalysisPanel } = await import(
      C + "StructuredAnalysisPanel"
    );
    const { container } = await shown(
      <StructuredAnalysisPanel source={source()} matchId="m1" />,
    );
    const button = container.querySelector<HTMLButtonElement>(
      ".rpt-ai-primary",
    )!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).not.toContain("正在准备");
    expect(screen.getByTestId("data-notice").textContent).toContain(WHY);
    fireEvent.click(button);
    await settle();
    expect(sent).toEqual([]);
  });

  it("同水平对比:自动补跑和分析按钮带起都不发", async () => {
    const { ProComparisonVerified } = await import(C + "ProComparisonVerified");
    const src = source();
    const panel = (n: number) => (
      <ProComparisonVerified source={src} matchId="m1" runSignal={n} />
    );
    const { rerender } = await shown(panel(0));
    rerender(panel(1));
    await settle();
    expect(screen.getByTestId("data-notice").textContent).toContain(WHY);
    expect(sent).toEqual([]);
  });

  it("教练对话:问题没发出,留着可重发", async () => {
    const { CoachChatCard } = await import(C + "CoachChatCard");
    await shown(<CoachChatCard source={source()} matchId="m1" />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "为什么?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await settle();
    expect(sent).toEqual([]);
    expect(screen.getByText(`${WHY},这个问题没有发出。`)).toBeTruthy();
    expect(screen.getByText(/为什么\?/)).toBeTruthy();
    clickReload();
  });

  it("选段分析:不停在「分析中」", async () => {
    const { MatchReport } = await import(C + "MatchReport");
    await shown(
      <MatchReport
        source={source()}
        initialTimeRange={{ fromS: 20, toS: 40 }}
      />,
    );
    fireEvent.click(screen.getByTestId("window-ai-btn"));
    await settle();
    const card = screen.getByTestId("window-ai-card");
    expect(card.textContent).toContain(`${WHY},这段没有分析。`);
    expect(card.textContent).not.toContain("分析中");
    expect(sent).toEqual([]);
    clickReload(card);
  });

  it("复制 Markdown、导出图片:什么都没留下", async () => {
    const { MatchReport } = await import(C + "MatchReport");
    await shown(<MatchReport source={source()} />);
    const pick = async (name: string) => {
      fireEvent.click(screen.getByTestId("rpt-overflow-btn"));
      fireEvent.click(screen.getByRole("menuitem", { name }));
      await settle();
      return screen.getByTestId("export-failed").textContent;
    };
    expect(await pick("复制 Markdown")).toContain(`${WHY},没有复制。`);
    expect(await pick("导出图片")).toContain(`${WHY},没有导出。`);
    expect(copied).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("导出用的离屏页:告诉主进程没有数据,不报就绪", async () => {
    const { ExportReportPage } = await import(
      "../src/renderer/src/report/ExportReportPage"
    );
    const state = () =>
      (window as unknown as { __gladlogExport?: string }).__gladlogExport;
    await shown(<ExportReportPage matchId="m1" roundSeq={null} range={null} />);
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(state()).toBe("no-data");
    delete (window as unknown as { __gladlogExport?: string }).__gladlogExport;
  });

  it("批量:每场记失败,汇总说明原因;手动和自动都不留未处理的拒绝", async () => {
    const batch = await import("../src/renderer/src/batch/batchAnalysis");
    const items = [
      { id: "a", label: "a" },
      { id: "b", label: "b" },
    ];
    await expect(batch.startBatch(items)).resolves.toBeUndefined();
    expect(batch.getBatchStatus()).toMatchObject({
      running: false,
      total: 2,
      done: 2,
      ok: 0,
      failed: 2,
      noData: true,
    });
    const { BatchAnalyzeBar } = await import(
      "../src/renderer/src/components/BatchAnalyzeBar"
    );
    await shown(<BatchAnalyzeBar metas={[]} />);
    const bar = screen.getByTestId("batch-bar");
    expect(bar.textContent).toContain(`${WHY},这 2 场都没有分析。`);
    expect(bar.textContent).not.toContain("批量完成");
    expect(sent).toEqual([]);
    clickReload(bar);
  });
});

describe("失败之后才到的表", () => {
  it("名字表失败、天赋表后到:凭空多出的击杀窗口消失,仍不发不导出", async () => {
    const { MatchReport: Fresh } = await session("fails").then(
      () => import(C + "MatchReport"),
    );
    const windows = (root: Element) =>
      [...root.querySelectorAll(".rpt-window-t")].map((e) => e.textContent);
    const fresh = await shown(<Fresh source={source()} />);
    const want = fresh.container.innerHTML;
    expect(windows(fresh.container)).toEqual([]);
    cleanup();

    const data = await session("fails", { talentsHeld: true });
    const { MatchReport } = await import(C + "MatchReport");
    const { container } = await shown(<MatchReport source={source()} />);
    expect(windows(container)).toHaveLength(3);
    data.arrive();
    await act(() => vi.waitFor(() => expect(data.epoch()).toBe(6), { timeout: 20_000 }));
    await settle();
    expect(windows(container)).toEqual([]);
    expect(container.innerHTML).toBe(want);
    // the names are still missing: shown, not sent
    expect(data.analysisDataState()).toBe("failed");
    await expect(data.loadAnalysisData()).rejects.toThrow(
      data.AnalysisDataError,
    );
    expect(sent).toEqual([]);
  }, 60_000);

  it("选段分析失败后数据又到齐:说明还在,「重新载入」按钮没了", async () => {
    const data = await session("never");
    const { WindowAnalysisCard } = await import(C + "WindowAnalysisCard");
    vi.useFakeTimers();
    try {
      render(
        <WindowAnalysisCard
          state={{ phase: "no-data" }}
          range={{ fromS: 20, toS: 40 }}
          rich={(t?: string | null) => t}
          onJumpT={() => {}}
          onRetry={() => {}}
        />,
      );
      await act(() =>
        vi.advanceTimersByTimeAsync(data.ANALYSIS_DATA_TIMEOUT_MS),
      );
      expect(screen.getByTestId("data-reload")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
    data.arrive();
    await act(() =>
      vi.waitFor(() => expect(data.analysisDataState()).toBe("ready")),
    );
    await settle();
    expect(screen.queryByTestId("data-reload")).toBeNull();
    expect(screen.getByTestId("window-ai-card").textContent).toContain(
      "这段没有分析",
    );
  });
});

describe("三态", () => {
  it("一直没加载完:30 秒算失败;后来到了又算就绪,提示条消失", async () => {
    const data = await session("never");
    vi.useFakeTimers();
    try {
      const { AnalysisDataNotice } = await import(C + "AnalysisDataNotice");
      render(<AnalysisDataNotice />);
      const action = data.loadAnalysisData();
      const outcome = expect(action).rejects.toThrow(data.AnalysisDataError);
      await act(() =>
        vi.advanceTimersByTimeAsync(data.ANALYSIS_DATA_TIMEOUT_MS - 1),
      );
      // still loading: no notice
      expect(screen.queryByTestId("data-notice")).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(1));
      await outcome;
      expect(screen.getByTestId("data-notice")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
    data.arrive();
    await act(() =>
      vi.waitFor(() => expect(data.analysisDataState()).toBe("ready")),
    );
    await settle();
    expect(screen.queryByTestId("data-notice")).toBeNull();
    await expect(data.loadAnalysisData()).resolves.toBeUndefined();
  });

  it("就绪先到:页面与没有提示条组件时逐字节相同", async () => {
    const html = async (without: boolean) => {
      await session("loads");
      const notice = C + "AnalysisDataNotice";
      vi.doUnmock(notice);
      if (without)
        vi.doMock(notice, () => ({
          AnalysisDataNotice: () => null,
          ReloadWindowButton: () => null,
        }));
      const { MatchReport } = await import(C + "MatchReport");
      const { container } = await shown(<MatchReport source={source()} />);
      const out = container.innerHTML;
      cleanup();
      vi.doUnmock(notice);
      return out;
    };
    const page = await html(false);
    expect(page).not.toContain("data-notice");
    expect(page).toBe(await html(true));
  });
});
