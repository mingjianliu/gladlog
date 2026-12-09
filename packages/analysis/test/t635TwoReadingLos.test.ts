/**
 * Pipeline T635 (user ruling R189, 2026-12-08): the readers that read line
 * of sight on the raw sample pair alone read both readings of R70 / R72 —
 * the nearest raw samples and the interpolated points — and whichever side
 * is the assertion needs both in support. Fixture: zone 1505, the north
 * pillar between D and MID (`rawLosSweepT38.test`).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { ccReachAt } from "../src/utils/ccTargetState";
import {
  getUnitPositionAtTime,
  losBlockedOnBothReadings,
  losBlockedOnEitherReading,
  losSweepInSight,
} from "../src/utils/losAnalysis";
import { LOS_SWEEP_GAP_MS } from "../src/utils/positionSampling";
import { canReachTargetAt } from "../src/utils/rootReachability";
import { makeAdvancedAction, makeUnit } from "./ported/testHelpers";

const T0 = 1_700_000_000_000;
const ZONE = "1505";
const D = { x: -2054.5, y: 6623.5 };
const A = { x: -2044.5, y: 6615.5 };
const B = { x: -2044.5, y: 6631.5 };
const MID = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };

const unit = (id: string, rows: Array<[number, { x: number; y: number }]>) =>
  makeUnit(id, {
    advancedActions: rows.map(([ms, p]) =>
      makeAdvancedAction(T0 + ms, p.x, p.y),
    ),
  });
const still = (at: { x: number; y: number }, id = "d1") =>
  unit(
    id,
    [0, 1000, 2000, 3000, 4000].map((ms) => [ms, at]),
  );
/** in sight on both samples (A at 1 s, B at 3 s), behind the pillar on the
 * point interpolated at 2 s */
const crossing = () =>
  unit("t1", [
    [1000, A],
    [3000, B],
  ]);
/** every whole second: the nearest sample (A, 0.3 s after) is in sight, the
 * point interpolated from B (0.3 s before) to A is behind the pillar */
const weaving = () =>
  unit(
    "t3",
    [-3, -2, -1, 0, 1, 2, 3, 4, 5, 6].flatMap(
      (k): Array<[number, { x: number; y: number }]> => [
        [k * 1000 - 300, B],
        [k * 1000 + 300 - 1, A],
      ],
    ),
  );

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T635 两种读法不一致的那一瞬", () => {
  const t = T0 + 2000;
  it("夹具:原始采样看得见、插值点被挡", () => {
    expect(losBlockedOnEitherReading(ZONE, still(D), crossing(), t, 3000)).toBe(
      true,
    );
    expect(
      losBlockedOnBothReadings(ZONE, still(D), crossing(), t, 3000),
    ).not.toBe(true);
  });

  it("canReachTargetAt:两边都不成立,默认答未知;只断言「够得着」的读者答够不着", () => {
    const from = still(D);
    const p = getUnitPositionAtTime(from, t, LOS_SWEEP_GAP_MS)!;
    expect(canReachTargetAt(p, crossing(), t, ZONE, 40, true, from)).toBe(null);
    expect(
      canReachTargetAt(p, crossing(), t, ZONE, 40, true, from, "unreachable"),
    ).toBe(false);
    // melee reach still has no LoS test
    expect(canReachTargetAt(p, crossing(), t, ZONE, 40, false, from)).toBe(
      true,
    );
  });

  it("canReachTargetAt:两种读法都说挡住才是够不着,都没说挡住才是够得着", () => {
    const from = still(D);
    const p = getUnitPositionAtTime(from, t, LOS_SWEEP_GAP_MS)!;
    expect(canReachTargetAt(p, still(MID, "t2"), t, ZONE, 40, true, from)).toBe(
      false,
    );
    expect(canReachTargetAt(p, still(A, "t4"), t, ZONE, 40, true, from)).toBe(
      true,
    );
  });

  it("ccReachAt:「这个控制能落地」在任一读法说挡住时不成立", () => {
    expect(ccReachAt(still(D), crossing(), 40, ZONE, t)).toEqual({
      ok: false,
      reason: "los",
    });
    expect(ccReachAt(still(D), still(A, "t4"), 40, ZONE, t).ok).toBe(true);
  });
});

describe("T635 losSweepInSight", () => {
  it("扫到的某一秒两种读法都没说挡住:看得见", () => {
    // at 1 s and 3 s the crossing unit stands on its samples
    expect(losSweepInSight(ZONE, still(D), crossing(), T0 + 2000)).toBe(true);
  });
  it("每一秒两种读法都说挡住:被挡", () => {
    expect(losSweepInSight(ZONE, still(D), still(MID, "t2"), T0 + 2000)).toBe(
      false,
    );
  });
  it("每一秒都只有一种读法说挡住:两边都不成立", () => {
    expect(
      losBlockedOnEitherReading(ZONE, still(D), weaving(), T0 + 2000, 3000),
    ).toBe(true);
    expect(losSweepInSight(ZONE, still(D), weaving(), T0 + 2000)).toBe(
      "disputed",
    );
  });
});
