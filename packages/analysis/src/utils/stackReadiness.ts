/**
 * stackReadiness.ts — the switch between the cooldown ledger's "was it ready"
 * and the 0.4.0 action stack's (rehearsal of the replacement, ruling
 * 2026-12-30 ① A).
 *
 * The ledger answers yes or no; the stack answers ready, down or unknown. The
 * ledger's predicates (`cdAvailableAt`, the window lists, …) know nothing of
 * this file. A reader that asks both gets a `Readiness`: what the stack said,
 * beside the ledger's answer. It is no yes or no — the reader states which it
 * wants (`Say`): `STANDING`, where an unknown keeps the ledger's answer, or
 * `PROVEN`, where it counts for nothing. With every switch off both are the
 * ledger's answer, unchanged.
 *
 * A rule that accuses is run under both: `STANDING` decides whether the card
 * is there, `PROVEN` whether the button on it is proven (`accused` on the
 * event). What an unproven one leads to is decided once, on the finished menu
 * (`analysis/accusedButtons.ts`), never by a reader.
 *
 * This file holds the switches, the readings and the hook the stack registers
 * itself through (`actionWindows/stackProvider.ts`): the
 * stack is built on `cooldowns.ts`, so `cooldowns.ts` cannot import it.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import {
  asEntered,
  registerBesideInput,
  registerMemoInput,
} from "./combatMemo";
import type { ControlApplication } from "./controlLifecycle";
import { recordProductionFailure } from "./productionDiagnostics";
import type { RawStreams } from "./rawStreams";

export type StackState = "ready" | "down" | "unknown";

export interface StackAnswer {
  state: StackState;
  /** the stack's reason code; an adapter's own codes start with `foe-` */
  code: string;
  /** when a button that is down comes back by the model, if it says */
  readyMs?: number;
}

/** The code of an unknown the ledger has a return for: the stack's shortened
 * model already has the button back, the ledger's price does not. The stack
 * states that return where it may (`stackProvider.ts` `statesReturn`). */
export const PRICED_RETURN = "variable-priced";
/** …and of one a row after the asked instant settles (an interrupt's refund the
 * log shows by the next press): no answer to what could be known then, and the
 * ledger's date for a line that prints what was logged. */
export const SETTLED_LATER = "priced-settled-later";
/** The code of the return it does state. */
export const STATED_PRICE = "priced-return";
/** …and of one the stack does not state: a press it counts from is dated by
 * what it left behind, at the latest it can have been. */
export const HIDDEN_PRESS_PRICE = "variable-hidden-press";
/** …and of one asked about within a batch's span (5 ms) of its press. */
export const JUST_PRESSED = "variable-just-pressed";

/** What the finished menu does with a button nothing proves:
 *  - `accuse`: the card stands, as today;
 *  - `demote`: it stands and names the unproven buttons (`readiness`);
 *  - `drop`: the button comes off the card, the card with its last one. */
export type UnknownPolicy = "accuse" | "demote" | "drop";

/** The rehearsal's switches. All off = the ledger alone. */
export const ACTION_STACK_FLAGS: {
  /** arm A: cooldown, charges and target lockouts */
  cooldown: boolean;
  /** arm B: controls, school locks, life */
  control: boolean;
  /** arm C: the global cooldown */
  gcd: boolean;
  /** arm D: distance and line of sight to an ally */
  reach: boolean;
  /** the opening proof for a button aimed at an enemy (`foe-opening`) */
  foeOpening: boolean;
  unknown: UnknownPolicy;
} = {
  cooldown: false,
  control: false,
  gcd: false,
  reach: false,
  foeOpening: false,
  unknown: "accuse",
};

type StackCondition = "cooldown" | "control" | "gcd" | "reach";

// The stack is built on the ledger's own functions: while it computes an
// answer, every reader inside it is on the ledger (else it would ask itself).
let inside = 0;

/** Do the readers ask the stack for this condition? */
export function stackReads(condition: StackCondition): boolean {
  return inside === 0 && ACTION_STACK_FLAGS[condition];
}

/** Is this the stack at work, on a round cut at a place? */
export const withinStack = (): boolean => inside > 0;

export function stackOn(): boolean {
  return inside === 0 && anySwitch();
}

// A kept reading was made with the switches one way, and the round and every
// unit it was handed on one binding.
registerMemoInput("ACTION_STACK_FLAGS", () => stackSetting());
registerBesideInput((o) => (stackOn() ? (roundOf.get(o)?.no ?? 0) : 0));
/** How the stack is set, for a cache that outlives a switch: its switches and
 * which provider answers. Empty with the stack off. */
export const stackSetting = (): string =>
  stackOn() ? `${JSON.stringify(ACTION_STACK_FLAGS)}|${providers}` : "";

/** A reader's question answered: no yes or no by itself. */
export interface Readiness {
  readonly said: StackState;
  readonly code: string;
  /** the ledger's own answer, as every reader has it today */
  readonly today: boolean;
  /** when a button that is down comes back by the stack, if it says */
  readonly readyMs?: number;
}

