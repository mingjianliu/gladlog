/** Inventory of candidate mechanisms, not a claim that a unit owns them.
 * The ledger still resolves the holder, spec, time, aura and event evidence.
 * Keep the registered edges derived from the same tables as those readers. */
import conditional from "../data/conditionalCooldownsGenerated.json";
import { MITIGATION_TABLE } from "../data/mitigationData";
import { ashenRule, autoStrike, cooldownWaivers, grants, recoveryRules, setRules } from "../data/replayRechargeRules";
import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import {
  CONSUMED_BUFF_PRESS_COOLDOWNS,
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionOwner,
  FREE_RECAST_WINDOWS,
  type IEventCooldownReduction,
  TIME_SPIRAL_FREE_PRESSES,
} from "../data/talentScriptedCooldowns";
import { ALLY_COPY_PAIR_MS, isAllyCopyWallId } from "./allyCopyWall";
import { ascendanceRecovery } from "./ascendanceRecharge";
import { deathStrikeShield } from "./bloodShieldReceipt";
import { brewRules } from "./brewmasterRecharge";
import { CAST_QUEUE_TOLERANCE_MS } from "./castBarOutcomes";
import { COMPANION_CAST_ROWS, companionLeadMs } from "./castPress";
import { conditionalCooldownsOf } from "./cooldowns";
import { demonHunterReceiptRecoveries } from "./demonHunterReceiptRecharge";
import { demonHunterCastRecoveries } from "./demonHunterRecharge";
import { devourerRecovery } from "./devourerRecharge";
import { freezingShatterRecovery } from "./freezingShatterRecharge";
import { HAUNT_RECHARGE_ID } from "./hauntRecharge";
import { CAST_BORNE_AURA_IDS, SUMMON_BORNE_AURA_IDS } from "./hiddenPress";
import { serenityCastReductionKeys } from "./holyWordRechargeReplay";
import { LOCK_LATE_OVERRIDE_BUFFS } from "./lockLateOverride";
import { tempoRule } from "./maelstromRecharge";
import { pyrocosmRecharge } from "./pyrocosmRecharge";
import { sentinelIds, sentinelRecovery } from "./sentinelRecharge";
import { thunderlordRecovery } from "./thunderlordRecharge";
import { warriorRecoveries } from "./warriorRecharge";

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

  // In live replay these affect the estimate, never positive eligibility.
  // ledger records separate retrospective consumption. Join a scripted
  // estimate to its refund row by (key, spellId), not as another credit.
  yield {
    kind: "recovery-estimate",
    source: "autoStrike",
    ledger: false,
    spellId: autoStrike.target,
    relatedIds: [autoStrike.source, autoStrike.trigger],
    spec: autoStrike.spec,
    via: "cast-aura-cost",
    effect: "automatic",
    key: autoStrike.source,
  } as const;
  yield {
    kind: "recovery-estimate",
    source: "devourerRecovery",
    ledger: false,
    spellId: devourerRecovery.target,
    relatedIds: [...devourerRecovery.relatedIds],
    spec: devourerRecovery.spec,
    via: "cast-aura-energize",
    effect: "talent",
    key: devourerRecovery.key,
  } as const;
  for (const rule of [ascendanceRecovery, ...warriorRecoveries])
    yield {
      kind: "recovery-estimate",
      source: rule === ascendanceRecovery ? "ascendanceRecovery" : "warriorRecoveries",
      ledger: false,
      spellId: rule.target,
      key: rule.key,
      spec: rule.spec,
      relatedIds: [rule.key, ...rule.relatedIds],
      via: rule.via,
      effect: rule.effect,
    } as const;
  for (const path of demonHunterCastRecoveries)
    for (const spellId of path.rule.targets)
      yield {
        kind: "recovery-estimate",
        source: "demonHunterCastRecoveries",
        ledger: true,
        spellId,
        key: path.owner,
        spec: path.spec,
        relatedIds: [path.owner, ...path.rule.triggerCastIds],
        via: "cast",
        effect: path.kind,
      } as const;
  for (const path of demonHunterReceiptRecoveries)
    for (const spellId of path.targets)
      yield {
        kind: "recovery-estimate",
        source: "demonHunterReceiptRecoveries",
        ledger: true,
        spellId,
        key: path.key,
        spec: path.spec,
        relatedIds: [path.key, ...path.relatedIds],
        via: path.via,
        effect: path.kind,
      } as const;
  yield {
    kind: "recovery-estimate", source: "ashenRule", ledger: false,
    spellId: ashenRule.spellId, spec: ashenRule.spec, key: ashenRule.key,
    relatedIds: [ashenRule.key, ashenRule.flameShock], via: "same-target-renewal", effect: "talent",
    seconds: ashenRule.seconds,
  } as const;
  yield {
    kind: "recovery-estimate", source: "hauntRecharge", ledger: false,
    spellId: HAUNT_RECHARGE_ID, spec: "265", key: HAUNT_RECHARGE_ID,
    relatedIds: [HAUNT_RECHARGE_ID], via: "debuff-death", effect: "reset",
  } as const;
  yield {
    kind: "recovery-estimate", source: "sentinelRecovery", ledger: false,
    spellId: sentinelRecovery.target, spec: sentinelRecovery.spec, key: sentinelRecovery.source,
    relatedIds: sentinelIds(), via: "hostile-mark", effect: "talent",
    seconds: sentinelRecovery.seconds, pairMs: sentinelRecovery.pairMs,
  } as const;
  for (const rule of recoveryRules)
    for (const spellId of rule.targets)
      yield {
        kind: "recovery-estimate",
        source: "recoveryRules",
        ledger:
          !!EVENT_COOLDOWN_REDUCTIONS[rule.source]?.targets.includes(spellId),
        spellId,
        relatedIds: [...new Set([rule.source, ...rule.triggers, ...(rule.proc ? [rule.proc.talent, rule.proc.companion] : []), ...(rule.channel ? [rule.channel.id] : []),
          ...(rule.receipt ? [rule.receipt.cast, ...(rule.receipt.talent ? [rule.receipt.talent] : [])] : []),
          ...(rule.spend ? [rule.spend.aura] : []), ...(rule.ground ? [rule.ground.cast] : [])])],
        spec: rule.spec,
        via: rule.via,
        effect: rule.kind,
        key: rule.source,
        ranked: !!rule.rankFactors,
        ...(rule.receipt && { receiptMs: rule.receipt.maxMs, internalMs: rule.receipt.internalMs ?? 0 }),
      } as const;
  yield {
    kind: "recovery-estimate", source: "pyrocosmRecharge", ledger: false,
    spellId: pyrocosmRecharge.target, spec: pyrocosmRecharge.spec, key: pyrocosmRecharge.key,
    relatedIds: [pyrocosmRecharge.key, pyrocosmRecharge.glorious, pyrocosmRecharge.fireball,
      pyrocosmRecharge.meteorite, pyrocosmRecharge.phoenix, pyrocosmRecharge.combustion, pyrocosmRecharge.incandescence],
    via: "paired-proc", effect: "talent", seconds: pyrocosmRecharge.seconds,
  } as const;
  for (const rule of setRules)
    for (const spellId of rule.targets)
      yield {
        kind: "recovery-estimate",
        source: "setRules",
        ledger: false,
        spellId,
        relatedIds: [rule.source, rule.trigger, ...(rule.receipt ? [rule.receipt.aura, rule.receipt.hit] : [])],
        spec: rule.spec,
        via: rule.receipt ? "paired-proc" : rule.hit ? "damage" : "cast",
        effect: "reduce",
        key: rule.source,
        set: rule.set,
        pieces: rule.pieces,
      } as const;
  for (const r of brewRules)
    yield {
      ...r, kind: "recovery-estimate", source: "brewRules", ledger: false,
      spec: "268", relatedIds: [...r.relatedIds],
    } as const;
  for (const spellId of tempoRule.targets)
    yield {
      kind: "recovery-estimate", source: "tempoRule", ledger: false, spellId,
      spec: tempoRule.spec, key: tempoRule.key, relatedIds: tempoRule.relatedIds,
      via: "consumed-stack", effect: "talent",
    } as const;
  yield {
    kind: "recovery-estimate", source: "freezingShatterRecovery", ledger: true,
    spellId: freezingShatterRecovery.target, spec: freezingShatterRecovery.spec,
    key: freezingShatterRecovery.key, relatedIds: freezingShatterRecovery.relatedIds,
    via: "consumed-stack", effect: "talent",
  } as const;
  for (const r of cooldownWaivers)
    yield {
      kind: "recovery-estimate", source: "cooldownWaivers", ledger: false,
      spellId: r.spellId, key: r.source, relatedIds: [r.source, r.talent, r.duration.talentSpellId],
      spec: r.spec, via: "active-aura", effect: "waiver",
      durationMs: r.duration.untalentedBaseSeconds * 1000, durationTalent: r.duration.talentSpellId,
      addMsPerRank: r.duration.addSeconds * 1000,
    } as const;
  for (const [key, rule] of Object.entries(grants))
    for (const spellId of rule.buttons)
      yield {
        kind: "recovery-estimate",
        source: "grants",
        ledger:
          TIME_SPIRAL_FREE_PRESSES[key]?.spellIds.includes(spellId) ?? false,
        spellId,
        key,
        relatedIds: [key, ...(rule.anyTalent ?? [])],
        spec: rule.spec,
        via: "paired-removal",
        effect: "grant",
        ...(rule.set && { set: rule.set, pieces: 4 }),
      } as const;
  for (const [spellId, rule] of Object.entries(CONSUMED_BUFF_PRESS_COOLDOWNS))
    for (const spec of rule.ownedBySpecIds)
      yield {
        kind: "recovery-estimate",
        source: "CONSUMED_BUFF_PRESS_COOLDOWNS",
        ledger: true,
        spellId,
        spec,
        relatedIds: [...new Set([rule.ownerSpellId, rule.auraId])],
        key: rule.ownerSpellId,
        via: "paired-removal",
        effect: "reduce",
      } as const;
  for (const [key, rule] of Object.entries(EVENT_COOLDOWN_REDUCTIONS)) {
    // One talent can affect distinct buttons in different specializations.
    // An Arcane Orb estimate must not mark Frozen Orb as implemented.
    const estimated = (spellId: string) =>
      recoveryRules.some((r) => r.source === key && r.targets.includes(spellId)) ||
      serenityCastReductionKeys.some((source) => source === key) ||
      (key === thunderlordRecovery.key && spellId === thunderlordRecovery.target) ||
      demonHunterCastRecoveries.some(path => path.legacy === key && path.rule.targets.includes(spellId)) ||
      demonHunterReceiptRecoveries.some(path => ("legacy" in path ? path.legacy : path.key) === key && path.targets.includes(spellId)) ||
      (key === freezingShatterRecovery.key && spellId === freezingShatterRecovery.target) ||
      key === "79096" || // only receipted free finishers
      key === "455428" || // paired self barrier ends only
      key === "375777" ||
      key === "375777:pyre";
    const replay = (spellId: string) => isPrefixReduction(rule)
      ? "prefix"
      : directResetTargets(key).length
        ? "direct-reset"
        : estimated(spellId)
          ? "estimate-only"
          : "ledger-only";
    for (const spellId of rule.targets)
      yield {
        kind: "refund",
        source: "EVENT_COOLDOWN_REDUCTIONS",
        spellId,
        key,
        relatedIds: [
          ...new Set([
            eventReductionOwner(key, rule),
            ...rule.triggerCastIds,
            ...(rule.triggerSelfAuraAppliedNoCastIds ?? []),
            ...(rule.triggerCastTargetTicks?.tickIds ?? []),
            ...(rule.triggerHitIds ?? []),
            ...(rule.setBonus ? [rule.setBonus.bonusSpellId] : []),
          ]),
        ],
        replay: replay(spellId),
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

  yield {
    kind: "effect-receipt",
    source: "deathStrikeShield",
    spellId: deathStrikeShield.press,
    relatedIds: [deathStrikeShield.heal, deathStrikeShield.aura],
    spec: deathStrikeShield.spec,
    leadMs: deathStrikeShield.leadMs,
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
