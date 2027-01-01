/**
 * Press opportunities — the seconds before a teammate's lethal hit, cut into
 * stretches by one question: could the owner have pressed this external for
 * them at that instant, and would it have been an added press or one in the
 * place of what they pressed.
 *
 * User rulings 2026-12-26 (question 10 C, question 18 B): a free gap is not
 * time the hands were free — a press the owner made holds the global
 * cooldown, so an external that shares it would have been pressed IN ITS
 * PLACE; every real chance in the window is listed, the early ones too;
 * what the log cannot show stays unknown. Nothing here decides a candidate:
 * the `external-unused` gate (`givableExternalsAtDeath`) keeps its own free
 * gap, and this list reads the gate's own restrictions
 * (`externalCoversBeforeDeath`) so the two cannot disagree about them.
 *
 * The states, in the order they are asked:
 *  1. a restriction covers the instant (control, cost, reach, cooldown, a
 *     lockout debuff on the target, a save that does not cover what was
 *     hitting them) → `notFeasible`, with every reason;
 *  2. the owner's own hands: a cast bar running, the global cooldown of a
 *     press — at least `GCD_FLOOR_MS`, at most `INTENT_GUARD_GCD_S`, the log
 *     does not say where in between → `noAddedPress` / `unknown`;
 *  3. a reading the list could not take there (no position sample, a target
 *     restriction whose rows the log does not order) → `unknown`;
 *  4. none of those → `gap`: a COMPUTED gap, not a showing that a press
 *     would have come in time.
 *
 * The lethal hit ends the list: nothing at or after it is a chance to save
 * this death, and nothing after it changes a stretch before it.
 */
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { OFF_GCD_SPELL_IDS, ON_GCD_SPELL_IDS } from "../data/offGcdGenerated";
import { getEnglishSpellName } from "../data/spellEffectData";
import { castBarOutcomesOf, JUKE_LOOKBACK_MS } from "../utils/castBarOutcomes";
import { ownerCastBarOutcomes } from "../utils/castCancels";
import { isButtonPress } from "../utils/castCommitSpans";
import { noPressForUnit } from "../utils/castPress";
import { isGhostAtRenderSecondOf, isStasisReplayCast } from "../utils/combatStates";
import {
  DIVINE_SHIELD_SPELL_ID,
  forbearanceBlocks,
  gridHpSample,
  hpAtPress,
  hpTroughInWindow,
  HYPOTHERMIA_GATED_IDS,
  isDeadAtRenderSecond,
  PRESS_EFFECT_LEAD_MS,
  rendersOnCaster,
} from "../utils/cooldowns";
import { documentRecordsAttackSpell } from "../utils/incomingPressure";
import { foldSamePressRows, GCD_FLOOR_MS } from "../utils/pressRow";
import type { RawStreams } from "../utils/rawStreams";
import { fmtTime } from "../utils/renderGrid";
import { buildRosterSides } from "../utils/rosterSide";
import { deathTeardownWindowsMs } from "../utils/unitDeath";
import { saveCoversPressureOn } from "./candidates/cooldownTiming";
import type { ExternalCoverReason } from "./candidates/death";
import { INTENT_GUARD_GCD_S } from "./candidates/shared";
import { DMG_WINDOW_MS } from "./crisisDecisionPoints";
import type { DecisionEvidence, DecisionObservation } from "./decisionEvidence";
import type { ExternalStretch } from "./externalStretch";
import { lockoutAtPress } from "./saveAllocationDecisions";
import type { CandidateEvent } from "./types";

/** Whether a spell shares the global cooldown, as the generated tables say;
 * `unknown` = in neither table. */
export type GcdClass = "on" | "off" | "unknown";

/** A reason a restriction gives: the gate's four, and the two target
 * restrictions the gate reads at the death only (`pressable`), re-read here
 * at each instant. */
export type PressRestriction = ExternalCoverReason | "targetLockout" | "school";

export interface IOwnPress {
  /** seconds since the round's start: the press's row, or the cast bar's start */
  atS: number;
  spellId: string;
  gcd: GcdClass;
  /** a cast bar: when it ended, or `null` when no row says — then it is
   * unknown until the owner's next press, or `latestEndS` (the cast-bar cap)
   * when that comes first */
  bar?: { endS: number | null; latestEndS?: number };
  /** the target restriction read at this press's own row, where the caller
   * could read it by line order; it stands in for the sampled spans at this
   * instant */
  targetAtPress?: "ok" | "blocked" | "unknown";
}

export interface IPressOpportunityInput {
  /** the list's start (the death row − 10 s) and its end, the lethal hit */
  fromS: number;
  lethalS: number;
  externalGcd: GcdClass;
  covers: ReadonlyArray<{ fromS: number; toS: number; reason: PressRestriction }>;
  /** stretches where a reading could not be taken */
  notRead: ReadonlyArray<{ fromS: number; toS: number; what: "reach" | "target" }>;
  /** the owner's presses and cast-bar starts, any order; those before
   * `fromS` whose global cooldown or bar reaches into the window included */
  presses: readonly IOwnPress[];
}

export type PressWindowState =
  | { kind: "gap" }
  | { kind: "notFeasible"; reasons: PressRestriction[] }
  | { kind: "noAddedPress"; why: "gcd" | "castBar"; spellId: string; pressS: number }
  | {
      kind: "unknown";
      why:
        | "gcd"
        | "pressGcdClass"
        | "externalGcdClass"
        | "castBarEnd"
        | "castBarOffGcd"
        | "reach"
        | "target";
      spellId?: string;
      pressS?: number;
    };

export interface IPressSegment {
  fromS: number;
  toS: number;
  state: PressWindowState;
}

/** What pressing the external at one of the owner's own presses would have
 * been. `exchange`: in that press's place. `notNeeded`: beside it — the
 * global cooldown asks for no exchange (it says nothing else). */
export interface IPressExchange {
  atS: number;
  spellId: string;
  verdict: "exchange" | "notNeeded" | "notFeasible" | "unknown";
  reasons: PressRestriction[];
}

const REASON_ORDER: PressRestriction[] = [
  "blocked",
  "cost",
  "reach",
  "cooldown",
  "targetLockout",
  "school",
];
const ms = (s: number) => Math.round(s * 1000);

