/**
 * The haste a unit's logged haste rating gives (pipeline T369, GH #219 step
 * 3). COMBATANT_INFO's stat block (`CombatantInfo.statValues`, kept as logged
 * by the parser since T144) carries the rating; the conversion is official:
 * `hasteRatingGenerated.json` (genHasteRating.ts — GameTable CombatRatings at
 * level 90, 44 rating per 1 %, and DB2 CurvePoint 21024, the secondary-stat
 * diminishing curve).
 *
 * This is a FLOOR on the unit's haste, never its haste: spec passives that
 * add a percent, procs and buffs (Borrowed Time, Power Infusion …) and rating
 * gained during the round are not in it. A talent that is a flat percent
 * the whole round is the exception (`PASSIVE_HASTE_TALENTS`, T530). A cooldown priced with it is the
 * latest the spell can be back, not when it is back. Corpus check (T369,
 * 605 + 1215 raw logs): hard-cast speed over the rating-only prediction has a
 * median of 1.00–1.07 for most specs, 1.14–1.64 for some (part of that is
 * cast-time talents, which leave cooldowns alone).
 *
 * Stat block layout (T144, measured: 33,001 rows, every one 22 long): primary
 * stats first, armor last; counted from the end — armor 1, versatility 2–4,
 * mastery 5, avoidance 6, haste spell / ranged / melee 7–9. A block of
 * another length is not read.
 */
import type { ICombatUnit } from "@gladlog/parser-compat";

import { unitLogInstant } from "../utils/talents";
import raw from "./hasteRatingGenerated.json";

/**
 * The first instant a character could be above level 80: Midnight's early
 * access, 2026-02-26 15:00 PT (Blizzard, "Midnight Goes Live March 2
 * Worldwide: Early Access Goes Live February 26"). The table is the level-90
 * row; a log from before is a level-80 one, whose rating buys a percent at
 * another rate (The War Within: 660 at level 80 — codex 85-claude-b-T369-1
 * #1, an 11.2 Holy Priest's 5,290 read as 86 % here, 8 % there). Its rating
 * is not read. A log of unknown date reads as current, as the talent map
 * does (`unitLogInstant`).
 */
export const LEVEL_90_ERA_EPOCH_MS = Date.UTC(2026, 1, 26, 23, 0, 0);

/** the stat block's length this reader knows */
export const STAT_BLOCK_LENGTH = 22;
/** spell haste, counted from the end of the block */
const HASTE_SPELL_FROM_END = 7;
const MASTERY_FROM_END = 5;
const BASE_MASTERY_POINTS = 8;

const TABLE = raw as unknown as {
  hasteRatingPerPercent: number;
  masteryRatingPerPoint: number;
  drCurve: [number, number][];
};

/** The unit's haste rating as logged at the round's start; undefined when
 * the stat block is absent or not the known length. */
export function hasteRatingOf(
  unit:
    | (Pick<ICombatUnit, "info"> & Parameters<typeof unitLogInstant>[0])
    | undefined,
): number | undefined {
  const rating = statRatingOf(unit?.info?.statValues, HASTE_SPELL_FROM_END);
  if (rating === undefined || !unit) return undefined;
  const epoch = ratingLogEpochMs(unit);
  return Number.isFinite(epoch) && epoch < LEVEL_90_ERA_EPOCH_MS
    ? undefined
    : rating;
}

