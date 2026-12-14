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
import {
  getSortedAdvancedActions,
  STALE_MAX_HP_LOOKBACK_MS,
  staleMaxHpNewMax,
} from "./advancedActions";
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
import { replayHealthEstimate, replayHealthHistory } from "./replayHealthEstimate";
import { pastPositionAt } from "./replayPosition";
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
  const samples = getSortedAdvancedActions(unit).filter(
    (s) => s.advancedActorId === unit.id,
  );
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
    // Conversion can correct the max with later evidence for retrospective readers.
    let max =
      mode === "live"
        ? (s?.advancedActorLoggedMaxHp ?? s?.advancedActorMaxHp)
        : s?.advancedActorMaxHp;
    let healthCapWitness: { ms: number; line: number | null } | null = null;
    // Keep the original current HP and sample anchor. Require the new cap's log row.
    if (
      mode === "review" &&
      s &&
      max !== undefined &&
      s.advancedActorCurrentHp > max
    ) {
      const repaired = staleMaxHpNewMax(unit).get(s);
      if (repaired !== undefined && repaired >= s.advancedActorCurrentHp) {
        for (let i = index + 1; i < samples.length; i++) {
          const witness = samples[i]!;
          if (
            witness.timestamp > endMs ||
            witness.timestamp - s.timestamp > STALE_MAX_HP_LOOKBACK_MS
          )
            break;
          if (
            (witness.advancedActorLoggedMaxHp ?? witness.advancedActorMaxHp) !==
            repaired
          )
            continue;
          max = repaired;
          healthCapWitness = {
            ms: witness.timestamp,
            line: witness.logLine.lineIndex ?? null,
          };
          break;
        }
      }
    }
    const maxHp = max !== undefined && max > 0 ? max : null;
    const hpRatio =
      maxHp &&
      s &&
      s.advancedActorCurrentHp >= 0 &&
      s.advancedActorCurrentHp <= maxHp
        ? s.advancedActorCurrentHp / maxHp
        : null;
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
    return {
      sampleMs: last?.timestamp ?? null,
      sampleLine: last?.logLine.lineIndex ?? null,
      hp,
      maxHp,
      healthCapWitness,
      healthDeath: hp === null ? (deathEvidence?.(ms) ?? null) : null,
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
  type TrackedEffect = Effect & { pairable: boolean; pairedRemoval: boolean };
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
    const relisted =
      ev === LogEvent.SPELL_AURA_APPLIED && isResyncBatchAt(u, a.timestamp);
    const previous = lastClosed.get(k);
    const reopensAtRemoval = previous?.closed === a.timestamp;
    if (previous && reopensAtRemoval) previous.pairedRemoval = false;
    const duration = buffFullDurationForCaster(id, src, a.timestamp);
    const row = {
      ...identity,
      until: relisted
        ? Math.max(a.timestamp, p?.until ?? 0)
        : a.timestamp + (duration ?? 0) * 1000,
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
        (ms <= e.until ||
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
    vitals = vitalTimeline(u, endMs),
    effects = effectsOf(combat, u);
  return (ms: number, mode: Mode) => ({
    ...vitals(ms, mode),
    ...control(ms, mode),
    cooldowns: cds(ms, mode),
    effects: effects(ms, mode),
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
    makeUnit(combat, u, i < friends.length ? enemies : friends, end, def, raw),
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
