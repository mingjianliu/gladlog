// packages/shared/src/utils/combatStates.ts
import {
  AtomicArenaCombat,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { dropAuraRebroadcasts, officialDurationS } from "./auraIntervals";
import { empowerSpans } from "./castCommitSpans";
import { COPY_CAST_IDS } from "./castPress";
import { roundEndMs } from "./roundEnd";
import { auraBlocksMechanic, INTERRUPT_MECHANIC } from "./spellMechanics";

export interface ISpiritOfRedemptionInterval {
  startSeconds: number;
  endSeconds: number;
}

export interface IStasisEvent {
  startSeconds: number;
  /** When storing ended: the storing aura (370537) came off — the third
   * spell stored, or Stasis pressed again. The stored spells then WAIT under
   * the ready aura (370562). */
  storedSeconds: number;
  /**
   * When the stored spells were replayed: the ready aura's REMOVED (FT-T06).
   * It was stamped at `storedSeconds` — on the 60 re-eval logs the real
   * release follows it by a median 9.0 s (p10 3.3 s, p90 23.0 s; the ready
   * aura also releases by itself at 30 s: 16 of 16 full-length ones were
   * followed by replays). Equal to `storedSeconds` when the log carries no
   * ready aura for this Stasis; undefined when the spells were not replayed
   * inside the log (`unreleased`).
   */
  releaseSeconds: number | undefined;
  /** Not replayed: the ready aura was still up when the log ended ("held"),
   * or came off with no cast after it — the Evoker died ("lost"). */
  unreleased?: "held" | "lost";
  /** The ready aura was already up when the round began: the spells were
   * stored before it (the prep room, the previous Shuffle round). Their
   * names are NOT in this round's log, and are not reconstructed from what
   * the Evoker cast at the release: a replay has its own ids (Dream Breath
   * 355941), comes 0.3–0.4 s after the last one with no global cooldown, and
   * real presses land between them (codex review: three such readings were
   * wrong). `spells` is empty and `storedCount` 0 for these. */
  storedBeforeRound?: true;
  spells: string[];
  // Number of spells actually stored, derived from the Stasis aura's stack
  // (dose) removals. Used as a fallback when individual spell names cannot be
  // resolved, so a real release is never rendered as an empty one.
  storedCount: number;
}

/**
 * The auras a priest in Spirit of Redemption form carries: 27827 (the
 * on-death proc) and 215769 (the pressed PvP-talent version, ~9 s). Both are
 * observed in the corpus; 215982, listed here until FT-T10, is the PvP
 * talent's own id and is never an aura in a log (0 occurrences).
 */
export const SPIRIT_OF_REDEMPTION_AURA_IDS: ReadonlySet<string> = new Set([
  "27827",
  "215769",
]);

/**
 * The PRESSED form alone (the PvP talent, ~9 s, after which the priest is
 * alive again). A kill attempt is cut around this one only: the on-death
 * form (27827) is the priest dying — the death is logged when it ends — so
 * an attempt whose target drops into it is the kill, not a span to cut
 * (codex review 40-FT-74: with both ids a credited KILL at 10–22 s became a
 * failed 10–12 s attempt).
 */
export const PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS: ReadonlySet<string> =
  new Set(["215769"]);

/**
 * Is this aura an immunity FORM — a state DB2 does not encode as an immunity
 * (215769 carries aura 77 mechanic 9 only, 27827 nothing) that the game
 * nevertheless treats as immune to everything: the Spirit of Redemption
 * forms, both the pressed PvP talent (215769) and the on-death proc (27827)
 * (user ruling 2026-10-20, fact2 ruling 5; F20 phase 3 ruling: both forms are
 * full immunity for control too). One predicate for every reader that asks
 * "is the carrier immune because of a form": the interrupt test below and
 * the control-feasibility sampler (`ccSamplerFor`, read by `[CC BOOKMARK]`
 * and `[PEEL OPTION]`). fact6 D8 (c992ce75 P:416): the bookmark offered
 * 0:47–0:55 on a priest in the form 0:45.6–0:54.7.
 * Burrow / Vanish are deliberately NOT forms here (immune for damage per
 * U-KA3, no ruling for control).
 */
export function auraIsImmunityForm(auraId: string): boolean {
  return SPIRIT_OF_REDEMPTION_AURA_IDS.has(auraId);
}

/**
 * Does this aura make its carrier's casts unkickable — an official interrupt
 * immunity (DB2 aura 77 mechanic 26, or every school: `auraBlocksMechanic`),
 * or the Spirit of Redemption form, which DB2 does not encode that way.
 * F16 retest (2026-10-21, idx 42): 233 priest cast starts inside a pressed
 * form across 71 raw files, 0 interrupted (2.8 % of the same priests' casts
 * outside it); kick-priority-missed said Wind Shear could kick a Flash Heal
 * cast wholly inside the form (691a7f31 2:35). The form is an immunity form
 * (user ruling 2026-10-20, fact2 ruling 5).
 */
export function auraBlocksInterrupt(auraId: string): boolean {
  return (
    auraIsImmunityForm(auraId) ||
    auraBlocksMechanic(auraId, INTERRUPT_MECHANIC) === true
  );
}

/**
 * When `unit` was in Spirit of Redemption form — the `unit:ghost` token of a
 * [STATE] tick. FT-T10: the token's code and this reader both existed, and no
 * caller passed the intervals (0 `:ghost` in 3,520 contexts of the 605-file
 * capture against 1,372 Spirit of Redemption press lines); wired in
 * `buildMatchContext` for every player of the round.
 */
export function extractSpiritOfRedemptionIntervals(
  unit: Pick<ICombatUnit, "id" | "auraEvents"> &
    Partial<Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">>,
  combat: Pick<AtomicArenaCombat, "startTime" | "endTime">,
  auraIds: ReadonlySet<string> = SPIRIT_OF_REDEMPTION_AURA_IDS,
): ISpiritOfRedemptionInterval[] {
  const intervals: ISpiritOfRedemptionInterval[] = [];
  let ghost: { startMs: number; spellId: string } | null = null;
  const rel = (ms: number) => (ms - combat.startTime) / 1000;
  // a form whose REMOVED the log lost ends at its official length (the
  // `buildAuraIntervals` cap), not at the round's end (codex 60-POSTHOC-09f
  // #1: a PvP Spirit of Redemption 215769 at 10 s read 10–180 s — 6 s
  // official — and [STATE], offensive windows and kill attempts dropped
  // the rest of the round)
  const capped = (g: { startMs: number; spellId: string }, endMs: number) => {
    // the priest's own length — Afterlife's 9 s, not the base 6 s (codex
    // 20-F17-07 #4: the cap read the form as over 3 s early); a unit
    // without its kit falls back to the base
    const d = officialDurationS(
      g.spellId,
      unit.spec !== undefined && unit.spellCastEvents !== undefined
        ? (unit as Parameters<typeof officialDurationS>[1])
        : undefined,
      g.startMs,
    );
    return d === null ? endMs : Math.min(endMs, g.startMs + d * 1000);
  };

  for (const aura of unit.auraEvents) {
    const isGhost =
      !!aura.spellId &&
      auraIds.has(aura.spellId) &&
      // on this unit (a unit's aura events can carry auras it put on others)
      (aura.destUnitId === undefined || aura.destUnitId === unit.id);
    if (!isGhost) continue;
    if (aura.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      // a second APPLIED with no REMOVED between: the first one's REMOVED was
      // lost — it ended at its official length (or here, whichever is first)
      if (ghost)
        intervals.push({
          startSeconds: rel(ghost.startMs),
          endSeconds: rel(capped(ghost, aura.logLine.timestamp)),
        });
      ghost = { startMs: aura.logLine.timestamp, spellId: aura.spellId! };
    } else if (aura.logLine.event === LogEvent.SPELL_AURA_REMOVED && ghost) {
      intervals.push({
        startSeconds: rel(ghost.startMs),
        endSeconds: rel(aura.logLine.timestamp),
      });
      ghost = null;
    }
  }

  // held to the end of the log, or to its official length if shorter
  if (ghost)
    intervals.push({
      startSeconds: rel(ghost.startMs),
      endSeconds: rel(capped(ghost, combat.endTime)),
    });

  return intervals;
}

/**
 * Is a unit with these form intervals `:ghost` at the [STATE] tick of whole
 * second `second`? The tick's own rule — every whole second from the form's
 * start to its end, both included — in one place: the tick
 * (`timelineSections/state.ts`) and the gate that reads the token back
 * (`checkNoWindowAcrossSpiritOfRedemption`) are the two ends of it.
 */
export function isGhostAtRenderSecond(
  intervals: ReadonlyArray<ISpiritOfRedemptionInterval>,
  second: number,
): boolean {
  return intervals.some(
    (int) => second >= int.startSeconds && second <= int.endSeconds,
  );
}

const ghostIntervalsCache = new WeakMap<
  object,
  Map<number, ISpiritOfRedemptionInterval[]>
>();

/**
 * `isGhostAtRenderSecond` for a unit read on its own — the readers that print
 * an HP number at a rendered second and have no interval list passed in (the
 * window endpoints `gridEndpointHpPct`, `[ROT PRESSURE]`). Same intervals as
 * the `[STATE]` tick's (`extractSpiritOfRedemptionIntervals`); the round's end
 * is left open, which only moves an interval's end past the log's last
 * second — never a rendered one (T07, fact12 A12/C14: 7edc099d r0, a Holy
 * Priest's pressed form 2:32.18–2:41.19 printed `[ROT PRESSURE] … at 36% HP`
 * at 2:37 and a burst endpoint 34 % at 2:35, both `ghost` ticks).
 */
export function isGhostAtRenderSecondOf(
  unit: Pick<ICombatUnit, "id" | "auraEvents"> &
    Partial<Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">>,
  matchStartMs: number,
  second: number,
): boolean {
  let byStart = ghostIntervalsCache.get(unit.auraEvents);
  if (!byStart) {
    byStart = new Map();
    ghostIntervalsCache.set(unit.auraEvents, byStart);
  }
  let intervals = byStart.get(matchStartMs);
  if (!intervals) {
    intervals = extractSpiritOfRedemptionIntervals(unit, {
      startTime: matchStartMs,
      endTime: Infinity,
    });
    byStart.set(matchStartMs, intervals);
  }
  return isGhostAtRenderSecond(intervals, second);
}

/**
 * Does a span printed `a–b` hold a `:ghost` second of its target? Whole
 * render seconds; the span's own first and last second are not "held".
 *
 * Why the ends are open (F17): a kill window / kill-attempt bracket is cut at
 * the form's raw instants (`computeOffensiveWindows` step 2c,
 * `extractKillAttempts`) and both are printed floored. A span that ENDS where
 * the form begins at S prints `floor(S)`, and the tick of that second is
 * `ghost` only when S is whole; a span that STARTS where the form ends at E
 * prints `floor(E)`, whose tick is still `ghost`. So the one second a cut
 * span can share with the form is its own boundary second — every ghost
 * second strictly between the two printed ends means the span runs across
 * the form.
 */
export function spanHoldsGhostSecond(
  fromSecond: number,
  toSecond: number,
  ghostSecond: number,
): boolean {
  return ghostSecond > fromSecond && ghostSecond < toSecond;
}

// Stasis (370537) lets a Preservation Evoker store the next 3 spells they cast,
// then replays them on release. It is a *stacked* aura: applied with charges,
// each stored spell removes a dose (SPELL_AURA_REMOVED_DOSE), and the final
// removal (SPELL_AURA_REMOVED) is the release.
const STASIS_SPELL_ID = "370537";

// Spells Stasis commonly stores for Preservation, used to resolve stored-spell
// NAMES. Off-GCD utility cast during Stasis (e.g. Hover) does NOT consume a
// charge and is not stored, so this stays an allow-list rather than "every
// cast". When a stored spell falls outside this list its name can't be
// resolved — but the dose-derived storedCount still records that the release
// was non-empty (see IStasisEvent.storedCount), so it is never shown as empty.
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
// 2026-08-21 S2 corpus scan (10,682 matches): removed Spiritbloom 367226 — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const STASIS_STORABLE_HEAL_IDS = new Set([
  "355936", // Dream Breath
  "366155", // Reversion
  "355913", // Emerald Blossom
  "360995", // Verdant Embrace
  "361195", // Verdant Embrace (alternate cast-success id seen in 12.x logs)
  "361469", // Living Flame
  "361509", // Living Flame (heal-component id logged as cast success)
  "431443", // Chrono Flame (Chronowarden Living Flame replacement)
  "364343", // Echo
  "1256581", // Merithra's Blessing (12.1 Preservation heal)
  // Whitelist audit 2026-07-15: the log's own AURA_REMOVED_DOSE count proved
  // 3 spells stored while the list captured 2 in 24/51 corpus releases — the
  // four ids above were the casts inside those windows. storedCount (dose-
  // derived) remains the ground truth; keep it ≥ spells.length as invariant.
]);

