import {
  PASSIVE_HASTE_TALENTS,
  passiveHasteFactorOf,
} from "@gladlog/analysis/src/data/hasteRating";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { unitHoldsScriptedTalent } from "@gladlog/analysis/src/utils/cooldowns";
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
  const shared = passiveHasteFactorOf((id) => unitHoldsScriptedTalent(metadata, id));
  const base = { factor: shared, refs: [] as string[] };
  const ret = metadata.spec === solar.ret.spec;
  if ((!ret && metadata.spec !== "65") || data.build !== inventory._meta.build ||
      Object.hasOwn(PASSIVE_HASTE_TALENTS, solar.spell)) return base;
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
      ...(ret ? ["DB2:SpellLabel/" + solar.ret.label, "DB2:SpellEffect/" + solar.ret.effect] : [])],
  };
}
