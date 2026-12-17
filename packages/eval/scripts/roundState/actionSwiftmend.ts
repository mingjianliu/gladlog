import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { resyncBatchWitnessAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import { CombatUnitSpec, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { recordedPassiveRank } from "./actionRecordedRank";

// Swiftmend (18562) consumes Regrowth, Wild Growth or Rejuvenation.
// Include the second Rejuvenation (Germination). Do not infer absence
// from a missing application, a duration estimate or the opening roster.
const effects = new Set(["8936", "48438", "774", "155777"]);

export function swiftmendClosures(
  actor: ICombatUnit, target: ICombatUnit, ms: number, since: number | null,
) {
  if (since === null || actor.spec !== CombatUnitSpec.Druid_Restoration ||
      !recordedPassiveRank(actor, "200383") ||
      talentOwnershipFromTables(actor, "392410") !== "no") return;

  const grants = new Map<string, ISpellEvent>();
  const ends = new Map<string, ISpellEvent>();
  for (const row of target.auraEvents) {
    const id = row.spellId;
    if (!effects.has(id) || row.destUnitId !== target.id ||
        row.timestamp < since || row.timestamp > ms) continue;
    if (row.srcUnitId !== actor.id || row.logLine.lineIndex == null ||
        row.timestamp !== row.logLine.timestamp ||
        ms - row.timestamp <= AURA_BEFORE_CAST_ROW_MAX_MS) return;
    const last = ends.get(id) ?? grants.get(id);
    if (last && (last.timestamp >= row.timestamp ||
        last.logLine.lineIndex! >= row.logLine.lineIndex)) return;
    if (row.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        row.logLine.event === LogEvent.SPELL_AURA_REFRESH) {
      grants.set(id, row);
      ends.delete(id);
    } else if (row.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      if (!grants.has(id) || ends.has(id)) return;
      ends.set(id, row);
    } else return;
  }
  if (ends.size !== effects.size) return;

  // A re-statement between the episodes and the query also breaks visibility.
  const first = Math.min(...Array.from(grants.values(), (row) => row.timestamp));
  if (target.auraEvents.some((row) => row.destUnitId === target.id &&
      row.timestamp >= first && row.timestamp <= ms &&
      row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      (resyncBatchWitnessAt(target, row.timestamp) ?? Infinity) <= ms)) return;
  const refs = ["history:" + since, "loadout:" + actor.id, "talent:200383", "absent-talent:392410"];
  for (const [id, end] of ends) {
    const grant = grants.get(id)!;
    if ((resyncBatchWitnessAt(target, grant.timestamp) ?? Infinity) <= ms ||
        (resyncBatchWitnessAt(target, end.timestamp) ?? Infinity) <= ms) return;
    refs.push("L" + grant.logLine.lineIndex, "L" + end.logLine.lineIndex);
  }
  // A cast can also apply a HoT to secondary allies. It ends the
  // exclusion, but cannot identify a new recipient without their aura.
  for (const row of actor.spellCastEvents) {
    if (row.timestamp > ms || row.srcUnitId !== actor.id) continue;
    const end = ends.get(row.spellId);
    if (end && row.timestamp >= end.timestamp) {
      refs.push("cast:" + row.spellId + "@" + row.timestamp);
      if (row.logLine.lineIndex != null) refs.push("L" + row.logLine.lineIndex);
      return { refs, pending: true };
    }
  }
  for (const row of target.healIn) {
    if (row.timestamp > ms || row.destUnitId !== target.id) continue;
    const end = ends.get(row.spellId);
    if (end && row.timestamp > end.timestamp) {
      refs.push("heal:" + row.spellId + "@" + row.timestamp);
      if (row.logLine.lineIndex != null) refs.push("L" + row.logLine.lineIndex);
      return { refs, pending: true };
    }
  }
  return { refs, pending: false };
}

// Re-evaluate the whole action (including a possible break chain) just
// after a new application. The event alone never establishes readiness.
export function swiftmendRechecks(
  actor: ICombatUnit, target: ICombatUnit, samples: readonly number[],
  toMs: number, clock: (ms: number) => number | null,
) {
  const times = new Set<number>();
  for (const row of target.auraEvents) {
    const at = row.timestamp;
    if (at < (samples[0] ?? Infinity) || at + 1 >= toMs ||
        !effects.has(row.spellId) || row.srcUnitId !== actor.id ||
        row.destUnitId !== target.id || row.logLine.lineIndex == null ||
        row.logLine.timestamp !== at ||
        (row.logLine.event !== LogEvent.SPELL_AURA_APPLIED &&
          row.logLine.event !== LogEvent.SPELL_AURA_REFRESH)) continue;
    // The application can precede its own press. Only add an early
    // sample when the corresponding press is already in that batch.
    if (!actor.spellCastEvents.some((cast) => cast.timestamp === at &&
        cast.srcUnitId === actor.id && cast.destUnitId === target.id &&
        cast.spellId === (row.spellId === "155777" ? "774" : row.spellId) &&
        cast.logLine.event === LogEvent.SPELL_CAST_SUCCESS)) continue;
    if ((resyncBatchWitnessAt(target, at) ?? Infinity) <= at ||
        target.auraEvents.some((other) => other !== row && other.timestamp === at &&
          other.destUnitId === target.id && other.spellId === row.spellId)) continue;
    if (samples.some((ms) => ms < at && swiftmendClosures(actor, target, ms, clock(ms))))
      times.add(at + 1);
  }
  return [...times];
}
