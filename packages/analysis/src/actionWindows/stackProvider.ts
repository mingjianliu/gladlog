/**
 * stackProvider.ts — the action stack answering the ledger's questions: "could
 * this unit press this button at this instant, at this target".
 *
 * "The instant" is a place in the log, not a millisecond (`StackCut`). The
 * round is cut there first (`roundPrefix.ts`), and everything below — the
 * pet presses, the ledger, the indexes, the proofs — is built on the cut: a
 * reader here (`PrefixRead`) has no way to a later row. Of the whole round it
 * is told the two bounds a question may be put between (`Frame`), which decide
 * whether something is asked and never what is answered.
 *
 * A stretch has no answer of its own: it is asked place by place.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";

import {
  ccFullDurationSeconds,
  getEnglishSpellName,
  spellEffectData,
} from "../data/spellEffectData";
import { ENEMY_ONLY_SAVE_IDS } from "../data/spellIdLists";
import { schoolLockedBy, spellSchoolMask } from "../data/spellSchools";
import { isControlledPetGuid } from "../utils/cannotCastIntervals";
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
import { INTERRUPT_SPELL_IDS } from "../utils/enemyInterrupts";
import { kickLockoutSecondsFor } from "../utils/kickLockout";
import { logInstantOf } from "../utils/logEra";
import { TIME_STOP_AURA_IDS } from "../utils/offListPress";
import { ownerSaveOfPetCast } from "../utils/petPressedSaves";
import { withPetPresses } from "../utils/petPresses";
import { MEDALLION_SPELL_ID } from "../utils/pvpTrinketUses";
import type { RawStreams } from "../utils/rawStreams";
import { makeReplayControl } from "../utils/replayControl";
import { makeReplayCooldown, STACK_EVIDENCE } from "../utils/replayCooldown";
import { buildRescueState } from "../utils/rescueState";
import { roundEndMs } from "../utils/roundEnd";
import { roundLinesOf, withLineSource } from "../utils/roundLines";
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
  registerStackProvider,
  ROWS_READ_MS,
  type StackAnswer,
  type StackCut,
  type StackHeld,
  stackPlaceFrom,
  type StackRound,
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
import { RECHARGE_MECHANISMS } from "./rechargeMechanisms";
import {
  cutStackRound,
  listedPlaces,
  orderKnownAt,
  type Place,
  type PrefixRound,
  stillOpen,
  unsaidAt,
} from "./roundPrefix";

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
/** The round as it stood at one place, and what was built on it. */
interface PrefixRead {
  combat: AtomicArenaCombat;
  streams: RawStreams | undefined;
  /** the instant every reader is asked at: past all rows there are */
  ms: number;
  clock: PrefixRound["clock"];
  units: Map<string, UnitState | undefined>;
  /** `UnitState.strayPressed`, the same for every unit */
  stray?: ReadonlySet<string>;
  gcds: Map<string, ReturnType<typeof buildActionGcd>>;
  life?: ReturnType<typeof actionLife>;
  reach?: ReachRead | null;
}

/** All the adapter knows of the whole round. */
interface Frame {
  startMs: number;
  endMs: number;
  /** the last places asked: the readers ask several buttons at one */
  prefixes: Map<string, PrefixRead>;
  /** the answers given, by place and question */
  answers: Map<string, StackAnswer>;
  /** what held a unit at a place. A stretch asks every place of the round
   * once for each spell, and the prefixes kept are far fewer than those. */
  controls: Map<string, ControlRead | undefined>;
  /** the players as the roster has them, no row of theirs */
  roster: Map<string, ICombatUnit>;
  /** the buttons that are asked about at the same places, by each of them
   * (`buttonKey`): one cut answers for all */
  together: Map<string, readonly Button[]>;
}
type Button = readonly [unitId: string, spellId: string];
const buttonKey = ([unitId, spellId]: Button) => `${unitId}|${spellId}`;
const frames = new WeakMap<StackRound, Frame>();
const KEPT_PREFIXES = 16;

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
  let frame = frames.get(round);
  if (!frame) {
    frame = {
      ...questionBounds(round.combat),
      prefixes: new Map(),
      answers: new Map(),
      controls: new Map(),
      roster: new Map(),
      together: new Map(),
    };
    frames.set(round, frame);
  }
  return frame;
}

