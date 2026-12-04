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
 *    groundable. Kind = `Physical` / `landed on another unit as well`, or
 *    `no cast into a totem and no IMMUNE row …` when the log has neither
 *    shape in that second.
 *  - out of the total, `inventory | …`: IMMUNE rows of a control on a totem
 *    whose spell reaches another unit (an aura applied or refreshed, the
 *    caster's own direct hit, another miss row) outside the same-cast
 *    window and inside 1 s, or 1–3 s — what the window leaves in; the
 *    detail carries the nearest such row's offset.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { spellSchoolMask } from "@gladlog/analysis/src/data/spellSchools";
import { isControlSpell } from "@gladlog/analysis/src/utils/castMissRows";
import {
  GROUNDING_SAME_CAST_MS,
  isGroundableMiss,
  isGroundingTotemTarget,
} from "@gladlog/analysis/src/utils/groundingRedirects";

import {
  APPLIED,
  ev,
  type IRoundCtx,
  REFRESH,
  secOf,
  SUCCESS,
  tsOf,
} from "./ctx";

export const CHECKS = ["groundedNotGroundable"] as const;
const INVENTORY = "inventory | lands elsewhere 0.1–1 s from the totem's row";
const INVENTORY_FAR = "inventory | lands elsewhere 1–3 s from the totem's row";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `groundedNotGroundable|${INVENTORY}`,
  `groundedNotGroundable|${INVENTORY_FAR}`,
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
    if (rows.some((x) => isGroundableMiss(x.u, x.r, units))) continue;
    // a line with neither shape behind it (branch review 85-tk-L3-T481-1
    // #7: it passed unseen)
    if (rows.length === 0) {
      ctx.violate(
        C,
        "no cast into a totem and no IMMUNE row on one in the line's second",
        ctx.start + sec * 1000,
        `${ctx.roundKey}|${sec}|${name}|none`,
        `${name}: nothing in the log behind the line`,
        l.trim().slice(0, 200),
      );
      continue;
    }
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
      // every shape `isGroundableMiss` reads as the cast landing elsewhere
      // (branch review 85-tk-L3-T481-1 #8: an aura's application alone
      // missed a refresh, a hit and a miss row)
      const same = (x: any) =>
        !!x.spellId && nameOfId(x.spellId, x.spellName) === name;
      const deltas: number[] = [];
      const take = (x: any) => {
        const d = tsOf(x) - tsOf(r);
        if (Math.abs(d) > GROUNDING_SAME_CAST_MS && Math.abs(d) <= 3000)
          deltas.push(d);
      };
      for (const v of units) {
        if (v.id === r.destUnitId) continue;
        for (const a of (v.auraEvents ?? []) as any[])
          if (
            a.srcUnitId === u.id &&
            (ev(a) === APPLIED || ev(a) === REFRESH) &&
            same(a)
          )
            take(a);
      }
      for (const d of (u.damageOut ?? []) as any[])
        if (
          d.destUnitId !== r.destUnitId &&
          same(d) &&
          ev(d) !== "SPELL_PERIODIC_DAMAGE" &&
          (!d.srcUnitId || d.srcUnitId === u.id)
        )
          take(d);
      for (const x of (u.missesOut ?? []) as any[])
        if (x !== r && x.destUnitId !== r.destUnitId && same(x)) take(x);
      if (deltas.length === 0) continue;
      const nearest = deltas.reduce((a, b) =>
        Math.abs(b) < Math.abs(a) ? b : a,
      );
      ctx.violate(
        C,
        Math.abs(nearest) <= 1000 ? INVENTORY : INVENTORY_FAR,
        tsOf(r),
        `${ctx.roundKey}|${u.id}|${tsOf(r)}|inv`,
        `${name}: kept as groundable, the same spell reaches another unit ${nearest} ms from the totem's row`,
        "",
      );
    }
}
