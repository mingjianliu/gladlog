/**
 * arenaLeave.ts — where a round is over for the analysis (pipeline T490).
 *
 * User rulings: R125, 2026-12-02 (GH #258 A4, GH #225 R6) — 「离场就不管了
 * 离场就直接算结束了」: a player leaving the arena ends the analysed span;
 * widened 2026-12-03 — 「人死了或者退出了 这盘就结束了 不用太纠结后面发生什么」:
 * the round is over at the first death of any player, either side, or the
 * first leave, whichever comes first, in every bracket (a Solo Shuffle round
 * already ended at its first death; a 3v3 was only "decided" at its first
 * friendly death and read on); R131, the same day — 「互换不截止」, 「5 秒内」:
 * a trade (a death on each side within 5 s) does not end it; R132 — the
 * `[MATCH END]` line of a round that ends at a death before its log does
 * says so.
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
import type { RawStreams } from "./rawStreams";
import { attachStackRound } from "./stackReadiness";
import { deathTeardownWindowsMs, removedInDeathTeardown } from "./unitDeath";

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

/**
 * Is a player's Dampening removal at `atMs` its death's, not a leave: at or
 * before the UNIT_DIED row (+`LEAVE_DEATH_ROW_MS`), or inside a death's
 * teardown — the lethal hit takes the aura off and the UNIT_DIED can trail
 * it by more (`removedInDeathTeardown`, the one reader; branch reviews
 * 85-tk-L3-T490-2 #2, -3 #1). The producer's test and scan5/t490's.
 */
export function dampeningOffAtDeath(
  unit: Pick<LeaveUnit, "deathRecords">,
  atMs: number,
): boolean {
  return (
    (unit.deathRecords ?? []).some(
      (d) => d.timestamp <= atMs + LEAVE_DEATH_ROW_MS,
    ) ||
    removedInDeathTeardown(
      deathTeardownWindowsMs(
        unit as Parameters<typeof deathTeardownWindowsMs>[0],
      ),
      atMs,
    )
  );
}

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
      dampeningOffAtDeath(u, at)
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
  /** the player whose lone death, or whose leave, ended it */
  unitId: string;
  /** that lone death's own instant (a death ending): `atMs` is later when an
   * earlier trade's second death comes after it (pipeline T521, R161: the
   * header's finish link replays this death) */
  deathMs?: number;
  /** deaths before it that were trades (R131), in pairs */
  trades: number;
}

/** Two deaths on opposite sides this close to each other are a trade (user
 * ruling R131, 2026-12-03: 「互换不截止」, 「5 秒内」). */
export const TRADE_WINDOW_MS = 5000;

/** A player's death for `roundOverAmong`. */
export interface IRoundDeath {
  ms: number;
  unitId: string;
  /** the unit's side (`reaction`) */
  side: unknown;
  /** the death row's log line, when the document keeps line numbers: the
   * order of two deaths of one millisecond (branch review 85-tk-L3-T507-2
   * #1 — without it the order was the units' iteration order) */
  line?: number;
}

/**
 * Where a round is over among these deaths and this leave (user rulings
 * R125, the 2026-12-03 widening, R131):
 *
 *  - a Solo Shuffle round ends at its first death, as it always did;
 *  - elsewhere the round ends at the first death that is not part of a
 *    TRADE — a death on the other side within `TRADE_WINDOW_MS`, before or
 *    after it. Both deaths of a trade stay in the round and the next death
 *    is asked the same way, so a chain of trades carries on;
 *  - a leave ends it at once.
 *
 * Decided here, each listed for the user:
 *  - a trade is one death for one death. Deaths pair off in time order, each
 *    with the earliest unpaired death of the other side inside the window;
 *    two deaths on one side with one on the other leave the second of the
 *    two unpaired, and the round ends at it;
 *  - deaths in one millisecond on opposite sides are a trade; on one side
 *    they each need a partner;
 *  - the round never ends before the partner of a trade it holds: when the
 *    lone death comes first and an earlier trade's second death after it,
 *    the end is that second death;
 *  - a death still waiting for a partner when a player leaves is in the
 *    round, and the round ends at the leave — a partner dying after the
 *    leave is not read. A death whose window had run out before the leave
 *    ended the round itself.
 */
