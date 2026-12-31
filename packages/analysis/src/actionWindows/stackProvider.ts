/**
 * stackProvider.ts — the action stack answering the ledger's questions: "could
 * this unit press this button at this instant, at this target".
 *
 * One state per round (`StackRound`), built on demand: the round as the stack
 * reads it (each pet-logged press its owner's, `withPetPresses`; the opening's
 * lines, `withRoundLines`), then per unit its cooldown query. Every query is
 * a live one — nothing after the instant is read — and is kept, because the
 * readers walk one window in tenths of a second.
 *
 * "The instant" is a place in the log, not a millisecond (`StackCut`): the
 * question is put half a millisecond to one side of the rows that share it, so
 * every prefix the stack takes (`< ms` here, `<= ms` there) is the same one.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { schoolLockedBy, spellSchoolMask } from "../data/spellSchools";
import { controlRestrictsSpell } from "../utils/controlLifecycle";
import {
  canHelpAnotherUnit,
  canonicalSpellId,
  FORBEARANCE_AURA_ID,
  forbearanceBlocks,
  HYPOTHERMIA_AURA_ID,
  unitCooldownEntry,
  unitCooldownExactAt,
} from "../utils/cooldowns";
import { logInstantOf } from "../utils/logEra";
import { TIME_STOP_AURA_IDS } from "../utils/offListPress";
import { historyClock } from "../utils/openingHistory";
import { withPetPresses } from "../utils/petPresses";
import { makeReplayControl } from "../utils/replayControl";
import { makeReplayCooldown } from "../utils/replayCooldown";
import { buildRescueState } from "../utils/rescueState";
import { roundEndMs } from "../utils/roundEnd";
import { roundLinesOf, withRoundLines } from "../utils/roundLines";
import { roundState, vitalTimeline } from "../utils/roundState";
import { isSchoolLockableCast } from "../utils/spellMechanics";
import {
  ACTION_STACK_FLAGS,
  guarded,
  guardedRead,
  registerStackProvider,
  type StackAnswer,
  type StackCut,
  type StackHold,
  type StackRound,
  type StackSpan,
} from "../utils/stackReadiness";
import { firstDeathMs } from "../utils/unitDeath";
import { breakLedger } from "./actionBreak";
import { buildActionCooldown } from "./actionCooldown";
import { buildActionGcd } from "./actionGcd";
import { actionLife } from "./actionLife";
import { buildActionReach } from "./actionReach";
import { buildActorTimeStop } from "./actionRecipient";
import { geometryChecks } from "./alternatives";
import { foeOpeningProof } from "./foeOpening";

type Replay = ReturnType<typeof makeReplayCooldown>;
/** One press of a button: when it is first seen, and the id its cast row
 * carries with that row's instant (none: the ledger dates the press off
 * something else, its aura for one). */
interface ButtonPress {
  ms: number;
  id?: string;
  idMs?: number;
}
interface UnitState {
  unit: ICombatUnit;
  cooldown: ReturnType<typeof buildActionCooldown>;
  replay: Replay;
  /** the unit's own successful casts by spell id, in log order */
  casts: Map<string, ICombatUnit["spellCastEvents"]>;
  rows: Map<number, ReturnType<Replay>>;
  /** the instants of every own cast, ascending */
  castMs: number[];
  spans: Map<string, readonly StackSpan[]>;
  /** by asked id: the button's presses, in order */
  buttons: Map<string, readonly ButtonPress[]>;
  /** the buttons (canonical ids) a pet of the unit's pressed, and when first */
  petPressed: ReadonlyMap<string, number>;
  /** log lines of the unit's own rows and the auras on it, by instant */
  rowLines?: Map<number, (number | undefined)[]>;
  foeOpening: ReturnType<typeof foeOpeningProof>;
}
interface RoundRead {
  combat: AtomicArenaCombat;
  clock: ReturnType<typeof historyClock>;
  endMs: number;
  units: Map<string, UnitState>;
  answers: Map<string, StackAnswer>;
}

