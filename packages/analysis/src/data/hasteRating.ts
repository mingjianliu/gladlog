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
 * gained during the round are not in it. A cooldown priced with it is the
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

import raw from "./hasteRatingGenerated.json";

/** the stat block's length this reader knows */
export const STAT_BLOCK_LENGTH = 22;
/** spell haste, counted from the end of the block */
const HASTE_SPELL_FROM_END = 7;

const TABLE = raw as unknown as {
  hasteRatingPerPercent: number;
  drCurve: [number, number][];
};

/** The unit's haste rating as logged at the round's start; undefined when
 * the stat block is absent or not the known length. */
export function hasteRatingOf(
  unit: Pick<ICombatUnit, "info"> | undefined,
): number | undefined {
  const s = unit?.info?.statValues;
  if (!s || s.length !== STAT_BLOCK_LENGTH) return undefined;
  const v = s[s.length - HASTE_SPELL_FROM_END];
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** The percent a rating buys after the diminishing curve (piecewise linear
 * on the curve's points; past the last point at the last segment's slope). */
export function hastePercentFromRating(rating: number): number {
  const x = rating / TABLE.hasteRatingPerPercent;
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

/** 1 + the haste the unit's logged rating alone gives (≥ 1); undefined
 * when the log carries no readable stat block. */
export function ratingHasteFactorOf(
  unit: Pick<ICombatUnit, "info"> | undefined,
): number | undefined {
  const r = hasteRatingOf(unit);
  return r === undefined ? undefined : 1 + hastePercentFromRating(r) / 100;
}
