/**
 * scan5/t431.ts — ticket T431 (GH #252 A1): a burst window's response span
 * stops at the round's end.
 *
 * THIS SCAN RE-RUNS THE ENGINE: its numbers are the checkout's. The windows
 * and their response lists are the engine's (`burstWindowDecisionPoints`);
 * each response's instant is the one the engine tested against the span
 * (`memberAtMs`: a press's own instant, a landed control's
 * `landedControlMemberAtMs`); the round's end is the burst readers' own
 * (`roundDamageEndMs`, T237 / ruling R111), read off the round here, not off
 * the decision point; "past the end" is `isPastRoundEnd` (strictly after).
 *
 *  - `burstResponsePastRoundEnd`: no response of a window is past the
 *    round's end. A Solo Shuffle round's log runs on for ~2 s after the
 *    deciding death, and a press in that tail read `answered with …`. Kind
 *    = the response's category, and whether it carried the verdict: `… the
 *    window's only credited answer` when the producer credits it for the
 *    pressured unit (`pressDidNotReachPressured`), credits no response
 *    inside the round, and the window has no kite (codex 85-tk-L3-T431-1
 *    #8: a late Void Shield the producer ignored was labelled the only
 *    response of a window that was unanswered either way). Counted: every
 *    response of a window.
 *  - `burstResponseSpanCutAtRoundEnd` (inventory): windows whose 8 s reach
 *    past the round's end, by bracket — how many spans the cut shortens.
 *    Counted: every window.
 */
import {
  burstResponseSpanMs,
  type burstWindowDecisionPoints,
  pressDidNotReachPressured,
} from "@gladlog/analysis/src/analysis/burstWindowDecisionPoints";
import {
  isPastRoundEnd,
  roundDamageEndMs,
  SOLO_SHUFFLE_BRACKET,
} from "@gladlog/analysis/src/utils/roundEnd";

import type { IRoundCtx } from "./ctx";
import { roundBurstDecisionPoints } from "./perRound";

export const CHECKS = [
  "burstResponsePastRoundEnd",
  "burstResponseSpanCutAtRoundEnd",
] as const;

const CUT_KINDS = [
  "Solo Shuffle: the 8 s reach past the round's end",
  "other bracket: the 8 s reach past the round's end",
] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set(
  CUT_KINDS.map((k) => `burstResponseSpanCutAtRoundEnd|${k}`),
);

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  let points: ReturnType<typeof burstWindowDecisionPoints>;
  try {
    points = roundBurstDecisionPoints(ctx, owner.reaction);
  } catch {
    return;
  }
  if (typeof ctx.legacy?.endTime !== "number") return;
  const endMs = roundDamageEndMs(ctx.legacy);
  const sec = (ms: number): number => (ms - ctx.start) / 1000;
  const at = (ms: number): string => sec(ms).toFixed(2);
  const shuffle = ctx.legacy.startInfo?.bracket === SOLO_SHUFFLE_BRACKET;
  for (const p of points) {
    const fact = `${ctx.roundKey}|${owner.reaction}|${p.tSec}`;
    ctx.bump("burstResponseSpanCutAtRoundEnd");
    const uncut = burstResponseSpanMs(p.tMs, p.leadMs, undefined);
    if (isPastRoundEnd(sec(uncut.w1), sec(endMs)))
      ctx.violate(
        "burstResponseSpanCutAtRoundEnd",
        CUT_KINDS[shuffle ? 0 : 1],
        p.tMs,
        fact,
        `window at ${p.tSec}s (${p.leadCd.spellName}); the round ends ${at(endMs)}s; responded ${p.responded}`,
      );
    const past = (r: (typeof p.responseCasts)[number]): boolean =>
      r.memberAtMs !== undefined &&
      isPastRoundEnd(sec(r.memberAtMs), sec(endMs));
    // the producer's own credit (`responded`): a response the pressured
    // unit's verdict counts, or a kite
    const credited = (r: (typeof p.responseCasts)[number]): boolean =>
      !p.pressured || !pressDidNotReachPressured(p.pressured, r);
    const answeredInside =
      p.responses.kite ||
      p.responses.attackerMoved ||
      p.responseCasts.some((r) => !past(r) && credited(r));
    for (const r of p.responseCasts) {
      ctx.bump("burstResponsePastRoundEnd");
      if (r.memberAtMs === undefined) {
        ctx.violate(
          "burstResponsePastRoundEnd",
          "a response with no instant",
          p.tMs,
          `${fact}|${r.casterName}|${r.spellId}|${r.tSec}`,
          `window at ${p.tSec}s: ${r.casterName} ${r.spellName} (${r.category})`,
        );
        continue;
      }
      if (!past(r)) continue;
      ctx.violate(
        "burstResponsePastRoundEnd",
        `a ${r.category} past the round's end${credited(r) && !answeredInside ? ", the window's only credited answer" : ""}`,
        r.memberAtMs,
        `${fact}|${r.casterName}|${r.spellId}|${r.memberAtMs}`,
        `window at ${p.tSec}s (${p.leadCd.spellName}): ${r.casterName} ${r.spellName} (${r.category}) at ${at(r.memberAtMs)}s, printed ${r.latencySec}s; the round ended ${at(endMs)}s; responded ${p.responded}`,
      );
    }
  }
}
