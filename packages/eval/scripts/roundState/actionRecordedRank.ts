import { nodeMaps } from "@gladlog/analysis/src/data/talentStrings";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import type { ICombatUnit } from "@gladlog/parser-compat";

// A receipt needs a recorded purchase in addition to the shared ownership
// verdict. A normal one-entry node can otherwise resolve by node alone.
export function recordedPassiveRank(unit: ICombatUnit, spellId: string) {
  const spec = Number(unit.spec);
  const tree = nodeMaps[spec];
  const talents = talentsOf(unit);
  if (
    !tree || !talents || !talents.every((t) => t && Number.isInteger(t.count) && t.count >= 0) ||
    !isLoadoutFullyResolved(spec, talents) || !choiceSelectionResolved(spec, talents, spellId) ||
    talentOwnershipFromTables(unit, spellId) !== "yes" ||
    getPlayerTalentedSpellInfo(spec, talents)?.get(spellId)?.type !== "passive"
  ) return;
  const picks = talents.filter((t) => {
    if (!t || !t.count) return false;
    const node = tree.classNodeMap[t.id1] ?? tree.specNodeMap[t.id1] ??
      tree.heroNodeMap[t.id1] ?? tree.subtreeNodeMap[t.id1];
    return node?.entries.some((e) =>
      e.id === t.id2 && "spellId" in e && String(e.spellId) === spellId &&
      t.count <= e.maxRanks,
    );
  });
  const [pick] = picks;
  if (picks.length !== 1 || !pick || talents.filter((t) => t?.id1 === pick.id1).length !== 1) return;
  return pick;
}
