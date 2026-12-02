/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  distanceBetween,
  distanceToNearestObstacleEdge,
  getUnitPositionAtTime,
  hasLineOfSight,
  longSpanSampleOffsetMs,
  nearestLosBreakOption,
} from "../../src/utils/losAnalysis";
import { MAX_INTERPOLATION_SPAN_MS } from "../../src/utils/positionSampling";
import { makeAdvancedAction, makeUnit } from "./testHelpers";

describe("losAnalysis — position interpolation", () => {
  it("returns null when no advanced actions exist", () => {
    const unit = makeUnit("u1");
    expect(getUnitPositionAtTime(unit as any, 1000)).toBeNull();
  });

  it("returns null when timestamp is before first action", () => {
    const unit = makeUnit("u1", {
      advancedActions: [makeAdvancedAction(2000, 10, 10)],
    });
    expect(getUnitPositionAtTime(unit as any, 1000)).toBeNull();
  });

  it("returns last position when timestamp is after last action", () => {
    const unit = makeUnit("u1", {
      advancedActions: [makeAdvancedAction(1000, 10, 10)],
    });
    expect(getUnitPositionAtTime(unit as any, 2000)).toEqual({ x: 10, y: 10 });
  });

  it("interpolates position between two actions (B65)", () => {
    const unit = makeUnit("u1", {
      advancedActions: [
        makeAdvancedAction(1000, 0, 0),
        makeAdvancedAction(2000, 10, 20),
      ],
    });
    // at t=1500, should be (5, 10)
    expect(getUnitPositionAtTime(unit as any, 1500)).toEqual({ x: 5, y: 10 });
  });

  // Position snapshots are event-driven: a unit that is idle (drinking, stealthed,
  // out of combat) produces no snapshots, and interpolating across a long gap
  // fabricates a straight-line position. maxGapMs lets callers reject those.
  describe("maxGapMs (gap-aware interpolation)", () => {
    it("returns null when the bracketing snapshots are further apart than maxGapMs", () => {
      const unit = makeUnit("u1", {
        advancedActions: [
          makeAdvancedAction(1000, 0, 0),
          makeAdvancedAction(31_000, 10, 20),
        ],
      });
      expect(getUnitPositionAtTime(unit as any, 15_000, 10_000)).toBeNull();
    });

    it("still interpolates when the gap is within maxGapMs", () => {
      const unit = makeUnit("u1", {
        advancedActions: [
          makeAdvancedAction(1000, 0, 0),
          makeAdvancedAction(2000, 10, 20),
        ],
      });
      expect(getUnitPositionAtTime(unit as any, 1500, 10_000)).toEqual({
        x: 5,
        y: 10,
      });
    });

    it("returns null after the last snapshot once maxGapMs has elapsed", () => {
      const unit = makeUnit("u1", {
        advancedActions: [makeAdvancedAction(1000, 10, 10)],
      });
      expect(getUnitPositionAtTime(unit as any, 20_000, 10_000)).toBeNull();
      // within the gap the last-known position is still usable
      expect(getUnitPositionAtTime(unit as any, 5_000, 10_000)).toEqual({
        x: 10,
        y: 10,
      });
    });

    // T280 (12.1.5 audit 16-6cc00636 D2): a stealthed rogue logged no
    // position between 1.080 s and 8.266 s; its Sap at 7.057 s is 1.2 s from
    // the later sample, and the straight line across the 7.2 s span put it
    // 33.7 yd from the paladin it sapped (a ~10 yd control).
    it("reads the nearer sample across a span wider than MAX_INTERPOLATION_SPAN_MS (T280)", () => {
      const rogue = makeUnit("rogue", {
        advancedActions: [
          makeAdvancedAction(1080, 631.75, 630.43),
          makeAdvancedAction(8266, 548.99, 621.4),
        ],
      });
      expect(MAX_INTERPOLATION_SPAN_MS).toBe(3000);
      expect(getUnitPositionAtTime(rogue as any, 7057, 1500)).toEqual({
        x: 548.99,
        y: 621.4,
      });
      expect(getUnitPositionAtTime(rogue as any, 1500, 1500)).toEqual({
        x: 631.75,
        y: 630.43,
      });
      // the guard still refuses the middle
      expect(getUnitPositionAtTime(rogue as any, 4500, 1500)).toBeNull();
      expect(longSpanSampleOffsetMs(rogue as any, 7057)).toBe(1209);
      expect(longSpanSampleOffsetMs(rogue as any, 2000)).toBe(-920);
      expect(longSpanSampleOffsetMs(rogue as any, 8266)).toBe(0);
      expect(longSpanSampleOffsetMs(rogue as any, 9000)).toBe(0);
      // the legacy (unguarded) reading still interpolates
      const legacy = getUnitPositionAtTime(rogue as any, 7057)!;
      expect(legacy.x).toBeCloseTo(562.92, 1);
    });

    // codex 85-tk-L3-T280-1b #3: the age reads the reader's own bracket
    it("longSpanSampleOffsetMs reads the bracket getUnitPositionAtTime reads (out-of-order stream)", () => {
      const unit = makeUnit("u1", {
        advancedActions: [
          makeAdvancedAction(0, 0, 0),
          makeAdvancedAction(12_000, 10, 0),
          makeAdvancedAction(7000, 5, 5),
        ],
      });
      expect(getUnitPositionAtTime(unit as any, 7000, 1500)).toEqual({
        x: 5,
        y: 5,
      });
      expect(longSpanSampleOffsetMs(unit as any, 7000)).toBe(0);
    });

    it("interpolates near either edge of a span no wider than MAX_INTERPOLATION_SPAN_MS", () => {
      const unit = makeUnit("u1", {
        advancedActions: [
          makeAdvancedAction(1000, 0, 0),
          makeAdvancedAction(4000, 30, 0),
        ],
      });
      expect(getUnitPositionAtTime(unit as any, 1300, 1500)).toEqual({
        x: 3,
        y: 0,
      });
      expect(longSpanSampleOffsetMs(unit as any, 1300)).toBe(0);
      const wider = makeUnit("u2", {
        advancedActions: [
          makeAdvancedAction(1000, 0, 0),
          makeAdvancedAction(4001, 30, 0),
        ],
      });
      expect(getUnitPositionAtTime(wider as any, 1300, 1500)).toEqual({
        x: 0,
        y: 0,
      });
      // a tie goes to the earlier sample, as the raw nearest-sample read
      expect(getUnitPositionAtTime(wider as any, 2500.5, 3000)).toEqual({
        x: 0,
        y: 0,
      });
    });

    // positioningScan's TRAINED gate (3000 ms) relies on reading every
    // instant the producer (1500 ms) reads, at the same point
    it("a looser guard reads every instant a stricter one does, at the same point", () => {
      const unit = makeUnit("u1", {
        advancedActions: [
          makeAdvancedAction(0, 0, 0),
          makeAdvancedAction(2500, 10, 5),
          makeAdvancedAction(9000, 40, 40),
          makeAdvancedAction(11_000, 42, 30),
          makeAdvancedAction(16_500, 0, 0),
        ],
      });
      let both = 0;
      for (let t = 0; t <= 18_000; t += 50) {
        const strict = getUnitPositionAtTime(unit as any, t, 1500);
        const loose = getUnitPositionAtTime(unit as any, t, 3000);
        if (strict) {
          both++;
          expect(loose).toEqual(strict);
        }
      }
      expect(both).toBeGreaterThan(100);
    });

    it("preserves legacy behavior when maxGapMs is omitted", () => {
      const unit = makeUnit("u1", {
        advancedActions: [
          makeAdvancedAction(1000, 0, 0),
          makeAdvancedAction(61_000, 10, 20),
        ],
      });
      expect(getUnitPositionAtTime(unit as any, 31_000)).toEqual({
        x: 5,
        y: 10,
      });
    });
  });
});

