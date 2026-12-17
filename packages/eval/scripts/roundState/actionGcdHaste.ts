import {
  hasteRatingOf,
  ratingHasteFactorOf,
} from "@gladlog/analysis/src/data/hasteRating";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { GCD_FLOOR_MS } from "@gladlog/analysis/src/utils/pressRow";
import type { ICombatUnit } from "@gladlog/parser-compat";

import { openingPassiveHaste } from "./actionOpeningHaste";

// Passive MOD_GLOBAL_COOLDOWN_BY_HASTE_REGEN, resolved against the
// triggering button's class mask. Never transfer a spec row via a shared
// button ID, a talent edge, a proc, or the prospective replacement spell.
const rows = new Map<string, string>();
for (const r of inventory.rows) {
  if (
    r.effect !== 6 ||
    r.aura !== 417 ||
    r.activation !== "passive" ||
    r.basePoints !== 100 ||
    r.pvpMultiplier !== 1
  )
    continue;
  for (const e of inventory.edges) {
    if (e.path !== "spec" || e.hop !== 0 || e.spellId !== r.spellId) continue;
    for (const spec of e.specIds)
      for (const t of r.targets)
        if (t.via === "mask") rows.set(spec + "/" + t.spellId, r.rowId);
  }
}

export function openingGcdHaste(
  unit: ICombatUnit,
  startMs: number,
  build: string,
) {
  if (inventory._meta.build !== build || !unit.spec) return;
  const opening = logInstantOf(unit, startMs);
  const metadata = {
    ...unit,
    spellCastEvents: [],
    auraEvents: [],
    logStatedStartMs: typeof opening === "number" ? opening : opening.statedMs,
  };
  const rating = hasteRatingOf(metadata);
  const speed = ratingHasteFactorOf(metadata);
  if (!rating || !speed || speed <= 1) return;
  const duration = Math.max(GCD_FLOOR_MS, Math.ceil(1500 / speed));
  const passive = openingPassiveHaste(metadata);
  return {
    permanent: passive.refs.length ? {
      duration: Math.max(GCD_FLOOR_MS, Math.ceil(1500 / (speed * passive.factor))),
      factor: passive.factor,
      refs: passive.refs,
    } : undefined,
    speed,
    duration,
    ref: "opening-haste-rating:" + unit.id + "@" + startMs + "/" + rating,
    row: (id: string) => rows.get(unit.spec + "/" + id),
  };
}
