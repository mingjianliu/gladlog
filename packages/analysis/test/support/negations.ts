/**
 * negations.ts — every sentence of the product that says none of a set of
 * buttons was to be had ("no major defensives", "all on CD", "none ready").
 * One undecided button in the set takes the sentence away: under the policy
 * that says nothing of an unknown, each has to ask for one first.
 * `test/negations.test.ts` finds the strings and holds them to this table.
 */
export const NONE_OF =
  /\b(?:no|none|nothing|neither|nobody)\b[^.;|]*\b(?:CDs?|cooldowns?|trinket|defensives?|interrupt|walls?|gap-closer|avoidance|immunity|to press)\b|\ball on CD\b|\bnone tracked\b|\blists none\b|\bno [^.;|]*ready\b|没有[^。;]*(?:技能|饰品|减伤|打断)|无(?:可用|大招|减伤)/i;

/** What takes the sentence away, or why nothing has to:
 *  - `guard`: the name of what is asked, which stands in the same function or
 *    in what hands it the set;
 *  - `log`: it is about presses or rows the log has or has not;
 *  - `kit`: about what the player has at all, not about in hand;
 *  - `words`: a rule or a legend for the model, a parser of a line;
 *  - `dead`: no caller in the product. */
export type How =
  | { guard: string; in?: string }
  | { log: true }
  | { kit: true }
  | { words: true }
  | { dead: true };