const rounds = new WeakMap<StackRound, RoundRead>();

export function stackRoundRead(round: StackRound): RoundRead {
  const known = rounds.get(round);
  if (known) return known;
  // the lines are attached last: `withPetPresses` may build a new round
  const combat = withRoundLines(
    withPetPresses(round.combat),
    round.streams?.roundLines,
  );
  const read: RoundRead = {
    combat,
    clock: historyClock(combat.startTime, roundLinesOf(combat)),
    endMs: Math.min(combat.endTime, roundEndMs(combat)),
    units: new Map(),
    answers: new Map(),
  };
  rounds.set(round, read);
  return read;
}

function firstPetPresses(combat: AtomicArenaCombat, unit: ICombatUnit) {
  const first = new Map<string, number>();
  for (const c of unit.petSpellCastEvents ?? []) {
    if (!c.spellId || c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    const id = canonicalSpellId(c.spellId, logInstantOf(combat, c.timestamp));
    first.set(id, Math.min(c.timestamp, first.get(id) ?? Infinity));
  }
  return first;
}

function unitState(
  round: StackRound,
  read: RoundRead,
  id: string,
): UnitState | undefined {
  const known = read.units.get(id);
  if (known) return known;
  const unit = read.combat.units[id];
  if (!unit?.info) return undefined;
  const failed = round.streams?.available
    ? round.streams.castFailed
    : undefined;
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
  const state: UnitState = {
    unit,
    cooldown: buildActionCooldown(read.combat, unit, read.clock, failed),
    replay: makeReplayCooldown(read.combat, unit, undefined, failed),
    casts,
    rows: new Map(),
    castMs: [
      ...new Set([...casts.values()].flat().map((c) => c.timestamp)),
    ].sort((a, b) => a - b),
    spans: new Map(),
    buttons: new Map(),
    petPressed: firstPetPresses(read.combat, unit),
    foeOpening: foeOpeningProof(read.combat, unit, read.clock),
  };
  read.units.set(id, state);
  return state;
}

/** The debuffs that stop a press at whoever carries them. */
const LOCKOUT_AURA_IDS = new Set([FORBEARANCE_AURA_ID, HYPOTHERMIA_AURA_ID]);

const familyOf = (read: RoundRead, spellId: string) =>
  canonicalSpellId(spellId, logInstantOf(read.combat, read.combat.startTime));

function rowsAt(state: UnitState, ms: number) {
  let rows = state.rows.get(ms);
  if (!rows) {
    rows = state.replay(ms, "live");
    state.rows.set(ms, rows);
  }
  return rows;
}

/** How far a ledger press may sit from its own cast row. */
const SAME_PRESS_MS = 300;

/**
 * The presses of a button as this unit's log has them. A reader asks the
 * ledger row's id, the log may carry a variant's (Oppressing Roar asked as
 * 372048, pressed as 406971; Stampeding Roar's three forms) and the stack
 * models the presses of the id it is asked about — so after a press it is
 * asked the id that press went out under.
 */
function pressesOf(
  read: RoundRead,
  state: UnitState,
  asked: string,
): readonly ButtonPress[] {
  const known = state.buttons.get(asked);
  if (known) return known;
  const { startTime } = read.combat;
  const own = (state.casts.get(asked) ?? []).map((c): ButtonPress => ({
    ms: c.timestamp,
    id: asked,
    idMs: c.timestamp,
  }));
  const entry = unitCooldownEntry(state.unit, read.combat, asked);
  const name = getEnglishSpellName(asked);
  const near = (a: number, b: number) => Math.abs(a - b) <= SAME_PRESS_MS;
  const others = (entry && !entry.isProcOnly ? entry.casts : [])
    .map((c) => Math.round(startTime + c.timeSeconds * 1000))
    .filter((ms) => {
      const row = own.find((o) => near(o.idMs!, ms));
      // the ledger saw it (its aura) before its own cast row was written
      if (row) row.ms = Math.min(row.ms, ms);
      return !row;
    })
    .map((ms): ButtonPress => {
      const row = [...state.casts.values()]
        .flat()
        .find(
          (c) =>
            near(c.timestamp, ms) && getEnglishSpellName(c.spellId!) === name,
        );
      return row
        ? { ms: Math.min(ms, row.timestamp), id: row.spellId!, idMs: row.timestamp }
        : { ms };
    });
  const presses = [...own, ...others].sort((a, b) => a.ms - b.ms);
  state.buttons.set(asked, presses);
  return presses;
}

const STATE = {
  supported: "ready",
  restricted: "down",
  unknown: "unknown",
} as const;

/** Where a question about `ms` is put (`StackCut`): just short of the rows
 * that share the millisecond, or just past them. Never before the gate's own
 * instant, which is before any row of the round, nor past the round's end (a
 * reader's slack can ask there). */
function cutAt(read: RoundRead, atMs: number, side: "before" | "after") {
  return Math.min(
    read.endMs,
    Math.max(
      read.combat.startTime + 1,
      Math.round(atMs) + (side === "after" ? 0.5 : -0.5),
    ),
  );
}

/** What a question put at a logged row reads: the other rows of its
 * millisecond that the log wrote before it. Without line numbers, or with the
 * row in the middle of others, both sides are read; where they differ the log
 * does not say (`same-ms-order`). */
function atRow(
  units: AtomicArenaCombat["units"],
  state: UnitState,
  atMs: number,
  cut: StackCut,
  ask: (side: "before" | "after") => StackAnswer | undefined,
): StackAnswer | undefined {
  if (typeof cut === "string") return ask(cut);
  if (!state.rowLines) {
    state.rowLines = new Map();
    const { unit } = state;
    const seen = new Set<object>();
    for (const row of [
      ...[...state.casts.values()].flat(),
      ...(unit.petSpellCastEvents ?? []),
      ...(unit.castStartEvents ?? []),
      ...unit.auraEvents,
      ...Object.values(units)
        .flatMap((u) => u.auraEvents)
        .filter((a) => a.srcUnitId === unit.id),
    ]) {
      if (seen.has(row.logLine)) continue;
      seen.add(row.logLine);
      const at = state.rowLines.get(row.timestamp);
      if (at) at.push(row.logLine.lineIndex);
      else state.rowLines.set(row.timestamp, [row.logLine.lineIndex]);
    }
  }
  const { line } = cut;
  const lines = state.rowLines.get(Math.round(atMs)) ?? [];
  if (line !== undefined) {
    if (lines.every((l) => l !== undefined && l > line)) return ask("before");
    if (lines.every((l) => l !== undefined && l < line)) return ask("after");
  }
  const [before, after] = [ask("before"), ask("after")];
  return before?.state === after?.state
    ? before
    : { state: "unknown", code: "same-ms-order" };
}

export function stackCooldownAt(
  round: StackRound,
  unitId: string,
  asked: string,
  atMs: number,
  target: string | undefined,
  cut: StackCut = "before",
): StackAnswer | undefined {
  const read = stackRoundRead(round);
  const state = unitState(round, read, unitId);
  if (!state) return undefined;
  if (target === undefined) {
    // The button's own state. A lockout on the presser (Forbearance) stops
    // only the press at itself: a button that also goes to an ally is read at
    // one it is free for.
    const own = stackCooldownAt(round, unitId, asked, atMs, unitId, cut)!;
    if (own.code !== "forbearance-active") return own;
    for (const ally of alliesOf(read, state, asked)) {
      const there = stackCooldownAt(round, unitId, asked, atMs, ally.id, cut)!;
      if (there.code !== "forbearance-active") return there;
    }
    return own;
  }
  return atRow(read.combat.units, state, atMs, cut, (side) =>
    cooldownAt(read, state, asked, cutAt(read, atMs, side), target),
  );
}

/** Whom else a button a lockout can stop goes to. */
const alliesOf = (read: RoundRead, { unit }: UnitState, spellId: string) =>
  forbearanceBlocks(unit, spellId) && canHelpAnotherUnit(spellId)
    ? Object.values(read.combat.units).filter(
        (u) => u.info && u.id !== unit.id && u.reaction === unit.reaction,
      )
    : [];

function cooldownAt(
  read: RoundRead,
  state: UnitState,
  asked: string,
  ms: number,
  target: string,
): StackAnswer {
  const key = `${state.unit.id}|${asked}|${ms}|${target}|${ACTION_STACK_FLAGS.foeOpening}`;
  const kept = read.answers.get(key);
  if (kept) return kept;
  const last = pressesOf(read, state, asked)
    .filter((p) => p.ms < ms)
    .at(-1);
  // its cast row may still be to come
  const pressed = last && { id: last.idMs! < ms ? last.id : undefined };
  const spellId = pressed?.id ?? asked;
  // the row's id is the canonical one for an alias of the same button
  const family = familyOf(read, spellId);
  const row = rowsAt(state, ms).find(
    (x) => x.id === spellId || x.id === family,
  );
  const past = state.casts
    .get(spellId)
    ?.filter((c) => c.timestamp < ms)
    .at(-1);
  const said = state.cooldown(spellId, ms, row, past, target);
  let answer: StackAnswer = {
    state: STATE[said.state],
    code: said.code ?? "unstated",
    ...(said.state === "restricted" &&
      row?.readyMs != null && { readyMs: row.readyMs }),
  };
  // A button its pet presses (Spell Lock, Singe Magic) leaves no row of the
  // unit's own: the stack models none of its presses, so from the first one
  // on it has no answer.
  if (
    [spellId, asked].some(
      (id) => (state.petPressed.get(familyOf(read, id)) ?? Infinity) < ms,
    )
  )
    answer = { state: "unknown", code: "pet-press" };
  if (answer.state === "unknown" && ACTION_STACK_FLAGS.foeOpening) {
    const code = state.foeOpening(spellId, ms);
    if (code) answer = { state: "ready", code };
  }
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
      { pressesBefore: true },
    )?.remainingS !== 0
  )
    answer = { state: "unknown", code: "press-without-row" };
  read.answers.set(key, answer);
  return answer;
}

