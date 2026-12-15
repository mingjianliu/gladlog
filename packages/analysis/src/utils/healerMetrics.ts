import {
  CombatUnitType,
  IArenaMatch,
  type IHpEvent,
  IShuffleRound,
  LogEvent,
} from "@gladlog/parser-compat";

import { isNotMajorDefensive } from "../data/abilityProfile";
import { isNoWallPress } from "./auraMasteryBranch";
import { isControlCast } from "./castMissRows";
import { isCompanionCastRow } from "./castPress";
import {
  analyzePlayerCCAndTrinket,
  CC_AVOIDANCE_FACT_ONLY_IDS,
  type IPlayerCCTrinketSummary,
} from "./ccTrinketAnalysis";
import {
  annotateDefensiveTimings,
  detectOverlappedDefensives,
  extractMajorCooldowns,
  IMajorCooldownInfo,
  isPassiveProcCast,
  MAJOR_DEFENSIVE_IDS,
} from "./cooldowns";
import { reconstructEnemyCDTimeline } from "./enemyCDs";
import { detectHealingGaps } from "./healingGaps";
import { deferredTickIdOfRow, isDeferralAbsorb } from "./incomingPressure";
import { overgrowthBundleRowsOf } from "./overgrowthBundle";
import { medianFinite } from "./stats";

// The median goes through the shared predicate -- do not sort locally here;
// see the NaN sort-pollution note in stats.ts.
const median = medianFinite;

export function computeCDResponseLatency(
  annotatedCooldowns: IMajorCooldownInfo[],
  burstWindows: Array<{ fromSeconds: number; toSeconds: number }>,
  matchStartMs: number,
): { latencyMsMedian: number | null; answered: number; windows: number } {
  const answeredLatencies: Array<number | null> = burstWindows.map((w) => {
    const windowStartMs = w.fromSeconds * 1000 + matchStartMs;
    const windowEndMs = w.toSeconds * 1000 + matchStartMs;
    let best: number | null = null;
    for (const cd of annotatedCooldowns) {
      for (const cast of cd.casts) {
        if (cast.timingLabel !== "Optimal" && cast.timingLabel !== "Reactive")
          continue;
        const castMs = cast.timeSeconds * 1000 + matchStartMs;
        if (castMs >= windowStartMs && castMs <= windowEndMs + 8000) {
          const latency = castMs - windowStartMs;
          if (latency >= 0 && (best === null || latency < best)) best = latency;
        }
      }
    }
    return best;
  });
  const hit = answeredLatencies.filter((x): x is number => x !== null);
  return {
    latencyMsMedian: hit.length ? median(hit) : null,
    answered: hit.length,
    windows: burstWindows.length,
  };
}

export interface IHealerMetrics {
  offensiveIndex: number;
  ccDensity: number;
  reactionLatency: number | null;
  burstResponseCoverage: { answered: number; windows: number };
  defensiveOverlapRatio: number;
  effectiveCastRatio: number;
  ccAvoidanceRate: number;
  /** Total seconds / count of healing gaps (#10 T3; detectHealingGaps is the
   * single source, sharing the same detector as keyMoments' heal-gap
   * moments). */
  healingGapSeconds: number;
  healingGapCount: number;
  ccAvoidedCount: number;
  ccLandedCount: number;
}

/**
 * The controls the player avoided, for `ccAvoidanceRate`: the `[CC
 * AVOIDED?]` instances whose avoidance is the player's own doing. An aura in
 * `CC_AVOIDANCE_FACT_ONLY_IDS` (the enemy's own Freezing Trap / Imprison /
 * Time Stop on them, a talent's proc) names an IMMUNE row's cause on the
 * line but is no avoidance of the player's — b9b3950 said "no avoided count
 * moves" for these, while the rate still counted them (weekly review
 * 2026-10-24).
 */
export function playerAvoidedCcCount(
  summary: Pick<IPlayerCCTrinketSummary, "ccAvoidedInstances">,
): number {
  return summary.ccAvoidedInstances.filter(
    (a) => !CC_AVOIDANCE_FACT_ONLY_IDS.has(a.avoidanceSpellId),
  ).length;
}

