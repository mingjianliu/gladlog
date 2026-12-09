import { describe, expect, it, vi } from "vitest";

import {
  installNavigationGuard,
  isAllowedNavigation,
  isExternalWebUrl,
  type NavigationSource,
} from "./navigationGuard";

const FILE_APP =
  "file:///Applications/gladlog.app/Contents/Resources/app.asar/out/renderer/index.html";
const DEV_APP = "http://localhost:5173/";

describe("isAllowedNavigation(T578)", () => {
  it("打包版:只允许同一个 index.html(查询串、hash 不限)", () => {
    expect(isAllowedNavigation(FILE_APP, FILE_APP)).toBe(true);
    expect(isAllowedNavigation(`${FILE_APP}#/report/abc`, FILE_APP)).toBe(true);
    expect(isAllowedNavigation(`${FILE_APP}?x=1`, FILE_APP)).toBe(true);
    // another local file, a parent folder, a dropped log file
    expect(isAllowedNavigation("file:///etc/passwd", FILE_APP)).toBe(false);
    expect(
      isAllowedNavigation(
        FILE_APP.replace("index.html", "other.html"),
        FILE_APP,
      ),
    ).toBe(false);
    expect(
      isAllowedNavigation("file:///Users/x/WoWCombatLog.txt", FILE_APP),
    ).toBe(false);
    // the web, other schemes
    expect(
      isAllowedNavigation("https://www.wowhead.com/spell=1", FILE_APP),
    ).toBe(false);
    expect(isAllowedNavigation("javascript:alert(1)", FILE_APP)).toBe(false);
    expect(isAllowedNavigation("vod://x/y.mp4", FILE_APP)).toBe(false);
    expect(isAllowedNavigation("not a url", FILE_APP)).toBe(false);
  });

  it("Windows 路径:盘符大小写、空格转义两种写法都认同一个文件", () => {
    const fromElectron =
      "file:///c:/Program%20Files/gladlog/resources/app.asar/out/renderer/index.html#x";
    // the app URL as pathToFileURL spells it on Windows
    const winApp =
      "file:///C:/Program%20Files/gladlog/resources/app.asar/out/renderer/index.html";
    expect(isAllowedNavigation(fromElectron, winApp)).toBe(true);
    expect(
      isAllowedNavigation(
        "file:///C:/Program Files/gladlog/resources/app.asar/out/renderer/index.html",
        winApp,
      ),
    ).toBe(true);
    expect(
      isAllowedNavigation("file:///D:/Program%20Files/gladlog/x.html", winApp),
    ).toBe(false);
  });

  it("开发版:同源随便走(Vite 重载),别的源都拒", () => {
    expect(isAllowedNavigation("http://localhost:5173/", DEV_APP)).toBe(true);
    expect(
      isAllowedNavigation("http://localhost:5173/src/x.ts?t=1", DEV_APP),
    ).toBe(true);
    expect(isAllowedNavigation("http://localhost:5174/", DEV_APP)).toBe(false);
    expect(isAllowedNavigation("https://localhost:5173/", DEV_APP)).toBe(false);
    expect(isAllowedNavigation("https://example.com/", DEV_APP)).toBe(false);
    expect(isAllowedNavigation(FILE_APP, DEV_APP)).toBe(false);
  });
});

describe("isExternalWebUrl", () => {
  it("只认 http(s)", () => {
    expect(isExternalWebUrl("https://www.wowhead.com/")).toBe(true);
    expect(isExternalWebUrl("http://a.b/")).toBe(true);
    for (const u of [
      "file:///x",
      "javascript:1",
      "vod://x",
      "mailto:a@b",
      "ftp://x",
    ])
      expect(isExternalWebUrl(u)).toBe(false);
  });
});

describe("installNavigationGuard", () => {
  const harness = () => {
    let listener:
      ((e: { preventDefault(): void }, url: string) => void) | null = null;
    const contents: NavigationSource = {
      on: (_event, l) => {
        listener = l;
        return contents;
      },
    };
    const openExternal = vi.fn(async () => {});
    const refused: string[] = [];
    installNavigationGuard(contents, FILE_APP, openExternal, (u) =>
      refused.push(u),
    );
    const navigate = (url: string) => {
      const e = { preventDefault: vi.fn() };
      listener!(e, url);
      return e.preventDefault.mock.calls.length > 0;
    };
    return { navigate, openExternal, refused };
  };

  it("应用自己的文档放行;网页链接拦下并交给系统浏览器;本地文件只拦不开", async () => {
    const h = harness();
    expect(h.navigate(`${FILE_APP}#/stats`)).toBe(false);
    expect(h.navigate("https://www.wowhead.com/spell=1")).toBe(true);
    expect(h.navigate("file:///Users/x/WoWCombatLog.txt")).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(h.openExternal.mock.calls).toEqual([
      ["https://www.wowhead.com/spell=1"],
    ]);
    expect(h.refused).toEqual([
      "https://www.wowhead.com/spell=1",
      "file:///Users/x/WoWCombatLog.txt",
    ]);
  });

  it("系统浏览器打不开也不会抛出未处理的拒绝", async () => {
    let listener:
      ((e: { preventDefault(): void }, url: string) => void) | null = null;
    const contents: NavigationSource = {
      on: (_e, l) => ((listener = l), contents),
    };
    installNavigationGuard(contents, FILE_APP, () =>
      Promise.reject(new Error("no browser")),
    );
    listener!({ preventDefault: () => {} }, "https://a.b/");
    await new Promise((r) => setTimeout(r, 0));
  });
});
