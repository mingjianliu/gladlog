import { talentModifierOwnershipOf } from "@gladlog/analysis/src/utils/talentOwnership";
import {
  getSpecTalentTreeSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import {
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

// 12.1.7 Lightforged Blessing: the two spec-specific talent descriptions
// name different spenders. The ally heal (403460) is a triggered effect,
// distinct from the attack, the button's own protection and self heal 407467.
export function allyHealTalent(spec: CombatUnitSpec, spell: string) {
  switch (spec) {
    case CombatUnitSpec.Paladin_Retribution:
      if (spell === "53385") return "403479";
      break;
    case CombatUnitSpec.Paladin_Protection:
      if (spell === "53600") return "406468";
      break;
    case CombatUnitSpec.Paladin_Holy:
      if (spell === "415091" || spell === "2812") return "406468";
  }
}

/** An absent modifier can rule out only this ally heal. Never infer that a
 * trigger landed from a learned talent, or that the hostile cone was aimed. */
export function missingAllyHealTalent(
  actor: ICombatUnit,
  spell: string,
  ms: number,
) {
  const talent = allyHealTalent(actor.spec, spell);
  if (!talent) return;
  const loadout = { ...actor, spellCastEvents: [], auraEvents: [] };
  const choices = talentsOf(loadout);
  if (
    !choices?.some((t) => t && t.count > 0) ||
    choices.some((t) => !t || !Number.isInteger(t.count) || t.count < 0) ||
    !getSpecTalentTreeSpellInfo(Number(actor.spec)).has(talent) ||
    !isLoadoutFullyResolved(Number(actor.spec), choices) ||
    talentModifierOwnershipOf(loadout, talent) !== "no"
  )
    return;
  // Conflicting evidence in the visible prefix leaves the route open for
  // review. A later effect must not rewrite an earlier eligibility check.
  if (
    actor.healOut.some(
      (row) =>
        row.srcUnitId === actor.id &&
        row.logLine.event === LogEvent.SPELL_HEAL &&
        (row.spellId === "403460" || row.spellId === "407467") &&
        row.logLine.timestamp <= ms,
    )
  )
    return;
  return talent;
}
