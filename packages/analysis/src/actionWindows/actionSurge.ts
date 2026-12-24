import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "../utils/resyncBatch";

export const SURGE_OF_LIGHT = "114255";
type Auras = ICombatUnit["auraEvents"];

// 71319: 114255 removes cast time once per use, regardless of dose count.
// A refresh following the decrement is not a new grant. The caller must
// independently prove any actual spend, duration and relevant effect.
export function surgeLayers(unit: ICombatUnit, rows: Auras, ms: number) {
  const [applied, gained, spent, refresh, extra] = rows;
  if (!applied || extra || applied.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      rows.some(row => row.srcUnitId !== unit.id || row.destUnitId !== unit.id ||
        row.spellId !== SURGE_OF_LIGHT || row.auraType !== "BUFF" || row.logLine.lineIndex == null ||
        row.timestamp !== row.logLine.timestamp || ms <= row.timestamp + RESYNC_BATCH_SPAN_MS ||
        isResyncBatchAt(unit, row.timestamp))) return;
  if (gained && (
    gained.logLine.event !== LogEvent.SPELL_AURA_APPLIED_DOSE || gained.amount !== 2 ||
    gained.timestamp < applied.timestamp || gained.logLine.lineIndex! <= applied.logLine.lineIndex!
  )) return;
  if (spent && (
    spent.logLine.event !== LogEvent.SPELL_AURA_REMOVED_DOSE || spent.amount !== 1 ||
    spent.logLine.lineIndex! <= gained!.logLine.lineIndex! || spent.timestamp < gained!.timestamp
  )) return;
  if (refresh && (refresh.logLine.event !== LogEvent.SPELL_AURA_REFRESH ||
      refresh.timestamp !== spent!.timestamp || refresh.logLine.lineIndex! <= spent!.logLine.lineIndex!)) return;
  return {
    applied, gained, spent, refresh,
    matchesSpend: (line: number, time: number) =>
      !!spent && line > applied.logLine.lineIndex! && line < spent.logLine.lineIndex! &&
      time <= spent.timestamp && spent.timestamp - time <= 1,
  };
}
