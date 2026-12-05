import { buildDampeningEvents, getInitialDampening } from "@gladlog/analysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { toLegacySafe } from "./legacySource";
import { sourceMemo } from "./sourceMemo";
import type { ReportSource } from "./types";

/**
 * Dampening series on a 1s grid (backlog #11a). This has a LIVE consumer: the
 * replay page's "衰减 N%" scrub readout in ReplayView (via dampeningAt), so the
 * values here must be exact at the event timestamps — no rounding or grid
 * error.
 *
 * An earlier version (#10 T2, first cut) wrongly used
 * computeDampeningTimeline's 30s change-point sampling as the implementation —
 * that is sparse sampling designed for the AI text context summary, and reusing
 * it here coarsened the replay's live dampening readout onto a 30s grid. That
 * was a real regression and has been reverted.
 *
 * The right approach: consume buildDampeningEvents directly (the same event
 * table getDampeningPercentage uses — single-source predicate) plus
 * getInitialDampening (the same initial-value rule, rather than a second copy
 * of the rule table), then forward-fill the already-sorted event table into one
 * point per second with a monotonic pointer — the table is built exactly once
 * (O(events)), so the whole thing is O(events + seconds) instead of the old
 * implementation's O(events × seconds) ("call getDampeningPercentage every
 * second, and have that function rebuild buildDampeningEvents internally").
 *
 * For the final second (tS === durationS) the query boundary is the exact
 * legacy.endTime rather than startTime + durationS*1000: durationS is floored
 * to whole seconds, so a match can end with a <1s remainder, and a dampening
 * change inside that remainder (e.g. a dose triggering just before the end)
 * would be missed on a whole-second boundary. Using the exact endTime
 * guarantees this last cell reflects the true value at the moment the match
 * ended.
 *
 * The series starts at 0:00 with getInitialDampening's value: 10 in 3v3 / Solo
 * Shuffle; in 2v2 the value derived from the round's first logged stack (one
 * dose below it — the number the prompt prints for those seconds, FT-T13
 * D11). A 2v2 round whose log printed no stack has none (null) and its series
 * is empty. Seconds stay contiguous from the first point on.
 */
function deriveDampeningSeriesUncached(
  source: ReportSource,
): Array<{ tS: number; pct: number }> {
  try {
    const legacy = toLegacySafe(source);
    const players = Object.values(legacy.units).filter((u) => u.info);
    if (players.length === 0) return [];
    const bracket = (source as { bracket?: string }).bracket ?? "3v3";
    const durationS = Math.max(
      1,
      Math.floor((legacy.endTime - legacy.startTime) / 1000),
    );
    // the log owner's team's doses, the rules from the whole roster (the
    // prompt's reading — fact1215 R11: the teams tick apart)
    const ownSide = players.filter(
      (u) => u.reaction === CombatUnitReaction.Friendly,
    );
    const team = ownSide.length > 0 ? ownSide : players;
    const events = buildDampeningEvents(team); // sorted event table, built once
    const fallback = getInitialDampening(bracket, team, players);
    const out: Array<{ tS: number; pct: number }> = [];
    let idx = 0;
    let cur = fallback;
    for (let s = 0; s <= durationS; s++) {
      const boundary =
        s === durationS ? legacy.endTime : legacy.startTime + s * 1000;
      while (idx < events.length && events[idx]!.timestamp <= boundary) {
        cur = events[idx]!.stacks;
        idx++;
      }
      if (cur !== null) out.push({ tS: s, pct: cur });
    }
    return out;
  } catch {
    return [];
  }
}

/** The current dampening at the playback clock (the latest sample at or before
 *  t) — null when the series is empty (a 2v2 round that logged no stack),
 *  where no value is known. */
export function dampeningAt(
  series: Array<{ tS: number; pct: number }>,
  tS: number,
): number | null {
  if (series.length === 0) return null;
  if (series[0]!.tS > 0 && tS < series[0]!.tS) return null;
  let cur = series[0]!.pct;
  for (const p of series) {
    if (p.tS > tS) break;
    cur = p.pct;
  }
  return cur;
}

/** deriveDampeningSeriesUncached, kept per source object across mounts (see sourceMemo.ts). */
export function deriveDampeningSeries(
  source: ReportSource,
): ReturnType<typeof deriveDampeningSeriesUncached> {
  return sourceMemo(source, "deriveDampeningSeries", () =>
    deriveDampeningSeriesUncached(source),
  );
}
