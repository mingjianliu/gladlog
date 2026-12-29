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
import { rawStreamsInRound } from "./arenaLeave";
import { isAuraCloseEvent } from "./auraIntervals";
import { firstSampleAfter as upper } from "./binarySearch";
import { buffFullDurationForCaster } from "./buffDuration";
import { controlRestrictsSpell } from "./controlLifecycle";
import { isHealerSpec, offensiveCdOfAura, specToString } from "./cooldowns";
import { type DefensiveState } from "./defensiveLifecycle";
import { INTERP_MAX_GAP_MS } from "./positionSampling";
import type { RawStreams } from "./rawStreams";
import { makeReplayControl } from "./replayControl";
import { makeReplayCooldown } from "./replayCooldown";
import { replayHealthEstimate, replayHealthHistory } from "./replayHealthEstimate";
import { makeReviewPosition, pastPositionAt } from "./replayPosition";
import { resyncBatchWitnessAt } from "./resyncBatch";
import { roundEndMs } from "./roundEnd";
import { scoreRoundRisk } from "./roundRisk";
import { makeHealthSampleReader, ownSamples } from "./roundSamples";
import { isSchoolLockableCast } from "./spellMechanics";
import { type ObservationMode as Mode, stateFacts } from "./stateFacts";

type Timed = { timestamp: number };
function sums<T extends Timed>(events: T[], value: (row: T) => number) {
  const rows = [...events].sort((a, b) => a.timestamp - b.timestamp);
  const prefix = [0];
  for (const r of rows)
    prefix.push(prefix.at(-1)! + Math.max(0, value(r) || 0));
  return (ms: number, span = 3000) =>
    prefix[upper(rows, ms)]! - prefix[upper(rows, ms - span)]!;
}

/** Keep a positive sample distinct from a logged zero even below 0.05%. */
export function replayHpPercent(hpRatio: number | null) {
  return hpRatio === null
    ? null
    : Math.round(hpRatio * 1000) / 10 || Number((hpRatio * 100).toPrecision(3));
}

type HealthMoment = { timestamp: number; lineIndex?: number | null };

/** A death is a life-state observation, with its own source line. Positive
 * samples after death or a resurrection end the period we can vouch for. */
export function makeHealthDeathReader(
  deaths: readonly HealthMoment[],
  laterLifeEvidence: readonly HealthMoment[],
) {
  const order = (a: HealthMoment, b: HealthMoment) =>
    a.timestamp - b.timestamp ||
    (a.lineIndex ?? Infinity) - (b.lineIndex ?? Infinity);
  const recorded = [...deaths].sort(order);
  const changes = [...laterLifeEvidence].sort(order);
  return (ms: number) => {
    const death: HealthMoment | undefined = recorded[upper(recorded, ms) - 1];
    if (!death) return null;
    const change: HealthMoment | undefined = changes[upper(changes, ms) - 1];
    if (
      change &&
      (change.timestamp > death.timestamp ||
        (change.timestamp === death.timestamp &&
          (change.lineIndex == null ||
            death.lineIndex == null ||
            change.lineIndex >= death.lineIndex)))
    )
      return null;
    return { ms: death.timestamp, line: death.lineIndex ?? null };
  };
}

