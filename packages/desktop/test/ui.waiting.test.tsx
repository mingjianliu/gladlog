// @vitest-environment jsdom
// Waiting states (2026-11-29): the app start before the library answers, and
// the loading report's frame.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import App from "../src/renderer/src/App";
import { ReportBodySkeleton } from "../src/renderer/src/report/components/ReportSkeleton";

afterEach(() => {
  cleanup();
  delete (window as unknown as { __gladlogFixture?: unknown }).__gladlogFixture;
});

describe("启动:对局库还没回话", () => {
  it("先显示「正在读取对局库」,不闪新手引导;回话为空之后才是引导", async () => {
    let answer!: (v: unknown[]) => void;
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        page: () => new Promise<unknown[]>((r) => (answer = r)),
        get: async () => null,
        list: async () => [],
      },
      logs: { onMatchStored: () => () => {} },
      settings: { get: async () => ({ wowDirectory: null }) },
    };
    render(<App />);
    expect(screen.getByTestId("boot-pane").textContent).toContain(
      "正在读取对局库",
    );
    expect(screen.queryByTestId("onboard")).toBeNull();
    await act(async () => {
      answer([]);
    });
    expect(await screen.findByTestId("onboard")).toBeTruthy();
    expect(screen.queryByTestId("boot-pane")).toBeNull();
  });
});

describe("读取对局时的骨架", () => {
  it("和战报同一个顺序(曲线所在的浮起面在前,KPI 行在后),空图上有一条扫过的播放线", () => {
    const { container } = render(<ReportBodySkeleton teamSizes={[3, 3]} />);
    const hero = container.querySelector(".rpt-death-hero")!;
    const kpi = container.querySelector(".rpt-kpi-strip")!;
    expect(hero.querySelector(".rpt-skel-plot .rpt-skel-scan")).toBeTruthy();
    expect(
      hero.compareDocumentPosition(kpi) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
