import {
  AtomicArenaCombat,
  CombatUnitReaction,
  ICombatUnit,
} from "@gladlog/parser-compat";

import {
  type BurstWindowDecisionPoint,
  burstWindowDecisionPoints,
} from "../analysis/burstWindowDecisionPoints";
import { CD_HOARD_RESPONSE_S } from "../analysis/candidates/cooldownTiming";
import {
  type CdPriorHoldEpisode,
  cdPriorHoldEpisodes,
} from "../analysis/cdTriggerPrior";
import { crisisDecisionPoints } from "../analysis/crisisDecisionPoints";
import {
  type StackedDefensivePair,
  stackedDefensivePairs,
} from "../analysis/stackedDefensives";
import { lookupCdTriggerPrior } from "../data/cdTriggerPrior";
import { getEnglishSpellName } from "../data/spellEffectData";
import { zoneMetadata } from "../data/zoneMetadata";
import { allyCopyLegendPhrase } from "../utils/allyCopyWall";
import { buildArchetypeInjectionHeader } from "../utils/archetypeInjection";
import {
  cutOfRound,
  prepareAnalysedRound,
  unitInRound,
} from "../utils/arenaLeave";
import {
  analyzeBurstLedger,
  auditWindowTargeting,
  formatBurstLedgerForContext,
  type IBurstLedgerEntry,
} from "../utils/burstLedger";
import { enemySourceIds } from "../utils/cannotCastIntervals";
import { castBarsOfCooldown, castBarStartsInRound } from "../utils/castCancels";
import { analyzeCcBreaks } from "../utils/ccBreaks";
import { analyzePlayerCCAndTrinket } from "../utils/ccTrinketAnalysis";
import {
  extractSpiritOfRedemptionIntervals,
  extractStasisEvents,
} from "../utils/combatStates";
import {
  annotateDefensiveTimings,
  extractMajorCooldowns,
  IEnemyCDTimelineForTiming,
  type IMajorCooldownInfo,
  isHealerSpec,
  selectPressureWindows,
  specToString,
  unitCooldownEntry,
} from "../utils/cooldowns";
import { isMeleeSpec } from "../utils/cooldowns";
import {
  computeMissedExternalCounterfactuals,
  computeMitigationAudit,
  computeUnusedSelfCounterfactuals,
} from "../utils/counterfactual";
import { formatDampeningForContext } from "../utils/dampening";
import {
  buildDeathOutcomeSummary,
  formatDeathOutcomeForContext,
} from "../utils/deathOutcomeAnalysis";
import { createRoundDefense, type DefensiveState } from "../utils/defensiveLifecycle";
import {
  annotateMissedPurgesWithKillWindows,
  canOffensivePurge,
  reconstructDispelSummary,
  scopedPurgeToolsOf,
} from "../utils/dispelAnalysis";
import { reconstructEnemyCDTimeline } from "../utils/enemyCDs";
import { MITIGATION_AURA_MIN_PCT } from "../utils/enemyDefensives";
import {
  aimedControlsForKit,
  computeHealerExposureEvents,
  formatEnemyCCKitHeader,
  formatHealerExposureEntries,
  landedControlsForKit,
} from "../utils/healerExposureAnalysis";
import {
  buildHealerOffenseSummary,
  formatHealerOffenseForContext,
} from "../utils/healerOffenseAnalysis";
import { detectHealingGaps } from "../utils/healingGaps";
import {
  analyzeKickAudit,
  JUKED_BY_FAKE_HEAD,
  KICK_HIT_NOTHING,
} from "../utils/kickAudit";
import {
  extractKillAttempts,
  formatKillAttemptsForContext,
} from "../utils/killAttempts";
import {
  buildDpsKillWindowLines,
  createKillWindowFactsComputer,
  hasPressOnlyTag,
  hasTeamAbsorbedClause,
  PRESS_ONLY_LEGEND,
  TEAM_DAMAGE_ABSORBED_LEGEND,
} from "../utils/killWindowFacts";
import { matchMinHpPct } from "../utils/killWindowTargetSelection";
import { computeMatchArchetype } from "../utils/matchArchetype";
import {
  buildOffensiveWasteSummary,
  formatOffensiveWasteForContext,
} from "../utils/offensiveWasteAnalysis";
import { killWindowsTold, wholeSpans } from "../utils/offensiveWindows";
import {
  extractHitNobodyControlPresses,
  extractOffListPresses,
} from "../utils/offListPress";
import { analyzeOutgoingCCChains } from "../utils/outgoingCcChains";
import {
  computeOwnerPositionEvents,
  formatPositionEventsForContext,
  POSITIONING_BURST_ANSWERED_XREF,
} from "../utils/positionAnalysis";
import { recordProductionFailure } from "../utils/productionDiagnostics";
import type { RawStreams } from "../utils/rawStreams";
import { fmtTime, toRenderSecond } from "../utils/renderGrid";
import {
  computeRootReachability,
  formatRootReachabilityEntries,
} from "../utils/rootReachability";
import { playableEndMs, roundEndMs, statesRoundEnd } from "../utils/roundEnd";
import {
  benchmarks,
  formatDTPSBaselines,
  formatLobbyMmrFact,
  formatSpecBaselines,
} from "../utils/specBaselines";
import { heroBuildGroupOf } from "../utils/talents";
import {
  silenceIntervalsInRound,
  unloggedSilencesOnOwner,
} from "../utils/unloggedSilence";
import { withVisionObscuredCauses } from "../utils/visionObscured";
import { warlockPetFunctions, warlockPurgePetSpans } from "../utils/warlockPet";
import { BURST_ANSWERED_POSITIONING_XREF } from "./burstAnswered";
import { ccUseSummary, formatCcUse, ownerControlCastBars } from "./ccUse";
import { buildCriticalWindowSet } from "./criticalWindows";
import {
  forcedTrinketFollowUps,
  formatForcedTrinketFollowUps,
} from "./forcedTrinket";
import { buildMatchTimeline, BuildMatchTimelineParams } from "./matchTimeline";
import {
  formatDecisiveCounterfactualLine,
  formatMitigationAuditLine,
  lowPressureUnusedDefensiveNote,
  MITIGATION_AUDIT_INDEPENDENT_NOTE,
} from "./matchTimelineSections";
import { formatObservedConsequences } from "./observedConsequences";
import { formatPeelOptions, peelOptionsForDeaths } from "./peelOptions";
import { buildPlayerLoadout } from "./resourceSnapshot";
import {
  DMG_SPIKE_THRESHOLD,
  dmgSpikeWindowsOf,
  mergeTimestampedLines,
  resolveSummonOwner,
  summonKindOf,
} from "./timelineHelpers";
import { abbrevSpec, rosterLabelByName, unitLabeler } from "./unitLabel";

// ──────────────────────────────────────────────────────────────────────────────

/**
 * Work order 2026-10-15 #1: the [BURST ANSWERED] legend and the POSITIONING
 * headers each name the other family's line — keep each cross-reference only
 * when the prompt has a line of the other family (27 of 60 printed one with
 * the other absent).
 */
export function applyLegendCrossRefs(
  timelineText: string,
  positionLines: readonly string[],
): { timelineText: string; positionLines: string[] } {
  const hasBurstAnsweredLine = /^\d+:\d{2}\s+\[BURST ANSWERED\]/m.test(
    timelineText,
  );
  const hasPositioningBurstTarget = positionLines.some(
    (l) =>
      l.includes(" — you were the burst target") ||
      l.includes(" — burst targeted "),
  );
  return {
    timelineText: hasPositioningBurstTarget
      ? timelineText
      : timelineText.split(BURST_ANSWERED_POSITIONING_XREF).join(""),
    positionLines: hasBurstAnsweredLine
      ? [...positionLines]
      : positionLines.map((l) =>
          l.split(POSITIONING_BURST_ANSWERED_XREF).join(""),
        ),
  };
}

