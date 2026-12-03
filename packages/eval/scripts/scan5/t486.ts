/**
 * scan5/t486.ts — pipeline ticket T486 (GH #225 §E 13, GH #257 class 2):
 * the HP on the `[MATCH END]` line is a grid reading, like a `[STATE]`
 * tick's (Shared-Predicate rule: match-end HP is none of the signed
 * exceptions).
 *
 *  - `matchEndHpOffGrid`: counted — every number printed for a unit under
 *    `[MATCH END]`. Violation: it is not `gridHpPct` at the line's own
 *    printed second (94968d97 2:23: 52 % beside the same second's `[STATE]`
 *    51 %; 752313de 2:44: 96 % vs 95 %, a Renew 34 ms past the second).
 *    Kinds: `above the grid`, `below the grid`, `no grid reading`.
 */
import { gridHpPct } from "@gladlog/analysis/src/utils/cooldowns";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["matchEndHpOffGrid"] as const;

const HEAD = /^\s*(\d+:\d\d)\s+\[MATCH END\]/;
const STATE_ROW = /^\s+(?:friends|enemies) /;

export function run(ctx: IRoundCtx): void {
  const C = "matchEndHpOffGrid";
  ctx.lines.forEach((l, i) => {
    const h = HEAD.exec(l);
    const row = ctx.lines[i + 1];
    if (!h || row === undefined || !STATE_ROW.test(row)) return;
    const tMs = ctx.start + secOf(h[1]!) * 1000;
    for (const x of row.matchAll(/(\d+)\([^)]*\):(\d+)%/g)) {
      const unit = ctx.unitOfPid(x[1]!);
      if (!unit) continue;
      ctx.bump(C);
      const printed = Number(x[2]);
      const grid = gridHpPct(unit, tMs);
      if (grid === printed) continue;
      ctx.violate(
        C,
        grid === null
          ? "no grid reading"
          : printed > grid
            ? "above the grid"
            : "below the grid",
        tMs,
        `${unit.name}#end`,
        `[MATCH END] ${h[1]} prints ${printed}% for ${unit.name}; the grid at ${h[1]} reads ${grid ?? "nothing"} (the round ends ${((ctx.end - ctx.start) / 1000).toFixed(3)}s)`,
        row.trim().slice(0, 200),
      );
    }
  });
}
