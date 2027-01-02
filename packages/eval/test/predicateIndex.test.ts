/**
 * Anti-rot test for the predicate index — the executable half of
 * `docs/predicate-index.md`.
 *
 * Why it exists: CLAUDE.md's "the gate predicate IS the spec" rule demands
 * "one fact, one predicate", with the fallback "export the predicate from one
 * place and import it on both sides; when that is impossible, write a unit
 * test asserting equality — don't rely on a comment". The 2026-08-01 lesson
 * was that what was missing wasn't the rule but the INDEX — the same person
 * who had read the rule still hand-copied two predicates in a single day (the
 * "known match" criterion and dateKey formatting). The index doc makes them
 * findable; this test keeps the doc from rotting:
 *
 *  1. every export listed in the doc must actually exist (imported by **file
 *     path**, so a rename/move turns this red);
 *  2. the Chinese and English versions must list the **same** set of
 *     predicates, matching this file's list entry by entry (three-way pinning:
 *     miss any one of them and it fails);
 *  3. pairs that cannot share an export get a direct equality assertion —
 *     exactly CLAUDE.md's fallback;
 *  4. the "analysis produces X, the gate verifies X" inverse relations are run
 *     end to end, each with a negative control so it cannot silently no-op.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import * as actionBreak from "@gladlog/analysis/src/actionWindows/actionBreak";
import * as castlessDoubt from "@gladlog/analysis/src/actionWindows/castlessDoubt";
import * as foeOpening from "@gladlog/analysis/src/actionWindows/foeOpening";
import * as stackProvider from "@gladlog/analysis/src/actionWindows/stackProvider";
import * as accusedButtons from "@gladlog/analysis/src/analysis/accusedButtons";
import * as auditFindings from "@gladlog/analysis/src/analysis/auditFindings";
import * as burstWindowDecisionPoints from "@gladlog/analysis/src/analysis/burstWindowDecisionPoints";
import * as candidateFindings from "@gladlog/analysis/src/analysis/candidateFindings";
import * as backlashDispel from "@gladlog/analysis/src/analysis/candidates/backlashDispel";
import * as burstWindowResponse from "@gladlog/analysis/src/analysis/candidates/burstWindowResponse";
import * as cooldownTiming from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import * as deathCandidates from "@gladlog/analysis/src/analysis/candidates/death";
import * as deathRecapReasons from "@gladlog/analysis/src/analysis/candidates/deathRecapReasons";
import * as kickPriority from "@gladlog/analysis/src/analysis/candidates/kickPriority";
import * as massDispel from "@gladlog/analysis/src/analysis/candidates/massDispel";
import * as saveEvidence from "@gladlog/analysis/src/analysis/candidates/saveReachEvidence";
import * as candidatesShared from "@gladlog/analysis/src/analysis/candidates/shared";
import * as cdTriggerPrior from "@gladlog/analysis/src/analysis/cdTriggerPrior";
import * as crisisDecisionPoints from "@gladlog/analysis/src/analysis/crisisDecisionPoints";
import * as externalStretch from "@gladlog/analysis/src/analysis/externalStretch";
import * as factFormat from "@gladlog/analysis/src/analysis/factFormat";
import * as findingCategories from "@gladlog/analysis/src/analysis/findingCategories";
import * as findingsCount from "@gladlog/analysis/src/analysis/findingsCount";
import * as hindsightLint from "@gladlog/analysis/src/analysis/hindsightLint";
import * as kickPressure from "@gladlog/analysis/src/analysis/kickPressure";
import * as momentSnapshot from "@gladlog/analysis/src/analysis/momentSnapshot";
import * as ownReflectDecisions from "@gladlog/analysis/src/analysis/ownReflectDecisions";
import * as phraseParts from "@gladlog/analysis/src/analysis/phraseParts";
import * as pressOpportunities from "@gladlog/analysis/src/analysis/pressOpportunities";
import * as responseDecisions from "@gladlog/analysis/src/analysis/responseDecisions";
import * as saveAllocationDecisions from "@gladlog/analysis/src/analysis/saveAllocationDecisions";
import * as stackedDefensives from "@gladlog/analysis/src/analysis/stackedDefensives";
import * as analysisTypes from "@gladlog/analysis/src/analysis/types";
import * as buildExemplarLedPrompt from "@gladlog/analysis/src/compare/buildExemplarLedPrompt";
import * as cellLookup from "@gladlog/analysis/src/compare/cellLookup";
import * as claimChecker from "@gladlog/analysis/src/compare/claimChecker";
import * as metricRevisions from "@gladlog/analysis/src/compare/metricRevisions";
import * as verifiedComparison from "@gladlog/analysis/src/compare/verifiedComparison";
import * as burstAnswered from "@gladlog/analysis/src/context/burstAnswered";
import * as ccUse from "@gladlog/analysis/src/context/ccUse";
import * as cdPrior from "@gladlog/analysis/src/context/cdPrior";
import * as controlRejectedPresses from "@gladlog/analysis/src/context/controlRejectedPresses";
import * as forcedTrinket from "@gladlog/analysis/src/context/forcedTrinket";
import * as kitUnusedNote from "@gladlog/analysis/src/context/kitUnusedNote";
import * as matchTimelineSections from "@gladlog/analysis/src/context/matchTimelineSections";
import * as observedConsequences from "@gladlog/analysis/src/context/observedConsequences";
import * as peakSpikePlacement from "@gladlog/analysis/src/context/peakSpikePlacement";
import * as peelOptions from "@gladlog/analysis/src/context/peelOptions";
import * as grammar from "@gladlog/analysis/src/context/promptCarrierGrammar";
import * as resLedgerPrune from "@gladlog/analysis/src/context/resLedgerPrune";
import * as resourceSnapshot from "@gladlog/analysis/src/context/resourceSnapshot";
import * as resRowMod from "@gladlog/analysis/src/context/resRow";
import * as spellOutcomeLines from "@gladlog/analysis/src/context/spellOutcomeLines";
import * as stackedDefensivesContext from "@gladlog/analysis/src/context/stackedDefensives";
import * as timelineHelpers from "@gladlog/analysis/src/context/timelineHelpers";
import * as timelineCastStopped from "@gladlog/analysis/src/context/timelineSections/castStopped";
import * as demonFormStartNote from "@gladlog/analysis/src/context/timelineSections/demonFormStartNote";
import * as enemyCd from "@gladlog/analysis/src/context/timelineSections/enemyCd";
import * as enemyDefTimeline from "@gladlog/analysis/src/context/timelineSections/enemyDef";
import * as timelineFormat from "@gladlog/analysis/src/context/timelineSections/formatTimeline";
import * as friendlyCheatDeath from "@gladlog/analysis/src/context/timelineSections/friendlyCheatDeath";
import * as friendlyUtilityPress from "@gladlog/analysis/src/context/timelineSections/friendlyUtilityPress";
import * as healerCastGapFiller from "@gladlog/analysis/src/context/timelineSections/healerCastGapFiller";
import * as timelineKick from "@gladlog/analysis/src/context/timelineSections/kick";
import * as minorDispelsSection from "@gladlog/analysis/src/context/timelineSections/minorDispels";
import * as offListPressSection from "@gladlog/analysis/src/context/timelineSections/offListPress";
import * as timelineSetup from "@gladlog/analysis/src/context/timelineSections/setup";
import * as shieldOnEnemy from "@gladlog/analysis/src/context/timelineSections/shieldOnEnemy";
import * as stasisSection from "@gladlog/analysis/src/context/timelineSections/stasis";
import * as trinketCcOnTeam from "@gladlog/analysis/src/context/timelineSections/trinketCcOnTeam";
import * as unitLabel from "@gladlog/analysis/src/context/unitLabel";
import * as abilityProfileMod from "@gladlog/analysis/src/data/abilityProfile";
import * as arenaGeometry from "@gladlog/analysis/src/data/arenaGeometry";
import * as auraActivation from "@gladlog/analysis/src/data/auraActivation";
import * as backlashCc from "@gladlog/analysis/src/data/backlashCc";
import * as backlashDispelPrior from "@gladlog/analysis/src/data/backlashDispelPrior";
import * as behaviorPrior from "@gladlog/analysis/src/data/behaviorPrior";
import * as burstWindowPrior from "@gladlog/analysis/src/data/burstWindowPrior";
import { CANDIDATE_TYPE_FLAGS } from "@gladlog/analysis/src/data/candidateTypeFlags";
import * as candidateTypeRegistry from "@gladlog/analysis/src/data/candidateTypeRegistry";
import * as castDamageSpells from "@gladlog/analysis/src/data/castDamageSpells";
import * as castEffectAuras from "@gladlog/analysis/src/data/castEffectAuras";
import * as ccBreakAbilities from "@gladlog/analysis/src/data/ccBreakAbilities";
import * as cdTriggerPriorData from "@gladlog/analysis/src/data/cdTriggerPrior";
import * as channeledGenerated from "@gladlog/analysis/src/data/channeledGenerated";
import * as classSetBonuses from "@gladlog/analysis/src/data/classSetBonuses";
import * as cloakOfShadowsLabel from "@gladlog/analysis/src/data/cloakOfShadowsLabel";
import * as crisisProcAnswers from "@gladlog/analysis/src/data/crisisProcAnswers";
import * as curatedAbilityFacts from "@gladlog/analysis/src/data/curatedAbilityFacts";
import * as dispelObservedGenerated from "@gladlog/analysis/src/data/dispelObservedGenerated";
import * as dispelVerdicts from "@gladlog/analysis/src/data/dispelVerdicts";
import * as druidForms from "@gladlog/analysis/src/data/druidForms";
import * as enemyHealCds from "@gladlog/analysis/src/data/enemyHealCds";
import * as hasteRating from "@gladlog/analysis/src/data/hasteRating";
import * as hasteScaledCooldowns from "@gladlog/analysis/src/data/hasteScaledCooldowns";
import * as healerHeldOffensive from "@gladlog/analysis/src/data/healerHeldOffensive";
import * as healerSaveCd from "@gladlog/analysis/src/data/healerSaveCd";
import * as healingVerdicts from "@gladlog/analysis/src/data/healingVerdicts";
import * as keepRangeCooldowns from "@gladlog/analysis/src/data/keepRangeCooldowns";
import * as kickedSpellCategories from "@gladlog/analysis/src/data/kickedSpellCategories";
import * as kickPriorityHealSpells from "@gladlog/analysis/src/data/kickPriorityHealSpells";
import * as kickPriorityPrior from "@gladlog/analysis/src/data/kickPriorityPrior";
import * as mitigationComponents from "@gladlog/analysis/src/data/mitigationComponents";
import * as mitigationData from "@gladlog/analysis/src/data/mitigationData";
import * as offGcdGenerated from "@gladlog/analysis/src/data/offGcdGenerated";
import * as overrideVariantsGenerated from "@gladlog/analysis/src/data/overrideVariantsGenerated";
import * as ownCooldownSilences from "@gladlog/analysis/src/data/ownCooldownSilences";
import * as ownShieldLinks from "@gladlog/analysis/src/data/ownShieldLinks";
import * as periodicAuraGenerated from "@gladlog/analysis/src/data/periodicAuraGenerated";
import * as purgeRemovalsGenerated from "@gladlog/analysis/src/data/purgeRemovalsGenerated";
import * as pvpTalentReplacesGenerated from "@gladlog/analysis/src/data/pvpTalentReplacesGenerated";
import * as racialAbilities from "@gladlog/analysis/src/data/racialAbilities";
import * as refusedHitCorpusMedian from "@gladlog/analysis/src/data/refusedHitCorpusMedian";
import * as rootAuraGenerated from "@gladlog/analysis/src/data/rootAuraGenerated";
import * as scopedPurges from "@gladlog/analysis/src/data/scopedPurges";
import * as secondStagePresses from "@gladlog/analysis/src/data/secondStagePresses";
import * as selfDispelTypesGenerated from "@gladlog/analysis/src/data/selfDispelTypesGenerated";
import * as selfRemovals from "@gladlog/analysis/src/data/selfRemovals";
import * as sharedChargeGenerated from "@gladlog/analysis/src/data/sharedChargeGenerated";
import * as spellCategories from "@gladlog/analysis/src/data/spellCategories";
import * as spellDamageClass from "@gladlog/analysis/src/data/spellDamageClass";
import * as spellDispelType from "@gladlog/analysis/src/data/spellDispelType";
import * as spellEffectData from "@gladlog/analysis/src/data/spellEffectData";
import * as spellIdLists from "@gladlog/analysis/src/data/spellIdLists";
import * as spellManaCost from "@gladlog/analysis/src/data/spellManaCost";
import * as spellParry from "@gladlog/analysis/src/data/spellParry";
import * as spellParryGenerated from "@gladlog/analysis/src/data/spellParryGenerated";
import * as spellReach from "@gladlog/analysis/src/data/spellReach";
import * as spellSchools from "@gladlog/analysis/src/data/spellSchools";
import * as spellStateAttrs from "@gladlog/analysis/src/data/spellStateAttrsGenerated";
import * as spellTags from "@gladlog/analysis/src/data/spellTags";
import * as spellTargeting from "@gladlog/analysis/src/data/spellTargeting";
import * as summonGenerated from "@gladlog/analysis/src/data/summonGenerated";
import * as syncWindowPrior from "@gladlog/analysis/src/data/syncWindowPrior";
import * as talentReplaces from "@gladlog/analysis/src/data/talentReplaces";
import * as talentReplacesGenerated from "@gladlog/analysis/src/data/talentReplacesGenerated";
import * as talentReplaceVariants from "@gladlog/analysis/src/data/talentReplaceVariants";
import * as talentScriptedCooldowns from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import { PRODUCTION_FACT_CONFIG } from "@gladlog/analysis/src/facts/factProviderConfig";
import * as advancedActions from "@gladlog/analysis/src/utils/advancedActions";
import * as allyCopyWall from "@gladlog/analysis/src/utils/allyCopyWall";
import * as arenaLeave from "@gladlog/analysis/src/utils/arenaLeave";
import * as auraActivationEra from "@gladlog/analysis/src/utils/auraActivationEra";
import * as auraEndCause from "@gladlog/analysis/src/utils/auraEndCause";
import * as auraEndCooldown from "@gladlog/analysis/src/utils/auraEndCooldown";
import * as auraIntervals from "@gladlog/analysis/src/utils/auraIntervals";
import * as auraMasteryBranch from "@gladlog/analysis/src/utils/auraMasteryBranch";
import * as auraOnlyActivationsMod from "@gladlog/analysis/src/utils/auraOnlyActivations";
import * as auraRebroadcast from "@gladlog/analysis/src/utils/auraRebroadcast";
import * as auraSurelyUp from "@gladlog/analysis/src/utils/auraSurelyUp";
import * as binarySearch from "@gladlog/analysis/src/utils/binarySearch";
import * as bracketKey from "@gladlog/analysis/src/utils/bracketKey";
import * as breakAbilityPressesMod from "@gladlog/analysis/src/utils/breakAbilityPresses";
import * as brokenRowBreaker from "@gladlog/analysis/src/utils/brokenRowBreaker";
import * as buffDuration from "@gladlog/analysis/src/utils/buffDuration";
import * as burstHit from "@gladlog/analysis/src/utils/burstHit";
import * as burstLedger from "@gladlog/analysis/src/utils/burstLedger";
import * as cannotCastIntervals from "@gladlog/analysis/src/utils/cannotCastIntervals";
import * as castBarOutcomes from "@gladlog/analysis/src/utils/castBarOutcomes";
import * as castCancels from "@gladlog/analysis/src/utils/castCancels";
import * as castCommitSpans from "@gladlog/analysis/src/utils/castCommitSpans";
import * as castingLocks from "@gladlog/analysis/src/utils/castingLocks";
import * as castMissRows from "@gladlog/analysis/src/utils/castMissRows";
import * as castParam from "@gladlog/analysis/src/utils/castParam";
import * as castPress from "@gladlog/analysis/src/utils/castPress";
import * as castRowLag from "@gladlog/analysis/src/utils/castRowLag";
import * as castStopEvidence from "@gladlog/analysis/src/utils/castStopEvidence";
import * as ccBreakAnalysis from "@gladlog/analysis/src/utils/ccBreakAnalysis";
import * as ccBreaks from "@gladlog/analysis/src/utils/ccBreaks";
import * as ccDuration from "@gladlog/analysis/src/utils/ccDuration";
import * as ccTargetState from "@gladlog/analysis/src/utils/ccTargetState";
import * as ccTrinketAnalysis from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import * as charmedPlayer from "@gladlog/analysis/src/utils/charmedPlayer";
import * as cloakLandedMagic from "@gladlog/analysis/src/utils/cloakLandedMagic";
import * as cloakOfShadows from "@gladlog/analysis/src/utils/cloakOfShadows";
import * as combatStates from "@gladlog/analysis/src/utils/combatStates";
import * as cooldowns from "@gladlog/analysis/src/utils/cooldowns";
import * as counterfactual from "@gladlog/analysis/src/utils/counterfactual";
import * as creatureType from "@gladlog/analysis/src/utils/creatureType";
import * as damagePress from "@gladlog/analysis/src/utils/damagePress";
import * as dampening from "@gladlog/analysis/src/utils/dampening";
import * as deathOutcomeAnalysis from "@gladlog/analysis/src/utils/deathOutcomeAnalysis";
import * as defensiveLifecycle from "@gladlog/analysis/src/utils/defensiveLifecycle";
import * as deferralShield from "@gladlog/analysis/src/utils/deferralShield";
import * as demonFormStart from "@gladlog/analysis/src/utils/demonFormStart";
import * as demonHunterReceiptRecharge from "@gladlog/analysis/src/utils/demonHunterReceiptRecharge";
import * as dispelAnalysis from "@gladlog/analysis/src/utils/dispelAnalysis";
import * as dispelKind from "@gladlog/analysis/src/utils/dispelKind";
import * as dispelReturn from "@gladlog/analysis/src/utils/dispelReturn";
import * as dpsMetrics from "@gladlog/analysis/src/utils/dpsMetrics";
import * as drAnalysis from "@gladlog/analysis/src/utils/drAnalysis";
import * as effectHolder from "@gladlog/analysis/src/utils/effectHolder";
import * as enemyCDs from "@gladlog/analysis/src/utils/enemyCDs";
import * as enemyDefensives from "@gladlog/analysis/src/utils/enemyDefensives";
import * as enemyInterrupts from "@gladlog/analysis/src/utils/enemyInterrupts";
import * as evasionRangedShots from "@gladlog/analysis/src/utils/evasionRangedShots";
import * as exposureEnemyRef from "@gladlog/analysis/src/utils/exposureEnemyRef";
import * as externalDamage from "@gladlog/analysis/src/utils/externalDamage";
import * as forcedDisplacement from "@gladlog/analysis/src/utils/forcedDisplacement";
import * as gapClosers from "@gladlog/analysis/src/utils/gapClosers";
import * as grimoireImpLord from "@gladlog/analysis/src/utils/grimoireImpLord";
import * as groundingRedirects from "@gladlog/analysis/src/utils/groundingRedirects";
import * as hardCastOutcome from "@gladlog/analysis/src/utils/hardCastOutcome";
import * as healerExposureAnalysis from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import * as healerOffenseAnalysis from "@gladlog/analysis/src/utils/healerOffenseAnalysis";
import * as hiddenPress from "@gladlog/analysis/src/utils/hiddenPress";
import * as incomingPressure from "@gladlog/analysis/src/utils/incomingPressure";
import * as karmaFeed from "@gladlog/analysis/src/utils/karmaFeed";
import * as kickAudit from "@gladlog/analysis/src/utils/kickAudit";
import * as kickLockout from "@gladlog/analysis/src/utils/kickLockout";
import * as killAttempts from "@gladlog/analysis/src/utils/killAttempts";
import * as killingBlowMod from "@gladlog/analysis/src/utils/killingBlow";
import * as killWindowFactsMod from "@gladlog/analysis/src/utils/killWindowFacts";
import * as killWindowTargetSelection from "@gladlog/analysis/src/utils/killWindowTargetSelection";
import * as kwAuraReadPresses from "@gladlog/analysis/src/utils/kwAuraReadPresses";
import * as ledgerPressSources from "@gladlog/analysis/src/utils/ledgerPressSources";
import * as localizedText from "@gladlog/analysis/src/utils/localizedText";
import * as lockLateOverride from "@gladlog/analysis/src/utils/lockLateOverride";
import * as logEra from "@gladlog/analysis/src/utils/logEra";
import * as losAnalysis from "@gladlog/analysis/src/utils/losAnalysis";
import * as offensiveAuraOccurrences from "@gladlog/analysis/src/utils/offensiveAuraOccurrences";
import * as offensiveWasteAnalysis from "@gladlog/analysis/src/utils/offensiveWasteAnalysis";
import * as offensiveWindows from "@gladlog/analysis/src/utils/offensiveWindows";
import * as offListPress from "@gladlog/analysis/src/utils/offListPress";
import * as outgoingCcChains from "@gladlog/analysis/src/utils/outgoingCcChains";
import * as overgrowthBundle from "@gladlog/analysis/src/utils/overgrowthBundle";
import * as overrideVariantEra from "@gladlog/analysis/src/utils/overrideVariantEra";
import * as ownShieldAbsorb from "@gladlog/analysis/src/utils/ownShieldAbsorb";
import * as petCommandsMod from "@gladlog/analysis/src/utils/petCommands";
import * as positionAnalysis from "@gladlog/analysis/src/utils/positionAnalysis";
import * as positionSampling from "@gladlog/analysis/src/utils/positionSampling";
import * as pressRowMod from "@gladlog/analysis/src/utils/pressRow";
import * as procTriggeredCast from "@gladlog/analysis/src/utils/procTriggeredCast";
import * as pvpTrinketUsesMod from "@gladlog/analysis/src/utils/pvpTrinketUses";
import * as rawStreams from "@gladlog/analysis/src/utils/rawStreams";
import * as refusedPress from "@gladlog/analysis/src/utils/refusedPress";
import * as refusedPressVisibility from "@gladlog/analysis/src/utils/refusedPressVisibility";
import * as renderGrid from "@gladlog/analysis/src/utils/renderGrid";
import * as replayCooldownMod from "@gladlog/analysis/src/utils/replayCooldown";
import * as resourceAt from "@gladlog/analysis/src/utils/resourceAt";
import * as resyncBatch from "@gladlog/analysis/src/utils/resyncBatch";
import * as rootReachability from "@gladlog/analysis/src/utils/rootReachability";
import * as rosterSide from "@gladlog/analysis/src/utils/rosterSide";
import * as roundEnd from "@gladlog/analysis/src/utils/roundEnd";
import * as roundSamples from "@gladlog/analysis/src/utils/roundSamples";
import * as sanctuaryRemovalsMod from "@gladlog/analysis/src/utils/sanctuaryRemovals";
import * as selfDefensiveMechanismMod from "@gladlog/analysis/src/utils/selfDefensiveMechanism";
import * as shieldOnCharmedEnemy from "@gladlog/analysis/src/utils/shieldOnCharmedEnemy";
import * as specBaselines from "@gladlog/analysis/src/utils/specBaselines";
import * as spellDanger from "@gladlog/analysis/src/utils/spellDanger";
import * as spellMechanics from "@gladlog/analysis/src/utils/spellMechanics";
import * as spellRange from "@gladlog/analysis/src/utils/spellRange";
import * as stackReadiness from "@gladlog/analysis/src/utils/stackReadiness";
import * as stats from "@gladlog/analysis/src/utils/stats";
import * as stealthActionEnd from "@gladlog/analysis/src/utils/stealthActionEnd";
import * as stealthControl from "@gladlog/analysis/src/utils/stealthControl";
import * as summonKind from "@gladlog/analysis/src/utils/summonKind";
import * as summonLife from "@gladlog/analysis/src/utils/summonLife";
import * as summonOwner from "@gladlog/analysis/src/utils/summonOwner";
import * as summonReachability from "@gladlog/analysis/src/utils/summonReachability";
import * as swiftRecall from "@gladlog/analysis/src/utils/swiftRecall";
import * as talentBehaviors from "@gladlog/analysis/src/utils/talentBehaviors";
import * as talentOwnership from "@gladlog/analysis/src/utils/talentOwnership";
import * as talents from "@gladlog/analysis/src/utils/talents";
import * as threatAssessment from "@gladlog/analysis/src/utils/threatAssessment";
import * as trinketCooldown from "@gladlog/analysis/src/utils/trinketCooldown";
import * as trinketTypeMod from "@gladlog/analysis/src/utils/trinketType";
import * as unitDeath from "@gladlog/analysis/src/utils/unitDeath";
import * as unloggedSilence from "@gladlog/analysis/src/utils/unloggedSilence";
import * as visionObscuredMod from "@gladlog/analysis/src/utils/visionObscured";
import * as warlockPet from "@gladlog/analysis/src/utils/warlockPet";
import {
  decodeAdvanced as parserDecodeAdvanced,
  logLineInstantMs as parserLogLineInstantMs,
  parseTimestamp as parserParseTimestamp,
  splitLine as parserSplitLine,
} from "@gladlog/parser";
import { CombatUnitSpec } from "@gladlog/parser-compat";
import * as convertMod from "@gladlog/parser-compat/src/convert";
import * as maxHpLagMod from "@gladlog/parser-compat/src/maxHpLag";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

import * as pvpMultiplier from "../../analysis/scripts/datagen/lib/pvpMultiplier";
import * as simcHotfix from "../../analysis/scripts/datagen/lib/simcHotfix";
// corpus-tools' package.json has `exports: { "." : ... }`, so deep imports are
// rejected — hence the relative paths. The index table lists FILES, so the test
// must be pinned to those exact files.
import * as archiveLedger from "../../corpus-tools/src/archiveLedger";
import * as archivePlan from "../../corpus-tools/src/archivePlan";
import * as driveSync from "../../corpus-tools/src/driveSync";
import * as ownLogArchive from "../../corpus-tools/src/ownLogArchive";
import * as pvpLogFetch from "../../corpus-tools/src/pvpLogFetch";
import * as batchOwnership from "../../desktop/src/main/batchOwnership";
import * as obsConfigWriter from "../../desktop/src/main/obsConfigWriter";
import * as dashboard from "../../desktop/src/renderer/src/components/dashboard";
import * as analysisInput from "../../desktop/src/renderer/src/report/derive/analysisInput";
import * as reportCasts from "../../desktop/src/renderer/src/report/derive/casts";
import * as compareInput from "../../desktop/src/renderer/src/report/derive/compareInput";
import * as deathReasons from "../../desktop/src/renderer/src/report/derive/deathReasons";
import * as deathRecapDerive from "../../desktop/src/renderer/src/report/derive/deathRecap";
import * as dispelSummary from "../../desktop/src/renderer/src/report/derive/dispelSummary";
import * as flowSeries from "../../desktop/src/renderer/src/report/derive/flowSeries";
import * as jumpTarget from "../../desktop/src/renderer/src/report/derive/jumpTarget";
import * as kickText from "../../desktop/src/renderer/src/report/derive/kickText";
import * as meterRows from "../../desktop/src/renderer/src/report/derive/meterRows";
import * as reportMistakes from "../../desktop/src/renderer/src/report/derive/mistakes";
import * as phraseText from "../../desktop/src/renderer/src/report/derive/phraseText";
import * as teamSide from "../../desktop/src/renderer/src/report/derive/teamSide";
import * as reportTimeRange from "../../desktop/src/renderer/src/report/derive/timeRange";
import * as deepDiveDue from "../../desktop/src/shared/deepDiveDue";
import * as zhLatinRuns from "../../desktop/src/shared/i18n/zhLatinRuns";
import * as matchOutcomeMod from "../../desktop/src/shared/matchOutcome";
// desktop's package.json also restricts deep imports via `exports`, so this
// goes by relative path too, same as corpus-tools above.
import * as obsAsset from "../../desktop/src/shared/obsAsset";
import * as videoTime from "../../desktop/src/shared/videoTime";
// log-pipeline is deliberately dependency-free (that is what lets it deploy
// standalone on the gaming machine), so corpus-tools cannot import it. The
// naming relation between the two is asserted below instead.
import * as collectLogs from "../../log-pipeline/src/collectLogs";
import * as swingTwins from "../../parser/src/l3/swingTwins";
// Desktop renderer predicates (the "Report UI" section). Relative for a
// different reason than corpus-tools: eval has no dependency on the desktop app
// and should not grow one. Both modules are leaf-safe to import — flowSeries
// pulls only `import type`, timeRange pulls nothing — so listing them here adds
// no runtime weight to the eval suite.
// The "is this candidate type live?" predicate is a corpus SCAN, not a table
// (GH #76): the script is import-safe (its main() runs only when invoked as
// argv[1]) and pulls nothing beyond storeAccess + analysis.
import * as candidateDiagnostics from "../scripts/candidateDiagnostics";
import * as fact2Scan from "../scripts/fact2Scan";
import * as abCompareStats from "../src/ab/abCompareStats";
import * as appCandidates from "../src/corpus/appCandidates";
import * as baselineFindings from "../src/explore/baselineFindings";
import * as matchExplore from "../src/explore/matchExplore";
import * as redactOutcome from "../src/halo/redactOutcome";
import * as checkScoreProvenance from "../src/provenance/checkScoreProvenance";
import * as demonFormRefusals from "../src/quality/demonFormRefusals";
import * as positioningScan from "../src/quality/positioningScan";
import * as carrierReaders from "../src/quality/promptCarriers";
import * as promptQualityCheck from "../src/quality/promptQualityCheck";

type Namespace = Record<string, unknown>;

interface PredicateRow {
  /**
   * File holding the authoritative predicate (repo-relative path); must match
   * the index table's second column character for character.
   */
  file: string;
  /** Export name. */
  symbol: string;
  /** That file's module namespace — existence is checked against it. */
  mod: Namespace;
}

const A = "packages/analysis/src";
const E = "packages/eval/src";
const C = "packages/corpus-tools/src";
const D = "packages/desktop/src/renderer/src/report";
const DS = "packages/desktop/src";

/**
 * Machine-readable copy of the index table. Changing it requires the same
 * change in `docs/predicate-index.md` and `docs/predicate-index.zh-CN.md`, and
 * vice versa — the three-way consistency cases below watch for that.
 */
