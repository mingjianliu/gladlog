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
 *    name within a second of the press's rendered second. A `[YOU] [CD]`
 *    line prints no pid: its caster is the log owner (codex 85-tk-L11-T549-1
 *    #1). A line marked `[no press logged]` / `(no press)` states no press
 *    and does not count (-1 #8). An enemy press the log refused
 *    (`petSavePressMissed`, the producer's test: its own miss row, no aura)
 *    has no `[ENEMY DEF]` line by design and is skipped. Kind
 *    `<side> <save name>`.
 *  - `petSaveRefusedNoTag` (batch review 80-WSL-B294-1 #1): a friendly pet's
 *    press the game refused with IMMUNE on the unit it went to (its own miss
 *    row under the pet's cast id, no aura of the save there —
 *    `petSavePressMissed`) has a `[YOU]` / `[TEAM] [CD]` line that carries
 *    `[IMMUNE`, as the owner's own press into an immunity does (605
 *    0418dc7a 1:17: `Master's Call (pet)` printed bare). Counted on presses
 *    with a line; a press with none is `petPressedSaveNoLine`'s.
 *  - `petPressNoteMissing` (user ruling 2026-12-31): every such line, on
 *    either side, says the pet pressed it — `PET_PRESS_NOTE` right after the
 *    save's name. Counted on presses with a line.
 */
import {
  SAVE_PRESS_MISS_MS,
  SELF_SAVE_IDS,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  PET_PRESS_NOTE,
  petPressedSaveRows,
  type PetPressRow,
  petSavePressMissed,
} from "@gladlog/analysis/src/utils/petPressedSaves";

import { fmtS, type IRoundCtx, secOf, tsOf } from "./ctx";

export const CHECKS = ["petPressedSaveNoLine",
  "petSaveRefusedNoTag",
  "petPressNoteMissing",
] as const;

const LINE =
  /^\s*(\d+:\d\d)\s+(\[ENEMY DEF\]|\[YOU\] \[CD\]|\[TEAM\] \[CD\])\s+(?:(\d+)\()?/;
const NO_PRESS = /\[no press logged\]|\(no press\)/;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const ownerPid = ctx.pidOf(ctx.owner.name);
  const lines: { sec: number; tag: string; pid: string; text: string }[] = [];
  for (const l of ctx.lines) {
    const m = LINE.exec(l);
    if (!m || NO_PRESS.test(l)) continue;
    const pid = m[2] === "[YOU] [CD]" ? ownerPid : m[3];
    if (pid) lines.push({ sec: secOf(m[1]!), tag: m[2]!, pid, text: l });
  }
  for (const unit of ctx.players as any[]) {
    const pid = ctx.pidOf(unit.name);
    if (!pid) continue;
    const enemy = unit.reaction !== ctx.owner.reaction;
    for (const row of petPressedSaveRows(unit, SELF_SAVE_IDS)) {
      const ms = tsOf(row);
      if (ms < ctx.start || ms > ctx.roundEndAt) continue;
      if (enemy && petSavePressMissed(unit, row, ctx.units, SAVE_PRESS_MISS_MS))
        continue;
      ctx.bump("petPressedSaveNoLine");
      const sec = Math.floor((ms - ctx.start) / 1000);
      const name = String(row.spellName);
      const stated = lines.filter(
        (l) =>
          l.pid === pid &&
          Math.abs(l.sec - sec) <= 1 &&
          (enemy ? l.tag === "[ENEMY DEF]" : l.tag !== "[ENEMY DEF]") &&
          l.text.includes(name),
      );
      if (stated.length > 0) {
        // whose hand it was, in one wording on both sides (ruling 2026-12-31)
        ctx.bump("petPressNoteMissing");
        if (!stated.some((l) => l.text.includes(`${name}${PET_PRESS_NOTE}`)))
          ctx.violate(
            "petPressNoteMissing",
            `${enemy ? "enemy" : "friendly"} ${name}`,
            ms,
            `${unit.name}#${name}#${sec}`,
            `${unit.name}'s pet pressed ${name} at ${fmtS(sec)}; its line does not say${PET_PRESS_NOTE}`,
            stated[0]!.text.slice(0, 300),
          );
        if (
          !enemy &&
          refusedImmune(unit, row, ctx.units) &&
          petSavePressMissed(unit, row, ctx.units, SAVE_PRESS_MISS_MS)
        ) {
          ctx.bump("petSaveRefusedNoTag");
          if (!stated.some((l) => l.text.includes("[IMMUNE")))
            ctx.violate(
              "petSaveRefusedNoTag",
              `friendly ${name}`,
              ms,
              `${unit.name}#${name}#${sec}`,
              `${unit.name}'s pet pressed ${name} at ${fmtS(sec)} into an immunity; its line has no [IMMUNE`,
              stated[0]!.text.slice(0, 300),
            );
        }
        continue;
      }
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

/** The pet's own IMMUNE row for the press, on the unit it went to, within
 * `SAVE_PRESS_MISS_MS` (`petSavePressMissed` reads any miss type; the tag is
 * IMMUNE's). */
function refusedImmune(
  owner: any,
  row: PetPressRow,
  units: readonly any[],
): boolean {
  const target =
    row.destUnitId === owner.id
      ? owner
      : units.find((u) => u.id === row.destUnitId);
  return ((target?.missesIn ?? []) as any[]).some(
    (m) =>
      m.missType === "IMMUNE" &&
      m.spellId === row.petCastSpellId &&
      m.srcUnitId === row.srcUnitId &&
      Math.abs(m.timestamp - tsOf(row)) <= SAVE_PRESS_MISS_MS,
  );
}
