import {
  CombatUnitClass, CombatUnitPowerType, CombatUnitSpec,
  type ICombatUnit, type ISpellEvent, LogEvent,
} from "@gladlog/parser-compat";

import { hasLiveRelist, RESYNC_BATCH_SPAN_MS } from "../utils/resyncBatch";
import { recordedPassiveRank } from "../utils/talentOwnership";
import { getPlayerTalentRanks, hasValidTalentPurchases, talentsOf } from "../utils/talents";

export const core = ["119611", "124682", "388513", "451452", "116849"];

// A self Cocoon can apply Renewing Mist, Enveloping Mist, Overflowing
// Mists, Mantra of Purity and Cocoon itself before SUCCESS. One more
// fresh buff trips the generic six-row resync veto. Accept only the
// ordered, paid self delivery in an already complete batch.
export function cocoonBatchRefs(unit: ICombatUnit, press: ISpellEvent) {
  const at = press.timestamp;
  const talents = talentsOf(unit);
  const spec = Number(unit.spec);
  const cost = press.powerCosts;
  if (
    unit.class !== CombatUnitClass.Monk || unit.spec !== CombatUnitSpec.Monk_Mistweaver ||
    !talents || !hasValidTalentPurchases(spec, talents) ||
    !recordedPassiveRank(unit, "202424") || !recordedPassiveRank(unit, "450508") ||
    getPlayerTalentRanks(spec, talents)?.has("443028") ||
    press.destUnitId !== unit.id || press.logLine.timestamp !== at ||
    cost?.length !== 1 || cost[0]?.type !== CombatUnitPowerType.Mana ||
    !Number.isFinite(cost[0].cost) || !(cost[0].cost > 0) || hasLiveRelist(unit, at)
  ) return;
  const near = (r: { logLine: { timestamp: number } }) =>
    Math.abs(r.logLine.timestamp - at) <= RESYNC_BATCH_SPAN_MS;
  const casts = unit.spellCastEvents.filter(e =>
    e.srcUnitId === unit.id && e.spellId === press.spellId &&
    e.logLine.event === LogEvent.SPELL_CAST_SUCCESS && near(e));
  if (casts.length !== 1 || casts[0] !== press) return;
  const batch = unit.auraEvents.filter(e => e.destUnitId === unit.id && near(e));
  const buffs = batch.filter(e => e.logLine.event === LogEvent.SPELL_AURA_APPLIED);
  if (buffs.length !== 6 || buffs.some(e =>
    e.srcUnitId !== unit.id || e.auraType !== "BUFF" || e.timestamp !== e.logLine.timestamp
  )) return;
  const first = buffs[0]!.spellId === "414143" ? 1 : 0;
  if (!first && buffs[5]!.spellId !== "451514" && buffs[5]!.spellId !== "115867") return;
  if (core.some((id, i) => buffs[first + i]!.spellId !== id) ||
      batch.some(e => core.includes(e.spellId) && e.logLine.event !== LogEvent.SPELL_AURA_APPLIED))
    return;
  const ordered = [...buffs.slice(0, first + 5), press, ...buffs.slice(first + 5)];
  let line = 0, time = -Infinity;
  for (const e of ordered) {
    const n = e.logLine.lineIndex;
    if (!Number.isSafeInteger(n) || n! <= line || e.timestamp < time) return;
    line = n!;
    time = e.timestamp;
  }
  return buffs.map(e => "L" + e.logLine.lineIndex);
}