const INDEX_A: PredicateRow[] = [
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "CARRIER_TAGS",
    mod: grammar,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "MENU_TYPES",
    mod: grammar,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "POST_KICK_CLAUSES",
    mod: candidateFindings,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "MENU_KIND_BY_TYPE",
    mod: grammar,
  },
  {
    file: `${A}/analysis/candidates/backlashDispel.ts`,
    symbol: "BACKLASH_CD_WINDOW_S",
    mod: backlashDispel,
  },
  {
    file: `${A}/analysis/candidates/kickPriority.ts`,
    symbol: "refContrast",
    mod: kickPriority,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "SYNC_CAST_BAR_MAX_S",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncPressedAfterText",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncEnteredNextLockText",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncOwnerFollowUpText",
    mod: cooldownTiming,
  },
  {
    file: `${A}/context/timelineSections/setup.ts`,
    symbol: "renderEnemyCcDrTag",
    mod: timelineSetup,
  },
  {
    file: `${A}/context/timelineSections/castStopped.ts`,
    symbol: "CAST_STOPPED_AFTER",
    mod: timelineCastStopped,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "STAYED_MOVE",
    mod: positionAnalysis,
  },
  {
    file: `${A}/analysis/kickPressure.ts`,
    symbol: "KICK_OUTCOME_S",
    mod: kickPressure,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "MENU_FACT_KEYS",
    mod: grammar,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "MENU_FIELDS",
    mod: grammar,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "KICK_OUTRANGE_YES",
    mod: candidateFindings,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "KICK_CLAUSE_HEADS",
    mod: grammar,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "KARMA_FEED_LABELS",
    mod: grammar,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "TIMELINE_TAGS",
    mod: grammar,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "isKnownPrimaryTag",
    mod: grammar,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "BURST_LEDGER_LINE",
    mod: grammar,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "OFFENSIVE_WINDOW_HEADER",
    mod: grammar,
  },
  {
    file: `${A}/context/promptCarrierGrammar.ts`,
    symbol: "MENU_LINE_TYPE",
    mod: grammar,
  },
  {
    file: `${A}/context/timelineSections/formatTimeline.ts`,
    symbol: "allTimelineLegendLines",
    mod: timelineFormat,
  },
  {
    file: `${E}/quality/promptCarriers.ts`,
    symbol: "withCarriers",
    mod: carrierReaders,
  },
  {
    file: `${E}/quality/promptCarriers.ts`,
    symbol: "discover",
    mod: carrierReaders,
  },
  {
    file: `${E}/quality/promptCarriers.ts`,
    symbol: "unknownTimelineTags",
    mod: carrierReaders,
  },
  {
    file: `${A}/context/timelineSections/enemyDef.ts`,
    symbol: "enemyDefensiveEventsWithLines",
    mod: enemyDefTimeline,
  },
  // Time and the render grid
  { file: `${A}/utils/renderGrid.ts`, symbol: "fmtTime", mod: renderGrid },
  { file: `${A}/context/resRow.ts`, symbol: "parseResRow", mod: resRowMod },
  { file: `${A}/context/resRow.ts`, symbol: "isResRowLine", mod: resRowMod },
  { file: `${A}/context/resRow.ts`, symbol: "splitResList", mod: resRowMod },
  { file: `${A}/context/resRow.ts`, symbol: "resLedgerName", mod: resRowMod },
  {
    file: `${A}/utils/renderGrid.ts`,
    symbol: "toRenderSecond",
    mod: renderGrid,
  },
  {
    file: `${A}/utils/renderGrid.ts`,
    symbol: "renderedWindowSeconds",
    mod: renderGrid,
  },
  {
    file: `${A}/utils/renderGrid.ts`,
    symbol: "RAW_LENGTH_LINE_TAGS",
    mod: renderGrid,
  },
  {
    file: `${A}/utils/renderGrid.ts`,
    symbol: "fmtWholeSeconds",
    mod: renderGrid,
  },
  {
    file: `${A}/utils/renderGrid.ts`,
    symbol: "fmtWholeSecondsOrZero",
    mod: renderGrid,
  },
  {
    file: `${A}/utils/renderGrid.ts`,
    symbol: "parseWholeSeconds",
    mod: renderGrid,
  },
  {
    file: `${A}/utils/renderGrid.ts`,
    symbol: "WHOLE_SECONDS_RE_SRC",
    mod: renderGrid,
  },
  {
    file: `${A}/analysis/factFormat.ts`,
    symbol: "fmtFactTime",
    mod: factFormat,
  },
  // Observed-response heal rows (repair 01a): one grammar, producer and gate
  {
    file: `${A}/analysis/responseDecisions.ts`,
    symbol: "observedHealRows",
    mod: responseDecisions,
  },
  {
    file: `${A}/analysis/responseDecisions.ts`,
    symbol: "HEAL_ROWS_PER_SPELL",
    mod: responseDecisions,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkObservedResponseSampling",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/externalStretch.ts`,
    symbol: "readExternalStretchNote",
    mod: externalStretch,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkExternalStretchNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "MATCH_END_AFTER_FIRST_DEATH_NOTE",
    mod: timelineHelpers,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "MATCH_END_AFTER_FIRST_DEATH_RE",
    mod: timelineHelpers,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkMatchEndAfterFirstDeath",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "freeToPressMsBefore",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "lastPressBehindAvailability",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "defensiveAvailableAfterPressNote",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "DEFENSIVE_AVAILABLE_AFTER_PRESS_RE",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkDefensiveAvailableAfterPress",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "rejectRunTouchesLethalWindow",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "defensiveAvailableRefusedNote",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "DEFENSIVE_AVAILABLE_REFUSED_RE",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "DEFENSIVE_AVAILABLE_REFUSED_ITEM_RE",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkDefensiveAvailableRefusedNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/candidates/death.ts`,
    symbol: "DEATH_SETUP_GAP_NO_CAST",
    mod: deathCandidates,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkDeathSetupGaps",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "ROUND_OVER_AT_DEATH_NOTE",
    mod: timelineHelpers,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCdWasteReadScope",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/healerOffenseAnalysis.ts`,
    symbol: "parseKillWindowCastBarsBegun",
    mod: healerOffenseAnalysis,
  },
  {
    file: `${A}/utils/healerOffenseAnalysis.ts`,
    symbol: "KILL_WINDOW_CAST_BAR_BEGUN_LEGEND",
    mod: healerOffenseAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKillWindowCastBarBegun",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/observedConsequences.ts`,
    symbol: "parseConseqReadSpan",
    mod: observedConsequences,
  },
  {
    file: `${A}/context/observedConsequences.ts`,
    symbol: "CONSEQ_READ_SPAN_LEGEND",
    mod: observedConsequences,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkConseqReadSpan",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "rootSampledSecondsPhrase",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "ROOT_SAMPLED_SECONDS_LEGEND",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "ROOT_SAMPLED_SECONDS_RE_SRC",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "ROOT_REACH_COUNT_ANY_WORDING_RE_SRC",
    mod: rootReachability,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkRootSampledSeconds",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/ownReflectDecisions.ts`,
    symbol: "parseOwnReflectNote",
    mod: ownReflectDecisions,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkOwnReflectNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/saveAllocationDecisions.ts`,
    symbol: "parseSaveAllocationNote",
    mod: saveAllocationDecisions,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkSaveAllocationNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/candidates/death.ts`,
    symbol: "externalCoversBeforeDeath",
    mod: deathCandidates,
  },
  {
    file: `${A}/analysis/pressOpportunities.ts`,
    symbol: "pressOpportunityDecisions",
    mod: pressOpportunities,
  },
  {
    file: `${A}/analysis/pressOpportunities.ts`,
    symbol: "readPressOpportunityNote",
    mod: pressOpportunities,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkPressOpportunityNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "PATCH_121_GOLIVE_EPOCH_MS",
    mod: drAnalysis,
  },
  // Raw log streams (raw.txt line split / timestamp / advanced block, BACKLOG #26 Task 1)
  {
    file: `${A}/utils/rawStreams.ts`,
    symbol: "splitRawLine",
    mod: rawStreams,
  },
  {
    file: `${A}/utils/rawStreams.ts`,
    symbol: "parseRawTimestamp",
    mod: rawStreams,
  },
  // … and the OTHER reading of the same date prefix: the instant the line
  // states for itself (its own UTC offset, signed or not)
  {
    file: `${A}/utils/rawStreams.ts`,
    symbol: "rawLineInstantMs",
    mod: rawStreams,
  },
  {
    file: `${A}/utils/rawStreams.ts`,
    symbol: "mirrorDecodeAdvanced",
    mod: rawStreams,
  },
  { file: `${A}/utils/rawStreams.ts`, symbol: "manaPct", mod: rawStreams },
  {
    file: `${A}/utils/rawStreams.ts`,
    symbol: "roundDurationSOf",
    mod: rawStreams,
  },
  // FT-T01: one swing, one damage event (parser side; the raw-level scan
  // swingLandedScan.ts imports the same function).
  {
    file: "packages/parser/src/l3/swingTwins.ts",
    symbol: "swingLandedTwins",
    mod: swingTwins,
  },
  {
    file: `${A}/analysis/candidates/shared.ts`,
    symbol: "filterIntentGuardEvidence",
    mod: candidatesShared,
  },
  {
    file: `${A}/utils/castCancels.ts`,
    symbol: "ownerCastCancels",
    mod: castCancels,
  },
  {
    file: `${A}/utils/castCancels.ts`,
    symbol: "CAST_INTERRUPTED_REASONS",
    mod: castCancels,
  },
  // cast bars begun (FT-T16 D15 "2c")
  {
    file: `${A}/utils/castCancels.ts`,
    symbol: "castBarStartsOf",
    mod: castCancels,
  },
  {
    file: `${A}/utils/castCancels.ts`,
    symbol: "castBarStartsInRound",
    mod: castCancels,
  },
  {
    file: `${A}/utils/castCancels.ts`,
    symbol: "castBarsOfCooldown",
    mod: castCancels,
  },
  // how a cast bar ended, the owner's control cast bars, what a [REJECTED]
  // line states (FT-T16 D15 "2b")
  {
    file: `${A}/utils/castCancels.ts`,
    symbol: "ownerCastBarOutcomes",
    mod: castCancels,
  },
  {
    file: `${A}/context/ccUse.ts`,
    symbol: "ownerControlCastBars",
    mod: ccUse,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "rejectRunStatesRow",
    mod: spellOutcomeLines,
  },
  // pipeline T117: how a [REJECTED] run is built and counted, read by scan5/t117
  // pipeline T120: a REFLECT row a [REFLECTED] line always states — read by
  // reflectedSpells, the [CC AVOIDED?] emitter and the row sweep
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "isCountedReflectRow",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "isControlSpell",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "reflectRowStatedAsControl",
    mod: castMissRows,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectedLines",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectedSpells",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/utils/petCommands.ts`,
    symbol: "commandReflectRows",
    mod: petCommandsMod,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectLineRowKeys",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectRowKey",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "ownerRejectRuns",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REJECT_RUN_MIN",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REJECT_RUN_GAP_S",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REJECT_NEAR_DEATH_S",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "OTHER_REFUSAL_REASONS",
    mod: spellOutcomeLines,
  },
  // review L2 (2026-12-28): the texts a [REJECTED] run steps over, read by
  // ownerRejectRuns and scan5/t117
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "RUN_TRANSPARENT_REASONS",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/analysis/candidates/shared.ts`,
    symbol: "NOT_READY_REASONS",
    mod: candidatesShared,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "rejectWhyOf",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "rejectKindOf",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REJECT_WHY",
    mod: spellOutcomeLines,
  },
  // which SPELL_MISSED row is a control cast's own (FT-T16 D15 "3c")
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "missBelongsToCast",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "missRowName",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "missRowStatedBy",
    mod: castMissRows,
  },
  // fact12 D7: the press row a ledger id names, for both outcome tags
  {
    file: `${A}/utils/castPress.ts`,
    symbol: "companionLeadMs",
    mod: castPress,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "conditionalCooldownsOf",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/castPress.ts`,
    symbol: "radianceTrigger",
    mod: castPress,
  },
  {
    file: `${A}/utils/castPress.ts`,
    symbol: "pressRowOfLedgerId",
    mod: castPress,
  },
  // pipeline T561: one press under two ids, for the readers with no time
  {
    file: `${A}/utils/castPress.ts`,
    symbol: "pressIdsMatch",
    mod: castPress,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "CC_MISS_TAG_WORD",
    mod: castMissRows,
  },
  // fact6 D14 (F20): was this press refused as IMMUNE
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "pressImmuneMissRows",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "pressRefusedImmuneOn",
    mod: castMissRows,
  },
  // fact11 D10: a non-control press that landed on the unit anyway
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "pressLandedOn",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "refusedComponentLandedBefore",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "pressAuraLandedOn",
    mod: castMissRows,
  },
  // pipeline T494 (R129): the refused control aura itself had landed there
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "sameAuraLandedBefore",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "isPressHitRow",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "PRESS_LANDED_SAME_INSTANT_MS",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "pressFollowUpCastRows",
    mod: castMissRows,
  },
  // review P1 (2026-12-28): presses that write no cast row — the prompt's
  // ledger and the per-second replay reader read the same evidence
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "auraOnlyActivationSeconds",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "FEIGN_DEATH_ROW_PAIR_MS",
    mod: cooldowns,
  },
  {
    file: `${A}/data/auraActivation.ts`,
    symbol: "CASTLESS_PRESSES",
    mod: auraActivation,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "castlessPressesMs",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/offensiveAuraOccurrences.ts`,
    symbol: "castRowActivationMs",
    mod: offensiveAuraOccurrences,
  },
  {
    file: `${A}/utils/replayCooldown.ts`,
    symbol: "makeReplayCooldown",
    mod: replayCooldownMod,
  },
  {
    file: `${A}/utils/offensiveAuraOccurrences.ts`,
    symbol: "metamorphosisLandingDue",
    mod: offensiveAuraOccurrences,
  },
  {
    file: `${A}/data/auraActivation.ts`,
    symbol: "CASTLESS_DOUBTS",
    mod: auraActivation,
  },
  {
    file: `${A}/data/auraActivation.ts`,
    symbol: "CASTLESS_LEDGER_ONLY",
    mod: auraActivation,
  },
  {
    file: `${A}/actionWindows/castlessDoubt.ts`,
    symbol: "castlessDoubtAt",
    mod: castlessDoubt,
  },
  {
    file: `${A}/utils/ledgerPressSources.ts`,
    symbol: "LEDGER_PRESS_SOURCES",
    mod: ledgerPressSources,
  },
  {
    file: `${A}/utils/replayCooldown.ts`,
    symbol: "REPLAY_CHARGE_SPACING",
    mod: replayCooldownMod,
  },
  // HP sampling
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "HP_SAMPLE_RADIUS_MS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "overhealPct",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/castStopEvidence.ts`,
    symbol: "feignDeathInstantsMs",
    mod: castStopEvidence,
  },
  // pipeline T324: a Feign Death with no Survival Tactics shield, for the
  // [ENEMY DEF] line and scan5/t65 feignNoTactics
  {
    file: `${A}/utils/castStopEvidence.ts`,
    symbol: "feignsWithoutTacticsMs",
    mod: castStopEvidence,
  },
  // pipeline T194: the target-drop presses, for the cast-bar reader and the
  // kick audit
  {
    file: `${A}/utils/castStopEvidence.ts`,
    symbol: "targetDropInstantsMs",
    mod: castStopEvidence,
  },
  {
    file: `${A}/utils/swiftRecall.ts`,
    symbol: "swiftRecallTriggers",
    mod: swiftRecall,
  },
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "reflectedKickOutcome",
    mod: kickAudit,
  },
  // pipeline T279: the kicks a unit sent out, for the kick audit and the
  // stats table's "interrupts cast"
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "kickRefusedByLog",
    mod: kickAudit,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "healFactAmount",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "enemyDefHealLabel",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "kickPressRows",
    mod: kickAudit,
  },
  // fact11 D5 / D6: the aura-less silence and the [SILENCE] set
  {
    file: `${A}/utils/unloggedSilence.ts`,
    symbol: "unloggedSilencesOnOwner",
    mod: unloggedSilence,
  },
  {
    file: `${A}/utils/unloggedSilence.ts`,
    symbol: "silenceIntervalsInRound",
    mod: unloggedSilence,
  },
  // fact14 D5 / T146: the proven span of an aura-less silence
  {
    file: `${A}/utils/unloggedSilence.ts`,
    symbol: "unloggedSilenceSpansOnOwner",
    mod: unloggedSilence,
  },
  // …and the exploration tool's `gaps` query, which reads the same spans
  // (T146 review fix)
  {
    file: `${E}/explore/matchExplore.ts`,
    symbol: "gapLines",
    mod: matchExplore,
  },
  // fact11 D9: a Spell Reflection return with no REFLECT row
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "unrowedSpellReflections",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectedSpellDealsDamage",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "isDotAura",
    mod: matchTimelineSections,
  },
  {
    file: `${A}/data/periodicAuraGenerated.ts`,
    symbol: "PERIODIC_DAMAGE_AURA_IDS",
    mod: periodicAuraGenerated,
  },
  {
    file: `${A}/data/spellParry.ts`,
    symbol: "parryStopsAttack",
    mod: spellParry,
  },
  {
    file: `${A}/data/spellParry.ts`,
    symbol: "HAND_UNPARRYABLE_SPELL_IDS",
    mod: spellParry,
  },
  {
    file: `${A}/data/spellParryGenerated.ts`,
    symbol: "PARRYABLE_SPELL_IDS",
    mod: spellParryGenerated,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "pressLandingsMs",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "reachFacts",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "cleanseReachUnitAt",
    mod: dispelAnalysis,
  },
  // T670: the Grimoire / Singe Magic timing, shared with scan5/singles14b
  // through cleanseReachSourcesAt (claude-b review T670-3 #1)
  {
    file: `${A}/utils/grimoireImpLord.ts`,
    symbol: "impLordCleanseAt",
    mod: grimoireImpLord,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "cleanseReachYardsAt",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "reverseMagicReadyForWindow",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "removalOpportunity",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "canRemoveAtWindow",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "removalIdsInHandForWindow",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "friendlyOffensiveCdActiveAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "offensiveSummonActiveAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "offensiveGroundEffectActiveAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "readyAfterReductions",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "getUnitHpAtTimestamp",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "gridHpPct",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "hpAtPress",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "gridHpSample",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "gridHpMinInWindow",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isHpTroughWorthPrinting",
    mod: cooldowns,
  },
  {
    file: `${A}/context/observedConsequences.ts`,
    symbol: "formatObservedConsequences",
    mod: observedConsequences,
  },
  {
    file: `${A}/context/unitLabel.ts`,
    symbol: "abbrevSpec",
    mod: unitLabel,
  },
  {
    file: `${A}/context/unitLabel.ts`,
    symbol: "rosterLabelByName",
    mod: unitLabel,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "enemyDefensiveEvents",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isDeadAtRenderSecond",
    mod: cooldowns,
  },
  // 2026-10-11: a rendered window's endpoint = the tick as a number (0 on a
  // `dead` second) — [DMG SPIKE] and the burst ledger's `Target:` line
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "gridEndpointHpPct",
    mod: cooldowns,
  },
  // Cooldown availability
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "playerTalentIdSets",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/talentBehaviors.ts`,
    symbol: "getTalentAvoidanceTriggers",
    mod: talentBehaviors,
  },
  { file: `${A}/utils/cooldowns.ts`, symbol: "cdAvailableAt", mod: cooldowns },
  {
    file: `${A}/utils/auraEndCooldown.ts`,
    symbol: "cooldownBeginOf",
    mod: auraEndCooldown,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isPassiveProcCast",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "guardianSpiritSaved",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "guardianSpiritCastCooldownSeconds",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "cleanseOpportunitiesForRound",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "outOfCleanses",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "ordinaryCleanseBackAt",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "spentOrdinaryRemovals",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "expectedRemovalSpellIdsFor",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "RESERVED_REMOVAL_IDS",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "holdsExpectedCleanse",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "removalBackAtMs",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "cleanseRecoveryOf",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "missedPurgeNotActionable",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/pvpTrinketUses.ts`,
    symbol: "pvpTrinketUses",
    mod: pvpTrinketUsesMod,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "chargesAvailableAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "unitCooldownOf",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "chargeAvailabilityTransitions",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/castingLocks.ts`,
    symbol: "castingLockIntervalsOf",
    mod: castingLocks,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "selfCastNoopAnnotatedName",
    mod: cooldowns,
  },
  // user ruling P-FU-b7-DS: the cost-norm book has a third reader (the cheaper note)
  {
    file: `${A}/data/curatedAbilityFacts.ts`,
    symbol: "costNormPhrase",
    mod: curatedAbilityFacts,
  },
  {
    file: `${A}/data/dispelVerdicts.ts`,
    symbol: "DISPEL_VERDICTS",
    mod: dispelVerdicts,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdSecondsUntilReady",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "applyEventReductions",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdRealisedSecondsUntilReady",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "hpTroughInEventSpan",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "lowestHpTroughInEventSpan",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdMaybeAvailableAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "ownShortestRecast",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isPressOfCooldown",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdIsProcOnly",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "earliestCooldownSecondsFor",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "talentReplacementsOf",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isVariantPress",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "CD_INSTANT_SLACK_S",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "isAvailableAt",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "cheaperDefensivesAtDeath",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "cheaperAlternativesLedger",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "deathOptionLock",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdReadyInTimeAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "REACTION_WINDOW_S",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "isReadyInTimeAt",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "matchMinHpPct",
    mod: killWindowTargetSelection,
  },
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "getLowestHpPercentInWindow",
    mod: killWindowTargetSelection,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "USABLE_WHILE_CC_SPELL_IDS",
    mod: cooldowns,
  },
  // user ruling U-T1: the immunity route to usable-while-stunned
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "USABLE_WHILE_STUNNED_BY_PURGE_IDS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "LIFE_SAVING_IMMUNITY_IDS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isLifeSavingImmunity",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "usableWhileStunnedInJudgment",
    mod: cooldowns,
  },
  // pipeline T668 (rulings R222 / R224): STAYED IN's clause under R214, the
  // signed gate exception
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "stayedInCannotCastClause",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "LIFE_SAVING_NOT_A_WAY_OUT_NOTE",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/ccTargetState.ts`,
    symbol: "breakToolsFor",
    mod: ccTargetState,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "controlLetsPress",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "hardCcLetsPress",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "kickClosesButtonAtDeath",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "controlStateOf",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "CONTROL_ENDING_BUTTON_IDS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "FULL_SCHOOL_PURGE_IDS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "USABLE_WHILE_STUN_AURA_SPELL_IDS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "usableWhileStunned",
    mod: cooldowns,
  },
  {
    file: `${A}/context/timelineSections/trinketCcOnTeam.ts`,
    symbol: "ccBreakAttribution",
    mod: trinketCcOnTeam,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "isStunCcInstance",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/trinketCooldown.ts`,
    symbol: "HEALER_TRINKET_CD_S",
    mod: trinketCooldown,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "MIN_CD_SECONDS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "forbearanceStopsPress",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "selfForbearanceUntil",
    mod: cooldowns,
  },
  // FT F22: Hypothermia, read off the log; one predicate with Forbearance
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "lockoutDebuffStopsPress",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "hypothermiaStopsPress",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "hypothermiaUntil",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "ownPressLockout",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdRemainingWholeSeconds",
    mod: cooldowns,
  },
  {
    file: `${A}/context/resLedgerPrune.ts`,
    symbol: "resCcRemainingText",
    mod: resLedgerPrune,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "externalReachYards",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "positionalWallReaches",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/deathOutcomeAnalysis.ts`,
    symbol: "enemyTargetReaches",
    mod: deathOutcomeAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "drCategoryIds",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "drCategoryOfCast",
    mod: drAnalysis,
  },
  // fact6 F20 (D10 D29): one DR walk, two queries, one history-source predicate
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "getDRLevel",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "drResetMsAt",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "chainAfterGap",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "drLevelAtLanding",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "drLevelNextAt",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "isDrHistorySource",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "buildCcCategoryHistory",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "ccRefreshIsNewApplication",
    mod: drAnalysis,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "CD_WASTE_PRESSURE_HP_PCT",
    mod: candidateFindings,
  },
  // Threat / pressure (P2)
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "hasOffensiveSpellActive",
    mod: cooldowns,
  },
  // pipeline T301: a reflected offensive debuff on its own caster
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "reflectedOffensiveAuraRuns",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "roundDispelRows",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "getPressureThreshold",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "panicPressVerdicts",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/threatAssessment.ts`,
    symbol: "threatActiveAt",
    mod: threatAssessment,
  },
  // user ruling U-T2: the per-unit half of threatActiveAt
  {
    file: `${A}/utils/threatAssessment.ts`,
    symbol: "unitUnderFireAt",
    mod: threatAssessment,
  },
  {
    file: `${A}/utils/threatAssessment.ts`,
    symbol: "matchThreatLevel",
    mod: threatAssessment,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "enemyHealerCcWindows",
    mod: cooldownTiming,
  },
  // pipeline T110 (ruling R42 A): the facts-only healer lock, its own
  // producer, the locks a press can enter and the entered test scan5/t110
  // reads
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "isFactOnlyHealerLockAura",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "enteredLockCandidates",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "enemyHealerFactOnlyLocks",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "castEntersWindow",
    mod: cooldownTiming,
  },
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "deferredTickIdOfRow",
    mod: incomingPressure,
  },
  {
    file: `${A}/utils/castPress.ts`,
    symbol: "noPressForUnit",
    mod: castPress,
  },
  {
    file: `${A}/utils/overgrowthBundle.ts`,
    symbol: "overgrowthBundleRowsOf",
    mod: overgrowthBundle,
  },
  {
    file: `${A}/context/timelineSections/healerCastGapFiller.ts`,
    symbol: "SPAM_FOLD_THRESHOLD",
    mod: healerCastGapFiller,
  },
  {
    file: `${A}/data/mitigationData.ts`,
    symbol: "MITIGATION_OVERRIDES",
    mod: mitigationData,
  },
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "incomingPressureEvents",
    mod: incomingPressure,
  },
  {
    file: `${A}/utils/rosterSide.ts`,
    symbol: "isSameSideSource",
    mod: rosterSide,
  },
  // triage missed-cleanse F-C1: postCcDamage = landed hits minus redistribution
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "sumLandedPressure",
    mod: incomingPressure,
  },
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "isDeferralAbsorb",
    mod: incomingPressure,
  },
  // fact7 D22 / D54: an attacker-side deferral row; moved health
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "isDeferralDamageRow",
    mod: incomingPressure,
  },
  // pipeline T160: an absorb that sat on the attacker
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "isAttackerSideAbsorb",
    mod: incomingPressure,
  },
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "isRedistributionRow",
    mod: incomingPressure,
  },
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "isRedistributedDamageRow",
    mod: incomingPressure,
  },
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "isRoundLandedDamageRow",
    mod: incomingPressure,
  },
  {
    file: `${A}/utils/damagePress.ts`,
    symbol: "isSameSpell",
    mod: damagePress,
  },
  {
    file: `${A}/data/enemyHealCds.ts`,
    symbol: "isEnemyHealCdFor",
    mod: enemyHealCds,
  },
  {
    file: `${A}/utils/ccTargetState.ts`,
    symbol: "ccReachAt",
    mod: ccTargetState,
  },
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "incomingPressureBySchool",
    mod: incomingPressure,
  },
  {
    file: `${A}/utils/incomingPressure.ts`,
    symbol: "logSchoolMask",
    mod: incomingPressure,
  },
  // Action-stack readings (rehearsal): how a three-way answer is read, and
  // the one way in of each reading that sees past the asked place
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "STANDING",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "PROVEN",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "unlessDown",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "reading",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "pressReadiness",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "backAtMs",
    mod: stackReadiness,
  },
  {
    file: `${A}/actionWindows/stackProvider.ts`,
    symbol: "stackCooldownAt",
    mod: stackProvider,
  },
  {
    file: `${A}/actionWindows/actionBreak.ts`,
    symbol: "breakLedger",
    mod: actionBreak,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "aliveReading",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "gcdReading",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "reachReading",
    mod: stackReadiness,
  },
  {
    file: `${A}/data/keepRangeCooldowns.ts`,
    symbol: "keepsRange",
    mod: keepRangeCooldowns,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "heldEntry",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdReadiness",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "printedSecondPlace",
    mod: cooldowns,
  },
  {
    file: `${A}/analysis/accusedButtons.ts`,
    symbol: "applyUnknownPolicy",
    mod: accusedButtons,
  },
  {
    file: `${A}/analysis/accusedButtons.ts`,
    symbol: "observationsLeft",
    mod: accusedButtons,
  },
  {
    file: `${A}/analysis/accusedButtons.ts`,
    symbol: "openClaims",
    mod: accusedButtons,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "MAYBE",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "untold",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "toldOf",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "toldAmong",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/stackReadiness.ts`,
    symbol: "stackSetting",
    mod: stackReadiness,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "standingFlips",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/offensiveWindows.ts`,
    symbol: "killWindowsTold",
    mod: offensiveWindows,
  },
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "wallsAt",
    mod: killWindowTargetSelection,
  },
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "trinketReadiness",
    mod: killWindowTargetSelection,
  },
  {
    file: `${A}/actionWindows/stackProvider.ts`,
    symbol: "questionBounds",
    mod: stackProvider,
  },
  {
    file: `${A}/actionWindows/foeOpening.ts`,
    symbol: "sourceMayBeOf",
    mod: foeOpening,
  },
  // Talent ownership
  {
    file: `${A}/utils/talentOwnership.ts`,
    symbol: "talentOwnershipOf",
    mod: talentOwnership,
  },
  {
    file: `${A}/utils/talentOwnership.ts`,
    symbol: "talentModifierOwnershipOf",
    mod: talentOwnership,
  },
  // 2026-10-13: the button a talent grants when its entry carries another
  // spell id than the cast (Fortifying Brew 388917 → 115203) — the cooldown
  // ledger's ownership rule and talentOwnershipFromTables read one map
  {
    file: `${A}/utils/talents.ts`,
    symbol: "getSpecTalentButtonGrants",
    mod: talents,
  },
  {
    file: `${A}/utils/talents.ts`,
    symbol: "getPlayerTalentGrantedButtonIds",
    mod: talents,
  },
  {
    file: `${A}/data/racialAbilities.ts`,
    symbol: "RACIAL_ABILITIES",
    mod: racialAbilities,
  },
  {
    file: `${A}/data/racialAbilities.ts`,
    symbol: "BREAK_RACIAL_SPELL_IDS",
    mod: racialAbilities,
  },
  {
    file: `${A}/data/ccBreakAbilities.ts`,
    symbol: "CC_BREAK_CAST_IDS",
    mod: ccBreakAbilities,
  },
  {
    file: `${A}/data/ccBreakAbilities.ts`,
    symbol: "breakRemovesCc",
    mod: ccBreakAbilities,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "kickersAtCastStart",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "kickedCastStartOf",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/breakAbilityPresses.ts`,
    symbol: "breakAbilityPresses",
    mod: breakAbilityPressesMod,
  },
  {
    file: `${A}/data/selfDispelTypesGenerated.ts`,
    symbol: "SELF_DISPEL_TYPES",
    mod: selfDispelTypesGenerated,
  },
  {
    file: `${A}/data/spellDispelType.ts`,
    symbol: "officialDispelType",
    mod: spellDispelType,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "breakPressEndedSilence",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/data/racialAbilities.ts`,
    symbol: "OFFENSIVE_RACIAL_SPELL_IDS",
    mod: racialAbilities,
  },
  {
    file: `${A}/data/racialAbilities.ts`,
    symbol: "SHARED_CD_RACIAL_SPELL_IDS",
    mod: racialAbilities,
  },
  {
    file: `${A}/data/racialAbilities.ts`,
    symbol: "TRINKET_RACIAL_SHARED_LOCKOUT_MS",
    mod: racialAbilities,
  },
  // Target selection
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "analyzeKillWindowTargetSelection",
    mod: killWindowTargetSelection,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "softerTargetAt",
    mod: killAttempts,
  },
  // pipeline T667: the cast id -> separately logged damage ids mapping
  {
    file: `${A}/data/castDamageSpells.ts`,
    symbol: "damageSpellIdsForCast",
    mod: castDamageSpells,
  },
  // pipeline T380: a KILL ATTEMPTS immunity's window and school coverage (A30), read by scan5/t380
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptSaveUpAtFrom",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityInWindow",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptDamageBySchool",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptDamageBySchoolOf",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptSchoolSaveCovers",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityCovers",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityUpSpanMs",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityCoversUpTime",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityUpTimeReading",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityUpTimeReadingOf",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/cloakLandedMagic.ts`,
    symbol: "cloakLandedThroughRows",
    mod: cloakLandedMagic,
  },
  {
    file: `${A}/utils/cloakLandedMagic.ts`,
    symbol: "cloakPressMs",
    mod: cloakLandedMagic,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityRowBounds",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "isLoggedOutsideAuraRows",
    mod: burstLedger,
  },
  {
    file: `${A}/data/spellDamageClass.ts`,
    symbol: "damageClassAsked",
    mod: spellDamageClass,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "refusedHitEstimate",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityShare",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptImmunityShareCovers",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "wallRefusedAttackRows",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "spellMissIsRefusalOf",
    mod: burstLedger,
  },
  {
    file: `${A}/data/refusedHitCorpusMedian.ts`,
    symbol: "refusedHitCorpusMedian",
    mod: refusedHitCorpusMedian,
  },
  {
    file: `${A}/data/refusedHitCorpusMedian.ts`,
    symbol: "spellHitMedianKey",
    mod: refusedHitCorpusMedian,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "refusedHitKey",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "landedWholeHit",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptAttackersOf",
    mod: killAttempts,
  },
  // pipeline T380: a spell row aimed by a cast, by the cast's identity (GH #195), read by scan5 fact11 aimedHitAfterMs
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "castAimsSpellRow",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "stealthImmunityHitMs",
    mod: enemyDefensives,
  },
  // pipeline T104: a burst-anchor press naming an enemy that is its caster's self-buff, read by scan5/t104
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "castAndEffectIds",
    mod: castEffectAuras,
  },
  {
    file: `${A}/utils/auraIntervals.ts`,
    symbol: "SAVE_CAST_AURA_PAIR_S",
    mod: auraIntervals,
  },
  // R08 (b): which walls a unit has in hand — the kit's [UNUSED] and the tier
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "killOpportunityAt",
    mod: killWindowTargetSelection,
  },
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "WALL_IN_HAND_MIT_IDS",
    mod: killWindowTargetSelection,
  },
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "unpressedWallsOwned",
    mod: killWindowTargetSelection,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "kitRowUnused",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/killWindowTargetSelection.ts`,
    symbol: "wallInHandKitNames",
    mod: killWindowTargetSelection,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKillTierWallOwnership",
    mod: promptQualityCheck,
  },
  // Position and geometry
  {
    file: `${A}/utils/bracketKey.ts`,
    symbol: "bracketKey",
    mod: bracketKey,
  },
  {
    file: `${A}/data/candidateTypeRegistry.ts`,
    symbol: "BRACKET_TYPE_ALLOWLIST",
    mod: candidateTypeRegistry,
  },
  // The candidate type registry (GH #76, 2026-09-12): status / surface per
  // type; flags, the desktop ignore set and the coach-corpus rosters derive.
  {
    file: `${A}/data/candidateTypeRegistry.ts`,
    symbol: "CANDIDATE_TYPE_REGISTRY",
    mod: candidateTypeRegistry,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "candidateTypeOfId",
    mod: candidateFindings,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "CLOSE_RANGE_YARDS",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "isDeadAt",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "ROOT_SPELL_IDS",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "rootIntervalsOf",
    mod: rootReachability,
  },
  {
    file: `${A}/data/rootAuraGenerated.ts`,
    symbol: "ROOT_AURA_SPELL_IDS",
    mod: rootAuraGenerated,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "ROOT_UNREACHABLE_MIN_S",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "canReachTargetAt",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "rootedLandingsOnOthers",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "rootedCastsOnOthers",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "rootSweptSeconds",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/rootReachability.ts`,
    symbol: "rootIntervalsInRound",
    mod: rootReachability,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "LOS_SWEEP_SLACK_S",
    mod: positionSampling,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "ccDistanceClaimWindowS",
    mod: positionSampling,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "LOS_SWEEP_GAP_MS",
    mod: positionSampling,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "INTERP_MAX_GAP_MS",
    mod: positionSampling,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "positionSampleInstants",
    mod: positionSampling,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "CC_MAX_CAST_RANGE_YARDS",
    mod: positionSampling,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "CC_MAX_PLAUSIBLE_RANGE_YARDS",
    mod: positionSampling,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "DISPEL_MAX_RANGE_YARDS",
    mod: positionSampling,
  },
  {
    file: `${A}/data/spellEffectData.ts`,
    symbol: "kickLockoutSeconds",
    mod: spellEffectData,
  },
  {
    file: `${A}/data/spellEffectData.ts`,
    symbol: "effectiveCooldownSeconds",
    mod: spellEffectData,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CAST_START_LOOKBACK_S",
    mod: ccTrinketAnalysis,
  },
  // T557 (GH #268 H4): a SUCCESS's own cast start, paired in log order,
  // opens a bar only CAST_START_MIRROR_MAX_MS before it
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "castStartOpensBar",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "pairCastStartsInLogOrder",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "barStopRowsOf",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "kickEatenEvents",
    mod: candidateFindings,
  },
  {
    file: `${A}/data/spellSchools.ts`,
    symbol: "schoolLockedBy",
    mod: spellSchools,
  },
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "stasisReplayWindows",
    mod: combatStates,
  },
  {
    file: `${A}/analysis/candidates/shared.ts`,
    symbol: "ownerPressEvents",
    mod: candidatesShared,
  },
  {
    file: `${A}/utils/gapClosers.ts`,
    symbol: "gapCloserStateAt",
    mod: gapClosers,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "burstCastSpan",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "ledgerCastSpan",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "allyOverlapSpan",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "NO_ALLY_CD_ON_HOLDER",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "casterCopyEndSeconds",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "burstSaysNoDamage",
    mod: burstLedger,
  },
  // T166 (ruling R102): a school-limited wall the burst's damage never met
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "wallTouchesNoneOf",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "wallRefusedAttackOf",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "wallForSchoolTest",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "wallIsOutsideBurst",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "pressDeliveryEndSeconds",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "PRESS_DELIVERY_REACH_S",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "casterAuraOutlives",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "cooldownEffectAuras",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/effectHolder.ts`,
    symbol: "isEffectHolderUnit",
    mod: effectHolder,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "roundEndEndsEffect",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "pressEffectRefusedAtCast",
    mod: enemyCDs,
  },
  {
    file: `${A}/context/resourceSnapshot.ts`,
    symbol: "resEnemyEffectWindow",
    mod: resourceSnapshot,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "pressRefusalMissRow",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "pressRefusalMissType",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "externalPressMissed",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/refusedPress.ts`,
    symbol: "refusedPressCooldownState",
    mod: refusedPress,
  },
  {
    file: `${A}/utils/refusedPress.ts`,
    symbol: "refusedPressMarker",
    mod: refusedPress,
  },
  {
    file: `${A}/utils/refusedPress.ts`,
    symbol: "REFUSED_PRESS_MARKER_RE",
    mod: refusedPress,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncPriorRefusedPresses",
    mod: cooldownTiming,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "observedCastEndMs",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "observedEffectEndSeconds",
    mod: enemyCDs,
  },
  // pipeline T308: an aura with no REMOVED shown still up past its official end, read by scan5/t308
  {
    file: `${A}/utils/auraSurelyUp.ts`,
    symbol: "auraSurelyUpPastMs",
    mod: auraSurelyUp,
  },
  {
    file: `${A}/utils/auraSurelyUp.ts`,
    symbol: "auraSurelyUpEndMs",
    mod: auraSurelyUp,
  },
  // pipeline T341: the run the evidence reader reads is the interval builder's
  {
    file: `${A}/utils/auraSurelyUp.ts`,
    symbol: "auraRunCapOf",
    mod: auraSurelyUp,
  },
  {
    file: `${A}/utils/auraSurelyUp.ts`,
    symbol: "auraRunCapAt",
    mod: auraSurelyUp,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "observedEffectCopy",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/auraSurelyUp.ts`,
    symbol: "AURA_SURELY_UP_PAST_MS",
    mod: auraSurelyUp,
  },
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "analyzeKickAudit",
    mod: kickAudit,
  },
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "kickMissTag",
    mod: kickAudit,
  },
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "missedKickText",
    mod: kickAudit,
  },
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "missedKickKind",
    mod: kickAudit,
  },
  {
    file: "packages/desktop/src/renderer/src/report/derive/kickText.ts",
    symbol: "missedKickLabel",
    mod: kickText,
  },
  {
    file: "packages/desktop/src/renderer/src/report/derive/deathReasons.ts",
    symbol: "deathReasons",
    mod: deathReasons,
  },
  {
    file: `${A}/analysis/candidates/death.ts`,
    symbol: "givableExternalsAtDeath",
    mod: deathCandidates,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "externalUnusedInputOf",
    mod: candidateFindings,
  },
  {
    file: `${A}/analysis/candidates/deathRecapReasons.ts`,
    symbol: "couldHaveGivenExternal",
    mod: deathRecapReasons,
  },
  {
    file: `${A}/analysis/candidates/deathRecapReasons.ts`,
    symbol: "headlineDeath",
    mod: deathRecapReasons,
  },
  {
    file: "packages/desktop/src/renderer/src/report/derive/deathReasons.ts",
    symbol: "headlineRecap",
    mod: deathReasons,
  },
  {
    file: "packages/desktop/src/renderer/src/report/derive/deathReasons.ts",
    symbol: "finishDeath",
    mod: deathReasons,
  },
  {
    file: `${A}/analysis/candidates/deathRecapReasons.ts`,
    symbol: "finishDeathPick",
    mod: deathRecapReasons,
  },
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "decidingDeath",
    mod: roundEnd,
  },
  {
    file: "packages/desktop/src/renderer/src/report/derive/deathRecap.ts",
    symbol: "givableCounterfactuals",
    mod: deathRecapDerive,
  },
  {
    file: `${A}/analysis/phraseParts.ts`,
    symbol: "renderPhraseEn",
    mod: phraseParts,
  },
  {
    file: "packages/desktop/src/renderer/src/report/derive/phraseText.ts",
    symbol: "phraseText",
    mod: phraseText,
  },
  {
    file: "packages/desktop/src/shared/i18n/zhLatinRuns.ts",
    symbol: "zhLatinRuns",
    mod: zhLatinRuns,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "FULL_IMMUNITY_IDS",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "SCHOOL_LIMITED_IMMUNITY_IDS",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "fullImmunityIntervals",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "CAST_QUEUE_TOLERANCE_MS",
    mod: kickAudit,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "castBlockingAuraAt",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "ownFlightIntervals",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/talentBehaviors.ts`,
    symbol: "interruptImmuneWindows",
    mod: talentBehaviors,
  },
  {
    file: `${A}/utils/talentBehaviors.ts`,
    symbol: "unitAuraBlocksInterrupt",
    mod: talentBehaviors,
  },
  {
    file: `${A}/utils/talentBehaviors.ts`,
    symbol: "interruptImmuneWindowAt",
    mod: talentBehaviors,
  },
  {
    file: `${A}/utils/talentBehaviors.ts`,
    symbol: "interruptImmuneNoteAt",
    mod: talentBehaviors,
  },
  {
    file: `${A}/utils/talentBehaviors.ts`,
    symbol: "INTERRUPT_IMMUNE_MIN_LEFT_S",
    mod: talentBehaviors,
  },
  {
    file: `${A}/utils/offListPress.ts`,
    symbol: "isOffListPressId",
    mod: offListPress,
  },
  {
    file: `${A}/utils/offListPress.ts`,
    symbol: "areaControlPressHitNobody",
    mod: offListPress,
  },
  // pipeline T676: the [PRESS] line's cooldown / return text, shared with
  // the no-aura [SILENCE] line and scan5 t676
  {
    file: `${A}/context/timelineSections/offListPress.ts`,
    symbol: "pressCooldownParts",
    mod: offListPressSection,
  },
  {
    file: `${A}/context/timelineSections/offListPress.ts`,
    symbol: "OFF_LIST_PRESS_HIT_NOBODY_TAG",
    mod: offListPressSection,
  },
  {
    file: `${A}/utils/offListPress.ts`,
    symbol: "lineStatesPress",
    mod: offListPress,
  },
  // pipeline T492 (ruling R127): a control press on no roster is filed as
  // a control — the cast line emitters, [PRESS]'s drop, CC USE, scan5/t492
  {
    file: `${A}/utils/offListPress.ts`,
    symbol: "offKitControlCooldowns",
    mod: offListPress,
  },
  {
    file: `${A}/utils/offListPress.ts`,
    symbol: "isRacialControlPress",
    mod: offListPress,
  },
  {
    file: `${A}/utils/offListPress.ts`,
    symbol: "offKitControlPressHasNoPressLine",
    mod: offListPress,
  },
  // pipeline T519: an area control's landing logged just past the second's
  // edge folds into the press's cast line — the fold, scan5/t519, scan5/t492
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "AOE_CC_FOLD_LATENCY_MS",
    mod: drAnalysis,
  },
  // pipeline T119: a [MINOR DISPELS] line states a press only through a
  // deliberate part (read by lineStatesPress, so by scan5/listGap too)
  {
    file: `${A}/utils/offListPress.ts`,
    symbol: "minorDispelsLineStatesSpell",
    mod: offListPress,
  },
  {
    file: `${A}/data/hasteScaledCooldowns.ts`,
    symbol: "isHasteScaledCooldown",
    mod: hasteScaledCooldowns,
  },
  {
    file: `${A}/data/hasteScaledCooldowns.ts`,
    symbol: "hasteScaledCooldownIds",
    mod: hasteScaledCooldowns,
  },
  {
    file: `${A}/data/hasteScaledCooldowns.ts`,
    symbol: "HASTE_SCALED_COOLDOWN_NOTE",
    mod: hasteScaledCooldowns,
  },
  {
    file: `${A}/data/hasteRating.ts`,
    symbol: "hasteRatingRead",
    mod: hasteRating,
  },
  {
    file: `${A}/data/talentScriptedCooldowns.ts`,
    symbol: "timeSpiralFreePressMs",
    mod: talentScriptedCooldowns,
  },
  {
    file: `${A}/data/talentScriptedCooldowns.ts`,
    symbol: "timeSpiralEchoMs",
    mod: talentScriptedCooldowns,
  },
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "isStasisReplayCast",
    mod: combatStates,
  },
  {
    file: `${A}/context/timelineSections/stasis.ts`,
    symbol: "stasisReleaseControlName",
    mod: stasisSection,
  },
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "stasisDoseCandidates",
    mod: combatStates,
  },
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "isStasisStorableId",
    mod: combatStates,
  },
  {
    file: `${A}/utils/lockLateOverride.ts`,
    symbol: "isLockLateOverrideCast",
    mod: lockLateOverride,
  },
  {
    file: `${A}/utils/lockLateOverride.ts`,
    symbol: "lateOverrideSpansInLock",
    mod: lockLateOverride,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "unreleasedHoldMs",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/offListPress.ts`,
    symbol: "pressDuration",
    mod: offListPress,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKickWaitedOutConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/refusedPressVisibility.ts`,
    symbol: "refusedPressesVisible",
    mod: refusedPressVisibility,
  },
  {
    file: `${A}/utils/refusedPressVisibility.ts`,
    symbol: "refusedPressesRosterAttr",
    mod: refusedPressVisibility,
  },
  {
    file: `${A}/utils/refusedPressVisibility.ts`,
    symbol: "REFUSED_PRESSES_LEGEND",
    mod: refusedPressVisibility,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKickClaimNeedsRefusedPresses",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKickOrderNeedsRefusedPresses",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkPressClaimNeedsRefusedPresses",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/refusedPressVisibility.ts`,
    symbol: "provenNotPressed",
    mod: refusedPressVisibility,
  },
  {
    file: `${A}/context/kitUnusedNote.ts`,
    symbol: "KIT_UNUSED_LEGEND",
    mod: kitUnusedNote,
  },
  {
    file: `${A}/context/kitUnusedNote.ts`,
    symbol: "kitUnusedNeedsLegend",
    mod: kitUnusedNote,
  },
  {
    file: `${A}/data/kickedSpellCategories.ts`,
    symbol: "healByProfile",
    mod: kickedSpellCategories,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "pressDenialsIn",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "suffixCollidingIds",
    mod: candidateFindings,
  },
  {
    file: `${A}/analysis/kickPressure.ts`,
    symbol: "kickPressureTierOfFacts",
    mod: kickPressure,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "postKickSeverityRank",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/refusedPressVisibility.ts`,
    symbol: "refusedPressesOnRosterLine",
    mod: refusedPressVisibility,
  },
  {
    file: `${A}/data/spellEffectData.ts`,
    symbol: "ccFullDurationSeconds",
    mod: spellEffectData,
  },
  {
    file: `${A}/utils/buffDuration.ts`,
    symbol: "buffFullDurationForCaster",
    mod: buffDuration,
  },
  // GH #65 item 1 (2026-09-23): the producing cast's parameter
  {
    file: `${A}/utils/castParam.ts`,
    symbol: "castParamAt",
    mod: castParam,
  },
  {
    file: "packages/analysis/scripts/datagen/lib/pvpMultiplier.ts",
    symbol: "pvpBasePoints",
    mod: pvpMultiplier,
  },
  {
    file: "packages/analysis/scripts/datagen/lib/simcHotfix.ts",
    symbol: "applyHotfixOverlay",
    mod: simcHotfix,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "DR_CHAIN_LOOKAHEAD_S",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/positionSampling.ts`,
    symbol: "HEALER_TRAINED_YARDS",
    mod: positionSampling,
  },
  {
    file: `${A}/utils/losAnalysis.ts`,
    symbol: "getUnitPositionAtTime",
    mod: losAnalysis,
  },
  {
    file: `${A}/utils/losAnalysis.ts`,
    symbol: "getUnitRawPositionAtTime",
    mod: losAnalysis,
  },
  {
    file: `${A}/utils/losAnalysis.ts`,
    symbol: "losSweepInSight",
    mod: losAnalysis,
  },
  {
    file: `${A}/utils/losAnalysis.ts`,
    symbol: "losBlockedOnBothReadings",
    mod: losAnalysis,
  },
  {
    file: `${A}/utils/losAnalysis.ts`,
    symbol: "losBlockedOnEitherReading",
    mod: losAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "landedCastProvesLos",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/losAnalysis.ts`,
    symbol: "distanceBetween",
    mod: losAnalysis,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "ownerDisplacementYards",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/losAnalysis.ts`,
    symbol: "hasLineOfSight",
    mod: losAnalysis,
  },
  {
    file: `${A}/data/arenaGeometry.ts`,
    symbol: "arenaObstacles",
    mod: arenaGeometry,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "POSITION_MISTAKES",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "stayedInHadRealCost",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "mostPressuredInSpan",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/burstHit.ts`,
    symbol: "hitByAttackers",
    mod: burstHit,
  },
  {
    file: `${A}/utils/burstHit.ts`,
    symbol: "immuneHitTargets",
    mod: burstHit,
  },
  {
    file: `${A}/utils/burstHit.ts`,
    symbol: "damageTakenBetween",
    mod: burstHit,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "POSITIONING_BURST_ANSWERED_XREF",
    mod: positionAnalysis,
  },
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "BURST_ANSWERED_POSITIONING_XREF",
    mod: burstAnswered,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "topEnemyDamagerInSpan",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "topDamagerClause",
    mod: positionAnalysis,
  },
  // FT-T12 D2: the one enemy a STAYED IN / KITED span is measured to — the
  // producer and the positioning gate's G4d call it
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "spanMeasuredEnemy",
    mod: positionAnalysis,
  },
  // GH #141 item 3a: where a burst window's evaluated span ends — the
  // producer and the gate's G4d on a KITED line (span end not printed)
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "burstEvalEndSeconds",
    mod: positionAnalysis,
  },
  // No burst-span sample on the log owner's corpse — the producer (a span's
  // last rendered second) and the positioning gate's G4e (every second a
  // line prints a distance at) call it
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "burstSpanSampledAfterDeath",
    mod: positionAnalysis,
  },
  // No burst-span sample past the round's end — the producer (a span's last
  // rendered second) and the positioning gate's G4f
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "burstSpanSampledPastRoundEnd",
    mod: positionAnalysis,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "dmgSpikeWindowsOf",
    mod: timelineHelpers,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "isOwnImmunityInterval",
    mod: enemyDefensives,
  },
  // Order statistics
  { file: `${A}/utils/stats.ts`, symbol: "toSortedFinite", mod: stats },
  { file: `${A}/utils/stats.ts`, symbol: "medianFinite", mod: stats },
  // Thresholds
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "DMG_SPIKE_THRESHOLD",
    mod: timelineHelpers,
  },
  // triage other F-O2: the benchmark bracket is a PERSONAL rating floor
  {
    file: `${A}/utils/specBaselines.ts`,
    symbol: "BASELINE_RATING_FLOOR",
    mod: specBaselines,
  },
  // GH #100: kill evidence for totems / guardians (12.x logs carry no UNIT_DIED)
  {
    file: `${A}/utils/summonLife.ts`,
    symbol: "nonPlayerUnitKill",
    mod: summonLife,
  },
  // fact6 D22: a final blow is an attacker's (a DAMAGE_SPLIT row never is)
  {
    file: `${A}/utils/killingBlow.ts`,
    symbol: "attackerBlowFor",
    mod: killingBlowMod,
  },
  {
    file: `${A}/utils/killingBlow.ts`,
    symbol: "isAttackerDamageRow",
    mod: killingBlowMod,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "CONTESTABLE_ENEMY_SUMMON_NPC_IDS",
    mod: timelineHelpers,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "opposingHitsOnUnit",
    mod: timelineHelpers,
  },
  {
    file: `${A}/utils/summonReachability.ts`,
    symbol: "summonReach",
    mod: summonReachability,
  },
  // GH #86 (2026-09-22): summon → kill lifetime on [UNIT DESTROYED]; the
  // warlock pet by function on the roster
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "summonLifetimeAtKillS",
    mod: timelineHelpers,
  },
  {
    file: `${A}/utils/warlockPet.ts`,
    symbol: "warlockPetFunction",
    mod: warlockPet,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "tremorTotemBreak",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "bindBreakToWindow",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "findBrokenCC",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "TRINKET_BREAK_TOLERANCE_MS",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/counterfactual.ts`,
    symbol: "COUNTERFACTUAL_WINDOW_S",
    mod: counterfactual,
  },
  {
    file: `${A}/utils/counterfactual.ts`,
    symbol: "DECISIVE_MARGIN_PCT",
    mod: counterfactual,
  },
  {
    file: `${A}/utils/counterfactual.ts`,
    symbol: "whitelistedIntervalsInDeathWindow",
    mod: counterfactual,
  },
  // pipeline T124: the audit's key set, asked by scan5/t124
  {
    file: `${A}/utils/counterfactual.ts`,
    symbol: "isMitigationAuditKey",
    mod: counterfactual,
  },
  {
    file: `${A}/data/mitigationComponents.ts`,
    symbol: "resolveMitigation",
    mod: mitigationComponents,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "PRE_WALL_SECONDS",
    mod: cooldowns,
  },
  // Classification and name tables
  { file: `${A}/utils/cooldowns.ts`, symbol: "specToString", mod: cooldowns },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "canHelpAnotherUnit",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdCanHelpAnotherUnit",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cooldownTalentAllyReach",
    mod: cooldowns,
  },
  // F20 D1: a save for its holder or for another unit
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdHelpsRecipient",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "ALLY_REACH_REQUIRES_PVP_TALENT",
    mod: cooldowns,
  },
  {
    file: `${A}/data/spellTargeting.ts`,
    symbol: "reachesAlly",
    mod: spellTargeting,
  },
  {
    file: `${A}/utils/allyCopyWall.ts`,
    symbol: "allyCopyRecipient",
    mod: allyCopyWall,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "kitReplacementRowIdByName",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "pairInReachAt",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "occupancyIntervalsWithin",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "healNamesOf",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/allyCopyWall.ts`,
    symbol: "allyCopyClause",
    mod: allyCopyWall,
  },
  {
    file: `${A}/utils/auraOnlyActivations.ts`,
    symbol: "auraOnlyActivations",
    mod: auraOnlyActivationsMod,
  },
  {
    file: `${A}/analysis/phraseParts.ts`,
    symbol: "NO_PRESS_SUFFIX",
    mod: phraseParts,
  },
  {
    file: `${A}/data/classSetBonuses.ts`,
    symbol: "setBonusDurationSeconds",
    mod: classSetBonuses,
  },
  {
    file: `${A}/data/classSetBonuses.ts`,
    symbol: "setBonusPerEventFor",
    mod: classSetBonuses,
  },
  {
    file: `${A}/data/classSetBonuses.ts`,
    symbol: "setBonusHeld",
    mod: classSetBonuses,
  },
  {
    file: `${A}/utils/healerOffenseAnalysis.ts`,
    symbol: "ownerCcBackSecond",
    mod: healerOffenseAnalysis,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "pairNetherWardReturns",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "netherWardNamedSpells",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "netherWardPressedSpells",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectOwnIdRowGap",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "spellReflectionNamedSpells",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectChainNamed",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectPressKeys",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REFLECT_UNSPLIT_NOTE",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/data/channeledGenerated.ts`,
    symbol: "HASTE_DURATION_SPELL_IDS",
    mod: channeledGenerated,
  },
  {
    file: `${A}/data/channeledGenerated.ts`,
    symbol: "CHANNELED_SPELL_IDS",
    mod: channeledGenerated,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "healerDeadAtExposureWindow",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "healerTargetabilityAt",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "controlLandsOnHealer",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/creatureType.ts`,
    symbol: "controlLandsOnCreatureType",
    mod: creatureType,
  },
  {
    file: `${A}/utils/creatureType.ts`,
    symbol: "playerCreatureTypeAt",
    mod: creatureType,
  },
  {
    file: `${A}/utils/exposureEnemyRef.ts`,
    symbol: "formatExposureEnemyRef",
    mod: exposureEnemyRef,
  },
  {
    file: `${A}/utils/exposureEnemyRef.ts`,
    symbol: "exposureRefCandidates",
    mod: exposureEnemyRef,
  },
  {
    file: `${A}/utils/exposureEnemyRef.ts`,
    symbol: "exposureThreatListers",
    mod: exposureEnemyRef,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "enemyThreatSources",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "enemySpecTemplateControl",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "healerInCombatFromMs",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "healerControlAtWindow",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "aimedControlsForKit",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "isTwinMissRow",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "missPressCount",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "limitedImmunitySchoolMask",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_DEF_IMMUNE_LABEL_RE_SRC",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/evasionRangedShots.ts`,
    symbol: "rangedShotOutcome",
    mod: evasionRangedShots,
  },
  {
    file: `${A}/utils/evasionRangedShots.ts`,
    symbol: "rangedShotKey",
    mod: evasionRangedShots,
  },
  {
    file: `${A}/utils/evasionRangedShots.ts`,
    symbol: "CHANNEL_REFUSAL_MS",
    mod: evasionRangedShots,
  },
  {
    file: `${A}/data/castDamageSpells.ts`,
    symbol: "RANGED_SHOT_DAMAGE_IDS",
    mod: castDamageSpells,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "firedInsideWall",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/evasionRangedShots.ts`,
    symbol: "rangedIntoEvasionClause",
    mod: evasionRangedShots,
  },
  {
    file: `${A}/utils/evasionRangedShots.ts`,
    symbol: "readRangedIntoEvasionClauses",
    mod: evasionRangedShots,
  },
  {
    file: `${A}/utils/evasionRangedShots.ts`,
    symbol: "RANGED_INTO_EVASION_WORDS",
    mod: evasionRangedShots,
  },
  {
    file: `${A}/utils/evasionRangedShots.ts`,
    symbol: "RANGED_INTO_EVASION_LEGEND",
    mod: evasionRangedShots,
  },
  {
    file: `${A}/utils/evasionRangedShots.ts`,
    symbol: "EVASION_RANGED_MIN_CASTS",
    mod: evasionRangedShots,
  },
  {
    file: `${A}/data/cloakOfShadowsLabel.ts`,
    symbol: "CLOAK_OF_SHADOWS_LABEL",
    mod: cloakOfShadowsLabel,
  },
  {
    file: `${A}/data/cloakOfShadowsLabel.ts`,
    symbol: "CLOAK_OF_SHADOWS_LABEL_RE_SRC",
    mod: cloakOfShadowsLabel,
  },
  {
    file: `${A}/utils/cloakOfShadows.ts`,
    symbol: "cloakLengthIsFirstPart",
    mod: cloakOfShadows,
  },
  {
    file: `${A}/utils/cloakOfShadows.ts`,
    symbol: "cloakAuraLoggedLate",
    mod: cloakOfShadows,
  },
  {
    file: `${A}/data/cloakOfShadowsLabel.ts`,
    symbol: "CLOAK_AURA_LOGGED_LATE_TAG",
    mod: cloakOfShadowsLabel,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "pressMatchesAuraStart",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/cloakOfShadows.ts`,
    symbol: "cloakRecapLabelOf",
    mod: cloakOfShadows,
  },
  {
    file: `${A}/utils/cloakOfShadows.ts`,
    symbol: "cloakEndedInFirstPart",
    mod: cloakOfShadows,
  },
  {
    file: `${A}/utils/cloakOfShadows.ts`,
    symbol: "isCloakOfShadowsLine",
    mod: cloakOfShadows,
  },
  {
    file: `${A}/utils/cloakOfShadows.ts`,
    symbol: "baitAndSwitchWords",
    mod: cloakOfShadows,
  },
  {
    file: `${A}/utils/cloakOfShadows.ts`,
    symbol: "schoolImmunityLegend",
    mod: cloakOfShadows,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "enemyDefDefersLabel",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_DEF_DEFERS_LABEL_RE_SRC",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "deferralWallNames",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/deferralShield.ts`,
    symbol: "timeDilationPendingAt",
    mod: deferralShield,
  },
  {
    file: `${A}/data/spellSchools.ts`,
    symbol: "immunityCoversSpell",
    mod: spellSchools,
  },
  // fact11 D20 / D32 / D21: the hand mask of a school-limited immunity, a
  // damage spell's IMMUNE cause, a hit through a wall
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "immunityStopsSpellSchool",
    mod: enemyDefensives,
  },
  // pipeline T124: a school-limited damage-reduction wall (Anti-Magic Zone)
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "drWallMissesSpellSchool",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "immunityStopsDamageSpell",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "wallStopsEveryHit",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "landedThroughWall",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "landedBeforeWallRow",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "refusedByAnotherAura",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "aurasRefusingSpellAt",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "claimLandingRow",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "isAuraLandingEvent",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "isTickStackRow",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "landedAfterWallRow",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "isGuardianRowOf",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/data/healingVerdicts.ts`,
    symbol: "healingVerdictOf",
    mod: healingVerdicts,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "resolveSummonOwner",
    mod: timelineHelpers,
  },
  {
    file: `${A}/utils/summonOwner.ts`,
    symbol: "summonOwnerById",
    mod: summonOwner,
  },
  {
    file: `${A}/utils/summonKind.ts`,
    symbol: "summonKindWord",
    mod: summonKind,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "kickSourceLabel",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "summonNameThroughOwner",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/summonKind.ts`,
    symbol: "SUMMON_KIND_RE_SRC",
    mod: summonKind,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "summonKindOf",
    mod: timelineHelpers,
  },
  {
    file: `${A}/utils/resourceAt.ts`,
    symbol: "manaReadingAt",
    mod: resourceAt,
  },
  {
    file: `${A}/utils/resourceAt.ts`,
    symbol: "manaPrice",
    mod: resourceAt,
  },
  {
    file: `${A}/utils/resourceAt.ts`,
    symbol: "unaffordableIntervals",
    mod: resourceAt,
  },
  {
    file: `${A}/utils/resourceAt.ts`,
    symbol: "affordableAt",
    mod: resourceAt,
  },
  {
    file: `${A}/utils/resourceAt.ts`,
    symbol: "affordableWithin",
    mod: resourceAt,
  },
  {
    file: `${A}/utils/resourceAt.ts`,
    symbol: "statedManaCostInRound",
    mod: resourceAt,
  },
  {
    file: `${A}/data/spellManaCost.ts`,
    symbol: "manaCostRowFor",
    mod: spellManaCost,
  },
  {
    file: `${A}/data/spellManaCost.ts`,
    symbol: "pctManaCost",
    mod: spellManaCost,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "evaluateSyncWindow",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "countsAsTeamBurst",
    mod: cooldownTiming,
  },
  // fact11 D11: a ready trinket-equivalent racial
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "trinketRacialReadyMs",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "readyTrinketRacialNameAt",
    mod: ccTrinketAnalysis,
  },
  {
    file: "packages/eval/src/quality/promptQualityCheck.ts",
    symbol: "checkPetCreditSide",
    mod: promptQualityCheck,
  },
  // fact6 D22: a single final blow is never credited to the dead unit's side
  {
    file: "packages/eval/src/quality/promptQualityCheck.ts",
    symbol: "checkKillCreditNotOwnSide",
    mod: promptQualityCheck,
  },
  {
    file: "packages/eval/src/quality/promptQualityCheck.ts",
    symbol: "checkBurstAnsweredBottomConsistency",
    mod: promptQualityCheck,
  },
  {
    file: "packages/eval/src/corpus/appCandidates.ts",
    symbol: "candidatesAsTheAppRuns",
    mod: appCandidates,
  },
  {
    file: `${A}/utils/healerOffenseAnalysis.ts`,
    symbol: "SLACK_TEAM_HP_THRESHOLD",
    mod: healerOffenseAnalysis,
  },
  {
    file: "packages/eval/src/quality/promptQualityCheck.ts",
    symbol: "checkHeaderHpPromise",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "formatKillAttemptsForContext",
    mod: killAttempts,
  },
  {
    file: "packages/eval/src/quality/promptQualityCheck.ts",
    symbol: "checkKillAttemptFraming",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "emitDmgSpikeEntries",
    mod: matchTimelineSections,
  },
  { file: `${A}/utils/cooldowns.ts`, symbol: "isHealerSpec", mod: cooldowns },
  { file: `${A}/utils/cooldowns.ts`, symbol: "isMeleeSpec", mod: cooldowns },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "canDefensiveCleanse",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelKind.ts`,
    symbol: "classifyDispel",
    mod: dispelKind,
  },
  // pipeline T118: a root freed by a freedom cast on the unit is cleansed, read by scan5/t118
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "wasFreedByTargetBoundCast",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "rootRanOutAtDrTier",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "ALLY_DISPEL_MATCH_TOLERANCE_S",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "TARGET_BOUND_MOBILITY_IDS",
    mod: ccTrinketAnalysis,
  },
  // pipeline T130: a dispel press logged while its source was unresolved
  {
    file: `${A}/utils/dispelKind.ts`,
    symbol: "dispelOfUnseenPress",
    mod: dispelKind,
  },
  // pipeline T191: a delayed repeat (re-steal) is the earlier press's
  {
    file: `${A}/utils/dispelKind.ts`,
    symbol: "dispelIsDelayedRepeat",
    mod: dispelKind,
  },
  // pipeline T215: a tick of a channel the source pressed
  {
    file: `${A}/utils/dispelKind.ts`,
    symbol: "channelPressOfTickDispel",
    mod: dispelKind,
  },
  // F20 D31: buffs one purge press removed / removes per tool
  {
    file: `${A}/context/timelineSections/healerCastGapFiller.ts`,
    symbol: "purgePressRemovals",
    mod: healerCastGapFiller,
  },
  {
    file: `${A}/context/timelineSections/healerCastGapFiller.ts`,
    symbol: "purgePressRemovalCount",
    mod: healerCastGapFiller,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "isPurgeableMagicBuff",
    mod: dispelAnalysis,
  },
  // pipeline T219: an aura row's BUFF / DEBUFF marker and its field
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "getAuraType",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "PURGE_PRESS_REMOVALS_TEXT",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/data/purgeRemovalsGenerated.ts`,
    symbol: "PURGE_REMOVALS_PER_TARGET",
    mod: purgeRemovalsGenerated,
  },
  // F20 D26: what a Grounding Totem ate
  {
    file: `${A}/utils/groundingRedirects.ts`,
    symbol: "groundingEatenRedirects",
    mod: groundingRedirects,
  },
  {
    file: `${A}/utils/groundingRedirects.ts`,
    symbol: "isGroundableMiss",
    mod: groundingRedirects,
  },
  {
    file: `${A}/utils/groundingRedirects.ts`,
    symbol: "groundingRedirectsPerControl",
    mod: groundingRedirects,
  },
  {
    file: `${A}/utils/groundingRedirects.ts`,
    symbol: "castAgainAfterGrounded",
    mod: groundingRedirects,
  },
  {
    file: `${A}/utils/groundingRedirects.ts`,
    symbol: "pressCanLandAt",
    mod: groundingRedirects,
  },
  // N3 (F11): a rider that came with its own cast; a form cooldown's press
  {
    file: `${A}/utils/dispelKind.ts`,
    symbol: "dispelCameWithOwnCast",
    mod: dispelKind,
  },
  // pipeline T119: removals this close together are one cast on [MINOR DISPELS], read by scan5/t119
  {
    file: `${A}/context/timelineSections/minorDispels.ts`,
    symbol: "MINOR_DISPEL_CAST_MERGE_S",
    mod: minorDispelsSection,
  },
  // pipeline T489 (ruling R124): how [MINOR DISPELS] says a removal came off
  // a summon, read by scan5/t489; a dispel row's effect id → its press
  {
    file: `${A}/context/timelineSections/minorDispels.ts`,
    symbol: "minorDispelOffSummon",
    mod: minorDispelsSection,
  },
  {
    file: `${A}/context/timelineSections/minorDispels.ts`,
    symbol: "DISPEL_EFFECT_PRESS_IDS",
    mod: minorDispelsSection,
  },
  // …and (user ruling 2026-12-03) which of them are printed, and the tail
  // of a line that holds a High / Critical one
  {
    file: `${A}/context/timelineSections/minorDispels.ts`,
    symbol: "summonRemovalIsPrinted",
    mod: minorDispelsSection,
  },
  {
    file: `${A}/context/timelineSections/minorDispels.ts`,
    symbol: "minorDispelLineTail",
    mod: minorDispelsSection,
  },
  // pipeline T119 (codex 85-tk-L-T119-1): the fold part a removal belongs
  // to and the events it folds, read by scan5/t119
  {
    file: `${A}/context/timelineSections/minorDispels.ts`,
    symbol: "minorDispelPartTag",
    mod: minorDispelsSection,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "reconstructDispelSummary",
    mod: dispelAnalysis,
  },
  // fact7 D18: a press on a teammate logged as the recipient's dispel
  {
    file: `${A}/utils/dispelKind.ts`,
    symbol: "dispelPressedBy",
    mod: dispelKind,
  },
  {
    file: `${A}/utils/dispelKind.ts`,
    symbol: "dispelAsPressed",
    mod: dispelKind,
  },
  {
    file: `${A}/utils/castPress.ts`,
    symbol: "isFormReshiftCast",
    mod: castPress,
  },
  {
    file: `${A}/utils/procTriggeredCast.ts`,
    symbol: "isProcOwnActivationAt",
    mod: procTriggeredCast,
  },
  {
    file: `${A}/data/crisisProcAnswers.ts`,
    symbol: "CRISIS_PROC_ANSWERS",
    mod: crisisProcAnswers,
  },
  {
    file: `${A}/data/druidForms.ts`,
    symbol: "FORM_COOLDOWN_BUFF_BY_CAST_ID",
    mod: druidForms,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkFormCooldownPressSpacing",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/dispelKind.ts`,
    symbol: "MOVEMENT_ROOT_BREAK_DISPEL_IDS",
    mod: dispelKind,
  },
  {
    file: `${A}/data/backlashCc.ts`,
    symbol: "BACKLASH_AURA_CC_TYPE",
    mod: backlashCc,
  },
  // FT F22: an enemy's backlash silence is a [SILENCE] line; a Top sources
  // list names one source + ability once
  {
    file: `${A}/data/backlashCc.ts`,
    symbol: "backlashCcTag",
    mod: backlashCc,
  },
  // T491 (R126): a dispel backlash named like its debuff is its own ability —
  // its label test and the damage-share key
  {
    file: `${A}/data/backlashCc.ts`,
    symbol: "backlashSharesDebuffName",
    mod: backlashCc,
  },
  {
    file: `${A}/utils/damagePress.ts`,
    symbol: "damageShareKey",
    mod: damagePress,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBacklashSilenceFamily",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "damageEventParts",
    mod: timelineHelpers,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "parseTopSourceEntries",
    mod: timelineHelpers,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkTopSourcesOneEntryPerAbility",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/data/dispelObservedGenerated.ts`,
    symbol: "CORPUS_OBSERVED_DISPEL_IDS",
    mod: dispelObservedGenerated,
  },
  {
    file: `${A}/compare/cellLookup.ts`,
    symbol: "REFERENCE_CELL_N_FLOOR",
    mod: cellLookup,
  },
  ...[
    "METRIC_REVISIONS",
    "incomparableMetrics",
    "metricRevisionKey",
    "countedAsNow",
  ].map((symbol) => ({
    file: `${A}/compare/metricRevisions.ts`,
    symbol,
    mod: metricRevisions,
  })),
  {
    file: `${A}/compare/verifiedComparison.ts`,
    symbol: "fmtCohortValue",
    mod: verifiedComparison,
  },
  {
    file: `${A}/utils/talents.ts`,
    symbol: "heroTreeNames",
    mod: talents,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "LEGACY_TOPIC_TYPES",
    mod: candidateFindings,
  },
  { file: `${A}/data/spellTags.ts`, symbol: "ccSpellIds", mod: spellTags },
  { file: `${A}/data/spellTags.ts`, symbol: "trinketSpellIds", mod: spellTags },
  {
    file: `${A}/data/spellEffectData.ts`,
    symbol: "getEnglishSpellName",
    mod: spellEffectData,
  },
  {
    file: `${A}/data/spellCategories.ts`,
    symbol: "isCastBlockingAuraType",
    mod: spellCategories,
  },
  {
    file: `${A}/data/spellCategories.ts`,
    symbol: "isKickSpellId",
    mod: spellCategories,
  },
  {
    file: `${A}/data/ownCooldownSilences.ts`,
    symbol: "OWN_COOLDOWN_SILENCE_IDS",
    mod: ownCooldownSilences,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "buildCannotCastIntervals",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "intervalBlocksSpell",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "healerLockIntervals",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "disarmIntervals",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "isWeaponRequiredCast",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "isSilenceOnlyAura",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "isUnsilenceableCast",
    mod: spellMechanics,
  },
  // T46: what a school lockout does and does not prevent (pacify-only)
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "isSchoolLockExemptCast",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "isSchoolLockableCast",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "lockedSchoolsText",
    mod: cannotCastIntervals,
  },
  // WP-G (FT-T07, D9): the per-application CC length under Oppressing Roar
  {
    file: `${A}/utils/ccDuration.ts`,
    symbol: "ccFullDurationForApplication",
    mod: ccDuration,
  },
  {
    file: `${A}/data/spellEffectData.ts`,
    symbol: "OPPRESSING_ROAR_LENGTHENED_MECHANICS",
    mod: spellEffectData,
  },
  {
    file: `${A}/utils/ccBreakAnalysis.ts`,
    symbol: "oppressingRoarOnAt",
    mod: ccBreakAnalysis,
  },
  {
    file: `${A}/utils/ccBreakAnalysis.ts`,
    symbol: "oppressingRoarOnAtMs",
    mod: ccBreakAnalysis,
  },
  // GH #126: Prismatic Barrier, the second landing state
  {
    file: `${A}/data/spellEffectData.ts`,
    symbol: "PRISMATIC_BARRIER_PVP_MAGIC_DURATION_MULT",
    mod: spellEffectData,
  },
  {
    file: `${A}/utils/ccBreakAnalysis.ts`,
    symbol: "prismaticBarrierOnAtMs",
    mod: ccBreakAnalysis,
  },
  {
    file: `${A}/utils/ccBreakAnalysis.ts`,
    symbol: "ccLandingStateAt",
    mod: ccBreakAnalysis,
  },
  {
    file: `${A}/utils/ccBreakAnalysis.ts`,
    symbol: "ccLandingStateAtMs",
    mod: ccBreakAnalysis,
  },
  // WP-E (FT-T03, ruling D7): troughs — the signed exception to the grid rule
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "HP_TROUGH_MIN_DROP_PTS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "hpTroughInWindow",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "roundClippedTroughSpan",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "secondsPastRoundEnd",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isTickBelowTrough",
    mod: cooldowns,
  },
  // fact7 D20 / D60: a span's first reading; the rows a percentage stands on
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "firstHpReadingInSpanPct",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/advancedActions.ts`,
    symbol: "staleMaxHpRows",
    mod: advancedActions,
  },
  {
    file: `${A}/utils/advancedActions.ts`,
    symbol: "hpReadingRows",
    mod: advancedActions,
  },
  {
    file: `${A}/utils/advancedActions.ts`,
    symbol: "hpReadingRowAt",
    mod: advancedActions,
  },
  {
    file: `${A}/utils/pvpTrinketUses.ts`,
    symbol: "trinketLockReadyAt",
    mod: pvpTrinketUsesMod,
  },
  {
    file: `${A}/utils/roundSamples.ts`,
    symbol: "healthSample",
    mod: roundSamples,
  },
  {
    file: `${A}/utils/roundSamples.ts`,
    symbol: "makeEventHealthReader",
    mod: roundSamples,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cooldownEntryExactAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cooldownPressViewAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/binarySearch.ts`,
    symbol: "firstSampleAfter",
    mod: binarySearch,
  },
  {
    file: `${A}/utils/roundSamples.ts`,
    symbol: "ownSamples",
    mod: roundSamples,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "readDefensiveAuraIntervals",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/binarySearch.ts`,
    symbol: "nearestFirstSample",
    mod: binarySearch,
  },
  {
    file: `${A}/utils/advancedActions.ts`,
    symbol: "hpReadingMaxHp",
    mod: advancedActions,
  },
  {
    file: `${A}/utils/advancedActions.ts`,
    symbol: "arenaLeaveCutIndex",
    mod: advancedActions,
  },
  {
    file: `${A}/utils/advancedActions.ts`,
    symbol: "neitherScaleHpRows",
    mod: advancedActions,
  },
  {
    file: `${A}/utils/arenaLeave.ts`,
    symbol: "arenaLeave",
    mod: arenaLeave,
  },
  {
    file: `${A}/utils/arenaLeave.ts`,
    symbol: "roundOver",
    mod: arenaLeave,
  },
  {
    file: `${A}/utils/arenaLeave.ts`,
    symbol: "combatUpToRoundOver",
    mod: arenaLeave,
  },
  {
    file: `${A}/utils/castPress.ts`,
    symbol: "pressImpactRow",
    mod: castPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "isGiftQueenMarker",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "PRESS_PROOF_AURA_IDS",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "SUMMON_BORNE_AURA_IDS",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "isCastBorneAuraAt",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "isPressVariantOf",
    mod: hiddenPress,
  },
  {
    file: `${A}/data/offGcdGenerated.ts`,
    symbol: "ON_GCD_SPELL_IDS",
    mod: offGcdGenerated,
  },
  // fact11 D2: which cast rows end a cast or a channel
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "rowIsPressEndingCast",
    mod: castCommitSpans,
  },
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "isButtonPress",
    mod: castCommitSpans,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "DR_RESET_TICK_MS",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "isDiminishedLength",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccLengthIsDrEvidence",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/outgoingCcChains.ts`,
    symbol: "analyzeOutgoingCCChains",
    mod: outgoingCcChains,
  },
  {
    file: `${A}/utils/ccBreaks.ts`,
    symbol: "analyzeCcBreaks",
    mod: ccBreaks,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "lastPeriodicTriggerEndS",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "findBrokenDisarm",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "findBrokenRoot",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "pressEndedSilence",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "INTO_DEFERRAL_TAG",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/offensiveWasteAnalysis.ts`,
    symbol: "withoutDeferralTag",
    mod: offensiveWasteAnalysis,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "PASSIVE_ABSORB_PROC_AURAS",
    mod: enemyDefensives,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "crisisHpProbeMismatch",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkStayedInHpConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "STAYED_IN_NEAR_DEATH_PCT",
    mod: positionAnalysis,
  },
  // WP-A1 (T12 ① c): `healed through` needs a unit that ended the window alive
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isSpikeHealedThrough",
    mod: cooldowns,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkHealedThroughConsistency",
    mod: promptQualityCheck,
  },
  // WP-F (FT-T07, ruling D8): effect saves are not immunities
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "effectSaves",
    mod: enemyDefensives,
  },
  {
    file: `${A}/data/spellIdLists.ts`,
    symbol: "ENEMY_PROC_SAVES",
    mod: spellIdLists,
  },
  {
    file: `${A}/data/spellIdLists.ts`,
    symbol: "procSaveLastsItsAura",
    mod: spellIdLists,
  },
  // WO3 #11 / #13 (2026-10-14): self-removals and a cleanse's dispel types
  {
    file: `${A}/data/selfRemovals.ts`,
    symbol: "SELF_REMOVAL_BY_TYPE",
    mod: selfRemovals,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "dispelTypesRemovedBy",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "enemySaveEffectNote",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "riderShieldFolds",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "RIDER_SHIELD_FOLD_LINE_RE",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "enemySaveEffectOfNote",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_SAVE_EFFECT_BY_NAME",
    mod: enemyDefensives,
  },
  // 2026-10-11 (user ruling): a pressed self defensive is labelled by what it
  // does, never `(self-save)`
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "selfDefensiveMechanism",
    mod: selfDefensiveMechanismMod,
  },
  {
    file: `${A}/data/spellIdLists.ts`,
    symbol: "ENEMY_SELF_DEFENSIVE_HAND_MECHANISMS",
    mod: spellIdLists,
  },
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "selfDefensiveLabelWords",
    mod: selfDefensiveMechanismMod,
  },
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "statesSelfDefensiveLabel",
    mod: selfDefensiveMechanismMod,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "selfSaveMechanismOfName",
    mod: enemyDefensives,
  },
  // 2026-10-11: Roar of Sacrifice's percentage — a wall's form, no wall
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "selfReductionLegend",
    mod: selfDefensiveMechanismMod,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "selfSaveReductionNames",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_PROC_SAVE_NAMES",
    mod: enemyDefensives,
  },
  // pipeline T109 (ruling R43): a self-cast redirect saves its caster only
  // through a reduction / absorb / heal — cd-hoarded crisisUnitSaved and
  // scan5/t109 read it
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "redirectSavesItsCaster",
    mod: selfDefensiveMechanismMod,
  },
  // T182 (ruling A6): a self-cast redirect that saves nobody is no answer
  // — cd-hoarded `spent`, the burst responses and a kill attempt's `popped`
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "selfCastRedirectIsNoSave",
    mod: selfDefensiveMechanismMod,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkEnemyDefSaveEffect",
    mod: promptQualityCheck,
  },
  // WP-D (FT-T07 / T15, ruling D6): an aura the log never shows end
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_DEF_TAG_RE_SRC",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "isShieldOnEnemyCdLine",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_DEF_END_NOT_LOGGED",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_DEF_END_NOT_LOGGED_SLOT_RE",
    mod: enemyDefensives,
  },
  // GH #194: a pressed channel's aura past its channel
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "channelAuraTail",
    mod: castCommitSpans,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "isChannelledPress",
    mod: timelineHelpers,
  },
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "CHANNEL_AURA_TAIL",
    mod: castCommitSpans,
  },
  // fact11 D45: the `; also on …` clause of an immunity's slot
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "enemyDefAlsoOnClause",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_DEF_ALSO_ON_RE_SRC",
    mod: enemyDefensives,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkEnemyDefEndNotLogged",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "SAVE_AURA_END_UNSEEN_IDS",
    mod: enemyDefensives,
  },
  {
    file: `${A}/data/spellIdLists.ts`,
    symbol: "ENEMY_INVISIBILITY_AURAS",
    mod: spellIdLists,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "SAVE_AURA_END_UNSEEN_NAMES",
    mod: enemyDefensives,
  },
  {
    file: `${A}/data/spellIdLists.ts`,
    symbol: "INVISIBLE_FACT_LINE_IDS",
    mod: spellIdLists,
  },
  {
    file: `${A}/data/spellIdLists.ts`,
    symbol: "isInvisibilityPress",
    mod: spellIdLists,
  },
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "INVISIBLE_LEGEND",
    mod: selfDefensiveMechanismMod,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkInvisibilityIsNoDefense",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "saveAuraCountsWhenAlreadyUp",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "holderFirstOwnActionAfterMs",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "isMeleeSwingRow",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "ledgerDefensiveEndMs",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "auraMasteryPressIsImmunityBranch",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "auraMasteryPressSwitchedToWall",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "auraMasteryPressWallStartMs",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "externalsInHandOf",
    mod: candidateFindings,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "wallStartOfRowMs",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "isAuraMasterySwitchWallEvent",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/offensiveWindows.ts`,
    symbol: "kwPressProtectionStartS",
    mod: offensiveWindows,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "withoutImmunityBranchWalls",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "isNoWallButtonOf",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "auraMasteryPressTag",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "auraMasteryKitTag",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "kitNameCarriesNoWallTag",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "kitNameWithoutNoWallTag",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "kitTextWithoutNoWallTags",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/auraMasteryBranch.ts`,
    symbol: "isNoWallPress",
    mod: auraMasteryBranch,
  },
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "immunityLegendsWithoutCarrier",
    mod: selfDefensiveMechanismMod,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "TALENT_REDUCTION_FACT_LINE_IDS",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/selfDefensiveMechanism.ts`,
    symbol: "labelLegendsWithoutCarrier",
    mod: selfDefensiveMechanismMod,
  },
  {
    file: `${A}/utils/stealthActionEnd.ts`,
    symbol: "stealthImmunityPressActionEndS",
    mod: stealthActionEnd,
  },
  {
    file: `${A}/utils/stealthActionEnd.ts`,
    symbol: "withStealthActionEnds",
    mod: stealthActionEnd,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "STEALTH_KEPT_BY_ALLOWED_PRESS_IDS",
    mod: enemyDefensives,
  },
  {
    file: `${A}/data/spellStateAttrsGenerated.ts`,
    symbol: "ALLOWED_WHILE_STEALTHED_SPELL_IDS",
    mod: spellStateAttrs,
  },
  {
    file: `${A}/utils/localizedText.ts`,
    symbol: "CJK_LEAK",
    mod: localizedText,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCjkLeak",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKillAttemptUpSinceEndLogged",
    mod: promptQualityCheck,
  },
];

