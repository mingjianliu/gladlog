/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy parse objects are untyped */
/**
 * scan5/t481.ts — pipeline ticket T481 (GH #258 A5): a `[GROUNDED]` line
 * says a spell was redirected into a Grounding Totem. An IMMUNE row on the
 * totem is also what an area or path effect writes for a totem standing in
 * it (bfa9e37e 5:58: Bull Rush, Physical, three players stunned within
 * 75 ms). The producer's own test, `isGroundableMiss`.
 *
 *  - `groundedNotGroundable`: counted — every printed `[GROUNDED]` line.
 *    Violation: no cast of that spell was aimed at a totem in the line's
 *    second, and none of the IMMUNE rows of it on a totem then is
 *    groundable. Kind = `Physical` / `landed on another unit as well`.
 *  - out of the total, `inventory | …`: IMMUNE rows of a control on a totem
 *    whose spell lands on another unit later than the same-cast window and
 *    inside 1 s — what the window leaves in.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { spellSchoolMask } from "@gladlog/analysis/src/data/spellSchools";
import { isControlSpell } from "@gladlog/analysis/src/utils/castMissRows";
import {
  GROUNDING_SAME_CAST_MS,
  isGroundableMiss,
  isGroundingTotemTarget,
} from "@gladlog/analysis/src/utils/groundingRedirects";

import { APPLIED, ev, type IRoundCtx, secOf, SUCCESS, tsOf } from "./ctx";

export const CHECKS = ["groundedNotGroundable"] as const;
const INVENTORY = "inventory | lands elsewhere 0.1–1 s from the totem's row";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `groundedNotGroundable|${INVENTORY}`,
]);

const LINE = /^\s*(\d+:\d\d)\s+\[GROUNDED\]\s+.*'s (.+) was redirected into /;
const nameOfId = (id: unknown, fallback: unknown): string =>
  getEnglishSpellName(String(id ?? ""), String(fallback ?? ""));

export function run(ctx: IRoundCtx): void {
  const C = "groundedNotGroundable";
  const units = ctx.units as any[];
  const secAt = (r: any) => Math.floor((tsOf(r) - ctx.start) / 1000);
  for (const l of ctx.lines) {
    const m = LINE.exec(l);
    if (!m) continue;
    ctx.bump(C);
    const sec = secOf(m[1]!);
    const name = m[2]!;
    const aimed = units.some((u) =>
      ((u.spellCastEvents ?? []) as any[]).some(
        (c) =>
          ev(c) === SUCCESS &&
          secAt(c) === sec &&
          nameOfId(c.spellId, c.spellName) === name &&
          isGroundingTotemTarget(c.destUnitId, c.destUnitName),
      ),
    );
    if (aimed) continue;
    const rows: Array<{ u: any; r: any }> = [];
    for (const u of units)
      for (const r of (u.missesOut ?? []) as any[])
        if (
          r.missType === "IMMUNE" &&
          secAt(r) === sec &&
          nameOfId(r.spellId, r.spellName) === name &&
          isGroundingTotemTarget(r.destUnitId, r.destUnitName)
        )
          rows.push({ u, r });
    if (
      rows.length === 0 ||
      rows.some((x) => isGroundableMiss(x.u, x.r, units))
    )
      continue;
    const first = rows[0]!;
    ctx.violate(
      C,
      spellSchoolMask(String(first.r.spellId)) === 1
        ? "Physical"
        : "landed on another unit as well",
      tsOf(first.r),
      `${ctx.roundKey}|${first.u.id}|${tsOf(first.r)}`,
      `${name}: an IMMUNE row on a totem at ${((tsOf(first.r) - ctx.start) / 1000).toFixed(3)}s that is no redirect`,
      l.trim().slice(0, 200),
    );
  }
  if (!ctx.firstOwnerOfRound) return;
  for (const u of units)
    for (const r of (u.missesOut ?? []) as any[]) {
      if (
        r.missType !== "IMMUNE" ||
        !r.spellId ||
        !isControlSpell(String(r.spellId)) ||
        !isGroundingTotemTarget(r.destUnitId, r.destUnitName) ||
        !isGroundableMiss(u, r, units)
      )
        continue;
      const name = nameOfId(r.spellId, r.spellName);
      const late = units.some(
        (v) =>
          v.id !== r.destUnitId &&
          ((v.auraEvents ?? []) as any[]).some(
            (a) =>
              a.srcUnitId === u.id &&
              ev(a) === APPLIED &&
              nameOfId(a.spellId, a.spellName) === name &&
              Math.abs(tsOf(a) - tsOf(r)) > GROUNDING_SAME_CAST_MS &&
              Math.abs(tsOf(a) - tsOf(r)) <= 1000,
          ),
      );
      if (!late) continue;
      ctx.violate(
        C,
        INVENTORY,
        tsOf(r),
        `${ctx.roundKey}|${u.id}|${tsOf(r)}|inv`,
        `${name}: kept as groundable, the same spell lands on another unit within 1 s`,
        "",
      );
    }
}
