import { CombatUnitPowerType, ICombatUnit } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { HP_SAMPLE_RADIUS_MS } from "../src/utils/cooldowns";
import {
  affordableAt,
  affordableWithin,
  getUnitResourceAtTimestamp,
  MANA_POWER_TYPE,
  manaReadingAt,
  resourceDeltaPct,
  statedManaCostInRound,
  unaffordableIntervals,
} from "../src/utils/resourceAt";

describe("resourceAt — getUnitResourceAtTimestamp", () => {
  const makeUnit = (advancedActions: unknown[] = []): ICombatUnit =>
    ({
      id: "Player-1234",
      name: "Healer",
      advancedActions,
    }) as unknown as ICombatUnit;

  it("returns null when unit has no advanced actions", () => {
    const unit = makeUnit([]);
    expect(getUnitResourceAtTimestamp(unit, 10_000)).toBeNull();
  });

  it("returns null when closest action belongs to a different unit", () => {
    const unit = makeUnit([
      {
        advancedActorId: "Other-Unit",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Mana, current: 200_000, max: 250_000 },
        ],
      },
    ]);
    expect(getUnitResourceAtTimestamp(unit, 10_000)).toBeNull();
  });

  it("returns null when closest action timestamp is outside maxDtMs radius", () => {
    const unit = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 + HP_SAMPLE_RADIUS_MS + 1 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Mana, current: 200_000, max: 250_000 },
        ],
      },
    ]);
    expect(getUnitResourceAtTimestamp(unit, 10_000)).toBeNull();
  });

  it("a nearer sample WITHOUT mana (Bear Form rage) does not mask a mana sample within the radius (reliability audit D2)", () => {
    const unit = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 9_600 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Mana, current: 50_000, max: 250_000 },
        ],
      },
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [{ type: 1, current: 300, max: 1000 }], // rage
      },
    ]);
    expect(getUnitResourceAtTimestamp(unit, 10_000)?.pct).toBe(20);
  });

  it("a nearer sample of ANOTHER unit does not mask this unit's own reading", () => {
    const unit = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 9_000 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Mana, current: 125_000, max: 250_000 },
        ],
      },
      {
        advancedActorId: "Other-Unit",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Mana, current: 1, max: 250_000 },
        ],
      },
    ]);
    expect(getUnitResourceAtTimestamp(unit, 10_000)?.pct).toBe(50);
  });

  it("returns null when power type is missing from sample", () => {
    const unit = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Rage, current: 50, max: 100 },
        ],
      },
    ]);
    expect(
      getUnitResourceAtTimestamp(unit, 10_000, CombatUnitPowerType.Mana),
    ).toBeNull();
  });

  it("returns null when max power is non-positive or non-finite", () => {
    const unitZeroMax = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Mana, current: 0, max: 0 },
        ],
      },
    ]);
    expect(getUnitResourceAtTimestamp(unitZeroMax, 10_000)).toBeNull();

    const unitNaN = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Mana, current: NaN, max: 250_000 },
        ],
      },
    ]);
    expect(getUnitResourceAtTimestamp(unitNaN, 10_000)).toBeNull();
  });

  it("returns correct current, max, and rounded pct when sample matches", () => {
    const unit = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_050 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 175_000, max: 250_000 },
        ],
      },
    ]);
    const reading = getUnitResourceAtTimestamp(unit, 10_000);
    expect(reading).toEqual({
      current: 175_000,
      max: 250_000,
      pct: 70,
    });
  });

  it("handles out-of-order and jittered timestamps via sorted view (N12)", () => {
    // Jittered array: [10000, 10020, 10010]
    const unitJitter = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 100_000, max: 250_000 },
        ],
      },
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_020 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 120_000, max: 250_000 },
        ],
      },
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_010 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 110_000, max: 250_000 },
        ],
      },
    ]);
    const reading = getUnitResourceAtTimestamp(unitJitter, 10_010);
    expect(reading).toEqual({
      current: 110_000,
      max: 250_000,
      pct: 44,
    });

    // Completely reversed array
    const unitReversed = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_200 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 200_000, max: 250_000 },
        ],
      },
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_100 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 150_000, max: 250_000 },
        ],
      },
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 100_000, max: 250_000 },
        ],
      },
    ]);
    expect(getUnitResourceAtTimestamp(unitReversed, 10_100)).toEqual({
      current: 150_000,
      max: 250_000,
      pct: 60,
    });
  });

  it("handles exact radius boundary vs outside radius", () => {
    const unit = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 + HP_SAMPLE_RADIUS_MS },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 150_000, max: 250_000 },
        ],
      },
    ]);
    // Exactly at HP_SAMPLE_RADIUS_MS -> valid
    expect(getUnitResourceAtTimestamp(unit, 10_000)).toEqual({
      current: 150_000,
      max: 250_000,
      pct: 60,
    });
    // At HP_SAMPLE_RADIUS_MS + 1 -> null
    expect(getUnitResourceAtTimestamp(unit, 10_000 - 1)).toBeNull();
  });

  it("handles equidistant neighbors by choosing the earlier timestamp", () => {
    const unit = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_000 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 100_000, max: 250_000 },
        ],
      },
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_020 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 200_000, max: 250_000 },
        ],
      },
    ]);
    // Query exactly halfway at 10_010 (both are 10ms away) -> picks earlier (10_000)
    expect(getUnitResourceAtTimestamp(unit, 10_010)).toEqual({
      current: 100_000,
      max: 250_000,
      pct: 40,
    });
  });

  it("skips a nearer sample that lacks mana and reads the farther mana sample within the radius", () => {
    // Nearest sample is at 10_050 (50ms away) but only has Rage.
    // Farther sample at 10_500 (500ms away) has Mana.
    // This test used to pin null (a characterisation added with the N12
    // sorted view, 2026-09-21) — that was the reliability audit D2 bug: a
    // druid in Bear Form read "no resource reading" while mana samples sat
    // inside the radius.
    const unit = makeUnit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_050 },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Rage, current: 100, max: 100 },
        ],
      },
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: 10_500 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 200_000, max: 250_000 },
        ],
      },
    ]);
    expect(getUnitResourceAtTimestamp(unit, 10_000)?.pct).toBe(80);
  });
});