/** The stack is asked at least this often over a round, whatever its last
 * answer: a give-back earned by something other than a cast, or a proof whose
 * evidence ran out, is found this closely before the bisection dates it. The
 * steps sit on one grid for all of a unit's buttons (they share a reading). */
const SPAN_STEP_MS = 5000;
/** …and an answer that changed between two instants asked is dated to this. */
const SPAN_EDGE_MS = 10;

export function stackCooldownSpans(
  round: StackRound,
  unitId: string,
  spellId: string,
): readonly StackSpan[] | undefined {
  const read = stackRoundRead(round);
  const state = unitState(round, read, unitId);
  if (!state) return undefined;
  const key = `${spellId}|${ACTION_STACK_FLAGS.foeOpening}`;
  const kept = state.spans.get(key);
  if (kept) return kept;
  const allies = alliesOf(read, state, spellId);
  // "in hand" is the button's own state
  const at = (ms: number) =>
    stackCooldownAt(round, unitId, spellId, ms, undefined, "after")!;
  const family = familyOf(read, spellId);
  const presses = new Set(pressesOf(read, state, spellId).map((p) => p.ms));
  const pressMs = [...presses];
  // the lockouts a button can wait on, on the unit or an ally it is read at
  const locks = [state.unit, ...allies]
    .flatMap((u) => u.auraEvents)
    .filter((a) => LOCKOUT_AURA_IDS.has(a.spellId))
    .map((a) => a.timestamp);
  const { startTime } = read.combat;
  const out: StackSpan[] = [];
  let ms = startTime + 1;
  let now = at(ms);
  out.push({ fromMs: startTime, ...now });
  /** the first instant after `from` that already answers `then` */
  const turn = (from: number, to: number, then: StackAnswer) => {
    let lo = from;
    let edge = to;
    while (edge - lo > SPAN_EDGE_MS) {
      const mid = Math.round((lo + edge) / 2);
      if (at(mid).state === then.state) edge = mid;
      else lo = mid;
    }
    return edge;
  };
  while (ms < read.endMs) {
    // a cast can spend a ready button; a waiting one only moves its return,
    // which the steps find
    const row = Math.min(
      pressMs.find((p) => p > ms) ?? Infinity,
      (now.state === "ready" && state.castMs.find((c) => c > ms)) || Infinity,
    );
    const due =
      now.state === "ready"
        ? undefined
        : rowsAt(state, cutAt(read, ms, "after")).find(
            (x) => x.id === spellId || x.id === family,
          )?.readyMs;
    const next = Math.min(
      read.endMs,
      row,
      startTime +
        (Math.floor((ms - startTime) / SPAN_STEP_MS) + 1) * SPAN_STEP_MS,
      due != null && due > ms ? Math.ceil(due) : Infinity,
      ...locks.filter((l) => l > ms),
    );
    const then = at(next);
    const press = presses.has(next);
    // What the button was up to a logged row is asked on its own: whatever
    // changed before the row did not change at it.
    if (next === row && next - 1 > ms && (press || then.state !== now.state)) {
      const before = at(next - 1);
      if (before.state !== now.state)
        out.push({ fromMs: turn(ms, next - 1, before), ...before });
      now = before;
      ms = next - 1;
    }
    if (press) out.push({ fromMs: next, ...then, afterPress: true });
    else if (then.state !== now.state)
      out.push({ fromMs: turn(ms, next, then), ...then });
    ms = next;
    now = then;
  }
  state.spans.set(key, out);
  return out;
}

