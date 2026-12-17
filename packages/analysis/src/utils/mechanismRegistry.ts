/** Inventory of candidate mechanisms, not a claim that a unit owns them.
 * The ledger still resolves the holder, spec, time, aura and event evidence.
 * Keep the registered edges derived from the same tables as those readers. */
import conditional from "../data/conditionalCooldownsGenerated.json";
import { MITIGATION_TABLE } from "../data/mitigationData";
import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import {
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionOwner,
  FREE_RECAST_WINDOWS,
  type IEventCooldownReduction,
} from "../data/talentScriptedCooldowns";
import { ALLY_COPY_PAIR_MS, isAllyCopyWallId } from "./allyCopyWall";
import { CAST_QUEUE_TOLERANCE_MS } from "./castBarOutcomes";
import { COMPANION_CAST_ROWS, companionLeadMs } from "./castPress";
import { conditionalCooldownsOf } from "./cooldowns";
import { CAST_BORNE_AURA_IDS, SUMMON_BORNE_AURA_IDS } from "./hiddenPress";
import { LOCK_LATE_OVERRIDE_BUFFS } from "./lockLateOverride";

// Only rules for which replayReductions prices a witnessed trigger using
// the prefix. A newly registered rule is ledger-only by default.
const prefixRules = new Set(
  ["152278", "444780", "373035", "63733", "390994", "200183"].map(
    (key) => EVENT_COOLDOWN_REDUCTIONS[key]!,
  ),
);
const prefixTargets = new Set([...prefixRules].flatMap((rule) => rule.targets));

export function hasPrefixReduction(id: string) {
  return prefixTargets.has(id);
}
export function isPrefixReduction(rule: IEventCooldownReduction) {
  return prefixRules.has(rule);
}

/** A directly observed cast resets all its targets unconditionally.
 * Reject any extra condition, even one the replay reader doesn't know yet. */
export function directResetTargets(id: string): readonly string[] {
  const rule = EVENT_COOLDOWN_REDUCTIONS[id];
  return rule?.seconds === Infinity &&
    rule.triggerCastIds.length === 1 &&
    rule.triggerCastIds[0] === id &&
    !rule.oneCharge &&
    Object.keys(rule).every((key) =>
      ["targets", "triggerCastIds", "seconds", "note"].includes(key),
    )
    ? Object.freeze([...rule.targets])
    : [];
}

function* rules() {
  for (const [spellId, relatedIds] of COMPANION_CAST_ROWS)
    yield {
      kind: "companion",
      source: "COMPANION_CAST_ROWS",
      spellId,
      relatedIds: [...relatedIds],
      leadMs: companionLeadMs(spellId),
    } as const;

  // Pool membership alone does not prove a spend: spendsSharedChargeOf
  // additionally checks canonical identity, successful cast and spec.
  const pools = new Map<string, string[]>();
  for (const [id, pool] of Object.entries(SHARED_CHARGE_CATEGORY)) {
    const members = pools.get(pool) ?? [];
    members.push(id);
    pools.set(pool, members);
  }
  for (const [pool, members] of pools)
    for (const spellId of members)
      yield {
        kind: "shared-charge",
        source: "SHARED_CHARGE_CATEGORY",
        spellId,
        relatedIds: members.filter((id) => id !== spellId),
        pool,
      } as const;

  for (const spellId of Object.keys(conditional.byTarget))
    for (const mod of conditionalCooldownsOf(spellId))
      yield {
        kind: "conditional",
        source: "conditionalCooldownsGenerated.byTarget",
        spellId,
        relatedIds: [mod.carrier],
        modifier: mod.kind,
      } as const;

  for (const [key, rule] of Object.entries(EVENT_COOLDOWN_REDUCTIONS)) {
    const replay = isPrefixReduction(rule)
      ? "prefix"
      : directResetTargets(key).length
        ? "direct-reset"
        : "ledger-only";
    for (const spellId of rule.targets)
      yield {
        kind: "refund",
        source: "EVENT_COOLDOWN_REDUCTIONS",
        spellId,
        key,
        relatedIds: [
          ...new Set([eventReductionOwner(key, rule), ...rule.triggerCastIds]),
        ],
        replay,
      } as const;
  }
  for (const [key, rule] of Object.entries(FREE_RECAST_WINDOWS))
    yield {
      kind: "free-recast",
      source: "FREE_RECAST_WINDOWS",
      spellId: rule.spellId,
      relatedIds: rule.windowAuraId ? [key, rule.windowAuraId] : [key],
      windowS: rule.windowS,
    } as const;

  for (const [source, table] of Object.entries({
    CAST_BORNE_AURA_IDS,
    SUMMON_BORNE_AURA_IDS,
  }))
    for (const [carrier, auras] of table)
      for (const spellId of auras)
        yield {
          kind: "borne-aura",
          source,
          spellId,
          relatedIds: [carrier],
        } as const;

  // These are actual copies on an ally, unlike a buff riding a summon or
  // a different cast on the holder. allyCopyEvidence must still observe it.
  for (const [spellId, wall] of Object.entries(MITIGATION_TABLE))
    if (isAllyCopyWallId(spellId))
      yield {
        kind: "copied-aura",
        source: "MITIGATION_TABLE.pctOnOthers",
        spellId,
        relatedIds: [],
        allyPct: wall.pctOnOthers!,
        toleranceMs: ALLY_COPY_PAIR_MS,
      } as const;
  yield {
    kind: "queue",
    source: "CAST_QUEUE_TOLERANCE_MS",
    spellId: null,
    relatedIds: [],
    toleranceMs: CAST_QUEUE_TOLERANCE_MS,
  } as const;

  for (const [spellId, relatedIds] of Object.entries(LOCK_LATE_OVERRIDE_BUFFS))
    yield {
      kind: "temporary",
      source: "LOCK_LATE_OVERRIDE_BUFFS",
      spellId,
      relatedIds: [...relatedIds],
    } as const;
}

export type MechanismRule =
  ReturnType<typeof rules> extends Generator<infer Rule> ? Rule : never;

let inventory: readonly MechanismRule[] | undefined;
/** Build lazily: replay only needs the small set of prefix-safe reductions. */
export function mechanismRules(): readonly MechanismRule[] {
  if (!inventory) {
    const rows = [...rules()];
    for (const row of rows) {
      Object.freeze(row.relatedIds);
      Object.freeze(row);
    }
    inventory = Object.freeze(rows);
  }
  return inventory;
}

/** Include both ends of the relationship. null selects global rules. */
export function mechanismRulesFor(id: string | null): readonly MechanismRule[] {
  return mechanismRules().filter(
    (rule) =>
      rule.spellId === id ||
      (id !== null && rule.relatedIds.some((other) => other === id)),
  );
}
