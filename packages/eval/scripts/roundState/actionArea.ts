import { ZONE_EXTERNAL_RADIUS_YD } from "@gladlog/analysis/src/analysis/candidates/death";
import {
  AURA_MASTERY_ID,
  DEVOTION_AURA_ID,
} from "@gladlog/analysis/src/utils/auraMasteryBranch";
import { RUN_SPEED_YD_S } from "@gladlog/analysis/src/utils/positionSampling";
import type { PositionSampleEvidence } from "@gladlog/analysis/src/utils/replayPosition";
import {
  isPlaceholderReach,
  spellRadiusForCaster,
  spellRangeForCaster,
} from "@gladlog/analysis/src/utils/spellRange";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import { CombatUnitSpec, type ICombatUnit } from "@gladlog/parser-compat";

import { allyHealTalent } from "./actionAllyHeal";

// 12.1.7 SpellEffect, default difficulty. Only routes with a known centre
// and friendly footprint. Do not generalise from an arbitrary DB2 radius:
// Divine Storm's 8 yd row, for instance, belongs to its hostile effect.
const HOLY_NOVA_HEAL = "281265";
const routes: ReadonlyMap<string, readonly [Centre, string, CombatUnitSpec?]> = new Map([
  // Caster area (22/30, 22/56 or 56). The radius may live on the pulse.
  [AURA_MASTERY_ID, ["caster", DEVOTION_AURA_ID]], // T213, Devotion branch only
  ["363534", ["caster", "363534"]], // Rewind 902963, not range + radius
  ["97462", ["caster", "97462"]], // Rallying Cry 104012
  ["388615", ["caster", "388615"]], // Restoral 1024408
  ["115310", ["caster", "115310"]], // Revival 129071
  // 1050419 → 1050431, only the talented ally heal, never the
  // attack radius or the self-only 407467.
  ["53385", ["caster", "403460", CombatUnitSpec.Paladin_Retribution]],
  ["132157", ["caster", HOLY_NOVA_HEAL]], // Holy Nova 709210 → 739572
  // Ascendance's immediate split heal, not the form or a Riptide proc.
  ["114052", ["caster", "294020", CombatUnitSpec.Shaman_Restoration]], // 1180294 → 762229
  ["740", ["caster", "157982"]], // Tranquility 293 → 220365
  ["64843", ["caster", "64844"]], // Divine Hymn 59162 → 59165
  ["85222", ["caster", "85222"]], // Light of Dawn 86331
  ["196718", ["caster", "196718"]], // Darkness 288808, area trigger
  // 63/31 or 132/31. A proposed centre at a teammate does not establish
  // that the server selected that teammate among the actual recipients.
  // Only the selected ally (285534). Never add the 298593 splash to reach.
  ["194509", ["unit", "194509", CombatUnitSpec.Priest_Discipline]],
  ["399491", ["unit", "399491"]], // 1046682, selected ally only
  ["48438", ["unit", "48438"]], // Wild Growth 40640
  ["1253593", ["unit", "1253593"]], // Void Shield 1259452
  // The hypothetical ground point is the sampled recipient's XY. Never
  // use the full cast range + radius as positive placement evidence.
  ["1237885", ["ground", "1238467"]], // 1235335 → 1235657
  ["98008", ["ground", "98008"]], // Spirit Link Totem 104832
  ["51052", ["ground", "51052"]], // Anti-Magic Zone 43332
  ["62618", ["ground", "62618"]], // Power Word: Barrier 56703
  ["34861", ["ground", "34861"]], // Holy Word: Sanctify 24949
]);

type Centre = "caster" | "unit" | "ground";
type Area = {
  centre: Centre;
  radius: number;
  cast: number | null;
  effect: string;
  activeTalent?: string;
  passiveTalent?: string;
};

