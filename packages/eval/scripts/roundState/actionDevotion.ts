import {
  CONCENTRATION_AURA_ID,
  DEVOTION_AURA_ID,
} from "@gladlog/analysis/src/utils/auraMasteryBranch";
import { parseLine } from "@gladlog/parser";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { continuousOpening, openingSide } from "./actionOpening";

const CRUSADER_AURA_ID = "32223";
const competing = new Set([CONCENTRATION_AURA_ID, CRUSADER_AURA_ID]);

// An aura already present at the gate may never produce an APPLIED row.
// Only seed missing history. This does not supply distance, line of sight,
// or proof of a benefit at the decision time.
export function openingDevotion(
  combat: AtomicArenaCombat,
  actor: ICombatUnit,
  ally: ICombatUnit,
  ms: number,
  needsAllySeed: boolean,
) {
  if (!continuousOpening(combat, ms)) return;
  const caster = openingSide(combat, actor, ms);
  const recipient = openingSide(combat, ally, ms);
  if (!caster || !recipient || caster.side !== recipient.side) return;

  const refs: string[] = [];
  for (const gate of [caster, recipient]) {
    refs.push(gate === caster
      ? "roster-relative-line:" + gate.row
      : "ally-relative-line:" + gate.row + ":" + gate.actor);
    if (gate === recipient && !needsAllySeed) continue;
    const raw = combat.rawLines?.[gate.row - 1];
    const info = raw && parseLine(raw)?.combatantInfo;
    if (!info || info.playerGuid !== gate.actor) return;
    const devotion = info.interestingAuras.filter(
      (a) => String(a.spellId) === DEVOTION_AURA_ID,
    );
    if (
      devotion.length !== 1 ||
      devotion[0]?.casterGuid !== actor.id ||
      info.interestingAuras.some(
        (a) => a.casterGuid === actor.id && competing.has(String(a.spellId)),
      )
    )
      return;
  }
  // A later switch back cannot reinstate a teammate's opening membership.
  // Require a fresh row after a break, even if the competing aura is gone.
  for (const row of actor.auraEvents) {
    if (
      row.timestamp < combat.startTime ||
      row.timestamp > ms ||
      row.destUnitId !== actor.id
    )
      continue;
    if (
      competing.has(row.spellId) ||
      (row.spellId === DEVOTION_AURA_ID &&
        (row.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
          row.srcUnitId !== actor.id))
    )
      return;
  }
  if (
    ally.auraEvents.some(
      (row) =>
        row.timestamp >= combat.startTime &&
        row.timestamp <= ms &&
        row.srcUnitId === actor.id &&
        row.destUnitId === ally.id &&
        competing.has(row.spellId),
    )
  )
    return;
  return refs;
}
