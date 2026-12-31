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
 * Whose a pet is, the parser fills in from any row of the round; here it is
 * read again from the rows of the cut that say so (`ownerStatements.ts`). A
 * pet none of them names an owner for has none, and its casts are in nobody's
 * `petSpellCastEvents` — also in a round whose lines nobody kept.
 *
 * What a cut keeps of the whole on purpose is named here and nowhere else:
 *  - a unit's kind, side, spec and roster row (`type`, `reaction`, `spec`,
 *    `info`): the last two are the opening's, the first two a vote over all
 *    its rows, which no reader takes for a proof;
 *  - `line` cuts need line numbers: at an instant with a row that has none the
 *    order is unknown (`orderKnownAt`), and both sides are read.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { historyClock } from "../utils/openingHistory";
import {
  type OwnerStatement,
  ownerStatementReader,
  statedOwner,
} from "../utils/ownerStatements";
import type { RawStreams } from "../utils/rawStreams";
import {
  roundLinesOf,
  type RoundLineSource,
  withLineSource,
  withRoundLines,
} from "../utils/roundLines";
import type { StackRound } from "../utils/stackReadiness";

/** A place in the log: all rows before its millisecond, and of that
 * millisecond none, all, or the ones written before a line. A line bounds the
 * rows of earlier stamps too: one the log wrote after it is later, whatever
 * its clock says. */
export interface Place {
  readonly ms: number;
  readonly cut: "before" | "after" | { readonly line: number };
  /** The instant to read the button at, where it is not the place's own: a
   * question put between two milliseconds, or past the round's last one. The
   * rows are the place's all the same. */
  readonly askMs?: number;
}

/** How far past its millisecond a place is read that has rows of it
 * (`PrefixRound.askMs`). */
export const ROWS_READ_MS = 0.5;

export interface PrefixRound {
  combat: AtomicArenaCombat;
  streams: RawStreams | undefined;
  clock: (ms: number) => number | null;
  /** The instant the stack is asked at. With rows of the place's own
   * millisecond in the cut, half a millisecond on — the log knows none in
   * between — so that a reader's `< ms` and `<= ms` take the same rows. */
  askMs: number;
}

type Row = {
  timestamp?: number;
  lineIndex?: number;
  logLine?: { timestamp?: number; lineIndex?: number };
};
const timeOf = (row: Row) => row?.logLine?.timestamp ?? row?.timestamp;
const lineOf = (row: Row) => (row?.logLine ?? row)?.lineIndex;

/** The one rule of a cut. A row without a line number stands before a line
 * only by its earlier millisecond. */
const inside = (at: number, line: number | undefined, { ms, cut }: Place) =>
  typeof cut === "string"
    ? at < ms || (at === ms && cut === "after")
    : line === undefined
      ? at < ms
      : at <= ms && line < cut.line;

/** Rows a cut takes from: read once per round, cut by index. */
interface RowList<T> {
  rows: readonly T[];
  at: ReadonlyArray<number | undefined>;
  line: ReadonlyArray<number | undefined>;
  /** the rows stand in time order: a cut by the clock is a prefix */
  timed: boolean;
  /** …and in line order: so is a cut at a line */
  placed: boolean;
}
function rowList<T>(
  rows: readonly T[],
  atOf: (row: T, i: number) => number | undefined,
  lineAt: (row: T, i: number) => number | undefined,
): RowList<T> {
  const at = rows.map(atOf);
  const line = rows.map(lineAt);
  const timed = at.every(
    (t, i) => t !== undefined && Number.isFinite(t) && (!i || at[i - 1]! <= t),
  );
  return {
    rows,
    at,
    line,
    timed,
    placed:
      timed &&
      line.every((l, i) => l !== undefined && (!i || line[i - 1]! <= l)),
  };
}

