/**
 * Pipeline T369 (GH #219 step 3): the ledger prices a haste-scaled cooldown
 * with the unit's logged haste rating (a floor on its haste) — official
 * conversion: 44 rating per 1 % at level 90 (GameTable CombatRatings) and the
 * secondary-stat DR curve (CurvePoint 21024).
 */
import { type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  hastePercentFromRating,
  hasteRatingOf,
  LEVEL_90_ERA_EPOCH_MS,
  ratingHasteFactorOf,
} from "../src/data/hasteRating";
import raw from "../src/data/hasteRatingGenerated.json";
import {
  earliestCooldownSecondsFor,
  pressReadyAgainAtSeconds,
  unitCooldownAvailableAt,
  unitCooldownEntry,
  unitCooldownOf,
  warpClock,
} from "../src/utils/cooldowns";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

// a 22-field block, spell haste 7th from the end (layout: T144)
const block = (haste: number) => [
  620,
  2981,
  55972,
  504,
  0,
  0,
  0,
  0,
  217,
  217,
  217,
  0,
  0,
  haste,
  haste,
  haste,
  0,
  939,
  1742,
  1742,
  1742,
  1152,
];

describe("T369 — rating → haste, official table", () => {
  it("the generated table: 44 per 1 % at level 90, curve 21024", () => {
    expect(raw.hasteRatingPerPercent).toBe(44);
    expect(raw.drCurveId).toBe(21024);
    expect(raw.drCurve[1]).toEqual([30, 30]);
  });
  it("linear to 30 %, then the curve's slopes (input axis: 40 → 39, 60 → 54)", () => {
    expect(hastePercentFromRating(44 * 10)).toBeCloseTo(10, 9);
    expect(hastePercentFromRating(44 * 30)).toBeCloseTo(30, 9);
    expect(hastePercentFromRating(44 * 40)).toBeCloseTo(39, 9);
    expect(hastePercentFromRating(44 * 45)).toBeCloseTo(43, 9);
    expect(hastePercentFromRating(44 * 60)).toBeCloseTo(54, 9);
    // T144's hand brackets read 53.0 here
    expect(hastePercentFromRating(44 * 60)).not.toBeCloseTo(53, 3);
  });
  it("reads the stat block's spell haste; another length is not read", () => {
    const u = makeUnit("p", { info: { statValues: block(880) } } as never);
    expect(hasteRatingOf(u)).toBe(880);
    expect(ratingHasteFactorOf(u)).toBeCloseTo(1.2, 9);
    const short = makeUnit("q", {
      info: { statValues: block(880).slice(1) },
    } as never);
    expect(hasteRatingOf(short)).toBeUndefined();
    expect(ratingHasteFactorOf(makeUnit("r"))).toBeUndefined();
  });
});

describe("T369 — unitCooldownOf divides a haste-scaled cooldown by the rating factor", () => {
  const unit = (spec: CombatUnitSpec, cls: CombatUnitClass, haste?: number) =>
    makeUnit("p", {
      class: cls,
      spec,
      ...(haste === undefined ? {} : { info: { statValues: block(haste) } }),
    } as never);
  it("Windwalker's Fists of Fury (aura 416 class passive): 24 s / 1.2", () => {
    const base = unitCooldownOf(
      unit(CombatUnitSpec.Monk_Windwalker, CombatUnitClass.Monk),
      "113656",
    )!;
    const hasted = unitCooldownOf(
      unit(CombatUnitSpec.Monk_Windwalker, CombatUnitClass.Monk, 880),
      "113656",
    )!;
    expect(hasted.unhastedCooldownSeconds).toBe(base.cooldownSeconds);
    expect(hasted.hasteFactor).toBeCloseTo(1.2, 9);
    expect(hasted.cooldownSeconds).toBeCloseTo(base.cooldownSeconds / 1.2, 9);
  });
  it("a cooldown no haste row covers keeps its number (Havoc's Eye Beam)", () => {
    const a = unitCooldownOf(
      unit(CombatUnitSpec.DemonHunter_Havoc, CombatUnitClass.DemonHunter),
      "198013",
    )!;
    const b = unitCooldownOf(
      unit(CombatUnitSpec.DemonHunter_Havoc, CombatUnitClass.DemonHunter, 880),
      "198013",
    )!;
    expect(b.cooldownSeconds).toBe(a.cooldownSeconds);
    expect(b.hasteFactor).toBeUndefined();
  });
  it("no stat block: the unhasted number", () => {
    const u = unit(CombatUnitSpec.Monk_Windwalker, CombatUnitClass.Monk);
    expect(unitCooldownOf(u, "113656")!.hasteFactor).toBeUndefined();
  });
});