describe("resourceAt — resourceDeltaPct", () => {
  const makeUnit = (
    samples: Array<{ t: number; current: number; max: number }>,
  ): ICombatUnit =>
    ({
      id: "Player-1234",
      name: "Healer",
      advancedActions: samples.map((s) => ({
        advancedActorId: "Player-1234",
        logLine: { timestamp: s.t },
        advancedActorPowers: [
          { type: CombatUnitPowerType.Mana, current: s.current, max: s.max },
        ],
      })),
    }) as unknown as ICombatUnit;

  it("returns null if either endpoint has no reading in range", () => {
    const unit = makeUnit([{ t: 10_000, current: 200_000, max: 250_000 }]);
    // 30_000 is 20s away, beyond HP_SAMPLE_RADIUS_MS
    expect(resourceDeltaPct(unit, 10_000, 30_000)).toBeNull();
    expect(resourceDeltaPct(unit, 5_000, 10_000)).toBeNull();
  });

  it("computes fromPct, toPct, and deltaPct correctly", () => {
    const unit = makeUnit([
      { t: 10_000, current: 200_000, max: 250_000 }, // 80%
      { t: 25_000, current: 150_000, max: 250_000 }, // 60%
    ]);
    const delta = resourceDeltaPct(unit, 10_000, 25_000);
    expect(delta).toEqual({
      fromPct: 80,
      toPct: 60,
      deltaPct: -20,
    });
  });
});

describe("resourceAt — manaReadingAt raw-pass fallback (reliability audit D2)", () => {
  const unit = (advancedActions: unknown[]) =>
    ({
      id: "Player-1234",
      name: "Healer",
      advancedActions,
    }) as unknown as ICombatUnit;
  const raw = (samples: Array<[number, number]>) => ({
    available: true,
    castFailed: [],
    manaSamples: samples.map(([tSeconds, mana]) => ({
      tSeconds,
      unitGuid: "Player-1234",
      mana,
      manaMax: 100_000,
    })),
  });
  const START = 1_000_000;

  it("a stored document with no power samples reads the nearest raw sample within the radius", () => {
    const r = manaReadingAt(unit([]), START + 30_000, {
      rawStreams: raw([
        [28.5, 91_000],
        [31.0, 90_000],
      ]),
      matchStartMs: START,
    });
    expect(r?.pct).toBe(90);
  });

  it("no raw sample within the radius → null (same radius as the advanced path)", () => {
    expect(
      manaReadingAt(unit([]), START + 30_000, {
        rawStreams: raw([[20, 91_000]]),
        matchStartMs: START,
      }),
    ).toBeNull();
  });

  it("a unit whose advanced samples DO carry mana never reads the raw pass", () => {
    const u = unit([
      {
        advancedActorId: "Player-1234",
        logLine: { timestamp: START + 10_000 },
        advancedActorPowers: [
          { type: MANA_POWER_TYPE, current: 50_000, max: 100_000 },
        ],
      },
    ]);
    expect(
      manaReadingAt(u, START + 30_000, {
        rawStreams: raw([[30, 10_000]]),
        matchStartMs: START,
      }),
    ).toBeNull();
    expect(manaReadingAt(u, START + 10_000)?.pct).toBe(50);
  });
});

