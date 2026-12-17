import { expect, it } from "vitest";

import {
  distanceBetween,
  vitalTimeline,
  withoutAbsorption,
} from "../src/utils/roundState";
import { stateFacts } from "../src/utils/stateFacts";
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

it("reads the original maximum when a conversion already made a retrospective correction", () => {
  const at = vitalTimeline({
    id: "p",
    advancedActions: [
      { ...sample(1000, 120), advancedActorLoggedMaxHp: 100, advancedActorMaxHp: 150 },
      { ...sample(1300, 121), advancedActorMaxHp: 150 },
    ],
    damageIn: [], healIn: [], absorbsIn: [], deathRecords: [],
  } as never);
  expect(at(1100, "live")).toMatchObject({ hp: null, maxHp: 100 });
  expect(at(1100, "review")).toMatchObject({ hp: 80, maxHp: 150 });
  expect(at(1300, "live")).toMatchObject({ hp: 80.7, maxHp: 150 });
});

it("confirms an over-cap sample using a witnessed grant in review only", () => {
  const samples = [
    { ...sample(1000, 80), logLine: { timestamp: 1000, lineIndex: 1 } },
    { ...sample(1100, 110), logLine: { timestamp: 1100, lineIndex: 2 } },
    {
      ...sample(1300, 110),
      advancedActorMaxHp: 130,
      logLine: { timestamp: 1300, lineIndex: 3 },
    },
  ];
  const at = (advancedActions: typeof samples, endMs?: number) => vitalTimeline({
    id: "p", advancedActions,
    damageIn: [], healIn: [], absorbsIn: [], deathRecords: [],
  } as never, endMs);
  expect(at(samples)(1200, "live")).toEqual(at(samples.slice(0, 2))(1200, "live"));
  expect(at(samples)(1200, "live")).toMatchObject({ hp: null, healthCapWitness: null });
  expect(at(samples.slice(0, 2))(1200, "review").hp).toBeNull();
  expect(at(samples, 1200)(1200, "review").hp).toBeNull();
  expect(at(samples)(1200, "review")).toMatchObject({
    hp: 84.6, maxHp: 130, healthCapWitness: { ms: 1300, line: 3 },
  });
});

it("repairs partly rescaled Bear Form samples in review with in-round evidence", () => {
  const scaled = (ms: number, hp: number, max: number, lineIndex: number) => ({
    ...sample(ms, hp),
    advancedActorMaxHp: max,
    logLine: { timestamp: ms, lineIndex },
  });
  // 7792ca1a-r2, T551. The second mid-step row still carries the old max.
  const samples = [
    scaled(17_518, 927_117, 1_100_020, 1),
    scaled(17_561, 1_066_184, 1_100_020, 2),
    scaled(17_656, 1_066_184, 1_100_020, 3),
    scaled(18_098, 1_387_069, 1_644_523, 4),
  ];
  const read = (advancedActions: typeof samples, endMs?: number) =>
    vitalTimeline({
      id: "p", advancedActions,
      damageIn: [], healIn: [], absorbsIn: [], deathRecords: [],
    } as never, endMs);

  expect(read(samples)(17_656, "live")).toEqual(read(samples.slice(0, 3))(17_656, "live"));
  expect(read(samples)(17_656, "live").hp).toBe(96.9);
  expect(read(samples, 18_097)(17_656, "review").hp).toBe(96.9);
  expect(read(samples, 18_098)(17_656, "review")).toMatchObject({
    hp: 84.3, sampleMs: 17_656, sampleLine: 3,
  });
  // The first row is 537 ms before the cap witness, outside the separate
  // 500 ms stale-max reader. Its repaired current still uses the old max.
  expect(read(samples)(17_561, "review")).toMatchObject({
    hp: 84.3, maxHp: 1_100_020, healthCapWitness: null,
  });
  const capAfter = (delayMs: number) => [
    ...samples.slice(0, 3),
    scaled(17_561 + delayMs, 1_387_069, 1_644_523, 4),
  ];
  expect(read(capAfter(1000))(17_561, "review")).toMatchObject({
    hp: 84.3, maxHp: 1_100_020, healthCapWitness: null,
  });
  expect(read(capAfter(1001))(17_561, "review")).toMatchObject({
    hp: 96.9, maxHp: 1_100_020, healthCapWitness: null,
  });
  const realGain = [...samples.slice(0, 3), scaled(18_098, 1_590_000, 1_644_523, 4)];
  expect(read(realGain)(17_656, "review").hp).toBe(96.9);
});

it("reports a missing reading as recorded death until causal life evidence appears", () => {
  const resurrection = {
    timestamp: 5000,
    destUnitId: "p",
    logLine: { event: "SPELL_RESURRECT", timestamp: 5000, lineIndex: 18 },
  };
  const at = vitalTimeline({
    id: "p",
    advancedActions: [sample(1000, 85)],
    damageIn: [], healIn: [], absorbsIn: [],
    unconsciousRecords: [{ timestamp: 3000, lineIndex: 9 }],
    deathRecords: [{ timestamp: 4000, lineIndex: 14 }],
    actionIn: [resurrection],
  } as never);
  expect(at(3500)).toMatchObject({ hp: null, healthDeath: null });
  expect(at(4000)).toMatchObject({
    hp: null,
    healthDeath: { ms: 4000, line: 14 },
  });
  expect(at(4999).healthDeath?.line).toBe(14);
  expect(at(5000)).toMatchObject({ hp: null, healthDeath: null });
});

