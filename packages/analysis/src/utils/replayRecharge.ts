import { type AtomicArenaCombat, CombatUnitPowerType, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { setPiecesWorn } from "../data/classSetBonuses";
import { ratingHasteFactorOf } from "../data/hasteRating";
import { isHasteScaledCooldown } from "../data/hasteScaledCooldowns";
import { OVERRIDE_VARIANTS_GENERATED } from "../data/overrideVariantsGenerated";
import {
  ashenRule,
  autoStrike,
  grants,
  type RecoveryRule,
  recoveryRules,
  replayBuildMatches,
  setRules,
} from "../data/replayRechargeRules";
import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import { spellEffectData } from "../data/spellEffectData";
import { manaCostForCast } from "../data/spellManaCost";
import {
  consumedBuffPressCooldownFor,
  consumedBuffPressMs,
  EVENT_COOLDOWN_REDUCTIONS,
  eventTriggersFor,
  type IEventTrigger,
  landedHitRows,
  powerSpendTriggers,
  STACKED_RATE_CARRIERS,
  TIME_SPIRAL_FREE_PRESSES,
  timeSpiralFreePressMs,
} from "../data/talentScriptedCooldowns";
import { ascendanceRecovery, indexAscendanceRecharge } from "./ascendanceRecharge";
import { automaticStrikeOrigin } from "./automaticStrike";
import { indexBrewmasterRecharge } from "./brewmasterRecharge";
import { castBarOutcomesOf } from "./castBarOutcomes";
import { empowerSpans, rowIsPressEndingCast } from "./castCommitSpans";
import { type ChargeEvent, chargeHistoryAt, conditionalCooldownsOf, sharesChargePool } from "./cooldowns";
import { indexDemonHunterReceiptRecharge } from "./demonHunterReceiptRecharge";
import { indexDemonHunterRecharge } from "./demonHunterRecharge";
import { devourerRecovery, indexDevourerRecharge } from "./devourerRecharge";
import { freezingShatterRecovery, indexFreezingShatterRecharge } from "./freezingShatterRecharge";
import { hardControlCut } from "./hardControlCut";
import { HAUNT_RECHARGE_ID, indexHauntRecharge } from "./hauntRecharge";
import { indexSerenityRecharge } from "./holyWordRechargeReplay";
import { indexTempo, tempoRule } from "./maelstromRecharge";
import { uniqueOpeningRoster } from "./openingHistory";
import { isAutomaticCastRow } from "./pressRow";
import { indexPyrocosmRecharge, pyrocosmRecharge } from "./pyrocosmRecharge";
import type { CastFailedEvent } from "./rawStreams";
import { type Boost, percentageWindows, rechargeWork } from "./rechargeHaste";
import { auraSpendEvidence } from "./replayAuraSpend";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { indexSentinelRecharge, sentinelRecovery } from "./sentinelRecharge";
import { indexSplinterRecharge } from "./splinterRecharge";
import { indexSurge } from "./surgeRecharge";
import { talentRankOf } from "./talentOwnership";
import { indexThunderlordRecharge, thunderlordRecovery } from "./thunderlordRecharge";
import { indexWaivers } from "./waivedRecharge";
import { indexWarriorRecharge } from "./warriorRecharge";
export type RechargeEvidence = {
  kind: "unreleased" | "waiver" | "automatic" | "grant" | "tea" | "set" | "haste" | "rate" | "snapshot" | RecoveryRule["kind"];
  /** Start of a continuous speed segment. atMs is its visible right edge. */
  fromMs?: number;
  visibleAtMs?: number;
  /** A refresh logged before its same-millisecond spend. */
  beforeSpend?: true;
  spender?: string;
  refundCount?: number;
  source: string;
  atMs: number;
  lines: number[];
  rawPrefix?: true;
  estimateOnly?: true;
  pressAtMs?: number;
  seconds?: number;
};
// Audit provenance only. No extra charge or continued availability is
// implied by a different effect having a receipt on the same spend.
export type GrantContext = {
  source: string;
  gainedAtMs: number;
  gainLine: number;
  expiresAtMs: number;
  atMs: number;
  spender: string;
  consumption: RechargeEvidence;
};
export type TemporaryCapacity = {
  id: string;
  line: number;
  extra: number;
  /** The limit was observed before a kick. Whether that kick used it is unresolved. */
  afterConsumption?: true;
};

function wears(unit: ICombatUnit, set: string, n: number) {
  const unique = new Map((unit.info?.equipment ?? []).map((i) => [i.id, i]));
  return setPiecesWorn({ info: { equipment: [...unique.values()] } }, set) >= n;
}
type Aura = ICombatUnit["auraEvents"][number];
type Cast = ICombatUnit["spellCastEvents"][number];
const valid = (a: Aura | Cast) => a.logLine.lineIndex != null && a.timestamp === a.logLine.timestamp;
const before = (a: Aura | Cast, b: Aura | Cast) =>
  a.timestamp <= b.timestamp && a.logLine.lineIndex! < b.logLine.lineIndex!;
const gained = (a: Aura) =>
  a.logLine.event === LogEvent.SPELL_AURA_APPLIED || a.logLine.event === LogEvent.SPELL_AURA_REFRESH;

const grantReceiptMs = (id: string) => TIME_SPIRAL_FREE_PRESSES[id]?.pairMs ?? 100;

// An in-flight press is not evidence of consumption. Reconcile only once
// its own removal has arrived. Do not assign a dose on expiration.
export function grantEvidence(
  unit: ICombatUnit,
  casts: Cast[],
  auras: Aura[],
  ids: readonly string[],
  start: number,
  spend?: {durationMs: number; withinMs: number},
) {
  const out: RechargeEvidence[] = [];
  let open: Aura | undefined;
  for (const a of auras) {
    if (a.destUnitId !== unit.id) continue;
    if (!valid(a) || a.srcUnitId !== unit.id) {
      open = undefined;
      continue;
    }
    if (gained(a)) {
      open = a;
      continue;
    }
    const from = open;
    open = undefined;
    if (
      !from ||
      a.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
      !before(from, a) ||
      from.timestamp <= start + 1000 ||
      a.timestamp - from.timestamp >= (spend?.durationMs ?? (spellEffectData[a.spellId]?.durationSeconds ?? 0) * 1000) - 100
    )
      continue;
    const near = casts.filter(
      (c) =>
        c.srcUnitId === unit.id &&
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        ids.includes(c.spellId) &&
        c.timestamp <= a.timestamp &&
        c.timestamp >= a.timestamp - (spend?.withinMs ?? grantReceiptMs(a.spellId)),
    );
    const c = near[0];
    if (
      !c ||
      near.length !== 1 ||
      !valid(c) ||
      !before(from, c) ||
      !before(c, a) ||
      c.timestamp - from.timestamp <= RESYNC_BATCH_SPAN_MS ||
      isResyncBatchAt(unit, from.timestamp) ||
      isAutomaticCastRow(c)
    )
      continue;
    if (
      TIME_SPIRAL_FREE_PRESSES[a.spellId] &&
      !timeSpiralFreePressMs({ id: unit.id, auraEvents: [a] }, c.spellId, [c.timestamp]).includes(c.timestamp)
    )
      continue;
    out.push({
      kind: "grant",
      source: a.spellId,
      ...(OVERRIDE_VARIANTS_GENERATED[c.spellId] && { spender: c.spellId }),
      pressAtMs: c.timestamp,
      atMs: a.timestamp,
      lines: [from.logLine.lineIndex!, c.logLine.lineIndex!, a.logLine.lineIndex!],
    });
  }
  return out;
}

// A free finisher spends no real points. Reuse the ledger's effective
// point calculation on a witnessed prefix, never its nearest future sample.
// Only the base credit and intrinsic finisher bonus are certain here.
// The accelerated clock may withdraw a veto, never grant a ready button.
function freeFinisherEvidence(unit: ICombatUnit, opening: ICombatUnit, casts: Cast[], start: number) {
  const rule = EVENT_COOLDOWN_REDUCTIONS["79096"]!;
  const power = rule.triggerPowerSpend!;
  const free = power.freeSpendAsMax!;
  const spec = String(opening.spec);
  if (!rule.ownedBySpecIds?.includes(spec) || !wears(opening, free.set, 4)) return [];
  const marks = unit.auraEvents.filter(a => a.spellId === free.consumedAuraId);
  const receipts = grantEvidence(unit, casts, marks, free.castIds, start, free);
  const out: RechargeEvidence[] = [];
  for (const r of receipts) {
    const cast = casts.find(c => c.logLine.lineIndex === r.lines[1])!;
    const cost = cast.powerCosts;
    if (cost?.length !== 1 || cost[0]?.type !== CombatUnitPowerType.Energy || cost[0].cost !== 0) continue;
    const gain = marks.find(a => a.logLine.lineIndex === r.lines[0])!;
    const drop = marks.find(a => a.logLine.lineIndex === r.lines[2])!;
    if (gain.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        gain.auraType !== "BUFF" || drop.auraType !== "BUFF" ||
        casts.some(c => c !== cast && free.castIds.includes(c.spellId) &&
          c.timestamp >= gain.timestamp && c.timestamp <= drop.timestamp)) continue;
    const prior = (unit.advancedActions ?? []).filter(a => a.advancedActorId === unit.id &&
      a.timestamp >= start && a.timestamp < cast.timestamp && a.logLine.timestamp === a.timestamp &&
      a.logLine.lineIndex != null && a.logLine.lineIndex < r.lines[1]! &&
      a.advancedActorPowers.some(p => p.type === power.powerType));
    const sample = prior.at(-1);
    if (!sample) continue;
    const points = sample.advancedActorPowers.filter(p => p.type === power.powerType);
    const pool = points[0];
    if (points.length !== 1 || !pool || !Number.isSafeInteger(pool.max) || pool.max <= 0 ||
        !Number.isSafeInteger(pool.current) || pool.current < 0 || pool.current > pool.max ||
        prior.some(a => a.advancedActorPowers.some(p => p.type === power.powerType && p.max !== pool.max))) continue;
    const [credit] = powerSpendTriggers({
      id: unit.id, spellCastEvents: [cast], auraEvents: [drop], advancedActions: [sample],
    }, power, spec);
    if (credit) out.push({
      kind: "set", source: free.consumedAuraId, seconds: credit.seconds, atMs: credit.atMs,
      visibleAtMs: drop.timestamp, lines: [sample.logLine.lineIndex!, ...r.lines],
    });
  }
  return out;
}

// PvP-scaled script effects 1335958, 1319298, 1332922.
// The regular damage reader counts one observed hit per millisecond.
// Explosive Shot can also identify a single underlying periodic strike.
export function setEvidence(
  unit: ICombatUnit, casts: Cast[], id: string, start: number, opening = unit,
  prefix?: { end: number; beforeLine: number | undefined },
) {
  const out: RechargeEvidence[] = [];
  const rule = setRules.find(
    (r) => r.spec === unit.spec && r.targets.includes(id) && wears(unit, r.set, r.pieces),
  );
  if (!rule) return out;
  const { source, trigger, hit: hits, seconds } = rule;
  const visible = (r: Pick<Cast, "logLine">) => !prefix || (
    r.logLine.timestamp <= prefix.end &&
    (prefix.beforeLine === undefined || (r.logLine.lineIndex ?? Infinity) < prefix.beforeLine)
  );
  const rows = hits ? (unit.damageOut ?? []) : casts;
  for (const c of rows) {
    const atMs = c.timestamp;
    if (
      c.srcUnitId !== unit.id ||
      c.spellId !== trigger ||
      c.logLine.lineIndex == null ||
      atMs !== c.logLine.timestamp ||
      atMs <= start + 1000 ||
      !visible(c) ||
      c.logLine.event !== (hits ? LogEvent.SPELL_DAMAGE : LogEvent.SPELL_CAST_SUCCESS) ||
      (!hits && isAutomaticCastRow(c as Cast)) ||
      out.some((o) => o.atMs === atMs)
    )
      continue;
    out.push({ kind: "set", source, atMs, seconds, lines: [c.logLine.lineIndex] });
  }
  if (trigger === "212680" && opening.id === unit.id &&
      opening.spec === rule.spec && wears(opening, rule.set, rule.pieces)) {
    // SimC 71319 explosive_shot_base_t::tick acts once on the 212431
    // primary periodic outcome. 212680 is its secondary-target attack.
    // Match only a visible landed primary with a closed, isolated group
    // of following outcomes on distinct other targets.
    const observationMs = 100;
    const maxCleaveLagMs = 40;
    const damage = unit.damageOut ?? [];
    const misses = unit.missesOut ?? [];
    const ownOutcome = (r: (typeof damage)[number] | (typeof misses)[number]) =>
      r.srcUnitId === unit.id &&
      !!r.destUnitId && r.destUnitId !== unit.id && r.destUnitId !== "0000000000000000" &&
      valid(r) && Number.isSafeInteger(r.logLine.lineIndex);
    const primaries = [
      ...damage.filter(r => r.spellId === "212431" && r.logLine.event === LogEvent.SPELL_PERIODIC_DAMAGE),
      ...misses.filter(r => r.spellId === "212431" && r.logLine.event === LogEvent.SPELL_PERIODIC_MISSED),
    ].filter(r => r.srcUnitId === unit.id && visible(r));
    const cleaves = [
      ...damage.filter(r => r.spellId === trigger && r.logLine.event === LogEvent.SPELL_DAMAGE),
      ...misses.filter(r => r.spellId === trigger && r.logLine.event === LogEvent.SPELL_MISSED),
    ].filter(r => r.srcUnitId === unit.id && visible(r));
    // The batch witness can itself arrive after a cleave, even within
    // the same millisecond. Index only the aura rows visible to this read.
    const holder = prefix ? { id: unit.id, auraEvents: (unit.auraEvents ?? []).filter(visible) } : unit;
    const legacyByTime = new Map(out.map(e => [e.atMs, e]));
    for (const primary of primaries) {
      const startMs = primary.timestamp;
      if (
        startMs <= start + 1000 || !ownOutcome(primary) ||
        (primary.logLine.event !== LogEvent.SPELL_PERIODIC_DAMAGE &&
          !("missType" in primary && primary.missType === "ABSORB")) ||
        isResyncBatchAt(holder, startMs) ||
        primaries.some(other => other !== primary &&
          Math.abs(other.logLine.timestamp - startMs) <= observationMs)
      ) continue;
      const nearby = cleaves.filter(r => Math.abs(r.logLine.timestamp - startMs) <= observationMs);
      if (
        nearby.some(r => !ownOutcome(r) || !before(primary, r) || r.timestamp - startMs > maxCleaveLagMs ||
          r.destUnitId === primary.destUnitId) ||
        new Set(nearby.map(r => r.destUnitId)).size !== nearby.length
      ) continue;
      nearby.sort((a, b) => a.timestamp - b.timestamp || a.logLine.lineIndex! - b.logLine.lineIndex!);
      const direct = nearby.filter(r => r.logLine.event === LogEvent.SPELL_DAMAGE);
      if (direct.length) {
        // The first direct outcome already proves one reduction under the
        // old reader. A later cleave in this group cannot prove another.
        const firstMs = direct[0]!.timestamp;
        for (const r of direct)
          if (r.timestamp !== firstMs) legacyByTime.delete(r.timestamp);
        continue;
      }
      const absorbed = nearby.find(r => "missType" in r && r.missType === "ABSORB");
      if (!absorbed || legacyByTime.has(absorbed.timestamp)) continue;
      legacyByTime.set(absorbed.timestamp, {
        kind: "set", source, atMs: absorbed.timestamp, seconds,
        visibleAtMs: startMs + observationMs + 1,
        lines: [primary.logLine.lineIndex!, absorbed.logLine.lineIndex!],
      });
    }
    return [...legacyByTime.values()].sort((a, b) => a.atMs - b.atMs);
  }
  const receipt = rule.receipt;
  if (!receipt || opening.spec !== rule.spec || !wears(opening, rule.set, rule.pieces)) return out;

  // Fire Nova's driver may have no success row. A new Short Circuit aura
  // and the owner's actual explosion witness one reduction, not a press.
  // Several targets can be damaged in that millisecond.
  const firstHits = new Map<number, NonNullable<ICombatUnit["damageOut"]>[number]>();
  for (const hit of unit.damageOut ?? []) {
    if (hit.spellId !== receipt.hit || hit.srcUnitId !== unit.id || !hit.destUnitId ||
        hit.destUnitId === unit.id || hit.logLine.event !== LogEvent.SPELL_DAMAGE || !valid(hit) ||
        !Number.isSafeInteger(hit.logLine.lineIndex)) continue;
    const prior = firstHits.get(hit.timestamp);
    if (!prior || before(hit, prior)) firstHits.set(hit.timestamp, hit);
  }
  let active = false;
  for (const aura of unit.auraEvents) {
    if (aura.spellId !== receipt.aura || aura.srcUnitId !== unit.id ||
        aura.destUnitId !== unit.id || aura.auraType !== "BUFF" || !valid(aura) ||
        !Number.isSafeInteger(aura.logLine.lineIndex)) continue;
    const event = aura.logLine.event;
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      active = false;
      continue;
    }
    const fresh = !active && event === LogEvent.SPELL_AURA_APPLIED;
    if (fresh || gained(aura) || event === LogEvent.SPELL_AURA_APPLIED_DOSE) active = true;
    const atMs = aura.timestamp;
    const hit = firstHits.get(atMs);
    if (!fresh || !hit || !before(aura, hit) || atMs <= start + 1000 ||
        isResyncBatchAt(unit, atMs) ||
        out.some((credit) => Math.abs(credit.atMs - atMs) <= RESYNC_BATCH_SPAN_MS)) continue;
    out.push({
      kind: "set", source, atMs, seconds, visibleAtMs: atMs + RESYNC_BATCH_SPAN_MS + 1,
      lines: [aura.logLine.lineIndex!, hit.logLine.lineIndex!],
    });
  }
  return out;
}

