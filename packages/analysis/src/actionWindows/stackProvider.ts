/**
 * stackProvider.ts — the action stack answering the ledger's questions: "could
 * this unit press this button at this instant, at this target".
 *
 * The round is read whole, once (`wholeOf`): the ledger, the indexes and the
 * proofs are built on it one time, and each is asked at an instant. "The
 * instant" is half a millisecond to one side of a log row's (`StackCut`): a
 * press is not yet in the answer before its own row, and is in the one after.
 *
 * A stretch has no answer of its own: it is asked place by place.
 */
import type {
  AtomicArenaCombat,
  ICombatUnit,
  ISpellEvent,
} from "@gladlog/parser-compat";
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";

import { analysisDataEpoch } from "../data/ensure";
import { keepsRange } from "../data/keepRangeCooldowns";
import {
  ccFullDurationSeconds,
  getEnglishSpellName,
  spellEffectData,
} from "../data/spellEffectData";
import { ENEMY_ONLY_SAVE_IDS } from "../data/spellIdLists";
import { schoolLockedBy, spellSchoolMask } from "../data/spellSchools";
import { isControlledPetGuid } from "../utils/cannotCastIntervals";
import { DEATH_GRIP_ID } from "../utils/castStopEvidence";
import { controlApplications } from "../utils/controlLifecycle";
import { controlRestrictsSpell } from "../utils/controlLifecycle";
import {
  canHelpAnotherUnit,
  canonicalSpellId,
  FORBEARANCE_AURA_ID,
  forbearanceBlocks,
  HYPOTHERMIA_AURA_ID,
  unitCooldownEntry,
  unitCooldownExactAt,
  unitCooldownLedger,
  unitLedgerRowsOf,
} from "../utils/cooldowns";
import {
  INTERRUPT_SPELL_IDS,
  interruptCooldownSeconds,
  interruptPressPrice,
} from "../utils/enemyInterrupts";
import { kickLockoutSecondsFor } from "../utils/kickLockout";
import { logInstantOf } from "../utils/logEra";
import { printsPressLine, TIME_STOP_AURA_IDS } from "../utils/offListPress";
import { historyClock } from "../utils/openingHistory";
import { ownerSaveOfPetCast } from "../utils/petPressedSaves";
import { withPetPresses } from "../utils/petPresses";
import { recordProductionFailure } from "../utils/productionDiagnostics";
import { MEDALLION_SPELL_ID } from "../utils/pvpTrinketUses";
import type { RawStreams } from "../utils/rawStreams";
import { makeReplayControl } from "../utils/replayControl";
import { makeReplayCooldown, STACK_EVIDENCE } from "../utils/replayCooldown";
import { buildRescueState } from "../utils/rescueState";
import { roundEndMs } from "../utils/roundEnd";
import { roundLinesOf, withLineSource, withRoundLines } from "../utils/roundLines";
import { roundState, vitalTimeline } from "../utils/roundState";
import {
  isSchoolLockableCast,
  isSchoolLockExemptCast,
} from "../utils/spellMechanics";
import {
  ACTION_STACK_FLAGS,
  guarded,
  guardedRead,
  type HeldApplication,
  HIDDEN_PRESS_PRICE,
  registerStackProvider,
  ROWS_READ_MS,
  SETTLED_LATER,
  type StackAnswer,
  type StackCut,
  type StackHeld,
  stackPlaceFrom,
  type StackRound,
  STATED_PRICE,
} from "../utils/stackReadiness";
import { firstDeathMs } from "../utils/unitDeath";
import { breakLedger } from "./actionBreak";
import { buildActionCooldown } from "./actionCooldown";
import { buildActionGcd } from "./actionGcd";
import { actionLife } from "./actionLife";
import { buildActionReach } from "./actionReach";
import { buildActorTimeStop } from "./actionRecipient";
import { geometryChecks } from "./alternatives";
import {
  castlessDoubtAt,
  castlessEvidenceMs,
  castlessTurns,
} from "./castlessDoubt";
import { foeOpeningProof } from "./foeOpening";
import { RECHARGE_MECHANISMS, rowsBy } from "./rechargeMechanisms";

type Replay = ReturnType<typeof makeReplayCooldown>;
/** One press of a button: when it is first seen, and the id its cast row
 * carries (none: the ledger dates the press off something else, its aura for
 * one). */
interface ButtonPress {
  ms: number;
  id?: string;
}
interface UnitState {
  unit: ICombatUnit;
  cooldown: ReturnType<typeof buildActionCooldown>;
  rows: ReturnType<Replay>;
  /** the unit's own successful casts by spell id, in log order */
  casts: Map<string, ICombatUnit["spellCastEvents"]>;
  /** by asked id: the button's last press */
  buttons: Map<string, ButtonPress | undefined>;
  /** the buttons (canonical ids) a pet of the unit's pressed */
  petPressed: ReadonlySet<string>;
  /** …and the ones a pet pressed that nothing has named an owner for yet */
  strayPressed: ReadonlySet<string>;
  foeOpening: ReturnType<typeof foeOpeningProof>;
}
/** One round, and what was built on it. */
interface Whole {
  combat: AtomicArenaCombat;
  streams: RawStreams | undefined;
  clock: ReturnType<typeof historyClock>;
  kept: Map<string, unknown>;
}
/** The round at one instant. */
interface RoundRead {
  whole: Whole;
  combat: AtomicArenaCombat;
  streams: RawStreams | undefined;
  /** between two milliseconds: no row is on it */
  ms: number;
  clock: Whole["clock"];
  units: Map<string, UnitState | undefined>;
  /** `UnitState.strayPressed`, the same for every unit */
  stray?: ReadonlySet<string>;
}

