import { type ParsedLine, parseLine, swingLandedTwins } from "@gladlog/parser";
import {
  type AtomicArenaCombat,
  CombatUnitSpec,
  CombatUnitType,
  getUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { arenaObstacles } from "../data/arenaGeometry";
import { PAID_HOSTILE_MELEE } from "../data/hostileMelee";
import {
  ENEMY_IMMUNITY_SAVE_AURAS,
  ENEMY_INVISIBILITY_AURAS,
} from "../data/spellIdLists";
import { firstSampleAfter } from "../utils/binarySearch";
import { isButtonPress } from "../utils/castCommitSpans";
import { isNoPressRow } from "../utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "../utils/castRowLag";
import {
  ALLY_PULL_IDS,
  DEATH_GRIP_ID,
  DISPLACEMENT_EVIDENCE_IDS,
} from "../utils/castStopEvidence";
import { isControlledPlayerFlags } from "../utils/charmedPlayer";
import { TOUCH_OF_KARMA_ID } from "../utils/karmaFeed";
import { hasLineOfSight, obstacleBlocksSegment } from "../utils/losAnalysis";
import { RUN_SPEED_YD_S } from "../utils/positionSampling";
import type { CastFailedEvent } from "../utils/rawStreams";
import { pastPositionAt } from "../utils/replayPosition";
import {
  healthSample,
  ownSamples,
} from "../utils/roundSamples";
import { ccMechanicOf, CHARMED_MECHANIC } from "../utils/spellMechanics";
import { spellRangeForCaster } from "../utils/spellRange";
import { continuousOpening, openingSide } from "./actionOpening";
import type { AlternativeConstraint } from "./alternatives";

// 12.1.7 SpellEffect 108857 / 108867 / 118198: target 6, the
// selected enemy. For Rising Sun Kick require its 185099 hit. A copy,
// a cleave victim or a nearby unit by itself is never an anchor.
export const directHit = new Map([
  ["100780", "100780"],
  ["100784", "100784"],
  ["107428", "185099"],
]);

// DB2 12.1.7.71319 SpellEffect, default difficulty. Each damage
// row is Effect=2, implicit targets 6 (selected hostile unit) and 0,
// chain target cap <= 1. A sample observes no client selection.
export const incomingDirectHit = new Map<string, readonly [string, string]>([
  ["53", ["53", "31"]],
  ["1752", ["1752", "535"]],
  ["12294", ["12294", "5274"]],
  ["23881", ["23881", "14120"]],
  ["23922", ["23922", "14132"]],
  ["49998", ["49998", "42113"]],
  ["100780", ["100780", "108857"]],
  ["100784", ["100784", "108867"]],
  ["107428", ["185099", "268390"]],
  ["193315", ["193315", "283619"]],
]);
const incomingDamageIds = new Set([
  ...[...incomingDirectHit.values()].map(([id]) => id),
  ...PAID_HOSTILE_MELEE.keys(),
]);

function incomingEffect(enemy: ICombatUnit, press: ICombatUnit["spellCastEvents"][number], hitId: string) {
  const direct = incomingDirectHit.get(press.spellId);
  if (direct) return direct[0] === hitId ? direct[1] : undefined;
  const paid = PAID_HOSTILE_MELEE.get(press.spellId);
  const costs = press.powerCosts;
  if (!paid || press.spellId !== hitId || enemy.spec !== paid[0] ||
      !costs || costs.length !== paid[2].length) return;
  if (paid[2].every((type) => costs.some((c) =>
    c.type === type && Number.isSafeInteger(c.cost) && c.cost > 0))) return paid[1];
}

type IncomingHostileAnchor = {
  enemy: ICombatUnit;
  press: ICombatUnit["spellCastEvents"][number];
  hit: ICombatUnit["damageIn"][number];
  effectRow: string;
};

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
  allowIncoming = false,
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
  // SimC's repeating auto attacks spend no GCD. The two raw perspectives
  // can still sample both players; never turn either into a button press.
  const swings = new Map<number, ICombatUnit["damageIn"]>();
  const incoming = new Map<number, IncomingHostileAnchor[]>();
  if (allowIncoming && failures && actor.spec === CombatUnitSpec.Monk_Windwalker) {
    for (const victim of Object.values(combat.units)) {
      if (!victim.info || !victim.id.startsWith("Player-")) continue;
      for (const hit of victim.damageIn) {
        if (hit.logLine.event !== LogEvent.SWING_DAMAGE_LANDED ||
            hit.timestamp !== hit.logLine.timestamp || hit.timestamp < combat.startTime ||
            hit.timestamp >= combat.endTime || hit.destUnitId !== victim.id ||
            (victim !== actor && hit.srcUnitId !== actor.id) ||
            !hit.srcUnitId.startsWith("Player-") || hit.srcUnitId === victim.id) continue;
        const at = hit.timestamp + 1;
        const rows = swings.get(at) ?? [];
        rows.push(hit);
        swings.set(at, rows);
      }
    }
    for (const hit of actor.damageIn) {
      if (hit.destUnitId !== actor.id || hit.srcUnitId === actor.id ||
          hit.timestamp < combat.startTime || hit.timestamp >= combat.endTime ||
          hit.timestamp !== hit.logLine.timestamp ||
          hit.logLine.event !== LogEvent.SPELL_DAMAGE ||
          hit.logLine.lineIndex == null || !hit.spellId || !incomingDamageIds.has(hit.spellId) ||
          !(hit.amount < 0) || hit.overkill) continue;
      const enemy = combat.units[hit.srcUnitId];
      if (!enemy?.info) continue;
      const presses = enemy.spellCastEvents;
      for (let i = firstSampleAfter(presses, hit.timestamp - 1); i < presses.length; i++) {
        const press = presses[i]!;
        if (press.timestamp !== hit.timestamp) break;
        const effectRow = incomingEffect(enemy, press, hit.spellId);
        if (!effectRow || !isButtonPress(press.spellId) ||
            press.srcUnitId !== enemy.id || press.destUnitId !== actor.id ||
            press.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
            press.timestamp !== press.logLine.timestamp || press.logLine.lineIndex == null ||
            press.logLine.lineIndex >= hit.logLine.lineIndex) continue;
        const at = hit.timestamp + 1;
        const anchors = incoming.get(at) ?? [];
        anchors.push({ enemy, press, hit, effectRow });
        incoming.set(at, anchors);
      }
    }
  }

  function charmAtBatch(unit: ICombatUnit, at: number, through: number) {
    const active = new Set<string>();
    for (const row of unit.auraEvents) {
      if (row.timestamp < combat.startTime || row.timestamp > through ||
          row.destUnitId !== unit.id || ccMechanicOf(row.spellId) !== CHARMED_MECHANIC)
        continue;
      if (row.timestamp >= at) return true;
      const key = row.srcUnitId + "/" + row.spellId;
      if (row.logLine.event === LogEvent.SPELL_AURA_REMOVED) active.delete(key);
      else if (row.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
               row.logLine.event === LogEvent.SPELL_AURA_REFRESH) active.add(key);
    }
    return active.size > 0;
  }

  function sameBatchMovement(
    endpoint: ICombatUnit,
    sampledAt: number,
    through: number,
    anchoredPress?: IncomingHostileAnchor["press"],
  ): boolean {
    const inBatch = (at: number) => sampledAt <= at && at <= through;
    const receivedMovement = (id?: string | null) => !!id && (
      id === DEATH_GRIP_ID || ALLY_PULL_IDS.has(id) ||
      id === "370665" || id === "370666" || DISPLACEMENT_EVIDENCE_IDS.has(id)
    );
    // Positions in a successful cast can still be the origin. The one
    // selected attack is the anchor. Any other endpoint success can move it.
    if (endpoint.spellCastEvents.some((r) => r !== anchoredPress &&
        r.srcUnitId === endpoint.id && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        inBatch(r.timestamp))) return true;
    const incomingMove = (r: IncomingHostileAnchor["press"]) => r.srcUnitId !== endpoint.id &&
      r.destUnitId === endpoint.id && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      receivedMovement(r.spellId) && inBatch(r.timestamp);
    if (endpoint.actionIn?.some(incomingMove) ||
        Object.values(combat.units).some((source) => source.id !== endpoint.id &&
          source.spellCastEvents.some(incomingMove))) return true;
    return endpoint.damageIn.some((r) => r.destUnitId === endpoint.id &&
      receivedMovement(r.spellId) && inBatch(r.timestamp)) ||
      endpoint.auraEvents.some((r) => r.destUnitId === endpoint.id &&
        receivedMovement(r.spellId) && inBatch(r.timestamp));
  }

  function incomingAt(id: string, ms: number, through: number): AlternativeConstraint | undefined {
    if (id !== TOUCH_OF_KARMA_ID) return;
    const only = incoming.get(ms);
    if (only?.length !== 1 || !continuousOpening(combat, through)) return;
    const { enemy, press, hit, effectRow } = only[0]!;
    const t = hit.timestamp, pLine = press.logLine.lineIndex!, hLine = hit.logLine.lineIndex!;
    const pRaw = combat.rawLines?.[pLine], hRaw = combat.rawLines?.[hLine];
    const p = pRaw ? parseLine(pRaw) : undefined;
    const h = hRaw ? parseLine(hRaw) : undefined;
    if (!p || !h || p.timestamp !== t || h.timestamp !== t ||
        p.eventName !== LogEvent.SPELL_CAST_SUCCESS || h.eventName !== LogEvent.SPELL_DAMAGE ||
        p.base?.srcGuid !== enemy.id || h.base?.srcGuid !== enemy.id ||
        p.base?.destGuid !== actor.id || h.base?.destGuid !== actor.id ||
        String(p.spell?.spellId) !== press.spellId || String(h.spell?.spellId) !== hit.spellId ||
        [p.base, h.base].some((r) => isControlledPlayerFlags(r.srcGuid, r.srcFlags) ||
          isControlledPlayerFlags(r.destGuid, r.destFlags)) ||
        isNoPressRow(press, enemy.spellCastEvents.filter((r) => r.timestamp < ms))) return;

    if (PAID_HOSTILE_MELEE.has(press.spellId)) {
      const paid = press.powerCosts;
      if (!paid || p.castCosts?.length !== paid.length ||
          p.castCosts.some((c, i) => c.powerType !== paid[i]!.type || c.cost !== paid[i]!.cost)) return;
    }
    for (const other of Object.values(combat.units)) {
      if (other.id === actor.id) continue;
      const damage = other.damageIn;
      for (let i = firstSampleAfter(damage, t - 1); i < damage.length; i++) {
        const r = damage[i]!;
        if (r.timestamp !== t) break;
        if (r.srcUnitId === enemy.id && r.spellId === hit.spellId &&
            r.logLine.event === LogEvent.SPELL_DAMAGE) return;
      }
    }
    return nearby(id, ms, through, enemy, h, hLine, p, pLine, { press, effectRow });
  }

  function swingAt(id: string, ms: number, through: number): AlternativeConstraint | undefined {
    if (id !== TOUCH_OF_KARMA_ID) return;
    const rows = swings.get(ms);
    if (rows?.length !== 1 || !continuousOpening(combat, through)) return;
    const hit = rows[0]!;
    const hLine = hit.logLine.lineIndex;
    if (hLine == null || hLine < 1 || !(hit.amount < 0) || hit.overkill) return;
    const outgoing = hit.srcUnitId === actor.id;
    const enemy = combat.units[outgoing ? hit.destUnitId : hit.srcUnitId];
    if (!enemy?.info) return;
    // Parser pairing accepts lag in either direction for accounting. Here
    // demand an adjacent, ordered, same-ms twin for a position observation.
    const source = combat.rawLines?.[hLine - 1], landed = combat.rawLines?.[hLine];
    const p = source ? parseLine(source) : undefined;
    const h = landed ? parseLine(landed) : undefined;
    if (!p || !h || p.eventName !== LogEvent.SWING_DAMAGE ||
        h.eventName !== LogEvent.SWING_DAMAGE_LANDED ||
        [p, h].some(r => r.timestamp !== hit.timestamp || !r.base ||
          r.base.srcGuid !== hit.srcUnitId || r.base.destGuid !== hit.destUnitId ||
          getUnitType(r.base.srcFlags) !== CombatUnitType.Player ||
          getUnitType(r.base.destFlags) !== CombatUnitType.Player ||
          !r.damage || !(r.damage.baseAmount > 0) || !(r.damage.amount > 0) ||
          r.damage.overkill !== -1) ||
        swingLandedTwins([p, h]).get(h) !== p || h.damage?.amount !== -hit.amount) return;
    return outgoing
      ? nearby(id, ms, through, enemy, p, hLine - 1, h, hLine)
      : nearby(id, ms, through, enemy, h, hLine, p, hLine - 1);
  }

  function nearby(
    id: string, ms: number, through: number, enemy: ICombatUnit,
    actorSample: ParsedLine, actorLine: number, enemySample: ParsedLine, enemyLine: number,
    direct?: Pick<IncomingHostileAnchor, "press" | "effectRow">,
  ): AlternativeConstraint | undefined {
    const t = ms - 1;
    // A refusal with no target can still rule out support at this point.
    // Keep any older, independent outgoing proof on its original path.
    if (attempts.some((at) => at >= t && at <= through)) return;
    if (sameBatchMovement(actor, t, through, direct?.press) || sameBatchMovement(enemy, t, through, direct?.press))
      return;
    const a = openingSide(combat, actor, through), b = openingSide(combat, enemy, through);
    if (!a || !b || a.side === b.side || uncertainTarget(enemy, combat.startTime, through, t) ||
        charmAtBatch(actor, t, through) || charmAtBatch(enemy, t, through) ||
        [...actor.deathRecords, ...(actor.unconsciousRecords ?? [])].some(
          (r) => r.timestamp >= t && r.timestamp <= through)) return;
    const x = livePoint(actor, ms, through, actorLine);
    const y = livePoint(enemy, ms, through, enemyLine);
    const range = spellRangeForCaster(null, id);
    const zone = combat.startInfo.zoneId, obstacles = arenaObstacles[zone];
    if (!x || !y || !range || !obstacles?.length || hasLineOfSight(zone, x, y) !== true ||
        obstacles.some((o) => obstacleBlocksSegment(o, x.x, x.y, y.x, y.y))) return;
    const dx = y.x - x.x, dy = y.y - x.y;
    const distance = Math.hypot(dx, dy);
    const motion = (2 * RUN_SPEED_YD_S) / 1000;
    const advanced = actorSample.advanced, sourcePoint = enemySample.advanced;
    if (distance + motion > range || advanced?.actorGuid !== actor.id ||
        sourcePoint?.actorGuid !== enemy.id || advanced.x !== x.x || advanced.y !== x.y ||
        sourcePoint.x !== y.x || sourcePoint.y !== y.y || advanced.hp <= 0 ||
        sourcePoint.hp <= 0 || advanced.mapId !== sourcePoint.mapId) return;
    const facing = advanced.facing;
    if (!Number.isFinite(facing) || facing < 0 || facing > 2 * Math.PI + 0.0001) return;
    // Compatibility position records omit facing. Every same-batch source
    // sample must agree with the original Monk heading.
    for (const sample of ownSamples(actor)) {
      if (sample.timestamp !== t) continue;
      const line = sample.logLine.lineIndex;
      const raw = line == null ? undefined : combat.rawLines?.[line];
      const row = raw ? parseLine(raw) : undefined;
      if (!row || row.timestamp !== t || row.advanced?.actorGuid !== actor.id ||
          row.advanced.facing !== facing) return;
    }
    // Raw map X/Y and the logged radian heading use atan2(dy, dx), as
    // checked against exact positions at real selected hits. The one-ms
    // probe reads the last observed heading, with no turning speed bound.
    // Withhold at the sampled boundary using movement and raw rounding.
    const forward = dx * Math.cos(facing) + dy * Math.sin(facing);
    if (forward <= motion + Math.SQRT2 / 100 + distance / 10_000) return;
    const description = direct ? "An enemy landed a selected direct hit" : "A paired melee swing located both players";
    return {
      key: "target", state: "supported", required: true,
      code: direct ? "observed-nearby-attacker" : "observed-melee-opponent",
      reason: `${description} in the preceding batch, sampled ${distance.toFixed(1)} yd along an open path in the last sampled heading. Subsequent turning, Karma target selection and application remain unverified`,
      refs: [...new Set([
        actor.id + "@" + ms + "/" + id, "hostile:" + enemy.id,
        "roster-relative-line:" + a.row, "opponent-relative-line:" + b.row + ":" + enemy.id,
        "L" + Math.min(actorLine, enemyLine), "L" + Math.max(actorLine, enemyLine),
        "L" + x.line, "L" + y.line,
        direct ? "DB2:SpellEffect/" + direct.effectRow :
          actorLine < enemyLine ? "swing:outgoing" : "swing:incoming",
      ])],
    };
  }

  function times(id: string, fromMs: number, toMs: number) {
    if (id !== TOUCH_OF_KARMA_ID) return [];
    return [...new Set([...candidates.keys(), ...impacts.keys(), ...incoming.keys(), ...swings.keys()])]
      .filter((ms) => ms >= fromMs && ms < toMs &&
        (candidates.has(ms) || !!read(id, ms, ms - 1) || !!incomingAt(id, ms, ms - 1) ||
          !!swingAt(id, ms, ms - 1)))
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
  return { times, at: (id: string, ms: number) => read(id, ms, ms) ?? incomingAt(id, ms, ms) ?? swingAt(id, ms, ms) };
}