export function roundOverAmong(
  deaths: readonly IRoundDeath[],
  leave: IArenaLeave | undefined,
  soloShuffle: boolean,
): IRoundOver | undefined {
  const sorted = [...deaths].sort(
    (a, b) => a.ms - b.ms || (a.line ?? 0) - (b.line ?? 0),
  );
  const leaveMs = leave?.atMs ?? Infinity;
  const byLeave = (trades: number): IRoundOver | undefined =>
    leave
      ? { atMs: leave.atMs, why: "leave", unitId: leave.unitId, trades }
      : undefined;
  if (soloShuffle) {
    const d = sorted[0];
    // the death's own millisecond included: the round's end batch takes
    // the survivors' Dampening off with it (branch review -2 #5)
    return d && d.ms <= leaveMs
      ? {
          atMs: d.ms,
          why: "death",
          unitId: d.unitId,
          deathMs: d.ms,
          trades: 0,
        }
      : byLeave(0);
  }
  const partner = new Map<IRoundDeath, IRoundDeath>();
  for (const d of sorted) {
    if (partner.has(d)) continue;
    const other = sorted.find(
      (o) =>
        o !== d &&
        !partner.has(o) &&
        o.side !== d.side &&
        Math.abs(o.ms - d.ms) <= TRADE_WINDOW_MS,
    );
    if (!other) continue;
    partner.set(d, other);
    partner.set(other, d);
  }
  let trades = 0;
  for (const d of sorted) {
    if (d.ms > leaveMs) break;
    const mate = partner.get(d);
    if (mate) {
      // counted once, at its first death; its second death may lie past a
      // leave and is then not read
      if (mate.ms <= leaveMs && sorted.indexOf(d) < sorted.indexOf(mate))
        trades += 1;
      continue;
    }
    // a lone death: still inside its window when a player left?
    if (leaveMs - d.ms <= TRADE_WINDOW_MS) continue;
    // …the round ends at it, or at the later second death of a trade that
    // had begun
    let atMs = d.ms;
    for (const e of sorted) {
      const m = partner.get(e);
      if (m && e.ms <= d.ms && m.ms > atMs && m.ms <= leaveMs) atMs = m.ms;
    }
    return { atMs, why: "death", unitId: d.unitId, deathMs: d.ms, trades };
  }
  return byLeave(trades);
}

const SOLO_SHUFFLE = "Rated Solo Shuffle";

/**
 * The instant the round is over, or undefined when it runs to its logged
 * end (`roundOverAmong` over the players' deaths — `deathRecords`, the rows
 * `shuffleRoundEndMs` reads — and the first leave, `arenaLeave`). A cut
 * round answers with what it was cut at.
 */
export function roundOver(
  combat: ILeaveCombat & { startInfo?: { bracket?: string } },
  /** the units whose deaths count; the round's own players when absent */
  players?: ReadonlyArray<LeaveUnit & { reaction?: unknown }>,
): IRoundOver | undefined {
  if (IS_CUT.has(combat))
    return (combat as ILeaveCombat & { roundOver?: IRoundOver }).roundOver;
  const deaths: IRoundDeath[] = [];
  for (const u of players ??
    (Object.values(combat.units ?? {}) as Array<
      LeaveUnit & { reaction?: unknown }
    >)) {
    if (!u?.info) continue;
    for (const d of u.deathRecords ?? [])
      if (
        typeof d.timestamp === "number" &&
        (combat.startTime === undefined || d.timestamp >= combat.startTime)
      )
        deaths.push({
          ms: d.timestamp,
          unitId: u.id,
          side: u.reaction,
          line: rowLine(d),
        });
  }
  return roundOverAmong(
    deaths,
    combat.units && typeof combat.startTime === "number"
      ? arenaLeave(combat)
      : undefined,
    combat.startInfo?.bracket === SOLO_SHUFFLE,
  );
}