export function pressOpportunities(input: IPressOpportunityInput): {
  segments: IPressSegment[];
  exchanges: IPressExchange[];
} {
  const from = ms(input.fromS);
  const lethal = ms(input.lethalS);
  if (!(lethal > from)) return { segments: [], exchanges: [] };
  const floor = GCD_FLOOR_MS;
  const cap = ms(INTENT_GUARD_GCD_S);
  const covers = input.covers.map((c) => ({ from: ms(c.fromS), to: ms(c.toS), reason: c.reason }));
  const notRead = input.notRead.map((n) => ({ from: ms(n.fromS), to: ms(n.toS), what: n.what }));
  // only what began before the lethal hit: nothing after it is read
  const presses = input.presses
    .map((p) => ({
      ...p,
      at: ms(p.atS),
      end: p.bar ? (p.bar.endS === null ? null : ms(p.bar.endS)) : undefined,
      latest: p.bar?.endS === null && p.bar.latestEndS !== undefined ? ms(p.bar.latestEndS) : undefined,
    }))
    .filter((p) => p.at < lethal)
    .sort((a, b) => a.at - b.at || a.spellId.localeCompare(b.spellId));

  const reasonsAt = (t: number, only?: (r: PressRestriction) => boolean): PressRestriction[] => {
    const set = new Set(
      covers.filter((c) => t >= c.from && t < c.to && (only?.(c.reason) ?? true)).map((c) => c.reason),
    );
    return REASON_ORDER.filter((r) => set.has(r));
  };
  const notReadAt = (t: number, only?: "reach" | "target") =>
    notRead.find((n) => t >= n.from && t < n.to && (only === undefined || n.what === only));

  /** What the owner's own presses leave of the hands at `t`. Each press
   * holds the hands on its own account — its cast bar, then its global
   * cooldown — and no later press takes that away (codex round 1 #1, round 2
   * #3): of the holds still running at `t`, one that is certain (a bar known
   * to run, the global cooldown's floor) stands before one that is not read,
   * and among equals the latest press's. */
  const handsAt = (t: number): PressWindowState | null => {
    let sure: PressWindowState | null = null;
    let unread: PressWindowState | null = null;
    const hold = (h: PressWindowState) => {
      if (h.kind === "noAddedPress") sure = h;
      else unread = h;
    };
    for (const p of presses) {
      if (p.at > t) break;
      const pressS = p.at / 1000;
      // no row ends the bar: it is unread up to `latest` — its cap, or the
      // instant the shared reader shows it superseded at; which later row
      // can end a bar is that reader's to say, not this one's (codex round
      // 3 #3). Past it the press still holds its global cooldown, read from
      // its start like any other's (round 3 #2).
      if (p.end === null && (p.latest === undefined || t < p.latest)) {
        hold({ kind: "unknown", why: "castBarEnd", spellId: p.spellId, pressS });
        continue;
      }
      if (p.end !== undefined && p.end !== null && t < p.end) {
        hold(
          input.externalGcd === "off"
            ? { kind: "unknown", why: "castBarOffGcd", spellId: p.spellId, pressS }
            : { kind: "noAddedPress", why: "castBar", spellId: p.spellId, pressS },
        );
        continue;
      }
      // from here the press holds the hands by its global cooldown alone
      if (input.externalGcd === "off" || p.gcd === "off" || t >= p.at + cap) continue;
      if (input.externalGcd === "unknown")
        hold({ kind: "unknown", why: "externalGcdClass", spellId: p.spellId, pressS });
      else if (p.gcd === "unknown") hold({ kind: "unknown", why: "pressGcdClass", spellId: p.spellId, pressS });
      else if (t < p.at + floor) hold({ kind: "noAddedPress", why: "gcd", spellId: p.spellId, pressS });
      else hold({ kind: "unknown", why: "gcd", spellId: p.spellId, pressS });
    }
    return sure ?? unread;
  };
  const stateAt = (t: number): PressWindowState => {
    const reasons = reasonsAt(t);
    if (reasons.length) return { kind: "notFeasible", reasons };
    const hands = handsAt(t);
    if (hands) return hands;
    const unread = notReadAt(t);
    if (unread) return { kind: "unknown", why: unread.what };
    return { kind: "gap" };
  };

  const cuts = new Set<number>([from, lethal]);
  const cut = (t: number) => {
    if (t > from && t < lethal) cuts.add(t);
  };
  for (const c of covers) {
    cut(c.from);
    cut(c.to);
  }
  for (const n of notRead) {
    cut(n.from);
    cut(n.to);
  }
  for (const p of presses) {
    cut(p.at);
    if (p.end !== undefined && p.end !== null) cut(p.end);
    if (p.latest !== undefined) cut(p.latest);
    cut(p.at + floor);
    cut(p.at + cap);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const segments: IPressSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    // cuts are whole milliseconds, so `a` itself is inside [a, b)
    const state = stateAt(a);
    const last = segments[segments.length - 1];
    if (last && JSON.stringify(last.state) === JSON.stringify(state)) last.toS = b / 1000;
    else segments.push({ fromS: a / 1000, toS: b / 1000, state });
  }

  const exchanges: IPressExchange[] = [];
  for (const p of presses) {
    if (p.at < from) continue;
    // a press that holds no global cooldown and no cast bar is in nothing's way
    if (p.end === undefined && p.gcd === "off") continue;
    const reasons = reasonsAt(
      p.at,
      p.targetAtPress === undefined ? undefined : (r) => r !== "targetLockout",
    );
    if (p.targetAtPress === "blocked") reasons.push("targetLockout");
    const ordered = REASON_ORDER.filter((r) => reasons.includes(r));
    const unread =
      p.targetAtPress === "unknown" ||
      !!notReadAt(p.at, "reach") ||
      (p.targetAtPress === undefined && !!notReadAt(p.at, "target"));
    const verdict: IPressExchange["verdict"] = ordered.length
      ? "notFeasible"
      : unread
        ? "unknown"
        : input.externalGcd === "off"
          ? "notNeeded"
          : input.externalGcd === "unknown" || (p.gcd === "unknown" && p.end === undefined)
            ? "unknown"
            : "exchange";
    exchanges.push({ atS: p.at / 1000, spellId: p.spellId, verdict, reasons: ordered });
  }
  return { segments, exchanges };
}

// ---------------------------------------------------------------------------
// The note beside an `external-unused` event.

export const PRESS_OPPORTUNITIES = "Press opportunities — ";
/** How finely the two target restrictions are sampled before their change
 * points are narrowed to the millisecond (the ledger's cooldown reading
 * steps by the same 0.1 s, `externalNotReadySpans`). */
const TARGET_SAMPLE_MS = 100;

