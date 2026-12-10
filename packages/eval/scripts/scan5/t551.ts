/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, advancedActions) */
/**
 * scan5/t551.ts — pipeline T551 (GH #268 F1; 7792ca1a-r2 D3): a `[STATE]`
 * tick that read a row on neither scale — a max-HP step up whose current the
 * game rescaled partly ahead of the max (Bear Form: 84 %, then 1,066,184 /
 * 1,100,020 = 97 % on the cast row, then 84 % over the new max 537 ms later;
 * the 0:18 tick printed 97).
 *
 *  - `neitherScaleTickRead`: every unit of a `[STATE]` tick whose last own
 *    HP row at or before the tick (within 3 s) is one of `neitherScaleHpRows`
 *    (the producer's predicate, which also gives the row's reading — the one
 *    before the step carried by the heals and hits since). Kind `tick`: the
 *    printed value is that row's logged current over its logged max (±1)
 *    and its reading is more than 1 point away. Kind `omitted` (codex
 *    85-tk-L11-T551-1 #6: 605 4d0e0c78 r0 0:27, a 109 % row clamped to full
 *    left the unit off the line): a living player the line leaves out (at
 *    full) whose row reads at full logged, below 100 by its reading.
 */
import { neitherScaleHpRows } from "@gladlog/analysis/src/utils/advancedActions";

import { type IRoundCtx, tsOf } from "./ctx";

export const CHECKS = ["neitherScaleTickRead"] as const;

const STATE = /^(\d+):(\d{2})\s+\[STATE\]\s+(.*)$/;
const pctOf = (cur: number, max: number) => Math.round((100 * cur) / max);

export function run(ctx: IRoundCtx): void {
  const rowsOf = new Map<string, any[]>();
  /** the unit's neither-scale row the tick reads, and its reading */
  const readAt = (unit: any, tMs: number) => {
    const neither = neitherScaleHpRows(unit);
    if (neither.size === 0) return undefined;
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
    if (k < 0 || tMs - tsOf(rows[k]) > 3000) return undefined;
    const last = rows[k];
    const carried = neither.get(last);
    if (carried === undefined) return undefined;
    return {
      last,
      logged: pctOf(last.advancedActorCurrentHp, last.advancedActorMaxHp),
      reading: pctOf(carried, last.advancedActorMaxHp),
    };
  };
  for (const l of ctx.lines) {
    const m = STATE.exec(l);
    if (!m) continue;
    const tMs = ctx.start + (+m[1]! * 60 + +m[2]!) * 1000;
    const at = `${m[1]}:${m[2]}`;
    const printedPids = new Set<string>();
    for (const x of m[3]!.matchAll(/(\d+)\([^)]*\):(\w+)/g)) {
      printedPids.add(x[1]!);
      if (!/^\d+$/.test(x[2]!)) continue;
      const unit: any = ctx.unitOfPid(x[1]);
      if (!unit) continue;
      const r = readAt(unit, tMs);
      if (!r) continue;
      ctx.bump("neitherScaleTickRead");
      const printed = +x[2]!;
      if (Math.abs(printed - r.logged) > 1) continue;
      if (Math.abs(r.reading - r.logged) <= 1) continue;
      ctx.violate(
        "neitherScaleTickRead",
        "tick",
        tMs,
        `${unit.name}#${at}`,
        `[STATE] ${at} ${unit.name} printed ${printed}: row ${r.last.advancedActorCurrentHp}/${r.last.advancedActorMaxHp} on neither scale; its reading ${r.reading}`,
        l.slice(0, 160),
      );
    }
    // the owner's side on every tick; the other side only on a tick that
    // lists it — a friends-only tick leaves the enemies out on purpose
    // (codex 85-tk-L11-T551-1b #5; 1c #2: 605 4d0e0c78 r0 0:27, an
    // enemies-only tick left the 95 % friendly Druid off)
    const sides = new Set(
      [...printedPids].map((p) => (ctx.unitOfPid(p) as any)?.reaction),
    );
    const ownSide = (ctx.owner as any)?.reaction;
    for (const unit of ctx.players as any[]) {
      if (unit.reaction !== ownSide && !sides.has(unit.reaction)) continue;
      const pid = [...printedPids].find((p) => ctx.unitOfPid(p) === unit);
      if (pid !== undefined) continue;
      const r = readAt(unit, tMs);
      if (!r) continue;
      if ((unit.deathRecords ?? []).some((d: any) => d.timestamp <= tMs))
        continue;
      ctx.bump("neitherScaleTickRead");
      if (r.logged < 100 || r.reading >= 100) continue;
      ctx.violate(
        "neitherScaleTickRead",
        "omitted",
        tMs,
        `${unit.name}#${at}`,
        `[STATE] ${at} left ${unit.name} off at full: row ${r.last.advancedActorCurrentHp}/${r.last.advancedActorMaxHp} on neither scale; its reading ${r.reading}`,
        l.slice(0, 160),
      );
    }
  }
}
