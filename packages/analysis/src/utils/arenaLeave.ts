/**
 * arenaLeave.ts — where a round is over for the analysis (pipeline T490).
 *
 * User rulings: R125, 2026-12-02 (GH #258 A4, GH #225 R6) — 「离场就不管了
 * 离场就直接算结束了」: a player leaving the arena ends the analysed span;
 * widened 2026-12-03 — 「人死了或者退出了 这盘就结束了 不用太纠结后面发生什么」:
 * the round is over at the first death of any player, either side, or the
 * first leave, whichever comes first, in every bracket (a Solo Shuffle round
 * already ended at its first death; a 3v3 was only "decided" at its first
 * friendly death and read on).
 *
 * A player who leaves a match still being fought takes its Dampening aura
 * with it while the log runs on for the others. Read as present, it had
 * cooldowns "ready" for the teammate who died six seconds later (51cdd502:
 * our Holy Priest left at 3:44.5, the teammate died at 3:50.5 with Guardian
 * Spirit "available 5.0s of the last 5s"). From the instant the round is
 * over nothing is read for anyone: the round handed to the analysis ends
 * there, the same as at its logged end.
 *
 * One producer (`roundOver`) and one cut (`combatUpToRoundOver`), applied
 * where a round enters the analysis (`buildMatchContext`,
 * `extractCandidateFindings`), so every reader bounded by the round's end
 * stops there without knowing of it. `playableEndMs` (roundEnd.ts) is the
 * same instant.
 */
import type { ICombatUnit } from "@gladlog/parser-compat";

