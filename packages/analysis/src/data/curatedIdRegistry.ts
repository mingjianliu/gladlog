/**
 * Registry of every HAND-MAINTAINED table keyed by (or containing) WoW spell
 * ids. Exists for one purpose: the Curated-List Completeness Rule's **reverse
 * pass** — intersect each list's own keys with the corpus-observed id set and
 * surface entries with zero occurrences. Spell ids are not stable across
 * expansions (GH #23: `DISPEL_PENALTY_SPELLS` knew Unstable Affliction only by
 * two ids that occur 0× in 1178 rounds while the live id had 1153
 * applications); an entry that was right when written stays in the file
 * looking authoritative forever, and nothing downstream can tell "the game
 * doesn't have that" from "the list is stale".
 *
 * Generated tables (official DB2 mining) are deliberately NOT here — they are
 * refreshed by datagen, not hand-kept, and their universe is the whole game.
 * Mixed tables (generated ∪ hand layer) list only the hand layer. A corpus
 * snapshot that only ever grows is neither: `OBSERVED_SNAPSHOTS` below.
 *
 * Consumers: `packages/eval/scripts/curatedRotScan.ts` (report) and
 * `test/curatedIdRegistry.test.ts` (shape). When you add a new hand table of
 * spell ids anywhere in this package, add an entry — the registry is the
 * index, and the rule has never been the missing piece (CLAUDE.md).
 */
import { CUSTOM_TALENT_MODIFIERS } from "../../scripts/datagen/customTalentModifiers";
import { routes } from "../actionWindows/actionArea";
import areaReceipts from "../actionWindows/actionAreaReceipts.json";
import { instant } from "../actionWindows/actionChannel";
import { core } from "../actionWindows/actionCocoon";
import { allowedRateCarriers, excludedRecoveryTalents, RECHARGE_AURAS } from "../actionWindows/actionDevastationRecovery";
import { competing } from "../actionWindows/actionDevotion";
import { disputed, executeCasts, infusionTriggers, paidSpells,priestInstants } from "../actionWindows/actionGcd";
import { competingHealCasts } from "../actionWindows/actionGerminationReceipt";
import { directHit, incomingDirectHit } from "../actionWindows/actionHostile";
import { naturesSwiftness,regrowthConsumers, rootsConsumers } from "../actionWindows/actionNextUse";
import { CASTER_AREAS,PLACED_AREAS } from "../actionWindows/actionReach";
import { recipientControlOverrides } from "../actionWindows/actionRecipient";
import { consumers } from "../actionWindows/actionResource";
import { effects } from "../actionWindows/actionSwiftmend";
import { directCastRows, selectedInstantRules } from "../actionWindows/actionTiming";
import { invocationAuras,invocationChildren } from "../actionWindows/actionTriggered";
import { allyButtons, openingAuras, rateAuras, rateCarriers, selfButtons, tolerances } from "../actionWindows/actionVariable";
import { armamentOpportunityIds } from "../actionWindows/armamentOpportunities";
import { BASELINE_BUTTONS_BY_SPEC } from "../actionWindows/foeOpening";
import { GCD_FLOOR_MANA } from "../actionWindows/gcdFloorCosts";
import { eruptionDiscountAuras, regrowthManaRules } from "../actionWindows/stepPower";
import { temporaryChargeTalents } from "../actionWindows/temporaryCharge";
import { temporaryChargeIds } from "../actionWindows/temporaryCharge";
import {
  ANTI_MAGIC_SHELL_ANSWER_IDS,
  BURST_LEAD_CD_EXCLUDED_IDS,
  REFLECT_ANSWER_IDS,
  SELF_HEAL_RELAY_IDS,
  SELF_SAVE_ANSWER_IDS,
  TEAM_HEAL_WALL_ANSWER_IDS,
  TOTEM_RELOCATION_IDS,
} from "../analysis/burstWindowDecisionPoints";
import { CD_WASTE_EXCLUDED_IDS } from "../analysis/candidateFindings";
import { HEALER_TEAM_BURST_IDS } from "../analysis/candidates/cooldownTiming";
import {
  CRISIS_DIRECT_SELF_HEALS,
  CRISIS_MOBILITY_PRESS_IDS,
  CRISIS_PROC_ANSWERS,
  CRISIS_PROTECTIVE_ANSWER_IDS,
} from "../analysis/crisisDecisionPoints";
import { DOT_AURA_NEVER_TICKS_IDS } from "../context/matchTimelineSections";
import { REFLECT_OWN_DAMAGE_IDS } from "../context/spellOutcomeLines";
import {
  DEFERRED_DAMAGE_SPELL_IDS,
  ENDS_WITH_ITS_CHARGE_IDS,
} from "../context/timelineHelpers";
import {
  CHANNELED_CD_SPELL_IDS,
  ENEMY_MAJOR_BUFF_SPELL_IDS,
  HEALER_CAST_SPELL_ID_TO_NAME,
  HEALING_AMPLIFIER_SPELL_IDS,
  MANA_COOLDOWN_SPELL_IDS,
} from "../context/timelineHelpers";
import { ENEMY_UTILITY_EXTRA_IDS } from "../context/timelineSections/enemyCd";
import { HARD_CAST_KILL_SPELLS } from "../context/timelineSections/enemyHardCast";
import {
  DARK_SIMULACRUM_COPY_BUFF_ID,
  DARK_SIMULACRUM_ID,
} from "../context/timelineSections/friendlyUtilityPress";
import { DISPEL_EFFECT_PRESS_IDS } from "../context/timelineSections/minorDispels";
import { ascendanceRecovery } from "../utils/ascendanceRecharge";
import { AURA_PRESS_BY_ERA } from "../utils/auraActivationEra";
import { BUFF_ALWAYS_SPENT_BY, COOLDOWN_FROM_AURA_END } from "../utils/auraEndCooldown";
import {
  EMPYREAL_BLAZE_TALENT_ID,
  GRANTED_AURA_BUDGETS,
  HOLY_FIRE_AURA_ID,
  OWN_EFFECT_END_EVIDENCE,
  PERIODIC_HEAL_LOWER_BOUND_IDS,
} from "../utils/auraIntervals";
import {
  AURA_MASTERY_ID,
  AURA_MASTERY_IMMUNITY_AURA_ID,
  CONCENTRATION_AURA_ID,
  DEVOTION_AURA_ID,
} from "../utils/auraMasteryBranch";
import {
  EXPIRY_REAPPLYING_AURAS,
  REAPPLYING_CAST_IDS_BY_AURA,
  REAPPLYING_HIT_IDS_BY_AURA,
  SILENT_REPRESS_AURAS,
} from "../utils/auraRebroadcast";
import { deathStrikeShield } from "../utils/bloodShieldReceipt";
import { brewmasterRechargeIds } from "../utils/brewmasterRecharge";
import { CASTER_SIDE_LINK_AURA_IDS } from "../utils/brokenRowBreaker";
import {
  NO_FIXED_DURATION_IDS,
  SPELL_DURATION_OVERRIDES,
  TIME_SPIRAL_PRESS_FLOOR_COPY_IDS,
  TIMEWALKER_LENGTHENED_IDS,
} from "../utils/buffDuration";
import {
  ATTACK_LOCK_AURA_IDS,
  BLADESTORM_AURA_IDS,
  UNRELENTING_ONSLAUGHT_TALENT_ID,
  USABLE_IN_BLADESTORM_WITH_TALENT,
} from "../utils/castingLocks";
import { NO_PLAYER_CONTROL_IDS } from "../utils/castMissRows";
import {   COMPANION_CAST_ROWS,
COMPANION_LEAD_MS,
  COPY_CAST_IDS,
  LATER_STAGE_COPY_IDS,
  LOOSE_IMPACT_IDS,
} from "../utils/castPress";
import { ALLY_PULL_IDS } from "../utils/castStopEvidence";
import {   BREAKABLE_CC_SPELL_IDS,
  CC_AVOIDANCE_BUFF_SPELLS,
  CC_AVOIDANCE_FACT_ONLY_IDS,
  CHARGE_SPENT_AVOIDANCE_IDS,
  DRUID_FORM_BUFFS,
  GROUND_CC_SPELL_IDS,
  LOCK_IGNORING_CAST_IDS,
  MAGIC_ONLY_IMMUNITY_IDS,
MECHANIC_LIMITED_AVOIDANCE_BUFFS,
  PHYSICAL_CC_IDS,
  PRE_TELEPORT_POSITION_SPELL_IDS,
  REFLECT_ONLY_AVOIDANCE_IDS,
  REPOSITIONING_SPELL_IDS,
  SINGLE_VICTIM_GROUND_CC_IDS,
  TARGET_BOUND_MOBILITY_IDS,
  TARGETED_CC_DODGE_SPELLS,
  TREMOR_BREAKABLE_CC_IDS,
} from "../utils/ccTrinketAnalysis";
import {   ESSENCE_BURST_AURA_IDS,
PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS,
  REVERSION_UPGRADE_PROC_AURA_ID,
  SPIRIT_OF_REDEMPTION_AURA_IDS,
  STASIS_REPLAY_UPGRADED_FROM,
  STASIS_STORABLE_DISPEL_IDS,
  STASIS_STORABLE_HEAL_IDS,
} from "../utils/combatStates";
import {   ADDITIONAL_OVERLAP_DEFENSIVE_IDS,
  ALLY_REACH_GRANTED_BY_TALENT,
  ALLY_REACH_REQUIRES_PVP_TALENT,
  AURA_ACTIVATION_PROVES_BUTTON_IDS,
  AURA_IS_THE_PRESS_IDS,
  AURA_ONLY_ACTIVATION_IDS,
  BASELINE_DEFENSIVE_BY_SPEC,
CASTER_RENDERED_HEAL_CD_IDS,
  CD_ROLE_TAGS,
  CONTROL_ENDING_BUTTON_IDS,
  COOLDOWN_ON_DISPEL_IDS,
  DEAD_RELEASE_EFFECT_IDS,
  ENEMY_TARGET_DEFENSIVE_IDS,
  FORBEARANCE_GATED_IDS,
  FROZEN_ORB_GROUND_EFFECT,
  HAND_CANONICAL_IDS,
  HYPOTHERMIA_AURA_ID,
  HYPOTHERMIA_GATED_IDS,
  LIFE_SAVING_IMMUNITY_IDS,
  NON_SUBSTITUTE_DEFENSIVE_IDS,
  NOT_DEFENSIVE_BY_NAME_IDS,
  PASSIVE_PROC_CAST_IDS,
  PRESS_TRIGGERED_HEAL_IDS,
  PROC_ONLY_ACTIVATION_IDS,
  RESPONSE_ONLY_DEFENSIVE_IDS,
  SELF_CAST_NOOP_EXTERNAL_IDS,
  SHARED_CHARGE_NOT_SPENT_BY_SPEC,
  SPEC_EXCLUSIVE_SPELLS,
  STUN_PURGE_WITHHELD_IDS,
  TEAM_HEAL_CD_IDS,
  TEAM_SAVE_CD_IDS,
  THROUGHPUT_EMPOWER_DEFENSIVE_IDS,
  USABLE_WHILE_CC_CONDITIONAL,
  USABLE_WHILE_CC_GAP_IDS,
  USABLE_WHILE_FEARED_GAP_IDS,
} from "../utils/cooldowns";
import { UNUSED_SELF_COVERAGE_UNMODELLED } from "../utils/counterfactual";
import { CONTROL_TARGET_CREATURE_TYPES } from "../utils/creatureType";
import { AUTO_ATTACK_REPLACEMENT_IDS } from "../utils/damagePress";
import {   EXTERNAL_DEFENSIVE_SPELLS,
  IMMUNITY_SPELLS,
} from "../utils/deathOutcomeAnalysis";
import {
  DEMON_FORM_BEAM_IDS,
  FURIOUS_THROWS_TALENT_ID,
  HAVOC_FURY_COSTS,
  SHATTERED_DESTINY_TALENT_ID,
} from "../utils/demonForm";
import { eradicateIds } from "../utils/demonHunterEradicate";
import { formCooldownIds } from "../utils/demonHunterFormCooldown";
import { demonHunterHasteIds } from "../utils/demonHunterHaste";
import { demonHunterReceiptRecoveries } from "../utils/demonHunterReceiptRecharge";
import { devourerRecovery } from "../utils/devourerRecharge";
import {
  BACKLASH_CC_SPELL_IDS,
  CAST_PRICED_REMOVAL_PRESS_IDS,
  CLEANSE_SPELLS_BY_TYPE,
  COMP_DEPENDENT_PURGE_TARGETS,
  DEFENSIVE_REMOVALS_NOT_CLEANSES,
  DISPEL_COOLDOWNS_BY_SPELL,
  DISPEL_PENALTY_SPELLS,
  DISPEL_TYPE_TALENT_GATES,
  GREATER_PURGE_SPELL_ID,
  PURGE_BLOCKLIST,
  PURGE_GATE_SPELL_BY_SPEC,
  PURGE_SPELLS_BY_SPEC,
  RESERVED_REMOVAL_IDS,
  STELLAR_PROTECTION_PENALIZED_SPELLS,
  UNPURGEABLE_MAGIC_AURAS,
} from "../utils/dispelAnalysis";
import {
  DELAYED_REPEAT_DEBUFF_IDS,
  MOVEMENT_ROOT_BREAK_DISPEL_IDS,
} from "../utils/dispelKind";
import {   AOE_CC_FOLD_WINDOW_S,
  AOE_CC_LANDING_WINDOW_S,
  AOE_CC_SPELL_IDS,
  DR_CATEGORY_HAND_IDS,
SELF_DR_SPELL_IDS,
} from "../utils/drAnalysis";
import {
  AURA_EMPOWERING_WALLS,
  KW_OWN_ROTATIONAL_ABSORB_AURA_IDS,
  KW_REDIRECT_PROTECTION_AURA_IDS,
  KW_UNTARGETABLE_AURA_IDS,
  PASSIVE_ABSORB_PROC_AURAS,
  RIDER_ABSORB_SAVE_AURAS,
  STEALTH_KEPT_BY_ALLOWED_PRESS_IDS,
} from "../utils/enemyDefensives";
import {
  HEAL_FACT_LINE_IDS,
  TALENT_REDUCTION_FACT_LINE_IDS,
} from "../utils/enemyDefensives";
import { NON_PLAYER_INTERRUPT_IDS } from "../utils/enemyInterrupts";
import { EXTERNAL_DAMAGE_SHIELD_IDS } from "../utils/externalDamage";
import { GAP_CLOSER_BUTTONS,  GAP_CLOSER_COOLDOWN_UNKNOWN_IDS, GAP_CLOSER_SPELL_IDS } from "../utils/gapClosers";
import {
  GRIMOIRE_IMP_LORD_ID,
  WARLOCK_SINGE_MAGIC_ID,
} from "../utils/grimoireImpLord";
import { HAUNT_RECHARGE_ID } from "../utils/hauntRecharge";
import { HEAL_ABSORB_SELF_SAVE_IDS } from "../utils/healAbsorbSave";
import {
  SPEC_PRIMARY_CC,
  TALENT_TRIGGERED_CONTROL_BUTTONS,
} from "../utils/healerExposureAnalysis";
import {
  HEALER_AVOIDANCE_SPELLS,
  INVISIBLE_NOT_UNTARGETABLE_AURA_IDS,
} from "../utils/healerExposureAnalysis";
import {
  AVENGING_WRATH_AURA_IDS,
  CAST_BORNE_AURA_IDS,
  GIFT_QUEEN_AURA_ID,
  HERALD_PROC_BUNDLE_IDS,
  PRESS_PROOF_AURA_IDS,
  REFORESTATION_PROOF,
  SUMMON_BORNE_AURA_IDS,
} from "../utils/hiddenPress";
import {
  ATTACKER_SIDE_ABSORB_IDS,
  DEFERRAL_ROW_ONLY_SHIELD_IDS,
  DEFERRAL_SHIELD_DAMAGE_IDS,
  REDISTRIBUTION_DAMAGE_IDS,
} from "../utils/incomingPressure";
import { TOUCH_OF_KARMA_FEED_IDS } from "../utils/karmaFeed";
import {
  KICK_LOCKOUT_KICKER_TALENTS,
  KICK_LOCKOUT_VICTIM_AURAS,
  KICK_LOCKOUT_VICTIM_MODIFIERS,
} from "../utils/kickLockout";
import { KILL_ATTEMPT_NON_ANCHOR_CDS } from "../utils/killAttempts";
import { UNACCOUNTED_SAVE_IDS } from "../utils/killAttemptSaveAccount";
import {
  DAMAGE_TRANSFER_ROW_IDS,
  EXECUTE_KILLING_BLOW_IDS,
} from "../utils/killingBlow";
import { PVP_TRINKET_SPELL_IDS } from "../utils/killWindowTargetSelection";
import { LOCK_LATE_OVERRIDE_BUFFS } from "../utils/lockLateOverride";
import { tempoRule } from "../utils/maelstromRecharge";
import {   ASCENDANCE_ENH_ID,
  DEATH_TRIGGERED_WRATH,
  DEMONIC_TALENT_ID,
  DOOM_WINDS_PRESS_ID,
  EYE_BEAM_ID,
METAMORPHOSIS_FORM_CAST_IDS,
  METAMORPHOSIS_PRESS_CAST_IDS,
  OFFENSIVE_AURA_EVIDENCE,
  OFFENSIVE_FORM_FACT_AURAS,
  PRESS_OWNED_INERT_EFFECT_AURA_IDS,
} from "../utils/offensiveAuraOccurrences";
import { KW_HOLD_ENDS_AT_REMOVED_IDS } from "../utils/offensiveWindows";
import { FILLED_HEAL_IDS,
  PRESS_LINE_WHITELIST_IDS,
  TIME_STOP_AURA_IDS,
TRINKET_LINE_IDS, } from "../utils/offListPress";
import {
  OVERGROWTH_BUFF_ID,
  OVERGROWTH_BUNDLE_CAST_IDS,
  OVERGROWTH_SPENDING_PRESS_IDS,
} from "../utils/overgrowthBundle";
import { OVERRIDE_VARIANT_SHARES_BY_ERA } from "../utils/overrideVariantEra";
import { ABSORB_LOGGED_REDUCTION_IDS } from "../utils/ownShieldAbsorb";
import { beasts } from "../utils/packRecovery";
import {
  DISMISS_PET_SPELL_ID,
  PET_COMMAND_SPELL_IDS,
  PET_SUMMON_SPELL_IDS,
} from "../utils/petPresence";
import { ONE_HIT_PER_UNIT_PRESS_IDS } from "../utils/pressCutByImmunity";
import {
  ADAPTATION_LOCKOUT_AURA_ID,
  ADAPTATION_TRIGGER_AURA_ID,
} from "../utils/pvpTrinketUses";
import { pyrocosmRecharge } from "../utils/pyrocosmRecharge";
import { REPLAY_CHARGE_SPACING } from "../utils/replayCooldown";
import { sentinelIds, sentinelRecovery } from "../utils/sentinelRecharge";
import { OFFENSIVE_CD_DEAD_IDS,
  OFFENSIVE_CD_SPELL_IDS,
  OFFENSIVE_EFFECT_ACTIVATION_IDS,
  OFFENSIVE_PRESS_FACT_IDS,
  SPEC_GATED_OFFENSIVE_CD_IDS,
  SPELL_EFFECT_OVERRIDES as SPELL_DANGER_OVERRIDES,
} from "../utils/spellDanger";
import {
  CC_THREAT_REACH_RULED_YD,
  HEALER_REACH_SPELLS,
  SNIPER_TRAINING_PRICED_IDS,
  SPATIAL_PARADOX_HEALER_AURA_ID,
  ZONE_EXTERNAL_RADIUS_YD,
} from "../utils/spellRange";
import { BROKEN_BY_ACTION_IDS,
  OUT_OF_COMBAT_ONLY_CONTROL_IDS,
  SEES_HIDDEN_AURA_IDS,
  STEALTH_ONLY_CONTROL_IDS,
  STEALTH_STATE_AURA_IDS,
} from "../utils/stealthControl";
import { controls, recallDebuffs } from "../utils/swiftRecall";
import {
  OFFENSIVE_PURGE_TALENT_IDS,
  TALENT_BEHAVIORS,
} from "../utils/talentBehaviors";
import {
  DATED_COOLDOWN_VALUES,
  PER_RANK_COOLDOWN_TALENTS,
  RULED_COOLDOWN_VALUES,
} from "../utils/talentModifiers";
import { thunderlordRecovery } from "../utils/thunderlordRecharge";
import { strategistCasts, warriorRecoveries } from "../utils/warriorRecharge";
import {
  HEAL_NOT_MAJOR_DEFENSIVE_IDS,
  KW_IN_HAND_ONLY_DEFENSIVE_IDS,
  KW_MAJOR_DEFENSIVE_IDS,
  KW_NOT_UP_AS_DEFENSE_IDS,
  KW_UNPRESSED_NOT_IN_HAND_IDS,
  MOBILITY_NOT_MAJOR_DEFENSIVE_IDS,
  NON_RESCUE_HEAL_CAST_IDS,
} from "./abilityProfile";
import {
  CASTLESS_DOUBTS,
  CASTLESS_LEDGER_ONLY,
  CASTLESS_PRESSES,
  NO_CAST_LOG_PRESS_IDS,
  RECIPIENT_AURA_PRESS_IDS,
} from "./auraActivation";
import {
  CAST_DAMAGE_SPELL_IDS,
  RANGED_SHOT_DAMAGE_IDS,
} from "./castDamageSpells";
import {
  castEffectPairs,
  TALENT_EFFECT_AURAS_OF_CAST,
} from "./castEffectAuras";
import { CASTER_WINDOW_DURATIONS } from "./casterWindowDurations";
import {
  CAST_PARAM_DURATIONS,
  PRESS_APPLICATIONS_OVERLAP,
  SUPERCHARGED_FINISHERS,
} from "./castParamDurations";
import {
  AURA_KEYED_BREAK_RACIALS,
  CLASS_CC_BREAK_ABILITIES,
} from "./ccBreakAbilities";
import { CHANNEL_TICK_DISPEL_IDS } from "./channelTickDispelsGenerated";
import {
  SET_BONUS_COOLDOWN_ROWS,
  SET_BONUS_DURATION_ROWS,
  SET_BONUS_PER_EVENT_DURATIONS,
} from "./classSetBonuses";
import { classMetadata } from "./classSpells";
import { CONDITIONAL_POOL_AMBIGUITIES } from "./conditionalPoolAmbiguities";
import { CONTROL_RULED_OUT_AURA_IDS } from "./controlRuledOut";
import { CURATED_ABILITY_FACTS } from "./curatedAbilityFacts";
import { DISPEL_VERDICTS } from "./dispelVerdicts";
import {
  DRUID_FORM_AURA_IDS,
  FORM_BOUND_BUFF_IDS,
  FORM_COOLDOWN_BUFF_BY_CAST_ID,
} from "./druidForms";
import { ENEMY_CAUSED_SELF_DAMAGE_IDS } from "./enemyCausedSelfDamage";
import {   ENEMY_HEAL_CD_IDS,
  ENEMY_HEAL_CD_ROSTER_ELSEWHERE,
ENEMY_HEAL_CD_SPEC,
} from "./enemyHealCds";
import { PASSIVE_HASTE_TALENTS } from "./hasteRating";
import { HEALER_HELD_OFFENSIVE_SPEC } from "./healerHeldOffensive";
import { HEALING_VERDICTS, PROPOSED_HEALING_VERDICTS } from "./healingVerdicts";
import { PAID_HOSTILE_MELEE } from "./hostileMelee";
import { KEEP_RANGE_COOLDOWNS } from "./keepRangeCooldowns";
import {
  KICKED_CONTROL_OVERRIDE_IDS,
  KICKED_DAMAGE_OVERRIDE_IDS,
  KICKED_HEAL_OVERRIDE_IDS,
  KICKED_OTHER_OVERRIDE_IDS,
} from "./kickedSpellCategories";
import { MANA_COST_SOURCES, UNEXPLAINED_MANA_DEBITS } from "./manaCostSources";
import { MITIGATION_OVERRIDES, NO_MITIGATION_IDS } from "./mitigationData";
import { MITIGATION_VERDICTS } from "./mitigationVerdicts";
import { NO_COOLDOWN_ROW_BUTTON_IDS } from "./noCooldownRowButtons";
import { OBSERVED_DAMAGE_SPELL_IDS } from "./observedDamageSpellIds";
import {
  CHANNEL_PROXY_IDS,
  DRINK_AURA_IDS,
  OWN_FLIGHT_AURA_IDS,
} from "./occupancyAuras";
import { riderShieldPairs } from "./ownShieldLinks";
import { PRESS_EFFECT_CHAIN_AURAS,PRESS_EFFECT_CHAIN_HOLDER_SOURCED } from "./pressEffectChains";
import { PRESS_TRIGGERED_CAST_OVERRIDES } from "./pressTriggeredCastOverrides";
// the generated half only: the hand half is its own entry (codex
// 85-tk-L6-T475-1 #5 — a rot hit must name the file that holds the id)
import { PRESS_TRIGGERED_CAST_IDS as PRESS_TRIGGERED_CAST_IDS_GENERATED } from "./pressTriggeredCastsGenerated";
import {
  HIGH_VALUE_PURGEABLE_BUFFS,
  PURGE_WHITELIST_DATA_BLOCKED,
} from "./purgeWhitelist";
import {
  OFFENSIVE_RACIAL_WINDOW_IDS,
  RACIAL_ABILITIES,
  RACIAL_TRINKET_LOCK_MS,
  SHARED_CD_RACIAL_SPELL_IDS,
} from "./racialAbilities";
import { replayEffectIds } from "./replayRechargeRules";
import {
  DISENTANGLEMENT_EFFECT_ID,
  SHATTERING_THROW_CAST_ID,
  SHATTERING_THROW_DISPEL_ID,
  SHATTERING_THROW_REMOVES,
  SHIV_REMOVES,
  SHIV_SPELL_ID,
} from "./scopedPurges";
import { SECOND_STAGE_PRESSES } from "./secondStagePresses";
import { SELF_REMOVAL_SPELL_IDS } from "./selfRemovals";
import { SILENCE_AURAS_NOT_KICKS, SPELL_CATEGORIES } from "./spellCategories";
import {
  BUFF_DURATION_TALENT_MODIFIERS,
  CC_DURATION_TALENT_MODIFIERS,
  NULL_MAGIC_CONFIRMED_CONTROLS,
  OPPRESSING_ROAR_AURA_IDS,
  PRISMATIC_BARRIER_AURA_IDS,
  SANCTUARY_DURATION_CONFIRMED_CONTROLS,
} from "./spellEffectData";
import {
  ARENA_DURATION_RULINGS,
  CORPUS_COOLDOWN_PATCHES,
  CORPUS_DURATION_PATCHES,
  DISPEL_TYPES,
  SPELL_EFFECT_OVERRIDES,
} from "./spellEffectOverrides";
import spellIdLists, {
  ENEMY_ALLY_SAVE_IDS,
  ENEMY_AREA_SAVE_IDS,
  ENEMY_IMMUNITY_EXTERNAL_CASTS,
  ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS,
  ENEMY_IMMUNITY_SAVE_AURAS,
  ENEMY_IMMUNITY_TEAM_PROC_AURAS,
  ENEMY_INVISIBILITY_AURAS,
  ENEMY_PROC_SAVES,
  ENEMY_REDIRECT_SAVE_IDS,
  ENEMY_SELF_DEFENSIVE_HAND_MECHANISMS,
  ENEMY_SELF_SAVE_ONLY_IDS,
  FRIENDLY_PRESS_LINE_ONLY_IDS,
  INVISIBLE_FACT_LINE_IDS,
  MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS,
} from "./spellIdLists";
import { SPELL_NAME_PATCHES } from "./spellNamePatches";
import { HAND_UNPARRYABLE_SPELL_IDS } from "./spellParry";
import { trinketSpellIds } from "./spellTags";
import { DAWNLIGHT_CHARGE_SPENDS,
DAWNLIGHT_STRIKE_IDS,   PRESS_OUTCOME_AURAS,
ROLL_ENHANCEMENT_AURA_IDS, SHAMAN_HIDDEN_CAST_EFFECTS,   TOOLTIP_DURATION_ROWS,
  TOOLTIP_PER_EVENT_DURATIONS,
  TOOLTIP_PER_HIT_DURATIONS,
} from "./talentDurationTooltips";
import { TALENT_MITIGATION_MODIFIERS } from "./talentMitigationModifiers";
import { TALENT_REPLACES } from "./talentReplaces";
import { TALENT_REPLACE_VARIANT_IDS } from "./talentReplaceVariants";
import {   ALLY_CAST_COOLDOWN_REDUCTIONS,
BREWS,   CONSUMED_BUFF_PRESS_COOLDOWNS,
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionOwner,
  FELBLADE_RETREAT_SPENDS,
  FREE_RECAST_WINDOWS,
  FRENZIED_REGENERATION_STARLORD,
  IDLE_COOLDOWN_CREDITS,
LEAD_THE_CHARGE_CLASS_ROWS,
  ON_INTERRUPT_COOLDOWN_REDUCTIONS,
  PER_PRESS_STACK_COOLDOWNS,
SHAMAN_TOTEM_IDS,   STACKED_RATE_CARRIERS,
THERMAL_FINGERS_TALENTS,   TIME_SPIRAL_FREE_PRESSES,
  UNPRICED_COOLDOWN_TALENTS,
  UP_TO_COOLDOWN_REDUCTIONS,
  VERDANT_EMBRACE_PRIMACY,
} from "./talentScriptedCooldowns";
import unverifiedReturnTimes from "./unverifiedReturnTimes.json";
import {
  WALL_EDGE_DERIVED_DAMAGE_IDS,
  WALL_EDGE_SOURCE_BOOSTS,
  WALL_EDGE_STATE_AURAS,
  WALL_EDGE_WAR_SPELL_IDS,
} from "./wallEdgeInterference";
import { WARLOCK_PET_CAST_FUNCTION } from "./warlockPets";