/** All the adapter knows of the whole round. What is kept here was worked out
 * with the data tables that were in by then (`dataEpoch`): a page may be drawn
 * before the last of them, and is drawn again after. */
interface Frame {
  dataEpoch: number;
  startMs: number;
  endMs: number;
  whole?: Whole;
  /** the last instants asked: the readers ask several buttons at one */
  reads: Map<number, RoundRead>;
  /** the answers given, by place and question */
  answers: Map<string, StackAnswer>;
  /** what held a unit at a place. A stretch asks every place of the round
   * once for each spell, and the prefixes kept are far fewer than those. */
  controls: Map<string, ControlRead | undefined>;
  /** the instants worth asking about a unit's controls (`stackControlPlaces`) */
  edges: Map<string, readonly number[]>;
  /** the players as the roster has them, no row of theirs */
  roster: Map<string, ICombatUnit>;
  /** the buttons that are asked about at the same places, by each of them
   * (`buttonKey`): one cut answers for all */
  together: Map<string, readonly Button[]>;
}
type Button = readonly [unitId: string, spellId: string];
const buttonKey = ([unitId, spellId]: Button) => `${unitId}|${spellId}`;
const frames = new WeakMap<StackRound, Frame>();
const KEPT_READS = 16;

/** Where a question may be put. The round's end is known from its later rows,
 * so this is the one reading of the whole round here: it decides whether an
 * instant is asked about, never what the answer is. */
export function questionBounds(combat: AtomicArenaCombat): {
  startMs: number;
  endMs: number;
} {
  return {
    startMs: combat.startTime,
    endMs: Math.min(combat.endTime, roundEndMs(combat)),
  };
}

function frameOf(round: StackRound): Frame {
  const dataEpoch = analysisDataEpoch();
  let frame = frames.get(round);
  if (frame?.dataEpoch !== dataEpoch) {
    frame = {
      dataEpoch,
      ...questionBounds(round.combat),
      reads: new Map(),
      answers: new Map(),
      controls: new Map(),
      edges: new Map(),
      roster: new Map(),
      together: new Map(),
    };
    frames.set(round, frame);
  }
  return frame;
}

/** The round as the stack's readers take it: its lines at hand, the pets'
 * presses given to their owners, and still on at every instant asked about. */
function wholeOf(round: StackRound): Whole {
  const frame = frameOf(round);
  if (frame.whole) return frame.whole;
  const streams = round.streams as RawStreams | undefined;
  const logged = withRoundLines(round.combat, streams?.roundLines);
  const lines = roundLinesOf(logged);
  const units = Object.fromEntries(
    Object.entries(logged.units).filter(([, unit]) => unit),
  );
  const seen = withLineSource({ ...logged, units }, lines);
  const combat = {
    ...withPetPresses(seen),
    // (a line of the round's last second asks up to that second's end)
    endTime: round.combat.endTime + 1000,
  };
  withLineSource(combat, lines);
  return (frame.whole = {
    combat,
    streams,
    clock: historyClock(combat.startTime, lines),
    kept: new Map(),
  });
}

/** What is built on the round once, whatever the instant. */
function once<T>({ whole }: RoundRead, key: string, make: () => T): T {
  if (!whole.kept.has(key)) whole.kept.set(key, make());
  return whole.kept.get(key) as T;
}

function readAt(round: StackRound, ms: number): RoundRead {
  const { reads } = frameOf(round);
  let read = reads.get(ms);
  if (!read) {
    const whole = wholeOf(round);
    const { combat, streams, clock } = whole;
    read = { whole, combat, streams, ms, clock, units: new Map() };
    if (reads.size >= KEPT_READS) reads.delete(reads.keys().next().value!);
    reads.set(ms, read);
  }
  return read;
}

/** Seconds from the round's start and back leave this much of a millisecond
 * (four steps of a double at an epoch instant): an instant this near a whole
 * one is that one. A wider net would let the next millisecond's rows in. */
const SAME_INSTANT_MS = 0.001;

/**
 * Put a question at an instant of the round. Before the gate there is no round
 * to ask (`outside-round`); past its end the rows are all in and the instant
 * stays the asked one. Between the rows of one millisecond the answer is the
 * one from before it or after it, by the unit's own rows there: with some on
 * either side, or one whose line is not known, both are read, and where they
 * differ the log does not say (`same-ms-order`).
 */
function askAt(
  round: StackRound,
  atMs: number,
  cut: StackCut,
  what: string,
  /** `read` reads the round when it is called; `key` names the instant */
  ask: (read: () => RoundRead, key: string) => StackAnswer | undefined,
): StackAnswer | undefined {
  const { startMs, endMs, answers } = frameOf(round);
  const near = Math.round(atMs);
  const whole = Math.abs(atMs - near) <= SAME_INSTANT_MS;
  const ms = whole ? near : Math.floor(atMs);
  if (!(ms >= startMs)) return { state: "unknown", code: "outside-round" };
  const at = (askMs: number) => {
    const key = `${askMs}|${what}`;
    const kept = answers.get(key);
    if (kept) return kept;
    const answer = ask(() => readAt(round, askMs), String(askMs));
    if (answer) answers.set(key, answer);
    return answer;
  };
  const [before, after] = [() => at(ms - ROWS_READ_MS), () => at(ms + ROWS_READ_MS)];
  if (typeof cut === "string")
    return !whole || ms > endMs ? at(whole ? near : atMs) : cut === "before" ? before() : after();
  if (!whole || ms > endMs) return { state: "unknown", code: "no-such-row" };
  const unit = round.combat.units[what.split("|")[1]!];
  const there = (
    unit
      ? [
          ...unit.spellCastEvents,
          ...(unit.petSpellCastEvents ?? []),
          ...unit.auraEvents,
        ]
      : []
  ).filter(
    ({ logLine }) => logLine.timestamp === ms,
  );
  const sides = new Set(
    there.map(({ logLine: { lineIndex } }) =>
      lineIndex === undefined || cut.line === undefined
        ? undefined
        : lineIndex < cut.line,
    ),
  );
  if (!sides.has(undefined) && !sides.has(true)) return before();
  if (!sides.has(undefined) && !sides.has(false)) return after();
  const [first, last] = [before(), after()];
  return first?.state === last?.state
    ? first
    : { state: "unknown", code: "same-ms-order" };
}