/** Which yes and which no a rule takes a reading for. */
export interface Say {
  ready(r: Readiness): boolean;
  down(r: Readiness): boolean;
}
/** The stack's word where it has one, the ledger's where it does not. */
export const STANDING: Say = {
  ready: (r) => (r.said === "unknown" ? r.today : r.said === "ready"),
  down: (r) => (r.said === "unknown" ? !r.today : r.said === "down"),
};
/** The stack's word alone: an unknown is neither. */
export const PROVEN: Say = {
  ready: (r) => r.said === "ready",
  down: (r) => r.said === "down",
};

/** The say for a rule that needs the button gone: what is not down may still
 * be in hand. */
export const unlessDown = (say: Say): Say => ({
  ready: (r) => !say.down(r),
  down: (r) => say.down(r),
});

/** In hand for all the stack shows: only what it shows to be down is not. A
 * "was not to be had" that stands under this reading too is proven. */
export const MAYBE: Say = unlessDown(PROVEN);

/** The ledger's answer where the stack is not asked. */
export const ledgerSays = (today: boolean): Readiness => ({
  said: today ? "ready" : "down",
  code: "ledger",
  today,
});

/** The policy is to say nothing on a button the stack does not know the state
 * of (user ruling 2026-12-31). */
export const dropsUnknown = (): boolean =>
  stackOn() && ACTION_STACK_FLAGS.unknown === "drop";

/** Nothing is to be said on it: the one test a line that states a fact asks
 * of a button (a card's go through `accusedButtons.ts`). */
export const untold = (r: Readiness | undefined): boolean =>
  r?.said === "unknown" && dropsUnknown();

/** What `read` answers whichever way the unknown buttons were: undefined
 * where it is one thing with them in hand and another with them gone. */
export function toldOf<T>(read: (say: Say) => T): T | undefined {
  if (!dropsUnknown()) return read(STANDING);
  const had = read(MAYBE);
  return same(had, read(PROVEN)) ? had : undefined;
}

/** …and of the several things it answers, the ones that are there either way. */
export function toldAmong<T>(read: (say: Say) => T[]): T[] {
  if (!dropsUnknown()) return read(STANDING);
  const gone = read(PROVEN);
  return gone.length ? read(MAYBE).filter((x) => gone.some((y) => same(x, y))) : [];
}
/** For a line that says a button was in hand: one nothing is said of
 * (`untold`) was not shown to be. */
export const sayingHeld = (): Say => (dropsUnknown() ? PROVEN : STANDING);

// (an instant that never comes and one that always was are both `null` in JSON)
const inText = (v: unknown): string | undefined =>
  JSON.stringify(v, (_, x: unknown) =>
    typeof x === "number" && !Number.isFinite(x) ? String(x) : x,
  );
const same = (a: unknown, b: unknown): boolean =>
  a === b || inText(a) === inText(b);

/** Ready by both readings. */
export const both = (a: Readiness, b: Readiness): Readiness => {
  const worst =
    [a, b].find((r) => r.said === "down") ??
    [a, b].find((r) => r.said === "unknown") ??
    a;
  return { ...worst, today: a.today && b.today };
};

/**
 * Which rows of the asked millisecond have already happened:
 *  - `before`: none of them ("could it be pressed at this instant" — the
 *    press asked about, when there is one, is on it);
 *  - `after`: all of them;
 *  - a row's own place, for a question about a logged row (a refused press):
 *    the ones the log wrote before it. No `line` where the log's order is not
 *    known: the two sides are then read, and differing they are unknown
 *    (`same-ms-order`).
 */
export type StackCut = "before" | "after" | { readonly line?: number };

/** A logged refusal as the place to ask at. */
export const cutAtRow = (row: { lineIndex?: number }): StackCut => ({
  line: row.lineIndex,
});

export interface StackAsk {
  /** the unit the press would go to; the presser when absent */
  target?: string;
  /** The question is about the button, whoever it would be pressed at: spent
   * or not, as a state line prints it. A lockout on one target (Forbearance)
   * is no cooldown. */
  button?: true;
  /** as it stood before the rows of the asked instant */
  before?: boolean;
  /** the logged row the question is about */
  row?: { lineIndex?: number };
}

/** Whom a question is about, for the provider. */
export const askedTarget = (
  ask: StackAsk | undefined,
  presser: string,
): string | undefined =>
  ask?.button ? undefined : (ask?.target ?? presser);

