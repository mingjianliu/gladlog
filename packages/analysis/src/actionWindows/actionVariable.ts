import { parseLine } from "@gladlog/parser";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { effectAurasOfCast } from "../data/castEffectAuras";
import { FORM_COOLDOWN_BUFF_BY_CAST_ID } from "../data/druidForms";
import { steedClockAuras } from "../data/replayRechargeRules";
import { shortSpellRecoveryMs } from "../data/spellEffectData";
import {
  EVENT_COOLDOWN_REDUCTIONS,
  selfAuraUpAt,
  STACKED_RATE_CARRIERS,
  TIME_SPIRAL_AURA_MS,
  TIME_SPIRAL_FREE_PRESSES,
  TIME_SPIRAL_PAIR_MS,
  UNPRICED_COOLDOWN_TALENTS,
  upToCooldownPctFor,
} from "../data/talentScriptedCooldowns";
import { nodeMaps } from "../data/talentStrings";
import { cooldownBeginOf } from "../utils/auraEndCooldown";
import { FORM_COOLDOWN_BUFF_PAIR_MS } from "../utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "../utils/castRowLag";
import {
  canonicalSpellId,
  CD_INSTANT_SLACK_S,
  cdChargesReadyAt,
  cdMaybeAvailableAt,
  chargeHistoryAt,
  chargeStateAt,
  conditionalCooldownsOf,
  COOLDOWN_ON_DISPEL_IDS,
  cooldownEntryExactAt,
  cooldownMayReturnEarlyFor,
  earliestCooldownSecondsFor,
  lockCastsOf,
  ownShortestRecast,
  unitCooldownEntry,
  unitCooldownOf,
  unitHoldsScriptedTalent,
  warpClock,
} from "../utils/cooldowns";
import { openingHistory, uniqueOpeningRoster } from "../utils/openingHistory";
import type { makeReplayCooldown } from "../utils/replayCooldown";
import {
  isResyncBatchAt,
  RESYNC_BATCH_SPAN_MS,
} from "../utils/resyncBatch";
import { roundLineText } from "../utils/roundLines";
import { HIDDEN_PRESS_PRICE, JUST_PRESSED, PRICED_RETURN } from "../utils/stackReadiness";
import { recordedPassiveRank, talentOwnershipFromTables } from "../utils/talentOwnership";
import {
  choiceSelectionResolved,
  findHeroTalent,
  getSpecTalentTreeSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "../utils/talents";
import { armamentWait } from "./actionArmament";
import { devastationCauterizingWait } from "./actionCauterizingCooldown";
import { cocoonBatchRefs } from "./actionCocoon";
import { openingSide, verifiedOpeningTalents } from "./actionOpening";
import { swiftmendWait } from "./actionSwiftmendCharges";
import { devastationTimeStopWait } from "./actionTimeStopCooldown";
import { prefixUnit } from "./actionUnitPrefix";
import { armamentOpportunities, isArmamentButton } from "./armamentOpportunities";
import { possibleRapidFireReset } from "./rapidFireReset";

export const allyButtons = ["2050", "33206", "357170"];

export const selfButtons = ["190784", "358267", "363916", "11426"];

export const rateAuras = ["328622", "404977", "390148", "431698"];

export const openingAuras = ["328622", "404977", "375253", "390148", "431698"];

export const rateCarriers = ["381748", "390148", "431698"];

type Reading = ReturnType<ReturnType<typeof makeReplayCooldown>>[number];
type Entry = NonNullable<ReturnType<typeof unitCooldownEntry>>;
type Result = {
  state: "supported" | "restricted" | "unknown";
  code: string;
  reason: string;
  refs: string[];
  /** the return by the ledger's price, on an answer that does not rest on it */
  readyMs?: number;
};

const GAP_ALLOWANCE_S = 2;
const FLOOR_ALLOWANCE_FRACTION = 0.2;

export function knownFloor(unit: ICombatUnit, id: string) {
  const base = unitCooldownOf(unit, id);
  if (!base || !base.talentsKnown || base.cooldownSeconds <= 0)
    return undefined;
  const corpus = earliestCooldownSecondsFor(
    id,
    unit.spec,
    base.cooldownSeconds,
    base.unhastedCooldownSeconds,
  );
  const pct = upToCooldownPctFor(id, (t) => unitHoldsScriptedTalent(unit, t));
  const known = pct ? base.cooldownSeconds * (1 - pct / 100) : undefined;
  const floor = Math.min(corpus ?? Infinity, known ?? Infinity);
  if (Number.isFinite(floor) && floor < base.cooldownSeconds)
    return {
      floor,
      capacity: base.charges,
      source: "validated corpus / stated maximum",
    };
  // The caller already observed variable replay. With no corpus floor,
  // retain a lower-bound model only where the existing predicate identifies
  // a dynamic ledger rule. The ledger reads those rules and all
  // real resets/reductions before the safety margin is applied.
  return cooldownMayReturnEarlyFor(unit, id)
    ? {
        floor: base.cooldownSeconds,
        capacity: base.charges,
        source: "static base and registered effects",
      }
    : undefined;
}

/** An optimistic, deliberately shortened clock. Observed reductions are
 * credited in addition to the corpus floor, even if the floor's training
 * rounds already contained those reductions. This can withhold a negative
 * answer but cannot make the optimized clock end later. */
export function variableLowerBound(
  entry: Entry,
  baseFloorS: number,
  queryS: number,
  assumeFullAt = 0,
  verifySpends = false,
): { remainingS: number; floorS: number } | undefined {
  // Grants and free releases require a separate proof of consumption.
  const spending = lockCastsOf(entry).filter(
    (c) => c.timeSeconds >= assumeFullAt,
  );
  if (
    !spending.length ||
    spending.some(
      (c) =>
        c.timedAtLatest ||
        c.freeRecast ||
        c.freeRecastUntil !== undefined ||
        c.bonusChargeHeld ||
        c.bonusChargeSpent ||
        c.unreleased,
    )
  )
    return undefined;
  const cap = entry.charges ?? 1;
  let observed = ownShortestRecast(entry, queryS)?.gapSeconds ?? Infinity;
  if (cap > 1)
    for (let i = cap; i < spending.length; i++)
      observed = Math.min(
        observed,
        spending[i]!.timeSeconds - spending[i - cap]!.timeSeconds,
      );
  const floorS = Math.min(
    baseFloorS,
    entry.earliestCooldownSeconds ?? Infinity,
    observed,
  );
  const accelerated =
    floorS - Math.max(GAP_ALLOWANCE_S, floorS * FLOOR_ALLOWANCE_FRACTION);
  if (accelerated <= 0 || cdMaybeAvailableAt(entry, queryS)) return undefined;

  const effects = entry.chargeEffects?.reductions?.length
    ? entry.chargeEffects.reductions
    : spending.flatMap((c) => [
        ...(c.reductions ?? []),
        ...(c.idleCreditSeconds
          ? [{ atSeconds: c.timeSeconds, seconds: c.idleCreditSeconds }]
          : []),
        ...(c.cooldownSecondsOverride !== undefined &&
        !c.reductions &&
        !c.idleCreditSeconds
          ? [
              {
                atSeconds: c.timeSeconds,
                seconds: Math.max(
                  0,
                  entry.cooldownSeconds - c.cooldownSecondsOverride,
                ),
              },
            ]
          : []),
      ]);
  // Exact per-press durations can also represent a snapshot rather than an
  // event. Give any shorter priced press the earliest of both readings.
  const minPrice = Math.min(
    accelerated,
    ...spending.map((c) => c.cooldownSecondsOverride ?? Infinity),
  );
  if (minPrice <= 0) return undefined;
  const { tau } = warpClock(
    (entry.rateWindows ?? []).filter(
      (w) => w.mult > 1 && w.fromSeconds < queryS,
    ),
  );
  const now = tau(queryS);
  const times = spending.map((c) => tau(c.timeSeconds));
  const model = {
    idleCapSeconds: entry.chargeEffects?.idleCapSeconds,
    reductions: effects
      .filter((r) => r.atSeconds < queryS)
      .map((r) => ({ ...r, atSeconds: tau(r.atSeconds) }))
      .sort((a, b) => a.atSeconds - b.atSeconds),
  };
  // chargeStateAt restarts after an unexplained spend. That restart
  // cannot establish a lower bound for a newly reconciled pair.
  if (verifySpends && times.some((at, i) => i >= cap &&
      chargeStateAt(times.slice(0, i), minPrice, cap, at, {
        ...model, reductions: model.reductions.filter((r) => r.atSeconds < at),
      }).charges === 0)) return;
  const state = chargeStateAt(times, minPrice, cap, now, model);
  return state.charges === 0 &&
    Number.isFinite(state.nextRecharge) &&
    state.nextRecharge > now
    ? { remainingS: state.nextRecharge - now, floorS }
    : undefined;
}

// Errors here mean "predicted seconds still on the clock immediately
// before a real recast". These are empirical tolerances for the offline
// experiment, not game rules. Key on spec AND stock. Never extrapolate to
// another talent bank or a possible external movement charge.
export const tolerances = new Map<string, number>([
  ["256/33206/2", 3],
  ["1468/357170/2", 2],
  ["257/2050/2", 6],
  ["270/116849/1", 2],
  ["71/107574/1", 2],
  ["72/107574/1", 2],
  ["62/235450/2", 2],
  ["63/235313/2", 9],
  ["64/11426/2", 8],
  ["62/1953/2", 11],
  ["63/1953/2", 13],
  ["64/1953/2", 3],
  ["269/109132/3", 3],
  ["65/190784/2", 4],
  ["70/190784/2", 4],
  ["256/121536/3", 2],
  ["257/121536/3", 2],
]);
export function empiricalWait(
  spec: string,
  entry: Entry,
  remainingS: number,
  hasEvoker: boolean,
) {
  const id = entry.spellId;
  const tolerance = tolerances.get([spec, id, entry.charges ?? 1].join("/"));
  if (
    !tolerance ||
    !Number.isFinite(remainingS) ||
    remainingS <= tolerance ||
    remainingS > entry.cooldownSeconds + 0.5 ||
    (hasEvoker &&
      Object.values(TIME_SPIRAL_FREE_PRESSES).some((g) =>
        g.spellIds.includes(id),
      )) ||
    entry.casts.some(
      (c) =>
        c.freeRecast ||
        c.freeRecastUntil !== undefined ||
        c.unreleased ||
        c.timedAtLatest ||
        c.bonusChargeHeld ||
        c.bonusChargeSpent,
    )
  )
    return;
  return tolerance;
}

// Form re-entry shares the activation's spell id. Until the press-paired
// Incarnation buff has actually ended a running timer cannot deny the shift.
// A later free activation (Reforestation) can open that opportunity again.
function closedFormRefs(
  unit: ICombatUnit,
  id: string,
  carrier: string,
  spendMs: number,
  ms: number,
) {
  const rows = unit.auraEvents.filter(
    (a) =>
      a.destUnitId === unit.id &&
      (a.spellId === carrier || a.spellId === id) &&
      a.timestamp >= spendMs - FORM_COOLDOWN_BUFF_PAIR_MS &&
      a.timestamp <= ms,
  );
  const applied = rows.find(
    (a) =>
      a.spellId === carrier &&
      a.srcUnitId === unit.id &&
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      Math.abs(a.timestamp - spendMs) <= FORM_COOLDOWN_BUFF_PAIR_MS,
  );
  const end = rows
    .filter(
      (a) =>
        a.spellId === carrier &&
        a.srcUnitId === unit.id &&
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED,
    )
    .sort((a, b) => a.timestamp - b.timestamp)
    .at(-1);
  if (
    !applied ||
    !end ||
    applied.logLine.lineIndex == null ||
    end.logLine.lineIndex == null ||
    end.timestamp <= Math.max(spendMs, applied.timestamp) ||
    ms - end.timestamp <= CD_INSTANT_SLACK_S * 1000 ||
    isResyncBatchAt(unit, applied.timestamp) ||
    isResyncBatchAt(unit, end.timestamp) ||
    rows.some(
      (a) =>
        a.timestamp >= end.timestamp &&
        a.logLine.event !== LogEvent.SPELL_AURA_REMOVED,
    )
  )
    return;
  return ["L" + applied.logLine.lineIndex, "L" + end.logLine.lineIndex];
}

// Time Spiral and Spatial Paradox are alternative class entries on
// the same choice node. Require the other selection, never just a
// missing grant. A contradictory cast in the prefix vetoes the loadout.
function choseSpatialParadox(source: ICombatUnit) {
  const talents = talentsOf(source);
  const spec = Number(source.spec);
  return !!talents?.some((t) => t?.count) &&
    isLoadoutFullyResolved(spec, talents) &&
    choiceSelectionResolved(spec, talents, "374968") &&
    talentOwnershipFromTables(source, "374968") === "no" &&
    talentOwnershipFromTables(source, "406732") === "yes" &&
    !source.spellCastEvents.some((r) =>
      r.srcUnitId === source.id && r.spellId === "374968" &&
      r.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    );
}

// Obsidian Bulwark (SpellEffect 1001807) adds one charge. Devastation
// has no rate talent here. For Preservation, allow only a verified
// Flameshaper loadout and credit rank-two Flow State for the entire
// history, including intervals without a visible aura (effect 1041804).
function scalesStock(
  combat: AtomicArenaCombat,
  actor: ICombatUnit,
  entry: Entry,
  ms: number,
  remaining: number,
  floor: number,
): Result | undefined {
  const id = entry.spellId;
  const flow = actor.spec === CombatUnitSpec.Evoker_Preservation;
  if (
    id !== "363916" || (!flow && actor.spec !== CombatUnitSpec.Evoker_Devastation) ||
    entry.charges !== 2 || entry.cooldownSeconds !== 90 || entry.casts.length < 2 ||
    entry.chargeEffects || (!flow && (entry.earliestCooldownSeconds != null || entry.rateWindows?.length || floor !== 90)) ||
    !Number.isFinite(remaining) || remaining > entry.cooldownSeconds
  ) return;
  const pick = recordedPassiveRank(actor, "375406");
  if (!pick || pick.count !== 1) return;
  const tree = getSpecTalentTreeSpellInfo(Number(actor.spec));
  if (!tree.size || tree.has("404977") || (!flow && (tree.has("385696") || tree.has("431695")))) return;
  const modifiers = conditionalCooldownsOf(id);
  if (!modifiers.length || modifiers.some((r) => r.kind !== "rate")) return;
  const rates = new Set(modifiers.map((r) => r.carrier));
  let mult = 1;
  if (flow) {
    const roster = verifiedOpeningTalents(combat, actor, ms);
    const nodes = nodeMaps[Number(actor.spec)];
    const hero = roster && findHeroTalent(roster.talents);
    const rate = modifiers.find(r => r.carrier === "390148");
    if (!roster || !nodes || hero?.traitSubTreeId !== 37 ||
        roster.talents.some(t => t && nodes.heroNodeMap[t.id1] && !hero.nodes.includes(t.id1)) ||
        recordedPassiveRank(actor, "385696")?.count !== 2 ||
        talentOwnershipFromTables(actor, "431695") !== "no" ||
        rate?.kind !== "rate" || rate.mult !== 1.1 ||
        floor !== entry.earliestCooldownSeconds || !(floor > GAP_ALLOWANCE_S && floor <= 90) ||
        entry.rateWindows?.some(r => !(r.mult > 0 && r.mult <= rate.mult))) return;
    mult = rate.mult;
    rates.delete(rate.carrier);
  }
  const roster = openingSide(combat, actor, ms);
  const raw = roster && roundLineText(combat, roster.row - 1);
  const info = raw && parseLine(raw)?.combatantInfo;
  if (
    !roster || !info || info.playerGuid !== actor.id || info.specId !== Number(actor.spec) ||
    info.talents.filter(([node]) => node === pick.id1).length !== 1 ||
    !info.talents.some(([node, selected, count]) =>
      node === pick.id1 && selected === pick.id2 && count === pick.count) ||
    !info.interestingAuras.length || info.interestingAuras.some((a) => rates.has(String(a.spellId))) ||
    actor.auraEvents.some((a) => a.destUnitId === actor.id && rates.has(a.spellId)) ||
    actor.spellCastEvents.some((p) => p.srcUnitId === actor.id && rates.has(p.spellId))
  ) return;
  const presses = actor.spellCastEvents.filter((p) =>
    p.srcUnitId === actor.id && p.spellId === id && p.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  if (presses.length !== entry.casts.length) return;
  const refs = ["roster-relative-line:" + roster.row, "DB2:SpellEffect/1001807"];
  if (flow) refs.push("DB2:SpellEffect/1041804", "max-rate:390148/" + mult, "floor:" + floor + "s");
  const times: number[] = [];
  const used = new Set<number>();
  for (const [i, p] of presses.entries()) {
    const spend = entry.casts[i]!;
    if (
      spend.freeRecast || spend.unreleased || spend.freeRecastUntil !== undefined ||
      spend.bonusChargeHeld || spend.bonusChargeSpent || spend.timedAtLatest ||
      spend.cooldownSecondsOverride != null || spend.reductions?.length || spend.idleCreditSeconds ||
      p.logLine.lineIndex == null || p.timestamp !== p.logLine.timestamp ||
      used.has(p.logLine.lineIndex) || p.timestamp <= combat.startTime + 1000 ||
      p.timestamp !== combat.startTime + Math.round(spend.timeSeconds * 1000) ||
      p.timestamp + CAST_ROW_LAG_MAX_MS >= ms || isResyncBatchAt(actor, p.timestamp) ||
      (times.length && times.at(-1)! >= spend.timeSeconds) ||
      chargeStateAt(times, floor / mult, 2, spend.timeSeconds).charges === 0
    ) return;
    const markers = actor.auraEvents.filter((a) =>
      a.srcUnitId === actor.id && a.destUnitId === actor.id && a.spellId === id &&
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      Math.abs(a.timestamp - p.timestamp) <= CAST_ROW_LAG_MAX_MS,
    );
    const [on] = markers;
    if (
      markers.length !== 1 || !on || on.auraType !== "BUFF" || on.logLine.lineIndex == null ||
      on.timestamp !== on.logLine.timestamp || on.logLine.lineIndex === p.logLine.lineIndex ||
      used.has(on.logLine.lineIndex) || isResyncBatchAt(actor, on.timestamp)
    ) return;
    used.add(on.logLine.lineIndex);
    used.add(p.logLine.lineIndex);
    times.push(flow ? Math.min(spend.timeSeconds, (on.timestamp - combat.startTime) / 1000) : spend.timeSeconds);
    refs.push("L" + p.logLine.lineIndex, "L" + on.logLine.lineIndex);
  }
  // Shorten every interval by the existing gap allowance. Never replace
  // a contradictory observed spend with a simulated charge.
  const at = (ms - combat.startTime) / 1000;
  const early = chargeStateAt(times, (floor - GAP_ALLOWANCE_S) / mult, 2, at);
  if (early.charges || !(early.nextRecharge > at + CD_INSTANT_SLACK_S)) return;
  return {
    state: "restricted",
    code: "variable-prefix-estimate",
    reason: "Two matched Scales charges spent. Even the shortened recharge has not returned under continuous logging and no unrecorded rate changes",
    refs: [...refs, "capacity:2", "modeledRemaining:" + remaining + "s",
      "allowancePerCharge:" + GAP_ALLOWANCE_S + "s"],
  };
}

// Start at full stock on the last two paid Hover casts. Over-credit
// all simultaneous movement recovery rates for their whole interval.
// Exclude Time Skip and any party source of Divine Steed acceleration.
function hoverPair(
  roster: AtomicArenaCombat, actor: ICombatUnit, entry: Entry,
  casts: ISpellEvent[], start: number, ms: number, side: string,
) {
  if (!["1467", "1468"].includes(String(actor.spec)) ||
      entry.cooldownSeconds !== 35 || entry.earliestCooldownSeconds != null ||
      entry.chargeEffects?.idleCapSeconds) return;
  const pair = casts.slice(-2);
  if (pair.length !== 2 || entry.casts.length < 2) return;
  const first = pair[0]!.timestamp;
  if (pair[1]!.timestamp <= first + CD_INSTANT_SLACK_S * 1000 ||
      entry.casts.slice(-2).some((c, i) => start + Math.round(c.timeSeconds * 1000) !== pair[i]!.timestamp) ||
      entry.chargeEffects?.reductions?.some(r => r.atSeconds >= (first - start - CD_INSTANT_SLACK_S * 1000) / 1000)) return;
  const refs: string[] = [];
  for (const u of Object.values(roster.units)) {
    if (!["65", "66", "70"].includes(String(u.spec))) continue;
    const team = openingSide(roster, u, ms);
    if (!team || team.side === side) return;
    refs.push("opponent-relative-line:" + team.row + ":" + team.actor);
  }
  const rates = conditionalCooldownsOf("358267");
  let mult = 1;
  const burst = STACKED_RATE_CARRIERS["431698"];
  if (!burst || rates.length !== 4 || new Set(rates.map(r => r.carrier)).size !== 4) return;
  for (const r of rates) {
    if (r.kind !== "rate" || !Number.isFinite(r.mult) || r.mult <= 1) return;
    if (r.carrier === "404977") continue;
    if (!rateCarriers.includes(r.carrier)) return;
    const scale = r.carrier === "431698" ? 1 + burst.appliedStacks * burst.pctPerStack / 100 : r.mult;
    mult *= scale;
    refs.push("max-rate:" + r.carrier + "/" + scale);
  }
  const allowance = Math.max(GAP_ALLOWANCE_S, entry.cooldownSeconds * FLOOR_ALLOWANCE_FRACTION);
  const earliest = first + Math.floor(1000 * (entry.cooldownSeconds - allowance) / mult);
  if (!Number.isFinite(earliest) || ms + CD_INSTANT_SLACK_S * 1000 >= earliest) return;
  const resets = Object.values(EVENT_COOLDOWN_REDUCTIONS)
    .filter(r => r.targets.includes("358267")).flatMap(r => r.triggerCastIds);
  if (!resets.length) return;
  const unit = roster.units[actor.id]!;
  if (unit.auraEvents.some(a => a.destUnitId === actor.id &&
      (a.spellId === "404977" || (a.spellId === "375234" && a.timestamp >= first)) &&
      a.timestamp <= ms) ||
      unit.spellCastEvents.some(a => a.srcUnitId === actor.id && a.timestamp <= ms &&
        (a.spellId === "404977" || (a.timestamp >= first - CD_INSTANT_SLACK_S * 1000 &&
          (a.spellId === "374968" || resets.includes(a.spellId)))))) return;
  for (const row of pair) {
    const receipt = actor.auraEvents.find(a => a.spellId === "358267" && a.srcUnitId === actor.id &&
      a.destUnitId === actor.id && a.auraType === "BUFF" && a.timestamp === row.timestamp &&
      a.logLine.timestamp === row.timestamp && a.logLine.lineIndex != null &&
      a.logLine.lineIndex + 1 === row.logLine.lineIndex &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED || a.logLine.event === LogEvent.SPELL_AURA_REFRESH));
    if (!receipt) return;
    refs.push("L" + receipt.logLine.lineIndex);
  }
  return { first, refs: [...refs, "earliest-hover:" + earliest] };
}

// Lead the Charge can return time. Time Spiral can waive a spend.
function possibleSteedAid(u: ICombatUnit) {
  return !u.class || !u.spec || u.spec === CombatUnitSpec.None ||
    u.class === CombatUnitClass.Paladin || u.class === CombatUnitClass.Evoker ||
    ["65", "66", "70", "1467", "1468", "1473"].includes(String(u.spec));
}

// Category 1662 has one serial 45s clock, including with Cavalier.
// The broad empirical margin is unchanged. Only price a shorter wait
// with direct receipts and no possible source of outside recovery.
function unaidedSteedWait(
  combat: AtomicArenaCombat, actor: ICombatUnit, entry: Entry, ms: number,
  compressedAt: (spend: number, at: number) => unknown,
): Result | undefined {
  const cap = entry.charges;
  if (actor.spec !== CombatUnitSpec.Paladin_Retribution || entry.cooldownSeconds !== 45 ||
      (cap !== 1 && cap !== 2) || entry.casts.length < cap || entry.chargeEffects ||
      entry.earliestCooldownSeconds != null || entry.rateWindows?.length ||
      talentOwnershipFromTables(actor, "190784") !== "yes" ||
      talentOwnershipFromTables(actor, "469409") !== "no" ||
      talentOwnershipFromTables(actor, "230332") !== (cap === 2 ? "yes" : "no") ||
      (cap === 2 && recordedPassiveRank(actor, "230332")?.count !== 1)) return;
  const rates = conditionalCooldownsOf(entry.spellId);
  if (rates.length !== 1 || rates[0]?.carrier !== "381752" || rates[0].kind !== "rate") return;
  const roster = verifiedOpeningTalents(combat, actor, ms);
  const unit = combat.units[actor.id];
  if (!unit || !roster || openingHistory(combat).roster.size !== 6 ||
      roster.info.interestingAuras.some(a => steedClockAuras.has(String(a.spellId))) ||
      unit.auraEvents.some(a => a.destUnitId === actor.id && a.timestamp <= ms && steedClockAuras.has(a.spellId)) ||
      unit.spellCastEvents.some(c => c.srcUnitId === actor.id && c.timestamp <= ms &&
        (c.spellId === "404977" || (c.timestamp === ms && c.spellId === entry.spellId)))) return;
  const refs = ["roster-relative-line:" + roster.row, "DB2:SpellCategory/1662", "capacity:" + cap];
  if (cap === 2) refs.push("DB2:SpellEffect/347617");
  let allies = 0, enemies = 0;
  for (const u of Object.values(combat.units)) {
    if (!u.id.startsWith("Player-") || u.id === actor.id) continue;
    const other = uniqueOpeningRoster(combat, u, ms);
    if (!other || other.info.specId !== Number(u.spec)) return;
    if (u.info?.teamId !== actor.info?.teamId) { enemies++; continue; }
    if (possibleSteedAid(u)) return;
    refs.push("teammate-relative-line:" + other.row + ":" + u.id);
    allies++;
  }
  if (allies !== 2 || enemies !== 3) return;
  const presses = actor.spellCastEvents.filter(e => e.srcUnitId === actor.id &&
    e.spellId === entry.spellId && e.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  if (presses.length !== entry.casts.length) return;
  const times: number[] = [];
  const mounts = effectAurasOfCast(entry.spellId);
  const lock = shortSpellRecoveryMs(entry.spellId);
  if (!lock) return;
  for (const [i, c] of presses.entries()) {
    const spend = entry.casts[i]!;
    if (spend.freeRecast || spend.unreleased || spend.freeRecastUntil !== undefined ||
        spend.cooldownSecondsOverride != null || spend.reductions?.length || spend.idleCreditSeconds ||
        spend.bonusChargeHeld || spend.bonusChargeSpent || spend.timedAtLatest ||
        c.timestamp !== combat.startTime + Math.round(spend.timeSeconds * 1000) ||
        c.timestamp <= combat.startTime + 1000 || ms <= c.timestamp + CAST_ROW_LAG_MAX_MS ||
        c.logLine.timestamp !== c.timestamp || c.logLine.lineIndex == null ||
        compressedAt(c.timestamp, ms) || isResyncBatchAt(actor, c.timestamp)) return;
    const matches = actor.auraEvents.filter(a => a.srcUnitId === actor.id && a.destUnitId === actor.id &&
      a.auraType === "BUFF" && mounts.includes(a.spellId) && Math.abs(a.timestamp - c.timestamp) <= CAST_ROW_LAG_MAX_MS &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED || a.logLine.event === LogEvent.SPELL_AURA_REFRESH));
    const on = matches[0];
    if (matches.length !== 1 || !on || on.logLine.lineIndex == null || on.logLine.lineIndex + 1 !== c.logLine.lineIndex ||
        on.logLine.timestamp !== on.timestamp || on.timestamp > c.timestamp || on.timestamp < c.timestamp - 1 ||
        isResyncBatchAt(actor, on.timestamp)) return;
    const at = (on.timestamp - combat.startTime) / 1000;
    if (!i && on.logLine.event !== LogEvent.SPELL_AURA_APPLIED) return;
    if (i && (c.timestamp - presses[i - 1]!.timestamp < lock ||
        on.logLine.lineIndex <= presses[i - 1]!.logLine.lineIndex!)) return;
    times.push(at);
    refs.push("L" + on.logLine.lineIndex, "L" + c.logLine.lineIndex);
  }
  const now = (ms - combat.startTime) / 1000;
  // An early real spend would re-anchor the shared ledger. It disproves
  // the unaided clock, so never issue a restriction from that restart.
  if (chargeHistoryAt(times, entry.cooldownSeconds, cap, now).history.some(h => h.kind === "reanchor")) return;
  const fast = chargeStateAt(times, entry.cooldownSeconds - GAP_ALLOWANCE_S, cap, now);
  if (fast.charges || !(fast.nextRecharge > now + CD_INSTANT_SLACK_S)) return;
  return {
    state: "restricted", code: "variable-prefix-estimate",
    reason: "Matched Steed spends exhaust serial charges even with earlier recovery and no evidenced outside help",
    refs: [...refs, "allowancePerCharge:" + GAP_ALLOWANCE_S + "s", "modelClockRemaining:" + (fast.nextRecharge - now) + "s"],
  };
}

// For a one-charge Steed the first paid press after the grant is enough.
// Require both self receipts and a complete roster: another allied Paladin
// can shorten the timer, and another Evoker can supply a second free press.
function singleSteedRefs(
  roster: AtomicArenaCombat, actor: ICombatUnit, source: ICombatUnit,
  side: string, entry: Entry, casts: ISpellEvent[], ms: number,
) {
  const paid = entry.casts.at(-1);
  if (actor.spec !== CombatUnitSpec.Paladin_Retribution || entry.cooldownSeconds !== 45 ||
      entry.chargeEffects || entry.earliestCooldownSeconds != null || casts.length !== 2 ||
      !paid || paid.freeRecast || paid.cooldownSecondsOverride != null || paid.reductions?.length ||
      paid.idleCreditSeconds || roster.startTime + Math.round(paid.timeSeconds * 1000) !== casts[1]!.timestamp ||
      talentOwnershipFromTables(actor, "190784") !== "yes" ||
      talentOwnershipFromTables(actor, "230332") !== "no" ||
      talentOwnershipFromTables(actor, "469409") !== "no") return;
  const refs: string[] = [];
  let allies = 0, enemies = 0;
  for (const u of Object.values(roster.units)) {
    if (!u.id.startsWith("Player-")) continue;
    const row = openingSide(roster, u, ms);
    if (!row) return;
    if (row.side !== side) { enemies++; continue; }
    allies++;
    if (u.id === actor.id || u.id === source.id) {
      const raw = verifiedOpeningTalents(roster, u, ms)?.info;
      if (!raw || raw.interestingAuras.some(a => openingAuras.includes(String(a.spellId))) ||
          u.auraEvents.some(a => a.destUnitId === u.id && a.timestamp <= ms &&
            (rateAuras.includes(a.spellId) ||
             (a.timestamp === ms && a.spellId === "381752"))) ||
          u.spellCastEvents.some(c => c.srcUnitId === u.id && c.timestamp <= ms &&
            (c.spellId === "404977" || (c.timestamp === ms && c.spellId === "190784")))) return;
    } else {
      if (possibleSteedAid(u)) return;
      refs.push("teammate-relative-line:" + row.row + ":" + u.id);
    }
  }
  if (allies !== 3 || enemies !== 3 || refs.length !== 1) return;
  for (const c of casts) {
    const receipts = actor.auraEvents.filter(a => a.srcUnitId === actor.id && a.destUnitId === actor.id &&
      a.timestamp === c.timestamp && a.auraType === "BUFF" && effectAurasOfCast("190784").includes(a.spellId) &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED || a.logLine.event === LogEvent.SPELL_AURA_REFRESH));
    const [receipt] = receipts;
    if (receipts.length !== 1 || !receipt || receipt.timestamp !== receipt.logLine.timestamp ||
        receipt.logLine.lineIndex == null || receipt.logLine.lineIndex + 1 !== c.logLine.lineIndex) return;
    refs.push("L" + receipt.logLine.lineIndex);
  }
  return refs;
}

