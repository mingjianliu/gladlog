/**
 * How a cast bar ended, as far as the log says — the ONE reading of it, for
 * any unit:
 *  - `castCancels.ts`: the log owner's bars (`ownerCastBarOutcomes` — the
 *    cancel ledger of kick-eaten, the timeline's `[CAST STOPPED]` lines);
 *  - `kickAudit.ts`: the bar a kick that interrupted nothing went out at
 *    (JUKED by a fake / hit nothing), and the bar a silencing kick landed on.
 * A leaf module: `castCancels.ts` imports `kickAudit.ts`, so what both read
 * cannot live in either (`castStopEvidence.ts` is the other such leaf). The
 * constants and `castBarStartsOf` moved here with the reading and are
 * re-exported from their first homes.
 *
 * Until 2026-10-11 the kick audit paired a cast start with its end rows
 * itself (same rows, a window of its own: the next start plus the queue
 * tolerance for a SUCCESS and for an interrupt alike), so an interrupt up to
 * 0.4 s into the NEXT bar also ended the bar before it (FT F12).
 */
import type { ICombatUnit } from "@gladlog/parser-compat";

import { NOT_READY_REASONS } from "../analysis/candidates/shared";
import { rowIsPressEndingCast } from "./castCommitSpans";
import { CANCEL_CC_NEAR_S, forcedStopInstantsMs } from "./castStopEvidence";
import { isStasisReplayCast } from "./combatStates";
import type { CastFailedEvent } from "./rawStreams";
import { medianFinite } from "./stats";

/** Spell-queue tolerance: the next cast's SPELL_CAST_START is often logged
 * before this cast's SUCCESS (client-side queuing), so a SUCCESS may follow
 * the next start by this much and still complete THIS cast. Desktop's
 * `castBars.ts` draws the cast bars with the same number (imported through
 * `kickAudit.ts` — one fact, two readers). */
export const CAST_QUEUE_TOLERANCE_MS = 400;
/** How far back before the kick a cancelled enemy cast still counts as the juke bait.
 * Anchored on the cast-bar cap: an uncompleted cast is over within this long
 * (desktop castBars CAST_BAR_MAX_MS renders the same fact — keep equal). */
export const JUKE_LOOKBACK_MS = 4_000;

/** SPELL_CAST_FAILED reasons that mean "the cast bar was interrupted" — the
 * client writes them localized. Every entry was observed in the new-season
 * archive (605 files, 2026-09-25): Interrupted 2,781 · 被打断 322 ·
 * Interrumpido 65 · Interrompu 64 · 방해를 받아 취소되었습니다. 34 ·
 * Unterbrochen 30 · 被打斷 9 · Interrompido 9. */
export const CAST_INTERRUPTED_REASONS: ReadonlySet<string> = new Set([
  "Interrupted",
  "被打断",
  "被打斷",
  "Interrumpido",
  "Interrompu",
  "방해를 받아 취소되었습니다.",
  "Unterbrochen",
  "Interrompido",
]);

export interface CastBarStart {
  id: string;
  name: string;
  /** Seconds since match start. */
  t: number;
  /** The START row's place in the log (`logLine.lineIndex`); absent on
   * documents stored before the parser kept it. */
  line?: number;
}

/**
 * A unit's cast bars begun, in time order: one per SPELL_CAST_START row the
 * parse kept for it. An instant spell writes none; a bar that was later
 * kicked, stopped or refused is still one. The one reading of "a cast was
 * started" behind `ownerCastCancels` (its `hardcasts` and its pairing), CC
 * USE's `cast bar started N×` (context/ccUse.ts) and `castBarOutcomesOf`
 * below.
 */
export function castBarStartsOf(
  unit: Pick<ICombatUnit, "castStartEvents">,
  startMs: number,
): CastBarStart[] {
  return (unit.castStartEvents ?? [])
    .map((e) => ({
      id: e.spellId ?? "",
      name: e.spellName ?? "",
      t: (e.logLine.timestamp - startMs) / 1000,
      ...(typeof e.logLine.lineIndex === "number"
        ? { line: e.logLine.lineIndex }
        : {}),
    }))
    .sort((a, b) => a.t - b.t);
}

