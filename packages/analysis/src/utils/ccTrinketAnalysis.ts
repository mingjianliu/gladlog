import {
  type AtomicArenaCombat,
  CombatExtraSpellAction,
  CombatUnitClass,
  CombatUnitReaction,
  ICombatUnit,
  type IMissEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import type { AccusedButton } from "../analysis/types";
import { BACKLASH_AURA_CC_TYPE } from "../data/backlashCc";
import {
  castAndEffectIds,
  castsOfEffectAura,
  effectAurasOfCast,
  effectAuraViaName,
} from "../data/castEffectAuras";
import {
  breakRemovesCc,
  ccBreakAbilityName,
} from "../data/ccBreakAbilities";
import { CHANNELED_SPELL_IDS } from "../data/channeledGenerated";
import { hardcastHealSpell } from "../data/kickPriorityHealSpells";
import { OFF_GCD_SPELL_IDS } from "../data/offGcdGenerated";
import {
  BREAK_RACIAL_SPELL_IDS,
  racialTrinketLockoutMs,
  SHARED_CD_RACIAL_SPELL_IDS,
} from "../data/racialAbilities";
import { SPELL_CATEGORIES } from "../data/spellCategories";
import {
  ccFullDurationSeconds,
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "../data/spellEffectData";
import { ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS } from "../data/spellIdLists";
import {
  immunityCoversSpell,
  immunityMechanics,
  isPhysicalSpell,
  schoolLockedBy,
  spellSchoolMask,
} from "../data/spellSchools";
import {
  ccSpellIds,
  disarmSpellIds,
  rootSpellIds,
  trinketSpellIds,
} from "../data/spellTags";
import { auraEndFromLog } from "./auraEndCause";
import {
  auraBreaksBeforeRemoved,
  dropAuraRebroadcasts,
  supersededAuraBreaks,
} from "./auraIntervals";
import {
  breakAbilityPresses,
  breakAbilityPressesUncached,
  breakAbilityPressEvidence,
} from "./breakAbilityPresses";
import { breakerOfBrokenRow } from "./brokenRowBreaker";
import { buffFullDurationForCaster } from "./buffDuration";
import {
  cannotCastIntervalsForSpells,
  castBlockingAuraAt,
  castBlockingAuraIntervals,
  coveredMsWithin,
  hardCcAuraAt,
  isSilenceOnlyAura,
  silenceIntervals,
} from "./cannotCastIntervals";
import {
  CAST_INTERRUPTED_REASONS,
  castBarOutcomesOf,
  completedBarMedianS,
} from "./castBarOutcomes";
import {
  CAST_MISS_WINDOW_MS,
  CONTROL_FAILED_MISS_TYPES,
  controlReachesPlayers,
  isControlCast,
  missBelongsToCast,
  missRowIsKickPart,
  reflectRowStatedAsControl,
} from "./castMissRows";
import { COPY_CAST_IDS } from "./castPress";
import { CAST_ROW_LAG_MAX_MS } from "./castRowLag";
import { ccLandingStateAt, ccLandingStateAtMs } from "./ccBreakAnalysis";
import {
  ccFullDurationForApplication,
  ccFullDurationForCaster,
  type ICcLandingState,
  NO_CC_LANDING_STATE,
} from "./ccDuration";
import { charmedAt } from "./charmedPlayer";
import {
  identityToken,
  mixFingerprint,
  mixFingerprintString,
  roundFingerprint,
  roundValue,
  unitTokens,
} from "./combatMemo";
import {
  STASIS_RELEASE_SPELL_ID,
  stasisReleasePressesMs,
  stasisReplayWindows,
} from "./combatStates";
import { isHealerSpec, specToString } from "./cooldowns";
import { ALLY_DISPEL_MATCH_TOLERANCE_S } from "./dispelAnalysis";
import {
  AOE_CC_LANDING_WINDOW_S,
  buildCcCategoryHistory,
  ccRecastBetween,
  ccRecastSplitsResend,
  computeIncomingDR,
  drDurationFactor,
  drEffectAurasOfCast,
  drLevelAtLanding,
  drScaledDurationSeconds,
  getDRCategory,
  hasNoDrFamily,
  IDRInfo,
  isDrHistorySource,
  matchPendingCcKey,
  reAppliedIsSameApplication,
} from "./drAnalysis";
import { holderFirstOwnActionAfterMs, IMMUNITY_IDS } from "./enemyDefensives";
import {
  interruptCasterAt,
  interruptCooldownRemainingMs,
  interruptForUnit,
  kickCastSpellId,
} from "./enemyInterrupts";
import {
  gapClosersAway,
  type GapCloserState,
  gapCloserStateOver,
  gapCloserUp,
} from "./gapClosers";
import {
  castAgainAfterGrounded,
  groundingRedirectsPerControl,
} from "./groundingRedirects";
import { kickLockoutSecondsFor } from "./kickLockout";
import { CJK_LEAK } from "./localizedText";
import { isLockLateOverrideCast } from "./lockLateOverride";
import {
  distanceBetween,
  getUnitPositionAtTime,
  longSpanSampleOffsetMs,
  longSpanSampleSpeedYdS,
  losBlockedOnBothReadings,
  positionSampleSpanMs,
} from "./losAnalysis";
import { isOvergrowthBundleRow, overgrowthSpentMs } from "./overgrowthBundle";
import { commandReflectRows, petCommands } from "./petCommands";
import {
  CC_MAX_PLAUSIBLE_RANGE_YARDS,
  INTERP_MAX_GAP_MS,
  LOS_SWEEP_GAP_MS,
  RUN_SPEED_YD_S,
} from "./positionSampling";
import { isNoPlayerPressRow } from "./pressRow";
import { recordProductionFailure } from "./productionDiagnostics";
import {
  type IPvpTrinketUse,
  MEDALLION_SPELL_ID,
  medallionHiddenPressLeadMs,
  medallionHiddenPressMs,
  pvpTrinketUses,
  trinketLockReadyAt,
  trinketUseRemainingSeconds,
} from "./pvpTrinketUses";
import type { CastFailedEvent } from "./rawStreams";
import type { RefusedPressVisibility } from "./refusedPressVisibility";
import { fmtTime, fmtWholeSeconds, toRenderSecond } from "./renderGrid";
import { RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { rootIntervalsOf } from "./rootReachability";
import { playableEndMs, roundEndMs, stillOnAtRoundEnd } from "./roundEnd";
import {
  BLESSING_OF_SANCTUARY_ID,
  sanctuaryRemovalPairs,
} from "./sanctuaryRemovals";
import {
  auraHoldsInPlace,
  baseCastSeconds,
  ccMechanicOf,
  isSchoolLockableCast,
  SNARED_MECHANIC,
} from "./spellMechanics";
import {
  RANGE_HITBOX_SLACK_YD,
  spellRadiusForCaster,
  spellRangeForCaster,
  spellRangeIsFloor,
  spellReachForCaster,
} from "./spellRange";
import {   both,
controlReading,   dropsUnknown,
  MAYBE,
  pressReadiness,
  PROVEN,
  type Readiness,
  type ReturnDate,
  type Say,
  sayingHeld,
  stackOn,
  stackReads,
STANDING,
  untold,
} from "./stackReadiness";
import { summonKindWord } from "./summonKind";
import { nonPlayerUnitKill, summonedAtMs } from "./summonLife";
import { interruptImmuneWindows } from "./talentBehaviors";
import { getTalentAvoidanceBuffs } from "./talentBehaviors";
import { DPS_TRINKET_CD_S, HEALER_TRINKET_CD_S } from "./trinketCooldown";
import { detectTrinketType, type TrinketType } from "./trinketType";
import {
  AURA_NATURAL_END_JITTER_S,
  deathTeardownWindowsMs,
  firstDeathMs,
  removedInDeathTeardown,
} from "./unitDeath";

export { detectTrinketType, type TrinketType };

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Window in ms within which a trinket cast is considered a direct response
 * to a CC application (applied then trinket used within this window).
 *
 * GH #34 batch 4 (2026-08-28), 300 matches / 3,130 trinket uses with a prior
 * CC: latency from the nearest prior CC — < 1 s 1,469 · 1–2 s 1,165 · 2–3 s 142
 * · 3–5 s 79 · 5–8 s 39 · 8–15 s 54 · ≥ 15 s 182 (p50 1.0 s, p90 3.6 s,
 * 91.2 % ≤ 5 s). The 5 s cut sits in the sparse tail after the 2 s mass, so
 * moving it ±2 s reclassifies < 4 % of uses. Measured, not official.
 */
const TRINKET_RESPONSE_WINDOW_MS = 5000;

/** How far back a SPELL_CAST_SUCCESS of the interrupted spell may sit and still
 * be the start of the channel a kick hit, when the spell logged no cast start
 * (instant-start channels: Void Torrent, Drain Soul). The longest PvP channels
 * run ~6–8 s; 10 s matches the cast-start lookback just above. */
export const CHANNEL_LOOKBACK_MS = 10_000;

/**
 * Minimum damage taken during a CC window for it to be considered a meaningful
 * missed trinket opportunity.
 *
 * GH #34 batch 4 (2026-08-28), same corpus, 10,322 `available_unused` CC
 * instances: damageTakenDuring < 10 k 4,746 · 10–20 k 1,051 · 20–30 k 798 ·
 * 30–50 k 1,085 · 50–100 k 1,156 · ≥ 100 k 1,486 (p50 13.6 k, p75 51.8 k,
 * p90 145 k). Share kept as "missed trinket": ≥ 20 k 43.8 % · **≥ 30 k
 * 36.1 %** · ≥ 50 k 25.6 % — a smooth region with no natural break, so the
 * threshold is an editorial cut on a continuum. (CCs where the trinket WAS
 * used show p50 2.7 k — the comparison is confounded by the trinket itself
 * cutting the window short.) Re-run the distribution before moving it.
 */
const SIGNIFICANT_CC_DAMAGE = 30_000;

/**
 * B111: tolerance window in ms for binding a trinket or racial break cast to an
 * active CC window (applyMs - toleranceMs <= castTs <= removeMs + toleranceMs).
 */
export const TRINKET_BREAK_TOLERANCE_MS = 250;

/**
 * How far AFTER a CC's removal a break cast may still be the thing that broke
 * it. Corpus (trinketBreakOrderScan, 605 archive files, 2026-09-26): of 6,017
 * Gladiator's Medallion casts, the CC removals cluster within ±25 ms of the
 * cast (1,461 in [−25, 0), 4,281 in [0, 25)); removals 25–500 ms BEFORE the
 * cast are a flat tail of 641 — the CC ended some other way first — and all
 * 219 damage breaks (SPELL_AURA_BROKEN / _SPELL) fall before the cast, 91 %
 * of them by more than 25 ms. The symmetric 250 ms let "used PvP trinket out
 * of Howl of Terror" name a Howl that Starsurge broke 152 ms earlier (round 2
 * W2f, dece). 50 ms kept every bin the trinket's own removal lands in;
 * the round-3 audit found 72 / 85 ms lags (fact3 D23 / D39) — the shared
 * `CAST_ROW_LAG_MAX_MS` (100 ms, measured), with a damage-broken or dispelled
 * removal excluded by the binder (`endedByLoggedCause`).
 */
export const TRINKET_BREAK_AFTER_REMOVAL_MS = CAST_ROW_LAG_MAX_MS;

// Position snapshots are event-driven; beyond this gap to the nearest snapshot
// the interpolated position is fabricated (unit idle/stealthed — worst in openers).
// T3 grounding guard: 8s allowed linear interpolation through the middle of a
// stealth/teleport sampling gap, fabricating positions that never existed (a
// full-corpus scan proved 16 fake distances, with a melee Cheap Shot labelled
// 17-21yd). Queries near either edge, within 1.5s, remain valid — on the
// nearer sample when the gap is wider than `MAX_INTERPOLATION_SPAN_MS` (T280);
// the middle of a gap is always suppressed (better to make no claim than a
// false one).
export const CC_POSITION_MAX_GAP_MS = INTERP_MAX_GAP_MS;
// A recomputed distance above CC_MAX_PLAUSIBLE_RANGE_YARDS is bad data and that
// distance is suppressed (100-match scan: 0:06 Sap "64.7yd", 0:11 Sleep Walk
// "54.7yd"). The threshold itself is a single-source export from
// positionSampling — the positioningScan gate's G6 imports the same number to
// verify this contract.

/**
 * Buffs/abilities that can cause a targeted CC cast to whiff (dodge, reflect, immunity,
 * untargetable). Maps the buff's spell ID → display name shown as the avoidance reason.
 * Seasonal maintenance: update IDs here when these abilities change.
 */
// Baseline (non-PvP-talent) immunity / reflect / untargetable buffs. NOTE: Fade (586) is intentionally NOT
// here — baseline Fade only drops threat. Talent-granted avoidance buffs (Phase Shift, the Shrouds, Blessing
// of Spellwarding, Peaceweaver, …) live in the B139 talentBehaviors catalog and are merged in below, so that
// catalog is the single source for PvP-talent behavior.
// DEFENSIVE-001 (2026-08-07, BACKLOG #18 second batch): exported so both the
// one-off occurrence-rate probe (packages/desktop/scripts/tmp-defensive-rates.mts,
// evaluated then deleted) and the real cc-avoidable candidate
// (candidateFindings.ts, via applicableCCAvoidanceIds below) consume this
// module's real avoidance table instead of hand-copying spell IDs
// (shared-predicate rule) — no behavior change to this file's own logic,
// additive only.
// 2026-08-21 S2 corpus scan (10,682 matches): removed old Bladestorm 389774 (227847 is the live cast id) — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
// 2026-08-23 completeness pass — the first one this table ever had ground truth
// for: `SPELL_MISSED`'s missType was parsed away until today, so "the game said
// IMMUNE" was unobservable. Discriminator (immuneCcScan.ts, 1200 S2 rounds):
// immuneRate(X) = CC-immune-with-X-up / (that + CC-landed-with-X-up). Real
// immunities sit at the top (Divine Shield 100%, Ice Block 100%, Precognition
// 95.3%); ambient buffs fall out on their own (a naive "any covering buff" scan
// ranks Power Word: Fortitude first, because targets always have buffs up).
// Three same-name variant ids were missing — the aura-id-rot class: for AMS the
// listed 48707 saw 12 immunes while the unlisted 444741 saw 108.
export const CC_AVOIDANCE_BUFF_SPELLS = new Map<string, string>([
  ["377362", "Precognition"],
  ["23920", "Spell Reflection"],
  ["354610", "Glimpse"],
  ["227847", "Bladestorm"],
  ["446035", "Bladestorm"], // variant id, immuneRate 90.8% (69/7)
  ["642", "Divine Shield"],
  ["1022", "Blessing of Protection"],
  ["45438", "Ice Block"],
  ["186265", "Aspect of the Turtle"],
  ["48707", "Anti-Magic Shell"],
  ["444741", "Anti-Magic Shell"], // variant id, immuneRate 65.9% (108/56) — the DOMINANT AMS id in S2
  ["410358", "Anti-Magic Shell"], // Spellwarden (ally-cast AMS), immuneRate 54.7% (29/24)
  ["421453", "Ultimate Penitence"], // Disc channel immunity, immuneRate 64.4% (38/21); has a real 240s CD so the cast-side kit gate works too
  // ── second batch, 3,300-round scan (entries below cleared n>=25 only at that
  // scale). Every one was dest-type checked: the aura lands on PLAYERS, which
  // rules out the summon confound that disqualified Healing Stream (5672,
  // 97.8% immuneRate but the aura sits on the CC-immune totem itself — the
  // totem's immunity, not the buff's) and the creature-side Deep Breath
  // variant 1236943. The Beast Within (357140) regressed below 50% at scale
  // (51.2% at n=41 was noise) — deliberately NOT listed.
  ["433874", "Deep Breath"], // Evoker flight, unstoppable while airborne; immuneRate 93.8% (76/5)
  ["357210", "Deep Breath"], // variant id, immuneRate 85.4% (41/7)
  // fact3 D27 (2026-10-21): Command Squadron 1252613 / 1261393 / 1261395
  // and Stretch Time 410355 are NOT listed — their immune rates (92.9–93.8%)
  // were Deep Breath's: one Deep Breath press applies all of them with
  // 433874, and DB2 gives them no immunity (no aura-77 mechanic mask, only
  // 433874 / 357210 carry 2360). Listed, Command Squadron (applied 1 ms
  // first) was named as the cause of a Fear the flight made immune
  // (422ba114-r0 0:49).
  ["443028", "Celestial Conduit"], // Monk channel immunity (same shape as Ultimate Penitence), immuneRate 62.5% (20/12); real 90s CD
  // corpusFactScan2 immunityTableForward (2026-10-22): auras up on a player
  // whose control logged IMMUNE with nothing listed explaining it, kept only
  // where DB2 gives the aura an all-school SCHOOL_IMMUNITY (aura 39, mask
  // 127): the unit inside a Freezing Trap / Imprison / Time Stop is immune
  // to the next control (rates n 4 / 3 / 3, 0 landed under them)
  ["203337", "Freezing Trap"],
  ["221527", "Imprison"],
  ["378441", "Time Stop"],
  // fact7 D61 (4f8a5947 1:57: Polymorph logged IMMUNE into Cloak of Shadows,
  // no cause on its line). The list's blind spot: Cloak carries no aura 39
  // of its own — DB2 aura 186 (spells miss the holder), school mask 126,
  // plus a 1 s trigger 35729. Forward check on DB2 (aura 186 or aura 39,
  // mask 126 / 127) × observedSpellIdsGenerated, unlisted then: this id,
  // Guardian of the Forgotten Queen 228050, Burrow 409293, Banish 710, and
  // Cyclone 33786 (`ccImmuneCauseOf` reads our own Cyclone by itself).
  ["31224", "Cloak of Shadows"],
  ["228050", "Guardian of the Forgotten Queen"],
  ["409293", "Burrow"],
  ["710", "Banish"],
]);
/**
 * Round-1 retest idx 51 (2026-10-20): avoidance buffs that stop only some
 * control MECHANICS — listed, but applicable only to a control whose official
 * mechanic (`ccMechanicOf`) is among the buff's own DB2 mechanic immunities
 * (`immunityMechanics`, aura 77). The Beast Within 212704 (Bestial Wrath's
 * PvP talent): Fear and Horror only ([5, 24]). Its all-CC immune rate is why
 * 357140 stayed off the table above; gated by mechanic it is exact
 * (5dd3d2d6 0:55: a Fear logged IMMUNE on the hunter under it, no line).
 */
/** The tag of a `[CC ON TEAM]` / `[CC ON ENEMY]` line whose control came
 * from the holder's own team while the holder was charmed
 * (`ICCInstance.fromOwnTeamWhileCharmed`); `checkPetCreditSide` reads it. */
export const CC_FROM_OWN_TEAM_TAG = "[from its own team, while charmed]";

export const MECHANIC_LIMITED_AVOIDANCE_BUFFS: ReadonlyMap<string, string> =
  new Map([
    ["212704", "The Beast Within"],
    // F16 retest (2026-10-21, idx 34 — 280d1cbb 0:32: a Fear logged IMMUNE
    // 0.13 s after Berserker Shout, the line said "the log gives no
    // cause"). DB2 aura 77: Fear, Incapacitate, Sap and mechanic 23 (both
    // ids; 384102, the group copy, Fear only). Already designed breakers in
    // ccBreakAbilities.
    ["18499", "Berserker Rage"],
    ["384100", "Berserker Shout"],
    ["384102", "Berserker Shout"],
    // F16 retest idx 49 (aff36b44 2:36): a physical Shockwave logged IMMUNE
    // and used up the Shroud — it is no magic-only immunity; DB2 lists the
    // eleven loss-of-control mechanics it stops (stun 12 among them)
    ["378464", "Nullifying Shroud"],
    // corpusFactScan2 immunityTableForward (2026-10-22): the candidates its
    // forward scan ranked whose own DB2 rows carry aura 77 — applicable only
    // to a control of a listed mechanic. Stun / root: Blink 1953 / 119415
    // ([7, 12]); stun: Icebound Fortitude ([12]); charm / fear / sleep /
    // horror: Lichborne ([1, 5, 10, 23]); polymorph: Travel Form 165961
    // ([17]); grip / stun: Demolish ([6, 12]); silence / interrupt: Aura
    // Mastery's 317929, Spiritwalker's Aegis, Unending Resolve, Obsidian
    // Scales, Sanctified Ground, Zen Focus Tea ([9, 26]). The ranked auras
    // with no immunity row (Scorpid Venom, Volatile Instinct, Suppression,
    // Void Metamorphosis …) are co-occurrence, not cause — not listed.
    ["1953", "Blink"],
    ["119415", "Blink"],
    ["48792", "Icebound Fortitude"],
    ["49039", "Lichborne"],
    ["165961", "Travel Form"],
    ["436358", "Demolish"],
    ["317929", "Aura Mastery"],
    ["378078", "Spiritwalker's Aegis"],
    ["104773", "Unending Resolve"],
    ["363916", "Obsidian Scales"],
    ["289655", "Sanctified Ground"],
    ["209584", "Zen Focus Tea"],
  ]);
for (const [buffId, name] of MECHANIC_LIMITED_AVOIDANCE_BUFFS)
  CC_AVOIDANCE_BUFF_SPELLS.set(buffId, name);

/**
 * The 2026-10-22 additions (corpusFactScan2 immunityTableForward, above)
 * that name an IMMUNE row's cause on `[CC AVOIDED?]` / `[CC NOT LANDED]` /
 * `[IMMUNE — …]` but that cc-avoidable does not offer as a tool the player
 * could have pressed. User ruling 2026-10-22 (「可以」) made the rest tools —
 * the player's own buttons whose immunity sits on the aura's own DB2 rows
 * (Blink, Icebound Fortitude, Lichborne, Demolish, Aura Mastery, Unending
 * Resolve, Obsidian Scales, Zen Focus Tea). Kept facts only: the enemy's
 * own controls (Freezing Trap, Imprison, Time Stop — no button of the
 * player's), talent-procced auras (Spiritwalker's Aegis on Spiritwalker's
 * Grace, Sanctified Ground — the talent is not confirmed by the press), and
 * Travel Form 165961 (the druid-form path already offers Travel Form for a
 * Polymorph / Hex). Registered in curatedIdRegistry.
 */
export const CC_AVOIDANCE_FACT_ONLY_IDS: ReadonlySet<string> = new Set([
  "203337",
  "221527",
  "378441",
  "378078",
  "289655",
  "165961",
  // fact7 D61's forward check: named as a cause; whether Cloak of Shadows
  // and Burrow are offered as buttons is a ruling nobody has asked for yet
  "31224",
  "228050",
  "409293",
  "710",
]);

// B139: merge the talent-granted CC/magic-immunity avoidance buffs from the behavioral catalog. Self-gating
// (each buff aura only exists when its talent is taken). Adds Peaceweaver (353319) and Phase Shift (408558),
// Nullifying Shroud (378464), Psychic Shroud (1246965), Blessing of Spellwarding (204018).
for (const [buffId, name] of getTalentAvoidanceBuffs()) {
  CC_AVOIDANCE_BUFF_SPELLS.set(buffId, name);
}

// 2026-08-21 S2 corpus scan (10,682 matches): removed 114223 (no DB2 name) — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const DRUID_FORM_BUFFS = new Map<string, string>([
  ["5487", "Bear Form"],
  ["768", "Cat Form"],
  ["783", "Travel Form"],
  ["24858", "Moonkin Form"],
]);

/**
 * Did `unit` itself press `auraId` in the millisecond `atMs` — its own
 * SPELL_CAST_SUCCESS, at that timestamp, of the aura's id or of a cast whose
 * effect the aura is? The one test for "an aura APPLIED after a SPELL_MISSED
 * row of its own millisecond is that miss's cause" (pipeline T64: the game
 * resolved the press first and wrote its rows later), shared by
 * `ccAvoidanceBuffsUpAt` (`judgedIsMiss`) and corpusFactScan2's
 * `immuneCause` check.
 */
export function unitOwnPressOfAuraAtMs(
  unit: Partial<Pick<ICombatUnit, "spellCastEvents">>,
  auraId: string,
  srcId: string,
  atMs: number,
): boolean {
  const casts = castsOfEffectAura(auraId);
  return (unit.spellCastEvents ?? []).some(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.logLine.timestamp === atMs &&
      c.srcUnitId === srcId &&
      !!c.spellId &&
      (c.spellId === auraId || casts.includes(c.spellId)),
  );
}

/** the source the log writes on a row it gives no source */
const NIL_SOURCE_ID = "0000000000000000";
/** Is an aura row one of the application `appliedBy` put up? A row with no
 * source — absent, or the log's all-zero one — may be, and is read as it; so
 * is any row when the application's own source is not known. One reading for
 * the walk below and `immunityAuraAtMiss`. */
const auraRowIsOfSource = (
  rowSrcId: string | undefined,
  appliedBy: string,
): boolean =>
  !appliedBy ||
  !rowSrcId ||
  rowSrcId === NIL_SOURCE_ID ||
  rowSrcId === appliedBy;

/** One CC-avoidance aura up on a unit at an instant (`ccAvoidanceBuffsUpAt`). */
export interface ICcAvoidanceBuffUp {
  spellId: string;
  name: string;
  /** who applied it; "" for an aura the log lists as up at its start */
  srcName: string;
  srcId: string;
}

/**
 * F15 / fact1215 R5 + R6 (2026-10-18): which listed CC-avoidance auras
 * (`CC_AVOIDANCE_BUFF_SPELLS`; with `withForms` the Druid forms too) were up
 * on `unit` at the instant of one log row — the one reading for "was X up
 * when the control hit": the `[IMMUNE — X was up]` / `[CC NOT LANDED] (X was
 * up)` cause (`ccImmuneCauseOf`) and the `[CC AVOIDED?]` buff credit.
 *
 *  - In LOG ORDER: with `atLine` (the judged row's line index), a row of the
 *    same millisecond logged after it is not read. A REMOVED there is the
 *    aura the row consumed — 086019c0 1:12, 09195b87 0:35: Nullifying
 *    Shroud REMOVED in the IMMUNE miss's own ms, lines after it, and the
 *    miss read "no cause logged".
 *  - An application the log never closes (its next row is no REMOVED — a
 *    re-application, or nothing) holds only for its official length
 *    (`buffFullDurationForCaster`, the cap the aura intervals use): 15b4d4ec
 *    read a Phase Shift applied at 0:18 (≈1 s, no REMOVED — the priest went
 *    into Mass Invisibility) as up at 1:14 and hid the DR reading. Unknown
 *    length → no cap (as before).
 *  - `logStartMs`: the auras the log lists as up at its start
 *    (`interestingAurasJSON`) begin there.
 *  - `also`: read these auras too, under their English name, outside the
 *    listed tables (`ccImmuneCauseOf`'s DB2 mechanic reading).
 *  - `judgedIsMiss`: the judged row is a SPELL_MISSED row. An aura APPLIED
 *    in its own millisecond on a row AFTER it is then read as up when the
 *    unit itself pressed it in that millisecond (its own SPELL_CAST_SUCCESS
 *    of the aura's id or of the cast whose effect it is): the game resolved
 *    the press first and wrote its rows later — the miss is the press's
 *    doing. Pipeline T64, a31-style: Spider Venom logged IMMUNE on a mage,
 *    then, same millisecond, Ice Block APPLIED and its SUCCESS five rows
 *    down — the `[CC NOT LANDED]` line named no cause. An aura applied
 *    there with no press of the unit's (Precognition, which the control
 *    itself triggers) stays unread.
 */
export function ccAvoidanceBuffsUpAt(
  unit: Pick<ICombatUnit, "auraEvents"> &
    Partial<Pick<ICombatUnit, "info" | "spellCastEvents">>,
  atMs: number,
  opts: {
    atLine?: number;
    judgedIsMiss?: boolean;
    withForms?: boolean;
    logStartMs?: number;
    casterOf?: (unitId: string) => ICombatUnit | undefined;
    also?: (spellId: string) => boolean;
    /** the round's units: a stealth-kind immunity's holder acting through
     * an opener debuff on one of them (`holderFirstOwnActionAfterMs`) */
    units?: readonly ICombatUnit[];
  } = {},
): ICcAvoidanceBuffUp[] {
  const nameOf = (id: string, rowName = ""): string | undefined =>
    CC_AVOIDANCE_BUFF_SPELLS.get(id) ??
    (opts.withForms ? DRUID_FORM_BUFFS.get(id) : undefined) ??
    (opts.also?.(id) ? getEnglishSpellName(id, rowName) : undefined);
  const rows = unit.auraEvents ?? [];
  const up = new Map<string, ICcAvoidanceBuffUp & { untilMs: number }>();
  const open = (
    id: string,
    name: string,
    srcName: string,
    fromMs: number,
    caster: ICombatUnit | undefined,
    srcId = "",
    /** the opening (APPLIED / REFRESH) row's `lineIndex`: an action logged
     * below it in its millisecond is after it (codex 85-tk-N-T113-5 #2) */
    fromLine?: number,
  ) => {
    const s = buffFullDurationForCaster(id, caster, fromMs);
    up.delete(id);
    // the forms exclude each other: a new one ends the one before, which
    // the log does not always remove (a form the start list holds, then a
    // shift to another — 129-1: a start-list Travel Form "up" beside the
    // Bear Form the druid shifted into)
    if (DRUID_FORM_BUFFS.has(id))
      for (const f of DRUID_FORM_BUFFS.keys()) up.delete(f);
    up.set(id, {
      spellId: id,
      name,
      srcName,
      srcId,
      untilMs: Math.min(
        s === undefined ? Infinity : fromMs + s * 1000,
        // a stealth-kind immunity (Burrow) the log never closes is over at
        // its holder's own action, as its aura's span readers have it
        // (`holderFirstOwnActionAfterMs` behind `untargetableEndS`;
        // pipeline T113, batch review 80-PIPE-110-B97)
        ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS.has(id) && "id" in unit
          ? holderFirstOwnActionAfterMs(
              unit as unknown as Pick<
                ICombatUnit,
                "id" | "spellCastEvents" | "damageOut"
              >,
              fromMs,
              id,
              opts.units,
              fromLine,
            )
          : Infinity,
      ),
    });
  };
  /** a row of THIS application's source (or one written with none) */
  const ofOpen = (a: (typeof rows)[number]): boolean => {
    const o = a.spellId ? up.get(a.spellId) : undefined;
    return !!o && auraRowIsOfSource(a.srcUnitId, o.srcId);
  };
  if (opts.logStartMs !== undefined && unit.info?.interestingAurasJSON) {
    try {
      const initial = JSON.parse(unit.info.interestingAurasJSON);
      if (Array.isArray(initial))
        for (const raw of initial) {
          const id = String(raw);
          const name = nameOf(id);
          if (name) open(id, name, "", opts.logStartMs, undefined);
        }
    } catch {
      recordProductionFailure("ccTrinketAnalysis.startList");
      // unreadable start list: nothing up at the start
    }
  }
  const closedAtJudged = new Set<string>();
  const pressedAtJudgedMs = (auraId: string, srcId: string): boolean =>
    unitOwnPressOfAuraAtMs(unit, auraId, srcId, atMs);
  /** the first row logged after the judged one: where the "closed later"
   * reading below starts */
  let laterFrom = -1;
  let k = 0;
  for (; k < rows.length; k++) {
    const a = rows[k]!;
    if (a.timestamp > atMs) break;
    if (
      a.timestamp === atMs &&
      opts.atLine !== undefined &&
      a.logLine.lineIndex !== undefined &&
      a.logLine.lineIndex > opts.atLine
    ) {
      // …but the unit's own press of that millisecond, logged after the
      // miss it caused, is read (`judgedIsMiss`); nothing else there is
      if (
        opts.judgedIsMiss &&
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        a.spellId &&
        pressedAtJudgedMs(a.spellId, a.srcUnitId)
      ) {
        const lateName = nameOf(a.spellId, a.spellName ?? "");
        if (lateName)
          open(
            a.spellId,
            lateName,
            a.srcUnitName ?? "",
            a.timestamp,
            opts.casterOf?.(a.srcUnitId),
            a.srcUnitId ?? "",
            a.logLine.lineIndex,
          );
      }
      if (laterFrom < 0) laterFrom = k;
      continue;
    }
    const id = a.spellId;
    const name = id ? nameOf(id, a.spellName ?? "") : undefined;
    if (!id || !name) continue;
    const ev = a.logLine.event;
    if (
      ev === LogEvent.SPELL_AURA_APPLIED ||
      ev === LogEvent.SPELL_AURA_REFRESH
    )
      open(
        id,
        name,
        a.srcUnitName ?? "",
        a.timestamp,
        opts.casterOf?.(a.srcUnitId),
        a.srcUnitId ?? "",
        a.logLine.lineIndex,
      );
    else if (ev === LogEvent.SPELL_AURA_REMOVED && ofOpen(a)) {
      // a REMOVED in the judged row's own ms whose order the log does not
      // give (no line indexes) is read as after it — the aura was up at
      // that instant, as the interval reading always had it (codex
      // 20-F15-21: an archive without line indexes lost the consumed
      // Shroud)
      const orderUnknown =
        a.timestamp === atMs &&
        (opts.atLine === undefined || a.logLine.lineIndex === undefined);
      // … and that REMOVED is the application's own observed end: no cap
      // on its official length (codex 20-F15-28: a 10 s Shroud removed at
      // 10.000 read up at 9.999 and gone at 10.000)
      if (!orderUnknown) up.delete(id);
      else closedAtJudged.add(id);
    }
  }
  // the cap is for an application the log never closes: one whose own
  // REMOVED comes later held until it, whatever its official length. Read
  // off this application's own rows (its source, or none) and only the rows
  // that open or close it — a dose change is neither (codex 20-F15-21)
  const closedLater = new Set<string>();
  const seenLater = new Set<string>();
  for (k = laterFrom < 0 ? k : laterFrom; k < rows.length; k++) {
    const a = rows[k]!;
    if (!a.spellId || !up.has(a.spellId) || seenLater.has(a.spellId)) continue;
    if (!ofOpen(a)) continue;
    const ev = a.logLine.event as string;
    if (
      ev === LogEvent.SPELL_AURA_REMOVED ||
      ev === LogEvent.SPELL_AURA_BROKEN ||
      ev === LogEvent.SPELL_AURA_BROKEN_SPELL
    ) {
      seenLater.add(a.spellId);
      closedLater.add(a.spellId);
    } else if (
      ev === LogEvent.SPELL_AURA_APPLIED ||
      ev === LogEvent.SPELL_AURA_REFRESH
    )
      seenLater.add(a.spellId);
  }
  return [...up.values()]
    .filter(
      (b) =>
        closedLater.has(b.spellId) ||
        closedAtJudged.has(b.spellId) ||
        atMs <= b.untilMs,
    )
    .map(({ spellId, name, srcName, srcId }) => ({
      spellId,
      name,
      srcName,
      srcId,
    }));
}

/** One immunity aura that stops a control, at that control's IMMUNE row. */
export interface IImmunityAuraAtMiss extends ICcAvoidanceBuffUp {
  /** why `immunityAuraAtMiss` does not name it; absent = it may */
  notNamed?: "no source" | "same millisecond" | "charge not spent";
}

/**
 * FIX-CCREASON (user ruling C on IMM-01, 2026-12-27): the listed immunity
 * aura that was on `unit` when a control's IMMUNE row was logged and that
 * stops that control — for the uncredited `[CC AVOIDED?]` line whose DR
 * reading says Immune too. It never credits an avoidance: it is read only for
 * a row no aura was credited for (the credit reads the auras at the control's
 * own instant — the cast, for one that lands at once).
 *
 *  - Applicability is asked of the very effect the DR family is read from
 *    (`failedControlEffects`), never of the row the line was matched to:
 *    Freezing Trap's cast 187650 is filed Physical, its effect 3355 Frost,
 *    which Peaceweaver stops and Blessing of Protection does not. With more
 *    than one such effect row the aura has to stop them all; with none
 *    nothing is named.
 *  - An aura that spends a charge per control (`CHARGE_SPENT_AVOIDANCE_IDS`)
 *    stops a list of mechanics: the effect's has to be on it, and
 *  - it is named only when the log shows the charge spent: a REMOVED /
 *    REMOVED_DOSE from the row's millisecond to `RESYNC_BATCH_SPAN_MS` after.
 *  - Any other aura was up before the row's millisecond and not REMOVED in
 *    it: among rows of one millisecond the log order does not settle which
 *    came first. The millisecond is the whole one — some rows carry a
 *    4-decimal stamp, most do not.
 *  - An aura APPLIED under the log's all-zero source is not named: the walk
 *    cannot tell its REMOVED from another copy's. One with an empty source
 *    (up in the log's start list) is: any REMOVED is read as its own.
 *  - Of several, the lowest spell id: the same one whatever the log order.
 */
export function immunityAuraAtMiss(
  ...args: Parameters<typeof immunityAurasAtMiss>
): ICcAvoidanceBuffUp | undefined {
  return immunityAurasAtMiss(...args).find((b) => b.notNamed === undefined);
}

/** Every listed immunity aura up before that row's millisecond that stops the
 * control, by spell id, each with why `immunityAuraAtMiss` leaves it out. */
export function immunityAurasAtMiss(
  unit: Parameters<typeof ccAvoidanceBuffsUpAt>[0],
  miss: { missType?: string; timestamp: number },
  /** `failedControlEffects` of that row */
  effectIds: readonly string[],
  opts: Omit<
    NonNullable<Parameters<typeof ccAvoidanceBuffsUpAt>[2]>,
    "atLine" | "judgedIsMiss"
  > = {},
): IImmunityAuraAtMiss[] {
  if (miss.missType !== "IMMUNE" || effectIds.length === 0) return [];
  const missMs = Math.floor(miss.timestamp);
  const takenOff = (
    b: ICcAvoidanceBuffUp,
    withinMs: number,
    events: readonly string[],
  ): boolean =>
    (unit.auraEvents ?? []).some((a) => {
      const afterMs = Math.floor(a.timestamp) - missMs;
      return (
        a.spellId === b.spellId &&
        afterMs >= 0 &&
        afterMs <= withinMs &&
        events.includes(a.logLine.event as string) &&
        auraRowIsOfSource(a.srcUnitId, b.srcId)
      );
    });
  const stops = (auraId: string, effectId: string): boolean => {
    if (!avoidanceBuffCoversCc(auraId, effectId)) return false;
    if (!CHARGE_SPENT_AVOIDANCE_IDS.has(auraId)) return true;
    // `avoidanceBuffCoversCc` reads the mechanics of
    // `MECHANIC_LIMITED_AVOIDANCE_BUFFS` only: Psychic Shroud is not in it
    const mechanic = ccMechanicOf(effectId);
    return (
      mechanic !== undefined &&
      immunityMechanics(auraId)?.includes(mechanic) === true
    );
  };
  const whyNotNamed = (
    b: ICcAvoidanceBuffUp,
  ): IImmunityAuraAtMiss["notNamed"] => {
    if (b.srcId === NIL_SOURCE_ID) return "no source";
    if (CHARGE_SPENT_AVOIDANCE_IDS.has(b.spellId))
      return takenOff(b, RESYNC_BATCH_SPAN_MS, [
        LogEvent.SPELL_AURA_REMOVED,
        LogEvent.SPELL_AURA_REMOVED_DOSE,
      ])
        ? undefined
        : "charge not spent";
    return takenOff(b, 0, [LogEvent.SPELL_AURA_REMOVED])
      ? "same millisecond"
      : undefined;
  };
  // the last instant before that millisecond: finer than any stamp (0.1 ms),
  // so no row shares it and every earlier row is read
  return ccAvoidanceBuffsUpAt(unit, missMs - 0.01, opts)
    .filter(
      (b) =>
        effectIds.every((id) => stops(b.spellId, id)) &&
        avoidanceExplainsMissType(b.spellId, miss.missType),
    )
    .sort((x, y) => Number(x.spellId) - Number(y.spellId))
    .map((b) => {
      const notNamed = whyNotNamed(b);
      return notNamed ? { ...b, notNamed } : b;
    });
}

/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
// 2026-08-21 S2 corpus scan (10,682 matches): removed Wyvern Sting 19386, Repentance 20066 — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const BREAKABLE_CC_SPELL_IDS = new Set([
  "118", // Polymorph
  "51514", // Hex
  "3355", // Freezing Trap
  "5782", // Fear
  "8122", // Psychic Scream
]);

/**
 * GH #105: a CC cast counts as having landed on the player — and so is never
 * an avoidance — when a CC aura with the same id or the same English name
 * starts within this many ms of the cast. The gate
 * (`promptQualityCheck.checkCcAvoidedLandedConsistency`) derives from it which
 * rendered-second gaps are a certain contradiction.
 */
export const CC_LANDED_MATCH_WINDOW_MS = 1500;

/** One pulse of a delayed control is logged as a burst of rows — the
 * summon's go-off, then the auras and misses it puts on each unit: 1 ms
 * apart at 533229d9 r6 1:15 (GH #167). A press takes its pulse's rows this
 * far past the first; two presses' pulses are a GCD or more apart. */
const PULSE_ROWS_SPREAD_MS = 100;

/**
 * The window in which a CC aura counts as THIS cast's landing, around the
 * cast: `beforeMs` before it, `afterMs` after it. `CC_LANDED_MATCH_WINDOW_MS`
 * both ways, except that a control which lands seconds after its cast — a
 * totem that pulses, a sigil that arms, a ring someone walks into — is given
 * its own landing delay after the cast (`AOE_CC_LANDING_WINDOW_S`, the one
 * table of those delays and its evidence).
 *
 * FT-T16 (user decision D14, 2026-10-10): with 1.5 s for every spell,
 * 141470d0 printed `6:56 [CC AVOIDED?] … Capacitor Totem … did not land` and
 * `6:58 [CC ON TEAM] … ← Capacitor Totem` for one totem (cast 01:01:50.336,
 * stun 01:01:52.351). 605-file capture, 3,520 contexts: a `did not land` line
 * followed by a `[CC ON TEAM]` line of the same unit and spell, by rendered
 * gap — Capacitor Totem 72 of 277 lines (all at 2 s), Sigil of Misery 19 of
 * 79 (all at 2 s), Ring of Frost 12 of 128 (1, 2, 5 and 7 s).
 *
 * Keyed by the cast's ENGLISH NAME, the form `[CC AVOIDED?]` prints: the
 * producer (`landedOnPlayer`) and the gate
 * (`promptQualityCheck.checkCcAvoidedLandedConsistency`) call this one
 * function, the gate with the name it re-parses.
 */
export function ccLandedMatchWindowMs(
  castEnglishName: string,
  /** the stamp is the instant the control went off, not its cast — the
   * log's own failed-control row (`logged <TYPE>`), or the row that put it
   * into a Grounding Totem: the gate, which cannot see a later cast, calls
   * a landing a certain contradiction only at that same instant (pipeline
   * T512: the next Freezing Trap landing on the shaman inside the first
   * one's 60 s is no twin of the first one's credit) */
  wentOffAtStamp = false,
): {
  beforeMs: number;
  afterMs: number;
} {
  if (wentOffAtStamp)
    return {
      beforeMs: CC_LANDED_MATCH_WINDOW_MS,
      afterMs: CC_LANDED_MATCH_WINDOW_MS,
    };
  let afterMs = CC_LANDED_MATCH_WINDOW_MS;
  for (const [castId, landing] of Object.entries(AOE_CC_LANDING_WINDOW_S))
    if (landing && getEnglishSpellName(castId) === castEnglishName)
      afterMs = Math.max(afterMs, landing.toS * 1000);
  return { beforeMs: CC_LANDED_MATCH_WINDOW_MS, afterMs };
}

/** Shaman Grounding Totem — harmful spells aimed at an ally go into it while
 * it stands: one totem can take several (`groundingRedirectsPerControl`). */
export const GROUNDING_TOTEM_SPELL_ID = "204336"; // 2026-08-21: was 8177 (no DB2 name); 204336 = live Grounding Totem
/**
 * How long after its cast a Grounding Totem can still eat a spell: DB2
 * duration 3 s + 0.5 s log slack. Shared by the redirect credit below and the
 * timeline's "ate: …" note (matchTimeline `groundingAbsorbNote`). GH #103 A6:
 * the redirect credit used to accept ANY friendly totem, so with two shamans
 * the teammate's totem was credited to this one — 7 of 107 redirects on the
 * S2 archive every-30; the other 100 had the player's own cast in the window
 * and none had no cast at all.
 */
export const GROUNDING_TOTEM_WINDOW_S = 3.5;

// 2026-08-21 S2 corpus scan (10,682 matches): removed Sigil of Silence 202137 — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const GROUND_CC_SPELL_IDS = new Set<string>([
  "3355", // Freezing Trap (Hunter)
  "207684", // Sigil of Misery (Demon Hunter)
  "192058", // Capacitor Totem (Shaman)
  "30283", // Shadowfury (Warlock)
  "113724", // Ring of Frost (Mage)
]);

/**
 * fact2 C10 (2026-10-20): is this id a ground control — the list's own id, or
 * a cast / an aura the one cast→effect table ties to one of them under the
 * same spell name. The list mixes the Freezing Trap AURA 3355 with the
 * Capacitor Totem / Sigil of Misery / Ring of Frost CASTS, and it is asked
 * with both: a press (a whiffed Freezing Trap is the cast 187650, in neither
 * this list nor `ccSpellIds`) and a landed control's aura (Ring of Frost
 * 82691, Sigil of Misery 207685, Capacitor Totem 118905 — read as targeted
 * controls, so cc-avoidable offered only the dodge tools).
 */
export const isGroundCc = (spellId: string): boolean =>
  GROUND_CC_FAMILY.has(spellId);
/** A listed id plus its same-named casts / effect auras. */
const groundCcFamilyOf = (ids: Iterable<string>): ReadonlySet<string> => {
  const out = new Set<string>(ids);
  // two hops: a listed aura → its casts → their other same-named effects
  // (Freezing Trap 3355 → 187650 → 203337, the Diamond Ice trap)
  for (let hop = 0; hop < 2; hop++)
    for (const id of [...out]) {
      for (const a of effectAurasOfCast(id))
        if (effectAuraViaName(id, a)) out.add(a);
      for (const c of castsOfEffectAura(id))
        if (effectAuraViaName(c, id)) out.add(c);
    }
  return out;
};
const GROUND_CC_FAMILY = groundCcFamilyOf(GROUND_CC_SPELL_IDS);

/**
 * F20 D28 follow-up (coordinator ruling 2026-10-28): ground controls that go
 * off on their FIRST victim and are spent — a trap triggers where that
 * victim stood, so nobody farther than radius + slack from the victim could
 * have been caught by it. DB2 does not encode this (no
 * SpellTargetRestrictions MaxTargets row for 3355 / 187650 / 203337); the
 * other `GROUND_CC_SPELL_IDS` hit every unit in the area, with no logged
 * centre.
 */
export const SINGLE_VICTIM_GROUND_CC_IDS = new Set<string>([
  "3355", // Freezing Trap (Hunter)
]);
const SINGLE_VICTIM_GROUND_CC_FAMILY = groundCcFamilyOf(
  SINGLE_VICTIM_GROUND_CC_IDS,
);

// Magic-only immunities block magic-school effects but NOT physical CC. Don't credit them for a
// physical CC (Kidney/Cheap Shot/Blind/etc.) they could not have prevented. (Phase Shift and
// Psychic Shroud are general untargetable / next-CC immunities, so they CAN dodge physical — excluded.)
export const MAGIC_ONLY_IMMUNITY_IDS = new Set<string>([
  // (Nullifying Shroud 378464 left on 2026-10-21: its DB2 mechanics decide —
  // MECHANIC_LIMITED_AVOIDANCE_BUFFS)
  "353319", // Peaceweaver
  "204018", // Blessing of Spellwarding
  "48707", // Anti-Magic Shell
  "444741", // Anti-Magic Shell (variant id — same magic-only semantics)
  "410358", // Anti-Magic Shell (Spellwarden ally-cast — same magic-only semantics)
  "23920", // Spell Reflection
  "31224", // Cloak of Shadows (DB2 aura 186, school mask 126: magic only)
]);
/**
 * fact3 D3 (2026-10-21): avoidances that turn a spell back — the miss row they
 * cause is REFLECT, never IMMUNE. Spell Reflection 23920 (DB2 SpellEffect
 * 12.1.5.70391): aura 28 REFLECT_SPELLS, plus a trigger of 385391 (aura 87,
 * −20 % magic damage taken) — no immunity effect. 605 capture: misses on a
 * unit under 23920 were REFLECT 1,350 vs IMMUNE 75; 02b930cd 1:43: a
 * Terror of the Skies at stun DR Immune read "Spell Reflection was up". An
 * IMMUNE miss is never credited to one (`ccImmuneCauseOf`, the
 * `[CC AVOIDED?]` buff credit).
 */
export const REFLECT_ONLY_AVOIDANCE_IDS: ReadonlySet<string> = new Set([
  "23920", // Spell Reflection
]);

/** Can this avoidance explain a control whose miss row logged `missType`?
 * A reflect-only one explains no logged IMMUNE (`REFLECT_ONLY_AVOIDANCE_IDS`). */
export function avoidanceExplainsMissType(
  avoidanceId: string,
  missType: string | undefined,
): boolean {
  return !(
    missType === "IMMUNE" && REFLECT_ONLY_AVOIDANCE_IDS.has(avoidanceId)
  );
}

/**
 * FIX-CCREASON (2026-12-27): avoidances that spend a charge on each control
 * they stop, so the log shows whether one did: the aura's REMOVED (its last
 * charge) or REMOVED_DOSE beside the miss row (`immunityAuraAtMiss`).
 * DB2 SpellAuraOptions, 12.1.7.71319:
 *  - Psychic Shroud 1246965: ProcCharges 1, read directly; no instance of one
 *    being spent in our logs. Listed, it can only leave an aura unnamed.
 *  - Nullifying Shroud 378464: no ProcCharges — inferred from its cap of 3
 *    stacks (CumulativeAura) and its proc mask, on two instances: full422 r5
 *    0:42 (one charge, REMOVED 1 ms after the IMMUNE, 0.47 s into its 3 s)
 *    and full197 r6 1:43 (one charge, an IMMUNE, nothing taken off, a second
 *    charge added 2.35 s later).
 */
export const CHARGE_SPENT_AVOIDANCE_IDS: ReadonlySet<string> = new Set([
  "378464", // Nullifying Shroud
  "1246965", // Psychic Shroud
]);

export const PHYSICAL_CC_IDS = new Set<string>([
  "408", // Kidney Shot
  "1833", // Cheap Shot
  "2094", // Blind
  "22570", // Maim
  "19577", // Intimidation
  "107570", // Storm Bolt
  "46968", // Shockwave
  "119381", // Leg Sweep
  "20549", // War Stomp
]);

/** F20 D28 (default ruling 2026-10-28: "credit only within DB2 radius +
 *  2 yd"): the slack past a ground control's radius inside which a player
 *  who was not caught still counts as having avoided it. */
export const GROUND_CC_AVOID_SLACK_YD = 2;

/**
 * Mobility that works on its CAST TARGET, not on the caster: Blessing of
 * Freedom and Tiger's Lust free / speed up whoever they are cast on. Thrown
 * on a teammate they are not how the caster dodged a CC — e5b3534b 0:10 read
 * "Capacitor Totem did not land; Blessing of Freedom (own) active" for a
 * Freedom the paladin had put on a teammate (triage other F-O13). The other
 * `REPOSITIONING_SPELL_IDS` that name another unit (Wild Charge, Rescue)
 * carry the caster there, so their destination does not matter. Registered
 * in curatedIdRegistry.
 */
export const TARGET_BOUND_MOBILITY_IDS: ReadonlySet<string> = new Set([
  "1044", // Blessing of Freedom
  "116841", // Tiger's Lust
]);

export const REPOSITIONING_SPELL_IDS = new Map<string, string>([
  ["119996", "Transcendence: Transfer"],
  ["109132", "Roll"],
  ["115008", "Chi Torpedo"],
  ["116841", "Tiger's Lust"],
  ["102401", "Wild Charge"],
  ["1850", "Dash"],
  ["106898", "Stampeding Roar"],
  ["190784", "Divine Steed"],
  ["1044", "Blessing of Freedom"],
  ["58875", "Spirit Walk"],
  ["192082", "Gust of Wind"],
  ["192077", "Wind Rush Totem"],
  ["2645", "Ghost Wolf"],
  ["358267", "Hover"],
  ["370665", "Rescue"],
  ["121536", "Angel's Feather"],
  ["58984", "Shadowmeld"],
  ["5487", "Bear Form"],
  ["768", "Cat Form"],
  ["783", "Travel Form"],
  ["24858", "Moonkin Form"],
]);

/** The key of `IPlayerCCTrinketSummary.mobilityAuraJudgeMs`: the player, the
 * control's printed name and the rendered second of its `[CC AVOIDED?]`
 * line (the hit's, `atSeconds`). */
export function mobilityAuraJudgeKey(
  playerId: string,
  controlName: string,
  renderedSecond: number,
): string {
  return `${playerId}|${controlName}|${renderedSecond}`;
}

/** A credited move pressed this long or more after the hit prints
 * `pressed +N.Ns`; below it, `active` (read by scan5/t547). */
export const MOBILITY_PRESSED_AFTER_MIN_MS = 50;

/** How long after a repositioning press its aura may be logged on the
 * presser (`mobilityPressAura`). */
export const MOBILITY_AURA_LEAD_MS = 500;

/**
 * T547 (GH #268 C): the aura a repositioning press put on its presser and
 * when that aura ended. The aura is the first APPLIED / REFRESH on the
 * player, from them or a summon of theirs, within `MOBILITY_AURA_LEAD_MS`
 * after the press, of the press's own id or one of its DB2 effect auras
 * (`effectAurasOfCast`: Angel's Feather 121536 → Angelic Feather 121557,
 * Divine Steed 190784 → 221883 / 254471 …) — never by name (codex
 * 85-tk-L11-T547-1 #2: a name prefix took Hover Infusion for Hover and
 * missed Angelic Feather). It ends at the next REMOVED of that copy (same
 * id, same source, after the application), else its official length
 * (`buffFullDurationForCaster`; unknown = open) after its last APPLIED /
 * REFRESH from that source (-1 #1 / #3) — an application past that end is
 * a fresh copy, not this one's refresh (-1b #1: a second Divine Steed 50 s
 * later moved the first's end). Undefined = the press left no
 * aura DB2 ties to it (Roll, an Angel's Feather not stepped on yet, Wind
 * Rush Totem — its aura comes from the totem under an id DB2 does not link)
 * — no reading, so no credit is dropped.
 */
export function mobilityPressAura(
  player: Pick<
    ICombatUnit,
    "id" | "auraEvents" | "spec" | "info" | "spellCastEvents"
  >,
  press: { spellId?: string | null; logLine: { timestamp: number } },
  isOwnSource: (srcId: string | undefined) => boolean,
): { fromMs: number; untilMs: number } | undefined {
  if (!press.spellId) return undefined;
  const pressMs = press.logLine.timestamp;
  const ids = new Set([press.spellId, ...effectAurasOfCast(press.spellId)]);
  const rows = player.auraEvents ?? [];
  const at = rows.findIndex(
    (a) =>
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
      a.destUnitId === player.id &&
      a.logLine.timestamp >= pressMs &&
      a.logLine.timestamp <= pressMs + MOBILITY_AURA_LEAD_MS &&
      isOwnSource(a.srcUnitId) &&
      !!a.spellId &&
      ids.has(a.spellId),
  );
  if (at < 0) return undefined;
  const applied = rows[at]!;
  const fromMs = applied.logLine.timestamp;
  let lastOnMs = fromMs;
  const endOf = (onMs: number): number => {
    const official = buffFullDurationForCaster(applied.spellId!, player, onMs);
    return official === undefined ? Infinity : onMs + official * 1000;
  };
  for (let k = at + 1; k < rows.length; k++) {
    const a = rows[k]!;
    if (
      a.spellId !== applied.spellId ||
      a.destUnitId !== player.id ||
      a.srcUnitId !== applied.srcUnitId
    )
      continue;
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED)
      return { fromMs, untilMs: a.logLine.timestamp };
    if (
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
      a.logLine.event === LogEvent.SPELL_AURA_REFRESH
    ) {
      if (a.logLine.timestamp > endOf(lastOnMs)) break;
      lastOnMs = a.logLine.timestamp;
    }
  }
  return { fromMs, untilMs: endOf(lastOnMs) };
}

/** the repositions by name — a buff they leave carries its own id
 * (Angel's Feather 121536 → 121557) */
const REPOSITIONING_NAMES: ReadonlySet<string> = new Set(
  REPOSITIONING_SPELL_IDS.values(),
);

export const TARGETED_CC_DODGE_SPELLS = new Set<string>([
  "119996", // Transcendence: Transfer
  "58984", // Shadowmeld
]);

/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const TREMOR_BREAKABLE_CC_IDS = new Set<string>([
  "5782", // Fear
  "8122", // Psychic Scream
  "5484", // Howl of Terror
]);

/** The shaman's Tremor Totem cast. */
export const TREMOR_TOTEM_CAST_SPELL_ID = "8143";
/** A fear ending this soon after a friendly Tremor Totem lands was ended BY it.
 * Measured (GH #100, 300 files, 50 fears with a totem dropped mid-fear): removal
 * lag after the summon p50 0 s, p90 0.02 s, 49/50 within 1.5 s. */
export const TREMOR_BREAK_MAX_LAG_MS = 500;

/**
 * The friendly Tremor Totem cast that ended this CC, or null.
 *
 * The totem sources NO log event of its own, so this is the only tremor fact
 * the log supports deterministically: the totem was dropped WHILE the fear was
 * running and the fear ended the same instant. A totem that was already up
 * when the fear landed is deliberately not credited — fear also breaks on
 * damage (44.8 % of fears end within 1.5 s with no totem at all), so a short
 * fear under a standing totem is suggestive, never attributable.
 */
export function tremorTotemBreak(
  cc: Pick<ICCInstance, "spellId" | "atSeconds" | "durationSeconds">,
  matchStartMs: number,
  teammates: Pick<ICombatUnit, "name" | "class" | "spellCastEvents">[],
): { shamanName: string; castMs: number } | null {
  if (!TREMOR_BREAKABLE_CC_IDS.has(cc.spellId)) return null;
  const appliedMs = matchStartMs + cc.atSeconds * 1000;
  const endedMs = appliedMs + cc.durationSeconds * 1000;
  for (const mate of teammates) {
    if (mate.class !== CombatUnitClass.Shaman) continue;
    for (const e of mate.spellCastEvents) {
      if (
        e.spellId !== TREMOR_TOTEM_CAST_SPELL_ID ||
        e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS
      )
        continue;
      const castMs = e.logLine.timestamp;
      if (
        castMs > appliedMs &&
        endedMs >= castMs &&
        endedMs - castMs <= TREMOR_BREAK_MAX_LAG_MS
      )
        return { shamanName: mate.name, castMs };
    }
  }
  return null;
}

/**
 * How far a press that ended a CC sits from that CC's REMOVED line. Measured
 * on the 605-file capture slice (2026-10-01, `fix-T1015/immbreak.py`): of the
 * caster's CC endings within ±500 ms of an own Divine Shield cast (417
 * casts), 259 are 0–3 ms before the cast line, 9 are 3–10 ms before, 7 are
 * 10–50 ms before, 30 earlier still — and none after it; Ice Block 74 / 1 / 2
 * / 5 (343 casts). The 0–10 ms group ends CCs far short of their length (a
 * 0.66 s Psychic Scream, a 1.2 s Hammer of Justice); the 10–50 ms group
 * already holds CCs that simply ran out (a 3.0 s Dragon's Breath, 29 ms
 * before the press). So 10, not the trinket binder's 50 / 250: a press right
 * after a CC expired on its own must not read as having broken it.
 */
export const PRESS_ENDED_CC_LAG_MS = 10;
/** How far before a channelled CC's REMOVED its caster's interrupt may sit
 * (the interrupt row is written first). WO3 Part 2. */
export const CHANNEL_STOP_LEAD_MS = 50;
/** …and when the interrupt row NAMES this channel as what it stopped
 * (`extraSpellId` the control or a cast whose effect it is), the lag a
 * press's own row may trail its effect by (`CAST_ROW_LAG_MAX_MS`): the log
 * wrote the cause, only the two rows sit further apart. T169 (round 14 D8,
 * 3c8cd2a3 r0 1:06): Wind Shear on the priest's Mind Control 65 ms before
 * it came off read `ended early — cause not logged`. A row that names no
 * spell keeps the 50 ms. */
export const CHANNEL_STOP_NAMED_LEAD_MS = CAST_ROW_LAG_MAX_MS;

/** WO3 Part 2 (r1014-173): a CHANNELLED control whose caster was
 * interrupted at its removal ended with the channel — no press of the holder
 * ended it (9c6ab747: Pummel on the priest 10 ms before Mind Control came
 * off, Will of the Forsaken 9 ms after). The one reading the trinket binder
 * and `ccEndedByOwnPress` share. */
export function channelStoppedAtRemoval(
  caster: Pick<ICombatUnit, "actionIn"> | undefined,
  spellId: string,
  removeMs: number,
): boolean {
  return channelStopAtRemoval(caster, spellId, removeMs) !== undefined;
}

/** The interrupt row `channelStoppedAtRemoval` reads: the kick on the
 * channelled control's caster at its removal (who kicked, with what). */
export function channelStopAtRemoval(
  caster: Pick<ICombatUnit, "actionIn"> | undefined,
  spellId: string,
  removeMs: number,
): ICombatUnit["actionIn"][number] | undefined {
  if (!caster || !CHANNELED_SPELL_IDS.has(spellId)) return undefined;
  // the kick stopped THIS channel: its interrupted spell is the control's
  // own id or a cast whose effect the control is (Lightning Lasso 305483 →
  // 305485); a row that names none is read as before (codex 20-F15-24: a
  // Counterspell on the priest's Flash Heal 5 ms after Mind Control ended
  // was named as its end)
  const channelIds = new Set([spellId, ...castsOfEffectAura(spellId)]);
  return (caster.actionIn ?? []).find((a) => {
    if ((a.logLine?.event as string) !== LogEvent.SPELL_INTERRUPT) return false;
    const stopped = (a as { extraSpellId?: string }).extraSpellId;
    if (stopped !== undefined && !channelIds.has(stopped)) return false;
    const lead =
      stopped === undefined ? CHANNEL_STOP_LEAD_MS : CHANNEL_STOP_NAMED_LEAD_MS;
    return (
      a.timestamp >= removeMs - lead &&
      a.timestamp <= removeMs + PRESS_ENDED_CC_LAG_MS
    );
  });
}

/**
 * fact1215 R9 (2026-10-18): a channelled control (Mind Control) that came
 * off because its CASTER was interrupted — the cause is logged, on the
 * caster (519781fd 3:20: a Felhunter's Spell Lock on the priest 12 ms before
 * Mind Control left the Evoker; the line said "ended early — cause not
 * logged" beside the [KICK] line naming it). The control's end must be a
 * REMOVED row of the log, as for every logged end. Printed `ended by <who>'s
 * <kick> on its caster` (`formatCcLoggedEnd`).
 */
export function ccEndedByCasterInterrupt(
  holder: Pick<ICombatUnit, "auraEvents">,
  cc: Pick<ICCInstance, "spellId" | "atSeconds" | "durationSeconds"> &
    Partial<Pick<ICCInstance, "sourceId">>,
  matchStartMs: number,
  caster: Pick<ICombatUnit, "actionIn"> | undefined,
): Extract<ICcLoggedEnd, { kind: "casterInterrupted" }> | undefined {
  const removeMs =
    matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000);
  const removed = (holder.auraEvents ?? []).some(
    (a) =>
      a.spellId === cc.spellId &&
      a.logLine.timestamp === removeMs &&
      (a.logLine.event as string) === LogEvent.SPELL_AURA_REMOVED &&
      (cc.sourceId === undefined || a.srcUnitId === cc.sourceId),
  );
  if (!removed) return undefined;
  const kick = channelStopAtRemoval(caster, cc.spellId, removeMs);
  if (!kick) return undefined;
  return {
    kind: "casterInterrupted",
    spellName: getEnglishSpellName(kick.spellId, kick.spellName),
    byUnitId: kick.srcUnitId,
    byName: kick.srcUnitName,
  };
}

/**
 * Did this cast END the CC window — is its line the one sitting at the
 * window's removal? (Triage 2026-09-29, enemy-def F-E20.) A press that purges
 * a CC is logged right AFTER the CC's own REMOVED, so it is never "inside"
 * the CC and no strict-inside test can see it. True when the cast is at or
 * after the CC landed and within `PRESS_ENDED_CC_LAG_MS` of its removal; a
 * press in the middle of a CC that then runs on ended nothing, and neither
 * did a press made before the CC landed.
 */
export function castEndedCcWindow(
  window: ICCBreakableWindow,
  castMs: number,
): boolean {
  return (
    castMs >= window.applyMs &&
    Math.abs(castMs - window.removeMs) <= PRESS_ENDED_CC_LAG_MS
  );
}

/**
 * The CC'd player's own immunity press that ended this CC, or null (F-E20):
 * e10c6bea's Hammer of Justice is REMOVED at 165.286 inside Divine Shield's
 * debuff purge (SPELL_CAST_SUCCESS 165.287), and the `[CC ON TEAM]` line read
 * as a 3 s stun that ran out. `IMMUNITY_IDS` is the pct-100 slice of the
 * signed mitigation table (Divine Shield, Ice Block, Aspect of the Turtle,
 * Blessing of Protection / Spellwarding, Cloak of Shadows) — the PRESSED
 * immunities. It is not the whole `[ENEMY DEF]` `immune` set: the
 * immunity-kind auras (Burrow, Vanish, …) are not in it, and neither were
 * the four ruling D8 (2026-10-10) reclassified — Feign Death's press is
 * never logged (this reader keys on casts) and DB2 gives 5384 / 202748 no
 * school or mechanic immunity; Nature's Guardian, Cheat Death and Cauterize
 * are passives with none either (`test/immunityTables.test.ts` pins the
 * set membership).
 */
export function immunityBreak(
  cc: Pick<ICCInstance, "atSeconds" | "durationSeconds">,
  matchStartMs: number,
  player: Pick<ICombatUnit, "id" | "spellCastEvents">,
): { spellId: string; spellName: string; castMs: number } | null {
  const window = {
    applyMs: matchStartMs + Math.round(cc.atSeconds * 1000),
    removeMs:
      matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000),
  };
  for (const e of player.spellCastEvents) {
    if (e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (!e.spellId || !IMMUNITY_IDS.has(e.spellId)) continue;
    // on the player themselves: a Blessing of Protection thrown on a teammate
    // the instant the paladin's own stun ran out ended nothing of his
    if (
      e.destUnitId &&
      e.destUnitId !== "0000000000000000" &&
      e.destUnitId !== player.id
    )
      continue;
    const castMs = e.logLine.timestamp;
    if (!castEndedCcWindow(window, castMs)) continue;
    return {
      spellId: e.spellId,
      spellName: getEnglishSpellName(e.spellId, e.spellName),
      castMs,
    };
  }
  return null;
}

/**
 * Would the listed CC-avoidance buff `buffId` (`CC_AVOIDANCE_BUFF_SPELLS`)
 * stop the control `ccSpellId`? The buff half of `applicableCCAvoidanceIds`
 * — one predicate for "which tools would have applied" (cc-avoidable) and
 * "is the healer covered at this instant" (`analyzeHealerExposureAtBurst`,
 * T128: a healer under Nullifying Shroud was listed Full-DR controls).
 * A mechanic-limited buff (`MECHANIC_LIMITED_AVOIDANCE_BUFFS`) stops only a
 * control of one of its DB2 mechanics; the rest ask the official school
 * immunity, then the hand magic-only rule.
 */
export function avoidanceBuffCoversCc(
  buffId: string,
  ccSpellId: string,
  ccSpellName: string = getEnglishSpellName(ccSpellId, ""),
): boolean {
  // a Druid form stops Polymorph / Hex only (DB2 aura 77, mechanic 17) —
  // the forms are no table entry; `applicableCCAvoidanceIds` offers them by
  // the same name test
  if (DRUID_FORM_BUFFS.has(buffId)) return /polymorph|hex/i.test(ccSpellName);
  if (MECHANIC_LIMITED_AVOIDANCE_BUFFS.has(buffId)) {
    const mech = ccMechanicOf(ccSpellId);
    if (mech !== undefined && immunityMechanics(buffId)?.includes(mech))
      return true;
    return false;
  }
  const covers = immunityCoversSpell(buffId, ccSpellId);
  if (covers === false) return false; // 官方判定:挡不住
  if (covers === undefined) {
    // 官方缺这个免疫的 aura39 行(反魔法护罩/法术反射/剑刃风暴/龟盾…)
    // the control is what the shield would stop, and its school can differ
    // from the button's: Intimidation 19577 is Nature, its stun 24394
    // Physical (226-3-3158 0:52: Cloak of Shadows named against it), while
    // Binding Shot's physical tether 117405 is no control, its stun 117526
    // Arcane
    const controls = [...castAndEffectIds(ccSpellId)].filter(
      (id) => SPELL_CATEGORIES[id]?.type === "cc",
    );
    const ccIsPhysical = (controls.length > 0 ? controls : [ccSpellId]).every(
      (id) => isPhysicalSpell(id) ?? PHYSICAL_CC_IDS.has(id),
    );
    if (MAGIC_ONLY_IMMUNITY_IDS.has(buffId) && ccIsPhysical) return false;
  }
  return true;
}

/**
 * DEFENSIVE-001 (cc-avoidable, 2026-08-07, BACKLOG #18 second batch): pure
 * derivation of "which avoidance spell ids would explain dodging this CC
 * application" — the identical gating rules the CC Avoidance Correlation
 * sweep below applies inline while deciding `ccAvoidedInstances` (buff
 * school gate: a magic-only immunity cannot explain a physical CC; Druid
 * forms only credited for Polymorph/Hex, never a ground CC or another
 * targeted CC; mobility credited for any ground CC, or a targeted CC only
 * via TARGETED_CC_DODGE_SPELLS). Extracted as its own exported pure function
 * — rather than re-derived a second time in candidateFindings.ts — because
 * cc-avoidable asks a different question of the SAME predicate: not "was
 * this CC avoided" (ccAvoidedInstances, computed from what actually
 * happened), but "for a CC that landed, which of these tools WOULD have
 * applied" (a hypothetical the inline sweep never needs to ask, because it
 * only runs for CCs that were NOT credited with an avoidance). Shared-
 * predicate rule (CLAUDE.md): the gating logic for "which avoidance ids
 * apply to this CC" lives in exactly one place; both call sites (this
 * function and the inline sweep) must be read together when either changes.
 * Additive: this function is never called from the inline sweep above, so it
 * changes zero existing behavior.
 */
export function applicableCCAvoidanceIds(
  ccSpellId: string,
  ccSpellName: string,
): Set<string> {
  const out = new Set<string>();
  const isGroundCC = isGroundCc(ccSpellId);

  // A. Buff-based avoidance. 官方优先(GH #29 阶段 1):学派掩码知道两边时直接
  // 判定「这个免疫挡不挡得住这个控」;官方缺数据时才回退到原来的手工单向规则。
  //
  // 原规则只有一个方向 —— 「纯魔法免疫挡不住物理控」—— 没有反向,于是**纯物理
  // 免疫被推荐去躲魔法控**:250 场实测 2 条建议用保护祝福(SCHOOL_IMMUNITY 掩码
  // = 1,仅物理)躲 Sleep Walk(SchoolMask = 8,自然系)。
  //
  // 回退分支里 CC 的「是不是物理」也改问官方(`isPhysicalSpell`),手工的
  // PHYSICAL_CC_IDS 只在官方没有该 id 时兜底:那 9 条本身没写错,但漏了制裁之锤
  // (神圣)、暗影之怒(暗影)、混沌新星(多学派)这些魔法控 —— 手工名单证不了全。
  for (const buffId of CC_AVOIDANCE_BUFF_SPELLS.keys())
    if (avoidanceBuffCoversCc(buffId, ccSpellId, ccSpellName)) out.add(buffId);
  for (const formId of DRUID_FORM_BUFFS.keys())
    if (avoidanceBuffCoversCc(formId, ccSpellId, ccSpellName)) out.add(formId);
  // B. Mobility-based avoidance: any repositioning spell dodges a ground CC;
  // only the TARGETED_CC_DODGE_SPELLS subset dodges a targeted CC. Druid
  // forms never count here (H14: shapeshifting does not reposition the
  // player out of a ground AoE, and the buff branch above already handles
  // their Polymorph/Hex-only case).
  for (const moveId of REPOSITIONING_SPELL_IDS.keys()) {
    if (DRUID_FORM_BUFFS.has(moveId)) continue;
    if (isGroundCC || TARGETED_CC_DODGE_SPELLS.has(moveId)) out.add(moveId);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

export interface ICCInstance {
  atSeconds: number;
  durationSeconds: number;
  /** How long this application was going to run: the CC's official full
   * duration for its caster, lengthened by an Oppressing Roar that was on the
   * player as it landed (`ccFullDurationForApplication`), × its DR level's
   * share (`drDurationFactor`) — what the break binder ranks "time left" by
   * and what "cut short of its official end" is read against. Undefined when
   * the game has no fixed duration for it (Maim). */
  expectedDurationSeconds?: number;
  /** The round ended with this CC still on the player: its window is clipped
   * at the round end (`roundEndMs`), or the log has no REMOVED for it and the
   * round ended before its full length. `durationSeconds` is then the time
   * from the landing to the round's end, not how long the CC lasted (FT-T09:
   * 64 of 628 distinct "0s" control lines on the 605-file capture were CCs
   * of 2.7–6 s the round end cut). */
  stillOnAtRoundEnd?: true;
  /**
   * Match seconds of every SPELL_AURA_REFRESH of this aura, from its own
   * source, INSIDE this instance (F06c). A refresh its source cast for
   * starts a new instance (ruling A51, `castBackedRefresh`); these are the
   * ones that did not, so the instance runs across them: its
   * `durationSeconds` is more than one application can last and its DR
   * level is the first application's. Terror of the Skies is the case in
   * the corpus — Deep Breath applies it under another id, so the refresh has
   * no cast of its own id behind it: 8 instances on the 605 files ran
   * 3.4–4.5 s on a 3 s stun, each REFRESHed 1.9–3.0 s in and gone 1.50 s
   * after that (fix-FT/scripts/n4_terror_refresh.py, 6 of them read row by
   * row). The line says where the refresh is (`formatCcRefreshed`); DR
   * accounting is untouched.
   */
  refreshedAtSeconds?: number[];
  spellId: string;
  spellName: string;
  sourceName: string;
  /**
   * The source unit's GUID (GH #99). `sourceName` alone cannot identify a
   * summon: both teams field same-named totems/pets, so a name lookup returns
   * whichever one the unit table holds first and the rendered line credits the
   * wrong side. Consumers that need the owning player must resolve THIS.
   */
  sourceId: string;
  sourceSpec: string;
  /** F16 retest idx 21: the source is the holder's OWN teammate (or that
   * teammate's summon), whose control reached the holder while it was charmed
   * (Mind Controlled) — the line says so (`CC_FROM_OWN_TEAM_TAG`). */
  fromOwnTeamWhileCharmed?: true;
  /** The log records a damage break or a dispel at this CC's removal
   * (`ccEndedByLoggedCause`, F15 R3) — no later press ended it. */
  endedByLoggedCause?: true;
  /** The log has no REMOVED for it (its end is the official length). */
  noRemoved?: true;
  /** Its full length on the holder when its logged length is DR evidence
   * (`ccLengthIsDrEvidence`) — what the DR walk read inside
   * `DR_RESET_TICK_MS`, carried so the Q2 point queries
   * (`getDRLevelAtTime`) read the same evidence (codex 20-F25-04 #1). */
  drFullSeconds?: number;
  damageTakenDuring: number;
  /**
   * `racial_break` (2026-08-12): the CC was removed by a racial that does what
   * the PvP trinket does (Every Man for Himself, Will of the Forsaken, …).
   * It is deliberately NOT folded into `used` — the trinket itself was not
   * pressed, and prompts render this state verbatim, so calling it "used"
   * would state something the log does not say. What it must never be is
   * `available_unused`: the player did break out, and 35 of 2730
   * available-unused windows across 120 local matches were exactly this
   * (measured before the fix).
   */
  trinketState:
    | "used"
    | "racial_break"
    | "available_unused"
    | "on_cooldown"
    | "passive_trinket"
    /** an unseen Medallion press leaves the trinket's return uncertain at
     * this instant (`pvpTrinketStateAt`, T368): neither ready nor on
     * cooldown is claimed */
    | "uncertain";
  /** With `uncertain`: the action stack does not know it, where the ledger
   * says one of the others — left out of what is told (ruling 2026-12-31). */
  trinketUntold?: true;
  /** Which racial — or, since enemy-def F-E21 / ruling A′15, class ability
   * (Blink, Berserker Shout …) — removed it. Only set when trinketState ===
   * "racial_break". */
  breakRacialName?: string;
  /** A trinket-equivalent racial this player demonstrably has (it was pressed
   * earlier in the round) that was still on its OWN cooldown when this CC
   * landed — the racial's official cooldown, not the trinket lock it causes.
   * Absent when no such racial was pressed or it was ready again. */
  breakRacialOnCd?: { name: string; secondsLeft: number };
  /** Seconds until trinket is ready again. Only populated when trinketState === 'on_cooldown'. */
  trinketCDSecondsLeft?: number;
  /** `trinketCDSecondsLeft` is the LATER bound: an unseen Medallion press
   *  (somewhere in [batch − lead, batch]) leaves the countdown's whole
   *  second open, so the line prints `≤N` (M8 assembly review 80-PIPE-267-M8
   *  #6, ccada8e6 r0 0:38: 95 or 96 s). */
  trinketCDLeftIsUpperBound?: boolean;
  /** DR state at the time this CC was applied. null if spell not in DR category map. */
  drInfo: IDRInfo | null;
  /**
   * Distance in yards between caster and target at the moment of CC application.
   * null when advanced logging is absent.
   */
  distanceYards: number | null;
  /**
   * Whether the caster had unobstructed line of sight to the target.
   * null when arena geometry is not mapped or advanced logging is absent.
   */
  losBlocked: boolean | null;
}

export interface ICCBreakableWindow {
  applyMs: number;
  removeMs: number;
  /** `applyMs` + the length this CC was going to run: its official full
   * duration for its caster × its DR level's share (`drDurationFactor`).
   * Absent when the game has no fixed duration for it (Maim scales with
   * combo points). */
  officialEndMs?: number;
  /** The log records another cause at the removal (`ccEndedByLoggedCause`):
   * a press logged after `removeMs` cannot have ended it. */
  endedByLoggedCause?: boolean;
  /** The log has no REMOVED for it: `removeMs` is the official length the
   * window was closed at, not an observed end. */
  noRemoved?: boolean;
}

/**
 * Generic CC break attribution binder (B111).
 * Given a list of breakable windows and a break cast timestamp, binds the cast
 * to ONE CC window active at the cast (within the tolerances).
 *
 * Which one, when several are active (triage 2026-09-29, enemy-def F-E15): the
 * CC with the most OFFICIAL time left at the cast — that is the control the
 * break was pressed against. The old rule, "longest-active", credited a Leg
 * Sweep 0.09 s from its natural end over a Cyclone with 4.16 s left
 * (bd790c92 1:38), and a Hammer of Justice with 0.13 s left over a Psychic
 * Scream with 3.87 s (0777a8e0 0:51). A window with no official duration
 * counts as 0 s left, so it is credited only when no CC of known length had
 * time left; ties (and windows that carry no `officialEndMs` at all) fall back
 * to the longest observed window, i.e. the old rule. "Official" is the full
 * duration for the caster shortened by the application's DR level — a
 * Psychic Scream at 50 % DR was going to last 3 s, not 6.
 *
 * Before any of that, three tiers: a CC that ENDED at the cast
 * (`castEndedCcWindow`, the F-E20 predicate — the press is at or after the
 * landing and within `PRESS_ENDED_CC_LAG_MS` of the removal) beats one that
 * was merely on the unit when the cast was made, and that beats one that
 * landed AFTER the cast — a CC applied after the cast line cannot be what the
 * press removed. "Active at the cast" includes a CC that lands up to 250 ms
 * after it, and such a CC always has the most official time left — so ranked
 * on time left alone, a player who trinkets a Kidney Shot and eats a Cheap
 * Shot 173 ms later (7a24f4b3 0:59) reads "trinket broke Cheap Shot" over a
 * Cheap Shot that ran its course, and the Kidney Shot the trinket did end
 * reads as sat through. 101 of the 605 S2 files (fix-KA/breakBindProbe.ts,
 * 2026-10-01): 7 of 983 trinket-bound CCs outlived the press by 0.6–6.1 s,
 * each pressed 22–173 ms before it landed, 6 of them with another CC ending
 * at the press. The middle tier keeps a CC removed 10–50 ms before the press
 * (inside the binder's own `afterRemovalMs`, outside the 10 ms lag) ahead of
 * the late lander too — 7 of 992 trinket-bound CCs sit in that band (Fable
 * review of this change). With every candidate in one tier the ranking is
 * the time-left rule alone.
 */
/** A control window whose removal came at or after its official end (DR
 * included): it ran out, nothing broke it.
 *
 * With `pressMs` — the break press the caller is about to credit — a removal
 * short of the official end by no more than the timer's jitter
 * (`AURA_NATURAL_END_JITTER_S`) is the control running out too, when the
 * press came later than `PRESS_ENDED_CC_LAG_MS` after it: a press that ends
 * a control is logged within that lag of the removal, so this removal was
 * not the press's. T169 (round 14 D9, 449dd530 3:49): a Holy Word: Chastise
 * that ran 2.997 s of its 3 s, the Medallion 83 ms after it came off, read
 * `used PvP trinket out of Holy Word: Chastise`. 605 capture, controls that
 * nothing ended (no BROKEN row, dispel or Medallion near), table length:
 * 12,328 end on or up to 50 ms past it, 3,011 are 1–10 ms short, 586 11–25,
 * 156 26–50, 74 51–100 (scan5 t169 `naturalEndShortfall`). A press AT the
 * removal still broke what it removed, however little was left. */
export function ranFullLength(
  w: Pick<
    ICCBreakableWindow,
    "applyMs" | "removeMs" | "officialEndMs" | "noRemoved"
  >,
  pressMs?: number,
): boolean {
  if (w.noRemoved || w.officialEndMs === undefined) return false;
  if (w.removeMs >= w.officialEndMs) return true;
  return (
    pressMs !== undefined &&
    pressMs - w.removeMs > PRESS_ENDED_CC_LAG_MS &&
    w.removeMs >= w.officialEndMs - AURA_NATURAL_END_JITTER_S * 1000
  );
}

export function bindBreakToWindow<T extends ICCBreakableWindow>(
  windows: T[],
  castTs: number,
  toleranceMs = TRINKET_BREAK_TOLERANCE_MS,
  afterRemovalMs = TRINKET_BREAK_AFTER_REMOVAL_MS,
): T | undefined {
  let primary: T | undefined;
  let primaryTier = -1;
  let primaryLeftMs = -1;
  let primaryDurationMs = -1;
  for (const w of windows) {
    const activeAtCast =
      castTs >= w.applyMs - toleranceMs &&
      castTs <= w.removeMs + afterRemovalMs;
    if (!activeAtCast) continue;
    // a removal the log gives another cause for, before the press (F15 R3)
    // in the removal's own ms too: a press timed at its own aura lands in
    // the ms the control came off, and a BROKEN / dispel row there is the
    // log naming another cause (breakFactScan trinketAfterCause, 173-1 0:14:
    // Howl of Terror broken by a reflected Pyroblast, the Medallion's aura
    // in the same ms)
    if (w.endedByLoggedCause && castTs >= w.removeMs) continue;
    // fact2 R3 (2026-10-20): one that ran its full official length (DR
    // included) ended on its own — `ccsRemovedByPress`' rule, now the
    // binder's too (179b83ac 5:31: a Mortal Coil landing 204 ms after the
    // Medallion and lasting its 3.003 s took the press from the Dismantle it
    // removed)
    if (ranFullLength(w, castTs)) continue;
    // fact2 605: one that landed AFTER the press and stayed on past the
    // tolerance was not ended by it — a length that depends on the press
    // that applied it (Maim's combo points) never reaches its table length,
    // so the full-length test cannot see it (148-6 0:39: the Medallion
    // removed a Water Elemental's Freeze; a Maim landing 105 ms later ran
    // 4.5 s and took the press)
    if (w.applyMs > castTs && w.removeMs > castTs + toleranceMs) continue;
    // 2 = ended at the cast; 1 = on the unit when the cast was made (it may
    // have been removed up to `afterRemovalMs` earlier); 0 = landed after it.
    const tier = castEndedCcWindow(w, castTs) ? 2 : w.applyMs <= castTs ? 1 : 0;
    if (tier < primaryTier) continue;
    const leftMs =
      w.officialEndMs === undefined ? 0 : Math.max(0, w.officialEndMs - castTs);
    const durationMs = w.removeMs - w.applyMs;
    if (
      tier > primaryTier ||
      leftMs > primaryLeftMs ||
      (leftMs === primaryLeftMs && durationMs > primaryDurationMs)
    ) {
      primaryTier = tier;
      primaryLeftMs = leftMs;
      primaryDurationMs = durationMs;
      primary = w;
    }
  }
  return primary;
}

export function findBrokenCC(
  instances: ICCInstance[],
  matchStartMs: number,
  castTsMs: number,
): ICCInstance | undefined {
  const breakable = instances.map((cc) => {
    const applyMs = matchStartMs + Math.round(cc.atSeconds * 1000);
    return {
      cc,
      applyMs,
      removeMs:
        matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000),
      ...(cc.expectedDurationSeconds !== undefined
        ? { officialEndMs: applyMs + cc.expectedDurationSeconds * 1000 }
        : {}),
      ...(cc.endedByLoggedCause ? { endedByLoggedCause: true } : {}),
      ...(cc.noRemoved ? { noRemoved: true } : {}),
    };
  });
  return bindBreakToWindow(breakable, castTsMs)?.cc;
}

/**
 * F15 / fact1215 R3: every CC a break press removed — the one the binder
 * names (`findBrokenCC`) and any other that ended at the press
 * (`castEndedCcWindow`, the predicate `ccRemovalCause` reads), minus one the
 * log already gives another cause for. 6bf253f2 2:16: the Medallion ended a
 * Hammer of Justice and a Polymorph in one ms; the binder names the
 * Polymorph (more time left), and KILL ATTEMPTS, asking only for that one,
 * read the stun attempt as "not enough damage".
 */
export function ccsRemovedByPress(
  instances: ICCInstance[],
  matchStartMs: number,
  castTsMs: number,
): ICCInstance[] {
  const bound = findBrokenCC(instances, matchStartMs, castTsMs);
  const out = bound ? [bound] : [];
  for (const cc of instances) {
    if (cc === bound) continue;
    const applyMs = matchStartMs + Math.round(cc.atSeconds * 1000);
    const removeMs =
      matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000);
    // the binder's own rule (`bindBreakToWindow`: `castTs >= removeMs`) — a
    // press in the very ms a logged dispel removed it is not its cause
    // (codex 60-POSTHOC-10b #1: dispel + Medallion in one ms read "trinketed
    // out" on KILL ATTEMPTS)
    if (cc.endedByLoggedCause && castTsMs >= removeMs) continue;
    // and it was cut short: one that ran its full official length (DR
    // included) ended on its own, whatever was pressed in that ms — the
    // break-ability path's rule (agy review 20-F15-05)
    if (
      ranFullLength({
        applyMs,
        removeMs,
        ...(cc.noRemoved ? { noRemoved: true } : {}),
        ...(cc.expectedDurationSeconds !== undefined
          ? { officialEndMs: applyMs + cc.expectedDurationSeconds * 1000 }
          : {}),
      })
    )
      continue;
    if (castEndedCcWindow({ applyMs, removeMs }, castTsMs)) out.push(cc);
  }
  return out;
}

/**
 * F15 / fact1215 R3: did a break press at `pressMs` end the silence applied
 * at `fromMs` and removed at `endMs`? The Medallion is logged up to a few ms
 * after the removal it caused (enemy-def F-E17, dfcccbf2: removed 21.020,
 * trinket 21.021 — `TRINKET_BREAK_AFTER_REMOVAL_MS`), and within 300 ms
 * before it. One predicate for both sides' `[SILENCE]` tail ("trinket broke
 * this silence") and the `[ENEMY TRINKET]` line's `out of` — the enemy side
 * had no trinket times at all (364e3201: Spider Venom and Silence ended by a
 * Medallion read as plain `| 1s`).
 */
export function pressEndedSilence(
  fromMs: number,
  endMs: number,
  pressMs: number,
  /** the silence aura: one that lasted its official length ran out — no
   * press broke it (codex 20-F16-02 #2; the CC binder's `ranFullLength`) */
  spellId?: string,
  /** the silenced unit: an Oppressing Roar on it at the landing lengthens
   * the silence (codex 20-F16-08 #2: 5.2 s, trinketed at 4.5 s), a
   * Prismatic Barrier on it shortens a Magic one (GH #126) */
  holder?: ICombatUnit,
): boolean {
  if (spellId && silenceRanFullLength(fromMs, endMs, spellId, holder, false))
    return false;
  return (
    pressMs >= fromMs &&
    pressMs <= endMs + TRINKET_BREAK_AFTER_REMOVAL_MS &&
    endMs - pressMs <= 300
  );
}

/** A silence that lasted its official length (an Oppressing Roar on the
 * holder at the landing lengthens it, a Prismatic Barrier shortens a Magic
 * one) ran out: no press broke it. `pressEndedSilence`'s test, and
 * `breakPressEndedSilence`'s — the latter with its DR level read too
 * (`withDr`). The trinket path reads no DR yet: that is older than T370 and
 * out of its scope (recorded with the ticket's hand-back). */
function silenceRanFullLength(
  fromMs: number,
  endMs: number,
  spellId: string,
  holder: ICombatUnit | undefined,
  withDr: boolean,
  /** the silence's caster: two Silences on one ms from two priests land
   * Full and 50 % — the DR level is this caster's application's (codex
   * 80-PIPE-267-M8 #3, as the setup tag's `drLevelAtLanding` reads it) */
  srcUnitId?: string,
): boolean {
  const official = ccFullDurationForApplication(
    spellId,
    undefined,
    holder ? ccLandingStateAtMs(holder, spellId, fromMs) : NO_CC_LANDING_STATE,
  );
  if (official === undefined) return false;
  const ranMs = endMs - fromMs;
  if (ranMs >= official * 1000) return true;
  // DR included, as the CC binder's `ranFullLength` reads it (codex
  // 85-tk-L6-T370-1 #2: a Silence on 50 % after a Spider Venom ran its 2 s
  // and a Stoneform pressed then read "cut short — it had not expired"):
  // the level it landed at on the holder's own silence history
  // (`buildCcCategoryHistory` + `drLevelAtLanding`, the dispel cell's walk)
  if (!holder || !withDr) return false;
  const category = getDRCategory(spellId);
  if (!category) return false;
  const level = drLevelAtLanding(
    buildCcCategoryHistory(
      holder,
      category,
      0,
      undefined,
      ccLengthIsDrEvidence,
    ),
    { applyMs: fromMs, spellId, srcUnitId },
  );
  return ranMs >= official * drDurationFactor(level) * 1000;
}

/** Pipeline T370 (GH #143 item 2): did this break press (a racial or class
 * break other than the PvP trinket, `breakAbilityPresses`) end this silence?
 * The CC binder's three tests for a non-trinket break: the break removes it
 * (`breakRemovesCc` — Stoneform / Fireblood a Magic or Poison silence, by
 * dispel type), the press ended it (`castEndedCcWindow`), and it was cut
 * short (`silenceRanFullLength`). 747e6472 r0 0:44: Fireblood's buff at
 * .495, the Priest's Silence REMOVED at .496. */
export function breakPressEndedSilence(
  fromMs: number,
  endMs: number,
  press: { ts: number; spellId: string },
  spellId: string,
  holder?: ICombatUnit,
  /** the silence's caster (`silenceRanFullLength`'s DR level) */
  srcUnitId?: string,
): boolean {
  return (
    breakRemovesCc(press.spellId, spellId) &&
    castEndedCcWindow({ applyMs: fromMs, removeMs: endMs }, press.ts) &&
    !silenceRanFullLength(fromMs, endMs, spellId, holder, true, srcUnitId)
  );
}

/** enemy-def F-E18: the disarm a PvP trinket press broke — `bindBreakToWindow`
 * (the CC binder, same tolerances) over the disarm windows. A disarm has no
 * official end here, so the ranking is ended-at-the-press, then on-the-unit,
 * then the longer window. Also the `[DISARM]` line's trinket tail (cc-dr
 * F-DA1), through `disarmsRemovedByPress`, on both sides.
 *
 * A disarm the round ended on (`stillOnAtRoundEnd`: its removal was logged
 * after the round's end, or never) was not removed by any press, and is not
 * bound (pipeline T297; the enemy side's codex 85-tk-L4-T252-1 #1: 605
 * 1405c83e r1 2:54, a Disarm on at the deciding death 175.750 s, its
 * removal and a Medallion both logged at 175.782 s, printed `trinket broke
 * this disarm`). Its window ends at the round's end, so a press just after
 * it fell inside the binder's after-removal allowance. The same for a root
 * (`findBrokenRoot`). */
export function findBrokenDisarm(
  instances: IRootInstance[],
  matchStartMs: number,
  castTsMs: number,
): IRootInstance | undefined {
  const breakable = instances
    .filter((d) => !d.stillOnAtRoundEnd)
    .map((d) => {
      const applyMs = matchStartMs + Math.round(d.atSeconds * 1000);
      // a disarm that lasted its official length ran out (codex 20-F16-02 #2:
      // Dismantle 10–15 s then a Medallion at 15.001 read `out of Dismantle`);
      // undiminished, so a DR-shortened one is still read as before. The
      // length as it landed when the instance carries it (codex 20-F16-08 #2)
      const official =
        d.fullDurationSeconds ?? ccFullDurationSeconds(d.spellId);
      return {
        d,
        applyMs,
        removeMs:
          matchStartMs + Math.round((d.atSeconds + d.durationSeconds) * 1000),
        ...(official !== undefined
          ? { officialEndMs: applyMs + official * 1000 }
          : {}),
        ...(d.endedByLoggedCause ? { endedByLoggedCause: true as const } : {}),
      };
    });
  return bindBreakToWindow(breakable, castTsMs)?.d;
}

/**
 * F20 D9: every disarm a break press removed — the one the binder names
 * (`findBrokenDisarm`) and any other that ended at the press
 * (`castEndedCcWindow`), minus one the log gives another cause for or that
 * ran its full length (`ccsRemovedByPress`' rules). The `[DISARM]` tail asks
 * this per disarm, whatever CC the same press broke: c992ce75 0:14, one
 * Medallion ended a Shockwave and a Disarm in one ms, the CC-first
 * `[TRINKET]` reading named only the stun and the `[DISARM]` line printed a
 * bare `| 3s`. The binder's wider window is asked only when no CC took the
 * press (`findBrokenCC` over `ccInstances`, the `[TRINKET]` line's order);
 * every other disarm is the press's when it came off within
 * `PRESS_ENDED_CC_LAG_MS` of the press instant (`pvpTrinketUses`: the
 * Medallion's buff row), CC or not. A Medallion logs its removals just
 * before its buff row: 605 s1/53-1 0:19 Dismantle 8 ms, Crippling Poison
 * 7 ms, Howl of Terror 0 ms before it; s0/4-6 2:23 Sticky Tar Bomb 1 ms;
 * s0/53-1 6:03 Leg Sweep 3 ms, Grapple Weapon 1 ms — each disarm cut far
 * short (an earlier CC-first rule that took only the CC's own ms dropped
 * all three tails). A disarm that came off in the bound CC's own logged ms
 * is the press's too, however far the press instant sits (no buff row: the
 * cast row stands in; codex 20-F20-40). Only a logged removal counts, the
 * disarm's and the CC's: an end estimated from the official length or cut
 * at the round's end is no removal (codex 20-F20-37 / 38).
 */
/** The head of a `[DISARM]` line's tail when a PvP trinket press ended the
 * disarm — one wording for both sides' lines (`trinketCcOnTeam.ts`,
 * `ccOnEnemy.ts`) and the gate that re-reads them
 * (`checkDisarmTrinketTail`). */
export const DISARM_TRINKET_BROKE_HEAD = "trinket broke this disarm";
export function disarmsRemovedByPress(
  instances: IRootInstance[],
  matchStartMs: number,
  castTsMs: number,
  ccInstances: ICCInstance[],
): IRootInstance[] {
  const cc = findBrokenCC(ccInstances, matchStartMs, castTsMs);
  // the bound CC's own logged removal: a disarm that came off in that ms went
  // with it, even when the press instant is the cast row (no buff row logged,
  // `pvpTrinketUses`' fallback) and sits past the lag (codex 20-F20-40)
  const ccRemoveMs =
    cc && !cc.stillOnAtRoundEnd && !cc.noRemoved
      ? matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000)
      : undefined;
  const bound = cc
    ? undefined
    : findBrokenDisarm(instances, matchStartMs, castTsMs);
  const out = bound ? [bound] : [];
  for (const d of instances) {
    if (d === bound) continue;
    const applyMs = matchStartMs + Math.round(d.atSeconds * 1000);
    const removeMs =
      matchStartMs + Math.round((d.atSeconds + d.durationSeconds) * 1000);
    if (d.endedByLoggedCause && castTsMs >= removeMs) continue;
    const official = d.fullDurationSeconds ?? ccFullDurationSeconds(d.spellId);
    if (
      ranFullLength({
        applyMs,
        removeMs,
        ...(d.stillOnAtRoundEnd ? { noRemoved: true } : {}),
        ...(official !== undefined
          ? { officialEndMs: applyMs + official * 1000 }
          : {}),
      })
    )
      continue;
    // an end the log did not write (no REMOVED, or the round's end) is no
    // removal a press made
    if (d.noRemoved || d.stillOnAtRoundEnd) continue;
    if (
      castEndedCcWindow({ applyMs, removeMs }, castTsMs) ||
      (removeMs === ccRemoveMs && castTsMs >= applyMs)
    )
      out.push(d);
  }
  return out;
}

/** fact5 retest r1 10299a17 / d64022ad: the root a PvP trinket press broke
 * (a Medallion removes movement impairments too) — the disarm binder over
 * the root windows, asked after the CC and the disarm ones. 10299a17 0:12:
 * Mass Entanglement's REMOVED logged in the Medallion's own ms, the line
 * read `used PvP trinket` with no control. */
export function findBrokenRoot(
  instances: IRootInstance[] | undefined,
  matchStartMs: number,
  castTsMs: number,
): IRootInstance | undefined {
  return findBrokenDisarm(instances ?? [], matchStartMs, castTsMs);
}

export interface IRootInstance {
  atSeconds: number;
  durationSeconds: number;
  spellId: string;
  spellName: string;
  sourceName: string;
  /**
   * The source unit's GUID (GH #99). `sourceName` alone cannot identify a
   * summon: both teams field same-named totems/pets, so a name lookup returns
   * whichever one the unit table holds first and the rendered line credits the
   * wrong side. Consumers that need the owning player must resolve THIS.
   */
  sourceId: string;
  sourceSpec: string;
  /** A disarm's full length as it landed (`ccFullDurationForApplication`:
   * the caster's talents, an Oppressing Roar on the holder), undiminished —
   * what `findBrokenDisarm` reads as "ran out" */
  fullDurationSeconds?: number;
  /** A disarm the round ended on (`ICCInstance.stillOnAtRoundEnd`, same
   * rule — F02b; a root too since A2, 2026-10-24): `durationSeconds` is
   * then landing → round end. */
  stillOnAtRoundEnd?: true;
  /** The log has no REMOVED for it: its end is an estimate, not a removal
   * (`ICCInstance.noRemoved`) */
  noRemoved?: true;
  /** a root the log shows another cause ending (a dispel of it, a break —
   * `ccEndedByLoggedCause`, the CC instances' reading): no trinket press
   * after it removed it (codex 20-F18-07 #1) */
  endedByLoggedCause?: true;
}

/** BACKLOG #36(b): what the player did in the `POST_KICK_WINDOW_S` after
 * eating a kick. The lockout duration itself carries no information (840
 * corpus kicks all land in 3–4s — modern school lockouts are fixed), so the
 * teachable severity axis is the BEHAVIOR while locked:
 *   - "switched": cast something the lock does not cover — a spell with at
 *     least one school outside the interrupted spell's (`schoolLockedBy`;
 *     until 2026-10-01 the test was "shares no bit", which called Starsurge
 *     locked by a Nature lock while the log shows it going out)
 *   - "acted": cast something, but a fully locked or unknown school (waited
 *     the lockout out, or masks unavailable — three-state data, never guessed)
 *   - "idle": zero casts for the whole window — the paralysis case
 *
 * ⚠ **"switched" is NOT "kept playing through the lockout"** — that reading
 * was in this comment until 2026-09-06 and it is wrong. The test is a school
 * mask, not a hardcast, so ANY cast qualifies: measured over 400 corpus
 * rounds, only 16/292 switches had their own `SPELL_CAST_START`; the rest
 * were instants — Cat Form, Hover, Will to Survive, even the PvP trinket
 * (`packages/eval/scripts/postKickSwitchAudit.ts`). Downstream text must
 * therefore name the cast and qualify it (`switchSpellName` /
 * `switchWasHardCast`) rather than assert the player kept casting.
 *
 * The same correction applies to the corpus anchor below: what it measured
 * is the rate of pressing ANY off-school ability, not of casting through a
 * lockout, so **it does not support a severity ordering on its own**. Left
 * here because the rate itself is real and reproducible.
 *
 * Corpus anchor (500 matches, healer-study school_probe): switch rates track
 * spec kit ceilings (Disc 76–80% vs Holy Paladin 8%), so cross-spec
 * comparison is kit × skill; within-spec, the idle rate is the coachable
 * half. */
export type PostKickBehavior = "switched" | "acted" | "idle";

/**
 * How coachable a post-kick behaviour is — **lower sorts first** (most
 * coachable), consumed by `kickEatenEvents`' cap selection.
 *
 * Replaces the flat `idle 0 / acted 1 / switched 2` table (2026-09-06). That
 * table asserted "switched is the least coachable", and the assertion is
 * only supported for the switches that were a real hardcast: measured over
 * 400 rounds, that is **16 of 292**. For the other 95% — an off-school
 * instant — the old rank had no evidence behind it at all, and the concrete
 * cost was that a player who was shut down and pressed one instant heal
 * (Holy Priest 1bad0a5c t=15.4, the whole 5 s window is that single cast)
 * sorted BELOW someone who cast normally after the lockout expired.
 *
 * The three tiers are exactly what the data supports, no more:
 *  - `0` **idle** — zero casts for the whole window. The paralysis case.
 *  - `1` **acted, or switched-by-instant** — did something, but nothing here
 *    says whether it helped. An off-school instant can be a good disengage
 *    (Cat Form + Wild Charge) or near-paralysis (one instant heal), and this
 *    module **cannot tell those apart** — so they are not ranked against
 *    each other or against `acted`. Deliberately a tie.
 *  - `2` **switched by a real hardcast** — demonstrably kept casting through
 *    the lockout. The only group the "least coachable" claim was ever true
 *    of.
 *
 * `switchWasHardCast === null` (no cast-start data, old archive) stays in
 * tier 1: absence of evidence must not promote a line into the
 * "demonstrably fine" tier.
 *
 * `rejectedPresses` (2026-09-24, reliability audit A1): the number of the
 * player's presses in the same window that the game REJECTED
 * (SPELL_CAST_FAILED, after the shared `filterIntentGuardEvidence`). `idle`
 * only means "no SUCCESSFUL cast": 7c598eeb r0 @91 was idle with 7 rejected
 * presses (Mind Control out of line of sight, then while disoriented) and sat
 * in tier 0 as the paralysis case. A player who kept pressing is not
 * paralysed, so an idle line with rejected presses drops to tier 1 — it
 * cannot claim "did something useful" either, which is exactly tier 1.
 *
 * `refusals` (user ruling 2026-12-31): the same drop when the log cannot show
 * the player's refused presses (`refusedPressesVisible` not `"yes"`). A
 * `rejectedPresses` of 0 is then an absent record, not "pressed nothing", and
 * tier 0 is only for a player who demonstrably pressed nothing: one round read
 * from the player's own log and from an opponent's led with different kicks.
 */
export function postKickSeverityRank(
  inst: Pick<IInterruptInstance, "postKick" | "switchWasHardCast">,
  rejectedPresses = 0,
  refusals: RefusedPressVisibility = "yes",
): number {
  if (inst.postKick === "idle")
    return rejectedPresses > 0 || refusals !== "yes" ? 1 : 0;
  if (inst.postKick === "switched" && inst.switchWasHardCast === true) return 2;
  return 1;
}

export interface IInterruptInstance {
  atSeconds: number;
  lockoutDurationSeconds: number;
  kickSpellId: string;
  kickSpellName: string;
  interruptedSpellId: string;
  interruptedSpellName: string;
  sourceName: string;
  /**
   * The source unit's GUID (GH #99). `sourceName` alone cannot identify a
   * summon: both teams field same-named totems/pets, so a name lookup returns
   * whichever one the unit table holds first and the rendered line credits the
   * wrong side. Consumers that need the owning player must resolve THIS.
   */
  sourceId: string;
  /**
   * The name a menu row prints for the kicker (pipeline T116): the player's
   * own name, or for a summon `<owner>'s <kind>` (`kickSourceLabel`) — a
   * pet's own name is client-localized and in no roster (`checkCjkLeak`),
   * the reading `nearestKickerName` already takes. `sourceName` stays the
   * log's name.
   */
  sourceLabel?: string;
  sourceSpec: string;
  postKick: PostKickBehavior;
  /** When the kicked cast's bar started, seconds since the match start; null
   * for a channel kick with no cast start. (F-K10a reads it to find a cast
   * the owner stopped just before.) */
  castStartS?: number | null;
  /** Seconds until the first cast after the kick; null when idle. */
  firstActionDelayS: number | null;
  /** That first cast's English name (work order 2026-10-14b fix 12: a
   * switched line named only the disjoint-school cast — 1b930c17 @155
   * "Spirit Walk 3.0s later" while Riptide, Nature, went out at +1.04 s,
   * right after the 0.7 s Nature lock). */
  firstActionSpellName?: string;
  /** Seconds after the kick at which the log shows the lock was already
   * over, before its modelled end: the first successful press of a spell the
   * lock fully covers (`schoolLockedBy`) that a lockout does prevent
   * (`isSchoolLockableCast`: silenceable, or pacify-only — T46). Triage 2026-09-29 F-K7a, user ruling A23
   * (2026-09-30): 1b930c17 @237 printed "pressed 3x but rejected (Surging
   * Totem、Riptide×2) inside the lockout; first successful cast 1.0s later" —
   * the two Riptide rejects came after Surging Totem had gone out.
   *
   * Read by the kick-eaten TEXT and its pressure window, and by the
   * `[CONSEQ]` line of the same kick (`healerKickLockEndS`, pipeline T548) —
   * each through `kickTextLockEndMs`. `lockoutDurationSeconds` stays the
   * modelled lockout for [RES] and the cannot-cast intervals.
   * null / absent = the log shows no such cast. Never set by a cast that does
   * not prove it: `LOCK_IGNORING_CAST_IDS`, a Stasis replay
   * (`stasisReplayWindows`), a spell a buff put on the button after the
   * kicked cast began (`isLockLateOverrideCast`, T322), or a spell DB2 does
   * not say a lockout prevents. */
  lockEndedBySuccessS?: number | null;
  /** The spells the player got out inside the modelled lockout: spell id →
   * seconds after the kick of its first SPELL_CAST_SUCCESS there (a Stasis
   * replay is not a press and is left out). Such a spell was demonstrably
   * not held by this lock, whatever its school — Demonic Circle: Teleport
   * (`LOCK_IGNORING_CAST_IDS`), a spell a lockout does not prevent — so a
   * later "not ready" on it is its own cooldown or the GCD, and the
   * kick-eaten TEXT does not list it as rejected inside the lockout
   * (re-eval 2026-10-08 I01, f4eb8c87 @60.2: Teleport went out 2.63 s into a
   * 3 s Shadow lock and its reject 0.35 s later read as a lockout reject).
   * The cast that sets `lockEndedBySuccessS` is in here too; the lock's own
   * end already cuts the list there. Absent / empty = none. */
  wentOutInLockS?: Record<string, number>;
  /** The kick's own spell ALSO left a silence on the player: seconds its
   * aura stayed on them as logged (cut at the round's end) — shorter than
   * the spell's length when it was dispelled or broken. Re-eval 2026-10-08,
   * F21. Shield of Virtue 217824 is both: DB2 effect 68 (interrupt cast,
   * mechanic 26) and aura 27 (silence), 4 s — the log has its SPELL_INTERRUPT
   * and, 3–6 ms later, its SPELL_AURA_APPLIED on the same player; while the
   * aura is on, a press of another school is refused "silenced" and one of
   * the interrupted school "not ready" (dfcccbf2 r6 @166.5: Frostfire Bolt /
   * Fire Blast silenced, Polymorph not ready; r5 08:54:37: the silence
   * trinketed off after 1.0 s and Polymorph still "not ready" 0.2 s later —
   * the school lock is its own effect). The row used to print the Arcane lock
   * alone, under a legend that calls every other school free.
   * Read off `silenceIntervals` — the `[SILENCE]` line's own reading — as
   * the interval of the kick's spell id from the kick's source that overlaps
   * the lockout. null / absent = the kick left no such aura. */
  kickSilenceS?: number | null;
  /** Reliability audit A3 (2026-09-25): seconds of the `POST_KICK_WINDOW_S`
   * window the player could NOT act for another reason than this kick's own
   * lockout (hard CC, silence, another kick — the shared
   * `buildCannotCastIntervals`). 825ca842 @303: Intimidation into Freezing
   * Trap ate ~2.6 s of the window and the line read as a choice. */
  ccInWindowS?: number;
  /** The player died this many seconds after the kick, inside the
   * `POST_KICK_WINDOW_S` window — the window ends there (triage kick-eaten
   * F-K7e, f4eb8c87 @173.4: a Dark Pact pressed 0.3 s after the player's own
   * death, reason "You are dead", read as "pressed 1x but rejected").
   * `firstDeathMs` is the one dead-at source. Absent when the player outlived
   * the window. */
  diedAfterKickS?: number;
  /** The round ended (`roundEndMs`: a Solo Shuffle round's ending death)
   * this many seconds after the kick, inside the window or the lock: the
   * window ends there, as at the player's own death (codex R6C-14 #1:
   * 5b724629 r5, a round over 0.41 s after the kick read "idle for 5s").
   * Absent when the round outlived the window, or the player died first. */
  roundEndedAfterKickS?: number;
  /** `switched` only: the cast that actually made the classification
   * "switched" — the first one in the window on a disjoint school. It is NOT
   * always `firstActionDelayS`'s cast: a same-school cast can come first
   * (measured 2026-09-06 on match 825ca842 — first cast 0.5s, the disjoint
   * one 2.0s), so the rendered line must pair the school claim with THIS
   * cast's own delay or it welds two different casts into one sentence. */
  switchSpellName: string | null;
  /** Seconds from the kick to `switchSpellName`'s cast. */
  switchDelayS: number | null;
  /** Whether that cast had its own `SPELL_CAST_START` — i.e. it was a real
   * hardcast rather than an instant.
   *
   * **Three-state on purpose.** `castStartEvents` is optional on archived
   * docs (`parser-compat/src/types.ts`), and `parser-compat` exposes NO
   * channel events at all, so a channelled cast is indistinguishable from an
   * instant. `true` = a CAST_START was found; `false` = the field was
   * populated and no CAST_START matched (instant OR channel); `null` = no
   * cast-start data for this unit, nothing may be claimed either way.
   *
   * Why this exists (2026-09-06 audit, packages/eval/scripts/
   * postKickSwitchAudit.ts): the `switched` classification only requires a
   * disjoint school mask, not a hardcast, so 276/292 corpus switches were
   * triggered by an instant — Cat Form, Hover, Will to Survive, even the PvP
   * trinket — while the prompt asserted "kept playing through the lockout".
   * The classification itself is unchanged; only what the line may CLAIM is. */
  switchWasHardCast: boolean | null;
  /** `switched` only: the switching cast was an EMPOWERED cast — its
   * SPELL_EMPOWER_END follows within `CAST_START_LOOKBACK_S`. An empower
   * logs SPELL_EMPOWER_START, never SPELL_CAST_START, so `switchWasHardCast`
   * is false for it and the line said "not a hard cast" of a held Fire
   * Breath (triage F-K13, 02c8e3ac @33.9). null when the unit carries no
   * empower data (old archives) — then nothing is claimed. The severity rank
   * reads `switchWasHardCast` only and is unchanged. */
  switchWasEmpowered?: boolean | null;
  /** `switched` only: the switching cast is a channeled spell (DB2 SpellMisc
   * "Is Channelled", `CHANNELED_SPELL_IDS`). A channel logs no
   * SPELL_CAST_START either, so the line said "not a hard cast" of a
   * Penance (work order 2026-10-14b fix 4, 9c9d8601 @64). Like
   * `switchWasEmpowered`, words only: the severity rank reads
   * `switchWasHardCast`. */
  switchWasChanneled?: boolean;
  /** The cast began while a PvP-talent interrupt immunity was up
   * (`interruptImmuneWindows`) and the immunity ended this many seconds into
   * it, before the kick (triage F-K14b, 3306e8ee @40.3: Eruption started
   * 0.16 s before Obsidian Scales fell off). null otherwise. */
  kickImmunityEnded?: { auraName: string; intoCastS: number } | null;
  /** Distance in yards to the nearest enemy kicker at cast start (GH #73, B6).
   * "Kicker" here and in `kickersInRange` = an enemy whose kick was READY at
   * cast start and whom no aura stopped from using it then — hard CC, or a
   * silence for a silenceable kick
   * (`castBlockingAuraAt` on the unit that casts the kick — triage F-K5d:
   * 3306e8ee @18.4 counted two enemies stunned by Terror of the Skies and
   * named the stunned one as nearest). It is not necessarily the source. */
  nearestKickerDistYd?: number | null;
  /** Who that nearest kicker was (F-K5a: c2058ed4 @18.2 printed the Hunter's
   * 1.7 yd next to the Rogue's 5 yd Kick). */
  nearestKickerName?: string | null;
  /** Number of enemy kickers in kick range with interrupt available at cast start (GH #73, B6).
   * null also when a ready kicker stood past a kick range that is only a
   * floor (`spellRangeIsFloor`, pipeline T381): the count is then a lower
   * bound. */
  kickersInRange?: number | null;
  /** The longest kick range among those in-range kickers (F-K6a: a0a48716
   * @107.7, a 30 yd cast against a 15 yd Mind Freeze while a Hunter with a
   * 40 yd Counter Shot stood 18 yd away). null when none was in range. */
  maxKickRangeYd?: number | null;
  /** The same maximum with `RANGE_HITBOX_SLACK_YD` added to every kicker's
   * range — what the out-range verdict reads (`outRangeFact` condition 4),
   * so a second kicker 1.5 yd past a 40 yd kick closes it the way the
   * source's own slack does in condition 2. `kickersInRange` and
   * `maxKickRangeYd` keep the nominal ranges they print. */
  maxKickRangeSlackYd?: number | null;
  /** The same maximum over the OTHER kickers whose kick was still on
   * cooldown at cast start and came back before this kick landed (the test
   * `sourceKickReadyInS` applies to the source): out-ranging the source
   * would not have avoided a kick from one of those. Read by the out-range
   * verdict only — `kickersInRange` / `maxKickRangeYd` stay "ready at cast
   * start", the definition the legend states. null when there was none. */
  maxKickRangeLateYd?: number | null;
  /** The longest table range among the OTHER kickers — ready at cast start,
   * or back before this kick landed — whose range is only a floor
   * (`spellRangeIsFloor`: a Marksmanship Hunter's Counter Shot, lengthened
   * by mastery): how far their kick reaches is unknown, so the out-range
   * verdict closes (pipeline T381). null when there was none. */
  otherKickRangeFloor?: number | null;
  /** The SOURCE's own distance at cast start, whether or not its kick was
   * ready (F-K5a). null without a cast start or a position. */
  sourceDistYd?: number | null;
  /** Set when `sourceDistYd` rests on a position read across two samples
   * more than `INTERP_MAX_GAP_MS` apart (either unit's): that spacing in
   * seconds. The distance is then a straight-line guess — the row prints it
   * as approximate, with the spacing, and the out-range verdict does not
   * build on it (re-eval 2026-10-08, F07). null / absent = both positions
   * were read between samples at most that far apart. */
  sourceDistSampleGapS?: number | null;
  /** The same for `nearestKickerDistYd` (the player's reading or that
   * kicker's). */
  nearestKickerSampleGapS?: number | null;
  /** The kicker → player distance (model centres) at the instant the kick
   * was logged — where it actually LANDED from. null when either position
   * there is missing or read across samples more than `INTERP_MAX_GAP_MS`
   * apart. Re-eval 2026-10-08, F07: 0068182d r5 @72.5 printed
   * `kickRangeYd=5` for a Rebuke that landed with the Paladin 10.6 yd from
   * the Mage (his own cast row at the kick's millisecond, the Mage sampled
   * 73 ms before): the table range is the game's hitbox-to-hitbox cast
   * range, and a melee kick between two running players lands from farther
   * in centre yards — on 5 logs 11 of 33 Rebukes landed beyond 5 yd, 3
   * beyond 7 (fix-FT/scripts/n1_kickDist.ts). The row prints it when it
   * exceeds the table range, and the out-range verdict reads it. */
  kickLandedFromYd?: number | null;
  /** The source's kick was still on cooldown at cast start and came back
   * this many seconds into the cast (F-K5b: 1bad0a5c @27.4 read
   * `kickersInRange=0` for a Wind Shear that landed 2.4 s later). null when
   * it was ready, and when the modelled cooldown would end after the kick
   * actually landed (the model is wrong there, so nothing is claimed). */
  sourceKickReadyInS?: number | null;
  /** The source's gap-closer state from cast start to the kick
   * (`gapCloserStateOver`, F-K6b): used in the second before, ready at the
   * start, or cast / back up during the cast. */
  sourceGapCloser?: GapCloserState | null;
  /** with the action stack on: the source's gap-closers (`gapClosersAway`) */
  sourceGapClosersAway?: AccusedButton[];
  /** …and the one that was up (`gapCloserUp`) */
  sourceGapCloserUp?: AccusedButton;
  /** …its kick, where it reads as still on cooldown at cast start */
  sourceKickAsked?: AccusedButton;
  /** …and the kicks the sweep asked about, each with "would the player have
   * stood in it" (null: the log cannot place its holder) */
  kicksAsked?: (Omit<IKickAsked, "pos"> & { inReach: boolean | null })[];
  /** …and what the row says of the kickers that is one thing with the kicks
   * nothing is said of (`untold`) in hand and another with them gone */
  kickerFactsUntold?: (keyof KickerFacts)[];
  /** …the two rows themselves, for what is concluded from them */
  kickerFactsWays?: [had: KickerFacts, gone: KickerFacts];
  /** The root or hard CC holding the OWNER at cast start (F-K6d: 9c9d8601
   * @63.9 was told to step out of range while in Entangling Roots). Roots
   * are the shared "could this unit move" predicate (`rootIntervalsOf` over
   * `ROOT_SPELL_IDS` — not this file's own `rootSpellIds`, which lacks
   * Entangling Roots 1287975, Ice Nova 157997 and Immobilized 45334), hard
   * CC is `hardCcAuraAt` — a silence or a school lockout does not stop
   * movement. */
  ownerImmobileBy?: string | null;
  /** With `ownerImmobileBy`: seconds into the cast bar that root / control
   * ended, when it ended before the kick landed (work order 2026-10-14b
   * fix 12: 3306e8ee @78, a Frost Nova that came off 0.31 s into a Sleep
   * Walk, 1.42 s before the kick, read as rooted for the whole bar). Words
   * only — the outRangeable decision is unchanged. */
  ownerImmobileEndedIntoCastS?: number | null;
  /** How far into the cast bar the kick landed, as a percentage of the
   * player's own median completed bar of that spell in this round (GH #87,
   * B7; FT I11) — an estimate, a single bar's haste can differ. null for a
   * channel kick (`channelS` set: the cast had already finished), when the
   * round has no completed bar of the spell to measure against, and when the
   * bar had already run longer than that median (never clamped to 100). */
  kickDepthPct?: number | null;
  /** How long the kicker had to close in on this cast, seconds: the cast's
   * nominal length (for a hardcast heal the corpus-wide median of
   * `kickPriorityHealSpells`, else the round's own median completed bar —
   * `kickDepthPct`'s divisor; the official base cast time, unhasted, when
   * neither is known), and never less than the cast had run when the kick
   * landed. null without a cast start. Read by kick-eaten's out-range
   * verdict (B-tier X3). */
  castWindowS?: number | null;
  /** Seconds into the CHANNEL when the kick landed — the spell had already
   * gone out (its SPELL_CAST_SUCCESS precedes the kick), so it was not
   * "interrupted before it landed" and there was no cast bar left to fake.
   * Reliability round 3 W1k: 1bad0a5c's Mind Control had landed (aura
   * applied 1.1 s before the Wind Shear) and read "kickDepthPct=100", the
   * model wrote that the CC never landed; f4eb8c87's Drain Soul and
   * fa5e6c66's Void Torrent had ticked before the kick. Absent for a cast
   * kicked before it finished. */
  channelS?: number | null;
  /** Destination on the direct channel SUCCESS only, not its later ticks
   * or the target of an interrupted hardcast. */
  channelPressTarget?: "kicker" | "other unit";
}

export interface ICCAvoidedInstance {
  /** when the avoidance is read: the cast, or for a control that lands after
   * its cast the instant it hit the player (`controlHitInstant`) */
  atSeconds: number;
  /** the cast's own time — what a reader pairing the instance with its cast
   * line matches on (`ccMissCauseOf`); absent on old fixtures = `atSeconds` */
  castAtSeconds?: number;
  spellId: string;
  spellName: string;
  avoidanceSpellName: string;
  avoidanceSpellId: string;
  /** Who applied the avoidance aura (a teammate's Grounding Totem vs your own);
   * absent for mobility avoidance and for auras already up at log start. */
  avoidanceSourceName?: string;
  /** …and its GUID (fact8 D13: an enemy's Freezing Trap read as a pet) */
  avoidanceSourceId?: string;
  sourceName: string;
  /**
   * The source unit's GUID (GH #99). `sourceName` alone cannot identify a
   * summon: both teams field same-named totems/pets, so a name lookup returns
   * whichever one the unit table holds first and the rendered line credits the
   * wrong side. Consumers that need the owning player must resolve THIS.
   */
  sourceId: string;
  sourceSpec: string;
  /**
   * The miss type the log itself wrote for this cast on this player
   * (SPELL_MISSED: IMMUNE, MISS, REFLECT … — `CONTROL_FAILED_MISS_TYPES`),
   * when it has such a row. Absent = the log has none and "did not land" is
   * read off the missing aura alone. FT-T16 D15 "3c" (user approval
   * 2026-10-10): the line then says `logged <TYPE>` instead of `did not
   * land`; nothing else about the instance changes.
   */
  loggedMissType?: string;
  /** The ms and the source GUID of that SPELL_MISSED row — the row a printed
   * `[REFLECTED]` line is asked about (`reflectLineRowKeys`, T178). The
   * row's own source, not `sourceId`: an owner's command whose pet logged
   * the miss is keyed by the pet (codex 85-tk-CC-T178-1 #1). */
  missMs?: number;
  missSrcId?: string;
  /** a logged failure the same caster's next cast of the control answered
   * with a landing this many seconds later, inside the window (user ruling
   * 2026-10-27; `ccAvoidedRecastTag`) */
  recastLandedAfterS?: number;
  /** a repositioning press made AFTER the control hit (the mobility path's
   * ±1.5 s reading): how many seconds after — the line says `pressed +N.Ns`
   * instead of `active` (user ruling 2026-10-27) */
  avoidancePressedAfterS?: number;
}

/** The log's own row behind an entry of `ccAvoidedInstances` /
 * `ccImmuneUncredited`: a reader that has to order it against another row
 * needs that very row, not one found again by its time. Kept beside the
 * summary, never on it: the summary stays as it is, and a copied entry has
 * none. */
const missRows = new WeakMap<object, IMissEvent>();
export const missRowOf = (entry: object): IMissEvent | undefined =>
  missRows.get(entry);
function onMissRow<T extends object>(entry: T, row: IMissEvent | undefined): T {
  if (row) missRows.set(entry, row);
  return entry;
}

/** `active`, or `pressed +1.4s` for a repositioning press made after the
 * control hit (`avoidancePressedAfterS`; user ruling 2026-10-27: an Angel's
 * Feather pressed 1.4 s after a trap read "active"). */
export function ccAvoidedAvoidanceState(x: {
  avoidancePressedAfterS?: number;
}): string {
  return x.avoidancePressedAfterS === undefined
    ? "active"
    : `pressed +${x.avoidancePressedAfterS.toFixed(1)}s`;
}

/** ` — recast landed +0.9s`: a `[CC AVOIDED?]` line whose cast logged its own
 * failure and whose caster's next cast of the control landed within the
 * landing window (`recastLandedAfterS`) — the landed `[CC ON TEAM]` line
 * beside it is that recast's. `checkCcAvoidedLandedConsistency` reads it back
 * (`CC_AVOIDED_RECAST_RE`). User ruling 2026-10-27. */
export function ccAvoidedRecastTag(x: { recastLandedAfterS?: number }): string {
  return x.recastLandedAfterS === undefined
    ? ""
    : ` — recast landed +${x.recastLandedAfterS.toFixed(1)}s`;
}
export const CC_AVOIDED_RECAST_RE = / — recast landed \+(\d+\.\d)s$/;

/**
 * The first half of a `[CC AVOIDED?]` line: `logged <TYPE>` when the log
 * wrote a miss row for the cast, else `did not land`. The gate
 * (`promptQualityCheck.checkCcAvoidedMissType`) re-parses it against
 * `CONTROL_FAILED_MISS_TYPES`.
 */
export function ccAvoidedOutcomeText(
  avoided: Pick<ICCAvoidedInstance, "loggedMissType">,
): string {
  return avoided.loggedMissType
    ? `logged ${avoided.loggedMissType}`
    : "did not land";
}

/**
 * `; cast m:ss` inside a `[CC AVOIDED?]` line's `(by …)` when the line's
 * second (the instant the control would have hit) is not the cast's — a
 * Capacitor Totem / Sigil / Ring of Frost resolves seconds after its press
 * (R6). The landing window the producer matched against is the cast's, so
 * the gate (`promptQualityCheck.checkCcAvoidedLandedConsistency`) anchors on
 * this stamp when the line has one (codex 20-F15-21: anchored on the hit
 * second it reported a landing the producer had rightly left to another
 * cast).
 */
export function ccAvoidedCastTag(
  avoided: Pick<ICCAvoidedInstance, "atSeconds" | "castAtSeconds">,
): string {
  const cast = avoided.castAtSeconds;
  return cast !== undefined && fmtTime(cast) !== fmtTime(avoided.atSeconds)
    ? `; cast ${fmtTime(cast)}`
    : "";
}

/** The spacing, in seconds, of the two samples a unit's position at `ms` is
 * read between — when it is wider than `INTERP_MAX_GAP_MS`, the grounding
 * guard every other single-instant distance reads; null when it is not (or
 * there is no position to speak of). */
function wideSampleGapS(unit: ICombatUnit, ms: number): number | null {
  const span = positionSampleSpanMs(unit, ms);
  return span !== null && span > INTERP_MAX_GAP_MS ? span / 1000 : null;
}
const widerGapS = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b);

/** How far past the kick a modelled "kick ready again" instant may fall and
 * still be believed (`sourceKickReadyInS`): the kick landed, so its cooldown
 * was over by then. */
const KICK_READY_SLACK_MS = 100;

/**
 * A kicker's interrupt cooldown left when a cast BEGAN, from its kicks
 * strictly before that instant (triage kick-eaten F-K5c).
 * `interruptCooldownRemainingMs` counts a kick logged at `atMs` as spent —
 * right for "what is left at t" — but the cast-start question is "was the
 * kick in hand when the bar appeared", and a kick thrown in the cast-start
 * millisecond was: 5e8b11c1 r4, Mind Freeze and the Healing Wave start share
 * 157.283, and the Death Knight 2.1 yd away read as "on cooldown at cast
 * start", so `kickersInRange` was 0 for the cast that kick interrupted. The
 * helper's default `<=` is untouched for its other readers. Only the KICKS
 * are taken strictly
 * before the start; a cooldown reduction logged in that millisecond (Storm
 * Conduit's Lightning Bolt) still counts — asking 1 ms earlier dropped it
 * (codex review).
 */
function kickCdLeftAtCastStartMs(
  unit: ICombatUnit,
  spellId: string,
  castStartMs: number,
  /** the round: the shared cooldown model reads the kick (GH #159 family 3,
   * pipeline T366) */
  combat?: AtomicArenaCombat,
  date?: ReturnDate,
  say?: Say,
): number {
  return interruptCooldownRemainingMs(unit, spellId, castStartMs, {
    kicksBefore: true,
    combat,
    date,
    say,
  });
}

/** The cast start of a kicked hardcast: the player's last SPELL_CAST_START
 * of the interrupted spell in the 10 s up to the kick (B6). One reading for
 * the kick-eaten row's cast-start facts and the gate that re-reads its
 * kicker count (scan5 t434). */
export function kickedCastStartOf<
  E extends { spellId?: string; logLine: { timestamp: number } },
>(
  player: { castStartEvents?: readonly E[] },
  interruptedSpellId: string,
  kickMs: number,
): E | undefined {
  return (player.castStartEvents ?? [])
    .filter(
      (e) =>
        e.spellId === interruptedSpellId &&
        e.logLine.timestamp <= kickMs &&
        e.logLine.timestamp >= kickMs - 10_000,
    )
    .sort((a, b) => b.logLine.timestamp - a.logLine.timestamp)[0];
}

/** One enemy kicker of a kicked cast as the kick-eaten row reads it
 * (`kickersAtCastStart`). */
export interface IKickerAtCastStart {
  /** the enemy player whose interrupt kit it is — for the source-pet
   * fallback, the pet's owner among the enemies (undefined when none) */
  enemy: ICombatUnit | undefined;
  /** the source pet the sweep did not reach (Round-1 rerun #3): its own
   * cooldown and control state, read last */
  sourcePetFallback?: true;
  /** who throws the kick: the player, or its pet (`interruptCasterAt`) */
  kicker: ICombatUnit;
  kickerIsPet: boolean;
  /** the kick was on cooldown at cast start and came back before the kick
   * that landed (`KICK_READY_SLACK_MS`) — not "ready at cast start" */
  late: boolean;
  /** its range, range talents included (`spellRangeForCaster`; a pet's kick
   * is a 40 yd Spell Lock when the table has no row) */
  range: number;
  /** that range is only a floor (`spellRangeIsFloor`) */
  floor: boolean;
  /** its position at cast start (`getUnitPositionAtTime`,
   * `LOS_SWEEP_GAP_MS`); null when the log has no sample to read it from */
  pos: ReturnType<typeof getUnitPositionAtTime>;
}

/** With the action stack on: an enemy kick the sweep asked about, and whether
 * the stack bears out what it was taken for. */
export interface IKickAsked {
  button: AccusedButton;
  /** taken for gone from the cast's start to the kick that landed: no kicker
   * of this cast */
  gone: boolean;
  range: number;
  floor: boolean;
  pos: ReturnType<typeof getUnitPositionAtTime>;
}

/**
 * The enemy kickers of a kicked cast: every enemy whose kick was ready at
 * cast start, or came back before the kick landed (`late`), and whom no
 * aura held from using it (`castBlockingAuraAt`, F-K5d) — with its position
 * at cast start, null when the log has none. One reading for the kick-eaten
 * row's `kickersInRange` / `maxKickRangeYd` / `nearestKicker*` /
 * `otherKickRangeFloor` (`analyzePlayerCCAndTrinket`) and the gate that
 * re-reads a printed count (scan5 t434 `kickerCountExact`). A ready kicker
 * with no position makes the count unknown (pipeline T434, codex
 * 82-C-bundle-analysis #2: skipping it printed an exact count).
 * `judgedPetIds` = every pet whose kick was judged on its owner's cooldown
 * here, held or not (the source-pet fallback must not re-ask it).
 */
export function kickersAtCastStart(o: {
  enemies: readonly ICombatUnit[];
  castStartMs: number;
  /** when the kick that landed was logged */
  kickMs: number;
  /** the round's units (`interruptCasterAt`, `castBlockingAuraAt`) */
  roundUnits: readonly ICombatUnit[];
  /** the round, for the shared cooldown model */
  roundCombat?: AtomicArenaCombat;
  /** who may have put a cast-blocking aura on an enemy kicker */
  hostileToEnemies: ReadonlySet<string>;
  /** the kick that landed — its source and spell — and the enemy pets: the
   * source pet the sweep did not reach is read as a kicker too */
  source?: {
    srcUnitId: string;
    kickSpellId: string;
    enemyPets: readonly ICombatUnit[];
  };
  /** what an unknown counts as (`stackReadiness.ts`) */
  say?: Say;
}): {
  kickers: IKickerAtCastStart[];
  judgedPetIds: Set<string>;
  asked: IKickAsked[];
} {
  const asked: IKickAsked[] = [];
  const kickers: IKickerAtCastStart[] = [];
  const judgedPetIds = new Set<string>();
  const { castStartMs, kickMs } = o;
  const goneFor = (ms: number) =>
    castStartMs + ms > kickMs + KICK_READY_SLACK_MS;
  /** the holder's kick, and whether the stack bears out what it is taken for
   * with `cdLeft` on it at cast start */
  const askedButton = (
    holder: ICombatUnit,
    spellId: string,
    cdLeft: number,
  ): AccusedButton => {
    const leftBy = (say: Say) =>
      kickCdLeftAtCastStartMs(
        holder,
        spellId,
        castStartMs,
        o.roundCombat,
        undefined,
        say,
      );
    const late = cdLeft > 0;
    return {
      holderId: holder.id,
      spellId,
      name: getEnglishSpellName(spellId),
      atS: (castStartMs - (o.roundCombat?.startTime ?? 0)) / 1000,
      proven:
        late && goneFor(cdLeft)
          ? goneFor(leftBy(MAYBE))
          : late
            ? leftBy(MAYBE) > 0
            : leftBy(PROVEN) <= 0,
    };
  };
  /** was the kicker kept from its kick by a control just then */
  const held = (kicker: ICombatUnit, spellId: string, ms: number): boolean =>
    !(o.say ?? STANDING).ready(
      controlReading(
        castBlockingAuraAt(
          kicker,
          o.hostileToEnemies as Set<string>,
          ms,
          spellId,
          o.roundUnits as ICombatUnit[],
        ) === undefined,
        kicker,
        spellId,
        ms,
      ),
    );
  for (const enemy of o.enemies) {
    const kit = interruptForUnit(enemy);
    if (!kit) continue;
    // fact9 D30 / D32: a pet kick (Spell Lock) is thrown by the pet
    // out at cast start — its own position, range and control state
    // (`interruptCasterAt`, the reading `enemy interrupts UP` takes);
    // the cooldown stays the owner's, whose history holds the pets'
    // casts. Until then every pet kick but the one that LANDED was
    // skipped: a ready Felhunter 0.5 yd from the caster was no kicker
    // when a Mage's Counterspell landed (dcff7ebb 2:06). Any other
    // unconfirmed kit (a tree-availability fallback) is still skipped
    // (codex review P2: its range cannot be judged).
    let kicker: ICombatUnit = enemy;
    let kickerIsPet = false;
    if (kit.confirmed === false) {
      const at = interruptCasterAt(
        enemy,
        kit.spellId,
        castStartMs,
        o.roundUnits as ICombatUnit[],
      );
      if (!at.viaPet || !at.caster) continue;
      kicker = at.caster;
      kickerIsPet = true;
    }
    if (kickerIsPet) judgedPetIds.add(kicker.id);
    const cdLeft = kickCdLeftAtCastStartMs(
      enemy,
      kit.spellId,
      castStartMs,
      o.roundCombat,
      undefined,
      o.say,
    );
    // on CD at cast start and still on CD when this kick landed: not
    // a kicker of this cast. Back in between (`late`): not one of the
    // "ready at cast start" facts, but the out-range verdict has to
    // know (Fable review of the batch: a Hunter 20 yd away whose
    // Counter Shot returned 0.3 s into the cast, `outRangeable=yes`).
    const late = cdLeft > 0;
    const gone = late && goneFor(cdLeft);
    // this kicker's range, range talents included (GH #83); a pet's
    // kick is a 40 yd Spell Lock when the table has no row
    const range =
      spellRangeForCaster(kicker, kit.spellId) ?? (kickerIsPet ? 40 : 5);
    const floor = spellRangeIsFloor(kicker, kit.spellId);
    const pos = getUnitPositionAtTime(kicker, castStartMs, LOS_SWEEP_GAP_MS);
    if (stackOn())
      asked.push({
        button: askedButton(enemy, kit.spellId, cdLeft),
        gone,
        range,
        floor,
        pos,
      });
    if (gone) continue;
    // F-K5d: a kicker in hard CC cannot kick; one in a silence cannot
    // use a silenceable kick. A `late` kicker is asked at the instants
    // that matter for it — when its kick came back and when this kick
    // landed — and dropped only when held at both: a stun that ended
    // 0.1 s into the cast says nothing about a kick that returned
    // 0.3 s in (Fable re-review of the batch).
    const heldAt = (ms: number) => held(kicker, kit.spellId, ms);
    if (
      late
        ? heldAt(castStartMs + cdLeft) && heldAt(kickMs)
        : heldAt(castStartMs)
    )
      continue;
    kickers.push({
      enemy,
      kicker,
      kickerIsPet,
      late,
      range,
      floor,
      pos,
    });
  }
  // Round-1 rerun #3 (7c598eeb ×2): the kick came from a PET (Felhunter
  // Spell Lock) the sweep above did not reach — its owner is not among the
  // enemies, or the pet's kick is not its owner's kit. Its own position at
  // cast start is the measurement; same contract as the sweep: ready at
  // cast start (codex review of 8513a101). An owner-judged pet is the
  // sweep's (codex 85-tk-L10-T366-1b #2).
  const src = o.source;
  const petKicker = src?.enemyPets.find(
    (p) =>
      p.id === src.srcUnitId &&
      !kickers.some((k) => k.kicker.id === p.id) &&
      !judgedPetIds.has(p.id),
  );
  if (src && petKicker) {
    const id = kickCastSpellId(src.kickSpellId);
    const cdLeft = kickCdLeftAtCastStartMs(
      petKicker,
      id,
      castStartMs,
      o.roundCombat,
      undefined,
      o.say,
    );
    const range = spellRangeForCaster(petKicker, id) ?? 40;
    const pos = getUnitPositionAtTime(petKicker, castStartMs, LOS_SWEEP_GAP_MS);
    if (stackOn())
      asked.push({
        button: askedButton(petKicker, id, cdLeft),
        gone: cdLeft > 0,
        range,
        floor: false,
        pos,
      });
    if (
      cdLeft <= 0 &&
      !held(petKicker, id, castStartMs)
    )
      kickers.push({
        enemy: o.enemies.find((e) => e.id === petKicker.ownerId),
        sourcePetFallback: true,
        kicker: petKicker,
        kickerIsPet: true,
        late: false,
        range,
        floor: false,
        pos,
      });
  }
  return { kickers, judgedPetIds, asked };
}

/** What the kick-eaten row says of the kickers of a cast
 * (`kickersAtCastStart`) from where the player stood at its start. */
function kickerFactsFrom(
  kickers: readonly IKickerAtCastStart[],
  playerPos: NonNullable<ReturnType<typeof getUnitPositionAtTime>>,
  playerGapS: number | null,
  sourceId: string,
  castStartMs: number,
) {
  let nearestKickerDistYd: number | null = null;
  let nearestKickerName: string | null = null;
  let nearestKickerSampleGapS: number | null = null;
  let kickersInRange: number | null = null;
  let countUnknown = false;
  let maxKickRangeYd: number | null = null;
  let maxKickRangeSlackYd: number | null = null;
  let maxKickRangeLateYd: number | null = null;
  let otherKickRangeFloor: number | null = null;
  let countInRange = 0;
  let minDist = Infinity;
  /** the longest range among ready kickers the log has no position
   * for (T434) */
  let blindRange: number | null = null;
  for (const {
    kicker,
    kickerIsPet,
    enemy,
    late,
    range,
    floor,
    pos: kickerPos,
  } of kickers) {
    // another ready (or late) kicker whose range is only a floor: how
    // far its kick reaches is unknown at any distance — inside the
    // floor, the out-range verdict would still compare the spell with
    // the floor (codex -1 #1) — so the verdict closes. Read before the
    // position: it holds wherever the kicker stood (T434)
    if (kicker.id !== sourceId && floor)
      otherKickRangeFloor = Math.max(otherKickRangeFloor ?? 0, range);
    // a ready kicker the log has no position for may have been in
    // range: the count is a lower bound, not printed (pipeline T434,
    // codex 82-C-bundle-analysis #2 — it was skipped, and the count
    // printed exact)
    if (!kickerPos) {
      if (!late) {
        countUnknown = true;
        blindRange = Math.max(blindRange ?? 0, range);
      }
      continue;
    }
    const dist = distanceBetween(playerPos, kickerPos);
    if (late) {
      if (
        kicker.id !== sourceId &&
        dist <= range + RANGE_HITBOX_SLACK_YD
      )
        maxKickRangeLateYd = Math.max(maxKickRangeLateYd ?? 0, range);
      continue;
    }
    if (dist < minDist) {
      minDist = dist;
      // a pet's own name is client-localized and in no roster
      // (`checkCjkLeak`): name it through its owner
      nearestKickerName = !kickerIsPet
        ? enemy!.name
        : enemy
          ? summonNameThroughOwner(enemy, kicker)
          : kicker.name;
      nearestKickerSampleGapS = widerGapS(
        playerGapS,
        wideSampleGapS(kicker, castStartMs),
      );
    }
    if (dist <= range) {
      countInRange++;
      maxKickRangeYd = Math.max(maxKickRangeYd ?? 0, range);
    } else if (floor) countUnknown = true;
    if (dist <= range + RANGE_HITBOX_SLACK_YD)
      maxKickRangeSlackYd = Math.max(maxKickRangeSlackYd ?? 0, range);
  }
  if (minDist !== Infinity) {
    nearestKickerDistYd = Math.round(minDist * 10) / 10;
    // a ready kicker past a range that is only a floor may have been
    // in range: the count is a lower bound, not printed (codex -1 #2,
    // 6fe24f02 r4 1:39 — a Marksmanship Hunter 48.2 yd away landed
    // Counter Shot from 48.1 and the line said kickersInRange=0)
    kickersInRange = countUnknown ? null : countInRange;
  } else {
    nearestKickerName = null;
    nearestKickerSampleGapS = null;
  }
  // a ready kicker the log cannot place may have stood nearest, and
  // its kick may have been the longest in range: neither is printed
  // (codex 85-tk-L2-T434-1 #1, 605 0c0a7854 r1 0:10.699 — a Hunter's
  // 40 yd Counter Shot with no sample beside `nearestKicker` 6.8 yd and
  // `maxKickRangeYd=15`). The verdict's slack maximum is left alone:
  // the out-range verdict stays as it was (T434).
  if (blindRange !== null) {
    nearestKickerDistYd = null;
    nearestKickerName = null;
    nearestKickerSampleGapS = null;
    if (maxKickRangeYd !== null && blindRange > maxKickRangeYd)
      maxKickRangeYd = null;
  }
  return {
    nearestKickerDistYd,
    nearestKickerName,
    nearestKickerSampleGapS,
    kickersInRange,
    maxKickRangeYd,
    maxKickRangeSlackYd,
    maxKickRangeLateYd,
    otherKickRangeFloor,
  };
}

type KickerFacts = ReturnType<typeof kickerFactsFrom>;
const NO_KICKER_FACTS: KickerFacts = {
  nearestKickerDistYd: null,
  nearestKickerName: null,
  nearestKickerSampleGapS: null,
  kickersInRange: null,
  maxKickRangeYd: null,
  maxKickRangeSlackYd: null,
  maxKickRangeLateYd: null,
  otherKickRangeFloor: null,
};

/** Who may have put a cast-blocking aura on a side's units: every source on
 * their aura streams that is not one of `sideIds` (the kick-eaten row's
 * `hostileToEnemies`, `castBlockingAuraAt`'s caster filter). */
export function hostileSourcesOf(
  side: readonly ICombatUnit[],
  sideIds: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  for (const e of side)
    for (const a of e.auraEvents ?? [])
      if (a.srcUnitId && !sideIds.has(a.srcUnitId)) out.add(a.srcUnitId);
  return out;
}

/** BACKLOG #36(b): how long after a kick the player's behavior is judged.
 * 5s = the research criterion (healer-study school_probe, 500 matches): it
 * straddles the fixed 3–4s lockout, so "idle" is damning — nothing was cast
 * even once the lockout ended. */
export const POST_KICK_WINDOW_S = 5;

/**
 * Casts that go out inside a lock on their own school, so their success says
 * nothing about the lock (kick-eaten first-success cut, F-K7a).
 *
 * Game-Behaviour Rule, **FLAG kept open**: DB2 gives Demonic Circle: Teleport
 * 48020 PreventionType 1 and school Shadow — by the official row it should be
 * locked — but on 605 S2 files it succeeds inside a Shadow lock 41× (0.27–
 * 0.89 of the lockout, spread out, against 22 lock-free rejects) while the
 * same warlocks' other Shadow buttons hold the lock (Fear 2 successes / 37
 * rejects, Unstable Affliction 3 / 93, Curse of Exhaustion 2 / 64). No DB2
 * mechanism found (triage tier-C C6, `probes/tierc/out_c6_spells.txt`).
 *
 * The forward check — the same table: fully-locked silenceable spells by
 * in-lock successes (all victims) against lock-free rejects — names four
 * more ids of the same kind, added 2026-10-01 after the pre-review of the
 * batch found the cut firing on them:
 *  - Holy Fire 14914 (school Holy in the log, 0x2): 48 in-lock successes
 *    against 5 lock-free rejects. 50ebee26 round 1: Mind Freeze on Smite
 *    (3 s Holy lock), Holy Fire succeeds at +0.14 and +1.32 while Smite is
 *    rejected six times up to +2.77 and starts again at +3.04 — the lock held
 *    its full length, and the cut dropped all eight presses from the line.
 *  - Snowdrift 390171 / 389823 (19 / 9 in-lock successes, 0 rejects) and
 *    Sanctified Ground 289655 (7, 0): rows a passive writes, not presses.
 *  - Reaper's Toll 1245470 (pipeline T46, 2026-11-10 — the cut now reads a
 *    pacify-only cast too, `isSchoolLockableCast`): a target-less row another
 *    press writes, not a press — it follows the Demon Hunter's own casts
 *    inside their GCD (74 ms from the next one, 0.24 s after the one before).
 *    Of the pacify-only spells it is the one whose in-lock success on 605
 *    files is not the tail of a shortened lock (1 success, +2.1 s of 3 s,
 *    0.5 s after a Voidblade; 0 rejects), and the cut took `theirLow*` off
 *    that row.
 * Left off, evidence mixed: Benediction 1262763 (24 in-lock successes but 47
 * lock-free rejects), Void Shield 1253593 (7 / 6), Glacial Spike 199786
 * (6 / 3) — explained since by when their buff went up
 * (`isLockLateOverrideCast`, pipeline T322), not by this list. Lightning Bolt / Chain Lightning are the Storm Conduit lockout
 * (F-K8), a real shorter lock.
 * Being on the list restores the modelled lockout for that spell — what the
 * line did before the cut existed — so a wrong member costs one missed cut,
 * never a shortened lockout. Re-run `probes/tierc/corpus.py` §C6 when a new
 * id is suspected.
 */
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const LOCK_IGNORING_CAST_IDS: ReadonlySet<string> = new Set([
  "48020", // Demonic Circle: Teleport
  "14914", // Holy Fire
  "390171", // Snowdrift (passive row)
  "389823", // Snowdrift (passive row)
  "289655", // Sanctified Ground (passive row)
  "1245470", // Reaper's Toll (a row another press writes)
]);

/** How far before a `SPELL_CAST_SUCCESS` its own `SPELL_CAST_START` may sit
 * when deciding `switchWasHardCast`. The longest arena hardcasts are ~3s;
 * 6s is deliberately generous, so the only error this can make is calling an
 * instant a hardcast — the conservative direction for a line whose whole
 * point is not to over-claim "kept casting". */
export const CAST_START_LOOKBACK_S = 6;
/** Below this a SPELL_CAST_START → SPELL_CAST_SUCCESS pair is an instant's
 * mirror, not a bar: a Hot Streak Pyroblast (3–27 ms), a warlock's Command
 * Demon, whose START mirrors the demon's own bar 0–1 ms before its SUCCESS
 * (pipeline T557, GH #268 H4: b7f63b92 1:26 `Seduction; hard cast`). The
 * shortest real bars run 200–251 ms (Demonic Circle, 605 b4473d67; 1215
 * 127a193d 223 ms — codex 85-tk-L11-T557-1 #3: a 300 ms floor called them
 * instants), and an instant a proc made logs its START up to 116 ms before
 * (codex -1b #3: Soulburn Demonic Gateway 100 ms, Hot Streak Pyroblast
 * 116 ms, Stormkeeper Lightning Bolt 104 ms). */
export const CAST_START_MIRROR_MAX_MS = 150;
/** Whether a cast start at `startS` opens the bar of the same spell's
 * SUCCESS at `successS` (seconds, one clock): at least
 * `CAST_START_MIRROR_MAX_MS` before it and at most `CAST_START_LOOKBACK_S`.
 * The start is the SUCCESS's own (`pairCastStartsInLogOrder`). */
export function castStartOpensBar(startS: number, successS: number): boolean {
  const leadMs = Math.round((successS - startS) * 1000);
  return (
    leadMs >= CAST_START_MIRROR_MAX_MS &&
    startS >= successS - CAST_START_LOOKBACK_S
  );
}

interface ILogOrderRow {
  spellId?: string;
  logLine: { timestamp: number; lineIndex?: number };
}
/** A row that ended a cast bar without a SUCCESS: a SPELL_INTERRUPT of the
 * spell on the unit, or a SPELL_CAST_FAILED with an interruption reason
 * (`CAST_INTERRUPTED_REASONS`) — epoch ms. */
export interface IBarStopRow {
  spellId: string;
  ms: number;
}
/** The key `pairCastStartsInLogOrder` reads a SUCCESS by. */
export const castSuccessKey = (spellId: string, ms: number): string =>
  `${spellId}@${ms}`;
/**
 * Each SUCCESS's own cast start, in log order (codex 85-tk-L11-T557-1 #2):
 * a SUCCESS takes the latest start of its spell logged before it that no
 * earlier SUCCESS took and no stop row ended (`stops`: an interrupted bar's
 * start, nor any older start of the spell, lends nothing to a later
 * instant — codex -1b #2, 605 7686e97d r6:
 * Pyroblast begun 120.174, "Interrupted" 120.257, a Hot Streak one out
 * 120.334). A start one SUCCESS used opens no later bar — 605 081952f3 r1, a
 * Hot Streak Pyroblast's start and SUCCESS at 22.680 read as the bar of the
 * 25.609 one. A queued next cast's start is the next SUCCESS's: logged after
 * a SUCCESS in its own millisecond, or less than `CAST_START_MIRROR_MAX_MS`
 * before it with the spell's next row a SUCCESS (codex -1b #1, 1215
 * a66ce65f r4: Void Blast begun 100.569, the next begun 101.359, the first
 * out 101.361, the second 102.217). Map `castSuccessKey(spellId, ms)` → the
 * start's ms; the first SUCCESS of a key wins.
 */
export function pairCastStartsInLogOrder(
  starts: readonly ILogOrderRow[],
  successes: readonly ILogOrderRow[],
  stops: readonly IBarStopRow[] = [],
): Map<string, number> {
  type Row = { id: string; ms: number; line: number; kind: 0 | 1 | 2 };
  const rows: Row[] = [
    ...starts.map((r) => ({ r, kind: 0 as const })),
    ...successes.map((r) => ({ r, kind: 2 as const })),
  ].map(({ r, kind }) => ({
    id: String(r.spellId ?? ""),
    ms: r.logLine.timestamp,
    line: r.logLine.lineIndex ?? 0,
    kind,
  }));
  // a stop row has no line order: after its millisecond's starts, before
  // its SUCCESSes
  for (const st of stops)
    rows.push({ id: st.spellId, ms: st.ms, line: -1, kind: 1 });
  rows.sort(
    (a, b) =>
      a.ms - b.ms ||
      (a.kind === 1 || b.kind === 1 ? a.kind - b.kind : a.line - b.line) ||
      // no line order: a start before its own millisecond's SUCCESS
      a.kind - b.kind,
  );
  // each spell's next row kind after index i
  const nextKind = new Map<number, 0 | 1 | 2>();
  const lastOf = new Map<string, number>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    const j = lastOf.get(r.id);
    if (j !== undefined && r.kind !== 1) nextKind.set(i, rows[j]!.kind);
    if (r.kind !== 1) lastOf.set(r.id, i);
  }
  const lookbackMs = CAST_START_LOOKBACK_S * 1000;
  const open = new Map<string, number[]>();
  const out = new Map<string, number>();
  rows.forEach((r, i) => {
    const list = open.get(r.id) ?? [];
    if (r.kind === 0) {
      list.push(r.ms);
      open.set(r.id, list);
      return;
    }
    if (r.kind === 1) {
      // the bar it stopped, the latest start at or before it, and every
      // older one: a bar cannot begin over a running one, so they had all
      // ended (codex 85-tk-L11-T557-1c #2, 605 c051aa9a r1: Lava Burst
      // begun 42.365, out of sight 43.689, begun again 45.011,
      // "Interrupted" 45.911, a Lava Surge one out 47.865)
      open.set(r.id, []);
      return;
    }
    const live = list.filter((ms) => ms >= r.ms - lookbackMs);
    if (live.length === 0) {
      open.set(r.id, []);
      return;
    }
    const latest = live[live.length - 1]!;
    const queued =
      live.length >= 2 &&
      r.ms - latest < CAST_START_MIRROR_MAX_MS &&
      nextKind.get(i) === 2;
    const at = queued ? live[live.length - 2]! : latest;
    open.set(r.id, queued ? [latest] : []);
    const key = castSuccessKey(r.id, r.ms);
    if (!out.has(key)) out.set(key, at);
  });
  return out;
}

/** The bar-stopping rows of `unit` (`IBarStopRow`): SPELL_INTERRUPTs of its
 * spells, and its own interruption failures (`failed`, on the clock of
 * `startMs`). */
export function barStopRowsOf(
  unit: Pick<ICombatUnit, "actionIn">,
  failed: readonly CastFailedEvent[],
  startMs: number,
): IBarStopRow[] {
  return [
    ...(unit.actionIn ?? [])
      .filter((a) => a.logLine.event === LogEvent.SPELL_INTERRUPT)
      .map((a) => ({
        spellId: String((a as { extraSpellId?: string }).extraSpellId ?? ""),
        ms: a.logLine.timestamp,
      })),
    ...failed
      .filter((f) => CAST_INTERRUPTED_REASONS.has(f.reason))
      .map((f) => ({
        spellId: String(f.spellId),
        ms: Math.round(startMs + f.tSeconds * 1000),
      })),
  ].filter((r) => r.spellId !== "");
}
/** How far after a SUCCESS another id's SUCCESS of the same press is
 *  logged (preview: Chrono Flames' Living Flame row, 2 ms). */
export const COMPANION_SUCCESS_MS = 10;

export {
  breakAbilityPresses,
  breakAbilityPressesUncached,
  breakAbilityPressEvidence,
};

/** An empower's END may be logged a few ms before the SUCCESS row it belongs
 * to is read (same-tick ordering). */
const EMPOWER_START_SLACK_MS = 50;

export interface IBreakAbilityUse {
  atSeconds: number;
  /** the ability's cast id (for an aura-keyed racial, the racial's cast id) */
  spellId: string;
  name: string;
  /** a trinket-equivalent racial (shares the PvP trinket's lock) */
  sharesTrinketLock: boolean;
  brokenCc?: Pick<
    ICCInstance,
    | "atSeconds"
    | "durationSeconds"
    | "spellId"
    | "spellName"
    | "sourceName"
    | "sourceId"
  >;
}

/** What ended a CC application, when the log says (sync-burst F-S3). */
export interface ICcRemovalCause {
  /** broken = a damage event (`SPELL_AURA_BROKEN[_SPELL]`, its source the
   * breaker); trinket / break = the holder's own press at the removal;
   * dispel = a `SPELL_DISPEL` of this aura on the holder; immunity = a
   * control immunity ANOTHER unit put on the holder in the removal's own
   * millisecond (`immunityAuraAtRemoval` → `byUnitId`) — never returned by
   * `ccRemovalCause` itself, which the DR evidence reads with
   * `immunityAuraAtRemoval` beside it; the healer-lock windows add it
   * (fact10 D8 follow-up, GH #191) */
  kind: "broken" | "trinket" | "break" | "dispel" | "immunity";
  spellName: string;
  byUnitId?: string;
  byName?: string;
}

/** The BROKEN row the log writes right after its REMOVED can fall into the
 * next millisecond (fact7 D73, 4206b8a9 1:42: Blinding Light REMOVED at
 * .068, its Shadow Word: Death break at .069, read `cause not logged`). */
export const AURA_BREAK_AFTER_REMOVED_MS = 2;

/**
 * The break that ended an aura application on `holder` removed at
 * `removeMs`: the `SPELL_AURA_BROKEN_SPELL` / `SPELL_AURA_BROKEN` line its
 * REMOVED superseded, or the one right after it (the same ms, or
 * `AURA_BREAK_AFTER_REMOVED_MS` on), or a BROKEN line that is the removal
 * itself. `null` = no break line ended it;
 * `undefined` = a BROKEN_SPELL line did, naming no spell. One reader for a
 * CC (`ccRemovalCause`) and for a buff (`extractOwnerCDBuffExpiry`, WO6 #3:
 * Mass Invisibility broken by enemy damage).
 */
export function auraBreakAtRemoval(
  holder: Pick<ICombatUnit, "id" | "name" | "auraEvents" | "damageIn">,
  spellId: string,
  applyMs: number,
  removeMs: number,
  srcUnitId?: string,
): (ICcRemovalCause & { kind: "broken" }) | undefined | null {
  // The break is the BROKEN line that ended this application: one its own
  // REMOVED superseded (`auraBreaksBeforeRemoved` — tied to that REMOVED in
  // log order, so a break of the PREVIOUS application in the very ms this
  // one landed is not read; agy review of FT-T08 step 3c), or, when the log
  // has no REMOVED there, a BROKEN line at the removal itself. The first
  // names the breaker — for a CC there is one; for an aura that logs a
  // BROKEN line per hit (the three mage roots, not read here) which hit
  // ended it is not in the log.
  const auras = holder.auraEvents ?? [];
  const isBreak = (ev: string) =>
    ev === LogEvent.SPELL_AURA_BROKEN ||
    ev === LogEvent.SPELL_AURA_BROKEN_SPELL;
  const endsHere = auras.filter(
    (a) => a.spellId === spellId && a.logLine.timestamp === removeMs,
  );
  const anyRemovedHere = endsHere.filter(
    (a) => (a.logLine.event as string) === LogEvent.SPELL_AURA_REMOVED,
  );
  const removedHere = anyRemovedHere.filter(
    (a) => srcUnitId === undefined || a.srcUnitId === srcUnitId,
  );
  // FT-T09: the log also writes the BROKEN line right AFTER the REMOVED, in
  // the same ms, with no source (45 of the 52 named-but-unprinted breaks of
  // the 605-file capture: a priest's own Shadow Word: Death backlash ending
  // the Polymorph on them 0.06 s in). Read in log order up to the next line
  // of this aura that is not a break — a re-application's lines are its own —
  // and never a break another REMOVED supersedes: that one belongs to the
  // other caster's copy ending in the same ms (codex review of step 3c).
  const superseded = supersededAuraBreaks(auras);
  const breaksRightAfter = (removed: (typeof auras)[number]) => {
    const out: Array<(typeof auras)[number]> = [];
    for (let k = auras.indexOf(removed) + 1; k < auras.length; k++) {
      const a = auras[k]!;
      if (a.logLine.timestamp > removeMs + AURA_BREAK_AFTER_REMOVED_MS) break;
      if (a.spellId !== spellId) continue;
      if (!isBreak(a.logLine.event as string) || superseded.has(a)) break;
      out.push(a);
    }
    return out;
  };
  const breaks = (
    removedHere.length > 0
      ? removedHere.flatMap((r) => {
          const before = auraBreaksBeforeRemoved(auras, r);
          return before.length > 0 ? before : breaksRightAfter(r);
        })
      : anyRemovedHere.length > 0
        ? // another caster's copy ended here; this one has no REMOVED of its own
          []
        : endsHere.filter((a) => isBreak(a.logLine.event as string))
  ).filter((b) => b.logLine.timestamp >= applyMs);
  const brk = breaks[0];
  if (brk) {
    if ((brk.logLine.event as string) === LogEvent.SPELL_AURA_BROKEN_SPELL) {
      const params = brk.logLine.parameters ?? [];
      const id = params[11] === undefined ? "" : String(params[11]);
      const name = typeof params[12] === "string" ? params[12] : "";
      if (!id && !name) return undefined;
      // A break line with no source (FT-T09: the Shadow Word: Death backlash,
      // whose damage line has none either) states the spell alone — no
      // breaker is read into it. Otherwise the breaker is the row's source,
      // except where the log names the holder for another unit's hit or a
      // Blessing's protected ally for the paladin's own spell
      // (`breakerOfBrokenRow`, fact1215 R4 / C4).
      const by = breakerOfBrokenRow(holder, brk);
      return {
        kind: "broken",
        spellName: getEnglishSpellName(id, name),
        ...(by ? { byUnitId: by.unitId, byName: by.name } : {}),
      };
    }
    return {
      kind: "broken",
      spellName: "Melee",
      byUnitId: brk.srcUnitId,
      byName: brk.srcUnitName,
    };
  }
  return null;
}

/**
 * Why a CC on `holder` that was removed at `removeMs` ended — only from a
 * logged cause, else undefined (a CC that ran out, or one closed at the
 * round end, has none). In order: the removal event itself is a break
 * (`SPELL_AURA_BROKEN_SPELL`: its source is the breaker and its extra spell
 * the breaking spell — 141470d0's Polymorph broken by the owner's Fire
 * Breath; `SPELL_AURA_BROKEN`: a melee swing); the holder's own PvP trinket
 * or CC-break press that ended it (`castEndedCcWindow`, and `breakRemovesCc`
 * for a break other than the trinket — the predicates the [CC ON TEAM] /
 * [ENEMY TRINKET] lines use; a break press needs the CC cut short of
 * `officialEndMs`, as the [CC ON ENEMY] break line does); a `SPELL_DISPEL` of
 * this aura on the holder within the dispel pairing tolerance
 * (`ALLY_DISPEL_MATCH_TOLERANCE_S`).
 */
export function ccRemovalCause(
  holder: ICombatUnit,
  spellId: string,
  applyMs: number,
  removeMs: number,
  /** the CC's official end at its DR step; unknown → no claim either way */
  officialEndMs?: number,
  /** the aura's caster: with two casters' copies of one spell ending in the
   * same ms, only this one's REMOVED is read (codex review of step 3c) */
  srcUnitId?: string,
): ICcRemovalCause | undefined {
  const broken = auraBreakAtRemoval(
    holder,
    spellId,
    applyMs,
    removeMs,
    srcUnitId,
  );
  if (broken !== null) return broken;
  const window = { applyMs, removeMs };
  const ranOut = ranFullLength({
    applyMs,
    removeMs,
    ...(officialEndMs !== undefined ? { officialEndMs } : {}),
  });
  // a control that ran its official length ended by itself, whatever was
  // pressed in that millisecond — the break branch's test below (codex
  // R6C-13 #1: a 6.004 s Howl of Terror of 6 s, a Medallion 8 ms after it,
  // read `ended by their PvP trinket` beside the Psychic Scream that press
  // did break)
  const trinket = ranOut
    ? undefined
    : pvpTrinketUses(holder).find((u) => castEndedCcWindow(window, u.atMs));
  if (trinket)
    return {
      kind: "trinket",
      spellName:
        trinket.kind === "adaptation"
          ? "Adaptation"
          : getEnglishSpellName(MEDALLION_SPELL_ID, "Gladiator's Medallion"),
    };
  const press = breakAbilityPresses(holder).find(
    (p) =>
      castEndedCcWindow(window, p.ts) &&
      breakRemovesCc(p.spellId, spellId) &&
      !ranOut,
  );
  if (press)
    return {
      kind: "break",
      spellName: ccBreakAbilityName(press.spellId) ?? press.spellId,
    };
  const x = dispelAtRemoval(holder, spellId, removeMs);
  if (x)
    return {
      kind: "dispel",
      spellName: getEnglishSpellName(x.spellId ?? "", x.spellName),
      byUnitId: x.srcUnitId,
      byName: x.srcUnitName,
    };
  return undefined;
}

/** A `SPELL_DISPEL` of this aura on `holder` within
 * `ALLY_DISPEL_MATCH_TOLERANCE_S` of its removal — `ccRemovalCause`'s dispel
 * reading. */
function dispelAtRemoval(
  holder: Pick<ICombatUnit, "actionIn">,
  spellId: string,
  removeMs: number,
) {
  return (holder.actionIn ?? []).find(
    (x) =>
      (x.logLine.event as string) === LogEvent.SPELL_DISPEL &&
      x.extraSpellId === spellId &&
      Math.abs(x.logLine.timestamp - removeMs) <=
        ALLY_DISPEL_MATCH_TOLERANCE_S * 1000,
  );
}

/**
 * F15 / fact1215 R3 (2026-10-16): the log itself says what removed this CC —
 * a damage break (`auraBreakAtRemoval`) or a dispel of it on the holder
 * (`dispelAtRemoval`) — the two non-press causes `ccRemovalCause` reads. A
 * break press logged AFTER such a removal did not end it
 * (`bindBreakToWindow`): 62fdbf2e's Fear came off with a Detox 33 ms before
 * the Medallion and read "trinket broke this CC … [CLEANSED]"; its Howl of
 * Terror, broken by Agony 22 ms before, read the same.
 */
export function ccEndedByLoggedCause(
  holder: ICombatUnit,
  spellId: string,
  applyMs: number,
  removeMs: number,
  srcUnitId?: string,
): boolean {
  return (
    auraBreakAtRemoval(holder, spellId, applyMs, removeMs, srcUnitId) !==
      null ||
    dispelAtRemoval(holder, spellId, removeMs) !== undefined ||
    // fact10 D8 (11890839 r0 0:18): an ally's control immunity that went up
    // on the holder in the removal's own millisecond — Aezryl's Berserker
    // Shout 384102 on the Demon Hunter at .6608, the Psychic Scream's
    // REMOVED the same ms, the Medallion's aura 25 ms later. Someone else's
    // aura only: the holder's own (their Berserker Shout, Will to Survive's
    // aura) rides the holder's own press, which the break binder binds.
    immunityAuraAtRemoval(holder, spellId, removeMs, srcUnitId)?.byUnitId !==
      undefined
  );
}

/** `sanctuaryRemovalPairs` once per unit list (a walk asks per window). */
const sanctuaryPairsCache = new WeakMap<
  readonly ICombatUnit[],
  ReturnType<typeof sanctuaryRemovalPairs>
>();
function sanctuaryPairsOf(
  units: readonly ICombatUnit[],
): ReturnType<typeof sanctuaryRemovalPairs> {
  let pairs = sanctuaryPairsCache.get(units);
  if (pairs === undefined) {
    pairs = sanctuaryRemovalPairs(units);
    sanctuaryPairsCache.set(units, pairs);
  }
  return pairs;
}

/**
 * Whether a control's logged length can tell its DR tier (fact10 D9, read
 * inside `DR_RESET_TICK_MS`): only when nothing but the game ended it. A
 * cause the log or the holder gives (`ccRemovalCause`: a break row, the
 * holder's trinket or break press, a dispel), a control immunity going up at
 * its removal (`immunityAuraAtRemoval`, the holder's own included), the
 * holder's immunity press (`immunityBreak`) or its caster's stopped channel
 * (`channelStoppedAtRemoval`) ends it wherever it was — one that happens to
 * fall at half its length is no 50 % (codex 20-F25-04 #2: a Polymorph broken
 * by damage at half put the next landed one on Immune). So is an ally's
 * Blessing of Sanctuary that took it off (`sanctuaryRemovalPairs`, the
 * `[CC REMOVED]` line's pairing), read when the round's `units` are given —
 * cover set 31-2 r2 1:39: Sanctuary cut an Intimidation at 1.49 s of 3 s,
 * and the chain-of-two band read 50 % from it (GH #191). And so is the
 * holder's death cascade (`removedByDeath`, no natural end given: a death
 * within `DEATH_CASCADE_MS` of the removal explains it either way) — 605
 * 39-2 r2 1:00: a Cheap Shot 20.32 s after the family's last end came off at
 * 2.04 s of 4 s in the death's wipe of every aura on the unit, and the band
 * read 50 % from it.
 */
export function ccLengthIsDrEvidence(
  holder: ICombatUnit,
  w: { spellId: string; applyMs: number; removeMs: number; srcUnitId?: string },
  matchStartMs: number,
  caster?: Pick<ICombatUnit, "actionIn">,
  units?: readonly ICombatUnit[],
): boolean {
  if (
    units !== undefined &&
    sanctuaryPairsOf(units).some(
      (r) =>
        r.target.id === holder.id &&
        r.removed.spellId === w.spellId &&
        r.removed.logLine.timestamp === w.removeMs &&
        (w.srcUnitId === undefined || r.removed.srcUnitId === w.srcUnitId),
    )
  )
    return false;
  if (removedInDeathTeardown(deathTeardownWindowsMs(holder), w.removeMs))
    return false;
  if (
    ccRemovalCause(
      holder,
      w.spellId,
      w.applyMs,
      w.removeMs,
      undefined,
      w.srcUnitId,
    ) !== undefined
  )
    return false;
  if (immunityAuraAtRemoval(holder, w.spellId, w.removeMs) !== undefined)
    return false;
  if (channelStoppedAtRemoval(caster, w.spellId, w.removeMs)) return false;
  return (
    immunityBreak(
      {
        atSeconds: (w.applyMs - matchStartMs) / 1000,
        durationSeconds: (w.removeMs - w.applyMs) / 1000,
      },
      matchStartMs,
      holder,
    ) === null
  );
}

/**
 * How a CC application ended, as the log itself states it — for its timeline
 * line (FT-T08 step 3c). Damage that broke it (`ccRemovalCause`'s BROKEN
 * reading: who, with what), a dispel of it on the holder
 * (`auraEndFromLog`), the holder's death at the removal. The holder's own
 * trinket / break press is not read here: the lines that render those bind a
 * press to a CC by timing and say so themselves. Undefined = the log gives
 * no cause (it ran out, was cancelled, or the round ended).
 */
export type ICcLoggedEnd =
  | { kind: "broken"; spellName: string; byUnitId?: string; byName?: string }
  | { kind: "dispelled"; spellName: string; byUnitId: string; byName: string }
  | { kind: "death" }
  /** the holder's own press ended it (`ccEndedByOwnPress`) */
  | { kind: "press"; spellName: string }
  /** the channelled control's caster was interrupted at its removal
   * (`ccEndedByCasterInterrupt`) */
  | {
      kind: "casterInterrupted";
      spellName: string;
      byUnitId: string;
      byName: string;
    }
  /** a control immunity went up on the holder in the removal's millisecond
   * (`ccEndedByImmunityAura`); `by*` are set when someone else put it there */
  | {
      kind: "immunity";
      spellName: string;
      byUnitId?: string;
      byName?: string;
    };

export function ccLoggedEnd(
  holder: ICombatUnit,
  cc: Pick<ICCInstance, "spellId" | "atSeconds" | "durationSeconds"> &
    Partial<Pick<ICCInstance, "sourceId" | "expectedDurationSeconds">>,
  matchStartMs: number,
): ICcLoggedEnd | undefined {
  const applyMs = matchStartMs + Math.round(cc.atSeconds * 1000);
  const removeMs =
    matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000);
  // The instance's end must be a line of the log: one clamped at the round's
  // end, or closed at its official length with no REMOVED, has no logged
  // cause to read (agy review of step 3c).
  const endLogged = (holder.auraEvents ?? []).some((a) => {
    const ev = a.logLine.event as string;
    if (a.spellId !== cc.spellId || a.logLine.timestamp !== removeMs)
      return false;
    // this caster's own REMOVED — or a BROKEN line (its source is the breaker)
    return ev === LogEvent.SPELL_AURA_REMOVED
      ? cc.sourceId === undefined || a.srcUnitId === cc.sourceId
      : ev === LogEvent.SPELL_AURA_BROKEN ||
          ev === LogEvent.SPELL_AURA_BROKEN_SPELL;
  });
  if (!endLogged) return undefined;
  const cause = ccRemovalCause(
    holder,
    cc.spellId,
    applyMs,
    removeMs,
    undefined,
    cc.sourceId,
  );
  if (cause?.kind === "broken")
    return {
      kind: "broken",
      spellName: cause.spellName,
      byUnitId: cause.byUnitId,
      byName: cause.byName,
    };
  const end = auraEndFromLog(
    holder,
    cc.spellId,
    {
      fromMs: applyMs,
      removedMs: removeMs,
      naturalEndMs:
        cc.expectedDurationSeconds === undefined
          ? undefined
          : applyMs + cc.expectedDurationSeconds * 1000,
    },
    cc.sourceId,
  );
  if (end.takenBy)
    return {
      kind: "dispelled",
      spellName: end.takenBy.spellName,
      byUnitId: end.takenBy.unitId,
      byName: end.takenBy.unitName,
    };
  return end.holderDied ? { kind: "death" } : undefined;
}

/**
 * The holder's own press that ended this CC, when no line already says so
 * (FT-T09): one PvP trinket press is bound to ONE control (`bindBreakToWindow`
 * — the `trinket broke this CC` note, the `[ENEMY TRINKET] … out of X` line),
 * and a second control the same press removed printed a bare sub-second
 * duration (`Hammer of Justice … trinket broke this CC after 2s`, then
 * `Void Nova | 0s [DR: Stun 50%]`); an enemy's immunity or break press ending
 * our CC was on no `[CC ON ENEMY]` line at all. Reads the existing predicates
 * only: `ccRemovalCause`'s trinket / break reading (the press sits at the
 * removal, `castEndedCcWindow`; a break must be one that removes this CC and
 * the CC cut short of its official end) and `immunityBreak`.
 */
export function ccEndedByOwnPress(
  holder: ICombatUnit,
  cc: Pick<
    ICCInstance,
    "spellId" | "atSeconds" | "durationSeconds" | "expectedDurationSeconds"
  > &
    Partial<Pick<ICCInstance, "sourceId">>,
  matchStartMs: number,
  /** the CC's caster, when the caller has it: a channel stopped at the
   * removal ended it (`channelStoppedAtRemoval`) */
  caster?: Pick<ICombatUnit, "actionIn">,
): { kind: "press"; spellName: string } | undefined {
  const applyMs = matchStartMs + Math.round(cc.atSeconds * 1000);
  const removeMs =
    matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000);
  if (channelStoppedAtRemoval(caster, cc.spellId, removeMs)) return undefined;
  const cause = ccRemovalCause(
    holder,
    cc.spellId,
    applyMs,
    removeMs,
    cc.expectedDurationSeconds === undefined
      ? undefined
      : applyMs + cc.expectedDurationSeconds * 1000,
    cc.sourceId,
  );
  if (cause?.kind === "trinket")
    return { kind: "press", spellName: "PvP trinket" };
  if (cause?.kind === "break")
    return { kind: "press", spellName: cause.spellName };
  if (cause) return undefined;
  const immunity = immunityBreak(cc, matchStartMs, holder);
  return immunity
    ? { kind: "press", spellName: immunity.spellName }
    : undefined;
}

/**
 * The control immunity that went up on the holder in the very millisecond
 * this CC came off — a cause the log gives, with no press to read it from
 * (2026-10-11). 5e8b11c1 round 4: Mighty Bash on a Slayer warrior APPLIED
 * 22:28:32.889, REMOVED 22:28:33.131, and in that same .131 his Bladestorm
 * 446035 APPLIED (its SPELL_CAST_SUCCESS is the next row, .132; the warrior
 * was 0.24 s into a 4 s stun and DB2 gives Bladestorm no allow-while-stunned
 * bit — nobody pressed it). `ccEndedByOwnPress` reads PRESSES: the
 * trinket, a break ability, a pct-100 damage immunity (`immunityBreak`);
 * Bladestorm is none of those, and the line read `ended early — cause not
 * logged`.
 *
 * Read from the tables the `[IMMUNE — X was up]` tag already reads: the
 * aura is a listed control immunity (`CC_AVOIDANCE_BUFF_SPELLS`) that covers
 * this control's school (`applicableCCAvoidanceIds` — a magic-only shield
 * going up as a physical stun ends is no cause). The SAME millisecond, not a
 * window: the REMOVED and the APPLIED are written together when one causes
 * the other, and any slack would be a new threshold. The instance's end must
 * be a REMOVED row of the log, as for every other logged end.
 *
 * It names the aura and who put it there, and says nothing of a press: the
 * aura can be a proc. Asked after the readers that name a press or a break
 * line (`ccLoggedEnd`, `ccEndedByOwnPress`), which keep their wording.
 */
export function ccEndedByImmunityAura(
  holder: Pick<ICombatUnit, "id" | "auraEvents">,
  cc: Pick<ICCInstance, "spellId" | "atSeconds" | "durationSeconds"> &
    Partial<Pick<ICCInstance, "sourceId" | "stillOnAtRoundEnd">>,
  matchStartMs: number,
): Extract<ICcLoggedEnd, { kind: "immunity" }> | undefined {
  if (cc.stillOnAtRoundEnd) return undefined;
  const removeMs =
    matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000);
  return immunityAuraAtRemoval(holder, cc.spellId, removeMs, cc.sourceId);
}

/** `ccEndedByImmunityAura`'s reading at a removal millisecond: the control
 * `spellId`'s REMOVED on the holder at `removeMs` (by `srcUnitId` when
 * given) with a covering control immunity APPLIED on the holder in that same
 * millisecond. Shared with `ccEndedByLoggedCause` (fact10 D8), so the break
 * binder and the end note read one predicate. */
export function immunityAuraAtRemoval(
  holder: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  removeMs: number,
  srcUnitId?: string,
): Extract<ICcLoggedEnd, { kind: "immunity" }> | undefined {
  const atRemoval = (holder.auraEvents ?? []).filter(
    (a) => a.logLine.timestamp === removeMs && a.destUnitId === holder.id,
  );
  const removedLogged = atRemoval.some(
    (a) =>
      a.spellId === spellId &&
      (a.logLine.event as string) === LogEvent.SPELL_AURA_REMOVED &&
      (srcUnitId === undefined || a.srcUnitId === srcUnitId),
  );
  if (!removedLogged) return undefined;
  const covers = applicableCCAvoidanceIds(spellId, "");
  const up = atRemoval.find(
    (a) =>
      (a.logLine.event as string) === LogEvent.SPELL_AURA_APPLIED &&
      !!a.spellId &&
      CC_AVOIDANCE_BUFF_SPELLS.has(a.spellId) &&
      covers.has(a.spellId),
  );
  if (!up?.spellId) return undefined;
  const spellName = CC_AVOIDANCE_BUFF_SPELLS.get(up.spellId)!;
  return up.srcUnitId === holder.id
    ? { kind: "immunity", spellName }
    : {
        kind: "immunity",
        spellName,
        byUnitId: up.srcUnitId,
        byName: up.srcUnitName,
      };
}

/**
 * The Blessing of Sanctuary that took this control off its holder
 * (`sanctuaryRemovalPairs`, the `[CC REMOVED]` line's pairing): a cause the
 * log gives, which the control's own line called `cause not logged` beside
 * that `[CC REMOVED]` line (fact7 D3, 96fb4d42 1:40). Same shape as an
 * immunity someone else put up, as the two end notes read the same; the
 * instance's end must be a REMOVED row of this aura from this caster.
 */
export function ccEndedBySanctuary(
  holder: Pick<ICombatUnit, "id">,
  cc: Pick<ICCInstance, "spellId" | "atSeconds" | "durationSeconds"> &
    Partial<Pick<ICCInstance, "sourceId" | "stillOnAtRoundEnd">>,
  matchStartMs: number,
  units: readonly ICombatUnit[],
): Extract<ICcLoggedEnd, { kind: "immunity" }> | undefined {
  if (cc.stillOnAtRoundEnd) return undefined;
  const removeMs =
    matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000);
  const pair = sanctuaryRemovalPairs(units).find(
    (r) =>
      r.target.id === holder.id &&
      r.removed.spellId === cc.spellId &&
      r.removed.logLine.timestamp === removeMs &&
      (cc.sourceId === undefined || r.removed.srcUnitId === cc.sourceId),
  );
  return pair
    ? {
        kind: "immunity",
        spellName: getEnglishSpellName(
          BLESSING_OF_SANCTUARY_ID,
          "Blessing of Sanctuary",
        ),
        byUnitId: pair.paladin.id,
        byName: pair.paladin.name,
      }
    : undefined;
}

/** A control gone within half a second with no cause in the log: what its
 * line says (`ccUnloggedEarlyEnd`). */
export const CC_END_CAUSE_NOT_LOGGED = "ended early — cause not logged";

/**
 * A control that was gone within half a second with NOTHING in the log to
 * say why — for the line that would otherwise print a bare `<1s` (F06b /
 * F08). The caller has already read every cause the log does state (a break
 * line, a dispel, the holder's death, their own press, a control immunity
 * going up in the removal's millisecond, a Tremor Totem, the round's end):
 * this is what is left.
 *
 * Read on the render grid, so no number is invented: the line prints `<1s`
 * while the control's own length at its DR level prints a whole second or
 * more (`expectedDurationSeconds`, both through `renderedCcSeconds`). And
 * its end is a REMOVED line of the log — an instance closed at its official
 * length has no end to speak of. The grid is the printed claim, not the
 * test of "early": a control that ran its length ran its length, whichever
 * way the two round (fact7 D38, 9121b496 1:37: a 1 s Gnaw at 50 % DR gone
 * in 0.485 s printed `<1s` beside a length that rounds to 1 s).
 *
 * On the 605-file capture 208 distinct control lines read a bare `<1s`; on
 * the five logs with the most of them (27 applications,
 * fix-FT/scripts/n4_short_cc_ends.py) none has a dispel, a death, a break
 * line, an immunity row or the round's end at its REMOVED — 19 have nothing
 * there at all, 8 only an unrelated row (the holder's own heal, a proc
 * buff). (That probe read immunity PRESSES. A control immunity APPLIED in
 * the REMOVED's millisecond — a Slayer warrior's Bladestorm, 5e8b11c1 — is a
 * cause the log gives and `ccEndedByImmunityAura`'s to say, 2026-10-11.)
 *
 * Deliberately NOT read, either way:
 *  - a control that ran a whole second or more short of its table length
 *    with no cause (113 of 1,356 instances on those five logs — fears and
 *    Mind Control mostly): the table's length is before any reduction on
 *    the holder, and a line must not call a shorter-than-table control
 *    "ended early" on that alone;
 *  - a hit near the removal as "the break the log did not write". A melee
 *    swing that breaks a control writes no SPELL_AURA_BROKEN, but its
 *    damage row is not in the REMOVED's ms either (08428e7e r5: swing at
 *    .589, Hex REMOVED at .608), and a hit that close is no evidence:
 *    eadf9636 r1's Psychic Scream came off 45 ms after a Meteorite hit — in
 *    the ms a teammate's Berserker Shout landed on the holder.
 */
export function ccUnloggedEarlyEnd(
  holder: Pick<ICombatUnit, "auraEvents">,
  cc: Pick<
    ICCInstance,
    | "spellId"
    | "atSeconds"
    | "durationSeconds"
    | "expectedDurationSeconds"
    | "stillOnAtRoundEnd"
  > &
    Partial<Pick<ICCInstance, "sourceId">>,
  matchStartMs: number,
): "no_cause" | undefined {
  if (cc.stillOnAtRoundEnd || cc.expectedDurationSeconds === undefined)
    return undefined;
  if (renderedCcSeconds(cc) !== 0) return undefined;
  if (renderedCcSeconds({ durationSeconds: cc.expectedDurationSeconds }) < 1)
    return undefined;
  if (
    cc.durationSeconds >=
    cc.expectedDurationSeconds - AURA_NATURAL_END_JITTER_S
  )
    return undefined;
  const removeMs =
    matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000);
  const removedLogged = (holder.auraEvents ?? []).some(
    (a) =>
      a.spellId === cc.spellId &&
      a.logLine.timestamp === removeMs &&
      (a.logLine.event as string) === LogEvent.SPELL_AURA_REMOVED &&
      (cc.sourceId === undefined || a.srcUnitId === cc.sourceId),
  );
  return removedLogged ? "no_cause" : undefined;
}

/** `ccUnloggedEarlyEnd` as the line's ` | …` clause. */
export function formatCcUnloggedEnd(
  end: ReturnType<typeof ccUnloggedEarlyEnd>,
): string {
  return end === "no_cause" ? ` | ${CC_END_CAUSE_NOT_LOGGED}` : "";
}

/**
 * What a control line says of a refresh it runs across (F06c,
 * `ICCInstance.refreshedAtSeconds`): `| refreshed at 1:39[, 1:41] — the
 * length printed runs across it[; the DR shown is from when it first
 * landed]` (the second half only on a line that prints a DR level).
 *
 * It states the REFRESH row and nothing about what the refresh was. The log
 * has two kinds and the row does not tell them apart: Terror of the Skies'
 * restarts the stun one DR step down (1.50 s more on a 3 s stun, 6 of 6
 * read), a Bull Rush's 0.4 s after its APPLIED leaves the end where it was
 * (06bb9860). The outgoing chain starts a new application — and burns a DR
 * step — at every REFRESH; its level for the refresh is deliberately not
 * printed here.
 */
export const CC_REFRESHED_LEAD = "refreshed at ";
export const CC_REFRESHED_RUNS_ACROSS = "the length printed runs across it";
export const CC_REFRESHED_DR_IS_FIRST =
  "the DR shown is from when it first landed";
export function formatCcRefreshed(
  cc: Pick<ICCInstance, "refreshedAtSeconds">,
  fmtTime: (seconds: number) => string,
  /** the line prints a `[DR: …]` level */
  drShown: boolean,
): string {
  const at = cc.refreshedAtSeconds ?? [];
  if (at.length === 0) return "";
  return ` | ${CC_REFRESHED_LEAD}${at.map(fmtTime).join(", ")} — ${CC_REFRESHED_RUNS_ACROSS}${
    drShown ? `; ${CC_REFRESHED_DR_IS_FIRST}` : ""
  }`;
}
/** `formatCcRefreshed` as the gates read it back. */
export const CC_REFRESHED_NOTE_RE_SRC = String.raw`(?: \| ${CC_REFRESHED_LEAD}\d+:\d{2}(?:, \d+:\d{2})* — ${CC_REFRESHED_RUNS_ACROSS}(?:; ${CC_REFRESHED_DR_IS_FIRST})?)?`;

/** How an `ended by …` clause begins: `ended by their X` (the holder's own
 * press, or their own immunity going up) / `ended by <unit>'s X` (an
 * immunity someone else put on them). One literal for the writer and for
 * the gate that refuses a second end statement beside
 * `CC_END_CAUSE_NOT_LOGGED`. */
export const CC_ENDED_BY_LEAD = "ended by ";

export const CC_SNAPSHOT_NOTE =
  "aura snapshot; duration shown from first observation only";

/** The ` | …` clauses a control line carries after its length: the refresh
 * note (`formatCcRefreshed`), optional snapshot qualification, then how it ended — `ccLoggedEnd` /
 * `ccEndedByOwnPress` / `ccEndedByImmunityAura` / `ccUnloggedEarlyEnd` — and
 * the pattern the gates read them back with (anchored by the caller). */
export const CC_LOGGED_END_NOTE_RE_SRC = String.raw`${CC_REFRESHED_NOTE_RE_SRC}(?: \| ${CC_SNAPSHOT_NOTE}(?! \| ${CC_END_CAUSE_NOT_LOGGED}))?(?: \| (?:broken by [^|]+|dispelled by [^|]+|ended at their death|${CC_ENDED_BY_LEAD}[^|]+|${CC_END_CAUSE_NOT_LOGGED}))?`;
export function formatCcLoggedEnd(
  end: ICcLoggedEnd | undefined,
  label: (name: string, unitId: string | undefined) => string,
): string {
  if (!end) return "";
  if (end.kind === "death") return " | ended at their death";
  if (end.kind === "press")
    return ` | ${CC_ENDED_BY_LEAD}their ${end.spellName}`;
  if (end.kind === "casterInterrupted")
    return ` | ${CC_ENDED_BY_LEAD}${label(end.byName, end.byUnitId)}'s ${end.spellName} on its caster`;
  if (end.kind === "immunity")
    return end.byUnitId === undefined
      ? ` | ${CC_ENDED_BY_LEAD}their ${end.spellName}`
      : ` | ${CC_ENDED_BY_LEAD}${label(end.byName ?? "", end.byUnitId)}'s ${end.spellName}`;
  // a break line with no source: the spell alone
  if (end.kind === "broken" && end.byUnitId === undefined)
    return ` | broken by ${end.spellName}`;
  const who = label(end.byName ?? "", end.byUnitId);
  if (end.kind === "dispelled")
    return ` | dispelled by ${who}'s ${end.spellName}`;
  return end.spellName === "Melee"
    ? ` | broken by ${who}'s melee hit`
    : ` | broken by ${who}'s ${end.spellName}`;
}

/** What `endedBy` leads a damage break with (F06b): the log's break line
 * names ONE hit — the one that landed as the control came off — and nothing
 * about the damage before it. `endedBy=Agony (X)` read as "an Agony tick
 * broke the lock" on a healer seven abilities had hit for 51k in that span;
 * the value now says which part the log supports. */
export const CC_BREAKING_HIT_LEAD = "damage — breaking hit: ";
/** `endedBy` of a lock another unit's control immunity ended (fact10 D8
 * follow-up): `control immunity: Berserker Shout (Name)` — the legend's
 * words (buildFindingsPrompt `missed-sync-window`) */
export const CC_IMMUNITY_END_LEAD = "control immunity: ";

/** `endedBy` as a facts value: `trinket (Gladiator's Medallion)`, a break
 * ability's name, a dispel as `<spell> (<who>)`, or a damage break as
 * `CC_BREAKING_HIT_LEAD` + `<spell> (<who>)` — "you" for the log owner.
 * Never a ", " (it would cut the facts block). */
export function formatCcRemovalCause(
  c: ICcRemovalCause,
  ownerId: string | undefined,
  units?: Readonly<Record<string, ICombatUnit>>,
): string {
  const clean = (x: string) => x.replace(/, /g, " ");
  if (c.kind === "trinket") return `trinket (${clean(c.spellName)})`;
  if (c.kind === "break") return clean(c.spellName);
  const lead =
    c.kind === "broken"
      ? CC_BREAKING_HIT_LEAD
      : c.kind === "immunity"
        ? CC_IMMUNITY_END_LEAD
        : "";
  // a break line with no source: the spell alone
  if (c.byUnitId === undefined && !c.byName)
    return `${lead}${clean(c.spellName)}`;
  const source = c.byUnitId ? units?.[c.byUnitId] : undefined;
  const who =
    c.byUnitId !== undefined && c.byUnitId === ownerId
      ? "you"
      : clean(
          source && units && c.byName && CJK_LEAK.test(c.byName)
            ? promptUnitName(source, units, "another unit")
            : c.byName || "unknown",
        );
  return `${lead}${clean(c.spellName)} (${who})`;
}

export interface IPlayerCCTrinketSummary {
  playerName: string;
  playerSpec: string;
  trinketType: TrinketType;
  trinketCooldownSeconds: number;
  ccInstances: ICCInstance[];
  trinketUseTimes: number[]; // atSeconds for each trinket cast
  /** Per use (aligned with trinketUseTimes): when the log says the trinket
   * is back (Adaptation's 336139 REMOVED; Infinity = locked through the
   * round), null = its cooldown constant applies. Optional for fixtures. */
  trinketReadyAt?: Array<number | null>;
  /** Racial presses that lock the trinket (round seconds, lock length).
   * Optional so hand-built fixtures stay valid. */
  racialTrinketLocks?: Array<{ atSeconds: number; lockSeconds: number }>;
  /** Medallion presses made while the player was unseen
   * (`medallionHiddenPressMs`, round seconds, timed at the latest they can
   * have been): readiness only — `pvpTrinketRemainingSecondsAt` spends the
   * trinket at them; no use line, no break binder, no "last used" reads them.
   * Optional so hand-built fixtures stay valid. */
  trinketHiddenPressTimes?: number[];
  /** Presses of a CC-break ability other than the trinket (`CC_BREAK_CAST_IDS`
   * and the aura-keyed racials), ascending, each with the CC the break binder
   * tied it to — none when it broke no tracked hard CC, or when the trinket
   * took the label for that CC. Optional so hand-built fixtures stay valid. */
  breakAbilityUses?: IBreakAbilityUse[];
  /** CC windows where trinket was available but player didn't use it, with significant damage */
  missedTrinketWindows: ICCInstance[];
  /** Roots applied by enemies. No DR category. */
  rootInstances: IRootInstance[];
  /** Disarms applied by enemies. No DR category. */
  disarmInstances: IRootInstance[];
  /** Kicks (interrupts) landed by enemies. */
  interruptInstances: IInterruptInstance[];
  /** CC avoidance/mitigation/breaks. Always populated by analyzePlayerCCAndTrinket
   * (empty array when none) — part of the summary contract. */
  ccAvoidedInstances: ICCAvoidedInstance[];
  /** T547: the instant the mobility path judged a move's aura at, for each
   * enemy control it read — its go-off, else the hit of a control that is
   * not a ground one — keyed by `mobilityAuraJudgeKey` (the player, the
   * control's printed name, the `[CC AVOIDED?]` line's rendered second).
   * The one reading scan5/t547 checks a printed line against. Written for
   * a credited line only; `NaN` when two credited lines of one key were
   * judged at different instants (no single reading). */
  mobilityAuraJudgeMs?: Readonly<Record<string, number>>;
  /** Controls that are DR history on this player but none of its
   * `ccInstances` (fact6 F20: its own control reflected back onto an enemy,
   * any other source no window admits) — `drInfo.category` is the family,
   * the level a placeholder. The point DR queries read
   * `ccInstances` + these (`[HEALER EXPOSURE]`, the enemy-healer DR).
   * Optional for hand-built fixtures. */
  drHistoryOnly?: Array<{
    atSeconds: number;
    durationSeconds: number;
    spellId: string;
    drInfo: IDRInfo;
    /** its source is the holder: its own control reflected back onto it
     * (an enemy's — a friendly holder's is a `ccInstances` window, ruling
     * A52); `[CONSEQ]` reads it as a control on it (fact10 D21) */
    reflectedOntoSelf?: true;
    /** `ICCInstance.drFullSeconds`'s reading for it: its full length when
     * its logged length is DR evidence */
    drFullSeconds?: number;
  }>;
  /** An enemy control the log wrote as failed on this player (IMMUNE, or
   * since T120 any `CONTROL_FAILED_MISS_TYPES` type — MISS, DODGE, …) with
   * no avoidance the sweep could credit — the `[CC AVOIDED?]` line still
   * states the miss (corpusFactScan2 immunityTableForward noLine,
   * 2026-10-22: 427 distinct IMMUNE rows had no line at all). Not in
   * `ccAvoidedInstances`: nothing was credited, so no avoided count reads
   * it. Optional on old fixtures. */
  ccImmuneUncredited?: Array<{
    atSeconds: number;
    castAtSeconds: number;
    spellId: string;
    spellName: string;
    sourceName: string;
    sourceId: string;
    /** the miss row's own ms (the cause readers' instant) */
    missMs: number;
    /** the DR family of the effect that failed (`failedControlDrCategory`) —
     * never looked up from `spellId`, which is the cast's. undefined = the
     * log does not say which family; no DR cause is stated then. */
    missDrCategory: string | undefined;
    /** the row's miss type; absent on old fixtures (IMMUNE) */
    missType?: string;
    /** the immunity aura on the player at the miss that stops the effect
     * `missDrCategory` is read from (`immunityAuraAtMiss`) — read only beside
     * a DR cause at Immune, never a credit. */
    auraAtMiss?: { name: string; srcName: string; srcId: string };
    /** see `ICCAvoidedInstance.recastLandedAfterS` */
    recastLandedAfterS?: number;
  }>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The DR family of the EFFECT the log says failed on a unit — read from the
 * miss row's own spell id, never from the cast that carried it: Holy Word:
 * Chastise's cast 88625 is filed as its incapacitate 200196 while the row can
 * be its stun 200200, and Fear's cast 5782 is in no family (its aura 118699
 * is a disorient).
 *
 * A row under the id of a cast whose control lives on another id (Fear 5782,
 * Chastise 88625, Snowdrift's pulse 389823) gives none: the log does not say
 * the control was at its last DR step (687 archives: read through the cast ->
 * effect table such rows named a family for two events — a pulse's snare, and
 * a Fear logged 85 ms after Will of the Forsaken went up on its target).
 * With the effect's own row beside it in that millisecond, failing the same
 * way, it is the effect's row that is read, whichever the log wrote first.
 *
 * undefined when no single family is known — the id is in none, or the same
 * source logged, in that millisecond, another of this cast's effects failing
 * under a different one: which of the two the line speaks of is not in the log.
 */
export function failedControlDrCategory(
  /** the unit's own miss rows (`missesIn`) */
  missesIn: readonly IMissEvent[],
  row: IMissEvent,
  /** the cast the row was matched to; undefined when the log has none — its
   * sibling effects are then those of every cast that carries the row's id */
  castSpellId: string | undefined,
): string | undefined {
  return failedControlEffects(missesIn, row, castSpellId).family;
}

/** `failedControlDrCategory`'s family with the effect(s) it is read from: the
 * ids, of that family, of the row and of the same cast's rows failing the
 * same way in its millisecond. No family: no effect either. */
export function failedControlEffects(
  missesIn: readonly IMissEvent[],
  row: IMissEvent,
  castSpellId: string | undefined,
): { family: string | undefined; effectIds: string[] } {
  const NONE = { family: undefined, effectIds: [] };
  const familyOf = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    if (drEffectAurasOfCast(id).length > 0) return undefined;
    const category = getDRCategory(id);
    return category.startsWith("spell:") ? undefined : category;
  };
  const ownId = row.spellId ?? "";
  const casts =
    castSpellId !== undefined
      ? [castSpellId]
      : [ownId, ...castsOfEffectAura(ownId)];
  const ofCast = new Set(casts.flatMap((c) => [...castAndEffectIds(c)]));
  // the row itself and the same cast's other rows of that millisecond
  const failedThen = missesIn.filter(
    (m) =>
      m.timestamp === row.timestamp &&
      m.srcUnitId === row.srcUnitId &&
      CONTROL_FAILED_MISS_TYPES.has(m.missType) &&
      !!m.spellId &&
      ofCast.has(m.spellId),
  );
  const families = new Set(
    failedThen.map((m) => familyOf(m.spellId)).filter((c) => c !== undefined),
  );
  if (families.size > 1) return NONE;
  const own = familyOf(ownId);
  if (own === undefined && drEffectAurasOfCast(ownId).length === 0) return NONE;
  const effectIds = new Set(own === undefined ? [] : [ownId]);
  for (const m of failedThen)
    if (m.missType === row.missType && m.spellId && familyOf(m.spellId))
      effectIds.add(m.spellId);
  const [first] = effectIds;
  return first === undefined
    ? NONE
    : { family: familyOf(first), effectIds: [...effectIds] };
}

/**
 * Render a CC instance's trinket state for model-facing facts. Single source
 * for candidateFindings (cc-locked) and deepDive, so the two cannot describe
 * the same fact differently: `racial_break` must name the racial, because the
 * bare enum tells the model nothing and "used" would be a lie about the
 * trinket.
 */
export function trinketStateFact(
  cc: Pick<ICCInstance, "trinketState" | "breakRacialName">,
): string {
  return cc.trinketState === "racial_break"
    ? `broken_by_racial(${cc.breakRacialName ?? "unknown"})`
    : cc.trinketState;
}

/**
 * When a trinket-equivalent racial is back, as seen at `atMs` (log ms;
 * −Infinity when nothing held it): its own DB2 cooldown from its last press,
 * or the shared lock of a PvP-trinket press — the racial → trinket lock read
 * the other way (ruling A′15: "and vice versa"), the same per-racial lock
 * both ways (codex 62-POSTHOC-13d #1, 285aa6d2 r6: Will to Survive read 16 s
 * left 44 s after a Medallion — 30 reverse presses all ≥ 60.0 s, a refusal
 * "Not yet recovered" at +46.7 s). Both lists ascending. One reading for the
 * [CC] line's `breakRacialOnCd` and KILL ATTEMPTS' ready racial (fact11 D11).
 */
export function trinketRacialReadyMs(
  racialId: string,
  breakPresses: ReadonlyArray<{ ts: number; spellId: string }>,
  trinketCastTimestamps: readonly number[],
  isHealer: boolean,
  atMs: number,
  /** hidden Medallion presses (ms, ascending; `medallionHiddenPressMs`),
   * read for the claim the caller makes (`medallionHiddenPressLeadMs`):
   * `out` = the racial is locked (counted from the batch instant, held from
   * the earliest press), `ready` = it is ready (counted from the earliest,
   * held from the batch instant) — T368, codex -1b #4 */
  hidden?: { ms: readonly number[]; claim: "out" | "ready" },
): number {
  const lock = racialTrinketLockoutMs(racialId, isHealer);
  const lead = hidden ? medallionHiddenPressLeadMs() : 0;
  const hiddenReady = trinketLockReadyAt(hidden?.ms ?? [], atMs, (ms) =>
    hidden?.claim === "out"
      ? { countFrom: ms, readyAt: ms - lead + lock }
      : { countFrom: ms - lead, readyAt: ms + lock },
  );
  const cd = effectiveCooldownSeconds(racialId);
  const ownReady = trinketLockReadyAt(breakPresses, atMs, (press) =>
    press.spellId === racialId && cd !== undefined
      ? { countFrom: press.ts, readyAt: press.ts + cd * 1000 }
      : undefined,
  );
  const trinketReady = trinketLockReadyAt(trinketCastTimestamps, atMs, (ms) => ({
    countFrom: ms,
    readyAt: ms + lock,
  }));
  return Math.max(hiddenReady, ownReady, trinketReady);
}

/**
 * fact11 D11 (user ruling 2026-11-06, wording only — the tier stays, P-b7):
 * the trinket-equivalent racial `unit` holds READY at `atMs`, by name. The
 * racial is the one the unit is SEEN pressing this round (the log has no race
 * field, as `breakRacialOnCd`'s); ready = `trinketRacialReadyMs` at or before
 * `atMs`. 16bc5861 3:35: Will to Survive back from 3:12, pressed at 3:36 out
 * of the Chaos Nova the line called PRIME.
 */
export function readyTrinketRacialNameAt(
  unit: ICombatUnit,
  atMs: number,
  /** the round's start (ms; `medallionHiddenPressMs`) */
  roundStartMs: number,
  /** the round's end (ms; `roundEndMs`), the same reading's window end */
  roundEndAtMs: number,
): string | undefined {
  const presses = breakAbilityPresses(unit);
  const id = presses.find((p) =>
    SHARED_CD_RACIAL_SPELL_IDS.has(p.spellId),
  )?.spellId;
  if (id === undefined) return undefined;
  const type = detectTrinketType(unit);
  const trinketTs = getTrinketUses(unit, type, roundStartMs, roundEndAtMs)
    .map((u) => u.atMs)
    .sort((a, b) => a - b);
  const ready = trinketRacialReadyMs(
    id,
    presses,
    trinketTs,
    isHealerSpec(unit.spec),
    atMs,
    // the observed aura proves the press whatever the equipment reads
    // (codex T368-1c #3: a stale slot classified None)
    {
      ms: medallionHiddenPressMs(unit, roundStartMs, roundEndAtMs),
      claim: "ready",
    },
  );
  return sayingHeld().ready(
    pressReadiness(ready <= atMs, unit, id, atMs, { button: true }),
  )
    ? (ccBreakAbilityName(id) ?? id)
    : undefined;
}

/**
 * The unit's observed medallion presses and Adaptation triggers in this round.
 */
function getTrinketUses(
  unit: ICombatUnit,
  trinketType: TrinketType,
  roundStartMs: number,
  roundEndAtMs: number,
): IPvpTrinketUse[] {
  // Relentless is passive; "None" has no PvP trinket to press
  if (trinketType === "Relentless" || trinketType === "None") return [];
  // G7-P2 (triage F-E19 / F-C15): the shared `pvpTrinketUses` — Adaptation is
  // its 283167 trigger aura (the old 195756 cast id is dead), the Medallion
  // its 336126 cast.
  // Every observed use counts whatever the equipment says (codex review): with
  // no equipment metadata `detectTrinketType` reads "Unknown", and a logged
  // 283167 proc must not vanish because the slot was not classified.
  // The parsed unit may also hold preparation or post-death rows. Filter by
  // the resolved evidence instant, so an aura on a press at the boundary
  // still counts if its cast row arrived afterwards.
  return pvpTrinketUses(unit).filter(
    (use) => use.atMs >= roundStartMs && use.atMs <= roundEndAtMs,
  );
}

/**
 * Two independent locks apply and the later one wins: the trinket's own
 * cooldown after the player pressed it, and the shared lockout a
 * category-1166 racial imposes (2026-08-12) — press Will of the Forsaken and
 * the medallion is locked for `racialTrinketLockoutMs` (30 s; Will to
 * Survive 90 s, a healer's 60 s — fact6 F20), which the ledger used to
 * ignore entirely, so 57 of 2695 "trinket in hand, sat in it" windows across
 * 120 local matches blamed the player for a button the game had taken away.
 * Returning the remaining time keeps `on_cooldown`'s "Ns left" honest for
 * both causes.
 */
/**
 * Seconds until `summary`'s PvP trinket is ready at round second `atS` (0 =
 * ready), or null when the player has no trinket to press (Relentless is
 * passive, "None" has none). THE one readiness predicate: the [CC ON TEAM]
 * trinket note, the [DEATH] line's "(PvP Trinket available)", the healer
 * exposure line and the peel / bookmark target state all read it
 * (reliability round 3 W1j: three of them used to ignore the racial lock and
 * the equipped trinket).
 */
export function pvpTrinketRemainingSecondsAt(
  summary: Pick<
    IPlayerCCTrinketSummary,
    "trinketUseTimes" | "trinketCooldownSeconds"
  > &
    Partial<
      Pick<
        IPlayerCCTrinketSummary,
        | "trinketType"
        | "racialTrinketLocks"
        | "trinketReadyAt"
        | "trinketHiddenPressTimes"
      >
    >,
  atS: number,
  /** renderGrid: a press counts from the whole second it prints at (a use at
   * 10.8 s prints as 0:10, so from second 10 it is spent) — the PEEL OPTION /
   * CC BOOKMARK lines, whose gate re-parses the rendered second.
   * hiddenClaim: the claim the caller makes from the number, for the unseen
   * presses (`hiddenTrinketPressRemainingSeconds`): `out` (default) when a
   * positive number is what it prints, `ready` when 0 is (T368, codex -1c #1). */
  opts: { renderGrid?: boolean; hiddenClaim?: "out" | "ready" } = {},
): number | null {
  if (summary.trinketType === "Relentless" || summary.trinketType === "None")
    return null;
  return Math.max(
    trinketUseRemainingSeconds(
      summary.trinketUseTimes.map((u, i) => ({
        atSeconds: u,
        readyAtSeconds: summary.trinketReadyAt?.[i],
      })),
      summary.trinketCooldownSeconds,
      atS,
      opts.renderGrid === true,
    ),
    hiddenTrinketPressRemainingSeconds(summary, atS, opts.hiddenClaim),
    racialLockReadyAtSeconds(summary, atS, opts.renderGrid === true) - atS,
  );
}

/** round seconds onto the log's millisecond grid */
const onMsGrid = (s: number): number => Math.round(s * 1000) / 1000;

/**
 * Can an unseen Medallion press of `summary` lie inside [fromS, toS]? Its
 * press is somewhere in [batch − lead, batch] (`medallionHiddenPressLeadMs`).
 * A control it can have broken claims no unused trinket (codex T368-1d #1:
 * Kidney Shot 10.000–13.700 s, a batch at 13.745 s — a press at the removal
 * instant fits the log).
 */
export function hiddenTrinketPressMayFallIn(
  summary: Partial<Pick<IPlayerCCTrinketSummary, "trinketHiddenPressTimes">>,
  fromS: number,
  toS: number,
): boolean {
  const leadS = medallionHiddenPressLeadMs() / 1000;
  return (summary.trinketHiddenPressTimes ?? []).some(
    (u) => onMsGrid(u - leadS) <= toS && u >= fromS,
  );
}

/** Whose trinket a summary is about, while the action stack is on: what the
 * stack is asked with and the summary never held. A symbol key, as a ledger
 * entry's holder (`stackReadiness.ts` `heldEntry`): a copy of it keeps it, no
 * reader sees it. */
const TRINKET_HOLDER = Symbol("trinketHolder");
interface TrinketHolder {
  unit: ICombatUnit;
  startMs: number;
}
const heldBy = (unit: ICombatUnit, startMs: number) =>
  stackOn() ? { [TRINKET_HOLDER]: { unit, startMs } satisfies TrinketHolder } : {};

/** The Medallion beside the action stack's answer at round second `atS`;
 * undefined where the stack has nothing to say: it is off, the summary is a
 * hand-built one, or the trinket is no Medallion (Adaptation goes off by
 * itself: no press of it is modelled). */
function medallionReading(
  summary: Parameters<typeof pvpTrinketRemainingSecondsAt>[0],
  atS: number,
  today: boolean,
  renderGrid: boolean,
): (Readiness & { atMs: number }) | undefined {
  const held = (summary as { [TRINKET_HOLDER]?: TrinketHolder })[TRINKET_HOLDER];
  if (!held || !stackReads("cooldown")) return undefined;
  if (summary.trinketType === "Adaptation") return undefined;
  const at = (s: number) =>
    pressReadiness(today, held.unit, MEDALLION_SPELL_ID, held.startMs + s * 1000, {
      button: true,
    });
  const atMs = held.startMs + atS * 1000;
  // (a press spends the whole second it prints at)
  const r = renderGrid ? both(at(atS), at(Math.floor(atS) + 0.999)) : at(atS);
  return { ...r, atMs };
}

/**
 * The PvP trinket's state at round second `atS`, for a reader that prints
 * either state: `ready`, `out` (with the seconds left, read as the `out`
 * claim), or `uncertain` when an unseen press leaves its return between the
 * two readings (`hiddenTrinketPressRemainingSeconds`) — such a reader prints
 * neither then (T368, codex -1c #1). null = no PvP trinket to press.
 *
 * With the action stack on it is the stack's answer: `uncertain` where it
 * does not know and an unknown is left out (`untold`: not even that is said), `out` without a number where it
 * has no date for the return.
 */
export function pvpTrinketStateAt(
  summary: Parameters<typeof pvpTrinketRemainingSecondsAt>[0],
  atS: number,
  opts: { renderGrid?: boolean } = {},
):
  | { state: "ready" }
  | { state: "out"; remainingS?: number }
  | { state: "uncertain"; untold?: true }
  | null {
  const ledger = ledgerTrinketStateAt(summary, atS, opts);
  if (ledger === null) return null;
  const r = medallionReading(
    summary,
    atS,
    ledger.state === "ready",
    opts.renderGrid === true,
  );
  if (!r) return ledger;
  if (r.said === "unknown")
    return untold(r) ? { state: "uncertain", untold: true } : ledger;
  if (r.said === "ready") return { state: "ready" };
  const remainingS =
    r.readyMs !== undefined && r.readyMs > r.atMs
      ? (r.readyMs - r.atMs) / 1000
      : ledger.state === "out"
        ? ledger.remainingS
        : undefined;
  return { state: "out", ...(remainingS !== undefined && { remainingS }) };
}

function ledgerTrinketStateAt(
  summary: Parameters<typeof pvpTrinketRemainingSecondsAt>[0],
  atS: number,
  opts: { renderGrid?: boolean },
):
  | { state: "ready" }
  | { state: "out"; remainingS: number }
  | { state: "uncertain" }
  | null {
  const out = pvpTrinketRemainingSecondsAt(summary, atS, {
    ...opts,
    hiddenClaim: "out",
  });
  if (out === null) return null;
  if (out > 0) return { state: "out", remainingS: out };
  const ready = pvpTrinketRemainingSecondsAt(summary, atS, {
    ...opts,
    hiddenClaim: "ready",
  });
  return ready !== null && ready <= 0
    ? { state: "ready" }
    : { state: "uncertain" };
}

/**
 * A press made unseen spends the trinket too (GH #159 family 5, pipeline
 * T368): the seconds it holds the trinket at `atS`, read for the claim the
 * caller makes. The press lies somewhere in [batch − lead, batch]
 * (`medallionHiddenPressLeadMs`). `out` (the trinket is spent): counted from
 * the batch instant (the latest it can have been; never floored: no line
 * renders it, codex -1b #3), back from the earliest (codex -1b #2). `ready`
 * (the trinket is up): counted from the earliest, back from the latest
 * (codex -1c #1: a press at 13.700 s fits a 13.745 s batch and holds the
 * trinket to 133.700 s). 0 = no hidden press holds it then.
 */
export function hiddenTrinketPressRemainingSeconds(
  summary: Pick<IPlayerCCTrinketSummary, "trinketCooldownSeconds"> &
    Partial<Pick<IPlayerCCTrinketSummary, "trinketHiddenPressTimes">>,
  atS: number,
  claim: "out" | "ready" = "out",
): number {
  const leadS = medallionHiddenPressLeadMs() / 1000;
  const cd = summary.trinketCooldownSeconds;
  // on the log's millisecond grid: the earliest press is a logged ms, not a
  // float difference (codex T368-1d #8: 5.001 − 1.1 = 3.9010000000000002)
  const earliest = (u: number) => onMsGrid(u - leadS);
  return trinketUseRemainingSeconds(
    (summary.trinketHiddenPressTimes ?? []).map((u) =>
      claim === "out"
        ? { atSeconds: u, readyAtSeconds: earliest(u) + cd }
        : { atSeconds: earliest(u), readyAtSeconds: u + cd },
    ),
    summary.trinketCooldownSeconds,
    atS,
    false,
  );
}

/**
 * The round second a category-1166 racial's shared lock holds the PvP trinket
 * until, at the raw instant `atS`; undefined when no racial press is locking it
 * then. The racial alone, not `pvpTrinketRemainingSecondsAt`: the KILL ATTEMPTS
 * label names a racial, and its tier reads the same raw instant (fact7 r6,
 * codex 03-1, measured on the 605 capture: 276 of 759 lines named a racial
 * nobody pressed, 250 of them a Medallion pressed at or after the opener on
 * its floored second, the rest the last fraction of a spent cooldown or an
 * Adaptation proc).
 */
export function racialTrinketLockUntilSeconds(
  summary: Pick<IPlayerCCTrinketSummary, "racialTrinketLocks">,
  atS: number,
): number | undefined {
  const until = racialLockReadyAtSeconds(summary, atS, false);
  return until > atS ? until : undefined;
}

function racialLockReadyAtSeconds(
  summary: Pick<IPlayerCCTrinketSummary, "racialTrinketLocks">,
  atS: number,
  renderGrid: boolean,
): number {
  return trinketLockReadyAt(summary.racialTrinketLocks ?? [], atS, (lock) => ({
    countFrom: renderGrid ? Math.floor(lock.atSeconds) : lock.atSeconds,
    readyAt: lock.atSeconds + lock.lockSeconds,
  }));
}

/**
 * B-tier B4a (user ruling 2026-10-06): the PvP trinket press whose own
 * cooldown is still running at round second `atS`, and what it removed —
 * the `last used m:ss on X` clause of a `trinket: ON CD` note. Read off the
 * predicates the note itself uses: `pvpTrinketRemainingSecondsAt` WITHOUT
 * the racial locks (a trinket locked only by a racial press was not "last
 * used"), and the break binder in CC, disarm, root, silence order.
 * The silence fallback uses the timeline's own end reading. `brokeSpellName` is
 * absent when the press removed nothing the log ties to it. null when no
 * press explains the cooldown.
 */
export function lastTrinketPressBefore(
  summary: Pick<
    IPlayerCCTrinketSummary,
    | "trinketUseTimes"
    | "trinketCooldownSeconds"
    | "ccInstances"
    | "disarmInstances"
  > &
    Partial<
      Pick<
        IPlayerCCTrinketSummary,
        "trinketType" | "trinketReadyAt" | "rootInstances"
      >
    >,
  atS: number,
  matchStartMs: number,
  silenceBrokenAt?: (atSeconds: number) => string | undefined,
): { atSeconds: number; brokeSpellName?: string } | null {
  // the logged presses only: an unseen press has no instant to name
  const ownRemaining = pvpTrinketRemainingSecondsAt(
    { ...summary, racialTrinketLocks: [], trinketHiddenPressTimes: [] },
    atS,
  );
  if (ownRemaining === null || !(ownRemaining > 0)) return null;
  const last = summary.trinketUseTimes
    .filter((t) => t <= atS)
    .sort((a, b) => b - a)[0];
  if (last === undefined) return null;
  const pressMs = matchStartMs + Math.round(last * 1000);
  const broke =
    findBrokenCC(summary.ccInstances, matchStartMs, pressMs) ??
    findBrokenDisarm(summary.disarmInstances, matchStartMs, pressMs) ??
    findBrokenRoot(summary.rootInstances, matchStartMs, pressMs);
  const brokeSpellName = broke?.spellName ?? silenceBrokenAt?.(last);
  return {
    atSeconds: last,
    ...(brokeSpellName ? { brokeSpellName } : {}),
  };
}

/** Does this instance of a summary's `ccInstances` print a `[CC ON TEAM]`
 *  line? Every instance does but one of no length at all (the instances are
 *  already the round's: `analyzePlayerCCAndTrinket` drops a CC applied at or
 *  after `roundEndMs`). The one test of the timeline's emitter and of the
 *  `ENEMY CC KIT` line's `(landed N×)` counts (FT R03), which promise one
 *  line each. */
export function rendersCcOnTeamLine(
  cc: Pick<ICCInstance, "durationSeconds">,
): boolean {
  return cc.durationSeconds !== 0;
}

/** Does this instance print under the `[CC ON TEAM]` TAG — a line of its
 *  own that is not a dispel-backlash silence's? That one prints as a
 *  `[SILENCE]` line (fact3 D30: Unstable Affliction's 196364), and a
 *  silence is no control a PvP trinket is "available" against: the
 *  `[DEATH]` trinket tag's two readings ask this (round 14 G1, 2c47e3d5
 *  2:07: a druid silenced by the backlash 2 s before the death read as a
 *  bare `(PvP Trinket available)`, with no `[CC ON TEAM]` line beside it —
 *  `checkDeathTrinketCcConsistency`). */
export function printsUnderCcOnTeamTag(
  cc: Pick<ICCInstance, "durationSeconds" | "spellId">,
): boolean {
  return (
    rendersCcOnTeamLine(cc) &&
    BACKLASH_AURA_CC_TYPE.get(cc.spellId) !== "silence"
  );
}

/** A dispel-backlash silence (the Unstable Affliction silence 196364): a
 *  `[SILENCE]`, not a control (fact3 D37). `ccSecondsInSpan` leaves it out of
 *  the controlled seconds, and the desktop stats table leaves it out of its CC
 *  column and list (T592, user ruling 12-09). */
export function isBacklashSilenceCc(spellId: string): boolean {
  return BACKLASH_AURA_CC_TYPE.get(spellId) === "silence";
}

/** How many seconds of [fromMs, toMs] a unit spent under a control, read
 *  off its own `ccInstances` (T371, GH #132 item 11) — the instances its
 *  `[CC ON TEAM]` lines print: paired per application and source, a REFRESH
 *  inside one run continues it, a run with no logged REMOVED ends at its
 *  official length, the round's end cuts it. Overlapping controls are one
 *  controlled stretch. A dispel-backlash silence is a `[SILENCE]`, not a
 *  control (fact3 D37), and is left out as the kit leaves it out; the burst
 *  windows' healer-CC share also leaves Sin and Punishment out (T392 —
 *  `enemyCDs.ts` filters with `isDispelBacklashAura`). The burst
 *  windows' healer-CC share (`enemyCDs.ts`) and the `[OFFENSIVE WINDOW]` CC
 *  seconds (`offensiveWindows.ts`) read this; each used to pair the auras
 *  itself. */
export function ccSecondsInSpan(
  ccInstances: ReadonlyArray<
    Pick<ICCInstance, "atSeconds" | "durationSeconds" | "spellId">
  >,
  roundStartMs: number,
  fromMs: number,
  toMs: number,
): number {
  const spans: { start: number; end: number }[] = [];
  for (const cc of ccInstances) {
    if (isBacklashSilenceCc(cc.spellId)) continue;
    const start = Math.max(roundStartMs + cc.atSeconds * 1000, fromMs);
    const end = Math.min(
      roundStartMs + (cc.atSeconds + cc.durationSeconds) * 1000,
      toMs,
    );
    if (end > start) spans.push({ start, end });
  }
  spans.sort((a, b) => a.start - b.start);
  let totalMs = 0;
  let cur: { start: number; end: number } | undefined;
  for (const sp of spans) {
    if (cur && sp.start <= cur.end) cur.end = Math.max(cur.end, sp.end);
    else {
      if (cur) totalMs += cur.end - cur.start;
      cur = { ...sp };
    }
  }
  if (cur) totalMs += cur.end - cur.start;
  return totalMs / 1000;
}

/** The whole seconds a `[CC ON TEAM]` line prints for this instance — its
 *  `| Ns`, or the "after Ns" of a trinket / racial / Tremor break. One
 *  rounding for the line and every predicate that reads it back. Triage
 *  cc-dr F-DU1: the one CC duration formatter — `[CC ON ENEMY]`, `[CONSEQ]`,
 *  the `[DMG SPIKE]` "enemy CC in window" list (it printed `(1.5s)` for a
 *  `2s` CC), `[DISARM]` and FORCED TRINKET read it too. */
export function renderedCcSeconds(
  cc: Pick<ICCInstance, "durationSeconds">,
): number {
  return Number(cc.durationSeconds.toFixed(0));
}

/** `renderedCcSeconds` as the text a line prints: `3s`, and `<1s` for a CC
 *  that rounds to zero (FT-T09: "0s" read as a control that did nothing at
 *  all — 1,649 such lines on the 605-file capture; `<1s` is what the [RES]
 *  `cc:` token already prints, `resLedgerPrune`). Every CC line's duration
 *  goes through here; the gates read both forms. The text is the render
 *  grid's `fmtWholeSeconds` — one `<1s` rule for every whole-second duration
 *  a line prints. */
export function renderedCcDuration(
  cc: Pick<ICCInstance, "durationSeconds">,
): string {
  return fmtWholeSeconds(renderedCcSeconds(cc));
}

/** The duration slot of a CC the round ended on (`stillOnAtRoundEnd`): the
 *  time printed is landing → round end, and the text says so. */
export const CC_STILL_ON_AT_ROUND_END = "still on them when the round ended";
export function renderedCcSpan(
  cc: Pick<ICCInstance, "durationSeconds" | "stillOnAtRoundEnd">,
): string {
  return cc.stillOnAtRoundEnd
    ? `${CC_STILL_ON_AT_ROUND_END}, ${renderedCcDuration(cc)} in`
    : renderedCcDuration(cc);
}

/** `renderedCcSpan` read back from a `[CC ON TEAM]` line's `| …` slot, in
 *  whole seconds (`<1s` = 0); undefined when the line carries none (a trinket
 *  / Tremor break prints its time in the note). The reader of the [RES] row
 *  prune (`resLedgerPrune`): its own pattern knew only `| Ns` and, on the
 *  first FT-T09 build, kept a row for every CC the round ended on. */
const CC_TEAM_LINE_SPAN_RE = new RegExp(
  String.raw`\|\s*(?:${CC_STILL_ON_AT_ROUND_END}, )?(<1|\d+(?:\.\d+)?)s\b`,
);
export function renderedCcSpanSeconds(lineText: string): number | undefined {
  const m = lineText.match(CC_TEAM_LINE_SPAN_RE)?.[1];
  return m === undefined ? undefined : m === "<1" ? 0 : Number(m);
}

/** A `[DEATH] … (PvP Trinket available)` line says whether a CC worth
 *  breaking was on the dying player (user ruling 2026-09-30, A28 / triage
 *  enemy-def F-E28): a `[CC ON TEAM]` instance on them whose rendered span
 *  overlaps [death − LOOKBACK, death] and whose rendered length is ≥ MIN.
 *  Silences and roots never render as `[CC ON TEAM]`, so they never count —
 *  a dispel-backlash silence included (`printsUnderCcOnTeamTag`).
 *  Read on the render grid (the line's m:ss start + its printed seconds) so
 *  `checkDeathTrinketCcConsistency` can re-parse it. */
export const DEATH_BREAKABLE_CC_LOOKBACK_S = 10;
export const DEATH_BREAKABLE_CC_MIN_S = 2;
/** The `[DEATH]` tag's "none" clause. It states the floor (ruling R184, GH
 *  #225 §D T45): a shorter control can have been on the unit, so a bare "no
 *  breakable CC" read as "nothing at all". The gate builds its pattern from
 *  the same text (`lookbackS` then a capture group). */
export function deathNoBreakableCcPhrase(
  minS: number = DEATH_BREAKABLE_CC_MIN_S,
  lookbackS: number | string = DEATH_BREAKABLE_CC_LOOKBACK_S,
): string {
  return `no breakable control of ${minS} s or longer in the last ${lookbackS} s`;
}

export function breakableCcBeforeDeath(
  summary: Pick<IPlayerCCTrinketSummary, "ccInstances">,
  deathAtSeconds: number,
): boolean {
  const deathS = Math.floor(deathAtSeconds);
  return summary.ccInstances.some((cc) => {
    if (!printsUnderCcOnTeamTag(cc)) return false;
    const n = renderedCcSeconds(cc);
    const startS = Math.floor(cc.atSeconds);
    return (
      n >= DEATH_BREAKABLE_CC_MIN_S &&
      startS <= deathS &&
      startS + n >= deathS - DEATH_BREAKABLE_CC_LOOKBACK_S
    );
  });
}

/** F20 D13 (user ruling 4, 2026-10-28: keep A28, wording only): a
 *  `[CC ON TEAM]` control on the dying player that the death cut short —
 *  its logged end is the holder's death (`ccLoggedEnd` → `death`, the line's
 *  `| ended at their death`) — too short on the grid for A28's
 *  `DEATH_BREAKABLE_CC_MIN_S`, inside the same lookback. The `[DEATH]` tag
 *  names it instead of claiming "no breakable CC" (1263fff6 2:35: a Psychic
 *  Scream landed 0.5 s before the death printed `| 1s`). The latest-landed
 *  one; `leadSeconds` = death − landing, one decimal. */
export const DEATH_CUT_CC_TAG_RE_SRC = String.raw`(.+?) landed (\d+\.\d) s before the death`;
export function deathCutCcBeforeDeath(
  summary: Pick<IPlayerCCTrinketSummary, "ccInstances">,
  holder: ICombatUnit,
  matchStartMs: number,
  deathAtSeconds: number,
): { spellName: string; leadSeconds: string } | undefined {
  const deathS = Math.floor(deathAtSeconds);
  const cut = summary.ccInstances
    .filter((cc) => {
      if (!printsUnderCcOnTeamTag(cc)) return false;
      const n = renderedCcSeconds(cc);
      const startS = Math.floor(cc.atSeconds);
      return (
        n < DEATH_BREAKABLE_CC_MIN_S &&
        startS <= deathS &&
        startS + n >= deathS - DEATH_BREAKABLE_CC_LOOKBACK_S &&
        ccLoggedEnd(holder, cc, matchStartMs)?.kind === "death"
      );
    })
    .sort((a, b) => b.atSeconds - a.atSeconds)[0];
  return cut
    ? {
        spellName: cut.spellName,
        leadSeconds: Math.max(0, deathAtSeconds - cut.atSeconds).toFixed(1),
      }
    : undefined;
}

// ---------------------------------------------------------------------------
// Main analysis
// ---------------------------------------------------------------------------

/** position F-D1: teleports after which the log keeps the caster at its
 * pre-teleport spot for a moment (Shadowstep: ~0.4 s, `probes/position/p7`).
 * Registered in `curatedIdRegistry.ts`. */
export const PRE_TELEPORT_POSITION_SPELL_IDS: ReadonlySet<string> = new Set([
  "36554", // Shadowstep
]);
/** position F-D1: how long after such a teleport a CC's caster distance is
 * suspect. */
const PRE_TELEPORT_STALE_MS = 500;
/** position F-L1: a targeted cast that succeeded on the CC's holder within
 * this window before the aura proves line of sight (`probes/position/p8`:
 * casts land 0–3 ms before the aura). */
export const LANDED_CAST_PROVES_LOS_MS = 1_500;
/**
 * Whether a targeted cast of a control succeeded on its holder inside
 * `LANDED_CAST_PROVES_LOS_MS` before the aura went on — the cast row may
 * carry another id than the aura it applies (Fear: cast 5782, aura 118699),
 * so the cast's own cast→effect family is asked (`castAndEffectIds`; user
 * ruling R70). Shared with the tag's gate (`scan5/t172`).
 */
export function landedCastProvesLos(
  casterCasts: readonly ICombatUnit["spellCastEvents"][number][],
  auraSpellId: string,
  holderId: string,
  applyMs: number,
): boolean {
  return casterCasts.some(
    (e) =>
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!e.spellId &&
      e.destUnitId === holderId &&
      e.timestamp <= applyMs &&
      e.timestamp >= applyMs - LANDED_CAST_PROVES_LOS_MS &&
      (e.spellId === auraSpellId ||
        castAndEffectIds(e.spellId).has(auraSpellId)),
  );
}

/**
 * The name a kick's source goes by on a menu row (pipeline T116): a player
 * is its own name; a summon — a Felhunter's Spell Lock — is named through
 * its owner, `<owner>'s <kind>` (`summonKindWord`), the label
 * `nearestKickerName` gives the same unit. A summon whose owner is not one
 * of the enemy players keeps the log's name.
 */
export function kickSourceLabel(
  srcUnitId: string,
  srcUnitName: string,
  enemies: readonly Pick<ICombatUnit, "id" | "name">[],
  units: readonly ICombatUnit[],
): string {
  if (enemies.some((e) => e.id === srcUnitId)) return srcUnitName;
  const unit = units.find((u) => u.id === srcUnitId);
  const owner = unit && enemies.find((e) => e.id === unit.ownerId);
  return owner && unit ? summonNameThroughOwner(owner, unit) : srcUnitName;
}

/** Preserve the roster name. A localized non-player label is meaningful
 * in the English prompt only through its logged owner. */
export function promptUnitName(
  unit: ICombatUnit,
  units: Readonly<Record<string, ICombatUnit>>,
  fallback: string,
): string {
  if (unit.info || !CJK_LEAK.test(unit.name)) return unit.name;
  const owner = unit.ownerId ? units[unit.ownerId] : undefined;
  return owner?.info ? summonNameThroughOwner(owner, unit) : fallback;
}

/**
 * A summon named through its owner — `<owner>'s <kind>` (`summonKindWord`):
 * a pet's own name is client-localized and in no roster (`checkCjkLeak`).
 * One format for `kickSourceLabel` and `nearestKickerName` (pipeline T116).
 */
export function summonNameThroughOwner(
  owner: Pick<ICombatUnit, "name">,
  unit: ICombatUnit,
): string {
  return `${owner.name}'s ${summonKindWord(unit.id, { unit })}`;
}

/**
 * How far (yards) either unit of a control landing may stand from the
 * position sample its read takes across a long span of the log
 * (`longSpanSampleOffsetMs`), at `RUN_SPEED_YD_S` or the faster pace the log
 * shows it moving into that sample (`longSpanSampleSpeedYdS`; codex
 * 85-tk-L3-T280-1e #1, 285aa6d2 r2 1:42: a holder on Divine Steed): the caster for the whole
 * time to its sample; the holder for the time to a sample before the landing,
 * and for one after it only past the control's end — unless the control moves
 * its holder (`auraHoldsInPlace` false: a fear, a confuse), then for all of
 * it. 0 where neither read is across a long span. A `[CC ON TEAM]` distance
 * beyond the control's reach is not printed where this exceeds
 * `RANGE_HITBOX_SLACK_YD`: the sample cannot place the unit within the slack
 * (T280, 12.1.5 audit 16-6cc00636 D2: a stealthed rogue's Sap read on its
 * sample 1.2 s after the landing, 19.7 yd away — interpolated, 33.7). Codex
 * 85-tk-L3-T280-1 .. -1d, real landings: kept — the caster sampled 11–94 ms
 * from the landing (3435d009 r1 1:38 Hammer of Justice, 9bd4c01f r1 2:23
 * Cyclone), the holder 150–254 ms before it (169ee83b r1 1:45 Cyclone) or
 * through its stun (176ed919 r1 0:31); withheld — the caster 1.2–1.3 s away
 * (6cc00636, f0882be6 r1 0:04 Sap 41.6 yd), the holder 824 ms before a
 * Blinding Sleet with a Death Grip between (51acab47 r1 1:30), 1.4 s before a
 * Blinding Light (51acab47 r4 0:27), after a Sleep Walk walked it (be27ee5f
 * r9 0:08, 1f8d1620 r5 0:29).
 */
export function ccLongSpanDriftYd(
  caster: ICombatUnit,
  holder: ICombatUnit,
  spellId: string,
  applyMs: number,
  removeMs: number,
): number {
  const pace = (u: ICombatUnit) =>
    Math.max(RUN_SPEED_YD_S, longSpanSampleSpeedYdS(u, applyMs));
  const casterMs = Math.abs(longSpanSampleOffsetMs(caster, applyMs));
  const off = longSpanSampleOffsetMs(holder, applyMs);
  const holderMs =
    off <= 0
      ? -off
      : auraHoldsInPlace(spellId)
        ? Math.max(0, applyMs + off - removeMs)
        : off;
  return Math.max(
    (pace(caster) * casterMs) / 1000,
    (pace(holder) * holderMs) / 1000,
  );
}

export function analyzePlayerCCAndTrinket(
  player: ICombatUnit,
  enemies: ICombatUnit[],
  combat: {
    startTime: number;
    endTime: number;
    startInfo: { zoneId: string; bracket?: string };
    // the round's units, for `roundEndMs` (a Solo Shuffle round ends at its
    // first player death); absent = the round ends at `endTime`
    units?: Record<string, unknown> | ReadonlyArray<unknown>;
  },
  // 2026-07-18 baseline investigation: CC from enemy pets (Intimidation,
  // Seduction, …) used to be silently dropped by the "src ∈ enemy players"
  // filter (Intimidation missing in 54/176 matches) — leaving [CC ON TEAM],
  // trinket windows and DR chains all blind downstream. The caller passes enemy
  // pet units in to complete the src set.
  enemyPets: ICombatUnit[] = [],
  /** the recorder's SPELL_CAST_FAILED rows (`RawStreams.castFailed`), when
   * the caller has them: the cast-time median reads the player's own, as
   * the cancel ledger does (codex R6C-02 #2: without them a bar stopped at
   * 41.56 s paired with a SUCCESS at 44.32 s and the median read 1.032 s
   * for 1.013 s) */
  castFailed?: readonly CastFailedEvent[],
): IPlayerCCTrinketSummary {
  // T81: the report, the candidate menu, the prompt context and every
  // deep-dive pack ask for the same unit's summary (eight call sites on one
  // match); one per round object and argument identity. Shared: read-only.
  return roundValue(
    combat,
    `ccTrinket|${identityToken(player)}|${unitTokens(enemies)}|${unitTokens(enemyPets)}|${identityToken(castFailed)}`,
    mixFingerprintString(
      mixFingerprintString(
        mixFingerprint(
          roundFingerprint(combat, [player], enemies, enemyPets),
          castFailed?.length ?? -1,
        ),
        combat.startInfo?.zoneId,
      ),
      combat.startInfo?.bracket,
    ),
    () =>
      analyzePlayerCCAndTrinketUncached(
        player,
        enemies,
        combat,
        enemyPets,
        castFailed,
      ),
  );
}

function analyzePlayerCCAndTrinketUncached(
  player: ICombatUnit,
  enemies: ICombatUnit[],
  combat: {
    startTime: number;
    endTime: number;
    startInfo: { zoneId: string; bracket?: string };
    // the round's units, for `roundEndMs` (a Solo Shuffle round ends at its
    // first player death); absent = the round ends at `endTime`
    units?: Record<string, unknown> | ReadonlyArray<unknown>;
  },
  // 2026-07-18 baseline investigation: CC from enemy pets (Intimidation,
  // Seduction, …) used to be silently dropped by the "src ∈ enemy players"
  // filter (Intimidation missing in 54/176 matches) — leaving [CC ON TEAM],
  // trinket windows and DR chains all blind downstream. The caller passes enemy
  // pet units in to complete the src set.
  enemyPets: ICombatUnit[] = [],
  /** the recorder's SPELL_CAST_FAILED rows (`RawStreams.castFailed`), when
   * the caller has them: the cast-time median reads the player's own, as
   * the cancel ledger does (codex R6C-02 #2: without them a bar stopped at
   * 41.56 s paired with a SUCCESS at 44.32 s and the median read 1.032 s
   * for 1.013 s) */
  castFailed?: readonly CastFailedEvent[],
): IPlayerCCTrinketSummary {
  const enemyIds = new Set([...enemies, ...enemyPets].map((u) => u.id));
  const matchStartMs = combat.startTime;
  // the round as the shared cooldown model reads it (a kicker's interrupt,
  // GH #159 family 3, pipeline T366)
  const roundCombat = combat as unknown as AtomicArenaCombat;

  const trinketType = detectTrinketType(player);
  const isHealer = isHealerSpec(player.spec);
  const trinketCooldownSeconds = isHealer
    ? HEALER_TRINKET_CD_S
    : DPS_TRINKET_CD_S;

  const roundEnd = roundEndMs(combat);
  const trinketUses = getTrinketUses(
    player,
    trinketType,
    matchStartMs,
    roundEnd,
  );
  const trinketCastTimestamps = trinketUses.map((u) => u.atMs);
  const trinketHiddenPressTimesS =
    trinketType === "Relentless" || trinketType === "None"
      ? []
      : medallionHiddenPressMs(player, matchStartMs, roundEnd).map(
          (ms) => (ms - matchStartMs) / 1000,
        );

  // Build a map of CC apply → remove timestamps for this player from enemies
  // spellId → list of { applyMs, removeMs }
  const ccWindows: Array<{
    spellId: string;
    spellName: string;
    srcName: string;
    srcUnitId: string;
    applyMs: number;
    removeMs: number;
    /** what sat on the player as this application landed
     * (`ccLandingStateAt`): an Oppressing Roar runs it 30 % longer (FT-T07),
     * a Prismatic Barrier a Magic one 15 % shorter (GH #126) */
    landing: ICcLandingState;
    /** the order of the row that opened it on the holder's aura stream:
     * landings on one ms keep the log's order (F20 wide residual — a Maim
     * and a Cheap Shot on 2d4d9d9d r3 49.009, closed in removal order,
     * read the Cheap Shot first and swapped their DR) */
    applySeq: number;
    /** closed here with no REMOVED in the log */
    noRemoved?: true;
    /** closed by its source's recast REFRESH: the game did not decide its
     * length (codex 20-F25b-02 #1) */
    cutByRefresh?: true;
    /** REFRESH rows of this aura from its source that did not start a new
     * window (F06c, `ICCInstance.refreshedAtSeconds`) */
    refreshesMs?: number[];
  }> = [];

  const pendingCC = new Map<
    string,
    {
      applyMs: number;
      spellName: string;
      srcName: string;
      srcUnitId: string;
      landing: ICcLandingState;
      applySeq: number;
      refreshesMs?: number[];
    }
  >();

  const pendingRoot = new Map<
    string,
    { applyMs: number; spellName: string; srcId: string; srcName: string }
  >();
  // F-K6d's "could the owner move" reads the shared root predicate, not the
  // `rootWindows` below (this file's own id list, for [ROOT] instances)
  const ownerRootIntervals = rootIntervalsOf(player, combat);
  const rootWindows: Array<{
    spellId: string;
    spellName: string;
    srcId: string;
    srcName: string;
    applyMs: number;
    removeMs: number;
    /** no REMOVED in the log: `removeMs` is the estimate */
    noRemoved?: true;
  }> = [];

  const pendingDisarm = new Map<
    string,
    { applyMs: number; spellName: string; srcId: string; srcName: string }
  >();
  const disarmWindows: Array<{
    spellId: string;
    spellName: string;
    srcId: string;
    srcName: string;
    applyMs: number;
    removeMs: number;
    /** no REMOVED in the log: `removeMs` is the estimate */
    noRemoved?: true;
  }> = [];

  // cc-dr F-RF1: did the aura's source (or a pet's owner) cast this CC again
  // after the open window began (`ccRecastBetween`, the shared reading)? The
  // cast that opened the window does not count: one Bull Rush logs APPLIED
  // then a REFRESH a moment later (06bb9860), which is one CC.
  const castersById = new Map(
    [player, ...enemies, ...enemyPets].map((u) => [u.id, u]),
  );
  const castBackedRefresh = (
    srcId: string,
    auraSpellId: string,
    atMs: number,
    openedAtMs: number,
  ): boolean => {
    const src = castersById.get(srcId);
    const owner = src?.ownerId ? castersById.get(src.ownerId) : undefined;
    return ccRecastBetween(
      [src, owner],
      auraSpellId,
      player.id,
      openedAtMs,
      atMs,
    );
  };
  // Close a CC still pending — at the CC's full duration for that caster when
  // it is known, never later than the match end. Closing at combat.endTime
  // alone rendered a pre-gate Sap with no REMOVED event as "(276s)" (the GH
  // #77 CC USE gate caught it, 2026-09-24); buildAuraIntervals already caps
  // its missing-REMOVED intervals by duration the same way.
  const fullSFor = (spellId: string, srcUnitId: string) =>
    ccFullDurationForCaster(
      spellId,
      [...enemies, ...enemyPets].find((u) => u.id === srcUnitId),
    );
  const pendingEnd = (spellId: string, srcUnitId: string, applyMs: number) => {
    const full = fullSFor(spellId, srcUnitId);
    return full === undefined
      ? combat.endTime
      : Math.min(combat.endTime, applyMs + full * 1000);
  };

  // REMOVED→APPLIED re-broadcasts are one aura (d78f: a second CC); a BROKEN
  // line its aura's own REMOVED follows is not the end (FT-T08: Frost Nova,
  // Ice Nova and Freeze log one per damaging hit and stay on ~0.5 s longer)
  const notTheEnd = supersededAuraBreaks(player.auraEvents);
  // … unless its source recast it: an expiry and a recast in one or two ms
  // are two controls, as a cast-backed REFRESH is (ruling A51; fact1215
  // 112-1 0:54: Cheap Shot 07.118 → 11.131, recast landing 11.132 and taken
  // by the Medallion at 12.015 — one merged window read the recast as run
  // its course)
  const recastAt = ccRecastSplitsResend(player.id, player.auraEvents, (id) =>
    castersById.get(id),
  );
  let auraSeq = 0;
  for (const aura of dropAuraRebroadcasts(player.auraEvents, recastAt)) {
    const seq = auraSeq++;
    const spellId = aura.spellId;
    if (!spellId) continue;
    if (notTheEnd.has(aura)) continue;
    const isRemovalEvent =
      aura.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
      aura.logLine.event === LogEvent.SPELL_AURA_BROKEN ||
      aura.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL;
    // The caster filter applies to apply/refresh only: removals (especially
    // BROKEN, whose src is the breaker) must NOT be dropped by src — a broken CC
    // that never closes inflates its duration all the way to match end (fixed
    // 2026-08-02; the pairing semantics live in the single source
    // matchPendingCcKey).
    // cc-dr F-SR1 (ruling A52 = A): a CC whose source is the holder itself
    // was reflected back onto it (Diffuse Magic, Reverse Magic, Spell
    // Reflection) and is a CC on it. Friendly holders only: the enemy side's
    // reflected CC already has its `[REFLECTED]` line, and `[CC ON ENEMY]`
    // would name the enemy as its own source. Roots keep their self-root
    // guard (`rootIntervalsOf`), so the exception is the CC set alone —
    // a DEBUFF (`isDrHistorySource`; F20 residual: the Demon Hunter's own
    // Illidan's Grasp BUFF read as a Grasp reflected back onto it).
    const reflectedOntoHolder =
      !isRemovalEvent &&
      aura.srcUnitId === player.id &&
      player.reaction === CombatUnitReaction.Friendly &&
      isDrHistorySource(player.id, aura.srcUnitId, spellId, aura.auraType);
    // fact2 (2026-10-20): a dispel backlash (`BACKLASH_AURA_CC_TYPE`: Sin
    // and Punishment's horror) is logged with the dispelled DoT's caster as
    // its source — a TEAMMATE when the DoT was a teammate's (e49b7c3b 1:28:
    // the healer horrified 3.0 s by its own Shadow Priest's, four presses
    // refused "while horrified", and no [CC ON TEAM] line). On a friendly
    // holder it is a CC on it whoever the row names.
    const backlashOntoFriend =
      !isRemovalEvent &&
      player.reaction === CombatUnitReaction.Friendly &&
      BACKLASH_AURA_CC_TYPE.has(spellId);
    // F16 retest (2026-10-21, idx 21): a control the holder's OWN teammate
    // put on it while it was charmed (Mind Controlled — hostile to its team
    // for the span) is a control on it: 0d08dd90 r3 0:17, the mage under our
    // Mind Control took its warlock's Mortal Coil and trinketed out of it at
    // 0:18.842 — the [ENEMY TRINKET] line said no `out of`.
    const controlOnCharmedHolder =
      !isRemovalEvent &&
      aura.srcUnitId !== player.id &&
      !enemyIds.has(aura.srcUnitId) &&
      ccSpellIds.has(spellId) &&
      charmedAt(player, aura.timestamp);
    if (
      !isRemovalEvent &&
      !enemyIds.has(aura.srcUnitId) &&
      !reflectedOntoHolder &&
      !backlashOntoFriend &&
      !controlOnCharmedHolder
    )
      continue;

    if (
      !reflectedOntoHolder &&
      (rootSpellIds.has(spellId) || disarmSpellIds.has(spellId))
    ) {
      const isRoot = rootSpellIds.has(spellId);
      const pending = isRoot ? pendingRoot : pendingDisarm;
      const windows = isRoot ? rootWindows : disarmWindows;
      const key = `${spellId}:${aura.srcUnitId}`;
      const event = aura.logLine.event;

      // work order 2026-10-14d #1: an APPLIED while the same source's
      // application is still open is that application
      // (`reAppliedIsSameApplication`) unless recast or past its length
      const open =
        event === LogEvent.SPELL_AURA_APPLIED ? pending.get(key) : undefined;
      const recast =
        open !== undefined &&
        castBackedRefresh(
          aura.srcUnitId,
          spellId,
          aura.timestamp,
          open.applyMs,
        );
      if (
        open !== undefined &&
        reAppliedIsSameApplication(
          open.applyMs,
          aura.timestamp,
          fullSFor(spellId, aura.srcUnitId),
          recast,
        )
      ) {
        // the open application continues
      } else if (event === LogEvent.SPELL_AURA_APPLIED) {
        if (open !== undefined)
          windows.push({
            spellId,
            spellName: open.spellName,
            srcId: open.srcId,
            srcName: open.srcName,
            applyMs: open.applyMs,
            // no REMOVED was logged for it: never past its official length
            removeMs: Math.min(
              aura.timestamp,
              pendingEnd(spellId, open.srcId, open.applyMs),
            ),
          });
        pending.set(key, {
          applyMs: aura.timestamp,
          spellName: getEnglishSpellName(spellId, aura.spellName),
          srcId: aura.srcUnitId,
          srcName: aura.srcUnitName,
        });
      } else if (isRemovalEvent) {
        const matchKey = matchPendingCcKey(pending, spellId, key);
        const p = matchKey ? pending.get(matchKey) : undefined;
        if (p && matchKey) {
          windows.push({
            spellId,
            spellName: p.spellName,
            srcId: p.srcId,
            srcName: p.srcName,
            applyMs: p.applyMs,
            removeMs: aura.timestamp,
          });
          pending.delete(matchKey);
        }
      }
    }

    // Backlash auras from the one table (GH #103: the old hardcoded "34914" was
    // the Vampiric Touch DoT itself, so every VT tick-refresh became a CC).
    const isBacklashPossible = BACKLASH_AURA_CC_TYPE.has(spellId);
    if (!ccSpellIds.has(spellId) && !isBacklashPossible) continue;

    // FIX 2: key by spellId+caster so re-applications from the same caster don't
    // overwrite the pending entry before the first removal fires.
    const ccKey = `${spellId}:${aura.srcUnitId}`;
    const event = aura.logLine.event;
    const openCc =
      event === LogEvent.SPELL_AURA_APPLIED ? pendingCC.get(ccKey) : undefined;
    const recastCc =
      openCc !== undefined &&
      castBackedRefresh(
        aura.srcUnitId,
        spellId,
        aura.timestamp,
        openCc.applyMs,
      );
    if (
      openCc !== undefined &&
      reAppliedIsSameApplication(
        openCc.applyMs,
        aura.timestamp,
        fullSFor(spellId, aura.srcUnitId),
        recastCc,
      )
    ) {
      // work order 2026-10-14d #1: the game re-sent the aura (Mass
      // Invisibility, a flag change on the holder) — the open application
      // goes on, its start stays
      continue;
    }
    if (event === LogEvent.SPELL_AURA_APPLIED) {
      if (openCc !== undefined)
        // recast: a new CC from the re-application (F-RF1's reading); past
        // its official length: the first one's REMOVED was never logged —
        // either way the open one closes
        ccWindows.push({
          spellId,
          spellName: openCc.spellName,
          srcName: openCc.srcName,
          srcUnitId: openCc.srcUnitId,
          applyMs: openCc.applyMs,
          // no REMOVED was logged for it: never past its official length,
          // recast or not (the 605 preview: a Scatter Shot whose removal
          // Mass Invisibility swallowed ran 77 s to the next cast)
          removeMs: Math.min(
            aura.timestamp,
            pendingEnd(spellId, openCc.srcUnitId, openCc.applyMs),
          ),
          landing: openCc.landing,
          applySeq: openCc.applySeq,
          noRemoved: true,
          ...(openCc.refreshesMs ? { refreshesMs: openCc.refreshesMs } : {}),
        });
      pendingCC.set(ccKey, {
        applyMs: aura.timestamp,
        spellName: getEnglishSpellName(spellId, aura.spellName),
        srcName: aura.srcUnitName,
        srcUnitId: aura.srcUnitId,
        landing: ccLandingStateAt(player, aura),
        applySeq: seq,
      });
    } else if (isRemovalEvent) {
      const matchKey = matchPendingCcKey(pendingCC, spellId, ccKey);
      const pending = matchKey ? pendingCC.get(matchKey) : undefined;
      if (pending && matchKey) {
        ccWindows.push({
          spellId,
          spellName: pending.spellName,
          srcName: pending.srcName,
          srcUnitId: pending.srcUnitId,
          applyMs: pending.applyMs,
          removeMs: aura.timestamp,
          landing: pending.landing,
          applySeq: pending.applySeq,
          ...(pending.refreshesMs ? { refreshesMs: pending.refreshesMs } : {}),
        });
        pendingCC.delete(matchKey);
      }
    } else if (
      event === LogEvent.SPELL_AURA_REFRESH &&
      ccSpellIds.has(spellId) &&
      pendingCC.has(ccKey) &&
      !castBackedRefresh(
        aura.srcUnitId,
        spellId,
        aura.timestamp,
        pendingCC.get(ccKey)!.applyMs,
      )
    ) {
      // F06c: a REFRESH from the window's own source (the key is spell +
      // source) with no cast of its id behind it stays inside the window,
      // as before — and is remembered, so the line can say the control was
      // refreshed there. No window is cut and no DR level moves.
      const pending = pendingCC.get(ccKey)!;
      (pending.refreshesMs ??= []).push(aura.timestamp);
    } else if (
      event === LogEvent.SPELL_AURA_REFRESH &&
      ccSpellIds.has(spellId) &&
      pendingCC.has(ccKey)
    ) {
      // Triage 2026-09-29 cc-dr F-RF1 (ruling A51 = A): a REFRESH its source
      // cast for is a new CC — close the window at the refresh and open the
      // next one, as the outgoing chain does (`analyzeOutgoingCCChains`), so
      // the second cast renders with its own DR (5677ba13: one 9 s
      // Polymorph line → 6 s Full + 3 s 50 %). A refresh with no cast behind
      // it (a periodic re-broadcast) stays inside the window.
      const pending = pendingCC.get(ccKey)!;
      ccWindows.push({
        spellId,
        spellName: pending.spellName,
        srcName: pending.srcName,
        srcUnitId: pending.srcUnitId,
        applyMs: pending.applyMs,
        removeMs: aura.timestamp,
        landing: pending.landing,
        applySeq: pending.applySeq,
        cutByRefresh: true,
      });
      pendingCC.set(ccKey, {
        applyMs: aura.timestamp,
        spellName: getEnglishSpellName(spellId, aura.spellName),
        srcName: aura.srcUnitName,
        srcUnitId: aura.srcUnitId,
        // the re-cast is a new application: the Roar and barrier are read again
        landing: ccLandingStateAt(player, aura),
        applySeq: seq,
      });
    }
  }

  // Close any CCs still pending at match end (`pendingEnd`, above).
  Array.from(pendingCC.entries()).forEach(([ccKey, pending]) => {
    const [pendingSpellId] = ccKey.split(":");
    ccWindows.push({
      spellId: pendingSpellId,
      spellName: pending.spellName,
      srcName: pending.srcName,
      srcUnitId: pending.srcUnitId,
      applyMs: pending.applyMs,
      removeMs: pendingEnd(pendingSpellId, pending.srcUnitId, pending.applyMs),
      landing: pending.landing,
      applySeq: pending.applySeq,
      noRemoved: true,
      ...(pending.refreshesMs ? { refreshesMs: pending.refreshesMs } : {}),
    });
  });

  for (const [key, p] of pendingRoot) {
    const [pendingSpellId] = key.split(":");
    rootWindows.push({
      spellId: pendingSpellId,
      spellName: p.spellName,
      srcId: p.srcId,
      srcName: p.srcName,
      applyMs: p.applyMs,
      removeMs: pendingEnd(pendingSpellId, p.srcId, p.applyMs),
      noRemoved: true,
    });
  }
  for (const [key, p] of pendingDisarm) {
    const [pendingSpellId] = key.split(":");
    disarmWindows.push({
      spellId: pendingSpellId,
      spellName: p.spellName,
      srcId: p.srcId,
      srcName: p.srcName,
      applyMs: p.applyMs,
      removeMs: pendingEnd(pendingSpellId, p.srcId, p.applyMs),
      noRemoved: true,
    });
  }

  // Resolve source spec from enemies list
  const enemySpecMap = new Map(
    enemies.map((u) => [u.id, specToString(u.spec)]),
  );
  const enemyUnitMap = new Map(enemies.map((u) => [u.id, u]));
  const zoneId = combat.startInfo.zoneId;

  // Build ICCInstance list (without drInfo — computed after sort)
  // (GH #103: the old `spellId === "34914" && duration <= 4 s` filter lived
  // here on the belief that the VT backlash horror carried the DoT's id; it is
  // 87204, and the ≤4 s window was exactly the DoT's refresh gap — every VT
  // re-application on a teammate became a 0 s CC. 34914 no longer enters.)
  //
  // Triage 2026-09-29 cc-dr F-CI1: a window ends at the round end
  // (`roundEndMs`, the one round end shared with missed-cleanse F-C3 and
  // healing gaps F-HG1). A removal logged after it — the next Solo Shuffle
  // round's prep, the scoreboard — printed the CC at its full length (ba8c0510
  // Polymorph: 0.6 s in the round read "6s"). A CC applied at or after the
  // round end is not in the round and is dropped before the clip (clip-only
  // rendered fd45b5d0's Scatter Shot as "-0s"); a dropped instance also
  // leaves the DR history, which only later CCs (post-round too) read.
  // FT-T09: a window the round end cut — or one the log never closed, still
  // short of its full length when the round ended — is marked, so its line
  // says the round ended on it instead of printing the cut as its duration.
  const filteredCCWindows: Array<
    (typeof ccWindows)[number] & { stillOnAtRoundEnd?: true }
  > = ccWindows
    .filter((w) => w.applyMs < roundEnd)
    .map((w) =>
      stillOnAtRoundEnd(w.removeMs, w.noRemoved, roundEnd)
        ? { ...w, removeMs: roundEnd, stillOnAtRoundEnd: true as const }
        : w,
    )
    // landing order, ties in the log's row order (`applySeq`): every walk
    // below sorts by `applyMs` alone, stably, and so keeps it
    .sort((a, b) => a.applyMs - b.applyMs || a.applySeq - b.applySeq);

  // B111: bind each trinket cast to the SINGLE CC it actually broke, instead of tagging
  // every CC that landed within 5s of the cast. An active PvP trinket (Gladiator's Medallion
  // / Adaptation) removes loss-of-control, so it can only break a CC that was still ACTIVE at
  // the cast instant (applyMs ≤ castTs ≤ removeMs). The old window mis-tagged CCs that had
  // already expired before the trinket press, so the coach blamed a trivial / DR'd-to-0 CC
  // rather than the real one. When several CCs are active at once, credit the one with the
  // most official time left (F-E15, see bindBreakToWindow).
  // The length each window was going to run: official full duration for its
  // caster — × 1.3 when Oppressing Roar was on the player as it landed
  // (`ccFullDurationForApplication`, FT-T07) — × its DR level's share. The DR
  // levels come from the same `computeIncomingDR` walk, over the same
  // chronological order, that annotates the instances below.
  // fact4 D7: an enemy's own control reflected back onto it is no
  // `[CC ON ENEMY]` instance (it would name the enemy as its source) but is
  // DR history on it — the outgoing chains' walk reads it the same way, and
  // so do both walks here: the expected-length one below (the duration cap,
  // the trinket binder — codex 20-F17-08 #1, 2742ff5d 62.3 s: Sleep Walk at
  // 50 % logged 3.0 s, expected 6) and the annotation.
  // fact6 F20: every control that is DR history on the player
  // (`buildCcCategoryHistory`, `isDrHistorySource` — one source test) and is
  // none of its windows joins as history only: the reflected one on either
  // side, any other source no window admits, and the application a REFRESH
  // inside a window began (`ccRefreshIsNewApplication`: the window keeps one
  // line across it, the DR walk counts it — F20 dr). A history entry is a
  // window when that spell from that source overlaps it and did not start
  // at one of its refreshes. The application the window opened with is the
  // window even when a REFRESH on its own ms closed it at zero length (a
  // press that double-applies — 2-1-19 r1 43.140 Bull Rush: APPLIED and
  // REFRESH on one ms read as two history entries before the window and
  // printed Immune); the one that REFRESH began counts after the window
  // (`afterLandingAtSameMs`), never before it.
  const rosterById = new Map(
    (Object.values(combat.units ?? {}) as ICombatUnit[]).map((u) => [u.id, u]),
  );
  const historyOnly: Array<{
    applyMs: number;
    removeMs: number;
    spellId: string;
    afterLandingAtSameMs?: true;
    reflectedOntoSelf?: true;
    /** its full length when it is DR evidence (the history's own gated
     * reading — codex 20-F25b-04: a reflected Hammer of Justice that ran
     * half its length in the band lost it here) */
    fullMs?: number;
  }> = [];
  {
    const drCats = new Set<string>();
    for (const a of player.auraEvents)
      if (a.spellId && ccSpellIds.has(a.spellId) && !hasNoDrFamily(a.spellId))
        drCats.add(getDRCategory(a.spellId));
    const opened = new Set<(typeof ccWindows)[number]>();
    for (const cat of drCats)
      for (const h of buildCcCategoryHistory(
        player,
        cat,
        matchStartMs,
        // the whole roster: the length predicate reads an ally's Blessing of
        // Sanctuary on the holder (codex 20-F25b-05 #1)
        rosterById,
        ccLengthIsDrEvidence,
        roundEnd,
      )
        .slice()
        .sort((x, y) => x.applyMs - y.applyMs || x.removeMs - y.removeMs)) {
        if (!ccSpellIds.has(h.spellId)) continue;
        let refreshStart = false;
        const own = ccWindows.find((w) => {
          if (w.spellId !== h.spellId || w.srcUnitId !== h.srcUnitId)
            return false;
          if (h.applyMs === w.applyMs && !opened.has(w)) return true;
          if ((w.refreshesMs ?? []).includes(h.applyMs)) {
            refreshStart = true;
            return false;
          }
          return w.applyMs < h.removeMs && h.applyMs < w.removeMs;
        });
        if (own) {
          if (h.applyMs === own.applyMs) opened.add(own);
          continue;
        }
        historyOnly.push({
          applyMs: h.applyMs,
          removeMs: Math.min(h.removeMs, combat.endTime),
          spellId: h.spellId,
          ...(refreshStart ? { afterLandingAtSameMs: true as const } : {}),
          ...(h.srcUnitId === player.id
            ? { reflectedOntoSelf: true as const }
            : {}),
          ...(h.fullMs !== undefined ? { fullMs: h.fullMs } : {}),
        });
      }
  }
  // fact10 D9: a window's full length on the player, read by the DR walk
  // inside DR_RESET_TICK_MS — none for one with no REMOVED, one the round's
  // end or a recast REFRESH cut, or one Oppressing Roar lengthened
  // the round's units: an ally's Blessing of Sanctuary that took a control
  // off (`ccLengthIsDrEvidence`), who throws a pet kick (below)
  const roundUnits = Object.values(combat.units ?? {}) as ICombatUnit[];
  const fullSecondsOfWindow = (
    w: (typeof filteredCCWindows)[number],
  ): number | undefined =>
    w.noRemoved ||
    w.stillOnAtRoundEnd ||
    w.cutByRefresh ||
    w.landing.roar ||
    !ccLengthIsDrEvidence(
      player,
      w,
      matchStartMs,
      castersById.get(w.srcUnitId),
      roundUnits,
    )
      ? undefined
      : ccFullDurationForCaster(w.spellId, castersById.get(w.srcUnitId));
  const observedFullSeconds = filteredCCWindows.map(fullSecondsOfWindow);
  const ccCasters = [...enemies, ...enemyPets];
  const applicationFullSeconds = filteredCCWindows.map((w) =>
    ccFullDurationForApplication(
      w.spellId,
      ccCasters.find((u) => u.id === w.srcUnitId),
      w.landing,
    ),
  );
  // fact3 D33 (5f4142ec r1 1:06): a window the log never closed ends at the
  // length it was going to run — its DR share included — not at the full
  // length (`pendingEnd`): a Leg Sweep at stun DR 50 % whose REMOVED Mass
  // Invisibility swallowed printed `(4s)` beside its own `[DR: Stun 50%]`;
  // the priest's re-listed auras 2.15 s later no longer held it. Settle each
  // estimate before contributing its end to DR history (codex 21-R12-a #1).
  const drLevels = computeIncomingDR(
    filteredCCWindows.map((w, i) => ({
      atSeconds: (w.applyMs - matchStartMs) / 1000,
      durationSeconds: (w.removeMs - w.applyMs) / 1000,
      spellId: w.spellId,
      fullSeconds: observedFullSeconds[i],
    })),
    matchStartMs,
    historyOnly,
    (i, level) => {
      const window = filteredCCWindows[i]!;
      const full = applicationFullSeconds[i];
      if (!window.noRemoved || full === undefined) return;
      const endMs = window.applyMs + drScaledDurationSeconds(full, level) * 1000;
      if (endMs >= window.removeMs) return;
      const settled = { ...window, removeMs: endMs };
      delete settled.stillOnAtRoundEnd;
      filteredCCWindows[i] = settled;
      return (endMs - window.applyMs) / 1000;
    },
  );
  const expectedDurationS = (idx: number): number | undefined => {
    const full = applicationFullSeconds[idx];
    return full === undefined
      ? undefined
      : drScaledDurationSeconds(full, drLevels[idx]?.level);
  };
  // WO3 Part 2 (r1014-173): a CHANNELLED control (Mind Control)
  // ends when its caster's channel is interrupted — that, not a break the
  // CC'd player pressed a few ms later, is what ended it (9c6ab747: Pummel
  // on the priest, Will of the Forsaken 9 ms after the removal read "ended
  // by their WotF"). Such a window takes no trinket or break credit.
  const endedByCasterStop = (w: {
    spellId: string;
    srcUnitId: string;
    removeMs: number;
  }) =>
    channelStoppedAtRemoval(
      [...enemies, ...enemyPets].find((u) => u.id === w.srcUnitId),
      w.spellId,
      w.removeMs,
    );
  const loggedEndOfIdx = filteredCCWindows.map((w) =>
    ccEndedByLoggedCause(player, w.spellId, w.applyMs, w.removeMs, w.srcUnitId),
  );
  const indexedCCWindows = filteredCCWindows
    .map((w, idx) => {
      const expected = expectedDurationS(idx);
      return {
        ...w,
        idx,
        endedByLoggedCause: loggedEndOfIdx[idx]!,
        ...(expected !== undefined
          ? { officialEndMs: w.applyMs + expected * 1000 }
          : {}),
      };
    })
    .filter((w) => !endedByCasterStop(w));
  const trinketBrokenWindowIdx = new Set<number>();
  for (const trinketTs of trinketCastTimestamps) {
    const bound = bindBreakToWindow(indexedCCWindows, trinketTs);
    if (bound !== undefined) trinketBrokenWindowIdx.add(bound.idx);
  }

  // Racial breaks (2026-08-12): the log has no race field, so ownership is
  // established purely by observing the cast — which is all this needs. Bound
  // through the same predicate as the trinket, so a CC the player actually
  // escaped can never be reported as "trinket in hand, sat in it".
  const racialBrokenWindow = new Map<number, string>();
  /** Casts that lock the PvP trinket through the shared category (sorted, so
   * pvpTrinketRemainingSecondsAt reads them with the trinket casts). */
  const racialLocks: Array<{ ts: number; lockMs: number }> = [];
  // F-E21 / ruling A′15: the break set is the racials plus the class
  // abilities that remove control, and a racial the game logs only as a buff
  // (Stoneform, Fireblood) is read from that buff — `breakAbilityPresses`.
  const breakPresses = breakAbilityPresses(player);
  const breakUseWindowIdx = new Map<number, number>(); // press index → CC idx
  // An Adaptation holder's trinket is no press the racial can lock: its
  // 283167 proc fires through it (fact6 F20 wide residual, 377a6252 r2: Will
  // to Survive at 0:16, the Adaptation proc at 0:36.9 while the 90 s lock
  // read "ON CD (83s left)"; 1,333 605 + wide files: 8 of 9 Will to Survive
  // → 283167 gaps are 3.0–50.6 s, though DB2 puts 283167 in the Medallion's
  // category 1182 — a triggered spell. The lock's evidence is Medallion
  // presses only.)
  const adaptationHolder =
    trinketType === "Adaptation" ||
    trinketUses.some((u) => u.kind === "adaptation");
  breakPresses.forEach((press, k) => {
    if (SHARED_CD_RACIAL_SPELL_IDS.has(press.spellId) && !adaptationHolder)
      racialLocks.push({
        ts: press.ts,
        lockMs: racialTrinketLockoutMs(press.spellId, isHealer),
      });
    // A break other than the trinket must END the CC at the press
    // (`castEndedCcWindow`, the predicate F-E20 reads for an immunity press:
    // at or after the landing, within PRESS_ENDED_CC_LAG_MS of the removal —
    // of 241 such presses on 101 of the 605 files, 235 sit within 10 ms and
    // the 6 at 10–50 ms are CCs that had just run out). For the trinket that
    // is only a preference (`bindBreakToWindow`): it is pressed for one
    // reason. These are pressed for others — Blink to move, Stoneform
    // to strip a DoT, Icebound Fortitude as a wall — and "active at the cast"
    // (250 ms of tolerance before the CC lands) then credits a press with a CC
    // that landed just AFTER it and ran its course. 101 of the 605 S2 files
    // (fix-KA/breakBindProbe.ts, 2026-10-01): 5 of 244 bound presses, each
    // 1–230 ms before the CC landed, and all 3 Stoneform rows among them —
    // the dwarf dispels Vampiric Touch / Unstable Affliction and the backlash
    // horror / silence lands on him: the press CAUSED the CC the line said it
    // broke.
    //
    // And the CC must be one this ability removes (`breakRemovesCc`: the CC's
    // mechanic is on the ability's DB2 mechanic-immunity aura). The 10 ms
    // above is a timing fact, not a mechanism: a fear that ran out with a
    // queued Blink firing 4 ms later would read "Blink broke this CC (cut
    // short — it had not expired)".
    const bound = bindBreakToWindow(
      indexedCCWindows.filter(
        (w) =>
          castEndedCcWindow(w, press.ts) &&
          breakRemovesCc(press.spellId, w.spellId) &&
          // and it was cut short: a CC that ran its full official length
          // (DR included) ended on its own, whatever was pressed after it
          // (codex review, 2026-10-03). Unknown length → no claim either way,
          // the CC stays eligible. 101 of the 605 S2 files
          // (fix-KA/breakNaturalProbe.ts): of 232 bound presses none had
          // reached its official end; 2 had under 200 ms left.
          // (the plain comparison, not `ranFullLength`: a window with no
          // REMOVED row whose inferred end reached its length is no break
          // either — codex 85-tk-CC-T169-1 #2)
          (w.officialEndMs === undefined || w.removeMs < w.officialEndMs),
      ),
      press.ts,
    );
    // The trinket wins the label when both were pressed on the same CC: the
    // trinket ledger's whole subject is the trinket.
    if (bound !== undefined && !trinketBrokenWindowIdx.has(bound.idx)) {
      breakUseWindowIdx.set(k, bound.idx);
      if (!racialBrokenWindow.has(bound.idx))
        racialBrokenWindow.set(
          bound.idx,
          ccBreakAbilityName(press.spellId) ?? press.spellId,
        );
    }
  });

  /** The trinket-equivalent racial this player has — proven by a press
   * anywhere in the round (a race has one). */
  const ownedTrinketRacialId = breakPresses.find((p) =>
    SHARED_CD_RACIAL_SPELL_IDS.has(p.spellId),
  )?.spellId;

  // Defensive: the remaining-time scan assumes ascending order, and
  // spellCastEvents' ordering is not part of ICombatUnit's contract.
  racialLocks.sort((a, b) => a.ts - b.ts);
  const trinketUseTimesS = trinketCastTimestamps.map(
    (ts) => (ts - matchStartMs) / 1000,
  );
  // F-C15: Adaptation's return read from its 336139 lockout interval
  const trinketReadyAtS = trinketUses.map((u) =>
    u.readyAtMs === undefined ? null : (u.readyAtMs - matchStartMs) / 1000,
  );
  const racialTrinketLocksS = racialLocks.map((l) => ({
    atSeconds: (l.ts - matchStartMs) / 1000,
    lockSeconds: l.lockMs / 1000,
  }));

  const ccInstances: ICCInstance[] =
    filteredCCWindows.map((w, idx) => {
      const damageTakenDuring = player.damageIn
        .filter(
          (d) =>
            enemyIds.has(d.srcUnitId) &&
            d.logLine.timestamp >= w.applyMs &&
            d.logLine.timestamp <= w.removeMs,
        )
        .reduce((sum, d) => sum + Math.abs(d.effectiveAmount), 0);

      let trinketState: ICCInstance["trinketState"];
      let trinketCDSecondsLeft: number | undefined;
      let trinketCDLeftIsUpperBound: boolean | undefined;
      let trinketUntold: boolean | undefined;
      const breakRacialName = racialBrokenWindow.get(idx);
      if (trinketBrokenWindowIdx.has(idx)) {
        trinketState = "used";
      } else if (breakRacialName) {
        // Checked before the Relentless branch: a racial break is a fact about
        // this CC, while "passive_trinket" only describes the equipped trinket.
        trinketState = "racial_break";
      } else if (trinketType === "Relentless" || trinketType === "None") {
        // no trinket to press: Relentless is passive, "None" has none
        trinketState = "passive_trinket";
      } else {
        const trinketView = {
          trinketType,
          trinketUseTimes: trinketUseTimesS,
          trinketReadyAt: trinketReadyAtS,
          trinketCooldownSeconds,
          racialTrinketLocks: racialTrinketLocksS,
          trinketHiddenPressTimes: trinketHiddenPressTimesS,
          ...heldBy(player, matchStartMs),
        };
        const atS = (w.applyMs - matchStartMs) / 1000;
        const st = pvpTrinketStateAt(trinketView, atS);
        if (st?.state === "out") {
          trinketState = "on_cooldown";
          if (st.remainingS !== undefined)
            trinketCDSecondsLeft = Math.ceil(st.remainingS);
          // an unseen press: its return lies between the two readings, and
          // when they print different seconds the line states the later one
          // as a bound (codex 80-PIPE-267-M8 #6)
          const latest = pvpTrinketRemainingSecondsAt(trinketView, atS, {
            hiddenClaim: "ready",
          });
          if (
            latest !== null &&
            trinketCDSecondsLeft !== undefined &&
            Math.ceil(latest) > trinketCDSecondsLeft
          ) {
            trinketCDSecondsLeft = Math.ceil(latest);
            trinketCDLeftIsUpperBound = true;
          }
        } else if (
          st?.state === "uncertain" ||
          hiddenTrinketPressMayFallIn(
            { trinketHiddenPressTimes: trinketHiddenPressTimesS },
            (w.applyMs - matchStartMs) / 1000,
            (w.removeMs - matchStartMs) / 1000,
          )
        ) {
          trinketState = "uncertain";
          trinketUntold = st?.state === "uncertain" && st.untold;
        } else {
          trinketState = "available_unused";
        }
      }

      // LoS + distance at CC application time. Gap-aware: null when either unit
      // lacks a recent snapshot; suppressed entirely beyond plausible CC range.
      const casterUnit = enemyUnitMap.get(w.srcUnitId);
      const casterPos = casterUnit
        ? getUnitPositionAtTime(casterUnit, w.applyMs, CC_POSITION_MAX_GAP_MS)
        : null;
      const targetPos = getUnitPositionAtTime(
        player,
        w.applyMs,
        CC_POSITION_MAX_GAP_MS,
      );

      const rawDistance =
        casterPos && targetPos ? distanceBetween(casterPos, targetPos) : null;
      // position F-D1: right after a teleport (Shadowstep) the log still
      // holds the caster's pre-teleport spot (539b6ed0 Kidney Shot "15.1 yd
      // from caster", 0.1 s after the step). A distance beyond the spell's
      // reach there is that stale spot, not where the CC came from — no
      // distance (and no LoS) is said. Without a known reach it stays.
      const casterCasts = casterUnit?.spellCastEvents ?? [];
      const reach = casterUnit
        ? spellReachForCaster(casterUnit, w.spellId)
        : null;
      const staleAfterTeleport =
        rawDistance !== null &&
        reach !== null &&
        rawDistance > reach + RANGE_HITBOX_SLACK_YD &&
        casterCasts.some(
          (e) =>
            e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            !!e.spellId &&
            PRE_TELEPORT_POSITION_SPELL_IDS.has(e.spellId) &&
            e.timestamp <= w.applyMs &&
            e.timestamp >= w.applyMs - PRE_TELEPORT_STALE_MS,
        );
      // …and so is a distance beyond reach read on a spot either unit may
      // have left by more than the hitbox slack (`ccLongSpanDriftYd`, T280).
      const staleAcrossLongSpan =
        rawDistance !== null &&
        reach !== null &&
        !!casterUnit &&
        rawDistance > reach + RANGE_HITBOX_SLACK_YD &&
        ccLongSpanDriftYd(
          casterUnit,
          player,
          w.spellId,
          w.applyMs,
          w.removeMs,
        ) > RANGE_HITBOX_SLACK_YD;
      const distanceYards =
        rawDistance !== null &&
        rawDistance <= CC_MAX_PLAUSIBLE_RANGE_YARDS &&
        !staleAfterTeleport &&
        !staleAcrossLongSpan
          ? Math.round(rawDistance * 10) / 10
          : null;

      // position F-L1 (the GH #83 rule): a targeted cast of this CC that
      // succeeded on this unit just before the aura proves line of sight —
      // the geometric test does not get to call it blocked.
      const landedTargetedCast = landedCastProvesLos(
        casterCasts,
        w.spellId,
        player.id,
        w.applyMs,
      );
      // blocked only where the raw sample pair and the interpolated points
      // both say so (`losBlockedOnBothReadings`, user ruling R70; T172, GH
      // #218 item 12.5)
      const losBlocked =
        distanceYards !== null && casterUnit
          ? landedTargetedCast
            ? false
            : losBlockedOnBothReadings(
                zoneId,
                casterUnit,
                player,
                w.applyMs,
                CC_POSITION_MAX_GAP_MS,
              )
          : null;

      const expectedDurationSeconds = expectedDurationS(idx);
      // The player's trinket-equivalent racial not back when this CC landed
      // (F-E21): on its own DB2 cooldown from its last press, or held by the
      // shared lock of a PvP-trinket press — the racial → trinket lock read
      // the other way (ruling A′15: "and vice versa"). The racial is the one
      // the player is SEEN pressing this round (the log has no race field).
      let breakRacialOnCd: ICCInstance["breakRacialOnCd"];
      if (ownedTrinketRacialId !== undefined) {
        const leftMs =
          trinketRacialReadyMs(
            ownedTrinketRacialId,
            breakPresses,
            trinketCastTimestamps,
            isHealer,
            w.applyMs,
            // the observed aura proves the press whatever the equipment
            // reads (codex T368-1c #3); the trinket readers keep the gate
            {
              ms: medallionHiddenPressMs(
                player,
                matchStartMs,
                roundEndMs(combat),
              ),
              claim: "out",
            },
          ) - w.applyMs;
        // (said only where it is down, whoever knows of it)
        if (
          leftMs > 0 &&
          sayingHeld().down(
            pressReadiness(false, player, ownedTrinketRacialId, w.applyMs, {
              button: true,
            }),
          )
        )
          breakRacialOnCd = {
            name:
              ccBreakAbilityName(ownedTrinketRacialId) ?? ownedTrinketRacialId,
            secondsLeft: Math.ceil(leftMs / 1000),
          };
      }
      return {
        atSeconds: (w.applyMs - matchStartMs) / 1000,
        durationSeconds: (w.removeMs - w.applyMs) / 1000,
        ...(expectedDurationSeconds !== undefined
          ? { expectedDurationSeconds }
          : {}),
        ...(w.stillOnAtRoundEnd ? { stillOnAtRoundEnd: true as const } : {}),
        // only the refreshes strictly inside what is left of the window (a
        // round end can have cut it before them)
        ...((w.refreshesMs ?? []).some(
          (ms) => ms > w.applyMs && ms < w.removeMs,
        )
          ? {
              refreshedAtSeconds: w
                .refreshesMs!.filter((ms) => ms > w.applyMs && ms < w.removeMs)
                .map((ms) => (ms - matchStartMs) / 1000),
            }
          : {}),
        spellId: w.spellId,
        spellName: w.spellName,
        sourceName: w.srcName,
        sourceId: w.srcUnitId,
        sourceSpec: enemySpecMap.get(w.srcUnitId) ?? "Unknown",
        ...(!enemyIds.has(w.srcUnitId) &&
        w.srcUnitId !== player.id &&
        !BACKLASH_AURA_CC_TYPE.has(w.spellId)
          ? { fromOwnTeamWhileCharmed: true as const }
          : {}),
        ...(loggedEndOfIdx[idx] ? { endedByLoggedCause: true as const } : {}),
        ...(w.noRemoved ? { noRemoved: true as const } : {}),
        damageTakenDuring,
        trinketState,
        ...(trinketUntold && { trinketUntold: true as const }),
        trinketCDSecondsLeft,
        ...(trinketCDLeftIsUpperBound ? { trinketCDLeftIsUpperBound } : {}),
        ...(breakRacialName ? { breakRacialName } : {}),
        ...(breakRacialOnCd ? { breakRacialOnCd } : {}),
        distanceYards,
        losBlocked,
        ...(observedFullSeconds[idx] !== undefined
          ? { drFullSeconds: observedFullSeconds[idx] }
          : {}),
        drInfo: drLevels[idx] ?? null,
      };
    });

  const missedTrinketWindows = ccInstances.filter(
    (c) =>
      c.trinketState === "available_unused" &&
      c.damageTakenDuring >= SIGNIFICANT_CC_DAMAGE,
  );

  // A2 (user 2026-10-24): a root ends at the round's end like a CC and a
  // disarm — the 31 desktop rounds had 6 running past it, by up to 5.2 s
  // (dfcccbf2 r3: `Earthgrab 258.0–263.5 s` in a round over at 258.3 s).
  const rootInstances: IRootInstance[] = rootWindows
    .filter((w) => w.applyMs < roundEnd)
    .map((w) => ({
      atSeconds: (w.applyMs - matchStartMs) / 1000,
      durationSeconds: (Math.min(w.removeMs, roundEnd) - w.applyMs) / 1000,
      ...(stillOnAtRoundEnd(w.removeMs, w.noRemoved, roundEnd)
        ? { stillOnAtRoundEnd: true as const }
        : {}),
      spellId: w.spellId,
      spellName: w.spellName,
      sourceName: w.srcName,
      sourceId: w.srcId,
      sourceSpec: enemySpecMap.get(w.srcId) ?? "Unknown",
      ...(w.removeMs < roundEnd &&
      ccEndedByLoggedCause(player, w.spellId, w.applyMs, w.removeMs, w.srcId)
        ? { endedByLoggedCause: true as const }
        : {}),
    }))
    .sort((a, b) => a.atSeconds - b.atSeconds);

  // F02b: a disarm ends at the round's end like a CC (F-CI1 above) — one
  // applied at or after it is not in the round; one still on the player then
  // is cut there and marked (`2:57 [DISARM] … | 5s` under a round that ended
  // at 3:00: 9 lines on the 605 capture).
  const disarmInstances: IRootInstance[] = disarmWindows
    .filter((w) => w.applyMs < roundEnd)
    .map((w) => ({
      atSeconds: (w.applyMs - matchStartMs) / 1000,
      durationSeconds: (Math.min(w.removeMs, roundEnd) - w.applyMs) / 1000,
      spellId: w.spellId,
      spellName: w.spellName,
      sourceName: w.srcName,
      sourceId: w.srcId,
      sourceSpec: enemySpecMap.get(w.srcId) ?? "Unknown",
      // …or an unclosed one whose estimate the round's end capped (codex
      // 60-POSTHOC-10b #4: a Dismantle at 29 s, the round ending at 30, read
      // "1s" — the hard-CC builder's `noRemoved` reading)
      ...(stillOnAtRoundEnd(w.removeMs, w.noRemoved, roundEnd)
        ? { stillOnAtRoundEnd: true as const }
        : {}),
      ...(w.noRemoved ? { noRemoved: true as const } : {}),
      // its full length as it landed — the caster's talents and an
      // Oppressing Roar on the holder (codex 20-F16-08 #2: a Roar-lengthened
      // 6.5 s Dismantle trinketed at 5.5 s read as having run out)
      ...((): { fullDurationSeconds?: number } => {
        const full = ccFullDurationForApplication(
          w.spellId,
          [...enemies, ...enemyPets].find((u) => u.id === w.srcId),
          ccLandingStateAtMs(player, w.spellId, w.applyMs),
        );
        return full !== undefined ? { fullDurationSeconds: full } : {};
      })(),
    }))
    .sort((a, b) => a.atSeconds - b.atSeconds);

  // D6 (user 2026-10-24): the player's cast time of a spell in this round
  // is the cancel ledger's reading (`completedBarMedianS` over the round's
  // cast bars, `castBarOutcomesOf`) — it was a third derivation here (the
  // next cast start or 6 s, a 0.5 s floor, its own pairing)
  let playerBars: ReturnType<typeof castBarOutcomesOf> | null = null;
  const getPlayerCompletedMedian = (spellId: string): number | null => {
    if (!spellId) return null;
    playerBars ??= castBarOutcomesOf({
      unit: player,
      startMs: matchStartMs,
      failed: (castFailed ?? []).filter((e) => e.unitGuid === player.id),
    });
    return completedBarMedianS(playerBars, spellId);
  };

  // Who may have put a cast-blocking aura on an enemy kicker: every source
  // seen on the enemies' aura streams that is not on their own side (the
  // owner's team and its summons — this function is not handed the friends).
  const hostileToEnemies = hostileSourcesOf(
    [...enemies, ...enemyPets],
    enemyIds,
  );

  // the round's units (`roundUnits`, above) also say who throws a pet kick
  // at cast start (`interruptCasterAt`)

  const ownerInterruptImmuneWindows = interruptImmuneWindows(
    player,
    { startTime: combat.startTime, endTime: combat.endTime },
    new Map(
      [player, ...(Object.values(combat.units ?? {}) as ICombatUnit[])].map(
        (u) => [u.id, u],
      ),
    ),
  );

  const interruptInstances: IInterruptInstance[] = [];
  let ownerSilences: ReturnType<typeof silenceIntervals> | null = null;
  for (const action of player.actionIn) {
    if (action.logLine.event !== LogEvent.SPELL_INTERRUPT) continue;
    if (!enemyIds.has(action.srcUnitId)) continue;
    const extraAction = action as unknown as CombatExtraSpellAction;
    // Raw SPELL_INTERRUPT semantics: spellId = the interrupt (kick),
    // extraSpellId = the spell that was interrupted (matchTimeline's [KICK]
    // lines have always rendered it this way). The ported version had them
    // swapped, following an assumption about the old parser, which also made the
    // lockout duration look up the wrong table — case 13 of a gate predicate
    // forking, surfaced by the ledger-vs-timeline contradiction in the
    // 2026-07-16 DPS baseline.
    const kickSpellId = action.spellId ?? "";
    // Single-source predicate for kick lockout duration (kickLockoutSecondsFor
    // over kickLockoutSeconds):
    // dispelAnalysis's "dispeller locked out" gate and this site must use the
    // same table and the same fallback — inlining it on each side is a breeding
    // ground for divergence.
    const interruptedSpellId = extraAction.extraSpellId ?? "";
    // kick-eaten F-K8 (A23): the victim's own lockout (Storm Conduit, as of
    // the interrupt's log date)
    const lockoutDurationSeconds = kickLockoutSecondsFor(
      kickSpellId,
      player,
      interruptedSpellId,
      action.timestamp,
      enemies.find((u) => u.id === action.srcUnitId),
    );

    // F21: an interrupt whose own spell also silences (Shield of Virtue)
    ownerSilences ??= silenceIntervals(player, enemyIds);
    const ownSilence = ownerSilences.find(
      (iv) =>
        iv.spellId === kickSpellId &&
        iv.srcUnitId === action.srcUnitId &&
        iv.to > action.timestamp &&
        iv.from < action.timestamp + lockoutDurationSeconds * 1000,
    );
    const kickSilenceS = ownSilence
      ? Math.max(
          0,
          // the round's end, as the doc says (work order 2026-10-14d #7)
          (Math.min(ownSilence.to, roundEndMs(combat)) - ownSilence.from) /
            1000,
        )
      : null;

    // B6: Find cast start to measure positioning/spacing at cast start
    const castStartEvent = kickedCastStartOf(
      player,
      interruptedSpellId,
      action.timestamp,
    );

    let kickerFacts = NO_KICKER_FACTS;
    let kickerFactsUntold: (keyof KickerFacts)[] | undefined;
    let kickerFactsWays: [KickerFacts, KickerFacts] | undefined;
    let sourceDistYd: number | null = null;
    let sourceDistSampleGapS: number | null = null;
    let sourceKickReadyInS: number | null = null;
    let sourceGapCloser: GapCloserState | null = null;
    let sourceGapClosersAway: AccusedButton[] | undefined;
    let sourceGapCloserUp: AccusedButton | undefined;
    let sourceKickAsked: AccusedButton | undefined;
    let kicksAsked: IInterruptInstance["kicksAsked"];
    let ownerImmobileBy: string | null = null;
    let ownerImmobileEndedIntoCastS: number | null = null;
    let kickImmunityEnded: { auraName: string; intoCastS: number } | null =
      null;
    let kickDepthPct: number | null = null;
    let castWindowS: number | null = null;

    // W1k: for an officially channelled spell (CHANNELED_SPELL_IDS, DB2
    // SpellMisc "Is Channelled"), a SPELL_CAST_SUCCESS after its own cast
    // start (or, for an instant-start channel with no cast start, in the
    // CHANNEL_LOOKBACK_MS before the kick) means the kick hit the channel.
    // The flag is load-bearing: without it a chain-caster whose next cast
    // start went unlogged read as a channel kick (22 hardcasts on 605 files).
    const successFloorMs = castStartEvent
      ? castStartEvent.logLine.timestamp
      : action.timestamp - CHANNEL_LOOKBACK_MS;
    // the channel's press, under its own id or a cast whose effect it is
    // (codex R6C-02 #1: Lightning Lasso is cast as 305483 and kicked as its
    // channel 305485 — `channelStopAtRemoval` already reads the pair)
    const channelPressIds = new Set([
      interruptedSpellId,
      ...castsOfEffectAura(interruptedSpellId),
    ]);
    const channelPresses = !CHANNELED_SPELL_IDS.has(interruptedSpellId)
      ? []
      : player.spellCastEvents
          .filter(
            (e) =>
              e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              !!e.spellId &&
              channelPressIds.has(e.spellId) &&
              e.logLine.timestamp >= successFloorMs &&
              e.logLine.timestamp <= action.timestamp,
          )
          .sort((a, b) => b.logLine.timestamp - a.logLine.timestamp);
    const channelStart = channelPresses[0];
    // Preserve channel timing even for effect aliases. For targeting require
    // one direct, earlier press at that timestamp with a unit destination.
    const dest = channelStart?.destUnitId;
    const channelPressTarget =
      channelStart &&
      channelStart.spellId === interruptedSpellId &&
      channelStart.srcUnitId === player.id &&
      channelStart.logLine.timestamp < action.timestamp &&
      channelStart.logLine.timestamp !== channelPresses[1]?.logLine.timestamp &&
      dest &&
      (enemyIds.has(dest) || /^(?:Player|Pet)-[0-9]+-[0-9A-Fa-f-]+$/.test(dest))
        ? dest === action.srcUnitId ? "kicker" : "other unit"
        : undefined;
    const channelS = channelStart
      ? Math.round((action.timestamp - channelStart.logLine.timestamp) / 100) /
        10
      : null;

    // F07: where the kick landed from — both positions at the kick's own
    // instant, each read between samples no more than INTERP_MAX_GAP_MS apart
    const kickerUnit =
      enemies.find((e) => e.id === action.srcUnitId) ??
      enemyPets.find((p) => p.id === action.srcUnitId);
    let kickLandedFromYd: number | null = null;
    if (kickerUnit) {
      const at = action.timestamp;
      const victimPos = getUnitPositionAtTime(player, at, INTERP_MAX_GAP_MS);
      const kickerPos = getUnitPositionAtTime(
        kickerUnit,
        at,
        INTERP_MAX_GAP_MS,
      );
      if (
        victimPos &&
        kickerPos &&
        wideSampleGapS(player, at) === null &&
        wideSampleGapS(kickerUnit, at) === null
      )
        kickLandedFromYd =
          Math.round(distanceBetween(victimPos, kickerPos) * 10) / 10;
    }

    if (castStartEvent) {
      const castStartMs = castStartEvent.logLine.timestamp;
      const elapsedS = Math.max(0, (action.timestamp - castStartMs) / 1000);
      // The divisor is a median on purpose. Triage F-K11 proposed the nearest
      // completed cast of the same spell (the same haste buffs); measured
      // leave-one-out on 605 S2 files (36,330 completed bars) it predicts a
      // bar's own length WORSE than the round median: mean error 9.7 % vs
      // 8.9 %, p95 39.8 % vs 32.2 % (per-cast procs change cast times more
      // than slow haste buffs do). A haste-aware divisor needs the haste
      // auras themselves, not a neighbour.
      //
      // The depth is measured against the player's OWN completed bars of the
      // spell in this round and nothing else (FT I11): the log's own cast
      // time, haste included. Until 2026-10-11 a hardcast heal was divided
      // by the corpus-wide median of `kickPriorityHealSpells` first (every
      // player, every haste), and the result was clamped to 100. 856fd105
      // round 6: four Flash Heals of 1.29–1.32 s, the fifth kicked 1.157 s
      // in — 89 % of this player's bar — read "100" against the table's
      // 1.16 s. And a bar that had already run longer than the median
      // (3306e8ee: Sleep Walk kicked 1.727 s in, the two completed ones
      // 1.647 and 1.595 s) read "100" by the clamp. With no completed bar in
      // the round, or above 100 %, the depth is not derivable and is not
      // stated — omitted, never clamped, as `castCancels`' `progressPct` is.
      const ownMedianS = getPlayerCompletedMedian(interruptedSpellId);
      if (ownMedianS != null && ownMedianS > 0 && channelS === null) {
        const pct = Math.round((elapsedS / ownMedianS) * 100);
        kickDepthPct = pct <= 100 ? pct : null;
      }
      // D6 (user 2026-10-24): the round's own bar first, as the comment
      // below says — the corpus table of a hardcast heal only when the round
      // has none (it used to come first)
      const nominalS =
        ownMedianS ?? hardcastHealSpell(interruptedSpellId)?.medianCastS;
      // X3: how long the kicker had to close in — the round's own bar when
      // it is known, else the official base cast (unhasted, so never too
      // short), and never less than the cast had already run at the kick.
      // Neither known → null, which closes the out-range verdict: the time
      // the cast had run when the kick landed is a floor, not a length
      // (review 37-BD-33: a cast kicked 0.2 s in read as a 0.2 s cast and
      // kept `yes`).
      const nominalWindowS =
        nominalS != null && nominalS > 0
          ? nominalS
          : baseCastSeconds(interruptedSpellId);
      castWindowS =
        nominalWindowS != null ? Math.max(nominalWindowS, elapsedS) : null;

      // Codex review P2: sample strictly at cast start — do not substitute interruption
      // timestamp when cast-start position is missing, to avoid mixed-time calculations.
      const playerPos = getUnitPositionAtTime(
        player,
        castStartMs,
        LOS_SWEEP_GAP_MS,
      );

      // F-K14b: the cast started under an interrupt immunity that ran out
      // before the kick
      const immune = ownerInterruptImmuneWindows.find(
        (w) =>
          w.from <= castStartMs &&
          castStartMs < w.to &&
          w.to <= action.timestamp,
      );
      if (immune)
        kickImmunityEnded = {
          auraName: immune.auraName,
          intoCastS: (immune.to - castStartMs) / 1000,
        };

      // F-K6d: the owner could not have stepped away while rooted or in hard
      // CC at cast start
      const castStartS = (castStartMs - matchStartMs) / 1000;
      const root = ownerRootIntervals.find(
        (r) => r.fromS <= castStartS && castStartS < r.toS,
      );
      ownerImmobileBy = root
        ? getEnglishSpellName(root.spellId, root.spellName)
        : null;
      let immobileEndMs: number | null = root
        ? matchStartMs + root.toS * 1000
        : null;
      if (ownerImmobileBy === null) {
        const held = hardCcAuraAt(player, enemyIds, castStartMs);
        if (held) {
          ownerImmobileBy = getEnglishSpellName(held.spellId, held.spellName);
          immobileEndMs = held.to;
        }
      }
      ownerImmobileEndedIntoCastS =
        immobileEndMs !== null && immobileEndMs < action.timestamp
          ? (immobileEndMs - castStartMs) / 1000
          : null;

      // The source's own state at cast start (F-K5a / F-K5b / F-K6b) — read
      // whether or not its kick was ready, off the unit that cast the kick.
      const sourceUnit =
        enemies.find((e) => e.id === action.srcUnitId) ??
        enemyPets.find((p) => p.id === action.srcUnitId);
      if (sourceUnit) {
        const cdLeftMs = kickCdLeftAtCastStartMs(
          sourceUnit,
          kickCastSpellId(kickSpellId),
          castStartMs,
          roundCombat,
          // it was thrown: when it did come back
          "logged",
        );
        // a modelled cooldown that ends after the kick landed contradicts
        // the kick itself: say nothing
        if (
          cdLeftMs > 0 &&
          castStartMs + cdLeftMs <= action.timestamp + KICK_READY_SLACK_MS
        )
          sourceKickReadyInS = cdLeftMs / 1000;
        if (stackOn()) {
          if (sourceKickReadyInS !== null) {
            const kickId = kickCastSpellId(kickSpellId);
            sourceKickAsked = {
              holderId: sourceUnit.id,
              spellId: kickId,
              name: getEnglishSpellName(kickId),
              atS: (castStartMs - matchStartMs) / 1000,
              proven:
                kickCdLeftAtCastStartMs(
                  sourceUnit,
                  kickId,
                  castStartMs,
                  roundCombat,
                  undefined,
                  MAYBE,
                ) > 0,
            };
          }
          sourceGapClosersAway = gapClosersAway(
            sourceUnit,
            castStartMs,
            action.timestamp,
            combat as unknown as AtomicArenaCombat,
          );
        }
        sourceGapCloser = gapCloserStateOver(
          sourceUnit,
          castStartMs,
          action.timestamp,
          // the round itself in production (every caller hands the parsed
          // combat); the shared cooldown model reads its start, end and units
          combat as unknown as AtomicArenaCombat,
        );
        sourceGapCloserUp = gapCloserUp(
          sourceUnit,
          sourceGapCloser,
          castStartMs,
          action.timestamp,
          combat as unknown as AtomicArenaCombat,
        );
      }

      if (playerPos) {
        const sourcePos = sourceUnit
          ? getUnitPositionAtTime(sourceUnit, castStartMs, LOS_SWEEP_GAP_MS)
          : null;
        const playerGapS = wideSampleGapS(player, castStartMs);
        if (sourcePos && sourceUnit) {
          sourceDistYd =
            Math.round(distanceBetween(playerPos, sourcePos) * 10) / 10;
          sourceDistSampleGapS = widerGapS(
            playerGapS,
            wideSampleGapS(sourceUnit, castStartMs),
          );
        }
        // the kickers of this cast — the sweep, then the source pet it did
        // not reach (both in `kickersAtCastStart`)
        const sweep = {
          enemies,
          castStartMs,
          kickMs: action.timestamp,
          roundUnits,
          roundCombat,
          hostileToEnemies,
          source: {
            srcUnitId: action.srcUnitId,
            kickSpellId,
            enemyPets,
          },
        };
        const swept = kickersAtCastStart(sweep);
        if (stackOn())
          kicksAsked = swept.asked.map(({ pos, ...k }) => ({
            ...k,
            inReach:
              pos &&
              distanceBetween(playerPos, pos) <=
                k.range + RANGE_HITBOX_SLACK_YD,
          }));
        const factsOf = (kickers: readonly IKickerAtCastStart[]) =>
          kickerFactsFrom(
            kickers,
            playerPos,
            playerGapS,
            action.srcUnitId,
            castStartMs,
          );
        kickerFacts = factsOf(swept.kickers);
        if (dropsUnknown()) {
          const [had, gone] = [MAYBE, PROVEN].map((say) =>
            factsOf(kickersAtCastStart({ ...sweep, say }).kickers),
          ) as [KickerFacts, KickerFacts];
          kickerFactsWays = [had, gone];
          kickerFactsUntold = (Object.keys(had) as (keyof KickerFacts)[]).filter(
            (k) => had[k] !== gone[k],
          );
        }
      }
    }

    // (a field's place among the others is the row's as it is stored)
    const { nearestKickerSampleGapS, ...facts } = kickerFacts;
    interruptInstances.push({
      atSeconds: (action.timestamp - matchStartMs) / 1000,
      lockoutDurationSeconds,
      postKick: "idle",
      switchSpellName: null,
      switchDelayS: null,
      switchWasHardCast: null,
      switchWasEmpowered: null,
      ...facts,
      sourceDistYd,
      sourceDistSampleGapS,
      nearestKickerSampleGapS,
      kickLandedFromYd,
      sourceKickReadyInS,
      sourceGapCloser,
      ...(sourceGapClosersAway && { sourceGapClosersAway }),
      ...(sourceGapCloserUp && { sourceGapCloserUp }),
      ...(sourceKickAsked && { sourceKickAsked }),
      ...(kicksAsked && { kicksAsked }),
      ...(kickerFactsUntold?.length && { kickerFactsWays }),
      ...(kickerFactsUntold && { kickerFactsUntold }),
      ownerImmobileBy,
      ownerImmobileEndedIntoCastS,
      kickImmunityEnded,
      kickDepthPct,
      castWindowS,
      channelS,
      ...(channelPressTarget ? { channelPressTarget } : {}),
      castStartS: castStartEvent
        ? (castStartEvent.logLine.timestamp - matchStartMs) / 1000
        : null,
      firstActionDelayS: null,
      lockEndedBySuccessS: null,
      kickSilenceS,
      kickSpellId,
      kickSpellName: getEnglishSpellName(kickSpellId, action.spellName),
      interruptedSpellId,
      interruptedSpellName: getEnglishSpellName(
        interruptedSpellId,
        extraAction.extraSpellName,
      ),
      sourceName: action.srcUnitName,
      sourceLabel: kickSourceLabel(
        action.srcUnitId,
        action.srcUnitName,
        enemies,
        roundUnits,
      ),
      sourceId: action.srcUnitId,
      sourceSpec: enemySpecMap.get(action.srcUnitId) ?? "Unknown",
    });
  }
  interruptInstances.sort((a, b) => a.atSeconds - b.atSeconds);

  // BACKLOG #36(b): classify the post-kick behavior. The window matches the
  // research criterion exactly (5s straddles the 3–4s lockout, so "idle" means
  // the player did nothing even after the lockout ended).
  {
    // A3 (2026-09-25): a PvP trinket / break racial pressed in the window is
    // a CC break, not "acting on another school" (825ca842 @303: Will to
    // Survive out of Intimidation was rendered "acted on another school …
    // (Will to Survive)" and read as the better template).
    const ccBreakIds = new Set<string>([
      ...trinketSpellIds,
      ...BREAK_RACIAL_SPELL_IDS,
    ]);
    const successRows = player.spellCastEvents.filter(
      (e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    );
    const overgrowthSpent = overgrowthSpentMs(player);
    const castTimes = successRows
      .filter(
        (e) =>
          !ccBreakIds.has(String(e.spellId ?? "")) &&
          // GH #108: a passive proc is not "the first cast after the kick"
          // (825ca842 @303: Reclamation read as "first cast 0.5s later");
          // nor is an auto-attack swing or a row riding on another press
          // (pipeline T12: 1d26a991 Crusading Strikes 2.1–2.6 s after each
          // kick, 4cacc702 the Sundering Lava Lash triggers).
          !isNoPlayerPressRow(e, successRows) &&
          // nor is the Rejuvenation row an Overgrowth bundle writes beside
          // the Regrowth / Tree of Life press that spent the buff (pipeline
          // T649, ruling R204: 4da68e83 r2 0:28, a Germination row 67 ms
          // into a 3.0 s Nature lock read as the cast that ended it)
          !isOvergrowthBundleRow(e, successRows, overgrowthSpent),
      )
      .map((e) => ({
        t: (e.logLine.timestamp - matchStartMs) / 1000,
        ms: e.logLine.timestamp,
        spellId: e.spellId ?? "",
        spellName: getEnglishSpellName(e.spellId ?? "", e.spellName),
      }))
      .sort((a, b) => a.t - b.t);
    const replays = stasisReplayWindows(player);
    // WO6 #5 (n9, 141470d0): the Stasis release is the player's own press —
    // never one of the replays it starts — and where the log wrote no
    // SUCCESS for it, the ready aura's early REMOVED is that press
    for (const ms of stasisReleasePressesMs(player)) {
      if (
        castTimes.some(
          (c) => c.ms === ms && c.spellId === STASIS_RELEASE_SPELL_ID,
        )
      )
        continue;
      castTimes.push({
        t: (ms - matchStartMs) / 1000,
        ms,
        spellId: STASIS_RELEASE_SPELL_ID,
        spellName: getEnglishSpellName(STASIS_RELEASE_SPELL_ID, "Stasis"),
      });
    }
    castTimes.sort((a, b) => a.t - b.t);
    const isReplay = (c: { ms: number; spellId: string }) =>
      c.spellId !== STASIS_RELEASE_SPELL_ID &&
      replays.some((w) => c.ms >= w.from && c.ms <= w.to);
    // Optional field: absent on old archives. Absence is "unknown", never
    // "instant" — see IInterruptInstance.switchWasHardCast.
    const rawCastStarts = player.castStartEvents;
    const haveCastStarts =
      Array.isArray(rawCastStarts) && rawCastStarts.length > 0;
    const castStarts = (rawCastStarts ?? []).map((e) => ({
      t: (e.logLine.timestamp - matchStartMs) / 1000,
      spellId: e.spellId ?? "",
    }));
    // each SUCCESS's own start, paired in log order
    const pairedStartMs = pairCastStartsInLogOrder(
      rawCastStarts ?? [],
      (player.spellCastEvents ?? []).filter(
        (e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
      ),
      barStopRowsOf(
        player,
        (castFailed ?? []).filter((e) => e.unitGuid === player.id),
        matchStartMs,
      ),
    );
    /** the bar start of a cast, seconds — undefined for an instant */
    const barStartOf = (c: {
      spellId: string;
      ms: number;
      t: number;
    }): number | undefined => {
      const ms = pairedStartMs.get(castSuccessKey(c.spellId, c.ms));
      if (ms === undefined) return undefined;
      const st = (ms - matchStartMs) / 1000;
      return castStartOpensBar(st, c.t) ? st : undefined;
    };
    const castSpellIds = [...new Set(castTimes.map((c) => c.spellId))];
    const roundUnitList: ICombatUnit[] = Array.isArray(combat.units)
      ? (combat.units as ICombatUnit[])
      : (Object.values(combat.units ?? {}) as ICombatUnit[]);
    const deathS = (firstDeathMs(player) - matchStartMs) / 1000;
    const roundEndS = (roundEndMs(combat) - matchStartMs) / 1000;
    for (const inst of interruptInstances) {
      // a death in the kick's own millisecond closes the window too (codex
      // review: 0 s, every later press was by a dead player). Up to the
      // longer of the 5 s window and the lock: the press list runs to the
      // lock's end (work order 2026-10-14c #5), and a "You are dead" press
      // after a death 5–6 s into a 6 s lock is not one the lock refused
      // (work order 2026-10-15 #4)
      if (
        deathS >= inst.atSeconds &&
        deathS <=
          inst.atSeconds +
            Math.max(POST_KICK_WINDOW_S, inst.lockoutDurationSeconds)
      )
        inst.diedAfterKickS = deathS - inst.atSeconds;
      if (
        inst.diedAfterKickS === undefined &&
        roundEndS >= inst.atSeconds &&
        roundEndS <=
          inst.atSeconds +
            Math.max(POST_KICK_WINDOW_S, inst.lockoutDurationSeconds)
      )
        inst.roundEndedAfterKickS = roundEndS - inst.atSeconds;
      try {
        // WO3 Part 2 (r1008-128): "could not act at all" — only an
        // interval that stops EVERY spell the player cast this round
        // (`cannotCastIntervalsForSpells`' quantifier): a silence while
        // Stormstrike went out (c2058ed4), or another school's lockout, is
        // not time the player could not act
        //
        // This kick's own lockout (it starts at the interrupt itself) is left
        // out BEFORE the set is read (codex post-hoc 60-POSTHOC-02 U2): the
        // set reading is per time now, and its pieces are clipped — a
        // second kick on the other school overlapping this one's lock would
        // otherwise count as time neither spell could go out
        const kickMs = matchStartMs + inst.atSeconds * 1000;
        // the round's units: a later kick's lockout is its kicker's own
        // (codex 20-F16-12: a non-talented mage's Counterspell read 6 s
        // here, 5 s on its own instance)
        const cannotCast = cannotCastIntervalsForSpells(
          player,
          enemyIds,
          castSpellIds,
          roundUnitList,
          (iv) => Math.abs(iv.from - kickMs) <= 1,
        );
        // User ruling 2026-10-21 (round-3 question 7, 「选a」): silenced
        // time counts as controlled, as the legend says — a silence stops
        // the healer even while a physical button is still free (fact3 A10,
        // 12d734cd: 3.5 s printed, ~4.3 s with the Garrote silence)
        const silenced = castBlockingAuraIntervals(player, enemyIds).filter(
          (a) => isSilenceOnlyAura(a.spellId),
        );
        // fact7 D25 (db5b6b6a 1:39): the window ends at the round's end or the
        // player's death, as the press readings below do (`after`,
        // `diedAfterKickS`): 2.4 s printed from a Leg Sweep landed 4 ms after
        // the round's deciding death. In 3v3 that death is the first friendly
        // one (`playableEndMs`; bd473d94 1:34: a Fear 0.43 s after the mate's
        // death printed 0.1 s).
        const ccMs = coveredMsWithin(
          [...cannotCast, ...silenced],
          kickMs,
          Math.min(
            kickMs + POST_KICK_WINDOW_S * 1000,
            matchStartMs + roundEndS * 1000,
            playableEndMs(combat, roundUnitList) ?? Infinity,
            deathS >= inst.atSeconds ? matchStartMs + deathS * 1000 : Infinity,
          ),
        );
        inst.ccInWindowS = Math.round(ccMs / 100) / 10;
      } catch {
        recordProductionFailure("ccTrinketAnalysis.inability");
        /* no aura/interrupt streams → unknown, field stays absent */
      }
      const lockedMask = spellSchoolMask(inst.interruptedSpellId);
      const lockKick = {
        atMs: Math.round(matchStartMs + inst.atSeconds * 1000),
        interruptedSpellId: inst.interruptedSpellId,
      };
      // agy 40-FT-94 #1: the lock-end and went-out readings do not depend on
      // the 5 s post-kick window — an idle window (no press in 5 s) of a
      // longer lock still reads a SUCCESS / cast bar past 5 s inside it
      const lockEndS = inst.atSeconds + inst.lockoutDurationSeconds;
      // work order 2026-10-15 Part 2 (user 「好」): the lock-end and went-out
      // readings run over the whole lock — past the 5 s `after` window for a
      // longer lock, as `startedBy` (cast bars) and the printed list do
      const inLock = castTimes.filter(
        (c) =>
          c.t > inst.atSeconds &&
          c.t < lockEndS &&
          c.t < roundEndS &&
          !isReplay(c),
      );
      const endedBy =
        lockedMask === undefined
          ? undefined
          : inLock.find((c) => {
              if (c.t >= lockEndS) return false;
              const m = spellSchoolMask(c.spellId);
              return (
                m !== undefined &&
                schoolLockedBy(m, lockedMask) &&
                isSchoolLockableCast(c.spellId) &&
                !LOCK_IGNORING_CAST_IDS.has(c.spellId) &&
                // a spell a buff put on the button after the kick was never
                // under this lock (pipeline T322)
                !isLockLateOverrideCast(player, c.spellId, c.ms, lockKick) &&
                !isReplay(c)
              );
            });
      // WO3 Part 2 (r1008-75): a cast BAR of the locked school that
      // started inside the modelled lock proves it over at its start, as a
      // SUCCESS does (6062daf2: a Holy bar began 1.98 s into a 3.0 s lock)
      const startedBy =
        lockedMask === undefined
          ? undefined
          : castStarts.find((st) => {
              if (!(st.t > inst.atSeconds) || st.t >= lockEndS) return false;
              const m = spellSchoolMask(st.spellId);
              return (
                m !== undefined &&
                schoolLockedBy(m, lockedMask) &&
                isSchoolLockableCast(st.spellId) &&
                !LOCK_IGNORING_CAST_IDS.has(st.spellId) &&
                !isLockLateOverrideCast(
                  player,
                  st.spellId,
                  matchStartMs + st.t * 1000,
                  lockKick,
                ) &&
                !replays.some(
                  (w) =>
                    matchStartMs + st.t * 1000 >= w.from &&
                    matchStartMs + st.t * 1000 <= w.to,
                )
              );
            });
      const endedAt = Math.min(
        endedBy !== undefined ? endedBy.t : Infinity,
        startedBy !== undefined ? startedBy.t : Infinity,
      );
      inst.lockEndedBySuccessS = Number.isFinite(endedAt)
        ? endedAt - inst.atSeconds
        : null;
      const wentOut: Record<string, number> = {};
      for (const c of inLock) {
        if (c.t >= lockEndS) break;
        if (c.spellId in wentOut) continue;
        if (isReplay(c)) continue;
        wentOut[c.spellId] = c.t - inst.atSeconds;
      }
      inst.wentOutInLockS = wentOut;
      // A Stasis RELEASE replays stored spells — no press of the player's
      // (work order 2026-10-14d #4: G8 kept them out of the switch only;
      // 141470d0 @198 still printed the replayed Dream Breath as "first
      // cast 1.0s later"). The post-kick reading — idle / acted / switched,
      // the first cast, the switch — is over the player's own presses.
      const after = castTimes.filter(
        (c) =>
          c.t > inst.atSeconds &&
          c.t <= inst.atSeconds + POST_KICK_WINDOW_S &&
          c.t < roundEndS &&
          !isReplay(c),
      );
      if (after.length === 0) {
        inst.postKick = "idle";
        inst.firstActionDelayS = null;
        continue;
      }
      inst.firstActionDelayS = after[0]!.t - inst.atSeconds;
      inst.firstActionSpellName = after[0]!.spellName;
      // `find` where this used to read `some`: identical predicate (some(p)
      // is true iff find(p) is defined), but it also NAMES the cast so the
      // rendered line can cite the one it is actually talking about.
      // (Stasis replays are already out of `after` — WO3 Part 2 G8)
      let switchCast =
        lockedMask === undefined
          ? undefined
          : after.find((c) => {
              const m = spellSchoolMask(c.spellId);
              return m !== undefined && !schoolLockedBy(m, lockedMask);
            });
      inst.postKick = switchCast !== undefined ? "switched" : "acted";
      // Work order 2026-10-14b Part 2: a hard cast can log a
      // companion SUCCESS of another id a few ms before its own (Chrono
      // Flames 431443 → Living Flame 361509 2 ms earlier, 141470d0 @388).
      // When the switching row has no cast start of its own and the unit's
      // next SUCCESS within COMPANION_SUCCESS_MS does, that one is the press.
      if (switchCast !== undefined && haveCastStarts) {
        const hasStart = (c: { spellId: string; ms: number; t: number }) =>
          barStartOf(c) !== undefined;
        // agy 40-FT-86: only an ON-GCD instant can be a companion row of the
        // bar's press — an off-GCD one (Pain Suppression, DB2
        // `OFF_GCD_SPELL_IDS`) can be pressed while the bar runs, and is a
        // press of its own
        if (
          !hasStart(switchCast) &&
          !OFF_GCD_SPELL_IDS.has(switchCast.spellId)
        ) {
          const companionOf = castTimes.find(
            (c) =>
              c.ms > switchCast!.ms &&
              c.ms - switchCast!.ms <= COMPANION_SUCCESS_MS &&
              c.spellId !== switchCast!.spellId &&
              hasStart(c) &&
              // still a cast on a school the kick did not lock
              lockedMask !== undefined &&
              spellSchoolMask(c.spellId) !== undefined &&
              !schoolLockedBy(spellSchoolMask(c.spellId)!, lockedMask),
          );
          if (companionOf) {
            // the press is one cast: the first cast after the kick, when it
            // was the companion row, is that press too
            if (after[0] === switchCast) {
              inst.firstActionSpellName = companionOf.spellName;
              inst.firstActionDelayS = companionOf.t - inst.atSeconds;
            }
            switchCast = companionOf;
          }
        }
      }
      if (switchCast !== undefined) {
        const sc = switchCast;
        inst.switchSpellName = sc.spellName;
        // its own start, and one that leads it by more than an instant's
        // mirror (T557: Command Demon logs one 0–1 ms before)
        inst.switchWasHardCast = haveCastStarts
          ? barStartOf(sc) !== undefined
          : null;
        // A hard cast acted when its bar began, not when it finished (work
        // order 2026-10-14c #7: 3306e8ee's bar began 0.023 s after the kick
        // and read "2.0s later"): its own cast start, after the kick
        // (`pairCastStartsInLogOrder`). Otherwise the SUCCESS.
        const own = barStartOf(sc);
        const barStart = own !== undefined && own > inst.atSeconds ? own : null;
        inst.switchDelayS = (barStart ?? sc.t) - inst.atSeconds;
        inst.switchWasChanneled = CHANNELED_SPELL_IDS.has(switchCast.spellId);
        // An empower's SPELL_CAST_SUCCESS is logged when the hold BEGINS
        // (with SPELL_EMPOWER_START); its SPELL_EMPOWER_END follows at the
        // release.
        // A kick on the hold logs SPELL_EMPOWER_INTERRUPT instead (fact8 D4):
        // the press was an empower all the same.
        inst.switchWasEmpowered = Array.isArray(player.empowerEnds)
          ? [...player.empowerEnds, ...(player.empowerInterrupts ?? [])].some(
              (e) =>
                e.spellId === switchCast.spellId &&
                e.timestamp >= switchCast.ms - EMPOWER_START_SLACK_MS &&
                e.timestamp <= switchCast.ms + CAST_START_LOOKBACK_S * 1000,
            )
          : null;
      }
    }
  }

  // ─── CC Avoidance Correlation Logic ───────────────────────────────────────
  const ccAvoidedInstances: ICCAvoidedInstance[] = [];
  const mobilityAuraJudgeMs: Record<string, number> = {};
  const ccImmuneUncredited: NonNullable<
    IPlayerCCTrinketSummary["ccImmuneUncredited"]
  > = [];

  // The avoidance auras up on the player at an instant: the one reading
  // (`ccAvoidanceBuffsUpAt` — log order, official-length cap, the log's
  // start list). srcName = who applied it (GH #103 A6: a teammate's
  // Grounding Totem and your own read the same without it); "" for an aura
  // up at the log's start.
  const unitsById = new Map<string, ICombatUnit>(
    (Array.isArray(combat.units)
      ? (combat.units as ICombatUnit[])
      : (Object.values(combat.units ?? {}) as ICombatUnit[])
    ).map((u) => [u.id, u]),
  );
  const avoidanceUnits = [...unitsById.values()];
  const avoidanceBuffsAt = (
    atMs: number,
    atLine: number | undefined,
    judgedIsMiss: boolean,
  ) =>
    ccAvoidanceBuffsUpAt(player, atMs, {
      atLine,
      judgedIsMiss,
      withForms: true,
      logStartMs: combat.startTime,
      casterOf: (id) => unitsById.get(id),
      units: avoidanceUnits,
    });

  /** The failed effect's DR family and the immunity aura that stops that same
   * effect (`failedControlEffects`, `immunityAuraAtMiss`), as
   * `ccImmuneUncredited` fields */
  const missCausesOf = (
    m: IMissEvent,
    castSpellId: string | undefined,
  ): Pick<
    NonNullable<IPlayerCCTrinketSummary["ccImmuneUncredited"]>[number],
    "missDrCategory" | "auraAtMiss"
  > => {
    const { family, effectIds } = failedControlEffects(
      player.missesIn ?? [],
      m,
      castSpellId,
    );
    const b = immunityAuraAtMiss(player, m, effectIds, {
      withForms: true,
      logStartMs: combat.startTime,
      casterOf: (id) => unitsById.get(id),
      units: avoidanceUnits,
    });
    return {
      missDrCategory: family,
      ...(b
        ? { auraAtMiss: { name: b.name, srcName: b.srcName, srcId: b.srcId } }
        : {}),
    };
  };

  // GH #105: an "avoided" CC that nonetheless landed on the player is not an
  // avoidance — both paths below ask this one predicate. The landed aura may
  // carry a different id than the cast (Holy Word: Chastise 88625 → stun
  // 200200, Ring of Frost 113724 → 82691, Maim, Mortal Coil), so the same
  // English name within the window counts too (29 landed CCs had rendered as
  // "did not land" on id alone). A cast logged onto a Grounding Totem can
  // still land on its shaman (Mortal Coil, S2 archive 2026-08-18, dispelled
  // 48 ms later).
  const landedOnPlayer = (
    cast: {
      spellId?: string | null;
      spellName?: string | null;
      srcUnitId?: string;
      logLine: { timestamp: number };
    },
    /** the cast logged its own failed-control row on the player: only a
     * landing that is THIS cast's — its caster's (or the caster's summon's),
     * no later cast of it by that caster before — answers it. The rendered
     * `logged <TYPE>` line is that trigger's outcome, and the gate reads it
     * per caster at its own instant (`checkCcAvoidedLandedConsistency`). A
     * cast with no row keeps the window's any-landing reading. */
    ownTrigger = false,
    /** with `ownTrigger`: who says a landing is a later cast's, when the
     * caller knows the control's own press (`castAgainAfterGrounded`); else
     * any cast of it after `cast`'s own instant */
    castAgainBy?: (
      casts: ICombatUnit["spellCastEvents"] | undefined,
      untilMs: number,
    ) => boolean,
  ): boolean => {
    const atMs = cast.logLine.timestamp - matchStartMs;
    const castName = getEnglishSpellName(
      cast.spellId ?? "",
      cast.spellName ?? "",
    );
    // FT-T16 (D14): a control with a landing delay is matched as far after
    // the cast as it can land (`ccLandedMatchWindowMs`)
    const { beforeMs, afterMs } = ccLandedMatchWindowMs(castName);
    const sameControl = (id: string | undefined, name: string | undefined) =>
      !!id &&
      (id === cast.spellId || getEnglishSpellName(id, name ?? "") === castName);
    // a landing a LATER cast of the control by the same caster precedes is
    // that cast's (codex 20-F17-02 #1, fb198a1a r1: a trap at 53.8 s missed
    // under Phase Shift at 54.1, the next trap landed at 92.1 — inside the
    // first one's 60.5 s window, and the avoidance was lost)
    const byThisCaster = (cc: ICCInstance) =>
      cast.srcUnitId === undefined ||
      cc.sourceId === cast.srcUnitId ||
      [...enemies, ...enemyPets].some(
        (u) => u.id === cc.sourceId && u.ownerId === cast.srcUnitId,
      ) ||
      unitsById.get(cc.sourceId)?.ownerId === cast.srcUnitId;
    const laterCastOwns = (cc: ICCInstance) => {
      const src =
        unitsById.get(cc.sourceId) ??
        [...enemies, ...enemyPets].find((u) => u.id === cc.sourceId);
      const ccMs = matchStartMs + cc.atSeconds * 1000;
      if (castAgainBy) return castAgainBy(src?.spellCastEvents, ccMs);
      return (src?.spellCastEvents ?? []).some(
        (e) =>
          e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          e.logLine.timestamp > cast.logLine.timestamp &&
          e.logLine.timestamp <= ccMs &&
          !COPY_CAST_IDS.has(e.spellId ?? "") &&
          sameControl(e.spellId, e.spellName),
      );
    };
    return ccInstances.some((cc) => {
      const afterCastMs = cc.atSeconds * 1000 - atMs;
      return (
        afterCastMs >= -beforeMs &&
        afterCastMs <= afterMs &&
        sameControl(cc.spellId, cc.spellName) &&
        (!ownTrigger ||
          (byThisCaster(cc) && !laterCastOwns(cc)))
      );
    });
  };
  // …and, for a cast that logged its own failure, the seconds after it at
  // which the same caster's NEXT cast of the control landed inside the
  // gate's same-instant window — the landing `ownTrigger` leaves to the
  // later cast (user ruling 2026-10-27: the line says so,
  // `ccAvoidedRecastTag`; wide 182-5 2:36, a Cyclone IMMUNE under Nullifying
  // Shroud and the recast landing 0.87 s later printed in one second)
  const recastLandedAfterS = (
    cast: {
      spellId?: string | null;
      spellName?: string | null;
      srcUnitId?: string;
      logLine: { timestamp: number };
    },
    /** the line's own stamp (T112: its miss row, else the hit) — the
     *  offset is read from the second the line prints, as the renderer
     *  and the gate read it (codex 85-tk-N-T112-1 #1) */
    fromMs: number = cast.logLine.timestamp,
  ): number | undefined => {
    const atMs = fromMs - matchStartMs;
    const castName = getEnglishSpellName(
      cast.spellId ?? "",
      cast.spellName ?? "",
    );
    // the same-instant window the gate reads a `logged` line with (a trap's
    // 60 s landing window would name a recast half a minute on)
    const afterMs = CC_LANDED_MATCH_WINDOW_MS;
    const sameControl = (id: string | undefined, name: string | undefined) =>
      !!id &&
      (id === cast.spellId || getEnglishSpellName(id, name ?? "") === castName);
    const castsAfter = (sourceId: string) => {
      const src =
        unitsById.get(sourceId) ??
        [...enemies, ...enemyPets].find((u) => u.id === sourceId);
      return (src?.spellCastEvents ?? []).filter(
        (e) =>
          e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          e.logLine.timestamp > cast.logLine.timestamp &&
          !COPY_CAST_IDS.has(e.spellId ?? "") &&
          sameControl(e.spellId, e.spellName),
      );
    };
    const hit = ccInstances
      .filter((cc) => {
        const afterCastMs = cc.atSeconds * 1000 - atMs;
        const ccMs = matchStartMs + cc.atSeconds * 1000;
        return (
          afterCastMs > 0 &&
          afterCastMs <= afterMs &&
          sameControl(cc.spellId, cc.spellName) &&
          (cast.srcUnitId === undefined || cc.sourceId === cast.srcUnitId) &&
          castsAfter(cc.sourceId).some((e) => e.logLine.timestamp <= ccMs)
        );
      })
      .sort((a, b) => a.atSeconds - b.atSeconds)[0];
    return hit === undefined
      ? undefined
      : Math.round((hit.atSeconds * 1000 - atMs) / 100) / 10;
  };

  // FT-T16 D15 "3c" (user approval 2026-10-10): the log's own SPELL_MISSED
  // row for an avoided cast, when it wrote one — 2c6e85ec r6 0:40, Hammer of
  // Justice's SUCCESS and its `IMMUNE` miss on the druid share a millisecond,
  // and the line said only "did not land". The row is the cast's by the rule
  // the cast lines tag our own controls with (`missBelongsToCast`: the
  // latest cast of that spell before it, by that caster), under the cast's
  // id or one of its effect auras, and of a type that says the control
  // failed (`CONTROL_FAILED_MISS_TYPES` — never ABSORB). A control that lands
  // seconds after its cast is looked for as far as it can land, the window
  // `landedOnPlayer` above gives it (WP-I, `ccLandedMatchWindowMs`). The row
  // must come from the casting enemy or one of its summons (a totem pulses
  // under its own GUID); anything else keeps "did not land".
  const loggedMissRowOf = (
    enemy: ICombatUnit,
    cast: { spellId: string; srcUnitId: string; timestamp: number },
    castName: string,
  ): IMissEvent | undefined => {
    const family = castAndEffectIds(cast.spellId);
    // the casts a later one of which takes the row: the caster's own casts
    // of the control's family, not its own id only (fact4 D16, 353ad51a r3
    // 0:55: the Snowdrift press 389794, and its effect casts 389823 /
    // 390171 at 0:57, each claimed the one 0:57.578 IMMUNE row — three
    // lines); a summon's casts by id, as before (a Capacitor Totem's own
    // 118905 pulse is the press's hit, one avoidance stamped with the press
    // — `takeGroundHit`)
    const ownFamily = (e: ICombatUnit["spellCastEvents"][number]) =>
      !!e.spellId &&
      !COPY_CAST_IDS.has(e.spellId) &&
      (family.has(e.spellId) || castAndEffectIds(e.spellId).has(cast.spellId));
    const sameSpellCastMs = [
      ...enemy.spellCastEvents.filter(
        (e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS && ownFamily(e),
      ),
      ...(enemy.petSpellCastEvents ?? []).filter(
        (e) =>
          e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          e.spellId === cast.spellId,
      ),
    ].map((e) => e.logLine.timestamp);
    const afterMs = Math.max(
      CAST_MISS_WINDOW_MS,
      ccLandedMatchWindowMs(castName).afterMs,
    );
    const fromCaster = (srcId: string) =>
      srcId === enemy.id ||
      srcId === cast.srcUnitId ||
      enemyPets.some((p) => p.id === srcId && p.ownerId === enemy.id);
    return (player.missesIn ?? []).find(
      (m) =>
        CONTROL_FAILED_MISS_TYPES.has(m.missType) &&
        m.spellId !== undefined &&
        family.has(m.spellId) &&
        // a miss of the family's SNARE copy is no control failing (fact4
        // D51 / D56: Metamorphosis' 247121, DB2 mechanic 11, IMMUNE on a
        // paladin while its stun 200166 went on pets only)
        ccMechanicOf(m.spellId) !== SNARED_MECHANIC &&
        // …nor one of a control the game never puts on a player (fact6
        // D19 / D20: the 200166 landing's IMMUNE row is its damage)
        controlReachesPlayers(m.spellId) &&
        fromCaster(m.srcUnitId) &&
        missBelongsToCast(
          sameSpellCastMs,
          cast.timestamp,
          m.timestamp,
          afterMs,
        ),
    );
  };

  /** F20 D28 residual (605 cap-int, 2026-10-28): a go-off belongs to this
   * press only until the caster presses the control again — a Freezing
   * Trap's 60.5 s landing window reached the NEXT trap's landing (90c01e7f
   * r3: the 1:17 trap caught the priest 47 yd from the paladin; the 2:15
   * trap's landing 4.4 yd from him credited his Blessing of Freedom). The
   * caster's own press row (`COPY_CAST_IDS` excluded); a summon's pulse
   * (Capacitor Totem 118905) is the press's effect, no new press. */
  const nextPressOfControlMs = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
    family: ReadonlySet<string>,
  ): number => {
    const castMs = cast.logLine.timestamp;
    let next = Infinity;
    for (const e of enemy.spellCastEvents) {
      if (e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      if (!e.spellId || !family.has(e.spellId)) continue;
      if (COPY_CAST_IDS.has(e.spellId)) continue;
      const t = e.logLine.timestamp;
      if (t > castMs && t < next) next = t;
    }
    return next;
  };

  /**
   * The instant a control cast at / around the player hit them, for the
   * avoidance-aura test (fact1215 R6, 2026-10-18): an instant control at its
   * cast; one that lands after its cast (`AOE_CC_LANDING_WINDOW_S`) at the
   * log's miss row on the player, else — for a one-pulse control (a window
   * that opens after the cast: Capacitor Totem, Sigil of Misery) — at the
   * pulse, its first landing (aura or miss row) on any unit from the caster
   * or its summons inside the window. With neither — a ring that holds
   * whoever walks in, a totem that stunned nobody — the cast is the only
   * instant the log gives, as before (the avoidance line for a totem that
   * stunned nobody stays, `ccAvoidedLandingDelay.test.ts`).
   * 06aa443c: Capacitor Totem cast 0:59.449 in the owner's Nullifying Shroud
   * (to 1:01.153), pulse 1:01.444 — the line said "Shroud active"; 06aa443c
   * r3: the IMMUNE row on the owner was at the 2:56 pulse, the line at the
   * 2:54 cast.
   */
  /** A ground control's first landing — an APPLIED of its own family or a
   * failed-control miss row — from its caster (or the caster's summon) on
   * any unit, within its landing window (else 12 s) after the cast. */
  const firstGoOffMs = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
  ): number | undefined => {
    if (!cast.spellId) return undefined;
    const family = castAndEffectIds(cast.spellId);
    const fromCaster = (srcId: string) =>
      srcId === enemy.id ||
      srcId === cast.srcUnitId ||
      enemyPets.some((p) => p.id === srcId && p.ownerId === enemy.id);
    const castMs = cast.logLine.timestamp;
    const toMs =
      castMs + (AOE_CC_LANDING_WINDOW_S[cast.spellId]?.toS ?? 12) * 1000;
    // a delayed control goes off no earlier than its window opens (codex
    // 20-G167-10 #2: an older totem's pulse 0.5 s after this press vetoed
    // the Roll that dodged this one)
    const fromMs =
      castMs +
      Math.max(0, AOE_CC_LANDING_WINDOW_S[cast.spellId]?.fromS ?? 0) * 1000;
    // … and this press's, not another's (`goOffBelongsToCast`)
    const ours = (ms: number, src: string) =>
      goOffBelongsToCast(enemy, cast, family, ms, src);
    let first: number | undefined;
    for (const u of unitsById.values())
      for (const r of [
        ...(u.auraEvents ?? []).filter(
          (a) => a.logLine.event === LogEvent.SPELL_AURA_APPLIED,
        ),
        ...(u.missesIn ?? []).filter((m) =>
          CONTROL_FAILED_MISS_TYPES.has(m.missType),
        ),
      ]) {
        if (!r.spellId || !family.has(r.spellId)) continue;
        if (!fromCaster(r.srcUnitId)) continue;
        if (r.timestamp < fromMs || r.timestamp > toMs) continue;
        if (!ours(r.timestamp, r.srcUnitId)) continue;
        if (first === undefined || r.timestamp < first) first = r.timestamp;
      }
    // …or the summon's own pulse row: a Capacitor Totem's 118905 is written
    // as the totem's SPELL_CAST_SUCCESS when it goes off, whether or not it
    // caught anyone (fact5 D20, e38f41c9 r0 0:38.26: a feather pressed 1.4 s
    // after the pulse was credited with dodging it)
    // — on the summon unit, or folded into its owner's summon rows (codex
    // 20-G167-05 #2: a totem not in `enemyPets` timed the hit but not the
    // go-off, and a Roll a second after the pulse was credited)
    for (const c of [
      ...enemyPets
        .filter((p) => p.ownerId === enemy.id)
        .flatMap((p) => p.spellCastEvents ?? []),
      ...(enemy.petSpellCastEvents ?? []),
    ]) {
      if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      if (!c.spellId || !family.has(c.spellId)) continue;
      const t = c.logLine.timestamp;
      if (t < fromMs || t > toMs) continue;
      if (!ours(t, c.srcUnitId)) continue;
      if (first === undefined || t < first) first = t;
    }
    return first;
  };
  type IPulse = { ms: number; line: number | undefined; src: string };
  const pulseByCast = new Map<string, Map<number, IPulse>>();
  /** Each press's own pulse, for a delayed control (a landing window that
   * opens after the cast, `AOE_CC_LANDING_WINDOW_S` `fromS` > 0): the casts
   * of the spell, in order, each take the earliest landing (an APPLIED or a
   * miss row of its family, from the caster or its summons) inside its own
   * window that an earlier cast has not taken (codex 20-F15-21: totems at
   * 10 s and 12 s both read the 12 s pulse; 20-F15-28 / 34: a window cut at
   * the next cast lost the first totem's own pulse). Keyed by cast ms; the
   * one pulse-ownership reading — `controlHitInstant` reads its instant from
   * it and the go-off readers (`goOffBelongsToCast`) its owner. */
  /** Is a row (its ms, its source) part of this pulse? Its own ms, or its
   * own source's rows up to PULSE_ROWS_SPREAD_MS after it — or the
   * caster's own: a row written with the owner as source names no summon,
   * so it is the pulse it trails (codex 20-G167-13; every Static Charge row
   * in a 40-file sample carries the totem's GUID). */
  const inPulse = (
    pulse: IPulse,
    rowMs: number,
    rowSrc: string | undefined,
    ownerId: string,
  ): boolean =>
    rowMs === pulse.ms ||
    (rowSrc !== undefined &&
      (rowSrc === pulse.src || rowSrc === ownerId) &&
      rowMs > pulse.ms &&
      rowMs <= pulse.ms + PULSE_ROWS_SPREAD_MS);
  const pulseAssignment = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
  ): Map<number, IPulse> => {
    const landing = cast.spellId
      ? AOE_CC_LANDING_WINDOW_S[cast.spellId]
      : undefined;
    if (!cast.spellId || !landing || landing.fromS <= 0) return new Map();
    const key = `${enemy.id}:${cast.spellId}`;
    let assigned = pulseByCast.get(key);
    if (assigned) return assigned;
    assigned = new Map();
    const family = castAndEffectIds(cast.spellId);
    const fromCaster = (srcId: string) =>
      srcId === enemy.id ||
      srcId === cast.srcUnitId ||
      enemyPets.some((p) => p.id === srcId && p.ownerId === enemy.id);
    const casts = [
      ...enemy.spellCastEvents,
      ...(enemy.petSpellCastEvents ?? []),
    ]
      .filter(
        (e) =>
          e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          e.spellId === cast.spellId,
      )
      .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
    const landings: IPulse[] = [];
    for (const u of unitsById.values())
      for (const r of [
        ...(u.auraEvents ?? []).filter(
          (a) => a.logLine.event === LogEvent.SPELL_AURA_APPLIED,
        ),
        ...(u.missesIn ?? []),
      ]) {
        if (!r.spellId || !family.has(r.spellId)) continue;
        if (!fromCaster(r.srcUnitId)) continue;
        landings.push({
          ms: r.timestamp,
          line: r.logLine?.lineIndex,
          src: r.srcUnitId,
        });
      }
    // a summon's own row of the control at its pulse — Capacitor Totem's
    // 118905 — is the go-off too, logged before the stun it applies (GH
    // #167, 533229d9 r6 1:15: the press's hit read the stun's ms, 1 ms after
    // the totem's row, so the sweep's same-ms dedupe kept both and one
    // pulse printed two `[CC AVOIDED?]` lines; a pulse that landed on no
    // one has only this row to time it). The parser folded it into this
    // caster's summon rows, which is its ownership.
    for (const e of enemy.petSpellCastEvents ?? [])
      if (
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        e.spellId &&
        e.spellId !== cast.spellId &&
        family.has(e.spellId)
      )
        landings.push({
          ms: e.logLine.timestamp,
          line: e.logLine.lineIndex,
          src: e.srcUnitId,
        });
    landings.sort((a, b) => a.ms - b.ms);
    let takenUpTo = -Infinity;
    const taken = new Set<IPulse>();
    for (const c of casts) {
      const cMs = c.logLine.timestamp;
      const hit = landings.find(
        (l) =>
          l.ms > takenUpTo &&
          !taken.has(l) &&
          l.ms >= cMs + landing.fromS * 1000 &&
          l.ms <= cMs + landing.toS * 1000,
      );
      if (hit) {
        assigned.set(cMs, hit);
        // one pulse lands on several units in one ms: all of it is taken
        takenUpTo = hit.ms;
        // …and so are the rows its source logged just after it — the
        // summon's go-off, then the auras / misses it put on each unit
        // (`inPulse`, codex 20-G167-05 #1); another source's rows in that
        // span are another pulse (20-G167-10 #1)
        for (const l of landings)
          if (inPulse(hit, l.ms, l.src, enemy.id)) taken.add(l);
      }
    }
    pulseByCast.set(key, assigned);
    return assigned;
  };
  const controlHitInstant = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
    missRow: IMissEvent | undefined,
  ): { ms: number; line: number | undefined; isMissRow: boolean } => {
    const landing = cast.spellId
      ? AOE_CC_LANDING_WINDOW_S[cast.spellId]
      : undefined;
    const atCast = {
      ms: cast.logLine.timestamp,
      line: cast.logLine.lineIndex,
      isMissRow: false,
    };
    if (!landing) return atCast;
    if (missRow)
      return {
        ms: missRow.timestamp,
        line: missRow.logLine?.lineIndex,
        isMissRow: true,
      };
    if (landing.fromS <= 0) return atCast;
    const pulse = pulseAssignment(enemy, cast).get(cast.logLine.timestamp);
    return pulse
      ? { ms: pulse.ms, line: pulse.line, isMissRow: false }
      : atCast;
  };

  /** Does a go-off row at `rowMs` (of `family`, from the caster or its
   * summons) belong to this press? A pulse `pulseAssignment` gives to a
   * press is that press's — this one's or another's (codex 20-F20-15 P2:
   * totems at 10 s / 12 s, the first one's 12 s pulse logged in the second
   * press's ms; cut at that press, the first totem "never went off"). Any
   * other row is this press's only until the caster presses the control
   * again (`nextPressOfControlMs`, F20 D28 residual: a trap's 60.5 s window
   * reached the next trap's landing). */
  const goOffBelongsToCast = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
    family: ReadonlySet<string>,
    rowMs: number,
    rowSrc: string | undefined,
  ): boolean => {
    const castMs = cast.logLine.timestamp;
    for (const [ownerMs, pulse] of pulseAssignment(enemy, cast))
      if (inPulse(pulse, rowMs, rowSrc, enemy.id)) return ownerMs === castMs;
    return rowMs < nextPressOfControlMs(enemy, cast, family);
  };

  /** The summon this cast put down (its SPELL_SUMMON within the cast's
   * instant, a unit the caster owns) was killed (`nonPlayerUnitKill`, the
   * [UNIT DESTROYED] predicate) before it went off: before the cast's
   * landing window opened (`AOE_CC_LANDING_WINDOW_S`, `fromS` > 0), or
   * before the pulse `pulseAssignment` gives the cast — with none, before
   * the window closed (fact10 D10, 11890839 1:35: a Capacitor Totem killed
   * 1.644 s after its summon, past the 1.5 s opening and before its ~2 s
   * pulse, logged no row and was read as a control that did not land). */
  /** When a delayed control (`AOE_CC_LANDING_WINDOW_S`, `fromS` > 0) goes
   * off: the pulse `pulseAssignment` gives the cast, never before its landing
   * window opens — with none, the window's close. Undefined for a control
   * that lands at its cast. */
  const delayedControlGoesOffMs = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
  ): number | undefined => {
    const landing = cast.spellId
      ? AOE_CC_LANDING_WINDOW_S[cast.spellId]
      : undefined;
    if (!landing || landing.fromS <= 0) return undefined;
    const castMs = cast.logLine.timestamp;
    const opensMs = castMs + landing.fromS * 1000;
    return Math.max(
      opensMs,
      pulseAssignment(enemy, cast).get(castMs)?.ms ??
        castMs + landing.toS * 1000,
    );
  };

  const summonKilledBeforeLanding = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
  ): boolean => {
    const goesOffMs = delayedControlGoesOffMs(enemy, cast);
    if (goesOffMs === undefined) return false;
    const castMs = cast.logLine.timestamp;
    return enemyPets.some((u) => {
      if (u.ownerId !== enemy.id) return false;
      const at = summonedAtMs(u);
      if (at === null || at < castMs - 100 || at > castMs + 500) return false;
      const kill = nonPlayerUnitKill(u);
      return kill !== null && kill.timestamp < goesOffMs;
    });
  };

  /** The cast's control (its own id or an effect aura of it, from the
   * caster or its summons) went on a unit other than the player inside the
   * cast's landing match window (`ccLandedMatchWindowMs`) that is this
   * press's own (`goOffBelongsToCast`): each such unit and the instant it
   * went on. */
  const landingsOnOtherUnits = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
  ): Array<{ unit: ICombatUnit; ms: number }> => {
    const out: Array<{ unit: ICombatUnit; ms: number }> = [];
    if (!cast.spellId) return out;
    const family = castAndEffectIds(cast.spellId);
    const castMs = cast.logLine.timestamp;
    const { beforeMs, afterMs } = ccLandedMatchWindowMs(
      getEnglishSpellName(cast.spellId, cast.spellName),
    );
    const fromCaster = (srcId: string) =>
      srcId === enemy.id ||
      srcId === cast.srcUnitId ||
      enemyPets.some((p) => p.id === srcId && p.ownerId === enemy.id);
    for (const u of unitsById.values()) {
      if (u.id === player.id) continue;
      // an APPLIED, or a failed-control miss row — the control went off on
      // that unit as the go-off reading (`firstGoOffMs`) has it (fact4 D66,
      // ecfb3a7f 0:38: the one Freezing Trap logged IMMUNE on the Evoker and
      // the sweep still built an avoidance for the paladin)
      for (const a of [
        ...(u.auraEvents ?? []).filter(
          (x) => x.logLine.event === LogEvent.SPELL_AURA_APPLIED,
        ),
        ...(u.missesIn ?? []).filter((m) =>
          CONTROL_FAILED_MISS_TYPES.has(m.missType),
        ),
      ]) {
        if (!a.spellId || !family.has(a.spellId)) continue;
        if (!fromCaster(a.srcUnitId)) continue;
        const d = a.timestamp - castMs;
        if (
          d >= -beforeMs &&
          d <= afterMs &&
          goOffBelongsToCast(enemy, cast, family, a.timestamp, a.srcUnitId)
        )
          out.push({ unit: u, ms: a.timestamp });
      }
    }
    return out;
  };
  const landedOnAnotherUnit = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
  ): boolean => landingsOnOtherUnits(enemy, cast).length > 0;
  /** F20 D28 (fact6, 2026-10-28; ruling: credit only within the DB2
   * radius + 2 yd): could the control that went off on another unit have
   * caught the player at all? A single-victim trap
   * (`SINGLE_VICTIM_GROUND_CC_IDS`) went off where its victim stood, so the
   * reach is radius + slack from the victim. For an area control the centre
   * is not logged; a victim stood inside its radius, so a player inside
   * radius + slack of the same spot is within 2 × radius + slack of a victim
   * at that victim's landing. 4caab013 3:14: a Freezing Trap (radius 3)
   * caught the healer 14.5 yd from the paladin, and the paladin's Divine
   * Steed was credited with dodging it. No radius or no position sample ⇒
   * no credit. */
  const inReachOfALanding = (
    enemy: ICombatUnit,
    cast: ICombatUnit["spellCastEvents"][number],
  ): boolean => {
    const radius = cast.spellId
      ? spellRadiusForCaster(enemy, cast.spellId)
      : null;
    if (radius === null) return false;
    const limit =
      (SINGLE_VICTIM_GROUND_CC_FAMILY.has(cast.spellId!) ? 1 : 2) * radius +
      GROUND_CC_AVOID_SLACK_YD;
    return landingsOnOtherUnits(enemy, cast).some(({ unit, ms }) => {
      const at = getUnitPositionAtTime(player, ms, INTERP_MAX_GAP_MS);
      const victimAt = getUnitPositionAtTime(unit, ms, INTERP_MAX_GAP_MS);
      return (
        at !== null &&
        victimAt !== null &&
        distanceBetween(at, victimAt) <= limit
      );
    });
  };

  // 1. Unified Buff & Mobility CC Avoidance (targeted and ground CCs)
  // F16 retest (2026-10-21): a ground control's press and its summon's own
  // pulse cast (Capacitor Totem 192058 → the totem's 118905, both ground
  // controls since C10) resolve to the same hit; one hit is one avoidance
  // (0d08dd90 0:18: one MISS row printed two lines). The owner's press comes
  // first in the sweep, so the kept instance carries its cast second.
  const groundHitsTaken = new Set<string>();
  /** a miss row is one control's: two casts of one family in one ms (the
   * Snowdrift effect casts 389823 + 390171) claim it once (fact4 D16) */
  const missRowsTaken = new Set<IMissEvent>();
  const takeMissRow = (m: IMissEvent | undefined): boolean => {
    if (!m) return true;
    if (missRowsTaken.has(m)) return false;
    missRowsTaken.add(m);
    return true;
  };
  const takeGroundHit = (enemyId: string, hitMs: number): boolean => {
    const key = `${enemyId}:${hitMs}`;
    if (groundHitsTaken.has(key)) return false;
    groundHitsTaken.add(key);
    return true;
  };
  let carriedOutKeys: Set<string> | undefined;
  const carriedOutReflectKeys = (): Set<string> =>
    (carriedOutKeys ??= new Set(
      [
        ...commandReflectRows(
          Object.values(combat.units ?? {}) as ICombatUnit[],
        ).carriedOut,
      ].map((r) => `${r.srcUnitId}@${r.timestamp}#${r.spellId}`),
    ));
  for (const enemy of enemies) {
    // F134: include the enemy's pet/guardian casts so a whiffed pet CC (Water Elemental Freeze,
    // Felhunter Spell Lock, Succubus Seduction, Hunter-pet Intimidation) is credited as an avoidance.
    // Landed CC is already counted aura-side in ccInstances, so this only affects the avoided numerator.
    // fact4 D8: an owner's command to the pet (Command Demon) is no control
    // of its own — the pet's cast is (`petCommands`, the CC USE reading)
    const commands = petCommands(enemy, combat).commandRows;
    for (const cast of [
      ...enemy.spellCastEvents.filter(
        (e) => !commands.has(`${e.logLine.timestamp}|${e.spellId}`),
      ),
      ...(enemy.petSpellCastEvents ?? []),
    ]) {
      // a row that is no press (`COPY_CAST_IDS`: a channel's per-target
      // pulse — Snowdrift 389823 / 390171) is its press's effect
      if (cast.spellId && COPY_CAST_IDS.has(cast.spellId)) continue;
      if (cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      if (
        !cast.spellId ||
        (!isControlCast(cast.spellId) && !isGroundCc(cast.spellId))
      )
        continue;

      const isTargeted =
        cast.destUnitId === player.id || cast.destUnitName === player.name;
      const isGroundCC = isGroundCc(cast.spellId);
      // fact2 (2026-10-20): an untargeted area control (Psychic Scream,
      // Intimidating Shout — no destination on the cast row) that logged a
      // failed-control miss on the player reached them and was avoided
      // (0b72c44e 1:05: Psychic Scream MISS on the healer under Phase Shift,
      // no line, while the 2:26 Ring of Frost under the same buff had one).
      // Only the buff path below can explain it — the miss row proves it
      // was in reach, so no mobility press dodged it.
      const untargetedMissOnPlayer =
        !isTargeted &&
        !isGroundCC &&
        (!cast.destUnitId || cast.destUnitId === "0000000000000000") &&
        loggedMissRowOf(
          enemy,
          {
            spellId: cast.spellId,
            srcUnitId: cast.srcUnitId,
            timestamp: cast.logLine.timestamp,
          },
          getEnglishSpellName(cast.spellId, cast.spellName),
        ) !== undefined;

      if (isTargeted || isGroundCC || untargetedMissOnPlayer) {
        const castTimeMs = cast.logLine.timestamp;
        const ccSpellName = getEnglishSpellName(cast.spellId, cast.spellName);
        const missRow = loggedMissRowOf(
          enemy,
          {
            spellId: cast.spellId,
            srcUnitId: cast.srcUnitId,
            timestamp: castTimeMs,
          },
          ccSpellName,
        );
        // an owner's command its pet carried out: the pet's row is the
        // fact, stated by the pet's [REFLECTED] line — the owner's REFLECT
        // row is dropped, as `reflectedSpells` drops it, also when no pet
        // cast row made it a command row above (codex 85-tk-L-T120-2g)
        if (
          missRow?.missType === "REFLECT" &&
          carriedOutReflectKeys().has(
            `${missRow.srcUnitId}@${missRow.timestamp}#${missRow.spellId}`,
          )
        )
          continue;
        if (!landedOnPlayer(cast, missRow !== undefined)) {
          const loggedMissType = missRow?.missType;
          // Single-source predicate (2026-08-07, shared-predicate rule / CC
          // avoidance gating IS the spec): school gate (magic-only immunity
          // cannot explain a physical CC), Druid-form gate (forms only credited
          // for Polymorph/Hex, never another targeted CC or a ground CC — H14),
          // and the ground-vs-targeted mobility gate all live in
          // applicableCCAvoidanceIds; this sweep only asks membership, it does
          // not re-derive any of the three gates itself.
          const applicableIds = applicableCCAvoidanceIds(
            cast.spellId,
            ccSpellName,
          );

          // fact2 R6 (2026-10-20): a delayed control whose summon was killed
          // before its landing window opened never went off — nothing was
          // avoided (0deb726b 0:12: the Capacitor Totem died 1.1 s after its
          // summon, and the paladin's Divine Steed was credited)
          if (!missRow && summonKilledBeforeLanding(enemy, cast)) continue;
          // …nor did one that would go off only after the round ended
          // (`roundEndMs`): the round's end censored it, and nothing was
          // avoided (GH #225 B5, pipeline T375 — 3c8cd2a3 r0: a Capacitor
          // Totem summoned at 2:57.627, the round over at 2:58.663, its
          // landing window opening 2:59.13, read `did not land; Angel's
          // Feather (own) active`)
          // The instant read is the one the control would have hit at: its
          // miss row, else a delayed control's go-off, else its cast — so a
          // miss logged after the round's end, or a summon's own pulse cast
          // there, is no avoidance either (codex 85-tk-L7-T375-1 #5: a
          // Capacitor Totem's pulse missed at 62.008 s under Bladestorm, the
          // round over at 61.000 s)
          {
            const wouldHitMs =
              missRow?.timestamp ??
              delayedControlGoesOffMs(enemy, cast) ??
              cast.logLine.timestamp;
            if (wouldHitMs > roundEnd) continue;
          }
          // fact2 (2026-10-20): an untargeted / ground control that went
          // off on ANOTHER unit and logged no miss on this player caught
          // someone else. A player in it under an immunity logs the miss
          // (06aa443c r3: the IMMUNE row at the pulse), so no immunity-type
          // buff explains it — only a reposition that may have carried the
          // player out of it (605 after C10 resolved trap / totem casts to
          // their auras: 198 of 402 new Freezing Trap lines and 134 of 206
          // Capacitor Totem lines named a control that landed on a
          // teammate). One that landed on nobody keeps its line
          // (`ccAvoidedLandingDelay.test`).
          const wentOffElsewhere =
            !isTargeted && !missRow && landedOnAnotherUnit(enemy, cast);
          // F20 D28: … and only a player it could have caught avoided it
          // (buff and mobility credit alike)
          if (wentOffElsewhere && !inReachOfALanding(enemy, cast)) continue;
          // A. Buff-Based Avoidance — read at the instant the control hit
          // the player (`controlHitInstant`), not at a delayed control's cast
          const hit = controlHitInstant(enemy, cast, missRow);
          // …and the line is stamped at the log's own failed-control row
          // when there is one, whatever kind of control it is (pipeline
          // T112, fact13 D8: a Song of Chi-Ji — a travelling control, no
          // landing window — cast at 1:38.03 logged IMMUNE on its target at
          // 1:39.59 and was stamped 1:38, while its IMMUNE on another player
          // printed at that row, 1:41). The avoidance is still read at
          // `hit`: an aura the control consumed (Psychic Shroud, Phase
          // Shift, Spell Reflection) is gone by the row of a control with no
          // landing window
          const stampMs = missRow ? missRow.timestamp : hit.ms;
          // fact7 D65: a control with no target and no miss row on the
          // player says nothing of them, and all the sweep can credit then
          // is a move — which a player held by a hard control did not make
          // (6ab51f91 0:10: a trap that landed on nobody, credited to the
          // Divine Steed of a paladin inside Cyclone). Its line stays for a
          // player who could move (`ccAvoidedLandingDelay.test`).
          if (!isTargeted && !missRow && hardCcAuraAt(player, enemyIds, hit.ms))
            continue;
          const activeBuff = avoidanceBuffsAt(
            hit.ms,
            hit.line,
            hit.isMissRow,
          ).find(
            (b) =>
              applicableIds.has(b.spellId) &&
              avoidanceExplainsMissType(b.spellId, loggedMissType) &&
              (!wentOffElsewhere ||
                REPOSITIONING_SPELL_IDS.has(b.spellId) ||
                REPOSITIONING_NAMES.has(b.name)),
          );
          if (activeBuff) {
            if (isGroundCC && !takeGroundHit(enemy.id, hit.ms)) continue;
            if (!takeMissRow(missRow)) continue;
            const entry: ICCAvoidedInstance = {
              atSeconds: (stampMs - matchStartMs) / 1000,
              castAtSeconds: (castTimeMs - matchStartMs) / 1000,
              spellId: cast.spellId,
              spellName: ccSpellName,
              avoidanceSpellName: activeBuff.name,
              avoidanceSpellId: activeBuff.spellId,
              avoidanceSourceName: activeBuff.srcName || undefined,
              avoidanceSourceId: activeBuff.srcId || undefined,
              sourceName: enemy.name,
              // the event's own caster (fact4 D2 / D34): a pet or guardian
              // cast — folded into its owner's sweep (F134) — resolves to
              // "X's pet" through its GUID (`actorLabel`); the owner's name
              // and spec stay the instance's
              sourceId: cast.srcUnitId || enemy.id,
              sourceSpec: enemySpecMap.get(enemy.id) ?? "Unknown",
              ...(loggedMissType ? { loggedMissType } : {}),
              ...(missRow
                ? {
                    missMs: missRow.timestamp,
                    missSrcId: missRow.srcUnitId,
                  }
                : {}),
              ...(missRow && recastLandedAfterS(cast, stampMs) !== undefined
                ? { recastLandedAfterS: recastLandedAfterS(cast, stampMs) }
                : {}),
            };
            ccAvoidedInstances.push(onMissRow(entry, missRow));
            continue; // Avoid double counting
          }

          // B. Mobility-Based Avoidance — never for a control that logged a
          // failed-control miss on the player: the miss row proves it
          // reached them, so no repositioning dodged it (fact3 D9, 12d734cd
          // 2:07: a Freezing Trap IMMUNE on the evoker credited to a Hover
          // pressed 0.25 s after the miss)
          if (untargetedMissOnPlayer || missRow) {
            // the IMMUNE row is still a fact the timeline states, with
            // whatever cause the log shows (the renderer's B17a reading)
            // T120 (fact12 retest, f22d547e 1:35): every failed-control miss
            // type, not IMMUNE alone — a Hammer of Justice logged MISS under
            // the owner's Searing Glare on its caster had no line
            if (
              missRow &&
              (missRow.missType === "IMMUNE" ||
                missRow.logLine?.event === LogEvent.SPELL_MISSED) &&
              (!isGroundCC || takeGroundHit(enemy.id, hit.ms)) &&
              takeMissRow(missRow)
            )
              ccImmuneUncredited.push(
                onMissRow(
                  {
                    atSeconds: (stampMs - matchStartMs) / 1000,
                    castAtSeconds: (castTimeMs - matchStartMs) / 1000,
                    spellId: cast.spellId,
                    spellName: ccSpellName,
                    sourceName: enemy.name,
                    // fact4 D2 / D34: the event's own caster — a pet or guardian
                    // resolves to "X's pet" through its GUID (`actorLabel`)
                    sourceId: cast.srcUnitId || enemy.id,
                    missMs: missRow.timestamp,
                    missType: missRow.missType,
                    ...missCausesOf(missRow, cast.spellId),
                    ...(recastLandedAfterS(cast, stampMs) !== undefined
                      ? { recastLandedAfterS: recastLandedAfterS(cast, stampMs) }
                      : {}),
                  },
                  missRow,
                ),
              );
            continue;
          }
          // corpusFactScan2 immuneCause notUp:inResolveWindow (2026-10-22):
          // a ground control that went off — its first landing (aura or
          // miss row) from the caster on ANY unit after the cast — was not
          // dodged by a move pressed after it: 12 of 30 such credits
          // (Capacitor Totem's pulse 2.0 s after the cast, a move at 2.4–
          // 3.1 s; a Freezing Trap that caught a teammate 0.2–0.7 s before
          // the Roll / Shadowmeld). With no landing logged the ±1.5 s
          // reading stands (the trap nobody stepped on: 8, undecidable).
          const goOffMs = isGroundCC ? firstGoOffMs(enemy, cast) : undefined;
          // T547 (GH #268 C; user 2026-12-08: "只修光环已结束的"): a move
          // that put an aura on the player, pressed before the control hit,
          // whose aura was over by then did not carry them out of it — the
          // line would read "<move> active" for an aura already gone
          // (1215 1e2d3b73 r0 1:07: a Wild Charge over 0.29 s before the
          // Freezing Trap sprang; 605 b4473d67 r0 2:52: Shadowmeld over 0.18 s before a Capacitor
          // Totem's pulse). Read at the go-off, else at the hit of a control
          // that is not a ground one; a ground control that caught nobody
          // has no hit instant, and a press after the hit keeps the
          // `pressed +N.Ns` reading (user ruling 2026-10-27).
          const auraJudgeMs = goOffMs ?? (isGroundCC ? undefined : hit.ms);
          const mobilityAuraOverBeforeHit = (e: {
            spellId?: string | null;
            logLine: { timestamp: number };
          }): boolean => {
            if (auraJudgeMs === undefined) return false;
            if (e.logLine.timestamp > auraJudgeMs) return false;
            const aura = mobilityPressAura(
              player,
              e,
              (src) =>
                src === player.id ||
                unitsById.get(src ?? "")?.ownerId === player.id,
            );
            return aura !== undefined && aura.untilMs < auraJudgeMs;
          };
          const mobilityCast = player.spellCastEvents.find(
            (e) =>
              e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              e.spellId &&
              REPOSITIONING_SPELL_IDS.has(e.spellId) &&
              // near the instant it hit (`controlHitInstant`, R6): a
              // delayed control is dodged at its pulse, not at its cast
              Math.abs(e.logLine.timestamp - hit.ms) <= 1500 &&
              (goOffMs === undefined || e.logLine.timestamp <= goOffMs) &&
              // a target-bound mobility must have gone on the avoiding
              // player themselves (triage other F-O13)
              (!TARGET_BOUND_MOBILITY_IDS.has(e.spellId) ||
                !e.destUnitId ||
                e.destUnitId === "0000000000000000" ||
                e.destUnitId === player.id) &&
              // the control's own eligibility while choosing, so an
              // ineligible move does not end the search (codex
              // 85-tk-L11-T547-1 #4)
              applicableIds.has(e.spellId) &&
              !mobilityAuraOverBeforeHit(e),
          );
          if (
            mobilityCast &&
            mobilityCast.spellId &&
            applicableIds.has(mobilityCast.spellId) &&
            (!isGroundCC || takeGroundHit(enemy.id, hit.ms))
          ) {
            // the judged instant of a credited line only, and none for two
            // credited lines of one key that were judged apart (codex
            // 85-tk-L11-T547-1b #2: an uncredited second Polymorph in the
            // same second overwrote the credited one's instant)
            if (auraJudgeMs !== undefined) {
              const key = mobilityAuraJudgeKey(
                player.id,
                ccSpellName,
                toRenderSecond((hit.ms - matchStartMs) / 1000),
              );
              const prev = mobilityAuraJudgeMs[key];
              mobilityAuraJudgeMs[key] =
                prev === undefined || prev === auraJudgeMs ? auraJudgeMs : NaN;
            }
            ccAvoidedInstances.push({
              atSeconds: (hit.ms - matchStartMs) / 1000,
              castAtSeconds: (castTimeMs - matchStartMs) / 1000,
              spellId: cast.spellId,
              spellName: ccSpellName,
              avoidanceSpellName:
                REPOSITIONING_SPELL_IDS.get(mobilityCast.spellId) ?? "",
              avoidanceSpellId: mobilityCast.spellId,
              avoidanceSourceName: player.name,
              // a ground control that went off was hit at its go-off, which
              // the press preceded (above) — `hit.ms` is its placement
              // (codex 20-G3 #3: a Chi Torpedo 1.3 s after a Ring of Frost
              // was placed, 2.4 s before its first freeze)
              ...(goOffMs === undefined &&
              mobilityCast.logLine.timestamp - hit.ms >=
                MOBILITY_PRESSED_AFTER_MIN_MS
                ? {
                    avoidancePressedAfterS:
                      Math.round(
                        (mobilityCast.logLine.timestamp - hit.ms) / 100,
                      ) / 10,
                  }
                : {}),
              sourceName: enemy.name,
              // the event's own caster (fact4 D2 / D34): a pet or guardian
              // cast — folded into its owner's sweep (F134) — resolves to
              // "X's pet" through its GUID (`actorLabel`); the owner's name
              // and spec stay the instance's
              sourceId: cast.srcUnitId || enemy.id,
              sourceSpec: enemySpecMap.get(enemy.id) ?? "Unknown",
              ...(loggedMissType ? { loggedMissType } : {}),
            });
          }
        }
      }
    }
  }

  // 1b. corpusFactScan2 immunityTableForward (b42, 2026-10-22): an IMMUNE
  // control row whose cast the sweep above never walks — a control riding a
  // non-control cast (Garrote's silence 1330 off Garrote 703: 21 of the 48
  // left), a secondary target of an area control, a hunter's Spider Venom —
  // is still a row on the player. Each one no instance above already states
  // (same control by name, within 1 s), from an enemy or its summon.
  const enemyIdSet = new Set(enemies.map((e) => e.id));
  const ownerEnemyOf = (srcId: string): ICombatUnit | undefined =>
    enemies.find((e) => e.id === srcId) ??
    enemies.find((e) => e.id === unitsById.get(srcId)?.ownerId);
  for (const m of player.missesIn ?? []) {
    // T120: every failed-control miss type (`CONTROL_FAILED_MISS_TYPES`);
    // another type than IMMUNE only off a direct SPELL_MISSED — a periodic
    // miss is a tick of a control that landed (Lightning Lasso's MISS
    // mid-stun; codex 85-tk-L-T120-1 #2)
    if (!CONTROL_FAILED_MISS_TYPES.has(m.missType) || !m.spellId) continue;
    const otherType = m.missType !== "IMMUNE";
    if (otherType && m.logLine?.event !== LogEvent.SPELL_MISSED) continue;
    // a reflected control has its own [REFLECTED] line, always printed
    // (`reflectRowStatedAsControl`): no line here (T120 605 re-capture:
    // three credited REFLECT lines beside their [REFLECTED] line). Any other
    // REFLECT row (a silence) is never credited to the reflect: it goes to
    // the uncredited list, whose emitter skips it when a [REFLECTED] line
    // states it (`reflectLineRowKeys` — a Silence with damage back), and
    // keeps it when none does (codex 85-tk-L-T120-2 #1, 2b #1)
    if (reflectRowStatedAsControl(m)) continue;
    // a control, or a silence (mechanic 9 — Garrote's 1330, Spider Venom:
    // no hard CC, but an IMMUNE row of one is the same fact)
    if (
      !ccSpellIds.has(m.spellId) &&
      !isControlCast(m.spellId) &&
      ccMechanicOf(m.spellId) !== 9
    )
      continue;
    // a kick's own part refused, never a control (`missRowIsKickPart`, T448:
    // Axe Toss's interrupt 347008 IMMUNE, the stun 89766 landing after it)
    if (missRowIsKickPart(m.spellId)) continue;
    // a control the game never puts on a player (fact6 D20: the
    // Metamorphosis landing 200166, in `ccSpellIds` for its NPC stun)
    if (!controlReachesPlayers(m.spellId)) continue;
    const enemy = ownerEnemyOf(m.srcUnitId);
    if (!enemy || !enemyIdSet.has(enemy.id)) continue;
    if (m.timestamp < combat.startTime) continue;
    // a row the sweep above already stated through its cast (a projectile's
    // IMMUNE 1.2 s after the cast line — b46 s2/33-5-237: one Mortal Coil,
    // two lines) is not stated again (`takeMissRow`)
    if (missRowsTaken.has(m)) continue;
    const name = getEnglishSpellName(m.spellId, m.spellName);
    // … at its stamp or at its cast: a line stamped at its own miss row
    // (T112) still states the press it came from — a Command Demon's own
    // IMMUNE rows 0.7 s before the pet's Axe Toss cast, whose IMMUNE landed
    // 1.0 s after it, are that one Axe Toss
    const stated = [...ccAvoidedInstances, ...ccImmuneUncredited].some(
      (x) =>
        x.spellName === name &&
        // the same enemy's (the instance names its owner, a pet's too):
        // another caster's failed control is its own, at the stamp as at
        // the cast — the stamp is a miss row now, up to seconds after the
        // cast the pre-T112 stamp was (codex 85-tk-N-T112-1 #2, batch
        // review 80-PIPE-84-B70d: rogue A's Cheap Shot IMMUNE at 54.1,
        // rogue B's cast-less IMMUNE at 54.8)
        x.sourceName === enemy.name &&
        [x.atSeconds, x.castAtSeconds ?? x.atSeconds].some(
          (s) => Math.abs(matchStartMs + s * 1000 - m.timestamp) <= 1000,
        ),
    );
    if (stated) continue;
    // the same control landed on them in that second: the IMMUNE row is one
    // component's (Axe Toss's interrupt under Obsidian Scales, its stun
    // landed — 149-2 1:31; a second totem pulse at stun DR Immune beside
    // the first's stun — 145-5 0:22), not the control failing
    // (checkCcAvoidedLandedConsistency)
    const landedThen = ccInstances.some(
      (c) =>
        c.spellName === name &&
        Math.abs(matchStartMs + c.atSeconds * 1000 - m.timestamp) <= 1000,
    );
    if (landedThen) continue;
    // T120 (codex 85-tk-L-T120-1 #1): a silence is no `ccInstances` entry —
    // the control's own aura put on them by that side in that second is the
    // landing, for another type than IMMUNE
    if (
      otherType &&
      (player.auraEvents ?? []).some(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          getEnglishSpellName(a.spellId ?? "", a.spellName) === name &&
          ownerEnemyOf(a.srcUnitId)?.id === enemy.id &&
          Math.abs(a.timestamp - m.timestamp) <= 1000,
      )
    )
      continue;
    // an avoidance the table explains is credited like the sweep's
    const applicableIds = applicableCCAvoidanceIds(m.spellId, name);
    const buff =
      m.missType === "REFLECT"
        ? undefined
        : avoidanceBuffsAt(m.timestamp, m.logLine?.lineIndex, true).find(
            (b) =>
              applicableIds.has(b.spellId) &&
              avoidanceExplainsMissType(b.spellId, m.missType),
          );
    const atSeconds = (m.timestamp - matchStartMs) / 1000;
    if (buff)
      ccAvoidedInstances.push(
        onMissRow(
          {
            atSeconds,
            castAtSeconds: atSeconds,
            spellId: m.spellId,
            spellName: name,
            avoidanceSpellName: buff.name,
            avoidanceSpellId: buff.spellId,
            avoidanceSourceName: buff.srcName || undefined,
            avoidanceSourceId: buff.srcId || undefined,
            sourceName: enemy.name,
            // fact4 D2 / D34: the event's own caster — a pet or guardian
            // resolves to "X's pet" through its GUID (`actorLabel`)
            sourceId: m.srcUnitId || enemy.id,
            sourceSpec: enemySpecMap.get(enemy.id) ?? "Unknown",
            loggedMissType: m.missType,
          },
          m,
        ),
      );
    else
      ccImmuneUncredited.push(
        onMissRow(
          {
            atSeconds,
            castAtSeconds: atSeconds,
            spellId: m.spellId,
            spellName: name,
            sourceName: enemy.name,
            // fact4 D2 / D34: the event's own caster — a pet or guardian
            // resolves to "X's pet" through its GUID (`actorLabel`)
            sourceId: m.srcUnitId || enemy.id,
            missMs: m.timestamp,
            missType: m.missType,
            ...missCausesOf(m, undefined),
          },
          m,
        ),
      );
  }

  // 2. Grounding Totem Redirects (only tracked on Shaman players to avoid multi-teammate duplication)
  // One credit per control the totem took, not per totem (user ruling
  // 2026-12-26, FIX-GROUNDING-CC): fresh205 round 3, one totem, a Hex at
  // 2:50 and a Cyclone at 2:52 — both went into it, and a 6 s fold credited
  // the Hex alone. The totem's own press is counted elsewhere, once.
  if (player.class === CombatUnitClass.Shaman) {
    const ownGroundingCastsMs = player.spellCastEvents
      .filter(
        (e) =>
          e.spellId === GROUNDING_TOTEM_SPELL_ID &&
          e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
      )
      .map((e) => e.logLine.timestamp);
    // T509 (533229d9 r4 0:17 / 0:58): an enemy's pet casts controls too — a
    // Warlock pet's Seduction into the totem had its `[GROUNDED]` line
    // (`groundedControls` walks every unit) and no credit here. The line
    // names the pet's owner, its `sourceId` the pet (`actorLabel`).
    for (const caster of [...enemies, ...enemyPets]) {
      const enemy = enemies.find(
        (e) => e.id === caster.id || e.id === caster.ownerId,
      );
      if (!enemy) continue;
      // F-E27: the shared redirect predicate — a cast aimed at the totem, or
      // an IMMUNE miss on it with no such cast (a trap has no destination).
      for (const g of groundingRedirectsPerControl(caster, avoidanceUnits)) {
        // the cast's control, under its own id or its effect aura's
        // (`isControlCast`; Lightning Lasso casts 305483 and lands 305485 —
        // codex 20-F16-01 #3: `groundedControls` saw it, this did not)
        if (!isControlCast(g.spellId)) continue;
        const cast = {
          spellId: g.spellId,
          spellName: g.spellName,
          srcUnitId: caster.id,
          logLine: { timestamp: g.timestampMs },
        };
        // only a landing that is THIS trigger's answers the redirect — its
        // caster's, with no later cast of the control by that caster before
        // it (T512, 5b724629 r5 0:10: a Freezing Trap IMMUNE on the totem,
        // and the hunter's NEXT trap landing on the shaman inside the first
        // one's 60 s erased the credit). An area that stands on — a Ring of
        // Frost the shaman walks into after the totem — is still this
        // cast's landing (branch review 85-tk-L5-T512-1 #1). The caster's
        // NEXT cast landing right after it withholds nothing — full188 round
        // 1: a Cyclone into the totem at 1:55, the recast on the shaman
        // 1.354 s later — and the line says so (`ccAvoidedRecastTag`), which
        // is what the gate reads.
        if (
          !landedOnPlayer(cast, true, (casts, untilMs) =>
            castAgainAfterGrounded(casts, g, untilMs),
          )
        ) {
          const recastAfterS = recastLandedAfterS(
            { ...cast, logLine: { timestamp: g.laterCastFromMs } },
            g.timestampMs,
          );
          const castTimeMs = cast.logLine.timestamp;
          // the totem the spell went into, when the log names it: its owner
          // is the shaman credited (codex R6C-14 #2, c67114fb r1: a Mind
          // Control into one shaman's totem credited both shamans, each with
          // a Grounding pressed inside 3.5 s); else the press timing
          const totemOwner = g.totemId
            ? unitsById.get(g.totemId)?.ownerId
            : undefined;
          if (totemOwner !== undefined) {
            if (totemOwner !== player.id) continue;
          } else if (
            !ownGroundingCastsMs.some(
              (ts) =>
                ts <= castTimeMs &&
                castTimeMs - ts <= GROUNDING_TOTEM_WINDOW_S * 1000,
            )
          )
            continue; // a teammate's totem — credited on that shaman's summary
          ccAvoidedInstances.push({
            atSeconds: (castTimeMs - matchStartMs) / 1000,
            spellId: cast.spellId,
            spellName: getEnglishSpellName(cast.spellId, cast.spellName),
            avoidanceSpellName: "Grounding Totem",
            avoidanceSpellId: GROUNDING_TOTEM_SPELL_ID,
            avoidanceSourceName: player.name,
            sourceName: enemy.name,
            sourceId: caster.id,
            sourceSpec: enemySpecMap.get(enemy.id) ?? "Unknown",
            ...(recastAfterS === undefined
              ? {}
              : { recastLandedAfterS: recastAfterS }),
          });
        }
      }
    }
  }

  // GH #105 (2026-09-24, user "修"): the Blessing of Sacrifice / Shadow Word:
  // Death / pre-placed Tremor Totem "break" paths used to push here and render
  // as `[CC AVOIDED?] … did not land` — but every one of them is a CC that DID
  // land and was cut short (334 of 2,667 avoided lines had a same-second
  // `[CC ON TEAM]` landed line on the S2 archive every-30). The landed CC and
  // its short duration stay on `[CC ON TEAM]`; the one tremor fact the log
  // supports (a totem dropped mid-fear, GH #100 user ruling) is the
  // `tremorTotemBreak` note there. A break is not an avoidance.

  ccAvoidedInstances.sort((a, b) => a.atSeconds - b.atSeconds);

  return {
    ...heldBy(player, matchStartMs),
    playerName: player.name,
    playerSpec: specToString(player.spec),
    trinketType,
    trinketCooldownSeconds,
    ccInstances,
    trinketUseTimes: trinketUseTimesS,
    trinketReadyAt: trinketReadyAtS,
    racialTrinketLocks: racialTrinketLocksS,
    trinketHiddenPressTimes: trinketHiddenPressTimesS,
    breakAbilityUses: breakPresses.map((press, k): IBreakAbilityUse => {
      const idx = breakUseWindowIdx.get(k);
      const w = idx === undefined ? undefined : filteredCCWindows[idx];
      return {
        atSeconds: (press.ts - matchStartMs) / 1000,
        spellId: press.spellId,
        name: ccBreakAbilityName(press.spellId) ?? press.spellId,
        sharesTrinketLock: SHARED_CD_RACIAL_SPELL_IDS.has(press.spellId),
        ...(w
          ? {
              brokenCc: {
                atSeconds: (w.applyMs - matchStartMs) / 1000,
                durationSeconds: (w.removeMs - w.applyMs) / 1000,
                spellId: w.spellId,
                spellName: w.spellName,
                sourceName: w.srcName,
                sourceId: w.srcUnitId,
              },
            }
          : {}),
      };
    }),
    missedTrinketWindows,
    rootInstances,
    disarmInstances,
    interruptInstances,
    ccAvoidedInstances,
    mobilityAuraJudgeMs,
    ccImmuneUncredited,
    drHistoryOnly: historyOnly.map((h) => ({
      atSeconds: (h.applyMs - matchStartMs) / 1000,
      durationSeconds: (h.removeMs - h.applyMs) / 1000,
      spellId: h.spellId,
      ...(h.reflectedOntoSelf ? { reflectedOntoSelf: true as const } : {}),
      ...(h.fullMs !== undefined ? { drFullSeconds: h.fullMs / 1000 } : {}),
      drInfo: {
        category: getDRCategory(h.spellId),
        level: "Full" as const,
        sequenceIndex: 0,
      },
    })),
  };
}

// ---------------------------------------------------------------------------
// Formatter
// ---------------------------------------------------------------------------

export function formatCCTrinketForContext(
  summaries: IPlayerCCTrinketSummary[],
): string[] {
  const lines: string[] = [];
  lines.push("CC RECEIVED BY YOUR TEAM (enemies CCing you) + TRINKET USAGE:");

  const hasCCData = summaries.some((s) => s.ccInstances.length > 0);
  if (!hasCCData) {
    lines.push("  No hard CC events detected on your team.");
    return lines;
  }

  for (const s of summaries) {
    if (s.ccInstances.length === 0) continue;

    // Aggregate CC counts by type
    const countBySpell = new Map<string, number>();
    let immuneOrReducedCount = 0;
    let meleeCCCount = 0;
    const missedTrinketCount = s.missedTrinketWindows.length;

    for (const cc of s.ccInstances) {
      countBySpell.set(cc.spellName, (countBySpell.get(cc.spellName) ?? 0) + 1);
      if (cc.drInfo && cc.drInfo.level !== "Full") immuneOrReducedCount++;
      if (
        cc.distanceYards !== null &&
        cc.distanceYards <= 8 &&
        cc.losBlocked !== true
      )
        meleeCCCount++;
    }

    const ccBreakdown = [...countBySpell.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => `${count}× ${name}`)
      .join(", ");
    const trinketCdStr =
      s.trinketType === "Relentless" ||
      s.trinketType === "Unknown" ||
      s.trinketType === "None"
        ? s.trinketType === "None"
          ? "no PvP trinket"
          : s.trinketType
        : `${s.trinketType} trinket`;

    const notes: string[] = [];
    if (immuneOrReducedCount > 0)
      notes.push(`${immuneOrReducedCount} reduced/immune DR`);
    if (meleeCCCount > 0) notes.push(`${meleeCCCount} at melee range`);
    if (missedTrinketCount > 0) {
      const totalDmg = s.missedTrinketWindows.reduce(
        (sum, w) => sum + w.damageTakenDuring,
        0,
      );
      notes.push(
        `⚠ ${missedTrinketCount} missed trinket window(s) (${Math.round(totalDmg / 1000)}k dmg total)`,
      );
    }
    const noteStr = notes.length > 0 ? ` [${notes.join("; ")}]` : "";

    // Trinket use times outside CC windows
    const trinketResponseWindowS = TRINKET_RESPONSE_WINDOW_MS / 1000;
    const offCCUses = s.trinketUseTimes.filter(
      (t) =>
        !s.ccInstances.some(
          (cc) => Math.abs(cc.atSeconds - t) <= trinketResponseWindowS,
        ),
    );
    const trinketStr =
      offCCUses.length > 0
        ? `${trinketCdStr} used off-CC at ${offCCUses.map(fmtTime).join(", ")}`
        : trinketCdStr;

    lines.push(
      `  ${s.playerSpec} (${s.playerName}): ${s.ccInstances.length} CC — ${ccBreakdown} | ${trinketStr}${noteStr}`,
    );

    // Per-window detail for missed trinket windows — the highest-value CC instances.
    // Position annotation (distance / LoS at application) only when advanced logging supplied it.
    for (const w of s.missedTrinketWindows) {
      const posStr =
        w.distanceYards !== null
          ? ` — ${w.distanceYards}yd from caster${w.losBlocked === true ? ", LoS blocked" : ""}`
          : "";
      lines.push(
        `    ⚠ Missed trinket: ${fmtTime(w.atSeconds)} ${w.spellName} (${Math.round(w.durationSeconds)}s, ${Math.round(w.damageTakenDuring / 1000)}k dmg)${posStr}`,
      );
    }
  }

  return lines;
}
