import { controlApplications } from "@gladlog/analysis/src/utils/controlLifecycle";
import { INTERP_MAX_GAP_MS } from "@gladlog/analysis/src/utils/positionSampling";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

type Presence = {
  sampleMs: number | null;
  sampleLine: number | null;
  controls: readonly unknown[];
};

/**
 * Negative evidence for the intervention "remove a recorded control" only.
 * A usable button can still have a different purpose (e.g. movement).
 * An empty live list is insufficient: timed-out or ambiguous openings can
 * disappear from it. Require continuous logging and raw, closed applications.
 * No retrospective rebroadcast merging or look-ahead at a later close.
 */
export function breakLedger(unit: ICombatUnit, start: number) {
  const records = controlApplications(unit, false);
  // A BROKEN row can merely be a hit on an aura that outlives it.
  // Do not clear the ledger until an already visible, source-qualified
  // REMOVED confirms the close. Never condition on whether one will arrive.
  const removals = unit.auraEvents.filter(
    (e) => e.destUnitId === unit.id && e.auraType === "DEBUFF" &&
      e.logLine.event === LogEvent.SPELL_AURA_REMOVED,
  ).sort((a, b) => a.timestamp - b.timestamp);
  const observations = records
    .flatMap((a) => [a.opening.ms, ...a.refreshes.map((r) => r.ms)])
    .sort((a, b) => a - b);
  function clearAt(ms: number, since: number | null, actor: Presence) {
    if (
      actor.controls.length || since !== start || ms <= start ||
      actor.sampleLine === null || actor.sampleMs === null ||
      actor.sampleMs < start || actor.sampleMs > ms ||
      ms - actor.sampleMs > INTERP_MAX_GAP_MS
    ) return;
    let last: number | undefined;
    let lastLine: number | undefined;
    for (const entry of records) {
      if (entry.opening.ms > ms) break;
      const close = entry.close;
      if (!close || close.ms >= ms || close.lineIndex == null ||
          (entry.uncertainAt && entry.uncertainAt.ms <= ms)) return;
      let end = close.ms;
      let line = close.lineIndex;
      if (entry.closeKind === "broken") {
        const exact = removals.find((r) =>
          r.timestamp >= close.ms && r.timestamp < ms &&
          r.spellId === entry.opening.spellId && r.srcUnitId === entry.opening.source &&
          (r.timestamp !== close.ms || (r.logLine.lineIndex ?? -1) > close.lineIndex!),
        );
        if (exact?.logLine.lineIndex == null) return;
        end = exact.timestamp;
        line = exact.logLine.lineIndex;
      }
      if (last === undefined || end > last) {
        last = end;
        lastLine = line;
      }
    }
    return [
      "history:" + start,
      "L" + actor.sampleLine,
      ...(lastLine === undefined ? [] : ["L" + lastLine]),
    ];
  }
  return { observations, clearAt };
}
