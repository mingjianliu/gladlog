import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import {
  SCHOOL_ALL_MAGIC,
  SCHOOL_PHYSICAL,
} from "@gladlog/analysis/src/data/spellSchools";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { oppressingRoarOnAtMs } from "@gladlog/analysis/src/utils/ccBreakAnalysis";
import { ccFullDurationForApplication } from "@gladlog/analysis/src/utils/ccDuration";
import { TIME_STOP_AURA_IDS } from "@gladlog/analysis/src/utils/offListPress";
import { MEDALLION_SPELL_ID } from "@gladlog/analysis/src/utils/pvpTrinketUses";
import { AURA_NATURAL_END_JITTER_S } from "@gladlog/analysis/src/utils/unitDeath";
import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

// Mind Control changes allegiance. For banishes use the *aura's* school
// mask and hostility. This separates Detainment / Diamond Ice from their
// ordinary variants without treating Divine Shield as an enemy control.
export const recipientControlIds = [
  "605",
  // Friendly stasis can also make an ally immune to the heal even
  // when the caster succeeded. Unlike a banish it uses the buff clock.
  ...TIME_STOP_AURA_IDS,
  ...[...ccSpellIds].filter((id) => {
    const profile = abilityProfile(id);
    return (
      profile.hitsEnemy &&
      profile.immuneSchools === (SCHOOL_PHYSICAL | SCHOOL_ALL_MAGIC)
    );
  }),
];

function timeStopLimit(row: ISpellEvent, caster: ICombatUnit | undefined) {
  const loadout = caster && { ...caster, spellCastEvents: [], auraEvents: [] };
  const seconds = buffFullDurationForCaster(row.spellId, loadout, row.timestamp);
  if (seconds === undefined) return;
  return row.timestamp + Math.floor(seconds * 1000 + AURA_NATURAL_END_JITTER_S * 1000);
}

/** A missing removal must not leave the recipient uncertain all round.
 * Only price lengthening that was already visible when the control landed.
 * Ignoring shortening and DR gives a ceiling, never a confirmed duration. */
export function recipientControlMayRemain(
  target: ICombatUnit,
  caster: ICombatUnit | undefined,
  effect: string,
  row: ISpellEvent,
  ms: number,
) {
  if (row.timestamp === ms) return true;
  if (TIME_STOP_AURA_IDS.has(effect)) {
    const limit = timeStopLimit(row, caster);
    return limit === undefined || ms <= limit;
  }
  const loadout = caster && { ...caster, spellCastEvents: [], auraEvents: [] };
  const ceiling = ccFullDurationForApplication(effect, loadout, {
    roar: oppressingRoarOnAtMs(target, effect, row.timestamp),
    prismaticBarrier: false,
  });
  return ceiling === undefined || ms - row.timestamp <= ceiling * 1000;
}

// Friendly stasis is a buff, outside the removable enemy control ledger.
// A matching removal can arrive early. Until then withhold support, never
// reject a press. Two Medallion successes inside the freeze rule out a
// blanket veto. All its other prerequisites remain independent.
export function buildActorTimeStop(
  actor: ICombatUnit, start: number, units: Record<string, ICombatUnit>,
) {
  const rows = actor.auraEvents.filter((r) =>
    r.destUnitId === actor.id && r.timestamp >= start && TIME_STOP_AURA_IDS.has(r.spellId) &&
    (r.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
      r.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
      r.logLine.event === LogEvent.SPELL_AURA_REMOVED),
  ).sort((a, b) =>
    a.timestamp - b.timestamp || (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0));
  function at(id: string | null, ms: number): ISpellEvent | undefined {
    if (!rows.length || id === MEDALLION_SPELL_ID) return;
    const pending = new Map<string, ISpellEvent>();
    for (const row of rows) {
      if (row.timestamp > ms) break;
      if (row.timestamp === ms) return row;
      if (row.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
        if (row.srcUnitId) pending.delete(row.srcUnitId);
      } else pending.set(row.srcUnitId, row);
    }
    for (const row of pending.values()) {
      if (recipientControlMayRemain(actor, units[row.srcUnitId], row.spellId, row, ms))
        return row;
    }
  }
  // Recheck after the last uncertain millisecond, even when REMOVED
  // is missing. Consult only its prefix so a later close or refresh
  // cannot retroactively select a sample.
  const releases: number[] = [];
  for (const row of rows) {
    if (row.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      releases.push(row.timestamp);
    } else {
      const limit = timeStopLimit(row, units[row.srcUnitId]);
      if (limit !== undefined && at(null, limit) === row) releases.push(limit);
    }
  }
  releases.sort((a, b) => a - b);
  return { at, releases };
}

// Recipient participation in health redistribution only. This says
// nothing about placement, ordinary healing or the frozen actor's inputs.
export function timeStopAllowsLink(spellId: string, effect: string): boolean {
  return spellId === "98008" && TIME_STOP_AURA_IDS.has(effect);
}
