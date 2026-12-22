// Offline history of direct same-button successes. The server's payment and
// the state of a charge at the refusal are independent of this observation.
import {
  KEY_REPEAT_AFTER_SUCCESS_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { CONDITIONAL_POOL_AMBIGUITIES } from "@gladlog/analysis/src/data/conditionalPoolAmbiguities";
import {
  conditionalChargeCategoryOf,
  shortSpellRecoveryMs,
} from "@gladlog/analysis/src/data/spellEffectData";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import { filterRealPresses } from "@gladlog/analysis/src/utils/castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import {
  CD_INSTANT_SLACK_S,
  cooldownMayReturnEarlyFor,
  playerTalentIdSets,
  talentReplacementsOf,
  unitStaticConditionalRechargeOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import { LOCK_LATE_OVERRIDE_BUFFS } from "@gladlog/analysis/src/utils/lockLateOverride";
import {
  continuousOpening,
  historyClock,
  openingHistory,
  uniqueOpeningRoster,
} from "@gladlog/analysis/src/utils/openingHistory";
import { isAutomaticCastRow } from "@gladlog/analysis/src/utils/pressRow";
import { stasisCastKind } from "@gladlog/analysis/src/utils/rescueState";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { CD_TALENT_MODIFIERS } from "@gladlog/analysis/src/utils/talentModifiers";
import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, CombatUnitType, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { compressedSpendEvidence } from "./actionGcd";

export function refusalPoolHistory(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  spell: string,
  ms: number,
  index: number | undefined,
) {
  const category = conditionalChargeCategoryOf(spell);
  if (
    !category?.grantSourceRowIds.length ||
    !isButtonPress(spell) ||
    LOCK_LATE_OVERRIDE_BUFFS[spell] ||
    !unit.id.startsWith("Player-") ||
    unit.type !== CombatUnitType.Player ||
    !unit.info?.equipment ||
    index == null ||
    !combat.rawLines?.[index] ||
    !(combat.startTime < ms && ms <= combat.endTime)
  )
    return;
  const refused = parseLine(combat.rawLines[index]);
  if (
    !refused ||
    refused.eventName !== "SPELL_CAST_FAILED" ||
    refused.timestamp !== ms ||
    refused.params[0] !== unit.id ||
    refused.params[8] !== spell ||
    !NOT_READY_REASONS.has(refused.params.at(-1)!)
  )
    return;

  const rawLines = combat.rawLines.slice(0, index);
  const prefix = { ...combat, rawLines };
  const history = openingHistory(prefix);
  const gate = history.roster.get(unit.id);
  const roster = uniqueOpeningRoster(prefix, unit, ms);
  if (
    !roster ||
    !gate ||
    history.invalidAt !== undefined ||
    history.stamps.at(-1)! > ms ||
    !continuousOpening(prefix, ms) ||
    roster.info.specId !== Number(unit.spec) ||
    unit.info.specId !== unit.spec ||
    roster.info.equipment.length !== unit.info.equipment.length ||
    roster.info.equipment.some((item, i) =>
      !Array.isArray(item) || String(item[0]) !== unit.info!.equipment[i]?.id,
    ) ||
    roster.info.talents.length !== unit.info.talents?.length ||
    roster.info.talents.some(([node, entry, rank], i) => {
      const talent = unit.info!.talents[i];
      return !talent || talent.id1 !== node || talent.id2 !== entry || talent.count !== rank;
    }) ||
    unit.deathRecords.some((d) =>
      (d.lineIndex == null || d.lineIndex < index) && d.timestamp <= ms)
  )
    return;

  const visible = (e: { logLine: { lineIndex?: number; timestamp: number } }) =>
    e.logLine.lineIndex != null &&
    e.logLine.lineIndex >= roster.row &&
    e.logLine.lineIndex < index &&
    e.logLine.timestamp < ms;
  const scoped = {
    ...unit,
    info: { ...unit.info, pvpTalents: roster.info.pvpTalents.map(String) },
    spellCastEvents: unit.spellCastEvents.filter(visible),
    auraEvents: unit.auraEvents.filter(visible),
  };
  const staticPool = unitStaticConditionalRechargeOf(scoped, spell);
  if (!staticPool || cooldownMayReturnEarlyFor(scoped, spell)) return;
  const { talentedSpellIds, pvpTalentIds } = playerTalentIdSets(scoped);
  const ambiguities = CONDITIONAL_POOL_AMBIGUITIES[staticPool.categoryId];
  if (
    ambiguities?.selectedTalents?.some(
      (id) => talentedSpellIds?.has(id) || pvpTalentIds.has(id),
    )
  )
    return;

  const replacements = talentReplacementsOf(scoped);
  if (replacements.procOnly.has(spell)) return;
  const poolIds = new Set([
    ...category.memberSpellIds,
    ...(replacements.pressedAs.get(spell) ?? []),
  ]);
  const dynamicGrants = category.grantSpellIds.filter((id) =>
    !CD_TALENT_MODIFIERS[spell]?.some((mod) =>
      mod.effect === "extra_charge" &&
      mod.talentSpellId === id &&
      mod.sourceRowId !== undefined &&
      category.grantSourceRowIds.includes(mod.sourceRowId)),
  );
  const rechargeMs = Math.round(staticPool.rechargeSeconds * 1000);
  const spanStart = ms + CD_INSTANT_SLACK_S * 1000 - rechargeMs;
  const successes = scoped.spellCastEvents.filter((e) =>
    e.srcUnitId === unit.id && e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  const proof = successes.filter((e) => e.spellId === spell && e.timestamp > spanStart);
  if (proof.length !== staticPool.maxCharges) return;
  const first = proof[0]!;
  const last = proof.at(-1)!;
  // The raw prefix already ends before the refusal line. Inspect its clock
  // through the refusal's timestamp so a tied preceding row can reveal a rollback.
  const cleanSince = historyClock(combat.startTime, rawLines)(ms);
  if (
    cleanSince !== combat.startTime ||
    first.timestamp <= gate.atMs ||
    ms - last.timestamp <= KEY_REPEAT_AFTER_SUCCESS_S * 1000 ||
    ms - last.timestamp <= RESYNC_BATCH_SPAN_MS
  )
    return;

  const manual = new Set(filterRealPresses(successes.filter((e) => !isAutomaticCastRow(e))));
  const compressed = compressedSpendEvidence(scoped, combat.startTime);
  const shortMs = shortSpellRecoveryMs(spell) ?? 0;
  for (const [i, e] of proof.entries()) {
    const prior = proof[i - 1];
    if (
      e.timestamp !== e.logLine.timestamp ||
      !manual.has(e) ||
      stasisCastKind(scoped, e, "live") !== "cast" ||
      isResyncBatchAt(scoped, e.timestamp) ||
      compressed(e.timestamp, ms) ||
      (prior && (e.timestamp - prior.timestamp < Math.max(shortMs, RESYNC_BATCH_SPAN_MS + 1) ||
        prior.logLine.lineIndex! >= e.logLine.lineIndex!))
    )
      return;
  }

  // Reconcile the exact success rows and every competing member of this
  // category against raw evidence. An observed use of a different member
  // cannot stand in for one of these button presses.
  const byLine = new Map(proof.map((e) => [e.logLine.lineIndex!, e]));
  const grantRows = new Map<string, { applied: boolean; ms: number }>(
    roster.info.interestingAuras
      .filter((aura) => dynamicGrants.includes(String(aura.spellId)))
      .map((aura) => [String(aura.spellId), { applied: true, ms: gate.atMs }]),
  );
  for (let i = roster.row; i < index; i++) {
    const text = rawLines[i];
    if (!text?.includes(unit.id)) continue;
    const row = parseLine(text);
    if (!row || row.timestamp > ms) continue;
    const id = row.params[8];
    if (
      row.params[4] === unit.id &&
      dynamicGrants.includes(id) &&
      (/^SPELL_AURA_(?:APPLIED|REFRESH|APPLIED_DOSE|REMOVED|REMOVED_DOSE)$/.test(row.eventName))
    ) {
      grantRows.set(id, {
        applied: row.eventName !== "SPELL_AURA_REMOVED",
        ms: row.timestamp,
      });
    }
    if (
      row.timestamp <= spanStart ||
      row.eventName !== "SPELL_CAST_SUCCESS" ||
      row.params[0] !== unit.id
    )
      continue;
    if (ambiguities?.seenCasts?.includes(id)) return;
    if (!poolIds.has(id)) continue;
    const e = byLine.get(i);
    if (id !== spell || !e || row.timestamp !== e.timestamp || row.params[4] !== e.destUnitId)
      return;
    byLine.delete(i);
  }
  if (
    byLine.size ||
    [...grantRows.values()].some(
      (row) => row.applied || row.ms >= spanStart - AURA_BEFORE_CAST_ROW_MAX_MS,
    )
  )
    return;

  return {
    actor: unit.id,
    spell,
    categoryId: staticPool.categoryId,
    capacity: staticPool.maxCharges,
    rechargeMs,
    rosterLineIndex: roster.row - 1,
    presses: proof.map((e) => ({
      lineIndex: e.logLine.lineIndex!,
      ms: e.timestamp,
    })),
  };
}