/** Dispels Stasis stores too (pipeline T317, forward check on the 605 files
 * + the 1215-set — a cast while storing within 100 ms of a dose, the same
 * id out again after the release: Naturalize 18 of 25, Cauterizing Flame 11
 * of 14). Read by the replay matcher (`stasisStoredDoses`); the
 * [STASIS RELEASE] line's name collector keeps its own list until it reads
 * the doses too.
 * @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const STASIS_STORABLE_DISPEL_IDS = new Set([
  "360823", // Naturalize
  "374251", // Cauterizing Flame
]);

/** Essence Burst, the proc that makes the next essence spender free
 * (Devastation, Preservation, Augmentation).
 * @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const ESSENCE_BURST_AURA_IDS = new Set(["359618", "369299", "392268"]);

/** A stack of it comes off in the millisecond of the cast it paid for (54 +
 * 18 of the free Echo presses after a release sit within 5 ms of one; the
 * next nearest is 50 ms away). */
const ESSENCE_BURST_SPEND_AT_CAST_MS = 5;

/** Stasis' second aura: up while the stored spells wait. Its removal replays
 * them as the Evoker's own SPELL_CAST_SUCCESS events — casts nobody pressed. */
const STASIS_READY_AURA_ID = "370562";

/** How long after the ready aura's removal a cast may be a replay. 605 S2
 * files, 222 removals: the three replays sit at p50 +0.01 / +0.38 / +0.71 s
 * (third p90 +0.93 s); 141470d0, replayed inside a Nature lockout, spaced them
 * +0.02 / +0.74 / +1.40 s. Too long only keeps a real press from counting as
 * evidence, which is the safe side for every caller. */