function statRatingOf(
  s: number[] | undefined,
  fromEnd: number,
): number | undefined {
  if (!s || s.length !== STAT_BLOCK_LENGTH) return undefined;
  const v = s[s.length - fromEnd];
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

const eraCache = new WeakMap<object, number>();
function ratingLogEpochMs(
  unit: Parameters<typeof unitLogInstant>[0],
): number {
  let v = eraCache.get(unit);
  if (v === undefined) {
    const at = unitLogInstant(unit);
    v = typeof at === "object" && at !== null ? at.statedMs : at;
    eraCache.set(unit, v);
  }
  return v;
}

/** The percent a rating buys after the diminishing curve (piecewise linear
 * on the curve's points; past the last point at the last segment's slope). */
export function hastePercentFromRating(rating: number): number {
  return diminishedSecondaryPoints(rating / TABLE.hasteRatingPerPercent);
}

function diminishedSecondaryPoints(x: number): number {
  const pts = TABLE.drCurve;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!;
    const [x1, y1] = pts[i]!;
    if (x <= x1) return y0 + ((x - x0) * (y1 - y0)) / (x1 - x0);
  }
  const [xa, ya] = pts[pts.length - 2]!;
  const [xb, yb] = pts[pts.length - 1]!;
  return yb + ((x - xb) * (yb - ya)) / (xb - xa);
}

/** Level-90 starting mastery points from the logged stat block. Baseline
 * mastery is added after diminishing the rating-derived points. */
export function masteryPointsOf(
  unit: NonNullable<Parameters<typeof hasteRatingOf>[0]>,
): number | undefined {
  const rating = statRatingOf(unit.info?.statValues, MASTERY_FROM_END);
  if (rating === undefined) return undefined;
  const epoch = ratingLogEpochMs(unit);
  if (!Number.isFinite(epoch) || epoch < LEVEL_90_ERA_EPOCH_MS) return undefined;
  return (
    BASE_MASTERY_POINTS +
    diminishedSecondaryPoints(rating / TABLE.masteryRatingPerPoint)
  );
}

/** 1 + the haste the unit's logged rating alone gives (≥ 1); undefined
 * when the log carries no readable stat block. */
export function ratingHasteFactorOf(
  unit: Parameters<typeof hasteRatingOf>[0],
): number | undefined {
  const r = hasteRatingOf(unit);
  return r === undefined ? undefined : 1 + hastePercentFromRating(r) / 100;
}

/**
 * Does the log give `unit` a haste rating? Pipeline T638, user ruling R195
 * 2026-12-08 (reverses T111 for `[PRESS]`): with a reading the line prints
 * the exact `back m:ss` the ledger holds for a haste-scaled cooldown;
 * without one it keeps `HASTE_SCALED_COOLDOWN_NOTE`. One reader for the line
 * (`timelineSections/offListPress.ts`) and its gate (scan5
 * `hasteScaledExactBack`).
 */
export function hasteRatingRead(
  unit: Parameters<typeof hasteRatingOf>[0],
): boolean {
  return ratingHasteFactorOf(unit) !== undefined;
}

/**
 * Talents that are a flat percent of haste the whole round (pipeline T530,
 * GH #234): the rating floor leaves a spec's passive percent out, and a
 * holder's haste-scaled cooldown read late by exactly that percent. Talent
 * spell id → percent, multiplied onto the rating factor
 * (`passiveHasteFactorOf`).
 *
 *  - Veteran's Eye 450987 (Monk, Shado-Pan): "Haste increased by 5%". DB2
 *    12.1.7.71319 SpellEffect 1151269 — aura 193 (all haste), base 5, PvP
 *    multiplier 1, no class mask (it is the unit's haste, not one spell's),
 *    a passive with no duration.
 *
 * Hand list: registered in curatedIdRegistry. A talent that grants haste
 * only while something is up (a stacking buff, a proc) does not belong
 * here.
 */
export const PASSIVE_HASTE_TALENTS: Readonly<Record<string, number>> = {
  "450987": 5,
};

/** The product of (1 + percent) over the `PASSIVE_HASTE_TALENTS` the unit
 * holds (`holds`: the ledger's ownership question); 1 with none. */
export function passiveHasteFactorOf(
  holds: (talentId: string) => boolean,
): number {
  let f = 1;
  for (const [talentId, pct] of Object.entries(PASSIVE_HASTE_TALENTS))
    if (holds(talentId)) f *= 1 + pct / 100;
  return f;
}
