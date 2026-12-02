import { LogEvent } from "@gladlog/parser-compat";

import { SHAPESHIFT_FORM_AURA_IDS } from "../data/shapeshiftFormsGenerated";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "./castRowLag";

/**
 * auraRebroadcast.ts -- the two row-level readings every aura consumer
 * filters through before pairing APPLIED / REMOVED: a re-broadcast pair is
 * one aura (`dropAuraRebroadcasts`), and a BROKEN line its REMOVED follows is
 * not the aura's end (`supersededAuraBreaks`). A leaf module (imports only
 * parser-compat and one generated data set) so `buffDuration.ts` can read them without the
 * buffDuration ↔ auraIntervals import cycle; `auraIntervals.ts` re-exports
 * them for its existing importers.
 */

/** The 50 ms SPELL_DISPEL ↔ SPELL_AURA_REMOVED pairing tolerance, shared by
 * every removal matcher (`dispelAnalysis.ts` B11, `auraEndFromLog`, the
 * stack walk in `buffDuration.ts`). */
export const ALLY_DISPEL_MATCH_TOLERANCE_S = 0.05;

/**
 * How far apart the REMOVED and the APPLIED of one re-broadcast can sit, in
 * the parsed (whole-millisecond) timestamps. The log writes four decimals, so
 * the two lines of one re-broadcast straddle a millisecond boundary about one
 * time in ten (f4da82c5: one Sleep Walk cast, REMOVED 10.1853 / APPLIED
 * 10.1863 — two `(0s)` CC lines and an extra DR step). Measured on the 60 raw
 * logs of the 2026-10-08 re-eval, REMOVED → APPLIED of one aura with no cast of
 * it in between, on players: 7,032 at 0 ms, 666 at 1 ms, 72 at 2–5 ms, then
 * 2,541 at 6–50 ms. Every CC among them is at 0 or 1 ms (Sleep Walk, Chaos
 * Nova, Void Nova, Oppressing Roar, Mighty Bash); the 2–5 ms band is poisons
 * and proc stacks re-applying, the band beyond it ground effects pulsing
 * (Consecration) — real ends and re-applications.
 */
export const AURA_REBROADCAST_GAP_MS = 1;

/**
 * Pipeline T417: the re-broadcast gap of a shapeshift form's own aura
 * (`SHAPESHIFT_FORM_AURA_IDS`, DB2 EffectAura 36). A form is re-sent while it
 * runs — Ancient of Lore 473909 around the druid's own presses of the form's
 * spells (Blossom Burst, Mass Blooming) — and the two lines can sit 2–3 ms
 * apart (352b7bd2 r5 / r6: a false `[BUFF FADED] … ended after 11.1 of 12s`
 * and a `(no press)` line). Measured on the raw 605 | 1215 logs, REMOVED →
 * APPLIED of one aura 2–5 ms apart: 683 | 550 pairs, of which form auras are
 * 4 | 0 (Ancient of Lore 3, Cat Form 1 — around an Incarnation: Avatar of
 * Ashamane press, the form never dropped); every other one is the band
 * above (poisons, proc stacks: real re-applications) and keeps
 * `AURA_REBROADCAST_GAP_MS`.
 */
export const FORM_AURA_REBROADCAST_GAP_MS = 5;

/** The REMOVED → APPLIED gap within which one aura's two lines are a
 * re-broadcast: `FORM_AURA_REBROADCAST_GAP_MS` for a shapeshift form's own
 * aura, `AURA_REBROADCAST_GAP_MS` for every other. The pairing sees aura rows
 * only, so a form re-pressed inside 5 ms reads as continuing for every
 * reader that relies on the pairing alone (`dropAuraRebroadcasts`). Where
 * casts are read, `castBacksReapplication` (T331) re-anchors a cast-backed
 * pair as a re-press only when the cast row names the aura's unit — and a
 * form's press does not: Ancient of Lore's SPELL_CAST_SUCCESS rows carry a
 * zero destination GUID (352b7bd2), so that re-anchoring never fires for it
 * either (codex 85-tk-L3-T417-1 #1, recorded). Corpus: form pairs 2–5 ms
 * apart with a cast of the form between, 0 | 0 on 605 | 1215 (T417; the
 * foreman's ruling 2026-11-30: not threading casts into the pairing). */
