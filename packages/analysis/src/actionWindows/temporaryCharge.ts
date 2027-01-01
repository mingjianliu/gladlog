import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { SPELL_EFFECTS_GENERATED } from "../data/spellEffectGenerated";
import { deathblow, possibleDeathblow } from "./deathblow";
import { empyrealBlaze, remainingBlaze } from "./empyrealBlaze";
import { evasiveAction, possibleEvasiveAction } from "./evasiveAction";
import { garroteWaiver, possibleGarroteWaiver } from "./garroteWaiver";
import { grantWait, recentRemoval, withinGrantWindow } from "./grantTiming";
import { shotInTheDark } from "./shotInTheDark";
import { voidstep } from "./voidstep";

const grants = [
  shotInTheDark,
  voidstep,
  evasiveAction,
  deathblow,
  empyrealBlaze,
  garroteWaiver,
] as const;
export const temporaryChargeIds = () => [...new Set([
  ...grants.flatMap(g => [g.button, g.aura]), empyrealBlaze.trigger, garroteWaiver.stealth,
])];
export const temporaryChargeTalents = () => [...grants.map(g => g.talent), deathblow.doubleTalent];
export const hasTemporaryCharge = (id: string) => grants.some(g => g.button === id);

// A possible waiver on the previous spend and a new opportunity now
// can defeat fixed-recharge. Check independent waits separately.
// Read a historical edge by line and the query by strict millisecond.
export function temporaryCharge(
  unit: ICombatUnit, id: string, past: ISpellEvent | undefined, ms: number, since?: number,
) {
  if (!past || past.srcUnitId !== unit.id || past.spellId !== id ||
      past.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || past.timestamp >= ms) return;
  const grant = grants.find(g => g.button === id && g.selected(unit));
  if (!grant) return;
  if (grant === empyrealBlaze && since != null) {
    const stock = remainingBlaze(unit, past, ms, since);
    if (stock) return stock;
  }
  const rows = unit.auraEvents.filter(a => a.srcUnitId === unit.id && a.destUnitId === unit.id &&
    a.spellId === grant.aura && a.auraType === "BUFF" && a.timestamp < ms && a.logLine.timestamp < ms)
    .sort((a, b) => a.timestamp - b.timestamp || (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0));
  const duration = SPELL_EFFECTS_GENERATED[grant.aura]?.durationSeconds;
  const removalLagMs = "removalLagMs" in grant ? grant.removalLagMs : 0;
  function possible(at: number, line?: number) {
    const last = rows.filter(a => a.timestamp < at || (a.timestamp === at &&
      (line == null || a.logLine.lineIndex == null || a.logLine.lineIndex < line))).at(-1);
    if ((grant === shotInTheDark || grant === voidstep) && recentRemoval(at, last)) return last;
    if (!last || last.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
        (duration &&
          !withinGrantWindow(at - last.timestamp, duration * 1000, removalLagMs))) return;
    return last;
  }
  const evidence = grant === evasiveAction ? possibleEvasiveAction(rows, ms, duration) :
    grant === garroteWaiver ? possibleGarroteWaiver(unit, past, ms) :
    grant === deathblow ? possibleDeathblow(unit, past.timestamp, ms, since) : possible(ms) ?? possible(past.timestamp, past.logLine.lineIndex);
  if (!evidence) return;
  if (grant === shotInTheDark || grant === voidstep) {
    const wait = grantWait(unit, past, ms, since, possible);
    if (wait) return wait;
  }
  return {
    state: "unknown" as const, code: "temporary-charge",
    reason: "A self grant may cover this input or the previous spend. Ordinary stock is unverified",
    refs: [unit.id + "@" + evidence.timestamp + "/" + evidence.spellId,
      ...(evidence.logLine.lineIndex == null ? [] : ["L" + evidence.logLine.lineIndex])],
  };
}
