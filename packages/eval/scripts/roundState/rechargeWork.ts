// Offline sensitivity estimate. Never returns a button verdict or a future event.
import {
  hasteRatingOf,
  passiveHasteFactorOf,
  ratingHasteFactorOf,
} from "@gladlog/analysis/src/data/hasteRating";
import { isHasteScaledCooldown } from "@gladlog/analysis/src/data/hasteScaledCooldowns";
import sources from "@gladlog/analysis/src/data/rechargeSources.json";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { unitCooldownOf, unitHoldsScriptedTalent } from "@gladlog/analysis/src/utils/cooldowns";
import { type Boost, percentageWindows, rechargeWork } from "@gladlog/analysis/src/utils/rechargeHaste";
import type { RechargeTrace } from "@gladlog/analysis/src/utils/replayCooldown";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { talentRankOf } from "@gladlog/analysis/src/utils/talentOwnership";
import { type AtomicArenaCombat, type ICombatUnit } from "@gladlog/parser-compat";

import { compressedSpendEvidence } from "./actionGcd";
import { uniqueOpeningRoster } from "./actionOpening";
import { ratingDeltaPct, ratingWindows, runeRating } from "./ratingWindows";
export { rechargeWork };
const effect = (spell: string, row: string, aura: number, pct: number) =>
  inventory._meta.build === "12.1.7.71319" &&
  inventory.rows.find(
    (r) =>
      r.spellId === spell &&
      r.rowId === row &&
      r.effect === 6 &&
      r.aura === aura &&
      r.basePoints === pct &&
      r.pvpMultiplier === 1 &&
      r.masks.every((m) => m === 0),
  );
const dark = effect("1250835", "1255095", 193, 3);
// Build 71319: effect 1027700 modifies label 1946 (390692 effect 1027701,
// aura 193, base zero). TraitDefinition 108702 curve 59069 scales by rank.
const borrowed = effect("390691", "1027700", 219, 5);
const infusion = effect("10060", "4249", 193, 20);

// Track outstanding work, not time since the last press. A second
// spend adds work behind the first. Never bank idle time.
export function cycleWork(
  spends: number[],
  end: number,
  duration: number,
  capacity: number,
  boosts: Boost[],
) {
  if (!spends.length || !Number.isInteger(capacity) || capacity < 1) return;
  let debt = 0;
  const segments = [];
  for (const [i, t] of spends.entries()) {
    if (debt > (capacity - 1) * duration + 1e-6) return;
    const part = rechargeWork(t, spends[i + 1] ?? end, duration, boosts);
    if (!part) return;
    segments.push(...part.segments);
    debt = Math.max(0, debt + duration - part.segments.reduce((s, v) => s + (v.to - v.from) * v.factor, 0));
  }
  return { segments, remainingWorkMs: Math.max(0, Math.ceil(debt - (capacity - 1) * duration)) };
}

function cycle(trace: RechargeTrace) {
  if (trace.capacity === 1) return trace.spendsMs.slice(-1);
  // Only start at a witnessed spend from full, without idle credit.
  const from = trace.history?.filter((e) => e.kind === "spend" && e.charges === trace.capacity - 1).at(-1);
  if (
    !from ||
    from.nextSeconds == null ||
    Math.abs(from.nextSeconds - from.atSeconds - trace.recoverySeconds) > 0.001
  )
    return;
  const t = trace.startMs + Math.round(from.atSeconds * 1000);
  if (trace.history.some((e) => e.kind === "reanchor" && e.atSeconds >= from.atSeconds)) return;
  const i = trace.spendsMs.indexOf(t);
  if (i >= 0) return trace.spendsMs.slice(i);
}

