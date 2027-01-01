import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import { CD_INSTANT_SLACK_S, chargeStateAt } from "../utils/cooldowns";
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

export function possibleDeathblow(unit: ICombatUnit, past: number, ms: number, since?: number) {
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
  const gain = unit.auraEvents.filter(a => a.srcUnitId === unit.id && a.destUnitId === unit.id &&
    a.auraType === "BUFF" && a.spellId === deathblow.aura && a.timestamp >= from &&
    a.timestamp < ms && a.logLine.timestamp < ms && a.logLine.event === LogEvent.SPELL_AURA_APPLIED)
    .sort((a, b) => b.timestamp - a.timestamp)[0];
  if (!gain || since == null || since > gain.timestamp) return gain;
  // Start full at the last gain as an upper bound. Ignore same-ms
  // spends so uncertain order can only increase the possible stock.
  const after = spends.filter(t => t > gain.timestamp).map(t => (t - gain.timestamp) / 1000);
  const stock = chargeStateAt(after, double ? 8 : 10, double ? 2 : 1,
    (ms - gain.timestamp) / 1000 + CD_INSTANT_SLACK_S);
  if (stock.charges > 0) return gain;
}
