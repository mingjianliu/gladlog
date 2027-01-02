// @gladlog/analysis public API.
// Entry shape: legacy (@gladlog/parser-compat); the type design allows future
// native StoredMatch-shaped utils to coexist and be migrated one util at a time
// (a concession from the 4a spec debate).
export * from "./context/buildMatchContext";
export { classMetadata } from "./data/classSpells";
export { spellClassMap } from "./data/drCategories";
export {
  analysisDataEpoch,
  analysisDataReady,
  ensureAnalysisData,
} from "./data/ensure";
export {
  HEALING_VERDICTS,
  type HealingVerdict,
  healingVerdictDomain,
  healingVerdictOf,
  healingVerdictZh,
} from "./data/healingVerdicts";
export {
  type IMitigationEntry,
  MITIGATION_OVERRIDES,
  MITIGATION_TABLE,
  NO_MITIGATION_IDS,
} from "./data/mitigationData";
export { OBSERVED_SPELL_IDS } from "./data/observedSpellIds";
export { SPEC_ICONS } from "./data/specIconsGenerated";
export { isKickSpellId, SPELL_CATEGORIES } from "./data/spellCategories";
export {
  ensureSpellNames,
  getEnglishSpellName,
  spellNamesReady,
} from "./data/spellEffectData";
export { SPELL_EFFECT_OVERRIDES } from "./data/spellEffectOverrides";
export { SPELL_ICONS_GENERATED } from "./data/spellIconsGenerated";
export { default as spellIdLists } from "./data/spellIdLists";
export { englishNameIndex } from "./data/spellNameLookup";
export { SPELL_NAME_STOPWORDS } from "./data/spellNameStopwords";
export { SPELL_NAMES_ZH_GENERATED } from "./data/spellNamesZh";
export { ccSpellIds, trinketSpellIds } from "./data/spellTags";
export { SpellTag } from "./data/spellTypes";
export { getTalentNames } from "./data/talentNames";
export { ensureTalentData, nodeMaps } from "./data/talentStrings";
export { zoneMetadata } from "./data/zoneMetadata";
export * from "./utils/auraIntervals";
export * from "./utils/burstLedger";
// The marker the timeline appends to a cooldown aura no press put up; the
// desktop cards swap it for a translated label.
export { NO_PRESS_SUFFIX } from "./utils/offensiveAuraOccurrences";
export {
  ADAPTATION_TRIGGER_AURA_ID,
  pvpTrinketUses,
} from "./utils/pvpTrinketUses";
// the hostile-source set every cannot-cast reader passes (death-kill F-M1:
// the desktop death recap asks the same predicate as the prompt)
export { enemySourceIds } from "./utils/cannotCastIntervals";
export * from "./utils/castCancels";
// the companion-row predicate (Germination's 774, Evangelism's Radiance): the
// desktop cast lanes drop the same rows as the prompt's cast lines (GH #187)
export { allyCopyRecipient, isAllyCopyWallId } from "./utils/allyCopyWall";
export { castBarOutcomesOf, castCompletionTimes, interveningCastPress, JUKE_LOOKBACK_MS } from "./utils/castBarOutcomes";
export { isAutoEffectRow, isCompanionCastRow, noPressForUnit } from "./utils/castPress";
export * from "./utils/ccBreakAnalysis";
export * from "./utils/ccBreaks";
export * from "./utils/ccTrinketAnalysis";
export * from "./utils/cooldowns";
export * from "./utils/counterfactual";
export * from "./utils/dampening";
export * from "./utils/deathOutcomeAnalysis";
export * from "./utils/dispelAnalysis";
export * from "./utils/dispelKind";
export * from "./utils/dpsMetrics";
export * from "./utils/drAnalysis";
export * from "./utils/enemyCDs";
export * from "./utils/enemyCompArchetype";
export { immunitySchoolWords } from "./utils/enemyDefensives";
export * from "./utils/healerExposureAnalysis";
export * from "./utils/healerOffenseAnalysis";
export * from "./utils/healingGaps";
export * from "./utils/incomingPressure";
export * from "./utils/kickAudit";
export * from "./utils/killAttempts";
export * from "./utils/killWindowTargetSelection";
export * from "./utils/offensiveWindows";
export * from "./utils/outgoingCcChains";
export { overgrowthBundleRowsOf } from "./utils/overgrowthBundle";
export * from "./utils/positionSampling";
export * from "./utils/rawStreams";
export * from "./utils/refusedPressVisibility";
export * from "./utils/renderGrid";
export { buildRescueState } from "./utils/rescueState";
export { decidingDeath, roundEndMs } from "./utils/roundEnd";
export { roundState, type UnitSnapshot,withoutAbsorption } from "./utils/roundState";
// pipeline T490 / T507: where the analysed round is over (the first untraded
// death or a leave) and the round cut there — the desktop readers' source
export {
  combatUpToRoundOver,
  cutOfRound,
  type IRoundOver,
  prepareAnalysedRound,
  rawStreamsInRound,
  roundOver,
} from "./utils/arenaLeave";
export {
  attachStackRound,
  dropsUnknown,
  onStackError,
  stackSetting,
  toldOf,
} from "./utils/stackReadiness";
export * from "./utils/stats";
export * from "./utils/talentOwnership";
export {
  ensureHeroTalents,
  heroBuildGroupOf,
  heroTreeNames,
} from "./utils/talents";
export * from "./utils/threatAssessment";
// Geometry primitives (used by the positioning grounding scanner, backlog #3)
export { chargeOn } from "./analysis/accusedButtons";
export * from "./analysis/candidateFindings";
export * from "./analysis/candidates/deathRecapReasons";
export * from "./analysis/types";
export * from "./compare/buildExemplarLedPrompt";
export * from "./compare/cellLookup";
export * from "./compare/claimChecker";
export * from "./compare/corpusTypes";
export * from "./compare/metricRevisions";
export * from "./compare/verifiedComparison";
export { arenaObstacles } from "./data/arenaGeometry";
export type { IExtractedRotations } from "./utils/crisisEvents";
export { extractRotations } from "./utils/crisisEvents";
export type { IHealerMetrics } from "./utils/healerMetrics";
export {
  computeCDResponseLatency,
  computeHealerMetrics,
} from "./utils/healerMetrics";
export {
  distanceBetween,
  getUnitPositionAtTime,
  hasLineOfSight,
  type IPosition,
  losSweepInSight,
} from "./utils/losAnalysis";
export * from "./utils/positionAnalysis";
// P1/P2 起爆候选开关(2026-08-15,Task 6 A/B harness):候选类型开关本身没有
// index.ts 导出口(candidateFindings.test.ts 用同包内相对路径直接翻转),但 A/B
// harness 按设计（candidateTypeFlags.ts 头部注释）活在 packages/desktop/scripts
// 下,跨包边界翻转开关只能靠公开导出——这一行就是那个口子，没有派生任何新逻辑。
export * from "./analysis/auditFindings";
export * from "./analysis/buildFindingsPrompt";
export * from "./analysis/causalLint";
export * from "./analysis/deepDive";
export * from "./analysis/findingCategories";
export * from "./analysis/findingsCount";
export * from "./analysis/hindsightLint";
export * from "./analysis/parseModelJson";
export * from "./analysis/rosterLint";
export * from "./analysis/spellNameZhLint";
export {
  METRIC_LABELS,
  METRIC_LOWER_IS_BETTER,
  metricLabel,
  metricScore,
  VERDICT_LABELS,
  verdictLabel,
} from "./compare/metricLabels";
export { CANDIDATE_TYPE_FLAGS } from "./data/candidateTypeFlags";
// The candidate type registry (GH #76): one table, every liveness consumer
// derives from it — the desktop's mistake-card exemptions included.
export {
  CANDIDATE_TYPE_REGISTRY,
  CANDIDATE_TYPE_STRINGS,
  type CandidateTypeEntry,
  type CandidateTypeStatus,
  type CandidateTypeSurface,
  CARD_TYPES,
  MENU_ONLY_TYPES,
  RETIRED_TYPES,
} from "./data/candidateTypeRegistry";
export { OFF_GCD_SPELL_IDS } from "./data/offGcdGenerated";
// Lane pressure/exposure (backlog #4): the damage-spike threshold shared by
// the prompt and the lanes (single-source, see context/timelineHelpers.ts).
export * from "./context/peakSpikePlacement";
export * from "./context/resLedgerPrune";
export {
  DMG_SPIKE_THRESHOLD,
  dmgSpikeWindowsOf,
} from "./context/timelineHelpers";
export * from "./data/kickedSpellCategories";
export { sampleBoundary } from "./utils/binarySearch";
export { CD_INSTANT_SLACK_S } from "./utils/cooldowns";
export { createRoundDefense, DefensiveState } from "./utils/defensiveLifecycle";
export * from "./utils/externalDamage";
export { analyzeMitigationTiming, type MitigationTimingOptions, type MitigationTimingReport } from "./utils/mitigationTiming";
export { peerMedallionWindows } from "./utils/peerMedallion";
export { isAutomaticRoundEffect } from "./utils/rescueState";
export { IMMEDIATE_EFFECT_MS, roundEvidence } from "./utils/roundEvidence";
export { ROUND_RISK_HORIZON_SECONDS, ROUND_RISK_LOCATE_SECONDS, roundRiskHealth } from "./utils/roundRisk";
export { makeEventHealthReader } from "./utils/roundSamples";

// The heavy readers are imported only by their workers.
export type { ActionReview } from "./actionWindows/inspect";
export {
  COMPUTED_COLUMNS,
  type ComputedTable,
  type FactCell,
  type FactTable,
  type FactUnit,
  LOG_COLUMNS,
  type LogTable,
  MATCH_FACTS_SCHEMA_VERSION,
  type RoundFacts,
} from "./matchFacts/types";