/** The refused presses, or undefined when nobody read the raw lines. */
const failedOf = ({ streams }: RoundRead) =>
  streams?.available ? streams.castFailed : undefined;

const familyOf = ({ combat }: RoundRead, spellId: string) =>
  canonicalSpellId(spellId, logInstantOf(combat, combat.startTime));

/** The spells these cast rows put out, by canonical id. */
function pressedBy(
  combat: AtomicArenaCombat,
  rows: ICombatUnit["spellCastEvents"],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const { spellId, timestamp, logLine } of rows) {
    if (!spellId || logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    ids.add(canonicalSpellId(spellId, logInstantOf(combat, timestamp)));
  }
  return ids;
}

/** What the pets without a named owner pressed: the spells themselves, and the
 * owner's save a pet's carries out (`petPressedSaves.ts`). */
function strayPresses(read: RoundRead): ReadonlySet<string> {
  const { combat } = read;
  const rows = Object.values(combat.units)
    .filter((u) => isControlledPetGuid(u.id) && !u.ownerId)
    .flatMap((u) => rowsBy(u.spellCastEvents, read.ms));
  const saves = rows.map((r) => {
    const save = ownerSaveOfPetCast(r.spellId ?? "", ENEMY_ONLY_SAVE_IDS);
    return save ? { ...r, spellId: save } : r;
  });
  return pressedBy(combat, [...rows, ...saves]);
}

function unitState(read: RoundRead, id: string): UnitState | undefined {
  if (read.units.has(id)) return read.units.get(id);
  const { combat } = read;
  const unit = combat.units[id];
  let state: UnitState | undefined;
  if (unit?.info) {
    const failed = failedOf(read);
    const casts = new Map<string, ICombatUnit["spellCastEvents"]>();
    for (const row of unit.spellCastEvents) {
      if (
        row.logLine.timestamp > read.ms ||
        row.srcUnitId !== id ||
        !row.spellId ||
        row.logLine.event !== LogEvent.SPELL_CAST_SUCCESS
      )
        continue;
      const list = casts.get(row.spellId);
      if (list) list.push(row);
      else casts.set(row.spellId, [row]);
    }
    state = {
      unit,
      cooldown: once(read, `cooldown|${id}`, () =>
        buildActionCooldown(combat, unit, read.clock, failed, STACK_EVIDENCE),
      ),
      rows: once(read, `rows|${id}`, () =>
        makeReplayCooldown(
          combat,
          unit,
          undefined,
          failed,
          undefined,
          STACK_EVIDENCE,
        ),
      )(read.ms, "live"),
      casts,
      buttons: new Map(),
      petPressed: pressedBy(combat, rowsBy(unit.petSpellCastEvents, read.ms)),
      strayPressed: (read.stray ??= strayPresses(read)),
      foeOpening: once(read, `foe|${id}`, () =>
        foeOpeningProof(combat, unit, read.clock),
      ),
    };
  }
  read.units.set(id, state);
  return state;
}

/** How far a ledger press may sit from its own cast row. */
const SAME_PRESS_MS = 300;

/**
 * The last press of a button as this unit's log has it. A reader asks the
 * ledger row's id, the log may carry a variant's (Oppressing Roar asked as
 * 372048, pressed as 406971; Stampeding Roar's three forms) and the stack
 * models the presses of the id it is asked about — so after a press it is
 * asked the id that press went out under.
 */
function lastPressOf(
  { combat, ms: atMs }: RoundRead,
  state: UnitState,
  asked: string,
): ButtonPress | undefined {
  if (state.buttons.has(asked)) return state.buttons.get(asked);
  const row = state.casts.get(asked)?.at(-1);
  const own = row && { ms: row.timestamp, id: asked };
  // (one button's own row: a cut is read for a few of a player's many)
  const entry = unitCooldownEntry(state.unit, combat, asked, { singleRead: true });
  // (what the ledger takes for a press and the stack for a doubt is judged as
  // one: `castlessDoubtAt`)
  const doubts = castlessEvidenceMs(state.unit, asked);
  const last = Math.max(
    ...(entry && !entry.isProcOnly ? entry.casts : [])
      .map((c) => Math.round(combat.startTime + c.timeSeconds * 1000))
      .filter((ms) => ms < atMs && !doubts.some((at) => Math.abs(at - ms) <= 1)),
  );
  let press: ButtonPress | undefined = own;
  // the ledger's is another press than the asked id's last cast row
  if (last > (own?.ms ?? -Infinity) + SAME_PRESS_MS) {
    const name = getEnglishSpellName(asked);
    const variant = [...state.casts.values()]
      .flat()
      .find(
        (c) =>
          Math.abs(c.timestamp - last) <= SAME_PRESS_MS &&
          getEnglishSpellName(c.spellId!) === name,
      );
    press = { ms: last, id: variant?.spellId ?? undefined };
  }
  state.buttons.set(asked, press);
  return press;
}