describe("losAnalysis — geometry logic", () => {
  const NAGRAND_1505 = "1505";

  it("returns null for unknown zones", () => {
    expect(hasLineOfSight("999", { x: 0, y: 0 }, { x: 10, y: 0 })).toBeNull();
  });

  it("returns true when no obstacles block the line", () => {
    // Nagrand north pillar is at (-2043, 6621). Line from (-2000, 6600) to (-2000, 6700) is safe.
    expect(
      hasLineOfSight(
        NAGRAND_1505,
        { x: -2000, y: 6600 },
        { x: -2000, y: 6700 },
      ),
    ).toBe(true);
  });

  it("returns false when blocked by a circular pillar (B66)", () => {
    // Nagrand north pillar: cx=-2043.6, cy=6621.5, r=2.5
    const p1 = { x: -2050, y: 6621.5 };
    const p2 = { x: -2035, y: 6621.5 };
    expect(hasLineOfSight(NAGRAND_1505, p1, p2)).toBe(false);
  });

  it("near-range exemption: two units within 8yd are never LoS-blocked (position-sweep fix)", () => {
    // Straddling the Nagrand north pillar center but only 6yd apart — no arena
    // pillar fully separates two units that close; approximate geometry that
    // claims otherwise is wrong (100-game sweep: 142 landed CCs marked blocked,
    // clustered on minimap-derived maps, many at <6yd).
    const p1 = { x: -2046, y: 6621.5 };
    const p2 = { x: -2040, y: 6621.5 };
    expect(hasLineOfSight(NAGRAND_1505, p1, p2)).toBe(true);
  });

  it("returns false when blocked by a polygon obstacle (B67)", () => {
    // Lordaeron (1672) central tomb: [1276-1295, 1659-1672]
    const p1 = { x: 1285, y: 1650 };
    const p2 = { x: 1285, y: 1680 };
    expect(hasLineOfSight("572", p1, p2)).toBe(false);
  });

  it("detects when one point is inside a polygon", () => {
    // Blade's Edge central spine x[2755..2804] y[5982..6011] — a plain
    // (non-walkable) obstacle. Lordaeron's tomb used to be the example; it is
    // `elevated` since GH #83, so a point inside it stands on top.
    const inside = { x: 2780, y: 5995 };
    const outside = { x: 2780, y: 5970 };
    expect(hasLineOfSight("1672", inside, outside)).toBe(false);
  });
});

