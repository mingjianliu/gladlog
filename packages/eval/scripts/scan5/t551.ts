/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, advancedActions) */
/**
 * scan5/t551.ts — pipeline T551 (GH #268 F1; 7792ca1a-r2 D3): a `[STATE]`
 * tick that read a row on neither scale — a max-HP step up whose current the
 * game rescaled partly ahead of the max (Bear Form: 84 %, then 1,066,184 /
 * 1,100,020 = 97 % on the cast row, then 84 % over the new max 537 ms later;
 * the 0:18 tick printed 97).
 *
 *  - `neitherScaleTickRead`: every tick value of a unit whose last own HP row
 *    at or before the tick (within 3 s) is one of `neitherScaleHpRows` (the
 *    producer's predicate). A violation when the printed value is that row's
 *    current over its logged max (±1) and the reading before the step's rows
 *    is more than 1 point away from it.
 */
import { neitherScaleHpRows } from "@gladlog/analysis/src/utils/advancedActions";

import { type IRoundCtx, tsOf } from "./ctx";

export const CHECKS = ["neitherScaleTickRead"] as const;

const STATE = /^(\d+):(\d{2})\s+\[STATE\]\s+(.*)$/;

export function run(ctx: IRoundCtx): void {
  const rowsOf = new Map<string, any[]>();
  for (const l of ctx.lines) {
    const m = STATE.exec(l);
    if (!m) continue;
    const tMs = ctx.start + (+m[1]! * 60 + +m[2]!) * 1000;
    for (const x of m[3]!.matchAll(/(\d+)\([^)]*\):(\d+)/g)) {
      const unit: any = ctx.unitOfPid(x[1]);
      if (!unit) continue;
      const neither = neitherScaleHpRows(unit);
      if (neither.size === 0) continue;
      let rows = rowsOf.get(unit.id);
      if (!rows) {
        rows = ((unit.advancedActions ?? []) as any[])
          .filter(
            (a) => a.advancedActorId === unit.id && a.advancedActorMaxHp > 0,
          )
          .sort((a, b) => tsOf(a) - tsOf(b));
        rowsOf.set(unit.id, rows);
      }
      let k = -1;
      for (let i = 0; i < rows.length && tsOf(rows[i]) <= tMs; i++) k = i;
      if (k < 0 || tMs - tsOf(rows[k]) > 3000) continue;
      const last = rows[k];
      if (!neither.has(last)) continue;
      ctx.bump("neitherScaleTickRead");
      let b = k;
      while (b >= 0 && neither.has(rows[b])) b--;
      if (b < 0) continue;
      const pct = (a: any) =>
        Math.round((100 * a.advancedActorCurrentHp) / a.advancedActorMaxHp);
      const printed = +x[2]!;
      if (Math.abs(printed - pct(last)) > 1) continue;
      if (Math.abs(pct(rows[b]) - pct(last)) <= 1) continue;
      ctx.violate(
        "neitherScaleTickRead",
        "tick",
        tMs,
        `${unit.name}#${m[1]}:${m[2]}`,
        `[STATE] ${m[1]}:${m[2]} ${unit.name} printed ${printed}: row ${last.advancedActorCurrentHp}/${last.advancedActorMaxHp} on neither scale; the reading before it ${pct(rows[b])}`,
        l.slice(0, 160),
      );
    }
  }
}