// Split in two so tsc can type each literal (one 1,200-row literal hits TS2590).
const INDEX_B: PredicateRow[] = [
  // WP-C (FT-T15): a legend interpolates its predicate's constants
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "LATE_WINDOW_SECONDS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "TIMING_DAMAGE_WINDOW_S",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "TIMING_SPIKE_THRESHOLD",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "UNNECESSARY_TARGET_HP_PCT",
    mod: cooldowns,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "ROT_PRESSURE_HP_PCT",
    mod: matchTimelineSections,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "ROT_PRESSURE_MIN_DOTS",
    mod: matchTimelineSections,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "ROT_PRESSURE_MIN_SECONDS",
    mod: matchTimelineSections,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "ROT_PRESSURE_MIN_PERIODIC_SHARE",
    mod: matchTimelineSections,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "HEALING_BUCKET_S",
    mod: timelineHelpers,
  },
  // pipeline T522 / T650 (R166, R206): a last [HEALING] bucket under 1 s
  // folds; the gate reads the printed buckets with the same test
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "isFoldedHealingTail",
    mod: timelineHelpers,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkHealingShortTail",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "OWN_AURA_CLAUSE_PREFIX",
    mod: timelineHelpers,
  },
  // pipeline T121 (R46): which press gets the [HEALING] block, read by scan5/t121
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "pressGetsHealingBlock",
    mod: timelineHelpers,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "HEALING_AMPLIFIER_SPELL_IDS",
    mod: timelineHelpers,
  },
  // WP-I (FT-T16, D13 / D14): presses refused under control; the per-spell
  // landing window
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "CONTROL_REJECT_REASONS",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "ownerControlPressKit",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "ownerPressesRejectedDuring",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "formatPressedDuringNote",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "stripPressedDuringNote",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "PRESSED_DURING_NOTE_HEAD",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "PRESSED_DURING_NOTE_RE_SRC",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "PRESSED_DURING_ITEM_RE_SRC",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "SECOND_STAGE_MACRO_NOTE",
    mod: controlRejectedPresses,
  },
  {
    file: `${A}/data/secondStagePresses.ts`,
    symbol: "SECOND_STAGE_PRESSES",
    mod: secondStagePresses,
  },
  {
    file: `${A}/data/secondStagePresses.ts`,
    symbol: "secondStageCooldownNames",
    mod: secondStagePresses,
  },
  {
    file: `${A}/context/timelineSections/friendlyUtilityPress.ts`,
    symbol: "darkSimulacrumCopyCasts",
    mod: friendlyUtilityPress,
  },
  {
    file: `${A}/context/timelineSections/friendlyUtilityPress.ts`,
    symbol: "DARK_SIMULACRUM_SPEND_MS",
    mod: friendlyUtilityPress,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkPressedDuringControlNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/kitUnusedNote.ts`,
    symbol: "kitRefusedPressesOf",
    mod: kitUnusedNote,
  },
  {
    file: `${A}/context/kitUnusedNote.ts`,
    symbol: "formatKitUnusedNote",
    mod: kitUnusedNote,
  },
  {
    file: `${A}/context/kitUnusedNote.ts`,
    symbol: "KIT_UNUSED_NOTE_RE_SRC",
    mod: kitUnusedNote,
  },
  {
    file: `${A}/context/kitUnusedNote.ts`,
    symbol: "KIT_REFUSED_WHY_WORDS",
    mod: kitUnusedNote,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKitUnusedNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccLandedMatchWindowMs",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "AOE_CC_LANDING_WINDOW_S",
    mod: drAnalysis,
  },
  // WP-H (FT-T13, D10 / D11): one dampening classification; no 2v2 value before
  // the first logged stack
  {
    file: `${A}/utils/dampening.ts`,
    symbol: "dampeningRulesOf",
    mod: dampening,
  },
  {
    file: `${A}/utils/dampening.ts`,
    symbol: "getInitialDampening",
    mod: dampening,
  },
  {
    file: `${A}/utils/dampening.ts`,
    symbol: "buildDampeningEvents",
    mod: dampening,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkDampeningStartConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/dampening.ts`,
    symbol: "dampeningForThreatWeight",
    mod: dampening,
  },
  {
    file: `${A}/utils/dampening.ts`,
    symbol: "firstLoggedDampening",
    mod: dampening,
  },
  {
    file: `${A}/utils/dampening.ts`,
    symbol: "DAMPENING_DOSE_PCT",
    mod: dampening,
  },
  // WP-A2 (T12 ③ ⑤ ⑦): spike credit, the burst ledger's Target / ally lines,
  // the healer view's own damage
  {
    file: `${A}/context/peakSpikePlacement.ts`,
    symbol: "creditSpikesToWindows",
    mod: peakSpikePlacement,
  },
  {
    file: `${A}/context/peakSpikePlacement.ts`,
    symbol: "spikeWindowOverlapSeconds",
    mod: peakSpikePlacement,
  },
  {
    file: `${A}/context/peakSpikePlacement.ts`,
    symbol: "NO_CREDITED_SPIKE_CLAUSE",
    mod: peakSpikePlacement,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkOffensiveWindowSpikeCredit",
    mod: promptQualityCheck,
  },
  // Post-hoc review 45-FT-98 (2026-10-11): the round's end on the kill
  // windows, the death on every credited attempt row, the header of a window
  // opened after the round, the one-second [DMG SPIKE] bucket
  {
    file: `${A}/context/peakSpikePlacement.ts`,
    symbol: "isPointBucket",
    mod: peakSpikePlacement,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkOffensiveWindowHeaderSpan",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/offensiveWindows.ts`,
    symbol: "computeOffensiveWindows",
    mod: offensiveWindows,
  },
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "roundEndMs",
    mod: roundEnd,
  },
  // pipeline T117 (batch review 80-PIPE-96-B84): the timeline's round-end
  // cut, shared by addEntry, ownerRejectRuns and scan5/t117
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "isPastRoundEnd",
    mod: roundEnd,
  },
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "SOLO_SHUFFLE_BRACKET",
    mod: roundEnd,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKillWindowWithinRound",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "extractKillAttempts",
    mod: killAttempts,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKillAttemptBracketEnd",
    mod: promptQualityCheck,
  },
  // R08 (c): what was already up when a kill attempt began
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptAlreadyUpFact",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "KILL_ATTEMPT_IMMUNITY_ALREADY_UP_NAME",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "KILL_ATTEMPTS_ALREADY_UP_LEGEND",
    mod: killAttempts,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKillAttemptAlreadyUpStated",
    mod: promptQualityCheck,
  },
  // I10: our own Cyclone on the kill target
  {
    file: `${A}/analysis/candidates/massDispel.ts`,
    symbol: "isDamageImmuneControl",
    mod: massDispel,
  },
  {
    file: `${A}/analysis/candidates/massDispel.ts`,
    symbol: "damageImmuneControlUpAt",
    mod: massDispel,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "ownImmuneControlsOverBracket",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptBracketMeetsControl",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptOwnControlClause",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "KILL_ATTEMPT_OWN_CONTROL_LEAD",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "KILL_ATTEMPTS_OWN_CONTROL_LEGEND",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killAttemptAllImmuneClause",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "KILL_ATTEMPT_ALL_IMMUNE_TAIL",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "KILL_ATTEMPTS_ALL_IMMUNE_LEGEND",
    mod: killAttempts,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKillAttemptOwnControlClause",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "stealthSelfEndedClause",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "STEALTH_SELF_ENDED_WORDS",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "KILL_ATTEMPTS_STEALTH_SELF_ENDED_LEGEND",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "stealthOwnActionEndS",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "stealthEndedByHitInRound",
    mod: killAttempts,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKillAttemptStealthSelfEndedLegend",
    mod: promptQualityCheck,
  },
  // F17: no kill window / bracket across Spirit of Redemption form
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "isGhostAtRenderSecond",
    mod: combatStates,
  },
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "isGhostAtRenderSecondOf",
    mod: combatStates,
  },
  // T07 a2 (codex B9): a ghost end keeps its trough; the rot damage sum
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "isGhostEndWindow",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "ghostEndTroughInWindow",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "windowTroughOffGhost",
    mod: cooldowns,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "rotPressureDamageInWindow",
    mod: matchTimelineSections,
  },
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "spanHoldsGhostSecond",
    mod: combatStates,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "attemptSpanOutsideForm",
    mod: killAttempts,
  },
  // pipeline T326: the kill pick, its sums and its span end, read by fact2Scan killTargetInside and scan5 killFocusOverSpan
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killPickOf",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killClearingByMostSent",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killTeamDamageOver",
    mod: killAttempts,
  },
  {
    file: `${A}/utils/killAttempts.ts`,
    symbol: "killCreditEndMs",
    mod: killAttempts,
  },
  {
    file: "packages/eval/scripts/fact2Scan.ts",
    symbol: "insideBracketKillTop",
    mod: fact2Scan,
  },
  {
    file: "packages/eval/scripts/fact2Scan.ts",
    symbol: "killTargetReading",
    mod: fact2Scan,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkNoWindowAcrossSpiritOfRedemption",
    mod: promptQualityCheck,
  },
  // R08 (d) gap 1: no kill window across the target's own 20–99 % wall
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ownWallSpanS",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "spanHoldsOwnWallSecond",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ownWallLineNames",
    mod: enemyDefensives,
  },
  {
    file: `${A}/data/mitigationData.ts`,
    symbol: "MITIGATION_WALL_IDS",
    mod: mitigationData,
  },
  {
    file: `${A}/data/mitigationData.ts`,
    symbol: "DEFLECTION_IDS",
    mod: mitigationData,
  },
  {
    file: `${A}/utils/sanctuaryRemovals.ts`,
    symbol: "sanctuaryRemovalPairs",
    mod: sanctuaryRemovalsMod,
  },
  {
    file: `${A}/utils/petCommands.ts`,
    symbol: "petCommands",
    mod: petCommandsMod,
  },
  {
    file: `${A}/utils/castPress.ts`,
    symbol: "isNoPressRow",
    mod: castPress,
  },
  {
    file: `${A}/utils/pressRow.ts`,
    symbol: "isNoPlayerPressRow",
    mod: pressRowMod,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "CHARGE_WINDOW_STEP_S",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "saveRoleReachesAlly",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/dampening.ts`,
    symbol: "dampeningReadersAt",
    mod: dampening,
  },
  {
    file: `${A}/utils/charmedPlayer.ts`,
    symbol: "charmedAt",
    mod: charmedPlayer,
  },
  // [SHIELD ON ENEMY] (user ruling 2026-12-31)
  {
    file: `${A}/utils/charmedPlayer.ts`,
    symbol: "charmHolderAt",
    mod: charmedPlayer,
  },
  {
    file: `${A}/utils/shieldOnCharmedEnemy.ts`,
    symbol: "shieldsOnCharmedEnemies",
    mod: shieldOnCharmedEnemy,
  },
  {
    file: `${A}/utils/shieldOnCharmedEnemy.ts`,
    symbol: "isShieldSpellAura",
    mod: shieldOnCharmedEnemy,
  },
  {
    file: `${A}/context/timelineSections/shieldOnEnemy.ts`,
    symbol: "isShieldOnEnemyLine",
    mod: shieldOnEnemy,
  },
  {
    file: `${A}/context/timelineSections/shieldOnEnemy.ts`,
    symbol: "SHIELD_ON_ENEMY_LEGEND",
    mod: shieldOnEnemy,
  },
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "castsNominatingAuraByName",
    mod: castEffectAuras,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkShieldOnEnemyLines",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/warlockPet.ts`,
    symbol: "warlockPetChronology",
    mod: warlockPet,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "purgePetAbsentSpansMs",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "hiddenAuraLifeMs",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdChargesAvailableAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cooldownViewBefore",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "unitCooldownAvailableAt",
    mod: cooldowns,
  },
  {
    file: "packages/parser-compat/src/maxHpLag.ts",
    symbol: "laggingMaxHpCorrected",
    mod: maxHpLagMod,
  },
  {
    file: "packages/parser-compat/src/maxHpLag.ts",
    symbol: "loggedBetween",
    mod: maxHpLagMod,
  },
  {
    file: `${A}/utils/advancedActions.ts`,
    symbol: "amountLoggedBetween",
    mod: advancedActions,
  },
  {
    file: "packages/parser-compat/src/convert.ts",
    symbol: "correctedAdvancedSamples",
    mod: convertMod,
  },
  {
    file: `${A}/utils/dampening.ts`,
    symbol: "getDampeningPercentage",
    mod: dampening,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkNoWindowAcrossOwnWall",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "pressReadingOf",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "wallDefensiveEventsOn",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "pressRowOf",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "summonPressAnchorMs",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "isSourcelessAura",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "sourcelessPressOf",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "SOURCELESS_CAST_WINDOW_S",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "petSharesOwnersCopy",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "PET_COPY_SAME_BATCH_MS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "BURST_TARGET_DAMAGE_RE_SRC",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "BURST_ALLY_OVERLAP_LABEL",
    mod: burstLedger,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "BURST_ALLY_OVERLAP_ITEM_RE_SRC",
    mod: burstLedger,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBurstTargetDamageParts",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBurstAllyOverlap",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "healerHeldNotCountedNote",
    mod: burstLedger,
  },
  {
    file: `${A}/data/healerHeldOffensive.ts`,
    symbol: "HEALER_HELD_OFFENSIVE_SPEC",
    mod: healerHeldOffensive,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBurstSoloHealerHeldNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/healerOffenseAnalysis.ts`,
    symbol: "VULNERABLE_OWNER_DAMAGE_RE_SRC",
    mod: healerOffenseAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkVulnerableOwnerDamage",
    mod: promptQualityCheck,
  },
  // FT I12: a [CONTESTED] line states cast risk only for a control that has
  // a cast to interrupt
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "interruptibleCastOf",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/healerOffenseAnalysis.ts`,
    symbol: "contestedTradeTail",
    mod: healerOffenseAnalysis,
  },
  {
    file: `${A}/utils/healerOffenseAnalysis.ts`,
    symbol: "contestedTailFormsOfName",
    mod: healerOffenseAnalysis,
  },
  {
    file: `${A}/utils/healerOffenseAnalysis.ts`,
    symbol: "CONTESTED_LINE_RE_SRC",
    mod: healerOffenseAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkContestedCastRisk",
    mod: promptQualityCheck,
  },
  // FT R03 (reopens A17, user 2026-10-11): the ENEMY CC KIT line's
  // `(landed N×)` entries are the [CC ON TEAM] lines on its unit
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "rendersCcOnTeamLine",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "landedControlsForKit",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "parseEnemyCcKitLine",
    mod: healerExposureAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkEnemyCcKitLanded",
    mod: promptQualityCheck,
  },
  // FT-T10 readers: a lockout asked for a set of spells
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "cannotCastIntervalsForSpells",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "blockedForEverySpell",
    mod: cannotCastIntervals,
  },
  // fact7 D21 / D30: the time one button could not be pressed
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "pressBlockedIntervalsForSpells",
    mod: cannotCastIntervals,
  },
  // the backlash horror is hard CC for the castability questions (60-POSTHOC-02)
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "isHardCcAura",
    mod: cannotCastIntervals,
  },
  // a spell the unit's pet casts is asked of the pet (2026-10-11)
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "petCastSpellIdsOf",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "petCastersOf",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "isControlledPetGuid",
    mod: cannotCastIntervals,
  },
  // WP-A2 fix (review 40-FT-53 P2): the second target's share
  {
    file: `${A}/utils/burstLedger.ts`,
    symbol: "ON_TARGET_GOOD_PCT",
    mod: burstLedger,
  },
  // WP-A3 1 / 2 (T12 ⑧ i): the [BURST ANSWERED] credit rules — not after the
  // pressured unit's death; a control's target and span
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "parseBurstAnsweredLine",
    mod: burstAnswered,
  },
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "ccSpanLookup",
    mod: burstAnswered,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "aimedControlLandingAuras",
    mod: burstWindowDecisionPoints,
  },
  // advice repair 01b (C2): where one cast's landing window ends
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "aimedControlLandingEndMs",
    mod: burstWindowDecisionPoints,
  },
  // pipeline T563: the pre-opener check from the control's landing
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "aimedPreOpenerStillUp",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "CONTROL_IDS",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "AIMED_CONTROL_LANDING_LEAD_MS",
    mod: burstWindowDecisionPoints,
  },
  // pipeline T123: the credited answer's effect reached the pressured unit
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "pressEffectSpread",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "officialSelfOnlyHeal",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "ANSWER_EFFECT_LEAD_MS",
    mod: burstWindowDecisionPoints,
  },
  // FT-T12 D3: which control answers a burst — one rule for `responded` and
  // the [BURST ANSWERED] credit
  {
    file: `${A}/utils/burstHit.ts`,
    symbol: "controlTargetHitPressured",
    mod: burstHit,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBurstAnsweredBeforeDeath",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBurstAnsweredControlSpan",
    mod: promptQualityCheck,
  },
  // WP-A3 3 (T12 ②, D4): the [DMG SPIKE] list cap and the windows it dropped
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "selectPressureWindows",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "PRESSURE_WINDOWS_TOP_N",
    mod: cooldowns,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "dmgSpikeListLegend",
    mod: matchTimelineSections,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "formatDmgSpikesNotListed",
    mod: matchTimelineSections,
  },
  {
    file: `${A}/context/matchTimelineSections.ts`,
    symbol: "parseDmgSpikesNotListed",
    mod: matchTimelineSections,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkDmgSpikeListCap",
    mod: promptQualityCheck,
  },
  // fact1215 C5: what a proc-only activation went out with
  {
    file: `${A}/context/timelineSections/enemyCd.ts`,
    symbol: "procTriggerOf",
    mod: enemyCd,
  },
  {
    file: `${A}/context/timelineSections/enemyCd.ts`,
    symbol: "PROC_TRIGGER_LEAD_MS",
    mod: enemyCd,
  },
  // fact1215 R9 / R10: channels without an aura, a kick on a channelled
  // control's caster, a refused press's mechanic
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "tickEndedChannelSpans",
    mod: castCommitSpans,
  },
  // fact11 D39: a channel the game refused at its press
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "channelRefusedAtCast",
    mod: castCommitSpans,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccEndedByCasterInterrupt",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/context/controlRejectedPresses.ts`,
    symbol: "CONTROL_REJECT_MECHANIC",
    mod: controlRejectedPresses,
  },
  // fact1215 R5 / R6: which avoidance aura was up when a control hit
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccAvoidanceBuffsUpAt",
    mod: ccTrinketAnalysis,
  },
  // pipeline T128: would an avoidance aura stop a control; the healer's cover
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "avoidanceBuffCoversCc",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "healerCcCoverAt",
    mod: healerExposureAnalysis,
  },
  // fact1215 C10: a miss row that stands for a control; a warlock's purge pet
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "missReportsControl",
    mod: castMissRows,
  },
  // T448: a kick's own part refused is no failed control
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "missRowIsKickPart",
    mod: castMissRows,
  },
  // T448 (codex -1 #4): the id's own DB2 mechanic, never an inherited one
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "ownMechanicOf",
    mod: spellMechanics,
  },
  // T448 (user ruling 2026-12-02): the owner's summon's refused kick part
  {
    file: `${A}/context/timelineSections/kick.ts`,
    symbol: "ownSummonKickPartRows",
    mod: timelineKick,
  },
  {
    file: `${A}/utils/warlockPet.ts`,
    symbol: "warlockRanPurgePet",
    mod: warlockPet,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkWarlockPurgeFollowsPet",
    mod: promptQualityCheck,
  },
  // fact1215 C7: which enemy presses [ENEMY DEF] already speaks for
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "enemyDefSpeaksForPress",
    mod: enemyDefensives,
  },
  // fact1215 112-1: a recast inside the re-send gap is a new control
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "ccRecastSplitsResend",
    mod: drAnalysis,
  },
  // fact1215 R11: the silence reading of the no-aura [SILENCE] line
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "isSilenceEffectAura",
    mod: cannotCastIntervals,
  },
  // fact1215 R7: the non-wall saves that cut a kill-window span
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ownSaveSpanS",
    mod: enemyDefensives,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkNoWindowAcrossOwnSave",
    mod: promptQualityCheck,
  },
  // R50 (GitHub #223): an Anti-Magic Shell press's hold ends at its REMOVED
  {
    file: `${A}/utils/offensiveWindows.ts`,
    symbol: "kwShieldPressCloseS",
    mod: offensiveWindows,
  },
  // fact1215 R4 / C4: who broke an aura; the caster-side link aura
  {
    file: `${A}/utils/brokenRowBreaker.ts`,
    symbol: "breakerOfBrokenRow",
    mod: brokenRowBreaker,
  },
  {
    file: `${A}/utils/brokenRowBreaker.ts`,
    symbol: "breakingHitOnHolder",
    mod: brokenRowBreaker,
  },
  {
    file: `${A}/utils/brokenRowBreaker.ts`,
    symbol: "isCasterSideLinkAura",
    mod: brokenRowBreaker,
  },
  // user ruling P-FU-H23: the removal pairing has a fourth reader (cannot-cast)
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "matchPendingCcKey",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "reAppliedIsSameApplication",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "ccRecastBetween",
    mod: drAnalysis,
  },
  // Triage 2026-09-29 (missed-cleanse F-C10 / other F-O6): commitments with
  // no SPELL_CAST_START bar — the occupancy facts and the interrupted-empower
  // tag read the same spans.
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "empowerSpans",
    mod: castCommitSpans,
  },
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "channelSpans",
    mod: castCommitSpans,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "castBlockingAuraIntervals",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "silenceIntervals",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "couldReactWithin",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "couldRespondFor",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "enemySourceIds",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "actWindowFor",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/analysis/candidates/death.ts`,
    symbol: "deathSetupEvents",
    mod: deathCandidates,
  },
  {
    file: `${A}/analysis/candidates/death.ts`,
    symbol: "externalOutOfReachSpans",
    mod: deathCandidates,
  },
  {
    file: `${A}/analysis/candidates/saveReachEvidence.ts`,
    symbol: "saveReachEvidence",
    mod: saveEvidence,
  },
  {
    file: `${A}/analysis/candidates/death.ts`,
    symbol: "externalReachYd",
    mod: deathCandidates,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "freeMsWithin",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "longestFreeMsWithin",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "stunLetsPress",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "isStunDrAura",
    mod: drAnalysis,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "ownerFreeSpan",
    mod: cooldownTiming,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCdHoardedOwnerFree",
    mod: promptQualityCheck,
  },
  // pipeline T565 (GH #225 E14): the rejected presses stay inside windowS
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCdHoardedAttemptInWindow",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "namedCannotCastIntervals",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "shuffleRoundEndMs",
    mod: candidateFindings,
  },
  {
    file: `${A}/context/observedConsequences.ts`,
    symbol: "mateHitDuringCc",
    mod: observedConsequences,
  },
  {
    file: `${A}/context/observedConsequences.ts`,
    symbol: "mateHpAcross",
    mod: observedConsequences,
  },
  {
    file: `${A}/context/observedConsequences.ts`,
    symbol: "CONSEQ_DROP_MIN_PCT",
    mod: observedConsequences,
  },
  {
    file: `${A}/utils/charmedPlayer.ts`,
    symbol: "isControlledPlayerFlags",
    mod: charmedPlayer,
  },
  {
    file: `${A}/utils/charmedPlayer.ts`,
    symbol: "charmedSpans",
    mod: charmedPlayer,
  },
  {
    file: `${A}/utils/charmedPlayer.ts`,
    symbol: "charmedThrough",
    mod: charmedPlayer,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "canRemoveFrom",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "canOffensivePurge",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "scopedPurgeToolsOf",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "scopedToolRemoves",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "isMagicPurgeTarget",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "missedPurgesFor",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/data/scopedPurges.ts`,
    symbol: "SHATTERING_THROW_REMOVES",
    mod: scopedPurges,
  },
  {
    file: `${A}/data/scopedPurges.ts`,
    symbol: "SHIV_REMOVES",
    mod: scopedPurges,
  },
  {
    file: `${A}/analysis/crisisDecisionPoints.ts`,
    symbol: "schoolShareCoveredBy",
    mod: crisisDecisionPoints,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "coversCrisisSchool",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "saveCoversPressureOn",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "saveSchoolMask",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "SCHOOL_SAVE_MIN_SHARE",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "controlLandedResponses",
    mod: burstWindowDecisionPoints,
  },
  // T256 (ruling R109): the instant a landed control's membership is
  // decided at, and the response span
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "landedControlMemberAtMs",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "burstResponseSpanMs",
    mod: burstWindowDecisionPoints,
  },
  // T431 (GH #252 A1): the round's end the response span stops at
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "roundDamageEndMs",
    mod: roundEnd,
  },
  // T258 (ruling R112): Anti-Magic Shell as a burst answer
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "ANTI_MAGIC_SHELL_ANSWER_IDS",
    mod: burstWindowDecisionPoints,
  },
  // T183 (ruling R73): the span a burst window's pressured trough is read
  // over past its horizon, and the suffix that states it
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "burstTroughReadEnd",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "burstTroughReadSuffix",
    mod: burstAnswered,
  },
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "BURST_TROUGH_READ_SUFFIX_RE_SRC",
    mod: burstAnswered,
  },
  // T180 (rulings R65 / R68): a response that went elsewhere — one
  // predicate for slow-defensive-response's `responded` and the [BURST
  // ANSWERED] credit line
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "pressWentElsewhere",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "GROUND_CONTROL_FUSE_MS",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "burstExtrasLabel",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "pvpTrinketRemainingSecondsAt",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/trinketType.ts`,
    symbol: "hasPressablePvpTrinket",
    mod: trinketTypeMod,
  },
  {
    file: `${A}/utils/trinketType.ts`,
    symbol: "medallionPressedInRound",
    mod: trinketTypeMod,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "racialTrinketLockUntilSeconds",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "detectTrinketType",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/data/racialAbilities.ts`,
    symbol: "racialTrinketLockoutMs",
    mod: racialAbilities,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "drCategoryKnown",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "SELF_DR_SPELL_IDS",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "hasNoDrFamily",
    mod: drAnalysis,
  },
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "isNamedDrCategory",
    mod: drAnalysis,
  },
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "effectAurasOfCast",
    mod: castEffectAuras,
  },
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "triggeredEffectAurasOfCast",
    mod: castEffectAuras,
  },
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "castKeyOfAura",
    mod: castEffectAuras,
  },
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "castsOwningEffectAura",
    mod: castEffectAuras,
  },
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "ownEffectAurasOfCast",
    mod: castEffectAuras,
  },
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "ownEffectAurasKeyedBy",
    mod: castEffectAuras,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "offensiveCdOfAura",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ownPressedShieldSpansMs",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "allyShieldCarrierSpansMs",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "isStolenAuraAcquisition",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "STOLEN_AURA_PAIR_MS",
    mod: enemyDefensives,
  },
  {
    file: `${A}/data/ownShieldLinks.ts`,
    symbol: "ownShieldPressCastIds",
    mod: ownShieldLinks,
  },
  {
    file: `${A}/data/ownShieldLinks.ts`,
    symbol: "OWN_SHIELD_RULING_FAMILY_IDS",
    mod: ownShieldLinks,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "isControlCast",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "castControlsIn",
    mod: castMissRows,
  },
  // fact6 F20 D19 / D20: a control the game never puts on a player
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "controlReachesPlayers",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "NO_PLAYER_CONTROL_IDS",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/killWindowFacts.ts`,
    symbol: "teamDamageTotalClause",
    mod: killWindowFactsMod,
  },
  {
    file: `${A}/utils/killWindowFacts.ts`,
    symbol: "teamBurstClause",
    mod: killWindowFactsMod,
  },
  {
    file: `${A}/utils/offensiveWindows.ts`,
    symbol: "computeBurstSubWindows",
    mod: offensiveWindows,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "blockedSecondsText",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "spendsSharedChargeOf",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "lockCastsOf",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "cdNeverSpent",
    mod: cooldowns,
  },
  {
    file: `${A}/data/sharedChargeGenerated.ts`,
    symbol: "SHARED_CHARGE_CATEGORY",
    mod: sharedChargeGenerated,
  },
  // X1: one cd-waste row per cooldown — the never-spent buttons of one
  // charge pool in one row; the gate asks the rows the producer's relation.
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "sharesChargePool",
    mod: cooldowns,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "cdWasteSpellFact",
    mod: candidateFindings,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "cdWasteSpellNames",
    mod: candidateFindings,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCdWasteSharedCooldown",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/spellRange.ts`,
    symbol: "zoneExternalRadiusYd",
    mod: spellRange,
  },
  {
    file: `${A}/utils/spellRange.ts`,
    symbol: "spellReachToAccuse",
    mod: spellRange,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "cdOutOfRangeReachYards",
    mod: positionAnalysis,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "beyondReachThroughout",
    mod: positionAnalysis,
  },
  {
    file: `${A}/data/summonGenerated.ts`,
    symbol: "SUMMON_SPELL_IDS",
    mod: summonGenerated,
  },
  {
    file: `${A}/data/spellTags.ts`,
    symbol: "officialSilenceIds",
    mod: spellTags,
  },
  {
    file: `${A}/analysis/findingCategories.ts`,
    symbol: "FINDING_CATEGORIES",
    mod: findingCategories,
  },
  {
    file: `${A}/analysis/findingCategories.ts`,
    symbol: "normalizeFindingCategory",
    mod: findingCategories,
  },
  {
    file: `${A}/utils/dpsMetrics.ts`,
    symbol: "isBurstConverted",
    mod: dpsMetrics,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "dispelBacklashAuraId",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/analysis/candidates/backlashDispel.ts`,
    symbol: "backlashDispelDecisionPoints",
    mod: backlashDispel,
  },
  {
    file: `${A}/analysis/candidates/backlashDispel.ts`,
    symbol: "isAccusableBacklashDispel",
    mod: backlashDispel,
  },
  {
    file: `${A}/analysis/candidates/backlashDispel.ts`,
    symbol: "isWorthWindow",
    mod: backlashDispel,
  },
  {
    file: `${A}/analysis/candidates/backlashDispel.ts`,
    symbol: "isImmuneWindow",
    mod: backlashDispel,
  },
  {
    file: `${A}/data/backlashDispelPrior.ts`,
    symbol: "lookupBacklashPrior",
    mod: backlashDispelPrior,
  },
  {
    file: `${A}/data/backlashDispelPrior.ts`,
    symbol: "lookupBacklashWorth",
    mod: backlashDispelPrior,
  },
  {
    file: `${A}/data/backlashDispelPrior.ts`,
    symbol: "backlashImmunityIds",
    mod: backlashDispelPrior,
  },
  {
    file: `${A}/analysis/candidates/kickPriority.ts`,
    symbol: "kickPriorityDecisionPoints",
    mod: kickPriority,
  },
  {
    file: `${A}/analysis/candidates/kickPriority.ts`,
    symbol: "isOwnerMissedKick",
    mod: kickPriority,
  },
  {
    file: `${A}/analysis/candidates/kickPriority.ts`,
    symbol: "KICK_PRIORITY_TARGET_HP_PCT",
    mod: kickPriority,
  },
  {
    file: `${A}/analysis/candidates/kickPriority.ts`,
    symbol: "KICK_MELEE_REACH_YD",
    mod: kickPriority,
  },
  {
    file: `${A}/data/kickPriorityPrior.ts`,
    symbol: "lookupKickPriorityPrior",
    mod: kickPriorityPrior,
  },
  {
    file: `${A}/data/spellReach.ts`,
    symbol: "spellRangeYards",
    mod: spellReach,
  },
  {
    file: `${A}/utils/spellRange.ts`,
    symbol: "spellRangeForCaster",
    mod: spellRange,
  },
  {
    file: `${A}/utils/spellRange.ts`,
    symbol: "healerReachYards",
    mod: spellRange,
  },
  {
    file: `${A}/utils/spellRange.ts`,
    symbol: "healerReachToAccuse",
    mod: spellRange,
  },
  {
    file: `${A}/utils/spellRange.ts`,
    symbol: "ccThreatRadiusYards",
    mod: spellRange,
  },
  {
    file: `${A}/utils/spellRange.ts`,
    symbol: "placingPressesOf",
    mod: spellRange,
  },
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "placingPressReadyAt",
    mod: healerExposureAnalysis,
  },
  {
    file: `${A}/data/kickPriorityHealSpells.ts`,
    symbol: "hardcastHealSpell",
    mod: kickPriorityHealSpells,
  },
  {
    file: `${A}/utils/enemyInterrupts.ts`,
    symbol: "interruptForUnit",
    mod: enemyInterrupts,
  },
  {
    file: `${A}/utils/enemyInterrupts.ts`,
    symbol: "interruptPressCooldownSeconds",
    mod: enemyInterrupts,
  },
  {
    file: `${A}/data/talentScriptedCooldowns.ts`,
    symbol: "ON_INTERRUPT_COOLDOWN_REDUCTIONS",
    mod: talentScriptedCooldowns,
  },
  {
    file: `${A}/data/talentScriptedCooldowns.ts`,
    symbol: "eventTriggerTimesMs",
    mod: talentScriptedCooldowns,
  },
  // Storm Conduit by log date (user ruling 2026-10-11): how much one trigger
  // gives back, and the one comparison of a log timestamp with a dated change
  {
    file: `${A}/data/talentScriptedCooldowns.ts`,
    symbol: "eventReductionSecondsAt",
    mod: talentScriptedCooldowns,
  },
  {
    file: `${A}/data/talentScriptedCooldowns.ts`,
    symbol: "landedHitRows",
    mod: talentScriptedCooldowns,
  },
  {
    file: `${A}/utils/hardCastOutcome.ts`,
    symbol: "hardCastLandedImpacts",
    mod: hardCastOutcome,
  },

  {
    file: `${A}/data/talentScriptedCooldowns.ts`,
    symbol: "ownAuraStacksLostTimesMs",
    mod: talentScriptedCooldowns,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "unitCooldownLedger",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/logEra.ts`,
    symbol: "logIsFrom",
    mod: logEra,
  },
  // … and what a dated number is at a timestamp — the reading both halves of
  // that hotfix share (the cooldown give-back, the lockout multiplier)
  {
    file: `${A}/utils/logEra.ts`,
    symbol: "logDatedNumberAt",
    mod: logEra,
  },
  // fact11 (user 2026-11-05): any dated reading, and its two first users
  // (whether an aura stands for a press; whether a variant shares a cooldown)
  {
    file: `${A}/utils/logEra.ts`,
    symbol: "logDatedAt",
    mod: logEra,
  },
  // T90: the instant a dated rule is asked with — a parsed timestamp plus
  // its match's clock offset (parser `statedStartTime`)
  {
    file: `${A}/utils/logEra.ts`,
    symbol: "logInstantOf",
    mod: logEra,
  },
  {
    file: `${A}/utils/auraActivationEra.ts`,
    symbol: "auraStandsForPressAt",
    mod: auraActivationEra,
  },
  {
    file: `${A}/utils/overrideVariantEra.ts`,
    symbol: "variantSharesCooldownAt",
    mod: overrideVariantEra,
  },
  {
    file: `${A}/utils/overrideVariantEra.ts`,
    symbol: "offensiveCooldownIdAt",
    mod: overrideVariantEra,
  },
  {
    file: `${A}/utils/ownShieldAbsorb.ts`,
    symbol: "ownShieldAbsorbedIn",
    mod: ownShieldAbsorb,
  },
  {
    file: `${A}/utils/defensiveLifecycle.ts`,
    symbol: "ownPressedShieldRunSpansMs",
    mod: defensiveLifecycle,
  },
  {
    file: `${A}/utils/ownShieldAbsorb.ts`,
    symbol: "OWN_SHIELD_MIN_ABSORBED",
    mod: ownShieldAbsorb,
  },
  {
    file: `${A}/utils/ownShieldAbsorb.ts`,
    symbol: "ownShieldAbsorbedText",
    mod: ownShieldAbsorb,
  },
  {
    file: `${A}/utils/kickLockout.ts`,
    symbol: "kickLockoutSecondsFor",
    mod: kickLockout,
  },
  {
    file: `${A}/utils/kickLockout.ts`,
    symbol: "kickTextLockEndMs",
    mod: kickLockout,
  },
  {
    file: `${A}/analysis/kickPressure.ts`,
    symbol: "kickPressureSpanMs",
    mod: kickPressure,
  },
  {
    file: `${A}/utils/kickLockout.ts`,
    symbol: "kickLockoutVictimMultiplierAt",
    mod: kickLockout,
  },
  {
    file: `${A}/utils/enemyInterrupts.ts`,
    symbol: "kickCastSpellId",
    mod: enemyInterrupts,
  },
  {
    file: `${A}/utils/offensiveAuraOccurrences.ts`,
    symbol: "auraOffensiveOccurrences",
    mod: offensiveAuraOccurrences,
  },
  {
    file: `${A}/utils/enemyInterrupts.ts`,
    symbol: "computeEnemyInterruptAvailability",
    mod: enemyInterrupts,
  },
  {
    file: `${A}/utils/enemyInterrupts.ts`,
    symbol: "interruptCasterAt",
    mod: enemyInterrupts,
  },
  {
    file: `${A}/utils/castStopEvidence.ts`,
    symbol: "gripsOn",
    mod: castStopEvidence,
  },
  {
    file: `${A}/utils/castStopEvidence.ts`,
    symbol: "anyForcedStopMs",
    mod: castStopEvidence,
  },
  {
    file: `${A}/utils/cannotCastIntervals.ts`,
    symbol: "blocksAsControlOrSilence",
    mod: cannotCastIntervals,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "POST_KICK_KICKED_AGAIN_HEAD",
    mod: candidateFindings,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "POST_KICK_LATER_LOCK_HEAD",
    mod: candidateFindings,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "POST_KICK_EARLIER_LOCK_HEAD",
    mod: candidateFindings,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "POST_KICK_NOT_STOPPED_HEAD",
    mod: candidateFindings,
  },
  {
    file: `${A}/analysis/crisisDecisionPoints.ts`,
    symbol: "CRISIS_DIRECT_SELF_HEALS",
    mod: crisisDecisionPoints,
  },
  {
    file: `${A}/analysis/crisisDecisionPoints.ts`,
    symbol: "crisisDecisionPoints",
    mod: crisisDecisionPoints,
  },
  {
    file: `${A}/analysis/crisisDecisionPoints.ts`,
    symbol: "CRISIS_HP_PCT",
    mod: crisisDecisionPoints,
  },
  {
    file: `${A}/data/behaviorPrior.ts`,
    symbol: "lookupBehaviorPrior",
    mod: behaviorPrior,
  },
  {
    file: `${A}/data/behaviorPrior.ts`,
    symbol: "BEHAVIOR_PRIOR_N_FLOOR",
    mod: behaviorPrior,
  },
  {
    file: `${A}/data/syncWindowPrior.ts`,
    symbol: "lookupSyncWindowPrior",
    mod: syncWindowPrior,
  },
  {
    file: `${A}/data/abilityProfile.ts`,
    symbol: "isKillWindowMajorDefensive",
    mod: abilityProfileMod,
  },
  {
    file: `${A}/data/abilityProfile.ts`,
    symbol: "isMajorDefenseUp",
    mod: abilityProfileMod,
  },
  {
    file: `${A}/utils/kwAuraReadPresses.ts`,
    symbol: "kwAuraReadPressesS",
    mod: kwAuraReadPresses,
  },
  {
    file: `${A}/utils/kwAuraReadPresses.ts`,
    symbol: "kwAuraReadUnpressedInHand",
    mod: kwAuraReadPresses,
  },
  {
    file: `${A}/data/abilityProfile.ts`,
    symbol: "isNotMajorDefensive",
    mod: abilityProfileMod,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "findCheaperDefensiveAlternatives",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/positionAnalysis.ts`,
    symbol: "computeOwnerPositionEvents",
    mod: positionAnalysis,
  },
  {
    file: `${A}/data/abilityProfile.ts`,
    symbol: "HEAL_NOT_MAJOR_DEFENSIVE_IDS",
    mod: abilityProfileMod,
  },
  {
    file: `${A}/data/abilityProfile.ts`,
    symbol: "MOBILITY_NOT_MAJOR_DEFENSIVE_IDS",
    mod: abilityProfileMod,
  },
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "ENEMY_DEF_DEFLECTS_WORDS",
    mod: enemyDefensives,
  },
  {
    file: `${A}/data/abilityProfile.ts`,
    symbol: "KW_NOT_UP_AS_DEFENSE_IDS",
    mod: abilityProfileMod,
  },
  {
    file: `${A}/utils/killWindowFacts.ts`,
    symbol: "createKillWindowFactsComputer",
    mod: killWindowFactsMod,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "burstWindowDecisionPoints",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/data/burstWindowPrior.ts`,
    symbol: "lookupBurstWindowPrior",
    mod: burstWindowPrior,
  },
  {
    file: `${A}/data/burstWindowPrior.ts`,
    symbol: "BURST_WINDOW_PRIOR_N_FLOOR",
    mod: burstWindowPrior,
  },
  {
    file: `${A}/analysis/crisisDecisionPoints.ts`,
    symbol: "kitedAway",
    mod: crisisDecisionPoints,
  },
  {
    file: `${A}/analysis/crisisDecisionPoints.ts`,
    symbol: "KITE_GAIN_YARDS",
    mod: crisisDecisionPoints,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "SOLO_WINDOW_MIN_WEIGHT",
    mod: enemyCDs,
  },
  {
    file: `${A}/analysis/candidates/burstWindowResponse.ts`,
    symbol: "burstWindowResponseEvents",
    mod: burstWindowResponse,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "isBurstWindowOffensiveCd",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/utils/spellDanger.ts`,
    symbol: "OFFENSIVE_PRESS_FACT_IDS",
    mod: spellDanger,
  },
  {
    file: `${A}/data/enemyHealCds.ts`,
    symbol: "isOffensivePressFactFor",
    mod: enemyHealCds,
  },
  {
    file: `${A}/utils/offensiveAuraOccurrences.ts`,
    symbol: "OFFENSIVE_FORM_FACT_AURAS",
    mod: offensiveAuraOccurrences,
  },
  {
    file: `${A}/utils/offensiveAuraOccurrences.ts`,
    symbol: "ownedEffectLivesOf",
    mod: offensiveAuraOccurrences,
  },
  {
    file: `${A}/context/timelineSections/friendlyCheatDeath.ts`,
    symbol: "emitFriendlyFormEntries",
    mod: friendlyCheatDeath,
  },
  // pipeline T482: which friendly heal procs print a (heal proc) line
  {
    file: `${A}/context/timelineSections/friendlyCheatDeath.ts`,
    symbol: "HEAL_PROC_NAMES",
    mod: friendlyCheatDeath,
  },
  {
    file: `${A}/utils/spellDanger.ts`,
    symbol: "OFFENSIVE_CD_SPELL_IDS",
    mod: spellDanger,
  },
  {
    file: `${A}/utils/spellDanger.ts`,
    symbol: "offensiveEffectCdId",
    mod: spellDanger,
  },
  {
    file: `${A}/data/overrideVariantsGenerated.ts`,
    symbol: "OVERRIDE_VARIANTS_GENERATED",
    mod: overrideVariantsGenerated,
  },
  {
    file: `${A}/data/talentReplaceVariants.ts`,
    symbol: "TALENT_REPLACE_VARIANT_IDS",
    mod: talentReplaceVariants,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "BURST_LEAD_CD_EXCLUDED_IDS",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/analysis/crisisDecisionPoints.ts`,
    symbol: "CRISIS_HP_PCT_RENDERED",
    mod: crisisDecisionPoints,
  },
  {
    file: `${A}/data/burstWindowPrior.ts`,
    symbol: "burstRefClearsMinContrast",
    mod: burstWindowPrior,
  },
  {
    file: `${A}/data/burstWindowPrior.ts`,
    symbol: "BURST_REF_MIN_CONTRAST_PP",
    mod: burstWindowPrior,
  },
  {
    file: `${A}/analysis/burstWindowDecisionPoints.ts`,
    symbol: "BURST_TRIAGE_MIN_HP_DROP_PP",
    mod: burstWindowDecisionPoints,
  },
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "formatBurstAnsweredLines",
    mod: burstAnswered,
  },
  // T257 (ruling R110): the fallback credit of a window only a teammate's
  // team-heal wall answers
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "teamHealWallCredit",
    mod: burstAnswered,
  },
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "BURST_ANSWERED_CAP",
    mod: burstAnswered,
  },
  {
    file: `${A}/context/burstAnswered.ts`,
    symbol: "BURST_ANSWERED_MAX_HP_PCT",
    mod: burstAnswered,
  },
  // Healer save-cooldown roster (2026-09-04, GH #63)
  {
    file: `${A}/data/healerSaveCd.ts`,
    symbol: "healerSaveCdRoster",
    mod: healerSaveCd,
  },
  // [CD PRIOR] cohort context fact (2026-09-04, GH #54 (f))
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "isSpendableDefensiveCd",
    mod: cooldownTiming,
  },
  {
    file: `${A}/data/cdTriggerPrior.ts`,
    symbol: "lookupCdTriggerPrior",
    mod: cdTriggerPriorData,
  },
  {
    file: `${A}/data/cdTriggerPrior.ts`,
    symbol: "CD_TRIGGER_PRIOR_N_FLOOR",
    mod: cdTriggerPriorData,
  },
  {
    file: `${A}/analysis/cdTriggerPrior.ts`,
    symbol: "cdTriggerObservations",
    mod: cdTriggerPrior,
  },
  {
    file: `${A}/analysis/cdTriggerPrior.ts`,
    symbol: "cdPriorHoldEpisodes",
    mod: cdTriggerPrior,
  },
  {
    file: `${A}/analysis/cdTriggerPrior.ts`,
    symbol: "lowestFriendlyGridHp",
    mod: cdTriggerPrior,
  },
  {
    file: `${A}/analysis/cdTriggerPrior.ts`,
    symbol: "CD_PRIOR_MIN_PERSIST_S",
    mod: cdTriggerPrior,
  },
  {
    file: `${A}/context/cdPrior.ts`,
    symbol: "formatCdPriorLines",
    mod: cdPrior,
  },
  {
    file: `${A}/context/cdPrior.ts`,
    symbol: "CD_PRIOR_CAP",
    mod: cdPrior,
  },
  // GH #95 (2026-09-17): stacked defensives
  // BACKLOG #43 (2026-09-17): burst window predicate
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "isEnemyCdWindowSpell",
    mod: enemyCDs,
  },
  {
    file: `${A}/utils/enemyCDs.ts`,
    symbol: "ENEMY_CD_MAX_SECONDS",
    mod: enemyCDs,
  },
  {
    file: `${A}/analysis/stackedDefensives.ts`,
    symbol: "stackedDefensivePairs",
    mod: stackedDefensives,
  },
  {
    file: `${A}/analysis/stackedDefensives.ts`,
    symbol: "majorWallIntervals",
    mod: stackedDefensives,
  },
  {
    file: `${A}/analysis/stackedDefensives.ts`,
    symbol: "stackedWallIntervals",
    mod: stackedDefensives,
  },
  {
    file: `${A}/analysis/stackedDefensives.ts`,
    symbol: "rowOnlyHeldBetween",
    mod: stackedDefensives,
  },
  {
    file: `${A}/context/stackedDefensives.ts`,
    symbol: "formatStackedDefensiveLines",
    mod: stackedDefensivesContext,
  },
  {
    file: `${A}/context/stackedDefensives.ts`,
    symbol: "STACKED_DEFENSIVES_CAP",
    mod: stackedDefensivesContext,
  },
  // Formatting and notation
  {
    file: `${A}/compare/claimChecker.ts`,
    symbol: "PLACEHOLDER",
    mod: claimChecker,
  },
  {
    file: `${A}/analysis/auditFindings.ts`,
    symbol: "BRACKET_TERM",
    mod: auditFindings,
  },
  {
    file: `${A}/compare/buildExemplarLedPrompt.ts`,
    symbol: "COMPARE_PROMPT_VERSION",
    mod: buildExemplarLedPrompt,
  },
  {
    file: `${A}/analysis/factFormat.ts`,
    symbol: "fmtFactNum",
    mod: factFormat,
  },
  {
    file: `${A}/analysis/factFormat.ts`,
    symbol: "serializeFactsBlock",
    mod: factFormat,
  },
  // Moment snapshot (deep dive, SDD 2026-08-05 Task 1/2/3)
  {
    file: `${A}/utils/auraIntervals.ts`,
    symbol: "buildAuraIntervals",
    mod: auraIntervals,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "dropAuraRebroadcasts",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "auraRebroadcastGapMs",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "withReapplicationRefreshes",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "castBacksReapplication",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "REAPPLYING_CAST_IDS_BY_AURA",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "EXPIRY_REAPPLYING_AURAS",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "EXPIRY_REAPPLY_TOLERANCE_MS",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "restatedRemovalReading",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/utils/auraRebroadcast.ts`,
    symbol: "supersededAuraBreaks",
    mod: auraRebroadcast,
  },
  {
    file: `${A}/data/castEffectAuras.ts`,
    symbol: "sourcePressedAuraNear",
    mod: castEffectAuras,
  },
  {
    file: `${A}/utils/auraIntervals.ts`,
    symbol: "tickingRestatement",
    mod: auraIntervals,
  },
  {
    file: `${A}/utils/auraIntervals.ts`,
    symbol: "appliedRestatesRun",
    mod: auraIntervals,
  },
  {
    file: `${A}/utils/auraIntervals.ts`,
    symbol: "grantedBudgetRestatement",
    mod: auraIntervals,
  },
  {
    file: `${A}/utils/auraIntervals.ts`,
    symbol: "chargelessRestatementReader",
    mod: auraIntervals,
  },
  {
    file: `${A}/utils/buffDuration.ts`,
    symbol: "ownAuraRuns",
    mod: buffDuration,
  },
  {
    file: `${A}/utils/buffDuration.ts`,
    symbol: "ownAuraRunAt",
    mod: buffDuration,
  },
  {
    file: `${A}/utils/auraEndCause.ts`,
    symbol: "auraEndFromLog",
    mod: auraEndCause,
  },
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "extractSpiritOfRedemptionIntervals",
    mod: combatStates,
  },
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "SPIRIT_OF_REDEMPTION_AURA_IDS",
    mod: combatStates,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccLoggedEnd",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "auraBreakAtRemoval",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "formatCcLoggedEnd",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CC_LOGGED_END_NOTE_RE_SRC",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccEndedByOwnPress",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "renderedCcDuration",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "renderedCcSpan",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "renderedCcSpanSeconds",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CC_STILL_ON_AT_ROUND_END",
    mod: ccTrinketAnalysis,
  },
  // N4 (2026-10-11) — how the prompt states the END or LENGTH of an aura /
  // control. F02a: Touch of Karma's `[BUFF FADED]` reads the absorb's own
  // aura, not the 10 s marker.
  {
    file: `${A}/utils/karmaFeed.ts`,
    symbol: "TOUCH_OF_KARMA_ABSORB_ID",
    mod: karmaFeed,
  },
  // pipeline T562: when a Touch of Karma went up — the fed-by cut
  {
    file: `${A}/utils/karmaFeed.ts`,
    symbol: "karmaUpMs",
    mod: karmaFeed,
  },
  // F02b: the label of an aura the round's end cut, and the gate that holds
  // aura ends and control lengths to the round. Ruling 2026-10-11: the label
  // is `[ENEMY DEF]`'s alone — a buff the round ended on has no
  // `[BUFF FADED]` / `[ENEMY BUFF END]` line, and the gate fails one that
  // carries it.
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "AURA_STILL_UP_AT_ROUND_END",
    mod: roundEnd,
  },
  // T555 (GH #268 G3): a `[RES]` `cc:` entry of a control the round ended
  // on says so, not the seconds to the cut
  {
    file: `${A}/context/resLedgerPrune.ts`,
    symbol: "resCcRemainingOf",
    mod: resLedgerPrune,
  },
  // 2026-10-11: one round end for every line that says "the round ended"
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "ROUND_ENDED_WORDS",
    mod: roundEnd,
  },
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "roundEndLegend",
    mod: roundEnd,
  },
  {
    file: `${A}/utils/roundEnd.ts`,
    symbol: "statesRoundEnd",
    mod: roundEnd,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkAuraEndWithinRound",
    mod: promptQualityCheck,
  },
  // GH #173.3: the channel press's "interrupted" and its fade's cause
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "channelWasInterrupted",
    mod: timelineHelpers,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkChannelInterruptedFadeExpired",
    mod: promptQualityCheck,
  },
  // pipeline T103: the [BUFF FADED] early-end tolerance and the haste-run
  // lengths, read by scan5/t18 and scan5/t103
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "BUFF_FADE_EARLY_TOLERANCE_S",
    mod: timelineHelpers,
  },
  // pipeline T192: the press that ends a stealth, and its window
  {
    file: `${A}/utils/stealthActionEnd.ts`,
    symbol: "stealthOpenerAtRemoval",
    mod: stealthActionEnd,
  },
  {
    file: `${A}/utils/stealthActionEnd.ts`,
    symbol: "STEALTH_OPENER_CAST_MS",
    mod: stealthActionEnd,
  },
  {
    file: `${A}/context/timelineHelpers.ts`,
    symbol: "runsWithHaste",
    mod: timelineHelpers,
  },
  // a missed-purge window ends at the round's end: the one text for its
  // length, that text read back, and the gate that holds it to the round
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "unpurgedForText",
    mod: dispelAnalysis,
  },
  {
    file: `${A}/utils/dispelAnalysis.ts`,
    symbol: "UNPURGED_FOR_RE_SRC",
    mod: dispelAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkUnpurgedWithinRound",
    mod: promptQualityCheck,
  },
  // F06a: a missed-sync-window row's lock length through the control lines'
  // formatter, cut at the round's end; the gate pairs it with its line.
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncLockLengthFacts",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "SYNC_LOCK_ENDED_BY_ROUND_END",
    mod: cooldownTiming,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkSyncWindowLockLength",
    mod: promptQualityCheck,
  },
  // L04 (b): each `readyCds` entry of a missed-sync-window row says whose
  // cooldown it is; the gate reads the entry back and asks the loadout.
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncReadyCdEntry",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "parseSyncReadyCdEntry",
    mod: cooldownTiming,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkSyncWindowReadyCdHolders",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncSetupBy",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "lockChainName",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "SYNC_ENTER_LEAD_S",
    mod: cooldownTiming,
  },
  // L04 (c): in Solo Shuffle a row reaches the owner's menu only when part
  // of it is the owner's; the gate asks the row the producer's two questions.
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncRowNarrowedToOwnerPart",
    mod: cooldownTiming,
  },
  {
    file: `${A}/analysis/candidates/cooldownTiming.ts`,
    symbol: "syncRowHasOwnerPart",
    mod: cooldownTiming,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkSyncWindowOwnerPart",
    mod: promptQualityCheck,
  },
  // F06b / F08: a control gone in under half a second with no cause in the
  // log; a damage break's `endedBy` names the breaking hit as that.
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccUnloggedEarlyEnd",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CC_END_CAUSE_NOT_LOGGED",
    mod: ccTrinketAnalysis,
  },
  // 2026-10-11: a control immunity that went up in the REMOVED's millisecond
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccEndedByImmunityAura",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "immunityAuraAtRemoval",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccEndedBySanctuary",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "AURA_BREAK_AFTER_REMOVED_MS",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "channelEndSeconds",
    mod: castCommitSpans,
  },
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "nextPressEndingChannelMs",
    mod: castCommitSpans,
  },
  {
    file: `${A}/utils/castCommitSpans.ts`,
    symbol: "pressRidesAlong",
    mod: castCommitSpans,
  },
  {
    file: `${A}/data/spellStateAttrsGenerated.ts`,
    symbol: "CAST_WHILE_CHANNELING_SPELL_IDS",
    mod: spellStateAttrs,
  },
  {
    file: `${A}/utils/enemyInterrupts.ts`,
    symbol: "interruptBackAtMs",
    mod: enemyInterrupts,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "removedByDeath",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "deathTeardownWindowsMs",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "removedInDeathTeardown",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "teardownOfRemoval",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "deathStripOf",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/killingBlow.ts`,
    symbol: "aliveAfterRow",
    mod: killingBlowMod,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "LETHAL_HIT_DEATH_LAG_MS",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "auraRanItsLength",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/unitDeath.ts`,
    symbol: "AURA_NATURAL_END_JITTER_S",
    mod: unitDeath,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "channelStoppedAtRemoval",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CHANNEL_STOP_LEAD_MS",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CHANNEL_STOP_NAMED_LEAD_MS",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ranFullLength",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CC_ENDED_BY_LEAD",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CC_BREAKING_HIT_LEAD",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcEndCauseNotLogged",
    mod: promptQualityCheck,
  },
  // F06c: a REFRESH a control line runs across.
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "formatCcRefreshed",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CC_REFRESHED_NOTE_RE_SRC",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcRefreshedNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/momentSnapshot.ts`,
    symbol: "aurasActiveAt",
    mod: momentSnapshot,
  },
  {
    file: `${A}/analysis/momentSnapshot.ts`,
    symbol: "largestCastGap",
    mod: momentSnapshot,
  },
  {
    file: `${A}/analysis/momentSnapshot.ts`,
    symbol: "ACTIVITY_GAP_MIN_S",
    mod: momentSnapshot,
  },
  // Gate side
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkPercentileMonotonicity",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkSameSecondHpConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkUnnecessaryNoteHpAgreement",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBurstTargetHpConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCrisisHpStateConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCrisisStateTickPresent",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkConseqHpStateConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBurstWindowRefConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkOffensiveWindowSpikeMarker",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/resLedgerPrune.ts`,
    symbol: "classifyNoChangeResRows",
    mod: resLedgerPrune,
  },
  {
    file: "packages/eval/src/quality/promptQualityCheck.ts",
    symbol: "checkResNoChangeRowsPruned",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/externalDamage.ts`,
    symbol: "externalDamageForApplication",
    mod: externalDamage,
  },
  {
    file: `${A}/utils/externalDamage.ts`,
    symbol: "DURING_ABSORBED_TAG_RE_SRC",
    mod: externalDamage,
  },
  // fact12 D31: the closing row past a death teardown's killing blow
  {
    file: `${A}/utils/auraIntervals.ts`,
    symbol: "auraCloseRow",
    mod: auraIntervals,
  },
  // T51: which units' rows count as their owner's
  {
    file: "packages/parser-compat/src/convert.ts",
    symbol: "foldsIntoOwner",
    mod: convertMod,
  },
  // fact7 D29: the share field of a unit with nothing dealt
  {
    file: `${A}/utils/externalDamage.ts`,
    symbol: "DURING_NO_SHARE",
    mod: externalDamage,
  },
  {
    file: "packages/eval/src/quality/promptQualityCheck.ts",
    symbol: "checkDuringExternalConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "CC_LANDED_MATCH_WINDOW_MS",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcAvoidedLandedConsistency",
    mod: promptQualityCheck,
  },
  // FT-T16 D15 "3c": the `logged <TYPE>` half of [CC AVOIDED?]
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "ccAvoidedOutcomeText",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "failedControlDrCategory",
    mod: ccTrinketAnalysis,
  },
  // FIX-META-CC: a control refused as a demon form began
  {
    file: `${A}/utils/demonFormStart.ts`,
    symbol: "demonFormBegunBefore",
    mod: demonFormStart,
  },
  {
    file: `${A}/utils/demonHunterReceiptRecharge.ts`,
    symbol: "isVoidFormSpend",
    mod: demonHunterReceiptRecharge,
  },
  {
    file: `${A}/context/timelineSections/demonFormStartNote.ts`,
    symbol: "readDemonFormNote",
    mod: demonFormStartNote,
  },
  {
    file: `${A}/context/timelineSections/demonFormStartNote.ts`,
    symbol: "demonFormNoteLegend",
    mod: demonFormStartNote,
  },
  {
    file: `${A}/context/timelineSections/demonFormStartNote.ts`,
    symbol: "ccAvoidedCauses",
    mod: demonFormStartNote,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "missRowOf",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/context/timelineSections/setup.ts`,
    symbol: "refusedControlBehindTag",
    mod: timelineSetup,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkDemonFormStartNote",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "immunityAurasAtMiss",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/context/timelineSections/setup.ts`,
    symbol: "possibleExplanations",
    mod: timelineSetup,
  },
  {
    file: `${A}/context/timelineSections/setup.ts`,
    symbol: "POSSIBLE_EXPLANATIONS_RE_SRC",
    mod: timelineSetup,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "immunityAuraAtMiss",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "failedControlEffects",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${E}/quality/demonFormRefusals.ts`,
    symbol: "demonFormRefusals",
    mod: demonFormRefusals,
  },
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "CONTROL_FAILED_MISS_TYPES",
    mod: castMissRows,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcAvoidedMissType",
    mod: promptQualityCheck,
  },
  // FT-T16 D15 "3b": [CC NOT LANDED]
  {
    file: `${A}/context/timelineSections/setup.ts`,
    symbol: "CC_NOT_LANDED_TAG",
    mod: timelineSetup,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcNotLandedLines",
    mod: promptQualityCheck,
  },
  // fact6 F20 D4 / D5: [hit no enemy player] vs the press's reach
  {
    file: `${A}/utils/drAnalysis.ts`,
    symbol: "OWNER_AOE_CC_NO_PLAYER_TAG",
    mod: drAnalysis,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkHitNoPlayerContradiction",
    mod: promptQualityCheck,
  },
  // fact6 D30: a pet-command miss prints once, as the pet's
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkPetCommandMissPrintedOnce",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "kitSpellReadyAt",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "hiddenPressMs",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "hiddenPressEarliestMs",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "isReforestationWithoutRemovalAt",
    mod: hiddenPress,
  },
  // pipeline T483: is the aura a button whose press the log writes at all
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "canBeHiddenPress",
    mod: hiddenPress,
  },
  // pipeline T483: a batch row that lists a still-running copy again
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "sameNamedSelfAurasUpAt",
    mod: hiddenPress,
  },
  // pipeline T321: a save pressed unseen — could its life have been full
  {
    file: `${A}/utils/enemyDefensives.ts`,
    symbol: "unseenTailCouldBeFull",
    mod: enemyDefensives,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "unseenLeadMs",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "chargelessBatchAuraMs",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "isResyncBatchAt",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/resyncBatch.ts`,
    symbol: "isResyncBatchAt",
    mod: resyncBatch,
  },
  {
    file: `${A}/utils/hiddenPress.ts`,
    symbol: "HERALD_PROC_BUNDLE_IDS",
    mod: hiddenPress,
  },
  {
    file: `${A}/utils/cooldowns.ts`,
    symbol: "PRESS_EFFECT_LEAD_MS",
    mod: cooldowns,
  },
  {
    file: `${A}/utils/castRowLag.ts`,
    symbol: "AURA_BEFORE_CAST_ROW_MAX_MS",
    mod: castRowLag,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REFLECT_OWN_ID_LEAD_MS",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REFLECT_DIRECT_RETURN_MS",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REFLECT_CHAIN_GAP_MS",
    mod: spellOutcomeLines,
  },
  // F20 D6: the fallback window, only without a reflected copy's aura
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "REFLECT_DAMAGE_WINDOW_S",
    mod: spellOutcomeLines,
  },
  // F20 wide residual: the 5 % floor's max-HP reading
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "maxHpNear",
    mod: spellOutcomeLines,
  },
  // pipeline T330: the reflected copy's aura run (scan5 t159 imports it)
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectedCopyUp",
    mod: spellOutcomeLines,
  },
  // M5 assembly review 80-PIPE-261: the reflect rows reflectedSpells chains
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectRowsByCaster",
    mod: spellOutcomeLines,
  },
  // pipeline T629 (ruling R183): the absorbed part of a reflected return
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectedReturnAbsorbOwnIds",
    mod: spellOutcomeLines,
  },
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectorOwnIdAt",
    mod: spellOutcomeLines,
  },
  // pipeline T558: whether a row is a reflect's return (Top sources, t159)
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "reflectReturnOf",
    mod: spellOutcomeLines,
  },
  // pipeline T675 (ruling R235): a dispel-returned copy of a unit's own
  // debuff (Top sources, scan5 t675)
  {
    file: `${A}/utils/dispelReturn.ts`,
    symbol: "dispelReturnedRuns",
    mod: dispelReturn,
  },
  // F20 D9 / D13: what one trinket press removed; the [DEATH] trinket tag
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "disarmsRemovedByPress",
    mod: ccTrinketAnalysis,
  },
  // T252: the tail's words, shared by both sides' [DISARM] lines and the gate
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "DISARM_TRINKET_BROKE_HEAD",
    mod: ccTrinketAnalysis,
  },
  // T252: which press is a disarm (a cast whose effect aura is the disarm)
  {
    file: `${A}/utils/castMissRows.ts`,
    symbol: "isDisarmPress",
    mod: castMissRows,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "breakableCcBeforeDeath",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "deathCutCcBeforeDeath",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "deathNoBreakableCcPhrase",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "printsUnderCcOnTeamTag",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "DEATH_CUT_CC_TAG_RE_SRC",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "avoidanceExplainsMissType",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "mobilityPressAura",
    mod: ccTrinketAnalysis,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "ccMechanicOf",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "isInstantCast",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "auraBlocksMechanic",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "explicitlyBreaksMechanic",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "auraLocksCasting",
    mod: spellMechanics,
  },
  {
    file: `${A}/utils/spellMechanics.ts`,
    symbol: "auraTakesControl",
    mod: spellMechanics,
  },
  {
    file: `${A}/context/peelOptions.ts`,
    symbol: "peelOptionsForDeaths",
    mod: peelOptions,
  },
  {
    file: `${A}/context/peelOptions.ts`,
    symbol: "PEEL_LOOKBACK_S",
    mod: peelOptions,
  },
  {
    file: `${A}/context/peelOptions.ts`,
    symbol: "PEEL_MIN_USABLE_S",
    mod: peelOptions,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkPeelOptionConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/ccTargetState.ts`,
    symbol: "ccSamplerFor",
    mod: ccTargetState,
  },
  {
    file: `${A}/utils/spellRange.ts`,
    symbol: "ccThreatReachYards",
    mod: spellRange,
  },
  {
    file: `${A}/utils/ccTargetState.ts`,
    symbol: "pvpTrinketReadyAtSecond",
    mod: ccTargetState,
  },
  // F20 immunity residual: one target-blocker reading for the sampler and
  // the healer-offense lines
  {
    file: `${A}/utils/ccTargetState.ts`,
    symbol: "ccTargetBlockerIntervals",
    mod: ccTargetState,
  },
  // pipeline T559: the stealth runs a unit-targeted control is blocked by
  {
    file: `${A}/utils/stealthControl.ts`,
    symbol: "stealthRunIntervals",
    mod: stealthControl,
  },
  // …from the hide's settle to its first reveal, less the caster's sight
  {
    file: `${A}/utils/healerExposureAnalysis.ts`,
    symbol: "settledStealthIntervals",
    mod: healerExposureAnalysis,
  },
  // fact6 D8 (F20): the immunity form; a control suggestion inside a
  // printed full immunity
  {
    file: `${A}/utils/combatStates.ts`,
    symbol: "auraIsImmunityForm",
    mod: combatStates,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcSuggestionInsideImmunity",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcSuggestionInsideSilence",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/ccUse.ts`,
    symbol: "ccUseSummary",
    mod: ccUse,
  },
  {
    file: `${A}/context/ccUse.ts`,
    symbol: "CC_USE_MIN_S",
    mod: ccUse,
  },
  {
    file: `${A}/context/ccUse.ts`,
    symbol: "CC_USE_MIN_SHARE",
    mod: ccUse,
  },
  {
    file: `${A}/context/ccUse.ts`,
    symbol: "CC_USE_CAP",
    mod: ccUse,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcBookmarkConsistency",
    mod: promptQualityCheck,
  },
  // FT-T16 D15 "2c": CC USE `cast bar started N×, went off M×`
  {
    file: `${A}/context/ccUse.ts`,
    symbol: "formatCcUseCount",
    mod: ccUse,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCcUseStartedCounts",
    mod: promptQualityCheck,
  },
  // FT-T16 D15 "2b": [CAST STOPPED]
  {
    file: `${A}/context/timelineSections/castStopped.ts`,
    symbol: "castStoppedText",
    mod: timelineCastStopped,
  },
  {
    file: `${A}/context/timelineSections/castStopped.ts`,
    symbol: "CAST_STOPPED_NEAR_TEXT",
    mod: timelineCastStopped,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCastStoppedLines",
    mod: promptQualityCheck,
  },
  // 2026-10-11: kick-eaten's `yourCancels` ≥ the [CAST STOPPED] lines that
  // state a cancel (one reading, `ownerCastBarOutcomes`)
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKickEatenCancelsCoverCastStopped",
    mod: promptQualityCheck,
  },
  // 2026-10-11 (FT F12): how a cast bar of any unit ended (the kick audit
  // reads it too), and a JUKED line never follows an interrupt of that spell
  {
    file: `${A}/utils/castBarOutcomes.ts`,
    symbol: "castCompletionTimes",
    mod: castBarOutcomes,
  },
  {
    file: `${A}/utils/castBarOutcomes.ts`,
    symbol: "castBarOutcomesOf",
    mod: castBarOutcomes,
  },
  {
    file: `${A}/utils/kickAudit.ts`,
    symbol: "JUKED_BY_FAKE_HEAD",
    mod: kickAudit,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkJukedKickNotAfterInterrupt",
    mod: promptQualityCheck,
  },
  // fact6 D3: the owner's "hit nothing" kick beside its own interrupt line
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkOwnKickNotContradictedByInterrupt",
    mod: promptQualityCheck,
  },
  // 2026-10-11 (FT I11): a cancel is a stop inside the round with nothing
  // ending the cast for the player, and the [CAST STOPPED] lines end there
  {
    file: `${A}/utils/castCancels.ts`,
    symbol: "isCancelInRound",
    mod: castCancels,
  },
  // T47: a bar superseded by the next cast bar with no end row
  {
    file: `${A}/utils/castCancels.ts`,
    symbol: "isUnloggedCancelInRound",
    mod: castCancels,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCastStoppedWithinRound",
    mod: promptQualityCheck,
  },
  // 2026-10-11 (re-eval I01 / F21 / F07 / I06): the kick-eaten row's refused
  // presses, its kick's own silence, its range and distance facts, and the
  // legends' cross-references
  {
    file: `${A}/context/spellOutcomeLines.ts`,
    symbol: "refusalWhy",
    mod: spellOutcomeLines,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKickEatenRefusedForAnotherReason",
    mod: promptQualityCheck,
  },
  // pipeline T108 (fact13 D24): the vision-obscured cause selection the
  // prompt and the candidate layer tag the streams with, which scan5/t108
  // calls; the cause names REFUSAL_WHY_WORDS lets every gate accept
  {
    file: `${A}/utils/visionObscured.ts`,
    symbol: "withVisionObscuredCauses",
    mod: visionObscuredMod,
  },
  {
    file: `${A}/utils/visionObscured.ts`,
    symbol: "VISION_OBSCURED_CAUSE_NAMES",
    mod: visionObscuredMod,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKickEatenKickSilence",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "kickEatenReach",
    mod: candidateFindings,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkKickEatenRangeFacts",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/losAnalysis.ts`,
    symbol: "positionSampleSpanMs",
    mod: losAnalysis,
  },
  {
    file: `${A}/analysis/candidateFindings.ts`,
    symbol: "distanceFact",
    mod: candidateFindings,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkLegendCrossReferences",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/analysis/findingsCount.ts`,
    symbol: "findingsCountInstruction",
    mod: findingsCount,
  },
  {
    file: `${A}/analysis/findingsCount.ts`,
    symbol: "findingsPromptHead",
    mod: findingsCount,
  },
  {
    file: `${A}/analysis/findingsCount.ts`,
    symbol: "citableEventCount",
    mod: findingsCount,
  },
  {
    file: `${A}/analysis/findingsCount.ts`,
    symbol: "citableEvents",
    mod: findingsCount,
  },
  {
    file: `${A}/analysis/findingsCount.ts`,
    symbol: "menuEventIdsOfPrompt",
    mod: findingsCount,
  },
  {
    file: `${A}/analysis/findingsCount.ts`,
    symbol: "menuRowHead",
    mod: findingsCount,
  },
  {
    file: `${A}/analysis/findingsCount.ts`,
    symbol: "EVENT_MENU_HEADER",
    mod: findingsCount,
  },
  {
    file: `${A}/analysis/findingsCount.ts`,
    symbol: "eventIdSetKey",
    mod: findingsCount,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkFindingsCountFollowsMenu",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBareRosterPossessive",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/utils/forcedDisplacement.ts`,
    symbol: "deathGripsOn",
    mod: forcedDisplacement,
  },
  {
    file: `${A}/utils/forcedDisplacement.ts`,
    symbol: "forcedMovesInRenderedSpan",
    mod: forcedDisplacement,
  },
  {
    file: `${A}/utils/forcedDisplacement.ts`,
    symbol: "FORCED_MOVE_TEXT",
    mod: forcedDisplacement,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkStayedInForcedMove",
    mod: promptQualityCheck,
  },
  {
    file: `${A}/context/forcedTrinket.ts`,
    symbol: "forcedTrinketFollowUps",
    mod: forcedTrinket,
  },
  {
    file: `${A}/context/forcedTrinket.ts`,
    symbol: "FORCED_FOLLOWUP_MAX_GAP_S",
    mod: forcedTrinket,
  },
  {
    file: `${A}/context/forcedTrinket.ts`,
    symbol: "FORCED_FOLLOWUP_MIN_DUR_S",
    mod: forcedTrinket,
  },
  {
    file: `${A}/context/forcedTrinket.ts`,
    symbol: "FORCED_FOLLOWUP_CAP",
    mod: forcedTrinket,
  },
  {
    file: `${A}/context/forcedTrinket.ts`,
    symbol: "forcedFollowUpGapOk",
    mod: forcedTrinket,
  },
  {
    file: `${A}/context/forcedTrinket.ts`,
    symbol: "forcedFollowUpDurOk",
    mod: forcedTrinket,
  },
  {
    file: `${A}/context/forcedTrinket.ts`,
    symbol: "renderedInsideSpan",
    mod: forcedTrinket,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkForcedTrinketConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCdPriorRefConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCdPriorCrossingHp",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkWindowSpanConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkCooldownLedgerConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkSnapshotFactsConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkEnemyDefRefConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkBrokeOutRefConsistency",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "checkFactsBlockIntegrity",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/promptQualityCheck.ts`,
    symbol: "DEATH_KEYWORDS",
    mod: promptQualityCheck,
  },
  {
    file: `${E}/quality/positioningScan.ts`,
    symbol: "extractGeoClaims",
    mod: positioningScan,
  },
  {
    file: `${E}/quality/positioningScan.ts`,
    symbol: "checkGeoClaims",
    mod: positioningScan,
  },
  // Hindsight bias (SDD 2026-08-06-hindsight-predicate). hindsightLint.ts
  // lives under packages/analysis, but the row sits in "Gate side" because
  // its only non-product consumer is hindsightScan.ts, an eval corpus tool.
  {
    file: `${A}/analysis/hindsightLint.ts`,
    symbol: "hindsightViolations",
    mod: hindsightLint,
  },
  {
    file: `${A}/analysis/hindsightLint.ts`,
    symbol: "HINDSIGHT_CLUSTER_SLACK_S",
    mod: hindsightLint,
  },
  {
    file: `${E}/provenance/checkScoreProvenance.ts`,
    symbol: "FACT_AUDIT_MIN",
    mod: checkScoreProvenance,
  },
  {
    file: `${E}/provenance/checkScoreProvenance.ts`,
    symbol: "FACT_AUDIT_MAX",
    mod: checkScoreProvenance,
  },
  {
    file: `${E}/provenance/checkScoreProvenance.ts`,
    symbol: "computeAccuracyFromFactAudit",
    mod: checkScoreProvenance,
  },
  { file: `${E}/ab/abCompareStats.ts`, symbol: "makeRng", mod: abCompareStats },
  {
    file: `${E}/halo/redactOutcome.ts`,
    symbol: "RESULT_LABEL_RE",
    mod: redactOutcome,
  },
  // Baseline review-card evidence line: renderer + parser pair (GH #18);
  // their inverse relation is pinned by explore.answersAlignment.test.ts.
  {
    file: `${E}/explore/baselineFindings.ts`,
    symbol: "candidateEvidence",
    mod: baselineFindings,
  },
  // "Is this candidate type live?" — a scan, not a roster (GH #76): five
  // retirement mechanisms, four hand counts wrong in a row (49→47→37→31).
  {
    file: "packages/eval/scripts/candidateDiagnostics.ts",
    symbol: "scanCandidateIncidence",
    mod: candidateDiagnostics,
  },
  {
    file: `${E}/explore/baselineFindings.ts`,
    symbol: "parseCandidateEvidenceLine",
    mod: baselineFindings,
  },
  // Corpus archiving
  { file: `${C}/archiveLedger.ts`, symbol: "dateKeyOf", mod: archiveLedger },
  {
    file: `${C}/archiveLedger.ts`,
    symbol: "LEDGER_WINDOW_DAYS",
    mod: archiveLedger,
  },
  { file: `${C}/archivePlan.ts`, symbol: "matchDateKey", mod: archivePlan },
  { file: `${C}/archivePlan.ts`, symbol: "isDateKeyDir", mod: archivePlan },
  { file: `${C}/archivePlan.ts`, symbol: "isKnownStub", mod: archivePlan },
  { file: `${C}/archivePlan.ts`, symbol: "shouldArchive", mod: archivePlan },
  {
    file: `${C}/archivePlan.ts`,
    symbol: "shouldStopScanning",
    mod: archivePlan,
  },
  {
    file: `${C}/archivePlan.ts`,
    symbol: "checkArchivePayload",
    mod: archivePlan,
  },
  {
    file: `${C}/pvpLogFetch.ts`,
    symbol: "checkRawPayloadBytes",
    mod: pvpLogFetch,
  },
  {
    file: `${C}/pvpLogFetch.ts`,
    symbol: "checkDecompressedPayload",
    mod: pvpLogFetch,
  },
  { file: `${C}/driveSync.ts`, symbol: "buildRcloneCopyArgs", mod: driveSync },
  { file: `${C}/ownLogArchive.ts`, symbol: "isOwnLogName", mod: ownLogArchive },
  {
    file: `${C}/ownLogArchive.ts`,
    symbol: "selectOwnLogsToArchive",
    mod: ownLogArchive,
  },
  // Recording playback and managed OBS (packages/desktop)
  { file: `${DS}/shared/obsAsset.ts`, symbol: "OBS_VERSION", mod: obsAsset },
  { file: `${DS}/shared/obsAsset.ts`, symbol: "OBS_ZIP_URL", mod: obsAsset },
  {
    file: `${DS}/shared/obsAsset.ts`,
    symbol: "OBS_ZIP_SHA256",
    mod: obsAsset,
  },
  { file: `${DS}/shared/obsAsset.ts`, symbol: "OBS_ZIP_BYTES", mod: obsAsset },
  {
    file: `${DS}/shared/obsAsset.ts`,
    symbol: "MANAGED_WS_PORT",
    mod: obsAsset,
  },
  { file: `${DS}/shared/obsAsset.ts`, symbol: "shouldExtract", mod: obsAsset },
  {
    file: `${DS}/shared/obsAsset.ts`,
    symbol: "PINNED_ENCODER",
    mod: obsAsset,
  },
  {
    file: `${DS}/shared/obsAsset.ts`,
    symbol: "PINNED_AUDIO_ENCODER",
    mod: obsAsset,
  },
  {
    file: `${DS}/shared/obsAsset.ts`,
    symbol: "OBS_API_VERSION",
    mod: obsAsset,
  },
  {
    file: `${DS}/main/obsConfigWriter.ts`,
    symbol: "MANAGED_CANVAS",
    mod: obsConfigWriter,
  },
  {
    file: `${DS}/shared/videoTime.ts`,
    symbol: "computeVideoWindow",
    mod: videoTime,
  },
  {
    file: `${DS}/shared/videoTime.ts`,
    symbol: "toBattleSeconds",
    mod: videoTime,
  },
  {
    file: `${DS}/shared/videoTime.ts`,
    symbol: "toVideoSeconds",
    mod: videoTime,
  },
  { file: `${DS}/shared/videoTime.ts`, symbol: "seekTargetS", mod: videoTime },
  // Report UI (desktop renderer) — two consumers inside one screen rather than
  // an analysis/gate pair; see the doc's Scope note.
  {
    file: `${D}/derive/flowSeries.ts`,
    symbol: "forEachContribution",
    mod: flowSeries,
  },
  // whether an absorb row is credited (治疗 / 受疗): analysis's
  // isDeferralAbsorb, imported (pipeline T313)
  {
    file: `${D}/derive/flowSeries.ts`,
    symbol: "isAbsorbCredit",
    mod: flowSeries,
  },
  {
    file: "packages/parser-compat/src/convert.ts",
    symbol: "buildAbsorbsByVictim",
    mod: convertMod,
  },
  { file: `${D}/derive/flowSeries.ts`, symbol: "petsOf", mod: flowSeries },
  {
    file: `${D}/derive/flowSeries.ts`,
    symbol: "METRIC_BASES",
    mod: flowSeries,
  },
  {
    file: `${D}/derive/timeRange.ts`,
    symbol: "msInRange",
    mod: reportTimeRange,
  },
  { file: `${D}/derive/teamSide.ts`, symbol: "sideOfUnit", mod: teamSide },
  { file: `${D}/derive/meterRows.ts`, symbol: "meterGroups", mod: meterRows },
  {
    file: `${D}/derive/analysisInput.ts`,
    symbol: "resolveOwner",
    mod: analysisInput,
  },
  {
    file: `${D}/derive/analysisInput.ts`,
    symbol: "resolveRecorder",
    mod: analysisInput,
  },
  {
    file: `${D}/derive/compareInput.ts`,
    symbol: "buildCompareInput",
    mod: compareInput,
  },
  {
    file: "packages/desktop/src/shared/deepDiveDue.ts",
    symbol: "deepDiveDue",
    mod: deepDiveDue,
  },
  {
    file: "packages/desktop/src/main/batchOwnership.ts",
    symbol: "createBatchOwnership",
    mod: batchOwnership,
  },
  {
    file: `${D}/derive/mistakes.ts`,
    symbol: "rankMistakeMoments",
    mod: reportMistakes,
  },
  {
    file: `${D}/derive/mistakes.ts`,
    symbol: "countMomentsBySeverity",
    mod: reportMistakes,
  },
  // whose row it is: the card's two parts, the KPI chip, the export and the
  // recording markers all read its result
  {
    file: `${D}/derive/mistakes.ts`,
    symbol: "mistakeAttribution",
    mod: reportMistakes,
  },
  // the report's call of reconstructDispelSummary — the prompt's call (the
  // round itself, both sides' pets); the equality is asserted below
  {
    file: `${D}/derive/dispelSummary.ts`,
    symbol: "dispelSummaryOf",
    mod: dispelSummary,
  },
  // the GCD lane's major-cooldown highlight: its offensive leg is analysis's
  // `isEnemyCdWindowSpell`, imported (R71, pipeline T154); asserted below
  {
    file: `${D}/derive/casts.ts`,
    symbol: "isMajorCd",
    mod: reportCasts,
  },
  // the GCD lane's cast target: all three legs are analysis's, imported
  // (pipeline T239)
  {
    file: `${D}/derive/casts.ts`,
    symbol: "castRowDestinationIsNoTarget",
    mod: reportCasts,
  },
  // where a control ends for the report's control readers: the function reads
  // the round's end off the round it is handed — each reader hands the round
  // itself, as the prompt does; asserted below
  {
    file: `${A}/utils/ccTrinketAnalysis.ts`,
    symbol: "analyzePlayerCCAndTrinket",
    mod: ccTrinketAnalysis,
  },
  // Dashboard lives outside report/ — spelled out so it matches the doc column
  {
    file: "packages/desktop/src/renderer/src/components/dashboard.ts",
    symbol: "rateDisplay",
    mod: dashboard,
  },
  {
    file: "packages/desktop/src/shared/matchOutcome.ts",
    symbol: "roundOutcomeOf",
    mod: matchOutcomeMod,
  },
  {
    file: "packages/desktop/src/shared/matchOutcome.ts",
    symbol: "storedRoundOutcomes",
    mod: matchOutcomeMod,
  },
  {
    file: `${A}/analysis/types.ts`,
    symbol: "isTimedCandidate",
    mod: analysisTypes,
  },
  {
    file: "packages/desktop/src/renderer/src/report/derive/jumpTarget.ts",
    symbol: "splitEvidence",
    mod: jumpTarget,
  },
  {
    file: "packages/desktop/src/renderer/src/report/derive/jumpTarget.ts",
    symbol: "resolveJumpTarget",
    mod: jumpTarget,
  },
  {
    file: "packages/analysis/src/data/talentReplaces.ts",
    symbol: "replacedSpellIds",
    mod: talentReplaces,
  },
  {
    file: "packages/analysis/src/data/talentReplaces.ts",
    symbol: "TALENT_REPLACES",
    mod: talentReplaces,
  },
  {
    file: "packages/analysis/src/data/talentReplacesGenerated.ts",
    symbol: "TALENT_REPLACES_GENERATED",
    mod: talentReplacesGenerated,
  },
  {
    file: "packages/analysis/src/data/pvpTalentReplacesGenerated.ts",
    symbol: "PVP_TALENT_REPLACES_GENERATED",
    mod: pvpTalentReplacesGenerated,
  },
];

