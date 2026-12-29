import { describe, expect, it } from "vitest";

import {
  EXTERNAL_FREE_WINDOW_S,
  externalCoversBeforeDeath,
  externalNotReadySpans,
  externalOutOfReachSpans,
  givableExternalsAtDeath,
  type IExternalUnusedInput,
} from "../src/analysis/candidates/death";

const ext = (casts: number[] = []) =>
  ({
    spellId: "102342",
    spellName: "Ironbark",
    cooldownSeconds: 90,
    neverUsed: casts.length === 0,
    casts: casts.map((timeSeconds) => ({ timeSeconds })),
  }) as unknown as IExternalUnusedInput["ownerExternals"][number];
const input = (o: Partial<IExternalUnusedInput> = {}): IExternalUnusedInput => ({
  deathT: 100,
  victim: { id: "p2", name: "Mate" },
  owner: { id: "h1", name: "Healer" },
  ownerExternals: [ext()],
  ownerCC: [],
  ownerAliveAt: () => true,
  ...o,
});
/** the largest stretch of [from, deathT] the covers leave, the gate's way */
const gapOf = (covers: { fromS: number; toS: number }[], from: number, deathT: number) => {
  let cursor = from;
  let best = 0;
  for (const c of [...covers].sort((a, b) => a.fromS - b.fromS)) {
    best = Math.max(best, c.fromS - cursor);
    cursor = Math.max(cursor, c.toS);
  }
  return Math.max(best, deathT - cursor);
};

describe("漏用外援的可行性判据：门和逐段清单读同一套", () => {
  it("四类限制各带原因，裁到所问的区间", () => {
    const i = input({
      ownerBlockedFor: () => [{ atSeconds: 92, durationSeconds: 3 }],
      unaffordable: () => [{ atSeconds: 96, durationSeconds: 1 }],
      outOfReach: () => [{ atSeconds: 88, durationSeconds: 3 }],
    });
    expect(externalCoversBeforeDeath(i, i.ownerExternals[0]!, 90)).toEqual([
      { fromS: 90, toS: 91, reason: "reach" },
      { fromS: 92, toS: 95, reason: "blocked" },
      { fromS: 96, toS: 97, reason: "cost" },
    ]);
  });
  it("没有按这个外援问的受控读数时退回 ownerCC，和门一样", () => {
    const i = input({ ownerCC: [{ atSeconds: 97, durationSeconds: 10 }] });
    expect(externalCoversBeforeDeath(i, i.ownerExternals[0]!, 95)).toEqual([
      { fromS: 97, toS: 100, reason: "blocked" },
    ]);
  });
  it("门窗口内，逐段清单留下的最长空档等于门的 freeGapS", () => {
    const cases: Partial<IExternalUnusedInput>[] = [
      {},
      { ownerCC: [{ atSeconds: 96, durationSeconds: 2 }] },
      { ownerBlockedFor: () => [{ atSeconds: 95.5, durationSeconds: 1 }], unaffordable: () => [{ atSeconds: 98, durationSeconds: 0.4 }] },
      { outOfReach: () => [{ atSeconds: 95, durationSeconds: 3.2 }] },
      // a charge back inside the window
      { ownerExternals: [ext([7.5])] },
    ];
    for (const c of cases) {
      const i = input(c);
      const cd = i.ownerExternals[0]!;
      const from = i.deathT - EXTERNAL_FREE_WINDOW_S;
      const gate = givableExternalsAtDeath(i)[0];
      const gap = gapOf(externalCoversBeforeDeath(i, cd, from), from, i.deathT);
      if (gate) expect(gap).toBeCloseTo(gate.freeGapS, 9);
      else expect(gap).toBeLessThan(1.5);
    }
  });
  it("冷却未好的区间：每一段都列，不只是第一次转好之前", () => {
    // 90 s cooldown pressed at 7.5 s: back at 97.5 s
    const spans = externalNotReadySpans(ext([7.5]), 90, 100);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.atSeconds).toBe(90);
    // where `cdReadyInTimeAt` — the gate's own reading, with its allowance — first says ready
    const end = spans[0]!.atSeconds + spans[0]!.durationSeconds;
    expect(end).toBeGreaterThan(96);
    expect(end).toBeLessThan(100);
    expect(externalNotReadySpans(ext(), 90, 100)).toEqual([]);
  });
  it("射程采样的窗口默认是门的窗口，放宽只多出更早的采样", () => {
    const far = (t: number) => (t < 96 ? 60 : 10);
    const gate = externalOutOfReachSpans(100, 40, far);
    expect(externalOutOfReachSpans(100, 40, far, EXTERNAL_FREE_WINDOW_S)).toEqual(gate);
    const wide = externalOutOfReachSpans(100, 40, far, 10);
    expect(wide[0]!.atSeconds).toBe(90);
    expect(wide[wide.length - 1]!.atSeconds + wide[wide.length - 1]!.durationSeconds).toBeCloseTo(
      gate[gate.length - 1]!.atSeconds + gate[gate.length - 1]!.durationSeconds,
      9,
    );
  });
});