/** Each question once, however many rules asked it (`asked`). */
export interface StackCounts {
  /** `<condition>|<ledger>→<stack>`, one per question at an instant (or one
   * yes/no asked of a whole stretch) */
  readings: Map<string, number>;
  /** The stretches of a unit's life read for its controls: how many, and
   * their length. The key is a reading's, an unknown one with its code. */
  spans: Map<string, number>;
  spanMs: Map<string, number>;
  /** `<condition>|<code>` of the unknown ones */
  unknown: Map<string, number>;
  /** what the stack threw: read as unknown (`stack-error`), never swallowed
   * with the candidate that asked (the menu's own `catch`es would) */
  errors: Map<string, number>;
  /** a button that is down and whose return the stack does not date, where the
   * ledger had it in hand: read as never back (`backAtMs`) */
  undated: Map<string, number>;
  /** the questions counted above */
  asked: Map<string, number>;
  /** A comparison splits both by whose button was asked about (a refused press
   * is logged for the recorder alone): the unit's layer, put after the
   * condition in the keys. */
  layerOf?: (unitId: string) => string;
}
export const stackCounts: StackCounts = {
  readings: new Map(),
  spans: new Map(),
  spanMs: new Map(),
  unknown: new Map(),
  errors: new Map(),
  undated: new Map(),
  asked: new Map(),
};
const bump = (m: Map<string, number>, k: string, by = 1) =>
  m.set(k, (m.get(k) ?? 0) + by);

/** What the stack read, or undefined — the ledger answers — when it threw. */
export function guardedRead<T>(read: () => T): T | undefined {
  inside++;
  try {
    return read();
  } catch (e) {
    recordProductionFailure("stackReadiness.read");
    stackError(String((e as Error)?.message ?? e).slice(0, 120));
    return undefined;
  } finally {
    inside--;
  }
}

const STACK_ERROR: StackAnswer = { state: "unknown", code: "stack-error" };
/** A reader with a unit no round was entered for: a way into the analysis that
 * never prepared it. Nothing is known of the button then; the ledger's word
 * would pass for the stack's. */
const NO_ROUND: StackAnswer = { state: "unknown", code: "no-round" };

/** The stack's answer, or `stack-error` when it threw. */
export function guarded(
  read: () => StackAnswer | undefined,
): StackAnswer | undefined {
  let threw = true;
  const answer = guardedRead(() => {
    const said = read();
    threw = false;
    return said;
  });
  return threw ? STACK_ERROR : answer;
}

let report: ((what: string) => void) | undefined;
/** Where the product hears of an error of the stack's, once for each kind: what
 * the page then shows is an unknown like any other. */
export function onStackError(hear: (what: string) => void): void {
  report = hear;
}
function stackError(what: string): void {
  if (!stackCounts.errors.has(what)) report?.(what);
  bump(stackCounts.errors, what);
}

const MAX_ASKED = 200_000;
const layerKey = (who: string | undefined) =>
  who === undefined || !stackCounts.layerOf
    ? ""
    : `|${stackCounts.layerOf(who)}`;

/** The stack's answer beside the ledger's, counted under the question. */
export function reading(
  condition: StackCondition,
  today: boolean,
  stack: StackAnswer | undefined,
  who: string,
  question: string,
  /** the length of a stretch both sides give one answer over */
  spanMs?: number,
): Readiness {
  if (!stack) return ledgerSays(today);
  const key = `${condition}|${who}|${question}`;
  // (nobody clears it in the product)
  if (stackCounts.asked.size >= MAX_ASKED) stackCounts.asked.clear();
  if (!stackCounts.asked.has(key)) {
    stackCounts.asked.set(key, 1);
    const layer = layerKey(who);
    const pair = `${condition}${layer}|${today ? "ready" : "down"}→${stack.state}`;
    if (spanMs !== undefined) {
      const said = stack.state === "unknown" ? `${pair}:${stack.code}` : pair;
      bump(stackCounts.spans, said);
      bump(stackCounts.spanMs, said, spanMs);
    } else {
      bump(stackCounts.readings, pair);
      if (stack.state === "unknown")
        bump(stackCounts.unknown, `${condition}${layer}|${stack.code}`);
    }
  }
  return {
    said: stack.state,
    code: stack.code,
    today,
    ...(stack.readyMs !== undefined && { readyMs: stack.readyMs }),
  };
}

/** The raw evidence a round was entered with. One object per (round, evidence)
 * pair: everything the stack keeps hangs off it, so another evidence reads
 * nothing kept for this one. */
export interface StackRound {
  combat: AtomicArenaCombat;
  streams: RawStreams | undefined;
  /** what was in the evidence when it was bound (`contentOf`) */
  content?: readonly unknown[];
  /** its own number, for what is kept of a reading elsewhere */
  no: number;
  /** how many rows it had then */
  rows: number;
}
// Held beside the round and its units, never on them: a frozen object binds
// like any other, and nothing is left half bound.
const roundOf = new WeakMap<object, StackRound>();
const roundsOf = new WeakMap<object, WeakMap<object, StackRound>>();
const NO_STREAMS = {};
/** An evidence object changed in place is other evidence, also where nothing
 * was added or taken out: the binding goes by what was in it, value by value —
 * every field at any depth, with its name and each list's length, as numbers
 * and strings nobody can write to (a hash two evidences share is no proof).
 * One that cannot be read is bound all the same: unbound, its readers would
 * have no round to ask. */
