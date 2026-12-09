/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t553.ts — pipeline T553 (GH #268 F4; db0c41fc D5): a burst window's
 * per-friendly HP reading taken on a second the unit's `[STATE]` tick prints
 * `ghost` (Spirit of Redemption keeps the HP fields frozen: a priest's 21 %
 * ghost read as the window's lowest, picked as the pressured friendly over a
 * Feral at 31 %).
 *
 *  - `burstLowOnGhostSecond`: every friendly outcome of every burst-window
 *    decision point the product makes for the log owner's side
 *    (`roundBurstDecisionPoints`) whose unit has a ghost second
 *    (`isGhostAtRenderSecondOf`) inside the window's seconds. A violation
 *    when its grid low (`minHpSec`) or its trough (`troughHpSec`) — or, for
 *    the pressured friendly, the read-on trough — falls on a ghost second.
 *    Kind `grid` / `trough`, `pressured` when the unit was the pick.
 */
import { isGhostAtRenderSecondOf } from "@gladlog/analysis/src/utils/combatStates";

import { type IRoundCtx } from "./ctx";
import { roundBurstDecisionPoints } from "./perRound";

export const CHECKS = ["burstLowOnGhostSecond"] as const;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  let points: ReturnType<typeof roundBurstDecisionPoints>;
  try {
    points = roundBurstDecisionPoints(ctx, owner.reaction);
  } catch {
    return;
  }
  for (const p of points) {
    for (const o of p.friendlyOutcomes) {
      const unit: any = ctx.units.find((u: any) => u.id === o.unitId);
      if (!unit) continue;
      const ghost = (sec: number | null | undefined) =>
        sec !== null &&
        sec !== undefined &&
        isGhostAtRenderSecondOf(unit, ctx.start, sec);
      const pressured = p.pressured?.unitId === o.unitId;
      const toSec = Math.max(
        p.outcomeEndSec,
        pressured ? (p.pressured?.troughReadToSec ?? 0) : 0,
      );
      let any = false;
      for (let s = p.tSec; s <= toSec && !any; s++) any = ghost(s);
      if (!any) continue;
      ctx.bump("burstLowOnGhostSecond");
      const trough = pressured
        ? (p.pressured?.troughHpSec ?? o.troughHpSec)
        : o.troughHpSec;
      const which = ghost(o.minHpSec)
        ? "grid"
        : ghost(trough)
          ? "trough"
          : null;
      if (!which) continue;
      ctx.violate(
        "burstLowOnGhostSecond",
        `${which}${pressured ? " pressured" : ""}`,
        ctx.start + p.tSec * 1000,
        `${o.name}#${p.tSec}`,
        `burst at ${p.tSec}s: ${o.name}'s ${which} low read on a ghost second (grid ${o.minHpPct}% @${o.minHpSec}, trough ${o.troughHpPct}% @${trough})${pressured ? " — the pressured pick" : ""}`,
      );
    }
  }
}