export type PressOpportunityEvidence = Extract<DecisionEvidence, { kind: "pressOpportunities" }>;

// whole milliseconds first: the note and the evidence print one value
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const seconds = (x: number) => round3(x).toFixed(3).replace(/\.?0+$/, "") + "s";
/** A unit's or the external's name inside the note: quoted, a backtick of
 * its own doubled (`saveAllocationDecisions`' `q`), so the reader takes no
 * name's own characters for the note's structure (codex round 2 #7). */
const tick = (name: string) => "`" + name.replace(/`/g, "``") + "`";
const untick = (quoted: string) => quoted.slice(1, -1).replace(/``/g, "`");
const trusted = (line: unknown): line is number =>
  typeof line === "number" && Number.isInteger(line) && line >= 0;
const gcdOf = (spellId: string): GcdClass =>
  ON_GCD_SPELL_IDS.has(spellId) ? "on" : OFF_GCD_SPELL_IDS.has(spellId) ? "off" : "unknown";

/** The stretches of `[fromMs, toMs)` a state holds, for a state that is a
 * function of the millisecond. It is read at every `changePoints`
 * millisecond inside the window — the caller passes each instant a row can
 * change it at — and every `TARGET_SAMPLE_MS` besides, for a change no row
 * marks (a debuff running out); a change between two readings is narrowed
 * to its millisecond. Codex round 1 #2: on the 0.1 s grid alone a state
 * that changed and changed back between two samples was never seen. */
function stateSpans<T extends string>(
  fromMs: number,
  toMs: number,
  at: (ms: number) => T,
  changePoints: readonly number[] = [],
): Array<{ fromMs: number; toMs: number; state: T }> {
  const stops = new Set<number>([toMs - 1]);
  for (let t = fromMs + TARGET_SAMPLE_MS; t < toMs - 1; t += TARGET_SAMPLE_MS) stops.add(t);
  for (const t of changePoints) if (t > fromMs && t < toMs) stops.add(Math.round(t));
  const out: Array<{ fromMs: number; toMs: number; state: T }> = [];
  let open = fromMs;
  let state = at(fromMs);
  let prev = fromMs;
  for (const t of [...stops].sort((a, b) => a - b)) {
    if (t <= prev) continue;
    let now = at(t);
    while (now !== state) {
      // first millisecond of (prev, t] whose state is not `state`
      let lo = prev;
      let hi = t;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (at(mid) === state) lo = mid;
        else hi = mid;
      }
      out.push({ fromMs: open, toMs: hi, state });
      open = hi;
      state = at(hi);
      prev = hi;
      now = at(t);
    }
    prev = t;
  }
  out.push({ fromMs: open, toMs, state });
  return out;
}

/**
 * The press-opportunity note of each `external-unused` event of `owner`
 * (user rulings 2026-12-26, questions 10 C and 18 B): the 10 s before the
 * death, up to the lethal hit, cut by `pressOpportunities`.
 *
 * What it reads, each from the reading that already owns the fact:
 *  - control, cost, reach, cooldown: the gate's own, over the wider window
 *    (`ExternalStretch.wide`, `externalPressWindowOf`);
 *  - the two target restrictions the gate reads at the death (`pressable`),
 *    re-read at each instant: the lockout debuff on the unit the button
 *    lands on (`lockoutAtPress`, from the rows before that instant — a
 *    reading whose rows the log does not order is `unknown`), and whether
 *    the save covers what was hitting the victim (`saveCoversPressureOn`);
 *  - the owner's cast bars (`ownerCastBarOutcomes`) and button presses, with
 *    whether each holds the global cooldown (`ON_GCD_SPELL_IDS`);
 *  - HP: at a press the HP at the press (`hpAtPress`, both units); at a
 *    computed gap's start the latest `[STATE]` tick sampled no later than
 *    it, and the victim's true minimum inside the gap (`hpTroughInWindow`),
 *    printed apart — what was on screen then, and what came after;
 *  - a given-up instant heal: the press's own direct heal rows by the
 *    existing pairing (`PRESS_EFFECT_LEAD_MS` before its cast row), only
 *    where one press can own them and every amount is there.
 *
 * It decides nothing: no candidate, no `freeGapS`, no threshold.
 */