const contentOf = (streams: RawStreams | undefined): readonly unknown[] => {
  const out: unknown[] = [];
  const add = (v: unknown): void => {
    if (v === null || typeof v !== "object") out.push(v);
    else if (Array.isArray(v)) {
      out.push(v.length);
      for (const x of v) add(x);
    } else
      for (const [k, x] of Object.entries(v)) {
        out.push(k);
        add(x);
      }
  };
  try {
    add(streams);
    return out;
  } catch {
    recordProductionFailure("stackReadiness.streams");
    return [{}]; // (the same as nothing, this one read again included)
  }
};
const sameContent = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
let rounds = 0;

/** How many rows it has: a round that had some put in since it was bound
 * (`combatMemo.ts`' convention; only a test does) is bound again. */
const rowsIn = (combat: AtomicArenaCombat): number =>
  unitsOf(combat)
    .flatMap((u) => Object.values(u) as unknown[])
    .reduce<number>((n, v) => n + (Array.isArray(v) ? v.length + 1 : 0), 0);

/** One per round object and evidence. Another copy of the round, or the round
 * as a teammate recorded it, is another one and is worked out again: what
 * would be shared between them is read off objects their owners may change,
 * and nothing short of a copy of one's own says they have not. */
function bindingFor(
  combat: AtomicArenaCombat,
  streams: RawStreams | undefined,
): StackRound {
  const held = roundsOf.get(combat) ?? new WeakMap<object, StackRound>();
  roundsOf.set(combat, held);
  const key = streams ?? NO_STREAMS;
  const [content, rows] = [contentOf(streams), rowsIn(combat)];
  const known = held.get(key);
  if (known?.rows === rows && sameContent(known.content ?? [], content))
    return known;
  const round = { combat, streams, content, rows, no: ++rounds };
  held.set(key, round);
  return round;
}

const unitsOf = (combat: AtomicArenaCombat): ICombatUnit[] =>
  Object.values(combat.units ?? {}).filter(Boolean);

function anySwitch(): boolean {
  const f = ACTION_STACK_FLAGS;
  return f.cooldown || f.control || f.gcd || f.reach;
}

/** Give the stack this round's raw evidence. Called where a round enters the
 * analysis (`prepareAnalysedRound`); a round without it is read on the event
 * rows alone, and an opening nobody witnessed stays unknown. The last call
 * counts: entered again with other evidence, or none, the round and its units
 * are read on that. */
export function attachStackRound(
  combat: object,
  streams: RawStreams | undefined,
): void {
  asEntered(combat);
  if (streams) asEntered(streams);
  if (!anySwitch()) return;
  counted(() => {
    const entered = combat as AtomicArenaCombat;
    const round = bindingFor(entered, streams);
    // …and for the readers that are handed a unit and no round: this copy's
    // own, whichever copy the round was first seen as
    const bound = [combat, ...unitsOf(entered)];
    if (bound.every((o) => roundOf.get(o) === round)) return;
    for (const o of bound) roundOf.set(o, round);
  });
}

/** What prepares a reading may not throw out of it either: counted, and the
 * ledger answers. */
function counted(work: () => void): void {
  try {
    work();
  } catch (e) {
    recordProductionFailure("stackReadiness.bind");
    stackError(
      `bind: ${String((e as Error)?.message ?? e).slice(0, 120)}`,
    );
  }
}

export function stackRoundOfUnit(unit: object): StackRound | undefined {
  return roundOf.get(unit);
}

/** The unit's round for a reader about to ask the stack: none is an error,
 * counted, and the answer `NO_ROUND`. */
function askedRound(
  unit: object,
  condition: StackCondition,
): StackRound | undefined {
  const round = roundOf.get(unit);
  if (!round) stackError(`bind: no round|${condition}`);
  return round;
}

const placeText = (cut: StackCut | undefined) =>
  typeof cut === "object" ? `line ${cut.line}` : (cut ?? "");

/**
 * For the readers that keep no ledger entry (a kick, a purge, a cleanse read
 * off its own cast rows): their yes or no beside the stack's answer for
 * `spellId` in this unit's hand just before the rows at `atMs` (`StackCut`).
 */
export function pressReadiness(
  today: boolean,
  unit: object,
  spellId: string,
  atMs: number,
  ask?: StackAsk,
): Readiness {
  if (!stackReads("cooldown")) return ledgerSays(today);
  const round = askedRound(unit, "cooldown");
  const id = (unit as ICombatUnit).id;
  if (!id) return ledgerSays(today);
  const target = askedTarget(ask, id);
  const cut = ask?.row && cutAtRow(ask.row);
  return reading(
    "cooldown",
    today,
    round
      ? stackProvider().cooldown(round, id, spellId, atMs, target, cut)
      : NO_ROUND,
    id,
    `${spellId}|${atMs}|${target}|${placeText(cut)}`,
  );
}