// Read an uninterrupted piece of a carrier lifetime. A dose replaces the
// old rate at its own timestamp, not at the original application.
function carrierWindows(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  rows: Aura[],
  start: number,
  end: number,
  carrier: string,
  mult: number,
  fixedClock = false,
) {
  const windows: Boost[] = [];
  const step = STACKED_RATE_CARRIERS[carrier];
  const cap = (spellEffectData[carrier]?.durationSeconds ?? 0) * 1000;
  let live: Aura | undefined,
    until = 0,
    pct = 0;
  for (const row of rows) {
    if (row.timestamp >= end) continue;
    const event = row.logLine.event;
    if (
      !valid(row) ||
      !row.srcUnitId ||
      row.timestamp < start ||
      (live && (!before(live, row) || live.srcUnitId !== row.srcUnitId))
    )
      return [];
    if (live && live.timestamp < Math.min(until, row.timestamp))
      windows.push({
        id: carrier,
        from: live.timestamp,
        to: Math.min(until, row.timestamp),
        pct,
        lines: [live.logLine.lineIndex!, row.logLine.lineIndex!],
      });
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      live = undefined;
      continue;
    }
    if (gained(row)) {
      if (
        (step && event === LogEvent.SPELL_AURA_REFRESH) ||
        (fixedClock && (row.timestamp <= start + 1000 || !cap ||
          (event === LogEvent.SPELL_AURA_REFRESH && (!live || row.timestamp >= until)))) ||
        end - row.timestamp <= RESYNC_BATCH_SPAN_MS ||
        isResyncBatchAt(unit, row.timestamp)
      ) {
        live = undefined;
        continue;
      }
      until = cap > 0 ? row.timestamp + cap : Infinity;
      pct = step ? step.pctPerStack * step.appliedStacks : (mult - 1) * 100;
    } else if (
      step &&
      live &&
      (event === LogEvent.SPELL_AURA_APPLIED_DOSE || event === LogEvent.SPELL_AURA_REMOVED_DOSE) &&
      row.amount != null &&
      row.amount > 0 &&
      row.amount <= step.appliedStacks
    )
      pct = step.pctPerStack * row.amount;
    else {
      live = undefined;
      continue;
    }
    live = row;
  }
  if (live && cap > 0 && live.timestamp < Math.min(end, until))
    windows.push({
      id: carrier,
      from: live.timestamp,
      to: Math.min(end, until),
      pct,
      lines: [live.logLine.lineIndex!],
    });
  return windows;
}

