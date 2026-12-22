import { CombatUnitPowerType, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { autoStrike } from "../data/replayRechargeRules";
import { CAST_ROW_LAG_MAX_MS } from "./castRowLag";
import { isResyncBatchAt } from "./resyncBatch";

// Callers verify Unhinged in the opening loadout. Preserve the real delivery
// while distinguishing it from a paid button. A cost of zero alone is not proof.
export function automaticStrikeOrigin(unit: ICombatUnit, casts: readonly ISpellEvent[], strike: ISpellEvent) {
  const {
    timestamp: t,
    logLine: { lineIndex: line },
  } = strike;
  const cost = strike.powerCosts?.[0];
  if (
    strike.spellId !== autoStrike.target ||
    strike.srcUnitId !== unit.id ||
    strike.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
    line == null ||
    t !== strike.logLine.timestamp ||
    strike.powerCosts?.length !== 1 ||
    cost?.type !== CombatUnitPowerType.Rage ||
    cost.cost !== 0
  )
    return;
  const aura = unit.auraEvents
    .filter(
      (a) =>
        a.spellId === autoStrike.trigger &&
        a.destUnitId === unit.id &&
        a.srcUnitId === unit.id &&
        a.logLine.timestamp <= t &&
        (a.logLine.timestamp < t || a.logLine.lineIndex == null || a.logLine.lineIndex < line),
    )
    .at(-1);
  if (
    !aura ||
    aura.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
    aura.logLine.lineIndex == null ||
    aura.logLine.lineIndex >= line ||
    aura.timestamp !== aura.logLine.timestamp ||
    t - aura.timestamp >= 6000
  )
    return;
  const blade = casts.find(
    (b) =>
      b.spellId === autoStrike.trigger &&
      b.srcUnitId === unit.id &&
      b.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      b.timestamp <= t &&
      b.logLine.lineIndex != null &&
      b.logLine.lineIndex < line &&
      b.timestamp === b.logLine.timestamp &&
      Math.abs(b.timestamp - aura.timestamp) <= CAST_ROW_LAG_MAX_MS,
  );
  if (!blade || [aura, blade, strike].some((e) => isResyncBatchAt(unit, e.timestamp))) return;
  return { aura, blade };
}