/** What kind of id the list holds — decides which corpus event stream can vouch for it. */
export type CuratedIdKind = "cast" | "aura" | "talent" | "mixed" | "hit";

export interface CuratedIdTable {
  /** Export name, unique. */
  name: string;
  /** Source file, repo-relative to packages/analysis/src. */
  file: string;
  kind: CuratedIdKind;
  /** All spell ids the table asserts anything about, as numeric strings. */
  ids: () => string[];
}

const keys = (o: object) => Object.keys(o);
const set = (s: Iterable<string | number>) => [...s].map(String);
const t = (
  name: string,
  file: string,
  kind: CuratedIdKind,
  ids: () => Array<string | number | undefined | null>,
): CuratedIdTable => ({
  name,
  file,
  kind,
  ids: () => [
    ...new Set(
      ids()
        .filter((x) => x != null)
        .map(String),
    ),
  ],
});

/**
 * The corpus snapshots a script writes and a refresh only adds to: the
 * universe a generator asks DB2 about. Not hand tables — no entry claims the
 * spell is live, so the readers of `CURATED_ID_TABLES` (which talents our
 * code names, …) do not see them. The reverse pass still applies, read the
 * other way: an id this season's logs no longer hold is a retired spell whose
 * answer in the generated table costs nothing, and it stays — deleting it
 * would turn "DB2 says no weapon class" into "never asked" for the older logs
 * that hold it. `curatedRotScan --observed-damage` lists them against a
 * snapshot of the season made the same way; the shared observed set cannot
 * judge them (a hit's id is often in no cast or aura row).
 */
export const OBSERVED_SNAPSHOTS: readonly CuratedIdTable[] = [
  t("OBSERVED_DAMAGE_SPELL_IDS", "data/observedDamageSpellIds.ts", "hit", () =>
    set(OBSERVED_DAMAGE_SPELL_IDS),
  ),
];

