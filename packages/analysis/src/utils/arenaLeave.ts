/**
 * arenaLeave.ts — a player leaving the arena ends the analysed span (GH #258
 * A4, GH #225 R6; user ruling R125, 2026-12-02: 「离场就不管了 离场就直接算结束了」;
 * pipeline T490).
 *
 * A player who leaves a match still being fought takes its Dampening aura
 * with it (the arena lets the player go: `ARENA_LEAVE_AURA_ID`) while the
 * log runs on for the others. Read as present, it had cooldowns "ready" for
 * the teammate who died six seconds later (51cdd502: our Holy Priest left at
 * 3:44.5, the teammate died at 3:50.5 with Guardian Spirit "available 5.0s
 * of the last 5s"). From the leave on nothing is read for anyone: the round
 * handed to the analysis ends there, the same as at its logged end.
 *
 * One producer (`arenaLeaveMs`) and one cut (`combatUpToArenaLeave`), applied
 * where a round enters the analysis (`buildMatchContext`,
 * `extractCandidateFindings`), so every reader bounded by the round's end
 * stops at the leave without knowing of it.
 */
import type { ICombatUnit } from "@gladlog/parser-compat";

import { ARENA_LEAVE_AURA_ID } from "./advancedActions";

/** A death's aura removals are logged up to this long before its UNIT_DIED
 * row: that Dampening removal is the death's (`arenaLeaveCutIndex`'s own
 * reading). */
const LEAVE_DEATH_ROW_MS = 100;

/**
 * A removal this close to the round's logged end is the round ending, not a
 * leave that left a fight behind it. Rounds whose first such removal is this
 * far before the logged end, 605 | 1215 (scan5/t490 inventory, job T490-1):
 * ≤ 0.5 s 24 | 10, ≤ 1 s 12 | 4, ≤ 2 s 5 | 5, ≤ 5 s 7 | 8, > 5 s 10 | 7 —
 * no gap in the distribution; 1 s keeps the last second's 36 | 14 rounds as
 * logged and cuts 22 | 20.
 */
export const ARENA_LEAVE_BEFORE_END_MS = 1000;

type LeaveUnit = Pick<ICombatUnit, "id"> &
  Partial<Pick<ICombatUnit, "info" | "auraEvents" | "deathRecords" | "name">>;

interface ILeaveCombat {
  startTime: number;
  endTime: number;
  units?: Record<string, unknown>;
}

/** The first leave of a round: who, and when (epoch ms). */
export interface IArenaLeave {
  unitId: string;
  atMs: number;
}

/**
 * The first instant a living player left the arena inside the round, or
 * undefined: the earliest Dampening removal of a player that is not its
 * death's and lies more than `ARENA_LEAVE_BEFORE_END_MS` before the round's
 * logged end.
 */
export function arenaLeave(combat: ILeaveCombat): IArenaLeave | undefined {
  let out: IArenaLeave | undefined;
  for (const u of Object.values(combat.units ?? {}) as LeaveUnit[]) {
    if (!u?.info) continue;
    let at: number | undefined;
    for (const a of u.auraEvents ?? [])
      if (
        a.spellId === ARENA_LEAVE_AURA_ID &&
        a.logLine.event === "SPELL_AURA_REMOVED" &&
        a.logLine.timestamp >= combat.startTime &&
        (at === undefined || a.logLine.timestamp < at)
      )
        at = a.logLine.timestamp;
    if (
      at === undefined ||
      combat.endTime - at <= ARENA_LEAVE_BEFORE_END_MS ||
      (u.deathRecords ?? []).some(
        (d) => d.timestamp <= at! + LEAVE_DEATH_ROW_MS,
      )
    )
      continue;
    if (!out || at < out.atMs) out = { unitId: u.id, atMs: at };
  }
  return out;
}

