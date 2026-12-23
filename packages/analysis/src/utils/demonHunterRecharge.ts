import { CombatUnitClass, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import { EVENT_COOLDOWN_REDUCTIONS, eventReductionOwner } from "../data/talentScriptedCooldowns";
import { foldSamePressRows, isNoPlayerPressRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

const WAKE = "1259431";
const HUNT = "1246167";
type Cast = ICombatUnit["spellCastEvents"][number];

export const demonHunterCastRecoveries = ([
  // Collapsing Star returns one Hunt charge. Active Havoc Metamorphosis
  // restores all charges of the Immolation Aura family.
  { spec: "1480", legacy: "452415", kind: "refund" },
  { spec: "577", legacy: "452409:havoc", kind: "reset" },
] as const).map(config => {
  const rule = EVENT_COOLDOWN_REDUCTIONS[config.legacy]!;
  return { ...config, rule, owner: eventReductionOwner(config.legacy, rule) };
});

export function indexDemonHunterRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: readonly Cast[],
  start: number,
  canonical: (id: string) => string,
  id: string,
) {
  if (unit.class !== CombatUnitClass.DemonHunter || id !== canonical(id)) return;
  const config = demonHunterCastRecoveries.find(c =>
    c.spec === String(opening.spec) && c.spec === String(unit.spec) &&
    c.rule.targets.some(target => canonical(target) === id) &&
    talentRankOf(opening, c.owner) > 0,
  );
  if (!config) return;
  // The older Predator's Wake had an independent timer.
  if (config.kind === "refund" && canonical(WAKE) !== HUNT) return;
  if (config.kind === "reset" && SHARED_CHARGE_CATEGORY[id] !== "1676") return;
  const presses = casts.filter(row =>
    config.rule.triggerCastIds.includes(row.spellId) && row.srcUnitId === unit.id &&
    row.logLine.event === LogEvent.SPELL_CAST_SUCCESS && row.timestamp > start + 1000 &&
    row.timestamp === row.logLine.timestamp && Number.isSafeInteger(row.logLine.lineIndex),
  );
  if (!presses.length) return;
  return (end: number, beforeLine?: number): RechargeEvidence[] => {
    const visibleCasts = beforeLine === undefined ? casts :
      casts.filter(row => Number.isSafeInteger(row.logLine.lineIndex) && row.logLine.lineIndex! < beforeLine);
    const auras = beforeLine === undefined ? unit.auraEvents :
      unit.auraEvents.filter(row => row.timestamp <= end && Number.isSafeInteger(row.logLine.lineIndex) &&
        row.logLine.lineIndex! < beforeLine);
    const holder = { id: unit.id, auraEvents: auras };
    const visible = presses.filter(row => row.timestamp + RESYNC_BATCH_SPAN_MS < end &&
      (beforeLine === undefined || row.logLine.lineIndex! < beforeLine) &&
      !isNoPlayerPressRow(row, visibleCasts) && !isResyncBatchAt(holder, row.timestamp));
    return foldSamePressRows(visible).map(row => ({
      kind: config.kind,
      source: config.owner,
      atMs: row.timestamp,
      visibleAtMs: row.timestamp + RESYNC_BATCH_SPAN_MS + 1,
      lines: [row.logLine.lineIndex!],
    }));
  };
}
