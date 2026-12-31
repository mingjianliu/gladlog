/**
 * stackReadiness.ts — the switch between the cooldown ledger's "was it ready"
 * and the 0.4.0 action stack's (rehearsal of the replacement, ruling
 * 2026-12-30 ① A).
 *
 * The ledger answers yes or no; the stack answers ready, down or unknown. A
 * ledger predicate (`cdAvailableAt`, the window lists, …) computes its own
 * answer as before and hands it to `settle` with the stack's: with every
 * switch off that is the ledger's answer, unchanged.
 *
 * This file holds only the switches, the reading's purpose and the hook the
 * stack registers itself through (`actionWindows/stackProvider.ts`): the
 * stack is built on `cooldowns.ts`, so `cooldowns.ts` cannot import it.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { registerMemoInput } from "./combatMemo";
import type { RawStreams } from "./rawStreams";

export type StackState = "ready" | "down" | "unknown";

export interface StackAnswer {
  state: StackState;
  /** the stack's reason code; an adapter's own codes start with `foe-` */
  code: string;
  /** when a button that is down comes back by the model, if it says */
  readyMs?: number;
}

/** What an accusation does when the stack cannot say the button was ready:
 *  - `accuse`: stands on the ledger's answer, as today;
 *  - `demote`: stands, marked as a review suggestion (`readiness` on the event);
 *  - `drop`: the button does not count as ready, so it is not named. */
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

export function stackOn(): boolean {
  return inside === 0 && anySwitch();
}

/** Why a reading is asked. A `fact` line keeps the ledger's answer when the
 * stack has none (counted); an `accusation` follows the policy. */
export type StackPurpose = "fact" | "accusation";
let purpose: StackPurpose = "fact";
let policy: UnknownPolicy | undefined;

/** Run `read` as an accusation, under the switches' policy or a given one. */
export function asAccusation<T>(read: () => T, under?: UnknownPolicy): T {
  const before = [purpose, policy] as const;
  purpose = "accusation";
  policy = under;
  try {
    return read();
  } finally {
    [purpose, policy] = before;
  }
}

/** Run `read` for what speaks FOR the player inside an accusation — an answer
 * they tried, a way out they had: an unknown keeps the ledger's answer there
 * whatever the policy, or `drop` would take the excuse away and leave the
 * charge (codex review of STEP2, P1-1). */
export function asEvidence<T>(read: () => T): T {
  return purpose === "fact" ? read() : asAccusation(read, "accuse");
}

/** Is the reading under way one for a printed line? */
export const readsFacts = (): boolean => purpose === "fact";

function currentPolicy(): UnknownPolicy {
  return purpose === "fact" ? "accuse" : (policy ?? ACTION_STACK_FLAGS.unknown);
}

// A kept reading holds ready lists: one made for a fact line, or under another
// switch, is not the one an accusation reads.
registerMemoInput("ACTION_STACK_FLAGS", () =>
  stackOn()
    ? `${JSON.stringify(ACTION_STACK_FLAGS)}|${purpose}|${currentPolicy()}|${bindings}`
    : "",
);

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
  /** The question is "was it NOT ready" (an enemy's wall was down, so press
   * now): an unknown is never read as down, whatever the policy. */
  reverse?: true;
}

/** Whom a question is about, for the provider. */
export const askedTarget = (
  ask: StackAsk | undefined,
  presser: string,
): string | undefined =>
  ask?.button ? undefined : (ask?.target ?? presser);

export interface StackCounts {
  /** `<purpose>|<condition>|<ledger>→<stack>`, one per question at an instant
   * (or one yes/no asked of a whole stretch) */
  readings: Map<string, number>;
  /** The stretches settled as stretches (`settleSpan`: a button's windows, the
   * time a unit could not press), apart from the questions above — how many,
   * and their length. `<purpose>|<condition>|<ledger>→<stack>`, an unknown one
   * with its code. */
  spans: Map<string, number>;
  spanMs: Map<string, number>;
  /** `<condition>|<code>` of the unknown ones */
  unknown: Map<string, number>;
  /** what the stack threw: read as unknown (`stack-error`), never swallowed
   * with the candidate that asked (the menu's own `catch`es would) */
  errors: Map<string, number>;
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
};
const bump = (m: Map<string, number>, k: string, by = 1) =>
  m.set(k, (m.get(k) ?? 0) + by);

