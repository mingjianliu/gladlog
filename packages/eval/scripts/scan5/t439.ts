/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, advancedActions) */
/**
 * scan5/t439.ts — pipeline ticket T439 (GH #225 E3): a `[STATE]` tick with no
 * HP reading in the 3 s at or before it reads "the first one after" (the
 * legend's words). Truth is the unit's own advanced rows in log order.
 *
 *  - `stateTickFirstReadingAfter`: a printed `[STATE]` number of a unit
 *    whose last HP row at or before the tick is more than 3 s back (or
 *    absent) and whose first later row lies within 3 s is that FIRST row's
 *    percentage — not a later row of its millisecond, which carries what
 *    happened after the tick (7288b7c7 r0 1:56: the first row at 1:56.144
 *    reads 77 %, a Soul Immolation heal of that millisecond makes the row
 *    after it 80 %, the tick printed 80). Counted: every printed number
 *    that stands on such a first-after reading. Kinds: `a later row of that
 *    millisecond` (the printed number is the millisecond's last row),
 *    `another number`.
 *  - out of the total, `inventory | several rows in the first reading's
 *    millisecond`: how many of the counted ticks had a choice to make.
 */
import {
  hpReadingMaxHp,
  hpReadingRows,
} from "@gladlog/analysis/src/utils/advancedActions";
import { HP_SAMPLE_RADIUS_MS } from "@gladlog/analysis/src/utils/cooldowns";

import { type IRoundCtx, tsOf } from "./ctx";

export const CHECKS = ["stateTickFirstReadingAfter"] as const;
const INVENTORY = "several rows in the first reading's millisecond";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `stateTickFirstReadingAfter|${INVENTORY}`,
]);

const STATE = /^(\d+):(\d{2})\s+\[STATE\]\s+(.*)$/;

export function run(ctx: IRoundCtx): void {
  const C = "stateTickFirstReadingAfter";
  for (const l of ctx.lines) {
    const m = STATE.exec(l);
    if (!m) continue;
    const tMs = ctx.start + (Number(m[1]) * 60 + Number(m[2])) * 1000;
    for (const x of m[3]!.matchAll(/(\d+)\([^)]*\):(\d+)\b/g)) {
      const unit = ctx.unitOfPid(x[1]);
      if (!unit) continue;
      // the rows an HP reading may stand on, in log order (the parser keeps
      // line order inside a millisecond)
      const rows = (hpReadingRows(unit) as any[]).filter(
        (a) => a.advancedActorId === unit.id,
      );
      let k = 0;
      while (k < rows.length && tsOf(rows[k]) <= tMs) k++;
      if (k > 0 && tMs - tsOf(rows[k - 1]) <= HP_SAMPLE_RADIUS_MS) continue;
      const first = rows[k];
      if (!first || tsOf(first) - tMs > HP_SAMPLE_RADIUS_MS) continue;
      if (!(first.advancedActorMaxHp > 0)) continue;
      let j = k;
      while (j + 1 < rows.length && tsOf(rows[j + 1]) === tsOf(first)) j++;
      const pct = (a: any) =>
        Math.min(
          100,
          Math.round(
            (a.advancedActorCurrentHp / hpReadingMaxHp(unit, a)) * 100,
          ),
        );
      ctx.bump(C);
      const want = pct(first);
      const printed = Number(x[2]);
      const id = `${unit.name}#${m[1]}:${m[2]}`;
      if (j > k)
        ctx.violate(
          C,
          INVENTORY,
          tMs,
          id,
          `${unit.name} ${m[1]}:${m[2]}: ${j - k + 1} rows at +${tsOf(first) - tMs} ms, first ${want}, last ${pct(rows[j])}, printed ${printed}`,
          l.slice(0, 200),
        );
      if (printed === want) continue;
      ctx.violate(
        C,
        j > k && printed === pct(rows[j])
          ? "a later row of that millisecond"
          : "another number",
        tMs,
        id,
        `[STATE] ${m[1]}:${m[2]} ${unit.name} printed ${printed}; the first reading after the tick (+${tsOf(first) - tMs} ms, ${j - k + 1} row(s) in its millisecond) is ${want}`,
        l.slice(0, 200),
      );
    }
  }
}