const rowMs = (row: unknown): number | undefined => {
  if (row === null || typeof row !== "object") return undefined;
  const r = row as { timestamp?: unknown; logLine?: { timestamp?: unknown } };
  if (typeof r.logLine?.timestamp === "number") return r.logLine.timestamp;
  if (typeof r.timestamp === "number") return r.timestamp;
  return undefined;
};

/** Does the unit carry no row with a log instant — up to `untilMs` when
 * given (the arena's Dampening rows kept past the end are no sign of the
 * unit being in the round — branch review 85-tk-L3-T490-2 #6)? */
function hasNoRows(unit: object, untilMs = Infinity): boolean {
  for (const v of Object.values(unit))
    if (
      Array.isArray(v) &&
      v.some((row) => {
        const t = rowMs(row);
        return t !== undefined && t <= untilMs;
      })
    )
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
const rowLine = (row: unknown): number | undefined => {
  const r = row as { lineIndex?: unknown; logLine?: { lineIndex?: unknown } };
  if (typeof r?.logLine?.lineIndex === "number") return r.logLine.lineIndex;
  if (typeof r?.lineIndex === "number") return r.lineIndex;
  return undefined;
};

/** The log line of the row that ended the round, when the document keeps
 * line numbers:
 *  - a leave: the EARLIEST Dampening removal of the end's millisecond on
 *    a player it is not the death teardown of (two players leaving in one batch: the first row ended it
 *    — branch review 85-tk-L3-T507-1 #7);
 *  - a death: the deciding death's own row (`over.unitId`'s) when it is in
 *    the end's millisecond; when the end is the later second death of a
 *    trade, the LAST death row of that millisecond — every death up to the
 *    end is in the round (-1 #1: an ally traded on line 10 and the lone
 *    death on line 12 of one millisecond; the cut took line 10 and dropped
 *    the death that ended the round). */
export function endRowLine(
  combat: ILeaveCombat,
  over: IRoundOver,
): number | undefined {
  const lines: Array<{ line: number; unitId: string }> = [];
  for (const u of Object.values(combat.units ?? {}) as LeaveUnit[]) {
    if (!u?.info) continue;
    const rows: unknown[] =
      over.why === "leave"
        ? // a removal that is the unit's own death's is no leave (-2 #2: a
          // dying player's removal on line 8 cut a cast on line 9 and the
          // death on line 10, before the leave on line 12)
          dampeningOffAtDeath(u, over.atMs)
          ? []
          : (u.auraEvents ?? []).filter(
              (a) =>
                a.spellId === DAMPENING_AURA_ID &&
                a.logLine.event === "SPELL_AURA_REMOVED",
            )
        : (u.deathRecords ?? []);
    for (const r of rows) {
      if (rowMs(r) !== over.atMs) continue;
      const li = rowLine(r);
      if (li !== undefined) lines.push({ line: li, unitId: u.id });
    }
  }
  if (lines.length === 0) return undefined;
  if (over.why === "leave") return Math.min(...lines.map((l) => l.line));
  const own = lines.filter((l) => l.unitId === over.unitId);
  return own.length > 0
    ? Math.min(...own.map((l) => l.line))
    : Math.max(...lines.map((l) => l.line));
}

function unitUpTo<U extends object>(
  unit: U,
  untilMs: number,
  /** the ending row's log line: a row of the end's own millisecond logged
   * after it is past the end too (pipeline T507; branch review
   * 85-tk-L3-T490-1 #5 — f08202c8: a Regrowth cast three lines after the
   * leave's Dampening removal printed as `[YOU] [CAST]`). Rows without a
   * line number stay. */
  endLine?: number,
): U {
  let out: Record<string, unknown> | undefined;
  for (const [k, v] of Object.entries(unit)) {
    if (!Array.isArray(v) || v.length === 0) continue;
    if (rowMs(v[0]) === undefined && rowMs(v[v.length - 1]) === undefined)
      continue;
    const kept = v.filter((row) => {
      const t = rowMs(row);
      if (t === undefined || isArenaSettingRow(row)) return true;
      if (t !== untilMs || endLine === undefined) return t <= untilMs;
      const line = rowLine(row);
      return line === undefined || line <= endLine;
    });
    if (kept.length === v.length) continue;
    out ??= { ...(unit as Record<string, unknown>) };
    out[k] = kept;
  }
  return (out as U | undefined) ?? unit;
}

/** a cut round's round as logged */
const LOGGED = new WeakMap<object, object>();

/**
 * The round as logged behind a cut round, the round itself otherwise.
 *
 * For ONE reading only (user ruling R148, 2026-12-04, pipeline T507): the
 * `Ns left` a `[RES]` row before the analysed end prints is the full log's
 * — `reconstructEnemyCDTimeline` builds the logged round's timeline and
 * copies a press's own end from it (check T490-5: three Doom Winds presses
 * read `8s left`, the table length, where the log shows 10 s). Nothing else
 * past the end is read: do not use this for any other fact.
 */
export function loggedRoundForEffectLength<C extends object>(combat: C): C {
  return (LOGGED.get(combat) as C | undefined) ?? combat;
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
  // a Solo Shuffle round's ending death is left as it is (R131: unchanged):
  // its readers already stop there (`roundEndMs`), and its `[MATCH END]`
  // line stays where the log's round ends
  const shuffleDeath =
    over?.why === "death" &&
    (combat as { startInfo?: { bracket?: string } }).startInfo?.bracket ===
      SOLO_SHUFFLE;
  if (over && !shuffleDeath && over.atMs < combat.endTime) {
    const units: Record<string, unknown> = {};
    const endLine = endRowLine(combat, over);
    for (const [k, u] of Object.entries(combat.units ?? {})) {
      if (!u || typeof u !== "object") {
        units[k] = u;
        continue;
      }
      const cut = unitUpTo(u as object, over.atMs, endLine);
      // a summon whose every row is after the round: not a unit of it (a
      // pet called after the end is in no roster); a player always is
      if (
        !(u as { info?: unknown }).info &&
        hasNoRows(cut, over.atMs) &&
        !hasNoRows(u as object)
      )
        continue;
      units[k] = cut;
    }
    out = {
      ...combat,
      endTime: over.atMs,
      units,
      roundOver: over,
      loggedEndTime: combat.endTime,
      // the legacy round's own duration field follows its end (-1 #16)
      ...(typeof (combat as { durationInSeconds?: unknown })
        .durationInSeconds === "number"
        ? { durationInSeconds: (over.atMs - combat.startTime) / 1000 }
        : {}),
    };
    IS_CUT.add(out);
    LOGGED.set(out, combat);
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

type TimedStreams = {
  manaSamples: ReadonlyArray<{ tSeconds: number }>;
  castFailed: ReadonlyArray<{ tSeconds: number }>;
} | undefined;

/** The caller has already selected the round within the log. Apply the
 * gameplay end to both inputs, including when combat was cut earlier. */
export function prepareAnalysedRound<C extends ILeaveCombat, R extends TimedStreams>(
  logged: C,
  streams: R,
) {
  const combat = combatUpToRoundOver(logged);
  attachStackRound(combat, streams as RawStreams | undefined);
  return { combat, rawStreams: rawStreamsInRound(streams, combat) };
}

/** The raw.txt streams without the rows after the cut round's end (their
 * `tSeconds` count from the round's start); the streams themselves when the
 * round was not cut. */
export function rawStreamsInRound<R extends TimedStreams>(rawStreams: R, combat: ILeaveCombat): R {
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

/** What a cut round was cut at and where its log ended, or undefined for a
 * round as logged. */
export function cutOfRound(
  combat: ILeaveCombat,
): (IRoundOver & { loggedEndMs: number }) | undefined {
  if (!IS_CUT.has(combat)) return undefined;
  const c = combat as ILeaveCombat & {
    roundOver: IRoundOver;
    loggedEndTime: number;
  };
  return { ...c.roundOver, loggedEndMs: c.loggedEndTime };
}
