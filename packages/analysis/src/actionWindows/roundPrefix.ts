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
 * A cut is not a copy of the round with shorter lists. The parsed round holds,
 * in fields of its own and inside its rows, what the parser made of ALL its
 * lines. So nothing is copied by default: `UNIT` and `ROUND` name for every
 * field where its value at a place comes from, and a field added to the round
 * without a rule does not compile. What the parser works out across rows is
 * read again from the lines (`RoundFacts`, `roundLines.ts`), and must be what
 * the parser makes of the lines written by then: the check is
 * `eval/src/actionStack/cutFields.ts`, field by field.
 *
 * Where the round's evidence says nothing of a fact (no lines kept: an old
 * document, a round built by hand), or ends on another value than the round
 * has, the round's own value stands in: `cutFallbacks` lists them, and on a
 * real log there are none. An owner is the exception: unsaid, a pet has none.
 */
import type {
  AtomicArenaCombat,
  CombatantInfo,
  IAbsorbEvent,
  IAdvancedAction,
  IAuraEvent,
  ICombatUnit,
  IEmpowerEvent,
  IHealAbsorbEvent,
  IHpEvent,
  IMissEvent,
  ISpellEvent,
  RosterFact,
  SettledUnit,
  UnsettledRow,
} from "@gladlog/parser-compat";
import {
  CombatUnitReaction,
  CombatUnitType,
  kindToType,
  listedPlayer,
  MAX_HP_LAG_MS,
  reactionToLegacy,
  regionOfNames,
  rowsOfLineAlone,
} from "@gladlog/parser-compat";

import { historyClock } from "../utils/openingHistory";
import type { RawStreams } from "../utils/rawStreams";
import {
  eventTextAt,
  roundLinesOf,
  type RoundLineSource,
  withLineSource,
  withRoundLines,
} from "../utils/roundLines";
import {
  ROWS_READ_MS,
  type StackRound,
} from "../utils/stackReadiness";

/** A place in the log: all rows before its millisecond, and of that
 * millisecond none, all, or the ones written before a line. A line bounds the
 * rows of earlier stamps too: one the log wrote after it is later, whatever
 * its clock says. */
export interface Place {
  readonly ms: number;
  readonly cut:
    | "before"
    | "after"
    | {
        readonly line: number;
        /** …with the rows of that millisecond that have no number */
        readonly unplaced?: true;
      };
  /** The instant to read the button at, where it is not the place's own: a
   * question put between two milliseconds, or past the round's last one. The
   * rows are the place's all the same. */
  readonly askMs?: number;
}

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
 * only by its earlier millisecond, unless the place has it in (`unplaced`). */
const inside = (at: number, line: number | undefined, { ms, cut }: Place) =>
  typeof cut === "string"
    ? at < ms || (at === ms && cut === "after")
    : line === undefined
      ? at < ms || (at === ms && !!cut.unplaced)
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
  const { cut } = place;
  // (rows without a number are in by the clock alone)
  if (!(typeof cut === "string" ? list.timed : list.placed)) return undefined;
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

/**
 * Where a cut's value of a field comes from.
 *  - a function: worked out at the place;
 *  - `rows`: the field's rows logged by then (`rowsAt`);
 *  - `opening`: the round's own value, which its first lines state;
 *  - `closed`: how the round went on or ended. Reading it throws: at the asked
 *    instant there is no answer, and no reader may take one;
 *  - `unset`: the converter never fills it.
 */
type Rule<V, C> =
  | ((at: C) => V)
  | "closed"
  | (NonNullable<V> extends readonly unknown[] ? "rows" : "opening")
  | (undefined extends V ? "unset" : never);

type KeyOf<T> = T extends T ? keyof T : never;
type ValueOf<T, K> = T extends T ? (K extends keyof T ? T[K] : never) : never;
/** One rule for every field of `T`, optional ones too. */
export type FieldRules<T, C> = {
  readonly [K in KeyOf<T>]-?: Rule<ValueOf<T, K>, C>;
};

/** The round as the analysis enters it (`arenaLeave.ts` adds two fields). */
type AnalysedRound = AtomicArenaCombat & {
  roundOver?: unknown;
  loggedEndTime?: number;
};