import { DAMPENING_AURA_ID } from "./dampening";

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
  // a round already cut: the leave it was cut at, if it was one (its own
  // `endTime` is the leave now)
  if (IS_CUT.has(combat)) {
    const over = (combat as ILeaveCombat & { roundOver?: IRoundOver })
      .roundOver;
    return over?.why === "leave"
      ? { unitId: over.unitId, atMs: over.atMs }
      : undefined;
  }
  let out: IArenaLeave | undefined;
  for (const u of Object.values(combat.units ?? {}) as LeaveUnit[]) {
    if (!u?.info) continue;
    let at: number | undefined;
    for (const a of u.auraEvents ?? [])
      if (
        a.spellId === DAMPENING_AURA_ID &&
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

/** Where a round is over, and what ended it. */
export interface IRoundOver {
  atMs: number;
  why: "death" | "leave";
  unitId: string;
}

/**
 * The instant the round is over, or undefined when it runs to its logged
 * end: the first death of a player (either side; `deathRecords`, the rows
 * `shuffleRoundEndMs` reads) or the first leave (`arenaLeave`), whichever is
 * first. A cut round answers with what it was cut at.
 */
export function roundOver(combat: ILeaveCombat): IRoundOver | undefined {
  if (IS_CUT.has(combat))
    return (combat as ILeaveCombat & { roundOver?: IRoundOver }).roundOver;
  let out: IRoundOver | undefined;
  for (const u of Object.values(combat.units ?? {}) as LeaveUnit[]) {
    if (!u?.info) continue;
    for (const d of u.deathRecords ?? [])
      if (
        typeof d.timestamp === "number" &&
        d.timestamp >= combat.startTime &&
        (!out || d.timestamp < out.atMs)
      )
        out = { atMs: d.timestamp, why: "death", unitId: u.id };
  }
  const leave = arenaLeave(combat);
  if (leave && (!out || leave.atMs <= out.atMs))
    out = { atMs: leave.atMs, why: "leave", unitId: leave.unitId };
  return out;
}

const rowMs = (row: unknown): number | undefined => {
  if (row === null || typeof row !== "object") return undefined;
  const r = row as { timestamp?: unknown; logLine?: { timestamp?: unknown } };
  if (typeof r.logLine?.timestamp === "number") return r.logLine.timestamp;
  if (typeof r.timestamp === "number") return r.timestamp;
  return undefined;
};

/** Does the unit carry no row with a log instant at all? */
function hasNoRows(unit: object): boolean {
  for (const v of Object.values(unit))
    if (Array.isArray(v) && v.some((row) => rowMs(row) !== undefined))
      return false;
  return true;
}

/** The arena's own Dampening rows are the round's setting, not something a
 * player did: they stay past the end. A 2v2's starting value is derived
 * from its first logged stack, which can come after an early first death
 * (the real 15 s fixture round: a death at 12.059 s, the first stack at
 * 12.099 s — without it the round states no dampening at all). */
const isArenaSettingRow = (row: unknown): boolean =>
  (row as { spellId?: unknown } | null)?.spellId === DAMPENING_AURA_ID;

/** A unit with every event row after `untilMs` taken out: each array of rows
 * that carry a log instant (`logLine.timestamp`, or a bare `timestamp` —
 * death records), but for the arena's Dampening rows
 * (`isArenaSettingRow`). The unit itself when nothing is after it. */
function unitUpTo<U extends object>(unit: U, untilMs: number): U {
  let out: Record<string, unknown> | undefined;
  for (const [k, v] of Object.entries(unit)) {
    if (!Array.isArray(v) || v.length === 0) continue;
    if (rowMs(v[0]) === undefined && rowMs(v[v.length - 1]) === undefined)
      continue;
    const kept = v.filter((row) => {
      const t = rowMs(row);
      return t === undefined || t <= untilMs || isArenaSettingRow(row);
    });
    if (kept.length === v.length) continue;
    out ??= { ...(unit as Record<string, unknown>) };
    out[k] = kept;
  }
  return (out as U | undefined) ?? unit;
}

const CUT = new WeakMap<object, { fp: string; out: object }>();
/** the cut rounds, so a round already cut is handed back as it is */
const IS_CUT = new WeakSet<object>();

const TOKENS = new WeakMap<object, number>();
let nextToken = 1;
const tokenOf = (o: object): number => {
  let t = TOKENS.get(o);
  if (t === undefined) TOKENS.set(o, (t = nextToken++));
  return t;
};

/** What a kept cut was made from: the round's bounds, and the identity and
 * length of every row list of every unit — a round that had rows appended,
 * or a list replaced (by one of any length), is cut again. */
function roundFp(combat: ILeaveCombat): string {
  const parts: number[] = [combat.startTime, combat.endTime];
  for (const u of Object.values(combat.units ?? {})) {
    if (!u || typeof u !== "object") continue;
    parts.push(tokenOf(u));
    for (const v of Object.values(u))
      if (Array.isArray(v)) parts.push(tokenOf(v), v.length);
  }
  return parts.join(":");
}

/**
 * The round as the analysis reads it: `combat` itself when it runs to its
 * logged end (`roundOver`), else a copy that ends where it was over —
 * `endTime` there, and every unit without the rows logged after it (rows of
 * that instant's own millisecond stay: the death row, the leave's removal).
 * One copy per round object and state of its row lists (`roundFp`); a copy asked again is
 * itself.
 */
export function combatUpToRoundOver<C extends ILeaveCombat>(combat: C): C {
  if (!combat || typeof combat !== "object" || IS_CUT.has(combat))
    return combat;
  const fp = roundFp(combat);
  const seen = CUT.get(combat);
  if (seen && seen.fp === fp) return seen.out as C;
  const over = roundOver(combat);
  let out: C = combat;
  if (over && over.atMs < combat.endTime) {
    const units: Record<string, unknown> = {};
    for (const [k, u] of Object.entries(combat.units ?? {})) {
      if (!u || typeof u !== "object") {
        units[k] = u;
        continue;
      }
      const cut = unitUpTo(u as object, over.atMs);
      // a summon whose every row is after the round: not a unit of it (a
      // pet called after the end is in no roster); a player always is
      if (
        cut !== u &&
        !(u as { info?: unknown }).info &&
        hasNoRows(cut) &&
        !hasNoRows(u as object)
      )
        continue;
      units[k] = cut;
    }
    out = { ...combat, endTime: over.atMs, units, roundOver: over };
    IS_CUT.add(out);
  }
  CUT.set(combat, { fp, out });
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

/** The leave a cut round ends at, or undefined for a round as logged or one
 * a death ended. */
export function arenaLeaveOfRound(
  combat: ILeaveCombat,
): IArenaLeave | undefined {
  return IS_CUT.has(combat) ? arenaLeave(combat) : undefined;
}