const STATE = {
  supported: "ready",
  restricted: "down",
  unknown: "unknown",
} as const;

export function stackCooldownAt(
  round: StackRound,
  unitId: string,
  asked: string,
  atMs: number,
  target: string | undefined,
  cut: StackCut = "before",
): StackAnswer | undefined {
  return askAt(
    round,
    atMs,
    cut,
    cooldownQuestion(unitId, asked, target),
    (at, here) => {
      const read = at();
      const said = buttonAt(read, unitId, asked, target);
      if (target === undefined) answerTogether(round, read, here, [unitId, asked]);
      return said;
    },
  );
}

const cooldownQuestion = (unitId: string, asked: string, target?: string) =>
  `cooldown|${unitId}|${asked}|${target}|${ACTION_STACK_FLAGS.foeOpening}`;

/** Undefined for a player the cut has not listed. */
function buttonAt(
  read: RoundRead,
  unitId: string,
  asked: string,
  target: string | undefined,
): StackAnswer | undefined {
  const state = unitState(read, unitId);
  if (!state) return undefined;
  const own = cooldownOf(read, state, asked, target ?? unitId);
  // The button's own state. A lockout on the presser (Forbearance) stops
  // only the press at itself: a button that also goes to an ally is read
  // at one it is free for.
  if (target !== undefined || own.code !== "forbearance-active") return own;
  for (const ally of alliesOf(read, state, asked)) {
    const there = cooldownOf(read, state, asked, ally.id);
    if (there.code !== "forbearance-active") return there;
  }
  return own;
}

/** The same place answers for the buttons that will be asked about there next,
 * while its cut is at hand. Only what would be said anyway is kept: a button
 * that throws, or has no answer, is left to its own question. */
function answerTogether(
  round: StackRound,
  read: RoundRead,
  here: string,
  first: Button,
): void {
  const { together, answers } = frameOf(round);
  // (off the whole seconds a place is one button's own: its press, a row that
  // may have turned it)
  const sinceMs = read.ms - ROWS_READ_MS - round.combat.startTime;
  if (sinceMs % 1000 !== 0) return;
  for (const button of together.get(buttonKey(first)) ?? []) {
    const key = `${here}|${cooldownQuestion(...button)}`;
    if (button === first || answers.has(key)) continue;
    try {
      const said = buttonAt(read, ...button, undefined);
      if (said) answers.set(key, said);
    } catch {
      recordProductionFailure("stackProvider.together");
      continue;
    }
  }
}

/** These buttons are about to be asked about at the same places. What is
 * answered does not turn on it, only how often the round is cut. */
function askedTogether(round: StackRound, buttons: readonly Button[]): void {
  const { together } = frameOf(round);
  for (const button of buttons) together.set(buttonKey(button), buttons);
}

/** Whom else a button a lockout can stop goes to. */
const alliesOf = (read: RoundRead, { unit }: UnitState, spellId: string) =>
  forbearanceBlocks(unit, spellId) && canHelpAnotherUnit(spellId)
    ? Object.values(read.combat.units).filter(
        (u) => u.info && u.id !== unit.id && u.reaction === unit.reaction,
      )
    : [];

/** The denials that rest on a priced recharge and nothing else. */
const RECHARGE_CODES: ReadonlySet<string> = new Set([
  "fixed-recharge",
  "replay",
  "variable-prefix-floor",
]);

/**
 * Whether anybody has held the button's recharge against real logs: the
 * cooldown ledger's own buttons, the interrupts and the PvP trinket are (687
 * logs, the same player pressing it twice in a round: 1,051 healers' pairs, the
 * shortest 90.00 s; 1,351 others', 120.00 s but for one after a round's end).
 * Every other one is a DB2 number that a free press or an unmodelled give-back
 * may beat (Holy Fire under Empyreal Blaze, Cheap Shot under Shot in the Dark;
 * of 74 presses the stack called impossible on eleven logs, all were of such
 * buttons). It is no proof the button was down.
 */
function rechargeTracked(
  { combat }: RoundRead,
  { unit }: UnitState,
  ids: readonly string[],
): boolean {
  if (ids.some((id) => INTERRUPT_SPELL_IDS.includes(id))) return true;
  if (ids.includes(MEDALLION_SPELL_ID)) return true;
  const names = new Set(ids.map((id) => getEnglishSpellName(id)));
  // a variant's id is not the ledger row's, its name is
  const isIt = (cd: { spellId: string; spellName: string }) =>
    ids.includes(cd.spellId) || names.has(cd.spellName);
  return (
    unitLedgerRowsOf(unit, combat, ids[0]!).some(isIt) ||
    unitCooldownLedger(unit, combat).some(isIt)
  );
}

/**
 * Whether the return the ledger prices for a button may be stated: one a line
 * prints, unless its price is known to be off (`keepRangeCooldowns.ts`).
 * "Printed" is a row of [RES]'s own ledger, a button a [PRESS] line dates (the
 * renderer's own `printsPressLine`; 683 logs: no press of one with a fixed
 * cooldown came sooner, 0 of 4,476), or one of the buttons [RES] adds to its
 * ledger for the owner and [KICK] dates: the interrupts and Death Grip
 * (`resUtilityCds.ts`).
 *
 * "later": by a row after the asked instant only. What a player could know
 * then does not turn on it; a line that prints what was logged may.
 */
