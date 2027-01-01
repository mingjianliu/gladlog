// The note a death carries for an enemy channel that began on the victim
// shortly before it (`ReviewDecisions.attach`), and the facts in it.
//
// Advice repair N2 (2026-12-28). The note used to give the channel's start
// and "Interruptibility, readiness, form, range, sight and freedom to act
// need separate evidence", and the final check asked the model to discuss
// the channel and a possible interrupt. The log already answers three of
// those, and the cards went wrong on exactly them — frozen solo-shuffle
// sample, 30 rounds, 5 channel notes in 4 rounds, every one with at least
// one: no interrupt in the player's kit (2; one card listed the player as
// the one to interrupt), the caster interrupt-immune (2), the player under
// control for the whole stretch or from 0.2 s into it (5), the channel begun
// 0.143 s before the death (1). The note now states them, each read through
// the predicate its own line uses.
//
// "The opportunity" below is the time a kick of this channel had: from the
// channel's cast to its end or the death, whichever came first.
//
// Not this note's to settle: the intervals are the shared readers' own. A
// removal row that finds no pending application of its own caster closes
// the earliest pending one of that spell (`matchPendingCcKey`, the shared CC
// pairing since 2026-08-02), so a duplicated REMOVED can end another
// caster's control early for every reader of those intervals, this one
// included (independent review of N2, round 4 — left to a ruling on the
// shared rule).
import type { ICombatUnit } from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { WARLOCK_SPEC_IDS } from "../data/warlockPets";
import {
  cannotCastIntervalsForSpells,
  enemySourceIds,
} from "../utils/cannotCastIntervals";
import { interruptForUnit, observedOwnerKick } from "../utils/enemyInterrupts";
import { recordProductionFailure } from "../utils/productionDiagnostics";
import { type Say, toldAmong, toldOf } from "../utils/stackReadiness";
import { interruptImmuneWindows } from "../utils/talentBehaviors";

/** A stretch of the opportunity the player's interrupt was stopped in,
 * round-relative seconds, clipped to the opportunity. */
export interface ChannelNoteBlock {
  fromS: number;
  toS: number;
  spell: string;
  /** `toS` is no logged release: the aura has no removal row and the
   * interval ends at its official length (`castBlockingAuraIntervals`' cap
   * on a missing REMOVED — the interval's own `endLogged`). Only set when
   * that end falls inside the opportunity — an end clipped to the
   * opportunity claims no release. */
  assumedEnd?: true;
  /** …nor is it the official length: the action stack worked it out
   * (`NamedCannotCastInterval.workedOutEnd`). Set as `assumedEnd` is, and
   * instead of it. */
  workedOutEnd?: true;
}

export interface ChannelNoteFacts {
  caster: string;
  spell: string;
  recipient: string;
  /** the channel's own cast, round-relative seconds */
  atS: number;
  /** from the channel's cast to the death */
  beforeDeathS: number;
  /** the channel's end, when it ended before the death */
  endedAtS?: number;
  /**
   * The player's interrupt: `interruptForUnit`, else a press the log shows
   * (`observedOwnerKick` — the [RES] reader's order). `"none"`: neither, and
   * no pet kit to hide one. `"unknown"`: neither, for a Warlock — the
   * interrupt is the pet's, and a pet that never used it this round shows
   * nothing.
   */
  interrupt: { name: string; confirmed: boolean } | "none" | "unknown";
  /** a kick could not land on the caster at the cast
   * (`interruptImmuneWindows`): why — every immunity of the unbroken
   * stretch inside the opportunity, in order — for how long from the cast
   * (back-to-back and overlapping windows are one stretch,
   * `interruptImmuneLeftS`' rule), and whether that covers the opportunity */
  casterImmune?: {
    reason: string;
    leftS: number;
    whole: boolean;
    /** the stretch's end is no logged removal: the aura it is the end of
     * (named here — not always the last one listed in `reason`) has no
     * removal row and ends at its official length (the window's
     * `inferredEnd`). Only set when that end falls inside the opportunity. */
    assumedEndOf?: string;
  };
  /** the caster's interrupt immunities that began later in the opportunity,
   * each unbroken stretch clipped to it, in time order (`assumedEndOf` as
   * on `casterImmune`) */
  casterImmuneLater?: Array<{
    fromS: number;
    toS: number;
    reason: string;
    assumedEndOf?: string;
  }>;
  /** where in the opportunity the player's interrupt was stopped
   * (`cannotCastIntervalsForSpells` asked about that interrupt: a silence
   * does not stop a physical kick, a school lockout stops one of its school,
   * a pet's interrupt reads the pet), in time order. Empty when the player
   * has no known interrupt to ask about. */
  ownerBlocked: ChannelNoteBlock[];
  /** `ownerBlocked` covers the opportunity end to end */
  ownerBlockedWhole: boolean;
  /** seconds of the opportunity in which the caster was not interrupt-immune
   * and the player's interrupt was not stopped — the two read together. 0
   * for a channel that ended in the millisecond it began. Without a known
   * interrupt: the seconds outside the immunity. */
  openS?: number;
}

