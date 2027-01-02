import "../data/backlashCc";
import "../data/castEffectAuras";
import "../data/racialAbilities";
import "../data/spellEffectData";
import "../utils/auraIntervals";
import "../utils/buffDuration";
import "../utils/cannotCastIntervals";
import "../utils/castCommitSpans";
import "../utils/enemyDefensives";
import "../utils/enemyInterrupts";
import "../utils/externalDamage";
import "../utils/incomingPressure";
import "../utils/rosterSide";
import "./resUtilityCds";
import "../utils/resourceAt";
import "../utils/summonReachability";
import "./burstAnswered";
import "./cdPrior";
import "./resLedgerPrune";
import "./stackedDefensives";
import "./unitLabel";

import { type AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { type BurstWindowDecisionPoint } from "../analysis/burstWindowDecisionPoints";
import type { CdPriorHoldEpisode } from "../analysis/cdTriggerPrior";
import type { StackedDefensivePair } from "../analysis/stackedDefensives";
import {
  HIGH_VALUE_PURGEABLE_BUFFS,
  PURGE_WHITELIST_DATA_BLOCKED,
} from "../data/purgeWhitelist";
import { isControlCast } from "../utils/castMissRows";
import type { ICcBreakEvent } from "../utils/ccBreakAnalysis";
import {
  findBrokenCC,
  findBrokenDisarm,
  findBrokenRoot,
  IPlayerCCTrinketSummary,
} from "../utils/ccTrinketAnalysis";
import {
  ISpiritOfRedemptionInterval,
  IStasisEvent,
} from "../utils/combatStates";
import { makeControlPressWitness } from "../utils/controlLifecycle";
import {
  IDamageBucket,
  IMajorCooldownInfo,
  isHealerSpec,
  specToString,
} from "../utils/cooldowns";
import { dampeningReadersAt, getDampeningPercentage } from "../utils/dampening";
import type { DefensiveState } from "../utils/defensiveLifecycle";
import { IDispelSummary } from "../utils/dispelAnalysis";
import { dispelReturnedRuns } from "../utils/dispelReturn";
import { IOutgoingCCChain } from "../utils/drAnalysis";
import { IEnemyCDTimeline } from "../utils/enemyCDs";
import type { IRangedIntoEvasion } from "../utils/evasionRangedShots";
import { IHealingGap } from "../utils/healingGaps";
import {
  type IOffListPress,
  offKitControlCooldowns,
} from "../utils/offListPress";
import type { CastFailedEvent, RawStreams } from "../utils/rawStreams";
import { isPastRoundEnd, roundEndMs } from "../utils/roundEnd";
import type { IControlCastBar } from "./ccUse";
import {
  emitDmgSpikeEntries,
  emitEnemyDeathEntries,
  emitFriendlyDeathEntries,
  emitRotPressureEntries,
} from "./matchTimelineSections";
import {
  PEAK_SPIKE_MARKERS,
  peakSpikeMarker,
  type PeakSpikePlacement,
  peakSpikePlacement,
} from "./peakSpikePlacement";
import {
  reflectedReturnAbsorbOwnIds,
  rejectRunStatesRow,
} from "./spellOutcomeLines";
export {
  PEAK_SPIKE_MARKERS,
  peakSpikeMarker,
  type PeakSpikePlacement,
  peakSpikePlacement,
};
import "./resourceSnapshot";
import "./timelineHelpers";
import "../utils/spellMechanics";

import { prepareAoeCcFolding } from "./timelineSections/aoeCcFolding";
import { emitBuffFadedEntries } from "./timelineSections/buffFaded";
import { emitCastStoppedEntries } from "./timelineSections/castStopped";
import { emitCcBrokenEntries } from "./timelineSections/ccBroken";
import { emitCcCastEntries } from "./timelineSections/ccCast";
import { emitCcOnEnemyEntries } from "./timelineSections/ccOnEnemy";
import { emitCleanseEntries } from "./timelineSections/cleanse";
import {
  DR_CLASH_LEGEND,
  emitContextFactEntries,
} from "./timelineSections/contextFacts";
import type { DeferredSnapshot } from "./timelineSections/ctx";
import { emitDampeningEntries } from "./timelineSections/dampening";
import { emitEnemyBuffEntries } from "./timelineSections/enemyBuff";
import { emitEnemyCdEntries } from "./timelineSections/enemyCd";
import { emitEnemyDefEntries } from "./timelineSections/enemyDef";
import { emitEnemyHardCastEntries } from "./timelineSections/enemyHardCast";
import { formatTimeline } from "./timelineSections/formatTimeline";
import {
  emitFriendlyAuraOnlyEntries,
  emitFriendlyCheatDeathEntries,
  emitFriendlyFormEntries,
} from "./timelineSections/friendlyCheatDeath";
import {
  emitDarkSimulacrumPressEntries,
  emitFriendlyUtilityPressEntries,
  emitUnjoinedPetSavePressEntries,
} from "./timelineSections/friendlyUtilityPress";
import { emitGripEntries } from "./timelineSections/grip";
import { emitHealerCastGapFillerEntries } from "./timelineSections/healerCastGapFiller";
import { emitHealerInactivityEntries } from "./timelineSections/healerInactivity";
import { emitKickEntries } from "./timelineSections/kick";
import { emitManaContextEntries } from "./timelineSections/manaContext";
import { emitMinorDispelEntries } from "./timelineSections/minorDispels";
import { emitNoHealCastEntries } from "./timelineSections/noHealCast";
import { emitOffensiveWindowEntries } from "./timelineSections/offensiveWindow";
import { emitOffListPressEntries } from "./timelineSections/offListPress";
import { emitOwnerCdEntries } from "./timelineSections/ownerCd";
import { prepareOwnerCdContext } from "./timelineSections/ownerCdSetup";
import { foldMissedPurges } from "./timelineSections/purgeFolding";
import { emitPurgeEntries } from "./timelineSections/purges";
import { resolveDeferredSnapshots } from "./timelineSections/resolveSnapshots";
import { prepareTimelineSetup } from "./timelineSections/setup";
import { emitShieldOnEnemyEntries } from "./timelineSections/shieldOnEnemy";
import { emitSilenceEntries } from "./timelineSections/silence";
import { emitSpellOutcomeEntries } from "./timelineSections/spellOutcomes";
import { emitStasisEntries } from "./timelineSections/stasis";
import { emitStateEntries } from "./timelineSections/state";
import { prepareStateInputs } from "./timelineSections/stateInputs";
import { emitTeamCdEntries } from "./timelineSections/teamCd";
import { emitTrinketCcOnTeamEntries } from "./timelineSections/trinketCcOnTeam";
import { emitUnitDestroyedEntries } from "./timelineSections/unitDestroyed";

// ── buildMatchTimeline ─────────────────────────────────────────────────────

// [DR CLASH] legend: moved to timelineSections/contextFacts.ts with its section
// (GH #116); re-exported here for existing importers.
export { DR_CLASH_LEGEND };

export interface BuildMatchTimelineParams {
  defensiveState?: DefensiveState;
  /** `buildOffensiveWasteSummary`'s fact for the `[ENEMY DEF]` Evasion line */
  rangedIntoEvasion?: readonly IRangedIntoEvasion[];
  owner: ICombatUnit;
  ownerSpec: string;
  ownerCDs: IMajorCooldownInfo[];
  teammateCDs: Array<{
    player: ICombatUnit;
    spec: string;
    cds: IMajorCooldownInfo[];
  }>;
  enemyCDTimeline: IEnemyCDTimeline;
  ccTrinketSummaries: IPlayerCCTrinketSummary[];
  dispelSummary: IDispelSummary;
  /** Enemy-side dispels (them cleansing their own teammates — our CC/dots removed; 2026-07-18 coverage fix). */
  enemyDispelSummary?: IDispelSummary;
  /** Per-enemy CC-received summaries (our CC landing on enemies; the owner's already have cast lines, skipped at render). */
  enemyCCSummaries?: IPlayerCCTrinketSummary[];
  /** Owner CC instances whose [CC ON ENEMY] line is kept even when the spell
   * has a [YOU] [CC] cast line — the QUICK FOLLOW-UPS evidence (GH #69). */
  keepOwnerCcOnEnemy?: ReadonlyArray<{
    targetName: string;
    spellId: string;
    ccAtS: number;
  }>;
  /** BACKLOG #36(e): our side's squandered CC breaks (our damage broke CC we
   * had landed on an enemy, with meaningful time remaining). Source:
   * `analyzeCcBreaks(...).friendlySquander` — already filtered by
   * CC_BREAK_REPORT_MIN_REMAINING_S, so every entry here is worth a line. */
  ccBreakEvents?: ICcBreakEvent[];
  friendlyDeaths: Array<{
    spec: string;
    name: string;
    atSeconds: number;
    note?: string;
  }>;
  enemyDeaths: Array<{ spec: string; name: string; atSeconds: number }>;
  pressureWindows: IDamageBucket[];
  /** The `[DMG SPIKE]` candidates the top-N cap dropped
   * (`selectPressureWindows(...).notListed`, at `DMG_SPIKE_THRESHOLD`) — D4:
   * the timeline counts them in one line under the legend, and `next spike
   * in Ns` searches them with the listed ones (fact7 D50). Absent = none. */
  pressureWindowsNotListed?: IDamageBucket[];
  healingGaps: IHealingGap[];
  friends: ICombatUnit[];
  /**
   * Enemy player units. When provided, their HP is included in [STATE] ticks
   * alongside friendly HP, referenced by enemyPid() numeric ID.
   */
  enemies?: ICombatUnit[];
  matchStartMs: number;
  matchEndMs: number;
  isHealer: boolean;
  /**
   * Arena bracket string (e.g. '3v3', '2v2'). When provided, final dampening %
   * is included in the [MATCH END] block.
   */
  bracket?: string;
  /**
   * Friendly player name → numeric ID mapping from buildPlayerLoadout.
   * When provided, friendly names are compressed to short IDs in the timeline.
   */
  playerIdMap?: Map<string, number>;
  /**
   * Enemy player name → numeric ID mapping from buildPlayerLoadout.
   * Required alongside playerIdMap to avoid collision when a friendly and enemy
   * share the same display name.
   */
  enemyIdMap?: Map<string, number>;
  /**
   * AoE CC chains cast by friendly players on enemies. When provided,
   * AoE targets fold into the friendly cast line, or [CC CAST] events
   * are emitted if no matching cast line exists.
   */
  outgoingCCChains?: IOutgoingCCChain[];
  /** The round's raw.txt pass — the mana fallback for units whose advanced
   * samples carry no powers (documents stored before 2026-08-23; reliability
   * audit D2). Absent → advanced samples only. */
  rawStreams?: RawStreams;
  /** The owner's control cast bars of this round (`ownerControlCastBars` —
   * the bars CC USE's `cast bar started N×` counts), computed in
   * buildMatchContext (it has `combat`). Feeds the `[CAST STOPPED]` lines;
   * absent ⇒ none. */
  ownerControlCastBars?: readonly IControlCastBar[];
  allUnits?: ICombatUnit[];
  /** Arena zone id — the line-of-sight check of `summonReach` needs the map. */
  zoneId?: string;
  /** The round, for readers of the shared cooldown model
   * (`buildKillSequenceBlock`'s healer lock chain; pipeline T240). */
  combat?: AtomicArenaCombat;
  stasisEvents?: IStasisEvent[];
  /** GH #225 R4: a `[HEALER EXPOSURE]` line is merged into this timeline
   * (`buildMatchContext`): the legend explains its burst label */
  healerExposureLinesRendered?: boolean;
  /** Question 20 (B): a `[ROOT]` line is merged into this timeline
   * (`buildMatchContext`): the legend explains its `in N sampled seconds` */
  rootLinesRendered?: boolean;
  /** A `[CONSEQ]` line, printed after this timeline (`buildMatchContext`),
   * says the round ended (`statesRoundEnd`): the legend says which instant
   * that is */
  roundEndStatedOutsideTimeline?: boolean;
  /** the burst ledger's `Kicks:` line carries a `JUKED by fake` label — the
   * ledger is built by `buildMatchContext`, and keeps a kick the timeline
   * drops (one after the first death): the label's legend is printed for
   * it too (codex 03b-r1 #4) */
  jukedByFakeInLedger?: boolean;
  /** …and the same for its `hit nothing` words */
  kickHitNothingInLedger?: boolean;
  spiritOfRedemptionIntervals?: Array<{
    player: ICombatUnit;
    intervals: ISpiritOfRedemptionInterval[];
  }>;
  /**
   * Critical-window second set — built by buildMatchContext via buildCriticalWindowSet and passed in.
   * **Required and deliberately not built here**: every HP consumer (STATE / DMG SPIKE / CD / death blocks)
   * must share the same set to get the same sampling radius; see criticalWindows.ts.
   */
  criticalWindowSeconds: ReadonlySet<number>;
  /**
   * Triage 2026-09-29 H18: every friendly's `crisisDecisionPoints` anchor
   * second (the second a cd-hoarded / crisis-no-response line cites, built by
   * buildMatchContext from the same function). A [STATE] tick is always
   * emitted there — outside a critical window too, and exempt from the gap
   * and 10-point rules like any key moment — so the cited `crisisHpPct` has
   * its own tick (it is the same `gridHpPct` reading by construction).
   * Before: 16 of 28 cd-hoarded lines in the 60 HEAD prompts (14 of 28 on
   * re-parsed data) had no same-second [STATE].
   */
  crisisAnchorSeconds?: ReadonlySet<number>;
  /**
   * Triage 2026-09-29 H19: the windows a cd-hoarded line judges
   * ([t, t + CD_HOARD_RESPONSE_S] on each dangerous, not-CC'd crisis point,
   * built by buildMatchContext). The healer gap-filler never folds the
   * owner's casts on that unit inside them — up to DEATH_WINDOW_UNFOLD_CAP per
   * window, the friendly-death unfold's budget — so "held" cannot read as
   * "did nothing for them" when the heals went there.
   */
  crisisUnfoldWindows?: ReadonlyArray<{
    unitName: string;
    fromSeconds: number;
    toSeconds: number;
  }>;
  /**
   * Mitigation audit / counterfactual (#17b Task4): passed through verbatim to
   * emitFriendlyDeathEntries — wired by buildMatchContext, which consumes the three
   * functions from Task1 counterfactual.ts and formats the wording. Optional; emits no
   * lines when absent. **Must take atSeconds** — looking up by victimName alone would
   * render both deaths of a twice-dying player with the first death's numbers.
   */
  counterfactualOf?: (
    victimName: string,
    atSeconds: number,
  ) => {
    auditLines: string[];
    decisiveLines: string[];
  };
  /**
   * Bounded enemy burst windows (`burstWindowDecisionPoints`), passed in by
   * buildMatchContext rather than derived here — this file has no `combat`,
   * and re-deriving them would fork the definition of "a burst window" away
   * from the one the `slow-defensive-response` candidate and the corpus
   * reference table share. Feeds the `[BURST ANSWERED]` context lines
   * (`context/burstAnswered.ts`); absent ⇒ no such lines and no legend.
   */
  burstWindows?: BurstWindowDecisionPoint[];
  /** [CD PRIOR] hold episodes (context/cdPrior.ts) + the cohort they were
   * looked up under; computed in buildMatchContext (it has `combat`), rendered
   * here so the lines share the time-sorted stream. */
  cdPriorEpisodes?: CdPriorHoldEpisode[];
  cdPriorCohort?: { spec: string; heroTree: string };
  /** [STACKED DEFENSIVES] pairs (context/stackedDefensives.ts, GH #95) —
   * computed in buildMatchContext, rendered here into the time-sorted
   * stream; absent ⇒ no such lines and no legend. */
  stackedDefensives?: StackedDefensivePair[];
  /** GH #176 `[PRESS]` presses (utils/offListPress.ts) — computed in
   * buildMatchContext (the cooldown model needs `combat`); absent ⇒ no such
   * lines and no legend. */
  offListPresses?: IOffListPress[];
}

// The purge whitelist and its data-blocked twin live in data/purgeWhitelist.ts
// (GH #116); re-exported here for existing importers.
export { HIGH_VALUE_PURGEABLE_BUFFS, PURGE_WHITELIST_DATA_BLOCKED };

export function buildMatchTimeline(params: BuildMatchTimelineParams): string {
  const {
    owner,
    ownerSpec,
    ownerCDs,
    teammateCDs,
    enemyCDTimeline,
    ccTrinketSummaries,
    dispelSummary,
    enemyDispelSummary,
    enemyCCSummaries,
    friendlyDeaths,
    enemyDeaths,
    pressureWindows,
    healingGaps,
    friends,
    enemies,
    allUnits,
    matchStartMs,
    matchEndMs,
    isHealer,
    playerIdMap,
    enemyIdMap,
    outgoingCCChains,
    bracket,
    stasisEvents,
    spiritOfRedemptionIntervals,
    criticalWindowSet,
    crisisAnchorSeconds,
    counterfactualOf,
    burstWindows,
    cdPriorEpisodes,
    cdPriorCohort,
    stackedDefensives,
    rawStreams,
    allPlayers,
    manaFallback,
    matchDurationS,
    enemyBuffIntervals,
    _allUnits,
    summonOwners,
    rosterSides,
    unitNames,
    manaCooldownNote,
    groundingAbsorbNote,
    pid,
    avoidanceSourceTag,
    friendlyPid,
    enemyPid,
    actorLabel,
    resolveTarget,
    enemyCcDrTag,
    outgoingDrTag,
    ownerCcImmuneTag,
    ccImmuneTagFor,
    channelCutTagFor,
    ownerCcMissTag,
    ownerNoCcAuraTag,
    noCcAuraTagFor,
    isLateCcSnapshot,
    ccMissTagFor,
    ccNotLandedLines,
    drImmuneAttempts,
    ownerEmpowerTag,
    getCDTargetAndVelocityPart,
    snapshotFn,
    resOwnerCDs,
    matchEndSeconds,
    roundEndAtMs,
    roundBounds,
    requestSnapshotPlaceholder,
  } = prepareTimelineSetup({
    params,
  });

  // ── GH #99 item 3 (Rule A): AoE CC folding into friendly cast lines ─────────
  const {
    aoeCCEvents,
    consumedAoeEvents,
    findAndConsumeAoeCC,
    formatAoeTargetPart,
  } = prepareAoeCcFolding({
    outgoingCCChains,
    owner,
    pid,
    enemyPid,
  });

  const entries: Array<{
    timeSeconds: number;
    lines: (string | DeferredSnapshot)[];
  }> = [];

  // A1 (user 2026-10-24, 「全按建议」): a Solo Shuffle round is over at its
  // deciding death (`roundEndMs`), ~2 s before the log ends; an event after
  // it is not the round's — `[TEAM] [CD]` 52, `[ENEMY DEF]` 43, `[CC BROKEN]`
  // 24 such lines on the 605 capture (N4 F02b). Every other bracket's round
  // end is the log's end, so this is the B103 cut there.
  const roundEndSeconds = (roundEndAtMs - matchStartMs) / 1000;

  /** Adds a timeline entry; false when it was skipped (past the round's
   * end), so a legend counter counts only lines that print. */
  function addEntry(
    timeSeconds: number,
    ...lines: (string | DeferredSnapshot)[]
  ): boolean {
    if (isPastRoundEnd(timeSeconds, roundEndSeconds)) return false;

    entries.push({ timeSeconds, lines: lines.filter(Boolean) });
    return true;
  }

  /** A `[DEATH]` entry keeps the B103 cut only: a second death in the ~2 s
   * after a Solo Shuffle round's deciding one is still a death on the log
   * (the death candidates read it), and the round's end is stated by the
   * first. */
  function addDeathEntry(
    timeSeconds: number,
    ...lines: (string | DeferredSnapshot)[]
  ): boolean {
    // B103: skip events that fall past match end — they're irrelevant post-game
    // and would appear with timestamps after [MATCH END] confusing the timeline.
    if (timeSeconds > matchEndSeconds) return false;

    entries.push({ timeSeconds, lines: lines.filter(Boolean) });
    return true;
  }

  // The timeline's one dampening reading (FT-T13, D10). It reads the PLAYERS
  // (`allPlayers`), like the DAMPENING header, the alerts and [MATCH END];
  // the press lines and the [DEATH] lines used to read `_allUnits`, whose
  // pets tipped a 2v2 round into the 3v3 rules (`dampeningRulesOf`).
  //
  // fact1215 R11: Dampening is a per-unit aura whose doses tick per team —
  // the two teams' stacks differ by one for seconds at a time (3867e9ef:
  // owner side 16 at 1:14.262, enemy 17 at 1:14.668). A line reads its own
  // team's doses (the owner's side; an enemy [DEATH] line the enemy's); the
  // rules (2v2 / 3v3) still come from the whole roster.
  // fact4 D53 (a8056a0f r0 2:16): a line about ONE unit reads that unit's
  // own doses — a teammate ticks up to ~2.4 s ahead, and the owner's Dark
  // Pact printed the teammate's 42 % beside its own 41; a unit with no dose
  // logged reads its side's. Only from the unit's first dose on (codex
  // 20-F17-03 #2, 306d0a57: a first own dose of 43 % at 23.3 s, read at
  // 0:03, derived a 42 % opening where the side's own first dose — and the
  // DAMPENING header — said 41).
  const dampeningAt = (
    atSeconds: number,
    side: "friendly" | "enemy" = "friendly",
    unit?: ICombatUnit,
  ) => {
    const sideUnits = side === "enemy" ? (enemies ?? []) : friends;
    const atMs = matchStartMs + atSeconds * 1000;
    return getDampeningPercentage(
      bracket ?? "3v3",
      dampeningReadersAt(unit, sideUnits, atMs),
      atMs,
      allPlayers,
    );
  };

  // ── Dampening Milestone Alerts (F149) ──────────────────────────────────────
  emitDampeningEntries({
    bracket,
    allPlayers,
    friends,
    matchStartMs,
    addEntry,
  });

  // ── Rot Pressure Detection (F147) ──────────────────────────────────────────
  emitRotPressureEntries({
    allPlayers,
    allUnits: _allUnits,
    matchStartMs,
    matchEndMs,
    matchDurationS,
    pid,
    // an enemy is labelled from the enemy roster, like every other line
    labelOf: (p) =>
      friends.some((f) => f.id === p.id) ? pid(p.name) : enemyPid(p.name),
    addEntry,
  });

  // ── [OFFENSIVE WINDOW] synthesized headers ─────────────────────────────────

  emitOffensiveWindowEntries({
    enemyCDTimeline,
    pressureWindows,
    addEntry,
    pid,
    requestSnapshotPlaceholder,
    allPlayers,
    bracket,
    matchStartMs,
    matchEndMs,
  });

  // ── [DEATH] events ────────────────────────────────────────────────────────

  const unitsByName = new Map(
    [...friends, ...(enemies ?? [])].map((u) => [u.name, u]),
  );

  // T629: the [REFLECTED] allocator's absorb rows — the death recaps' and
  // the spike's top sources fold them into the return's entry alike
  // (codex 85-tk-L2-T629-1b #1)
  const reflectedAbsorbOwnIds = reflectedReturnAbsorbOwnIds(
    _allUnits,
    matchStartMs,
  );
  // T675 (ruling R235): the copies of a unit's own debuffs a dispel sent
  // back onto it — the same top-source lists name who returned them
  const dispelReturns = dispelReturnedRuns(_allUnits);

  emitFriendlyDeathEntries({
    friendlyDeaths,
    unitsByName,
    allUnits: _allUnits,
    ccTrinketSummaries,
    owner,
    ownerCDs,
    teammateCDs,
    enemies: enemies ?? [],
    zoneId: params.zoneId,
    matchStartMs,
    matchEndMs,
    pid,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
    counterfactualOf,
    dampeningAt: (atSeconds: number, unit?: ICombatUnit) =>
      dampeningAt(atSeconds, "friendly", unit),
    requestSnapshotPlaceholder,
    reflectedAbsorbOwnIds,
    dispelReturns,
    addEntry: addDeathEntry,
  });

  emitEnemyDeathEntries({
    enemyDeaths,
    unitsByName,
    matchStartMs,
    enemyPid,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
    dampeningAt: (atSeconds: number, unit?: ICombatUnit) =>
      dampeningAt(atSeconds, "enemy", unit),
    requestSnapshotPlaceholder,
    reflectedAbsorbOwnIds,
    dispelReturns,
    addEntry: addDeathEntry,
  });

  // ── [UNIT DESTROYED] Non-Player Deaths ────────────────────────────────────

  // Keyed on nonPlayerUnitKill, not on deathRecords: 12.x logs write no
  // UNIT_DIED for totems/guardians, so the deathRecords form of this block
  // rendered 24 lines in 3,520 prompts — every one Xuen or Darkglare, zero
  // totems (GH #100; user ruling 2026-09-20: restore it, Grounding included).
  emitUnitDestroyedEntries({
    bracket,
    allUnits,
    _allUnits,
    matchEndMs,
    matchStartMs,
    enemyPid,
    friends,
    pid,
    enemies,
    params,
    addEntry,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
  });

  // ── [YOU] [CD] events ───────────────────────────────────────────────────────
  // Set when any owner / teammate proc-only activation was rendered as [PROC];
  // the legend line explaining the tag is emitted only then.
  let procLinesEmitted = false;

  const {
    healingEmissionTimes,
    cdExpiryEvents,
    ownerCCSummary,
    ownerHardCcTagAt,
    ownerStunnedAtCast,
    ownerStunIdsAtCast,
    ownerInterruptImmuneNoteAt,
  } = prepareOwnerCdContext({
    ownerCDs,
    owner,
    matchStartMs,
    friends,
    enemies,
    ccTrinketSummaries,
    matchEndMs,
    roundEndAtMs,
  });

  // T492 (ruling R127): the owner's and the teammates' off-roster control
  // presses (a racial stun) are cast lines of the control kind — the cast
  // line emitters read them beside the kit's entries; no other reader of the
  // ledger does (kit lines, cd-waste, `cheaper available`, [DEATH] Unused)
  const offKitPresses = params.offListPresses ?? [];
  const ownerCdLines = [
    ...ownerCDs,
    ...offKitControlCooldowns(offKitPresses, owner.id),
  ];
  ({ procLinesEmitted } = emitOwnerCdEntries({
    ownerCDs: ownerCdLines,
    procLinesEmitted,
    getCDTargetAndVelocityPart,
    requestSnapshotPlaceholder,
    healingEmissionTimes,
    owner,
    matchStartMs,
    manaCooldownNote,
    findAndConsumeAoeCC,
    formatAoeTargetPart,
    outgoingDrTag,
    ownerCcImmuneTag,
    ownerCcMissTag,
    ownerNoCcAuraTag,
    ownerEmpowerTag,
    groundingAbsorbNote,
    params,
    _allUnits,
    dampeningAt: (atSeconds: number, unit?: ICombatUnit) =>
      dampeningAt(atSeconds, "friendly", unit),
    pressureWindows,
    pressureWindowsNotListed: params.pressureWindowsNotListed,
    pid,
    cdExpiryEvents,
    ownerCCSummary,
    enemies,
    friends,
    summonOwners,
    ownerInterruptImmuneNoteAt,
    addEntry,
    ownerHardCcTagAt,
    ownerStunnedAtCast,
    ownerStunIdsAtCast,
    roundEndAtMs,
  }));

  // ── [BUFF FADED] events (F70, B31: renamed from [CD EXPIRED]) ──────────────
  emitBuffFadedEntries({
    cdExpiryEvents,
    addEntry,
    actorLabel,
  });

  // ── [YOU] [CAST] healer gap-filler (F61) ────────────────────────────────────

  if (isHealer)
    emitHealerCastGapFillerEntries({
      pid,
      // with the off-roster controls the cast lines above printed (T492,
      // codex 85-tk-L8-T492-1 #2: a healer's Bull Rush printed twice)
      ownerCDs: ownerCdLines,
      matchStartMs,
      ccTrinketSummaries,
      owner,
      dispelSummary,
      addEntry,
      friendlyDeaths,
      _allUnits,
      resolveTarget,
      ownerEmpowerTag,
      findAndConsumeAoeCC,
      formatAoeTargetPart,
      ownerCcImmuneTag,
      ownerCcMissTag,
      ownerNoCcAuraTag,
      requestSnapshotPlaceholder,
      getCDTargetAndVelocityPart,
      manaCooldownNote,
      groundingAbsorbNote,
      ownerHardCcTagAt,
      criticalWindowSet,
      crisisUnfoldWindows: params.crisisUnfoldWindows ?? [],
      roundEndAtMs,
    });

  // ── [TEAM] [CD] events ────────────────────────────────────────────────────

  ({ procLinesEmitted } = emitTeamCdEntries({
    teammateCDs: [
      ...teammateCDs.map((t) => ({
        ...t,
        cds: [...t.cds, ...offKitControlCooldowns(offKitPresses, t.player.id)],
      })),
      // a teammate the list does not carry
      ...friends
        .filter(
          (f) =>
            f.id !== owner.id && !teammateCDs.some((t) => t.player.id === f.id),
        )
        .map((f) => ({
          player: f,
          spec: specToString(f.spec),
          cds: offKitControlCooldowns(offKitPresses, f.id),
        }))
        .filter((t) => t.cds.length > 0),
    ],
    procLinesEmitted,
    groundingAbsorbNote,
    enemyPid,
    findAndConsumeAoeCC,
    formatAoeTargetPart,
    pid,
    friendlyPid,
    ccImmuneTagFor,
    ccMissTagFor,
    noCcAuraTagFor,
    addEntry,
    requestSnapshotPlaceholder,
    matchStartMs,
  }));

  emitFriendlyUtilityPressEntries({
    owner,
    friends,
    pid,
    addEntry,
    matchStartMs,
  });

  // R41 (fact13 D20): a spell a friendly Death Knight cast through Dark
  // Simulacrum — in no kit and no ledger — still gets its press line
  emitDarkSimulacrumPressEntries({
    owner,
    friends,
    pid,
    friendlyPid,
    enemyPid,
    addEntry,
    matchStartMs,
    ccImmuneTagFor,
    ccMissTagFor,
    noCcAuraTagFor,
  });

  // T549 (batch review 80-WSL-B292-1): a friendly pet's press of its
  // owner's save that no cooldown row of the owner took still gets its line
  emitUnjoinedPetSavePressEntries({
    owner,
    friends,
    pid,
    friendlyPid,
    addEntry,
    matchStartMs,
    roundEndAtMs,
    ledgerOf: (id) =>
      id === owner.id
        ? ownerCdLines
        : (teammateCDs.find((t) => t.player.id === id)?.cds ?? []),
  });

  // WO3 #17: a friendly cheat-death proc (Cauterize / Cheat Death)
  if (
    emitFriendlyCheatDeathEntries({
      owner,
      friends,
      matchStartMs,
      matchEndSeconds,
      roundEndAtMs,
      pid,
      addEntry,
    })
  )
    procLinesEmitted = true;

  // fact7 class 3: an offensive form whose press the log writes only as the
  // form (Void Metamorphosis, T291) — a [CD] line, no [PROC] legend
  emitFriendlyFormEntries({
    owner,
    friends,
    matchStartMs,
    matchEndSeconds,
    roundEndAtMs,
    roundBounds,
    pid,
    addEntry,
  });

  // fact8 class 5: a tracked cooldown's aura with no press of it
  if (
    emitFriendlyAuraOnlyEntries({
      owner,
      friends,
      ownerCDs,
      teammateCDs,
      matchStartMs,
      matchEndSeconds,
      roundEndAtMs,
      roundBounds,
      defensiveState: params.defensiveState,
      pid,
      addEntry,
    })
  )
    procLinesEmitted = true;

  // ── [CC CAST] events — AoE CC cast by friendly players on enemies ──────────

  emitCcCastEntries({
    isLateCcSnapshot,
    aoeCCEvents,
    consumedAoeEvents,
    actorLabel,
    enemyPid,
    addEntry,
  });

  // ── GH #99 item 3 (Rules B & C): ENEMY BUFF, ENEMY CD, and MISSED PURGE folding ──

  const {
    qualifyingMissedPurges,
    droppedBuffIntervals,
    buffPurgeAnnotations,
    cdPurgeAnnotations,
    consumedMissedPurges,
  } = foldMissedPurges({
    allUnits,
    roundEndAtMs,
    enemyPid,
    owner,
    dispelSummary,
    enemyBuffIntervals,
    enemyCDTimeline,
  });

  // ── [ENEMY BUFF] / [ENEMY BUFF END] events (F67b) ─────────────────────────

  emitEnemyBuffEntries({
    enemyBuffIntervals,
    droppedBuffIntervals,
    buffPurgeAnnotations,
    addEntry,
    enemyPid,
    matchStartMs,
    roundEndAtMs,
  });

  // ── [ENEMY CD] events ──────────────────────────────────────────────────────
  // B107: annotate each cast with a per-spell sequence index (e.g. `Bestial Wrath [2/4]`)
  // so the model can't collapse short-interval repeats of the same CD into one window.

  const enemyCdRender = emitEnemyCdEntries({
    matchEndSeconds,
    roundEndAtMs,
    enemyCDTimeline,
    cdPurgeAnnotations,
    addEntry,
    enemyPid,
    enemies,
    matchStartMs,
    channelCutTagFor,
  });

  // ── [ENEMY DEF] events (GH #97, 2026-09-15) ────────────────────────────────
  // Enemy defensives used to exist only in the KILL ATTEMPTS summary
  // ("FAILED: popped Barkskin"), with no timestamped line — 13/50 Opus-
  // baseline judges, and the main reason sufficiency stopped at 4. The set is
  // the one killAttempts.ts attributes with (enemyDefensives.ts), the
  // duration is the OBSERVED aura interval (a static tooltip duration is
  // falsified by every dispel; agy round 1), and `— removed early` is the
  // coaching pivot. Separate tag on purpose: [ENEMY CD] feeds the burst-window
  // builder, and a wall must never read as an opener there.
  emitEnemyDefEntries({
    defensiveState: params.defensiveState,
    rangedIntoEvasion: params.rangedIntoEvasion,
    matchStartMs,
    matchEndSeconds,
    roundEndAtMs,
    enemies,
    enemyPid,
    friends,
    roundBounds,
    pid,
    actorLabel,
    addEntry,
    _allUnits,
    rosterSides,
    extendEnemyCdLine: (head, text) => {
      for (const e of entries) {
        const i = e.lines.findIndex(
          (l) => typeof l === "string" && l.startsWith(head),
        );
        if (i < 0) continue;
        e.lines[i] = head + text + (e.lines[i] as string).slice(head.length);
        return true;
      }
      return false;
    },
  });

  // ── F170: [ENEMY HARD CAST] — hard-cast kill spells (Chaos Bolt, Pyroblast) ─
  emitEnemyHardCastEntries({
    enemies,
    friends,
    matchStartMs,
    matchEndSeconds,
    pid,
    addEntry,
    enemyPid,
  });

  // ── [CC BROKEN] — our damage breaking our own CC (#36(e)) ──────────────────
  // Corpus baseline (ccBreakAnalysis header): 6.14 breaks/round, and the
  // squander quadrant is ~48% of them — CC discipline is coachable, but the
  // prompt used to show the CC landing and then silently ending, so the model
  // could not tell "the sheep ran its course" from "your teammate cleaved it".
  emitCcBrokenEntries({
    params,
    addEntry,
    actorLabel,
    enemyPid,
  });

  // ── [TRINKET] and [CC ON TEAM] events ──────────────────────────────────────

  // enemy-def F-E18: a press that broke a disarm (a loss of control the CC
  // windows do not hold) — the CC binder, asked of the disarm windows only
  // when no CC took the press (a CC-bound press says so on its [CC ON TEAM]
  // line). The [TRINKET] line's reading; the [DISARM] tail asks every disarm
  // the press ended (`disarmsRemovedByPress`, F20 D9).
  const trinketBrokenDisarm = (summary: IPlayerCCTrinketSummary, t: number) => {
    const rawCastMs = matchStartMs + Math.round(t * 1000);
    return findBrokenCC(summary.ccInstances, matchStartMs, rawCastMs)
      ? undefined
      : (findBrokenDisarm(summary.disarmInstances, matchStartMs, rawCastMs) ??
          findBrokenRoot(summary.rootInstances, matchStartMs, rawCastMs));
  };
  const controlPressWitness = makeControlPressWitness(owner);
  let disarmLineCount = 0;
  let trinketLastUsedCount = 0;
  let silenceLineCount = 0;
  ({ disarmLineCount, trinketLastUsedCount, silenceLineCount } =
    emitTrinketCcOnTeamEntries(
      {
        ccTrinketSummaries,
        trinketBrokenDisarm,
        actorLabel,
        addEntry,
        pid,
        disarmLineCount,
        trinketLastUsedCount,
        dispelSummary,
        matchStartMs,
        roundEndAtMs,
        matchEndSeconds,
        _allUnits,
        friends,
        enemies,
        rosterSides,
        avoidanceSourceTag,
        owner,
        ownerCDs,
        rawStreams,
        allUnits,
        silenceLineCount,
      },
      controlPressWitness,
    ));

  // ── [SILENCE]: silences on players (reliability round 2 W1b, 2026-09-25) ───
  // Garrote - Silence / Strangulate / Spider Venom are cast-blocking auras
  // (buildCannotCastIntervals already locks the unit for them) but not
  // `ccSpellIds`, so no [CC ON …] line ever showed them: 4 of 24 audited
  // matches had the log owner silenced with nothing in the prompt, and the
  // coach read the healer as free. Same predicate (`silenceIntervals`), both
  // sides; a PvP trinket pressed inside the silence that ended it is stated the
  // way the CC lines state it.
  // ── [GRIP]: an enemy Death Grip on our team (timelineSections/grip.ts) ────
  let gripLineCount = 0;
  ({ gripLineCount } = emitGripEntries({
    friends,
    enemies,
    matchStartMs,
    pid,
    actorLabel,
    addEntry,
    gripLineCount,
  }));

  ({ silenceLineCount } = emitSilenceEntries(
    {
      allUnits,
      friends,
      enemies,
      ccTrinketSummaries,
      enemyCCSummaries,
      matchStartMs,
      roundEndAtMs,
      pid,
      enemyPid,
      actorLabel,
      addEntry,
      silenceLineCount,
      owner,
      ownerCDs,
      rawStreams,
      offListPresses: params.offListPresses,
    },
    controlPressWitness,
  ));

  // ── [CC ON ENEMY]: our CC landing on enemies (2026-07-18 coverage fix) ─────
  // The owner's CC is skipped only when it already has a [YOU] [CC] cast line
  // (i.e. it is in the tracked-CD catalog) — CC with no tracked CD (Sap /
  // Cheap Shot / Gouge / Polymorph, …) rendered on neither path, which produced
  // a tail of 11 DPS-baseline matches with <80% CC coverage. Teammate/pet
  // sources are filled in as usual.
  const ownerRenderedCcIds = new Set(
    ownerCDs.filter((cd) => isControlCast(cd.spellId)).map((cd) => cd.spellId),
  );
  let enemyTrinketCount = 0;
  ({ enemyTrinketCount, silenceLineCount, disarmLineCount } =
    emitCcOnEnemyEntries({
      isLateCcSnapshot,
      allUnits,
      enemyCCSummaries,
      enemies,
      friends,
      matchStartMs,
      roundEndAtMs,
      actorLabel,
      roundBounds,
      addEntry,
      enemyPid,
      enemyTrinketCount,
      matchEndSeconds,
      enemyDispelSummary,
      params,
      owner,
      ownerRenderedCcIds,
      enemyCcDrTag,
      rosterSides,
      silenceLineCount,
      disarmLineCount,
    }));

  // ── [SHIELD ON ENEMY]: our absorb shield on an enemy we mind-control ──────
  const { shieldOnEnemyLineCount } = emitShieldOnEnemyEntries({
    friends,
    enemies,
    allUnits,
    matchStartMs,
    roundEndAtMs,
    actorLabel,
    enemyPid,
    addEntry,
  });

  // ── Spell outcomes the log records and the timeline did not state ─────────
  // User ruling 2026-09-26 (reliability round 3 N10 / N18, ASK-batch10 with
  // real examples): a control eaten by a Grounding Totem, a reflected spell
  // (controls always; damage spells only when they came back for real
  // damage), a control removed by Blessing of Sanctuary, and the owner's own
  // repeated rejections outside CC. Builders: spellOutcomeLines.ts.
  const { rejectRunsPrinted } = emitSpellOutcomeEntries({
    actorLabel,
    isHealer,
    owner,
    _allUnits,
    matchEndSeconds,
    matchStartMs,
    friends,
    enemies,
    pid,
    enemyPid,
    addEntry,
    rawStreams,
    roundEndAtMs,
  });

  // ── [CC NOT LANDED]: our control the log says did not land, on no line ────
  // FT-T16 D15 "3b". After every cast-line emitter (owner cooldowns, the
  // healer gap filler, teammate cooldowns): they consume the miss rows they
  // tag, and what is left is what no line states.
  for (const l of ccNotLandedLines()) addEntry(l.atSeconds, l.line);

  // ── [CAST STOPPED]: a control cast bar the owner began that did not go off
  // FT-T16 D15 "2b". After the [REJECTED] lines: a refusal one of them
  // already states is not said twice.
  emitCastStoppedEntries({
    owner,
    enemies: enemies ?? [],
    allUnits,
    roundEndAtMs,
    matchStartMs,
    // the round's end, not the log's (FT I11): a Solo Shuffle round is over
    // at its first player death — the one round end the ledger's cancels
    // (`ownerCastCancels`) are cut at
    roundEndSeconds:
      (roundEndMs({ endTime: matchEndMs, startInfo: { bracket } }, allPlayers) -
        matchStartMs) /
      1000,
    rawStreams,
    addEntry,
    controlCastBars: params.ownerControlCastBars ?? [],
    statedByRejected: new Set<CastFailedEvent>(
      (rawStreams?.castFailed ?? []).filter(
        (row) =>
          row.unitGuid === owner.id &&
          rejectRunsPrinted.some((run) => rejectRunStatesRow(run, row)),
      ),
    ),
  });

  // ── [UNCLEANSED DEBUFF] and [CLEANSE] events ──────────────────────────────────

  emitCleanseEntries({
    allUnits,
    roundEndAtMs,
    dispelSummary,
    owner,
    addEntry,
    pid,
    qualifyingMissedPurges,
    consumedMissedPurges,
    enemyPid,
    enemies,
    matchStartMs,
  });

  // ── [PURGE] / [ENEMY PURGE] events (T5 dispel coverage) ───────────────────
  // Teammates' offensive purges and enemies stripping our buffs were previously
  // invisible; same F163 de-noising as [CLEANSE] (Critical/High only) and the
  // same B14 same-second same-source merge. The owner's own purges already
  // annotated on a healer owner's cast line ([removed: …]) are not repeated
  // (F-P1: only those).
  emitPurgeEntries({
    dispelSummary,
    owner,
    enemyPid,
    addEntry,
    pid,
    enemyDispelSummary,
    isHealer,
    matchStartMs,
    _allUnits,
  });

  // ── [MINOR DISPELS] folded lines (T5 dispel coverage) ─────────────────────
  // low/medium dispels filtered out by F163 do not get one timeline line each,
  // but are folded by (source, dispel spell) into counted lines (the deliberate
  // parts on one, each passive / side-effect part at its own first removal,
  // T119) — the dispel workload and the spells used stay visible to the coach
  // at a token cost of O(number of distinct spells).
  emitMinorDispelEntries({
    dispelSummary,
    pid,
    enemyPid,
    enemyDispelSummary,
    addEntry,
    _allUnits,
    matchStartMs,
    roundEndAtMs,
  });

  // ── [KICK] events ───────────────────────────────────────────────────────────
  // F20 pilot: landed SPELL_INTERRUPT events from either team. Availability notes
  // ("enemy interrupts UP") tell the model what *could* be kicked, but without
  // these lines every successful kick — including ones that decided a death — is
  // invisible in the timeline.
  emitKickEntries({
    friends,
    enemies,
    pid,
    enemyPid,
    allUnits,
    matchStartMs,
    addEntry,
    _allUnits,
    matchEndMs,
    owner,
    params,
    rawStreams,
    bracket,
  });

  // ── [DMG SPIKE] events ─────────────────────────────────────────────────────

  emitDmgSpikeEntries({
    pressureWindows,
    friends,
    matchStartMs,
    pid,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
    // 敌方 CC 掩护标注的数据源 —— 与本文件 [CC ON TEAM] 行同一个数组对象
    ccTrinketSummaries,
    ownerName: owner.name,
    healerNames: friends.filter((f) => isHealerSpec(f.spec)).map((f) => f.name),
    roundEndAtMs,
    reflectedAbsorbOwnIds,
    dispelReturns,
    addEntry,
  });

  // ── Context fact lines ([BURST ANSWERED], [CD PRIOR], [STACKED DEFENSIVES], [DR CLASH])
  const {
    burstAnsweredEntries,
    cdPriorEntries,
    stackedDefensiveEntries,
    drClashEntries,
  } = emitContextFactEntries({
    isLateCcSnapshot,
    burstWindows,
    matchEndSeconds,
    addEntry,
    cdPriorCohort,
    cdPriorEpisodes,
    stackedDefensives,
    outgoingCCChains,
    matchStartMs,
    owner,
    pid,
    enemyPid,
    enemyCCSummaries,
    drImmuneAttempts,
  });

  // ── [HEALER INACTIVITY] events (healer only) ────────────────────────────────────

  emitHealerInactivityEntries({
    isHealer,
    healingGaps,
    addEntry,
    pid,
    owner,
  });

  // ── [YOU] [NO HEAL CAST] (healer only, before a teammate's first death) ──
  emitNoHealCastEntries({
    isHealer,
    owner,
    friends,
    enemies,
    _allUnits,
    matchStartMs,
    friendlyDeaths,
    enemyDeaths,
    rawStreams,
    addEntry,
    pid,
    zoneId: params.zoneId,
  });

  const {
    keyMomentSeconds,
    friendlyHpUnits,
    enemyHpUnits,
    friendlyDeathAtByName,
    enemyDeathAtByName,
  } = prepareStateInputs({
    allUnits,
    roundEndAtMs,
    matchStartMs,
    friendlyDeaths,
    enemyDeaths,
    ownerCDs,
    teammateCDs,
    enemyCDTimeline,
    ccTrinketSummaries,
    pressureWindows,
    dispelSummary,
    owner,
    outgoingCCChains,
    playerIdMap,
    friends,
    pid,
    enemyIdMap,
    enemies,
    enemyPid,
  });

  emitStateEntries({
    matchDurationS,
    matchStartMs,
    friendlyHpUnits,
    spiritOfRedemptionIntervals,
    criticalWindowSet,
    enemyHpUnits,
    crisisAnchorSeconds,
    keyMomentSeconds,
    addEntry,
  });

  // 8.5 Add Mana Context for long matches (F144)
  emitManaContextEntries({
    matchDurationS,
    owner,
    friends,
    enemies,
    matchStartMs,
    friendlyDeathAtByName,
    enemyDeathAtByName,
    pid,
    enemyPid,
    addEntry,
    manaFallback,
  });

  // 10. Process Stasis Events
  emitStasisEntries({
    stasisEvents,
    addEntry,
    owner,
    enemies,
    _allUnits,
  });

  // GH #176: after every other emitter, so a press another line already
  // states is not printed twice
  const auraEndPressLines = new Map<string, string>();
  emitOffListPressEntries({
    owner,
    friends,
    pid,
    enemyPid,
    addEntry,
    entries,
    presses: params.offListPresses ?? [],
    combat: params.combat,
    channelCutTagFor,
    auraEndPressLines,
  });

  // Precompute snapshots chronologically, then mutate entries in-place
  const { resOutOfReachRows, resUntoldRows } = resolveDeferredSnapshots({
    entries,
    teammateCDs,
    playerIdMap,
    matchStartMs,
    owner,
    resOwnerCDs,
    snapshotFn,
    ownerSpec,
    ccTrinketSummaries,
    enemyCDTimeline,
    rosterSides,
    manaFallback,
    roundBounds,
    _allUnits,
  });

  // ── Sort and format (timelineSections/formatTimeline.ts) ─────────────────
  return formatTimeline({
    entries,
    owner,
    pid,
    silenceLineCount,
    disarmLineCount,
    trinketLastUsedCount,
    gripLineCount,
    shieldOnEnemyLineCount,
    resOutOfReachRows,
    resUntoldRows,
    enemyTrinketCount,
    enemyCdRender,
    isHealer,
    burstAnsweredEntries,
    cdPriorEntries,
    stackedDefensiveEntries,
    drClashEntries,
    procLinesEmitted,
    ownerSpec,
    matchStartMs,
    matchEndSeconds,
    friends,
    enemies,
    ownerCDs,
    teammateCDs,
    enemyCDTimeline,
    ccTrinketSummaries,
    friendlyDeaths,
    enemyDeaths,
    actorLabel,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
    allUnits,
    matchEndMs,
    bracket,
    enemyPid,
    pressureWindowsNotListed: params.pressureWindowsNotListed,
    params,
    rejectRunsPrinted,
    auraEndPressLines,
  });
}