function statesReturn(
  { combat, ms }: RoundRead,
  { unit }: UnitState,
  { asked, spellId, family }: { asked: string; spellId: string; family: string },
  past: ISpellEvent | undefined,
): "yes" | "later" | "no" {
  const ids = [asked, spellId, family];
  if (ids.some((id) => keepsRange(id, unit.spec))) return "no";
  const kick = ids.find((id) => INTERRUPT_SPELL_IDS.includes(id));
  const printed =
    !!kick ||
    ids.includes(DEATH_GRIP_ID) ||
    unitCooldownLedger(unit, combat).some((cd) => ids.includes(cd.spellId)) ||
    [asked, spellId].some((id) => printsPressLine(unit, combat, id));
  if (!printed) return "no";
  if (!kick) return "yes";
  // an interrupt that may have paid for itself: only once the log settles it
  const priceS = interruptCooldownSeconds(kick, unit);
  if (!past || !priceS) return "no";
  const { settledMs } = interruptPressPrice(unit, kick, past.timestamp, priceS);
  return settledMs < ms ? "yes" : settledMs < Infinity ? "later" : "no";
}

function cooldownOf(
  read: RoundRead,
  state: UnitState,
  asked: string,
  target: string,
): StackAnswer {
  const { ms } = read;
  const pressed = lastPressOf(read, state, asked);
  const spellId = pressed?.id ?? asked;
  // the row's id is the canonical one for an alias of the same button
  const family = familyOf(read, spellId);
  const button = { asked, spellId, family };
  const row = state.rows.find((x) => x.id === spellId || x.id === family);
  const past = state.casts.get(spellId)?.at(-1);
  const said = state.cooldown(spellId, ms, row, past, target);
  const pressedIn = (ids: ReadonlySet<string>) =>
    [spellId, asked].some((id) => ids.has(familyOf(read, id)));
  // A button its pet presses (Spell Lock, Singe Magic) leaves no row of the
  // unit's own: the stack models none of its presses, so from the first one
  // on it has no answer.
  let answer: StackAnswer = pressedIn(state.petPressed)
    ? { state: "unknown", code: "pet-press" }
    : {
        state: STATE[said.state],
        code: said.code ?? "unstated",
        ...(said.state === "restricted" &&
          row?.readyMs != null && { readyMs: row.readyMs }),
      };
  if (answer.state === "down" && RECHARGE_CODES.has(answer.code)) {
    const { state: down, ...why } = answer;
    const verdict = RECHARGE_MECHANISMS[spellId]?.({
      combat: read.combat,
      unit: state.unit,
      spellId,
      asked,
      ms,
      past,
      said: { state: down, ...why },
    });
    if (verdict) answer = verdict;
    else if (
      !rechargeTracked(read, state, [asked, spellId, family]) &&
      statesReturn(read, state, button, past) !== "yes"
    )
      answer = { state: "unknown", code: "recharge-untracked" };
  }
  if (answer.code === said.code && said.priced) {
    const { readyMs, code } = said.priced;
    const states =
      code === HIDDEN_PRESS_PRICE ? "no" : statesReturn(read, state, button, past);
    // (one of several charges pressed: another is in hand)
    if (states === "yes")
      answer =
        readyMs > ms
          ? {
              state: "down",
              code: STATED_PRICE,
              ...(Number.isFinite(readyMs) && { readyMs }),
            }
          : { state: "ready", code: STATED_PRICE };
    else
      answer = {
        state: "unknown",
        code: states === "later" ? SETTLED_LATER : code,
      };
  }
  if (answer.state === "unknown" && ACTION_STACK_FLAGS.foeOpening) {
    const code = state.foeOpening(spellId, ms);
    if (code) answer = { state: "ready", code };
  }
  // …and one a pet nobody is named the owner of pressed may be spent
  if (answer.state === "ready" && pressedIn(state.strayPressed))
    return { state: "unknown", code: "pet-owner-unknown" };
  // …nor does it know a press without a row: "ready" is then a history that
  // left it out, until the ledger, which prices it, has the button back
  if (
    answer.state === "ready" &&
    pressed &&
    !pressed.id &&
    unitCooldownExactAt(
      state.unit,
      read.combat,
      asked,
      (ms - read.combat.startTime) / 1000,
    )?.remainingS !== 0
  )
    return { state: "unknown", code: "press-without-row" };
  // …and evidence that may be a press settles nothing either way. Only a press
  // logged after it says more.
  for (const id of new Set([asked, spellId, family])) {
    const doubt = castlessDoubtAt(read.combat, state.unit, id, ms);
    if (doubt && !(answer.state === "down" && past && past.timestamp >= doubt.fromMs))
      return { state: "unknown", code: doubt.code };
  }
  return answer;
}

/** The instants within a stretch at which a button's answer may turn on a
 * row: the presser's and their pets' own rows (presses, hits and heals that shorten or
 * reset it), what is put on or taken off the presser, and a player listed.
 * Which places are asked,
 * never what any of them answers; when a button comes back between rows its
 * own answers say (`readyMs`). */
export function stackCooldownPlaces(
  round: StackRound,
  unitId: string,
  fromMs: number,
  toMs: number,
): readonly number[] {
  const { units } = round.combat;
  const unit = units[unitId];
  if (!unit) return [];
  const pets = Object.values(units).filter((u) => u?.ownerId === unitId);
  const places = new Set<number>();
  for (const u of [unit, ...pets])
    for (const rows of [
      u.spellCastEvents,
      u.castStartEvents ?? [],
      u.petSpellCastEvents ?? [],
      u.auraEvents,
      u.actionOut,
      u.actionIn,
      u.damageOut,
      u.healOut,
      u.missesOut ?? [],
    ])
      for (const { logLine } of rows)
        if (logLine.timestamp > fromMs && logLine.timestamp < toMs)
          places.add(logLine.timestamp);
  return [...places].sort((a, b) => a - b);
}