export function buildMatchContext(
  combat: AtomicArenaCombat,
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  options: {
    owner?: ICombatUnit;
    /** The round's raw.txt pass (`parseRawStreams`) — the mana fallback for
     * stored documents without power samples (reliability audit D2). */
    rawStreams?: RawStreams;
    /** Corpus verification records the facts behind the numbered lines. */
    onBurstLedger?: (bursts: readonly IBurstLedgerEntry[]) => void;
    /** Optional fresh round state for consumers that need the audit evidence. */
    defensiveState?: DefensiveState;
  } = {},
): string {
  // pipeline T490 (user ruling R125): a player leaving the arena ends the
  // analysed span — the round read from here on is the round up to that
  // instant, for every reader below
  // …also when the caller hands in a round already cut with the roster of
  // the round as logged (branch review 85-tk-L3-T490-1 #8): the units and
  // streams read are the cut round's own
  const { combat: round, rawStreams } = prepareAnalysedRound(combat, options.rawStreams);
  if (round !== combat || cutOfRound(round)) {
    friends = friends.map((u) => unitInRound(round, u));
    enemies = enemies.map((u) => unitInRound(round, u));
    options = {
      ...options,
      owner: options.owner && unitInRound(round, options.owner),
      rawStreams,
    };
    combat = round;
  }
  // pipeline T108: every vision-obscured refusal carries what obscured its
  // target before any line words it
  if (options.rawStreams)
    options = {
      ...options,
      rawStreams: withVisionObscuredCauses(options.rawStreams, combat),
    };
  const durationSeconds = (combat.endTime - combat.startTime) / 1000;

  // Find the log owner (the player who recorded the log), unless overridden
  const owner =
    options.owner ??
    friends.find((p) => p.id === combat.playerId) ??
    friends[0];
  if (!owner) return "";

  const ownerSpec = specToString(owner.spec);
  const healer = isHealerSpec(owner.spec);

  // Spec + name on the same token (2026-09-22, user report: the model called
  // an enemy Holy Priest a Paladin). Every later reference is by name/pid, so
  // the roster is the one place the spec↔name binding is spelled out.
  // GH #86 (user 2026-09-22): a warlock's pet is named by its FUNCTION on the
  // roster — the one place the model learns whether a Spell Lock / Seduction
  // / purge is on the table. Predicate: utils/warlockPet.ts.
  const allUnitsForPets = Object.values(combat.units ?? {});
  // …of this round: a pet first seen past the round's end is the next
  // round's (pipeline T484; `warlockPetChronology`)
  const petRoundEndMs = roundEndMs(combat);
  const rosterEntry = (p: ICombatUnit): string => {
    // F-PS1 (triage 2026-09-29): a warlock who swapped pets mid-round lists
    // every permanent pet, in order, the later ones with the second they
    // first show up (no end time — GH #86).
    // Permanent pets only, for one pet as for several: the single-unit
    // lookup (`warlockPetFunction`) takes the first owned unit it can name,
    // and a Demonology warlock's temporary `Creature-` summon listed ahead of
    // the real pet put "Imp — Singe Magic (friendly dispel)" on the roster
    // of a warlock running a Felguard (agy review 2026-10-01, verified on
    // archive ff310053: Wild Imps beside Pet-…-58965).
    const pets = warlockPetFunctions(
      p,
      allUnitsForPets,
      combat.startTime,
      petRoundEndMs,
    );
    return pets.length === 0
      ? `${specToString(p.spec)} (${p.name})`
      : `${specToString(p.spec)} (${p.name}) [pet: ${pets
          .map(
            (x, i) =>
              `${x.fn.pet}${i > 0 && x.fromSeconds !== null ? ` from ${fmtTime(Math.max(0, x.fromSeconds))}` : ""} — ${x.fn.does}`,
          )
          .join("; ")}]`;
  };
  const myTeam = friends.map(rosterEntry).join(", ");
  const enemyTeam = enemies.map(rosterEntry).join(", ");

  // Arena map name — lets the model apply its own knowledge of the map's pillar/LoS layout
  const zoneName = zoneMetadata[String(combat.startInfo?.zoneId)]?.name;
  const mapSuffix = zoneName ? `  |  Map: ${zoneName}` : "";

  // Match result — from the OWNER's perspective, not the recorder's: in a
  // shuffle round the owner may not be the recorder, and using the recorder's
  // playerTeamId flips win/loss (proven on match 001 of the 2026-07-11
  // baseline eval)
  const combatAny = combat as unknown as Record<string, unknown>;
  const perspectiveTeamId = owner?.info?.teamId ?? combat.playerTeamId;
  const playerWon =
    typeof combatAny["winningTeamId"] === "string" && perspectiveTeamId != null
      ? combatAny["winningTeamId"] === String(perspectiveTeamId)
      : null;
  const resultStr =
    playerWon === true ? "Win" : playerWon === false ? "Loss" : "Unknown";

  // Deaths
  const friendlyDeaths = friends
    .filter((p) => p.deathRecords.length > 0)
    .flatMap((p) =>
      p.deathRecords.map((d) => ({
        spec: specToString(p.spec),
        name: p.name,
        atSeconds: (d.timestamp - combat.startTime) / 1000,
      })),
    )
    .sort((a, b) => a.atSeconds - b.atSeconds);

  const enemyDeaths = enemies
    .filter((p) => p.deathRecords.length > 0)
    .flatMap((p) =>
      p.deathRecords.map((d) => ({
        spec: specToString(p.spec),
        name: p.name,
        atSeconds: (d.timestamp - combat.startTime) / 1000,
      })),
    )
    .sort((a, b) => a.atSeconds - b.atSeconds);

  // Compute all feature data upfront
  const cooldowns = extractMajorCooldowns(owner, combat, {
    withBaselineOnly: true,
  });
  // B126: Evoker Stasis load/release/expiry + stored-spell contents. The timeline already renders
  // [STASIS STORED] / [YOU] [STASIS RELEASE] → contents, but the events were never computed here, so
  // "incomplete Stasis" / "ended holding stored heals" findings were previously unverifiable.
  const stasisEvents = extractStasisEvents(owner, combat);
  const teammateCooldowns = friends
    .filter((p) => p.id !== owner.id)
    .map((p) => ({
      player: p,
      cds: extractMajorCooldowns(p, combat, { withBaselineOnly: true }),
    }));
  // Enemy kits go through the **same extractor** (2026-07-21 evidence-gap
  // survey, P1).
  //
  // Previously the enemy <cooldowns> listed only what was actually cast this
  // match, printing "none tracked" when nothing was cast — across the corpus
  // 805/1245 (65%) of matches had at least one enemy in that state. But the
  // section is called player_loadout, and a loadout is a kit, not a cast log:
  // the friendly side rendered the kit (living up to the name), the enemy side
  // rendered casts (not living up to it).
  //
  // For a healer coach the most valuable enemy information is precisely
  // **what they still have left**, and that is exactly the half being thrown
  // away. The data was always there: measurements show both sides carry
  // COMBATANT_INFO (75–79 talents), and extractMajorCooldowns filters enemies
  // by talent and emits [UNUSED] markers just the same — the enemy path simply
  // never called it.
  //
  // Only the render layer changes; enemyCDTimeline is untouched: its
  // offensiveCDs also feed the burst windows and [ENEMY CD] timeline events,
  // and those **must stay cast-driven** — never-cast CDs must not leak in.
  const enemyCooldowns = (enemies ?? []).map((e) => ({
    player: e,
    cds: extractMajorCooldowns(e as ICombatUnit, combat, {
      withBaselineOnly: true,
    }),
  }));
  const enemyCDTimeline = reconstructEnemyCDTimeline(
    enemies,
    combat,
    owner,
    friends,
  );
  // Annotate defensive timing labels now that we have the enemy CD timeline
  annotateDefensiveTimings(
    cooldowns,
    owner,
    combat,
    enemyCDTimeline as IEnemyCDTimelineForTiming,
  );
  teammateCooldowns.forEach(({ player, cds }) =>
    annotateDefensiveTimings(
      cds,
      player,
      combat,
      enemyCDTimeline as IEnemyCDTimelineForTiming,
    ),
  );
  // D4 (user ruling 2026-10-10): `pressureWindows` is the list every reader
  // below gets — `computePressureWindows`'s own return, the first five of
  // the walk — and `pressureWindowsNotListed` the windows of the listing
  // threshold or more that the same walk kept past the cap. The timeline
  // alone reads the second: its legend (one line counting them) and `next
  // spike in Ns` (fact7 D50, which window is next is not a question of size).
  const { listed: pressureWindows, notListed: pressureWindowsNotListed } =
    selectPressureWindows(friends, combat, {
      notListedMinDamage: DMG_SPIKE_THRESHOLD,
    });
  const healingGaps = healer
    ? detectHealingGaps(owner, friends, enemies, combat, {
        // the same bound as the healing-gap menu line (B137: no gap past the
        // deciding death) — the timeline's [INACTIVITY] read the match end
        playableEndMs: playableEndMs(combat, Object.values(combat.units ?? {})),
        ...(options.rawStreams ? { rawStreams: options.rawStreams } : {}),
      })
    : [];
  const defensiveState = options.defensiveState ?? createRoundDefense();
  const killWindows = killWindowsTold(
    enemies,
    friends,
    combat,
    defensiveState,
  );
  // Pets/guardians on both sides (ownerId ∈ the matching players): both the CC
  // and the dispel pipelines need to see them
  const enemyPlayerIds = new Set(enemies.map((e) => e.id));
  const enemyPets = Object.values(combat.units ?? {}).filter(
    (u) => u.ownerId && enemyPlayerIds.has(u.ownerId),
  );
  const friendlyPets = Object.values(combat.units ?? {}).filter(
    (u) => u.ownerId && friends.some((f) => f.id === u.ownerId),
  );
  // Coverage-tail fix: pass pets from both sides — previously the main summary
  // had no pets, so a Felhunter's Devour Magic landed in no bucket at all, in
  // either direction (our purge / their purge).
  const dispelSummary = reconstructDispelSummary(
    friends,
    enemies,
    combat,
    friendlyPets,
    enemyPets,
  );
  // Mirror perspective: the enemy dispelling their own teammates (consumes the
  // same predicate, symmetric in both directions)
  const enemyDispelSummary = reconstructDispelSummary(
    enemies,
    friends,
    combat,
    enemyPets,
    friendlyPets,
  );
  const castFailedRows = options.rawStreams?.available
    ? options.rawStreams.castFailed
    : undefined;
  const ccTrinketSummaries = friends.map((p) =>
    analyzePlayerCCAndTrinket(p, enemies, combat, enemyPets, castFailedRows),
  );
  // BACKLOG #36(e): CC-break attribution. `analyzeCcBreaks` has carried the
  // full who-broke-whose-CC attribution since 2026-08-02 (the log's own ground
  // truth — SPELL_AURA_BROKEN_SPELL's src IS the breaker), but only the
  // desktop dashboard consumed it; the prompt never saw it. The teachable
  // bucket is friendlySquander: OUR damage breaking CC our side had landed on
  // an enemy, prefiltered to >= CC_BREAK_REPORT_MIN_REMAINING_S remaining.
  const ccBreakStats = analyzeCcBreaks(
    friends as ICombatUnit[],
    enemies as ICombatUnit[],
    combat,
    friendlyPets as ICombatUnit[],
    enemyPets as ICombatUnit[],
  );
  const outgoingCCChains = analyzeOutgoingCCChains(
    friends as ICombatUnit[],
    enemies as ICombatUnit[],
    combat,
  );
  // Critical windows are built here exactly once and shared by every
  // downstream HP consumer — see criticalWindows.ts.
  const criticalWindowSeconds = buildCriticalWindowSet({
    friendlyDeaths,
    enemyDeaths,
    pressureWindows,
    ccTrinketSummaries,
    matchDurationSeconds: durationSeconds,
  });
  // H18 (triage 2026-09-29): the seconds a crisis candidate can cite — every
  // friendly's crisis anchor, from the function the candidates themselves
  // call — each get a [STATE] tick.
  const crisisAnchorSeconds = new Set<number>();
  // H19: the windows a cd-hoarded line judges — [t, t + CD_HOARD_RESPONSE_S]
  // on a crisis point cd-hoarded can cite (dangerous, crisis unit not CC'd) —
  // in which the owner's casts on that unit are never folded away.
  const crisisUnfoldWindows: Array<{
    unitName: string;
    fromSeconds: number;
    toSeconds: number;
  }> = [];
  for (const f of friends) {
    try {
      for (const p of crisisDecisionPoints(f, combat)) {
        crisisAnchorSeconds.add(p.tSec);
        if (p.dangerous && !p.inCC)
          crisisUnfoldWindows.push({
            unitName: f.name,
            fromSeconds: p.tSec,
            toSeconds: p.tSec + CD_HOARD_RESPONSE_S,
          });
      }
    } catch {
      recordProductionFailure("buildMatchContext.crisisAnchors");
      /* no crisis points for this unit → no extra ticks */
    }
  }
  const healerUnit = friends.find((p) => isHealerSpec(p.spec)) as
    ICombatUnit | undefined;
  // Single-source orchestration (#4): hand the orchestrator the pieces already
  // computed here (alignedBurstWindows / ccTrinketSummaries / healerUnit) as
  // precomputed inputs instead of recomputing them — when the renderer passes
  // nothing, the same orchestrator takes its self-compute branch, so both
  // paths converge on the same analyzeHealerExposureAtBurst.
  const healerExposures = computeHealerExposureEvents(combat, {
    alignedBurstWindows: enemyCDTimeline.alignedBurstWindows,
    ccTrinketSummaries,
    healerUnit,
    friends,
    enemies,
  });

  // Feed the **resolved** cooldowns (the very values the [RES] ledger renders)
  // into the death block's availability test — otherwise the two places use
  // separate constants and one prompt states opposite conclusions about the
  // same cooldown (class D).
  const resolvedCdByUnit = new Map<string, Map<string, IMajorCooldownInfo>>();
  for (const { player, cds } of [
    { player: owner as ICombatUnit, cds: cooldowns },
    ...teammateCooldowns,
  ]) {
    const bySpell = new Map<string, IMajorCooldownInfo>();
    for (const cd of cds) bySpell.set(cd.spellId, cd);
    resolvedCdByUnit.set(player.id, bySpell);
  }

  const deathOutcome = buildDeathOutcomeSummary(
    {
      startTime: combat.startTime,
      endTime: combat.endTime,
      zoneId: combat.startInfo?.zoneId,
    },
    friends as ICombatUnit[],
    ccTrinketSummaries,
    // the ledger entry, or the same model for a spell outside it
    // (`unitCooldownEntry`, cooldown mastery round 2026-10-20)
    (unit, spellId) =>
      resolvedCdByUnit.get(unit.id)?.get(spellId) ??
      unitCooldownEntry(unit, combat, spellId),
    // death-kill F-M1: the missed-options tags ask the cannot-cast predicate
    enemySourceIds(enemies, allUnitsForPets),
    // an option the holder's pet casts is asked of the pet
    allUnitsForPets as ICombatUnit[],
  );
  const offensiveWaste = buildOffensiveWasteSummary(
    combat,
    friends as ICombatUnit[],
    enemies as ICombatUnit[],
  );

  // Signal 3: escalate missed purges that fell inside a friendly kill window
  annotateMissedPurgesWithKillWindows(
    dispelSummary.missedPurgeWindows,
    ...killWindows.ways,
  );

  // Healer offense V1 (slack-gated facts) — healer log owners only
  // CC-received summaries for every enemy (2026-07-18 coverage fix): CC our
  // side (teammates/pets) landed on enemies used to be visible only through
  // cast lines inside the major-CD catalogue — the [CC ON ENEMY] aura lines
  // fill that in, under the same predicate as [CC ON TEAM]
  // (analyzePlayerCCAndTrinket).
  const enemyCCSummaries = enemies.map((e) =>
    analyzePlayerCCAndTrinket(
      e as ICombatUnit,
      friends as ICombatUnit[],
      combat,
      friendlyPets,
      castFailedRows,
    ),
  );
  const enemyHealerUnit = enemies.find((e) => isHealerSpec(e.spec));
  const enemyHealerCCSummary = enemyHealerUnit
    ? enemyCCSummaries[enemies.indexOf(enemyHealerUnit)]
    : undefined;
  const ownerPurgeTimes = dispelSummary.ourPurges
    .filter((p) => p.sourceName === owner.name)
    .map((p) => p.timeSeconds);
  const healerOffense = healer
    ? buildHealerOffenseSummary(
        combat,
        owner,
        friends as ICombatUnit[],
        enemies as ICombatUnit[],
        killWindows.printed,
        enemyCDTimeline,
        enemyHealerCCSummary?.ccInstances ?? [],
        ownerPurgeTimes,
        enemyHealerCCSummary?.drHistoryOnly ?? [],
        enemyHealerCCSummary,
        killWindows.ways.flat(),
      )
    : null;

  const matchArchetype = computeMatchArchetype(
    friends as ICombatUnit[],
    enemies as ICombatUnit[],
    combat,
    ccTrinketSummaries,
    enemyCDTimeline.alignedBurstWindows,
    healerExposures,
  );

  // ── ARCHETYPE INJECTION ──────────────────────────────────────────────────
  // Classify this match into a global game-situation archetype and produce a
  // [MATCH TYPE: label] header. Returns '' for unsupported brackets, short
  // rounds (<30s), or noise clusters (one-sided fast wins).
  const ownTeamCCEventsTotal = outgoingCCChains.reduce(
    (s, c) => s + c.applications.length,
    0,
  );
  const archetypeHeader = buildArchetypeInjectionHeader(
    combat.startInfo.bracket,
    {
      burstWindowCount: matchArchetype.burstWindowCount,
      ccEventsPerMinute: matchArchetype.ccEventsPerMinute,
      tunnelScore: matchArchetype.friendlyDamageShare[0]?.share ?? 0,
      peakBurstScore: matchArchetype.peakBurstScore,
      criticalOrExposedBurstWindows:
        matchArchetype.criticalOrExposedBurstWindows ?? 0,
      durationSeconds,
      ownTeamCCPerMin:
        durationSeconds > 0 ? (ownTeamCCEventsTotal / durationSeconds) * 60 : 0,
      burstWindowQuality: { low: 0, moderate: 0, high: 0, critical: 0 },
      enemyMeleeCount: matchArchetype.enemyMeleeCount,
      enemyRangedCount: matchArchetype.enemyRangedCount,
      setupStyle: "unknown",
      enemyTeamCCPerMin: 0,
      ownTeamSpecs: [],
      enemyTeamSpecs: [],
    },
  );

  // F15 iterations 1–3: owner engagement-state events from real X/Y coordinates
  // (STAYED_IN / KITED during enemy bursts, MISSED_PUSH, offensive CD out of range,
  // SPLIT_PUSH during committed pushes, HEALER_TRAINED camping detection).
  const ownerCCSummaryForPosition = ccTrinketSummaries.find(
    (s) => s.playerName === owner.name,
  );
  const positionEvents = computeOwnerPositionEvents({
    defensiveState,
    owner: owner as ICombatUnit,
    enemies: enemies as ICombatUnit[],
    combat,
    burstWindows: enemyCDTimeline.alignedBurstWindows,
    ownerCooldowns: cooldowns,
    ownerCCSummary: ownerCCSummaryForPosition,
    isHealer: healer,
    ownerIsMelee: isMeleeSpec(owner.spec),
    friends: friends as ICombatUnit[],
    offensiveWindows: wholeSpans(killWindows.printed),
    friendCCSummaries: ccTrinketSummaries,
    enemyCCSummaries,
    healerExposures,
    // B4 fix: hand the positioning analysis the same damage-spike windows the timeline's
    // [OFFENSIVE WINDOW]/[DMG SPIKE] headers render. Since ruling A′12 a spike names the
    // POSITIONING burst target only when it covers at least half of the line's span.
    spikeWindows: dmgSpikeWindowsOf(pressureWindows),
  });
  const positionLines = formatPositionEventsForContext(positionEvents);

  // Purge responsibility attribution
  // P-P5b = C: a scoped removal (Shattering Throw, an observed Arcane
  // Torrent) is named with what it removes — it is not a general purge.
  // Shiv's enrage scope is not stated (ruling P-P5b-land, 2026-10-02: it
  // never carries a line, so the clause was noise in every Rogue header).
  const scopedPurgeNote = (p: ICombatUnit): string =>
    scopedPurgeToolsOf(p, allUnitsForPets, petRoundEndMs)
      .filter((t) => t.scope !== "enrage")
      .map((t) => `${t.name}: ${t.note}`)
      .join("; ");
  // F16 retest (idx 50): a warlock's purge lasts while the Felhunter is the
  // pet out — a swap mid-round says when (`warlockPurgePetSpans`, the
  // missed-purge gate's own reading)
  const purgePetNote = (p: ICombatUnit): string => {
    const spans = warlockPurgePetSpans(
      p,
      allUnitsForPets,
      combat.startTime,
      petRoundEndMs,
    );
    if (!spans || spans.length === 0) return "";
    const whole = spans.some(
      (sp) => sp.fromSeconds <= 0 && sp.toSeconds >= durationSeconds,
    );
    if (whole) return "";
    const part = (sp: { fromSeconds: number; toSeconds: number }) =>
      sp.fromSeconds <= 0
        ? `until ${fmtTime(sp.toSeconds)}`
        : sp.toSeconds >= durationSeconds
          ? `from ${fmtTime(sp.fromSeconds)}`
          : `${fmtTime(sp.fromSeconds)}–${fmtTime(sp.toSeconds)}`;
    return ` (Felhunter out ${spans.map(part).join(", ")})`;
  };
  const ownerCanPurge = canOffensivePurge(
    owner as ICombatUnit,
    allUnitsForPets,
    petRoundEndMs,
  );
  const ownerScopedNote = ownerCanPurge
    ? ""
    : scopedPurgeNote(owner as ICombatUnit);
  const teamPurgers = friends
    .filter((p) => p.id !== owner.id)
    .flatMap((p) => {
      if (canOffensivePurge(p as ICombatUnit, allUnitsForPets, petRoundEndMs))
        return [`${specToString(p.spec)}${purgePetNote(p as ICombatUnit)}`];
      const note = scopedPurgeNote(p as ICombatUnit);
      return note ? [`${specToString(p.spec)} (${note})`] : [];
    });

  const allTeamCDsWithSpec = teammateCooldowns.map(({ player, cds }) => ({
    player: player as ICombatUnit,
    spec: specToString(player.spec),
    cds,
  }));

  const tLines: string[] = [];
  if (archetypeHeader) {
    tLines.push(archetypeHeader);
    tLines.push("");
  }
  tLines.push("ARENA MATCH — ANALYSIS REQUEST");
  tLines.push("");
  tLines.push("MATCH FACTS");
  tLines.push(
    `  Spec: ${ownerSpec}${healer ? " (Healer)" : ""}  |  Bracket: ${combat.startInfo.bracket}  |  Result: ${resultStr}  |  Duration: ${fmtTime(durationSeconds)}${mapSuffix}`,
  );
  tLines.push(`  My team: ${myTeam}`);
  tLines.push(`  Enemy team: ${enemyTeam}`);
  // B21a: the lobby's matchmaking rating, when the log carries it
  tLines.push(...formatLobbyMmrFact(combat));
  tLines.push("");

  tLines.push("PURGE RESPONSIBILITY");
  tLines.push(
    `  Log owner (${ownerSpec}): ${ownerCanPurge ? `CAN offensive purge${purgePetNote(owner as ICombatUnit)}` : ownerScopedNote ? `CANNOT offensive purge, except ${ownerScopedNote}` : "CANNOT offensive purge"}`,
  );
  tLines.push(
    `  Team purgers: ${teamPurgers.length > 0 ? teamPurgers.join(", ") : "none"}`,
  );

  const baselineLines = formatSpecBaselines(
    ownerSpec,
    cooldowns,
    benchmarks,
    (owner as ICombatUnit).info?.personalRating,
  );
  if (baselineLines.length > 0) {
    tLines.push("");
    baselineLines.forEach((l) => tLines.push(l));
  }

  const dtpsLines = formatDTPSBaselines(
    friends.map((p) => specToString(p.spec)),
    benchmarks,
  );
  if (dtpsLines.length > 0) {
    tLines.push("");
    dtpsLines.forEach((l) => tLines.push(l));
  }

  tLines.push("");
  // the owner team's doses, the roster's rules (fact1215 R11)
  formatDampeningForContext(
    combat.startInfo.bracket,
    friends as ICombatUnit[],
    combat.startTime,
    combat.endTime,
    [...friends, ...enemies] as ICombatUnit[],
  ).forEach((l) => tLines.push(l));

  // The timeline path returns early and never reaches the critical-moments render
  // section below — the healer_offense block must be emitted in BOTH paths.
  if (healerOffense) {
    const healerOffenseTimelineLines =
      formatHealerOffenseForContext(healerOffense);
    if (healerOffenseTimelineLines.length > 0) {
      tLines.push("");
      tLines.push("<healer_offense>");
      healerOffenseTimelineLines.forEach((l) => tLines.push(l));
      tLines.push("</healer_offense>");
    }
  }

  // Computed once: the <burst_ledger> block numbers these bursts (`Burst #i+1`)
  // and the CC USE bookmarks cite them by that number (GH #77).
  const ownerBurstLedger = healer
    ? []
    : analyzeBurstLedger(
        owner as ICombatUnit,
        friends.filter((p) => p.id !== owner.id) as ICombatUnit[],
        enemies as ICombatUnit[],
        combat,
        defensiveState,
      );

  // DPS owner (D2): the burst-ledger block — the counterpart of
  // healer_offense. Its predicates are exactly the ones the report card uses
  // (analyzeBurstLedger / auditWindowTargeting / analyzeKickAudit); a healer
  // owner never enters this branch, so healer prompts are byte-identical.
  // the ledger's `Kicks:` line can carry a `JUKED by fake` label the
  // timeline has no row for: the timeline prints the label's legend for it
  let jukedByFakeInLedger = false;
  let kickHitNothingInLedger = false;
  if (!healer) {
    options.onBurstLedger?.(ownerBurstLedger);
    const ledgerLines = formatBurstLedgerForContext(
      ownerBurstLedger,
      auditWindowTargeting(
        owner as ICombatUnit,
        wholeSpans(killWindows.printed),
        enemies as ICombatUnit[],
        combat,
      ),
      analyzeKickAudit(
        owner as ICombatUnit,
        enemies as ICombatUnit[],
        combat,
        options.rawStreams,
      ),
      // a player by the name this block uses everywhere; a summon as
      // `<owner>'s <kind>`, the timeline's own [KICK] wording, never by its
      // unit name (localized on a non-English client)
      (name, unitId) => {
        if (unitId.startsWith("Player-")) return name;
        const allUnits = Object.values(combat.units) as ICombatUnit[];
        const summonOwner = resolveSummonOwner({
          allUnits,
          friends: friends as ICombatUnit[],
          enemies: enemies as ICombatUnit[],
          name,
          sourceId: unitId,
        });
        const kind = summonKindOf(
          unitId,
          allUnits.find((u) => u.id === unitId),
        );
        return summonOwner ? `${summonOwner.name}'s ${kind}` : `a ${kind}`;
      },
    );
    jukedByFakeInLedger = ledgerLines.some((l) =>
      l.includes(JUKED_BY_FAKE_HEAD),
    );
    kickHitNothingInLedger = ledgerLines.some(
      (l) => l.includes("Kicks: ") && l.includes(KICK_HIT_NOTHING),
    );
    if (ledgerLines.length > 0) {
      tLines.push("");
      tLines.push("<burst_ledger>");
      ledgerLines.forEach((l) => tLines.push(l));
      tLines.push("</burst_ledger>");
    }
    // GH #31 ③ (2026-09-02, user-ruled): the DPS view gets the kill-window
    // facts too — a lean block sharing the healer view's span set and the
    // SAME gate-facts computer (killWindowFacts.ts), without the healer-only
    // owner-CC/slack fields. Same [VULNERABLE] accountability gate.
    const kwLines = buildDpsKillWindowLines(
      killWindows.printed,
      enemies as ICombatUnit[],
      createKillWindowFactsComputer(
        combat,
        friends as ICombatUnit[],
        enemies as ICombatUnit[],
      ),
    );
    if (kwLines.length > 0) {
      tLines.push("");
      tLines.push("<kill_windows>");
      tLines.push(
        "KILL WINDOWS (enemy vulnerability spans — team facts, not verdicts):",
      );
      // fact1215 R7: what "defenseless" reads (2026-10-13: it says nothing
      // was UP). User rulings 2026-10-20 (fact1215 retest idx 54 / 60): a
      // ready Alter Time and an unpressed kit defensive are in hand. fact2 C1
      // (user ruling 4, 2026-10-20): the floor the span applies to an ally's
      // external (`isBelowWallFloorExternal`) is said.
      // User ruling 1 (2026-10-28, fact6 F20): an own shield counts when a press
      // put it up (`ownPressedShieldSpansMs`); a passive talent absorb does not.
      // User ruling 2026-10-30 (fact7 D37): so does an ally's pressed shield.
      tLines.push(
        `  \`defenseless a–b\` = nothing of these was up on the target: its own wall, immunity or absorb shield (a Power Word: Shield / Void Shield it put on itself too, and a talent's shield that came with one of its presses — not a passive talent absorb such as Divine Aegis or Soul Leech), an absorb shield an ally pressed on it, an ally's external on it, an Intervene, Roar of Sacrifice, Mass Invisibility or Phase Shift on it while its aura was up (not one under the ${MITIGATION_AURA_MIN_PCT}% wall floor — ${allyCopyLegendPhrase()} does not count), an area save it carried; and every major defensive it held was on cooldown — each one it pressed this round, a rewind (Alter Time) counting while it is back. A unit whose kit holds a major defensive with no successful cast logged this round ([UNUSED]) — not a heal, not one it can only give an ally — has it in hand all round and is never defenseless. A heal is not counted.`,
      );
      if (kwLines.some(hasTeamAbsorbedClause))
        tLines.push(TEAM_DAMAGE_ABSORBED_LEGEND);
      if (kwLines.some(hasPressOnlyTag)) tLines.push(PRESS_ONLY_LEGEND);
      kwLines.forEach((l) => tLines.push(l));
      tLines.push("</kill_windows>");
    }
  }

  tLines.push("");
  const {
    text: loadoutText,
    playerIdMap,
    enemyIdMap,
  } = buildPlayerLoadout(
    owner as ICombatUnit,
    ownerSpec,
    cooldowns,
    allTeamCDsWithSpec,
    enemyCDTimeline,
    enemies as ICombatUnit[],
    enemyCooldowns,
    combat,
    // FT F09: the owner's refused presses, for `[UNUSED — pressed N×, refused:
    // …]` — up to the round's end or the owner's own death (a key pressed
    // while dead or between rounds is not a press of a button they had)
    options.rawStreams?.available
      ? {
          castFailed: options.rawStreams.castFailed,
          untilS:
            (Math.min(
              roundEndMs(combat),
              ...(owner.deathRecords ?? []).map((d) => d.timestamp),
            ) -
              combat.startTime) /
            1000,
        }
      : undefined,
  );
  tLines.push(loadoutText);

  // Low-pressure guard note: in a round where the owner was never pressured,
  // the [UNUSED] defensive tags in the loadout are not a teaching point (same
  // predicate as the cd-waste candidate gate, see
  // lowPressureUnusedDefensiveNote).
  const ownerBars = castBarStartsInRound(owner as ICombatUnit, combat);
  // fact4 D45 (63d13f66 r3): a press the game refused (Nature's Swiftness ×10,
  // all "can't do that while stunned") is no hold either — the owner's own
  // refused rows of the cooldown, by id or English name
  const refusedPressesOf = (cd: { spellId: string; spellName: string }) =>
    (options.rawStreams?.available ? options.rawStreams.castFailed : []).filter(
      (h) =>
        h.unitGuid === owner.id &&
        (String(h.spellId) === cd.spellId ||
          getEnglishSpellName(String(h.spellId), h.spellName) === cd.spellName),
    ).length;
  const unusedNoteTimeline = lowPressureUnusedDefensiveNote(
    cooldowns,
    matchMinHpPct(owner as ICombatUnit, combat),
    (cd) =>
      castBarsOfCooldown(ownerBars, owner as ICombatUnit, cd as never).length +
      refusedPressesOf(cd),
  );
  if (unusedNoteTimeline) tLines.push(unusedNoteTimeline);

  // Healer exposure at burst windows (LoS/pillar + DR + trinket state). The enemy CC kit
  // is static for the match, so it is stated once here as match-level context; the
  // per-window entries are merged inline into the timeline below so each exposure sits
  // chronologically next to the burst it belongs to (2026-07-09 week-eval:
  // inferenceScaffolding regression from the after-timeline block position).
  // cc-dr F-KT1: name the healer when the log owner is not the healer
  const kitHealerLabel =
    healerUnit && healerUnit.id !== owner.id
      ? `${playerIdMap.get(healerUnit.name) ?? healerUnit.name.split("-")[0]}(${abbrevSpec(specToString(healerUnit.spec))})`
      : undefined;
  // FT R03 (user ruling 2026-10-11): the kit is the burst-window threats ∪
  // every control that landed on that healer this round — the healer's own
  // instances of the summaries the [CC ON TEAM] lines are printed from
  // fact11 D5: …and the silences its [SILENCE] lines print — the same two
  // readings (`silenceIntervalsInRound` from the other side and its summons,
  // the owner's `unloggedSilencesOnOwner`)
  const kitSilencesOn = (unit: ICombatUnit) => {
    const units = Object.values(combat.units) as ICombatUnit[];
    const attackerIds = new Set(enemies.map((e) => e.id));
    for (const u of units)
      if (u.ownerId && attackerIds.has(u.ownerId)) attackerIds.add(u.id);
    const endMs = roundEndMs(combat);
    return {
      startMs: combat.startTime,
      landed: [
        ...silenceIntervalsInRound(unit, attackerIds, endMs).map((x) => ({
          atMs: x.from,
          spellId: x.spellId,
          spellName: getEnglishSpellName(x.spellId, x.spellName),
          sourceId: x.srcUnitId,
        })),
        ...(unit.id === owner.id
          ? unloggedSilencesOnOwner({
              owner: unit,
              allUnits: units,
              enemies: enemies as ICombatUnit[],
              matchStartMs: combat.startTime,
              roundEndAtMs: endMs,
              rawStreams: options.rawStreams,
            }).map((x) => ({
              atMs: x.castMs,
              spellId: x.spellId,
              spellName: x.spellName,
              sourceId: x.srcId,
            }))
          : []),
      ],
    };
  };
  const kitHealerSummary = healerUnit
    ? ccTrinketSummaries.find((s) => s.playerName === healerUnit.name)
    : undefined;
  const enemyCCKitLines = formatEnemyCCKitHeader(
    healerExposures,
    kitHealerLabel,
    kitHealerSummary
      ? landedControlsForKit(
          kitHealerSummary,
          enemies as ICombatUnit[],
          Object.values(combat.units) as ICombatUnit[],
          healerUnit ? kitSilencesOn(healerUnit) : undefined,
        )
      : undefined,
    healerUnit
      ? aimedControlsForKit(
          healerUnit,
          enemies as ICombatUnit[],
          combat.startTime,
          roundEndMs(combat),
          Object.values(combat.units) as ICombatUnit[],
        )
      : undefined,
  );
  if (enemyCCKitLines.length > 0) {
    tLines.push("");
    enemyCCKitLines.forEach((l) => tLines.push(l));
  }

  // Mitigation audit / counterfactuals (#17b Task4): extra lines attached to
  // [DEATH]. Every number is consumed from the three single-source functions
  // in Task1's counterfactual.ts — this code only fetches and formats, it
  // never re-derives mitigated/saved damage. deathS is anchored to fmtTime's
  // render grid (toRenderSecond, i.e. Math.floor) — the gate predicate is
  // the spec: the adjacent [DEATH] line and the HP trace use the same whole
  // second, so the counterfactual window's sampling instant must not quietly
  // drift off the rendered death second.
  //
  // atSeconds **must** be passed in by the caller
  // (emitFriendlyDeathEntries) for that specific death; this function must
  // not guess it by doing friendlyDeaths.find() on victimName — when the same
  // player dies twice within one combat, find() only ever hits the first
  // record, so the second death would render the first death's
  // mitigation/counterfactual numbers (a critical bug caught in the
  // 2026-07-30 review).
  const counterfactualOf = (
    victimName: string,
    atSeconds: number,
  ): { auditLines: string[]; decisiveLines: string[] } => {
    const victim = friends.find((f) => f.name === victimName);
    if (!victim) return { auditLines: [], decisiveLines: [] };
    const deathS = toRenderSecond(atSeconds);

    const victimCds =
      victim.id === owner.id
        ? cooldowns
        : (teammateCooldowns.find((tc) => tc.player.id === victim.id)?.cds ??
          []);
    const victimCcSummary = ccTrinketSummaries.find(
      (s) => s.playerName === victimName,
    );
    const missedExternals =
      deathOutcome.events.find(
        (e) =>
          e.deadPlayer === victimName && Math.abs(e.atSeconds - atSeconds) < 1,
      )?.missedExternals ?? [];

    const audit = computeMitigationAudit(
      victim,
      combat,
      deathS,
      atSeconds,
      defensiveState,
    );
    const decisiveHits = [
      ...(victimCcSummary
        ? computeUnusedSelfCounterfactuals(
            victim,
            victimCds,
            victimCcSummary,
            combat,
            deathS,
          )
        : []),
      ...computeMissedExternalCounterfactuals(
        missedExternals,
        victim,
        combat,
        deathS,
      ),
    ];

    // Independent-accounting disclosure (form A, #17b Task4 review
    // Important #2): each row is computed on its own and overlapping windows
    // are not modelled as stacking — the card header already carries the
    // Chinese version of this note, but the prompt side was missing the same
    // sentence, so it is added here (only when there really are audit rows).
    const auditLines = audit.rows.map(formatMitigationAuditLine);
    return {
      auditLines:
        auditLines.length > 0
          ? [MITIGATION_AUDIT_INDEPENDENT_NOTE, ...auditLines]
          : auditLines,
      decisiveLines: decisiveHits.map(formatDecisiveCounterfactualLine),
    };
  };

  // [BURST ANSWERED] context lines (GH #60 follow-up, 2026-09-01). Computed
  // here — the timeline builder has no `combat` — and handed to the timeline
  // as data, so "a burst window" stays the one definition the
  // slow-defensive-response candidate and the corpus reference table share.
  // `friendlyReaction` is the owner's, exactly as `candidateFindings` passes
  // it. Fails silently: an uncomputable engine ⇒ no lines, never a broken
  // timeline (same posture as [ROOT] below).
  let burstWindows: BurstWindowDecisionPoint[] = [];
  try {
    burstWindows = burstWindowDecisionPoints(combat, {
      friendlyReaction: owner?.reaction,
    });
  } catch {
    recordProductionFailure("buildMatchContext.burstWindows");
    /* no burst windows → no [BURST ANSWERED] lines */
  }

  // [CD PRIOR] context lines (GH #54 (f) / BACKLOG #38 (a)(h), user ruling
  // 2026-09-04 option 1). Healer owners only — the cohort table is built from
  // healer rounds. The cohort is the owner's spec × hero tree, resolved
  // through the SAME two functions the corpus scan keyed the table with
  // (`specToString` → ownerSpec, `heroBuildGroupOf`); a table with no cell
  // for this cooldown simply yields no episode. Fails silently like the
  // burst windows above.
  let cdPriorEpisodes: CdPriorHoldEpisode[] = [];
  const cdPriorCohort = {
    spec: ownerSpec,
    heroTree: heroBuildGroupOf(owner?.info?.talents),
  };
  if (healer) {
    try {
      cdPriorEpisodes = cdPriorHoldEpisodes(owner, combat, (spellId) =>
        lookupCdTriggerPrior(
          cdPriorCohort.spec,
          cdPriorCohort.heroTree,
          spellId,
        ),
      );
    } catch {
      recordProductionFailure("buildMatchContext.cooldownPrior");
      /* no cohort reference → no [CD PRIOR] lines */
    }
  }

  // [STACKED DEFENSIVES] fact lines (GH #95, 2026-09-17): two major
  // defensives from two players on one friendly, owner-anchored. Fails
  // silently like the two producers above.
  let stackedDefensives: StackedDefensivePair[] = [];
  try {
    stackedDefensives = stackedDefensivePairs(owner, combat, defensiveState);
  } catch {
    recordProductionFailure("buildMatchContext.stackedDefensives");
    /* no aura intervals → no [STACKED DEFENSIVES] lines */
  }

  // Computed once: the [KILL ATTEMPTS] block renders these attempts and the
  // QUICK FOLLOW-UPS lines cite them by span (GH #69). The follow-ups are
  // picked before the timeline so it keeps the selected CC's [CC ON ENEMY]
  // line — the aura evidence the gate checks (an owner's tracked CC otherwise
  // renders on its [YOU] [CC] cast line only).
  const killAttempts = extractKillAttempts(
    friends,
    enemies as ICombatUnit[],
    combat,
    defensiveState,
  );
  const forcedFollowUps = forcedTrinketFollowUps({
    owner: owner as ICombatUnit,
    enemyCC: enemyCCSummaries,
    killAttempts,
  });

  // the timeline's own cut (`addEntry`): nothing after the round's end.
  // The exposure and root lines are merged in after it was built and went
  // past it (T85, wide s2/186 r6: a `[HEALER EXPOSURE]` at 1:28, a second
  // after the deciding death, listing the dead hunter's controls)
  const insertRoundEndS = (roundEndMs(combat) - combat.startTime) / 1000;
  const exposureInRound = healerExposures.filter(
    (e) => e.atSeconds <= insertRoundEndS,
  );
  // [ROOT] context facts (GH #24, 2026-08-30): roots whose target could not
  // reach anyone for >= ROOT_UNREACHABLE_MIN_S. Computed before the
  // timeline so its legend knows whether a line will be merged in.
  let rootInstances: ReturnType<typeof computeRootReachability> = [];
  try {
    rootInstances = computeRootReachability(
      combat,
      [...(friends as ICombatUnit[]), ...(enemies as ICombatUnit[])],
      Object.values(combat.units) as ICombatUnit[],
    );
  } catch {
    recordProductionFailure("buildMatchContext.rootReach");
    /* no positions → no root facts */
  }
  // GH #70 (2026-09-24): what a team's HP did while its healer was kicked or
  // CC'd — observable consequences the findings prompt may now state. Printed
  // after the timeline, computed before it so its legend knows whether one of
  // these lines says the round ended.
  const conseqLines = formatObservedConsequences({
    combat,
    friends: friends as ICombatUnit[],
    enemies: enemies as ICombatUnit[],
    friendlyCC: ccTrinketSummaries,
    enemyCC: enemyCCSummaries,
    labels: unitLabeler(
      [...friends, ...enemies] as ICombatUnit[],
      playerIdMap,
      enemyIdMap,
    ),
  });
  const timelineTextRaw = buildMatchTimeline({
    rangedIntoEvasion: offensiveWaste.rangedIntoEvasion,
    roundEndStatedOutsideTimeline: conseqLines.some(statesRoundEnd),
    // GH #225 R4: the legend line of the exposure label
    healerExposureLinesRendered: exposureInRound.length > 0,
    // question 20 (B): the legend of a [ROOT] line's `in N sampled seconds`
    jukedByFakeInLedger,
    kickHitNothingInLedger,
    rootLinesRendered: rootInstances.some(
      (r) => r.significant && r.atSeconds <= insertRoundEndS,
    ),
    rawStreams: options.rawStreams,
    // FT-T16 D15 "2b": the bars CC USE's `cast bar started N×` counts
    ownerControlCastBars: ownerControlCastBars(owner as ICombatUnit, combat),
    owner: owner as ICombatUnit,
    ownerSpec,
    ownerCDs: cooldowns,
    teammateCDs: allTeamCDsWithSpec,
    enemyCDTimeline,
    ccTrinketSummaries,
    ccBreakEvents: ccBreakStats.friendlySquander,
    dispelSummary,
    enemyDispelSummary,
    enemyCCSummaries,
    keepOwnerCcOnEnemy: forcedFollowUps,
    friendlyDeaths,
    enemyDeaths,
    pressureWindows,
    pressureWindowsNotListed,
    healingGaps,
    friends: friends as ICombatUnit[],
    enemies: enemies as ICombatUnit[],
    allUnits: Object.values(combat.units),
    zoneId: combat.startInfo?.zoneId,
    combat,
    matchStartMs: combat.startTime,
    matchEndMs: combat.endTime,
    isHealer: healer,
    playerIdMap,
    enemyIdMap,
    outgoingCCChains,
    bracket: combat.startInfo.bracket,
    stasisEvents,
    // FT-T10: the [STATE] tick's `unit:ghost` input, never passed before
    spiritOfRedemptionIntervals: [...friends, ...enemies]
      .map((player) => ({
        player: player as ICombatUnit,
        intervals: extractSpiritOfRedemptionIntervals(player, combat),
      }))
      .filter((x) => x.intervals.length > 0),
    criticalWindowSeconds,
    crisisAnchorSeconds,
    crisisUnfoldWindows,
    counterfactualOf,
    defensiveState,
    burstWindows,
    cdPriorEpisodes,
    cdPriorCohort,
    stackedDefensives,
    // GH #176: the presses no list names, on the shared cooldown model
    offListPresses: [
      ...extractOffListPresses(
        [...friends, ...enemies] as ICombatUnit[],
        combat,
        roundEndMs(combat),
      ),
      // T625 (ruling R177): an enemy roster area control that hit nobody
      ...extractHitNobodyControlPresses(
        enemies as ICombatUnit[],
        combat,
        roundEndMs(combat),
      ),
    ].sort((a, b) => a.timeSeconds - b.timeSeconds),
  } as BuildMatchTimelineParams);
  const { timelineText, positionLines: positionLinesXref } =
    applyLegendCrossRefs(timelineTextRaw, positionLines);

  // Merge each per-window exposure entry into the timeline at its timestamp so the
  // cause (burst + exposure state) sits next to its effects (CC landing, damage,
  // defensive responses) instead of in a block after the timeline.
  // FT board item (user ruling 2026-10-09): the roster label of a player
  // NAME (`4(RShaman)`) — the [HEALER EXPOSURE] pillar hint and the [ROOT]
  // line printed raw character names. An unknown name stays as it is.
  // The timeline's own builder (`rosterLabelByName`, the tag keyed on the
  // resolved id) — predicate-index 2026-10-09: this was a third builder
  // that looked the full name up alone.
  const rosterUnits = [
    ...(friends as ICombatUnit[]),
    ...(enemies as ICombatUnit[]),
  ];
  const friendlyLabel = rosterLabelByName(rosterUnits, playerIdMap);
  const enemyLabel = rosterLabelByName(rosterUnits, enemyIdMap);
  const rosterLabelOfUnit = (u: ICombatUnit): string =>
    (u.reaction === CombatUnitReaction.Friendly ? friendlyLabel : enemyLabel)(
      u.name,
    ) ?? u.name.split("-")[0]!;
  const rosterLabelOfName = (name: string): string => {
    const u = rosterUnits.find((x) => x.name === name);
    return u ? rosterLabelOfUnit(u) : name;
  };
  const exposureInserts = formatHealerExposureEntries(
    exposureInRound,
    rosterLabelOfName,
  ).map((entry) => ({
    atSeconds: entry.atSeconds,
    line: `${fmtTime(entry.atSeconds)}  ${entry.line}`,
  }));
  // The [ROOT] lines (`rootInstances` above). Same merge path as exposure.
  let rootInserts: Array<{ atSeconds: number; line: string }> = [];
  try {
    rootInserts = formatRootReachabilityEntries(
      rootInstances,
      owner.id,
      // cc-dr F-RT1: the roster label of a cast target (`4(RShaman)`)
      (id) => {
        const u = rosterUnits.find((x) => x.id === id);
        return u ? rosterLabelOfUnit(u) : id;
      },
      rosterLabelOfName,
      true,
    ).map((entry) => ({
      atSeconds: entry.atSeconds,
      line: `${fmtTime(entry.atSeconds)}  ${entry.line}`,
    }));
  } catch {
    recordProductionFailure("buildMatchContext.rootEntries");
    /* no positions → no root facts */
  }
  // (the round-end cut: `insertRoundEndS` above)
  tLines.push("");
  tLines.push(
    mergeTimestampedLines(
      timelineText.split("\n"),
      [...exposureInserts, ...rootInserts].filter(
        (e) => e.atSeconds <= insertRoundEndS,
      ),
    ).join("\n"),
  );

  if (positionLinesXref.length > 0) {
    tLines.push("");
    positionLinesXref.forEach((l) => tLines.push(l));
  }

  // R1 (E2E regression fix): the death-outcome block — externals a teammate
  // had available but never used at your death (Pain Suppression / Lay on
  // Hands) plus immunities the victim still had up. This block used to be
  // appended only on the sparse path below, so the timeline branch never
  // rendered it before returning here (measured in E2E: 139 matches before →
  // 0 after).
  const deathOutcomeBlockTimeline = formatDeathOutcomeForContext(deathOutcome);
  if (deathOutcomeBlockTimeline) {
    tLines.push("");
    tLines.push(deathOutcomeBlockTimeline);
  }

  // R3 (E2E regression fix): the block for offensive abilities thrown into
  // immunities/DR. This block, too, used to be appended only on the sparse
  // path below.
  const offensiveWasteBlockTimeline =
    formatOffensiveWasteForContext(offensiveWaste);
  if (offensiveWasteBlockTimeline) {
    tLines.push("");
    tLines.push(offensiveWasteBlockTimeline);
  }

  // R4 (2026-08-20, the same sparse-only wiring bug as R1/R3 — third
  // instance of the class): the [KILL ATTEMPTS] block (v25, 740181f7) was
  // appended only on the sparse path below, so the production timeline
  // prompt NEVER rendered it — measured on the own library: 0/146 timeline
  // contexts contained the block while the attempt-into-trinket CANDIDATE
  // (menu path, independent) worked, which is why the 2026-08-19 smoke
  // passed without noticing. Wired here alongside the v2 burst anchor.
  // `killAttempts` is computed once, before the timeline (GH #69).
  {
    const attemptLines = formatKillAttemptsForContext(
      killAttempts,
      (enemies as ICombatUnit[]).flatMap((e) => {
        const r = (e.deathRecords ?? []).find(
          (d) =>
            d.timestamp >= combat.startTime && d.timestamp <= combat.endTime,
        );
        return r ? [(r.timestamp - combat.startTime) / 1000] : [];
      }),
    );
    if (attemptLines.length > 0) {
      tLines.push("");
      attemptLines.forEach((l) => tLines.push(l));
    }
  }

  // the [CONSEQ] section (`conseqLines`, computed before the timeline)
  if (conseqLines.length > 0) {
    tLines.push("");
    conseqLines.forEach((l) => tLines.push(l));
  }

  // GH #77 (2026-09-24): an instant CC a teammate (or the victim) had ready
  // on the main attacker before a friendly death — an option, not a verdict.
  {
    const peelLines = formatPeelOptions(
      peelOptionsForDeaths({
        combat,
        friends: friends as ICombatUnit[],
        enemies: enemies as ICombatUnit[],
        friendlyDeaths,
        enemyCC: enemyCCSummaries,
      }),
      unitLabeler(
        [...friends, ...enemies] as ICombatUnit[],
        playerIdMap,
        enemyIdMap,
      ),
    );
    if (peelLines.length > 0) {
      tLines.push("");
      peelLines.forEach((l) => tLines.push(l));
    }
  }

  // GH #77 part 2 (2026-09-24): the owner's CC counts; DPS owners also get at
  // most two event-linked review bookmarks — never a count of missed casts.
  {
    const ccUseLines = formatCcUse(
      ccUseSummary({
        combat,
        owner: owner as ICombatUnit,
        friends: friends as ICombatUnit[],
        enemies: enemies as ICombatUnit[],
        enemyCC: enemyCCSummaries,
        burstLedger: ownerBurstLedger,
        pressureWindows,
      }),
      unitLabeler(
        [...friends, ...enemies] as ICombatUnit[],
        playerIdMap,
        enemyIdMap,
      ),
    );
    if (ccUseLines.length > 0) {
      tLines.push("");
      ccUseLines.forEach((l) => tLines.push(l));
    }
  }

  // GH #69 (2026-09-24): an enemy trinket inside our kill attempt, then the
  // owner's own CC landing on them within 3 s — timeline-only credit.
  {
    const followUpLines = formatForcedTrinketFollowUps(
      forcedFollowUps,
      unitLabeler(
        [...friends, ...enemies] as ICombatUnit[],
        playerIdMap,
        enemyIdMap,
      ).enemy,
    );
    if (followUpLines.length > 0) {
      tLines.push("");
      followUpLines.forEach((l) => tLines.push(l));
    }
  }

  return tLines.join("\n");
}
