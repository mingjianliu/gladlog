import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import {
  ENEMY_IMMUNITY_SAVE_AURAS,
  ENEMY_INVISIBILITY_AURAS,
} from "@gladlog/analysis/src/data/spellIdLists";
import { firstSampleAfter } from "@gladlog/analysis/src/utils/binarySearch";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import { isNoPressRow } from "@gladlog/analysis/src/utils/castPress";
import { TOUCH_OF_KARMA_ID } from "@gladlog/analysis/src/utils/karmaFeed";
import { hasLineOfSight } from "@gladlog/analysis/src/utils/losAnalysis";
import { RUN_SPEED_YD_S } from "@gladlog/analysis/src/utils/positionSampling";
import { pastPositionAt } from "@gladlog/analysis/src/utils/replayPosition";
import {
  healthSample,
  ownSamples,
} from "@gladlog/analysis/src/utils/roundSamples";
import { spellRangeForCaster } from "@gladlog/analysis/src/utils/spellRange";
import {
  type AtomicArenaCombat,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { continuousOpening, openingSide } from "./actionOpening";
import type { AlternativeConstraint } from "./alternatives";

// 12.1.7 SpellEffect 108857 / 108867 / 118198: target 6, the
// selected enemy. For Rising Sun Kick require its 185099 hit. A copy,
// a cleave victim or a nearby unit by itself is never an anchor.
const directHit = new Map([
  ["100780", "100780"],
  ["100784", "100784"],
  ["107428", "185099"],
]);

function uncertainTarget(unit: ICombatUnit, start: number, ms: number) {
  if (
    [...unit.deathRecords, ...(unit.unconsciousRecords ?? [])].some(
      (row) => row.timestamp >= start && row.timestamp <= ms,
    )
  )
    return true;
  const active = new Set<string>();
  for (const row of unit.auraEvents) {
    const id = row.spellId;
    if (
      row.timestamp < start ||
      row.timestamp > ms ||
      row.destUnitId !== unit.id
    )
      continue;
    if (
      id !== "605" &&
      !(id in ENEMY_IMMUNITY_SAVE_AURAS) &&
      !(id in ENEMY_INVISIBILITY_AURAS) &&
      abilityProfile(id).immuneSchools === undefined
    )
      continue;
    if (row.timestamp >= ms - 1) return true;
    const key = row.srcUnitId + "/" + id;
    if (row.logLine.event === LogEvent.SPELL_AURA_REMOVED) active.delete(key);
    else if (
      row.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
      row.logLine.event === LogEvent.SPELL_AURA_REFRESH
    )
      active.add(key);
  }
  return active.size > 0;
}

function livePoint(unit: ICombatUnit, ms: number) {
  const samples = ownSamples(unit);
  const i = firstSampleAfter(samples, ms) - 1;
  const last = samples[i];
  if (!last || last.timestamp !== ms - 1) return;
  const { point, sampleLine } = pastPositionAt(ms, last);
  if (!point || sampleLine == null) return;
  for (let j = i; samples[j]?.timestamp === last.timestamp; j--) {
    const row = samples[j]!;
    if (
      row.advancedActorPositionX !== point[0] ||
      row.advancedActorPositionY !== point[1] ||
      !(healthSample(unit, samples, j, "live", ms).hpRatio ?? 0)
    )
      return;
  }
  return { x: point[0], y: point[1], line: sampleLine };
}

/** Only the first query after a completed, real targeting batch. Never
 * generalise to a later slot, or infer that Karma would have landed. */
export function buildHostileAnchor(
  combat: AtomicArenaCombat,
  actor: ICombatUnit,
) {
  const candidates = new Map<number, typeof actor.spellCastEvents>();
  if (actor.spec === CombatUnitSpec.Monk_Windwalker) {
    for (const row of actor.spellCastEvents) {
      if (
        row.srcUnitId !== actor.id ||
        row.timestamp < combat.startTime ||
        row.timestamp >= combat.endTime ||
        row.logLine.timestamp !== row.timestamp ||
        row.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        row.logLine.lineIndex == null ||
        !directHit.has(row.spellId) ||
        !isButtonPress(row.spellId)
      )
        continue;
      const at = row.timestamp + 1;
      const rows = candidates.get(at) ?? [];
      rows.push(row);
      candidates.set(at, rows);
    }
  }
  function times(id: string, fromMs: number, toMs: number) {
    if (id !== TOUCH_OF_KARMA_ID) return [];
    return [...candidates.keys()]
      .filter((ms) => ms >= fromMs && ms < toMs)
      .sort((a, b) => a - b);
  }
  function at(id: string, ms: number): AlternativeConstraint | undefined {
    if (id !== TOUCH_OF_KARMA_ID) return;
    const rows = candidates.get(ms);
    if (rows?.length !== 1 || !continuousOpening(combat, ms)) return;
    const press = rows[0]!;
    const target = combat.units[press.destUnitId];
    if (
      !target ||
      target.id === actor.id ||
      isNoPressRow(
        press,
        actor.spellCastEvents.filter((r) => r.timestamp < ms),
      )
    )
      return;
    const source = openingSide(combat, actor, ms),
      enemy = openingSide(combat, target, ms);
    if (
      !source ||
      !enemy ||
      source.side === enemy.side ||
      uncertainTarget(target, combat.startTime, ms)
    )
      return;
    const hit = target.damageIn.find(
      (h) =>
        h.timestamp === press.timestamp &&
        h.logLine.timestamp === h.timestamp &&
        h.srcUnitId === actor.id &&
        h.destUnitId === target.id &&
        h.spellId === directHit.get(press.spellId) &&
        h.logLine.event === LogEvent.SPELL_DAMAGE &&
        h.amount < 0 &&
        !h.overkill,
    );
    if (hit?.logLine.lineIndex == null) return;
    const a = livePoint(actor, ms),
      b = livePoint(target, ms);
    const range = spellRangeForCaster(null, id);
    if (
      !a ||
      !b ||
      !range ||
      hasLineOfSight(combat.startInfo.zoneId, a, b) !== true
    )
      return;
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    if (distance + (2 * RUN_SPEED_YD_S) / 1000 > range) return;
    return {
      key: "target",
      state: "supported",
      required: true,
      code: "hostile-selection",
      reason: `Selected and struck a living enemy in the preceding millisecond, sampled ${distance.toFixed(1)} yd with an open path. Karma application unverified`,
      refs: [
        ...new Set([
          `${actor.id}@${ms}/${id}`,
          `hostile:${target.id}`,
          `roster-relative-line:${source.row}`,
          `opponent-relative-line:${enemy.row}:${target.id}`,
          `L${press.logLine.lineIndex}`,
          `L${hit.logLine.lineIndex}`,
          `L${a.line}`,
          `L${b.line}`,
        ]),
      ],
    };
  }
  return { times, at };
}