// An extra use leaves the pool alone. A refund retains partial progress,
// whereas a full reset ends the current recovery cycle. Keep Infinity
// inside the simulator only, never in the serialized evidence.
export function recoveryEffects(events: readonly RechargeEvidence[], start: number, includeEstimates = false) {
  return events.flatMap((e) => {
    if (e.estimateOnly && !includeEstimates) return [];
    const atSeconds = (e.atMs - start) / 1000;
    if (e.kind === "reset" || e.kind === "refund")
      return Array.from({ length: e.kind === "refund" ? (e.refundCount ?? 1) : 1 }, () => ({
        atSeconds,
        seconds: Infinity,
        oneCharge: e.kind === "refund" ? (true as const) : undefined,
      }));
    if (e.seconds === undefined) return [];
    const afterSpend =
      e.kind === "tea" && e.pressAtMs === e.atMs && e.lines[1]! < e.lines[2]!;
    const rate = (e.kind === "haste" || e.kind === "rate") && e.fromMs !== undefined
      ? { rateFromSeconds: (e.fromMs - start) / 1000 } : {};
    return [{ atSeconds, seconds: e.seconds, oneCharge: undefined, ...rate, ...(afterSpend && { afterSpend: true as const }) }];
  });
}

// An observed proc is not a second use of the button that triggered it.
// Require a unique earlier raw press, a fresh buff and no conflicting
// payment against the pool. Timing limits are evidence cuts, not GCDs.
function triggeringCast(
  unit: ICombatUnit, casts: Cast[], rule: RecoveryRule, aura: Aura, start: number,
): number | undefined {
  const detail = rule.receipt!;
  const ms = aura.timestamp;
  if (unit.auraEvents.some(a => a !== aura && a.spellId === aura.spellId &&
      a.destUnitId === unit.id && (a.timestamp === ms ||
        (a.timestamp < ms && ms - a.timestamp < (detail.internalMs ?? 0) && gained(a))))) return;
  const [press, other] = casts.filter(c => c.srcUnitId === unit.id &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    c.logLine.timestamp <= ms && c.logLine.timestamp >= ms - detail.maxMs &&
    (c.spellId === detail.cast || rule.targets.includes(c.spellId)));
  if (!press || other || press.spellId !== detail.cast || !valid(press) ||
      !Number.isSafeInteger(press.logLine.lineIndex) || !before(press, aura) ||
      press.timestamp <= start + 1000 || !press.destUnitId || press.destUnitId === unit.id ||
      press.destUnitId === "0000000000000000" || isAutomaticCastRow(press) ||
      isResyncBatchAt(unit, press.timestamp) ||
      unit.deathRecords?.some(d => d.timestamp >= press.timestamp && d.timestamp <= ms)) return;
  const price = detail.price;
  if (price && (press.powerCosts?.length !== 1 || press.powerCosts[0]?.type !== price.type ||
      press.powerCosts[0].cost !== price.cost)) return;
  return press.logLine.lineIndex;
}