const placeKey = ({ ms, cut, askMs }: Place) =>
  `${ms}|${typeof cut === "string" ? cut : `${cut.line}${cut.unplaced ? "+" : ""}`}|${askMs ?? ""}`;

function prefixAt(round: StackRound, place: Place): PrefixRead {
  const { prefixes } = frameOf(round);
  const key = placeKey(place);
  let read = prefixes.get(key);
  if (read) prefixes.delete(key);
  else {
    const cut = cutStackRound(round, place);
    const lines = roundLinesOf(cut.combat);
    const combat = withPetPresses(cut.combat);
    // a round with a pet's press in it is a new one
    if (combat !== cut.combat) withLineSource(stillOpen(combat), lines);
    read = {
      combat,
      streams: cut.streams,
      ms: cut.askMs,
      clock: cut.clock,
      units: new Map(),
      gcds: new Map(),
    };
    if (prefixes.size >= KEPT_PREFIXES)
      prefixes.delete(prefixes.keys().next().value!);
  }
  prefixes.set(key, read);
  return read;
}

/** Seconds from the round's start and back leave this much of a millisecond
 * (four steps of a double at an epoch instant): an instant this near a whole
 * one is that one. A wider net would let the next millisecond's rows in. */
const SAME_INSTANT_MS = 0.001;

/**
 * Put a question at a place of the round: the one way from the round to a
 * reader. Which rows are read and at which instant are two things: between two
 * milliseconds, and past the round's last one, the rows are the ones logged by
 * then and the instant stays the asked one. Before the gate there is no round
 * to ask (`outside-round`), and a logged row is on a millisecond of its own
 * (`no-such-row`). Where the log's order at the asked row is not known both
 * sides are read; where they differ it does not say (`same-ms-order`). Rows of
 * that millisecond without a number leave the others' order as it is: only
 * they are read both ways, the row's own line bounds the rest.
 */
function askAt(
  round: StackRound,
  atMs: number,
  cut: StackCut,
  what: string,
  /** `read` cuts the round when it is called; `key` names the place */
  ask: (read: () => PrefixRead, key: string) => StackAnswer | undefined,
): StackAnswer | undefined {
  const { startMs, endMs, answers } = frameOf(round);
  const near = Math.round(atMs);
  const whole = Math.abs(atMs - near) <= SAME_INSTANT_MS;
  const ms = whole ? near : Math.floor(atMs);
  if (!(ms >= startMs)) return { state: "unknown", code: "outside-round" };
  const at = (side: Place["cut"]) => {
    const place: Place =
      ms > endMs
        ? { ms: endMs, cut: "after", askMs: whole ? near : atMs }
        : whole
          ? { ms, cut: side }
          : { ms, cut: "after", askMs: atMs };
    const here = placeKey(place);
    const key = `${here}|${what}`;
    const kept = answers.get(key);
    if (kept) return kept;
    const answer = ask(() => prefixAt(round, place), here);
    if (answer) answers.set(key, answer);
    return answer;
  };
  if (typeof cut === "string") return at(cut);
  if (!whole || ms > endMs) return { state: "unknown", code: "no-such-row" };
  const { line } = cut;
  if (line !== undefined && orderKnownAt(round, ms)) return at({ line });
  const { placed, unplacedTurns } = rowsBetween(round, what.split("|")[1]!, ms);
  const sides: Place["cut"][] =
    line === undefined
      ? ["before", ...placed.map((l) => ({ line: l + 1 })), "after"]
      : [{ line }, { line, unplaced: true }];
  const [first, ...others] = sides.map(at);
  // (of two rows without a number, which came first is nobody's to say)
  return unplacedTurns < 2 && others.every((x) => x?.state === first?.state)
    ? first
    : { state: "unknown", code: "same-ms-order" };
}

/** What may lie between the two sides of a row whose order in its millisecond
 * is not known: the unit's own cast and aura rows there that have a number,
 * and how many of those a cast-less doubt turns at (`castlessTurns`) have
 * none. Both sides may agree and the button have been unknown between. */