interface ControlRead {
  at: ReturnType<typeof makeReplayControl>;
  edges: readonly number[];
  tails: ReturnType<typeof breakLedger>;
  frozen: ReturnType<typeof buildActorTimeStop>;
  /** the controls and locks between two edges, whatever the spell */
  states: Map<number, ReturnType<ReturnType<typeof makeReplayControl>>>;
  spans: Map<string, readonly StackHold[]>;
}
const controls = new WeakMap<UnitState, ControlRead>();

/**
 * The control half of a press gate (`alternatives.ts` `controlGate` and
 * `school`), over the round instead of at one instant: what is on the unit
 * changes only at the edges its control ledger names, so each stretch between
 * two of them is asked once. Read live, like everything else here: a control
 * holds to its official length from its last visible refresh, or to the
 * removal logged by then — a removal written later does not stretch it (the
 * tails `breakLedger` names are unknown).
 */
export function stackControlSpans(
  round: StackRound,
  unitId: string,
  spellId: string,
  onSelf: boolean,
): readonly StackHold[] | undefined {
  const read = stackRoundRead(round);
  const state = unitState(round, read, unitId);
  if (!state) return undefined;
  const { unit } = state;
  let c = controls.get(state);
  if (!c) {
    const at = makeReplayControl(
      read.combat,
      unit,
      Object.values(read.combat.units).filter(
        (u) => u.info && u.reaction !== unit.reaction,
      ),
      round.streams?.available ? round.streams.castFailed : undefined,
    );
    const { startTime } = read.combat;
    const tails = breakLedger(unit, startTime, read.combat.units);
    const frozen = buildActorTimeStop(unit, startTime, read.combat.units);
    const end = Math.min(read.endMs, firstDeathMs(unit));
    const edges = [
      startTime,
      ...at.edges(),
      // an own cast of the locked school shows the lock over
      ...state.castMs,
      ...(unit.castStartEvents ?? []).map((r) => r.timestamp),
      ...tails.tailEdges,
      ...frozen.releases.flatMap((ms) => [ms, ms + 1]),
      ...unit.auraEvents
        .filter((r) => TIME_STOP_AURA_IDS.has(r.spellId))
        .flatMap((r) => [r.timestamp, r.timestamp + 1]),
    ];
    c = {
      at,
      edges: [...new Set(edges)]
        .filter((ms) => ms >= startTime && ms < end)
        .sort((a, b) => a - b),
      tails,
      frozen,
      states: new Map(),
      spans: new Map(),
    };
    controls.set(state, c);
  }
  const key = `${spellId}|${onSelf}`;
  const kept = c.spans.get(key);
  if (kept) return kept;
  const mask = spellSchoolMask(spellId);
  const lockable = isSchoolLockableCast(spellId);
  const out: StackHold[] = [];
  for (const ms of c.edges) {
    let on = c.states.get(ms);
    if (!on) {
      on = c.at(ms, "live");
      c.states.set(ms, on);
    }
    const restricts = (id: string) =>
      controlRestrictsSpell(id, unit, spellId, onSelf);
    const held = on.controls.find((x) => restricts(x.id) === true);
    const lock = lockable
      ? on.locks.find(
          (l) => mask !== undefined && schoolLockedBy(mask, l.schoolMask),
        )
      : undefined;
    const maybe =
      on.controls.find((x) => restricts(x.id) === undefined) ??
      c.tails
        .extendedAt(ms)
        .find(
          (t) =>
            !on.controls.some((x) => x.id === t.id) &&
            restricts(t.id) !== false,
        );
    const frozen = c.frozen.at(spellId, ms);
    const by = (id: string) => ({ spellId: id, lockout: false });
    out.push({
      fromMs: ms,
      ...(held
        ? { state: "down", code: "control", by: by(held.id) }
        : lock
          ? {
              state: "down",
              code: "school-lock",
              by: {
                spellId: lock.id,
                lockout: true,
                lockedSchoolMask: lock.schoolMask,
              },
            }
          : maybe
            ? { state: "unknown", code: "control-unresolved", by: by(maybe.id) }
            : frozen
              ? {
                  state: "unknown",
                  code: "actor-time-stop",
                  by: by(frozen.spellId),
                }
              : on.locks.length > 0 && mask === undefined && lockable
                ? {
                    state: "unknown",
                    code: "school-unknown",
                    by: { spellId: on.locks[0]!.id, lockout: true },
                  }
                : { state: "ready", code: "no-control" }),
    } as StackHold);
  }
  // after the unit's death, or the round's end, no question is left
  out.push({
    fromMs: Math.min(read.endMs, firstDeathMs(unit)),
    state: "ready",
    code: "over",
  });
  c.spans.set(key, out);
  return out;
}

