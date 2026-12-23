import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { auraRebroadcastGapMs } from "./auraRebroadcast";
import { isHardCcAura } from "./cannotCastIntervals";
import { resyncBatchWitnessAt } from "./resyncBatch";
import { auraTakesControl } from "./spellMechanics";

// A landed hard control interrupts an earlier cast, even when its channel
// aura lingers. This reader never edits the aura interval or its effects.
export function hardControlCut(unit: ICombatUnit) {
  const cut = hardControlCutEvidence(unit);
  return (from: number, line: number | null | undefined, at: number) =>
    cut(from, line, at) !== undefined;
}

/** Review can resolve whether a landing was a restatement using the
 * visible round, while still requiring the landing itself in the cast. */
export function hardControlCutEvidence(unit: ICombatUnit) {
  const last = new Map<string, (typeof unit.auraEvents)[number]>();
  const landings = unit.auraEvents.filter((row) => {
    if (
      row.destUnitId !== unit.id ||
      row.auraType !== "DEBUFF" ||
      !isHardCcAura(row.spellId) ||
      auraTakesControl(row.spellId) !== true
    ) return false;
    // Break rows identify the breaker, not the caster. They cannot
    // establish a previous application by the breaker.
    if (row.logLine.event === LogEvent.SPELL_AURA_BROKEN ||
        row.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL) return false;
    const key = row.srcUnitId + "/" + row.spellId;
    const prior = last.get(key);
    last.set(key, row);
    return (
      row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      row.timestamp === row.logLine.timestamp &&
      row.logLine.lineIndex != null &&
      (!prior ||
        (prior.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
          row.timestamp - prior.timestamp > auraRebroadcastGapMs(row.spellId)))
    );
  }).sort((a, b) =>
    a.timestamp - b.timestamp || a.logLine.lineIndex! - b.logLine.lineIndex!,
  );
  return (from: number, line: number | null | undefined, at: number, knownAt = at) =>
    landings.find((row) => {
      if (row.timestamp < from || row.timestamp > at) return false;
      if (line == null || row.logLine.lineIndex! <= line) return false;
      // Never use rows arriving after the query to prove a restatement.
      return (resyncBatchWitnessAt(unit, row.timestamp) ?? Infinity) > knownAt;
    });
}
