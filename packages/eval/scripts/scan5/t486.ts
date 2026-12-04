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
 *    Kinds: `above the grid`, `below the grid`, `no grid reading`, and a
 *    printed `?` where the grid has a reading.
 *  - `matchEndGhostHp` (pipeline T514): counted — every unit on the row
 *    that is in Spirit of Redemption form at the line's second
 *    (`isGhostAtRenderSecondOf`, the `[STATE]` tick's own rule). Violation:
 *    the row prints a number or `?` for it — the tick of that second says
 *    `ghost`, the form has no HP reading. Also a violation: `ghost` printed
 *    for a unit that is not in the form. Outside the total: the row says
 *    `dead(m:ss)` for a unit the tick calls `ghost` (the death's own time,
 *    another fact).
 */
import { isGhostAtRenderSecondOf } from "@gladlog/analysis/src/utils/combatStates";
import { gridHpPct } from "@gladlog/analysis/src/utils/cooldowns";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["matchEndHpOffGrid", "matchEndGhostHp"] as const;

const DEAD_ROW = "the row says dead(m:ss), the tick says ghost";
export const OUT_OF_TOTAL = [`matchEndGhostHp|${DEAD_ROW}`] as const;

const HEAD = /^\s*(\d+:\d\d)\s+\[MATCH END\]/;
const STATE_ROW = /^\s+(?:friends|enemies) /;
const ROSTER_LOOKAHEAD = 6;

export function run(ctx: IRoundCtx): void {
  const C = "matchEndHpOffGrid";
  ctx.lines.forEach((l, i) => {
    const h = HEAD.exec(l);
    if (!h) return;
    // the roster row is the block's next line; another entry of the same
    // second can be merged in between (codex 85-tk-L3-T486-1 #3)
    const row = ctx.lines
      .slice(i + 1, i + 1 + ROSTER_LOOKAHEAD)
      .find((x) => STATE_ROW.test(x));
    if (row === undefined) return;
    const tMs = ctx.start + secOf(h[1]!) * 1000;
    // a `?` is a claim too — "no reading" (codex #1: 3035741a r4 printed
    // `?` for a unit the grid read at 95 %)
    const sec = secOf(h[1]!);
    for (const x of row.matchAll(
      /(\d+)\([^)]*\):(-?\d+%|\?|ghost|dead\([^)]*\))/g,
    )) {
      const unit = ctx.unitOfPid(x[1]!);
      if (!unit) continue;
      const G = "matchEndGhostHp";
      const ghost = isGhostAtRenderSecondOf(unit, ctx.start, sec);
      const says = x[2]!;
      if (ghost) ctx.bump(G);
      if (ghost === (says === "ghost")) continue;
      ctx.violate(
        G,
        !ghost
          ? "ghost printed, not in the form"
          : says.startsWith("dead") &&
              // a recorded death (branch review 85-tk-L5-T514-1 #2)
              (unit.deathRecords ?? []).length > 0
            ? DEAD_ROW
            : "a number, ? or an unrecorded death printed in the form",
        tMs,
        `${unit.name}#endghost`,
        `[MATCH END] ${h[1]} prints ${says} for ${unit.name}; Spirit of Redemption at that second: ${ghost}`,
        row.trim().slice(0, 200),
      );
    }
    for (const x of row.matchAll(/(\d+)\([^)]*\):(-?\d+%|\?)/g)) {
      const unit = ctx.unitOfPid(x[1]!);
      if (!unit) continue;
      ctx.bump(C);
      const printed = x[2] === "?" ? null : Number(x[2]!.slice(0, -1));
      const grid = gridHpPct(unit, tMs);
      if (grid === printed) continue;
      ctx.violate(
        C,
        grid === null
          ? "no grid reading"
          : printed === null
            ? "`?` where the grid has a reading"
            : printed > grid
              ? "above the grid"
              : "below the grid",
        tMs,
        `${unit.name}#end`,
        `[MATCH END] ${h[1]} prints ${printed === null ? "?" : `${printed}%`} for ${unit.name}; the grid at ${h[1]} reads ${grid ?? "nothing"} (the round ends ${((ctx.end - ctx.start) / 1000).toFixed(3)}s)`,
        row.trim().slice(0, 200),
      );
    }
  });
}
