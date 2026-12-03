/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t503.ts — ticket T503: the knockback DR category was a hand list of
 * three ids (Thunderstorm 51490, Typhoon 132469, Gorefiend's Grasp 108199)
 * while DB2 SpellCategories.DiminishType 8 (the client's
 * Enum.SpellDiminishCategory AoEKnockback) names 138 at 12.1.5 — Typhoon's
 * 61391, Wing Buffet 357214, Rising Dragon Sweep 460280 among them.
 *
 * DB2 is read from the datagen cache at the product's build
 * (`db2Lines("SpellCategories")`).
 *
 *  - `knockbackAuraNoDr`: an application on a player of an aura whose
 *    DiminishType is 8 that the product does not file under Knockback
 *    (`getDRCategory`). Kinds by spell. Counted: every application of a
 *    DiminishType 8 aura on a player.
 *  - `knockbackFiledNotDb2`: an application on a player of an aura the
 *    product files under Knockback whose DiminishType is not 8 (the reverse
 *    direction: nothing hand-kept is left). Counted: every application of
 *    an aura filed under Knockback.
 *  - `dimBitUnfiled` (measured, an inventory): applications on a player of
 *    an aura whose DiminishType the generator files under no category — bit
 *    2 (taunt, unfiled on purpose, T478), 256, and the values with two bits
 *    set (T478: record-only). Kinds by value and spell.
 */
import { getDRCategory } from "@gladlog/analysis/src/utils/drAnalysis";

import { APPLIED, ev, type IRoundCtx, nameOf, tsOf } from "./ctx";
import { db2Lines } from "./db2Cache";

export const CHECKS = [
  "knockbackAuraNoDr",
  "knockbackFiledNotDb2",
  "dimBitUnfiled",
] as const;
export const MEASURED_ONLY: ReadonlySet<string> = new Set(["dimBitUnfiled"]);
export const DB2_TABLES = {
  knockbackAuraNoDr: ["SpellCategories"],
  knockbackFiledNotDb2: ["SpellCategories"],
  dimBitUnfiled: ["SpellCategories"],
} as const;

const KNOCKBACK_BIT = 8;
/** the values `genDrCategories.ts` files */
const FILED = new Set([1, 4, 8, 16, 32, 64, 128]);

let dim: Map<string, number> | undefined;
/** spell id → DiminishType (DifficultyID 0, first row, non-zero) */
function dimTypes(): Map<string, number> {
  if (dim) return dim;
  dim = new Map();
  const lines = db2Lines("SpellCategories");
  if (!lines) return dim;
  const head = lines[0]!.split(",");
  const [iSpell, iDiff, iDim] = ["SpellID", "DifficultyID", "DiminishType"].map(
    (c) => head.indexOf(c),
  );
  const seen = new Set<string>();
  for (const l of lines.slice(1)) {
    const f = l.split(",");
    const id = f[iSpell!];
    if (!id || f[iDiff!] !== "0" || seen.has(id)) continue;
    seen.add(id);
    const v = Number(f[iDim!]);
    if (v > 0) dim.set(id, v);
  }
  return dim;
}

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const types = dimTypes();
  for (const u of ctx.players) {
    for (const a of (u.auraEvents ?? []) as any[]) {
      if (ev(a) !== APPLIED || a.destUnitId !== u.id) continue;
      const id = String(a.spellId);
      const v = types.get(id);
      const filed = getDRCategory(id);
      const at = Math.round(tsOf(a));
      const fact = `${u.id}|${id}|${at}`;
      const detail = `${nameOf(id)} ${id} (DiminishType ${v ?? 0}, filed ${filed}) on ${u.name} at ${((tsOf(a) - ctx.start) / 1000).toFixed(3)} s from ${a.srcUnitName ?? a.srcUnitId}`;
      if (v === KNOCKBACK_BIT) {
        ctx.bump("knockbackAuraNoDr");
        if (filed !== "Knockback")
          ctx.violate(
            "knockbackAuraNoDr",
            `${nameOf(id)} ${id}`,
            at,
            fact,
            detail,
          );
      }
      if (filed === "Knockback") {
        ctx.bump("knockbackFiledNotDb2");
        if (v !== KNOCKBACK_BIT)
          ctx.violate(
            "knockbackFiledNotDb2",
            `${nameOf(id)} ${id}`,
            at,
            fact,
            detail,
          );
      }
      if (v !== undefined && !FILED.has(v)) {
        ctx.bump("dimBitUnfiled");
        ctx.violate(
          "dimBitUnfiled",
          `DiminishType ${v}: ${nameOf(id)} ${id}`,
          at,
          fact,
          detail,
        );
      }
    }
  }
}