describe("T369 — codex 85-claude-b-T369-1", () => {
  const dated = (ms: number) =>
    makeUnit("p", {
      class: CombatUnitClass.Monk,
      spec: CombatUnitSpec.Monk_Windwalker,
      info: { statValues: block(880) },
      spellCastEvents: [{ logLine: { timestamp: ms } }],
    } as never);
  it("#1 a log from before level 90 (early access 2026-02-26) reads no rating", () => {
    expect(LEVEL_90_ERA_EPOCH_MS).toBe(Date.UTC(2026, 1, 26, 23, 0, 0));
    const old = dated(Date.UTC(2025, 9, 1));
    expect(hasteRatingOf(old)).toBeUndefined();
    expect(unitCooldownOf(old, "113656")!.hasteFactor).toBeUndefined();
    const now = dated(Date.UTC(2026, 10, 1));
    expect(hasteRatingOf(now)).toBe(880);
    expect(unitCooldownOf(now, "113656")!.hasteFactor).toBeCloseTo(1.2, 9);
  });
  it("#3 a recast floor multiplies the stated cooldown it was fitted on, under the hasted one", () => {
    // Feral's Frenzied Regeneration floor ratio 0.834 (GH #115 regen #9, T573;
    // 0.8 before): 36 s stated → 30.024, printed to 0.1 s → 30, under a hasted 31
    expect(earliestCooldownSecondsFor("22842", "103", 31, 36)).toBe(30);
    // never above the hasted cooldown
    expect(earliestCooldownSecondsFor("22842", "103", 20, 36)).toBe(20);
    // without a stated one: as before
    expect(earliestCooldownSecondsFor("22842", "103", 36)).toBe(30);
  });
});

