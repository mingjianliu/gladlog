/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, damageIn) */
/**
 * scan5/t558.ts — pipeline T558 (GH #268 I2; eb13e321 r3 D4): a reflected
 * DoT copy ticking on its own caster was listed `<spell> (own)` in a Top
 * sources list — a Death Knight's Pestilence, sent back by Spell Reflection,
 * ticked DK → DK for six seconds and read self-inflicted.
 *
 * Truth from the log: a unit's own damage row of its own spell that is a
 * reflect's return (`reflectReturnOf` over the product's REFLECT rows,
 * `reflectRowsByCaster`), a dispel backlash left out (its own entry, R126).
 *
 *  - `topSourceOwnReflected`: every `<spell> (own)` entry of a `Top
 *    sources:` / `Top damage in final Ns:` list. Kind `reflected copy`: one
 *    of the round's units took such a reflected return of that spell in the
 *    15 s up to the line's second (`lineSecond`: a window header's end; the
 *    lists read at most that far back).
 *    An upper bound on the defect: the scan does not resolve which unit the
 *    list is about.
 */
import {
  reflectReturnOf,
  reflectRowsByCaster,
} from "@gladlog/analysis/src/context/spellOutcomeLines";
import { BACKLASH_DEBUFF_OF } from "@gladlog/analysis/src/data/backlashCc";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";

import { type IRoundCtx, tsOf } from "./ctx";

export const CHECKS = ["topSourceOwnReflected"] as const;

const LIST = /Top (?:sources|damage in final \d+s): (.+)$/;
const OWN = /(?:^|, )((?:deferred )?[A-Z][^,()]*?) \(own\)/g;
const LOOKBACK_MS = 15_000;

/** The second a timeline line is read at: its own `m:ss`, or the end of a
 *  window header's `m:ss–m:ss` (a `[DMG SPIKE]`'s list reads that window;
 *  T558-1 check: read only as `m:ss `, a window header kept the line
 *  before's second and the scan missed 3 of the 5 lists the fix changed). */
export function lineSecond(line: string): number | undefined {
  const m = /^\s*(\d+):(\d\d)(?:–(\d+):(\d\d))?\s/.exec(line);
  if (!m) return undefined;
  return m[3] !== undefined
    ? Number(m[3]) * 60 + Number(m[4])
    : Number(m[1]) * 60 + Number(m[2]);
}

export function run(ctx: IRoundCtx): void {
  const C = "topSourceOwnReflected";
  const lines = ctx.lines.filter((l) => LIST.test(l));
  if (lines.length === 0) return;
  // every reflected return a unit took of its own spell: name → instants
  const returns = new Map<string, number[]>();
  const rows = reflectRowsByCaster(ctx.units as never);
  for (const u of ctx.units as any[]) {
    const list = (rows.get(u.id) ?? []).map((m) => ({
      t: m.logLine.timestamp,
      spellId: String(m.spellId),
    }));
    if (list.length === 0) continue;
    for (const d of (u.damageIn ?? []) as any[]) {
      if (d.srcUnitId !== u.id) continue;
      const id = String(d.spellId ?? "");
      if (!id || BACKLASH_DEBUFF_OF.has(id)) continue;
      if (!reflectReturnOf(u, u.id, list, id, tsOf(d))) continue;
      const name = getEnglishSpellName(id, d.spellName ?? "");
      const l = returns.get(name) ?? [];
      l.push(tsOf(d));
      returns.set(name, l);
    }
  }
  let sec = 0;
  for (const line of ctx.lines) {
    const at = lineSecond(line);
    if (at !== undefined) sec = at;
    const m = LIST.exec(line);
    if (!m) continue;
    const atMs = ctx.start + (sec + 1) * 1000;
    for (const o of m[1]!.matchAll(OWN)) {
      const name = o[1]!.replace(/^deferred /, "");
      ctx.bump(C);
      const hits = returns.get(name);
      if (!hits?.some((t) => t <= atMs && t >= atMs - LOOKBACK_MS)) continue;
      ctx.violate(
        C,
        "reflected copy",
        atMs - 1000,
        `${name}#${sec}`,
        `${name} (own) at ${sec}s: a reflected return of it landed on its caster in the 15 s before`,
        line.trim(),
      );
    }
  }
}
