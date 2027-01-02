import {
  AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { isNotMajorDefensive, isSurvivalWall } from "../data/abilityProfile";
import {
  AURA_ACTIVATION_PROVES_BUTTON_IDS,
  AURA_IS_THE_PRESS_IDS,
  AURA_ONLY_ACTIVATION_IDS,
  RECIPIENT_AURA_PRESS_IDS,
} from "../data/auraActivation";
import baselineDefensivesGenerated from "../data/baselineDefensivesGenerated.json";
import {
  castsOfEffectAura,
  castsOfTalentEffectAura,
  castsOwningEffectAura,
  effectAuraHitShare,
  effectAurasOfCast,
  effectAuraViaName,
  isCastOrEffect,
} from "../data/castEffectAuras";
import CD_RECAST_FLOORS from "../data/cdRecastFloorGenerated.json";
import {
  classSetPiecesOf,
  setBonusCooldownReduction,
  setPiecesWorn,
  wearsSetBonus,
} from "../data/classSetBonuses";
import { classMetadata } from "../data/classSpells";
import CONDITIONAL_COOLDOWNS from "../data/conditionalCooldownsGenerated.json";
import {
  costNormPhrase,
  CURATED_ABILITY_FACTS,
} from "../data/curatedAbilityFacts";
import { DISCOVERY_TAG_RULES } from "../data/discoveryRules";
import {
  passiveHasteFactorOf,
  ratingHasteFactorOf,
} from "../data/hasteRating";
import { isHasteScaledCooldown } from "../data/hasteScaledCooldowns";
import { isHealerHeldOffensive } from "../data/healerHeldOffensive";
import {
  healerSaveCdRoster,
  healerSaveCdStripDefensive,
} from "../data/healerSaveCd";
import { HEALER_SPECS } from "../data/healerSpecs";
import {
  immunityMaskStopsSchool,
  MITIGATION_TABLE,
} from "../data/mitigationData";
import { OVERRIDE_VARIANTS_GENERATED } from "../data/overrideVariantsGenerated";
import {
  OWN_COOLDOWN_SILENCE_IDS,
  specOwnsCooldownSilence,
} from "../data/ownCooldownSilences";
import { PVP_TALENT_POOL_GENERATED } from "../data/pvpTalentPoolGenerated";
import { PVP_TALENT_REPLACES_GENERATED } from "../data/pvpTalentReplacesGenerated";
import { OFFENSIVE_RACIAL_SPELL_IDS } from "../data/racialAbilities";
import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import {
  conditionalChargeCategoryOf,
  effectiveCooldownSeconds,
  getEnglishSpellName,
  spellEffectData,
} from "../data/spellEffectData";
import { CORPUS_COOLDOWN_PATCHES } from "../data/spellEffectOverrides";
import spellIdListsData, {
  ENEMY_IMMUNITY_SAVE_AURAS,
  ENEMY_ONLY_SAVE_IDS,
  isInvisibilityPress,
} from "../data/spellIdLists";
import { immunityCoversSpell, spellSchoolMask } from "../data/spellSchools";
import { hasOfficialTargeting, reachesAlly } from "../data/spellTargeting";
import { SpellTag } from "../data/spellTypes";
import { SUMMON_SPELL_IDS } from "../data/summonGenerated";
import { replacedSpellIds } from "../data/talentReplaces";
import { TALENT_REPLACE_VARIANT_IDS } from "../data/talentReplaceVariants";
import {
  allyCastTriggersFor,
  AURA_EXPIRY_LOG_SLACK_MS,
  consumedBuffPressCooldownFor,
  consumedBuffPressMs,
  eventReducedCooldownSeconds,
  eventReductionsFor,
  eventTriggersFor,
  FELBLADE_RETREAT_SPENDS,
  freeRecastWindowFor,
  FRENZIED_REGENERATION_STARLORD,
  hasFreeRecastWindow,
  idleCreditCapFor,
  type IEventTrigger,
  type IFreeRecastWindow,
  onInterruptReductionFor,
  ownStacksBefore,
  PER_PRESS_OWN_DOSE_MS,
  PER_PRESS_STACK_COOLDOWNS,
  STACKED_RATE_CARRIERS,
  TIME_SPIRAL_AURA_MS,
  TIME_SPIRAL_PAIR_MS,
  timeSpiralEchoMs,
  timeSpiralFreePressMs,
  timeSpiralPressInstantMs,
  unitsOwnedBy,
  upToCooldownPctFor,
  VERDANT_EMBRACE_PRIMACY,
} from "../data/talentScriptedCooldowns";
import {
  STUN_PURGE_GENERATED,
  USABLE_WHILE_CC_GENERATED,
  USABLE_WHILE_STUN_AURA_GENERATED,
} from "../data/usableWhileCcGenerated";
import { hpReadingMaxHp, hpReadingRowAt, hpReadingRows } from "./advancedActions";
import { allyCopyRecipient } from "./allyCopyWall";
import {
  auraIsThePressAt,
  auraOnlyActivationIdsAt,
  auraStandsForPressAt,
} from "./auraActivationEra";
import { auraHeldCooldownSeconds, COOLDOWN_FROM_AURA_END } from "./auraEndCooldown";
import {
  buildAuraIntervals,
  dropAuraRebroadcasts,
  type IAuraInterval,
  officialDurationS,
  SAVE_CAST_AURA_PAIR_S,
  supersededAuraBreaks,
} from "./auraIntervals";
import {
  AURA_MASTERY_ID,
  auraMasteryPressWallStartMs,
} from "./auraMasteryBranch";
import { REAPPLY_CAST_LEAD_MS } from "./auraRebroadcast";
import {
  auraRunCapOf,
  auraSurelyUpEndMs,
  auraSurelyUpUntilMs,
  type IAuraRunCap,
  nextAuraPressMs,
  otherEffectAurasOf,
} from "./auraSurelyUp";
import {
  buffDurationOfApplication,
  buffFullDurationForCaster,
} from "./buffDuration";
import {
  enemySourceIds,
  namedCannotCastIntervals,
} from "./cannotCastIntervals";
import { EMPOWER_MAX_HOLD_MS, empowerSpans } from "./castCommitSpans";
import {
  CAST_MISS_WINDOW_MS,
  CONTROL_EFFECT_MIN_HIT_SHARE,
  isControlCast,
} from "./castMissRows";
import {
  COMPANION_CAST_ROWS,
  companionRowOf,
  COPY_CAST_IDS,
  isCompanionCastRow,
  isFormReshiftCast,
  isNoPressRow,
  radianceRows,
  radianceTrigger,
} from "./castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS, CAST_ROW_LAG_MAX_MS } from "./castRowLag";
import { feignDeathUnconsciousMs } from "./castStopEvidence";
import { combatMemo, identityToken, roundFingerprint } from "./combatMemo";
import { isGhostAtRenderSecondOf, isStasisReplayCast } from "./combatStates";
import { eradicatePressMs } from "./demonHunterEradicate";
import {
  formCooldownSeconds,
  isPressOutsideForm,
  withoutFormRestatements,
} from "./demonHunterFormCooldown";
import {
  demonHunterHasteScaled,
  demonHunterHasteWindows,
} from "./demonHunterHaste";
import { interruptPressCooldownSeconds } from "./enemyInterrupts";
import { epochWeakMap } from "./epochCache";
import { castlessImmunityPressesMs, hiddenPressEarliestMs, hiddenPressMs, isCastBorneAuraAt, isPressVariantOf } from "./hiddenPress";
import {
  incomingPressureEvents,
  isRedistributedDamageRow,
} from "./incomingPressure";
import type { LogInstant } from "./logEra";
import type { ILogDatedNumber } from "./logEra";
import { UNDATED_LOG_INSTANT } from "./logEra";
import { logInstantOf } from "./logEra";
import { logDatedAt, logDatedNumberAt } from "./logEra";
import { distanceBetween, getUnitPositionAtTime } from "./losAnalysis";
import {
  auraOffensiveActiveAt,
  castRowActivationMs,
  type IAuraOccurrenceResult,
  METAMORPHOSIS_PRESS_CAST_IDS,
  OFFENSIVE_AURA_EVIDENCE,
  ownedEffectLifeOfRow,
  ownedEffectLivesOf,
} from "./offensiveAuraOccurrences";
import {
  OVERRIDE_VARIANT_SHARES_BY_ERA,
  ownCooldownVariantOf,
  variantSharesCooldownAt,
} from "./overrideVariantEra";
import { petPressedSaveRows } from "./petPressedSaves";
import { INTERP_MAX_GAP_MS } from "./positionSampling";
import { isProcOwnActivationAt } from "./procTriggeredCast";
import { recordProductionFailure } from "./productionDiagnostics";
import { fmtTime, toRenderSecond } from "./renderGrid";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { buildRosterSides, type RosterSides } from "./rosterSide";
import { roundDamageEndMs, roundEndMs } from "./roundEnd";
import { creditsForPress, spentFromPressOn } from "./sameInstantCredit";
import {
  isSpecGatedOffensiveFor,
  OFFENSIVE_CD_SPELL_IDS,
  offensiveEffectCdId,
} from "./spellDanger";
import { ccMechanicOf } from "./spellMechanics";
import {
  askedTarget,
  both,
  cutAtRow,
  heldEntry,
  holderOf,
  ledgerSays,
  PROVEN,
  type Readiness,
  reading,
  type Say,
  sayingHeld,
  type StackAsk,
  type StackCut,
  stackEver,
  stackOn,
  stackProvider,
  stackReads,
  stackRoundOf,
  stackStretches,
  stackThroughout,
  STANDING,
  unheld,
  withinStack,
} from "./stackReadiness";
import { swiftRecallTriggers } from "./swiftRecall";
import {
  CD_TALENT_MODIFIERS,
  DATED_COOLDOWN_VALUES,
  type ICDModifier,
  PER_RANK_COOLDOWN_TALENTS,
  RULED_COOLDOWN_VALUES,
  specPassiveOwned,
} from "./talentModifiers";
import { talentModifierOwnershipOf } from "./talentOwnership";
import { unitLogInstant } from "./talents";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  getPlayerTalentGrantedButtonIds,
  getPlayerTalentRanks,
  getSpecTalentTreeSpellInfo,
  hasValidTalentPurchases,
  talentsOf,
} from "./talents";
import { equippedBadgeCount, GLADIATOR_BADGE_SPELL_ID } from "./trinketType";
import {
  deathTeardownWindowsMs,
  firstDeathMs,
  removedInDeathTeardown,
} from "./unitDeath";

export const MAJOR_DEFENSIVE_IDS = new Set<string>(
  (spellIdListsData as unknown as { externalOrBigDefensiveSpellIds?: string[] })
    .externalOrBigDefensiveSpellIds ?? [],
);

// H11: defensives that can be cast on a teammate (not just self). Used to avoid suggesting
// self-only tools (e.g. Barkskin) as "cheaper" alternatives when the annotated cast was an
// external thrown on an ally — a self-only tool can't help that ally.
const EXTERNAL_DEFENSIVE_IDS = new Set<string>(
  spellIdListsData.externalDefensiveSpellIds as string[],
);

/**
 * B112/B127: true when a big personal defensive is SELF-ONLY (cannot be cast on an ally) — e.g.
 * Divine Shield, Ice Block, Obsidian Scales, Barkskin. Such a cast logs whatever unit the caster was
 * targeting at the time (often an enemy, or an ally being healed) as its "target", so the timeline
 * must render it as (self) with the caster's own HP — never "→ <enemy>"/"→ <ally>" with that unit's
 * HP. Defined as a major/big defensive that is NOT in the ally-castable external set; this is
 * deliberately conservative (only known big defensives) so an external missing from the list is never
 * mis-rendered as self.
 */
export function isSelfOnlyDefensive(spellId: string): boolean {
  return (
    MAJOR_DEFENSIVE_IDS.has(spellId) && !EXTERNAL_DEFENSIVE_IDS.has(spellId)
  );
}

/**
 * GH #150 (2026-11-07): the three healing cooldowns the old hand copy of
 * `externalOrBigDefensiveSpellIds` carried — and the derived list no longer
 * does — keep rendering on the caster. Their cast row names whatever unit the
 * healer had selected; Divine Hymn and Tranquility then take the B136
 * team-heal branch (lowest friendly HP), Apotheosis (a self buff) the
 * caster's own. Without this a Divine Hymn cast with a healthy ally selected
 * read `→ ally (100% HP)` (codex review of the #150 diff).
 */
export const CASTER_RENDERED_HEAL_CD_IDS: ReadonlySet<string> = new Set([
  "64843", // Divine Hymn
  "740", // Tranquility
  "200183", // Apotheosis
]);

/**
 * Triage 2026-09-29, hp-state F-S1: should a `[YOU] [CD]` line render on the
 * caster (`self: N% HP`) whatever unit the cast was logged against?
 * `isSelfOnlyDefensive` answers it for the big-defensive roster only, so an
 * officially self-only Defensive outside that roster — Survival of the
 * Fittest 264735, whose cast line names the hunter's current target while
 * the aura lands on the hunter and the pet — rendered `→ <enemy> (that
 * unit's HP)`. The second arm is official data: a defensive-class cooldown
 * (`DEFENSIVE_CLASS_IDS`) whose DB2 targeting is known and reaches no ally.
 * A runtime-injected cooldown (Ultimate Penitence 421453) is in neither set
 * and keeps its logged target. That target is the cast row's, not always
 * where the channel's damage went (work order 2026-10-14d #2, f94a7604: the
 * row names a hunter who took one bolt) — the [ENEMY DEF] clause reads the
 * damage (`enemyDef.ts` `channelTargetClause`).
 */
export function rendersOnCaster(spellId: string): boolean {
  return (
    isSelfOnlyDefensive(spellId) ||
    CASTER_RENDERED_HEAL_CD_IDS.has(spellId) ||
    (DEFENSIVE_CLASS_IDS.has(spellId) &&
      hasOfficialTargeting(spellId) &&
      !reachesAlly(spellId))
  );
}

/** True if this defensive can be cast on an ALLY (an external). A Defensive-tagged CD that is NOT
 *  ally-castable cannot save a teammate — used to drop self-only red-herrings from teammate-death traces.
 *  NOTE (GH #28): this is the narrow "can I TARGET it on an ally" question. For "would pressing it help
 *  the ally at all" (area effects like Rallying Cry reach allies without being castable on one) use
 *  `canHelpAnotherUnit` below — mixing the two is what produced the false accusations. */
export function isAllyCastableDefensive(spellId: string): boolean {
  return EXTERNAL_DEFENSIVE_IDS.has(spellId);
}

/**
 * GH #28 (2026-08-22, user report): 「我玩牧师,绝望祷言全场没用,然后我队友生命垂危的时候我应该用 —— 这技能
 * 只能给自己加血。」Can pressing this cooldown help a unit OTHER than the caster? Every "you had X and your
 * teammate died / dropped to N%" surface must gate on this, or the coach demands a self-heal be spent on
 * somebody else's health bar.
 *
 * This is the exact mirror of the #25-1 fix (`SELF_CAST_NOOP_EXTERNAL_IDS` /
 * `selfCastNoopAnnotatedName`, 2026-08-19), which stopped the ledger from suggesting an ALLY-ONLY external
 * (Blessing of Sacrifice) as self-defence. That fix handled "an external cannot save you"; this one handles
 * "a personal defensive cannot save them" — the same fact, the other direction. Nobody had noticed the
 * second half for three years.
 *
 * The four layers, official data first (CLAUDE.md 正式数据优先于启发式):
 *  1. `reachesAlly` — DB2 `SpellEffect.ImplicitTarget`, generated. Targeted externals, party/raid auras
 *     (Rallying Cry, Aura Mastery) and ally-healing channels (Tranquility, Divine Hymn) all pass here.
 *  2. `isTeamHealCD` — the existing team-heal registry, kept as a floor for anything the official targeting
 *     cannot see (a heal that lands through a summon/totem).
 *  3. `THROUGHPUT_EMPOWER_DEFENSIVE_IDS` — Defensive-TAGGED cooldowns that actually empower the caster's own
 *     output (Apotheosis empowers Holy Words). Officially self-targeted, but pressing one absolutely helps
 *     the ally being healed, so it must not be filtered.
 *  4. Anything that is not a defensive-class cooldown at all is out of this gate's jurisdiction: CC and
 *     offensive cooldowns are peels — "you sat on Paralysis while your partner was at 26%" is legitimate
 *     coaching, and the corpus scan behind this fix measured 15 such events that must survive it.
 */
export function canHelpAnotherUnit(spellId: string, tag?: string): boolean {
  if (reachesAlly(spellId)) return true;
  if (TEAM_HEAL_CD_IDS.has(spellId)) return true;
  if (THROUGHPUT_EMPOWER_DEFENSIVE_IDS.has(spellId)) return true;
  if (saveRoleReachesAlly(spellId)) return true;
  // Layer 4. `tag` is the caller's own IMajorCooldownInfo.tag when it has one,
  // and it takes precedence over the id set — because the id set is built from
  // the STATIC classMetadata, and two paths add Defensive-tagged cooldowns at
  // runtime that it therefore cannot contain:
  //   · extractMajorCooldowns' per-unit injection (Ultimate Penitence 421453,
  //     pushed onto the Priest catalog at :1128 — a personal absorb; measured
  //     7 cd-hoarded events in 250 matches citing it over a TEAMMATE's crisis
  //     before this argument existed), and
  //   · discoveryRules' name regexes (Spiritwalker's Grace 79206 / Spirit Walk
  //     58875 pick up a Defensive tag from `/spirit/`).
  // Without the hint those fall through to "not a defensive → not this gate's
  // business" and sail straight past the GH #28 filter.
  // 2026-08-23(DPS 视角实测补洞):tag 与 id 集合都可能认不出一个防御 CD ——
  // Berserker Shout 384100 既不在静态 classMetadata(它走名字正则发现)、tag 也不是
  // Defensive,却officially 带四个机制免疫,是货真价实的自保墙;它因此从这一层溜过去,
  // 405 个 DPS 回合里造成 2 条「自保墙救队友」。第三个判据用官方画像兜底:
  // **官方说它是墙(减伤/吸收/免疫任一),就按防御类管辖**,与 tag 和名单无关。
  const isDefensiveClass =
    tag === "Defensive" ||
    DEFENSIVE_CLASS_IDS.has(spellId) ||
    isSurvivalWall(spellId);
  return !isDefensiveClass;
}

/** The role tag of a deferral shield (`DEFERRAL_SHIELD_DAMAGE_IDS`): it heals
 * nothing — part of each hit on its target is held back and lands later as
 * that unit's own periodic damage. Legended where it is rendered
 * (`formatTimeline.ts`). How the mitigation table prices it (50 %, user
 * decision 2026-07-30) is not this tag's concern. */
export const DEFERRAL_ROLE_TAG = "delays damage on its target";

/**
 * B113/B130: role tags for throughput / mana / mobility / modifier cooldowns that reach the timeline
 * (often via the B38 [YOU] [CD] promotion) without a survival/defensive context. Absent a role, the
 * model invents mechanics — e.g. calling Restoral (a heal+cleanse CD) a "stun break", or equating a cheap
 * modifier (Tip the Scales) with a 90–240s emergency CD. Each tag is a short, factual role descriptor
 * appended to the CD's timeline line so the model reasons about what the CD actually does. Keep these
 * conservative and correct — a wrong role is worse than none.
 */
export const CD_ROLE_TAGS: Record<string, string> = {
  // Mistweaver Monk (B113)
  // Restoral — a team heal that also cleanses poison and disease (DB2
  // healsOthers; round-1 retest idx 0: 8 heals, 4 poison dispels and no
  // ENERGIZE in 06356dd9 — "mana" was the 2026-07 port's guess); NOT a
  // defensive/CC
  "388615": "heal+cleanse CD",
  "325197": "healing CD", // Invoke Chi-Ji, the Red Crane — healing throughput
  "116680": "heal amplifier", // Thunder Focus Tea — empowers the next heal; not a defensive
  // Preservation Evoker (B130)
  // Time Dilation — FT F01: read "ally heal-over-time" until 2026-10-11. It
  // heals nothing (141470d0: 0 heal rows under 357170, 934 SPELL_ABSORBED by
  // it, 159 ticks of its deferred damage 361029); the deferral table already
  // said so, and `test/ported/cooldowns.test.ts` now ties this tag to it.
  "357170": DEFERRAL_ROLE_TAG,
  "370553": "cast-time modifier", // Tip the Scales — makes next Empower instant; cheap modifier
  "358267": "mobility", // Hover — cast while moving; not a defensive
  // Windwalker / Mistweaver (W1g 2026-09-26)
  "119996": "escape (teleports to the spirit)", // Transcendence: Transfer
};

/** Returns a role descriptor for a throughput/modifier CD, or undefined if none is tagged. */
export function cdRoleTag(spellId: string): string | undefined {
  return CD_ROLE_TAGS[spellId];
}

/**
 * Defensives the user ruled RESPONSE-ONLY outside the healer save roster
 * (which carries the healers' own, Barkskin / Frenzied Regeneration): a press
 * answers the owner's own crisis, but no accusation names it. Feign Death
 * 5384 (ruling 2026-09-30, triage R13 / A9-3): not an ally save
 * (`canHelpAnotherUnit` false — aura 66 on the caster) and 60 % of its 20,704
 * archive activations are not self-saves (median HP 84 %: CC dodges, target
 * drops), so naming it "ready" would be noise (A9-EVIDENCE §3). Registered
 * in curatedIdRegistry.
 */
export const RESPONSE_ONLY_DEFENSIVE_IDS: ReadonlySet<string> = new Set([
  "5384", // Feign Death — Hunter
]);

/**
 * Catalog defensives a spec owns WITHOUT a talent: spec id → spell ids
 * (triage 2026-09-29 cd-hoarded F-W6, user ruling 2026-09-30 C4). The ledger's
 * baseline branch kept an ability that is in no talent tree only on a
 * PvP-talent pick or a cast in THIS round, so a round where the player never
 * pressed Divine Shield lost it from the loadout, `[UNUSED]`, [RES] `rdy` and
 * cd-hoarded's ready set (06bb9860 round 5, cast in rounds 1–4).
 *
 * Official, not hand-typed: `data/baselineDefensivesGenerated.json`
 * (genBaselineDefensives.ts — catalog Defensive, cooldown ≥ MIN_CD_SECONDS,
 * in no talent tree of the spec, and DB2 SpecializationSpells for the spec or
 * SkillLineAbility on the class line with AcquireMethod ≠ 3). Response-only
 * buttons are left out: Feign Death keeps its own aura proof and is never
 * named as held. Not covered (DB2 does not prove them this way; none is
 * guessed in): Lay on Hands 471195, Fortifying Brew 115203, Blessing of
 * Spellwarding 204018, Anti-Magic Shell 410358 — the first two are talents
 * whose entry carries another id and are proven from the unit's talents
 * since 2026-10-13 (`extractMajorCooldowns` → `talentsGrantButton`).
 * Registered in curatedIdRegistry.
 */
export const BASELINE_DEFENSIVE_BY_SPEC: Readonly<
  Record<string, readonly string[]>
> = Object.fromEntries(
  Object.entries(
    (
      baselineDefensivesGenerated as {
        bySpec: Record<string, Array<{ id: string }>>;
      }
    ).bySpec,
  ).map(([spec, rows]) => [
    spec,
    rows.map((r) => r.id).filter((id) => !RESPONSE_ONLY_DEFENSIVE_IDS.has(id)),
  ]),
);

/**
 * Defensives pressed ON AN ENEMY — DB2 ImplicitTarget 6, UNIT_TARGET_ENEMY,
 * on a real effect row (Touch of Karma): one is "ready" only with a living
 * enemy in reach (`enemyTargetReaches`). Official, from
 * `baselineDefensivesGenerated.json`'s `enemyTargetDefensives`
 * (genBaselineDefensives.ts, both directions asserted). Codex review of
 * cd-hoarded F-W6, round 6: a rooted Windwalker was accused of holding
 * Karma with the only enemy 40 yd away.
 */
export const ENEMY_TARGET_DEFENSIVE_IDS: ReadonlySet<string> = new Set(
  (
    baselineDefensivesGenerated as {
      enemyTargetDefensives: Array<{ id: string }>;
    }
  ).enemyTargetDefensives.map((r) => r.id),
);

/**
 * Ally effects the game grants only with a PvP talent: cast id → talent.
 * Mass Invisibility 414664 (user ruling 2026-09-30, triage R13 / A9-2): its
 * DB2 targets are the caster-centred friendly area (so `reachesAlly` is
 * true), but the description's "does not affect allies in combat" is lifted
 * only by `$?a415945` Improved Mass Invisibility — every-6 archive: 54 % of
 * 6,241 in-combat casts with 415945 cover a friendly player, 30 of 260
 * without (A9-EVIDENCE §2). Read by `extractMajorCooldowns` (per-player
 * `allyReach: false`) and so by `cdCanHelpAnotherUnit`. Registered in
 * curatedIdRegistry.
 */
export const ALLY_REACH_REQUIRES_PVP_TALENT: Readonly<Record<string, string>> =
  {
    "414664": "415945", // Mass Invisibility ← Improved Mass Invisibility
  };

/**
 * The other direction (user ruling 2026-10-23, fact4 D57): a self-only wall
 * a talent lets its caster put on an ally — cast id → talent. Obsidian Scales
 * 363916 ← Lifecinders 444322 (the Flameshaper node; `MITIGATION_TABLE`'s
 * `pctOnOthers` note: 512 holders' cells put 48.9 % of their applications on
 * others, 6 Draconic Instincts cells 0 %). Read by `extractMajorCooldowns`
 * (per-player `allyReach: true`). Registered in curatedIdRegistry.
 */
export const ALLY_REACH_GRANTED_BY_TALENT: Readonly<Record<string, string>> = {
  "363916": "444322", // Obsidian Scales ← Lifecinders
};

/** Talent reach override. Null means ordinary targeting applies with the
 * known talent list. Undefined means there is no known talent decision. */
export function cooldownTalentAllyReach(
  spellId: string,
  talents: Pick<IPlayerTalentIdSets, "talentedSpellIds" | "pvpTalentIds">,
  pvpTalentsKnown: boolean,
): boolean | null | undefined {
  const requires = ALLY_REACH_REQUIRES_PVP_TALENT[spellId];
  if (
    requires !== undefined &&
    pvpTalentsKnown &&
    !talents.pvpTalentIds.has(requires)
  ) {
    return false;
  }
  const grants = ALLY_REACH_GRANTED_BY_TALENT[spellId];
  if (grants !== undefined && talents.talentedSpellIds !== null) {
    return talents.talentedSpellIds.has(grants) ? true : null;
  }
  return requires !== undefined && pvpTalentsKnown ? null : undefined;
}

/**
 * What a line says beside a self-only cooldown this player can put on an
 * ally through a talent (`ALLY_REACH_GRANTED_BY_TALENT`, `allyReach: true`):
 * `on an ally — Lifecinders`. `[DEFENSIVE AVAILABLE]` prints it for another
 * unit's death; `checkSelfOnlyDefensiveClaims` reads it back (user ruling
 * 2026-10-27: name the talent). Undefined when the cooldown's reach is not a
 * talent's.
 */
export function allyReachTalentNote(cd: {
  spellId: string;
  allyReach?: boolean;
}): string | undefined {
  if (cd.allyReach !== true) return undefined;
  const talentId = ALLY_REACH_GRANTED_BY_TALENT[cd.spellId];
  if (talentId === undefined) return undefined;
  return `on an ally — ${getEnglishSpellName(talentId, "") || talentId}`;
}

/** `canHelpAnotherUnit` for THIS player's cooldown: the id-level answer, and
 * not when the player lacks the talent that grants the ally effect
 * (`allyReach: false`), and yes when a talent of theirs grants it
 * (`allyReach: true`). The one reader for a ledger entry. */
export function cdCanHelpAnotherUnit(cd: {
  spellId: string;
  tag?: string;
  allyReach?: boolean;
}): boolean {
  if (cd.allyReach === true) return true;
  return cd.allyReach !== false && canHelpAnotherUnit(cd.spellId, cd.tag);
}

/** F20 D1: can this cooldown save the unit in danger? Its holder
 * (`recipientIsHolder`) unless it is an external that cannot target its
 * caster (`SELF_CAST_NOOP_EXTERNAL_IDS` — Blessing of Sacrifice offered to the
 * dying paladin himself, 002d2573 1:22); another unit when
 * `cdCanHelpAnotherUnit`. The one predicate for every "a save X could have
 * pressed for Y" reader (kill sequence, cd-hoarded, [CD PRIOR], burst
 * decision points, [DEATH] Unused). */
export function cdHelpsRecipient(
  cd: { spellId: string; tag?: string; allyReach?: boolean },
  recipientIsHolder: boolean,
): boolean {
  return recipientIsHolder
    ? !SELF_CAST_NOOP_EXTERNAL_IDS.has(cd.spellId)
    : cdCanHelpAnotherUnit(cd);
}

/** Survival Tactics, the Hunter PvP talent that makes Feign Death a save
 * (its 202748 absorb). */
export const SURVIVAL_TACTICS_TALENT_ID = "202746";

/**
 * T24 ruling R05 (2026-11-08): is this cooldown a death save its holder left
 * unpressed? Feign Death is one only with Survival Tactics — without the PvP
 * talent the feign still spends the cooldown (`auraOnlyActivationSeconds`
 * reads its `UNIT_DIED … unconscious=1` row) but shields nobody, so the
 * `[DEATH] (Unused: …)` list and `[DEFENSIVE AVAILABLE]` leave it out unless
 * the hunter provably holds the talent (COMBATANT_INFO, or its aura seen
 * this round). Every other cooldown: yes.
 */
export function cdIsDeathSaveOf(
  cd: { spellId: string },
  holder: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "auraEvents">>,
): boolean {
  if (cd.spellId !== FEIGN_DEATH_CAST_ID) return true;
  const auras = AURA_ONLY_ACTIVATION_IDS[FEIGN_DEATH_CAST_ID] ?? [];
  if ((holder.auraEvents ?? []).some((a) => auras.includes(a.spellId)))
    return true;
  return (
    talentModifierOwnershipOf(holder, SURVIVAL_TACTICS_TALENT_ID) === "yes"
  );
}

/**
 * B136: team-wide healing throughput CDs. These have no single target, so the timeline would
 * otherwise render the CASTER's own HP (usually ~100%), making the model read the cast as
 * "premature". For these the relevant context is the lowest-HP ally at cast time, not the healer.
 */
export const TEAM_HEAL_CD_IDS = new Set<string>([
  "64843", // Divine Hymn — Holy Priest
  "115310", // Revival — Mistweaver Monk
  "363534", // Rewind — Preservation Evoker
  "359816", // Dream Flight — Preservation Evoker
  "388615", // Restoral — Mistweaver Monk
  "325197", // Invoke Chi-Ji, the Red Crane — Mistweaver Monk
  "740", // Tranquility — Restoration Druid
  "108280", // Healing Tide Totem — Restoration Shaman
  // Emerald Communion — Preservation Evoker PvP talent. User ruling
  // 2026-09-30 (triage R13 / A9-1: "is a save"). Game-Behaviour evidence
  // (runs/triage-2026-09-29/probes/a9/A9-EVIDENCE.md §1): the cast's own
  // effects all target the caster, so `reachesAlly(370960)` is false, but its
  // overheal is re-cast as 370984 (Effect 10 HEAL, ImplicitTarget 21 = ally,
  // 40 yd, unconditional text); every-6 archive: 1,496 of 1,582 casts
  // (94.6 %) land 370984 on another unit, median 700k per cast, 68 % reach an
  // ally under 50 % HP.
  "370960",
]);

/** True for team-wide healing CDs whose timeline context should be the lowest ally, not the caster. */
export function isTeamHealCD(spellId: string): boolean {
  return TEAM_HEAL_CD_IDS.has(spellId);
}

/**
 * Team saves — the user ruling of 2026-09-26 ("a team save by any friendly
 * answers the crisis", cd-hoarded): the team-wide heals above plus the
 * group walls. Codex review of a75d53a2: that ruling was wired to
 * `isTeamHealCD`, which has none of the walls it named (Spirit Link, Barrier,
 * Aura Mastery), so those presses never answered. Registered.
 */
export const TEAM_SAVE_CD_IDS: ReadonlySet<string> = new Set<string>([
  ...TEAM_HEAL_CD_IDS,
  "98008", // Spirit Link Totem — Restoration Shaman
  "62618", // Power Word: Barrier — Discipline Priest
  "31821", // Aura Mastery — Holy Paladin
  "51052", // Anti-Magic Zone — Death Knight
  "97462", // Rallying Cry — Warrior
  "196718", // Darkness — Demon Hunter
  "374227", // Zephyr — Evoker
]);

export function isTeamSaveCD(spellId: string): boolean {
  return TEAM_SAVE_CD_IDS.has(spellId);
}

/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
// 2026-08-21 S2 corpus scan (10,682 matches): removed Diffuse Magic 122783, Dampen Harm 122278, Earthen Wall 201633, Netherwalk 196555, Rapture 47536 — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const ADDITIONAL_OVERLAP_DEFENSIVE_IDS = new Set<string>([
  "108416", // Dark Pact (Warlock)
  "5277", // Evasion (Rogue)
  "184662", // Shield of Vengeance (Paladin)
  "145629", // Anti-Magic Zone (DK)
  "62618", // Power Word: Barrier (Priest)
  "374348", // Renewing Blaze (Evoker)
  "98008", // Spirit Link Totem (Shaman)
]);

const ALL_MAJOR_DEFENSIVE_IDS = new Set<string>([
  ...MAJOR_DEFENSIVE_IDS,
  ...ADDITIONAL_OVERLAP_DEFENSIVE_IDS,
]);

/**
 * Every id this repo treats as a defensive-class cooldown: the classMetadata
 * `Defensive` tag UNION the major-defensive id lists. Both halves are load
 * bearing — the 250-match verification run for GH #28 caught Ice Barrier
 * (11426) leaking a `[DEFENSIVE AVAILABLE]` line at a TEAMMATE's death because
 * it is Defensive-tagged but is not in `externalOrBigDefensiveSpellIds`, so an
 * id-list-only membership test read it as "not a defensive, out of
 * jurisdiction" and waved it through.
 */
const DEFENSIVE_CLASS_IDS = new Set<string>([
  ...classMetadata.flatMap((cls) =>
    cls.abilities
      .filter((ability) => ability.tags.includes(SpellTag.Defensive))
      .map((ability) => ability.spellId),
  ),
  ...ALL_MAJOR_DEFENSIVE_IDS,
]);

/**
 * Unconditional hand-written gap layer for USABLE_WHILE_CC_SPELL_IDS: spells
 * confirmed usable while stunned that USABLE_WHILE_CC_GENERATED.stunned (DB2
 * SpellMisc.Attributes, <=2-bit OR-union, restricted to the observed corpus —
 * see usableWhileCcGenerated.ts) doesn't cover yet. Each entry needs its own
 * source, same as drCategories.ts' hand gap. Signed record for every entry
 * lives in curatedAbilityFacts.ts (kind "usable_while_cc_gap").
 *
 * - "498"/"403876" Divine Protection (Paladin, incl. talent-cloned id) —
 *   wowhead's "Allow While Stunned by Stun Mechanic" attribute flag + 748
 *   observed casts-in-stun in the corpus + the user's own-class confirmation
 *   (2026-08-14).
 * - "51490" Thunderstorm (Shaman) — same wowhead flag shape as 498/403876
 *   (attribute sits on the base spell, outside the generated table's adopted
 *   2-bit union) + 321 observed casts-in-stun in the corpus + a negative-result
 *   search across all 3 shaman PvP-talent pools and community guides found no
 *   gating talent, i.e. this is unconditional, not the conditional-layer
 *   candidate it was first suspected to be (Task 6, 2026-08-14 user sign-off).
 *   Shim total: 470 → 471.
 */
export const USABLE_WHILE_CC_GAP_IDS = new Set<string>([
  // 2026-09-04 (BACKLOG #41 (8)): EMPTY. 498 / 403876 / 51490 are now covered
  // by the named bit 378 "Allow While Stunned by Stun Mechanic" that the
  // generator reads directly; the signed usable_while_cc_gap facts remain as
  // the record and curatedFacts.test.ts now pins them INSIDE the generated
  // set instead of inside this layer. Kept as an (empty) export so a future
  // genuine gap has a place to live with the same wiring test.
]);

/**
 * Hand gap layer for the FEARED dimension: break-out abilities the attribute
 * system does not express — Will of the Forsaken removes fear and is
 * castable while feared, but carries no 177 "Allow While Fleeing". Each entry
 * needs a signed record in curatedAbilityFacts.ts (kind
 * "usable_while_feared_gap"); genUsableWhileCc exempts the same ids from its
 * anchor gate (ANCHOR_HAND_EXEMPTIONS). No pipeline consumer yet — the
 * feared / confused dimensions exist as data since 2026-09-04, wiring them
 * into an accusation is a value-gate question (BACKLOG #41 (8)).
 */
export const USABLE_WHILE_FEARED_GAP_IDS = new Set<string>(["7744"]);

/** Usable while feared: named bit 177 over the observed corpus ∪ hand gap. */
export const USABLE_WHILE_FEARED_SPELL_IDS = new Set<string>([
  ...USABLE_WHILE_CC_GENERATED.feared,
  ...USABLE_WHILE_FEARED_GAP_IDS,
]);

/** Usable while confused (disoriented): named bit 178 over the observed corpus. */
export const USABLE_WHILE_CONFUSED_SPELL_IDS = new Set<string>([
  ...USABLE_WHILE_CC_GENERATED.confused,
]);

/** Usable inside a stun AURA of another mechanic (Freezing Trap, Paralysis,
 * Gouge, Sap, Imprison, Cyclone — `controlStateOf` "stunAura"): named bit 163
 * "Allow While Stunned" itself; the 378-only buttons (Pain Suppression,
 * Guardian Spirit, Divine Protection, Thunderstorm) are let through by a
 * mechanic-stun alone. Pipeline T659, user ruling R218. */
export const USABLE_WHILE_STUN_AURA_SPELL_IDS: ReadonlySet<string> =
  USABLE_WHILE_STUN_AURA_GENERATED;

/**
 * Buttons that END a control from inside it and carry no usable-while
 * attribute: the designed breakers the user ruled usable there (pipeline
 * T659, ruling R219, 2026-12-09). Each counts under a control whose mechanic
 * is on the button's own DB2 mechanic-immunity aura (aura 77 —
 * `explicitlyBreaksMechanic`), which is where the logs show it ending one
 * (605 | 1215, presses in the control's last 100 ms, t639Count Table 4):
 *  - Berserker Shout 384100 / Berserker Rage 18499 — fear 240 | 150 and
 *    38 | 19, Sap 12 | 8, Gouge / Paralysis 12 | 7, Incapacitating Roar
 *    17 | 15 and 5 | 1 (DB2 mechanics 5, 14, 30);
 *  - Lichborne 49039 — fear 123 | 61, Sleep Walk 5 | 3, Mind Control 6 | 0;
 *    Will of the Forsaken 7744 — fear 290 | 239, sleep 55 | 67, Mind Control
 *    8 | 6 (DB2 mechanics 1, 5, 10).
 * 17 such presses were read against their raw rows: the control's
 * SPELL_AURA_REMOVED is in the press's own millisecond or up to 11 ms before
 * it, never a BROKEN.
 * Not every aura-77 spell belongs here — the immunity says nothing about the
 * button being pressable inside the control. Add one only with a ruling and
 * the same two legs (the DB2 mechanic and presses that end the control).
 * Registered in curatedIdRegistry.
 */
export const CONTROL_ENDING_BUTTON_IDS: ReadonlySet<string> = new Set([
  "384100", // Berserker Shout
  "18499", // Berserker Rage
  "49039", // Lichborne
  "7744", // Will of the Forsaken
]);

const EVERY_SCHOOL_MASK = 0x7f;

/**
 * Spells DB2's immunity route nominates that are NOT taken into the
 * usable-while-stunned table — user ruling U-T1b (2026-10-06): "只收用户点名
 * 的四个(圣盾 / 寒冰屏障 / 冰封之韧 / 自身保护祝福),闪现与小鬼逃跑这次不收".
 * Blink 1953 / 119415 and the imp's Flee 89792 carry "Immunity Purges
 * Effect" and a stun-mechanic immunity exactly as Icebound Fortitude does;
 * they are withheld by the ruling, not by the data. `genUsableWhileCc`
 * leaves them out of `STUN_PURGE_GENERATED` and names them in its header.
 * Registered in curatedIdRegistry.
 */
export const STUN_PURGE_WITHHELD_IDS: ReadonlySet<string> = new Set([
  "1953", // Blink
  "119415", // Blink (the second logged id)
  "89792", // Flee (Imp)
]);

/**
 * The immunity route to "usable while stunned" (user ruling U-T1,
 * 2026-10-06; `STUN_PURGE_GENERATED`, genUsableWhileCc.ts): a spell carrying
 * DB2's "Immunity Purges Effect" attribute whose own effect makes its caster
 * immune to the stun can be pressed through it, and the press ends the stun.
 * This set is the part that holds against ANY stun — an all-school immunity
 * (Divine Shield, Ice Block) or an immunity to the stun mechanic itself
 * (Icebound Fortitude). All of them are self-only buttons. Blink and the
 * imp's Flee are on the same route and withheld by ruling U-T1b
 * (`STUN_PURGE_WITHHELD_IDS`).
 *
 * A school-limited one is not in it: Blessing of Protection covers physical
 * only, so it purges a Kidney Shot and not a Hammer of Justice, and only
 * when cast on oneself — `usableWhileStunned`'s third argument.
 * Corpus (605 S2 files, `fix-FU/stunCastProbe.py`, own casts that ended a
 * stun on the caster): Divine Shield 99 / 417, Ice Block 42 / 343, Icebound
 * Fortitude 108 / 247, Blessing of Protection on self 13 / 56 (13 physical
 * stuns) and on another unit 0 / 179; Spellwarding on self 0 / 46, Cloak of
 * Shadows 0 / 499, Aspect of the Turtle 0 / 224.
 */
export const USABLE_WHILE_STUNNED_BY_PURGE_IDS: ReadonlySet<string> = new Set(
  Object.entries(STUN_PURGE_GENERATED)
    .filter(
      ([, r]) =>
        r.stunMechanic ||
        (r.schoolMask & EVERY_SCHOOL_MASK) === EVERY_SCHOOL_MASK,
    )
    .map(([id]) => id),
);

/**
 * Does a school-limited purge (`STUN_PURGE_GENERATED` rows outside
 * `USABLE_WHILE_STUNNED_BY_PURGE_IDS`) get its caster out of these stuns —
 * is every one of them wholly inside the schools the immunity covers? An
 * immunity to a school stops, and purges, only an effect all of whose
 * schools it covers. False with no stun named, and for a stun whose school
 * the official table does not know (`spellSchoolMask`).
 */
function schoolPurgeCoversStuns(
  spellId: string,
  stunSpellIds: readonly string[] | undefined,
): boolean {
  const route = STUN_PURGE_GENERATED[spellId];
  if (!route || route.schoolMask === 0 || !stunSpellIds?.length) return false;
  return stunSpellIds.every((id) => {
    const school = spellSchoolMask(id);
    return (
      school !== undefined &&
      school !== 0 &&
      (school & route.schoolMask) === school
    );
  });
}

/**
 * Spell IDs that can be cast while the player is stunned. Used to avoid
 * blaming players for "unused" defensives when they were locked out.
 *
 * Made official 2026-08-14 (Task 5): generated ∪ gap-layer union, same shape
 * as drCategories.ts. 2026-09-04 (BACKLOG #41 (8)): the generated table now
 * reads the NAMED bits 163 ∪ 378 instead of the searched 5#3 ∪ 10#13 — the
 * latter's second bit was "Reset Cooldown on Encounter End" and had admitted
 * 213 observed long cooldowns (Bloodlust, Tranquility, Rebirth, Innervate, Lay
 * on Hands, …) that are not usable while stunned. Of the old hand list, 33206
 * Pain Suppression / 22812 Barkskin / 47585 Dispersion stay in; 642 Divine
 * Shield and 48792 Icebound Fortitude were re-ruled NOT usable while stunned
 * by the user on 2026-09-04 (no named bit, 1 / 0 casts-in-stun in 1028
 * matches); 55233 Vampiric Blood stays out (2026-08-14 "都不行").
 *
 * 2026-10-06 (user ruling U-T1) reverses that re-ruling with the evidence it
 * lacked: Divine Shield, Ice Block and Icebound Fortitude come back through
 * the IMMUNITY route (`USABLE_WHILE_STUNNED_BY_PURGE_IDS` below), a second
 * official way to cast under a stun that the named bits do not express. The
 * "1 / 0 casts-in-stun" count was a strict-inside test, and a purge ends the
 * stun a millisecond before its own cast line.
 */
export const USABLE_WHILE_CC_SPELL_IDS = new Set<string>([
  ...USABLE_WHILE_CC_GENERATED.stunned,
  ...USABLE_WHILE_CC_GAP_IDS,
  ...USABLE_WHILE_STUNNED_BY_PURGE_IDS,
]);

/**
 * Conditional layer: spells usable while stunned only when the player has a
 * specific PvP talent that grants the exception (the base spell isn't
 * unconditionally usable — a chosen PvP talent makes it so). Keyed by the
 * gated spell id. Signed record for every entry lives in
 * curatedAbilityFacts.ts (kind "usable_while_cc_conditional").
 *
 * - "119996" Transcendence: Transfer (Monk) — user re-confirmed 2026-09-04
 *   ("真气转移本身的确不能晕里用 需要pvp天赋") even though the base spell
 *   carries the named bit 378 at 12.1; genUsableWhileCc withholds it from
 *   the unconditional set for that reason. Gated on Mistweaver PvP talent
 *   "Eminence" (353584): wowhead's "Allow While Stunned by Stun Mechanic" +
 *   "Allow While Stunned By Horror Mechanic" flags, Icy Veins' Mistweaver PvP
 *   guide text, and Blizzard's 9.1.0 (2021-06-29) patch note all describe the
 *   stun-usability as conditional on Eminence, not baseline — the opposite
 *   conclusion from 51490's research below (Task 6, 2026-08-14 user sign-off).
 *
 * The former placeholder note ("51490 pending its gating talent id") was
 * resolved by research to be a false premise: 51490 has no gating talent and
 * moved to the unconditional gap layer above instead (see its entry there).
 */
export const USABLE_WHILE_CC_CONDITIONAL: Record<
  string,
  { requiresTalent: string; source: string }
> = {
  "119996": {
    requiresTalent: "353584",
    source: "明心(Eminence)PvP 天赋,用户签字 2026-08-14",
  },
};

/**
 * True if `spellId` is usable while the player is stunned.
 * - Unconditional hit (USABLE_WHILE_CC_SPELL_IDS: generated ∪ gap layer) →
 *   true, regardless of `pvpTalentIds`.
 * - Conditional-layer hit AND `pvpTalentIds` contains its `requiresTalent` →
 *   true.
 * - Conditional-layer hit but no talent context, or the talent is absent →
 *   false. This is the conservative direction: withhold "usable" rather than
 *   assume a talent the caller couldn't confirm the player has — same
 *   false-accusation-averse posture as the unconditional set's own gap layer.
 * - A school-limited purge (Blessing of Protection, ruling U-T1) → true only
 *   when the caller names the stuns the unit was under (`selfCastUnderStuns`)
 *   and each is wholly a school the immunity covers. The caller passes them
 *   only where the press would land on the stunned unit ITSELF: the immunity
 *   has to be the caster's own. Not named → false, the same conservative
 *   direction.
 */
export function usableWhileStunned(
  spellId: string,
  pvpTalentIds?: ReadonlySet<string>,
  /** the stun auras on the unit, when the press in question is on itself */
  selfCastUnderStuns?: readonly string[],
): boolean {
  if (USABLE_WHILE_CC_SPELL_IDS.has(spellId)) return true;
  if (schoolPurgeCoversStuns(spellId, selfCastUnderStuns)) return true;
  const conditional = USABLE_WHILE_CC_CONDITIONAL[spellId];
  if (!conditional) return false;
  return pvpTalentIds?.has(conditional.requiresTalent) ?? false;
}

/**
 * The big life-saving immunities (保命大技能) — pipeline T656, user ruling
 * R214 (2026-12-09, final): Divine Shield, Ice Block, Aspect of the Turtle.
 * The game lets some of them be pressed through a control (Divine Shield and
 * Ice Block purge a stun — U-T1, `USABLE_WHILE_STUNNED_BY_PURGE_IDS` — and a
 * fear), but they are too precious to spend breaking a CC unless it saves a
 * life, so NO judgment line counts them as a way out of ANY control: not the
 * target-could-break reading behind [CC BOOKMARK] / [PEEL OPTION]
 * (`ccTargetState`), not "could press it through the stun" (the positioning
 * "(you could not cast for Ns of it)" clause, [CD PRIOR], the cheaper-
 * defensive note, cooldown timing). User: 「这个适用于所有控制 这种保命大技能
 * 太宝贵了」, and on the note 「也不用」.
 *
 * Kept, by the same ruling: the death readers (the death line's "locked out
 * but available" list and its free-to-press time, the death-window freedom
 * reading) and cc-avoidable's `avoidableWith` — 「保留，快死时交就是保命」.
 * They pass `lifeSavingCounts`. Icebound Fortitude, the designed breakers,
 * the PvP trinket and the racials are not in this set and stay breakers.
 * Do not widen or narrow it without a ruling.
 */
export const LIFE_SAVING_IMMUNITY_IDS: ReadonlySet<string> = new Set([
  "642", // Divine Shield
  "45438", // Ice Block
  "186265", // Aspect of the Turtle
]);

/** Is `spellId` one of R214's big life-saving immunities? */
export function isLifeSavingImmunity(spellId: string): boolean {
  return LIFE_SAVING_IMMUNITY_IDS.has(spellId);
}

/**
 * `usableWhileStunned` as a JUDGMENT line reads it (R214): the game's answer,
 * minus the big life-saving immunities, which no judgment counts as pressed
 * through a control. The death readers and cc-avoidable keep the game's
 * answer (`usableWhileStunned`).
 */
export function usableWhileStunnedInJudgment(
  spellId: string,
  pvpTalentIds?: ReadonlySet<string>,
  selfCastUnderStuns?: readonly string[],
): boolean {
  return (
    !isLifeSavingImmunity(spellId) &&
    usableWhileStunned(spellId, pvpTalentIds, selfCastUnderStuns)
  );
}

/**
 * The immunity purge with every school — Divine Shield, Ice Block
 * (`STUN_PURGE_GENERATED` rows whose school mask is full). Pressed inside a
 * control it ends it, a stun or any other (pipeline T659, user ruling R219,
 * reversing the 2026-09-04 "not while feared or confused": 605 | 1215,
 * Divine Shield in the last 100 ms of a Polymorph 22 | 8, a disorient
 * 18 | 10, a fear 66 | 17, a Cyclone 11 | 9, a Freezing Trap 17 | 8; Ice
 * Block of a Cyclone 9 | 4, a horror 7 | 2). Both are life-saving immunities
 * (R214), so only a reader that passes `lifeSavingCounts` counts them.
 * Icebound Fortitude purges by the stun mechanic alone and is not here.
 */
export const FULL_SCHOOL_PURGE_IDS: ReadonlySet<string> = new Set(
  Object.entries(STUN_PURGE_GENERATED)
    .filter(
      ([, r]) => (r.schoolMask & EVERY_SCHOOL_MASK) === EVERY_SCHOOL_MASK,
    )
    .map(([id]) => id),
);

/**
 * Forbearance: Paladin's Divine Shield / Lay on Hands / Blessing of Protection / Blessing of Spellwarding
 * share a 30s lockout. A defensive that reads "available" by its own cooldown is UNCASTABLE on the paladin
 * if they self-applied Forbearance within the last 30s — so it must not be listed as "unused"/"available"
 * at a death (false accusation). Read from the unit's own Forbearance aura when the log has it
 * (`selfForbearanceUntil`); from the applying cast otherwise: Divine Shield always self-applies; the
 * ally-castable ones apply it to their target.
 */
// Official read (GH #34 batch 4, 2026-08-28): DB2 Spell 25771 Forbearance
// durationSeconds = 30 at 12.1.0.69382 (SpellMisc.DurationIndex 9 → 30000ms).
// The literal is only the fallback if the generated table ever loses the row;
// `forbearance.test.ts` pins official == fallback so a drift goes red.
export const FORBEARANCE_FALLBACK_SECONDS = 30;
export const FORBEARANCE_SECONDS =
  spellEffectData["25771"]?.durationSeconds ?? FORBEARANCE_FALLBACK_SECONDS;
export const FORBEARANCE_GATED_IDS = new Set<string>([
  "642",
  "633",
  "471195", // Lay on Hands, live 12.x cast id (633 is its pre-12.x alias, see SPELL_CANONICAL_IDS)
  "1022",
  "204018",
]); // DivineShield, LayOnHands (both ids), BoP, Spellwarding
// GH #99 (2026-09-16): the kit entry for Lay on Hands is keyed by its observed
// id since the double-id dedupe; with only 633 here the gate silently stopped
// covering it and two of 309 prompts accused a paladin who had just cast Divine
// Shield of leaving Lay on Hands "Unused" at death. `cooldowns.layOnHands.test.ts`
// pins that every alias of a gated id is gated.
/** Light's Revocation (Holy / Protection / Retribution talent): "Divine
 * Shield may now be cast while Forbearance is active". For a holder the
 * Forbearance gate does not remove Divine Shield. Talent impact audit
 * 2026-09-26. */
export const LIGHTS_REVOCATION_TALENT_ID = "146956";
export const DIVINE_SHIELD_SPELL_ID = "642";

/** Is `spellId` blocked by an active Forbearance for this paladin? */
export function forbearanceBlocks(unit: ICombatUnit, spellId: string): boolean {
  if (!FORBEARANCE_GATED_IDS.has(spellId)) return false;
  if (spellId !== DIVINE_SHIELD_SPELL_ID) return true;
  return !playerTalentIdSets(unit).talentedSpellIds?.has(
    LIGHTS_REVOCATION_TALENT_ID,
  );
}

/** Would Forbearance stop `holder` pressing `spellId` for `recipient` at
 * `atSeconds`? Forbearance sits on the unit that RECEIVES the button — the
 * holder for Divine Shield, the target for Blessing of Protection / Lay on
 * Hands / Spellwarding — and Light's Revocation keeps Divine Shield
 * (`forbearanceBlocks`). One predicate for every reader that names a save as
 * pressable: cd-hoarded's ready set, the kill sequence's `[DEFENSIVE
 * AVAILABLE]` and the `[DEATH]` "(Unused: …)" list (recipient = the dying
 * unit). Review of cd-hoarded F-W6, 2026-10-03 (the `[DEATH]` list since
 * Fable round 9). */
export function forbearanceStopsPress(
  holder: ICombatUnit,
  spellId: string,
  recipient: ICombatUnit,
  allUnits: ICombatUnit[],
  atSeconds: number,
  matchStartMs: number,
): boolean {
  if (!forbearanceBlocks(holder, spellId)) return false;
  const target = spellId === DIVINE_SHIELD_SPELL_ID ? holder : recipient;
  return selfForbearanceActiveAt(target, allUnits, atSeconds, matchStartMs);
}

/** A cast's `timingContext` with its target named by the roster label
 * (`target 2(AWarrior) at 100% HP`): the note is written at analysis time
 * with the character name, and the timeline names players by label (FT
 * board item, user ruling 2026-10-09). The numbers are untouched. */
export function timingContextWithLabel(
  cast: { timingContext?: string; targetName?: string },
  label: (name: string) => string,
): string {
  const text = cast.timingContext ?? "";
  return cast.targetName
    ? text.replace(
        `target ${cast.targetName} at `,
        `target ${label(cast.targetName)} at `,
      )
    : text;
}

/** Forbearance's own aura id (DB2 Spell 25771). */
export const FORBEARANCE_AURA_ID = "25771";
/** How far a gated cast and the Forbearance line it writes sit apart. They
 * share the ms; the aura line comes before or after the cast line. */
export const FORBEARANCE_CAST_AURA_PAIR_MS = 300;

/**
 * Until when (seconds into the round) `unit` is under Forbearance at
 * `atSeconds`, or undefined when it is not.
 *
 * Read off the log first (FT-T04, 2026-10-09): the unit's own 25771 aura —
 * the last APPLIED / REFRESH at or before the instant with no REMOVED after
 * it. The note this replaced said the aura "is not reliably logged"; on the
 * 605-file capture every gated cast has it (Divine Shield 417 / 417, Blessing
 * of Spellwarding 206 / 206, Blessing of Protection 234 / 235 and Lay on
 * Hands, in the cast's own ms — the aura line precedes the cast line when
 * the paladin is the recipient). A logged REMOVED ends it — except the one
 * the unit's own death writes (`DEATH_CASCADE_MS`). The end returned is the application
 * plus the applying paladin's Forbearance length (Holy Reprieve: 20 s), which
 * also caps an application whose REMOVED the round never logged.
 *
 * Fallback, as before: a gated cast on the unit with NO Forbearance line
 * within `FORBEARANCE_CAST_AURA_PAIR_MS` of it (a dropped line, a document
 * without aura events) applies it for the modelled duration.
 */
export function selfForbearanceUntil(
  unit: ICombatUnit,
  allUnits: ICombatUnit[],
  atSeconds: number,
  matchStartMs: number,
): number | undefined {
  const atMs = matchStartMs + atSeconds * 1000;
  const lengthS = (srcUnitId: string | undefined, ts: number) =>
    buffFullDurationForCaster(
      FORBEARANCE_AURA_ID,
      allUnits.find((u) => u.id === srcUnitId),
      ts,
    ) ?? FORBEARANCE_SECONDS;
  // A REMOVED the unit's own death wrote (every aura comes off in the death's
  // cascade, the line a few ms BEFORE the UNIT_DIED) did not end the lockout:
  // at the death instant the unit was still under it. Read as an end, 26
  // `[DEATH] … (Unused: …)` lists of the 605-file capture named a blessing a
  // paladin who died 12 s into his Forbearance could not have pressed.
  // (`removedInDeathTeardown`: from each lethal hit to its UNIT_DIED, no
  // natural end: a lockout's own end is never a death's — fact12 D32)
  const diedJustAfter = (removedMs: number) =>
    removedInDeathTeardown(deathTeardownWindowsMs(unit), removedMs);
  const applications: number[] = [];
  let open: { ts: number; srcUnitId?: string } | undefined;
  for (const a of unit.auraEvents ?? []) {
    if (a.spellId !== FORBEARANCE_AURA_ID) continue;
    const ev = a.logLine.event as string;
    const applies =
      ev === LogEvent.SPELL_AURA_APPLIED || ev === LogEvent.SPELL_AURA_REFRESH;
    if (applies) applications.push(a.timestamp);
    if (a.timestamp > atMs) continue;
    if (applies) open = { ts: a.timestamp, srcUnitId: a.srcUnitId };
    else if (ev === LogEvent.SPELL_AURA_REMOVED && !diedJustAfter(a.timestamp))
      open = undefined;
  }
  if (open) {
    const untilS =
      (open.ts - matchStartMs) / 1000 + lengthS(open.srcUnitId, open.ts);
    if (atSeconds <= untilS) return untilS;
  }
  let until: number | undefined;
  for (const u of allUnits) {
    for (const cast of u.spellCastEvents ?? []) {
      if (cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      if (!cast.spellId || !FORBEARANCE_GATED_IDS.has(cast.spellId)) continue;
      const recipientId =
        cast.spellId === DIVINE_SHIELD_SPELL_ID ? u.id : cast.destUnitId;
      if (recipientId !== unit.id) continue;
      // the log has this cast's Forbearance line: the aura read above is
      // the answer for it, ended or not
      if (
        applications.some(
          (t) => Math.abs(t - cast.timestamp) <= FORBEARANCE_CAST_AURA_PAIR_MS,
        )
      )
        continue;
      const castSec = (cast.timestamp - matchStartMs) / 1000;
      // The applying paladin's Forbearance length — Holy Reprieve takes it to
      // 20 s (BUFF_DURATION_TALENT_MODIFIERS 25771; talent impact audit
      // 2026-09-26: the flat 30 s kept BoP / LoH / Divine Shield off the
      // death Unused list 10 s too long).
      const forbearanceS = lengthS(u.id, cast.timestamp);
      if (castSec > atSeconds || atSeconds - castSec > forbearanceS) continue;
      until = Math.max(until ?? 0, castSec + forbearanceS);
    }
  }
  return until;
}

export function selfForbearanceActiveAt(
  unit: ICombatUnit,
  allUnits: ICombatUnit[],
  atSeconds: number,
  matchStartMs: number,
): boolean {
  return (
    selfForbearanceUntil(unit, allUnits, atSeconds, matchStartMs) !== undefined
  );
}

/** Ice Block's cast id — also the ledger entry an Ice Cold mage's presses
 * count on (`talentReplacementsOf`). */
export const ICE_BLOCK_SPELL_ID = "45438";
/** Hypothermia's own aura id (DB2 Spell 41425). */
export const HYPOTHERMIA_AURA_ID = "41425";
// Official read: DB2 Spell 41425 durationSeconds = 30 at 12.1.0.69587. The
// literal is only the fallback if the generated table ever loses the row;
// `hypothermia.test.ts` pins official == fallback.
export const HYPOTHERMIA_FALLBACK_SECONDS = 30;
export const HYPOTHERMIA_SECONDS =
  spellEffectData[HYPOTHERMIA_AURA_ID]?.durationSeconds ??
  HYPOTHERMIA_FALLBACK_SECONDS;
/**
 * The casts the game refuses while their caster carries Hypothermia: DB2
 * SpellAuraRestrictions (12.1.0.69587) row 142, Ice Block 45438, and row
 * 20340, Ice Cold 414658 — `ExcludeCasterAuraSpell = 41425` on both, the
 * shape of Divine Shield's row (642 → 61988). The other rows that exclude
 * 41425 (65802, 121548, 361059, 397291–3) are not player casts and are not
 * in the corpus. Registered in curatedIdRegistry.
 */
export const HYPOTHERMIA_GATED_IDS: ReadonlySet<string> = new Set([
  ICE_BLOCK_SPELL_ID,
  "414658", // Ice Cold
]);

/**
 * Until when (seconds into the round) `unit` is under Hypothermia at
 * `atSeconds`, or undefined when it is not (FT F22).
 *
 * Ice Block puts Hypothermia on its caster and cannot be pressed again under
 * it (`HYPOTHERMIA_GATED_IDS`) — while the cooldown itself can be back inside
 * the debuff: a second charge (Glacial Bulwark), a Cold Snap reset. The
 * ledger then called it ready: on the 605-file capture of 8c3275fa, 94 [RES]
 * rows in 76 of 3,520 contexts list a mage's Ice Block as ready within 30 s
 * of that mage's own press — 58 of them within 20 s, where the debuff is on
 * whatever its length. Corpus leg, 5 raw logs of the 60 re-eval matches
 * (0068182d, 141470d0, 69546267, f4da82c5, bd790c92): 31 Ice Block casts, 31
 * with a 41425 application within 300 ms; of 24 re-presses by the same mage
 * none came inside 30 s of the previous one (the shortest gaps: 30.5 s and
 * 38.9 s).
 *
 * Read off the log, both ends. The start is the first APPLIED / REFRESH of
 * the run that is open at the instant (no REMOVED since): the log re-writes
 * a unit's auras as APPLIED now and then (0068182d: a second 41425 APPLIED
 * 19.7 s into a 20 s debuff, among every other aura of the mage, with no
 * cast) and that is not a new application. The end is the REMOVED that
 * closes the run — in those logs 12 runs lasted 30.0 s (the DB2 length) and
 * 7 lasted 20.0 s (DB2 SpellEffect 1254377 of spell 1250315: aura 219,
 * −10 000 ms on 41425's label — a `BUFF_DURATION_TALENT_MODIFIERS` row
 * since pipeline T48; the logged end needs none). A REMOVED the unit's own death wrote
 * (`DEATH_CASCADE_MS`) did not end the lockout. With no REMOVED to read —
 * that death, the round's end, or a removal the log never wrote (0068182d:
 * applied at 00:03:28.2, next line of the aura the press at 00:05:13.7) —
 * the official length caps it (`buffFullDurationForCaster`: 20 s for a
 * holder of that talent, 30 s otherwise). No cast fallback: without the aura
 * line there is no lockout, as before.
 */
export function hypothermiaUntil(
  unit: ICombatUnit,
  atSeconds: number,
  matchStartMs: number,
): number | undefined {
  // Asked on the rendered second, whoever asks (Shared-Predicate Rule): the
  // [RES] row reads the second's first instant, and a `[DEATH] (Unused: …)`
  // / death-block reader asking at the death's own instant disagreed with it
  // in the one second the debuff ends — 30846f8e: Hypothermia off at 2:20.0x,
  // the mage dead later in 2:20, `Unused: Ice Block` beside
  // `cd:Ice Block(Hypothermia …)` (3 contexts of the 605-file capture,
  // `checkCooldownLedgerConsistency`).
  const atMs = matchStartMs + toRenderSecond(atSeconds) * 1000;
  // (`removedInDeathTeardown`: from each lethal hit to its UNIT_DIED, no
  // natural end: a lockout's own end is never a death's — fact12 D32)
  const diedJustAfter = (removedMs: number) =>
    removedInDeathTeardown(deathTeardownWindowsMs(unit), removedMs);
  let openMs: number | undefined;
  let removedMs: number | undefined;
  for (const a of unit.auraEvents ?? []) {
    if (a.spellId !== HYPOTHERMIA_AURA_ID) continue;
    const ev = a.logLine.event as string;
    const applies =
      ev === LogEvent.SPELL_AURA_APPLIED || ev === LogEvent.SPELL_AURA_REFRESH;
    const removes =
      ev === LogEvent.SPELL_AURA_REMOVED && !diedJustAfter(a.timestamp);
    if (a.timestamp <= atMs) {
      if (applies) openMs ??= a.timestamp;
      else if (removes) openMs = undefined;
    } else if (applies && openMs === undefined && a.timestamp < atMs + 1000) {
      // fact4 D17 (353ad51a r3 1:43): put on by a press later in the
      // rendered second — "a press anywhere in that second is already spent
      // on it" (the [RES] legend), so is its debuff; the row under the
      // 1:43.94 Ice Block kept `2:Ice Block` ready
      openMs = a.timestamp;
    } else if (openMs !== undefined && removes) {
      removedMs = a.timestamp;
      break;
    }
  }
  if (openMs === undefined) return undefined;
  const capS =
    (openMs - matchStartMs) / 1000 +
    (buffFullDurationForCaster(HYPOTHERMIA_AURA_ID, unit, openMs) ??
      HYPOTHERMIA_SECONDS);
  const untilS =
    removedMs === undefined
      ? capS
      : Math.min((removedMs - matchStartMs) / 1000, capS);
  return toRenderSecond(atSeconds) <= untilS ? untilS : undefined;
}

/** Would Hypothermia stop `holder` pressing `spellId` at `atSeconds`? */
export function hypothermiaStopsPress(
  holder: ICombatUnit,
  spellId: string,
  atSeconds: number,
  matchStartMs: number,
): boolean {
  return (
    HYPOTHERMIA_GATED_IDS.has(spellId) &&
    hypothermiaUntil(holder, atSeconds, matchStartMs) !== undefined
  );
}

/**
 * Would a debuff the game refuses the cast under stop `holder` pressing
 * `spellId` for `recipient` at `atSeconds` — Forbearance
 * (`forbearanceStopsPress`) or Hypothermia (`hypothermiaStopsPress`)? One
 * predicate for every reader that names a save as pressable: cd-hoarded's
 * ready set, the kill sequence's `[DEFENSIVE AVAILABLE]` and the `[DEATH]`
 * "(Unused: …)" list. The `[RES]` ledger asks the same two through
 * `ownPressLockout`, which also says until when.
 */
export function lockoutDebuffStopsPress(
  holder: ICombatUnit,
  spellId: string,
  recipient: ICombatUnit,
  allUnits: ICombatUnit[],
  atSeconds: number,
  matchStartMs: number,
): boolean {
  return (
    forbearanceStopsPress(
      holder,
      spellId,
      recipient,
      allUnits,
      atSeconds,
      matchStartMs,
    ) || hypothermiaStopsPress(holder, spellId, atSeconds, matchStartMs)
  );
}

/** A dying unit's auras are removed in the milliseconds before its
 * UNIT_DIED (codex R6C-04 #1: Forbearance REMOVED 14 ms, Hypothermia 12 ms
 * before the death): a reading "at the death" is taken this much before it. */
export const DEATH_AURA_CLEANUP_S = 0.25;

/** `lockoutDebuffStopsPress` for a death's options — read just before the
 * death (`DEATH_AURA_CLEANUP_S`), where the debuff still holds. The one
 * test of the `[DEATH] (Unused: …)` list, `[DEFENSIVE AVAILABLE]`, the
 * external-unused candidate, the missed-options roster and the
 * counterfactual. */
export function lockoutDebuffStopsPressAtDeath(
  holder: ICombatUnit,
  spellId: string,
  recipient: ICombatUnit,
  allUnits: ICombatUnit[],
  deathSeconds: number,
  matchStartMs: number,
): boolean {
  // two readings: before the cleanup window, and in the last ms before the
  // death's own cleanup rows (codex 20-F19-01 #3: a Forbearance applied
  // inside the 0.25 s and cleaned 10 ms before the death)
  return [DEATH_AURA_CLEANUP_S, 0.02].some((back) =>
    lockoutDebuffStopsPress(
      holder,
      spellId,
      recipient,
      allUnits,
      Math.max(0, deathSeconds - back),
      matchStartMs,
    ),
  );
}

export type PressLockoutDebuff = "Forbearance" | "Hypothermia";

/**
 * The debuff that keeps a cooldown that is OFF cooldown out of its own
 * holder's hands at `atSeconds`, and until when — the `[RES]` ledger's
 * `cd:<spell>(<debuff> Ns)`. Divine Shield under Forbearance (FT-T04: the
 * one Forbearance-gated cooldown that is taken from its own holder — the
 * ally-castable ones stay pressable on somebody else; a Light's Revocation
 * holder keeps it, `forbearanceBlocks`), Ice Block under Hypothermia (FT
 * F22).
 */
export function ownPressLockout(
  holder: ICombatUnit,
  spellId: string,
  team: ICombatUnit[],
  atSeconds: number,
  matchStartMs: number,
): { debuff: PressLockoutDebuff; untilS: number } | undefined {
  if (
    spellId === DIVINE_SHIELD_SPELL_ID &&
    forbearanceBlocks(holder, spellId)
  ) {
    const untilS = selfForbearanceUntil(holder, team, atSeconds, matchStartMs);
    return untilS === undefined ? undefined : { debuff: "Forbearance", untilS };
  }
  if (HYPOTHERMIA_GATED_IDS.has(spellId)) {
    const untilS = hypothermiaUntil(holder, atSeconds, matchStartMs);
    return untilS === undefined ? undefined : { debuff: "Hypothermia", untilS };
  }
  return undefined;
}

// "Is this an offensive cooldown" — the canonical table (GH #60 coarse spot 4,
// unified 2026-09-02). This used to be a private classMetadata-only set (34
// ids, 9 of them corpus-dead) that disagreed with `spellDanger.ts`'s
// `isOffensiveSpell` (41 ids) on 22+6 live ids; both sides now read ONE
// export, so the aura evidence (`hasOffensiveSpellActive` → `threatActiveAt`,
// panic-press) and the enemy-CD window builder can no longer drift apart.
// Since GH #115 both read `isOffensiveSpell`, which also admits a registered
// activation of a cooldown's effect (Radiant Glory's Avenging Wrath 454351);
// since fact2 C10 the aura side resolves an effect aura to its cast first
// (`offensiveCdOfAura`, below).

/** Only track cooldowns at or above this threshold.
 *
 * GH #34 batch 4 (2026-08-28), static check against the tagged classMetadata
 * catalog with official cooldowns: ≥ 120 s 53 · [60,120) 31 · [45,60) 8 ·
 * [30,45) 10 · [20,30) **1** (Gouge 25 s) · no official cd 19. The 30 s cut
 * excludes exactly one catalog ability; the catalog itself is the real
 * selector (it holds only major CDs), so this floor is a guard, not a
 * curator. Measured against official data; the value is editorial. */
// Exported 2026-08-28 (GH #34 batch 4): enemyCDs.ts carried its own
// uncommented copy of the same floor for the ENEMY offensive-CD timeline —
// one fact ("what counts as a major cooldown"), one predicate.
export const MIN_CD_SECONDS = 30;

/** Max CD to consider a "real" cooldown (filters out 999.999s passive procs) */
export const ENEMY_CD_MAX_SECONDS = 360;

/**
 * "The enemy opened a cooldown" — ONE predicate for every consumer that
 * turns an enemy cast into a burst / threat fact: this builder's enemy-CD
 * windows and `crisisDecisionPoints`' `enemyBurst` (2026-09-17, GH #95
 * hand-read). Membership in the
 * canonical `OFFENSIVE_CD_SPELL_IDS` is necessary but not sufficient — that
 * table also admits `debuffs_offensive` rows with no cooldown at all (Curse
 * of Weakness 702, Curse of Tongues 1714, Ignite 12654), which are not
 * something a cooldown tracker shows. Official cooldown (or charge recharge)
 * inside [MIN_CD_SECONDS, ENEMY_CD_MAX_SECONDS] — of the EFFECT's cooldown:
 * a registered activation (`OFFENSIVE_EFFECT_ACTIVATION_IDS`, Radiant Glory's
 * Avenging Wrath 454351) is admitted on its canonical cooldown (GH #115).
 */
export function isEnemyCdWindowSpell(
  spellId: string,
  /** the caster's spec, for a spec-gated member (GH #184 part B) */
  spec?: unknown,
): boolean {
  const cdId = offensiveEffectCdId(spellId, spec);
  if (cdId === undefined) return false;
  const effectData = spellEffectData[spellId];
  if (!effectData) return false;
  const cooldownSeconds = effectiveCooldownSeconds(cdId) ?? 0;
  return (
    cooldownSeconds >= MIN_CD_SECONDS && cooldownSeconds <= ENEMY_CD_MAX_SECONDS
  );
}

/**
 * fact2 C10 (2026-10-20): the offensive cooldown an AURA is the effect of.
 * `OFFENSIVE_CD_SPELL_IDS` is keyed mostly by CAST ids, and a cast often
 * leaves its effect under another id — Colossus Smash 167105 runs as 208086
 * (a buff on the warrior and a debuff on the target), Feral Frenzy 274837 as
 * 274838, Touch of the Magi 321507 as 210824, Kingsbane 385627 as 394095.
 * An aura reader that asked `isOffensiveSpell(aura)` never saw them
 * (aff36b44: no `[friendly offensive CD active]` on three enemy presses
 * inside a running Colossus Smash). The aura is resolved to the cast whose
 * own effect it is (`castsOwningEffectAura`: the one cast→effect table, the
 * family the cast-side span already reads — `observedEffectEndSeconds` →
 * `burstCastSpan` — kept to the cast's same-name buff), and a cast found
 * that way is admitted on the enemy-CD window test
 * (`isEnemyCdWindowSpell`), so a short effect that rides another cooldown
 * stays out as the GH #119 ruling keeps it out (Shadow Dance 185313 → 185422,
 * 20 s). An id in the table itself answers as before (`offensiveEffectCdId`).
 * The aura-only effects `OFFENSIVE_AURA_EVIDENCE` answers for keep their own
 * reader and are not resolved here. Undefined = not an offensive effect.
 */
export function offensiveCdOfAura(
  auraSpellId: string,
  /** the aura's caster's spec, for a spec-gated member (GH #184 part B:
   * Convoke's channel aura 391528 is a Feral's or Balance's burst) */
  spec?: unknown,
): string | undefined {
  const own = offensiveEffectCdId(auraSpellId, spec);
  if (own !== undefined) return own;
  if (OFFENSIVE_AURA_EVIDENCE.has(auraSpellId)) return undefined;
  return (
    castsOwningEffectAura(auraSpellId).find((c) =>
      isEnemyCdWindowSpell(c, spec),
    ) ??
    // …or the cast whose effect runs on this talent aura (pipeline T155,
    // r13 P1: a Vanish pressed inside a Retribution's Divine Resonance had
    // no `[friendly offensive CD active]` — the window builder, [RES] and
    // the kill windows read the Resonance as Divine Toll's span
    // (`effectSpanIdsOfCast`) and the aura readers did not). Spec-gated as
    // its cast is: a Resonance whose caster's spec is unknown is nobody's.
    castsOfTalentEffectAura(auraSpellId).find((c) =>
      isEnemyCdWindowSpell(c, spec),
    )
  );
}

/** T301: how long after the caster's REFLECT miss row its reflected copy can
 * go up on the caster. Measured over the 605 + 1215 captures, 30 reflected
 * offensive applications: 0–19 ms, and 605 ms for a second application of
 * one reflected The Hunt (be070452 r2 1:14). */
export const REFLECTED_AURA_AFTER_ROW_MS = 1000;

/** One reflected copy of an offensive cooldown's debuff on its own caster:
 * its rows, APPLIED to REMOVED. */
export interface IReflectedOffensiveRun {
  spellId: string;
  cdId: string;
  fromMs: number;
  /** the REMOVED row's ms, or Infinity when none was logged */
  toMs: number;
  rows: ReadonlyArray<ICombatUnit["auraEvents"][number]>;
}
const REFLECTED_RUNS = epochWeakMap<
  object,
  {
    n: number;
    misses: unknown;
    m: number;
    /** the round's dispel rows the answer was read with (T493) */
    d: number;
    runs: IReflectedOffensiveRun[];
  }
>();

/** The round's units, for a reader that needs rows logged on other units
 * (T493: the dispel that sent a debuff back): the combat's `units`, or a
 * list of them. */
export type RoundUnits =
  | Readonly<Record<string, Pick<ICombatUnit, "id" | "actionOut">>>
  | ReadonlyArray<Pick<ICombatUnit, "id" | "actionOut">>;
export interface ISendBackDispel {
  ms: number;
  /** the debuff dispelled */
  spellId: string;
  /** the unit it was taken off */
  destId: string;
  /** the dispeller (T675, ruling R235: a returned copy names who sent it) */
  srcId?: string;
  srcName?: string;
  srcFlags?: number;
}
const DISPELS_OF = new WeakMap<
  object,
  { n: number; rows: ISendBackDispel[] }
>();
/**
 * Every SPELL_DISPEL row of the round, by the debuff it removed (T493; user
 * ruling R128). A dispel that sends its debuff back to the caster (Reverse
 * Magic 205604) logs the returned copy on the caster — the caster its source
 * and its target, the same id — in the dispel row's own millisecond, with no
 * REFLECT row (299195e7 1:21: Strike of the Windlord 392983 applied on the
 * Windwalker one line before the Demon Hunter's SPELL_DISPEL of it). Read
 * per unit and kept per `actionOut` list.
 */
export function roundDispelRows(
  units: RoundUnits | undefined,
): readonly ISendBackDispel[] {
  if (!units) return [];
  const out: ISendBackDispel[] = [];
  for (const u of Array.isArray(units)
    ? (units as ReadonlyArray<Pick<ICombatUnit, "id" | "actionOut">>)
    : Object.values(units)) {
    const list = u?.actionOut;
    if (!list || list.length === 0) continue;
    let seen = DISPELS_OF.get(list);
    if (!seen || seen.n !== list.length) {
      const rows: ISendBackDispel[] = [];
      for (const a of list)
        if (
          (a.logLine.event as string) === LogEvent.SPELL_DISPEL &&
          a.extraSpellId
        )
          rows.push({
            ms: a.logLine.timestamp,
            spellId: String(a.extraSpellId),
            destId: a.destUnitId,
            srcId: a.srcUnitId,
            srcName: a.srcUnitName,
            srcFlags: a.srcUnitFlags,
          });
      seen = { n: list.length, rows };
      DISPELS_OF.set(list, seen);
    }
    for (const r of seen.rows) out.push(r);
  }
  return out;
}
/**
 * T301 (found out of scope in T255, codex 85-tk-L4-T255-1d #1 / 1e #1): an
 * offensive cooldown's DEBUFF reflected back onto its own caster (Spell
 * Reflection 23920 / 385391, Nether Ward 212295) is logged with the caster as
 * its source and its target. It is the cast coming back, not the caster's
 * cooldown running on him: be070452 r3 0:20, The Hunt's 370969 held
 * `[friendly offensive CD active]` up on a Dark Pact 2.4 s after the 370965
 * buff ended; fc0bed09 r5, a reflected Mindgames stretched the enemy-CD
 * timeline's buff end to 110.974 s. Such a run is a self-sourced,
 * self-targeted DEBUFF that `offensiveCdOfAura` resolves, opened within
 * `REFLECTED_AURA_AFTER_ROW_MS` after a REFLECT miss row of the caster's of
 * the same cooldown (the row's spell, its cast or its effect); a REMOVED and
 * an APPLIED of it in one millisecond are the log re-listing the run, and an
 * APPLIED while a run is open (its REMOVED lost) is a new application, asked
 * again (codex 85-tk-L4-T301-1 #3). All 30 such
 * applications over the 605 + 1215 captures have that row, with a reflect
 * aura on the reflector. One predicate for every reader of an offensive
 * cooldown's aura span: the active reader (`offensiveAuraRowsOf`), the
 * enemy-CD timeline's effect chain, the aura occurrences and crisis
 * evidence.
 *
 * T493 (GH #258 C2, user ruling R128): a copy SENT BACK by a dispel is the
 * same thing — "和反射同等". Reverse Magic logs no REFLECT row; the copy goes
 * up on the caster in the millisecond of a SPELL_DISPEL of that debuff off
 * another unit (`roundDispelRows`, read from `units`: the row sits on the
 * dispeller, not on the caster). The 605 + 1215 captures hold no such copy
 * (scan5/t493, job T493-1: 0 | 0 self-sourced, self-targeted offensive
 * debuffs without a REFLECT row); the shape is 299195e7's. A reader that
 * hands no `units` reads the REFLECT rows alone, as before.
 */
export function reflectedOffensiveAuraRuns(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "missesOut" | "spec">,
  units?: RoundUnits,
): readonly IReflectedOffensiveRun[] {
  const auras = unit.auraEvents ?? [];
  const dispels = roundDispelRows(units);
  // keyed on the inputs: rows appended to either list are read again (codex
  // 85-tk-L4-T301-1 #6)
  const seen = REFLECTED_RUNS.get(auras);
  if (
    seen &&
    seen.n === auras.length &&
    seen.misses === unit.missesOut &&
    seen.m === (unit.missesOut?.length ?? 0) &&
    seen.d === dispels.length
  )
    return seen.runs;
  const reflects = (unit.missesOut ?? []).filter(
    (m) => m.missType === "REFLECT" && !!m.spellId,
  );
  const out: IReflectedOffensiveRun[] = [];
  if (reflects.length > 0 || dispels.length > 0) {
    const own = auras.filter(
      (a) =>
        a.auraType === "DEBUFF" &&
        !!a.spellId &&
        a.srcUnitId === unit.id &&
        a.destUnitId === unit.id,
    );
    const open = new Map<
      string,
      IReflectedOffensiveRun & {
        rows: Array<ICombatUnit["auraEvents"][number]>;
      }
    >();
    // a re-broadcast pair (a REMOVED then an APPLIED of the spell within
    // AURA_REBROADCAST_GAP_MS, log order) is the run continuing — the one
    // predicate every aura reader joins it by (`dropAuraRebroadcasts`;
    // codex 85-tk-L4-T301-1b #6 / 1c #5); an APPLIED then a REMOVED is an
    // immediate removal
    const kept = new Set(dropAuraRebroadcasts(own));
    for (let i = 0; i < own.length; i++) {
      const a = own[i]!;
      const id = a.spellId!;
      const ev = a.logLine.event;
      const t0 = a.logLine.timestamp;
      const run = open.get(id);
      if (!kept.has(a)) {
        run?.rows.push(a);
        continue;
      }
      if (run) {
        if (ev === LogEvent.SPELL_AURA_REMOVED) {
          run.rows.push(a);
          run.toMs = t0;
          open.delete(id);
          continue;
        }
        if (ev !== LogEvent.SPELL_AURA_APPLIED) {
          run.rows.push(a);
          continue;
        }
        // an APPLIED with the run still open: its REMOVED was lost — the
        // run ends just before it (codex 85-tk-L4-T301-1b #3), and it is
        // asked on its own
        run.toMs = t0 - 1;
        open.delete(id);
      }
      if (ev !== LogEvent.SPELL_AURA_APPLIED) continue;
      const cdId = offensiveCdOfAura(id, unit.spec);
      if (cdId === undefined) continue;
      const t = a.logLine.timestamp;
      const reflected = reflects.some(
        (m) =>
          m.logLine.timestamp <= t &&
          t - m.logLine.timestamp <= REFLECTED_AURA_AFTER_ROW_MS &&
          (m.spellId === id ||
            m.spellId === cdId ||
            offensiveCdOfAura(m.spellId!, unit.spec) === cdId),
      );
      // …or sent back by a dispel of it off another unit, in the row's own
      // millisecond (the copy is logged before the dispel row: by instant,
      // not by line)
      const sentBack =
        !reflected &&
        dispels.some(
          (d) => d.ms === t && d.spellId === id && d.destId !== unit.id,
        );
      if (!reflected && !sentBack) continue;
      const r = { spellId: id, cdId, fromMs: t, toMs: Infinity, rows: [a] };
      out.push(r);
      open.set(id, r);
    }
  }
  REFLECTED_RUNS.set(auras, {
    n: auras.length,
    misses: unit.missesOut,
    m: unit.missesOut?.length ?? 0,
    d: dispels.length,
    runs: out,
  });
  return out;
}

/** The aura rows of `reflectedOffensiveAuraRuns`. */
export function reflectedOffensiveAuraRows(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "missesOut" | "spec">,
  units?: RoundUnits,
): ReadonlySet<ICombatUnit["auraEvents"][number]> {
  return new Set(
    reflectedOffensiveAuraRuns(unit, units).flatMap((r) => r.rows),
  );
}

const WITHOUT_REFLECTED = epochWeakMap<
  object,
  {
    auras: unknown;
    n: number;
    misses: unknown;
    m: number;
    d: number;
    unit: object;
  }
>();
/** The unit with `reflectedOffensiveAuraRows` taken out of its auraEvents —
 * what a reader that builds aura intervals reads (enemyCDs' aura indexes,
 * crisis evidence), so a run's rows leave whole before intervals are paired
 * (codex 85-tk-L4-T301-1c #4: a lost REMOVED merged a reflected run and a
 * later application into one interval). The unit itself when it has none. */
export function withoutReflectedOffensiveRows<
  U extends Pick<ICombatUnit, "id" | "auraEvents" | "missesOut" | "spec">,
>(unit: U, units?: RoundUnits): U {
  const rows = reflectedOffensiveAuraRows(unit, units);
  if (rows.size === 0) return unit;
  const d = roundDispelRows(units).length;
  const seen = WITHOUT_REFLECTED.get(unit);
  if (
    seen &&
    seen.auras === unit.auraEvents &&
    seen.n === unit.auraEvents.length &&
    seen.misses === unit.missesOut &&
    seen.m === (unit.missesOut?.length ?? 0) &&
    seen.d === d
  )
    return seen.unit as U;
  const out = {
    ...unit,
    auraEvents: unit.auraEvents.filter((a) => !rows.has(a)),
  };
  WITHOUT_REFLECTED.set(unit, {
    auras: unit.auraEvents,
    n: unit.auraEvents.length,
    misses: unit.missesOut,
    m: unit.missesOut?.length ?? 0,
    d,
    unit: out,
  });
  return out;
}

/** The aura intervals of `unit` without its reflected offensive copies
 * (`withoutReflectedOffensiveRows`), paired on the unit's whole stream
 * (`resyncRows`: a filtered stream must not move another aura's recovered
 * start — codex 85-tk-L4-T301-1d #8). What every interval reader of an
 * offensive aura builds from (enemyCDs' aura indexes, crisis evidence). */
export function auraIntervalsWithoutReflected(
  unit: ICombatUnit,
  combat: Parameters<typeof buildAuraIntervals>[1],
): IAuraInterval[] {
  const w = withoutReflectedOffensiveRows(
    unit,
    (combat as { units?: RoundUnits }).units,
  );
  return w === unit
    ? buildAuraIntervals(unit, combat)
    : buildAuraIntervals(w, combat, undefined, unit.auraEvents);
}

/** Two presses of a multi-charge spell closer than this are one press logged
 *  twice, not two charges (extractMajorCooldowns' 2 s dedupe; W1e). */
const MULTI_CHARGE_MIN_GAP_S = 0.05;

export const GUARDIAN_SPIRIT_SPELL_ID = "47788";
/** Guardian Angel — the talent that makes Guardian Spirit's recovery depend on
 * what happened. Held by 98-100% of Holy Priests in the S2 corpus. */
export const GUARDIAN_ANGEL_TALENT_ID = "200209";
/** The save heal — the log's only evidence that Guardian Spirit prevented a
 * death instead of expiring. */
export const GUARDIAN_SPIRIT_SAVE_HEAL_ID = "48153";
/** How long after the press a save heal still belongs to it: the buff's own
 * 12s duration (spellEffectOverrides) plus 3s of slack. */
export const GUARDIAN_SPIRIT_SAVE_WINDOW_S = 15;

/** A Guardian Spirit press's save, as the log shows it. */
export interface IGuardianSpiritSave {
  /** the save heal's instant, seconds from the match start (raw) */
  atSeconds: number;
  /** the unit the save heal's row landed on, and what reached it */
  healedUnitId: string;
  healedUnitName: string;
  healed: number;
}

/**
 * The save of the Guardian Spirit pressed at `castTimeSeconds`: the priest's
 * first save heal (48153) within GUARDIAN_SPIRIT_SAVE_WINDOW_S of the press,
 * or null when the buff ran out unused.
 *
 * What the heal means (Game-Behaviour rule, checked 2026-10-07): DB2 47788
 * carries three effects — +60 % healing taken (aura 118), a dummy 40 (the
 * heal's share of max health) and aura 316 on all schools, the aura type of
 * Cheat Death 31230, Cauterize 86949, Purgatory 114556 and Ardent Defender
 * 31850 (a hit that would kill is absorbed instead); 48153 is a bare heal
 * effect with no trigger of its own. Corpus (605 S2 files, 1,239 presses):
 * 79 save heals, every one within 0.3 s of a SPELL_ABSORBED row whose
 * absorbing spell is 47788, and all 89 such rows sit at a save heal — the
 * heal is logged exactly when Guardian Spirit absorbed a killing blow. The
 * heal row itself landed on the buff's target in 74 of the 79 (on the priest
 * in 4, at full health), so `healed` is only quoted for the unit it names.
 */
export function guardianSpiritSaveOf(
  unit: Pick<ICombatUnit, "healOut">,
  castTimeSeconds: number,
  matchStartMs: number,
): IGuardianSpiritSave | null {
  let first: IGuardianSpiritSave | null = null;
  for (const h of unit.healOut ?? []) {
    if (h.spellId !== GUARDIAN_SPIRIT_SAVE_HEAL_ID) continue;
    const t = (h.timestamp - matchStartMs) / 1000;
    if (
      t < castTimeSeconds ||
      t > castTimeSeconds + GUARDIAN_SPIRIT_SAVE_WINDOW_S
    )
      continue;
    if (!first || t < first.atSeconds)
      first = {
        atSeconds: t,
        healedUnitId: h.destUnitId,
        healedUnitName: h.destUnitName,
        healed: Math.abs(h.effectiveAmount),
      };
  }
  return first;
}

/**
 * Did this Guardian Spirit press actually save someone? The answer decides
 * which cooldown it recovers on (see `CUSTOM_TALENT_MODIFIERS["47788"]`), so
 * it is a predicate, not an inline check — the ledger stamps
 * `ICooldownCast.cooldownSecondsOverride` from it and any gate that wants to
 * re-derive availability must use the same rule. The press lines' `save
 * triggered` clause reads the same heal (`guardianSpiritSaveOf`).
 */
export function guardianSpiritSaved(
  unit: Pick<ICombatUnit, "healOut">,
  castTimeSeconds: number,
  matchStartMs: number,
): boolean {
  return guardianSpiritSaveOf(unit, castTimeSeconds, matchStartMs) !== null;
}

/**
 * B-tier B18 (user ruling 2026-10-06, wording from `fix-BT/p10`): the clause
 * a Guardian Spirit press line gains when the save triggered — never when it
 * did not. `Ns later` is measured from the press (raw), the stamp is the
 * save's rendered second. `healed Nk` is what reached the unit the line
 * names; it is left out when the heal row landed elsewhere or healed nothing.
 */
export function guardianSpiritSaveClause(
  spellId: string,
  caster: Pick<ICombatUnit, "healOut">,
  pressSeconds: number,
  matchStartMs: number,
  targetName: string | undefined,
): string {
  if (spellId !== GUARDIAN_SPIRIT_SPELL_ID) return "";
  const save = guardianSpiritSaveOf(caster, pressSeconds, matchStartMs);
  if (!save) return "";
  const healed =
    targetName !== undefined &&
    save.healedUnitName === targetName &&
    Math.round(save.healed / 1000) > 0
      ? `, healed ${Math.round(save.healed / 1000)}k`
      : "";
  return ` | save triggered ${(save.atSeconds - pressSeconds).toFixed(1)}s later (${fmtTime(save.atSeconds)}): a killing blow was prevented${healed}`;
}

/**
 * How much earlier than the LOGGED removal Guardian Angel's 60 s starts
 * counting. Measured, not official (DB2 200209 says only "60"): over 1,470
 * unsaved within-round repeat presses (08-28 manifest, every 10th file,
 * offset 5), the next press came at logged removal + 59.0 s at the earliest —
 * a spike of 38 presses in [59.0, 59.1), 11 below it (58.4–58.9, 0.75 %), none
 * under 58. Taken as the floor of that spike, not its minimum: at 59 the
 * ledger calls Guardian Spirit "certainly on cooldown" at 11 real presses,
 * the old "60 from the press" model at 7 — the same rate — while the old
 * model called it ready 11 s before the priest could have had it.
 */
export const GUARDIAN_ANGEL_LOGGED_EXPIRY_LAG_S = 1;

/**
 * The cooldown Guardian Angel gives THIS Guardian Spirit press, in seconds
 * from the press. Saved → the untouched official value (`baseCooldownSeconds`).
 * Expired → the talent "reduces its remaining cooldown to 60 sec" WHEN THE
 * BUFF EXPIRES (reliability audit C4, 2026-09-25), so the clock starts at the
 * buff's end, not the press: (buff end − lag − press) + `fastCooldownSeconds`,
 * the latter being the entry-level value `CUSTOM_TALENT_MODIFIERS["47788"]`
 * already resolves to (180 − 120). The buff's end is this priest's first
 * SPELL_AURA_REMOVED of 47788 after the press ON THE PRESS'S TARGET (the
 * press's own SPELL_CAST_SUCCESS names it), capped at the caster's full
 * buff duration (`buffFullDurationForCaster`: 10 + Foreseen Circumstances 2);
 * the full duration when no removal is logged. Only when no press row is
 * found does any unit's removal count. Pipeline T282 (audit-1215
 * 19-a8512cca r1 D1): the copy a Divine Hymn press puts on the priest
 * (`[YOU] [PROC] Guardian Spirit (no press)`) went up 1.7 s after a press on
 * an ally and was removed when the Hymn was kicked, 2.7 s after the press;
 * read on any unit, that removal started the 60 s, ~9 s before the pressed
 * buff on the ally expired.
 */
export function guardianSpiritCastCooldownSeconds(
  caster: ICombatUnit,
  units: Iterable<Pick<ICombatUnit, "id" | "auraEvents">>,
  castTimeSeconds: number,
  matchStartMs: number,
  baseCooldownSeconds: number,
  fastCooldownSeconds: number,
): number {
  if (guardianSpiritSaved(caster, castTimeSeconds, matchStartMs))
    return baseCooldownSeconds;
  const castMs = matchStartMs + castTimeSeconds * 1000;
  const full =
    buffFullDurationForCaster(GUARDIAN_SPIRIT_SPELL_ID, caster, castMs) ?? 0;
  let buffSeconds = full;
  const targetId = (caster.spellCastEvents ?? []).find(
    (e) =>
      e.spellId === GUARDIAN_SPIRIT_SPELL_ID &&
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      Math.abs(e.logLine.timestamp - castMs) <= 1,
  )?.destUnitId;
  for (const u of units) {
    if (targetId && u.id !== targetId) continue;
    // a re-broadcast's REMOVED is not the buff's end (work order
    // 2026-10-14d #9 — `dropAuraRebroadcasts`)
    for (const a of dropAuraRebroadcasts(u.auraEvents))
      if (
        a.spellId === GUARDIAN_SPIRIT_SPELL_ID &&
        a.srcUnitId === caster.id &&
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        (!targetId || a.destUnitId === targetId)
      ) {
        const s = (a.timestamp - castMs) / 1000;
        if (s >= 0 && s < buffSeconds) buffSeconds = s;
      }
  }
  return buffSeconds - GUARDIAN_ANGEL_LOGGED_EXPIRY_LAG_S + fastCooldownSeconds;
}

/**
 * How the ledger recovers the press at `castSeconds`: from when, and for how
 * long. The press is matched to the ledger cast it was merged into (the
 * latest at or before it, within the ledger's 2 s de-duplication). When that
 * cast carries a per-cast override, the override counts from THAT cast's own
 * time — a raw press merged 1.5 s later must not push the recovery 1.5 s back
 * (codex astra review of a3a23a04, 2026-09-26: 10 s + 11.5 s presses, 71 s
 * override → the ledger says ready at 81, the raw path had said 82.5).
 * Otherwise the raw press with the entry-level value, unchanged. Lets a
 * consumer reading raw cast events — deathOutcomeAnalysis' `isAvailableAt` —
 * price a press exactly as `cdAvailableAt` does.
 */
export function castRecovery(
  cd: Pick<IMajorCooldownInfo, "casts" | "cooldownSeconds">,
  castSeconds: number,
): { fromSeconds: number; cooldownSeconds: number } {
  let merged: ICooldownCast | undefined;
  for (const c of cd.casts)
    if (c.timeSeconds <= castSeconds && castSeconds - c.timeSeconds <= 2)
      merged = c;
  return merged?.cooldownSecondsOverride !== undefined
    ? {
        fromSeconds: merged.timeSeconds,
        cooldownSeconds: merged.cooldownSecondsOverride,
      }
    : { fromSeconds: castSeconds, cooldownSeconds: cd.cooldownSeconds };
}

/**
 * Passive proc spells that emit SPELL_CAST_SUCCESS but are not intentional
 * player casts. Filtering them removes noise from the [YOU] [CAST] timeline,
 * from the cooldown ledger's cast list, and from `extractRotations` (which
 * feeds the corpus reference_vectors).
 *
 * **Id-keyed since 2026-09-11.** This list used to hold eight ENGLISH NAMES,
 * and all three consumers compared them against the raw log's `spellName` —
 * which is CLIENT-LOCALISED, so on a non-English client the list matched
 * nothing at all and every proc sailed through. Measured on 300 S2 archive
 * logs: Reclamation emits 3,604 SPELL_CAST_SUCCESS, of which **844 (23.4%)
 * are logged as 回收复用 / Rückgewinnung**. Spell ids are language-independent;
 * `PASSIVE_SPELL_BLOCKLIST` below survives only as a fallback layer for procs
 * whose id is not pinned.
 *
 * Reverse direction, same measurement (Curated-List Completeness Rule): of the
 * eight names, only Reclamation still emits any cast at all — the resolved ids
 * of the other seven produce **zero** SPELL_CAST_SUCCESS in those 300 logs,
 * and three of them (Nature's Vigor, Resounding Voice, Eminence) no longer
 * resolve to any id the corpus has ever observed. They stay in the name
 * fallback so an English log cannot regress, but they are deliberately NOT in
 * the id table: a zero-occurrence row there is exactly what `curatedRotScan`
 * exists to flag.
 */
export const PASSIVE_PROC_CAST_IDS: ReadonlyMap<string, string> = new Map([
  // 71319 SpellMisc 92379: talent 120679 is passive (0x40). Both
  // family 9 / mask word 3 bit 16 variants summon (172237, 326461).
  // In 687 logs all 4,262 successes had summon receipts, zero starts
  // or failures. 1,163 followed another within 1 s despite 10 s CDs.
  // 3,325 followed Kill Command within 100 ms, another 933 followed
  // bleed ticks. Four triggers unresolved. Never infer the trigger here.
  ["132764", "Dire Beast summon (3,422 successes)"],
  ["219199", "Dire Beast summon (840 successes)"],
  [
    "1223412",
    "Soul Fragment (Devourer) — creates the collectible area trigger (SpellEffect 1211341) and triggers 1245584. The player can collect it by moving or casting Reap 1226019. All 58,562 success rows in 81 archives were untargeted with zero Fury cost, including multiple fragments in one millisecond.",
  ],
  [
    "415388",
    "Reclamation (Holy Paladin) — passive proc; 3,604 casts over 300 S2 logs, ~24% of the spec's raw cast count (healer-study passive_ids.json)",
  ],
  [
    "289655",
    "Sanctified Ground (Holy Priest) — a talent's row: no DB2 SpellCooldowns row (`isButtonPress` false), logged 15–60 ms after a Holy Word: Serenity (fact11 D3, 0af2e488: 17 rows, one inside a Storm Bolt stun read `[YOU] [CAST] … succeeded after CC arrived`); scan5 castLineNoButton is this list's forward check",
  ],
  [
    "341263",
    "Shadowy Apparition (Shadow Priest) — the Shadowy Apparitions talent's trigger row beside its hit 148859: no DB2 SpellCooldowns row (`isButtonPress` false), no target, no CAST_START; 8,710 rows by 41 priests in 58 of the 605 archives, 2,743 of them under 0.75 s after the caster's previous one (pipeline T152, fact14 D19, 95d4affb: `postKick=acted on another school 1.5s later (Shadowy Apparition; not a hard cast)` for a Mind Flay: Insanity channel begun 2 ms later)",
  ],
  [
    "1250385",
    "Spectral Illusion (Priest) — the Spectral Illusion talent 1250378's row behind a Fade press (DB2: the passive talent triggers 1250385, a 4 s summon + aura; no SpellCooldowns row, `isButtonPress` false): 79 rows by 13 priests in 15 of the 605 archives, every one after a Fade 586 of the same caster — 66 in its millisecond, 13 one millisecond later, none without one (pipeline T245, b14ac981 r1 0:53: `[YOU] [CAST]   Spectral Illusion` beside the Fade); scan5 castLineNoButton is this list's forward check",
  ],
  [
    "420217",
    "Rescue (the rescued unit's row) — written by the unit an Evoker's Rescue 370665 carried, with no target, 0.27–1.46 s after the press (the 370665 debuff on it, then 370667, then this row); no DB2 SpellCooldowns row (`isButtonPress` false). DB2 links no press to it: its only trigger edge is 411226's JUMP_DEST effect, an id the corpus never logs, and dropping children of unlogged JUMP_DEST parents would also drop Heroic Leap's 52174 (codex 85-claude-b-T334-1). On the 605, 12.1.5 and cover manifests all 42 rows, and 80 of 80 on the wide 728, followed a same-team Evoker's 370665 on the writer, Evoker writers included (pipeline T334, 8f110f66 r1 3:28: `[YOU] [CAST]   Rescue` for a healer the Evoker rescued); scan5 castLineNoButton is this list's forward check",
  ],
]);

/**
 * Language-dependent fallback for the passive procs whose id is not pinned.
 * Do not consume directly — call `isPassiveProcCast`, which checks the id
 * table first. Kept non-empty so English logs keep their old behaviour.
 */
export const PASSIVE_SPELL_BLOCKLIST = new Set([
  "Reclamation",
  "Infusion of Light",
  "Ysera's Gift",
  "Nature's Vigor",
  "Resounding Voice",
  "Eminence",
  "Awakening",
  "Divine Purpose",
]);

/**
 * "Is this SPELL_CAST_SUCCESS a passive proc rather than a button press" — the
 * single predicate for all three consumers (cooldown ledger, [YOU] [CAST]
 * timeline, `extractRotations`). Id first, raw localized name second.
 */
export function isPassiveProcCast(e: {
  spellId?: string;
  spellName?: string;
}): boolean {
  if (e.spellId && PASSIVE_PROC_CAST_IDS.has(e.spellId)) return true;
  return !!e.spellName && PASSIVE_SPELL_BLOCKLIST.has(e.spellName);
}

/**
 * Spec-exclusive spells: if a spell ID appears here, it is only valid for the listed specs.
 * Any other spec that shares the same class will have this spell filtered out.
 * Covers all tagged (Offensive/Defensive/Control) spells in classMetadata that are
 * listed under a spec-specific comment block.
 */
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
// 2026-08-21 S2 corpus scan (10,682 matches): removed Rapture 47536, Psychic Horror 64044, Dark Soul: Instability 113858, Shadowy Duel 207736, Icy Veins 12472, Wyvern Sting 19386, Fel Eruption 211881; 79140 Vendetta → Deathmark 360194/1248010 — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
// Reliability round 2 W1g (2026-09-26): `ledgerGapScan` (605 archive files)
// found 13 rows contradicted by casts from excluded specs; each was checked
// against the DB2 talent trees (every spec whose tree holds the spell) and,
// for spells no tree holds, the corpus casters. Deleted as class-wide: Gouge,
// Blind, Evasion, Smoke Bomb (all three rogues), Blessing of Sacrifice,
// Fortifying Brew (Windwalker 83 rounds, Mistweaver 65), Spirit Walk, Sigil of
// Misery, Rescue, Scatter Shot (BM 167, Survival 46). Widened: Intimidation
// (+Survival), Shadowstep (+Subtlety), Skull Bash (+Guardian). The ledger now
// also lets cast / talent / PvP-talent evidence override a row.
export const SPEC_EXCLUSIVE_SPELLS: Record<string, CombatUnitSpec[]> = {
  // Druid
  "102560": [CombatUnitSpec.Druid_Balance], // Incarnation: Chosen of Elune
  "194223": [CombatUnitSpec.Druid_Balance], // Celestial Alignment
  "102543": [CombatUnitSpec.Druid_Feral], // Incarnation: King of the Jungle
  "106839": [CombatUnitSpec.Druid_Feral, CombatUnitSpec.Druid_Guardian], // Skull Bash (DB2 trees: Feral + Guardian)
  "106951": [CombatUnitSpec.Druid_Feral], // Berserk
  "102558": [CombatUnitSpec.Druid_Guardian], // Incarnation: Guardian of Ursoc
  "18562": [CombatUnitSpec.Druid_Restoration], // Swiftmend
  "33891": [CombatUnitSpec.Druid_Restoration], // Incarnation: Tree of Life
  "102342": [CombatUnitSpec.Druid_Restoration], // Ironbark
  "236696": [CombatUnitSpec.Druid_Restoration], // Thorns
  "740": [CombatUnitSpec.Druid_Restoration], // Tranquility
  // Monk
  "122470": [CombatUnitSpec.Monk_Windwalker], // Touch of Karma
  "123904": [CombatUnitSpec.Monk_Windwalker], // Invoke Xuen, the White Tiger
  "137639": [CombatUnitSpec.Monk_Windwalker], // Storm, Earth, and Fire
  "201318": [CombatUnitSpec.Monk_Windwalker], // Fortifying Elixir
  "116849": [CombatUnitSpec.Monk_Mistweaver], // Life Cocoon
  // Paladin
  "498": [CombatUnitSpec.Paladin_Holy], // Divine Protection
  "199448": [CombatUnitSpec.Paladin_Holy], // Blessing of Sacrifice
  "210294": [CombatUnitSpec.Paladin_Holy], // Divine Favor
  "31821": [CombatUnitSpec.Paladin_Holy], // Aura Mastery
  "216331": [CombatUnitSpec.Paladin_Holy], // Avenging Crusader
  "86659": [CombatUnitSpec.Paladin_Protection], // Guardian of Ancient Kings
  "337851": [CombatUnitSpec.Paladin_Protection], // Guardian of Ancient Kings
  "337852": [CombatUnitSpec.Paladin_Protection], // Reign of Ancient Kings
  "228049": [CombatUnitSpec.Paladin_Protection], // Guardian of the Forgotten Queen
  "31850": [CombatUnitSpec.Paladin_Protection], // Ardent Defender
  // Priest
  "33206": [CombatUnitSpec.Priest_Discipline], // Pain Suppression
  "62618": [CombatUnitSpec.Priest_Discipline], // Power Word: Barrier
  "81782": [CombatUnitSpec.Priest_Discipline], // Power Word: Barrier
  "197871": [CombatUnitSpec.Priest_Discipline], // Dark Archangel
  // 19236 Desperate Prayer 不在此表:三系牧师都有。2026-08-22 语料实测(60 场 / 200 轮)
  // 施放 49 次,其中暗影 28 次 / 5 人、神圣 15 次 / 6 人、戒律 6 次 / 4 人 —— 69.4% 的真实施放来自
  // 被这条 Holy-only 排除掉的专精,那些牧师的绝望祷言对整条大 CD 台账完全不可见(GH #28 附带发现)。
  "196762": [CombatUnitSpec.Priest_Holy], // Inner Focus
  "200183": [CombatUnitSpec.Priest_Holy], // Apotheosis
  "88625": [CombatUnitSpec.Priest_Holy], // Holy Word: Chastise (fact2 C6, 2026-10-20)
  "47788": [CombatUnitSpec.Priest_Holy], // Guardian Spirit
  "64843": [CombatUnitSpec.Priest_Holy], // Divine Hymn
  "47585": [CombatUnitSpec.Priest_Shadow], // Dispersion
  // Rogue
  "36554": [CombatUnitSpec.Rogue_Assassination, CombatUnitSpec.Rogue_Subtlety], // Shadowstep (corpus: Subtlety casts it)
  "360194": [CombatUnitSpec.Rogue_Assassination], // Deathmark (2026-08-21: was 79140 Vendetta, wrong id)
  "1248010": [CombatUnitSpec.Rogue_Assassination], // Deathmark self-energize only. Spec restriction, never a second press.
  "13750": [CombatUnitSpec.Rogue_Outlaw], // Adrenaline Rush
  "51690": [CombatUnitSpec.Rogue_Outlaw], // Killing Spree
  "121471": [CombatUnitSpec.Rogue_Subtlety], // Shadow Blades
  "185313": [CombatUnitSpec.Rogue_Subtlety], // Shadow Dance
  "185422": [CombatUnitSpec.Rogue_Subtlety], // Shadow Dance
  "213981": [CombatUnitSpec.Rogue_Subtlety], // Cold Blood
  // Shaman
  "191634": [CombatUnitSpec.Shaman_Elemental], // Stormkeeper
  "98008": [CombatUnitSpec.Shaman_Restoration], // Spirit Link Totem
  "204293": [CombatUnitSpec.Shaman_Restoration], // Spirit Link
  "204336": [
    CombatUnitSpec.Shaman_Elemental,
    CombatUnitSpec.Shaman_Enhancement,
    CombatUnitSpec.Shaman_Restoration,
  ], // Grounding Totem
  // Mage
  "205025": [CombatUnitSpec.Mage_Arcane], // Presence of Mind
  "190319": [CombatUnitSpec.Mage_Fire], // Combustion
  // Hunter
  "19574": [CombatUnitSpec.Hunter_BeastMastery], // Bestial Wrath
  "24394": [CombatUnitSpec.Hunter_BeastMastery, CombatUnitSpec.Hunter_Survival], // Intimidation
  "19577": [CombatUnitSpec.Hunter_BeastMastery, CombatUnitSpec.Hunter_Survival], // Intimidation (DB2 trees: BM + Survival)
  // Death Knight
  "55233": [CombatUnitSpec.DeathKnight_Blood], // Vampiric Blood
  "49028": [CombatUnitSpec.DeathKnight_Blood], // Dancing Rune Weapon
  "108199": [CombatUnitSpec.DeathKnight_Blood], // Gorefiend's Grasp
  "221562": [
    CombatUnitSpec.DeathKnight_Blood,
    CombatUnitSpec.DeathKnight_Frost,
    CombatUnitSpec.DeathKnight_Unholy,
  ], // Asphyxiate
  "51271": [CombatUnitSpec.DeathKnight_Frost], // Pillar of Frost
  "279302": [CombatUnitSpec.DeathKnight_Frost], // Frostwyrm's Fury
  "196770": [CombatUnitSpec.DeathKnight_Frost], // Remorseless Winter
  "152279": [CombatUnitSpec.DeathKnight_Frost], // Breath of Sindragosa
  "42650": [CombatUnitSpec.DeathKnight_Unholy], // Army of the Dead
  "49206": [CombatUnitSpec.DeathKnight_Unholy], // Summon Gargoyle
  "220143": [CombatUnitSpec.DeathKnight_Unholy], // Apocalypse
  // Evoker
  "375087": [CombatUnitSpec.Evoker_Devastation], // Dragonrage
  "363916": [
    CombatUnitSpec.Evoker_Devastation,
    CombatUnitSpec.Evoker_Preservation,
    CombatUnitSpec.Evoker_Augmentation,
  ], // Obsidian Scales
  "359816": [CombatUnitSpec.Evoker_Preservation], // Dream Flight
  "363534": [CombatUnitSpec.Evoker_Preservation], // Rewind
  "370960": [CombatUnitSpec.Evoker_Preservation], // Emerald Communion
  "370537": [CombatUnitSpec.Evoker_Preservation], // Stasis
  "403631": [CombatUnitSpec.Evoker_Augmentation], // Breath of Eons
  "442204": [CombatUnitSpec.Evoker_Augmentation], // Breath of Eons (Maneuverability)
  "404977": [CombatUnitSpec.Evoker_Augmentation], // Time Skip
  "360828": [CombatUnitSpec.Evoker_Augmentation], // Blistering Scales
};

/** Ignore available windows shorter than this (e.g. just before match ends).
 *
 * GH #34 batch 4 (2026-08-28), 300 matches / 8,326 kept healer-owner
 * available windows: (3,5] 182 · (5,8] 245 · (8,10] 176 · (10,20] 1,376 ·
 * (20,30] 1,059 · (30,60] 1,851 · > 60 3,437 — ≤ 5 s is 2.2 %, ≤ 10 s 7.2 %.
 * The 3 s grace sits at the very bottom of the distribution (raising it to
 * 5 s would drop 2.2 % of windows). Measured, not official. */
const GRACE_SECONDS = 3;

export type DefensiveTimingLabel =
  "Optimal" | "Early" | "Late" | "Reactive" | "Unnecessary" | "Unknown";

export interface ICooldownCast {
  timeSeconds: number;
  /** The name of the spell this press logged, when it is a DB2 override
   * variant sharing the entry's cooldown (`OVERRIDE_VARIANTS_GENERATED`)
   * and its name differs from the entry's `spellName` — Predator's Wake
   * 1259431 counted on a The Hunt 1246167 row, or the reverse. The ledger
   * key and the counter stay the entry's; every line anchored on the press
   * prints this name (user 2026-10-28: a shared-cooldown variant counts with
   * its base spell under its own name). Read it through `castSpellName`. */
  pressedName?: string;
  /** The id this press logged, when it is a DB2 override variant sharing the
   * entry's cooldown and not the entry's own id (the press `pressedName`
   * names): the aura it puts up is the variant's own (Predator's Wake's
   * 1259431, not The Hunt's 1246167) — what `[BUFF FADED]` pairs on. */
  pressedId?: string;
  /**
   * Per-cast cooldown in seconds, when THIS press recovers differently from
   * the entry's `cooldownSeconds`. Only Guardian Angel needs it today: the
   * Guardian Spirit press that actually saved someone keeps the official 180s
   * while the one that expired comes back 60 s after the buff ended (see
   * `guardianSpiritCastCooldownSeconds`). Absent on every other cast —
   * consumers fall back to the entry-level value (`castRecovery`).
   */
  cooldownSecondsOverride?: number;
  /** A free press (`freeRecast`): the press whose cooldown it stands on. */
  freeRecastOf?: number;
  /** The press was the unit's controlled pet's own spell, taken in as the
   * unit's save (`petPressedSaveRows`, T549): its `[YOU]` / `[TEAM] [CD]`
   * line names it with `PET_PRESS_NOTE` (ruling R232). */
  byPet?: true;
  /** A press that opened a free-recast window (`FREE_RECAST_WINDOWS`,
   * Escape from Reality): until this instant the spell can be pressed again
   * ignoring its cooldown, so it is available while the window is unused. */
  freeRecastUntil?: number;
  /** This press WAS the free recast: it neither spends nor restarts the
   * cooldown (its override is anchored on the press that opened the window). */
  freeRecast?: boolean;
  /** This free recast is one the loadout counts as the button seen back
   * (`IFreeRecastWindow.kitCountsRecast`, ruling R182) — `ownShortestRecast`. */
  kitRecast?: true;
  /** After this press a buff's bonus charge (aura 411, a raised charge cap:
   * Call of the Elder Druid's Frenzied Regeneration) was in hand over this
   * span — the spell was available then though this press's recharge ran
   * (pipeline T292, codex 85-tk-L6-T292-4 #1/#2). */
  bonusChargeHeld?: {
    fromSeconds: number;
    toSeconds: number;
    /** the press that cut the span (the one that spent the charge, or the
     *  next press) and where it ran to without it — a view that drops
     *  that press (`{ before: true }`) reads the open end (codex
     *  85-tk-L6-T292-7 #2) */
    cutBySeconds?: number;
    openToSeconds?: number;
  };
  /** This free press spent a buff's bonus charge (T292) — not a Time
   * Spiral consumption (codex 85-tk-L6-T292-6 #4: the recast audit read
   * 517810f2 r5 18.485 s as Time Spiral). */
  bonusChargeSpent?: boolean;
  /** This press's own cooldown before event reductions, when it is not the
   * entry's (`PER_PRESS_STACK_COOLDOWNS`: Cycle of Hatred's stacks) —
   * `applyEventReductions` starts from it. */
  baseCooldownSeconds?: number;
  /** An empowered hold that ended in SPELL_EMPOWER_INTERRUPT (never
   * released): nothing fired and no cooldown started — carried as a
   * `freeRecast` that stands on the last press that spent one, not a free
   * press (GH #183). */
  unreleased?: true;
  /** No cast row dates this press exactly: it is timed at the latest it can have
   * been (`hiddenPressMs`: the batch that re-stated the unit;
   * `effectEvidenceCastSeconds`: its effect's first row; a success may
   * also be re-stated with its aura), so the real press
   * is at or before `timeSeconds`. A reader measuring a recast from it has
   * an upper bound, not an instant (codex 85-tk-E-T16-2b). */
  timedAtLatest?: true;
  /** Event reductions that pulled this press's ready instant in (Storm
   * Conduit's Lightning Bolts): `cooldownSecondsOverride` is the final
   * R − press, right for "available at t" (R ≤ t); "seconds until ready" at t
   * must subtract only the reductions that had happened by t (agy review
   * 2026-09-26 — the override alone counts later bolts early). */
  reductions?: ReadonlyArray<{
    atSeconds: number;
    seconds: number;
    /** `seconds: Infinity` gives back one charge, the running recharge
     * kept, not every charge */
    oneCharge?: true;
  }>;
  /** Seconds the spell sat ready before this press that came off its
   * cooldown (`IDLE_COOLDOWN_CREDITS`, Control of the Dream). Already in
   * `cooldownSecondsOverride`; with `reductions`, "seconds until ready"
   * starts from cooldown − credit. */
  idleCreditSeconds?: number;
  /** Timing classification relative to enemy burst activity. Only set for Defensive/External CDs. */
  timingLabel?: DefensiveTimingLabel;
  /** One-line reason for the timing label */
  timingContext?: string;
  /** HP% of the target unit AT THE PRESS (`hpAtPress`), 0–100, when
   * available from advanced logging. Readers: the [UNNECESSARY] threshold and
   * the questionable-external facts (A21 extension, 2026-10-01). */
  targetHpPct?: number;
  /** Name of the unit the spell was cast on (from destUnitName), when available */
  targetName?: string;
  /** F15 C1: the ally a talent-shared wall's press put its copy on
   * (`allyCopyRecipient` — Flameshaper Obsidian Scales), read from the
   * ally's own aura. Absent when the press stayed on the caster. */
  allyCopyOn?: string;
  /**
   * 17a: distance in seconds to the nearest aligned burst window (before or after the cast).
   * Only set when timingLabel === "Unnecessary" — computed once here (annotateDefensiveTimings
   * already has `enemyCDTimeline.alignedBurstWindows` in scope) so candidateFindings'
   * questionable-external event can read it instead of re-deriving burst-window distance from
   * scratch (single-source predicate: computed in one place, consumed in many;
   * never re-implement the window geometry).
   */
  nearestBurstGapS?: number;
}

/** A press's ready instant once the event reductions up to `untilSeconds`
 * happened, in order, each at its own instant: none reaches past the moment it
 * happened, so a full reset (`seconds` Infinity) brings the cooldown back at
 * the reset, not at 0. */
export function readyAfterReductions(
  readySeconds: number,
  reductions: ReadonlyArray<{ atSeconds: number; seconds: number }>,
  untilSeconds = Infinity,
): number {
  let ready = readySeconds;
  for (const r of reductions) {
    if (r.atSeconds > untilSeconds || r.atSeconds >= ready) break;
    ready = Math.max(r.atSeconds, ready - r.seconds);
  }
  return ready;
}

/** `ICooldownCast.pressedId` for a press logged as `pressId` on the entry
 * `spell`: the press's id when the two ids are distinct DB2 override variants
 * of one cooldown, else undefined. */
function overrideVariantPressId(
  pressId: string | null | undefined,
  spell: { spellId: string },
  logEpochMs: LogInstant,
): string | undefined {
  if (!pressId || pressId === spell.spellId) return undefined;
  if (
    !(pressId in OVERRIDE_VARIANTS_GENERATED) &&
    !(spell.spellId in OVERRIDE_VARIANTS_GENERATED)
  )
    return undefined;
  if (
    canonicalSpellId(pressId, logEpochMs) !==
    canonicalSpellId(spell.spellId, logEpochMs)
  )
    return undefined;
  return pressId;
}

/** `ICooldownCast.pressedName` for a press logged as `pressId` on the entry
 * `spell`: the press's own name when the two ids are distinct DB2 override
 * variants of one cooldown (`overrideVariantPressId`) and the names differ,
 * else undefined. */
function overrideVariantPressName(
  pressId: string | null | undefined,
  spell: { spellId: string; name: string },
  logEpochMs: LogInstant,
): string | undefined {
  const id = overrideVariantPressId(pressId, spell, logEpochMs);
  if (!id) return undefined;
  const name = getEnglishSpellName(id, "");
  return name && name !== spell.name ? name : undefined;
}

/** The name a line anchored on `cast` prints: the press's own name when it
 * logged a shared-cooldown variant of the entry (`pressedName`), else the
 * entry's. */
export function castSpellName(
  cd: { spellName: string },
  cast: Pick<ICooldownCast, "pressedName">,
): string {
  return cast.pressedName ?? cd.spellName;
}

/**
 * Shared HP sampling radius for prompt-rendered HP claims (B4 residual fix,
 * 2026-07-14 audit). Every renderer that prints an HP% for a specific instant
 * ([STATE] baseline ticks, [DMG SPIKE] endpoints, death HP-trajectory
 * checkpoints, burst most-pressured readings) must sample within this radius
 * of the claimed instant, or print nothing — otherwise two lines about the
 * same second can disagree and force the model to guess which is real.
 */
export const HP_SAMPLE_RADIUS_MS = 3_000;

/*
 * There used to be a second constant here: HP_SAMPLE_RADIUS_CRITICAL_MS = 1500
 * (a narrowed radius for "critical" windows) plus a selector predicate
 * hpSampleRadiusMs(). The whole thing was deleted on 2026-07-20. The reasons are
 * recorded here so nobody re-adds it on the intuition that "critical moments
 * deserve fresher readings":
 *
 * 1. **It did not fix the problem it claimed to fix.** The theory was that
 *    "two HP lines for the same second disagree" came from the two sides using
 *    different radii, so the radius was collapsed into a shared predicate —
 *    measured result: 26/50 → 26/50, not a single number moved. Because
 *    getUnitHpAtTimestamp first picks the nearest sample and only then uses the
 *    radius to accept or reject it: changing the radius can only turn the value
 *    into null, it **can never change the value that was picked**. The real root
 *    cause was the two queries not landing on the same grid (see
 *    toRenderSecond); aligning the instants is what drove it to zero.
 * 2. **It was redundant with an existing mechanism.** "Repeated sampling on
 *    dense ticks" was already handled by the STATE emission gate (a line is
 *    emitted only on ≥10% HP change or a status change) — that is row-level
 *    dedup and does not need to be implemented by throwing data away.
 * 3. **It actively lost coverage, and lost it exactly where it mattered most.**
 *    Measured on 24/50 matches, ±1.5s dropped whole units out of the [STATE]
 *    lines — and critical windows are precisely when the model most needs the
 *    full team's health. The units dropped were the ones with sparse
 *    advancedActions — i.e. the people who were NOT being attacked, whose HP was
 *    flat anyway, so a ±3s reading is perfectly accurate for them.
 *
 * Conclusion: use HP_SAMPLE_RADIUS_MS everywhere. To improve freshness, change
 * the emission gate or the sampling source — do not introduce a second radius.
 */

/**
 * Returns the unit's HP percentage on the past-preferred point reading.
 */
export function getUnitHpAtTimestamp(
  unit: ICombatUnit,
  timestampMs: number,
  maxDtMs = HP_SAMPLE_RADIUS_MS,
): number | null {
  return unitHpSampleAt(unit, timestampMs, maxDtMs)?.pct ?? null;
}

/**
 * `getUnitHpAtTimestamp` plus WHEN the reading was taken: the advanced action
 * it picked can sit up to `maxDtMs` either side of the asked instant. A fact
 * that pairs the reading with "the damage just before it" must end that
 * window at `sampleMs`, not at the asked instant (triage 2026-09-29 H3:
 * 95127ab4's crossing hit landed 93 ms after the whole second, so `dmg2s`
 * said 12 % for a reading that had just taken 33 %).
 */
export function unitHpSampleAt(
  unit: ICombatUnit,
  timestampMs: number,
  maxDtMs = HP_SAMPLE_RADIUS_MS,
): { pct: number; sampleMs: number; raw: number } | null {
  // fact2 (2026-10-20, the [STATE] sampler): the state AT an instant is the
  // last reading at or before it — a hit or a heal later in that second is
  // not in it (the [STATE] legend's own rule). Nearest-either-side took a
  // reading up to `maxDtMs` AFTER the instant: 83219f2b 0:31 printed 55
  // (a Shadowstrike at 0:31.395) for a unit the log read at 58 through
  // 0:31.021; 280d1cbb 0:28 printed 82 (0:28.545) beside the same
  // second's `self: 100% HP` press line. With no reading before it inside
  // the radius, the first one after it stands — its first LINE (T439, GH
  // #225 E3): `binarySearchClosest` walked on to the last line of that
  // millisecond, GH #100's rule for an instant at or before the asked one,
  // and took in what happened after the tick (7288b7c7 r0 1:56: the first
  // reading after 3.8 s without one is 1:56.144 at 77 %, a Soul Immolation
  // heal in that millisecond made the next line 80 %, and the tick printed
  // 80).
  const closestAction = hpReadingRowAt(
    unit,
    timestampMs,
    maxDtMs,
    "past-preferred",
  );
  if (!closestAction) return null;

  // `raw`: the unrounded reading of the row that was read — the trough
  // tells two readings of one whole percent apart by it, and several rows
  // can share `sampleMs` (T439)
  const raw =
    closestAction.advancedActorCurrentHp / hpReadingMaxHp(unit, closestAction);
  return {
    pct: Math.round(raw * 100),
    sampleMs: closestAction.logLine.timestamp,
    raw,
  };
}

/**
 * A press's own instant heal is logged up to this long BEFORE the press's
 * SPELL_CAST_SUCCESS line (06bb9860 Lay on Hands: SPELL_HEAL 18.487, SUCCESS
 * 18.488; a few ms on every instant self-heal measured). Editorial bound for
 * "this heal belongs to this press".
 */
export const PRESS_EFFECT_LEAD_MS = 50;

/**
 * A press's instant heal that the log writes under ANOTHER id than the
 * press's, with no DB2 trigger link between them (a scripted talent heal):
 * press id → its heal ids. `hpAtPress` takes such a heal in the press's lead
 * as the press's own, as it does a heal under the press's own id — without
 * it, a round with one press is one coincidence and the rule
 * (`pairedAsRule`) cannot pair it (pipeline T286, codex 85-tk-L1-T286-1 #2:
 * dac75479 r2 0:36, the 50 % after the heal printed for a 40 % press).
 *
 * Evidence (Game-Behaviour Rule):
 *  - Invigorating Fury 383468 (Warrior talent), tooltip, live 12.1.5.70391:
 *    「狂怒回复的持续时间延长${$s1/1000}秒，并立即回复$s2%的最大生命值」
 *    (Enraged Regeneration lasts longer and instantly heals for $s2 % of
 *    maximum health). DB2: its effect 0 (aura 107) class mask covers both
 *    184364 and 385174; effect 1 (a dummy, bp 10) is the scripted heal; the
 *    heal 385174 bears the talent's name (`castEffectNominations`: via
 *    name, 383468).
 *  - corpus (605 + the 285-file 12.1.5 set, 74 archives): 100 of 100
 *    self-heals 385174 lie within `PRESS_EFFECT_LEAD_MS` before an
 *    Enraged Regeneration 184364 SUCCESS / APPLIED / REFRESH of the same
 *    warrior; 0 elsewhere.
 * Registered in curatedIdRegistry.
 */
export const PRESS_TRIGGERED_HEAL_IDS: Readonly<
  Record<string, readonly string[]>
> = {
  "184364": ["385174"], // Enraged Regeneration → Invigorating Fury
};

/**
 * The timeline tags whose inline HP number is the HP AT THE PRESS
 * (`hpAtPress`), not the `[STATE]` reading of the displayed second — the one
 * signed exception to "HP is sampled on the rendered whole-second grid"
 * (user ruling 2026-09-30, triage A21: enemy-def R8 × hp-state X-R8). The
 * gate `checkSameSecondHpConsistency` imports this list and does not compare
 * those lines with the same-second `[STATE]` tick; every other HP number in
 * the prompt stays on the grid.
 */
export const PRESS_HP_LINE_TAGS: readonly string[] = [
  "[YOU] [CD]",
  "[YOU] [CC]",
  "[YOU] [PROC]",
  "[YOU] [CAST]",
  "[ENEMY DEF]",
  "[ENEMY TRINKET]",
];

/**
 * User ruling R178 (2026-12-08, pipeline T626; GH #268 F3 = GH #225 R9):
 * an activation of the unit's own aura that the log wrote NO cast row for
 * (a passive: Well-Honed Instincts' Frenzied Regeneration) has its aura's
 * APPLIED row as the press's row — the D31 rule with the aura row as the
 * cut. A reading of the unit in that ms logged before that row is its HP at
 * the activation (f170d4e6 3:42.992: a Dawnlight tick 39.4 %, then the
 * APPLIED — the line read the 42 % of the reading before that ms; 1e136067
 * 2:36: 37 % read 45 %).
 *
 * Returns the line of the APPLIED row of `cast.spellId` the unit put on
 * itself at `pressMs`; undefined when another unit pressed it, when the
 * reader named the press's row itself, or when a cast row of the press (its
 * own id, the aura's cast, the reader's `pressSpellId`) is logged within
 * `AURA_BEFORE_CAST_ROW_MAX_MS` of it — that press has a cast row, and its
 * rule is the cast row's. A cast row with another row of the aura nearer
 * to it is that row's press, not this one's (codex 85-tk-L13-T626-1 #1:
 * 4474203d r0 23.025 s, the passive's APPLIED, then a pressed one's REFRESH
 * 92 ms on and its cast row 93 ms on — the passive read 41 % for 39 %).
 * An aura another cast of the unit's brought (`isCastBorneAuraAt`: Divine
 * Hymn's Guardian Spirit) has that cast's row too (#2).
 */
export function castlessActivationRowLine(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents">,
  pressMs: number,
  cast: {
    spellId: string;
    srcUnitId: string;
    pressSpellId?: string;
    pressLineIndex?: number;
  },
): number | undefined {
  if (cast.srcUnitId !== unit.id || cast.pressLineIndex !== undefined)
    return undefined;
  if (isCastBorneAuraAt(unit, cast.spellId, pressMs)) return undefined;
  const auraRowsMs = (unit.auraEvents ?? [])
    .filter(
      (a) =>
        (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
        a.spellId === cast.spellId &&
        a.srcUnitId === unit.id &&
        a.destUnitId === unit.id,
    )
    .map((a) => a.logLine.timestamp);
  const pressed = (unit.spellCastEvents ?? []).some((c) => {
    if (
      c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !c.spellId ||
      !(
        isCastOrEffect(c.spellId, cast.spellId) ||
        c.spellId === cast.pressSpellId
      )
    )
      return false;
    const gap = Math.abs(c.logLine.timestamp - pressMs);
    return (
      gap <= AURA_BEFORE_CAST_ROW_MAX_MS &&
      !auraRowsMs.some((ms) => Math.abs(c.logLine.timestamp - ms) < gap)
    );
  });
  if (pressed) return undefined;
  return (unit.auraEvents ?? []).find(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      a.spellId === cast.spellId &&
      a.srcUnitId === unit.id &&
      a.destUnitId === unit.id &&
      a.logLine.timestamp === pressMs,
  )?.logLine.lineIndex;
}

/**
 * HP% (0–100) of `unit` at a press — the reading the log holds JUST BEFORE
 * the press took effect (triage hp-state F-R8 / enemy-def F-E11, ruling A21).
 * A press made in the closest call of a round read like an ordinary moment
 * on the whole-second grid: bd790c92's Bear Form "23% HP" was 8 % at the
 * press, 64a7a24d's Restoral "lowest ally 64%" was the Restoral heal itself
 * (40 % before it).
 *
 * Rule: the unit's last advanced sample strictly before the press — and, when
 * the press's own heal on that unit (same spell, same caster) is logged in
 * the `PRESS_EFFECT_LEAD_MS` before the cast line, before the earliest such
 * heal. With no heal of anyone's on the unit in that lead logged before the
 * cast row (ruling R130: one in the press's ms after it does not count), a
 * sample of the press's own ms logged before its cast row counts too (user
 * ruling 2026-10-23, fact4 D31 — needs the samples' `lineIndex`), and with the
 * press's own heal identified, a sample of that heal's ms logged before it
 * counts whatever else healed the unit around it (user ruling 2026-11-01,
 * fact8 D14). And the HP at a press leans to the lower value (user ruling
 * R217, 2026-12-09): with no heal of the press's own as the cut and no heal
 * by the presser on the unit in the lead before the cast row, the unit's
 * last reading of the press's ms logged before the cast row counts when it
 * is lower than the reading above, whatever another unit healed in the lead;
 * a higher one never counts. NOT the nearest
 * sample at the press ms: an instant heal's healed
 * sample sits a millisecond before its own SUCCESS line, so the nearest
 * sample is the press's own effect (06bb9860 Lay on Hands 32 % → would read
 * 89 %). Bounded by `HP_SAMPLE_RADIUS_MS` like every other HP claim; null
 * when no sample is that near.
 */
export function hpAtPress(
  unit: ICombatUnit,
  pressMs: number,
  cast: {
    spellId: string;
    srcUnitId: string;
    /** the press's cast spell, when the reader asks with the aura it put up
     * and the two differ (T189, fact14 D12: Peaceweaver 353319 is put up by
     * Restoral 388615, whose own heal carries Restoral's id — 65145d1c r0
     * read the healed 100 % for a 94 % press) */
    pressSpellId?: string;
    /** the log line of the press's cast row, when another unit pressed it
     * (a team proc read on a carrier): the unit's reading of the press's ms
     * logged before that row is the HP at the press, as before its own cast
     * row (ruling 2026-10-23; codex 85-tk-L1-T189-1 #1, 517810f2 r6 0:42 —
     * a Garrote tick 85 % in Restoral's ms read 87 %) */
    pressLineIndex?: number;
    /** the unit that pressed it, when it is not `unit` (a press onto an
     * ally or an enemy): its own cast row at `pressMs` is the press's row,
     * found as a self-press's is — the target's reading of the press's ms
     * logged before that row is the HP at the press too (GH #225 B4,
     * pipeline T375: 3c8cd2a3 r0 2:36.072, a Leap of Faith onto a druid at
     * 8.5 % by the Devour reading logged before the cast row read 15 %) */
    presser?: Pick<ICombatUnit, "id" | "spellCastEvents">;
    /** the press's own direct heal as the reader paired it, when its pairing
     * reaches past `PRESS_EFFECT_LEAD_MS` (a heal fact press: Impending
     * Victory's 202166, `healFactRowsOf`): its row is the cut, as any own
     * heal's is (user ruling fact8 D14) — codex 85-tk-L2-T437-1 #2,
     * bb890e12 0:46.940: the heal 59 ms before the cast row, the line read
     * the healed 100 % for a 99 % press */
    ownHeal?: { timestamp: number; lineIndex?: number };
  },
): number | null {
  let cutMs = pressMs;
  /** the line of the press's earliest own direct heal */
  let cutLine: number | undefined;
  let tickAtCut = false;
  if (cast.ownHeal && cast.ownHeal.timestamp <= pressMs) {
    cutMs = cast.ownHeal.timestamp;
    cutLine = cast.ownHeal.lineIndex;
  }
  // the press's own heal may carry its effect's id (fact2 C10: Dream
  // Breath is pressed as 355936 and heals as 355941, its DB2-named effect)
  // or a heal of the press's own name (Holy Prism 114165 heals as 114871,
  // no aura of it in the cast→effect table)
  const isEffectOf = (pressId: string, h: { spellId?: string | null }) =>
    h.spellId === pressId ||
    (!!h.spellId &&
      (effectAuraViaName(pressId, h.spellId) ||
        getEnglishSpellName(h.spellId, "") ===
          getEnglishSpellName(pressId, "")));
  const isOwnEffect = (h: { spellId?: string | null }) =>
    isEffectOf(cast.spellId, h) ||
    (cast.pressSpellId !== undefined && isEffectOf(cast.pressSpellId, h)) ||
    // a press's known heal under another id (`PRESS_TRIGGERED_HEAL_IDS`)
    (!!h.spellId &&
      (PRESS_TRIGGERED_HEAL_IDS[cast.spellId]?.includes(h.spellId) ?? false));
  // …a heal under the press's own id in its ms names the press's heal: a
  // trigger guess (below) stands down — fact8 D14, an Embrace the Shadow proc
  // logged before Desperate Prayer's aura read as the prayer's own heal
  const ownHealAtPress = (unit.healIn ?? []).some(
    (h) =>
      h.logLine.timestamp === pressMs &&
      h.srcUnitId === cast.srcUnitId &&
      h.logLine.event !== LogEvent.SPELL_PERIODIC_HEAL &&
      isOwnEffect(h),
  );
  // …the presser's pet's press of its save among them (T549: a Master's
  // Call logged only as the pet's 53271 — codex 85-tk-L11-T549-1 #5, 605
  // 62a69308 1:43: a reading of the press's ms logged before the pet's row
  // is the press's HP)
  const withPetPresses = (
    u: Partial<Pick<ICombatUnit, "spellCastEvents" | "petSpellCastEvents">>,
  ) => [
    ...(u.spellCastEvents ?? []),
    ...petPressedSaveRows(u, ENEMY_ONLY_SAVE_IDS),
  ];
  const presserRows =
    cast.srcUnitId === unit.id
      ? withPetPresses(unit)
      : cast.presser?.id === cast.srcUnitId
        ? withPetPresses(cast.presser)
        : undefined;
  /** the line of the press's own cast row in its ms */
  const loggedCastRowLine =
    cast.srcUnitId !== unit.id && cast.pressLineIndex !== undefined
      ? cast.pressLineIndex
      : (presserRows ?? []).find(
          (c) =>
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            !!c.spellId &&
            // the press by its cast id, or by the aura it put up — the
            // [ENEMY DEF] reader asks with the aura (codex 20-F17-10 #1,
            // 9bf3a95f r3 1:27.448: Blur 198589 cast, 212800 aura — 62 %
            // read for a 42 % press)
            (isCastOrEffect(c.spellId, cast.spellId) ||
              c.spellId === cast.pressSpellId) &&
            c.logLine.timestamp === pressMs,
        )?.logLine.lineIndex;
  /** …or, for an activation the log wrote no cast row for, the line of its
   * aura's APPLIED row (`castlessActivationRowLine`, ruling R178) */
  const castRowLine =
    loggedCastRowLine ?? castlessActivationRowLine(unit, pressMs, cast);
  /** an own heal of the press (its effect, or the heal it triggered) set
   * the cut */
  let ownHealCut = false;
  /** lines of heals the unit pressed itself in the press's ms, before its
   * cast row */
  const selfPressedLines: number[] = [];
  const healIns = unit.healIn ?? [];
  const pressAuraRows = (unit.auraEvents ?? []).filter(
    (a) =>
      a.spellId === cast.spellId &&
      a.srcUnitId === cast.srcUnitId &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        a.logLine.event === LogEvent.SPELL_AURA_REFRESH),
  );
  for (const h of healIns) {
    const t = h.logLine.timestamp;
    // a press's first HoT tick rides its aura, which can lead the cast row
    // by the aura-before-cast lag (`AURA_BEFORE_CAST_ROW_MAX_MS`); a direct
    // heal keeps `PRESS_EFFECT_LEAD_MS` (fact2-retest idx 6: Frenzied
    // Regeneration APPLIED + first tick at .490, cast row .545 — 55 ms, the
    // line read the post-tick 42 % for a 33.7 % press)
    const periodic = h.logLine.event === LogEvent.SPELL_PERIODIC_HEAL;
    // …and so does a direct heal in the ms of the press's own aura row: the
    // activation is anchored on that row, which may lead the cast row by the
    // same lag (pipeline T552, GH #268 F2: b7f63b92 2:38.144, Survival of
    // the Fittest's APPLIED and the Exhilaration heal it carries 74 ms
    // before the cast row — read the healed 85 % for a 72 % press). Whether
    // such a heal is the press's own is still the pairing rule's below.
    const leadMs =
      periodic || pressAuraRows.some((a) => a.logLine.timestamp === t)
        ? AURA_BEFORE_CAST_ROW_MAX_MS
        : PRESS_EFFECT_LEAD_MS;
    if (t < pressMs - leadMs || t > pressMs) continue;
    // a direct heal only the aura row's lag lets in is the press's by the
    // pairing rule alone, logged before or after that row (pipeline T552
    // check, 1215 718a8c44 r1 3:43: the warrior's once-a-second Fueled by
    // Violence 383104 logged just before Avatar's APPLIED, 56 ms before the
    // cast row — a coincidence read as Avatar's heal, 46 % for 47 %)
    const auraLagOnly = !periodic && pressMs - t > PRESS_EFFECT_LEAD_MS;
    const ownEffect = isOwnEffect(h);
    // …or a direct heal its own aura's row follows in the same ms (a heal
    // the press triggers under another id: Enraged Regeneration's
    // Invigorating Fury 385174, logged in the same ms just before the
    // 184364 APPLIED — fact4 D59, bb7e1d9f 1:57 read 66 % for a 59 % press).
    // An aura row logged BEFORE the heal names it only when the log shows
    // the pairing as a rule: a self-press, and that heal of the unit's on
    // itself comes, at least twice this round, only inside the lead of one
    // of the press spell's own activations — its SUCCESS row, or its aura's
    // APPLIED / REFRESH (a proc activation logs no SUCCESS: Ascendance by
    // Deeply Rooted Elements carries Restorative Mists too, codex 20-F24-12,
    // 3435d009 r3 12.35 / 73.97) — never with a press of the heal's own
    // spell there (fact9 D18, 4e8cabf7: Survival of the Fittest's APPLIED
    // at 1:10.950 before the Exhilaration heal, REFRESH and cast at .951 —
    // read 88 % for 76 %; both presses carry the heal, no Exhilaration is
    // ever pressed). One coincidence is no evidence (a Nature's Guardian
    // proc in an Astral Shift's ms, codex 20-F24-09 #1), and a heal whose
    // own spell was pressed there is that press's, its aura copy no
    // activation of ours (an Exhilaration's Survival of the Fittest copy,
    // codex 20-F24-11 #1).
    const auraRowAfter = pressAuraRows.some(
      (a) =>
        a.logLine.timestamp === t &&
        (a.logLine.lineIndex ?? 0) > (h.logLine.lineIndex ?? 0),
    );
    // a press of the heal's own spell — under its id, or under another id
    // of the same name (Impending Victory heals as 202166 and is cast as
    // 202168: codex 85-tk-L1-T286-1d #2, 2202981c r1)
    // …read off the HEALER's own cast rows (codex 85-tk-L6-T495-1 #2:
    // ca7948a3 r6 1:06, a shaman's Healing Wave before her Riptide on an
    // ally — the ally's rows hold no Healing Wave), never the press itself
    // (#3: its own heal under an unmapped id, by name) nor a companion row
    // another press of the healer writes (#1: Evangelism's Radiance 194509,
    // `isCompanionCastRow` — its heal IS Evangelism's: 7e27f9aa r1 5:05)
    // (codex 85-tk-L6-T495-1b #1: a companion row is exempt only for the
    // press it rides on — beside another press it is a press of its own)
    const healPressMsOf = (x: (typeof healIns)[number]) => {
      const healerRows =
        x.srcUnitId === unit.id
          ? unit.spellCastEvents
          : cast.presser !== undefined && x.srcUnitId === cast.presser.id
            ? cast.presser.spellCastEvents
            : undefined;
      return (healerRows ?? [])
        .filter(
          (c) =>
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            (c.spellId === x.spellId ||
              (!!x.spellName && c.spellName === x.spellName)) &&
            !(
              !!c.spellId &&
              (isCastOrEffect(c.spellId, cast.spellId) ||
                c.spellId === cast.pressSpellId)
            ) &&
            !(
              isCompanionCastRow(c, healerRows ?? []) &&
              // a companion id may ride on several presses (T436)
              (COMPANION_CAST_ROWS.get(c.spellId ?? "") ?? []).some((p) =>
                isCastOrEffect(p, cast.spellId),
              )
            ),
        )
        .map((c) => c.logLine.timestamp);
    };
    const pressedByHealer = (x: (typeof healIns)[number]) =>
      healPressMsOf(x).some(
        (ms) => Math.abs(ms - x.logLine.timestamp) <= PRESS_EFFECT_LEAD_MS,
      );
    const healPressedThere = pressedByHealer(h);
    // …and a heal of that healer logged after one of its own pressed heals
    // in the same ms rides that press, not this one (codex 85-tk-L6-T495-1b
    // #2: a Cosmic Ripple behind the priest's own Flash Heal / Benediction —
    // 4bba0c31 r1 6:41, 966e13d9 r2 2:24, fb198a1a r2 2:24, a2541aff r1
    // 2:38 read the post-heal reading for the ally press)
    const ridesHealerPress = healIns.some(
      (x) =>
        x !== h &&
        x.srcUnitId === h.srcUnitId &&
        x.logLine.timestamp === t &&
        x.logLine.event !== LogEvent.SPELL_PERIODIC_HEAL &&
        x.logLine.lineIndex !== undefined &&
        h.logLine.lineIndex !== undefined &&
        x.logLine.lineIndex < h.logLine.lineIndex &&
        pressedByHealer(x),
    );
    const flowerWalk = cast.spellId === "22812" && h.spellId === "439902";
    // Flower Walk's subsequent ticks log as direct heals. Require the
    // observed Barkskin APPLIED → heal → SUCCESS sequence (#271 C).
    const healLine = h.logLine.lineIndex;
    const barkskinOpener =
      flowerWalk &&
      healLine !== undefined &&
      cast.srcUnitId === unit.id &&
      pressAuraRows.some(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          a.logLine.timestamp === t &&
          (a.logLine.lineIndex ?? Infinity) < healLine,
      ) &&
      (unit.spellCastEvents ?? []).some(
        (c) =>
          c.spellId === cast.spellId &&
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          c.logLine.timestamp === t &&
          (c.logLine.lineIndex ?? -Infinity) > healLine,
      );
    const pairedAsRule = () => {
      if (cast.srcUnitId !== unit.id) return false;
      const successMsOf = (spellId: string | undefined) =>
        (unit.spellCastEvents ?? [])
          .filter(
            (c) =>
              c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              c.spellId === spellId,
          )
          .map((c) => c.logLine.timestamp);
      const pressMs = [
        ...successMsOf(cast.spellId),
        ...pressAuraRows.map((a) => a.logLine.timestamp),
      ];
      const same = (unit.healIn ?? []).filter(
        (x) =>
          x.spellId === h.spellId &&
          x.srcUnitId === cast.srcUnitId &&
          x.logLine.event !== LogEvent.SPELL_PERIODIC_HEAL,
      );
      const inLead = (healMs: number, ms: number) =>
        ms >= healMs && ms - healMs <= PRESS_EFFECT_LEAD_MS;
      // …at least twice means two ACTIVATIONS of the press, not two heal
      // rows. One proc can log several heals in one ms (T286 review,
      // edbc1d19 r2 0:19: four Blood Draw heals at .254 beside one
      // Anti-Magic Shell read the shell's 28 % as 30 %), and one aura can be
      // logged again while it runs (T286 review 1b, 352b7bd2 r5: Ancient of
      // Lore's aura row at 18.354 and its re-announcement at 24.937, each
      // after a Regrowth — read 46 % for a 56 % line). A heal's activation is
      // the press's cast row it leads (a cast row and its own aura row, up
      // to `AURA_BEFORE_CAST_ROW_MAX_MS` apart, are one), else the run of
      // the press's aura its row belongs to (from its APPLIED to its
      // REMOVED).
      const successMs = successMsOf(cast.spellId);
      const runRows = (unit.auraEvents ?? [])
        .filter(
          (a) =>
            a.spellId === cast.spellId &&
            a.srcUnitId === cast.srcUnitId &&
            (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
              a.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
              a.logLine.event === LogEvent.SPELL_AURA_REMOVED),
        )
        .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
      // the presses of the aura: its own SUCCESS rows and those of a cast
      // it is the effect of (Reversion 366155 refreshing its Echo copy
      // 367364 — codex 85-tk-L1-T286-1c #1, 8c449c7d r3)
      const runCastMs = [
        ...successMs,
        ...castsOfEffectAura(cast.spellId).flatMap((id) => successMsOf(id)),
      ].sort((a, b) => a - b);
      // one press logged under two of those ids a few ms apart is one press
      // (Greater Invisibility 110960 + 110959 — 1d #4): its key is the
      // first row of a chain of rows each within
      // `AURA_BEFORE_CAST_ROW_MAX_MS` of the one before
      const pressKeyOf = (c: number): number => {
        let k = c;
        for (let i = runCastMs.indexOf(c) - 1; i >= 0; i--) {
          if (k - runCastMs[i]! > AURA_BEFORE_CAST_ROW_MAX_MS) break;
          k = runCastMs[i]!;
        }
        return k;
      };
      // the press a row is the aura's of: one logged within
      // `AURA_BEFORE_CAST_ROW_MAX_MS` of it (two real presses 1.4 s apart are
      // two — 1d #3, 85a6cad9 r4 Prayer of Mending)
      const pressBacking = (t: number): number | undefined => {
        const c = runCastMs.find(
          (x) => Math.abs(x - t) <= AURA_BEFORE_CAST_ROW_MAX_MS,
        );
        return c === undefined ? undefined : pressKeyOf(c);
      };
      // an APPLIED while the aura is up (no REMOVED since the run's last row,
      // within the aura's official duration priced at that row), or within
      // `PRESS_EFFECT_LEAD_MS` of its REMOVED, with no press of the aura next
      // to it that is not the run's own, is the game re-announcing one press
      // — the rule of `joinReappliedIntervals` (352b7bd2: Ancient of Lore
      // logs REMOVED + APPLIED 1 ms apart, again and again, through one
      // press). A REFRESH continues the run unless such a press backs it; a
      // run's first row may be a REFRESH (its APPLIED unlogged — 1c #2).
      // Every press of the aura counts, its other cast ids too (1d #1:
      // 2e512b3e r0, a later Reversion 366155 vetoed the Echo's pairing)
      const runStartOf = (ms: number): number => {
        let start: number | undefined;
        let lastAt = 0;
        let removedAt: number | undefined;
        for (const a of runRows) {
          const t = a.logLine.timestamp;
          if (t > ms) break;
          if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
            removedAt = t;
            continue;
          }
          const backing = pressBacking(t);
          const pressedAnew =
            start !== undefined &&
            backing !== undefined &&
            backing !== pressBacking(start);
          if (
            a.logLine.event === LogEvent.SPELL_AURA_REFRESH &&
            removedAt === undefined
          ) {
            if (start === undefined || pressedAnew) start = t;
            lastAt = t;
            continue;
          }
          // the expiry tested is the one of the run's last row, priced there
          // (an empowered aura's duration is read off its own cast — 1c #3)
          const d =
            start === undefined
              ? null
              : officialDurationS(cast.spellId, unit, lastAt);
          const contiguous =
            removedAt === undefined
              ? d === null || t - lastAt <= d * 1000
              : t - removedAt <= PRESS_EFFECT_LEAD_MS;
          const reannounced = start !== undefined && contiguous && !pressedAnew;
          if (!reannounced) start = t;
          lastAt = t;
          removedAt = undefined;
        }
        return start ?? ms;
      };
      const activationOf = (healMs: number): string | undefined => {
        const s = runCastMs.find((ms) => inLead(healMs, ms));
        if (s !== undefined) return `cast ${pressKeyOf(s)}`;
        const a = pressAuraRows.find((r) =>
          inLead(healMs, r.logLine.timestamp),
        );
        if (a === undefined) return undefined;
        const ms = a.logLine.timestamp;
        // a row of a running aura is that run's activation: the press row of
        // its start, if it has one
        const start = runStartOf(ms);
        const own = pressBacking(start);
        return own !== undefined ? `cast ${own}` : `run ${start}`;
      };
      // Exhilaration has independent button presses too (#271 C).
      const evidence =
        cast.spellId === "264735" && h.spellId === "109304"
          ? same.filter((x) => !pressedByHealer(x))
          : same;
      const activations = new Set(
        evidence.map((x) => activationOf(x.logLine.timestamp)),
      );
      activations.delete(undefined);
      return (
        activations.size >= 2 &&
        evidence.every(
          (x) =>
            [...pressMs, ...runCastMs].some((ms) =>
              inLead(x.logLine.timestamp, ms),
            ) && !pressedByHealer(x),
        )
      );
    };
    const triggeredByPress =
      !periodic &&
      !ownHealAtPress &&
      // a press named by its own cast, read on another unit (a team proc's
      // carrier): its heal is known by id, another heal of the presser's
      // before the aura row is no guess to make (codex 85-tk-L1-T189-1 #2)
      !(cast.pressSpellId !== undefined && cast.srcUnitId !== unit.id) &&
      h.srcUnitId === cast.srcUnitId &&
      // …and never a heal whose own spell was pressed there: that heal is
      // its own press's (pipeline T495, GH #257 class 1: 1b0cc43f r0 1:47, a
      // Healthstone pressed and healed 1 ms before Crimson Vial, its heal row
      // then the vial's aura row — read 26 % for a 44 % press)
      !healPressedThere &&
      !ridesHealerPress &&
      (flowerWalk ? barkskinOpener : (
        (auraRowAfter && !auraLagOnly) ||
        // …or the press's aura row in a later ms, up to the cast row: the
        // same pairing a millisecond apart, so it too needs the rule
        // (pipeline T286, audit-1215 03 D1: dac75479 r5 0:13, Invigorating
        // Fury at .623, the 184364 APPLIED at .624, the cast row at .625 —
        // read the healed 91 % for an 81 % press)
        (pressAuraRows.some(
          (a) => a.logLine.timestamp >= t && a.logLine.timestamp <= pressMs,
        ) &&
          pairedAsRule())));
    // …and a heal the unit pressed itself, logged in the press's ms before
    // its cast row, is the cut when the press has no heal of its own
    // (after the loop; user ruling R146, 2026-12-03): 73296efc r6
    // 0:45, Holy Ritual 34.6 %, the hunter's own Exhilaration 55.1 %, then
    // Survival of the Fittest's cast row — 35 %. A press with its own heal
    // keeps that row as the cut, whatever else healed (fact8 D14): 5490dd17
    // r6 0:43, Desperate Prayer then Healthstone in one ms — Healthstone
    // 100 %, from its own heal's row
    const selfPressedAtPress =
      !periodic &&
      t === pressMs &&
      h.srcUnitId === unit.id &&
      healPressedThere &&
      h.logLine.lineIndex !== undefined &&
      castRowLine !== undefined &&
      h.logLine.lineIndex < castRowLine;
    if (selfPressedAtPress && !(ownEffect || triggeredByPress)) {
      selfPressedLines.push(h.logLine.lineIndex!);
      continue;
    }
    if (!(ownEffect || triggeredByPress) || h.srcUnitId !== cast.srcUnitId)
      continue;
    // the press's OWN heal is a direct one; a periodic tick of an earlier
    // application of the same spell is not this press (review of F-R8,
    // 2026-10-03: a refresh 30 ms after a HoT tick read the pre-tick HP).
    // fact2 (2026-10-20): a tick that follows its own aura's fresh APPLIED
    // by the caster on the unit, inside the same lead before the cast line,
    // IS this press's first tick (Frenzied Regeneration: APPLIED and the
    // first PERIODIC_HEAL at 2:32.333, the cast row at .334 — e49b7c3b read
    // 75 % for a 60.5 % press; 0457a45e 1:21: APPLIED .804, tick .805,
    // cast .806)
    if (
      periodic &&
      !(unit.auraEvents ?? []).some(
        (a) =>
          // the heal's own aura, or the press's (a channel: Emerald
          // Communion's first tick 3 ms before its cast row — round-1
          // retest idx 41; Rewind idx 19)
          (a.spellId === h.spellId || a.spellId === cast.spellId) &&
          a.srcUnitId === cast.srcUnitId &&
          // fresh, or refreshed by this press (a second charge pressed while
          // the first is up: 7-2 1:56, REFRESH and tick at .644, cast .647
          // — ruling A51's cast-backed REFRESH)
          (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
            a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
          a.logLine.timestamp <= t &&
          a.logLine.timestamp >= pressMs - AURA_BEFORE_CAST_ROW_MAX_MS,
      )
    )
      continue;
    // only a DIRECT heal is a line to cut at: a first tick rides a same-ms
    // burst of the caster's other heals (Frenzied Regeneration behind
    // Verdancy and a Lifebloom bloom, 67 % → 91 % before the tick), so a tick
    // keeps the sample before its ms
    ownHealCut = true;
    if (t < cutMs) {
      cutMs = t;
      tickAtCut = periodic;
      cutLine = periodic ? undefined : h.logLine.lineIndex;
    } else if (t === cutMs && periodic) {
      tickAtCut = true;
      cutLine = undefined;
    } else if (t === cutMs && !tickAtCut) {
      const line = h.logLine.lineIndex;
      if (line !== undefined && (cutLine === undefined || line < cutLine))
        cutLine = line;
    }
  }
  // the press has no heal of its own: a heal the unit pressed itself in the
  // press's ms, before its cast row, is the cut (above)
  if (!ownHealCut && selfPressedLines.length > 0) {
    cutMs = pressMs;
    tickAtCut = false;
    cutLine = Math.min(...selfPressedLines);
  }
  const actions = hpReadingRows(unit);
  // user ruling 2026-10-23 (fact4 D31, 4accb068 r0 0:07.98): with no heal
  // of anyone's on the unit in the `PRESS_EFFECT_LEAD_MS` before its own
  // press, a reading in the press's ms logged BEFORE the press's cast row is
  // the HP at the press (a Shadow Word: Pain tick 94.9 %, where the last
  // earlier sample was 0.7 s old at 96 %). The cast row and what follows
  // carry the press's own cost (Dark Pact's row reads 88 % for a 100 %
  // press), so they never count; neither does a document whose samples
  // carry no line (stored before 2026-10-24).
  const pressLine = cutMs !== pressMs ? undefined : castRowLine;
  const loggedBeforePress = (a: (typeof actions)[number]) =>
    pressLine !== undefined &&
    a.logLine.lineIndex !== undefined &&
    a.logLine.lineIndex < pressLine &&
    !(unit.healIn ?? []).some(
      (h) =>
        h.logLine.timestamp >= pressMs - PRESS_EFFECT_LEAD_MS &&
        (h.logLine.timestamp < pressMs ||
          (h.logLine.timestamp === pressMs &&
            // user ruling R130 (pipeline T495, GH #258 C4): only a heal
            // logged BEFORE the cast row stands the reading down — one in
            // the press's ms after it is the press's aftermath, like the
            // cast row itself (fdae7aac r1 1:29: a Rune self-heal after a
            // Crimson Vial's cast row sent a 76 % press to 78 %, 50 ms old)
            (h.logLine.lineIndex === undefined ||
              h.logLine.lineIndex < pressLine))),
    );
  // user ruling 2026-11-01 (fact8 D14, 21caf35a r0 1:14.73): the rule above
  // stood down for ANY heal in the lead; an Embrace the Shadow proc 30 ms
  // before Desperate Prayer sent the line to the sample before the press's ms
  // (61 %), past an Unstable Affliction tick logged in it (55 %, the HP the
  // prayer's own heal starts from). The press's own heal found, its row is the
  // cut — another heal around it changes nothing, its reading is simply older.
  const loggedBeforeOwnHeal = (a: (typeof actions)[number]) =>
    cutLine !== undefined &&
    a.logLine.timestamp === cutMs &&
    a.logLine.lineIndex !== undefined &&
    a.logLine.lineIndex < cutLine;
  // last index with timestamp < cutMs, or at it and logged before the press
  let lo = 0;
  let hi = actions.length - 1;
  let k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (actions[mid]!.logLine.timestamp <= cutMs) {
      k = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const pctOf = (a: (typeof actions)[number]) =>
    Math.min(
      100,
      Math.max(
        0,
        Math.round((a.advancedActorCurrentHp / hpReadingMaxHp(unit, a)) * 100),
      ),
    );
  let read: number | null = null;
  for (let j = k; j >= 0; j--) {
    const a = actions[j]!;
    if (
      a.logLine.timestamp >= cutMs &&
      !loggedBeforePress(a) &&
      !loggedBeforeOwnHeal(a)
    )
      continue;
    // freshness is measured from the press, not from the heal cut: a cut
    // must not let a sample older than the radius stand for the press
    if (pressMs - a.logLine.timestamp > HP_SAMPLE_RADIUS_MS) return null;
    if (a.advancedActorId !== unit.id || !(a.advancedActorMaxHp > 0)) continue;
    read = pctOf(a);
    break;
  }
  if (read === null) return null;
  // user ruling R217 (2026-12-09, pipeline T617, GH #225 E18; 1f7baf49 r0
  // 1:11.586): a heal of ANOTHER unit's in the lead stood the press's-ms
  // reading down too — an Ancestor's Healing Surge 49 ms before an Obsidian
  // Scales onto a shaman sent the line to the surge's 62 %, past the Garrote
  // tick logged in the press's ms before the cast row (58 %). The HP at a
  // press leans to the lower value: where the press has no heal of its own
  // as the cut and the presser healed the unit nowhere in the lead before
  // the cast row, the unit's last reading of the press's ms logged before
  // the cast row counts when it is LOWER than the reading above. Never when
  // it is higher — it may hold a heal of that ms (06865b18 r0 2:50.167: the
  // target's own Crimson Vial tick, 28 % over a 24 % press). 605 | 1215:
  // 270 | 299 readings had such a reading at another value.
  if (
    castRowLine !== undefined &&
    cutMs === pressMs &&
    cutLine === undefined &&
    !ownHealCut &&
    !healIns.some(
      (h) =>
        h.srcUnitId === cast.srcUnitId &&
        h.logLine.timestamp >= pressMs - PRESS_EFFECT_LEAD_MS &&
        (h.logLine.timestamp < pressMs ||
          (h.logLine.timestamp === pressMs &&
            (h.logLine.lineIndex === undefined ||
              h.logLine.lineIndex < castRowLine))),
    )
  ) {
    // The rows are sorted by timestamp only, so the last one before the cast
    // row is picked by its line, not by its place among the ms's rows.
    let last: (typeof actions)[number] | undefined;
    for (let j = k; j >= 0; j--) {
      const a = actions[j]!;
      if (a.logLine.timestamp < pressMs) break;
      if (
        a.logLine.lineIndex === undefined ||
        a.logLine.lineIndex >= castRowLine ||
        a.advancedActorId !== unit.id ||
        !(a.advancedActorMaxHp > 0)
      )
        continue;
      if (!last || a.logLine.lineIndex > last.logLine.lineIndex!) last = a;
    }
    if (last) read = Math.min(read, pctOf(last));
  }
  return read;
}

/**
 * The `[STATE]` tick's HP predicate — **the** single sampler for "what HP does
 * the prompt show for this unit at this rendered second" (CLAUDE.md
 * Shared-Predicate Rule).
 *
 * Two consumers, one predicate:
 *  - `context/matchTimeline.ts`'s `[STATE]` loop prints this integer next to
 *    `fmtTime(s)`;
 *  - `analysis/crisisDecisionPoints.ts` re-anchors every crisis crossing onto
 *    the same grid through it, so a `cd-hoarded` / `crisis-no-response` fact
 *    rendered at a displayed second is by construction the number the
 *    same-second `[STATE]` line prints.
 *
 * The clamp is not cosmetic: `getUnitHpAtTimestamp` can exceed 100 (absorb
 * shields / max-HP changes mid-sample) and `[STATE]` renders the clamped
 * value, so anything comparing against the rendered text must clamp too.
 *
 * Measured cost of the two sides sampling separately (2026-08-30, 309-prompt
 * A/B corpus): cd-hoarded 155/167 covered menu lines contradicted their own
 * `[STATE]` tick, crisis-no-response 7/8. The eval gate
 * `checkCrisisHpStateConsistency` (promptQualityCheck.ts) re-parses the
 * rendered text and fails on any residual disagreement.
 *
 * @param tMs must already be on the render grid (`matchStartMs + s * 1000`).
 */
export function gridHpPct(unit: ICombatUnit, tMs: number): number | null {
  return gridHpSample(unit, tMs)?.pct ?? null;
}

/** `gridHpPct` with the timestamp of the advanced action it read — the same
 * pick, the same clamp. */
export function gridHpSample(
  unit: ICombatUnit,
  tMs: number,
): { pct: number; sampleMs: number; raw: number } | null {
  const s = unitHpSampleAt(unit, tMs, HP_SAMPLE_RADIUS_MS);
  return s === null
    ? null
    : // both bounds: a row can log a negative current HP (codex
      // 85-tk-L3-T486-1 #2; `getHpPercentAtTime` has always floored at 0)
      { pct: Math.max(0, Math.min(s.pct, 100)), sampleMs: s.sampleMs, raw: s.raw };
}

/**
 * The lowest `[STATE]`-grid reading of a unit inside a rendered window —
 * `gridHpPct` at every whole second of `[fromSec, toSec]`, stopping at the
 * unit's death (a `[STATE]` tick prints `unit:dead` from that second on, so
 * there is no number there to be lower than).
 *
 * Why this exists (2026-09-15 Opus baseline, 73/309 prompts): a `[DMG SPIKE]`
 * line summarised the window by its two endpoints only — `81% -> 87% HP —
 * healed through` while the same unit's own `[STATE]` tick three lines down
 * read 37%. The endpoints and the trough must come from the same sampler,
 * otherwise the line and the tick it sits next to contradict each other.
 *
 * Since FT-T03 (user ruling 2026-10-10, D7) this is no longer the number a
 * line PRINTS as a low — that is `hpTroughInWindow`, the true minimum, which
 * starts from this one (so it is never above a tick). This grid minimum
 * stays the reading every DECISION asks: whether a kick's side has a unit at
 * the crisis line, whether a teammate "dropped" for death-setup's
 * healer-locked — so the ruling moves printed numbers and no candidate.
 */
export function gridHpMinInWindow(
  unit: ICombatUnit,
  matchStartMs: number,
  fromSec: number,
  toSec: number,
  /** Rendered seconds to leave out of the minimum (kick pressure: a unit
   * inside an immunity is not "low" for those ticks). The grid and the
   * sampler are unchanged — the same ticks, fewer of them. */
  skipSec?: (sec: number) => boolean,
): { pct: number; atSec: number } | null {
  let best: { pct: number; atSec: number } | null = null;
  for (let s = fromSec; s <= toSec; s++) {
    if (isDeadAtRenderSecond(unit, matchStartMs, s)) break;
    if (skipSec?.(s)) continue;
    const pct = gridHpPct(unit, matchStartMs + s * 1000);
    if (pct === null) continue;
    if (best === null || pct < best.pct) best = { pct, atSec: s };
  }
  return best;
}

/**
 * The span that keeps a displayed-seconds trough (`[DMG SPIKE]`, burst-ledger
 * `low`) inside its round: `undefined` — read the seconds as before — unless
 * the round ends (`roundEndMs`: a Solo Shuffle round at its first death)
 * inside the window's last displayed second, and then the samples up to that
 * instant only, the window's ticks read as before (fact10 D30, 6a545d58:
 * `Burst #4 — 3:08–3:15 … low 40% at 3:15` read the hits after the 3:15
 * round-ending death; the low inside the round was the 67 % its tick shows).
 */
export function roundClippedTroughSpan(
  matchStartMs: number,
  fromSec: number,
  toSec: number,
  roundEndAtMs: number | undefined,
): { fromMs: number; toMs: number; ticksRegardless: true } | undefined {
  if (roundEndAtMs === undefined) return undefined;
  if (roundEndAtMs >= matchStartMs + (toSec + 1) * 1000) return undefined;
  return {
    fromMs: matchStartMs + fromSec * 1000,
    toMs: roundEndAtMs,
    ticksRegardless: true,
  };
}

/**
 * The rendered seconds a trough skips because they begin after the round's
 * end (`roundEndMs`): a window the page prints past a Solo Shuffle round's
 * ending death reads, with `ticksRegardless`, those seconds' grid ticks —
 * samples of the hits after the death, which no `[STATE]` tick prints
 * (fact10 D30 follow-up, GH #191: cover set 31-3 `bottomed at 32% at 0:52`,
 * the round over at 0:51.637 and its lowest reading 36 %). Undefined when
 * there is no round's end to read. The `skipSec` of `hpTroughInWindow`.
 */
export function secondsPastRoundEnd(
  matchStartMs: number,
  roundEndAtMs: number | undefined,
): ((sec: number) => boolean) | undefined {
  if (roundEndAtMs === undefined) return undefined;
  return (sec) => matchStartMs + sec * 1000 > roundEndAtMs;
}

/**
 * A TROUGH — the true minimum of a unit's HP inside a rendered window: every
 * advanced-log sample of the window's displayed seconds
 * `[fromSec.000, (toSec + 1).000)`, not only the whole-second ticks.
 *
 * User ruling 2026-10-10 (FT-T03, decision D7 — a PARTIAL re-opening of the
 * grid ruling): "the 'trough' numbers may leave the whole-second grid and
 * read the true minimum inside their window; the [STATE] point readings, the
 * crisis crossing instants and cd-hoarded's `crisisHpPct` do NOT move". A
 * trough is a number that claims "the lowest HP inside a window"; it was
 * `gridHpMinInWindow`, which can only see the eleven instants a 10 s window
 * has on the grid (141470d0: `low 33% @4:15` over a reading of 6 % 0.4 s
 * later, and 48 % on the next tick — on the 605-file capture 815 of 6,845
 * printed `[DMG SPIKE]` lows sat 10+ points above the window's true
 * minimum, and 2,561 lines without one hid such a dip).
 *
 * The sample-validity rules are the grid sampler's own, not new ones
 * (`unitHpSampleAt` / `binarySearchClosest`):
 *  - every line of the unit's own reading counts, intermediate lines of one
 *    timestamp included (user ruling 2026-10-16, F15 R1 — the point
 *    readings keep GH #100's "last line of the instant"); a line with no max
 *    HP gives no reading;
 *  - rounded to a whole percent, clamped at 100 (`gridHpSample`);
 *  - the unit's death second contributes its live samples up to the death
 *    (user ruling 2026-10-20) but not its tick (`isDeadAtRenderSecond` — the
 *    `[STATE]` tick prints `dead` there); nothing after it is read; a 0-HP
 *    sample is no live reading. `skipSec` leaves out the samples of a
 *    rendered second exactly as it leaves out that second's tick.
 *
 * The window's own `[STATE]` ticks are part of the minimum
 * (`gridHpMinInWindow`): a tick can read a sample up to `HP_SAMPLE_RADIUS_MS`
 * outside the window, and the page prints that number under a second of the
 * window. So a trough is never above a `[STATE]` tick of its unit inside its
 * window, nor above the window's endpoint readings — the invariant the gates
 * verify on the rendered text (`isTickBelowTrough`), in place of the old
 * "the low equals the tick of its second".
 *
 * `atSec` is the second to print: the render second (`fmtTime`'s floor) of
 * the instant the minimum occurred, or the tick's own second when a tick is
 * the minimum. Equal values resolve to the earliest second. `atMs` is the
 * timestamp of the sample that was read.
 *
 * `span` — for a window that is an EVENT's own span (a lockout, a CC, a
 * burst window) rather than a pair of displayed seconds: the samples read
 * are the ones from `fromMs` to `toMs`, so a dip in the fraction of a second
 * before a kick landed is not reported as having happened inside its
 * lockout. `[fromSec, toSec]` then says only which TICKS belong to the
 * window, and a tick counts only when the sample it read lies inside the
 * span (user ruling 2026-10-17 — before it the ticks were read regardless,
 * and the span's first tick could report a reading from before the event). Pass the seconds the page PRINTS for the event — the first tick is the
 * tick of the second the span opens in (kick-eaten: `floor` of the lockout's
 * start; STAYED IN: the line's `fmtTime(from)`), never the first whole second
 * inside it: until 2026-10-11 STAYED IN passed `ceil(from)`, and the
 * `[STATE]` tick of the second its line begins on could sit below the
 * "(min over window)" printed for it. A span that does open before `fromSec`
 * still has the samples from its own start read.
 *
 * NOT for a point reading and NOT for a decision: what a unit's HP was at a
 * second is `gridHpPct`, and every "did it cross / does this candidate
 * exist" question keeps asking the grid (`gridHpMinInWindow`), so no
 * candidate appears or disappears with this function.
 */
export function hpTroughInWindow(
  unit: ICombatUnit,
  matchStartMs: number,
  fromSec: number,
  toSec: number,
  skipSec?: (sec: number) => boolean,
  span?: {
    fromMs: number;
    toMs: number;
    /** read the window's ticks whatever instant they sampled (the rule
     * before 2026-10-17) — STAYED IN, whose line pairs its minimum with the
     * start second's tick (`checkStayedInHpConsistency`, 2026-10-11); see
     * predicate-index "Not yet unified" */
    ticksRegardless?: true;
    /** the span opens at a ROW of `fromMs` (a press's cast row): of that
     * millisecond only the readings logged after this line count */
    afterLine?: number;
    /** the span closes at a ROW of `toMs`: of that millisecond only the
     * readings logged before this line count. With either bound a tick
     * that sampled the bounded millisecond is left to the rows (advice
     * repair 01b, codex round 1 #1: a 2 % reading logged before the cast
     * row of its millisecond was printed as the low after the press). */
    beforeLine?: number;
  },
): { pct: number; atSec: number; atMs: number } | null {
  let best: { pct: number; atSec: number; atMs: number } | null = null;
  const actions = hpReadingRows(unit);
  const staleMax = (a: (typeof actions)[number]) => hpReadingMaxHp(unit, a);
  /** the unrounded reading of a row: two readings that print the same whole
   * percent are told apart by it (fact11 D13, 16bc5861 5:12–5:34: 70.30 % at
   * 5:25 and the true low 69.64 % at 5:28.6 both print 70 — the earlier
   * second won the tie and the line said `low 70% at 5:25`) */
  const rawOf = (a: (typeof actions)[number]) =>
    a.advancedActorCurrentHp / staleMax(a);
  // the seed's own reading is the row its tick read (`gridHpSample().raw`):
  // the first row of a later millisecond for a tick on the after-fallback,
  // not that millisecond's last (T439, codex 85-tk-L3-T439-1 #3: 718f9d48
  // r0, two rows at 2:31.940 reading 70.19 % and 69.59 % — the 2:30 tick
  // read the first, was given the second's value, and the true low at
  // 2:31 tied with it and lost the second)
  let bestRaw = -Infinity;
  if (span && !span.ticksRegardless) {
    // An event's own span reads only what happened inside it (user ruling
    // 2026-10-17, F15: 「只读事件开始之后」): a tick whose sample was taken
    // before the event began — or after it ended — is not a reading of the
    // span (62fdbf2e: the 1:51.000 tick read 1:51.339, the kick landed
    // 1:51.857; `theirLowPct=37` over an in-lockout low of 43 %).
    for (let s = fromSec; s <= toSec; s++) {
      if (isDeadAtRenderSecond(unit, matchStartMs, s)) break;
      if (skipSec?.(s)) continue;
      const smp = gridHpSample(unit, matchStartMs + s * 1000);
      if (smp === null) continue;
      if (smp.sampleMs < span.fromMs || smp.sampleMs > span.toMs) continue;
      if (
        (span.afterLine !== undefined && smp.sampleMs === span.fromMs) ||
        (span.beforeLine !== undefined && smp.sampleMs === span.toMs)
      )
        continue;
      if (best === null || smp.pct < best.pct) {
        best = { pct: smp.pct, atSec: s, atMs: smp.sampleMs };
        bestRaw = smp.raw;
      }
    }
  } else {
    const grid = gridHpMinInWindow(unit, matchStartMs, fromSec, toSec, skipSec);
    if (grid !== null) {
      const tickMs = matchStartMs + grid.atSec * 1000;
      const seed = gridHpSample(unit, tickMs);
      best = { ...grid, atMs: seed?.sampleMs ?? tickMs };
      bestRaw = seed?.raw ?? -Infinity;
    }
  }

  // where the samples start: the span's own start, else the first second
  const fromMs = span?.fromMs ?? matchStartMs + fromSec * 1000;
  const scanFromSec = Math.min(
    fromSec,
    toRenderSecond((fromMs - matchStartMs) / 1000),
  );
  // the last second the unit is alive at, on the tick's own predicate
  let lastSec = scanFromSec - 1;
  for (let s = scanFromSec; s <= toSec; s++) {
    if (isDeadAtRenderSecond(unit, matchStartMs, s)) break;
    lastSec = s;
  }
  // User ruling 2026-10-20 (fact2 R1, D7 read to the end): a window that
  // reaches the unit's death second reads that second's LIVE samples up to
  // the death — the unit was in them (e49b7c3b: 3.3 % at 3:30.570, dead at
  // 3:30.827; the line said `16% at 3:29`). Its tick still prints `dead`;
  // the gates accept a trough stamped at the death second.
  const deathMs = lastSec + 1 <= toSec ? lastDeathMs(unit) : undefined;
  // up to the death INCLUSIVE: a live row logged in the death's own
  // millisecond is a state the unit was in (codex 20-F16-07 #1; the 0-HP
  // killing-blow row is skipped below either way)
  const toDeath =
    deathMs !== undefined &&
    toRenderSecond((deathMs - matchStartMs) / 1000) === lastSec + 1;
  const endMs = toDeath ? deathMs + 1 : matchStartMs + (lastSec + 1) * 1000; // exclusive
  const spanToMs = span?.toMs ?? Infinity; // inclusive
  // first index at or after `fromMs`
  let lo = 0;
  let hi = actions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (actions[mid]!.logLine.timestamp < fromMs) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < actions.length; i++) {
    const a = actions[i]!;
    const ts = a.logLine.timestamp;
    if (ts >= endMs || ts > spanToMs) break;
    if (
      span?.afterLine !== undefined &&
      ts === span.fromMs &&
      !((a.logLine.lineIndex ?? -Infinity) > span.afterLine)
    )
      continue;
    if (
      span?.beforeLine !== undefined &&
      ts === span.toMs &&
      !((a.logLine.lineIndex ?? Infinity) < span.beforeLine)
    )
      continue;
    // Every line of an instant counts, not only its last (user ruling
    // 2026-10-16, F15 R1): a hit and the heal it provoked share one ms, and
    // the HP between them is a state the unit was in (332b9b2f: 36.8 % under
    // a printed 43 %). The last-line rule stays the POINT reading's
    // (`unitHpSampleAt`, GH #100 / 2026-09-23).
    if (a.advancedActorId !== unit.id || a.advancedActorMaxHp <= 0) continue;
    // the killing blow's own row reads 0: not a live reading
    if (a.advancedActorCurrentHp <= 0) continue;
    const sec = toRenderSecond((ts - matchStartMs) / 1000);
    if (skipSec?.(sec)) continue;
    // a row over two scales reads its new max (fact7 D60, fact10 D18)
    const raw = rawOf(a);
    const pct = Math.min(Math.round(raw * 100), 100);
    if (
      best === null ||
      pct < best.pct ||
      (pct === best.pct &&
        (raw < bestRaw || (raw === bestRaw && sec < best.atSec)))
    ) {
      best = { pct, atSec: sec, atMs: ts };
      bestRaw = raw;
    }
  }
  return best;
}

/**
 * `hpTroughInWindow` over one EVENT's own span, given in fractional match
 * seconds: the ticks of the seconds the page prints for it (`floor` of both
 * ends) and the samples from its first ms to its last (whole ms). The one
 * reading of "the lowest HP inside this CC / lock" — the `[CONSEQ]` low
 * (`observedConsequences.ts`) and missed-sync-window's `enemyMinHpPct`
 * (work order 2026-10-14b fix 1: the field read whole-second ticks only,
 * 0068182d 80 % beside its own lock's `[CONSEQ]` low 72 %; 8 of 16 msw rows
 * of the 60 disagreed).
 */
export function hpTroughInEventSpan(
  unit: ICombatUnit,
  matchStartMs: number,
  fromS: number,
  toS: number,
): { pct: number; atSec: number; atMs: number } | null {
  return hpTroughInWindow(
    unit,
    matchStartMs,
    Math.floor(fromS),
    Math.floor(toS),
    undefined,
    {
      fromMs: matchStartMs + Math.round(fromS * 1000),
      toMs: matchStartMs + Math.round(toS * 1000),
    },
  );
}

/** `hpTroughInEventSpan`'s lowest over several units, naming whose it was
 *  (the first unit, in the given order, to reach it). */
export function lowestHpTroughInEventSpan(
  units: readonly ICombatUnit[],
  matchStartMs: number,
  fromS: number,
  toS: number,
): { pct: number; atSec: number; unitName: string } | null {
  let best: { pct: number; atSec: number; unitName: string } | null = null;
  for (const u of units) {
    const t = hpTroughInEventSpan(u, matchStartMs, fromS, toS);
    if (t && (best === null || t.pct < best.pct))
      best = { pct: t.pct, atSec: t.atSec, unitName: u.name };
  }
  return best;
}

/**
 * The first HP the log shows for `unit` inside an event's own span, on
 * `gridHpPct`'s scale (whole percent, clamped to 100). For the unit with no
 * reading near the event's instant: `unitHpSampleAt`'s "the first one after it
 * stands", bounded by the span instead of the radius (fact7 D20, d2e6e70b
 * 0:16: a hunter unread from 0:04 to 0:20, 100 % → 90 % inside a 6 s Freezing
 * Trap, no [CONSEQ] line).
 */
export function firstHpReadingInSpanPct(
  unit: ICombatUnit,
  fromMs: number,
  toMs: number,
): number | null {
  for (const a of hpReadingRows(unit)) {
    const ts = a.logLine.timestamp;
    if (ts < fromMs) continue;
    if (ts > toMs) break;
    if (a.advancedActorId !== unit.id || !(a.advancedActorMaxHp > 0)) continue;
    if (a.advancedActorCurrentHp <= 0) continue;
    return Math.min(
      100,
      Math.round((a.advancedActorCurrentHp / hpReadingMaxHp(unit, a)) * 100),
    );
  }
  return null;
}

/**
 * The one thing rendered text can certify about a trough (FT-T03, ruling D7):
 * no `[STATE]` tick of that unit inside the trough's window — the endpoint
 * readings included — reads BELOW it. `hpTroughInWindow` guarantees it by
 * construction (the window's ticks are part of its minimum); every gate that
 * re-parses a trough (`checkHealedThroughConsistency`,
 * `checkBurstTargetHpConsistency`, `checkConseqHpStateConsistency`,
 * `checkBurstAnsweredBottomConsistency`, the trough facts of
 * `checkCrisisHpStateConsistency`) asks this instead of "the tick equals the
 * low". A tick ABOVE the trough is the normal case now: the tick is the
 * reading at the start of its second, the trough the lowest sample inside it.
 */
export function isTickBelowTrough(tickPct: number, troughPct: number): boolean {
  return tickPct < troughPct;
}

/** A trough is worth printing from this many points under BOTH endpoints. */
export const HP_TROUGH_MIN_DROP_PTS = 10;

/**
 * Whether a rendered window whose endpoints read `hpFrom% → hpTo%` hid a
 * trough at `minPct` worth printing: the grid low sits at least
 * `HP_TROUGH_MIN_DROP_PTS` points under BOTH endpoints (a window that starts
 * or ends at — or within a few points of — its own minimum has nothing
 * hidden).
 *
 * User ruling 2026-09-30 (triage A′14, hp-state F-N5 + sync-burst F-L5b):
 * this replaces the 2026-09-15 crisis-line rule (`low ≤ 40 %` and below both
 * endpoints), under which 19 of the 32 "healed through" `[DMG SPIKE]` lines
 * of the 60 triage rounds hid a dip of 10 points or more (0777a8e0: 82% →
 * 82% over a 43 % low) and a 1-point dip under a falling window printed
 * (85% → 2%, low 1%). 10 is the user's number; it equals
 * `CONSEQ_DROP_MIN_PCT` but is a different fact and is not aliased.
 *
 * One predicate, three consumers (CLAUDE.md Shared-Predicate Rule): the
 * `[DMG SPIKE]` renderer decides `, low N% @m:ss` vs `— healed through`
 * with it, the burst ledger's `Target:` line decides `(low N% at m:ss)` with
 * it, and the eval gates `checkHealedThroughConsistency` /
 * `checkBurstTargetHpConsistency` ask the same question of every rendered
 * `[STATE]` tick inside the window.
 */
export function isHpTroughWorthPrinting(
  hpFrom: number,
  hpTo: number,
  minPct: number,
): boolean {
  return Math.min(hpFrom, hpTo) - minPct >= HP_TROUGH_MIN_DROP_PTS;
}

/**
 * Whether a `[DMG SPIKE]` line whose endpoints read `hpFrom% -> hpTo% HP`
 * carries the outcome word `— healed through`: the unit ended the window at
 * equal-or-higher HP, no trough was printed, and it ended it ALIVE.
 *
 * The last clause is T12 ① c (user ruling 2026-10-10): a bucket closes at its
 * victim's death and its end reads 0 there (`isDeadAtRenderSecond`, the
 * `[STATE]` tick's `dead`). A bucket that opens in the death second reads
 * `0% -> 0% HP`, a non-negative delta — and a death is not "healed through".
 *
 * One predicate, two consumers (CLAUDE.md Shared-Predicate Rule): the
 * renderer (`emitDmgSpikeEntries`) and the eval gate
 * `checkHealedThroughConsistency`, which re-asks it of the printed pair.
 */
export function isSpikeHealedThrough(
  hpFrom: number,
  hpTo: number,
  troughPrinted: boolean,
): boolean {
  return hpTo > 0 && hpTo - hpFrom >= 0 && !troughPrinted;
}

/**
 * The `[STATE]` tick's death predicate — the companion to `gridHpPct`, and
 * the second half of "what does the prompt show for this unit at this
 * rendered second". `[STATE]` prints `unit:dead` (never a number) from the
 * rendered second `Math.floor(deathSeconds)` onward, so a claim citing a
 * numeric HP at such a second contradicts the timeline just as loudly as a
 * wrong number does.
 *
 * Measured 2026-08-30: after the crisis crossings were re-anchored onto the
 * render grid, 6 of the 158 covered `cd-hoarded` menu lines still disagreed
 * with their `[STATE]` tick — every one of them "fact 18% vs [STATE] dead",
 * because `gridHpPct` happily returns the last pre-death sample within
 * `HP_SAMPLE_RADIUS_MS` of a second the unit did not live to see.
 *
 * Multiple `deathRecords` resolve to the LAST one, matching
 * matchTimeline.ts's per-name map (built from ascending-sorted deaths, so the
 * last write wins).
 */
/** The unit's last death record (the one `isDeadAtRenderSecond` reads),
 * undefined when it did not die. */
function lastDeathMs(unit: ICombatUnit): number | undefined {
  const records = unit.deathRecords ?? [];
  if (records.length === 0) return undefined;
  let lastMs = -Infinity;
  for (const d of records) lastMs = Math.max(lastMs, d.timestamp);
  return lastMs;
}

export function isDeadAtRenderSecond(
  unit: ICombatUnit,
  matchStartMs: number,
  renderSecond: number,
): boolean {
  const records = unit.deathRecords ?? [];
  if (records.length === 0) return false;
  let lastMs = -Infinity;
  for (const d of records) lastMs = Math.max(lastMs, d.timestamp);
  return renderSecond >= Math.floor((lastMs - matchStartMs) / 1000);
}

/**
 * The number a rendered window's ENDPOINT prints for a unit at a rendered
 * second — that second's `[STATE]` tick, as a number: `gridHpPct` (the tick's
 * sampler, clamped at 100), and 0 from the unit's death second on, where the
 * tick prints `dead` (`isDeadAtRenderSecond`). Null when the tick has no
 * reading — a second it prints `ghost` included (`isGhostAtRenderSecondOf`).
 *
 * ONE reading for both ends of the two lines that print a window's `A% → B%`:
 * the burst ledger's `Target:` line (`analyzeBurstLedger`) and `[DMG SPIKE]`
 * (`emitDmgSpikeEntries`). Until 2026-10-11 the spike line asked the death of
 * its END only and read both ends with the bare sampler, so a bucket that
 * opened in its victim's death second printed the last pre-death sample as
 * its start (`60% -> 0% HP, -60%/s`) beside a `[STATE]` tick reading `dead`,
 * and an endpoint could print above 100 %.
 *
 * An endpoint, not a minimum: a window's low is `hpTroughInWindow`, which
 * reads nothing from the death second on.
 */
export function gridEndpointHpPct(
  unit: ICombatUnit,
  matchStartMs: number,
  renderSecond: number,
): number | null {
  // a second the tick prints `ghost` has no reading: Spirit of Redemption's
  // HP fields keep the last value (T07, fact12 C14). Checked before the
  // death, the `[STATE]` tick's own precedence (`state.ts` `statusOf`): the
  // form's last second is also the death's (codex B9 #1)
  if (isGhostAtRenderSecondOf(unit, matchStartMs, renderSecond)) return null;
  if (isDeadAtRenderSecond(unit, matchStartMs, renderSecond)) return 0;
  return gridHpPct(unit, matchStartMs + renderSecond * 1000);
}

/**
 * The trough of a `[DMG SPIKE]` / burst ledger window: `hpTroughInWindow`
 * over its displayed seconds, round-clipped (`roundClippedTroughSpan`), with
 * the seconds the `[STATE]` tick reads `ghost` skipped — the form has no HP
 * reading, as no low is read on a `dead` second (codex 85-tk-B-T07-2: SoR
 * 12.2–18.4 s inside a 10–20 s window printed `low 20% @0:14` beside a ghost
 * tick). The worth-printing test stays the caller's.
 */
export function windowTroughOffGhost(
  unit: ICombatUnit,
  matchStartMs: number,
  fromSec: number,
  toSec: number,
  roundEndAtMs: number | undefined,
): { pct: number; atSec: number; atMs: number } | null {
  return hpTroughInWindow(
    unit,
    matchStartMs,
    fromSec,
    toSec,
    (sec) => isGhostAtRenderSecondOf(unit, matchStartMs, sec),
    roundClippedTroughSpan(matchStartMs, fromSec, toSec, roundEndAtMs),
  );
}

/**
 * The trough a window ending on a Spirit of Redemption second keeps (codex
 * B9 #2): its last endpoint is withheld (`gridEndpointHpPct` null — the form
 * has no reading), not the low before it. The form follows a lethal drop, so
 * the drop is the line's point: 80 % at 0:10, 6 % at 0:15.4, 57 % by 0:17,
 * the form from 0:18.7 prints `80% -> ghost, low 6% @0:15`. The low is
 * `windowTroughOffGhost`, worth printing against the live start alone
 * (`isHpTroughWorthPrinting` with both ends = `hpFrom`). Read by
 * `[DMG SPIKE]`, the burst ledger's `Target:` line and scan5 `fact12d`
 * (`ghostEndTroughDropped`).
 */
export function ghostEndTroughInWindow(
  unit: ICombatUnit,
  matchStartMs: number,
  fromSec: number,
  toSec: number,
  roundEndAtMs: number | undefined,
  hpFrom: number,
): { pct: number; atSec: number } | null {
  const low = windowTroughOffGhost(
    unit,
    matchStartMs,
    fromSec,
    toSec,
    roundEndAtMs,
  );
  return low !== null && isHpTroughWorthPrinting(hpFrom, hpFrom, low.pct)
    ? { pct: low.pct, atSec: low.atSec }
    : null;
}

/** Whether a window's HP pair is `A% -> ghost`: a live start and a last
 * second the `[STATE]` tick reads `ghost` (codex B9 #2). */
export function isGhostEndWindow(
  unit: ICombatUnit,
  matchStartMs: number,
  fromSec: number,
  toSec: number,
): boolean {
  return (
    !isGhostAtRenderSecondOf(unit, matchStartMs, fromSec) &&
    !isDeadAtRenderSecond(unit, matchStartMs, fromSec) &&
    gridEndpointHpPct(unit, matchStartMs, fromSec) !== null &&
    isGhostAtRenderSecondOf(unit, matchStartMs, toSec)
  );
}

/**
 * The share of `rows` that was overheal, whole percent. A heal on a pet is
 * left out of both sides: its `effectiveAmount` is zeroed and its `amount`
 * kept (`petDest`), so counted it reads as all overheal (fact7 D9: `Overheal:
 * 66%` over a window the log gives 43 %, with 954k of pet healing in it).
 */
export function overhealPct(
  rows: Iterable<
    Pick<
      ICombatUnit["healOut"][number],
      "amount" | "effectiveAmount" | "petDest"
    >
  >,
): number {
  let totalAmount = 0;
  let totalEffective = 0;
  for (const h of rows) {
    if (h.petDest) continue;
    totalAmount += h.amount;
    totalEffective += h.effectiveAmount;
  }
  return totalAmount > 0
    ? Math.round(((totalAmount - totalEffective) / totalAmount) * 100)
    : 0;
}

/**
 * Computes overall healing metrics (HPS and Overheal %) for a unit across a given duration.
 */
export function computeOverallHealingMetrics(
  unit: ICombatUnit,
  matchStartMs: number,
  matchEndMs: number,
): { hps: number; overhealPct: number } {
  const durationSeconds = (matchEndMs - matchStartMs) / 1000;
  if (durationSeconds <= 0) return { hps: 0, overhealPct: 0 };

  const rows = unit.healOut.filter(
    (h) =>
      h.logLine.timestamp >= matchStartMs && h.logLine.timestamp <= matchEndMs,
  );
  const totalEffective = rows.reduce((n, h) => n + h.effectiveAmount, 0);
  return {
    hps: totalEffective / durationSeconds,
    overhealPct: overhealPct(rows),
  };
}

export interface IAvailableWindow {
  fromSeconds: number;
  toSeconds: number;
  durationSeconds: number;
}

export interface IMajorCooldownInfo {
  spellId: string;
  /** The English name of the holder's own button: the listed spell's, or —
   * with `kitSpellId` — the spell a talent turned it into (T61). */
  spellName: string;
  /** T61: the pressable spell a talent of the holder's replaced this row's
   * button with (`kitSpellIdOf`: Ice Cold 414658 on the Ice Block row). The
   * row's id, cooldown and presses stay the replaced button's; its name,
   * length and mitigation row are this spell's. Absent when not replaced. */
  kitSpellId?: string;
  /** With `kitSpellId`: the replaced button's own English name (Ice Block)
   * — the key of anything keyed by the listed spell's name
   * (`listedSpellNameOf`: the shipped CD reference table). */
  listedSpellName?: string;
  tag: string;
  cooldownSeconds: number;
  /** Set when `cooldownSeconds` is priced with the unit's rating haste
   * (pipeline T369, `unitCooldownOf`): the talent-resolved cooldown before
   * it — the spell's stated cooldown, which the printed spec figures (the
   * kit's `[Ns]`, a press's `Ns cd`) keep while the return arithmetic reads
   * the hasted one. */
  unhastedCooldownSeconds?: number;
  /** Pipeline T492: an entry built for a control press on no roster (a
   * racial — `offKitControlCooldowns`), read by the cast line emitters
   * alone. Its line requests no [RES] snapshot: the `[PRESS]` line it
   * replaces requested none, and a new one moves other rows' snapshots. */
  offRosterControl?: true;
  /** Observed maximum charge count. >1 when casts occur faster than a single charge allows (e.g. double Pain Suppression via PvP talent). */
  maxChargesDetected: number;
  /** Talent-resolved charge cap (official `charges` + `applyCdTalentModifiers`).
   * Read by `cdAvailableAt` (GH #22): >1 routes availability through the
   * sequential-recharge simulation `chargesAvailableAt`. Optional for
   * back-compat with hand-built fixtures; absent means 1. */
  charges?: number;
  casts: ICooldownCast[];
  /** Presses of OTHER spells from the same DB2 charge pool
   *  (`spendsSharedChargeOf`) — they spend this spell's charge but are not its
   *  casts. Availability reads `lockCastsOf` (casts ∪ sharedCasts). */
  sharedCasts?: ICooldownCast[];
  /** Periods when the CD was available but the player did not use it */
  availableWindows: IAvailableWindow[];
  /** `availableWindows` before the `GRACE_SECONDS` trim: every stretch the
   * cooldown was ready, however short. A reader asking "was it ready at this
   * instant / did it come back inside this span" reads these (fact7 D2,
   * 96fb4d42 1:54: Anti-Magic Shell back 0.8 s before its press, under STAYED
   * IN's `no defensive CD available`); the trim serves "sat ready for a
   * while". Absent on a hand-built entry. */
  readyWindows?: IAvailableWindow[];
  neverUsed: boolean;
  /** True when the spell is also tagged Offensive (a throughput/burst CD such as Power
   * Infusion), i.e. not a pure survival defensive. Used to keep throughput CDs out of
   * "cheaper defensive available" suggestions. Optional for back-compat with hand-built
   * fixtures; production always sets it. */
  isThroughput?: boolean;
  /** 这个能力**根本没有按键** —— 它是被动触发的(见 `PROC_ONLY_ACTIVATION_IDS`)。
   *  凡是「你当时本可以按它」形状的判断都必须跳过它:玩家没有那个选择,指控无法
   *  被满足。可选是为了兼容手搭 fixture,生产路径一定会设。 */
  isProcOnly?: boolean;
  /** `false` when THIS player's cooldown cannot reach an ally although the
   * spell id can (a talent-gated ally effect the player did not take —
   * `ALLY_REACH_REQUIRES_PVP_TALENT`). Absent = the id-level answer
   * (`canHelpAnotherUnit`). `true` when a talent of theirs lets a self-only
   * wall reach an ally (`ALLY_REACH_GRANTED_BY_TALENT`). Read through
   * `cdCanHelpAnotherUnit`. */
  allyReach?: boolean;
  /** A healer save cooldown the user ruled RESPONSE-ONLY (Barkskin / Frenzied
   * Regeneration for Restoration Druid, 2026-09-25 「不指控」): pressing it
   * answers a crisis and it counts as a defensive the player has, but no
   * accusation may name it (cd-waste "never used", cd-hoarded "was ready").
   * Read from the generated save roster.
   * Also set on an offensive cooldown the ledger holds on cast evidence
   * alone (FT board item 1, user ruling 2026-10-09): its press enters a sync
   * window and prints on a kill window's `pressed` lists, and neither
   * missed-sync-window's `readyCds` nor a kill window's `ready` /
   * `back inside` / `may already be back` lists (the `accountable` gate)
   * name it. */
  responseOnly?: boolean;
  /** The ledger holds this row on the spec's baseline ownership alone
   * (`BASELINE_DEFENSIVE_BY_SPEC`, triage cd-hoarded F-W6): the player owns
   * the button but neither pressed it, talented it nor picked it this round.
   * User ruling 2026-10-01 (P-W6): such a row is in the ledger — loadout,
   * [RES], cd-hoarded's ready set — but only cd-hoarded accuses with it:
   * cd-waste never names it ("never pressed X all match" was 423 new
   * accusations on the 605-file capture, cd-waste +44 %), the burst-window
   * engine does not count it as an answer (slow-defensive-response
   * feasibility stays on evidence-owned cooldowns), and the kill sequence's
   * "available but unused" does not read it (codex review 2026-10-03: that
   * line has no CC / Forbearance gate of its own for a button never shown).
   * User ruling R5 2026-12-02 (T440, GH #225 E4 + R5): the ruling blocks the
   * positive "should have pressed" accusation only — a ready, unpressed
   * baseline defensive is AVAILABLE, so POSITIONING's STAYED IN clause
   * (`a defensive CD was available` / `no defensive CD available`) and the
   * `cheaper available:` note read it, as [RES] does. Since the Fable
   * round 8 review the row reaches only callers that ask for it
   * (`extractMajorCooldowns(…, { withBaselineOnly: true })`): the ledger in
   * buildMatchContext — rendered as the loadout, [RES] and [UNUSED], and
   * read by the low-pressure "correctly HELD" NOTE and the SPEC BASELINES
   * CD reference, all statements of what the player held — and cd-hoarded.
   * Of that ledger's other consumers the decisive counterfactual and the
   * [DEATH] "(Unused: …)" list skip it (Fable rounds 8 and 9: neither has
   * cd-hoarded's school gate). */
  baselineOnly?: boolean;
  /** GH #106 step 3: the EARLIEST this cooldown can be back after a use —
   *  set only for spells whose cooldown combat events shorten (corpus floor,
   *  `cdRecastFloorGenerated.json`). `cooldownSeconds` stays the latest: past
   *  it the spell is certainly ready; between the two it MAY be. */
  earliestCooldownSeconds?: number;
  /** Stretches when an aura on the unit changes the recovery rate (Time
   *  Skip speeds Obsidian Scales; Delirium slows Assassination Sprint).
   *  Availability uses the same rate windows through `warpClock`. */
  rateWindows?: ReadonlyArray<IRateWindow>;
  /** A multi-charge entry's per-press effects (event give-backs, idle
   * credit) — the charge simulation's input (`IChargeEffects`); single-charge
   * entries carry theirs on each press instead. */
  chargeEffects?: IChargeEffects;
}

export interface IRateWindow {
  fromSeconds: number;
  toSeconds: number;
  mult: number;
}

/**
 * The warped cooldown clock of a set of rate windows: τ(x) = x + Σ (mult − 1)
 * × |window ∩ [0, x]| (monotone; reads only windows before x, so no future
 * event changes the answer at x), and its inverse. Overlapping windows add
 * their extra rates.
 */
export function warpClock(windows: ReadonlyArray<IRateWindow>): {
  tau: (x: number) => number;
  inverse: (y: number) => number;
} {
  const ws = [...windows].sort((a, b) => a.fromSeconds - b.fromSeconds);
  const tau = (x: number) => {
    let y = x;
    for (const w of ws) {
      const o = Math.min(x, w.toSeconds) - w.fromSeconds;
      if (o > 0) y += (w.mult - 1) * o;
    }
    return y;
  };
  const inverse = (y: number) => {
    // piecewise linear, monotone: bisection is exact enough (1e-6 s)
    let lo = Math.min(0, y);
    let hi = Math.max(y, 0) + 1;
    while (tau(hi) < y) hi *= 2;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (tau(mid) < y) lo = mid;
      else hi = mid;
    }
    return hi;
  };
  return { tau, inverse };
}

/** The same entry with every time on the warped clock (casts, shared casts,
 *  free-recast window ends) and no rate windows left. */
function warpedView<
  T extends Pick<IMajorCooldownInfo, "casts"> &
    Partial<Pick<IMajorCooldownInfo, "sharedCasts" | "rateWindows">>,
>(cd: T, tau: (x: number) => number): T {
  const w = (c: ICooldownCast): ICooldownCast => ({
    ...c,
    timeSeconds: tau(c.timeSeconds),
    ...(c.freeRecastUntil !== undefined
      ? { freeRecastUntil: tau(c.freeRecastUntil) }
      : {}),
    ...(c.freeRecastOf !== undefined
      ? { freeRecastOf: tau(c.freeRecastOf) }
      : {}),
    ...(c.bonusChargeHeld
      ? {
          bonusChargeHeld: {
            fromSeconds: tau(c.bonusChargeHeld.fromSeconds),
            toSeconds: tau(c.bonusChargeHeld.toSeconds),
            ...(c.bonusChargeHeld.cutBySeconds !== undefined
              ? { cutBySeconds: tau(c.bonusChargeHeld.cutBySeconds) }
              : {}),
            ...(c.bonusChargeHeld.openToSeconds !== undefined
              ? { openToSeconds: tau(c.bonusChargeHeld.openToSeconds) }
              : {}),
          },
        }
      : {}),
    // a press's reductions and resets happen at real instants too (codex
    // 59-POSTHOC-11e #5: a Preparation at 40 s, compared unwarped with a
    // warped clock already past 40, reset Adrenaline Rush at 31 s)
    ...(c.reductions
      ? {
          reductions: c.reductions.map((r) => ({
            ...r,
            atSeconds: tau(r.atSeconds),
          })),
        }
      : {}),
  });
  const effects = chargeEffectsOf(cd);
  return {
    ...cd,
    rateWindows: undefined,
    casts: cd.casts.map(w),
    ...(cd.sharedCasts ? { sharedCasts: cd.sharedCasts.map(w) } : {}),
    ...(effects?.reductions
      ? {
          chargeEffects: {
            ...effects,
            reductions: effects.reductions.map((r) => ({
              ...r,
              atSeconds: tau(r.atSeconds),
            })),
          },
        }
      : {}),
  };
}

/** A charge entry's per-press effects (`IMajorCooldownInfo.chargeEffects`),
 * read off any view of it. */
function chargeEffectsOf(cd: object): IChargeEffects | undefined {
  return (cd as { chargeEffects?: IChargeEffects }).chargeEffects;
}

/**
 * Charges of a ledger entry in hand at `atSeconds` after `presses` — the
 * sequential-recharge simulation with the ENTRY's own per-press effects
 * (event reductions, resets, idle credit). The one reading for a caller that
 * filters or clamps the presses itself (death readiness, the sync window's
 * raw return): handing `chargesAvailableAt` the entry's numbers without its
 * effects left a Pain Suppression that Protector of the Frail brought back
 * "on cooldown" (codex 20-F17-04 #2 / 04b #2 / 07c #2).
 */
export function cdChargesAvailableAt(
  cd: Pick<IMajorCooldownInfo, "cooldownSeconds" | "charges"> &
    Partial<Pick<IMajorCooldownInfo, "chargeEffects" | "rateWindows">>,
  presses: readonly number[],
  atSeconds: number,
): number {
  const w = onWarpedClock(cd, presses, atSeconds);
  return chargesAvailableAt(
    w.presses,
    cd.cooldownSeconds,
    cd.charges ?? 1,
    w.atSeconds,
    w.effects,
  );
}

/** `chargeStateAt` of a ledger entry with its own per-press effects (see
 * `cdChargesAvailableAt`). */
export function cdChargeStateAt(
  cd: Pick<IMajorCooldownInfo, "cooldownSeconds" | "charges"> &
    Partial<Pick<IMajorCooldownInfo, "chargeEffects" | "rateWindows">>,
  presses: readonly number[],
  atSeconds: number,
): ReturnType<typeof chargeStateAt> {
  const w = onWarpedClock(cd, presses, atSeconds);
  return chargeStateAt(
    w.presses,
    cd.cooldownSeconds,
    cd.charges ?? 1,
    w.atSeconds,
    w.effects,
  );
}

/** The two charge helpers on the entry's recovery-rate clock (`warpClock`,
 * `cdAvailableAt`'s reading): presses, the instant and the per-press
 * reductions all warped (codex 20-F17-06 #1, 002653dc r0 164 s: [RES]
 * `Time Dilation[1/2]` while death readiness read 0 charges). A returned
 * charge state's times stay on the warped clock — its callers compare
 * counts, not instants. */
function onWarpedClock(
  cd: Partial<Pick<IMajorCooldownInfo, "chargeEffects" | "rateWindows">>,
  presses: readonly number[],
  atSeconds: number,
): {
  presses: readonly number[];
  atSeconds: number;
  effects: IChargeEffects | undefined;
} {
  const effects = chargeEffectsOf(cd);
  if (!cd.rateWindows?.length) return { presses, atSeconds, effects };
  const { tau } = warpClock(cd.rateWindows);
  return {
    presses: presses.map(tau),
    atSeconds: tau(atSeconds),
    effects: effects?.reductions
      ? {
          ...effects,
          reductions: effects.reductions.map((r) => ({
            ...r,
            atSeconds: tau(r.atSeconds),
          })),
        }
      : effects,
  };
}

/**
 * Shared algorithmic core for cooldown availability (BACKLOG #21 item2; the
 * drift-prevention sharing point required by "a gate predicate IS the spec"):
 * given "the most recent use before instant t" (null = never used) and the
 * cooldown length in seconds, decide whether the CD is available at t.
 *
 * This package has two cooldown-availability predicates that read different data
 * sources and are deliberately not fully unified:
 * - `cdAvailableAt` (this file): reads `IMajorCooldownInfo.casts` (the parsed
 *   cooldown ledger).
 * - `isAvailableAt` (deathOutcomeAnalysis.ts): reads raw `unit.spellCastEvents`,
 *   with one extra layer of `resetSpellIds` expansion (reset abilities, e.g. B30
 *   Cold Snap resetting Ice Block).
 * Each side must keep its own "find the most recent use" adapter logic (the data
 * sources differ; merging them would distort the result), but the core criterion
 * — "no recorded use means available; otherwise check whether last use +
 * cooldown has reached t" — is identical, and MUST be shared through this
 * function rather than re-implemented on each side, which would drift.
 */
export function isCooldownAvailableFromLastUse(
  lastUseSeconds: number | null,
  cooldownSeconds: number,
  atSeconds: number,
): boolean {
  if (lastUseSeconds === null) return true; // never used before t
  return atSeconds >= lastUseSeconds + cooldownSeconds;
}

/**
 * Whether this major CD is available at instant t. Same source of truth as
 * the (retired 2026-09-25) deathSetupEvents defensive-early check, which computed readyAt by hand:
 * that side decides "unavailable at death because it was pressed too early",
 * this side is the complementary consumer (death-unused-defensive /
 * external-unused decide "available at death yet never pressed").
 */
/** The presses that spend X's charges: its own casts plus shared-pool
 *  presses (`sharedCasts`), in time order. */
export function lockCastsOf(
  cd: Pick<IMajorCooldownInfo, "casts" | "sharedCasts">,
): ICooldownCast[] {
  if (!cd.sharedCasts?.length) return cd.casts;
  return [...cd.casts, ...cd.sharedCasts].sort(
    (a, b) => a.timeSeconds - b.timeSeconds,
  );
}

/** The presses that spend a charge, in time order: `lockCastsOf` without a
 * free press (`freeRecast` — Time Spiral, GH #176), which takes no charge. */
export function chargeSpendTimesOf(
  cd: Pick<IMajorCooldownInfo, "casts" | "sharedCasts">,
): number[] {
  return lockCastsOf(cd)
    .filter((c) => !c.freeRecast)
    .map((c) => c.timeSeconds);
}

/**
 * "Never spent all round": no press of the cooldown's own spell AND none of
 * its shared DB2 charge pool (`sharedCasts`, e.g. Spellwarding ↔ Blessing of
 * Protection) — i.e. `lockCastsOf(cd)` is empty. `neverUsed` stays the
 * own-cast field; this is what the "you never pressed it" surfaces read
 * (cd-waste, the loadout `[UNUSED]` tag, the low-pressure NOTE). Before
 * 2026-09-30 they read `neverUsed`, so a Spellwarding press left BoP
 * `[UNUSED]` while [RES] showed it on cooldown (triage 2026-09-29 W2).
 */
export function cdNeverSpent(
  cd: Pick<IMajorCooldownInfo, "neverUsed"> &
    Partial<Pick<IMajorCooldownInfo, "sharedCasts">>,
): boolean {
  return cd.neverUsed && !cd.sharedCasts?.length;
}

type CdAvailabilityInput = Pick<
  IMajorCooldownInfo,
  | "casts"
  | "cooldownSeconds"
  | "neverUsed"
  | "charges"
  | "isProcOnly"
  | "sharedCasts"
  | "rateWindows"
>;

/** The sampling step of a multi-charge cooldown's availability windows
 * (`availableWindows`, fact4 D55). */
export const CHARGE_WINDOW_STEP_S = 0.25;

/** Where a bonus charge in hand (`bonusChargeHeld`, T292) stops in a view:
 *  at the press that cut it while that press is in the view, else at its
 *  open end (a view that dropped the press — `{ before: true }`). One rule
 *  for `cdAvailableAt` and `entryAvailabilityTransitions` (codex
 *  85-tk-L6-T292-8 #3). */
export function bonusHeldEnd(
  held: NonNullable<ICooldownCast["bonusChargeHeld"]>,
  lockCasts: ReadonlyArray<Pick<ICooldownCast, "timeSeconds">>,
): { endSeconds: number; endIsPress: boolean } {
  const cut = held.cutBySeconds;
  if (cut === undefined || held.openToSeconds === undefined)
    return { endSeconds: held.toSeconds, endIsPress: false };
  return lockCasts.some((c) => Math.abs(c.timeSeconds - cut) < 1e-6)
    ? { endSeconds: cut, endIsPress: true }
    : { endSeconds: held.openToSeconds, endIsPress: false };
}

export function cdAvailableAt(
  cd: CdAvailabilityInput,
  tSeconds: number,
): boolean {
  return cdAvailableAtConsumed(gridConsumedView(cd, tSeconds), tSeconds);
}

/** How a reading of a ledger entry is asked (`cdReadiness`). */
export interface CdAsk extends StackAsk {
  /** at the instant itself, not through the rendered second's slack; a logged
   * refusal (`row`) is always read so */
  exact?: boolean;
  /** the line prints a whole second's state (`printedSecondPlace`) */
  printedSecond?: boolean;
}

/**
 * Was the entry's button in hand at `tSeconds`: the ledger's `cdAvailableAt`
 * beside the action stack's answer (`stackReadiness.ts`).
 *
 * The rendered second's slack (`CD_INSTANT_SLACK_S`) says when a cooldown
 * counts as back; it never lets a later row in. The rows read are the ones
 * through the asked instant — before it (`before`), or before a logged row
 * (`row`) — but for a line that prints a whole second (`printedSecond`).
 * The ledger alone answers for an entry nobody holds (a hand-built one).
 */
export function cdReadiness(
  cd: CdAvailabilityInput,
  tSeconds: number,
  ask?: CdAsk,
): Readiness {
  const exact = ask?.exact || !!ask?.row;
  const today = cdAvailableAt(
    ask?.before ? cooldownViewBefore(cd, tSeconds) : cd,
    exact ? tSeconds - CD_INSTANT_SLACK_S : tSeconds,
  );
  if (!stackReads("cooldown") || cd.isProcOnly) return ledgerSays(today);
  const holder = holderOf(cd);
  if (!holder) return unheld(cd, today);
  const { at, cut }: { at: number; cut: StackCut } = ask?.printedSecond
    ? printedSecondPlace(tSeconds, lockCastsOf(cd).map((c) => c.timeSeconds))
    : {
        at: tSeconds,
        cut: ask?.row ? cutAtRow(ask.row) : ask?.before ? "before" : "after",
      };
  const { startTime } = holder.combat;
  const target = askedTarget(ask, holder.unitId);
  const round = stackRoundOf(holder.combat);
  const atMs = startTime + at * 1000;
  const said = stackProvider().cooldown(
    round,
    holder.unitId,
    holder.spellId,
    atMs,
    target,
    cut,
  );
  const due = startTime + (tSeconds + CD_INSTANT_SLACK_S) * 1000;
  return reading(
    "cooldown",
    today,
    !exact && said?.state === "down" && said.readyMs! <= due
      ? { state: "ready", code: "back-within-slack" }
      : said,
    holder.unitId,
    `${holder.spellId}|${at}|${target}|${typeof cut === "string" ? cut : cut.line}|${exact}`,
  );
}

/**
 * Where a line that prints a whole second's state reads it ([RES], [STATE]):
 * through the second's slack, and after a press the render rule already counts
 * in it (`pressSpentBy`). The one reading that takes rows past the instant it
 * is asked for — for what is printed, never for an accusation.
 */
export function printedSecondPlace(
  tSeconds: number,
  presses: readonly number[],
): { at: number; cut: "after" } {
  let at = tSeconds + CD_INSTANT_SLACK_S;
  for (const press of presses)
    if (press > at && pressSpentBy(press, tSeconds)) at = press;
  return { at, cut: "after" };
}

/** `cdAvailableAt` on a view whose render-rule presses are already clamped
 *  (`gridConsumedView`) — the warped-clock recursion must not re-clamp on
 *  the warped clock. */
function cdAvailableAtConsumed(
  cd: CdAvailabilityInput,
  tSeconds: number,
): boolean {
  // No button, nothing to have ready (GH #106 step 2): a proc-only entry keeps
  // its activations for "did it fire", never answers "could it be pressed".
  if (cd.isProcOnly) return false;
  if (cd.rateWindows?.length) {
    const { tau } = warpClock(cd.rateWindows);
    return cdAvailableAtConsumed(
      warpedView(cd, tau),
      tau(tSeconds + CD_INSTANT_SLACK_S) - CD_INSTANT_SLACK_S,
    );
  }
  // GH #22: multi-charge entries go through the shared sequential-recharge
  // simulation — "last cast + cooldown" alone calls a 2-charge ability with one
  // charge spent unavailable. At <=1 charge the two agree point-by-point
  // (pinned in chargeAvailability.test.ts), so single-charge callers are
  // byte-for-byte unchanged.
  // Rendered-second slack (CD_INSTANT_SLACK_S, GH #61): the instant this
  // predicate answers for is the same one the [RES] ledger renders.
  const t = tSeconds + CD_INSTANT_SLACK_S;
  const lock = lockCastsOf(cd);
  if ((cd.charges ?? 1) > 1) {
    return (
      chargesAvailableAt(
        chargeSpendTimesOf(cd),
        cd.cooldownSeconds,
        cd.charges as number,
        t,
        chargeEffectsOf(cd),
      ) > 0
    );
  }
  const last = [...lock].filter((c) => c.timeSeconds <= t).pop();
  // a buff's bonus charge in hand after the last press (T292)
  const held = last?.bonusChargeHeld;
  if (held && t >= held.fromSeconds) {
    const { endSeconds, endIsPress } = bonusHeldEnd(held, lock);
    // a press ends it through the slack, like any spend; a buff's end or
    // the recharge is read at t itself (codex -8 #2: 755e175d, the bonus
    // read spent at 64.840 s before the 64.876 press, the buff off 65.322)
    if ((endIsPress ? t : tSeconds) <= endSeconds) return true;
  }
  // an open, unused free-recast window (Escape from Reality) — talent impact
  // audit 2026-09-26. Read through the slack like the cooldown itself: the
  // exact-instant reading `cdAvailableAt(view, s − CD_INSTANT_SLACK_S)` holds
  // the grant to its own end, the ledger free-press classifier's
  // `c.timeSeconds <= opener.freeRecastUntil` (pipeline T361; codex
  // 85-tk-L10-T361-1 #1–#3: reading the end at `tSeconds` instead kept it
  // 0.5 s past its end for every exact-instant reader)
  if (last?.freeRecastUntil !== undefined && t <= last.freeRecastUntil)
    return true;
  return isCooldownAvailableFromLastUse(
    last ? last.timeSeconds : null,
    // Per-cast override wins (Guardian Angel's outcome-conditional branch).
    last?.cooldownSecondsOverride ?? cd.cooldownSeconds,
    t,
  );
}

/**
 * GH #106 step 3 — the uncertain middle of a dynamically shortened cooldown:
 * NOT certainly ready (`cdAvailableAt` on the static, latest number says no)
 * but past the earliest it has ever been seen back for this spell and spec
 * (`earliestCooldownSeconds`). Same kernel as `cdAvailableAt` (charges,
 * slack), only the cooldown differs. Accusations ("had X ready") keep reading
 * `cdAvailableAt`; this only keeps facts from calling X unavailable.
 */
export function cdMaybeAvailableAt(
  cd: Pick<
    IMajorCooldownInfo,
    | "casts"
    | "cooldownSeconds"
    | "neverUsed"
    | "charges"
    | "isProcOnly"
    | "earliestCooldownSeconds"
    | "sharedCasts"
  > &
    Partial<Pick<IMajorCooldownInfo, "rateWindows">>,
  tSeconds: number,
): boolean {
  if (cd.earliestCooldownSeconds === undefined) return false;
  // the floor from a free press's anchor, on the clock cdAvailableAt reads
  // it on (codex -5 #5: under ×20 the wall-clock difference put the floor
  // after cdSecondsUntilReady's)
  const tauOf = cd.rateWindows?.length
    ? warpClock(cd.rateWindows).tau
    : (x: number) => x;
  const earliestCd = cd.earliestCooldownSeconds;
  cd = gridConsumedView(cd, tSeconds);
  if (cdAvailableAt(cd, tSeconds)) return false;
  // a per-cast override (Guardian Angel's saved branch) is an exact number
  // for that cast, not a statistical one — no "maybe" on top of it
  const last = [...cd.casts]
    .filter((c) => c.timeSeconds <= tSeconds + CD_INSTANT_SLACK_S)
    .pop();
  // An event-reduced press (Storm Conduit) carries the MODELLED reductions as
  // its override; the corpus floor still bounds it from below, so the "maybe"
  // view takes the shorter of the two (talent impact audit 2026-09-26: the
  // override alone silenced the floor on 12 Healing Tide Totem presses).
  // So does an idle-credited press (Control of the Dream): the credit is
  // exact, but other unmodelled sources still shorten the spell.
  const earliest = earliestCd;
  // A free press's override is its anchor's deadline, not a number of its
  // own: the floor bounds it from the anchor (T292, `cdSecondsUntilReady`)
  const anchoredFree = (c: ICooldownCast) =>
    c.freeRecast === true &&
    c.freeRecastOf !== undefined &&
    c.cooldownSecondsOverride !== undefined;
  if (
    last?.cooldownSecondsOverride !== undefined &&
    !last.reductions &&
    last.idleCreditSeconds === undefined &&
    !anchoredFree(last)
  )
    return false;
  return cdAvailableAt(
    {
      ...cd,
      cooldownSeconds: earliest,
      casts: cd.casts.map((c) =>
        anchoredFree(c) && !c.reductions && c.idleCreditSeconds === undefined
          ? {
              ...c,
              cooldownSecondsOverride: Math.min(
                c.cooldownSecondsOverride as number,
                Math.max(
                  0,
                  tauOf(c.freeRecastOf as number) +
                    earliest -
                    tauOf(c.timeSeconds),
                ),
              ),
            }
          : (c.reductions || c.idleCreditSeconds !== undefined) &&
              c.cooldownSecondsOverride !== undefined
            ? {
                ...c,
                cooldownSecondsOverride: Math.min(
                  c.cooldownSecondsOverride,
                  earliest,
                ),
              }
            : c,
      ),
    },
    tSeconds,
  );
}

/**
 * Seconds from `tSeconds` until cooldown X next has a charge in hand, 0 when
 * it is ready (`cdAvailableAt`) — the "(Ns)" of the [RES] ledger. Same
 * sequential-recharge simulation, same rendered-second slack; `cooldown`
 * overrides the modelled number (the earliest bound of a combat-shortened
 * cooldown, GH #106 step 3).
 */
export function cdSecondsUntilReady(
  cd: Pick<
    IMajorCooldownInfo,
    | "casts"
    | "cooldownSeconds"
    | "neverUsed"
    | "charges"
    | "isProcOnly"
    | "sharedCasts"
    | "rateWindows"
  >,
  tSeconds: number,
  cooldown: number = cd.cooldownSeconds,
): number {
  return cdSecondsUntilReadyConsumed(
    gridConsumedView(cd, tSeconds),
    tSeconds,
    cooldown,
  );
}

function cdSecondsUntilReadyConsumed(
  cd: Parameters<typeof cdSecondsUntilReady>[0],
  tSeconds: number,
  cooldown: number,
): number {
  if (cd.rateWindows?.length) {
    // remaining on the warped clock, read as real seconds from t: assumes no
    // further buff after t (never counts a future window — the "not yet" side)
    const { tau } = warpClock(cd.rateWindows);
    // the same sampling instant cdAvailableAt uses (slack applied BEFORE the
    // warp — codex review 2026-09-26: a press inside the slack window was
    // missed and a freshly spent cooldown rendered "(1s)")
    const tq = tau(tSeconds + CD_INSTANT_SLACK_S) - CD_INSTANT_SLACK_S;
    const inner = cdSecondsUntilReadyConsumed(
      warpedView(cd, tau),
      tq,
      cooldown,
    );
    // inner = ready − tq on the warped clock; the remaining time AT t is
    // ready − τ(t) (agy review: tq sits up to slack × (mult − 1) past τ(t))
    return inner > 0 ? inner + (tq - tau(tSeconds)) : 0;
  }
  const view = { ...cd, cooldownSeconds: cooldown };
  if (cdAvailableAtConsumed(view, tSeconds)) return 0;
  const t = tSeconds + CD_INSTANT_SLACK_S;
  const lock = lockCastsOf(cd);
  if ((cd.charges ?? 1) > 1) {
    const { nextRecharge } = chargeStateAt(
      chargeSpendTimesOf(cd),
      cooldown,
      cd.charges as number,
      t,
      chargeEffectsOf(cd),
    );
    return Number.isFinite(nextRecharge) ? nextRecharge - tSeconds : 0;
  }
  const last = [...lock].filter((c) => c.timeSeconds <= t).pop();
  if (!last) return 0;
  // a per-cast override (Guardian Angel's saved branch) wins, as in
  // cdAvailableAt — also over an `earliestCooldownSeconds` argument, so the
  // (a–Ns) range can never invert on such a cast
  if (last.reductions?.length) {
    // event-reduced press: only the reductions that happened by t count
    // (an idle credit was known at the press — never past the given bound)
    const ready = readyAfterReductions(
      (last.freeRecastOf ?? last.timeSeconds) +
        Math.min(
          cooldown,
          // the press's own base when it has one (Cycle of Hatred, GH #183
          // codex review: a reset Eye Beam read 20 s left for 10)
          (last.baseCooldownSeconds ?? cd.cooldownSeconds) -
            (last.idleCreditSeconds ?? 0),
        ),
      last.reductions,
      tSeconds,
    );
    return Math.max(0, ready - tSeconds);
  }
  // an idle-credited press with no event reduction (Control of the Dream
  // alone): the credit is exact, the given bound still applies on top of it
  // — the reading the reduced branch above and `cdMaybeAvailableAt` give it
  // (codex 59-POSTHOC-11a P2: Nature's Swiftness printed `(20s)` at 0:10 and
  // `≤3s` at 0:27; the model said 17–20 s)
  if (last.idleCreditSeconds !== undefined && last.idleCreditSeconds > 0)
    return Math.max(
      0,
      last.timeSeconds +
        Math.min(
          cooldown,
          last.cooldownSecondsOverride ??
            (last.baseCooldownSeconds ?? cd.cooldownSeconds) -
              last.idleCreditSeconds,
        ) -
        tSeconds,
    );
  // a free press (Time Spiral, a buff's bonus charge) carries its anchor's
  // deadline as its override — no number of its own: the given bound acts
  // on the anchor (T292: 36 [RES] rows read Frenzied Regeneration `(35s)`
  // exact after a bonus-charge press where the paid one read `(a–Ns)`)
  if (
    last.freeRecast &&
    last.freeRecastOf !== undefined &&
    last.cooldownSecondsOverride !== undefined
  )
    return Math.max(
      0,
      Math.min(
        last.timeSeconds + last.cooldownSecondsOverride,
        last.freeRecastOf + cooldown,
      ) - tSeconds,
    );
  const own = last.cooldownSecondsOverride ?? cooldown;
  return Math.max(0, last.timeSeconds + own - tSeconds);
}

/**
 * Event reductions (Storm Conduit, Lethal Calibration) on single-charge
 * presses — the one rule for the cooldown ledger (`extractMajorCooldowns`) and
 * the [RES] utility entries (`resUtilityCds`): a press without an override of
 * its own gets its realised ready instant R − press (`eventReducedCooldownSeconds`)
 * and, in `reductions`, the triggers inside (press, R). "Available at t" reads
 * the override (R ≤ t); "seconds until ready at t" counts only the triggers
 * that had happened by t (`cdSecondsUntilReady`); the [RES] row prints the
 * realised return as the low end of `(a–Ns)` (`cdRealisedSecondsUntilReady`).
 * Acceptance 7e2a3c95 #1: [RES] set the override WITHOUT `reductions` on
 * Wind Shear (later bolts counted early, 1b930c17 1:39 `Wind Shear(15s)`)
 * while the ledger printed Healing Tide Totem's as-of-now 119 s as if exact
 * (pressed again 93 s later).
 *
 * `idleCapSeconds` (`IDLE_COOLDOWN_CREDITS`, Control of the Dream, GH #154):
 * the time the spell sat ready before a press — from the previous press's
 * ready instant; a round's first press gets the whole cap, the spell having
 * sat ready through the preparation phase — comes off that press's
 * cooldown, up to the cap, before the event reductions act on it. It is
 * known at the press, so it is in `idleCreditSeconds`, not in `reductions`.
 */
export function applyEventReductions(
  casts: Array<
    Pick<
      ICooldownCast,
      | "timeSeconds"
      | "cooldownSecondsOverride"
      | "reductions"
      | "idleCreditSeconds"
      | "baseCooldownSeconds"
    >
  >,
  cooldownSeconds: number,
  triggers: ReadonlyArray<{
    atSeconds: number;
    seconds: number;
    /** happened before the press of its own millisecond: acts on the
     * cooldown running then, never on the one that press starts */
    beforeOwnMsPress?: true;
    pressAtSeconds?: number;
    /** may act on a press logged 0-2 ms after it, and then not on the
     * cooldown before (`creditsForPress`) */
    landsOnPressAfter?: true;
  }>,
  idleCapSeconds = 0,
  /** the entry's rate windows' clock (`warpClock`): the reductions act on
   * the warped clock the override is read on (`readyAfter`, `cdAvailableAt`);
   * `reductions` keep their real instants (`warpedView` maps them). Codex
   * 59-POSTHOC-11e #5: a Preparation at 40 s, priced on the real clock and
   * read on the warped one, brought Adrenaline Rush back at 31 s. */
  clock?: { tau: (x: number) => number },
): void {
  const tau = clock?.tau ?? ((x: number) => x);
  const warped = triggers.map((g) => ({
    atSeconds: tau(g.atSeconds),
    seconds: g.seconds,
    real: g,
  }));
  // a press's own triggers: all but one that preceded it in its millisecond
  const forPress = (c: { timeSeconds: number }) =>
    warped.filter(
      (g) =>
        (g.real.pressAtSeconds === undefined ||
          Math.abs(g.real.pressAtSeconds - c.timeSeconds) < 1e-9) &&
        !(
          g.real.beforeOwnMsPress &&
          Math.abs(g.real.atSeconds - c.timeSeconds) < 1e-9
        ),
    );
  // ready since the preparation phase: the first press gets the whole cap
  let prevReady = Number.NEGATIVE_INFINITY;
  // the same, with only the triggers before a real instant counted; kept only
  // when a trigger may act on a press logged after it
  const marked = triggers.filter((g) => g.landsOnPressAfter);
  let prevReadyBefore = (_atSeconds: number) => Number.NEGATIVE_INFINITY;
  for (const c of casts) {
    const at = tau(c.timeSeconds);
    if (c.cooldownSecondsOverride !== undefined) {
      const ready = at + c.cooldownSecondsOverride;
      prevReady = ready;
      prevReadyBefore = () => ready;
      continue;
    }
    // a marked one in a press's own millisecond counts once: on that press
    // (below), or on the cooldown before it
    const own = marked.length
      ? forPress(c).filter(
          (g) =>
            !g.real.landsOnPressAfter || g.real.atSeconds > c.timeSeconds,
        )
      : forPress(c);
    if (marked.length)
      own.unshift(
        ...creditsForPress(
          marked,
          c.timeSeconds,
          (s) => prevReadyBefore(s) <= tau(s) + 1e-9,
        ).map((g) => ({
          atSeconds: at,
          seconds: g.seconds,
          real: { ...g, atSeconds: c.timeSeconds },
        })),
      );
    const credit = Math.min(idleCapSeconds, Math.max(0, at - prevReady));
    const eff = eventReducedCooldownSeconds(
      at,
      (c.baseCooldownSeconds ?? cooldownSeconds) - credit,
      own,
    );
    prevReady = at + eff;
    if (marked.length)
      prevReadyBefore = (s) =>
        at +
        eventReducedCooldownSeconds(
          at,
          (c.baseCooldownSeconds ?? cooldownSeconds) - credit,
          own.filter((g) => g.real.atSeconds < s),
        );
    if (eff < cooldownSeconds) {
      c.cooldownSecondsOverride = eff;
      if (credit > 0) c.idleCreditSeconds = credit;
      // the same window `eventReducedCooldownSeconds` counts, the press's
      // own ms included (codex 20-F17-06 #2, 711dfd7b r0 19.057 s:
      // Stormkeeper's same-ms 3 s reduction left out — `(35–59s)` for 56)
      const pulledIn = own
        .filter((g) => g.atSeconds >= at && g.atSeconds < at + eff + 1e-9)
        .map(({ real }) => ({
          atSeconds: real.atSeconds,
          seconds: real.seconds,
        }));
      if (pulledIn.length) c.reductions = pulledIn;
    }
  }
}

/**
 * Seconds from `tSeconds` until X actually came back: `cdSecondsUntilReady`
 * with an event-reduced press's later triggers counted too (its override, the
 * instant `cdAvailableAt` reads). Equal to `cdSecondsUntilReady` for every
 * cooldown without event reductions; the low end of a [RES] `(a–Ns)`.
 */
export function cdRealisedSecondsUntilReady(
  cd: Parameters<typeof cdSecondsUntilReady>[0],
  tSeconds: number,
): number {
  const realised = (c: ICooldownCast): ICooldownCast =>
    c.reductions ? { ...c, reductions: undefined } : c;
  const view = {
    ...cd,
    casts: cd.casts.map(realised),
    ...(cd.sharedCasts ? { sharedCasts: cd.sharedCasts.map(realised) } : {}),
  };
  const latest = cdSecondsUntilReady(view, tSeconds);
  // a buff's bonus charge that came into hand later (T292): the spell was
  // back then (codex 85-tk-L6-T292-7 #4: 2c68ad74 r3, pressed 53.949 s, the
  // bonus from 72.102 s, read 36 s here and 72.102 in the transitions)
  if (latest > 0) {
    const last = lockCastsOf(cd)
      .filter((c) => pressSpentBy(c.timeSeconds, tSeconds))
      .pop();
    const from = last?.bonusChargeHeld?.fromSeconds;
    if (from !== undefined && from > tSeconds && from - tSeconds < latest) {
      const rest = cdRealisedSecondsUntilReady(
        {
          ...cd,
          casts: cd.casts.map((c) =>
            c === last ? { ...c, bonusChargeHeld: undefined } : c,
          ),
        },
        tSeconds,
      );
      return Math.min(rest, from - tSeconds);
    }
  }
  // a multi-charge entry with event effects (resets, give-backs): the charge
  // that actually came back — the simulation over every effect, the later
  // ones too (codex R6C-11 #1: Soul Immolation read `(6–18s)` at 0:21, a
  // Violent Transformation reset brought both charges back 3.4 s later)
  if (latest > 0 && (cd.charges ?? 1) > 1 && chargeEffectsOf(cd)) {
    const back = entryAvailabilityTransitions(
      cd as IMajorCooldownInfo,
      tSeconds + latest + 1,
    ).find((f) => f.available && f.atSeconds > tSeconds);
    if (back) return Math.max(0, Math.min(latest, back.atSeconds - tSeconds));
  }
  if (!cd.rateWindows?.length || latest <= 0) return latest;
  // …and every rate window that happened, the later ones too: the warped
  // reading counts no buff after t, so its ready instant on the warped clock
  // is τ(t) + latest, and the real one that clock's inverse (codex
  // 59-POSTHOC-11d #1 / 60-POSTHOC-10a #1: Scales under a Time Skip read back
  // at 1:40 instead of 1:10; fact4 D10 / D12: Emerald Communion and Rewind
  // printed as exact `(Ns)` 7 s past their real return)
  const { tau, inverse } = warpClock(cd.rateWindows);
  return Math.max(0, inverse(tau(tSeconds) + latest) - tSeconds);
}

/**
 * The whole seconds a cooldown is at most away at `tSeconds` — the number
 * behind `(Ns)` / `(≤Ns)` on a [RES] `cd:` entry and behind the kill-window
 * facts' `may already be back: X ≤Ns` (triage res-readiness F-C8: one source
 * for both, so the two lines can never quote different seconds for one
 * cooldown at one instant). Never below 1: a cooldown that is not ready is
 * not "0 s away".
 *
 * FLOORED onto the render grid (FT-T04, 2026-10-09), like every time the
 * prompt prints: the row is stamped with a whole second T, the cooldown
 * returns at a fractional R, and the reader's `T + N` should be the second
 * `fmtTime(R)` prints. Rounded, a press at 6.6 s read `Power Infusion(121s)`
 * on the 0:06 row of a 120 s cooldown — 35,006 `cd:` entries of the 605-file
 * capture sat exactly 1 s above their own cooldown.
 */
export function cdLatestRemainingSeconds(
  cd: Parameters<typeof cdSecondsUntilReady>[0],
  tSeconds: number,
): number {
  return cdRemainingWholeSeconds(cdSecondsUntilReady(cd, tSeconds));
}

/** Float error of a cooldown's seconds sum, added before a floor to whole
 * seconds. Sized to the arithmetic, not to the log's millisecond rows: a
 * rate window divides, so a real return can sit a fraction of a microsecond
 * under a whole second (codex 85-tk-G-T55-1e: 141 − 1/3,800,000 s, which
 * 1e-6 printed as 141). The largest error measured in that review's stress
 * probes (10,000 reductions and windows) was 2.3e-9 s. */
export const CD_SECONDS_FLOAT_NOISE = 1e-8;

/** The whole second of a cooldown quantity on the render grid — the ONE
 * floor of the kit line's low end, `[RES]`'s seconds until ready and the
 * `[PRESS]` line's `back m:ss` (T139: they were three, with guards of 1e-8,
 * 1e-6 and none; 605: no rendered value sits in the bands where they part,
 * `scan5/t139`). A float's hair under a whole second reads as that second
 * (nine 1 s reductions off 60 s arrive as 50.99999999999999); a real
 * fraction still floors. */
export function cdWholeSecond(seconds: number): number {
  return Math.floor(seconds + CD_SECONDS_FLOAT_NOISE);
}

/** Seconds-until-ready as the ledger prints them: floored, never below 1.
 * The one rounding for `(Ns)`, `(≤Ns)` and both ends of `(a–Ns)`. */
export function cdRemainingWholeSeconds(untilReadySeconds: number): number {
  return Math.max(1, cdWholeSecond(untilReadySeconds));
}

/** Charges of X in hand at `tSeconds` — the [RES] `[k/N]` suffix; N is the
 *  talent-resolved `charges`, the simulation `cdAvailableAt` runs. */
export function cdChargesReadyAt(
  cd: Pick<
    IMajorCooldownInfo,
    "casts" | "cooldownSeconds" | "charges" | "sharedCasts" | "rateWindows"
  >,
  tSeconds: number,
  cooldown: number = cd.cooldownSeconds,
): number {
  return cdChargesReadyAtConsumed(
    gridConsumedView(cd, tSeconds),
    tSeconds,
    cooldown,
  );
}

function cdChargesReadyAtConsumed(
  cd: Parameters<typeof cdChargesReadyAt>[0],
  tSeconds: number,
  cooldown: number,
): number {
  if (cd.rateWindows?.length) {
    const { tau } = warpClock(cd.rateWindows);
    return cdChargesReadyAtConsumed(
      warpedView(cd, tau),
      tau(tSeconds + CD_INSTANT_SLACK_S) - CD_INSTANT_SLACK_S,
      cooldown,
    );
  }
  return chargesAvailableAt(
    chargeSpendTimesOf(cd),
    cooldown,
    cd.charges ?? 1,
    tSeconds + CD_INSTANT_SLACK_S,
    chargeEffectsOf(cd),
  );
}

/** Corpus floor of a spell's recast for a spec, as a fraction of the unit's
 *  modelled cooldown (GH #106 step 3; cdRecastFloorScan.ts, hold-out
 *  validated). Undefined = no dynamic shortening measured.
 *
 *  T369 (codex 85-claude-b-T369-1 #3): the ratios were fitted against the
 *  stated (talent-resolved, unhasted) cooldown, so they multiply that one
 *  (`statedCooldownSeconds`, `unhastedCooldownSeconds` where the ledger
 *  priced rating haste); the floor never exceeds the hasted cooldown it
 *  sits under. */
export function earliestCooldownSecondsFor(
  spellId: string,
  spec: string,
  cooldownSeconds: number,
  statedCooldownSeconds: number = cooldownSeconds,
): number | undefined {
  const f = (CD_RECAST_FLOORS.floors as Record<string, { floorRatio: number }>)[
    `${spellId}|${spec}`
  ];
  return f
    ? Math.min(
        cooldownSeconds,
        Math.round(statedCooldownSeconds * f.floorRatio * 10) / 10,
      )
    : undefined;
}

/**
 * T316: the shortest return of this cooldown the round itself shows — the
 * shortest gap from a press that started the cooldown to the next press
 * proving the button back, and where it starts. The kit's `[a–Ns]` low end
 * is never above it: the corpus floor (`earliestCooldownSecondsFor`) is a
 * quantile, and a unit whose own presses came sooner has been seen back
 * sooner. One reading for the loadout and its gate (scan5/t16). The `[RES]`
 * rows and the availability questions do not read it: they are a moment's
 * reading, and stay on the floor `cdMaybeAvailableAt` reads.
 *
 * `spent`: a press that started the cooldown — not a free press
 * (`freeRecast`), and not one timed at the latest it can have been
 * (`timedAtLatest`: a gap from it reads short). `ready`: every press that
 * proves the button back — those, and a hold that never went out
 * (`unreleased`), and a talent window's free recast where the user ruled
 * the loadout counts it (`kitRecast`: Strafing Run's Deep Breath, R182 —
 * the gap runs from the press that opened the window). A `timedAtLatest`
 * entry proves nothing either: it is an
 * aura with no cast row, and that aura can be another spell's doing
 * (codex 85-tk-L8-T316-1 #1: Divine Hymn puts Guardian Spirit on the
 * priest 2.4 s after the real press, T336). A multi-charge entry has no single return:
 * undefined. `untilSeconds` cuts the presses read (the round's end of play).
 */
export function ownShortestRecast(
  cd: Pick<IMajorCooldownInfo, "casts" | "charges">,
  untilSeconds = Number.POSITIVE_INFINITY,
): { gapSeconds: number; fromSeconds: number } | undefined {
  if ((cd.charges ?? 1) > 1) return undefined;
  const spent: number[] = [];
  const ready: number[] = [];
  for (const c of cd.casts ?? []) {
    if (c.timeSeconds > untilSeconds) continue;
    if (!c.freeRecast) {
      if (c.timedAtLatest) continue;
      spent.push(c.timeSeconds);
      ready.push(c.timeSeconds);
    } else if (c.unreleased || c.kitRecast) ready.push(c.timeSeconds);
  }
  spent.sort((x, y) => x - y);
  let best: { gapSeconds: number; fromSeconds: number } | undefined;
  for (const r of ready) {
    let from: number | undefined;
    for (const x of spent) if (x < r) from = x;
    if (from === undefined) continue;
    if (!best || r - from < best.gapSeconds)
      best = { gapSeconds: r - from, fromSeconds: from };
  }
  return best;
}

/**
 * Rendered-second slack shared by EVERY "is cooldown X available at instant
 * t" consumer: a cast up to this many seconds AFTER the queried instant counts
 * as already consumed, and a cooldown that comes back within this many seconds
 * after the instant counts as ready. The `[RES]` ledger (resourceSnapshot.ts)
 * has rendered this way since the 2026-07-15 RES-lag fix — a snapshot printed
 * under a [CD] line must show the state AFTER that line's cast — and the
 * prompt's rendered clock is whole seconds, so a claim and the ledger it sits
 * next to can only agree if both read casts through the same slack.
 *
 * GH #61 (2026-09-02): `cdAvailableAt` and `deathOutcomeAnalysis.isAvailableAt`
 * used a strict `<= t` while the ledger used `<= t + 0.5`, so a Blessing of
 * Protection pressed 0.3 s after a death rendered as "had Blessing of
 * Protection available, caster was free" one line above a `[RES]` that listed
 * it on `cd:` (3/309 prompts of the 12.1 eval corpus; hard-failure class
 * "cooldown ledger consistency"). One constant, three consumers.
 */
export const CD_INSTANT_SLACK_S = 0.5;

/**
 * The consumption side of every "is X available at t" predicate (user
 * ruling A45 = A, 2026-09-30; triage res-readiness F-C1): a press counts as
 * spent at t when it falls inside t's slack OR is RENDERED at or before t
 * (floor(press) ≤ t). A press in (s + slack, s + 1) used to be "not yet
 * spent" on the row anchored at s — the [RES] line printed under that very
 * press still called it ready (0068182d Alter Time at 14.514, row 0:14). The
 * return side keeps CD_INSTANT_SLACK_S. One rule for cdAvailableAt /
 * cdSecondsUntilReady / cdChargesReadyAt / cdMaybeAvailableAt, the [RES]
 * ledger (`resourceSnapshot.ts`), `lastCastBefore` and the death block's
 * `isAvailableAt`.
 */
export function pressSpentBy(pressSeconds: number, tSeconds: number): boolean {
  return (
    pressSeconds <= tSeconds + CD_INSTANT_SLACK_S ||
    Math.floor(pressSeconds) <= tSeconds
  );
}

/** `pressSpentBy`'s view of X at query t: a press spent only by the render
 *  rule (after t + slack, same rendered second) is read at t + slack, so the
 *  slack-based consumption below it counts it. Idempotent. */
export function gridConsumedView<
  T extends Pick<IMajorCooldownInfo, "casts"> &
    Partial<Pick<IMajorCooldownInfo, "sharedCasts" | "rateWindows">>,
>(cd: T, tSeconds: number): T {
  const at = tSeconds + CD_INSTANT_SLACK_S;
  const late = (c: ICooldownCast) =>
    c.timeSeconds > at && pressSpentBy(c.timeSeconds, tSeconds);
  if (!cd.casts.some(late) && !(cd.sharedCasts ?? []).some(late)) return cd;
  // a bonus charge in hand from the press itself is read from where the
  // press is (codex 85-tk-L6-T292-6 #1: 755e175d 1:03 read Frenzied
  // Regeneration `(3–36s)` with the bonus in hand after 63.725 s)
  // a free press anchored on an earlier one keeps that deadline (codex
  // 85-tk-L6-T292-7 #3: f281cc6f r4, 163.591 s read at 163.5 moved
  // 192.075 to 191.984 — `(≤28s)` at 2:43 for 29)
  const tau = cd.rateWindows?.length
    ? warpClock(cd.rateWindows).tau
    : (x: number) => x;
  const keepDeadline = (c: ICooldownCast) =>
    c.freeRecast === true &&
    c.freeRecastOf !== undefined &&
    c.cooldownSecondsOverride !== undefined
      ? {
          // an override of 0 is a recharge already done before the press
          // (codex 85-tk-L6-T292-8 #1: d90bd21f r4 Demonic Circle:
          // Teleport, back at 41.417 s, free press 60.782 s read on cooldown
          // on the 1:00 row)
          cooldownSecondsOverride:
            c.cooldownSecondsOverride > 0
              ? c.cooldownSecondsOverride + tau(c.timeSeconds) - tau(at)
              : 0,
        }
      : {};
  const clamp = (c: ICooldownCast): ICooldownCast =>
    late(c)
      ? {
          ...c,
          timeSeconds: at,
          ...keepDeadline(c),
          ...(c.bonusChargeHeld &&
          c.bonusChargeHeld.fromSeconds <= c.timeSeconds
            ? {
                bonusChargeHeld: {
                  ...c.bonusChargeHeld,
                  fromSeconds: at,
                },
              }
            : {}),
        }
      : c;
  return {
    ...cd,
    casts: cd.casts.map(clamp),
    ...(cd.sharedCasts ? { sharedCasts: cd.sharedCasts.map(clamp) } : {}),
  };
}

/**
 * Reaction window for every "X was ready and you did not press it" claim —
 * user ruling 2026-09-23 (GH #103, the #216/#253 hard failures): "if it came
 * back within a second, the healer may not even have had the GCD — even ready
 * it was too late; don't be that strict, ignore anything within 1 s (maybe
 * 1.5 s later, but start with 1)". A cooldown only counts as usable at t when
 * it was already ready at t − REACTION_WINDOW_S and was not pressed through
 * t's rendered instant.
 *
 * This is a feasibility gate on ACCUSATIONS, not a state change:
 * `cdAvailableAt` (and the `[RES]` ledger) still answer "is it off cooldown".
 * It also closes the ledger-consistency hard failure by construction: the
 * ledger renders the state at toRenderSecond(t) + CD_INSTANT_SLACK_S, which is
 * never earlier than t − REACTION_WINDOW_S, so every claim this admits the
 * ledger lists as ready. (#216: Ironbark back at 180.881 s, the death at
 * 180.852 s, both render 3:00 — the death line said available, the ledger cd.)
 */
export const REACTION_WINDOW_S = 1;

/** `cdAvailableAt` under the reaction window (REACTION_WINDOW_S): ready by
 * t − 1 s (the inner call evaluates at (t − 1.5) + CD_INSTANT_SLACK_S) and
 * not pressed through t's rendered instant. Charges: a charge was up at t − 1
 * and one is still up after every cast through t + slack. */
export function cdReadyInTimeAt(
  cd: Pick<
    IMajorCooldownInfo,
    | "casts"
    | "cooldownSeconds"
    | "neverUsed"
    | "charges"
    | "isProcOnly"
    | "rateWindows"
  >,
  tSeconds: number,
): boolean {
  return (
    cdAvailableAt(cd, tSeconds) &&
    cdAvailableAt(cd, tSeconds - REACTION_WINDOW_S - CD_INSTANT_SLACK_S)
  );
}

/** `cdReadyInTimeAt` beside the action stack's answer. */
export function cdReadinessInTime(
  cd: CdAvailabilityInput,
  tSeconds: number,
  ask?: StackAsk,
): Readiness {
  return both(
    cdReadiness(cd, tSeconds, ask),
    cdReadiness(cd, tSeconds - REACTION_WINDOW_S, { ...ask, exact: true }),
  );
}

/**
 * "Could this unit press `spellId` at `tSeconds`" for an ability that is NOT
 * on the major-cooldown ledger — the single predicate for ad hoc kit tools.
 * Consumers: cc-avoidable's `ccAvoidanceOptionsAt` (was the avoidance tool up
 * when the CC landed) and GH #77's peel options (could the attacker break the
 * suggested CC himself — Berserker Rage on a fear).
 *
 * True only when all three hold:
 *   - kit evidence: the unit cast the spell at least once in the match (a spec
 *     without the button is never credited with it);
 *   - a known cooldown: `effectiveCooldownSeconds`, run through the unit's own
 *     talents via `applyCdTalentModifiers` (regular, hero and PvP);
 *   - a charge in hand at t AND at t − REACTION_WINDOW_S (user ruling
 *     2026-09-23: a tool that came back within 1 s was not a real option),
 *     through the sequential-recharge simulation `chargesAvailableAt`.
 * `talents` absent (hand-built fixtures without a spec) → base values.
 *
 * With `combat` (every production caller since the cooldown mastery round,
 * 2026-10-20) the answer is the shared model's: the unit's entry from
 * `unitCooldownEntry` (press identification, per-press talent effects,
 * charges) under `cdReadyInTimeAt` — the same three conditions, read off the
 * one cooldown model every other reader uses. Without it (hand-built
 * fixtures) the cast list and `applyCdTalentModifiers` below.
 */
export function kitSpellReadyAt(
  unit: {
    spellCastEvents: Array<{
      spellId?: string;
      logLine: { event: string; timestamp: number };
    }>;
  },
  spellId: string,
  tSeconds: number,
  matchStartMs: number,
  talents: {
    talentedSpellIds: Set<string> | null;
    pvpTalentIds: Set<string>;
  } & NonNullable<Parameters<typeof applyCdModifiers>[5]>,
  combat?: AtomicArenaCombat,
  ask?: StackAsk,
  say: Say = STANDING,
): boolean {
  const baseCd = effectiveCooldownSeconds(spellId) ?? null;
  if (baseCd === null) return false; // unknown CD, don't guess
  if (combat) {
    const entry = unitCooldownEntry(unit as ICombatUnit, combat, spellId);
    // kit evidence: a press of it this round
    if (!entry || entry.isProcOnly || entry.casts.length === 0) return false;
    return say.ready(cdReadinessInTime(entry, tSeconds, ask));
  }
  const { cooldownSeconds, charges } = applyCdTalentModifiers(
    spellId,
    baseCd,
    spellEffectData[spellId]?.charges?.charges ?? 1,
    talents.talentedSpellIds,
    talents.pvpTalentIds,
    talents,
  );
  const castTimes = unit.spellCastEvents
    .filter(
      (e) =>
        e.spellId === spellId &&
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
    .map((e) => (e.logLine.timestamp - matchStartMs) / 1000);
  if (castTimes.length === 0) return false; // kit-evidence gate
  return (
    chargesAvailableAt(castTimes, cooldownSeconds, charges, tSeconds) > 0 &&
    chargesAvailableAt(
      castTimes,
      cooldownSeconds,
      charges,
      tSeconds - REACTION_WINDOW_S,
    ) > 0
  );
}

/**
 * For a given unit, return all class-tagged major cooldowns (>= 30s) with
 * cast times and idle availability windows derived from the combat log.
 */
/** PvP talent → the spell ids it replaces. Official data (DB2
 * PvpTalent.OverridesSpellID, generated by genPvpTalentReplaces, 17 pairs,
 * including same-name id bridges from classSpells such as 105421/115750 Blinding
 * Light). The first case (Searing Glare) was confirmed from a user log and
 * matches the official table; a corpus scan (pvpReplaceScan) found no
 * high-confidence replacement pair outside the official table. */
export const PVP_TALENT_REPLACES: Record<string, string[]> =
  PVP_TALENT_REPLACES_GENERATED;

/**
 * Canonical id for cooldown spells the roster/kit sources know under more
 * than one id (GH #99 item 1, 2026-09-16). Without this, `extractMajorCooldowns`
 * built one kit entry per id and every consumer rendered the spell twice:
 * the `<cooldowns>` loadout, the `[RES] rdy:` ledger and the `[YOU] [CD]`
 * timeline line (45/309 baseline prompts, all Holy Paladin). Measured on the
 * 17-log manifest-ab-newseason corpus before adding each row: Lay on Hands
 * casts as 471195 (32) and never as 633 (0); Holy Bulwark casts as 432459 (16)
 * while 432496 / 432607 are aura-only (0 casts, 38 / 271 SPELL_AURA_APPLIED).
 * Registered in `curatedIdRegistry.ts` (kind "mixed"); a cast under any alias
 * still counts as evidence for the one kit entry.
 */
/** The hand layer of `SPELL_CANONICAL_IDS` (the curated-id registry lists
 *  only this layer; the generated variants are datagen's). */
export const HAND_CANONICAL_IDS: Readonly<Record<string, string>> = {
  "633": "471195", // Lay on Hands: 633 is the pre-12.x id, 471195 the live cast id
  "432496": "432459", // Holy Bulwark: buff aura ID -> 432459 cast ID
  "432607": "432459", // Holy Bulwark: buff aura ID -> 432459 cast ID
  // Bladestorm (GH #106 follow-up, 2026-09-25): 227847 is the pre-talent id,
  // 446035 the one Unrelenting Onslaught swaps in (93 % of Arms rounds). Both
  // sat in the Warrior roster, so every Arms / Fury Bladestorm rendered twice
  // — 605 archive files: 1,188 loadout lines, 2,613 [RES] lines and 1,246
  // duplicated [YOU]/[TEAM] [CD] lines.
  "227847": "446035",
  // Blessing of Sacrifice (triage crisis-external F-A9, user ruling P-A9 = A,
  // 2026-10-01): 199448 is the id the Ultimate Sacrifice PvP talent swaps in
  // for 6940 — one button, one cooldown, one roster row. A 199448 press was
  // already read as 6940's by NAME (`isPressOfCooldown`'s variant-press
  // branch); the alias makes it an id fact, so no reader can grow a second
  // "Blessing of Sacrifice" entry or line.
  "199448": "6940",
  // Havoc Metamorphosis (F15 / fact1215 C6, 2026-10-16): the 191427 button
  // never logs a cast; a press shows as the leap landing 200166, 0.3–1 s
  // after the 162264 aura (`offensiveAuraOccurrences.ts`
  // METAMORPHOSIS_PRESS_CAST_IDS — 258 of 266 on 605 files; Demonic's 5 s
  // forms log no 200166). The enemy side read it that way since GH #119;
  // the friendly ledger had no row for it, so a Havoc DH's Metamorphosis had
  // no kit row, no [TEAM] / [YOU] [CD] line and no [RES] entry (26bfd4f3).
  "200166": "191427",
  // Heroic Leap (GH #159 / pipeline T359, 2026-11-29): the same shape — the
  // 6544 button carries the cooldown row but never logs a cast; a press logs
  // SPELL_CAST_SUCCESS 52174 (the leap's landing). Without the alias the
  // shared model had no Heroic Leap press at all (66 rounds of the 605:
  // 22 presses by 11 Warriors, 0 in their 6544 entries), so the gap-closer
  // reader on it would call every leap ready, and Time Spiral's Heroic Leap
  // row (375258 → 6544) never matched a press.
  "52174": "6544",
};

/**
 * F20 D23 (fact6, 2026-10-28): plus every DB2 override variant
 * (`OVERRIDE_VARIANTS_GENERATED`: an aura-332 button swap onto a spell that
 * draws on the same cooldown) — Predator's Wake 1259431 is the The Hunt
 * 1246167 button under Demonsurge (Category 2427, both 90 s); 1263fff6's two
 * presses were no The Hunt press anywhere. The hand rows win: a variant that
 * is already a hand key or target keeps the hand direction (Bladestorm
 * 446035 is the live id the hand table maps 227847 to), and a variant of a
 * hand alias resolves through it.
 */
export const SPELL_CANONICAL_IDS: Record<string, string> = (() => {
  const handTargets = new Set(Object.values(HAND_CANONICAL_IDS));
  const out: Record<string, string> = {};
  for (const [variant, overridden] of Object.entries({
    ...OVERRIDE_VARIANTS_GENERATED,
    // fact9 D27: a talent's same-cooldown button replacement
    ...TALENT_REPLACE_VARIANT_IDS,
  })) {
    if (variant in HAND_CANONICAL_IDS || handTargets.has(variant)) continue;
    const canon = HAND_CANONICAL_IDS[overridden] ?? overridden;
    if (canon !== variant) out[variant] = canon;
  }
  return { ...out, ...HAND_CANONICAL_IDS };
})();

/** The one id of the cooldown `spellId` presses. `logEpochMs` (the match
 * start, or the press's own timestamp) dates the reading: an override
 * variant that shared no cooldown with its button on that patch is its own
 * (`variantSharesCooldownAt` — Predator's Wake before 12.1.5, fact11 D22).
 * Undated = the current game. */
export function canonicalSpellId(
  spellId: string,
  logEpochMs?: LogInstant,
): string {
  if (!variantSharesCooldownAt(spellId, logEpochMs)) return spellId;
  return SPELL_CANONICAL_IDS[spellId] ?? spellId;
}

/** Empyreal Ward (paladin class talent): puts Lay on Hands 471195 in the
 * place of the talent's own 633 (DB2 SpellEffect aura 332, base points
 * 471195). */
const EMPYREAL_WARD_TALENT_ID = "387791";
const EMPYREAL_WARD_LAY_ON_HANDS_ID = "471195";

/** `SPELL_CANONICAL_IDS` the other way round, in its order. */
const ALIASES_OF: ReadonlyMap<string, readonly string[]> = (() => {
  const out = new Map<string, string[]>();
  for (const [alias, canon] of Object.entries(SPELL_CANONICAL_IDS))
    if (alias !== canon) out.set(canon, [...(out.get(canon) ?? []), alias]);
  return out;
})();

/** All known spell IDs representing the same ability (including itself),
 * dated as `canonicalSpellId`. */
export function spellAliasIds(
  spellId: string,
  logEpochMs?: LogInstant,
): string[] {
  const canon = canonicalSpellId(spellId, logEpochMs);
  return [
    canon,
    ...(ALIASES_OF.get(canon) ?? []).filter((alias) =>
      variantSharesCooldownAt(alias, logEpochMs),
    ),
  ];
}

// The aura-only activation tables live in data/auraActivation.ts (no
// imports: talentOwnership reads them, and cooldowns imports talentOwnership)
export {
  AURA_ACTIVATION_PROVES_BUTTON_IDS,
  AURA_IS_THE_PRESS_IDS,
  AURA_ONLY_ACTIVATION_IDS,
};

/**
 * **根本没有按键的能力** —— `AURA_ONLY_ACTIVATION_IDS` 上面那段注释里的「第 1 种」
 * (structurally cast-less),与「第 2 种」(平时是按键、某个天赋另给一条 proc 路径,
 * 如复仇之怒 / 升腾)必须分开:后者「你整局没按」是成立的指控,前者不是。
 *
 * 为什么单列成一张表:`AURA_ONLY_ACTIVATION_IDS` 只解决「怎么算它用过了」,它把两种
 * 形状混在一起;而这里要回答的是**另一个事实** ——「玩家有没有这个选择」。凡是
 * 「你当时本可以按它」形状的判断(cd-waste 的整局没交、cd-spent-idle 的空放、
 * cd-hoarded 的攥着不放、死亡处的还有墙没交、loadout 的 `[UNUSED]` 标记)都必须跳过
 * 它们 —— 指控**无法被满足**,这正是价值门规则第 3 条「当时做得到吗」的极端情形:
 * 不是难做到,是没有那个按钮。
 *
 * 实测(2026-08-23,S2 归档 120 文件):复苏烈焰在治疗视角被 cd-waste 指控 4 次、
 * cd-spent-idle 1 次、death-setup 2 次、death-unused-defensive 1 次,DPS 视角
 * cd-spent-idle 2 次、death-setup 2 次;两侧各有 44 行 prompt 提到它。而归档 400 个
 * 文件里它的 `SPELL_CAST_SUCCESS` 是 **0 次**(光环 374349 上身 347 次)—— 也就是说
 * 每一个持有它的玩家都会被指控,而且永远洗不掉。
 *
 * 用户 2026-08-23 裁定:「那个是被动技能,等于是一个保命的、类似冰箱的技能」。
 */
export const PROC_ONLY_ACTIVATION_IDS: ReadonlySet<string> = new Set([
  "374348", // 复苏烈焰 Renewing Blaze(唤魔师)—— 被动触发的保命 HoT,没有按键
]);

/** 这个能力有没有按键;`false` 表示玩家可以主动按它。 */
export function isProcOnlyActivation(spellId: string): boolean {
  return PROC_ONLY_ACTIVATION_IDS.has(spellId);
}

/**
 * Per-unit form: no button for THIS player — a spell-level proc-only id, or a
 * button a talent replaced by a passive (`isProcOnly`, set by
 * extractMajorCooldowns; GH #106 step 2, Radiant Glory). Every "had it ready /
 * never used it / spent it early" reader goes through this, not the id table.
 */
export function cdIsProcOnly(cd: {
  spellId: string;
  isProcOnly?: boolean;
}): boolean {
  return !!cd.isProcOnly || PROC_ONLY_ACTIVATION_IDS.has(cd.spellId);
}

/**
 * Does the kit line tag this ledger row `[UNUSED]` — a button the unit owns
 * (the row is in its ledger: talent, PvP talent, spec baseline or a cast) and
 * never spent this round? Not a row with no button (`[PASSIVE]`).
 *
 * One reading for the two places that say it (R08 b, user ruling 2026-10-11):
 * the loadout's tag (`buildPlayerLoadout`) and the kill-opportunity tier's
 * "wall in hand" (`wallsInHandAt`, killWindowTargetSelection.ts) — the kit
 * printed `Unending Resolve [180s, lasts 8s] [UNUSED]` for an enemy the same
 * prompt called `PRIME (no trinket, no 20-99% wall in hand)`.
 */
export function kitRowUnused(
  cd: Pick<IMajorCooldownInfo, "spellId" | "neverUsed"> &
    Partial<Pick<IMajorCooldownInfo, "isProcOnly" | "sharedCasts">>,
): boolean {
  return !cdIsProcOnly(cd) && cdNeverSpent(cd);
}

/**
 * Does a SPELL_CAST_SUCCESS under a same-named but DIFFERENT id count as
 * pressing the cooldown? Only when that id has a cooldown of its own (GH #106
 * step 2). Every real variant press does — Stampeding Roar's three forms
 * (120 s), the Hex variants (30 s), PvP Imprison (45 s), Ultimate Sacrifice's
 * Blessing of Sacrifice (120 s), Unrelenting Onslaught's Bladestorm (90 s) —
 * and every non-press does not: channel ticks (Divine Hymn 64844, 3,122 in
 * 605 files; Tranquility 157982), triggered sub-effects (The Hunt 370966,
 * Shield Charge 385954, Doom Winds 469270 — 2,167 procs against 27 presses),
 * the Stasis release 370564 and Radiant Glory's proc Avenging Wrath 454351.
 * The procs restarted a cooldown that was never pressed (Doom Winds' recast
 * floor −58 s → +0.5 s once they are gone); the ticks happened to fall
 * inside the 2 s merge in this corpus (no floor moved) but are not presses
 * either. An id the effect table does not know keeps the old behaviour
 * (counted).
 */
export function isVariantPress(spellId: string): boolean {
  if (!spellEffectData[spellId]) return true;
  return (effectiveCooldownSeconds(spellId) ?? 0) > 0;
}

/**
 * GH #106 step 2: how DB2 talent replacements (replace_spell rows in
 * CD_TALENT_MODIFIERS; a replacement that only lasts while a buff is up is
 * `isConditional` and ignored) change ONE unit's buttons.
 *
 * - `procOnly`: replaced by a passive with no cooldown of its own — the button
 *   is gone but the effect still fires. Radiant Glory turns Avenging Wrath into
 *   an 8 s proc off Wake of Ashes (324 Retribution players in 605 archive
 *   files, 1,406 procs logged as "Avenging Wrath" 454351, zero presses of
 *   31884). The procs stay in the ledger as activations (a Wake of Ashes AW
 *   still "enters" a healer-CC window) and the entry is proc-only for THIS
 *   unit — never "ready", never "unused". Dropping the entry instead (first
 *   try) turned 78 of 96 new missed-sync-window accusations into "your team
 *   entered nothing" while the Ret's proc AW was up.
 * - `pressedAs`: replaced by another pressable spell — its casts are this
 *   cooldown's presses (Ice Cold 414658 for Ice Block, a different English
 *   name the name match misses).
 *
 * Memoised per unit, like `playerTalentIdSets` it reads.
 */
/** The rows `talentReplacementsOf` reads, in the table's order: the table is
 * generated and never written to. */
const REPLACING_MODS: ReadonlyArray<
  readonly [spellId: string, mod: (typeof CD_TALENT_MODIFIERS)[string][number]]
> = Object.entries(CD_TALENT_MODIFIERS).flatMap(([spellId, mods]) =>
  mods
    .filter((m) => m.effect === "replace_spell" && !m.isConditional)
    .map((m) => [spellId, m] as const),
);
const talentReplacementsCache = epochWeakMap<
  ICombatUnit,
  { procOnly: ReadonlySet<string>; pressedAs: ReadonlyMap<string, string[]> }
>();
export function talentReplacementsOf(unit: ICombatUnit): {
  procOnly: ReadonlySet<string>;
  pressedAs: ReadonlyMap<string, string[]>;
} {
  const cached = talentReplacementsCache.get(unit);
  if (cached) return cached;
  const { talentedSpellIds, pvpTalentIds } = playerTalentIdSets(unit);
  const procOnly = new Set<string>();
  const pressedAs = new Map<string, string[]>();
  for (const [spellId, m] of REPLACING_MODS) {
    if (
      !talentedSpellIds?.has(m.talentSpellId) &&
      !pvpTalentIds.has(m.talentSpellId)
    )
      continue;
    const replacement = String(m.value);
    if ((effectiveCooldownSeconds(replacement) ?? 0) > 0)
      pressedAs.set(spellId, [...(pressedAs.get(spellId) ?? []), replacement]);
    else procOnly.add(spellId);
  }
  const result = { procOnly, pressedAs };
  talentReplacementsCache.set(unit, result);
  return result;
}

/**
 * T61 (user ruling R25, 2026-11-11): the spell a ledger row is for its
 * holder. A button a talent turned into another pressable spell
 * (`talentReplacementsOf(...).pressedAs`: Ice Block → Ice Cold 414658 under
 * 414659) is that spell — its name, its length, its mitigation row; the
 * ledger row and its cooldown stay the replaced button's. A DIFFERENT spell
 * by name only: a same-named replacement (Ultimate Sacrifice's Blessing of
 * Sacrifice 199448) keeps the row as it was — its own length is not this
 * ruling's (605: 29 kit lines would move).
 *
 * One reading for every place that names or classifies the row for its
 * holder (codex 85-tk-G-T61-2: the kit said `Ice Cold [UNUSED]` while the
 * kill tier asked the wall set about Ice Block and `[RES]` printed
 * `cd:Ice Block`): the kit line and `[RES]` rows (`buildPlayerLoadout`,
 * `friendlyResCds`), the unused kit rows the kill tier and the kill-window
 * span read (`unusedKitRows`), scan5/t16's name join.
 */
export function kitSpellIdOf(
  cd: Pick<IMajorCooldownInfo, "spellId" | "spellName" | "kitSpellId">,
  caster?: ICombatUnit,
): string {
  // a ledger row already knows (and its name is already the kit's, so the
  // name test below would read it as not replaced)
  if (cd.kitSpellId) return cd.kitSpellId;
  const as = caster
    ? talentReplacementsOf(caster).pressedAs.get(cd.spellId)
    : undefined;
  return as?.length === 1 &&
    getEnglishSpellName(as[0]!, cd.spellName) !== cd.spellName
    ? as[0]!
    : cd.spellId;
}

/** The listed button's English name — the row's own, or the replaced
 * button's when the row is named as the holder's kit (`kitSpellId`). For a
 * lookup keyed by the listed spell's name; text names the row by
 * `spellName`. (codex 85-tk-G-T61-2d #1: the CD reference table is keyed
 * "Ice Block" and lost its row for an Ice Cold holder — 1 reference → 0.) */
export function listedSpellNameOf(
  cd: Pick<IMajorCooldownInfo, "spellName" | "listedSpellName">,
): string {
  return cd.listedSpellName ?? cd.spellName;
}

/**
 * English name of a pressable replacement → the id of the row it is a press
 * of, over every such pair the model knows (`CD_TALENT_MODIFIERS`
 * `replace_spell`, the pairs `talentReplacementsOf(...).pressedAs` gives a
 * holder): "Ice Cold" → 45438. For a reader of rendered text that must find
 * the row a kit name stands for (the self-only defensive gate — codex
 * 85-tk-G-T61-2d #2: its name map had no "Ice Cold" and the claim went
 * unchecked). A same-named replacement needs no entry, and a name that
 * replaces more than one row has none.
 */
export function kitReplacementRowIdByName(): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const rowsOf = new Map<string, Set<string>>();
  for (const [spellId, mods] of Object.entries(CD_TALENT_MODIFIERS))
    for (const m of mods) {
      if (m.effect !== "replace_spell" || m.isConditional) continue;
      const replacement = String(m.value);
      if (!((effectiveCooldownSeconds(replacement) ?? 0) > 0)) continue;
      const listed = getEnglishSpellName(spellId, "");
      const name = getEnglishSpellName(replacement, "");
      if (!name || name === listed) continue;
      rowsOf.set(name, (rowsOf.get(name) ?? new Set()).add(spellId));
    }
  // a name several rows are replaced by stands for none of them: the text
  // carries the name only, and which row it was is not in it (T208 / GH
  // #218 10.11: "Incarnation: Chosen of Elune" is listed as the replacement
  // of four Incarnation rows and answered with the first, Tree of Life)
  for (const [name, rows] of rowsOf)
    if (rows.size === 1) out.set(name, [...rows][0]!);
  return out;
}

/** The name `kitSpellIdOf`'s spell prints under — the row's own when the
 * button is not replaced. */
export function kitSpellNameOf(
  cd: Pick<IMajorCooldownInfo, "spellId" | "spellName" | "kitSpellId">,
  caster?: ICombatUnit,
): string {
  const id = kitSpellIdOf(cd, caster);
  return id === cd.spellId
    ? cd.spellName
    : getEnglishSpellName(id, cd.spellName);
}

/**
 * `isPressOfCooldown` without its by-name branch: the row's id is the
 * cooldown's, its alias (`canonicalSpellId`, dated by the press) or a talent's
 * `pressedAs` replacement. A pet's press of its owner's save is read by id
 * alone (pipeline T549, batch check B291c-1, 605 352b7bd2 r6: a Marksmanship
 * hunter's own Master's Call 1241871 pressed 30.7 s after its pet's 53271 —
 * read as the owner's 272682 — so the pet's cooldown is not the hunter's
 * button, though both are named "Master's Call").
 */
export function isPressOfCooldownById(
  e: {
    spellId?: string | null;
    logLine: { event: string; timestamp?: number };
  },
  spellId: string,
  replacements: ReturnType<typeof talentReplacementsOf>,
  clock?: { logClockOffsetMs?: number | null },
): boolean {
  if (e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !e.spellId)
    return false;
  if (e.spellId === spellId) return true;
  const at =
    e.logLine.timestamp === undefined
      ? undefined
      : logInstantOf(clock, e.logLine.timestamp);
  // dated by the press itself (Predator's Wake before 12.1.5 is no press of
  // The Hunt — `variantSharesCooldownAt`, fact11 D22)
  if (canonicalSpellId(e.spellId, at) === canonicalSpellId(spellId, at))
    return true;
  return replacements.pressedAs.get(spellId)?.includes(e.spellId) ?? false;
}

/**
 * "Is this SPELL_CAST_SUCCESS a press of cooldown `spellId` (English name
 * `spellName`) for this unit" — the single predicate for the cooldown ledger
 * (`extractMajorCooldowns`) and deathOutcomeAnalysis' `isAvailableAt` (agy
 * review of GH #106 step 2: the two read the same fact through two paths, so
 * an Ice Cold mage was "on cooldown" in one and "died with Ice Block
 * available" in the other). Same id, same canonical id, a talent's pressable
 * replacement, or a same-named variant that is a real press
 * (`isVariantPress`) — the last also when the entry is proc-only for the
 * unit, whose procs are its only activations.
 */
export function isPressOfCooldown(
  e: {
    spellId?: string | null;
    /** `timestamp` dates the alias reading (`canonicalSpellId`); a row
     * without one reads the current game */
    logLine: { event: string; timestamp?: number };
  },
  spellId: string,
  spellName: string,
  replacements: ReturnType<typeof talentReplacementsOf>,
  /** the unit the row is of (or its match): its clock offset makes the
   * press's date the instant its line states (`logInstantOf`) */
  clock?: { logClockOffsetMs?: number | null },
): boolean {
  if (e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !e.spellId)
    return false;
  if (isPressOfCooldownById(e, spellId, replacements, clock)) return true;
  // A copy / tick / later stage of another press (`COPY_CAST_IDS`) is never a
  // press by its name: Champion's Spear's re-press 1271980 has a 6 s cooldown
  // of its own, which made it a "variant press" of the 90 s throw whenever it
  // came more than the ledger's 2 s merge after it. The ledger dropped the
  // other copy ids after this predicate; refusing them here gives its other
  // two readers (`isAvailableAt`, `castBarsOfCooldown`) the same answer.
  if (COPY_CAST_IDS.has(e.spellId)) return false;
  // Variant cast ids (form-specific Stampeding Roar, talent-modified Blessing
  // of Sacrifice / Oppressing Roar, …) log a different id with the same
  // English name. Exact-id matching stamped 15/1245 prompts' real casts
  // [UNUSED] and emitted bogus "available all match" windows (invariant sweep
  // I1, 2026-07-16).
  return (
    getEnglishSpellName(e.spellId, "") === spellName &&
    (isVariantPress(e.spellId) || replacements.procOnly.has(spellId))
  );
}

/**
 * Two DIFFERENT spells that draw on one DB2 charge pool
 * (`SHARED_CHARGE_CATEGORY`, SpellCategories.ChargeCategory — Blessing of
 * Protection / Blessing of Spellwarding, Holy Bulwark / Sacred Weapon,
 * Intervene / Interpose …): one cooldown with two buttons. The one relation
 * behind `spendsSharedChargeOf` (a press of one makes the other unavailable)
 * and the cd-waste row that names both as one cooldown (`cdWasteEvents`, X1).
 */
export function sharesChargePool(spellIdA: string, spellIdB: string): boolean {
  const pool = SHARED_CHARGE_CATEGORY[spellIdA];
  return (
    pool !== undefined &&
    canonicalSpellId(spellIdB) !== canonicalSpellId(spellIdA) &&
    SHARED_CHARGE_CATEGORY[spellIdB] === pool
  );
}

/**
 * T289: a spec for which a spell of a shared DB2 charge pool does NOT spend
 * the pool — `spec → the ids of the pool it leaves alone`. A Windwalker's
 * Rushing Wind Kick 467307 is Rising Sun Kick's button turned into another
 * spell for one press (talent 1250566: "After consuming Blackout Kick!,
 * Rising Sun Kick has a chance to become Rushing Wind Kick"; 1250566 effect
 * 0 a dummy 60, 1250554 an aura 332 override of the kick's class mask to
 * 467307). DB2 12.1.5 gives no reason for it: SpellCategories puts both ids
 * in charge category 1518 and nothing else. The exemption rests on the log
 * alone (scan5/t289, 605 | the 12.1.5 files): with the Rushing Wind Kick
 * read as a press of the pool, 356 | 381 presses of the kick came before
 * the model had it back after one, 243 | 268 of them within 2 s of it. For Mistweaver the same id replaces the kick outright
 * (T240) and spends the charge: not listed.
 * The reset happens at the replacement buff's application, through
 * the shared event-reduction mechanism (GH #234), and the
 * replacement press spends the buff. Registered in curatedIdRegistry.
 */
export const SHARED_CHARGE_NOT_SPENT_BY_SPEC: Readonly<
  Record<string, ReadonlySet<string>>
> = {
  "269": new Set(["107428", "467307"]), // Monk_Windwalker
};

/**
 * A press of ANOTHER spell that spends X's charge: both draw on one DB2
 * charge pool (`sharesChargePool`), unless the presser's spec leaves that
 * pool alone (`SHARED_CHARGE_NOT_SPENT_BY_SPEC`). Not a press OF X (the
 * ledger never lists
 * it as X's cast); it only makes X unavailable. Shared by the ledger's
 * availability (`extractMajorCooldowns` → `sharedCasts`) and the death-outcome
 * path (`deathOutcomeAnalysis.isAvailableAt`) — reliability round 2 W1e.
 */
export function spendsSharedChargeOf(
  e: { spellId?: string | null; logLine: { event: string } },
  spellId: string,
  /** the presser's spec (`CombatUnitSpec`); absent: the pool alone decides */
  presserSpec?: string,
): boolean {
  if (e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !e.spellId)
    return false;
  const exempt =
    presserSpec === undefined
      ? undefined
      : SHARED_CHARGE_NOT_SPENT_BY_SPEC[presserSpec];
  if (exempt?.has(spellId) && exempt.has(e.spellId)) return false;
  return sharesChargePool(spellId, e.spellId);
}

/**
 * Match-relative-second timestamps of every self-applied buff aura that
 * counts as an activation of `spellId`, per AURA_ONLY_ACTIVATION_IDS. Empty
 * when `spellId` has no registered aura-only mapping.
 *
 * Single source, consumed by BOTH sides of this package's other
 * "was this cooldown available" pairing (predicate-index.md: `cdAvailableAt`
 * — via `extractMajorCooldowns`' cast ledger below — and
 * `deathOutcomeAnalysis.ts`'s `isAvailableAt`, pinned equal by
 * `cooldownAvailabilityKernel.test.ts`). Before this export existed, a spell
 * added to AURA_ONLY_ACTIVATION_IDS would fix the cd ledger's `neverUsed`
 * flag (this file) while `isAvailableAt`'s `lastCastSeconds` — which reads
 * raw `spellCastEvents` directly, with no path through this file's ledger —
 * stayed blind to the exact same aura evidence: the CD ledger would
 * correctly show the spell on cooldown while a death-outcome "died with X
 * available" judgement kept reporting it available. That is precisely the
 * "same fact, two hand-rolled predicates" failure CLAUDE.md's shared-
 * predicate rule exists to prevent — factoring the aura lookup out here
 * (rather than requiring each call site to re-check
 * AURA_ONLY_ACTIVATION_IDS itself) makes it structurally impossible for a
 * future table entry to reach only one side.
 *
 * **Fallback-only (2026-08-14, Task A follow-up)**: returns `[]` whenever
 * `unit` has ANY real `SPELL_CAST_SUCCESS` for `spellId` anywhere in the
 * round — aura evidence is consulted ONLY for the zero-real-cast case this
 * table exists for (a proc-only build with no button press logged at all).
 * This was NOT the original behavior: `auraOnlyActivationSeconds` used to be
 * unconditionally additive (aura evidence folded in on top of cast evidence
 * regardless of whether casts existed), on the theory that adding an entry
 * could only ADD a missing activation, never fabricate one. That reasoning
 * broke for "conditionally cast-less" entries (Avenging Wrath, Ascendance —
 * see the table's doc comment): the SAME combat-log state-resync artifact
 * documented in cd-ledger-rot-batch2.md (a burst of unrelated already-active
 * buffs reapplying at one instant) can ALSO re-emit these ids' aura on a
 * unit that DOES have real casts elsewhere in the round — e.g. batch2's own
 * row 11 sample (match 047a0ae0, Miltonight-Korgath-US) bundles a stray
 * Avenging Wrath aura into an Aura Mastery resync burst. A corpus-wide
 * exposure scan (2026-08-14, units with >=1 real cast of 31884 or 114052,
 * scanning all 1319 of their self-applied aura events for that id) found
 * 27 aura events >2s from the nearest real cast AND with no plausible
 * trigger cast (Judgment for 31884, Riptide for 114052) within 10s before —
 * i.e. 27 latent spurious-extra-`casts`-entry risks under the old additive
 * semantics, none of which were part of the 11 confirmed genuine-proc hits
 * (those all had ZERO real casts, so this fallback change has no effect on
 * them). Fallback-only closes this off structurally: with a real cast
 * present, aura evidence is never consulted, so it can never fabricate an
 * extra "used" credit; with zero real casts, aura evidence is the only
 * signal there ever was, exactly the Renewing Blaze/Avenging-Wrath-proc/
 * Ascendance-proc case this table is for.
 */
/** One batch of rows: a buff its owner and the owner's pet get together is
 * logged in the same millisecond (47a03469 r0: 2:04.935 on both). */
export const PET_COPY_SAME_BATCH_MS = 5;

/**
 * T98 (fact13 D11, 47a03469 r0 2:04.935): the unit's own pet shares its
 * owner's buff — an aura on the pet that the owner got from itself in the
 * same batch (`PET_COPY_SAME_BATCH_MS`) is the owner's own copy, no press
 * out of sight (Exhilaration's 3 s Survival of the Fittest on the hunter and
 * its pet, no 264735 cast row in the round). "The same spell" is the
 * cooldown's id or a press variant of it (`isPressVariantOf`: Stampeding
 * Roar 77761 / 77764). One predicate for `effectEvidenceCastSeconds` and the
 * scan5/fact10 `unusedOwnAuraOnAlly` gate (batch review 80-PIPE-73-B70 #3).
 */
export function petSharesOwnersCopy(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  units: ReadonlyArray<Pick<ICombatUnit, "id" | "ownerId">>,
  spellId: string,
): (a: { destUnitId: string; logLine: { timestamp: number } }) => boolean {
  const petIds = new Set(
    units.filter((u) => u.ownerId === unit.id).map((u) => u.id),
  );
  if (petIds.size === 0) return () => false;
  const ownCopyMs = (unit.auraEvents ?? [])
    .filter(
      (a) =>
        (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
        !!a.spellId &&
        (a.spellId === spellId || isPressVariantOf(a.spellId, spellId)) &&
        a.srcUnitId === unit.id &&
        a.destUnitId === unit.id,
    )
    .map((a) => a.logLine.timestamp);
  return (a) =>
    petIds.has(a.destUnitId) &&
    ownCopyMs.some(
      (t) => Math.abs(t - a.logLine.timestamp) <= PET_COPY_SAME_BATCH_MS,
    );
}

/**
 * fact2 (2026-10-20): the presses a cooldown's own effect proves when the
 * round logs no cast row of it — the APPLIED rows of its effect auras
 * (the cast → effect table: DB2 names the aura after the cast, and the
 * corpus shows it after at least half the casts — `isControlCast`'s reading)
 * from the unit itself, one press per cooldown's length of them
 * (the first application of each stretch). Empty when nothing shows.
 */
export function effectEvidenceCastSeconds(
  unit: ICombatUnit,
  spellId: string,
  cooldownSeconds: number,
  combat: Pick<AtomicArenaCombat, "startTime" | "units">,
): number[] {
  // dated (`auraStandsForPressAt`): an aura that is no press on this log is
  // no effect evidence of one either — from 12.1.5 a Doom Winds 466772 with
  // no press row is a proc (fact11 D7 / D44; codex 20-F26-01 #1: the
  // fallback spent the button on it)
  const procOnThisLog = auraStandsForPressAt(
    spellId,
    logInstantOf(unit, combat.startTime),
  )
    ? []
    : (AURA_ONLY_ACTIVATION_IDS[spellId] ?? []);
  const effects = effectAurasOfCast(spellId).filter(
    (a) =>
      a !== spellId &&
      !procOnThisLog.includes(a) &&
      effectAuraViaName(spellId, a) &&
      (effectAuraHitShare(spellId, a) ?? 0) >= CONTROL_EFFECT_MIN_HIT_SHARE,
  );
  // …and the cooldown's own id — or a form variant's (`isPressVariantOf`)
  // — put on ANOTHER unit: Blind's aura is 2094, its cast's id (fact4 D25,
  // 3f433db1 0:21: a stealthed rogue's Blind landed on our healer with no
  // cast row, and the kit read `Blind [UNUSED]`). Not a control's only
  // (fact10 D19, 46eb2199 r0 0:03.256: a prowling Balance Druid's cat-form
  // Stampeding Roar 77764 on two allies, no cast row, the kit read
  // `Stampeding Roar [UNUSED]`). The unit's own copy stays out: a re-stated
  // buff on itself is `hiddenPressMs`' reading.
  const ownIdOnOthersOf = (id: string) =>
    id === spellId || isPressVariantOf(id, spellId);
  const units = Object.values(combat.units ?? {}) as ICombatUnit[];
  // the unit's own applications: a summon can cast the same spell itself
  // (a Rider of the Apocalypse's Anti-Magic Shell on its Death Knight is no
  // press of the Death Knight's)
  const sources = new Set([unit.id]);
  // a press of a variant that, on this log, is a cooldown of its own
  // (`ownCooldownVariantOf`) puts the overridden button's effect up as its
  // own: Predator's Wake before 12.1.5 lands as The Hunt's 1246168 0.2 s
  // later (fact11 605 preview, a70ff89c r2 0:29: `[YOU] [CD] The Hunt` and
  // The Hunt spent with no press of it). Inside the follow-up window the
  // press's impact row reads (`CAST_MISS_WINDOW_MS`).
  const ownVariantPressMs = (unit.spellCastEvents ?? [])
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!e.spellId &&
        ownCooldownVariantOf(
          e.spellId,
          logInstantOf(unit, e.logLine.timestamp),
        ) === spellId,
    )
    .map((e) => e.logLine.timestamp);
  const variantsEffect = (ms: number) =>
    ownVariantPressMs.some((t) => ms >= t && ms <= t + CAST_MISS_WINDOW_MS);
  // the unit's own pet shares its owner's copy (`petSharesOwnersCopy`); the
  // owner's copy stays `hiddenPressMs`' reading, as `[ENEMY DEF]` reads it
  // (`unseenPressed`)
  const petCopy = petSharesOwnersCopy(unit, units, spellId);
  const applied = units
    .flatMap((u) => u.auraEvents ?? [])
    .filter(
      (a) =>
        // (asked first: it turns most rows of the round away)
        sources.has(a.srcUnitId) &&
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        !!a.spellId &&
        (effects.includes(a.spellId) ||
          (ownIdOnOthersOf(a.spellId) &&
            a.destUnitId !== unit.id &&
            !petCopy(a))) &&
        a.logLine.timestamp >= combat.startTime &&
        !variantsEffect(a.logLine.timestamp) &&
        // a low-HP proc's own activation (`isProcOwnActivationAt`, the
        // hidden-press reading's predicate) spends no charge, its copies on
        // allies included: Defy Fate puts 404381 on the evoker as its marker
        // and on the allies near it 12-21 ms later (pipeline T572, GH
        // #250.11; 696cea08, four procs, each read as a press)
        !isProcOwnActivationAt(unit, spellId, a.logLine.timestamp),
    )
    .map((a) => a.logLine.timestamp)
    .sort((a, b) => a - b);
  // One press's applications span its effect's own length — the longest
  // official duration of the cast and its effect auras, +1 s — never more
  // than the cooldown (codex 20-F16-04 #1: grouped by the nominal 60 s, a
  // Holy Word: Chastise reduced by Holy Word casts and landed again at 40 s
  // read as one press and "certainly ready at 75 s"; Binding Shot's 10 s
  // ground effect, stunning more than once, stays one press)
  const spanS =
    Math.max(
      0,
      ...[spellId, ...effects].map(
        (id) => spellEffectData[id]?.durationSeconds ?? 0,
      ),
    ) + 1;
  const groupS = Math.min(Math.max(cooldownSeconds, 1), Math.max(spanS, 1));
  const out: number[] = [];
  let lastMs = -Infinity;
  for (const ms of applied) {
    if (ms - lastMs < groupS * 1000) continue;
    lastMs = ms;
    out.push((ms - combat.startTime) / 1000);
  }
  return out;
}

export function auraOnlyActivationSeconds(
  unit: ICombatUnit,
  spellId: string,
  matchStartMs: number,
  /** the round's end: a cast after it (the next Solo Shuffle round's
   * preparation) is no cast of this round (codex 20-F16-04 #2) */
  roundEndMs: number = Infinity,
): number[] {
  // dated (`auraOnlyActivationIdsAt`): from 12.1.5 a Doom Winds buff with
  // no press row is a proc, no press (fact11 D7 / D44)
  const auraIds = auraOnlyActivationIdsAt(
    spellId,
    logInstantOf(unit, matchStartMs),
  );
  if (!auraIds) return [];
  const hasRealCast = unit.spellCastEvents.some(
    (e) =>
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      e.spellId === spellId &&
      e.logLine.timestamp <= roundEndMs,
  );
  if (
    hasRealCast &&
    !auraIsThePressAt(spellId, logInstantOf(unit, matchStartMs))
  )
    return [];
  // An APPLIED while the same buff is still up (no REMOVED since the last
  // one, and that one within AURA_PRESS_EXTENSION_WINDOW_S) is the buff
  // being extended, not a press — cooldown mastery round 2026-10-20: Doom
  // Winds' +7 s re-application read as 4 impossible presses. The window
  // keeps a log that dropped a REMOVED from merging two real presses.
  const upSince = new Map<string, number>();
  const out: number[] = [];
  // a REMOVED and an APPLIED of one millisecond are the aura re-announced,
  // one run and one press (codex 85-tk-F-T77-1b #2: 30 s and 35 s both read)
  for (const a of dropAuraRebroadcasts(
    unit.auraEvents.filter((e) => !!e.spellId && auraIds.includes(e.spellId)),
  )) {
    if (
      !a.spellId ||
      !auraIds.includes(a.spellId) ||
      a.srcUnitId !== unit.id ||
      a.destUnitId !== unit.id
    )
      continue;
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED)
      upSince.delete(a.spellId);
    else if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      const since = upSince.get(a.spellId);
      if (
        (since === undefined ||
          a.timestamp - since > AURA_PRESS_EXTENSION_WINDOW_S * 1000) &&
        !isTalentProcRun(unit, a.spellId, a.timestamp)
      )
        out.push((a.timestamp - matchStartMs) / 1000);
      upSince.set(a.spellId, a.timestamp);
    }
  }
  // GH #139 item 2 (T24): a Feign Death leaves `UNIT_DIED … unconscious=1`
  // whether or not the hunter has Survival Tactics (`unconsciousRecords`,
  // `feignDeathUnconsciousMs` — the row `feignDeathInstantsMs` reads too);
  // without the PvP talent it is the only trace of the press. One feign, one
  // press: a row within FEIGN_DEATH_ROW_PAIR_MS of an aura-read one is it.
  if (spellId === FEIGN_DEATH_CAST_ID) {
    for (const ms of feignDeathUnconsciousMs(unit)) {
      if (ms > roundEndMs) continue;
      const t = (ms - matchStartMs) / 1000;
      if (out.some((x) => Math.abs(x - t) * 1000 <= FEIGN_DEATH_ROW_PAIR_MS))
        continue;
      out.push(t);
    }
    out.sort((a, b) => a - b);
  }
  return out;
}

/** …the same presses in log milliseconds. */
export const castlessPressesMs = (
  unit: ICombatUnit,
  spellId: string,
  startMs: number,
  endMs: number,
): number[] =>
  auraOnlyActivationSeconds(unit, spellId, startMs, endMs).map((seconds) =>
    Math.round(startMs + seconds * 1000),
  );

/**
 * Is the run of `auraId` that went up on `unit` at `appliedMs` a talent's
 * proc, by its length? Pipeline T77 (GH #124 item 9). Restoration's
 * Ascendance 114052 has two lengths (`buffFullDurationForCaster`, the
 * `replaceSeconds` row): Deeply Rooted Elements' proc runs 6 s (DB2 Spell
 * 378270: "Casting Riptide has a chance to activate Ascendance for 6.0 sec";
 * 1,614 of 1,667 cast-less runs exactly 6.0 s), a press its 15 s — and the
 * proc spends no cooldown (two procs 18 s apart, a press 81 s after one,
 * under 120 s). A run with no cast row is the proc when its length IS the
 * proc's — one, or procs back to back (12.0 s) — within
 * `AURA_PROC_LENGTH_SLACK_S`, and short of the press's. The 605 capture,
 * `auraOnlyActivationSeconds`' 437 Ascendance readings: 427 ran 6 s, 3 ran
 * 12.0 s, 7 have no REMOVED. Everything else stays a press — the careful
 * side (a proc read as a press spends a cooldown; a press read as a proc
 * calls it ready): a run the log never ends, one a press's length long, and
 * one cut at any other length (codex 85-tk-F-T77-1 #1: a press whose cast
 * row is lost, ended 4 s in by the holder's death, is no proof of a proc).
 * The run is the continuous one (`dropAuraRebroadcasts`): a REMOVED and an
 * APPLIED of one millisecond inside a press's 15 s are one run, not a 5 s
 * and a 10 s one (#3), and `appliedMs` may be any APPLIED of it. A run that
 * ends in its holder's death (`DEATH_AURA_CLEANUP_S`) is no proof either.
 */
export function isTalentProcRun(
  unit: ICombatUnit,
  auraId: string,
  appliedMs: number,
): boolean {
  const procS = buffFullDurationForCaster(auraId, unit, appliedMs);
  const pressS = buffFullDurationForCaster(auraId, unit, appliedMs, {
    pressed: true,
  });
  if (procS === undefined || pressS === undefined || procS >= pressS)
    return false;
  if (!(procS > AURA_PROC_LENGTH_SLACK_S * 2)) return false;
  const rows = dropAuraRebroadcasts(
    unit.auraEvents.filter(
      (a) =>
        a.spellId === auraId &&
        a.destUnitId === unit.id &&
        (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine.event === LogEvent.SPELL_AURA_REMOVED),
    ),
  );
  // the run `appliedMs` is in: its first APPLIED and its REMOVED, log order.
  // An APPLIED inside an open run is a duplicate of it, whenever it comes
  // (codex 85-tk-F-T77-1b #3).
  let from: number | undefined;
  let to: number | undefined;
  for (const a of rows) {
    if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      if (from !== undefined) continue;
      if (a.timestamp > appliedMs) break;
      from = a.timestamp;
    } else if (from !== undefined) {
      if (a.timestamp > appliedMs) {
        to = a.timestamp;
        break;
      }
      from = undefined;
    }
  }
  if (from === undefined || to === undefined) return false;
  // a run the holder's death ended says nothing by its length (1b #1: a
  // press with a lost cast row, dead 6.2 s in)
  const endMs = to;
  if (
    (unit.deathRecords ?? []).some(
      // the REMOVED is logged either side of the death record (1c #1)
      (d) => Math.abs(d.timestamp - endMs) <= DEATH_AURA_CLEANUP_S * 1000,
    )
  )
    return false;
  const runS = (to - from) / 1000;
  if (!(runS < pressS - AURA_PROC_LENGTH_SLACK_S)) return false;
  const procs = Math.round(runS / procS);
  return (
    procs >= 1 && Math.abs(runS - procs * procS) <= AURA_PROC_LENGTH_SLACK_S
  );
}

/** How close to the proc's own length (or a whole number of them), and how
 * far short of a press's, a cast-less run must end to be read as a talent's
 * proc (`isTalentProcRun`): a run ends within a few ms of its length. */
export const AURA_PROC_LENGTH_SLACK_S = 0.5;

/** Feign Death's cast id — its press is never logged as a SUCCESS. */
const FEIGN_DEATH_CAST_ID = "5384";
/** The Survival Tactics APPLIED and the `UNIT_DIED … unconscious=1` row of
 * one feign share their instant; a second of slack for log ordering. */
export const FEIGN_DEATH_ROW_PAIR_MS = 1000;

/** How long after an aura-evidenced press a second APPLIED of the same buff,
 * with no REMOVED between, is read as the buff extended (Doom Winds' +7 s)
 * rather than a new press. Every such buff lasts under 30 s. */
export const AURA_PRESS_EXTENSION_WINDOW_S = 30;

/** One `DATED_COOLDOWN_VALUES` number a cooldown was priced with
 * (`applyCdModifiers`' `onDatedRow`). */
export interface IDatedCooldownRowRead {
  talentSpellId: string;
  /** the holder spec whose `bySpec` number it is; absent → the entry's `value` */
  bySpec?: string;
  cutoverEpochMs: number;
  /** the side of the cutover the log's date reads (`logDatedAt`) */
  side: "before" | "since";
  /** the number priced (× rank for a `perRank` entry) */
  value: number;
}

/** Which side of a dated number's cutover `at` reads — `logDatedAt` itself,
 * asked with the two side names, so it cannot drift from the number read. */
function datedSideAt(
  dated: ILogDatedNumber,
  at: LogInstant,
): "before" | "since" {
  return logDatedAt<"before" | "since">(
    { ...dated, before: "before", since: "since" },
    at,
  );
}

/**
 * Applies a spellId's `CD_TALENT_MODIFIERS` entries to a base cooldown +
 * charge count, given which talentSpellIds the unit has (regular/hero talents
 * and PvP talents). Shared by `extractMajorCooldowns` below and by
 * `test/datagen/talentModifiers.test.ts`'s exhaustive invariant test — per
 * CLAUDE.md's shared-predicate rule, "cooldownSeconds after talent
 * modifiers" is one fact and must be computed by one function, not
 * re-derived in the test (fix-29a-review.md finding #2: an earlier version
 * of the invariant test reimplemented `base - totalReduce` in isolation,
 * which would have silently kept asserting against the *old*, wrong,
 * flat-only arithmetic even after this function grew percentage support).
 *
 * Combination order for `reduce_cd` (flat seconds) vs `reduce_cd_pct`
 * (percentage) mirrors real WoW's own SpellMod application order — verified
 * against TrinityCore's `Player::ApplySpellMod`/`GetSpellModValues`
 * (Player.cpp:22636-22860, upstream `TrinityCore/TrinityCore@master`): every
 * matching FLAT mod for an op is summed first, THEN every matching PCT mod's
 * multiplier is applied to that *sum* — `basevalue = (base + totalFlat) *
 * totalPctMultiplier`, not percent-of-base-then-subtract-flat. TrinityCore
 * stores the DB2 value with its sign (negative for a reduction) and computes
 * `1 + value/100`; the generator strips the sign (`Math.abs`, same
 * convention as flat `reduce_cd`) and stores the reduction magnitude, so here
 * the multiplier is `1 - value/100` per mod — every `reduce_cd_pct` entry
 * IS a reduction, mirroring `reduce_cd`'s existing "always subtractive"
 * convention. Multiple pct mods on the same spell multiply together, not add.
 */
// Pure form of `applyCdTalentModifiers` below, taking the modifiers array
// directly instead of looking it up from the production `CD_TALENT_MODIFIERS`
// table — this is what makes the stacking arithmetic unit-testable against a
// synthetic fixture (test/datagen/talentModifiers.test.ts) without mocking
// the generated JSON module. `applyCdTalentModifiers` is a thin wrapper
// around this so production still has exactly one call site for real spell
// ids, and there remains exactly ONE place doing the sum/multiply math —
// this function — for both production and tests to share (CLAUDE.md's
// shared-predicate rule: `genTalentModifiers.ts`'s `addModifier` therefore
// must NOT re-aggregate multiple same-(talentSpellId,effect) rows into one
// entry; it emits every distinct-value row and this function stacks them).
export function applyCdModifiers(
  modifiers: ICDModifier[] | undefined,
  baseCooldownSeconds: number,
  baseCharges: number,
  talentedSpellIds: Set<string> | null,
  pvpTalentIds: Set<string>,
  /** The player's spec (owns every `specIds` spec-passive modifier) and
   * talent ranks (scale the `PER_RANK_COOLDOWN_TALENTS` rows). Omitted →
   * neither applies, the pre-GH #106 behaviour. */
  owner?: {
    specId?: string;
    talentRanks?: ReadonlyMap<string, number> | null;
    /** When the match was played (`DATED_COOLDOWN_VALUES`); absent → the
     * current numbers. */
    logEpochMs?: LogInstant;
    /** class set → pieces worn (`classSetPiecesOf`), for the set bonuses
     * `applyCdTalentModifiers` turns into `setReduceSeconds`; absent → none */
    classSetPieces?: Readonly<Record<string, number>>;
    /** flat seconds the unit's set bonuses take off, summed with the talents'
     * flat rows before any % row (`setBonusReduceSecondsOf`) */
    setReduceSeconds?: number;
    /** Told each `DATED_COOLDOWN_VALUES` number this call priced the
     * cooldown with, and which side of its cutover the log's date read
     * (`unitDatedCooldownRowsOf`; pipeline T584). Changes nothing. */
    onDatedRow?: (row: IDatedCooldownRowRead) => void;
  },
): { cooldownSeconds: number; charges: number } {
  const specId = owner?.specId;
  const setReduce = owner?.setReduceSeconds ?? 0;
  if (!modifiers || (!talentedSpellIds && pvpTalentIds.size === 0 && !specId)) {
    return {
      cooldownSeconds: Math.max(0, baseCooldownSeconds - setReduce),
      charges: baseCharges,
    };
  }

  let charges = baseCharges;
  let flatReduceSeconds = setReduce;
  let pctMultiplier = 1;
  for (const mod of modifiers) {
    const owned = mod.specIds
      ? specPassiveOwned(mod.specIds, specId)
      : !!talentedSpellIds?.has(mod.talentSpellId) ||
        pvpTalentIds.has(mod.talentSpellId);
    if (!owned) continue;
    // a spec-gated talent row (Elemental Affinity: Fire's row for Frost
    // spells, Frost's for Fire spells) — unknown spec gets neither, the
    // longer cooldown
    if (mod.onlySpecIds && !(specId && mod.onlySpecIds.includes(specId)))
      continue;
    // The DB2 value at the held rank (TraitDefinitionEffectPoints), for this
    // spec when its passive rewrites the points (Holy's Sacrifice of the
    // Just: −15, not −60) — the generator's `valueBySpec` / `valueByRank`.
    // Unknown rank → rank 1, the smaller give-back.
    const heldRank = Math.max(
      1,
      owner?.talentRanks?.get(mod.talentSpellId) ?? 1,
    );
    const table =
      (specId !== undefined ? mod.valueBySpec?.[specId] : undefined) ??
      mod.valueByRank;
    const tabled = table?.length
      ? table[Math.min(heldRank, table.length) - 1]
      : undefined;
    // the number of the log's date for a value a hotfix changed
    // (`DATED_COOLDOWN_VALUES`: per spec, per rank, which row)
    const datedEntry = DATED_COOLDOWN_VALUES[mod.talentSpellId];
    const datedNumber =
      datedEntry?.effect === mod.effect
        ? ((specId !== undefined ? datedEntry.bySpec?.[specId] : undefined) ??
          datedEntry.value)
        : undefined;
    const dated =
      datedNumber === undefined
        ? undefined
        : logDatedNumberAt(
            datedNumber,
            owner?.logEpochMs ?? UNDATED_LOG_INSTANT,
          ) * (datedEntry!.perRank ? heldRank : 1);
    // told only where the dated number is the one priced (a ruled value
    // or an extra-charge row would not read it)
    const tellDated = (): void => {
      if (datedNumber === undefined || !owner?.onDatedRow) return;
      owner.onDatedRow({
        talentSpellId: mod.talentSpellId,
        bySpec:
          specId !== undefined && datedEntry!.bySpec?.[specId] !== undefined
            ? specId
            : undefined,
        cutoverEpochMs: datedNumber.cutoverEpochMs,
        side: datedSideAt(
          datedNumber,
          owner.logEpochMs ?? UNDATED_LOG_INSTANT,
        ),
        value: dated!,
      });
    };
    if (mod.effect === "extra_charge") {
      charges += tabled ?? mod.value;
    } else if (mod.effect === "reduce_cd") {
      // a user-ruled per-rank value replaces the DB2 row's number
      const ruled = RULED_COOLDOWN_VALUES[mod.talentSpellId]?.secondsPerRank;
      if (ruled === undefined) {
        const v = dated ?? tabled;
        if (v !== undefined) {
          tellDated();
          flatReduceSeconds += v;
          continue;
        }
      }
      // unknown rank → counted once, the value-once reading
      const rank = PER_RANK_COOLDOWN_TALENTS.has(mod.talentSpellId)
        ? heldRank
        : 1;
      flatReduceSeconds += (ruled ?? mod.value) * rank;
    } else if (mod.effect === "reduce_cd_pct") {
      tellDated();
      pctMultiplier *= 1 - (dated ?? tabled ?? mod.value) / 100;
    }
  }

  return {
    // Rounded to the millisecond: a % modifier leaves float noise ((60 + 30)
    // × 0.7 = 62.99999999999999) that the <cooldowns> loadout printed verbatim
    // (Retribution Divine Protection, 1,096 lines on 605 files, W1g).
    cooldownSeconds:
      Math.round(
        (baseCooldownSeconds - flatReduceSeconds) * pctMultiplier * 1000,
      ) / 1000,
    charges,
  };
}

/**
 * How many charges of an ability the player has in hand at `atSeconds`, given
 * every cast of it and the ability's per-charge recharge time.
 *
 * **Charges recharge SEQUENTIALLY, not in parallel** — WoW runs exactly one
 * recharge timer at a time, and it only restarts once the previous charge has
 * landed. A sliding-window count ("casts inside the last `recharge` seconds")
 * models parallel recharge and over-reports availability; cross-AI review
 * (agy, 2026-08-18) caught this with a concrete case: 2 charges / 20s, casts
 * at 0, 5 and 20 leaves ZERO charges at t=35 (t=0 spends one and starts the
 * timer; t=5 spends the second; the timer completes at t=20 and that charge
 * is spent immediately, so the next one is not back until t=40), while the
 * window (15, 35] sees only one cast and would wrongly answer "available".
 *
 * The cast list is ground truth: if a cast appears while this model believes
 * the player had nothing left (an unmodelled reset/talent), the cast is still
 * consumed and the timer re-anchored to it, so the model self-corrects
 * forward instead of drifting further out of sync.
 *
 * `maxCharges <= 1` reduces exactly to `cdAvailableAt`'s "last cast +
 * cooldown <= t", boundary included — pinned by
 * `packages/analysis/test/chargeAvailability.test.ts`.
 */
export function chargesAvailableAt(
  castSeconds: readonly number[],
  rechargeSeconds: number,
  maxCharges: number,
  atSeconds: number,
  effects?: IChargeEffects,
): number {
  return chargeStateAt(
    castSeconds,
    rechargeSeconds,
    maxCharges,
    atSeconds,
    effects,
  ).charges;
}

/** Per-press effects a charge simulation can carry (cooldown mastery
 * round 2026-10-20): event give-backs that pull the recharging charge in,
 * and Control of the Dream's credit for the time spent at full charges. */
export interface IChargeEffects {
  /** a trigger at `atSeconds` takes `seconds` off the charge recharging
   * then (none recharging → nothing) */
  reductions?: ReadonlyArray<{
    atSeconds: number;
    seconds: number;
    /** `seconds: Infinity` gives back one charge, the running recharge
     * kept, not every charge */
    oneCharge?: true;
    /** when the press of this spell that earned it happened
     * (`IEventTrigger.earnedAtMs` of a trigger whose `earnedByCastIds`
     * name the spell): a view that leaves a press out leaves out what that
     * press earned (`cooldownViewBefore`). Absent on what anything else
     * earned */
    earnedAtSeconds?: number;
    /** Extra work earned continuously over [rateFromSeconds, atSeconds].
     * The producer splits stacked rates into disjoint segments and clips
     * them to the visible prefix. Never treat an unseen end as a receipt. */
    rateFromSeconds?: number;
    /** Receipt proven later in log order than its own same-time spend.
     * Ordinary credits and resets still precede that spend. */
    afterSpend?: true;
  }>;
  /** the time spent at full charges before a press, up to this cap, comes
   * off the recharge that press starts (a round starts full) */
  idleCapSeconds?: number;
}

export interface ChargeEvent {
  kind: "recharge" | "spend" | "reanchor" | "reset" | "refund" | "reduce" | "full";
  atSeconds: number;
  charges: number;
  nextSeconds: number | null;
  /** The timer contradicted by a modeled spend with zero charges. */
  priorDueSeconds?: number;
  reductionSeconds?: number;
}

/**
 * The one sequential-recharge simulation (one timer; a press with nothing in
 * hand is the log's proof a charge existed and re-anchors the timer) up to
 * `untilSeconds`: the charges in hand, when the next lands, and the flips
 * between "a charge in hand" and "nothing in hand". `chargeStateAt` and
 * `chargeAvailabilityTransitions` are its two readings.
 */
function simulateCharges(
  castSeconds: readonly number[],
  rechargeSeconds: number,
  maxCharges: number,
  untilSeconds: number,
  effects?: IChargeEffects,
  history?: ChargeEvent[],
): {
  charges: number;
  nextRecharge: number;
  flips: Array<{ atSeconds: number; available: boolean }>;
} {
  const cap = Math.max(1, Math.floor(maxCharges));
  const flips: Array<{ atSeconds: number; available: boolean }> = [];
  if (!(rechargeSeconds > 0))
    return { charges: cap, nextRecharge: Number.POSITIVE_INFINITY, flips };
  const casts = [...castSeconds]
    .filter((t) => t <= untilSeconds)
    .sort((a, b) => a - b);
  const effectsByTime = [...(effects?.reductions ?? [])]
    .filter((r) => r.atSeconds <= untilSeconds)
    .sort((a, b) => a.atSeconds - b.atSeconds || Number(!!a.afterSpend) - Number(!!b.afterSpend));
  const reductions = effectsByTime.filter(r => r.rateFromSeconds === undefined);
  const rates = effectsByTime.flatMap(r => r.rateFromSeconds === undefined ? [] :
    [{ from: r.rateFromSeconds, to: r.atSeconds, bonus: r.seconds }]);
  // Overlap must be composed upstream, never applied twice.
  if (rates.some(({ from, to, bonus }, i) =>
    !Number.isFinite(from) || !(from < to) || !(bonus > 0) || !Number.isFinite(bonus) ||
    (i > 0 && from < rates[i - 1]!.to))) rates.length = 0;
  const idleCap = effects?.idleCapSeconds ?? 0;
  let charges = cap;
  let nextRecharge = Number.POSITIVE_INFINITY;
  // full since (the round starts full — the preparation phase counts)
  let fullSince = Number.NEGATIVE_INFINITY;
  const record = history && ((kind: ChargeEvent["kind"], atSeconds: number,
    extra?: Partial<Pick<ChargeEvent, "priorDueSeconds" | "reductionSeconds" | "nextSeconds">>) => {
    history.push({ kind, atSeconds, charges,
      nextSeconds: Number.isFinite(nextRecharge) ? nextRecharge : null, ...extra });
  });
  // Work is measured in ordinary seconds. A charge can cross zero
  // *inside* a speed segment. Preserve that wall-clock instant even
  // when the next spend, reset or inspection is much later.
  // Remove only arithmetic noise around the millisecond grid. The
  // deadline must not depend on the query horizon: a timeline through
  // 200s and a point query at 112s must agree about 94.00000000000001+18.
  const deadline = (t: number) => {
    const ms = Math.round(t * 1000) / 1000;
    return Math.abs(ms - t) <= 4 * Number.EPSILON * Math.abs(t) ? ms : t;
  };
  const advance = (to: number, from = to, bonus = 0): void => {
    const speed = bonus ? 1 + bonus / (to - from) : 1;
    while (charges < cap) {
      const due = deadline(bonus ? from + (nextRecharge - from) / speed : nextRecharge);
      if (due > to) break;
      if (charges === 0)
        flips.push({ atSeconds: due, available: true });
      charges++;
      if (charges < cap) nextRecharge += rechargeSeconds;
      else {
        fullSince = due;
        nextRecharge = Number.POSITIVE_INFINITY;
      }
      record?.("recharge", due, bonus && charges < cap ? { nextSeconds: due + rechargeSeconds } : undefined);
    }
    if (bonus && charges < cap) {
      nextRecharge -= bonus;
      record?.("reduce", to, { reductionSeconds: bonus });
    }
  };
  let segment = 0;
  const advanceTo = (t: number): void => {
    while (segment < rates.length) {
      const r = rates[segment]!;
      if (t <= r.from) break;
      advance(r.from);
      if (t < r.to) {
        const earned = r.bonus * ((t - r.from) / (r.to - r.from));
        advance(t, r.from, earned);
        r.from = t;
        r.bonus -= earned;
        return;
      }
      advance(r.to, r.from, r.bonus);
      segment++;
    }
    advance(t);
  };
  let ri = 0;
  const reduceTo = (t: number, beforeSpend = false): void => {
    while (ri < reductions.length && reductions[ri]!.atSeconds <= t) {
      const r = reductions[ri]!;
      if (beforeSpend && r.atSeconds === t && r.afterSpend) break;
      ri++;
      advanceTo(r.atSeconds);
      if (charges >= cap) {
        record?.("full", r.atSeconds);
        continue;
      }
      if (r.seconds === Number.POSITIVE_INFINITY && r.oneCharge) {
        // one charge back; the recharge under way keeps its progress
        if (charges === 0)
          flips.push({ atSeconds: r.atSeconds, available: true });
        charges++;
        if (charges >= cap) {
          fullSince = r.atSeconds;
          nextRecharge = Number.POSITIVE_INFINITY;
        }
        record?.("refund", r.atSeconds);
        continue;
      }
      if (r.seconds === Number.POSITIVE_INFINITY) {
        // a reset: every charge back at once
        if (charges === 0)
          flips.push({ atSeconds: r.atSeconds, available: true });
        charges = cap;
        fullSince = r.atSeconds;
        nextRecharge = Number.POSITIVE_INFINITY;
        record?.("reset", r.atSeconds);
        continue;
      }
      // A give-back larger than what is left on the charge recharging now
      // carries into the next one (GH #176: Holy Word: Serenity under
      // Serendipity, 501 presses the model called impossible on 605 files →
      // 8 with the carry; dropped, the spill was lost whenever two give-backs
      // landed close to a recharge). Only at full charges is it lost.
      let left = r.seconds;
      while (left > 0 && charges < cap) {
        const remaining = nextRecharge - r.atSeconds;
        const reduced = deadline(nextRecharge - left);
        if (reduced > r.atSeconds) {
          nextRecharge = reduced;
          break;
        }
        left -= remaining;
        if (charges === 0)
          flips.push({ atSeconds: r.atSeconds, available: true });
        charges++;
        if (charges < cap) nextRecharge = r.atSeconds + rechargeSeconds;
        else {
          fullSince = r.atSeconds;
          nextRecharge = Number.POSITIVE_INFINITY;
        }
      }
      record?.("reduce", r.atSeconds, { reductionSeconds: r.seconds });
    }
  };
  for (const c of casts) {
    reduceTo(c, true);
    advanceTo(c);
    if (charges > 0) {
      const wasFull = charges === cap;
      charges--;
      if (charges === 0) flips.push({ atSeconds: c, available: false });
      // A timer already running is NOT restarted by spending another charge.
      if (charges < cap && nextRecharge === Number.POSITIVE_INFINITY) {
        const credit = wasFull
          ? Math.min(idleCap, Math.max(0, c - fullSince))
          : 0;
        nextRecharge = c + rechargeSeconds - credit;
      }
      record?.("spend", c);
    } else {
      // The log says it was cast with nothing in hand by our reckoning — an
      // unmodelled reset/talent. Trust the log: a charge demonstrably existed
      // and was spent at `c`, so re-anchor the timer there rather than keep
      // running one we now know is wrong.
      const priorDueSeconds = nextRecharge;
      nextRecharge = c + rechargeSeconds;
      record?.("reanchor", c, { priorDueSeconds });
    }
  }
  reduceTo(untilSeconds);
  advanceTo(untilSeconds);
  return { charges, nextRecharge, flips };
}

/** The same simulation with an event journal, for offline reconciliation. */
export function chargeHistoryAt(
  castSeconds: readonly number[],
  rechargeSeconds: number,
  maxCharges: number,
  untilSeconds: number,
  effects?: IChargeEffects,
) {
  const history: ChargeEvent[] = [];
  const model = simulateCharges(castSeconds, rechargeSeconds, maxCharges, untilSeconds, effects, history);
  return { ...model, history };
}

/** `chargesAvailableAt`'s simulation, also returning when the next charge
 *  lands (+∞ at full charges) — GH #106 step 3's "seconds until ready". */
export function chargeStateAt(
  castSeconds: readonly number[],
  rechargeSeconds: number,
  maxCharges: number,
  atSeconds: number,
  effects?: IChargeEffects,
): { charges: number; nextRecharge: number } {
  const { charges, nextRecharge } = simulateCharges(
    castSeconds,
    rechargeSeconds,
    maxCharges,
    atSeconds,
    effects,
  );
  return { charges, nextRecharge };
}

/**
 * When an ability flips between "a charge in hand" and "nothing in hand", up
 * to `untilSeconds` — the same sequential-recharge rules as `chargeStateAt`
 * (one timer; a press with nothing in hand is the log's proof a charge existed
 * and re-anchors the timer), as a timeline. For consumers that walk events
 * (enemy vulnerability windows) or ask "available since when" (healer
 * avoidance idle time) instead of sampling one instant; pinned against
 * `chargesAvailableAt` in chargeAvailability.test.ts. `available: false`
 * lands on the press that spends the last charge; `true` on the recharge
 * that ends a zero stretch. Starts full (no entry at 0).
 */
export function chargeAvailabilityTransitions(
  castSeconds: readonly number[],
  rechargeSeconds: number,
  maxCharges: number,
  untilSeconds: number,
  effects?: IChargeEffects,
): Array<{ atSeconds: number; available: boolean }> {
  return simulateCharges(
    castSeconds,
    rechargeSeconds,
    maxCharges,
    untilSeconds,
    effects,
  ).flips;
}

/**
 * The two talent-id sets `applyCdTalentModifiers` needs for a unit: regular /
 * hero talents (null when COMBATANT_INFO carries no talent blob — "unknown",
 * NOT "took none") and PvP talents.
 *
 * Extracted 2026-08-18 (CLAUDE.md shared-predicate rule): "which talents does
 * this player have, for cooldown purposes" is one fact, and it was previously
 * inlined inside `extractMajorCooldowns` only — so `ccAvoidanceOptionsAt`
 * (candidateFindings.ts), the other consumer of a spell's cooldown, had no way
 * to reach it and silently used raw base cooldowns instead. One derivation,
 * both call sites.
 *
 * **Memoised per unit, and it has to be.** `extractMajorCooldowns` calls this
 * once per unit, but the two consumers added on 2026-08-18 call it inside
 * loops — `ccAvoidanceOptionsAt` once per CC event, `getDefensiveStateAtTime`
 * once per (enemy × offensive window) — and each uncached call walks the
 * unit's whole talent list building a fresh Map plus two Sets. That path is
 * live in the desktop renderer (report → burstLedger →
 * analyzeKillWindowTargetSelection), and CI's first-paint budget started
 * failing on both commits that introduced those loops (the parent commit's
 * two samples were 4722/5154ms; d5a66dce's were 5226/5349ms, i.e. both above
 * either parent sample, and a same-SHA rerun failed too rather than
 * regressing to the mean).
 *
 * Keyed by the unit object in a WeakMap, so entries die with the match. The
 * returned object is SHARED — callers read it (`.has`) and must never mutate
 * the sets.
 */
interface IPlayerTalentIdSets {
  talentedSpellIds: Set<string> | null;
  /** Buttons the unit's talents grant through an entry that carries ANOTHER
   * id (`getPlayerTalentGrantedButtonIds`: Fortifying Brew 115203 for a
   * holder of entry 388917) — ids `talentedSpellIds` never holds. Empty when
   * the talents are unknown. Asked by the ledger's ownership rule
   * (`extractMajorCooldowns` → `talentsGrantButton`). */
  grantedButtonIds: ReadonlySet<string>;
  pvpTalentIds: Set<string>;
  /** spec passives own their `specIds` modifiers (GH #106) */
  specId: string | undefined;
  /** COMBATANT_INFO ranks, for `PER_RANK_COOLDOWN_TALENTS` (GH #106) */
  talentRanks: ReadonlyMap<string, number> | null;
  /** The unit's first logged event — the date `DATED_COOLDOWN_VALUES` is
   * asked with; NaN for a unit with none (→ the current numbers). */
  logEpochMs: LogInstant;
  /** class set → pieces worn (COMBATANT_INFO gear), for the cooldown set
   * bonuses (`SET_BONUS_COOLDOWN_ROWS`, GH #175) */
  classSetPieces: Readonly<Record<string, number>>;
}
const talentIdSetsCache = epochWeakMap<ICombatUnit, IPlayerTalentIdSets>();
const setsOfInfo = epochWeakMap<
  object,
  Map<string, IPlayerTalentIdSets>
>();

export function playerTalentIdSets(unit: ICombatUnit): IPlayerTalentIdSets {
  const cached = talentIdSetsCache.get(unit);
  if (cached !== undefined) return cached;
  // A round that is read again has units of its own and the players' one
  // COMBATANT_INFO: everything the sets are read off
  // is in the key, as it reads now, and nothing is kept before the talent tables
  // are in.
  const { info } = unit;
  const key = [
    unit.spec,
    // (all of it: whatever a reading takes, the key has)
    JSON.stringify(info),
    JSON.stringify(unitLogInstant(unit)),
  ].join("|");
  let byKey = info && setsOfInfo.get(info);
  const known = byKey?.get(key);
  const result = known ?? readPlayerTalentIdSets(unit);
  if (info && !known && result.talentedSpellIds) {
    if (!byKey) setsOfInfo.set(info, (byKey = new Map()));
    byKey.set(key, result);
  }
  talentIdSetsCache.set(unit, result);
  return result;
}

function readPlayerTalentIdSets(unit: ICombatUnit): IPlayerTalentIdSets {
  const specIdNum = parseInt(unit.spec, 10);
  const talentedSpellInfo = talentsOf(unit)
    ? getPlayerTalentedSpellInfo(specIdNum, talentsOf(unit)!)
    : null;
  return {
    talentedSpellIds: talentedSpellInfo
      ? new Set(talentedSpellInfo.keys())
      : null,
    grantedButtonIds:
      (talentedSpellInfo && talentsOf(unit)
        ? getPlayerTalentGrantedButtonIds(specIdNum, talentsOf(unit)!)
        : null) ?? new Set<string>(),
    // PvP talents selected by this player (spell IDs). Available when
    // COMBATANT_INFO is present.
    pvpTalentIds: new Set<string>(unit.info?.pvpTalents ?? []),
    specId: Number.isFinite(specIdNum) && specIdNum > 0 ? unit.spec : undefined,
    talentRanks: talentsOf(unit)
      ? getPlayerTalentRanks(specIdNum, talentsOf(unit)!)
      : null,
    logEpochMs: unitLogInstant(unit),
    classSetPieces: classSetPiecesOf(unit),
  };
}

/** The flat seconds the owner's set bonuses take off `spellId`
 * (`SET_BONUS_COOLDOWN_ROWS`): the bonus's spec, and its pieces in
 * `owner.classSetPieces`. */
export function setBonusReduceSecondsOf(
  spellId: string,
  owner: Parameters<typeof applyCdModifiers>[5],
): number {
  return setBonusCooldownReduction(
    spellId,
    owner?.specId,
    (id) => owner?.classSetPieces?.[id] ?? 0,
  );
}

export function applyCdTalentModifiers(
  spellId: string,
  baseCooldownSeconds: number,
  baseCharges: number,
  talentedSpellIds: Set<string> | null,
  pvpTalentIds: Set<string>,
  owner?: Parameters<typeof applyCdModifiers>[5],
): { cooldownSeconds: number; charges: number } {
  // GH #175: the unit's class set bonuses on this spell, a flat row like a
  // talent's (owner.classSetPieces — `playerTalentIdSets` carries them)
  const setReduce = setBonusReduceSecondsOf(spellId, owner);
  if (setReduce > 0) owner = { ...owner, setReduceSeconds: setReduce };
  // BACKLOG #45: a corpus cooldown patch whose number already contains the
  // talents (The Hunt 60 s) must not have the DB2 talent rows stacked on top.
  const patch = CORPUS_COOLDOWN_PATCHES[spellId];
  if (patch?.talentsIncluded)
    return applyCdModifiers(
      (CD_TALENT_MODIFIERS[spellId] ?? []).filter(
        (m) => m.effect === "extra_charge",
      ),
      baseCooldownSeconds,
      baseCharges,
      talentedSpellIds,
      pvpTalentIds,
      owner,
    );
  return applyCdModifiers(
    CD_TALENT_MODIFIERS[spellId],
    baseCooldownSeconds,
    baseCharges,
    talentedSpellIds,
    pvpTalentIds,
    owner,
  );
}

/**
 * Static capacity and per-charge recharge of a category that starts at zero
 * in DB2. The logged loadout must resolve and own a passive positive grant
 * for that exact category. A spell in the category can still need a separate
 * grant to use the button (e.g. Stormstream Totem), and spending, haste,
 * resets and temporary reductions require their own event model. The legacy
 * cooldown path has no category base for these spells and can return a
 * nonpositive value after reductions. It is kept separate until the event
 * model can account for their spends.
 */
export function unitStaticConditionalRechargeOf(
  unit: ICombatUnit,
  spellId: string,
):
  | { categoryId: string; maxCharges: number; rechargeSeconds: number }
  | undefined {
  const category = conditionalChargeCategoryOf(spellId);
  if (!category?.grantSourceRowIds.length) return undefined;
  // A talent can carry rows for different specs' equivalent buttons.
  // Thrill Seeking has both a Shadowstep row and an Outlaw Grappling Hook row.
  const eligibleSpecs = SPEC_EXCLUSIVE_SPELLS[spellId];
  if (eligibleSpecs && !eligibleSpecs.includes(unit.spec)) return undefined;
  const talents = talentsOf(unit);
  const spec = Number(unit.spec);
  if (!talents || !hasValidTalentPurchases(spec, talents)) return undefined;

  const modifiers = CD_TALENT_MODIFIERS[spellId]?.filter((mod) => {
    if (mod.isConditional || mod.effect === "replace_spell") return false;
    return (
      mod.effect !== "extra_charge" ||
      (mod.sourceRowId !== undefined &&
        category.grantSourceRowIds.includes(mod.sourceRowId))
    );
  });
  // A caller may already have used the legacy cache before talent data
  // loaded. Read the now-resolved loadout without altering that reader.
  const talentSets = readPlayerTalentIdSets(unit);
  const pvpPool = PVP_TALENT_POOL_GENERATED[unit.spec];
  for (const mod of modifiers ?? []) {
    if (
      mod.specIds ||
      (mod.onlySpecIds && !mod.onlySpecIds.includes(unit.spec))
    )
      continue;
    if (
      !unit.info?.pvpTalents &&
      pvpPool &&
      (pvpPool[mod.talentSpellId] !== undefined ||
        Object.values(pvpPool).includes(mod.talentSpellId))
    )
      return undefined;
  }

  const { charges, cooldownSeconds } = applyCdModifiers(
    modifiers,
    category.rechargeSeconds,
    category.baseCharges,
    talentSets.talentedSpellIds,
    talentSets.pvpTalentIds,
    {
      ...talentSets,
      setReduceSeconds: setBonusReduceSecondsOf(spellId, talentSets),
    },
  );
  if (charges <= 0 || !Number.isFinite(cooldownSeconds) || cooldownSeconds <= 0)
    return undefined;
  return {
    categoryId: category.categoryId,
    maxCharges: charges,
    rechargeSeconds: cooldownSeconds,
  };
}

/** `unitCooldownOf`'s talent arithmetic (`applyCdTalentModifiers` with the
 * unit's talent sets), before its haste step; `onDatedRow` as in
 * `applyCdModifiers`. Undefined when DB2 has no row. */
function unitTalentResolvedCooldown(
  unit: ICombatUnit,
  spellId: string,
  onDatedRow?: (row: IDatedCooldownRowRead) => void,
): { cooldownSeconds: number; charges: number } | undefined {
  const effectData = spellEffectData[spellId];
  if (!effectData) return undefined;
  const talentSets = playerTalentIdSets(unit);
  return applyCdTalentModifiers(
    spellId,
    effectiveCooldownSeconds(spellId) ?? formCooldownSeconds(spellId) ?? 0,
    effectData.charges?.charges ?? 1,
    talentSets.talentedSpellIds,
    talentSets.pvpTalentIds,
    onDatedRow ? { ...talentSets, onDatedRow } : talentSets,
  );
}

/**
 * The `DATED_COOLDOWN_VALUES` numbers `unitCooldownOf(unit, spellId)` prices
 * the cooldown with, each with the side of its cutover the unit's log date
 * reads — for a scan that splits its counts by hotfix era (GH #160 item 3,
 * pipeline T584). Empty when none applies.
 */
export function unitDatedCooldownRowsOf(
  unit: ICombatUnit,
  spellId: string,
): IDatedCooldownRowRead[] {
  const rows: IDatedCooldownRowRead[] = [];
  unitTalentResolvedCooldown(unit, spellId, (r) => rows.push(r));
  return rows;
}

/**
 * Talent-resolved cooldown and charge cap of ONE spell for ONE unit — the
 * per-entry arithmetic `extractMajorCooldowns` uses (official cooldown / charge
 * recharge + DB2 charges, then `applyCdTalentModifiers` with the unit's talents,
 * PvP talents, spec passives and purchased ranks), exported so consumers that
 * never see a ledger entry (interrupts, CC, cleanses, avoidance tools, enemy
 * walls outside the ledger) stop reading the untalented base (talent impact
 * audit 2026-09-26: 10 consumers read `spellEffectData.cooldownSeconds` or a
 * hand constant — Resto Wind Shear 12 s instead of 30, Ironbark 45 s instead
 * of 90 …).
 *
 * `talentsKnown` is false when COMBATANT_INFO carried no talent blob: talent
 * rows are then NOT applied (spec passives still are) and the number is the
 * base — a caller whose claim is hurt by a too-short cooldown can tell a
 * verified value from that fallback. Undefined when DB2 has no row.
 *
 * A spell the ledger admits should be read from its ledger entry
 * (`extractMajorCooldowns`): per-cast overrides and dynamic floors live there.
 */
export interface IUnitCooldown {
  cooldownSeconds: number;
  charges: number;
  talentsKnown: boolean;
  /** Set when `cooldownSeconds` is priced with the unit's rating haste
   * (pipeline T369): the talent-resolved cooldown before it, and the factor
   * it was divided by. */
  unhastedCooldownSeconds?: number;
  hasteFactor?: number;
}
/** `isHasteScaledCooldown` for one unit: the talents and exclusions DB2's
 * spec-wide rows do not show come first. */
export function unitHasteScaledCooldown(
  unit: ICombatUnit,
  spellId: string,
): boolean {
  return (
    demonHunterHasteScaled(unit, spellId, (t) =>
      unitHoldsScriptedTalent(unit, t),
    ) ?? isHasteScaledCooldown(spellId, unit.spec)
  );
}
export function unitCooldownOf(
  unit: ICombatUnit,
  spellId: string,
): IUnitCooldown | undefined {
  const effectData = spellEffectData[spellId];
  if (!effectData) return undefined;
  const talentSets = playerTalentIdSets(unit);
  const { cooldownSeconds, charges } = unitTalentResolvedCooldown(
    unit,
    spellId,
  )!;
  // pipeline T369 (GH #219 step 3): a cooldown the unit's spec scales by
  // haste (`isHasteScaledCooldown`, DB2 aura 416 / 457) recovers at least as
  // fast as the unit's logged haste rating alone makes it
  // (`ratingHasteFactorOf`, a floor on its haste): the number is still the
  // latest it can be back, now nearer the truth. Divided here, the one
  // per-unit arithmetic, so the ledger and every outside reader move
  // together; a rate window of the unit's own multiplies on top.
  // …times the flat percent of a talent held the whole round
  // (`PASSIVE_HASTE_TALENTS`, T530: Veteran's Eye 5 %) — haste sources
  // multiply. Only on a readable rating: without it the unit's haste is
  // unknown, and the entry stays unpriced as before.
  const ratingFactor = unitHasteScaledCooldown(unit, spellId)
    ? ratingHasteFactorOf(unit)
    : undefined;
  const hasteFactor =
    ratingFactor === undefined
      ? undefined
      : ratingFactor *
        passiveHasteFactorOf((t) => unitHoldsScriptedTalent(unit, t));
  if (hasteFactor !== undefined && hasteFactor > 1 && cooldownSeconds > 0)
    return {
      cooldownSeconds: cooldownSeconds / hasteFactor,
      charges,
      talentsKnown: talentSets.talentedSpellIds !== null,
      unhastedCooldownSeconds: cooldownSeconds,
      hasteFactor,
    };
  return {
    cooldownSeconds,
    charges,
    talentsKnown: talentSets.talentedSpellIds !== null,
  };
}

/**
 * T276: can a press of `spellId` by `unit` come back before
 * `unitCooldownOf`'s number? True when the ledger's entry reads any source
 * on top of that number that shortens a press's cooldown or adds a charge —
 * a free-recast window, a scripted event reduction or reset, an
 * on-interrupt give-back, a per-press stack or consumed-buff cooldown, a
 * conditional buff (rate, snapshot, bonus charge), an idle credit, an
 * "up to N %" talent, the spec's corpus recast floor, a second badge. A
 * reader outside the ledger that refuses a press on `unitCooldownOf` alone
 * (`hiddenPressMs`' "no charge") asks here first; scan5/t276
 * `chargelessBatchHasCharge` holds the two to each other (43f2b54c r3: an
 * Arms Bladestorm pressed under Mass Invisibility 56.8 s after the press
 * before, 90 s on this number, 55 s on the press's own event-reduced one).
 *
 * `carried`: which buffs the unit had at some time in the round
 * (`buffsCarriedBy`); a conditional buff it never had then shortens nothing.
 * Without it any buff the table names may have.
 */
export function cooldownMayReturnEarlyFor(
  unit: ICombatUnit,
  spellId: string,
  carried?: (auraId: string) => boolean,
): boolean {
  const specIdNum = parseInt(unit.spec, 10);
  const { talentedSpellIds, pvpTalentIds } = playerTalentIdSets(unit);
  const holds = talentHoldsFor(unit, specIdNum, talentedSpellIds, pvpTalentIds);
  const stackCd = PER_PRESS_STACK_COOLDOWNS[spellId];
  const own = unitCooldownOf(unit, spellId);
  return (
    freeRecastWindowFor(spellId, holds) !== undefined ||
    eventReductionsFor(spellId, holds, String(specIdNum), (id) =>
      setPiecesWorn(unit, id),
    ).length > 0 ||
    onInterruptReductionFor(spellId, holds) > 0 ||
    (!!stackCd && holds(stackCd.talentSpellId)) ||
    consumedBuffPressCooldownFor(spellId, String(specIdNum)) !== undefined ||
    conditionalCooldownsOf(spellId).some(
      (mod) =>
        (mod.kind !== "rate" || mod.mult > 1) &&
        (!carried || carried(mod.carrier)),
    ) ||
    idleCreditCapFor(spellId, holds) > 0 ||
    upToCooldownPctFor(spellId, holds) > 0 ||
    (!!own &&
      earliestCooldownSecondsFor(spellId, unit.spec, own.cooldownSeconds) !==
        undefined) ||
    (spellId === GLADIATOR_BADGE_SPELL_ID && equippedBadgeCount(unit) >= 2)
  );
}

/** A per-stack rate carrier's intervals cut at each of the unit's own dose
 * rows of it (`STACKED_RATE_CARRIERS`): one window per stack count, at
 * 1 + pct × stacks. */
function stackedRateWindows(
  unit: ICombatUnit,
  carrier: string,
  ivs: readonly IAuraInterval[],
  perStack: { pctPerStack: number; appliedStacks: number },
  matchStartMs: number,
): IRateWindow[] {
  const doses = (unit.auraEvents ?? [])
    .filter(
      (e) =>
        e.spellId === carrier &&
        e.destUnitId === unit.id &&
        (e.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE ||
          e.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE) &&
        e.amount !== undefined,
    )
    .map((e) => ({
      s: (e.logLine.timestamp - matchStartMs) / 1000,
      stacks: e.amount!,
    }))
    .sort((a, b) => a.s - b.s);
  const out: IRateWindow[] = [];
  const mult = (stacks: number) => 1 + (perStack.pctPerStack / 100) * stacks;
  for (const iv of ivs) {
    let from = iv.fromS;
    let stacks = perStack.appliedStacks;
    for (const d of doses) {
      // a dose on the interval's own instant opens it (an APPLIED_DOSE
      // with no APPLIED row: `buildAuraIntervals`) — its count, no window
      if (d.s < iv.fromS || d.s >= iv.toS) continue;
      if (d.s > from && stacks > 0)
        out.push({ fromSeconds: from, toSeconds: d.s, mult: mult(stacks) });
      from = d.s;
      stacks = d.stacks;
    }
    if (iv.toS > from && stacks > 0)
      out.push({ fromSeconds: from, toSeconds: iv.toS, mult: mult(stacks) });
  }
  return out;
}

/** A per-stack recovery rate backed by observed aura rows on the holder.
 * An open tail receives credit through the last observation. */
function observedDoseRateWindows(
  unit: ICombatUnit,
  startMs: number,
  endMs: number,
  { auraId, maxStacks }: { auraId: string; maxStacks: number },
  multiplierAtStacks: (stacks: number) => number,
  selfCastOnly = false,
): IRateWindow[] | undefined {
  const rows = (unit.auraEvents ?? [])
    .filter((row) =>
      row.spellId === auraId && row.destUnitId === unit.id &&
      (!selfCastOnly || row.srcUnitId === unit.id) &&
      row.logLine.timestamp >= startMs && row.logLine.timestamp <= endMs,
    )
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp ||
      (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
    );
  let windows: IRateWindow[] | undefined;
  let stacks = 0;
  let fromSeconds = 0;
  for (const row of rows) {
    const toSeconds = (row.logLine.timestamp - startMs) / 1000;
    if (stacks > 0 && toSeconds > fromSeconds) {
      (windows ??= []).push({
        fromSeconds,
        toSeconds,
        mult: multiplierAtStacks(stacks),
      });
    }
    switch (row.logLine.event) {
      case LogEvent.SPELL_AURA_APPLIED:
        if (stacks === 0) stacks = 1;
        break;
      case LogEvent.SPELL_AURA_APPLIED_DOSE:
      case LogEvent.SPELL_AURA_REMOVED_DOSE:
        stacks = Math.min(maxStacks, row.amount ?? stacks);
        break;
      case LogEvent.SPELL_AURA_REFRESH:
        break;
      case LogEvent.SPELL_AURA_REMOVED:
        stacks = 0;
        break;
      default:
        // A broken row also ends the observed span.
        stacks = 0;
    }
    fromSeconds = toSeconds;
  }
  return windows;
}

/** The two fixed rates already contribute their additive terms to warpClock.
 * Add the cross term once over the union of their overlaps. */
function multiplicativeRateOverlap(
  recovery: readonly IRateWindow[] = [],
  duration: readonly IRateWindow[] = [],
): IRateWindow[] {
  if (!recovery.length || !duration.length) return [];
  const mult = 1 + (recovery[0]!.mult - 1) * (duration[0]!.mult - 1);
  return unionFixedRateWindows(
    recovery.flatMap((a) =>
      duration.map((b) => ({
        fromSeconds: Math.max(a.fromSeconds, b.fromSeconds),
        toSeconds: Math.min(a.toSeconds, b.toSeconds),
        mult,
      })),
    ),
  );
}

/** Merge the windows of one fixed modifier, independent of aura source. */
function unionFixedRateWindows(spans: IRateWindow[]): IRateWindow[] {
  spans.sort((a, b) => a.fromSeconds - b.fromSeconds);
  const windows: IRateWindow[] = [];
  for (const w of spans) {
    if (w.fromSeconds >= w.toSeconds) continue;
    const last = windows.at(-1);
    if (last && w.fromSeconds <= last.toSeconds)
      last.toSeconds = Math.max(w.toSeconds, last.toSeconds);
    else windows.push(w);
  }
  return windows;
}

/** Batch C table lookup (generated; see genConditionalCooldowns.ts). */
type ConditionalMod =
  | { carrier: string; kind: "rate"; mult: number; spec?: string }
  | { carrier: string; kind: "snapshot"; flatS?: number; pct?: number }
  | { carrier: string; kind: "charges"; n: number };
export function conditionalCooldownsOf(spellId: string): readonly ConditionalMod[] {
  return (
    (CONDITIONAL_COOLDOWNS.byTarget as Record<string, ConditionalMod[]>)[
      spellId
    ] ?? []
  );
}

const SPRINT_BRONZE_AURA = "381754";

/** The opening Bronze on Sprint's holder survives to a same-source resync
 * (GH #220: 3b9fc0bb r5 logs Sprint 1 ms before Bronze). The batch dates
 * the first sighting of each aura, independent of their application order. */
function sprintOpeningBronzeUntil(
  unit: ICombatUnit,
  startMs: number,
  caster: unknown,
  observed: readonly IAuraInterval[],
): number | undefined {
  if (typeof caster !== "string" || !caster || caster === "0") return;
  if (observed.some((iv) => iv.fromS <= 0)) return;
  const first = (unit.auraEvents ?? []).find(
    (a) =>
      a.spellId === SPRINT_BRONZE_AURA &&
      a.destUnitId === unit.id &&
      a.logLine.timestamp >= startMs,
  );
  if (
    first?.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
    first.srcUnitId !== caster
  )
    return;

  const firstMs = first.logLine.timestamp;
  const firstS = (firstMs - startMs) / 1000;
  if (
    !observed.some((iv) => iv.fromS === firstS && iv.srcUnitId === caster) ||
    !isResyncBatchAt(unit, firstMs)
  )
    return;

  // With no row order on an older archive, a same-ms loss can break continuity.
  const beforeOrUnordered = (row: { timestamp: number; lineIndex?: number }) =>
    row.timestamp >= startMs &&
    (row.timestamp < firstMs ||
      (row.timestamp === firstMs &&
        (row.lineIndex === undefined ||
          first.logLine.lineIndex === undefined ||
          row.lineIndex < first.logLine.lineIndex)));
  if (
    (unit.deathRecords ?? []).some(beforeOrUnordered) ||
    (unit.actionIn ?? []).some(
      (a) =>
        a.destUnitId === unit.id &&
        a.extraSpellId === SPRINT_BRONZE_AURA &&
        (a.logLine.event === LogEvent.SPELL_DISPEL ||
          a.logLine.event === LogEvent.SPELL_STOLEN) &&
        beforeOrUnordered(a.logLine),
    )
  )
    return;
  return firstS;
}

interface SelfBuffIntervals {
  byId: Map<string, IAuraInterval[]>;
  sprintOpeningBronzeUntilS?: number;
}

/** Buff intervals ON a unit, by aura id — the carriers of the batch C
 * modifiers. Memoised per (unit, combat). Whoever applied it: an aura's
 * effect is its holder's (fix-F16, 2026-10-22: Blessing of the Bronze
 * 381753 is an evoker ally's raid buff on the priest, −15 % on Leap of
 * Faith's category — fact3 D13; read as self-applied only, it never
 * carried). */
const selfBuffCache = epochWeakMap<
  ICombatUnit,
  { combat: AtomicArenaCombat; intervals: SelfBuffIntervals }
>();
function selfBuffIntervalsOf(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): SelfBuffIntervals {
  const hit = selfBuffCache.get(unit);
  if (hit && hit.combat === combat) return hit.intervals;
  const byId = new Map<string, IAuraInterval[]>();
  const intervals: SelfBuffIntervals = { byId };
  for (const iv of buildAuraIntervals(unit, combat)) {
    const l = byId.get(iv.spellId) ?? [];
    l.push(iv);
    byId.set(iv.spellId, l);
  }
  // an aura the round opened with is listed on COMBATANT_INFO and writes no
  // APPLIED (`interestingAurasJSON`: casterGuid, spellId, 1 per aura) — a
  // carrier up from the start, to its first REMOVED or the round's end
  // (Blessing of the Bronze: 35 COMBATANT_INFO listings, 30 APPLIED rows in
  // the 605-file capture)
  if (unit.info?.interestingAurasJSON) {
    let flat: unknown[] = [];
    try {
      const parsed: unknown = JSON.parse(unit.info.interestingAurasJSON);
      if (Array.isArray(parsed)) flat = parsed;
    } catch {
      recordProductionFailure("cooldowns.startList");
      // unreadable start list: nothing up at the start
    }
    const durationS = (combat.endTime - combat.startTime) / 1000;
    for (let i = 0; i + 1 < flat.length; i += 3) {
      const id = String(flat[i + 1]);
      const observed = byId.get(id);
      if (observed) {
        if (id === SPRINT_BRONZE_AURA && unit.class === CombatUnitClass.Rogue)
          intervals.sprintOpeningBronzeUntilS ??= sprintOpeningBronzeUntil(
            unit,
            combat.startTime,
            flat[i],
            observed,
          );
        continue;
      }
      const removed = (unit.auraEvents ?? []).find(
        (a) =>
          a.spellId === id &&
          a.destUnitId === unit.id &&
          a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
          a.timestamp >= combat.startTime,
      );
      byId.set(id, [
        {
          spellId: id,
          spellName: "",
          srcUnitName: "",
          fromS: 0,
          toS: removed
            ? Math.min(durationS, (removed.timestamp - combat.startTime) / 1000)
            : durationS,
          inferredStart: true,
          inferredEnd: !removed,
        },
      ]);
    }
  }
  selfBuffCache.set(unit, { combat, intervals });
  return intervals;
}

/** Did the unit have this buff at any time in the round, on the intervals the
 * ledger reads its conditional modifiers from? */
export function buffsCarriedBy(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): (auraId: string) => boolean {
  return (auraId) => selfBuffIntervalsOf(unit, combat).byId.has(auraId);
}

/**
 * The unit's cooldown ledger. A row owned on the spec baseline ALONE
 * (`baselineOnly`, ruling P-W6) is returned only to a caller that asks for
 * it — the ledger render (loadout / [RES] / [UNUSED]) and cd-hoarded. Every
 * other reader gets the evidence-owned ledger it had before F-W6, so a new
 * reader cannot start naming a never-shown button by accident (Fable review
 * of F-W6, round 8: the decisive counterfactual, [CD PRIOR] and the crisis
 * feasibility walls had each picked the rows up).
 */
export function extractMajorCooldowns(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  opts?: { withBaselineOnly?: boolean },
): IMajorCooldownInfo[] {
  const cds = majorCooldownsOf(unit, combat, opts);
  return stackOn() ? cds.map((cd) => heldEntry(cd, unit, combat)) : cds;
}

function majorCooldownsOf(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  opts?: { withBaselineOnly?: boolean },
): IMajorCooldownInfo[] {
  // One computation per round object and unit (combatMemo.ts; pipeline
  // T201): some ten readers per prompt build ask for a unit's ledger. Unlike
  // the other kept readings a caller OWNS what it gets — the annotators write
  // onto the rows (`[UNNECESSARY]`, the reassignment notes) — so every call
  // is handed its own deep copy of the kept rows, as fresh as a computation.
  const all = structuredClone(
    combatMemo(
      combat,
      `majorCooldowns|${identityToken(unit)}`,
      roundFingerprint(combat, [unit]),
      () => extractMajorCooldownsUncached(unit, combat),
    ),
  );
  return opts?.withBaselineOnly ? all : all.filter((cd) => !cd.baselineOnly);
}

/** Was the button ever in hand this round: what "unused all round" needs
 * beside "never pressed" (`cdNeverSpent`), which the ledger takes for yes. */
export function cdEverReady(
  cd: Pick<IMajorCooldownInfo, "spellId" | "isProcOnly">,
): Readiness {
  const holder = holderOf(cd);
  if (!stackReads("cooldown") || cd.isProcOnly) return ledgerSays(true);
  if (!holder) return unheld(cd, true);
  return reading(
    "cooldown",
    true,
    stackEver(
      stackRoundOf(holder.combat),
      holder.unitId,
      holder.spellId,
      roundEndMs(holder.combat),
    ),
    holder.unitId,
    `${holder.spellId}|ever`,
  );
}

/** The whole ledger (baseline-only rows included) without the per-round
 * memo (the equality test reads both). */
export function extractMajorCooldownsUncached(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): IMajorCooldownInfo[] {
  return buildLedgerEntries(unit, combat);
}

function ledgerSpellMatches(rowId: string, requested: string, combat: AtomicArenaCombat) {
  return rowId === requested ||
    spellAliasIds(rowId, logInstantOf(combat, combat.startTime)).includes(requested);
}

function buildLedgerEntries(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  only?: string,
  clippedAtMs?: number,
): IMajorCooldownInfo[] {
  const matchStartMs = combat.startTime;
  // the round's end (`roundEndMs`: a Solo Shuffle round is over at its
  // ending death — the log runs ~2 s past it), the timeline's own cut: a
  // press after it is in no round (codex R6C-12 #1 / R6C-06 #2: an
  // Anti-Magic Zone 0.6 s after the deciding death took the kit's
  // `[UNUSED]` away)
  const matchEndMs = roundEndMs(combat);
  const matchDurationSeconds = (matchEndMs - matchStartMs) / 1000;

  const classData = classMetadata.find((c) => c.unitClass === unit.class);
  if (!classData) return [];

  if (unit.class === CombatUnitClass.Priest) {
    // 2026-08-21: the 421116 sibling was a "Push Loot [DNT]" placeholder, not
    // Ultimate Penitence — deleted (S2 corpus scan, 0/10,682 matches).
    const hasUP2 = classData.abilities.some((a) => a.spellId === "421453");
    if (!hasUP2) {
      classData.abilities.push({
        spellId: "421453",
        name: "Ultimate Penitence",
        tags: [SpellTag.Defensive],
      });
    }
  }

  const specIdNum = parseInt(unit.spec, 10);
  const specTalentTreeSpellInfo = getSpecTalentTreeSpellInfo(specIdNum);
  const specTalentTreeSpellIds = new Set(specTalentTreeSpellInfo.keys());
  const talentedSpellInfo = talentsOf(unit)
    ? getPlayerTalentedSpellInfo(specIdNum, talentsOf(unit)!)
    : null;
  const talentSets = playerTalentIdSets(unit);
  const { talentedSpellIds, pvpTalentIds } = talentSets;
  // Build a fast lookup of all spell IDs the player actually cast this match.
  // T549 (GH #268 E1): a save the unit's pet pressed as its own spell
  // (Master's Call, the pet's 53271 with no 272682 row) is the unit's cast
  const castSpellIds = new Set<string>(
    [...unit.spellCastEvents, ...petPressedSaveRows(unit, ENEMY_ONLY_SAVE_IDS)]
      .filter((e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
      .map((e) => e.spellId)
      .filter((id): id is string => id !== null),
  );
  // Spells **replaced** by a talent the player took: with the talent taken,
  // the baseline/class-talent spell no longer exists, so it must not enter the
  // "never used all match" ledger through ANY of the three entry paths below
  // (static catalog, dynamic discovery, healer save-roster injection).
  // PvP talents: 2026-07-25 user report, a Holy Paladin who took Searing Glare
  // was still told they never pressed Blinding Light (official DB2 table).
  // Class / hero talents: reliability audit C1, 2026-09-26, a Farseer
  // Restoration Shaman told they never pressed Nature's Swiftness while
  // pressing Ancestral Swiftness five times (hand table `TALENT_REPLACES`,
  // tooltip-proven + corpus-nominated pairs only — never from memory).
  // A cast of the "replaced" spell this round beats both tables for this
  // player: the button evidently exists (the W1g rule for stale rows).
  // A pair the GH #106 step-2 model already handles (`pressedAs`: Ice Cold's
  // casts ARE Ice Block presses; `procOnly`: the button became a proc whose
  // activations must stay) keeps that model — the official override relation
  // lists Ice Cold → Ice Block too, and dropping the entry would lose the
  // presses the death path and the immunity tables key on.
  const replacements = talentReplacementsOf(unit);
  const procOnlyForUnit = replacements.procOnly;
  const replacedByTalent = new Set<string>(
    [
      ...replacedSpellIds(talentedSpellIds, pvpTalentIds, PVP_TALENT_REPLACES),
    ].filter(
      (id) =>
        !castSpellIds.has(id) &&
        !replacements.pressedAs.has(id) &&
        !procOnlyForUnit.has(id),
    ),
  );
  // Aura-backed activations (AURA_ONLY_ACTIVATION_IDS) prove the button
  // exists exactly as a logged cast does — H15 (ruling 2026-09-30 A9-3):
  // Feign Death never logs a cast, so without this the ownership filter
  // below dropped it even with its Survival Tactics aura on the log.
  // Only where the aura can come from nothing but the press
  // (AURA_ACTIVATION_PROVES_BUTTON_IDS): a proc-capable mapping (Herald of
  // the Sun's Avenging Wrath, a Riptide Ascendance) would let a proc prove a
  // button a talent removed when the talents are not decoded (codex review).
  const activatedSpellIds = new Set<string>(castSpellIds);
  // Havoc Metamorphosis: the 191427 button never logs a cast, its press is
  // the 200166 landing (`METAMORPHOSIS_PRESS_CAST_IDS`), so that cast proves
  // the button. Only this pair — the other `SPELL_CANONICAL_IDS` aliases keep
  // the ownership they had (codex review 20-F15-01: a 633 Lay on Hands cast
  // promoted the Defensive 471195 row and added a cd-hoarded accusation).
  // A dated override variant on a log where it shares its button's cooldown
  // is that button's press, and proves it the same way: Predator's Wake
  // 1259431 from 12.1.5 is The Hunt 1246167 (fact11 D26 put 1246167 on the
  // roster, in Devourer's tree; with the talents undecoded only a press
  // proves it, and a Devourer who pressed only the Wake had no row — the
  // press-only path that used to admit it is for ids off the roster).
  for (const id of castSpellIds)
    if (
      METAMORPHOSIS_PRESS_CAST_IDS.has(id) ||
      (OVERRIDE_VARIANT_SHARES_BY_ERA[id] !== undefined &&
        variantSharesCooldownAt(id, logInstantOf(combat, matchStartMs)))
    )
      activatedSpellIds.add(
        canonicalSpellId(id, logInstantOf(combat, matchStartMs)),
      );
  for (const id of AURA_ACTIVATION_PROVES_BUTTON_IDS)
    if (
      auraOnlyActivationSeconds(unit, id, matchStartMs, matchEndMs).length > 0
    )
      activatedSpellIds.add(id);
  // A talent whose entry carries ANOTHER id than the button it grants proves
  // that button (`grantedButtonIds`, the official TraitDefinition
  // VisibleSpellID): Fortifying Brew is entry 388917 and cast 115203,
  // Avenging Crusader 394088 / 216331, Balance's Incarnation 394013 / 102560
  // and Celestial Alignment 395022 / 194223, Feral's Berserk 343223 / 106951.
  // The roster lists the cast id, the tree and the unit's talents hold the
  // entry's, so the button read as "outside the tree" and stood in the
  // ledger only once pressed: a holder who never pressed it had no kit row —
  // no `[UNUSED]`, no cd-waste, and no wall in hand for the kill tier (a Monk
  // who had not pressed Fortifying Brew could read PRIME). Evidence of the
  // same rank as holding a talent of the roster's own id, and nothing else
  // changes: a button a held talent replaces is still dropped first
  // (`replacedByTalent`), and without the talent the cast decides as before.
  //
  // The same for a talent whose own spell the roster knows only under its
  // canonical alias (`SPELL_CANONICAL_IDS`): Lay on Hands is the talent's
  // spell 633, the roster's row is 471195 — the id Empyreal Ward 387791 puts
  // in its place (DB2 aura 332) and the one 831 of the corpus's 864 paladin
  // player-rounds have. Holy already stood on exactly this evidence through
  // the healer save roster below; Protection and Retribution had no row until
  // the press (186 player-rounds of 432). Only where the roster has no row
  // for the talent's own id: Bladestorm 227847 has one, and 446035 stays the
  // variant press of it that it was.
  //
  // Not Retribution's Lay on Hands without Empyreal Ward (user ruling R215,
  // pipeline T640): that paladin's button is 633 itself, a Utility row of its
  // own once pressed and no row before — what it was until 2026-10-13, when
  // this leg booked it on the 471195 Defensive row (605 | 1215: 2 | 12
  // pressed player-rounds, 4 | 6 unpressed). Holy, and anyone with Empyreal
  // Ward, keeps the Defensive row.
  const rosterIds = new Set(classData.abilities.map((a) => a.spellId));
  const ownLayOnHands =
    unit.spec === CombatUnitSpec.Paladin_Retribution &&
    talentedSpellIds !== null &&
    // a confirmed `no` only: a loadout with an entry the node map cannot
    // place proves nothing about Empyreal Ward, and keeps the Defensive row
    talentModifierOwnershipOf(unit, EMPYREAL_WARD_TALENT_ID) === "no";
  const talentsGrantButton = (spellId: string): boolean =>
    talentSets.grantedButtonIds.has(spellId) ||
    (talentedSpellIds !== null &&
      !(ownLayOnHands && spellId === EMPYREAL_WARD_LAY_ON_HANDS_ID) &&
      spellAliasIds(spellId, logInstantOf(combat, matchStartMs)).some(
        (alias) =>
          alias !== spellId &&
          !rosterIds.has(alias) &&
          talentedSpellIds.has(alias) &&
          choiceSelectionResolved(specIdNum, talentsOf(unit) ?? [], alias),
      ));

  // Keep only tagged spells with cooldown data >= MIN_CD_SECONDS that belong to the owner's spec
  const seen = new Set<string>();
  const specBaseline = new Set(BASELINE_DEFENSIVE_BY_SPEC[unit.spec] ?? []);
  /** `baselineOwned`: names already in the ledger on evidence — set on the
   * second pass, where a spec-baseline row may enter without a cast. */
  const qualifies = (
    spell: (typeof classData.abilities)[number],
    baselineOwned?: ReadonlySet<string>,
  ): boolean => {
    if (replacedByTalent.has(spell.spellId)) return false;
    if (spell.tags.length === 0) return false;
    const effectData = spellEffectData[spell.spellId];
    if (!effectData) return false;
    const cd = effectiveCooldownSeconds(spell.spellId) ?? 0;
    if (cd < MIN_CD_SECONDS) return false;
    // Evidence beats the hand table: a player who cast the spell, took it as
    // a talent or picked it as a PvP talent has it, whatever the table says
    // (reliability round 2 W1g: 13 stale rows hid Windwalker Fortifying Brew,
    // Retribution Blessing of Sacrifice, Subtlety Evasion … from the ledger).
    const allowedSpecs = SPEC_EXCLUSIVE_SPELLS[spell.spellId];
    if (
      allowedSpecs &&
      !allowedSpecs.includes(unit.spec) &&
      !activatedSpellIds.has(spell.spellId) &&
      !pvpTalentIds.has(spell.spellId) &&
      !talentedSpellIds?.has(spell.spellId) &&
      !talentsGrantButton(spell.spellId)
    )
      return false;

    const isInTalentTree = specTalentTreeSpellIds.has(spell.spellId);

    if (isInTalentTree) {
      // Regular/hero talent — filter out if the player didn't take it.
      if (talentedSpellIds !== null && !talentedSpellIds.has(spell.spellId)) {
        return false;
      }
      // Talents unknown (talentedSpellIds null) — the COMBATANT_INFO talent
      // blob does not decode, or the unit has no COMBATANT_INFO row at all:
      // require activation evidence, so a talent the player may not have
      // taken is never asserted. The no-row case used to pass unproven (codex
      // review 40-FT-74: a Restoration Shaman without the row and without an
      // Astral Shift cast got the wall `[UNUSED]`, cd-waste could accuse it
      // and the kill tier counted it in hand). On a parsed log parser-compat
      // drops a Player unit without the row (`toLegacyMatch`'s outsider
      // filter) and its class is unknown, so this is about a unit built by
      // hand and a document from outside the parser (the counts are in
      // predicate-index, the 40-FT-74 note).
      if (talentedSpellIds === null && !activatedSpellIds.has(spell.spellId)) {
        return false;
      }
    } else {
      // Not in the regular talent tree — could be a PvP talent or a true baseline ability.
      // Accept if: (a) the player selected it as a PvP talent, OR (b) they actually cast it
      // this match (proof they have it regardless of talent source).
      // This filters out PvP talents the player didn't pick while keeping baseline abilities
      // that were used. A unit with no COMBATANT_INFO row has no PvP-talent
      // picks to read (`pvpTalentIds` is empty), so (b) and (c) decide alone —
      // one rule, with or without the row (without it this branch used to be
      // skipped, and every roster cooldown outside the tree passed).
      // F-W6 (user ruling 2026-09-30 C4): (c) the spec owns it as a baseline
      // defensive per DB2 (`BASELINE_DEFENSIVE_BY_SPEC`) — unless the ledger
      // already holds a row of the same NAME on evidence (a Death Knight with
      // the 410358 Anti-Magic Shell row must not list the button twice).
      // (d) the unit's talents grant it through an entry of another id
      // (`talentsGrantButton`) — a talent button after all, proven like one.
      if (
        !pvpTalentIds.has(spell.spellId) &&
        !activatedSpellIds.has(spell.spellId) &&
        !talentsGrantButton(spell.spellId) &&
        !(
          baselineOwned &&
          specBaseline.has(spell.spellId) &&
          !baselineOwned.has(spell.name)
        )
      ) {
        return false;
      }
    }

    return true;
  };
  const evidencedNames = new Set(
    classData.abilities.filter((spell) => qualifies(spell)).map((s) => s.name),
  );
  /** Rows the ledger holds on spec-baseline ownership ALONE (no cast, no
   * talent, no PvP-talent pick this round) — flagged `baselineOnly`. */
  const baselineOnlyIds = new Set<string>();
  const majorSpells = classData.abilities.filter((spell) => {
    if (seen.has(spell.spellId)) return false;
    if (!qualifies(spell, evidencedNames)) return false;
    if (!qualifies(spell)) baselineOnlyIds.add(spell.spellId);
    seen.add(spell.spellId);
    return true;
  });

  // --- Racial cooldowns (2026-08-12) ---
  // The combat log has no race field, so a racial can only ever enter the
  // ledger on cast evidence — which also means it can never produce a "never
  // used X all match" line for a player whose race does not have it. That is
  // the same cast-evidence rule the baseline-ability branch above already
  // applies, just with ownership that is unknowable rather than merely absent.
  // Cooldowns come from the official DB2 table like every other spell (the ids
  // are in the datagen candidate universe), never from a hand-written number.
  for (const spellId of OFFENSIVE_RACIAL_SPELL_IDS) {
    if (seen.has(spellId)) continue;
    if (!castSpellIds.has(spellId)) continue;
    const effectData = spellEffectData[spellId];
    if (!effectData) continue;
    const cd = effectiveCooldownSeconds(spellId) ?? 0;
    if (cd < MIN_CD_SECONDS) continue;
    majorSpells.push({
      spellId,
      name: effectData.name,
      tags: [SpellTag.Offensive],
    });
    seen.add(spellId);
  }

  // --- Silences with a cooldown of their own (pipeline T254, user ruling
  // R107, GH #225-A3) --- a control in the kit: Priest Silence, Strangulate
  // (`OWN_COOLDOWN_SILENCE_IDS`, DB2-derived). On the unit's own evidence, as
  // every row outside the roster: a cast, the talent, the PvP-talent pick, or
  // the spec's baseline ownership
  // — a Death Knight who took Strangulate lost Asphyxiate from the ledger
  // (`replacedByTalent`) and got nothing in its place.
  for (const spellId of OWN_COOLDOWN_SILENCE_IDS) {
    if (seen.has(spellId) || replacedByTalent.has(spellId)) continue;
    if (
      !castSpellIds.has(spellId) &&
      !pvpTalentIds.has(spellId) &&
      !talentedSpellIds?.has(spellId) &&
      // the spec's own button (DB2 SpecializationSpells): Shadow's Silence
      !specOwnsCooldownSilence(spellId, unit.spec)
    )
      continue;
    const effectData = spellEffectData[spellId];
    if (!effectData) continue;
    if ((effectiveCooldownSeconds(spellId) ?? 0) < MIN_CD_SECONDS) continue;
    majorSpells.push({
      spellId,
      name: effectData.name,
      tags: [SpellTag.Control],
    });
    seen.add(spellId);
  }

  // --- Dynamic Discovery ---
  // Add any active talent spell with CD >= 30s that wasn't already in the static list.
  if (talentedSpellInfo) {
    for (const [spellId, info] of talentedSpellInfo.entries()) {
      if (seen.has(spellId)) continue;
      // Spells replaced by a selected PvP talent must not enter the ledger via
      // the dynamic-discovery path either.
      if (replacedByTalent.has(spellId)) continue;
      // Only discover buttons (active nodes). Passives are handled via CD_TALENT_MODIFIERS.
      if (info.type !== "active") continue;

      const effectData = spellEffectData[spellId];
      if (!effectData) continue;

      const cd = effectiveCooldownSeconds(spellId) ?? 0;
      if (cd >= MIN_CD_SECONDS) {
        // Intelligent tagging based on name pattern rules
        const name = effectData.name.toLowerCase();
        const tags: SpellTag[] = [];

        for (const rule of DISCOVERY_TAG_RULES) {
          if (rule.pattern.test(name)) {
            // fact2 (2026-10-20): a name is no control — the Control tag
            // stands only with official evidence of one (a DB2 control
            // mechanic, or a control effect `isControlCast` reads); without
            // it the cooldown stays on the ledger as Utility. Stampeding Roar
            // matched /roar/ and printed under "your control cooldowns"
            // (0457a45e: an ally movement buff, no mechanic)
            const officialControl =
              isControlCast(spellId) || ccMechanicOf(spellId) !== undefined;
            tags.push(
              ...rule.tags.map((t) =>
                (t === SpellTag.Control && !officialControl) ||
                (t === SpellTag.Defensive &&
                  NOT_DEFENSIVE_BY_NAME_IDS.has(spellId))
                  ? SpellTag.Utility
                  : t,
              ),
            );
          }
        }

        // If we found a tag, it's a "Major CD" for analysis purposes.
        if (tags.length > 0) {
          majorSpells.push({ spellId, name: effectData.name, tags });
          seen.add(spellId);
        }
      }
    }
  }

  // --- Healer save-cooldown roster (GH #63, 2026-09-04) ---
  // The generated roster is the AUTHORITY for healer specs: every roster
  // spell the unit has evidence for (cast it, has it talented, or picked it
  // as a PvP talent — the same evidence rules the catalog branches above
  // apply) enters the ledger tagged Defensive, and a catalog Offensive tag on
  // the same id is dropped (Avenging Wrath heals in a Holy Paladin's hands;
  // `isThroughput` reads that tag). Spells the roster does not list are left
  // exactly as the catalog had them. See data/healerSaveCd.ts.
  // GH #184 part B (user ruling 2026-11-05): a spec-gated offensive
  // cooldown is this unit's Offensive row in its spec (Retribution's Divine
  // Toll, a Feral's / Balance's Convoke). Outside the healer branch below —
  // none of these specs has a save roster (codex review 2026-11-06 P1: the
  // loop sat inside it and never ran). COPY-ON-WRITE: `majorSpells` entries
  // are the shared `classMetadata` objects.
  for (let i = 0; i < majorSpells.length; i++) {
    const sp = majorSpells[i]!;
    if (!isSpecGatedOffensiveFor(sp.spellId, unit.spec)) continue;
    majorSpells[i] = {
      ...sp,
      tags: [
        SpellTag.Offensive,
        ...sp.tags.filter(
          (t) => t !== SpellTag.Offensive && t !== SpellTag.Utility,
        ),
      ],
    };
  }
  const saveRoster = healerSaveCdRoster(specToString(unit.spec));
  if (saveRoster) {
    // Authority cuts both ways — but only on EVIDENCE: a catalog / name-regex
    // Defensive tag is dropped for this healer when the generated table says
    // so (`stripDefensive`: user-ruled out, profile-ineligible CC relief /
    // mobility such as Spirit Walk and Spiritwalker's Grace from the `/spirit/`
    // regex, or measured below the door like Divine Protection and Barkskin).
    // An unmeasured catalog Defensive (Power Word: Barrier, n < 100) is left
    // alone. The spell stays in the ledger under its other tags; with no
    // other tag it leaves the major-cooldown list altogether.
    // COPY-ON-WRITE: `majorSpells` entries are the static `classMetadata`
    // objects themselves. Mutating `tags` in place leaked the strip into the
    // shared catalog (a Resto Druid processed once removed Barkskin's tag for
    // every Druid afterwards — caught by test ordering, 2026-09-04).
    const strip = healerSaveCdStripDefensive(specToString(unit.spec));
    for (let i = majorSpells.length - 1; i >= 0; i--) {
      const sp = majorSpells[i]!;
      if (!strip.has(sp.spellId) || !sp.tags.includes(SpellTag.Defensive))
        continue;
      const tags = sp.tags.filter((t) => t !== SpellTag.Defensive);
      if (tags.length === 0) majorSpells.splice(i, 1);
      else majorSpells[i] = { ...sp, tags };
    }
    for (const [spellId, entry] of saveRoster) {
      if (replacedByTalent.has(spellId)) continue;
      const aliases = spellAliasIds(
        spellId,
        logInstantOf(combat, matchStartMs),
      );
      const evidence =
        aliases.some((id) => castSpellIds.has(id)) ||
        aliases.some((id) => pvpTalentIds.has(id)) ||
        aliases.some((id) => talentsGrantButton(id)) ||
        (talentedSpellIds !== null &&
          aliases.some((id) => talentedSpellIds.has(id)));
      if (!evidence) continue;
      const canonId = canonicalSpellId(
        spellId,
        logInstantOf(combat, matchStartMs),
      );
      const idx = majorSpells.findIndex(
        (s) =>
          canonicalSpellId(s.spellId, logInstantOf(combat, matchStartMs)) ===
          canonId,
      );
      const observedId = aliases.find((id) => castSpellIds.has(id));
      if (idx >= 0) {
        const existing = majorSpells[idx]!;
        // A copy, never a write: `existing` is the SHARED class-roster object
        // (`classData.abilities`). Writing the observed alias into it changed
        // the roster for every unit processed afterwards — with 199448 an
        // alias of 6940, the first Holy Paladin who pressed 199448 turned the
        // paladin roster's Blessing of Sacrifice into 199448, and
        // SPEC_EXCLUSIVE_SPELLS["199448"] (Holy) then removed it from every
        // later Retribution / Protection kit (605-file capture: 2,468 → 1,269
        // loadout lines). Same shape as the tag strip above.
        majorSpells[idx] = {
          ...existing,
          ...(observedId ? { spellId: observedId } : {}),
          tags: [
            SpellTag.Defensive,
            ...existing.tags.filter(
              (t) => t !== SpellTag.Defensive && t !== SpellTag.Offensive,
            ),
          ],
        };
      } else {
        const preferredId = observedId ?? canonId;
        majorSpells.push({
          spellId: preferredId,
          name: spellEffectData[preferredId]?.name ?? entry.name,
          tags: [SpellTag.Defensive],
        });
        for (const a of aliases) seen.add(a);
      }
    }
  }

  // --- What the enemy side prints, pressed by this player (FT board item 1) ---
  // Three catalogs render a line when an ENEMY presses a member, and had no
  // row here for this player's own press of the same spell — so no press
  // line, no kit row and no [RES] entry:
  //  - `ENEMY_ONLY_SAVE_IDS` (`[ENEMY DEF]`): a Rogue at 3 % pressing Crimson
  //    Vial and climbing to 64 % with nothing on the timeline to say why;
  //  - `OFFENSIVE_CD_SPELL_IDS` (`[ENEMY CD]`, enemy burst windows): twelve
  //    spells no class roster lists — a Destruction Warlock's Summon Infernal
  //    and Malevolence unprinted, and a missed-sync-window accusation over a
  //    lock his Infernal was up in.
  // The LAST entry path: it fills only what the roster, discovery and the
  // healer save roster all left out, so no existing row changes its tag —
  // and an id the class roster lists is the roster's to decide (its talent /
  // spec filters), never re-admitted here under another tag. Cast evidence
  // only (like a racial — no "never used"), and `SpellTag.Utility`: on the
  // ledger and out of every role reader.
  // An offensive member is also `responseOnly` (user ruling 2026-10-09,
  // option ②): its PRESS answers — the readers that key on the offensive
  // catalog count it as pressed (a sync window entered, `pressed inside` on a
  // kill window, `ownBurstPressed`) — and nothing may name it as ready and
  // unpressed. Which of the twelve is worth an accusation is the offensive
  // registration's call (offensiveCdGapScan), not this path's.
  const pressOnlyOffensiveIds = new Set<string>();
  for (const castId of castSpellIds) {
    // F20 D23 residual (605 cap-int: 4 friendly presses in 2 rounds): a
    // press of a DB2 override variant (`OVERRIDE_VARIANTS_GENERATED`) of an
    // offensive member is that member's press — a Devourer who pressed only
    // Predator's Wake 1259431 in a round had no The Hunt 1246167 row, so no
    // [YOU] / [TEAM] [CD] line (a round that also pressed 1246167 had both,
    // counted on one row through `canonicalSpellId`). The row is the
    // member's, as it is when both ids are pressed — its ledger key and its
    // counter. Its NAME is what the unit pressed (user 2026-10-28, a variant
    // sharing a cooldown counts with its base spell under its own name): the
    // variant's when only the variant was pressed this round, the member's
    // when the member was pressed too (one row, as the dedupe below keeps
    // it); each press line names its own press (`ICooldownCast.pressedAs`).
    // A talent's same-name, same-cooldown replacement
    // (`TALENT_REPLACE_VARIANT_IDS`, fact9 D27; codex 20-F24-15 #1:
    // a7e95468 r0, a Frost Mage who pressed only Frozen Orb 198149 had no
    // Frozen Orb row) is the member's press the same way.
    const canonOfVariant =
      castId in OVERRIDE_VARIANTS_GENERATED ||
      castId in TALENT_REPLACE_VARIANT_IDS
        ? canonicalSpellId(castId, logInstantOf(combat, matchStartMs))
        : castId;
    const spellId =
      canonOfVariant !== castId &&
      !OFFENSIVE_CD_SPELL_IDS.has(castId) &&
      OFFENSIVE_CD_SPELL_IDS.has(canonOfVariant)
        ? canonOfVariant
        : castId;
    if (seen.has(spellId) || replacedByTalent.has(spellId)) continue;
    // a variant that is its own cooldown on this log is an offensive
    // cooldown of its own when its button is one (Predator's Wake before
    // 12.1.5 — `ownCooldownVariantOf`, fact11 D22 / D25 / D29)
    const ownOf = ownCooldownVariantOf(
      spellId,
      logInstantOf(combat, matchStartMs),
    );
    const offensive =
      OFFENSIVE_CD_SPELL_IDS.has(spellId) ||
      (ownOf !== undefined && OFFENSIVE_CD_SPELL_IDS.has(ownOf));
    // fact4 D38 (4dee936a 0:18): the immunity-kind saves the enemy side
    // prints `immune` (Burrow — a friendly Restoration Shaman's 5 s of 30
    // misses had no press line and no kit row) are the third catalog
    if (
      !offensive &&
      !ENEMY_ONLY_SAVE_IDS.has(spellId) &&
      !(spellId in ENEMY_IMMUNITY_SAVE_AURAS)
    )
      continue;
    if (rosterIds.has(spellId)) continue;
    const effectData = spellEffectData[spellId];
    if (!effectData) continue;
    if ((effectiveCooldownSeconds(spellId) ?? 0) < MIN_CD_SECONDS) continue;
    const canon = canonicalSpellId(spellId, logInstantOf(combat, matchStartMs));
    if (
      majorSpells.some(
        (sp) =>
          canonicalSpellId(sp.spellId, logInstantOf(combat, matchStartMs)) ===
            canon || sp.name === effectData.name,
      )
    )
      continue;
    majorSpells.push({
      spellId,
      name:
        spellId !== castId && !castSpellIds.has(spellId)
          ? getEnglishSpellName(castId, "") || effectData.name
          : effectData.name,
      tags: [SpellTag.Utility],
    });
    seen.add(spellId);
    if (offensive) pressOnlyOffensiveIds.add(spellId);
  }

  // Deduplicate majorSpells by canonical id so one spell -> one kit entry (GH #99).
  // When multiple entries share a canonical id, keep the one that was observed (cast)
  // in this match, or the canonical id, merging tags.
  const dedupedMajorSpells: typeof majorSpells = [];
  const seenCanonical = new Set<string>();
  for (let i = 0; i < majorSpells.length; i++) {
    const sp = majorSpells[i]!;
    const cid = canonicalSpellId(
      sp.spellId,
      logInstantOf(combat, matchStartMs),
    );
    if (seenCanonical.has(cid)) continue;
    seenCanonical.add(cid);

    const siblings = majorSpells.filter(
      (s) =>
        canonicalSpellId(s.spellId, logInstantOf(combat, matchStartMs)) === cid,
    );
    if (siblings.length === 1) {
      dedupedMajorSpells.push(sp);
    } else {
      const observedSibling =
        siblings.find((s) => castSpellIds.has(s.spellId)) ??
        siblings.find((s) => s.spellId === cid) ??
        sp;
      const allTags = Array.from(new Set(siblings.flatMap((s) => s.tags)));
      dedupedMajorSpells.push({
        ...observedSibling,
        tags: allTags,
      });
    }
  }

  const ctx: ICooldownEntryContext = {
    matchStartMs,
    matchDurationSeconds,
    specIdNum,
    talentedSpellIds,
    pvpTalentIds,
    replacements,
    saveRoster,
    pressOnlyOffensiveIds,
    baselineOnlyIds,
    clippedAtMs,
  };
  // Filter only after full roster selection, alias deduplication and tag
  // resolution. buildCooldownEntry preserves spell.spellId on every row.
  return dedupedMajorSpells.flatMap((spell) =>
    only === undefined || ledgerSpellMatches(spell.spellId, only, combat)
      ? buildCooldownEntry(unit, combat, spell, ctx)
      : [],
  );
}

function cooldownMemoOf(unit: ICombatUnit, combat: AtomicArenaCombat) {
  let memo = unitCooldownEntryCache.get(unit);
  if (!memo || memo.combat !== combat) {
    memo = {
      combat,
      ledger: majorCooldownsOf(unit, combat, { withBaselineOnly: true }),
      byId: new Map(),
    };
    unitCooldownEntryCache.set(unit, memo);
  }
  return memo;
}

/**
 * The unit's ledger itself — `extractMajorCooldowns(unit, combat,
 * { withBaselineOnly: true })`, the list every `<player_loadout>` kit line
 * renders an entry of — from `unitCooldownEntry`'s memo. For a reader that
 * audits a kit entry and must read THAT entry, never the fallback
 * `unitCooldownEntry` builds for an id the ledger does not carry (the Stasis
 * release 370564 there is a cooldown entry of its own).
 */
export function unitCooldownLedger(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): readonly IMajorCooldownInfo[] {
  const { ledger } = cooldownMemoOf(unit, combat);
  return stackOn() ? ledger.map((cd) => heldEntry(cd, unit, combat)) : ledger;
}

/** The rows of that ledger one button is in, worked out without the others. */
export function unitLedgerRowsOf(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
): readonly IMajorCooldownInfo[] {
  return buildLedgerEntries(unit, combat, spellId);
}

/**
 * The ONE answer to "what does unit X's cooldown Y look like": its ledger
 * entry when the ledger carries Y (aliases included), otherwise the same
 * builder run on Y alone (`buildCooldownEntry`) — the same press
 * identification, talent-resolved cooldown and charges, and per-press
 * effects. Readers outside the ledger (enemy cooldown windows, kill-window
 * defensives, kit readiness, CC breakers …) ask this instead of pairing
 * their own cast list with the static `unitCooldownOf` (cooldown mastery
 * round 2026-10-20: 24 such readers; Power Infusion's two SUCCESS lines per
 * press read as two presses there — 6,678 "impossible" recasts on 2,240
 * files — and no per-press talent effect reached them). Undefined when DB2
 * has no row for Y. Memoised per (unit, combat).
 */
export function unitCooldownEntry(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  // A transient, time-clipped combat often has just one reader. Never put
  // a partial ledger into the full-combat cache.
  opts?: { singleRead: true },
): IMajorCooldownInfo | undefined {
  const entry = unitCooldownEntryUnheld(unit, combat, spellId, opts);
  return entry && heldEntry(entry, unit, combat);
}

function unitCooldownEntryUnheld(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  opts?: { singleRead: true },
): IMajorCooldownInfo | undefined {
  const memo = opts?.singleRead ? undefined : cooldownMemoOf(unit, combat);
  if (memo?.byId.has(spellId)) return memo.byId.get(spellId);
  const clippedAtMs = opts?.singleRead ? combat.endTime : undefined;
  const ledger =
    memo?.ledger ?? buildLedgerEntries(unit, combat, spellId, clippedAtMs);
  const fromLedger = ledger.find((cd) =>
    ledgerSpellMatches(cd.spellId, spellId, combat),
  );
  let entry = fromLedger;
  // An alias the ledger does not carry is its canonical id's entry — never a
  // second one built from the alias's own row (codex 85-tk-L10-T359-1 #4:
  // 49643222 r0, a Warrior's 52174 read 6544's 34.5 s, unavailable, asked as
  // 6544, and a −10.5 s cooldown, available, asked as 52174 — the same two
  // presses).
  const canon = canonicalSpellId(
    spellId,
    logInstantOf(combat, combat.startTime),
  );
  if (!entry && canon !== spellId)
    entry = unitCooldownEntryUnheld(unit, combat, canon, opts);
  if (!entry && spellEffectData[spellId]) {
    const specIdNum = parseInt(unit.spec, 10);
    const { talentedSpellIds, pvpTalentIds } = playerTalentIdSets(unit);
    entry = buildCooldownEntry(
      unit,
      combat,
      {
        spellId,
        name: spellEffectData[spellId]!.name,
        tags: [SpellTag.Utility],
      },
      {
        matchStartMs: combat.startTime,
        matchDurationSeconds: (roundEndMs(combat) - combat.startTime) / 1000,
        specIdNum,
        talentedSpellIds,
        pvpTalentIds,
        replacements: talentReplacementsOf(unit),
        saveRoster: healerSaveCdRoster(specToString(unit.spec)),
        pressOnlyOffensiveIds: new Set(),
        baselineOnlyIds: new Set(),
        clippedAtMs,
      },
    )[0];
  }
  memo?.byId.set(spellId, entry);
  return entry;
}
/** Empowered presses whose release hit nothing spent no cooldown, by cast
 * id → the effect ids its release lands (GH #179, 2026-11-05): Eternity
 * Surge (359073 / Font of Magic 382411) released with no row of its damage
 * 359077 by the caster — SPELL_DAMAGE or SPELL_MISSED (immune, absorbed) —
 * within `DEAD_RELEASE_WINDOW_MS`. 605 files: 5 such releases (4 matches),
 * each pressed again 3.1–9.8 s later; 223 releases with a hit, none pressed
 * again before 16.2 s. Fire Breath's 18 are no such case (its next presses
 * 1.0–45 s, most after the round's end) and stay out. */
export const DEAD_RELEASE_EFFECT_IDS: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["359073", ["359077"]],
    ["382411", ["359077"]],
  ]);
/** How long after the release its first hit may be logged (605 files: the
 * latest live one 1.05 s). 51 Evoker logs, 958 releases with a hit logged
 * within 6 s: median 0.66 s; 17 not landed at 1.1 s, 10 at 1.5 s. A clipped
 * read waits the whole window before it calls a release dead (`cutHolds`):
 * 36 refusals answered right for 1 press answered wrong (a dead release
 * pressed again 1.1 s later). */
export const DEAD_RELEASE_WINDOW_MS = 1500;

/** Cleanses whose cooldown starts only when they remove something
 * (GH #179, 2026-11-05): a Cauterizing Flame press with no SPELL_DISPEL of
 * its own beside it spent nothing. 605 files: 9 such presses, the 4 with a
 * next press pressed again 1.9–20.2 s later (the recorder's own CAST_FAILED
 * "Not yet recovered" never follows them); of 109 that dispelled, 36 of 38
 * with a next press waited ≥ 56 s. */
export const COOLDOWN_ON_DISPEL_IDS: ReadonlySet<string> = new Set(["374251"]);
const COOLDOWN_ON_DISPEL_MATCH_MS = 50;

/** A release that landed nothing (`DEAD_RELEASE_EFFECT_IDS`). */
function isDeadRelease(
  unit: ICombatUnit,
  h: { spellId: string; endMs: number },
): boolean {
  const fx = DEAD_RELEASE_EFFECT_IDS.get(String(h.spellId));
  if (!fx) return false;
  // a hit a shield ate whole is a SPELL_ABSORBED row in damageOut keyed by
  // the shield, the hit's id in `attackSpellId` (codex 20-179b #1)
  const hit = (r: {
    srcUnitId?: string;
    spellId?: string | number;
    attackSpellId?: string | number;
    logLine: { timestamp: number };
  }) =>
    r.srcUnitId === unit.id &&
    (fx.includes(String(r.spellId)) || fx.includes(String(r.attackSpellId))) &&
    r.logLine.timestamp >= h.endMs &&
    r.logLine.timestamp <= h.endMs + DEAD_RELEASE_WINDOW_MS;
  return !(unit.damageOut ?? []).some(hit) && !(unit.missesOut ?? []).some(hit);
}

/** The unit's presses that spent no cooldown, as {spell, cast-row ms}: holds
 * ending in SPELL_EMPOWER_INTERRUPT, or released at level 0
 * (`empowerSpans`; released at level 0 is the same nothing — 1 corpus case,
 * re-pressed 3.3 s later), holds the log never closed and that were begun
 * again, releases that hit nothing (`isDeadRelease`), and
 * cleanses that removed nothing (`COOLDOWN_ON_DISPEL_IDS`). `castMs` is the
 * press's own SPELL_CAST_SUCCESS row; `exact` says it was found (a reader
 * matches it on its millisecond), not stood in for by the START's. */
function cutHolds(
  unit: ICombatUnit,
  /** where a clipped read ends: a release whose first hit could still come
   * after it is no dead one yet — its cooldown counts as spent */
  clippedAtMs = Number.POSITIVE_INFINITY,
): Array<{
  spellId: string;
  startMs: number;
  castMs: number;
  exact: boolean;
}> {
  // An empowered press's SPELL_CAST_SUCCESS is logged after its
  // SPELL_EMPOWER_START and before the hold's END / INTERRUPT — every closed
  // hold carries exactly one (605: 1,699 of 1,699; 1215: 4,153 of 4,153) —
  // but not always on its millisecond: 0–1 ms behind on most recorders,
  // 2–50 ms on some 12.1.5 ones (1215: 183 of 4,153 holds; 605: 4 of 1,699).
  // Read on the START's own ms (±1), every cut hold of such a recorder spent
  // its cooldown in the model (T269: a Preservation Fire Breath cut twice
  // and re-pressed 1.5 s and 2.2 s later printed `back` 23 s out).
  type At = { ms: number; line: number };
  const before = (a: At, b: At) =>
    a.ms < b.ms || (a.ms === b.ms && a.line < b.line);
  const successRows = (unit.spellCastEvents ?? [])
    .filter((c) => c.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
    .map((c) => ({
      id: String(c.spellId),
      at: {
        ms: c.logLine.timestamp,
        line: (c.logLine as { lineIndex?: number }).lineIndex ?? 0,
      },
    }))
    .sort((x, y) => (before(x.at, y.at) ? -1 : before(y.at, x.at) ? 1 : 0));
  /** the first cast row of `spellId` logged at or after `from` and before
   * `until` (log order) */
  const holdCastRow = (spellId: string, from: At, until: At) =>
    successRows.find(
      (c) => c.id === spellId && !before(c.at, from) && before(c.at, until),
    )?.at.ms;
  const rowOf = (startMs: number, ms: number | undefined) =>
    ms === undefined
      ? { startMs, castMs: startMs, exact: false }
      : { startMs, castMs: ms, exact: true };
  const out = (empowerSpans(unit) ?? [])
    .filter(
      (h) =>
        h.interrupted ||
        h.level === 0 ||
        (h.endMs + DEAD_RELEASE_WINDOW_MS <= clippedAtMs &&
          isDeadRelease(unit, h)),
    )
    .map((h) => ({
      spellId: String(h.spellId),
      // in log order; a span without line indexes takes the whole of both
      // milliseconds
      ...rowOf(
        h.startMs,
        holdCastRow(
          String(h.spellId),
          { ms: h.startMs, line: h.startLine ?? -Infinity },
          { ms: h.endMs, line: h.endLine ?? Infinity },
        ),
      ),
    }));
  // …and a hold the log never closed, begun again while it could still have
  // been held (`EMPOWER_MAX_HOLD_MS`): the spell was not on cooldown at the
  // second START, so the first fired nothing. `empowerSpans` has no span for
  // it (T85, wide s0/106 r4 1:40: Eternity Surge START at 100.79 s with no
  // END or INTERRUPT, START again at 101.67 s, released 102.52 s — the first
  // printed `[PRESS] … (30s cd, back 2:05)`).
  const starts = [...(unit.empowerStarts ?? [])].sort(
    (x, y) => x.timestamp - y.timestamp,
  );
  const closed = new Set(
    (empowerSpans(unit) ?? []).map((h) => `${h.spellId}\u0000${h.startMs}`),
  );
  starts.forEach((st, i) => {
    if (closed.has(`${st.spellId}\u0000${st.timestamp}`)) return;
    const next = starts.find((n, j) => j > i && n.spellId === st.spellId);
    if (!next || next.timestamp - st.timestamp > EMPOWER_MAX_HOLD_MS) return;
    // a second START proves the spell ready only when it is a press: a
    // Stasis replay of the stored cast is not (`isStasisReplayCast`), and
    // an effect of the spell landing between the two shows the first one
    // released, its END lost (codex 85-tk-H-T85-1 #2: Dream Breath started
    // at 10 s, healing at 11 s, replayed by Stasis at 18 s — the original
    // read unreleased and its cooldown unspent)
    if (isStasisReplayCast(unit, String(next.spellId), next.timestamp)) return;
    const name = getEnglishSpellName(String(st.spellId), "");
    // a direct row only: a tick of an earlier press's DoT / HoT under the
    // same name says nothing of this one
    const landedBetween = (
      rows: ReadonlyArray<{
        spellId?: string | null;
        logLine: { timestamp: number; event?: string };
      }>,
    ) =>
      rows.some(
        (r) =>
          r.logLine.timestamp > st.timestamp &&
          r.logLine.timestamp <= next.timestamp &&
          !!r.spellId &&
          !String(r.logLine.event ?? "").includes("PERIODIC") &&
          (String(r.spellId) === String(st.spellId) ||
            (name !== "" &&
              getEnglishSpellName(String(r.spellId), "") === name)),
      );
    if (
      landedBetween(unit.healOut ?? []) ||
      landedBetween(unit.damageOut ?? [])
    )
      return;
    // its own row lies before the next START in log order (that START has
    // a row of its own, maybe in the same millisecond)
    const lineOf = (e: { timestamp: number; logLine?: unknown }): At => ({
      ms: e.timestamp,
      line: (e.logLine as { lineIndex?: number } | undefined)?.lineIndex ?? 0,
    });
    out.push({
      spellId: String(st.spellId),
      ...rowOf(
        st.timestamp,
        holdCastRow(String(st.spellId), lineOf(st), lineOf(next)),
      ),
    });
  });
  for (const c of unit.spellCastEvents ?? []) {
    const id = String(c.spellId);
    if (
      c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !COOLDOWN_ON_DISPEL_IDS.has(id)
    )
      continue;
    const at = c.logLine.timestamp;
    const dispelled = (unit.actionOut ?? []).some(
      (a) =>
        a.logLine.event === LogEvent.SPELL_DISPEL &&
        String(a.spellId) === id &&
        Math.abs(a.logLine.timestamp - at) <= COOLDOWN_ON_DISPEL_MATCH_MS,
    );
    if (!dispelled)
      out.push({ spellId: id, startMs: at, castMs: at, exact: true });
  }
  return out;
}

/** Is the cast row at `ms` the cut hold's own: its found row on its
 * millisecond, or — none found — within 1 ms of the START (codex
 * 85-tk-L5-T269-1 #1: a retry 1 ms after the cut hold's lagged row is its
 * own press). */
function rowIsCutHold(
  h: { castMs: number; exact: boolean },
  ms: number,
): boolean {
  return h.exact ? ms === h.castMs : Math.abs(ms - h.castMs) <= 1;
}

/** Of `ms` (cast-row timestamps of `spellId` by `unit`), the ones that
 * spent no cooldown (`cutHolds`: cut holds, releases that hit nothing,
 * cleanses that removed nothing): one of that spell whose own cast row is
 * this row (`rowIsCutHold`; a hold's row is the SUCCESS inside it, not the
 * START's millisecond — T269). No empower ones on a parse that carries no empower starts.
 * Such a row prints no `[PRESS]` line — the renderer's exclusion, which the
 * scan5 `offListPressLine` gate imports to pair a line with its press. */
export function unreleasedHoldMs(
  unit: ICombatUnit,
  spellId: string,
  ms: readonly number[],
): number[] {
  const cut = cutHolds(unit).filter((h) => String(h.spellId) === spellId);
  if (!cut.length) return [];
  return ms.filter((t) => cut.some((h) => rowIsCutHold(h, t)));
}

/** The instants (s from the match start) of the cast rows in `rows` that
 * are unreleased holds — `unreleasedHoldMs`'s reading, the spans built once. */
function unreleasedHoldSeconds(
  unit: ICombatUnit,
  rows: ICombatUnit["spellCastEvents"],
  matchStartMs: number,
  clippedAtMs?: number,
): number[] {
  const cut = cutHolds(unit, clippedAtMs);
  if (!cut.length) return [];
  return rows
    .filter((e) =>
      cut.some(
        (h) =>
          String(h.spellId) === String(e.spellId) &&
          rowIsCutHold(h, e.logLine.timestamp),
      ),
    )
    .map((e) => (e.logLine.timestamp - matchStartMs) / 1000);
}

/** The ledger fields needed to read an exact cooldown timeline. */
type ExactCooldownEntry = Pick<
  IMajorCooldownInfo,
  | "casts"
  | "cooldownSeconds"
  | "neverUsed"
  | "charges"
  | "isProcOnly"
  | "sharedCasts"
  | "rateWindows"
  | "chargeEffects"
>;

/**
 * When the press of `entry` at `pressSeconds` was back in hand — its
 * realised ready instant under the shared model (charges, per-press talent
 * effects, every reduction that happened, rate windows): the instant the
 * enemy cooldown timeline prints as "available again". Null when the entry
 * has no press at that instant (within 0.05 s).
 */
export function pressReadyAgainAtSeconds(
  entry: ExactCooldownEntry,
  pressSeconds: number,
): number | null {
  const press = entry.casts.find(
    (c) => Math.abs(c.timeSeconds - pressSeconds) < 0.05,
  );
  if (!press) return null;
  const ready = pressSeconds + cdRealisedSecondsUntilReady(entry, pressSeconds);
  // a buff's bonus charge in hand after the press is the spell back (T292,
  // codex -5 #3: paid 5 s, the bonus from 10 s, read back at 41 s)
  const bonusFrom = press.bonusChargeHeld?.fromSeconds;
  return bonusFrom !== undefined && bonusFrom < ready ? bonusFrom : ready;
}
/** The ledger's press rows visible at a cutoff, with the caller's boundary.
 * Effects remain in the view for consumers reading a realised cooldown. */
export function cooldownPressViewAt<
  T extends {
    casts: ReadonlyArray<{ timeSeconds: number }>;
    sharedCasts?: ReadonlyArray<{ timeSeconds: number }>;
  },
>(entry: T, tSeconds: number, includeAt: boolean): T {
  const keep = (c: { timeSeconds: number }) =>
    includeAt ? c.timeSeconds <= tSeconds : c.timeSeconds < tSeconds;
  return {
    ...entry,
    casts: entry.casts.filter(keep),
    ...(entry.sharedCasts ? { sharedCasts: entry.sharedCasts.filter(keep) } : {}),
  };
}

/** The entry with only the presses (its own and the shared ones) made
 * before `tSeconds` — a snapshot taken just before a window, the view
 * `unitCooldownAvailableAt({ before: true })` reads. Exported for the scans
 * that ask readiness the same way (scan5 t133 / t135–t138 / t289 / t316 /
 * t335 each kept a copy; T418). */
export function cooldownViewBefore<
  T extends {
    casts: ReadonlyArray<{ timeSeconds: number }>;
    sharedCasts?: ReadonlyArray<{ timeSeconds: number }>;
  },
>(entry: T, tSeconds: number): T {
  const keep = (c: { timeSeconds: number }) => c.timeSeconds < tSeconds;
  // …and without what a press left out earned: a give-back dated just
  // after the press that earned it would otherwise read that press as made
  // with the charge it gave back (codex 85-tk-L13-T538-1 #2, 7a404f6a r0:
  // the Shimmer of 86.215 s and its own Ethereal Blink second)
  const dropped = [...entry.casts, ...(entry.sharedCasts ?? [])]
    .filter((c) => !keep(c))
    .map((c) => c.timeSeconds);
  const effects = chargeEffectsOf(entry);
  const reductions = effects?.reductions?.filter(
    (r) =>
      r.earnedAtSeconds === undefined ||
      !dropped.some((t) => Math.abs(t - r.earnedAtSeconds!) < 0.001),
  );
  return {
    ...cooldownPressViewAt(entry, tSeconds, false),
    ...(effects?.reductions && reductions!.length !== effects.reductions.length
      ? { chargeEffects: { ...effects, reductions } }
      : {}),
  };
}
/**
 * "Did `unit` have `spellId` in hand at `tSeconds`" under the shared model
 * (`unitCooldownEntry` + `cdAvailableAt`); `before` drops presses at or
 * after t (a snapshot taken just before a window); `atRenderSecond` reads
 * the state at t's rendered second (`toRenderSecond`), the instant a `[RES]`
 * row printed there reads, so a press the ledger's slack brings back inside
 * the next second is not yet in hand (T356: 605 39-2 r2, Capacitor Totem
 * back at 1:59.06 read ready at 1:58.67). Undefined when DB2 has no row for
 * the spell.
 */
export function unitCooldownAvailableAt(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  tSeconds: number,
  opts?: { before?: boolean; atRenderSecond?: boolean },
): boolean | undefined {
  const entry = unitCooldownEntry(unit, combat, spellId);
  if (!entry) return undefined;
  const view = opts?.before ? cooldownViewBefore(entry, tSeconds) : entry;
  return cdAvailableAt(
    view,
    opts?.atRenderSecond ? toRenderSecond(tSeconds) : tSeconds,
  );
}

/** `unitCooldownAvailableAt` beside the action stack's answer. */
export function unitCooldownReadiness(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  tSeconds: number,
  opts?: { atRenderSecond?: boolean } & CdAsk,
): Readiness | undefined {
  const entry = unitCooldownEntry(unit, combat, spellId);
  return (
    entry &&
    cdReadiness(
      entry,
      opts?.atRenderSecond ? toRenderSecond(tSeconds) : tSeconds,
      opts,
    )
  );
}

/**
 * Proven out of hand from `fromSeconds` through `toSeconds` under the shared
 * model (`unitCooldownEntry` — talents, charges, a reset folded into the
 * press it cut short, such as Cold Snap's on Ice Block): no press of the
 * entry inside the span (one there means it was in hand), and on the view of
 * the dated presses up to `fromSeconds` it reads unavailable at both ends
 * (`cdAvailableAt`) and never comes back between them
 * (`entryAvailabilityTransitions` — a bonus charge or a free-recast window
 * can, codex 85-tk-L10-T365-1 #5: 2c68ad74 r3, Frenzied Regeneration back
 * 72.1–88 s inside two unavailable ends). A press the ledger dates only at
 * its latest (`timedAtLatest`, an aura seen after the press) is left out: it
 * went out earlier, so it cannot prove when it comes back (codex -1 #2).
 * Both ends are read at the instant, without the rendered-second slack
 * (codex -1b #2).
 * Undefined when DB2 has no row for the spell. The md-cyclone-window
 * strategic-reserve gate (GH #159 family 2, pipeline T365).
 */
export function unitCooldownDownThrough(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  fromSeconds: number,
  toSeconds: number,
): boolean | undefined {
  const entry = unitCooldownEntry(unit, combat, spellId);
  if (!entry) return undefined;
  if (
    lockCastsOf(entry).some(
      (c) => c.timeSeconds > fromSeconds && c.timeSeconds <= toSeconds,
    )
  )
    return false;
  // a press before the round's start stays: the ledger can keep it over an
  // in-round duplicate (codex -1e #2), and an answer here can only take a
  // "spent" away from its caller's own rows
  const kept = (c: ICooldownCast) =>
    c.timeSeconds <= fromSeconds && !c.timedAtLatest;
  const view = {
    ...entry,
    casts: entry.casts.filter(kept),
    ...(entry.sharedCasts
      ? { sharedCasts: entry.sharedCasts.filter(kept) }
      : {}),
  };
  // each end read at its instant itself — not through the rendered-second
  // slack, which calls a return 0.4 s after the end back by then (codex
  // 85-tk-L10-T365-1b #2: Ice Block back at 250.4 s, the window to 250 s)
  if (
    cdAvailableAt(view, fromSeconds - CD_INSTANT_SLACK_S) ||
    cdAvailableAt(view, toSeconds - CD_INSTANT_SLACK_S)
  )
    return false;
  return !entryAvailabilityTransitions(view, toSeconds).some(
    (f) => f.available && f.atSeconds > fromSeconds && f.atSeconds <= toSeconds,
  );
}

/** `unitCooldownDownThrough` beside the action stack's answer: `down` is out
 * of hand all the way, `ready` in hand somewhere; a place nobody can tell may
 * hold a return. */
export function unitCooldownThroughout(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  fromSeconds: number,
  toSeconds: number,
): Readiness | undefined {
  const down = unitCooldownDownThrough(
    unit,
    combat,
    spellId,
    fromSeconds,
    toSeconds,
  );
  if (down === undefined) return undefined;
  const entry = unitCooldownEntry(unit, combat, spellId)!;
  const holder = holderOf(entry);
  if (!stackReads("cooldown") || entry.isProcOnly) return ledgerSays(!down);
  if (!holder) return unheld(entry, !down);
  const at = (seconds: number) => combat.startTime + seconds * 1000;
  return reading(
    "cooldown",
    !down,
    stackThroughout(
      stackRoundOf(combat),
      holder.unitId,
      holder.spellId,
      at(fromSeconds),
      at(toSeconds),
    ),
    holder.unitId,
    `${holder.spellId}|${fromSeconds}–${toSeconds}`,
  );
}

/**
 * `entryAvailabilityTransitions` of a unit's button beside the action stack's
 * answer: the flips of what stands, and the stretches of them nothing but the
 * ledger speaks for. Undefined — the ledger's own flips stand — for an entry
 * the stack is not asked about.
 */
export function standingFlips(
  entry: ExactCooldownEntry & { spellId: string },
  untilSeconds: number,
  /** what the button was wherever the stack does not know */
  unknownAs?: "ready" | "down",
):
  | {
      /** `ledger`: the ledger's own, where the stack says nothing */
      flips: Array<{ atSeconds: number; available: boolean; ledger: boolean }>;
      unproven: Array<{ fromSeconds: number; toSeconds: number }>;
      /** the stack does not know it somewhere in the span */
      unknown: boolean;
    }
  | undefined {
  const holder = holderOf(entry);
  if (!stackReads("cooldown") || entry.isProcOnly) return undefined;
  if (!holder) {
    unheld(entry, true);
    return undefined;
  }
  const { startTime } = holder.combat;
  const toMs = startTime + Math.round(untilSeconds * 1000);
  const said = stackStretches(
    stackRoundOf(holder.combat),
    holder.unitId,
    holder.spellId,
    toMs,
  );
  if (!said) return undefined;
  const ledger = entryAvailabilityTransitions(entry, untilSeconds).map((f) => ({
    ...f,
    atMs: startTime + Math.round(f.atSeconds * 1000),
  }));
  const edges = [...said, ...ledger.map((f) => ({ fromMs: f.atMs }))]
    .map((e) => e.fromMs)
    .sort((a, b) => a - b);
  const flips: Array<{ atSeconds: number; available: boolean; ledger: boolean }> = [];
  const unproven: Array<{ fromSeconds: number; toSeconds: number }> = [];
  let available = true;
  let unknown = false;
  [...new Set(edges)].forEach((fromMs, i, all) => {
    const nextMs = all[i + 1] ?? toMs;
    const r = reading(
      "cooldown",
      ledger.filter((f) => f.atMs <= fromMs).at(-1)?.available ?? true,
      said.filter((x) => x.fromMs <= fromMs).at(-1),
      holder.unitId,
      `${holder.spellId}|flips|${fromMs}`,
      nextMs - fromMs,
    );
    const here = ledger.filter((f) => f.atMs === fromMs);
    // (the ledger's own number: a button the stack knows nothing of flips to
    // the bit as it does without the stack)
    const atSeconds = here.at(-1)?.atSeconds ?? (fromMs - startTime) / 1000;
    const flip = (at: number, to: boolean, isLedgers: boolean) => {
      if (to !== available)
        flips.push({ atSeconds: at, available: (available = to), ledger: isLedgers });
    };
    const open = !PROVEN.ready(r) && !PROVEN.down(r);
    if (r.said === "unknown") unknown = true;
    if (unknownAs && r.said === "unknown") {
      flip(atSeconds, unknownAs === "ready", false);
      return;
    }
    if (open) for (const f of here) flip(f.atSeconds, f.available, true);
    flip(atSeconds, STANDING.ready(r), open);
    if (open)
      unproven.push({ fromSeconds: atSeconds, toSeconds: (nextMs - startTime) / 1000 });
  });
  return { flips, unproven, unknown };
}

/**
 * The shared model's state of `spellId` at `tSeconds` read EXACTLY — no
 * rendered-second slack and no press clamped to its rendered second (0.4 s
 * left is not ready): the flips of the unit's `unitCooldownEntry` up to the
 * instant (`entryAvailabilityTransitions` — charges, per-press talent
 * effects, the on-interrupt give-back, rate windows, bonus charges).
 * `remainingS` is 0 when a charge is in hand, else the seconds to the next
 * return (every reduction that happened counts, as `[KICK] … back` reads);
 * `readySinceS` is the instant it last came back, null when it has not been
 * out (never pressed, or charges never ran out). `pressesBefore` leaves out a
 * press logged at the instant itself ("was it in hand when the cast
 * began"). Undefined when DB2 has no row for the spell. The interrupt
 * family's readiness (GH #159 family 3, pipeline T366).
 */
export function unitCooldownExactAt(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  tSeconds: number,
  opts?: { pressesBefore?: boolean },
): { remainingS: number; readySinceS: number | null } | undefined {
  const entry = unitCooldownEntry(unit, combat, spellId);
  return entry ? cooldownEntryExactAt(entry, tSeconds, opts) : undefined;
}

/** The reader's own exact "in hand just before `tSeconds`" beside the action
 * stack's answer. */
export function readinessBefore(
  cd: IMajorCooldownInfo,
  tSeconds: number,
  today: boolean,
): Readiness {
  const holder = holderOf(cd);
  if (!stackReads("cooldown")) return ledgerSays(today);
  if (!holder) return unheld(cd, today);
  const ms = holder.combat.startTime + tSeconds * 1000;
  return reading(
    "cooldown",
    today,
    stackProvider().cooldown(
      stackRoundOf(holder.combat),
      holder.unitId,
      holder.spellId,
      ms,
      holder.unitId,
    ),
    holder.unitId,
    `${holder.spellId}|${tSeconds}|before`,
  );
}

/** Read an existing ledger entry at the exact instant, on its observed
 * return history. A later press cannot spend the cooldown at this probe. */
export function cooldownEntryExactAt(
  entry: ExactCooldownEntry,
  tSeconds: number,
  opts?: { pressesBefore?: boolean },
): { remainingS: number; readySinceS: number | null } | undefined {
  // no cooldown in the row (an effect id with a duration only: Shambling
  // Rush 91807), a free-recast window the flips do not model, or a proc-only
  // entry (no button until the proc): no answer (codex 85-tk-L10-T366-1 #5 /
  // #6, -1b #5)
  if (
    !(entry.cooldownSeconds > 0) ||
    entry.isProcOnly ||
    entry.casts.some((c) => c.freeRecastUntil !== undefined)
  )
    return undefined;
  const view = cooldownPressViewAt(entry, tSeconds, !opts?.pressesBefore);
  let available = true;
  let readySinceS: number | null = null;
  let remainingS = 0;
  for (const f of entryAvailabilityTransitions(
    view,
    tSeconds + EXACT_READ_HORIZON_S,
  )) {
    // a flip at the instant itself, to well below the log's millisecond
    // (codex -1 #7: 10.096 + 24 read 7e-12 s left at 34.096 s)
    if (f.atSeconds <= tSeconds + EXACT_READ_EPS_S) {
      available = f.available;
      readySinceS = f.available ? f.atSeconds : null;
      continue;
    }
    if (!available && f.available) {
      remainingS = f.atSeconds - tSeconds;
      break;
    }
  }
  if (!available && remainingS === 0) remainingS = Number.POSITIVE_INFINITY;
  return { remainingS: available ? 0 : remainingS, readySinceS };
}
/** How far past the instant `unitCooldownExactAt` looks for the return. */
const EXACT_READ_HORIZON_S = 3600;
/** Float noise on the flips' arithmetic, far below a logged millisecond. */
const EXACT_READ_EPS_S = 1e-6;

/**
 * Availability flips of an entry up to `untilSeconds` under the shared model:
 * a single-charge entry goes out at a press made while in hand and comes
 * back at that press's realised ready instant (`pressReadyAgainAtSeconds` —
 * per-press talent effects, reductions, rate windows; a press made while
 * the model had it out re-anchors, like `chargesAvailableAt`); a
 * multi-charge one runs the sequential recharge (`chargeAvailabilityTransitions`
 * with the entry's `chargeEffects`: event reductions, resets, idle credit).
 */
export function entryAvailabilityTransitions(
  entry: ExactCooldownEntry,
  untilSeconds: number,
): Array<{ atSeconds: number; available: boolean }> {
  const presses = lockCastsOf(entry)
    .map((c) => c.timeSeconds)
    .filter((t) => t <= untilSeconds)
    .sort((a, b) => a - b);
  if ((entry.charges ?? 1) > 1) {
    const spends = chargeSpendTimesOf(entry)
      .filter((t) => t <= untilSeconds)
      .sort((a, b) => a - b);
    // on the rate windows' warped clock, like `cdAvailableAt`, and back
    if (entry.rateWindows?.length) {
      const { tau, inverse } = warpClock(entry.rateWindows);
      const view = warpedView(entry, tau);
      return chargeAvailabilityTransitions(
        spends.map(tau),
        view.cooldownSeconds,
        view.charges ?? 1,
        tau(untilSeconds),
        view.chargeEffects,
      ).map((f) => ({ ...f, atSeconds: inverse(f.atSeconds) }));
    }
    return chargeAvailabilityTransitions(
      spends,
      entry.cooldownSeconds,
      entry.charges ?? 1,
      untilSeconds,
      entry.chargeEffects,
    );
  }
  const out: Array<{ atSeconds: number; available: boolean }> = [];
  // A buff's bonus charge in hand after a press (T292) is a span of its
  // own: in at its start, out at its end when the ordinary recharge is not
  // back by then (codex 85-tk-L6-T292-6 #2: 2c68ad74 r3, pressed 17.231 s,
  // the bonus expired unused at 23.437 s, the charge back at 53.231 s)
  const plain = entry.casts.some((c) => c.bonusChargeHeld)
    ? {
        ...entry,
        casts: entry.casts.map(({ bonusChargeHeld: _b, ...c }) => c),
      }
    : entry;
  let available = true;
  let pending: Array<{ atSeconds: number; available: boolean }> = [];
  const flush = (upTo: number) => {
    for (const f of pending)
      if (f.atSeconds <= upTo && f.available !== available) {
        out.push(f);
        available = f.available;
      }
    pending = pending.filter((f) => f.atSeconds > upTo);
  };
  for (const t of presses) {
    flush(t);
    pending = [];
    // pressed while out: re-anchor on this press
    if (available) out.push({ atSeconds: t, available: false });
    available = false;
    const readyAt =
      pressReadyAgainAtSeconds(plain, t) ?? t + entry.cooldownSeconds;
    const bonus = entry.casts.find(
      (c) => Math.abs(c.timeSeconds - t) < 0.05,
    )?.bonusChargeHeld;
    if (bonus && bonus.fromSeconds < readyAt) {
      const { endSeconds } = bonusHeldEnd(bonus, lockCastsOf(entry));
      pending.push({ atSeconds: bonus.fromSeconds, available: true });
      if (endSeconds < readyAt)
        pending.push(
          { atSeconds: endSeconds, available: false },
          { atSeconds: readyAt, available: true },
        );
    } else pending.push({ atSeconds: readyAt, available: true });
  }
  flush(untilSeconds);
  return out;
}
const unitCooldownEntryCache = epochWeakMap<
  ICombatUnit,
  {
    combat: AtomicArenaCombat;
    ledger: IMajorCooldownInfo[];
    byId: Map<string, IMajorCooldownInfo | undefined>;
  }
>();

/** What one ledger entry needs from its unit besides the spell
 * (`buildCooldownEntry`): computed once per unit by `extractMajorCooldownsAll`,
 * or by `cooldownEntryContextOf` for a spell outside the ledger. */
interface ICooldownEntryContext {
  matchStartMs: number;
  matchDurationSeconds: number;
  specIdNum: number;
  talentedSpellIds: Set<string> | null;
  pvpTalentIds: Set<string>;
  replacements: ReturnType<typeof talentReplacementsOf>;
  saveRoster: ReturnType<typeof healerSaveCdRoster>;
  /** ledger-only: ids whose entry answers presses, not readiness */
  pressOnlyOffensiveIds: ReadonlySet<string>;
  /** ledger-only: ids admitted only through the spec baseline */
  baselineOnlyIds: ReadonlySet<string>;
  /** a time-clipped read (`singleRead`): the rows end here, not the round */
  clippedAtMs?: number;
}

/**
 * ONE cooldown entry: the unit's presses of `spell` (press identification —
 * variants, form re-shifts, passive procs, echo copies, duplicates, the
 * Solo Shuffle round end), the talent-resolved cooldown and charges, and
 * every per-press effect (Guardian Angel, event reductions, idle credit,
 * free recasts, buff-conditional modifiers). The ledger builds its entries
 * with it, and `unitCooldownEntry` builds the same entry for a spell the
 * ledger does not carry — so every reader of "is X back" reads one model.
 */
/**
 * The last instant a free-recast window opened by a press at `pressS` is open
 * (seconds from the match start). `windowS` from the press, or — for a window
 * the game carries as a self aura (`windowAuraId`, Death's Arrival 457343) —
 * the life of that aura when it is applied within `windowS` of the press:
 * its first REMOVED before the next APPLIED (the free press consumes it in
 * its own millisecond), or `windowS` after the APPLIED with no REMOVED. Never shorter than `windowS`
 * from the press (GH #179 batch 3c).
 */
export function freeRecastWindowEndSeconds(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  w: Pick<IFreeRecastWindow, "windowS" | "windowAuraId">,
  pressS: number,
  matchStartMs: number,
): number {
  const fromPress = pressS + w.windowS;
  if (!w.windowAuraId) return fromPress;
  const pressMs = matchStartMs + pressS * 1000;
  const own = (unit.auraEvents ?? []).filter(
    (a) =>
      a.spellId === w.windowAuraId &&
      a.destUnitId === unit.id &&
      a.timestamp >= pressMs,
  );
  const applied = own.find(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      a.timestamp <= pressMs + w.windowS * 1000,
  );
  if (!applied) return fromPress;
  const capMs = applied.timestamp + w.windowS * 1000;
  // this instance's own REMOVED: none past the next APPLIED (codex review of
  // batch 3c #2 — a later instance's REMOVED is not this one's end)
  // (in log order: a REMOVED logged after the next APPLIED of the same
  // millisecond is that one's — codex round 2)
  const from = own.indexOf(applied);
  const nextAt = own.findIndex(
    (a, k) => k > from && a.logLine.event === LogEvent.SPELL_AURA_APPLIED,
  );
  const removed = own
    .slice(from + 1, nextAt < 0 ? undefined : nextAt)
    .find((a) => a.logLine.event === LogEvent.SPELL_AURA_REMOVED);
  const endMs =
    removed && removed.timestamp <= capMs + 1000 ? removed.timestamp : capMs;
  return Math.max(fromPress, (endMs - matchStartMs) / 1000);
}

/** The ledger's "the unit holds talent `t`" for a scripted effect on a
 * cooldown: a talented spell on a resolved choice node, or a PvP talent. */
function talentHoldsFor(
  unit: ICombatUnit,
  specIdNum: number,
  talentedSpellIds: Set<string> | null,
  pvpTalentIds: Set<string>,
): (t: string) => boolean {
  return (t) =>
    (!!talentedSpellIds?.has(t) &&
      (!talentsOf(unit) ||
        choiceSelectionResolved(specIdNum, talentsOf(unit)!, t))) ||
    pvpTalentIds.has(t);
}

/** `talentHoldsFor` for one unit, as the ledger builds it — for a scan that
 * must ask the ledger's own ownership question (scan5 t316, T378 codex
 * -1b #1). */
export function unitHoldsScriptedTalent(unit: ICombatUnit, t: string): boolean {
  const sets = playerTalentIdSets(unit);
  return talentHoldsFor(
    unit,
    parseInt(unit.spec, 10),
    sets.talentedSpellIds,
    sets.pvpTalentIds,
  )(t);
}

/** Yards between two units at an instant, each placed by its own position
 * samples (`getUnitPositionAtTime` within `INTERP_MAX_GAP_MS`); undefined
 * when the log places either of them nowhere near it. The one distance the
 * teammate triggers read (`allyCooldownTriggersOf`) and scan5 `t318` prints. */
export function yardsBetweenAt(
  a: ICombatUnit,
  b: ICombatUnit,
  atMs: number,
): number | undefined {
  const pa = getUnitPositionAtTime(a, atMs, INTERP_MAX_GAP_MS);
  const pb = getUnitPositionAtTime(b, atMs, INTERP_MAX_GAP_MS);
  return pa && pb ? distanceBetween(pa, pb) : undefined;
}

/**
 * The triggers `unit`'s teammates gave its `spellId` cooldown
 * (`ALLY_CAST_COOLDOWN_REDUCTIONS`: Lead the Charge, pipeline T318) — the
 * round's other players of the unit's side, each asked for its own talents
 * the way the ledger asks (`talentHoldsFor`), inside the round only (its
 * start to `roundEndMs`: the ledger drops a press after the round's end,
 * and so does this reader).
 */
export function allyCooldownTriggersOf(
  unit: ICombatUnit,
  combat: Pick<AtomicArenaCombat, "startTime" | "endTime"> & {
    startInfo?: { bracket?: string };
    units?: Record<string, unknown> | ReadonlyArray<unknown>;
  },
  spellId: string,
): IEventTrigger[] {
  const mates = (
    (combat.units ? Object.values(combat.units) : []) as ICombatUnit[]
  ).filter((u) => u.info && u.id !== unit.id && u.reaction === unit.reaction);
  const endMs = roundEndMs(combat);
  return allyCastTriggersFor(
    spellId,
    mates.map((m) => {
      const sets = playerTalentIdSets(m);
      return {
        unit: m,
        yardsAt: (atMs: number) => yardsBetweenAt(m, unit, atMs),
        holds: talentHoldsFor(
          m,
          parseInt(m.spec, 10),
          sets.talentedSpellIds,
          sets.pvpTalentIds,
        ),
      };
    }),
    unit.spec,
  ).filter((g) => g.atMs >= combat.startTime && g.atMs <= endMs);
}

/** A successful Retreat between two buttons with separate T288 companion
 * rows corroborates both spends (GH #219, cecd30b1 r0). */
function felbladeRetreatSeparatesPresses(
  unit: ICombatUnit,
  startMs: number,
  endMs: number,
  fromSeconds: number,
  toSeconds: number,
): boolean {
  const { spellId, retreatId } = FELBLADE_RETREAT_SPENDS;
  const rows = unit.spellCastEvents.filter(
    (row) =>
      row.srcUnitId === unit.id &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      row.logLine.timestamp >= startMs &&
      row.logLine.timestamp <= endMs &&
      (row.spellId === spellId ||
        row.spellId === retreatId ||
        COMPANION_CAST_ROWS.get(row.spellId ?? "")?.includes(spellId)),
  );
  const pressAt = (seconds: number) =>
    rows.find(
      (row) =>
        row.spellId === spellId &&
        (row.logLine.timestamp - startMs) / 1000 === seconds,
    );
  const first = pressAt(fromSeconds);
  const second = pressAt(toSeconds);
  if (!first || !second) return false;

  type CastLogLine = (typeof rows)[number]["logLine"];
  const before = (a: CastLogLine, b: CastLogLine) =>
    a.timestamp < b.timestamp ||
    (a.timestamp === b.timestamp &&
      a.lineIndex !== undefined &&
      b.lineIndex !== undefined &&
      a.lineIndex < b.lineIndex);
  const retreatedBetween = rows.some(
    (row) =>
      row.spellId === retreatId &&
      before(first.logLine, row.logLine) &&
      before(row.logLine, second.logLine),
  );
  if (!retreatedBetween) return false;

  const firstHit = companionRowOf(first, rows);
  const secondHit = companionRowOf(second, rows);
  return firstHit !== undefined && secondHit !== undefined && firstHit !== secondHit;
}

/** A directly cast Time Spiral can fund a hidden Sprint whose entire
 * possible press window is inside that grant, with no other eligible press.
 * GH #220, 63312c97 r0: 46.493 s grant, Sprint in [48.708, 51.272] s. */
function hiddenSprintSpiralPresses(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  hidden: readonly ICooldownCast[],
  roundEndAtMs: number,
): ICooldownCast[] {
  const start = combat.startTime;
  const grants = unit.auraEvents.filter(
    (row) => row.spellId === "375255" && row.destUnitId === unit.id,
  );
  if (!grants.length) return [];
  const windows = hidden.map((press) => {
    const latest = start + Math.round(press.timeSeconds * 1000);
    const earliest =
      hiddenPressEarliestMs(unit, "2983", latest, roundEndAtMs) ?? -Infinity;
    return { press, latest, earliest };
  });
  const known = unit.spellCastEvents.filter(
    (row) =>
      row.spellId === "2983" &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  const free: ICooldownCast[] = [];
  for (const grant of grants) {
    const granted = grant.logLine.timestamp;
    if (
      grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      granted < start ||
      !grant.srcUnitId
    )
      continue;
    const triggerRows = combat.units[grant.srcUnitId]?.spellCastEvents.filter(
      (row) =>
        row.spellId === "374968" &&
        row.srcUnitId === grant.srcUnitId &&
        row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        row.logLine.timestamp >= start &&
        Math.abs(row.logLine.timestamp - granted) <= TIME_SPIRAL_PAIR_MS,
    );
    if (triggerRows?.length !== 1) continue;
    const castAt = triggerRows[0]!.logLine.timestamp;
    const startEarliest = Math.min(castAt, granted);
    const startLatest = Math.max(castAt, granted);
    const expires = startEarliest + TIME_SPIRAL_AURA_MS;
    // A natural expiry can be logged just after the grant's nominal end.
    // The press must fit before expiry, but a removal can still rule it out.
    const observeThrough =
      startLatest + TIME_SPIRAL_AURA_MS + AURA_EXPIRY_LOG_SLACK_MS;
    const during = (ms: number) => startEarliest <= ms && ms <= expires;
    const nextFromCaster = grants.find(
      (row) =>
        row.srcUnitId === grant.srcUnitId &&
        row.logLine.timestamp > granted &&
        row.logLine.timestamp <= roundEndAtMs,
    );
    const otherGrant = grants.some((row) => {
      if (row === grant) return false;
      const at = row.logLine.timestamp;
      return (
        (startEarliest <= at && at <= observeThrough) ||
        (at > startEarliest - TIME_SPIRAL_AURA_MS &&
          at < startEarliest &&
          (row.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
            row.logLine.event === LogEvent.SPELL_AURA_REFRESH))
      );
    });
    if (
      observeThrough > roundEndAtMs ||
      nextFromCaster?.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
      otherGrant ||
      known.some((row) => during(row.logLine.timestamp)) ||
      (unit.deathRecords ?? []).some((row) => during(row.timestamp)) ||
      (unit.actionIn ?? []).some(
        (row) =>
          row.destUnitId === unit.id &&
          row.extraSpellId === "375255" &&
          (row.logLine.event === LogEvent.SPELL_DISPEL ||
            row.logLine.event === LogEvent.SPELL_STOLEN) &&
          startEarliest <= row.logLine.timestamp &&
          row.logLine.timestamp <= observeThrough,
      )
    )
      continue;
    const candidates = windows.filter(
      (w) => w.latest >= startEarliest && w.earliest <= expires,
    );
    if (candidates.length !== 1) continue;
    const candidate = candidates[0]!;
    if (
      candidate.earliest > startLatest &&
      candidate.earliest <= candidate.latest &&
      candidate.latest < expires
    )
      free.push(candidate.press);
  }
  return free;
}

/** GH #220: the opening batch in beb7317a r0 re-stated both Sprint
 * and Sap successes. The exact same Sap had already landed on its target. */
function sprintSuccessWasRestated(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  at: number,
  index: number | undefined,
): boolean {
  if (index === undefined || !isResyncBatchAt(unit, at)) return false;
  const inBatch = (ms: number) => Math.abs(ms - at) <= RESYNC_BATCH_SPAN_MS;
  const own = unit.auraEvents.filter(
    (row) => row.srcUnitId === unit.id && row.destUnitId === unit.id,
  );
  const preparationEnd = own.find(
    (row) =>
      row.spellId === "32727" &&
      row.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      row.logLine.timestamp >= combat.startTime,
  );
  if (
    !preparationEnd ||
    !inBatch(preparationEnd.logLine.timestamp) ||
    preparationEnd.logLine.lineIndex === undefined ||
    preparationEnd.logLine.lineIndex >= index
  )
    return false;
  const sprint = own.filter((row) => row.spellId === "2983");
  const applied = sprint.find(
    (row) =>
      row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      inBatch(row.logLine.timestamp),
  );
  if (!applied) return false;
  const appliedAt = applied.logLine.timestamp;
  const end = sprint.find(
    (row) =>
      row.logLine.timestamp >= appliedAt &&
      !(row.logLine.event === LogEvent.SPELL_AURA_APPLIED && inBatch(row.logLine.timestamp)),
  );
  if (
    end?.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
    inBatch(end.logLine.timestamp)
  )
    return false;
  const endedAt = end.logLine.timestamp;
  const duration = buffFullDurationForCaster("2983", unit, appliedAt);
  const during = (ms: number) => appliedAt <= ms && ms <= endedAt;
  if (
    duration === undefined ||
    endedAt >= appliedAt + duration * 1000 - AURA_EXPIRY_LOG_SLACK_MS ||
    (unit.deathRecords ?? []).some((row) => during(row.timestamp)) ||
    (unit.actionIn ?? []).some(
      (row) =>
        row.destUnitId === unit.id &&
        row.extraSpellId === "2983" &&
        (row.logLine.event === LogEvent.SPELL_DISPEL ||
          row.logLine.event === LogEvent.SPELL_STOLEN) &&
        during(row.logLine.timestamp),
    )
  )
    return false;
  const sap = unit.spellCastEvents.filter(
    (row) =>
      row.spellId === "6770" &&
      row.srcUnitId === unit.id &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      row.logLine.timestamp >= combat.startTime &&
      row.logLine.timestamp <= at + RESYNC_BATCH_SPAN_MS,
  );
  const cast = sap[0];
  if (
    sap.length !== 1 ||
    !cast?.destUnitId ||
    !inBatch(cast.logLine.timestamp) ||
    cast.logLine.lineIndex === undefined ||
    cast.logLine.lineIndex <= index
  )
    return false;
  const target = combat.units[cast.destUnitId];
  const beforeBatch = at - RESYNC_BATCH_SPAN_MS;
  const matching = target?.auraEvents.filter(
    (row) =>
      row.spellId === "6770" &&
      row.srcUnitId === unit.id &&
      row.destUnitId === target.id &&
      row.logLine.timestamp >= combat.startTime &&
      row.logLine.timestamp <= cast.logLine.timestamp + REAPPLY_CAST_LEAD_MS &&
      (row.logLine.timestamp < beforeBatch ||
        row.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        row.logLine.event === LogEvent.SPELL_AURA_REFRESH),
  );
  return (
    matching?.length === 1 &&
    matching[0]!.logLine.timestamp < beforeBatch &&
    matching[0]!.logLine.event === LogEvent.SPELL_AURA_APPLIED
  );
}

function buildCooldownEntry(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spell: { spellId: string; name: string; tags: SpellTag[] },
  ctx: ICooldownEntryContext,
): IMajorCooldownInfo[] {
  const {
    matchStartMs,
    matchDurationSeconds,
    specIdNum,
    talentedSpellIds,
    pvpTalentIds,
    replacements,
    saveRoster,
    pressOnlyOffensiveIds,
    baselineOnlyIds,
  } = ctx;
  const procOnlyForUnit = replacements.procOnly;
  const effectData = spellEffectData[spell.spellId];
  if (!effectData) return [];

  // Talent-resolved cooldown + charge cap: the one per-spell arithmetic,
  // shared with every consumer outside the ledger (`unitCooldownOf`).
  const {
    cooldownSeconds,
    charges: baselineCharges,
    unhastedCooldownSeconds,
    hasteFactor,
  } = unitCooldownOf(unit, spell.spellId)!;

  const radiances =
    spell.spellId === "194509"
      ? radianceRows(unit, matchStartMs, roundEndMs(combat))
      : undefined;
  // A shift back into Tree of Life form while its buff runs logs a cast of
  // the cooldown's id and is no press (`isFormReshiftCast`; F15 C6 gave
  // 33891 a roster row, so the ledger reads its casts now).
  const castEvents = [
    ...(radiances ?? unit.spellCastEvents).filter(
      (e) =>
        isPressOfCooldown(e, spell.spellId, spell.name, replacements, unit) &&
        // Filter by row before merging duplicates. A paid cast can share
        // both millisecond and target with the free companion.
        (!radiances || !radianceTrigger(e, radiances)),
    ),
    // T549: the pet's press of the unit's save (`petPressedSaveRows`), by id
    // alone — a same-name button of the unit's own is another cooldown
    ...petPressedSaveRows(unit, ENEMY_ONLY_SAVE_IDS).filter((e) =>
      isPressOfCooldownById(e, spell.spellId, replacements, unit),
    ),
  ]
    .filter((e) => !isFormReshiftCast(unit, e))
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);

  const isDefOrExternal = spell.tags.includes(SpellTag.Defensive);
  const isControl = spell.tags.includes(SpellTag.Control);
  // GH #29 阶段 2b:这个门决定「这次施放要不要记下目标和目标血量」,真正想问的是
  // **这次施放有没有作用在别人身上**,而三值 tag 只能表达防御/控制两类。后果实测:
  // 强化(Power Infusion,10060)是给队友的产出 buff 却挂 Offensive tag,250 场 /
  // 312 治疗轮里 **59 条 [YOU][CD] 行全部丢掉受益人**,还印着施法者自己的血量 ——
  // 模型看不出这个大 CD 给了谁。官方 targeting 正好回答这个问题(reachesAlly),
  // 补成第三个分支即可,对原有两类逐字节无影响(纯增补)。
  const reachesSomeoneElse = reachesAlly(spell.spellId);

  const spiralEchoMs = new Set(
    timeSpiralEchoMs(
      unit,
      spell.spellId,
      castEvents.map((e) => e.logLine.timestamp),
    ),
  );
  const directHarpoonPresses =
    spell.spellId === "190925" ? new Set<ICooldownCast>() : undefined;
  const castRawCasts: ICooldownCast[] = castEvents
    .filter((e) => !isPassiveProcCast(e))
    // #36(a): an echo copy (Dream Breath 355941 etc.) is not a press — as a
    // ledger cast it would fabricate cooldown usage and corrupt
    // cdAvailableAt/chargesAvailableAt for the real spell's variants.
    .filter((e) => !COPY_CAST_IDS.has(String(e.spellId ?? "")))
    // Stasis replaying a stored spell is its copy, not a press (GH #176)
    .filter(
      (e) =>
        !isStasisReplayCast(
          unit,
          e.spellId ?? "",
          e.logLine.timestamp,
          e.logLine.lineIndex,
        ),
    )
    // nor is the row echoing a Time Spiral free press (`timeSpiralEchoMs`)
    .filter((e) => !spiralEchoMs.has(e.logLine.timestamp))
    .map((e) => {
      // T05: a press whose cast row is its landing, logged after the thing
      // it pressed went up (Havoc Metamorphosis' 200166,
      // `METAMORPHOSIS_LANDING_ID`; a logged 191427 button row is its own
      // instant, as on the enemy side, codex T05-2b), is dated at its activation
      // (`castRowActivationMs`, the start `[ENEMY CD]` prints):
      // the round cut, the readiness at an instant and the press line all
      // read it (codex B11 #1: at 52a97230 r0's deciding death the press
      // read ready, the landing still 65 ms away)
      const pressMs = castRowActivationMs(
        unit,
        String(e.spellId ?? ""),
        e.logLine.timestamp,
      );
      const timeSeconds = (pressMs - matchStartMs) / 1000;
      const cast: ICooldownCast = { timeSeconds };
      // T549 (ruling R232): a press the pet logged as its own spell
      if ("petCastSpellId" in e) cast.byPet = true;
      if (
        spell.spellId === "2983" &&
        e.srcUnitId === unit.id &&
        sprintSuccessWasRestated(unit, combat, pressMs, e.logLine.lineIndex)
      )
        cast.timedAtLatest = true;
      const pressedId = overrideVariantPressId(
        e.spellId,
        spell,
        logInstantOf(unit, e.logLine.timestamp),
      );
      if (pressedId) cast.pressedId = pressedId;
      const pressedName = overrideVariantPressName(
        e.spellId,
        spell,
        logInstantOf(unit, e.logLine.timestamp),
      );
      if (pressedName) cast.pressedName = pressedName;
      if (
        (isDefOrExternal || isControl || reachesSomeoneElse) &&
        e.destUnitId &&
        e.destUnitName &&
        e.destUnitName !== "nil"
      ) {
        cast.targetName = e.destUnitName;
        const targetUnit = combat.units?.[e.destUnitId];
        if (targetUnit) {
          // The target's HP AT THE PRESS (`hpAtPress`: the last reading
          // before the press and before the press's own heal) — user ruling
          // 2026-10-01, the A21 extension (hp-state F-R8): the two readers
          // of this field, the [UNNECESSARY] threshold
          // (`UNNECESSARY_TARGET_HP_PCT`, and the "at N% HP" it prints) and
          // the questionable-external facts, judge the press, so they read
          // the press's HP like the press line itself. It was the [STATE]
          // grid reading of the displayed second — the sample NEAREST the
          // whole second, which inside a fast drop or a heal-up can sit up
          // to a second away from the press on either side (605 files: 3
          // casts read 90 → 87, 87 → 85, 94 → 97). The heal cut of
          // `hpAtPress` never fires in this layer: no external in
          // `externalDefensiveSpellIds` lands a same-id heal at its press.
          // `→ X (N% HP)` on the cast's own line reads the same predicate;
          // the gate `checkUnnecessaryNoteHpAgreement` holds the two equal.
          // (what a pet was hit for is settled at the round's end, so a cut of
          // it does not know — and the stack prints nobody's HP)
          const hp =
            withinStack() && !targetUnit.info
              ? null
              : hpAtPress(targetUnit, e.logLine.timestamp, {
                  spellId: String(e.spellId ?? spell.spellId),
                  srcUnitId: unit.id,
                  // its cast row, for a reading logged before it (GH #225 B4)
                  presser: unit,
                });
          if (hp !== null) cast.targetHpPct = hp;
        }
      }
      const allyCopy = allyCopyRecipient(
        unit.id,
        e,
        Object.values(combat.units ?? {}),
      );
      if (allyCopy) {
        cast.allyCopyOn = allyCopy.name;
        // fact8 D23 (user ruling 2026-11-01): the wall stays on its caster
        // and the ally takes the talent's copy, whatever the cast's dest
        // named. The press's target and HP are the caster's; the copy is
        // `allyCopyOn`. It read `→ ally` with the ally's HP, an external:
        // 4b4e7442 0:19, a 29 % evoker's own 30 % wall nowhere on the page.
        cast.targetName = unit.name;
        const hp = hpAtPress(unit, e.logLine.timestamp, {
          spellId: String(e.spellId ?? spell.spellId),
          srcUnitId: unit.id,
        });
        if (hp !== null) cast.targetHpPct = hp;
        else delete cast.targetHpPct;
      }
      if (directHarpoonPresses && e.spellId === spell.spellId)
        directHarpoonPresses.add(cast);
      return cast;
    });

  // Aura-only activations (AURA_ONLY_ACTIVATION_IDS): spells with no
  // SPELL_CAST_SUCCESS line at all — the self-applied buff aura is the
  // only evidence the ability fired. Without this, `castRawCasts` above is
  // permanently empty for these ids and the ledger reports `neverUsed`
  // even when the aura is visibly up in the log (cd-ledger-rot class of
  // bug; see the constant's doc comment for the confirmed case).
  const auraRawCasts: ICooldownCast[] = auraOnlyActivationSeconds(
    unit,
    spell.spellId,
    matchStartMs,
    matchStartMs + matchDurationSeconds * 1000,
  ).map((timeSeconds) => ({ timeSeconds }));
  // A summon-applied immunity kept on the unit with no cast row (Guardian
  // of the Forgotten Queen): only a marker without Gift is a press, as the
  // `[ENEMY DEF]` line prints (`castlessImmunityPressesMs`, pipeline T566)
  const markerRawCasts: ICooldownCast[] = castlessImmunityPressesMs(
    unit,
    spell.spellId,
  )
    .filter(
      (ms) =>
        ms >= matchStartMs &&
        ms <= matchStartMs + matchDurationSeconds * 1000,
    )
    .map((ms) => ({ timeSeconds: (ms - matchStartMs) / 1000 }));
  // A press made while the unit was unseen: its row is lost, its aura shows
  // up new in the batch that re-states the unit (`hiddenPressMs`, fact3
  // D35 — an enemy rogue's Evasion under Mass Invisibility read [UNUSED]).
  // Timed at that batch, the latest it can have been — or at the unit's
  // own earlier copy of the aura on an ally (T550, `sameCasterCopyCapMs`).
  const hiddenRawCasts: ICooldownCast[] = hiddenPressMs(
    unit,
    spell.spellId,
    matchStartMs,
    matchStartMs + matchDurationSeconds * 1000,
  ).map((ms) => ({
    timeSeconds: (ms - matchStartMs) / 1000,
    timedAtLatest: true as const,
  }));

  // A Solo Shuffle round's endTime is its deciding death + 2 s, but its
  // units keep the whole between-round gap — including the NEXT round's
  // preparation phase, whose pre-gate presses (Stasis stocked before the
  // gates, Blessing of the Bronze) come back reset at the gate. Counted
  // here they were presses of this round, often 15–30 s after the real one
  // (27 presses in 27 of 1,270 rounds on every 30th archive file, mostly
  // Stasis; GH #106. parser/src/l3/compose.ts clamps endTime, the events
  // stay).
  // fact2 (2026-10-20): a cooldown the round logs no cast row of, whose
  // own effect the unit itself put on someone (ef24bfd: the unit only, not
  // its pet — `effectEvidenceCastSeconds`) — the cast row is
  // missing, the press is not (95f031ca: Binding Shot's tether and stun on
  // three of our players from the hunter, no SPELL_CAST_SUCCESS 109248 in
  // the round, and the kit said `[UNUSED]`)
  // the round's own presses decide (codex 20-F16-04 #2: a press in the next
  // round's preparation, filtered out below, switched the effect reading off
  // and the kit read `[UNUSED]`)
  // a Havoc Metamorphosis is dated at its activation (above): one whose
  // aura rose before the round-ending death and whose landing row came
  // 65 ms after it is this round's (T05, 52a97230 r0)
  const inRound = (c: ICooldownCast) => c.timeSeconds <= matchDurationSeconds;
  const effectRawCasts: ICooldownCast[] =
    !castRawCasts.some(inRound) &&
    !auraRawCasts.some(inRound) &&
    !markerRawCasts.some(inRound) &&
    !hiddenRawCasts.some(inRound)
      ? effectEvidenceCastSeconds(
          unit,
          spell.spellId,
          // T369 (codex 85-claude-b-T369-1 #2): which aura applications
          // are separate presses is decided on the stated cooldown, never
          // the rating-hasted one — a shorter spacing turned one Prayer of
          // Mending bounce into a second press
          unhastedCooldownSeconds ?? cooldownSeconds,
          combat,
        ).map((timeSeconds) => ({ timeSeconds, timedAtLatest: true as const }))
      : [];
  // Life Cocoon can lose one SUCCESS while retaining another in the same
  // round (#271 E). Read each recipient's own application, excluding
  // inferred starts and resync batches, and keep the observed cast when
  // it already identifies that activation.
  const cocoonRawCasts: ICooldownCast[] = [];
  if (RECIPIENT_AURA_PRESS_IDS.has(spell.spellId)) {
    const recipients = Object.values(combat.units ?? {});
    const existing = [...castRawCasts, ...auraRawCasts, ...hiddenRawCasts, ...effectRawCasts];
    for (const recipient of recipients) {
      // (a run is of its own rows' id: none without one)
      if (!recipient.auraEvents?.some((a) => a.spellId === spell.spellId))
        continue;
      for (const iv of buildAuraIntervals(recipient, combat)) {
        if (
          iv.spellId !== spell.spellId ||
          iv.srcUnitId !== unit.id ||
          iv.inferredStart ||
          iv.fromS < 0 ||
          iv.fromS > matchDurationSeconds
        )
          continue;
        const atMs = Math.round(matchStartMs + iv.fromS * 1000);
        if (isResyncBatchAt(recipient, atMs)) continue;
        // The generic effect fallback already proves this cast. Keep its
        // timing and fill the target only from an exact, uncontested
        // application. Another recipient's nearby row may be a re-list or
        // a separate life, so leave the target unknown in that case.
        const effect = effectRawCasts.find((c) => c.timeSeconds === iv.fromS);
        if (effect) {
          const ownApplications = (holder: ICombatUnit) =>
            (holder.auraEvents ?? []).filter(
              (row) =>
                row.spellId === spell.spellId &&
                row.srcUnitId === unit.id &&
                row.destUnitId === holder.id &&
                (row.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
                  row.logLine.event === LogEvent.SPELL_AURA_REFRESH),
            );
          if (
            ownApplications(recipient).some(
              (row) =>
                row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
                row.logLine.timestamp === atMs,
            ) &&
            !recipients.some(
              (other) =>
                other.id !== recipient.id &&
                ownApplications(other).some(
                  (row) => Math.abs(row.logLine.timestamp - atMs) <= 2_000,
                ),
            )
          )
            effect.targetName = recipient.name;
        }
        if (existing.some((c) => Math.abs(c.timeSeconds - iv.fromS) <= 2))
          continue;
        cocoonRawCasts.push({
          timeSeconds: iv.fromS,
          targetName: recipient.name,
          timedAtLatest: true,
        });
      }
    }
  }
  const rawCasts: ICooldownCast[] = [
    ...castRawCasts,
    ...cocoonRawCasts,
    ...auraRawCasts,
    ...markerRawCasts,
    ...hiddenRawCasts,
    ...effectRawCasts,
  ]
    .filter(inRound)
    .sort((a, b) => a.timeSeconds - b.timeSeconds);

  // Collapse duplicates within 2 s (an aura activation logged next to its
  // cast, a double-logged press) — except a genuine second press of a
  // multi-charge spell: two SPELL_CAST_SUCCESS lines inside the window are
  // two charges when the talent-resolved cap allows it (reliability round 3
  // W1e, f4da: Ice Barrier's second charge at +0.73 s was dropped, so the
  // model kept a charge that was spent and cd-hoarded called it ready).
  // Scripted talent effects on this cooldown (data/talentScriptedCooldowns,
  // talent impact audit 2026-09-26). Talents unknown → neither applies. A
  // talent on a choice node counts only when the loadout says WHICH entry
  // was taken (`choiceSelectionResolved`): an unresolved choice lists both
  // entries, and these effects strengthen a fact (codex review 40-FT-46:
  // node 94675 with no entry id read as Save the Day over Divine Feathers).
  const holds = talentHoldsFor(unit, specIdNum, talentedSpellIds, pvpTalentIds);
  const freeWindow = freeRecastWindowFor(spell.spellId, holds);
  const ranks = playerTalentIdSets(unit).talentRanks;
  const rankOf = (t: string) => ranks?.get(t) ?? (holds(t) ? 1 : 0);
  // Scripted event effects on this cooldown, read here already: a reset
  // between two presses makes the second one genuine however close (GH
  // #176: Ace Up Your Sleeve's Between the Eyes pressed again 0.8 s after
  // the press that reset it — folded into one, the reset had no press to
  // give back to)
  const reductions = eventReductionsFor(
    spell.spellId,
    holds,
    String(specIdNum),
    (id) => setPiecesWorn(unit, id),
  );
  const roundEndAtMs = matchStartMs + matchDurationSeconds * 1000;
  // the round's other units, for a trigger that reads what its target was
  // doing (`triggerCastIntoChannel`: Savage Momentum's Skull Bash into a
  // Penance, pipeline T241)
  const otherUnitById = (id: string) =>
    (combat.units as Record<string, ICombatUnit> | undefined)?.[id];
  // the creatures the unit owns, for the summons the log shows only through
  // the owner field (Cenarius' Guidance, GH #235)
  const ownedUnits = unitsOwnedBy(
    combat.units as Record<string, ICombatUnit> | undefined,
    unit.id,
  );
  // The unit's own triggers inside the round only, as its presses
  // (`inRound`) and its teammates' triggers (`allyCooldownTriggersOf`): a
  // Solo Shuffle round is over at its deciding death, and a trigger after it
  // — a row the shuffle unit still logs, or a summon's fade computed past
  // the end — moved the return of a press made before it (T468, GH #256
  // Cd2: 00e9d7bd r2, Stormkeeper's −3 s 0.6 s after the death printed
  // `[RES] cd:Stormkeeper(24–33s)` for 27–33 s)
  // (a use is dated by what earned it: `earnedAtMs`)
  const triggerInRound = (g: { atMs: number; earnedAtMs?: number }) =>
    (g.earnedAtMs ?? g.atMs) <= roundEndAtMs;
  // Void Metamorphosis entries and ends are counted off this unit's rows
  const formUnit =
    unit.spec === CombatUnitSpec.DemonHunter_Devourer
      ? withoutFormRestatements(
          unit,
          selfBuffIntervalsOf(unit, combat).byId.get("1217607"),
          matchStartMs,
          roundEndAtMs,
        )
      : unit;
  const resetAtSeconds = eventTriggersFor(
    formUnit,
    // a dated row (GH #193) resolves per trigger below
    reductions.filter(
      (r) =>
        typeof r.seconds !== "number" || r.seconds === Number.POSITIVE_INFINITY,
    ),
    holds,
    rankOf,
    roundEndAtMs,
  )
    .filter(triggerInRound)
    // one charge back on a one-charge pool is the whole pool back: a reset
    // (pipeline T270b, codex 85-tk-L6-T270-1 #2: Celestial Brew 10.0 s,
    // Black Ox Brew 10.8 s, Celestial Brew 11.5 s without Endless Draught —
    // the second press was folded into the first). On a pool of more, the
    // window's own charge count admits the press.
    .filter(
      (g) =>
        g.seconds === Number.POSITIVE_INFINITY &&
        (!g.oneCharge || baselineCharges <= 1),
    )
    .map((g) => (g.atMs - matchStartMs) / 1000);
  const resetBetween = (from: number, to: number) =>
    resetAtSeconds.some((r) => r >= from && r <= to);
  // A press that spent a stack of a buff that shortens its own cooldown
  // (`CONSUMED_BUFF_PRESS_COOLDOWNS`, pipeline T240): the stack's removal is
  // a second row of the log that a duplicate cast row does not have, so two
  // such presses are two presses however close (codex 85-tk-L3-T240-1 #1,
  // e0d4b250: Rushing Wind Kick 101.48 s and 103.28 s, a Thunder Focus Tea
  // stack removed beside each), and so is the row after one — its cooldown
  // was the short one (1b #2, same log: the kick 129.05 s spent the last
  // stack and the kick 130.92 s dealt damage of its own).
  const buffPressCd =
    baselineCharges <= 1
      ? consumedBuffPressCooldownFor(spell.spellId, String(specIdNum))
      : undefined;
  const buffPressMs = buffPressCd
    ? consumedBuffPressMs(unit, spell.spellId, buffPressCd)
    : [];
  const spentBuffStack = (c: ICooldownCast) =>
    buffPressMs.some(
      (ms) => Math.abs(matchStartMs + c.timeSeconds * 1000 - ms) < 1,
    );
  // Time Spiral (GH #176): the cast rows that consumed the unit's aura — a
  // press that neither spends a charge nor restarts the cooldown
  const spiralRowsMs = castRawCasts.map(
    (c) => matchStartMs + c.timeSeconds * 1000,
  );
  const spiralMs = timeSpiralFreePressMs(unit, spell.spellId, spiralRowsMs);
  const spiralFree = new Set<ICooldownCast>(
    castRawCasts.filter((c) =>
      spiralMs.some(
        (ms) => Math.abs(matchStartMs + c.timeSeconds * 1000 - ms) < 1,
      ),
    ),
  );
  if (spell.spellId === "2983" && hiddenRawCasts.length)
    for (const cast of hiddenSprintSpiralPresses(
      unit,
      combat,
      hiddenRawCasts,
      roundEndAtMs,
    ))
      spiralFree.add(cast);
  // An empowered press logs its SPELL_CAST_SUCCESS at the empower START; a
  // hold that ended in SPELL_EMPOWER_INTERRUPT went out never and started no
  // cooldown (GH #183, 605-file subsets, one-charge evokers: 0 of 872
  // released holds re-pressed within 12 s, 58 of 63 cut at level 0 and 7 of
  // 12 cut at level 1–3 were) — the same no-spend, no-restart path as a
  // Time Spiral free press. So is a release that hit nothing and a cleanse
  // that removed nothing (`cutHolds`, GH #179 batch 3b)
  const cutS = unreleasedHoldSeconds(unit, castEvents, matchStartMs, ctx.clippedAtMs);
  for (const c of castRawCasts)
    if (cutS.some((s) => Math.abs(s - c.timeSeconds) < 1e-6)) {
      c.unreleased = true;
      spiralFree.add(c);
    }
  const pressed = new Set<ICooldownCast>(castRawCasts);
  // Batch C rows (conditionalCooldownsGenerated.json): the unit's own
  // buffs that change this cooldown — read before the presses are folded,
  // which a raised charge cap and the rate-warped recharge clock decide
  const conditional = conditionalCooldownsOf(spell.spellId);
  const buffIntervals = conditional.length
    ? selfBuffIntervalsOf(unit, combat)
    : undefined;
  const carriers = buffIntervals?.byId;
  // Batch C rate rows (conditionalCooldownsGenerated.json): an aura on the
  // unit changes the speed of its recovery clock — read before the
  // event reductions, which act on that clock
  let rateWindows: IRateWindow[] | undefined;
  if (
    spell.spellId === VERDANT_EMBRACE_PRIMACY.spellId &&
    unit.spec === CombatUnitSpec.Evoker_Preservation
  ) {
    rateWindows = observedDoseRateWindows(
      unit,
      matchStartMs,
      roundEndAtMs,
      VERDANT_EMBRACE_PRIMACY,
      (stacks) =>
        1 + (VERDANT_EMBRACE_PRIMACY.hastePerStack * stacks) / (hasteFactor ?? 1),
    );
  }
  const starlord = FRENZIED_REGENERATION_STARLORD;
  if (
    spell.spellId === starlord.spellId &&
    unit.spec === CombatUnitSpec.Druid_Balance &&
    ratingHasteFactorOf(unit) !== undefined &&
    holds(starlord.talentId)
  ) {
    const rank = ranks?.get(starlord.talentId);
    if (rank) {
      // Starlord multiplies the already rating-scaled recharge clock.
      rateWindows = observedDoseRateWindows(
        unit,
        matchStartMs,
        roundEndAtMs,
        starlord,
        (stacks) => 1 + starlord.hastePerRankPerStack * rank * stacks,
        true,
      );
    }
  }
  if (
    unit.class === CombatUnitClass.DemonHunter &&
    unitHasteScaledCooldown(unit, spell.spellId)
  ) {
    const hasted = demonHunterHasteWindows(
      unit,
      selfBuffIntervalsOf(unit, combat).byId,
      matchStartMs,
      roundEndAtMs,
      holds,
    );
    if (hasted.length) rateWindows = hasted;
  }
  const hoverRates =
    spell.spellId === "358267" ? new Map<string, IRateWindow[]>() : undefined;
  for (const m of conditional) {
    if (m.kind !== "rate" || (m.spec !== undefined && m.spec !== unit.spec))
      continue;
    const ivs = carriers?.get(m.carrier) ?? [];
    if (!ivs.length) continue;
    const perStack = STACKED_RATE_CARRIERS[m.carrier];
    const windows = perStack
      ? stackedRateWindows(unit, m.carrier, ivs, perStack, matchStartMs)
      : ivs.map((iv) => ({
          fromSeconds: iv.fromS,
          toSeconds: iv.toS,
          mult: m.mult,
        }));
    // Delirium is one slowdown even when two casters' auras overlap.
    (rateWindows ??= []).push(
      ...(m.mult < 1 ? unionFixedRateWindows(windows) : windows),
    );
    if (!perStack) hoverRates?.set(m.carrier, windows);
  }
  if (hoverRates && rateWindows) {
    // GH #254, charge category 1948: Time Skip and Flow State (148,
    // +1000% and +10%) each scale recovery on top of Bronze's duration
    // multiplier (454, -15%). Temporal Burst still contributes its own rate.
    const bronze = hoverRates.get("381748");
    rateWindows.push(
      ...multiplicativeRateOverlap(hoverRates.get("404977"), bronze),
      ...multiplicativeRateOverlap(hoverRates.get("390148"), bronze),
    );
  }
  // the recharge a paid press started, on the rate-warped clock (Berserk /
  // Incarnation run Frenzied Regeneration's ×20) — event reductions and a
  // per-press base (set later) are not read here
  const paidReadyAt = (k: ICooldownCast): number => {
    if (!rateWindows) return k.timeSeconds + cooldownSeconds;
    const { tau, inverse } = warpClock(rateWindows);
    return inverse(tau(k.timeSeconds) + cooldownSeconds);
  };
  // The pool's cap at a press: a buff of the unit's own that raises it while
  // up (aura 411 by charge category, the "charges" rows of
  // conditionalCooldownsGenerated.json — pipeline T292: a Restoration
  // Druid's second Frenzied Regeneration 1.15–1.46 s after the first under
  // Call of the Elder Druid 319454, 9 of 9 such pairs in 605 + 1215, had no
  // line). Only this collapse reads it; the entry's `charges` stays the
  // standing cap.
  const capBuffs = conditionalCooldownsOf(spell.spellId).filter(
    (m): m is Extract<ConditionalMod, { kind: "charges" }> =>
      m.kind === "charges",
  );
  const capBuffIvs = capBuffs.length ? carriers : undefined;
  // One slot per buff application: `n` bonus charges, each spent once
  // (codex 85-tk-L6-T292-3 #2: one Call of the Elder Druid funded presses
  // at 18.5 and 20 s after a 17 s one)
  const capSlots = capBuffs.flatMap((m) =>
    (capBuffIvs?.get(m.carrier) ?? []).map((iv) => ({
      iv,
      n: m.n,
      left: m.n,
      spentAt: [] as number[],
    })),
  );
  const slotsAt = (s: number) =>
    capSlots.filter((k) => k.left > 0 && k.iv.fromS <= s && s <= k.iv.toS);
  const chargesAt = (s: number): number =>
    baselineCharges + slotsAt(s).reduce((n, k) => n + k.left, 0);
  const spendSlot = (c: ICooldownCast): boolean => {
    const k = slotsAt(c.timeSeconds)[0];
    if (!k) return false;
    k.left--;
    k.spentAt.push(c.timeSeconds);
    return true;
  };
  // A one-charge spell's press made while the last paid press's recharge
  // still runs, with a bonus charge in hand, spends that charge: it neither
  // restarts the recharge nor stands on its own (codex 85-tk-L6-T292-2 #1:
  // 84.249 / 85.929 s read ready at 121.929 for 120.249) — the Time Spiral
  // free-press path below anchors it. Assigned in press order, inside the
  // 2 s fold or past it (codex -3 #1, -4 #3); only where no free-recast
  // table rules the spell (`freeWindow` reads it then).
  const capFunded = new Set<ICooldownCast>();
  const fundsCap =
    capSlots.length > 0 && baselineCharges <= 1 && freeWindow === undefined;
  let lastPaid: ICooldownCast | undefined;
  const fundable = (c: ICooldownCast): boolean =>
    fundsCap &&
    lastPaid !== undefined &&
    c.timeSeconds < paidReadyAt(lastPaid) &&
    !resetBetween(lastPaid.timeSeconds, c.timeSeconds) &&
    slotsAt(c.timeSeconds).length > 0;
  const markPaid = (c: ICooldownCast): void => {
    if (fundsCap && !spiralFree.has(c) && pressed.has(c)) lastPaid = c;
  };
  const classify = (c: ICooldownCast): void => {
    if (!fundsCap || spiralFree.has(c) || !pressed.has(c)) return;
    if (fundable(c)) {
      spendSlot(c);
      capFunded.add(c);
    } else lastPaid = c;
  };
  const casts: ICooldownCast[] = [];
  for (const c of rawCasts) {
    const last = casts[casts.length - 1];
    if (!last || c.timeSeconds - last.timeSeconds > 2) {
      casts.push(c);
      classify(c);
      continue;
    }
    // a released retry after a hold never released is its own press at any
    // gap (GH #183 codex review round 5: cut 35.000, retried 35.020) — the
    // minimum gap below folds duplicate rows of one press, and the cut row
    // and the retry each carry an empower start of their own
    if (last.unreleased === true && pressed.has(c) && !c.unreleased) {
      casts.push(c);
      markPaid(c);
      continue;
    }
    // a Time Spiral free press spends no charge: not one of the window's
    // (codex review round 2: Hover 39.06 / free 40 / 40.94 s is two spends)
    // — nor is a press whose charge a full reset gave back before this one
    // (pipeline T526, GH #226 item 7, a8512cca r2: Consuming Fire at 34.626
    // s, active Metamorphosis at 34.966 s with Violent Transformation, then
    // presses at 35.256 s and 36.191 s — the press before the reset took
    // one of the window's two slots and the second press after it was
    // folded away, so the pool read a charge it had spent)
    const pressesInWindow = casts.filter(
      (k) =>
        pressed.has(k) &&
        !spiralFree.has(k) &&
        c.timeSeconds - k.timeSeconds <= 2 &&
        // (a reset after k: one in k's own millisecond comes before it, as
        // the charge simulator applies it — codex 85-tk-L13-T526-1 #1)
        !resetAtSeconds.some(
          (r) => r > k.timeSeconds && r <= c.timeSeconds,
        ),
    ).length;
    // A duplicate line at the same instant is one press, not two charges
    // (codex astra review): a human's second press lands ≥ 0.485 s later
    // on the corpus (33 kept pairs, none under 0.05 s).
    // A free-recast holder's second press is genuine too (codex review
    // 40-FT-46): Save the Day's second Leap of Faith comes 1–2 s after the
    // first in 25 of 64 raw pairs (605 files; shortest 0.05–1 s twice),
    // and a non-holder never logs two inside 30 s. One extra press per
    // 2 s — the window grants one.
    if (
      !pressed.has(c) ||
      !pressed.has(last) ||
      c.timeSeconds - last.timeSeconds < MULTI_CHARGE_MIN_GAP_S
    )
      continue;
    // under a recovery-rate window the last paid press's recharge can run
    // out inside 2 s: a press after it is a paid press of its own (codex
    // 85-tk-L6-T292-5 #1: ×20 for 17–22 s, presses 17 / 18.3 / 19.4 s —
    // the charge was back at 18.8)
    const prevPaid = rateWindows
      ? [...casts]
          .reverse()
          .find(
            (k) => pressed.has(k) && !spiralFree.has(k) && !capFunded.has(k),
          )
      : undefined;
    const otherReason =
      // GH #236: two direct Harpoon successes 1.132–1.990 s apart each
      // rooted their target, including repeat hits on the same target.
      // Keep both after the duplicate-row guard above.
      (directHarpoonPresses?.has(last) && directHarpoonPresses.has(c)) ||
      (prevPaid !== undefined && c.timeSeconds >= paidReadyAt(prevPaid)) ||
      (freeWindow !== undefined && pressesInWindow < 2) ||
      resetBetween(last.timeSeconds, c.timeSeconds) ||
      (spell.spellId === FELBLADE_RETREAT_SPENDS.spellId &&
        holds(FELBLADE_RETREAT_SPENDS.talentId) &&
        felbladeRetreatSeparatesPresses(
          unit,
          matchStartMs,
          roundEndAtMs,
          last.timeSeconds,
          c.timeSeconds,
        )) ||
      // a press spending a buff stack is its own press (T240: two
      // tea-empowered kicks inside 2 s)
      spentBuffStack(c) ||
      spentBuffStack(last) ||
      // a retry after a hold never released (GH #183 codex review: Fire
      // Breath cut at 10.3 s, pressed again at 11.5 s and released)
      last.unreleased === true ||
      // a Time Spiral free press after an ordinary one is its own press
      // (the row echoing one is out already, `timeSpiralEchoMs`)
      spiralFree.has(c) ||
      // and so is a press after a free one, which spent no charge (pipeline
      // T360, codex -1 #1, a2541aff r1: Rushing Wind Kick free at 267.191 s
      // on the Mistweaver set proc, paid at 268.687 s)
      spiralFree.has(last);
    if (
      (baselineCharges > 1 && pressesInWindow < baselineCharges) ||
      otherReason
    ) {
      casts.push(c);
      markPaid(c);
    } else if (
      baselineCharges > 1 &&
      pressesInWindow < chargesAt(c.timeSeconds)
    ) {
      // a charge spell: the raised cap admits one more press per slot
      casts.push(c);
      spendSlot(c);
    } else if (fundable(c)) {
      casts.push(c);
      spendSlot(c);
      capFunded.add(c);
    }
  }
  // pipeline T510: a free press whose row is written at its landing (Heroic
  // Leap) was made at the aura's REMOVED — the press's own instant, the one
  // its [PRESS] line prints (`timeSpiralPressInstantMs`). Set after the fold
  // above, which pairs presses by their rows; a free press spends nothing,
  // so no reading of the fold moves with it
  for (const c of spiralFree) {
    const rowMs = matchStartMs + c.timeSeconds * 1000;
    const pressMs = timeSpiralPressInstantMs(
      unit,
      spell.spellId,
      spiralRowsMs,
      spiralRowsMs.find((ms) => Math.abs(ms - rowMs) < 1) ?? rowMs,
    );
    if (pressMs !== undefined && Math.abs(pressMs - rowMs) >= 1)
      c.timeSeconds = (pressMs - matchStartMs) / 1000;
  }

  // Eradicate is a press of the Reap button that writes no cast row
  if (spell.spellId === "1226019") {
    const eradicates = eradicatePressMs(unit)
      .map((ms) => ({ timeSeconds: (ms - matchStartMs) / 1000 }))
      .filter((c) => c.timeSeconds >= 0 && inRound(c));
    casts.push(...eradicates);
    casts.sort((x, y) => x.timeSeconds - y.timeSeconds);
  }

  // Presses of another spell from the same DB2 charge pool
  // (`spendsSharedChargeOf`): not X's casts, but they spend X's charge.
  // A pool-mate's free press (a Time Spiral-encoded proc it consumed) spends
  // no charge of the pool either (pipeline T360, codex -1 #5, 1f7baf49 r1:
  // the 161.745 s Rushing Wind Kick, free on its own entry, spent Rising Sun
  // Kick's charge)
  // — and a pool-mate's companion row is no second spend (T436, codex
  // 85-tk-L3-T436-1 #3, 41a8a489 r0 0:44.327: Consuming Fire's 456640 and its
  // 452487 took two charges of Immolation Aura's pool; the player pressed
  // the "missing" charge at 0:45.408)
  const sharedEvents = unit.spellCastEvents.filter(
    (e) =>
      spendsSharedChargeOf(e, spell.spellId, unit.spec) &&
      !isNoPressRow(e, unit.spellCastEvents),
  );
  // — nor does its echo row (`timeSpiralEchoMs`, codex -1b #5)
  const poolMateFreeMs = new Set<number>();
  for (const id of new Set(sharedEvents.map((e) => e.spellId ?? ""))) {
    const rows = unit.spellCastEvents
      .filter(
        (e) =>
          e.spellId === id && e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
      )
      .map((e) => e.logLine.timestamp);
    for (const ms of [
      ...timeSpiralFreePressMs(unit, id, rows),
      ...timeSpiralEchoMs(unit, id, rows),
    ])
      poolMateFreeMs.add(ms);
  }
  const sharedCasts: ICooldownCast[] = sharedEvents
    .filter((e) => !poolMateFreeMs.has(e.logLine.timestamp))
    .map((e) => ({
      timeSeconds: (e.logLine.timestamp - matchStartMs) / 1000,
    }))
    .filter(
      (c) =>
        c.timeSeconds <= matchDurationSeconds &&
        !casts.some((k) => Math.abs(k.timeSeconds - c.timeSeconds) < 0.05),
    );

  // An on-interrupt give-back (Light of the Sun: Solar Beam −15 s when it
  // interrupts): each press's own cooldown, the number the [KICK] line and
  // the kick readiness already read (`interruptPressCooldownSeconds`). GH
  // #176: the model had none of it — 605 files, 19 Solar Beam presses it
  // called impossible, every one by a Light of the Sun holder.
  if (baselineCharges <= 1 && onInterruptReductionFor(spell.spellId, holds) > 0)
    for (const c of casts) {
      if (c.cooldownSecondsOverride !== undefined) continue;
      const own = interruptPressCooldownSeconds(
        unit,
        spell.spellId,
        matchStartMs + c.timeSeconds * 1000,
        cooldownSeconds,
      );
      if (own < cooldownSeconds) c.cooldownSecondsOverride = own;
    }

  // Two Gladiator's Badges (GH #176): two items, a cooldown each. A press
  // takes the badge that has been ready longest; it is back when either is
  // (`equippedBadgeCount`).
  if (
    spell.spellId === GLADIATOR_BADGE_SPELL_ID &&
    baselineCharges <= 1 &&
    equippedBadgeCount(unit) >= 2
  ) {
    const ready = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const c of casts) {
      const slot = ready[0]! <= ready[1]! ? 0 : 1;
      ready[slot] = c.timeSeconds + cooldownSeconds;
      c.cooldownSecondsOverride = Math.max(
        0,
        Math.min(ready[0]!, ready[1]!) - c.timeSeconds,
      );
    }
  }

  // Guardian Angel (see CUSTOM_TALENT_MODIFIERS["47788"]): every press gets
  // its own cooldown — the saved one the untouched official value, the
  // expired one 60 s from the buff's END (guardianSpiritCastCooldownSeconds).
  if (
    spell.spellId === GUARDIAN_SPIRIT_SPELL_ID &&
    talentedSpellIds?.has(GUARDIAN_ANGEL_TALENT_ID)
  ) {
    const units = Object.values(combat.units ?? {});
    for (const c of casts) {
      c.cooldownSecondsOverride = guardianSpiritCastCooldownSeconds(
        unit,
        units,
        c.timeSeconds,
        matchStartMs,
        effectiveCooldownSeconds(spell.spellId) ?? 0,
        cooldownSeconds,
      );
    }
  }

  // A press's own cooldown set by the stacks up before it (Cycle of Hatred,
  // `PER_PRESS_STACK_COOLDOWNS`): the base the event reductions start from;
  // with none to apply, the press's override
  const stackCd = PER_PRESS_STACK_COOLDOWNS[spell.spellId];
  if (
    stackCd &&
    holds(stackCd.talentSpellId) &&
    (!stackCd.requiresSet || wearsSetBonus(unit, stackCd.requiresSet)) &&
    baselineCharges <= 1
  )
    for (const c of casts) {
      if (c.cooldownSecondsOverride !== undefined) continue;
      const stacks = Math.min(
        stackCd.maxStacks,
        ownStacksBefore(
          unit,
          stackCd.auraId,
          matchStartMs +
            c.timeSeconds * 1000 +
            (stackCd.ownDoseCounts ? PER_PRESS_OWN_DOSE_MS : 0),
        ),
      );
      if (stacks <= 0) continue;
      c.baseCooldownSeconds = Math.max(
        0,
        cooldownSeconds - stackCd.secondsPerStack * stacks,
      );
    }

  // A press outside the form its cooldown belongs to starts none (Void Ray)
  for (const c of formCooldownSeconds(spell.spellId) ? casts : []) {
    const atMs = Math.round(matchStartMs + c.timeSeconds * 1000);
    const line = castEvents.find((e) => e.logLine.timestamp === atMs)?.logLine
      .lineIndex;
    if (isPressOutsideForm(formUnit, spell.spellId, { atMs, line }))
      c.cooldownSecondsOverride = 0;
  }

  // A press that spent a stack of a buff that shortens its own cooldown
  // (`CONSUMED_BUFF_PRESS_COOLDOWNS`: the tea-empowered kick): the base the
  // event reductions start from; with none to apply, the press's override
  if (buffPressCd)
    for (const c of casts) {
      if (c.cooldownSecondsOverride !== undefined || !spentBuffStack(c))
        continue;
      c.baseCooldownSeconds = Math.max(
        0,
        (c.baseCooldownSeconds ?? cooldownSeconds) - buffPressCd.seconds,
      );
    }

  // Batch C rate rows (conditionalCooldownsGenerated.json) are read below;
  // snapshot rows price a press made under one of the unit's own buffs
  // (single-charge spells): the base the event reductions start from, and
  // with none to apply the press's override (codex 20-F25-03 #2: an Outlaw
  // Sprint under Blessing of the Bronze lost the discount once Restless
  // Blades' reductions set its override). The free presses below stand on
  // the opener's priced cooldown (fact10 D6).
  const snapshotPriced = new Set<ICooldownCast>();
  if (carriers && baselineCharges <= 1)
    for (const m of conditional) {
      if (m.kind !== "snapshot") continue;
      const ivs = carriers.get(m.carrier) ?? [];
      if (!ivs.length) continue;
      const openingUntilS =
        spell.spellId === "2983" && m.carrier === SPRINT_BRONZE_AURA
          ? buffIntervals?.sprintOpeningBronzeUntilS
          : undefined;
      for (const c of casts) {
        if (c.cooldownSecondsOverride !== undefined || snapshotPriced.has(c))
          continue;
        const underOpeningBronze =
          openingUntilS !== undefined &&
          c.timeSeconds >= 0 &&
          c.timeSeconds < openingUntilS;
        if (
          !underOpeningBronze &&
          !ivs.some(
            (iv) => iv.fromS <= c.timeSeconds && c.timeSeconds <= iv.toS,
          )
        )
          continue;
        c.baseCooldownSeconds = Math.max(
          0,
          ((c.baseCooldownSeconds ?? cooldownSeconds) - (m.flatS ?? 0)) *
            (1 - (m.pct ?? 0) / 100),
        );
        snapshotPriced.add(c);
      }
    }

  // A button whose cooldown waits for its own buff to end
  // (`COOLDOWN_FROM_AURA_END`): the time the buff stood comes on top of this
  // press's own number, not of the cooldown a line states
  if (COOLDOWN_FROM_AURA_END.has(spell.spellId) && baselineCharges <= 1)
    casts.forEach((c, i) => {
      const held = auraHeldCooldownSeconds(
        unit,
        spell.spellId,
        { atSeconds: c.timeSeconds, nextAtSeconds: casts[i + 1]?.timeSeconds },
        matchStartMs,
        matchStartMs + matchDurationSeconds * 1000,
        rateWindows && warpClock(rateWindows).tau,
      );
      if (held && c.cooldownSecondsOverride === undefined)
        c.cooldownSecondsOverride =
          (c.baseCooldownSeconds ?? cooldownSeconds) + held;
    });

  // Event reductions (Storm Conduit, Lethal Calibration): each press's real
  // ready instant, from the holder's triggers and what each one gave back
  // (`eventTriggersFor` — the seconds can depend on the holder's spec and
  // on the date of the log). Single-charge spells only — a charge
  // simulation takes no per-press override.
  // Control of the Dream's idle credit rides the same per-press pass.
  const idleCap = idleCreditCapFor(spell.spellId, holds);
  // Where a bonus charge sat in hand after a paid press: from the later of
  // the press and the buff's start, to the press that spent it, else the
  // buff's end, the next press or the press's own recharge (codex -4 #1:
  // a burst opened 1.0 s after the first Frenzied Regeneration read "no
  // defensive CD available" while the bonus charge was in hand; #2: both
  // ends of the buff count)
  const bonusWindows: Array<[number, number]> = [];
  if (fundsCap)
    for (let i = 0; i < casts.length; i++) {
      const c = casts[i]!;
      if (capFunded.has(c) || spiralFree.has(c) || !pressed.has(c)) continue;
      const next = casts[i + 1];
      const limit = Math.min(
        next?.timeSeconds ?? matchDurationSeconds,
        paidReadyAt(c),
      );
      // a slot still holding a charge after the press, until its last
      // charge was spent — read from the spend times, so a later spend
      // does not erase the span it sat in hand before (codex -5 #2: paid
      // 5 / 42 s, buff 35–50 s, bonus spent at 45 s: in hand 35–41 s)
      let held: [number, number, number] | undefined;
      for (const k of capSlots) {
        if (k.spentAt.filter((t) => t <= c.timeSeconds).length >= k.n) continue;
        const from = Math.max(c.timeSeconds, k.iv.fromS);
        const exhausted = k.spentAt[k.n - 1] ?? Number.POSITIVE_INFINITY;
        const open = Math.min(k.iv.toS, paidReadyAt(c));
        const to = Math.min(open, limit, exhausted);
        if (to > from && (!held || from < held[0])) held = [from, to, open];
      }
      if (!held) continue;
      const [from, to, open] = held;
      c.bonusChargeHeld = {
        fromSeconds: from,
        toSeconds: to,
        ...(to < open ? { cutBySeconds: to, openToSeconds: open } : {}),
      };
      bonusWindows.push([from, to]);
    }
  for (const c of capFunded) {
    spiralFree.add(c);
    c.bonusChargeSpent = true;
  }
  // A teammate's talent on this cooldown (`ALLY_CAST_COOLDOWN_REDUCTIONS`:
  // Lead the Charge's Divine Steed, pipeline T318) — the same give-back as
  // the unit's own triggers, read off the teammates' casts
  const externalTriggers = [
    ...allyCooldownTriggersOf(unit, combat, spell.spellId),
    ...swiftRecallTriggers(
      unit,
      combat,
      spell.spellId,
      holds,
      roundEndAtMs,
      CD_INSTANT_SLACK_S * 1000,
    ),
  ];
  let chargeEffects: IChargeEffects | undefined;
  if (
    (reductions.length || idleCap > 0 || externalTriggers.length) &&
    baselineCharges <= 1
  ) {
    // The Thunder Focus Tea that a tea-empowered kick spent was pressed
    // before that kick, also when the two share a millisecond: the kick could
    // not have spent a stack of it otherwise. Its reset is the old
    // cooldown's, not the one this kick starts (pipeline T240, codex
    // 85-tk-L3-T240-1b #4, d0c5a35d: tea and kick both 54.923 s, the kick
    // read as back the instant it was pressed). Scoped to the buff's own
    // cast and the press that spent it — the mechanism gives the order, no
    // row order is read (1c #1: as a rule for every trigger cast it turned
    // two real Grounding Totem recasts of 18703d63 into impossible ones).
    const buffOwnerCastMs = new Set(
      buffPressCd
        ? unit.spellCastEvents
            .filter(
              (e) =>
                e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                String(e.spellId) === buffPressCd.ownerSpellId,
            )
            .map((e) => e.logLine.timestamp)
        : [],
    );
    // …and a row that says so (`triggerCastRowOrderInPressMs`): its trigger
    // cast logged before THIS entry's press of the same millisecond — the
    // first row of the entry's own id there, the one the ledger keeps (a
    // duplicate row or another target's press after the trigger is not it:
    // codex 85-tk-L8-T289-1c #1) (T289)
    const rowOrdered = reductions.filter((r) => r.triggerCastRowOrderInPressMs);
    const castRowBeforePressMs = new Set<number>();
    if (rowOrdered.length) {
      const rows = unit.spellCastEvents.filter(
        (e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
      );
      for (const r of rowOrdered)
        for (const g of rows) {
          if (!r.triggerCastIds.includes(String(g.spellId))) continue;
          const line = g.logLine.lineIndex;
          if (line === undefined) continue;
          const own = rows
            .filter(
              (p) =>
                p.logLine.timestamp === g.logLine.timestamp &&
                String(p.spellId) === spell.spellId,
            )
            .map((p) => p.logLine.lineIndex);
          if (own.length === 0 || own.some((i) => i === undefined)) continue;
          if (line < Math.min(...(own as number[])))
            castRowBeforePressMs.add(g.logLine.timestamp);
        }
    }
    const precededItsPress = (atMs: number) =>
      castRowBeforePressMs.has(atMs) ||
      (buffOwnerCastMs.has(atMs) &&
        buffPressMs.some((ms) => Math.abs(ms - atMs) < 1));
    const paidPresses = casts.filter((c) => !spiralFree.has(c));
    // the rows of a paid press of this entry, for a give-back of its instant
    const pressRowsAt = (atMs: number) =>
      paidPresses.some(
        (c) => Math.round(matchStartMs + c.timeSeconds * 1000) === atMs,
      )
        ? unit.spellCastEvents
            .filter(
              (e) =>
                e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                e.logLine.timestamp === atMs &&
                canonicalSpellId(String(e.spellId), logInstantOf(unit, atMs)) ===
                  canonicalSpellId(spell.spellId, logInstantOf(unit, atMs)),
            )
            .map((e) => ({
              spellId: e.spellId,
              lineIndex: e.logLine.lineIndex,
            }))
        : [];
    applyEventReductions(
      paidPresses,
      cooldownSeconds,
      [
        ...eventTriggersFor(
          formUnit,
          reductions,
          holds,
          rankOf,
          roundEndAtMs,
          otherUnitById,
          ownedUnits,
          matchStartMs,
        ).filter(triggerInRound),
        ...externalTriggers,
      ]
        // one stream in time order: a reader of a press's `reductions`
        // stops at the first one still ahead (`cdSecondsUntilReady`)
        .sort((x, y) => x.atMs - y.atMs)
        .map((g) => ({
          atSeconds: (g.atMs - matchStartMs) / 1000,
          seconds: g.seconds,
          ...(g.pressAtMs === undefined
            ? {}
            : { pressAtSeconds: (g.pressAtMs - matchStartMs) / 1000 }),
          ...(precededItsPress(g.atMs)
            ? { beforeOwnMsPress: true as const }
            : {}),
          // one spent from the press's own row on keeps the old reading, and
          // so does a button whose free second press is marked further down
          // (Grappling Hook, Death's Arrival): a free press would read as a
          // paid one in "was it back", and no log has such a pair on it
          ...(g.landsOnPressAfter &&
          !hasFreeRecastWindow(spell.spellId) &&
          !spentFromPressOn(g.landsOnPressAfter, pressRowsAt(g.atMs))
            ? { landsOnPressAfter: true as const }
            : {}),
        })),
      idleCap,
      rateWindows ? warpClock(rateWindows) : undefined,
    );
  } else if (reductions.length || idleCap > 0 || externalTriggers.length) {
    // a charge spell: the same triggers and credit, run through the charge
    // simulation (`IChargeEffects`) — the give-back pulls in the charge
    // recharging then; the idle credit is the time spent at full charges
    chargeEffects = {
      reductions: [
        ...eventTriggersFor(
          formUnit,
          reductions,
          holds,
          rankOf,
          roundEndAtMs,
          otherUnitById,
          ownedUnits,
          matchStartMs,
        ).filter(triggerInRound),
        ...externalTriggers,
      ]
        .sort((x, y) => x.atMs - y.atMs)
        .map((g) => ({
          atSeconds: (g.atMs - matchStartMs) / 1000,
          seconds: g.seconds,
          ...(g.oneCharge ? { oneCharge: g.oneCharge } : {}),
          // only what a press of this spell itself earned: a give-back
          // another spell's cast earned in the same millisecond stays when
          // a view leaves this spell's press out (codex 85-tk-L13-T538-2
          // #2: Keg Smash's Blackout Combo second beside a Purifying Brew)
          ...("earnedByCastIds" in g &&
          g.earnedAtMs !== undefined &&
          g.earnedByCastIds?.includes(spell.spellId)
            ? { earnedAtSeconds: (g.earnedAtMs - matchStartMs) / 1000 }
            : {}),
        })),
      ...(idleCap > 0 ? { idleCapSeconds: idleCap } : {}),
    };
  }
  // no event reduction ran: a stack-set press is its own base
  for (const c of casts)
    if (
      c.baseCooldownSeconds !== undefined &&
      c.cooldownSecondsOverride === undefined
    )
      c.cooldownSecondsOverride = c.baseCooldownSeconds;
  // Time Spiral's free press stands on the cooldown of the last press that
  // started one (on none: ready again at once); a charge spell's simulation
  // leaves it out (`chargeSpendTimesOf`).
  if (spiralFree.size) {
    let anchor: ICooldownCast | undefined;
    for (const c of casts) {
      if (!spiralFree.has(c)) {
        anchor = c;
        continue;
      }
      c.freeRecast = true;
      if (!anchor) {
        c.cooldownSecondsOverride = 0;
        continue;
      }
      c.cooldownSecondsOverride = Math.max(
        0,
        anchor.timeSeconds +
          (anchor.cooldownSecondsOverride ?? cooldownSeconds) -
          c.timeSeconds,
      );
      if (anchor.reductions) c.reductions = anchor.reductions;
      c.freeRecastOf = anchor.timeSeconds;
    }
  }

  // Free recast (Escape from Reality): the press that opens the window
  // carries it; a press inside an unused window is free and stays anchored
  // on the opener's cooldown.
  if (freeWindow) {
    let opener: ICooldownCast | undefined;
    let used = false;
    for (const c of casts) {
      if (
        opener?.freeRecastUntil !== undefined &&
        !used &&
        c.timeSeconds <= opener.freeRecastUntil
      ) {
        c.freeRecast = true;
        c.cooldownSecondsOverride =
          opener.timeSeconds +
          (opener.cooldownSecondsOverride ?? cooldownSeconds) -
          c.timeSeconds;
        // the opener's clock, not one of its own: event reductions of the
        // cooldown it never restarted stay the opener's (fact8 class 1: Deep
        // Breath read `(39–60s)` under a free press, 8 s into a 60 s cooldown)
        c.reductions = opener.reductions;
        c.freeRecastOf = opener.timeSeconds;
        if (freeWindow.kitCountsRecast) c.kitRecast = true;
        used = true;
        continue;
      }
      opener = c;
      used = false;
      c.freeRecastUntil = freeRecastWindowEndSeconds(
        unit,
        freeWindow,
        c.timeSeconds,
        matchStartMs,
      );
    }
  }

  // A bonus-charge press keeps its anchor's deadline on the clock that
  // classified it: under a recovery-rate window the wall-clock difference
  // above is not the cooldown left (codex 85-tk-L6-T292-4 #4: a paid press
  // at 17 s under ×20 for 17–18 s is back at 34 s, not 53 s)
  // — every free press, Time Spiral's too (codex -5 #4: a free Sprint at
  // 40 s after a paid one at 10 s under ×3 Deadly Pursuit for 12–22 s read
  // back at 130 s in readyWindows and 110 s in the remaining time)
  // — and a talent window's free recast (codex -6 #3: f694532a Leap of
  // Faith paid 32.552 s, Save the Day recast 33.822 s, back at 83.552 in
  // the remaining time and 83.7425 in readyWindows)
  if (rateWindows) {
    const { tau } = warpClock(rateWindows);
    for (const c of casts) {
      if (!c.freeRecast || c.freeRecastOf === undefined) continue;
      const anchor = casts.find((k) => k.timeSeconds === c.freeRecastOf);
      if (!anchor) continue;
      c.cooldownSecondsOverride = Math.max(
        0,
        tau(anchor.timeSeconds) +
          (anchor.cooldownSecondsOverride ?? cooldownSeconds) -
          tau(c.timeSeconds),
      );
    }
  }

  const readyAfter = (c: ICooldownCast): number => {
    const own = c.cooldownSecondsOverride ?? cooldownSeconds;
    if (!rateWindows) return c.timeSeconds + own;
    const { tau, inverse } = warpClock(rateWindows);
    return inverse(tau(c.timeSeconds) + own);
  };

  const availableWindows: IAvailableWindow[] = [];
  const readyWindows: IAvailableWindow[] = [];
  const procOnly =
    PROC_ONLY_ACTIVATION_IDS.has(spell.spellId) ||
    procOnlyForUnit.has(spell.spellId);

  const pushWindow = (from: number, to: number) => {
    const duration = to - from;
    // No button → never an "available" window (agy review of GH #106 step
    // 2: findCheaperDefensiveAlternatives, offensiveWindows and
    // positionAnalysis read these windows directly).
    if (procOnly || duration <= 0) return;
    const w = { fromSeconds: from, toSeconds: to, durationSeconds: duration };
    readyWindows.push(w);
    if (duration > GRACE_SECONDS) availableWindows.push(w);
  };

  // A shared-pool press closes X's window like X's own press would.
  const lockCasts = lockCastsOf({ casts, sharedCasts });
  if (lockCasts.length === 0) {
    // Never used — available the entire match
    pushWindow(0, matchDurationSeconds);
  } else {
    // Window before first cast
    pushWindow(0, lockCasts[0]!.timeSeconds);
    // Windows between casts (and from last cast to match end)
    for (let i = 0; i < lockCasts.length; i++) {
      const cdReadyAt = readyAfter(lockCasts[i]!);
      const nextCastAt =
        i + 1 < lockCasts.length
          ? lockCasts[i + 1]!.timeSeconds
          : matchDurationSeconds;
      pushWindow(cdReadyAt, nextCastAt);
    }
  }

  if (bonusWindows.length) {
    for (const [from, to] of bonusWindows) pushWindow(from, to);
    // a bonus span that touches a ready window is one stretch in hand: the
    // grace filter reads the merged span (codex 85-tk-L6-T292-7 #1:
    // b2db52b4 r3, ready to 25.472 s and the bonus to 28.046 — 2.574 s
    // alone fell under the 3 s filter)
    const merged: IAvailableWindow[] = [];
    for (const w of [...readyWindows].sort(
      (a, b) => a.fromSeconds - b.fromSeconds,
    )) {
      const prev = merged[merged.length - 1];
      if (prev && w.fromSeconds <= prev.toSeconds + 1e-9) {
        const to = Math.max(prev.toSeconds, w.toSeconds);
        merged[merged.length - 1] = {
          fromSeconds: prev.fromSeconds,
          toSeconds: to,
          durationSeconds: to - prev.fromSeconds,
        };
      } else merged.push({ ...w });
    }
    readyWindows.splice(0, readyWindows.length, ...merged);
    availableWindows.splice(
      0,
      availableWindows.length,
      ...merged.filter((w) => w.durationSeconds > GRACE_SECONDS),
    );
  }

  // Detect observed charge count: if any two consecutive casts are closer than the CD,
  // the player must have had at least 2 charges (e.g. double Pain Suppression via PvP talent).
  let maxChargesDetected = Math.max(1, baselineCharges);
  for (let i = 1; i < casts.length; i++) {
    if (casts[i].freeRecast) continue; // a free recast is not a charge
    const own = casts[i - 1].cooldownSecondsOverride ?? cooldownSeconds;
    // (time held by the spell's own buff is no reason to see a charge)
    const prevCd = COOLDOWN_FROM_AURA_END.has(spell.spellId)
      ? Math.min(own, cooldownSeconds)
      : own;
    if (casts[i].timeSeconds - casts[i - 1].timeSeconds < prevCd) {
      maxChargesDetected = Math.max(maxChargesDetected, 2);
    }
  }

  // fact4 D55 (acf0e43d 1:53): a cooldown of more than one charge is
  // available while one charge is — the [RES] ledger's own reading
  // (`cdAvailableAt`, the sequential-recharge simulation), sampled every
  // CHARGE_WINDOW_STEP_S. The cast-gap windows above are single-charge: a
  // Survival of the Fittest pressed at 0:50.8 opened no window until 2:20.8,
  // and STAYED IN said "no defensive CD available" beside a [RES] row
  // listing `Survival of the Fittest[1/2]`.
  if (baselineCharges > 1 && !procOnly && lockCasts.length > 0) {
    const view: CdAvailabilityInput = {
      cooldownSeconds,
      charges: baselineCharges,
      casts,
      neverUsed: false,
      isProcOnly: false,
      ...(sharedCasts.length > 0 ? { sharedCasts } : {}),
      ...(rateWindows ? { rateWindows } : {}),
      // the entry's own per-press effects (codex 20-F17-04 #2, 90c57b63 r3:
      // Pain Suppression back at 155 s by Protector of the Frail, its only
      // window closed at 64 s)
      ...(chargeEffects ? { chargeEffects } : {}),
    } as CdAvailabilityInput;
    availableWindows.length = 0;
    readyWindows.length = 0;
    let from: number | undefined;
    for (let t = 0; t <= matchDurationSeconds; t += CHARGE_WINDOW_STEP_S) {
      const ready = cdAvailableAt(view, t);
      if (ready && from === undefined) from = t;
      else if (!ready && from !== undefined) {
        pushWindow(from, t);
        from = undefined;
      }
    }
    if (from !== undefined) pushWindow(from, matchDurationSeconds);
  }

  const kitId = kitSpellIdOf(
    { spellId: spell.spellId, spellName: spell.name },
    unit,
  );
  const kitName =
    kitId === spell.spellId
      ? spell.name
      : getEnglishSpellName(kitId, spell.name);
  const allyReach = cooldownTalentAllyReach(
    spell.spellId,
    { talentedSpellIds, pvpTalentIds },
    Array.isArray(unit.info?.pvpTalents),
  );
  return [
    {
      spellId: spell.spellId,
      // the holder's own button (T61): a row a talent turned into another
      // pressable spell carries that spell's name, so every reader of the
      // row names it as the holder's kit does — not only the ones that ask
      // `kitSpellNameOf` (codex 85-tk-G-T61-2c #2: `readyCds=Ice Cold`
      // beside `pressedLate=Ice Block`, and four more rendered readers)
      spellName: kitName,
      ...(kitId !== spell.spellId
        ? { kitSpellId: kitId, listedSpellName: spell.name }
        : {}),
      tag: spell.tags[0] as string,
      cooldownSeconds,
      ...(unhastedCooldownSeconds !== undefined
        ? { unhastedCooldownSeconds }
        : {}),
      maxChargesDetected,
      charges: baselineCharges,
      casts,
      ...(sharedCasts.length > 0 ? { sharedCasts } : {}),
      availableWindows,
      readyWindows,
      ...(rateWindows ? { rateWindows } : {}),
      ...(chargeEffects ? { chargeEffects } : {}),
      neverUsed: casts.length === 0,
      isThroughput: spell.tags.includes(SpellTag.Offensive),
      isProcOnly: procOnly,
      ...(allyReach == null ? {} : { allyReach }),
      ...(spellAliasIds(spell.spellId, logInstantOf(combat, matchStartMs)).some(
        (id) => saveRoster?.get(id)?.responseOnly,
      ) ||
      RESPONSE_ONLY_DEFENSIVE_IDS.has(spell.spellId) ||
      pressOnlyOffensiveIds.has(spell.spellId)
        ? { responseOnly: true }
        : {}),
      ...(baselineOnlyIds.has(spell.spellId) ? { baselineOnly: true } : {}),
      ...(procOnly
        ? {}
        : (() => {
            // the corpus floor of the spec, and a held "up to N %" talent
            // (`UP_TO_COOLDOWN_REDUCTIONS`, T135): the lower of the two
            const floor = earliestCooldownSecondsFor(
              spell.spellId,
              unit.spec,
              cooldownSeconds,
              unhastedCooldownSeconds,
            );
            const upToPct = upToCooldownPctFor(spell.spellId, holds);
            const upTo =
              upToPct > 0
                ? Math.round(cooldownSeconds * (1 - upToPct / 100) * 10) / 10
                : undefined;
            const e =
              floor === undefined
                ? upTo
                : upTo === undefined
                  ? floor
                  : Math.min(floor, upTo);
            return e !== undefined && e < cooldownSeconds
              ? { earliestCooldownSeconds: e }
              : {};
          })()),
    },
  ];
}

/**
 * B138: spells that carry a Defensive tag but are NOT damage-mitigation/heal substitutes — mobility,
 * dispels, single-spell reflects, and utility. Suggesting one as a "cheaper alternative" to a major
 * survival CD is misleading (e.g. "you could have used Spirit Walk / Cauterizing Flame instead of
 * Emerald Communion"): they do not cover the same need (Cauterizing Flame does heal a little, but it
 * is a dispel; the user ruled it out of the save roster too — `not_save_role`, 2026-09-26). This set
 * answers "cheaper substitute for a wall", the save roster answers "save cooldown at all"; Stasis is in
 * both on purpose (user-signed save_role 2026-09-04, never a substitute).
 */
/**
 * fact3 D56 / D57 (2026-10-21): buttons the discovery name rule tags
 * Defensive (`DISCOVERY_TAG_RULES`, `/spirit/`) that do nothing defensive —
 * they stay on the ledger as Utility. Spiritwalker's Grace 79206: DB2 casts
 * while moving and nothing else (no reduction, absorb, immunity or heal —
 * `isSurvivalWall` false); the healer save roster already strips it for
 * Restoration (`healerSaveCdStripDefensive`). An Elemental Shaman's
 * cd-hoarded listed it as a ready major defensive and its press read
 * `cheaper available: Astral Shift` (dff2c7a6 r3 2:44).
 */
export const NOT_DEFENSIVE_BY_NAME_IDS: ReadonlySet<string> = new Set([
  "79206", // Spiritwalker's Grace
  // Shield Charge 385952 (Protection Warrior): `/shield/` — DB2 a charge
  // that damages and stuns (385954, 4 s), no reduction, absorb or immunity
  // (GH #191, user ruling 2026-11-05: Spiritwalker's Grace's precedent)
  "385952", // Shield Charge
]);

/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
// 2026-08-21 S2 corpus scan (10,682 matches): removed 8178 old Grounding Totem id (204336 kept) — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const NON_SUBSTITUTE_DEFENSIVE_IDS = new Set<string>([
  "374251", // Cauterizing Flame (Evoker) — dispel
  "370665", // Rescue (Evoker) — mobility / reposition
  "58875", // Spirit Walk (Shaman) — mobility / snare break
  "106898", // Stampeding Roar (Druid) — group mobility
  "77761", // Stampeding Roar (Bear form variant)
  "77764", // Stampeding Roar (Cat form variant)
  "370537", // Stasis (Evoker) — spell storage utility
  "204336", // Grounding Totem (Shaman) — single-spell reflect
  "79206", // Spiritwalker's Grace (Shaman) — cast-while-moving utility
  // B-tier B3a (user ruling 2026-10-06: "复仇之怒不再出现在「更便宜的保命」
  // 里"): in a Holy Paladin's hands it is a healing amplifier — a signed
  // save_role (2026-09-04), so cd-hoarded keeps it, but never the cheaper
  // substitute for a wall or an external (06bb9860 0:18: Lay on Hands at
  // 32 % "cheaper available: … Avenging Wrath"). Both ids the ledger keys it
  // under.
  "31884", // Avenging Wrath (Paladin)
]);

/**
 * #10 T5 follow-up (High-severity finding from the agy flash review; verified
 * and fixed): externals whose
 * effect is a damage-REDIRECT to the caster (target takes less, caster takes
 * the difference) are a mechanical no-op when self-cast — target === caster
 * means nothing is redirected. Suggesting one as a "cheaper alternative" in a
 * SELF-cast context (opts.castTargetIsTeammate falsy) is not just unhelpful,
 * it's actively wrong (the player could not have gained anything from it).
 * Scoped to this one verified mechanic per reviewer — do NOT expand to all
 * of EXTERNAL_DEFENSIVE_IDS without confirming each spell's actual self-cast
 * behavior (e.g. Pain Suppression/Ironbark/Guardian Spirit ARE useful
 * self-cast, they grant/heal rather than redirect).
 */
export const SELF_CAST_NOOP_EXTERNAL_IDS: ReadonlySet<string> = new Set([
  "6940", // Blessing of Sacrifice (Paladin) — damage-redirect-to-caster
  // F20 residual: the id Ultimate Sacrifice swaps in (alias of 6940,
  // `CANONICAL_SPELL_ID`). A Holy Paladin who pressed it carries 199448 as
  // his roster row's id, so 6940 alone let "(Unused: …, Blessing of
  // Sacrifice, …)" print at his own death (cap-int s1/81-1-445 2:20). Same
  // evidence as 6940: DB2 SpellMisc Attributes_1 bit 19 (Exclude Caster),
  // 0 of 35 logged casts on the caster.
  "199448",
  // GH #167 (codex 20-G167-08): the ally-only grips / redirects
  // (`ENEMY_REDIRECT_SAVE_IDS`) — on the cooldown ledger as rows of their
  // own, and as bare a "ready" there as Blessing of Sacrifice. DB2 SpellMisc
  // Attributes_1 bit 19 (Exclude Caster) on both; casts all on an ally.
  "3411", // Intervene — 596 casts
  "73325", // Leap of Faith — 648 casts
]);

/**
 * #25-1 (2026-08-19) same-predicate guard annotation for cooldown LEDGER
 * surfaces — renderers that list every player's ready/onCd as neutral facts
 * (momentSnapshot's cd-ledger, eval explore's cdLines). Reviewer-verified
 * failure (60ab1e8f @8:25, promptVersion 24): a bare "ready: Blessing of
 * Sacrifice" on the dying player's OWN row reads as "could have saved
 * themself", which is mechanically false (self-cast redirects nothing). The
 * fact itself must stay — the same "ready" is genuinely actionable toward a
 * dying TEAMMATE — so ledger surfaces annotate instead of filter. Filtering
 * call sites (cheaper-alternative, [DEATH] Unused, death candidates) keep
 * consuming the set directly; every ledger-style renderer takes its display
 * name from here so the annotation cannot drift per surface.
 */
export function selfCastNoopAnnotatedName(
  cd: {
    spellId: string;
    spellName: string;
  },
  /** UI language (spec 6.5). Every current caller (momentSnapshot's ledger
   * facts, eval explore) is a data path and keeps the zh default. */
  lang: "zh" | "en" = "zh",
): string {
  if (!SELF_CAST_NOOP_EXTERNAL_IDS.has(cd.spellId)) return cd.spellName;
  return lang === "en"
    ? `${cd.spellName} (ally-only, cannot self-cast)`
    : `${cd.spellName}(仅可施于队友,不可自保)`;
}

/**
 * Self throughput-EMPOWER CDs that are tagged 'Defensive' in classMetadata but are NOT survival responses —
 * they empower the caster's own throughput (e.g. Apotheosis empowers Holy Words to pump team healing). There
 * is no "cheaper" substitute for the empower and a self-heal cannot replace it, so they must never receive a
 * `cheaper available:` note. Follow-up to B138/B142 (surfaced by the 2026-07-02 meta-eval).
 */
export const THROUGHPUT_EMPOWER_DEFENSIVE_IDS = new Set<string>(
  CURATED_ABILITY_FACTS.filter((f) => f.kind === "throughput_role").map(
    (f) => f.id,
  ),
);

/**
 * fact4 D45 / D58 (2026-10-23): the healer save roster's heal amplifiers —
 * a `save_role` cooldown whose official profile is silent because it
 * empowers the next heal or casts another one (Nature's Swiftness,
 * Evangelism, Stasis, Convoke the Spirits …) helps whoever that heal lands
 * on, an ally included; read as self-only it was filed "a never-used
 * self-only defensive, correctly HELD". Not the roster's self-only saves:
 * a `responseOnly` entry (Barkskin, Frenzied Regeneration — user ruling
 * 2026-09-24 「算救人 但是只能是自己」) or an official self wall
 * (`isSurvivalWall`: Fortifying Brew).
 */
const SAVE_ROLE_NOT_RESPONSE_ONLY_IDS: ReadonlySet<string> = new Set(
  CURATED_ABILITY_FACTS.filter(
    (f) => f.kind === "save_role" && !f.responseOnly,
  ).map((f) => f.id),
);
/** Asked at call time: `isSurvivalWall` reads the official profile, which
 * is loaded after this module (`ensureAnalysisData`). */
export function saveRoleReachesAlly(spellId: string): boolean {
  return (
    SAVE_ROLE_NOT_RESPONSE_ONLY_IDS.has(spellId) && !isSurvivalWall(spellId)
  );
}

/**
 * F166 / review C2: given a defensive cast `cd`, return the names of strictly-cheaper
 * (shorter-cooldown) defensive tools that were available at `atSeconds`.
 *
 * Throughput cooldowns (Offensive-tagged, e.g. Power Infusion) are excluded — a healer
 * burning a survival CD did not have a "cheaper" alternative in a burst/throughput CD,
 * and suggesting one is misleading. The cast itself and tools on cooldown are excluded.
 * B138: mobility/dispel/utility "defensives" (NON_SUBSTITUTE_DEFENSIVE_IDS) are also excluded —
 * they can't substitute for a damage-mitigation/heal cooldown.
 * #10 T5 follow-up: in a SELF-cast context (opts.castTargetIsTeammate falsy), damage-redirect
 * externals (SELF_CAST_NOOP_EXTERNAL_IDS, e.g. Blessing of Sacrifice) are also excluded — they
 * are a mechanical no-op when the caster targets themself.
 */
export function findCheaperDefensiveAlternatives(
  cd: IMajorCooldownInfo,
  ownerCDs: IMajorCooldownInfo[],
  atSeconds: number,
  opts: {
    /** N9: this press is explicitly credited with breaking the caster's CC. */
    shieldBrokeCc?: boolean;
    castTargetIsTeammate?: boolean;
    /** Set for a group save with no cast target (Aura Mastery) pressed
     * while the caster was the only friendly under fire: the group it
     * covered needed nothing but the caster's own save, so a tool that only
     * helps ANOTHER unit (`SELF_CAST_NOOP_EXTERNAL_IDS`) had nobody to go on
     * (user ruling U-T2, 2026-10-06: Blessing of Sacrifice cannot be put on
     * the caster and is not offered then). */
    onlyCasterUnderFire?: boolean;
    /** Set when the caster was stunned at this cast (strictly inside the
     * stun, or the stun this very cast ended): only buttons the game lets a
     * stunned player press are alternatives (triage enemy-def F-E20). */
    stunnedCaster?: {
      pvpTalentIds: ReadonlySet<string>;
      /** the stuns the caster was under, when the alternative would be
       * cast on the caster itself (`usableWhileStunned`'s third argument) */
      selfCastUnderStuns?: readonly string[];
    };
    /** B-tier B3a (user ruling 2026-10-06): does this alternative's school
     * cover what the cast's recipient was being hit with — cd-hoarded's rule
     * at the press (`saveCoversPressureOn`, built by the caller, which knows
     * the recipient). A school-limited save that fails it is not offered
     * (fe1a9355 4:52: Blessing of Spellwarding against 58 % physical). Absent
     * ⇒ no school gate (no known recipient, hand-built fixtures). */
    coversSchool?: (spellId: string) => boolean;
    /** T100 (fact13 D15): could the caster not press this alternative at
     * the cast — a silence it does not cast through, a kick lockout on its
     * school (`spellPressBlockedAt`, built by the caller, which knows the
     * enemies). Absent ⇒ no such gate (hand-built fixtures). */
    pressBlocked?: (spellId: string) => boolean;
    /** Is this ready button no damage wall in its holder's hand over the
     * round (an Aura Mastery under Concentration Aura: the silence /
     * interrupt immunity — `isNoWallButtonOf`, ruling R53)? Such a button is
     * no cheaper DEFENSIVE to have pressed (assembly review
     * 80-PIPE-170c-B156, the reader sweep). */
    isNoWall?: (spellId: string) => boolean;
    /** T440 (codex 85-tk-L3-T440-1 #2, 1f72854f r3 0:13): a defensive cast
     * ON AN ENEMY (Touch of Karma) is an alternative only with a living
     * enemy in its reach at the cast (`enemyTargetReaches`, built by the
     * caller, which knows the enemies). Absent ⇒ no such gate. */
    hasTarget?: (spellId: string) => boolean;
  } = {},
): string[] {
  // Nothing was chosen when a proc fired, so there is no "cheaper" choice to
  // point at; and a proc is never the cheaper choice (round 3 N5).
  if (cdIsProcOnly(cd)) return [];
  return ownerCDs
    .filter(
      (other) =>
        other.spellId !== cd.spellId &&
        // Divine Protection (Holy or Retribution) does not replace a
        // credited Divine Shield break, even when usable while stunned.
        !(
          opts.shieldBrokeCc &&
          cd.spellId === DIVINE_SHIELD_SPELL_ID &&
          (other.spellId === "498" || other.spellId === "403876")
        ) &&
        other.tag === "Defensive" &&
        !other.isThroughput &&
        // T440 (GH #225 R5, user ruling 2026-12-02): a ready button owned on
        // the spec baseline alone (`baselineOnly`) IS offered — skipped, the
        // note depended on a press later in the round (e878f487 0:23: Divine
        // Protection offered or not by a press after 2:17, beside a [RES]
        // row listing it ready). P-W6 blocks only the positive accusation.
        !cdIsProcOnly(other) &&
        // Feign Death is a response only (ruling 2026-09-30 A9-3) and never
        // the button to coach — codex review of H15. Deliberately NOT every
        // `responseOnly` entry: the healer roster's Barkskin / Frenzied
        // Regeneration (2026-09-25 「不指控」) would lose 507 `cheaper
        // available:` mentions on the 605 files, which that ruling did not
        // decide — left for the user.
        !RESPONSE_ONLY_DEFENSIVE_IDS.has(other.spellId) &&
        opts.isNoWall?.(other.spellId) !== true &&
        opts.hasTarget?.(other.spellId) !== false &&
        // User ruling P-FU-b7-DS (2026-10-06): Divine Shield is never the
        // "cheaper" choice — the cost-norm sign-off book says it (and Ice
        // Block, the same entry) is "too costly to coach as a routine
        // answer, a last resort under lethal threat" (`costNormPhrase`, the
        // predicate cc-avoidable and cd-waste already read). The ruling came
        // when U-T1 made it pressable under a stun; it holds stunned or not.
        costNormPhrase(other.spellId) === null &&
        !NON_SUBSTITUTE_DEFENSIVE_IDS.has(other.spellId) &&
        (opts.coversSchool?.(other.spellId) ?? true) &&
        other.cooldownSeconds < cd.cooldownSeconds &&
        // T464 (codex 85-tk-L3-T440-1 #6): ready AT the press — a stretch
        // of any length (`readyWindows`), not one that sat ready for
        // `GRACE_SECONDS` (`availableWindows`): a button pressed 2.5 s
        // into the round was in hand at a press 1 s in.
        (other.readyWindows ?? other.availableWindows).some(
          (w) => atSeconds >= w.fromSeconds && atSeconds <= w.toSeconds,
        ) &&
        // A multi-charge button's stretches are sampled with the render
        // slack (`cdAvailableAt` answers for t + `CD_INSTANT_SLACK_S`), so
        // one opens up to that long before the charge is back: such a
        // button is asked at the press's own instant as well (codex
        // 85-tk-L8-T464-1 #2: Survival of the Fittest named at 100.2 s for
        // a charge back at 100.4 s).
        (((other.charges ?? 1) <= 1 && !stackReads("cooldown")) ||
          sayingHeld().ready(
            cdReadiness(other, atSeconds, { button: true, exact: true }),
          )) &&
        // H11: a self-only tool can't help a teammate — only suggest it when the cast that's
        // being annotated targeted the owner themself. GH #36 item 4 (2026-08-27): the
        // "can it reach the teammate" fact is `canHelpAnotherUnit` (official targeting +
        // team-heal registry), no longer the 15-entry hand list EXTERNAL_DEFENSIVE_IDS —
        // that list could never suggest Tranquility / Divine Hymn / Revival (officially
        // ally-reaching, unlisted), a false-negative shape recorded in GH #30 C1.
        // Throughput-empower CDs stay out as ALTERNATIVES too: `canHelpAnotherUnit` counts
        // Apotheosis as helping an ally (it does, indirectly), but "press Apotheosis
        // instead of Pain Suppression" is not a cheaper substitute for a mitigation cast.
        (!opts.castTargetIsTeammate ||
          (cdCanHelpAnotherUnit(other) &&
            !THROUGHPUT_EMPOWER_DEFENSIVE_IDS.has(other.spellId))) &&
        // Self-cast context: exclude damage-redirect externals that do nothing when
        // caster === target (verified mechanic, not a broad External exclusion).
        // U-T2: the same when a group save answered the caster's own danger only.
        ((!!opts.castTargetIsTeammate && !opts.onlyCasterUnderFire) ||
          !SELF_CAST_NOOP_EXTERNAL_IDS.has(other.spellId)) &&
        // R214: the cheaper-defensive note never offers a big life-saving
        // immunity as a press through the stun
        (!opts.stunnedCaster ||
          usableWhileStunnedInJudgment(
            other.spellId,
            opts.stunnedCaster.pvpTalentIds,
            opts.stunnedCaster.selfCastUnderStuns,
          )) &&
        !(opts.pressBlocked?.(other.spellId) ?? false),
    )
    .map((other) => other.spellName);
}

// Minimal shape of IEnemyCDTimeline needed for timing classification.
// Defined locally to avoid a circular import (enemyCDs.ts already imports from cooldowns.ts).
interface IBurstWindow {
  fromSeconds: number;
  toSeconds: number;
}
interface ISingleEnemyCDCast {
  spellName: string;
  castTimeSeconds: number;
  buffEndSeconds: number;
  refusedAtPress?: true;
}
export interface IEnemyCDTimelineForTiming {
  alignedBurstWindows: readonly IBurstWindow[];
  players: ReadonlyArray<{
    readonly offensiveCDs: ReadonlyArray<ISingleEnemyCDCast>;
  }>;
}

/** How many seconds before a burst window a defensive can be cast and still be
 * "Early/pre-wall". Exported (2026-08-11, DEFENSIVE-003): candidateFindings'
 * slow-defensive-response counts a cast inside this same grace span as a
 * (pre-wall) reaction — one fact, one predicate; see docs/predicate-index.md. */
// GH #36 item 1 (measured 2026-08-27, user ruling 2026-08-29: keep 5 / 8 / 3).
// 300 matches / 4,268 healer-owner defensive casts through annotateDefensiveTimings:
// Optimal 56.5 % · Unknown 18.6 % · Late 13.4 % · Early 7.3 % · Reactive 3.9 % · Unnecessary 0.4 %.
// PRE_WALL 5 s — seconds to the next window start (n=1,532): density 0–2 s 80/s ·
//   2–5 s 57/s · 5–8 s 57/s · 8–12 s 45/s; no break at 5 (cutting at 8 adds 55 % Early).
// LATE_WINDOW 8 s — seconds since the previous window end (n=1,748): 0–2 s 95/s ·
//   2–5 s 84/s · 5–8 s 55/s · 8–12 s 53/s; the only edge is at 5 s, 8 sits mid-plateau
//   (5 s would drop Late by 29 %, 12 s add 213). Kept at 8 as a game-semantics call.
// TIMING_DAMAGE_WINDOW 3 s / REACTIVE_RATIO 1.75 — before/after damage ratio for
//   step-3 casts (before > 50 k): ±3 s n=258, p50 2.35, 64 % exceed 1.75; ±2 s 67 %,
//   ±5 s 54 % — mildly window-sensitive. These labels reach the desktop key-moments
//   card and two predicates (death.ts Early gate, healerMetrics), NOT the single-shot
//   prompt (criticalMoments deleted 2026-09-05; the SPEC BASELINES aggregate line was
//   measured inert, 120 agy calls). Re-run the distribution script before moving any.
export const PRE_WALL_SECONDS = 5;
/** How many seconds after a burst window ends before a defensive is classified "Late" */
export const LATE_WINDOW_SECONDS = 8;
/** Damage curve window for fallback classification */
export const TIMING_DAMAGE_WINDOW_S = 3;
/** Ratio threshold: if damage before cast is this much higher than after, classify as Reactive */
const REACTIVE_RATIO = 1.75;

/**
 * How much damage inside a single damage window (TIMING_DAMAGE_WINDOW_S seconds)
 * counts as "under pressure". Two checks share this one number: the Reactive
 * check uses it to ask "was the target already eating a spike before the cast?"
 * (dmgBefore > threshold); 17a's Unnecessary check is its **negation** — asking
 * "was the target eating no spike either side of the cast?" (both < threshold).
 * A gate predicate IS the spec: a magnitude criterion may exist in exactly one
 * place; two sites must never each hardcode their own 50_000.
 */
export const TIMING_SPIKE_THRESHOLD = 50_000;

/**
 * Sum of `Math.abs(effectiveAmount)` for damage-taken events whose timestamp falls in
 * [fromMs, toMs). Shared window-sum arithmetic for both the Reactive spike check (caster's
 * damageIn) and the Unnecessary no-pressure check (target's damageIn, or the caster's as a
 * fallback) — same predicate, only the unit and window position differ.
 * Health the unit's own side moved onto it is no damage it took
 * (`isRedistributedDamageRow`, pipeline T223; codex 85-tk-WIN-T223-1 #2).
 */
function sumDamageInWindow(
  unit: Pick<ICombatUnit, "id" | "reaction" | "damageIn">,
  fromMs: number,
  toMs: number,
  sides?: RosterSides,
): number {
  return unit.damageIn
    .filter(
      (d) =>
        d.logLine.timestamp >= fromMs &&
        d.logLine.timestamp < toMs &&
        !isRedistributedDamageRow(unit, d, sides),
    )
    .reduce((sum, d) => sum + Math.abs(d.effectiveAmount), 0);
}

/**
 * Threshold for 17a's sixth tier (Unnecessary): the target counts as "under no
 * pressure" only at HP% ≥ this value.
 *
 * **This number is NOT corpus-derived.** It is a prior chosen when 17a was
 * designed — `docs/BACKLOG.md`'s 17a block says so in as many words: *"is a
 * prior value, pending user testing for tuning"*. The 794-match scan this
 * comment used to cite was an OCCURRENCE measurement that took 80 as one of its
 * **input** filter conditions (`docs/superpowers/plans/2026-07-30-counterfactual.md`,
 * the `targetHpPct >= UNNECESSARY_TARGET_HP_PCT` condition) and reported how
 * often all three negation conditions co-occur — 0.52%, 25/4780 external casts.
 * A scan that counts how many rows satisfy X cannot also be the derivation of X.
 *
 * Corrected 2026-08-17 (docs/coaching-grounding-audit.md §D4): the previous
 * wording claimed *"Derived from corpus evidence … not from guesswork"* and
 * cited a "task-3 report". That report does not exist — the file now sitting at
 * `.superpowers/sdd/task-3-report.md` is an unrelated leftover about dev:ui
 * scene routing. A false provenance is worse than none: it tells the next
 * reader the value is already grounded and stops them from grounding it.
 *
 * To actually ground it, measure the thing the tier claims — of the casts this
 * flags as "Unnecessary", how many were genuinely unforced — and sign the
 * resulting value the way `data/mitigationVerdicts.ts` does. Until then treat
 * it as an unvalidated prior.
 */
export const UNNECESSARY_TARGET_HP_PCT = 80;

/** 防御类 tag 的集合。2026-08-22 起只有一个成员:`External` 这个枚举值被删了
 *  (见 data/spellTypes.ts 的说明——它从无生产者,却让 8 处判据看着像三选一)。
 *  保留集合形态是因为 5 个 import 消费者 + 4 处内联判据共用它这一个定义。 */
export const DEFENSIVE_TAGS = new Set<string>([SpellTag.Defensive]);

/**
 * Annotates each cast on Defensive/External cooldowns with a timing label:
 *   Optimal — cast during an aligned burst window
 *   Early   — cast within PRE_WALL_SECONDS before a burst window (pre-wall, may be intentional)
 *   Late    — cast within LATE_WINDOW_SECONDS after a burst window ended
 *   Reactive — no nearby burst window, but damage curve shows the spike already peaked at cast time
 *   Unnecessary — 17a: EXTERNAL_DEFENSIVE_IDS only. No burst signal, target HP already
 *     ≥UNNECESSARY_TARGET_HP_PCT, and neither the target nor (when unresolvable) the
 *     caster shows a nearby damage spike — the external was thrown with nothing to answer.
 *   Unknown — no burst signal and no clear damage curve pattern
 *
 * Offensive CDs are left unlabelled (timingLabel stays undefined).
 * Mutates the cast objects in-place and returns the same array.
 */
export function annotateDefensiveTimings(
  cooldowns: IMajorCooldownInfo[],
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  enemyCDTimeline: IEnemyCDTimelineForTiming,
): IMajorCooldownInfo[] {
  const matchStartMs = combat.startTime;
  const timingSides = buildRosterSides(Object.values(combat.units ?? {}));

  // a press the game refused (T29) ran no effect to time a defensive against
  const allSingleCDs = enemyCDTimeline.players.flatMap((p) =>
    p.offensiveCDs.filter((c) => !c.refusedAtPress),
  );

  for (const cd of cooldowns) {
    if (!DEFENSIVE_TAGS.has(cd.tag)) continue;
    // A proc-only entry's casts are aura activations — nobody timed them
    // (reliability round 3 N5: Renewing Blaze labelled "cast during burst").
    if (cdIsProcOnly(cd)) continue;

    for (const cast of cd.casts) {
      const t = cast.timeSeconds;

      // ── 1. Aligned burst window ────────────────────────────────────────────
      let bestAligned: { label: DefensiveTimingLabel; context: string } | null =
        null;
      for (const w of enemyCDTimeline.alignedBurstWindows) {
        if (t >= w.fromSeconds && t <= w.toSeconds) {
          bestAligned = {
            label: "Optimal",
            context: `cast during burst window ${fmtTime(w.fromSeconds)}–${fmtTime(w.toSeconds)}`,
          };
          break; // Optimal is the highest tier, stop searching
        }
        if (t >= w.fromSeconds - PRE_WALL_SECONDS && t < w.fromSeconds) {
          if (!bestAligned || bestAligned.label === "Late") {
            bestAligned = {
              label: "Early",
              context: `cast ${(w.fromSeconds - t).toFixed(1)}s before burst window at ${fmtTime(w.fromSeconds)} — possible pre-wall`,
            };
          }
        }
        if (t > w.toSeconds && t <= w.toSeconds + LATE_WINDOW_SECONDS) {
          if (!bestAligned) {
            bestAligned = {
              label: "Late",
              context: `cast ${(t - w.toSeconds).toFixed(1)}s after burst window ended at ${fmtTime(w.toSeconds)}`,
            };
          }
        }
      }

      if (bestAligned) {
        cast.timingLabel = bestAligned.label;
        cast.timingContext = bestAligned.context;
        continue;
      }

      // ── 2. Single-enemy offensive CD active during cast ────────────────────
      let bestSingle: { label: DefensiveTimingLabel; context: string } | null =
        null;
      for (const ec of allSingleCDs) {
        if (t >= ec.castTimeSeconds && t <= ec.buffEndSeconds) {
          bestSingle = {
            label: "Optimal",
            context: `cast during enemy ${ec.spellName} active ${fmtTime(ec.castTimeSeconds)}–${fmtTime(ec.buffEndSeconds)}`,
          };
          break; // Optimal stops search
        }
        if (
          t >= ec.castTimeSeconds - PRE_WALL_SECONDS &&
          t < ec.castTimeSeconds
        ) {
          if (!bestSingle || bestSingle.label === "Late") {
            bestSingle = {
              label: "Early",
              context: `cast ${(ec.castTimeSeconds - t).toFixed(1)}s before enemy ${ec.spellName} at ${fmtTime(ec.castTimeSeconds)} — possible pre-wall`,
            };
          }
        }
        if (
          t > ec.buffEndSeconds &&
          t <= ec.buffEndSeconds + LATE_WINDOW_SECONDS
        ) {
          if (!bestSingle) {
            bestSingle = {
              label: "Late",
              context: `cast ${(t - ec.buffEndSeconds).toFixed(1)}s after enemy ${ec.spellName} expired at ${fmtTime(ec.buffEndSeconds)}`,
            };
          }
        }
      }

      if (bestSingle) {
        cast.timingLabel = bestSingle.label;
        cast.timingContext = bestSingle.context;
        continue;
      }

      // ── 3. Damage curve fallback ───────────────────────────────────────────
      // NOTE: `unit.damageIn` refers to damage taken by the caster. For External CDs
      // (e.g. Blessing of Sacrifice on an ally), this will check the Paladin's damage,
      // not the friendly target's damage. (Target resolution is tracked in overlaps, not here).
      const castMs = matchStartMs + t * 1000;
      const windowFromMs = castMs - TIMING_DAMAGE_WINDOW_S * 1000;
      const windowToMs = castMs + TIMING_DAMAGE_WINDOW_S * 1000;
      const dmgBefore = sumDamageInWindow(
        unit,
        windowFromMs,
        castMs,
        timingSides,
      );
      const dmgAfter = sumDamageInWindow(unit, castMs, windowToMs, timingSides);

      if (
        dmgBefore > TIMING_SPIKE_THRESHOLD &&
        dmgAfter > 0 &&
        dmgBefore > dmgAfter * REACTIVE_RATIO
      ) {
        cast.timingLabel = "Reactive";
        cast.timingContext = `damage spike appeared to peak before cast (${Math.round(dmgBefore / 1000)}k in 3s before vs ${Math.round(dmgAfter / 1000)}k after)`;
      } else if (
        EXTERNAL_DEFENSIVE_IDS.has(cd.spellId) &&
        // an Aura Mastery press with no wall at any moment was pressed for
        // its immunity: a target's HP says nothing of whether it was needed
        // (`auraMasteryPressWallStartMs`; 80-PIPE-170c-B156, reader sweep)
        (cd.spellId !== AURA_MASTERY_ID ||
          auraMasteryPressWallStartMs(unit, castMs) !== undefined) &&
        cast.targetHpPct !== undefined &&
        cast.targetHpPct >= UNNECESSARY_TARGET_HP_PCT
      ) {
        // ── 3b. 17a tier six: external thrown in a no-pressure window ─────
        // The no-pressure criterion is the negation of the Reactive spike
        // criterion — same TIMING_SPIKE_THRESHOLD. Reactive asks "was the target
        // already eating a spike before the cast?" (dmgBefore > threshold); here
        // we ask "was there no spike either side of the cast?" (both <
        // threshold). The only difference is whose damageIn we read: it must be
        // the **target's**, not the caster's (dmgBefore/dmgAfter above are from
        // the caster's point of view, which is the wrong unit for an external —
        // the caster taking no damage says nothing about the healed target).
        // Resolve the target by cast.targetName against combat.units; only when
        // the target is unresolvable (renamed / not recorded) fall back to the
        // caster-side reading over the same window, and say so in the context
        // rather than silently passing it off as target data.
        const targetUnit = cast.targetName
          ? Object.values(combat.units).find((u) => u.name === cast.targetName)
          : undefined;
        let spikeBefore = dmgBefore;
        let spikeAfter = dmgAfter;
        let fallbackNote = "";
        if (targetUnit) {
          spikeBefore = sumDamageInWindow(
            targetUnit,
            windowFromMs,
            castMs,
            timingSides,
          );
          spikeAfter = sumDamageInWindow(
            targetUnit,
            castMs,
            windowToMs,
            timingSides,
          );
        } else {
          fallbackNote = " (caster-side fallback)";
        }

        if (
          spikeBefore < TIMING_SPIKE_THRESHOLD &&
          spikeAfter < TIMING_SPIKE_THRESHOLD
        ) {
          // Distance to the nearest burst window (regardless of whether it falls
          // inside PRE_WALL/LATE — stage 1 already handled that case). This just
          // reports "how far away the nearest window is", so timingContext and
          // candidateFindings' questionable-external share one number instead of
          // recomputing it.
          const windows = enemyCDTimeline.alignedBurstWindows;
          const gap = windows.length
            ? Math.min(
                ...windows.map((w) =>
                  t < w.fromSeconds
                    ? w.fromSeconds - t
                    : t > w.toSeconds
                      ? t - w.toSeconds
                      : 0,
                ),
              )
            : undefined;
          cast.nearestBurstGapS = gap;
          const gapText =
            gap !== undefined
              ? `nearest burst window ${gap.toFixed(1)}s away`
              : "no burst windows this match";
          cast.timingLabel = "Unnecessary";
          cast.timingContext =
            `no pressure: target ${cast.targetName ?? "unknown"} at ` +
            `${cast.targetHpPct}% HP, no damage spike within ` +
            `±${TIMING_DAMAGE_WINDOW_S}s of cast${fallbackNote}, ${gapText}`;
        } else {
          cast.timingLabel = "Unknown";
          cast.timingContext =
            "no enemy burst window or damage curve signal nearby";
        }
      } else {
        cast.timingLabel = "Unknown";
        cast.timingContext =
          "no enemy burst window or damage curve signal nearby";
      }
    }
  }

  return cooldowns;
}

/** 每个玩家的承伤,按 **10 秒**滑窗聚合(`windowSeconds` 默认 10;此前这行写的是
 *  15 秒,与代码不符 —— 2026-08-23 更正)。
 *  承伤口径走 `incomingPressureEvents` 单源:伤害事件 **+ 被盾吃掉的整发**
 *  (`SPELL_ABSORBED`)。此前只读 `damageIn`,而整发被吸收的伤害根本不产生伤害
 *  事件 —— 实测 600 场新赛季语料漏掉 22.2% 的入伤,且按专精从 0.9%(preg)到
 *  35.4%(奥法)不等,跨专精比较会被系统性歪掉。 */
export interface IDamageBucket {
  fromSeconds: number;
  toSeconds: number;
  totalDamage: number;
  targetName: string;
  targetSpec: string;
}

/** How many pressure windows a round keeps: the largest `N` over the WHOLE
 * friendly team (not per unit), one unit's windows never overlapping. The
 * `[DMG SPIKE]` list's cap — signed ruling 2026-08-23 ("keep as is", see
 * `DMG_SPIKE_THRESHOLD`) and D4 (2026-10-10): the cap stays, the prompt says
 * so and counts what it dropped. */
export const PRESSURE_WINDOWS_TOP_N = 5;

export function computePressureWindows(
  friendlyPlayers: ICombatUnit[],
  combat: AtomicArenaCombat,
  windowSeconds = 10,
  topN = PRESSURE_WINDOWS_TOP_N,
): IDamageBucket[] {
  return selectPressureWindows(friendlyPlayers, combat, {
    windowSeconds,
    topN,
  }).listed;
}

/**
 * `computePressureWindows`'s selection, with the windows the cap dropped.
 *
 * `listed` is what every reader of the pressure windows gets — the first
 * `topN` windows of one greedy walk (largest total first, a unit's windows
 * never overlapping). `notListed` is the SAME walk carried on past the cap
 * while a window's total is at least `notListedMinDamage`: the further
 * windows the list would hold without the cap, largest first. D4 (user ruling
 * 2026-10-10): 88 % of prompts print exactly five `[DMG SPIKE]` lines and
 * said nothing of the rest (1bad0a5c: 13 windows ≥ 300k, 5 listed, the
 * largest unlisted a 0.89M on the DH at 1:01–1:11). Without
 * `notListedMinDamage` the walk stops at the cap, as it always did, and
 * `notListed` is empty. (`topN` is at least 1 at every call site; the old
 * loop returned one window for `topN = 0`, this one returns none.)
 */
export function selectPressureWindows(
  friendlyPlayers: ICombatUnit[],
  combat: AtomicArenaCombat,
  opts: {
    windowSeconds?: number;
    topN?: number;
    notListedMinDamage?: number;
  } = {},
): { listed: IDamageBucket[]; notListed: IDamageBucket[] } {
  const windowSeconds = opts.windowSeconds ?? 10;
  const topN = opts.topN ?? PRESSURE_WINDOWS_TOP_N;
  const matchStartMs = combat.startTime;
  // `closeSeconds`: where this victim's buckets close (below). Internal — the
  // returned buckets carry it as their `toSeconds`.
  const allSpikes: Array<IDamageBucket & { closeSeconds: number }> = [];
  const rosterSides = buildRosterSides(Object.values(combat.units ?? {}));
  // T12 ① c (user ruling 2026-10-10): a bucket closes at its victim's death
  // (`firstDeathMs`) or at the round's end (`roundEndMs`, the one round end —
  // a Solo Shuffle round is over at its first player death), whichever comes
  // first. 121-5-690 (Duration 0:47, the unit dead at 0:45): `0:39–0:49
  // [DMG SPIKE] … 0.60M in 10s (33% -> 100% HP, +7%/s …)`. Nothing after the
  // close is pressure on this unit in this round, so no hit past it is summed
  // and no bucket starts past it.
  const roundEnd = (roundEndMs(combat) - matchStartMs) / 1000;
  const roundEndS = Number.isFinite(roundEnd) ? roundEnd : Infinity;

  for (const player of friendlyPlayers) {
    const closeSeconds = Math.min(
      roundEndS,
      (firstDeathMs(player) - matchStartMs) / 1000,
    );
    const damageEvents = incomingPressureEvents(player, rosterSides)
      .map((a) => ({
        timeSec: (a.timestamp - matchStartMs) / 1000,
        amount: a.amount,
      }))
      // 一条 NaN 会顺着下面的增量累加污染这个玩家**之后的每一个窗口**,而
      // `pw.totalDamage >= DMG_SPIKE_THRESHOLD` 对 NaN 恒为 false —— 于是那些窗口
      // 被静默丢弃:不报错、不计数、也不进 criticalWindows 的密采区。
      // 实测(2026-08-23,S2 归档 585 文件 / 1,155 回合):5,697 个窗口里 15 个
      // (0.3%)的 totalDamage 是 NaN。
      .filter((e) => Number.isFinite(e.timeSec) && Number.isFinite(e.amount))
      // `<=`: the killing blow shares its timestamp with the death
      .filter((e) => e.timeSec <= closeSeconds)
      .sort((a, b) => a.timeSec - b.timeSec);

    // Two-pointer sliding window: O(n) — j only advances, windowDamage is updated incrementally
    let j = 0;
    let windowDamage = 0;
    for (let i = 0; i < damageEvents.length; i++) {
      while (
        j < damageEvents.length &&
        damageEvents[j].timeSec <= damageEvents[i].timeSec + windowSeconds
      ) {
        windowDamage += damageEvents[j].amount;
        j++;
      }
      allSpikes.push({
        fromSeconds: damageEvents[i].timeSec,
        toSeconds: damageEvents[i].timeSec + windowSeconds,
        totalDamage: windowDamage,
        targetName: player.name,
        targetSpec: specToString(player.spec),
        closeSeconds,
      });
      // Remove the event at i as the left edge advances
      windowDamage -= damageEvents[i].amount;
    }
  }

  // Sort and deduplicate: the top-N spikes over ALL players (not per target),
  // no two of one target overlapping.
  // Overlap is judged on the nominal `windowSeconds` span, so which buckets
  // are kept does not depend on where one of them closes.
  allSpikes.sort((a, b) => b.totalDamage - a.totalDamage);
  // One walk. `distinctSpikes` is every window kept so far, in rank order —
  // the first `topN` are the list, anything after them is what the cap
  // dropped — so a dropped window obeys the same no-overlap rule against the
  // listed ones and against each other.
  const distinctSpikes: typeof allSpikes = [];
  for (const spike of allSpikes) {
    if (
      distinctSpikes.length >= topN &&
      // sorted by total: once one is under the floor, all the rest are
      !(spike.totalDamage >= (opts.notListedMinDamage ?? Infinity))
    )
      break;
    const overlaps = distinctSpikes.some(
      (s) =>
        s.targetName === spike.targetName &&
        Math.min(s.toSeconds, spike.toSeconds) -
          Math.max(s.fromSeconds, spike.fromSeconds) >
          0,
    );
    if (!overlaps) distinctSpikes.push(spike);
  }

  const closed = distinctSpikes.map(({ closeSeconds, ...bucket }) => ({
    ...bucket,
    toSeconds: Math.min(bucket.toSeconds, closeSeconds),
  }));
  return { listed: closed.slice(0, topN), notListed: closed.slice(topN) };
}

// ---------------------------------------------------------------------------
// Spec name helpers
// ---------------------------------------------------------------------------

/** specToString's table, built once on first use (GH #118: rebuilding the
 * 40-entry literal on every call was 4.8 % of self time on 61 archive files —
 * more than either O(n²) scan the issue suspected). Built on first call; the
 * table is private and never mutated. */
let SPEC_NAMES: Partial<Record<CombatUnitSpec, string>> | undefined;
export function specToString(spec: CombatUnitSpec): string {
  SPEC_NAMES ??= {
    [CombatUnitSpec.DeathKnight_Blood]: "Blood Death Knight",
    [CombatUnitSpec.DeathKnight_Frost]: "Frost Death Knight",
    [CombatUnitSpec.DeathKnight_Unholy]: "Unholy Death Knight",
    [CombatUnitSpec.DemonHunter_Havoc]: "Havoc Demon Hunter",
    [CombatUnitSpec.DemonHunter_Vengeance]: "Vengeance Demon Hunter",
    [CombatUnitSpec.DemonHunter_Devourer]: "Devourer Demon Hunter",
    [CombatUnitSpec.Druid_Balance]: "Balance Druid",
    [CombatUnitSpec.Druid_Feral]: "Feral Druid",
    [CombatUnitSpec.Druid_Guardian]: "Guardian Druid",
    [CombatUnitSpec.Druid_Restoration]: "Restoration Druid",
    [CombatUnitSpec.Hunter_BeastMastery]: "Beast Mastery Hunter",
    [CombatUnitSpec.Hunter_Marksmanship]: "Marksmanship Hunter",
    [CombatUnitSpec.Hunter_Survival]: "Survival Hunter",
    [CombatUnitSpec.Mage_Arcane]: "Arcane Mage",
    [CombatUnitSpec.Mage_Fire]: "Fire Mage",
    [CombatUnitSpec.Mage_Frost]: "Frost Mage",
    [CombatUnitSpec.Monk_Brewmaster]: "Brewmaster Monk",
    [CombatUnitSpec.Monk_Windwalker]: "Windwalker Monk",
    [CombatUnitSpec.Monk_Mistweaver]: "Mistweaver Monk",
    [CombatUnitSpec.Paladin_Holy]: "Holy Paladin",
    [CombatUnitSpec.Paladin_Protection]: "Protection Paladin",
    [CombatUnitSpec.Paladin_Retribution]: "Retribution Paladin",
    [CombatUnitSpec.Priest_Discipline]: "Discipline Priest",
    [CombatUnitSpec.Priest_Holy]: "Holy Priest",
    [CombatUnitSpec.Priest_Shadow]: "Shadow Priest",
    [CombatUnitSpec.Rogue_Assassination]: "Assassination Rogue",
    [CombatUnitSpec.Rogue_Outlaw]: "Outlaw Rogue",
    [CombatUnitSpec.Rogue_Subtlety]: "Subtlety Rogue",
    [CombatUnitSpec.Shaman_Elemental]: "Elemental Shaman",
    [CombatUnitSpec.Shaman_Enhancement]: "Enhancement Shaman",
    [CombatUnitSpec.Shaman_Restoration]: "Restoration Shaman",
    [CombatUnitSpec.Warlock_Affliction]: "Affliction Warlock",
    [CombatUnitSpec.Warlock_Demonology]: "Demonology Warlock",
    [CombatUnitSpec.Warlock_Destruction]: "Destruction Warlock",
    [CombatUnitSpec.Warrior_Arms]: "Arms Warrior",
    [CombatUnitSpec.Warrior_Fury]: "Fury Warrior",
    [CombatUnitSpec.Warrior_Protection]: "Protection Warrior",
    [CombatUnitSpec.Evoker_Devastation]: "Devastation Evoker",
    [CombatUnitSpec.Evoker_Preservation]: "Preservation Evoker",
    [CombatUnitSpec.Evoker_Augmentation]: "Augmentation Evoker",
  };
  return SPEC_NAMES[spec] ?? "Unknown";
}

export function isHealerSpec(spec: CombatUnitSpec): boolean {
  return HEALER_SPECS.has(spec);
}

// All specs that fight primarily at melee range, including tanks (rare in arena but present).
// Used for enemy comp classification — anything not in this set and not a healer = ranged/caster.
// Beast Mastery is a ranged spec (Cobra Shot / Kill Command at 40+ yd); only Survival hunters melee.
const MELEE_SPECS = new Set([
  CombatUnitSpec.DeathKnight_Blood,
  CombatUnitSpec.DeathKnight_Frost,
  CombatUnitSpec.DeathKnight_Unholy,
  CombatUnitSpec.DemonHunter_Havoc,
  CombatUnitSpec.DemonHunter_Vengeance,
  CombatUnitSpec.Druid_Feral,
  CombatUnitSpec.Druid_Guardian,
  CombatUnitSpec.Hunter_Survival,
  CombatUnitSpec.Monk_Brewmaster,
  CombatUnitSpec.Monk_Windwalker,
  CombatUnitSpec.Paladin_Protection,
  CombatUnitSpec.Paladin_Retribution,
  CombatUnitSpec.Rogue_Assassination,
  CombatUnitSpec.Rogue_Outlaw,
  CombatUnitSpec.Rogue_Subtlety,
  CombatUnitSpec.Shaman_Enhancement,
  CombatUnitSpec.Warrior_Arms,
  CombatUnitSpec.Warrior_Fury,
  CombatUnitSpec.Warrior_Protection,
]);

export function isMeleeSpec(spec: CombatUnitSpec): boolean {
  return MELEE_SPECS.has(spec);
}

/**
 * Pipeline T391, user ruling 2026-11-30: the specs whose damage a disarm
 * stops — the melee specs except Unholy Death Knight (its damage is mostly
 * ghouls and diseases), and Beast Mastery / Marksmanship Hunters (the bow).
 * The one table `isWeaponDependentSpec` reads; a disarm on any other spec is
 * no burst control answer (`controlAnswersBurstOn`).
 */
const WEAPON_DEPENDENT_SPECS: ReadonlySet<CombatUnitSpec> = new Set(
  [
    ...MELEE_SPECS,
    CombatUnitSpec.Hunter_BeastMastery,
    CombatUnitSpec.Hunter_Marksmanship,
  ].filter((s) => s !== CombatUnitSpec.DeathKnight_Unholy),
);

export function isWeaponDependentSpec(spec: CombatUnitSpec): boolean {
  return WEAPON_DEPENDENT_SPECS.has(spec);
}

/**
 * Returns the key used for this spec in benchmarks.json (e.g. "DeathKnight Frost").
 */
export function specToBenchmarkKey(spec: CombatUnitSpec): string {
  const key = Object.keys(CombatUnitSpec).find(
    (k) => CombatUnitSpec[k as keyof typeof CombatUnitSpec] === spec,
  );
  return key?.replace("_", " ") ?? "Unknown";
}

// ---------------------------------------------------------------------------
// Panic trading / major defensive overlap detection
// ---------------------------------------------------------------------------

/** Minimum seconds two defensive buffs must coexist on the same target to count as a true overlap */
const MIN_SIMULTANEOUS_SECONDS = 2;
/**
 * Assumed minimum duration (seconds) for any major defensive. Used as a proxy for overlap
 * detection when aura events can't be matched reliably (spell cast ID ≠ aura buff ID in WoW logs).
 * Most majors last 8–12s; 8s is conservative enough to avoid false positives.
 */
const OVERLAP_ASSUME_DURATION_S = 8;

export interface IOverlappedDefensive {
  /** Timestamp of the first cast */
  timeSeconds: number;
  /** Timestamp of the second cast */
  secondCastTimeSeconds: number;
  targetUnitId: string;
  targetName: string;
  firstCasterSpec: string;
  firstCasterName: string;
  firstSpellName: string;
  firstSpellId: string;
  secondCasterSpec: string;
  secondCasterName: string;
  secondSpellName: string;
  secondSpellId: string;
  /** How long both buffs were simultaneously active on the target */
  simultaneousSeconds: number;
}

/**
 * Detects when two different friendly players cast major defensives (from
 * `BIG_DEFENSIVE_IDS` | `EXTERNAL_DEFENSIVE_IDS`) whose actual buff durations
 * overlapped on the same target for >= MIN_SIMULTANEOUS_SECONDS.
 * Same-player double-casts are ignored.
 */
export function detectOverlappedDefensives(
  friends: ICombatUnit[],
  combat: { startTime: number },
): IOverlappedDefensive[] {
  const friendlyIds = new Set(friends.map((u) => u.id));
  const unitMap = new Map(friends.map((u) => [u.id, u]));

  const casts: Array<{
    timeSeconds: number;
    castMs: number;
    casterUnitId: string;
    casterName: string;
    casterSpec: string;
    spellId: string;
    spellName: string;
    targetUnitId: string;
    targetName: string;
  }> = [];

  for (const unit of friends) {
    // SPELL_CAST_SUCCESS events are in spellCastEvents, not actionOut
    for (const action of unit.spellCastEvents) {
      if (action.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      const spellId = action.spellId;
      if (!spellId || !ALL_MAJOR_DEFENSIVE_IDS.has(spellId)) continue;
      // fact9 D17: a heal is no major defensive to overlap — and neither is
      // an invisibility (user ruling R58: it reduces nothing)
      if (isNotMajorDefensive(spellId) || isInvisibilityPress(spellId))
        continue;
      // an Aura Mastery press is a wall from the one reading of it
      // (`auraMasteryPressWallStartMs`: the press, the switch to Devotion
      // Aura, or never — assembly review 80-PIPE-170c-B156): a press that
      // was the immunity throughout is no defensive to overlap, and one
      // that switched protects from the switch
      const wallStartMs =
        spellId === AURA_MASTERY_ID
          ? auraMasteryPressWallStartMs(unit, action.timestamp)
          : action.timestamp;
      if (wallStartMs === undefined) continue;

      // GH #150: a self-only defensive's cast row names whatever unit the
      // caster had selected — the wall is on the caster, and also on the ally
      // its aura events prove a talent copied it to (Lifecinders Obsidian
      // Scales): one entry per protected unit
      let recipients: { id: string; name: string }[];
      if (rendersOnCaster(spellId)) {
        const copy = allyCopyRecipient(unit.id, action, friends);
        recipients = copy ? [unit, copy] : [unit];
      } else if (
        !action.destUnitId ||
        action.destUnitId === "0000000000000000"
      ) {
        recipients = [unit];
      } else {
        recipients = [{ id: action.destUnitId, name: action.destUnitName }];
      }

      for (const r of recipients) {
        if (!friendlyIds.has(r.id)) continue;
        casts.push({
          timeSeconds: (wallStartMs - combat.startTime) / 1000,
          castMs: action.timestamp,
          casterUnitId: unit.id,
          casterName: unit.name,
          casterSpec: specToString(unit.spec),
          spellId,
          spellName: getEnglishSpellName(spellId, action.spellName),
          targetUnitId: r.id,
          targetName: r.name,
        });
      }
    }
  }

  casts.sort((a, b) => a.timeSeconds - b.timeSeconds);

  const overlaps: IOverlappedDefensive[] = [];

  for (let i = 0; i < casts.length; i++) {
    const first = casts[i];
    const targetUnit = unitMap.get(first.targetUnitId);
    if (!targetUnit) continue;

    for (let j = i + 1; j < casts.length; j++) {
      const second = casts[j];
      const gapSeconds = second.timeSeconds - first.timeSeconds;
      // Caster-aware (2026-09-06): a defensive the caster's talents lengthen
      // (Barkskin 8 → 12 with Improved Barkskin) overlaps for longer than the
      // table alone says. `buffFullDurationForCaster` answers the table value
      // when the loadout is unreadable, so this cannot get worse than before.
      // the buff runs from its press; a wall that began later (an Aura
      // Mastery switch) has that much less of it left
      const firstDuration =
        (buffDurationOfApplication(
          first.spellId,
          unitMap.get(first.casterUnitId),
          first.castMs,
        ) || OVERLAP_ASSUME_DURATION_S) -
        (combat.startTime + first.timeSeconds * 1000 - first.castMs) / 1000;
      const maxGap = firstDuration - MIN_SIMULTANEOUS_SECONDS;
      if (gapSeconds > maxGap) break;
      if (first.targetUnitId !== second.targetUnitId) continue;
      if (first.casterUnitId === second.casterUnitId) continue;

      // …and no longer than the second wall itself is still up: its own
      // length from its press, less what had run before its wall began (a
      // switched Aura Mastery as the SECOND wall: batch review
      // 80-PIPE-170d-B156 note 2)
      const secondRemaining =
        (buffDurationOfApplication(
          second.spellId,
          unitMap.get(second.casterUnitId),
          second.castMs,
        ) || OVERLAP_ASSUME_DURATION_S) -
        (combat.startTime + second.timeSeconds * 1000 - second.castMs) / 1000;
      const simultaneousSeconds = Math.min(
        firstDuration - gapSeconds,
        secondRemaining,
      );
      // the admission is the time both were up, as it is for the first wall
      if (simultaneousSeconds < MIN_SIMULTANEOUS_SECONDS) continue;

      overlaps.push({
        timeSeconds: first.timeSeconds,
        secondCastTimeSeconds: second.timeSeconds,
        targetUnitId: first.targetUnitId,
        targetName: first.targetName,
        firstCasterSpec: first.casterSpec,
        firstCasterName: first.casterName,
        firstSpellName: first.spellName,
        firstSpellId: first.spellId,
        secondCasterSpec: second.casterSpec,
        secondCasterName: second.casterName,
        secondSpellName: second.spellName,
        secondSpellId: second.spellId,
        simultaneousSeconds,
      });
    }
  }

  return overlaps;
}

export function formatOverlappedDefensivesForContext(
  overlaps: IOverlappedDefensive[],
): string[] {
  if (overlaps.length === 0) return [];
  const lines: string[] = [];
  // Neutral section header: 'PANIC TRADING' is a loaded label (hit by the
  // labelBias anchor during the 2026-07-11 calibration).
  lines.push(
    "DEFENSIVE OVERLAPS (two buffs simultaneously active on the same target):",
  );

  for (const o of overlaps) {
    const sim = o.simultaneousSeconds.toFixed(1);
    lines.push(
      `  ⚠ Major Overlap: [${o.firstCasterSpec}] used ${o.firstSpellName} on ${o.targetName} (at ${fmtTime(o.timeSeconds)}), then [${o.secondCasterSpec}] used ${o.secondSpellName} (at ${fmtTime(o.secondCastTimeSeconds)}) — both active simultaneously for ${sim}s.`,
    );
  }

  return lines;
}

// ---------------------------------------------------------------------------
// Panic press detection (defensive cast with no enemy offensive threat active)
// ---------------------------------------------------------------------------

/** Fraction of the target's max HP that constitutes meaningful pressure in a window */
const PANIC_PRESS_PRESSURE_PCT = 0.15;

// Tank specs — relevant for role-based pressure threshold fallback.
// Tanks have substantially higher HP pools than DPS/healers.
const TANK_SPECS = new Set([
  CombatUnitSpec.DeathKnight_Blood,
  CombatUnitSpec.DemonHunter_Vengeance,
  CombatUnitSpec.Druid_Guardian,
  CombatUnitSpec.Monk_Brewmaster,
  CombatUnitSpec.Paladin_Protection,
  CombatUnitSpec.Warrior_Protection,
]);

// Role-based damage thresholds used when advancedActions data is absent (no advanced logging).
// ⚠️  PATCH-VOLATILE: These values are calibrated from benchmark data collected via
//     packages/tools/src/collectBenchmarks.ts against 2400+ MMR 3v3 matches.
//     Blizzard tuning (ilvl increases, class buffs, HP pool changes) can shift these
//     significantly between patches. Re-run collectBenchmarks after each major patch.
//
// Methodology: pressure window = 3s pre + 4s post cast = 7s total.
//   Threshold = ~P75–P85 of the 7s damage-taken distribution at 2400+ MMR.
//   A window below threshold with no enemy offensive CD → flagged as panic.
//
// Last calibrated: 2026-07-03 (past-week corpus 2026-06-28→07-03, 5160 matches, 3v3 + Rated Solo
// Shuffle, per-spec floors 2700/2400 — see benchmark_data.json meta). Positioning rule (same as the
// 2026-04-08 calibration): healer threshold ≈ 0.86 × the LOWEST-pressure healer spec's 7s-scaled P90
// (10s-window P90 × 0.7), so the most chip-resistant spec's genuinely pressured presses are never
// flagged panic. Benchmark source: packages/analysis/benchmarks/benchmark_data.json
//
//   Healer: lowest 7s-P90 is Discipline 84k (10s P90 120k, n=204@2700) → 0.86 × 84k ≈ 70k.
//           Damage inflation vs April roughly doubled healer pressure (HPriest P90 58k→129k/10s).
//   DPS:    distributions moved only ~+9% (p75 210k→228k); 60k stays below every real DPS spec's
//           7s-P50 (min: Havoc 73k; Augmentation 41k excluded — support spec, 2400-floor sample).
//   Tank:   first real sample (Prot Paladin n=54@2400): 7s-scaled P50 116k / P75 281k → 200k
//           (between P50 and P75; replaces the old HP-pool guess of 135k).
//
// Two empirical facts from the 2026-07-03 recalibration audit (packages/tools/src/auditPanic.ts,
// 1151 games / 5210 healer defensive casts):
//   1. The threshold is applied to the 3s-pre and 4s-post windows SEPARATELY (see detectPanicDefensives),
//      not to the 7s sum — so it means "significant pressure within either sub-window".
//   2. Within [35k, 70k] the healer threshold is empirically INERT on the corpus: flag sets are
//      identical (29 flags, 0.6% of casts) because the enemy-offensive-CD gates (#1/#2) already
//      exclude nearly every mid-pressure press. The threshold only guards the tails; precision of
//      panic detection comes from the CD gates, not this constant.
const PANIC_PRESS_DAMAGE_THRESHOLD_TANK = 200_000;
const PANIC_PRESS_DAMAGE_THRESHOLD_DPS = 60_000;
const PANIC_PRESS_DAMAGE_THRESHOLD_HEALER = 70_000; // was 35k (Apr-2026); re-anchored to Disc 7s-P90 84k
const PANIC_PRESS_PRE_CAST_WINDOW_MS = 3_000;
const PANIC_PRESS_POST_CAST_WINDOW_MS = 4_000;
/** If an enemy offensive CD starts within this window after the cast, it was a valid pre-wall */
const ENEMY_BURST_POST_CAST_WINDOW_MS = 2_000;

export interface IPanicDefensive {
  timeSeconds: number;
  casterSpec: string;
  casterName: string;
  spellName: string;
  spellId: string;
  targetName: string;
  targetSpec: string;
}

/**
 * What a major defensive pressed with no threat on its recipient was
 * covering all the same — pipeline T346, user ruling 2026-11-28 (asked with
 * the counts on the 605 files | the 1215-set and three rendered presses):
 * such a press is no panic press.
 *  - `control`: an enemy's cast-blocking control sat on the presser or the
 *    recipient at the press — one the press broke (Divine Shield out of a
 *    Freezing Trap) or one it was pressed inside (Barkskin in a stun). The
 *    control set is `namedCannotCastIntervals`' own, a kick's lockout, a
 *    disarm and the unit's own state left out.
 *  - `blocked`: an immunity (`MITIGATION_TABLE` pct 100) stopped an enemy
 *    ability on its recipient while its own aura was up (an IMMUNE /
 *    DEFLECT / REFLECT row). A mitigation wall's IMMUNE row is not its
 *    doing and never counts: 116 of 229 | 33 of 76 such rows were on one.
 *  - `teammate`: another friendly was under pressure at the press, by the
 *    detector's own three readings (an enemy offensive debuff on it, damage
 *    over its threshold in the 3 s before, or in the 4 s after).
 */
export type PanicPressCover = "control" | "blocked" | "teammate";

/** A press `detectPanicDefensives` found no threat for, with what it was
 * covering (`PanicPressCover`) when it was covering something. */
export interface IPanicPressVerdict extends IPanicDefensive {
  cover?: PanicPressCover;
}

/**
 * Does the immunity `immunityId` (a pct-100 `MITIGATION_TABLE` row) stop
 * `spellId` — a Frostbolt IMMUNE beside Blessing of Protection is some other
 * protection's doing (codex 85-tk-L6-T346-2 #1)? `immunityStopsSpellSchool`'s
 * reading (enemyDefensives.ts, which this module cannot import: it reads
 * this one at load), from the same leaves — DB2's SCHOOL_IMMUNITY mask, else
 * the row's own school mask; unknown counts. A row with no spell is a swing:
 * physical. `test/t346PanicCover.test.ts` pins the two equal over every
 * immunity row.
 */
export function panicImmunityStopsSpell(
  immunityId: string,
  spellId: string | undefined,
): boolean {
  const school = !spellId || spellId === "0" ? 0x1 : spellSchoolMask(spellId);
  if (school === undefined) return true;
  const official = spellId
    ? immunityCoversSpell(immunityId, spellId)
    : undefined;
  if (official !== undefined) return official;
  const mask = MITIGATION_TABLE[immunityId]?.schoolMask;
  if (!mask || (mask & 0x7f) === 0x7f) return true;
  return immunityMaskStopsSchool(mask, school);
}

/** Miss kinds that are an ability stopped by what the unit has up. */
const BLOCKED_MISS_TYPES: ReadonlySet<string> = new Set([
  "IMMUNE",
  "DEFLECT",
  "REFLECT",
]);

/** A press of an offensive summon of `unit` still running at `timestampMs`:
 * the summon has no aura for `hasOffensiveSpellActive` to read, so the run is
 * the press plus the spell's own length (fact7 D72 / D79: Force of Nature,
 * filed as a cooldown by the burst ledger, was no `[friendly offensive CD
 * active]`). Exported for the tag's audit (`scan5/friendlyOffensiveTag.ts`,
 * GH #173), which asks the same question of the line's second. */
export function offensiveSummonActiveAt(
  unit: ICombatUnit,
  timestampMs: number,
): boolean {
  return (unit.spellCastEvents ?? []).some((c) => {
    const id = c.spellId;
    if (
      !id ||
      c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !SUMMON_SPELL_IDS.has(id) ||
      !isEnemyCdWindowSpell(id, unit.spec)
    )
      return false;
    const pressMs = c.logLine.timestamp;
    const seconds =
      buffFullDurationForCaster(id, unit, pressMs) ??
      spellEffectData[id]?.durationSeconds ??
      0;
    return pressMs <= timestampMs && timestampMs <= pressMs + seconds * 1000;
  });
}

/** Frozen Orb is a spent cooldown with damage pulses and no unit aura for
 * the tag to read. 12.1.7 logs: 101 presses of 84714, 5,446 rows of 84721
 * (damage, absorbs and misses); the latest pulse of one use was 15.045 s
 * after its press. The Concentrated Coolness variant shares its button and
 * uses its own DB2 duration. */
export const FROZEN_ORB_GROUND_EFFECT = {
  cooldownId: "84714",
  pulseId: "84721",
} as const;

export function isFrozenOrbPress(
  unit: ICombatUnit,
  cast: ICombatUnit["spellCastEvents"][number],
): boolean {
  return (
    !!cast.spellId &&
    cast.srcUnitId === unit.id &&
    cast.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    offensiveEffectCdId(cast.spellId, unit.spec) ===
      FROZEN_ORB_GROUND_EFFECT.cooldownId
  );
}

/** Are there Frozen Orb pulses bracketing this instant after the same
 * logged press, inside the DB2 duration and playable round? */
export function offensiveGroundEffectActiveAt(
  unit: ICombatUnit,
  timestampMs: number,
  round: Parameters<typeof roundDamageEndMs>[0] & { startTime: number },
): boolean {
  const { pulseId } = FROZEN_ORB_GROUND_EFFECT;
  let press: { atMs: number; spellId: string } | undefined;
  let nextMs = Infinity;
  for (const cast of unit.spellCastEvents ?? []) {
    const atMs = cast.logLine.timestamp;
    if (
      !isFrozenOrbPress(unit, cast) ||
      atMs < round.startTime ||
      atMs > round.endTime
    )
      continue;
    if (atMs > timestampMs) {
      nextMs = Math.min(nextMs, atMs);
    } else if (!press || atMs > press.atMs) {
      press = { atMs, spellId: cast.spellId };
    }
  }
  if (!press) return false;
  const duration = spellEffectData[press.spellId]?.durationSeconds;
  if (!duration) return false;
  const endMs = Math.min(
    press.atMs + duration * 1000 + CAST_ROW_LAG_MAX_MS,
    nextMs - 1,
    roundDamageEndMs(round),
  );
  if (timestampMs > endMs) return false;
  let before = false;
  let after = false;
  const pulseAt = (atMs: number): boolean => {
    if (atMs < press.atMs || atMs > endMs) return false;
    before ||= atMs <= timestampMs;
    after ||= atMs >= timestampMs;
    return before && after;
  };
  return (
    (unit.damageOut ?? []).some(
      (hit) =>
        hit.srcUnitId === unit.id &&
        (("attackSpellId" in hit && hit.attackSpellId) || hit.spellId) ===
          pulseId &&
        pulseAt(hit.logLine.timestamp),
    ) ||
    (unit.missesOut ?? []).some(
      (hit) =>
        hit.srcUnitId === unit.id &&
        hit.spellId === pulseId &&
        pulseAt(hit.logLine.timestamp),
    )
  );
}

/**
 * `[friendly offensive CD active]` at a press instant: a cooldown of the
 * owner's side running, on the friends or as their debuff on an enemy. The one
 * reading of the tag ([ENEMY DEF], [CC ON ENEMY]): both sides ask the enemy-CD
 * window test, so a buff with no cooldown is no cooldown (fact7 D11: Archangel,
 * a healing buff), and a summon counts for its run.
 */
/** How the `[friendly offensive CD active]` tag reads an offensive cooldown
 * (pipeline T340): an inert own effect belongs to its press. One constant
 * for the tag and for the scans that re-ask its reader per aura. */
export const TAG_OFFENSIVE_READING = { ownedEffectsToPress: true } as const;

export function friendlyOffensiveCdActiveAt(
  friends: readonly ICombatUnit[],
  enemies: readonly ICombatUnit[],
  friendlyIds: Set<string>,
  timestampMs: number,
  round: Parameters<typeof roundDamageEndMs>[0] & { startTime: number },
): boolean {
  return (
    friends.some(
      (f) =>
        hasOffensiveSpellActive(
          f,
          timestampMs,
          friendlyIds,
          // a healer's throughput major on the offensive roster, in its own
          // hands, is no offensive cooldown here either (r13 P7: a Holy
          // Paladin's Avenging Wrath alone set the tag) — the enemy side's
          // gate, `isHealerHeldOffensive`; both are self-buffs, so the
          // holder's spec is the caster's
          (id, spec) =>
            isEnemyCdWindowSpell(id, spec) &&
            !isHealerHeldOffensive(id, f.spec),
          round,
          TAG_OFFENSIVE_READING,
        ) ||
        offensiveSummonActiveAt(f, timestampMs) ||
        offensiveGroundEffectActiveAt(f, timestampMs, round),
    ) ||
    enemies.some((e) =>
      hasOffensiveSpellActive(
        e,
        timestampMs,
        friendlyIds,
        isEnemyCdWindowSpell,
        round,
        TAG_OFFENSIVE_READING,
      ),
    )
  );
}

/**
 * The `spellIdFilter` an enemy-burst reader of `hasOffensiveSpellActive`
 * passes for one enemy: every offensive cooldown but a healer's throughput
 * major in that enemy's spec (fact11 D16: a Holy Paladin's Avenging Wrath —
 * `isHealerHeldOffensive`, the timeline's own gate).
 */
export function enemyBurstFilterOf(enemy: {
  spec?: unknown;
}): (spellId: string) => boolean {
  return (id) => !isHealerHeldOffensive(id, enemy.spec);
}

/**
 * Returns true if the given unit has an Offensive-tagged spell active at `timestampMs`,
 * optionally filtered to only auras sourced from `requiredSourceIds`.
 * - Pass `null` for `requiredSourceIds` to allow any source (used for enemy self-buffs).
 * - Pass the `enemyIds` set to restrict to enemy-sourced auras (used for debuffs on friendlies).
 *
 * Exported (was panic-press-private) for `threatAssessment.ts`'s `threatActiveAt`
 * — real aura-interval evidence off the same `isOffensiveSpell` table (an
 * effect aura resolved to its cast by `offensiveCdOfAura`), not a
 * second cast+duration estimate (predicate-index.md: "Threat / pressure").
 */
/** The unit's aura rows that are an offensive cooldown's effect, in log
 * order, with the cooldown each stands for — the part of
 * `hasOffensiveSpellActive`'s row loop that depends on the unit alone, read
 * once per aura list (T39: every probe of every timestamp resolved every
 * aura row of the unit again — 7.8 s of a ×12 report render). */
interface IOffensiveAuraRow {
  aura: ICombatUnit["auraEvents"][number];
  spellId: string;
  cdId: string;
  casterSpec: unknown;
}
const OFFENSIVE_AURA_ROWS = epochWeakMap<
  object,
  {
    unitId: string;
    spec: unknown;
    n: number;
    /** the REFLECT rows the reader reads (T301) */
    misses: unknown;
    m: number;
    /** the round's dispel rows it reads (T493) */
    d: number;
    rows: IOffensiveAuraRow[];
  }
>();
function offensiveAuraRowsOf(
  unit: ICombatUnit,
  units?: RoundUnits,
): IOffensiveAuraRow[] {
  const d = roundDispelRows(units).length;
  const seen = OFFENSIVE_AURA_ROWS.get(unit.auraEvents);
  if (
    seen &&
    seen.unitId === unit.id &&
    seen.spec === unit.spec &&
    seen.n === unit.auraEvents.length &&
    seen.misses === unit.missesOut &&
    seen.m === (unit.missesOut?.length ?? 0) &&
    seen.d === d
  )
    return seen.rows;
  // a BROKEN line its aura's own REMOVED follows is not the end (FT-T08)
  const notTheEnd = supersededAuraBreaks(unit.auraEvents);
  // a reflected copy on its own caster is no span of theirs (T301)
  const reflected = reflectedOffensiveAuraRows(unit, units);
  const rows: IOffensiveAuraRow[] = [];
  for (const aura of unit.auraEvents) {
    if (reflected.has(aura)) continue;
    const spellId = aura.spellId;
    // the aura's own id or the cast it is the effect of (fact2 C10:
    // Colossus Smash runs as 208086) — the filter asks about the cooldown
    // a spec-gated cooldown (Convoke's channel) reads its caster's spec: the
    // unit's own when the aura is
    const casterSpec = aura.srcUnitId === unit.id ? unit.spec : undefined;
    const cdId = spellId ? offensiveCdOfAura(spellId, casterSpec) : undefined;
    if (!spellId || cdId === undefined) continue;
    if (notTheEnd.has(aura)) continue;
    if (OFFENSIVE_AURA_EVIDENCE.has(spellId)) continue;
    rows.push({ aura, spellId, cdId, casterSpec });
  }
  OFFENSIVE_AURA_ROWS.set(unit.auraEvents, {
    unitId: unit.id,
    spec: unit.spec,
    n: unit.auraEvents.length,
    misses: unit.missesOut as unknown,
    m: unit.missesOut?.length ?? 0,
    d,
    rows,
  });
  return rows;
}

/** One run of an offensive cooldown's effect aura on a unit, as the interval
 * builder pairs it (`buildAuraIntervals`: re-broadcast pairs, a source-less
 * REMOVED closing the oldest open run of the spell, a re-statement inside
 * its length or carried past it by its source's ticks, a run first seen as
 * a REFRESH or a stack, a stack moving the cap's anchor, a lost REMOVED's
 * official-length cap — pipeline T341, B267 codex 80-WSL-BW57-9 #5: this
 * reader pairs no rows of its own; a Reaper's Mark first seen as a stack
 * at 11 s and removed at 17 s is up at 14 s, as the timeline shows it). */
interface IOffensiveRun {
  spellId: string;
  cdId: string;
  srcUnitId: string | undefined;
  casterSpec: unknown;
  /** every opening row of this aura from this source is a DEBUFF */
  debuffOnly: boolean;
  startMs: number;
  /** the closing row's instant, or the builder's inferred end */
  endMs: number;
  inferredEnd: boolean;
  /** with `inferredEnd`: the builder's cap of it (`auraRunCapOf`) */
  cap?: IAuraRunCap;
  /** the next run of the same aura from the same source (Infinity: none) */
  nextStartMs: number;
}
interface IOffensiveRunsEntry {
  unitId: string;
  spec: unknown;
  n: number;
  /** the builder's own cache inputs (`buildAuraIntervals`): the casters'
   * cast rows, the holder's damage and miss rows (codex 85-tk-L2-T341-1 #8) */
  castsFp: number;
  dmgLen: number;
  missLen: number;
  startTime: number;
  endTime: number;
  units: unknown;
  /** the REFLECT rows the reflected-copy filter reads (T301) */
  misses: unknown;
  m: number;
  /** the round's dispel rows it reads (T493) */
  d: number;
  runs: IOffensiveRun[];
}
const OFFENSIVE_RUNS = epochWeakMap<object, IOffensiveRunsEntry[]>();
const OFFENSIVE_RUNS_ENTRIES_MAX = 4;
/** no round given: the whole log is the window */
const NO_ROUND = { startTime: 0, endTime: Number.MAX_SAFE_INTEGER };
function offensiveRunsOf(
  unit: ICombatUnit,
  combat: { startTime: number; endTime: number } | undefined,
): IOffensiveRun[] {
  const bounds = combat ?? NO_ROUND;
  const units = (bounds as { units?: Record<string, ICombatUnit> }).units;
  let entries = OFFENSIVE_RUNS.get(unit.auraEvents);
  if (!entries) {
    entries = [];
    OFFENSIVE_RUNS.set(unit.auraEvents, entries);
  }
  let castsFp = unit.spellCastEvents?.length ?? 0;
  for (const u of Object.values(units ?? {}))
    if (u !== unit) castsFp += u.spellCastEvents?.length ?? 0;
  const dmgLen = unit.damageIn?.length ?? -1;
  const missLen = unit.missesIn?.length ?? -1;
  const d = roundDispelRows(units).length;
  const hit = entries.find(
    (e) =>
      e.unitId === unit.id &&
      e.spec === unit.spec &&
      e.n === unit.auraEvents.length &&
      e.castsFp === castsFp &&
      e.dmgLen === dmgLen &&
      e.missLen === missLen &&
      e.startTime === bounds.startTime &&
      e.endTime === bounds.endTime &&
      e.units === units &&
      e.misses === unit.missesOut &&
      e.m === (unit.missesOut?.length ?? 0) &&
      e.d === d,
  );
  if (hit) return hit.runs;
  // the caster this reader can see: the unit itself, or the combat's unit
  // of that id — its talents price the aura
  // a reflected copy on its own caster is no run of theirs (T301): the
  // runs are built without its rows, paired on the unit's whole stream
  // (`auraIntervalsWithoutReflected`'s reading)
  const own = withoutReflectedOffensiveRows(unit, units);
  const resync = own === unit ? undefined : unit.auraEvents;
  const intervals =
    units !== undefined && units[unit.id] === unit
      ? buildAuraIntervals(own, bounds, undefined, resync)
      : buildAuraIntervals(
          own,
          bounds,
          new Map([
            ...Object.values(units ?? {}).map((u) => [u.id, u] as const),
            [unit.id, unit] as const,
          ]),
          resync,
        );
  /** `spellId|src` → is every opening row a DEBUFF */
  const debuffOnly = new Map<string, boolean>();
  for (const { aura, spellId } of offensiveAuraRowsOf(unit, units)) {
    const ev = aura.logLine.event as string;
    if (
      ev !== LogEvent.SPELL_AURA_APPLIED &&
      ev !== LogEvent.SPELL_AURA_REFRESH &&
      ev !== LogEvent.SPELL_AURA_APPLIED_DOSE
    )
      continue;
    const k = `${spellId}|${aura.srcUnitId ?? ""}`;
    debuffOnly.set(
      k,
      (debuffOnly.get(k) ?? true) && aura.auraType === "DEBUFF",
    );
  }
  const runs: IOffensiveRun[] = [];
  for (const iv of intervals) {
    if (OFFENSIVE_AURA_EVIDENCE.has(iv.spellId)) continue;
    // a lone close (no row opened it) is no span: the log shows the aura
    // only at its end — even clamped onto a round's end it was logged after
    // (codex 85-tk-L2-T341-1 #9)
    if (!iv.inferredEnd && iv.seenFromS !== undefined && iv.seenFromS >= iv.toS)
      continue;
    const casterSpec = iv.srcUnitId === unit.id ? unit.spec : undefined;
    const cdId = offensiveCdOfAura(iv.spellId, casterSpec);
    if (cdId === undefined) continue;
    const cap = iv.inferredEnd ? auraRunCapOf(iv, bounds.startTime) : undefined;
    runs.push({
      spellId: iv.spellId,
      cdId,
      srcUnitId: iv.srcUnitId,
      casterSpec,
      debuffOnly:
        debuffOnly.get(`${iv.spellId}|${iv.srcUnitId ?? ""}`) ?? false,
      // a run the builder backed up (a REFRESH with nothing open, a lone
      // close) is up from its first row, never before the log shows the
      // aura (codex 85-tk-L4-T340-3 #3): a lone REMOVED is no span at all
      startMs: Math.round(bounds.startTime + (iv.seenFromS ?? iv.fromS) * 1000),
      endMs:
        (!iv.inferredEnd ? iv.toRow?.ms : undefined) ??
        Math.round(bounds.startTime + iv.toS * 1000),
      inferredEnd: iv.inferredEnd,
      ...(cap === undefined ? {} : { cap }),
      nextStartMs: Infinity,
    });
  }
  runs.sort((a, b) => a.startMs - b.startMs);
  for (const [i, r] of runs.entries()) {
    const next = runs.find(
      (o, j) =>
        j > i &&
        o.spellId === r.spellId &&
        o.srcUnitId === r.srcUnitId &&
        o.startMs > r.startMs,
    );
    if (next) r.nextStartMs = next.startMs;
  }
  if (entries.length >= OFFENSIVE_RUNS_ENTRIES_MAX) entries.shift();
  entries.push({
    unitId: unit.id,
    spec: unit.spec,
    n: unit.auraEvents.length,
    castsFp,
    dmgLen,
    missLen,
    startTime: bounds.startTime,
    endTime: bounds.endTime,
    units,
    misses: unit.missesOut as unknown,
    m: unit.missesOut?.length ?? 0,
    d,
    runs,
  });
  return runs;
}

/** how long past its official-length cap a run the log never closed still
 * reads up (codex R6C-12 #2: its official length +1 s) */
const OFFENSIVE_RUN_CAP_SLACK_MS = 1000;

export function hasOffensiveSpellActive(
  unit: ICombatUnit,
  timestampMs: number,
  requiredSourceIds: Set<string> | null,
  /** asked with the aura's caster's spec when that is the unit itself (a
   * spec-gated cooldown, GH #184 part B — codex review 2026-11-06 P2) */
  spellIdFilter?: (spellId: string, spec?: unknown) => boolean,
  /** the round, when the caller has it (GH #119: the aura-evidenced effects
   * are read over the same bounds the enemy-CD timeline uses) */
  combat?: { startTime: number; endTime: number },
  /** `TAG_OFFENSIVE_READING` for the `[friendly offensive CD active]` tag */
  reading?: { ownedEffectsToPress?: boolean },
): boolean {
  const selfAsked =
    requiredSourceIds === null || requiredSourceIds.has(unit.id);
  // GH #119: the aura-evidenced offensive effects (Havoc Metamorphosis,
  // Doom Winds) are answered from the SAME occurrence intervals the enemy-CD
  // timeline uses — observed end, else a duration cap. They are
  // self-sourced, so only a filter that admits the unit itself sees them.
  // …not once its holder is dead: an occurrence's inferred end keeps the
  // length it was due to run (the countdown must not know a death still to
  // come — codex 85-tk-L5-T308-1f #2), but nothing is up on a dead unit
  // (1d #4 / 1e #4). On the combat itself (its units), as the T308 reading.
  const holderDead =
    (combat as { units?: unknown } | undefined)?.units !== undefined &&
    (unit.deathRecords ?? []).some(
      (d) =>
        d.timestamp <= timestampMs &&
        d.timestamp >= (combat?.startTime ?? -Infinity),
    );
  if (
    !holderDead &&
    selfAsked &&
    auraOffensiveActiveAt(unit, timestampMs, spellIdFilter, combat)
  )
    return true;
  // T340 (ruling R108), for the `[friendly offensive CD active]` tag alone
  // (`TAG_OFFENSIVE_READING`): an inert own effect is its press's, never a
  // span of its own — Kingsbane's stacks 394095 running on after the 385627
  // aura ended keep the tag up no longer. Which lives those are is the
  // timeline's own answer (`ownedEffectLivesOf`: the lives the interval
  // builder pairs, T308's run-on included, over the same bounds as the
  // occurrence path above), not a pairing of this reader's.
  // Every other reader — the panic check, `threatActiveAt`, the under-fire
  // check — keeps the stack as an offensive aura of its own (user ruling
  // 2026-11-28, option B: on 2,568 Kingsbane presses the ownership turned
  // four real defensives into panic presses, none of them one — 18e3feae r4
  // 0:57, a Divine Shield that broke Polymorph and took a Glacial Spike; the
  // stack was covering what the panic check does not read, a burst on a
  // teammate and a hit the defensive stopped).
  const ownedLives: IAuraOccurrenceResult["ownedEffectLives"] =
    reading?.ownedEffectsToPress === true
      ? ownedEffectLivesOf(unit, combat)
      : [];
  // …and the press they belong to is up while its own-id life runs,
  // whatever rows of that life the log has: with the stack's rows left out,
  // a press whose own APPLIED was lost (or written 50 ms after the stack)
  // must not read as nothing up (codex 85-tk-L4-T340-1 #2). From the
  // stack's own first row, never before the log shows an aura (-3 #3), to
  // the own-id life's end — the end row's instant itself is already off, as
  // a REMOVED reads everywhere here (-3 #1, 4b54036e r6: 385627 and 394095
  // both removed at 71.381 s).
  if (
    !holderDead &&
    selfAsked &&
    ownedLives.some(
      (l) =>
        l.startMs <= timestampMs &&
        timestampMs < l.ownerEndMs &&
        (spellIdFilter === undefined ||
          spellIdFilter(l.cooldownId, unit.spec) ||
          spellIdFilter(l.auraId, unit.spec)),
    )
  )
    return true;
  const unitsOfCombat = (
    combat as { units?: Record<string, ICombatUnit> } | undefined
  )?.units;
  // pipeline T341: the runs are the interval builder's (`offensiveRunsOf`);
  // the question's filters pick which of them ANSWER, after every source's
  // rows are paired — a source-less REMOVED closes the oldest open run of
  // the spell whoever's it is (codex 85-tk-L5-T308-1g #4: asked of mage B
  // alone, the 13 s removal closed B's copy, A's having been filtered out).
  // One run per aura AND source: two mages' Touch of the Magi on one target
  // are two debuffs, and the first one's REMOVED does not end the second
  // (5-2 2:55: Blãýsiêß's 210824 removed at 2:55.25 ended Thermia's, up to
  // 3:01.0, and Touch of Karma's press lost its `[friendly offensive CD
  // active]` — fact2Scan offensiveTag)
  for (const run of offensiveRunsOf(unit, combat)) {
    if (run.startMs > timestampMs) break;
    const admits =
      (requiredSourceIds === null ||
        requiredSourceIds.has(run.srcUnitId as string)) &&
      // fact2 (2026-10-20): asked of ANY source, the unit's own offensive
      // cooldown is a buff on it — a DEBUFF is an opponent's (once C10
      // resolved Feral Frenzy's 274838 to its cast, the friendly druid's
      // bleed on the enemy rogue read as the rogue's burst and the threat
      // gate dropped two uncleansed fears, ab7fbe2e 0:17)
      !(requiredSourceIds === null && run.debuffOnly) &&
      (spellIdFilter === undefined ||
        spellIdFilter(run.spellId, run.casterSpec) ||
        spellIdFilter(run.cdId, run.casterSpec));
    if (!admits) continue;
    // T340: a life the timeline gives its press is no span of its own
    if (
      ownedLives.length > 0 &&
      ownedEffectLifeOfRow(
        unit,
        {
          spellId: run.spellId,
          srcUnitId: run.srcUnitId,
          timestamp: run.startMs,
          logLine: { event: LogEvent.SPELL_AURA_APPLIED },
        },
        combat,
      ) !== undefined
    )
      continue;
    if (!run.inferredEnd) {
      if (timestampMs < run.endMs) return true;
      continue;
    }
    // fact8 D18: a REMOVED past the next run's start is that later run's
    // (34d5e5bc: the first Deathmark, its REMOVED lost, stayed "up" to the
    // second one's end 175 s later) — the builder splits the run there
    if (timestampMs >= run.nextStartMs) continue;
    // a life with no REMOVED ends at its holder's death, as the timeline
    // and the ledger end it (codex 85-tk-L5-T308-1c #5)
    if (
      (unit.deathRecords ?? []).some(
        (d) => d.timestamp > run.startMs && d.timestamp <= timestampMs,
      )
    )
      continue;
    // a REMOVED the log never wrote: up for its official length (+1 s) from
    // the run's last (re)application BY the instant — the builder's anchor
    // then, priced by the caster's talents (codex R6C-12 #2: a Colossus
    // Smash applied at 2:26 with no REMOVED tagged a Barkskin at 2:52;
    // 20-F19-01 #1 / #2: a 30 s talented Avenging Wrath, an Ignite refreshed
    // at 173 s), never off a later press's anchor (codex 85-tk-L2-T341-1 #2:
    // Combustion at 10 s, refreshed by the next press at 100.1 s, read up at
    // 70 s). Past the official cap the ticks that carried the run are
    // evidence, read below with their own bounds (#1, 776c428b r6: Ignite's
    // ticks past its cap, a miss after the death — the second of slack
    // belongs on the cap, not on the carried end). No known length → up to
    // the next run or the round's end, as the builder runs it.
    if (run.cap !== undefined) {
      let anchor = run.cap.anchors[0]!;
      for (const a of run.cap.anchors) if (a.atMs <= timestampMs) anchor = a;
      if (timestampMs <= anchor.capMs + OFFENSIVE_RUN_CAP_SLACK_MS) return true;
    } else if (timestampMs <= run.endMs) return true;
    // T308 (user 2026-11-27): …unless the log shows it still up past that
    // length — the burst ledger's and the timeline's own reading
    // (`auraSurelyUpEndMs`): then it ran on to its last evidence row,
    // ruling (B), never past its next run or the round's end (codex
    // 85-tk-L5-T308-1 #6: a Breath of Sindragosa ticking 4 s past its 8 s,
    // no REMOVED, read off by the threat gate while the timeline ran it
    // on). The round's end only on the combat itself (its units); a caster
    // this reader does not hold, no reading.
    const caster =
      run.srcUnitId === unit.id ? unit : unitsOfCombat?.[run.srcUnitId ?? ""];
    const fullS = buffFullDurationForCaster(run.spellId, caster, run.startMs);
    if (
      fullS === undefined ||
      caster === undefined ||
      combat === undefined ||
      unitsOfCombat === undefined
    )
      continue;
    // the press the life stands for at the instant: a later press of the
    // spell inside the run (its aura REFRESHed) opens a life of its own,
    // read from its own press as the timeline reads it (codex
    // 85-tk-L5-T308-1c #6); the next press is the caster's next cast row of
    // a button that puts the aura up, or the next run (1b #2,
    // `nextAuraPressMs`)
    let pressMs = run.startMs;
    for (
      let q = nextAuraPressMs(caster, run.spellId, run.cdId, pressMs);
      q <= timestampMs && q < run.nextStartMs;
      q = nextAuraPressMs(caster, run.spellId, run.cdId, pressMs)
    )
      pressMs = q;
    const pressFullS =
      pressMs === run.startMs
        ? fullS
        : (buffFullDurationForCaster(run.spellId, caster, pressMs) ?? fullS);
    const nextPressMs = Math.min(
      run.nextStartMs,
      nextAuraPressMs(caster, run.spellId, run.cdId, pressMs),
    );
    // never past the holder's death (#4)
    const untilMs = auraSurelyUpUntilMs(
      unit,
      run.startMs,
      Math.min(roundEndMs(combat as never), nextPressMs),
    );
    // …to its last evidence row (ruling (B), codex 85-tk-L5-T308-1h #1)
    const evidenceEndMs = auraSurelyUpEndMs(
      caster,
      unit,
      run.spellId,
      run.cdId,
      pressMs + pressFullS * 1000,
      untilMs,
      {
        run: run.cap,
        nextPressMs,
        otherAuraIds: otherEffectAurasOf(run.cdId, run.spellId),
        lifeStartMs: run.startMs,
      },
    );
    if (evidenceEndMs !== undefined && timestampMs <= evidenceEndMs)
      return true;
  }
  return false;
}

/**
 * Derive the pressure threshold for a unit from its recorded max HP (15% of max HP).
 * When no advanced HP data is available, falls back to a role-based estimate derived
 * from typical arena HP pools at Gladiator ilvl rather than a flat value.
 */
/** a unit's largest logged max HP, read once per advanced-action list (T39:
 * every panic-press probe mapped and spread the whole list — 0.9 s of a ×12
 * report render) */
const MAX_HP_OF_ACTIONS = new WeakMap<object, { n: number; maxHp: number }>();
function largestLoggedMaxHp(actions: ICombatUnit["advancedActions"]): number {
  const seen = MAX_HP_OF_ACTIONS.get(actions);
  if (seen && seen.n === actions.length) return seen.maxHp;
  // `Math.max`'s own reading: one unreadable (NaN) max HP makes the whole
  // answer NaN, and the caller falls back to the role's threshold (codex
  // 85-tk-H-T39-1)
  let maxHp = -Infinity;
  for (const a of actions) {
    const v = Number(a.advancedActorMaxHp);
    if (Number.isNaN(v)) {
      maxHp = NaN;
      break;
    }
    if (v > maxHp) maxHp = v;
  }
  MAX_HP_OF_ACTIONS.set(actions, { n: actions.length, maxHp });
  return maxHp;
}

export function getPressureThreshold(unit: ICombatUnit): number {
  if (unit.advancedActions.length > 0) {
    const maxHp = largestLoggedMaxHp(unit.advancedActions);
    if (maxHp > 0) return maxHp * PANIC_PRESS_PRESSURE_PCT;
  }
  // Role-based fallback: tanks absorb far more damage than the flat 250k implied
  if (TANK_SPECS.has(unit.spec)) return PANIC_PRESS_DAMAGE_THRESHOLD_TANK;
  if (HEALER_SPECS.has(unit.spec)) return PANIC_PRESS_DAMAGE_THRESHOLD_HEALER;
  return PANIC_PRESS_DAMAGE_THRESHOLD_DPS;
}

/**
 * Returns true if an enemy offensive CD was activated within `windowMs` AFTER `castMs`.
 * Checks both enemy self-buffs (e.g. Combustion applied to the enemy) and offensive
 * debuffs applied to the target (e.g. Deathmark placed on the friendly target).
 * A match here means the defensive was a valid pre-wall, not a panic press.
 */
function offensiveThreatStartedAfter(
  target: ICombatUnit,
  enemies: ICombatUnit[],
  enemyIds: Set<string>,
  castMs: number,
  windowMs: number,
): boolean {
  const windowEnd = castMs + windowMs;

  for (const enemy of enemies) {
    for (const aura of enemy.auraEvents) {
      if (aura.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
      if (
        !aura.spellId ||
        offensiveCdOfAura(
          aura.spellId,
          aura.srcUnitId === enemy.id ? enemy.spec : undefined,
        ) === undefined
      )
        continue;
      // a healer's throughput major is no threat (fact11 D16)
      if (isHealerHeldOffensive(offensiveCdOfAura(aura.spellId)!, enemy.spec))
        continue;
      // an enemy's own offensive cooldown is a buff on it — a DEBUFF there is
      // ours (a friendly mage's Touch of the Magi 210824), the rule
      // `hasOffensiveSpellActive` applies to the same question (codex
      // 20-F16-01 #1)
      if (aura.auraType === "DEBUFF") continue;
      if (aura.timestamp > castMs && aura.timestamp <= windowEnd) return true;
    }
  }

  for (const aura of target.auraEvents) {
    if (aura.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
    if (
      !aura.spellId ||
      offensiveCdOfAura(
        aura.spellId,
        enemies.find((e) => e.id === aura.srcUnitId)?.spec,
      ) === undefined
    )
      continue;
    if (!enemyIds.has(aura.srcUnitId)) continue;
    if (aura.timestamp > castMs && aura.timestamp <= windowEnd) return true;
  }

  return false;
}

/**
 * Detects major defensive casts where there is no sign of active enemy threat:
 * 1. No enemy has an Offensive-tagged self-buff active (e.g. Combustion, Recklessness)
 * 2. The defensive target has no Offensive-tagged debuff from an enemy (e.g. Deathmark, Colossus Smash)
 * 3. The target took < threshold damage in the 3 seconds immediately before the cast
 * 4. The target took < threshold damage in the 4 seconds immediately after the cast (pre-wall check)
 * 5. No enemy offensive CD was activated within 2 seconds after the cast (pre-wall check)
 *
 * All conditions must be true to flag a panic press.
 */
export function detectPanicDefensives(
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  combat: { startTime: number; endTime?: number },
): IPanicDefensive[] {
  return panicPressVerdicts(friends, enemies, combat)
    .filter((v) => v.cover === undefined)
    .map(({ cover: _cover, ...panic }) => panic);
}

/** Every press `detectPanicDefensives` finds no threat for, the ones that
 * covered something (`cover`) included — the detector keeps the rest. */
export function panicPressVerdicts(
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  combat: { startTime: number; endTime?: number },
): IPanicPressVerdict[] {
  // …with its units when the caller has them: the occurrence reader runs
  // an aura shown still up to the ROUND's end (a Solo Shuffle round's ending
  // death, which `roundEndMs` reads off its units and bracket) only on the
  // combat itself (T308; codex 85-tk-L5-T308-1 #3 / #6, 1b #5)
  const round =
    typeof combat.endTime === "number"
      ? {
          startTime: combat.startTime,
          endTime: combat.endTime,
          ...((combat as { units?: unknown }).units !== undefined
            ? {
                units: (combat as { units?: unknown }).units,
                startInfo: (combat as { startInfo?: unknown }).startInfo,
              }
            : {}),
        }
      : undefined;
  const friendlyIds = new Set(friends.map((u) => u.id));
  const enemyIds = new Set(enemies.map((u) => u.id));
  const unitMap = new Map(friends.map((u) => [u.id, u]));
  const panicSides = buildRosterSides([...friends, ...enemies]);
  const results: IPanicPressVerdict[] = [];
  // the enemy players and everything they summoned: a pet's stun is a
  // control, a guardian's swing an ability
  const roundUnits = Object.values(
    ((combat as { units?: Record<string, ICombatUnit> }).units ?? {}) as Record<
      string,
      ICombatUnit
    >,
  );
  const allUnits = roundUnits.length ? roundUnits : [...friends, ...enemies];
  const enemySources = enemySourceIds(enemies, allUnits);
  // what the aura reader is handed: the round, or — for a caller with no
  // end — everything logged (codex 85-tk-L6-T346-2 #5), and the casters it
  // prices a run by, the round's or the two teams' (-2 #6)
  const lastLoggedMs = allUnits.reduce(
    (max, u) =>
      Math.max(
        max,
        u.auraEvents[u.auraEvents.length - 1]?.timestamp ?? 0,
        ...(u.missesIn?.length
          ? [u.missesIn[u.missesIn.length - 1]!.timestamp]
          : []),
      ),
    combat.startTime,
  );
  const auraRound = {
    startTime: combat.startTime,
    endTime: round?.endTime ?? lastLoggedMs,
  };
  const castersById = new Map(allUnits.map((u) => [u.id, u]));
  // a Solo Shuffle round's ending death ends the round (-2 #3)
  const roundEndAtMs = round ? roundEndMs(round as never) : auraRound.endTime;

  for (const unit of friends) {
    // SPELL_CAST_SUCCESS events are in spellCastEvents, not actionOut
    for (const action of unit.spellCastEvents) {
      if (action.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      const spellId = action.spellId;
      if (!spellId || !MAJOR_DEFENSIVE_IDS.has(spellId)) continue;
      // a press after the round's end (`roundEndMs`: a Solo Shuffle round
      // is over at its deciding death) is not judged at all — neither a
      // panic press nor a press that covered something (pipeline T353,
      // codex 85-tk-L6-T346-4 #2: Barkskin 0.5 s past the deciding death
      // read `teammate` off post-round damage). A caller with no end judges
      // every press, as before.
      if (round && action.timestamp > roundEndAtMs) continue;
      // fact9 D17: a heal is no "major defensive used with no threat"
      if (isNotMajorDefensive(spellId)) continue;
      // an invisibility reduces nothing (user ruling R58, the overlap
      // reader's rule) and is no defensive to have pressed "with no threat"
      // (T346, user ruling 2026-11-28 「不算，直接不标」): 259 | 179 of the
      // 1,336 | 652 panic presses were Greater Invisibility
      if (isInvisibilityPress(spellId)) continue;
      // an Aura Mastery press that was the silence / interrupt immunity
      // throughout is no damage defensive to have pressed "with no threat";
      // one that switched to the wall is judged at the switch, where the
      // wall went up (`auraMasteryPressWallStartMs`; assembly review
      // 80-PIPE-170c-B156)
      const wallStartMs =
        spellId === AURA_MASTERY_ID
          ? auraMasteryPressWallStartMs(unit, action.timestamp)
          : action.timestamp;
      if (wallStartMs === undefined) continue;
      // GH #150: a self-only defensive protects its caster whatever unit the
      // cast row names (the caster's selection) — and, alongside the caster,
      // the ally its aura events prove a talent copied it to (Lifecinders
      // Obsidian Scales). The press is a panic only when NO recipient was
      // under threat.
      let recipients: ICombatUnit[];
      if (rendersOnCaster(spellId)) {
        const copy = allyCopyRecipient(unit.id, action, friends);
        recipients = copy ? [unit, copy] : [unit];
      } else {
        if (!friendlyIds.has(action.destUnitId)) continue;
        const dest = unitMap.get(action.destUnitId);
        recipients = dest ? [dest] : [];
      }

      // the instant the protection began (the press, for every spell but a
      // switched Aura Mastery); the entry keeps the press's own second
      const castMs = wallStartMs;
      const castTimeSeconds = (action.timestamp - combat.startTime) / 1000;
      const targetUnit: ICombatUnit | undefined = recipients[0];

      // 1. Enemy self-buffs: Combustion, Recklessness, etc. — never a
      // healer's throughput major (fact11 D16)
      if (
        enemies.some((e) =>
          hasOffensiveSpellActive(
            e,
            castMs,
            null,
            enemyBurstFilterOf(e),
            round,
          ),
        )
      )
        continue;

      const damageIn = (u: ICombatUnit | undefined, from: number, to: number) =>
        (u?.damageIn ?? [])
          .filter(
            (d) =>
              d.logLine.timestamp > from &&
              d.logLine.timestamp <= to &&
              // moved health is no pressure (pipeline T223)
              !isRedistributedDamageRow(u!, d, panicSides),
          )
          .reduce((sum, d) => sum + Math.abs(d.effectiveAmount), 0);
      const underPressure = (
        u: ICombatUnit | undefined,
        castMs = wallStartMs,
        /** damage after this is not read (the teammate reading stops at
         * the round's end; codex 85-tk-L6-T346-3 #3) */
        untilMs = Number.POSITIVE_INFINITY,
      ): boolean => {
        // 2. Offensive debuffs on the target from enemies: Deathmark, Colossus Smash, etc.
        if (u && hasOffensiveSpellActive(u, castMs, enemyIds, undefined, round))
          return true;
        // 3. Local pressure: raw damage to target in the 3s before this cast
        const pressureThreshold = u
          ? getPressureThreshold(u)
          : PANIC_PRESS_DAMAGE_THRESHOLD_DPS;
        // [castMs − window, castMs): the half-open window of the original filter
        const preCastDamage = (u?.damageIn ?? [])
          .filter(
            (d) =>
              d.logLine.timestamp >= castMs - PANIC_PRESS_PRE_CAST_WINDOW_MS &&
              d.logLine.timestamp < castMs &&
              !isRedistributedDamageRow(u!, d, panicSides),
          )
          .reduce((sum, d) => sum + Math.abs(d.effectiveAmount), 0);
        if (preCastDamage >= pressureThreshold) return true;
        // 3. Post-cast pressure: if the target took significant damage in the 4s after, it was a pre-wall
        return (
          damageIn(
            u,
            castMs,
            Math.min(castMs + PANIC_PRESS_POST_CAST_WINDOW_MS, untilMs),
          ) >= pressureThreshold
        );
      };
      // the threat read after the press stops at the round's end too: a hit
      // or a burst after a Solo Shuffle round's deciding death is not this
      // press's threat (codex 85-claude-b-T353-1 #1: Blessing of Protection
      // 3.4 s before the death, read as threatened off post-death hits)
      const threatUntilMs = round ? roundEndAtMs : Number.POSITIVE_INFINITY;
      const threatened = (u: ICombatUnit | undefined): boolean =>
        underPressure(u, wallStartMs, threatUntilMs) ||
        // 4. Enemy burst started within 2s after the cast — valid pre-wall, not a panic
        (!!u &&
          offensiveThreatStartedAfter(
            u,
            enemies,
            enemyIds,
            castMs,
            Math.min(ENEMY_BURST_POST_CAST_WINDOW_MS, threatUntilMs - castMs),
          ));
      if ((recipients.length ? recipients : [undefined]).some(threatened))
        continue;

      // what the press covered with no threat on its recipient (T346)
      // — the control at the PRESS (a switched Aura Mastery's wall starts
      // later; codex 85-tk-L6-T346-1 #6)
      const pressMs = action.timestamp;
      const pressLine = action.logLine.lineIndex;
      const controlled = [...new Set([unit, ...recipients])].some((u) =>
        namedCannotCastIntervals(u, enemySources, allUnits).some((iv) => {
          if (iv.lockout || iv.self || iv.disarm || iv.onPetId !== undefined)
            return false;
          // this control's own rows: the spell, from an enemy source (#8)
          const rowsAt = (ms: number, events: readonly LogEvent[]) =>
            u.auraEvents.filter(
              (a) =>
                a.spellId === iv.spellId &&
                a.timestamp === ms &&
                enemySources.has(a.srcUnitId) &&
                events.includes(a.logLine.event as LogEvent),
            );
          // on before the press: in the press's own millisecond by row
          // order, where the log gives one (#4)
          if (iv.from > pressMs) return false;
          if (iv.from === pressMs) {
            const on = rowsAt(pressMs, [LogEvent.SPELL_AURA_APPLIED]);
            if (
              pressLine !== undefined &&
              on.length > 0 &&
              on.every(
                (a) =>
                  a.logLine.lineIndex !== undefined &&
                  a.logLine.lineIndex > pressLine,
              )
            )
              return false;
          }
          // still on at the press: its end is later, or in the press's own
          // millisecond with no removal row logged ahead of the press
          const off = rowsAt(iv.to, [LogEvent.SPELL_AURA_REMOVED]);
          const offBeforePress =
            iv.to === pressMs &&
            pressLine !== undefined &&
            off.length > 0 &&
            off.every(
              (a) =>
                a.logLine.lineIndex !== undefined &&
                a.logLine.lineIndex < pressLine,
            );
          if (iv.to > pressMs || (iv.to === pressMs && !offBeforePress))
            return true;
          // off just ahead of the press's cast row (`CAST_ROW_LAG_MAX_MS`,
          // the removal-before-cast readers' bound; 12 | 2 broken controls
          // ended there, a Divine Shield's 1 ms before its own aura row) —
          // a LOGGED removal (#4), and not one the log gives to something
          // else: a BROKEN row of that control from any source in the
          // bound, or another unit's dispel of it (codex 85-tk-L6-T346-2
          // #4, -3 #1 #2)
          if (iv.to < pressMs - CAST_ROW_LAG_MAX_MS || off.length === 0)
            return false;
          const nearEnd = (ms: number) =>
            Math.abs(ms - iv.to) <= CAST_ROW_LAG_MAX_MS;
          const brokenByElse = u.auraEvents.some(
            (a) =>
              a.spellId === iv.spellId &&
              nearEnd(a.timestamp) &&
              (a.logLine.event === LogEvent.SPELL_AURA_BROKEN ||
                a.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL),
          );
          const dispelledByElse = (u.actionIn ?? []).some(
            (x) =>
              (x.logLine.event as LogEvent) === LogEvent.SPELL_DISPEL &&
              (x as { extraSpellId?: string }).extraSpellId === iv.spellId &&
              x.srcUnitId !== unit.id &&
              nearEnd(x.timestamp),
          );
          return !brokenByElse && !dispelledByElse;
        }),
      );
      // the immunity's own run on its recipient: the interval reader's (a
      // lost removal, a re-application, a rebroadcast are its to read; #2),
      // paired to the press as an external's aura is (`SAVE_CAST_AURA_PAIR_S`,
      // this caster's, the nearest; #5) and to no other press of it that
      // sits nearer (-2 #7). A hit counts inside the run and the round
      // (-2 #3), its boundary milliseconds by row order (#3), and only when
      // the immunity stops that spell's school (-2 #1).
      const blocked =
        MITIGATION_TABLE[spellId]?.pct === 100 &&
        recipients.some((u) => {
          const startOf = (iv: IAuraInterval) =>
            Math.round(auraRound.startTime + iv.fromS * 1000);
          const samePresses = unit.spellCastEvents
            .filter(
              (c) =>
                c.spellId === spellId &&
                c.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
            )
            .map((c) => c.timestamp);
          const run = buildAuraIntervals(u, auraRound, castersById)
            .filter(
              (iv) =>
                iv.spellId === spellId &&
                (iv.srcUnitId === undefined || iv.srcUnitId === unit.id) &&
                Math.abs(startOf(iv) - pressMs) <=
                  SAVE_CAST_AURA_PAIR_S * 1000 &&
                !samePresses.some(
                  (t) =>
                    Math.abs(startOf(iv) - t) <
                      Math.abs(startOf(iv) - pressMs) ||
                    // a tie goes to the earlier press (-3 #6)
                    (Math.abs(startOf(iv) - t) ===
                      Math.abs(startOf(iv) - pressMs) &&
                      t < pressMs),
                ),
            )
            .sort(
              (x, y) =>
                Math.abs(startOf(x) - pressMs) - Math.abs(startOf(y) - pressMs),
            )[0];
          if (!run) return false;
          const fromMs = startOf(run);
          const toMs = Math.min(
            Math.round(auraRound.startTime + run.toS * 1000),
            roundEndAtMs,
          );
          const onLine = u.auraEvents.find(
            (a) =>
              a.spellId === spellId &&
              a.srcUnitId === unit.id &&
              a.timestamp === fromMs &&
              a.logLine.event === LogEvent.SPELL_AURA_APPLIED,
          )?.logLine.lineIndex;
          return (u.missesIn ?? []).some((m) => {
            if (
              !enemySources.has(m.srcUnitId) ||
              !BLOCKED_MISS_TYPES.has(m.missType) ||
              !panicImmunityStopsSpell(spellId, m.spellId) ||
              // a deflection stops direct attacks only (Aspect of the
              // Turtle, `deflectsDirectAttacks`; -3 #4)
              (MITIGATION_TABLE[spellId]?.deflectsDirectAttacks === true &&
                m.logLine.event === LogEvent.SPELL_PERIODIC_MISSED)
            )
              return false;
            const line = m.logLine.lineIndex;
            if (m.timestamp < fromMs || m.timestamp > toMs) return false;
            if (
              m.timestamp === fromMs &&
              line !== undefined &&
              onLine !== undefined &&
              line < onLine
            )
              return false;
            const close = run.toRow;
            return !(
              close &&
              m.timestamp === close.ms &&
              line !== undefined &&
              line >= close.lineIndex
            );
          });
        });
      const cover: PanicPressCover | undefined = controlled
        ? "control"
        : blocked
          ? "blocked"
          : friends.some(
                (u) =>
                  !recipients.includes(u) &&
                  underPressure(u, pressMs, roundEndAtMs),
              )
            ? "teammate"
            : undefined;

      results.push({
        ...(cover ? { cover } : {}),
        timeSeconds: castTimeSeconds,
        casterSpec: specToString(unit.spec),
        casterName: unit.name,
        spellName: getEnglishSpellName(spellId, action.spellName),
        spellId,
        targetName: targetUnit?.name ?? action.destUnitName,
        targetSpec: targetUnit ? specToString(targetUnit.spec) : "Unknown",
      });
    }
  }

  results.sort((a, b) => a.timeSeconds - b.timeSeconds);
  return results;
}

export function formatPanicDefensivesForContext(
  panics: IPanicDefensive[],
): string[] {
  if (panics.length === 0) return [];
  const lines: string[] = [];
  lines.push(
    "QUESTIONABLE CD TIMING (major defensive used with no enemy offensive threat and target not under pressure):",
  );

  for (const p of panics) {
    lines.push(
      `  ⚠ Panic Press at ${fmtTime(p.timeSeconds)}: [${p.casterSpec}] used ${p.spellName} on ${p.targetName} [${p.targetSpec}] — no enemy offensive CDs or debuffs active, <250k incoming damage in prior 3s.`,
    );
  }

  return lines;
}

/** Whole-second kit tolerance shared with the recast audit. */
export const KIT_SLACK_S = 1;

export function contradictsKitCooldown(gapMs: number, statedSeconds: number): boolean {
  return gapMs < Math.round(statedSeconds * 1000) - KIT_SLACK_S * 1000;
}
