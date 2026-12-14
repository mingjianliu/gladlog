import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { getEnglishSpellName } from "../data/spellEffectData";
import { allyCopyRecipient } from "./allyCopyWall";
import { isButtonPress } from "./castCommitSpans";
import { isNoPressRow } from "./castPress";
import {
  isStasisStorableId,
  stasisDoseWalks,
  stasisReplayWindows,
} from "./combatStates";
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
type RescueSkill = {
  id: string;
  name: string;
  observedOnly: boolean;
  observedNow: boolean;
};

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

function castAnchor(casts: readonly ISpellEvent[]) {
  const lines = [
    ...new Set(casts.flatMap((row) => row.logLine.lineIndex ?? [])),
  ].sort((a, b) => a - b);
  return {
    ms: casts[0]!.timestamp,
    line:
      lines.length === 1 &&
      casts.every((row) => row.logLine.lineIndex === lines[0])
        ? lines[0]
        : null,
    lines,
  };
}

const stasisWindowsByActor = new WeakMap<
  ICombatUnit,
  ReturnType<typeof stasisReplayWindows>
>();

export function stasisCastKind(
  actor: ICombatUnit,
  row: ISpellEvent,
  mode: Mode,
): "cast" | "replay" | "uncertain" {
  const { timestamp, lineIndex } = row.logLine;
  let actorWindows = stasisWindowsByActor.get(actor);
  if (!actorWindows) {
    actorWindows = stasisReplayWindows(actor);
    stasisWindowsByActor.set(actor, actorWindows);
  }
  const candidates = actorWindows.filter(
    ({ from, to }) => from <= timestamp && timestamp <= to,
  );
  if (!candidates.length || row.powerCosts?.some(({ cost }) => cost > 0))
    return "cast";
  const seen = (e: { logLine: { timestamp: number; lineIndex?: number } }) =>
    e.logLine.timestamp < timestamp ||
    (e.logLine.timestamp === timestamp &&
      (lineIndex === undefined ||
        e.logLine.lineIndex === undefined ||
        e.logLine.lineIndex <= lineIndex));
  // For the release's own millisecond, respect its line order when present.
  const windows =
    lineIndex !== undefined && candidates.some(({ from }) => from === timestamp)
      ? stasisReplayWindows({
          auraEvents: actor.auraEvents.filter(seen),
        }).filter(({ to }) => timestamp <= to)
      : candidates;
  if (!windows.length) return "cast";

  // A later replay or a later proc/empower row can reassign a dose. Give the
  // shared matcher only the rows available at this press in live mode.
  const input =
    mode === "live"
      ? {
          ...actor,
          auraEvents: actor.auraEvents.filter(seen),
          spellCastEvents: actor.spellCastEvents.filter(seen),
          healOut: actor.healOut.filter(seen),
          empowerStarts: actor.empowerStarts?.filter(seen),
          empowerEnds: actor.empowerEnds?.filter(seen),
          empowerInterrupts: actor.empowerInterrupts?.filter(seen),
        }
      : actor;
  const walks = stasisDoseWalks(input).filter((walk) =>
    windows.some(({ from }) => from === walk.releasedMs),
  );
  const matching = walks.flatMap((walk) =>
    walk.replays.filter((r) => r.spellId === row.spellId && r.ms === timestamp),
  );
  if (
    lineIndex !== undefined &&
    matching.some((r) => r.lineIndex === lineIndex)
  )
    return "replay";
  if (
    matching.length &&
    (lineIndex === undefined || matching.some((r) => r.lineIndex === undefined))
  ) {
    const peers = input.spellCastEvents.filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.srcUnitId === row.srcUnitId &&
        c.spellId === row.spellId &&
        c.logLine.timestamp === timestamp,
    );
    return peers.length === 1 ? "replay" : "uncertain";
  }
  // A missing or unidentifiable storage slot may still have replayed a
  // storable spell. Ordinary casts outside that set remain visible.
  return isStasisStorableId(row.spellId) &&
    windows.some(
      ({ from }) =>
        !walks.some((w) => w.releasedMs === from && w.doses.length === 3),
    )
    ? "uncertain"
    : "cast";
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
  const stasisKinds = {
    live: new WeakMap<ISpellEvent, ReturnType<typeof stasisCastKind>>(),
    review: new WeakMap<ISpellEvent, ReturnType<typeof stasisCastKind>>(),
  };

  function observedPress(actor: ICombatUnit, row: ISpellEvent, mode: Mode) {
    const modes = stasisKinds[mode];
    const kind = modes.get(row) ?? stasisCastKind(actor, row, mode);
    modes.set(row, kind);
    return kind === "cast";
  }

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

  function observedCasts(actorId: string, ms: number, mode: Mode) {
    const actor = source(actorId);
    const friendly = new Set(targets(actorId).map((p) => p.id));
    // Live attributes no success using a companion or replay that had not yet
    // been logged. Review may use later rows to identify a companion effect.
    const rows = (actor.spellCastEvents ?? []).filter(
      (row) => mode === "review" || row.timestamp <= ms,
    );
    return rows.filter(
      (row) =>
        row.timestamp >= start &&
        row.timestamp <= end &&
        row.srcUnitId === actorId &&
        row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        friendly.has(row.destUnitId) &&
        !isNoPressRow(row, rows) &&
        observedPress(actor, row, mode),
    );
  }

  function spellOptions(
    actor: ICombatUnit,
    ms: number,
    casts: readonly ISpellEvent[],
  ) {
    const ids = new Map<string, RescueSkill>(
      (HEALER_REACH_SPELLS[String(actor.spec)] ?? []).map((id) => [
        id,
        {
          id,
          name: getEnglishSpellName(id, id),
          observedOnly: false,
          observedNow: false,
        },
      ]),
    );
    for (const row of casts) {
      const prior = ids.get(row.spellId);
      const observedOnly =
        prior?.observedOnly ?? (!prior && !rescueSpell(row.spellId));
      // Miscellaneous buttons with an explicit allied target belong to the
      // log-only list. Their observations do not admit these spells to the
      // rescue model or to eligibility on another target.
      if (
        observedOnly &&
        (row.destUnitId === actor.id || !isButtonPress(row.spellId))
      )
        continue;
      ids.set(row.spellId, {
        id: row.spellId,
        name: getEnglishSpellName(row.spellId, row.spellName),
        observedOnly,
        observedNow: (prior?.observedNow ?? false) || row.timestamp === ms,
      });
    }
    return [...ids.values()];
  }

  function spells(actor: string, second: number, mode: Mode) {
    const ms = atMs(second);
    return spellOptions(source(actor), ms, observedCasts(actor, ms, mode));
  }

  function observedTargets(
    actorId: string,
    spellId: string,
    second: number,
    mode: Mode = "live",
  ) {
    const ms = atMs(second);
    const casts = observedCasts(actorId, ms, mode);
    const skill = spellOptions(source(actorId), ms, casts).find(
      (s) => s.id === spellId,
    );
    if (!skill?.observedNow) return [];
    return [
      ...new Set(
        casts
          .filter(
            (row) =>
              row.timestamp === ms &&
              row.spellId === spellId &&
              (!skill.observedOnly || row.destUnitId !== actorId),
          )
          .map((row) => row.destUnitId),
      ),
    ];
  }

  function observedTarget(
    actorId: string,
    spellId: string,
    second: number,
    mode?: Mode,
  ) {
    const ids = observedTargets(actorId, spellId, second, mode);
    return ids.length === 1 ? ids[0] : undefined;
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
    const castRows = observedCasts(actorId, ms, mode);
    const skill = spellOptions(actor, ms, castRows).find(
      (s) => s.id === spellId,
    );
    const friendly = targets(actorId).some((p) => p.id === targetId);
    const allowed = friendly && skill !== undefined && !skill.observedOnly;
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
    const nominal =
      !allowed || isPlaceholderReach(spellId)
        ? null
        : spellRangeForCaster(actor, spellId);
    const upper = nominal === null ? null : spellReachToAccuse(actor, spellId);
    const outOfRange = distance !== null && upper !== null && distance > upper;
    let latest: ISpellEvent[] = [];
    if (friendly && skill && (!skill.observedOnly || !same)) {
      for (const row of castRows) {
        if (
          row.timestamp > ms ||
          row.timestamp < (latest[0]?.timestamp ?? start) ||
          row.spellId !== spellId ||
          row.destUnitId !== targetId
        )
          continue;
        if (row.timestamp !== latest[0]?.timestamp) latest = [];
        latest.push(row);
      }
    }
    const lastCast = latest.length ? castAnchor(latest) : null;
    const observation = lastCast?.ms === ms ? lastCast : null;
    const cooldown = allowed ? (press.cd?.state ?? "unknown") : "unknown";
    const cooldownBefore =
      ms > start && (allowed || observation)
        ? (replay
            .at((ms - start - 1) / 1000, mode)
            .canPress(actorId, spellId, targetId).cd?.state ?? "unknown")
        : "unknown";
    const effectTargetId =
      mode === "review" && observation
        ? (allyCopyRecipient(
            actorId,
            latest[0]!,
            targets(actorId).map((p) => source(p.id)),
          )?.id ?? null)
        : null;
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
      cooldownBefore,
      effectTargetId,
      locked: allowed && press.locked,
      controls: allowed ? press.blockers : [],
      castLine: observation?.line ?? null,
      castLines: observation?.lines ?? [],
      observedMs: observation?.ms ?? null,
      lastCast,
      observedOnly: skill?.observedOnly ?? false,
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
      options: spells(p.id, before, mode)
        .filter((spell) => !spell.observedOnly)
        .map((spell) => ({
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
    observedTargets,
    spells,
    inspect,
    firstDeath,
  };
}