const sec = (s: number) => String(Number(s.toFixed(3)));

/**
 * What the log shows about interrupting `enemy`'s channel cast at `castMs`
 * (ended at `channelEndMs`) before the death at `deathMs`. Each fact from
 * the predicate its own prompt line reads; a builder that throws leaves its
 * fact out (optional evidence never removes the note). Every time printed is
 * inside the opportunity, so an aura with no REMOVED (an inferred or open
 * end) never prints as a measured release.
 */
export function channelInterruptFacts(
  combat: {
    startTime: number;
    endTime: number;
    units: Readonly<Record<string, ICombatUnit>>;
  },
  owner: ICombatUnit,
  enemy: ICombatUnit,
  castMs: number,
  channelEndMs: number,
  deathMs: number,
): Pick<
  ChannelNoteFacts,
  | "interrupt"
  | "casterImmune"
  | "casterImmuneLater"
  | "ownerBlocked"
  | "ownerBlockedWhole"
  | "endedAtS"
  | "openS"
> {
  // a channel that ended in the millisecond it began had no opportunity:
  // its end is not moved to the death
  const endMs =
    Number.isFinite(channelEndMs) && channelEndMs < deathMs
      ? Math.max(channelEndMs, castMs)
      : deathMs;
  const rel = (ms: number) => (ms - combat.startTime) / 1000;
  const kick = interruptForUnit(owner) ?? observedOwnerKick(owner);
  /** what shut the opportunity, piece by piece, for `openS` */
  const shut: Array<{ from: number; to: number }> = [];

  let casterImmune: ChannelNoteFacts["casterImmune"];
  let casterImmuneLater: NonNullable<ChannelNoteFacts["casterImmuneLater"]> =
    [];
  try {
    // every immunity inside the opportunity, clipped to it, as unbroken
    // stretches (`interruptImmuneLeftS`' rule: back-to-back and overlapping
    // windows are one) — each with the reasons of its own windows only
    const stretches: Array<{
      from: number;
      to: number;
      reasons: string[];
      /** the reason of the window the stretch's end is the end of, when
       * that window has no removal row */
      inferredEndOf: string | undefined;
    }> = [];
    for (const w of [...interruptImmuneWindows(enemy, combat)].sort(
      (a, b) => a.from - b.from,
    )) {
      const from = Math.max(w.from, castMs);
      const to = Math.min(w.to, endMs);
      if (to <= from) continue;
      const cur = stretches[stretches.length - 1];
      // an end clipped to the opportunity claims no release of its own
      const inferredOf = w.inferredEnd && w.to < endMs ? w.reason : undefined;
      if (cur && from <= cur.to) {
        // the stretch ends where its last-ending window ends; two windows
        // ending together are logged if either is
        if (to > cur.to) {
          cur.to = to;
          cur.inferredEndOf = inferredOf;
        } else if (to === cur.to && inferredOf === undefined)
          cur.inferredEndOf = undefined;
        if (!cur.reasons.includes(w.reason)) cur.reasons.push(w.reason);
      } else
        stretches.push({
          from,
          to,
          reasons: [w.reason],
          inferredEndOf: inferredOf,
        });
    }
    shut.push(...stretches);
    const atCast = stretches[0]?.from === castMs ? stretches[0] : undefined;
    if (atCast)
      casterImmune = {
        reason: atCast.reasons.join(", then "),
        leftS: (atCast.to - castMs) / 1000,
        whole: atCast.to >= endMs,
        ...(atCast.inferredEndOf !== undefined
          ? { assumedEndOf: atCast.inferredEndOf }
          : {}),
      };
    casterImmuneLater = stretches
      .filter((s) => s !== atCast)
      .map((s) => ({
        fromS: rel(s.from),
        toS: rel(s.to),
        reason: s.reasons.join(", then "),
        ...(s.inferredEndOf !== undefined
          ? { assumedEndOf: s.inferredEndOf }
          : {}),
      }));
  } catch {
    recordProductionFailure("channelNote.casterImmunity");
    casterImmune = undefined;
    casterImmuneLater = [];
  }

  let ownerBlocked: ChannelNoteBlock[] = [];
  let ownerBlockedWhole = false;
  // what stopped them turns on something nothing is said of (`untold`): the
  // note says neither that nor what it left open
  let ownerUntold = false;
  // only for an interrupt the player is known to have: the note does not
  // say what stopped a button it cannot say they hold
  if (kick?.confirmed && endMs > castMs) {
    try {
      const units = Object.values(combat.units);
      const enemyPlayers = units.filter(
        (u) => u.info && u.reaction !== owner.reaction,
      );
      const read = (say: Say) =>
        cannotCastIntervalsForSpells(
          owner,
          enemySourceIds(enemyPlayers, units),
          [kick.spellId],
          units,
          undefined,
          say,
        )
          .filter((iv) => iv.from < endMs && iv.to > castMs)
          .map((iv) => ({
            from: Math.max(iv.from, castMs),
            to: Math.min(iv.to, endMs),
            spell: getEnglishSpellName(iv.spellId),
            // an end inside the opportunity with no row behind it: a lockout
            // and the player's own state end by rule, an aura by its removal
            // (`endLogged`, the interval builder's own provenance)
            assumedEnd:
              iv.to < endMs && !iv.lockout && !iv.self && !iv.endLogged,
            workedOut: !!iv.workedOutEnd,
          }))
          // (how an end the note says nothing of was found is no difference)
          .map((p) => (p.assumedEnd ? p : { ...p, workedOut: false }))
          // an aura applied and removed in one millisecond stopped nothing
          .filter((p) => p.to > p.from)
          .sort((a, b) => a.from - b.from);
      // covered end to end, and by what
      const wholeBy = (say: Say): string | null => {
        const pieces = read(say);
        let covered = castMs;
        for (const p of pieces)
          if (p.from <= covered) covered = Math.max(covered, p.to);
        return pieces.length > 0 && covered >= endMs
          ? [...new Set(pieces.map((p) => p.spell))].join()
          : null;
      };
      const whole = toldOf(wholeBy);
      // (held from end to end whichever way: the pieces both readings have)
      const pieces = whole ? toldAmong(read) : toldOf(read);
      ownerUntold = !pieces;
      ownerBlockedWhole =
        !!whole &&
        [...new Set(pieces?.map((p) => p.spell))].join() === whole;
      if (whole) shut.push({ from: castMs, to: endMs });
      else shut.push(...(pieces ?? []));
      ownerBlocked = (pieces ?? []).map((p) => ({
        fromS: rel(p.from),
        toS: rel(p.to),
        spell: p.spell,
        ...(!p.assumedEnd
          ? {}
          : p.workedOut
            ? { workedOutEnd: true as const }
            : { assumedEnd: true as const }),
      }));
    } catch {
      recordProductionFailure("channelNote.ownerBlocks");
      ownerBlocked = [];
      ownerBlockedWhole = false;
    }
  }
  let shutMs = 0;
  let at = castMs;
  for (const p of [...shut].sort((a, b) => a.from - b.from)) {
    const from = Math.max(p.from, at);
    if (p.to > from) {
      shutMs += p.to - from;
      at = p.to;
    }
  }
  const openS = Math.max(0, endMs - castMs - shutMs) / 1000;
  return {
    interrupt: kick
      ? { name: kick.name, confirmed: kick.confirmed }
      : WARLOCK_SPEC_IDS.has(String(owner.spec))
        ? "unknown"
        : "none",
    ...(endMs < deathMs ? { endedAtS: rel(endMs) } : {}),
    ...(casterImmune ? { casterImmune } : {}),
    ...(casterImmuneLater.length ? { casterImmuneLater } : {}),
    ownerBlocked,
    ownerBlockedWhole,
    ...((!ownerUntold || openS === 0) && { openS }),
  };
}