export const STASIS_REPLAY_WINDOW_S = 1.5;

/** Spans (ms, log clock) in which the unit's successful casts may be Stasis
 * replays rather than presses. */
export function stasisReplayWindows(
  unit: Pick<ICombatUnit, "auraEvents">,
): Array<{ from: number; to: number }> {
  return (unit.auraEvents ?? [])
    .filter(
      (e) =>
        e.spellId === STASIS_READY_AURA_ID &&
        e.logLine.event === LogEvent.SPELL_AURA_REMOVED,
    )
    .map((e) => ({
      from: e.logLine.timestamp,
      to: e.logLine.timestamp + STASIS_REPLAY_WINDOW_S * 1000,
    }));
}

/** How close the ready aura's APPLIED sits to the storing aura's REMOVED —
 * the same instant in the log (141470d0: both at 00:56:36.621). */
const STASIS_READY_AFTER_STORED_MS = 50;

/** One press the log writes under two ids: Verdant Embrace is 360995 at the
 * press and 361195 when it lands (605-file sample 119: 157 ms apart). Two
 * presses of one heal are a global cooldown apart, so two SUCCESS lines of
 * one name inside this window are one stored spell. */
const STASIS_TWIN_CAST_MS = 700;

interface StasisReadyLife {
  appliedMs: number | undefined;
  removedMs: number | undefined;
  used: boolean;
}