describe("Balance Frenzied Regeneration under Starlord (GH #219)", () => {
  beforeAll(ensureAnalysisData);
  const FR = "22842";
  const holder = "player-1";
  const start = Date.UTC(2026, 7, 15);
  const cast = (ms: number) => makeSpellCastEvent(FR, start + ms, holder);
  const aura = (event: LogEvent, ms: number, amount?: number, source = holder, target = holder, id = "279709") => ({
    ...makeAuraEvent(event, id, start + ms, source, target, "BUFF"),
    amount,
  });
  const setup = (
    auraEvents: ReturnType<typeof aura>[],
    { rank = 2, spec = CombatUnitSpec.Druid_Balance, spellCastEvents = [cast(54_252)] } = {},
  ) => {
    const unit = makeUnit(holder, {
      class: CombatUnitClass.Druid,
      spec,
      info: {
        statValues: block(233),
        talents: rank ? [{ id1: 88207, id2: 109840, count: rank }] : [],
        pvpTalents: [],
      },
      spellCastEvents,
      auraEvents,
    });
    const combat = { startTime: start, endTime: start + 120_000, units: { [holder]: unit } } as unknown as AtomicArenaCombat;
    return { unit, combat, entry: unitCooldownEntry(unit, combat, FR)! };
  };

  it("444d3464 r0: one stack at rank two moves the return into the replay's tolerance", () => {
    const events = [
      aura(LogEvent.SPELL_AURA_APPLIED, 63_106),
      aura(LogEvent.SPELL_AURA_REMOVED, 83_118),
    ];
    const spellCastEvents = [cast(54_252), cast(87_632)];
    const { unit, combat, entry } = setup(events, { spellCastEvents });
    const baseline = setup([], { spellCastEvents });
    expect(pressReadyAgainAtSeconds(baseline.entry, 54.252)).toBeCloseTo(88.442, 3);
    expect(pressReadyAgainAtSeconds(entry, 54.252)).toBeCloseTo(87.641, 3);
    expect(unitCooldownAvailableAt(baseline.unit, baseline.combat, FR, 87.632, { before: true })).toBe(false);
    expect(unitCooldownAvailableAt(unit, combat, FR, 87.632, { before: true })).toBe(true);
  });

  it("uses the reported dose with the logged rank, caps it at three, and returns to rating speed", () => {
    const dose = aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 64_000, 4);
    const events = [
      aura(LogEvent.SPELL_AURA_APPLIED, 60_000),
      dose,
      { ...dose },
      aura(LogEvent.SPELL_AURA_REFRESH, 64_000),
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, 66_000, 2),
      aura(LogEvent.SPELL_AURA_REMOVED, 67_000),
    ];
    const { entry } = setup(events);
    const { tau } = warpClock(entry.rateWindows ?? []);
    expect(tau(64) - tau(60)).toBeCloseTo(4.16, 8);
    expect(tau(66) - tau(64)).toBeCloseTo(2.24, 8);
    expect(tau(67) - tau(66)).toBeCloseTo(1.08, 8);
    expect(tau(68) - tau(67)).toBeCloseTo(1, 8);
    const rankOne = warpClock(setup(events, { rank: 1 }).entry.rateWindows ?? []).tau;
    expect(rankOne(66) - rankOne(64)).toBeCloseTo(2.12, 8);
  });

  it("a different caster, holder or specialization cannot start the Starlord rate", () => {
    const self = [aura(LogEvent.SPELL_AURA_APPLIED, 60_000), aura(LogEvent.SPELL_AURA_REMOVED, 65_000)];
    const feral = setup(self, { spec: CombatUnitSpec.Druid_Feral }).entry;
    expect(feral.rateWindows).toEqual(setup([], { spec: CombatUnitSpec.Druid_Feral }).entry.rateWindows);
    expect(setup(self, { rank: 0 }).entry.rateWindows).toBeUndefined();
    expect(setup([
      aura(LogEvent.SPELL_AURA_APPLIED, 58_000, undefined, "ally"),
      aura(LogEvent.SPELL_AURA_APPLIED, 59_000, undefined, holder, "ally"),
      aura(LogEvent.SPELL_AURA_REFRESH, 60_000),
      self[1]!,
    ]).entry.rateWindows).toBeUndefined();
  });

  it("a missing removal credits only the interval backed by the dose rows", () => {
    const { entry } = setup([
      aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 60_000, 2),
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, 64_000, 1),
    ]);
    expect(entry.rateWindows).toEqual([{ fromSeconds: 60, toSeconds: 64, mult: 1.08 }]);
  });

  it("Well-Honed Instincts in a Starlord window spends no charge", () => {
    const { entry } = setup([
      aura(LogEvent.SPELL_AURA_APPLIED, 60_000),
      aura(LogEvent.SPELL_AURA_APPLIED, 61_000, undefined, holder, holder, "382912"),
      aura(LogEvent.SPELL_AURA_APPLIED, 61_000, undefined, holder, holder, FR),
      aura(LogEvent.SPELL_AURA_REMOVED, 65_000),
    ]);
    expect(entry.casts.map((row) => row.timeSeconds)).toEqual([54.252]);
    expect(entry.rateWindows).toEqual([{ fromSeconds: 60, toSeconds: 65, mult: 1.04 }]);
  });
});