/** How many of the rows are in, where they are the first ones. */
function countIn(list: RowList<unknown>, place: Place): number | undefined {
  if (!(typeof place.cut === "string" ? list.timed : list.placed))
    return undefined;
  let lo = 0;
  let hi = list.rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (inside(list.at[mid]!, list.line[mid], place)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function cutRows<T>(list: RowList<T>, place: Place): readonly T[] {
  const { rows, at, line } = list;
  const n = countIn(list, place);
  if (n !== undefined) return n === rows.length ? rows : rows.slice(0, n);
  return rows.filter((_, i) => {
    const ms = at[i];
    // a row that states no time cannot be shown to be past
    return ms !== undefined && inside(ms, line[i], place);
  });
}

/** The lists a pet's rows are in as its owner's (the parser's `petCasts`, and
 * `mergePetEvents`). */
const OWNERS_LISTS = [
  "petSpellCastEvents",
  "damageOut",
  "healOut",
  "absorbsOut",
] as const;
type OwnersList = (typeof OWNERS_LISTS)[number];
type Sourced = Row & { srcUnitId?: string };

interface RoundIndex {
  units: Array<{
    id: string;
    unit: ICombatUnit;
    lists: Array<{ key: string; list: RowList<Row> }>;
    /** whose rows, beside the unit's own, are in its lists: the first one's
     * place */
    foreign: Array<{ src: string; list: OwnersList; at: number; line?: number }>;
  }>;
  /** the instants with a row that has no line number */
  unplaced: ReadonlySet<number>;
  lines: RoundLineSource;
  stamps: RowList<number | null>;
  clock: ReturnType<typeof historyClock>;
  /** the lines before the round's own start, which the clock leaves out */
  early: number;
  /** by unit: what the log says about its owner, in log order */
  owners: ReadonlyMap<
    string,
    Array<{ said: OwnerStatement; at: number; line: number }>
  >;
  failed: RowList<RawStreams["castFailed"][number]>;
  mana: RowList<RawStreams["manaSamples"][number]>;
}
const indexes = new WeakMap<StackRound, RoundIndex>();

function indexOf(round: StackRound): RoundIndex {
  const known = indexes.get(round);
  if (known) return known;
  const { combat, streams } = round;
  const unplaced = new Set<number>();
  const units = Object.entries(combat.units).flatMap(([id, unit]) => {
    if (!unit) return [];
    const lists: RoundIndex["units"][number]["lists"] = [];
    const foreign: RoundIndex["units"][number]["foreign"] = [];
    for (const [key, value] of Object.entries(unit)) {
      if (!Array.isArray(value)) continue;
      const list = rowList(value as Row[], timeOf, lineOf);
      for (const [i, at] of list.at.entries())
        if (at !== undefined && list.line[i] === undefined) unplaced.add(at);
      lists.push({ key, list });
      if (!(OWNERS_LISTS as readonly string[]).includes(key)) continue;
      const seen = new Set<string>();
      for (const [i, { srcUnitId: src }] of (value as Sourced[]).entries()) {
        const at = list.at[i];
        if (!src || src === id || seen.has(src) || at === undefined) continue;
        if (src.startsWith("Player-") || combat.units[src]?.info) continue;
        seen.add(src);
        foreign.push({ src, list: key as OwnersList, at, line: list.line[i] });
      }
    }
    return [{ id, unit, lists, foreign }];
  });
  const lines = roundLinesOf(withRoundLines(combat, streams?.roundLines));
  // read once: a round's own `rawLines` parse the date of a line each time
  const stamps = rowList(
    Array.from({ length: lines.length }, (_, i) => lines.stampAt(i)),
    (ms) => ms ?? undefined,
    (_, i) => i,
  );
  const stamped: RoundLineSource = {
    length: lines.length,
    stampAt: (i) => stamps.rows[i] ?? null,
    textAt: (i) => lines.textAt(i),
  };
  const owners: Map<
    string,
    Array<{ said: OwnerStatement; at: number; line: number }>
  > = new Map();
  const read = ownerStatementReader();
  for (let i = 0; i < lines.length; i++) {
    const text = lines.textAt(i);
    const at = stamps.at[i];
    const said = text !== undefined && at !== undefined && read(text);
    if (!said) continue;
    const of = owners.get(said.unitId) ?? [];
    owners.set(said.unitId, of);
    of.push({ said, at: at!, line: i });
  }
  const atS = ({ tSeconds }: { tSeconds: number }) =>
    Math.round(combat.startTime + tSeconds * 1000);
  const early = stamps.at.findIndex(
    (ms) => ms !== undefined && ms >= combat.startTime,
  );
  const index: RoundIndex = {
    units,
    unplaced,
    lines: stamped,
    stamps,
    clock: historyClock(combat.startTime, stamped),
    early: early < 0 ? lines.length : early,
    owners,
    failed: rowList(streams?.castFailed ?? [], atS, (f) => f.lineIndex),
    mana: rowList(streams?.manaSamples ?? [], atS, () => undefined),
  };
  indexes.set(round, index);
  return index;
}

/** Does the log say which rows of `ms` came first? */
export const orderKnownAt = (round: StackRound, ms: number): boolean =>
  !indexOf(round).unplaced.has(ms);

/** The round's lines up to the place, and the clock they make. */
function cutLines(
  { lines, stamps, clock, early }: RoundIndex,
  startTime: number,
  place: Place,
): { lines: RoundLineSource; clock: PrefixRound["clock"] } {
  const n = countIn(stamps, place);
  if (n !== undefined)
    return {
      lines: {
        length: n,
        stampAt: (i) => (i < n ? lines.stampAt(i) : null),
        textAt: (i) => (i < n ? lines.textAt(i) : undefined),
      },
      clock: (ms) => clock(ms, Math.max(0, n - early)),
    };
  // out of time order: a line past the place leaves its number without a time
  let length = lines.length;
  const seen = (i: number) => {
    const ms = stamps.at[i];
    return ms !== undefined && inside(ms, i, place);
  };
  while (length > 0 && !seen(length - 1)) length--;
  const cut: RoundLineSource = {
    length,
    stampAt: (i) => (seen(i) ? stamps.rows[i]! : null),
    textAt: (i) => (seen(i) ? lines.textAt(i) : undefined),
  };
  return { lines: cut, clock: historyClock(startTime, cut) };
}

export function cutStackRound(round: StackRound, place: Place): PrefixRound {
  const index = indexOf(round);
  const { combat: whole, streams } = round;
  const { startTime } = whole;
  const askMs =
    place.askMs ??
    (place.cut === "before" ? place.ms : place.ms + ROWS_READ_MS);
  // past the asked instant by either reading of it (rounded up)
  const endTime = Math.floor(askMs) + 2;

  const known = new Map<string, string | undefined>();
  const ownerAt = (id: string): string | undefined => {
    if (!known.has(id))
      known.set(
        id,
        statedOwner(
          id,
          whole.units[id]?.type,
          (index.owners.get(id) ?? [])
            .filter((s) => inside(s.at, s.line, place))
            .map((s) => s.said),
        ),
      );
    return known.get(id);
  };
  const units: Record<string, ICombatUnit> = {};
  /** rows that are another's by the place than by the whole round */
  const moved: Array<{ to: string; list: OwnersList; rows: Sourced[] }> = [];
  for (const { id, unit, lists, foreign } of index.units) {
    const cut = Object.fromEntries(
      lists.map(({ key, list }) => [key, cutRows(list, place)]),
    ) as Record<string, readonly Sourced[]>;
    for (const key of OWNERS_LISTS) {
      const not = new Set(
        foreign
          .filter(
            (f) =>
              f.list === key &&
              inside(f.at, f.line, place) &&
              ownerAt(f.src) !== id,
          )
          .map((f) => f.src),
      );
      if (!not.size) continue;
      const rows = cut[key]!;
      cut[key] = rows.filter((r) => !not.has(r.srcUnitId ?? ""));
      for (const src of not) {
        const to = ownerAt(src);
        if (to)
          moved.push({
            to,
            list: key,
            rows: rows.filter((r) => r.srcUnitId === src),
          });
      }
    }
    units[id] = {
      ...unit,
      ...cut,
      ...(!unit.info && { ownerId: ownerAt(id) ?? "" }),
    } as unknown as ICombatUnit;
  }
  for (const { to, list, rows } of moved) {
    const owner = units[to] as unknown as Record<string, unknown> | undefined;
    if (!owner?.info) continue;
    owner[list] = [...((owner[list] as Sourced[]) ?? []), ...rows].sort(
      (a, b) =>
        timeOf(a)! - timeOf(b)! || (lineOf(a) ?? 0) - (lineOf(b) ?? 0),
    );
  }
  const { lines, clock } = cutLines(index, startTime, place);
  const combat = {
    ...whole,
    // The round is still on: how and when it ended is not known yet.
    endTime,
    durationInSeconds: (endTime - startTime) / 1000,
    units,
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  return {
    combat: withLineSource(combat, lines),
    streams: streams && {
      available: streams.available,
      castFailed: [...cutRows(index.failed, place)],
      manaSamples: [...cutRows(index.mana, place)],
    },
    clock,
    askMs,
  };
}