/** Is a conditional check of the player's interrupt still open: a confirmed
 * interrupt, and some part of the opportunity in which a kick could land and
 * the player's interrupt was not stopped (`openS`: the immunity and the
 * player's own restrictions read together — an immunity that ran out under
 * a stun leaves nothing). One answer for the sentence and the evidence's
 * `interrupt` field. */
export function channelNoteNamesInterrupt(
  f: Pick<ChannelNoteFacts, "interrupt" | "openS">,
): boolean {
  return (
    typeof f.interrupt === "object" &&
    f.interrupt.confirmed &&
    f.openS !== undefined &&
    f.openS > 0
  );
}

/** The sentence of a note whose opportunity was shut end to end — what the
 * final check (`decisionNotes`) reads. */
export const CHANNEL_NOTE_NO_OPENING = "No moment of the channel was open to";

/** What a span's end says when no row of the log is behind it. */
const ASSUMED_END = " — no removal logged, its official length assumed";
const WORKED_OUT_END = " — that end is worked out, no removal logged at it";

/** The same for an immunity stretch: several auras can make one stretch, so
 * the one whose removal is missing is named unless it is the only one. */
const assumedEndOf = (w: { reason: string; assumedEndOf?: string }): string =>
  w.assumedEndOf === undefined
    ? ""
    : w.assumedEndOf === w.reason
      ? ASSUMED_END
      : ` — no removal of ${w.assumedEndOf} logged, its official length assumed`;

