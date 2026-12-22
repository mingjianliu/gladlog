import { spellEffectData } from "@gladlog/analysis/src/data/spellEffectData";
import { CAST_WHILE_CHANNELING_SPELL_IDS } from "@gladlog/analysis/src/data/spellStateAttrsGenerated";
import { sampleBoundary } from "@gladlog/analysis/src/utils/binarySearch";
import { CAST_INTERRUPTED_REASONS } from "@gladlog/analysis/src/utils/castBarOutcomes";
import {
  CHANNEL_AURA_LAG_MS,
  CHANNEL_AURA_LEAD_MS,
  pressRidesAlong,
  rowIsPressEndingCast,
} from "@gladlog/analysis/src/utils/castCommitSpans";
import { hardControlCut } from "@gladlog/analysis/src/utils/hardControlCut";
import { isAutomaticCastRow } from "@gladlog/analysis/src/utils/pressRow";
import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import { resyncBatchWitnessAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { isInstantCast } from "@gladlog/analysis/src/utils/spellMechanics";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import type { ActionTimingRead } from "./actionTiming";
import type { AlternativeConstraint } from "./alternatives";

const SOOTHING = "115175";
// Spell 115175 in 12.1.7 explicitly names these two instant casts on
// the channel recipient. Sheilun's Gift also rides the channel (same
// target, SpellMisc 9:20, continued ticks), without assuming its cast time.
const instant = new Set(["116670", "124682"]);
function aligned(id: string) {
  return (
    (instant.has(id) || id === "399491") &&
    CAST_WHILE_CHANNELING_SPELL_IDS.has(id)
  );
}
type Active = { id: string; basis: string; from: number; line: number | null };
type Read = { commitment: AlternativeConstraint; timing?: ActionTimingRead };
type Row = { timestamp: number; logLine: { lineIndex?: number } };
const time = (r: Row) => r.timestamp;
const order = (a: Row, b: Row) =>
  time(a) - time(b) || (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0);
const prefix = <T extends Row>(a: T[], ms: number) =>
  a.slice(0, sampleBoundary(a, ms, time, true));
const raw = (row: Row) => "L" + row.logLine.lineIndex;

/** A live correction scoped to Soothing Mist. No later ticks, review
 * spans or aura closing times are used to price an earlier decision. */
export function buildActionChannel(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  failures: readonly CastFailedEvent[] | null,
  clock: (ms: number) => number | null,
) {
  const actor = unit.id;
  const interrupted = hardControlCut(unit);
  const self = (e: ISpellEvent) =>
    e.srcUnitId === actor &&
    e.timestamp >= combat.startTime &&
    e.timestamp <= combat.endTime;
  const casts = unit.spellCastEvents
    .filter((r) => self(r) && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
    .sort(order);
  const sources = casts.filter((e) => e.spellId === SOOTHING);
  const starts = (unit.castStartEvents ?? []).filter(
    (r) => self(r) && r.logLine.event === LogEvent.SPELL_CAST_START,
  );
  const kicks = unit.actionIn.filter(
    (r) =>
      r.destUnitId === actor &&
      r.logLine.event === LogEvent.SPELL_INTERRUPT &&
      r.extraSpellId === SOOTHING,
  );
  const stops = (failures ?? [])
    .filter(
      (r) =>
        r.unitGuid === actor &&
        String(r.spellId) === SOOTHING &&
        CAST_INTERRUPTED_REASONS.has(r.reason.trim()),
    )
    .map((r) => combat.startTime + Math.round(r.tSeconds * 1000));
  const auraCache = new Map<string, ICombatUnit["auraEvents"]>();
  function opening(owner: ICombatUnit, cast: ISpellEvent, ms: number) {
    let events = auraCache.get(owner.id);
    if (!events) {
      events = owner.auraEvents
        .filter(
          (a) =>
            a.srcUnitId === actor &&
            a.destUnitId === owner.id &&
            a.spellId === SOOTHING &&
            a.timestamp >= combat.startTime,
        )
        .sort(order);
      auraCache.set(owner.id, events);
    }
    const end = sampleBoundary(events, ms, time, true);
    // Tie the opening itself to this press. A refresh can extend an
    // uninterrupted episode, but cannot bridge a removal or reapplication.
    let i = sampleBoundary(
      events,
      cast.timestamp - CHANNEL_AURA_LEAD_MS,
      time,
      false,
    );
    if (i >= end) return;
    // A rapid retarget can close the preceding channel one raw line
    // before the new aura. Require a fresh APPLIED, never a REFRESH,
    // and an unambiguous order even when both casts share a timestamp.
    const prior = events[i]!;
    const reopened = prior.logLine.event === LogEvent.SPELL_AURA_REMOVED;
    if (reopened) {
      i++;
      if (
        prior.logLine.lineIndex === undefined ||
        order(prior, cast) >= 0 ||
        i >= end ||
        events[i]!.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        order(prior, events[i]!) >= 0
      )
        return;
    }
    const first = events[i]!;
    if (
      first.timestamp > cast.timestamp + CHANNEL_AURA_LAG_MS ||
      (first.logLine.event !== LogEvent.SPELL_AURA_APPLIED &&
        first.logLine.event !== LogEvent.SPELL_AURA_REFRESH)
    )
      return;
    for (let j = i + 1; j < end; j++)
      if (events[j]!.logLine.event !== LogEvent.SPELL_AURA_REFRESH) return;
    const episode = events.slice(i, end);
    if (
      episode.some(
        (row) =>
          row.logLine.lineIndex === undefined ||
          (resyncBatchWitnessAt(owner, row.timestamp) ?? Infinity) <= ms,
      )
    )
      return;
    return {
      timestamp: first.timestamp,
      firstEvidenceMs: prior.timestamp,
      refs: [...(reopened ? [raw(prior)] : []), ...episode.map(raw)],
    };
  }
  function read(ms: number) {
    const press = sources[sampleBoundary(sources, ms, time, true) - 1];
    const duration = spellEffectData[SOOTHING]?.durationSeconds;
    if (
      !press ||
      press.logLine.lineIndex === undefined ||
      !duration ||
      ms >= press.timestamp + duration * 1000 ||
      ms > combat.endTime
    )
      return;
    const target = combat.units[press.destUnitId];
    if (!target) return;
    const from = opening(unit, press, ms);
    const to = target === unit ? from : opening(target, press, ms);
    if (!from || !to) return;
    const since = clock(ms);
    if (
      since === null ||
      since >
        Math.min(press.timestamp, from.firstEvidenceMs, to.firstEvidenceMs)
    )
      return;
    const after = (r: Row) => order(r, press) > 0 && r.timestamp <= ms;
    if (
      interrupted(press.timestamp, press.logLine.lineIndex, ms) ||
      kicks.some(after) ||
      stops.some((t) => t >= press.timestamp && t <= ms) ||
      (unit.empowerStarts ?? []).some(after)
    )
      return;
    const visible = prefix(casts, ms);
    const parallel: ISpellEvent[] = [];
    for (const row of visible) {
      if (
        !after(row) ||
        isAutomaticCastRow(row) ||
        !rowIsPressEndingCast(row, visible)
      )
        continue;
      if (
        !aligned(row.spellId) ||
        row.destUnitId !== target.id ||
        row.logLine.lineIndex === undefined
      )
        return;
      parallel.push(row);
    }
    // Instant START + SUCCESS can straddle the millisecond boundary.
    // Require consecutive raw lines of one spell, never an open bar.
    const bars = starts.filter(after);
    const paired = new Set<ISpellEvent>();
    for (const bar of bars) {
      const line = bar.logLine.lineIndex;
      if (line === undefined) return;
      const success = parallel.find(
        (row) =>
          row.spellId === bar.spellId &&
          row.logLine.lineIndex === line + 1 &&
          row.timestamp >= bar.timestamp &&
          row.timestamp <= bar.timestamp + 1,
      );
      if (!success || paired.has(success)) return;
      paired.add(success);
    }
    return {
      press,
      target: target.id,
      continued: parallel.length > 0,
      refs: [
        actor + "@" + press.timestamp + "/" + SOOTHING,
        target.id + "@" + to.timestamp,
        raw(press),
        ...from.refs,
        ...to.refs,
        ...bars.map(raw),
        ...parallel.map(raw),
      ],
    };
  }
  const cache = new Map<number, ReturnType<typeof read>>();
  return (
    id: string,
    target: string,
    ms: number,
    deadline: number,
    active?: Active | null,
  ): Read => {
    const key = actor + "@" + ms + "/" + id;
    function original(): Read {
      return {
        commitment: active
          ? {
              key: "commitment",
              state: "unknown",
              required: true,
              reason:
                "Has an active " +
                active.basis +
                ": would have to verify a parallel press or replace that action",
              refs: [key, ...(active.line == null ? [] : ["L" + active.line])],
            }
          : {
              key: "commitment",
              state: "supported",
              required: true,
              reason: "No modeled active cast commitment",
              refs: [key],
            },
      };
    }
    if (
      !sources.length ||
      (active && (active.id !== SOOTHING || active.basis !== "channel"))
    )
      return original();
    if (!cache.has(ms)) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(ms, read(ms));
    }
    const live = cache.get(ms);
    if (
      !live ||
      (active
        ? active.from !== live.press.timestamp ||
          active.line !== live.press.logLine.lineIndex
        : !live.continued)
    )
      return original();
    const refs = [...new Set([key, ...live.refs])];
    // The aura pair alone cannot exclude an unrecorded interruption,
    // even when a parallel heal has ended the modeled commitment.
    if (failures === null) {
      return {
        commitment: {
          key: "commitment",
          state: "unknown",
          required: true,
          code: "soothing-channel-history-missing",
          reason: "Missing interruption history for a possible Soothing Mist channel",
          refs,
        },
      };
    }
    const matching = aligned(id) && target === live.target;
    if (
      !matching &&
      !(
        pressRidesAlong(id) &&
        isInstantCast(id) &&
        !isAutomaticCastRow({ spellId: id })
      )
    ) {
      if (active) return original();
      return {
        commitment: {
          key: "commitment",
          state: "unknown",
          required: true,
          code: "soothing-channel-continued",
          reason:
            "A parallel heal left Soothing Mist active. Replacing or cancelling this channel is unverified",
          refs,
        },
      };
    }
    refs.push("DB2:SpellMisc/" + id + "/9:20");
    const result: Read = {
      commitment: {
        key: "commitment",
        state: "supported",
        required: true,
        code: "soothing-channel-parallel",
        reason: matching
          ? "This heal can accompany Soothing Mist on its recorded recipient"
          : "An independent instant may ride this channel; cooldown and target checks remain separate",
        refs,
      },
    };
    if (
      matching &&
      instant.has(id) &&
      ms < deadline &&
      Number.isFinite(deadline)
    )
      result.timing = {
        key: "castTime",
        state: "supported",
        required: true,
        code: "soothing-target-instant",
        reason:
          "Soothing Mist permits this instant on its channel target. Delivery remains separate",
        refs: [...refs, "DB2:Spell/" + SOOTHING],
        earliestFinishMs: ms,
        latestFinishMs: ms,
      };
    return result;
  };
}
