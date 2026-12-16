import {
  hasteRatingOf,
  ratingHasteFactorOf,
} from "@gladlog/analysis/src/data/hasteRating";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { GCD_FLOOR_MS } from "@gladlog/analysis/src/utils/pressRow";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import type { ICombatUnit } from "@gladlog/parser-compat";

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

// Solar Grace: SpellMisc 723712 is passive with no duration. Unlike
// Rush of Light, this is an unconditional all-haste modifier, not a proc.
const solar = inventory.rows.find((r) =>
  r.rowId === "1119163" && r.spellId === "431404" && r.effect === 6 &&
  r.aura === 193 && r.activation === "passive" && r.basePoints === 5 &&
  r.pvpMultiplier === 1 && r.masks.every((mask) => mask === 0),
);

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
  const spec = Number(unit.spec);
  const talents = solar && (spec === 65 || spec === 70) ? talentsOf(metadata) : undefined;
  // TraitNodeXTraitNodeEntry 134228 / TraitDefinition 140763. Even a
  // single-entry node must match the recorded entry and its one rank.
  const purchased = talents?.filter((t) => t?.id1 === 109750);
  const permanent =
    solar && purchased?.length === 1 && purchased[0]?.id2 === 136008 && purchased[0].count === 1 &&
    talents && talents.every((t) => t && Number.isInteger(t.count) && t.count >= 0) &&
    isLoadoutFullyResolved(spec, talents) && choiceSelectionResolved(spec, talents, solar.spellId) &&
    getPlayerTalentedSpellInfo(spec, talents)?.get(solar.spellId)?.type === "passive"
      ? {
          duration: Math.max(GCD_FLOOR_MS, Math.ceil(1500 / (speed * (1 + solar.basePoints / 100)))),
          refs: ["DB2:SpellEffect/" + solar.rowId, "passive-talent:" + solar.spellId],
        }
      : undefined;
  return {
    permanent,
    duration,
    ref: "opening-haste-rating:" + unit.id + "@" + startMs + "/" + rating,
    row: (id: string) => rows.get(unit.spec + "/" + id),
  };
}