describe("losAnalysis — distance helper", () => {
  it("computes Euclidean distance (B68)", () => {
    expect(distanceBetween({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
});

describe("losAnalysis — distanceToNearestObstacleEdge", () => {
  it("returns distance to a circle edge (Nagrand north pillar r=4 @-2044.5,6623.5)", () => {
    const d = distanceToNearestObstacleEdge("1505", { x: -2044.5, y: 6613.5 });
    expect(d).toBeCloseTo(6, 1); // 10 from center, minus r=4
  });

  it("returns 0 when inside an obstacle", () => {
    expect(
      distanceToNearestObstacleEdge("1505", { x: -2044.5, y: 6623.5 }),
    ).toBe(0);
  });

  it("returns distance to the nearest polygon edge (Lordaeron tomb x[1276..1295] y[1659..1672])", () => {
    const d = distanceToNearestObstacleEdge("572", { x: 1285, y: 1650 });
    expect(d).toBeCloseTo(9, 1); // 9 units north of the tomb's y=1659 edge
  });

  it("returns null for unmapped zones", () => {
    expect(distanceToNearestObstacleEdge("999999", { x: 0, y: 0 })).toBeNull();
  });
});

describe("losAnalysis — segmentIntersectsPolygon corner cases", () => {
  it("covers segment completely inside polygon (line 108)", () => {
    // Blade's Edge central spine x[2755..2804] y[5982..6011], a plain
    // obstacle (Lordaeron's tomb is walkable since GH #83 — two players on it
    // see each other). 40 yd apart, both inside.
    const p1 = { x: 2760, y: 5995 };
    const p2 = { x: 2800, y: 5995 };
    expect(hasLineOfSight("1672", p1, p2)).toBe(false);
  });
});

describe("losAnalysis — distanceToNearestObstacleEdge inside polygon", () => {
  it("returns 0 when a point is inside a polygon obstacle (line 225)", () => {
    const d = distanceToNearestObstacleEdge("572", { x: 1285, y: 1665 });
    expect(d).toBe(0);
  });
});

describe("nearestLosBreakOption", () => {
  const NAGRAND_1505 = "1505";
  const LORDAERON_572 = "572";

  it("returns nearest reposition spot against a circle obstacle", () => {
    const healerPos = { x: -2050, y: 6621.5 };
    const enemies = [{ name: "M1", pos: { x: -2035, y: 6621.5 } }];
    // Nagrand north pillar center is at (-2043.6, 6621.5), r=2.5
    const opt = nearestLosBreakOption(NAGRAND_1505, healerPos, enemies as any);
    expect(opt).not.toBeNull();
    expect(opt?.blocksEnemyName).toBe("M1");
    expect(opt?.repositionYards).toBeCloseTo(3.26, 1);
  });

  it("returns nearest reposition spot against a polygon obstacle (covers lines 281-285)", () => {
    const healerPos = { x: 1285.5, y: 1650 };
    const enemies = [{ name: "M1", pos: { x: 1285.5, y: 1680 } }];
    const opt = nearestLosBreakOption(LORDAERON_572, healerPos, enemies as any);
    expect(opt).not.toBeNull();
    expect(opt?.blocksEnemyName).toBe("M1");
  });
});

// GH #83 (2026-09-23): geometry fixed against the game's own verdicts
// (losGroundTruthScan.ts — successful heals = not blocked, 2v2 "not in line
// of sight" failures = blocked).
describe("losAnalysis — Ruins of Lordaeron tomb is walkable, height unknown (elevated)", () => {
  it("a line across the tomb with an end inside its outline is unknown", () => {
    expect(
      hasLineOfSight("572", { x: 1285, y: 1665 }, { x: 1285, y: 1650 }),
    ).toBeNull();
    expect(
      hasLineOfSight("572", { x: 1279, y: 1665 }, { x: 1292, y: 1665 }),
    ).toBeNull();
  });
  it("two players on the ground on opposite sides are still blocked", () => {
    expect(
      hasLineOfSight("572", { x: 1285, y: 1650 }, { x: 1285, y: 1680 }),
    ).toBe(false);
  });
  it("another obstacle still blocks outright", () => {
    // from inside the tomb outline, through the small west pillar x[1314..1317] y[1675..1679]
    expect(
      hasLineOfSight("572", { x: 1293, y: 1670 }, { x: 1325, y: 1682 }),
    ).toBe(false);
  });
});

describe("losAnalysis — Dalaran Sewers pillars are diamonds", () => {
  it("a line across the old square's corner is clear", () => {
    // the old square x[1305..1312] y[771..778]; its NE corner (1312,771) is outside the diamond
    expect(
      hasLineOfSight("617", { x: 1300, y: 766 }, { x: 1316, y: 774 }),
    ).toBe(true);
  });
  it("a line through the diamond centre is blocked", () => {
    expect(
      hasLineOfSight("617", { x: 1298, y: 775 }, { x: 1319, y: 775 }),
    ).toBe(false);
  });
});
