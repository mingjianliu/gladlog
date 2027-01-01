import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { SPELL_EFFECTS_GENERATED } from "../data/spellEffectGenerated";
import { buffProofBroken, isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "../utils/resyncBatch";
import { recordedPassiveRank } from "../utils/talentOwnership";
import { prefixUnit } from "./actionUnitPrefix";

// 71319 effect 997345 grants two uses. Mask 1048576 (997346/8/9)
// and the direct target of 1274625 bind the waiver to Holy Fire.
export const empyrealBlaze = {
  removalLagMs: 545, // 381 late removals in 2,088 pairs.
  talent: "372616",
  button: "14914", aura: "372617", trigger: "88625",
  selected: (unit: ICombatUnit) => unit.spec === "257" && recordedPassiveRank(unit, empyrealBlaze.talent)?.count === 1,
};

export function remainingBlaze(unit: ICombatUnit, past: ISpellEvent, ms: number, since: number) {
  const { button, aura, trigger } = empyrealBlaze;
  const actor = prefixUnit(unit, ms);
  const rows = actor.auraEvents.filter(a => a.spellId === aura && a.destUnitId === actor.id);
  const gain = rows.slice().reverse().find(a => a.logLine.event === LogEvent.SPELL_AURA_APPLIED);
  const duration = SPELL_EFFECTS_GENERATED[aura]?.durationSeconds;
  if (!gain || !duration || gain.timestamp <= since || ms - gain.timestamp >= duration * 1000 ||
      ms - past.timestamp <= RESYNC_BATCH_SPAN_MS || gain.timestamp >= past.timestamp ||
      past.logLine.timestamp !== past.timestamp || past.logLine.lineIndex == null) return;
  const casts = actor.spellCastEvents.filter(c => c.srcUnitId === actor.id &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && c.timestamp >= gain.timestamp &&
    (c.spellId === button || c.spellId === trigger));
  const [chastise, fire] = casts;
  if (casts.length !== 2 || fire !== past || !chastise || chastise.spellId !== trigger ||
      chastise.timestamp !== gain.timestamp || chastise.logLine.timestamp !== gain.timestamp ||
      chastise.logLine.lineIndex == null) return;
  const chain = rows.filter(a => a.timestamp >= gain.timestamp);
  const [, dose, refresh] = chain;
  if (chain[0] !== gain || chain.length > 3 || !dose || dose.amount !== 1 ||
      dose.logLine.event !== LogEvent.SPELL_AURA_REMOVED_DOSE || dose.timestamp !== past.timestamp ||
      (refresh && (refresh.logLine.event !== LogEvent.SPELL_AURA_REFRESH || refresh.timestamp !== dose.timestamp)) ||
      chain.some(a => a.auraType !== "BUFF" || a.srcUnitId !== actor.id || a.timestamp !== a.logLine.timestamp)) return;
  const lines = [chastise, gain, past, dose, ...(refresh ? [refresh] : [])].map(e => e.logLine.lineIndex);
  if (lines.some((l, i) => !Number.isSafeInteger(l) || (i && l! <= lines[i - 1]!))) return;
  if (buffProofBroken(actor, aura, gain.timestamp, ms - 1, () => actor.auraEvents.some(a =>
      a.timestamp >= gain.timestamp && isResyncBatchAt(actor, a.timestamp)))) return;
  return {
    state: "supported" as const, code: "blaze-dose",
    reason: "Chastise granted two Holy Fires and the first spend left one observed dose",
    refs: lines.map(line => "L" + line),
  };
}