export function areaRoute(
  unit: ICombatUnit,
  spellId: string,
): Area | undefined {
  const route = routes.get(spellId);
  if (!route) return;
  const [centre, effect, spec] = route;
  // Never let a future success row establish a range talent.
  const loadout = { ...unit, spellCastEvents: [], auraEvents: [] };
  const passiveTalent = allyHealTalent(unit.spec, spellId);
  if (spec) {
    const talents = talentsOf(loadout);
    const grant = passiveTalent ?? spellId;
    if (
      spec !== unit.spec ||
      !talents ||
      // Rank zero is an unpurchased row. The shared talent reader skips it.
      (passiveTalent && (
        !isLoadoutFullyResolved(Number(spec), talents) ||
        talents.some((t) => !t || !Number.isInteger(t.count) || t.count < 0)
      )) ||
      !choiceSelectionResolved(Number(spec), talents, grant) ||
      getPlayerTalentedSpellInfo(Number(spec), talents)?.get(grant)?.type !==
        (passiveTalent ? "passive" : "active")
    ) return;
  }
  const radius =
    spellId === "196718"
      ? darknessRadius(unit).minimum
      : spellRadiusForCaster(loadout, effect);
  if (!radius || radius <= 0) return;
  const cast =
    centre !== "caster" && !isPlaceholderReach(spellId)
      ? spellRangeForCaster(loadout, spellId)
      : null;
  if (centre !== "caster" && !cast) return;
  return {
    centre, effect, radius, cast,
    ...(passiveTalent ? { passiveTalent } : spec ? { activeTalent: spellId } : {}),
  };
}

// Cover of Darkness 357419, SpellEffect 891975, +4 yd (the 196718
// tooltip switches from 8 to 12). Missing PvP slots cannot prove absence.
export function darknessRadius(unit: ICombatUnit) {
  const base = ZONE_EXTERNAL_RADIUS_YD["196718"]!;
  const slots = unit.info?.pvpTalents;
  const held = slots?.includes("357419");
  return {
    minimum: held ? base + 4 : base,
    maximum: held || !slots ? base + 4 : base,
  };
}

/** A sufficient witness for the two sampled planar prerequisites. Movement
 * margin only withholds support near an edge. It is not a speed limit, a
 * placement decision, or evidence that a channel, pulse or heal landed. */
export function assessArea(
  area: Area,
  a: PositionSampleEvidence,
  b: PositionSampleEvidence,
  distance: number | null,
  lineOfSight: boolean | null,
) {
  if (a.state !== "fresh" || b.state !== "fresh")
    return { gap: a.state === "missing" || b.state === "missing" ? "missing-position" : "stale-position" };
  if (!a.point || !b.point || distance === null || !Number.isFinite(distance))
    return { gap: "missing-position" };
  if (a.sampleLine === null || b.sampleLine === null || a.ageMs === null || b.ageMs === null)
    return { gap: "missing-position-source" };
  // Holy Nova's friendly pulse crosses pillars. Unknown geometry can
  // still mean ambiguous height. Do not waive that or a ground cast.
  const throughObstacle = lineOfSight === false &&
    area.centre === "caster" && area.effect === HOLY_NOVA_HEAL;
  if (lineOfSight !== true && !throughObstacle)
    return { gap: lineOfSight === false ? "sampled-obstacle" : "sight-unresolved" };
  const actorMargin = (a.ageMs * RUN_SPEED_YD_S) / 1000;
  const allyMargin = (b.ageMs * RUN_SPEED_YD_S) / 1000;
  const limit = area.centre === "caster" ? area.radius : area.cast;
  if (!limit) return { gap: "unknown-cast-range" };
  if (distance > limit) return { gap: "outside-sampled-centre" };
  if (distance + actorMargin + allyMargin > limit ||
      (area.centre !== "caster" && allyMargin > area.radius))
    return { gap: "movement-margin" };
  if (area.centre === "caster") {
    return {
      code: throughObstacle ? "sampled-caster-area-through-obstacle" : "sampled-caster-area",
      reason: `Caster-centred ${area.radius} yd footprint; later movement, pulses and application unverified`,
    };
  }
  return {
    code:
      area.centre === "ground" ? "sampled-ground-area" : "sampled-ally-area",
    reason: `Proposed ${area.centre} centre at sampled ally XY within ${area.cast} yd, footprint ${area.radius} yd; placement, selection and application unverified`,
  };
}