export function pressOpportunityDecisions(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  events: readonly CandidateEvent[],
  stretches: readonly ExternalStretch[],
  raw?: RawStreams,
): DecisionObservation[] {
  const start = combat.startTime;
  const units = Object.values(combat.units ?? {});
  const notes: DecisionObservation[] = [];
  for (const event of events) {
    if (event.type !== "external-unused") continue;
    const stretch = stretches.find((x) => x.eventId === event.id);
    const wide = stretch?.wide;
    if (!stretch || !wide || wide.ownerId !== owner.id) continue;
    const victim = units.find((u) => u.id === wide.victimId);
    if (!victim) continue;
    const spellId = stretch.spellId;
    const external = getEnglishSpellName(spellId, stretch.spellName);
    const deathMs = Math.round(start + stretch.deathT * 1000);
    const lethalMs =
      deathTeardownWindowsMs(victim).find((w) => Math.abs(w.deathMs - deathMs) <= 1)?.fromMs ??
      deathMs;
    const fromMs = Math.round(start + wide.fromS * 1000);
    if (!(lethalMs > fromMs)) continue;
    const sec = (ms: number) => (ms - start) / 1000;
    const externalGcd = gcdOf(spellId);

    // --- the two target restrictions, at each instant
    const lockTarget = forbearanceBlocks(owner, spellId)
      ? { unit: spellId === DIVINE_SHIELD_SPELL_ID ? owner : victim, debuff: "forbearance" as const }
      : HYPOTHERMIA_GATED_IDS.has(spellId)
        ? { unit: owner, debuff: "hypothermia" as const }
        : undefined;
    const lockAt = (ms: number, line?: number, lineMax = line) =>
      lockTarget
        ? lockoutAtPress(
            lockTarget.unit,
            units,
            lockTarget.debuff,
            trusted(line) && trusted(lineMax) ? { ms, lineMin: line, lineMax } : { ms },
            start,
          ).state
        : ("off" as const);
    const round = {
      sides: buildRosterSides(units),
      recordsAttackSpell: documentRecordsAttackSpell(units),
    };
    const covers: IPressOpportunityInput["covers"][number][] = [];
    const notRead: IPressOpportunityInput["notRead"][number][] = wide.reachNotRead.map((n) => ({
      ...n,
      what: "reach" as const,
    }));
    if (lockTarget) {
      // a stretch is read after every row of its millisecond (a row there
      // without a trusted line still leaves it unknown); a press is read at
      // its own row below
      // every row that can put the debuff on the unit or take it off: its
      // aura rows, and the casts onto it or by it (`lockoutAtPress` reads a
      // gated save's own cast row as an application)
      const lockRowsMs = [
        ...(lockTarget.unit.auraEvents ?? []).map((a) => a.logLine.timestamp),
        ...units.flatMap((u) =>
          (u.spellCastEvents ?? [])
            .filter((c) => c.destUnitId === lockTarget.unit.id || c.srcUnitId === lockTarget.unit.id)
            .map((c) => c.logLine.timestamp),
        ),
      ];
      for (const x of stateSpans(
        fromMs,
        lethalMs,
        (ms) => lockAt(ms, Number.MAX_SAFE_INTEGER),
        lockRowsMs.flatMap((t) => {
          // …and the instant a run a row opens would end by its own length,
          // which no row marks (codex round 2 #4: a run that ran out and was
          // put back on between two readings)
          const after = lockoutAtPress(
            lockTarget.unit,
            units,
            lockTarget.debuff,
            { ms: t + 1, lineMin: Number.MAX_SAFE_INTEGER, lineMax: Number.MAX_SAFE_INTEGER },
            start,
          );
          const until = after.state === "on" ? Math.round(start + after.untilS * 1000) : undefined;
          return [t - 1, t, t + 1, ...(until === undefined ? [] : [until - 1, until, until + 1])];
        }),
      )) {
        if (x.state === "on")
          covers.push({ fromS: sec(x.fromMs), toS: sec(x.toMs), reason: "targetLockout" });
        if (x.state === "unknown")
          notRead.push({ fromS: sec(x.fromMs), toS: sec(x.toMs), what: "target" });
      }
    }
    // a damage row changes what the 2 s before an instant hold twice: when it
    // lands and when it leaves that lookback
    // (`incomingPressureBySchool` reads landed and absorbed hits alike —
    // codex round 2 #1)
    const hitsMs = [...(victim.damageIn ?? []), ...(victim.absorbsIn ?? [])].map((d) =>
      Math.round(d.logLine.timestamp),
    );
    for (const x of stateSpans(
      fromMs,
      lethalMs,
      (ms) => (saveCoversPressureOn(spellId, victim, ms, round) ? "covers" : "not"),
      hitsMs.flatMap((t) => [t - 1, t, t + 1, t + DMG_WINDOW_MS, t + DMG_WINDOW_MS + 1]),
    ))
      if (x.state === "not")
        covers.push({ fromS: sec(x.fromMs), toS: sec(x.toMs), reason: "school" });

    // --- the owner's hands: cast bars and button presses
    const capMs = JUKE_LOOKBACK_MS;
    const enemies = units.filter((u) => u.info && u.reaction !== owner.reaction);
    const outcomes =
      ownerCastBarOutcomes({ owner, startMs: start, rawStreams: raw, enemies, allUnits: units }) ??
      castBarOutcomesOf({ unit: owner, startMs: start, failed: [] });
    const completions = new Set<string>();
    /** `line`: the press's one row. `lineMax`: the last of several rows of
     * one press in its millisecond (then `line` is the first, and nothing is
     * read off a single row of it) */
    type Row = IOwnPress & { ms: number; spell: string; target?: string; line?: number; lineMax?: number; multiRow?: true; bar?: IOwnPress["bar"] };
    const rows: Row[] = [];
    for (const b of outcomes) {
      const at = Math.round(start + b.t * 1000);
      if (b.end.kind === "completed") completions.add(`${b.id}|${Math.round(start + b.end.atS * 1000)}`);
      if (at >= lethalMs || at < fromMs - capMs - INTENT_GUARD_GCD_S * 1000) continue;
      // how the bar ended, by a row of its own. A bar a later press
      // superseded has no such row: that press only bounds it (in
      // `pressOpportunities`), it does not show the bar ran until then
      // (codex round 1 #3). An ending logged after the lethal hit is still
      // the bar's own end — the bar was running at the hit — and is read.
      const endS = b.end.kind === "none" ? null : b.end.atS;
      rows.push({
        atS: b.t,
        ms: at,
        spellId: b.id,
        spell: getEnglishSpellName(b.id, b.name),
        gcd: gcdOf(b.id),
        // with no end row the bar had ended by its cap — or by the instant
        // the shared reader shows it superseded at, when that is earlier
        // (`castBarOutcomesOf`; codex round 2 #3)
        bar:
          endS === null
            ? {
                endS,
                latestEndS: Math.min(
                  b.t + capMs / 1000,
                  b.end.kind === "none" ? (b.end.superseded?.atS ?? Infinity) : Infinity,
                ),
              }
            : { endS },
        ...(trusted(b.line) ? { line: b.line } : {}),
      });
    }
    const ownRows = (owner.spellCastEvents ?? []).filter(
      (c) => !isStasisReplayCast(owner, c.spellId, c.logLine.timestamp, c.logLine.lineIndex),
    );
    const noPress = noPressForUnit(owner, ownRows);
    const successes = ownRows.filter(
      (c) =>
        c.srcUnitId === owner.id &&
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!c.spellId &&
        isButtonPress(c.spellId) &&
        !noPress(c),
    );
    // one press can log several SUCCESS rows (`foldSamePressRows`): one
    // entry, and its rows' whole line span for what is read against it
    // (codex round 1 #4: two rows of one press read apart gave it two
    // verdicts)
    // a cast bar's own completion is that bar, not a second press — taken
    // out before the fold, which would otherwise fold a later instant press
    // of the spell into the completion and lose it (codex round 2 #2)
    // …together with the rows that write the completion again, each inside
    // the log's own jitter of the one before it (`foldSamePressRows`' rule;
    // codex round 3 #1: a duplicate 10 ms on became a press of its own)
    const completionRows = new Set<(typeof successes)[number]>();
    const lastCompletionMs = new Map<string, number>();
    for (const c of [...successes].sort((a, b) => a.logLine.timestamp - b.logLine.timestamp)) {
      const t = c.logLine.timestamp;
      const last = lastCompletionMs.get(c.spellId!);
      if (
        completions.has(`${c.spellId}|${Math.round(t)}`) ||
        (last !== undefined && t - last < PRESS_EFFECT_LEAD_MS)
      ) {
        completionRows.add(c);
        lastCompletionMs.set(c.spellId!, t);
      }
    }
    const pressRows = successes.filter((c) => !completionRows.has(c));
    const kept = foldSamePressRows(pressRows);
    const keptSet = new Set(kept);
    /** the kept rows a later row of the same press was folded into: the
     * fold keeps a press's first row, so a dropped row belongs to the last
     * kept row of its spell before it */
    const foldedInto = new Set<(typeof kept)[number]>();
    const lastKept = new Map<string, (typeof kept)[number]>();
    for (const c of [...pressRows].sort((a, b) => a.logLine.timestamp - b.logLine.timestamp)) {
      if (keptSet.has(c)) lastKept.set(c.spellId!, c);
      else {
        const into = lastKept.get(c.spellId!);
        if (into) foldedInto.add(into);
      }
    }
    for (const c of kept) {
      const at = Math.round(c.logLine.timestamp);
      if (at >= lethalMs || at < fromMs - INTENT_GUARD_GCD_S * 1000) continue;
      const dest = rendersOnCaster(c.spellId!) ? undefined : units.find((u) => u.id === c.destUnitId);
      const lines = pressRows
        .filter((x) => x.spellId === c.spellId && Math.round(x.logLine.timestamp) === at)
        .map((x) => x.logLine.lineIndex);
      const span = lines.every(trusted)
        ? lines.length === 1
          ? { line: lines[0] }
          : { line: Math.min(...lines), lineMax: Math.max(...lines) }
        : {};
      rows.push({
        atS: sec(at),
        ms: at,
        spellId: c.spellId!,
        spell: getEnglishSpellName(c.spellId!, c.spellName ?? ""),
        gcd: gcdOf(c.spellId!),
        ...(dest?.info ? { target: dest.name } : {}),
        ...span,
        ...(foldedInto.has(c) ? { multiRow: true as const } : {}),
      });
    }
    for (const r of rows)
      if (lockTarget && r.ms >= fromMs) {
        const state = lockAt(r.ms, r.line, r.lineMax ?? r.line);
        r.targetAtPress = state === "on" ? "blocked" : state === "off" ? "ok" : "unknown";
      }

    const [read, elsewise] = [wide.covers, wide.coversElse].map(
      (gate) =>
        gate &&
        pressOpportunities({
          fromS: wide.fromS,
          lethalS: sec(lethalMs),
          externalGcd,
          covers: [...gate, ...covers],
          notRead,
          presses: rows,
        }),
    ) as [ReturnType<typeof pressOpportunities>, ReturnType<typeof pressOpportunities>?];
    if (elsewise) {
      const inBoth = <T,>(xs: T[], ys: T[]) =>
        xs.filter((x) => ys.some((y) => JSON.stringify(x) === JSON.stringify(y)));
      read.segments = inBoth(read.segments, elsewise.segments);
      read.exchanges = inBoth(read.exchanges, elsewise.exchanges);
    }
    if (!read.segments.length) continue;

    // --- HP beside each stretch and press
    const tickAt = (unit: ICombatUnit, atMs: number) => {
      for (let s = Math.floor(sec(atMs)), i = 0; i < 3 && s >= 0; i++, s--) {
        // a second the timeline prints `dead` or `ghost` for has no number
        // to cite (`emitStateEntries`; codex round 1 #6)
        if (isDeadAtRenderSecond(unit, start, s) || isGhostAtRenderSecondOf(unit, start, s)) continue;
        const g = gridHpSample(unit, start + s * 1000);
        if (g && g.sampleMs <= atMs) return { pct: g.pct, tickS: s };
      }
      return undefined;
    };
    const segments: PressOpportunityEvidence["segments"] = read.segments.map((x) => {
      const state = x.state;
      const aMs = Math.round(start + x.fromS * 1000);
      const bMs = Math.round(start + x.toS * 1000);
      const low =
        state.kind === "gap"
          ? hpTroughInWindow(victim, start, Math.floor(sec(aMs)), Math.floor(sec(bMs - 1)), undefined, {
              fromMs: aMs,
              toMs: bMs - 1,
            })
          : null;
      const recipientTick = state.kind === "gap" ? tickAt(victim, aMs) : undefined;
      const unitTick = state.kind === "gap" ? tickAt(owner, aMs) : undefined;
      const pressSpell =
        "spellId" in state && state.spellId !== undefined
          ? rows.find((r) => r.spellId === state.spellId && Math.round(r.atS * 1000) === Math.round((state.pressS ?? NaN) * 1000))?.spell
          : undefined;
      return {
        fromS: round3(x.fromS),
        toS: round3(x.toS),
        state: state.kind,
        ...("why" in state ? { why: state.why } : {}),
        ...(state.kind === "notFeasible" ? { reasons: state.reasons } : {}),
        ...(pressSpell !== undefined && "pressS" in state && state.pressS !== undefined
          ? { spell: pressSpell, pressS: round3(state.pressS) }
          : {}),
        ...(recipientTick ? { recipientTick } : {}),
        ...(unitTick ? { unitTick } : {}),
        ...(low ? { recipientLow: { pct: low.pct, atS: round3(sec(low.atMs)) } } : {}),
      };
    });
    const presses: PressOpportunityEvidence["presses"] = read.exchanges.map((x) => {
      const row = rows.find((r) => r.spellId === x.spellId && Math.round(r.atS * 1000) === Math.round(x.atS * 1000))!;
      // A cast bar's start has no SUCCESS row for `hpAtPress` to cut at, so
      // it reads the last sample before the start's millisecond. That is the
      // HP at the start unless a reading of that millisecond is logged
      // before the start row: on the victim the start row's line is then the
      // cut (`pressLineIndex`); where no cut is to be had — the owner's own
      // reading, a start row or a sample without a trusted line — the HP is
      // left out (codex round 1 #5)
      const startLine = row.bar && trusted(row.line) ? row.line : undefined;
      const readBeforeStartRow = (u: ICombatUnit) =>
        (u.advancedActions ?? []).some(
          (a) =>
            a.advancedActorId === u.id &&
            Math.round(a.logLine.timestamp) === row.ms &&
            !(startLine !== undefined && trusted(a.logLine.lineIndex) && a.logLine.lineIndex > startLine),
        );
      const unitHp =
        row.bar && readBeforeStartRow(owner)
          ? null
          : hpAtPress(owner, row.ms, { spellId: row.spellId, srcUnitId: owner.id });
      const recipientHp =
        row.bar && startLine === undefined && readBeforeStartRow(victim)
          ? null
          : hpAtPress(victim, row.ms, {
              spellId: row.spellId,
              srcUnitId: owner.id,
              presser: owner,
              ...(startLine === undefined ? {} : { pressLineIndex: startLine }),
            });
      return {
        atS: round3(x.atS),
        spellId: row.spellId,
        spell: row.spell,
        ...(row.bar ? { bar: true as const } : {}),
        ...(row.target ? { target: row.target } : {}),
        verdict: x.verdict,
        ...(x.reasons.length ? { reasons: x.reasons } : {}),
        ...(recipientHp === null ? {} : { recipientHp }),
        ...(unitHp === null ? {} : { unitHp }),
        ...ownHealGivenUp(owner, units, successes, row, x.verdict, start),
      };
    });

    const evidence: PressOpportunityEvidence = {
      kind: "pressOpportunities",
      spellId,
      spell: external,
      unit: owner.name,
      recipient: victim.name,
      gcd: externalGcd,
      fromS: round3(wide.fromS),
      lethalS: round3(sec(lethalMs)),
      deathS: round3(stretch.deathT),
      ...(wide.reachYd === null ? {} : { reachYd: wide.reachYd }),
      ...(lockTarget
        ? {
            lockout: {
              debuff: lockTarget.debuff === "forbearance" ? ("Forbearance" as const) : ("Hypothermia" as const),
              unit: lockTarget.unit.name,
            },
          }
        : {}),
      segments,
      presses,
    };
    notes.push({ eventId: event.id, note: renderPressOpportunityNote(evidence), evidence: [evidence] });
  }
  return notes;
}