/** The lives of the ready aura (370562) on the Evoker, in log order. */
function stasisReadyLives(unit: ICombatUnit): StasisReadyLife[] {
  const lives: StasisReadyLife[] = [];
  let open: StasisReadyLife | undefined;
  for (const e of dropAuraRebroadcasts(unit.auraEvents ?? [])) {
    if (e.spellId !== STASIS_READY_AURA_ID) continue;
    if (e.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      open = {
        appliedMs: e.logLine.timestamp,
        removedMs: undefined,
        used: false,
      };
      lives.push(open);
    } else if (e.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      if (open && open.removedMs === undefined)
        open.removedMs = e.logLine.timestamp;
      else
        // up before the log began: only its end is logged
        lives.push({
          appliedMs: undefined,
          removedMs: e.logLine.timestamp,
          used: false,
        });
      open = undefined;
    }
  }
  return lives;
}

/**
 * A cast row that is Stasis replaying a stored spell, not a press (GH #176):
 * within `STASIS_REPLAY_WINDOW_S` after a ready aura (370562) came off, and
 * the same spell was cast while that Stasis was storing (its 370537 aura up
 * to the ready aura's APPLIED). The stored cast went out and is the press;
 * the replay is its copy. 605 files: Cauterizing Flame stored at 21:30:12.0,
 * released 22.879, its SUCCESS again at 23.292 — read as a second press 11 s
 * into a 60 s cooldown. A ready aura up before the log began (no APPLIED)
 * has no storing window to check: not a replay. Each stored cast replays
 * once (codex review: a Quell pressed while storing, and again for real
 * 0.2 s after the release, is a press): the n-th cast of the spell after
 * the release is a replay only while the window stored n or more.
 * Pipeline T317: "stored" is read off the storing aura's doses
 * (`stasisStoredDoses`), not off every cast made while it was up — a Hover
 * or Obsidian Scales pressed while storing, and pressed again after the
 * release, read as a replay and lost its press — and the replays are
 * matched to the doses in order (`stasisReplayRowsOf`).
 */
export function isStasisReplayCast(
  unit: ICombatUnit,
  spellId: string,
  castMs: number,
  /** the cast row's own log line, when the caller holds the row: two rows
   * of one spell in one millisecond are told apart by it (eded2603 r1: an
   * Echo replay and an Echo on the Evoker, both at +1 ms) */
  lineIndex?: number,
): boolean {
  const lines = stasisReplayRowsOf(unit).get(`${spellId}@${castMs}`);
  if (!lines) return false;
  return (
    lineIndex === undefined ||
    lines.some((l) => l === undefined) ||
    lines.includes(lineIndex)
  );
}

/** An empower hold's START beside its own cast row. */
const EMPOWER_START_AT_CAST_MS = 50;
/** A stored cast takes its dose of the storing aura in its own millisecond,
 * or when it lands — a hold at its release (`empowerSpans`), a missile
 * (Echo, Living Flame 361509, Verdant Embrace's landing 361195) up to this
 * long after its row; the dose row may be logged just before the cast's
 * (pipeline T317, 605 files + the 1215-set: every replayed id's cast within
 * 100 ms of a dose, the missiles within 620). */
const STASIS_DOSE_AFTER_CAST_MS = 700;
const STASIS_DOSE_BEFORE_CAST_MS = 20;
/** …and a cast this close before a dose is its own: a button pressed
 * earlier in the missile span is not that dose's (f68e62bc r2: Hover 0.68 s
 * before the dose an Echo took 26 ms before it). */
const STASIS_DOSE_AT_CAST_MS = 100;
/** Rows of one press under several ids (the same or the next millisecond). */
const STASIS_ONE_PRESS_ROWS_MS = 5;

