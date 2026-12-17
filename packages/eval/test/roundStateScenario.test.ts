import {
  availabilityWindow,
  checkObserved,
  pressureDelta,
} from "@gladlog/analysis/src/utils/mitigationTiming";
import { describe, expect, it } from "vitest";

const hit = (at: number, amount: number, clean = true) => ({
  at,
  amount,
  clean,
  base: 1000,
  school: 1,
  line: at,
});

describe("offline defensive timing", () => {
  it("backtests using independent unmitigated amounts and compares to no wall", () => {
    const neutral = [1, 2, 3, 4, 5].map((at) => hit(at, 800));
    const protectedHits = [11, 12, 13].map((at) => hit(at, 600));
    const excluded = hit(15, 100, false);
    expect(
      checkObserved(
        [...neutral, ...protectedHits, excluded],
        { from: 10, to: 20 },
        0.75,
      ),
    ).toMatchObject({
      n: 3,
      observed: 1800,
      predicted: 1800,
      wape: 0,
      nullWape: 1 / 3,
    });
    expect(
      checkObserved(protectedHits, { from: 10, to: 20 }, 0.75),
    ).toBeUndefined();
  });

  it("charges lost coverage and credits new coverage only on changed clean hits", () => {
    const original = { from: 10, to: 20 };
    const shifted = { from: 15, to: 25 };
    const hits = [
      hit(11, 75),
      hit(18, 100),
      hit(22, 200),
      hit(24, 500, false),
      hit(25, 200),
    ];
    const change = pressureDelta(hits, original, shifted, 0.75);
    expect(change).toMatchObject({ n: 2, unknown: 2 });
    expect(change.delta).toBeCloseTo(-25);
    expect(change.lostProtection).toBeCloseTo(25);
    expect(change.gainedProtection).toBeCloseTo(50);
    expect(change.events.map((row) => row.at)).toEqual([11, 22]);
    expect(pressureDelta(hits, original, original, 0.75)).toMatchObject({
      delta: 0,
      n: 0,
      unknown: 0,
    });
  });

  it("guards preserved subsequent casts and treats unknown first readiness separately", () => {
    expect(availabilityWindow(18, 20, undefined, undefined, 15, false)).toBe(
      "uncertain",
    );
    expect(availabilityWindow(18, 20, 5, undefined, 15, false)).toBe(
      "cooldown-conflict",
    );
    expect(availabilityWindow(22, 20, 5, 35, 15, false)).toBe(
      "cooldown-conflict",
    );
    expect(availabilityWindow(22, 20, 5, 35, 15, true)).toBe("uncertain");
    expect(availabilityWindow(22, 20, 5, 37, 15, false)).toBe("modeled");
  });
});