// Triage 2026-09-29 F-H6 × res F-C3 (user ruling 2026-09-30): one
// affordability predicate. 7f67e778: Restoral 388615 costs 4.374 % of base
// mana, 250,000 = 10,935 (T17: not of the 262,500 max), while the Mistweaver
// held 1,398.
describe("resourceAt — affordableAt / affordableWithin", () => {
  const MW = "270"; // Mistweaver Monk
  const sample = (t: number, mana: number) => ({
    advancedActorId: "Player-1234",
    logLine: { timestamp: t },
    advancedActorPowers: [
      { type: CombatUnitPowerType.Mana, current: mana, max: 262_500 },
    ],
  });
  const unit = (samples: unknown[]) =>
    ({ id: "Player-1234", spec: MW, advancedActions: samples }) as never;

  it("affordableAt reads the [MANA] sampler against the official cost", () => {
    const u = unit([sample(10_000, 1_398)]);
    const r = affordableAt(u, "388615", 10_000)!;
    expect(r.affordable).toBe(false);
    expect(Math.round(r.cost)).toBe(10_935);
    expect(r.mana).toBe(1_398);
  });

  it("affordableWithin: any sample in the window that covers the cost", () => {
    const u = unit([sample(10_000, 1_398), sample(13_000, 12_000)]);
    expect(affordableWithin(u, "388615", 10_000, 12_000)).toBe(false);
    expect(affordableWithin(u, "388615", 10_000, 15_000)).toBe(true);
  });

  it("raw.txt fallback when the advanced stream carries no mana", () => {
    const u = unit([]);
    const fallback = {
      matchStartMs: 0,
      rawStreams: {
        available: true,
        castFailed: [],
        manaSamples: [
          {
            tSeconds: 10,
            unitGuid: "Player-1234",
            mana: 1_398,
            manaMax: 262_500,
          },
          {
            tSeconds: 13,
            unitGuid: "Player-1234",
            mana: 12_000,
            manaMax: 262_500,
          },
        ],
      },
    };
    expect(affordableAt(u, "388615", 12_999, fallback)?.affordable).toBe(false);
    expect(affordableAt(u, "388615", 9_999, fallback)).toBeNull();
    expect(affordableWithin(u, "388615", 10_000, 12_000, fallback)).toBe(false);
    expect(affordableWithin(u, "388615", 10_000, 15_000, fallback)).toBe(true);
  });

  it("payment uses the last equal-time row and never borrows from a later one", () => {
    const u = unit([
      sample(10_000, 12_000),
      sample(10_000, 1_398),
      sample(11_000, 12_000),
    ]);
    expect(affordableAt(u, "388615", 9_999)).toBeNull();
    expect(affordableAt(u, "388615", 10_000)?.affordable).toBe(false);
    expect(affordableAt(u, "388615", 10_999)?.affordable).toBe(false);
    expect(manaReadingAt(u, 10_999)?.current).toBe(12_000);
    expect(affordableAt(u, "388615", 11_000 + HP_SAMPLE_RADIUS_MS + 1)).toBeNull();
  });

  it("Innervate restores mana only when the tick is observed", () => {
    const u = {
      ...(unit([sample(9_000, 435), sample(11_000, 10_935)]) as object),
      auraEvents: [
        {
          spellId: "29166",
          spellName: "Innervate",
          srcUnitId: "Druid-1",
          srcUnitName: "Druid",
          destUnitId: "Player-1234",
          timestamp: 9_000,
          logLine: { event: "SPELL_AURA_APPLIED", timestamp: 9_000 },
        },
        {
          spellId: "29166",
          spellName: "Innervate",
          srcUnitId: "Druid-1",
          srcUnitName: "Druid",
          destUnitId: "Player-1234",
          timestamp: 17_000,
          logLine: { event: "SPELL_AURA_REMOVED", timestamp: 17_000 },
        },
      ],
    } as never;
    const combat = { startTime: 0, endTime: 60_000 };
    expect(affordableAt(u, "388615", 9_000, undefined, combat)?.affordable).toBe(false);
    expect(affordableWithin(u, "388615", 9_000, 10_999, undefined, combat)).toBe(false);
    expect(affordableAt(u, "388615", 10_999, undefined, combat)?.affordable).toBe(false);
    expect(affordableAt(u, "388615", 11_000, undefined, combat)?.affordable).toBe(true);
    expect(affordableWithin(u, "388615", 9_000, 11_000, undefined, combat)).toBe(true);
    expect(unaffordableIntervals(u, "388615", 9_000, 12_000, undefined, combat)).toEqual([
      { from: 9_000, to: 11_000 },
    ]);
  });

  it("unknown cost or no sample → null (no gate)", () => {
    const u = unit([sample(10_000, 1_398)]);
    expect(affordableWithin(u, "115203", 10_000, 15_000)).toBeNull(); // Fortifying Brew: no mana cost
    expect(affordableWithin(unit([]), "388615", 10_000, 15_000)).toBeNull();
    expect(affordableAt(unit([]), "388615", 10_000)).toBeNull();
  });
});

