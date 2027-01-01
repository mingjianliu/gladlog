import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type ITreeOs,
  killProcessTree,
  leftWorkerBehind,
  treeSpawnOptions,
} from "./processTree";

const err = (code: string) => Object.assign(new Error(code), { code });
const os = (
  platform: NodeJS.Platform,
  signal: ITreeOs["signal"] = () => {},
  taskkill: ITreeOs["taskkill"] = async () => null,
) => ({ platform, signal: vi.fn(signal), taskkill: vi.fn(taskkill) });
const child = (over = {}) => ({
  pid: 4242 as number | undefined,
  exitCode: null as number | null,
  signalCode: null as NodeJS.Signals | null,
  ...over,
});
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("killProcessTree", () => {
  it("macOS / Linux:SIGKILL 发给整个组,一次,返回前就已发出", () => {
    const o = os("darwin");
    killProcessTree(child(), o);
    expect(o.signal.mock.calls).toEqual([[-4242, "SIGKILL"]]);
    expect(o.taskkill).not.toHaveBeenCalled();
  });

  it("Windows:taskkill 一次,从启动器往下", () => {
    const o = os("win32");
    killProcessTree(child(), o);
    expect(o.taskkill.mock.calls).toEqual([[4242]]);
    expect(o.signal).not.toHaveBeenCalled();
  });

  // the number may be another process's by now
  it.each([
    ["正常退出", { exitCode: 0 }],
    ["出错退出", { exitCode: 1 }],
    ["被信号结束", { signalCode: "SIGKILL" as const }],
    ["没起来", { pid: undefined }],
  ])("启动器%s:一个破坏性命令也不发", (_n, state) => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const o = os(platform);
      killProcessTree(child(state), o);
      expect(o.signal).not.toHaveBeenCalled();
      expect(o.taskkill).not.toHaveBeenCalled();
    }
  });

  it("杀失败:记一条警告,不重试", async () => {
    vi.useFakeTimers();
    try {
      const win = os("win32", undefined, async () => "Access is denied.");
      const mac = os("darwin", () => {
        throw err("ESRCH");
      });
      killProcessTree(child(), win);
      killProcessTree(child(), mac);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(win.taskkill).toHaveBeenCalledTimes(1);
      expect(mac.signal).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("杀成功:不记警告", async () => {
    killProcessTree(child(), os("win32"));
    await Promise.resolve();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("leftWorkerBehind:只问一次,只用信号 0", () => {
  it.each([
    ["组里还有", undefined, true],
    ["还有但不让碰", "EPERM", true],
    ["没有了", "ESRCH", false],
  ])("%s", (_n, code, left) => {
    const o = os("linux", () => {
      if (code) throw err(code);
    });
    expect(leftWorkerBehind(child(), o)).toBe(left);
    expect(o.signal.mock.calls).toEqual([[-4242, 0]]);
  });

  it("Windows 问不了,没起来的不用问:都算没有", () => {
    const o = os("win32");
    expect(leftWorkerBehind(child(), o)).toBe(false);
    expect(o.signal).not.toHaveBeenCalled();
    expect(leftWorkerBehind(child({ pid: undefined }), os("linux"))).toBe(
      false,
    );
  });
});

it("各平台的 spawn 选项:Windows 上不脱离,其余各成一组", () => {
  expect(treeSpawnOptions("win32")).toEqual({});
  expect(treeSpawnOptions("darwin")).toEqual({ detached: true });
  expect(treeSpawnOptions("linux")).toEqual({ detached: true });
});
