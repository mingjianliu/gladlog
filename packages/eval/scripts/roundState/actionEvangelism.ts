import { radianceTrigger } from "@gladlog/analysis/src/utils/castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS as lag, CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import {
  CombatUnitPowerType,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

const grant = "472433";
export const RADIANCE = "194509";

// 12.1.7: 1199858 applies -100% cast time. 1190560 grants two
// uses, SpellMisc 765251 -> Duration 21 (-1), no PvP duration override.
// Only a matched free companion can be excluded from the spend count.
// The second instant needs a separate remaining-dose observation.
export function evangelismInstant(u: ICombatUnit, ms: number, since: number | null) {
  if (u.spec !== CombatUnitSpec.Priest_Discipline || since === null || !u.castStartEvents)
    return;
  const auras = u.auraEvents.filter((a) =>
    a.spellId === grant && a.srcUnitId === u.id && a.destUnitId === u.id &&
    a.timestamp >= since && a.timestamp <= ms,
  ).sort((a, b) => a.timestamp - b.timestamp);
  const opening = auras.filter((a) =>
    a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
    (a.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE && a.amount === 2),
  ).at(-1);
  if (
    !opening || opening.auraType !== "BUFF" || ms - opening.timestamp <= lag ||
    opening.logLine.lineIndex == null || isResyncBatchAt(u, opening.timestamp)
  ) return;
  const at = opening.timestamp;
  const changes = auras.filter((a) => a !== opening && a.timestamp >= at);
  const prefix = u.spellCastEvents.filter((r) =>
    r.srcUnitId === u.id && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    r.timestamp >= since && r.timestamp < ms &&
    (r.spellId === grant || r.spellId === RADIANCE),
  ).sort((a, b) => a.timestamp - b.timestamp);
  const batch = prefix.filter((r) => r.timestamp >= at - lag);
  const triggers = batch.filter((r) => r.spellId === grant);
  const casts = batch.filter((r) => r.spellId === RADIANCE);
  const trigger = triggers[0];
  const free = casts[0];
  if (
    !trigger || triggers.length !== 1 || !free || casts.length > 2 ||
    Math.abs(trigger.timestamp - at) > lag || ms - trigger.timestamp <= lag ||
    radianceTrigger(free, prefix) !== trigger ||
    free.logLine.lineIndex! >= trigger.logLine.lineIndex!
  ) return;
  const paid = casts[1];
  const starts = u.castStartEvents.filter((r) =>
    r.spellId === RADIANCE && r.srcUnitId === u.id &&
    r.timestamp >= at - lag && r.timestamp < ms,
  );
  const refs = [
    "DB2:SpellEffect/1199858", "DB2:SpellEffect/1190560",
    "DB2:SpellDuration/21", "continuous-since:" + since,
    ...[opening, trigger, free].map((r) => "L" + r.logLine.lineIndex),
  ];
  // Even an instant companion may write START immediately before
  // SUCCESS. Match only that own, ordered row once. An unmatched start
  // could be a separate manual Radiance and cannot be spent for free.
  const linked = starts.filter((r) =>
    r.logLine.lineIndex != null && r.logLine.lineIndex < free.logLine.lineIndex! &&
    r.timestamp <= free.timestamp && free.timestamp - r.timestamp <= CAST_ROW_LAG_MAX_MS,
  );
  if (linked.length > 1) return;
  if (linked[0]) refs.push("L" + linked[0].logLine.lineIndex);
  const manual = starts.filter((r) => r !== linked[0]);
  if (!paid) return !changes.length && !manual.length ? refs : undefined;
  const dose = changes[0];
  if (
    !dose || changes.length !== 1 ||
    dose.logLine.event !== LogEvent.SPELL_AURA_REMOVED_DOSE || dose.amount !== 1 ||
    dose.logLine.lineIndex == null || paid.logLine.lineIndex == null ||
    paid.timestamp - trigger.timestamp <= lag || ms - paid.timestamp <= lag ||
    ms - dose.timestamp <= lag || Math.abs(paid.timestamp - dose.timestamp) > CAST_ROW_LAG_MAX_MS ||
    !paid.powerCosts?.some((p) => p.type === CombatUnitPowerType.Mana && p.cost > 0) ||
    isResyncBatchAt(u, dose.timestamp) || manual.length > 1 ||
    manual.some((r) => r.timestamp > paid.timestamp || paid.timestamp - r.timestamp > CAST_ROW_LAG_MAX_MS)
  ) return;
  return [...refs, "L" + paid.logLine.lineIndex, "L" + dose.logLine.lineIndex, "remaining-dose:1"];
}