const INDEX: PredicateRow[] = [...INDEX_A, ...INDEX_B];

const rowKey = (r: { file: string; symbol: string }): string =>
  `${r.file} → ${r.symbol}`;

const REPO_ROOT = join(__dirname, "../../..");
const readRepo = (p: string): string =>
  readFileSync(join(REPO_ROOT, p), "utf8");

/** All .ts sources under packages/eval (repo-relative, test fixtures excluded). */
function evalSourceFiles(): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const ent of readdirSync(join(REPO_ROOT, rel), {
      withFileTypes: true,
    })) {
      const child = `${rel}/${ent.name}`;
      if (ent.isDirectory()) {
        if (ent.name !== "node_modules") walk(child);
      } else if (ent.name.endsWith(".ts")) {
        out.push(child);
      }
    }
  };
  walk("packages/eval/src");
  walk("packages/eval/scripts");
  return out.sort();
}

// ---------------------------------------------------------------------------
// HEALER_TRAINED fixture: the producer side (whole-second grid +
// INTERP_MAX_GAP_MS) and the gate side (whole seconds + real sample instants +
// sub-second grid + LOS_SWEEP_GAP_MS) are deliberately parameterized
// DIFFERENTLY.
//
// Conclusion (do not try to "unify" them again): the gate's instant set is a
// **strict superset** of the producer's and its gap is looser, while
// getUnitPositionAtTime's gap only accepts/rejects and never changes the
// interpolated value — so gateMin <= producerMin always holds, and the gate's
// one-sided criterion (it only punishes "claimed closer than observed") is not
// papering over the difference but the correct expression of that directional
// relation. Making the producer adopt the gate's 3000ms gap would be wrong:
// INTERP_MAX_GAP_MS is the T3 grounding guard, and loosening it would revive
// mid-segment interpolation across sampling blackouts.
// The fixture pins that directional relation executably: 7.5yd on every whole
// second, dipping to 6.0yd on half seconds (visible to the gate only).
// ---------------------------------------------------------------------------