export const CURATED_ID_TABLES: readonly CuratedIdTable[] = [
  // Extract spell IDs before DB2 filtering. Exclude effect rows, costs, specs and trait nodes.
  t("actionTriggered.invocationChildren", "actionWindows/actionTriggered.ts", "mixed", () =>
    [...invocationChildren],
  ),
  t("actionTriggered.invocationAuras", "actionWindows/actionTriggered.ts", "mixed", () =>
    [...invocationAuras],
  ),
  t("actionVariable.rateCarriers", "actionWindows/actionVariable.ts", "mixed", () =>
    [...rateCarriers],
  ),
  t("actionVariable.openingAuras", "actionWindows/actionVariable.ts", "mixed", () =>
    [...openingAuras],
  ),
  t("actionVariable.rateAuras", "actionWindows/actionVariable.ts", "mixed", () =>
    [...rateAuras],
  ),
  t("actionVariable.selfButtons", "actionWindows/actionVariable.ts", "mixed", () =>
    [...selfButtons],
  ),
  t("actionVariable.allyButtons", "actionWindows/actionVariable.ts", "mixed", () =>
    [...allyButtons],
  ),
  t("actionArea.routes", "actionWindows/actionArea.ts", "mixed", () =>
    [...routes].flatMap(([id, [, effect]]) => [id, effect]),
  ),
  t("actionAreaReceipts", "actionWindows/actionAreaReceipts.json", "mixed", () =>
    Object.entries(areaReceipts).flatMap(([id, route]) => [id, route[0]]),
  ),
  t("actionChannel.instant", "actionWindows/actionChannel.ts", "cast", () =>
    [...instant],
  ),
  t("actionCocoon.core", "actionWindows/actionCocoon.ts", "aura", () =>
    [...core],
  ),
  t("actionDevastationRecovery.excludedRecoveryTalents", "actionWindows/actionDevastationRecovery.ts", "talent", () =>
    [...excludedRecoveryTalents],
  ),
  t("actionDevastationRecovery.allowedRateCarriers", "actionWindows/actionDevastationRecovery.ts", "aura", () =>
    [...allowedRateCarriers],
  ),
  t("actionGcd.executeCasts", "actionWindows/actionGcd.ts", "cast", () =>
    [...executeCasts],
  ),
  t("stepPower.eruptionDiscountAuras", "actionWindows/stepPower.ts", "aura", () =>
    [...eruptionDiscountAuras],
  ),
  t("actionGerminationReceipt.competingHealCasts", "actionWindows/actionGerminationReceipt.ts", "cast", () =>
    [...competingHealCasts],
  ),
  t("actionDevastationRecovery.RECHARGE_AURAS", "actionWindows/actionDevastationRecovery.ts", "aura", () =>
    [...RECHARGE_AURAS],
  ),
  t("actionDevotion.competing", "actionWindows/actionDevotion.ts", "aura", () =>
    [...competing],
  ),
  t("actionGcd.disputed", "actionWindows/actionGcd.ts", "cast", () =>
    [...disputed],
  ),
  t("actionNextUse.regrowthConsumers", "actionWindows/actionNextUse.ts", "cast", () =>
    [...regrowthConsumers],
  ),
  t("actionNextUse.rootsConsumers", "actionWindows/actionNextUse.ts", "cast", () =>
    [...rootsConsumers],
  ),
  t("actionReach.PLACED_AREAS", "actionWindows/actionReach.ts", "cast", () =>
    [...PLACED_AREAS],
  ),
  t("actionReach.CASTER_AREAS", "actionWindows/actionReach.ts", "cast", () =>
    [...CASTER_AREAS],
  ),
  t("actionRecipient.recipientControlOverrides", "actionWindows/actionRecipient.ts", "aura", () =>
    [...recipientControlOverrides],
  ),
  t("actionResource.consumers", "actionWindows/actionResource.ts", "cast", () =>
    [...consumers],
  ),
  t("actionSwiftmend.effects", "actionWindows/actionSwiftmend.ts", "aura", () =>
    [...effects],
  ),
  t("actionGcd.infusionTriggers", "actionWindows/actionGcd.ts", "cast", () =>
    [...infusionTriggers].flatMap(([key, [, , clock]]) => [key.split("/")[1], clock]),
  ),
  t("actionGcd.priestInstants", "actionWindows/actionGcd.ts", "cast", () =>
    [...priestInstants.values()].flatMap((rows) => [...rows.keys()]),
  ),
  t("actionGcd.paidSpells", "actionWindows/actionGcd.ts", "cast", () =>
    Object.keys(paidSpells),
  ),
  t("GCD_FLOOR_MANA", "actionWindows/gcdFloorCosts.ts", "cast", () =>
    Object.values(GCD_FLOOR_MANA).flatMap((row) => Object.keys(row)),
  ),
  t("actionHostile.directHit", "actionWindows/actionHostile.ts", "mixed", () =>
    [...directHit].flat(),
  ),
  t("actionHostile.incomingDirectHit", "actionWindows/actionHostile.ts", "mixed", () =>
    [...incomingDirectHit].flatMap(([id, [hit]]) => [id, hit]),
  ),
  t("actionNextUse.naturesSwiftness", "actionWindows/actionNextUse.ts", "mixed", () =>
    [naturesSwiftness.aura, naturesSwiftness.nextUse.talent, ...naturesSwiftness.consumers],
  ),
  t("actionTiming.directCastRows", "actionWindows/actionTiming.ts", "talent", () =>
    [...directCastRows.values()],
  ),
  t("actionTiming.selectedInstantRules", "actionWindows/actionTiming.ts", "mixed", () =>
    selectedInstantRules.flatMap((row) => [row.spell, row.talent]),
  ),
  t("actionVariable.tolerances", "actionWindows/actionVariable.ts", "cast", () =>
    [...tolerances.keys()].map((key) => key.split("/")[1]),
  ),
  t("stepPower.regrowthManaRules", "actionWindows/stepPower.ts", "mixed", () =>
    regrowthManaRules.flatMap((row) => [row.aura, ...row.consumers]),
  ),
  t("pressEffectChains.PRESS_EFFECT_CHAIN_HOLDER_SOURCED", "data/pressEffectChains.ts", "mixed", () =>
    [...PRESS_EFFECT_CHAIN_HOLDER_SOURCED],
  ),
  t("combatStates.PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS", "utils/combatStates.ts", "mixed", () =>
    [...PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS],
  ),
  t("cooldowns.CASTER_RENDERED_HEAL_CD_IDS", "utils/cooldowns.ts", "mixed", () =>
    [...CASTER_RENDERED_HEAL_CD_IDS],
  ),
  t("drAnalysis.SELF_DR_SPELL_IDS", "utils/drAnalysis.ts", "mixed", () =>
    [...SELF_DR_SPELL_IDS],
  ),
  t("gapClosers.GAP_CLOSER_COOLDOWN_UNKNOWN_IDS", "utils/gapClosers.ts", "mixed", () =>
    [...GAP_CLOSER_COOLDOWN_UNKNOWN_IDS],
  ),
  t("killAttemptSaveAccount.UNACCOUNTED_SAVE_IDS", "utils/killAttemptSaveAccount.ts", "mixed", () =>
    [...UNACCOUNTED_SAVE_IDS],
  ),
  t("offListPress.TRINKET_LINE_IDS", "utils/offListPress.ts", "mixed", () =>
    [...TRINKET_LINE_IDS],
  ),
  t("offListPress.FILLED_HEAL_IDS", "utils/offListPress.ts", "mixed", () =>
    [...FILLED_HEAL_IDS],
  ),
  t("offensiveAuraOccurrences.METAMORPHOSIS_FORM_CAST_IDS", "utils/offensiveAuraOccurrences.ts", "mixed", () =>
    [...METAMORPHOSIS_FORM_CAST_IDS],
  ),
  t("packRecovery.beasts", "utils/packRecovery.ts", "mixed", () =>
    [...beasts],
  ),
  t("spellDanger.OFFENSIVE_CD_DEAD_IDS", "utils/spellDanger.ts", "mixed", () =>
    [...OFFENSIVE_CD_DEAD_IDS],
  ),
  t("stealthControl.BROKEN_BY_ACTION_IDS", "utils/stealthControl.ts", "mixed", () =>
    [...BROKEN_BY_ACTION_IDS],
  ),
  t("warriorRecharge.strategistCasts", "utils/warriorRecharge.ts", "mixed", () =>
    [...strategistCasts],
  ),
  t("talentDurationTooltips.ROLL_ENHANCEMENT_AURA_IDS", "data/talentDurationTooltips.ts", "mixed", () =>
    [...ROLL_ENHANCEMENT_AURA_IDS],
  ),
  t("talentDurationTooltips.DAWNLIGHT_STRIKE_IDS", "data/talentDurationTooltips.ts", "mixed", () =>
    [...DAWNLIGHT_STRIKE_IDS],
  ),
  t("talentScriptedCooldowns.SHAMAN_TOTEM_IDS", "data/talentScriptedCooldowns.ts", "mixed", () =>
    [...SHAMAN_TOTEM_IDS],
  ),
  t("talentScriptedCooldowns.BREWS", "data/talentScriptedCooldowns.ts", "mixed", () =>
    [...BREWS],
  ),
  t("talentScriptedCooldowns.THERMAL_FINGERS_TALENTS", "data/talentScriptedCooldowns.ts", "mixed", () =>
    [...THERMAL_FINGERS_TALENTS],
  ),
  t("talentScriptedCooldowns.LEAD_THE_CHARGE_CLASS_ROWS", "data/talentScriptedCooldowns.ts", "mixed", () =>
    [...LEAD_THE_CHARGE_CLASS_ROWS],
  ),
  t("enemyHealCds.ENEMY_HEAL_CD_SPEC", "data/enemyHealCds.ts", "mixed", () =>
    Object.keys(ENEMY_HEAL_CD_SPEC),
  ),
  t("auraActivationEra.AURA_PRESS_BY_ERA", "utils/auraActivationEra.ts", "mixed", () =>
    Object.keys(AURA_PRESS_BY_ERA),
  ),
  t("overrideVariantEra.OVERRIDE_VARIANT_SHARES_BY_ERA", "utils/overrideVariantEra.ts", "mixed", () =>
    Object.keys(OVERRIDE_VARIANT_SHARES_BY_ERA),
  ),
  t("ccTrinketAnalysis.MECHANIC_LIMITED_AVOIDANCE_BUFFS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    [...MECHANIC_LIMITED_AVOIDANCE_BUFFS.keys()],
  ),
  t("castPress.COMPANION_LEAD_MS", "utils/castPress.ts", "cast", () =>
    [...COMPANION_LEAD_MS.keys()],
  ),
  t("gapClosers.GAP_CLOSER_BUTTONS", "utils/gapClosers.ts", "cast", () =>
    GAP_CLOSER_BUTTONS.flat(),
  ),
  t("warriorRecharge.warriorRecoveries", "utils/warriorRecharge.ts", "mixed", () =>
    warriorRecoveries.flatMap((row) => [row.key, row.target, ...row.relatedIds]),
  ),
  t("demonHunterReceiptRecharge.demonHunterReceiptRecoveries", "utils/demonHunterReceiptRecharge.ts", "mixed", () =>
    demonHunterReceiptRecoveries.flatMap((row) => [row.key, ...row.targets, ...row.relatedIds]),
  ),
  t("demonHunterHaste.demonHunterHasteIds", "utils/demonHunterHaste.ts", "mixed", () => demonHunterHasteIds),
  t("demonHunterEradicate.eradicateIds", "utils/demonHunterEradicate.ts", "mixed", () => eradicateIds),
  t("demonHunterFormCooldown.formCooldownIds", "utils/demonHunterFormCooldown.ts", "mixed", () => formCooldownIds),
  t("ascendanceRecharge.ascendanceRecovery", "utils/ascendanceRecharge.ts", "mixed", () =>
    [ascendanceRecovery.key, ascendanceRecovery.target, ...ascendanceRecovery.relatedIds],
  ),
  t("thunderlordRecharge.thunderlordRecovery", "utils/thunderlordRecharge.ts", "mixed", () =>
    [thunderlordRecovery.key, thunderlordRecovery.target],
  ),
  t("swiftRecall.controls", "utils/swiftRecall.ts", "mixed", () =>
    [...controls].flatMap(([id, row]) => [id, row.aura]),
  ),
  t("swiftRecall.recallDebuffs", "utils/swiftRecall.ts", "mixed", () =>
    [...recallDebuffs],
  ),
  t("talentDurationTooltips.SHAMAN_HIDDEN_CAST_EFFECTS", "data/talentDurationTooltips.ts", "mixed", () =>
    Object.entries(SHAMAN_HIDDEN_CAST_EFFECTS).flatMap(([id, row]) => [id, row.castId, ...(row.otherTriggerIds ?? [])]),
  ),
  t("talentDurationTooltips.DAWNLIGHT_CHARGE_SPENDS", "data/talentDurationTooltips.ts", "mixed", () =>
    [...DAWNLIGHT_CHARGE_SPENDS.castSpellIds, DAWNLIGHT_CHARGE_SPENDS.chargeAuraId],
  ),
  // scripts/datagen/
  t("CUSTOM_TALENT_MODIFIERS", "../scripts/datagen/customTalentModifiers.ts", "cast", () =>
    keys(CUSTOM_TALENT_MODIFIERS),
  ),
  t("CUSTOM_TALENT_MODIFIERS_TALENTS", "../scripts/datagen/customTalentModifiers.ts", "talent", () =>
    Object.values(CUSTOM_TALENT_MODIFIERS).flatMap((mods) => mods.map((mod) => mod.talentSpellId)),
  ),
  // data/
  t("SPELL_CATEGORIES", "data/spellCategories.ts", "mixed", () =>
    keys(SPELL_CATEGORIES),
  ),
  // T489 (ruling R124): a dispel row's effect id → the press that made it
  t(
    "DISPEL_EFFECT_PRESS_IDS",
    "context/timelineSections/minorDispels.ts",
    "mixed",
    () => [
      ...keys(DISPEL_EFFECT_PRESS_IDS),
      ...Object.values(DISPEL_EFFECT_PRESS_IDS),
    ],
  ),
  t("classMetadata", "data/classSpells.ts", "cast", () =>
    classMetadata.flatMap((c) => c.abilities.map((a) => a.spellId)),
  ),
  t("SPELL_EFFECT_OVERRIDES", "data/spellEffectOverrides.ts", "cast", () =>
    keys(SPELL_EFFECT_OVERRIDES),
  ),
  t("SPELL_NAME_PATCHES", "data/spellNamePatches.ts", "mixed", () =>
    keys(SPELL_NAME_PATCHES),
  ),
  // GH #86 (2026-09-22): a warlock pet's signature casts, the fallback that
  // names the pet when its npcId is not listed; the npcId half of the same
  // table rides on npcRosterScan.ts like CRITICAL_NON_PLAYER_NPC_NAMES.
  t("WARLOCK_PET_CAST_FUNCTION", "data/warlockPets.ts", "cast", () =>
    keys(WARLOCK_PET_CAST_FUNCTION),
  ),
  t("DISPEL_TYPES", "data/spellEffectOverrides.ts", "aura", () =>
    keys(DISPEL_TYPES),
  ),
  t(
    "spellIdLists.bigDefensiveSpellIds",
    "data/spellIdLists.ts",
    "cast",
    () => spellIdLists.bigDefensiveSpellIds,
  ),
  t(
    "spellIdLists.attributedMitigationSpellIds",
    "data/spellIdLists.ts",
    "cast",
    () => spellIdLists.attributedMitigationSpellIds,
  ),
  t(
    "spellIdLists.externalDefensiveSpellIds",
    "data/spellIdLists.ts",
    "cast",
    () => spellIdLists.externalDefensiveSpellIds,
  ),
  // Triage 2026-09-29 (enemy-def F-E7 / F-E4 / F-E9): the enemy-only save
  // sets — read by enemyDefensives.ts alone ([ENEMY DEF] + KILL ATTEMPTS).
  t(
    "spellIdLists.ENEMY_SELF_SAVE_ONLY_IDS",
    "data/spellIdLists.ts",
    "cast",
    () => set(ENEMY_SELF_SAVE_ONLY_IDS),
  ),
  // 2026-10-11: the self defensives whose `[ENEMY DEF]` label the official
  // profile cannot give (Evasion, Nether Ward, Alter Time) — cast ids
  t(
    "spellIdLists.ENEMY_SELF_DEFENSIVE_HAND_MECHANISMS",
    "data/spellIdLists.ts",
    "cast",
    () => keys(ENEMY_SELF_DEFENSIVE_HAND_MECHANISMS),
  ),
  // 2026-10-27: presses labelled by the removal alone (Master's Call — the
  // corpus does not bear out the official immunity) — cast ids
  t(
    "spellIdLists.MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS",
    "data/spellIdLists.ts",
    "cast",
    () => set(MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS),
  ),
  t("spellIdLists.ENEMY_ALLY_SAVE_IDS", "data/spellIdLists.ts", "cast", () =>
    set(ENEMY_ALLY_SAVE_IDS),
  ),
  t(
    "spellIdLists.ENEMY_REDIRECT_SAVE_IDS",
    "data/spellIdLists.ts",
    "cast",
    () => set(ENEMY_REDIRECT_SAVE_IDS),
  ),
  // enemy-def F-E5 / F-E6 (ruling A25, split by effect in D8): the
  // immunity-kind saves, aura-keyed; the proc saves (Cheat Death and Cauterize
  // log only their proc aura, Nature's Guardian only its heal); and the
  // cast → aura pairs of immunities put on an ally.
  t(
    "spellIdLists.ENEMY_IMMUNITY_SAVE_AURAS",
    "data/spellIdLists.ts",
    "aura",
    () => keys(ENEMY_IMMUNITY_SAVE_AURAS),
  ),
  // fact6 D17: the immunity-kind saves a teammate's proc puts on each carrier
  t(
    "spellIdLists.ENEMY_IMMUNITY_TEAM_PROC_AURAS",
    "data/spellIdLists.ts",
    "aura",
    () => set(ENEMY_IMMUNITY_TEAM_PROC_AURAS),
  ),
  // user ruling U-KA3: the immunity-kind auras that hold while they are up
  t(
    "spellIdLists.ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS",
    "data/spellIdLists.ts",
    "aura",
    () => set(ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS),
  ),
  // user ruling D6: the invisibility aura whose carrier goes unseen (Greater
  // Invisibility; no wall since R58) — with the three above, "the log never
  // shows it end"
  t(
    "spellIdLists.ENEMY_INVISIBILITY_AURAS",
    "data/spellIdLists.ts",
    "aura",
    () => keys(ENEMY_INVISIBILITY_AURAS),
  ),
  // rulings R58 / R61: the press whose [ENEMY DEF] line is `(invisible, …)`
  t(
    "spellIdLists.INVISIBLE_FACT_LINE_IDS",
    "data/spellIdLists.ts",
    "cast",
    () => keys(INVISIBLE_FACT_LINE_IDS),
  ),
  t("spellIdLists.ENEMY_PROC_SAVES", "data/spellIdLists.ts", "aura", () =>
    keys(ENEMY_PROC_SAVES),
  ),
  t(
    "spellIdLists.ENEMY_IMMUNITY_EXTERNAL_CASTS",
    "data/spellIdLists.ts",
    "mixed",
    () => [
      ...keys(ENEMY_IMMUNITY_EXTERNAL_CASTS),
      ...Object.values(ENEMY_IMMUNITY_EXTERNAL_CASTS),
    ],
  ),
  // enemy-def F-E21 (ruling A′15): class abilities that remove control, and
  // the break racials logged only as a buff (buff id → racial cast id).
  t("CLASS_CC_BREAK_ABILITIES", "data/ccBreakAbilities.ts", "cast", () =>
    keys(CLASS_CC_BREAK_ABILITIES),
  ),
  t("AURA_KEYED_BREAK_RACIALS", "data/ccBreakAbilities.ts", "aura", () =>
    keys(AURA_KEYED_BREAK_RACIALS),
  ),
  // enemy-def F-E1a's SELF_WALL_AURA_TO_CAST_ID left the registry with fact2
  // C10 (2026-10-20): it is derived from the generated cast→effect table now.
  // enemy-def F-E1b / crisis-external F-A1b (ruling A15): cast-anchored area saves.
  t("spellIdLists.ENEMY_AREA_SAVE_IDS", "data/spellIdLists.ts", "cast", () =>
    set(ENEMY_AREA_SAVE_IDS),
  ),
  // GH #91 round 2 (2026-09-22): the ally-applied absorb shields the
  // during-external contract admits (one member, Life Cocoon).
  t(
    "externalDamage.EXTERNAL_DAMAGE_SHIELD_IDS",
    "utils/externalDamage.ts",
    "aura",
    () => [...EXTERNAL_DAMAGE_SHIELD_IDS],
  ),
  // GH #29 阶段 0(2026-08-22):这张并集表**过去不在登记里**,而它正是
  // `MAJOR_DEFENSIVE_IDS`(9 个生产消费者,含 candidateFindings / momentSnapshot)
  // 的原料。反向腐烂扫描因此扫不到它:有 4 个 id 只存在于这张并集里,另外两张
  // 分表没有 —— 闪避 5277、神圣赞美诗 64843、宁静 740、神圣显灵 200183
  // (2026-08-22 实测四条在 S2 语料里都还活着,所以是盲区不是事故)。
  t(
    "spellIdLists.externalOrBigDefensiveSpellIds",
    "data/spellIdLists.ts",
    "cast",
    () => spellIdLists.externalOrBigDefensiveSpellIds,
  ),
  // GH #31 ②(2026-09-02):kill-window 家族的单源花名册(旧 externalOrBig
  // 手工表 − Apotheosis + Ancient of Lore;官方面方案实测被否,降级为审计,
  // 见 abilityProfile.ts 该常量的 doc comment)。
  t(
    "abilityProfile.KW_MAJOR_DEFENSIVE_IDS",
    "data/abilityProfile.ts",
    "cast",
    () => [...KW_MAJOR_DEFENSIVE_IDS],
  ),
  // 10-20 用户裁定(fact1215 复测 idx 54):就绪的 Alter Time 算手里的大减伤,
  // 按下后不算「身上有」(R7)。
  // T99 (user ruling R45 2026-11-15): a same-button second stage's refused
  // row is a press of its cooldown in `pressed during it`
  t(
    "secondStagePresses.SECOND_STAGE_PRESSES",
    "data/secondStagePresses.ts",
    "cast",
    () => [...SECOND_STAGE_PRESSES.keys()],
  ),
  // T534 (GH #244): the copy ids that are a button's deliberate later
  // stage, and the impact ids paired off the strict shape
  t("castPress.LATER_STAGE_COPY_IDS", "utils/castPress.ts", "cast", () => [
    ...LATER_STAGE_COPY_IDS,
  ]),
  t("castPress.LOOSE_IMPACT_IDS", "utils/castPress.ts", "cast", () => [
    ...LOOSE_IMPACT_IDS.keys(),
    ...[...LOOSE_IMPACT_IDS.values()].flat(),
  ]),
  // T530 (GH #234): talents that are a flat percent of haste
  t("pyrocosmRecharge", "utils/pyrocosmRecharge.ts", "mixed", () => [
    pyrocosmRecharge.key, pyrocosmRecharge.glorious, pyrocosmRecharge.target, pyrocosmRecharge.fireball,
    pyrocosmRecharge.meteorite, pyrocosmRecharge.phoenix, pyrocosmRecharge.combustion, pyrocosmRecharge.incandescence,
  ]),
  t("replayRechargeRules", "data/replayRechargeRules.ts", "mixed", replayEffectIds),
  t("deathStrikeShield", "utils/bloodShieldReceipt.ts", "mixed", () => [
    deathStrikeShield.press, deathStrikeShield.heal, deathStrikeShield.aura,
  ]),
  t("tempoRule", "utils/maelstromRecharge.ts", "mixed", () => [...tempoRule.targets, ...tempoRule.relatedIds]),
  t("brewmasterRecharge", "utils/brewmasterRecharge.ts", "mixed", () => brewmasterRechargeIds),
  t("sentinelRecovery", "utils/sentinelRecharge.ts", "mixed", () => [sentinelRecovery.target, ...sentinelIds()]),
  t("hauntRecharge", "utils/hauntRecharge.ts", "cast", () => [HAUNT_RECHARGE_ID]),
  t("devourerRecovery", "utils/devourerRecharge.ts", "mixed", () => [
    devourerRecovery.target,
    ...devourerRecovery.relatedIds,
  ]),
  t("hasteRating.PASSIVE_HASTE_TALENTS", "data/hasteRating.ts", "talent", () =>
    Object.keys(PASSIVE_HASTE_TALENTS),
  ),
  // codex 85-tk-K-T99-2: the mapping's values are ids the readers key on too
  // (the first press, and the aura scan5/t99 finds a release by)
  t(
    "secondStagePresses.SECOND_STAGE_PRESSES.firstStageId",
    "data/secondStagePresses.ts",
    "cast",
    () => [...SECOND_STAGE_PRESSES.values()].map((s) => s.firstStageId),
  ),
  t(
    "secondStagePresses.SECOND_STAGE_PRESSES.readyAuraId",
    "data/secondStagePresses.ts",
    "aura",
    () => [...SECOND_STAGE_PRESSES.values()].map((s) => s.readyAuraId),
  ),
  t(
    "abilityProfile.KW_IN_HAND_ONLY_DEFENSIVE_IDS",
    "data/abilityProfile.ts",
    "cast",
    () => [...KW_IN_HAND_ONLY_DEFENSIVE_IDS],
  ),
  // 10-20 用户裁定:没按过的治疗(Desperate Prayer、Divine Hymn、Tranquility)
  // 和只能给队友的(Blessing of Sacrifice)不算「手里有」。
  // 11-02 用户裁定(fact9 D21):治疗与仅控制免疫的不在爆发台账里叫
  // 「major defensive up」,span 状态机照旧计时。
  // fact9 D17 (user 2026-11-03): heals no reader files as a major defensive
  t(
    "abilityProfile.HEAL_NOT_MAJOR_DEFENSIVE_IDS",
    "data/abilityProfile.ts",
    "cast",
    () => [...HEAL_NOT_MAJOR_DEFENSIVE_IDS],
  ),
  // fact10 D12 (user 2026-11-04): movement buttons out of the ready set
  t(
    "abilityProfile.MOBILITY_NOT_MAJOR_DEFENSIVE_IDS",
    "data/abilityProfile.ts",
    "cast",
    () => [...MOBILITY_NOT_MAJOR_DEFENSIVE_IDS],
  ),
  t(
    "abilityProfile.KW_NOT_UP_AS_DEFENSE_IDS",
    "data/abilityProfile.ts",
    "cast",
    () => [...KW_NOT_UP_AS_DEFENSE_IDS],
  ),
  t(
    "abilityProfile.KW_UNPRESSED_NOT_IN_HAND_IDS",
    "data/abilityProfile.ts",
    "cast",
    () => [...KW_UNPRESSED_NOT_IN_HAND_IDS],
  ),
  // 10-20 用户裁定(fact1215 复测 idx 50):种族的进攻 buff 算进攻大招,并入
  // OFFENSIVE_CD_SPELL_IDS(Ancestral Call 的四个光环一起登记)。
  t("OFFENSIVE_RACIAL_WINDOW_IDS", "data/racialAbilities.ts", "mixed", () => [
    ...OFFENSIVE_RACIAL_WINDOW_IDS,
  ]),
  // 10-20 用户裁定(fact1215 复测 idx 11):Counterspell 6 秒是 Improved
  // Counterspell 持有者的值;天赋明确没有的踢人者锁 5 秒。
  t("KICK_LOCKOUT_KICKER_TALENTS", "utils/kickLockout.ts", "mixed", () => [
    ...Object.keys(KICK_LOCKOUT_KICKER_TALENTS),
    ...Object.values(KICK_LOCKOUT_KICKER_TALENTS).map((t) => t.talentSpellId),
  ]),
  // 10-20 用户裁定(fact1215 复测 idx 22):随别的按键出现的吸收盾单独写
  // [ENEMY DEF](Shield of Vengeance 跟着 Ret 的 Divine Protection)。
  t(
    "KW_OWN_ROTATIONAL_ABSORB_AURA_IDS",
    "utils/enemyDefensives.ts",
    "aura",
    () => set(KW_OWN_ROTATIONAL_ABSORB_AURA_IDS),
  ),
  // R168(用户裁决 12-06):记成吸收的减伤(宁静 740)不算 R147 那句里的护盾。
  t(
    "ABSORB_LOGGED_REDUCTION_IDS",
    "utils/ownShieldAbsorb.ts",
    "aura",
    () => set(ABSORB_LOGGED_REDUCTION_IDS),
  ),
  // R50(用户裁决 11-18,GitHub #223):击杀窗口跨度机里反魔法护罩的按键持有
  // 到它自己的 REMOVED 为止;施法 id = 光环 id。
  t("KW_HOLD_ENDS_AT_REMOVED_IDS", "utils/offensiveWindows.ts", "cast", () =>
    set(KW_HOLD_ENDS_AT_REMOVED_IDS),
  ),
  // F20 用户裁决 1(10-28):随别的按键出现的自身吸收盾也算「自己按出来的」
  // (Chi Cocoon 跟 Invoke Chi-Ji / Enveloping Mist)。语料选出的表,10-28 在
  // 605 上重量(阈值沿用 90 %),wide 未跑。
  t("OWN_SHIELD_RIDERS", "data/ownShieldLinks.ts", "mixed", () =>
    riderShieldPairs().flatMap(([aura, cast]) => [aura, cast]),
  ),
  t("KW_UNTARGETABLE_AURA_IDS", "utils/stealthActionEnd.ts", "aura", () =>
    set(KW_UNTARGETABLE_AURA_IDS),
  ),
  t("KW_REDIRECT_PROTECTION_AURA_IDS", "utils/enemyDefensives.ts", "aura", () =>
    set(KW_REDIRECT_PROTECTION_AURA_IDS),
  ),
  t("RIDER_ABSORB_SAVE_AURAS", "utils/enemyDefensives.ts", "aura", () => [
    ...RIDER_ABSORB_SAVE_AURAS.keys(),
  ]),
  t("PASSIVE_ABSORB_PROC_AURAS", "utils/enemyDefensives.ts", "aura", () => [
    ...PASSIVE_ABSORB_PROC_AURAS.keys(),
  ]),
  // GH #155(10-21):天赋 tooltip 写明、语料验证过的持续时间延长。
  t("TOOLTIP_DURATION_ROWS", "data/talentDurationTooltips.ts", "mixed", () => [
    ...Object.keys(TOOLTIP_DURATION_ROWS),
    ...Object.values(TOOLTIP_DURATION_ROWS).flatMap((rs) =>
      rs.map((r) => r.talentSpellId),
    ),
  ]),
  t("CASTER_WINDOW_DURATIONS", "data/casterWindowDurations.ts", "mixed", () => [
    ...Object.keys(CASTER_WINDOW_DURATIONS),
    ...Object.values(CASTER_WINDOW_DURATIONS).flatMap((r) => [
      ...r.windowCastIds,
      ...(r.notWithTalentSpellId ? [r.notWithTalentSpellId] : []),
    ]),
  ]),
  t(
    "TOOLTIP_PER_EVENT_DURATIONS",
    "data/talentDurationTooltips.ts",
    "mixed",
    () => [
      ...Object.keys(TOOLTIP_PER_EVENT_DURATIONS),
      ...Object.values(TOOLTIP_PER_EVENT_DURATIONS).map((p) => p.talentSpellId),
      // the casts that extend it (`SHAMAN_CAST_TIME_SPELLS`, weekly review
      // 2026-10-24: hand-kept, decides Spiritwalker's Momentum's length)
      ...Object.values(TOOLTIP_PER_EVENT_DURATIONS).flatMap((p) =>
        p.event === "press"
          ? [...p.qualifyingSpellIds, ...(p.endsAtCastIds ?? [])]
          : [],
      ),
      // the aura whose gain extends it, and the stack aura / talent read at
      // its start (pipeline T309: Fired Up, Savor the Moment)
      ...Object.values(TOOLTIP_PER_EVENT_DURATIONS).flatMap((p) =>
        p.event === "aura-gain"
          ? [
              p.gainAuraId,
              ...(p.startStacks
                ? [p.startStacks.stackAuraId, p.startStacks.talentSpellId]
                : []),
            ]
          : [],
      ),
      // the auras whose spending extends it and the presses that spend them,
      // and the stack aura read at its start alone (pipeline T338: Breath of
      // Sindragosa, Arcane Surge)
      ...Object.values(TOOLTIP_PER_EVENT_DURATIONS).flatMap((p) =>
        p.event === "aura-spend"
          ? Object.entries(p.spendAuras).flat(2)
          : p.event === "start-stacks"
            ? [p.stackAuraId]
            : [],
      ),
      // the effect rows read as casts with no cast row, and what sends them
      // (T246 review: a renumbered effect id would rot unseen)
      ...Object.values(TOOLTIP_PER_EVENT_DURATIONS).flatMap((p) =>
        p.event === "press"
          ? Object.entries(p.hiddenCastEffects ?? {}).flatMap(([id, e]) => [
              id,
              e.castId,
              ...(e.otherTriggerIds ?? []),
            ])
          : [],
      ),
    ],
  ),
  // T344: the Melt Armor 441172 row's number (+12 s per further Deep Breath
  // hit, 353759) is corpus-only, by user ruling 2026-11-29; its one-extension
  // cap reads 441176's dummy basePoints 1, unproven. T345: the Dawnlight
  // 431380 rows' +8 s per spent charge (431522) is corpus-only, by user
  // ruling 2026-11-30; Endless Gleam's +0.3 s per strike and +0.5 s for a
  // Divine Storm striking 2+ Dawnlights are its tooltip's.
  t(
    "TOOLTIP_PER_HIT_DURATIONS",
    "data/talentDurationTooltips.ts",
    "mixed",
    () => [
      ...Object.keys(TOOLTIP_PER_HIT_DURATIONS),
      ...Object.values(TOOLTIP_PER_HIT_DURATIONS).flatMap((rows) =>
        rows.flatMap((p) => [
          p.talentSpellId,
          ...p.hitSpellIds,
          ...(p.alsoHits ?? []).flatMap((h) => [
            ...(h.talentSpellId ? [h.talentSpellId] : []),
            ...h.hitSpellIds,
          ]),
          ...(p.multiStrike?.spellIds ?? []),
          ...(p.chargeSpends
            ? [p.chargeSpends.chargeAuraId, ...p.chargeSpends.castSpellIds]
            : []),
        ]),
      ),
    ],
  ),
  t("RACIAL_ABILITIES", "data/racialAbilities.ts", "cast", () =>
    keys(RACIAL_ABILITIES),
  ),
  t("SHARED_CHARGE_NOT_SPENT_BY_SPEC", "utils/cooldowns.ts", "cast", () =>
    Object.values(SHARED_CHARGE_NOT_SPENT_BY_SPEC).flatMap((ids) => [...ids]),
  ),
  t("SHARED_CD_RACIAL_SPELL_IDS", "data/racialAbilities.ts", "cast", () =>
    set(SHARED_CD_RACIAL_SPELL_IDS),
  ),
  t("RACIAL_TRINKET_LOCK_MS", "data/racialAbilities.ts", "cast", () =>
    keys(RACIAL_TRINKET_LOCK_MS),
  ),
  t("MITIGATION_OVERRIDES", "data/mitigationData.ts", "cast", () =>
    keys(MITIGATION_OVERRIDES),
  ),
  t("NO_MITIGATION_IDS", "data/mitigationData.ts", "cast", () =>
    set(NO_MITIGATION_IDS),
  ),
  // GH #128: a pet's end and return, and the presses that go with it
  t("PET_SUMMON_SPELL_IDS", "utils/petPresence.ts", "cast", () => [
    ...set(PET_SUMMON_SPELL_IDS),
    DISMISS_PET_SPELL_ID,
  ]),
  t("PET_COMMAND_SPELL_IDS", "utils/petPresence.ts", "cast", () =>
    set(PET_COMMAND_SPELL_IDS),
  ),
  // Time Stop holds an aura on the unit (GH #179, [PRESS] `lasts`)
  t("TIME_STOP_AURA_IDS", "utils/offListPress.ts", "aura", () =>
    set(TIME_STOP_AURA_IDS),
  ),
  // Fade 586 → Translucent Image 373446 (GH #126 row 203)
  t(
    "MITIGATION_OVERRIDES.wholeReductionTalentId",
    "data/mitigationData.ts",
    "talent",
    () =>
      Object.values(MITIGATION_OVERRIDES)
        .map((e) => e.wholeReductionTalentId)
        .filter((x): x is string => x !== undefined),
  ),
  // 治疗裁定册:登记的是**正册 ∪ 暂存区**的并集 —— 建册当天正册为空,而空表在扫描
  // 里和「100% 健康」长得一模一样。这两张表加起来才是「这张手工表对哪些 id 有断言」。
  t("HEALING_VERDICTS", "data/healingVerdicts.ts", "cast", () => [
    ...keys(HEALING_VERDICTS),
    ...keys(PROPOSED_HEALING_VERDICTS),
  ]),
  t("MITIGATION_VERDICTS", "data/mitigationVerdicts.ts", "cast", () =>
    keys(MITIGATION_VERDICTS),
  ),
  t("DISPEL_VERDICTS", "data/dispelVerdicts.ts", "aura", () =>
    keys(DISPEL_VERDICTS),
  ),
  // no DR category is hand-kept: disarm left for DB2 with pipeline T68
  // (DiminishType 128), knockback with pipeline T503 (DiminishType 8)
  t("CURATED_ABILITY_FACTS", "data/curatedAbilityFacts.ts", "mixed", () =>
    CURATED_ABILITY_FACTS.map((f) => f.id),
  ),
  t("trinketSpellIds", "data/spellTags.ts", "cast", () => trinketSpellIds),
  t("TALENT_REPLACES", "data/talentReplaces.ts", "mixed", () => [
    ...keys(TALENT_REPLACES),
    ...Object.values(TALENT_REPLACES).flat(),
  ]),
  // utils/cooldowns.ts
  // 2026-09-11: this table was invisible to the rot scans for its whole life —
  // it existed only as eight ENGLISH NAMES (PASSIVE_SPELL_BLOCKLIST), and the
  // registry indexes id tables. Being name-keyed it also silently matched
  // nothing on non-English clients (23.4% of Reclamation's casts).
  t("PASSIVE_PROC_CAST_IDS", "utils/cooldowns.ts", "cast", () => [
    ...PASSIVE_PROC_CAST_IDS.keys(),
  ]),
  // scan5 castLineNoButton's reviewed buttons (no product reader; pipeline T329)
  t(
    "NO_COOLDOWN_ROW_BUTTON_IDS",
    "data/noCooldownRowButtons.ts",
    "cast",
    () => [...NO_COOLDOWN_ROW_BUTTON_IDS.keys()],
  ),
  // scan5 burstRatioOwnSideDamage's enemy-caused own rows (no product
  // reader; pipeline T330, user ruling 2026-11-28)
  t(
    "ENEMY_CAUSED_SELF_DAMAGE_IDS",
    "data/enemyCausedSelfDamage.ts",
    "cast",
    () => [...ENEMY_CAUSED_SELF_DAMAGE_IDS.keys()],
  ),
  // scan5 talentWallPrinted's edge states and derived damage rows (no
  // product reader; pipeline T535, GH #247)
  t("WALL_EDGE_STATE_AURAS", "data/wallEdgeInterference.ts", "aura", () => [
    ...WALL_EDGE_STATE_AURAS.keys(),
    ...WALL_EDGE_SOURCE_BOOSTS.values(),
  ]),
  t(
    "WALL_EDGE_DERIVED_DAMAGE_IDS",
    "data/wallEdgeInterference.ts",
    "cast",
    () => [...WALL_EDGE_DERIVED_DAMAGE_IDS.keys()],
  ),
  t("WALL_EDGE_WAR_SPELL_IDS", "data/wallEdgeInterference.ts", "cast", () => [
    ...WALL_EDGE_WAR_SPELL_IDS,
  ]),
  t("CD_ROLE_TAGS", "utils/cooldowns.ts", "cast", () => keys(CD_ROLE_TAGS)),
  t("TEAM_HEAL_CD_IDS", "utils/cooldowns.ts", "cast", () =>
    set(TEAM_HEAL_CD_IDS),
  ),
  t("AURA_ACTIVATION_PROVES_BUTTON_IDS", "data/auraActivation.ts", "cast", () =>
    set(AURA_ACTIVATION_PROVES_BUTTON_IDS),
  ),
  t("CD_WASTE_EXCLUDED_IDS", "analysis/candidateFindings.ts", "cast", () =>
    set(CD_WASTE_EXCLUDED_IDS),
  ),
  t("RESPONSE_ONLY_DEFENSIVE_IDS", "utils/cooldowns.ts", "cast", () =>
    set(RESPONSE_ONLY_DEFENSIVE_IDS),
  ),
  // generated (data/baselineDefensivesGenerated.json), registered all the
  // same: a renumbered baseline button would sit in every such spec's ledger
  // as "never used" (triage cd-hoarded F-W6)
  t("BASELINE_DEFENSIVE_BY_SPEC", "utils/cooldowns.ts", "cast", () => [
    ...new Set(Object.values(BASELINE_DEFENSIVE_BY_SPEC).flat()),
  ]),
  // generated (data/baselineButtonsGenerated.json): a dead id there only
  // proves nothing held; a live one under a wrong spec would prove too much
  t("BASELINE_BUTTONS_BY_SPEC", "actionWindows/foeOpening.ts", "cast", () => [
    ...new Set(Object.values(BASELINE_BUTTONS_BY_SPEC).flat()),
  ]),
  // generated too: a renumbered Touch of Karma would drop out of the
  // enemy-in-reach gate and come back as a held save (codex round 6, F-W6)
  t("ENEMY_TARGET_DEFENSIVE_IDS", "utils/cooldowns.ts", "cast", () =>
    set(ENEMY_TARGET_DEFENSIVE_IDS),
  ),
  t("ALLY_REACH_REQUIRES_PVP_TALENT", "utils/cooldowns.ts", "cast", () =>
    keys(ALLY_REACH_REQUIRES_PVP_TALENT),
  ),
  t(
    "ALLY_REACH_REQUIRES_PVP_TALENT.talent",
    "utils/cooldowns.ts",
    "talent",
    () => set(Object.values(ALLY_REACH_REQUIRES_PVP_TALENT)),
  ),
  t("ALLY_REACH_GRANTED_BY_TALENT", "utils/cooldowns.ts", "cast", () =>
    keys(ALLY_REACH_GRANTED_BY_TALENT),
  ),
  t("ALLY_REACH_GRANTED_BY_TALENT.talent", "utils/cooldowns.ts", "talent", () =>
    set(Object.values(ALLY_REACH_GRANTED_BY_TALENT)),
  ),
  t("ADDITIONAL_OVERLAP_DEFENSIVE_IDS", "utils/cooldowns.ts", "cast", () =>
    set(ADDITIONAL_OVERLAP_DEFENSIVE_IDS),
  ),
  // EMPTY since 2026-09-04 (its three ids are covered by the named bit 378);
  // stays registered and is named in the test's DELIBERATELY_EMPTY list.
  t("USABLE_WHILE_CC_GAP_IDS", "utils/cooldowns.ts", "cast", () =>
    set(USABLE_WHILE_CC_GAP_IDS),
  ),
  // user ruling U-T1b: nominated by DB2's immunity route, not taken
  t("STUN_PURGE_WITHHELD_IDS", "utils/cooldowns.ts", "cast", () =>
    set(STUN_PURGE_WITHHELD_IDS),
  ),
  t("USABLE_WHILE_FEARED_GAP_IDS", "utils/cooldowns.ts", "cast", () =>
    set(USABLE_WHILE_FEARED_GAP_IDS),
  ),
  // T659, user ruling R219: the designed breakers that end a control from
  // inside it and carry no usable-while attribute
  t("CONTROL_ENDING_BUTTON_IDS", "utils/cooldowns.ts", "cast", () =>
    set(CONTROL_ENDING_BUTTON_IDS),
  ),
  // T656, user ruling R214: the big life-saving immunities no judgment counts
  // as a way out of a control
  t("LIFE_SAVING_IMMUNITY_IDS", "utils/cooldowns.ts", "cast", () =>
    set(LIFE_SAVING_IMMUNITY_IDS),
  ),
  t("USABLE_WHILE_CC_CONDITIONAL", "utils/cooldowns.ts", "cast", () =>
    keys(USABLE_WHILE_CC_CONDITIONAL),
  ),
  // the hand layer only: F20 D23 merged the generated override variants
  // (overrideVariantsGenerated.ts, DB2 aura 332) into the table itself
  t("SPELL_CANONICAL_IDS", "utils/cooldowns.ts", "mixed", () => [
    ...keys(HAND_CANONICAL_IDS),
    ...Object.values(HAND_CANONICAL_IDS),
  ]),
  t("FORBEARANCE_GATED_IDS", "utils/cooldowns.ts", "cast", () =>
    set(FORBEARANCE_GATED_IDS),
  ),
  // FT F22: the casts Hypothermia refuses (DB2 SpellAuraRestrictions), and
  // the aura itself
  t("HYPOTHERMIA_GATED_IDS", "utils/cooldowns.ts", "mixed", () => [
    ...set(HYPOTHERMIA_GATED_IDS),
    HYPOTHERMIA_AURA_ID,
  ]),
  t("SPEC_EXCLUSIVE_SPELLS", "utils/cooldowns.ts", "cast", () =>
    keys(SPEC_EXCLUSIVE_SPELLS),
  ),
  // GH #106 step 2 (2026-09-24): aura-only entries whose buff is the press
  // itself (read even when a real cast was logged).
  t("AURA_IS_THE_PRESS_IDS", "data/auraActivation.ts", "cast", () => [
    ...AURA_IS_THE_PRESS_IDS,
  ]),
  // fact11 D42 (2026-11-06): aura-only buttons that never log a cast row
  t("NO_CAST_LOG_PRESS_IDS", "data/auraActivation.ts", "cast", () => [
    ...NO_CAST_LOG_PRESS_IDS,
  ]),
  // the buttons the ledger prices off something other than a cast row: the ones
  // whose evidence is the press, those where it is a doubt to the action
  // stack, and those only the ledger reads
  t("CASTLESS_PRESSES", "data/auraActivation.ts", "cast", () =>
    keys(CASTLESS_PRESSES),
  ),
  t("CASTLESS_DOUBTS", "data/auraActivation.ts", "mixed", () => [
    ...keys(CASTLESS_DOUBTS),
    ...Object.values(CASTLESS_DOUBTS).flatMap((d) => [
      d.auraId,
      ...(d.given ? [d.given.id] : []),
    ]),
  ]),
  t("RECIPIENT_AURA_PRESS_IDS", "data/auraActivation.ts", "mixed", () => [
    ...RECIPIENT_AURA_PRESS_IDS,
  ]),
  t("CASTLESS_LEDGER_ONLY", "data/auraActivation.ts", "cast", () =>
    keys(CASTLESS_LEDGER_ONLY),
  ),
  t("REPLAY_CHARGE_SPACING", "utils/replayCooldown.ts", "cast", () =>
    keys(REPLAY_CHARGE_SPACING),
  ),
  t("AURA_ONLY_ACTIVATION_IDS", "data/auraActivation.ts", "mixed", () => [
    ...keys(AURA_ONLY_ACTIVATION_IDS),
    ...Object.values(AURA_ONLY_ACTIVATION_IDS).flat(),
  ]),
  // 无按键能力表:键是 cast id,但它们**结构上永远没有 cast 行** —— 反向腐烂扫描
  // 已按 AURA_ONLY_ACTIVATION_IDS 查光环兜底(见 curatedRotScan 的 auraAlive)。
  t("PROC_ONLY_ACTIVATION_IDS", "utils/cooldowns.ts", "cast", () =>
    set(PROC_ONLY_ACTIVATION_IDS),
  ),
  t("NON_SUBSTITUTE_DEFENSIVE_IDS", "utils/cooldowns.ts", "cast", () =>
    set(NON_SUBSTITUTE_DEFENSIVE_IDS),
  ),
  // GH #179 batch 3b: an empowered cast whose release hit nothing / a cleanse
  // that removed nothing spent no cooldown (cast ids; the effect ids a
  // release lands are damage rows)
  t("DEAD_RELEASE_EFFECT_IDS", "utils/cooldowns.ts", "cast", () =>
    set(DEAD_RELEASE_EFFECT_IDS.keys()),
  ),
  t("DEAD_RELEASE_EFFECT_IDS (effects)", "utils/cooldowns.ts", "mixed", () =>
    set([...DEAD_RELEASE_EFFECT_IDS.values()].flat()),
  ),
  t("FROZEN_ORB_GROUND_EFFECT", "utils/cooldowns.ts", "mixed", () =>
    set(Object.values(FROZEN_ORB_GROUND_EFFECT)),
  ),
  t("COOLDOWN_ON_DISPEL_IDS", "utils/cooldowns.ts", "cast", () =>
    set(COOLDOWN_ON_DISPEL_IDS),
  ),
  t("COOLDOWN_FROM_AURA_END", "utils/auraEndCooldown.ts", "mixed", () => [
    ...COOLDOWN_FROM_AURA_END.keys(),
    ...COOLDOWN_FROM_AURA_END.values(),
  ]),
  t("BUFF_ALWAYS_SPENT_BY", "utils/auraEndCooldown.ts", "cast", () => [
    ...BUFF_ALWAYS_SPENT_BY.keys(),
    ...[...BUFF_ALWAYS_SPENT_BY.values()].flat(),
  ]),
  t("NOT_DEFENSIVE_BY_NAME_IDS", "utils/cooldowns.ts", "cast", () =>
    set(NOT_DEFENSIVE_BY_NAME_IDS),
  ),
  t("SELF_CAST_NOOP_EXTERNAL_IDS", "utils/cooldowns.ts", "cast", () =>
    set(SELF_CAST_NOOP_EXTERNAL_IDS),
  ),
  t("THROUGHPUT_EMPOWER_DEFENSIVE_IDS", "utils/cooldowns.ts", "cast", () =>
    set(THROUGHPUT_EMPOWER_DEFENSIVE_IDS),
  ),
  // utils/dispelAnalysis.ts
  t("DISPEL_PENALTY_SPELLS", "utils/dispelAnalysis.ts", "aura", () =>
    set(DISPEL_PENALTY_SPELLS.keys()),
  ),
  t("BACKLASH_CC_SPELL_IDS", "data/backlashCc.ts", "aura", () => [
    ...BACKLASH_CC_SPELL_IDS.keys(),
    ...[...BACKLASH_CC_SPELL_IDS.values()].map((v) => v.backlashSpellId),
  ]),
  t(
    "STELLAR_PROTECTION_PENALIZED_SPELLS",
    "utils/dispelAnalysis.ts",
    "aura",
    () => set(STELLAR_PROTECTION_PENALIZED_SPELLS.keys()),
  ),
  t("DISPEL_COOLDOWNS_BY_SPELL", "utils/dispelAnalysis.ts", "cast", () =>
    set(DISPEL_COOLDOWNS_BY_SPELL.keys()),
  ),
  // T679 (ruling R242): defensive removals that are not cleanses
  t("DEFENSIVE_REMOVALS_NOT_CLEANSES", "utils/dispelAnalysis.ts", "cast", () =>
    keys(DEFENSIVE_REMOVALS_NOT_CLEANSES),
  ),
  // T631: removals priced from the press (Mass Dispel, Singe Magic)
  t("CAST_PRICED_REMOVAL_PRESS_IDS", "utils/dispelAnalysis.ts", "cast", () =>
    set(Object.values(CAST_PRICED_REMOVAL_PRESS_IDS).flatMap((ids) => ids)),
  ),
  // ruling 34: removals no missed / late cleanse judgment expects
  t("RESERVED_REMOVAL_IDS", "utils/dispelAnalysis.ts", "cast", () =>
    set(RESERVED_REMOVAL_IDS),
  ),
  t("GRIMOIRE_IMP_LORD_CLEANSE_IDS", "utils/grimoireImpLord.ts", "cast", () =>
    [GRIMOIRE_IMP_LORD_ID, WARLOCK_SINGE_MAGIC_ID],
  ),
  // talent impact audit 2026-09-26: dispel types that need a talent
  t("ATTACK_LOCK_AURA_IDS", "utils/castingLocks.ts", "aura", () =>
    set(ATTACK_LOCK_AURA_IDS),
  ),
  t("BLADESTORM_AURA_IDS", "utils/castingLocks.ts", "aura", () =>
    set(BLADESTORM_AURA_IDS),
  ),
  t("USABLE_IN_BLADESTORM_WITH_TALENT", "utils/castingLocks.ts", "cast", () => [
    ...USABLE_IN_BLADESTORM_WITH_TALENT,
    UNRELENTING_ONSLAUGHT_TALENT_ID,
  ]),
  // kick-eaten F-K8 (ruling A23, 2026-09-30): a victim talent that shortens a
  // kick's lockout for some interrupted spells (Storm Conduit 1217092 on
  // Lightning Bolt / Chain Lightning)
  t("KICK_LOCKOUT_VICTIM_MODIFIERS", "utils/kickLockout.ts", "mixed", () =>
    KICK_LOCKOUT_VICTIM_MODIFIERS.flatMap((m) => [
      m.talentId,
      ...m.interruptedSpellIds,
    ]),
  ),
  // pipeline T69: auras on the victim that change every interrupt's length
  // (Concentration Aura, Oppressing Roar — DB2 aura 232, misc 26)
  t("KICK_LOCKOUT_VICTIM_AURAS", "utils/kickLockout.ts", "aura", () =>
    Object.keys(KICK_LOCKOUT_VICTIM_AURAS),
  ),
  // position F-D1: teleports whose caster keeps its pre-teleport position
  // in the log for a moment (Shadowstep)
  t(
    "PRE_TELEPORT_POSITION_SPELL_IDS",
    "utils/ccTrinketAnalysis.ts",
    "cast",
    () => set(PRE_TELEPORT_POSITION_SPELL_IDS),
  ),
  t("NON_PLAYER_INTERRUPT_IDS", "utils/enemyInterrupts.ts", "cast", () =>
    set(NON_PLAYER_INTERRUPT_IDS),
  ),
  t("DISPEL_TYPE_TALENT_GATES", "utils/dispelAnalysis.ts", "talent", () =>
    Object.values(DISPEL_TYPE_TALENT_GATES).flatMap((g) =>
      Object.values(g ?? {}).flat(),
    ),
  ),
  t("PURGE_BLOCKLIST", "utils/dispelAnalysis.ts", "aura", () =>
    set(PURGE_BLOCKLIST),
  ),
  // GH #183 (user picks 2026-11-03): buttons under 45 s that get a [PRESS]
  // line all the same
  t("PRESS_LINE_WHITELIST_IDS", "utils/offListPress.ts", "cast", () =>
    set(PRESS_LINE_WHITELIST_IDS),
  ),
  // B-tier B13e (user ruling 2026-10-07): the blocklist's subset no purge
  // can remove — what the purgeable-buff count leaves out.
  t("UNPURGEABLE_MAGIC_AURAS", "utils/dispelAnalysis.ts", "aura", () =>
    set(UNPURGEABLE_MAGIC_AURAS),
  ),
  // GH #83: the spell each spec dispels with — its range is the reach gate
  t("CLEANSE_SPELLS_BY_TYPE", "utils/dispelAnalysis.ts", "cast", () =>
    set(
      Object.values(CLEANSE_SPELLS_BY_TYPE).flatMap((bySpec) =>
        Object.values(bySpec).flatMap((ids) => [...(ids ?? [])]),
      ),
    ),
  ),
  // GH #83: the fallback CC per class for enemies not yet seen casting one
  t("SPEC_PRIMARY_CC", "utils/healerExposureAnalysis.ts", "aura", () =>
    SPEC_PRIMARY_CC.map((e) => e.spellId),
  ),
  t(
    "TALENT_TRIGGERED_CONTROL_BUTTONS",
    "utils/healerExposureAnalysis.ts",
    "cast",
    () => Object.values(TALENT_TRIGGERED_CONTROL_BUTTONS).flat(),
  ),
  // DISPLACEMENT_EVIDENCE_IDS (utils/castStopEvidence.ts) is the official
  // knockback DR family since pipeline T503 — generated, not registered
  // T323: a teammate's pull that breaks a cast bar (Leap of Faith).
  t("ALLY_PULL_IDS", "utils/castStopEvidence.ts", "cast", () =>
    set(ALLY_PULL_IDS),
  ),
  // Triage 2026-09-29 F-K6b (ruling A12 + U2): caster-displacing abilities
  // an enemy kicker can close a gap with — kick-eaten's out-range gate.
  t("GAP_CLOSER_SPELL_IDS", "utils/gapClosers.ts", "cast", () =>
    set(GAP_CLOSER_SPELL_IDS),
  ),
  // R26 (2026-11-11): a cast id and the aura the log records for it
  t("CC_THREAT_REACH_RULED_YD", "utils/spellRange.ts", "mixed", () =>
    Object.keys(CC_THREAT_REACH_RULED_YD),
  ),
  t("SNIPER_TRAINING_PRICED_IDS", "utils/spellRange.ts", "cast", () =>
    set(SNIPER_TRAINING_PRICED_IDS),
  ),
  t("SPATIAL_PARADOX_HEALER_AURA_ID", "utils/spellRange.ts", "aura", () => [
    SPATIAL_PARADOX_HEALER_AURA_ID,
  ]),
  t("HEALER_REACH_SPELLS", "utils/spellRange.ts", "cast", () =>
    set(Object.values(HEALER_REACH_SPELLS).flat()),
  ),
  t("PURGE_GATE_SPELL_BY_SPEC", "utils/dispelAnalysis.ts", "cast", () => [
    ...Object.values(PURGE_GATE_SPELL_BY_SPEC),
    GREATER_PURGE_SPELL_ID,
  ]),
  t("PURGE_SPELLS_BY_SPEC", "utils/dispelAnalysis.ts", "cast", () =>
    set(Object.values(PURGE_SPELLS_BY_SPEC).flatMap((ids) => [...(ids ?? [])])),
  ),
  // P-P5b = C (2026-10-01): scoped removals — what Shattering Throw and Shiv
  // take off (auras), and the spells themselves (64380 / 233674 appear only
  // as a SPELL_DISPEL source, hence "mixed")
  t("SCOPED_PURGE_REMOVES", "data/scopedPurges.ts", "aura", () => [
    ...SHATTERING_THROW_REMOVES,
    ...SHIV_REMOVES,
  ]),
  t("SCOPED_PURGE_SPELLS", "data/scopedPurges.ts", "mixed", () => [
    SHATTERING_THROW_CAST_ID,
    SHATTERING_THROW_DISPEL_ID,
    SHIV_SPELL_ID,
    DISENTANGLEMENT_EFFECT_ID,
  ]),
  // Dispelling-spell ids of movement/form riders (UI review 2026-08-21 #3;
  // moved here from eval's coverageManifest). "mixed": some (Cat Form) are
  // casts, others (Phantasm) only ever appear as the SPELL_DISPEL source spell.
  t("MOVEMENT_ROOT_BREAK_DISPEL_IDS", "utils/dispelKind.ts", "mixed", () =>
    set(MOVEMENT_ROOT_BREAK_DISPEL_IDS),
  ),
  // pipeline T191: debuffs whose end makes their press remove again
  // (Improved Spellsteal's 1270828)
  t("DELAYED_REPEAT_DEBUFF_IDS", "utils/dispelKind.ts", "aura", () =>
    set(DELAYED_REPEAT_DEBUFF_IDS.keys()),
  ),
  t("DRUID_FORM_AURA_IDS", "data/druidForms.ts", "aura", () =>
    set(DRUID_FORM_AURA_IDS),
  ),
  // F11: a cooldown's form (cast id) → the cooldown's own buff (aura id).
  t("FORM_COOLDOWN_BUFF_BY_CAST_ID", "data/druidForms.ts", "mixed", () => [
    ...keys(FORM_COOLDOWN_BUFF_BY_CAST_ID),
    ...Object.values(FORM_COOLDOWN_BUFF_BY_CAST_ID),
  ]),
  t("FORM_BOUND_BUFF_IDS", "data/druidForms.ts", "aura", () =>
    set(FORM_BOUND_BUFF_IDS),
  ),
  t("ZONE_EXTERNAL_RADIUS_YD", "utils/spellRange.ts", "cast", () =>
    keys(ZONE_EXTERNAL_RADIUS_YD),
  ),
  t("TEAM_SAVE_CD_IDS", "utils/cooldowns.ts", "cast", () =>
    set(TEAM_SAVE_CD_IDS),
  ),
  t("DEFERRED_DAMAGE_SPELL_IDS", "context/timelineHelpers.ts", "cast", () =>
    set(DEFERRED_DAMAGE_SPELL_IDS),
  ),
  t("ENDS_WITH_ITS_CHARGE_IDS", "context/timelineHelpers.ts", "cast", () =>
    set(ENDS_WITH_ITS_CHARGE_IDS),
  ),
  t("REDISTRIBUTION_DAMAGE_IDS", "utils/incomingPressure.ts", "cast", () =>
    set(REDISTRIBUTION_DAMAGE_IDS),
  ),
  t("PRESS_TRIGGERED_HEAL_IDS", "utils/cooldowns.ts", "mixed", () => [
    ...keys(PRESS_TRIGGERED_HEAL_IDS),
    ...Object.values(PRESS_TRIGGERED_HEAL_IDS).flat(),
  ]),
  t("DEFERRAL_SHIELD_DAMAGE_IDS", "utils/incomingPressure.ts", "aura", () =>
    keys(DEFERRAL_SHIELD_DAMAGE_IDS),
  ),
  t("DEFERRAL_ROW_ONLY_SHIELD_IDS", "utils/incomingPressure.ts", "aura", () =>
    set(DEFERRAL_ROW_ONLY_SHIELD_IDS),
  ),
  t("ATTACKER_SIDE_ABSORB_IDS", "utils/incomingPressure.ts", "aura", () =>
    set(ATTACKER_SIDE_ABSORB_IDS),
  ),
  t("COMP_DEPENDENT_PURGE_TARGETS", "utils/dispelAnalysis.ts", "aura", () =>
    set(COMP_DEPENDENT_PURGE_TARGETS),
  ),
  // utils/ccTrinketAnalysis.ts
  t("CC_AVOIDANCE_BUFF_SPELLS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(CC_AVOIDANCE_BUFF_SPELLS.keys()),
  ),
  t("HERALD_PROC_BUNDLE_IDS", "utils/hiddenPress.ts", "aura", () =>
    set(HERALD_PROC_BUNDLE_IDS),
  ),
  t("AVENGING_WRATH_AURA_IDS", "utils/hiddenPress.ts", "aura", () =>
    set(AVENGING_WRATH_AURA_IDS),
  ),
  t("PRESS_PROOF_AURA_IDS", "utils/hiddenPress.ts", "aura", () =>
    set([
      ...PRESS_PROOF_AURA_IDS.keys(),
      ...[...PRESS_PROOF_AURA_IDS.values()].flat(),
    ]),
  ),
  t("CAST_BORNE_AURA_IDS", "utils/hiddenPress.ts", "aura", () =>
    set([
      ...CAST_BORNE_AURA_IDS.keys(),
      ...[...CAST_BORNE_AURA_IDS.values()].flat(),
    ]),
  ),
  t("GIFT_QUEEN_AURA_ID", "utils/hiddenPress.ts", "aura", () => [GIFT_QUEEN_AURA_ID]),
  t("REFORESTATION_PROOF", "utils/hiddenPress.ts", "mixed", () =>
    Object.values(REFORESTATION_PROOF),
  ),
  t("SUMMON_BORNE_AURA_IDS", "utils/hiddenPress.ts", "aura", () =>
    set([
      ...SUMMON_BORNE_AURA_IDS.keys(),
      ...[...SUMMON_BORNE_AURA_IDS.values()].flat(),
    ]),
  ),
  t("CC_AVOIDANCE_FACT_ONLY_IDS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(CC_AVOIDANCE_FACT_ONLY_IDS),
  ),
  t("CHARGE_SPENT_AVOIDANCE_IDS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(CHARGE_SPENT_AVOIDANCE_IDS),
  ),
  t(
    "STEALTH_KEPT_BY_ALLOWED_PRESS_IDS",
    "utils/stealthActionEnd.ts",
    "aura",
    () => set(STEALTH_KEPT_BY_ALLOWED_PRESS_IDS),
  ),
  // weekly review 2026-10-24: three hand tables that had not registered
  t("REFLECT_ONLY_AVOIDANCE_IDS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(REFLECT_ONLY_AVOIDANCE_IDS),
  ),
  t("REFLECT_OWN_DAMAGE_IDS", "context/spellOutcomeLines.ts", "cast", () =>
    set(REFLECT_OWN_DAMAGE_IDS),
  ),
  t("COMPANION_CAST_ROWS", "utils/castPress.ts", "cast", () => [
    ...COMPANION_CAST_ROWS.keys(),
    ...[...COMPANION_CAST_ROWS.values()].flat(),
  ]),
  t("DRUID_FORM_BUFFS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(DRUID_FORM_BUFFS.keys()),
  ),
  t("CASTER_SIDE_LINK_AURA_IDS", "utils/brokenRowBreaker.ts", "aura", () =>
    set(CASTER_SIDE_LINK_AURA_IDS),
  ),
  t("BREAKABLE_CC_SPELL_IDS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(BREAKABLE_CC_SPELL_IDS),
  ),
  t("GROUND_CC_SPELL_IDS", "utils/ccTrinketAnalysis.ts", "cast", () =>
    set(GROUND_CC_SPELL_IDS),
  ),
  t("SINGLE_VICTIM_GROUND_CC_IDS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(SINGLE_VICTIM_GROUND_CC_IDS),
  ),
  t("MAGIC_ONLY_IMMUNITY_IDS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(MAGIC_ONLY_IMMUNITY_IDS),
  ),
  t("TARGET_BOUND_MOBILITY_IDS", "utils/ccTrinketAnalysis.ts", "cast", () =>
    set(TARGET_BOUND_MOBILITY_IDS),
  ),
  t("STEALTH_ONLY_CONTROL_IDS", "utils/stealthControl.ts", "cast", () =>
    set(STEALTH_ONLY_CONTROL_IDS),
  ),
  t("STEALTH_STATE_AURA_IDS", "utils/stealthControl.ts", "aura", () =>
    set(STEALTH_STATE_AURA_IDS),
  ),
  t("CONTROL_TARGET_CREATURE_TYPES", "utils/creatureType.ts", "aura", () =>
    set(CONTROL_TARGET_CREATURE_TYPES.keys()),
  ),
  t("OUT_OF_COMBAT_ONLY_CONTROL_IDS", "utils/stealthControl.ts", "cast", () =>
    set(OUT_OF_COMBAT_ONLY_CONTROL_IDS),
  ),
  t("SEES_HIDDEN_AURA_IDS", "utils/stealthControl.ts", "aura", () =>
    set(SEES_HIDDEN_AURA_IDS),
  ),
  t(
    "INVISIBLE_NOT_UNTARGETABLE_AURA_IDS",
    "utils/healerExposureAnalysis.ts",
    "aura",
    () => set(INVISIBLE_NOT_UNTARGETABLE_AURA_IDS),
  ),
  t(
    "ENEMY_UTILITY_EXTRA_IDS",
    "context/timelineSections/enemyCd.ts",
    "cast",
    () => set(ENEMY_UTILITY_EXTRA_IDS),
  ),
  t(
    "HARD_CAST_KILL_SPELLS",
    "context/timelineSections/enemyHardCast.ts",
    "cast",
    () => set(HARD_CAST_KILL_SPELLS),
  ),
  t(
    "BURST_LEAD_CD_EXCLUDED_IDS",
    "analysis/burstWindowDecisionPoints.ts",
    "cast",
    () => set(BURST_LEAD_CD_EXCLUDED_IDS),
  ),
  t(
    "TOTEM_RELOCATION_IDS",
    "analysis/burstWindowDecisionPoints.ts",
    "cast",
    () => set(TOTEM_RELOCATION_IDS),
  ),
  // T527: a caster's healing passed on to a bonded ally (Lifebind)
  t(
    "SELF_HEAL_RELAY_IDS",
    "analysis/burstWindowDecisionPoints.ts",
    "mixed",
    () => set(SELF_HEAL_RELAY_IDS),
  ),
  t(
    "HEALER_TEAM_BURST_IDS",
    "analysis/candidates/cooldownTiming.ts",
    "cast",
    () => set(HEALER_TEAM_BURST_IDS),
  ),
  // B-tier B15c-U10 (user ruling 2026-10-06): a Holy Paladin's Avenging Wrath
  // does not anchor a kill attempt of its own team.
  t("KILL_ATTEMPT_NON_ANCHOR_CDS", "utils/killAttempts.ts", "cast", () =>
    set([...KILL_ATTEMPT_NON_ANCHOR_CDS.values()].flatMap((s) => [...s])),
  ),
  // B-tier B15a step 2 (user ruling 2026-10-06): self-saves whose aura is a
  // heal absorb on the caster — the press line says what it ate.
  t("HEAL_ABSORB_SELF_SAVE_IDS", "utils/healAbsorbSave.ts", "cast", () =>
    set(HEAL_ABSORB_SELF_SAVE_IDS),
  ),
  // B-tier B20a (user ruling 2026-10-06/07): Touch of Karma's cast / shield
  // id and the id of the damage it sends back — the `| fed by` clause; and
  // the absorb's own aura, whose end is the `[BUFF FADED]` line's (F02a).
  t("TOUCH_OF_KARMA_FEED_IDS", "utils/karmaFeed.ts", "mixed", () =>
    set(TOUCH_OF_KARMA_FEED_IDS),
  ),
  // User ruling 2026-10-07 (B11a's 605 report): spells swung in place of the
  // auto-attack are not a press (`pressBehindDamageOf`).
  t("AUTO_ATTACK_REPLACEMENT_IDS", "utils/damagePress.ts", "cast", () =>
    set(AUTO_ATTACK_REPLACEMENT_IDS),
  ),
  // B-tier B15c-U11 (user ruling 2026-10-06): killing blows the friendly
  // [DEATH] block names as an execute.
  t("EXECUTE_KILLING_BLOW_IDS", "utils/killingBlow.ts", "cast", () =>
    set(EXECUTE_KILLING_BLOW_IDS),
  ),
  // F20 (fact6 D22 residual): damage transfers logged as SPELL_DAMAGE whose
  // source is the protected unit, never the killer.
  t("DAMAGE_TRANSFER_ROW_IDS", "utils/killingBlow.ts", "cast", () =>
    set(DAMAGE_TRANSFER_ROW_IDS),
  ),
  t("PHYSICAL_CC_IDS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(PHYSICAL_CC_IDS),
  ),
  t("REPOSITIONING_SPELL_IDS", "utils/ccTrinketAnalysis.ts", "cast", () =>
    set(REPOSITIONING_SPELL_IDS.keys()),
  ),
  t("TARGETED_CC_DODGE_SPELLS", "utils/ccTrinketAnalysis.ts", "cast", () =>
    set(TARGETED_CC_DODGE_SPELLS),
  ),
  t("TREMOR_BREAKABLE_CC_IDS", "utils/ccTrinketAnalysis.ts", "aura", () =>
    set(TREMOR_BREAKABLE_CC_IDS),
  ),
  // Triage 2026-09-29 F-K7a: casts that succeed inside a lock on their own
  // school (Demonic Circle: Teleport — FLAG, no DB2 mechanism).
  t("LOCK_IGNORING_CAST_IDS", "utils/ccTrinketAnalysis.ts", "cast", () =>
    set(LOCK_IGNORING_CAST_IDS),
  ),
  // pipeline T649: the Rejuvenation rows an Overgrowth bundle writes, and
  // the buff whose removal marks them — no press of the druid's
  t("OVERGROWTH_BUNDLE_CAST_IDS", "utils/overgrowthBundle.ts", "mixed", () => [
    ...set(OVERGROWTH_BUNDLE_CAST_IDS),
    ...set(OVERGROWTH_SPENDING_PRESS_IDS),
    OVERGROWTH_BUFF_ID,
  ]),
  // pipeline T322: the spells a buff puts on a button, and those buffs —
  // not held by a lock that landed before the buff
  t("LOCK_LATE_OVERRIDE_BUFFS", "utils/lockLateOverride.ts", "mixed", () => [
    ...keys(LOCK_LATE_OVERRIDE_BUFFS),
    ...Object.values(LOCK_LATE_OVERRIDE_BUFFS).flat(),
  ]),
  // context/
  t("HIGH_VALUE_PURGEABLE_BUFFS", "data/purgeWhitelist.ts", "aura", () =>
    set(HIGH_VALUE_PURGEABLE_BUFFS),
  ),
  t("PURGE_WHITELIST_DATA_BLOCKED", "data/purgeWhitelist.ts", "aura", () =>
    set(PURGE_WHITELIST_DATA_BLOCKED),
  ),
  t("HEALER_CAST_SPELL_ID_TO_NAME", "context/timelineHelpers.ts", "cast", () =>
    keys(HEALER_CAST_SPELL_ID_TO_NAME),
  ),
  t("ENEMY_MAJOR_BUFF_SPELL_IDS", "context/timelineHelpers.ts", "aura", () =>
    keys(ENEMY_MAJOR_BUFF_SPELL_IDS),
  ),
  t("CHANNELED_CD_SPELL_IDS", "context/timelineHelpers.ts", "cast", () =>
    set(CHANNELED_CD_SPELL_IDS),
  ),
  t("REAPPLYING_CAST_IDS_BY_AURA", "utils/auraRebroadcast.ts", "mixed", () => [
    ...keys(REAPPLYING_CAST_IDS_BY_AURA),
    ...Object.values(REAPPLYING_CAST_IDS_BY_AURA).flat(),
  ]),
  t("EXPIRY_REAPPLYING_AURAS", "utils/auraRebroadcast.ts", "aura", () =>
    keys(EXPIRY_REAPPLYING_AURAS),
  ),
  // T540 (GH #251): an aura a hit re-applies; a re-press with no aura row
  t("REAPPLYING_HIT_IDS_BY_AURA", "utils/auraRebroadcast.ts", "mixed", () => [
    ...keys(REAPPLYING_HIT_IDS_BY_AURA),
    ...Object.values(REAPPLYING_HIT_IDS_BY_AURA).flat(),
  ]),
  t("SILENT_REPRESS_AURAS", "utils/auraRebroadcast.ts", "aura", () =>
    set(SILENT_REPRESS_AURAS),
  ),
  t("NO_FIXED_DURATION_IDS", "utils/buffDuration.ts", "cast", () =>
    set(NO_FIXED_DURATION_IDS),
  ),
  t("PERIODIC_HEAL_LOWER_BOUND_IDS", "utils/auraIntervals.ts", "aura", () =>
    [...PERIODIC_HEAL_LOWER_BOUND_IDS],
  ),
  // T532 (GH #238): rows that carry an unlogged end past its cap
  t("OWN_EFFECT_END_EVIDENCE", "utils/auraIntervals.ts", "mixed", () => [
    ...Object.keys(OWN_EFFECT_END_EVIDENCE),
    ...Object.values(OWN_EFFECT_END_EVIDENCE).flatMap(
      (e) => e.ownDamageIds ?? [],
    ),
  ]),
  t("GRANTED_AURA_BUDGETS", "utils/auraIntervals.ts", "mixed", () => [
    ...Object.keys(GRANTED_AURA_BUDGETS),
    ...Object.values(GRANTED_AURA_BUDGETS).flatMap((g) => [
      ...g.castIds,
      ...g.ownPressIds,
    ]),
  ]),
  t("HOLY_FIRE_AURA_ID", "utils/auraIntervals.ts", "aura", () => [
    HOLY_FIRE_AURA_ID,
  ]),
  t("EMPYREAL_BLAZE_TALENT_ID", "utils/auraIntervals.ts", "talent", () => [
    EMPYREAL_BLAZE_TALENT_ID,
  ]),
  t("SPELL_DURATION_OVERRIDES", "utils/buffDuration.ts", "mixed", () =>
    keys(SPELL_DURATION_OVERRIDES),
  ),
  t("TIME_SPIRAL_PRESS_FLOOR_COPY_IDS", "utils/buffDuration.ts", "aura", () =>
    set(TIME_SPIRAL_PRESS_FLOOR_COPY_IDS),
  ),
  t("TIMEWALKER_LENGTHENED_IDS", "utils/buffDuration.ts", "aura", () =>
    set(TIMEWALKER_LENGTHENED_IDS),
  ),
  t("HEALING_AMPLIFIER_SPELL_IDS", "context/timelineHelpers.ts", "aura", () =>
    set(HEALING_AMPLIFIER_SPELL_IDS),
  ),
  t("MANA_COOLDOWN_SPELL_IDS", "context/timelineHelpers.ts", "aura", () =>
    set(MANA_COOLDOWN_SPELL_IDS),
  ),
  t("COPY_CAST_IDS", "utils/castPress.ts", "cast", () => [
    ...COPY_CAST_IDS.keys(),
  ]),
  t("CONTROL_RULED_OUT_AURA_IDS", "data/controlRuledOut.ts", "aura", () =>
    set(CONTROL_RULED_OUT_AURA_IDS),
  ),
  t(
    "DOT_AURA_NEVER_TICKS_IDS",
    "context/matchTimelineSections.ts",
    "aura",
    () => set(DOT_AURA_NEVER_TICKS_IDS),
  ),
  t("UNUSED_SELF_COVERAGE_UNMODELLED", "utils/counterfactual.ts", "cast", () =>
    set(UNUSED_SELF_COVERAGE_UNMODELLED),
  ),
  // other utils/
  t("TALENT_BEHAVIORS", "utils/talentBehaviors.ts", "mixed", () =>
    TALENT_BEHAVIORS.flatMap((b) => [
      b.talentSpellId,
      b.buffSpellId,
      ...(b.triggerSpellIds ?? []),
      b.conditionAuraId,
      b.abilitySpellId,
    ]),
  ),
  t("OFFENSIVE_PURGE_TALENT_IDS", "utils/talentBehaviors.ts", "talent", () =>
    set(OFFENSIVE_PURGE_TALENT_IDS),
  ),
  t("AOE_CC_SPELL_IDS", "utils/drAnalysis.ts", "cast", () =>
    set(AOE_CC_SPELL_IDS),
  ),
  t("CAST_DAMAGE_SPELL_IDS", "data/castDamageSpells.ts", "mixed", () =>
    set([...CAST_DAMAGE_SPELL_IDS].flatMap(([cast, hits]) => [cast, ...hits])),
  ),
  // FIX-EVASION-RANGED: a ranged press and the id its own result is logged
  // under. No scan finds a missing pair: scan5 `evasionRanged` reads the
  // press's own id alone. The forward check was one pass over 60 archives
  // (see the table's note); a missing pair shows as an `unread` shot
  t("RANGED_SHOT_DAMAGE_IDS", "data/castDamageSpells.ts", "mixed", () =>
    set([...RANGED_SHOT_DAMAGE_IDS].flat()),
  ),
  // T634 (codex 85-tk-L2-T634-1 #3): presses that hit each unit once, never
  // cut mid-way by an immunity
  t("ONE_HIT_PER_UNIT_PRESS_IDS", "utils/pressCutByImmunity.ts", "cast", () =>
    set(ONE_HIT_PER_UNIT_PRESS_IDS),
  ),
  // T211: the hand supplement of DR_CATEGORY_MAP (the DB2 part is generated).
  // Aura ids — a DR is read off the aura the log writes.
  t("DR_CATEGORY_MAP (hand layer)", "utils/drAnalysis.ts", "aura", () =>
    set(DR_CATEGORY_HAND_IDS),
  ),
  // FT-T16 (D14, 2026-10-10): cast id → when its control lands. A hand table
  // since 2026-10-09 and unregistered until the enemy-cast pairing
  // (`ccLandedMatchWindowMs`) started reading it: a renumbered cast id would
  // silently give that spell the 1.5 s default again.
  t("AOE_CC_LANDING_WINDOW_S", "utils/drAnalysis.ts", "cast", () =>
    keys(AOE_CC_LANDING_WINDOW_S),
  ),
  // T492: cast ids whose landings the cast line folds past its own second
  t("AOE_CC_FOLD_WINDOW_S", "utils/drAnalysis.ts", "cast", () =>
    keys(AOE_CC_FOLD_WINDOW_S),
  ),
  // fact6 D19 / D20 (2026-10-28): control ids whose control never reaches a
  // player (DB2 tooltip: players get another effect) — a press / miss row of
  // one is no control on a player. Aura ids that are also logged as the press.
  t("NO_PLAYER_CONTROL_IDS", "utils/castMissRows.ts", "mixed", () =>
    set(NO_PLAYER_CONTROL_IDS),
  ),
  // codex 20-F20-28 (2026-10-29): press → the id its effect triggers as a
  // second SPELL_CAST_SUCCESS at the target (DB2 SpellEffect EffectTriggerSpell)
  // — the evidence a follow-up row's IMMUNE is the press's refusal. Generated
  // since GH #167.21 (genPressTriggeredCasts.ts), and still registered: both
  // ends are spell ids a renumbering leaves behind until the next datagen run.
  t(
    "PRESS_TRIGGERED_CAST_IDS",
    "data/pressTriggeredCastsGenerated.ts",
    "cast",
    () => [
      ...PRESS_TRIGGERED_CAST_IDS_GENERATED.keys(),
      ...[...PRESS_TRIGGERED_CAST_IDS_GENERATED.values()].flat(),
    ],
  ),
  // pipeline T475 (GH #256 AU6): press → impact edges DB2 cannot give
  // (Charge 100 → 126664: 100 is DUMMY + ENERGIZE, the charge is an unlogged
  // script-cast variant), merged into PRESS_TRIGGERED_CAST_IDS above. Corpus
  // split 605 | 1215: 2,956 of 3,100 | 2,035 of 2,134 presses followed by
  // the impact within 1.5 s; 1 | 1 impacts without a press.
  t(
    "PRESS_TRIGGERED_CAST_OVERRIDES",
    "data/pressTriggeredCastOverrides.ts",
    "cast",
    () => [
      ...PRESS_TRIGGERED_CAST_OVERRIDES.keys(),
      ...[...PRESS_TRIGGERED_CAST_OVERRIDES.values()].flat(),
    ],
  ),
  // pipeline T215: pressed aura → the dispel spell its periodic trigger casts
  // (DB2 SpellEffect aura 23; genChannelTickDispels.ts). Generated, and
  // registered for the same reason as PRESS_TRIGGERED_CAST_IDS: both ends are
  // ids a renumbering leaves behind until the next datagen run. The tick id
  // is never cast (it shows as a SPELL_STOLEN / SPELL_DISPEL spell): "mixed".
  t(
    "CHANNEL_TICK_DISPEL_IDS",
    "data/channelTickDispelsGenerated.ts",
    "mixed",
    () => [
      ...CHANNEL_TICK_DISPEL_IDS.keys(),
      ...[...CHANNEL_TICK_DISPEL_IDS.values()].flat(),
    ],
  ),
  // Triage G3 (2026-10-02, ruling A10 = both): the one cast id → effect aura
  // table, which absorbed GH #111's hand list `CC_CAST_EFFECT_AURA`. Generated
  // — but from a CORPUS measurement over DB2 nominations, so its pairs are a
  // season's snapshot like a hand list's: registered (ruling A10) so the
  // reverse pass sees a renumbered cast or aura.
  t("castEffectAuraGenerated", "data/castEffectAuras.ts", "mixed", () =>
    castEffectPairs().flatMap(([cast, aura]) => [cast, aura]),
  ),
  // GH #184 part B (2026-11-05): a cooldown's effect on a talent aura of
  // another name (Divine Toll → Divine Resonance) — both sides hand-keyed.
  t("TALENT_EFFECT_AURAS_OF_CAST", "data/castEffectAuras.ts", "mixed", () =>
    Object.entries(TALENT_EFFECT_AURAS_OF_CAST).flatMap(([k, v]) => [k, ...v]),
  ),
  t("IMMUNITY_SPELLS", "utils/deathOutcomeAnalysis.ts", "mixed", () =>
    Object.entries(IMMUNITY_SPELLS).flatMap(([k, v]) => [
      k,
      v.lockoutSpellId,
      ...(v.resetSpellIds ?? []),
    ]),
  ),
  t("EXTERNAL_DEFENSIVE_SPELLS", "utils/deathOutcomeAnalysis.ts", "cast", () =>
    keys(EXTERNAL_DEFENSIVE_SPELLS),
  ),
  // CLASS_INTERRUPTS (hand table, class-wide) was replaced 2026-09-12 by the
  // generated data/interruptKitGenerated.json (DB2 SkillLineAbility +
  // SpecializationSpells + talent trees) — its id universe is SPELL_CATEGORIES
  // type "interrupts", already registered above.
  t("SILENCE_AURAS_NOT_KICKS", "data/spellCategories.ts", "aura", () =>
    set(SILENCE_AURAS_NOT_KICKS),
  ),
  t("ADAPTATION_TRINKET_AURAS", "utils/pvpTrinketUses.ts", "aura", () => [
    ADAPTATION_TRIGGER_AURA_ID,
    ADAPTATION_LOCKOUT_AURA_ID,
  ]),
  t("PVP_TRINKET_SPELL_IDS", "utils/killWindowTargetSelection.ts", "cast", () =>
    set(PVP_TRINKET_SPELL_IDS),
  ),
  t("STASIS_STORABLE_HEAL_IDS", "utils/combatStates.ts", "cast", () =>
    set(STASIS_STORABLE_HEAL_IDS),
  ),
  t("ESSENCE_BURST_AURA_IDS", "utils/combatStates.ts", "aura", () =>
    set(ESSENCE_BURST_AURA_IDS),
  ),
  t("REVERSION_UPGRADE_PROC_AURA_ID", "utils/combatStates.ts", "aura", () => [
    REVERSION_UPGRADE_PROC_AURA_ID,
  ]),
  t("STASIS_REPLAY_UPGRADED_FROM", "utils/combatStates.ts", "cast", () => [
    ...STASIS_REPLAY_UPGRADED_FROM.keys(),
    ...STASIS_REPLAY_UPGRADED_FROM.values(),
  ]),
  t("STASIS_STORABLE_DISPEL_IDS", "utils/combatStates.ts", "cast", () =>
    set(STASIS_STORABLE_DISPEL_IDS),
  ),
  t("SPIRIT_OF_REDEMPTION_AURA_IDS", "utils/combatStates.ts", "aura", () =>
    set(SPIRIT_OF_REDEMPTION_AURA_IDS),
  ),
  t("HEALER_AVOIDANCE_SPELLS", "utils/healerExposureAnalysis.ts", "cast", () =>
    Object.values(HEALER_AVOIDANCE_SPELLS).flatMap((arr) =>
      (arr ?? []).map((e) => e.spellId),
    ),
  ),
  t("spellDanger.SPELL_EFFECT_OVERRIDES", "utils/spellDanger.ts", "aura", () =>
    keys(SPELL_DANGER_OVERRIDES),
  ),
  // The canonical offensive-cooldown table (GH #60 tail, unified 2026-09-02).
  // Union of SPELL_CATEGORIES offensive types (aura ids) and classMetadata
  // SpellTag.Offensive (cast ids) minus the corpus-dead exclusions, hence
  // "mixed". Registering the union keeps the rot scans watching the very set
  // consumers key on — the two source tables are registered above, but the
  // dead-id exclusion layer is new hand curation.
  t("OFFENSIVE_CD_SPELL_IDS", "utils/spellDanger.ts", "mixed", () =>
    set(OFFENSIVE_CD_SPELL_IDS),
  ),
  // fact8 D15: auras a class set bonus lengthens (`data/classSetBonuses.ts`)
  t("SET_BONUS_DURATION_ROWS", "data/classSetBonuses.ts", "aura", () =>
    keys(SET_BONUS_DURATION_ROWS),
  ),
  // Passive set bonuses are inferred from equipped items and never appear
  // as combat-log auras. Stale flags from curatedRotScan are expected here.
  t("SET_BONUS_DURATION_ROWS.bonuses", "data/classSetBonuses.ts", "aura", () =>
    Object.values(SET_BONUS_DURATION_ROWS).flatMap((rows) =>
      rows.map((row) => row.bonusSpellId),
    ),
  ),
  // GH #175: buttons whose cooldown a class set bonus shortens
  t("SET_BONUS_COOLDOWN_ROWS", "data/classSetBonuses.ts", "cast", () =>
    keys(SET_BONUS_COOLDOWN_ROWS),
  ),
  // GH #175: auras a class set bonus extends press by press, and the presses
  // that extend them
  t("SET_BONUS_PER_EVENT_DURATIONS", "data/classSetBonuses.ts", "mixed", () => [
    ...Object.keys(SET_BONUS_PER_EVENT_DURATIONS),
    ...Object.values(SET_BONUS_PER_EVENT_DURATIONS).flatMap((r) => [
      ...r.qualifyingSpellIds,
    ]),
  ]),
  // fact7 class 3 (2026-10-30): offensive buttons whose press is a fact
  // line, no window; found forward by scan5/listGap.ts.
  t("OFFENSIVE_PRESS_FACT_IDS", "utils/spellDanger.ts", "cast", () =>
    set(OFFENSIVE_PRESS_FACT_IDS),
  ),
  // GH #184 part B (2026-11-05): offensive cooldowns in one spec's hands only
  t("SPEC_GATED_OFFENSIVE_CD_IDS", "utils/spellDanger.ts", "cast", () =>
    keys(SPEC_GATED_OFFENSIVE_CD_IDS),
  ),
  // pipeline T40: a press effect that is a series of auras (Chimaeral
  // Sting's venoms, Aspect of the Cheetah's second phase) — first aura and
  // every follow-up
  t("PRESS_EFFECT_CHAIN_AURAS", "data/pressEffectChains.ts", "aura", () => [
    ...keys(PRESS_EFFECT_CHAIN_AURAS),
    ...Object.values(PRESS_EFFECT_CHAIN_AURAS).flat(),
  ]),
  // fact9 D27: a talent's same-cooldown button replacement (Frozen Orb 198149)
  t("TALENT_REPLACE_VARIANT_IDS", "data/talentReplaceVariants.ts", "cast", () =>
    keys(TALENT_REPLACE_VARIANT_IDS),
  ),
  // user ruling 2026-10-30 (fact7 D19 / D26): a line, nothing else.
  // R41 (fact13 D20): a Dark Simulacrum copy's press line — the press and
  // the copy buff it is spent off
  t(
    "friendlyUtilityPress.DARK_SIMULACRUM_ID",
    "context/timelineSections/friendlyUtilityPress.ts",
    "cast",
    () => [DARK_SIMULACRUM_ID],
  ),
  t(
    "friendlyUtilityPress.DARK_SIMULACRUM_COPY_BUFF_ID",
    "context/timelineSections/friendlyUtilityPress.ts",
    "aura",
    () => [DARK_SIMULACRUM_COPY_BUFF_ID],
  ),
  t(
    "spellIdLists.FRIENDLY_PRESS_LINE_ONLY_IDS",
    "data/spellIdLists.ts",
    "cast",
    () => set(FRIENDLY_PRESS_LINE_ONLY_IDS),
  ),
  t(
    "OFFENSIVE_FORM_FACT_AURAS",
    "utils/offensiveAuraOccurrences.ts",
    "aura",
    () => [...OFFENSIVE_FORM_FACT_AURAS.keys()],
  ),
  // GH #115 (2026-09-26): activations of an offensive cooldown's EFFECT that
  // arrive under another id (Radiant Glory's Avenging Wrath 454351 → 31884).
  // Both sides are hand-keyed ids a patch can renumber.
  t("OFFENSIVE_EFFECT_ACTIVATION_IDS", "utils/spellDanger.ts", "mixed", () => [
    ...OFFENSIVE_EFFECT_ACTIVATION_IDS.keys(),
    ...OFFENSIVE_EFFECT_ACTIVATION_IDS.values(),
  ]),
  // GH #119 (2026-09-26): offensive effects whose only evidence is an aura —
  // the aura ids, the cooldowns they map to, and every cast id read as
  // evidence (Metamorphosis landing / button, Eye Beam, Doom Winds press,
  // Ascendance). All hand-keyed ids a patch can renumber.
  t(
    "OFFENSIVE_AURA_EVIDENCE",
    "utils/offensiveAuraOccurrences.ts",
    "mixed",
    () => [
      ...OFFENSIVE_AURA_EVIDENCE.keys(),
      ...[...OFFENSIVE_AURA_EVIDENCE.values()].map((v) => v.cooldownId),
      ...METAMORPHOSIS_PRESS_CAST_IDS,
      EYE_BEAM_ID,
      DOOM_WINDS_PRESS_ID,
      ASCENDANCE_ENH_ID,
    ],
  ),
  t("DEATH_TRIGGERED_WRATH", "utils/offensiveAuraOccurrences.ts", "mixed", () => [
    DEATH_TRIGGERED_WRATH.aura,
    DEATH_TRIGGERED_WRATH.directPress,
    DEATH_TRIGGERED_WRATH.wake,
  ]),
  t("DEATH_TRIGGERED_WRATH.talents", "utils/offensiveAuraOccurrences.ts", "talent", () => [
    DEATH_TRIGGERED_WRATH.radiantGlory,
    DEATH_TRIGGERED_WRATH.divineWrath,
    DEATH_TRIGGERED_WRATH.zealotsParagon,
  ]),
  // T340: own effects the active / started readers leave to their press
  t(
    "PRESS_OWNED_INERT_EFFECT_AURA_IDS",
    "utils/offensiveAuraOccurrences.ts",
    "aura",
    () => set(PRESS_OWNED_INERT_EFFECT_AURA_IDS),
  ),
  // T05 a2 (2026-11-08): the talent that makes Eye Beam open a demon form —
  // `metamorphosisPressActivationMs` lets an Eye Beam explain a form row only
  // for a unit that may hold it
  t("DEMONIC_TALENT_ID", "utils/offensiveAuraOccurrences.ts", "talent", () => [
    DEMONIC_TALENT_ID,
  ]),
  // T337: what gives a Havoc demon form its length (`demonFormSeconds`) —
  // Eye Beam and what it becomes in the form (Abyssal Gaze), the talent
  // whose holder's form grows with the Fury spent in it, and what each cast
  // spends (DB2 SpellPower)
  t("DEMON_FORM_BEAM_IDS", "utils/demonForm.ts", "cast", () => [
    ...DEMON_FORM_BEAM_IDS,
  ]),
  t("SHATTERED_DESTINY_TALENT_ID", "utils/demonForm.ts", "talent", () => [
    SHATTERED_DESTINY_TALENT_ID,
  ]),
  t("HAVOC_FURY_COSTS", "utils/demonForm.ts", "cast", () =>
    keys(HAVOC_FURY_COSTS),
  ),
  t("FURIOUS_THROWS_TALENT_ID", "utils/demonForm.ts", "talent", () => [
    FURIOUS_THROWS_TALENT_ID,
  ]),
  // CC full-duration predicate (GH #44 tail, 2026-09-02): the corpus-vs-DB2
  // duration corrections and the one aura that lengthens CC in arena. Both are
  // hand-keyed ids a patch can renumber, so both sit under the rot scans.
  t("ARENA_DURATION_RULINGS", "data/spellEffectOverrides.ts", "aura", () =>
    keys(ARENA_DURATION_RULINGS),
  ),
  t("CORPUS_DURATION_PATCHES", "data/spellEffectOverrides.ts", "aura", () =>
    keys(CORPUS_DURATION_PATCHES),
  ),
  // GH #65 item 1 (2026-09-23): auras priced by their producing cast's
  // parameter, and the casts that carry it.
  t("CAST_PARAM_DURATIONS", "data/castParamDurations.ts", "aura", () =>
    keys(CAST_PARAM_DURATIONS),
  ),
  t("CAST_PARAM_DURATIONS.castIds", "data/castParamDurations.ts", "cast", () =>
    Object.values(CAST_PARAM_DURATIONS).flatMap((c) => c.castIds),
  ),
  // pipeline T273: a press whose length another aura it gives carries (a
  // Roll the Bones' combat enhancement)
  t("PRESS_OUTCOME_AURAS", "data/talentDurationTooltips.ts", "mixed", () => [
    ...Object.keys(PRESS_OUTCOME_AURAS),
    ...Object.values(PRESS_OUTCOME_AURAS).flat(),
  ]),
  // pipeline T397: auras whose presses each run their own length, up while
  // any of them runs (Between the Eyes)
  t("PRESS_APPLICATIONS_OVERLAP", "data/castParamDurations.ts", "aura", () => [
    ...PRESS_APPLICATIONS_OVERLAP,
  ]),
  // pipeline T273: the presses that charge and spend a supercharged combo
  // point (Supercharger)
  t("SUPERCHARGED_FINISHERS", "data/castParamDurations.ts", "cast", () =>
    Object.values(SUPERCHARGED_FINISHERS.bySpec).flatMap((c) => [
      ...c.chargeCastIds,
      ...c.finisherCastIds,
    ]),
  ),
  // BACKLOG #45 (2026-09-17) / GH #106 (2026-09-24): corpus-corrected arena
  // cooldowns (Pillar of Frost 45 s, Summon Demonic Tyrant 60 s).
  t("CORPUS_COOLDOWN_PATCHES", "data/spellEffectOverrides.ts", "cast", () =>
    keys(CORPUS_COOLDOWN_PATCHES),
  ),
  // GH #106 (2026-09-24): talents whose cooldown row scales with rank — a
  // renumbered talent would silently fall back to the value-once reading.
  t("PER_RANK_COOLDOWN_TALENTS", "utils/talentModifiers.ts", "talent", () => [
    ...PER_RANK_COOLDOWN_TALENTS,
  ]),
  t("RULED_COOLDOWN_VALUES", "utils/talentModifiers.ts", "talent", () =>
    Object.keys(RULED_COOLDOWN_VALUES),
  ),
  t("DATED_COOLDOWN_VALUES", "utils/talentModifiers.ts", "talent", () =>
    Object.keys(DATED_COOLDOWN_VALUES),
  ),
  // Talent impact audit (2026-09-26): scripted cooldown effects — the talents
  // (vouched by COMBATANT_INFO) and the spells they act on (vouched by casts).
  t("UNEXPLAINED_MANA_DEBITS", "data/manaCostSources.ts", "cast", () => [...UNEXPLAINED_MANA_DEBITS]),
  t("MANA_COST_SOURCES", "data/manaCostSources.ts", "mixed", () => Object.keys(MANA_COST_SOURCES)),
  t("FREE_RECAST_WINDOWS", "data/talentScriptedCooldowns.ts", "mixed", () => [
    ...Object.keys(FREE_RECAST_WINDOWS),
    ...Object.values(FREE_RECAST_WINDOWS).map((w) => w.spellId),
    ...Object.values(FREE_RECAST_WINDOWS).flatMap((w) =>
      w.windowAuraId ? [w.windowAuraId] : [],
    ),
  ]),
  // GH #176: Time Spiral's per-class auras (vouched by aura rows) and the
  // movement spells each frees (vouched by casts)
  t(
    "PER_PRESS_STACK_COOLDOWNS",
    "data/talentScriptedCooldowns.ts",
    "mixed",
    () => [
      ...Object.keys(PER_PRESS_STACK_COOLDOWNS),
      ...Object.values(PER_PRESS_STACK_COOLDOWNS).flatMap((r) => [
        r.talentSpellId,
        r.auraId,
      ]),
    ],
  ),
  t(
    "UNPRICED_COOLDOWN_TALENTS",
    "data/talentScriptedCooldowns.ts",
    "mixed",
    () => [
      ...Object.keys(UNPRICED_COOLDOWN_TALENTS),
      ...Object.values(UNPRICED_COOLDOWN_TALENTS).map((r) => r.talentSpellId),
    ],
  ),
  // pipeline T240: the spells pressed (casts), and the buff each spends —
  // Thunder Focus Tea is its own cast and its own aura
  t(
    "CONSUMED_BUFF_PRESS_COOLDOWNS",
    "data/talentScriptedCooldowns.ts",
    "mixed",
    () => [
      ...Object.keys(CONSUMED_BUFF_PRESS_COOLDOWNS),
      ...Object.values(CONSUMED_BUFF_PRESS_COOLDOWNS).flatMap((r) => [
        r.ownerSpellId,
        r.auraId,
      ]),
    ],
  ),
  t("STACKED_RATE_CARRIERS", "data/talentScriptedCooldowns.ts", "aura", () =>
    Object.keys(STACKED_RATE_CARRIERS),
  ),
  t("VERDANT_EMBRACE_PRIMACY", "data/talentScriptedCooldowns.ts", "mixed", () => [
    VERDANT_EMBRACE_PRIMACY.spellId,
    VERDANT_EMBRACE_PRIMACY.auraId,
  ]),
  t("FRENZIED_REGENERATION_STARLORD", "data/talentScriptedCooldowns.ts", "mixed", () => [
    FRENZIED_REGENERATION_STARLORD.spellId,
    FRENZIED_REGENERATION_STARLORD.talentId,
    FRENZIED_REGENERATION_STARLORD.auraId,
  ]),
  t("FELBLADE_RETREAT_SPENDS", "data/talentScriptedCooldowns.ts", "mixed", () => [
    FELBLADE_RETREAT_SPENDS.spellId,
    FELBLADE_RETREAT_SPENDS.talentId,
    FELBLADE_RETREAT_SPENDS.retreatId,
  ]),
  t("CONDITIONAL_POOL_AMBIGUITIES", "data/conditionalPoolAmbiguities.ts", "mixed", () =>
    Object.values(CONDITIONAL_POOL_AMBIGUITIES).flatMap((row) => [
      ...(row.selectedTalents ?? []),
      ...(row.seenCasts ?? []),
    ]),
  ),
  t(
    "TIME_SPIRAL_FREE_PRESSES",
    "data/talentScriptedCooldowns.ts",
    "mixed",
    () => [
      ...Object.keys(TIME_SPIRAL_FREE_PRESSES),
      ...Object.values(TIME_SPIRAL_FREE_PRESSES).flatMap((r) => r.spellIds),
    ],
  ),
  // T318: a teammate's talent on this unit's cooldown (Lead the Charge);
  // the targets are TIME_SPIRAL_FREE_PRESSES' own, registered above
  t(
    "ALLY_CAST_COOLDOWN_REDUCTIONS",
    "data/talentScriptedCooldowns.ts",
    "mixed",
    () => [
      ...Object.keys(ALLY_CAST_COOLDOWN_REDUCTIONS),
      ...Object.values(ALLY_CAST_COOLDOWN_REDUCTIONS).flatMap((r) => [
        ...r.triggerCastIds,
        ...r.targets,
        ...Object.values(r.targetsBySpec ?? {}).flat(),
      ]),
    ],
  ),
  // T135: "up to N %" cooldown talents (Healing Hands on Lay on Hands)
  t(
    "UP_TO_COOLDOWN_REDUCTIONS",
    "data/talentScriptedCooldowns.ts",
    "mixed",
    () => [
      ...Object.keys(UP_TO_COOLDOWN_REDUCTIONS),
      ...Object.values(UP_TO_COOLDOWN_REDUCTIONS).flatMap((r) => r.targets),
    ],
  ),
  t(
    "EVENT_COOLDOWN_REDUCTIONS",
    "data/talentScriptedCooldowns.ts",
    "mixed",
    () => [
      ...Object.entries(EVENT_COOLDOWN_REDUCTIONS).map(([k, r]) =>
        eventReductionOwner(k, r),
      ),
      ...Object.values(EVENT_COOLDOWN_REDUCTIONS).flatMap((r) => [
        ...(r.requiresTalentId ? [r.requiresTalentId] : []),
        ...(r.unlessTalentId ? [r.unlessTalentId] : []),
        ...r.targets,
        ...r.triggerCastIds,
        ...(r.triggerFatalEcho
          ? [r.triggerFatalEcho.auraId, r.triggerFatalEcho.seedId]
          : []),
        ...(r.triggerHitIds ?? []),
        ...(r.triggerSummonIds ?? []),
        ...(r.creatureLifeTalent ? [r.creatureLifeTalent.talentSpellId] : []),
        ...(r.triggerChannelTargets?.byCastIds ?? []),
        ...(r.triggerChannelTargets?.hitIds ?? []),
        ...(r.triggerBuffedUseTargets?.auraIds ?? []),
        ...(r.triggerBuffedUseTargets?.byCastIds ?? []),
        ...(r.triggerBuffedUseTargets?.hitIds ?? []),
        ...(r.triggerBuffedUseTargets?.virtualShatter?.hitIds ?? []),
        ...(r.triggerBuffedUseTargets?.virtualShatter?.requiredTalents ?? []),
        ...(r.triggerBuffedUseTargets?.virtualShatter?.stackLoss.auraIds ?? []),
        ...(r.triggerBuffedUseTargets?.virtualShatter?.stackLoss.atOwnHitIds ??
          []),
        ...(r.triggerBuffedUseTargets?.exceptSelfAuraId
          ? [r.triggerBuffedUseTargets.exceptSelfAuraId]
          : []),
        ...Object.keys(r.triggerBuffedUseTargets?.extraSecondsByTalent ?? {}),
        ...(r.triggerCastTargetTicks?.byCastIds ?? []),
        ...(r.triggerCastTargetTicks?.tickIds ?? []),
        ...(r.triggerInterruptIds ?? []),
        // pipeline T241
        ...(r.triggerCastIntoChannel?.castIds ?? []),
        ...(r.triggerCastIntoChannel?.channelIds ?? []),
        ...(r.triggerOwnAuraEndIds ?? []),
        ...Object.values(r.ownAuraEndObservedSelf ?? {}),
        ...Object.values(r.ownAuraEndReturnEvidence ?? {}),
        ...(r.triggerSelfAuraAppliedIds ?? []),
        ...(r.triggerSelfAuraAppliedNoCastIds ?? []),
        // pipeline T529
        ...(r.triggerCritHitUses?.hitIds ?? []),
        // pipeline T526
        ...(r.triggerSelfBuffSpentByCast
          ? [
              r.triggerSelfBuffSpentByCast.auraId,
              ...r.triggerSelfBuffSpentByCast.byCastIds,
            ]
          : []),
        ...(r.triggerEnergizeIds ?? []),
        ...(r.triggerCastAppliedAuraTargets?.byCastIds ?? []),
        ...(r.triggerCastAppliedAuraTargets
          ? [r.triggerCastAppliedAuraTargets.auraId]
          : []),
        ...(r.triggerCastDose?.byCastIds ?? []),
        ...(r.triggerCastDose ? [r.triggerCastDose.auraId] : []),
        // weekly review 2026-10-24: the id fields 5dcd31c added — a
        // renumbered Sudden Death aura silently dropped Unrelenting
        // Onslaught's reductions with no scan seeing it
        ...(r.triggerOwnAuraStacksLost?.auraIds ?? []),
        ...(r.triggerOwnAuraStacksLost?.atOwnHitIds ?? []),
        ...(r.triggerAuraConsumed?.auraIds ?? []),
        ...(r.triggerAuraConsumed?.byCastIds ?? []),
        ...(r.triggerAuraConsumed?.perStackOfAuraId
          ? [r.triggerAuraConsumed.perStackOfAuraId]
          : []),
        ...(r.triggerPowerSpend?.exclude?.castIds ?? []),
        ...(r.triggerPowerSpend?.costReductions ?? []).flatMap((c) => [
          ...c.castIds,
          ...(c.whileAuraId ? [c.whileAuraId] : []),
          ...(c.talentId ? [c.talentId] : []),
        ]),
        // T136: the Restless Blades modifiers' ids
        ...(r.triggerPowerSpend?.boosts ?? []).flatMap((b) => [
          ...b.whileAuraIds,
          ...(b.addWith ? [b.addWith.talentId] : []),
        ]),
        ...(r.triggerPowerSpend?.extraSpends ?? []).flatMap((x) => x.castIds),
        ...(r.triggerPowerSpend?.supercharged
          ? [
              r.triggerPowerSpend.supercharged.talentId,
              ...r.triggerPowerSpend.supercharged.byCastIds,
              ...r.triggerPowerSpend.supercharged.finisherIds,
              ...(r.triggerPowerSpend.supercharged.extraWith
                ? [r.triggerPowerSpend.supercharged.extraWith.talentId]
                : []),
            ]
          : []),
        ...(r.triggerPowerSpend?.freeSpendAsMax
          ? [
              ...r.triggerPowerSpend.freeSpendAsMax.castIds,
              r.triggerPowerSpend.freeSpendAsMax.consumedAuraId,
            ]
          : []),
        ...(r.triggerHostileTaken?.notWhileSelfAuraId
          ? [r.triggerHostileTaken.notWhileSelfAuraId]
          : []),
        ...(r.creditBonus?.whileSelfAura
          ? [r.creditBonus.whileSelfAura.auraId]
          : []),
        ...(r.creditBonus?.perRank ? [r.creditBonus.perRank.talentId] : []),
      ]),
    ],
  ),
  t("IDLE_COOLDOWN_CREDITS", "data/talentScriptedCooldowns.ts", "mixed", () => [
    ...Object.keys(IDLE_COOLDOWN_CREDITS),
    ...Object.values(IDLE_COOLDOWN_CREDITS).flatMap((r) => r.targets),
  ]),
  t(
    "ON_INTERRUPT_COOLDOWN_REDUCTIONS",
    "data/talentScriptedCooldowns.ts",
    "mixed",
    () => [
      ...Object.keys(ON_INTERRUPT_COOLDOWN_REDUCTIONS),
      ...Object.values(ON_INTERRUPT_COOLDOWN_REDUCTIONS).map((r) => r.spellId),
    ],
  ),
  t("OPPRESSING_ROAR_AURA_IDS", "data/spellEffectData.ts", "aura", () => [
    ...OPPRESSING_ROAR_AURA_IDS,
  ]),
  t("NULL_MAGIC_CONFIRMED_CONTROLS", "data/spellEffectData.ts", "aura", () => [
    ...NULL_MAGIC_CONFIRMED_CONTROLS,
  ]),
  t("SANCTUARY_DURATION_CONFIRMED_CONTROLS", "data/spellEffectData.ts", "aura", () => [
    ...SANCTUARY_DURATION_CONFIRMED_CONTROLS,
  ]),
  // GH #126: the auras whose presence on a CC's holder shortens a Magic CC
  // (Prismatic Barrier and the Merely a Setback it leaves when it falls)
  t("PRISMATIC_BARRIER_AURA_IDS", "data/spellEffectData.ts", "aura", () => [
    ...PRISMATIC_BARRIER_AURA_IDS,
  ]),
  // Talent-conditional CC duration modifiers (GH #44 tail, 2026-09-02): the CC
  // aura ids it keys on plus the talent spell ids it gates on — a renumbered
  // talent would silently stop lengthening the CC, so both sets sit under the
  // rot scans ("mixed": aura ids + talent ids).
  t("CC_DURATION_TALENT_MODIFIERS", "data/spellEffectData.ts", "mixed", () => [
    ...keys(CC_DURATION_TALENT_MODIFIERS),
    ...Object.values(CC_DURATION_TALENT_MODIFIERS).flatMap((mods) =>
      mods.map((m) => m.talentSpellId),
    ),
  ]),
  // Same shape as its CC twin above: buff aura ids + the talent spell ids that
  // lengthen them. A renumbered talent id would silently stop lengthening the
  // buff and the expiry line would quietly go back to being wrong, which is
  // exactly what this table was created to fix — so both sets are scanned.
  t(
    "BUFF_DURATION_TALENT_MODIFIERS",
    "data/spellEffectData.ts",
    "mixed",
    () => [
      ...keys(BUFF_DURATION_TALENT_MODIFIERS),
      ...Object.values(BUFF_DURATION_TALENT_MODIFIERS).flatMap((mods) =>
        mods.map((m) => m.talentSpellId),
      ),
    ],
  ),
  // GH #96 M4, user ruling 2026-09-14: healer crisis answers outside the
  // wall / external lists (crisis-no-response "responded").
  // T181: self-saves that are no percentage wall, answers for their presser
  t(
    "SELF_SAVE_ANSWER_IDS",
    "analysis/burstWindowDecisionPoints.ts",
    "cast",
    () => [...SELF_SAVE_ANSWER_IDS],
  ),
  // advice repair 01b-C (user ruling 2026-12-26): reflect buttons that
  // answer a burst for their presser when a spell was turned back
  t(
    "REFLECT_ANSWER_IDS",
    "analysis/burstWindowDecisionPoints.ts",
    "cast",
    () => [...REFLECT_ANSWER_IDS],
  ),
  // T258 (user ruling R112): Anti-Magic Shell answers a burst for the unit
  // it is pressed by or on
  t(
    "ANTI_MAGIC_SHELL_ANSWER_IDS",
    "analysis/burstWindowDecisionPoints.ts",
    "cast",
    () => [...ANTI_MAGIC_SHELL_ANSWER_IDS],
  ),
  t(
    "CRISIS_PROTECTIVE_ANSWER_IDS",
    "analysis/crisisDecisionPoints.ts",
    "cast",
    () => [...CRISIS_PROTECTIVE_ANSWER_IDS],
  ),
  t("CRISIS_DIRECT_SELF_HEALS", "analysis/crisisDecisionPoints.ts", "mixed", () => [
    ...CRISIS_DIRECT_SELF_HEALS.keys(),
    ...[...CRISIS_DIRECT_SELF_HEALS.values()].map((v) => v.press),
  ]),
  // BACKLOG #43 (2026-09-17): low-HP proc marker auras + the casts they make.
  t("CRISIS_PROC_ANSWERS", "data/crisisProcAnswers.ts", "mixed", () => [
    ...CRISIS_PROC_ANSWERS.keys(),
    ...[...CRISIS_PROC_ANSWERS.values()].flatMap((v) => [...v.triggers]),
  ]),
  t("NON_RESCUE_HEAL_CAST_IDS", "data/abilityProfile.ts", "cast", () => [...NON_RESCUE_HEAL_CAST_IDS]),
  t(
    "CRISIS_MOBILITY_PRESS_IDS",
    "analysis/crisisDecisionPoints.ts",
    "cast",
    () => [...CRISIS_MOBILITY_PRESS_IDS],
  ),
  // GH #96 M3b: mitigation aura ids + the talent ids that strengthen them. A
  // talent never "occurs" in a log on its own (passives are not cast), so the
  // talent half shows up as zero-occurrence by construction — the aura half is
  // what rot scanning can check.
  t(
    "TALENT_MITIGATION_MODIFIERS",
    "data/talentMitigationModifiers.ts",
    "mixed",
    () => [
      ...TALENT_MITIGATION_MODIFIERS.map((m) => m.auraSpellId),
      ...TALENT_MITIGATION_MODIFIERS.map((m) => m.talentSpellId),
    ],
  ),
  // T224 (user ruling R93): the walls that are a healing cooldown for the
  // team — another teammate's press of one answers a burst window
  t(
    "TEAM_HEAL_WALL_ANSWER_IDS",
    "analysis/burstWindowDecisionPoints.ts",
    "cast",
    () => set(TEAM_HEAL_WALL_ANSWER_IDS),
  ),
  t("PAID_HOSTILE_MELEE", "data/hostileMelee.ts", "cast", () => set(PAID_HOSTILE_MELEE.keys())),
  t("ENEMY_HEAL_CD_IDS", "data/enemyHealCds.ts", "cast", () =>
    set(ENEMY_HEAL_CD_IDS),
  ),
  // the save-roster ids another enemy line renders (T415: Ancient of Lore)
  t("ENEMY_HEAL_CD_ROSTER_ELSEWHERE", "data/enemyHealCds.ts", "cast", () =>
    set(new Set(Object.keys(ENEMY_HEAL_CD_ROSTER_ELSEWHERE))),
  ),
  t("HEALER_HELD_OFFENSIVE_SPEC", "data/healerHeldOffensive.ts", "cast", () =>
    set(new Set(Object.keys(HEALER_HELD_OFFENSIVE_SPEC))),
  ),
  t("AURA_EMPOWERING_WALLS", "utils/enemyDefensives.ts", "aura", () =>
    set([...AURA_EMPOWERING_WALLS.keys(), ...AURA_EMPOWERING_WALLS.values()]),
  ),
  // pipeline T213: Aura Mastery, the immunity aura its Concentration branch
  // applies, and the two paladin auras that decide the branch
  t("AURA_MASTERY_BRANCH_IDS", "utils/auraMasteryBranch.ts", "aura", () =>
    set([
      AURA_MASTERY_ID,
      AURA_MASTERY_IMMUNITY_AURA_ID,
      CONCENTRATION_AURA_ID,
      DEVOTION_AURA_ID,
    ]),
  ),
  // pipeline T214: presses that print a talent-reduction fact line (Feint)
  t("TALENT_REDUCTION_FACT_LINE_IDS", "utils/enemyDefensives.ts", "cast", () =>
    set(TALENT_REDUCTION_FACT_LINE_IDS),
  ),
  // GH #225 A7: heal fact presses (Impending Victory) and their heal ids
  t("HEAL_FACT_LINE_IDS", "utils/enemyDefensives.ts", "mixed", () => [
    ...HEAL_FACT_LINE_IDS.keys(),
    ...HEAL_FACT_LINE_IDS.values(),
  ]),
  t("CHANNEL_PROXY_IDS", "data/occupancyAuras.ts", "aura", () =>
    set(CHANNEL_PROXY_IDS),
  ),
  t("DRINK_AURA_IDS", "data/occupancyAuras.ts", "aura", () =>
    set(DRINK_AURA_IDS),
  ),
  t("OWN_FLIGHT_AURA_IDS", "data/occupancyAuras.ts", "aura", () =>
    set(OWN_FLIGHT_AURA_IDS),
  ),
  // WO3 #11: own buttons that clear the caster's debuffs of a dispel type
  t("SELF_REMOVAL_BY_TYPE", "data/selfRemovals.ts", "cast", () =>
    set(SELF_REMOVAL_SPELL_IDS),
  ),
  // GH #79 / B4: classification overrides for interrupted spells.
  t("KICKED_SPELL_OVERRIDES", "data/kickedSpellCategories.ts", "cast", () => [
    ...KICKED_HEAL_OVERRIDE_IDS,
    ...KICKED_CONTROL_OVERRIDE_IDS,
    ...KICKED_DAMAGE_OVERRIDE_IDS,
    ...KICKED_OTHER_OVERRIDE_IDS,
  ]),
  // T132 (user 2026-11-17, A10): hand exceptions to DB2's parry reading — a
  // press id, the damage rows it lands as and its aura, hence "mixed".
  t("HAND_UNPARRYABLE_SPELL_IDS", "data/spellParry.ts", "mixed", () =>
    set(HAND_UNPARRYABLE_SPELL_IDS),
  ),
  t("KEEP_RANGE_COOLDOWNS", "data/keepRangeCooldowns.ts", "cast", () => [
    ...new Set(KEEP_RANGE_COOLDOWNS.map((k) => k.spellId)),
  ]),
  // printed buttons fewer than 30 presses have tested: the scorecard reads it
  t("unverifiedReturnTimes", "data/unverifiedReturnTimes.json", "cast", () => [
    ...new Set(unverifiedReturnTimes.map((k) => k.spellId)),
  ]),
  t("temporaryCharge", "actionWindows/temporaryCharge.ts", "mixed", temporaryChargeIds),
  t("temporaryChargeTalents", "actionWindows/temporaryCharge.ts", "mixed", temporaryChargeTalents),
  t("armamentOpportunities", "actionWindows/armamentOpportunities.ts", "mixed", armamentOpportunityIds),
];
