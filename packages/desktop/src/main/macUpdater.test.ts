import { afterEach, expect, it, vi } from "vitest";

import { FIRST_CHECK_DELAY_MS } from "../shared/updateSchedule";
import { createMacUpdater } from "./macUpdater";

const native = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("node:module", async (original) => ({
  ...(await original<typeof import("node:module")>()),
  createRequire: () => () => native,
}));

afterEach(() => {
  native.check.mockReset();
  vi.useRealTimers();
});

it("关闭自动检查后仍可打开原生更新窗口，释放服务会停止轮询", async () => {
  vi.useFakeTimers();
  let automatic = false;
  const updater = createMacUpdater(
    "/resources",
    () => automatic,
    () => {},
  );
  await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
  expect(native.check).not.toHaveBeenCalled();
  await updater.check();
  expect(native.check).toHaveBeenCalledWith(false);
  automatic = true;
  await updater.autoCheck();
  expect(native.check).toHaveBeenLastCalledWith(true);
  updater.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("原生更新器初始化失败会反馈错误，并允许用户重试", async () => {
  const emit = vi.fn();
  const updater = createMacUpdater("/resources", () => false, emit);
  try {
    native.check.mockImplementationOnce(() => {
      throw new Error("Native update unavailable");
    });
    await updater.check();
    expect(emit).toHaveBeenLastCalledWith({
      phase: "error",
      message: "Native update unavailable",
    });
    await updater.check();
    expect(updater.getState()).toEqual({ phase: "native" });
  } finally {
    updater.dispose();
  }
});
