import { parseLine } from "@gladlog/parser";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  CONCENTRATION_AURA_ID,
  DEVOTION_AURA_ID,
} from "../utils/auraMasteryBranch";
import { RESYNC_BATCH_SPAN_MS } from "../utils/resyncBatch";
import { roundLineText } from "../utils/roundLines";
import { continuousOpening, openingSide } from "./actionOpening";

const CRUSADER_AURA_ID = "32223";
export const competing = new Set([CONCENTRATION_AURA_ID, CRUSADER_AURA_ID]);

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
    const raw = roundLineText(combat, gate.row - 1);
    const info = raw && parseLine(raw)?.combatantInfo;
    if (!info || info.playerGuid !== gate.actor) return;
    const devotion = info.interestingAuras.filter(
      (a) => String(a.spellId) === DEVOTION_AURA_ID,
    );
    // Two different paladins can appear on all three opening rosters.
    // Establish membership by source; never claim the effects stack.
    if (gate === caster && needsAllySeed && devotion.length === 2) {
      const id = devotion.find((a) => a.casterGuid !== actor.id)?.casterGuid;
      const other = id && combat.units[id];
      if (!other || !["65", "66", "70"].includes(String(other.spec))) return;
      const mate = openingSide(combat, other, ms);
      if (!mate || mate.side !== caster.side) return;
      for (const [unit, witness] of [[actor, caster], [ally, recipient], [other, mate]] as const) {
        const line = roundLineText(combat, witness.row - 1);
        const opening = line && parseLine(line)?.combatantInfo;
        if (!opening || opening.playerGuid !== unit.id) return;
        const sources = opening.interestingAuras
          .filter((a) => String(a.spellId) === DEVOTION_AURA_ID)
          .map((a) => a.casterGuid);
        if (sources.length !== 2 || !sources.includes(actor.id) || !sources.includes(other.id) ||
            opening.interestingAuras.some((a) =>
              sources.includes(a.casterGuid) && competing.has(String(a.spellId)))) return;
        if (unit.auraEvents.some((row) =>
          row.timestamp >= combat.startTime && row.timestamp <= ms &&
          row.destUnitId === unit.id &&
          (competing.has(row.spellId) || row.spellId === DEVOTION_AURA_ID))) return;
      }
      refs.push("ally-relative-line:" + recipient.row + ":" + ally.id);
      if (other.id !== ally.id) refs.push("teammate-relative-line:" + mate.row + ":" + other.id);
      return refs;
    }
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

// A teammate's Concentration Aura does not identify the branch of
// this Paladin's Aura Mastery. Require both explicit Devotion rows
// in the caller, and the other Paladin's own Concentration here.
export function alliedConcentration(
  combat: AtomicArenaCombat,
  actor: ICombatUnit,
  ally: ICombatUnit,
  row: ISpellEvent,
  ms: number,
) {
  const source = combat.units[row.srcUnitId];
  if (!source || source.id === actor.id || row.destUnitId !== actor.id ||
      row.spellId !== CONCENTRATION_AURA_ID || row.timestamp >= ms ||
      row.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      row.logLine.lineIndex == null || row.timestamp !== row.logLine.timestamp ||
      !["65", "66", "70"].includes(String(source.spec)) ||
      !continuousOpening(combat, ms)) return;
  const side = openingSide(combat, actor, ms);
  const other = openingSide(combat, source, ms);
  const recipient = openingSide(combat, ally, ms);
  if (!side || !other || !recipient || side.side !== other.side ||
      side.side !== recipient.side) return;
  const changes = source.auraEvents.filter((a) =>
    a.destUnitId === source.id && a.spellId === row.spellId &&
    a.timestamp >= combat.startTime && a.timestamp <= ms,
  );
  const own = changes[0];
  // The recipient row can precede the source row within one batch.
  // A later independent application cannot explain the earlier grant.
  if (changes.length !== 1 || !own || own.srcUnitId !== source.id ||
      own.timestamp > row.timestamp + RESYNC_BATCH_SPAN_MS ||
      own.timestamp >= ms || own.logLine.lineIndex == null ||
      own.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      own.timestamp !== own.logLine.timestamp) return;
  if (actor.auraEvents.some((a) =>
    a.destUnitId === actor.id && a.timestamp >= combat.startTime && a.timestamp <= ms &&
    (competing.has(a.spellId) && a !== row ||
     a.spellId === DEVOTION_AURA_ID && a.srcUnitId !== actor.id),
  )) return;
  return ["L" + row.logLine.lineIndex, "L" + own.logLine.lineIndex,
    "roster-relative-line:" + side.row, "concentration-relative-line:" + other.row + ":" + source.id,
    "ally-relative-line:" + recipient.row + ":" + ally.id];
}
