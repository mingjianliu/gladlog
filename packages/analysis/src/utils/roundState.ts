/** Round-local queries. Input must be cut at round over.
 * All query times are absolute milliseconds except at(), in relative seconds.
 * No interpolation across a visibility gap, and no inference of line of sight. */
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { schoolLockedBy, spellSchoolMask } from "../data/spellSchools";
import { getSortedAdvancedActions } from "./advancedActions";
import { rawStreamsInRound } from "./arenaLeave";
import { isAuraCloseEvent } from "./auraIntervals";
import { buffFullDurationForCaster } from "./buffDuration";
import { controlRestrictsSpell } from "./controlLifecycle";
import { isHealerSpec, offensiveCdOfAura, specToString } from "./cooldowns";
import { type DefensiveState } from "./defensiveLifecycle";
import { INTERP_MAX_GAP_MS } from "./positionSampling";
import type { RawStreams } from "./rawStreams";
import { makeReplayControl } from "./replayControl";
import { makeReplayCooldown } from "./replayCooldown";
import { isResyncBatchAt } from "./resyncBatch";
import { roundEndMs } from "./roundEnd";
import { scoreRoundRisk } from "./roundRisk";
import { isSchoolLockableCast } from "./spellMechanics";

type Mode = "live" | "review";
type Timed = { timestamp: number };
function upper(rows: readonly Timed[], ms: number) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]!.timestamp <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function sums<T extends Timed>(events: T[], value: (row: T) => number) {
  const rows = [...events].sort((a, b) => a.timestamp - b.timestamp);
  const prefix = [0];
  for (const r of rows)
    prefix.push(prefix.at(-1)! + Math.max(0, value(r) || 0));
  return (ms: number, span = 3000) =>
    prefix[upper(rows, ms)]! - prefix[upper(rows, ms - span)]!;
}