function rowsBetween(round: StackRound, unitId: string, ms: number) {
  const unit = round.combat.units[unitId];
  const rows = unit ? [...unit.spellCastEvents, ...unit.auraEvents] : [];
  const placed = rows.flatMap(({ logLine }) =>
    logLine.timestamp === ms && logLine.lineIndex !== undefined
      ? [logLine.lineIndex]
      : [],
  );
  return {
    placed: [...new Set(placed)].sort((a, b) => a - b),
    unplacedTurns: unit
      ? castlessTurns(unit).filter((t) => t.ms === ms && t.line === undefined)
          .length
      : 0,
  };
}

/** `askAt` about a player of the round. One the log had not listed by the place
 * (COMBATANT_INFO) has no answer there: what they play is not known yet, which
 * is no reason to take the ledger's word, read off the whole round. */
const askOf: typeof askAt = (round, atMs, cut, what, ask) => {
  const unitId = what.split("|")[1]!;
  return askAt(
    round,
    atMs,
    cut,
    what,
    (read, key) =>
      ask(read, key) ??
      (round.combat.units[unitId]?.info
        ? { state: "unknown", code: "not-listed-yet" }
        : undefined),
  );
};

/** The refused presses, or undefined when nobody read the raw lines. */
const failedOf = ({ streams }: PrefixRead) =>
  streams?.available ? streams.castFailed : undefined;

const familyOf = ({ combat }: PrefixRead, spellId: string) =>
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
function strayPresses(combat: AtomicArenaCombat): ReadonlySet<string> {
  const rows = Object.values(combat.units)
    .filter((u) => isControlledPetGuid(u.id) && !u.ownerId)
    .flatMap((u) => u.spellCastEvents);
  const saves = rows.map((r) => {
    const save = ownerSaveOfPetCast(r.spellId ?? "", ENEMY_ONLY_SAVE_IDS);
    return save ? { ...r, spellId: save } : r;
  });
  return pressedBy(combat, [...rows, ...saves]);
}

