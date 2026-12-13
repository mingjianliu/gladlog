import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { getEnglishSpellName } from "../data/spellEffectData";
import { isNoPressRow } from "./castPress";
import { stasisReplayWindows } from "./combatStates";
import {
  getUnitPositionAtTime,
  hasLineOfSight,
  losBlockedOnBothReadings,
  losBlockedOnEitherReading,
} from "./losAnalysis";
import { INTERP_MAX_GAP_MS } from "./positionSampling";
import type { roundState } from "./roundState";
import {
  HEALER_REACH_SPELLS,
  isPlaceholderReach,
  spellRangeForCaster,
  spellReachToAccuse,
} from "./spellRange";

const RESCUE_CHECK_LEAD_MS = 1000;
const RESCUE_HISTORY_MS = 3000;
type Mode = "live" | "review";
type SightReading =
  | "self"
  | "sample-open"
  | "sample-obstacle"
  | "double-open"
  | "double-obstacle"
  | "unknown";
type Replay = Pick<
  ReturnType<typeof roundState>,
  "players" | "at" | "duration"
>;

function rescueSpell(spellId: string) {
  const profile = abilityProfile(spellId);
  return (
    profile.reachesAlly &&
    (profile.healsOthers ||
      profile.absorbs ||
      profile.mitigationPct !== undefined ||
      profile.healingReceivedPct !== undefined)
  );
}