/** An instant a reader asks at, inside the round and on the millisecond. */
function askedMs(read: RoundRead, atMs: number): number {
  return Math.min(
    read.endMs,
    Math.max(read.combat.startTime + 1, Math.round(atMs)),
  );
}

interface LifeRead {
  life: ReturnType<typeof actionLife>;
  vitals: Map<string, ReturnType<typeof vitalTimeline>>;
}
const lives = new WeakMap<RoundRead, LifeRead>();

/** `alternatives.ts` `lifeCheck` for the presser alone. The evidence bundle
 * keeps no damage row, so a zero-health sample stays unknown here: which hit
 * was the lethal one is read off the whole log. */
export function stackLifeAt(
  round: StackRound,
  unitId: string,
  atMs: number,
): StackAnswer | undefined {
  const read = stackRoundRead(round);
  const unit = read.combat.units[unitId];
  if (!unit?.info) return undefined;
  let l = lives.get(read);
  if (!l) {
    const { units, startTime } = read.combat;
    l = {
      life: actionLife(units, read.clock, startTime),
      vitals: new Map(),
    };
    lives.set(read, l);
  }
  let vital = l.vitals.get(unitId);
  if (!vital) {
    vital = vitalTimeline(unit, read.endMs);
    l.vitals.set(unitId, vital);
  }
  const ms = askedMs(read, atMs);
  const said = l.life(ms, [[unitId, vital(ms, "live")]]);
  return {
    state: STATE[said.state],
    code: said.code ?? (said.state === "unknown" ? "no-life-evidence" : "life"),
  };
}

