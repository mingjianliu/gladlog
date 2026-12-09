/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, cast rows) */
/**
 * scan5/t549.ts — pipeline T549 (GH #268 E1; 3fd27a0e D2): a save the owner's
 * controlled pet pressed as its own spell — Master's Call, the pet's 53271 on
 * the hunter with no 272682 row of the hunter's — had no line: not the
 * enemy's `[ENEMY DEF]`, not the friendly ledger's `[YOU] [CD]` /
 * `[TEAM] [CD]`.
 *
 *  - `petPressedSaveNoLine`: every pet press of an owner's save
 *    (`petPressedSaveRows` over `SELF_SAVE_IDS`, the producer's own
 *    pairing) inside the round, by a player's pet. A violation when no line
 *    of the family (`[ENEMY DEF]` for an enemy owner, `[YOU] [CD]` /
 *    `[TEAM] [CD]` for a friendly one) names the owner's pid and the save's
 *    name within a second of the press's rendered second. Kind
 *    `<side> <save name>`.
 */
import { SELF_SAVE_IDS } from "@gladlog/analysis/src/utils/enemyDefensives";
import { petPressedSaveRows } from "@gladlog/analysis/src/utils/petPressedSaves";

import { fmtS, type IRoundCtx, secOf, tsOf } from "./ctx";

export const CHECKS = ["petPressedSaveNoLine"] as const;

const LINE =
  /^\s*(\d+:\d\d)\s+(\[ENEMY DEF\]|\[YOU\] \[CD\]|\[TEAM\] \[CD\])\s+(\d+)\(/;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const lines: { sec: number; tag: string; pid: string; text: string }[] = [];
  for (const l of ctx.lines) {
    const m = LINE.exec(l);
    if (m) lines.push({ sec: secOf(m[1]!), tag: m[2]!, pid: m[3]!, text: l });
  }
  for (const unit of ctx.players as any[]) {
    const pid = ctx.pidOf(unit.name);
    if (!pid) continue;
    const enemy = unit.reaction !== ctx.owner.reaction;
    for (const row of petPressedSaveRows(unit, SELF_SAVE_IDS)) {
      const ms = tsOf(row);
      if (ms < ctx.start || ms > ctx.roundEndAt) continue;
      ctx.bump("petPressedSaveNoLine");
      const sec = Math.floor((ms - ctx.start) / 1000);
      const name = String(row.spellName);
      const stated = lines.some(
        (l) =>
          l.pid === pid &&
          Math.abs(l.sec - sec) <= 1 &&
          (enemy ? l.tag === "[ENEMY DEF]" : l.tag !== "[ENEMY DEF]") &&
          l.text.includes(name),
      );
      if (stated) continue;
      ctx.violate(
        "petPressedSaveNoLine",
        `${enemy ? "enemy" : "friendly"} ${name}`,
        ms,
        `${unit.name}#${name}#${sec}`,
        `${unit.name}'s pet pressed ${name} at ${fmtS(sec)}; no ${enemy ? "[ENEMY DEF]" : "[YOU]/[TEAM] [CD]"} line`,
      );
    }
  }
}
