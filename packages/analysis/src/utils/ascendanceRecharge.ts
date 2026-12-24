import { CombatUnitPowerType, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { CAST_ROW_LAG_MAX_MS } from "./castRowLag";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";

export const ascendanceRecovery = {
  target: "51505", spec: "262", key: "114050",
  relatedIds: ["1219480", "77762", "443454", "378081", "336065"],
  via: "cast-aura", effect: "refund",
} as const;

type Cast = ICombatUnit["spellCastEvents"][number];
type Row = Pick<Cast, "timestamp" | "logLine">;

// SimC 6c33301, sc_shaman.cpp:10256–10280 and cooldown.hpp:63.
// Manual entry estimates ONE charge, retaining progress. Neither the
// automatic 285452 volley nor expiration establishes another return.
// Only the audit inventory consumes this estimate. It cannot time a press.
export function indexAscendanceRecharge(
  unit: ICombatUnit, opening: ICombatUnit, casts: readonly Cast[], start: number,
) {
  const { spec, target, key, relatedIds } = ascendanceRecovery;
  const owner = unit.id;
  if (opening.id !== owner || String(unit.spec) !== spec || opening.spec !== unit.spec) return;
  const manual = casts.filter(c => c.spellId === key && c.srcUnitId === owner);
  if (!manual.length) return;
  const [form] = relatedIds;
  const buffs = unit.auraEvents.filter(a => a.destUnitId === owner &&
    relatedIds.some(id => a.spellId === id));
  const starts = (unit.castStartEvents ?? []).filter(c => c.srcUnitId === owner && c.spellId === target);
  const uses = casts.filter(c => c.srcUnitId === owner && c.spellId === target);
  const span = RESYNC_BATCH_SPAN_MS;
  return (end: number, beforeLine?: number): RechargeEvidence[] => {
    const visible = (r: Row) => r.logLine.timestamp >= start && r.logLine.timestamp <= end &&
      (beforeLine === undefined || r.logLine.lineIndex == null || r.logLine.lineIndex < beforeLine);
    const valid = (r: Row) => r.timestamp === r.logLine.timestamp &&
      Number.isSafeInteger(r.logLine.lineIndex) && r.logLine.lineIndex! >= 0;
    const presses = manual.filter(visible);
    const seen = buffs.filter(visible);
    const gains = seen.filter(a => a.spellId === form);
    const gain = gains[0];
    const press = presses[0];
    // First activation only. An earlier passive activation or a restated
    // phase has no unambiguous opening edge in this prefix.
    if (!press || !gain || !valid(gain) || !valid(press) ||
        gain.logLine.event !== LogEvent.SPELL_AURA_APPLIED || gain.auraType !== "BUFF" ||
        gain.srcUnitId !== owner || press.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        press.powerCosts?.length !== 1 || press.powerCosts[0]!.type !== CombatUnitPowerType.Maelstrom ||
        press.powerCosts[0]!.cost !== 0 || gain.timestamp <= start + 1000) return [];
    const t = press.timestamp;
    const from = gain.timestamp - span, to = t + span;
    if (t < gain.timestamp || t - gain.timestamp > span ||
        gain.logLine.lineIndex! >= press.logLine.lineIndex! || end <= to ||
        presses.some(c => c !== press && c.timestamp <= to) ||
        unit.deathRecords?.some(d => d.timestamp >= from && d.timestamp <= to &&
          (beforeLine === undefined || d.lineIndex == null || d.lineIndex < beforeLine))) return [];
    const holder = beforeLine === undefined ? unit : { id: owner, auraEvents: unit.auraEvents.filter(visible) };
    if (isResyncBatchAt(holder, gain.timestamp) || isResyncBatchAt(holder, t)) return [];
    const active = new Set<string>();
    for (const a of seen) {
      if (a.timestamp > to || a === gain) continue;
      if (!valid(a) || a.timestamp >= from || a.srcUnitId !== owner) return [];
      if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) active.delete(a.spellId);
      else active.add(a.spellId);
    }
    if (active.size) return [];

    const past = uses.filter(c => visible(c) && c.timestamp <= to);
    const last = past.at(-1);
    const cost = last?.powerCosts?.[0];
    if (!last || !valid(last) || last.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        last.timestamp >= gain.timestamp - CAST_ROW_LAG_MAX_MS ||
        last.logLine.lineIndex! >= gain.logLine.lineIndex! ||
        last.powerCosts?.length !== 1 || !cost || cost.type !== CombatUnitPowerType.Mana || !(cost.cost > 0) ||
        past.some(c => !valid(c) || c.timestamp > last.timestamp) ||
        starts.some(b => visible(b) && b.timestamp <= to &&
          (!valid(b) || b.timestamp > last.timestamp || b.logLine.lineIndex! >= last.logLine.lineIndex!))) return [];
    return [{
      kind: ascendanceRecovery.effect, source: key, atMs: t, visibleAtMs: to + 1,
      lines: [last.logLine.lineIndex!, gain.logLine.lineIndex!, press.logLine.lineIndex!],
      rawPrefix: true, estimateOnly: true,
    }];
  };
}