/**
 * The instant heal an exchanged press would have given up: the press's own
 * direct heal rows by the existing pairing — same caster, same spell, not
 * periodic, logged in the `PRESS_EFFECT_LEAD_MS` before its cast row (a row
 * of the cast's own millisecond counts only on a trusted line before the
 * cast row's). Nothing is reported when the pairing is not certain: another
 * cast row of the spell within the lead (a duplicate or an alias — two
 * presses could own the rows), a row of the press's millisecond the log
 * does not order, a row without its amount. A cost the log shows of this
 * press — not its whole worth, and no term of a subtraction.
 */
function ownHealGivenUp(
  owner: ICombatUnit,
  units: readonly ICombatUnit[],
  successes: readonly ICombatUnit["spellCastEvents"][number][],
  row: { ms: number; spellId: string; line?: number; lineMax?: number; multiRow?: true; bar?: unknown },
  verdict: IPressExchange["verdict"],
  startMs: number,
): { heal?: { hp: number; atS: number; recipient: string } } {
  if (verdict !== "exchange" || row.bar || !trusted(row.line) || row.lineMax !== undefined || row.multiRow) return {};
  const mine = successes.filter(
    (c) => c.spellId === row.spellId && Math.abs(Math.round(c.logLine.timestamp) - row.ms) <= PRESS_EFFECT_LEAD_MS,
  );
  if (mine.length !== 1) return {};
  const found: { hp: number; ms: number; recipient: string }[] = [];
  for (const u of units) {
    for (const h of u.healIn ?? []) {
      const ts = Math.round(h.logLine.timestamp);
      if (
        h.srcUnitId !== owner.id ||
        h.spellId !== row.spellId ||
        h.logLine.event !== LogEvent.SPELL_HEAL ||
        ts > row.ms ||
        ts < row.ms - PRESS_EFFECT_LEAD_MS
      )
        continue;
      if (ts === row.ms) {
        // after the cast row: not this pairing; unordered: not certain
        if (!trusted(h.logLine.lineIndex)) return {};
        // the cast row's own line orders nothing (codex round 1 #7)
        if (h.logLine.lineIndex === row.line) return {};
        if (h.logLine.lineIndex > row.line) continue;
      }
      const hp = (h as { effectiveAmount?: unknown }).effectiveAmount;
      if (typeof hp !== "number" || !Number.isFinite(hp)) return {};
      found.push({ hp, ms: ts, recipient: u.name });
    }
  }
  if (!found.length || new Set(found.map((f) => f.recipient)).size !== 1) return {};
  return {
    heal: {
      hp: Math.round(found.reduce((n, f) => n + f.hp, 0)),
      atS: round3((Math.min(...found.map((f) => f.ms)) - startMs) / 1000),
      recipient: found[0]!.recipient,
    },
  };
}

