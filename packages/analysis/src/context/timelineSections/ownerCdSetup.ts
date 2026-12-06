/**
 * What the owner's cooldown lines need, computed once before [YOU] [CD]: the
 * casts that get a [HEALING] block (F114), the cooldown buffs that fade
 * ([BUFF FADED]), the owner's CC summary, the hard-CC / stun tags for actions
 * taken while CC'd (B145) and the interrupt-immunity windows of the owner's PvP
 * talents (B139). Later sections (healer gap-filler, [TEAM] [CD]) use them too.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`, and the six results come back
 * to the caller. Output is pinned by the 605-file acceptanceCapture context hash.
 */
import { castEndedCcWindow } from "../../utils/ccTrinketAnalysis";
import { cdIsProcOnly } from "../../utils/cooldowns";
import { isStunCcInstance } from "../../utils/drAnalysis";
import { ownerBuffWindow, pressedBuffSeconds } from "../../utils/enemyCDs";
import {
  interruptImmuneNoteAt,
  interruptImmuneWindows as interruptImmuneWindowsOf,
} from "../../utils/talentBehaviors";
import {
  computeHealingInWindow,
  extractOwnerCDBuffExpiry,
  HEALING_WINDOW_EARLY_CD_SECONDS,
  HEALING_WINDOW_MIN_HPS,
  pressGetsHealingBlock,
} from "../timelineHelpers";
import type { TimelineCtx } from "./ctx";