/**
 * What one Stasis stored, in order: per REMOVED_DOSE of the storing aura —
 * and its final REMOVED — the spell ids cast at or just before it
 * (`STASIS_DOSE_AFTER_CAST_MS`; an empower hold is read at its release, a
 * hold cut short stores nothing). A cast within `STASIS_DOSE_AT_CAST_MS`
 * of the dose is its own; only with none there is it a missile's, cast
 * earlier. The log does not say which of two casts beside one dose took it
 * (a press written under two ids — Living Flame 361509 + 361469 — or
 * another button pressed in the same moment), so a dose names every
 * candidate, with the unit it was aimed at; a cast with no dose beside it
 * was not stored, whatever it was aimed at (Hover, Obsidian Scales, a Quell
 * pressed while storing replay nothing); beside a heal Stasis is known to
 * store (`STASIS_STORABLE_HEAL_IDS`, `STASIS_STORABLE_DISPEL_IDS`) nothing
 * else is a candidate. A missile in
 * flight when Stasis began is stored by the dose it lands on (96ada059 r0).
 */
type IStasisStored = { spellId: string; destUnitId: string | undefined };
function stasisStoredDoses(
  unit: ICombatUnit,
  auras: ICombatUnit["auraEvents"],
  storeFromMs: number,
  storeToMs: number,
): IStasisStored[][] {
  const holds = empowerSpans(unit) ?? [];
  const casts = (unit.spellCastEvents ?? [])
    .filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.spellId !== STASIS_SPELL_ID &&
        c.logLine.timestamp >= storeFromMs - STASIS_DOSE_AFTER_CAST_MS &&
        c.logLine.timestamp <= storeToMs,
    )
    .map((c) => {
      const hold = holds.find(
        (h) =>
          h.spellId === c.spellId &&
          Math.abs(h.startMs - c.logLine.timestamp) <= EMPOWER_START_AT_CAST_MS,
      );
      return {
        spellId: c.spellId ?? "",
        destUnitId: realUnitId(c.destUnitId),
        name: getEnglishSpellName(c.spellId ?? "", c.spellName ?? ""),
        // a hold cut short released nothing
        refMs: hold
          ? hold.interrupted || hold.endMs === undefined
            ? undefined
            : hold.endMs
          : c.logLine.timestamp,
      };
    });
  return auras
    .filter(
      (a) =>
        a.spellId === STASIS_SPELL_ID &&
        (a.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE ||
          a.logLine.event === LogEvent.SPELL_AURA_REMOVED) &&
        a.logLine.timestamp >= storeFromMs &&
        a.logLine.timestamp <= storeToMs,
    )
    .map((a) => a.logLine.timestamp)
    .sort((a, b) => a - b)
    .map((d) => {
      const beside = casts.filter(
        (c) =>
          c.refMs !== undefined &&
          c.refMs >= d - STASIS_DOSE_AFTER_CAST_MS &&
          c.refMs <= d + STASIS_DOSE_BEFORE_CAST_MS,
      );
      // a heal Stasis is known to store, when one is there, over anything
      // else pressed beside it (Hover, Time Dilation, a Twin Flame copy)…
      const known = beside.filter(
        (c) =>
          STASIS_STORABLE_HEAL_IDS.has(c.spellId) ||
          STASIS_STORABLE_DISPEL_IDS.has(c.spellId),
      );
      const pool = known.length ? known : beside;
      // …and the cast at the dose over one earlier in the missile span
      const atDose = pool.filter(
        (c) => (c.refMs ?? 0) >= d - STASIS_DOSE_AT_CAST_MS,
      );
      const near = atDose.length ? atDose : pool;
      // of one spell's rows under several ids, the last is the stored one
      // (Verdant Embrace's flight 360995 never replays, its landing 361195
      // does); rows of one moment both stand (Living Flame 361509 + 361469)
      return near
        .filter(
          (c) =>
            !near.some(
              (o) =>
                o.name === c.name &&
                (o.refMs ?? 0) > (c.refMs ?? 0) + STASIS_ONE_PRESS_ROWS_MS,
            ),
        )
        .map((c) => ({ spellId: c.spellId, destUnitId: c.destUnitId }));
    })
    .filter((stored) => stored.length > 0);
}

/** A cast row's target when it names a unit (`nil` is all zeroes). */
const realUnitId = (id: string | undefined): string | undefined =>
  id && !/^0+$/.test(id) ? id : undefined;

const stasisReplayRowsCache = new WeakMap<
  ICombatUnit,
  Map<string, Array<number | undefined>>
>();
/**
 * The unit's cast rows that are Stasis replays, as `<spellId>@<ms>`. Each
 * stored spell comes back out once, and the rows are matched to the doses
 * without regard to order — another cast's row can sit between two replays
 * (37c9c76d r5: a Verdant Embrace pressed 0.25 s before the release landed
 * at +0.33 s, between the replayed Dream Breath and Echo; which of that
 * round's two 361195 landings is the stored one the matcher cannot tell,
 * and takes the first): walking the casts after a ready aura came
 * off (`STASIS_REPLAY_WINDOW_S`), a cast is the replay of the first dose
 * not yet replayed that names its spell (`stasisStoredDoses`) — a row that
 * cost nothing, the ones on the stored cast's own target first. A cast
 * with an empower bar of its own is the player's (25388a88 r1: Dream Breath
 * replayed at 47.9 s, then held again from 49.2 s).
 */
