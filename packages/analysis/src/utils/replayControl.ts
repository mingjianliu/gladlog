import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { CHANNELED_SPELL_IDS } from "../data/channeledGenerated";
import {
  ccFullDurationSeconds,
  getEnglishSpellName,
  spellEffectData,
} from "../data/spellEffectData";
import { schoolLockedBy, spellSchoolMask } from "../data/spellSchools";
import { enemySourceIds, lockedSchoolsText } from "./cannotCastIntervals";
import {
  CAST_INTERRUPTED_REASONS,
  CAST_QUEUE_TOLERANCE_MS,
  castBarOutcomesOf,
} from "./castBarOutcomes";
import {
  channelSpans,
  EMPOWER_MAX_HOLD_MS,
  empowerSpans,
  rowIsPressEndingCast,
} from "./castCommitSpans";
import { noPressForUnit } from "./castPress";
import { CANCEL_CC_NEAR_S } from "./castStopEvidence";
import { ccLandingStateAt } from "./ccBreakAnalysis";
import { ccFullDurationForApplication } from "./ccDuration";
import {
  ccLengthIsDrEvidence,
  LOCK_IGNORING_CAST_IDS,
} from "./ccTrinketAnalysis";
import { isStasisReplayCast, stasisReplayWindows } from "./combatStates";
import {
  type ControlApplication,
  controlApplications,
} from "./controlLifecycle";
import {
  buildCcCategoryHistory,
  type CCEntry,
  drLevelNextAt,
  drResetMsAt,
  getDRCategory,
  isNamedDrCategory,
} from "./drAnalysis";
import { hardControlCutEvidence } from "./hardControlCut";
import { kickLockoutSecondsFor } from "./kickLockout";
import { isLockLateOverrideCast } from "./lockLateOverride";
import {
  type CastFailedEvent,
  replayFailuresOf,
} from "./rawStreams";
import { roundEndMs } from "./roundEnd";
import { baseCastSeconds, isSchoolLockableCast } from "./spellMechanics";
import { isDeadAt } from "./unitDeath";

interface CastObservation {
  id: string;
  name: string;
  from: number;
  to: number | null;
  line: number | null;
  endLine?: number | null;
  basis: "bar" | "channel" | "empower";
}
interface ReplayControl {
  controls: {
    id: string;
    name: string;
    from: number;
    to: number | null;
    source: string;
    fromLine?: number | null;
    toLine?: number | null;
  }[];
  dr: Record<string, string | number>;
  drEvidence?: Record<
    string,
    { spellId: string; from: number; line: number | null }
  >;
  locks: {
    id: string;
    school: string;
    schoolMask: number;
    to: number;
    from?: number;
    line?: number | null;
    interruptedSpellId?: string;
  }[];
  casting: string | null;
  castEvidence?: CastObservation | null;
}

type Mode = "live" | "review";

function nameOf(event: { spellId: string; spellName: string }) {
  return getEnglishSpellName(event.spellId, event.spellName);
}

function lastUpperBound(application: ControlApplication, atMs: number): number {
  const { opening, refreshes } = application;
  const anchor = refreshes.reduce(
    (last, refresh) => (refresh.ms <= atMs ? Math.max(refresh.ms, last) : last),
    opening.ms,
  );
  const duration =
    ccFullDurationSeconds(opening.spellId) ??
    spellEffectData[opening.spellId]?.durationSeconds;
  return duration && duration > 0 ? anchor + duration * 1000 : anchor;
}

function activeControl(
  application: ControlApplication,
  atMs: number,
  mode: Mode,
): boolean {
  const { opening, close, uncertainAt } = application;
  if (
    opening.ms > atMs ||
    (close && close.ms <= atMs) ||
    (uncertainAt && uncertainAt.ms <= atMs)
  )
    return false;
  if (mode === "review" && close) return true;
  return atMs <= lastUpperBound(application, atMs);
}