export function prepareOwnerCdContext(
  ctx: Pick<
    TimelineCtx,
    | "ownerCDs"
    | "owner"
    | "matchStartMs"
    | "friends"
    | "enemies"
    | "ccTrinketSummaries"
    | "matchEndMs"
    | "roundEndAtMs"
  >,
) {
  const {
    ownerCDs,
    owner,
    matchStartMs,
    friends,
    enemies,
    ccTrinketSummaries,
    matchEndMs,
    roundEndAtMs,
  } = ctx;

  // F114 (Variant C): precompute which amplifier-spell casts get a [HEALING] block.
  // Per spell, emit only the first eligible cast and the worst subsequent eligible
  // cast (score = overhealPct * 1000 - maxBucketHps; higher = worse). Casts
  // suppressed by the early-low-activity gate are never eligible.
  const healingEmissionTimes = new Map<string, Set<number>>();
  const roundPlayers = [...friends, ...(enemies ?? [])];
  for (const cd of ownerCDs) {
    if (!pressGetsHealingBlock(cd.spellId, owner)) continue;
    // A proc-only entry's "casts" are aura activations, not presses — no
    // [HEALING] verdict on something nobody chose (round 3 N5).
    if (cdIsProcOnly(cd)) continue;
    if (!pressedBuffSeconds(cd.spellId, owner)) continue;
    const eligible: { timeSeconds: number; score: number }[] = [];
    for (const cast of cd.casts) {
      const fromMs = matchStartMs + cast.timeSeconds * 1000;
      // where the buff was seen to end, else the official length (work
      // order 2026-10-15 #8), never past the round's end (R164) — the
      // [HEALING] block reads the same window (`ownerBuffWindow`)
      const toMs = ownerBuffWindow(
        owner,
        cd.spellId,
        fromMs,
        roundPlayers,
        matchStartMs,
        matchEndMs,
        roundEndAtMs,
      )!.toMs;
      // a press at or after the round's end has no window left: it is no
      // candidate (review 85-tk-L3-T516-4 #2 — scoring as an empty block it
      // could displace a printable one; 1215: 6 such presses)
      if (toMs <= fromMs) continue;
      const healStats = computeHealingInWindow(owner.healOut, fromMs, toMs);
      const maxBucketHps =
        healStats && healStats.buckets.length > 0
          ? Math.max(...healStats.buckets.map((b) => b.hps))
          : 0;
      const isEarlyLowActivity =
        cast.timeSeconds < HEALING_WINDOW_EARLY_CD_SECONDS &&
        maxBucketHps < HEALING_WINDOW_MIN_HPS;
      if (isEarlyLowActivity) continue;
      const score = (healStats?.overhealPct ?? 0) * 1000 - maxBucketHps;
      eligible.push({ timeSeconds: cast.timeSeconds, score });
    }
    if (eligible.length === 0) continue;
    const emit = new Set<number>([eligible[0].timeSeconds]);
    if (eligible.length > 1) {
      let worstIdx = 1;
      for (let i = 2; i < eligible.length; i++) {
        if (eligible[i].score > eligible[worstIdx].score) worstIdx = i;
      }
      emit.add(eligible[worstIdx].timeSeconds);
    }
    healingEmissionTimes.set(cd.spellId, emit);
  }

  // H13: computed once — used to confirm early-ended channels were a real kick/CC, not a
  // self-cancel/movement, without recomputing the find() per cast.
  const ownerCCSummary = ccTrinketSummaries.find(
    (s) => s.playerName === owner.name,
  );

  const cdExpiryEvents = extractOwnerCDBuffExpiry(
    ownerCDs,
    owner.id,
    friends,
    matchStartMs,
    owner,
    enemies,
    roundEndAtMs,
    ownerCCSummary,
  );

  // B145: an action taken while the owner is hard-CC'd (stun/incap) is NOT a free choice — the game
  // allowed it because it was a usable-while-stunned defensive, a PvP trinket, or an immune channel
  // (verified against raw logs: e.g. Emerald Communion channels through a full Hammer of Justice stun).
  // Tag [YOU] [CD]/[CAST] lines with the CC so the model reads a forced/immune action as such rather
  // than judging its timing as elective.
  const CC_VERB: Record<string, string> = {
    Stun: "stunned",
    Incapacitate: "incapacitated",
  };
  function ownerHardCcTagAt(timeSeconds: number): string {
    if (!ownerCCSummary) return "";
    for (const cc of ownerCCSummary.ccInstances) {
      // a stun by mechanic with no DR family (Infernal Awakening) is
      // "stunned" too — the one stun predicate (F15 C9, codex 20-F15-12)
      const verb = isStunCcInstance(cc)
        ? CC_VERB["Stun"]
        : cc.drInfo
          ? CC_VERB[cc.drInfo.category]
          : undefined;
      if (!verb) continue;
      if (
        timeSeconds > cc.atSeconds &&
        timeSeconds < cc.atSeconds + cc.durationSeconds
      ) {
        return ` [while ${verb}: ${cc.spellName}]`;
      }
    }
    return "";
  }
  // Triage enemy-def F-E20: "stunned at the cast" for the cheaper-alternative
  // note. The tag above is strict-inside; a cast that ENDED the stun (Divine
  // Shield out of Hammer of Justice) is logged a millisecond after the stun's
  // REMOVED and matches no instance strictly, so it also counts when it is
  // the cast that ended a stun (`castEndedCcWindow`, the predicate of the
  // `[CC ON TEAM]` break note). Stun only: the usable-while table has no
  // incapacitate dimension.
  const ownerStunWindows = (ownerCCSummary?.ccInstances ?? [])
    .filter(isStunCcInstance)
    .map((cc) => ({
      cc,
      applyMs: matchStartMs + Math.round(cc.atSeconds * 1000),
      removeMs:
        matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000),
    }));
  /** The stun auras the owner was under at this cast (same test as
   * `ownerStunnedAtCast`) — what a school-limited purge is checked against
   * (ruling U-T1: Blessing of Protection ends a physical stun only). */
  function ownerStunIdsAtCast(timeSeconds: number): string[] {
    const castMs = matchStartMs + Math.round(timeSeconds * 1000);
    return ownerStunWindows
      .filter(
        (w) =>
          (timeSeconds > w.cc.atSeconds &&
            timeSeconds < w.cc.atSeconds + w.cc.durationSeconds) ||
          castEndedCcWindow(w, castMs),
      )
      .map((w) => w.cc.spellId);
  }
  function ownerStunnedAtCast(timeSeconds: number): boolean {
    return ownerStunIdsAtCast(timeSeconds).length > 0;
  }

  // B139: when a kick could not land on the owner (`unitAuraBlocksInterrupt`: DB2's interrupt immunities,
  // Obsidian Scales only with Obsidian Mettle). Used to correct the "enemy interrupts UP" note on the owner's
  // channels — a kick that cannot land is not a risk.
  const interruptImmuneWindows = interruptImmuneWindowsOf(
    owner,
    { startTime: matchStartMs, endTime: matchEndMs },
    new Map(roundPlayers.map((u) => [u.id, u])),
  );
  function ownerInterruptImmuneNoteAt(timeSeconds: number): string | undefined {
    return interruptImmuneNoteAt(
      interruptImmuneWindows,
      matchStartMs + timeSeconds * 1000,
    );
  }

  // exported: returned to the caller (GH #116)
  return {
    healingEmissionTimes,
    cdExpiryEvents,
    ownerCCSummary,
    ownerHardCcTagAt,
    ownerStunnedAtCast,
    ownerStunIdsAtCast,
    ownerInterruptImmuneNoteAt,
  };
}