function stasisReplayRowsOf(
  unit: ICombatUnit,
): Map<string, Array<number | undefined>> {
  const hit = stasisReplayRowsCache.get(unit);
  if (hit) return hit;
  const out = new Map<string, Array<number | undefined>>();
  stasisReplayRowsCache.set(unit, out);
  const auras = dropAuraRebroadcasts(unit.auraEvents ?? []);
  if (!auras.some((a) => a.spellId === STASIS_READY_AURA_ID)) return out;
  const holds = empowerSpans(unit) ?? [];
  for (const life of stasisReadyLives(unit)) {
    if (life.appliedMs === undefined || life.removedMs === undefined) continue;
    const applied = life.appliedMs;
    const storeFromMs = auras
      .filter(
        (a) =>
          a.spellId === STASIS_SPELL_ID &&
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          a.logLine.timestamp <= applied,
      )
      .reduce((lo, a) => Math.max(lo, a.logLine.timestamp), -Infinity);
    if (!Number.isFinite(storeFromMs)) continue;
    const doses = stasisStoredDoses(
      unit,
      auras,
      storeFromMs,
      applied + STASIS_READY_AFTER_STORED_MS,
    );
    const replayed = new Set<number>();
    const after = [...stasisReplayCasts(unit, life.removedMs)].sort(
      (x, y) =>
        x.logLine.timestamp - y.logLine.timestamp ||
        (x.logLine.lineIndex ?? 0) - (y.logLine.lineIndex ?? 0),
    );
    // a replay costs nothing: a row that spent mana or essence is the
    // player's (1e9169e3 r0: Merithra's Blessing out on the Evoker for 0
    // mana at +0.39 s, pressed on the stored ally for 3,850 at +0.86 s) —
    // 605 files + the 1215-set, the 1.5 s after a ready aura ends: every
    // row of the always-paid ids matched to a dose before this rule was
    // free (Naturalize 18, Reversion 16, Cauterizing Flame 11) but 4 paid
    // Merithra's Blessings and 6 paid Echoes
    const own = after.filter((c) => {
      const id = c.spellId ?? "";
      if ((c.powerCosts ?? []).some((p) => p.cost > 0)) return false;
      return !holds.some(
        (h) =>
          h.spellId === id &&
          Math.abs(h.startMs - c.logLine.timestamp) <= EMPOWER_START_AT_CAST_MS,
      );
    });
    // …and of the free rows (an Echo under Essence Burst is free too) the
    // ones on a stored cast's own target take their doses first (2c8867a8
    // r2), then the rest by spell alone: a replay mostly lands on the unit
    // its cast was stored on, not always (6f5fcb55 r0: Echo back on
    // another ally)
    // A free row that spent an Essence Burst stack in its own millisecond
    // is most likely the press the proc paid for: the rows without one
    // take their doses first (fa06e324 r0: an Echo at +0.63 s spent a
    // stack, the stored Echo came back at +0.76 s). 605 files + the
    // 1215-set, free Echoes in the 1.5 s after a ready aura ends: 72 of the
    // 97 presses sit within 5 ms of a spent stack (counted by the aura's
    // English name; by aura id, localised logs included, 12 replays sat
    // there before this rule and 6 after — each of the 6 with a dose of its
    // own, 3c66550b r1).
    const procSpends = (unit.auraEvents ?? [])
      .filter(
        (a) =>
          a.destUnitId === unit.id &&
          ESSENCE_BURST_AURA_IDS.has(a.spellId ?? "") &&
          (a.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
            a.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE),
      )
      .map((a) => a.logLine.timestamp);
    const spentProc = (c: (typeof own)[number]) =>
      procSpends.some(
        (ms) =>
          Math.abs(ms - c.logLine.timestamp) <= ESSENCE_BURST_SPEND_AT_CAST_MS,
      );
    const taken = new Set<object>();
    for (const [withProc, onTarget] of [
      [false, true],
      [false, false],
      [true, true],
      [true, false],
    ])
      for (const c of own) {
        if (taken.has(c) || spentProc(c) !== withProc) continue;
        const id = c.spellId ?? "";
        const dest = realUnitId(c.destUnitId);
        const k = doses.findIndex(
          (stored, n) =>
            !replayed.has(n) &&
            stored.some(
              (st) =>
                st.spellId === id &&
                (!onTarget || (dest !== undefined && st.destUnitId === dest)),
            ),
        );
        if (k < 0) continue;
        replayed.add(k);
        taken.add(c);
        const key = `${id}@${c.logLine.timestamp}`;
        out.set(key, [...(out.get(key) ?? []), c.logLine.lineIndex]);
      }
  }
  return out;
}

/** The Evoker's casts right after a ready aura came off — the replays. */
function stasisReplayCasts(unit: ICombatUnit, removedMs: number) {
  return (unit.spellCastEvents ?? []).filter(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.logLine.timestamp >= removedMs &&
      c.logLine.timestamp <= removedMs + STASIS_REPLAY_WINDOW_S * 1000,
  );
}

