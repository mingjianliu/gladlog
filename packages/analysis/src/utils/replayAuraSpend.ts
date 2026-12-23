import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { RecoveryRule } from "../data/replayRechargeRules";
import { spellEffectData } from "../data/spellEffectData";
import { consumedBuffPressMs } from "../data/talentScriptedCooldowns";
import { isAutomaticCastRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";

type Cast = ICombatUnit["spellCastEvents"][number];
type Aura = ICombatUnit["auraEvents"][number];
const valid = (r: Aura | Cast) => r.logLine.lineIndex != null && r.timestamp === r.logLine.timestamp;
const before = (a: Aura | Cast, b: Aura | Cast) =>
  a.timestamp <= b.timestamp && a.logLine.lineIndex! < b.logLine.lineIndex!;

function stacksBefore(row: Aura) {
  switch (row.logLine.event) {
    case LogEvent.SPELL_AURA_APPLIED:
      return 1;
    case LogEvent.SPELL_AURA_APPLIED_DOSE:
    case LogEvent.SPELL_AURA_REMOVED_DOSE:
      return row.amount;
  }
}

export function auraSpendEvidence(unit: ICombatUnit, casts: Cast[], rule: RecoveryRule, start: number): RechargeEvidence[] {
  const s = rule.spend;
  if (!s) return [];
  const duration = (spellEffectData[s.aura]?.durationSeconds ?? 0) * 1000;
  if (duration <= s.withinMs) return [];
  const rows = unit.auraEvents.filter(a => a.spellId === s.aura && a.destUnitId === unit.id);
  const owns = (a: Aura) => a.srcUnitId === unit.id && a.auraType === "BUFF" && valid(a);
  const carrier = { id: unit.id, spellCastEvents: casts, auraEvents: rows.filter(owns) };
  const presses = new Set(rule.triggers.flatMap(id =>
    consumedBuffPressMs(carrier, id, { auraId: s.aura, withinMs: s.withinMs })));
  if (!presses.size) return [];
  const family = casts.filter(c => c.srcUnitId === unit.id && rule.triggers.includes(c.spellId) &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  const credits: RechargeEvidence[] = [];
  const usedPressLines = new Set<number>();
  let live: Aura | undefined;
  let ambiguous = false;
  for (const [i, row] of rows.entries()) {
    if (!owns(row) || isResyncBatchAt(unit, row.timestamp)) {
      ambiguous ||= live !== undefined;
      live = undefined;
      continue;
    }
    const event = row.logLine.event;
    if (event === LogEvent.SPELL_AURA_APPLIED) {
      ambiguous ||= live !== undefined;
      live = ambiguous ? undefined : row;
      continue;
    }
    if (event === LogEvent.SPELL_AURA_REFRESH) {
      live = live && before(live, row) ? row : undefined;
      continue;
    }
    const open = live;
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      live = undefined;
      ambiguous = false;
    }
    if (event !== LogEvent.SPELL_AURA_REMOVED && event !== LogEvent.SPELL_AURA_REMOVED_DOSE) continue;
    if (!open || !before(open, row) || open.timestamp <= start + 1000 ||
        row.timestamp - open.timestamp >= duration - s.withinMs) continue;
    const prior = rows[i - 1];
    if (!prior || !owns(prior) || !before(prior, row)) continue;
    const last = s.stacked ? stacksBefore(prior) : 1;
    const left = event === LogEvent.SPELL_AURA_REMOVED ? 0 : row.amount;
    if (last === undefined || left === undefined || !Number.isSafeInteger(left) || left < 0 ||
        last !== left + 1 || (!s.stacked && event !== LogEvent.SPELL_AURA_REMOVED)) continue;

    const receivedByDrop = (r: { timestamp: number; lineIndex?: number }) =>
      r.timestamp < row.timestamp || (r.timestamp === row.timestamp &&
        (r.lineIndex == null || r.lineIndex <= row.logLine.lineIndex!));
    const [press, other] = family.filter(c =>
      receivedByDrop(c.logLine) && c.timestamp >= row.timestamp - s.withinMs);
    if (!press || other || !valid(press) || !presses.has(press.timestamp) ||
        !before(open, press) || !before(prior, press) || !before(press, row) ||
        isAutomaticCastRow(press) || isResyncBatchAt(unit, press.timestamp) ||
        usedPressLines.has(press.logLine.lineIndex!)) continue;
    const cost = press.powerCosts?.filter(c => c.type === s.price.type);
    if (cost?.length !== 1 || cost[0]?.cost !== s.price.cost ||
        unit.deathRecords?.some(d => d.timestamp >= open.timestamp && receivedByDrop(d)) ||
        unit.actionIn.some(e => e.extraSpellId === s.aura && e.timestamp >= press.timestamp &&
          receivedByDrop(e.logLine) &&
          (e.logLine.event === LogEvent.SPELL_DISPEL || e.logLine.event === LogEvent.SPELL_STOLEN))) continue;

    usedPressLines.add(press.logLine.lineIndex!);
    credits.push({
      kind: rule.kind, source: rule.source, seconds: rule.seconds, atMs: press.timestamp,
      visibleAtMs: row.timestamp + RESYNC_BATCH_SPAN_MS + 1, rawPrefix: true,
      lines: [...new Set([open, prior, press, row].map(e => e.logLine.lineIndex!))],
    });
  }
  return credits;
}
