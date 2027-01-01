import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { recordedPassiveRank } from "../utils/talentOwnership";
import { recentRemoval, withinGrantWindow } from "./grantTiming";

// 71319 SpellCategories 51001 and effects 1141601/1351393 share
// category 1601. A temporary extra charge does not reset the base pool.
export const evasiveAction = {
  talent: "444926",
  button: "198793",
  aura: "444929",
  selected: (unit: ICombatUnit) =>
    unit.spec === "577" && recordedPassiveRank(unit, evasiveAction.talent)?.count === 1,
};

// 23 late removals in 46 pairs, at most 16 ms.
// Allow an early removal receipt. A refresh cannot start
// another three seconds, and the previous spend is not a free cast.
export function possibleEvasiveAction(rows: ICombatUnit["auraEvents"], ms: number, duration?: number) {
  const edge = rows.filter(a => a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
    a.logLine.event === LogEvent.SPELL_AURA_REMOVED).at(-1);
  if (recentRemoval(ms, edge)) return edge;
  if (edge?.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      duration && withinGrantWindow(ms - edge.timestamp, duration * 1000, 16)) return edge;
}
