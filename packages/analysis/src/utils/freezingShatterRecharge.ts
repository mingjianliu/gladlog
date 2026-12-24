import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { spellEffectData } from "../data/spellEffectData";
import {
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionSecondsAt,
  landedHitRows,
} from "../data/talentScriptedCooldowns";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

const key = "1247798";
const glaciate = EVENT_COOLDOWN_REDUCTIONS[key]!;
const stackLoss = glaciate.triggerOwnAuraStacksLost!;
const freezing = stackLoss.auraIds[0]!;
const iceLance = "228598";
const shatter = "1246949";
const heartOfIce = "1247799";
const polishedFocus = "1261082";
const thermalVoid = "1247729";
export const freezingShatterRecovery = {
  key, spec: "64", target: glaciate.targets[0]!,
  relatedIds: [key, freezing, ...stackLoss.atOwnHitIds, heartOfIce, polishedFocus, thermalVoid],
} as const;

type Action = ICombatUnit["actionOut"][number];
type Hit = ReturnType<typeof landedHitRows>[number];
type Ordered = Pick<Action, "timestamp" | "logLine">;
const physicalRow = (r: Ordered) =>
  r.timestamp === r.logLine.timestamp && Number.isSafeInteger(r.logLine.lineIndex) && r.logLine.lineIndex! >= 0;
const order = (a: Ordered, b: Ordered) =>
  a.timestamp - b.timestamp || a.logLine.lineIndex! - b.logLine.lineIndex!;
const point = (row: Hit | Action) => row.destUnitId + "/" + row.timestamp;
const amount = (r: Action) => Number(r.logLine.parameters.at(-1));

export function indexFreezingShatterRecharge(
  unit: ICombatUnit, opening: ICombatUnit, start: number,
  units?: Record<string, ICombatUnit>,
) {
  const { spec } = freezingShatterRecovery;
  if (unit.id !== opening.id || String(unit.spec) !== spec || String(opening.spec) !== spec ||
      talentRankOf(opening, key) !== 1) return;
  const ownPlayerRow = (row: Hit | Action) =>
    row.srcUnitId === unit.id && row.destUnitId !== unit.id && row.destUnitId?.startsWith("Player-") &&
    row.timestamp > start + 1000;
  const auras = unit.actionOut.filter(r => r.spellId === freezing && ownPlayerRow(r)).sort(order);
  const impacts = [...unit.damageOut, ...(unit.missesOut ?? [])].filter(r =>
    stackLoss.atOwnHitIds.includes(r.spellId) && ownPlayerRow(r),
  ).sort(order);
  if (!auras.length || impacts.length < 2) return;
  const landed = new Set(landedHitRows(unit, stackLoss.atOwnHitIds));
  const duration = (spellEffectData[freezing]?.durationSeconds ?? 0) * 1000;
  // DB2 1250022 is four base stacks. Effects 1250250 and 1270706
  // each add one through label 5382. A measured double spend also
  // requires Thermal Void to be selected (71319 sc_mage.cpp).
  const ordinary = 4 + talentRankOf(opening, heartOfIce) + talentRankOf(opening, polishedFocus);
  const doubled = talentRankOf(opening, thermalVoid) === 1 ? 2 * ordinary : 0;

  function build(end: number, beforeLine?: number) {
    const inside = (r: Ordered) => r.timestamp <= end &&
      (beforeLine === undefined || r.logLine.lineIndex == null || r.logLine.lineIndex < beforeLine);
    const actionByPoint = new Map<string, Hit[]>();
    for (const impact of impacts.filter(inside)) {
      const k = point(impact);
      const rows = actionByPoint.get(k) ?? [];
      rows.push(impact);
      actionByPoint.set(k, rows);
    }
    const visible = auras.filter(inside);
    const ambiguous = new Set<string>();
    const drops = new Set<string>();
    for (const aura of visible) {
      const event = aura.logLine.event;
      if (event !== LogEvent.SPELL_AURA_REMOVED && event !== LogEvent.SPELL_AURA_REMOVED_DOSE) continue;
      const k = point(aura);
      if (drops.has(k)) ambiguous.add(k);
      drops.add(k);
    }
    const holderPrefix = (actor: ICombatUnit) => beforeLine === undefined ? actor :
      { id: actor.id, auraEvents: actor.auraEvents.filter(inside) };
    const holder = holderPrefix(unit);
    const lastDose = new Map<string, Action>();
    const result: RechargeEvidence[] = [];
    for (const loss of visible) {
      const targetId = loss.destUnitId;
      const event = loss.logLine.event;
      const prior = lastDose.get(targetId);
      const remaining = amount(loss);
      const dose = event === LogEvent.SPELL_AURA_APPLIED_DOSE || event === LogEvent.SPELL_AURA_REMOVED_DOSE;
      if (!physicalRow(loss) || (dose && (loss.logLine.parameters.at(-2) !== "DEBUFF" ||
          !Number.isSafeInteger(remaining) || remaining <= 0)) ||
          event === LogEvent.SPELL_AURA_APPLIED || event === LogEvent.SPELL_AURA_REMOVED) {
        lastDose.delete(targetId);
        continue;
      }
      if (!dose) continue;
      lastDose.set(targetId, loss);
      if (event !== LogEvent.SPELL_AURA_REMOVED_DOSE || !prior) continue;
      const t = loss.timestamp;
      const visibleAtMs = t + RESYNC_BATCH_SPAN_MS + 1;
      const spent = amount(prior) - remaining;
      if (visibleAtMs > end || (spent !== ordinary && (spent <= 0 || spent !== doubled)) ||
          t - prior.timestamp >= duration || order(prior, loss) >= 0 ||
          prior.logLine.lineIndex! >= loss.logLine.lineIndex! || ambiguous.has(point(loss))) continue;
      const [shatterHit, lanceHit, extra] = actionByPoint.get(point(loss)) ?? [];
      // Both combat-log effects follow the real drop for each target.
      // A reflected lance can still have a landed Shatter in that group.
      if (!shatterHit || !lanceHit || extra || shatterHit.spellId !== shatter || lanceHit.spellId !== iceLance ||
          !physicalRow(shatterHit) || !physicalRow(lanceHit) || !landed.has(shatterHit) || !landed.has(lanceHit) ||
          loss.logLine.lineIndex! >= shatterHit.logLine.lineIndex! || shatterHit.logLine.lineIndex! >= lanceHit.logLine.lineIndex!) continue;
      const target = units?.[targetId];
      if (isResyncBatchAt(holder, t) || (target && isResyncBatchAt(holderPrefix(target), t))) continue;
      result.push({
        kind: "talent", source: key, seconds: spent * eventReductionSecondsAt(glaciate, spec, t), atMs: t, visibleAtMs,
        lines: [prior.logLine.lineIndex!, loss.logLine.lineIndex!, shatterHit.logLine.lineIndex!, lanceHit.logLine.lineIndex!],
      });
    }
    return result;
  }
  const sequence = build(Infinity);
  return (end: number, beforeLine?: number) => beforeLine === undefined
    ? sequence.filter(row => row.visibleAtMs! <= end)
    : build(end, beforeLine);
}