function unitState(read: PrefixRead, id: string): UnitState | undefined {
  if (read.units.has(id)) return read.units.get(id);
  const { combat } = read;
  const unit = combat.units[id];
  let state: UnitState | undefined;
  if (unit?.info) {
    const failed = failedOf(read);
    const casts = new Map<string, ICombatUnit["spellCastEvents"]>();
    for (const row of unit.spellCastEvents) {
      if (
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
      cooldown: buildActionCooldown(combat, unit, read.clock, failed, STACK_EVIDENCE),
      rows: makeReplayCooldown(
        combat,
        unit,
        undefined,
        failed,
        undefined,
        STACK_EVIDENCE,
      )(read.ms, "live"),
      casts,
      buttons: new Map(),
      petPressed: pressedBy(combat, unit.petSpellCastEvents ?? []),
      strayPressed: (read.stray ??= strayPresses(combat)),
      foeOpening: foeOpeningProof(combat, unit, read.clock),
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
  { combat }: PrefixRead,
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
      .filter((ms) => !doubts.some((at) => Math.abs(at - ms) <= 1)),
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
  return askOf(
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
  read: PrefixRead,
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
  read: PrefixRead,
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
      continue;
    }
  }
}

/** These buttons are about to be asked about at the same places. What is
 * answered does not turn on it, only how often the round is cut. */
function askedTogether(round: StackRound, buttons: readonly Button[]): void {
  for (const asked of [round, round.unsaid])
    if (asked)
      for (const button of buttons)
        frameOf(asked).together.set(buttonKey(button), buttons);
}

/** Whom else a button a lockout can stop goes to. */
const alliesOf = (read: PrefixRead, { unit }: UnitState, spellId: string) =>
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
  { combat }: PrefixRead,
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

function cooldownOf(
  read: PrefixRead,
  state: UnitState,
  asked: string,
  target: string,
): StackAnswer {
  const { ms } = read;
  const pressed = lastPressOf(read, state, asked);
  const spellId = pressed?.id ?? asked;
  // the row's id is the canonical one for an alias of the same button
  const family = familyOf(read, spellId);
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
    else if (!rechargeTracked(read, state, [asked, spellId, family]))
      answer = { state: "unknown", code: "recharge-untracked" };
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
  const places = new Set(
    listedPlaces(round).filter((ms) => ms > fromMs && ms < toMs),
  );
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
  const from = Math.max(startTime, Math.min(...listedPlaces(round, unitId)));
  const since = Number.isFinite(from) ? from : startTime;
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
        ...listedPlaces(round),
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
  read: PrefixRead,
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
  const on = makeReplayControl(
    combat,
    unit,
    foesOf(combat, unit),
    failedOf(read),
  )(ms, "live");
  const frozen = buildActorTimeStop(unit, combat.startTime, combat.units);
  const unread = unreadHolds(combat.units, unit).filter(
    (h) => h.from <= ms && ms < h.to,
  );
  return {
    unit: whom,
    over: false,
    controls: on.controls.map((x) => ({
      id: x.id,
      application: { ms: x.from, source: x.source },
    })),
    locks: on.locks.map((x) => ({ id: x.id, schoolMask: x.schoolMask })),
    tails: [
      ...breakLedger(unit, combat.startTime, combat.units, true)
        .extendedAt(ms)
        .map((x) => ({
          id: x.id,
          application: { ms: x.fromMs, source: x.source },
        })),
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
  return askOf(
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

const controlEdges = new WeakMap<StackRound, Map<string, readonly number[]>>();

/** The instants worth asking about a unit's controls, over its life in the
 * round: where one starts, ends, may end or stops being told. The whole round
 * names them — which places are asked, not what any of them answers. */
export function stackControlPlaces(
  round: StackRound,
  unitId: string,
): readonly number[] {
  let byUnit = controlEdges.get(round);
  if (!byUnit) controlEdges.set(round, (byUnit = new Map()));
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
        ...listedPlaces(round).filter((ms) => ms > startTime),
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
  return askOf(round, atMs, cut, `life|${unitId}`, (at) => {
    const read = at();
    const { units, startTime } = read.combat;
    const unit = units[unitId];
    if (!unit?.info) return undefined;
    read.life ??= actionLife(units, read.clock, startTime);
    const vital = vitalTimeline(unit, read.ms)(read.ms, "live");
    const said = read.life(read.ms, [[unitId, vital]]);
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
  return askOf(round, atMs, cut, `gcd|${unitId}|${spellId}`, (at) => {
    const read = at();
    const { combat, ms } = read;
    const unit = combat.units[unitId];
    if (!unit?.info) return undefined;
    let gcd = read.gcds.get(unitId);
    if (!gcd) {
      gcd = buildActionGcd(
        unit,
        combat.startTime,
        combat.endTime,
        failedOf(read) ?? null,
        combat,
      );
      read.gcds.set(unitId, gcd);
    }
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

function reachRead(read: PrefixRead): ReachRead | null {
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
  return askOf(
    round,
    atMs,
    cut,
    `reach|${unitId}|${spellId}|${targetId}`,
    (at) => {
      const read = at();
      if (read.reach === undefined) read.reach = reachRead(read);
      const r = read.reach;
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
  // (a global cooldown is read otherwise for the recorder, and the distances
  // on a state that names them)
  cooldown: (round, unitId, spellId, ms, target, cut = "before") =>
    guarded(() =>
      stackCooldownAt(unsaidAt(round, ms), unitId, spellId, ms, target, cut),
    ),
  life: (round, unitId, ms, cut = "after") =>
    guarded(() => stackLifeAt(unsaidAt(round, ms), unitId, ms, cut)),
  gcd: (...ask) => guarded(() => stackGcdAt(...ask)),
  reach: (...ask) => guarded(() => stackReachAt(...ask)),
  control: (round, unitId, spellId, onSelf, ms, cut = "after") =>
    guarded(() =>
      stackControlAt(unsaidAt(round, ms), unitId, spellId, onSelf, ms, cut),
    ),
  controlPlaces: (round, ...ask) =>
    guardedRead(() => stackControlPlaces(round.unsaid ?? round, ...ask)),
  controlEnds: (unit) => guardedRead(() => controlApplications(unit)),
  cooldownPlaces: (round, ...ask) =>
    guardedRead(() => stackCooldownPlaces(round.unsaid ?? round, ...ask)),
  everPlaces: (round, ...ask) =>
    guardedRead(() => stackEverPlaces(round.unsaid ?? round, ...ask)),
  together: (...ask) => void guardedRead(() => askedTogether(...ask)),
});
