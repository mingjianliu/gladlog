import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import {
  CombatUnitClass,
  CombatUnitReaction,
  LogEvent,
} from "@gladlog/parser-compat";

import { mateHitDuringCc } from "../context/observedConsequences";
import { type ExactMenuRows, KICK_CLAUSE_HEADS, MENU_TYPES } from "../context/promptCarrierGrammar";
import {
  OTHER_REFUSAL_REASONS,
  refusalWhy,
} from "../context/spellOutcomeLines";
import { dmgSpikeWindowsOf } from "../context/timelineHelpers";
import { ALTER_TIME_RETURN_ID } from "../context/timelineSections/alterTime";
import { isNotMajorDefensive } from "../data/abilityProfile";
import {
  lookupBacklashPrior,
  lookupBacklashWorth,
} from "../data/backlashDispelPrior";
import { lookupBehaviorPrior } from "../data/behaviorPrior";
import { lookupBurstWindowPrior } from "../data/burstWindowPrior";
import {
  BRACKET_TYPE_ALLOWLIST,
  CANDIDATE_TYPE_FLAGS,
} from "../data/candidateTypeFlags";
import {
  castAndEffectIds,
  castsOwningEffectAura,
  isCastOrEffect,
} from "../data/castEffectAuras";
import { costNormPhrase } from "../data/curatedAbilityFacts";
import { CORPUS_OBSERVED_DISPEL_IDS } from "../data/dispelObservedGenerated";
import { lookupKickPriorityPrior } from "../data/kickPriorityPrior";
import {
  componentForDamage,
  resolveMitigation,
  wallDoorPct,
} from "../data/mitigationComponents";
import { OFF_GCD_SPELL_IDS } from "../data/offGcdGenerated";
import { SELF_REMOVAL_BY_TYPE } from "../data/selfRemovals";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "../data/spellEffectData";
import {
  ENEMY_ONLY_SAVE_IDS,
  ENEMY_REDIRECT_SAVE_IDS,
} from "../data/spellIdLists";
import { schoolLockedBy, spellSchoolMask } from "../data/spellSchools";
import { lookupSyncWindowPrior } from "../data/syncWindowPrior";
import {
  type DecisionRecord,
  isDecisionTraceActive,
  traceDecision,
} from "../facts/decisionTrace";
import { absorbContributionsInWindow } from "../utils/absorbShields";
import {
  cutOfRound,
  prepareAnalysedRound,
  TRADE_WINDOW_MS,
} from "../utils/arenaLeave";
import { auraEndFromLog } from "../utils/auraEndCause";
import { buildAuraIntervals } from "../utils/auraIntervals";
import { isNoWallButtonOf } from "../utils/auraMasteryBranch";
import { bracketKey } from "../utils/bracketKey";
import {
  analyzeBurstLedger,
  burstDamageBySchoolOn,
  burstDamageEndSeconds,
  wallUpAtOpen,
} from "../utils/burstLedger";
import {
  actWindowFor,
  cannotCastIntervalsForSpells,
  controlLetsPress,
  enemySourceIds,
  healerLockIntervals,
  namedCannotCastIntervals,
  pressBlockedIntervalsForSpells,
} from "../utils/cannotCastIntervals";
import {
  CAST_INTERRUPTED_REASONS,
  type OwnerCastCancels,
  ownerCastCancels,
} from "../utils/castCancels";
import { isControlCast } from "../utils/castMissRows";
import { noPressForUnit, pressIdsMatch } from "../utils/castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "../utils/castRowLag";
import { STOPPED_JUST_BEFORE_S } from "../utils/castStopEvidence";
import {
  analyzePlayerCCAndTrinket,
  applicableCCAvoidanceIds,
  CC_AVOIDANCE_BUFF_SPELLS,
  CC_AVOIDANCE_FACT_ONLY_IDS,
  type ICCInstance,
  type IInterruptInstance,
  POST_KICK_WINDOW_S,
  postKickSeverityRank,
  renderedCcDuration,
  REPOSITIONING_SPELL_IDS,
} from "../utils/ccTrinketAnalysis";
import {
  stasisReleasePressesMs,
  stasisReplayHealedUnit,
} from "../utils/combatStates";
import {
  annotateDefensiveTimings,
  cdCanHelpAnotherUnit,
  cdEverReady,
  cdIsProcOnly,
  cdNeverSpent,
  cdReadiness,
  computePressureWindows,
  DEFENSIVE_TAGS,
  extractMajorCooldowns,
  type IMajorCooldownInfo,
  isAllyCastableDefensive,
  isHealerSpec,
  isMeleeSpec,
  isPassiveProcCast,
  isTeamSaveCD,
  kitSpellIdOf,
  kitSpellNameOf,
  kitSpellReadyAt,
  lockoutDebuffStopsPress,
  lockoutDebuffStopsPressAtDeath,
  lowestHpTroughInEventSpan,
  playerTalentIdSets,
  REACTION_WINDOW_S,
  sharesChargePool,
  specToString,
  talentReplacementsOf,
  unitCooldownEntry,
  unitCooldownLedger,
  unitCooldownOf,
  unitCooldownReadiness,
  unitCooldownThroughout,
  USABLE_WHILE_CONFUSED_SPELL_IDS,
  USABLE_WHILE_FEARED_SPELL_IDS,
} from "../utils/cooldowns";
import { computeDampening, dampeningReadersAt } from "../utils/dampening";
import {
  enemyTargetReaches,
  positionalWallReaches,
} from "../utils/deathOutcomeAnalysis";
import {
  createRoundDefense,
  type DefensiveState,
} from "../utils/defensiveLifecycle";
import {
  annotateMissedPurgesWithKillWindows,
  canRemoveAtWindow,
  expectedRemovalSpellIdsFor,
  type IMissedCleanseWindow,
  type IMissedPurgeWindow,
  occupancyWithin,
  reconstructDispelSummary,
  removalIdsInHandForWindow,
  removalSpellIdsFor,
  RESERVED_REMOVAL_IDS,
  REVERSE_MAGIC_SPELL_ID,
} from "../utils/dispelAnalysis";
import { drResetMsAt } from "../utils/drAnalysis";
import { reconstructEnemyCDTimeline } from "../utils/enemyCDs";
import {
  enemyDefDefersLabel,
  SCHOOL_LIMITED_IMMUNITY_IDS,
  wallTableIdOfAura,
} from "../utils/enemyDefensives";
import { kickCastSpellId } from "../utils/enemyInterrupts";
import {
  externalDamageForApplication,
  formatDuringExternalForOwner,
} from "../utils/externalDamage";
import { forcedMovesText } from "../utils/forcedDisplacement";
import { detectHealingGaps, type IHealingGap } from "../utils/healingGaps";
import {
  documentRecordsAttackSpell,
  isDeferralWall,
} from "../utils/incomingPressure";
import { fmtKickLockoutSeconds, kickTextLockEndMs } from "../utils/kickLockout";
import { extractKillAttempts } from "../utils/killAttempts";
import {
  analyzeKillWindowTargetSelection,
  matchMinHpPct,
  trinketReadiness,
  wallsAt,
} from "../utils/killWindowTargetSelection";
import { distanceBetween, getUnitPositionAtTime } from "../utils/losAnalysis";
import { computeOffensiveWindows } from "../utils/offensiveWindows";
import { petPressedSaveRows } from "../utils/petPressedSaves";
import {
  computeOwnerPositionEvents,
  type IPositionEvent,
  POSITION_MISTAKES,
  stayedInHadRealCost,
} from "../utils/positionAnalysis";
import { foldSamePressRows } from "../utils/pressRow";
import { isNoPlayerPressRow } from "../utils/pressRow";
import { recordProductionFailure } from "../utils/productionDiagnostics";
import { MEDALLION_SPELL_ID } from "../utils/pvpTrinketUses";
import {
  type CastFailedEvent,
  castFailedInWindow,
  type RawStreams,
} from "../utils/rawStreams";
import {
  provenNotPressed,
  refusedPressesVisible,
  type RefusedPressVisibility,
} from "../utils/refusedPressVisibility";
import { toRenderSecond } from "../utils/renderGrid";
import { affordableWithin, unaffordableIntervals } from "../utils/resourceAt";
import {
  computeRootReachability,
  type IRootInstance,
  rootReachProvenFact,
} from "../utils/rootReachability";
import { buildRosterSides } from "../utils/rosterSide";
import {
  playableEndMs,
  roundEndMs as roundEndOf,
  shuffleRoundEndMs,
  threesDecidedMs,
} from "../utils/roundEnd";
import {
  redirectSavesItsCaster,
  selfCastRedirectIsNoSave,
} from "../utils/selfDefensiveMechanism";
import { isSchoolLockExemptCast } from "../utils/spellMechanics";
import { RANGE_HITBOX_SLACK_YD } from "../utils/spellRange";
import {
  isCasterCentredSpell,
  PLACEHOLDER_RANGE_YD,
  spellRangeForCaster,
  spellRangeIsFloor,
  spellReachForCaster,
} from "../utils/spellRange";
import { getSpellSchoolName } from "../utils/spellSchools";
import {   aliveReading,
  dropsUnknown,
  gcdReading,
  MAYBE,
  PROVEN,
  reachReading,
  type Say,
  stackOn,
  stackReads,
  STANDING,
toldOf,
} from "../utils/stackReadiness";
import { medianFinite } from "../utils/stats";
import { getTalentAvoidanceTriggers } from "../utils/talentBehaviors";
import { firstDeathMs } from "../utils/unitDeath";
import { withVisionObscuredCauses } from "../utils/visionObscured";
import { roomFor } from "../utils/wholeLists";
import { accusing, applyUnknownPolicy, chargeOn } from "./accusedButtons";
import {
  burstWindowDecisionPoints,
  SELF_SAVE_ANSWER_IDS,
} from "./burstWindowDecisionPoints";
import {
  backlashDispelDecisionPoints,
  backlashDispelEvents,
  backlashDispelWindowEvents,
} from "./candidates/backlashDispel";
import { burstWindowResponseEvents } from "./candidates/burstWindowResponse";
import {
  saveCoversPressureOn,
  syncWindowRoundEndS,
} from "./candidates/cooldownTiming";
import {
  CD_HOARD_RESPONSE_S,
  cdHoardedEvents,
  countsAsTeamBurst,
  enemyHealerCcWindows,
  enemyHealerFactOnlyLocks,
  friendlyCrisisMomentInWindow,
  isDefensiveCdResponse,
  missedSyncWindowEvents,
  syncWindowCdFor,
} from "./candidates/cooldownTiming";
import { crisisNoResponseEvents } from "./candidates/crisisNoResponse";
import {
  deathSetupEvents,
  type DeathSetupParts,
  EXTERNAL_FREE_WINDOW_S,
  EXTERNAL_PRESS_WINDOW_S,
  externalCoversBeforeDeath,
  externalOutOfReachSpans,
  externalReachNotReadSpans,
  externalReachYd,
  externalUnusedEvents,
  type IExternalUnusedInput,
  questionableExternalEvents,
} from "./candidates/death";
import {
  KICK_RUN_SPEED_YD_S,
  kickPriorityDecisionPoints,
  kickPriorityMissedEvents,
  kickPriorityTeamEvents,
} from "./candidates/kickPriority";
import {
  COLD_SNAP_SPELL_ID,
  CYCLONE_SPELL_ID,
  DIVINE_SHIELD_SPELL_ID,
  ICE_BLOCK_SPELL_ID,
  type IStrategicHolder,
  MD_SPELL_ID,
  mdCycloneWindowEvents,
} from "./candidates/massDispel";
import { saveReachEvidence } from "./candidates/saveReachEvidence";
import {
  dropKeyRepeatRejects,
  filterIntentGuardEvidence,
  formatAttemptedFact,
  GCD_PROBE_S,
  INTENT_GUARD_GCD_S,
  NOT_READY_REASONS,
  ownerPressEvents,
  refusalReasonWords,
} from "./candidates/shared";
import { ownPressRows } from "./controlDecisions";
import { CRISIS_HP_PCT, crisisDecisionPoints } from "./crisisDecisionPoints";
import { defensiveAttemptsBefore, isAttemptWindow } from "./defensiveAttempts";
import type { ExternalStretch } from "./externalStretch";
import { fmtFactTime } from "./factFormat";
import {
  KICK_CAP_EXEMPT_MAX_TIER,
  kickIsHarmless,
  type KickPressure,
  kickPressureFor,
  kickPressureTier,
} from "./kickPressure";
import {
  CD_WASTE_SHARED_COOLDOWN_NOTE,
  type PhrasePart,
  renderPhraseEn,
} from "./phraseParts";
import { ReviewDecisions } from "./reviewDecisions";
import { majorWallIntervals } from "./stackedDefensives";
import type { AccusedButton, CandidateEvent, HandClaim } from "./types";

// Cooldown-timing producers moved to `candidates/cooldownTiming.ts` in the
// 2026-08-16 theme split; re-exported so importers keep their paths.
export {
  CD_HOARD_CRISIS_HP_PCT,
  CD_HOARD_RESPONSE_S,
  CD_HOARDED_OUTCOME_REF,
  cdHoardedEvents,
  enemyHealerCcWindows,
  enemyHealerFactOnlyLocks,
  friendlyCrisisMomentInWindow,
  HARD_CC_CATEGORIES,
  type ICdHoardedCrisisSource,
  type ICrisisMoment,
  type IEnemyHealerCcWindow,
  missedSyncWindowEvents,
} from "./candidates/cooldownTiming";

// Death-anchored producers moved to `candidates/death.ts` in the 2026-08-16
// theme split; re-exported so importers keep their paths.
export {
  deathSetupEvents,
  type DeathSetupParts,
  EXTERNAL_FREE_MIN_GAP_S,
  EXTERNAL_FREE_WINDOW_S,
  externalUnusedEvents,
  givableExternalsAtDeath,
  type IExternalUnusedInput,
  questionableExternalEvents,
} from "./candidates/death";

// The one mana threshold still read (eval's matchExplore): see
// `candidates/mana.ts` for what happened to the two mana candidates.
export { MANA_PRESSURE_LOW_PCT } from "./candidates/mana";

// crisis-no-response (spec 2026-08-29): lives in `candidates/crisisNoResponse.ts`
// alongside the shared `crisisDecisionPoints` predicate it consumes;
// re-exported here so the package barrel and existing tests keep one import
// path, same convention as the mana/cooldownTiming/death splits above.
export {
  CRISIS_NO_RESPONSE_CAP,
  crisisNoResponseEvents,
} from "./candidates/crisisNoResponse";

/** Single-source predicate (CLAUDE.md shared-predicate rule; review round 1,
 * BACKLOG #26 Task 2 Minor finding): the candidate types
 * `formatAttemptedFact` ever populates `facts.attempted` on today (the second
 * one, death-unused-defensive, had its emitter deleted 2026-09-24).
 * `auditFindings.ts`'s severity downgrade gates on this set (mirroring how
 * `LEGACY_TOPIC_TYPES` gates the diversity cap) rather than on the bare
 * `facts.attempted` string key alone — a future candidate type that happens
 * to reuse that key for an unrelated fact must NOT silently start
 * downgrading severity too. */
export const ATTEMPTED_GUARD_TYPES: ReadonlySet<string> = new Set([
  "cd-hoarded",
  // triage 2026-09-29 F-W1 (ruling 2026-09-30 R7 = A): pressed and rejected
  // is not "never pressed"
  "cd-waste",
  // triage 2026-09-29 S1: the owner's rejected ally-reaching save presses
  // inside the judged 8 s window
  "slow-defensive-response",
]);

/**
 * Map never-used major cooldowns to cd-waste candidate events. Pure (no combat
 * traversal) so the mapping rule is unit-testable with hand-built cooldown
 * fixtures; the extractMajorCooldowns integration is exercised on real matches.
 *
 * Rule: emit for a cooldown that was never used AND is a pure survival wall.
 * Throughput CDs (isThroughput — e.g. Power Infusion) are excluded: a never-used
 * throughput CD is a different, weaker coaching point than a never-used defensive.
 *
 * Pressure gate (2026-07-26): if the owner's whole-round minHP >= threshold,
 * emit nothing. Empirical evidence from 12 Holy Priest rounds: low-pressure
 * rounds (minHP 70-94%) were false-positived as "never used all round" 8/8,
 * while rounds where the wall was genuinely needed had minHP 9-52%; 60% falls
 * inside the separating gap. minHpPct=null (old logs without advanced params)
 * still emits, conservatively — never silently drop coverage.
 */
export const CD_WASTE_PRESSURE_HP_PCT = 60;

/**
 * Defensives cd-hoarded may name but cd-waste never does (user ruling
 * 2026-09-30, triage cd-hoarded-waste, answer to the batch-12 question):
 * Mass Invisibility 414664 was made accusable on the A9 evidence, and that
 * evidence simulated cd-hoarded only — "never pressed Mass Invisibility the
 * whole match" (51 cd-waste lines on the 605-file capture) is a claim nobody
 * validated. Registered in curatedIdRegistry.
 */
export const CD_WASTE_EXCLUDED_IDS: ReadonlySet<string> = new Set([
  "414664", // Mass Invisibility
]);

/** What closes the `spell` fact of a cd-waste row that names the buttons of
 * ONE cooldown (X1) — `A / B (one shared cooldown)`. Defined beside
 * `renderPhraseEn`, which writes it (T383). */
export { CD_WASTE_SHARED_COOLDOWN_NOTE };

/**
 * The `spell` fact of a cd-waste row: the cooldown's name, or — for the
 * never-spent buttons of one DB2 charge pool (`sharesChargePool`) — every
 * button's name and `CD_WASTE_SHARED_COOLDOWN_NOTE`:
 * `Blessing of Protection / Blessing of Spellwarding (one shared cooldown)`.
 * Read back by `cdWasteSpellNames` (the gate, `checkCdWasteSharedCooldown`).
 */
export function cdWasteSpellFact(spellNames: readonly string[]): string {
  const part = cdWasteSpellPart(spellNames);
  return part ? renderPhraseEn(part) : ([...new Set(spellNames)][0] ?? "");
}

/** The `spell` fact of a cd-waste row as a part — only for a row naming the
 * buttons of one cooldown (`{ kind: "sharedCd" }`); a single name is no
 * phrase. */
export function cdWasteSpellPart(
  spellNames: readonly string[],
): PhrasePart | undefined {
  const names = [...new Set(spellNames)];
  return names.length < 2
    ? undefined
    : { kind: "sharedCd", params: { spells: names } };
}

/** `cdWasteSpellFact` read back: the buttons a cd-waste row names, and
 * whether it says they are one shared cooldown. */
export function cdWasteSpellNames(spellFact: string): {
  names: string[];
  shared: boolean;
} {
  const tail = ` ${CD_WASTE_SHARED_COOLDOWN_NOTE}`;
  return spellFact.endsWith(tail)
    ? { names: spellFact.slice(0, -tail.length).split(" / "), shared: true }
    : { names: [spellFact], shared: false };
}

export function cdWasteEvents(
  cds: (Pick<
    IMajorCooldownInfo,
    "spellId" | "spellName" | "neverUsed" | "isThroughput"
  > &
    Partial<Pick<IMajorCooldownInfo, "sharedCasts">> &
    /** GH #29 第 5 项(2026-08-23,DPS 视角实测):这条指控在 prompt 图例里写的是
     *  「a major **defensive** cooldown the player never pressed」,而判据用的是
     *  `!isThroughput` —— 那只等于「不是 Offensive-tagged」,于是**整个 Control
     *  集合**被当成「你整局没交的保命技能」。治疗视角看不到(0/17),换 DPS 视角
     *  立刻暴露:**58/176(33%)**引用的是 Control CD(致盲 13、龙息 7、雷鸣怒吼 6、
     *  恐惧嚎叫 4、变形术 4、焦油陷阱 4、震荡波 3…)。tag 可选,缺省退回原判据。 */
    Partial<
      Pick<IMajorCooldownInfo, "tag" | "responseOnly" | "baselineOnly">
    >)[],
  healer: { id: string; name: string },
  minHpPct: number | null,
  /** Triage 2026-09-29 F-W1 (user ruling 2026-09-30, R7 = A): the owner's
   * rejected presses of the never-cast cooldown over the round —
   * `castFailedInWindow` from 0 to `untilS` (the match end, or a Solo Shuffle
   * round's ending death) through `filterIntentGuardEvidence`, as cd-hoarded
   * feeds it — become `facts.attempted`. The line still fires. */
  attempts?: {
    rawStreams: RawStreams;
    untilS: number;
    ownCastSuccessSeconds?: number[];
  },
  /** Advice repair 02 (C9, 48252ebf r0): the round was cut before its log
   * ended (`cutOfRound`) — where the reading stops and where the log ended,
   * seconds. "Never cast" is up to the first; a row without a scope was
   * written up as "unused all match" for a cooldown pressed twice after. */
  cut?: { readToS: number; logRanToS: number },
): CandidateEvent[] {
  if (minHpPct !== null && minHpPct >= CD_WASTE_PRESSURE_HP_PCT) return [];
  // X1 (user ruling 2026-10-11): one row per COOLDOWN, not per button. Two
  // never-spent defensives of one DB2 charge pool (`sharesChargePool`, the
  // relation readiness already reads) are one cooldown nobody pressed — a
  // Paladin was told twice, once for Blessing of Protection and once for
  // Blessing of Spellwarding (fe1a9355). The group keeps its first member's
  // place and id.
  const groups: (typeof cds)[] = [];
  for (const cd of cds) {
    // 指控说「防御」,就只能问防御 tag —— 不能拿「不是进攻」凑数。
    // fact9 D17: a heal is no major defensive (`isNotMajorDefensive`)
    const isDefensive =
      (cd.tag === undefined || DEFENSIVE_TAGS.has(cd.tag)) &&
      !isNotMajorDefensive(cd.spellId);
    // 「整局没交」对没有按键的能力不成立(`PROC_ONLY_ACTIVATION_IDS`)。
    if (cdIsProcOnly(cd)) continue;
    // A response-only save (Barkskin / Frenzied Regeneration, user ruling
    // 2026-09-25 「不指控」) is never "never used".
    if (cd.responseOnly) continue;
    if (CD_WASTE_EXCLUDED_IDS.has(cd.spellId)) continue;
    // A row held on spec-baseline ownership alone (F-W6) is cd-hoarded's to
    // name at a crisis, never cd-waste's (user ruling 2026-10-01, P-W6).
    if (cd.baselineOnly) continue;
    // W2 (triage 2026-09-29): a press of the same DB2 charge pool spends it
    if (!(cdNeverSpent(cd) && !cd.isThroughput && isDefensive)) continue;
    if (!STANDING.ready(cdEverReady(cd))) continue;
    const group = groups.find((g) =>
      sharesChargePool(g[0]!.spellId, cd.spellId),
    );
    if (group) group.push(cd);
    else groups.push([cd]);
  }
  const out: CandidateEvent[] = [];
  for (const group of groups) {
    const cd = group[0]!;
    // Cost-norm guard (#25, 2026-08-14): a never-used major defensive is
    // exactly the shape of fact that tempts the model into "you should
    // have used your X" — for a signed-off cost_norm ability (Divine
    // Shield/Ice Block: mechanically usable, but too costly to coach as a
    // routine reaction) that advice is wrong. Same precedent as the dispel
    // capability gates (candidateFindings.ts's missed-cleanse
    // ownerCanDispel): the fact carries the guard, the prompt explains it.
    // A shared cooldown carries it when any of its buttons does — the
    // direction that keeps the guard.
    const costNorm = group
      .map((m) => costNormPhrase(m.spellId))
      .find((phrase) => phrase !== null);
    // … and a rejected press of any of its buttons was a try at it
    const attempted = attempts
      ? formatAttemptedFact(
          filterIntentGuardEvidence(
            group.flatMap((m) =>
              castFailedInWindow(
                attempts.rawStreams,
                healer.id,
                0,
                attempts.untilS,
                Number(m.spellId),
              ),
            ),
            [],
            // ruling C1's reading (F-H12): a GCD-refused press of a ready
            // cooldown that is never cast afterwards is an attempt — and a
            // cd-waste cooldown is ready all round and never cast. The kit's
            // `[UNUSED — pressed N×, refused …]` counts the same press (fact5
            // D6, 34fc26a0 1:36: Blessing of Protection 0.87 s after Divine
            // Toll).
            {
              presser: healer,
              ownCastSuccessSeconds: attempts.ownCastSuccessSeconds,
              keepGcdLockedUntilS: attempts.untilS,
            },
          ),
        )
      : undefined;
    const sharedPart = cdWasteSpellPart(group.map((m) => m.spellName));
    const notPressed =
      attempts !== undefined &&
      provenNotPressed(
        attempts.rawStreams,
        healer.id,
        group,
        0,
        attempts.untilS,
      );
    out.push({
      ...(notPressed ? { provenNotPressed: true as const } : {}),
      id: `cd-waste:${healer.id}:${cd.spellId}`,
      type: MENU_TYPES.waste,
      t: 0, // whole-round observation, not time-specific
      unitNames: [healer.name],
      spell: cd.spellName,
      spellId: cd.spellId,
      ...accusing(() =>
        // one per name, as the row prints them
        [...new Set(group.map((m) => m.spellName))].map((name) => {
          const of = group.filter((m) => m.spellName === name);
          const shown = of.find((m) => PROVEN.ready(cdEverReady(m)));
          return {
            holderId: healer.id,
            spellId: (shown ?? of[0]!).spellId,
            name,
            atS: 0,
            proven: shown !== undefined,
          };
        }),
      ),
      facts: {
        spell: cdWasteSpellFact(group.map((m) => m.spellName)),
        unit: healer.name,
        ...(costNorm ? { costNorm } : {}),
        ...(attempted ? { attempted } : {}),
        ...(cut
          ? {
              readTo: fmtFactTime(cut.readToS),
              logRanTo: fmtFactTime(cut.logRanToS),
            }
          : {}),
      },
      ...(sharedPart ? { factParts: { spell: sharedPart } } : {}),
    });
  }
  return out;
}

/**
 * Structured, verifiable candidate events for the findings pipeline. Built on
 * the parsed combat directly (NOT a refactor of buildMatchContext). Extensible
 * by pushing more typed events.
 *
 * Current menu:
 *  - death (all units, tagged friendly/enemy so the LLM knows kill vs loss)
 *  - death-setup (all owners): causal-chain precursors to a friendly death
 *    (healer-locked / trinket-early / defensive-early), <=2 per death, each
 *    timestamped before the death
 *  - cd-waste (the owner's — default: the Friendly healer's — never-used
 *    DEFENSIVE major cooldowns)
 *  - DPS owner only: burst-into-immunity / burst-into-mitigation /
 *    off-target-in-window / juked-kick / dr-clipped-cc / unconverted-burst
 */
/**
 * Major walls friendlies had up on a unit (reliability audit A2, 2026-09-24):
 * the shared protection-evidence record — the same `majorWallIntervals` the
 * [STACKED DEFENSIVES] line reads, friendly casters only (the unit's own team,
 * as that line defines it). Read by cd-hoarded and crisis-no-response (A2b),
 * which both ABSTAIN at a crossing a wall already covers — never "responded",
 * never "enough protection".
 */
function majorWallsOnFor(
  combat: any,
  defensiveState: DefensiveState,
): (unit: any) => ReturnType<typeof majorWallIntervals> {
  const wallPlayers = (Object.values(combat.units ?? {}) as any[]).filter(
    (u) => u.info,
  );
  const wallById = new Map<string, any>(wallPlayers.map((u) => [u.id, u]));
  return (unit: any) => {
    try {
      return majorWallIntervals(
        unit,
        combat,
        wallById,
        new Set(
          wallPlayers
            .filter((u) => u.reaction === unit.reaction)
            .map((u) => u.name),
        ),
        defensiveState,
      );
    } catch {
      recordProductionFailure("candidateFindings.majorWalls");
      return [];
    }
  };
}

/**
 * The candidate type encoded in a candidate id — every builder in this file
 * and candidates/*.ts writes ids as `<type>:<...>` (e.g.
 * `cd-hoarded:Player-…:5211:0`). Shared inverse for consumers that only have
 * the id (a stored finding's `eventIds`, GH #18 review bench 2026-08-30);
 * returns null when the id carries no `:`.
 */
export function candidateTypeOfId(id: string): string | null {
  const i = id.indexOf(":");
  return i > 0 ? id.slice(0, i) : null;
}

/**
 * Advice repair 02 (C4): the healer's cast rows `facts.gaps` lists between
 * two cannot-cast runs of a death-setup line.
 */
export function deathSetupHealerCasts(
  healer: ICombatUnit,
): Array<{ atMs: number; spellName: string }> {
  // the press rows of the control-decision evidence (`ownPressRows`: no
  // replay, no automatic or passive-trigger row — codex round 6 #3), one row
  // a press: `foldSamePressRows` keeps two presses a global cooldown apart,
  // which `filterRealPresses` reads as one (codex round 7 P1)
  return foldSamePressRows(ownPressRows(healer))
    .map((e) => ({
      atMs: e.logLine.timestamp,
      spellName: getEnglishSpellName(e.spellId!, e.spellName ?? undefined),
    }))
    .sort((a, b) => a.atMs - b.atMs);
}

export function extractCandidateFindings(
  combat: any,
  ownerId?: string,
  /**
   * Intent guard (BACKLOG #26 Task 2, 意图守护): raw.txt's SPELL_CAST_FAILED
   * stream, when the caller has it available — desktop main reads raw.txt
   * lazily and passes the parsed streams through; renderer callers fetch it
   * over the existing IPC boundary (see analysisInput.ts's
   * `getRawStreamsSync`). Optional and silently degrading (Global Constraint):
   * absent, or `available:false` (raw.txt missing/unreadable), makes every
   * downstream candidate byte-identical to before this param existed.
   */
  rawStreams?: RawStreams,
  /** Share only with readers of this same analysed round in one report build. */
  defensiveState = createRoundDefense(),
  /** Retain detailed evidence only for a requested corpus export. */
  options?: { collectDefensiveAttempts?: boolean },
): CandidateEvent[] {
  const args = [combat, ownerId, rawStreams, defensiveState, options] as const;
  const menu = candidatesOf(...args);
  // the menu is whole — capped, ranked, whose fault it is settled — before an
  // unknown takes anything off it: nothing moves up, nothing moves over
  return stackOn() ? applyUnknownPolicy(menu) : menu;
}

function candidatesOf(
  combat: any,
  ownerId: string | undefined,
  rawStreams: RawStreams | undefined,
  defensiveState: DefensiveState,
  options: { collectDefensiveAttempts?: boolean } | undefined,
): CandidateEvent[] {
  // pipeline T108: every vision-obscured refusal carries what obscured its
  // target before any candidate words it (`buildMatchContext` tags the same
  // way; a stream tagged once is passed through as it is)
  // pipeline T490 (user ruling R125): the round ends where a player left
  // the arena (`buildMatchContext` cuts the same way)
  if (combat) {
    ({ combat, rawStreams } = prepareAnalysedRound(combat, rawStreams));
  }
  rawStreams = withVisionObscuredCauses(rawStreams, combat);
  const out: CandidateEvent[] = [];
  const units = Object.values(combat?.units ?? {}) as any[];
  const start = combat?.startTime ?? 0;

  // --- player deaths, tagged friendly/enemy ---
  // Players only: every arena combatant emits COMBATANT_INFO (u.info); pets,
  // totems, and guardians do not. A pet death is noise (they die and resummon
  // constantly) and would mislead the coach if tagged as a "friendly death".
  for (const u of units) {
    if (!u.info) continue;
    for (const d of (u.deathRecords ?? []) as any[]) {
      const t = ((d.timestamp ?? 0) - start) / 1000;
      const side =
        u.reaction === CombatUnitReaction.Friendly ? "friendly" : "enemy";
      // Enemy-side deaths (kill review) were demoted 2026-08-30 and their
      // switch deleted 2026-11-11 (GH #150 D1; registry row `kill-review`).
      if (side === "enemy") continue;
      out.push({
        id: `death:${u.id}:${Math.round(t)}`,
        type: "death",
        t,
        unitNames: [u.name],
        // Render-grid fix (2026-08-30, same bug/fix as kick-eaten): matches
        // the [DEATH] timeline marker, which floors via fmtTime -- 23/375
        // (6.1%) death lines on the 2026-08-30 A/B corpus rounded up past
        // the marker's whole second before this.
        facts: { t: fmtFactTime(t), unit: u.name, side },
      });
    }
  }

  // When ownerId is absent, fall back to the friendly healer (existing
  // behavior; the healer pipeline's menu is unchanged). The fallback MUST be
  // resolved before calling extractDeathSetups — previously the raw ownerId
  // (undefined) was forwarded straight through, so isOwner/ownerUnit were
  // always false/undefined and death-unused-defensive / external-unused could
  // never be emitted, breaking the "default to the friendly healer" API
  // contract (found in agy review, adopted). The cd-waste branch reuses this
  // same healer instead of recomputing it.
  const healer = units.find(
    (u) =>
      u.info &&
      u.reaction === CombatUnitReaction.Friendly &&
      isHealerSpec(u.spec),
  );
  const resolvedOwnerId = ownerId ?? healer?.id;

  const reviews = new ReviewDecisions();
  // --- death-setup: causal chain behind a friendly death (reasoning-chain
  // evidence, emitted for every owner perspective) ---
  try {
    out.push(
      ...extractDeathSetups(
        combat,
        units,
        start,
        resolvedOwnerId,
        rawStreams,
        defensiveState,
        (stretch) => reviews.externalStretches.push(stretch),
      ),
    );
  } catch {
    recordProductionFailure("candidateFindings.deathSetups");
    /* no analysis throw may take down the rest of the menu */
  }

  // --- cd-waste: the owner's never-used defensive cooldowns ---
  const owner =
    (ownerId ? units.find((u) => u.info && u.id === ownerId) : undefined) ??
    healer;
  // Hoisted out of the block below (2026-08-06) so team-play events (POSITION-001 /
  // COOLDOWN-001) can reuse the same computation instead of re-fetching it.
  let ownerCds: IMajorCooldownInfo[] = [];
  // the spec-baseline rows (ruling P-W6) go to cd-hoarded only
  let ownerCdsWithBaseline: IMajorCooldownInfo[] = [];
  if (owner) {
    try {
      ownerCdsWithBaseline = extractMajorCooldowns(owner, combat, {
        withBaselineOnly: true,
      });
      ownerCds = ownerCdsWithBaseline.filter((cd) => !cd.baselineOnly);
    } catch {
      recordProductionFailure("candidateFindings.ownerCooldowns");
      ownerCds = [];
    }
    out.push(
      ...cdWasteEvents(
        ownerCds,
        owner,
        matchMinHpPct(owner, combat),
        rawStreams
          ? {
              rawStreams,
              // the owner's playable end: the match end, the playable end
              // (Shuffle round-ending / 3v3 deciding death — the menu's own
              // cut) or the owner's own death — the owner gate's cut; "You
              // are dead" is no attempt
              untilS:
                (Math.min(
                  typeof combat?.endTime === "number" && combat.endTime > 0
                    ? combat.endTime
                    : Infinity,
                  playableEndMs(combat, units) ?? Infinity,
                  ...((owner.deathRecords ?? []) as any[]).map(
                    (d) => d.timestamp ?? Infinity,
                  ),
                ) -
                  start) /
                1000,
              // presses only — no Stasis replays (`ownerPressEvents`)
              ownCastSuccessSeconds: ownerPressEvents(owner as any).map(
                (e: any) => (e.logLine.timestamp - start) / 1000,
              ),
            }
          : undefined,
        // the cut the round was read to (`cutOfRound`), when its log ran on
        ((c) =>
          c && c.loggedEndMs > c.atMs
            ? {
                readToS: (c.atMs - start) / 1000,
                logRanToS: (c.loggedEndMs - start) / 1000,
              }
            : undefined)(combat ? cutOfRound(combat) : undefined),
      ),
    );
  }

  // --- DPS owner events (D2) — healer owners skip this whole branch ---
  if (owner && !isHealerSpec(owner.spec)) {
    try {
      out.push(...dpsOwnerEvents(combat, owner, units, defensiveState));
    } catch {
      recordProductionFailure("candidateFindings.dpsOwner");
      /* no analysis throw may take down the rest of the menu */
    }
  }

  // --- team-play events (every owner perspective; coverage expansion
  // 2026-07-24) ---
  // Motivation (measured via evidenceDist): the healer-perspective menu
  // averaged 3.4 events/match, 41% of matches had <=2, and 15/17 matches only
  // covered the final third — of the existing types the four offensive ones
  // can't fire for a healer, leaving only death (naturally at the end).
  // Missed cleanse / missed purge / chain-CC'd / eating a full kick span the
  // whole match and correlate strongly with healer play.
  if (owner) {
    try {
      out.push(
        ...teamPlayEvents(
          combat,
          owner,
          units,
          ownerCdsWithBaseline,
          out,
          rawStreams,
          defensiveState,
          reviews,
        ),
      );
    } catch {
      recordProductionFailure("candidateFindings.teamPlay");
      /* no analysis throw may take down the rest of the menu */
    }
  }

  // Reliability round 2 W1a (2026-09-25): in Solo Shuffle the round ends at
  // the first player death — nothing after it is playable, yet the log keeps
  // running for a few seconds and candidates fired there (7b3c: crisis-no-
  // response and cd-hoarded at 1:47 after the round-ending death at 1:46.4).
  // Deaths themselves stay; every other event must be at or before it.
  const roundEnded = afterShuffleRoundEnd(combat, units, start);
  const shuffleCut = roundEnded
    ? out
        .filter((e) => e.type === "death" || !roundEnded(e.t))
        .map((e) => trimFoldedLocksAfter(e, roundEnded))
    : out;
  // 3v3 (user ruling 2026-09-30): the match is decided at the first friendly
  // player death — what follows is a 2v3 nobody plays (the video of the
  // user's own losses: surrendering, typing). Unlike Shuffle, later deaths go
  // too, and an event counts by its LAST anchor (`candidateAnchorEndS` — a
  // death-setup sits at the lock but names a later death).
  // R131 (2026-12-03): a trade does not end the round, so the menu's end is
  // the round's own (`playableEndMs` — the first death that is no trade),
  // not the first friendly death when that one was traded (branch review
  // 85-tk-L3-T490-2 #1; the ruled example: our priest's death at 2:00 in a
  // trade, the round read on to 9:27).
  // An untraded first friendly death still decides it where it is, also
  // when the round's end is a leave seconds later (-3 #2; 1215: 1 round).
  const friendlyDecidedMs = threesDecidedMs(combat, units);
  const decidedMs =
    friendlyDecidedMs === undefined
      ? undefined
      : deathWasTraded(friendlyDecidedMs, units)
        ? (playableEndMs(combat, units) ?? Infinity)
        : friendlyDecidedMs;
  const inRound =
    decidedMs === undefined
      ? shuffleCut
      : (() => {
          const decidedS = (decidedMs - start) / 1000;
          const after = (t: number) => t > decidedS;
          return shuffleCut
            .filter((e) => !after(candidateAnchorEndS(e)))
            .map((e) => trimFoldedLocksAfter(e, after));
        })();

  // crisis-external F-D3 (ruling A49 = B, 2026-09-30): a death or a
  // death-setup after the log owner's own death does not enter the menu —
  // the player was already dead and could press nothing. The owner's own
  // death stays (t = the death). Keyed on the event's `t`, as the round-end
  // cut is; the dead-at instant is the one helper (`firstDeathMs`). In 3v3
  // the first-friendly-death cut above already covers it.
  const ownerUnit = resolvedOwnerId
    ? units.find((u: any) => u.id === resolvedOwnerId)
    : undefined;
  const ownerDeadS = ownerUnit
    ? (firstDeathMs(ownerUnit) - start) / 1000
    : Infinity;
  // Our team's deaths only: an enemy death reaches the menu only under the
  // retired kill-review flag, and the ruling is about our side's losses.
  const ownerAlive = inRound.filter(
    (e) =>
      !(
        e.type === "death-setup" ||
        (e.type === "death" && e.facts["side"] === "friendly")
      ) || e.t <= ownerDeadS,
  );

  // Per-bracket allow-list (GH #18 ruling 2026-08-30): a listed bracket keeps
  // only its named types; the rest of the menu becomes context.
  const bk = bracketKey(combat?.startInfo?.bracket);
  const allow = bk ? BRACKET_TYPE_ALLOWLIST[bk] : undefined;
  const menu = dropCdHoardedBesideExternalUnused(
    allow ? ownerAlive.filter((e) => allow.has(e.type)) : ownerAlive,
  );
  if (
    options?.collectDefensiveAttempts &&
    owner &&
    rawStreams?.available &&
    rawStreams.castFailed.length
  ) {
    for (const event of menu) {
      if (
        !isAttemptWindow(event) ||
        Math.round(event.t * 1000) > roundEndOf(combat) - start
      )
        continue;
      // A baseline-only button may have refused presses even with no
      // successful cast (Exhilaration). This never changes the ready set.
      const attempts = defensiveAttemptsBefore(
        owner,
        ownerCdsWithBaseline,
        rawStreams,
        start,
        event.t,
      );
      if (attempts.length) event.defensiveAttempts = attempts;
    }
  }
  if (owner && menu.length) {
    const end = Math.min(
      roundEndOf(combat),
      decidedMs ?? Infinity,
      start + ownerDeadS * 1000,
    );
    reviews.attach(combat, owner, menu, end, rawStreams);
  }
  return menu;
}

