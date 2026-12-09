// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bridge } from "../bridge";
import { fmtBytes, StorageCleanup } from "./StorageCleanup";

vi.mock("../bridge");

const plan = (totalBytes: number, count: number) => ({
  count,
  bytesByKind: { roundsIdx: totalBytes, staleAnalysis: 0, temp: 0 },
  totalBytes,
  libraryBytes: 5 * 1024 ** 3,
  rawBytes: 4 * 1024 ** 3,
});

describe("设置页「存储」(T642)", () => {
  let cleanupPlan: ReturnType<typeof vi.fn>;
  let cleanupRun: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    cleanupPlan = vi
      .fn()
      .mockResolvedValueOnce(plan(300 * 1024 ** 2, 12))
      .mockResolvedValueOnce(plan(0, 0));
    cleanupRun = vi
      .fn()
      .mockResolvedValue({
        removed: 12,
        freedBytes: 300 * 1024 ** 2,
        skipped: 0,
      });
    (bridge as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      matches: { cleanupPlan, cleanupRun },
    });
  });

  it("检查 → 显示库大小、原始日志(保留)、可释放;释放 → 跑清理并报告", async () => {
    render(<StorageCleanup />);
    expect(screen.queryByRole("button", { name: /释放/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "检查" }));
    const summary = await screen.findByTestId("storage-summary");
    expect(summary.textContent).toContain("5.0 GB");
    expect(summary.textContent).toContain("4.0 GB");
    expect(summary.textContent).toContain("300 MB");
    fireEvent.click(screen.getByRole("button", { name: "释放 300 MB" }));
    await waitFor(() =>
      expect(screen.getByTestId("storage-done").textContent).toContain(
        "已释放 300 MB",
      ),
    );
    expect(cleanupRun).toHaveBeenCalledTimes(1);
    // nothing left: the free-up button goes away
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /释放/ })).toBeNull(),
    );
  });

  it("fmtBytes", () => {
    expect(fmtBytes(512)).toBe("512 B");
    expect(fmtBytes(1536)).toBe("1.5 KB");
    expect(fmtBytes(300 * 1024 ** 2)).toBe("300 MB");
    expect(fmtBytes(5 * 1024 ** 3)).toBe("5.0 GB");
  });
});