// FT F09 (2026-10-11): the cost a unit's own cast rows state. 7f67e778 — a
// Mistweaver with 262,500 max mana; Restoral's cast row says 10,935 (4.374 %
// of 250,000 base), the official percentage against the max gave 11,482.
describe("resourceAt — the cost the unit's own cast rows state", () => {
  const MW = "270";
  const ROUND = { startTime: 0, endTime: 60_000 };
  const sample = (t: number, mana: number, max = 262_500) => ({
    advancedActorId: "Player-1234",
    logLine: { timestamp: t },
    advancedActorPowers: [
      { type: CombatUnitPowerType.Mana, current: mana, max },
    ],
  });
  const cast = (
    t: number,
    spellId: string,
    powerCosts?: Array<{ type: number; cost: number }>,
    event = "SPELL_CAST_SUCCESS",
  ) => ({
    spellId,
    timestamp: t,
    logLine: { event, timestamp: t },
    ...(powerCosts ? { powerCosts } : {}),
  });
  const unit = (samples: unknown[], casts: unknown[], spec = MW) =>
    ({
      id: "Player-1234",
      spec,
      advancedActions: samples,
      spellCastEvents: casts,
      auraEvents: [],
    }) as never;
  const mana = (cost: number) => [{ type: CombatUnitPowerType.Mana, cost }];

  it("a cast of the spell in the round states its cost → that cost, not pct × max", () => {
    const u = unit(
      [sample(10_000, 11_000), sample(13_000, 10_000)],
      [cast(5_000, "388615", mana(10_935))],
    );
    const at = affordableAt(u, "388615", 10_000, undefined, ROUND)!;
    expect(at.cost).toBe(10_935);
    expect(at.affordable).toBe(true); // 11,000 ≥ 10,935; pct × max wanted 11,482
    expect(affordableAt(u, "388615", 13_000, undefined, ROUND)).toEqual({
      affordable: false,
      mana: 10_000,
      cost: 10_935,
    });
    // the window form reads the same cost
    expect(
      affordableWithin(u, "388615", 10_000, 12_000, undefined, ROUND),
    ).toBe(true);
    expect(
      affordableWithin(u, "388615", 12_500, 14_000, undefined, ROUND),
    ).toBe(false);
  });

  it("no stated cost (unpressed, a document without the field, or no round) → pct × base 250,000, not pct × max (T17)", () => {
    // 11,000 mana covers 4.374 % of 250,000 (10,935); pct × the 262,500 max
    // (11,482) called it unaffordable
    const old = unit([sample(10_000, 11_000)], [cast(5_000, "388615")]);
    const before = affordableAt(old, "388615", 10_000, undefined, ROUND)!;
    expect(Math.round(before.cost)).toBe(10_935);
    expect(before.affordable).toBe(true);
    expect(
      affordableWithin(old, "388615", 10_000, 12_000, undefined, ROUND),
    ).toBe(true);
    const withField = unit(
      [sample(10_000, 11_000)],
      [cast(5_000, "388615", mana(10_935))],
    );
    expect(Math.round(affordableAt(withField, "388615", 10_000)!.cost)).toBe(
      10_935,
    );
    expect(affordableWithin(withField, "388615", 10_000, 12_000)).toBe(true);
    // the reading's max never moves the price
    const raised = unit([sample(10_000, 11_000, 375_000)], []);
    expect(Math.round(affordableAt(raised, "388615", 10_000)!.cost)).toBe(
      10_935,
    );
    expect(
      unaffordableIntervals(raised, "388615", 10_000, 12_000, undefined, ROUND),
    ).toEqual([]);
    const short = unit([sample(10_000, 10_900, 375_000)], []);
    expect(
      unaffordableIntervals(short, "388615", 10_000, 12_000, undefined, ROUND),
    ).toEqual([{ from: 10_000, to: 12_000 }]);
  });

  it("only this spell's own casts inside the round count, and only a cost above 0", () => {
    const u = unit(
      [sample(10_000, 11_000)],
      [
        cast(-2_000, "388615", mana(10_935)), // before the round
        cast(61_000, "388615", mana(10_935)), // after it
        cast(5_000, "115151", mana(4_500)), // another spell
        cast(6_000, "388615", mana(0)), // stated free
        cast(7_000, "388615", mana(10_935), "SPELL_CAST_START"), // not a cast row
        cast(8_000, "388615", [{ type: CombatUnitPowerType.Energy, cost: 50 }]),
      ],
    );
    expect(statedManaCostInRound(u, "388615", ROUND)).toBeNull();
    // none stated in the round → the official price on base mana
    expect(
      Math.round(affordableAt(u, "388615", 10_000, undefined, ROUND)!.cost),
    ).toBe(10_935);
    expect(statedManaCostInRound(u, "115151", ROUND)).toBe(4_500);
  });

  it("the mana entry of a two-power row is read, and the highest stated cost wins", () => {
    const u = unit(
      [],
      [
        cast(1_000, "85673", [
          { type: CombatUnitPowerType.HolyPower, cost: 3 },
          { type: CombatUnitPowerType.Mana, cost: 1_500 },
        ]),
        cast(2_000, "85673", mana(1_400)),
      ],
    );
    expect(statedManaCostInRound(u, "85673", ROUND)).toBe(1_500);
  });

  it("a flat-priced spell keeps its official cost: Arcane Surge's row states what it SPENT", () => {
    // DB2: flat 1. The row of a real cast: 320,773 — all the mana there was.
    const u = unit(
      [sample(10_000, 5, 306_000)],
      [cast(5_000, "365350", mana(320_773))],
      "62",
    );
    expect(statedManaCostInRound(u, "365350", ROUND)).toBe(320_773);
    expect(affordableAt(u, "365350", 10_000, undefined, ROUND)).toEqual({
      affordable: true,
      mana: 5,
      cost: 1,
    });
  });

  it("no official cost row stays unknown — a logged cost does not create a gate", () => {
    const u = unit(
      [sample(10_000, 1_000)],
      [cast(5_000, "115203", mana(5_000))],
    );
    expect(affordableAt(u, "115203", 10_000, undefined, ROUND)).toBeNull();
    expect(
      affordableWithin(u, "115203", 10_000, 12_000, undefined, ROUND),
    ).toBeNull();
  });
});