/** Where a return date past the asked instant may come from:
 *  - `asked`: from the rows of the asked instant — what a rule may hold
 *    against a player;
 *  - `logged`: from the whole round, give-backs that came later included —
 *    for a line that states when the button did come back, and only there. */
export type ReturnDate = "asked" | "logged";

/**
 * The same for a reader that dates the return: `ledgerBackMs` at or before
 * `atMs` is "in hand", and the ledger's date knows the give-backs that came
 * later. A button that is down is dated by the stack, or not at all
 * (`Infinity`); the ledger's date is for a line that states what was `logged`,
 * and for an unknown under a reading that lets the ledger speak for one.
 */
export function backAtMs(
  ledgerBackMs: number,
  unit: object,
  spellId: string,
  atMs: number,
  ask?: StackAsk,
  say: Say = STANDING,
  date: ReturnDate = "asked",
): number {
  const today = ledgerBackMs <= atMs;
  if (!stackReads("cooldown")) return ledgerBackMs;
  const r = pressReadiness(today, unit, spellId, atMs, ask);
  if (date === "logged" && r.code === SETTLED_LATER) return ledgerBackMs;
  if (say.ready(r)) return today ? ledgerBackMs : atMs;
  // (a priced return is the ledger's own, as the rows of `atMs` had it: for
  // what was logged the whole round's stands, a reset right after included)
  if (date === "logged" && (!today || r.code === STATED_PRICE))
    return ledgerBackMs;
  if (r.said === "down" && r.readyMs !== undefined && r.readyMs > atMs)
    return r.readyMs;
  if (!today && r.said === "unknown" && say.down(r)) return ledgerBackMs;
  if (today && r.said === "down")
    bump(stackCounts.undated, `${spellId} ${r.code}`);
  return Infinity;
}

/** When a button pressed at `pressMs` came back, for a line that prints it
 * ("back 1:20"): the ledger's date where the press left it down, `pressMs`
 * where it left it in hand, and nothing where neither is shown. Asked past the
 * press: at its own millisecond the button is as it was before it. */
export function returnToSay(
  ledgerBackMs: number,
  unit: object,
  spellId: string,
  pressMs: number,
): number | null {
  const back = toldOf((say) =>
    backAtMs(ledgerBackMs, unit, spellId, pressMs + 1, undefined, say, "logged"),
  );
  if (back === undefined || back === Infinity) return null;
  if (back !== pressMs + 1) return back;
  // In hand 1 ms after a press the ledger has it down from: the stack has not
  // seen that press (an interrupt that landed without a cast row, a press out
  // of the log's sight), and "back" at the press's own second is no return.
  return ledgerBackMs > pressMs + 1 ? null : pressMs;
}

/** Was the unit alive to press at `atMs`: the reader's own answer beside the
 * stack's (a sample at zero health proves neither). */
export function aliveReading(
  today: boolean,
  unit: object,
  atMs: number,
): Readiness {
  return unitReading("control", today, unit, `life|${atMs}`, (p, round, id) =>
    p.life(round, id, atMs),
  );
}

/** Could the unit put the spell out at itself under the controls and locks on
 * it just after the rows at `atMs`. One the stack does not follow (a pet) is
 * the reader's own answer. */
export function controlReading(
  today: boolean,
  unit: object,
  spellId: string,
  atMs: number,
): Readiness {
  return unitReading("control", today, unit, `${spellId}|${atMs}`, (p, round, id) =>
    p.control(round, id, spellId, true, atMs),
  );
}

/** Was the unit off the global cooldown for `spellId` at `atS` (seconds from
 * the round's start, as every reader of it counts). */
export function gcdReading(
  today: boolean,
  unit: object | undefined,
  spellId: string,
  atS: number,
  /** the refused press asked about */
  row?: { lineIndex?: number },
): Readiness {
  const cut = row && cutAtRow(row);
  return unitReading(
    "gcd",
    today,
    unit,
    `${spellId}|${atS}|${placeText(cut)}`,
    (p, round, id) =>
      p.gcd(round, id, spellId, round.combat.startTime + atS * 1000, cut),
  );
}

/** Could the unit's press of `spellId` reach this ally at `atMs`. */
export function reachReading(
  today: boolean,
  unit: object,
  spellId: string,
  targetId: string,
  atMs: number,
): Readiness {
  return unitReading(
    "reach",
    today,
    unit,
    `${spellId}|${targetId}|${atMs}`,
    (p, round, id) => p.reach(round, id, spellId, targetId, atMs),
  );
}

function unitReading(
  condition: "control" | "gcd" | "reach",
  today: boolean,
  unit: object | undefined,
  question: string,
  read: (
    p: StackProvider,
    round: StackRound,
    unitId: string,
  ) => StackAnswer | undefined,
): Readiness {
  if (!unit || !stackReads(condition)) return ledgerSays(today);
  const round = askedRound(unit, condition);
  const { id } = unit as ICombatUnit;
  if (!id) return ledgerSays(today);
  const said = round ? read(stackProvider(), round, id) : NO_ROUND;
  return reading(condition, today, said, id, question);
}

