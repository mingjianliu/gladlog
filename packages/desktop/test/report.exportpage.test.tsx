// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";

import {
  ExportReportPage,
  parseExportHash,
} from "../src/renderer/src/report/ExportReportPage";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const m = loadRealMatchFixture();

describe("C3 导出页(离屏渲染 + 就绪信号)", () => {
  it("parseExportHash:完整参数 / 无参数 / 非导出 hash", () => {
    expect(
      parseExportHash("#export-report=abc%2F1&round=2&from=10&to=40"),
    ).toEqual({ matchId: "abc/1", roundSeq: 2, range: { fromS: 10, toS: 40 } });
    expect(parseExportHash("#export-report=abc")).toEqual({
      matchId: "abc",
      roundSeq: null,
      range: null,
    });
    expect(parseExportHash("#other")).toBeNull();
    expect(parseExportHash("")).toBeNull();
  });

  it("加载 doc → 渲染战报 → 报 ready", async () => {
    (window as never as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        get: async () => ({ schemaVersion: 1, kind: "match", data: m }),
      },
      icon: { get: async () => null },
    };
    (
      window as unknown as { __gladlogExport?: string }
    ).__gladlogExport = undefined;

    render(
      <ExportReportPage matchId="fixture-match" roundSeq={null} range={null} />,
    );
    // The report's core elements are present (the ⋯ menu on the time-window
    // toolbar now hosts 导出图片 — UI review #1)
    expect(await screen.findByTestId("rpt-overflow-btn")).toBeTruthy();
    await waitFor(
      () =>
        expect(
          (window as unknown as { __gladlogExport?: string })
            .__gladlogExport,
        ).toBe("ready"),
      { timeout: 3000 },
    );
    delete (window as never as { __gladlogFixture?: unknown }).__gladlogFixture;
  });

  it("对局不存在 → 错误文案,告诉主进程是错误(不挂死等待,也不截图)", async () => {
    (window as never as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: { get: async () => null },
    };
    (
      window as unknown as { __gladlogExport?: string }
    ).__gladlogExport = undefined;
    render(<ExportReportPage matchId="nope" roundSeq={null} range={null} />);
    expect(await screen.findByText(/不存在/)).toBeTruthy();
    await waitFor(
      () =>
        expect(
          (window as unknown as { __gladlogExport?: string })
            .__gladlogExport,
        ).toBe("error"),
      { timeout: 3000 },
    );
    delete (window as never as { __gladlogFixture?: unknown }).__gladlogFixture;
  });
});