const REASON_WORDS = (e: PressOpportunityEvidence, r: PressRestriction): string =>
  r === "blocked"
    ? `${tick(e.unit)} could not press it (control or a lockout)`
    : r === "cost"
      ? `${tick(e.unit)} could not pay for it`
      : r === "reach"
        ? `out of its ${e.reachYd ?? "?"} yd reach by the position samples`
        : r === "cooldown"
          ? "its cooldown not back by the ledger"
          : r === "targetLockout"
            ? `${e.lockout?.debuff ?? "a lockout debuff"} on ${tick(e.lockout?.unit ?? e.recipient)}`
            : `it does not cover most of what was hitting ${tick(e.recipient)} in the 2 s before`;

/** The note, from its evidence alone: one renderer, so the two cannot say
 * different things (`readPressOpportunityNote` reads this grammar back). */
export function renderPressOpportunityNote(e: PressOpportunityEvidence): string {
  const ext = tick(e.spell);
  const O = tick(e.unit);
  const V = tick(e.recipient);
  const floorS = GCD_FLOOR_MS / 1000;
  const reasons = (rs: readonly PressRestriction[] | undefined) =>
    (rs ?? []).map((r) => REASON_WORDS(e, r)).join(" + ");
  const clauses: { t: number; ord: number; text: string }[] = [];
  for (const x of e.segments) {
    const span = `${seconds(x.fromS)}–${seconds(x.toS)} (${seconds(x.toS - x.fromS)})`;
    let body: string;
    if (x.state === "gap") {
      const hp = [
        x.recipientTick
          ? `${V} ${x.recipientTick.pct}% on the ${fmtTime(x.recipientTick.tickS)} tick`
          : `${V} no tick read`,
        x.unitTick ? `${O} ${x.unitTick.pct}% on the ${fmtTime(x.unitTick.tickS)} tick` : `${O} no tick read`,
        // a later instant than the snapshots, and printed apart from them: a
        // low above its tick is neither a contradiction nor a heal
        ...(x.recipientLow
          ? [`and inside the gap ${V} read lowest ${x.recipientLow.pct}% at ${seconds(x.recipientLow.atS)}`]
          : []),
      ];
      // the ticks are the render grid's (CLAUDE.md: a point reading reads the
      // grid), so they are what the HP was some time before the gap opened
      body = `computed gap — [STATE] snapshots from before it, not the HP at its start: ${hp.join(", ")}`;
    } else if (x.state === "notFeasible") body = `not feasible — ${reasons(x.reasons)}`;
    else if (x.state === "noAddedPress")
      body =
        x.why === "castBar"
          ? `no added press — ${O} casting ${x.spell}`
          : `no added press — global cooldown of ${x.spell}`;
    else
      body = `unknown — ${
        x.why === "gcd"
          ? `the global cooldown of ${x.spell} runs ${floorS} to ${INTENT_GUARD_GCD_S} s and the log does not say when it ended`
          : x.why === "pressGcdClass"
            ? `whether ${x.spell} holds the global cooldown is not on record`
            : x.why === "externalGcdClass"
              ? `whether ${ext} shares the global cooldown of ${x.spell} is not on record`
              : x.why === "castBarEnd"
                ? `a cast bar of ${x.spell} began at ${seconds(x.pressS ?? NaN)} and no row says when it ended`
                : x.why === "castBarOffGcd"
                  ? `${O} casting ${x.spell} and whether ${ext} can be pressed during a cast bar is not read`
                  : x.why === "reach"
                    ? e.reachYd === undefined
                      ? `no reach is on record for ${ext}`
                      : "no position sample for one of the two so its reach is not read"
                    : `the log does not order the ${e.lockout?.debuff ?? "lockout"} rows on ${tick(e.lockout?.unit ?? e.recipient)} here`
      }`;
    clauses.push({ t: x.fromS, ord: 1, text: `${span} ${body}` });
  }
  for (const p of e.presses) {
    const what = `${seconds(p.atS)} ${O} ${p.bar ? "began casting" : "pressed"} ${p.spell}${p.target ? ` on ${tick(p.target)}` : ""}`;
    const verdict =
      p.verdict === "exchange"
        ? `an exchange: ${ext} here would have been in its place`
        : p.verdict === "notNeeded"
          ? "no exchange needed for the global cooldown"
          : p.verdict === "notFeasible"
            ? `no exchange possible: ${reasons(p.reasons)}`
            : "exchange not read";
    const hp = [
      ...(p.recipientHp === undefined ? [] : [`${V} ${p.recipientHp}%`]),
      ...(p.unitHp === undefined ? [] : [`${O} ${p.unitHp}%`]),
    ];
    const inside = [
      ...(hp.length ? [`${hp.join(" and ")} at the press`] : []),
      ...(p.heal ? [`its own heal of +${p.heal.hp} HP on ${tick(p.heal.recipient)} given up`] : []),
    ];
    clauses.push({
      t: p.atS,
      ord: 0,
      text: `${what} — ${verdict}${inside.length ? ` (${inside.join(", ")})` : ""}`,
    });
  }
  clauses.sort((a, b) => a.t - b.t || a.ord - b.ord);
  const head = `${ext} for ${V} from ${seconds(e.fromS)} to the lethal hit at ${seconds(e.lethalS)} (death row ${seconds(e.deathS)}), by what the log shows of whether ${O} could have pressed it at each moment: a computed gap is time outside every restriction and hand state read here and not a showing that a press would have come in time, an exchange gives up the press it names${
    e.gcd === "off"
      ? `, and ${ext} is off the global cooldown so no press has to be given up for it`
      : e.gcd === "unknown"
        ? `, and whether ${ext} shares the global cooldown is not on record`
        : ""
  }`;
  return `${PRESS_OPPORTUNITIES}${[head, ...clauses.map((c) => c.text), `${seconds(e.lethalS)} the lethal hit`].join("; ")}`;
}