export const UNIT_FIELDS: FieldRules<ICombatUnit, UnitAt> = {
  id: "opening",
  name: ({ at, id }) => at.nameOf(id),
  ownerId: ({ at, id }) => at.ownerOf(id) ?? "",
  type: ({ at, id }) => at.typeOf(id),
  reaction: ({ at, id }) => at.reactionOf(id),
  info: ({ at, id }) => at.listedOf(id)?.info,
  spec: ({ at, id, unit }) => at.listedOf(id)?.spec ?? unit.spec,
  class: ({ at, id, unit }) => at.listedOf(id)?.class ?? unit.class,
  // the converter's constant
  isWellFormed: "opening",
  logClockOffsetMs: "opening",
  logStatedStartMs: "opening",
  logLobbyStatedMs: "opening",
  logRegion: ({ at }) => at.region(),
  damageIn: "rows",
  damageOut: "rows",
  healIn: "rows",
  healOut: "rows",
  absorbsIn: "rows",
  absorbsOut: "rows",
  auraEvents: "rows",
  spellCastEvents: "rows",
  castStartEvents: "rows",
  petSpellCastEvents: "rows",
  actionIn: "rows",
  actionOut: "rows",
  deathRecords: "rows",
  unconsciousRecords: "rows",
  advancedActions: "rows",
  healAbsorbsIn: "rows",
  missesOut: "rows",
  missesIn: "rows",
  empowerEnds: "rows",
  empowerStarts: "rows",
  empowerInterrupts: "rows",
  affiliation: "unset",
  absorbsDamaged: "unset",
  supportDamageIn: "unset",
  supportDamageOut: "unset",
  supportHealIn: "unset",
  supportHealOut: "unset",
  consciousDeathRecords: "unset",
};

export const ROUND_FIELDS: FieldRules<AnalysedRound, RoundAt> = {
  startTime: "opening",
  startInfo: "opening",
  dataType: "opening",
  sequenceNumber: "opening",
  timezone: "opening",
  wowVersion: "opening",
  logClockOffsetMs: "opening",
  logLobbyStatedMs: "opening",
  logRegion: (at) => at.region(),
  // the round is still on: past the asked instant by either reading of it
  // (rounded up)
  endTime: (at) => at.endTime,
  durationInSeconds: (at) => (at.endTime - at.whole.startTime) / 1000,
  units: (at) => at.units(),
  // whose log it is, is asked of the whole round: a difference from the lines
  // written by then that is meant (`eval/src/actionStack/cutFields.ts`)
  playerId: "opening",
  playerTeamId: (at) => at.recordersTeam(),
  // read through `withLineSource`
  rawLines: () => [],
  result: "closed",
  winningTeamId: "closed",
  teamMmr: "closed",
  hasAdvancedLogging: "closed",
  roundOver: "closed",
  loggedEndTime: "closed",
};

/**
 * The same for the rows a cut hands on as they are: `line` where the row's own
 * line states it, `settled` where a later line can have changed it and
 * `RoundAt.rows` puts it back, `closed` where it does and no reader takes it.
 */
type RowFields<T> = {
  readonly [K in keyof T]-?: "line" | "settled" | "closed";
};
const NAMED = {
  srcUnitFlags: "line",
  destUnitFlags: "line",
  spellId: "line",
  spellName: "line",
  timestamp: "line",
  // a player's first rows carry the bare name (`isRealmFormOf`)
  srcUnitName: "settled",
  destUnitName: "settled",
  // a nil attacker the hit's own row names (`UnsettledRow`)
  srcUnitId: "settled",
  destUnitId: "line",
  logLine: "line",
} as const;
export const ROW_FIELDS: {
  hp: RowFields<IHpEvent>;
  absorb: RowFields<IAbsorbEvent>;
  healAbsorb: RowFields<IHealAbsorbEvent>;
  miss: RowFields<IMissEvent>;
  spell: RowFields<ISpellEvent>;
  empower: RowFields<IEmpowerEvent>;
  aura: RowFields<IAuraEvent>;
  sample: RowFields<IAdvancedAction>;
} = {
  hp: {
    ...NAMED,
    amount: "line",
    // zeroed where the target ends up a pet or guardian; kept (and then
    // `line`) on every hit and heal a player took, the only ones read
    effectiveAmount: "closed",
    petDest: "closed",
    spellSchoolId: "line",
    damageSchoolId: "line",
    mitigationBaseAmount: "line",
    absorbed: "line",
    crit: "line",
    reversionHealCrit: "line",
    overkill: "line",
  },
  absorb: {
    ...NAMED,
    absorbedAmount: "line",
    shieldSpellId: "line",
    attackerId: "settled",
    attackSpellId: "line",
    attackSpellName: "line",
  },
  healAbsorb: {
    timestamp: "line",
    absorbSpellId: "line",
    absorbSpellName: "line",
    absorbCasterId: "line",
    healerId: "line",
    healSpellId: "line",
    healSpellName: "line",
    absorbedAmount: "line",
    totalAmount: "line",
    logLine: "line",
  },
  miss: { ...NAMED, missType: "line", amount: "line", crit: "line" },
  spell: {
    ...NAMED,
    extraSpellId: "line",
    extraSpellName: "line",
    powerCosts: "line",
  },
  empower: { ...NAMED, level: "line" },
  aura: { ...NAMED, auraType: "line", amount: "line" },
  sample: {
    advancedActorPowers: "line",
    advancedActorCurrentHp: "line",
    // read on the maximum a row up to a second later catches up on
    advancedActorMaxHp: "settled",
    advancedActorLoggedMaxHp: "settled",
    advancedActorPositionX: "line",
    advancedActorPositionY: "line",
    advanced: "line",
    timestamp: "line",
    advancedActorId: "line",
    logLine: "line",
  },
};

