import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { cooldownWaivers } from "../data/replayRechargeRules";
import { isAutomaticCastRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { buffProofBroken, isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { recordedPassiveRank } from "./talentOwnership";

type Cast = ICombatUnit["spellCastEvents"][number];

// Unlike a charge grant, a duration modifier can cover multiple *actual*
// presses. It does not end a running cooldown or predict the next press.
export function indexWaivers(
  unit: ICombatUnit, opening: ICombatUnit, casts: readonly Cast[], start: number, id: string,
) {
  const rule = cooldownWaivers.find(r => r.spellId === id && r.spec === opening.spec);
  if (!rule || recordedPassiveRank(opening, rule.talent)?.count !== 1) return;
  // The display fallback assumes the typical build. A waiver cannot.
  const { talentSpellId, untalentedBaseSeconds, addSeconds } = rule.duration;
  const rank = recordedPassiveRank(opening, talentSpellId)?.count ?? 0;
  const durationMs = (untalentedBaseSeconds + rank * addSeconds) * 1000;
  const uses = casts.filter(c => c.spellId === id && c.srcUnitId === unit.id &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && !isAutomaticCastRow(c));
  const marks = unit.auraEvents.filter(a => a.destUnitId === unit.id && a.spellId === rule.source);
  if (!marks.length || !uses.length) return;
  return (end: number, cut: number | undefined, observed: number[]) => {
    const evidence: RechargeEvidence[] = [];
    const visible = (r: Pick<Cast, "timestamp" | "logLine">) =>
      r.logLine.timestamp <= end && (cut === undefined || r.logLine.lineIndex == null || r.logLine.lineIndex < cut);
    const prefix = { id: unit.id, auraEvents: unit.auraEvents.filter(visible) };
    const restated = (from: number, to: number) => prefix.auraEvents.some(a =>
      a.destUnitId === unit.id && a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      a.timestamp >= from && a.timestamp <= to && isResyncBatchAt(prefix, a.timestamp));
    for (const c of uses) {
      const at = c.timestamp, line = c.logLine.lineIndex;
      if (!visible(c) || at !== c.logLine.timestamp || line == null || !Number.isSafeInteger(line) ||
        end - at <= RESYNC_BATCH_SPAN_MS || !observed.includes(at) ||
        uses.some(x => x !== c && visible(x) && x.logLine.timestamp === at) ||
        isResyncBatchAt(prefix, at)) continue;
      const past = marks.filter(a => visible(a) && a.logLine.timestamp <= at);
      const gain = past.slice().reverse().find(a => a.logLine.event !== LogEvent.SPELL_AURA_REFRESH);
      const from = gain?.logLine.lineIndex;
      if (!gain || gain.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        from == null || !Number.isSafeInteger(from) || from >= line ||
        gain.timestamp <= start + 1000 || at - gain.timestamp <= RESYNC_BATCH_SPAN_MS ||
        at - gain.timestamp >= durationMs || buffProofBroken(unit, rule.source, gain.timestamp, at, restated, cut)) continue;
      // Refreshes never extend the conservative DB2 cap. Require a clean
      // prefix in both clocks and reject a removal on the press boundary.
      let last = -1, time = -Infinity;
      const ambiguous = past.slice(past.indexOf(gain)).some(a => {
        const i = a.logLine.lineIndex;
        if (i == null || !Number.isSafeInteger(i) || i <= last || i >= line || a.timestamp < time ||
          a.timestamp !== a.logLine.timestamp || a.timestamp === at || a.auraType !== "BUFF" ||
          a.srcUnitId !== unit.id || isResyncBatchAt(prefix, a.timestamp)) return true;
        last = i;
        time = a.timestamp;
        return false;
      });
      if (!ambiguous) evidence.push({
        kind: "waiver", source: rule.source, atMs: at, pressAtMs: at, lines: [from, line],
      });
    }
    return evidence;
  };
}
