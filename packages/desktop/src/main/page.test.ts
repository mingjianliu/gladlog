import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { liveWindow, quietEmit } from "./page";

const win = (gone: boolean, pageGone = gone) => ({
  isDestroyed: () => gone,
  webContents: { isDestroyed: () => pageGone },
});

describe("发给页面", () => {
  it("窗口或页面已销毁,就当没有窗口", () => {
    const open = win(false);
    expect(liveWindow(open)).toBe(open);
    expect(liveWindow(win(true))).toBeNull();
    expect(liveWindow(win(false, true))).toBeNull();
    expect(liveWindow(null)).toBeNull();
  });

  it("发不出去只记一笔,不抛给正在做事的人", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sent = vi.fn((_ch: string, _p: unknown) => {
      throw new TypeError("Object has been destroyed");
    });
    expect(() => quietEmit(sent)("a", 1)).not.toThrow();
    expect(sent).toHaveBeenCalledWith("a", 1);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("index.ts 每一处都经 page() 找窗口,关了就清掉", () => {
    const src = readFileSync(join(__dirname, "index.ts"), "utf8");
    expect(src).not.toMatch(/\bwin\??\.webContents/);
    expect(src).toMatch(/w\.on\("closed",[^]*?win = null;/);
    expect(src).toContain("getWindow: page,");
  });
});
