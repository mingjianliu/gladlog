import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import { recordedPassiveRank } from "../utils/talentOwnership";

// 71319 category 1873. Effects 809194/1026383 change 1 x 10 s to
// 2 x 8 s. A new Deathblow can invalidate the serial ledger even
// after its aura ends. Never infer two charges or reset on refresh.
export const deathblow = {
  doubleTalent: "321460",
  talent: "343248",
  button: "466930", aura: "378770",
  selected: (unit: ICombatUnit) => unit.spec === "254" && recordedPassiveRank(unit, deathblow.talent)?.count === 1,
};

export function possibleDeathblow(unit: ICombatUnit, past: number, ms: number) {
  const double = recordedPassiveRank(unit, deathblow.doubleTalent)?.count === 1;
  // A full idle interval erases any difference in stock. Use all
  // category members, including replacement buttons, in this history.
  const category = SHARED_CHARGE_CATEGORY[deathblow.button];
  if (!category) return;
  const spends = unit.spellCastEvents.filter(c => c.srcUnitId === unit.id &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && c.timestamp < ms && c.logLine.timestamp < ms &&
    SHARED_CHARGE_CATEGORY[c.spellId] === category).map(c => c.timestamp).sort((a, b) => a - b);
  let from = past;
  if (double) {
    for (let i = spends.length - 1; i >= 0; i--) {
      const at = spends[i]!;
      if (from - at >= 16000) break;
      from = at;
    }
  }
  return unit.auraEvents.find(a => a.srcUnitId === unit.id && a.destUnitId === unit.id &&
    a.auraType === "BUFF" && a.spellId === deathblow.aura && a.timestamp >= from &&
    a.timestamp < ms && a.logLine.timestamp < ms && a.logLine.event === LogEvent.SPELL_AURA_APPLIED);
}