const closedBy = (keys: readonly string[], what: string): object =>
  Object.defineProperties(
    {},
    Object.fromEntries(
      keys.map((key) => [
        key,
        {
          get() {
            throw new Error(`${what}.${key} is not known at a cut`);
          },
        },
      ]),
    ),
  );
const keysBy = (rules: object, rule: string) =>
  Object.entries(rules).flatMap(([key, r]) => (r === rule ? [key] : []));
const CLOSED_ROUND = closedBy(keysBy(ROUND_FIELDS, "closed"), "round");
const CLOSED_HP = closedBy(keysBy(ROW_FIELDS.hp, "closed"), "row");

/** …and who recorded it, where the round does not say (`StackRound.unsaid`). */
const UNSAID_ROUND = Object.create(
  CLOSED_ROUND,
  Object.getOwnPropertyDescriptors(closedBy(["playerId"], "round")),
) as object;

/** Keeps what a cut does not know unreadable on a copy of it. */
export const stillOpen = <C extends object>(combat: C): C =>
  Object.setPrototypeOf(
    combat,
    Object.hasOwn(combat, "playerId") ? CLOSED_ROUND : UNSAID_ROUND,
  ) as C;

/** Fills an object by its rules; a field without a value has no key. */
function filled<C>(
  rules: object,
  from: object,
  at: C,
  rows: (key: string) => unknown,
): Record<string, unknown> {
  const out: Record<string | symbol, unknown> = {};
  for (const key of Reflect.ownKeys(rules)) {
    const rule = (rules as Record<string | symbol, unknown>)[key];
    if (rule === "closed" || rule === "unset") continue;
    const value =
      typeof rule === "function"
        ? (rule as (at: C) => unknown)(at)
        : rule === "rows"
          ? rows(key as string)
          : (from as Record<string | symbol, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** The lists a pet's rows are in as its owner's: its casts (the parser's
 * `petCasts`, from the pet's own `spellCastEvents`) and what it dealt, healed
 * and absorbed (`mergePetEvents`). */
const OWNERS_LISTS = {
  petSpellCastEvents: "spellCastEvents",
  damageOut: "damageOut",
  healOut: "healOut",
  absorbsOut: "absorbsOut",
} as const;
type OwnersList = keyof typeof OWNERS_LISTS;
const OWNERS_KEYS = Object.keys(OWNERS_LISTS) as OwnersList[];
type Sourced = Row & { srcUnitId?: string };

interface RoundIndex {
  units: Map<string, { unit: ICombatUnit; lists: Map<string, RowList<Row>> }>;
  /** by unit: what the lines make of it, in log order */
  roster: ReadonlyMap<string, readonly RosterFact[]>;
  /** by player: the COMBATANT_INFO rows */
  listed: ReadonlyMap<string, ReadonlyArray<{ line: number; text: string }>>;
  /** the units whose rows can stand in another's lists, in the round's order:
   * their rows by the owner's list, and whose list has them now */
  sources: Map<
    string,
    Map<OwnersList, { rows: RowList<Row>; home: string | undefined }>
  >;
  unsettled: readonly UnsettledRow[];
  /** the order of the absorbs that protected a unit */
  byVictim: (a: Row, b: Row) => number;
  /** the players' sides are the ones their teams give */
  byTeams: boolean;
  /** the instants with a row that has no line number */
  unplaced: ReadonlySet<number>;
  lines: RoundLineSource;
  stamps: RowList<number | null>;
  clock: ReturnType<typeof historyClock>;
  /** the lines before the round's own start, which the clock leaves out */
  early: number;
  failed: RowList<RawStreams["castFailed"][number]>;
  mana: RowList<RawStreams["manaSamples"][number]>;
  fallbacks: readonly string[];
  /** what the players' names say of the region, by the names there are */
  regions: Map<string, string | undefined>;
}
const indexes = new WeakMap<StackRound, RoundIndex>();

const HP_LISTS = new Set(["damageIn", "damageOut", "healIn", "healOut"]);
const isPlayer = (id: string) => id.startsWith("Player-");

/** A hit or heal without what the end of the round decided about its target
 * (`ROW_FIELDS.hp`): the same copy for the pet's row and its owner's. */
function openTarget(row: Row, copies: Map<Row, Row>): Row {
  let copy = copies.get(row);
  if (!copy) {
    const {
      effectiveAmount: _whole,
      petDest: _kind,
      ...own
    } = row as Row & Partial<IHpEvent>;
    copy = Object.setPrototypeOf(own, CLOSED_HP) as Row;
    copies.set(row, copy);
  }
  return copy;
}

const ACTION_LISTS = new Set(["actionIn", "actionOut"]);
/** The two parameters of a swing's row that hold digits of its advanced block:
 * the parser blanks them on the line that is the swing's hit and leaves them on
 * one whose twin is (`slim.ts`), so which it is can hang on a later line. They
 * say nothing `advancedActions` does not, and a cut has them blank. */
export const SWING_LEFTOVERS: ReadonlySet<number> = new Set([11, 12]);
function openSwing(row: Row): Row {
  const { logLine } = row as Row & Pick<ISpellEvent, "logLine">;
  if (!String(logLine.event).startsWith("SWING_")) return row;
  const parameters = logLine.parameters.map((p, i) =>
    SWING_LEFTOVERS.has(i) ? "" : p,
  );
  return { ...row, logLine: { ...logLine, parameters } } as Row;
}

/** By whose team the sides go. */
const recorderOf = ({ combat, sideOf }: StackRound): string =>
  sideOf ?? combat.playerId;
const teamOf = (info: CombatantInfo | undefined) => info?.teamId ?? null;
const sideOf = (info: CombatantInfo, team: string) =>
  info.teamId === team ? CombatUnitReaction.Friendly : CombatUnitReaction.Hostile;

function indexOf(round: StackRound): RoundIndex {
  const known = indexes.get(round);
  if (known) return known;
  const { combat, streams } = round;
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
  const { roster: said = [], unsettled = [] } = lines.facts?.() ?? {};
  const roster = groupBy(said, (f) => f.id);
  const listed = new Map<string, Array<{ line: number; text: string }>>();
  for (let line = 0; line < lines.length; line++) {
    const event = eventTextAt(lines, line);
    if (!event.startsWith("COMBATANT_INFO,")) continue;
    const id = event.split(",", 2)[1]!;
    const of = listed.get(id) ?? [];
    listed.set(id, of);
    of.push({ line, text: lines.textAt(line)! });
  }

  const unplaced = new Set<number>();
  const units: RoundIndex["units"] = new Map();
  const sources: RoundIndex["sources"] = new Map();
  const copies = new Map<Row, Row>();
  const strays = new Map<string, Map<OwnersList, { rows: Row[]; home: string }>>();
  for (const [id, unit] of Object.entries(combat.units)) {
    if (!unit) continue;
    const lists = new Map<string, RowList<Row>>();
    for (const key of keysBy(UNIT_FIELDS, "rows")) {
      const own = unit[key as keyof ICombatUnit] as Row[] | undefined;
      if (!own) continue;
      // (what a player took is settled on its own line: Guardian Spirit's heal
      // prices the priest's press off the priest's `healOut`. A player by the
      // id, as the parser has it: the roster may name them later)
      const rows =
        HP_LISTS.has(key)
          ? own.map((r) =>
              isPlayer((r as Partial<IHpEvent>).destUnitId ?? "")
                ? r
                : openTarget(r, copies),
            )
          : ACTION_LISTS.has(key)
            ? own.map(openSwing)
            : own;
      const list = rowList(rows, timeOf, lineOf);
      for (const [i, at] of list.at.entries())
        if (at !== undefined && list.line[i] === undefined) unplaced.add(at);
      lists.set(key, list);
      if (!(key in OWNERS_LISTS)) continue;
      for (const row of rows as Sourced[]) {
        const src = row.srcUnitId;
        if (!src || src === id || isPlayer(src) || combat.units[src]?.info)
          continue;
        const of = strays.get(src) ?? new Map<OwnersList, never>();
        strays.set(src, of);
        const held = of.get(key as OwnersList) ?? { rows: [], home: id };
        of.set(key as OwnersList, held);
        held.rows.push(row);
      }
    }
    units.set(id, { unit, lists });
  }
  for (const id of new Set([...units.keys(), ...strays.keys()])) {
    const own = units.get(id);
    if (own?.unit.info || isPlayer(id)) continue;
    sources.set(
      id,
      new Map(
        OWNERS_KEYS.map((key) => {
          const stray = strays.get(id)?.get(key);
          return [
            key,
            {
              rows:
                own?.lists.get(OWNERS_LISTS[key]) ??
                rowList(stray?.rows ?? [], timeOf, lineOf),
              home: stray?.home,
            },
          ];
        }),
      ),
    );
  }

  const team = teamOf(combat.units[recorderOf(round)]?.info);
  const players = [...units.values()].flatMap(({ unit }) =>
    unit.info ? [{ ...unit, info: unit.info }] : [],
  );
  const byTeams =
    team !== null &&
    players.every(({ info, reaction }) => sideOf(info, team) === reaction);
  const fallbacks: string[] = byTeams ? [] : ["reaction|teams"];
  for (const [id, { unit }] of units) {
    const end = roster.get(id)?.at(-1);
    if (!end) fallbacks.push(`unit|${id}`);
    else {
      if ((end.name ?? "") !== unit.name) fallbacks.push(`name|${id}`);
      if (kindToType(end.kind) !== unit.type) fallbacks.push(`type|${id}`);
      if ((end.ownerId ?? "") !== unit.ownerId) fallbacks.push(`ownerId|${id}`);
      if (!unit.info && reactionToLegacy(end.reaction) !== unit.reaction)
        fallbacks.push(`reaction|${id}`);
    }
    if (unit.info && !listed.has(id)) fallbacks.push(`info|${id}`);
  }

  const atS = ({ tSeconds }: { tSeconds: number }) =>
    Math.round(combat.startTime + tSeconds * 1000);
  const early = stamps.at.findIndex(
    (ms) => ms !== undefined && ms >= combat.startTime,
  );
  const index: RoundIndex = {
    units,
    roster,
    listed,
    sources,
    unsettled,
    byVictim: victimOrder([...roster.keys()]),
    byTeams,
    unplaced,
    lines: stamped,
    stamps,
    clock: historyClock(combat.startTime, stamped),
    early: early < 0 ? lines.length : early,
    failed: rowList(streams?.castFailed ?? [], atS, (f) => f.lineIndex),
    mana: rowList(streams?.manaSamples ?? [], atS, (m) => m.lineIndex),
    fallbacks,
    regions: new Map(),
  };
  indexes.set(round, index);
  return index;
}

/** `buildAbsorbsByVictim`'s: by time, then as its walk over the units meets
 * them — each unit's as the attacker first, then its own shields' — by line. */
function victimOrder(ids: readonly string[]) {
  const place = new Map(ids.map((id, i) => [id, i]));
  const met = (row: Row) => {
    const { attackerId = "", srcUnitId } = row as Partial<IAbsorbEvent>;
    const of = (id: string) => 2 * (place.get(id) ?? Infinity);
    return Math.min(of(attackerId), of(srcUnitId ?? "") + 1);
  };
  return (a: Row, b: Row): number => {
    const [x, y] = [met(a), met(b)];
    return (
      timeOf(a)! - timeOf(b)! ||
      (x === y ? 0 : x - y) ||
      (lineOf(a) ?? 0) - (lineOf(b) ?? 0)
    );
  };
}

function groupBy<T>(rows: readonly T[], of: (row: T) => string) {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(of(row)) ?? [];
    out.set(of(row), list);
    list.push(row);
  }
  return out;
}

/** The fields of this round a cut takes from the whole for want of evidence. */
export const cutFallbacks = (round: StackRound): readonly string[] =>
  indexOf(round).fallbacks;

/** Does the log say which rows of `ms` came first? */
export const orderKnownAt = (round: StackRound, ms: number): boolean =>
  !indexOf(round).unplaced.has(ms);

/** The same round without its recorder, for what does not turn on who that was,
 * from where every player is listed on: before, whose side a unit is on waits
 * for the recorder's own row. */
export function unsaidAt(round: StackRound, atMs: number): StackRound {
  const { unsaid } = round;
  if (!unsaid || indexOf(unsaid).listed.size === 0) return round;
  return atMs >= Math.max(...listedPlaces(unsaid)) + 1 ? unsaid : round;
}

/** The instants the round's COMBATANT_INFO rows were written at: from its own
 * on a player is in the round, with a side, a spec and talents. A round
 * without its lines has everybody from the start. */
export function listedPlaces(round: StackRound, id?: string): readonly number[] {
  const { listed, stamps } = indexOf(round);
  const rows = id === undefined ? [...listed.values()].flat() : listed.get(id);
  return [...new Set(rows?.map((r) => stamps.at[r.line]!))];
}

interface UnitAt {
  at: RoundAt;
  id: string;
  unit: ICombatUnit;
}

const FOLDED_KINDS: ReadonlySet<CombatUnitType> = new Set([
  CombatUnitType.Pet,
  CombatUnitType.Guardian,
]);

/** The lists an unsettled line has rows in that a later line changes (a swing
 * is mirrored in the action lists too, once per line, whatever its twin). */
const REREAD_LISTS: ReadonlySet<string> = new Set([
  "damageIn",
  "damageOut",
  "absorbsIn",
  "absorbsOut",
]);
/** The converter's order of a unit's own rows: by time, its hits before the
 * shields that ate one, by line. */
const standsAfter = (a: Row, b: Row) =>
  (timeOf(a)! - timeOf(b)! ||
    Number("absorbedAmount" in a) - Number("absorbedAmount" in b) ||
    (lineOf(a) ?? 0) - (lineOf(b) ?? 0)) > 0;

/** The round at one place: what the rules read. */
class RoundAt {
  readonly whole: AtomicArenaCombat;
  readonly endTime: number;
  private readonly settled = new Map<string, SettledUnit | undefined>();
  private readonly players = new Map<
    string,
    ReturnType<typeof listedPlayer>
  >();
  private made: Record<string, ICombatUnit> | undefined;
  /** the rows that stand by themselves yet, by unit; the lines the whole round
   * reads otherwise */
  private readonly alone: Array<Record<string, ICombatUnit>> = [];
  private readonly reread = new Set<number>();
  /** `<owner's id>|<list>` of the lists a pet's rows are not in as in the
   * whole round */
  private readonly regrouped = new Set<string>();
  /** the players still under another name: the whole round's, and theirs */
  private readonly renamed = new Map<string, { from: string; to: string }>();

  private readonly recorder: string;

  constructor(
    private readonly index: RoundIndex,
    round: StackRound,
    private readonly place: Place,
    askMs: number,
  ) {
    this.whole = round.combat;
    this.recorder = recorderOf(round);
    this.endTime = Math.floor(askMs) + 2;
    const { sources, unsettled, lines, units } = index;
    for (const [src, lists] of sources)
      for (const [key, { rows, home }] of lists) {
        const now = this.homeOf(src, key);
        if (now === home || !cutRows(rows, place).length) continue;
        for (const owner of [now, home])
          if (owner !== undefined) this.regrouped.add(`${owner}|${key}`);
      }
    for (const { line, from, until, as } of unsettled) {
      if (!this.has(from) || this.has(until)) continue;
      this.reread.add(line);
      const text = as === "alone" ? lines.textAt(line) : undefined;
      if (text === undefined) continue;
      this.alone.push(rowsOfLineAlone(text, line, this.names()));
    }
    for (const [id, { unit }] of units) {
      const name = this.nameOf(id);
      if (isPlayer(id) && name !== unit.name)
        this.renamed.set(id, { from: unit.name, to: name });
    }
  }

  /** Was the line written by then? */
  private has(line: number): boolean {
    const at = this.index.stamps.at[line];
    return at !== undefined && inside(at, line, this.place);
  }

  /** What the lines make of the unit; undefined when none names it yet. */
  private settledOf(id: string): SettledUnit | undefined {
    if (!this.settled.has(id))
      this.settled.set(
        id,
        this.index.roster
          .get(id)
          ?.filter((f) => this.has(f.line))
          .at(-1),
      );
    return this.settled.get(id);
  }

  private names(): Map<string, SettledUnit> {
    return new Map(
      [...this.index.roster.keys()].flatMap((id) => {
        const unit = this.settledOf(id);
        return unit ? [[id, unit] as const] : [];
      }),
    );
  }

  /** The lines' value where they end up at the round's own, else the
   * round's (`cutFallbacks`). */
  private or<V>(id: string, whole: V, of: (unit: SettledUnit) => V): V {
    const end = this.index.roster.get(id)?.at(-1);
    const now = this.settledOf(id);
    return end && now && of(end) === whole ? of(now) : whole;
  }

  nameOf(id: string): string {
    const { name } = this.index.units.get(id)!.unit;
    return this.or(id, name, (u) => u.name ?? "");
  }
  typeOf(id: string): CombatUnitType {
    const whole = this.index.units.get(id)?.unit.type;
    if (whole !== undefined) return this.or(id, whole, (u) => kindToType(u.kind));
    // a pet the round has the casts of and no unit
    return kindToType(this.settledOf(id)?.kind ?? "");
  }
  ownerOf(id: string): string | undefined {
    return this.settledOf(id)?.ownerId;
  }

  /** The player as the last COMBATANT_INFO row written by then has it. */
  listedOf(id: string): Pick<ICombatUnit, "info" | "spec" | "class"> | undefined {
    const unit = this.index.units.get(id)?.unit;
    if (!unit?.info) return undefined;
    const rows = this.index.listed.get(id);
    if (!rows) return unit;
    const row = rows.filter((r) => this.has(r.line)).at(-1);
    if (!row) return undefined;
    // the round's own is the last one's
    if (row === rows.at(-1)) return unit;
    if (!this.players.has(id)) this.players.set(id, listedPlayer(row.text));
    return this.players.get(id);
  }

  recordersTeam(): string | null {
    return teamOf(this.listedOf(this.recorder)?.info);
  }

  reactionOf(id: string): CombatUnitReaction {
    const { unit } = this.index.units.get(id)!;
    const info = this.listedOf(id)?.info;
    if (!info) return this.or(id, unit.reaction, (u) => reactionToLegacy(u.reaction));
    if (!this.index.byTeams) return unit.reaction;
    const team = this.recordersTeam();
    const now = this.settledOf(id);
    return team !== null
      ? sideOf(info, team)
      : now
        ? reactionToLegacy(now.reaction)
        : unit.reaction;
  }

  /** Is the unit there yet: named by a line, and for a player listed too (the
   * converter leaves an unlisted one out). */
  isThere(id: string): boolean {
    const { unit } = this.index.units.get(id)!;
    return (
      (!this.index.roster.has(id) || this.settledOf(id) !== undefined) &&
      (!unit.info || this.listedOf(id) !== undefined)
    );
  }

  region(): string | undefined {
    const { roster, units, regions } = this.index;
    if (roster.size === 0) return this.whole.logRegion;
    const names: Array<readonly [id: string, name: string]> = [];
    for (const id of units.keys())
      if (isPlayer(id) && this.isThere(id)) names.push([id, this.nameOf(id)]);
    const key = names.join();
    if (!regions.has(key)) regions.set(key, regionOfNames(names));
    return regions.get(key);
  }

  /** Whose list the rows of `src` are in, beside its own. */
  private homeOf(src: string, key: OwnersList): string | undefined {
    const owner = this.ownerOf(src);
    if (!owner) return undefined;
    const unit = this.index.units.get(owner)?.unit;
    if (key === "petSpellCastEvents")
      return unit && FOLDED_KINDS.has(this.typeOf(src)) ? owner : undefined;
    return unit?.info && this.isThere(owner) ? owner : undefined;
  }

  units(): Record<string, ICombatUnit> {
    if (this.made) return this.made;
    const made: Record<string, ICombatUnit> = {};
    for (const [id, { unit }] of this.index.units)
      if (this.isThere(id))
        made[id] = filled<UnitAt>(UNIT_FIELDS, unit, { at: this, id, unit }, (key) =>
          this.rows(id, key),
        ) as unknown as ICombatUnit;
    return (this.made = made);
  }

  private rows(id: string, key: string): readonly Row[] | undefined {
    const { index, place } = this;
    const list = index.units.get(id)!.lists.get(key);
    if (!list) return undefined;
    let rows: readonly Row[] = cutRows(list, place);
    if (key === "advancedActions")
      return beforeCatchUp(rows as readonly IAdvancedAction[]);
    if (
      this.regrouped.has(`${id}|${key}`) ||
      (this.reread.size && REREAD_LISTS.has(key) && key in OWNERS_LISTS)
    )
      rows = this.regroup(id, key as OwnersList, rows);
    else rows = this.asRead(id, key, rows);
    if (this.renamed.size) rows = rows.map((r) => this.underName(r));
    return rows;
  }

  /** An owner's list made as the converter makes it: the unit's own rows, then
   * those of each pet that is its own by then, by time. */
  private regroup(id: string, key: OwnersList, rows: readonly Sourced[]) {
    const { sources } = this.index;
    const own = rows.filter(
      ({ srcUnitId: src = "" }) => src === id || !sources.has(src),
    );
    const out = [...this.asRead(id, key, own)];
    for (const [src, lists] of sources)
      if (src !== id && this.homeOf(src, key) === id)
        out.push(...this.asRead(src, key, cutRows(lists.get(key)!.rows, this.place)));
    const byLine = key === "petSpellCastEvents";
    return out.sort(
      (a, b) =>
        timeOf(a)! - timeOf(b)! ||
        (byLine ? (lineOf(a) ?? 0) - (lineOf(b) ?? 0) : 0),
    );
  }

  /** A unit's own rows with the unsettled lines read as they were by then. */
  private asRead(id: string, key: string, rows: readonly Row[]): readonly Row[] {
    if (!this.reread.size || !REREAD_LISTS.has(key)) return rows;
    const kept = rows.filter((r) => !this.reread.has(lineOf(r) ?? -1));
    if (key === "absorbsIn") {
      for (const units of this.alone)
        kept.push(...((units[id]?.absorbsIn ?? []) as Row[]));
      return kept.sort(this.index.byVictim);
    }
    for (const units of this.alone)
      for (const row of (units[id]?.[key as keyof ICombatUnit] ?? []) as Row[]) {
        let i = kept.length;
        while (i > 0 && standsAfter(kept[i - 1]!, row)) i--;
        kept.splice(i, 0, row);
      }
    return kept;
  }

  private underName(row: Row): Row {
    const r = row as Row & Partial<ISpellEvent>;
    const src = this.renamed.get(r.srcUnitId ?? "");
    const dest = this.renamed.get(r.destUnitId ?? "");
    const srcUnitName = src && r.srcUnitName === src.from ? src.to : r.srcUnitName;
    const destUnitName =
      dest && r.destUnitName === dest.from ? dest.to : r.destUnitName;
    if (srcUnitName === r.srcUnitName && destUnitName === r.destUnitName)
      return row;
    return Object.assign(Object.create(Object.getPrototypeOf(row) as object), row, {
      srcUnitName,
      destUnitName,
    }) as Row;
  }
}

/** The samples as they read before a later one's maximum caught up: a lagging
 * one is read on the maximum of the first sample after it that has another
 * (`laggingMaxHpCorrected`), which may not be written yet. */
function beforeCatchUp(
  rows: readonly IAdvancedAction[],
): readonly Row[] {
  let out: IAdvancedAction[] | undefined;
  const last = rows.at(-1);
  const logged = (s: IAdvancedAction) =>
    s.advancedActorLoggedMaxHp ?? s.advancedActorMaxHp;
  for (let i = rows.length - 1; i >= 0; i--) {
    const { advancedActorLoggedMaxHp: own, ...sample } = rows[i]!;
    if (last!.timestamp - sample.timestamp > MAX_HP_LAG_MS) break;
    if (own === undefined) continue;
    if (rows.slice(i + 1).some((s) => logged(s) !== own)) continue;
    out ??= [...rows];
    out[i] = { ...sample, advancedActorMaxHp: own };
  }
  return out ?? rows;
}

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
        firstOf: lines,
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
  const askMs =
    place.askMs ??
    (place.cut === "before" ? place.ms : place.ms + ROWS_READ_MS);
  const at = new RoundAt(index, round, place, askMs);
  const { lines, clock } = cutLines(index, whole.startTime, place);
  const combat = stillOpen(
    filled(ROUND_FIELDS, whole, at, () => undefined),
  ) as unknown as AtomicArenaCombat;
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
