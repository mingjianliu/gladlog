import { EVENT_COOLDOWN_REDUCTIONS } from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import type { IMajorCooldownInfo } from "@gladlog/analysis/src/utils/cooldowns";
import { SUMMON_BORNE_AURA_IDS } from "@gladlog/analysis/src/utils/hiddenPress";
import { RESYNC_BATCH_SPAN_MS, resyncBatchWitnessAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import { getSpecTalentTreeSpellInfo } from "@gladlog/analysis/src/utils/talents";
import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { recordedPassiveRank } from "./actionRecordedRank";

type Aura = ICombatUnit["auraEvents"][number];
type OrderedRow = { timestamp: number; logLine: { timestamp: number; lineIndex?: number } };

const ARMAMENT_BATCH_CAST = "216331";

function validRow(row: OrderedRow) {
  return row.timestamp === row.logLine.timestamp && Number.isSafeInteger(row.logLine.lineIndex);
}

// A proven press can share a batch with a replay of old auras. Preserve
// the veto if an application re-lists an observed live copy of any aura.
function hasLiveRelist(actor: ICombatUnit, at: number) {
  const from = at - RESYNC_BATCH_SPAN_MS;
  const to = at + RESYNC_BATCH_SPAN_MS;
  const key = (row: Aura) => row.srcUnitId + "/" + row.spellId;
  const active = new Set<string>();
  for (const row of actor.auraEvents) {
    if (row.destUnitId !== actor.id || row.logLine.timestamp >= from) continue;
    const event = row.logLine.event;
    if (event === LogEvent.SPELL_AURA_APPLIED || event === LogEvent.SPELL_AURA_REFRESH)
      active.add(key(row));
    else if (event === LogEvent.SPELL_AURA_REMOVED) active.delete(key(row));
  }
  return actor.auraEvents.some(row =>
    row.destUnitId === actor.id && row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
    row.logLine.timestamp >= from && row.logLine.timestamp <= to && active.has(key(row)));
}

// Reuse the ledger's per-aura self energize mapping. In a re-stating
// batch require the corresponding activation and actual cast as well.
function armamentBatchRefs(
  actor: ICombatUnit, aura: Aura, start: number, spendAt: number,
  energizeByAura: Readonly<Record<string, string>>,
) {
  const at = aura.timestamp;
  const event = aura.logLine.event;
  if (aura.spellId !== "432502" || aura.auraType !== "BUFF" || !validRow(aura) ||
      (event !== LogEvent.SPELL_AURA_APPLIED && event !== LogEvent.SPELL_AURA_REFRESH) ||
      hasLiveRelist(actor, at)) return;
  const near = (row: OrderedRow) =>
    Math.abs(row.logLine.timestamp - at) <= RESYNC_BATCH_SPAN_MS;
  const self = (row: { srcUnitId: string; destUnitId: string }) =>
    row.srcUnitId === actor.id && row.destUnitId === actor.id;
  const ownArmaments = actor.auraEvents.filter(row => self(row) && energizeByAura[row.spellId]);
  if (ownArmaments.filter(near).length !== 1) return;
  const previous = ownArmaments.filter(row =>
    row.spellId === aura.spellId && row.logLine.timestamp >= start && row.logLine.timestamp < at).at(-1);
  const open = previous?.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
    previous?.logLine.event === LogEvent.SPELL_AURA_REFRESH;
  if ((event === LogEvent.SPELL_AURA_REFRESH) !== open) return;
  if (previous && (
    !validRow(previous) ||
    previous.logLine.lineIndex! >= aura.logLine.lineIndex! ||
    (!open && previous.logLine.event !== LogEvent.SPELL_AURA_REMOVED) ||
    (previous.timestamp < spendAt && resyncBatchWitnessAt(actor, previous.timestamp) !== null)
  )) return;

  const spells = new Set(Object.values(energizeByAura));
  const receipts = actor.actionOut.filter(row =>
    row.logLine.event === LogEvent.SPELL_ENERGIZE && self(row) && spells.has(row.spellId) && near(row));
  const summons = actor.actionOut.filter(row =>
    row.logLine.event === LogEvent.SPELL_SUMMON && row.srcUnitId === actor.id &&
    row.spellId === "434132" && SUMMON_BORNE_AURA_IDS.get(row.spellId)?.includes(aura.spellId) && near(row));
  const activation = actor.auraEvents.filter(row =>
    row.spellId === ARMAMENT_BATCH_CAST && self(row) && near(row));
  const casts = actor.spellCastEvents.filter(row =>
    row.spellId === ARMAMENT_BATCH_CAST && row.srcUnitId === actor.id &&
    row.logLine.event === LogEvent.SPELL_CAST_SUCCESS && near(row));
  if (receipts.length !== 1 || summons.length !== 1 || activation.length !== 1 || casts.length !== 1) return;
  const receipt = receipts[0]!;
  const summon = summons[0]!;
  const active = activation[0]!;
  const cast = casts[0]!;
  if (receipt.spellId !== energizeByAura[aura.spellId] || receipt.timestamp !== at ||
      active.auraType !== "BUFF" || active.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      !validRow(receipt) || !validRow(summon) || !validRow(active) || !validRow(cast) ||
      summon.timestamp < at || active.timestamp < summon.timestamp || cast.timestamp < active.timestamp ||
      receipt.logLine.lineIndex! <= aura.logLine.lineIndex! ||
      summon.logLine.lineIndex! <= receipt.logLine.lineIndex! ||
      active.logLine.lineIndex! <= summon.logLine.lineIndex! ||
      cast.logLine.lineIndex! <= active.logLine.lineIndex!) return;
  return [...(previous ? [previous] : []), aura, receipt, summon, active, cast]
    .map(row => "L" + row.logLine.lineIndex);
}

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
      !rule.triggerOwnAuraEndIds?.length || !rule.ownAuraEndObservedSelf) return;
  const from = start + Math.round(spend.timeSeconds * 1000);
  const refs = new Set(["talent:114154", "talent:432866", shorter ? "talent:414720" : "absent-talent:414720",
    "DB2:SpellEffect/1121857"]);
  let count = 0;
  for (const row of actor.auraEvents) {
    if (row.destUnitId !== actor.id || row.timestamp < from || row.timestamp >= ms ||
        !rule.triggerOwnAuraEndIds.includes(row.spellId)) continue;
    if (row.srcUnitId !== actor.id || row.logLine.lineIndex == null ||
        row.timestamp !== row.logLine.timestamp) return;
    if ((resyncBatchWitnessAt(actor, row.timestamp) ?? Infinity) < ms) {
      // A timestamp prefix excludes the query millisecond. Keep the veto
      // until an already identified batch's entire window is visible.
      if (row.timestamp + RESYNC_BATCH_SPAN_MS >= ms) return;
      const chain = armamentBatchRefs(actor, row, start, from, rule.ownAuraEndObservedSelf);
      if (!chain) return;
      for (const ref of chain) refs.add(ref);
    }
    if (row.logLine.event === LogEvent.SPELL_AURA_APPLIED) continue;
    if (row.logLine.event !== LogEvent.SPELL_AURA_REMOVED &&
        row.logLine.event !== LogEvent.SPELL_AURA_REFRESH) return;
    const credit = credits[count++];
    if (!credit || credit.seconds !== rule.seconds ||
        start + Math.round(credit.atSeconds * 1000) !== row.timestamp) return;
    refs.add("L" + row.logLine.lineIndex);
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
