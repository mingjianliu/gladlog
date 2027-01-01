import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { observedProcRecoveryRules } from "../data/observedProcRechargeRules";
import { recordedPassiveRank } from "../utils/talentOwnership";

const surging = observedProcRecoveryRules.find(rule => rule.source === "391559")!;

// 71319 effect 1289952 gives an Aimed Shot a 15% chance. Only the
// replay receipt can credit stock. An opportunity can veto a denial.
export function possibleRapidFireReset(
  unit: ICombatUnit, id: string, past: ISpellEvent | undefined, ms: number,
) {
  if (!surging.targets.includes(id) || unit.spec !== surging.spec ||
      !past || past.srcUnitId !== unit.id || past.spellId !== id ||
      past.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || past.timestamp >= ms ||
      !recordedPassiveRank(unit, surging.source)) return false;
  return unit.spellCastEvents.some(c => c.srcUnitId === unit.id &&
    c.spellId === surging.receipt!.cast && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    c.timestamp < ms && (c.timestamp > past.timestamp ||
      (c.timestamp === past.timestamp && (c.logLine.lineIndex == null || past.logLine.lineIndex == null ||
        c.logLine.lineIndex > past.logLine.lineIndex))));
}
