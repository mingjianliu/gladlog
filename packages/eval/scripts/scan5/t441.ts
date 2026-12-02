/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, damageIn, absorbsIn) */
/**
 * scan5/t441.ts — pipeline ticket T441 (GH #225 E5, user ruling 2026-12-02):
 * Spell Reflection returns the log does not split between two reflected
 * spells are stated as one `[REFLECTED]` line over the spells together, and
 * the line says so (`REFLECT_UNSPLIT_NOTE`).
 *
 *  - `reflectedUnsplitReturns`: counted — every non-control `[REFLECTED]`
 *    line of the context. Kinds: `note without the shape` (the line carries
 *    the note, but the raw rows do not show two or more returns under
 *    Spell Reflection's own id from that reflector on that caster between
 *    0.5 s before the line and 3 s after its last reflected row, or the
 *    line names fewer than two spells); `another amount` (the printed
 *    `Nk` is not the entry's rounded sum); `printed twice` (a second line
 *    for an entry a line already states); `unsplit entry not printed` (the
 *    producer's `unsplit` entry has no line with the note and its names at
 *    its second); `note on another entry` (a line with the note where the
 *    producer has no `unsplit` entry).
 *  - out of the total, `inventory | unsplit line`: how many such lines.
 */
import {
  REFLECT_DIRECT_RETURN_MS,
  REFLECT_OWN_ID_LEAD_MS,
  REFLECT_UNSPLIT_NOTE,
  reflectedSpells,
} from "@gladlog/analysis/src/context/spellOutcomeLines";

import { type IRoundCtx, parseReflectedLine, tsOf } from "./ctx";

export const CHECKS = ["reflectedUnsplitReturns"] as const;
const INVENTORY = "unsplit line";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `reflectedUnsplitReturns|${INVENTORY}`,
]);

const SPELL_REFLECTION_ID = "23920";

export function run(ctx: IRoundCtx): void {
  const C = "reflectedUnsplitReturns";
  let entries: ReturnType<typeof reflectedSpells>;
  try {
    entries = reflectedSpells(ctx.units, ctx.start);
  } catch {
    return;
  }
  const unsplit = entries.filter((e) => e.unsplit);
  const seen = new Set<(typeof entries)[number]>();
  for (const l of ctx.lines) {
    const p = parseReflectedLine(l);
    if (!p || p.backK === null) continue;
    ctx.bump(C);
    if (!l.includes(REFLECT_UNSPLIT_NOTE)) continue;
    const caster = ctx.unitOfPid(p.casterPid);
    const reflector = ctx.unitOfPid(p.reflectorPid);
    const tMs = ctx.start + p.sec * 1000;
    const id = `${p.casterPid}#${p.sec}#${p.spell}`;
    ctx.violate(
      C,
      INVENTORY,
      tMs,
      id,
      `${p.spell} ${p.backK}k`,
      l.slice(0, 220),
    );
    const e = unsplit.find(
      (x) =>
        x.casterId === caster?.id &&
        x.reflectorId === reflector?.id &&
        Math.floor(x.atSeconds) === p.sec &&
        x.spellName === p.spell,
    );
    if (!e) {
      ctx.violate(
        C,
        "note on another entry",
        tMs,
        id,
        `no unsplit entry of the producer at ${p.sec}s for ${p.spell}`,
        l.slice(0, 220),
      );
      continue;
    }
    if (seen.has(e))
      ctx.violate(
        C,
        "printed twice",
        tMs,
        id,
        `${p.spell}: a second line for one entry`,
        l.slice(0, 220),
      );
    seen.add(e);
    if (Math.round(e.damageBack / 1000) !== p.backK)
      ctx.violate(
        C,
        "another amount",
        tMs,
        id,
        `${p.spell}: printed ${p.backK}k, the entry's sum is ${Math.round(e.damageBack / 1000)}k`,
        l.slice(0, 220),
      );
    const from = Math.min(...e.rowsMs) - REFLECT_OWN_ID_LEAD_MS;
    const to = Math.max(...e.rowsMs) + REFLECT_DIRECT_RETURN_MS;
    // landed hits count each; an absorbed row counts when no hit landed in
    // its millisecond (the producer's reading)
    const landed: number[] = [];
    const absorbedOnly = new Set<number>();
    for (const d of (caster?.damageIn ?? []) as any[])
      if (
        d.spellId === SPELL_REFLECTION_ID &&
        d.srcUnitId === reflector?.id &&
        tsOf(d) >= from &&
        tsOf(d) <= to
      )
        landed.push(tsOf(d));
    for (const a of (caster?.absorbsIn ?? []) as any[])
      if (
        a.attackSpellId === SPELL_REFLECTION_ID &&
        a.attackerId === reflector?.id &&
        a.timestamp >= from &&
        a.timestamp <= to
      )
        if (!landed.includes(a.timestamp)) absorbedOnly.add(a.timestamp);
    const returns = { size: landed.length + absorbedOnly.size };
    if (returns.size < 2 || new Set(e.rowSpellNames).size < 2)
      ctx.violate(
        C,
        "note without the shape",
        tMs,
        id,
        `${p.spell}: ${returns.size} return row(s) under ${SPELL_REFLECTION_ID}, ${new Set(e.rowSpellNames).size} spell(s) named`,
        l.slice(0, 220),
      );
  }
  if (!ctx.owner) return;
  for (const e of unsplit)
    if (!seen.has(e))
      ctx.violate(
        C,
        "unsplit entry not printed",
        ctx.start + e.atSeconds * 1000,
        `${e.casterId}#${Math.floor(e.atSeconds)}#${e.spellName}`,
        `${e.spellName} ${Math.round(e.damageBack / 1000)}k at ${e.atSeconds.toFixed(2)}s has no line with the note`,
        "",
      );
}
