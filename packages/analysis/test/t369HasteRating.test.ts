/**
 * Pipeline T369 (GH #219 step 3): the ledger prices a haste-scaled cooldown
 * with the unit's logged haste rating (a floor on its haste) — official
 * conversion: 44 rating per 1 % at level 90 (GameTable CombatRatings) and the
 * secondary-stat DR curve (CurvePoint 21024).
 */
import { CombatUnitClass, CombatUnitSpec } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  hastePercentFromRating,
  hasteRatingOf,
  LEVEL_90_ERA_EPOCH_MS,
  ratingHasteFactorOf,
} from "../src/data/hasteRating";
import raw from "../src/data/hasteRatingGenerated.json";
import {
  earliestCooldownSecondsFor,
  unitCooldownOf,
} from "../src/utils/cooldowns";
import { makeUnit } from "./ported/testHelpers";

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
    // Feral's Frenzied Regeneration floor ratio 0.8: 36 s stated → 28.8
    expect(earliestCooldownSecondsFor("22842", "103", 30, 36)).toBe(28.8);
    // never above the hasted cooldown
    expect(earliestCooldownSecondsFor("22842", "103", 20, 36)).toBe(20);
    // without a stated one: as before
    expect(earliestCooldownSecondsFor("22842", "103", 36)).toBe(28.8);
  });
});