export function computeHealerMetrics(
  combat: IArenaMatch | IShuffleRound,
  playerName: string,
): IHealerMetrics {
  const allUnits = Object.values(combat.units) as any[];
  const healerUnit = allUnits.find(
    (u) => u.name === playerName && u.type === CombatUnitType.Player,
  );
  if (!healerUnit)
    throw new Error(`Healer unit ${playerName} not found in combat.`);

  // A deferral shield's delayed damage landing on its own holder
  // (`isDeferredTickId`: Stagger 124255, Stretch Time 413924, …) is damage
  // the healer took, not offense — the one predicate the denominator's
  // `isDeferralAbsorb` drop reads the other side of (claude-review T589-1
  // P2-1: keyed on Stagger alone, a Preservation Evoker's own Stretch Time
  // ticks still counted as its damage). A tick a shield ate is its absorb
  // row (`deferredTickIdOfRow`; claude-review T589-2 P2: Time Dilation
  // 361029 absorbed by 209426)
  const totalDamageOut = healerUnit.damageOut.reduce(
    (sum: number, a: IHpEvent) =>
      deferredTickIdOfRow(a) !== undefined &&
      a.srcUnitId === healerUnit.id &&
      a.destUnitId === healerUnit.id
        ? sum
        : sum + Math.abs(a.effectiveAmount),
    0,
  );
  // Heal contribution uses the compat-computed effectiveAmount (amount minus
  // overheal, and already zeroed for pet-targeted heals). The old fork decoded
  // this from raw parameters[30]/[32]; gladlog's parser decodes heals
  // positionally and Blizzard periodically adds advanced-log fields, so
  // hardcoded absolute indices silently point at the wrong columns on a format
  // shift — the exact scenario this once-per-patch offline tool runs in.
  // amount - overheal === effectiveAmount, so the fallback is equivalent today
  // and robust to drift. absorbsOut carries absorbedAmount, not effectiveAmount.
  // A deferral shield's absorb row (`isDeferralAbsorb`: Time Dilation, Stagger,
  // …) only delayed the hit, so it is no healing (pipeline T313).
  const totalHealOut =
    healerUnit.healOut.reduce(
      (sum: number, a: any) => sum + Math.abs(a.effectiveAmount),
      0,
    ) +
    healerUnit.absorbsOut.reduce(
      (sum: number, a: any) =>
        isDeferralAbsorb(a) ? sum : sum + Math.abs(a.absorbedAmount),
      0,
    );
  const offensiveIndex = totalHealOut > 0 ? totalDamageOut / totalHealOut : 0;

  const ccCasts = healerUnit.spellCastEvents.filter(
    (e: any) =>
      e.logLine.event === "SPELL_CAST_SUCCESS" &&
      isControlCast(String(e.spellId)),
  );
  const durationSeconds = (combat.endTime - combat.startTime) / 1000;
  const ccDensity =
    durationSeconds > 0 ? (ccCasts.length / durationSeconds) * 60 : 0;

  const friends = allUnits.filter(
    (u) =>
      u.type === CombatUnitType.Player && u.reaction === healerUnit.reaction,
  );
  const enemies = allUnits.filter(
    (u) =>
      u.type === CombatUnitType.Player && u.reaction !== healerUnit.reaction,
  );
  const enemyCDTimeline = reconstructEnemyCDTimeline(
    enemies,
    combat as any,
    healerUnit,
    friends,
  );
  const cooldowns = extractMajorCooldowns(healerUnit, combat as any);
  const annotated = annotateDefensiveTimings(
    cooldowns,
    healerUnit,
    combat as any,
    enemyCDTimeline as any,
  );
  const lat = computeCDResponseLatency(
    annotated,
    (enemyCDTimeline as any).alignedBurstWindows,
    combat.startTime,
  );
  const reactionLatency =
    lat.latencyMsMedian !== null ? lat.latencyMsMedian / 1000 : null;
  const burstResponseCoverage = {
    answered: lat.answered,
    windows: lat.windows,
  };

  const overlaps = detectOverlappedDefensives(friends, combat as any);
  const myOverlapCount = overlaps.filter(
    (o: any) =>
      o.firstCasterName === playerName || o.secondCasterName === playerName,
  ).length;
  const myTotalDefensives = healerUnit.spellCastEvents.filter(
    (e: any) =>
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      MAJOR_DEFENSIVE_IDS.has(String(e.spellId)) &&
      // the overlap count leaves the heals out (fact9 D17); so does its
      // denominator (codex 20-F24-08 #3)
      !isNotMajorDefensive(String(e.spellId)) &&
      // …and an Aura Mastery press that was no wall at any moment, as the
      // overlap count does (`isNoWallPress`; 80-PIPE-170c-B156)
      !isNoWallPress(String(e.spellId), healerUnit, e.logLine.timestamp),
  ).length;
  const defensiveOverlapRatio = myOverlapCount / (myTotalDefensives + 1);

  const enemyPlayerIds = new Set(enemies.map((u: any) => u.id));
  const enemyPets = Object.values(combat.units ?? {}).filter(
    (u: any) => u.ownerId && enemyPlayerIds.has(u.ownerId),
  ) as any[];
  const ccTrinketSummary = analyzePlayerCCAndTrinket(
    healerUnit,
    enemies,
    combat as any,
    enemyPets,
  );
  // GH #108: passive procs are not casts the healer landed; GH #188: nor
  // the companion row of another press (Germination's 774); T674: nor an
  // Overgrowth bundle's Rejuvenation row
  const bundleRows = overgrowthBundleRowsOf(
    healerUnit,
    healerUnit.spellCastEvents,
  );
  const successCasts = healerUnit.spellCastEvents.filter(
    (e: any) =>
      e.logLine.event === "SPELL_CAST_SUCCESS" &&
      !isPassiveProcCast(e) &&
      !isCompanionCastRow(e, healerUnit.spellCastEvents) &&
      !bundleRows.has(e),
  ).length;
  const interuptsOnMe = ccTrinketSummary.interruptInstances.length;
  const effectiveCastRatio = successCasts / (successCasts + interuptsOnMe + 1);

  const avoidedCount = playerAvoidedCcCount(ccTrinketSummary);
  const successfulCCCount = ccTrinketSummary.ccInstances.length;
  const ccAvoidanceRate = avoidedCount / (avoidedCount + successfulCCCount + 1);

  // Healing gaps (#10 T3): the same detector (detectHealingGaps) as
  // keyMoments' heal-gap moments -- do not invent a second "gap" judgment
  // here.
  const healingGaps = detectHealingGaps(
    healerUnit,
    friends,
    enemies,
    combat as any,
  );
  const healingGapSeconds = healingGaps.reduce(
    (sum, g) => sum + g.durationSeconds,
    0,
  );
  const healingGapCount = healingGaps.length;

  return {
    offensiveIndex,
    ccDensity,
    reactionLatency,
    burstResponseCoverage,
    defensiveOverlapRatio,
    effectiveCastRatio,
    ccAvoidanceRate,
    healingGapSeconds,
    healingGapCount,
    ccAvoidedCount: avoidedCount,
    ccLandedCount: successfulCCCount,
  };
}