/**
 * One decision, one card (triage 2026-09-29 F-H21, user ruling 2026-09-30
 * R11 = B — not the recommended A): an external-unused card (a teammate died
 * while the player held an external) and a cd-hoarded card for the SAME
 * victim within CD_HOARD_RESPONSE_S of that death are the same decision
 * (ba8c0510: `external-unused …:48` + `cd-hoarded …:47`, both the held Time
 * Dilation). The external-unused card stays; the cd-hoarded card goes. Runs
 * on the final menu, after the bracket allow-list, so where external-unused
 * is not on the menu (2v2) nothing is removed; a removed card frees no cap
 * slot (no new accusation comes out of the dedupe).
 */
export function dropCdHoardedBesideExternalUnused(
  events: CandidateEvent[],
): CandidateEvent[] {
  const deaths = events
    .filter((e) => e.type === "external-unused")
    // the death instant is fractional; compare on the render grid the
    // cd-hoarded second already sits on (agy review: 48.2 vs 43 read 5.2)
    .map((e) => ({ victim: e.facts?.victim, t: toRenderSecond(e.t) }));
  if (deaths.length === 0) return events;
  return events.filter(
    (e) =>
      e.type !== "cd-hoarded" ||
      !deaths.some(
        (d) =>
          d.victim !== undefined &&
          d.victim === e.facts?.crisisUnit &&
          Math.abs(d.t - e.t) <= CD_HOARD_RESPONSE_S,
      ),
  );
}

/** missed-sync-window folds later locks of the same hold into
 *  facts.alsoHeldAt (rendered seconds); the round-end cut applies to them as
 *  to any event — codex review of batch 11: a lock at 448 s after a
 *  round-ending death at 445 s survived inside the 439 s accusation. */
export function trimFoldedLocksAfter<
  E extends { facts?: Record<string, unknown> },
>(e: E, roundEnded: (t: number) => boolean): E {
  const held = e.facts?.alsoHeldAt;
  if (typeof held !== "string") return e;
  const kept = held.split("、").filter((s) => !roundEnded(Number(s)));
  if (kept.length === held.split("、").length) return e;
  const facts = { ...e.facts };
  if (kept.length) facts.alsoHeldAt = kept.join("、");
  else delete facts.alsoHeldAt;
  return { ...e, facts };
}

/**
 * Solo Shuffle only: a predicate "is second `t` after the round-ending death",
 * or undefined for other brackets / a round with no player death. `t` is a
 * candidate's own `t` (render-grid seconds for most types), compared with the
 * raw first death, so a candidate in the death's own displayed second stays.
 */
export function afterShuffleRoundEnd(
  combat: any,
  units: any[],
  start: number,
): ((t: number) => boolean) | undefined {
  const endMs = shuffleRoundEndMs(combat, units);
  if (endMs === undefined) return undefined;
  const firstDeathS = (endMs - start) / 1000;
  return (t) => t > firstDeathS;
}

/** Solo Shuffle only: the round-ending (first) player death — defined in
 * `utils/roundEnd.ts` (triage G9: one round end for the candidate layer, the
 * CC windows, the uncleansed windows and the healing gaps). */
export { shuffleRoundEndMs };

/** 3v3's deciding death and the last playable instant — defined in
 * `utils/roundEnd.ts` (codex 20-F17-01 #1: crisis feasibility reads it too). */
export { playableEndMs, threesDecidedMs };

/** Did a player of the other side die within `TRADE_WINDOW_MS` of this
 * friendly death (R131's trade, as the menu asks it)? */
function deathWasTraded(
  deathMs: number,
  units: ReadonlyArray<
    Partial<Pick<ICombatUnit, "info" | "reaction" | "deathRecords">>
  >,
): boolean {
  return units.some(
    (u) =>
      u?.info &&
      u.reaction !== CombatUnitReaction.Friendly &&
      (u.deathRecords ?? []).some(
        (d) => Math.abs(d.timestamp - deathMs) <= TRADE_WINDOW_MS,
      ),
  );
}

/** The latest instant a candidate is about: its `t`, or a later death it
 * names (`facts.deathT` — death-setup anchors at the healer lock before it). */
export function candidateAnchorEndS(e: CandidateEvent): number {
  const deathT = Number.parseFloat(e.facts?.deathT ?? "");
  return Number.isFinite(deathT) ? Math.max(e.t, deathT) : e.t;
}

/** Per-match cap for each team-play type (sorted by coaching value, then
 * truncated, so one type can't flood the menu).
 *
 * Per-round throttle(2026-08-06 立,BACKLOG #22;**2026-08-20 复查后确认
 * 长期保留,不再是 TEMPORARY** —— 用户裁定):当年 200 场扫描四族占全部
 * 候选 ~66%,故设硬上限。当年写的取消条件(「信号扩容后恢复到 3」)已按
 * 数字复查:扩容落地、cc-locked/wasted-trinket 退役、族缩为
 * cleanse/purge 之后,cap=2 下族占菜单 16.8%(健康),但 **无 cap 模拟
 * = 64.6%,与当年触发限流的 64% 一模一样** —— purge 原始窗口场均 12.6
 * 条,cap 依然承重;恢复到 3 会把占比推到 ~25%,无收益证据(missed-purge
 * 判别力弱正,#21 保留裁定未要求更多曝光)。数字在 issue #16/#22 相关
 * 评论。cap 只砍量不砍质 —— 每类仍按自身 severity 排序后截断,最高价值
 * 实例保留。
 *
 * These same four types are also `LEGACY_TOPIC_TYPES` below — that set is the
 * SELECTION-layer counterpart of this menu-generation throttle: a 2026-08-11
 * four-backend measurement (diversity-baseline-report.md) found the model's
 * picking step ALSO over-selects these four relative to their already-capped
 * menu share (+3.4~+7.5pt at survival), so buildFindingsPrompt's prompt text
 * and auditFindings' deterministic cap both key off that one set instead of
 * re-listing the four names a third time.
 *
 * 2026-08-26 全族 at-cap 体检(GH #34 第二批;S2 快照 200 文件 / 782 owner-回合,
 * 治疗+DPS 双视角;「产出==cap」为截断的下界代理,全表在 GH #34 评论):
 * missed-purge 在 **94% 的有产出回合打到上限**(455/485)—— 与上段「原始窗口
 * 场均 12.6 条」的复查数字互证,cap 仍是全家族最承重的一条;kick-eaten 59%
 * (136/231)、missed-cleanse 28%(34/121);cc-locked / wasted-trinket 已退役,
 * 其产出函数与 cap 已于 2026-09-24 删除。
 */
const MISSED_CLEANSE_CAP = 2;
const MISSED_PURGE_CAP = 2;
const KICK_EATEN_CAP = 2;
/** kick-eaten's second pool (triage 2026-09-29 F-K12a). Ruling A34
 * (2026-09-30) took kicks with a death or a crisis-HP fact out of the cap
 * above; uncapped, that put up to 11 kick-eaten lines into one round (605
 * files: 30 % of the rounds with a kick-eaten line went past 2). User ruling
 * 2026-10-01: "豁免条目另设上限:每回合常规 2 条 + 死亡/危机豁免最多 2 条
 * (共 ≤4),按压力排序". It is the EXEMPTION that is capped: the first two
 * death / crisis-HP kicks in the menu order do not count toward
 * `KICK_EATEN_CAP`; a third one is an ordinary kick again and competes for
 * the regular two, where the pressure order still puts it ahead of a
 * burst-only kick of the same coachability rank.
 *
 * 605-file capture (1,270 rounds, 3,520 owner menus), before -> after:
 * kick-eaten 1,450 -> 1,850 lines, 18.7 % -> 22.7 % of menu entries
 * (missed-cleanse + missed-purge 5.7 % -> 5.4 %); of the 913 owner-rounds
 * with a kick-eaten line, 537 (59 %) sat exactly at the cap before; after,
 * 269 list two, 139 three and 130 four, never more. The other reading —
 * drop every death / crisis kick past the second — gives 22.5 % but removes
 * 8 crisis-HP kicks the menu listed BEFORE this entry, with regular slots
 * left empty; measured and rejected. */
const KICK_EATEN_EXEMPT_CAP = 2;

/** Single-source predicate (CLAUDE.md shared-predicate rule): the
 * candidate-menu types this repo has repeatedly measured the SELECTION layer
 * (not just candidate generation) over-picking. `buildFindingsPrompt.ts`
 * enumerates these names into its per-type selection cap instruction, and
 * `auditFindings.ts` enforces the same cap deterministically on survivors —
 * both import this set rather than hand-listing the type strings a
 * second/third time. See the BACKLOG #22 block comment above for the
 * menu-generation-side throttle these mirror.
 *
 * 2026-08-19 (GH #14): cc-locked retired from the menu entirely, then
 * wasted-trinket followed the same day (B-group re-measurement, see both
 * retirement notes at their former emission sites) — the family shrank from
 * four to two. The selection instruction, the audit backstop, and the drift
 * tests all derive from this set and moved together. */
export const LEGACY_TOPIC_TYPES: ReadonlySet<string> = new Set([
  "missed-cleanse",
  "missed-purge",
]);

/**
 * Signal-expansion batch 1 thresholds/caps (2026-08-06, BACKLOG #18 second
 * batch, design: docs/superpowers/specs/2026-08-07-signal-expansion-batch1-design.md).
 * Corpus-empirical rates (200 matches / 899 sources, one predicate call per
 * signal, zero new tables — see
 * `.superpowers/sdd/2026-08-05-window-multi-finding/signal-rates-report.md`):
 *  - POSITION-001 (position-mistake): 10.9% of rounds with position data have
 *    >=1 mistake, 118 raw STAYED_IN-with-real-cost events (MISSED_PUSH /
 *    CD_OUT_OF_RANGE were 0/0 on this healer-heavy corpus — kept anyway, see
 *    the mapper's doc comment).
 *  - COOLDOWN-001 (cc-held): the report measured both a 60s and a 90s door;
 *    90s was chosen (259 raw windows vs 484) to keep the false-positive rate
 *    down — at 60s, 23% of ALL observed CC availableWindows already clear the
 *    bar, meaning a good chunk are just normal cast-rhythm gaps, not
 *    "sitting on it".
 */
// HEAL-001 (healing-gap) originally gated on `freeCastSeconds >=
// HEAL_GAP_FREE_MIN_S(4)` — "placed at the median" per the original comment.
// A 3,000-match outcome probe (2026-08-30,
// eval-private/reports/signal-outcomes-2026-08-30/report.md, healer-owner
// gaps from detectHealingGaps) showed friendly-death-within-10s FLAT across
// gap length (2-4s 5.3%, 4-6s 5.4%, 6+s 5.7%) but steeply keyed on the lowest
// friendly HP% reached during the gap (<=40% 13.0%, 40-70% 2.8%, >70% 0.8%) —
// gap seconds was the wrong axis. Replaced with an HP-crisis gate: same 40%
// line as crisisDecisionPoints' CRISIS_HP_PCT — imported rather than
// redeclared.
const HEAL_GAP_CRISIS_HP_PCT = CRISIS_HP_PCT * 100;
// at-cap 体检(2026-08-26,782 owner-回合,详见上方 *_CAP 块注释):healing-gap
// 打到上限 3/29 有产出回合(10%)、position-mistake 17/98(17%)、cc-held 7/121
// (6%)—— 三条 cap 基本惰性,截断可忽略。(pre-2026-08-30 gate; re-measure after
// the HP-crisis gate lands.)
const HEALING_GAP_CAP = 2;
const POSITION_MISTAKE_CAP = 2;

/**
 * DEFENSIVE-001 (cc-avoidable, 2026-08-07, BACKLOG #18 second batch, design:
 * docs/superpowers/specs/2026-08-07-defensive-001-design.md). Corpus-empirical
 * (200 matches / 635 healer-owner rounds, `.defensive-rates-report.md` —
 * **该报告与其复现脚本 `packages/desktop/scripts/tmp-defensive-rates.mts` 现均已不在盘上
 * (2026-08-17 核实),下列数字只以本注释的形式存在,无法复现**;
 * acceptance-rescanned against this real implementation via
 * `packages/desktop/scripts/tmp-defensive-rates.mts` — evaluated then
 * deleted): 16.5% of healer rounds (105/635) qualify at the raw judgment
 * (full-DR CC >=3s + >=1 avoidance tool evidenced+available); 64.3% of the
 * raw hit EVENTS also carry `trinketState === "available_unused"` — already
 * covered by the cc-locked / wasted-trinket candidates — so this type
 * EXCLUDES that overlap (dedupe gate, see ccAvoidableEvents) rather than
 * double-charging the same instant under a second type. Post-exclusion,
 * measured by actually running this function over the corpus (not a
 * back-of-envelope estimate): 96 raw non-overlap events, 78 after the cap
 * (2/round), 59/635 rounds hit (9.3%). Divine Shield alone drives 62% of raw
 * hits and Holy Paladin alone drives 59.2% of raw hit rounds (33.7% after the
 * dedupe gate) — a real, reported skew (see the design doc), not a bug.
 */
// 2026-08-20 接地收紧(GH #16,用户裁定):3 → 4。门前 2083 条有工具 full-DR
// CC 实测,时长 ≤4s 的 10s 内友方死亡率全平(4.2–4.5%),4–6s 跳至 8.0%、
// ≥6s 10.2% —— 膝点在 4 不在 3;旧 3s 门多放的 3–4s 段(259 条,12.4%)
// 行为与背景无异。数字在 issue #16 的三小件接地评论。
const CC_AVOIDABLE_MIN_S = 4;
// at-cap 体检(2026-08-26):8/30 有产出回合打到上限(27%)。
const CC_AVOIDABLE_CAP = 2;

/**
 * OFFENSIVE-002 (burst-into-mitigation, 2026-08-11, BACKLOG #18 second batch):
 * a burst-ledger dominant target had a major (non-immune) mitigation cooldown
 * running that blocked >= BURST_INTO_MITIGATION_MIN_PCT of the damage school,
 * AND analyzeKillWindowTargetSelection reports a softer alternative target was
 * available at the same instant (a synthetic window built from the burst's own
 * span/target — the exact kill-opportunity-tier predicate BurstLedgerCard's
 * "窗口目标纪律" section and off-target-in-window already consume, not a second
 * implementation). MITIGATION_TABLE entries marked `positional: true`
 * (currently only Darkness/196718) are excluded outright: the #17 spec's
 * decision record #4 requires a coordinate judgement before counting them
 * ("判不了就不计入"), and this candidate does not implement position checking —
 * the same choice counterfactual.ts already made for its own three shapes.
 *
 * Corpus-empirical (200 matches / 899 sources, BACKLOG #18 second batch,
 * `packages/desktop/scripts/tmp-off002-rates.mts` — evaluated then deleted):
 * this library is 898/899 healer-recorded, so under the production
 * single-owner convention (resolveOwner) DPS-owner rounds measure 0/0 — a
 * corpus fact, not a signal fact (dpsOwnerEvents only ever runs for a
 * non-healer owner). Measured through the same per-friend loop
 * deriveMistakes.ts (mistakes.ts) actually uses to surface candidates for
 * teammates — every non-healer friendly taken as owner in turn — the
 * underlying signal is real: 1794 DPS-owner-rounds, 263 qualifying windows,
 * 225/1794 rounds (12.5%) hit >=1. No single mitigation spell dominates the
 * raw hits (11 distinct spells observed; the largest, Pain Suppression, is
 * 34.4% of raw hits — not a monoculture).
 */
const BURST_INTO_MITIGATION_MIN_PCT = 30;
/**
 * The cited wall must cover at least this share of the burst span, GH #96.
 * The ledger keeps any defensive that overlaps the burst by >= 0.5 s, so a
 * 20 s Avatar + Recklessness was once accused of going "into" a Barkskin it
 * overlapped for only 0.7 s.
 *
 * USER RULING 2026-09-24 ("用60 2v2不管"): 60 %, read from data rather than
 * guessed. The 09-14 value was a provisional 30 %.
 *
 * Method (eval-private reports/gh96-coverage-threshold-2026-09-24, S2
 * every-30): compare each burst with bursts into no wall at all, and find the
 * coverage where the target's HP drop becomes measurably smaller. Start HP
 * >= 80 %, mean drop with 95 % CI:
 *   - Solo Shuffle: no wall 19.2 [18.5, 20.0]; 30-60 % 21.3 [19.1, 23.6]
 *     (not different from no wall); > 60 % 15.2 [11.5, 18.8].
 *   - 3v3: no wall 18.2; 30-60 % 13.4; > 60 % 6.8.
 *   - Below 30 %: bursts did BETTER than no wall in every bracket (26-35).
 *     These are reactive walls, popped late because the burst hurt.
 * 2v2 shows no cost at any coverage (n = 46 above 60 %); the ruling leaves
 * it alone rather than special-casing it.
 */
const BURST_INTO_MITIGATION_MIN_COVERAGE = 0.6;
// at-cap 体检(2026-08-26):2/20(10%),惰性。
const BURST_INTO_MITIGATION_CAP = 2;

/**
 * DEFENSIVE-003 (`slow-defensive-response`) — the whole predicate moved to
 * `candidates/burstWindowResponse.ts` + `analysis/burstWindowDecisionPoints.ts`
 * on 2026-09-01 (GH #60 phase 2). What used to live here — the
 * `damageRatio >= 1.5` pressure gate, the 8 s owner-reaction door, the
 * `SLOW_DEF_RESPONSE_OVERLAP_TYPES` dedupe ring, `SLOW_DEF_REACTION_IDS` and
 * `firstDefensiveReactionToWindow` — is gone with it: the new type judges a
 * BOUNDED window (the retired one judged the unbounded builder group, corpus
 * p50 21.6 s), asks whether ANY friendly answered (not just the owner), gates
 * on the pressured friendly's own feasibility, and triages on that friendly's
 * HP. `PRE_WALL_SECONDS`' second consumer left with it; the engine's
 * `BURST_RESPONSE_PRE_MS` is the pre-wall grace now (measured from the opener's
 * own ms, `burstResponseSpanMs`).
 */

/** missed-cleanse mapping (pure function, unit-testable with hand-built
 * fixtures): a high-value CC sat on a teammate too long without being
 * cleansed. Only Critical/High qualify; windows where the cleanse ability was
 * on cooldown are not reported (nothing to coach).
 *
 * Owner dispel-capability gate (2026-08-05, 37/200-match audit): the timeline
 * renderer already refuses to print an [UNCLEANSED DEBUFF] line the log owner
 * couldn't have cleansed themselves (matchTimeline.ts B16, same
 * `canDefensiveCleanse` predicate), but this candidate menu had no equivalent
 * check — a Holy Paladin (no Curse removal) or Discipline Priest (no Curse
 * removal either) got handed "you should have dispelled the Curse" candidates
 * that then produced "your Cleanse"/"your Purify" hallucinations for an
 * ability the owner's class does not have. Verdict when
 * `!canDefensiveCleanse(owner, w.dispelType)`:
 *  - solo shuffle (`isShuffle`): drop the window — a 1v1v1 round has no
 *    teammate to hand the debuff off to, so "call for a dispel" has no
 *    addressee and the candidate has zero coaching value.
 *  - team format (2v2/3v3): keep the window, but tag
 *    `facts.ownerCanDispel="no"` and `facts.eligibleDispellers` (the
 *    teammates who CAN, by spec — same list-building pattern as
 *    buildMatchContext's `teamPurgers`) so the model is steered toward a
 *    "call it out" suggestion instead of blaming the owner for an ability
 *    they don't have (guard note in buildFindingsPrompt's CHAIN_LEGENDS).
 */
/**
 * WO3 #11 (r1008-41): the debuff sat on the owner, the owner has no dispel
 * for its type, but had a self-removal (`SELF_REMOVAL_BY_TYPE`) ready when it
 * landed — the `[RES]` reading (`cdReadiness`) and the Forbearance /
 * Hypothermia refusal (`lockoutDebuffStopsPress`). A separate fact: it never
 * flips `ownerCanDispel` (that one gates Shuffle candidates).
 * `ownerSelfRemovalFreeS` = the window minus the owner's own cannot-cast time
 * for it, floored to 0.1 s; nothing when that is 0.
 */
function selfRemovalFacts(
  w: Pick<
    IMissedCleanseWindow,
    | "timeSeconds"
    | "durationSeconds"
    | "dispelType"
    | "targetName"
    | "targetSelfBlockedS"
    | "targetSelfBlockedSById"
  >,
  owner: any,
  friends: any[],
  ownerCanDispel: boolean,
  occupancy: { matchStartMs: number } | undefined,
  extra: { ownerCds?: readonly IMajorCooldownInfo[] } | undefined,
): { facts: Record<string, string>; claims: HandClaim[] } {
  const none = { facts: {}, claims: [] };
  if (ownerCanDispel || w.targetName !== owner?.name) return none;
  if (!extra?.ownerCds || occupancy?.matchStartMs === undefined) return none;
  const ids = SELF_REMOVAL_BY_TYPE[w.dispelType] ?? [];
  // asked of the spell the button is for its holder (`kitSpellIdOf`, T61):
  // the table's rates were measured on the listed spell's own casts, and a
  // replaced button (Ice Cold on the Ice Block row — no immunity) has none
  // (codex 85-tk-G-T61-2f: the fact read `Ice Block` for an Ice Cold holder)
  const readiness = (cd: IMajorCooldownInfo) => cdReadiness(cd, w.timeSeconds);
  const ready = extra.ownerCds.filter(
    (cd) =>
      ids.includes(kitSpellIdOf(cd)) &&
      // the holder's own way out of it: it takes from the charge
      STANDING.ready(readiness(cd)) &&
      !lockoutDebuffStopsPress(
        owner,
        cd.spellId,
        owner,
        friends,
        w.timeSeconds,
        occupancy.matchStartMs,
      ),
  );
  // blocked = the time every ready button was stopped (the one it holds,
  // per button — codex 60-POSTHOC-10c #1)
  const factsOf = (ready: readonly IMajorCooldownInfo[]): Record<string, string> => {
  if (ready.length === 0) return {};
  const blockedS = w.targetSelfBlockedSById
    ? Math.min(
        ...ready.map(
          (cd) =>
            w.targetSelfBlockedSById![cd.spellId] ?? w.targetSelfBlockedS ?? 0,
        ),
      )
    : (w.targetSelfBlockedS ?? 0);
  const free = Math.floor((w.durationSeconds - blockedS) * 10 + 1e-9);
  if (free <= 0) return {};
  return {
    ownerSelfRemoval: ready
      .map((cd) => getEnglishSpellName(cd.spellId, cd.spellName))
      .join("、"),
    ownerSelfRemovalFreeS: (free / 10).toFixed(1),
  };
  };
  const facts = factsOf(ready);
  const buttons = ready.map((cd) => ({
    holderId: owner.id,
    spellId: cd.spellId,
    name: getEnglishSpellName(cd.spellId, cd.spellName),
    atS: w.timeSeconds,
    proven: PROVEN.ready(readiness(cd)),
  }));
  return {
    facts,
    claims:
      stackOn() && Object.keys(facts).length
        ? [
            {
              facts: Object.keys(facts),
              buttons,
              otherwise: { facts: factsOf(ready.filter((_, i) => buttons[i]!.proven)) },
            },
          ]
        : [],
  };
}

/** The `[ROOT]` predicate's instances for this round; [] when it cannot run. */
function rootReachFor(combat: any): IRootInstance[] {
  try {
    const all = Object.values(combat?.units ?? {}) as ICombatUnit[];
    return computeRootReachability(
      combat,
      all.filter((u) => u.info),
      all,
    );
  } catch {
    recordProductionFailure("candidateFindings.rootReach");
    return [];
  }
}

export function missedCleanseEvents(
  windows: Pick<
    IMissedCleanseWindow,
    | "timeSeconds"
    | "durationSeconds"
    | "targetName"
    | "spellName"
    | "spellId"
    | "priority"
    | "postCcDamage"
    | "postCcAbsorbed"
    | "cleanseWasOnCD"
    | "spentOrdinary"
    | "actionableRemovals"
    | "actualRemoverId"
    | "laterDispellerIds"
    | "unknownReachIds"
    | "dispellersLockedOut"
    | "dispellersBlockedS"
    | "losReachable"
    | "drChainRisk"
    | "dispelType"
    | "lateDispelSeconds"
    | "targetCharmed"
    | "coRemovesBacklash"
    | "worth"
    | "targetSelfBlockedS"
    | "reverseMagicReadyIds"
    | "freedomUnproven"
    | "notAloneIds"
  >[],
  owner: any,
  friends: any[],
  isShuffle: boolean,
  // #34(b2) 2026-08-23 (user-ruled): when provided, each window gains
  // ownerCasting* facts describing what the owner was hard-casting during it,
  // so the coach can phrase "you chose Y for these N seconds" instead of the
  // false "you idly missed X". Optional so older callers/tests are untouched;
  // absent ⇒ no facts (unknown, not "idle").
  occupancy?: {
    enemyIds: Set<string>;
    matchStartMs: number;
    /** A5: the owner's SPELL_CAST_FAILED (absolute ms) — cuts a cancelled bar. */
    failedCasts?: ReadonlyArray<{ spellId: string; ms: number }>;
    /** the same, per teammate (F-C11's dispeller occupancy) */
    failedCastsByUnit?: ReadonlyMap<
      string,
      ReadonlyArray<{ spellId: string; ms: number }>
    >;
    /** F-C14: the raw pass, for the owner's rejected cleanse presses
     * (`attempted`, the cd-hoarded intent-guard shape). */
    rawStreams?: RawStreams;
  },
  /** Facts-only inputs (never gates). */
  extra?: {
    /** `computeRootReachability` — the `[ROOT]` predicate's instances, for
     * F-C5's `rootReachProvenS` (rulings A40 = B, U7). */
    rootReach?: readonly Pick<
      IRootInstance,
      "rootedName" | "spellId" | "atSeconds" | "reachSweep"
    >[];
    /** WO3 #11: the owner's ledger rows WITH the spec-baseline ones — the
     * `[RES]` reading (`cdReadiness`) for `ownerSelfRemoval`. */
    ownerCds?: readonly IMajorCooldownInfo[];
    /** the round's units, for a warlock's pet (`canRemoveFrom` →
     * `canOffensivePurge`; codex 20-F15-29) */
    roundUnits?: readonly ICombatUnit[];
    /** the round's end, for the same (pipeline T484: a pet first seen past
     * it is not this round's) */
    roundEndAtMs?: number;
  },
): CandidateEvent[] {
  const roundUnitsForPurge = extra?.roundUnits;
  const roundEndForPurge = extra?.roundEndAtMs;
  // …and the removal is in THIS unit's hand over the window (codex
  // 85-tk-L13-T631-1 #1, 7397c44e r4: a teammate's ready cleanse kept the
  // window, and the row named the owner's Mass Dispel 33.7 s into its
  // cooldown). Read when the caller gives the round's clock and units —
  // `canRemoveAtWindow`, shared with the [UNCLEANSED DEBUFF] line (T664).
  const round = {
    matchStartMs: occupancy?.matchStartMs,
    units: roundUnitsForPurge,
    roundEndAtMs: roundEndForPurge,
  };
  const inHand = (
    u: ICombatUnit,
    w: (typeof windows)[number],
    say?: Say,
  ): readonly string[] => removalIdsInHandForWindow(u, w, round, say);
  const canRemoveNow = (u: ICombatUnit, w: (typeof windows)[number]): boolean =>
    canRemoveAtWindow(u, w, round);
  return windows
    .filter(
      (w) =>
        // F-C4 (A39 = B, U4 = B-all, 2026-09-30): a signed id is admitted by
        // its 08-19 cell — every cell that survived the collection gates
        // (skip never reaches here); an unsigned id keeps the legacy tier.
        (w.worth !== undefined
          ? w.worth !== "skip"
          : w.priority === "Critical" || w.priority === "High") &&
        !w.cleanseWasOnCD &&
        // Older summaries have only the early team sweep. New summaries
        // require a continuous opportunity anywhere in the window.
        (w.actionableRemovals
          ? w.actionableRemovals.length > 0
          : !w.dispellersLockedOut && w.losReachable !== false) &&
        // Owner capability gate: solo shuffle has nobody to hand this off to.
        (canRemoveNow(owner, w) || !isShuffle),
    )
    .sort((a, b) => b.postCcDamage - a.postCcDamage)
    .slice(0, roomFor(MISSED_CLEANSE_CAP))
    .map((w) => {
      const ownerCanDispel = canRemoveNow(owner, w);
      // F-C11 (A43 = B): one occupancy predicate — hard casts, a channel
      // shown only as a self-aura, drinking — for the owner and for the
      // teammate dispellers alike.
      const winFrom = (occupancy?.matchStartMs ?? 0) + w.timeSeconds * 1000;
      const winTo =
        (occupancy?.matchStartMs ?? 0) +
        (w.timeSeconds + w.durationSeconds) * 1000;
      const occ = occupancy
        ? occupancyWithin(
            owner,
            occupancy.enemyIds,
            winFrom,
            winTo,
            occupancy.failedCasts,
          )
        : null;
      const eligible = friends.filter(
        (f) =>
          f.id !== owner.id &&
          canRemoveNow(f, w) &&
          (occupancy?.matchStartMs === undefined ||
            !((f.deathRecords ?? []) as any[]).some(
              (d) => d.timestamp <= winFrom,
            )),
      );
      // When only teammates can remove it: the LEAST-occupied eligible
      // dispeller, so the fact reads "every eligible dispeller was busy for
      // at least N s" (a free one → no fact).
      const dispellerFacts = (
        of: readonly any[],
      ): Record<string, string | undefined> => {
      const dispBest =
        occupancy && !ownerCanDispel && of.length > 0
          ? of
              .map((f) => ({
                f,
                o: occupancyWithin(
                  f,
                  occupancy.enemyIds,
                  winFrom,
                  winTo,
                  occupancy.failedCastsByUnit?.get(f.id),
                ),
              }))
              .reduce<{
                f: any;
                o: NonNullable<ReturnType<typeof occupancyWithin>>;
              } | null>(
                (best, x) =>
                  x.o === null
                    ? best
                    : best === null || x.o.occupiedMs < best.o.occupiedMs
                      ? { f: x.f, o: x.o }
                      : best,
                null,
              )
          : null;
      const dispOcc = dispBest?.o ?? null;
      // a dispeller with no stream at all is unknown — only a full set speaks
      const dispOccKnown =
        dispOcc !== null &&
        eligible.every(
          (f) =>
            Array.isArray(f.castStartEvents) || Array.isArray(f.auraEvents),
        );
      const dispS =
        dispOcc && dispOccKnown
          ? (dispOcc.occupiedMs / 1000).toFixed(1)
          : "0.0";
      const busy = dispOcc !== null && dispS !== "0.0" ? dispOcc : null;
      return {
        dispellerCastingS: busy ? dispS : undefined,
        dispellerCastingSpells: busy
          ? joinSpellCounts(busy.spellNames)
          : undefined,
        dispellerCastingPreCommitted: busy
          ? busy.startedBeforeWindow
            ? "yes"
            : "no"
          : undefined,
        // Work order 2026-10-14b fix 14 (facts only): what that same
        // dispeller pressed inside the window — ae9d6fbc @163: a
        // Shadowmeld 0.46 s after the Coil, then Drink; "Shadowmeld"
        // was nowhere on the page. The presses, not an intent.
        dispellerPressed:
          busy && dispBest && occupancy
            ? dispellerPressedFact(
                dispBest.f,
                occupancy.matchStartMs,
                w.timeSeconds,
                w.timeSeconds + w.durationSeconds,
              ).dispellerPressed
            : undefined,
      };
      };
      // Rendering floor anchored to the rendered value itself: attach only
      // when the one-decimal rendering is non-zero. Zero is also what a
      // window full of instants looks like (instants emit no CAST_START), so
      // zero must never be shown — it would read as "was idle".
      const occS = occ ? (occ.occupiedMs / 1000).toFixed(1) : "0.0";
      const rootInst = extra?.rootReach?.find(
        (r) =>
          r.rootedName === w.targetName &&
          r.spellId === w.spellId &&
          Math.abs(r.atSeconds - w.timeSeconds) < 1,
      );
      const rootFact = rootInst ? rootReachProvenFact(rootInst) : null;
      const dispelSpells = ownerCanDispel
        ? inHand(owner, w).map((id) => getEnglishSpellName(id))
        : [];
      const attempted =
        ownerCanDispel && occupancy?.rawStreams
          ? cleanseAttemptedFacts(
              owner,
              w,
              occupancy.matchStartMs,
              occupancy.rawStreams,
            )
          : {};
      const used =
        ownerCanDispel && occupancy
          ? cleanseUsedFact(owner, w, occupancy.matchStartMs)
          : undefined;
      const self = selfRemovalFacts(
        w,
        owner,
        friends,
        ownerCanDispel,
        occupancy,
        extra,
      );
      return {
        ...(self.claims.length && { handClaims: self.claims }),
        id: `missed-cleanse:${w.targetName}:${Math.round(w.timeSeconds)}`,
        type: "missed-cleanse",
        t: w.timeSeconds,
        unitNames: [w.targetName],
        spell: w.spellName,
        spellId: w.spellId,
        // the owner's own removals; where the owner has none, the teammates
        // it lists instead, by the name it gives them
        ...accusing(() => {
          const buttonOf = (u: ICombatUnit, spellId: string, name: string) => ({
            holderId: u.id,
            spellId,
            name,
            atS: w.timeSeconds,
            proven:
              inHand(u, w, PROVEN).includes(spellId) &&
              !w.freedomUnproven?.includes(u.id),
            ...(w.notAloneIds?.includes(u.id) && { alone: false as const }),
          });
          return ownerCanDispel
            ? inHand(owner, w).map((id) =>
                buttonOf(owner, id, getEnglishSpellName(id)),
              )
            : eligible.map((f) =>
                buttonOf(
                  f,
                  inHand(f, w, PROVEN)[0] ?? inHand(f, w)[0] ?? "",
                  specToString(f.spec),
                ),
              );
        }, (left) =>
          ownerCanDispel
            ? {}
            : dispellerFacts(
                eligible.filter((f) => left.some((b) => b.holderId === f.id)),
              ),
        ),
        facts: {
          // Render-grid fix (2026-08-30, same bug/fix as kick-eaten): matches
          // the [UNCLEANSED DEBUFF] timeline marker (fmtTime-floored) -- 3/58
          // (5.2%) never-cleansed missed-cleanse lines on the 2026-08-30 A/B
          // corpus rounded up past it before this. (Late-cleanse windows,
          // which render no [UNCLEANSED DEBUFF] marker at all by design, are
          // unaffected either way.)
          t: fmtFactTime(w.timeSeconds),
          target: w.targetName,
          cc: w.spellName,
          duration: w.durationSeconds.toFixed(1),
          ...(w.worth !== undefined
            ? { worth: w.worth }
            : { priority: w.priority, verdict: "unsigned" }),
          postCcDamageK: (w.postCcDamage / 1000).toFixed(0),
          ...(Math.round((w.postCcAbsorbed ?? 0) / 1000) > 0
            ? { postCcAbsorbedK: ((w.postCcAbsorbed ?? 0) / 1000).toFixed(0) }
            : {}),
          // Value gate d: DR was fully fresh and the target did get re-CC'd
          // afterwards — the coach must phrase this as a cautious suggestion,
          // not as blame for a mistake (the timeline row carries the same
          // annotation, keeping both channels consistent).
          drChainRisk: w.drChainRisk ? "yes" : "no",
          dispelType: w.dispelType,
          // F-C5 (A40 = B, U7): the same root instance the [ROOT] predicate
          // swept — rooted unit + spell + floored start within 1 s.
          ...(rootFact ? { rootReachProvenS: rootFact } : {}),
          // F-C13 (A44 = A): a fact, never an exemption
          ...(w.coRemovesBacklash
            ? { coRemovesBacklash: w.coRemovesBacklash }
            : {}),
          // F-C12: which button (the owner can dispel this type)
          ...(ownerCanDispel && dispelSpells.length
            ? { ownerDispelSpell: dispelSpells.join("、") }
            : {}),
          // #12: how long every capable dispeller could not cast (the gate's
          // own intersection), floored to 0.1 s, when any
          ...(w.dispellersBlockedS !== undefined &&
          Math.floor(w.dispellersBlockedS * 10 + 1e-9) > 0
            ? {
                dispellersCcS: (
                  Math.floor(w.dispellersBlockedS * 10 + 1e-9) / 10
                ).toFixed(1),
              }
            : {}),
          // F-C14: the owner pressed the cleanse and was rejected
          ...attempted,
          // …and where it did go out inside the window (fix 9)
          ...(used ? { ownerDispelUsed: used } : {}),
          // #34(b2): what the owner's hands were doing during the window.
          // preCommitted "yes" = a counted cast started BEFORE the window
          // opened (couldn't have known); "no" = every counted cast started
          // after it (a priority choice — coach it as the choice it was).
          ...(occ && occS !== "0.0"
            ? {
                ownerCastingS: occS,
                ownerCastingSpells: joinSpellCounts(occ.spellNames),
                ownerCastingPreCommitted: occ.startedBeforeWindow
                  ? "yes"
                  : "no",
              }
            : {}),
          // DISPEL-002 (2026-08-06): set only on the lateCleanseWindows slice
          // (a cleanse DID land, just late) — undefined for ordinary "never
          // cleansed" windows, so this key is entirely absent from their
          // facts rather than rendering a misleading "latencyS=0".
          ...(w.lateDispelSeconds !== undefined
            ? { latencyS: String(Math.round(w.lateDispelSeconds)) }
            : {}),
          ...self.facts,
          ...(ownerCanDispel
            ? {}
            : {
                ...((w.actualRemoverId && w.actualRemoverId === owner.id) ||
                  w.laterDispellerIds?.includes(owner.id) || w.unknownReachIds?.includes(owner.id)
                  ? {}
                  : { ownerCanDispel: "no" }),
                // W1a (2026-09-25): a teammate already dead when the CC landed
                // cannot be asked to dispel it (1e37).
                eligibleDispellers:
                  eligible.map((f) => specToString(f.spec)).join(", ") ||
                  "no one on your team",
              }),
          ...Object.fromEntries(
            Object.entries(dispellerFacts(eligible)).filter(
              ([, v]) => v !== undefined,
            ),
          ),
        },
      };
    });
}

