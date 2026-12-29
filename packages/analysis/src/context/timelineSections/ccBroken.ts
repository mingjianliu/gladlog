/**
 * [CC BROKEN] (#36(e)) — our own damage breaking our own CC, with the CC time
 * wasted when the remaining duration is known.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. Output is pinned by the 605-file
 * acceptanceCapture context hash.
 */
import { fmtTime } from "../../utils/renderGrid";
import type { TimelineCtx } from "./ctx";

/** The figure's words on a `[CC BROKEN]` line. */
export const CC_WASTED_WORDS = "of CC wasted";

/**
 * What `Ns of CC wasted` counts (advice repair 03, C12). The figure had no
 * legend and read as the free time the target gained: 66a29ad0 r0 1:33
 * printed `5.3s of CC wasted` for a Howl of Terror on a target that was
 * still stunned and died 1.1 s later. It is the broken aura's own remaining
 * time by its expected length (`ccRemainingSeconds`) — nothing else on the
 * target and nothing after the break is read. Legended only when a line
 * carries the figure (the F-C16 convention); the figure is unchanged. The
 * legend does not spell the bracketed tag: readers find the lines by it
 * (`matchTimeline.ccBreak.test.ts`, and no legend had carried it before).
 */
export const CC_BROKEN_WASTED_LEGEND =
  "  `Ns of CC wasted` at the end of a CC BROKEN line = what that one control had left by its expected length (its full duration at the DR it landed on, less the time it had run) — an estimate. Other control still on the target is not subtracted, and neither is the target's death or the round's end coming sooner: it is not the free time the target gained.";

export function emitCcBrokenEntries(
  ctx: Pick<TimelineCtx, "params" | "addEntry" | "actorLabel" | "enemyPid">,
): void {
  const { params, addEntry, actorLabel, enemyPid } = ctx;

  for (const ev of params.ccBreakEvents ?? []) {
    const early =
      ev.remainingSeconds != null
        ? ` — ${ev.remainingSeconds.toFixed(1)}s ${CC_WASTED_WORDS}`
        : "";
    // the breaker by the row's own source GUID: a pet's break reads
    // `2(BMHunter)'s pet's Kill Command` — `breakerName` is the owner's name
    // with a marker, which the roster label read as the owner alone and
    // without his spec tag (430 lines of the 605-file capture, 2026-10-11)
    const breaker = actorLabel(
      ev.breakerUnitName ?? ev.breakerName,
      "friendly",
      ev.breakerUnitId,
    );
    addEntry(
      ev.atSeconds,
      `${fmtTime(ev.atSeconds)}  [CC BROKEN]   ${breaker}'s ${ev.breakSpellName} broke own team's ${ev.ccSpellName} on ${enemyPid(ev.holderName)}${early}`,
    );
  }
}
