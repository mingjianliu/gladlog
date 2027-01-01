import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { SPELL_EFFECTS_GENERATED } from "../data/spellEffectGenerated";
import { CAST_ROW_LAG_MAX_MS } from "../utils/castRowLag";
import { CD_INSTANT_SLACK_S } from "../utils/cooldowns";

// A consumption receipt can precede the success row. Callers cut the
// prefix first, including line order at a historical spend.
export function recentRemoval(at: number, edge?: ISpellEvent) {
  return edge?.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
    at >= edge.timestamp && at - edge.timestamp <= CAST_ROW_LAG_MAX_MS;
}

// Only single-charge categories 2432 and 1601. The grants affect stock,
// leaving SpellCooldowns 191/22851 intact. Reserve the full cast-row
// allowance even for the short lock (observed gaps can undershoot by 32 ms).
export function grantWait(
  unit: ICombatUnit, past: ISpellEvent, ms: number, since: number | undefined,
  possible: (at: number, line?: number) => ISpellEvent | undefined,
) {
  if (since == null || past.timestamp < since || past.logLine.timestamp !== past.timestamp) return;
  const data = SPELL_EFFECTS_GENERATED[past.spellId];
  if (data?.charges?.charges !== 1) return;
  if (ms - past.timestamp < (data.shortRecoveryMs ?? 0) - CAST_ROW_LAG_MAX_MS) {
    return {
      state: "restricted" as const, code: "grant-button-recovery",
      reason: "The separate button recovery still runs even with a temporary charge",
      refs: ["short-ms:" + data.shortRecoveryMs, "press:" + past.timestamp],
    };
  }
  if (possible(ms) || data.charges.chargeCooldownSeconds == null) return;
  const limit = ms - (data.charges.chargeCooldownSeconds - CD_INSTANT_SLACK_S) * 1000;
  const paid = unit.spellCastEvents.filter(c => c.srcUnitId === unit.id && c.spellId === past.spellId &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && c.timestamp === c.logLine.timestamp &&
    c.timestamp > limit && c.timestamp >= since && c.timestamp < past.timestamp &&
    c.logLine.lineIndex != null && !possible(c.timestamp, c.logLine.lineIndex))
    .sort((a, b) => b.timestamp - a.timestamp)[0];
  if (paid) return {
    state: "restricted" as const, code: "earlier-paid-recovery",
    reason: "An earlier paid spend is still recovering even if the latest cast was free",
    refs: ["L" + paid.logLine.lineIndex, "paid:" + paid.timestamp, "continuous-since:" + since],
  };
}

// Latest paired removal lag in the 687-log 71319 sample. This only
// withholds denials. Never extend positive stock or reset a timer.
export function withinGrantWindow(ageMs: number, durationMs: number, removalLagMs: number) {
  return ageMs <= durationMs + removalLagMs;
}