const LOCKOUT_IDS = new Set([FORBEARANCE_AURA_ID, HYPOTHERMIA_AURA_ID]);
/** The instants what a button may do turns at without a press of it or a
 * return date: a lockout put on or taken off anybody, a player listed, a
 * cast-less doubt about one of the unit's own opened or closed. The first is
 * the one the unit is in the round from. */
export function stackEverPlaces(
  round: StackRound,
  unitId: string,
): readonly number[] {
  const { startTime, units } = round.combat;
  const since = startTime;
  const lockouts = Object.values(units).flatMap((u) =>
    (u?.auraEvents ?? []).flatMap((a) =>
      LOCKOUT_IDS.has(a.spellId) ? [a.timestamp] : [],
    ),
  );
  return [
    since,
    ...new Set(
      [
        ...lockouts,
        ...(units[unitId] ? castlessTurns(units[unitId]) : []).map((t) => t.ms),
      ].filter((ms) => ms > since),
    ),
  ];
}

interface HeldControl {
  id: string;
  application: HeldApplication;
}
/** What held a unit at one place: values only, nothing of the cut round. */
interface ControlRead {
  /** whom (`rosterUnit`) */
  unit: ICombatUnit;
  /** the unit had died: no question is left */
  over: boolean;
  controls: readonly HeldControl[];
  locks: readonly { id: string; schoolMask: number }[];
  /** controls that may outlast their official length, or have none */
  tails: readonly HeldControl[];
  /** kicks of a spell whose school nobody can name: what they shut is unknown */
  blindLocks: readonly { id: string }[];
  /** a Time Stop on the unit, by the spell asked about */
  frozen?: (spellId: string) => { spellId: string } | undefined;
}

/** What the replay's control reader drops for want of a table row, and so has
 * the unit free of: a control with no length of its own (it stands until a row
 * ends it) and the lock of a kicked spell without a school. */
function unreadHolds(
  units: AtomicArenaCombat["units"],
  unit: ICombatUnit,
): Array<HeldControl & { from: number; to: number; lockout: boolean }> {
  const controls = controlApplications(unit).flatMap(
    ({ opening, close, uncertainAt }) =>
      ccFullDurationSeconds(opening.spellId) ||
      spellEffectData[opening.spellId]?.durationSeconds
        ? []
        : [
            {
              id: opening.spellId,
              lockout: false,
              from: opening.ms,
              to: Math.min(close?.ms ?? Infinity, uncertainAt?.ms ?? Infinity),
              application: { ms: opening.ms, source: opening.source },
            },
          ],
  );
  const locks = (unit.actionIn ?? []).flatMap((e) => {
    const source = units[e.srcUnitId];
    if (
      e.logLine.event !== LogEvent.SPELL_INTERRUPT ||
      !source ||
      source.reaction === unit.reaction ||
      !e.spellId ||
      (e.extraSpellId && spellSchoolMask(e.extraSpellId))
    )
      return [];
    const [id, from] = [e.spellId, e.timestamp];
    const lockS = kickLockoutSecondsFor(id, unit, e.extraSpellId, from, source);
    return [
      {
        id,
        lockout: true,
        from,
        to: from + lockS * 1000,
        application: { ms: from, source: source.id },
      },
    ];
  });
  return [...controls, ...locks];
}

const foesOf = ({ units }: AtomicArenaCombat, unit: ICombatUnit) =>
  Object.values(units).filter((u) => u.info && u.reaction !== unit.reaction);

function readControls(
  round: StackRound,
  read: RoundRead,
  id: string,
): ControlRead | undefined {
  const { combat, ms } = read;
  const unit = combat.units[id];
  if (!unit?.info) return undefined;
  const whom = rosterUnit(round, unit);
  if (firstDeathMs(unit) <= ms)
    return {
      unit: whom,
      over: true,
      controls: [],
      locks: [],
      tails: [],
      blindLocks: [],
    };
  const on = once(read, `control|${id}`, () =>
    makeReplayControl(combat, unit, foesOf(combat, unit), failedOf(read)),
  )(ms, "live");
  const frozen = once(read, `frozen|${id}`, () =>
    buildActorTimeStop(unit, combat.startTime, combat.units),
  );
  const unread = once(read, `unread|${id}`, () =>
    unreadHolds(combat.units, unit),
  ).filter(
    (h) => h.from <= ms && ms < h.to,
  );
  // past its length, and the round has the row it ended at: on till that row
  const extended = once(read, `breaks|${id}`, () =>
    breakLedger(unit, combat.startTime, combat.units, true),
  ).extendedAt(ms);
  const held = ({ id: spellId, fromMs, source }: (typeof extended)[number]) => ({
    id: spellId,
    application: { ms: fromMs, source },
  });
  return {
    unit: whom,
    over: false,
    controls: [
      ...on.controls.map((x) => ({
        id: x.id,
        application: { ms: x.from, source: x.source },
      })),
      ...extended.filter((x) => x.logged).map(held),
    ],
    locks: on.locks.map((x) => ({ id: x.id, schoolMask: x.schoolMask })),
    tails: [
      ...extended.filter((x) => !x.logged).map(held),
      ...unread.filter((h) => !h.lockout),
    ],
    blindLocks: unread.filter((h) => h.lockout),
    ...(frozen.at(null, ms) && {
      frozen: (spellId: string) => frozen.at(spellId, ms),
    }),
  };
}

/** Spec, talents and side as the cut has them, no row of the unit's: kept once
 * for all the places that agree on them. */