// parser-compat stores the advanced sample and cast on separate streams.
describe("payment reads the remaining mana on the exact success row", () => {
  const caster = (cost = 10000, srcUnitId = "payer") => ({
    id: "payer", spec: "256",
    advancedActions: [{
      advancedActorId: "payer",
      advancedActorPowers: [{type: 0, current: 12000, max: 250000}],
      logLine: {event: "ADVANCED_SAMPLE", timestamp: 10000, lineIndex: 20},
    }],
    spellCastEvents: [{
      spellId: "186263", srcUnitId,
      powerCosts: [{type: 13, cost: 40}, {type: 0, cost}],
      logLine: {event: "SPELL_CAST_SUCCESS", timestamp: 10000, lineIndex: 20},
    }],
  } as unknown as ICombatUnit);
  it("cannot pay another 6500 a second after spending 10000 of 12000", () => {
    const u = caster();
    expect(affordableAt(u, "73325", 11000)).toEqual({mana: 2000, cost: 6500, affordable: false});
    expect(manaReadingAt(u, 10000)?.current).toBe(12000);
    expect(manaReadingAt(u, 10000, undefined, 3000, "payment")?.pct).toBe(1);
  });
  it("does not spend another actor's price or reuse a debit on a later same-ms sample", () => {
    expect(affordableAt(caster(10000,"other"),"73325",11000)?.mana).toBe(12000);
    const u = caster();
    const first = u.advancedActions[0]!;
    u.advancedActions.push({...first,logLine:{...first.logLine,lineIndex:21},
      advancedActorPowers:[{...first.advancedActorPowers[0]!,current:6600}]});
    expect(affordableAt(u,"73325",10000)?.mana).toBe(6600);
    // With no round quote the official 10000 caps the higher stated cost.
    expect(affordableAt(caster(17500),"73325",11000)?.mana).toBe(2000);
    const low = caster();
    low.advancedActions[0]!.advancedActorPowers![0]!.current = 8000;
    expect(affordableAt(low,"73325",11000)?.mana).toBe(0);
  });
});