/** The round's binding. A round a reader brings itself, never entered with its
 * evidence, is read without any — and leaves its units' own binding alone. */
export function stackRoundOf(combat: AtomicArenaCombat): StackRound {
  const held = roundOf.get(combat);
  if (held) return held;
  const round = bindingFor(combat, undefined);
  roundOf.set(combat, round);
  for (const unit of unitsOf(combat))
    if (!roundOf.has(unit)) roundOf.set(unit, round);
  return round;
}

/** Whose button a ledger entry is — what the stack needs and the entry never
 * held. A symbol key: a reader's own copy (`{ ...cd, owner }`) keeps it. */
const HOLDER = Symbol("actionStackHolder");
interface Holder {
  unitId: string;
  combat: AtomicArenaCombat;
  spellId: string;
}

// one held copy per kept entry: the entry itself is the ledger's, unmarked
const heldCopies = new WeakMap<object, object>();

/** The entry with its holder, while the stack is on; the entry itself when it
 * is off. */
export function heldEntry<E extends { spellId: string }>(
  entry: E,
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): E {
  if (!stackOn()) return entry;
  let held = heldCopies.get(entry) as E | undefined;
  if (!held) {
    const holder: Holder = { unitId: unit.id, combat, spellId: entry.spellId };
    held = { ...entry, [HOLDER]: holder };
    heldCopies.set(entry, held);
  }
  return held;
}

export function holderOf(entry: object): Holder | undefined {
  return (entry as { [HOLDER]?: Holder })[HOLDER];
}

/** An entry asked with the stack on and made without its holder
 * (`heldEntry`): nothing can be asked of it, which is an error and an unknown,
 * never the ledger's word in silence. */
export function unheld(entry: object, today: boolean): Readiness {
  stackError(`bind: no holder|${(entry as { spellId?: string }).spellId}`);
  return { said: "unknown", code: "no-holder", today };
}

/** These entries are about to be read at the same instants
 * (`StackProvider.together`). */
export function readTogether(entries: ReadonlyArray<object | undefined>): void {
  if (!stackReads("cooldown")) return;
  const byRound = new Map<StackRound, Array<readonly [string, string]>>();
  for (const entry of entries) {
    const holder = entry && holderOf(entry);
    const round = holder && roundOf.get(holder.combat);
    if (!round) continue;
    const list = byRound.get(round) ?? [];
    byRound.set(round, list);
    list.push([holder.unitId, holder.spellId]);
  }
  for (const [round, buttons] of byRound)
    stackProvider().together?.(round, buttons);
}

/** One application of a control: when it opened and whose it is. */
export interface HeldApplication {
  ms: number;
  source: string;
}
/** An answer about the controls and locks on a unit. */
export interface StackHeld extends StackAnswer {
  /** what holds (or may hold) the spell: the aura, or a lock's kick */
  by?: {
    spellId: string;
    lockout: boolean;
    lockedSchoolMask?: number;
    application?: HeldApplication;
  };
}
/** …and the instant it was asked at: it stands until the next one's. */
export interface StackHold extends StackHeld {
  fromMs: number;
}

/** How far past its millisecond a place is read that has rows of it: the log
 * knows none in between, so a reader's `< ms` and `<= ms` take the same. */
export const ROWS_READ_MS = 0.5;
/** The first place whose reading has reached an instant. */
export const stackPlaceFrom = (ms: number): number =>
  Math.ceil(ms - ROWS_READ_MS);

/** The controls and locks on a unit over its life in the round: the point
 * answer at each place one does change, and at the last. Undefined — the ledger answers — for a
 * unit the stack does not know; where the places themselves could not be read,
 * the whole of it is unknown, as every point of it is. */
export function stackHolds(
  round: StackRound,
  unitId: string,
  spellId: string,
  onSelf: boolean,
): StackHold[] | undefined {
  const p = stackProvider();
  const places = p.controlPlaces(round, unitId);
  if (!places) {
    const { startTime, endTime } = round.combat;
    return [startTime, endTime].map((fromMs) => ({ fromMs, ...STACK_ERROR }));
  }
  const holds: StackHold[] = [];
  for (const fromMs of places) {
    const held = p.control(round, unitId, spellId, onSelf, fromMs);
    if (!held) return undefined;
    // an instant asked at that changes nothing is no edge: how many there are
    // depends on controls that have nothing to do with the answer
    const last = holds.at(-1);
    if (last && fromMs !== places.at(-1) && sameHeld(last, held)) continue;
    holds.push({ fromMs, ...held });
  }
  return holds.length ? holds : undefined;
}

/** Every instant a log can have: without the round nobody knows its ends. */
const ALL_TIME = [0, Number.MAX_SAFE_INTEGER] as const;
/** `stackHolds` for a reader that has the unit alone. No round entered for it
 * is an error, counted, and unknown whenever it is asked about. */