export function vitalTimeline(unit: ICombatUnit) {
  const samples = getSortedAdvancedActions(unit).filter(
    (s) => s.advancedActorId === unit.id,
  );
  const damage = sums(unit.damageIn, (e) => -e.effectiveAmount);
  const healing = sums(unit.healIn, (e) => e.effectiveAmount);
  const absorbed = sums(unit.absorbsIn, (e) => e.absorbedAmount);
  return (ms: number) => {
    const last = samples[upper(samples, ms) - 1];
    const s =
      last && ms - last.timestamp <= INTERP_MAX_GAP_MS ? last : undefined;
    const maxHp = s && s.advancedActorMaxHp > 0 ? s.advancedActorMaxHp : null;
    const hpRatio =
      maxHp &&
      s &&
      s.advancedActorCurrentHp >= 0 &&
      s.advancedActorCurrentHp <= maxHp
        ? s.advancedActorCurrentHp / maxHp
        : null;
    // Keep a positive sample distinct from a logged zero even below 0.05%.
    const hp =
      hpRatio === null
        ? null
        : Math.round(hpRatio * 1000) / 10 ||
          Number((hpRatio * 100).toPrecision(3));
    const pos: [number, number] | null =
      s &&
      Number.isFinite(s.advancedActorPositionX) &&
      Number.isFinite(s.advancedActorPositionY) &&
      (s.advancedActorPositionX !== 0 || s.advancedActorPositionY !== 0)
        ? [s.advancedActorPositionX, s.advancedActorPositionY]
        : null;
    return {
      sampleMs: last?.timestamp ?? null,
      sampleLine: last?.logLine.lineIndex ?? null,
      hp,
      maxHp,
      powers: s?.advancedActorPowers ?? [],
      pos,
      damage: damage(ms),
      heal: healing(ms),
      absorb: absorbed(ms),
      dead: unit.deathRecords.some((r) => r.timestamp <= ms),
    };
  };
}
type Effect = {
  id: string;
  name: string;
  source: string;
  kind: string;
  from: number;
  line: number | null;
  until: number;
  closed: number;
};
function effectsOf(combat: AtomicArenaCombat, u: ICombatUnit) {
  const open = new Map<string, Effect>(),
    effects: Effect[] = [];
  for (const a of [...u.auraEvents].sort((a, b) => a.timestamp - b.timestamp)) {
    if (a.destUnitId !== u.id) continue;
    const id = a.spellId,
      k = id + "|" + a.srcUnitId,
      p = open.get(k),
      ev = a.logLine.event;
    if (isAuraCloseEvent(ev)) {
      if (p) p.closed = a.timestamp;
      open.delete(k);
      continue;
    }
    if (
      a.auraType !== "BUFF" ||
      !(
        ev === LogEvent.SPELL_AURA_APPLIED || ev === LogEvent.SPELL_AURA_REFRESH
      )
    )
      continue;
    const profile = abilityProfile(id),
      src = combat.units[a.srcUnitId];
    const kind = profile.immuneSchools
      ? "immunity"
      : profile.absorbs
        ? "shield"
        : profile.mitigationPct
          ? "mitigation"
          : offensiveCdOfAura(id, src?.spec)
            ? "burst"
            : null;
    if (!kind) continue;
    if (p) p.closed = a.timestamp;
    const duration = buffFullDurationForCaster(id, src, a.timestamp);
    const row = {
      id,
      name: a.spellName,
      source: a.srcUnitId,
      kind,
      from: a.timestamp,
      line: a.logLine.lineIndex ?? null,
      until:
        ev === LogEvent.SPELL_AURA_APPLIED && isResyncBatchAt(u, a.timestamp)
          ? Math.max(a.timestamp, p?.until ?? 0)
          : a.timestamp + (duration ?? 0) * 1000,
      closed: Infinity,
    };
    effects.push(row);
    open.set(k, row);
  }
  // A re-listing proves presence only at that instant. Never reset a known
  // duration just because the log repeated APPLIED.
  return (ms: number) =>
    effects
      .filter((e) => e.from <= ms && ms < e.closed && ms <= e.until)
      .map(({ id, name, source, kind, from, line }) => ({
        id,
        name,
        source,
        kind,
        from,
        line,
      }));
}
function makeUnit(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  opponents: ICombatUnit[],
  def?: DefensiveState,
  streams?: RawStreams,
) {
  const control = makeReplayControl(
      combat,
      u,
      opponents,
      streams?.available ? streams.castFailed : undefined,
    ),
    cds = makeReplayCooldown(combat, u),
    vitals = vitalTimeline(u),
    effects = effectsOf(combat, u);
  return (ms: number, mode: Mode) => ({
    ...vitals(ms),
    ...control(ms, mode),
    cooldowns: cds(ms, mode),
    effects: effects(ms),
    pressedShield:
      mode === "review"
        ? (def?.shieldAt(u.id, ms).state ?? "unknown")
        : "unknown",
  });
}
export type UnitSnapshot = ReturnType<ReturnType<typeof makeUnit>>;
export function distanceBetween(
  a: Pick<UnitSnapshot, "pos">,
  b: Pick<UnitSnapshot, "pos">,
) {
  return a.pos && b.pos
    ? Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1])
    : null;
}
export function roundState(
  combat: AtomicArenaCombat,
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  def?: DefensiveState,
  streams?: RawStreams,
) {
  const roster = [...friends, ...enemies];
  const end = Math.min(combat.endTime, roundEndMs(combat, roster));
  if (
    new Set(roster.map((u) => u.id)).size !== roster.length ||
    roster.some((u) => combat.units[u.id] !== u)
  )
    throw new Error("round roster mismatch");
  const duration = (end - combat.startTime) / 1000;
  const raw = rawStreamsInRound(streams, combat);
  const deaths = roster
    .flatMap((u, i) =>
      u.deathRecords.map((r) => ({
        i,
        t: (r.timestamp - combat.startTime) / 1000,
      })),
    )
    .filter((d) => d.t >= 0 && d.t <= duration)
    .sort((a, b) => a.t - b.t);
  const players = roster.map((u, i) => ({
    id: u.id,
    name: u.name,
    side: i < friends.length ? 0 : 1,
    spec: specToString(u.spec),
    healer: isHealerSpec(u.spec),
  }));
  const timelines = roster.map((u, i) =>
    makeUnit(combat, u, i < friends.length ? enemies : friends, def, raw),
  );
  function at(t: number, mode: Mode = "live") {
    const ms = combat.startTime + Math.round(t * 1000);
    if (mode !== "live" && mode !== "review")
      throw new RangeError("invalid observation mode");
    if (
      !Number.isFinite(t) ||
      t < 0 ||
      t > duration ||
      ms < combat.startTime ||
      ms > end
    )
      throw RangeError("outside round");
    const units = timelines.map((f) => f(ms, mode));
    function unit(id: string) {
      const i = players.findIndex((u) => u.id === id);
      if (i < 0) throw Error("not a player");
      return units[i]!;
    }
    function canPress(id: string, spellId: string, target: string) {
      const u = unit(id),
        dest = unit(target),
        actor = combat.units[id]!;
      const blockers = u.controls.filter(
        (c) =>
          controlRestrictsSpell(c.id, actor, spellId, id === target) === true,
      );
      const mask = spellSchoolMask(spellId);
      const locked =
        mask !== undefined &&
        isSchoolLockableCast(spellId) &&
        u.locks.some((l) => schoolLockedBy(mask, l.schoolMask));
      const cd = u.cooldowns.find((c) => c.id === spellId);
      const observed = actor.spellCastEvents.find(
        (c) =>
          c.srcUnitId === id &&
          c.spellId === spellId &&
          c.timestamp === ms &&
          c.destUnitId === target &&
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
      );
      return {
        state: observed
          ? "observed"
          : u.dead
            ? "dead"
            : blockers.length || locked
              ? "restricted"
              : "unknown",
        blockers,
        locked,
        cd,
        distance: distanceBetween(u, dest),
        locks: u.locks,
        lineOfSight: "unknown",
        line: observed?.logLine.lineIndex ?? null,
      };
    }
    return { t, units, unit, canPress };
  }
  // Keep a review-only future endpoint out of the features used by the model.
  function riskAt(t: number) {
    const { units } = at(t, "live");
    if (![4, 6].includes(players.length) || friends.length !== enemies.length)
      return players.map(() => null);
    return scoreRoundRisk(players, units, t);
  }
  return { players, at, riskAt, duration, deaths };
}

/** Local sensitivity only. Keep the observed 3s history fixed. This cannot
 * estimate changed incoming damage, overheal, follow-up actions or survival. */
export function withoutAbsorption(u: Pick<UnitSnapshot, "absorb" | "maxHp">) {
  return {
    absorbed: u.absorb,
    extraPressurePct: u.maxHp ? (100 * u.absorb) / u.maxHp : null,
  };
}
