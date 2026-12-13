import { expect, it } from "vitest";

import {
  distanceBetween,
  vitalTimeline,
  withoutAbsorption,
} from "../src/utils/roundState";
const sample = (timestamp: number, hp: number) => ({
  timestamp,
  advancedActorId: "p",
  advancedActorCurrentHp: hp,
  advancedActorMaxHp: 100,
  advancedActorPositionX: 3,
  advancedActorPositionY: 4,
  advancedActorPowers: [{ current: 1, max: 2, type: 0 }],
  logLine: { timestamp, lineIndex: 8 },
});
const event = (timestamp: number, effectiveAmount: number) => ({
  timestamp,
  effectiveAmount,
});
const read = vitalTimeline({
  id: "p",
  advancedActions: [sample(4001, 10), sample(3500, 80)],
  damageIn: [event(1000, -60), event(4000, -12), event(4001, -70)],
  healIn: [event(3000, 8)],
  absorbsIn: [{ timestamp: 3800, absorbedAmount: 20 }],
  deathRecords: [{ timestamp: 5000 }],
} as never);
it("preserves signed HP conventions, causal samples and (t-3s,t] windows", () => {
  expect(read(4000)).toMatchObject({
    hp: 80,
    damage: 12,
    heal: 8,
    absorb: 20,
    dead: false,
    sampleLine: 8,
  });
  expect(read(4001)).toMatchObject({ hp: 10, damage: 82 });
  expect(read(5000).dead).toBe(true);
  expect(withoutAbsorption(read(4000)).extraPressurePct).toBe(20);
});
it("keeps stale samples and unobservable pressure unknown", () => {
  expect(read(3499).hp).toBeNull();
  expect(read(8000)).toMatchObject({
    hp: null,
    pos: null,
    powers: [],
    sampleMs: 4001,
  });
  expect(distanceBetween(read(4000), { pos: [0, 0] })).toBe(5);
  expect(distanceBetween(read(4000), read(8000))).toBeNull();
  expect(withoutAbsorption(read(8000)).extraPressurePct).toBeNull();
});

it("distinguishes very low positive health from a zero sample", () => {
  const at = vitalTimeline({
    id: "p",
    advancedActions: [sample(1000, 0.04), sample(1100, 0)],
    damageIn: [],
    healIn: [],
    absorbsIn: [],
    deathRecords: [],
  } as never);
  expect(at(1000).hp).toBe(0.04);
  expect(at(1100).hp).toBe(0);
});