export interface PressOpportunityNoteRead {
  external: string;
  recipient: string;
  /** the unit the note reads the presses of */
  unit: string;
  fromS: number;
  lethalS: number;
  deathS: number;
  segments: Array<{
    fromS: number;
    toS: number;
    lengthS: number;
    state: "gap" | "notFeasible" | "noAddedPress" | "unknown";
    recipientTick?: { pct: number; at: string };
    unitTick?: { pct: number; at: string };
    recipientLow?: { pct: number; atS: number };
  }>;
  presses: Array<{
    atS: number;
    verdict: "exchange" | "notNeeded" | "notFeasible" | "unknown";
    recipientHp?: number;
    unitHp?: number;
    healHp?: number;
  }>;
  tailS?: number;
  malformed: boolean;
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** a number as `seconds` prints one: no sign, no padding, at most three
 * decimals and no trailing zero */
/** `text` cut at each `sep` that stands outside a quoted name (a doubled
 * backtick inside a name toggles twice: still inside). */
function splitOutsideNames(text: string, sep: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let open = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "`") quoted = !quoted;
    else if (!quoted && text.startsWith(sep, i)) {
      parts.push(text.slice(open, i));
      open = i + sep.length;
      i += sep.length - 1;
    }
  }
  parts.push(text.slice(open));
  return parts;
}
const NUM = String.raw`(?:0|[1-9]\d*)(?:\.\d{0,2}[1-9])?`;
const NAME = "`(?:[^`]|``)+`";
/** a spell's name as it is printed bare: never a clause break or a dash */
const SPELL = "[^;—`]+";
const PCT = String.raw`(?:100|[1-9]?\d)`;
const LOCKOUT_NAMES = "Forbearance|Hypothermia";

/** A press-opportunity note read back by its own grammar: the head, each
 * stretch and press clause whole, the closing lethal hit last and once.
 * `undefined` for any other note; `malformed` when anything in it is not
 * what `renderPressOpportunityNote` writes — a clause is read to its end,
 * never by its opening words (codex round 1 #9). The gate
 * (`checkPressOpportunityNote`) reads this. */
