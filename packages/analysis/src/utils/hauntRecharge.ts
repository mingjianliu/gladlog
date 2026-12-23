import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { spellEffectData } from "../data/spellEffectData";
import { isAutomaticCastRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { auraRanItsLength, deathStripOf } from "./unitDeath";

export const HAUNT_RECHARGE_ID = "48181";

type Cast = ICombatUnit["spellCastEvents"][number];
type Aura = ICombatUnit["auraEvents"][number];

const rawOrdered = (a: Cast | Aura, b: Cast | Aura) =>
  a.timestamp <= b.timestamp && a.logLine.lineIndex! < b.logLine.lineIndex!;
const located = (row: Cast | Aura) =>
  row.timestamp === row.logLine.timestamp && Number.isSafeInteger(row.logLine.lineIndex);

/** 71319 Haunt's reset requires the debuff on the exact target at death.
 * Consume no credit from an earlier life or a different target's demise. */
export function indexHauntRecharge(
  unit: ICombatUnit,
  casts: readonly Cast[],
  units: Record<string, ICombatUnit> | undefined,
  start: number,
) {
  const duration = spellEffectData[HAUNT_RECHARGE_ID]?.durationSeconds;
  if (unit.spec !== "265" || !units || !duration || duration <= 0) return;
  const presses = casts.filter((c) =>
    c.spellId === HAUNT_RECHARGE_ID && c.srcUnitId === unit.id &&
    c.timestamp > start + 1000 && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    located(c) && !isAutomaticCastRow(c),
  );
  if (!presses.length) return;
  const index = presses.flatMap((press): RechargeEvidence[] => {
    const target = units[press.destUnitId];
    if (!target?.info || target.id === unit.id) return [];
    const death = [...target.deathRecords].sort((a, b) => a.timestamp - b.timestamp)[0];
    // The parser associates deathRecords with the victim before stripping
    // GUIDs from the parameters. An intact destination must still agree.
    if (!death || death.event !== LogEvent.UNIT_DIED ||
        (death.parameters[4] && death.parameters[4] !== target.id) ||
        !Number.isSafeInteger(death.lineIndex) ||
        death.timestamp <= press.timestamp || death.lineIndex! <= press.logLine.lineIndex!)
      return [];
    if (presses.some((other) => other !== press &&
        other.logLine.lineIndex! >= press.logLine.lineIndex! &&
        other.logLine.lineIndex! < death.lineIndex!))
      return [];

    // Only rows already visible at the death can corroborate the strip.
    const prefix = target.auraEvents.filter((a) => a.timestamp <= death.timestamp &&
      (a.logLine.lineIndex ?? Infinity) < death.lineIndex!);
    const holder = { id: target.id, auraEvents: prefix };
    const own = prefix.filter((a) =>
      a.spellId === HAUNT_RECHARGE_ID && a.srcUnitId === unit.id &&
      a.destUnitId === target.id && a.auraType === "DEBUFF" && rawOrdered(press, a) &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        a.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED),
    ).sort((a, b) => a.logLine.lineIndex! - b.logLine.lineIndex!);
    const [gain, drop] = own;
    if (own.length !== 2 || !gain || !drop || !located(gain) || !located(drop) ||
        gain.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        drop.logLine.event !== LogEvent.SPELL_AURA_REMOVED || !rawOrdered(gain, drop) ||
        death.timestamp - gain.timestamp <= RESYNC_BATCH_SPAN_MS ||
        death.timestamp >= gain.timestamp + duration * 1000 ||
        isResyncBatchAt(holder, gain.timestamp) ||
        auraRanItsLength(drop.timestamp, gain.timestamp + duration * 1000) ||
        !deathStripOf(holder, [{ fromMs: death.timestamp, deathMs: death.timestamp }], drop.timestamp))
      return [];
    if (target.actionIn.some((a) =>
      a.destUnitId === target.id && a.extraSpellId === HAUNT_RECHARGE_ID &&
      (a.logLine.event === LogEvent.SPELL_DISPEL || a.logLine.event === LogEvent.SPELL_STOLEN) &&
      a.timestamp >= gain.timestamp && a.timestamp <= death.timestamp &&
      (a.logLine.lineIndex ?? -Infinity) < death.lineIndex!,
    )) return [];

    return [{
      kind: "reset",
      source: HAUNT_RECHARGE_ID,
      atMs: death.timestamp,
      lines: [press.logLine.lineIndex!, gain.logLine.lineIndex!, drop.logLine.lineIndex!, death.lineIndex!],
    }];
  });
  return (end: number, beforeLine?: number) => index.filter((e) =>
    e.atMs <= end && (beforeLine === undefined || e.lines.at(-1)! < beforeLine));
}
