import { describe, expect, it, vi } from "vitest";

import { createActionReviewReader } from "./actionReviewHost";

const { started, terminate } = vi.hoisted(() => ({
  started: vi.fn(),
  terminate: vi.fn(async () => 0),
}));
vi.mock("node:worker_threads", () => ({
  Worker: class {
    constructor(_path: string, options: unknown) { started(options); }
    once() {}
    terminate = terminate;
  },
}));

describe("行动窗口按需读取", () => {
  it("单个归档线程最多使用 1 GiB 老生代，超时后终止再开始下一轮", async () => {
    started.mockClear();
    vi.useFakeTimers();
    try {
      const dirOf = vi.fn(() => "/archive");
      const read = createActionReviewReader(dirOf);
      const first = read("s", "one", 1);
      const second = read("s", "two", 2);
      const failures = Promise.allSettled([first, second]);
      await vi.advanceTimersByTimeAsync(89_999);
      expect(started).toHaveBeenCalledTimes(1);
      expect(started).toHaveBeenCalledWith(expect.objectContaining({
        resourceLimits: { maxOldGenerationSizeMb: 1024 },
      }));
      expect(terminate).not.toHaveBeenCalled();
      expect(dirOf).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(terminate).toHaveBeenCalledTimes(1);
      expect(dirOf).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(90_000);
      expect((await failures).map(row => row.status)).toEqual(["rejected", "rejected"]);
      expect(terminate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("同轮合并，其他轮串行等待，队列满时返回空", async () => {
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    const run = vi.fn(async (_dir: string, { startMs }: { startMs: number }) => {
      if (startMs === 1) await first;
      return { startMs, endMs: startMs + 1, windows: [] };
    });
    const read = createActionReviewReader(id => "/store/" + id, run);
    const a = read("archive", "first", 1);
    expect(read("archive", "first", 1)).toBe(a);
    const rest = [2, 3, 4].map(n => read("archive", String(n), n));
    await expect(read("archive", "overflow", 5)).rejects.toThrow("queue full");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("/store/archive", { storageId: "archive", roundId: "first", startMs: 1 });
    release();
    expect((await Promise.all([a, ...rest])).map(r => r?.startMs)).toEqual([1, 2, 3, 4]);
    expect(run.mock.calls.map(([, request]) => request.startMs)).toEqual([1, 2, 3, 4]);
  });

  it("参数无效时不查目录，档案缺失或计算失败后可重新查询", async () => {
    const dirOf = vi.fn((id: string) => id === "missing" ? null : "/archive");
    const review = { startMs: 1, endMs: 2, windows: [] };
    const run = vi.fn().mockRejectedValueOnce(new Error("worker failed")).mockResolvedValueOnce(review);
    const read = createActionReviewReader(dirOf, run);
    for (const [id, round, start] of [[null, "r", 1], ["s", "", 1], ["../escape", "r", 1], ["C:\\escape", "r", 1], ["s", "r", NaN], ["s", "r", "1"]] as const) {
      expect(await read(id, round, start)).toBeNull();
    }
    expect(dirOf).not.toHaveBeenCalled();
    expect(await read("missing", "r", 1)).toBeNull();
    expect(run).not.toHaveBeenCalled();
    await expect(read("s", "r", 1)).rejects.toThrow("worker failed");
    expect(await read("s", "r", 1)).toEqual(review);
  });
});