/**
 * F-C14 (triage missed-cleanse): the owner pressed their cleanse during the
 * window and was rejected (95127ab4: Detox ×2 "无法在昏迷时那样做" under a
 * stun). The cd-hoarded intent guard's own evidence filter and wording
 * (`filterIntentGuardEvidence` / `formatAttemptedFact`): a press just before
 * a same-spell success, or a not-ready inside the owner's own GCD, is not
 * blocked intent.
 *
 * `attempted` is unnamed and reads as the card's own button, so it holds only
 * the expected removals; a refused reserved one (Mass Dispel, ruling 34) is a
 * fact of its own, under its own name.
 */
function cleanseAttemptedFacts(
  owner: any,
  w: Pick<
    IMissedCleanseWindow,
    | "timeSeconds"
    | "durationSeconds"
    | "dispelType"
    | "targetCharmed"
    | "cleanseWasOnCD"
  >,
  matchStartMs: number,
  rawStreams: RawStreams,
): { attempted?: string; reservedDispelAttempted?: string } {
  // presses only — no Stasis replays (`ownerPressEvents`)
  const successes = (ownerPressEvents(owner) as any[]).filter(
    (c) => c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  const sec = (c: any) => (c.logLine.timestamp - matchStartMs) / 1000;
  const ownCastSuccessSeconds = successes.map(sec);
  const refused = (id: string) =>
    filterIntentGuardEvidence(
      castFailedInWindow(
        rawStreams,
        owner.id,
        w.timeSeconds,
        w.timeSeconds + w.durationSeconds,
        Number(id),
      ),
      successes.filter((c) => c.spellId === id).map(sec),
      // ruling C1's reading, extended by the user 2026-10-25 (fact5 D6): a
      // GCD-refused press of the ready cleanse, never cast later in the
      // window, is an attempt. Ready AT THE PRESS: the window's own reading,
      // and no cast of this cleanse inside its official cooldown before the
      // press (codex 20-F18-01 #1, 2ae71234 r3 1:44: Purify cast at 104.11 s,
      // refused at 104.12 / 104.29 / 106.55 s on its 8 s cooldown). A
      // talent-shortened cooldown or a second charge reads "not ready" —
      // the refusal is dropped, as before the extension.
      {
        presser: owner,
        ownCastSuccessSeconds,
        keepGcdLockedUntilS: w.timeSeconds + w.durationSeconds,
        readyAt: (s: number) => {
          if (w.cleanseWasOnCD) return false;
          const cd = effectiveCooldownSeconds(id) ?? 0;
          return !successes.some(
            (c) => c.spellId === id && sec(c) < s && sec(c) >= s - cd,
          );
        },
      },
    );
  const attempted = formatAttemptedFact(
    expectedRemovalSpellIdsFor(owner, w.dispelType, w.targetCharmed).flatMap(
      refused,
    ),
  );
  const reserved = removalSpellIdsFor(owner, w.dispelType, w.targetCharmed)
    .filter((id) => RESERVED_REMOVAL_IDS.has(id))
    .flatMap((id) => {
      const fact = formatAttemptedFact(refused(id));
      return fact ? [`${getEnglishSpellName(id)} ${fact}`] : [];
    });
  return {
    ...(attempted ? { attempted } : {}),
    ...(reserved.length
      ? { reservedDispelAttempted: reserved.join("、") }
      : {}),
  };
}

/** `dispellerPressed`: a teammate dispeller's successful casts inside the
 * window, in order, "Shadowmeld +0.4s、Drink +1.1s" (seconds after the
 * window's start, floored to 0.1 s); at most DISPELLER_PRESSED_MAX, then
 * "…". No ", " inside (`checkFactsBlockIntegrity`). */
const DISPELLER_PRESSED_MAX = 6;
export function dispellerPressedFact(
  f: any,
  matchStartMs: number,
  fromS: number,
  toS: number,
): Record<string, string> {
  const successRows = ((f.spellCastEvents ?? []) as any[]).filter(
    (c) => c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  const noPress = noPressForUnit(f, successRows, Infinity, isNoPlayerPressRow);
  const presses = successRows
    // a passive proc logged as a cast is not a press (codex 40-FT-83:
    // Reclamation read as something the paladin pressed), nor a copy of
    // another press (pipeline T12: 1d26a991 Twin Flame beside Disintegrate)
    // …nor an Overgrowth bundle's Rejuvenation row (T674, ruling R204)
    .filter((c) => !noPress(c))
    .map((c) => ({
      t: (c.logLine.timestamp - matchStartMs) / 1000,
      name: getEnglishSpellName(String(c.spellId), c.spellName),
    }))
    .filter((c) => c.t >= fromS && c.t <= toS)
    .sort((a, b) => a.t - b.t);
  if (!presses.length) return {};
  const shown = presses
    .slice(0, DISPELLER_PRESSED_MAX)
    .map(
      (c) =>
        `${c.name} +${(Math.floor((c.t - fromS) * 10 + 1e-9) / 10).toFixed(1)}s`,
    );
  return {
    dispellerPressed:
      shown.join("、") + (presses.length > DISPELLER_PRESSED_MAX ? "、…" : ""),
  };
}

/** Where the owner's own dispel for this debuff went out inside the window
 * (work order 2026-10-14b fix 9): 9d899d10 @99 read `attempted=pressed but
 * rejected (尚未恢复×1)` alone while Purify Spirit went out three times in
 * the 33.6 s window, every time on the mage — as if the dispel had been
 * locked out. "Purify Spirit×3 on Ssjcowkok +7.4/+16.3/+30.4s", one group
 * per spell and target in time order, offsets after the window's start
 * floored to 0.1 s; a success in the window's last 0.1 s is left out (that
 * is the dispel that ENDED a late-cleanse window, `latencyS`). No ", "
 * inside (`checkFactsBlockIntegrity`). */
function cleanseUsedFact(
  owner: any,
  w: Pick<
    IMissedCleanseWindow,
    "timeSeconds" | "durationSeconds" | "dispelType" | "targetCharmed"
  >,
  matchStartMs: number,
): string | undefined {
  const ids = new Set(
    removalSpellIdsFor(owner, w.dispelType, w.targetCharmed).map(String),
  );
  const endS = w.timeSeconds + w.durationSeconds;
  const used = ((owner.spellCastEvents ?? []) as any[])
    .filter(
      (c) =>
        c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS &&
        ids.has(String(c.spellId)),
    )
    .map((c) => ({
      t: (c.logLine.timestamp - matchStartMs) / 1000,
      spell: getEnglishSpellName(String(c.spellId), c.spellName),
      // Reverse Magic is an area around the Demon Hunter: no target to
      // name (R242; codex 85-tk-L11-T679-1 #7, 1215 7dc02282 r0 1:46 read
      // "Reverse Magic on  +0.8s" off the press's empty destination)
      on:
        String(c.spellId) === REVERSE_MAGIC_SPELL_ID
          ? null
          : String(c.destUnitName ?? "?"),
    }))
    .filter((c) => c.t >= w.timeSeconds && c.t < endS - 0.1)
    .sort((a, b) => a.t - b.t);
  if (!used.length) return undefined;
  const groups = new Map<string, number[]>();
  for (const c of used) {
    const k = `${c.spell}\u0000${c.on ?? "\u0001"}`;
    groups.set(k, [...(groups.get(k) ?? []), c.t - w.timeSeconds]);
  }
  return [...groups]
    .map(([k, offs]) => {
      const [spell, on] = k.split("\u0000");
      const n = offs.length > 1 ? `×${offs.length}` : "";
      const where = on === "\u0001" ? "" : ` on ${on}`;
      return `${spell}${n}${where} ${offs.map((o) => `+${(Math.floor(o * 10) / 10).toFixed(1)}`).join("/")}s`;
    })
    .join("、");
}

/** "精神控制, 精神控制, 快速治疗" → "精神控制×2, 快速治疗" */
function joinSpellCounts(names: string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  // "、", never ", ": a facts block is a ", "-joined k=v list and every
  // text-side parser (the eval gate's `parseFactsBlock`, `interpolateResponses`)
  // splits on ", " — a comma inside a value truncates it (2026-09-16 A/B:
  // `ownerCastingSpells=Mind Control, Mind Blast` rendered as "Mind Control"
  // in both arms). `checkFactsBlockIntegrity` is the gate for this invariant.
  return [...counts].map(([n, c]) => (c > 1 ? `${n}×${c}` : n)).join("、");
}

/** `joinSpellCounts` for presses made after a kick, with WHEN each was made:
 * "Reversion +2.5s、Rescue +3.9s", a repeated spell as
 * "Riptide×5 +0.0/+0.3/+1.8/+1.9/+2.1s". Offsets are seconds after the
 * kick, floored to 0.1 s. Without them the model invented an order (triage
 * 2026-09-29 F-K7f, 141470d0 @198: Reversion at +2.5 s and Rescue at +3.9 s
 * read as presses made at once). No ", " inside (`checkFactsBlockIntegrity`). */
function joinPressesWithOffsets(
  presses: CastFailedEvent[],
  kickS: number,
): string {
  const bySpell = new Map<string, number[]>();
  for (const h of [...presses].sort((a, b) => a.tSeconds - b.tSeconds)) {
    const name = getEnglishSpellName(String(h.spellId), h.spellName);
    const list = bySpell.get(name) ?? [];
    list.push(h.tSeconds - kickS);
    bySpell.set(name, list);
  }
  // the epsilon keeps 101.3 − 100 (= 1.2999…) from flooring to +1.2
  const off = (d: number) => `+${(Math.floor(d * 10 + 1e-6) / 10).toFixed(1)}`;
  return [...bySpell]
    .map(
      ([n, ds]) =>
        `${n}${ds.length > 1 ? `×${ds.length}` : ""} ${ds.map(off).join("/")}s`,
    )
    .join("、");
}

/**
 * The owner's presses the game refused inside `[fromS, toS]` (seconds from
 * `startTime`) of spells that did not go out at all in it — a spell that
 * also went out inside the span is GCD key spam, not a button that was not
 * there. One press under two ids is one spell (`pressIdsMatch`; pipeline
 * T561, GH #268 J3: c3b9a3ae r1 1:06, Typhoon's button 132469 refused 80 ms
 * after its cast 61391 went out was listed as a spell that never did).
 * position-mistake's `refusedPresses`. A save the owner's pet pressed as its
 * own spell went out as the owner's (`petPressedSaveRows`, the ledger's
 * reading; pipeline T549, batch review 80-WSL-B294-1 #4: 605 bdce91c4
 * 3:46.535, the pet's 53271 and the hunter's 272682 "Not yet recovered" in
 * one ms).
 */
export function refusedNeverWentOut(
  owner: {
    id: string;
    spellCastEvents?: readonly unknown[];
    petSpellCastEvents?: readonly unknown[];
  },
  castFailed: readonly CastFailedEvent[],
  startTime: number,
  fromS: number,
  toS: number,
): CastFailedEvent[] {
  const wentOut = (
    [
      ...(owner.spellCastEvents ?? []),
      ...petPressedSaveRows(
        owner as Partial<
          Pick<ICombatUnit, "spellCastEvents" | "petSpellCastEvents">
        >,
        ENEMY_ONLY_SAVE_IDS,
      ),
    ] as any[]
  )
    .filter((c) => {
      const tS = (c.logLine.timestamp - startTime) / 1000;
      return (
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        tS >= fromS &&
        tS <= toS
      );
    })
    .map((c) => ({ id: String(c.spellId), name: String(c.spellName ?? "") }));
  return castFailed.filter(
    (f) =>
      f.unitGuid === owner.id &&
      f.tSeconds >= fromS &&
      f.tSeconds <= toS &&
      !wentOut.some((c) =>
        pressIdsMatch(String(f.spellId), c.id, f.spellName, c.name),
      ),
  );
}

/** Worth a purge whatever else goes on. */
const highPurge = (w: Pick<IMissedPurgeWindow, "priority">): boolean =>
  w.priority === "Critical" || w.priority === "High";

/** Whose purge a missed one was, and the window it was missed in where that is
 * what it is held against them for. */
const missedPurgeButtons = (
  w: Pick<
    IMissedPurgeWindow,
    "timeSeconds" | "heldBy" | "killWindowDefensesDown"
  >,
  forTheWindow: boolean,
): AccusedButton[] => [
  ...(w.heldBy ?? []).map((b) => ({ ...b, atS: w.timeSeconds })),
  ...(forTheWindow ? (w.killWindowDefensesDown ?? []) : []),
];

/** …for a page that holds every one missed in a kill window against them. */
export const missedPurgeCharge = (
  w: Parameters<typeof missedPurgeButtons>[0],
) => chargeOn(() => missedPurgeButtons(w, true));

/** missed-purge mapping (pure function): a high-value enemy buff ran its full
 * duration without being purged. Only Critical/High, or windows falling inside
 * one of our kill windows, are reported; windows where purge was on cooldown
 * are not. */
export function missedPurgeEvents(
  windows: Pick<
    IMissedPurgeWindow,
    | "timeSeconds"
    | "durationSeconds"
    | "enemyName"
    | "spellName"
    | "spellId"
    | "priority"
    | "purgeWasOnCD"
    | "duringKillWindow"
    | "killWindowDefensesDown"
    | "purgersLockedOut"
    | "losReachable"
    | "purgeableOnTarget"
    | "heldBy"
  >[],
): CandidateEvent[] {
  return windows
    .filter(
      (w) =>
        !w.purgeWasOnCD &&
        // Feasibility gate (same as on the cleanse side): CC'd/locked out, or
        // data exists and nobody could reach → keep it out of the menu
        !w.purgersLockedOut &&
        w.losReachable !== false &&
        (highPurge(w) || w.duringKillWindow === true),
    )
    .sort(
      (a, b) =>
        Number(b.duringKillWindow ?? false) -
          Number(a.duringKillWindow ?? false) ||
        b.durationSeconds - a.durationSeconds,
    )
    .slice(0, roomFor(MISSED_PURGE_CAP))
    .map((w) => ({
      id: `missed-purge:${w.enemyName}:${Math.round(w.timeSeconds)}`,
      type: "missed-purge",
      t: w.timeSeconds,
      unitNames: [w.enemyName],
      spell: w.spellName,
      spellId: w.spellId,
      // (a buff only the kill window makes worth a purge)
      ...accusing(() => missedPurgeButtons(w, !highPurge(w))),
      // …and beside one worth it anyway, what the card says of the window
      ...(highPurge(w) &&
        w.duringKillWindow &&
        w.killWindowDefensesDown?.length && {
          handClaims: [
            { facts: ["inKillWindow"], buttons: w.killWindowDefensesDown },
          ],
        }),
      facts: {
        t: fmtFactTime(w.timeSeconds),
        enemy: w.enemyName,
        buff: w.spellName,
        duration: w.durationSeconds.toFixed(1),
        priority: w.priority,
        inKillWindow: w.duringKillWindow ? "yes" : "no",
        // B13e: a purge takes one of the purgeable buffs on the target
        ...(w.purgeableOnTarget !== undefined
          ? { purgeableOnTarget: String(w.purgeableOnTarget) }
          : {}),
      },
    }));
}

/** kick-eaten mapping (pure function): the owner hard-cast into an enemy
 * interrupt (especially coachable for healers: fake-casting).
 *
 * 排序键:2026-08-20 实测 lockoutDurationSeconds 无信息(840 条全部落在
 * 3–4s —— 2026-09-02 GH #62 查明那不是信息缺失而是 kickLockoutSeconds 当时
 * 对每个踢技都回答 3s 回退;2026-09-04 起读官方 DB2 PvP 时长、语料做校验门,
 * 法术反制 5 / 法术封锁 5 / 压制 4 / 风剪 2 / 近战踢 3,但排序键仍不用它),当时挂账「要新的排序谓词,另行立项」—— 2026-08-25 落地为
 * BACKLOG #36(b) 的 `postKick`(被踢后 5s 的行为):idle(整窗零施法,
 * 最该教)排最前,acted(动了但没换学派)次之,switched(换学派打穿
 * 锁定,几乎不用教)最后;同档内按时间。语料锚:切换率跟专精能力上限走
 * (戒律 76–80% vs 神骑 8%),同专精内 idle 率才是可教的那一半。 */

export function kickEatenEvents(
  instances: (Pick<
    ReturnType<typeof analyzePlayerCCAndTrinket>["interruptInstances"][number],
    | "atSeconds"
    | "lockoutDurationSeconds"
    | "kickSpellName"
    | "interruptedSpellName"
    | "sourceName"
    | "sourceLabel"
    | "postKick"
    | "firstActionDelayS"
    | "switchSpellName"
    | "switchDelayS"
    | "switchWasHardCast"
    | "nearestKickerDistYd"
    | "kickersInRange"
    | "kickDepthPct"
    | "ccInWindowS"
  > &
    Partial<
      Pick<
        ReturnType<
          typeof analyzePlayerCCAndTrinket
        >["interruptInstances"][number],
        | "nearestKickerName"
        | "maxKickRangeYd"
        | "maxKickRangeSlackYd"
        | "maxKickRangeLateYd"
        | "otherKickRangeFloor"
        | "sourceDistYd"
        | "sourceKickReadyInS"
        | "sourceGapCloser"
        | "sourceGapClosersAway"
        | "sourceGapCloserUp"
        | "sourceKickAsked"
        | "kicksAsked"
        | "kickerFactsUntold"
        | "kickerFactsWays"
        | "ownerImmobileBy"
        | "kickImmunityEnded"
        | "ownerImmobileEndedIntoCastS"
        | "switchWasEmpowered"
        | "switchWasChanneled"
        | "firstActionSpellName"
        | "castStartS"
        | "castWindowS"
        | "diedAfterKickS"
        | "roundEndedAfterKickS"
        | "sourceDistSampleGapS"
        | "nearestKickerSampleGapS"
        | "kickLandedFromYd"
      >
    > &
    Partial<
      Pick<
        ReturnType<
          typeof analyzePlayerCCAndTrinket
        >["interruptInstances"][number],
        "channelS" | "channelPressTarget"
      >
    > &
    Partial<
      Pick<
        ReturnType<
          typeof analyzePlayerCCAndTrinket
        >["interruptInstances"][number],
        | "interruptedSpellId"
        | "kickSpellId"
        | "sourceId"
        | "lockEndedBySuccessS"
        | "wentOutInLockS"
        | "kickSilenceS"
      >
    >)[],
  owner: { id: string; name: string },
  /** Reliability audit A1 (2026-09-24): the owner's rejected presses. Without
   * them `postKick` is read off SUCCESSFUL casts only, and the line told the
   * model "no cast for 5s" / "waited out the lockout" while the player was
   * pressing — 825ca842 @263 pressed Hammer of Justice 4× inside the 2 s
   * lockout, 7c598eeb r0 @91 pressed Mind Control / Holy Fire 7× (line of
   * sight, then disoriented). Absent / `available:false` = today's behaviour
   * (old archives have no raw stream). */
  intent?: {
    rawStreams?: RawStreams;
    /** The owner's successful casts, seconds from match start — feeds the
     * shared `filterIntentGuardEvidence` exactly as cd-hoarded feeds it. */
    ownerCasts: { spellId: string; tSeconds: number }[];
    /** the owner's unit (that guard's `presser`) */
    presser?: object;
  },
  /** Reliability audit D4(d) (2026-09-25): the interrupted spell's reach
   * for the owner and the kick's cast range for the kicker (official DB2
   * ranges with talents, `spellReachForCaster` / `spellRangeForCaster`).
   * null when the kick's range is unknown. `yourReachYd` is absent for a
   * caster-centred spell (`isCasterCentredSpell`, F-K6c: Ebon Might printed
   * `yourReachYd=500`, the radius of its effect) and when it is unknown.
   * The legend may coach "cast from outside kick range" only through
   * `facts.outRangeable` (`outRangeFact`). */
  reach?: (k: (typeof instances)[number]) => {
    yourReachYd?: number;
    /** the spell's cast range without an area's radius — what the out-range
     * verdict compares with the kick (`outRangeFact` condition 1) */
    yourCastRangeYd?: number;
    kickRangeYd: number;
    /** the kick range is only a floor for the kicker (`kickEatenReach`) */
    kickRangeFloor?: true;
  } | null,
  /** GH #113 (2026-09-25): both sides' pressure during the lockout
   * (`kickPressure.ts`). A kick with both sides calm and no burst of ours
   * ready is not listed; every listed kick carries the facts. Absent = no
   * filter and no facts (hand-built fixtures). */
  pressure?: (k: (typeof instances)[number]) => KickPressure,
  /** The owner's own cancelled hardcasts and the enemy kicks they baited
   * (`castCancels.ts`) — the "you already fake-cast" contrast. null when the
   * owner is not the player who recorded the log (no SPELL_CAST_FAILED). */
  cancels?: OwnerCastCancels | null,
): CandidateEvent[] {
  // hand-built fixtures pass no `intent`: they keep the visible reading
  const refusals = intent
    ? refusedPressesVisible(intent.rawStreams, owner.id)
    : "yes";
  const withPresses = instances
    .map((k) => ({
      id: `kick-eaten:${owner.id}:${Math.round(k.atSeconds)}`,
      t: k.atSeconds,
      k,
      rejected: rejectedPressesAfterKick(k, owner.id, intent),
      pressed: allRejectedPressesAfterKick(k, owner.id, intent),
      p: pressure?.(k),
    }))
    .filter(({ p }) => !p || !kickIsHarmless(p));
  // before the ranking and the cap: which kicks they keep depends on whether
  // the refused presses can be read, and an id must not (review 2026-12-31:
  // 51.1 took the id of the 50.8 that the cap had dropped)
  suffixCollidingIds(withPresses);
  // Ruling A34 (2026-09-30, triage F-K12a): inside a coachability tier the
  // kicks are ordered by what was at stake (`kickPressureTier`: death, then
  // crisis HP, then a burst running, then only a burst ready), then by time —
  // the cap used to keep the EARLIEST two, so a kick with a teammate at 38 %
  // lost to two earlier burst-only kicks (eb8041ce @87.6). And a kick with a
  // death or a crisis-HP fact does not count toward that cap — for the first
  // `KICK_EATEN_EXEMPT_CAP` of them (user ruling 2026-10-01); past that it
  // counts like any other kick, so a round lists at most 2 + 2. Without the
  // pressure closure (hand-built fixtures) every kick is tier 2: the old
  // order, the old cap.
  const tierOf = (p: KickPressure | undefined) => (p ? kickPressureTier(p) : 2);
  // B6 (user ruling 2026-10-06; a fact, no new accusation): the round's kicks
  // on the player by kicker — EVERY kick passed in, the harmless ones and
  // the ones the cap drops included, so a line can say "this kicker, 7 times,
  // on these spells" when the menu lists 4 (141470d0: Counter Shot ×7).
  // Keyed by the log's own name, as before: the printed label names a pet
  // through its owner, so two pets of one owner share it (codex
  // 85-tk-N-T116-1) — the label is only what the fact prints (T116)
  const byKicker = new Map<string, Map<string, number>>();
  for (const k of instances) {
    const spells = byKicker.get(k.sourceName) ?? new Map<string, number>();
    spells.set(
      k.interruptedSpellName,
      (spells.get(k.interruptedSpellName) ?? 0) + 1,
    );
    byKicker.set(k.sourceName, spells);
  }
  const sameKickerFact = (
    kicker: string,
    label: string,
  ) => {
    const spells = [...(byKicker.get(kicker) ?? [])].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    const total = spells.reduce((n, [, c]) => n + c, 0);
    if (total < 2) return undefined;
    return {
      sameKicker: `${label} ×${total} (${spells.map(([name, c]) => `${name} ×${c}`).join(" + ")})`,
    };
  };
  let capped = 0;
  let exempt = 0;
  const rows = withPresses
    .sort(
      (a, b) =>
        // Shared rank (ccTrinketAnalysis.ts) — never a second severity table
        // here: the cap decides which kicks the model ever sees, so the
        // ordering and the field it reads must not be able to drift apart.
        postKickSeverityRank(a.k, a.rejected.length, refusals) -
          postKickSeverityRank(b.k, b.rejected.length, refusals) ||
        tierOf(a.p) - tierOf(b.p) ||
        a.k.atSeconds - b.k.atSeconds,
    )
    .filter(({ p }) => {
      if (
        tierOf(p) <= KICK_CAP_EXEMPT_MAX_TIER &&
        exempt < KICK_EATEN_EXEMPT_CAP
      ) {
        exempt++;
        return true;
      }
      return capped++ < roomFor(KICK_EATEN_CAP);
    })
    .map(({ id, k, pressed, p }) => ({
      id,
      k,
      p,
      followUp: postKickObservation(
        k,
        pressed,
        intent?.ownerCasts,
        instances,
        refusals,
      ),
    }))
    .map(({ id, k, p, followUp }) => withEnemyHands(k, reach?.(k), {
      postKickTiming: followUp.hasTiming,
      id,
      type: MENU_TYPES.kick,
      // both sides calm: the kick is listed for these alone (`kickIsHarmless`)
      ...(p?.burstReady.length
        ? accusing(() => p.burstReadyButtons ?? [])
        : {}),
      ...(p?.ours.burstSources
        ? { enemyBurstSources: p.ours.burstSources }
        : {}),
      ...(p?.theirs.burstSources
        ? { ourBurstSources: p.theirs.burstSources }
        : {}),
      t: k.atSeconds,
      unitNames: [owner.name, k.sourceLabel ?? k.sourceName],
      spell: k.interruptedSpellName,
      facts: {
        // Render-grid fix (2026-08-30, CLAUDE.md Shared-Predicate Rule): the
        // matching [KICK] timeline line renders via fmtTime (floors to the
        // whole second); fmtFactNum's toFixed(1) rounds instead, so an
        // x.95-x.99 atSeconds rendered "t=(x+1).0s" while [KICK] still showed
        // the second still in progress -- 20/209 kick-eaten lines (9.6%) on
        // the 2026-08-30 A/B corpus. fmtFactTime truncates instead, keeping
        // this fact on the same whole-second grid as the timeline marker.
        t: fmtFactTime(k.atSeconds),
        interrupted: k.interruptedSpellName,
        kick: k.kickSpellName,
        source: k.sourceLabel ?? k.sourceName,
        lockout: fmtKickLockoutSeconds(k.lockoutDurationSeconds),
        // Reliability audit D4(c) (2026-09-25): WHICH school the kick locked
        // (the interrupted spell's official school — the same
        // `spellSchoolMask` the switched/acted classification tests). Without
        // it the model wrote "a kick locks only that school; instants are not
        // locked" (e9ea8a0c @363) — every spell of the school is locked,
        // instants included. Absent when the official mask is unknown.
        //
        // A multi-school name alone ("Chaos") read as one school: the model
        // told a Destruction Warlock that Fire stays open after a Chaos Bolt
        // kick (2026-09-26 fake-cast check, 114 twice) — Chaos contains
        // Fire. A multi-school lock now lists its schools.
        ...(() => {
          const mask = k.interruptedSpellId
            ? spellSchoolMask(k.interruptedSpellId)
            : undefined;
          const school = getSpellSchoolName(mask);
          if (!school || mask === undefined) return undefined;
          const parts = [1, 2, 4, 8, 16, 32, 64]
            .filter((b) => (mask & b) === b)
            .map((b) => getSpellSchoolName(b))
            .filter((n): n is string => n !== null);
          return {
            lockedSchool:
              parts.length > 1 ? `${school} (${parts.join(" + ")})` : school,
          };
        })(),
        // F21: the kick's own spell also silenced the player (Shield of
        // Virtue) — the duration the `[SILENCE]` line prints for that aura
        // (`renderedCcDuration`). Without it the row read as one locked
        // school and every other one free.
        ...(k.kickSilenceS != null
          ? {
              kickSilence: renderedCcDuration({
                durationSeconds: k.kickSilenceS,
              }),
            }
          : {}),
        ...(() => {
          const r = reach?.(k);
          if (!r) return undefined;
          // F07: the kick landed from farther than its table range (model
          // centres; the range is hitbox to hitbox). Compared with the range
          // as the row prints it, so the gate re-reads the same two numbers.
          const landedYd =
            k.kickLandedFromYd != null &&
            k.kickLandedFromYd > Math.round(r.kickRangeYd)
              ? k.kickLandedFromYd
              : undefined;
          return {
            ...(r.yourReachYd !== undefined && Number.isFinite(r.yourReachYd)
              ? { yourReachYd: String(Math.round(r.yourReachYd)) }
              : {}),
            kickRangeYd: String(Math.round(r.kickRangeYd)),
            ...(landedYd !== undefined
              ? { kickLandedFromYd: landedYd.toFixed(1) }
              : {}),
            // (a reason the other kickers give is said where it stands
            // whether they had their kicks or not)
            ...(!k.kickerFactsWays ||
            k.kickerFactsWays
              .map((w) => outRangeFact({ ...k, ...w }, r, landedYd).outRangeable)
              .every((why, _, all) => why === all[0])
              ? outRangeFact(k, r, landedYd)
              : {}),
          };
        })(),
        ...(k.sourceDistYd != null
          ? {
              sourceDistYd: distanceFact(
                k.sourceDistYd,
                k.sourceDistSampleGapS,
              ),
            }
          : {}),
        ...(k.sourceKickReadyInS != null
          ? {
              sourceKickReadyAtCastStart: `no (ready ${k.sourceKickReadyInS.toFixed(1)}s later)`,
            }
          : {}),
        ...(k.nearestKickerDistYd != null
          ? {
              nearestKickerDistYd: distanceFact(
                k.nearestKickerDistYd,
                k.nearestKickerSampleGapS,
              ),
            }
          : {}),
        ...(k.nearestKickerDistYd != null && k.nearestKickerName
          ? { nearestKicker: k.nearestKickerName }
          : {}),
        ...(k.kickersInRange != null
          ? { kickersInRange: String(k.kickersInRange) }
          : {}),
        ...(k.maxKickRangeYd != null
          ? { maxKickRangeYd: String(Math.round(k.maxKickRangeYd)) }
          : {}),
        ...(k.ownerImmobileBy
          ? { youImmobileAtCastStart: k.ownerImmobileBy }
          : {}),
        ...(k.ownerImmobileBy && k.ownerImmobileEndedIntoCastS != null
          ? {
              youImmobileEndedS: (
                Math.floor(k.ownerImmobileEndedIntoCastS * 10 + 1e-9) / 10
              ).toFixed(1),
            }
          : {}),
        ...(k.kickDepthPct != null
          ? { kickDepthPct: String(k.kickDepthPct) }
          : {}),
        ...(k.kickImmunityEnded
          ? {
              kickImmunityEnded: `${k.kickImmunityEnded.auraName} ${k.kickImmunityEnded.intoCastS.toFixed(1)}s into the cast`,
            }
          : {}),
        // W1k: the kick hit the channel after the spell had gone out
        ...(k.channelS != null
          ? {
              phase: "channel",
              channelS: k.channelS.toFixed(1),
              ...(k.channelPressTarget
                ? { channelPressTarget: k.channelPressTarget }
                : {}),
            }
          : {}),
        // A3 (2026-09-25): seconds of the window the player could not act
        // for another reason (CC, silence, another kick). Only when the
        // one-decimal rendering is non-zero — zero is "no evidence of CC",
        // never shown as a fact.
        ...(k.ccInWindowS != null && k.ccInWindowS >= 0.1
          ? { ccInWindowS: k.ccInWindowS.toFixed(1) }
          : {}),
        // BACKLOG #36(b): the behavior fact the model can actually coach on.
        // 2026-09-06: the `switched` wording used to assert "kept playing
        // through the lockout (other school, first cast Xs later)". Two
        // things were wrong with that sentence and BOTH are fixed here —
        // the CLASSIFICATION is untouched, only what the line may claim.
        //
        //  (a) It welded two different casts together. The delay came from
        //      `firstActionDelayS` (the first cast of any kind) while the
        //      "other school" claim came from the first DISJOINT-school cast,
        //      which can be a later, different spell (match 825ca842: first
        //      cast 0.5s, the disjoint one — Will to Survive — 2.0s). The
        //      line now cites the switching cast's own delay.
        //  (b) "kept playing" over-claimed. `switched` only requires a
        //      disjoint school mask, not a hardcast: 276/292 corpus switches
        //      were instants — Cat Form, Hover, Will to Survive, the PvP
        //      trinket — and read to the model as "the lockout cost nothing"
        //      (packages/eval/scripts/postKickSwitchAudit.ts). Naming the
        //      spell lets the model tell "Cat Form + Wild Charge" (a
        //      disengage) from "Flash Heal" (really kept casting); the old
        //      text rendered those two identically.
        //
        // `switchWasHardCast` is three-state: null (no cast-start data, or
        // an old archive) prints no qualifier at all rather than guessing,
        // and `false` says "not a hard cast" because parser-compat exposes
        // no channel events — a channel cannot be told from an instant here,
        // so the line must not claim it is one. (It said "instant or
        // channel" until 2026-09-25: next to "another school" that read as
        // "instants escape the lockout" — reliability audit D4(c).) The qualifier
        // is joined with "; " not ", ": a ", " inside a facts value is cut off
        // by every text-side facts parser (`checkFactsBlockIntegrity`).
        // The TEXT counts every rejected press (round-1 rerun #4, 825ca842
        // @263: HoJ pressed 4× in the lockout rendered "pressed 1x" — three
        // were 尚未恢复 GCD presses the intent filter drops); the ranking above
        // keeps the filtered evidence set, as cd-hoarded does.
        postKick: followUp.text,
        ...(p ? kickPressureFacts(p) : {}),
        ...castStartFacts(p, k.castStartS),
        ...(cancels ? castCancelFacts(cancels, k) : {}),
        ...(cancels ? stoppedJustBeforeFact(cancels, k.castStartS) : {}),
        ...sameKickerFact(k.sourceName, k.sourceLabel ?? k.sourceName),
      },
    }));
  return rows satisfies ExactMenuRows<"kick", typeof rows>;
}

/**
 * GH #148 item 4 (user 2026-11-03 「可能需要修一下」, 2026-11-04 「一起做」):
 * the id keys a kick by its ROUNDED second, so two kicks on the same player
 * that round to one second shared one id — a Counter Shot at 50.8 s and a
 * Kick at 51.1 s both read `kick-eaten:<owner>:51`, and the audit tied any
 * comment on either to one of them (605 capture: 2 prompts). The earlier
 * kick keeps the id it always had; each later one in the same second gets
 * `#2`, `#3`, … — every id that never collided is byte-for-byte unchanged.
 * Among every kick that could be listed, before the cap picks: a dropped
 * kick keeps its id to itself.
 */
export function suffixCollidingIds<T extends { id: string; t: number }>(
  rows: T[],
): T[] {
  const byId = new Map<string, T[]>();
  for (const r of rows) byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
  for (const group of byId.values()) {
    if (group.length < 2) continue;
    [...group]
      .sort((a, b) => a.t - b.t)
      .forEach((r, i) => {
        if (i > 0) r.id = `${r.id}#${i + 1}`;
      });
  }
  return rows;
}

/** Could the player have cast this from outside the kick's range? One fact,
 * `outRangeable=yes (…)` / `withhold (…)`, with the first reason that closes it —
 * the only thing the legend may hang "cast from outside kick range" on
 * (triage 2026-09-29 F-K6a / F-K6b / F-K6c / F-K6d, user ruling A12 = B with
 * U2, 2026-09-30). The advice is a permission, so anything unknown closes
 * it. In order:
 *  1. the spell must reach farther than the source's kick (no `yourReachYd`
 *     for a caster-centred spell) — by its CAST range (`yourCastRangeYd`):
 *     `yourReachYd` adds an area's radius (Ring of Frost 30 + 8, Arcane
 *     Surge 40 + 8), and the radius does not let the caster stand farther
 *     from a kicker; a kick during the CHANNEL (`channelS`) is closed too —
 *     the facts are from the cast's start and the kicker had the whole
 *     channel to walk in;
 *  2. the SOURCE must have stood outside its own kick range at cast start
 *     (`sourceDistYd`; no distance = closed) — outside by more than
 *     `RANGE_HITBOX_SLACK_YD`: positions are model centres and the game
 *     measures to the hitbox, so a Paladin 5.6 yd away is inside a 5 yd
 *     Rebuke (605 S2 files: 60 of the 188 lines the nominal range left
 *     open had the kicker 0.1–2 yd beyond it, 27 of them Rebuke);
 *  3. it must not have used a gap-closer in the second before
 *     (`GAP_CLOSER_USED_WINDOW_S`), nor have had one ready, nor cast one or
 *     got one back during the cast, nor one whose state is unknown
 *     (`gapCloserStateOver`);
 *  4. no other ready, free kicker stood inside — or within the same hitbox
 *     slack of — a kick that reaches as far as the spell
 *     (`maxKickRangeSlackYd`), nor one whose kick came back between the
 *     cast's start and this kick (`maxKickRangeLateYd`);
 *  5. the player was not rooted or in hard CC (`ownerImmobileBy`);
 *  6. the source must have stood outside its kick range by more than it
 *     could WALK during the cast (B-tier X3, user ruling 2026-10-06):
 *     distance − kick range must exceed `castWindowS` × `KICK_RUN_SPEED_YD_S`
 *     (7 yd/s — the run speed kick-priority's reach model gives the owner).
 *     5e8b11c1 @43.6: the Death Knight stood 18.4 yd off a 15 yd Mind Freeze,
 *     walked the 3.4 yd inside the Hex cast, and the line said the kick could
 *     have been out-ranged. A cast window the log does not give closes it.
 *     Tested last, so a line another condition closes keeps that reason.
 * A gap-closer the kicker never cast this round is not in its kit as far as
 * the log shows, and the legend says `yes` covers only the ones it was seen
 * using. Values never contain ", " (`checkFactsBlockIntegrity`).
 *
 * Re-eval 2026-10-08, F07 — two readings the verdict has to respect:
 *  - a distance read across position samples more than `INTERP_MAX_GAP_MS`
 *    apart (`sourceDistSampleGapS`) is a guess, and a permission is not
 *    built on a guess: it closes, like an unknown distance;
 *  - `landedYd`, the centre distance this very kick landed from when that
 *    exceeds its table range (`kickLandedFromYd`): the kicker reached from
 *    there, so "outside kick range" (2) and "could walk in" (6) measure from
 *    it, not from the table number (0068182d @72.5: a 5 yd Rebuke landing
 *    from 10.6 yd). */
export const KICK_OUTRANGE_YES =
  "yes (kicker outside kick range; no gap-closer of theirs just used or ready)";

/** `11.0`, or `~11 (position samples 2.3s apart)` when the positions behind
 * it were read across samples that far apart (`sourceDistSampleGapS`). No
 * ", " inside. Also what the gate reads (`checkKickEatenRangeFacts`). */
export function distanceFact(
  yd: number,
  sampleGapS: number | null | undefined,
): string {
  return sampleGapS == null
    ? yd.toFixed(1)
    : `~${Math.round(yd)} (position samples ${sampleGapS.toFixed(1)}s apart)`;
}

function outRangeFact(
  k: {
    sourceDistYd?: number | null;
    maxKickRangeYd?: number | null;
    maxKickRangeSlackYd?: number | null;
    maxKickRangeLateYd?: number | null;
    sourceGapCloser?: IInterruptInstance["sourceGapCloser"];
    ownerImmobileBy?: string | null;
    channelS?: number | null;
    castWindowS?: number | null;
    sourceDistSampleGapS?: number | null;
    otherKickRangeFloor?: number | null;
  },
  r: {
    yourReachYd?: number;
    yourCastRangeYd?: number;
    kickRangeYd: number;
    kickRangeFloor?: true;
  },
  landedYd?: number,
): { outRangeable: string } {
  const no = (why: string) => ({ outRangeable: `withhold (${why})` });
  if (r.yourReachYd === undefined || !Number.isFinite(r.yourReachYd))
    return no("the spell has no cast range of its own");
  if (!(r.yourReachYd > r.kickRangeYd))
    return no("the spell does not reach farther than the kick");
  // how far from the kicker the caster can stand: the cast range, without
  // the radius `yourReachYd` adds for an area
  const castYd = r.yourCastRangeYd ?? r.yourReachYd;
  if (!(castYd > r.kickRangeYd))
    return no(
      `the spell's ${Math.round(castYd)} yd cast range does not exceed the kick's`,
    );
  if (k.channelS != null)
    return no(
      `kicked ${k.channelS.toFixed(1)}s into the channel — the kicker had time during the channel to close in`,
    );
  if (k.sourceDistYd == null) return no("kicker distance unknown");
  if (k.sourceDistSampleGapS != null)
    return no(
      `kicker distance approximate — position samples ${k.sourceDistSampleGapS.toFixed(1)}s apart`,
    );
  if (!(k.sourceDistYd > r.kickRangeYd))
    return no("kicker already inside kick range at cast start");
  if (!(k.sourceDistYd > r.kickRangeYd + RANGE_HITBOX_SLACK_YD))
    return no(
      `kicker within ${RANGE_HITBOX_SLACK_YD} yd of kick range at cast start — inside it once hitboxes count`,
    );
  if (landedYd !== undefined && !(k.sourceDistYd > landedYd))
    return no(
      `kicker already within the ${landedYd.toFixed(1)} yd this kick landed from at cast start`,
    );
  const g = k.sourceGapCloser;
  if (g?.state === "used")
    return no(`${g.spellName} used ${g.agoS.toFixed(1)}s before cast start`);
  if (g?.state === "ready") return no(`${g.spellName} ready`);
  if (g?.state === "used-during")
    return no(`${g.spellName} used ${g.afterS.toFixed(1)}s into the cast`);
  if (g?.state === "ready-during")
    return no(`${g.spellName} ready before the kick landed`);
  if (g?.state === "unknown") return no(`${g.spellName} ready state unknown`);
  const otherKickYd = k.maxKickRangeSlackYd ?? k.maxKickRangeYd;
  if (otherKickYd != null && !(castYd > otherKickYd))
    return no(
      `another ready kicker in range with a ${Math.round(otherKickYd)} yd kick`,
    );
  if (k.maxKickRangeLateYd != null && !(castYd > k.maxKickRangeLateYd))
    return no(
      `another kicker in range got its ${Math.round(k.maxKickRangeLateYd)} yd kick back during the cast`,
    );
  if (k.ownerImmobileBy) return no(`you were held by ${k.ownerImmobileBy}`);
  // 6 (X3): the kicker walks in during the cast. Last, so every line that
  // was already closed keeps the reason it had.
  if (k.castWindowS == null) return no("cast length unknown");
  const beyondYd = k.sourceDistYd - Math.max(r.kickRangeYd, landedYd ?? 0);
  if (!(beyondYd > k.castWindowS * KICK_RUN_SPEED_YD_S))
    return no(
      `kicker ${beyondYd.toFixed(1)} yd beyond ${landedYd !== undefined ? "where this kick landed from" : "kick range"} could walk in during the ${k.castWindowS.toFixed(1)}s cast at ${KICK_RUN_SPEED_YD_S} yd/s`,
    );
  // 7 (pipeline T381): the source's kick range is only a floor (a
  // Marksmanship Hunter's Counter Shot, lengthened by mastery) — "outside
  // it" is unknown. Every closing reason above holds against a floor, so this
  // goes last and only replaces the opening verdict; likewise another ready
  // kicker whose range is a floor, at any distance.
  if (r.kickRangeFloor)
    return no(
      "the kick reaches farther than its table range by a share of the kicker's mastery — not in the log",
    );
  if (k.otherKickRangeFloor)
    return no(
      `another ready kicker's ${Math.round(k.otherKickRangeFloor)} yd kick reaches farther by a share of its mastery — not in the log`,
    );
  return {
    outRangeable: KICK_OUTRANGE_YES,
  };
}

/** The row's facts of the kickers, and the reading each prints. */
const KICKER_FACTS = {
  nearestKickerDistYd: "nearestKickerDistYd",
  nearestKicker: "nearestKickerName",
  kickersInRange: "kickersInRange",
  maxKickRangeYd: "maxKickRangeYd",
} as const;

/** What a kick-eaten line says of the enemy's hands beside the kick itself:
 * that the cast could have gone out of reach (none of the kicker's
 * gap-closers, no other kick as long as the spell), who else could have
 * kicked, and when the kick came back. */
function withEnemyHands<C extends CandidateEvent>(
  k: Partial<
    Pick<
      IInterruptInstance,
      | "sourceGapClosersAway"
      | "sourceGapCloserUp"
      | "sourceKickAsked"
      | "kicksAsked"
      | "kickerFactsUntold"
    >
  >,
  r: ReturnType<typeof kickEatenReach> | undefined,
  told: C,
): C {
  if (!stackOn()) return told;
  // (one that is another number with a kick or a control nobody knows of)
  const card = {
    ...told,
    facts: Object.fromEntries(
      Object.entries(told.facts).filter(
        ([fact]) =>
          !k.kickerFactsUntold?.includes(
            KICKER_FACTS[fact as keyof typeof KICKER_FACTS],
          ),
      ),
    ),
  };
  const castYd = r?.yourCastRangeYd ?? r?.yourReachYd ?? 0;
  const kicks = k.kicksAsked ?? [];
  const claim = (facts: string[], buttons: AccusedButton[]): HandClaim[] => {
    const said = facts.filter((f) => card.facts[f] !== undefined);
    return said.length && buttons.length ? [{ facts: said, buttons }] : [];
  };
  const up = k.sourceGapCloserUp;
  const handClaims: HandClaim[] = [
    // a withheld one permits nothing, and still names the gap-closer it is
    // withheld for
    ...(up && card.facts.outRangeable?.startsWith(`withhold (${up.name} ready`)
      ? claim(["outRangeable"], [up])
      : []),
    ...(card.facts.outRangeable?.startsWith("yes")
      ? claim(
          ["outRangeable"],
          [
            ...(k.sourceGapClosersAway ?? []),
            // a kick taken for gone that would have closed it
            ...kicks
              .filter(
                (x) => x.gone && (x.floor || (x.inReach && castYd <= x.range)),
              )
              .map((x) => x.button),
          ],
        )
      : []),
    ...claim(
      Object.entries(KICKER_FACTS).flatMap(([fact, of]) =>
        k.kickerFactsUntold?.includes(of) === false ? [] : [fact],
      ),
      kicks.map((x) => x.button),
    ),
    ...claim(
      ["sourceKickReadyAtCastStart"],
      k.sourceKickAsked ? [k.sourceKickAsked] : [],
    ),
  ];
  return handClaims.length ? { ...card, handClaims } : card;
}

/**
 * The reach pair of one kick, from the official tables with each caster's
 * talents: the interrupted spell's reach and cast range for the owner, the
 * kick's cast range for the kicker. null when a range is unknown.
 *
 * A table range at or above DB2's placeholder rows (`PLACEHOLDER_RANGE_YD`:
 * the 100 yd "vision range" row of triggered auras, the 50,000 yd "anywhere"
 * row) is no range — unknown, like a missing row (re-eval 2026-10-08, F07:
 * dfcccbf2 @166.5 printed `kickRangeYd=50000` for Shield of Virtue 217824,
 * an effect id with no castable twin, and hung "the spell does not reach
 * farther than the kick" on it). The row then prints no reach fact and no
 * out-range verdict, which the legend reads as "do not coach out-ranging".
 */
export function kickEatenReach(
  owner: Parameters<typeof spellReachForCaster>[0],
  kicker: Parameters<typeof spellRangeForCaster>[0],
  k: { interruptedSpellId?: string; kickSpellId?: string },
): {
  yourReachYd?: number;
  yourCastRangeYd?: number;
  kickRangeYd: number;
  /** `kickRangeYd` is only a floor for this kicker (`spellRangeIsFloor`: a
   * Marksmanship Hunter's Counter Shot, lengthened by mastery) */
  kickRangeFloor?: true;
} | null {
  if (!k.interruptedSpellId || !k.kickSpellId) return null;
  const real = (yd: number | null) =>
    yd !== null && yd < PLACEHOLDER_RANGE_YD ? yd : null;
  // the kick's CAST id — the event may carry the interrupt effect id,
  // whose range row is the 100 yd placeholder (Skull Bash 93985)
  const kickId = kickCastSpellId(k.kickSpellId);
  const kickRangeYd = real(spellRangeForCaster(kicker, kickId));
  const reachYd = spellReachForCaster(owner, k.interruptedSpellId);
  if (reachYd === null || kickRangeYd === null) return null;
  const floor = spellRangeIsFloor(kicker, kickId)
    ? { kickRangeFloor: true as const }
    : {};
  // a caster-centred spell's "reach" is its radius, not a distance the
  // player could keep from the kicker (F-K6c)
  if (isCasterCentredSpell(k.interruptedSpellId))
    return { kickRangeYd, ...floor };
  const yourReachYd = real(reachYd);
  if (yourReachYd === null) return null;
  const yourCastRangeYd =
    real(spellRangeForCaster(owner, k.interruptedSpellId)) ?? undefined;
  return { yourReachYd, yourCastRangeYd, kickRangeYd, ...floor };
}

/** `kickEatenEvents` with the product's own inputs: the owner's rejected
 * presses, the reach pair, both sides' pressure and the owner's cast cancels.
 * The product passes every kick on the owner (`interruptInstances`); a scan
 * passes one kick at a time to read that kick's line with the per-round cap
 * bypassed (`packages/eval/scripts/kickEatenScan.ts`) — a line the cap drops
 * is otherwise invisible to a before/after diff. */
export function ownerKickEatenEvents(
  ctx: {
    combat: any;
    owner: any;
    friends: any[];
    enemies: any[];
    rawStreams?: RawStreams;
    defensiveState?: DefensiveState;
    /** `playableEndMs(combat, units)`: kicks after it are dropped BEFORE the
     * sort and the cap. The menu cuts every candidate past the playable end
     * anyway (a Solo Shuffle round's ending death, a 3v3's deciding death),
     * but it does so after this builder — so kicks from the unplayed tail
     * took the cap's slots and were then removed with nothing in their
     * place. The pressure order made that the common case: the 2v3 after a
     * deciding death is all deaths and crisis HP (triage F-K12a, found by
     * the pre-review of the batch: kicks at 30 / 50 and three after the
     * deciding death listed only `[30]`). Absent = no cut (the per-kick scan
     * asks about every kick). */
    playableEndMs?: number;
  },
  instances: Parameters<typeof kickEatenEvents>[0],
): CandidateEvent[] {
  const { combat, owner, friends, enemies, rawStreams, defensiveState } = ctx;
  // the menu's own comparison (`afterShuffleRoundEnd`, the 3v3 cut): an event
  // is after the end when its `t` is greater than the end's second
  const endS =
    ctx.playableEndMs === undefined
      ? Infinity
      : (ctx.playableEndMs - combat.startTime) / 1000;
  return kickEatenEvents(
    instances.filter((k) => !(k.atSeconds > endS)),
    owner,
    {
      rawStreams,
      presser: owner,
      // Same seconds base and same source list as cd-hoarded's
      // `ownCastSuccessSeconds` (teamPlayEvents above).
      ownerCasts: ownerPressEvents(owner as any).map((e: any) => ({
        spellId: String(e.spellId ?? ""),
        tSeconds: (e.logLine.timestamp - combat.startTime) / 1000,
      })),
    },
    (k) =>
      kickEatenReach(
        owner,
        k.sourceId ? ((combat.units ?? {})[k.sourceId] ?? null) : null,
        k,
      ),
    kickPressureFor({ combat, owner, friends, enemies, defensiveState }),
    ownerCastCancels({ owner, friends, enemies, combat, rawStreams }),
  );
}

/** The round's cancel / bait contrast on a kick-eaten line: how many of the
 * owner's hardcasts they cancelled themselves (and how far in, median), how
 * many enemy kicks those cancels baited, and which of them were this line's
 * kicker's (seconds, " + "-joined).
 *
 * Advice repair 03 (C7b): the counts are the whole round's, the same on
 * every kick-eaten row — the round's first kick carried baits that all came
 * after it (a2c9a089 r0: the kick at 29.4 s, baits at 172.7 / 284.5 /
 * 299.2 s) and was coached as if the player had already faked this kicker.
 * `cancelsBeforeThisKick` / `baitedBeforeThisKick` say how many of each had
 * happened before this kick landed — strictly before its instant, and only
 * what the log proves was over by then (codex review 11 round 2): a stop is
 * counted from `cancelS`, which for an unlogged stop is the latest it can
 * have happened (not `cancelPlacedAtS`, the bar's start — a range filter's
 * placement, no chronology); a commanded pet's kick from the instant the
 * pet carried it out. Present only beside a non-zero round count.
 * @internal exported for test/kickEatenCancelsBefore.test.ts */
export function castCancelFacts(
  c: OwnerCastCancels,
  kicker: { sourceName: string; sourceId?: string; atSeconds?: number },
) {
  const at = kicker.atSeconds;
  const pcts = c.cancels
    .map((x) => x.progressPct)
    .filter((x): x is number => x !== null)
    .sort((a, b) => a - b);
  // the unit that threw the kick on both sides (pipeline T372): the bait's
  // `kickerId` and the interrupt row's own source — a pet's line gets the
  // pet's baits, never its owner's own kicks or another pet's (codex
  // 85-tk-L4-T372-1 #1: be070452 r4, the warlock's own Spell Lock after the
  // pet was sacrificed). A hand-built kick with no source id keeps the name
  // comparison; a bait whose executor is unknown is no line's.
  const mine = c.baitedKicks.filter(
    (b) =>
      b.kickerId !== undefined &&
      (kicker.sourceId !== undefined
        ? b.kickerId === kicker.sourceId
        : b.kickerName === kicker.sourceName),
  );
  return {
    yourCancels: String(c.cancels.length),
    ...(at !== undefined && c.cancels.length
      ? {
          cancelsBeforeThisKick: String(
            c.cancels.filter((x) => x.cancelS < at).length,
          ),
        }
      : {}),
    ...(pcts.length
      ? { yourCancelMedianPct: String(Math.round(medianFinite(pcts))) }
      : {}),
    baitedKicks: String(c.baitedKicks.length),
    ...(at !== undefined && c.baitedKicks.length
      ? {
          baitedBeforeThisKick: String(
            c.baitedKicks.filter(
              (b) => (b.executedAtSeconds ?? b.atSeconds) < at,
            ).length,
          ),
        }
      : {}),
    ...(mine.length
      ? {
          baitedThisKickerT: mine
            .map((b) => fmtFactTime(b.atSeconds))
            .join(" + "),
        }
      : {}),
  };
}

// How close before the kicked cast's start a self-stopped cast counts as
// "just before" (user ruling A35, 2026-09-30: 0.5 s) — `castStopEvidence.ts`,
// shared with kickAudit's stopped-channel test (B21b).
export { STOPPED_JUST_BEFORE_S };

/** `stoppedJustBefore=<spell> Ns before (~Ms in)`: the owner stopped a cast
 * themselves at most `STOPPED_JUST_BEFORE_S` before starting the cast that
 * was kicked — N s before that start, M s into the stopped bar. A fact only
 * (ruling A35): the round-wide counts could not say that the player had just
 * stopped a cast when the kick landed on the next one, so "fake first" was
 * coached to someone who had (5e8b11c1 @157.3: Hex stopped 0.13 s before the
 * Healing Wave that was kicked). Read off the same `cancels` list as the
 * other cast-control facts (`ownerCastCancels`). */
function stoppedJustBeforeFact(
  c: OwnerCastCancels,
  castStartS: number | null | undefined,
) {
  if (castStartS == null) return undefined;
  const stop = c.cancels
    .filter(
      (x) =>
        // an unlogged stop has no stop instant to measure from (T47)
        !x.unlogged &&
        x.cancelS <= castStartS &&
        castStartS - x.cancelS <= STOPPED_JUST_BEFORE_S,
    )
    .sort((a, b) => b.cancelS - a.cancelS)[0];
  if (!stop) return undefined;
  return {
    stoppedJustBefore: `${getEnglishSpellName(stop.spellId, stop.spellName)} ${(castStartS - stop.cancelS).toFixed(1)}s before (~${(stop.cancelS - stop.startS).toFixed(1)}s in)`,
  };
}

/** GH #113: the pressure facts of one kick. Values never contain ", "
 * (`checkFactsBlockIntegrity`); lists are joined with " + ". */
function kickPressureFacts(p: KickPressure) {
  // Preserve side order when serializing. Use literal keys so the complete
  // emitted vocabulary can be checked, including the conditional groups.
  const { ours, theirs } = p;
  return {
    ...(ours.low
      ? {
          ourLowUnit: ours.low.unit,
          ourLowPct: String(ours.low.pct),
          ourLowT: String(ours.low.atSec),
        }
      : {}),
    ...(ours.death
      ? {
          ourDeathUnit: ours.death.unit,
          ourDeathT: fmtFactTime(ours.death.atSec),
        }
      : {}),
    ...(ours.burstAgainst.length
      ? { enemyBurst: ours.burstAgainst.join(" + ") }
      : {}),
    ...(theirs.low
      ? {
          theirLowUnit: theirs.low.unit,
          theirLowPct: String(theirs.low.pct),
          theirLowT: String(theirs.low.atSec),
        }
      : {}),
    ...(theirs.death
      ? {
          theirDeathUnit: theirs.death.unit,
          theirDeathT: fmtFactTime(theirs.death.atSec),
        }
      : {}),
    ...(theirs.burstAgainst.length
      ? { ourBurst: theirs.burstAgainst.join(" + ") }
      : {}),
    ...(p.burstReady.length ? { burstReady: p.burstReady.join(" + ") } : {}),
  };
}

/** Work order 2026-10-14b fix 12: when the kicked bar began, and which of
 * the line's burst cooldowns (facts.enemyBurst / facts.ourBurst) went out
 * only after it had — "Bloodlust +0.6s、Ascendance +0.6s", seconds into the
 * cast. 1bad0a5c @15: Mind Control began 14.424, Bloodlust + Ascendance at
 * 15.039, the kick 15.400 — everything floors to 0:15, and the row could
 * not say which came first. No ", " inside (`checkFactsBlockIntegrity`). */
export function castStartFacts(
  p: KickPressure | null | undefined,
  castStartS: number | null | undefined,
) {
  return { ...(castStartS == null ? {} : timedCastFacts(p, castStartS)) };
}

function timedCastFacts(p: KickPressure | null | undefined, castStartS: number) {
  const after = [p?.ours, p?.theirs]
    .flatMap((side) => Object.entries(side?.burstFromS ?? {}))
    .filter(([, fromS]) => fromS > castStartS)
    .sort((a, b) => a[1] - b[1])
    .map(
      ([spell, fromS]) =>
        `${spell} +${(Math.floor((fromS - castStartS) * 10 + 1e-9) / 10).toFixed(1)}s`,
    );
  return {
    castStartT: fmtFactTime(castStartS),
    ...(after.length ? { burstAfterCastStart: after.join("、") } : {}),
  };
}

/** The owner's rejected presses in `[kick, kick + POST_KICK_WINDOW_S]`,
 * filtered per spell through the SAME `filterIntentGuardEvidence` cd-hoarded
 * uses (predicate index: "Which SPELL_CAST_FAILED hits count as genuine
 * pressed-but-rejected evidence") — so a GCD-spam 尚未恢复 or a press that
 * self-resolved into a same-spell cast within 2 s never counts here either. */
/** Every SPELL_CAST_FAILED of the owner strictly after the kick inside the
 * post-kick window, for the literal "pressed N×" count (a GCD press the game
 * refused is still a press) — minus key repeats (`dropKeyRepeatRejects`,
 * ruling A32: a not-ready reject ≤ 0.3 s after the same spell succeeded is
 * the key bouncing, not an attempt). The evidence-grade subset for ranking is
 * `rejectedPressesAfterKick`. */
function allRejectedPressesAfterKick(
  k: {
    atSeconds: number;
    diedAfterKickS?: number;
    roundEndedAfterKickS?: number;
    lockoutDurationSeconds?: number;
  },
  ownerId: string,
  intent:
    | {
        rawStreams?: RawStreams;
        ownerCasts: { spellId: string; tSeconds: number }[];
      }
    | undefined,
): CastFailedEvent[] {
  if (!intent?.rawStreams) return [];
  // The text lists the presses "inside the lockout": a lock longer than the
  // 5 s window is listed to its end (work order 2026-10-14c #5: a 6 s
  // Counterspell printed 4 of its 7 in-lock presses, fa5e6c66). Text only —
  // the ranking reads `rejectedPressesAfterKick`, on the 5 s window.
  return dropKeyRepeatRejects(
    pressesInPostKickWindow(
      intent.rawStreams,
      ownerId,
      k,
      Math.max(POST_KICK_WINDOW_S, k.lockoutDurationSeconds ?? 0),
    ),
    intent.ownerCasts,
  );
}

/** The owner's SPELL_CAST_FAILED strictly after the kick and inside the
 * post-kick window — which ends at the owner's death when they died inside
 * it (`diedAfterKickS`, F-K7e): a button pressed by a dead player ("You are
 * dead") is not a press the kick refused. One window for the literal count
 * and for the ranking set. */
function pressesInPostKickWindow(
  rawStreams: RawStreams,
  ownerId: string,
  k: {
    atSeconds: number;
    diedAfterKickS?: number;
    roundEndedAfterKickS?: number;
  },
  windowS: number = POST_KICK_WINDOW_S,
): CastFailedEvent[] {
  // in whole milliseconds, like the lockout boundary below: `kick + (death −
  // kick)` is one ulp past the death when the subtraction was inexact (kick
  // 0.177 s, death 0.838 s → 0.8380000000000001), and a "You are dead"
  // logged in the death's own millisecond passed the strict test
  // …and at the round's end (`roundEndedAfterKickS`, codex R6C-14 #1)
  const endAfterS = k.diedAfterKickS ?? k.roundEndedAfterKickS;
  const deathMs =
    endAfterS === undefined
      ? Infinity
      : Math.round((k.atSeconds + endAfterS) * 1000);
  return castFailedInWindow(
    rawStreams,
    ownerId,
    k.atSeconds,
    k.atSeconds + windowS,
  ).filter(
    (h) => h.tSeconds > k.atSeconds && Math.round(h.tSeconds * 1000) < deathMs,
  );
}

export function rejectedPressesAfterKick(
  k: {
    atSeconds: number;
    diedAfterKickS?: number;
    roundEndedAfterKickS?: number;
    lockoutDurationSeconds?: number;
  },
  ownerId: string,
  intent:
    | {
        rawStreams?: RawStreams;
        ownerCasts: { spellId: string; tSeconds: number }[];
        presser?: object;
      }
    | undefined,
): CastFailedEvent[] {
  if (!intent?.rawStreams) return [];
  // Strictly AFTER the kick, like the postKick classifier (`c.t >
  // inst.atSeconds`): the interrupted cast itself logs a same-millisecond
  // SPELL_CAST_FAILED "interrupted" (7c598eeb r0 @91.13, 1262763) — that is
  // the kick, not a press made after it.
  // work order 2026-10-15 Part 2 (user 「好」): over the span the text lists —
  // the longer of the 5 s window and the lock — not the 5 s alone
  const hits = pressesInPostKickWindow(
    intent.rawStreams,
    ownerId,
    k,
    Math.max(POST_KICK_WINDOW_S, k.lockoutDurationSeconds ?? 0),
  );
  const ownCastSuccessSeconds = intent.ownerCasts.map((c) => c.tSeconds);
  const bySpell = new Map<number, CastFailedEvent[]>();
  for (const h of hits) {
    const list = bySpell.get(h.spellId) ?? [];
    list.push(h);
    bySpell.set(h.spellId, list);
  }
  // one press under two ids is one spell (`pressIdsMatch`, T561 — codex
  // 85-tk-L11-T561-1: 1215 c2499dca, Power Word: Shield refused 171 ms
  // before its Void Shield went out missed the pre-cast exclusion)
  return [...bySpell].flatMap(([spellId, list]) =>
    filterIntentGuardEvidence(
      list,
      intent.ownerCasts
        .filter((c) =>
          pressIdsMatch(String(spellId), c.spellId, list[0]?.spellName ?? ""),
        )
        .map((c) => c.tSeconds),
      { ownCastSuccessSeconds, presser: intent.presser },
    ),
  );
}

/** What the kick-eaten line may say about the player after the kick.
 *
 * The CLASSIFICATION (`postKick`, `ccTrinketAnalysis.ts`) is untouched; this
 * only decides what the line may CLAIM, given the rejected presses:
 *  - idle + rejected presses → "no successful cast", never "no cast": the
 *    player was pressing (7c598eeb r0 @91).
 *  - acted → "waited out the lockout" only when the first successful cast
 *    came at or after the lockout end AND nothing was pressed inside the
 *    lockout. The old line said it unconditionally, which both contradicted
 *    the log (825ca842 @263, HoJ ×4 rejected inside the lockout) and itself
 *    ("waited out the lockout (first cast 1.3s later)" with a 2.0 s lockout,
 *    e9ea8a0c @363 — a first cast that early is an unknown- or multi-school
 *    spell, not a wait). The gate `checkKickWaitedOutConsistency` pins the
 *    second half on the rendered text.
 *  - a log that cannot show the owner's refused presses (`refusals`) → neither
 *    "waited out" nor "no cast" (gate `checkKickClaimNeedsRefusedPresses`).
 * Spell names are English (`getEnglishSpellName`) and joined by
 * `joinSpellCounts`, never with ", " (`checkFactsBlockIntegrity`); the
 * localized reject reasons stay out of the line (`checkCjkLeak`).
 *
 * Which refused presses the lockout list holds (re-eval 2026-10-08, I01).
 * The game answers a press on a locked school with "not ready"
 * (`NOT_READY_REASONS`) — the answer it also gives for a spell's own
 * cooldown and for the GCD. So:
 *  - a press the log gives ANOTHER reason for (moving, out of range, line of
 *    sight, silenced, no target, …) is not listed as rejected by the lock:
 *    it is stated with that reason, in the product's words (`refusalWhy`) —
 *    "refused for another reason Nx — <reason> (…)", one clause per reason.
 *    Of the 103 presses the 60 re-eval prompts printed "inside the lockout",
 *    15 carry such a reason (dfcccbf2: Blazing Barrier ×2 "silenced" under an
 *    Arcane lock; b12bfef4 @169: Reversion ×2 "out of range");
 *  - a "not ready" press of a spell that itself went out inside this lock
 *    before it (`wentOutInLockS`) is that spell's own cooldown or the GCD,
 *    and is not printed — like any reject after the lock (ruling A′18);
 *  - every other "not ready" press of a spell the lock covers stays: the log
 *    cannot tell the lock from the spell's own cooldown there, the legend
 *    says so, and the cooldown ledger cannot settle it either — of the 17
 *    such presses the ledger put on their own cooldown, it gave 7 a charge in
 *    hand and was contradicted by the player's own casts of that spell in the
 *    same round for the other 10 (fix-FT/scripts/n1_i01_charges.py). */
export function postKickFact(
  ...args: Parameters<typeof postKickObservation>
): string {
  return postKickObservation(...args).text;
}

function postKickObservation(
  k: Pick<
    ReturnType<typeof analyzePlayerCCAndTrinket>["interruptInstances"][number],
    | "atSeconds"
    | "lockoutDurationSeconds"
    | "postKick"
    | "firstActionDelayS"
    | "switchSpellName"
    | "switchDelayS"
    | "switchWasHardCast"
  > &
    Partial<
      Pick<
        ReturnType<
          typeof analyzePlayerCCAndTrinket
        >["interruptInstances"][number],
        | "interruptedSpellId"
        | "lockEndedBySuccessS"
        | "wentOutInLockS"
        | "switchWasEmpowered"
        | "switchWasChanneled"
        | "firstActionSpellName"
        | "diedAfterKickS"
        | "roundEndedAfterKickS"
      >
    >,
  everyRejectedRows: CastFailedEvent[],
  /** the owner's successful casts (seconds since the round start), for the
   * own-cooldown proof below; absent ⇒ no proof is attempted */
  ownerCasts?: ReadonlyArray<{ spellId: string; tSeconds: number }>,
  /** every enemy kick on the owner this round (this one included) — for the
   * bars another kick ended and the schools another kick locked (fact9 D8 /
   * D9); absent ⇒ neither is read */
  otherKicks?: ReadonlyArray<{
    atSeconds: number;
    lockoutDurationSeconds: number;
    lockEndedBySuccessS?: number | null;
    interruptedSpellId?: string;
    kickSpellId?: string;
    kickSpellName: string;
  }>,
  /** whether this log can show the owner's refused presses; absent ⇒ "yes" */
  refusals?: RefusedPressVisibility,
): { text: string; hasTiming: boolean } {
  const pressed = (list: CastFailedEvent[]) =>
    `${KICK_CLAUSE_HEADS.pressed} ${list.length}x ${KICK_CLAUSE_HEADS.rejected} (${joinPressesWithOffsets(list, k.atSeconds)})`;
  // in whole milliseconds, like the lock boundary below
  const ms = (s: number) => Math.round(s * 1000);
  // fact9 D8: a SPELL_CAST_FAILED row that is the end of a bar ANOTHER enemy
  // kick ended — an interruption reason (`CAST_INTERRUPTED_REASONS`), the
  // same spell, within `KICKED_BAR_ROW_MS` of that kick's SPELL_INTERRUPT —
  // is no refused press: the player began that cast and was kicked again
  // (1d6eee5f 0:58.883: Pyroblast begun 0.13 s into a Spear Hand Strike lock,
  // Mind Freeze 1 ms after its row). One row per kick, the nearest: a
  // re-press refused "not ready" beside it stays a press (codex 20-F24-04 #2).
  const kickOfRow = new Map<
    CastFailedEvent,
    NonNullable<typeof otherKicks>[number]
  >();
  for (const o of otherKicks ?? []) {
    if (ms(o.atSeconds) === ms(k.atSeconds)) continue;
    const row = everyRejectedRows
      .filter(
        (h) =>
          !kickOfRow.has(h) &&
          CAST_INTERRUPTED_REASONS.has(h.reason) &&
          o.interruptedSpellId === String(h.spellId) &&
          Math.abs(ms(o.atSeconds) - ms(h.tSeconds)) <= KICKED_BAR_ROW_MS,
      )
      .sort(
        (a, b) =>
          Math.abs(ms(o.atSeconds) - ms(a.tSeconds)) -
          Math.abs(ms(o.atSeconds) - ms(b.tSeconds)),
      )[0];
    if (row) kickOfRow.set(row, o);
  }
  const kickedBy = (h: CastFailedEvent) => kickOfRow.get(h);
  const kickedAgain = everyRejectedRows.filter((h) => kickedBy(h));
  // T323 (B-report, c27cae13 r3 1:01.150): a kicked bar can write a second
  // SPELL_CAST_FAILED row in the interruption row's own millisecond
  // ("Another action is in progress" beside "Interrupted") — the same bar,
  // no second press: neither a refused press nor a second kick. That reason
  // only (every locale, `OTHER_REFUSAL_REASONS`): an "Out of range" in the
  // same millisecond is a press of its own (codex 85-tk-L6-T323-1 #4)
  const barRowOfKick = (h: CastFailedEvent) =>
    !kickedBy(h) &&
    BAR_COMPANION_REASONS.has(h.reason.trim()) &&
    kickedAgain.some(
      (r) => r.spellId === h.spellId && ms(r.tSeconds) === ms(h.tSeconds),
    );
  const everyRejected = everyRejectedRows.filter(
    (h) => !kickedBy(h) && !barRowOfKick(h),
  );
  // I01: the log's own reason first. Only a "not ready" press can be the
  // lock's (or the spell's own cooldown's, or the GCD's) doing.
  const otherReason = everyRejected.filter(
    (h) => !NOT_READY_REASONS.has(h.reason),
  );
  // …and not one of a spell that had itself gone out inside this lock (one
  // press under two ids is one spell: `pressIdsMatch`, T561)
  const afterOwnSuccess = (h: CastFailedEvent) =>
    Object.entries(k.wentOutInLockS ?? {}).some(
      ([id, wentOutS]) =>
        pressIdsMatch(String(h.spellId), id, h.spellName) &&
        ms(h.tSeconds) >= ms(k.atSeconds + wentOutS),
    );
  const allRejected = everyRejected.filter(
    (h) => NOT_READY_REASONS.has(h.reason) && !afterOwnSuccess(h),
  );
  // Reliability round 2 (1111 / W2a, "lockout vs own-cooldown rejections"):
  // a "not ready" press of a spell OUTSIDE the locked school was its own
  // cooldown, not the kick — the game gives both the same reason text, so
  // the school decides. Fire Breath rejected 2.0 s after a Disintegrate
  // kick read as idle time; it is stated apart now.
  const lockedMask = k.interruptedSpellId
    ? spellSchoolMask(k.interruptedSpellId)
    : undefined;
  // fact9 D12: a spell of the locked school that DB2 says no lockout stops
  // (`isSchoolLockExemptCast`, `intervalBlocksSpell`'s reading) — its "not
  // ready" is its own cooldown or the GCD, as for a spell outside the
  // school, but it is not outside the school (1eb4dd55 r1: Heart of the
  // Wild, Nature, under a Nature Skull Bash). T46: a pacify-only spell
  // (Judgment, Blade of Justice, Final Verdict) is NOT one of these; the
  // lock stops it and its presses are "rejected inside the lockout"
  const notStoppedInSchool = (h: CastFailedEvent) => {
    if (lockedMask === undefined) return false;
    if (!isSchoolLockExemptCast(String(h.spellId))) return false;
    const m = spellSchoolMask(String(h.spellId));
    return m !== undefined && schoolLockedBy(m, lockedMask);
  };
  // fact9 D9: a spell outside this lock that ANOTHER enemy kick on the
  // player had locked at the press (that kick's own school lockout, read as
  // `intervalBlocksSpell` reads one, ended early by a success in it as
  // `textLockEndMs` ends one) — refused while that school was locked, not
  // "its own cooldown or the GCD". A later kick (1d6eee5f r1: Pyroblast /
  // Blazing Barrier +2.3 / +2.4 s, inside Mind Freeze's Fire lock) or an
  // earlier one still running (1d6eee5f r5: Pyroblast 0.1 s after a Mind
  // Freeze, inside a Rebuke's Fire lock — codex 20-F24-04 #1); the later
  // kick wins when both cover the press.
  const otherLockAt = (h: CastFailedEvent): "later" | "earlier" | undefined => {
    const id = String(h.spellId);
    if (isSchoolLockExemptCast(id)) return undefined;
    const m = spellSchoolMask(id);
    if (m === undefined) return undefined;
    const covering = (otherKicks ?? []).filter((o) => {
      if (ms(o.atSeconds) === ms(k.atSeconds)) return false;
      if (ms(o.atSeconds) >= ms(h.tSeconds)) return false;
      if (ms(h.tSeconds) >= textLockEndMs(o)) return false;
      const lm = o.interruptedSpellId
        ? spellSchoolMask(o.interruptedSpellId)
        : undefined;
      return lm !== undefined && schoolLockedBy(m, lm);
    });
    if (covering.some((o) => ms(o.atSeconds) > ms(k.atSeconds))) return "later";
    return covering.length > 0 ? "earlier" : undefined;
  };
  const isOwnCd = (h: CastFailedEvent) => {
    if (lockedMask === undefined) return false;
    // a cast no lockout prevents (`intervalBlocksSpell`'s reading)
    if (isSchoolLockExemptCast(String(h.spellId))) return true;
    const m = spellSchoolMask(String(h.spellId));
    // the classifier's predicate: a spell with one school still open is not
    // locked, so its "not ready" is its own cooldown or the GCD (F-K7b:
    // 2c6e85ec, Starsurge ×4 under a Nature lock read "rejected inside the
    // lockout" right after two Starsurges had gone out)
    return m !== undefined && !schoolLockedBy(m, lockedMask);
  };
  // Work order 2026-10-14c #4: a "not ready" press inside the lock whose
  // spell was STILL not ready after the lock ended, with no success of it
  // in between, was its own cooldown — a cooldown only runs down, and the
  // lock was over. Only an off-GCD spell (DB2 `OFF_GCD_SPELL_IDS`), whose
  // "not ready" after the lock cannot be the GCD (dfcccbf2 Shimmer,
  // fa5e6c66 Fade). A press refused BEFORE the kick proves nothing about
  // the lock: the cooldown may have come back inside it. Text only.
  const lockEnd = textLockEndMs(k);
  const ownCdProven = (h: CastFailedEvent) => {
    if (!ownerCasts) return false;
    const id = String(h.spellId);
    if (!OFF_GCD_SPELL_IDS.has(id)) return false;
    if (ms(h.tSeconds) >= lockEnd) return false;
    return everyRejected.some(
      (later) =>
        String(later.spellId) === id &&
        NOT_READY_REASONS.has(later.reason) &&
        ms(later.tSeconds) >= lockEnd &&
        !ownerCasts.some(
          (c) =>
            c.spellId === id &&
            c.tSeconds > h.tSeconds &&
            c.tSeconds < later.tSeconds,
        ),
    );
  };
  const ownCd = allRejected.filter((h) => isOwnCd(h) || ownCdProven(h));
  const rejected = allRejected.filter((h) => !isOwnCd(h) && !ownCdProven(h));
  // Ruling R203 (2026-12-08, GH #268 D2, pipeline T647; f170d4e6: Moonfire
  // refused 3.142 s after the kick listed "outside the locked school" under
  // a 3.0 s lock): these clauses list only the presses made before the
  // lock's end (`textLockEndMs`), as the in-school list and the
  // other-reason list do (ruling A′18, `otherShown` below) — the idle form
  // alone covers the whole window
  const ownCdLike = ownCd
    .filter(isOwnCd)
    .filter((h) => k.postKick === "idle" || ms(h.tSeconds) < lockEnd);
  const notStopped = ownCdLike.filter(notStoppedInSchool);
  const lockedLater = ownCdLike.filter(
    (h) => !notStoppedInSchool(h) && otherLockAt(h) === "later",
  );
  const lockedEarlier = ownCdLike.filter(
    (h) => !notStoppedInSchool(h) && otherLockAt(h) === "earlier",
  );
  const outside = ownCdLike.filter(
    (h) => !notStoppedInSchool(h) && otherLockAt(h) === undefined,
  );
  const proven = ownCd.filter((h) => !isOwnCd(h));
  const ownCdStr =
    (outside.length > 0
      ? `; ${KICK_CLAUSE_HEADS.outside} ${outside.length}x ${KICK_CLAUSE_HEADS.own} (${joinPressesWithOffsets(outside, k.atSeconds)})`
      : "") +
    (notStopped.length > 0
      ? `; ${POST_KICK_NOT_STOPPED_HEAD}${notStopped.length}x ${KICK_CLAUSE_HEADS.own} (${joinPressesWithOffsets(notStopped, k.atSeconds)})`
      : "") +
    (lockedEarlier.length > 0
      ? `; ${POST_KICK_EARLIER_LOCK_HEAD}${lockedEarlier.length}x ${KICK_CLAUSE_HEADS.notReady} (${joinPressesWithOffsets(lockedEarlier, k.atSeconds)})`
      : "") +
    (lockedLater.length > 0
      ? `; ${POST_KICK_LATER_LOCK_HEAD}${lockedLater.length}x ${KICK_CLAUSE_HEADS.notReady} (${joinPressesWithOffsets(lockedLater, k.atSeconds)})`
      : "") +
    (proven.length > 0
      ? `; ${OWN_COOLDOWN_PROVEN_HEAD}${proven.length}x ${KICK_CLAUSE_HEADS.proven} (${joinPressesWithOffsets(proven, k.atSeconds)})`
      : "");
  // any press inside the lockout — the outside-school ones included, and a
  // bar another kick ended (codex 20-F24-04 #4) — is an attempt to act,
  // never "waited out" (codex review of batch 10: Fire Breath not ready at
  // 11 s after a 10 s Disintegrate kick read "waited out the lockout" beside
  // "outside the locked school 1x not ready yet")
  const triedInLockout = everyRejectedRows.some(
    (h) => h.tSeconds < k.atSeconds + k.lockoutDurationSeconds,
  );
  // The lock the TEXT speaks of (see `postKickCore`); the idle form lists
  // the whole window, the other two the presses made inside the lock.
  const lockEndMs = textLockEndMs(k);
  const otherShown =
    k.postKick === "idle"
      ? otherReason
      : otherReason.filter((h) => ms(h.tSeconds) < lockEndMs);
  // one entry per kicking spell: "Pyroblast +1.8s by Mind Freeze"
  const byKick = new Map<string, CastFailedEvent[]>();
  for (const h of kickedAgain) {
    const by = kickedBy(h)!;
    const name = by.kickSpellId
      ? getEnglishSpellName(by.kickSpellId, by.kickSpellName)
      : by.kickSpellName;
    byKick.set(name, [...(byKick.get(name) ?? []), h]);
  }
  const kickedAgainStr =
    kickedAgain.length > 0
      ? `; ${POST_KICK_KICKED_AGAIN_HEAD}${kickedAgain.length}x (${[...byKick]
          .map(
            ([kick, list]) =>
              `${joinPressesWithOffsets(list, k.atSeconds)} by ${kick}`,
          )
          .join("、")})`
      : "";
  const text =
    postKickCore(
      k,
      rejected,
      pressed,
      triedInLockout,
      // a kicked bar is a press too: "no successful cast", never "no cast"
      otherShown.length > 0 || kickedAgain.length > 0,
      refusals,
    ) +
    refusedForAnotherReasonText(otherShown, k.atSeconds) +
    kickedAgainStr +
    ownCdStr;
  return { text, hasTiming: k.postKick !== "idle" || lockedLater.length > 0 };
}

/** A kicked bar's SPELL_CAST_FAILED row sits this close to its
 * SPELL_INTERRUPT (1d6eee5f: 1 ms before it). */
const KICKED_BAR_ROW_MS = 50;
/** T323: the reason a kicked bar's second row in its own millisecond gives */
const BAR_COMPANION_REASONS: ReadonlySet<string> = new Set(
  OTHER_REFUSAL_REASONS["another action in progress"],
);

/** Heads of the `postKick` clauses fact9 D8 / D9 / D12 added (the earlier
 * kick's lock: codex 20-F24-04 #1, user ruling 2026-11-03) — what the
 * legend explains and the gate (`checkKickEatenRefusedForAnotherReason`)
 * counts. */
export const POST_KICK_KICKED_AGAIN_HEAD = "kicked again ";
export const POST_KICK_LATER_LOCK_HEAD = "inside a later kick's lockout ";
export const POST_KICK_EARLIER_LOCK_HEAD =
  "still inside an earlier kick's lockout ";
export const POST_KICK_NOT_STOPPED_HEAD = "a spell the lock does not stop ";

/** The head of a `postKick` clause for in-lock "not ready" presses of an
 * off-GCD spell that was still not ready after the lock (work order
 * 2026-10-14c #4) — its own cooldown, not the lock. */
export const OWN_COOLDOWN_PROVEN_HEAD = "its own cooldown ";

/** The head of a `postKick` clause for presses the log gives another reason
 * than "not ready" for — also what the legend and the gate
 * (`checkKickEatenRefusedForAnotherReason`) look for. */
export const POST_KICK_OTHER_REASON_HEAD = "refused for another reason ";

// Read back whole clauses, including the optional parenthesized cast
// qualifier. Semicolons within a spell or qualifier are not separators.
const pressClause = String.raw`${KICK_CLAUSE_HEADS.pressed} \d+x ${KICK_CLAUSE_HEADS.rejected} \(.+\)`;
export const POST_KICK_CLAUSES = [
  new RegExp(
    String.raw`^(?:${KICK_CLAUSE_HEADS.idleSuccess}|${KICK_CLAUSE_HEADS.idle}) (?:${KICK_CLAUSE_HEADS.span}|(?:${KICK_CLAUSE_HEADS.death}|${KICK_CLAUSE_HEADS.roundEnd}) \d+\.\d+s ${KICK_CLAUSE_HEADS.afterKick})$`,
  ),
  new RegExp(
    String.raw`^(?:${KICK_CLAUSE_HEADS.firstSuccess}|${KICK_CLAUSE_HEADS.first}) (?:\d+(?:\.\d+)?|\?)s later(?: \(.+\))?$`,
  ),
  new RegExp(
    String.raw`^${KICK_CLAUSE_HEADS.switched} (?:\d+\.\d+|\?)s later \(.+\)$`,
  ),
  new RegExp(
    String.raw`^${KICK_CLAUSE_HEADS.waited} \(${KICK_CLAUSE_HEADS.first} \d+(?:\.\d+)?s later\)$`,
  ),
  new RegExp(String.raw`^${pressClause}(?: ${KICK_CLAUSE_HEADS.inside})?$`),
  new RegExp(String.raw`^${KICK_CLAUSE_HEADS.after} ${pressClause}$`),
  new RegExp(
    String.raw`^(?:${KICK_CLAUSE_HEADS.outside} |${POST_KICK_NOT_STOPPED_HEAD})\d+x ${KICK_CLAUSE_HEADS.own} \(.+\)$`,
  ),
  new RegExp(
    String.raw`^(?:${POST_KICK_EARLIER_LOCK_HEAD}|${POST_KICK_LATER_LOCK_HEAD})\d+x ${KICK_CLAUSE_HEADS.notReady} \(.+\)$`,
  ),
  new RegExp(
    String.raw`^${OWN_COOLDOWN_PROVEN_HEAD}\d+x ${KICK_CLAUSE_HEADS.proven} \(.+\)$`,
  ),
  new RegExp(String.raw`^${POST_KICK_KICKED_AGAIN_HEAD}\d+x \(.+\)$`),
  new RegExp(String.raw`^${POST_KICK_OTHER_REASON_HEAD}\d+x — .+ \(.+\)$`),
] as const;

/** `; refused for another reason 2x — out of range (Reversion×2 +2.6/+2.7s)`,
 * one clause per reason in order of its first press; "" for none. No ", "
 * inside (`checkFactsBlockIntegrity`). */
function refusedForAnotherReasonText(
  presses: CastFailedEvent[],
  kickS: number,
): string {
  const byWhy = new Map<string, CastFailedEvent[]>();
  for (const h of [...presses].sort((a, b) => a.tSeconds - b.tSeconds)) {
    const why = refusalWhy(h.reason, h.obscuredBy);
    byWhy.set(why, [...(byWhy.get(why) ?? []), h]);
  }
  return [...byWhy]
    .map(
      ([why, list]) =>
        `; ${POST_KICK_OTHER_REASON_HEAD}${list.length}x — ${why} (${joinPressesWithOffsets(list, kickS)})`,
    )
    .join("");
}

/** `kickTextLockEndMs` — the lock the kick-eaten TEXT speaks of, shared with
 * the row's pressure window (`kickPressure`). */
const textLockEndMs = kickTextLockEndMs;

function postKickCore(
  k: Parameters<typeof postKickFact>[0],
  rejected: CastFailedEvent[],
  pressed: (list: CastFailedEvent[]) => string,
  triedInLockout = false,
  /** a press refused for another logged reason follows in its own clause:
   * the player did press, so the idle form says "no successful cast" */
  otherReasonFollows = false,
  /** not "yes": an empty `rejected` says nothing about presses (someone else
   * recorded the log), so the line speaks of successful casts only */
  refusals: RefusedPressVisibility = "yes",
): string {
  const lockEndMs = textLockEndMs(k);
  const inLockout = rejected.filter(
    (h) => Math.round(h.tSeconds * 1000) < lockEndMs,
  );
  if (k.postKick === "idle") {
    // F-K7e: a player who died inside the window had that long, not 5 s.
    // A death past the 5 s (inside a longer lock) bounds the press list only:
    // the idle reading itself covers 5 s (work order 2026-10-15 #4)
    const span =
      k.diedAfterKickS !== undefined && k.diedAfterKickS <= POST_KICK_WINDOW_S
        ? `${KICK_CLAUSE_HEADS.death} ${k.diedAfterKickS.toFixed(1)}s ${KICK_CLAUSE_HEADS.afterKick}`
        : k.roundEndedAfterKickS !== undefined &&
            k.roundEndedAfterKickS <= POST_KICK_WINDOW_S
          ? `${KICK_CLAUSE_HEADS.roundEnd} ${k.roundEndedAfterKickS.toFixed(1)}s ${KICK_CLAUSE_HEADS.afterKick}`
          : KICK_CLAUSE_HEADS.span;
    // The idle form covers the whole window, so a "not ready" press after
    // the school was free again is stated apart: the legend says the lock's
    // rejects were "refused while the school was locked" (work order
    // 2026-10-14b fix 2: 138e632d Thunder Focus Tea +3.7 s, 0.76 s after a
    // 3.0 s Nature lock, under Incapacitating Roar). `postKickSeverityRank`
    // still reads the whole count.
    const afterLockout = rejected.filter((h) => !inLockout.includes(h));
    return rejected.length > 0
      ? `${KICK_CLAUSE_HEADS.idleSuccess} ${span}${
          inLockout.length > 0
            ? `; ${pressed(inLockout)} ${KICK_CLAUSE_HEADS.inside}`
            : ""
        }${afterLockout.length > 0 ? `; ${KICK_CLAUSE_HEADS.after} ${pressed(afterLockout)}` : ""}`
      : otherReasonFollows || refusals !== "yes"
        ? `${KICK_CLAUSE_HEADS.idleSuccess} ${span}`
        : `${KICK_CLAUSE_HEADS.idle} ${span}`;
  }
  // Strict `<`: the lockout's end instant belongs to "after", the same
  // boundary the "waited out" test below uses for successful casts (a first
  // cast at exactly the lockout end IS a wait) — codex astra review 2026-09-24.
  //
  // The lock the TEXT speaks of ends at the modelled lockout or, earlier, at
  // the first successful press of a spell that lock covers
  // (`lockEndedBySuccessS`, ruling A23): a reject after that cast was not the
  // lockout's doing, and a reject after the lock is not printed in either
  // branch (ruling A′18). `textLockEndMs` has the boundary.
  // F-K7d: the switched line used to print only the switching cast, so a
  // player who pressed the locked school four times first read as someone
  // who calmly changed school (b12bfef4 @169: Verdant Embrace ×2 not ready,
  // Reversion ×2 out of range, all inside the 3 s Nature lock).
  if (k.postKick === "switched")
    return `${KICK_CLAUSE_HEADS.switched} ${k.switchDelayS?.toFixed(1) ?? "?"}s later (${k.switchSpellName ?? "?"}${
      // an empower logs no SPELL_CAST_START, so "not a hard cast" was said of
      // a held Fire Breath (F-K13)
      k.switchWasEmpowered === true
        ? "; empowered cast"
        : k.switchWasChanneled === true
          ? "; channel"
          : k.switchWasHardCast === true
            ? "; hard cast"
            : k.switchWasHardCast === false
              ? "; not a hard cast"
              : ""
    })${inLockout.length > 0 ? `; ${pressed(inLockout)} ${KICK_CLAUSE_HEADS.inside}` : ""}${
      // fix 12: a cast before the switch is the first one after the kick
      k.firstActionDelayS != null &&
      k.switchDelayS != null &&
      k.firstActionSpellName &&
      k.firstActionDelayS < k.switchDelayS
        ? `; ${KICK_CLAUSE_HEADS.first} ${k.firstActionDelayS.toFixed(1)}s later (${k.firstActionSpellName})`
        : ""
    }`;
  const first = k.firstActionDelayS?.toFixed(1) ?? "?";
  if (inLockout.length > 0)
    return `${pressed(inLockout)} ${KICK_CLAUSE_HEADS.inside}; ${KICK_CLAUSE_HEADS.firstSuccess} ${first}s later`;
  if (
    k.firstActionDelayS != null &&
    k.firstActionDelayS < k.lockoutDurationSeconds
  )
    return `${KICK_CLAUSE_HEADS.first} ${first}s later`;
  if (triedInLockout || refusals !== "yes")
    return `${KICK_CLAUSE_HEADS.firstSuccess} ${first}s later`;
  return `${KICK_CLAUSE_HEADS.waited} (${KICK_CLAUSE_HEADS.first} ${first}s later)`;
}

/**
 * healing-gap mapping (HEAL-001, pure function): the healer owner produced no
 * heal/cast for a stretch while a teammate was under real pressure
 * (detectHealingGaps' own three gates — see healingGaps.ts). This mapper
 * adds one more door on top: `lowestFriendlyHpPct <= HEAL_GAP_CRISIS_HP_PCT`
 * (a teammate actually dropped into crisis HP during the gap, not just "the
 * gap ran long") and `mostDamagedAmount > 0` (a pressured teammate actually
 * took damage, not just "someone was theoretically in range"). Gate keyed on
 * the lowest HP reached, not gap length — see the const block above for the
 * 2026-08-30 outcome-probe citation that drove this change. Sorted by lowest
 * HP ascending (most severe first), capped at HEALING_GAP_CAP.
 */
export function healingGapEvents(
  gaps: Pick<
    IHealingGap,
    | "fromSeconds"
    | "toSeconds"
    | "durationSeconds"
    | "freeCastSeconds"
    | "mostDamagedName"
    | "mostDamagedSpec"
    | "mostDamagedAmount"
    | "lowestFriendlyHpPct"
    | "refusedPresses"
  >[],
  owner: { id: string; name: string },
): CandidateEvent[] {
  type Gap = (typeof gaps)[number];
  return gaps
    .filter(
      (g): g is Gap & { lowestFriendlyHpPct: number } =>
        g.lowestFriendlyHpPct !== null &&
        g.lowestFriendlyHpPct <= HEAL_GAP_CRISIS_HP_PCT &&
        g.mostDamagedAmount > 0,
    )
    .sort((a, b) => a.lowestFriendlyHpPct - b.lowestFriendlyHpPct)
    .slice(0, roomFor(HEALING_GAP_CAP))
    .map((g): CandidateEvent => {
      const t = toRenderSecond(g.fromSeconds);
      // a refused press inside the gap: the healer tried (fact5 D12; the
      // [INACTIVITY] line prints the same fact)
      const attempted = formatAttemptedFact(g.refusedPresses ?? []);
      return {
        id: `healing-gap:${owner.id}:${t}`,
        type: "healing-gap",
        t,
        unitNames: [owner.name, g.mostDamagedName],
        facts: {
          t: String(t),
          durationS: String(Math.round(g.durationSeconds)),
          freeS: String(Math.round(g.freeCastSeconds)),
          pressured: g.mostDamagedName,
          pressuredSpec: g.mostDamagedSpec,
          lowestAllyHp: String(Math.round(g.lowestFriendlyHpPct)),
          ...(attempted ? { attempted } : {}),
        },
      };
    });
}

/**
 * position-mistake mapping (POSITION-001, pure function): the owner's own
 * STAYED_IN / MISSED_PUSH / CD_OUT_OF_RANGE events from
 * `computeOwnerPositionEvents` — the same `POSITION_MISTAKES` allowlist and
 * `stayedInHadRealCost` gate deepDive.ts's teachable-signal filter uses
 * (single-source predicate; see predicate-index.md). Three-state discipline:
 * `computeOwnerPositionEvents` itself returns `[]` when the owner has no
 * advanced-logging position data, and this mapper adds nothing on top of
 * that — an empty `events` array here means "no position data" or "no
 * mistakes found", never a fabricated zero.
 *
 * MISSED_PUSH / CD_OUT_OF_RANGE measured 0/0 on this (healer-heavy) corpus —
 * kept in the allowlist rather than special-cased out, both because they are
 * forward-looking for non-healer owners (e.g. `fetch-pvp-logs` DPS corpora)
 * and because dropping them would be a second, redundant copy of
 * `POSITION_MISTAKES` (the CLAUDE.md predicate-index rule: consume the Set,
 * don't re-derive a narrower one).
 */
export function positionMistakeEvents(
  events: (Pick<
    IPositionEvent,
    | "type"
    | "atSeconds"
    | "nearestEnemyName"
    | "ownerHpStartPct"
    | "ownerHpMinPct"
    | "ownerMovedYards"
    | "ownerForcedMoves"
    | "spellName"
    | "startDistanceYards"
    | "endDistanceYards"
    | "minDistanceYards"
    | "maxDistanceYards"
    | "endEnemyName"
    | "ownerCcSeconds"
    | "ownerRootSeconds"
    | "ownerSnaredSeconds"
  > &
    Partial<
      Pick<
        IPositionEvent,
        "topDamagerName" | "ownerHpLowPct" | "toSeconds" | "offensivesInHand"
      >
    >)[],
  owner: { id: string; name: string },
  /** The owner's refused presses (the recorder's SPELL_CAST_FAILED rows)
   * in [fromS, toS], as `joinPressesWithOffsets` text offset from `fromS`
   * — work order 2026-10-14b fix 14: f4eb8c87 @87 stayed in at 19 % with
   * Demonic Circle: Teleport pressed 12× and refused ("not yet recovered")
   * at 87.0–88.6, and nothing on the row or the page said so. Absent ⇒ no
   * fact. */
  refusedIn?: (fromS: number, toS: number) => string,
): CandidateEvent[] {
  return events
    .filter((e) => POSITION_MISTAKES.has(e.type))
    .filter(
      (e) =>
        e.type !== "STAYED_IN" ||
        stayedInHadRealCost(e.ownerHpMinPct ?? null, e.ownerHpStartPct ?? null),
    )
    .sort((a, b) => (a.ownerHpMinPct ?? 101) - (b.ownerHpMinPct ?? 101))
    .slice(0, roomFor(POSITION_MISTAKE_CAP))
    .map((e) => {
      const t = toRenderSecond(e.atSeconds);
      const kind =
        e.type === "STAYED_IN"
          ? "stayed-in"
          : e.type === "MISSED_PUSH"
            ? "missed-push"
            : "cd-out-of-range";
      const facts: Record<string, string> = { t: String(t), kind };
      if (e.nearestEnemyName) facts.enemy = e.nearestEnemyName;
      if (e.ownerHpStartPct != null)
        facts.hpStart = String(Math.round(e.ownerHpStartPct));
      // FT-T03 (user ruling 2026-10-10, D7): the fact is the trough — the
      // true minimum inside the span (`ownerHpLowPct`). The filter, the
      // order and the cap above read the whole-second minimum
      // (`ownerHpMinPct`), so which stays are listed does not change; only
      // the number does, and it is never above the one that decided.
      if (e.ownerHpMinPct != null)
        facts.hpMin = String(Math.round(e.ownerHpLowPct ?? e.ownerHpMinPct));
      if (e.spellName) facts.spell = e.spellName;
      // Reliability round 2 F13 (06bb): the owner's own displacement, so a
      // chaser keeping pace is not retold as "stood still".
      if (e.type === "STAYED_IN" && e.ownerMovedYards !== undefined)
        facts.moved = String(Math.round(e.ownerMovedYards));
      // …and what moved the owner inside the span without the owner doing
      // it (the STAYED IN line's own words — `forcedMovesText`)
      if (
        e.type === "STAYED_IN" &&
        e.ownerMovedYards !== undefined &&
        e.ownerForcedMoves?.length
      )
        facts.movedIncludes = forcedMovesText(e.ownerForcedMoves);
      if (e.startDistanceYards != null)
        facts.dist = String(Math.round(e.startDistanceYards));
      // Triage position F-S1 / F-S2: `dist` is the span START; a stay is a
      // span. Same event fields the POSITIONING line renders (and the
      // positioning gate re-checks), same rounding as `dist`. Missed-push's
      // `dist` is its threshold and stays alone.
      if (e.type === "STAYED_IN") {
        if (e.endDistanceYards != null)
          facts.endDist = String(Math.round(e.endDistanceYards));
        if (e.minDistanceYards != null)
          facts.minDist = String(Math.round(e.minDistanceYards));
        if (e.maxDistanceYards != null)
          facts.maxDist = String(Math.round(e.maxDistanceYards));
        if (e.endEnemyName && e.endEnemyName !== e.nearestEnemyName)
          facts.endEnemy = e.endEnemyName;
        // B24b (user ruling 2026-10-06): who dealt the most damage to the
        // owner over the span. The same event field the STAYED IN line
        // renders and the positioning gate recomputes (G4c). Since FT-T12 D2
        // (user ruling 2026-10-10) `enemy` IS this player and `endEnemy` is
        // absent, except on the nearest-enemy fallback
        // (`spanMeasuredEnemy`), where `enemy` / `endEnemy` are only who
        // stood nearest — the legend states both cases.
        if (e.topDamagerName) facts.topDamager = e.topDamagerName;
        if (e.ownerCcSeconds !== undefined)
          facts.ccS = String(Math.round(e.ownerCcSeconds));
        if (e.ownerRootSeconds !== undefined)
          facts.rootS = String(Math.round(e.ownerRootSeconds));
        // WO3 #15: slowed (free to move), only when it rounds to a second
        if (
          e.ownerSnaredSeconds !== undefined &&
          Math.round(e.ownerSnaredSeconds) > 0
        )
          facts.snaredS = String(Math.round(e.ownerSnaredSeconds));
        const refused =
          refusedIn && e.toSeconds !== undefined
            ? refusedIn(e.atSeconds, e.toSeconds)
            : "";
        if (refused) facts.refusedPresses = refused;
      }
      return {
        id: `position-mistake:${owner.id}:${t}:${kind}`,
        type: "position-mistake",
        t,
        unitNames: [
          owner.name,
          ...(e.nearestEnemyName ? [e.nearestEnemyName] : []),
        ],
        ...(e.spellName ? { spell: e.spellName } : {}),
        // no push was missed unless all of them were there to push with
        ...(e.type === "MISSED_PUSH" &&
          accusing(() =>
            (e.offensivesInHand ?? []).map((b) => ({
              ...b,
              holderId: owner.id,
              atS: e.atSeconds,
              premise: true as const,
            })),
          )),
        facts,
      };
    });
}

/**
 * cc-avoidable wiring helper (DEFENSIVE-001): for one full-DR CC instance the
 * owner ate, return the display names of avoidance tools that were BOTH
 * (a) in the owner's kit — cast at least once anywhere in the match (the
 * "the class doesn't even have this spell" guard the 2026-08-01 "candidate
 * gate bypass" incident taught: a spec without an ability must never be
 * blamed for not pressing it) — and (b) off cooldown at the moment the CC
 * landed. Availability reuses `cdAvailableAt`, the single-source predicate
 * cd-waste / cc-held / death-unused-defensive already consume — this
 * function only adapts an ad hoc spell's raw cast history into the
 * `{casts, cooldownSeconds, neverUsed}` shape `cdAvailableAt` expects,
 * exactly like `extractMajorCooldowns` would for a spell it tracks. A cast
 * that happens AFTER the CC still counts as kit evidence (proves the spec
 * had the button) while leaving the pre-CC availability check untouched —
 * `cdAvailableAt` itself only looks at casts at-or-before `cc.atSeconds`.
 * Iteration order of `applicableCCAvoidanceIds` (insertion order of the two
 * underlying Maps) makes the returned list deterministic.
 */
export function ccAvoidanceOptionsAt(
  owner: {
    spec?: string;
    info?: { talents?: unknown; pvpTalents?: string[] };
    spellCastEvents: Array<{
      spellId?: string;
      logLine: { event: string; timestamp: number };
    }>;
  },
  cc: { atSeconds: number; spellId: string; spellName: string },
  matchStartMs: number,
  /** Reliability audit A4 (2026-09-24): could the owner have reacted with a
   * tool whose press ids are these (the tool itself, or a proc tool's
   * triggers)? Wired to `ownerCouldReactWith` in production; absent = no
   * reaction gate (hand-built fixtures, the pre-A4 behaviour). */
  couldReactWith?: (pressIds: string[], say: Say) => boolean,
  /** the round, for the shared cooldown model (`kitSpellReadyAt`); absent in
   * hand-built fixtures */
  combat?: AtomicArenaCombat,
): string[] {
  return ccAvoidanceButtonsAt(
    owner,
    cc,
    matchStartMs,
    couldReactWith,
    combat,
  ).map((b) => b.name);
}

type AvoidanceButton = Pick<AccusedButton, "spellId" | "name" | "proven">;
/** …and the button each of them is pressed with. */
export function ccAvoidanceButtonsAt(
  ...[owner, cc, matchStartMs, couldReactWith, combat]: Parameters<
    typeof ccAvoidanceOptionsAt
  >
): AvoidanceButton[] {
  // Talent-aware cooldowns (2026-08-18, user ruling 「这些数值要做成活的,根据
  // 玩家的天赋适应」). This used to read the RAW base cooldown out of
  // `spellEffectData`, while `extractMajorCooldowns` — the only other place
  // answering "is this ability off cooldown at t" — ran the same number
  // through `applyCdTalentModifiers` first. One fact, two answers: a Monk who
  // took Celerity has Roll at 3 charges / 15s, not the table's 2 / 20s, and
  // this function would still judge availability on the base numbers. Both
  // now go through the same predicate, and it adapts per player — a modifier
  // applies only when THAT player actually took THAT talent (regular, hero or
  // PvP). `spec` absent (hand-built test fixtures) degrades to base values,
  // exactly the old behaviour.
  const talentSets =
    owner.spec !== undefined
      ? playerTalentIdSets(
          owner as unknown as Parameters<typeof playerTalentIdSets>[0],
        )
      : undefined;
  const talentedSpellIds = talentSets?.talentedSpellIds ?? null;
  const pvpTalentIds = talentSets?.pvpTalentIds ?? new Set<string>();
  const triggers = getTalentAvoidanceTriggers();
  const out: AvoidanceButton[] = [];
  for (const id of applicableCCAvoidanceIds(cc.spellId, cc.spellName)) {
    // Proc-style immunities (Nullifying Shroud ← Verdant Embrace, Phase Shift
    // ← Fade, Psychic Shroud ← Psychic Scream, Peaceweaver ← Revival/Restoral)
    // have no cast events of their own, so BOTH the kit-evidence gate and the
    // availability check must run against the trigger ability. Everything else
    // resolves to itself.
    //
    // TALENT GATE — non-negotiable for the proc entries. `TALENT_BEHAVIORS`
    // calls these buffs "self-gating: the aura only exists when the talent is
    // taken", and that WAS true while the check keyed on the buff's own casts
    // (no talent → no buff → no casts → never credited). Resolving to the
    // trigger destroys that property, because the triggers are BASELINE
    // abilities every such spec owns — every priest casts Fade and Psychic
    // Scream whether or not they took Phase Shift / Psychic Shroud. Measured
    // on n=300 before this gate existed: of the proc tools cited by
    // cc-avoidable, 303 citations belonged to players who had NOT taken the
    // talent (Psychic Shroud alone: 287 of 361 = 79.5%). Requires CONFIRMED
    // presence in `pvpTalents` — absent COMBATANT_INFO reads as "cannot
    // confirm" and withholds the tool, since crediting a tool the player may
    // not own turns straight into an accusation.
    // the 2026-10-22 table additions that stay causes only (no button of the
    // player's, or a talent's proc — `CC_AVOIDANCE_FACT_ONLY_IDS`)
    if (CC_AVOIDANCE_FACT_ONLY_IDS.has(id)) continue;
    const proc = triggers.get(id);
    if (proc && !pvpTalentIds.has(proc.talentSpellId)) continue;
    // cost_norm (user ruling 2026-08-14, curatedAbilityFacts 642 / 45438):
    // Divine Shield / Ice Block are "never a routine CC answer, only a last
    // resort under lethal threat" — and "you could have avoided this Hex
    // with it" is exactly the routine-answer advice the ruling forbids
    // (825ca842: the model told a Holy Paladin to bubble two Hexes). A tool
    // on the sign-off book is never offered here; with no other tool left
    // there is no accusation (reliability audit A4).
    if (costNormPhrase(id) !== null) continue;
    // an avoidance buff is pressed under its cast's id when the two differ
    // (fact2 C10: Anti-Magic Shell 444740 → 444741, 10,710 of 10,711 casts —
    // the buff id has no cast evidence, so the dominant AMS was never offered)
    const resolvedIds = proc?.triggerSpellIds ?? [
      id,
      ...castsOwningEffectAura(id),
    ];
    const inTime = (say: Say) =>
      !couldReactWith || couldReactWith(resolvedIds, say);
    if (!inTime(STANDING)) continue;
    // Kit evidence, talent-aware cooldown, charges and the reaction window all
    // live in the shared `kitSpellReadyAt` (GH #77 made it a second consumer).
    const inHand = (say: Say) =>
      resolvedIds.find((rid) =>
        kitSpellReadyAt(
          owner,
          rid,
          cc.atSeconds,
          matchStartMs,
          talentSets ?? { talentedSpellIds, pvpTalentIds },
          combat,
          undefined,
          say,
        ),
      );
    const available = inHand(STANDING);
    if (available === undefined) continue;
    const shown = inTime(PROVEN) ? inHand(PROVEN) : undefined;
    out.push({
      spellId: shown ?? available,
      name:
        CC_AVOIDANCE_BUFF_SPELLS.get(id) ??
        REPOSITIONING_SPELL_IDS.get(id) ??
        id,
      proven: shown !== undefined,
    });
  }
  return out;
}

/**
 * cc-avoidable mapping (DEFENSIVE-001, pure function, probe injected): the
 * owner (a healer — gated by the caller, see teamPlayEvents) ate a hard CC at
 * Full DR lasting >= CC_AVOIDABLE_MIN_S seconds, and at least one avoidance
 * tool (`avoidableWithAt`, wired to `ccAvoidanceOptionsAt` in production) was
 * evidenced-and-available before it landed.
 *
 * Dedupe gate (2026-08-07 empirical, `.defensive-rates-report.md` —— 原始报告已不在盘上,
 * 见上方 DEFENSIVE-001 块的说明): 64.3% of
 * the raw hit events also had `trinketState === "available_unused"` — a fact
 * that was then coached by cc-locked / wasted-trinket, so firing here too
 * would double-charge one instant and silently evade the per-round candidate
 * caps (BACKLOG #22's whole point).
 *
 * 2026-08-19 复测(GH #14 B 组,n=300/1178,替代上面那份不可复现的 64.3% 作为
 * 本门的现行依据):本类型机会归一化后方向正确 —— 触发 胜 29.3% vs 负 38.9%
 * (+9.6pp),转化率(真用了规避 ÷ 有工具的总机会)胜 43.9% vs 负 36.2%
 * (+7.7pp);#29 天赋自适应扩容(271→625)后构成以天赋 proc 工具为主
 * (Phase Shift 46%),天赋门有效。数字在 issue #14 关账评论。
 *
 * 2026-08-19 (GH #14): cc-locked has since been retired, so "left to cc-locked"
 * no longer applies — but the gate DELIBERATELY stays. The retirement scan
 * showed the "trinket in hand, sat through it" framing has REVERSE win/loss
 * conversion (winners hold the trinket more), so routing those instances into
 * cc-avoidable would re-open the exact accusation the data killed. The gate's
 * meaning is now "the available_unused story is unvalidated as a mistake",
 * not "another type covers it"; cc-avoidable still only fires on the
 * excuse-free "you had a DIFFERENT, non-trinket tool ready" story.
 */
/** Window before a CC application in which its cast must have started to
 * count as "you saw it coming". Covers the longest PvP CC cast (Polymorph /
 * Hex / Cyclone are all ≤ 2s after haste) plus travel/latency slack. */
export const CC_HARD_CAST_LOOKBACK_S = 4;

type CcLanding = Pick<ICCInstance, "atSeconds" | "spellId"> & {
  sourceId?: string;
};

/** Did any enemy (or enemy pet) visibly begin casting this CC before it landed?
 * Evidence-only: a log without the cast start yields false, so the caller
 * declines to accuse rather than assuming. */
export function wasCcHardCastAt(
  enemies: ICombatUnit[],
  enemyPets: ICombatUnit[],
  cc: CcLanding,
  matchStartMs: number,
  holderId?: string,
): boolean {
  return (
    ccCastStartSeconds(enemies, enemyPets, cc, matchStartMs, holderId) !== null
  );
}

/** When the visible cast bar of this CC began (seconds from match start):
 * the LATEST enemy / enemy-pet SPELL_CAST_START of the same spell within
 * `CC_HARD_CAST_LOOKBACK_S` before it landed, or null. The one cast-start
 * lookup both `wasCcHardCastAt` and the A4 reaction gate read. For Fear,
 * the source and holder distinguish a matching 5782 bar from another cast.
 *
 * The start must precede the cast that LANDED (the latest same-spell
 * SPELL_CAST_SUCCESS at or before the landing), not the landing itself: a
 * chain-caster starts the NEXT Cyclone between the success and the aura —
 * 823c3f89 r4 @178, success 35.468, next start 35.469, aura 35.477 — and
 * taking that start measured a 0 s cast bar out of a 1.15 s one, so the A4
 * reaction gate declared the owner unable to react. */
export function ccCastStartSeconds(
  enemies: ICombatUnit[],
  enemyPets: ICombatUnit[],
  cc: CcLanding,
  matchStartMs: number,
  holderId?: string,
): number | null {
  const atMs = matchStartMs + cc.atSeconds * 1000;
  const lookbackMs = CC_HARD_CAST_LOOKBACK_S * 1000;
  // N11: only targeted Fear has been approved for different cast/aura IDs.
  // The bar alone cannot identify the victim. Require this caster's latest
  // success on the holder, and never reuse a bar spent on an earlier cast.
  const fear = cc.spellId === "118699";
  const castId = fear ? "5782" : String(cc.spellId);
  if (
    fear &&
    (!cc.sourceId || !holderId || !isCastOrEffect(castId, cc.spellId))
  )
    return null;
  const casters = [...enemies, ...enemyPets].filter(
    (u) => !fear || u.id === cc.sourceId,
  );
  let previousMs = -Infinity;
  let hitHolder = false;
  let landedCastMs: number | null = null;
  for (const u of casters) {
    for (const e of u.spellCastEvents ?? []) {
      if (e.logLine?.event !== "SPELL_CAST_SUCCESS") continue;
      if (String(e.spellId) !== castId) continue;
      const dt = atMs - e.timestamp;
      if (!(dt >= 0 && dt <= lookbackMs)) continue;
      if (landedCastMs === null || e.timestamp > landedCastMs) {
        previousMs = landedCastMs ?? -Infinity;
        landedCastMs = e.timestamp;
        hitHolder = e.destUnitId === holderId;
      } else if (e.timestamp < landedCastMs) {
        previousMs = Math.max(previousMs, e.timestamp);
      } else if (e.destUnitId !== holderId) {
        hitHolder = false;
      }
    }
  }
  if (fear && !hitHolder) return null;
  let latest: number | null = null;
  for (const u of casters) {
    for (const start of u.castStartEvents ?? []) {
      if (String(start.spellId) !== castId) continue;
      if (fear && start.timestamp < previousMs) continue;
      // A queued cast can begin in the very millisecond the prior cast
      // succeeds. Require log order to distinguish it from a spent bar.
      if (fear && start.timestamp === previousMs) {
        const line = start.logLine?.lineIndex;
        if (
          line == null ||
          casters.some((c) =>
            c.spellCastEvents?.some(
              (e) =>
                e.timestamp === previousMs &&
                String(e.spellId) === castId &&
                e.logLine?.event === "SPELL_CAST_SUCCESS" &&
                (e.logLine.lineIndex == null || e.logLine.lineIndex >= line),
            ),
          )
        )
          continue;
      }
      const dt = atMs - start.timestamp;
      if (dt < 0 || dt > lookbackMs) continue;
      if (landedCastMs !== null && start.timestamp >= landedCastMs) continue;
      latest = Math.max(latest ?? -Infinity, start.timestamp);
    }
  }
  return latest === null ? null : (latest - matchStartMs) / 1000;
}

/**
 * Could the owner have REACTED to a visible CC cast bar with a tool
 * (reliability audit A4, user ruling 2026-09-24 「需要满足」 on top of the
 * 2026-09-23 reaction-window ruling)?
 *
 * The reaction window is `[castStart + REACTION_WINDOW_S, land)` — a second
 * to see the bar and decide. Empty → no one could have reacted. For a tool on
 * the global cooldown (not in the DB2 `OFF_GCD_SPELL_IDS`) the owner must
 * also have been off the GCD at some instant of that window: an own on-GCD
 * cast at s locks `[s, s + INTENT_GUARD_GCD_S)`. 825ca842 @244: the owner
 * pressed Judgment 0.16 s into the Hex bar and was GCD-locked for all of it.
 * The GCD is taken at its 1.5 s ceiling (haste shortens it), and proc casts
 * the log attributes to the owner also count as GCD — both err toward FEWER
 * accusations, never more.
 */
/**
 * The owner's GCD anchors, seconds since `matchStartMs`: every on-GCD
 * SPELL_CAST_SUCCESS and every on-GCD SPELL_CAST_START — a hard cast's GCD
 * starts with its bar (reliability round 3 W1a, b12b, codex astra): Sleep
 * Walk started at 78.96 was interrupted by the Cyclone at 79.87, left no
 * SPELL_CAST_SUCCESS, and the 79.42–79.87 gap after Naturalize read as "free
 * to react". Cancelling a cast to react stays possible, so a bar is NOT a
 * lock beyond its own GCD. Off-GCD spells and passive procs (GH #108:
 * Reclamation fired 5× at 217.25–217.57) are not anchors.
 */
export function ownerGcdAnchorSeconds(
  owner: {
    spellCastEvents?: any[];
    castStartEvents?: any[];
  },
  matchStartMs: number,
): number[] {
  const onGcdPress = (e: any) =>
    !OFF_GCD_SPELL_IDS.has(String(e.spellId ?? "")) && !isPassiveProcCast(e);
  return [
    ...(owner.spellCastEvents ?? []).filter(
      (e: any) => e.logLine?.event === "SPELL_CAST_SUCCESS" && onGcdPress(e),
    ),
    ...(owner.castStartEvents ?? []).filter(
      (e: any) => e.logLine?.event === "SPELL_CAST_START" && onGcdPress(e),
    ),
  ]
    .map((e: any) => (e.logLine.timestamp - matchStartMs) / 1000)
    .sort((a, b) => a - b);
}

export function ownerCouldReactWith(
  ownerOnGcdCastSeconds: readonly number[],
  castStartS: number,
  landS: number,
  toolOnGcd: boolean,
  /** Reliability round 2 W1a (2026-09-25): the owner's cannot-cast intervals
   * (`buildCannotCastIntervals`, in seconds since round start). An instant
   * inside one is no chance to react unless the tool is usable under CC
   * (`toolUsableWhileCc`). 9c9d @80: the whole Hex bar sat inside a Maim stun
   * and the owner was still told Fade / Phase Shift would have avoided it.
   * Absent ⇒ the pre-W1a behaviour (GCD only). */
  blockedS?: ReadonlyArray<{ from: number; to: number }>,
  toolUsableWhileCc = false,
  /** the action stack's word on the owner's global cooldown at an instant,
   * given the reading below (`gcdReading`) */
  gcdFreeAt?: (tau: number, ledgerFree: boolean) => boolean,
): boolean {
  const from = castStartS + REACTION_WINDOW_S;
  if (from >= landS) return false;
  const gcdLocked = (tau: number) => {
    if (!toolOnGcd) return false;
    const free = !ownerOnGcdCastSeconds.some(
      (s) => s <= tau && tau < s + INTENT_GUARD_GCD_S,
    );
    return !(gcdFreeAt ? gcdFreeAt(tau, free) : free);
  };
  const ccLocked = (tau: number) =>
    !toolUsableWhileCc &&
    (blockedS ?? []).some((b) => b.from <= tau && tau < b.to);
  const probes = [
    from,
    ...ownerOnGcdCastSeconds.map((s) => s + INTENT_GUARD_GCD_S),
    ...(blockedS ?? []).map((b) => b.to),
    // the stack's end of a global cooldown is no fixed length: ask through
    // the whole bar
    ...(gcdFreeAt
      ? Array.from(
          { length: Math.ceil((landS - from) / GCD_PROBE_S) },
          (_, i) => from + i * GCD_PROBE_S,
        )
      : []),
  ].filter((t) => t >= from && t < landS);
  return probes.some((tau) => !gcdLocked(tau) && !ccLocked(tau));
}

/**
 * Which avoidance tools a player had for a control that landed on them: the
 * bar it was cast with, the tools off cooldown when it landed, and those of
 * them there was time to press. The one reading behind the `cc-avoidable`
 * candidate and the stored match facts (`matchFacts/buildRoundFacts.ts`).
 */
export function ccAvoidanceReader(
  owner: ICombatUnit,
  enemies: ICombatUnit[],
  enemyPets: ICombatUnit[],
  cannotCastSrcIds: Set<string>,
  combat: AtomicArenaCombat,
): (inst: CcLanding & { spellName: string }) => {
  castStartS: number | null;
  ready: () => string[];
  couldReactWith: AvoidanceButton[];
} {
  const units = Object.values(combat.units ?? {});
  const ownerOnGcdCastSeconds = ownerGcdAnchorSeconds(
    owner,
    combat.startTime,
  );
  // W1a: the owner's own cannot-cast intervals (CC, silence, kick
  // lockout) — the one predicate every feasibility gate reads.
  // FT-T10: asked per option — a kick lockout counts for an option only
  // when it stops every press of that option, and a press the owner's
  // pet casts is asked of the pet (`cannotCastIntervalsForSpells`).
  const ownerBlockedCache = new Map<
    string,
    Array<{ from: number; to: number }>
  >();
  const ownerBlockedSFor = (pressIds: readonly string[], say: Say) => {
    const key = `${pressIds.join(",")}|${say === PROVEN}`;
    let blocked = ownerBlockedCache.get(key);
    if (!blocked) {
      try {
        blocked = cannotCastIntervalsForSpells(
          owner,
          cannotCastSrcIds,
          pressIds,
          units,
          undefined,
          say,
        )
          // a control lets through only what the game lets through it
          // (`controlLetsPress`, T659 rulings R218 / R219: a stun as
          // cd-hoarded reads it, any other hard CC by its aura type and
          // the buttons that end it) — a silence or a lockout stops a
          // usable-while-stunned tool like any other (codex
          // 60-POSTHOC-04a #1: a silenced Mistweaver read
          // `avoidableWith=Peaceweaver`)
          .filter(
            (b) =>
              !pressIds.some((id) =>
                controlLetsPress(b, id, {
                  onSelf: true,
                  // T656 (ruling R214): cc-avoidable keeps a big
                  // life-saving immunity as a way through the stun
                  lifeSavingCounts: true,
                  pvpTalentIds: new Set(
                    (owner.info?.pvpTalents ?? []).map(String),
                  ),
                }),
              ),
          )
          .map((b) => ({
            from: (b.from - combat.startTime) / 1000,
            to: (b.to - combat.startTime) / 1000,
          }));
      } catch {
        recordProductionFailure("candidateFindings.blockedIntervals");
        blocked = [];
      }
      ownerBlockedCache.set(key, blocked);
    }
    return blocked;
  };
  // the fear / confuse tables still clear every control (the stun one
  // is read per interval above)
  const usableWhileCc = (id: string) =>
    USABLE_WHILE_FEARED_SPELL_IDS.has(id) ||
    USABLE_WHILE_CONFUSED_SPELL_IDS.has(id);
  return (inst) => {
    const castStartS = ccCastStartSeconds(
      enemies,
      enemyPets,
      inst,
      combat.startTime,
      owner.id,
    );
    return {
      castStartS,
      ready: () =>
        ccAvoidanceOptionsAt(owner, inst, combat.startTime, undefined, combat),
      couldReactWith: ccAvoidanceButtonsAt(
        owner,
        inst,
        combat.startTime,
        (pressIds, say) =>
          castStartS !== null &&
          ownerCouldReactWith(
            ownerOnGcdCastSeconds,
            castStartS,
            inst.atSeconds,
            pressIds.some((id) => !OFF_GCD_SPELL_IDS.has(id)),
            ownerBlockedSFor(pressIds, say),
            pressIds.some(usableWhileCc),
            stackReads("gcd")
              ? (tau, free) =>
                  say.ready(
                    gcdReading(
                      free,
                      owner,
                      pressIds.find((id) => !OFF_GCD_SPELL_IDS.has(id))!,
                      tau,
                    ),
                  )
              : undefined,
          ),
        combat,
      ),
    };
  };
}

export function ccAvoidableEvents(
  instances: Array<
    CcLanding &
      Pick<
        ICCInstance,
        "durationSeconds" | "spellName" | "trinketState" | "drInfo"
      >
  >,
  owner: { id: string; name: string },
  avoidableWithAt: (
    cc: CcLanding & { spellName: string },
  ) => (string | AvoidanceButton)[],
  /** Did the enemy visibly START a cast of this CC before it landed? The
   * accusation is "you could have REACTED", so an instant leaves nothing to
   * react to. Absent evidence → no accusation (see the reactability note). */
  wasHardCastAt: (cc: CcLanding) => boolean,
): CandidateEvent[] {
  const candidates: Array<{
    cc: (typeof instances)[number];
    avoid: (string | AvoidanceButton)[];
  }> = [];
  for (const cc of instances) {
    if (cc.durationSeconds < CC_AVOIDABLE_MIN_S) continue;
    if (cc.drInfo?.level !== "Full") continue;
    // an uncertain trinket may have been in hand too (pipeline T368, codex
    // -1d #2): no avoidable-CC claim on it either
    if (
      cc.trinketState === "available_unused" ||
      cc.trinketState === "uncertain"
    )
      continue;
    // Reactability gate (2026-08-22, corpus adjudication): the prompt tells the
    // model to coach "reacting with one of these tools next time", and you
    // cannot react to an instant. Measured over ~390 sampled instances of the
    // 12.1 archive, ~75% of what this type accused were instants (Hammer of
    // Justice, Freezing Trap, Psychic Scream, Kidney Shot…), and the share was
    // FLAT across rating (26/30/23/28% hard-cast from 2400+ down to <1600) —
    // so this was not a high-rating artifact but a standing demand for
    // precognition. Firing only on a seen cast bar keeps the subset where
    // "react next time" is literally true; no cast-start evidence in the log
    // means no accusation, never an assumed one.
    if (!wasHardCastAt(cc)) continue;
    const avoid = avoidableWithAt(cc);
    if (avoid.length === 0) continue;
    candidates.push({ cc, avoid });
  }
  return candidates
    .sort((a, b) => b.cc.durationSeconds - a.cc.durationSeconds)
    .slice(0, roomFor(CC_AVOIDABLE_CAP))
    .map(({ cc, avoid }) => {
      const t = toRenderSecond(cc.atSeconds);
      const names = [
        ...new Set(avoid.map((a) => (typeof a === "string" ? a : a.name))),
      ];
      return {
        id: `cc-avoidable:${owner.id}:${cc.spellId}:${t}`,
        type: "cc-avoidable",
        t,
        unitNames: [owner.name],
        spell: cc.spellName,
        spellId: cc.spellId,
        ...accusing(() =>
          names.flatMap((name) => {
            const of = avoid.filter(
              (a): a is AvoidanceButton =>
                typeof a !== "string" && a.name === name,
            );
            const button = of.find((a) => a.proven) ?? of[0];
            return button
              ? [{ holderId: owner.id, atS: cc.atSeconds, ...button }]
              : [];
          }),
        ),
        facts: {
          t: String(t),
          spell: cc.spellName,
          durationS: String(Math.round(cc.durationSeconds)),
          avoidableWith: names.join("、"),
          castBarSeen: "yes",
        },
      };
    });
}

/**
 * Call of Ohn'ahra lets Nature's Swiftness be spent on Cyclone. Require the
 * press's own observed aura and a same-millisecond Cyclone START/SUCCESS at
 * its removal. The instant Cyclone writes both rows (e9dbf5e5 r1).
 */
export function natureSwiftnessSpentOnCyclone(
  unit: ICombatUnit,
  combat: Parameters<typeof buildAuraIntervals>[1],
  castS: number,
): boolean {
  const spellId = "132158";
  if (!playerTalentIdSets(unit).pvpTalentIds.has("1246126")) return false;

  const pressMs = combat.startTime + Math.round(castS * 1000);
  const casts = unit.spellCastEvents;
  const pressIndex = casts.findIndex(
    (cast) =>
      cast.spellId === spellId &&
      cast.srcUnitId === unit.id &&
      cast.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      cast.logLine.timestamp === pressMs,
  );
  if (pressIndex < 0) return false;
  const aura = buildAuraIntervals(unit, combat).find(
    (iv) =>
      iv.spellId === spellId &&
      iv.srcUnitId === unit.id &&
      !iv.inferredStart &&
      !iv.inferredEnd &&
      Math.abs(Math.round((iv.fromS - castS) * 1000)) <=
        AURA_BEFORE_CAST_ROW_MAX_MS,
  );
  if (!aura) return false;
  const removedMs = combat.startTime + Math.round(aura.toS * 1000);
  if (removedMs < pressMs) return false;
  const removal = unit.auraEvents.find(
    (row) =>
      row.spellId === spellId &&
      row.destUnitId === unit.id &&
      row.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      row.logLine.timestamp === removedMs,
  );
  if (!removal) return false;

  const cyclone = casts.find(
    (cast, i) =>
      cast.spellId === CYCLONE_SPELL_ID &&
      cast.srcUnitId === unit.id &&
      cast.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      cast.logLine.timestamp === removedMs &&
      (removedMs > pressMs || i > pressIndex),
  );
  if (
    !cyclone ||
    !unit.castStartEvents?.some(
      (cast) =>
        cast.spellId === CYCLONE_SPELL_ID &&
        cast.srcUnitId === unit.id &&
        cast.logLine.timestamp === removedMs &&
        (cast.logLine.lineIndex === undefined ||
          ((cyclone.logLine.lineIndex === undefined ||
            cast.logLine.lineIndex < cyclone.logLine.lineIndex) &&
            (removal.logLine.lineIndex === undefined ||
              cast.logLine.lineIndex < removal.logLine.lineIndex))),
    )
  )
    return false;

  const end = auraEndFromLog(
    unit,
    spellId,
    { fromMs: combat.startTime + Math.round(aura.fromS * 1000), removedMs },
    unit.id,
  );
  return !end.takenBy && !end.takeUnclear && !end.holderDied;
}

/** Payment callback passed to cdHoardedEvents. Inputs are seconds into the round. */
export function hoardedManaGate(
  owner: ICombatUnit,
  combat: { startTime: number; endTime: number },
  rawStreams: RawStreams | undefined,
) {
  return (spellId: string, fromS: number, toS: number) =>
    affordableWithin(
      owner,
      spellId,
      combat.startTime + fromS * 1000,
      combat.startTime + toS * 1000,
      { rawStreams, matchStartMs: combat.startTime },
      combat,
      "accusation",
    );
}

/** Team-play event integration: missed cleanse / missed purge (whole-team
 * scope) plus the owner being CC'd / interrupted. */
function teamPlayEvents(
  combat: any,
  owner: any,
  units: any[],
  /** the ledger WITH the spec-baseline rows (ruling P-W6): cd-hoarded reads
   * it; every other type here gets `ownerCds`, the rows filtered out */
  ownerCdsWithBaseline: IMajorCooldownInfo[],
  priorEvents: Pick<CandidateEvent, "type" | "t">[],
  /** Intent guard (BACKLOG #26 Task 2): threaded down to `cdHoardedEvents`
   * (intent guard, `facts.attempted`) — absent/`available:false` degrades
   * silently. (mana-pressure 的第二个消费点已随该候选退役摘除,2026-08-21。) */
  rawStreams: RawStreams | undefined,
  defensiveState: DefensiveState,
  reviews: ReviewDecisions,
): CandidateEvent[] {
  const out: CandidateEvent[] = [];
  const ownerCds = ownerCdsWithBaseline.filter((cd) => !cd.baselineOnly);
  // (The `ccSummary` / `enemyTlShared` hoists that used to live here were the
  // retired slow-defensive-response's; its 2026-09-01 rewrite reads neither —
  // it runs `burstWindowDecisionPoints` on the combat directly. BACKLOG #18's
  // "duplicate reconstructEnemyCDTimeline calls" perf debt is unchanged.)
  const players = units.filter((u) => u.info);
  const friends = players.filter((u) => u.reaction === owner.reaction);
  const enemies = players.filter((u) => u.reaction !== owner.reaction);
  if (friends.length === 0 || enemies.length === 0) return out;
  const friendIds = new Set(friends.map((u) => u.id));
  const enemyIds = new Set(enemies.map((u) => u.id));
  const friendlyPets = units.filter(
    (u) => u.ownerId && friendIds.has(u.ownerId),
  );
  const enemyPets = units.filter((u) => u.ownerId && enemyIds.has(u.ownerId));
  // The owner's cannot-cast sources: enemy players plus their pets and totems
  // (triage 2026-09-29 H23 — a players-only set dropped a Hunter pet's
  // Intimidation from the cd-hoarded owner gate).
  const cannotCastSrcIds = enemySourceIds(enemies, units);
  // Time after the match end — or the playable end (a Solo Shuffle round's
  // ending death, a 3v3's deciding death) — is not playable, so no "could
  // respond" window reaches past it (H4).
  const roundEndMs = Math.min(
    typeof combat?.endTime === "number" && combat.endTime > 0
      ? combat.endTime
      : Infinity,
    playableEndMs(combat, units) ?? Infinity,
  );

  try {
    const ds = reconstructDispelSummary(
      friends,
      enemies,
      combat,
      friendlyPets,
      enemyPets,
    );
    try {
      annotateMissedPurgesWithKillWindows(
        ds.missedPurgeWindows,
        computeOffensiveWindows(enemies, friends, combat, defensiveState),
      );
    } catch {
      recordProductionFailure("candidateFindings.purgeKillWindow");
      /* kill-window annotation failed → duringKillWindow absent; the priority
         filter still applies */
    }
    // Dispellability confidence gate: only report ids the corpus has actually
    // seen dispelled (measured by confidenceAudit: Paralysis / Intimidating
    // Shout / Incapacitating Roar / Blind / Blessing of Sacrifice are flagged
    // Magic in DB2 yet were never observed dispelled across 1245 matches — so
    // "you should have dispelled it" does not hold up against the corpus.
    // After cutting them, both claim types are 100% backed by real observed
    // dispels).
    out.push(
      ...missedCleanseEvents(
        // DISPEL-002 (2026-08-06): lateCleanseWindows (cleansed, but late)
        // rides the same type/cap/sort pipeline as missedCleanseWindows
        // (never cleansed) — concatenated here, distinguished downstream
        // only by the presence of the latencyS fact.
        [...ds.missedCleanseWindows, ...ds.lateCleanseWindows].filter((w) =>
          CORPUS_OBSERVED_DISPEL_IDS.has(w.spellId),
        ),
        owner,
        friends,
        // Single-source predicate: the same bracket string the segmenter
        // stamps on a shuffle round (l2/segmenter.ts) and dampening.ts's own
        // rules table compare against — not a second shuffle judgment.
        combat?.startInfo?.bracket === "Rated Solo Shuffle",
        // #34(b2): lets the windows carry ownerCasting* facts (what the owner
        // was hard-casting during the window). startTime missing ⇒ omitted
        // entirely — the facts must never appear on a guessed clock.
        typeof combat?.startTime === "number"
          ? {
              enemyIds: cannotCastSrcIds,
              matchStartMs: combat.startTime,
              failedCasts: rawStreams?.available
                ? rawStreams.castFailed
                    .filter((f) => f.unitGuid === owner.id)
                    .map((f) => ({
                      spellId: String(f.spellId),
                      ms: combat.startTime + f.tSeconds * 1000,
                    }))
                : undefined,
              rawStreams: rawStreams?.available ? rawStreams : undefined,
              failedCastsByUnit: rawStreams?.available
                ? rawStreams.castFailed.reduce((m, f) => {
                    const l = m.get(f.unitGuid) ?? [];
                    l.push({
                      spellId: String(f.spellId),
                      ms: combat.startTime + f.tSeconds * 1000,
                    });
                    return m.set(f.unitGuid, l);
                  }, new Map<string, Array<{ spellId: string; ms: number }>>())
                : undefined,
            }
          : undefined,
        {
          rootReach: rootReachFor(combat),
          ownerCds: ownerCdsWithBaseline,
          roundUnits: Object.values(combat.units ?? {}) as ICombatUnit[],
          roundEndAtMs: roundEndOf(combat),
        },
      ),
    );
    if (CANDIDATE_TYPE_FLAGS.missedPurge) {
      out.push(
        ...missedPurgeEvents(
          ds.missedPurgeWindows.filter((w) =>
            CORPUS_OBSERVED_DISPEL_IDS.has(w.spellId),
          ),
        ),
      );
    }
  } catch {
    recordProductionFailure("candidateFindings.dispelSummary");
    /* dispel summary not computable → both types absent */
  }

  // GH #80 (2026-09-12, user approval "做出来看看是否对游戏建议有真正的帮助"):
  // backlash-dispel (the owner dispelled UA/VT in the archive-measured
  // net-negative stratum) and backlash-dispel-window (the owner could have
  // dispelled in a net-positive / immune stratum and did not). One decision
  // point list, two producers; the corpus reference comes from
  // data/backlashDispelPrior.ts and checkBacklashRefConsistency re-checks it.
  // GH #78 (2026-09-12, user rulings 1/2/3): kick-priority-missed (the owner
  // could have kicked the heal on the low kill target and did not) and
  // kick-priority-team (a teammate could — range included — call it out).
  if (CANDIDATE_TYPE_FLAGS.kickPriority) {
    try {
      const points = kickPriorityDecisionPoints(friends, enemies, combat);
      const probes = { lookup: lookupKickPriorityPrior };
      // B7b: the owner's occupancy during the heal's cast — the predicate and
      // the inputs missed-cleanse's `ownerCastingSpells` reads
      const ownerFailedCasts = rawStreams?.available
        ? rawStreams.castFailed
            .filter((f) => f.unitGuid === owner.id)
            .map((f) => ({
              spellId: String(f.spellId),
              ms: combat.startTime + f.tSeconds * 1000,
            }))
        : undefined;
      const ownerBusyWith = (fromS: number, toS: number): string => {
        if (typeof combat?.startTime !== "number") return "";
        const occ = occupancyWithin(
          owner,
          cannotCastSrcIds,
          combat.startTime + fromS * 1000,
          combat.startTime + toS * 1000,
          ownerFailedCasts,
        );
        return occ && (occ.occupiedMs / 1000).toFixed(1) !== "0.0"
          ? joinSpellCounts(occ.spellNames)
          : "";
      };
      out.push(
        ...kickPriorityMissedEvents(points, owner, {
          ...probes,
          ownerBusyWith,
        }),
      );
      out.push(...kickPriorityTeamEvents(points, owner, probes));
    } catch {
      recordProductionFailure("candidateFindings.kickPriority");
      /* kick-priority not computable → types absent */
    }
  }

  if (CANDIDATE_TYPE_FLAGS.backlashDispel) {
    try {
      const points = backlashDispelDecisionPoints(
        friends,
        enemies,
        combat,
        friendlyPets,
        enemyPets,
      );
      reviews.backlash = points;
      out.push(
        ...backlashDispelEvents(points, owner, { lookup: lookupBacklashPrior }),
      );
      out.push(
        ...backlashDispelWindowEvents(points, owner, {
          lookup: lookupBacklashPrior,
          lookupWorth: lookupBacklashWorth,
        }),
      );
    } catch {
      recordProductionFailure("candidateFindings.backlashDispel");
      /* backlash-dispel not computable → types absent */
    }
  }

  // missed-sync-window (P1 起爆-1, 2026-08-15, flag-gated wiring): a
  // team-wide sync-lens candidate — same scope as missed-cleanse above (not
  // owner-specific; the whole friendly team's offensive economy against the
  // enemy healer's hard-CC windows). See enemyHealerCcWindows' doc comment
  // for the hard-CC category decision. Single source with
  // buildFindingsPrompt.ts's legend gate: both read CANDIDATE_TYPE_FLAGS
  // directly, so a flag flip can never leave a candidate in the menu with no
  // legend (or a legend with no candidate). The current expected value of
  // every flag lives in docs/predicate-index.md's `Feature flag state` table,
  // asserted against runtime by predicateIndex.test.ts.
  if (CANDIDATE_TYPE_FLAGS.missedSyncWindow) {
    try {
      const ccWindows = enemyHealerCcWindows(friends, enemies, combat);
      // With zero hard-CC windows on the enemy healer there is nothing to
      // sync into.
      if (ccWindows.length > 0) {
        // B3i: enemy CC can come from a pet or totem (Capacitor Totem,
        // e9ea8a0c @298), so the owner's cannot-cast sources include them.
        const enemyAndPetIds = cannotCastSrcIds;
        const teamOffensiveCds: Array<
          IMajorCooldownInfo & {
            ownerName: string;
            owner: any;
            ownerEnemyIds: Set<string>;
            matchStartMs: number;
          }
        > = [];
        for (const f of friends) {
          try {
            for (const cd of extractMajorCooldowns(f, combat)) {
              // Resurrection redesign (2026-09-02, GH #13): the canonical
              // offensive table (chg9) replaces `isThroughput`, which had
              // been listing Tiger's Lust / Berserker Shout / racials as
              // "ready offensive CDs".
              // B3iii (2026-09-25): a healer's own CD counts only if it is
              // Power Infusion — the shared countsAsTeamBurst.
              if (!countsAsTeamBurst(f, String(cd.spellId))) continue;
              // B3i / B3iii (2026-09-25): who can press it, for the
              // shared evaluateSyncWindow feasibility + active-span test;
              // round 3 W1a: and whom it could reach
              teamOffensiveCds.push(
                syncWindowCdFor(
                  { ...cd, ownerName: f.name },
                  f,
                  enemies,
                  enemyAndPetIds,
                  combat.startTime,
                  units,
                  combat,
                  rawStreams?.available ? rawStreams.castFailed : undefined,
                ),
              );
            }
          } catch {
            recordProductionFailure("candidateFindings.syncCooldowns");
            /* this friend's CD ledger not computable → their CDs absent */
          }
        }
        if (CANDIDATE_TYPE_FLAGS.missedSyncWindow) {
          const startMs: number = combat.startTime;
          const enemyDeathS: number[] = enemies.flatMap((e: any) =>
            ((e.deathRecords ?? []) as any[]).map(
              (d: any) => ((d.timestamp as number) - startMs) / 1000,
            ),
          );
          out.push(
            ...missedSyncWindowEvents(ccWindows, teamOffensiveCds, {
              units: combat.units,
              // T110 (ruling R42 A): locks a press after a window can have
              // entered, and nothing else
              factOnlyLocks: enemyHealerFactOnlyLocks(friends, enemies, combat),
              // the lock's own span, as its [CONSEQ] line reads it
              // (`hpTroughInEventSpan`; work order 2026-10-14b fix 1)
              enemyMinHpPctAt: (from, to) =>
                lowestHpTroughInEventSpan(enemies, startMs, from, to)?.pct ??
                null,
              enemyMinHpUnitAt: (from, to) =>
                lowestHpTroughInEventSpan(enemies, startMs, from, to)
                  ?.unitName ?? null,
              enemyDeathS,
              ref: lookupSyncWindowPrior(combat?.startInfo?.bracket ?? ""),
              ownerId: owner?.id,
              ownerName: owner?.name,
              // fix 13: the owner's refused presses (the recorder's rows)
              ...(rawStreams?.available && owner
                ? {
                    ownerRefusedAt: (
                      ids: readonly string[],
                      fromS: number,
                      toS: number,
                    ) =>
                      rawStreams.castFailed
                        .filter(
                          (f) =>
                            f.unitGuid === owner.id &&
                            ids.includes(String(f.spellId)) &&
                            f.tSeconds >= fromS &&
                            f.tSeconds <= toS,
                        )
                        .map((f) => ({
                          spellName: getEnglishSpellName(
                            String(f.spellId),
                            f.spellName,
                          ),
                          tS: f.tSeconds,
                          why: refusalReasonWords(f.reason, f.obscuredBy),
                        })),
                    ownerProvenNotPressed: (
                      spells: readonly { spellId: string; spellName: string }[],
                      fromS: number,
                      toS: number,
                    ) =>
                      provenNotPressed(
                        rawStreams,
                        owner.id,
                        spells,
                        fromS,
                        toS,
                      ),
                  }
                : {}),
              playableEndS: (() => {
                const endMs = playableEndMs(combat, units);
                return endMs === undefined
                  ? undefined
                  : (endMs - startMs) / 1000;
              })(),
              // the timeline's round end (`utils/roundEnd.ts` `roundEndMs`:
              // a Solo Shuffle round's ending death, else the log's end) —
              // not the playable end above, which a 3v3's first friendly
              // death moves and no `[CC ON ENEMY]` line is cut at
              // (`syncWindowRoundEndS`, shared with the reference scan)
              roundEndS: syncWindowRoundEndS(combat, units),
            }),
          );
        }
      }
    } catch {
      recordProductionFailure("candidateFindings.syncWindow");
      /* sync-lens analysis not computable → type absent */
    }
  }

  // cd-hoarded (2026-08-30 rewrite, GH #34, decision-point shaped): crisis
  // decision points from `crisisDecisionPoints` — the owner's own crises,
  // plus each OTHER friendly's as a teammate crisis (the `own` flag on each
  // source decides which help-gate `cdHoardedEvents` applies). Reuses the
  // caller's already-computed `ownerCds` (no re-fetch).
  if (CANDIDATE_TYPE_FLAGS.cdHoarded) {
    try {
      // BACKLOG #43 proc exemption needs the crisis unit's death instants, in
      // the same re-based seconds every tSec fact uses
      const deathSecondsOf = (u: any): number[] =>
        ((u.deathRecords ?? []) as any[]).map(
          (d) => (d.timestamp - combat.startTime) / 1000,
        );
      const wallsOn = majorWallsOnFor(combat, defensiveState);
      // Reliability round 2 W1a: the owner's own feasibility — the one
      // could-react predicate over the one cannot-cast predicate, plus death
      // and the round end — and (H1) the facts explaining it, from one call.
      const ownerAct = actWindowFor(
        owner,
        cannotCastSrcIds,
        combat.startTime,
        roundEndMs,
        // a ready cooldown the owner's pet casts is asked of the pet
        units,
        // I05 (c): a stun does not stop a cooldown a stunned player can press
        {
          pvpTalentIds: playerTalentIdSets(
            owner as unknown as Parameters<typeof playerTalentIdSets>[0],
          ).pvpTalentIds,
        },
      );
      const cdHoardSources = [
        {
          crisisUnit: { id: owner.id, name: owner.name },
          own: true,
          points: crisisDecisionPoints(owner, combat),
          deathSeconds: deathSecondsOf(owner),
          majorWalls: wallsOn(owner),
        },
        ...friends
          .filter((f: any) => f.id !== owner.id)
          .map((f: any) => ({
            crisisUnit: { id: f.id, name: f.name },
            own: false,
            points: crisisDecisionPoints(f, combat),
            deathSeconds: deathSecondsOf(f),
            majorWalls: wallsOn(f),
          })),
      ];
      out.push(
        ...cdHoardedEvents(
          cdHoardSources,
          ownerCdsWithBaseline,
          owner,
          undefined,
          rawStreams,
          // #29 (2026-08-17): feeds filterIntentGuardEvidence's gcd-locked
          // exclusion — the owner's own successful casts, re-based to
          // seconds the same way every other tSeconds fact is. Presses only
          // (`ownerPressEvents`; agy 40-FT-93: a Stasis replay read as a
          // GCD lock threw a real attempt away)
          ownerPressEvents(owner as any).map(
            (e: any) => (e.logLine.timestamp - combat.startTime) / 1000,
          ),
          ownerAct.couldRespond,
          {
            // user ruling 2026-09-26 (item 3): a peel by the owner or a team
            // save by any friendly answers the crisis
            ownerPeelCastSeconds: (owner.spellCastEvents ?? [])
              .filter(
                (e: any) =>
                  e.logLine.event === "SPELL_CAST_SUCCESS" &&
                  e.spellId &&
                  isControlCast(e.spellId),
              )
              .map((e: any) => (e.logLine.timestamp - combat.startTime) / 1000),
            // fact1215 R11: the owner's redirect saves (the signed
            // redirects, never accused) for the crisis unit — cast on it, or
            // on no one else when the unit is the owner
            ownerRedirectSaves: (unitId: string) =>
              (owner.spellCastEvents ?? [])
                .filter(
                  (e: any) =>
                    e.logLine.event === "SPELL_CAST_SUCCESS" &&
                    e.spellId &&
                    ENEMY_REDIRECT_SAVE_IDS.has(e.spellId) &&
                    // T182 (ruling A6): one on the owner itself counts only
                    // when it takes damage off it (Roar of Sacrifice yes,
                    // Master's Call no)
                    !selfCastRedirectIsNoSave(
                      e.spellId,
                      owner.id,
                      e.destUnitId,
                    ) &&
                    (e.destUnitId === unitId ||
                      (unitId === owner.id &&
                        (!e.destUnitId ||
                          /^0+$/.test(e.destUnitId) ||
                          e.destUnitId === owner.id))),
                )
                .map(
                  (e: any) => (e.logLine.timestamp - combat.startTime) / 1000,
                ),
            // T181: the owner's self-saves that are no ledger wall (one set
            // with slow-defensive-response's answers)
            ownerSelfSaveCastSeconds: (owner.spellCastEvents ?? [])
              .filter(
                (e: any) =>
                  e.logLine.event === "SPELL_CAST_SUCCESS" &&
                  e.spellId &&
                  SELF_SAVE_ANSWER_IDS.has(e.spellId),
              )
              .map((e: any) => (e.logLine.timestamp - combat.startTime) / 1000),
            // T502 codex -1 #1: a Stasis release whose replayed spells
            // healed the unit (codex -1b: their own heals, not another of
            // the owner's in the same span — `stasisReplayHealedUnit`)
            ownerStasisReleases: (unitId: string) => {
              const target = (
                Object.values(combat.units ?? {}) as ICombatUnit[]
              ).find((u) => u.id === unitId);
              if (!target) return [];
              return stasisReleasePressesMs(owner)
                .filter((ms) => stasisReplayHealedUnit(owner, ms, target))
                .map((ms) => (ms - combat.startTime) / 1000);
            },
            teamSaves: friends.flatMap((f: ICombatUnit) =>
              (f.spellCastEvents ?? [])
                .filter(
                  (e) =>
                    e.logLine.event === "SPELL_CAST_SUCCESS" &&
                    e.spellId &&
                    isTeamSaveCD(e.spellId),
                )
                .map((e) => ({
                  atS: (e.logLine.timestamp - combat.startTime) / 1000,
                  caster: f.name,
                  self: f.id === owner.id,
                  spellId: String(e.spellId),
                  spell: getEnglishSpellName(String(e.spellId), e.spellName),
                })),
            ),
          },
          // H1: the facts that say what that gate saw (same inputs)
          ownerAct.stateIn,
          // F-H7 / F-H9: every friendly's own ledger (the owner's is the
          // one already computed), for the stated-not-credited saves
          friends.map((f: any) => {
            const unit: ICombatUnit = f;
            let cds: IMajorCooldownInfo[] = [];
            if (f.id === owner.id) cds = ownerCdsWithBaseline;
            else
              try {
                cds = extractMajorCooldowns(f, combat, {
                  withBaselineOnly: true,
                });
              } catch {
                recordProductionFailure("candidateFindings.baselineCooldowns");
                cds = [];
              }
            return {
              unit: { id: f.id, name: f.name },
              cds,
              spentOnControl: (spellId: string, castS: number) =>
                spellId === "132158" &&
                natureSwiftnessSpentOnCyclone(unit, combat, castS),
              // fix 7: Alter Time's return is its own cast id, on no ledger
              returns: ((f.spellCastEvents ?? []) as any[])
                .filter(
                  (e) =>
                    e.spellId === ALTER_TIME_RETURN_ID &&
                    e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
                )
                .map((e) => ({
                  atS: (e.logLine.timestamp - combat.startTime) / 1000,
                  name: "Alter Time (return)",
                })),
              // fact1215 R11 (codex 20-F15-33): this unit's redirect saves
              // — on no ledger — with whom they went to (none = itself).
              // T109 (ruling R43): one on itself is a save only when it
              // takes damage off it (`redirectSavesItsCaster`: Roar of
              // Sacrifice yes, Master's Call's root / snare freedom no)
              redirects: ((f.spellCastEvents ?? []) as any[])
                .filter(
                  (e) =>
                    e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                    ENEMY_REDIRECT_SAVE_IDS.has(e.spellId),
                )
                .map((e) => ({
                  atS: (e.logLine.timestamp - combat.startTime) / 1000,
                  name: getEnglishSpellName(e.spellId, e.spellName),
                  spellId: e.spellId as string,
                  onUnitId:
                    !e.destUnitId || /^0+$/.test(e.destUnitId)
                      ? f.id
                      : (e.destUnitId as string),
                }))
                .filter(
                  (r) =>
                    r.onUnitId !== f.id || redirectSavesItsCaster(r.spellId),
                ),
              // fix 7: the press's own aura (cast or effect id) broken on
              // this unit before that application's REMOVED
              brokenAtS: (spellId: string, castS: number) => {
                const ids = castAndEffectIds(spellId);
                const castMs = combat.startTime + castS * 1000;
                for (const a of (f.auraEvents ?? []) as any[]) {
                  if (!ids.has(a.spellId) || a.logLine.timestamp < castMs)
                    continue;
                  if (a.destUnitId && a.destUnitId !== f.id) continue;
                  const ev = a.logLine.event as string;
                  if (ev === LogEvent.SPELL_AURA_REMOVED) return null;
                  if (
                    ev === LogEvent.SPELL_AURA_BROKEN ||
                    ev === LogEvent.SPELL_AURA_BROKEN_SPELL
                  )
                    return (a.logLine.timestamp - combat.startTime) / 1000;
                }
                return null;
              },
            };
          }),
          // F-H6: the shared affordability predicate, with the timeline's
          // raw mana fallback
          hoardedManaGate(owner, combat, rawStreams),
          // F-MC1: owner ↔ crisis unit within the positional wall's reach at
          // the crisis second; a missing sample is "no" (fails closed)
          (spellId: string, crisisUnitId: string, tSec: number) => {
            const mate = friends.find((f: any) => f.id === crisisUnitId);
            return (
              !!mate &&
              positionalWallReaches(
                spellId,
                owner,
                mate,
                combat.startTime + tSec * 1000,
              )
            );
          },
          // review of F-W6: a Forbearance-gated save under Forbearance is
          // not ready — the [DEATH] "Unused:" gate's predicates. FT F22:
          // nor is Ice Block under Hypothermia (`lockoutDebuffStopsPress`).
          (spellId: string, tSec: number, crisisUnitId: string) => {
            const all = Object.values(combat.units ?? {}) as ICombatUnit[];
            const recipient =
              all.find((u) => u.id === crisisUnitId) ?? (owner as ICombatUnit);
            return lockoutDebuffStopsPress(
              owner,
              spellId,
              recipient,
              all,
              tSec,
              combat.startTime,
            );
          },
          // codex round 6 on F-W6: Touch of Karma needs a living enemy in
          // reach; the kill sequence's predicate
          (spellId: string, tSec: number) =>
            enemyTargetReaches(
              spellId,
              owner,
              enemies,
              combat.startTime + tSec * 1000,
              combat.startInfo?.zoneId,
            ),
          // an Aura Mastery that is the silence / interrupt immunity over
          // this round is no damage save to be accused of holding (ruling
          // R53; assembly review 80-PIPE-170-B156 #2)
          (spellId: string) => isNoWallButtonOf(spellId, owner, combat),
          (spellId, targetId, fromS, toS) => {
            const mate = friends.find((f) => f.id === targetId);
            return (
              mate &&
              saveReachEvidence(owner, mate, spellId, combat, fromS, toS)
            );
          },
          (point) => reviews.responded.push(point),
        ),
      );
    } catch {
      recordProductionFailure("candidateFindings.hoarded");
      /* cd-hoarded not computable → type absent */
    }
  }

  // PAUSED 2027-01-01 (user ruling 37): the registry row is `retired`, so the
  // flag below is false until a value model prices a Mass Dispel.
  // md-cyclone-window (GH #25 MD 特例, user-ruled four-gate criterion
  // 2026-08-21): priest owner only. Every input is a shared predicate —
  // cyclone landings via buildAuraIntervals, chain gap via drResetMsAt (the
  // same walk extractKillAttempts groups stun chains with), pressure via
  // extractKillAttempts(enemies, friends) + friendlyCrisisMomentInWindow,
  // strategic-immunity cooldowns via official spellEffectData. All four
  // gates (and the red-line default-to-silence) live in
  // mdCycloneWindowEvents — see its module header.
  if (
    CANDIDATE_TYPE_FLAGS.mdCycloneWindow &&
    owner.class === CombatUnitClass.Priest
  ) {
    try {
      const cycloneHits = friends.flatMap((f: any) =>
        buildAuraIntervals(f, combat)
          .filter((iv) => iv.spellId === CYCLONE_SPELL_ID)
          .map((iv) => ({ atS: iv.fromS, targetName: f.name as string })),
      );
      const enemyStrategics: IStrategicHolder[] = enemies.flatMap((e: any) => {
        const spellId =
          e.class === CombatUnitClass.Mage
            ? ICE_BLOCK_SPELL_ID
            : e.class === CombatUnitClass.Paladin
              ? DIVINE_SHIELD_SPELL_ID
              : null;
        if (spellId === null) return [];
        // An Ice Cold mage (414658 replaces Ice Block) carries NO immunity to
        // hold Mass Dispel for — not "spent", not "ready": out of the list.
        if (
          spellId === ICE_BLOCK_SPELL_ID &&
          talentReplacementsOf(e).pressedAs.has(ICE_BLOCK_SPELL_ID)
        )
          return [];
        // The holder's own cooldown / charges (Winter's Protection, Glacial
        // Bulwark, Unbreakable Spirit …) and Cold Snap resets — talent impact
        // audit 2026-09-26 (base 240 / 300 called a returned immunity spent).
        const own = unitCooldownOf(e, spellId);
        // GH #159 family 2 (pipeline T365): the shared model must agree too —
        // "down through the window" by `unitCooldownThroughout` (talents,
        // charges, Cold Snap) on top of the holder's own rows below; it can
        // only take a "spent" away (codex 85-tk-L10-T365-1d: the ledger's
        // presses — a name-matched variant, a pre-round row kept over an
        // in-round one — are no proof of their own)
        const entry = unitCooldownEntry(e, combat, spellId);
        const secondsOf = (id: string) =>
          (e.spellCastEvents ?? [])
            .filter(
              (c: any) =>
                c.spellId === id &&
                c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS,
            )
            .map((c: any) => (c.timestamp - combat.startTime) / 1000);
        return [
          {
            unitName: e.name as string,
            unitId: e.id as string,
            spellId,
            castSeconds: (e.spellCastEvents ?? [])
              .filter((c: any) => c.spellId === spellId)
              .map((c: any) => (c.timestamp - combat.startTime) / 1000),
            ...(entry
              ? {
                  downThrough: (from: number, to: number, say: Say) => {
                    const r = unitCooldownThroughout(
                      e,
                      combat,
                      spellId,
                      from,
                      to,
                    );
                    return r && say.down(r);
                  },
                }
              : {}),
            ...(own
              ? { cooldownSeconds: own.cooldownSeconds, charges: own.charges }
              : {}),
            ...(spellId === ICE_BLOCK_SPELL_ID
              ? { resetSeconds: secondsOf(COLD_SNAP_SPELL_ID) }
              : {}),
          },
        ];
      });
      // Enemy attempts on the owner's team — computed lazily, at most once
      // (the probe only runs for chains that survived gates 3–4).
      let enemyAttempts: ReturnType<typeof extractKillAttempts> | null = null;
      out.push(
        ...mdCycloneWindowEvents({
          owner,
          cycloneHits,
          ownerMdCastSeconds: (owner.spellCastEvents ?? [])
            .filter((c: any) => c.spellId === MD_SPELL_ID)
            .map((c: any) => (c.timestamp - combat.startTime) / 1000),
          ownerMdCooldownS: unitCooldownOf(owner as ICombatUnit, MD_SPELL_ID)
            ?.cooldownSeconds,
          enemyStrategics,
          chainGapS: drResetMsAt(combat.startTime) / 1000,
          probes: {
            crisisMomentAt: (from, to) =>
              friendlyCrisisMomentInWindow(friends, combat, from, to),
            // GH #159 family 2 (pipeline T365): the shared model's answer at
            // the instant itself — without the rendered-second slack, which
            // would read a Mass Dispel back 0.4 s into the window as ready
            // at its start (codex 85-tk-L10-T365-1 #3); it can only take a
            // "ready" away (codex -1d #1)
            mdReadyAt: (at, say) => {
              const r = unitCooldownReadiness(
                owner as ICombatUnit,
                combat,
                MD_SPELL_ID,
                at,
                { exact: true },
              );
              return r && say.ready(r);
            },
            enemyAttemptOverlapping: (from, to) => {
              enemyAttempts ??= extractKillAttempts(
                enemies,
                friends,
                combat,
                defensiveState,
              );
              // of the attempts overlapping the span, the one the enemy put
              // the most damage into (round-1 retest idx 68: one Leg Sweep
              // stunned two units and opened two attempts; the first found
              // named the one that took ~100k, not the one that fell to 12 %)
              const a = enemyAttempts
                .filter((k) => k.fromSeconds <= to && k.toSeconds >= from)
                .sort(
                  (x, y) =>
                    y.teamDamageToTarget - x.teamDamageToTarget ||
                    x.fromSeconds - y.fromSeconds,
                )[0];
              return a
                ? `enemy kill attempt on ${a.targetName} at ${toRenderSecond(a.fromSeconds)}s`
                : null;
            },
          },
        }),
      );
    } catch {
      recordProductionFailure("candidateFindings.cycloneWindow");
      /* md-cyclone-window not computable → type absent */
    }
  }

  try {
    const cc = analyzePlayerCCAndTrinket(
      owner,
      enemies,
      combat,
      enemyPets,
      rawStreams?.available ? rawStreams.castFailed : undefined,
    );
    // cc-locked 已退役(GH #14,用户裁定 2026-08-19,v28):机会归一化后转化率
    // 反向(能解时真解了:胜 23.2% vs 负 27.9%,−4.7pp;赢家更常全程不交徽章,
    // 有机会零解控回合 胜 23.4% vs 负 16.2%),出面事件 98.5% 落在两个无证据
    // 档位(available_unused 51% + on_cooldown 47%)。被控事实仍由时间线
    // [CC ON TEAM] 行完整供给模型;其产出函数与测试已于 2026-09-24 删除
    // (旧版本缓存从不被读取,渲染也不调产出函数)。
    out.push(
      ...ownerKickEatenEvents(
        {
          combat,
          owner,
          friends,
          enemies,
          rawStreams,
          defensiveState,
          playableEndMs: playableEndMs(combat, units),
        },
        cc.interruptInstances,
      ),
    );

    // wasted-trinket 已退役(GH #14 B 组复测,用户裁定 2026-08-19,v29):出面
    // 事件 94.9%(胜)/93.9%(负)是治疗解自己身上的控 —— healerInCCAt 对 owner
    // 恒 false 的结构性盲区让「满血时解控」本身成了罪名;按使用次数归一化后
    // 反向(胜 12.0% vs 负 10.4% 被判浪费),触发率持平(12.3/12.5)。徽章按压
    // 事实仍由时间线 [TRINKET] 行与 [CC ON TEAM] trinket 备注完整供给模型;
    // 其产出函数、团队血线辅助函数与测试已于 2026-09-24 删除。将来若要
    // 「徽章被钓」信号,应重新设计成看后果的
    // 版本(中立按压 + 真空期内落硬控/击杀尝试)再接地上线。
    //
    // owner/friends are passed through (2026-08-06, signal-expansion batch 1)
    // so alignedBurstWindows also carries mostPressuredTarget/healerCCed/
    // dangerScore — position-mistake below needs those (see
    // reconstructEnemyCDTimeline's own doc comment).
    const enemyTl = reconstructEnemyCDTimeline(enemies, combat, owner, friends);

    // position-mistake (POSITION-001, 2026-08-06): reuses this same try's
    // ownerCds / alignedBurstWindows / ownerCCSummary — the identical wiring
    // deepDive.ts's positioning pack uses. computeOwnerPositionEvents itself
    // enforces the three-state rule (silently [] with no advanced position
    // data), so no extra gate is needed here.
    out.push(
      ...positionMistakeEvents(
        computeOwnerPositionEvents({
          owner,
          enemies,
          combat,
          burstWindows: enemyTl.alignedBurstWindows,
          defensiveState,
          ownerCooldowns: ownerCds,
          ownerCCSummary: cc,
          isHealer: isHealerSpec(owner.spec),
          ownerIsMelee: isMeleeSpec(owner.spec),
          friends,
          // the prompt's own spikes: one burst target for the line and the
          // menu (sync-burst F-L2 / position X-L2)
          spikeWindows: dmgSpikeWindowsOf(
            computePressureWindows(friends, combat),
          ),
        }),
        owner,
        rawStreams?.available
          ? (fromS: number, toS: number) => {
              const refused = refusedNeverWentOut(
                owner,
                rawStreams.castFailed,
                combat.startTime,
                fromS,
                toS,
              );
              const groups = new Map<string, CastFailedEvent[]>();
              for (const f of refused) {
                const why = refusalReasonWords(f.reason, f.obscuredBy);
                groups.set(why, [...(groups.get(why) ?? []), f]);
              }
              // offsets from the row's facts.t (the floored start), as the
              // legend says; the span's own bounds still pick the presses
              // (codex 40-FT-83: a stay from 87.9 printed +0.3s for 88.2)
              return [...groups]
                .map(
                  ([why, list]) =>
                    `${joinPressesWithOffsets(list, toRenderSecond(fromS))} (${why})`,
                )
                .join("; ");
            }
          : undefined,
      ),
    );

    // cc-avoidable (DEFENSIVE-001, 2026-08-07): healer-owner rounds only —
    // same gate healing-gap uses below; a DPS owner eating CC is normal
    // play, this candidate specifically coaches a healer's self-preservation
    // kit. Reuses this same try's `cc.ccInstances` (no re-fetch).
    if (isHealerSpec(owner.spec)) {
      const avoidableWithAt = ccAvoidanceReader(
        owner,
        enemies,
        enemyPets,
        cannotCastSrcIds,
        combat,
      );
      out.push(
        ...ccAvoidableEvents(
          cc.ccInstances,
          owner,
          (inst) => avoidableWithAt(inst).couldReactWith,
          (inst) =>
            wasCcHardCastAt(
              enemies,
              enemyPets,
              inst,
              combat.startTime,
              owner.id,
            ),
        ),
      );
    }
  } catch {
    recordProductionFailure("candidateFindings.ownerControl");
    /* owner CC summary not computable → all three types (kick-eaten /
       position-mistake / cc-avoidable) absent */
  }

  // cc-held (COOLDOWN-001): demoted 2026-08-29 (GH #50 (d)); its mapper was
  // deleted 2026-11-11 (GH #150 D1) — the registry row carries the numbers.

  // healing-gap (HEAL-001, 2026-08-06): healer-owner rounds only — mirrors
  // the "DPS owner only" gate dpsOwnerEvents uses on the other side.
  if (isHealerSpec(owner.spec)) {
    try {
      out.push(
        ...healingGapEvents(
          detectHealingGaps(owner, friends, enemies, combat, {
            playableEndMs: playableEndMs(combat, units),
            ...(rawStreams ? { rawStreams } : {}),
          }),
          owner,
        ),
      );
    } catch {
      recordProductionFailure("candidateFindings.healingGap");
      /* healing-gap analysis not computable → type absent */
    }
  }

  // crisis-no-response: same predicate as the eval behavior-prior scan
  // (crisisDecisionPoints) and same lookup as the gate, keyed by role (spec
  // §1d, GH #59). Healer and DPS owners each get their own role-tagged
  // decision points and reference lookup.
  if (isHealerSpec(owner.spec)) {
    try {
      const bracket: string = combat?.startInfo?.bracket ?? "";
      out.push(
        ...crisisNoResponseEvents(
          crisisDecisionPoints(owner, combat, "healer"),
          owner,
          bracket,
          {
            lookup: (dmg2s) => lookupBehaviorPrior(bracket, "healer", dmg2s),
            majorWalls: majorWallsOnFor(combat, defensiveState)(owner),
            // the crisis unit's own doses (the owner's), its side's before
            // its first (`dampeningReadersAt`, codex 60-POSTHOC-04d)
            dampeningAt: (tMs) =>
              computeDampening(
                tMs,
                bracket,
                dampeningReadersAt(owner, friends, tMs),
                [...friends, ...enemies],
              ),
          },
        ),
      );
    } catch {
      recordProductionFailure("candidateFindings.healerCrisis");
      /* decision points not computable → type absent */
    }
  } else {
    // DPS side of the same signal (spec §1d): until the DPS behavior-prior
    // scan lands, behaviorPriorGenerated.json carries no `|dps|` cells, so
    // lookupBehaviorPrior always returns null here and crisisNoResponseEvents
    // emits nothing — byte-identical product output until that data exists.
    try {
      const bracket: string = combat?.startInfo?.bracket ?? "";
      out.push(
        ...crisisNoResponseEvents(
          crisisDecisionPoints(owner, combat, "dps"),
          owner,
          bracket,
          {
            lookup: (dmg2s) => lookupBehaviorPrior(bracket, "dps", dmg2s),
            // the crisis unit's own doses (the owner's), its side's before
            // its first (`dampeningReadersAt`, codex 60-POSTHOC-04d)
            dampeningAt: (tMs) =>
              computeDampening(
                tMs,
                bracket,
                dampeningReadersAt(owner, friends, tMs),
                [...friends, ...enemies],
              ),
          },
        ),
      );
    } catch {
      recordProductionFailure("candidateFindings.dpsCrisis");
      /* decision points not computable → type absent */
    }
  }

  // slow-defensive-response (DEFENSIVE-003, rewritten 2026-09-01, GH #60
  // phase 2): decision-point shaped — every bounded enemy burst window of the
  // round, feasible for the PRESSURED friendly, triaged on that friendly's HP
  // (or a death), unanswered within 8 s. The predicate is the engine's; this
  // call site only supplies the reference lookup.
  //
  // Healer-owner rounds only, KEPT deliberately though its old justification
  // is gone: the retired thresholds were calibrated on 898 healer-owner rounds
  // and this engine's are calibrated on the whole 18k-match archive regardless
  // of owner, so nothing about the numbers demands the gate any more. What
  // does is scope: this is an in-place upgrade of an existing healer-only
  // type, and handing DPS owners a brand new candidate class is a product
  // change with no measurement behind it. Lifting the gate is a separate,
  // measurable step (BACKLOG #38).
  if (isHealerSpec(owner.spec)) {
    try {
      const bracket: string = combat?.startInfo?.bracket ?? "";
      const burstPoints = burstWindowDecisionPoints(combat, {
        friendlyReaction: owner.reaction,
      });
      reviews.burst = burstPoints;
      out.push(
        ...burstWindowResponseEvents(
          burstPoints,
          owner,
          {
            lookup: (leadCdSpellId) =>
              lookupBurstWindowPrior(bracket, leadCdSpellId),
          },
          undefined,
          rawStreams
            ? {
                rawStreams,
                ownerId: owner.id,
                presser: owner,
                // the owner's ally-reaching save tools (S1) — what an attempt
                // to answer is read against: the response set (fact9 D17,
                // codex 20-F24-08 #1: a rejected Tranquility is still an
                // attempt), help-another as cd-hoarded's teammate side
                tools: ownerCds
                  .filter(
                    (cd: IMajorCooldownInfo) =>
                      isDefensiveCdResponse(cd) && cdCanHelpAnotherUnit(cd),
                  )
                  // ruling C1's "ready at the press", cd-hoarded's reading
                  // (the rendered-second slack taken off)
                  .map((cd: IMajorCooldownInfo) => ({
                    spellId: cd.spellId,
                    casts: cd.casts,
                    readyAt: (s, target, row) =>
                      STANDING.ready(
                        cdReadiness(cd, s, { target, row, exact: true }),
                      ),
                  })),
                // #29's gcd-locked exclusion input, as cd-hoarded passes it
                // (presses only, `ownerPressEvents` — agy 40-FT-93)
                ownCastSuccessSeconds: ownerPressEvents(owner as any).map(
                  (e: any) => (e.logLine.timestamp - combat.startTime) / 1000,
                ),
              }
            : undefined,
        ),
      );
    } catch {
      recordProductionFailure("candidateFindings.slowDefensive");
      /* slow-defensive-response not computable → type absent */
    }
  }

  return out;
}

/**
 * The owner's cooldowns `external-unused` may name at a teammate's death:
 * the ally-castable defensives, less an Aura Mastery that is no wall in the
 * owner's hand this round — the silence / interrupt immunity would have
 * reduced nothing (`isNoWallButtonOf`, ruling R53; batch review
 * 80-PIPE-170d-B156 note 1).
 */
export function externalsInHandOf<T extends { spellId: string }>(
  cds: readonly T[],
  owner: Parameters<typeof isNoWallButtonOf>[1],
  round: { startTime: number; endTime: number },
): T[] {
  return cds.filter(
    (cd) =>
      isAllyCastableDefensive(cd.spellId) &&
      !isNoWallButtonOf(cd.spellId, owner, round),
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the legacy parse objects (combat, units)
type LegacyParse = any;

/**
 * What `givableExternalsAtDeath` is asked for one (teammate, victim, death):
 * the teammate's externals in hand and every cover of its free gap, read off
 * the round. One builder for the `external-unused` row (the recorder as
 * `owner`, `extractDeathSetups`) and the desktop death recap's "could have
 * given" (each living teammate as `owner`; pipeline T460, GH #255 M2), which
 * passes the round's `rawStreams` once the report has loaded them.
 */
export function externalUnusedInputOf(p: {
  combat: LegacyParse;
  units: LegacyParse[];
  /** the round's start, epoch ms */
  start: number;
  /** the victim's opponents (players) */
  enemies: LegacyParse[];
  owner: LegacyParse;
  victim: LegacyParse;
  /** seconds from `start` */
  deathT: number;
  /** the owner's cooldown ledger (`extractMajorCooldowns`) */
  ownerCds: IMajorCooldownInfo[];
  /** the owner's CC instances, read when the cannot-cast reading throws */
  ownerCcInstances: () => Array<{ atSeconds: number; durationSeconds: number }>;
  rawStreams?: RawStreams;
  /** how far back from the death the cost and reach readings go; the gate's
   * window unless the caller lists earlier seconds (the press-opportunity
   * list). A wider one changes nothing the gate reads: it clips to its own. */
  windowS?: number;
}): IExternalUnusedInput {
  const { combat, units, start, enemies, owner, victim, deathT, ownerCds } = p;
  const windowS = p.windowS ?? EXTERNAL_FREE_WINDOW_S;
  const { rawStreams } = p;
  return {
    deathT,
    victim: { id: victim.id, name: victim.name },
    owner: { id: owner.id, name: owner.name },
    ownerExternals: externalsInHandOf(ownerCds, owner, combat),
    reachEvidence: (spellId) =>
      saveReachEvidence(
        owner,
        victim,
        spellId,
        combat,
        Math.max(0, deathT - EXTERNAL_FREE_WINDOW_S),
        deathT,
      ),
    // work order 2026-10-14d Part 2 (preview): the owner's
    // cannot-cast time for the externals they hold — the shared
    // reading (silences, kick lockouts, own flight too), not their
    // CC instances alone
    ownerCC: (() => {
      const ids = ownerCds
        .filter((cd) => isAllyCastableDefensive(cd.spellId))
        .map((cd) => String(cd.spellId));
      try {
        return cannotCastIntervalsForSpells(
          owner,
          enemySourceIds(enemies, units),
          ids,
          units,
        ).map((iv) => ({
          atSeconds: (iv.from - start) / 1000,
          durationSeconds: (iv.to - iv.from) / 1000,
        }));
      } catch {
        recordProductionFailure("candidateFindings.externalBlocks");
        return p.ownerCcInstances();
      }
    })(),
    // T147: asked as a press of THIS external — a stun the game
    // lets it through is not time the owner could not give it
    ownerBlockedFor: (spellId, say) =>
      pressBlockedIntervalsForSpells(
        owner,
        enemySourceIds(enemies, units),
        [spellId],
        units,
        false,
        { say },
      ).map((iv) => ({
        atSeconds: (iv.from - start) / 1000,
        durationSeconds: (iv.to - iv.from) / 1000,
      })),
    ownerAliveAt: (t, say = STANDING) =>
      say.ready(
        aliveReading(
          !(owner.deathRecords ?? []).some(
            (dr: any) => (dr.timestamp - start) / 1000 <= t,
          ),
          owner,
          start + t * 1000,
        ),
      ),
    // fact3 D12 (20e0f243 5:57): the mana the external costs, and
    // the presses the game refused — a Guardian Spirit pressed 8×
    // and refused for mana, then while frozen, was no held one
    unaffordable: (spellId: string) =>
      unaffordableIntervals(
        owner,
        spellId,
        start + Math.max(0, deathT - windowS) * 1000,
        start + deathT * 1000,
        rawStreams?.available ? { rawStreams, matchStartMs: start } : undefined,
        combat,
        "accusation",
      ).map((iv) => ({
        atSeconds: (iv.from - start) / 1000,
        durationSeconds: (iv.to - iv.from) / 1000,
      })),
    attempted: (spellId: string, fromS: number, toS: number) =>
      !!rawStreams?.available &&
      castFailedInWindow(rawStreams, owner.id, fromS, toS, Number(spellId))
        .length > 0,
    pressable: (spellId: string) =>
      !lockoutDebuffStopsPressAtDeath(
        owner,
        spellId,
        victim,
        units,
        deathT,
        start,
      ) &&
      saveCoversPressureOn(spellId, victim, start + deathT * 1000, {
        sides: buildRosterSides(units),
        recordsAttackSpell: documentRecordsAttackSpell(units),
      }),
    // W1f / T171: where the external could not reach the victim
    // — a zone external by its radius around the owner, a
    // targeted one by its cast reach — is time the owner was not
    // free to give it; no reach ⇒ reachable throughout
    outOfReach: (spellId, say = STANDING) => {
      const reach = externalReachYd(owner, spellId);
      if (reach === null) return [];
      return externalOutOfReachSpans(
        deathT,
        reach,
        (t) => {
          const ms = start + t * 1000;
          const a = getUnitPositionAtTime(owner, ms, 2000);
          const b = getUnitPositionAtTime(victim, ms, 2000);
          const d = a && b ? distanceBetween(a, b) : null;
          const within = d === null || d <= reach;
          // the stack has the last word where it is asked, line of sight too
          const can = say.ready(
            reachReading(within, owner, spellId, victim.id, ms),
          );
          return can === within ? d : can ? null : Infinity;
        },
        windowS,
      );
    },
  };
}

/**
 * The gate's restrictions on one external over the press-opportunity window
 * (`EXTERNAL_PRESS_WINDOW_S`): `externalUnusedInputOf` asked for the wider
 * window, read by `externalCoversBeforeDeath` — the gate's own readings, so
 * the list and the candidate cannot disagree about a restriction. Reach:
 * where the samples had no position, and all of the window when the
 * external has no reach on record, the list says it was not read.
 */
export function externalPressWindowOf(
  p: Parameters<typeof externalUnusedInputOf>[0],
  spellId: string,
): ExternalStretch["wide"] {
  const { owner, victim, deathT, start } = p;
  const wide = externalUnusedInputOf({ ...p, windowS: EXTERNAL_PRESS_WINDOW_S });
  const cd = wide.ownerExternals.find((c) => c.spellId === spellId);
  if (!cd) return undefined;
  const fromS = Math.max(0, deathT - EXTERNAL_PRESS_WINDOW_S);
  const reachYd = externalReachYd(owner, spellId);
  return {
    ownerId: owner.id,
    victimId: victim.id,
    fromS,
    covers: externalCoversBeforeDeath(
      wide,
      cd,
      fromS,
      dropsUnknown() ? MAYBE : STANDING,
    ),
    ...(dropsUnknown() && {
      coversElse: externalCoversBeforeDeath(wide, cd, fromS, PROVEN),
    }),
    reachYd,
    reachNotRead:
      reachYd === null
        ? [{ fromS, toS: deathT }]
        : externalReachNotReadSpans(
            deathT,
            (t) => {
              const ms = start + t * 1000;
              const a = getUnitPositionAtTime(owner, ms, 2000);
              const b = getUnitPositionAtTime(victim, ms, 2000);
              return a && b ? distanceBetween(a, b) : null;
            },
            EXTERNAL_PRESS_WINDOW_S,
          ).map((n) => ({
            fromS: n.atSeconds,
            toS: n.atSeconds + n.durationSeconds,
          })),
  };
}

/** R220: the named control and every overlapping blocker must admit the
 * button at the same instant its cooldown and resources permit a press.
 * Each of the healer's cooldown buttons the named control lets through
 * (`controlLetsPress`, on the healer itself), with its longest run of
 * 100 ms samples inside [fromS, min(toS, the healer's own death)) at which
 * it was off cooldown (`cdReadiness`), not stopped by anything on the
 * healer (`pressBlockedIntervalsForSpells`, the death readers' reading),
 * affordable (`unaffordableIntervals`) and not held by a lockout debuff
 * (`lockoutDebuffStopsPress`, recipient = the healer). Buttons never ready
 * are left out. T639 sampled readiness every 100 ms within the named
 * control; `longestReadyS` = samples in the run × 0.1 s. */
export function readyDuringHealerControlRuns(
  healer: ICombatUnit,
  combat: AtomicArenaCombat,
  units: ICombatUnit[],
  ids: Set<string>,
  ccId: string,
  fromS: number,
  toS: number,
  rawStreams?: RawStreams,
): Array<{ name: string; longestReadyS: number; button?: AccusedButton }> {
  const until = Math.min(toS, (firstDeathMs(healer) - combat.startTime) / 1000);
  if (until <= fromS) return [];
  const runs = new Map<string, { longest: number; button?: AccusedButton }>();
  const start = combat.startTime;
  const { pvpTalentIds } = playerTalentIdSets(healer);
  for (const cd of unitCooldownLedger(healer, combat)) {
    const id = kitSpellIdOf(cd, healer);
    if (
      cd.isProcOnly ||
      !controlLetsPress({ spellId: ccId, lockout: false }, id, {
        pvpTalentIds,
        onSelf: true,
        lifeSavingCounts: true,
      })
    )
      continue;
    const blockedBy = (say: Say) =>
      pressBlockedIntervalsForSpells(healer, ids, [id], units, true, {
        hardCcPerSpell: true,
        lifeSavingCounts: true,
        say,
      });
    const unpaid = unaffordableIntervals(
      healer,
      id,
      start + fromS * 1000,
      start + until * 1000,
      rawStreams?.available ? { rawStreams, matchStartMs: start } : undefined,
      combat,
    );
    const longestRun = (say: Say) => {
      const blocked = blockedBy(say);
      let run = 0;
      let longest = 0;
      for (
        let ms = Math.round(start + fromS * 1000);
        ms < start + until * 1000;
        ms += 100
      ) {
        const t = (ms - start) / 1000;
        const ready =
        // the ledger as it stood before the sample: a press later in the
        // same rendered second spends nothing yet (codex 85-tk-L22-T660-2
        // #1, 1215 9917e72c r1: Emerald Communion cast at 39.639 s read the
        // 39.596 s sample as spent)
        say.ready(cdReadiness(cd, t, { before: true, exact: true })) &&
        !blocked.some((iv) => iv.from <= ms && ms < iv.to) &&
        !unpaid.some((iv) => iv.from <= ms && ms < iv.to) &&
        !lockoutDebuffStopsPress(healer, id, healer, units, t, start);
      run = ready ? run + 1 : 0;
      longest = Math.max(longest, run);
      }
      return longest;
    };
    const longest = longestRun(STANDING);
    if (longest === 0) continue;
    const name = kitSpellNameOf(cd, healer);
    const before = runs.get(name);
    // two rows of one name print once: either shown is enough
    const button =
      stackOn() && !before?.button?.proven
        ? {
            holderId: healer.id,
            spellId: id,
            name,
            atS: fromS,
            proven: longestRun(PROVEN) > 0,
          }
        : before?.button;
    runs.set(name, {
      longest: Math.max(before?.longest ?? 0, longest / 10),
      ...(button && { button }),
    });
  }
  return [...runs].map(([name, { longest, button }]) => ({
    name,
    longestReadyS: longest,
    ...(button && { button }),
  }));
}

/** R220 `facts.readyDuringControl`: the buttons ready at some sampled
 * instant of the named control (`readyDuringHealerControlRuns`). A throw
 * costs the field, never the healer-locked row (review 85-opus-T660-1
 * P3-5, `externalUnusedInputOf`'s guard). */
function readyDuringHealerControl(
  ...args: Parameters<typeof readyDuringHealerControlRuns>
): ReturnType<typeof readyDuringHealerControlRuns> {
  try {
    return readyDuringHealerControlRuns(...args);
  } catch {
    recordProductionFailure("candidateFindings.readyDuringControl");
    return [];
  }
}

/** death-setup integration: assemble parts for each friendly death (summaries
 * are computed lazily, once per victim). */
function extractDeathSetups(
  combat: any,
  units: any[],
  start: number,
  ownerId: string | undefined,
  rawStreams: RawStreams | undefined,
  defensiveState: DefensiveState,
  onExternalStretch?: (stretch: ExternalStretch) => void,
): CandidateEvent[] {
  const out: CandidateEvent[] = [];
  const players = units.filter((u) => u.info);
  const friends = players.filter(
    (u) => u.reaction === CombatUnitReaction.Friendly,
  );
  const enemies = players.filter(
    (u) => u.reaction !== CombatUnitReaction.Friendly,
  );
  if (friends.length === 0 || enemies.length === 0) return out;
  const enemyIds = new Set(enemies.map((e) => e.id));
  const enemyPets = units.filter((u) => u.ownerId && enemyIds.has(u.ownerId));
  const healer = friends.find((u) => isHealerSpec(u.spec));
  const ownerUnit = ownerId ? friends.find((f) => f.id === ownerId) : undefined;

  const ccMemo = new Map<
    string,
    ReturnType<typeof analyzePlayerCCAndTrinket>
  >();
  const ccOf = (u: any) => {
    let v = ccMemo.get(u.id);
    if (!v) {
      v = analyzePlayerCCAndTrinket(
        u,
        enemies,
        combat,
        enemyPets,
        rawStreams?.available ? rawStreams.castFailed : undefined,
      );
      ccMemo.set(u.id, v);
    }
    return v;
  };
  // The timing audit needs the enemy cooldown timeline (computed once per
  // match). The casts from extractMajorCooldowns carry no timingLabel of their
  // own — they must go through annotateDefensiveTimings before an Early
  // verdict exists (agy review #1: skip the annotation and defensive-early
  // never fires in production).
  let enemyTl: ReturnType<typeof reconstructEnemyCDTimeline> | null = null;
  const cdMemo = new Map<string, IMajorCooldownInfo[]>();
  const cdsOf = (u: any) => {
    let v = cdMemo.get(u.id);
    if (!v) {
      enemyTl = enemyTl ?? reconstructEnemyCDTimeline(enemies, combat);
      v = annotateDefensiveTimings(
        extractMajorCooldowns(u, combat),
        u,
        combat,
        enemyTl,
      );
      cdMemo.set(u.id, v);
    }
    return v;
  };

  for (const u of friends) {
    for (const d of (u.deathRecords ?? []) as any[]) {
      const deathT = ((d.timestamp ?? 0) - start) / 1000;
      const parts: DeathSetupParts = {
        deathT,
        victim: { id: u.id, name: u.name },
        victimHitDuring: (cc) => mateHitDuringCc(u, start, cc),
      };
      // Each summary is independently fault-tolerant: when a synthetic fixture
      // lacks startInfo or an event array, only that one part goes missing and
      // the other precursor verdicts still stand (second layer on top of the
      // menu-wide try/catch).
      if (healer && healer.id !== u.id) {
        try {
          const healerSummary = ccOf(healer);
          parts.healerCC = {
            healerName: healer.name,
            readyDuringControl: (ccId, fromS, toS) =>
              readyDuringHealerControl(
                healer,
                combat,
                units,
                enemySourceIds(enemies, units),
                ccId,
                fromS,
                toS,
                rawStreams,
              ),
            ccInstances: healerSummary.ccInstances,
            // triage G5: the lock chain / free time facts (death.ts)
            cannotCast: toldOf((say) =>
              healerLockIntervals(
              healer,
              namedCannotCastIntervals(
                healer,
                enemySourceIds(enemies, units),
                units,
              ),
              combat,
              say,
            )),
            roots: healerSummary.rootInstances,
            matchStartMs: start,
            // T129: the cut the CC instances and roots carry
            roundEndMs: roundEndOf(combat),
            // advice repair 02 (C4): what the healer completed between two
            // cannot-cast runs; a Stasis release's replays are no casts of
            // that moment
            healerCasts: deathSetupHealerCasts(healer),
          };
        } catch {
          recordProductionFailure("candidateFindings.healerControl");
          /* same as above */
        }
      }
      out.push(...deathSetupEvents(parts));
      // death-unused-defensive 已退役(GH #58,用户裁定 2026-08-29,v38):
      // 它的指控「你死时减伤是好的却没按」在语料里是高手多数时候也不做的事
      // (自由态前 10% 治疗按个人减伤仅 19–36%),54% 的出面列的还是宁静/
      // 神圣赞美诗这类非个人减伤;真正有分段梯度的错误是「危机 3 秒无应对」,
      // 由 crisis-no-response(不以死亡为锚、承伤 ≥10%、结果参照)接替。
      // 死亡时哪些减伤可用的事实仍由时间线 [DEATH] 行的 (Unused: …) 供给模型;
      // 其产出函数与测试已于 2026-09-24 删除(旧版本缓存从不被读取,渲染
      // 也不调产出函数)。
      void rawStreams; // was threaded only to the retired producer
      if (ownerUnit && ownerUnit.id !== u.id) {
        try {
          const asked = {
            combat,
            units,
            start,
            enemies,
            owner: ownerUnit,
            victim: u,
            deathT,
            ownerCds: cdsOf(ownerUnit),
            ownerCcInstances: () => ccOf(ownerUnit).ccInstances,
            rawStreams,
          };
          out.push(
            ...externalUnusedEvents(
              externalUnusedInputOf(asked),
              onExternalStretch &&
                ((stretch) => {
                  // the wider reading is evidence beside the event: when it
                  // cannot be taken the event stands without it
                  let wide: ExternalStretch["wide"];
                  try {
                    wide = externalPressWindowOf(asked, stretch.spellId);
                  } catch {
                    recordProductionFailure("candidateFindings.externalWide");
                    wide = undefined;
                  }
                  onExternalStretch(wide ? { ...stretch, wide } : stretch);
                }),
            ),
          );
        } catch {
          recordProductionFailure("candidateFindings.externalUnused");
          /* owner summary not computable → this type is absent */
        }
      }
    }
  }

  // --- questionable-external (17a): an external handed out in a
  // no-pressure window (the sixth tier, "Unnecessary", from
  // annotateDefensiveTimings). Unlike the above, this is not tied to a death —
  // every friendly external cast is checked, reusing the same cdsOf (annotate
  // already ran; don't recompute).
  // nearestBurstGapS is computed by annotateDefensiveTimings and stored on the
  // cast — that code already holds enemyCDTimeline.alignedBurstWindows, so we
  // just read it here rather than re-deriving the window geometry
  // (single-source predicate).
  for (const u of friends) {
    try {
      out.push(
        ...questionableExternalEvents(cdsOf(u), u, combat, defensiveState),
      );
    } catch {
      recordProductionFailure("candidateFindings.questionableExternal");
      /* same as above */
    }
  }

  return out;
}

// WASTED_DR_LEVELS({"25%","Immune"})随 dr-clipped-cc 退役删除(GH #17,
// 2026-08-20,用户裁定):"25%" 档 12.0 已从游戏移除(见 drAnalysis.ts 头注),
// "Immune" 按同文件 :325 的契约「outgoing 路径永远收不到」—— 实测两轮
// (12.1 前 21+4 条 / 12.1 DPS-owner 34 条,抽样 12/12)出面事件全是带真实
// 时长的 Immune 标注,即链窗模型与服务器窗口错位的解析伪影。谓词定义域 =
// {死档位, 伪影档} → 类型无合法定义域。

function dpsOwnerEvents(
  combat: any,
  owner: any,
  units: any[],
  defensiveState: DefensiveState,
): CandidateEvent[] {
  const out: CandidateEvent[] = [];
  const players = units.filter((u) => u.info);
  const friends = players.filter((u) => u.reaction === owner.reaction);
  const enemies = players.filter((u) => u.reaction !== owner.reaction);
  if (enemies.length === 0) return out;
  const allies = friends.filter((u) => u.id !== owner.id);

  const ledger = analyzeBurstLedger(
    owner,
    allies,
    enemies,
    combat,
    defensiveState,
  );

  // unconverted-burst: RETIRED from the menu 2026-08-19 (user ruling: C —
  // superseded). Measured grounds (GH #16/#17): 92.1% incidence (the noisiest
  // type after off-target), discrimination +4.1pp; every offensive-CD cast
  // counted as a "burst" with NO damage floor (18.5% of accusations carried
  // <0.2M dominant-target damage — a single Soul Immolation self-buff cast
  // qualified), and the CONVERTED_HP_DROP_PT=20 line sits at the flattest
  // part of the drop→death curve (see the #16 grounding report). What this
  // type wanted to say — "you swung and it did not convert" — is exactly the
  // [KILL ATTEMPTS] block's per-attempt outcome ("FAILED: not enough damage"
  // and friends), which is team-level, tier-aware, and attribution-backed.
  // Retirement follows the off-target-in-window shape one commit earlier:
  // assembly unplugged here; `isBurstConverted`/`CONVERTED_HP_DROP_PT` stay
  // in dpsMetrics (burstConversionRate + desktop keyMoments still consume
  // them), and deepDive/findingDisplay keep their branches so pre-retirement
  // cached findings still render.

  // burst-into-immunity 退役(GH #17,用户裁定 2026-08-20,v32;照 #14 系列
  // 先例摘发射)。区间伪影修复(buildFilteredAuraIntervals 双防伪规则)后
  // 样本已干净(overlap 全部 ≤ 真实免疫时长),但按爆发归一化的机会口径
  // 判别力持平:打进免疫率 胜 7.1%(44/618) vs 负 6.8%(35/511),n=492
  // DPS-recorder 回合 —— #13 下架时的同款形状;历史盲评 4.70/5 的 rubric
  // 明确不查事实,不构成留用依据。免疫事实仍由 [KILL ATTEMPTS] 失败归因
  // (mitigationVerdicts)与减伤表路径供给;legend/findingDisplay/deepDive
  // 分支保留(缓存 findings 仍要能渲染)。

  // burst-into-mitigation (OFFENSIVE-002): the dominant target had a major
  // non-immune mitigation cooldown running AND a softer target existed at the
  // same instant — see BURST_INTO_MITIGATION_MIN_PCT's doc comment for the
  // full predicate and corpus rates.
  {
    type BurstEntry = (typeof ledger)[number];
    type DominantTarget = NonNullable<BurstEntry["dominantTarget"]>;
    const mitCandidates: Array<{
      b: BurstEntry;
      t: DominantTarget;
      mitSpell: string;
      mitPct: number;
      betterTargetName: string;
      /** the walls "softer" rests on */
      premises: () => AccusedButton[];
      /** The covering wall itself (GH #91 attaches the during-external fact to it). */
      hitDef: DominantTarget["defensivesHit"][number];
    }> = [];
    // GH #96 D6 decision trace: every burst in the ledger is an opportunity.
    const bimTracing = isDecisionTraceActive();
    const bimTrace = new Map<BurstEntry, DecisionRecord>();
    /** The burst's damage on its target while the wall was up, by school:
     * the ledger's own population (`burstDamageBySchoolOn` — pets merged,
     * shield-eaten rows in), cut to the stretch of the burst the wall
     * covered. A pet's physical burst into Evasion with Bait and Switch met
     * its 20, and damage after the wall fell met nothing (codex review
     * 85-tk-C-T27-2 #1 / #2). */
    const recordsAttackSpell = documentRecordsAttackSpell(units);
    const burstDamageBySchool = (
      b: BurstEntry,
      targetId: string,
      wall: { startOffsetMs?: number; endOffsetMs?: number },
    ): Record<string, number> => {
      const burstFromMs = combat.startTime + b.fromSeconds * 1000;
      // the ledger's own end for its damage (a trailing last tick, T248)
      const burstToMs = combat.startTime + burstDamageEndSeconds(b) * 1000;
      return burstDamageBySchoolOn(
        owner,
        targetId,
        burstFromMs + Math.max(0, wall.startOffsetMs ?? 0),
        wall.endOffsetMs === undefined
          ? burstToMs
          : Math.min(burstToMs, burstFromMs + wall.endOffsetMs),
        recordsAttackSpell,
      );
    };
    const bimOpp = (b: BurstEntry) =>
      `burst-into-mitigation:${owner.id}:${Math.round(b.fromSeconds)}`;
    for (const b of ledger) {
      const t = b.dominantTarget;
      if (!t) {
        if (bimTracing)
          bimTrace.set(b, {
            type: "burst-into-mitigation",
            opportunityId: bimOpp(b),
            ownerId: owner.id,
            verdict: "ineligible",
            reason: "no-dominant-target",
            facts: { fromSeconds: b.fromSeconds },
            candidateIds: [],
          });
        continue;
      }
      // Priced on the unit that CARRIES the aura: a Flameshaper's Obsidian
      // Scales is 30 % on the Evoker and 15 % on the ally it was cast on, and
      // the ally's copy sat exactly on this door until 2026-09-12.
      // A school-limited immunity (Cloak / BoP / Spellwarding) is no longer
      // `isImmunity` (ruling F-BI-full) but is not a mitigation wall either:
      // it stays out of this accusation, exactly as before.
      const wallContext = (d: (typeof t.defensivesHit)[number]) => ({
        carrierIsCaster: !d.appliedByOther,
        caster:
          players.find((u) => u.id === d.casterId) ??
          players.find((u) => u.name === d.casterName),
        atMs:
          d.startOffsetMs === undefined
            ? undefined
            : combat.startTime + b.fromSeconds * 1000 + d.startOffsetMs,
        application: { sourceId: d.casterId, targetId: t.unitId },
      });
      const hits = t.defensivesHit
        .filter(
          (d) => !d.isImmunity && !SCHOOL_LIMITED_IMMUNITY_IDS.has(d.spellId),
        )
        .map((d) => {
          // GH #96 M3a: priced through the component resolver (door = the
          // strongest component's lower bound; immunity components included,
          // exactly as the table read did — `isImmunity` above is the
          // ledger's own exclusion).
          const ctx = wallContext(d);
          // a wall matched through its own aura id prices as its table row
          // (fact2 C10: Greater Invisibility 110959 → 110960, Blur, Fortifying
          // Brew — dropped here by an undefined lookup, not by a decision)
          const key = wallTableIdOfAura(d.spellId);
          const res = resolveMitigation(key, ctx);
          // a row split by school (Evasion with Bait and Switch: physical
          // 20, magic 32) is the component the burst's own damage met — a
          // physical burst met 20, not 32 (codex review of batch B7, T27
          // attempt 2); a one-component row reads the door as before
          const met =
            res && res.components.length > 1
              ? componentForDamage(res, burstDamageBySchool(b, t.unitId, d))
              : undefined;
          return {
            d,
            res,
            // GH #114: the same helper prices the [ENEMY DEF] line
            // a split row whose wall met none of the burst's damage (all of
            // it landed after the wall fell) is no door at all — not the
            // row's strongest component (codex review 85-tk-C-T27-2b #2)
            pct:
              res && res.components.length > 1
                ? (met?.pctMin ?? 0)
                : (wallDoorPct(key, ctx) ?? 0),
          };
        })
        .filter(
          ({ res, pct }) =>
            !!res && !res.positional && pct >= BURST_INTO_MITIGATION_MIN_PCT,
        )
        .sort((a, c) => c.pct - a.pct);
      const spanS = b.toSeconds - b.fromSeconds;
      const covered = hits.filter(
        ({ d }) =>
          spanS > 0 &&
          d.overlapSeconds / spanS >= BURST_INTO_MITIGATION_MIN_COVERAGE,
      );
      // USER RULING 2026-09-26 ("不算"): a wall the target pressed AFTER the
      // burst opened is its reaction, not something the owner opened into —
      // only a wall already up at the opening is accused. 605-file slice at
      // c5af5985: 44 candidates, 7 before-open, 37 pressed after (1c12:
      // Barkskin 1.24 s after Bestial Wrath, 80 % coverage). Fixtures with no
      // offset keep the pre-ruling behaviour.
      // the ledger line's own predicate on the raw offset (codex review of
      // batch 12: the rounded 0.0 of a wall pressed 30 ms late was "up")
      const upAtOpen = covered.filter(({ d }) => wallUpAtOpen(d) !== false);
      const hit = upAtOpen[0];
      const bimFacts = () => ({
        fromSeconds: b.fromSeconds,
        target: t.unitId,
        defensivesHit: t.defensivesHit.map((d) => ({
          spellId: d.spellId,
          isImmunity: d.isImmunity,
          appliedByOther: !!d.appliedByOther,
          pct:
            wallDoorPct(wallTableIdOfAura(d.spellId), wallContext(d)) ?? null,
        })),
      });
      if (!hit) {
        if (bimTracing)
          bimTrace.set(b, {
            type: "burst-into-mitigation",
            opportunityId: bimOpp(b),
            ownerId: owner.id,
            verdict: "suppressed",
            reason: covered.length
              ? "wall-pressed-after-open"
              : hits.length
                ? "wall-covers-too-little"
                : "no-mitigation-over-door",
            facts: bimFacts(),
            candidateIds: [],
          });
        continue;
      }
      const targetSelection = (say: Say) =>
        analyzeKillWindowTargetSelection(
          [
            {
              targetUnitId: t.unitId,
              fromSeconds: b.fromSeconds,
              toSeconds: b.toSeconds,
              durationSeconds: b.toSeconds - b.fromSeconds,
            },
          ],
          enemies,
          combat,
          say,
        )[0];
      const ev = targetSelection(STANDING);
      if (!ev?.betterTargetExists || !ev.betterTargetName) {
        if (bimTracing)
          bimTrace.set(b, {
            type: "burst-into-mitigation",
            opportunityId: bimOpp(b),
            ownerId: owner.id,
            verdict: "suppressed",
            reason: "no-better-target",
            facts: bimFacts(),
            candidateIds: [],
          });
        continue;
      }
      if (bimTracing)
        bimTrace.set(b, {
          type: "burst-into-mitigation",
          opportunityId: bimOpp(b),
          ownerId: owner.id,
          verdict: "suppressed",
          reason: "capped",
          facts: { ...bimFacts(), mitSpellId: hit.d.spellId, mitPct: hit.pct },
          candidateIds: [],
        });
      mitCandidates.push({
        b,
        t,
        mitSpell: hit.d.spellName,
        mitPct: hit.pct,
        betterTargetName: ev.betterTargetName,
        // the attacked enemy had a wall in hand, the softer one had none
        premises: () => {
          // (the evaluation names its choice; the ids are its snapshots')
          const chosen = (of: typeof ev | undefined) =>
            of?.otherTargets.find((o) => o.playerName === of.betterTargetName)
              ?.unitId;
          const better = chosen(ev);
          const shown = chosen(targetSelection(PROVEN));
          return (["ready", "down"] as const).flatMap((state) => {
            const id = state === "ready" ? t.unitId : better;
            const enemy = enemies.find((e) => e.id === id);
            if (!enemy) return [];
            const premiseOf = (
              spellId: string,
              name: string,
              proven: boolean,
            ) => ({
              spellId,
              name,
              holderId: enemy.id,
              atS: b.fromSeconds,
              proven,
              premise: true as const,
            });
            // the trinket decides before the walls do (`killOpportunityAt`)
            const trinket = trinketReadiness(enemy, b.fromSeconds, combat);
            const inHand = STANDING.ready(trinket);
            const onTrinket =
              state === "down" || inHand
                ? [
                    premiseOf(
                      MEDALLION_SPELL_ID,
                      getEnglishSpellName(MEDALLION_SPELL_ID),
                      PROVEN[state](trinket),
                    ),
                  ]
                : [];
            if (state === "ready" && inHand) return onTrinket;
            const walls = wallsAt(enemy, b.fromSeconds, combat).flatMap(
              ({ inHand, spellId, name }) =>
                inHand && STANDING[state](inHand)
                  ? [
                      premiseOf(
                        spellId,
                        name,
                        (!!shown && shown === better) || PROVEN[state](inHand),
                      ),
                    ]
                  : [],
            );
            return [...onTrinket, ...walls];
          });
        },
        hitDef: hit.d,
      });
    }
    for (const {
      b,
      t,
      mitSpell,
      mitPct,
      betterTargetName,
      premises,
      hitDef,
    } of mitCandidates
      .sort((a, c) => c.t.damage - a.t.damage)
      .slice(0, roomFor(BURST_INTO_MITIGATION_CAP))) {
      const rec = bimTrace.get(b);
      if (rec) {
        rec.verdict = "emitted";
        delete rec.reason;
        rec.candidateIds = [bimOpp(b)];
      }
      // GH #91: when the wall was an ally-applied external, attach what the
      // owner kept doing during THAT application — owner, target and the
      // specific aura interval (spell + applier + overlap with this burst)
      // must all coincide; otherwise no fact (the timeline's [ENEMY DEF]
      // line still carries it for every qualifying friendly).
      const duringExternal = (() => {
        if (!hitDef.appliedByOther) return undefined;
        const target = enemies.find((e) => e.id === t.unitId);
        if (!target) return undefined;
        const iv = buildAuraIntervals(target, combat).find(
          (a) =>
            a.spellId === hitDef.spellId &&
            a.srcUnitName === hitDef.casterName &&
            a.fromS <= b.toSeconds &&
            a.toS >= b.fromSeconds,
        );
        if (!iv) return undefined;
        const obs = externalDamageForApplication(
          iv,
          target,
          [owner],
          enemies,
          // the round's span, as the [ENEMY DEF] line's `during it:` reads
          // it (work order 2026-10-14d #7)
          { startTime: combat.startTime, endTime: roundEndOf(combat) },
          Object.values(combat.units ?? {}) as ICombatUnit[],
        )[0];
        return obs ? formatDuringExternalForOwner(obs) : undefined;
      })();
      // Time Dilation reduces nothing (user 2026-10-30): what it held back
      // during the burst replaces the table's 50 %, as on its [ENEMY DEF] line
      const deferralKey = wallTableIdOfAura(hitDef.spellId);
      const mitStrength: Record<string, string> = isDeferralWall(deferralKey)
        ? {
            mitDefers: enemyDefDefersLabel(
              absorbContributionsInWindow(
                enemies.find((e) => e.id === t.unitId) ?? { absorbsIn: [] },
                combat.startTime + b.fromSeconds * 1000,
                combat.startTime + b.toSeconds * 1000,
              ).find((c) => c.spellId === deferralKey)?.absorbedAmount ?? 0,
            ),
          }
        : { mitPct: String(mitPct) };
      out.push({
        id: `burst-into-mitigation:${owner.id}:${Math.round(b.fromSeconds)}`,
        type: "burst-into-mitigation",
        t: b.fromSeconds,
        unitNames: [owner.name, t.unitName],
        spell: b.spells[0]?.spellName,
        spellId: b.spells[0]?.spellId,
        ...accusing(premises),
        facts: {
          t: fmtFactTime(b.fromSeconds),
          spell: b.spells.map((s) => s.spellName).join(" + "),
          target: t.unitName,
          mitSpell,
          ...mitStrength,
          betterTarget: betterTargetName,
          ...(duringExternal ? { duringExternal } : {}),
        },
      });
    }
    bimTrace.forEach((rec) => traceDecision(rec));
  }

  // off-target-in-window: RETIRED from the menu 2026-08-19 (user ruling
  // 2026-08-18: 集火程度要算全队的,算一个人的没有意思). Measured grounds
  // (GH #16/#17): 88.9% incidence / 4.03 per round with NO cap — the noisiest
  // candidate in the system; per-person exclusivity over 36s-median windows
  // that overlap another enemy's 80.3% of the time (37% fully covered)
  // produced 495 mutually-contradictory accusation pairs in n=300, and the
  // 50% threshold sat at p72 of a knee-less slope. The team-level replacement
  // is the [KILL ATTEMPTS] block's per-attempt team-focus share. Retirement follows the momentSnapshot
  // precedent — assembly unplugged here; `auditWindowTargeting` and
  // `ON_TARGET_GOOD_PCT` stay exported (BurstLedgerCard's 窗口目标纪律 section
  // still renders the per-window rows), and deepDive/findingDisplay keep
  // their branches so pre-retirement cached findings still render.

  // juked-kick 退役(2026-08-19,GH #15,用户裁定;照 off-target-in-window
  // 先例摘发射)。检测本身经实测无罪:601 条 juke 判定的 (读条起手→打断)
  // 间隔中位 1.0s、75% 在 2s 内 —— 是真实的反应链。下架理由是概念性的:
  // 检测全对也只能产出「你被假读条骗了」,2026-07-19 盲评 2.9/5(五类唯一
  // 低于 3.5),建议不可执行。analyzeKickAudit 纯函数与 kickAudit.test 保留
  // (kick 审计统计表仍在渲染);legend/findingDisplay 分支保留(退役前的
  // 缓存 findings 仍要能渲染)。

  // dr-clipped-cc 退役(GH #17,用户裁定 2026-08-20,v31;照 juked-kick #15
  // 先例摘发射)。判据集 WASTED_DR_LEVELS = {"25%","Immune"} 无合法定义域:
  // 25% 档 12.0 已从游戏移除,Immune 档按 drAnalysis.ts:325 的契约不该出现
  // 在 outgoing 路径,实测两轮出面事件却全是带真实时长(0.1–3.4s)的
  // Immune 标注 —— 链窗模型与服务器 DR 窗口错位的解析伪影,判别力亦反向
  // (−1.6)。legend/findingDisplay/deepDive 分支保留(缓存 findings 仍要能
  // 渲染);同一伪影谓词的另一消费方(drAnalysis 的 hasWastedApplications
  // → CC Chains "hit immune" 提示)同批删除。

  return out;
}
