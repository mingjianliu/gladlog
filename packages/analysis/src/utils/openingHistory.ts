import { type AtomicArenaCombat, type ICombatUnit, parseLine } from "@gladlog/parser-compat";

import {
  eventTextAt,
  linesAsSource,
  OPENING_BATCH_SKEW_MS,
  roundLinesOf,
  type RoundLineSource,
  roundLineText,
} from "./roundLines";

export { OPENING_BATCH_SKEW_MS };

// Match the existing six-second gap rule, but tolerate the measured
// millisecond batching jitter inside the opening roster exchange.
const HISTORY_GAP_MS = 6000;
export const ARENA_GATE =
  /^ARENA_MATCH_START,[^,]+,[^,]+,(?:2v2|3v3|Rated Solo Shuffle),/;

interface GateWitness {
  duplicateAt?: number;
  atMs: number;
  row: number;
}
interface OpeningHistory {
  gateRow: number;
  roster: Map<string, GateWitness>;
  /** the instants the record moved on to; of a round cut at a line only the
   * first `seen` are its own (the array is the whole round's) */
  stamps: readonly number[];
  seen: number;
  invalidAt?: number;
}

/** The history with the line (from 1) each piece of it rests on, so the one of
 * the first `n` lines is read off it. */
interface HistoryByLine {
  gateRow: number;
  roster: Array<{ player: string; atMs: number; row: number }>;
  stamps: number[];
  stampRows: number[];
  invalid?: { atMs: number; row: number };
}

function historyByLine(lines: RoundLineSource, start: number): HistoryByLine {
  const history: HistoryByLine = {
    gateRow: -1,
    roster: [],
    stamps: [],
    stampRows: [],
  };
  const stamped = (at: number, i: number) => {
    history.stamps.push(at);
    history.stampRows.push(i + 1);
  };
  let batch = false;
  let highWater = start;
  for (let i = 0; i < lines.length; i++) {
    const at = lines.stampAt(i);
    if (at == null) continue;
    const row = eventTextAt(lines, i);
    if (history.gateRow < 0) {
      if (
        at > start ||
        (at === start &&
          row.startsWith("ARENA_MATCH_START,") &&
          !ARENA_GATE.test(row))
      )
        break;
      if (at !== start || !ARENA_GATE.test(row)) continue;
      history.gateRow = i + 1;
      batch = true;
      stamped(at, i);
      continue;
    }
    if (
      row.startsWith("ARENA_MATCH_START,") ||
      row.startsWith("ARENA_MATCH_END,")
    ) {
      history.invalid = { atMs: Math.max(start, at), row: i + 1 };
      break;
    }
    if (
      batch &&
      (at > start + OPENING_BATCH_SKEW_MS ||
        (!row.startsWith("COMBATANT_INFO,") &&
          !row.startsWith("SPELL_AURA_REMOVED,")))
    )
      batch = false;
    if (batch && row.startsWith("COMBATANT_INFO,") && at >= start) {
      const player = row.split(",", 2)[1];
      if (player) history.roster.push({ player, atMs: at, row: i + 1 });
    }
    if (
      at < highWater - OPENING_BATCH_SKEW_MS ||
      at - highWater >= HISTORY_GAP_MS
    ) {
      history.invalid = { atMs: Math.max(at, highWater), row: i + 1 };
      break;
    }
    if (at > highWater) stamped(at, i);
    highWater = Math.max(highWater, at);
  }
  return history;
}

const byLine = new WeakMap<
  RoundLineSource,
  { start: number; history: HistoryByLine }
>();
const histories = new WeakMap<AtomicArenaCombat, OpeningHistory>();
export function openingHistory(combat: AtomicArenaCombat): OpeningHistory {
  const cached = histories.get(combat);
  if (cached) return cached;
  const start = combat.startTime;
  const lines = roundLinesOf(combat);
  // a round cut at a line reads the lines of the round it was cut from once
  // for all its cuts: a cut is made at every place asked about
  const source = lines.firstOf ?? lines;
  let read = byLine.get(source);
  if (read?.start !== start)
    byLine.set(source, (read = { start, history: historyByLine(source, start) }));
  const { gateRow, roster, stamps, stampRows, invalid } = read.history;
  const n = lines.length;
  const history: OpeningHistory = {
    gateRow: gateRow <= n ? gateRow : -1,
    roster: new Map(),
    stamps,
    seen: countUpTo(stampRows, n),
    ...(invalid && invalid.row <= n && { invalidAt: invalid.atMs }),
  };
  for (const { player, atMs, row } of roster) {
    if (row > n) break;
    const first = history.roster.get(player);
    if (first) first.duplicateAt = Math.min(atMs, first.duplicateAt ?? atMs);
    else history.roster.set(player, { atMs, row });
  }
  histories.set(combat, history);
  return history;
}

export function latestContinuous(combat: AtomicArenaCombat, ms: number) {
  const history = openingHistory(combat);
  const latest =
    history.stamps[
      Math.min(countUpTo(history.stamps, ms), history.seen) - 1
    ];
  if (
    latest !== undefined &&
    ms - latest < HISTORY_GAP_MS &&
    (history.invalidAt === undefined || history.invalidAt > ms)
  )
    return latest;
}

export function continuousOpening(
  combat: AtomicArenaCombat,
  ms: number,
): boolean {
  return latestContinuous(combat, ms) !== undefined;
}