export function dynamicWork(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  trace: RechargeTrace,
  since: number | null,
) {
  // Replay already applied these events. Reprice only pure percentage
  // histories for the optional rating scenarios, never mix paid and free.
  if (trace.adjustments?.some((e) => e.kind !== "haste")) return;
  const spends = cycle(trace);
  const start = spends?.[0],
    end = trace.atMs;
  if (
    !spends ||
    sources.build !== inventory._meta.build ||
    !isHasteScaledCooldown(trace.id, unit.spec) ||
    inventory._meta.build !== "12.1.7.71319" ||
    start == null ||
    since == null ||
    since > start ||
    // Same opening exclusion as sharedSpend. A relog may replay multiple
    // successful buttons in the first few hundred milliseconds.
    start <= combat.startTime + 1000 ||
    end > combat.endTime ||
    end - start <= RESYNC_BATCH_SPAN_MS ||
    trace.pending ||
    trace.clockUncertain ||
    (trace.capacity === 1 && trace.spendsMs.at(-2) === start) ||
    trace.resetsMs.some((t) => t >= start) ||
    trace.credits.some((c) => c.atMs >= start) ||
    spends.some((t) => end - t <= RESYNC_BATCH_SPAN_MS || isResyncBatchAt(unit, t))
  )
    return;
  const compressed = compressedSpendEvidence(unit, combat.startTime);
  if (spends.some((t) => compressed(t, end))) return;
  const price = unitCooldownOf(unit, trace.id);
  const baseRating = hasteRatingOf(unit);
  const rating = ratingHasteFactorOf(unit);
  const roster = uniqueOpeningRoster(combat, unit, end);
  if (
    !roster ||
    roster.info.specId !== Number(unit.spec) ||
    roster.info.statValues.length !== 22 ||
    !roster.info.statValues.every((v, i) => v === unit.info?.statValues?.[i]) ||
    rating === undefined ||
    baseRating === undefined ||
    price?.charges !== trace.capacity ||
    !price?.talentsKnown ||
    (price.hasteFactor ?? 1) !== rating * passiveHasteFactorOf((id) => unitHoldsScriptedTalent(unit, id)) ||
    price.cooldownSeconds !== trace.recoverySeconds
  )
    return;
  const talents = roster.info.talents;
  function rank(node: number, entry: number, spell: string) {
    const picks = talents.filter((t) => t[0] === node);
    return picks.length === 1 && picks[0][1] === entry && picks[0][2] === talentRankOf(unit, spell)
      ? picks[0][2]
      : 0;
  }
  if (
    !dark ||
    dark.activation !== "passive" ||
    dark.misc0 !== 0 ||
    !borrowed ||
    borrowed.activation !== "passive" ||
    !borrowed.targets.some((t) => t.spellId === "390692") ||
    !infusion ||
    infusion.activation !== "whileAura" ||
    infusion.misc0 !== 126
  )
    return;
  const windowsPct = percentageWindows(
    unit,
    since,
    start,
    end,
    rank(109020, 134859, dark.spellId),
    rank(82572, 103697, "390691"),
  );
  if (!windowsPct) return;
  const { boosts, unpricedAuraRows } = windowsPct;
  const duration = trace.recoverySeconds * 1000;
  const estimate = cycleWork(spends, end, duration, trace.capacity, boosts);
  if (!estimate) return;
  const windows = ratingWindows(unit, since, start, end);
  const ratingScenarios = windows?.length
    ? [runeRating, runeRating * 1.2].map((perStack) => {
        const bonus = windows.map((w) => ({
          ...w,
          pct: ratingDeltaPct(baseRating, w.lines.length * perStack),
        }));
        return {
          perStack,
          bonus,
          estimate: cycleWork(spends, end, duration, trace.capacity, [...boosts, ...bonus]),
        };
      })
    : undefined;
  if (boosts.length || ratingScenarios || !windows || unpricedAuraRows.length)
    return {
      basis: "estimated-work" as const,
      rosterRow: roster.row,
      duration,
      boosts,
      spends,
      ...estimate,
      unpricedAuraRows,
      ratingScenarios,
      ratingAmbiguous: windows === undefined,
    };
}