it("uses log order for contradictory positive health at the death millisecond", () => {
  const read = (lineIndex?: number) => vitalTimeline({
    id: "p",
    advancedActions: [{
      ...sample(1000, 85),
      logLine: { timestamp: 1000, lineIndex },
    }],
    damageIn: [], healIn: [], absorbsIn: [],
    deathRecords: [{ timestamp: 1000, lineIndex: 14 }],
  } as never);
  const scope = { startMs: 0, atMs: 1000, recorderId: "q", subjectId: "p", mode: "live" } as const;
  expect(stateFacts(scope, read(13)(1000)).health).toMatchObject({
    kind: "death", event: { ms: 1000, line: 14 }, lastReading: { percent: 85 },
  });
  expect(stateFacts(scope, read(15)(1000)).health.kind).toBe("sample");
  expect(read(13)(3000).healthDeath).toEqual({ ms: 1000, line: 14 });
  expect(read(15)(3000).healthDeath).toBeNull();
  expect(read()(3000).healthDeath).toBeNull();
});

it("keeps a quiet recent estimate separate from HP and gates it causally", () => {
  const input = {
    id: "p",
    advancedActions: [sample(1000, 85), sample(1500, 80)],
    damageIn: [], healIn: [], absorbsIn: [], auraEvents: [], deathRecords: [],
  };
  const read = vitalTimeline(input as never);
  expect(read(3000)).toMatchObject({ hp: 80, hpEstimate: null });
  expect(read(3001)).toMatchObject({
    hp: null, hpEstimate: { hp: 80, ageMs: 1501 },
  });
  expect(read(3001, "review").hpEstimate).toBeNull();
  expect(read(4501).hpEstimate).toBeNull();
  const withHit = vitalTimeline({ ...input, damageIn: [event(3100, -5)] } as never);
  expect(withHit(3001).hpEstimate).toEqual(read(3001).hpEstimate);
  expect(withHit(3100).hpEstimate).toBeNull();
  const withDeath = vitalTimeline({ ...input, deathRecords: [{ timestamp: 3010 }] } as never);
  expect(withDeath(3010).hpEstimate).toBeNull();
  const capChanged = vitalTimeline({
    ...input,
    advancedActions: [sample(1000, 85), {
      ...sample(1500, 80), advancedActorLoggedMaxHp: 90,
    }],
  } as never);
  expect(capChanged(3001).hpEstimate).toBeNull();
});

it("shows a dated historical reading after a hit without substituting current HP", () => {
  const at = (resurrectionMs?: number) => vitalTimeline({
    id: "p",
    advancedActions: [sample(1000, 85), sample(1500, 80)],
    damageIn: [event(2200, -15)],
    healIn: [], absorbsIn: [], auraEvents: [], deathRecords: [],
    actionIn: resurrectionMs === undefined ? [] : [{
      timestamp: resurrectionMs,
      destUnitId: "p",
      logLine: { event: "SPELL_RESURRECT", lineIndex: 11 },
    }],
  } as never);
  expect(at()(3001)).toMatchObject({
    hp: null,
    hpEstimate: null,
    hpHistory: { hp: 80, ageMs: 1501, line: 8 },
  });
  expect(at()(11500).hpHistory?.ageMs).toBe(10000);
  expect(at()(11501).hpHistory).toBeNull();
  expect(at()(3501, "review").hpHistory).toBeNull();
  expect(at(3500)(3499).hpHistory?.hp).toBe(80);
  expect(at(3500)(3500).hpHistory).toBeNull();
});

it("separates live facts from retrospective shield and cap evidence", () => {
  const scope = { atMs: 4001, startMs: 1000, recorderId: "q", subjectId: "p", mode: "live" } as const;
  const vital = read(4001);
  const shield = {
    state: "covered" as const,
    active: ["q", "p"].map((casterId) => ({
      holderId: "p", casterId, spellId: "17", inferredEnd: true,
      logged: { fromMs: 4000, toMs: 5000 },
      coverage: [{ fromMs: 4000, toMs: 4500 }],
    })),
  };
  const live = stateFacts(scope, vital, shield);
  expect(live.health).toMatchObject({
    kind: "sample", percent: 10, sample: { line: 8, ms: 4001 },
  });
  expect(live.pressedShield).toEqual({
    level: "unknown", state: "unknown", reason: "review-only",
  });
  const review = { ...scope, mode: "review" as const };
  expect(stateFacts(review, vital).pressedShield).toHaveProperty("reason", "not-evaluated");
  expect(stateFacts(review, vital, { state: "unknown", active: [] }).pressedShield)
    .toHaveProperty("reason", "no-coverage-evidence");
  expect(stateFacts(review, vital, shield).pressedShield).toMatchObject({
    state: "covered", sources: [{ casterId: "q" }, { casterId: "p" }],
  });
  expect(() => stateFacts({ ...review, subjectId: "other" }, vital, shield)).toThrow();
  expect(() => stateFacts(review, vital, { ...shield, state: "unknown" })).toThrow();
  const badSample = stateFacts(review, { ...vital, sampleLine: -1 }, shield);
  expect(badSample.pressedShield.state).toBe("covered");
  expect(() => badSample.health).toThrow();
  expect(() => stateFacts(scope, { ...vital, sampleMs: scope.atMs + 1 }).health).toThrow();
  const corrected = { ...vital, healthCapWitness: { ms: 4100, line: 9 } };
  expect(() => stateFacts(scope, corrected).health).toThrow();
  expect(stateFacts(review, corrected).health).toHaveProperty("level", "derived");
});
