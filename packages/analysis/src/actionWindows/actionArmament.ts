import { type AtomicArenaCombat, CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { EVENT_COOLDOWN_REDUCTIONS } from "../data/talentScriptedCooldowns";
import { nodeMaps } from "../data/talentStrings";
import { conditionalCooldownsOf, type IMajorCooldownInfo } from "../utils/cooldowns";
import { SUMMON_BORNE_AURA_IDS } from "../utils/hiddenPress";
import { hasLiveRelist, RESYNC_BATCH_SPAN_MS, resyncBatchWitnessAt } from "../utils/resyncBatch";
import { recordedPassiveRank, talentOwnershipFromTables } from "../utils/talentOwnership";
import { findHeroTalent, getSpecTalentTreeSpellInfo } from "../utils/talents";
import { verifiedOpeningTalents } from "./actionOpening";


type Aura = ICombatUnit["auraEvents"][number];
type OrderedRow = { timestamp: number; logLine: { timestamp: number; lineIndex?: number } };

const ARMAMENT_BATCH_CAST = "216331";

function validRow(row: OrderedRow) {
  return row.timestamp === row.logLine.timestamp && Number.isSafeInteger(row.logLine.lineIndex);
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

type ArmamentContext = {
  combat: AtomicArenaCombat;
  compressedAt?: (spendMs: number, atMs: number) => unknown;
};

// The spec-wide recast floor includes Lightsmith's Armament refunds.
// For a verified Herald, Holy's Tirion's Devotion (414720) is a static
// reduction, not Protection's Holy Power spender (392928). Still shorten
// the resulting DB2 clock by the full model allowance.
function heraldWait(
  actor: ICombatUnit, entry: IMajorCooldownInfo, start: number, ms: number,
  remaining: number, allowance: number, { combat, compressedAt }: ArmamentContext,
) {
  const spend = entry.casts[0]!;
  const from = start + Math.round(spend.timeSeconds * 1000);
  const elapsed = (ms - from) / 1000;
  const base = entry.cooldownSeconds;
  if (!compressedAt || start !== combat.startTime || !Number.isFinite(ms) || from <= start ||
      base !== 252 || spend.cooldownSecondsOverride != null || entry.maxChargesDetected !== 1 ||
      entry.sharedCasts?.length || conditionalCooldownsOf(entry.spellId).length ||
      elapsed <= 0 || ms - from >= Math.floor(base * 1000 * (1 - allowance)) ||
      Math.abs(remaining - (base - elapsed)) > 0.001 || compressedAt(from, ms)) return;

  const spec = Number(actor.spec);
  const roster = verifiedOpeningTalents(combat, actor, ms);
  const nodes = nodeMaps[spec];
  if (!roster || !nodes) return;
  const { talents } = roster;
  const hero = findHeroTalent(talents);
  const dawn = recordedPassiveRank(actor, "431377");
  const tree = getSpecTalentTreeSpellInfo(spec);
  if (!hero || !dawn || !hero.nodes.includes(dawn.id1) ||
      talents.some(t => t && nodes.heroNodeMap[t.id1] && !hero.nodes.includes(t.id1)) ||
      !tree.size || tree.has("392928") || tree.has("326734") || tree.has("378425") ||
      !recordedPassiveRank(actor, "114154") || !recordedPassiveRank(actor, "414720") ||
      !recordedPassiveRank(actor, "387791") || talentOwnershipFromTables(actor, "432866") !== "no") return;

  const unit = combat.units[actor.id];
  const arms = EVENT_COOLDOWN_REDUCTIONS["432866"]?.triggerOwnAuraEndIds;
  const conflict = (id: string) => id === "328622" || !!arms?.includes(id);
  if (!unit || !arms?.length || roster.info.interestingAuras.some(a => conflict(String(a.spellId))) ||
      unit.auraEvents.some(a => a.destUnitId === actor.id && a.timestamp <= ms && conflict(a.spellId))) return;
  const isButton = (id: string) => id === entry.spellId || id === "633";
  const presses = unit.spellCastEvents.filter(c => c.srcUnitId === actor.id && c.timestamp <= ms &&
    isButton(c.spellId) && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  const heals = actor.healOut.filter(h => h.srcUnitId === actor.id && isButton(h.spellId) &&
    h.logLine.event === LogEvent.SPELL_HEAL && h.timestamp < ms);
  const [press] = presses, [heal] = heals;
  if (presses.length !== 1 || !press || press.spellId !== entry.spellId || press.timestamp !== from ||
      heals.length !== 1 || !heal || heal.spellId !== entry.spellId || !(heal.amount > 0) ||
      !press.destUnitId || heal.destUnitId !== press.destUnitId || !validRow(press) || !validRow(heal) ||
      heal.logLine.lineIndex === press.logLine.lineIndex || heal.timestamp < from ||
      heal.timestamp - from > RESYNC_BATCH_SPAN_MS || ms <= heal.timestamp + RESYNC_BATCH_SPAN_MS ||
      (heal.timestamp > from && heal.logLine.lineIndex! < press.logLine.lineIndex!) ||
      resyncBatchWitnessAt(actor, from) !== null || resyncBatchWitnessAt(actor, heal.timestamp) !== null ||
      hasLiveRelist(actor, from)) return;
  return {
    state: "restricted" as const, code: "herald-prefix-estimate",
    reason: "A matched Lay on Hands with the Herald loadout is still recovering under the shortened static timer",
    refs: ["roster-relative-line:" + roster.row, "L" + press.logLine.lineIndex, "L" + heal.logLine.lineIndex,
      "talent:431377", "talent:387791", "talent:114154", "talent:414720", "absent-talent:432866",
      "DB2:SpellEffect/127297", "DB2:SpellEffect/1084066", "base:" + base,
      "allowanceFraction:" + allowance, "elapsed:" + elapsed],
  };
}

// Laying Down Arms (SpellEffect 1121857) credits the same Armament
// expirations that can shorten observed recast intervals. Compare two
// independent optimistic clocks and require both still to be running.
// This is a model estimate, never a live refusal or a known return time.
export function armamentWait(
  actor: ICombatUnit, entry: IMajorCooldownInfo, start: number, ms: number,
  remaining: number, floor: number, allowance: number, context?: ArmamentContext,
) {
  if (!(allowance > 0 && allowance < 1) || actor.spec !== CombatUnitSpec.Paladin_Holy || entry.spellId !== "471195" ||
      entry.charges !== 1 || entry.casts.length !== 1 || entry.rateWindows?.length ||
      entry.chargeEffects || !Number.isFinite(remaining) || remaining <= 0 ||
      !Number.isFinite(floor) || floor <= 0 || floor !== entry.earliestCooldownSeconds) return;
  const spend = entry.casts[0]!;
  const credits = spend.reductions;
  if (spend.timedAtLatest || spend.unreleased || spend.freeRecast ||
      spend.freeRecastUntil !== undefined || spend.bonusChargeHeld || spend.bonusChargeSpent ||
      spend.idleCreditSeconds || !Number.isFinite(spend.timeSeconds)) return;
  if (!credits?.length) return context && heraldWait(actor, entry, start, ms, remaining, allowance, context);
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
