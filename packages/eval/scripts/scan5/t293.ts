/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, healIn) */
/**
 * scan5/t293.ts — pipeline T293: a crisis point's `responses.selfHeal` set by
 * a proc's healing. The main reading leaves a low-HP proc's heals
 * (`CRISIS_PROC_ANSWERS`, read through `ownProcMarkers`) out of the fresh
 * self-heal; the follow-up of a break press (trinket / racial: its own
 * `RESPONSE_WINDOW_MS`) summed every self-sourced heal.
 *
 *  - `crisisSelfHealProcFollowUp`: every player's crisis points
 *    (`crisisDecisionPoints`, the producer's own list) with
 *    `responses.selfHeal`. Checked = those points. A violation when the
 *    fresh amount is under the bar (`selfHealFreshPct` < `SELF_HEAL_BIG`, so
 *    only the follow-up credited it) and a self-sourced heal of a proc that
 *    fired from `RESPONSE_PRE_MS` before the point landed on the unit in the
 *    span a follow-up can read, `(t − RESPONSE_PRE_MS, t + 2 ×
 *    RESPONSE_WINDOW_MS]` (a break press may sit that far before the
 *    point). Kind = the proc — or, out of the total, `other heals reach the
 *    bar` (GH #250, T428): a break press of the crisis window
 *    (`CRISIS_BREAK_PRESS_IDS`, the producer's set) whose
 *    `RESPONSE_WINDOW_MS` follow-up reaches `SELF_HEAL_BIG` of the point's
 *    `maxHp` on the owner's self-heals with every heal of the fired procs'
 *    spells left out: the credit stands whatever the procs did. What stays
 *    in the total is a credit only heals of a proc's spell reach (the
 *    owner's own press of that spell among them: those rows are read by
 *    hand).
 *  - `crisisProcPointReading`: an inventory (outside the total) of every
 *    crisis point a proc fired in (`procNames`), with what the producer
 *    read there — selfHeal, carriedHeal, responded, the fresh amount and
 *    its presses — in the fact key, so two runs' difference is exactly the
 *    points whose reading moved (the window's own reading as well as the
 *    follow-up's).
 */
import {
  CRISIS_BREAK_PRESS_IDS,
  crisisDecisionPoints,
  RESPONSE_PRE_MS,
  RESPONSE_WINDOW_MS,
  SELF_HEAL_BIG,
} from "@gladlog/analysis/src/analysis/crisisDecisionPoints";
import { ownProcMarkers } from "@gladlog/analysis/src/utils/procTriggeredCast";

import { type IRoundCtx, successesOf, tsOf } from "./ctx";

export const CHECKS = [
  "crisisSelfHealProcFollowUp",
  "crisisProcPointReading",
] as const;
/** an inventory, not a defect count: every row is outside the total */
const READING = "reading";
/** GH #250 (T428): a point whose credit stands with every heal of the
 * fired procs' spells left out — some break press's follow-up reaches the
 * bar on the owner's other self-heals alone — makes a true `selfHeal`
 * claim whatever the procs did: no defect, out of the total */
const OTHER_HEALS = "other heals reach the bar";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `crisisProcPointReading|${READING}`,
  `crisisSelfHealProcFollowUp|${OTHER_HEALS}`,
]);

export function run(ctx: IRoundCtx): void {
  const C = "crisisSelfHealProcFollowUp";
  if (!ctx.firstOwnerOfRound) return;
  for (const u of ctx.players as any[]) {
    let points: ReturnType<typeof crisisDecisionPoints> = [];
    try {
      points = crisisDecisionPoints(u, ctx.legacy);
    } catch {
      points = [];
    }
    const markers = ownProcMarkers(u);
    for (const p of points) {
      if (p.procNames.length > 0) {
        // the reading itself is in the fact key: a point whose reading a
        // change moves leaves under one key and comes back under another
        const reading = `selfHeal=${p.responses.selfHeal} carried=${p.responses.carriedHeal} responded=${p.responded} fresh=${p.selfHealFreshPct ?? 0}% presses=${p.selfHealCasts ?? 0}`;
        ctx.bump("crisisProcPointReading");
        ctx.violate(
          "crisisProcPointReading",
          READING,
          p.tMs,
          `${ctx.roundKey}|${u.id}|${p.tMs}|${reading}`,
          `${u.spec} crisis at ${((p.tMs - ctx.start) / 1000).toFixed(0)}s, ${p.procNames.join(" + ")}: ${reading}`,
        );
      }
      if (!p.responses.selfHeal) continue;
      ctx.bump(C);
      if ((p.selfHealFreshPct ?? 0) >= SELF_HEAL_BIG * 100) continue;
      const to = p.tMs + 2 * RESPONSE_WINDOW_MS;
      const fired = markers.filter(
        (m) => m.t >= p.tMs - RESPONSE_PRE_MS && m.t <= to,
      );
      if (fired.length === 0) continue;
      const ids = new Set(fired.flatMap((m) => [...m.triggers]));
      const heals = ((u.healIn ?? []) as any[]).filter(
        (h) =>
          h.srcUnitId === u.id &&
          ids.has(String(h.spellId ?? "")) &&
          tsOf(h) > p.tMs - RESPONSE_PRE_MS &&
          tsOf(h) <= to,
      );
      if (heals.length === 0) continue;
      const sum = heals.reduce(
        (n, h) => n + Math.abs(h.effectiveAmount ?? h.amount ?? 0),
        0,
      );
      const names = [...new Set(fired.map((m) => m.name))].sort().join(" + ");
      // a break press of the crisis window (the producer's follow-up
      // windows: `CRISIS_BREAK_PRESS_IDS`, `RESPONSE_WINDOW_MS` after it)
      // whose follow-up reaches the bar on the owner's self-heals with
      // every heal of these procs' spells left out
      const maxHp = p.maxHp ?? 0;
      const otherHealsReachBar =
        maxHp > 0 &&
        successesOf(u).some((c: any) => {
          const pt = tsOf(c);
          if (
            !CRISIS_BREAK_PRESS_IDS.has(String(c.spellId ?? "")) ||
            pt < p.tMs - RESPONSE_PRE_MS ||
            pt > p.tMs + RESPONSE_WINDOW_MS
          )
            return false;
          const other = ((u.healIn ?? []) as any[])
            .filter(
              (h) =>
                h.srcUnitId === u.id &&
                !ids.has(String(h.spellId ?? "")) &&
                tsOf(h) > pt &&
                tsOf(h) <= pt + RESPONSE_WINDOW_MS,
            )
            .reduce(
              (n, h) => n + Math.abs(h.effectiveAmount ?? h.amount ?? 0),
              0,
            );
          return other / maxHp >= SELF_HEAL_BIG;
        });
      ctx.violate(
        C,
        otherHealsReachBar ? OTHER_HEALS : names,
        p.tMs,
        `${ctx.roundKey}|${u.id}|${p.tMs}`,
        `${u.spec} crisis at ${((p.tMs - ctx.start) / 1000).toFixed(0)}s: selfHeal credited, fresh ${p.selfHealFreshPct ?? 0}% (all self heals ${p.selfHealPct}%), ${names} healed ${sum} in ${heals.length} rows after the point`,
      );
    }
  }
}
