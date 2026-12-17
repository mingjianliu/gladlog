import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import {
  ENEMY_AREA_SAVE_IDS,
  ENEMY_REDIRECT_SAVE_IDS,
} from "../../data/spellIdLists";
import { reachesAlly } from "../../data/spellTargeting";
import { isAllyCopyWallId } from "../../utils/allyCopyWall";
import {
  SELF_CAST_NOOP_EXTERNAL_IDS,
  TEAM_SAVE_CD_IDS,
} from "../../utils/cooldowns";
import {
  positionPairEvidence,
  sampledPositionReadings,
} from "../../utils/losAnalysis";
import { LOS_SWEEP_GAP_MS } from "../../utils/positionSampling";
import {
  isCasterCentredSpell,
  isPlaceholderReach,
  spatialParadoxActive,
  spellRadiusForCaster,
  spellRangeForCaster,
  spellReachToAccuse,
} from "../../utils/spellRange";
import { isDeadAt } from "../../utils/unitDeath";
import type { SaveReach } from "../phraseParts";

/** The audit's position grid, independent of the candidate's eligibility. */
const REACH_SAMPLE_MS = 500;

/**
 * Evidence for a named save during an existing window (round-relative
 * seconds). Read the left endpoint, each following half-second point, and
 * the right endpoint when it falls between points. Only living-unit sample
 * pairs can support a geometry claim. Counts describe the sampled points.
 */
export function saveReachEvidence(
  owner: ICombatUnit,
  target: ICombatUnit,
  spellId: string,
  combat: Pick<AtomicArenaCombat, "startTime" | "endTime" | "startInfo">,
  fromS: number,
  toS: number,
  observe?: (ms: number, range: boolean | null, sight: boolean | null) => void,
): SaveReach | undefined {
  if (
    owner.id === target.id ||
    !Number.isFinite(fromS) ||
    !Number.isFinite(toS)
  )
    return undefined;
  if (fromS > toS || toS < 0) return undefined;
  if (isAllyCopyWallId(spellId)) return { kind: "copy" };
  if (
    ENEMY_REDIRECT_SAVE_IDS.has(spellId) ||
    SELF_CAST_NOOP_EXTERNAL_IDS.has(spellId)
  )
    return { kind: "redirect" };
  if (
    ENEMY_AREA_SAVE_IDS.has(spellId) ||
    TEAM_SAVE_CD_IDS.has(spellId) ||
    isCasterCentredSpell(spellId) ||
    spellRadiusForCaster(owner, spellId) !== null
  )
    return { kind: "area" };
  // Ally delivery plus a finite, non-area cast range is the positive evidence
  // for checking the direct path. An absent or placeholder row cannot prove it.
  if (
    !reachesAlly(spellId) ||
    isPlaceholderReach(spellId) ||
    spellRangeForCaster(owner, spellId) === null
  )
    return undefined;

  const fromMs = combat.startTime + Math.round(Math.max(0, fromS) * 1000);
  const toMs = Math.min(
    combat.endTime,
    combat.startTime + Math.round(toS * 1000),
  );
  const reachYards = spellReachToAccuse(owner, spellId);
  const zoneId = combat.startInfo?.zoneId;
  let outOfReach = 0;
  let blocked = 0;
  let missing = 0;
  let total = 0;
  for (let ms = fromMs; ms <= toMs; ms = Math.min(toMs, ms + REACH_SAMPLE_MS)) {
    if (isDeadAt(owner, ms) || isDeadAt(target, ms)) break;
    total++;
    const evidence = positionPairEvidence(
      zoneId,
      sampledPositionReadings(owner, ms, LOS_SWEEP_GAP_MS),
      sampledPositionReadings(target, ms, LOS_SWEEP_GAP_MS),
    );
    const { distance } = evidence.selected;
    if (distance === null) {
      missing++;
      observe?.(ms, null, null);
    } else {
      // Keep the static range exception at the same sampled instant.
      const outside =
        reachYards !== null &&
        distance > reachYards &&
        !spatialParadoxActive(owner, { combat, timestamp: ms });
      if (outside) outOfReach++;
      if (observe) {
        // The band between nominal range and the accusation threshold is uncertain.
        const reach = spellRangeForCaster(owner, spellId);
        const open =
          evidence.selected.lineOfSight === true &&
          evidence.raw.lineOfSight === true;
        observe(
          ms,
          outside ? false : reach !== null && distance <= reach ? true : null,
          evidence.blockedOnBoth ? false : open ? true : null,
        );
      }
      if (evidence.blockedOnBoth) blocked++;
    }
    if (ms === toMs) break;
  }
  return outOfReach || blocked || missing
    ? { kind: "samples", total, outOfReach, blocked, missing }
    : undefined;
}