/** file#function → how, one row for all its sentences */
export const NEGATIONS: Record<string, How> = {
  "analysis/src/analysis/candidateFindings.ts#kickEatenEvents": { guard: "k.kickerFactsUntold" },
  "analysis/src/analysis/candidateFindings.ts#KICK_OUTRANGE_YES": { guard: "outRangeFact({ ...k, ...w }", in: "analysis/src/analysis/candidateFindings.ts" },
  "analysis/src/analysis/saveAllocationDecisions.ts#selfSaveWords": { guard: "notRead" },
  "analysis/src/context/timelineSections/ownerCd.ts#emitOwnerCdEntries": { guard: "ccdUntold" },
  "analysis/src/utils/healerExposureAnalysis.ts#formatHealerExposureEntries": { guard: '"untold"' },
  "analysis/src/utils/healerOffenseAnalysis.ts#formatHealerOffenseForContext": { guard: "spanUntold: true as const", in: "analysis/src/utils/offensiveWindows.ts" },
  "analysis/src/utils/killWindowFacts.ts#buildDpsKillWindowLines": { guard: "spanUntold: true as const", in: "analysis/src/utils/offensiveWindows.ts" },
  "analysis/src/utils/killWindowFacts.ts#killWindowAcquittal": { guard: "offUntold" },
  "analysis/src/utils/killWindowFacts.ts#killWindowFactsSuffix": { guard: "offUntold" },
  "analysis/src/utils/killAttempts.ts#formatKillAttemptsForContext": { guard: "untold(", in: "analysis/src/utils/killWindowTargetSelection.ts" },
  "analysis/src/utils/killWindowTargetSelection.ts#fmtTier": { guard: "untold(" },
  "analysis/src/utils/positionAnalysis.ts#formatPositionEventsForContext": { guard: "ownerDefensiveAvailable === undefined" },
  "desktop/src/shared/i18n/en/reportReplay.ts#enReportReplay": { guard: "spanUntold: true as const", in: "analysis/src/utils/offensiveWindows.ts" },
  "analysis/src/context/kitUnusedNote.ts#KIT_UNUSED_LEGEND": { words: true },
  "analysis/src/context/timelineSections/formatTimeline.ts#timelineLegendLines": { words: true },
  "analysis/src/analysis/channelNote.ts#channelNote": { log: true },
  "analysis/src/analysis/phraseParts.ts#renderPhraseEn": { log: true },
  "analysis/src/context/matchNarrative.ts#buildMatchArcStructured": { log: true },
  "analysis/src/utils/burstLedger.ts#NO_ALLY_CD_ON_HOLDER": { log: true },
  "desktop/src/shared/i18n/en/reportCards.ts#enReportCards": { log: true },
  "desktop/src/shared/i18n/en/reportAi.ts#enReportAi": { log: true },
  "desktop/src/shared/i18n/en/roundPanels.ts#enRoundPanels": { log: true },
  "analysis/src/context/resourceSnapshot.ts#buildPlayerLoadout": { kit: true },
  "analysis/src/utils/ccTrinketAnalysis.ts#formatCCTrinketForContext": { kit: true },
  "analysis/src/utils/healerOffenseAnalysis.ts#computeContestedTradeFacts": { kit: true },
  "analysis/src/utils/healerOffenseAnalysis.ts#CONTESTED_INSTANT_TEXT": { kit: true },
  "analysis/src/utils/killAttempts.ts#NO_PRESSABLE_TRINKET_WORDS": { kit: true },
  "analysis/src/utils/replayCooldown.ts#makeReplayCooldown": { kit: true },
  "desktop/src/shared/i18n/en/reportDerive.ts#enReportDerive": { kit: true },
  "analysis/src/analysis/buildFindingsPrompt.ts#CD_WASTE_SHARED_LEGEND_NOTE": { words: true },
  "analysis/src/analysis/buildFindingsPrompt.ts#CHAIN_LEGENDS": { words: true },
  "analysis/src/analysis/buildFindingsPrompt.ts#NEW_CANDIDATE_LEGENDS": { words: true },
  "analysis/src/analysis/buildFindingsPrompt.ts#findingsPromptParts": { words: true },
  "analysis/src/analysis/decisionNotes.ts#decisionReview": { words: true },
  "analysis/src/analysis/deepDive.ts#buildDeepDivePrompt": { words: true },
  "analysis/src/analysis/pressOpportunities.ts#readPressOpportunityNote": { words: true },
  "analysis/src/analysis/pressOpportunities.ts#renderPressOpportunityNote": { words: true },
  "analysis/src/analysis/saveAllocationDecisions.ts#SAVES": { words: true },
  "analysis/src/analysis/saveAllocationDecisions.ts#parseSaveAllocationNote": { words: true },
  "analysis/src/context/buildMatchContext.ts#buildMatchContext": { words: true },
  "analysis/src/context/burstAnswered.ts#BURST_ANSWERED_CONTROL_LEGEND": { words: true },
  "analysis/src/context/burstAnswered.ts#BURST_ANSWERED_CONTROL_RULE_LEGEND": { words: true },
  "analysis/src/context/ccUse.ts#CC_USE_SECTION_HEADER": { words: true },
  "analysis/src/context/peelOptions.ts#PEEL_SECTION_HEADER": { words: true },
  "analysis/src/context/timelineSections/formatTimeline.ts#formatTimeline": { words: true },
  "analysis/src/context/timelineSections/offListPress.ts#OFF_LIST_PRESS_LEGEND": { words: true },
  "analysis/src/utils/killAttempts.ts#KILL_ATTEMPTS_HIDDEN_PRESS_LEGEND": { words: true },
  "analysis/src/utils/killAttempts.ts#KILL_ATTEMPTS_NO_TRINKET_LEGEND": { words: true },
  "analysis/src/utils/positionAnalysis.ts#KITED_SECTION_HEADER": { words: true },
  "analysis/src/utils/positionAnalysis.ts#STAYED_IN_SECTION_HEADER": { words: true },
  "analysis/src/utils/selfDefensiveMechanism.ts#INVISIBLE_LEGEND": { words: true },
  "analysis/src/utils/selfDefensiveMechanism.ts#TIMED_IMMUNITY_LEGEND": { words: true },
  "analysis/src/utils/cooldowns.ts#formatPanicDefensivesForContext": { dead: true },
  "analysis/src/utils/healerExposureAnalysis.ts#formatHealerCCReceivedForContext": { dead: true },
  "analysis/src/utils/killWindowTargetSelection.ts#fmtDefensives": { dead: true },
  "analysis/src/utils/killWindowTargetSelection.ts#formatKillWindowTargetSelectionForContext": { dead: true },
  "analysis/src/utils/offensiveWindows.ts#formatOffensiveWindowsForContext": { dead: true },
};