export function auraRebroadcastGapMs(
  spellId: string | null | undefined,
): number {
  return spellId && SHAPESHIFT_FORM_AURA_IDS.has(spellId)
    ? FORM_AURA_REBROADCAST_GAP_MS
    : AURA_REBROADCAST_GAP_MS;
}

/**
 * An aura the game RE-BROADCASTS — `SPELL_AURA_REMOVED` and then
 * `SPELL_AURA_APPLIED` of the same spell, source and target within
 * `AURA_REBROADCAST_GAP_MS` (a Dracthyr visage swap, leaving stealth, Sleep
 * Walk's two phases) — is one continuous aura, not an end and a new press.
 * Reliability rounds 2–3 (W2e / N6: d78f a second CC, 3306 "Obsidian Scales
 * ended early", ba44 one Ironbark rendered as two); FT-T08 widened "the same
 * millisecond" to the gap above. Returns the events with every such
 * REMOVED/APPLIED pair dropped, order preserved. The one predicate every aura
 * consumer filters through.
 */
export function dropAuraRebroadcasts<
  T extends {
    spellId?: string | null;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(
  events: readonly T[],
  /** a REMOVED → APPLIED pair this says is a NEW application is kept (the
   * control path: a recast its source logged — fact1215 112-1) */
  isNewApplication?: (removed: T, applied: T) => boolean,
): T[] {
  const pairs = rebroadcastPairs(events, isNewApplication);
  if (pairs.length === 0) return [...events];
  const drop = new Set<T>();
  for (const [applied, removed] of pairs) {
    drop.add(applied);
    drop.add(removed);
  }
  return events.filter((a) => !drop.has(a));
}

/** The REMOVED → APPLIED pairs `dropAuraRebroadcasts` drops, each APPLIED
 * with its REMOVED, in log order: the one pairing, shared with
 * `withReapplicationRefreshes` (codex 85-tk-L8-T331-1 #3). */
function rebroadcastPairs<
  T extends {
    spellId?: string | null;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(
  events: readonly T[],
  /** a REMOVED → APPLIED pair this says is a NEW application is kept (the
   * control path: a recast its source logged — fact1215 112-1) */
  isNewApplication?: (removed: T, applied: T) => boolean,
): Array<[applied: T, removed: T]> {
  const key = (a: T) =>
    `${a.spellId}|${a.srcUnitId ?? ""}|${a.destUnitId ?? ""}`;
  // A rebroadcast is a REMOVED FOLLOWED BY an APPLIED (log order). An APPLIED
  // then a REMOVED at the same ms is a duplicate application and then the
  // real end — codex review of batch 9: Ironbark applied at 10 s, a duplicate
  // APPLIED and its actual REMOVED at 14 s read as [10, 22].
  const pendingRemoved = new Map<string, T[]>();
  /** each paired APPLIED with its REMOVED, in log order — a list, not a
   * map: an APPLIED object passed twice pairs twice (codex
   * 85-tk-L8-T331-1b) */
  const pairs: Array<[T, T]> = [];
  for (const a of events) {
    if (!a.spellId) continue;
    const k = key(a);
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      pendingRemoved.set(k, [...(pendingRemoved.get(k) ?? []), a]);
    } else if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      // only a REMOVED no older than the gap is this APPLIED's other half.
      // One stamped AFTER this APPLIED (the log's timestamps step back now
      // and then) is not its half, but stays pending for the APPLIED that
      // follows it — codex post-hoc review of FT-T08 step 1.
      const pending = (pendingRemoved.get(k) ?? []).filter(
        (r) => a.timestamp - r.timestamp <= auraRebroadcastGapMs(a.spellId),
      );
      const at = pending.findIndex(
        (r) =>
          a.timestamp >= r.timestamp && !(isNewApplication?.(r, a) ?? false),
      );
      if (at >= 0) {
        pairs.push([a, pending[at]!]);
        pending.splice(at, 1);
      }
      pendingRemoved.set(k, pending);
    }
  }
  return pairs;
}