function rosterUnit(round: StackRound, unit: ICombatUnit): ICombatUnit {
  const { roster } = frameOf(round);
  const kept = roster.get(unit.id);
  if (kept && kept.info === unit.info && kept.reaction === unit.reaction)
    return kept;
  const bare = Object.fromEntries(
    Object.entries(unit).map(([key, value]) => [
      key,
      Array.isArray(value) ? [] : value,
    ]),
  ) as unknown as ICombatUnit;
  roster.set(unit.id, bare);
  return bare;
}

/**
 * The control half of a press gate (`alternatives.ts` `controlGate` and
 * `school`) at one place. A control holds to its official length from its last
 * refresh logged by then, or to the removal logged by then; the tails
 * `breakLedger` names are unknown.
 */
export function stackControlAt(
  round: StackRound,
  unitId: string,
  spellId: string,
  onSelf: boolean,
  atMs: number,
  cut: StackCut = "after",
): StackHeld | undefined {
  return askAt(
    round,
    atMs,
    cut,
    `control|${unitId}|${spellId}|${onSelf}`,
    (read, place): StackHeld | undefined => {
      const kept = frameOf(round).controls;
      const key = `${place}|${unitId}`;
      if (!kept.has(key)) kept.set(key, readControls(round, read(), unitId));
      const on = kept.get(key);
      if (!on) return undefined;
      if (on.over) return { state: "ready", code: "over" };
      const { unit } = on;
      const mask = spellSchoolMask(spellId);
      const lockable = isSchoolLockableCast(spellId);
      const restricts = (id: string) =>
        controlRestrictsSpell(id, unit, spellId, onSelf);
      const by = ({ id, application }: HeldControl) => ({
        spellId: id,
        lockout: false,
        application,
      });
      const held = on.controls.find((x) => restricts(x.id) === true);
      if (held) return { state: "down", code: "control", by: by(held) };
      // a spell DB2 says no lockout prevents is out of the question; one it has
      // no row for is neither preventable nor exempt (`isSchoolLockExemptCast`)
      const locks = isSchoolLockExemptCast(spellId) ? [] : on.locks;
      const lock = locks.find(
        (l) => mask !== undefined && schoolLockedBy(mask, l.schoolMask),
      );
      const byLock = (l: (typeof locks)[number]) => ({
        spellId: l.id,
        lockout: true,
        lockedSchoolMask: l.schoolMask,
      });
      if (lock && lockable)
        return { state: "down", code: "school-lock", by: byLock(lock) };
      const maybe =
        on.controls.find((x) => restricts(x.id) === undefined) ??
        on.tails.find(
          (t) =>
            !on.controls.some((x) => x.id === t.id) &&
            restricts(t.id) !== false,
        );
      if (maybe)
        return {
          state: "unknown",
          code: "control-unresolved",
          by: by(maybe),
        };
      const stop = on.frozen?.(spellId);
      if (stop)
        return {
          state: "unknown",
          code: "actor-time-stop",
          by: { spellId: stop.spellId, lockout: false },
        };
      if (lock)
        return {
          state: "unknown",
          code: "lock-prevention-unknown",
          by: byLock(lock),
        };
      if (locks.length > 0 && mask === undefined)
        return {
          state: "unknown",
          code: lockable ? "school-unknown" : "lock-prevention-unknown",
          by: { spellId: locks[0]!.id, lockout: true },
        };
      const blind = isSchoolLockExemptCast(spellId) ? undefined : on.blindLocks[0];
      if (blind)
        return {
          state: "unknown",
          code: "school-unknown",
          by: { spellId: blind.id, lockout: true },
        };
      return { state: "ready", code: "no-control" };
    },
  );
}

/** The first place whose reading (`ROWS_READ_MS` on) is past an instant. */
const placePast = (ms: number) => Math.floor(ms - ROWS_READ_MS) + 1;


/** The instants worth asking about a unit's controls, over its life in the
 * round: where one starts, ends, may end or stops being told. The whole round
 * names them — which places are asked, not what any of them answers. */
export function stackControlPlaces(
  round: StackRound,
  unitId: string,
): readonly number[] {
  const { edges: byUnit } = frameOf(round);
  let places = byUnit.get(unitId);
  if (!places) {
    const { combat, streams } = round;
    const { startTime, units } = combat;
    const unit = units[unitId];
    if (!unit?.info) places = [];
    else {
      const end = Math.min(frameOf(round).endMs, firstDeathMs(unit));
      const holds = makeReplayControl(
        combat,
        unit,
        foesOf(combat, unit),
        streams?.available ? streams.castFailed : undefined,
      ).edges();
      const tails = breakLedger(unit, startTime, units, true).tailEdges;
      const unread = unreadHolds(units, unit);
      const edges = [
        startTime,
        ...unread.flatMap((h) => [h.from, stackPlaceFrom(h.to)]),
        // (a control of no length holds for its own instant alone)
        ...unread.map((h) => placePast(h.from)),
        ...[...holds.through, ...tails.through].map(placePast),
        ...[...holds.at, ...tails.at].map(stackPlaceFrom),
        // an own cast of the locked school shows the lock over
        ...unit.spellCastEvents
          .filter(
            (r) =>
              r.srcUnitId === unitId &&
              r.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
          )
          .map((r) => r.timestamp),
        ...(unit.castStartEvents ?? []).map((r) => r.timestamp),
        ...buildActorTimeStop(unit, startTime, units).releases.flatMap((ms) => [
          ms,
          ms + 1,
        ]),
        ...unit.auraEvents
          .filter((r) => TIME_STOP_AURA_IDS.has(r.spellId))
          .flatMap((r) => [r.timestamp, r.timestamp + 1]),
      ];
      places = [
        ...new Set(edges),
        // after the unit's death, or the round's end, no question is left
        end,
      ]
        .filter((ms) => ms >= startTime && ms <= end)
        .sort((a, b) => a - b);
    }
    byUnit.set(unitId, places);
  }
  return places;
}

