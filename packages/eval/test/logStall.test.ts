import { describe, expect, it } from "vitest";

import {
  FLUSH_MIN_ROWS_PER_100MS,
  flushWindows,
  inFlush,
} from "../scripts/lib/logStall";

// a steady log: one row every 50 ms
const steady = (from: number, to: number) =>
  Array.from(
    { length: Math.floor((to - from) / 50) + 1 },
    (_, i) => from + i * 50,
  );

describe("flushWindows(T377 B:录制端卡顿后的补写)", () => {
  it("≥3 s 无行、恢复后 100 ms 内 ≥80 行:恢复起 2 s 是补写窗口", () => {
    const burst = Array.from({ length: 200 }, (_, i) => 20_000 + i * 0.5);
    const rows = [...steady(0, 4000), ...burst, ...steady(20_200, 25_000)];
    const w = flushWindows(rows);
    expect(w).toEqual([[20_000, 22_000]]);
    expect(inFlush(w, 21_730)).toBe(true);
    expect(inFlush(w, 22_001)).toBe(false);
  });
  it("长空档但恢复时写入速度正常:不是补写", () => {
    const rows = [...steady(0, 4000), ...steady(12_000, 15_000)];
    expect(flushWindows(rows)).toEqual([]);
  });
  it("<3 s 的空档即使恢复时很密也不算(正常对局的爆发)", () => {
    const burst = Array.from(
      { length: FLUSH_MIN_ROWS_PER_100MS * 2 },
      (_, i) => 6000 + i * 0.5,
    );
    expect(flushWindows([...steady(0, 4000), ...burst])).toEqual([]);
  });
  it(">60 s 的空档是回合 / 对局之间,不算", () => {
    const burst = Array.from({ length: 200 }, (_, i) => 70_000 + i * 0.5);
    expect(flushWindows([...steady(0, 4000), ...burst])).toEqual([]);
  });
});
