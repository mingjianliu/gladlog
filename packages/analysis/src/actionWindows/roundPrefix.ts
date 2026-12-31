/**
 * roundPrefix.ts — a round as it stood at one place in the log: every row the
 * log had written by then, and no other.
 *
 * The stack's adapter (`stackProvider.ts`) builds everything it reads — the
 * ledger, the indexes, the proofs — on such a cut, never on the whole round.
 * "Rows logged later do not change the answer" then holds by construction: no
 * reader behind it can reconcile a press with, or prove an opening from, a row
 * the asked instant had not seen.
 *
 * What a cut keeps of the whole on purpose is named here and nowhere else:
 *  - a pet's owner (`ownerId`, and whose `petSpellCastEvents` it is in) is a
 *    field without a time (`foeOpening.ts` counts a source it cannot place);
 *  - `line` cuts need line numbers: at an instant with a row that has none the
 *    order is unknown (`orderKnownAt`), and both sides are read.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import type { RawStreams } from "../utils/rawStreams";
import {
  roundLinesOf,
  type RoundLineSource,
  withLineSource,
  withRoundLines,
} from "../utils/roundLines";
import type { StackRound } from "../utils/stackReadiness";

/** A place in the log: all rows before its millisecond, and of that
 * millisecond none, all, or the ones written before a line. */
export interface Place {
  readonly ms: number;
  readonly cut: "before" | "after" | { readonly line: number };
}

export interface PrefixRound {
  combat: AtomicArenaCombat;
  streams: RawStreams | undefined;
  /** The instant the stack is asked at: half a millisecond past the last one
   * the cut may hold, so that a reader's `< ms` and `<= ms` take the same
   * rows — all of them. */
  askMs: number;
}

type Row = {
  timestamp?: number;
  lineIndex?: number;
  logLine?: { timestamp?: number; lineIndex?: number };
};
const timeOf = (row: Row) => row?.logLine?.timestamp ?? row?.timestamp;
const lineOf = (row: Row) => (row?.logLine ?? row)?.lineIndex;

const inside = (at: number, line: number | undefined, place: Place) =>
  at !== place.ms
    ? at < place.ms
    : typeof place.cut === "string"
      ? place.cut === "after"
      : line !== undefined && line < place.cut.line;

interface RowList {
  key: string;
  rows: readonly Row[];
  /** the rows stand in log order: a cut is a prefix of the list */
  ordered: boolean;
}
interface RoundIndex {
  units: Array<{ id: string; unit: ICombatUnit; lists: RowList[] }>;
  /** the instants with a row that has no line number */
  unplaced: ReadonlySet<number>;
  lines: RoundLineSource;
}
const indexes = new WeakMap<StackRound, RoundIndex>();

function indexOf(round: StackRound): RoundIndex {
  const known = indexes.get(round);
  if (known) return known;
  const unplaced = new Set<number>();
  const units = Object.entries(round.combat.units).flatMap(([id, unit]) => {
    if (!unit) return [];
    const lists: RowList[] = [];
    for (const [key, value] of Object.entries(unit)) {
      if (!Array.isArray(value)) continue;
      const rows = value as Row[];
      let ordered = true;
      for (const [i, row] of rows.entries()) {
        const [at, line] = [timeOf(row), lineOf(row)];
        if (at === undefined || line === undefined) {
          ordered = false;
          if (at !== undefined) unplaced.add(at);
        } else if (i && ordered) {
          const prev = rows[i - 1]!;
          ordered =
            timeOf(prev)! < at ||
            (timeOf(prev) === at && lineOf(prev)! <= line);
        }
      }
      lists.push({ key, rows, ordered });
    }
    return [{ id, unit, lists }];
  });
  const index: RoundIndex = {
    units,
    unplaced,
    lines: stamped(
      roundLinesOf(withRoundLines(round.combat, round.streams?.roundLines)),
    ),
  };
  indexes.set(round, index);
  return index;
}

/** The lines with their instants read once (a round's own `rawLines` parse
 * the date of every line they are asked for). */
function stamped(lines: RoundLineSource): RoundLineSource {
  const stamps = Array.from({ length: lines.length }, (_, i) =>
    lines.stampAt(i),
  );
  return { ...lines, stampAt: (i) => stamps[i] ?? null, textAt: (i) => lines.textAt(i) };
}

/** Does the log say which rows of `ms` came first? */
export const orderKnownAt = (round: StackRound, ms: number): boolean =>
  !indexOf(round).unplaced.has(ms);

function cutRows({ rows, ordered }: RowList, place: Place): readonly Row[] {
  if (!ordered)
    return rows.filter((row) => {
      const at = timeOf(row);
      // a row that states no time cannot be shown to be past
      return at !== undefined && inside(at, lineOf(row), place);
    });
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (inside(timeOf(rows[mid]!)!, lineOf(rows[mid]!), place)) lo = mid + 1;
    else hi = mid;
  }
  return lo === rows.length ? rows : rows.slice(0, lo);
}

export function cutStackRound(round: StackRound, place: Place): PrefixRound {
  const { units, lines } = indexOf(round);
  const { combat: whole, streams } = round;
  const { startTime } = whole;
  const seen = (tSeconds: number, line?: number) =>
    inside(Math.round(startTime + tSeconds * 1000), line, place);
  const at = (i: number) => {
    const ms = lines.stampAt(i);
    return ms !== null && inside(ms, i, place) ? ms : null;
  };
  // past the asked instant by either reading of it (`askMs`, rounded up)
  const endTime = place.ms + 2;
  const combat = {
    ...whole,
    // The round is still on: how and when it ended is not known yet.
    endTime,
    durationInSeconds: (endTime - startTime) / 1000,
    units: Object.fromEntries(
      units.map(({ id, unit, lists }) => [
        id,
        {
          ...unit,
          ...Object.fromEntries(
            lists.map((list) => [list.key, cutRows(list, place)]),
          ),
        },
      ]),
    ),
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  return {
    combat: withLineSource(combat, {
      length: lines.length,
      stampAt: at,
      textAt: (i) => (at(i) === null ? undefined : lines.textAt(i)),
    }),
    streams: streams && {
      available: streams.available,
      castFailed: streams.castFailed.filter((f) =>
        seen(f.tSeconds, f.lineIndex),
      ),
      manaSamples: streams.manaSamples.filter((m) => seen(m.tSeconds)),
    },
    askMs: place.ms + 0.5,
  };
}