export function stackHoldsOn(
  unit: ICombatUnit,
  spellId: string,
  onSelf: boolean,
): StackHold[] | undefined {
  const round = askedRound(unit, "control");
  if (round) return stackHolds(round, unit.id, spellId, onSelf);
  return ALL_TIME.map((fromMs) => ({ fromMs, ...NO_ROUND }));
}

const sameHeld = (a: StackHeld, b: StackHeld): boolean =>
  a.state === b.state &&
  a.code === b.code &&
  a.readyMs === b.readyMs &&
  a.by?.spellId === b.by?.spellId &&
  a.by?.lockout === b.by?.lockout &&
  a.by?.lockedSchoolMask === b.by?.lockedSchoolMask &&
  a.by?.application?.ms === b.by?.application?.ms &&
  a.by?.application?.source === b.by?.application?.source;

type AskedPlace = readonly [ms: number, cut: StackCut];

/** The button at each of the places, and at each instant an answer says it
 * comes back at (`inside` the stretch): the first place it is in hand, else
 * one the stack cannot tell, else the first that says down. */
function firstInHand(
  round: StackRound,
  unitId: string,
  spellId: string,
  target: string | undefined,
  asked: readonly AskedPlace[],
  inside: (ms: number) => boolean,
): StackAnswer | undefined {
  const p = stackProvider();
  const places = [...asked];
  const known = new Set(places.map(([ms, cut]) => `${ms}|${placeText(cut)}`));
  let worst: StackAnswer | undefined;
  // the list grows by the return dates the answers name
  for (const [ms, cut] of places) {
    const said = p.cooldown(round, unitId, spellId, ms, target, cut);
    if (!said || said.state === "ready") return said;
    if (!worst || (said.state === "unknown" && worst.state !== "unknown"))
      worst = said;
    const back = Math.ceil(said.readyMs ?? 0);
    if (!inside(back) || known.has(`${back}|after`)) continue;
    known.add(`${back}|after`);
    places.push([back, "after"]);
  }
  return worst;
}

/**
 * "Out of hand all the way from … to …", asked place by place: both ends,
 * every whole second, both sides of every row that can turn the answer
 * (`cooldownPlaces`), and the instant a button that is down says it comes
 * back. One place where it is in hand settles it; else one the stack cannot
 * tell leaves the stretch unknown. Rows of one millisecond are read in the
 * log's order; what stood between two of them stood for no time.
 */
export function stackThroughout(
  round: StackRound,
  unitId: string,
  spellId: string,
  fromMs: number,
  toMs: number,
): StackAnswer | undefined {
  const rows = stackProvider().cooldownPlaces(round, unitId, fromMs, toMs);
  if (!rows) return STACK_ERROR;
  const { startTime } = round.combat;
  const places: AskedPlace[] = [
    [fromMs, "after"],
    // a press on the last instant had it in hand up to there
    [toMs, "before"],
    [toMs, "after"],
    ...rows.flatMap((ms): AskedPlace[] => [
      [ms, "before"],
      [ms, "after"],
    ]),
  ];
  for (
    let ms = startTime + (Math.floor((fromMs - startTime) / 1000) + 1) * 1000;
    ms < toMs;
    ms += 1000
  )
    places.push([ms, "after"]);
  return firstInHand(
    round,
    unitId,
    spellId,
    unitId,
    places,
    (ms) => ms > fromMs && ms < toMs,
  );
}

/** One state of a button, from its instant on to the next one's. */
export interface StackStretch extends StackAnswer {
  fromMs: number;
}
/** Every whole second, both sides of the unit's own presses of the button and
 * of what turns it without one (`everPlaces`), and the return dates the
 * answers name; where two of them differ, both sides of every row between
 * (`cooldownPlaces`). */
export function stackStretches(
  round: StackRound,
  unitId: string,
  spellId: string,
  toMs: number,
): StackStretch[] | undefined {
  const p = stackProvider();
  const { startTime, units } = round.combat;
  const turns = p.everPlaces(round, unitId);
  if (!turns) return [{ fromMs: startTime, ...STACK_ERROR }];
  const sides = (ms: number): AskedPlace[] => [
    [ms, "before"],
    [ms, "after"],
  ];
  const presses = (units[unitId]?.spellCastEvents ?? [])
    .filter((c) => c.spellId === spellId)
    .map((c) => c.timestamp);
  const both = new Set(
    [...turns, ...presses].filter((ms) => ms > startTime && ms < toMs),
  );
  const places: AskedPlace[] = [[startTime, "after"]];
  for (let ms = startTime + 1000; ms < toMs; ms += 1000)
    if (!both.has(ms)) places.push([ms, "after"]);
  for (const ms of both) places.push(...sides(ms));
  places.sort((a, b) => a[0] - b[0]);

  const out: StackStretch[] = [];
  let untold = false;
  const ask = ([ms, cut]: AskedPlace) => {
    const said = p.cooldown(round, unitId, spellId, ms, undefined, cut);
    if (!said) untold = true;
    return said ?? STACK_ERROR;
  };
  const put = (fromMs: number, said: StackAnswer) => {
    if (out.at(-1)?.state !== said.state) out.push({ ...said, fromMs });
  };
  let since = startTime;
  let back = Infinity;
  const take = (at: AskedPlace) => {
    const said = ask(at);
    put(at[0], said);
    back = said.state === "down" ? Math.ceil(said.readyMs ?? Infinity) : Infinity;
  };
  for (const at of places) {
    if (back > since && back < at[0]) take([back, "after"]);
    if (out.length && ask(at).state !== out.at(-1)!.state)
      for (const ms of p.cooldownPlaces(round, unitId, since, at[0]) ?? [])
        for (const side of sides(ms)) take(side);
    take(at);
    if (untold) return undefined;
    since = at[0];
  }
  return out;
}