/** What the stack read, or undefined — the ledger answers — when it threw. */
export function guardedRead<T>(read: () => T): T | undefined {
  inside++;
  try {
    return read();
  } catch (e) {
    bump(stackCounts.errors, String((e as Error)?.message ?? e).slice(0, 120));
    return undefined;
  } finally {
    inside--;
  }
}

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
  return threw ? { state: "unknown", code: "stack-error" } : answer;
}

const layerKey = (who: string | undefined) =>
  who === undefined || !stackCounts.layerOf
    ? ""
    : `|${stackCounts.layerOf(who)}`;

/** `settle` for a stretch of `ms` over which both sides give one answer. */
export function settleSpan(
  condition: StackCondition,
  ledger: boolean,
  stack: StackAnswer,
  ms: number,
  who?: string,
): boolean {
  const said =
    stack.state === "unknown" ? `unknown:${stack.code}` : stack.state;
  const key = `${purpose}|${condition}${layerKey(who)}|${ledger ? "ready" : "down"}→${said}`;
  bump(stackCounts.spans, key);
  bump(stackCounts.spanMs, key, ms);
  if (stack.state !== "unknown") return stack.state === "ready";
  return unknownKeepsLedger() ? ledger : false;
}

/** The one place an unknown becomes a yes or a no. */
export function settle(
  condition: StackCondition,
  ledger: boolean,
  stack: StackAnswer | undefined,
  ask?: StackAsk,
  /** the unit whose button it is, for the counts alone */
  who?: string,
): boolean {
  if (!stack) return ledger;
  const layer = layerKey(who);
  bump(
    stackCounts.readings,
    `${purpose}|${condition}${layer}|${ledger ? "ready" : "down"}→${stack.state}`,
  );
  if (stack.state === "ready") return true;
  if (stack.state === "down") return false;
  bump(stackCounts.unknown, `${condition}${layer}|${stack.code}`);
  if (ask?.reverse && purpose === "accusation") return true;
  return unknownKeepsLedger() ? ledger : false;
}

/** The raw evidence a round was entered with. One object per (round, evidence)
 * pair: everything the stack keeps hangs off it, so another evidence reads
 * nothing kept for this one. */
export interface StackRound {
  combat: AtomicArenaCombat;
  streams: RawStreams | undefined;
  /** the evidence's shape when it was bound */
  shape?: string;
}
// Held beside the round and its units, never on them: a frozen object binds
// like any other, and nothing is left half bound.
const roundOf = new WeakMap<object, StackRound>();
const roundsOf = new WeakMap<object, WeakMap<object, StackRound>>();
const NO_STREAMS = {};
/** An evidence object changed in place is other evidence. One that cannot be
 * read is bound all the same: unbound, its readers would fall back on the
 * ledger, where the stack's own answer is `stack-error`. */
const shapeOf = (streams: RawStreams | undefined): string => {
  if (!streams) return "";
  try {
    return [
      streams.available,
      streams.castFailed?.length,
      streams.manaSamples?.length,
      streams.roundLines?.stamps.length,
      streams.roundLines?.rows.length,
    ].join();
  } catch {
    return "unreadable";
  }
};
/** Moves with every change of binding: what `combatMemo` kept of a round was
 * read under the evidence before it. */
let bindings = 0;

function bindingFor(
  combat: AtomicArenaCombat,
  streams: RawStreams | undefined,
): StackRound {
  const held = roundsOf.get(combat) ?? new WeakMap<object, StackRound>();
  roundsOf.set(combat, held);
  const key = streams ?? NO_STREAMS;
  const shape = shapeOf(streams);
  const known = held.get(key);
  if (known?.shape === shape) return known;
  const round = { combat, streams, shape };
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
  if (!anySwitch()) return;
  counted(() => {
    const round = bindingFor(combat as AtomicArenaCombat, streams);
    // …and for the readers that are handed a unit and no round
    const bound = [combat, ...unitsOf(round.combat)];
    if (bound.every((o) => roundOf.get(o) === round)) return;
    for (const o of bound) roundOf.set(o, round);
    bindings++;
  });
}

/** What prepares a reading may not throw out of it either: counted, and the
 * ledger answers. */
function counted(work: () => void): void {
  try {
    work();
  } catch (e) {
    bump(
      stackCounts.errors,
      `bind: ${String((e as Error)?.message ?? e).slice(0, 120)}`,
    );
  }
}

export function stackRoundOfUnit(unit: object): StackRound | undefined {
  return roundOf.get(unit);
}

/** The unit's round for a reader about to ask the stack: none is an entry
 * point that never prepared it, counted — the ledger answers there. */