/**
 * How one cast bar ended, as far as the log says:
 *  - `completed`: a SPELL_CAST_SUCCESS of the spell. `queued` = that row came
 *    after the NEXT cast bar had begun, within `CAST_QUEUE_TOLERANCE_MS` (the
 *    client queues the next cast and often logs its start first);
 *  - `kicked`: a SPELL_INTERRUPT of the spell on the unit;
 *  - `stopped`: a SPELL_CAST_FAILED with an interruption reason
 *    (`CAST_INTERRUPTED_REASONS`) and no SPELL_INTERRUPT. `near` = what
 *    happened to the unit within `CANCEL_CC_NEAR_S` of it — a control or
 *    silence aura landed (`cc`), an enemy displacement landed (`displaced`),
 *    the unit died (`death`: dying breaks a cast bar, and the client writes
 *    the same "Interrupted" row for it, 14 ms and 24 ms before the UNIT_DIED
 *    row in the two raw samples of FT I11) — or null. With null the log does
 *    not say why: stopping by hand and moving write the same row;
 *  - `refused`: none of the above, and a SPELL_CAST_FAILED of the spell for
 *    any reason but "not ready" (`row` carries the client's own, localized
 *    text);
 *  - `none`: the log has no row of the spell inside the bar's window. For a
 *    unit that did not record the log this is every bar that neither went
 *    off nor was kicked — SPELL_CAST_FAILED is written for the recorder
 *    alone, so `stopped` and `refused` exist for the recorder only.
 *    `superseded` (pipeline T47) = the unit's NEXT cast bar began at `atS`,
 *    inside this bar's cap, and no row of this spell — no SUCCESS (a queued
 *    one included), no SPELL_INTERRUPT, no SPELL_CAST_FAILED of any reason —
 *    sits between the two starts. Or (T148) before any next bar the unit
 *    pressed something a cast bar cannot outlive at `atS`
 *    (`rowIsPressEndingCast`: a button, on the global cooldown or off it,
 *    that does not ride along with a cast — the kick audit's open-bar
 *    reading; 605 raw logs, 46,046 bars that reached their own SUCCESS:
 *    15 SUCCESS rows of another on-GCD spell inside, 13 of them a Stasis
 *    replay) — cf909ac1 r1: Searing Glare begun 23.83, Wind Shear into
 *    nothing 24.69, Judgment out 24.84. The next bar has to be a bar: a START
 *    whose own SUCCESS follows inside `COMPLETED_BAR_MIN_S` (a pet command,
 *    an instant-made cast) supersedes nothing. A bar cannot begin over a running one, so
 *    this one had ended by `atS` with nothing saying how or when: a stop the
 *    client wrote no "Interrupted" row for (the key pressed again through a
 *    stop-casting macro, another cast begun over it — 1d26a991: Searing
 *    Glare begun 28.02 and again 29.14, 0 "Interrupted" rows in a file of
 *    933 failures). `near` is `stopped`'s, asked of the whole stretch from
 *    the bar's start to `atS`: there is no stop instant to hold
 *    `CANCEL_CC_NEAR_S` against. For the recorder that is a stopped bar; for
 *    any other unit a refusal has no row either, so it says only "ended".
 */
/** What landed on the unit within `CANCEL_CC_NEAR_S` of a stop: a control
 * or silence, an enemy displacement or grip, a teammate's pull (T323), its
 * death, the target dropping itself — or nothing (`null`, a cancel). */
export type CastStopNear =
  "cc" | "displaced" | "allyPulled" | "death" | "dodged";

export type CastBarEnd =
  | { kind: "completed"; atS: number; queued?: true }
  | { kind: "kicked"; atS: number }
  | {
      kind: "stopped";
      atS: number;
      near: CastStopNear | null;
    }
  | { kind: "refused"; atS: number; row: CastFailedEvent }
  | {
      kind: "none";
      superseded?: {
        atS: number;
        near: CastStopNear | null;
      };
    };

