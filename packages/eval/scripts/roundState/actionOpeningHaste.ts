import { passiveHasteFactorOf } from "@gladlog/analysis/src/data/hasteRating";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { unitHoldsScriptedTalent } from "@gladlog/analysis/src/utils/cooldowns";
import type { uniqueOpeningRoster } from "@gladlog/analysis/src/utils/openingHistory";
import { talentRankOf } from "@gladlog/analysis/src/utils/talentOwnership";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import type { ICombatUnit } from "@gladlog/parser-compat";

import data from "./actionGcdSpellHaste.json";

const solar = data.solarGrace;

// Both cast work and global recovery read the same opening loadout.
// This evaluation-only modifier must never stack with a shared entry.
export function openingPassiveHaste(metadata: ICombatUnit) {
  const shared = passiveHasteFactorOf((id) =>
    id !== solar.spell && unitHoldsScriptedTalent(metadata, id),
  );
  const base = { factor: shared, refs: [] as string[] };
  const ret = metadata.spec === solar.ret.spec;
  if ((!ret && metadata.spec !== solar.holySpec) || data.build !== inventory._meta.build) return base;
  const spec = Number(metadata.spec);
  const talents = talentsOf(metadata);
  const picks = talents?.filter((t) => t?.id1 === solar.node);
  if (!talents || picks?.length !== 1 || picks[0]?.id2 !== solar.entry || picks[0].count !== 1 ||
      !talents.every((t) => t && Number.isInteger(t.count) && t.count >= 0) ||
      !isLoadoutFullyResolved(spec, talents) || !choiceSelectionResolved(spec, talents, solar.spell) ||
      getPlayerTalentedSpellInfo(spec, talents)?.get(solar.spell)?.type !== "passive" ||
      !unitHoldsScriptedTalent(metadata, solar.spell)) return base;
  const pct = solar.pct + (ret ? solar.ret.delta : 0);
  return {
    factor: shared * (1 + pct / 100),
    refs: ["passive-talent:" + solar.spell, "DB2:SpellEffect/" + solar.effect,
      ...(ret ? ["DB2:SpellLabel/" + solar.ret.labelRow, "DB2:SpellEffect/" + solar.ret.effect] : [])],
  };
}

const effect = (spell: string, row: string, aura: number, pct: number) =>
  inventory._meta.build === "12.1.7.71319" &&
  inventory.rows.find(
    (r) =>
      r.spellId === spell &&
      r.rowId === row &&
      r.effect === 6 &&
      r.aura === aura &&
      r.basePoints === pct &&
      r.pvpMultiplier === 1 &&
      r.masks.every((m) => m === 0),
  );
const dark = effect("1250835", "1255095", 193, 3);
// Build 71319: effect 1027700 modifies label 1946 (390692 effect 1027701,
// aura 193, base zero). TraitDefinition 108702 curve 59069 scales by rank.
const borrowed = effect("390691", "1027700", 219, 5);
const infusion = effect("10060", "4249", 193, 20);

// Resolve once from the opening row, never from spells observed later.
// Recharge integrates these rates over time. A cast takes only the start rate.
export function priestHasteRanks(
  unit: ICombatUnit,
  roster: NonNullable<ReturnType<typeof uniqueOpeningRoster>>,
) {
  const talents = roster.info.talents;
  function rank(node: number, entry: number, spell: string) {
    const picks = talents.filter((t) => t[0] === node);
    return picks.length === 1 && picks[0][1] === entry && picks[0][2] === talentRankOf(unit, spell)
      ? picks[0][2]
      : 0;
  }
  if (
    !dark ||
    dark.activation !== "passive" ||
    dark.misc0 !== 0 ||
    !borrowed ||
    borrowed.activation !== "passive" ||
    !borrowed.targets.some((t) => t.spellId === "390692") ||
    !infusion ||
    infusion.activation !== "whileAura" ||
    infusion.misc0 !== 126
  )
    return;
  return {
    dark, borrowed,
    darkRank: rank(109020, 134859, dark.spellId),
    borrowedRank: rank(82572, 103697, borrowed.spellId),
  };
}