export function buildRescueState(combat: AtomicArenaCombat, replay: Replay) {
  const start = combat.startTime;
  const end = Math.min(
    combat.endTime,
    start + Math.round(replay.duration * 1000),
  );
  const roster = new Map(replay.players.map((player) => [player.id, player]));
  const source = (id: string) => {
    const unit = combat.units[id];
    if (!unit || !roster.has(id)) throw new RangeError("unknown arena player");
    return unit;
  };
  const sources = replay.players.map((p) => source(p.id));
  const deaths = sources
    .flatMap((u) =>
      (u.deathRecords ?? []).map((d) => ({
        id: u.id,
        ms: d.timestamp,
        line: d.lineIndex ?? null,
      })),
    )
    .filter((d) => d.ms >= start && d.ms <= end)
    .sort((a, b) => a.ms - b.ms || (a.line ?? Infinity) - (b.line ?? Infinity));
  const death = deaths[0];

  function atMs(second: number) {
    const ms = start + Math.round(second * 1000);
    if (
      !Number.isFinite(second) ||
      second < 0 ||
      second > replay.duration ||
      ms < start ||
      ms > end
    )
      throw new RangeError("outside arena round");
    return ms;
  }

  function targets(actor: string) {
    const player = roster.get(actor);
    return replay.players.filter((unit) => unit.side === player?.side);
  }

  function spells(actor: string, second: number, mode: Mode) {
    const unit = source(actor);
    const ms = atMs(second);
    const ids = new Map(
      (HEALER_REACH_SPELLS[String(unit.spec)] ?? []).map((id) => [
        id,
        { id, name: getEnglishSpellName(id, id) },
      ]),
    );
    const friendly = new Set(targets(actor).map((p) => p.id));
    for (const row of unit.spellCastEvents ?? []) {
      if (
        row.srcUnitId !== actor ||
        row.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        (mode === "live" && row.timestamp > ms) ||
        !friendly.has(row.destUnitId) ||
        !rescueSpell(row.spellId)
      )
        continue;
      ids.set(row.spellId, {
        id: row.spellId,
        name: getEnglishSpellName(row.spellId, row.spellName),
      });
    }
    return [...ids.values()];
  }

  // Exact-time observations suggest the initial selection only. Explicit
  // selections remain stable while the user compares other players or times.
  function observedTarget(actorId: string, spellId: string, second: number) {
    const ms = atMs(second);
    const actor = source(actorId);
    const events = actor.spellCastEvents ?? [];
    const friendly = new Set(targets(actorId).map((p) => p.id));
    const ids = new Set(
      events
        .filter(
          (row) =>
            row.timestamp === ms &&
            row.spellId === spellId &&
            row.srcUnitId === actorId &&
            row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            friendly.has(row.destUnitId) &&
            !isNoPressRow(row, events) &&
            !stasisReplayWindows(actor).some((w) => w.from <= ms && ms <= w.to),
        )
        .map((row) => row.destUnitId),
    );
    return ids.size === 1 ? [...ids][0] : undefined;
  }

  function inspect(
    second: number,
    mode: Mode,
    actorId: string,
    spellId: string,
    targetId: string,
  ) {
    const ms = atMs(second);
    const actor = source(actorId);
    const target = source(targetId);
    const allowed =
      targets(actorId).some((p) => p.id === targetId) &&
      spells(actorId, second, mode).some((p) => p.id === spellId);
    const frame = replay.at(second, mode);
    const actorFrame = frame.unit(actorId);
    const targetFrame = frame.unit(targetId);
    const press = frame.canPress(actorId, spellId, targetId);
    const same = actorId === targetId;
    const rawPosition = (point: [number, number] | null) =>
      point ? { x: point[0], y: point[1] } : null;
    const validPosition = (point: { x: number; y: number } | null) =>
      point &&
      Number.isFinite(point.x) &&
      Number.isFinite(point.y) &&
      (point.x !== 0 || point.y !== 0)
        ? point
        : null;
    const readPos = (u: ICombatUnit, snapshot: [number, number] | null) =>
      validPosition(
        mode === "review"
          ? getUnitPositionAtTime(u, ms, INTERP_MAX_GAP_MS)
          : rawPosition(snapshot),
      );
    const a = readPos(actor, actorFrame.pos);
    const b = readPos(target, targetFrame.pos);
    const distance = same
      ? 0
      : a && b
        ? Math.hypot(a.x - b.x, a.y - b.y)
        : null;
    const zone = combat.startInfo.zoneId;
    const geometry = ((): SightReading => {
      if (same) return "self";
      if (!a || !b) return "unknown";
      if (mode === "live") {
        const model = hasLineOfSight(zone, a, b);
        return model === null
          ? "unknown"
          : model
            ? "sample-open"
            : "sample-obstacle";
      }
      if (
        losBlockedOnBothReadings(zone, actor, target, ms, INTERP_MAX_GAP_MS) ===
        true
      )
        return "double-obstacle";
      if (
        losBlockedOnEitherReading(
          zone,
          actor,
          target,
          ms,
          INTERP_MAX_GAP_MS,
        ) === false
      )
        return "double-open";
      return "unknown";
    })();
    const nominal = isPlaceholderReach(spellId)
      ? null
      : spellRangeForCaster(actor, spellId);
    const upper = nominal === null ? null : spellReachToAccuse(actor, spellId);
    const outOfRange = distance !== null && upper !== null && distance > upper;
    const castRows = (actor.spellCastEvents ?? []).filter(
      (row) => mode === "review" || row.timestamp <= ms,
    );
    const stasis = stasisReplayWindows(actor);
    let lastCast: (typeof castRows)[number] | undefined;
    if (allowed) {
      for (const row of castRows) {
        if (
          row.timestamp > ms ||
          row.timestamp < (lastCast?.timestamp ?? start) ||
          row.srcUnitId !== actorId ||
          row.destUnitId !== targetId ||
          row.spellId !== spellId ||
          row.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
          stasis.some(
            (w) => w.from <= row.timestamp && row.timestamp <= w.to,
          ) ||
          isNoPressRow(row, castRows)
        )
          continue;
        lastCast = row;
      }
    }
    const observation = lastCast?.timestamp === ms ? lastCast : undefined;
    const cooldown = press.cd?.state ?? "unknown";
    const unavailable = !allowed || actorFrame.dead || targetFrame.dead;
    const modeConstraint =
      press.blockers.length > 0 ||
      press.locked ||
      cooldown === "on-cooldown-modeled" ||
      outOfRange;
    const status = observation
      ? "observed"
      : unavailable
        ? "inapplicable"
        : modeConstraint
          ? "modeled-restriction"
          : "unknown";
    return {
      status,
      distance,
      nominal,
      upper,
      outOfRange,
      geometry,
      zone,
      cooldown,
      locked: press.locked,
      controls: press.blockers,
      castLine: observation?.logLine.lineIndex ?? null,
      observedMs: observation?.timestamp ?? null,
      lastCast: lastCast
        ? { ms: lastCast.timestamp, line: lastCast.logLine.lineIndex ?? null }
        : null,
      targetDead: targetFrame.dead,
      actorDead: actorFrame.dead,
      actorSample: { ms: actorFrame.sampleMs, line: actorFrame.sampleLine },
      targetSample: { ms: targetFrame.sampleMs, line: targetFrame.sampleLine },
    };
  }

  function firstDeath(second: number, mode: Mode) {
    const ms = atMs(second);
    if (!death || (mode === "live" && death.ms > ms)) return null;
    const checkpoint = Math.max(start, death.ms - RESCUE_CHECK_LEAD_MS);
    const before = (checkpoint - start) / 1000;
    const frame = replay.at(before, mode);
    const victim = source(death.id);
    const hp = frame.unit(death.id).hp;
    const healers = targets(death.id).filter(
      (p) => p.healer && p.id !== victim.id,
    );
    const lower = Math.max(start, death.ms - RESCUE_HISTORY_MS);
    const observedHeals = (victim.healIn ?? []).filter(
      (h) =>
        h.destUnitId === victim.id &&
        h.timestamp >= lower &&
        h.timestamp < death.ms,
    );
    const rescuedBy = healers.map((p) => ({
      player: p,
      effective: observedHeals
        .filter((h) => h.srcUnitId === p.id)
        .reduce((sum, h) => sum + h.effectiveAmount, 0),
      options: spells(p.id, before, mode).map((spell) => ({
        ...spell,
        evidence: inspect(before, mode, p.id, spell.id, death.id),
      })),
    }));
    return { ...death, name: victim.name, checkpoint, hp, rescuedBy };
  }

  return {
    players: replay.players,
    start,
    targets,
    observedTarget,
    spells,
    inspect,
    firstDeath,
  };
}
