import {
  CombatUnitSpec,
  type IAuraEvent,
  type ICombatUnit,
  LogEvent,
  REVERSION_AURA_IDS,
} from "@gladlog/parser-compat";

import { AURA_BEFORE_CAST_ROW_MAX_MS } from "./castRowLag";
import { STASIS_REPLAY_UPGRADED_FROM } from "./combatStates";
import { isResyncBatchAt } from "./resyncBatch";

// 12.1.7 Reversion's tooltip: +2 s per periodic critical heal of this
// application, up to +12 s. The two aura IDs have independent budgets.
const REVERSION_CRIT_EXTENSION_MS = 2000;
const REVERSION_MAX_EXTENSION_MS = 12000;

export function reversionCritTail(
  holder: ICombatUnit,
  auraEvents: ICombatUnit["auraEvents"],
  caster: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> | undefined,
  gain: IAuraEvent,
  capMs: number,
  readEndMs: number,
): { endMs: number; seenMs: number } | undefined {
  const { spellId, srcUnitId, logLine } = gain;
  const startMs = logLine.timestamp;
  const startLine = logLine.lineIndex;
  if (
    caster?.spec !== CombatUnitSpec.Evoker_Preservation ||
    !srcUnitId || !REVERSION_AURA_IDS.has(spellId) ||
    gain.auraType !== "BUFF" || gain.destUnitId !== holder.id ||
    gain.timestamp !== startMs || startLine === undefined ||
    !Number.isSafeInteger(startLine) || startLine < 0 ||
    capMs >= readEndMs ||
    (caster.info?.teamId && holder.info?.teamId &&
      caster.info.teamId !== holder.info.teamId) ||
    isResyncBatchAt({ id: holder.id, auraEvents }, startMs)
  ) return;

  // A re-list/refresh may inherit time we cannot price. Theft can keep the
  // original caster GUID even when the thief's APPLIED is logged later.
  const beforeCut = (ms: number) => ms < readEndMs;
  const atOrAfterStart = (ms: number) => ms >= startMs && beforeCut(ms);
  if (
    !auraEvents.includes(gain) ||
    auraEvents.some((row) => row !== gain && row.spellId === spellId &&
      row.srcUnitId === srcUnitId && row.destUnitId === holder.id &&
      atOrAfterStart(row.logLine.timestamp) &&
      (row.logLine.timestamp > startMs || (row.logLine.lineIndex ?? startLine) >= startLine)) ||
    holder.actionOut?.some((row) => row.logLine.event === LogEvent.SPELL_STOLEN &&
      row.srcUnitId === holder.id && row.extraSpellId === spellId &&
      beforeCut(row.logLine.timestamp)) ||
    holder.actionIn?.some((row) => (row.logLine.event === LogEvent.SPELL_STOLEN ||
      row.logLine.event === LogEvent.SPELL_DISPEL) && row.destUnitId === holder.id &&
      row.extraSpellId === spellId && atOrAfterStart(row.logLine.timestamp)) ||
    caster.spellCastEvents?.some((row) => row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      row.destUnitId === holder.id && row.srcUnitId === srcUnitId &&
      (REVERSION_AURA_IDS.has(row.spellId) ||
        REVERSION_AURA_IDS.has(STASIS_REPLAY_UPGRADED_FROM.get(row.spellId) ?? "")) &&
      row.logLine.timestamp > startMs + AURA_BEFORE_CAST_ROW_MAX_MS &&
      beforeCut(row.logLine.timestamp))
  ) return;

  const ticks = (holder.healIn ?? []).filter((row) => {
    const { timestamp, lineIndex } = row.logLine;
    return row.logLine.event === LogEvent.SPELL_PERIODIC_HEAL &&
      row.spellId === spellId && row.srcUnitId === srcUnitId &&
      row.destUnitId === holder.id && row.timestamp === timestamp &&
      atOrAfterStart(timestamp) && lineIndex !== undefined &&
      Number.isSafeInteger(lineIndex) && lineIndex >= 0 &&
      (timestamp > startMs || lineIndex > startLine);
  }).sort((a, b) =>
    a.logLine.timestamp - b.logLine.timestamp ||
    a.logLine.lineIndex! - b.logLine.lineIndex!,
  );
  let nominalMs = capMs;
  let seenMs = startMs;
  let lastCritMs = -Infinity;
  for (const tick of ticks) {
    const ms = tick.logLine.timestamp;
    // A later periodic heal can be evidence of uptime, but it cannot restart
    // a deadline this walk could not reach with the earlier critical heals.
    if (ms >= nominalMs) break;
    seenMs = ms;
    if (tick.reversionHealCrit === true && ms !== lastCritMs) {
      nominalMs = Math.min(nominalMs + REVERSION_CRIT_EXTENSION_MS, capMs + REVERSION_MAX_EXTENSION_MS);
      lastCritMs = ms;
    }
  }
  return nominalMs > capMs ? { endMs: Math.min(readEndMs, nominalMs), seenMs } : undefined;
}