export function readPressOpportunityNote(note: string): PressOpportunityNoteRead | undefined {
  if (!note.startsWith(PRESS_OPPORTUNITIES)) return undefined;
  const body = note.slice(PRESS_OPPORTUNITIES.length);
  // a clause opens with its own instant; nothing inside a clause does
  // …and no clause holds a break of its own (`SPELL`): a part with one is
  // not a clause the producer writes
  const parts = splitOutsideNames(body, "; ");
  const head = new RegExp(
    `^(${NAME}) for (${NAME}) from ([\\d.]+)s to the lethal hit at ([\\d.]+)s \\(death row ([\\d.]+)s\\), by what the log shows of whether (${NAME}) could have pressed it at each moment: (.*)$`,
  ).exec(parts[0] ?? "");
  if (!head) return undefined;
  const [external, recipient, unit] = [untick(head[1]!), untick(head[2]!), untick(head[6]!)];
  const ext = reEsc(tick(external));
  const V = reEsc(tick(recipient));
  const O = reEsc(tick(unit));
  const full = (src: string) => new RegExp(`^(?:${src})$`);
  const numOk = (x: string | undefined) => x !== undefined && full(NUM).test(x);
  const out: PressOpportunityNoteRead = {
    external,
    recipient,
    unit,
    fromS: Number(head[3]),
    lethalS: Number(head[4]),
    deathS: Number(head[5]),
    segments: [],
    presses: [],
    malformed:
      ![head[3], head[4], head[5]].every(numOk) ||
      !full(
        `a computed gap is time outside every restriction and hand state read here and not a showing that a press would have come in time, an exchange gives up the press it names(?:, and ${ext} is off the global cooldown so no press has to be given up for it|, and whether ${ext} shares the global cooldown is not on record)?`,
      ).test(head[7]!),
  };
  const REASON = full(
    [
      `${O} could not press it \\(control or a lockout\\)`,
      `${O} could not pay for it`,
      String.raw`out of its (?:\d+(?:\.\d+)?|\?) yd reach by the position samples`,
      "its cooldown not back by the ledger",
      `(?:${LOCKOUT_NAMES}|a lockout debuff) on ${NAME}`,
      `it does not cover most of what was hitting ${V} in the 2 s before`,
    ].join("|"),
  );
  const reasonsOk = (text: string) => splitOutsideNames(text, " + ").every((r) => REASON.test(r));
  const TICK = `(?:(${PCT})% on the (\\d+:[0-5]\\d) tick|no tick read)`;
  const GAP = full(
    `\\[STATE\\] snapshots from before it, not the HP at its start: ${V} ${TICK}, ${O} ${TICK}(?:, and inside the gap ${V} read lowest (${PCT})% at (${NUM})s)?`,
  );
  const NO_ADDED = full(`${O} casting ${SPELL}|global cooldown of ${SPELL}`);
  const UNKNOWN = full(
    [
      `the global cooldown of ${SPELL} runs ${reEsc(String(GCD_FLOOR_MS / 1000))} to ${reEsc(String(INTENT_GUARD_GCD_S))} s and the log does not say when it ended`,
      `whether ${SPELL} holds the global cooldown is not on record`,
      `whether ${ext} shares the global cooldown of ${SPELL} is not on record`,
      `a cast bar of ${SPELL} began at ${NUM}s and no row says when it ended`,
      `${O} casting ${SPELL} and whether ${ext} can be pressed during a cast bar is not read`,
      `no reach is on record for ${ext}`,
      "no position sample for one of the two so its reach is not read",
      `the log does not order the (?:${LOCKOUT_NAMES}|lockout) rows on ${NAME} here`,
    ].join("|"),
  );
  const HP = `(?:${V} (${PCT})%(?: and ${O} (${PCT})%)?|${O} (${PCT})%) at the press`;
  const HEAL = `its own heal of \\+(\\d+) HP on ${NAME} given up`;
  const PRESS = full(
    `(${NUM})s ${O} (?:pressed|began casting) ${SPELL}(?: on ${NAME})? — (an exchange: ${ext} here would have been in its place|no exchange needed for the global cooldown|no exchange possible: (.+?)|exchange not read)(?: \\((?:${HP}|${HEAL}|${HP}, ${HEAL})\\))?`,
  );
  const VERDICTS = [
    ["an exchange: ", "exchange"],
    ["no exchange needed for the global cooldown", "notNeeded"],
    ["no exchange possible: ", "notFeasible"],
    ["exchange not read", "unknown"],
  ] as const;
  const STATES = {
    "computed gap": "gap",
    "not feasible": "notFeasible",
    "no added press": "noAddedPress",
    unknown: "unknown",
  } as const;
  const rest = parts.slice(1);
  rest.forEach((part, k) => {
    const tail = full(`(${NUM})s the lethal hit`).exec(part);
    if (tail) {
      // the closing clause, once and last
      if (out.tailS !== undefined || k !== rest.length - 1) out.malformed = true;
      out.tailS = Number(tail[1]);
      return;
    }
    const seg = full(
      `(${NUM})s–(${NUM})s \\((${NUM})s\\) (computed gap|not feasible|no added press|unknown) — (.+)`,
    ).exec(part);
    if (seg) {
      const state = STATES[seg[4] as keyof typeof STATES];
      const text = seg[5]!;
      const gap = state === "gap" ? GAP.exec(text) : null;
      const ok =
        state === "gap"
          ? !!gap
          : state === "notFeasible"
            ? reasonsOk(text)
            : state === "noAddedPress"
              ? NO_ADDED.test(text)
              : UNKNOWN.test(text);
      if (!ok) out.malformed = true;
      out.segments.push({
        fromS: Number(seg[1]),
        toS: Number(seg[2]),
        lengthS: Number(seg[3]),
        state,
        ...(gap?.[1] !== undefined ? { recipientTick: { pct: Number(gap[1]), at: gap[2]! } } : {}),
        ...(gap?.[3] !== undefined ? { unitTick: { pct: Number(gap[3]), at: gap[4]! } } : {}),
        ...(gap?.[5] !== undefined ? { recipientLow: { pct: Number(gap[5]), atS: Number(gap[6]) } } : {}),
      });
      return;
    }
    const press = PRESS.exec(part);
    const verdict = press && VERDICTS.find(([words]) => press[2]!.startsWith(words));
    if (press && verdict && (press[3] === undefined || reasonsOk(press[3]))) {
      // groups: 4–6 the first HP form, 7 its heal alone, 8–10 and 11 the
      // HP form and the heal together
      const rHp = press[4] ?? press[8];
      const uHp = press[5] ?? press[6] ?? press[9] ?? press[10];
      const heal = press[7] ?? press[11];
      out.presses.push({
        atS: Number(press[1]),
        verdict: verdict[1],
        ...(rHp !== undefined ? { recipientHp: Number(rHp) } : {}),
        ...(uHp !== undefined ? { unitHp: Number(uHp) } : {}),
        ...(heal !== undefined ? { healHp: Number(heal) } : {}),
      });
      return;
    }
    out.malformed = true;
  });
  return out;
}
