import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { killProcessTree } from "./processTree";

// Windows 分支真正执行的命令行。别的平台上没有 taskkill,这里只核命令和参数;
// 真的 taskkill 见 localAiBackends.realProcess.test.ts(在 Windows 上跑)。
const { execFile, real } = vi.hoisted(() => {
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  return { execFile: vi.fn(), real };
});
vi.mock("node:child_process", () => ({ execFile }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", { value: real });
});

it("从启动器往下整棵树强制终止,程序用绝对路径;失败的原因进日志", async () => {
  vi.stubEnv("SystemRoot", "/Win");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  killProcessTree({ pid: 4242, exitCode: null, signalCode: null });
  expect(execFile.mock.calls.map((c) => c.slice(0, 2))).toEqual([
    [join("/Win", "System32/taskkill.exe"), ["/pid", "4242", "/T", "/F"]],
  ]);
  execFile.mock.calls[0]![3](new Error('process "4242" not found'));
  await Promise.resolve();
  await Promise.resolve();
  expect(warn.mock.calls.join()).toContain("not found");
});
