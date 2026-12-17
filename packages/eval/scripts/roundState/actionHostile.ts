import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import {
  ENEMY_IMMUNITY_SAVE_AURAS,
  ENEMY_INVISIBILITY_AURAS,
} from "@gladlog/analysis/src/data/spellIdLists";
import { firstSampleAfter } from "@gladlog/analysis/src/utils/binarySearch";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import { isNoPressRow } from "@gladlog/analysis/src/utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { TOUCH_OF_KARMA_ID } from "@gladlog/analysis/src/utils/karmaFeed";
import { hasLineOfSight } from "@gladlog/analysis/src/utils/losAnalysis";
import { RUN_SPEED_YD_S } from "@gladlog/analysis/src/utils/positionSampling";
import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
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

// Direct WW melee hits in the checked archives had per-button 99th
// percentiles of 21–28 ms (up to 71 ms in the two extra groups).
// This forward matching limit is independent of reverse cast row lag.
const directImpactLimitMs = 100;

function uncertainTarget(unit: ICombatUnit, start: number, ms: number, since = ms - 1) {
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
    if (row.timestamp >= since) return true;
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

function livePoint(unit: ICombatUnit, ms: number, through = ms, requiredLine?: number) {
  const samples = ownSamples(unit);
  const i = firstSampleAfter(samples, through) - 1;
  const last = samples[i];
  if (!last || last.timestamp !== ms - 1) return;
  const { point, sampleLine } = pastPositionAt(ms, last);
  if (!point || sampleLine == null) return;
  let found = requiredLine == null;
  for (let j = i; samples[j]?.timestamp === last.timestamp; j--) {
    const row = samples[j]!;
    if (row.logLine.lineIndex === requiredLine && row.logLine.timestamp === last.timestamp)
      found = true;
    if (
      row.advancedActorPositionX !== point[0] ||
      row.advancedActorPositionY !== point[1] ||
      !(healthSample(unit, samples, j, "live", through).hpRatio ?? 0)
    )
      return;
  }
  if (!found) return;
  return { x: point[0], y: point[1], line: sampleLine };
}

/** Only the first query after a completed, real impact batch. Never
 * generalise to a later slot, or infer that Karma would have landed. */
export function buildHostileAnchor(
  combat: AtomicArenaCombat,
  actor: ICombatUnit,
  failures: readonly CastFailedEvent[] | null,
) {
  const candidates = new Map<number, typeof actor.spellCastEvents>();
  // The press identifies a past target. A later hit can give us a
  // fresh position for that unit, never the current client selection.
  const attempts: number[] = [];
  const impacts = new Map<number, typeof actor.spellCastEvents>();
  if (actor.spec === CombatUnitSpec.Monk_Windwalker) {
    for (const row of failures ?? []) {
      if (row.unitGuid === actor.id)
        attempts.push(combat.startTime + Math.round(row.tSeconds * 1000));
    }
    for (const row of actor.castStartEvents ?? []) {
      if (row.srcUnitId === actor.id) attempts.push(row.timestamp);
    }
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
      // An unavailable failure stream cannot rule out an intervening
      // attempt. Keep the immediate path, which needs no such interval.
      if (!failures) continue;
      const target = combat.units[row.destUnitId];
      if (!target?.info || target.id === actor.id) continue;
      const hits = target.damageIn;
      for (let i = firstSampleAfter(hits, row.timestamp); i < hits.length; i++) {
        const hit = hits[i]!;
        if (hit.timestamp - row.timestamp > directImpactLimitMs) break;
        if (
          hit.srcUnitId !== actor.id || hit.destUnitId !== target.id ||
          hit.spellId !== directHit.get(row.spellId) ||
          hit.logLine.event !== LogEvent.SPELL_DAMAGE ||
          hit.logLine.timestamp !== hit.timestamp ||
          hit.timestamp >= combat.endTime || hit.logLine.lineIndex == null ||
          hit.logLine.lineIndex <= row.logLine.lineIndex
        ) continue;
        const after = hit.timestamp + 1;
        const bucket = impacts.get(after) ?? [];
        bucket.push(row);
        impacts.set(after, bucket);
      }
    }
  }
  function times(id: string, fromMs: number, toMs: number) {
    if (id !== TOUCH_OF_KARMA_ID) return [];
    return [...new Set([...candidates.keys(), ...impacts.keys()])]
      .filter((ms) => ms >= fromMs && ms < toMs && (candidates.has(ms) || !!read(id, ms, ms - 1)))
      .sort((a, b) => a - b);
  }
  // Schedule from the completed impact batch alone. At evaluation
  // time an additional row in the query millisecond can veto support
  // but cannot erase the scheduled check.
  function read(id: string, ms: number, through: number): AlternativeConstraint | undefined {
    if (id !== TOUCH_OF_KARMA_ID) return;
    const immediate = candidates.get(ms);
    const rows = immediate ?? impacts.get(ms);
    if (rows?.length !== 1 || !continuousOpening(combat, through)) return;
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
    const source = openingSide(combat, actor, through),
      enemy = openingSide(combat, target, through);
    if (
      !source ||
      !enemy ||
      source.side === enemy.side ||
      uncertainTarget(target, combat.startTime, through, press.timestamp)
    )
      return;
    const origin = immediate ? undefined : livePoint(actor, press.timestamp + 1, press.timestamp, press.logLine.lineIndex);
    if (!immediate) {
      if (!origin || origin.line < press.logLine.lineIndex!) return;
      // Failure rows need not name a target. Do not interpret the
      // absence of a target ID as evidence that no switch occurred.
      if (attempts.some((t) => t >= press.timestamp && t < ms)) return;
      if ([...actor.deathRecords, ...(actor.unconsciousRecords ?? [])].some(
        (r) => r.timestamp >= press.timestamp && r.timestamp <= through,
      )) return;
      if (actor.spellCastEvents.some((p) =>
        p !== press && p.srcUnitId === actor.id && p.timestamp < ms &&
        p.timestamp >= press.timestamp - CAST_ROW_LAG_MAX_MS
      )) return;
      // Require a single impact in the visible prefix across all victims.
      // A cleave or competing direct hit cannot identify a selected enemy.
      let count = 0;
      const since = press.timestamp - CAST_ROW_LAG_MAX_MS;
      for (const unit of Object.values(combat.units)) {
        const rows = unit.damageIn;
        for (let i = firstSampleAfter(rows, since - 1); i < rows.length; i++) {
          const h = rows[i]!;
          if (h.timestamp >= ms) break;
          if (h.srcUnitId === actor.id && h.spellId === directHit.get(press.spellId))
            count++;
        }
      }
      if (count !== 1) return;
    }
    const hit = target.damageIn.find(
      (h) =>
        h.timestamp === ms - 1 &&
        h.logLine.timestamp === h.timestamp &&
        h.srcUnitId === actor.id &&
        h.destUnitId === target.id &&
        h.spellId === directHit.get(press.spellId) &&
        h.logLine.event === LogEvent.SPELL_DAMAGE &&
        h.amount < 0 &&
        !h.overkill,
    );
    if (hit?.logLine.lineIndex == null) return;
    const a = livePoint(actor, ms, through),
      b = livePoint(target, ms, through, immediate ? undefined : hit.logLine.lineIndex);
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
      reason: !immediate
        ? `Direct impact on the earlier press target in the preceding millisecond, sampled ${distance.toFixed(1)} yd with an open path. Current selection and Karma application unverified`
        : `Selected and struck a living enemy in the preceding millisecond, sampled ${distance.toFixed(1)} yd with an open path. Karma application unverified`,
      refs: [
        ...new Set([
          `${actor.id}@${ms}/${id}`,
          `hostile:${target.id}`,
          `roster-relative-line:${source.row}`,
          `opponent-relative-line:${enemy.row}:${target.id}`,
          `L${press.logLine.lineIndex}`,
          ...(origin ? [`L${origin.line}`] : []),
          `L${hit.logLine.lineIndex}`,
          `L${a.line}`,
          `L${b.line}`,
        ]),
      ],
    };
  }
  return { times, at: (id: string, ms: number) => read(id, ms, ms) };
}
