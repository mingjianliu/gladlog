/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (spellCastEvents) */
/**
 * scan5/t680.ts — pipeline T680 (ruling R190, GH #226 item 32): an Aura
 * Mastery that took the immunity branch (R53: Concentration Aura, 317929
 * silence / interrupt immunity, no reduction) answers no burst. b00f7d7e r5
 * 3:45 printed `[BURST ANSWERED] enemy opened Doom Winds …: … answered with
 * Aura Mastery in 0.4s` for a press whose 317929 went up at 226.083 s, no
 * Devotion Aura switch in its run.
 *
 *  - `burstAnsweredImmunityAuraMastery`: a `[BURST ANSWERED]` line crediting
 *    Aura Mastery whose answerer's every Aura Mastery press at the line's
 *    stated instant (the line's second + the latency: [second + latency −
 *    50 ms, second + 1 s + latency + 50 ms), the opener anywhere in its
 *    floored second and the latency rounded to 0.1 s; the upper end open,
 *    codex 85-tk-L11-T680-1 #4) is one the shared predicate
 *    (`isNoWallPress`, the producer's own) reads as the immunity. Counted:
 *    every line crediting Aura Mastery.
 */
import { parseBurstAnsweredLine } from "@gladlog/analysis/src/context/burstAnswered";
import {
  AURA_MASTERY_ID,
  isNoWallPress,
} from "@gladlog/analysis/src/utils/auraMasteryBranch";

import { type IRoundCtx, nameOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["burstAnsweredImmunityAuraMastery"] as const;

const AM_NAME = nameOf(AURA_MASTERY_ID, "Aura Mastery");
const ROUNDING_MS = 50;

export function run(ctx: IRoundCtx): void {
  const C = CHECKS[0];
  for (const line of ctx.lines) {
    if (!line.includes("[BURST ANSWERED]")) continue;
    const a = parseBurstAnsweredLine(line);
    if (!a || a.spellName !== AM_NAME) continue;
    const answerer = ctx.unitOfPid(/^(\d+)\(/.exec(a.answerer)?.[1]);
    if (!answerer) continue;
    ctx.bump(C);
    // the opener lies in the line's second; the press `latency` after it
    const from = ctx.start + a.atSec * 1000 + a.latencySec * 1000 - ROUNDING_MS;
    // open: an opener at 225.999 s and a press 451 ms later renders 0.5 s
    const to = from + 1000 + 2 * ROUNDING_MS;
    const presses = successesOf(answerer).filter(
      (c) =>
        String(c.spellId) === AURA_MASTERY_ID &&
        tsOf(c) >= from &&
        tsOf(c) < to,
    );
    if (presses.length === 0) continue;
    if (
      !presses.every((c) =>
        isNoWallPress(AURA_MASTERY_ID, answerer as any, tsOf(c)),
      )
    )
      continue;
    ctx.violate(
      C,
      "immunity branch credited",
      tsOf(presses[0]),
      `${answerer.id}#${tsOf(presses[0])}`,
      `${a.answerer} Aura Mastery at ${((tsOf(presses[0]) - ctx.start) / 1000).toFixed(3)} s took the immunity branch (317929, no Devotion switch)`,
      line.slice(0, 300),
    );
  }
}