/** The press that releases Stasis' stored spells (`SPELL_CAST_SUCCESS`,
 * when the log writes one — 0e0663e6 does, in the ready aura's REMOVED ms;
 * 141470d0 does not). */
export const STASIS_RELEASE_SPELL_ID = "370564";

/** How close to its official length a ready aura may come off and still be
 * its own expiry rather than a press. */
const STASIS_READY_EXPIRY_SLACK_MS = 500;

/**
 * The Evoker's own Stasis releases (ms, log clock, ascending): a
 * `STASIS_RELEASE_SPELL_ID` SUCCESS, or a ready aura (370562) that came off
 * before its official length (DB2, 30 s) with the stored spells replayed
 * after it — a release the log wrote no SUCCESS for (WO6 #5, n9: 141470d0
 * 199.288, 6.25 s into the aura, 1.02 s after a kick). A ready aura that runs
 * its length releases on its own and is no press; one that comes off with
 * nothing replayed was lost (a death), not released.
 */
export function stasisReleasePressesMs(unit: ICombatUnit): number[] {
  const out: number[] = (unit.spellCastEvents ?? [])
    .filter(
      (c) =>
        c.spellId === STASIS_RELEASE_SPELL_ID &&
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
    .map((c) => c.logLine.timestamp);
  const lengthS = officialDurationS(STASIS_READY_AURA_ID, undefined);
  if (lengthS) {
    for (const life of stasisReadyLives(unit)) {
      const { appliedMs, removedMs } = life;
      if (appliedMs === undefined || removedMs === undefined) continue;
      if (
        removedMs - appliedMs >=
        lengthS * 1000 - STASIS_READY_EXPIRY_SLACK_MS
      )
        continue;
      if (
        !stasisReplayCasts(unit, removedMs).some(
          (c) => c.spellId !== STASIS_RELEASE_SPELL_ID,
        )
      )
        continue;
      if (
        out.some(
          (ms) => Math.abs(ms - removedMs) <= STASIS_READY_AFTER_STORED_MS,
        )
      )
        continue;
      out.push(removedMs);
    }
  }
  return out.sort((a, b) => a - b);
}

/** Where a Stasis whose storing ended at `storedMs` was released. A ready
 * aura that comes off after the round's end was held through it. */
function stasisReleaseOf(
  unit: ICombatUnit,
  lives: StasisReadyLife[],
  storedMs: number,
  startMs: number,
  endMs: number,
): Pick<IStasisEvent, "releaseSeconds" | "unreleased"> {
  const life = lives.find(
    (l) =>
      !l.used &&
      l.appliedMs !== undefined &&
      Math.abs(l.appliedMs - storedMs) <= STASIS_READY_AFTER_STORED_MS,
  );
  // no ready aura in the log for it: the storing aura's end is all there is
  if (!life) return { releaseSeconds: (storedMs - startMs) / 1000 };
  life.used = true;
  if (life.removedMs === undefined || life.removedMs > endMs)
    return { releaseSeconds: undefined, unreleased: "held" };
  if (stasisReplayCasts(unit, life.removedMs).length === 0)
    return { releaseSeconds: undefined, unreleased: "lost" };
  return { releaseSeconds: (life.removedMs - startMs) / 1000 };
}

export function extractStasisEvents(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): IStasisEvent[] {
  const events: IStasisEvent[] = [];
  const readyLives = stasisReadyLives(unit);
  // A4 (user 2026-10-24): "held through the round" is read at the round's
  // end — a Solo Shuffle round is over at its deciding death, ~2 s before
  // the log ends, and a release in that gap is not the round's.
  const endMs = roundEndMs(combat);
  // one press of a spell the log writes under two ids (Verdant Embrace
  // 360995 / 361195) is one stored spell (b12bfef4)
  let lastBuffered: { name: string; ms: number } | undefined;
  let isBuffering = false;
  let startSeconds = 0;
  let bufferedSpells: string[] = [];
  let doseRemovals = 0;
  let lastStasisCastTimestamp = 0;
  // round-1 retest idx 18: an empowered spell logs its SUCCESS at the start
  // of the hold; a hold that ended in SPELL_EMPOWER_INTERRUPT released
  // nothing and stored nothing (0f894aee 4:22.965: a Dream Breath cut at
  // 4:23.30, no dose taken — read as a stored Dream Breath)
  const unreleased = (empowerSpans(unit) ?? []).filter((h) => h.interrupted);
  const unreleasedEmpowerAt = (spellId: string, ms: number): boolean =>
    unreleased.some(
      (h) => h.spellId === spellId && Math.abs(h.startMs - ms) <= 50,
    );

  // We scan aura events (for boundaries and stored-spell doses) and cast events
  // (for the buffered spell names).
  // The storing aura is re-broadcast mid-store (REMOVED and APPLIED in one
  // ms; sample 119: 23:13:54.090) — one storing window, not two: split, the
  // second half has no dose and no event, and its ready aura reads as a
  // Stasis stored before the round.
  const mergedEvents = [
    ...dropAuraRebroadcasts(unit.auraEvents),
    ...unit.spellCastEvents,
  ]
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        e.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
        e.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE ||
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
    .sort((a, b) => {
      if (a.logLine.timestamp !== b.logLine.timestamp) {
        return a.logLine.timestamp - b.logLine.timestamp;
      }
      // At the same ms: count storage casts and doses before the final removal,
      // so a spell cast at the exact ms Stasis is released is still captured.
      const getPriority = (event: string) => {
        if (event === LogEvent.SPELL_AURA_APPLIED) return 0;
        if (event === LogEvent.SPELL_CAST_SUCCESS) return 1;
        if (event === LogEvent.SPELL_AURA_REMOVED_DOSE) return 2;
        if (event === LogEvent.SPELL_AURA_REMOVED) return 3;
        return 4;
      };
      return getPriority(a.logLine.event) - getPriority(b.logLine.event);
    });

  for (const e of mergedEvents) {
    if (
      e.spellId === STASIS_SPELL_ID &&
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS
    ) {
      lastStasisCastTimestamp = e.logLine.timestamp;
    }

    if (
      e.spellId === STASIS_SPELL_ID &&
      e.logLine.event === LogEvent.SPELL_AURA_APPLIED
    ) {
      isBuffering = true;
      startSeconds = (e.logLine.timestamp - combat.startTime) / 1000;
      bufferedSpells = [];
      doseRemovals = 0;
    } else if (
      e.spellId === STASIS_SPELL_ID &&
      e.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      isBuffering
    ) {
      // The final removal is itself one stored-spell consumption when doses preceded it.
      const dosedCount = doseRemovals > 0 ? doseRemovals + 1 : doseRemovals;
      const storedCount = Math.max(bufferedSpells.length, dosedCount);
      // A real release consumes stored stacks, which in the log fire as
      // SPELL_AURA_REMOVED_DOSE before the final removal. Any dose removal therefore
      // proves a genuine release — this captures partial 2-stack releases (1 dose),
      // not just full 3-stack auto-releases, while still excluding expiration/death
      // (no doses). isManualRelease is kept as a defensive fallback for the synthetic
      // case where the release recast shares the removal timestamp.
      const isManualRelease = lastStasisCastTimestamp === e.logLine.timestamp;
      const hasConsumption = doseRemovals > 0;

      if (isManualRelease || hasConsumption) {
        events.push({
          startSeconds,
          storedSeconds: (e.logLine.timestamp - combat.startTime) / 1000,
          ...stasisReleaseOf(
            unit,
            readyLives,
            e.logLine.timestamp,
            combat.startTime,
            endMs,
          ),
          spells: [...bufferedSpells],
          storedCount,
        });
      }
      isBuffering = false;
    } else if (
      isBuffering &&
      e.spellId === STASIS_SPELL_ID &&
      e.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE
    ) {
      doseRemovals += 1;
    } else if (
      isBuffering &&
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      e.spellId &&
      STASIS_STORABLE_HEAL_IDS.has(e.spellId) &&
      // a copy or a later stage of another press is no stored spell — the
      // press predicate's own list (`COPY_CAST_IDS`; fact5 D3, 04a1bde9: a
      // Verdant Embrace's 361195 landed 746 ms after its 360995, past the
      // twin window, and read as a second stored Verdant Embrace)
      !COPY_CAST_IDS.has(e.spellId) &&
      bufferedSpells.length < 3 &&
      !unreleasedEmpowerAt(e.spellId, e.logLine.timestamp)
    ) {
      const name = getEnglishSpellName(e.spellId, e.spellName ?? "Unknown");
      const twin =
        lastBuffered !== undefined &&
        lastBuffered.name === name &&
        e.logLine.timestamp - lastBuffered.ms <= STASIS_TWIN_CAST_MS;
      lastBuffered = { name, ms: e.logLine.timestamp };
      if (!twin) bufferedSpells.push(name);
    }
  }

  // A ready aura no storing window of this round led to: stored before the
  // round (141470d0: ready from 2.4 s, no 370537 press in the log). When it
  // was released is in the log; what it held is not (`storedBeforeRound`).
  for (const life of readyLives) {
    if (life.used) continue;
    const storedSeconds =
      life.appliedMs === undefined
        ? 0
        : Math.max(0, (life.appliedMs - combat.startTime) / 1000);
    const held = life.removedMs === undefined || life.removedMs > endMs;
    // came off with nothing cast after it: the Evoker died holding it
    if (!held && stasisReplayCasts(unit, life.removedMs!).length === 0)
      continue;
    events.push({
      startSeconds: storedSeconds,
      storedSeconds,
      releaseSeconds: held
        ? undefined
        : (life.removedMs! - combat.startTime) / 1000,
      ...(held ? { unreleased: "held" as const } : {}),
      storedBeforeRound: true,
      spells: [],
      storedCount: 0,
    });
  }

  return events.sort((a, b) => a.storedSeconds - b.storedSeconds);
}
