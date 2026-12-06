/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, healOut, spellCastEvents) */
/**
 * Pipeline T516 (branch review 85-tk-L3-T516-1 #1, REAL: a9cb90b3, a
 * pressed Ascendance read to its 6 s proc length; user ruling R163 keeps the
 * window on the cut round): the owner's buff window a `[HEALING]` block reads
 * — the press's observed end, else its official length.
 *
 *  - `healingWindowProcLength`: a hard press of a healing-block cooldown
 *    whose window falls back to the length a talent's proc runs, where the
 *    press runs longer (`buffFullDurationForCaster` without `pressed`,
 *    against the product's `pressedBuffSeconds`). Per owner press (a
 *    `SPELL_CAST_SUCCESS`) whose two fallbacks give different windows, the
 *    block's bucket text over each, over the round's heals: `printed on the
 *    proc length` (the page prints the proc-length text and not the pressed
 *    one) is the total; `not printed` / `same text` are out of it. The proc
 *    side's text is the uncut one bundle 1 printed (no R164 cut, no mark).
 *  - `healingBucketPastRoundEnd` (user ruling R164): a `[HEALING]` block
 *    whose window runs past the round's end (`roundEndMs`, the end the
 *    `[MANA]` line is cut at) and prints a bucket starting at or after it —
 *    a whole `0.0k HPS` bucket of a round that was over (the block the
 *    product renders without the cut, `renderHealingBlock`). Per owner press
 *    whose window (observed end, else the pressed length) passes the round's
 *    end with a whole bucket after it: `printed past the round's end` (the
 *    page prints that block) is the total.
 *  - `healingWindowEmptiedByRoundEnd` (measured; branch review
 *    85-tk-L3-T516-4 #2): a press at or after the round's end — its window
 *    empty after the R164 cut, scoring as an empty block in the emission
 *    choice. Counted: every press.
 *  - `healingBucketZeroWidthLabel` (measured; -4 #5): a window the round's
 *    end cut whose last bucket's end, printed to the tenth, equals its start
 *    (`10–10s: … (round over)`, its HPS over a few ms). Counted: every press
 *    the cut bites.
 */
import {
  computeHealingInWindow,
  pressGetsHealingBlock,
  renderHealingBlock,
} from "@gladlog/analysis/src/context/timelineHelpers";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import {
  observedCastEndMs,
  pressedBuffSeconds,
} from "@gladlog/analysis/src/utils/enemyCDs";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { LogEvent } from "@gladlog/parser-compat";

import type { IRoundCtx } from "./ctx";

export const CHECKS = [
  "healingWindowProcLength",
  "healingBucketPastRoundEnd",
  "healingWindowEmptiedByRoundEnd",
  "healingBucketZeroWidthLabel",
] as const;

export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "healingWindowEmptiedByRoundEnd",
  "healingBucketZeroWidthLabel",
]);

export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "healingWindowProcLength|not printed",
  "healingWindowProcLength|same text",
]);

// the product's renderer (`renderHealingBlock`, ownerCd.ts)
const bucketText = (
  healOut: unknown,
  fromMs: number,
  toMs: number,
  roundOver = false,
) =>
  renderHealingBlock(
    computeHealingInWindow(healOut as never, fromMs, toMs),
    roundOver,
  );

