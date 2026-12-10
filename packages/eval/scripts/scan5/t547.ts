/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t547.ts — pipeline T547 (GH #268 C; user 2026-12-08 「只修光环已结束的」):
 * a `[CC AVOIDED?] P: X (by C) did not land; M active` line credits a
 * repositioning move M whose own aura was over before the control hit
 * (1215 1e2d3b73 r0 1:07: a Wild Charge over 0.29 s before the Freezing
 * Trap sprang; 605 b4473d67 r0 2:52: Shadowmeld over 0.18 s before a
 * Capacitor Totem's pulse).
 *
 *  - `mobilityAuraOverBeforeHit`: every such line whose M is a repositioning
 *    move (`REPOSITIONING_SPELL_IDS`) and reads `active` (a `pressed +N.Ns`
 *    press came after the hit, ruling 2026-10-27, and is not this class).
 *    The instant the aura is judged at is the producer's own
 *    (`analyzePlayerCCAndTrinket`'s `mobilityAuraJudgeMs`, keyed by
 *    `mobilityAuraJudgeKey`: the go-off of a ground control, the hit of any
 *    other) — never re-derived here (Shared-Predicate Rule). A line with no
 *    judged instant (a ground control nobody stepped on, or two lines of
 *    one key judged apart) is skipped. The presses are P's casts of M
 *    within ±1.5 s of the line's second (the producer's window) and before
 *    `MOBILITY_PRESSED_AFTER_MIN_MS` past that instant (a press that late
 *    still prints `active`); their auras are
 *    `mobilityPressAura` (the producer's reading). A violation when every
 *    such press put an aura on P that ended before the instant. Kind = M.
 */
import {
  analyzePlayerCCAndTrinket,
  MOBILITY_PRESSED_AFTER_MIN_MS,
  mobilityAuraJudgeKey,
  mobilityPressAura,
  REPOSITIONING_SPELL_IDS,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";

import { type IRoundCtx, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["mobilityAuraOverBeforeHit"] as const;

const LINE =
  /^\s*(\d+:\d\d)\s+\[CC AVOIDED\?\]\s+(\d+)\([^)]*\): (.+?) \(by .*\) did not land; (.+?)(?: \(own\))? active(?: —|$)/;
const PRESS_WINDOW_MS = 1500;

const MOBILITY_IDS_BY_NAME = new Map<string, string[]>();
for (const [id, name] of REPOSITIONING_SPELL_IDS)
  MOBILITY_IDS_BY_NAME.set(name, [
    ...(MOBILITY_IDS_BY_NAME.get(name) ?? []),
    id,
  ]);

export function run(ctx: IRoundCtx): void {
  const players = ctx.players as any[];
  const judged = new Map<string, Readonly<Record<string, number>>>();
  const judgedOf = (player: any): Readonly<Record<string, number>> => {
    let j = judged.get(player.id);
    if (!j) {
      const opponents = players.filter((o) => o.reaction !== player.reaction);
      const oppIds = new Set(opponents.map((o) => o.id));
      j =
        analyzePlayerCCAndTrinket(
          player,
          opponents,
          ctx.legacy as never,
          ctx.units.filter((u: any) => u.ownerId && oppIds.has(u.ownerId)),
        ).mobilityAuraJudgeMs ?? {};
      judged.set(player.id, j);
    }
    return j;
  };
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    const moveIds = MOBILITY_IDS_BY_NAME.get(m[4]!);
    if (!moveIds) continue;
    const player = ctx.unitOfPid(m[2]);
    if (!player) continue;
    ctx.bump("mobilityAuraOverBeforeHit");
    const sec = secOf(m[1]!);
    const hitMs = judgedOf(player)[mobilityAuraJudgeKey(player.id, m[3]!, sec)];
    if (hitMs === undefined || Number.isNaN(hitMs)) continue;
    const lo = ctx.start + sec * 1000;
    const presses = successesOf(player).filter(
      (c: any) =>
        moveIds.includes(String(c.spellId)) &&
        tsOf(c) >= lo - PRESS_WINDOW_MS &&
        tsOf(c) <= lo + 999 + PRESS_WINDOW_MS &&
        // a press up to the `pressed +N.Ns` threshold after the hit still
        // renders `active` (codex 85-tk-L11-T547-1b #3)
        tsOf(c) < hitMs + MOBILITY_PRESSED_AFTER_MIN_MS,
    );
    if (presses.length === 0) continue;
    const own = (src: string | undefined) =>
      src === player.id ||
      (ctx.units as any[]).some((u) => u.id === src && u.ownerId === player.id);
    const ends = presses.map((c: any) => {
      const aura = mobilityPressAura(
        player,
        { spellId: String(c.spellId), logLine: { timestamp: tsOf(c) } },
        own,
      );
      return aura?.untilMs;
    });
    if (ends.some((u) => u === undefined || u >= hitMs)) continue;
    const lastEnd = Math.max(...(ends as number[]));
    ctx.violate(
      "mobilityAuraOverBeforeHit",
      m[4]!,
      hitMs,
      `${player.name}#${m[3]}#${m[1]}`,
      `${player.name}: ${m[3]} credited to ${m[4]} active, its aura over ${((hitMs - lastEnd) / 1000).toFixed(2)} s before the hit`,
      line,
    );
  }
}
