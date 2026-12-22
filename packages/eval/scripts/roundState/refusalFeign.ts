// Offline context only. Neither the aura nor a rejection prices the live ledger.
import { NOT_READY_REASONS } from "@gladlog/analysis/src/analysis/candidates/shared";
import {
  AURA_ACTIVATION_PROVES_BUTTON_IDS,
  AURA_ONLY_ACTIVATION_IDS,
} from "@gladlog/analysis/src/data/auraActivation";
import { FEIGN_TACTICS_PAIR_MS } from "@gladlog/analysis/src/utils/castStopEvidence";
import {
  CD_INSTANT_SLACK_S,
  cooldownMayReturnEarlyFor,
  SURVIVAL_TACTICS_TALENT_ID,
  unitCooldownOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import {
  continuousOpening,
  openingHistory,
  openingRosterInfo,
} from "@gladlog/analysis/src/utils/openingHistory";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import { isLoadoutFullyResolved, talentsOf } from "@gladlog/analysis/src/utils/talents";
import { parseLine } from "@gladlog/parser";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  CombatUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { recordedPassiveRank } from "./actionRecordedRank";

const IMPROVED_FEIGN = "1258486";
const FEIGN = "5384";
const hunters = new Set([
  CombatUnitSpec.Hunter_BeastMastery,
  CombatUnitSpec.Hunter_Marksmanship,
  CombatUnitSpec.Hunter_Survival,
]);

export function feignContext(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  spell: string,
  ms: number,
  index: number | undefined,
) {
  if (
    spell !== FEIGN ||
    !AURA_ACTIVATION_PROVES_BUTTON_IDS.has(spell) ||
    !unit.id.startsWith("Player-") ||
    unit.type !== CombatUnitType.Player ||
    unit.class !== CombatUnitClass.Hunter ||
    !hunters.has(unit.spec) ||
    !unit.info ||
    index == null ||
    !combat.rawLines?.[index] ||
    !(combat.startTime < ms && ms <= combat.endTime)
  )
    return;

  const failure = parseLine(combat.rawLines[index]);
  if (
    !failure ||
    failure.eventName !== "SPELL_CAST_FAILED" ||
    failure.timestamp !== ms ||
    failure.params[0] !== unit.id ||
    failure.params[8] !== spell ||
    !NOT_READY_REASONS.has(failure.params.at(-1)!)
  )
    return;

  // A later row with a rolled-back timestamp cannot repair the roster,
  // close a resync batch or supply a death record.
  const prefix = { ...combat, rawLines: combat.rawLines.slice(0, index) };
  const history = openingHistory(prefix);
  const gate = history.roster.get(unit.id);
  if (
    !gate ||
    gate.duplicateAt != null ||
    history.invalidAt != null ||
    history.stamps.at(-1)! > ms ||
    !continuousOpening(prefix, ms)
  )
    return;

  const auraEvents = unit.auraEvents.filter(
    (e) => e.logLine.lineIndex != null && e.logLine.lineIndex < index && e.logLine.timestamp <= ms,
  );
  const applied = auraEvents.filter(
    (e) =>
      e.destUnitId === unit.id &&
      e.srcUnitId === unit.id &&
      e.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      AURA_ONLY_ACTIVATION_IDS[spell]?.includes(e.spellId),
  );
  const aura = applied.at(-1);
  if (!aura) return;
  const verified = (e: (typeof applied)[number]) => {
    const line = e.logLine.lineIndex!;
    const raw = prefix.rawLines[line] && parseLine(prefix.rawLines[line]);
    return (
      e.auraType === "BUFF" &&
      line >= gate.row &&
      e.timestamp > gate.atMs &&
      e.timestamp === e.logLine.timestamp &&
      ms - e.timestamp > RESYNC_BATCH_SPAN_MS &&
      !isResyncBatchAt({ id: unit.id, auraEvents }, e.timestamp) &&
      !!raw &&
      raw.timestamp === e.timestamp &&
      raw.eventName === LogEvent.SPELL_AURA_APPLIED &&
      raw.params[0] === unit.id &&
      raw.params[4] === unit.id &&
      raw.params[8] === e.spellId &&
      raw.params[11] === "BUFF"
    );
  };
  if (!verified(aura)) return;
  const at = aura.timestamp,
    line = aura.logLine.lineIndex!;

  if (unit.deathRecords.some((d) => d.timestamp <= ms && (d.lineIndex == null || d.lineIndex < index)))
    return;

  const info = openingRosterInfo(prefix, unit, at);
  // The roster decoder accepts numeric prefixes. A fractional or malformed
  // rank must not silently become a different purchase via parseInt.
  const encoded = parseLine(prefix.rawLines[gate.row - 1])?.params.find((p) => p.startsWith("["));
  if (!encoded || !/^\[,?\(\d+,\d+,\d+\)(?:,\(\d+,\d+,\d+\))*,?\]$/.test(encoded)) return;
  if (
    !info ||
    info.specId !== Number(unit.spec) ||
    unit.info.specId !== unit.spec ||
    !info.pvpTalents.includes(Number(SURVIVAL_TACTICS_TALENT_ID)) ||
    !info.talents.length ||
    info.talents.length !== unit.info.talents?.length ||
    info.talents.some(([node, entry, count], i) => {
      const t = unit.info!.talents[i];
      return !t || node !== t.id1 || entry !== t.id2 || count !== t.count;
    })
  )
    return;
  const scoped = {
    ...unit,
    info: { ...unit.info, pvpTalents: info.pvpTalents.map(String) },
    auraEvents,
    spellCastEvents: unit.spellCastEvents.filter(
      (e) => e.logLine.lineIndex != null && e.logLine.lineIndex < index && e.logLine.timestamp <= ms,
    ),
  };
  const talents = talentsOf(scoped);
  if (
    !talents ||
    !talents.some((t) => t && t.count > 0) ||
    !talents.every((t) => t && Number.isInteger(t.count) && t.count >= 0) ||
    !isLoadoutFullyResolved(info.specId, talents)
  )
    return;
  // A single-entry node can resolve on node ID alone. Price its discount
  // only when the logged purchase also identifies a unique, legal rank.
  const ownership = talentOwnershipFromTables(scoped, IMPROVED_FEIGN);
  if (ownership !== "no" && !recordedPassiveRank(scoped, IMPROVED_FEIGN)) return;
  const price = unitCooldownOf(scoped, spell);
  if (
    !price?.talentsKnown ||
    price.charges !== 1 ||
    !Number.isFinite(price.cooldownSeconds) ||
    cooldownMayReturnEarlyFor(scoped, spell)
  )
    return;
  const durationMs = price.cooldownSeconds * 1000;
  // Collapse paired unconscious markers. A distinct feign inside the same
  // modeled interval makes the attribution ambiguous in either direction.
  if (
    unit.unconsciousRecords?.some(
      (d) =>
        d.timestamp <= ms &&
        (d.lineIndex == null || d.lineIndex < index) &&
        d.timestamp > at - durationMs &&
        !applied.some(
          (e) => Math.abs(d.timestamp - e.timestamp) <= FEIGN_TACTICS_PAIR_MS && verified(e),
        ),
    )
  )
    return;
  if (
    ms - at >= durationMs - CD_INSTANT_SLACK_S * 1000 ||
    applied.some((e) => e !== aura && (e.logLine.lineIndex! >= line || at - e.timestamp < durationMs))
  )
    return;
  return {
    kind: "SPELL_AURA_APPLIED",
    spell,
    auraId: aura.spellId,
    source: unit.id,
    beneficiary: unit.id,
    ms: at,
    lineIndex: line,
    rosterLineIndex: gate.row - 1,
    durationMs,
  };
}