const FIXTURE_START_MS = 1_000_000;
const FIXTURE_END_MS = FIXTURE_START_MS + 60_000;

function fixtureUnit(
  id: string,
  name: string,
  spec: CombatUnitSpec,
  xAt: (seconds: number) => number,
): any {
  const advancedActions = [];
  for (let ms = 0; ms <= 60_000; ms += 500) {
    advancedActions.push({
      timestamp: FIXTURE_START_MS + ms,
      advanced: true,
      advancedActorCurrentHp: 100,
      advancedActorMaxHp: 100,
      advancedActorPositionX: xAt(ms / 1000),
      advancedActorPositionY: 0,
      advancedActorPowers: [],
    });
  }
  return { id, name, spec, advancedActions, deathRecords: [] };
}

const trainedHealer = (): any =>
  fixtureUnit("1", "Healer-Realm-US", CombatUnitSpec.Paladin_Holy, () => 0);

const trainedEnemy = (): any => {
  const u = fixtureUnit(
    "2",
    "Trainer-Realm-US",
    CombatUnitSpec.Warrior_Arms,
    (t) => {
      if (t >= 40 && t <= 50) return 1; // genuinely camped segment
      if (t < 10 || t > 30) return 40; // not camping
      return Number.isInteger(t) ? 7.5 : 6; // 7.5 on whole seconds, 6.0 on halves
    },
  );
  // HEALER_TRAINED also needs the camper to be hitting the healer (reliability
  // round 2 F13: proximity is not training) — one swing a second.
  u.damageOut = Array.from({ length: 60 }, (_, i) => ({
    timestamp: FIXTURE_START_MS + i * 1000,
    destUnitId: "1",
    amount: -1000,
    effectiveAmount: -1000,
  }));
  return u;
};