export function makeReplayControl(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  opponents: ICombatUnit[],
  castFailures?: readonly CastFailedEvent[],
): ((atMs: number, mode: Mode) => ReplayControl) & {
  /** where a reading's controls and locks can change, either mode: past an
   * instant they still hold at (`through`), or at an instant itself (`at`) */
  edges: () => { through: number[]; at: number[] };
} {
  const startMs = combat.startTime;
  const reviewEndMs = roundEndMs(combat);
  const units = Object.values(combat.units);
  const unitById = new Map(units.map((u) => [u.id, u]));
  const opponentIds = enemySourceIds(opponents, units);
  const interrupted = hardControlCutEvidence(unit);
  const observed = controlApplications(unit, false);
  const reviewed = controlApplications(unit);
  const categories = new Set(
    unit.auraEvents
      .map((event) => getDRCategory(event.spellId))
      .filter(isNamedDrCategory),
  );
  const reviewHistory = new Map(
    [...categories].map((category) => [
      category,
      buildCcCategoryHistory(
        unit,
        category,
        startMs,
        unitById,
        ccLengthIsDrEvidence,
        reviewEndMs,
        (aura) =>
          ccFullDurationForApplication(
            aura.spellId,
            unitById.get(aura.srcUnitId),
            ccLandingStateAt(unit, aura),
          ),
      ),
    ]),
  );
  const failures = (castFailures ?? replayFailuresOf(combat)).filter(
    (e) => e.unitGuid === unit.id,
  );
  const castRows = (unit.spellCastEvents ?? [])
    .filter(
      (e) =>
        e.srcUnitId === unit.id &&
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
    .sort((a, b) => a.timestamp - b.timestamp);
  const reviewNoPress = noPressForUnit(unit, castRows, reviewEndMs);
  const reviewSuccess = castRows.filter(
    (e) =>
      !reviewNoPress(e) &&
      !isStasisReplayCast(unit, e.spellId, e.timestamp, e.logLine.lineIndex),
  );
  const stasis = stasisReplayWindows(unit);
  const observedSuccess = (atMs: number) => {
    const seen = castRows.filter((e) => e.timestamp <= atMs);
    const noPress = noPressForUnit(unit, seen, atMs);
    return seen.filter(
      (e) =>
        !noPress(e) &&
        !stasis.some((w) => w.from <= e.timestamp && e.timestamp <= w.to),
    );
  };
  const bars = castBarOutcomesOf({ unit, startMs, failed: failures });
  const kicks = (unit.actionIn ?? []).filter(
    (e) =>
      e.logLine.event === LogEvent.SPELL_INTERRUPT &&
      opponentIds.has(e.srcUnitId),
  );
  const castStartMs = bars.map((cast) => ({
    id: cast.id,
    ms: startMs + cast.t * 1000,
  }));
  const locks = kicks.flatMap((e) => {
    const mask = e.extraSpellId && spellSchoolMask(e.extraSpellId);
    const school =
      typeof mask === "number" ? lockedSchoolsText(mask).slice(2, -1) : "";
    if (!mask || !school || !e.extraSpellId) return [];
    const from = e.timestamp;
    const to =
      from +
      1000 *
        kickLockoutSecondsFor(
          e.spellId,
          unit,
          e.extraSpellId,
          from,
          unitById.get(e.srcUnitId),
        );
    const provesEnd = (cast: { id: string; ms: number }) => {
      if (
        cast.ms <= from ||
        cast.ms >= to ||
        !isSchoolLockableCast(cast.id) ||
        LOCK_IGNORING_CAST_IDS.has(cast.id)
      )
        return false;
      const castMask = spellSchoolMask(cast.id);
      return (
        castMask !== undefined &&
        schoolLockedBy(castMask, mask) &&
        !isLockLateOverrideCast(unit, cast.id, cast.ms, {
          atMs: from,
          interruptedSpellId: e.extraSpellId!,
        })
      );
    };
    const earliestEnd = [
      ...reviewSuccess.map((cast) => ({
        id: cast.spellId,
        ms: cast.timestamp,
      })),
      ...castStartMs,
    ]
      .filter(provesEnd)
      .reduce((first, cast) => Math.min(first, cast.ms), to);
    return [
      {
        id: e.spellId,
        from,
        to,
        earliestEnd,
        school,
        schoolMask: mask,
        line: e.logLine.lineIndex ?? null,
        interruptedSpellId: e.extraSpellId,
        provesEnd,
      },
    ];
  });
  const reviewCasts: CastObservation[] = [
    ...bars.flatMap((bar, i) => {
      if (bar.end.kind === "none") return [];
      const from = startMs + Math.round(bar.t * 1000);
      const reportedEnd = startMs + Math.round(bar.end.atS * 1000);
      const next = bars[i + 1];
      const nextFrom = next ? startMs + Math.round(next.t * 1000) : Infinity;
      // A later success may be another press of the same skill. An explicit
      // interruption of this bar wins when it precedes that later success
      // and sits before the next bar in log order.
      const interrupt = kicks
        .filter(
          (e) =>
            e.extraSpellId === bar.id &&
            e.timestamp <= reportedEnd &&
            (e.timestamp > from ||
              (e.timestamp === from &&
                bar.line !== undefined &&
                e.logLine.lineIndex !== undefined &&
                e.logLine.lineIndex > bar.line)) &&
            (e.timestamp < nextFrom ||
              (e.timestamp === nextFrom &&
                next?.line !== undefined &&
                e.logLine.lineIndex !== undefined &&
                e.logLine.lineIndex < next.line)),
        )
        .sort(
          (a, b) =>
            a.timestamp - b.timestamp ||
            (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
        )[0];
      const completed =
        bar.end.kind === "completed" && !interrupt
          ? castRows.find(
              (e) => e.spellId === bar.id && e.timestamp === reportedEnd,
            )
          : undefined;
      return [
        {
          from,
          to: interrupt?.timestamp ?? reportedEnd,
          name: getEnglishSpellName(bar.id, bar.name),
          id: bar.id,
          line: bar.line ?? null,
          endLine:
            interrupt?.logLine.lineIndex ??
            completed?.logLine.lineIndex ??
            null,
          basis: "bar" as const,
        },
      ];
    }),
    ...channelSpans(unit).map((span) => {
      const presses = castRows.filter(
        (e) => e.spellId === span.spellId && e.timestamp === span.castMs,
      );
      const line = presses[0]?.logLine.lineIndex ?? null;
      // The aura span describes the aura. A proven stop can end the
      // commitment earlier, with no change to its aura or later effect rows.
      let stop;
      if (presses.length === 1 && line !== null) {
        const lastMs = Math.min(span.endMs, reviewEndMs);
        // A generic control landing needs the same channel's nearby
        // removal or break to corroborate the stop. Some channels, e.g.
        // Emerald Communion, keep ticking under a control for seconds.
        const auraClosed = span.endedBy === "removed" || span.endedBy === "broken";
        const cc = auraClosed && span.endMs <= reviewEndMs
          ? interrupted(
              Math.max(span.castMs, span.endMs - CANCEL_CC_NEAR_S * 1000),
              line,
              lastMs,
              reviewEndMs,
            )
          : undefined;
        stop = [
          ...(cc && cc.timestamp < span.endMs ? [cc] : []),
          ...kicks.filter((e) =>
            e.destUnitId === unit.id && e.extraSpellId === span.spellId &&
            e.timestamp >= span.castMs && e.timestamp <= lastMs &&
            (e.logLine.lineIndex ?? -Infinity) > line,
          ),
        ].sort((a, b) =>
          a.timestamp - b.timestamp ||
          a.logLine.lineIndex! - b.logLine.lineIndex!,
        )[0];
      }
      return {
        from: span.startMs,
        to: stop?.timestamp ?? span.endMs,
        name: nameOf(span),
        id: span.spellId,
        line,
        ...(stop ? { endLine: stop.logLine.lineIndex ?? null } : {}),
        basis: "channel" as const,
      };
    }),
    ...(empowerSpans(unit) ?? []).map((span) => ({
      from: span.startMs,
      to: span.endMs,
      name: nameOf(span),
      id: span.spellId,
      line: span.startLine ?? null,
      endLine: span.endLine ?? null,
      basis: "empower" as const,
    })),
  ].sort((a, b) => b.from - a.from);

  // Only a success actually owned by the preceding bar can be ignored.
  // Read its prefix once, at the success, so future outcomes cannot adjudicate
  // a live stop. A repeated press after an earlier completion still ends it.
  const queued = new Map<(typeof castRows)[number], boolean>();
  function queuedCompletion(row: (typeof castRows)[number]): boolean {
    const prior = queued.get(row);
    if (prior !== undefined) return prior;
    const seen = (e: { timestamp: number }) => e.timestamp <= row.timestamp;
    const prefix = castBarOutcomesOf({
      unit: {
        id: unit.id,
        castStartEvents: unit.castStartEvents?.filter(seen),
        spellCastEvents: castRows.filter(seen),
        actionIn: kicks.filter(seen),
        auraEvents: [],
        damageIn: [],
        deathRecords: [],
      },
      startMs,
      failed: failures.filter(
        (e) => startMs + e.tSeconds * 1000 <= row.timestamp,
      ),
    });
    const previous = prefix.at(-2);
    const matched =
      previous?.id === row.spellId &&
      previous.end.kind === "completed" &&
      previous.end.queued === true &&
      startMs + Math.round(previous.end.atS * 1000) === row.timestamp &&
      !castRows.some(
        (e) =>
          e !== row &&
          e.timestamp === row.timestamp &&
          e.spellId === row.spellId,
      );
    queued.set(row, matched);
    return matched;
  }

  const liveCasting = (
    atMs: number,
    success: ReturnType<typeof observedSuccess>,
  ): CastObservation | null => {
    const castEnding = success.filter((e) => rowIsPressEndingCast(e, success));
    // Read only the start fields. A later end must never change this lookup.
    const bar = [...bars].reverse().find((s) => startMs + s.t * 1000 <= atMs);
    const empower = [...(unit.empowerStarts ?? [])]
      .reverse()
      .find((e) => e.timestamp <= atMs);
    const channel = [...success]
      .reverse()
      .find((e) => e.timestamp <= atMs && CHANNELED_SPELL_IDS.has(e.spellId));
    const ordered = [
      ...(bar
        ? [
            {
              from: startMs + bar.t * 1000,
              id: bar.id,
              name: bar.name,
              line: bar.line,
              kind: "bar" as const,
            },
          ]
        : []),
      ...(empower
        ? [
            {
              from: empower.timestamp,
              id: empower.spellId,
              name: empower.spellName,
              line: empower.logLine.lineIndex,
              kind: "empower" as const,
            },
          ]
        : []),
      ...(channel
        ? [
            {
              from: channel.timestamp,
              id: channel.spellId,
              name: channel.spellName,
              line: channel.logLine.lineIndex,
              kind: "channel" as const,
            },
          ]
        : []),
    ].sort((a, b) => b.from - a.from || (b.line ?? 0) - (a.line ?? 0));
    const current = ordered[0];
    if (!current || interrupted(current.from, current.line, atMs)) return null;
    const afterStart = (event: {
      timestamp: number;
      logLine: { lineIndex?: number };
    }) =>
      event.timestamp <= atMs &&
      (event.timestamp > current.from ||
        (event.timestamp === current.from &&
          current.line !== undefined &&
          event.logLine.lineIndex !== undefined &&
          event.logLine.lineIndex > current.line));
    if (kicks.some((e) => e.extraSpellId === current.id && afterStart(e)))
      return null;
    if (
      castEnding.some(
        (e) =>
          e.spellId !== current.id &&
          afterStart(e) &&
          !(
            current.kind === "bar" &&
            e.timestamp <= current.from + CAST_QUEUE_TOLERANCE_MS &&
            queuedCompletion(e)
          ),
      )
    )
      return null;
    if (
      failures.some(
        (e) =>
          String(e.spellId) === current.id &&
          CAST_INTERRUPTED_REASONS.has(e.reason.trim()) &&
          e.tSeconds > (current.from - startMs) / 1000 &&
          startMs + e.tSeconds * 1000 <= atMs,
      )
    )
      return null;
    const elapsed = atMs - current.from;
    if (current.kind === "empower") {
      if (
        elapsed > EMPOWER_MAX_HOLD_MS ||
        [...(unit.empowerEnds ?? []), ...(unit.empowerInterrupts ?? [])].some(
          (e) => e.spellId === current.id && afterStart(e),
        )
      )
        return null;
    } else if (current.kind === "bar") {
      const base = baseCastSeconds(current.id);
      if (
        (elapsed > 0 && (base === undefined || elapsed > base * 1000)) ||
        success.some((e) => e.spellId === current.id && afterStart(e))
      )
        return null;
    } else {
      // A channel's own aura is evidence even if the round never records a close.
      const aura = [...unit.auraEvents]
        .reverse()
        .find(
          (e) =>
            e.spellId === current.id &&
            e.srcUnitId === unit.id &&
            e.destUnitId === unit.id &&
            e.timestamp <= atMs,
        );
      const duration = spellEffectData[current.id]?.durationSeconds;
      if (
        !aura ||
        !duration ||
        elapsed > duration * 1000 ||
        (aura.logLine.event !== LogEvent.SPELL_AURA_APPLIED &&
          aura.logLine.event !== LogEvent.SPELL_AURA_REFRESH)
      )
        return null;
    }
    return {
      id: current.id,
      name: getEnglishSpellName(current.id, current.name),
      from: current.from,
      line: current.line ?? null,
      to: null,
      basis: current.kind,
    };
  };

  const read = (atMs: number, mode: Mode): ReplayControl => {
    if (
      atMs < startMs ||
      atMs >= (mode === "review" ? reviewEndMs : combat.endTime) ||
      isDeadAt(unit, atMs)
    )
      return {
        controls: [],
        locks: [],
        dr: {},
        drEvidence: {},
        casting: null,
        castEvidence: null,
      };
    const applications = mode === "review" ? reviewed : observed;
    const controls = applications
      .filter((a) => activeControl(a, atMs, mode))
      .map((a) => ({
        id: a.opening.spellId,
        name: a.opening.spellName,
        from: a.opening.ms,
        to:
          mode === "review" && a.close && a.close.ms <= reviewEndMs
            ? a.close.ms
            : null,
        source: a.opening.source,
        fromLine: a.opening.lineIndex ?? null,
        toLine:
          mode === "review" && a.close && a.close.ms <= reviewEndMs
            ? (a.close.lineIndex ?? null)
            : null,
      }));
    const successAt = mode === "live" ? observedSuccess(atMs) : [];
    const currentLocks = locks.flatMap(
      ({
        id,
        school,
        schoolMask,
        from,
        to,
        earliestEnd,
        provesEnd,
        line,
        interruptedSpellId,
      }) => {
        const cutoff =
          mode === "review" ? Math.min(reviewEndMs, earliestEnd) : to;
        if (atMs < from || atMs >= cutoff) return [];
        if (
          mode === "live" &&
          (castStartMs.some((cast) => cast.ms <= atMs && provesEnd(cast)) ||
            successAt.some((cast) =>
              provesEnd({ id: cast.spellId, ms: cast.timestamp }),
            ))
        )
          return [];
        return [
          {
            id,
            school,
            schoolMask,
            to: cutoff,
            from,
            line,
            interruptedSpellId,
          },
        ];
      },
    );
    const dr: ReplayControl["dr"] = {};
    const drEvidence: NonNullable<ReplayControl["drEvidence"]> = {};
    for (const [category, history] of reviewHistory) {
      if (mode === "review") {
        let i = history.length - 1;
        while (i >= 0 && history[i]!.applyMs > atMs) i--;
        const latest = history[i];
        if (latest) {
          dr[category] = drLevelNextAt(history, atMs);
          drEvidence[category] = {
            spellId: latest.spellId,
            from: latest.applyMs,
            line: latest.applyLine ?? null,
          };
        }
        continue;
      }
      const prior = observed.filter(
        (a) =>
          a.opening.ms <= atMs && getDRCategory(a.opening.spellId) === category,
      );
      const resetMs = drResetMsAt(atMs);
      if (
        prior.some(
          (a) =>
            (!a.close || a.close.ms > atMs) &&
            (a.opening.event !== LogEvent.SPELL_AURA_APPLIED ||
              (a.uncertainAt && a.uncertainAt.ms <= atMs) ||
              atMs > lastUpperBound(a, atMs)) &&
            atMs - lastUpperBound(a, atMs) <= resetMs,
        )
      )
        continue;
      const known: CCEntry[] = prior
        .filter((a) => a.opening.event === LogEvent.SPELL_AURA_APPLIED)
        .map((a) => ({
          applyMs: a.opening.ms,
          removeMs:
            a.close && a.close.ms <= atMs
              ? a.close.ms
              : Math.min(atMs, lastUpperBound(a, atMs)),
          spellId: a.opening.spellId,
          srcUnitId: a.opening.source,
        }));
      if (known.length) dr[category] = drLevelNextAt(known, atMs);
    }
    for (const a of mode === "live" ? observed : []) {
      const category = getDRCategory(a.opening.spellId);
      if (
        dr[category] === undefined ||
        a.opening.ms > atMs ||
        a.opening.event !== LogEvent.SPELL_AURA_APPLIED ||
        (drEvidence[category]?.from ?? -Infinity) > a.opening.ms
      )
        continue;
      drEvidence[category] = {
        spellId: a.opening.spellId,
        from: a.opening.ms,
        line: a.opening.lineIndex ?? null,
      };
    }
    const castEvidence =
      mode === "review"
        ? (reviewCasts.find((c) => c.from <= atMs && atMs < (c.to ?? atMs)) ??
          null)
        : liveCasting(atMs, successAt);
    return {
      controls,
      dr,
      drEvidence,
      locks: currentLocks,
      casting: castEvidence?.name ?? null,
      castEvidence,
    };
  };
  const edges = () => {
    const applications = [...observed, ...reviewed];
    // every refresh moves the ordinary limit; an unclosed control stands
    // through it
    const landings = applications.flatMap((a) =>
      [a.opening, ...a.refreshes].map((r) => ({ a, ms: r.ms })),
    );
    return {
      through: landings.map(({ a, ms }) => lastUpperBound(a, ms)),
      at: [
        ...landings.map(({ ms }) => ms),
        ...applications.flatMap((a) => [
          ...(a.close ? [a.close.ms] : []),
          ...(a.uncertainAt ? [a.uncertainAt.ms] : []),
        ]),
        ...locks.flatMap((l) => [l.from, l.to, l.earliestEnd]),
      ],
    };
  };
  return Object.assign(read, { edges });
}
