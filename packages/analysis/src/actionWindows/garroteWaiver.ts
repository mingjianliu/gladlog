import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { cooldownWaivers } from "../data/replayRechargeRules";
import { recordedPassiveRank } from "../utils/talentOwnership";

const rule = cooldownWaivers.find(r => r.spellId === "703")!;
export const garroteWaiver = {
  button: rule.spellId, aura: rule.source,
  selected: (unit: ICombatUnit) => unit.spec === rule.spec && recordedPassiveRank(unit, rule.talent)?.count === 1,
};

// 71319 effect 1030587. A possible waiver of the previous spend
// defeats a denial even when the stricter replay receipt is missing.
// A gain after that spend cannot clear an already-running timer.
export function possibleGarroteWaiver(unit: ICombatUnit, past: ISpellEvent) {
  const { talentSpellId, untalentedBaseSeconds, addSeconds } = rule.duration;
  const rank = recordedPassiveRank(unit, talentSpellId)?.count ?? 0;
  const duration = (untalentedBaseSeconds + rank * addSeconds) * 1000;
  const edge = unit.auraEvents.filter(a => a.srcUnitId === unit.id && a.destUnitId === unit.id &&
    a.spellId === rule.source && a.auraType === "BUFF" && a.logLine.event !== LogEvent.SPELL_AURA_REFRESH &&
    a.timestamp === a.logLine.timestamp && (a.timestamp < past.timestamp ||
      (a.timestamp === past.timestamp && a.logLine.lineIndex != null && past.logLine.lineIndex != null &&
        a.logLine.lineIndex < past.logLine.lineIndex))).at(-1);
  if (edge?.logLine.event === LogEvent.SPELL_AURA_APPLIED && past.timestamp - edge.timestamp < duration) return edge;
}