/** Read sides only from a roster row already present at the query. */
export function openingSide(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  ms: number,
) {
  const history = openingHistory(combat);
  const gate = history.roster.get(u.id);
  if (
    !gate ||
    gate.atMs >= ms ||
    (history.invalidAt !== undefined && history.invalidAt <= ms)
  )
    return;
  const side = roundLineText(combat, gate.row - 1)?.split(",", 3)[2];
  if ((side === "0" || side === "1") && side === u.info?.teamId)
    return { side, row: gate.row, actor: u.id };
}

// The parser also returns an empty list for unreadable aura data.
// Accept an empty list only in the explicit raw slot after equipment.
export function openingRosterInfo(
  combat: AtomicArenaCombat, unit: ICombatUnit, ms: number,
) {
  const side = openingSide(combat, unit, ms);
  const raw = side && roundLineText(combat, side.row - 1);
  const line = raw && parseLine(raw);
  if (!line || line.eventName !== "COMBATANT_INFO") return;
  const info = line.combatantInfo;
  if (!info || info.playerGuid !== unit.id) return;
  if (!info.interestingAuras.length) {
    const fields = line.params;
    const talents = fields.findIndex((field) => field.startsWith("["));
    if (
      talents < 0 || !fields[talents + 1]?.startsWith("(") ||
      !fields[talents + 2]?.startsWith("[") || fields[talents + 3] !== "[]"
    ) return;
  }
  return info;
}

/** New cast-time evidence needs one unambiguous row in the opening batch for this actor. */
export function uniqueOpeningRoster(combat: AtomicArenaCombat, u: ICombatUnit, ms: number) {
  const gate = openingHistory(combat).roster.get(u.id);
  if (!gate || (gate.duplicateAt !== undefined && gate.duplicateAt < ms)) return;
  const info = openingRosterInfo(combat, u, ms);
  return info && { row: gate.row, info };
}

/** How many of the ascending `values` are at most `max`. */
function countUpTo(values: readonly number[], max: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid]! <= max) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Do not use future gap endpoints at query time. A gap as long as the
 * six-second feature window also invalidates a clean opening clock. */
export function historyClock(
  start: number,
  from: readonly string[] | RoundLineSource,
) {
  const lines = "stampAt" in from ? from : linesAsSource(from);
  const times: number[] = [];
  const resets: number[] = [];
  let ordered = true;
  const opening = new Map<number, "gate" | "roster" | "cleanup">();
  for (let i = 0; i < lines.length; i++) {
    const t = lines.stampAt(i);
    if (t == null || !Number.isFinite(t) || t < start) continue;
    if (t <= start + OPENING_BATCH_SKEW_MS) {
      const event = eventTextAt(lines, i);
      if (!times.length && t === start && ARENA_GATE.test(event))
        opening.set(0, "gate");
      else if (event.startsWith("COMBATANT_INFO,"))
        opening.set(times.length, "roster");
      else if (event.startsWith("SPELL_AURA_REMOVED,"))
        opening.set(times.length, "cleanup");
    }
    if (times.length && t < times[times.length - 1]!) ordered = false;
    times.push(t);
  }

  // At query t, only rows stamped <= t are visible. When adding the rows
  // at a new maximum t, any lower timestamp following the first t in file
  // order resets the clock to t. Otherwise this is a plain append. A still
  // higher timestamp must not mask that rollback. Keep the sorted log path
  // linear; only disordered logs need a stable permutation of line indices.
  const order = ordered
    ? undefined
    : times.map((_, i) => i).sort((a, b) => times[a]! - times[b]!);
  const raw = order ? times.slice() : times;
  // A roster row can be stamped 1 ms after a later opening cleanup.
  // It changes no aura or spend order. Only exempt that inversion within
  // the gate batch. A real effect, a reversed pair of effects or a later
  // rollback still ends continuity. Ignore rows outside the time prefix.
  function metadataOnly(line: number, at: number, lastLower: number) {
    if (opening.get(0) !== "gate" || opening.get(line) !== "roster") return false;
    let cleanup = false;
    for (let i = 1; i <= lastLower; i++) {
      if (raw[i]! > at) continue;
      if (!opening.has(i)) return false;
      if (i > line && raw[i]! < at) {
        if (opening.get(i) !== "cleanup") return false;
        cleanup = true;
      }
    }
    return cleanup;
  }
  let prior = start,
    since = start,
    lastLower = -1,
    lastLine = -1;
  for (let i = 0; i < times.length; i++) {
    const line = order?.[i] ?? i;
    const t = raw[line]!;
    if (t !== prior) lastLower = lastLine;
    if (t - prior >= 6000 || (line < lastLower && !metadataOnly(line, t, lastLower)))
      since = t;
    times[i] = t;
    resets.push(since);
    prior = t;
    lastLine = Math.max(lastLine, line);
  }
  // `rows`: of the lines at or past the start, only so many first ones. Rows in
  // time order take nothing from the ones after them, so one clock then does
  // for every shorter log (`roundPrefix.ts`).
  return (ms: number, rows = times.length) => {
    let a = 0,
      b = Math.min(rows, times.length);
    while (a < b) {
      const m = (a + b) >>> 1;
      if (times[m] <= ms) a = m + 1;
      else b = m;
    }
    return !a || ms - times[a - 1] >= 6000 ? null : resets[a - 1];
  };
}