/**
 * Producer side runs the real computeOwnerPositionEvents, then renders prompt
 * lines through the real formatter.
 */
function healerTrainedFixture(): { lines: string[] } {
  const healer = trainedHealer();
  const events = positionAnalysis.computeOwnerPositionEvents({
    owner: healer,
    friends: [healer],
    enemies: [trainedEnemy()],
    combat: { startTime: FIXTURE_START_MS, endTime: FIXTURE_END_MS },
    burstWindows: [],
    ownerCooldowns: [],
    isHealer: true,
    ownerIsMelee: false,
  });
  expect(events.filter((e) => e.type === "HEALER_TRAINED")).toHaveLength(2);
  return { lines: positionAnalysis.formatPositionEventsForContext(events) };
}

function trainedCtx(): any {
  const healer = trainedHealer();
  return {
    owner: healer,
    friends: [healer],
    enemies: [trainedEnemy()],
    zoneId: "1505",
    matchStartMs: FIXTURE_START_MS,
    unitIdMap: new Map<number, string>(),
  };
}

const BEGIN = "<!-- predicate-index:begin -->";
const END = "<!-- predicate-index:end -->";
/**
 * Shape of an index-table cell: `path` → `symbol`. Prose outside the table
 * never participates in matching.
 */
const CELL = /`(packages\/[^`]+\.ts)`\s*→\s*`([A-Za-z_$][\w$]*)`/g;

function docRowKeys(docPath: string): string[] {
  const doc = readRepo(docPath);
  const from = doc.indexOf(BEGIN);
  const to = doc.indexOf(END);
  if (from < 0 || to < 0 || to <= from) {
    throw new Error(`${docPath} 缺少 predicate-index 标记对`);
  }
  const body = doc.slice(from + BEGIN.length, to);
  return [...body.matchAll(CELL)].map((m) => `${m[1]} → ${m[2]}`);
}

// 官方技能事实(targeting / schools / abilityEffects)自 2026-08-22 起动态载入
// (见 spellTargetingGenerated.ts 头部:静态 import 会把 230 kB 压进 renderer 主
// chunk)。谓词在数据到位前按空表回答,所以任何**断言这些谓词具体取值**的地方都
// 必须先 await 聚合入口 —— 不 await 也可能碰巧过(微任务先解决),那是时序侥幸。
beforeAll(async () => {
  await ensureAnalysisData();
});

describe("谓词索引:表里的每个 export 都还在", () => {
  it.each(INDEX.map((r) => [rowKey(r), r] as [string, PredicateRow]))(
    "%s",
    (_key, row) => {
      // Looked up by file path: if a symbol moves to another file the index
      // points at the wrong place, and this must go red.
      expect(Object.keys(row.mod)).toContain(row.symbol);
      expect(row.mod[row.symbol]).toBeDefined();
    },
  );
});

describe("谓词索引:文档与测试三方一致", () => {
  const EN = "docs/predicate-index.md";
  const ZH = "docs/predicate-index.zh-CN.md";

  it("英文版没有重复行", () => {
    const keys = docRowKeys(EN);
    expect(keys).toEqual([...new Set(keys)]);
  });

  it("中英两版列出同一批谓词,顺序也相同", () => {
    // Order is pinned too: the two versions' section structure must be
    // equivalent, otherwise "equivalent content" is just a slogan.
    expect(docRowKeys(ZH)).toEqual(docRowKeys(EN));
  });

  it("文档列出的谓词与本测试的清单逐条相同", () => {
    expect(docRowKeys(EN).sort()).toEqual(INDEX.map(rowKey).sort());
  });
});

// rawStreams.ts (BACKLOG #26 Task 1) parity fixtures: real raw.txt lines
// copied verbatim from match 60ab1e8f (2026-08-15 anchor investigation) —
// mixed event types (CAST_SUCCESS/PERIODIC_HEAL/AURA_REMOVED/UNIT_DIED/
// ARENA_MATCH_START/END/CAST_FAILED), including one dual-power ("9|0"
// pipe-joined) line and the exact line whose mana reading (545/273000)
// anchors the task report's acceptance numbers.
const RAW_STREAMS_REAL_LINES = [
  '7/19/2026 04:10:47.008-4  SPELL_CAST_SUCCESS,Player-11-0E9D0711,"Playdates-Tichondrius-US",0x548,0x80000000,0000000000000000,nil,0x80000000,0x80000000,6673,"战斗怒吼",0x1,Player-11-0E9D0711,0000000000000000,620700,620700,3320,476,1520,2935,0,0,1,0,1050,0,1295.13,1586.44,0,1.7453,298',
  '7/19/2026 04:10:47.593-4  SPELL_CAST_SUCCESS,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x511,0x80000000,Player-11-0EAEB10E,"Bigbacktotem-Tichondrius-US",0x10512,0x80000000,20473,"神圣震击",0x2,Player-57-0E0CB0B6,0000000000000000,612340,612340,3012,2896,2605,2385,0,0,0,273000,273000,5600,1278.80,1721.48,0,4.8195,298',
  '7/19/2026 04:19:05.269-4  SPELL_CAST_SUCCESS,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x10511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,415388,"回收复用",0x2,Player-57-0E0CB0B6,0000000000000000,383863,612340,3094,2975,3126,2385,0,0,0,545,273000,0,1262.06,1652.99,0,1.7406,298',
  '7/19/2026 04:19:15.083-4  SPELL_PERIODIC_HEAL,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x10511,0x80000000,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x10511,0x80000000,156322,"永恒之火",0x6,Player-57-0E0CB0B6,0000000000000000,8277,612340,3012,2896,2605,2800,0,0,0,4067,273000,0,1266.81,1646.62,0,0.2877,298,1147,1147,0,0,nil',
  '7/19/2026 04:10:57.390-4  SPELL_CAST_SUCCESS,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x511,0x80000000,Player-11-0EAEB10E,"Bigbacktotem-Tichondrius-US",0x10512,0x80000000,156322,"永恒之火",0x6,Player-57-0E0CB0B6,0000000000000000,612340,612340,3012,2896,2605,2385,0,0,9|0,3|270177,5|273000,3|1500,1306.72,1681.85,0,4.9752,298',
  '7/19/2026 04:19:12.372-4  SPELL_CAST_SUCCESS,Player-11-0EA3D608,"Tøkyøtønïï-Tichondrius-US",0x512,0x80000000,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x10511,0x80000000,360995,"青翠之拥",0x8,Player-11-0EA3D608,0000000000000000,572160,572160,701,2963,2334,2622,0,317,0,247502,250000,25000,1267.64,1677.43,0,4.4638,298',
  '7/19/2026 04:19:15.499-4  SPELL_AURA_REMOVED,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x511,0x80000000,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x511,0x80000000,157128,"圣光救赎",0x1,BUFF,0',
  '7/19/2026 04:19:15.520-4  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x511,0x80000000,0',
  "7/19/2026 04:10:46.833-4  ARENA_MATCH_START,572,41,3v3,1",
  "7/19/2026 04:19:25.190-4  ARENA_MATCH_END,1,518,2414,2385",
  '7/19/2026 04:19:12.536-4  SPELL_CAST_FAILED,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x10511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,156322,"永恒之火",0x6,"尚未恢复"',
];

describe("谓词索引:刻意不统一的配对,两边的符号都还在", () => {
  it("kick-eaten 的突进门(gapCloserStateAt)与 kick-priority 的跑动模型(meleeKickReachYd)—— 方向相反的保守,见「Not yet unified」(triage F-K6b × F-P3)", () => {
    expect(typeof gapClosers.gapCloserStateAt).toBe("function");
    expect(typeof kickPriority.meleeKickReachYd).toBe("function");
  });
  it("「施加控制时压迫怒吼在不在」的两份实现:analyzeCcBreaks 内联的 roarActive 与 oppressingRoarOnAt —— 未收口,见「Not yet unified」(triage CD CR1 遗留)", () => {
    expect(typeof ccBreakAnalysis.analyzeCcBreaksWith).toBe("function");
    expect(typeof ccBreakAnalysis.oppressingRoarOnAt).toBe("function");
  });
});

describe("谓词索引:无法共享 export 的配对,断言相等", () => {
  it("FT-T01:平砍孪生行谓词只有一处声明 —— collect.ts 与 swingLandedScan.ts 都 import 它,窗口 = 1000 ms", () => {
    expect(swingTwins.SWING_TWIN_WINDOW_MS).toBe(1_000);
    expect(readRepo("packages/parser/src/l3/collect.ts")).toMatch(
      /import \{ swingLandedTwins \} from "\.\/swingTwins"/,
    );
    expect(readRepo("packages/eval/scripts/swingLandedScan.ts")).toMatch(
      /import \{[^}]*\bswingLandedTwins\b[^}]*\} from "@gladlog\/parser"/s,
    );
  });

  it("GCD 泳道的大招高亮:进攻一支是从 analysis 引入的 isEnemyCdWindowSpell,renderer 不再有自己的进攻类别(R71)", () => {
    const src = readRepo(`${D}/derive/casts.ts`);
    expect(src).toMatch(
      /import \{[^}]*\bisEnemyCdWindowSpell,[^}]*\} from "@gladlog\/analysis";/,
    );
    expect(src).toMatch(
      /if \(isEnemyCdWindowSpell\(String\(spellId\), spec\)\) return true;/,
    );
    // no offensive category of the renderer's own behind the highlight
    expect(src).toMatch(
      /const MAJOR_CD_TYPES = new Set\(\["immunities", "buffs_defensive", "disarms"\]\);/,
    );
    // every call in the lane hands the column's spec
    const lane = readRepo(`${D}/components/GcdSwimlane.tsx`);
    const calls = lane.match(/\bisMajorCd\(/g) ?? [];
    expect(calls).toHaveLength(4);
    expect(
      lane.match(/\bisMajorCd\([cm]\.spellId, tr\.specId\)/g),
    ).toHaveLength(4);
    // the analysis predicate and the renderer's answer agree on the ruled id
    expect(enemyCDs.isEnemyCdWindowSpell("376079")).toBe(true);
    expect(reportCasts.isMajorCd(376079)).toBe(true);
  });

  it("战报驱散读者的那次调用就是 prompt 的那次:回合本身 + 两边的宠物;dispelDash / mistakes 只经 dispelSummaryOf 调 reconstructDispelSummary", () => {
    // the function reads the zone, the round's end and the units off the
    // combat it is handed …
    const fn = readRepo(`${A}/utils/dispelAnalysis.ts`);
    expect(fn).toMatch(
      /const zoneId = combat\.zoneId \?\? combat\.startInfo\?\.zoneId;\s*const roundEnd = roundEndMs\(combat\);/,
    );
    expect(fn).toMatch(/Object\.values\(combat\.units \?\? \{\}\)/);
    // … the prompt hands it the round itself and both sides' pets, built off
    // the round's units by owner …
    const prompt = readRepo(`${A}/context/buildMatchContext.ts`);
    expect(prompt).toMatch(
      /const dispelSummary = reconstructDispelSummary\(\s*friends,\s*enemies,\s*combat,\s*friendlyPets,\s*enemyPets,\s*\);/,
    );
    expect(prompt).toMatch(
      /const enemyPets = Object\.values\(combat\.units \?\? \{\}\)\.filter\(\s*\(u\) => u\.ownerId && enemyPlayerIds\.has\(u\.ownerId\),\s*\);/,
    );
    // … and so does the report's one call: the legacy match whole (no object
    // built of some of its fields), the pets by the same rule
    const seam = readRepo(`${D}/derive/dispelSummary.ts`);
    expect(seam).toMatch(
      /return reconstructDispelSummary\(us, them, legacy, petsOf\(us\), petsOf\(them\)\);/,
    );
    expect(seam).toMatch(
      /const units = Object\.values\(legacy\.units\);\s*const petsOf = \(owners: Side\) => \{\s*const ids = new Set\(owners\.map\(\(o\) => o\.id\)\);\s*return units\.filter\(\(u\) => u\.ownerId && ids\.has\(u\.ownerId\)\);/,
    );
    expect(seam.match(/\breturn reconstructDispelSummary\(/g)).toHaveLength(1);
    // both readers go through it, and neither calls the function itself
    const dash = readRepo(`${D}/derive/dispelDash.ts`);
    expect(dash).toMatch(
      /import \{ dispelSummaryOf \} from "\.\/dispelSummary"/,
    );
    expect(dash).toMatch(
      /const ours = dispelSummaryOf\(legacy, friends, enemies\);\s*const theirs = dispelSummaryOf\(legacy, enemies, friends\);/,
    );
    const mistakes = readRepo(`${D}/derive/mistakes.ts`);
    expect(mistakes).toMatch(
      /import \{ dispelSummaryOf \} from "\.\/dispelSummary"/,
    );
    expect(mistakes).toMatch(
      /const dispels = dispelSummaryOf\(legacy, friends, enemies\);/,
    );
    // Logged events remain visible in the dashboard and recap. Coaching
    // uses the same cut combat as the prompt before rebuilding the teams.
    const recap = readRepo(`${D}/derive/deathRecap.ts`);
    expect(recap).toMatch(
      /const ours = dispelSummaryOf\(legacy, friendlyPlayers, hostilePlayers\);\s*const theirs = dispelSummaryOf\(legacy, hostilePlayers, friendlyPlayers\);/,
    );
    for (const reader of [dash, mistakes, recap])
      expect(reader).not.toMatch(/reconstructDispelSummary\(/);
    for (const reader of [dash, recap])
      expect(reader).toMatch(/const legacy = toLegacySafe\(source\);/);
    expect(mistakes).toMatch(
      /const \{ combat: legacy, rawStreams: raw \} = prepareAnalysedRound\(\s*toLegacySafe\(source\),\s*rawStreams\?\.available \? rawStreams : undefined,?\s*\);/,
    );
    expect(readRepo(`${A}/context/buildMatchContext.ts`)).toMatch(
      /prepareAnalysedRound\(combat, options\.rawStreams\)/,
    );
    expect(readRepo(`${A}/utils/arenaLeave.ts`)).toMatch(
      /const combat = combatUpToRoundOver\(logged\);\s*attachStackRound\(combat, streams as RawStreams \| undefined\);\s*return \{ combat, rawStreams: rawStreamsInRound\(streams, combat\) \};/,
    );
    expect(typeof dispelSummary.dispelSummaryOf).toBe("function");
  });

  it("战报的控制读者交给 analyzePlayerCCAndTrinket 的就是 prompt 交的那个回合:statsTable / deathRecap / replayHighlights / keyMoments 都把 legacy 本身交过去", () => {
    // the function reads the zone and the round's end off the combat it is
    // handed …
    const fn = readRepo(`${A}/utils/ccTrinketAnalysis.ts`);
    expect(fn).toMatch(/const zoneId = combat\.startInfo\.zoneId;/);
    expect(fn).toMatch(/const roundEnd = roundEndMs\(combat\);/);
    // … the prompt hands it the round …
    // (its fifth argument, the recorder's refused presses, feeds only the
    // kick-eaten cast-time median — codex R6C-02 #2)
    expect(readRepo(`${A}/context/buildMatchContext.ts`)).toMatch(
      /analyzePlayerCCAndTrinket\(p, enemies, combat, enemyPets(?:, \w+)?\)/,
    );
    // … and each reader the legacy match itself, in every call it makes
    const calls: Record<string, number> = {
      statsTable: 1,
      deathRecap: 1,
      replayHighlights: 1,
      keyMoments: 3,
    };
    for (const [name, n] of Object.entries(calls)) {
      const src = readRepo(`${D}/derive/${name}.ts`);
      const third = [
        ...src.matchAll(
          /analyzePlayerCCAndTrinket\(\s*\w+,\s*\w+,\s*([^,)]+?)\s*,/g,
        ),
      ].map((m) => m[1]);
      expect(third, name).toEqual(Array(n).fill("legacy"));
      expect(src.match(/analyzePlayerCCAndTrinket\(/g), name).toHaveLength(n);
      expect(src, name).toMatch(/\blegacy = toLegacySafe\(source\);/);
    }
    // the stats table's zone was read off a field the legacy match does not
    // have; it builds no round of its own any more
    const stats = readRepo(`${D}/derive/statsTable.ts`);
    expect(stats).not.toMatch(/const combatLike\b/);
    expect(stats).not.toMatch(/legacy as \{ zoneId/);
    expect(typeof ccTrinketAnalysis.analyzePlayerCCAndTrinket).toBe("function");
  });

  it("rawStreams 的 splitRawLine / parseRawTimestamp / mirrorDecodeAdvanced 自 2026-09-26 起就是 parser 的 splitLine / parseTimestamp / decodeAdvanced 本身(经 parser-compat 重导出,同一引用),不再是镜像", () => {
    expect(rawStreams.splitRawLine).toBe(parserSplitLine);
    expect(rawStreams.parseRawTimestamp).toBe(parserParseTimestamp);
    expect(rawStreams.mirrorDecodeAdvanced).toBe(parserDecodeAdvanced);
  });

  it("rawStreams.rawLineInstantMs 就是 parser 的 logLineInstantMs(同一引用);带符号的行与 parseRawTimestamp 同值,不带符号的行(UTC 以东)与机器时区无关;kickLockoutScan 的日期读它", () => {
    expect(rawStreams.rawLineInstantMs).toBe(parserLogLineInstantMs);
    for (const line of RAW_STREAMS_REAL_LINES) {
      const datePart = rawStreams.splitRawLine(line)!.datePart;
      // every fixture line carries a signed offset: one instant, two readers
      expect(rawStreams.rawLineInstantMs(datePart)).toBe(
        rawStreams.parseRawTimestamp(datePart),
      );
    }
    // file 097c4ae3: .167 and +10 — 08:56:32 UTC whatever zone parses it
    const oceanic = "8/18/2026 18:56:32.16710";
    expect(rawStreams.rawLineInstantMs(oceanic)).toBe(
      Date.UTC(2026, 7, 18, 8, 56, 32, 167),
    );
    expect(
      rawStreams.parseRawTimestamp(oceanic, { timezone: "America/New_York" }),
    ).toBe(Date.UTC(2026, 7, 18, 22, 56, 32, 167));
    expect(rawStreams.rawLineInstantMs("8/18/2026 18:56:32.167")).toBeNull();
    expect(readRepo("packages/eval/scripts/kickLockoutScan.ts")).toMatch(
      /statedMs: rawLineInstantMs\(split\.dateText\) \?\? split\.at/,
    );
  });

  it("rawStreams.splitRawLine/parseRawTimestamp 与 parser 的 splitLine/parseTimestamp 在真实 raw.txt 行上逐字节相同(2026-08-15 到 09-26 是镜像 + parity,现为同一引用的回归对照,BACKLOG #26 Task 1)", () => {
    for (const line of RAW_STREAMS_REAL_LINES) {
      const mine = rawStreams.splitRawLine(line);
      const theirs = parserSplitLine(line);
      expect(mine).toEqual(theirs);
      if (mine && theirs) {
        expect(rawStreams.parseRawTimestamp(mine.datePart)).toBe(
          parserParseTimestamp(theirs.datePart),
        );
      }
    }

    // Negative control: a non-combat-log line must be rejected identically.
    const malformed = "not a combat log line at all";
    expect(rawStreams.splitRawLine(malformed)).toBeNull();
    expect(parserSplitLine(malformed)).toBeNull();
  });

  it("parseRawTimestamp 与 parser 的 parseTimestamp 在小数秒 1/2/3 位、显式偏移、无偏移(本地时区回退分支)上逐值相同,含畸形输入的 null 对照", () => {
    const cases = [
      "7/19/2026 04:19:05.2-4",
      "7/19/2026 04:19:05.26-4",
      "7/19/2026 04:19:05.269-4",
      "7/19/2026 04:19:05.269+8",
      "7/19/2026 04:19:05.269", // no offset suffix — local-timezone fallback branch
    ];
    for (const datePart of cases) {
      expect(rawStreams.parseRawTimestamp(datePart, { timezone: "UTC" })).toBe(
        parserParseTimestamp(datePart, { timezone: "UTC" }),
      );
    }
    // Negative control: malformed date parts must both return null, not just
    // "some" value — proves the case above isn't vacuously passing.
    for (const bad of [
      "not-a-date",
      "13/40/2026 04:19:05.269-4",
      "7/19/2026 25:00:00.000-4",
    ]) {
      expect(rawStreams.parseRawTimestamp(bad)).toBeNull();
      expect(parserParseTimestamp(bad)).toBeNull();
    }
  });

  it("mirrorDecodeAdvanced 与 parser 的 decodeAdvanced 在真实 raw.txt 行的 advanced 块上逐字段相同,且 extractManaFromAdvanced 复现 60ab1e8f 的真机蓝量锚点", () => {
    for (const line of RAW_STREAMS_REAL_LINES) {
      const mineSplit = rawStreams.splitRawLine(line);
      const theirSplit = parserSplitLine(line);
      if (!mineSplit || !theirSplit) continue;
      if (
        mineSplit.eventName !== "SPELL_CAST_SUCCESS" &&
        mineSplit.eventName !== "SPELL_PERIODIC_HEAL"
      ) {
        continue; // only advanced-bearing event types carry a real block
      }
      const mine = rawStreams.mirrorDecodeAdvanced(mineSplit.params, 11);
      const theirs = parserDecodeAdvanced(theirSplit.params, 11);
      expect(mine).toEqual(theirs);
    }

    // Real anchor: match 60ab1e8f's healer mana reading ~10s before death.
    const manaLine =
      '7/19/2026 04:19:05.269-4  SPELL_CAST_SUCCESS,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x10511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,415388,"回收复用",0x2,Player-57-0E0CB0B6,0000000000000000,383863,612340,3094,2975,3126,2385,0,0,0,545,273000,0,1262.06,1652.99,0,1.7406,298';
    const manaParams = rawStreams.splitRawLine(manaLine)!.params;
    expect(rawStreams.extractManaFromAdvanced(manaParams, 11)).toEqual({
      mana: 545,
      manaMax: 273000,
    });

    // Dual-power pipe case ("9|0" Holy Power + Mana): mana is parallel index 1.
    const dualLine =
      '7/19/2026 04:10:57.390-4  SPELL_CAST_SUCCESS,Player-57-0E0CB0B6,"Minilay-Illidan-US",0x511,0x80000000,Player-11-0EAEB10E,"Bigbacktotem-Tichondrius-US",0x10512,0x80000000,156322,"永恒之火",0x6,Player-57-0E0CB0B6,0000000000000000,612340,612340,3012,2896,2605,2385,0,0,9|0,3|270177,5|273000,3|1500,1306.72,1681.85,0,4.9752,298';
    const dualParams = rawStreams.splitRawLine(dualLine)!.params;
    expect(rawStreams.extractManaFromAdvanced(dualParams, 11)).toEqual({
      mana: 270177,
      manaMax: 273000,
    });
  });

  it("门规的 LoS 容差仍由分析侧 export 派生,不是手抄的字面量", () => {
    // TIME_SLACK_SECONDS / POSITION_MAX_GAP_MS are private aliases inside
    // positioningScan.ts and cannot be imported, so all we can pin is the
    // derivation itself — the moment someone turns it back into a literal,
    // this goes red.
    const src = readRepo("packages/eval/src/quality/positioningScan.ts");
    expect(src).toMatch(/const TIME_SLACK_SECONDS = LOS_SWEEP_SLACK_S;/);
    expect(src).toMatch(/const POSITION_MAX_GAP_MS = LOS_SWEEP_GAP_MS;/);
    // Negative control: the two gap constants are deliberately unequal — do
    // not merge them just because both are called "gap".
    expect(positionSampling.INTERP_MAX_GAP_MS).not.toBe(
      positionSampling.LOS_SWEEP_GAP_MS,
    );
  });

  it("门规的 CC 上限与贴脸定义仍由分析侧 export 派生,不是手抄的字面量", () => {
    const src = readRepo("packages/eval/src/quality/positioningScan.ts");
    expect(src).toMatch(
      /const MAX_CC_CLAIM_YARDS = CC_MAX_PLAUSIBLE_RANGE_YARDS;/,
    );
    expect(src).toMatch(/const TRAINED_MAX_YARDS = HEALER_TRAINED_YARDS;/);
    // Negative control: cast range and the "trustworthy upper bound on a
    // recomputed distance" are deliberately unequal — three places each used
    // to carry their own number (40 / 45 / 50); do not merge them into one
    // just because all three called themselves "max CC distance".
    expect(positionSampling.CC_MAX_CAST_RANGE_YARDS).not.toBe(
      positionSampling.CC_MAX_PLAUSIBLE_RANGE_YARDS,
    );
    // The ordering is structurally guaranteed by the derivation (trustworthy
    // bound = cast range + observation slack); this only pins the direction.
    expect(positionSampling.CC_MAX_CAST_RANGE_YARDS).toBeLessThan(
      positionSampling.CC_MAX_PLAUSIBLE_RANGE_YARDS,
    );
  });

  it("makeRng 与 IndexEntry 在 packages/eval 里各只有一处声明", () => {
    // Types are erased at compile time, so single-source cannot be proven at
    // runtime by "importing the same object"; what CAN be pinned is "exactly
    // one declaration in the tree". Both have been hand-copied before (the RNG
    // into the calibration-set builder; IndexEntry copied four times, with only
    // the authoritative copy carrying ownerName).
    const declaringFiles = (pattern: RegExp): string[] =>
      evalSourceFiles().filter((f) => pattern.test(readRepo(f)));

    expect(declaringFiles(/\bfunction makeRng\b/)).toEqual([
      "packages/eval/src/ab/abCompareStats.ts",
    ]);
    expect(declaringFiles(/\binterface IndexEntry\b/)).toEqual([
      "packages/eval/src/corpus/buildCorpus.ts",
    ]);
  });

  it("后视偏差聚簇窗常量 = 30s,且 hindsightScan.ts 是直接 import 而非手抄字面量", () => {
    // hindsightViolations/HINDSIGHT_CLUSTER_SLACK_S are structurally single-
    // source already (hindsightScan.ts imports both from @gladlog/analysis,
    // see its header comment) — but the doc's row prose asserts "30s" in
    // words, and nothing pins that number against silent drift in the
    // exported constant. Pin it explicitly, and pin the import so a future
    // hand-copy (the exact failure mode CLAUDE.md's shared-predicate rule
    // exists to catch) turns this red.
    expect(hindsightLint.HINDSIGHT_CLUSTER_SLACK_S).toBe(30);
    const src = readRepo("packages/eval/src/quality/hindsightScan.ts");
    expect(src).toMatch(
      /import\s*\{[^}]*HINDSIGHT_CLUSTER_SLACK_S[^}]*\}\s*from\s*"@gladlog\/analysis"/s,
    );
    // Negative control: a stray hand-copied "30" elsewhere in the same file
    // parameterizing the cluster window would not be caught by the import
    // check above — assert there is exactly one declaration of the constant
    // in the whole eval tree (mirrors the makeRng/IndexEntry single-
    // declaration pin below).
    const declaringFiles = evalSourceFiles().filter((f) =>
      /\bconst HINDSIGHT_CLUSTER_SLACK_S\s*=/.test(readRepo(f)),
    );
    expect(declaringFiles).toEqual([]);
  });

  it("归档目录名与账本分片名出自同一个 dateKey 格式化", () => {
    for (const ms of [
      Date.UTC(2026, 7, 1, 0, 0, 0),
      Date.UTC(2026, 7, 1, 23, 59, 59),
      Date.UTC(2026, 0, 9, 12, 0, 0),
      Date.UTC(2025, 11, 31, 23, 0, 0),
    ]) {
      expect(archivePlan.matchDateKey(ms)).toBe(archiveLedger.dateKeyOf(ms));
    }
  });

  // The own-log archiver decides "is this a log I should upload" in
  // corpus-tools, while the names it must recognise are minted in
  // log-pipeline. Neither package can import the other's predicate, so pin the
  // relation: everything outputNameFor produces must pass isOwnLogName.
  it("自有日志归档的收件判据认得 collector 产出的全部命名", () => {
    for (const ref of [
      {
        logFileName: "WoWCombatLog-082526_200755.txt",
        hostname: "win-pc",
        gen8: "02c540d0",
      },
      {
        logFileName: "WoWCombatLog-042126_002657.txt",
        hostname: "mac-mini",
        gen8: "82bb77ca",
      },
      // logFileName without the .txt suffix — outputNameFor tolerates it.
      {
        logFileName: "WoWCombatLog-061426_015229",
        hostname: "win-pc",
        gen8: "deadbeef",
      },
    ]) {
      const name = collectLogs.outputNameFor(ref as never);
      expect(ownLogArchive.isOwnLogName(name)).toBe(true);
    }
    // Negative control, so the assertion above cannot silently pass on a
    // predicate that accepts everything.
    expect(ownLogArchive.isOwnLogName("manifest.json")).toBe(false);
  });

  it("战报曲线的指标组成 == 榜单 meterValue 的组成(治疗含吸收)", () => {
    // Both halves pinned. METRIC_BASES eats events, meterValue eats totals, so
    // they cannot be one expression — but if either side stops counting
    // absorbs as healing, the chart's bars and the leaderboard bar right next
    // to them start printing different numbers for the same player.
    expect(flowSeries.METRIC_BASES).toEqual({
      damage: ["damageDone"],
      healing: ["healingDone", "absorbsDone"],
      taken: ["damageTaken"],
      healed: ["healingTaken", "absorbsTaken"],
    });
    // The leaderboard half, read off its source: `mode === "healing"` must
    // still add absorbsDone. A literal rewrite there turns this red.
    const src = readRepo(`${D}/derive/meterRows.ts`);
    expect(src).toMatch(/r\.healingDone \+ r\.absorbsDone/);
    expect(src).toMatch(/mode === "damage"\s*\n?\s*\? r\.damageDone/);
    // Third consumer (2026-08-17): the Markdown export's 治疗 column used to
    // read `healingDone` alone, so a Discipline priest's whole shield output
    // vanished from the export while the on-screen leaderboard right above it
    // counted it (b6057f93 round 3: 6,846,504 → 3,908,949, rank 1 → 2). It now
    // calls `meterValue`; a field pick there turns this red.
    const exp = readRepo(`${D}/derive/exportReport.ts`);
    expect(exp).toMatch(/\$\{meterValue\(r, "healing"\)\}/);
    expect(exp).not.toMatch(/\$\{r\.healingDone\}/);
    // Negative control: the two heal-side bases are distinct facts and must
    // not be collapsed into one just because both end up in 治疗.
    expect(flowSeries.METRIC_BASES.healing[0]).not.toBe(
      flowSeries.METRIC_BASES.healing[1],
    );
  });

  it("时间窗边界只有一处比较:eventInRange 与 msInRange 在边界上一致", () => {
    const m = { startTime: 1_000_000 };
    const range = { fromS: 10, toS: 20 };
    const inMs = reportTimeRange.msInRange(m, range);
    const inEvent = reportTimeRange.eventInRange(m, range);
    for (const ms of [
      m.startTime + 9_999, // just outside
      m.startTime + 10_000, // inclusive lower bound
      m.startTime + 15_000,
      m.startTime + 20_000, // inclusive upper bound
      m.startTime + 20_001, // just outside
    ]) {
      expect(inEvent({ timestamp: ms }), String(ms)).toBe(inMs(ms));
    }
    // Boundaries are inclusive on BOTH ends — a half-open window would silently
    // drop an event landing exactly on the edge of a chosen kill window.
    expect(inMs(m.startTime + 10_000)).toBe(true);
    expect(inMs(m.startTime + 20_000)).toBe(true);
    // The defensive branch lives only on the event shape, on purpose.
    expect(inEvent({})).toBe(true);
  });
});

describe("谓词索引:分析产出 X ⇄ 门规验证 X", () => {
  it("经 fmtTime + renderedWindowSeconds 渲染的窗口,门规零违规", () => {
    const lines: string[] = [];
    const raw: [number, number][] = [];
    for (let from = 0; from < 400; from += 37) {
      for (const d of [0.1, 0.5, 0.9, 3.4, 9.6, 18.2]) {
        const to = from + 0.4 + d;
        raw.push([from + 0.4, to]);
        lines.push(
          `${renderGrid.fmtTime(from + 0.4)}–${renderGrid.fmtTime(to)} (${renderGrid.renderedWindowSeconds(from + 0.4, to)}s)`,
        );
      }
    }
    expect(promptQualityCheck.checkWindowSpanConsistency(lines)).toEqual([]);

    // Negative control: labelling the span by rounding the raw fractional
    // seconds must be caught by the gate — proof the case above is not a no-op.
    const naive = raw.map(
      ([f, t]) =>
        `${renderGrid.fmtTime(f)}–${renderGrid.fmtTime(t)} (${Math.round(t - f)}s)`,
    );
    expect(
      promptQualityCheck.checkWindowSpanConsistency(naive).length,
    ).toBeGreaterThan(0);
    // A decimal label is gated too (2026-09-25: [STACKED DEFENSIVES]
    // printed the raw 1-dp overlap and the integer-only regex never saw it).
    expect(
      promptQualityCheck.checkWindowSpanConsistency(["0:34–0:38 (4.3s)"]),
    ).toHaveLength(1);
  });

  it("`free X of Ys`:fmtWholeSecondsOrZero 印出的每一种写法,门规都读得回来", () => {
    // the producer's line (healerOffenseAnalysis): free time capped at the
    // rendered window, printed through fmtWholeSecondsOrZero
    const line = (free: number, from: number, to: number) => {
      const windowS = renderGrid.renderedWindowSeconds(from, to);
      return `  [KILL WINDOW] ${renderGrid.fmtTime(from)}–${renderGrid.fmtTime(to)} on X: free ${renderGrid.fmtWholeSecondsOrZero(Math.min(free, windowS))} of ${windowS}s, team min HP 50%.`;
    };
    const lines = [0, 0.3, 0.49, 0.5, 1.3, 2.3, 7.6, 20.6].map((free) =>
      line(free, 40.1, 60.7),
    );
    expect(lines.some((l) => l.includes("free <1s of 20s"))).toBe(true);
    expect(lines.some((l) => l.includes("free 0s of 20s"))).toBe(true);
    expect(promptQualityCheck.checkFreeOfWindowConsistency(lines)).toEqual([]);
    // every printed slot round-trips to the number it rounded to
    for (const free of [0, 0.3, 0.5, 7.6])
      expect(
        renderGrid.parseWholeSeconds(renderGrid.fmtWholeSecondsOrZero(free)),
      ).toBe(Math.round(free));

    // Negative controls: the uncapped rounding the gate was written for, and
    // a slot written outside the shared formatter.
    expect(
      promptQualityCheck.checkFreeOfWindowConsistency([
        "  [KILL WINDOW] 0:40–1:00 on X: free 21s of 20s, team min HP 50%.",
      ]),
    ).toHaveLength(1);
    expect(
      promptQualityCheck.checkFreeOfWindowConsistency([
        "  [KILL WINDOW] 0:40–1:00 on X: free 0.3s of 20s, team min HP 50%.",
      ]),
    ).toHaveLength(1);
  });

  it("取自 toSortedFinite 的百分位,门规零违规", () => {
    const pool = [500, NaN, 100, 900, Infinity, 300, 700, NaN, 200];
    const sorted = stats.toSortedFinite(pool);
    const at = (q: number): number =>
      sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    const line = `Restoration Druid (n=${sorted.length}): p50 ${at(0.5)}k | p90 ${at(0.9)}k`;
    expect(promptQualityCheck.checkPercentileMonotonicity([line])).toEqual([]);

    // Negative control: this is what the mis-ordering looks like when NaN is
    // not filtered before sort (shape measured on 2026-07-20).
    expect(
      promptQualityCheck.checkPercentileMonotonicity([
        "Marksmanship Hunter (n=87): p50 214k | p90 65k",
      ]).length,
    ).toBeGreaterThan(0);
  });

  it("HEALER_TRAINED 的 closest 距离,门规零违规(采样刻意不同参,方向由此钉住)", () => {
    const { lines } = healerTrainedFixture();
    const { claims } = positioningScan.extractGeoClaims(lines.join("\n"));
    // Both camped claims must be extracted, otherwise everything below no-ops
    const trained = claims.filter((c) => c.kind === "TRAINED");
    expect(trained).toHaveLength(2);
    expect(
      positioningScan.checkGeoClaims(claims, trainedCtx()).violations,
    ).toEqual([]);

    // If the two sides in fact sampled identically, the case above would be a
    // no-op. This conversely pins "the gate really does see the sub-second dip
    // the producer cannot": the producer claims 7.5yd (whole seconds), the gate
    // observes 6.0yd (half seconds).
    // The criterion is claim < gateMin − max(3, 0.25·claim), so for a 3.5yd
    // claim:
    //   gateMin = 6.0 (the gate's fine grid) → 3.5 < 3.0 is false → pass;
    //   gateMin = 7.5 (if the gate degraded to whole seconds) → 3.5 < 4.5 is
    //   true → violation.
    // So "3.5 passes" is equivalent to asserting gateMin < producerClaim, i.e.
    // the two sides really are parameterized differently.
    expect(trained[0].distanceYards).toBe(7.5);
    expect(
      positioningScan.checkGeoClaims(
        [{ ...trained[0], distanceYards: 3.5 }],
        trainedCtx(),
      ).violations,
    ).toEqual([]);
  });

  it("反向对照:用错窗口采样出的 closest 会被门规抓住", () => {
    // In the fixture the healer is camped to a closest 6.0yd (sub-second)
    // during 0:10–0:31, and only truly camped to 1yd during 0:40–0:51.
    // Pinning the later segment's closest distance onto the earlier one is
    // exactly the shape of "sampled the wrong window".
    const { claims } = positioningScan.extractGeoClaims(
      healerTrainedFixture().lines.join("\n"),
    );
    const trained = claims.filter((c) => c.kind === "TRAINED");
    const wrongWindow = {
      ...trained[0],
      distanceYards: trained[1].distanceYards,
    };
    const violations = positioningScan.checkGeoClaims(
      [wrongWindow],
      trainedCtx(),
    ).violations;
    expect(violations.map((v) => v.code)).toEqual(["G2_TRAINED_DISTANCE"]);
  });

  it("HP 查询时刻先归渲染网格,同秒才不会出现两个 HP", () => {
    // toRenderSecond IS fmtTime's rounding rule — as long as both render paths
    // snap to the grid first, a single displayed second can only have one
    // sample instant (the premise of the same-second HP gate).
    for (const t of [0, 0.4, 7.9, 42.4, 59.999, 60, 125.5]) {
      expect(renderGrid.fmtTime(t)).toBe(
        renderGrid.fmtTime(renderGrid.toRenderSecond(t)),
      );
    }
  });

  it("crisis-no-response 渲染出的参照数字,门规零违规;改动 refDeathNoResp 会被抓住(反向对照)", () => {
    // Same lookup the product renders from and the gate re-derives from —
    // one call, both sides consume its output (CLAUDE.md shared-predicate
    // rule; docs/predicate-index.md's crisisDecisionPoints/behaviorPrior rows).
    const ref = behaviorPrior.lookupBehaviorPrior("3v3", "healer", 0.25);
    expect(ref).not.toBeNull();
    const facts: Record<string, string> = {
      t: "42",
      unit: "Healer-Realm-US",
      hpPct: "35",
      dmg2sPct: "25",
      attackers: "2",
      burst: "yes",
      refNNoResp: String(ref!.nNoResp),
      refDeathNoResp: String(ref!.deathNoRespPct),
      refNResp: String(ref!.nResp),
      refDeathResp: String(ref!.deathRespPct),
      refOutcome: behaviorPrior.outcomePhrase(ref!.outcome),
      refOutcomeKey: ref!.outcome,
      refTop: ref!.top.map(([k, v]) => `${k} ${v}%`).join("; "),
      cellKey: ref!.cellKey,
      fellBack: ref!.fellBack ? "yes" : "no",
    };
    const factsStr = Object.entries(facts)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    const line = `  - id=crisis-no-response:1:42 type=crisis-no-response t=42s units=Healer-Realm-US facts={${factsStr}}`;
    expect(promptQualityCheck.checkBehaviorPriorConsistency([line])).toEqual(
      [],
    );

    // Negative control: mutate refDeathNoResp only — must be exactly one
    // failure, proof the case above is not a no-op.
    const mutatedFacts = {
      ...facts,
      refDeathNoResp: String(Number(facts.refDeathNoResp) + 1),
    };
    const mutatedFactsStr = Object.entries(mutatedFacts)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    const mutatedLine = `  - id=crisis-no-response:1:42 type=crisis-no-response t=42s units=Healer-Realm-US facts={${mutatedFactsStr}}`;
    expect(
      promptQualityCheck.checkBehaviorPriorConsistency([mutatedLine]),
    ).toHaveLength(1);
  });

  it("kick-eaten t 经 fmtFactTime 渲染,与 fmtTime 渲染的 [KICK] 标记同一渲染秒,门规零违规(反向对照:fmtFactNum 会把 x.95–x.99 舍入进下一秒)", () => {
    // Real analysis-side atSeconds values with fractional parts that
    // fmtFactNum's toFixed(1) rounds UP past a whole-second boundary — the
    // exact 2026-08-30 kick-eaten defect shape (20/209 on the A/B corpus).
    const atSecondsSamples = [9.96, 8.9, 30.5, 70.2, 119.5, 208.96];
    const lines: string[] = [];
    for (const atSeconds of atSecondsSamples) {
      const floored = renderGrid.toRenderSecond(atSeconds);
      lines.push(
        `  - id=kick-eaten:P1:${floored} type=kick-eaten t=${factFormat.fmtFactTime(atSeconds)}s units=Me/Rogue facts={t=${factFormat.fmtFactTime(atSeconds)}, interrupted=Heal, kick=Kick, source=Rogue, lockout=3.0}`,
      );
      lines.push(
        `${renderGrid.fmtTime(atSeconds)}  [KICK]   1(Rogue) interrupted 2(Priest)'s Heal (Kick)`,
      );
    }
    expect(promptQualityCheck.checkMenuTRenderGrid(lines)).toEqual([]);

    // Negative control: render the SAME facts.t with the old fmtFactNum
    // (round, not floor) instead — must be caught, one failure per sample
    // whose fractional part actually crosses the boundary (9.96 and 208.96
    // here; the others are already exact tenths and round to themselves).
    const naiveLines: string[] = [];
    for (const atSeconds of atSecondsSamples) {
      naiveLines.push(
        `  - id=kick-eaten:P1:x type=kick-eaten t=${factFormat.fmtFactNum(atSeconds)}s units=Me/Rogue facts={t=${factFormat.fmtFactNum(atSeconds)}, interrupted=Heal, kick=Kick, source=Rogue, lockout=3.0}`,
      );
      naiveLines.push(
        `${renderGrid.fmtTime(atSeconds)}  [KICK]   1(Rogue) interrupted 2(Priest)'s Heal (Kick)`,
      );
    }
    const naiveFails = promptQualityCheck.checkMenuTRenderGrid(naiveLines);
    expect(naiveFails).toHaveLength(2); // 9.96 -> 10.0 and 208.96 -> 209.0
  });
});