function askedRound(
  unit: object,
  condition: StackCondition,
): StackRound | undefined {
  const round = roundOf.get(unit);
  if (!round) bump(stackCounts.errors, `bind: no round|${condition}`);
  return round;
}

/**
 * For the readers that keep no ledger entry (a kick, a purge, a cleanse read
 * off its own cast rows): their yes or no, settled with the stack's answer for
 * `spellId` in this unit's hand just before the rows at `atMs` (`StackCut`).
 */
export function settlePress(
  ledger: boolean,
  unit: object,
  spellId: string,
  atMs: number,
  ask?: StackAsk,
): boolean {
  const back = settleBackMs(
    ledger ? -Infinity : Infinity,
    unit,
    spellId,
    atMs,
    ask,
  );
  return back <= atMs;
}

/**
 * The same for a reader that dates the return: `ledgerBackMs` at or before
 * `atMs` is "in hand". Where both say down the ledger's date stands (it knows
 * the give-backs that came later); where only the stack does, its own date, or
 * `Infinity` when it has none.
 */
export function settleBackMs(
  ledgerBackMs: number,
  unit: object,
  spellId: string,
  atMs: number,
  ask?: StackAsk,
): number {
  if (!stackReads("cooldown")) return ledgerBackMs;
  const round = askedRound(unit, "cooldown");
  const id = (unit as ICombatUnit).id;
  if (!round || !id) return ledgerBackMs;
  const answer = stackProvider().cooldown(
    round,
    id,
    spellId,
    atMs,
    askedTarget(ask, id),
    ask?.row && cutAtRow(ask.row),
  );
  const ledger = ledgerBackMs <= atMs;
  if (settle("cooldown", ledger, answer, ask, id))
    return ledger ? ledgerBackMs : atMs;
  if (!ledger) return ledgerBackMs;
  if (answer?.state === "down" && !(answer.readyMs! > atMs))
    bump(stackCounts.errors, `no return date: ${spellId} ${answer.code}`);
  return answer?.readyMs !== undefined && answer.readyMs > atMs
    ? answer.readyMs
    : Infinity;
}

/** Was the unit alive to press at `atMs`: the reader's own answer settled with
 * the stack's (a sample at zero health proves neither). */
export function settleAlive(
  ledger: boolean,
  unit: object,
  atMs: number,
): boolean {
  return settleUnit("control", ledger, unit, (p, round, id) =>
    p.life(round, id, atMs),
  );
}

/** Was the unit off the global cooldown for `spellId` at `atS` (seconds from
 * the round's start, as every reader of it counts). An unknown keeps the ledger's answer or, under `drop`, goes to `unknownIs`. */
export function settleGcdFree(
  ledger: boolean,
  unit: object | undefined,
  spellId: string,
  atS: number,
  unknownIs: "locked" | "free" = "locked",
  /** the refused press asked about */
  row?: { lineIndex?: number },
): boolean {
  return settleUnit(
    "gcd",
    ledger,
    unit,
    (p, round, id) =>
      p.gcd(
        round,
        id,
        spellId,
        round.combat.startTime + atS * 1000,
        row && cutAtRow(row),
      ),
    unknownIs === "free" && !unknownKeepsLedger()
      ? { reverse: true }
      : undefined,
  );
}

/** Could the unit's press of `spellId` reach this ally at `atMs`. */
export function settleReach(
  ledger: boolean,
  unit: object,
  spellId: string,
  targetId: string,
  atMs: number,
): boolean {
  return settleUnit("reach", ledger, unit, (p, round, id) =>
    p.reach(round, id, spellId, targetId, atMs),
  );
}

function settleUnit(
  condition: "control" | "gcd" | "reach",
  ledger: boolean,
  unit: object | undefined,
  read: (
    p: StackProvider,
    round: StackRound,
    unitId: string,
  ) => StackAnswer | undefined,
  ask?: StackAsk,
): boolean {
  if (!unit || !stackReads(condition)) return ledger;
  const round = askedRound(unit, condition);
  const { id } = unit as ICombatUnit;
  if (!round || !id) return ledger;
  return settle(condition, ledger, read(stackProvider(), round, id), ask, id);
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
  bindings++;
  return round;
}

/** Whose button a ledger entry is — what the stack needs and the entry never
 * held. A symbol key again: a view (`{ ...cd, casts }`) keeps it. */
