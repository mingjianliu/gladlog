import { EVENT_COOLDOWN_REDUCTIONS } from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import type { IMajorCooldownInfo } from "@gladlog/analysis/src/utils/cooldowns";
import { resyncBatchWitnessAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import { getSpecTalentTreeSpellInfo } from "@gladlog/analysis/src/utils/talents";
import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { recordedPassiveRank } from "./actionRecordedRank";

// Laying Down Arms (SpellEffect 1121857) credits the same Armament
// expirations that can shorten observed recast intervals. Compare two
// independent optimistic clocks and require both still to be running.
// This is a model estimate, never a live refusal or a known return time.
export function armamentWait(
  actor: ICombatUnit, entry: IMajorCooldownInfo, start: number, ms: number,
  remaining: number, floor: number, allowance: number,
) {
  if (!(allowance > 0 && allowance < 1) || actor.spec !== CombatUnitSpec.Paladin_Holy || entry.spellId !== "471195" ||
      entry.charges !== 1 || entry.casts.length !== 1 || entry.rateWindows?.length ||
      entry.chargeEffects || !Number.isFinite(remaining) || remaining <= 0 ||
      !Number.isFinite(floor) || floor <= 0 || floor !== entry.earliestCooldownSeconds) return;
  const spend = entry.casts[0]!;
  const credits = spend.reductions;
  if (!credits?.length || spend.timedAtLatest || spend.unreleased || spend.freeRecast ||
      spend.freeRecastUntil !== undefined || spend.bonusChargeHeld || spend.bonusChargeSpent ||
      spend.idleCreditSeconds || !Number.isFinite(spend.timeSeconds)) return;
  // Healing Hands is Retribution-only, Uther's Counsel Protection-only.
  const tree = getSpecTalentTreeSpellInfo(Number(actor.spec));
  if (!tree.size || tree.has("326734") || tree.has("378425") ||
      !recordedPassiveRank(actor, "114154") || !recordedPassiveRank(actor, "432866")) return;
  const shorter = recordedPassiveRank(actor, "414720");
  if (!shorter && talentOwnershipFromTables(actor, "414720") !== "no") return;
  const base = shorter ? 252 : 420;
  if (entry.cooldownSeconds !== base) return;
  const rule = EVENT_COOLDOWN_REDUCTIONS["432866"];
  if (!rule?.targets.includes(entry.spellId) || rule.seconds !== 15 ||
      !rule.triggerOwnAuraEndIds?.length) return;
  const from = start + Math.round(spend.timeSeconds * 1000);
  const refs = ["talent:114154", "talent:432866", shorter ? "talent:414720" : "absent-talent:414720",
    "DB2:SpellEffect/1121857"];
  let count = 0;
  for (const row of actor.auraEvents) {
    if (row.destUnitId !== actor.id || row.timestamp < from || row.timestamp >= ms ||
        !rule.triggerOwnAuraEndIds.includes(row.spellId)) continue;
    if (row.srcUnitId !== actor.id || row.logLine.lineIndex == null ||
        row.timestamp !== row.logLine.timestamp || (resyncBatchWitnessAt(actor, row.timestamp) ?? Infinity) < ms) return;
    if (row.logLine.event === LogEvent.SPELL_AURA_APPLIED) continue;
    if (row.logLine.event !== LogEvent.SPELL_AURA_REMOVED &&
        row.logLine.event !== LogEvent.SPELL_AURA_REFRESH) return;
    const credit = credits[count++];
    if (!credit || credit.seconds !== rule.seconds ||
        start + Math.round(credit.atSeconds * 1000) !== row.timestamp) return;
    refs.push("L" + row.logLine.lineIndex);
  }
  if (count !== credits.length) return;
  if (!Number.isFinite(ms) || !Number.isFinite(from) || from < start) return;
  const elapsed = (ms - from) / 1000;
  const discount = count * rule.seconds;
  if (spend.cooldownSecondsOverride === undefined ||
      !Number.isFinite(spend.cooldownSecondsOverride) ||
      Math.abs(spend.cooldownSecondsOverride - (base - discount)) > 0.001) return;
  if (elapsed <= 0 || Math.abs(remaining - (base - discount - elapsed)) > 0.001) return;
  const early = Math.min(floor * (1 - allowance),
    base * (1 - allowance) - discount);
  if (ms - from >= Math.floor(early * 1000)) return;
  return {
    state: "restricted" as const, code: "armament-prefix-estimate",
    reason: "Both the shortened recast estimate and the shortened base with every recorded Armament credit are still running",
    refs: [...refs, "base:" + base, "floor:" + floor, "creditSeconds:" + discount,
      "allowanceFraction:" + allowance, "elapsed:" + elapsed],
  };
}
