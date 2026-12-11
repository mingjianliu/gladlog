import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { talentOwnershipOf } from "./talentOwnership";
import { choiceSelectionResolved, talentsOf } from "./talents";

export const GRIMOIRE_IMP_LORD_ID = "1276452";
export const WARLOCK_SINGE_MAGIC_ID = "132411";
const IMP_LORD_NPC_ID = "258584";
export const GRIMOIRE_IMP_LORD_COOLDOWN_S = 120;
export const WARLOCK_SINGE_MAGIC_COOLDOWN_S = 15;

export function isImpLordGuid(id: string | undefined): boolean {
  return id?.startsWith("Creature-") === true && id.split("-")[5] === IMP_LORD_NPC_ID;
}

function lastSuccess(unit: ICombatUnit, spellId: string, atMs: number): number {
  let last = -Infinity;
  for (const row of unit.spellCastEvents ?? []) {
    if (
      row.spellId === spellId &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      row.logLine.timestamp <= atMs
    )
      last = Math.max(last, row.logLine.timestamp);
  }
  return last;
}

export function holdsGrimoireImpLord(unit: ICombatUnit): boolean {
  if (unit.spec !== CombatUnitSpec.Warlock_Demonology) return false;
  if (lastSuccess(unit, GRIMOIRE_IMP_LORD_ID, Infinity) !== -Infinity) return true;
  const talents = talentsOf(unit);
  return !!talents?.length &&
    choiceSelectionResolved(Number(unit.spec), talents, GRIMOIRE_IMP_LORD_ID) &&
    talentOwnershipOf(unit, GRIMOIRE_IMP_LORD_ID) === "yes";
}

/** The summoned Imp cleanses its owner once. It also starts the owner's
 * 15 s Singe cooldown. The owner's button can be used from that recovery
 * until Grimoire returns, and each own 132411 press costs another 15 s.
 * The permanent Imp's casts do not spend either button. */
export function impLordCleanseAt(
  unit: ICombatUnit,
  targetName: string,
  atMs: number,
  throughMs = atMs,
): string | undefined {
  if (!holdsGrimoireImpLord(unit)) return undefined;
  const summonAt = lastSuccess(unit, GRIMOIRE_IMP_LORD_ID, atMs);
  const grimoireBackAt = summonAt + GRIMOIRE_IMP_LORD_COOLDOWN_S * 1000;
  if (atMs >= grimoireBackAt)
    return targetName === unit.name ? GRIMOIRE_IMP_LORD_ID : undefined;
  const singeBackAt =
    Math.max(summonAt, lastSuccess(unit, WARLOCK_SINGE_MAGIC_ID, atMs)) +
    WARLOCK_SINGE_MAGIC_COOLDOWN_S * 1000;
  return atMs >= singeBackAt && throughMs <= grimoireBackAt
    ? WARLOCK_SINGE_MAGIC_ID
    : undefined;
}