/** `alternatives.ts` `lifeCheck` for the presser alone. The evidence bundle
 * keeps no damage row, so a zero-health sample stays unknown here: which hit
 * was the lethal one is read off the whole log. */
export function stackLifeAt(
  round: StackRound,
  unitId: string,
  atMs: number,
  cut: StackCut = "after",
): StackAnswer | undefined {
  return askAt(round, atMs, cut, `life|${unitId}`, (at) => {
    const read = at();
    const { units, startTime } = read.combat;
    const unit = units[unitId];
    if (!unit?.info) return undefined;
    const life = once(read, "life", () => actionLife(units, read.clock, startTime));
    const vital = vitalTimeline(unit, read.ms)(read.ms, "live");
    const said = life(read.ms, [[unitId, vital]]);
    return {
      state: STATE[said.state],
      code:
        said.code ?? (said.state === "unknown" ? "no-life-evidence" : "life"),
    };
  });
}

/** The global-cooldown half of a press gate. The pre-press reading at a place
 * between a control's end and the press beside it needs no `atRelease`: the
 * rows of that instant are on the one side of it or the other. */
export function stackGcdAt(
  round: StackRound,
  unitId: string,
  spellId: string,
  atMs: number,
  cut: StackCut = "before",
): StackAnswer | undefined {
  return askAt(round, atMs, cut, `gcd|${unitId}|${spellId}`, (at) => {
    const read = at();
    const { combat, ms } = read;
    const unit = combat.units[unitId];
    if (!unit?.info) return undefined;
    const gcd = once(read, `gcd|${unitId}`, () =>
      buildActionGcd(
        unit,
        combat.startTime,
        combat.endTime,
        failedOf(read) ?? null,
        combat,
      ),
    );
    const said = gcd(spellId, ms, read.clock(ms));
    return { state: STATE[said.state], code: said.code };
  });
}

interface ReachRead {
  rescue: ReturnType<typeof buildRescueState>;
  reach: ReturnType<typeof buildActionReach>;
  /** the round's end as the replay reads it */
  endMs: number;
}

function reachRead(read: RoundRead): ReachRead | null {
  const { combat } = read;
  const side = (reaction: CombatUnitReaction) =>
    Object.values(combat.units).filter(
      (u) => u.info && u.reaction === reaction,
    );
  const friends = side(CombatUnitReaction.Friendly);
  const enemies = side(CombatUnitReaction.Hostile);
  if (!friends.length || !enemies.length) return null;
  const replay = roundState(
    combat,
    friends,
    enemies,
    undefined,
    read.streams,
  );
  // one kept frame: the gate reads the catalogue and the pair at once
  let last: { key: string; frame: ReturnType<typeof replay.at> };
  const rescue = buildRescueState(combat, {
    ...replay,
    at: (s, mode = "live") => {
      const key = `${s}|${mode}`;
      if (last?.key !== key) last = { key, frame: replay.at(s, mode) };
      return last.frame;
    },
  });
  return {
    rescue,
    reach: buildActionReach(combat, rescue, read.clock),
    endMs: combat.startTime + Math.round(replay.duration * 1000),
  };
}

/** The geometry half of a press gate (`alternatives.ts` `geometryChecks`):
 * every constraint it names on range, sight and the recipient. */
export function stackReachAt(
  round: StackRound,
  unitId: string,
  spellId: string,
  targetId: string,
  atMs: number,
  cut: StackCut = "after",
): StackAnswer | undefined {
  return askAt(
    round,
    atMs,
    cut,
    `reach|${unitId}|${spellId}|${targetId}`,
    (at) => {
      const read = at();
      const r = once(read, "reach", () => reachRead(read));
      if (!r) return undefined;
      // "after the rows of this millisecond" is half a millisecond on: past
      // the end of a round that a death ends on that very millisecond
      const ms = Math.min(read.ms, r.endMs);
      const second = (ms - read.combat.startTime) / 1000;
      const checks = geometryChecks(
        r.rescue,
        second,
        {
          actorId: unitId,
          targetId,
          spellId,
          label: spellId,
          kind: "defensive",
        },
        ms,
        r.rescue
          .spells(unitId, second, "live")
          .some((s) => s.id === spellId && !s.observedOnly),
        r.reach,
      );
      const worst =
        checks.find((c) => c.state === "restricted") ??
        checks.find((c) => c.state === "unknown");
      return worst
        ? { state: STATE[worst.state], code: worst.code ?? worst.key }
        : { state: "ready", code: "reach" };
    },
  );
}

/** Switching the stack on is what loads it; importing this file registers it. */
registerStackProvider({
  cooldown: (...ask) => guarded(() => stackCooldownAt(...ask)),
  life: (...ask) => guarded(() => stackLifeAt(...ask)),
  gcd: (...ask) => guarded(() => stackGcdAt(...ask)),
  reach: (...ask) => guarded(() => stackReachAt(...ask)),
  control: (...ask) => guarded(() => stackControlAt(...ask)),
  controlPlaces: (...ask) => guardedRead(() => stackControlPlaces(...ask)),
  controlEnds: (unit) => guardedRead(() => controlApplications(unit)),
  cooldownPlaces: (...ask) => guardedRead(() => stackCooldownPlaces(...ask)),
  everPlaces: (...ask) => guardedRead(() => stackEverPlaces(...ask)),
  together: (...ask) => void guardedRead(() => askedTogether(...ask)),
});
