import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { cooldownWaivers } from "../data/replayRechargeRules";
import { recordedPassiveRank } from "../utils/talentOwnership";
import { recentRemoval, withinGrantWindow } from "./grantTiming";

const rule = cooldownWaivers.find(r => r.spellId === "703")!;
export const garroteWaiver = {
  talent: rule.talent,
  button: rule.spellId, aura: rule.source, stealth: "392403",
  selected: (unit: ICombatUnit) => unit.spec === rule.spec && recordedPassiveRank(unit, rule.talent)?.count === 1,
};

// 71319 effect 1030587. A possible waiver of the previous spend
// defeats a denial even when the stricter replay receipt is missing.
// A gain after that spend cannot clear an already-running timer.
export function possibleGarroteWaiver(unit: ICombatUnit, past: ISpellEvent, ms: number) {
  const { talentSpellId, untalentedBaseSeconds, addSeconds } = rule.duration;
  const rank = recordedPassiveRank(unit, talentSpellId)?.count ?? 0;
  const duration = (untalentedBaseSeconds + rank * addSeconds) * 1000;
  // Effect 1030592 has the same -100% cooldown mask (family 8, bit 256).
  // The stealth buff has no fixed duration. Repeated gains are one state.
  const visible = unit.auraEvents.filter(a => a.srcUnitId === unit.id && a.destUnitId === unit.id &&
    (a.spellId === rule.source || a.spellId === garroteWaiver.stealth) && a.auraType === "BUFF" && a.logLine.event !== LogEvent.SPELL_AURA_REFRESH &&
    a.timestamp === a.logLine.timestamp && a.timestamp < ms);
  const removal = visible.find(a => recentRemoval(ms, a));
  if (removal) return removal;
  const rows = visible.filter(a => a.timestamp < past.timestamp ||
      (a.timestamp === past.timestamp && a.logLine.lineIndex != null && past.logLine.lineIndex != null &&
        a.logLine.lineIndex < past.logLine.lineIndex))
    .sort((a, b) => a.timestamp - b.timestamp || (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0));
  const stealth = rows.filter(a => a.spellId === garroteWaiver.stealth).at(-1);
  if (recentRemoval(past.timestamp, stealth)) return stealth;
  if (stealth?.logLine.event === LogEvent.SPELL_AURA_APPLIED) return stealth;
  // 900 late removals in 2,296 rank-adjusted pairs, at most 247 ms.
  const edge = rows.filter(a => a.spellId === rule.source).at(-1);
  if (recentRemoval(past.timestamp, edge)) return edge;
  if (edge?.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      withinGrantWindow(past.timestamp - edge.timestamp, duration, 247)) return edge;
}