// ---------------------------------------------------------------------------
// Feature flag state — the doc's `## Feature flag state` table, asserted
// against the running values.
// ---------------------------------------------------------------------------
//
// Why a separate, column-parsed table instead of prose in the index rows: on
// 2026-08-15 four candidate flags were flipped to true and six statements
// across the repo kept saying "default off" — including two rows of this very
// document, in both languages. The old test only pinned that a symbol exists,
// so none of it went red. Matching English prose was considered and rejected:
// synonyms slip through, the Chinese doc cannot match an English pattern, and
// a prose matcher stops matching exactly when the wording is edited.

// A string-valued flag is listed with its value in double quotes
// (`\`"timeline"\``); none is registered today (GH #150 D3 removed
// `TIMELINE_LINE_FLAGS`).
const FLAG_REGISTRIES: Record<string, Record<string, boolean | string>> = {
  CANDIDATE_TYPE_FLAGS,
  PRODUCTION_FACT_CONFIG,
};

const FLAG_BEGIN = "<!-- flag-state:begin -->";
const FLAG_END = "<!-- flag-state:end -->";
/** `| \`REGISTRY.key\` | \`true|false|"str"\` |` — the first two columns only. */
const FLAG_ROW =
  /^\|\s*`([A-Z_][A-Z0-9_]*)\.([A-Za-z_$][\w$]*)`\s*\|\s*`(true|false|"[^"`]*")`\s*\|/gm;