export interface CastBarOutcome extends CastBarStart {
  end: CastBarEnd;
  /**
   * A SPELL_CAST_FAILED of the spell sits inside the bar BEFORE the row that
   * ended it — a key pressed again while the bar ran ("Not yet recovered"),
   * which is not the bar's end. Both readers take the bar for what its end
   * row says; the flag only records that the earlier row was there.
   */
  earlierFailure: boolean;
  /**
   * T373: a SPELL_CAST_FAILED of the spell inside the bar's window that came
   * after the unit pressed something a cast bar cannot outlive (the T148
   * press, `rowIsPressEndingCast`) — the bar was over by then, so the row is
   * a later, separate press of the spell, set aside: neither the bar's
   * refusal nor a row that keeps it from being `superseded`. Only on a bar
   * no other row ended. `row` is the one the reading before T373 took as the
   * bar's refusal (`readAsRefusal`), else the first such row; `afterPressS`
   * the press; `rows` all of them.
   */
  /**
   * The bar's refusal as read before T373: the first refusal row of the
   * spell in log order anywhere in the bar's window, the rows after the
   * T148 press included. Only on a bar no row of another kind ended. The
   * no-heal reader's occupancy keeps this reading (noHealCast.ts) — every
   * way of ending the bar at the press there moved its stretch boundaries
   * (codex 85-tk-L4-T373-3 to -9).
   */
  windowRefusalS?: number;
  laterPress?: {
    row: CastFailedEvent;
    readAsRefusal: boolean;
    afterPressS: number;
    /** every row set aside, in log order (`row` is one of them) */
    rows: CastFailedEvent[];
  };
}

/**
 * How each of a unit's cast bars ended.
 *
 * A bar's rows are looked for from its start to the next bar's start or
 * `JUKE_LOOKBACK_MS`, whichever is first (the cast-bar cap). In that window,
 * in this order:
 *  1. a SUCCESS with no interruption row before it → completed;
 *  2. a SPELL_INTERRUPT of the spell on the unit → kicked;
 *  3. an interruption row (`CAST_INTERRUPTED_REASONS`) → stopped;
 *  4. with none of the three: a SUCCESS up to `CAST_QUEUE_TOLERANCE_MS` past
 *     a window the next bar's start closed → completed, `queued` (a queued
 *     completion is never called refused or missing);
 *  5. any other SPELL_CAST_FAILED of the spell → refused — except a press
 *     made while the bar was still running, which did not end it: a "not
 *     ready" one (`NOT_READY_REASONS`, the key pressed again inside the bar's
 *     own global cooldown), and one for a reason this same log shows on a
 *     press before a bar's SUCCESS or interruption row ("Another action is
 *     in progress" — learned from the log's rows, no table of client
 *     strings) — and one after the unit pressed something a cast bar cannot
 *     outlive (T148's press): the bar was over then, the row is a later
 *     press's (T373, `laterPress`);
 *  6. else none — `superseded` when no failure row of the spell sits in the
 *     window at all and the unit's next bar's start closed it (T47), that
 *     next bar not an instant one, or a press a cast bar cannot outlive came
 *     first (T148).
 *
 * `failed` = the unit's own SPELL_CAST_FAILED rows, on the clock of
 * `startMs` (`rawStreams.castFailed`); empty for a unit that did not record
 * the log, whose bars then end `completed`, `kicked` or `none`.
 *
 * Known limit, the same for every reader: nothing ties a SUCCESS row to its
 * bar but the window, so the previous cast's SUCCESS logged at or just after
 * this bar's start (a queued chain) reads as this bar's completion — such a
 * bar is `completed` whatever happened to it next.
 *
 * Times are seconds since `startMs`.
 */