/**
 * pipeline T331: how far before a re-broadcast pair's APPLIED the source's
 * own cast of the aura (same id or same name) on that unit can be logged
 * for the pair to be that cast re-applying it. The game writes a DoT
 * pressed again on its own copy as REMOVED + APPLIED inside one
 * millisecond, with no REFRESH row (Garrote 833 of 834 | 331 of 331
 * re-presses with neither a stating row nor a miss, Wither 482 of 483 |
 * 471 of 473; jobs T331-1..3, 605 | 12.1.5).
 */
export const REAPPLY_CAST_LEAD_MS = 500;

/**
 * pipeline T331: is a re-broadcast pair's APPLIED a re-application — a cast
 * of the aura (same id or same name) by its source on that unit, logged
 * before the APPLIED (on its millisecond, by line: codex 85-tk-L8-T331-1
 * #4) and at most `REAPPLY_CAST_LEAD_MS` before it. `casts` are the
 * source's cast rows. One predicate for `withReapplicationRefreshes` and
 * scan5/t290's cast-backed pair counter (bundle B review 80-WSL-BWB-2 #7:
 * its own 500 ms comparison dropped the line order).
 */
export function castBacksReapplication(
  applied: {
    spellId?: string | null;
    spellName?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { lineIndex?: number };
  },
  casts:
    | ReadonlyArray<{
        spellId?: string | null;
        spellName?: string;
        destUnitId?: string;
        logLine: { event: string; timestamp: number; lineIndex?: number };
      }>
    | undefined,
): boolean {
  const a = applied;
  return (casts ?? []).some(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.destUnitId === a.destUnitId &&
      (c.spellId === a.spellId ||
        (!!a.spellName && c.spellName === a.spellName)) &&
      (c.logLine.timestamp < a.timestamp ||
        (c.logLine.timestamp === a.timestamp &&
          (c.logLine.lineIndex === undefined ||
            a.logLine.lineIndex === undefined ||
            c.logLine.lineIndex < a.logLine.lineIndex))) &&
      a.timestamp - c.logLine.timestamp <= REAPPLY_CAST_LEAD_MS,
  );
}

/**
 * pipeline T331 (user ruling 2026-11-28, scope Q): a re-broadcast pair
 * (`dropAuraRebroadcasts`) whose APPLIED has a cast of the aura by its
 * source on that unit in the `REAPPLY_CAST_LEAD_MS` before it is a
 * re-application, and the readers re-anchor there as on a REFRESH: the
 * pair becomes one REFRESH row (a copy of the APPLIED, its REMOVED
 * dropped). Every other pair stays for `dropAuraRebroadcasts` to drop.
 * Returns `events` itself when nothing changes. `castsOf` gives a source's
 * cast rows (undefined: unknown source, no pair re-anchors).
 */
export function withReapplicationRefreshes<
  T extends {
    spellId?: string | null;
    spellName?: string;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string; timestamp?: number; lineIndex?: number };
  },
>(
  events: readonly T[],
  castsOf: (srcUnitId: string | undefined) =>
    | ReadonlyArray<{
        spellId?: string | null;
        spellName?: string;
        destUnitId?: string;
        logLine: { event: string; timestamp: number; lineIndex?: number };
      }>
    | undefined,
): readonly T[] {
  const pairs = rebroadcastPairs(events);
  if (pairs.length === 0) return events;
  const removedOf = new Map<T, T>();
  const taken = new Set<T>();
  for (const [a, half] of pairs) {
    if (!castBacksReapplication(a, castsOf(a.srcUnitId))) continue;
    taken.add(half);
    removedOf.set(a, half);
  }
  if (removedOf.size === 0) return events;
  const out: T[] = [];
  for (const a of events) {
    if (taken.has(a)) continue;
    out.push(
      removedOf.has(a)
        ? {
            ...a,
            logLine: { ...a.logLine, event: LogEvent.SPELL_AURA_REFRESH },
          }
        : a,
    );
  }
  return out;
}