export function talentEvidence(
  unit: ICombatUnit,
  casts: Cast[],
  rules: readonly RecoveryRule[],
  start: number,
) {
  const out: RechargeEvidence[] = [];
  for (const rule of rules) {
    if (rule.via === "aura-spend") {
      out.push(...auraSpendEvidence(unit, casts, rule, start));
      continue;
    }
    const rows =
      rule.via === "cast"
        ? casts
        : rule.via === "direct-hit"
          ? landedHitRows(unit, rule.triggers).sort((a, b) =>
            a.timestamp - b.timestamp || (a.logLine.lineIndex ?? Infinity) - (b.logLine.lineIndex ?? Infinity))
        : rule.via === "damage" || rule.via === "channel-hit"
          ? unit.damageOut
          : unit.auraEvents;
    let active = false,
      stacks = 0;
    const seen = new Set<number>();
    const ground = rule.ground;
    const groundMs = ground ? (spellEffectData[ground.cast]?.durationSeconds ?? 0) * 1000 : 0;
    const groundCasts = ground && casts.filter(c => c.spellId === ground.cast && c.srcUnitId === unit.id &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
    const groundTargets = ground && new Map<Cast, Set<string>>();
    for (const e of rows ?? []) {
      const t = e.timestamp,
        event = e.logLine.event;
      if (
        !rule.triggers.includes(e.spellId) ||
        e.srcUnitId !== unit.id ||
        t !== e.logLine.timestamp ||
        e.logLine.lineIndex == null
      )
        continue;
      const lines = [e.logLine.lineIndex];
      let visibleAtMs = t;
      if (rule.via === "cast") {
        if (event !== LogEvent.SPELL_CAST_SUCCESS || isAutomaticCastRow(e)) continue;
        if (rule.kind === "base-cast" || rule.rawPrefix) {
          if (isResyncBatchAt(unit, t)) continue;
          visibleAtMs = t + RESYNC_BATCH_SPAN_MS + 1;
        }
      } else if (rule.via === "direct-hit") {
        // Represent at most one credit per millisecond until the log can
        // distinguish additional hits from duplicate outcomes.
        if (!e.destUnitId || e.destUnitId === unit.id || isResyncBatchAt(unit, t)) continue;
        if (ground && groundCasts && groundTargets) {
          const [cast, other] = groundCasts.filter(c => c.timestamp <= t && t - c.timestamp < groundMs &&
            (c.timestamp < t || !valid(c) || c.logLine.lineIndex! <= e.logLine.lineIndex!));
          if (!cast || other || !valid(cast) || !before(cast, e) || cast.timestamp <= start + 1000 ||
              isAutomaticCastRow(cast) || isResyncBatchAt(unit, cast.timestamp) ||
              unit.deathRecords?.some(d => d.timestamp >= cast.timestamp && d.timestamp <= t))
            continue;
          const targets = groundTargets.get(cast) ?? new Set<string>();
          if (targets.has(e.destUnitId) || targets.size >= ground.maxTargets) continue;
          targets.add(e.destUnitId);
          groundTargets.set(cast, targets);
          lines.unshift(cast.logLine.lineIndex!);
        }
        visibleAtMs = t + RESYNC_BATCH_SPAN_MS + 1;
      } else if (rule.via === "paired-proc") {
        const proc = rule.proc;
        if (!proc) continue;
        // The paired receipt witnesses a proc; the chance on a press does not.
        if (proc.followingMs !== undefined) {
          if (event === LogEvent.SPELL_AURA_REMOVED && e.destUnitId === unit.id) active = false;
          if (e.destUnitId !== unit.id || !gained(e as Aura)) continue;
          const repeated = active;
          active = true;
          if (repeated || (e as Aura).auraType !== "BUFF") continue;
        }
        if (
          event !== LogEvent.SPELL_AURA_APPLIED ||
          e.destUnitId !== unit.id ||
          isResyncBatchAt(unit, t)
        )
          continue;
        const owners = casts.filter(
          (c) =>
            rule.targets.includes(c.spellId) &&
            c.srcUnitId === unit.id &&
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            c.logLine.timestamp < t &&
            t - c.logLine.timestamp <= proc.maxMs,
        );
        const press = owners[0];
        if (
          owners.length !== 1 ||
          !press ||
          !valid(press) ||
          !before(press, e) ||
          press.timestamp <= start + 1000 ||
          isAutomaticCastRow(press) ||
          seen.has(press.logLine.lineIndex!) ||
          isResyncBatchAt(unit, press.timestamp)
        )
          continue;
        if (proc.followingMs !== undefined) {
          const close = t + proc.followingMs;
          const competing = unit.auraEvents.some(a => a !== e && rule.triggers.includes(a.spellId) &&
            a.destUnitId === unit.id && a.timestamp >= t && a.timestamp <= close);
          if (competing) continue;
          const receipts = unit.auraEvents.filter(a => a.spellId === proc.companion &&
            a.srcUnitId === unit.id && a.destUnitId === unit.id && a.timestamp >= t && a.timestamp <= close &&
            gained(a));
          const receipt = receipts[0];
          if (receipts.length !== 1 || !receipt || !valid(receipt) || !before(e, receipt) ||
              receipt.auraType !== "BUFF" || receipt.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
              isResyncBatchAt(unit, receipt.timestamp) ||
              casts.some(c => rule.targets.includes(c.spellId) && c.srcUnitId === unit.id &&
                c.timestamp >= t && c.timestamp <= close)) continue;
          seen.add(press.logLine.lineIndex!);
          out.push({ kind: rule.kind, source: rule.source, atMs: t,
            visibleAtMs: close + RESYNC_BATCH_SPAN_MS + 1, rawPrefix: true,
            lines: [press.logLine.lineIndex!, e.logLine.lineIndex!, receipt.logLine.lineIndex!],
            pressAtMs: press.timestamp, spender: press.spellId });
          continue;
        }
        const paired = unit.auraEvents.filter(
          (a) =>
            a.spellId === proc.companion &&
            a.srcUnitId === unit.id &&
            a.destUnitId === unit.id &&
            valid(a) &&
            a.timestamp <= t &&
            a.timestamp >= t - 1 &&
            a.timestamp > press.timestamp &&
            a.logLine.lineIndex! > press.logLine.lineIndex! &&
            (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
              a.logLine.event === LogEvent.SPELL_AURA_REFRESH),
        );
        if (paired.length !== 1 || isResyncBatchAt(unit, paired[0]!.timestamp)) continue;
        seen.add(press.logLine.lineIndex!);
        visibleAtMs = t + RESYNC_BATCH_SPAN_MS + 1;
        lines.unshift(press.logLine.lineIndex!, paired[0]!.logLine.lineIndex!);
        out.push({
          kind: rule.kind,
          source: rule.source,
          atMs: t,
          visibleAtMs,
          lines,
          pressAtMs: press.timestamp,
          spender: press.spellId,
        });
        continue;
      } else if (rule.via === "channel-hit") {
        const channel = rule.channel;
        if (!channel || event !== LogEvent.SPELL_DAMAGE || !e.destUnitId) continue;
        const owners = casts.filter(
          (c) =>
            c.spellId === channel.id &&
            c.srcUnitId === unit.id &&
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            c.logLine.timestamp <= t &&
            t - c.logLine.timestamp <= channel.maxMs,
        );
        const press = owners[0];
        if (
          owners.length !== 1 ||
          !press ||
          !valid(press) ||
          !before(press, e) ||
          press.destUnitId !== e.destUnitId ||
          press.timestamp <= start + 1000 ||
          isAutomaticCastRow(press) ||
          isResyncBatchAt(unit, press.timestamp)
        )
          continue;
        visibleAtMs = Math.max(t, press.timestamp + RESYNC_BATCH_SPAN_MS + 1);
        lines.unshift(press.logLine.lineIndex!);
      } else if (rule.via === "damage") {
        if (event !== LogEvent.SPELL_DAMAGE || !e.destUnitId) continue;
        const press = casts
          .filter(
            (c) =>
              c.timestamp <= t &&
              c.timestamp > t - 3000 &&
              c.srcUnitId === unit.id &&
              c.spellId === e.spellId &&
              c.destUnitId === e.destUnitId &&
              valid(c) &&
              c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              c.logLine.lineIndex! < e.logLine.lineIndex!,
          )
          .at(-1);
        if (!press || seen.has(press.logLine.lineIndex!)) continue;
        seen.add(press.logLine.lineIndex!);
        lines.unshift(press.logLine.lineIndex!);
      } else {
        if (e.destUnitId !== unit.id) continue;
        if (event === LogEvent.SPELL_AURA_REMOVED) {
          active = false;
          stacks = 0;
          continue;
        }
        const dose = event === LogEvent.SPELL_AURA_APPLIED_DOSE;
        const amount = (e as Aura).amount;
        const gain = event === LogEvent.SPELL_AURA_APPLIED && !active;
        const step = rule.via === "stack" && dose && active && stacks > 0 && amount === stacks + 1;
        if (event === LogEvent.SPELL_AURA_REFRESH) {
          // A lone refresh is already-active evidence, not a new gain.
          active = true;
          continue;
        }
        if (event !== LogEvent.SPELL_AURA_APPLIED && !dose && event !== LogEvent.SPELL_AURA_REMOVED_DOSE)
          continue;
        if (event === LogEvent.SPELL_AURA_APPLIED) active = true;
        stacks = gain ? 1 : (amount ?? 0);
        visibleAtMs = t + RESYNC_BATCH_SPAN_MS + 1;
        if (t <= start + 1000 || isResyncBatchAt(unit, t)) {
          stacks = 0;
          continue;
        }
        if (!gain && !step) continue;
        if (rule.receipt) {
          const line = triggeringCast(unit, casts, rule, e as Aura, start);
          if (line === undefined || seen.has(line)) continue;
          seen.add(line);
          lines.unshift(line);
        }
      }
      if (t <= start + 1000 || out.some((q) => q.atMs === t && q.source === rule.source)) continue;
      out.push({
        kind: rule.kind,
        source: rule.source,
        atMs: t,
        visibleAtMs,
        lines,
        ...(rule.rawPrefix && { rawPrefix: true }),
        ...(rule.refundCount && { refundCount: rule.refundCount }),
        ...(rule.seconds !== undefined && { seconds: rule.seconds }),
      });
    }
  }
  return out;
}

// Reuse the ledger's channel ownership and five-target Pyre cap. Only
// these two rules are causal at each hit (no look-ahead to a final hit).
export function causalityEvidence(unit: ICombatUnit, casts: Cast[], start: number) {
  const out: RechargeEvidence[] = [];
  const unique = new Map((unit.info?.equipment ?? []).map((i) => [i.id, i]));
  const damageOut = (unit.damageOut ?? []).filter(
    (e) =>
      e.srcUnitId === unit.id &&
      e.logLine.lineIndex != null &&
      e.timestamp === e.logLine.timestamp &&
      e.timestamp > start,
  );
  const holder = {
    ...unit,
    spellCastEvents: casts.filter((c) => valid(c) && c.srcUnitId === unit.id && c.timestamp >= start),
    damageOut,
    missesOut: [],
    info: unit.info && { ...unit.info, equipment: [...unique.values()] },
  };
  for (const key of ["375777", "375777:pyre"]) {
    const r = EVENT_COOLDOWN_REDUCTIONS[key]!;
    const set = r.setBonus!;
    const bonus = wears(unit, set.itemSetId, set.pieces);
    const ids = r.triggerHitIds ?? r.triggerCastTargetTicks!.tickIds;
    for (const hit of eventTriggersFor(holder, [r])) {
      const lines = damageOut
        .filter((e) => e.timestamp === hit.atMs && ids.includes(e.spellId))
        .map((e) => e.logLine.lineIndex!);
      if (lines.length && hit.atMs > start + 1000)
        out.push({
          kind: bonus ? "set" : "talent",
          source: bonus ? set.bonusSpellId : "375777",
          atMs: hit.atMs,
          lines,
          seconds: hit.seconds,
        });
    }
  }
  return out;
}

// A cast already underway when a temporary grant appears can finish
// without consuming it. Never credit a charge from this ambiguity.
function grantInsideBar(
  unit: ICombatUnit, start: number, gain: Aura, done: Cast, casts: Cast[],
  failures: () => readonly CastFailedEvent[],
) {
  const end = done.timestamp;
  // A gain logged after the completion on its millisecond might be
  // available for the next cast. Never infer this from a tie alone.
  const orderedGain = gain.timestamp === end ? before(done, gain) : before(gain, done);
  const seen = (e: { timestamp: number }) => e.timestamp >= start && e.timestamp <= end;
  // A queued next action can arrive on the completion millisecond.
  // Keep ambiguous ties in the veto set when row order is missing.
  const throughSuccess = (row: Cast) =>
    seen(row) && !(row.timestamp === end && valid(row) && valid(done) && before(done, row));
  const starts = (unit.castStartEvents ?? []).filter(throughSuccess);
  const bar = starts.at(-1);
  if (!bar || bar.spellId !== done.spellId || bar.srcUnitId !== unit.id ||
      bar.logLine.event !== LogEvent.SPELL_CAST_START || !valid(bar) || !valid(done) ||
      !before(bar, gain) || !orderedGain || bar.timestamp >= gain.timestamp ||
      gain.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      starts.some((s) => s !== bar && s.timestamp >= bar.timestamp) ||
      hardControlCut(unit)(bar.timestamp, bar.logLine.lineIndex, end)) return;
  const inside = (e: { timestamp: number }) => seen(e) && e.timestamp >= bar.timestamp;
  const prior = casts.filter(throughSuccess);
  if (prior.some((e) => e !== done && inside(e) &&
      !(e.timestamp === bar.timestamp && valid(e) && before(e, bar)) &&
      (e.spellId === done.spellId || rowIsPressEndingCast(e, prior))) ||
      unit.actionIn?.some((e) => inside(e) && e.logLine.event === LogEvent.SPELL_INTERRUPT) ||
      unit.deathRecords?.some(inside)) return;
  const failed = failures().filter((e) => e.unitGuid === unit.id &&
    start + Math.round(e.tSeconds * 1000) <= end);
  if (failed.some((e) => String(e.spellId) === done.spellId &&
      start + Math.round(e.tSeconds * 1000) >= bar.timestamp)) return;
  const outcome = castBarOutcomesOf({
    unit: { id: unit.id, castStartEvents: starts, spellCastEvents: prior,
      actionIn: [], auraEvents: [], deathRecords: [], damageIn: [] },
    startMs: start, failed,
  }).at(-1);
  if (outcome && outcome.line === bar.logLine.lineIndex && outcome.end.kind === "completed" &&
      start + Math.round(outcome.end.atS * 1000) === end)
    return { id: gain.spellId, startLine: bar.logLine.lineIndex!,
      gainLine: gain.logLine.lineIndex!, successLine: done.logLine.lineIndex! };
}

// The grant has passed the normal gear, source, age and resync checks.
// Join only an already credited, uniquely identified consumption to it.
// Preserve the receipt itself, including its original three line numbers.
function grantConsumptionContext(
  grant: Aura, durationMs: number, press: Cast, evidence: RechargeEvidence[],
  carrier: Aura[], grantsSeen: Aura[], end: number, beforeLine: number,
): GrantContext | undefined {
  if (grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED || !valid(press) ||
      !before(grant, press) || isAutomaticCastRow(press) ||
      press.timestamp - grant.timestamp <= RESYNC_BATCH_SPAN_MS) return;
  const consumed = evidence.filter(e => e.kind === "tea" && e.pressAtMs === press.timestamp &&
    e.lines[1] === press.logLine.lineIndex);
  const receipt = consumed[0];
  if (!receipt || consumed.length !== 1 || !(receipt.lines[2]! < beforeLine)) return;
  const gain = carrier.find(e => e.logLine.lineIndex === receipt.lines[0]);
  if (!gain || gain.logLine.event !== LogEvent.SPELL_AURA_APPLIED) return;

  // An unclosed earlier application or two indistinguishable drops
  // cannot anchor this observation. A previous dose before the press can.
  const previous = grantsSeen.filter(e => e !== grant && e.timestamp <= grant.timestamp).at(-1);
  if (previous && (!valid(previous) || !before(previous, grant) ||
      previous.logLine.event !== LogEvent.SPELL_AURA_REMOVED)) return;
  if (carrier.some(e => e !== gain && e.timestamp >= gain.timestamp && e.timestamp <= receipt.atMs &&
      (!valid(e) || e.srcUnitId !== grant.srcUnitId || gained(e) ||
        (before(press, e) && e.logLine.lineIndex !== receipt.lines[2])))) return;
  return {
    source: grant.spellId, gainedAtMs: grant.timestamp, gainLine: grant.logLine.lineIndex!,
    expiresAtMs: grant.timestamp + durationMs, atMs: end, spender: press.spellId,
    consumption: receipt,
  };
}

// The full-match ledger can infer missing ends and include stolen copies.
// Here only a logged self end closes a matching self application. In the
// observed batch the aura precedes its own SUCCESS by one line and 0–1 ms.
function barrierEnds(unit: ICombatUnit, casts: Cast[], id: string, start: number, beforeLine?: number) {
  const source = "455428";
  const rule = EVENT_COOLDOWN_REDUCTIONS[source]!;
  const cap = (spellEffectData[id]?.durationSeconds ?? 0) * 1000;
  const visible = (e: Aura | Cast) => beforeLine === undefined ||
    (e.logLine.lineIndex != null && e.logLine.lineIndex < beforeLine);
  const holder = beforeLine === undefined ? unit : {
    id: unit.id, auraEvents: unit.auraEvents.filter(visible),
  };
  const rows = holder.auraEvents.filter(e => e.spellId === id &&
    e.srcUnitId === unit.id && e.destUnitId === unit.id).sort((a, b) => a.timestamp - b.timestamp);
  const presses = casts.filter(c => visible(c) && c.spellId === id &&
    c.srcUnitId === unit.id && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  const result: RechargeEvidence[] = [];
  let live: Cast | undefined;
  for (const row of rows) {
    const t = row.timestamp, line = row.logLine.lineIndex;
    const prior = live;
    live = undefined;
    if (!valid(row) || line == null || !Number.isSafeInteger(line) || line < 0 || t <= start + 1000 || isResyncBatchAt(holder, t) ||
        rows.some(other => other !== row && Math.abs(other.timestamp - t) <= RESYNC_BATCH_SPAN_MS)) continue;
    const nearby = presses.filter(c => Math.abs(c.timestamp - t) <= RESYNC_BATCH_SPAN_MS);
    if (gained(row)) {
      const [press] = nearby;
      if (!press || nearby.length !== 1 || !valid(press) || isAutomaticCastRow(press) ||
          press.logLine.lineIndex !== line + 1 || press.timestamp < t || press.timestamp > t + 1) continue;
      live = press;
    } else if (row.logLine.event !== LogEvent.SPELL_AURA_REMOVED || nearby.length) continue;
    if (!prior || !before(prior, row) || prior.timestamp >= t || t - prior.timestamp > cap ||
        presses.some(c => c.timestamp > prior.timestamp && c.timestamp < t) ||
        row.logLine.event === LogEvent.SPELL_AURA_APPLIED) continue;
    // Give the common event reader just the witnessed row, without an
    // inference horizon. A refresh ends the old barrier before the new spend.
    const [credit] = eventTriggersFor({
      id: unit.id, spec: unit.spec, actionOut: [row], spellCastEvents: [], damageOut: [], missesOut: [],
    }, [rule]);
    if (!credit || credit.atMs !== t) continue;
    const first = prior.logLine.lineIndex!;
    result.push({
      kind: "talent", source, seconds: credit.seconds, atMs: t, pressAtMs: prior.timestamp,
      visibleAtMs: t + RESYNC_BATCH_SPAN_MS + 1,
      lines: live ? [first - 1, first, line, line + 1] : [first - 1, first, line],
      ...(live?.timestamp === t && { beforeSpend: true }),
    });
  }
  return result;
}

// Ashen Catalyst (71319, effect 1027131). The strike can itself spread
// Flame Shock. Require an older own application on the original target,
// its renewal during the strike, and a later direct hit on that target.
// A nominal cost only excludes the zero-cost secondary delivery.
function ashenCredits(unit: ICombatUnit, casts: Cast[], start: number) {
  const result: RechargeEvidence[] = [];
  const own = (unit.actionOut ?? []).filter(e => e.srcUnitId === unit.id &&
    (e.spellId === ashenRule.spellId || e.spellId === ashenRule.flameShock));
  const uses = casts.filter(c => c.spellId === ashenRule.spellId && c.srcUnitId === unit.id &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  const span = RESYNC_BATCH_SPAN_MS;
  for (const c of uses) {
    const t = c.timestamp, target = c.destUnitId;
    if (!valid(c) || t <= start + 1000 || !target || target === unit.id ||
        c.powerCosts?.length !== 1 || c.powerCosts[0]?.type !== CombatUnitPowerType.Mana ||
        !(c.powerCosts[0].cost > 0) || isResyncBatchAt(unit, t) ||
        uses.some(other => other !== c && Math.abs(other.timestamp - t) <= span)) continue;
    const batch = own.filter(e => e.timestamp >= t && e.timestamp <= t + span);
    const hits = batch.filter(e => e.spellId === c.spellId && e.logLine.event === LogEvent.SPELL_DAMAGE);
    const hit = hits[0];
    if (hits.length !== 1 || !hit || hit.destUnitId !== target || hit.timestamp <= t ||
        !valid(hit) || !before(c, hit)) continue;
    const marks = own.filter(e => e.spellId === ashenRule.flameShock && e.destUnitId === target &&
      (e.logLine.event === LogEvent.SPELL_AURA_APPLIED || e.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
        e.logLine.event === LogEvent.SPELL_AURA_REMOVED));
    const old = marks.filter(e => e.timestamp < t).at(-1);
    if (!old || old.logLine.event === LogEvent.SPELL_AURA_REMOVED || !valid(old) || !before(old, c) ||
        old.timestamp <= start || t - old.timestamp <= span || t - old.timestamp >= 10000) continue;
    const change = marks.filter(e => e.timestamp >= t && e.timestamp <= t + span);
    const [first, second] = change;
    if (!first || change.length > 2 || !valid(first) || !before(c, first) ||
        (second ? first.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
          second.logLine.event !== LogEvent.SPELL_AURA_APPLIED || !valid(second) || !before(first, second)
          : first.logLine.event !== LogEvent.SPELL_AURA_REFRESH) || !before(second ?? first, hit)) continue;
    result.push({ kind: "talent", source: ashenRule.key, seconds: ashenRule.seconds, atMs: hit.timestamp, rawPrefix: true,
      pressAtMs: t, visibleAtMs: t + span + 1,
      lines: [old, c, ...change, hit].map(e => e.logLine.lineIndex!) });
  }
  return result;
}

// The log records SUCCESS at the start of a hold. Like cutHolds in the
// ledger, bind that row by log order, not by its distance from START.
// Replay can only use an explicit INTERRUPT already in the visible prefix.
function interruptedEmpowers(unit: ICombatUnit, start: number, canonical: (id: string) => string) {
  if (!unit.empowerStarts?.length || !unit.empowerInterrupts?.length) return;
  const ids = new Set(unit.empowerInterrupts.map(e => canonical(e.spellId)));
  return (id: string) => {
    if (!ids.has(id)) return;
    return (end: number, beforeLine: number | undefined, observed: number[]): RechargeEvidence[] => {
      const visible = (e: Cast) => canonical(e.spellId) === id && e.timestamp >= start &&
        e.timestamp <= end && (beforeLine === undefined || e.logLine.lineIndex == null ||
          e.logLine.lineIndex < beforeLine);
      const cuts = unit.empowerInterrupts!.filter(visible);
      if (!cuts.length) return [];
      const starts = unit.empowerStarts!.filter(visible);
      const ends = (unit.empowerEnds ?? []).filter(visible);
      const presses = unit.spellCastEvents.filter(c => visible(c) && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
      const rows = [...starts, ...ends, ...cuts, ...presses];
      if (rows.some(e => !valid(e) || e.srcUnitId !== unit.id ||
        !Number.isSafeInteger(e.logLine.lineIndex) || e.logLine.lineIndex! < 0)) return [];
      rows.sort((a, b) => a.logLine.lineIndex! - b.logLine.lineIndex!);
      if (rows.some((r, i) => i > 0 && !before(rows[i - 1]!, r))) return [];
      const evidence: RechargeEvidence[] = [];
      for (const span of empowerSpans({ empowerStarts: starts, empowerEnds: ends, empowerInterrupts: cuts }) ?? []) {
        if (!span.interrupted || span.startLine == null || span.endLine == null) continue;
        const a = starts.find(e => e.logLine.lineIndex === span.startLine);
        const b = cuts.find(e => e.logLine.lineIndex === span.endLine);
        if (!a || !b || String(a.logLine.event) !== "SPELL_EMPOWER_START" ||
            String(b.logLine.event) !== "SPELL_EMPOWER_INTERRUPT") continue;
        const [press, other] = presses.filter(p => before(a, p) && before(p, b));
        if (!press || other || press.spellId !== span.spellId || !observed.includes(press.timestamp) ||
            presses.some(p => p !== press && p.timestamp === press.timestamp) ||
            ends.some(e => e.spellId === span.spellId && e.timestamp === span.endMs)) continue;
        evidence.push({ kind: "unreleased", source: span.spellId, pressAtMs: press.timestamp,
          atMs: span.endMs, lines: [span.startLine, press.logLine.lineIndex!, span.endLine] });
      }
      return evidence;
    };
  };
}

// The paid third-slot receipt still proves Shining Light consumption.
// Live availability and the old zero-Mana path keep their existing rules.
function paidValianceRoster(combat: AtomicArenaCombat, unit: ICombatUnit, end: number) {
  const roster = uniqueOpeningRoster(combat, unit, end);
  if (roster?.info.specId !== 66 ||
      roster.info.pvpTalents.some(id => id === 468454 || id === 5664)) return;
  const selected = (node: number, entry: number) => {
    const rows = roster.info.talents.filter(([id]) => id === node);
    return rows.length === 1 && rows[0]![1] === entry && rows[0]![2] === 1;
  };
  if (selected(95229, 117874) && selected(81489, 102455)) return roster.row - 1;
}

function consistentPaidValiance(unit: ICombatUnit, casts: Cast[], receipt: RechargeEvidence) {
  const pressLine = receipt.lines.at(-2);
  if (pressLine === undefined) return false;
  const press = casts.find(row => row.logLine.lineIndex === pressLine && row.timestamp === receipt.atMs);
  if (!press || press.powerCosts?.some(c => c.type === CombatUnitPowerType.HolyPower && c.cost !== 0)) return false;
  const prior = unit.auraEvents.filter(a => a.spellId === "223819" &&
    a.srcUnitId === unit.id && a.destUnitId === unit.id && a.timestamp <= receipt.atMs);
  const latest = prior.filter(a => (a.logLine.lineIndex ?? Infinity) < pressLine).at(-1);
  return !prior.some(a => a.timestamp === receipt.atMs && a.logLine.lineIndex == null) &&
    (!latest || latest.logLine.event === LogEvent.SPELL_AURA_REMOVED);
}

export function indexRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: Cast[],
  start: number,
  canonical: (id: string) => string = (id) => id,
  failures?: () => readonly CastFailedEvent[],
  units?: Record<string, ICombatUnit>,
  combat?: AtomicArenaCombat,
) {
  if (!replayBuildMatches) return () => undefined;
  const auras = unit.auraEvents ?? [];
  const spec = String(unit.spec);
  // A charge grant follows a verified replacement only when both the
  // patch-aware button identity and the DB2 charge category agree.
  // Resolve the family before pairing so siblings compete for one receipt.
  const owned = Object.entries(grants)
    .filter(([, g]) => g.spec === spec && (g.set ? wears(opening, g.set, 4) : g.anyTalent?.some((id) => talentRankOf(opening, id) > 0)))
    .map(([buff, rule]) => {
      const buttons = new Set(rule.buttons);
      for (const [id, base] of Object.entries(OVERRIDE_VARIANTS_GENERATED)) {
        if (rule.buttons.includes(base) && canonical(id) === base && SHARED_CHARGE_CATEGORY[base] &&
            SHARED_CHARGE_CATEGORY[id] === SHARED_CHARGE_CATEGORY[base]) buttons.add(id);
      }
      return [buff, { ...rule, buttons: [...buttons] }] as const;
    });
  const grantsByButton = new Map<string, RechargeEvidence[]>();
  for (const [a, g] of owned) {
    const evidence = grantEvidence(
      unit,
      casts,
      auras.filter((e) => e.spellId === a),
      g.buttons,
      start,
    );
    for (const id of g.buttons) grantsByButton.set(id, evidence);
  }
  const rules: RecoveryRule[] = [];
  for (const rule of recoveryRules) {
    if (rule.spec !== spec) continue;
    if (rule.kind === "base-cast") {
      rules.push(rule);
      continue;
    }
    if (rule.receipt && (opening.id !== unit.id ||
        (rule.receipt.talent && talentRankOf(opening, rule.receipt.talent) !== 1))) continue;
    const rank = talentRankOf(opening, rule.source);
    if (!(rank > 0) || (rule.proc && !(talentRankOf(opening, rule.proc.talent) > 0))) continue;
    if (!rule.rankFactors) {
      rules.push(rule);
      continue;
    }
    const factor = rule.rankFactors[rank - 1];
    if (!factor) continue;
    if (rule.kind === "refund") rules.push({ ...rule, refundCount: factor });
    else if (rule.seconds !== undefined) rules.push({ ...rule, seconds: rule.seconds * factor });
  }
  const causality =
    spec === "1467" && talentRankOf(opening, "375777") > 0 ? causalityEvidence(unit, casts, start) : [];
  const finisherCredits = freeFinisherEvidence(unit, opening, casts, start);
  const holds = interruptedEmpowers(unit, start, canonical);
  const tempoCredits = indexTempo(unit, opening, casts, start);
  const serenityCredits = indexSerenityRecharge(unit, opening, casts, start);
  const dark = talentRankOf(opening, "1250835");
  const borrowed = talentRankOf(opening, "390691");
  const timed = ratingHasteFactorOf(opening) !== undefined;
  const index = new Map<string, Aura[]>();
  for (const a of auras)
    if (a.destUnitId === unit.id) {
      const list = index.get(a.spellId) ?? [];
      list.push(a);
      index.set(a.spellId, list);
    }
  return (id: string) => {
    const targetRules = rules.filter((r) => r.targets.includes(id));
    const prefixSet = setRules.some(r => r.trigger === "212680" &&
      r.spec === spec && r.targets.includes(id) && opening.id === unit.id &&
      opening.spec === spec && wears(unit, r.set, r.pieces) && wears(opening, r.set, r.pieces));
    const splinterRule = targetRules.find(r => r.via === "splinter-hit");
    const splinter = splinterRule && opening.id === unit.id && String(opening.spec) === spec
      ? indexSplinterRecharge(unit, splinterRule, start, units, combat) : undefined;
    const strict = targetRules.filter(r => r.rawPrefix && r.via !== "splinter-hit");
    const strictAuras = new Set(strict.filter(r => r.via === "aura").flatMap((r) => r.triggers));
    const prefixEvidence = (rows: Aura[], line?: number, activeRules = strict) => talentEvidence(
      { ...unit, auraEvents: rows.filter(a =>
        !strictAuras.has(a.spellId) || (a.auraType === "BUFF" && Number.isSafeInteger(a.logLine.lineIndex))) },
      line !== undefined && strict.some(r => r.receipt || r.via === "aura-spend")
        ? casts.filter(c => c.logLine.lineIndex == null || c.logLine.lineIndex < line) : casts, activeRules, start,
    );
    const observedProc = strict.length ? prefixEvidence(auras) : [];
    const valiance = combat && spec === "66" && strict.find(r => r.source === "432919");
    // SpellPower 305305 is the Protection third slot. A different observed
    // price cannot stand in for the selected spec's nominal amount.
    const paidValiance = valiance && valiance.spend && manaCostForCast("85673", spec) === 50000
      ? { ...valiance, spend: { ...valiance.spend, price: { type: CombatUnitPowerType.Mana, cost: 50000 } } }
      : undefined;
    const paidObserved = paidValiance ? prefixEvidence(auras, undefined, [paidValiance]) : [];
    const events = [
      ...(EVENT_COOLDOWN_REDUCTIONS["79096"]!.targets.includes(id) ? finisherCredits : []),
      ...(grantsByButton.get(id) ?? []),
      ...(prefixSet ? [] : setEvidence(unit, casts, id, start, opening)),
      ...talentEvidence(
        unit,
        casts,
        targetRules.filter((r) => !r.rawPrefix),
        start,
      ),
    ];
    if (
      id === autoStrike.target &&
      spec === autoStrike.spec &&
      talentRankOf(opening, autoStrike.source) > 0
    ) {
      for (const strike of casts) {
        if (strike.spellId !== id || strike.timestamp <= start + 1000) continue;
        const origin = automaticStrikeOrigin(unit, casts, strike);
        if (
          !origin ||
          origin.aura.timestamp <= start + 1000 ||
          unit.auraEvents.some(
            (a) =>
              a.destUnitId === unit.id &&
              a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
              a.logLine.timestamp >= Math.min(origin.aura.timestamp, origin.blade.timestamp) &&
              a.logLine.timestamp <= strike.timestamp &&
              isResyncBatchAt(unit, a.logLine.timestamp),
          ) ||
          casts.some((c) => c !== strike && c.spellId === id && c.timestamp === strike.timestamp)
        )
          continue;
        events.push({
          kind: "automatic",
          source: autoStrike.source,
          atMs: strike.timestamp,
          pressAtMs: strike.timestamp,
          visibleAtMs: strike.timestamp + RESYNC_BATCH_SPAN_MS + 1,
          lines: [origin.blade.logLine.lineIndex!, origin.aura.logLine.lineIndex!, strike.logLine.lineIndex!],
        });
      }
    }
    if (causality.length && EVENT_COOLDOWN_REDUCTIONS["375777"]!.targets.includes(id))
      events.push(...causality);
    const tea = consumedBuffPressCooldownFor(id, spec);
    if (tea) {
      const drops = auras.filter(
        (a) => a.spellId === tea.auraId && a.srcUnitId === unit.id && a.destUnitId === unit.id && valid(a),
      );
      const uses = consumedBuffPressMs({ id: unit.id, spellCastEvents: casts, auraEvents: drops }, id, tea);
      for (const pressAtMs of uses) {
        const press = casts.find((c) => c.spellId === id && c.timestamp === pressAtMs);
        if (!press || !valid(press)) continue;
        const drop = drops.find(
          (a) =>
            before(press, a) &&
            a.timestamp - pressAtMs <= tea.withinMs &&
            (a.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
              a.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE),
        );
        const gain = drops
          .filter((a) => before(a, press) && a.logLine.event !== LogEvent.SPELL_AURA_REMOVED_DOSE)
          .at(-1);
        if (
          !gain ||
          !gained(gain) ||
          !drop ||
          gain.timestamp <= start + 1000 ||
          pressAtMs - gain.timestamp <= RESYNC_BATCH_SPAN_MS ||
          drop.timestamp - gain.timestamp >= 30000 - 100 ||
          isResyncBatchAt(unit, gain.timestamp)
        )
          continue;
        events.push({
          kind: "tea",
          source: tea.auraId,
          pressAtMs,
          atMs: drop.timestamp,
          seconds: tea.seconds,
          lines: [gain.logLine.lineIndex!, press.logLine.lineIndex!, drop.logLine.lineIndex!],
        });
      }
    }
    const hasteScaled = isHasteScaledCooldown(id, spec);
    const haste = timed && hasteScaled;
    const grant = owned.find(([, rule]) => rule.buttons.includes(id));
    // A recovery-rate aura can accelerate a fixed clock. Trueshot changes
    // Rapid Fire and Aimed Shot separately, only the latter scales with haste.
    // Keep new coverage to fixed positive rates, not snapshots or dose rules.
    const conditional = conditionalCooldownsOf(id);
    const modifiers = conditional.filter((m) =>
      index.has(m.carrier) &&
      (hasteScaled || (m.kind === "rate" && m.mult > 1 && !STACKED_RATE_CARRIERS[m.carrier])),
    );
    const barrier = ((spec === "64" && id === "11426") || (spec === "62" && id === "235450")) &&
      talentRankOf(opening, "455428") > 0;
    if (barrier) events.push(...barrierEnds(unit, casts, id, start));
    const ashen = spec === ashenRule.spec && id === ashenRule.spellId && talentRankOf(opening, ashenRule.key) === 1;
    if (ashen) events.push(...ashenCredits(unit, casts, start));
    const tempo = tempoRule.targets.includes(id) && (id !== "115356" || sharesChargePool(id, "17364"))
      ? tempoCredits : undefined;
    const ascendance = id === ascendanceRecovery.target ? indexAscendanceRecharge(unit, opening, casts, start) : undefined;
    const surge = id === "51505" ? indexSurge(unit, casts, start) : undefined;
    const serenity = id === "2050" ? serenityCredits : undefined;
    const devourer = id === devourerRecovery.target ? indexDevourerRecharge(unit, opening, casts, start, canonical) : undefined;
    const demonHunter = indexDemonHunterRecharge(unit, opening, casts, start, canonical, id);
    const demonHunterReceipt = indexDemonHunterReceiptRecharge(unit, opening, casts, start, canonical, id);
    const warrior = indexWarriorRecharge(unit, opening, casts, start, id);
    const thunderlord = id === thunderlordRecovery.target ? indexThunderlordRecharge(unit, opening, casts, start) : undefined;
    const waiver = indexWaivers(unit, opening, casts, start, id);
    const brew = indexBrewmasterRecharge(unit, opening, casts, start, id);
    const haunt = id === HAUNT_RECHARGE_ID ? indexHauntRecharge(unit, casts, units, start) : undefined;
    const sentinel = id === sentinelRecovery.target ? indexSentinelRecharge(unit, opening, casts, units, start) : undefined;
    const pyrocosm = id === pyrocosmRecharge.target ? indexPyrocosmRecharge(unit, opening, casts, start) : undefined;
    const freezingShatter = id === freezingShatterRecovery.target
      ? indexFreezingShatterRecharge(unit, opening, start, units) : undefined;
    const readers = [ascendance, splinter, freezingShatter, sentinel, tempo, serenity, devourer, demonHunter, demonHunterReceipt, brew, haunt, thunderlord, warrior, pyrocosm]
      .filter((r) => r !== undefined);
    const cut = holds?.(id);
    if (!cut && !grant && !barrier && !events.length && !haste && !modifiers.length &&
        !readers.length && !surge && !waiver && !strict.length && !prefixSet) return;
    return (
      observed: number[],
      end: number,
      capacity: number,
      credits: IEventTrigger[],
      resets: number[],
      recovery = 0,
      beforeLine?: number,
    ) => {
      const available = barrier && beforeLine !== undefined
        ? [...events.filter(e => e.source !== "455428"), ...barrierEnds(unit, casts, id, start, beforeLine)]
        : events;
      const visibleAuras = strict.length && beforeLine !== undefined
        ? auras.filter(a => a.logLine.timestamp <= end && a.logLine.lineIndex != null && a.logLine.lineIndex < beforeLine)
        : undefined;
      const procRows = visibleAuras ? prefixEvidence(visibleAuras, beforeLine) : observedProc;
      const rosterLine = combat && paidValiance ? paidValianceRoster(combat, unit, end) : undefined;
      const paidRows = rosterLine === undefined || !paidValiance ? [] :
        (visibleAuras ? prefixEvidence(visibleAuras, beforeLine, [paidValiance]) : paidObserved)
          .filter(e => consistentPaidValiance(unit, casts, e))
          .map(e => ({ ...e, estimateOnly: true as const, lines: [rosterLine, ...e.lines] }));
      // A later primary can make a cleave group ambiguous. Only the
      // visible outcomes can determine this read's current grouping.
      const setRows = prefixSet ? setEvidence(unit, casts, id, start, opening, { end, beforeLine }) : [];
      const seen = [...available, ...procRows, ...paidRows, ...setRows].filter(
        (e) =>
          (!e.spender || canonical(e.spender) === id) &&
          (e.visibleAtMs ?? e.atMs) <= end &&
          // The audit may stop between a press and its receipt in one millisecond.
          (beforeLine === undefined ||
            (!e.rawPrefix && e.kind !== "grant" && e.kind !== "tea" && e.kind !== "base-cast" &&
              !(e.kind === "set" && e.visibleAtMs !== undefined)) ||
            e.lines.every(line => line < beforeLine)) &&
          (!e.pressAtMs || observed.includes(e.pressAtMs)),
      );
      const proc = surge?.(end, beforeLine);
      if (proc) seen.push(...proc.refunds);
      for (const read of readers) seen.push(...read(end, beforeLine));
      if (waiver && capacity === 1) seen.push(...waiver(end, beforeLine, observed));
      if (cut) seen.push(...cut(end, beforeLine, observed));
      const bypass = (e: RechargeEvidence) => e.kind === "unreleased" || e.kind === "waiver" || e.kind === "grant" || e.kind === "automatic";
      const free = new Set(seen.filter(bypass).map((e) => e.pressAtMs!));
      const paid = observed.filter((t) => !free.has(t));
      const evidence = seen.filter(
        (e) =>
          bypass(e) ||
          (e.kind === "tea"
            ? capacity === 1 &&
              paid.includes(e.pressAtMs!) &&
              !paid.some((t) => t > e.pressAtMs! && t <= e.atMs)
            : paid.some((t) => t < e.atMs) && (e.beforeSpend || !paid.includes(e.atMs))),
      );
      // An unconsumed grant can contradict a cooldown veto, but cannot
      // demonstrate a legal press. A later confirmation is never required.
      let held: { id: string; line: number } | undefined;
      let temporaryCapacity: TemporaryCapacity | undefined;
      let possibleGrant: ReturnType<typeof grantInsideBar>;
      let grantContext: GrantContext | undefined;
      if (grant) {
        const [buff, rule] = grant;
        const visible = (row: Aura | Cast) => row.timestamp <= end &&
          (beforeLine === undefined || row.logLine.lineIndex == null || row.logLine.lineIndex < beforeLine);
        const grantRows = index.get(buff)?.filter(visible) ?? [];
        const last = grantRows.at(-1);
        const durationMs = (spellEffectData[buff]?.durationSeconds ?? 0) * 1000;
        if (
          last &&
          valid(last) &&
          last.srcUnitId === unit.id &&
          gained(last) &&
          last.timestamp > start + 1000 &&
          end - last.timestamp > RESYNC_BATCH_SPAN_MS &&
          end - last.timestamp < durationMs - 100 &&
          !isResyncBatchAt(unit, last.timestamp)
        ) {
          const uses = casts.filter(
            (c) => rule.buttons.includes(c.spellId) && c.timestamp >= last.timestamp && visible(c) &&
              // The kick that triggers the set may precede its aura in the same millisecond.
              !(rule.extraCapacity && c.timestamp === last.timestamp && valid(c) && before(c, last)),
          );
          // A pending receipt cannot establish a free use. It also cannot
          // prove the grant was spent by a bar which began before it.
          if (rule.grantAtStart && failures && uses.length === 1 && paid.includes(uses[0]!.timestamp))
            possibleGrant = grantInsideBar(unit, start, last, uses[0]!, casts, failures);

          // Only the audit reader supplies a raw line boundary. This is
          // never an adjustment, held charge, or payment decision.
          if (beforeLine !== undefined && rule.extraCapacity && tea && uses.length === 1)
            grantContext = grantConsumptionContext(last, durationMs, uses[0]!, evidence,
              index.get(tea.auraId)?.filter(visible) ?? [], grantRows, end, beforeLine);

          const gain = { id: buff, line: last.logLine.lineIndex! };
          if (rule.extraCapacity) {
            if (!uses.length || grantContext)
              temporaryCapacity = { ...gain, extra: rule.extraCapacity, ...(grantContext && { afterConsumption: true }) };
          } else if (!uses.length) {
            held = gain;
          }
        }
      }
      // The last full-bank spend starts an independent rate interval.
      // A stale or malformed aura from a previous cycle must not mask it.
      let first = paid.at(-1);
      if (capacity > 1 && paid.length && recovery > 0) {
        const path = chargeHistoryAt(
          paid.map((t) => (t - start) / 1000),
          recovery,
          capacity,
          (end - start) / 1000,
          {
            reductions: [
              ...resets.map((t) => ({ atSeconds: (t - start) / 1000, seconds: Infinity })),
              ...credits.map((c) => ({
                atSeconds: (c.atMs - start) / 1000,
                seconds: c.seconds,
                oneCharge: c.oneCharge,
              })),
              ...recoveryEffects(evidence, start),
            ],
          },
        );
        const full = path.history.filter((e) => e.kind === "spend" && e.charges === capacity - 1).at(-1);
        first = full ? start + Math.round(full.atSeconds * 1000) : paid[0];
        if (first != null && first <= start + 1000) first = paid.find((t) => t > start + 1000);
      }
      if (first != null && first > start + 1000 && end > first + RESYNC_BATCH_SPAN_MS) {
        const boosts = haste
          ? (percentageWindows(unit, start, first, end, dark, borrowed, false, index, beforeLine)?.boosts ?? [])
          : [];
        const carriers = new Set<string>();
        const holder = !hasteScaled && modifiers.length && beforeLine !== undefined
          ? { id: unit.id, auraEvents: auras.filter(a =>
            a.logLine.lineIndex != null && a.logLine.lineIndex < beforeLine) }
          : unit;
        // Opposing rates have no verified composition rule. Withhold the
        // projected speedup for this spend if a slow may have overlapped it.
        const spend = first;
        const opposed = !hasteScaled && modifiers.length > 0 && conditional.some(m => {
          if (m.kind !== "rate" || m.mult >= 1 || (m.spec && m.spec !== spec)) return false;
          const sources = new Set<string>();
          for (const row of index.get(m.carrier) ?? []) {
            if (row.timestamp >= end || (beforeLine !== undefined && row.logLine.lineIndex != null &&
                row.logLine.lineIndex >= beforeLine)) continue;
            if (row.timestamp >= spend || !row.srcUnitId) return true;
            // One caster losing Delirium cannot close another caster’s slow.
            if (row.logLine.event === LogEvent.SPELL_AURA_REMOVED) sources.delete(row.srcUnitId);
            else sources.add(row.srcUnitId);
          }
          return sources.size > 0;
        });
        for (const m of modifiers) {
          if (opposed) break;
          if (m.kind === "charges" || (m.kind === "rate" && (m.mult <= 1 || (m.spec && m.spec !== spec))))
            continue;
          let rows = index.get(m.carrier)!;
          if (!hasteScaled) {
            // 只补本人持有的确定增益。未见起始、异源、初始重报和错序不外推。
            if (beforeLine !== undefined)
              rows = rows.filter(a => a.logLine.lineIndex == null || a.logLine.lineIndex < beforeLine);
            if (rows.some(a => a.timestamp < end && (a.srcUnitId !== unit.id ||
                a.auraType !== "BUFF" || !Number.isSafeInteger(a.logLine.lineIndex) ||
                a.logLine.lineIndex! < 0))) continue;
          }
          const windows = carrierWindows(
            holder,
            rows,
            start,
            end,
            m.carrier,
            m.kind === "rate" ? m.mult : 1,
            !hasteScaled,
          );
          if (m.kind === "rate") {
            carriers.add(m.carrier);
            boosts.push(...windows.filter((w) => w.to > first));
          } else if (
            capacity === 1 &&
            recovery > 0 &&
            !evidence.some((e) => e.kind === "snapshot" || e.kind === "tea")
          ) {
            const active = windows.find((w) => w.from < first && first < w.to);
            if (active) {
              const seconds = recovery - Math.max(0, (recovery - (m.flatS ?? 0)) * (1 - (m.pct ?? 0) / 100));
              if (seconds > 0)
                evidence.push({
                  kind: "snapshot",
                  source: m.carrier,
                  lines: active.lines,
                  pressAtMs: first,
                  atMs: first + 1,
                  seconds,
                });
            }
          }
        }
        if (boosts.length) {
          // Advance through each spend/reset/reduction before processing
          // that boundary. Unused work when full cannot pay the next cast.
          const cuts = new Set([
            ...paid,
            ...resets,
            ...credits.map((c) => c.atMs),
            ...evidence.map((e) => e.atMs),
            end,
          ]);
          const work = rechargeWork(first, end, 1, boosts);
          for (const seg of work?.segments ?? []) {
            // Do not invent a stacking rule for overlapping rate carriers.
            if (seg.factor <= 1 || (!hasteScaled && seg.ids.length > 1)) continue;
            let from = seg.from;
            const lines = boosts.filter((b) => b.from <= from && b.to >= seg.to).flatMap((b) => b.lines);
            for (const atMs of [...new Set([...cuts, seg.to])]
              .filter((t) => t > seg.from && t <= seg.to)
              .sort((a, b) => a - b)) {
              evidence.push({
                kind: seg.ids.some((k) => carriers.has(k)) ? "rate" : "haste",
                source: seg.ids.join("+"),
                lines,
                atMs,
                fromMs: from,
                seconds: ((atMs - from) * (seg.factor - 1)) / 1000,
              });
              from = atMs;
            }
          }
        }
      }
      return { paid, evidence, instantCast: proc?.instantCast, held, temporaryCapacity, possibleGrant, ...(grantContext && { grantContext }) };
    };
  };
}

// Complete journal only. Counts are modeled additions, not proc notifications.
// Restored units are fungible with ordinary charges. A paid cast can take a
// restored unit first (lower bound) or leave as many as fit (upper bound).
// Grants already bypass the journal. A reanchor starts from an empty bank.
export function restoredChargeBounds(capacity: number, history: readonly ChargeEvent[]) {
  let before = capacity,
    refunded = 0,
    reset = 0,
    min = 0,
    max = 0;
  for (const event of history) {
    const added = event.charges - before;
    if (event.kind === "refund" || event.kind === "reset") {
      if (event.kind === "refund") refunded += added;
      else reset += added;
      min += added;
      max += added;
    } else if (event.kind === "spend" || event.kind === "reanchor") {
      min = Math.max(0, min + added);
      max = Math.min(max, event.charges);
    }
    before = event.charges;
  }
  return { refunded, reset, min, max };
}