export function castBarOutcomesOf(params: {
  unit: Pick<
    ICombatUnit,
    | "castStartEvents"
    | "spellCastEvents"
    | "actionIn"
    | "auraEvents"
    | "damageIn"
    | "deathRecords"
  > &
    Partial<Pick<ICombatUnit, "id" | "missesIn">>;
  startMs: number;
  failed: readonly CastFailedEvent[];
  /** epoch ms of the other side's presses that drop a target
   * (`TARGETED_CC_DODGE_SPELLS`: Shadowmeld, Transcendence: Transfer; and
   * Feign Death, `feignDeathInstantsMs`) — `near` = "dodged" for a stop one of
   * them sits next to */
  dodgeMs?: readonly number[];
  /** epoch ms of silences the log wrote no aura for on the unit
   * (`unloggedSilencesOnOwner`) — `near` = "cc" for a stop next to one, like
   * a logged silence aura (fact11 D6) */
  unloggedSilenceMs?: readonly number[];
  /** epoch ms of the deaths of the round's OTHER players — a `superseded`
   * bar's `near` is "death" with one inside its stretch: the bar's likely
   * target died (a START row names no target), the kick audit's reading of
   * the same evidence (`supersededInside`, 070c4933 2:25) */
  otherDeathMs?: readonly number[];
}): CastBarOutcome[] {
  const { unit, startMs, failed } = params;
  const dodgeAt = (params.dodgeMs ?? []).map((ms) => (ms - startMs) / 1000);
  const sec = (ms: number) => (ms - startMs) / 1000;
  const capS = JUKE_LOOKBACK_MS / 1000;
  const successes = (unit.spellCastEvents ?? []).filter(
    (e) => e.logLine.event === "SPELL_CAST_SUCCESS",
  );
  const kicks = (unit.actionIn ?? []).filter(
    (a) => a.logLine.event === "SPELL_INTERRUPT",
  );
  // a control / silence aura on the unit, and (F-K10b) landed enemy
  // displacements — the shared stop evidence
  const forced = forcedStopInstantsMs(unit);
  const ccAt = [...forced.cc, ...(params.unloggedSilenceMs ?? [])].map(sec);
  // a landed Death Grip is a displacement too (fact9 D11)
  const displacedAt = [...forced.displaced, ...forced.gripped].map(sec);
  // a teammate's pull (Leap of Faith) moved the unit too — no enemy's (T323)
  const allyPulledAt = forced.allyPulled.map(sec);
  const diedAt = (unit.deathRecords ?? []).map((d) => sec(d.timestamp));
  const othersDiedAt = (params.otherDeathMs ?? []).map(sec);
  const starts = castBarStartsOf(unit, startMs);
  // the unit's presses a running cast bar cannot outlive, in time order. A
  // Stasis replay is no press and goes out over a running bar (13 of the 15
  // on-GCD rows inside a completed bar on the 605 raw logs are Dream Breath
  // / Echo replays; codex 85-tk-KICK-T148-1 #2).
  const pressEndingCastS = successes
    .filter(
      (e, _, rows) =>
        rowIsPressEndingCast(e, rows) &&
        !isStasisReplayCast(
          unit as ICombatUnit,
          e.spellId,
          e.logLine.timestamp,
          e.logLine.lineIndex,
        ),
    )
    .map((e) => ({ t: sec(e.logLine.timestamp), id: e.spellId }))
    .sort((a, b) => a.t - b.t);

  // Reasons the client gave, IN THIS LOG, for a press made while a cast bar
  // was demonstrably still running: a failure row of the spell before the
  // bar's SUCCESS or before its interruption row ("Another action is in
  // progress" 19 ms after the start — 0068182d round 3, a key pressed twice).
  // Such a row is not what ended a bar; read off the log's own rows, in
  // whatever language the client writes.
  const busyReasons = new Set<string>();
  const stillRunningAt = (rows: readonly CastFailedEvent[]) => {
    for (const e of rows) busyReasons.add(e.reason.trim());
  };
  const undecided = new Map<number, CastFailedEvent[]>();
  const outcomes = starts.map((s, i): CastBarOutcome => {
    const nextS = starts[i + 1]?.t ?? Infinity;
    const endS = Math.min(s.t + capS, nextS);
    // Same window for all three endings (codex review 2026-09-26: a success
    // looked up past the next start was paired with two starts at once).
    // D5 (user 2026-10-24): a SUCCESS row of the bar's own millisecond
    // logged BEFORE its START row is the previous cast's end, written with
    // the next bar's start — not this bar's (n7_chained_casts: 16 of 1,276
    // other players' bars; it made a kick into such a bar a plain miss, not
    // a juke). Without line indices on both rows, as before.
    const loggedBeforeStart = (e: (typeof successes)[number]) =>
      s.line !== undefined &&
      typeof e.logLine.lineIndex === "number" &&
      sec(e.logLine.timestamp) === s.t &&
      e.logLine.lineIndex < s.line;
    const done = successes.find(
      (e) =>
        e.spellId === s.id &&
        sec(e.logLine.timestamp) >= s.t &&
        sec(e.logLine.timestamp) <= endS &&
        !loggedBeforeStart(e),
    );
    const fails = failed.filter(
      (e) =>
        String(e.spellId) === s.id && e.tSeconds > s.t && e.tSeconds <= endS,
    );
    const first = fails[0];
    const barFail = fails.find((e) =>
      CAST_INTERRUPTED_REASONS.has(e.reason.trim()),
    );
    if (done && (!barFail || sec(done.logLine.timestamp) <= barFail.tSeconds)) {
      const atS = sec(done.logLine.timestamp);
      stillRunningAt(fails.filter((e) => e.tSeconds < atS));
      return {
        ...s,
        end: { kind: "completed", atS },
        earlierFailure: !!first && first.tSeconds < atS,
      };
    }
    const kick = kicks.find(
      (a) =>
        (a as { extraSpellId?: string }).extraSpellId === s.id &&
        sec(a.timestamp) >= s.t &&
        sec(a.timestamp) <= endS,
    );
    if (kick)
      return {
        ...s,
        end: { kind: "kicked", atS: sec(kick.timestamp) },
        earlierFailure: false,
      };
    if (barFail) {
      const near = (ts: number[]) =>
        ts.some((t) => Math.abs(t - barFail.tSeconds) <= CANCEL_CC_NEAR_S);
      stillRunningAt(fails.slice(0, fails.indexOf(barFail)));
      return {
        ...s,
        end: {
          kind: "stopped",
          atS: barFail.tSeconds,
          near: near(ccAt)
            ? "cc"
            : near(displacedAt)
              ? "displaced"
              : near(allyPulledAt)
                ? "allyPulled"
                : near(diedAt)
                  ? "death"
                  : // fact4 D52 (a8056a0f r0 0:51): the enemy the bar was on
                    // went into Shadowmeld 1 ms before "Interrupted" — no
                    // stop of the player's
                    near(dodgeAt)
                    ? "dodged"
                    : null,
        },
        earlierFailure: first !== barFail,
      };
    }
    const queued =
      nextS < s.t + capS
        ? successes.find(
            (e) =>
              e.spellId === s.id &&
              sec(e.logLine.timestamp) > endS &&
              sec(e.logLine.timestamp) <=
                Math.min(s.t + capS, nextS + CAST_QUEUE_TOLERANCE_MS / 1000),
          )
        : undefined;
    if (queued) {
      stillRunningAt(fails);
      return {
        ...s,
        end: {
          kind: "completed",
          atS: sec(queued.logLine.timestamp),
          queued: true,
        },
        earlierFailure: fails.length > 0,
      };
    }
    // refused or none: decided below, once every bar's rows have been read
    undecided.set(i, fails);
    return { ...s, end: { kind: "none" }, earlierFailure: fails.length > 0 };
  });
  for (const [i, windowFails] of undecided) {
    const s = starts[i]!;
    const nextBarS = starts[i + 1]?.t;
    // T148: the unit pressed something a cast bar cannot outlive
    // (`rowIsPressEndingCast`, the kick audit's open-bar reading). A SUCCESS
    // of the previous bar's spell inside the queue tolerance of this START is
    // that bar's queued completion, no new press.
    const prevBar = starts[i - 1];
    const pressS = pressEndingCastS.find(
      (p) =>
        p.t > s.t &&
        p.id !== s.id &&
        !(
          prevBar !== undefined &&
          p.id === prevBar.id &&
          p.t <= s.t + CAST_QUEUE_TOLERANCE_MS / 1000
        ),
    )?.t;
    // T373 (GH #225 comment D): the bar was over at that press, so a row of
    // the spell after it is a later press's — neither this bar's refusal nor
    // a row that keeps it from `superseded` (2c47e3d5: a Polymorph bar begun
    // 112.48 s, Counterspell 0.70 s in, a line-of-sight refusal 2.0 s in that
    // the reader took as the bar's end). A row in the press's own instant
    // stays the bar's (the rows carry no order).
    const fails = windowFails.filter(
      (e) => pressS === undefined || e.tSeconds <= pressS,
    );
    const isRefusal = (e: CastFailedEvent) => {
      const reason = e.reason.trim();
      return !NOT_READY_REASONS.has(reason) && !busyReasons.has(reason);
    };
    const windowRefusal = windowFails.find(isRefusal);
    if (windowRefusal)
      outcomes[i] = { ...outcomes[i]!, windowRefusalS: windowRefusal.tSeconds };
    const refusal = fails.find(isRefusal);
    if (refusal) {
      outcomes[i] = {
        ...outcomes[i]!,
        end: { kind: "refused", atS: refusal.tSeconds, row: refusal },
        earlierFailure: fails[0] !== refusal,
      };
      continue;
    }
    const laterRows = windowFails.filter((e) => !fails.includes(e));
    const laterRefusal = laterRows.find(isRefusal);
    if (laterRows.length > 0 && pressS !== undefined)
      outcomes[i] = {
        ...outcomes[i]!,
        // a row set aside is no row inside this bar (codex
        // 85-tk-L4-T373-2 #5: 7a24f4b3 R5, Polymorph's only row came after
        // Counterspell and still read `earlierFailure`)
        earlierFailure: fails.length > 0,
        laterPress: {
          row: laterRefusal ?? laterRows[0]!,
          readAsRefusal: laterRefusal !== undefined,
          afterPressS: pressS,
          rows: laterRows,
        },
      };
    // T47: no row of the spell at all, and the unit's next bar began inside
    // this one's cap — it had ended by then (`superseded`) — or (T148) the
    // press above came before that
    const byPress =
      pressS !== undefined && (nextBarS === undefined || pressS < nextBarS);
    const nextS = byPress ? pressS : nextBarS;
    if (fails.length > 0 || nextS === undefined || nextS >= s.t + capS)
      continue;
    // a failure row of the spell in the START's own millisecond is this
    // bar's or the one before it (the rows carry no order): only the
    // previous bar's own end row — its stop or refusal at that instant — is
    // known not to be this bar's (codex 85-tk-F-T47-1 #1)
    const prev = outcomes[i - 1];
    const prevEndedHere =
      prev !== undefined &&
      prev.id === s.id &&
      (prev.end.kind === "stopped" || prev.end.kind === "refused") &&
      prev.end.atS === s.t;
    // …that one row and no other (codex 85-tk-F-T47-1b #1: an
    // "Interrupted" and a line-of-sight refusal in the same millisecond)
    const sameMs = failed.filter(
      (e) => String(e.spellId) === s.id && e.tSeconds === s.t,
    ).length;
    if (sameMs > (prevEndedHere ? 1 : 0)) continue;
    // a START whose own SUCCESS is in the same few ms is no cast bar — a pet
    // command (Seduction 119909: both rows in one ms, the warlock's Unstable
    // Affliction bar running on to its SUCCESS 0.8 s later) or an
    // instant-made cast. It says nothing of the bar before it.
    const next = outcomes[i + 1];
    if (
      !byPress &&
      next !== undefined &&
      next.end.kind === "completed" &&
      next.end.atS - next.t <= COMPLETED_BAR_MIN_S
    )
      continue;
    const inside = (ts: readonly number[]) =>
      ts.some((t) => t >= s.t && t <= nextS);
    outcomes[i] = {
      ...outcomes[i]!,
      end: {
        kind: "none",
        superseded: {
          atS: nextS,
          near: inside(ccAt)
            ? "cc"
            : inside(displacedAt)
              ? "displaced"
              : inside(allyPulledAt)
                ? "allyPulled"
                : inside(diedAt) || inside(othersDiedAt)
                  ? "death"
                  : inside(dodgeAt)
                    ? "dodged"
                    : null,
        },
      },
    };
  }
  return outcomes;
}

/** A completed bar shorter than this is no cast time: an instant-made cast
 * the client still wrote a START for (a proc), its SUCCESS in the same few
 * ms. */
export const COMPLETED_BAR_MIN_S = 0.2;

/**
 * D6 (user 2026-10-24): "this player's cast time of this spell in this
 * round" — the median (`medianFinite`) of the round's `completed` bars of the
 * spell (a `queued` completion included) longer than `COMPLETED_BAR_MIN_S`,
 * or null with none. The one reading behind kick-eaten's `kickDepthPct` and
 * its kick window (`castWindowS`) and the cancel ledger's `progressPct` /
 * `yourCancelMedianPct` (`castCancels.ts`); they had three derivations with
 * their own windows (the next cast start or 6 s / the next bar or 4 s),
 * floors (0.5 / 0.2 s) and pairing.
 */
export function completedBarMedianS(
  outcomes: readonly CastBarOutcome[],
  spellId: string,
): number | null {
  const d: number[] = [];
  for (const o of outcomes)
    if (o.id === spellId && o.end.kind === "completed") {
      const s = o.end.atS - o.t;
      if (s > COMPLETED_BAR_MIN_S) d.push(s);
    }
  return d.length ? medianFinite(d) : null;
}