export function run(ctx: IRoundCtx): void {
  const round: any = ctx.legacy;
  const owner: any = (ctx as any).owner;
  if (!owner?.info) return;
  const players = (Object.values(round.units ?? {}) as any[]).filter(
    (u) => u.info,
  );
  // the round's end the [MANA] line is cut at (setup.ts `roundEndAtMs`)
  const roundEnd = roundEndMs(
    {
      endTime: round.endTime,
      startInfo: { bracket: round.startInfo?.bracket },
    },
    players,
  );
  const rel = (ms: number) => ((ms - round.startTime) / 1000).toFixed(2);
  for (const e of owner.spellCastEvents ?? []) {
    if (e.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (!pressGetsHealingBlock(e.spellId, owner)) continue;
    const procS = buffFullDurationForCaster(e.spellId, owner);
    if (!procS) continue;
    // the product's fallback (`pressedBuffSeconds`) against the proc's
    const pressS = pressedBuffSeconds(e.spellId, owner) ?? procS;
    const fromMs: number = e.timestamp;
    // the product's window (ownerCdSetup / ownerCd): the observed end on
    // the cut round, else the fallback length
    const end = (s: number) =>
      observedCastEndMs(
        owner,
        e.spellId,
        fromMs,
        players,
        round.startTime,
        round.endTime,
      ) ?? fromMs + s * 1000;
    // R164: the window read to its end with no cut at the round's end
    const rawTo = end(pressS);
    if (rawTo > roundEnd) {
      const h = computeHealingInWindow(owner.healOut as never, fromMs, rawTo);
      const past = (h?.buckets ?? []).filter(
        (b) => fromMs + b.fromSeconds * 1000 >= roundEnd,
      );
      if (past.length > 0) {
        ctx.bump("healingBucketPastRoundEnd");
        const t = bucketText(owner.healOut, fromMs, rawTo);
        if (ctx.lines.some((l) => l.includes(`[HEALING]    ${t}`)))
          ctx.violate(
            "healingBucketPastRoundEnd",
            "printed past the round's end",
            fromMs,
            `${owner.id}:${e.spellId}:${fromMs}`,
            `${e.spellName ?? e.spellId} pressed ${rel(fromMs)}s: window to ${rel(rawTo)}s, the round over at ${rel(roundEnd)}s; ${past.length} bucket(s) after it | ${t}`,
          );
      }
    }
    // -4 #2: a press the round's end empties
    ctx.bump("healingWindowEmptiedByRoundEnd");
    if (fromMs >= roundEnd)
      ctx.violate(
        "healingWindowEmptiedByRoundEnd",
        "press at or after the round's end",
        fromMs,
        `${owner.id}:${e.spellId}:${fromMs}`,
        `${e.spellName ?? e.spellId} pressed ${rel(fromMs)}s, the round over at ${rel(roundEnd)}s`,
      );
    // -4 #5: the cut's last bucket labelled with no width
    if (rawTo > roundEnd && roundEnd > fromMs) {
      ctx.bump("healingBucketZeroWidthLabel");
      // the product's text for the cut window: a bucket labelled `N–Ns:`
      const t = bucketText(owner.healOut, fromMs, roundEnd, true);
      const zero = t
        .split(" | ")
        .find((part) => /^(\d+(?:\.\d+)?)–\1s:/.test(part));
      if (zero)
        ctx.violate(
          "healingBucketZeroWidthLabel",
          /: 0\.0k HPS/.test(zero)
            ? "zero-width label"
            : "zero-width label, HPS above 0",
          fromMs,
          `${owner.id}:${e.spellId}:${fromMs}`,
          `${e.spellName ?? e.spellId} pressed ${rel(fromMs)}s, the round over at ${rel(roundEnd)}s | ${t}`,
        );
    }
    // the product's window (`ownerBuffWindow`): cut at the round's end
    const onPress = Math.min(end(pressS), roundEnd);
    const name = e.spellName ?? e.spellId;

    if (procS !== pressS) {
      ctx.bump("healingWindowProcLength");
      // the proc side is the text a proc-length fallback rendered before
      // R164 (bundle 1): no cut at the round's end, no mark — a window the
      // round's end cuts on both sides still differs (review -4 #1, a9cb90b3
      // `5–6s: 0.0k HPS`)
      if (end(procS) !== end(pressS)) {
        const tProc = bucketText(owner.healOut, fromMs, end(procS));
        const tPress = bucketText(
          owner.healOut,
          fromMs,
          onPress,
          end(pressS) > roundEnd,
        );
        const printedAs = (t: string) =>
          ctx.lines.some((l) => l.includes(`[HEALING]    ${t}`));
        if (!(tProc !== tPress && printedAs(tPress)))
          ctx.violate(
            "healingWindowProcLength",
            tProc === tPress
              ? "same text"
              : printedAs(tProc)
                ? "printed on the proc length"
                : "not printed",
            fromMs,
            `${owner.id}:${e.spellId}:${fromMs}`,
            `${name} pressed ${rel(fromMs)}s: no end logged, window to ${rel(end(procS))}s on the proc length ${procS}s (uncut), ${rel(onPress)}s on the pressed ${pressS}s | proc: ${tProc} | pressed: ${tPress}`,
          );
      }
    }
  }
}
