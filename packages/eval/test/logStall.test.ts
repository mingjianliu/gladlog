import type { IMajorCooldownInfo } from "@gladlog/analysis/src/utils/cooldowns";
import { describe, expect, it } from "vitest";

import {
  anchoredOnFlushedPress,
  earliestPlausibleMs,
  earliestRoundSecondsOf,
  FLUSH_MIN_ROWS_PER_100MS,
  flushWindows,
  flushWindowsWithin,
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
    expect(w).toEqual([{ stallFrom: 4000, from: 20_000, to: 22_000 }]);
    expect(earliestPlausibleMs(w, 21_730)).toBe(4000);
    expect(earliestPlausibleMs(w, 22_001)).toBe(22_001);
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
  it("时钟倒退的两组行不叠进同一个 100 ms(codex T377-1 #2)", () => {
    const rows = [
      0,
      3000,
      ...Array<number>(40).fill(3200),
      ...Array<number>(40).fill(3099),
    ];
    expect(flushWindows(rows)).toEqual([]);
  });
  it("单排回合之间的空档不算卡顿:只看本回合的行(codex T377-1 #3)", () => {
    const rows = [0, ...Array<number>(80).fill(10_000)];
    expect(flushWindows(rows)).toHaveLength(1);
    expect(flushWindowsWithin(rows, 10_000, 70_000)).toEqual([]);
  });
});

const entry = (
  casts: number[],
  cooldownSeconds: number,
  sharedCasts?: number[],
): IMajorCooldownInfo =>
  ({
    casts: casts.map((timeSeconds) => ({ timeSeconds })),
    ...(sharedCasts
      ? { sharedCasts: sharedCasts.map((timeSeconds) => ({ timeSeconds })) }
      : {}),
    cooldownSeconds,
    neverUsed: false,
  }) as unknown as IMajorCooldownInfo;

describe("anchoredOnFlushedPress(T377 B:补写里的按键挪到最早可能时刻再问模型)", () => {
  // stall from 67 s, flushed rows stamped 70–72 s, round starts at 0
  const early = earliestRoundSecondsOf(
    [{ stallFrom: 67_000, from: 70_000, to: 72_000 }],
    0,
  );
  it("挪到卡顿起点后冷却来得及:豁免", () => {
    // 0 + 60 = 60 ≤ 67: the 70 s press fits at 67, and 67 + 60 = 127 ≤ 128
    expect(anchoredOnFlushedPress(entry([0, 70, 128], 60), 128, early)).toBe(
      true,
    );
  });
  it("挪过去的花费本身要可行:不能挪到冷却没好的时刻(codex T377-2 #1)", () => {
    // 10 + 60 = 70: the flushed press cannot have happened before ~69.5,
    // so 128 stays locked (no placement in 67–70 allows both)
    expect(anchoredOnFlushedPress(entry([10, 70, 128], 60), 128, early)).toBe(
      false,
    );
  });
  it("挪到最早仍然锁着:不豁免,花费不丢(codex T377-1 #1)", () => {
    // 67 + 60 = 127 > 79; dropping the 70 s spend would have read 10 → 79
    expect(anchoredOnFlushedPress(entry([10, 70, 79], 60), 79, early)).toBe(
      false,
    );
  });
  it("共享充能池里兄弟技能的补写花费也挪(codex T377-1 #6)", () => {
    const shared = earliestRoundSecondsOf(
      [{ stallFrom: 301_000, from: 310_000, to: 312_000 }],
      0,
    );
    // sibling 310 → 301 + 300 = 601 ≤ 605
    expect(
      anchoredOnFlushedPress(entry([1, 605], 300, [310]), 605, shared),
    ).toBe(true);
  });
  it("没有补写里的按键:不归它管", () => {
    expect(anchoredOnFlushedPress(entry([10, 30], 60), 30, early)).toBe(false);
  });
  it("免费重按和它所依的付费按键不挪(codex T377-2 #2)", () => {
    const stall = earliestRoundSecondsOf(
      [{ stallFrom: 16_000, from: 20_000, to: 22_000 }],
      0,
    );
    const e = {
      casts: [
        { timeSeconds: 10 },
        {
          timeSeconds: 20,
          freeRecast: true,
          freeRecastOf: 10,
          cooldownSecondsOverride: 50,
        },
      ],
      cooldownSeconds: 60,
      neverUsed: false,
    } as unknown as IMajorCooldownInfo;
    expect(anchoredOnFlushedPress(e, 67, stall)).toBe(false);
  });
  it("挪到卡顿起点、和卡顿前最后一行同一刻:那一行仍算在它之前(codex T377-3 #1)", () => {
    // 4 s cooldown; the 10 s press is the last row before a flush at 14 s.
    // Placing the 14 s spend at 10 s must keep the 10 s spend before it:
    // no placement in 10–14 allows both it and 16.5 s
    const tie = earliestRoundSecondsOf(
      [{ stallFrom: 10_000, from: 14_000, to: 16_000 }],
      0,
    );
    expect(anchoredOnFlushedPress(entry([10, 14, 16.5], 4), 16.5, tie)).toBe(
      false,
    );
  });
});
