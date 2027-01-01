import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EXPORT_NO_DATA } from "../shared/exportPage";

const page = vi.hoisted(() => ({
  state: undefined as string | undefined,
  captured: 0,
  destroyed: 0,
}));
vi.mock("electron", () => ({
  dialog: {},
  BrowserWindow: class {
    webContents = {
      executeJavaScript: async (code: string) =>
        code.includes("__gladlogExport") ? page.state : 600,
      capturePage: async () => {
        page.captured++;
        return {
          toPNG: () => Buffer.from("png"),
          getSize: () => ({ width: 1280, height: 600 }),
        };
      },
    };
    async loadFile() {}
    setContentSize() {}
    isDestroyed() {
      return false;
    }
    destroy() {
      page.destroyed++;
    }
  },
}));

const { exportReportImage } = await import("./exportImage");

describe("导出图片:只给画好的报告截图", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gladlog-export-"));
    Object.assign(page, { state: undefined, captured: 0, destroyed: 0 });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const run = () =>
    exportReportImage({
      lang: "zh",
      matchId: "m1",
      savePath: join(dir, "out.png"),
      parent: null,
      preloadPath: "",
      rendererUrl: null,
      rendererFile: "",
    });

  it("页面报 ready → 落盘", async () => {
    page.state = "ready";
    await expect(run()).resolves.toMatchObject({ width: 1280 });
    expect(existsSync(join(dir, "out.png"))).toBe(true);
  });

  it.each([
    ["no-data", EXPORT_NO_DATA],
    ["error", "no report"],
  ])("页面报 %s → 抛错,不截图、不落盘,离屏窗口关掉", async (state, text) => {
    page.state = state;
    await expect(run()).rejects.toThrow(text);
    expect(page.captured).toBe(0);
    expect(page.destroyed).toBe(1);
    expect(existsSync(join(dir, "out.png"))).toBe(false);
  });
});
