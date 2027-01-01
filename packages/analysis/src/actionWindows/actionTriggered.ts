import { CombatUnitPowerType, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { isResyncBatchAt } from "../utils/resyncBatch";
import { talentRankOf } from "../utils/talentOwnership";

export const invocationAuras = ["466772", "344179"];

export const invocationChildren = ["188196", "188443", "452201"];

// Enhancement, 12.1.7. Stormstrike during Doom Winds can trigger a paid
// Lightning Bolt, Chain Lightning or Tempest (SimC 6c33301, sc_shaman.cpp,
// trigger_thorims_invocation). Attribute only the paired instant signature.
// The remote success alone, and a start without its completion, stay ambiguous.
export function invocationBar(
  unit: ICombatUnit, child: ISpellEvent, starts: readonly ISpellEvent[],
): ISpellEvent | undefined {
  if (unit.spec !== "263" || !invocationChildren.includes(child.spellId)) return;
  const end = child.logLine.lineIndex;
  const ms = child.logLine.timestamp;
  const paid = (r: ISpellEvent, amount: number) =>
    r.srcUnitId === unit.id && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    r.timestamp === r.logLine.timestamp && r.powerCosts?.length === 1 &&
    r.powerCosts[0]!.type === CombatUnitPowerType.Mana && r.powerCosts[0]!.cost === amount;
  if (end == null || !paid(child, 500) || !child.destUnitId || child.destUnitId === unit.id ||
      child.destUnitId === "0000000000000000") return;
  // Up to 30 ms between impact and delivery, with at most 1 ms of
  // timestamp skew inside either pair (local conflict replay, 6–29 ms).
  const prior = unit.spellCastEvents.filter(r => r.srcUnitId === unit.id && r !== child &&
    r.logLine.timestamp >= ms - 30 && r.logLine.timestamp <= ms &&
    (r.logLine.lineIndex == null || r.logLine.lineIndex < end));
  const parent = prior[0];
  if (prior.length !== 1 || !parent || parent.spellId !== "17364" || !paid(parent, 1000) ||
      parent.destUnitId !== child.destUnitId || parent.timestamp >= ms) return;
  const from = parent.logLine.lineIndex;
  if (from == null || talentRankOf({ spec: unit.spec, info: unit.info, spellCastEvents: [] }, "384444") < 1) return;
  const bars = starts.filter(r => r.srcUnitId === unit.id &&
    r.logLine.timestamp >= parent.timestamp && r.logLine.timestamp <= ms &&
    (r.logLine.lineIndex == null || r.logLine.lineIndex < end));
  const bar = bars[0];
  if (bars.length !== 1 || !bar || bar.spellId !== child.spellId ||
      bar.logLine.event !== LogEvent.SPELL_CAST_START || bar.timestamp <= parent.timestamp || ms - bar.timestamp > 1 ||
      bar.logLine.timestamp !== bar.timestamp || bar.logLine.lineIndex == null || bar.logLine.lineIndex <= from) return;
  // Only the base eight seconds. Extensions require their own evidence.
  for (const id of invocationAuras) {
    const aura = unit.auraEvents.filter(a => a.spellId === id && a.destUnitId === unit.id &&
      a.srcUnitId === unit.id && a.logLine.timestamp <= ms &&
      (a.logLine.lineIndex == null || a.logLine.lineIndex < end)).at(-1);
    if (!aura || aura.logLine.lineIndex == null || aura.timestamp !== aura.logLine.timestamp ||
        isResyncBatchAt(unit, aura.timestamp) ||
        (aura.logLine.event !== LogEvent.SPELL_AURA_APPLIED &&
         aura.logLine.event !== LogEvent.SPELL_AURA_REFRESH)) return;
    if (id === "466772" ? (aura.logLine.lineIndex >= from ||
        aura.logLine.timestamp > parent.timestamp || ms - aura.logLine.timestamp >= 8000)
      : (aura.logLine.lineIndex <= from || aura.logLine.lineIndex >= bar.logLine.lineIndex ||
         aura.logLine.timestamp < parent.timestamp || aura.logLine.timestamp > parent.timestamp + 1 ||
         aura.logLine.timestamp > bar.timestamp)) return;
  }
  return bar;
}
