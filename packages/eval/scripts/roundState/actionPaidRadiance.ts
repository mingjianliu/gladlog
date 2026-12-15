import { effectiveCooldownSeconds } from "@gladlog/analysis/src/data/spellEffectData";
import { radianceTrigger } from "@gladlog/analysis/src/utils/castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import {
  CD_INSTANT_SLACK_S,
  chargeStateAt,
  cooldownMayReturnEarlyFor,
  unitCooldownOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import { isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { CD_TALENT_MODIFIERS } from "@gladlog/analysis/src/utils/talentModifiers";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import {
  choiceSelectionResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import {
  type AtomicArenaCombat,
  CombatUnitPowerType,
  type ICombatUnit,
  type ISpellEvent,
} from "@gladlog/parser-compat";

import { openingSide } from "./actionOpening";

export const RADIANCE_MIXED_FLOOR_MS = 14000;

// Require consistency with every earlier real use. A missing refund or
// unexpected grant invalidates this model for the rest of the round.
export function bankStillWaiting(
  timesMs: number[],
  atMs: number,
  floorMs: number,
  capacity: 1 | 2 = 2,
) {
  if (timesMs.length < capacity || !Number.isFinite(floorMs) || floorMs <= 0)
    return false;
  const times: number[] = [];
  for (const t of timesMs) {
    if (
      !Number.isFinite(t) ||
      t < 0 ||
      t >= atMs ||
      (times.length && t - times.at(-1)! * 1000 < 750) ||
      chargeStateAt(times, floorMs / 1000, capacity, t / 1000).charges === 0
    )
      return false;
    times.push(t / 1000);
  }
  const s = chargeStateAt(times, floorMs / 1000, capacity, atMs / 1000);
  return s.charges === 0 && s.nextRecharge > atMs / 1000 + CD_INSTANT_SLACK_S;
}

// Called only for a fully resolved Discipline player with a clean opening and
// a prior exact spend matching the live replay. The mixed-loadout floor is a
// second shorter than Bright Pupil's discounted DB2 recharge. Keep that full
// margin plus the normal query slack; do not infer the talent from recasts.
export function paidRadianceQueue(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  ms: number,
  eligible: readonly ISpellEvent[],
  prefix: ISpellEvent[],
) {
  const id = "194509",
    spec = Number(u.spec),
    start = combat.startTime;
  const side = openingSide(combat, u, ms);
  const price = unitCooldownOf(u, id),
    base = effectiveCooldownSeconds(id);
  const mods = CD_TALENT_MODIFIERS[id];
  const reduction = mods?.find((m) => m.effect === "reduce_cd");
  const extra = mods?.find((m) => m.effect === "extra_charge");
  const nodes = talentsOf(u);
  if (
    !side ||
    !price?.talentsKnown ||
    !base ||
    price.cooldownSeconds !== base ||
    !nodes ||
    mods?.length !== 2 ||
    !reduction ||
    !extra ||
    reduction.isConditional ||
    extra.isConditional ||
    !choiceSelectionResolved(spec, nodes, reduction.talentSpellId) ||
    talentOwnershipFromTables(u, reduction.talentSpellId) !== "no" ||
    talentOwnershipFromTables(u, id) !== "yes" ||
    (price.charges !== 1 && price.charges !== 2) ||
    talentOwnershipFromTables(u, extra.talentSpellId) !==
      (price.charges === 2 ? "yes" : "no") ||
    cooldownMayReturnEarlyFor(u, id)
  )
    return;
  const floor = RADIANCE_MIXED_FLOOR_MS + 1000 * reduction.value;
  if (base * 1000 - floor < 2 * CD_INSTANT_SLACK_S * 1000) return;
  const refs = [
    "roster-relative-line:" + side.row,
    "loadout:" + u.id,
    "capacity:" + price.charges,
    "timer-ms:" + base * 1000,
    "empirical-clock:" + floor + "ms",
  ];
  const times: number[] = [];
  for (const row of eligible) {
    const target = combat.units[row.destUnitId];
    const at = row.timestamp;
    if (
      row.spellId !== id ||
      !target ||
      openingSide(combat, target, ms)?.side !== side.side ||
      row.logLine.lineIndex == null ||
      at <= start + 1000 ||
      ms - at <= AURA_BEFORE_CAST_ROW_MAX_MS ||
      isResyncBatchAt(u, at)
    )
      return;
    const trigger = radianceTrigger(row, prefix);
    if (trigger) {
      refs.push(
        "free-pair:" + row.logLine.lineIndex + "/" + trigger.logLine.lineIndex,
      );
      continue;
    }
    if (
      !row.powerCosts?.some(
        (c) => c.type === CombatUnitPowerType.Mana && c.cost > 0,
      ) ||
      isNoPlayerPressRow(row, prefix) ||
      prefix.some(
        (e) =>
          e.spellId === "472433" &&
          Math.abs(e.timestamp - at) <= AURA_BEFORE_CAST_ROW_MAX_MS,
      )
    )
      return;
    times.push(at - start);
    refs.push("L" + row.logLine.lineIndex);
  }
  if (bankStillWaiting(times, ms - start, floor, price.charges)) return refs;
}