export function vitalTimeline(unit: ICombatUnit, endMs = Infinity) {
  const samples = ownSamples(unit);
  const readSample = makeHealthSampleReader(unit, samples, endMs);
  const deaths = unit.consciousDeathRecords ?? unit.deathRecords;
  const deathEvidence = deaths.length
    ? makeHealthDeathReader(deaths, [
        ...(unit.actionIn ?? [])
          .filter(
            (e) =>
              String(e.logLine.event) === "SPELL_RESURRECT" &&
              e.destUnitId === unit.id,
          )
          .map((e) => ({
            timestamp: e.timestamp,
            lineIndex: e.logLine.lineIndex,
          })),
        ...samples
          .filter(
            (s) =>
              Number.isFinite(s.advancedActorCurrentHp) &&
              s.advancedActorCurrentHp > 0,
          )
          .map((s) => ({
            timestamp: s.timestamp,
            lineIndex: s.logLine.lineIndex,
          })),
      ])
    : null;
  const estimate = replayHealthEstimate(unit);
  const history = replayHealthHistory(unit, samples);
  const damage = sums(unit.damageIn, (e) => -e.effectiveAmount);
  const healing = sums(unit.healIn, (e) => e.effectiveAmount);
  const absorbed = sums(unit.absorbsIn, (e) => e.absorbedAmount);
  return (ms: number, mode: Mode = "live") => {
    const index = upper(samples, ms) - 1;
    const last = samples[index];
    const s =
      last && ms - last.timestamp <= INTERP_MAX_GAP_MS ? last : undefined;
    const { hpRatio, maxHp, healthCapWitness } = readSample(s ? index : -1, mode);
    const hp = replayHpPercent(hpRatio);
    const dead = unit.deathRecords.some((r) => r.timestamp <= ms);
    const recentlyUnconscious = (unit.unconsciousRecords ?? []).some(
      (r) => last && last.timestamp <= r.timestamp && r.timestamp <= ms,
    );
    const hpEstimate =
      mode === "live" && hp === null && !dead && !recentlyUnconscious
        ? estimate(samples[index - 1], last, ms)
        : null;
    const hpHistory =
      mode === "live" && hp === null && !dead && !hpEstimate
        ? history(ms)
        : null;
    const positionSample = pastPositionAt(ms, last);
    const recordedDeath = deathEvidence?.(ms) ?? null;
    return {
      sampleMs: last?.timestamp ?? null,
      sampleLine: last?.logLine.lineIndex ?? null,
      hp,
      maxHp,
      healthCapWitness,
      recordedDeath,
      healthDeath: hp === null ? recordedDeath : null,
      hpEstimate,
      hpHistory,
      powers: s?.advancedActorPowers ?? [],
      pos: positionSample.point,
      positionSample,
      damage: damage(ms),
      heal: healing(ms),
      absorb: absorbed(ms),
      dead,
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
  type TrackedEffect = Effect & {
    pairable: boolean;
    pairedRemoval: boolean;
    pendingBatch?: { recognizedMs: number; nominalUntil: number };
  };
  const open = new Map<string, TrackedEffect>(),
    lastClosed = new Map<string, TrackedEffect>(),
    observedPoints = new Map<number, Map<string, Effect>>(),
    effects: TrackedEffect[] = [];
  const reviewEnd = Math.min(combat.endTime, roundEndMs(combat));
  function defenseKind(id: string) {
    const profile = abilityProfile(id);
    if (profile.immuneSchools) return "immunity";
    if (profile.absorbs) return "shield";
    if (profile.mitigationPct) return "mitigation";
    return null;
  }
  function notePoint(point: Effect) {
    const points = observedPoints.get(point.from) ?? new Map<string, Effect>();
    const key = point.id + "|" + point.source;
    const prior = points.get(key);
    if (!prior || (point.line ?? -1) > (prior.line ?? -1))
      points.set(key, point);
    observedPoints.set(point.from, points);
  }
  function clearPoint(
    ms: number,
    id: string,
    line: number | undefined,
    source?: string,
  ) {
    const points = observedPoints.get(ms);
    if (!points) return;
    for (const [key, point] of points)
      if (
        point.id === id &&
        (source === undefined || point.source === source) &&
        (line === undefined || point.line === null || point.line < line)
      )
        points.delete(key);
  }
  for (const hit of u.absorbsIn ?? []) {
    const { timestamp: ms, srcUnitId: source, destUnitId, spellId: id } = hit;
    if (
      !(hit.absorbedAmount > 0) ||
      destUnitId !== u.id ||
      !source ||
      source === "0000000000000000" ||
      ms < combat.startTime ||
      ms >= reviewEnd ||
      u.deathRecords.some((death) => death.timestamp <= ms)
    )
      continue;
    const kind = defenseKind(id);
    if (!kind) continue;
    // A positive shield event measures only the instant it absorbed damage.
    notePoint({
      id,
      name: hit.spellName,
      source,
      kind,
      from: ms,
      line: hit.logLine.lineIndex ?? null,
      until: ms,
      closed: Infinity,
    });
  }
  for (const a of [...u.auraEvents].sort(
    (a, b) =>
      a.timestamp - b.timestamp ||
      (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
  )) {
    if (a.destUnitId !== u.id) continue;
    const id = a.spellId,
      k = id + "|" + a.srcUnitId,
      p = open.get(k),
      ev: string = a.logLine.event;
    if (isAuraCloseEvent(ev)) {
      if (a.auraType === "BUFF")
        clearPoint(
          a.timestamp,
          id,
          a.logLine.lineIndex,
          ev === LogEvent.SPELL_AURA_REMOVED &&
            a.srcUnitId !== "0000000000000000"
            ? a.srcUnitId || undefined
            : undefined,
        );
      if (p) {
        p.closed = a.timestamp;
        p.pairedRemoval =
          p.pairable &&
          ev === LogEvent.SPELL_AURA_REMOVED &&
          a.auraType === "BUFF" &&
          !!a.srcUnitId &&
          a.srcUnitId !== "0000000000000000" &&
          a.timestamp > p.from &&
          a.timestamp < reviewEnd &&
          !u.deathRecords.some(
            (row) => row.timestamp >= p.from && row.timestamp <= a.timestamp,
          );
        lastClosed.set(k, p);
      }
      open.delete(k);
      continue;
    }
    const dose =
      ev === "SPELL_AURA_APPLIED_DOSE" || ev === "SPELL_AURA_REMOVED_DOSE";
    if (
      a.auraType !== "BUFF" ||
      (!dose &&
        ev !== LogEvent.SPELL_AURA_APPLIED &&
        ev !== LogEvent.SPELL_AURA_REFRESH)
    )
      continue;
    const src = combat.units[a.srcUnitId];
    const kind =
      defenseKind(id) ?? (offensiveCdOfAura(id, src?.spec) ? "burst" : null);
    if (!kind) continue;
    const identity = {
      id,
      name: a.spellName,
      source: a.srcUnitId,
      kind,
      from: a.timestamp,
      line: a.logLine.lineIndex ?? null,
    };
    if (dose) {
      if (p) p.pairable = false;
      if (kind !== "burst" && (a.amount ?? 0) > 0) {
        // Remaining stacks prove presence at this timestamp. They do not
        // establish another press or a renewed duration.
        notePoint({ ...identity, until: a.timestamp, closed: Infinity });
      } else clearPoint(a.timestamp, id, a.logLine.lineIndex, a.srcUnitId);
      continue;
    }
    if (p) p.closed = a.timestamp;
    const recognizedMs =
      ev === LogEvent.SPELL_AURA_APPLIED
        ? resyncBatchWitnessAt(u, a.timestamp)
        : null;
    const relisted = recognizedMs !== null;
    const previous = lastClosed.get(k);
    const reopensAtRemoval = previous?.closed === a.timestamp;
    if (previous && reopensAtRemoval) previous.pairedRemoval = false;
    const duration = buffFullDurationForCaster(id, src, a.timestamp);
    const nominalUntil = a.timestamp + (duration ?? 0) * 1000;
    const row = {
      ...identity,
      ...(recognizedMs !== null && recognizedMs > a.timestamp
        ? { pendingBatch: { recognizedMs, nominalUntil } }
        : {}),
      until: relisted ? Math.max(a.timestamp, p?.until ?? 0) : nominalUntil,
      closed: Infinity,
      pairable:
        ev === LogEvent.SPELL_AURA_APPLIED &&
        !relisted &&
        !p &&
        !reopensAtRemoval &&
        a.timestamp >= combat.startTime,
      pairedRemoval: false,
    };
    effects.push(row);
    open.set(k, row);
  }
  for (const action of u.actionIn ?? []) {
    if (
      action.destUnitId === u.id &&
      action.extraSpellId &&
      action.logLine.parameters?.[14] !== "DEBUFF" &&
      (action.logLine.event === LogEvent.SPELL_DISPEL ||
        action.logLine.event === LogEvent.SPELL_STOLEN)
    )
      clearPoint(
        action.timestamp,
        action.extraSpellId,
        action.logLine.lineIndex,
      );
  }
  // Re-listing alone proves presence at its own instant. An explicit
  // same-caster removal measures the defensive effect for review. Live
  // retains the duration bound available before that removal arrives.
  return (ms: number, mode: Mode) => {
    const active = effects.filter(
      (e) =>
        e.from <= ms &&
        ms < e.closed &&
        (ms <=
          (mode === "live" && e.pendingBatch && ms < e.pendingBatch.recognizedMs
            ? e.pendingBatch.nominalUntil
            : e.until) ||
          (mode === "review" && e.pairedRemoval && e.kind !== "burst")),
    );
    for (const point of observedPoints.get(ms)?.values() ?? [])
      if (!active.some((e) => e.id === point.id && e.source === point.source))
        active.push({ ...point, pairable: false, pairedRemoval: false });
    return active.map(({ id, name, source, kind, from, line }) => ({
      id,
      name,
      source,
      kind,
      from,
      line,
    }));
  };
}
function makeUnit(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  opponents: ICombatUnit[],
  endMs: number,
  cds: ReturnType<typeof makeReplayCooldown>,
  streams?: RawStreams,
) {
  const control = makeReplayControl(
      combat,
      u,
      opponents,
      streams?.available ? streams.castFailed : undefined,
    ),
    vitals = vitalTimeline(u, endMs),
    effects = effectsOf(combat, u);
  return (ms: number, mode: Mode, pressedShield: "covered" | "unknown") => ({
    ...vitals(ms, mode),
    ...control(ms, mode),
    cooldowns: cds(ms, mode),
    effects: effects(ms, mode),
    pressedShield,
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
  display?: "round-display",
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
  const timers = roster.map((u) =>
    makeReplayCooldown(combat, u, undefined, raw?.available ? raw.castFailed : undefined, display),
  );
  const positions = new Map<string, ReturnType<typeof makeReviewPosition>>();
  function rosterIndex(id: string) {
    const i = players.findIndex((p) => p.id === id);
    if (i < 0) throw Error("not a player");
    return i;
  }
  // Sparse press checks need only one player's timers, without constructing
  // the entire frame for every successful cast and the preceding millisecond.
  function findCooldown(rows: UnitSnapshot["cooldowns"], spellId: string) {
    return rows.find((c) => c.id === spellId);
  }
  function cooldownAt(id: string, spellId: string, ms: number, mode: Mode) {
    if (!Number.isSafeInteger(ms) || ms < combat.startTime || ms > end)
      throw RangeError("outside round");
    if (mode !== "live" && mode !== "review") throw RangeError("invalid observation mode");
    return findCooldown(timers[rosterIndex(id)]!(ms, mode), spellId);
  }
  const timelines = roster.map((u, i) =>
    makeUnit(combat, u, i < friends.length ? enemies : friends, end, timers[i]!, raw),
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
    const shields = mode === "review" && def
      ? players.map((p) => def.shieldAt(p.id, ms)) : undefined;
    const units = timelines.map((f, i) => f(ms, mode, shields?.[i].state ?? "unknown"));
    function facts(id: string) {
      const i = rosterIndex(id);
      const u = units[i]!;
      const base = stateFacts({
        startMs: combat.startTime, recorderId: combat.playerId,
        subjectId: id, atMs: ms, mode,
      }, u, shields?.[i]);
      // Keep health lazy. Only a geometry request in review may consult
      // the next sample. The inspector displays the past point in both modes.
      return Object.assign(base, {
        control: { active: u.controls, locks: u.locks, dr: u.dr, evidence: u.drEvidence },
        cast: u.castEvidence ?? null,
        cooldowns: u.cooldowns,
        cooldown: (spellId: string) => findCooldown(u.cooldowns, spellId),
        position: {
          past: u.positionSample,
          pair() {
            if (mode === "live") return { raw: u.positionSample, selected: u.positionSample };
            let read = positions.get(id);
            if (!read) {
              read = makeReviewPosition(roster[i]!);
              positions.set(id, read);
            }
            return read(ms);
          },
        },
        // Preserve the distinction between a current sample and aged hints.
        vitals: {
          hp: u.hp, maxHp: u.maxHp, hpEstimate: u.hpEstimate, hpHistory: u.hpHistory,
          healthDeath: u.healthDeath, dead: u.dead, sampleLine: u.sampleLine, sampleMs: u.sampleMs,
          damage: u.damage, heal: u.heal, absorb: u.absorb, powers: u.powers,
        },
        effects: u.effects,
        dead: u.dead,
        sample: { ms: u.sampleMs, line: u.sampleLine },
      });
    }
    function unit(id: string) {
      return units[rosterIndex(id)]!;
    }
    function canPress(id: string, spellId: string, target: string) {
      const u = facts(id),
        dest = unit(target),
        actor = combat.units[id]!;
      const blockers = u.control.active.filter(
        (c) =>
          controlRestrictsSpell(c.id, actor, spellId, id === target) === true,
      );
      const mask = spellSchoolMask(spellId);
      const locked =
        mask !== undefined &&
        isSchoolLockableCast(spellId) &&
        u.control.locks.some((l) => schoolLockedBy(mask, l.schoolMask));
      const cd = u.cooldown(spellId);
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
        distance: distanceBetween({ pos: u.position.past.point }, dest),
        locks: u.control.locks,
        lineOfSight: "unknown",
        line: observed?.logLine.lineIndex ?? null,
      };
    }
    return { t, units, unit, canPress, facts };
  }
  // Keep a review-only future endpoint out of the features used by the model.
  function riskAt(t: number) {
    const { units } = at(t, "live");
    if (![4, 6].includes(players.length) || friends.length !== enemies.length)
      return players.map(() => null);
    return scoreRoundRisk(players, units, t);
  }
  return { players, at, cooldownAt, riskAt, duration, deaths };
}

/** Local sensitivity only. Keep the observed 3s history fixed. This cannot
 * estimate changed incoming damage, overheal, follow-up actions or survival. */
export function withoutAbsorption(u: Pick<UnitSnapshot, "absorb" | "maxHp">) {
  return {
    absorbed: u.absorb,
    extraPressurePct: u.maxHp ? (100 * u.absorb) / u.maxHp : null,
  };
}