const HOLDER = Symbol("actionStackHolder");
interface Holder {
  unitId: string;
  combat: AtomicArenaCombat;
  spellId: string;
  /** every press of the entry, so a view that leaves some out is told apart */
  presses: readonly number[];
}

export function holdEntry<E extends { spellId: string }>(
  entry: E,
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  presses: readonly number[],
): E {
  if (stackOn())
    counted(() => {
      (entry as E & { [HOLDER]?: Holder })[HOLDER] = {
        unitId: unit.id,
        combat,
        spellId: entry.spellId,
        presses,
      };
    });
  return entry;
}

export function holderOf(entry: object): Holder | undefined {
  return (entry as { [HOLDER]?: Holder })[HOLDER];
}

/** A view that prices the button differently on purpose (the corpus floor):
 * the stack has no such reading, so the ledger answers it. */
export function withoutHolder<E extends object>(entry: E): E {
  const copy = { ...entry };
  delete (copy as { [HOLDER]?: Holder })[HOLDER];
  return copy;
}

/** Does an unknown keep the ledger's answer for the reading under way? */
export function unknownKeepsLedger(): boolean {
  return currentPolicy() !== "drop";
}

/** An answer about the controls and locks on a unit. */
export interface StackHeld extends StackAnswer {
  /** what holds (or may hold) the spell: the aura, or a lock's kick */
  by?: { spellId: string; lockout: boolean; lockedSchoolMask?: number };
}
/** …and the instant it was asked at: it stands until the next one's. */
export interface StackHold extends StackHeld {
  fromMs: number;
}

/** The controls and locks on a unit over its life in the round: the point
 * answer at each place one can change. Undefined — the ledger answers — for a
 * unit the stack does not know. */
export function stackHolds(
  round: StackRound,
  unitId: string,
  spellId: string,
  onSelf: boolean,
): StackHold[] | undefined {
  const p = stackProvider();
  const holds: StackHold[] = [];
  for (const fromMs of p.controlPlaces(round, unitId)) {
    const held = p.control(round, unitId, spellId, onSelf, fromMs);
    if (!held) return undefined;
    holds.push({ fromMs, ...held });
  }
  return holds.length ? holds : undefined;
}

/**
 * "Out of hand all the way from … to …", asked place by place: both ends,
 * every whole second, both sides of each of `rows`, and the instant a button
 * that is down says it comes back. One place where it is in hand settles it;
 * else one the stack cannot tell leaves the stretch unknown.
 */
export function stackThroughout(
  round: StackRound,
  unitId: string,
  spellId: string,
  fromMs: number,
  toMs: number,
  rows: readonly number[],
): StackAnswer | undefined {
  const p = stackProvider();
  const { startTime } = round.combat;
  const inside = (ms: number) => ms > fromMs && ms < toMs;
  const places: Array<[number, StackCut]> = [
    [fromMs, "after"],
    [toMs, "after"],
    ...rows
      .filter(inside)
      .flatMap((ms): Array<[number, StackCut]> => [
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
  let worst: StackAnswer | undefined;
  // the list grows by the return dates the answers name
  for (const [ms, cut] of places) {
    const said = p.cooldown(round, unitId, spellId, ms, unitId, cut);
    if (!said || said.state === "ready") return said;
    if (!worst || said.state === "unknown") worst = said;
    const back = Math.ceil(said.readyMs ?? 0);
    if (inside(back) && !places.some(([at]) => at === back))
      places.push([back, "after"]);
  }
  return worst;
}

/** How closely "was it ever in hand" is asked: a place not asked can only
 * miss a proof, never make one. */
const EVER_STEP_MS = 10_000;

/** Was the button in hand at some place of the round: the first proof, else
 * unknown when any place was. */
export function stackEver(
  round: StackRound,
  unitId: string,
  spellId: string,
  endMs: number,
): StackAnswer | undefined {
  const p = stackProvider();
  let best: StackAnswer | undefined;
  for (let ms = round.combat.startTime + 1000; ms < endMs; ms += EVER_STEP_MS) {
    const said = p.cooldown(round, unitId, spellId, ms, undefined);
    if (!said || said.state === "ready") return said;
    if (!best || said.state === "unknown") best = said;
  }
  return best;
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
  /** the instants that answer can change at */
  controlPlaces(round: StackRound, unitId: string): readonly number[];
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
export function registerStackProvider(p: StackProvider): void {
  provider = p;
}
export function stackProvider(): StackProvider {
  if (!provider)
    throw new Error("action stack switched on without its provider");
  return provider;
}