/** How closely "was it ever in hand" is asked beside the places that can make
 * it so: one not asked can only miss a proof, never make one. */
const EVER_STEP_MS = 10_000;

/** Was the button in hand at some place of the round — its two ends (from the
 * unit's own roster row on), just before each of the unit's own presses, both
 * sides of every row that turns it without a press (`everPlaces`), every return
 * date, and every few seconds between: the first proof, else unknown when any
 * place was. */
export function stackEver(
  round: StackRound,
  unitId: string,
  spellId: string,
  endMs: number,
): StackAnswer | undefined {
  const { startTime, units } = round.combat;
  const turns = stackProvider().everPlaces(round, unitId);
  if (!turns) return STACK_ERROR;
  const [since = startTime, ...later] = turns;
  const last = Math.max(since, endMs);
  const places: AskedPlace[] = [
    [since, "after"],
    // back and spent on the last instant: it was in hand just before
    ...(last > since ? [[last, "before"] as const] : []),
    [last, "after"],
  ];
  for (let ms = startTime + 1000; ms < endMs; ms += EVER_STEP_MS)
    places.push([ms, "before"]);
  for (const ms of later)
    if (ms < endMs) places.push([ms, "before"], [ms, "after"]);
  for (const { spellId: id, timestamp } of units[unitId]?.spellCastEvents ?? [])
    if (id === spellId && timestamp > startTime && timestamp < endMs)
      places.push([timestamp, "before"]);
  return firstInHand(
    round,
    unitId,
    spellId,
    undefined,
    places,
    (ms) => ms > startTime && ms < endMs,
  );
}

/** Every answer is one about a place in the log (`ms`, `cut`): nothing here
 * speaks of a stretch. */
export interface StackProvider {
  /** was the unit alive */
  life(
    round: StackRound,
    unitId: string,
    ms: number,
    cut?: StackCut,
  ): StackAnswer | undefined;
  /** was the unit's global cooldown free for the spell */
  gcd(
    round: StackRound,
    unitId: string,
    spellId: string,
    ms: number,
    cut?: StackCut,
  ): StackAnswer | undefined;
  /** range, line of sight and the ally's own state for a press at it */
  reach(
    round: StackRound,
    unitId: string,
    spellId: string,
    targetId: string,
    ms: number,
    cut?: StackCut,
  ): StackAnswer | undefined;
  /** can the unit press the spell under the controls and locks on it */
  control(
    round: StackRound,
    unitId: string,
    spellId: string,
    onSelf: boolean,
    ms: number,
    cut?: StackCut,
  ): StackHeld | undefined;
  /** the controls put on the unit in the round, each with the row that ended
   * it — for the wording of an end, never for an answer; undefined on an
   * error (counted) */
  controlEnds(unit: ICombatUnit): readonly ControlApplication[] | undefined;
  /** the instants that answer can change at; undefined when they could not be
   * read (an error, counted) */
  controlPlaces(
    round: StackRound,
    unitId: string,
  ): readonly number[] | undefined;
  /** …and the ones a row can change a button's at, within a stretch */
  cooldownPlaces(
    round: StackRound,
    unitId: string,
    fromMs: number,
    toMs: number,
  ): readonly number[] | undefined;
  /** …and the ones that turn it without a press or a return date (a lockout on
   * anybody, a player listed); the first is where the unit's time begins */
  everPlaces(round: StackRound, unitId: string): readonly number[] | undefined;
  /** the buttons about to be asked about at the same places: for the work it
   * saves, no answer turns on it */
  together?(
    round: StackRound,
    buttons: ReadonlyArray<readonly [unitId: string, spellId: string]>,
  ): void;
  cooldown(
    round: StackRound,
    unitId: string,
    spellId: string,
    ms: number,
    /** none: the button's own state (`StackAsk.button`) */
    target: string | undefined,
    cut?: StackCut,
  ): StackAnswer | undefined;
}
let provider: StackProvider | undefined;
/** Moves with every provider registered in another's place. */
let providers = 0;
export function registerStackProvider(p: StackProvider): void {
  if (p !== provider) providers++;
  provider = p;
}
export function stackProvider(): StackProvider {
  if (!provider)
    throw new Error("action stack switched on without its provider");
  return provider;
}