interface FlagRow {
  registry: string;
  key: string;
  expected: boolean | string;
}

function docFlagRows(docPath: string): FlagRow[] {
  const doc = readRepo(docPath);
  const from = doc.indexOf(FLAG_BEGIN);
  const to = doc.indexOf(FLAG_END);
  if (from < 0 || to < 0 || to <= from) {
    throw new Error(`${docPath} 缺少 flag-state 标记对`);
  }
  const body = doc.slice(from + FLAG_BEGIN.length, to);
  return [...body.matchAll(FLAG_ROW)].map((m) => ({
    registry: m[1]!,
    key: m[2]!,
    expected:
      m[3] === "true" ? true : m[3] === "false" ? false : m[3]!.slice(1, -1),
  }));
}

describe("特性开关状态:文档写的就是运行时的", () => {
  const EN_DOC = "docs/predicate-index.md";
  const ZH_DOC = "docs/predicate-index.zh-CN.md";
  const rows = docFlagRows(EN_DOC);

  it("表非空(标记对存在且至少解析出一行)", () => {
    expect(rows.length).toBeGreaterThan(0);
  });

  it("中英两版列出同一批开关,顺序也相同", () => {
    expect(docFlagRows(ZH_DOC)).toEqual(rows);
  });

  it("每个注册表的所有开关都登记了,没有漏网的", () => {
    for (const [name, registry] of Object.entries(FLAG_REGISTRIES)) {
      const listed = rows.filter((r) => r.registry === name).map((r) => r.key);
      expect([...listed].sort()).toEqual(Object.keys(registry).sort());
    }
  });

  it.each(rows.map((r) => [`${r.registry}.${r.key}`, r] as [string, FlagRow]))(
    "%s",
    (_name, row) => {
      const registry = FLAG_REGISTRIES[row.registry];
      expect(registry).toBeDefined();
      expect(registry![row.key]).toBe(row.expected);
    },
  );
});

// Check the renderer source, not a second hand-maintained tag list. Static
// timestamp templates and named tag constants cover rare rows absent from
// a given log. Dynamic tags are checked on rendered captures as well.
it("producer primary tags are registered", () => {
  const tags = new Set<string>(Object.values(grammar.CARRIER_TAGS));
  for (const dir of ["context", "context/timelineSections", "utils"]) {
    for (const name of readdirSync(join(REPO_ROOT, A, dir))) {
      if (
        !name.endsWith(".ts") ||
        name.includes(".test.") ||
        name === "promptCarrierGrammar.ts"
      )
        continue;
      const src = readRepo(join(A, dir, name));
      for (const m of src.matchAll(
        /(?:\$\{fmtTime\([^\n]*?\)\}\s+|\blabel:\s*"|\bconst line = `|\b[A-Z_]+_TAG\s*=\s*")(?<tag>\[[A-Z][A-Z ?/-]*\])/g,
      ))
        tags.add(m[1]);
      // Kit status markers follow the ability name or stand alone.
      if (name === "resourceSnapshot.ts")
        for (const m of src.matchAll(
          /(?:\${(?:cd\.spellName|t\.label)}|") (\[[A-Z]+\])[`"]/g,
        ))
          tags.add(m[1]);
    }
  }
  expect([...grammar.TIMELINE_TAGS].filter((t) => !tags.has(t))).toEqual([]);
  expect([...tags].filter((t) => !grammar.TIMELINE_TAGS.has(t))).toEqual([]);
});

it("registered menu reader types match producer and consumer keys", () => {
  const readers = [
    ...readRepo(join(E, "quality/promptQualityCheck.ts")).matchAll(
      /menuItem\("([^"]+)"/g,
    ),
  ].map((m) => m[1]);
  expect(new Set(readers)).toEqual(new Set(Object.keys(grammar.MENU_TYPES)));
});
