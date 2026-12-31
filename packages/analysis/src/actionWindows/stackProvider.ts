/**
 * stackProvider.ts — the action stack answering the ledger's questions: "could
 * this unit press this button at this instant, at this target".
 *
 * One state per round (`StackRound`), built on demand: the round as the stack
 * reads it (each pet-logged press its owner's, `withPetPresses`; the opening's
 * lines, `withRoundLines`), then per unit its cooldown query. Every query is
 * a live one — nothing after the instant is read — and is kept, because the
 * readers walk one window in tenths of a second.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";

import { schoolLockedBy, spellSchoolMask } from "../data/spellSchools";
import { controlRestrictsSpell } from "../utils/controlLifecycle";
import { canonicalSpellId } from "../utils/cooldowns";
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
interface UnitState {
  unit: ICombatUnit;
  cooldown: ReturnType<typeof buildActionCooldown>;
  replay: Replay;
  /** the unit's own successful casts by spell id, in log order */
  casts: Map<string, ICombatUnit["spellCastEvents"]>;
  rows: Map<number, ReturnType<Replay>>;
  /** the instants of every own cast: what can move a running cooldown */
  castMs: number[];
  spans: Map<string, readonly StackSpan[]>;
  /** the buttons (canonical ids) a pet of the unit's pressed this round */
  petPressed: ReadonlySet<string>;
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

function unitState(
  round: StackRound,
  read: RoundRead,
  id: string,
): UnitState | undefined {
  const known = read.units.get(id);
  if (known) return known;
  const unit = read.combat.units[id];
  if (!unit?.info) return undefined;
  const failed = round.streams?.available ? round.streams.castFailed : undefined;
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
    petPressed: new Set(
      (unit.petSpellCastEvents ?? [])
        .filter(
          (c) =>
            !!c.spellId && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
        )
        .map((c) =>
          canonicalSpellId(c.spellId!, logInstantOf(read.combat, c.timestamp)),
        ),
    ),
    foeOpening: foeOpeningProof(read.combat, unit, read.clock),
  };
  read.units.set(id, state);
  return state;
}

function rowsAt(state: UnitState, ms: number) {
  let rows = state.rows.get(ms);
  if (!rows) {
    rows = state.replay(ms, "live");
    state.rows.set(ms, rows);
  }
  return rows;
}

const STATE = {
  supported: "ready",
  restricted: "down",
  unknown: "unknown",
} as const;

export function stackCooldownAt(
  round: StackRound,
  unitId: string,
  spellId: string,
  atMs: number,
  target: string,
): StackAnswer | undefined {
  const read = stackRoundRead(round);
  const state = unitState(round, read, unitId);
  if (!state) return undefined;
  // The gate's own instant is before any row of the round; a reader's slack
  // can also ask just past the round's end.
  const ms = askedMs(read, atMs);
  const key = `${unitId}|${spellId}|${ms}|${target}|${ACTION_STACK_FLAGS.foeOpening}`;
  const kept = read.answers.get(key);
  if (kept) return kept;
  // the row's id is the canonical one for an alias of the same button
  const family = canonicalSpellId(
    spellId,
    logInstantOf(read.combat, read.combat.startTime),
  );
  const row = rowsAt(state, ms).find((x) => x.id === spellId || x.id === family);
  const past = state.casts.get(spellId)?.filter((c) => c.timestamp < ms).at(-1);
  const said = state.cooldown(spellId, ms, row, past, target);
  let answer: StackAnswer = {
    state: STATE[said.state],
    code: said.code ?? "unstated",
    ...(said.state === "restricted" &&
      row?.readyMs != null && { readyMs: row.readyMs }),
  };
  // A button its pet presses (Spell Lock, Singe Magic) leaves no row of the
  // unit's own: the stack models none of its presses, so it has no answer.
  if (state.petPressed.has(family)) answer = { state: "unknown", code: "pet-press" };
  if (answer.state === "unknown" && ACTION_STACK_FLAGS.foeOpening) {
    const code = state.foeOpening(spellId, ms);
    if (code) answer = { state: "ready", code };
  }
  read.answers.set(key, answer);
  return answer;
}

/** While a button is down or unknown the stack is asked at least this often:
 * a give-back earned by something other than a cast is dated this closely
 * before the bisection. */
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
  const at = (ms: number) =>
    stackCooldownAt(round, unitId, spellId, ms, unitId)!;
  const family = canonicalSpellId(
    spellId,
    logInstantOf(read.combat, read.combat.startTime),
  );
  const presses = new Set(state.casts.get(spellId)?.map((c) => c.timestamp));
  const out: StackSpan[] = [];
  let ms = read.combat.startTime + 1;
  let now = at(ms);
  out.push({ fromMs: read.combat.startTime, ...now });
  while (ms < read.endMs) {
    // a ready button stays so until something is cast; a waiting one may come
    // back when the model says, or sooner
    const nextCast =
      state.castMs.find(
        (c) => c > ms && (now.state === "ready" || presses.has(c)),
      ) ?? read.endMs;
    const due =
      now.state === "ready"
        ? undefined
        : rowsAt(state, ms).find((x) => x.id === spellId || x.id === family)
            ?.readyMs;
    let next = Math.min(
      nextCast + 1,
      read.endMs,
      now.state === "ready" ? Infinity : ms + SPAN_STEP_MS,
      due != null && due > ms ? Math.ceil(due) : Infinity,
    );
    if (next <= ms) next = ms + 1;
    const then = at(next);
    const press = presses.has(next - 1) ? next - 1 : undefined;
    if (then.state !== now.state || press !== undefined) {
      let edge = press ?? next;
      if (press === undefined) {
        let lo = ms;
        while (edge - lo > SPAN_EDGE_MS) {
          const mid = Math.round((lo + edge) / 2);
          if (at(mid).state === then.state) edge = mid;
          else lo = mid;
        }
      }
      out.push({
        fromMs: edge,
        ...then,
        ...(press !== undefined && { afterPress: true as const }),
      });
    }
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
 * two of them is asked once. Read in review: the ledger's intervals close at
 * the logged removal too, and the live reading drops a control at its official
 * length, some milliseconds before that row.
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
      on = c.at(ms, "review");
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
  const ms = askedMs(read, atMs);
  const said = gcd.atRelease(spellId, ms, read.clock(ms), () => {
    stackControlSpans(round, unitId, spellId, false);
    const { at } = controls.get(state)!;
    const held = (t: number) =>
      at(t, "live").controls.filter(
        (c) => controlRestrictsSpell(c.id, state.unit, spellId, false) === true,
      );
    const still = new Set(held(ms).map((c) => c.fromLine));
    return held(ms - 1).filter((c) => !still.has(c.fromLine));
  });
  return { state: STATE[said.state], code: said.code };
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