/** `arenaLeave`'s instant alone. */
export function arenaLeaveMs(combat: ILeaveCombat): number | undefined {
  return arenaLeave(combat)?.atMs;
}

const rowMs = (row: unknown): number | undefined => {
  if (row === null || typeof row !== "object") return undefined;
  const r = row as { timestamp?: unknown; logLine?: { timestamp?: unknown } };
  if (typeof r.logLine?.timestamp === "number") return r.logLine.timestamp;
  if (typeof r.timestamp === "number") return r.timestamp;
  return undefined;
};

/** A unit with every event row after `untilMs` taken out: each array of rows
 * that carry a log instant (`logLine.timestamp`, or a bare `timestamp` —
 * death records). The unit itself when nothing is after it. */
function unitUpTo<U extends object>(unit: U, untilMs: number): U {
  let out: Record<string, unknown> | undefined;
  for (const [k, v] of Object.entries(unit)) {
    if (!Array.isArray(v) || v.length === 0) continue;
    if (rowMs(v[0]) === undefined && rowMs(v[v.length - 1]) === undefined)
      continue;
    const kept = v.filter((row) => {
      const t = rowMs(row);
      return t === undefined || t <= untilMs;
    });
    if (kept.length === v.length) continue;
    out ??= { ...(unit as Record<string, unknown>) };
    out[k] = kept;
  }
  return (out as U | undefined) ?? unit;
}

const CUT = new WeakMap<object, object>();
/** the cut rounds, so a round already cut is handed back as it is */
const IS_CUT = new WeakSet<object>();

/**
 * The round as the analysis reads it: `combat` itself when no player left
 * (`arenaLeave`), else a copy that ends at the leave — `endTime` there, and
 * every unit without the rows logged after it. One copy per round object;
 * a copy asked again is itself.
 */
export function combatUpToArenaLeave<C extends ILeaveCombat>(combat: C): C {
  if (!combat || typeof combat !== "object" || IS_CUT.has(combat))
    return combat;
  const seen = CUT.get(combat);
  if (seen) return seen as C;
  const leave = arenaLeave(combat);
  let out: C = combat;
  if (leave) {
    const units: Record<string, unknown> = {};
    for (const [k, u] of Object.entries(combat.units ?? {}))
      units[k] =
        u && typeof u === "object" ? unitUpTo(u as object, leave.atMs) : u;
    out = { ...combat, endTime: leave.atMs, units, arenaLeave: leave };
    IS_CUT.add(out);
  }
  CUT.set(combat, out);
  return out;
}

/** The unit of the cut round that stands for `unit` (by id), or `unit`. */
export function unitInRound<U extends { id: string }>(
  combat: ILeaveCombat,
  unit: U,
): U {
  return ((combat.units ?? {})[unit.id] as U | undefined) ?? unit;
}

/** The raw.txt streams without the rows after the cut round's end (their
 * `tSeconds` count from the round's start); the streams themselves when the
 * round was not cut. */
export function rawStreamsInRound<
  R extends
    | {
        manaSamples: ReadonlyArray<{ tSeconds: number }>;
        castFailed: ReadonlyArray<{ tSeconds: number }>;
      }
    | undefined,
>(rawStreams: R, combat: ILeaveCombat): R {
  if (!rawStreams || !IS_CUT.has(combat)) return rawStreams;
  const untilS = (combat.endTime - combat.startTime) / 1000;
  return {
    ...rawStreams,
    manaSamples: rawStreams.manaSamples.filter((m) => m.tSeconds <= untilS),
    castFailed: rawStreams.castFailed.filter((c) => c.tSeconds <= untilS),
  };
}

/** The leave a cut round ends at, or undefined for a round as logged. */
export function arenaLeaveOfRound(
  combat: ILeaveCombat,
): IArenaLeave | undefined {
  return IS_CUT.has(combat)
    ? (combat as ILeaveCombat & { arenaLeave?: IArenaLeave }).arenaLeave
    : undefined;
}