/**
 * How long after a `SPELL_AURA_BROKEN[_SPELL]` line the aura's own
 * `SPELL_AURA_REMOVED` can follow and still be that application's end.
 * Measured on the 60 raw logs of the 2026-10-08 re-eval, auras on players,
 * first BROKEN → REMOVED of the same aura (2,233 applications with a BROKEN
 * line): 1,597 within 1 ms and 313 more within 50 ms (a CC breaking — the
 * BROKEN line is the end, to within a frame), 27 within 250 ms, 296 between
 * 250 ms and 617 ms, none later. The late ones are three roots — Frost Nova
 * 122, Ice Nova 157997, the Water Elemental's Freeze 33395 — which log a
 * BROKEN_SPELL for each damaging hit (2.6 lines per application) and stay on
 * the target about half a second longer. 23 applications had a BROKEN and no
 * REMOVED before the aura's next APPLIED.
 */
export const AURA_BREAK_TO_REMOVED_MS = 1_000;

interface AuraBreakPairing {
  superseded: Set<unknown>;
  /** each REMOVED event → the BROKEN lines it superseded, in log order */
  before: Map<unknown, unknown[]>;
}
const auraBreakPairingCache = new WeakMap<object, AuraBreakPairing>();

function auraBreakPairing<
  T extends {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(events: readonly T[]): AuraBreakPairing {
  const cached = auraBreakPairingCache.get(events);
  if (cached) return cached;
  const pending = new Map<string, T[]>();
  const pairing: AuraBreakPairing = {
    superseded: new Set(),
    before: new Map(),
  };
  for (const a of events) {
    if (!a.spellId) continue;
    const ev = a.logLine.event;
    const k = `${a.spellId}|${a.destUnitId ?? ""}`;
    if (
      ev === LogEvent.SPELL_AURA_BROKEN ||
      ev === LogEvent.SPELL_AURA_BROKEN_SPELL
    ) {
      pending.set(k, [...(pending.get(k) ?? []), a]);
    } else if (ev === LogEvent.SPELL_AURA_REMOVED) {
      const mine = (pending.get(k) ?? []).filter((b) => {
        const gap = a.timestamp - b.timestamp;
        return gap >= 0 && gap <= AURA_BREAK_TO_REMOVED_MS;
      });
      for (const b of mine) pairing.superseded.add(b);
      if (mine.length > 0) pairing.before.set(a, mine);
      pending.delete(k);
    } else if (ev === LogEvent.SPELL_AURA_APPLIED) {
      pending.delete(k);
    }
  }
  auraBreakPairingCache.set(events, pairing);
  return pairing;
}

/**
 * The BROKEN / BROKEN_SPELL events that are NOT their aura's end: the aura's
 * own REMOVED follows on the same unit within `AURA_BREAK_TO_REMOVED_MS`, with
 * no APPLIED of it in between. An aura ends at its REMOVED; a BROKEN line says
 * what broke it (FT-T08 step 2). A BROKEN with no REMOVED after it stays the
 * end — the log lost the REMOVED line.
 *
 * Keyed by spell and target only: a BROKEN line's source is the breaker, not
 * the aura's caster. Memoised on the events array (callers pass a unit's own
 * `auraEvents`, some once per window).
 */
export function supersededAuraBreaks<
  T extends {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(events: readonly T[]): ReadonlySet<T> {
  return auraBreakPairing(events).superseded as ReadonlySet<T>;
}

/**
 * For a REMOVED event, the BROKEN / BROKEN_SPELL lines of the same aura on
 * the same unit that it superseded (`supersededAuraBreaks`), in log order —
 * what hit the aura before it ended. Empty when the aura simply ended. Tied
 * to that one REMOVED event: a reader that carries "this removal was a
 * break" over from the skipped BROKEN line reads it here, never from a flag
 * of its own (a per-spell flag leaks into the next application when a filter
 * drops the REMOVED it was meant for).
 */
export function auraBreaksBeforeRemoved<
  T extends {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(events: readonly T[], removed: T): readonly T[] {
  return (auraBreakPairing(events).before.get(removed) ?? []) as T[];
}

/** `events` without the BROKEN lines that are not their aura's end
 * (`supersededAuraBreaks`) — for a reader that closes an aura on REMOVED /
 * BROKEN / BROKEN_SPELL. A reader that wants to know WHAT broke an aura
 * reads the unfiltered events. */
export function dropSupersededAuraBreaks<
  T extends {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(events: readonly T[]): T[] {
  const superseded = supersededAuraBreaks(events);
  return superseded.size === 0
    ? [...events]
    : events.filter((a) => !superseded.has(a));
}

/**
 * Pipeline T397 (coordinator ruling 2026-11-30, X (i)): what a REMOVED of a
 * press's aura means for how long the press's effect lasted — one predicate
 * for the `[PRESS]` line's overlap reading (`offListPress.ts`, A1: does an
 * earlier press of it still run?) and the gate that measures the line
 * (`scan5/offListPress.ts` lastsBeyond / early end).
 *
 *  - `end`: the aura ended (no APPLIED of it from the same source re-states
 *    it within `auraRebroadcastGapMs` of the aura — a shapeshift form's own
 *    wider bound, T417 / codex 80-WSL-BWC-1 #10 — never stamped before the
 *    REMOVED).
 *  - `later-press`: a re-statement with a press of the spell by the presser
 *    around it — its cast row up to `REAPPLY_CAST_LEAD_MS` before the pair
 *    (T331's reading) or up to `AURA_BEFORE_CAST_ROW_MAX_MS` after it
 *    (12.1.5 writes a Between the Eyes press's rows 6 ms ahead of its
 *    SUCCESS): a later application laid on this one. The press's effect
 *    did not end; how long it would have run is not read off this run.
 *  - `same-aura`: a re-statement with no press around it (a Rewind
 *    re-stated 0.94 s in, 0f780baf r2): the same aura runs on.
 *
 * `rows` are the aura's rows from one source on one unit, in log order;
 * `k` indexes the REMOVED; `exceptCast` is the press being read (its own
 * cast is never "a later press").
 */
export type RestatedRemovalReading = "end" | "later-press" | "same-aura";
export function restatedRemovalReading(
  rows: ReadonlyArray<{
    spellId?: string | null;
    logLine: { event: string; timestamp: number };
  }>,
  k: number,
  presserCasts: ReadonlyArray<{
    spellId?: string;
    logLine: { event: string; timestamp: number };
  }>,
  pressSpellId: string,
  exceptCast?: object,
): RestatedRemovalReading {
  const removed = rows[k];
  const next = rows[k + 1];
  if (!removed || removed.logLine.event !== LogEvent.SPELL_AURA_REMOVED)
    return "end";
  const at = removed.logLine.timestamp;
  if (
    !next ||
    next.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
    next.logLine.timestamp < at ||
    next.logLine.timestamp - at > auraRebroadcastGapMs(removed.spellId)
  )
    return "end";
  return presserCasts.some(
    (c) =>
      c !== exceptCast &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.spellId === pressSpellId &&
      c.logLine.timestamp >= at - REAPPLY_CAST_LEAD_MS &&
      c.logLine.timestamp <= at + AURA_BEFORE_CAST_ROW_MAX_MS,
  )
    ? "later-press"
    : "same-aura";
}