// A recorded Time Spiral can make a Steed or Hover press free. After the
// grant closes, restart with full charges. Require both the source’s
// shortened Spiral timer and this fresh stock estimate to be exhausted
// of usable presses. An unobserved reset can invalidate either estimate.
function spentSpiral(
  evokers: ICombatUnit[],
  roster: AtomicArenaCombat,
  actor: ICombatUnit,
  entry: Entry,
  ms: number,
  floor: number,
): Result | undefined {
  const start = roster.startTime;
  const query = (ms - start) / 1000;
  const slack = CD_INSTANT_SLACK_S * 1000;
  const hover = entry.spellId === "358267";
  const single = entry.charges === 1 && entry.spellId === "190784";
  if ((!single && entry.charges !== 2) || (!hover && (entry.spellId !== "190784" ||
      !["65", "70"].includes(String(actor.spec))))) return;
  const aura = hover ? "375234" : "375253";
  const rows = actor.auraEvents.filter((a) =>
    a.destUnitId === actor.id && a.spellId === aura,
  );
  const [grant, end] = rows;
  if (rows.length !== 2 || !grant || !end ||
      grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      end.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
      grant.srcUnitId !== end.srcUnitId || grant.timestamp <= start + 1000 ||
      end.timestamp <= grant.timestamp || end.timestamp >= grant.timestamp + TIME_SPIRAL_AURA_MS ||
      end.timestamp + slack >= ms) return;
  const giver = roster.units[grant.srcUnitId];
  const source = giver && prefixUnit(giver, ms);
  const side = openingSide(roster, actor, ms);
  if (!source || !side || (hover && source.id !== actor.id) ||
      !["1467", "1468", "1473"].includes(String(source.spec))) return;
  if (roster.units[actor.id]?.auraEvents.some((a) =>
        a.destUnitId === actor.id && a.spellId === aura && a.timestamp === ms) ||
      roster.units[source.id]?.spellCastEvents.some((a) =>
        a.spellId === "374968" && a.timestamp === ms)) return;
  const other = openingSide(roster, source, ms);
  const talents = talentsOf(source);
  if (!other || other.side !== side.side || !talents?.some((t) => t?.count) ||
      !isLoadoutFullyResolved(Number(source.spec), talents) ||
      talentOwnershipFromTables(source, "374968") !== "yes") return;
  const contextRefs: string[] = [];
  for (const evoker of evokers) {
    if (evoker.id === source.id) continue;
    const team = openingSide(roster, evoker, ms);
    if (!team || team.side === side.side) return;
    contextRefs.push("opponent-relative-line:" + team.row + ":" + team.actor);
  }
  const triggers = source.spellCastEvents.filter((a) =>
    a.srcUnitId === source.id && a.spellId === "374968" &&
    a.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  const trigger = triggers[0];
  const free = entry.casts.filter((c) => c.freeRecast);
  const press = free[0];
  // The self grant is written immediately before its success row.
  // The Steed case keeps its separate ally-first ordering.
  if (triggers.length !== 1 || !trigger || free.length !== 1 || !press ||
      (hover ? (trigger.timestamp !== grant.timestamp || grant.logLine.lineIndex == null ||
        trigger.logLine.lineIndex !== grant.logLine.lineIndex + 1) :
        trigger.timestamp > grant.timestamp || grant.timestamp - trigger.timestamp > TIME_SPIRAL_PAIR_MS) ||
      isResyncBatchAt(source, trigger.timestamp)) return;
  const at = start + Math.round(press.timeSeconds * 1000);
  if (at <= grant.timestamp || at > end.timestamp || end.timestamp - at > TIME_SPIRAL_PAIR_MS) return;
  const casts = actor.spellCastEvents.filter((a) =>
    a.srcUnitId === actor.id && a.spellId === entry.spellId &&
    a.logLine.event === LogEvent.SPELL_CAST_SUCCESS && a.timestamp >= grant.timestamp,
  );
  const spend = casts[0];
  if (!spend || spend.timestamp !== at || casts.length < (single ? 2 : 3) ||
      casts.slice(1).some((a) => a.timestamp <= end.timestamp + slack)) return;
  if (single) {
    const receipts = singleSteedRefs(roster, actor, source, side.side, entry, casts, ms);
    if (!receipts) return;
    contextRefs.push(...receipts);
  }
  const chain = [...(hover ? [grant, trigger] : [trigger, grant]), spend, end, ...casts.slice(1)];
  const lines: string[] = [];
  let prev = -1;
  for (const row of chain) {
    const line = row.logLine.lineIndex;
    if (line == null || line <= prev || row.timestamp !== row.logLine.timestamp ||
        isResyncBatchAt(actor, row.timestamp)) return;
    lines.push("L" + line);
    prev = line;
  }
  const ledger = unitCooldownEntry(giver!, roster, "374968");
  const spiral = ledger && ledgerBy(ledger, start, ms);
  const price = knownFloor(source, "374968");
  if (!spiral || !price || price.capacity !== 1 || spiral.casts.length !== 1 ||
      Math.round(spiral.casts[0]!.timeSeconds * 1000) + start !== trigger.timestamp) return;
  const ally = variableLowerBound(spiral, price.floor, query);
  const pair = hover ? hoverPair(roster, actor, entry, casts, start, ms, side.side) : undefined;
  if (hover && !pair) return;
  const reset = pair?.first ?? end.timestamp + slack;
  const stock = variableLowerBound(entry, floor, query, (reset - start) / 1000);
  if (!ally || !stock) return;
  return {
    state: "restricted",
    code: "variable-prefix-floor",
    reason: hover ? "After consuming Time Spiral, even two full Hover charges would still be recovering at maximum modeled rates"
      : "After a consumed Time Spiral, even full Steed stock would be recharging and the ally's shortened grant timer is still running",
    refs: [...contextRefs, ...lines, ...(pair?.refs ?? []), "fullStockFrom:" + reset, "floor:" + stock.floorS + "s",
      "spiral-source:" + source.id, "spiral-floor:" + ally.floorS + "s",
      "roster-relative-line:" + side.row,
      ...(source.id === actor.id ? [] : ["spiral-relative-line:" + other.row + ":" + source.id])],
  };
}

// A second charge can fall inside tick deduplication. Reconcile only
// the independent stock reader, never the menu, actuals or GCD clock.
function pairedCharge(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  id: string,
  first: ISpellEvent,
  at: number,
  before: number,
) {
  const self = selfButtons.includes(id);
  if (!self && !allyButtons.includes(id)) return;
  // Serenity and Ice Barrier share recovery category 133. Discard
  // unusually close pairs as ambiguous, without pricing anyone's GCD.
  // The upper edge mirrors castPress's private CHANNEL_TICK_MAX_GAP_S.
  if (first.timestamp <= combat.startTime + 1000 || at - first.timestamp <= 100 ||
      ((id === "2050" || id === "11426") && at - first.timestamp < 750) ||
      (id === "358267" && at - first.timestamp < (shortSpellRecoveryMs(id) ?? Infinity)) ||
      conditionalCooldownsOf(id).some((row) => row.kind === "charges") ||
      at - first.timestamp >= 1050 || before <= at + 50 + RESYNC_BATCH_SPAN_MS) return;
  const casts = unit.spellCastEvents.filter(e => e.srcUnitId === unit.id &&
    e.spellId === id && e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    e.timestamp >= first.timestamp && e.timestamp < before);
  const [a,b] = casts;
  if (casts.length !== 2 || !a || !b || a.timestamp !== first.timestamp ||
      a.logLine.lineIndex !== first.logLine.lineIndex || b.timestamp !== at ||
      a.destUnitId !== b.destUnitId || a.logLine.lineIndex == null ||
      b.logLine.lineIndex == null || b.logLine.lineIndex <= a.logLine.lineIndex) return;
  const recipient = self ? unit : combat.units[a.destUnitId];
  if (!recipient || (!self && !a.destUnitId.startsWith("Player-"))) return;
  const grants = Object.entries(TIME_SPIRAL_FREE_PRESSES)
    .filter(([, grant]) => grant.spellIds.includes(id)).map(([aura]) => aura);
  if (grants.length && unit.auraEvents.some(e => grants.includes(e.spellId ?? "") &&
      e.destUnitId === unit.id && e.timestamp < before &&
      e.timestamp >= first.timestamp - TIME_SPIRAL_AURA_MS)) return;
  const refs: string[] = [];
  let firstReceipt = -1;
  let auraId: string | undefined;
  for (const cast of casts) {
    const line = cast.logLine.lineIndex;
    const cost = cast.powerCosts;
    if (line == null || cast.timestamp !== cast.logLine.timestamp ||
        isResyncBatchAt(unit, cast.timestamp)) return;
    if ((!self || id === "11426") &&
        (cost?.length !== 1 || cost[0]?.type !== CombatUnitPowerType.Mana ||
         !(cost[0].cost > 0))) return;
    const matches = (e: ISpellEvent) => e.srcUnitId === unit.id &&
      e.destUnitId === recipient.id && e.timestamp === e.logLine.timestamp &&
      e.timestamp < before && e.logLine.lineIndex != null &&
      e.timestamp >= cast.timestamp - 1 && e.timestamp <= cast.timestamp + 50;
    const rows = id === "2050"
      ? unit.healOut.filter(e => matches(e) && e.spellId === id &&
          e.logLine.event === LogEvent.SPELL_HEAL && e.amount > 0 &&
          e.timestamp >= cast.timestamp && e.logLine.lineIndex! > line)
      : recipient.auraEvents.filter(e => matches(e) && e.auraType === "BUFF" &&
          (id === "190784" ? effectAurasOfCast(id).includes(e.spellId) : e.spellId === id) &&
          e.logLine.event === (cast === a ? LogEvent.SPELL_AURA_APPLIED : LogEvent.SPELL_AURA_REFRESH));
    const receipt = rows[0];
    if (rows.length !== 1 || !receipt || !receipt.spellId ||
        (auraId && auraId !== receipt.spellId) ||
        isResyncBatchAt(recipient, receipt.timestamp)) return;
    const row = receipt.logLine.lineIndex!;
    if (cast === a) firstReceipt = row;
    else if (firstReceipt >= line || row <= firstReceipt || row <= a.logLine.lineIndex) return;
    auraId = receipt.spellId;
    refs.push("L"+line, "L"+receipt.logLine.lineIndex);
  }
  if (new Set(refs).size !== 4) return;
  return { press:b, refs };
}

/** The button's ledger as far as it had got by `ms`: the presses that had gone
 * out, and what had shortened or sped them by then. A give-back, or a buff, that
 * came later is none yet, and one still up is counted no further. */
export function ledgerBy(entry: Entry, startMs: number, ms: number): Entry {
  // (on the log's own milliseconds: seconds are floats)
  const gone = (seconds: number) => startMs + Math.round(seconds * 1000) < ms;
  const by = <T extends { atSeconds: number }>(given: readonly T[]): T[] =>
    given.filter((r) => gone(r.atSeconds));
  const casts = <C extends Entry["casts"][number]>(all: readonly C[]): C[] =>
    all.flatMap((c) => {
      if (!gone(c.timeSeconds)) return [];
      if (!c.reductions) return [c];
      const reductions = by(c.reductions);
      if (reductions.length === c.reductions.length) return [c];
      const { reductions: _, cooldownSecondsOverride: __, ...press } = c;
      const full =
        (c.baseCooldownSeconds ?? entry.cooldownSeconds) -
        (c.idleCreditSeconds ?? 0) -
        // (a free press leaves the recharge of the one it came on running)
        (c.freeRecastOf === undefined ? 0 : c.timeSeconds - c.freeRecastOf);
      const waits = reductions.reduce(
        (left, r) =>
          Number.isFinite(r.seconds)
            ? left - r.seconds
            : Math.min(left, r.atSeconds - c.timeSeconds),
        full,
      );
      return [
        {
          ...press,
          ...(reductions.length > 0 && { reductions }),
          ...(waits !== entry.cooldownSeconds && {
            cooldownSecondsOverride: Math.max(0, waits),
          }),
        } as C,
      ];
    });
  return {
    ...entry,
    casts: casts(entry.casts),
    ...(entry.rateWindows && {
      rateWindows: entry.rateWindows.flatMap((w) =>
        gone(w.fromSeconds)
          ? [{ ...w, toSeconds: Math.min(w.toSeconds, (ms - 1 - startMs) / 1000) }]
          : [],
      ),
    }),
    ...(entry.sharedCasts && {
      sharedCasts: entry.sharedCasts.filter((c) => gone(c.timeSeconds)),
    }),
    ...(entry.chargeEffects && {
      chargeEffects: {
        ...entry.chargeEffects,
        ...(entry.chargeEffects.reductions && {
          reductions: by(entry.chargeEffects.reductions),
        }),
      },
    }),
  };
}

export function buildVariableProbe(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  compressedAt?: (spendMs: number, atMs: number) => unknown,
  /** the action stack's (`ReplayEvidence.buffHeld`) */
  buffHeld = false,
) {
  const loadout = talentsOf(unit);
  const known =
    !!loadout?.some((t) => t?.count) &&
    isLoadoutFullyResolved(Number(unit.spec), loadout);
  const base = new Map<string, ReturnType<typeof knownFloor>>();
  const entries = new Map<string, ReturnType<typeof unitCooldownEntry>>();
  const evokers = Object.values(combat.units).filter((u) =>
    ["1467", "1468", "1473"].includes(String(u.spec)),
  );
  return (
    id: string,
    ms: number,
    prior: ISpellEvent | undefined,
    read: Reading,
    cleanSince: number | null,
  ): Result | undefined => {
    const pair = known && prior && read.id === id && read.pressMs != null &&
      read.state === "unknown" && read.variableRecovery === true &&
      read.nextPressMs == null &&
      cleanSince === combat.startTime && read.pressMs > prior.timestamp
      ? pairedCharge(combat, unit, id, prior, read.pressMs, ms) : undefined;
    const past = pair?.press ?? prior;
    if (
      !known ||
      read.state !== "unknown" ||
      read.variableRecovery !== true ||
      read.nextPressMs != null ||
      !past ||
      past.srcUnitId !== unit.id ||
      past.spellId !== id ||
      past.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      past.timestamp !== read.pressMs ||
      past.logLine.lineIndex == null ||
      past.timestamp < combat.startTime ||
      ms <= past.timestamp ||
      ms > combat.endTime ||
      cleanSince === null ||
      cleanSince > past.timestamp
    )
      return undefined;
    const batch = isResyncBatchAt(unit, past.timestamp);
    // Within a batch's span of the press only its price is given: whether the
    // press was part of a batch is read off the whole round, above.
    const justPressed = ms <= past.timestamp + RESYNC_BATCH_SPAN_MS;
    if (justPressed && batch) return;
    if (batch && (id !== "116849" || read.id !== id || cleanSince !== combat.startTime ||
        !compressedAt || compressedAt(past.timestamp, ms))) return;
    if (!base.has(id)) base.set(id, knownFloor(unit, id));
    const price = base.get(id);
    const capacity = price?.capacity ?? unitCooldownOf(unit, id)?.charges ?? 1;
    const completeStock = capacity <= 1 || cleanSince <= combat.startTime;
    if (!entries.has(id)) entries.set(id, unitCooldownEntry(unit, combat, id));
    const ledger = entries.get(id);
    if (!ledger || ledger.isProcOnly) return undefined;
    const entry = ledgerBy(ledger, combat.startTime, ms);
    if (!entry.casts.length) return undefined;
    const actor = prefixUnit(unit, ms);
    const queryS = (ms - combat.startTime) / 1000;
    if (pair && (capacity !== 2 || entry.charges !== 2 ||
        entry.spellId !== id || entry.casts.length < 2 ||
        entry.casts.slice(-2).some((x,i) => x.freeRecast || x.unreleased ||
          x.timedAtLatest || x.cooldownSecondsOverride != null ||
          combat.startTime + Math.round(x.timeSeconds * 1000) !==
            (i === 0 ? prior?.timestamp : past.timestamp)))) return;
    const anchor = entry.casts.at(-1);
    if (
      !anchor ||
      anchor.timedAtLatest ||
      (anchor.unreleased &&
        // The ledger also calls interrupted empower holds "unreleased".
        // Only accept a failed-to-cleanse press after the entire dispel
        // pairing interval, with no history gap or unresolved stock.
        (!COOLDOWN_ON_DISPEL_IDS.has(id) ||
          !anchor.freeRecast ||
          anchor.cooldownSecondsOverride !== 0 ||
          cleanSince !== combat.startTime ||
          ms - past.timestamp <= CD_INSTANT_SLACK_S * 1000 ||
          actor.actionOut.some(
            (row) =>
              row.logLine.event === LogEvent.SPELL_DISPEL &&
              row.spellId === id &&
              Math.abs(row.logLine.timestamp - past.timestamp) <=
                CD_INSTANT_SLACK_S * 1000,
          ))) ||
      Math.round(anchor.timeSeconds * 1000) + combat.startTime !==
        past.timestamp
    )
      return undefined;
    // A cooldown that waits for its buff: the ledger has the press's price off
    // the whole round, the end of the buff included. Until the rows before this
    // instant show that end the button is down and its return has no date; where
    // they do not show the buff either, nothing is said.
    const begin = buffHeld
      ? cooldownBeginOf(actor, id, past.timestamp, ms)
      : undefined;
    if (begin && begin.kind !== "ended")
      return begin.kind === "running" || justPressed
        ? {
            state: "unknown",
            code: PRICED_RETURN,
            reason: "The cooldown starts when the button's own buff ends, and no end of it is logged by now",
            refs: [`${unit.id}@${past.timestamp}/${id}`, `L${past.logLine.lineIndex}`],
            readyMs: Infinity,
          }
        : undefined;
    const reductions =
      entry.chargeEffects?.reductions ??
      entry.casts.flatMap((c) => c.reductions ?? []);
    const refs = [
      `${unit.id}@${past.timestamp}/${id}`,
      `L${past.logLine.lineIndex}`,
      `${unit.id}@${ms}/${id}`,
      ...reductions
        .filter((r) => r.atSeconds < queryS)
        .slice(-6)
        .map(
          (r) =>
            `ledger-reduction@${combat.startTime + Math.round(r.atSeconds * 1000)}:${r.seconds}s`,
        ),
    ];
    const exact = cooldownEntryExactAt(entry, queryS);
    // This exception can only confirm a wait, never restore a charge.
    if (batch) {
      if (!exact || entry.spellId !== id || entry.charges !== 1 || entry.cooldownSeconds !== 90 ||
          entry.rateWindows?.length || reductions.length || entry.chargeEffects ||
          !empiricalWait(String(unit.spec), entry, exact.remainingS, false)) return;
      const receipts = cocoonBatchRefs(actor, past);
      if (!receipts) return;
      refs.push(...receipts);
    }
    // What the last press paid is open where it was free or never released; the
    // ledger has told an earlier one of those from the paid ones. A buff's
    // bonus charge stays open until the stock is full again.
    const fromFull = (c: (typeof entry.casts)[number]) =>
      cdChargesReadyAt(
        { ...entry, casts: entry.casts.filter((x) => x.timeSeconds < c.timeSeconds) },
        c.timeSeconds,
      ) >= capacity;
    const open = anchor.freeRecast || anchor.unreleased || entry.casts
      .slice(Math.max(0, entry.casts.map(fromFull).lastIndexOf(true)))
      .some((c) => c.bonusChargeHeld || c.bonusChargeSpent);
    const pricedReturn = (): Result | undefined =>
      !read.uncertainAdjustment && exact && Number.isFinite(exact.remainingS) && !open
        ? {
            state: "unknown",
            code: entry.casts.some((c) => c.timedAtLatest) ? HIDDEN_PRESS_PRICE : PRICED_RETURN,
            reason: "The shared ledger prices a return past this instant, but nothing here shows the button down",
            refs: [...refs, "modeledRemaining:" + exact.remainingS + "s"],
            readyMs: ms + exact.remainingS * 1000,
          }
        : undefined;
    // (a press logged as the button's other id is that button's: Heroic Leap's 52174)
    const ownPrice = completeStock && !pair && (entry.charges ?? 1) === capacity &&
      (entry.spellId === id || entry.spellId === canonicalSpellId(id));
    const button = canonicalSpellId(id);
    const priceable = ownPrice && (!!price || !!knownFloor(unit, button)) &&
      !(id in UNPRICED_COOLDOWN_TALENTS) && !(button in UNPRICED_COOLDOWN_TALENTS);
    if (justPressed && !priceable) return;
    if (justPressed) {
      const priced = pricedReturn();
      return priced?.code === PRICED_RETURN ? { ...priced, code: JUST_PRESSED } : priced;
    }
    if (anchor.unreleased && exact?.remainingS !== 0) return;
    if (pair && exact?.remainingS === 0) return;
    if (completeStock && exact?.remainingS === 0)
      return {
        state: "supported",
        code: "variable-prefix-ready",
        reason:
          "The shared ledger has given a charge back by this instant",
        refs: [...refs, `return:${exact.readySinceS ?? "available-charge"}`],
      };
    const freeNow = Object.entries(TIME_SPIRAL_FREE_PRESSES).some(
      ([aura, grant]) =>
        (grant.spellIds.includes(id) || grant.spellIds.includes(button)) &&
        selfAuraUpAt(actor, aura, ms),
    );
    if (!price && priceable && !freeNow && exact && exact.remainingS > 0)
      return pricedReturn();
    if (!price || !exact || id in UNPRICED_COOLDOWN_TALENTS || freeNow)
      return undefined;
    // A removal just beyond the free-press pairing limit can leave
    // the generic ledger treating a witnessed in-grant press as paid.
    // Do not deny a charge on that ambiguous accounting.
    const spiralAura = id === "190784" ? "375253" : id === "358267" ? "375234" : undefined;
    if (spiralAura && actor.auraEvents.some((grant) =>
      grant.destUnitId === actor.id && grant.spellId === spiralAura &&
      grant.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      entry.casts.some((c) => {
        const at = combat.startTime + Math.round(c.timeSeconds * 1000);
        return !c.freeRecast && at >= grant.timestamp &&
          at <= grant.timestamp + TIME_SPIRAL_AURA_MS &&
          !actor.auraEvents.some((end) =>
            end.destUnitId === actor.id && end.srcUnitId === grant.srcUnitId &&
            end.spellId === grant.spellId && end.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
            end.timestamp >= grant.timestamp && end.timestamp < at,
          );
      }),
    )) return;
    // A logger gap can hide spends but cannot leave more than a full stock.
    // Ignore any spends before the clean suffix. If that optimistic stock
    // would still have a charge, leave it unknown.
    const assumeFullAt = Math.max(0, (cleanSince - combat.startTime) / 1000);
    if (id === "18562") {
      const side = openingSide(combat, unit, ms);
      if (!side || cleanSince !== combat.startTime) return;
      const wait = swiftmendWait(actor, entry, combat.startTime, ms,
        exact.remainingS, FLOOR_ALLOWANCE_FRACTION);
      if (wait) return { ...wait, refs: [...refs, "roster-relative-line:" + side.row, ...wait.refs] };
      return;
    }
    const formBuff = FORM_COOLDOWN_BUFF_BY_CAST_ID[id];
    if (formBuff) {
      const closed = closedFormRefs(unit, id, formBuff, past.timestamp, ms);
      if (!closed) return;
      refs.push(...closed);
    }
    if (possibleRapidFireReset(actor, id, past, ms)) return;
    const bound = variableLowerBound(entry, price.floor, queryS, assumeFullAt, !!pair);
    // A clean suffix containing every recorded spend also starts
    // with the most optimistic possible stock for a negative check.
    const allSpendsInSuffix = entry.casts.every(
      (c) => c.timeSeconds >= assumeFullAt,
    );
    if (pair && !bound) return;
    if (
      !bound &&
      (completeStock || allSpendsInSuffix) &&
      entry.spellId === id &&
      (entry.charges ?? 1) === capacity &&
      exact.remainingS > 0
    ) {
      if (cleanSince === combat.startTime && isArmamentButton(id)) {
        const wait = armamentWait(actor, entry, combat.startTime, ms,
          exact.remainingS, price.floor, FLOOR_ALLOWANCE_FRACTION, { combat, compressedAt });
        if (wait) return { ...wait, refs: [...refs, ...wait.refs] };
        if (compressedAt && !compressedAt(past.timestamp, ms)) {
          const bound = armamentOpportunities(combat, actor, entry, ms, exact.remainingS, FLOOR_ALLOWANCE_FRACTION);
          if (bound) return { ...bound, refs: [...refs, ...bound.refs] };
        }
      }
      if (cleanSince === combat.startTime && id === "363916") {
        const scales = scalesStock(combat, actor, entry, ms, exact.remainingS, price.floor);
        if (scales) return { ...scales, refs: [...refs, ...scales.refs] };
      }
      if (cleanSince === combat.startTime && (id === "190784" || id === "358267") && evokers.length > 0) {
        if (id === "190784" && entry.charges === 1 && compressedAt?.(past.timestamp, ms)) return;
        const spent = spentSpiral(evokers, combat, actor, entry, ms, price.floor);
        if (spent) return { ...spent, refs: [...refs, ...spent.refs] };
      }
      // Only allies with Time Spiral can grant a movement press. Keep
      // the original veto if any side is unverified or an actual grant
      // contradicts the roster. Other free-press mechanisms stay separate.
      const rosterRefs: string[] = [];
      const grants = Object.entries(TIME_SPIRAL_FREE_PRESSES).filter(([, g]) =>
        g.spellIds.includes(id),
      );
      const side =
        evokers.length && grants.length && cleanSince === combat.startTime
          ? openingSide(combat, unit, ms)
          : undefined;
      if (
        side &&
        grants.every(([, g]) => !g.notMovement) &&
        !actor.auraEvents.some((row) => grants.some(([a]) => a === row.spellId))
      ) {
        const sources = evokers.map((u) => openingSide(combat, u, ms));
        const witnesses: string[] = [];
        for (const source of sources) {
          if (!source) break;
          const ally = combat.units[source.actor];
          if (source.side !== side.side)
            witnesses.push(`opponent-relative-line:${source.row}:${source.actor}`);
          else if (ally && choseSpatialParadox(ally))
            witnesses.push(`spatial-paradox-relative-line:${source.row}:${source.actor}/406732`);
          else break;
        }
        if (witnesses.length === sources.length)
          rosterRefs.push("roster-relative-line:" + side.row, ...witnesses);
      }
      const tolerance = empiricalWait(
        String(unit.spec),
        entry,
        exact.remainingS,
        evokers.length > 0 && !rosterRefs.length,
      );
      if (tolerance !== undefined)
        return {
          state: "restricted",
          code: "variable-prefix-estimate",
          reason:
            "Empirical estimate only. The ledger exceeds the observed recast error allowance. Unmodeled refunds can invalidate it",
          refs: [
            ...refs,
            ...rosterRefs,
            "spec:" + unit.spec,
            "capacity:" + capacity,
            "modeledRemaining:" + exact.remainingS + "s",
            "allowance:" + tolerance + "s",
          ],
        };
      if (id === "190784" && price.floor === 45 && cleanSince === combat.startTime && compressedAt) {
        const wait = unaidedSteedWait(combat, actor, entry, ms, compressedAt);
        if (wait) return { ...wait, refs: [...refs, ...wait.refs] };
      }
      // Preserve both generic ledger verdicts. This bound is available
      // only after the ledger confirms the exact spend and remaining time.
      if (id === "378441" && read.id === id && compressedAt && price.floor === 45 &&
          !anchor.freeRecast && !anchor.unreleased && anchor.cooldownSecondsOverride == null &&
          !anchor.idleCreditSeconds && !reductions.length &&
          !Object.values(EVENT_COOLDOWN_REDUCTIONS).some((rule) => rule.targets.includes(id))) {
        const wait = devastationTimeStopWait(
          combat, unit, ms, past, read, cleanSince, compressedAt, entry,
        );
        if (wait) return wait;
      }
      if (id === "374251" && read.id === id && compressedAt && price.floor === 60 &&
          !Object.values(EVENT_COOLDOWN_REDUCTIONS).some((rule) => rule.targets.includes(id))) {
        const wait = devastationCauterizingWait(
          combat, unit, ms, past, read, cleanSince, compressedAt, entry,
        );
        if (wait) return wait;
      }
      const priced = pricedReturn();
      if (priced) return priced;
    }
    return bound
      ? {
          state: "restricted",
          code: "variable-prefix-floor",
          reason:
            "Even the shortened cooldown model, credited with observed reductions and a safety margin, is still recharging",
          refs: [
            ...refs,
            ...(pair?.refs.filter((r) => !refs.includes(r)) ?? []),
            `floor:${bound.floorS}s`,
            price.source,
            `fullStockFrom:${combat.startTime + assumeFullAt * 1000}`,
            `modelClockRemaining:${bound.remainingS}s`,
          ],
        }
      : undefined;
  };
}