export function channelNote(f: ChannelNoteFacts): string {
  const until =
    f.endedAtS !== undefined ? "until the channel ended" : "until the death";
  const atOnce = f.endedAtS !== undefined && f.endedAtS <= f.atS;
  const parts = [
    `${f.caster} cast ${f.spell} (channel) on ${f.recipient} at ${sec(f.atS)}s, ${sec(f.beforeDeathS)}s before the death${f.endedAtS === undefined ? "" : atOnce ? "; the channel ended in the millisecond it began" : `; the channel ended at ${sec(f.endedAtS)}s`}.`,
  ];
  if (f.interrupt === "none") parts.push("You have no interrupt.");
  if (f.casterImmune)
    parts.push(
      f.casterImmune.whole
        ? `${f.caster} was interrupt-immune from that cast ${until} (${f.casterImmune.reason}).`
        : `${f.caster} was interrupt-immune at that cast and for ${sec(f.casterImmune.leftS)}s after it (${f.casterImmune.reason}${assumedEndOf(f.casterImmune)}).`,
    );
  if (f.casterImmuneLater?.length)
    parts.push(
      `${f.caster} was${f.casterImmune ? " also" : ""} interrupt-immune ${f.casterImmuneLater
        .map(
          (w) =>
            `from ${sec(w.fromS)}s to ${sec(w.toS)}s (${w.reason}${assumedEndOf(w)})`,
        )
        .join(", ")}.`,
    );
  if (
    typeof f.interrupt === "object" &&
    f.interrupt.confirmed &&
    f.ownerBlocked.length
  ) {
    const kick = f.interrupt.name;
    parts.push(
      f.ownerBlockedWhole
        ? `You could not use ${kick} from that cast ${until} (${[...new Set(f.ownerBlocked.map((b) => b.spell))].join(", ")}).`
        : `You could not use ${kick} ${f.ownerBlocked
            .map(
              (b) =>
                `from ${sec(b.fromS)}s to ${sec(b.toS)}s (${b.spell}${b.assumedEnd ? ASSUMED_END : b.workedOutEnd ? WORKED_OUT_END : ""})`,
            )
            .join(", ")}.`,
    );
  }
  if (typeof f.interrupt === "object" && f.interrupt.confirmed && f.openS === 0)
    parts.push(`${CHANNEL_NOTE_NO_OPENING} ${f.interrupt.name}.`);
  if (channelNoteNamesInterrupt(f))
    parts.push(
      `Check ${(f.interrupt as { name: string }).name} conditionally.`,
    );
  // nothing left to evidence about an interrupt the player does not have
  if (f.interrupt !== "none")
    parts.push(
      "Beyond what this note states, interruptibility, readiness, form, range, sight and freedom to act need separate evidence.",
    );
  return parts.join(" ");
}