const gcds = new WeakMap<UnitState, ReturnType<typeof buildActionGcd>>();

/** The global-cooldown half of a press gate (`actionGcd.ts` `atRelease`). */
export function stackGcdAt(
  round: StackRound,
  unitId: string,
  spellId: string,
  atMs: number,
  cut: StackCut = "before",
): StackAnswer | undefined {
  const read = stackRoundRead(round);
  const state = unitState(round, read, unitId);
  if (!state) return undefined;
  let gcd = gcds.get(state);
  if (!gcd) {
    gcd = buildActionGcd(
      state.unit,
      read.combat.startTime,
      read.endMs,
      round.streams?.available ? round.streams.castFailed : null,
      read.combat,
    );
    gcds.set(state, gcd);
  }
  const held = (t: number) => {
    stackControlSpans(round, unitId, spellId, false);
    return controls
      .get(state)!
      .at(t, "live")
      .controls.filter(
        (c) => controlRestrictsSpell(c.id, state.unit, spellId, false) === true,
      );
  };
  const clock = gcd;
  return atRow(read.combat.units, state, atMs, cut, (side) => {
    // the stack's own reading at an instant is "before the rows on it": its
    // presses count from the next one, and only `atRelease` reads the controls
    // that ended there
    const ms = side === "before" ? askedMs(read, atMs) : cutAt(read, atMs, side);
    const said = clock.atRelease(spellId, ms, read.clock(ms), () => {
      const still = new Set(held(ms).map((c) => c.fromLine));
      return held(ms - 1).filter((c) => !still.has(c.fromLine));
    });
    return { state: STATE[said.state], code: said.code };
  });
}

