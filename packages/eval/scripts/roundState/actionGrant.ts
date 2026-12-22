import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { castBarOutcomesOf } from "@gladlog/analysis/src/utils/castBarOutcomes";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { prefixUnit } from "./actionUnitPrefix";

type Aura = ICombatUnit["auraEvents"][number];

// A refresh adjacent to a dose loss can describe the remaining stack.
// Only a witnessed acquisition can anchor its lifetime.
export function refreshedStack(u: ICombatUnit, refresh: Aura, since: number, ms: number) {
  const history = u.auraEvents.filter(a => a.destUnitId === u.id &&
    a.spellId === refresh.spellId && a.timestamp >= since && a.timestamp <= refresh.timestamp)
    .sort((a,b) => a.timestamp-b.timestamp || (a.logLine.lineIndex ?? 0)-(b.logLine.lineIndex ?? 0));
  const last = history.at(-1);
  if (last !== refresh || last.logLine.event !== LogEvent.SPELL_AURA_REFRESH) return;
  const previous = history.at(-2);
  const dose = previous?.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE
    ? previous : undefined;
  if (dose && (dose.amount !== 1 || dose.timestamp !== refresh.timestamp)) return;
  const top = history.slice(0, dose ? -2 : -1).reverse()
    .find(a => a.logLine.event !== LogEvent.SPELL_AURA_REFRESH);
  if (!top || top.logLine.event !== LogEvent.SPELL_AURA_APPLIED_DOSE || top.amount !== 2 ||
    top.timestamp >= refresh.timestamp || isResyncBatchAt(u, top.timestamp)) return;
  const duration = buffFullDurationForCaster(top.spellId, u, top.timestamp);
  if (!duration || ms >= top.timestamp + duration * 1000) return;
  const entries = history.slice(history.indexOf(top));
  if (entries.some((a,i) => a.srcUnitId !== u.id || a.timestamp !== a.logLine.timestamp ||
    a.logLine.lineIndex == null || (i > 0 && entries[i-1]!.logLine.lineIndex! >= a.logLine.lineIndex))) return;
  return { top, dose };
}

// Keep a pending trigger unless the shared bar reader pairs this exact
// start with a unique interrupt in the continuous, strictly earlier prefix.
export function interruptedTrigger(u: ICombatUnit, begin: NonNullable<ICombatUnit["castStartEvents"]>[number],
  start: number, since: number, ms: number) {
  const at = begin.timestamp;
  if (at < since || begin.logLine.event !== LogEvent.SPELL_CAST_START ||
    begin.logLine.lineIndex == null || at !== begin.logLine.timestamp) return;
  const kicks = u.actionIn.filter(e => e.logLine.event === LogEvent.SPELL_INTERRUPT &&
    e.destUnitId === u.id && e.extraSpellId === begin.spellId &&
    e.timestamp >= at && e.timestamp < ms);
  const kick = kicks[0];
  if (!kick || kick.srcUnitId === u.id || kicks.length !== 1 || kick.timestamp <= at || kick.timestamp !== kick.logLine.timestamp ||
    kick.logLine.lineIndex == null || kick.logLine.lineIndex <= begin.logLine.lineIndex ||
    ms-kick.timestamp <= RESYNC_BATCH_SPAN_MS || isResyncBatchAt(u, at) || isResyncBatchAt(u, kick.timestamp) ||
    u.castStartEvents?.some(r => r !== begin && r.timestamp >= at && r.timestamp <= kick.timestamp)) return;
  const bars = castBarOutcomesOf({ unit: prefixUnit(u, ms), startMs: start, failed: [] });
  if (bars.some(b => b.line === begin.logLine.lineIndex && b.id === begin.spellId &&
      b.end.kind === "kicked" && start+Math.round(b.end.atS*1000) === kick.timestamp))
    return ["L"+begin.logLine.lineIndex, "L"+kick.logLine.lineIndex];
}
