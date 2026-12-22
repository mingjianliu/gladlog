import type { IMajorCooldownInfo } from "@gladlog/analysis/src/utils/cooldowns";
import { resyncBatchWitnessAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { recordedPassiveRank } from "./actionRecordedRank";

// Charge category 1576 (15 s). Renewing Surge 470562, effects 1185972
// and 1297336: 15–30%. Model the maximum as an immediate credit on EACH
// press, even if another charge was already recharging. For N spends
// from full stock, the next press needs N - (capacity - 1) refills. A single
// reduced interval for the first refill contradicts real presses.
export function swiftmendWait(
  actor: ICombatUnit, entry: IMajorCooldownInfo, start: number, ms: number,
  remaining: number, allowance: number,
) {
  const capacity = entry.charges ?? 1;
  if (actor.spec !== CombatUnitSpec.Druid_Restoration ||
      entry.spellId !== "18562" || (capacity !== 1 && capacity !== 2) ||
      entry.cooldownSeconds !== 12.75 || entry.rateWindows?.length ||
      entry.chargeEffects || !Number.isFinite(remaining) ||
      !(allowance >= 0.2 && allowance < 1) || !Number.isFinite(start) ||
      !Number.isFinite(ms) || ms <= start ||
      !recordedPassiveRank(actor, "470562") ||
      (capacity === 2 ? !recordedPassiveRank(actor, "200383") :
        talentOwnershipFromTables(actor, "200383") !== "no") ||
      talentOwnershipFromTables(actor, "428937") !== "no" ||
      talentOwnershipFromTables(actor, "1264614") !== "no" ||
      talentOwnershipFromTables(actor, "1264899") !== "no" ||
      actor.actionOut.some((a) => a.srcUnitId === actor.id &&
        a.logLine.event === LogEvent.SPELL_SUMMON &&
        (a.spellId === "1264618" || a.spellId === "1264911") &&
        a.logLine.timestamp >= start && a.logLine.timestamp <= ms) ||
      actor.auraEvents.some((a) => a.destUnitId === actor.id &&
        (a.spellId === "1264618" || a.spellId === "1264911") &&
        a.timestamp >= start && a.timestamp <= ms)) return;
  const margin = 15000 * allowance;
  if (remaining * 1000 <= margin) return;
  const casts = actor.spellCastEvents.filter((r) => r.srcUnitId === actor.id &&
    r.spellId === "18562" && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    r.timestamp >= start && r.timestamp < ms);
  if (casts.length < capacity || casts.length !== entry.casts.length) return;
  // Greatest outstanding debt over all suffixes. Start a new suffix at
  // each press or carry the previous debt after elapsed time and credit.
  const fullStockDebt = -(capacity - 1) * 15000;
  let debt = fullStockDebt;
  let previous = start;
  let first = 0;
  for (const [i, r] of casts.entries()) {
    const c = entry.casts[i]!;
    if (r.logLine.lineIndex == null || r.timestamp !== r.logLine.timestamp ||
        r.timestamp <= previous || start + Math.round(c.timeSeconds * 1000) !== r.timestamp ||
        (resyncBatchWitnessAt(actor, r.timestamp) ?? Infinity) < ms ||
        c.unreleased || c.timedAtLatest || c.freeRecast || c.bonusChargeHeld ||
        c.bonusChargeSpent || c.freeRecastUntil !== undefined || c.reductions?.length ||
        c.cooldownSecondsOverride !== undefined || c.idleCreditSeconds) return;
    const outstanding = debt - (r.timestamp - previous);
    // A successful press inside the predicted wait invalidates this prefix.
    // Even an early press inside the allowance would otherwise carry
    // a contradicted wait into all later estimates.
    if (outstanding > 0) return;
    if (outstanding <= fullStockDebt) first = i;
    debt = Math.max(fullStockDebt, outstanding) + 10500;
    previous = r.timestamp;
  }
  const wait = debt - (ms - previous);
  if (wait <= margin) return;
  return {
    state: "restricted" as const, code: "swiftmend-prefix-estimate",
    reason: `The prefix ledger and the ${capacity === 2 ? "two" : "single"}-charge estimate with maximum Renewing Surge credit per press both exceed the allowance. Unmodeled refunds can invalidate this estimate`,
    refs: ["loadout:" + actor.id, ...(capacity === 2 ? ["talent:200383"] : ["absent-talent:200383", "capacity:1"]), "talent:470562",
      "absent-talent:428937", "absent-talent:1264614", "absent-talent:1264899", "DB2:SpellCategory/1576",
      "DB2:SpellEffect/1297336", "credit-ms:4500", "allowance-ms:" + margin,
      "estimated-wait-ms:" + wait, "modeledRemaining:" + remaining + "s",
      ...casts.slice(first).map((r) => "L" + r.logLine.lineIndex)],
  };
}