interface ReachRead {
  rescue: ReturnType<typeof buildRescueState>;
  reach: ReturnType<typeof buildActionReach>;
}
const reaches = new WeakMap<RoundRead, ReachRead | null>();

/** The geometry half of a press gate (`alternatives.ts` `geometryChecks`):
 * every constraint it names on range, sight and the recipient. */
export function stackReachAt(
  round: StackRound,
  unitId: string,
  spellId: string,
  targetId: string,
  atMs: number,
): StackAnswer | undefined {
  const read = stackRoundRead(round);
  let r = reaches.get(read);
  if (r === undefined) {
    const players = Object.values(read.combat.units).filter((u) => u.info);
    const side = (reaction: CombatUnitReaction) =>
      players.filter((u) => u.reaction === reaction);
    const friends = side(CombatUnitReaction.Friendly);
    const enemies = side(CombatUnitReaction.Hostile);
    if (!friends.length || !enemies.length) r = null;
    else {
      const replay = roundState(
        read.combat,
        friends,
        enemies,
        undefined,
        round.streams,
      );
      // one kept frame: the gate reads the catalogue and the pair at once
      let last: { key: string; frame: ReturnType<typeof replay.at> };
      const rescue = buildRescueState(read.combat, {
        ...replay,
        at: (s, mode = "live") => {
          const key = `${s}|${mode}`;
          if (last?.key !== key) last = { key, frame: replay.at(s, mode) };
          return last.frame;
        },
      });
      r = { rescue, reach: buildActionReach(read.combat, rescue, read.clock) };
    }
    reaches.set(read, r);
  }
  if (!r) return undefined;
  const ms = askedMs(read, atMs);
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
}

/** Switching the stack on is what loads it; importing this file registers it. */
registerStackProvider({
  cooldown: (...ask) => guarded(() => stackCooldownAt(...ask)),
  life: (...ask) => guarded(() => stackLifeAt(...ask)),
  gcd: (...ask) => guarded(() => stackGcdAt(...ask)),
  reach: (...ask) => guarded(() => stackReachAt(...ask)),
  control: (...ask) => guardedRead(() => stackControlSpans(...ask)),
  spans: (...ask) => guardedRead(() => stackCooldownSpans(...ask)),
});
