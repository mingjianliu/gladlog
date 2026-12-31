/**
 * Enemy defensives — the ONE predicate for "which enemy abilities count as a
 * real defensive", shared by the KILL ATTEMPTS attribution
 * (`killAttempts.ts`: `popped X` / `saved by external (X)`) and the timeline's
 * `[ENEMY DEF]` lines (`context/matchTimeline.ts`), so the summary block and
 * the timeline can never disagree about what a wall is (CLAUDE.md
 * Shared-Predicate Rule; GH #97, 2026-09-15). The sets lived as module-private
 * consts in killAttempts.ts before this file.
 */
import { ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { saveSchoolMask } from "../analysis/candidates/cooldownTiming";
import { abilityProfile } from "../data/abilityProfile";
import {
  castAndEffectIds,
  castKeyOfAura,
  castsOfEffectAura,
  effectAurasOfCast,
  PRESS_REFRESH_PAIR_MS,
  triggeredEffectAurasOfCast,
} from "../data/castEffectAuras";
import { HASTE_DURATION_SPELL_IDS } from "../data/channeledGenerated";
import { CLOAK_OF_SHADOWS_LABEL_RE_SRC } from "../data/cloakOfShadowsLabel";
import { CRISIS_PROC_ANSWERS } from "../data/crisisProcAnswers";
import { allSchoolsDoorPct, wallDoorPct } from "../data/mitigationComponents";
import {
  DEFLECTION_IDS,
  hasNoOwnPercentage,
  immunityMaskStopsSchool,
  MITIGATION_TABLE,
  MITIGATION_WALL_IDS,
  MITIGATION_WALL_MIN_PCT,
  SELF_WALL_AURA_TO_CAST_ID,
} from "../data/mitigationData";
import {
  OWN_SHIELD_RULING_FAMILY_IDS,
  ownShieldPressCastIds,
  riderCastsOfShield,
  riderStandsForUnloggedPress,
} from "../data/ownShieldLinks";
import { getEnglishSpellName } from "../data/spellEffectData";
import { MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS } from "../data/spellIdLists";
import spellIdListsData, {
  ENEMY_ALLY_SAVE_IDS,
  ENEMY_AREA_SAVE_IDS,
  ENEMY_IMMUNITY_EXTERNAL_CASTS,
  ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS,
  ENEMY_IMMUNITY_SAVE_AURAS,
  ENEMY_IMMUNITY_TEAM_PROC_AURAS,
  ENEMY_INVISIBILITY_AURAS,
  ENEMY_ONLY_SAVE_IDS,
  ENEMY_PROC_SAVES,
  ENEMY_REDIRECT_SAVE_IDS,
  type EnemyProcSaveEffect,
  procSaveLastsItsAura,
} from "../data/spellIdLists";
import {
  immunityCoversSpell,
  immunitySchoolMask,
  spellSchoolMask,
} from "../data/spellSchools";
import { allyCopyRecipient } from "./allyCopyWall";
import { auraEndFromLog, type IAuraEndFromLog } from "./auraEndCause";
import {
  buildAuraIntervals,
  dropAuraRebroadcasts,
  type IAuraInterval,
  pressSecondsOfAura,
  SAVE_CAST_AURA_PAIR_S,
} from "./auraIntervals";
import {
  AURA_MASTERY_BRANCH_PAIR_MS,
  AURA_MASTERY_ID,
  AURA_MASTERY_IMMUNITY_AURA_ID,
  auraMasteryImmunityMechanics,
  withoutImmunityBranchWalls,
} from "./auraMasteryBranch";
import { isCasterSideLinkAura } from "./brokenRowBreaker";
import {
  combatMemo,
  identityToken,
  roundFingerprint,
  unitTokens,
} from "./combatMemo";
// moved to auraIntervals.ts (GH #136.3); re-exported for existing importers
export {
  ALIAS_PRESS_TWIN_MS,
  joinReappliedIntervals,
  pressSecondsOfAura,
  SAVE_CAST_AURA_PAIR_S,
} from "./auraIntervals";
import { buffFullDurationForCaster } from "./buffDuration";
import { missBelongsToCast } from "./castMissRows";
import { AURA_BEFORE_CAST_ROW_MAX_MS, CAST_ROW_LAG_MAX_MS } from "./castRowLag";
import { feignsWithoutTacticsMs } from "./castStopEvidence";
import { PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS } from "./combatStates";
import { AURA_ONLY_ACTIVATION_IDS } from "./cooldowns";
import { DefensiveState } from "./defensiveLifecycle";
import {
  castlessImmunityPressesMs,
  chargelessBatchAuraMs,
  hiddenAuraLifeMs,
  hiddenPressCandidates,
  hiddenPressMs,
  hiddenPressReadings,
  isCastBorneAuraAt,
  isResyncBatchAt,
  ownAuraUpBeforeRow,
  relistedRunAt,
  unseenLeadMs,
} from "./hiddenPress";
import { isDeferralWall } from "./incomingPressure";
import { TOUCH_OF_KARMA_ID } from "./karmaFeed";
import { CHANNEL_STOPPED_MAX_SHARE } from "./kickAudit";
import {
  petPressedSaveRows,
  type PetPressRow,
  petSavePressMissed,
} from "./petPressedSaves";
import {
  isProcOwnActivationAt,
  PROC_OWN_ACTIVATION_PAIR_MS,
} from "./procTriggeredCast";
import { fmtTime, toRenderSecond } from "./renderGrid";
import { roundEndMs } from "./roundEnd";
import {
  ENEMY_DEF_EARLY_CLAUSE_RE_SRC,
  INVISIBLE_FACT_LINE_IDS,
  INVISIBLE_MECHANISM,
  type SelfDefensiveMechanism,
  selfDefensiveMechanism,
} from "./selfDefensiveMechanism";
import { TALENT_BEHAVIORS } from "./talentBehaviors";

const ALL_SCHOOLS = 0x7f;

export const EXTERNAL_DEF_IDS = new Set<string>(
  (spellIdListsData as unknown as { externalDefensiveSpellIds?: string[] })
    .externalDefensiveSpellIds ?? [],
);

/** Immunities in the official table are recorded as pct 100 (spec decision in
 * mitigationData.ts). Baiting one out is a WIN per the user ruling ("冰箱圣盾
 * 不管,交了也算我们赚") — so it is its own attribution, never a reproach. */
export const IMMUNITY_IDS = new Set<string>(
  Object.entries(MITIGATION_TABLE)
    // a deflection is no immunity (Aspect of the Turtle, user ruling
    // 2026-10-21: DoTs land under it — `deflectsDirectAttacks`)
    .filter(([, e]) => e.pct === 100 && !e.deflectsDirectAttacks)
    .map(([id]) => id),
);

/** Every damage school (`IMitigationEntry.schoolMask`). */
const EVERY_SCHOOL_MASK = 0x7f;

/** The pct-100 rows that stop EVERY school — Ice Block, Divine Shield: under
 * one the unit takes no damage at all. Aspect of the Turtle is not one: it
 * deflects direct attacks (`deflectsDirectAttacks`, ruling 2026-10-21), so
 * periodic damage still lands — the kick-eaten legend names it with the
 * school-limited ones (fact9 D5).
 *
 * User ruling F-K9b-B (2026-10-02): `IMMUNITY_IDS` is split in two and a
 * reader that asks "can this unit be hurt right now" reads only this half —
 * kick-eaten's low-HP skip and the stayed-in skip of position-mistake import
 * the same two sets, so there is one answer. Derived from the signed table,
 * so a new pct-100 row falls on one side by its mask
 * (`test/immunityTables.test.ts` pins both halves, and their keys against
 * `deathOutcomeAnalysis.IMMUNITY_SPELLS`).
 * Interim: enemy-def F-E24 (ruling A30: a school-limited immunity counts as
 * full when >= 50 % of the incoming damage is of the school it stops) is the
 * finer rule; whether these two readers move to it is decided when it lands. */
export const FULL_IMMUNITY_IDS: ReadonlySet<string> = new Set(
  Object.entries(MITIGATION_TABLE)
    .filter(
      ([, e]) =>
        e.pct === 100 &&
        !e.deflectsDirectAttacks &&
        (e.schoolMask & EVERY_SCHOOL_MASK) === EVERY_SCHOOL_MASK,
    )
    .map(([id]) => id),
);

/** The pct-100 rows that stop one kind of damage only — Blessing of
 * Protection (physical), Blessing of Spellwarding and Cloak of Shadows
 * (magic). A unit under one can still be hurt, and killed, by the other
 * kind. `IMMUNITY_IDS` = this ∪ `FULL_IMMUNITY_IDS`. */
export const SCHOOL_LIMITED_IMMUNITY_IDS: ReadonlySet<string> = new Set(
  [...IMMUNITY_IDS].filter((id) => !FULL_IMMUNITY_IDS.has(id)),
);

/** Feign Death's cast id. Its success is never logged; the ledger reads the
 * press from the aura(s) `AURA_ONLY_ACTIVATION_IDS` lists for it (Survival
 * Tactics 202748), and so does this file — one table for "a Feign Death
 * happened". Hunters without that PvP talent leave only `UNIT_DIED …
 * unconscious=1` (`unconsciousRecords`; `castStopEvidence.ts` →
 * `feignDeathInstantsMs` reads both rows). */
const FEIGN_DEATH_CAST_ID = "5384";

/**
 * Feign Death's logged aura(s) — an ABSORB shield, not an immunity (user
 * ruling D8, 2026-10-10: "假死印它的吸收"). Read from the ledger's own table,
 * so the two readers of "a Feign Death happened" stay one.
 *
 * Three-way evidence (Game-Behaviour rule), build 12.1.5.70391:
 *  - DB2: Survival Tactics 202748 = aura 69 (SCHOOL_ABSORB) on every school
 *    (`abilityEffectsGenerated`: `absorbs`, mask 127) and no school immunity
 *    (aura 39) — `test/enemyDefensives.test.ts` re-reads both;
 *  - corpus, the 605 new-season files (fix-FT/t07-enemydef-vs-raw-605.txt):
 *    697 `[ENEMY DEF]` lines, every APPLIED carrying a shield amount; an
 *    enemy player's direct damage lands on the hunter inside the aura in 510
 *    (73 %), an IMMUNE miss is logged in 23. Divine Shield: 0 of 209 hit;
 *  - one log (0e0663e6 0:21): APPLIED 594,477 → REMOVED 530,795 two seconds
 *    later, the SPELL_ABSORBED lines naming 202748 between them, the hunter
 *    68 % → 67 %.
 */
export const FEIGN_DEATH_ABSORB_AURA_IDS: ReadonlySet<string> = new Set(
  AURA_ONLY_ACTIVATION_IDS[FEIGN_DEATH_CAST_ID] ?? [],
);

/**
 * Absorb shields that ride another of the unit's presses — no cast of their
 * own — keyed by the logged aura id → the name the line prints. User ruling
 * 2026-10-20 (fact1215 retest idx 22, 「都要」): a 310,082 Shield of
 * Vengeance went up with a Retribution Divine Protection at 0:10.768, ate 20
 * hits and was used up at 0:12.344, and no line said so. 605 new-season
 * files: 654 SPELL_AURA_APPLIED of 184662 and 654 of Divine Protection
 * 403876, 653 casts of 403876 and none of 184662 — it comes with every press.
 * Printed like Feign Death's shield (`effect: "absorb"`): what it absorbed
 * and how it ended. Registered in curatedIdRegistry.
 */
export const RIDER_ABSORB_SAVE_AURAS: ReadonlyMap<string, string> = new Map([
  ["184662", "Shield of Vengeance"],
  // Matted Fur (talent 385786): an absorb shield that goes up with a
  // Barkskin or a Survival Instincts. New ruling 2026-11-29 (GH #225 B2,
  // pipeline T375 — 4ab243fc r0 1:02.315: a 170,938 Matted Fur under a
  // Restoration Druid's Barkskin, no line said so). DB2: 385787 absorbs
  // every school (`abilityEffectsGenerated`, mask 127); its pressing casts
  // are 22812 / 61336 (`ownShieldLinksGenerated`: 620 applications, 611
  // with a press over the generator's corpus).
  ["385787", "Matted Fur"],
  // Chi Cocoon (pipeline T622, GH #268 A2, user ruling R174 2026-12-08): the
  // absorb shield a Mistweaver's Invoke Chi-Ji (406220) / Invoke Yu'lon
  // (406139) and each Enveloping Mist under them (1260681) put on the monk
  // and its allies — no cast of its own (db0c41fc: a 394k Chi Cocoon ate
  // every hit of a kill attempt that read "not enough damage", and no line
  // named it). On the monk it is its own rider shield; on a teammate it is
  // an external `Chi Cocoon → unit (absorb Nk, Ts) [no press logged]`
  // (`enemyDefensiveEvents`' aura-only branch).
  ["406220", "Chi Cocoon"],
  ["1260681", "Chi Cocoon"],
  ["406139", "Chi Cocoon"],
]);

/**
 * Passive absorb procs nobody pressed — a low-HP shield that goes up by
 * itself — keyed by the logged aura id → the name the line prints. User
 * ruling 2026-11-04 (fact10 D25, 733ef717 r0 0:22.176: a 500,025 Angelic
 * Bulwark 114214 under the priest at ~28 %, its 114216 lockout beside it, no
 * cast, every SPELL_ABSORBED under it inside the owner's burst, and no line
 * said so): a fact line only, `(absorb Nk, Ts) [no press logged]` — never a
 * KILL ATTEMPTS cause and never a cut in `defenseless` (the F20 ruling
 * 2026-10-28: passive shields do not count), hence its own event kind
 * `"passive"`, which no reader of the save kinds reads. This id only; the
 * other passive absorb procs are a forward-check list on GitHub. Registered
 * in curatedIdRegistry.
 */
export const PASSIVE_ABSORB_PROC_AURAS: ReadonlyMap<string, string> = new Map([
  ["114214", "Angelic Bulwark"],
]);

/**
 * User rulings 2026-10-21 on the F16 same-round retest — auras that end a
 * kill window's `defenseless` span while they are on the target, without an
 * `[ENEMY DEF]` line of their own (a rotational press is no defensive line):
 *  - (1) 「算」: the target's OWN rotational absorb shield — Power Word:
 *    Shield 17 and its Master the Darkness form Void Shield 1253593, applied
 *    by the target itself (3f21c5db: a Void Shield 0:51–1:43 ate every hit of
 *    `team burst 0k (+167k absorbed)` inside `defenseless 1:06–2:08`);
 *  - (3) option A: Intervene 147833 on the target — its melee and ranged
 *    attacks go to the warrior for as long as the aura is up (0457a45e 0:48:
 *    KILL ATTEMPTS said `saved by external (Intervene)` beside
 *    `defenseless 0:48–1:19`). Still never an accusation (rulings A20 + U3).
 * Registered in curatedIdRegistry.
 */
export const KW_OWN_ROTATIONAL_ABSORB_AURA_IDS: ReadonlySet<string> = new Set([
  "17",
  // the Holy Priest's proc Power Word: Shield (no cast row) — the ruling's
  // shield by name (corpusFactScan2 E6; 148-2-818 2:08)
  "1246768",
  "1253593",
  // …and the rest of their DB2 class-mask family (user ruling 1, 2026-10-28):
  // Unfolding Vision's copies 1300008 / 1300009, which go up on the priest
  // when one of her own shields ends (fact6 D15 D16 D18: 3b2585b5 0:38.8
  // Void Shield (Unfolding Vision) ate 83k inside `defenseless 0:41–0:50`)
  ...OWN_SHIELD_RULING_FAMILY_IDS,
]);
export const KW_REDIRECT_PROTECTION_AURA_IDS: ReadonlySet<string> = new Set([
  "147833",
  // Roar of Sacrifice — user ruling 2026-10-25 「Roar of Sacrifice算防御」:
  // it ends `defenseless` while its aura is on the unit, as Intervene does
  // (closes fact4 A20 / U3 for this spell; retest ecfb3a7f: `defenseless
  // 2:07–2:40` with Roar of Sacrifice on the target from 2:18.9)
  "53480",
]);

/**
 * The target's own absorb shields that end `defenseless` while up — the
 * legend's "its own … absorb shield", beyond ruling (1)'s ids
 * (`KW_OWN_ROTATIONAL_ABSORB_AURA_IDS`, pressed or not): a run of an aura DB2
 * calls an absorb (`abilityProfile().absorbs`, SCHOOL_ABSORB) that the log
 * shows absorbing for the unit as its own shield this round (an `absorbsIn`
 * row of that id it owns), and that it PRESSED — an own SUCCESS of the aura's
 * id, a cast it is the effect of, or one of its name, in the
 * `OWN_SHIELD_PRESS_LOOKBACK_MS` before the run's start (to the
 * aura-before-cast lag after it): corpusFactScan2's E6 reading. A pressed
 * shield can re-apply on its own (Holy Bulwark's 432607 every 2 s of the
 * buff, Reversion's echo 367364, Darkness's pulses — b41: 22 spans whose run
 * started with no press beside it); a talent's passive absorb (Frost Shield,
 * Will of the Necropolis, Fel Armor, Soul Leech, Danger Sense) has no press
 * at all and is no shield it applied on itself. A talent's shield that
 * rides a press of another spell is pressed with it (`riderCastsOfShield`,
 * user ruling 1 2026-10-28; fact6 D21 114a4df7: Chi Cocoon 406220 with
 * Invoke Chi-Ji at 2:33.07, 1260681 with each Enveloping Mist, 318k eaten
 * inside `defenseless 2:02–3:02`); Divine Aegis — a heal crit's proc — is not.
 * When the holder logged no cast of any of a rider's carrying presses that
 * round, its application stands for the unlogged press (the Devourer's
 * Shift → First In, Last Out).
 * corpusFactScan2 defenselessSaveUp ownAbsorb (2026-10-22): 134 kill windows
 * / [VULNERABLE] spans ran over a pressed own shield that ate hits — first
 * shield PW:S 1246768 79, Holy Bulwark 21, Blazing Barrier 18, Prismatic
 * Barrier 7, Reversion 5, Ignore Pain 2. The absorb row stays part of the
 * evidence: Reversion's aura-69 effect carries 0 points (a talent's).
 */
/** How long after its press an own absorb shield still counts as the one
 * it applied — the corpusFactScan2 E6 window (60 s before the absorb row). */
export const OWN_SHIELD_PRESS_LOOKBACK_MS = 60_000;
/** How far before an ally's shield's run its press may lie to have put it up. */
export const ALLY_SHIELD_PRESS_PAIR_MS = 1000;
/** How long after a press its carrier buff may take to land on a unit —
 * Holy Bulwark travels (pipeline T621, GH #268 A1). 80 logs with a Holy
 * Armaments press: the 432496 buff rose on the press's target 0–2 s after
 * 503 times, 2–3 s after 34, 3–5 s after 19; beside a press at the caster
 * itself, on a teammate, 34 of 36 inside 0.25 s. */
export const ALLY_SHIELD_CARRIER_LAND_MAX_MS = 3000;
/** How far past its carrier's REMOVED row a shield's last run may start (the
 * last pulse is written beside the removal: 14 ms after it, T621). */
export const ALLY_SHIELD_CARRIER_END_SLACK_MS = 100;
/** The destination GUID of a cast row with no target. */
export { NO_TARGET_GUID } from "./stealthActionEnd";
// the summon-applied immunity's castless press (T566): defined beside the
// ledger's other press readings, re-exported for this module's readers
export { castlessImmunityPressesMs } from "./hiddenPress";
import { NO_TARGET_GUID } from "./stealthActionEnd";
/** How far a SPELL_STOLEN row may sit from the application of the aura it
 * moved onto the thief (one batch). */
export const STOLEN_AURA_PAIR_MS = 100;

/**
 * Did `holder` get this aura by stealing it (a SPELL_STOLEN row of its own
 * naming the aura, beside the application)? A stolen copy keeps the source
 * id of the unit it was stolen from, so the reader that credits a shield to
 * its source's press would take the victim's caster's press for the thief's
 * shield. User ruling 2026-10-30 (#167): a spellstolen shield does not end
 * `defenseless` (pipeline T127, batch review 80-PIPE-87-B78).
 *
 * `runStartMs` is the run's start as its reader takes it, `loggedStartMs`
 * its logged APPLIED (default: the same). When the start was reconstructed
 * earlier than the APPLIED (a resync batch re-stated it late, fact11 D19),
 * the theft sits anywhere from the press that start pairs with
 * (`ALLY_SHIELD_PRESS_PAIR_MS` before it) to the APPLIED: a priest's
 * no-target press at 65.0, stolen 65.5, absorbing from 65.7, APPLIED
 * re-stated 66.2 (batch review 80-PIPE-97-B85).
 */
export function isStolenAuraAcquisition(
  holder: Pick<ICombatUnit, "id" | "actionOut">,
  spellId: string,
  runStartMs: number,
  loggedStartMs: number = runStartMs,
): boolean {
  const fromMs =
    runStartMs -
    (runStartMs < loggedStartMs
      ? ALLY_SHIELD_PRESS_PAIR_MS
      : STOLEN_AURA_PAIR_MS);
  const toMs = Math.max(runStartMs, loggedStartMs) + STOLEN_AURA_PAIR_MS;
  return (holder.actionOut ?? []).some(
    (x) =>
      (x.logLine.event as LogEvent) === LogEvent.SPELL_STOLEN &&
      x.srcUnitId === holder.id &&
      x.extraSpellId === spellId &&
      x.logLine.timestamp >= fromMs &&
      x.logLine.timestamp <= toMs,
  );
}

/** One stretch of a press's carrier buff on a unit (`allyShieldCarrierSpansMs`). */
export interface IAllyShieldCarrierSpan {
  /** the press's cast row */
  pressMs: number;
  /** the carrier's row on the holder the press put there */
  fromMs: number;
  /** the carrier's REMOVED on the holder plus
   * `ALLY_SHIELD_CARRIER_END_SLACK_MS`; Infinity when the log has none */
  toMs: number;
}

/**
 * Pipeline T621 (GH #268 A1, user ruling R173 2026-12-08): the stretches in
 * which `holder` carried the buff a press of `caster`'s shield put on it —
 * the shield's carrier, the aura DB2 chains to the cast by trigger
 * (`triggeredEffectAurasOfCast`: Holy Bulwark 432459 → 432496, which lays the
 * shield 432607 again every 2 s as a new run). A press counts when it was
 * aimed at the holder, or at the caster itself and the carrier rose on the
 * holder beside it (Lightsmith's Solidarity copy: the ruling counts it as a
 * shield an ally pressed on it); the carrier's APPLIED / REFRESH on the
 * holder is the first from the caster at most
 * `ALLY_SHIELD_CARRIER_LAND_MAX_MS` after the press. A carrier that rose
 * with no such press (a proc's armament) is nobody's press (ruling F20).
 * One reading for `ownPressedShieldSpansMs` and its gate (scan5 allyShield).
 *
 * Review round 1 (codex 85-tk-L13-T621-1):
 *  - the stretch ends where the carrier is next put up or refreshed past
 *    the press's landing reach: a renewal no press of this stretch made (a
 *    proc's armament renewing the one a press laid — 2c832cac: a refresh
 *    13.0 s after the press kept the press credited to +40.6 s) is the
 *    proc's from there; a later press's renewal starts a stretch of its own;
 *  - a press aimed at the holder whose carrier the log first shows in the
 *    batch that lists the holder again (`isResyncBatchAt`), inside the
 *    carrier's official length of the press, landed all the same — the
 *    row's time is when the holder came back into view, not when the buff
 *    arrived (bd5787bd: first rows 3.325 s after the press, in a batch of
 *    nine applications);
 *  - a REMOVED in the landing's own millisecond counts by row order.
 */
export function allyShieldCarrierSpansMs(
  holder: Pick<ICombatUnit, "id"> & Partial<Pick<ICombatUnit, "auraEvents">>,
  caster: Pick<ICombatUnit, "id" | "spellCastEvents">,
  shieldSpellId: string,
): IAllyShieldCarrierSpan[] {
  const rows = holder.auraEvents;
  if (!rows || caster.id === holder.id) return [];
  const name = getEnglishSpellName(shieldSpellId, "");
  const castIds = ownShieldPressCastIds(shieldSpellId);
  const out: IAllyShieldCarrierSpan[] = [];
  for (const c of caster.spellCastEvents ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !c.spellId) continue;
    if (c.destUnitId !== holder.id && c.destUnitId !== caster.id) continue;
    if (
      !castIds.has(c.spellId) &&
      !(name !== "" && getEnglishSpellName(c.spellId, "") === name)
    )
      continue;
    const carriers = triggeredEffectAurasOfCast(c.spellId).filter(
      (id) => id !== shieldSpellId,
    );
    if (carriers.length === 0) continue;
    const pressMs = c.logLine.timestamp;
    const onHolder = rows.filter(
      (a) =>
        !!a.spellId &&
        carriers.includes(a.spellId) &&
        a.srcUnitId === caster.id &&
        a.destUnitId === holder.id,
    );
    const ups = onHolder
      .filter(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH,
      )
      .sort((x, y) => x.logLine.timestamp - y.logLine.timestamp);
    const seen = ups.find(
      (a) =>
        a.logLine.timestamp >= pressMs - AURA_BEFORE_CAST_ROW_MAX_MS &&
        a.logLine.timestamp <= pressMs + ALLY_SHIELD_CARRIER_LAND_MAX_MS,
    );
    // …or, for a press aimed at the holder, the row the holder came back
    // into view with
    // into view with — the first the log says of a carrier on the holder
    // after the press: one that went up and came off before the batch was
    // not this batch's (codex 85-tk-L13-T621-2 #2: pressed 10 s, up 14 s,
    // off 15 s, listed again 20 s credited a run at 22 s)
    const firstAfter = seen
      ? undefined
      : [...onHolder]
          .sort((x, y) => x.logLine.timestamp - y.logLine.timestamp)
          .find((a) => a.logLine.timestamp > pressMs);
    const relistedLifeS =
      firstAfter?.spellId === undefined
        ? undefined
        : buffFullDurationForCaster(firstAfter.spellId, undefined);
    const relisted =
      firstAfter &&
      c.destUnitId === holder.id &&
      ups.includes(firstAfter) &&
      relistedLifeS !== undefined &&
      firstAfter.logLine.timestamp <= pressMs + relistedLifeS * 1000 &&
      isResyncBatchAt(
        holder as Pick<ICombatUnit, "id" | "auraEvents">,
        firstAfter.logLine.timestamp,
      )
        ? firstAfter
        : undefined;
    const land = seen ?? relisted;
    if (!land) continue;
    const fromMs = land.logLine.timestamp;
    const landLine = land.logLine.lineIndex;
    const afterLanding = (a: (typeof onHolder)[number]): boolean =>
      a.logLine.timestamp > fromMs ||
      (a.logLine.timestamp === fromMs &&
        landLine !== undefined &&
        a.logLine.lineIndex !== undefined &&
        a.logLine.lineIndex > landLine);
    const endMs = Math.min(
      Infinity,
      ...onHolder
        .filter(
          (a) =>
            a.spellId === land.spellId &&
            a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
            afterLanding(a),
        )
        .map((a) => a.logLine.timestamp),
      // the next time the carrier is put up, past this press's own landing
      ...ups
        .filter(
          (a) =>
            a.spellId === land.spellId &&
            a.logLine.timestamp >
              Math.max(fromMs, pressMs + ALLY_SHIELD_CARRIER_LAND_MAX_MS),
        )
        // (a run that starts at the renewal is the renewal's)
        .map((a) => a.logLine.timestamp - ALLY_SHIELD_CARRIER_END_SLACK_MS - 1),
    );
    out.push({
      pressMs,
      fromMs,
      toMs: endMs + ALLY_SHIELD_CARRIER_END_SLACK_MS,
    });
  }
  return out;
}

/**
 * The parts of one run of an aura on `holder` (ms) during which it is an own
 * pressed absorb shield: the whole run for ruling (1)'s ids; for any other
 * DB2 absorb the log shows absorbing as the unit's own shield, the run ∩
 * [press, press + `OWN_SHIELD_PRESS_LOOKBACK_MS`] for each own press of it
 * (`ownShieldPressCastIds`: its id, a cast it is the effect of, a press that
 * carries it; or one of its name) — the scan's own
 * per-absorb-row reading, so a run kept up by REFRESH far past its press
 * (b42: Holy Bulwark 432607 6:33–6:43, Reversion's echo, Darkness) stops
 * counting where the scan stops. [] when none.
 */
export function ownPressedShieldSpansMs(
  holder: Pick<ICombatUnit, "id" | "absorbsIn" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "auraEvents">>,
  spellId: string,
  runStartMs: number,
  runEndMs: number,
  /** who put the shield up, when it is not `holder`: an ally's pressed shield
   * reads the same, on the ally's presses at the holder and the ally's absorb
   * rows; only a press counts, so ruling (1)'s whole-run ids and the unlogged
   * rider do not apply (user ruling 2026-10-30, fact7 D37: Enveloping Mist's
   * Chi Cocoon on the Feral) */
  caster: Pick<ICombatUnit, "id" | "spellCastEvents"> = holder,
  /** the run's logged APPLIED, when the reader reconstructed its start
   * earlier (`runStartMs`); default: the same */
  loggedStartMs: number = runStartMs,
): Array<{ fromMs: number; toMs: number }> {
  const own = caster.id === holder.id;
  // A run the log applied and removed in one millisecond is still a shield
  // that was up when its ABSORBED row says it ate a hit in that millisecond:
  // the instant comes from the absorb row, not from the run's length (user
  // ruling R99, pipeline T164 — d5c8aca1 r1 41.723 s: a Prayer of Mending's
  // Power Word: Shield applied, emptied by one Mortal Strike for 31,091 and
  // removed, all in one millisecond, inside `defenseless 0:34–0:59`). Its
  // span is that one instant (`fromMs === toMs`); a one-millisecond run
  // with no absorb row is no shield that was up — for ruling (1)'s ids too.
  const pointRun =
    runStartMs === runEndMs &&
    (holder.absorbsIn ?? []).some(
      (a) =>
        a.spellId === spellId &&
        a.srcUnitId === caster.id &&
        a.timestamp === runStartMs,
    );
  if (runStartMs === runEndMs && !pointRun) return [];
  if (own && KW_OWN_ROTATIONAL_ABSORB_AURA_IDS.has(spellId))
    return [{ fromMs: runStartMs, toMs: runEndMs }];
  if (!abilityProfile(spellId).absorbs) return [];
  if (
    !(holder.absorbsIn ?? []).some(
      (a) => a.spellId === spellId && a.srcUnitId === caster.id,
    )
  )
    return [];
  const name = getEnglishSpellName(spellId, "");
  const castIds = ownShieldPressCastIds(spellId);
  const out: Array<{ fromMs: number; toMs: number }> = [];
  for (const c of caster.spellCastEvents ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !c.spellId) continue;
    // an ally's press counts when it was aimed at the holder and put this run
    // up: one on somebody else, or a minute old, is not it. On the 91 audited
    // logs an ally's shield pairs ≤ 0.2 s with its press 1,721 of 1,792 (PW:S
    // 17), 1,903 of 1,942 (Prayer of Mending's PW:S 1246768), 157 of 263 (Chi
    // Cocoon 1260681). A multi-target press logs no target at all (fact8 D10,
    // 040cec7c 1:17: Void Shield, the caster and two allies in one ms, 617k
    // eaten inside `defenseless 1:13–1:40`): the run it put up is the one that
    // starts beside it, so a press with no target says nothing of a live run.
    if (!own) {
      const noTarget = !c.destUnitId || c.destUnitId === NO_TARGET_GUID;
      if (
        (!noTarget && c.destUnitId !== holder.id) ||
        (noTarget &&
          c.logLine.timestamp > runStartMs + ALLY_SHIELD_PRESS_PAIR_MS) ||
        c.logLine.timestamp < runStartMs - ALLY_SHIELD_PRESS_PAIR_MS ||
        // a press after the run cannot have put it up — unless the log wrote
        // the aura before its cast row: up to `AURA_BEFORE_CAST_ROW_MAX_MS`
        // after the run's start, the same lag the span below allows (a
        // shield eaten in the millisecond it went up ends before that row:
        // codex 85-tk-WIN-T164-4 #2). Not the 1 s pairing tolerance: a later
        // press puts up a run of its own (codex 85-tk-WIN-T164-5 #2: a proc
        // shield 30.0–30.8 s claimed by a Prayer of Mending pressed at 30.9)
        c.logLine.timestamp >
          Math.max(runEndMs, runStartMs + AURA_BEFORE_CAST_ROW_MAX_MS)
      )
        continue;
    }
    if (
      !castIds.has(c.spellId) &&
      !(name !== "" && getEnglishSpellName(c.spellId, "") === name)
    )
      continue;
    // the press's aura can be logged a few ms before its cast row
    const pressMs = c.logLine.timestamp - AURA_BEFORE_CAST_ROW_MAX_MS;
    const fromMs = Math.max(runStartMs, pressMs);
    const toMs = Math.min(
      runEndMs,
      c.logLine.timestamp + OWN_SHIELD_PRESS_LOOKBACK_MS,
    );
    if (fromMs < toMs || (pointRun && fromMs === toMs))
      out.push({ fromMs, toMs });
  }
  // T621 (ruling R173): an ally's shield that its press's carrier buff lays
  // — the run starts while the holder carries that buff, however long after
  // the press (Holy Bulwark: the first run 1.2–2 s after a targeted press,
  // then a new run every 2 s; 6d25662a: `defenseless 4:52–5:12` while the
  // shield absorbed 130k), and on a teammate beside a self-press
  // (Solidarity's copy). Read from the run's logged start, to the press's
  // lookback as every pressed shield.
  if (!own) {
    for (const p of allyShieldCarrierSpansMs(holder, caster, spellId)) {
      if (
        loggedStartMs < p.fromMs - AURA_BEFORE_CAST_ROW_MAX_MS ||
        loggedStartMs > p.toMs
      )
        continue;
      const fromMs = Math.max(
        runStartMs,
        p.pressMs - AURA_BEFORE_CAST_ROW_MAX_MS,
      );
      const toMs = Math.min(runEndMs, p.pressMs + OWN_SHIELD_PRESS_LOOKBACK_MS);
      if (
        (fromMs < toMs || (pointRun && fromMs === toMs)) &&
        !out.some((o) => o.fromMs === fromMs && o.toMs === toMs)
      )
        out.push({ fromMs, toMs });
    }
  }
  // A rider whose holder logged no cast of any of its carrying presses this
  // round: the log cannot show the press, so the rider's own application
  // stands for it — the table's own denominator (the Devourer's Shift puts
  // First In, Last Out up and writes no cast row; codex 20-F20-12 P2,
  // 20c23c12 r1: FILO 2:14.4–2:16.3 ate 49k inside `defenseless 2:02–2:19`).
  // A passive absorb is no rider and never gets here; nor does a rider whose
  // own id is a logged press (Ice Barrier: `riderStandsForUnloggedPress`).
  const carriers = riderCastsOfShield(spellId);
  if (
    own &&
    out.length === 0 &&
    riderStandsForUnloggedPress(spellId) &&
    !(caster.spellCastEvents ?? []).some(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!c.spellId &&
        carriers.includes(c.spellId),
    )
  )
    out.push({
      fromMs: runStartMs,
      toMs: Math.min(runEndMs, runStartMs + OWN_SHIELD_PRESS_LOOKBACK_MS),
    });
  // Pipeline T162 (GH #218 item 7.3): a shield pressed before the log's
  // first row has no press to pair with. When the log merely listed it again
  // (its APPLIED sits in a re-stating batch, `isResyncBatchAt`), the holder
  // pressed nothing that puts it up before that, and it does press the
  // shield's own id later in the round — the log's word that this id is a
  // button of this unit, not a passive absorb — the run stands for the
  // unlogged press, as the unlogged rider's does. 605: Ice Barrier 11426, 8
  // applications in 5 rounds at 0:00–0:24 read as a shield nobody pressed.
  // (a later press inside the same run has its own span above; this one
  // covers the stretch before it)
  if (own && holder.auraEvents) {
    const presses = (caster.spellCastEvents ?? []).filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.spellId === spellId,
    );
    // T621 (ruling R173: "counts, as do re-listed Ice Barrier runs"): the
    // same holds for a run the log listed again later in the round — the
    // holder went unseen and came back with the shield, its press older
    // than the lookback or never written. What is asked is that no press
    // already accounts for the run's start, not that none came before it.
    // …and asked where the log lists it again: a press whose lookback
    // covers a start the reader moved back to an earlier absorb, and has
    // run out by the re-listing, leaves the re-listed stretch to stand for
    // itself (codex 85-tk-L13-T621-1 #3: pressed 35 s, an absorb 94 s,
    // listed again 100 s, removed 110 s read [94, 95] alone).
    // …and a press between the earlier absorb and the re-listing covers
    // the re-listing, not the absorb before it (codex 85-tk-L13-T621-2 #3:
    // an absorb 94 s, pressed 98 s, listed again 100 s lost the 94 s)
    const startCovered = out.some((o) => o.fromMs <= runStartMs);
    const loggedCovered = out.some(
      (o) => o.fromMs <= loggedStartMs && loggedStartMs <= o.toMs,
    );
    if (
      presses.length > 0 &&
      !(startCovered && loggedCovered) &&
      isResyncBatchAt(
        holder as Pick<ICombatUnit, "id" | "auraEvents">,
        loggedStartMs,
      )
    ) {
      const fromMs = startCovered ? loggedStartMs : runStartMs;
      out.push({
        fromMs,
        toMs: Math.min(runEndMs, fromMs + OWN_SHIELD_PRESS_LOOKBACK_MS),
      });
    }
  }
  return out;
}

/** Is `spellId`'s run starting at `runStartMs` an own pressed shield at its
 * start (`ownPressedShieldSpansMs`) — the point reading. */
export function isOwnPressedShieldRun(
  holder: Pick<ICombatUnit, "id" | "absorbsIn" | "spellCastEvents">,
  spellId: string,
  runStartMs: number,
): boolean {
  return ownPressedShieldSpansMs(
    holder,
    spellId,
    runStartMs,
    runStartMs + 1,
  ).some((s) => s.fromMs <= runStartMs);
}
// The holder's-own-action end of an unseen-end stealth immunity, and the
// predicates behind it, live in `stealthActionEnd.ts` (a leaf module the
// casting locks and the kill target's defensive state can import without a
// cycle; pipeline T113); re-exported for existing importers
export {
  holderFirstOwnActionAfterMs,
  isMeleeSwingRow,
  KW_SPAN_UNSEEN_AURA_IDS,
  KW_UNTARGETABLE_AURA_IDS,
  STEALTH_IMMUNITY_IN_FLIGHT_MS,
  STEALTH_KEPT_BY_ALLOWED_PRESS_IDS,
  stealthImmunityPressActionEndS,
  untargetableEndS,
  withStealthActionEnds,
} from "./stealthActionEnd";
import {
  STEALTH_IMMUNITY_IN_FLIGHT_MS,
  untargetableEndS,
} from "./stealthActionEnd";

/** Enemy-def F-E5 / F-E6 (user ruling A25, 2026-09-30, narrowed by D8,
 * 2026-10-10): auras the `[ENEMY DEF]` line prints as `immune` and KILL
 * ATTEMPTS reads as "forced a full immunity" although they are no pct-100
 * `MITIGATION_TABLE` row — the unit cannot be hit (Burrow, Time Stop, Mass
 * Invisibility, Vanish, Guardian of the Forgotten Queen). Logged aura id →
 * the ability name to print. `IMMUNITY_IDS` stays the pct-100 slice: other
 * predicates read it as exactly that. Feign Death, Cheat Death, Cauterize
 * and Nature's Guardian left this set with D8 — `effectSaves`. */
export const IMMUNITY_SAVE_AURA_NAMES: ReadonlyMap<string, string> = new Map(
  Object.entries(ENEMY_IMMUNITY_SAVE_AURAS),
);

/** Is this aura an immunity for the enemy-save predicate — a pct-100 table
 * row or an immunity-kind save. The one test the `[ENEMY DEF]` aura loop and
 * the KILL ATTEMPTS `immunity-baited` attribution share. */
export function isImmunitySaveAura(spellId: string): boolean {
  return IMMUNITY_IDS.has(spellId) || IMMUNITY_SAVE_AURA_NAMES.has(spellId);
}

/**
 * Does this immunity hold for as long as its aura is up? KILL ATTEMPTS may
 * count an immunity that was "already up when the attempt began" only then.
 * True for
 *  - the pct-100 table rows (Divine Shield, Ice Block, Blessing of
 *    Protection …),
 *  - an immunity-kind save whose own aura carries DB2's all-school
 *    SCHOOL_IMMUNITY (aura 39, mask 127 — `immunitySchoolMask`): Time Stop
 *    378441 and Guardian of the Forgotten Queen 228050, and
 *  - Burrow 409293, Vanish 11327 and Mass Invisibility 414664, by user
 *    rulings U-KA3 / U-KA3b (2026-10-06, `ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS`):
 *    the unit cannot be attacked while the aura is up; a DoT already on it,
 *    area damage and a hit inside the aura's first second still land and are
 *    no evidence against it.
 * Until ruling D8 (2026-10-10) the list also held Cauterize, Cheat Death and
 * Feign Death, which only marked the MOMENT a unit could not be killed —
 * the last three rows below; they are no immunity now (`effectSaves`), so
 * every aura left in the list holds while it is up, and the test stays as
 * the guard for an entry added later. Corpus leg, the 605 S2 files —
 * damage on the carrier while the aura was up (0.3 s after it went up to
 * 0.1 s before it dropped), any row (fix-KA/immAuraProbe.ts, 2026-10-02) and
 * rows other than a periodic tick (fix-FU/immSplitRaw.py, 2026-10-06; an
 * aura whose REMOVED the log lost is set aside there):
 *
 *                      auras   any damage   other than a periodic tick
 *   Divine Shield        408        0          0 (Blessing of Sacrifice's
 *                                                 own split aside)
 *   Ice Block            343        1          1 (Spirit Link)
 *   Time Stop             35        1          1 (Spirit Link); 533 IMMUNE
 *   Forgotten Queen        2        0          0;                53 IMMUNE
 *   Burrow                89       80         16 — splash, procs, area
 *   Vanish               533      264        123 of 462 — area damage and
 *                                                 splinters, all ≤ 1.5 s in
 *   Mass Invisibility    691      138         47 of 593, all ≤ 1.0 s in
 *   Cauterize             72       66         62 — melee swings first
 *   Cheat Death           10        7          7
 *   Feign Death (202748) 1,474  1,328      1,135
 *
 * The first cut applied the rule to every immunity-kind aura: 334 attempts
 * became "forced a full immunity" on a target a stun had just landed on, 250
 * of them an enemy mage's opening Mass Invisibility (fix-KA/immcheck.py,
 * 2026-10-01). U-KA3b rules Mass Invisibility in with that on the table. Needs the official spell facts loaded (`ensureAnalysisData`);
 * before that only the table rows answer true.
 */
export function immunityLastsItsAura(spellId: string): boolean {
  if (IMMUNITY_IDS.has(spellId)) return true;
  return (
    IMMUNITY_SAVE_AURA_NAMES.has(spellId) &&
    (ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS.has(spellId) ||
      // the pressed Spirit of Redemption form (fact2, user ruling 5): its
      // carrier stays in sight, so it is not on the unseen-carrier list
      PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS.has(spellId) ||
      // DB2's SCHOOL_IMMUNITY on the aura itself — every school (Time Stop,
      // Guardian of the Forgotten Queen) or some (Peaceweaver 126, fact6
      // D17: which schools it covers is `limitedImmunitySchoolMask`'s, as
      // for Blessing of Spellwarding's table row)
      (immunitySchoolMask(spellId) ?? 0) !== 0)
  );
}

/**
 * The save auras whose CARRIER goes unseen, taking the aura's REMOVED line
 * out of the recorder's log: the three stealth-kind immunities of rulings
 * U-KA3 / U-KA3b (`ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS`: Burrow, Vanish, Mass
 * Invisibility) and the invisibility ruling D6 added
 * (`ENEMY_INVISIBILITY_AURAS`: Greater Invisibility — a wall then, a fact
 * line since rulings R58 / R61). For these a missing
 * REMOVED says nothing about the aura still being up — on the 605 new-season
 * files 97 % of an opponent's Greater Invisibilities have none, while an
 * ally's is over in 0.74 s (median).
 */
export const SAVE_AURA_END_UNSEEN_IDS: ReadonlySet<string> = new Set([
  ...ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS,
  ...Object.keys(ENEMY_INVISIBILITY_AURAS),
]);

/** The ones of them that can be a KILL ATTEMPTS cause — the three
 * immunities — by the name their `[ENEMY DEF]` line and the cause print:
 * what the gate (`checkKillAttemptUpSinceEndLogged`) and the KILL ATTEMPTS
 * legend read. Greater Invisibility is no cause of any attempt since user
 * ruling R58 (2026-11-18: no wall, no immunity), so its name is not here. */
export const SAVE_AURA_END_UNSEEN_NAMES: ReadonlySet<string> = new Set(
  [...ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS].map((id) =>
    IMMUNITY_SAVE_AURA_NAMES.get(id)!,
  ),
);

/**
 * May a save aura that was ALREADY UP when a kill attempt began count as why
 * it failed (KILL ATTEMPTS rule 2), as far as its END goes? Not when its
 * carrier goes unseen (`SAVE_AURA_END_UNSEEN_IDS`) and the log never showed
 * the aura end: it is then "up" at the attempt's start only by the interval
 * builder's official-length cap (`inferredEnd`).
 *
 * User ruling P-FU-b8 (2026-10-06, option C) set this for the three
 * stealth-kind immunities: "群体隐形只在光环被观测到仍在时算免疫,丢 REMOVED
 * 的不按 12 s 封顶". Ruling D6 (2026-10-10) extends it to Greater
 * Invisibility, a 60 % WALL that never passed through the immunity test: on
 * the 605 new-season files `FAILED: popped Greater Invisibility [up since
 * m:ss]` stood on at least 219 prompt lines, each read off the 20 s cap
 * (fix-FT/T07-notes §2.2) — s2/112-1-757: pressed at 5:49, the mage casting
 * Combustion 3 s later and taking direct damage from 5:54, the attempt at
 * [6:04–6:18] "failed" on it. An aura that went up INSIDE the attempt is
 * untouched: its start is logged.
 *
 * Every other aura keeps the cap (P-FU-b8: "a pct-100 table row or a DB2
 * all-school immunity keeps the cap"; the rulings name no other wall or
 * external): its carrier stays in the recorder's sight, so a missing REMOVED
 * is a lost line, not a unit that left the log.
 */
export function saveAuraCountsWhenAlreadyUp(
  iv: Pick<IAuraInterval, "spellId" | "inferredEnd">,
): boolean {
  return !(SAVE_AURA_END_UNSEEN_IDS.has(iv.spellId) && iv.inferredEnd);
}

/**
 * May an immunity that was ALREADY UP when a kill attempt began count as why
 * it failed (KILL ATTEMPTS rule 2)? `immunityLastsItsAura`, and for the
 * ruled-in stealth-kind auras (`ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS`: Burrow,
 * Vanish, Mass Invisibility) only an aura the log SAW end — user ruling
 * P-FU-b8, through `saveAuraCountsWhenAlreadyUp`.
 *
 * Why: a unit that goes unseen often takes its aura's REMOVED line with it,
 * and `buildAuraIntervals` then closes the aura at its official length
 * (`inferredEnd`). For Mass Invisibility that is 12 s, while a logged one on
 * an ally ends within 0.6 s (median; an attack or a cast breaks it). Counted
 * at the cap, the 605 S2 files turned 293 attempts into "forced a full
 * immunity [up since …]", 233 of them rows that count stuns which LANDED on
 * the "immune" target. One rule for the three ruled-in auras: they are the
 * ones whose carrier goes unseen. A pct-100 table row or a DB2 all-school
 * immunity keeps the cap, as before.
 */
export function immunityCountsWhenAlreadyUp(
  iv: Pick<IAuraInterval, "spellId" | "inferredEnd">,
): boolean {
  return immunityLastsItsAura(iv.spellId) && saveAuraCountsWhenAlreadyUp(iv);
}

/** What an effect save does, as its `[ENEMY DEF]` line says it: a shield
 * (Feign Death's, or a pressed self defensive's whose mechanism is an absorb
 * — `selfDefensiveMechanism`), or what a proc is (`ENEMY_PROC_SAVES`). */
export type EnemySaveEffect = "absorb" | "drops targets" | EnemyProcSaveEffect;

/** What a Feign Death with no Survival Tactics shield
 * (`feignsWithoutTacticsMs`) says in its `[ENEMY DEF]` parenthesis: what it
 * does, and that it shields nothing (pipeline T324; ruling R40, user
 * 2026-11-14: "it counts as a damage reduction; used well it can stop some
 * big abilities"). One literal for the renderer and the gate's reader. */
export const FEIGN_NO_TACTICS_NOTE =
  "drops targets; no absorb without Survival Tactics";

/** A save name whose `[ENEMY DEF]` line may state a second effect beside
 * `ENEMY_SAVE_EFFECT_BY_NAME`'s: Feign Death without Survival Tactics
 * (`FEIGN_NO_TACTICS_NOTE`). */
export const ENEMY_SAVE_ALT_EFFECT_BY_NAME: ReadonlyMap<
  string,
  EnemySaveEffect
> = new Map<string, EnemySaveEffect>([["Feign Death", "drops targets"]]);

/** Ability name → its effect, for the effect saves that are read off an aura
 * or a heal and not off a press (`effectSaves`, ruling D8). The `[ENEMY DEF]`
 * gate (`checkEnemyDefSaveEffect`) reads the rendered line against this map;
 * a PRESSED self defensive is read against `selfSaveMechanismOfName`. */
export const ENEMY_SAVE_EFFECT_BY_NAME: ReadonlyMap<string, EnemySaveEffect> =
  new Map<string, EnemySaveEffect>([
    ["Feign Death", "absorb"],
    // a rider absorb shield (`RIDER_ABSORB_SAVE_AURAS`, user ruling 2026-10-20)
    ...[...RIDER_ABSORB_SAVE_AURAS.values()].map(
      (n): [string, EnemySaveEffect] => [n, "absorb"],
    ),
    // a passive absorb shield (`PASSIVE_ABSORB_PROC_AURAS`, fact10 D25)
    ...[...PASSIVE_ABSORB_PROC_AURAS.values()].map(
      (n): [string, EnemySaveEffect] => [n, "absorb"],
    ),
    ...Object.values(ENEMY_PROC_SAVES).map((p): [string, EnemySaveEffect] => [
      p.name,
      p.effect,
    ]),
  ]);

/** The printed names of the proc saves (`ENEMY_PROC_SAVES`) — the only
 * causes KILL ATTEMPTS still words `self-saved (X)` (`killAttempts.ts`
 * `failureText`): nobody pressed them, so `popped X` would be false of them.
 * Everything else the target put up itself is a press and reads `popped X`
 * (user ruling 2026-10-11). */
export const ENEMY_PROC_SAVE_NAMES: ReadonlySet<string> = new Set(
  Object.values(ENEMY_PROC_SAVES).map((p) => p.name),
);

/** the talents a `(cheat-death proc)` line can name, sorted — read off the
 * table so the legends name every one (codex 85-tk-L4-T320-1 #6: they said
 * "Cheat Death / Cauterize" beside a Purgatory line) */
export const CHEAT_DEATH_PROC_NAMES: readonly string[] = [
  ...new Set(
    Object.values(ENEMY_PROC_SAVES)
      .filter((p) => p.effect === "cheat-death proc")
      .map((p) => p.name),
  ),
].sort();

/** One effect save of a unit (`effectSaves`). */
export interface IEffectSave {
  /** seconds from match start: the aura's start, or the heal's instant */
  atSeconds: number;
  /** the logged id — the aura, or the heal */
  spellId: string;
  spellName: string;
  effect: EnemySaveEffect;
  /** the aura the save is read from; absent for a heal proc, which leaves none */
  interval?: ISaveAuraInterval;
  /** a rider shield no press of its own put up (`RIDER_ABSORB_SAVE_AURAS`) */
  noPressLogged?: true;
}

/** Did the unit log a successful cast of the rider shield `spellId` itself
 * around its aura going up at `auraMs` — the aura up to
 * `AURA_BEFORE_CAST_ROW_MAX_MS` before its cast row, the cast up to
 * `CAST_ROW_LAG_MAX_MS` before the aura (the two measured lags)? */
function riderPressedAt(
  unit: ICombatUnit,
  spellId: string,
  auraMs: number,
): boolean {
  return (unit.spellCastEvents ?? []).some(
    (c) =>
      c.spellId === spellId &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.logLine.timestamp >= auraMs - CAST_ROW_LAG_MAX_MS &&
      c.logLine.timestamp <= auraMs + AURA_BEFORE_CAST_ROW_MAX_MS,
  );
}

/**
 * The unit's own saves that are named by their EFFECT (user ruling D8,
 * 2026-10-10) — Feign Death's absorb shield, Nature's Guardian's heal, a
 * Cheat Death / Cauterize proc — in log order. None of them is pressed in
 * the log (Feign Death's cast is never logged, the other three are passives),
 * so they are read from the unit's own aura intervals (`saveAuraIntervals`)
 * and its heals of itself. One reader for the `[ENEMY DEF]` line and for the
 * KILL ATTEMPTS `self-saved (X)` attribution.
 */
export function effectSaves(
  unit: ICombatUnit,
  intervals: readonly ISaveAuraInterval[],
  matchStartMs: number,
): IEffectSave[] {
  const out: IEffectSave[] = [];
  for (const iv of intervals) {
    if (!isIntervalFrom(iv, unit)) continue;
    if (FEIGN_DEATH_ABSORB_AURA_IDS.has(iv.spellId)) {
      out.push({
        atSeconds: iv.fromS,
        spellId: iv.spellId,
        spellName: "Feign Death",
        effect: "absorb",
        interval: iv,
      });
      continue;
    }
    const rider = RIDER_ABSORB_SAVE_AURAS.get(iv.spellId);
    if (rider) {
      // a start the log never showed (a REMOVED alone) is no observed
      // second to print a folded shield at — its ally copy is skipped the
      // same way (codex 85-tk-L13-T622-1 #5)
      if (iv.inferredStart && isFoldedRiderShieldId(iv.spellId)) continue;
      out.push({
        atSeconds: iv.fromS,
        spellId: iv.spellId,
        spellName: rider,
        effect: "absorb",
        interval: iv,
        // the ruling's corpus (new season) logs no cast of the shield; an
        // older patch's log does (2025-08 one_solo_shuffle: Shield of
        // Vengeance's own SUCCESS 1 ms after its aura) — there it was
        // pressed, and `[no press logged]` would contradict the log
        ...(riderPressedAt(unit, iv.spellId, matchStartMs + iv.fromS * 1000)
          ? {}
          : { noPressLogged: true as const }),
      });
      continue;
    }
    const proc = ENEMY_PROC_SAVES[iv.spellId];
    if (proc?.via !== "aura") continue;
    out.push({
      atSeconds: iv.fromS,
      spellId: iv.spellId,
      spellName: proc.name,
      effect: proc.effect,
      interval: iv,
    });
  }
  for (const h of unit.healIn ?? []) {
    const proc = h.spellId ? ENEMY_PROC_SAVES[h.spellId] : undefined;
    if (proc?.via !== "heal" || h.srcUnitId !== unit.id) continue;
    // one proc, one event: a heal beside the same proc's aura (Cauterize's
    // 1286444 next to its 87023, fact4 D61) is that aura's
    const atS = (h.logLine.timestamp - matchStartMs) / 1000;
    if (
      out.some(
        (o) => o.spellName === proc.name && Math.abs(o.atSeconds - atS) <= 1,
      )
    )
      continue;
    out.push({
      atSeconds: (h.logLine.timestamp - matchStartMs) / 1000,
      spellId: h.spellId!,
      spellName: proc.name,
      effect: proc.effect,
    });
  }
  return out.sort((a, b) => a.atSeconds - b.atSeconds);
}

/**
 * What a shield aura absorbed over one application: the sum of the
 * SPELL_ABSORBED lines that name it, on its holder, inside the interval —
 * `auraEndFromLog`'s reading, the one the `— used up, absorbed Nk` end note
 * prints. Undefined when the log has no such line for it: nothing hit the
 * shield, or the record carries no absorb lines — the two are not told
 * apart, so no figure is printed (never a 0).
 */
export function absorbedDuring(
  holder: ICombatUnit,
  iv: ISaveAuraInterval,
  matchStartMs: number,
  /** the press that put the aura up, when it is not after the interval's
   * start — a re-stated aura's interval already starts at its press
   * (`auraEndFromLog`'s `pressedAtMs` reads the APPLIED row itself; T597,
   * an ally Anti-Magic Shell) */
  pressS?: number,
): number | undefined {
  return auraEndFromLog(
    holder,
    iv.spellId,
    {
      fromMs: Math.round(matchStartMs + iv.fromS * 1000),
      ...(pressS !== undefined && pressS <= iv.fromS
        ? { pressedAtMs: Math.round(matchStartMs + pressS * 1000) }
        : {}),
      removedMs: Math.round(matchStartMs + iv.toS * 1000),
      ...(iv.startedByRepress
        ? { repressedAtMs: Math.round(matchStartMs + iv.fromS * 1000) }
        : {}),
    },
    iv.srcUnitId ?? holder.id,
  ).absorb?.absorbed;
}

/**
 * What an effect save's `[ENEMY DEF]` line prints in its parenthesis:
 * `absorb 64k, 2.0s` (the amount is left out when the log gives none, and an
 * amount that rounds to 0k reads `<1k`), `heal proc`, `cheat-death proc`.
 * `duration` is the line's own duration text (`2.0s`, `1.2s — used up`,
 * `end not logged`).
 */
export function enemySaveEffectNote(
  effect: EnemySaveEffect,
  absorbedAmount: number | undefined,
  duration: string,
): string {
  if (effect === "drops targets") return FEIGN_NO_TACTICS_NOTE;
  if (effect !== "absorb") return effect;
  const k =
    absorbedAmount === undefined
      ? undefined
      : Math.round(absorbedAmount / 1000);
  const amount = k === undefined ? "" : k < 1 ? " <1k" : ` ${k}k`;
  return `absorb${amount}${duration ? `, ${duration}` : ""}`;
}

/**
 * What an `[ENEMY DEF]` line prints in place of a duration when the log has
 * no end for the aura (`IEnemyDefensiveEvent.endNotLogged`; user ruling D6,
 * 2026-10-10: "prints `end not logged`, not the official duration presented
 * as OBSERVED"). One literal for the renderer, the legend and the gate
 * (`checkEnemyDefEndNotLogged`).
 */
/** Presses that print a talent-reduction FACT line for a holder
 * (`TALENT_REDUCTION_FACT_LINE_NAMES` are their printed names): Feint 1966,
 * whose 20 % is Elusiveness' (`MITIGATION_TABLE`, `wholeReductionTalentId`).
 * Ruling R52 (a), pipeline T214. Registered in curatedIdRegistry. */
export const TALENT_REDUCTION_FACT_LINE_IDS: ReadonlySet<string> = new Set([
  "1966",
]);

/** Presses that print a HEAL fact line for an owner's enemy — cast id → the
 * id of the press's own SPELL_HEAL: Impending Victory 202168, which heals
 * through 202166 (logged ~1 ms before the cast row). GH #225 A7 (user ruling
 * 2026-12-01, GH #239): `[ENEMY DEF] … Impending Victory (heal Nk)`, a fact
 * only — no wall, KILL ATTEMPTS or failure-reason reader counts it (the
 * Feint pattern, R52; `ownSaveSpanS` cuts no span for a heal). Registered in
 * curatedIdRegistry. */
export const HEAL_FACT_LINE_IDS: ReadonlyMap<string, string> = new Map([
  ["202168", "202166"],
]);
/** How far from its cast row a heal fact press's own heal row is read: the
 * heal is logged ~1 ms before the cast row; a GCD keeps two presses ≥ 0.75 s
 * apart. */
export const HEAL_FACT_PAIR_MS = 500;

/**
 * The heal rows a `HEAL_FACT_LINE_IDS` press healed its caster with: the
 * caster's own heal rows of the press's heal id within `HEAL_FACT_PAIR_MS` of
 * the cast row, each row going to the one press of that spell nearest to it
 * (a later press on the tie: the heal is logged before its cast row) — two
 * presses close together never share a heal (codex 85-tk-L2-T437-1 #3).
 * Undefined for a cast id outside the table. One reading for the `[ENEMY
 * DEF]` line's amount (`healFactAmount`), its press HP (`hpAtPress`'s
 * `ownHeal`: the earliest row is the cut, ruling fact8 D14) and the gate
 * that re-reads them (scan5 t437 `healFactLine`).
 */
export function healFactRowsOf<
  H extends {
    spellId?: string | null;
    srcUnitId?: string;
    effectiveAmount?: number;
    logLine: { timestamp: number; lineIndex?: number };
  },
>(
  unit: {
    id: string;
    healIn?: readonly H[];
    spellCastEvents?: readonly {
      spellId?: string | null;
      logLine: { event: string; timestamp: number };
    }[];
  },
  castSpellId: string,
  castMs: number,
): H[] | undefined {
  const healId = HEAL_FACT_LINE_IDS.get(castSpellId);
  if (healId === undefined) return undefined;
  const pressMs = (unit.spellCastEvents ?? [])
    .filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.spellId === castSpellId,
    )
    .map((c) => c.logLine.timestamp);
  if (!pressMs.includes(castMs)) pressMs.push(castMs);
  return (unit.healIn ?? []).filter((h) => {
    const t = h.logLine.timestamp;
    if (
      h.spellId !== healId ||
      h.srcUnitId !== unit.id ||
      Math.abs(t - castMs) > HEAL_FACT_PAIR_MS
    )
      return false;
    // the press this row is nearest to (the later one on a tie)
    let best = castMs;
    for (const p of pressMs) {
      const d = Math.abs(t - p);
      const bd = Math.abs(t - best);
      if (d < bd || (d === bd && p > best)) best = p;
    }
    return best === castMs;
  });
}

/**
 * What a `HEAL_FACT_LINE_IDS` press healed its caster for: the effective
 * amount (overheal left out) of its heal rows (`healFactRowsOf`) —
 * undefined for a cast id outside the table. One reading for the `[ENEMY
 * DEF]` line and the gate that re-reads it (scan5 t437 `healFactLine`).
 */
export function healFactAmount(
  unit: Parameters<typeof healFactRowsOf>[0],
  castSpellId: string,
  castMs: number,
): number | undefined {
  const rows = healFactRowsOf(unit, castSpellId, castMs);
  if (rows === undefined) return undefined;
  return rows.reduce((n, h) => n + Math.max(0, h.effectiveAmount ?? 0), 0);
}

/** The earliest of a heal fact press's heal rows (`healFactRowsOf`) — the
 * cut of its press HP (`hpAtPress`'s `ownHeal`); undefined with none. */
export function healFactCutRow(
  unit: Parameters<typeof healFactRowsOf>[0],
  castSpellId: string,
  castMs: number,
): { timestamp: number; lineIndex?: number } | undefined {
  const rows = healFactRowsOf(unit, castSpellId, castMs) ?? [];
  let best: (typeof rows)[number] | undefined;
  for (const h of rows)
    if (
      !best ||
      h.logLine.timestamp < best.logLine.timestamp ||
      (h.logLine.timestamp === best.logLine.timestamp &&
        (h.logLine.lineIndex ?? Infinity) <
          (best.logLine.lineIndex ?? Infinity))
    )
      best = h;
  return best
    ? {
        timestamp: best.logLine.timestamp,
        ...(best.logLine.lineIndex !== undefined
          ? { lineIndex: best.logLine.lineIndex }
          : {}),
      }
    : undefined;
}

/** The `(heal Nk)` label as a regex source (`selfDefensiveMechanism`, with
 * its legend's carrier) — for the prompt-quality gate. */
export { ENEMY_DEF_HEAL_LABEL_RE_SRC } from "./selfDefensiveMechanism";

/** The heal fact's label words: `heal 115k`; `heal <1k` when a heal under
 * 500 rounds to 0, `heal 0k` when the whole heal was overheal. One source
 * for the renderer and the gate. */
export function enemyDefHealLabel(healed: number): string {
  const k = Math.round(healed / 1000);
  return `heal ${healed > 0 && k < 1 ? "<1" : k}k`;
}

export const ENEMY_DEF_END_NOT_LOGGED = "end not logged";
/** fact11 D34: an immunity press with no aura row (`immunityPressesWithoutAura`) */
export const ENEMY_DEF_NO_AURA_LOGGED = "no aura logged";
/** What an `[ENEMY DEF]` line says of a deferral shield (Time Dilation) in
 * place of `N%`: what it held back while it was up, from the unit's own
 * SPELL_ABSORBED rows — `defers 64k` (`<1k` when it rounds to 0). That damage
 * comes back as the unit's own ticks from ~1 s after the first hit it took
 * (`deferralShield.ts`), so it is no reduction (user 2026-10-30: no 50 % in
 * the prompt, tell the model how much damage was actually taken). One source
 * for the renderer, the legend and the gates. */
export const ENEMY_DEF_DEFERS_LABEL_RE_SRC = String.raw`defers (?:\d+|<1)k`;
export function enemyDefDefersLabel(heldBack: number): string {
  const k = Math.round(heldBack / 1000);
  return `defers ${k < 1 ? "<1" : k}k`;
}
/** What an `[ENEMY DEF]` line says of a deflection in place of `immune` /
 * `N%` (`IMitigationEntry.deflectsDirectAttacks`: Aspect of the Turtle). */
export const ENEMY_DEF_DEFLECTS_WORDS =
  "deflects direct attacks; periodic damage still lands";

/** The names a deflection's `[ENEMY DEF]` line prints (`DEFLECTION_IDS`) —
 * the gate's "only a deflection reads the deflect words" (fact4 D6). */
export function deflectionNames(): ReadonlySet<string> {
  return new Set(
    [...DEFLECTION_IDS]
      .map((id) => getEnglishSpellName(id, ""))
      .filter((n) => n !== ""),
  );
}
/** The names a deferral shield's `[ENEMY DEF]` line prints with
 * `defers Nk` (`enemyDefDefersLabel`): the table's walls that only delay —
 * the gate's "only a deferral reads the defers label". */
export function deferralWallNames(): ReadonlySet<string> {
  return new Set(
    Object.keys(MITIGATION_TABLE)
      .filter((id) => isDeferralWall(id))
      .map((id) => getEnglishSpellName(id, ""))
      .filter((n) => n !== ""),
  );
}
/** fact1215 C5: an `[ENEMY DEF]` wall that no press put up (`noPressLogged`). */
export const ENEMY_DEF_NO_PRESS_TAG = "[no press logged]";
/** fact3 D35: an `[ENEMY DEF]` save pressed while its holder was unseen
 * (`unseenPress`, `hiddenPressMs`) — the line stands at the instant the log
 * showed its aura again. */
export const ENEMY_DEF_UNSEEN_PRESS_TAG = "[pressed while unseen]";

/**
 * The parenthesis that carries `ENEMY_DEF_END_NOT_LOGGED`, whole: the phrase
 * stands where the duration would — after the strength (`immune`, `60%`,
 * `absorb 64k`) or alone on an external — and closes the parenthesis. No end
 * note (`— removed early`, `— still up …`) follows it: an end the log never
 * showed has no cause to state.
 */
/** The English names of the school-limited immunities
 * (`limitedImmunitySchoolMask` defined) — what the C2 gate keys on. */
export function schoolLimitedImmunityNames(): ReadonlySet<string> {
  const out = new Set<string>();
  for (const id of Object.keys(MITIGATION_TABLE))
    if (limitedImmunitySchoolMask(id) !== undefined) {
      const name = getEnglishSpellName(id, "");
      if (name) out.add(name);
    }
  // …and the immunity-kind saves, by the name their line prints (fact6 D17)
  for (const [id, name] of IMMUNITY_SAVE_AURA_NAMES)
    if (limitedImmunitySchoolMask(id) !== undefined) out.add(name);
  return out;
}

/** An `[ENEMY DEF]` immunity's strength as rendered: `immune`, or a
 * school-limited one's `immune to magic` / `immune to physical`
 * (`immunitySchoolWords`, F15 C2), or Cloak of Shadows' own words
 * (`CLOAK_OF_SHADOWS_LABEL_RE_SRC`) — one source for the producer's slot and
 * every gate that re-parses the label. */
export const ENEMY_DEF_IMMUNE_LABEL_RE_SRC = String.raw`(?:immune(?: to [a-z]+(?:\/[a-z]+)*)?|${CLOAK_OF_SHADOWS_LABEL_RE_SRC})`;

// …a deflection's label too (codex 60-POSTHOC-10e #4: a Turtle with no
// REMOVED, `(deflects direct attacks; …, end not logged)`, read as a line with
// no slot — a false hard failure and `endNotLogged` false)
/** fact11 D45: an immunity's slot may close by naming the allies the same
 * press put it on — `(immune, 8.0s; also on 4(HPriest), 6(SRogue))`. The
 * producer writes it with `enemyDefAlsoOnClause`; every reader of the slot
 * accepts it through this source. */
export const ENEMY_DEF_ALSO_ON_RE_SRC = String.raw`; also on \d+\([^()]*\)(?:, \d+\([^()]*\))*`;
export const enemyDefAlsoOnClause = (pids: string[]): string =>
  pids.length ? `; also on ${pids.join(", ")}` : "";

export const ENEMY_DEF_END_NOT_LOGGED_SLOT_RE = new RegExp(
  String.raw`\((?:(?:${ENEMY_DEF_IMMUNE_LABEL_RE_SRC}|${ENEMY_DEF_DEFLECTS_WORDS}|${ENEMY_DEF_DEFERS_LABEL_RE_SRC}|\d+%|invisible|absorb(?: (?:\d+|<1)k)?), )?${ENEMY_DEF_END_NOT_LOGGED}(?:${ENEMY_DEF_ALSO_ON_RE_SRC})?\)`,
);

/** GH #173 (user 2026-11-02): Ultimate Penitence prints its shield on its
 * `[ENEMY CD]` line, so what an `[ENEMY DEF]` reader asks of a line stands
 * there too. The tag such a reader matches, and the line's test. */
const SHIELD_ON_ENEMY_CD_RE_SRC = String.raw`ENEMY CD(?=\] {3}[^:]+: Ultimate Penitence \((?!cast \d|proc \d|no press|source))`;
/** The tag's name: a wrong label on that line still reaches the gates. */
export const ENEMY_DEF_TAG_NAME_RE_SRC = String.raw`ENEMY DEF|${SHIELD_ON_ENEMY_CD_RE_SRC}`;
export const ENEMY_DEF_TAG_RE_SRC = String.raw`\[(?:${ENEMY_DEF_TAG_NAME_RE_SRC})\]`;
const SHIELD_ON_ENEMY_CD_LINE = new RegExp(
  String.raw`\[${SHIELD_ON_ENEMY_CD_RE_SRC}\]`,
);
export const isShieldOnEnemyCdLine = (line: string): boolean =>
  SHIELD_ON_ENEMY_CD_LINE.test(line);

/** The start of `enemySaveEffectNote`'s parenthesis, as rendered. */
const ENEMY_SAVE_EFFECT_NOTE_RE = new RegExp(
  String.raw`^\((?:(absorb)(?: (?:\d+|<1)k)?(?: total)?(?:, \d+:\d\d–\d+:\d\d\)|, \d+\.\ds\b|, ${ENEMY_DEF_END_NOT_LOGGED}\)|(?:${ENEMY_DEF_EARLY_CLAUSE_RE_SRC})?\))|(heal proc)(?:${ENEMY_DEF_EARLY_CLAUSE_RE_SRC})?\)|(cheat-death proc)(?:${ENEMY_DEF_EARLY_CLAUSE_RE_SRC})?\)|(drops targets)${FEIGN_NO_TACTICS_NOTE.slice("drops targets".length).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:${ENEMY_DEF_EARLY_CLAUSE_RE_SRC})?\))`,
);

/** The effect a rendered `[ENEMY DEF]` parenthesis states (the text that
 * follows the ability's name, from its `(`), or undefined when it states
 * none — `(immune, 8.0s)`, `(30%, 12.0s)`, `(heal)`. The gate's reader of
 * what `enemySaveEffectNote` wrote. */
export function enemySaveEffectOfNote(
  parenthesis: string,
): EnemySaveEffect | undefined {
  const m = ENEMY_SAVE_EFFECT_NOTE_RE.exec(parenthesis);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4]) as EnemySaveEffect | undefined;
}

/** When `unit` carried a FULL immunity (`FULL_IMMUNITY_IDS`), seconds since
 * the match start. A proved relisting can shorten an inferred end; a logged
 * close still stands.
 * For readers that must not treat an immune unit's HP as pressure
 * (kick-eaten's `ourLow*` / `theirLow*`). A school-limited immunity is not in
 * it (ruling F-K9b-B): a Rogue at 12 % inside Cloak of Shadows still dies to
 * physical damage (cb6f3e66 @79.5). */
export function fullImmunityIntervals(
  unit: ICombatUnit,
  combat: Parameters<typeof buildAuraIntervals>[1],
  state?: DefensiveState,
  ownOnly = false,
): Array<{ spellId: string; fromS: number; toS: number }> {
  return combatMemo(
    combat,
    `fullImmunity|${identityToken(unit)}|${ownOnly}`,
    roundFingerprint(combat, [unit]),
    () => {
      const recorded = buildAuraIntervals(unit, combat).filter((iv) =>
        ownOnly
          ? isOwnImmunityInterval(unit, iv)
          : FULL_IMMUNITY_IDS.has(iv.spellId),
      );
      const intervals = (state ?? new DefensiveState()).boundedAuraIntervals(
        unit,
        recorded,
        combat.units ?? {},
        combat.startTime,
      );
      return intervals.map(({ spellId, fromS, toS }) => ({ spellId, fromS, toS }));
    },
  );
}

/** A unit's OWN full immunity: a `FULL_IMMUNITY_IDS` aura the unit put on
 * itself — the POSITIONING skip rule's test (the owner inside their own Ice
 * Block had nothing to kite from; user ruling 2026-09-30, A′13 = C).
 *
 * It reads the shared FULL half (user ruling F-K9b-B, 2026-10-02 — the same
 * names kick-eaten's low-HP skip imports), so two things are out:
 *  - a SCHOOL-LIMITED immunity (`SCHOOL_LIMITED_IMMUNITY_IDS`): a Cloak of
 *    Shadows under a physical burst blocks nothing — on the 605-file slice
 *    three Rogues inside their own Cloak fell to 34 %, 23 % and 32 %. The
 *    finer rule (enemy-def F-E24, ruling A30) is decided when it lands;
 *  - the immunity-kind saves `isImmunitySaveAura` adds for `[ENEMY DEF]`
 *    kind="immune" (Vanish, Burrow, Mass Invisibility, … — enemy-def F-E5 /
 *    F-E6): a unit under Vanish can still move. */
export function isOwnImmunityInterval(
  unit: Pick<ICombatUnit, "name">,
  iv: { spellId: string; srcUnitName: string },
): boolean {
  return iv.srcUnitName === unit.name && FULL_IMMUNITY_IDS.has(iv.spellId);
}

/** Floor for "a real defensive": the same 20 % door as the kill-opportunity
 * gated tier (WALL_IN_HAND_MIT_IDS). Applied twice — to the table value when
 * building MITIGATION_AURA_IDS, and again per aura through `resolveMitigation`
 * so a talent-shared copy on an ally (Obsidian Scales 15 %) does not count as
 * the target having popped a 30 % wall. */
export const MITIGATION_AURA_MIN_PCT = MITIGATION_WALL_MIN_PCT;

/** F15 C1: an external priced below the wall floor — a talent-shared wall's
 * ally copy (Flameshaper Obsidian Scales, 15 %; the only external event that
 * carries a `pct`). It prints its `[ENEMY DEF]` line, and like a 15 % self
 * aura it is no wall: KILL ATTEMPTS does not name it and it does not cut a
 * `defenseless` span (the 2026-09-12 pricing, kept by the 2026-10-16 F15
 * default). */
export function isBelowWallFloorExternal(
  d: Pick<IEnemyDefensiveEvent, "kind" | "pct">,
): boolean {
  return (
    d.kind === "external" &&
    d.pct !== undefined &&
    d.pct < MITIGATION_AURA_MIN_PCT
  );
}

/** 20–99% self-mitigation aura ids (the non-immune official table slice,
 * `MITIGATION_WALL_IDS`) and the deflections (`DEFLECTION_IDS`: Aspect of
 * the Turtle, fact4 D6) — "the target popped a real defensive during the
 * attempt". */
export const MITIGATION_AURA_IDS = new Set<string>([
  ...MITIGATION_WALL_IDS,
  ...DEFLECTION_IDS,
]);

/** The `MITIGATION_TABLE` key behind an aura found on a unit: the aura id
 * itself, or — for a wall whose row is keyed by its cast (Blur 198589 logs
 * aura 212800, Greater Invisibility 110959 logs 110960) — that cast id.
 * Enemy-def F-E1a: the `[ENEMY DEF]` aura loop and the KILL ATTEMPTS `popped
 * X` test both resolve an aura through this before asking any wall set. */
export function wallTableIdOfAura(auraSpellId: string): string {
  return SELF_WALL_AURA_TO_CAST_ID[auraSpellId] ?? auraSpellId;
}

/**
 * The names an `[ENEMY DEF]` line prints for a unit's OWN 20–99 % wall (an
 * event of kind "self"): the name of every `MITIGATION_AURA_IDS` row, and of
 * the aura a cast-keyed row logs (`SELF_WALL_AURA_TO_CAST_ID` — the line
 * names the aura it found). The gate that reads the kill-window spans back
 * off the text (`checkNoWindowAcrossOwnWall`) asks "is this percentage line a
 * wall" of the set the events themselves are built from, so a pressed self
 * defensive that prints a percentage without being a wall (Roar of Sacrifice,
 * `selfSaveReductionNames`) is not one. Read at call time.
 */
export function ownWallLineNames(): ReadonlySet<string> {
  const names = new Set<string>();
  const add = (id: string) => {
    const name = getEnglishSpellName(id, "");
    if (name) names.add(name);
  };
  for (const id of MITIGATION_AURA_IDS) add(id);
  for (const [aura, cast] of Object.entries(SELF_WALL_AURA_TO_CAST_ID))
    if (MITIGATION_AURA_IDS.has(cast)) add(aura);
  return names;
}

/** A school-limited IMMUNITY's mask: a pct-100 `MITIGATION_TABLE` row that
 * does not cover every school (Blessing of Protection 0x1, Spellwarding and
 * Cloak of Shadows 0x7e), or an immunity-kind save (`IMMUNITY_SAVE_AURA_NAMES`,
 * no table row) whose DB2 SCHOOL_IMMUNITY covers only some (Peaceweaver
 * 353319, 126 — fact6 D17). KILL ATTEMPTS calls it a full immunity only when
 * the team's damage was mostly in those schools (ruling A30), and the
 * `[ENEMY DEF]` label names them (`immunitySchoolWords`). Undefined = a full
 * immunity, an immunity-kind save with no partial DB2 mask, or no immunity
 * at all. */
export function limitedImmunitySchoolMask(spellId: string): number | undefined {
  const row = MITIGATION_TABLE[spellId];
  const mask =
    row && row.pct >= 100
      ? row.schoolMask
      : !row && IMMUNITY_SAVE_AURA_NAMES.has(spellId)
        ? immunitySchoolMask(spellId)
        : undefined;
  if (mask === undefined || mask === 0) return undefined;
  return (mask & ALL_SCHOOLS) === ALL_SCHOOLS ? undefined : mask;
}

/** Does immunity `immunityId` stop every school of `spellId`? The DB2
 * SCHOOL_IMMUNITY mask (`immunityCoversSpell`) when it has one; else a
 * school-limited immunity's hand mask (`limitedImmunitySchoolMask` — Cloak of
 * Shadows 31224 0x7e has no aura-39 row: its mechanism is aura 186, −200 %
 * spell hit); undefined when neither side knows (a full immunity with no
 * mask: Aspect of the Turtle, Die by the Sword — the caller keeps its own
 * rule). One reading for ABILITIES INTO IMMUNITY (`offensiveWasteAnalysis`)
 * and its gates (`corpusFactScan4` abilities-into, `scan5/damageBasis`
 * abilityIntoWallShare) — fact11 D20: physical Blackout Kick / Tiger Palm /
 * Rising Sun Kick listed "into" Cloak of Shadows, which the `[ENEMY DEF]`
 * label of the same round calls `immune to magic`. */
export function immunityStopsSpellSchool(
  immunityId: string,
  spellId: string,
): boolean | undefined {
  const official = immunityCoversSpell(immunityId, spellId);
  if (official !== undefined) return official;
  const mask = limitedImmunitySchoolMask(immunityId);
  const school = spellSchoolMask(spellId);
  if (mask === undefined || school === undefined) return undefined;
  return immunityMaskStopsSchool(mask, school);
}

/** Pipeline T124: does the damage-reduction wall behind aura `auraId` (its
 * signed `MITIGATION_TABLE` row, the aura's own or its cast's through
 * `castKeyOfAura`; pct < 100) reduce none of `spellId`'s schools? Anti-Magic
 * Zone (51052, runs as 145629, 0x7e) reduces magic damage only — a physical
 * Mortal Strike landed into it at full value. True only when the row's mask
 * leaves schools out and the spell's DB2 schools (`spellSchoolMask`) share
 * none of them; an immunity (pct 100) is `immunityStopsSpellSchool`'s. One
 * reading for ABILITIES INTO IMMUNITY/DR (`offensiveWasteAnalysis`) and its
 * gates (`corpusFactScan4` abilities-into, `scan5/damageBasis`
 * abilityIntoWallShare). */
export function drWallMissesSpellSchool(
  auraId: string,
  spellId: string,
): boolean {
  const key = castKeyOfAura(auraId, (id) => MITIGATION_TABLE[id] !== undefined);
  const row = key === undefined ? undefined : MITIGATION_TABLE[key];
  if (!row || row.pct >= 100) return false;
  const mask = row.schoolMask & ALL_SCHOOLS;
  if (mask === ALL_SCHOOLS) return false;
  const school = spellSchoolMask(spellId);
  return school !== undefined && (school & mask) === 0;
}

/** Is the aura `auraId` a pct-100 wall (an immunity or a deflection,
 * `MITIGATION_TABLE` through `wallTableIdOfAura`) that stops `spellId` —
 * every school of it, as far as the masks know (`immunityStopsSpellSchool`)?
 * The damage half of "why was this IMMUNE": a damage spell refused IMMUNE
 * is explained by an aura of this kind, never by a control avoidance
 * (fact11 D32, c73ff2b4 1:40: Lava Burst IMMUNE into Ice Block printed
 * `Precognition was up`). Also what `landedThroughWall` keys on. */
export function immunityStopsDamageSpell(
  auraId: string,
  spellId: string,
): boolean {
  if (!wallStopsEveryHit(auraId)) return false;
  return (
    (immunityStopsSpellSchool(auraId, spellId) ??
      immunityStopsSpellSchool(wallTableIdOfAura(auraId), spellId)) !== false
  );
}

/** Does the aura's signed `MITIGATION_TABLE` row stop every hit it covers
 * (pct 100: an immunity, school-limited or not, or a deflection)? */
export function wallStopsEveryHit(auraId: string): boolean {
  return (MITIGATION_TABLE[wallTableIdOfAura(auraId)]?.pct ?? 0) >= 100;
}

/** F15 / fact1215 C2 (2026-10-17): the words a school-limited immunity's
 * `[ENEMY DEF]` label names its schools by — `physical` (Blessing of
 * Protection), `magic` (Cloak of Shadows, Blessing of Spellwarding: every
 * school but physical), else the schools themselves. Read off
 * `limitedImmunitySchoolMask`, the mask KILL ATTEMPTS gates the same aura on
 * (0f894aee: `Cloak of Shadows (immune, 5.0s)` while 9 physical hits landed). */
export function immunitySchoolWords(mask: number): string {
  if (mask === 0x01) return "physical";
  if ((mask & ALL_SCHOOLS) === 0x7e) return "magic";
  const names = [
    "physical",
    "holy",
    "fire",
    "nature",
    "frost",
    "shadow",
    "arcane",
  ];
  return names.filter((_, i) => (mask & (1 << i)) !== 0).join("/");
}

/** A school-limited ABSORB's mask: a save with no `MITIGATION_TABLE` row
 * whose DB2 absorb covers only some schools — Anti-Magic Shell 48707 / 410358,
 * 0x7e (ruling A7-补: no percentage row; "学派判断直接读 DB2 吸收学派掩码").
 * Read through `saveSchoolMask`, the reader cd-hoarded's `coversCrisisSchool`
 * uses (F-H20), so the two sides cannot disagree on what AMS covers. KILL
 * ATTEMPTS credits such a save only when the team's damage was mostly in its
 * schools. Undefined = not a table-less school-limited absorb. */
export function limitedAbsorbSchoolMask(spellId: string): number | undefined {
  if (MITIGATION_TABLE[spellId]) return undefined;
  const mask = saveSchoolMask(spellId);
  return mask === undefined || (mask & ALL_SCHOOLS) === ALL_SCHOOLS
    ? undefined
    : mask;
}

/** An external save: a cast that helps the ALLY it is cast on. The friendly
 * roster (`EXTERNAL_DEF_IDS`) plus the enemy-only sets — instant heals (Lay on
 * Hands; enemy-def F-E4), grips / redirects (Leap of Faith, Intervene, Roar
 * of Sacrifice, Master's Call; F-E9, rulings A20 + U3) and the casts that put
 * an immunity on an ally (Guardian of the Forgotten Queen, Time Stop). One
 * test for the `[ENEMY DEF]` external branch, the KILL ATTEMPTS
 * `saved by external (X)` attribution and `selfSaveCasts`' "on an ally it is
 * an external, not a self-save" rule. */
export function isExternalSaveId(spellId: string): boolean {
  return (
    EXTERNAL_DEF_IDS.has(spellId) ||
    ENEMY_ALLY_SAVE_IDS.has(spellId) ||
    ENEMY_REDIRECT_SAVE_IDS.has(spellId) ||
    spellId in ENEMY_IMMUNITY_EXTERNAL_CASTS
  );
}

/**
 * Does `[ENEMY DEF]` speak for an enemy press of this spell — its own id or an
 * effect aura it leaves is a wall, an immunity, a self-save or an external in
 * this module's sets? Asked by the `[ENEMY UTILITY]` line (fact1215 C7), which
 * prints only the presses no other enemy family prints (Vanish → 11327 and
 * Lichborne already read `[ENEMY DEF]`).
 */
export function enemyDefSpeaksForPress(spellId: string): boolean {
  return [...castAndEffectIds(spellId)].some(
    (id) =>
      MITIGATION_AURA_IDS.has(wallTableIdOfAura(id)) ||
      IMMUNITY_IDS.has(id) ||
      isImmunitySaveAura(id) ||
      SELF_SAVE_IDS.has(id) ||
      isExternalSaveId(id),
  );
}

/** Reliability audit B4a (2026-09-25): an enemy's own save that carries no
 * percentage mitigation — Guardian Spirit on itself, Desperate Prayer, Touch
 * of Karma, Renewing Blaze, Life Cocoon on itself, Rallying Cry, Zephyr — the
 * product's "major" lists (external ∪ big defensive) ∩ `NO_MITIGATION_IDS`
 * (`hasNoOwnPercentage`, which keeps Blessing of Sacrifice in it).
 * Neither the mitigation-aura test nor the external branch saw these, so a
 * kill attempt the target survived with one was attributed "not enough
 * damage" (a9bc48b5 @2:14: the priest's self Guardian Spirit at 2:16 and
 * Desperate Prayer at 2:20). Both lists are already registered in
 * curatedIdRegistry.
 *
 * Triage 2026-09-29 (enemy-def F-E7 / F-E4 / F-E9; rulings A11, A20): plus the
 * enemy-only sets of `data/spellIdLists.ts` — absorb / heal / avoidance saves
 * outside the major lists (Dark Pact, Evasion, Healthstone, Ice Barrier …),
 * and the ally-castable heals and redirects when cast on oneself (Lay on
 * Hands, Roar of Sacrifice, Master's Call). a0a48716: Death Pact at 1:39 and
 * Lichborne at 1:41 had no line; ae9d6fbc: "Dark Pact" 0 times in the prompt. */
export const SELF_SAVE_IDS: ReadonlySet<string> = new Set<string>([
  ...[
    ...EXTERNAL_DEF_IDS,
    ...(
      (spellIdListsData as unknown as { bigDefensiveSpellIds?: string[] })
        .bigDefensiveSpellIds ?? []
    ).map(String),
  ]
    .filter(hasNoOwnPercentage)
    // …but not an invisibility (rulings R58 / R61): a fact line of its own,
    // no cause of a kill attempt
    .filter((id) => !(id in INVISIBLE_FACT_LINE_IDS)),
  ...ENEMY_ONLY_SAVE_IDS,
]);

/** A press's own SPELL_MISSED row lies within this of it. */
export const SAVE_PRESS_MISS_MS = 200;

/**
 * Did this press of a save aimed at an enemy miss, so that no save went up?
 * Its own SPELL_MISSED row beside it, and no aura of the save on the unit
 * around it (fact7 D36, 9121b496 0:20: Touch of Karma logged MISS on the
 * warrior 1 ms later, and no Karma aura was up before 1:53). The press still
 * spent the cooldown; it just protected nobody.
 */
function savePressMissed(
  enemy: Pick<ICombatUnit, "id" | "auraEvents" | "missesOut">,
  spellId: string,
  ms: number,
): boolean {
  const missed = (enemy.missesOut ?? []).some(
    (m) =>
      m.spellId === spellId && Math.abs(m.timestamp - ms) <= SAVE_PRESS_MISS_MS,
  );
  if (!missed) return false;
  const ids = new Set([spellId, ...effectAurasOfCast(spellId)]);
  return !(enemy.auraEvents ?? []).some(
    (a) =>
      !!a.spellId &&
      ids.has(a.spellId) &&
      a.destUnitId === enemy.id &&
      a.logLine.event !== LogEvent.SPELL_AURA_REMOVED &&
      Math.abs(a.logLine.timestamp - ms) <= SAVE_CAST_AURA_PAIR_S * 1000,
  );
}

/** The enemy's own presses of a `SELF_SAVE_IDS` save on itself, in cast
 * order (seconds from match start). An external-capable one (Guardian
 * Spirit, Life Cocoon, Lay on Hands, Roar of Sacrifice) counts only when its
 * cast target is the caster — cast on an ally it is an external, which the
 * external branch already reports. */
export function selfSaveCasts(
  enemy: ICombatUnit,
  matchStartMs: number,
  /** the round's units, for a summon's press of its owner's save (Master's
   * Call is pressed by the hunter's pet); absent = the unit's own casts */
  units?: readonly ICombatUnit[],
  /** the round's end (`roundEndMs`): the hidden-press reading's window, as
   * the cooldown ledger's — a press logged past it is no press of the round
   * (codex 80-WSL-BWC-1 #8: a SUCCESS in a Shuffle log's tail turned an
   * in-round hidden press into a no-press save) */
  toMs: number = Infinity,
): Array<{
  atSeconds: number;
  spellId: string;
  spellName: string;
  unseenPress?: true;
  noPressLogged?: true;
  /** the activation is its proc's own (`isProcOwnActivationAt` with the
   * proc's row: Well-Honed Instincts' Frenzied Regeneration) — nobody
   * pressed it (B192 review 3: KILL ATTEMPTS read it `popped`) */
  procOwned?: true;
  /** T549: the press was the unit's pet's (`petPressedSaveRows`) — the
   * source its aura on the unit carries */
  presserId?: string;
}> {
  const out: Array<{
    atSeconds: number;
    spellId: string;
    spellName: string;
    unseenPress?: true;
    noPressLogged?: true;
    procOwned?: true;
    presserId?: string;
  }> = [];
  // T549 (GH #268 E1): a save the unit's pet pressed as its own spell
  // (Master's Call, the pet's 53271 with no 272682 row) is the unit's press
  const petPresses = petPressedSaveRows(enemy, SELF_SAVE_IDS);
  for (const cast of [...(enemy.spellCastEvents ?? []), ...petPresses]) {
    if (cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (!cast.spellId || !SELF_SAVE_IDS.has(cast.spellId)) continue;
    if (isExternalSaveId(cast.spellId) && cast.destUnitId !== enemy.id)
      continue;
    const pet = "petCastSpellId" in cast ? (cast as PetPressRow) : undefined;
    if (
      pet
        ? petSavePressMissed(enemy, pet, units ?? [], SAVE_PRESS_MISS_MS)
        : savePressMissed(enemy, cast.spellId, cast.logLine.timestamp)
    )
      continue;
    out.push({
      atSeconds: (cast.logLine.timestamp - matchStartMs) / 1000,
      spellId: cast.spellId,
      spellName: getEnglishSpellName(cast.spellId, cast.spellName),
      ...(pet ? { presserId: pet.srcUnitId } : {}),
    });
  }
  // a pet's press is a logged press: a reading below of the same save near
  // it (an unseen batch, an aura with no press) is that press (codex
  // 85-tk-L11-T549-1 #7)
  const nearPetPress = (id: string, ms: number) =>
    petPresses.some(
      (p) =>
        p.spellId === id &&
        Math.abs(p.logLine.timestamp - ms) <= SAVE_CAST_AURA_PAIR_S * 1000,
    );
  // fact3 D35: a press made while the unit was unseen — no row, its aura new
  // in the batch that re-states the unit (`hiddenPressMs`), timed there
  for (const id of hiddenPressCandidates(enemy, (x) => SELF_SAVE_IDS.has(x)))
    for (const ms of hiddenPressMs(enemy, id, matchStartMs, toMs)) {
      if (nearPetPress(id, ms)) continue;
      out.push({
        atSeconds: (ms - matchStartMs) / 1000,
        spellId: id,
        spellName: getEnglishSpellName(id, ""),
        unseenPress: true,
      });
    }
  // …and the save an aura of the unit's own put up with no press of it at
  // all — a talent's or the spell's own rider (user ruling 2026-10-27,
  // DB2 descriptions): Guardian Spirit while channeling Divine Hymn (64843,
  // baseline), Ice Barrier with a Blazing Barrier (431066 / 333373), Frenzied
  // Regeneration from Well-Honed Instincts (377847). 605 manifest, self-save
  // auras the holder put on itself with no press of them within
  // SAVE_CAST_AURA_PAIR_S: Ice Barrier 365, Frenzied Regeneration 283,
  // Guardian Spirit 116, Blessing of Sacrifice 8.
  const pressIdsOf = (castId: string) =>
    new Set([
      castId,
      ...effectAurasOfCast(castId),
      // Renewing Blaze's self-HoT can be triggered by Obsidian Scales.
      // The cooldown ledger already recognizes its distinct aura id.
      ...(castId === "374348" ? (AURA_ONLY_ACTIVATION_IDS[castId] ?? []) : []),
    ]);
  const pets = (units ?? []).filter((u) => u.ownerId === enemy.id);
  const pressMsOf = (ids: ReadonlySet<string>) =>
    [enemy, ...pets].flatMap((u) =>
      (u.spellCastEvents ?? [])
        .filter(
          (c) =>
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            !!c.spellId &&
            (ids.has(c.spellId) ||
              castsOfEffectAura(c.spellId).some((x) => ids.has(x))),
        )
        .map((c) => c.logLine.timestamp),
    );
  const castOfAura = new Map<string, string>();
  for (const id of SELF_SAVE_IDS)
    for (const a of pressIdsOf(id))
      if (!castOfAura.has(a)) castOfAura.set(a, id);
  // the unit's own rows on itself, for "was this aura already up just
  // before this row" (`ownAuraUpBeforeRow`, T259)
  const ownRawRows = (enemy.auraEvents ?? []).filter(
    (b) => b.srcUnitId === enemy.id && b.destUnitId === enemy.id,
  );
  const ownRows = dropAuraRebroadcasts(ownRawRows);
  type OwnRow = (typeof ownRows)[number];
  const procOf = (m: OwnRow) => {
    const def = m.spellId ? CRISIS_PROC_ANSWERS.get(m.spellId) : undefined;
    return def?.via === "aura" &&
      m.logLine.event === LogEvent.SPELL_AURA_APPLIED
      ? def
      : undefined;
  };
  // A proc's activation is its FRESH marker — one not already up just
  // before its row (`ownAuraUpBeforeRow`: within its life from its run's
  // start, not until a REMOVED the log never showed; one half of a
  // re-broadcast pair is not among the kept rows, so never fresh) — paired
  // with the ONE aura row it activated: the closest APPLIED / REFRESH of a
  // save its proc casts (codex 85-mac-minifix-T259-1c #2 — 11dfa802 r3:
  // the press's APPLIED 71.571 s, its cast row 71.572, the proc's REFRESH
  // 71.586, the marker 71.587; the earlier row took the marker).
  const freshMarkers = ownRows.filter(
    (m) => procOf(m) && !ownAuraUpBeforeRow(enemy, ownRows, m),
  );
  const procRows = new Set<OwnRow>();
  for (const m of freshMarkers) {
    const def = procOf(m)!;
    let best: OwnRow | undefined;
    let bestGap = Infinity;
    for (const b of ownRows) {
      const ev = b.logLine.event;
      if (
        ev !== LogEvent.SPELL_AURA_APPLIED &&
        ev !== LogEvent.SPELL_AURA_REFRESH
      )
        continue;
      if (b.auraType === "DEBUFF") continue;
      const castId = b.spellId ? castOfAura.get(b.spellId) : undefined;
      if (castId === undefined || !def.triggers.has(castId)) continue;
      const gap = Math.abs(b.logLine.timestamp - m.logLine.timestamp);
      if (gap <= PROC_OWN_ACTIVATION_PAIR_MS && gap < bestGap) {
        best = b;
        bestGap = gap;
      }
    }
    if (best) procRows.add(best);
  }
  const markerNear = (markers: readonly OwnRow[], castId: string, ms: number) =>
    markers.some(
      (m) =>
        procOf(m)!.triggers.has(castId) &&
        Math.abs(m.logLine.timestamp - ms) <= PROC_OWN_ACTIVATION_PAIR_MS,
    );
  const auraMarkers = ownRawRows.filter((m) => procOf(m));
  // the last stated proc activation per aura: a re-listing inside its life
  // is that activation (codex 85-mac-minifix-T259-1c #1)
  const procRunAt = new Map<string, number>();
  const pressMsByCast = new Map<string, number[]>();
  const pressedNear = (castId: string, auraId: string, ms: number) =>
    (
      pressMsByCast.get(castId) ??
      pressMsByCast
        .set(
          castId,
          pressMsOf(
            new Set([...pressIdsOf(castId), ...castsOfEffectAura(auraId)]),
          ),
        )
        .get(castId)!
    ).some((p) => Math.abs(p - ms) <= SAVE_CAST_AURA_PAIR_S * 1000);
  for (const a of dropAuraRebroadcasts(enemy.auraEvents ?? [])) {
    // an APPLIED; a REFRESH only as a proc's own activation below (a proc
    // that fires while the aura it casts is up refreshes it — 12dc512f r3:
    // pressed 174.755 s, the proc's REFRESH 176.347 s, its marker 1 ms on)
    const refresh = a.logLine.event === LogEvent.SPELL_AURA_REFRESH;
    if (a.logLine.event !== LogEvent.SPELL_AURA_APPLIED && !refresh) continue;
    if (a.srcUnitId !== enemy.id || a.destUnitId !== enemy.id) continue;
    // a transfer external's link on its own caster is no save of theirs
    // (`isCasterSideLinkAura`; 605 preview: 17 Blessing of Sacrifice links
    // read as the paladin's own absorb)
    if (a.spellId && isCasterSideLinkAura(a.spellId, true)) continue;
    // …and a harmful aura is none either (codex 20-G2 #1: Touch of Karma's
    // reflected-damage debuff 124280 on the monk read as a second absorb)
    if (a.auraType === "DEBUFF") continue;
    const castId = a.spellId ? castOfAura.get(a.spellId) : undefined;
    if (castId === undefined) continue;
    const ms = a.logLine.timestamp;
    // A low-HP proc's own activation (`isProcOwnActivationAt`, T134) is
    // stated whatever stands beside it: the hidden-press reading refuses it
    // (a re-stating batch), and a press a second later is the player's own
    // on top of it, with its own line (18e3feae r4: the proc 0:41 at 41 %,
    // the press 0:42). Once per activation: the row its fresh marker paired
    // (`procRows` above). Well-Honed Instincts' marker is its own 120 s
    // lockout, so a marker inside it is the log re-listing it (codex
    // 85-tk-CD-T134-1 #1 — 4faf00ba: up at 5:04.588, re-listed with its
    // marker at 5:06.232). A fresh marker's activation does not ask the
    // saved aura's own clock (T259 — 8416188b r1: pressed 20:01:57.596 with
    // no REMOVED, re-listed 58.885, the proc 20:02:02.347 lost its line to
    // "still up"). Beside a marker that is no new one, the aura is no
    // proc's: the run re-listed (up by its own clock, or inside the last
    // stated activation's life), a press whose cast row has its own line
    // (codex 85-mac-minifix-T259-1 #1 / -1b #1), or an activation the log
    // shows with no press — stated as such, as before (-1b #2: a press made
    // unseen beside a still-running marker, its earlier run REMOVED).
    let procOwned = false;
    if (isProcOwnActivationAt(enemy, castId, ms)) {
      const procAt = procRunAt.get(a.spellId!);
      if (procRows.has(a)) {
        procRunAt.set(a.spellId!, ms);
        procOwned = true;
      }
      // beside a fresh marker but not its row: the press's own aura (its
      // cast row has the line) or an echo of the activation
      else if (markerNear(freshMarkers, castId, ms)) continue;
      else if (
        refresh ||
        ownAuraUpBeforeRow(enemy, ownRows, a) ||
        (procAt !== undefined &&
          ms - procAt <= hiddenAuraLifeMs(a.spellId!, enemy, procAt)) ||
        (markerNear(auraMarkers, castId, ms) &&
          pressedNear(castId, a.spellId!, ms))
      )
        continue;
    } else {
      if (refresh) continue;
      // the hidden-press reading's — but not the copy another cast of the
      // unit brought (Divine Hymn's Guardian Spirit, `isCastBorneAuraAt`):
      // that reading refuses it, and its batch is the cast's own aura rows,
      // so it is stated here (codex 85-tk-L8-T336-1 #1: b81efd46 r1 61.8 s,
      // e7444643 r5 94.0 s, a431153b r2 98.5 s lost their line) — nor a row
      // it found no charge for that lists no run under way again (T276: an
      // aura another spell put up, Mass Barrier's Blazing Barrier — codex
      // 85-tk-L2-T276-3 #2)
      const noChargeSave = (until: number) =>
        chargelessBatchAuraMs(enemy, castId, matchStartMs, until).includes(
          ms,
        ) && !relistedRunAt(enemy, a.spellId!, ms, until);
      if (
        isResyncBatchAt(enemy, ms) &&
        !isCastBorneAuraAt(enemy, a.spellId!, ms) &&
        !noChargeSave(toMs)
      )
        continue;
      if (pressedNear(castId, a.spellId!, ms)) continue;
      if (nearPetPress(castId, ms)) continue;
    }
    out.push({
      atSeconds: (ms - matchStartMs) / 1000,
      spellId: castId,
      spellName: getEnglishSpellName(castId, a.spellName ?? ""),
      noPressLogged: true,
      ...(procOwned ? { procOwned: true as const } : {}),
    });
  }
  return out.sort((a, b) => a.atSeconds - b.atSeconds);
}

/**
 * The mechanism a PRESSED self defensive's `[ENEMY DEF]` line states, by the
 * name the line prints (`selfSaveCasts`' `spellName`) — the gate's side of
 * `selfDefensiveMechanism` (`checkEnemyDefSaveEffect`). Read at call time:
 * the spell names load after this module does (`ensureAnalysisData`). Two
 * ids of one name state one mechanism (`test/selfDefensiveMechanism.test.ts`).
 */
export function selfSaveMechanismOfName(
  spellName: string,
): SelfDefensiveMechanism | undefined {
  for (const id of SELF_SAVE_IDS) {
    if (getEnglishSpellName(id, "") !== spellName) continue;
    const mechanism = selfDefensiveMechanism(id);
    if (mechanism) return mechanism;
  }
  return undefined;
}

/**
 * The printed names of the pressed self defensives whose `[ENEMY DEF]` label
 * is a percentage (`selfDefensiveMechanism` kind `reduction` — Roar of
 * Sacrifice): the lines that take a wall's form without being a wall, each
 * explained by `selfReductionLegend`. One reading for the legend's writer
 * (`formatTimeline.ts`) and its gate (`checkEnemyDefSaveEffect`). Read at
 * call time, as `selfSaveMechanismOfName` is.
 */
export function selfSaveReductionNames(): string[] {
  const names = new Set<string>();
  for (const id of SELF_SAVE_IDS) {
    if (selfDefensiveMechanism(id)?.kind !== "reduction") continue;
    const name = getEnglishSpellName(id, "");
    if (name) names.add(name);
  }
  return [...names];
}

/** How long before its aura a logged cast can still be the press that put
 * it up (an `[ENEMY DEF]` aura kind's `pressSeconds`). */
export const PRESS_TO_AURA_MAX_S = 1;
/** …and how long AFTER its aura the press's own cast line may be logged —
 * the shared measured lag (`AURA_BEFORE_CAST_ROW_MAX_MS`; fact3 D32: a
 * Vanish cast 53 ms after its aura read `[no press logged]` beside a second
 * `[ENEMY UTILITY]` line; corpusFactScan: Die by the Sword at 104 ms). */
export const AURA_BEFORE_CAST_MAX_S = AURA_BEFORE_CAST_ROW_MAX_MS / 1000;

/** Both the enemy defensive line and the death recap use log milliseconds. */
export function pressMatchesAuraStart(pressS: number, auraS: number): boolean {
  const dMs = Math.round(pressS * 1000) - Math.round(auraS * 1000);
  return (
    dMs <= AURA_BEFORE_CAST_MAX_S * 1000 && -dMs <= PRESS_TO_AURA_MAX_S * 1000
  );
}

/** An observed duration as the `[ENEMY DEF]` line prints it: one decimal. */
export function renderedObservedSeconds(observedSeconds: number): number {
  return Math.round(observedSeconds * 10) / 10;
}

/**
 * An external as its `[ENEMY DEF]` line prints it — `m:ss … (N.Ns)`: the
 * rendered second and the printed length. A reader adding the two gets the
 * end the kill-window span is cut at, to the second (codex review of
 * enemy-def F-E2, 2026-10-03: an external at 24.9 s lasting 11.2 s prints
 * `0:24 … (11.2s)`; cut at the raw 36.1 s the next span read `0:36`, the
 * printed facts give 0:35). Undefined when the event has no paired aura, or
 * a length that rounds to 0.0 s (codex review, 2026-10-04).
 *
 * Since pipeline T163 the end is the LATER of that printed sum and the
 * aura's logged end (the paired interval's `auraToS`): the printed sum alone opened
 * `defenseless` up to a second before the log shows the external gone (605:
 * 373 owner views of 6,030 externals had a window opening before it, 21 of
 * them printing an earlier second). A reader adding the line's two numbers
 * gets an end at or before the span's start, never after it.
 *
 * An external whose end the log never showed (`endNotLogged`: the line
 * prints `end not logged`, no length) keeps its span here, at the interval
 * builder's official-length cap. The one reader cuts `[KILL WINDOW]
 * defenseless` with it, and "defenseless" claims that nothing was up: an
 * aura that may still be up for all the log says cannot be read as gone.
 */
export function renderedExternalSpanS(
  d: Pick<IEnemyDefensiveEvent, "atSeconds" | "observedSeconds"> &
    Partial<Pick<IEnemyDefensiveEvent, "auraToS" | "pairedToS">>,
): { from: number; to: number } | undefined {
  if (d.observedSeconds === undefined) return undefined;
  // a length that prints as 0.0s protected nothing the reader can see
  const length = renderedObservedSeconds(d.observedSeconds);
  if (length <= 0) return undefined;
  const from = toRenderSecond(d.atSeconds);
  // …and never before the aura's logged end (pipeline T163, GH #173 item
  // 46): floor(start) + length is short of it by the start's fraction, and
  // by the press-to-aura lag when the line is anchored on the press
  // (8888b780: `defenseless 1:36` while Time Dilation ran to 1:37.09), and
  // "defenseless" says nothing was up. The later of the two: the page's
  // own sum still never lies after the span's start. The paired interval's
  // end (`pairedToS`, or the mitigation externals' `auraToS`) when the event
  // carries it, else start + length.
  return {
    from,
    to: Math.max(
      from + length,
      d.pairedToS ?? d.auraToS ?? d.atSeconds + d.observedSeconds,
    ),
  };
}

/**
 * The part of a unit's OWN 20–99 % wall (an event of kind "self") that a
 * kill-window span is cut on (`computeOffensiveWindows` step 2b) —
 * "defenseless" says nothing was up:
 *
 *  - a wall the span's state machine does not time — its spell is outside
 *    the kill-window roster, or the log has no press behind this aura
 *    (`pressSeconds` undefined: a proc, a re-application): the whole aura,
 *    from its start (`atSeconds`, where the `[ENEMY DEF]` line is anchored)
 *    for as long as the event says it was up. An end the log never showed
 *    (`endNotLogged`) is the interval builder's official-length cap — the
 *    aura may still be up, and that cannot be read as gone (ruling D6, as
 *    for an external);
 *  - a press the state machine times (`pressIsTimed`) keeps that reading —
 *    "not defenseless" from its CAST line for the official length (ruling
 *    D6), however early the aura ended. What is cut on top of that hold is
 *    the aura itself: the gap to a cast line logged AFTER it
 *    (`AURA_BEFORE_CAST_MAX_S` at most), so the span ends with the aura in the
 *    second its line prints, and a logged end past the official length (user
 *    ruling 2026-10-31, fact7 D76: 831c3fd5, Obsidian Scales paused 5 s by
 *    Time Stop, 12 s official, REMOVED 17 s after the press). With no logged
 *    end there is only the gap.
 *
 * Raw instants, as the Spirit of Redemption cut (step 2d), not the rendered
 * pair of an external (`renderedExternalSpanS`): floored to the line's
 * second, the cut takes the last fraction of a second before the wall out
 * of the span — the hits that forced it.
 * Undefined for every other kind, for a wall with no length, and when
 * nothing is left to cut.
 */
export function ownWallSpanS(
  d: Pick<
    IEnemyDefensiveEvent,
    "kind" | "atSeconds" | "pressSeconds" | "observedSeconds"
  >,
  pressIsTimed: boolean,
): { from: number; to: number } | undefined {
  if (d.kind !== "self") return undefined;
  if (d.observedSeconds !== undefined)
    return { from: d.atSeconds, to: d.atSeconds + d.observedSeconds };
  return pressIsTimed &&
    d.pressSeconds !== undefined &&
    d.pressSeconds > d.atSeconds
    ? { from: d.atSeconds, to: d.pressSeconds }
    : undefined;
}

/**
 * fact1215 R7 (2026-10-18, user approved): the unit's OWN immunity (kind
 * "immune": Vanish, Ice Block, a school immunity …) or absorb shield (a
 * self-save whose effect or mechanism is an absorb: Anti-Magic Shell)
 * cuts a kill-window span as its own 20–99 % wall does — "defenseless"
 * says nothing was up (3867e9ef: Vanish inside `defenseless 1:27–2:21`;
 * 1120cb61: a 494k Anti-Magic Shell inside 0:29–0:55). A heal, a rewind, a
 * heal or cheat-death proc is no defense that was up (the 1215 verification:
 * Crimson Vial / Healthstone, Alter Time) and cuts nothing — but the two
 * cheat-death procs whose aura makes the holder unkillable cut for that
 * aura's run (`procSaveLastsItsAura`, `unkillableSeconds`). The same reading
 * as `ownWallSpanS` (a press the state machine times keeps its
 * official-length hold, past which a logged end counts; an end the log never
 * showed is the interval builder's official-length cap).
 */
export function ownSaveSpanS(
  d: Pick<
    IEnemyDefensiveEvent,
    | "kind"
    | "atSeconds"
    | "pressSeconds"
    | "observedSeconds"
    | "effect"
    | "mechanism"
    | "unkillableSeconds"
  > &
    Partial<Pick<IEnemyDefensiveEvent, "pairedToS">>,
  pressIsTimed: boolean,
): { from: number; to: number } | undefined {
  // a cheat-death proc whose aura keeps its holder alive: the aura's run
  // (user ruling 2026-11-28, pipeline T328)
  if (d.kind === "self-save" && d.unkillableSeconds !== undefined)
    return d.unkillableSeconds > 0
      ? { from: d.atSeconds, to: d.atSeconds + d.unkillableSeconds }
      : undefined;
  const cuts =
    d.kind === "immune" ||
    (d.kind === "self-save" &&
      (d.effect === "absorb" || d.mechanism?.kind === "absorb"));
  if (!cuts) return undefined;
  const span = ownWallSpanS({ ...d, kind: "self" }, pressIsTimed);
  // an immunity a summon applies goes up after its press (Guardian of the
  // Forgotten Queen's 228050, ~0.2 s on): press + length stops short of the
  // aura's end by that lag, and "defenseless" says nothing was up (codex
  // 85-tk-L13-T566-1 #1: b303f290 r0, a window opened at 149.781 s under a
  // shield that ran to 150.041 s) — never before the paired aura's end, as
  // an external's span (`renderedExternalSpanS`)
  return span && d.pairedToS !== undefined
    ? { from: span.from, to: Math.max(span.to, d.pairedToS) }
    : span;
}

/**
 * fact1215 R7: an area save (kind "area", anchored on its cast — ruling A15)
 * cuts the span of a unit that CARRIES its aura: every interval of the cast's
 * effect aura (`effectAurasOfCast`: Rallying Cry 97462 → 97463, Spirit Link
 * Totem 98008 → 325174) on `holder`, applied by that caster or its summon
 * (the totem) any time inside the save's lifetime — a unit that walks into
 * Spirit Link late, or leaves and comes back, is covered for each visit
 * (codex 20-F15-31) — for as long as each was up (1120cb61: Rallying Cry on
 * the Death Knight 0:29.5–0:42.5 inside `defenseless 0:29–0:55`). Two
 * warriors' Rallying Cries each read their own aura. An aura the log writes
 * with no source counts by the cast's name (Anti-Magic Zone's 145629, fact11
 * D15). A save with no aura on the unit (Darkness, an Anti-Magic Zone the
 * log writes no aura for) cuts nothing here.
 */
export function areaSaveSpansOnS(
  d: Pick<IEnemyDefensiveEvent, "kind" | "spellId" | "atSeconds" | "casterId">,
  holderIntervals: readonly ISaveAuraInterval[],
  /** is this aura source the save's caster or a summon of it */
  fromCaster: (srcUnitId: string | undefined) => boolean,
  lifetimeS: number,
): Array<{ from: number; to: number }> {
  if (d.kind !== "area") return [];
  const effects = new Set(effectAurasOfCast(d.spellId));
  // fact11 D15 (211fe2a6 r0 1:48): an area aura the log writes with no
  // source — Anti-Magic Zone's 145629, every one of its APPLIED rows
  // `0000000000000000,nil` — is paired with no cast by the generated table
  // and fails the caster test; it is the save's own when it carries the
  // cast's name and went up inside the save's lifetime
  const name = getEnglishSpellName(d.spellId, "");
  const nilSourceCarry = (x: ISaveAuraInterval) =>
    (!x.srcUnitId || x.srcUnitId === NO_TARGET_GUID) &&
    name !== "" &&
    getEnglishSpellName(x.spellId, "") === name;
  return holderIntervals
    .filter(
      (x) =>
        ((effects.has(x.spellId) && fromCaster(x.srcUnitId)) ||
          nilSourceCarry(x)) &&
        x.fromS >= d.atSeconds - 0.5 &&
        x.fromS <= d.atSeconds + Math.max(lifetimeS, SAVE_CAST_AURA_PAIR_S) &&
        x.toS > x.fromS,
    )
    .map((x) => ({ from: x.fromS, to: x.toS }));
}

/**
 * fact11 D17 (26b28640 0:42): an own wall that empowers an aura its caster
 * puts on its allies — the wall reaches every carrier of that aura while both
 * are up. Aura Mastery 31821 empowers Devotion Aura 465: the 24 % team-wide
 * reduction `MITIGATION_TABLE` already prices (全团减伤). Filed `self` (the
 * caster's own wall), it cut only the paladin's spans: the Balance Druid
 * under the paladin's Devotion Aura read `defenseless 0:44–1:12` through
 * Aura Mastery's 0:42.6–0:50.6. Registered in curatedIdRegistry.
 * Under Concentration Aura the same press is no wall at all
 * (`auraMasteryBranch.ts`, ruling R53): its 31821 interval never reaches
 * this map's readers.
 */
export const AURA_EMPOWERING_WALLS: ReadonlyMap<string, string> = new Map([
  ["31821", "465"],
]);

/**
 * The spans (match seconds) in which an `AURA_EMPOWERING_WALLS` wall of `d`'s
 * caster reached `holderId` through the empowered aura: the wall's own span
 * ∩ each run of that aura from the caster in the holder's shared intervals
 * (`saveAuraIntervals` — the one aura lifecycle: a run up since before the
 * round, a REMOVED the log wrote with no source, codex 20-F26-03 #2). [] for
 * the caster itself (its own wall covers it), for any other wall, and for a
 * holder with no run of the aura from the caster.
 */
export function empoweredAuraSpansOnS(
  d: Pick<IEnemyDefensiveEvent, "spellId" | "casterId">,
  wallSpan: { from: number; to: number } | undefined,
  holderId: string,
  holderIntervals: readonly ISaveAuraInterval[],
): Array<{ from: number; to: number }> {
  const auraId = AURA_EMPOWERING_WALLS.get(d.spellId);
  if (!auraId || !wallSpan || holderId === d.casterId) return [];
  return holderIntervals
    .filter((x) => x.spellId === auraId && x.srcUnitId === d.casterId)
    .map((r) => ({
      from: Math.max(r.fromS, wallSpan.from),
      to: Math.min(r.toS, wallSpan.to),
    }))
    .filter((r) => r.from < r.to);
}

/**
 * Does a span printed `a–b` hold the second an own-wall `[ENEMY DEF]` line
 * is printed at? Whole render seconds; the span's own first and last second
 * are not "held".
 *
 * Why the ends are open: a kill window is cut at the wall's raw instants
 * (`ownWallSpanS`; a press the state machine times ends the span no later
 * than its aura's start) and both ends are printed floored. The piece before
 * the wall ENDS at the aura's start and prints its second — the line's own;
 * the piece after STARTS where the wall ended and prints that second, which
 * is the line's again when the wall lasted under a second. So the one second
 * a cut span can share with the wall's line is its own boundary second — a
 * wall line strictly between the two printed ends means the span runs across
 * a wall that was up.
 */
export function spanHoldsOwnWallSecond(
  fromSecond: number,
  toSecond: number,
  wallSecond: number,
): boolean {
  return wallSecond > fromSecond && wallSecond < toSecond;
}

/** An observed aura ended this much before its full duration → "removed
 * early" (dispelled, broken by damage/immunity rules, or cancelled). One
 * second of slack absorbs the log's aura-event jitter. */
export const REMOVED_EARLY_SLACK_S = 1;

/** Did an aura of `caster`'s that ran `observedS` end early of its full
 * length (`buffFullDurationForCaster`, `REMOVED_EARLY_SLACK_S`; a hasted
 * length against the channel bound) — the `[ENEMY DEF]` line's length-alone
 * reading of `— removed early`. */
export function endsEarlyOnLength(
  spellId: string,
  caster: ICombatUnit,
  observedS: number,
): boolean {
  const full = buffFullDurationForCaster(spellId, caster);
  if (full === undefined) return false;
  // a length that moves with haste has no fixed end to be early of (fact8
  // D38, `runsWithHaste` in timelineHelpers); the channel bound stands in
  if (HASTE_DURATION_SPELL_IDS.has(spellId))
    return observedS < full * CHANNEL_STOPPED_MAX_SHARE;
  return observedS < full - REMOVED_EARLY_SLACK_S;
}

/**
 * Could an aura of `holder`'s that the log first showed in the re-stating
 * batch at `batchMs` (a press made while the unit was unseen —
 * `[pressed while unseen]`) and that it then showed for `observedS` have
 * run its full length? The press lies at most `unseenLeadMs` before the
 * batch, so its life is up to `observedS` + that lead. A `— removed early`
 * read on length alone holds only when even that falls short (pipeline
 * T321, 0284fcd9 r1 2:37: Cloak of Shadows 2.4 s seen + 3.1 s unseen of
 * 5.0 s printed `removed early`). One predicate for the `[ENEMY DEF]` line
 * and its audit (scan5/t194c `unseenTailRemovedEarly`).
 */
export function unseenTailCouldBeFull(
  holder: ICombatUnit,
  spellId: string,
  observedS: number,
  batchMs: number,
): boolean {
  const leadMs = unseenLeadMs(holder, batchMs);
  // the shown length as the line prints it, so the scan re-reading the
  // printed `N.Ns` decides alike (codex 85-tk-L5-T321-1 #2)
  return !endsEarlyOnLength(
    spellId,
    holder,
    renderedObservedSeconds(observedS) + leadMs / 1000,
  );
}

// A pet's confirmed removal on its owner is a timeline observation only.
// It neither spends an inferred player charge nor proves immunity (A6).
export function petRemovalEvents(
  holder: ICombatUnit, combat: { startTime: number; units: Record<string, ICombatUnit> },
  end: number, existing: readonly IEnemyDefensiveEvent[],
): IEnemyDefensiveEvent[] {
  const start = combat.startTime;
  const pets = Object.values(combat.units).filter(u => u.ownerId === holder.id && u.id.startsWith("Pet-"));
  if (!pets.length) return [];
  const out: IEnemyDefensiveEvent[] = [];
  for (const castId of MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS) {
    const effects = new Set(effectAurasOfCast(castId));
    for (const a of holder.auraEvents ?? []) {
      if (a.destUnitId !== holder.id || a.auraType === "DEBUFF" ||
          a.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
          !a.spellId || !effects.has(a.spellId)) continue;
      const pet = pets.find(u => u.id === a.srcUnitId);
      const ms = a.logLine.timestamp;
      if (!pet || ms < start || ms > end || isResyncBatchAt(holder, ms)) continue;
      const success = (pet.spellCastEvents ?? []).find(c =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.destUnitId === holder.id && c.spellId === a.spellId &&
        c.logLine.timestamp >= start && c.logLine.timestamp <= end &&
        Math.abs(c.logLine.timestamp - ms) <= SAVE_CAST_AURA_PAIR_S * 1000);
      if (!success) continue;
      const atSeconds = (success.logLine.timestamp - start) / 1000;
      // A player command can have another ID for the same removal.
      // Only a matching pet success and buff on this holder qualify.
      if ([...existing, ...out].some(e =>
          MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS.has(e.spellId) &&
          e.kind === "self-save" &&
          Math.abs(e.atSeconds - atSeconds) <= SAVE_CAST_AURA_PAIR_S)) continue;
      out.push({
        kind: "self-save", atSeconds, spellId: castId,
        spellName: getEnglishSpellName(castId, a.spellName),
        casterId: pet.id, casterName: pet.name, petApplied: true, removedEarly: false,
        pressSrcUnitId: pet.id, pressSpellId: a.spellId,
        pressLineIndex: success.logLine.lineIndex,
        mechanism: selfDefensiveMechanism(castId),
      });
    }
  }
  return out;
}

export interface IEnemyDefensiveEvent {
  /** The unit's pet pressed it as its own spell: the `[ENEMY DEF]` line says
   * so (`PET_PRESS_NOTE`). */
  petApplied?: true;
  atSeconds: number;
  /** An aura kind's PRESS: the logged cast of the same button by the same
   * enemy that put the aura up — the one nearest the aura, at most
   * `PRESS_TO_AURA_MAX_S` before it or `AURA_BEFORE_CAST_MAX_S` after.
   * The `[ENEMY DEF]` line reads HP at this instant (`hpAtPress`, A21) —
   * the aura can land a few ms after damage the press already took.
   * Undefined when no such cast is logged (a proc / an aura-only press):
   * the line falls back to `atSeconds`. */
  pressSeconds?: number;
  /** The press's cast spell when it is not `spellId` — an aura kind prints
   * its aura, and the cast that put it up can be another spell (Restoral
   * 388615 for Peaceweaver 353319, Vanish 1856 for 11327). With
   * `pressSrcUnitId` (the presser, when not `casterId`: a team proc's
   * carrier), what `hpAtPress` needs to know the press's own heal (T189). */
  pressSpellId?: string;
  pressSrcUnitId?: string;
  /** the log line of another unit's press row (set with `pressSrcUnitId`) */
  pressLineIndex?: number;
  /** fact1215 C5 (2026-10-18): a wall aura with no press of it logged — not
   * of the button, not of a cast whose effect it is (`castsOfEffectAura`) —
   * is a copy a talent or proc put up (Smoke Screen's 3 s Survival of the
   * Fittest with Exhilaration, Ancient of Lore). Its line says so, and it is
   * never `removed early` on length alone: its own length is not the
   * pressed spell's. */
  noPressLogged?: true;
  /** the activation is its proc's own (`selfSaveCasts`' `procOwned`:
   * Well-Honed Instincts' Frenzied Regeneration) — the line is tagged
   * `[no press logged]` and no press beside it is its own. The scan of that
   * tag reads the line's owner here (scan5/pressEffect). */
  procOwned?: true;
  /** fact3 D35: pressed while the holder was unseen (`hiddenPressMs`) — the
   * press row is lost; `atSeconds` is the instant the log showed its aura,
   * the latest the press can have been. */
  unseenPress?: true;
  spellId: string;
  spellName: string;
  /** the enemy who pressed it */
  casterName: string;
  casterId?: string;
  /** "self" = a wall on the caster (pct < 100); "immune" = pct 100; "external" = cast on another enemy; "self-save" = the caster's own defensive outside the wall table (`SELF_SAVE_IDS` — see `mechanism` — or an effect save — see `effect`); "area" = an area save anchored on its cast (`ENEMY_AREA_SAVE_IDS`): who pressed it and when, nothing else */
  kind: "self" | "immune" | "external" | "self-save" | "area" | "passive";
  /** Set on a self-save whose line carries an effect note
   * (`enemySaveEffectNote`): `(absorb Nk, Ts)` — Feign Death (`effectSaves`,
   * ruling D8) and a pressed self defensive whose mechanism is an absorb —
   * or `(heal proc)` / `(cheat-death proc)`. */
  effect?: EnemySaveEffect;
  /** What a PRESSED self defensive does (`selfDefensiveMechanism`, user
   * ruling 2026-10-11) — the label its line prints. Undefined on every other
   * kind, and on a press no source classifies (the line then prints no
   * label; never a purpose). */
  mechanism?: SelfDefensiveMechanism;
  /** What an `effect: "absorb"` save's shield absorbed while it was up
   * (`absorbedDuring`); undefined when the log names no absorb line for it. */
  absorbedAmount?: number;
  /** A heal fact press (`HEAL_FACT_LINE_IDS`): what it healed its caster
   * for (`healFactAmount`) — the line prints `heal Nk` (GH #225 A7). */
  healedAmount?: number;
  /** official mitigation pct (self / immune; an ally copy's 15 % — F15 C1); undefined for other externals and for an immunity-kind save, which has no table row */
  pct?: number;
  /** A team proc on a carrier that is not its source (F20 ruling 3,
   * Peaceweaver): the monk whose press put it up, and that press's spell. */
  procSource?: { unitName: string; spellName?: string };
  /** who received an external */
  recipientName?: string;
  recipientId?: string;
  /** A cheat-death proc whose aura keeps its holder alive
   * (`procSaveLastsItsAura`, user ruling 2026-11-28, pipeline T328): how
   * long that aura ran inside the round. Not printed — the line stays
   * `(cheat-death proc)`; read by `ownSaveSpanS`. */
  unkillableSeconds?: number;
  /** Length of the paired aura interval in seconds; undefined when no
   * interval could be paired. The OBSERVED duration — except with
   * `endNotLogged`, where it is only the interval builder's cap. */
  observedSeconds?: number;
  /** The log has no end for this aura (no REMOVED / BROKEN), and the round
   * did not simply end on it: `observedSeconds` is then the official length
   * the interval builder closed it at, not an observation, and the
   * `[ENEMY DEF]` line prints `end not logged` in its place (user ruling D6,
   * 2026-10-10). On the 605 new-season files 1,302 of 7,541 lines with a
   * duration had no logged end — Vanish 538, Greater Invisibility 320, Mass
   * Invisibility 189 — and 1,129 printed the official maximum
   * (fix-FT/t07-enemydef-vs-raw-605.txt): `Mass Invisibility (immune, 12.0s)`
   * on a mage hit 3.3 s later. Never set with `removedEarly` / `upAtRoundEnd`. */
  endNotLogged?: true;
  /** The paired aura interval of an external, so the `[ENEMY DEF]` line can
   * compute what the attackers did during it (GH #91,
   * `externalDamageForApplication`). Undefined when no interval was paired. */
  auraFromS?: number;
  auraToS?: number;
  /** The paired interval's end of ANY external (the immunity externals
   * carry no `auraFromS` / `auraToS`: those switch the during-it measurement
   * on) — the end a `defenseless` cut never stops short of
   * (`renderedExternalSpanS`, pipeline T163). */
  pairedToS?: number;
  auraInferredStart?: boolean;
  durationIsLowerBound?: boolean;
  auraInferredEnd?: boolean;
  /** the paired interval's closing row (`IAuraInterval.toRow`) */
  auraToRow?: { ms: number; lineIndex: number };
  auraSrcName?: string;
  /** observed duration fell short of the caster's full duration by more than the slack */
  removedEarly: boolean;
  /** What the log itself says ended a `removedEarly` aura (FT-T08 step 3):
   * a dispel / steal, its holder's death, an absorb used up. Set only with
   * `removedEarly`; an empty reading means the log gives no cause. */
  earlyEnd?: IAuraEndFromLog;
  /** The instant `earlyEnd` was read at — the interval's closing row, epoch
   * ms. Set with `earlyEnd`; what scan5/t08 asks the death-teardown
   * predicate of, so the scan reads the producer's own span (FIX-CONTRACT
   * §7). */
  earlyEndAtMs?: number;
  /** The aura was still up when the round ended — its REMOVED is logged
   * after it, or the log has none and the round ended inside the aura's
   * official length: shorter than its full duration, but not removed early. */
  upAtRoundEnd?: true;
  /** GH #195 (user ruling 2026-11-07): a stealth-kind immunity closed at an
   * aimed hit (`ISaveAuraInterval.endedByHit`) — its length is up to that
   * hit, and its aura may have run on: not removed early. */
  endedByHit?: true;
}

/** The `[ENEMY DEF]` note of a stealth-kind immunity an aimed hit ended
 * (`IEnemyDefensiveEvent.endedByHit`); defined beside the clause pattern
 * that reads it. */
export { ENEMY_DEF_ENDED_BY_HIT } from "./selfDefensiveMechanism";

const DIRECT_SWING_EVENTS: ReadonlySet<string> = new Set([
  LogEvent.SWING_DAMAGE,
  LogEvent.SWING_DAMAGE_LANDED,
  LogEvent.RANGE_DAMAGE,
  LogEvent.SWING_MISSED,
  LogEvent.RANGE_MISSED,
]);

/**
 * GH #195: is a spell row (`rowSpellId`, a hit or a miss) the effect of a
 * cast (`castSpellId`) aimed at its target — by the cast's own identity: the
 * same id, an effect id of the cast or the cast an effect id of the row
 * (`castAndEffectIds`: Outbreak 77575 → Virulent Plague 191587), or, for a
 * pair no table links, the same English name. One reading for
 * `stealthImmunityHitMs` and scan5 fact11's `aimedHitAfterMs` (pipeline
 * T380, codex 85-tk-L1-T325-3 #8: the gate matched by name alone and missed
 * a Virulent Plague miss the producer reads as Outbreak's).
 */
export function castAimsSpellRow(
  castSpellId: string,
  castSpellName: string | undefined,
  rowSpellId: string,
  rowSpellName: string | undefined,
): boolean {
  return (
    castAndEffectIds(rowSpellId).has(castSpellId) ||
    castAndEffectIds(castSpellId).has(rowSpellId) ||
    getEnglishSpellName(castSpellId, castSpellName) ===
      getEnglishSpellName(rowSpellId, rowSpellName)
  );
}

/**
 * The first single-target hit on the carrier of a stealth-kind immunity
 * (`ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS`: Burrow, Vanish, Mass Invisibility)
 * more than `STEALTH_IMMUNITY_IN_FLIGHT_MS` after the aura went up and
 * before `toMs` — log ms, undefined when none. User ruling 2026-11-07 (GH
 * #195, fact11 D31 — narrows U-KA3: be1686eb r0, a Bear's melee swing on a
 * Vanished rogue 1.28 s in, the line read `(immune, 1.5s)`): from that hit
 * on, the unit is no longer immune. Single target is
 *  - a melee swing or ranged auto-attack (any source, a pet's too) — one a
 *    shield ate whole or the carrier dodged too (the D31 swing is a
 *    SWING_MISSED ABSORB: the carrier was swung at), or
 *  - a non-periodic spell hit or miss whose source pressed that spell at the carrier
 *    (a SUCCESS row of it, `castAndEffectIds` or the same English name, with
 *    the carrier as its target) after the aura went up.
 * A DoT's tick, area damage (no press aimed at the carrier) and a hit in
 * the first second stay no evidence, as U-KA3 has it. A hit in the closing
 * row's own millisecond counts when it was logged before that row
 * (`toRow`): a swing and the REMOVED it caused share their millisecond.
 */
export function stealthImmunityHitMs(
  holder: Pick<ICombatUnit, "id" | "damageIn"> &
    Partial<Pick<ICombatUnit, "missesIn">>,
  fromMs: number,
  toMs: number,
  units: readonly ICombatUnit[],
  toRow?: { ms: number; lineIndex: number },
  /** the first stretch after `fromMs` in which a hit is no evidence; the
   * healer-exposure hide reads its own `HIDE_SETTLE_MS` (codex
   * 85-tk-L3-T305-1i #2) */
  inFlightMs: number = STEALTH_IMMUNITY_IN_FLIGHT_MS,
): number | undefined {
  const byId = new Map(units.map((u) => [u.id, u]));
  const beforeEnd = (t: number, lineIndex: number | undefined): boolean =>
    t < toMs ||
    (toRow !== undefined &&
      t === toRow.ms &&
      // a row past a clipped end (the round's) stays out (codex 20-F26-08)
      toRow.ms <= toMs &&
      lineIndex !== undefined &&
      lineIndex < toRow.lineIndex);
  let first: number | undefined;
  const rows = [
    ...(holder.damageIn ?? []),
    // an IMMUNE miss is the immunity holding, not the unit being hit
    ...(holder.missesIn ?? []).filter((m) => m.missType !== "IMMUNE"),
  ];
  for (const r of rows) {
    const t = r.logLine.timestamp;
    if (t <= fromMs + inFlightMs || !beforeEnd(t, r.logLine.lineIndex))
      continue;
    if (first !== undefined && t >= first) continue;
    const event = r.logLine.event as string;
    if (DIRECT_SWING_EVENTS.has(event)) {
      first = t;
      continue;
    }
    if (
      (event !== LogEvent.SPELL_DAMAGE && event !== LogEvent.SPELL_MISSED) ||
      !r.spellId
    )
      continue;
    const src = byId.get(r.srcUnitId);
    if (!src) continue;
    const aimed = (src.spellCastEvents ?? []).some(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.destUnitId === holder.id &&
        c.logLine.timestamp >= fromMs &&
        c.logLine.timestamp <= t &&
        !!c.spellId &&
        castAimsSpellRow(c.spellId, c.spellName, r.spellId!, r.spellName),
    );
    if (aimed) first = t;
  }
  return first;
}

/**
 * The aura intervals on `unit` that the enemy-save predicate reads: the
 * builder's intervals with a re-announced aura joined back into one press
 * (F-E12). The aura's source is looked up among `team` (the unit's own side):
 * a talent-lengthened duration caps an unclosed aura, and the join reads the
 * source's casts. One builder for the `[ENEMY DEF]` events and for the KILL
 * ATTEMPTS attribution's "applied inside the span / up at its start" tests,
 * so the two agree on when a save began and ended.
 */
export function saveAuraIntervals(
  unit: ICombatUnit,
  team: readonly ICombatUnit[],
  combat: {
    startTime: number;
    endTime: number;
    units?: Record<string, ICombatUnit>;
  },
): ISaveAuraInterval[] {
  // One computation per round object, unit and team (combatMemo.ts; pipeline
  // T201): every reader of "what save was on this unit" rebuilt the list —
  // 0.6 s of an 11.9 s three-owner prompt build. The intervals are shared and
  // read-only (a reader that clips one copies it).
  return combatMemo(
    combat,
    `saveAuraIntervals|${identityToken(unit)}|${unitTokens(team)}`,
    roundFingerprint(combat, [unit], team),
    () => saveAuraIntervalsUncached(unit, team, combat),
  );
}

/** The defensive event and kill-attempt coverage reading for one holder. */
export function readDefensiveAuraIntervals(
  holder: ICombatUnit,
  team: readonly ICombatUnit[],
  combat: Parameters<typeof saveAuraIntervals>[2],
  defensiveState = new DefensiveState(),
): ISaveAuraInterval[] {
  return defensiveState.boundedAuraIntervals(
    holder,
    saveAuraIntervals(holder, team, combat),
    combat.units ?? {},
    combat.startTime,
  );
}

/** `saveAuraIntervals` without the per-round memo (the equality test reads
 * both). */
export function saveAuraIntervalsUncached(
  unit: ICombatUnit,
  team: readonly ICombatUnit[],
  combat: {
    startTime: number;
    endTime: number;
    units?: Record<string, ICombatUnit>;
  },
): ISaveAuraInterval[] {
  const castersById = new Map(team.map((e) => [e.id, e]));
  // The log's own id for each source name on this unit's auras. A name is not
  // a key: one player can be logged under two (138e632d: "Antagonist" in 9
  // lines, "Antagonist-Balnazzar-US" in 20,778), and the unit keeps one.
  const srcIdByName = new Map<string, string>();
  for (const a of unit.auraEvents ?? []) {
    if (a.destUnitId !== unit.id || !a.srcUnitId) continue;
    if (!srcIdByName.has(a.srcUnitName))
      srcIdByName.set(a.srcUnitName, a.srcUnitId);
  }
  // one read of a caster's cast rows per (caster, spell), not one per
  // interval (T39: every interval of the unit filtered the caster's whole
  // cast list — 3.1 s of a ×12 report render)
  const castSecondsMemo = new Map<string, readonly number[]>();
  const castSecondsOf = (
    srcUnitName: string,
    spellId: string,
  ): readonly number[] => {
    const key = `${spellId}\u0000${srcUnitName}`;
    let seconds = castSecondsMemo.get(key);
    if (!seconds) {
      const srcId = srcIdByName.get(srcUnitName);
      const casts = (
        srcId !== undefined
          ? castersById.get(srcId)
          : team.find((e) => e.name === srcUnitName)
      )?.spellCastEvents;
      seconds = pressSecondsOfAura(casts, spellId, combat.startTime);
      // a folded rider shield (Chi Cocoon) has no cast of its own: the
      // press that carries it (`riderCastsOfShield`: Enveloping Mist, the
      // Invoke) is its press, so a REFRESH beside one is a second shield
      // (codex 85-tk-L13-T622-1 #1, 7b07c1de r4: Enveloping Mist at 91.525
      // and 93.945, the shield applied 91.564 and refreshed 93.974 — one
      // line, one event for two)
      if (isFoldedRiderShieldId(spellId)) {
        const carriers = riderCastsOfShield(spellId);
        seconds = [
          ...seconds,
          ...(casts ?? [])
            .filter(
              (c) =>
                c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                !!c.spellId &&
                carriers.includes(c.spellId),
            )
            .map((c) => (c.logLine.timestamp - combat.startTime) / 1000),
        ].sort((a, b) => a - b);
      }
      castSecondsMemo.set(key, seconds);
    }
    return seconds;
  };
  // a re-announced aura is already one interval (`joinReappliedIntervals`
  // runs inside `buildAuraIntervals`, GH #136.3)
  return splitAtRepressRefresh(
    // an Aura Mastery that took the immunity branch is no wall: its 31821
    // interval is out for every reader of these — the wall line, the
    // `defenseless` cut, KILL ATTEMPTS (`withoutImmunityBranchWalls`,
    // ruling R53, pipeline T213); its line is the immunity aura's
    withoutImmunityBranchWalls(
      unit,
      buildAuraIntervals(unit, combat, castersById),
      combat.startTime,
    ),
    unit,
    combat.startTime,
    castSecondsOf,
  ).map((iv) => {
    const srcUnitId = srcIdByName.get(iv.srcUnitName);
    const out = srcUnitId === undefined ? iv : { ...iv, srcUnitId };
    // the stealth-kind immunities (Burrow, Vanish, Mass Invisibility): the
    // kill windows time Greater Invisibility's wall by its official length on
    // purpose (`computeOffensiveWindows`, ruling D6)
    if (!ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS.has(iv.spellId)) return out;
    const roundUnits = Object.values(combat.units ?? {});
    // an end the log never showed is over at the holder's own action
    // (`untargetableEndS`), hit or no hit (batch review 80-PIPE-107-B94: a
    // Mass Invisibility with no later hit kept its 12 s cap for the kill
    // windows while the cast bar 2 s in had ended it)
    const actMs = Math.round(
      combat.startTime +
        untargetableEndS(unit, iv, combat.startTime, roundUnits) * 1000,
    );
    const capMs = Math.round(combat.startTime + iv.toS * 1000);
    const withAction =
      actMs < capMs
        ? { ...out, untargetableToS: (actMs - combat.startTime) / 1000 }
        : out;
    // GH #195: a stealth-kind immunity ends at the first single-target hit
    // past its first second (`stealthImmunityHitMs`)
    // …unless the immunity was over before it: an end the log never showed
    // is over at the holder's first own action (`untargetableEndS`, the one
    // reading the kill windows and the CC samplers share), not at the
    // builder's official-length cap (pipeline T113, fact13 D21: a hit
    // 10.8 s in closed a Mass Invisibility whose holder began a cast 9.0 s
    // in). The interval is still cut at the hit — the attackers reached the
    // unit there, what every reader of the interval had (the kill attempts'
    // "did not hold") — and carries `overBeforeHit`: the hit is not the
    // length its `[ENEMY DEF]` line states, which stays `end not logged`.
    const fromMs = combat.startTime + iv.fromS * 1000;
    const hitMs = stealthImmunityHitMs(
      unit,
      fromMs,
      combat.startTime + iv.toS * 1000,
      roundUnits,
      iv.toRow,
    );
    if (hitMs === undefined) return withAction;
    // in whole ms: the action's own row is not before itself
    const overMs = actMs;
    // the hit ends the immunity, not the aura: an end the log never showed
    // stays unshown (`inferredEnd`, ruling P-FU-b8 — a hit does not prove
    // the aura was up until it)
    // and the closing row is the aura's, not this end's — nor is the cap's
    // anchor: `toS − capFromS` is the official length only on the end the
    // builder capped (T210, GH #218 2.11)
    const { toRow: _auraRow, capFromS: _capAnchor, ...cut } = out;
    return {
      ...cut,
      toS: (hitMs - combat.startTime) / 1000,
      endedByHit: true as const,
      ...(overMs < hitMs
        ? {
            overBeforeHit: true as const,
            untargetableToS: (overMs - combat.startTime) / 1000,
          }
        : {}),
    };
  });
}

export { PRESS_REFRESH_PAIR_MS } from "../data/castEffectAuras";

/**
 * Is the cast at `pressS` a press landing on a copy of the aura that was
 * already up — after the aura's start, inside the span `splitAtRepressRefresh`
 * does not cut, with the REFRESH it made beside it? fact7 D27 (163de8f1 1:00):
 * Exhilaration's Survival of the Fittest went up at .584 and the hunter's own
 * press at .932 refreshed it, which is why it ran 8.3 s and not the copy's 3.
 */
function pressRefreshedCopy(
  unit: Pick<ICombatUnit, "auraEvents">,
  iv: Pick<IAuraInterval, "spellId" | "fromS">,
  pressS: number,
  startTime: number,
): boolean {
  if (pressS <= iv.fromS || pressS > iv.fromS + SAVE_CAST_AURA_PAIR_S)
    return false;
  const pressMs = startTime + pressS * 1000;
  return (unit.auraEvents ?? []).some(
    (a) =>
      a.spellId === iv.spellId &&
      a.logLine.event === LogEvent.SPELL_AURA_REFRESH &&
      Math.abs(a.logLine.timestamp - pressMs) <= PRESS_REFRESH_PAIR_MS,
  );
}

/**
 * Round-1 retest (fact1215 idx 55, R8 family): a SPELL_AURA_REFRESH its
 * source logged with a cast of that spell (within `SAVE_CAST_AURA_PAIR_S`)
 * is a second PRESS — the first one ends there and the second starts (the
 * rule ruling A51 gave controls: a cast-backed REFRESH is a new
 * application). `buildAuraIntervals` extends through every REFRESH, which is
 * right for coverage ("was it up") and wrong for a press's length: 332b9b2f's
 * Obsidian Scales printed `(30%, 22.7s)` for a press at 0:12.98 refreshed by
 * a second press at 0:23.64. A REFRESH with no cast beside it (a talent, a
 * proc) stays part of the press.
 */
export function splitAtRepressRefresh(
  intervals: readonly IAuraInterval[],
  unit: ICombatUnit,
  startTime: number,
  castSecondsOf: (srcUnitName: string, spellId: string) => readonly number[],
): ISaveAuraInterval[] {
  const out: ISaveAuraInterval[] = [];
  // the unit's REFRESH rows, indexed once (one pass per interval read every
  // aura event: the ×12 first-paint fixture spent ~7 s per render here)
  const refreshesOf = new Map<string, number[]>();
  for (const a of unit.auraEvents ?? []) {
    if (a.logLine.event !== LogEvent.SPELL_AURA_REFRESH) continue;
    const key = `${a.spellId}\u0000${a.srcUnitName}`;
    const list = refreshesOf.get(key) ?? [];
    list.push((a.timestamp - startTime) / 1000);
    refreshesOf.set(key, list);
  }
  for (const iv of intervals) {
    const casts = castSecondsOf(iv.srcUnitName, iv.spellId);
    // fact11 D33 (c73ff2b4 0:32): inside the pairing window of the start a
    // REFRESH can be the start's own press landing on a copy
    // (`pressRefreshedCopy`), so there it cuts only when the log pairs both
    // ends tightly — a press beside the APPLIED and another beside the
    // REFRESH (Ice Barrier pressed 32.385, re-pressed 33.126 with its REFRESH
    // at 33.125: both lines read the whole 4.8 s and 351k)
    const pairS = PRESS_REFRESH_PAIR_MS / 1000;
    const pressedAt = (s: number) =>
      casts.some((c) => Math.abs(c - s) <= pairS);
    const startPressed = !iv.inferredStart && pressedAt(iv.fromS);
    const cuts = (refreshesOf.get(`${iv.spellId}\u0000${iv.srcUnitName}`) ?? [])
      .filter(
        (t) =>
          t < iv.toS &&
          (t > iv.fromS + SAVE_CAST_AURA_PAIR_S
            ? casts.some((c) => Math.abs(c - t) <= SAVE_CAST_AURA_PAIR_S)
            : t > iv.fromS + 2 * pairS && startPressed && pressedAt(t)),
      )
      .sort((a, b) => a - b);
    let from = iv.fromS;
    let inferredStart = iv.inferredStart;
    // a piece the re-press ends has a logged end: no cap, no cap anchor
    const { capFromS: _cap, ...closed } = iv;
    for (const cut of cuts) {
      if (cut <= from) continue;
      out.push({
        ...closed,
        fromS: from,
        toS: cut,
        inferredStart,
        inferredEnd: false,
        endedByRepress: true,
        ...(from !== iv.fromS ? { startedByRepress: true as const } : {}),
      });
      from = cut;
      inferredStart = false;
    }
    out.push(
      from === iv.fromS
        ? { ...iv }
        : { ...iv, fromS: from, inferredStart, startedByRepress: true },
    );
  }
  return out;
}

/** An aura interval that also carries its source's unit id (the builder's
 * `IAuraInterval` has the logged name only). */
export type ISaveAuraInterval = IAuraInterval & {
  srcUnitId?: string;
  /** the press ended where the same source pressed it again (a cast-backed
   * REFRESH, `splitAtRepressRefresh`) — not removed early */
  endedByRepress?: true;
  /** the press began at a REFRESH its source pressed (the run before it
   * `endedByRepress`): what the aura did before it is the earlier press's */
  startedByRepress?: true;
  /** a stealth-kind immunity a single-target hit ended past its first
   * second (`stealthImmunityHitMs`, GH #195): `toS` is that hit */
  endedByHit?: true;
  /** with `endedByHit`: the log never showed the aura's end and its holder
   * acted before that hit (`untargetableEndS`, pipeline T113) — the
   * immunity was over sooner than `toS`, by an end the log does not show,
   * and the `[ENEMY DEF]` line reads `end not logged` */
  overBeforeHit?: true;
  /** with `overBeforeHit`: that action's instant, seconds since the match
   * start (`untargetableEndS` of the interval) — where the protection ended
   * for every span reader */
  untargetableToS?: number;
};

/**
 * Did `unit` apply this aura? By unit id — the logged name is compared only
 * when the interval carries no id. 138e632d: every aura of the Demon Hunter
 * "Antagonist" is logged from "Antagonist-Balnazzar-US", so compared by name
 * none of his own walls rendered an `[ENEMY DEF]` line while KILL ATTEMPTS
 * (which reads the aura, not the name) said `popped Blur`. On 101 of the 605
 * S2 files 1 of 1,285 player-rounds is logged under two names
 * (fix-KA/nameProbe.ts, 2026-10-01).
 */
export function isIntervalFrom(
  iv: ISaveAuraInterval,
  unit: Pick<ICombatUnit, "id" | "name">,
): boolean {
  return iv.srcUnitId !== undefined
    ? iv.srcUnitId === unit.id
    : iv.srcUnitName === unit.name;
}

/**
 * The aura an external cast put on its recipient: the interval of the cast's
 * aura id (the cast id itself, or the immunity a summon applies —
 * `ENEMY_IMMUNITY_EXTERNAL_CASTS`) that starts within `SAVE_CAST_AURA_PAIR_S`
 * of the cast — from THIS caster (the aura's source id), the nearest one:
 * two Death Knights' Anti-Magic Shells on one ally 0.8 s apart are two
 * presses, not one (codex review, 2026-10-03). The caster test is skipped
 * for an immunity a summon applies (Guardian of the Forgotten Queen's aura
 * comes from the guardian). Undefined for a grip / redirect — the move
 * itself, its aura (Leap of Faith's is ~1 s) is no buff with a duration
 * (rulings A20 + U3) — and for a cast that leaves no aura (Lay on Hands).
 * One pairing for the `[ENEMY DEF]` external line's duration and for KILL
 * ATTEMPTS' "the external was still on the target when the attempt began".
 */
export function externalAuraOf(
  castSpellId: string,
  castAtSeconds: number,
  recipientIntervals: readonly ISaveAuraInterval[],
  casterId?: string,
): ISaveAuraInterval | undefined {
  if (ENEMY_REDIRECT_SAVE_IDS.has(castSpellId)) return undefined;
  const summoned = castSpellId in ENEMY_IMMUNITY_EXTERNAL_CASTS;
  // the summon's aura comes from the summon — never from another PLAYER: a
  // player source other than the caster is another caster's press (codex
  // 60-POSTHOC-10e #1: evoker B's Time Stop paired with evoker A's aura and
  // read "removed early" after 0.08 s)
  return auraPairedToCast(
    ENEMY_IMMUNITY_EXTERNAL_CASTS[castSpellId] ?? castSpellId,
    castAtSeconds,
    summoned && casterId !== undefined
      ? recipientIntervals.filter(
          (iv) =>
            iv.srcUnitId === undefined ||
            iv.srcUnitId === casterId ||
            !iv.srcUnitId.startsWith("Player-"),
        )
      : recipientIntervals,
    summoned ? undefined : casterId,
  );
}

function isObservedAllyShell(spellId: string): boolean {
  return spellId === "410358";
}

/** Resolve the aura that the external event was paired with. Its recorded
 * interval stays authoritative even when the visibility update was late. */
export function externalAuraOfEvent(
  event: Pick<
    IEnemyDefensiveEvent,
    "spellId" | "atSeconds" | "casterId" | "auraFromS"
  >,
  intervals: readonly ISaveAuraInterval[],
): ISaveAuraInterval | undefined {
  if (isObservedAllyShell(event.spellId)) {
    return intervals.find(
      (iv) =>
        iv.spellId === event.spellId &&
        iv.srcUnitId === event.casterId &&
        iv.fromS === event.auraFromS,
    );
  }
  return externalAuraOf(
    event.spellId,
    event.atSeconds,
    intervals,
    event.casterId,
  );
}

/** `externalAuraOf`'s pairing itself: the interval of `auraId` that starts
 * within `SAVE_CAST_AURA_PAIR_S` of the cast, the nearest one — from
 * `casterId` when one is given and the interval carries a source id. */
function auraPairedToCast(
  auraId: string,
  castAtSeconds: number,
  holderIntervals: readonly ISaveAuraInterval[],
  casterId: string | undefined,
): ISaveAuraInterval | undefined {
  let best: ISaveAuraInterval | undefined;
  for (const iv of holderIntervals) {
    // the id itself, or the cast's own effect under another id (fact2 C10 —
    // a self-save pressed as 342245 runs as 342246)
    if (castKeyOfAura(iv.spellId, (id) => id === auraId) === undefined)
      continue;
    const gap = Math.abs(iv.fromS - castAtSeconds);
    if (gap > SAVE_CAST_AURA_PAIR_S) continue;
    if (
      casterId !== undefined &&
      iv.srcUnitId !== undefined &&
      iv.srcUnitId !== casterId
    )
      continue;
    if (!best || gap < Math.abs(best.fromS - castAtSeconds)) best = iv;
  }
  return best;
}

/** The press logged its own miss row (IMMUNE, MISS, REFLECT …) on the
 * ally it was cast at, within the cast-row lag (`CAST_ROW_LAG_MAX_MS`) —
 * the external never reached it. The `[ENEMY DEF]` builder drops an
 * unpaired external press on it (fact3 D24); scan5/listGap asks the same
 * test of a listed enemy press with no line (GH #249). */
export function externalPressMissed(
  caster: ICombatUnit,
  cast: ICombatUnit["spellCastEvents"][number],
  recipientId: string,
): boolean {
  const castMs = cast.logLine.timestamp;
  const sameSpellCastMs = (caster.spellCastEvents ?? [])
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        e.spellId === cast.spellId,
    )
    .map((e) => e.logLine.timestamp);
  return (caster.missesOut ?? []).some(
    (m) =>
      m.spellId === cast.spellId &&
      m.destUnitId === recipientId &&
      m.missType !== "ABSORB" &&
      missBelongsToCast(
        sameSpellCastMs,
        castMs,
        m.timestamp,
        CAST_ROW_LAG_MAX_MS,
      ),
  );
}

/** fact11 D34 (c73ff2b4 1:48): an immunity save's press whose aura the log
 * never shows — a Frost Mage's Mass Invisibility 414664 pressed inside its
 * Greater Invisibility, no 414664 aura row anywhere in the file. The
 * `[ENEMY DEF]` aura loop reads immunities off aura intervals only, so the
 * press had no line. A fact line only (`(immune, no aura logged)`): no span,
 * no attribution reads it — the untargetable spans stay the auras'.
 * `events` = the unit's `enemyDefensiveEvents`; a press within
 * `PRESS_TO_AURA_MAX_S` of one of them, or of any row of its aura on the
 * unit (a refresh of a copy already up), is that event's. */
export function immunityPressesWithoutAura(
  enemy: ICombatUnit,
  events: readonly Pick<
    IEnemyDefensiveEvent,
    "spellId" | "atSeconds" | "pressSeconds"
  >[],
  combat: { startTime: number },
  roundEndAtMs: number,
): Array<{
  atSeconds: number;
  spellId: string;
  spellName: string;
  /** the immunity aura the press would have put up (its label's key) */
  auraId: string;
}> {
  const out: Array<{
    atSeconds: number;
    spellId: string;
    spellName: string;
    auraId: string;
  }> = [];
  for (const c of enemy.spellCastEvents ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !c.spellId) continue;
    const ms = c.logLine.timestamp;
    if (ms < combat.startTime || ms > roundEndAtMs) continue;
    const auraIds = [c.spellId, ...effectAurasOfCast(c.spellId)].filter(
      isImmunitySaveAura,
    );
    if (auraIds.length === 0) continue;
    const t = (ms - combat.startTime) / 1000;
    const near = (x: number) => Math.abs(x - t) <= PRESS_TO_AURA_MAX_S;
    if (
      events.some(
        (e) =>
          auraIds.includes(e.spellId) && near(e.pressSeconds ?? e.atSeconds),
      )
    )
      continue;
    if (
      (enemy.auraEvents ?? []).some(
        (a) =>
          !!a.spellId &&
          auraIds.includes(a.spellId) &&
          near((a.logLine.timestamp - combat.startTime) / 1000),
      )
    )
      continue;
    out.push({
      atSeconds: t,
      auraId: auraIds[0]!,
      spellId: c.spellId,
      spellName:
        IMMUNITY_SAVE_AURA_NAMES.get(c.spellId) ??
        getEnglishSpellName(c.spellId, c.spellName ?? ""),
    });
  }
  return out;
}

/** How far apart one press's copies of its aura go up on its targets. */
const SAME_PRESS_COPY_MS = 50;

/** fact11 D45 (faede60a 0:35): the allies an immunity save's own press put
 * the same aura on — Mass Invisibility 414664 applied to the mage, a monk and
 * a warrior in one millisecond. Their copies are not their own presses (the
 * aura loop drops a copy whose source is another unit), so the line read as
 * the mage's alone. The caster's `[ENEMY DEF]` line names them; nothing else
 * reads it. */
export function immunityAlsoOn(
  caster: Pick<ICombatUnit, "id">,
  spellId: string,
  atSeconds: number,
  enemies: readonly ICombatUnit[],
  combat: { startTime: number },
): ICombatUnit[] {
  if (!isImmunitySaveAura(spellId)) return [];
  const atMs = combat.startTime + atSeconds * 1000;
  return enemies.filter(
    (e) =>
      e.id !== caster.id &&
      (e.auraEvents ?? []).some(
        (a) =>
          a.spellId === spellId &&
          a.srcUnitId === caster.id &&
          a.destUnitId === e.id &&
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          Math.abs(a.logLine.timestamp - atMs) <= SAME_PRESS_COPY_MS,
      ),
  );
}

/**
 * Every defensive an enemy unit pressed this round, in cast order — the
 * events the `[ENEMY DEF]` line renders. Self-mitigation and immunities come
 * from the enemy's OWN aura intervals (source = the enemy itself, so a
 * talent-shared copy applied by an ally is not "the target popped a wall");
 * externals from SPELL_CAST_SUCCESS onto another enemy, paired with the
 * recipient's aura interval when one starts within 1.5 s of the cast — plus
 * externals seen only as the recipient's aura (cast event missing from the log).
 *
 * `roundEndAtMs` = the round's end (`roundEndMs`, utils/roundEnd.ts — a Solo
 * Shuffle round's ending death; the log runs ~2 s on), passed by the
 * `[ENEMY DEF]` renderer: what an event says about its aura's END is then
 * read against that instant — the one every other line that says "the round
 * ended" uses (the control lines, the channel suffix), and the one past
 * which a buff gets no `[BUFF FADED]` / `[ENEMY BUFF END]` line. An
 * aura still on its holder there is `upAtRoundEnd` with the time from its
 * start to the round's end; one that went up at or after it has no length in
 * the round. Omitted, the log's end stands in (the two other callers read
 * starts and spans, and clip at the round's end on their own side).
 */
export function enemyDefensiveEvents(
  enemy: ICombatUnit,
  enemies: ICombatUnit[],
  combat: Parameters<typeof saveAuraIntervals>[2],
  roundEndAtMs?: number,
  defensiveState?: DefensiveState,
): IEnemyDefensiveEvent[] {
  // One computation per round object, unit, team and round end
  // (combatMemo.ts; pipeline T201): the `[ENEMY DEF]` renderer, the burst
  // ledger, the offensive windows and the kill attempts each asked per unit
  // and rebuilt the team's save-aura intervals every time. The events are
  // shared and read-only.
  return combatMemo(
    combat,
    `enemyDefensiveEvents|${identityToken(enemy)}|${unitTokens(enemies)}|${roundEndAtMs ?? ""}|${identityToken(defensiveState)}`,
    roundFingerprint(combat, [enemy], enemies),
    () =>
      enemyDefensiveEventsUncached(
        enemy,
        enemies,
        combat,
        roundEndAtMs,
        defensiveState,
      ),
  );
}

/** `enemyDefensiveEvents` without the per-round memo (the equality test
 * reads both). */
export function enemyDefensiveEventsUncached(
  enemy: ICombatUnit,
  enemies: ICombatUnit[],
  combat: Parameters<typeof saveAuraIntervals>[2],
  roundEndAtMs?: number,
  defensiveState = new DefensiveState(),
): IEnemyDefensiveEvent[] {
  const out: IEnemyDefensiveEvent[] = [];
  // the summon-applied immunity intervals an event already speaks for
  const claimedImmunity = new Set<ISaveAuraInterval>();
  const roundUnits =
    (combat as { units?: Record<string, ICombatUnit> }).units ?? {};
  const summonOfAnother = (srcUnitId: string | undefined): boolean => {
    const owner = srcUnitId ? roundUnits[srcUnitId]?.ownerId : undefined;
    return !!owner && owner !== enemy.id;
  };
  const roundEndAt = Math.min(roundEndAtMs ?? combat.endTime, combat.endTime);
  const roundEndS = (roundEndAt - combat.startTime) / 1000;
  // the hidden-press reading's window end, the one `selfSaveCasts` is handed
  // below and the ledger's own (pipeline T423, GH #242)
  const hiddenPressEndMs = roundEndAtMs ?? roundEndMs(combat);
  /** The part of an aura interval inside the round — for what a shield
   * absorbed "while up" on a line whose length stops at the round's end. */
  const inRound = <T extends { toS: number; capFromS?: number }>(iv: T): T => {
    if (!(iv.toS > roundEndS)) return iv;
    // a moved end is no longer the cap's: its anchor goes with it (T210)
    const { capFromS: _capAnchor, ...rest } = iv;
    return { ...rest, toS: roundEndS } as T;
  };
  const intervalsByUnit = new Map<string, ISaveAuraInterval[]>();
  const intervalsOf = (u: ICombatUnit) => {
    let iv = intervalsByUnit.get(u.id);
    if (!iv) {
      iv = readDefensiveAuraIntervals(u, enemies, combat, defensiveState);
      intervalsByUnit.set(u.id, iv);
    }
    return iv;
  };
  const removedEarly = (spellId: string, observed: number): boolean =>
    endsEarlyOnLength(spellId, enemy, observed);
  /** `removedEarly` with the cause the log gives for that interval's end —
   * read off the aura's HOLDER (the recipient of an external). */
  const earlyEndOf = (
    holder: ICombatUnit,
    iv: ISaveAuraInterval,
    auraId: string,
  ): Pick<
    IEnemyDefensiveEvent,
    | "observedSeconds"
    | "removedEarly"
    | "earlyEnd"
    | "earlyEndAtMs"
    | "upAtRoundEnd"
    | "endNotLogged"
    | "endedByHit"
  > => {
    const endMs = Math.round(combat.startTime + iv.toS * 1000);
    // An end the log never showed that the holder's own action came before
    // (`untargetableToS`, pipeline T113): every `end not logged` this
    // returns carries that length, the one the span readers take
    // (`ownSaveSpanS` / `ownWallSpanS` read `observedSeconds`; batch
    // reviews 80-PIPE-104-B91, 80-PIPE-107-B94)
    const actionEnd =
      iv.untargetableToS !== undefined
        ? { observedSeconds: iv.untargetableToS - iv.fromS }
        : {};
    // The round ended before the log did (a Solo Shuffle round's ending
    // death; `roundEndAtMs`). Read against the LOG's end, an aura pressed
    // 1 s before that death printed `3.0s — still up when the round ended`
    // — an end two seconds after the round end the same prompt's control
    // lines state (605-file capture: 360 of 432 such lines in Solo Shuffle
    // rounds). Returned AFTER the caller's own `observedSeconds`, so the
    // length here replaces it.
    if (roundEndAt < combat.endTime) {
      const startMs = Math.round(combat.startTime + iv.fromS * 1000);
      const unseenEnd =
        iv.inferredEnd && SAVE_AURA_END_UNSEEN_IDS.has(iv.spellId);
      // went up when the round was over: no length inside it to print (an
      // unseen carrier's keeps `end not logged`, which is still what it is)
      if (startMs >= roundEndAt)
        return unseenEnd
          ? { removedEarly: false, endNotLogged: true, ...actionEnd }
          : { removedEarly: false, observedSeconds: undefined };
      // an end the log never showed, capped at or past the round's end — or
      // a REMOVED logged after it: the aura was on its holder at that
      // instant (an unseen carrier's stays `end not logged`, as below)
      if (iv.inferredEnd ? endMs >= roundEndAt : endMs > roundEndAt)
        return unseenEnd
          ? { removedEarly: false, endNotLogged: true, ...actionEnd }
          : {
              removedEarly: false,
              upAtRoundEnd: true,
              observedSeconds: roundEndS - iv.fromS,
            };
    }
    if (iv.endedByRepress) return { removedEarly: false };
    // GH #195: the length is up to the hit, whether or not the log shows
    // the aura's own end — the hit is the end this line states
    // …unless the holder's own action had ended it before the hit
    // (`overBeforeHit`, pipeline T113): the hit is no length to state
    // The protection itself ended at that action (`untargetableEndS`), the
    // end every span reader takes — the kill windows' `ownSaveSpanS` reads
    // this `observedSeconds`, the burst ledger and `[CC]` target state read
    // `untargetableEndS` directly (batch review 80-PIPE-104-B91: left at the
    // hit, a kill window stayed shut 8 s past the holder's cast bar).
    if (iv.endedByHit)
      return iv.overBeforeHit
        ? {
            removedEarly: false,
            endNotLogged: true,
            ...actionEnd,
          }
        : { removedEarly: false, endedByHit: true };
    if (iv.inferredEnd) {
      // The log has no end for this application: the interval builder closed
      // it at its official length, and that number is no observation (ruling
      // D6). One case is not a lost line — the round ended inside the aura's
      // official length, so the aura was simply still up — unless the carrier
      // goes unseen (`SAVE_AURA_END_UNSEEN_IDS`): a Mass Invisibility pressed
      // 10 s before the round's end has no REMOVED either way, and the allied
      // side shows it broken within a second.
      return endMs >= combat.endTime &&
        !SAVE_AURA_END_UNSEEN_IDS.has(iv.spellId)
        ? { removedEarly: false, upAtRoundEnd: true }
        : { removedEarly: false, endNotLogged: true, ...actionEnd };
    }
    if (!removedEarly(auraId, iv.toS - iv.fromS)) {
      // Inside the slack an end the log gives a cause for is still early:
      // the slack absorbs aura-event jitter, and a REMOVED that names its
      // cause is not jitter (acceptance 7e2a3c95 #2: 64a7a24d `Ice Barrier
      // (absorb 149k, 3.5s)` — REMOVED with 0 left 0.53 s before its 4 s,
      // same ms as the last absorb — printed no `— used up`). A clamp at the
      // log's end (below) is no end the log gave, and an aura that ran its
      // full length expired whatever else is logged in that ms.
      const full = buffFullDurationForCaster(auraId, enemy);
      // in whole ms (codex 40-FT-82: 32.300 − 20.300 is 11.999999999999996
      // in floating point, and a Barkskin that ran its full 12 s read
      // "ended at death")
      if (
        full === undefined ||
        !(
          Math.round(iv.toS * 1000) - Math.round(iv.fromS * 1000) <
          Math.round(full * 1000)
        ) ||
        endMs >= combat.endTime
      )
        return { removedEarly: false };
      const end = auraEndFromLog(
        holder,
        iv.spellId,
        {
          fromMs: Math.round(combat.startTime + iv.fromS * 1000),
          removedMs: endMs,
          naturalEndMs:
            Math.round(combat.startTime + iv.fromS * 1000) + full * 1000,
          ...(iv.startedByRepress
            ? {
                repressedAtMs: Math.round(combat.startTime + iv.fromS * 1000),
              }
            : {}),
        },
        iv.srcUnitId,
      );
      return end.takenBy || end.holderDied || end.absorb?.left === 0
        ? { removedEarly: true, earlyEnd: end, earlyEndAtMs: endMs }
        : { removedEarly: false };
    }
    // The interval builder clamps a REMOVED logged after the round's end onto
    // it (a Shuffle round keeps its trailing lines). Then the aura was still
    // up when the round ended: nothing removed it early, and no line at the
    // clamp can say what did (codex post-hoc review of step 3b).
    // this caster's REMOVED (or one written with no source) — another
    // caster's copy of the spell ending in that ms is not this aura's
    const removedLoggedThere = (holder.auraEvents ?? []).some(
      (a) =>
        a.spellId === iv.spellId &&
        (a.logLine.event as string) === LogEvent.SPELL_AURA_REMOVED &&
        a.logLine.timestamp === endMs &&
        (!iv.srcUnitId ||
          !a.srcUnitId ||
          a.srcUnitId === "0000000000000000" ||
          a.srcUnitId === iv.srcUnitId),
    );
    if (endMs >= combat.endTime && !removedLoggedThere)
      return { removedEarly: false, upAtRoundEnd: true };
    return {
      removedEarly: true,
      earlyEndAtMs: endMs,
      earlyEnd: auraEndFromLog(
        holder,
        iv.spellId,
        {
          fromMs: Math.round(combat.startTime + iv.fromS * 1000),
          removedMs: endMs,
          ...(iv.startedByRepress
            ? {
                repressedAtMs: Math.round(combat.startTime + iv.fromS * 1000),
              }
            : {}),
        },
        iv.srcUnitId,
      ),
    };
  };
  /** An aura copy no press produced (`noPressLogged`): its early end is
   * said only when the log gives the cause — a dispel, a theft, the
   * holder's death, an absorb eaten through; a shorter-than-official length
   * alone is no early end (the pressed spell's length is not the copy's). */
  const lengthFreeEnd = (
    e: ReturnType<typeof earlyEndOf>,
  ): ReturnType<typeof earlyEndOf> =>
    e.removedEarly &&
    !(
      e.earlyEnd?.takenBy ||
      e.earlyEnd?.holderDied ||
      e.earlyEnd?.absorb?.left === 0 ||
      e.earlyEnd?.takeUnclear
    )
      ? {
          ...e,
          removedEarly: false,
          earlyEnd: undefined,
          earlyEndAtMs: undefined,
        }
      : e;
  /** A press made while its holder was unseen: its life reaches up to
   * `unseenLeadMs` before the batch the log first showed it in, so an early
   * end on length alone stands only when even that life falls short
   * (`unseenTailCouldBeFull`, pipeline T321); an end the log gives a cause
   * for (dispelled, stolen, died, used up) stands as it is. */
  const unseenEnd = (
    iv: ISaveAuraInterval,
    e: ReturnType<typeof earlyEndOf>,
  ): ReturnType<typeof earlyEndOf> =>
    unseenTailCouldBeFull(
      enemy,
      iv.spellId,
      iv.toS - iv.fromS,
      Math.round(combat.startTime + iv.fromS * 1000),
    )
      ? lengthFreeEnd(e)
      : e;
  /** A unit's own SPELL_CAST_SUCCESS seconds of a spell — the press search
   * of an aura kind (`pressSeconds`, F-E11). */
  const castRowsOf = (srcUnitName: string, spellId: string) =>
    (
      (srcUnitName === enemy.name
        ? enemy
        : enemies.find((e) => e.name === srcUnitName)
      )?.spellCastEvents ?? []
    ).filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.spellId === spellId,
    );
  const castSecondsOf = (srcUnitName: string, spellId: string): number[] =>
    castRowsOf(srcUnitName, spellId).map(
      (c) => (c.logLine.timestamp - combat.startTime) / 1000,
    );

  // fact3 D35: a wall pressed while its holder was unseen is a press, not
  // a copy a talent put up (`hiddenPressMs`)
  const unseenPressed = (iv: ISaveAuraInterval): boolean =>
    // the batch instant: the interval starts at the batch row (T550)
    hiddenPressReadings(
      enemy,
      iv.spellId,
      combat.startTime,
      hiddenPressEndMs,
    ).some(
      ({ batchMs: ms }) =>
        Math.round(ms - combat.startTime) === Math.round(iv.fromS * 1000),
    );
  for (const iv of intervalsOf(enemy)) {
    // fact6 D17 (F20 ruling 3): a teammate's proc immunity (Peaceweaver) is
    // each carrier's own line — its source is the monk on the carrier's team
    // — and its press is the source's trigger cast (Revival / Restoral)
    const teamProcTriggers = ENEMY_IMMUNITY_TEAM_PROC_AURAS.has(iv.spellId)
      ? (TALENT_BEHAVIORS.find((b) => b.buffSpellId === iv.spellId)
          ?.triggerSpellIds ?? [])
      : undefined;
    if (
      !isIntervalFrom(iv, enemy) &&
      !(teamProcTriggers && enemies.some((e) => isIntervalFrom(iv, e)))
    )
      continue;
    const immune = isImmunitySaveAura(iv.spellId);
    const tableId = wallTableIdOfAura(iv.spellId);
    if (!immune && !MITIGATION_AURA_IDS.has(tableId)) continue;
    const observed = iv.toS - iv.fromS;
    const saveName = IMMUNITY_SAVE_AURA_NAMES.get(iv.spellId);
    // the source of a teammate's proc is that teammate (fact7 D44): the
    // line is the carrier's, the press is not
    const procTrigger =
      teamProcTriggers && !isIntervalFrom(iv, enemy)
        ? teamProcTriggers.find((id) =>
            castSecondsOf(iv.srcUnitName, id).some(
              (t) => Math.abs(t - iv.fromS) <= PRESS_TO_AURA_MAX_S,
            ),
          )
        : undefined;
    const procSource =
      teamProcTriggers && !isIntervalFrom(iv, enemy)
        ? {
            unitName: iv.srcUnitName,
            ...(procTrigger
              ? { spellName: getEnglishSpellName(procTrigger, "") }
              : {}),
          }
        : undefined;
    /** a cast that put this aura up (or was logged just after it) */
    const putUp = (t: number): boolean => {
      return pressMatchesAuraStart(t, iv.fromS);
    };
    /** the casts that can be this aura's press: second, spell, presser */
    const pressRowsOf = (srcUnitName: string, spellId: string) =>
      castRowsOf(srcUnitName, spellId).map((c) => ({
        t: (c.logLine.timestamp - combat.startTime) / 1000,
        spellId,
        srcUnitName,
        lineIndex: c.logLine.lineIndex,
      }));
    const pressRow = [
      ...pressRowsOf(enemy.name, tableId),
      ...(tableId === iv.spellId ? [] : pressRowsOf(enemy.name, iv.spellId)),
      // a cast whose effect this aura is (Vanish 1856 → 11327)
      ...castsOfEffectAura(iv.spellId)
        .filter((id) => id !== tableId && id !== iv.spellId)
        .flatMap((id) => pressRowsOf(enemy.name, id)),
      ...(teamProcTriggers ?? []).flatMap((id) =>
        pressRowsOf(iv.srcUnitName, id),
      ),
    ]
      // the cast line can also be logged a few ms AFTER its aura (review of
      // F-E11, 2026-10-03: aura 10.000 s, SUCCESS 10.020 s); the nearest
      // candidate is the press
      // in whole log milliseconds: 10.05 - 10 is 0.05000000000000071 in
      // floating point, which rejected a cast exactly 50 ms after its aura
      .filter(
        (r) =>
          putUp(r.t) || pressRefreshedCopy(enemy, iv, r.t, combat.startTime),
      )
      .reduce<ReturnType<typeof pressRowsOf>[number] | undefined>(
        (best, r) =>
          best === undefined ||
          Math.abs(r.t - iv.fromS) < Math.abs(best.t - iv.fromS)
            ? r
            : best,
        undefined,
      );
    const press = pressRow?.t ?? Number.POSITIVE_INFINITY;
    // T189 (fact14 D12): the press is a cast of another spell than the aura
    // (Restoral for Peaceweaver, Vanish for 11327), on a carrier of a team
    // proc another unit's — the HP reader is told which cast and whose
    // (`hpAtPress`: the press's own heal carries the cast's id and source)
    const pressSrc =
      pressRow && pressRow.srcUnitName !== enemy.name
        ? // the aura's own source by id, when the log gives it (two units
          // can share a name)
          (enemies.find(
            (e) => e.id === iv.srcUnitId && e.name === pressRow.srcUnitName,
          ) ?? enemies.find((e) => e.name === pressRow.srcUnitName))
        : undefined;
    const pressIdentity = {
      ...(pressRow && pressRow.spellId !== iv.spellId
        ? { pressSpellId: pressRow.spellId }
        : {}),
      ...(pressSrc
        ? {
            pressSrcUnitId: pressSrc.id,
            // another unit's cast row: the carrier's reading of that ms
            // logged before it is the HP at the press (ruling 2026-10-23)
            ...(pressRow?.lineIndex !== undefined
              ? { pressLineIndex: pressRow.lineIndex }
              : {}),
          }
        : {}),
    };
    // fact9 D13 (1eb4dd55 r1 0:42): the press found is one that REFRESHED a
    // copy already up (`pressRefreshedCopy` — Exhilaration's Survival of the
    // Fittest at 0:42.06, the hunter's own press at 0:43.17). Two lines, as
    // the log has them: the copy at its start, `[no press logged]`, up to the
    // press; the press at its own second with its HP and its length. One line
    // read "pressed at 0:42 at 58 % HP" — the copy's second, the press's HP.
    // A press after the round ended (codex 20-F24-09 #2: copy at 42.06,
    // round end 42.5, press 43.17) is not this round's: the copy stands
    // alone, read against the round's end like any other aura. One AT the
    // round's end is, as the timeline keeps it (codex 20-F24-11 #2).
    const pctAt = (seconds: number) =>
      wallDoorPct(tableId, {
        carrierIsCaster: true,
        caster: enemy,
        atMs: combat.startTime + seconds * 1000,
        application: { sourceId: iv.srcUnitId, targetId: enemy.id },
      });
    const pct = pctAt(iv.fromS);
    if (Number.isFinite(press) && !putUp(press) && press > roundEndS) {
      out.push({
        atSeconds: iv.fromS,
        spellId: iv.spellId,
        spellName: saveName ?? getEnglishSpellName(iv.spellId, iv.spellName),
        casterName: enemy.name,
        casterId: enemy.id,
        ...(procSource ? { procSource } : {}),
        kind: immune ? "immune" : "self",
        pct,
        observedSeconds: observed,
        ...(unseenPressed(iv)
          ? {
              unseenPress: true as const,
              ...unseenEnd(iv, earlyEndOf(enemy, iv, iv.spellId)),
            }
          : {
              noPressLogged: true as const,
              ...lengthFreeEnd(earlyEndOf(enemy, iv, iv.spellId)),
            }),
      });
      continue;
    }
    if (Number.isFinite(press) && !putUp(press)) {
      const common = {
        spellId: iv.spellId,
        spellName: saveName ?? getEnglishSpellName(iv.spellId, iv.spellName),
        casterName: enemy.name,
        casterId: enemy.id,
        ...(procSource ? { procSource } : {}),
        kind: immune ? ("immune" as const) : ("self" as const),
        pct,
      };
      out.push({
        ...common,
        atSeconds: iv.fromS,
        observedSeconds: press - iv.fromS,
        ...(unseenPressed(iv)
          ? { unseenPress: true as const }
          : { noPressLogged: true as const }),
        removedEarly: false,
      });
      const pressed = { ...iv, fromS: press, inferredStart: false };
      out.push({
        ...common,
        atSeconds: press,
        pct: pctAt(press),
        pressSeconds: press,
        ...pressIdentity,
        observedSeconds: iv.toS - press,
        ...earlyEndOf(enemy, pressed, iv.spellId),
      });
      continue;
    }
    out.push({
      atSeconds: iv.fromS,
      ...(Number.isFinite(press)
        ? { pressSeconds: press, ...pressIdentity }
        : {}),
      spellId: iv.spellId,
      spellName: saveName ?? getEnglishSpellName(iv.spellId, iv.spellName),
      casterName: enemy.name,
      casterId: enemy.id,
      ...(procSource ? { procSource } : {}),
      kind: immune ? "immune" : "self",
      // Priced through the one pricing path (predicate index: "the mitigation
      // % an aura is worth on the unit that carries it"), with the caster's
      // talents — the number burst-into-mitigation's door reads for the same
      // aura. The raw table value printed Barkskin 20 % while the candidate
      // priced it 30 % (GH #114). An immunity-kind save has no table row, so
      // no pct — the line prints `immune` for it.
      pct,
      observedSeconds: observed,
      ...(Number.isFinite(press)
        ? earlyEndOf(enemy, iv, iv.spellId)
        : unseenPressed(iv)
          ? {
              unseenPress: true as const,
              ...unseenEnd(iv, earlyEndOf(enemy, iv, iv.spellId)),
            }
          : {
              noPressLogged: true as const,
              ...lengthFreeEnd(earlyEndOf(enemy, iv, iv.spellId)),
            }),
    });
  }

  // Ruling D8 (2026-10-10): the saves named by their effect. Feign Death's
  // shield lasts its aura and says what it absorbed; a proc is a moment — the
  // aura it leaves (Cauterize's 6 s burn, Cheating Death's 3 s) is not how
  // long anything protected the unit, so no duration is printed for it.
  for (const s of effectSaves(enemy, intervalsOf(enemy), combat.startTime)) {
    const shield = s.effect === "absorb" ? s.interval : undefined;
    const absorbed = shield
      ? absorbedDuring(enemy, inRound(shield), combat.startTime)
      : undefined;
    out.push({
      atSeconds: s.atSeconds,
      spellId: s.spellId,
      spellName: s.spellName,
      casterName: enemy.name,
      casterId: enemy.id,
      kind: "self-save",
      effect: s.effect,
      ...(s.noPressLogged ? { noPressLogged: true as const } : {}),
      ...(shield
        ? {
            observedSeconds: shield.toS - shield.fromS,
            ...(absorbed !== undefined ? { absorbedAmount: absorbed } : {}),
            ...earlyEndOf(enemy, shield, shield.spellId),
          }
        : { removedEarly: false }),
      ...(s.interval && procSaveLastsItsAura(s.spellId)
        ? {
            unkillableSeconds: Math.max(
              0,
              inRound(s.interval).toS - s.interval.fromS,
            ),
          }
        : {}),
    });
  }

  // Pipeline T324 (ruling R40, user 2026-11-14: Feign Death is a
  // defensive): a Feign Death that put up no Survival Tactics shield
  // (`feignsWithoutTacticsMs`, the log's `UNIT_DIED … unconscious=1` row
  // alone) — a fact line of what it does. No absorb to price, no length (the
  // log writes no end for it), and no span reader counts it
  // (`ownSaveSpanS` cuts for an absorb only); R05 keeps it out of the death
  // readers, which do not read these events.
  for (const ms of feignsWithoutTacticsMs(enemy)) {
    if (ms < combat.startTime || ms > roundEndAt) continue;
    out.push({
      atSeconds: (ms - combat.startTime) / 1000,
      spellId: FEIGN_DEATH_CAST_ID,
      spellName: "Feign Death",
      casterName: enemy.name,
      casterId: enemy.id,
      kind: "self-save",
      effect: "drops targets",
      removedEarly: false,
    });
  }

  // Pipeline T213 (ruling R53): an Aura Mastery pressed under Concentration
  // Aura — silence / interrupt immunity for as long as the log shows its
  // aura 317929 on the paladin, no reduction. A fact line of the press
  // (kind "self-save" with a mechanism that is no absorb: no span reader
  // counts it); a 317929 with no press beside it is a copy on a unit that
  // walked back into the aura, not a line.
  for (const iv of intervalsOf(enemy)) {
    if (
      iv.spellId !== AURA_MASTERY_IMMUNITY_AURA_ID ||
      !isIntervalFrom(iv, enemy)
    )
      continue;
    const press = castSecondsOf(enemy.name, AURA_MASTERY_ID)
      .filter(
        (t) =>
          Math.abs(Math.round(t * 1000) - Math.round(iv.fromS * 1000)) <=
          AURA_MASTERY_BRANCH_PAIR_MS,
      )
      .sort((a, b) => Math.abs(a - iv.fromS) - Math.abs(b - iv.fromS))[0];
    // no cast row: a press made while the paladin was unseen still put its
    // own 31821 up beside the immunity aura (`hiddenPressMs`, fact3 D35; the
    // wall readers' intervals no longer hold it) — the line the wall reading
    // printed `[pressed while unseen]` stays
    const unseen =
      press === undefined &&
      hiddenPressReadings(
        enemy,
        AURA_MASTERY_ID,
        combat.startTime,
        hiddenPressEndMs,
      ).some(
        ({ batchMs: ms }) =>
          Math.abs(ms - combat.startTime - Math.round(iv.fromS * 1000)) <=
          AURA_MASTERY_BRANCH_PAIR_MS,
      );
    if (press === undefined && !unseen) continue;
    out.push({
      atSeconds: iv.fromS,
      ...(press !== undefined
        ? { pressSeconds: press }
        : { unseenPress: true as const }),
      spellId: AURA_MASTERY_ID,
      spellName: getEnglishSpellName(AURA_MASTERY_ID, iv.spellName),
      casterName: enemy.name,
      casterId: enemy.id,
      kind: "self-save",
      mechanism: {
        kind: "mechanic immunity",
        mechanics: auraMasteryImmunityMechanics(),
        timed: true,
      },
      observedSeconds: iv.toS - iv.fromS,
      ...earlyEndOf(enemy, iv, iv.spellId),
    });
  }

  // Pipeline T214 (ruling R52 (a)): a press whose whole reduction is a
  // talent's and which is in no wall family and no self-save list (Feint
  // with Elusiveness) — for a unit that holds the talent, a FACT line with
  // the reduction form, `Feint (20%, 6.0s)`. Kind "self-save" with a
  // `reduction` mechanism: no span reader, no KILL ATTEMPTS cause
  // (`selfSaveCasts` does not list it), no table reader beyond the pricing
  // it already had.
  for (const cast of enemy.spellCastEvents ?? []) {
    if (
      cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !cast.spellId ||
      !TALENT_REDUCTION_FACT_LINE_IDS.has(cast.spellId)
    )
      continue;
    const pct = wallDoorPct(cast.spellId, {
      carrierIsCaster: true,
      caster: enemy,
    });
    if (!pct) continue;
    const atSeconds = (cast.logLine.timestamp - combat.startTime) / 1000;
    const own = auraPairedToCast(
      cast.spellId,
      atSeconds,
      intervalsOf(enemy),
      enemy.id,
    );
    out.push({
      atSeconds,
      pressSeconds: atSeconds,
      spellId: cast.spellId,
      spellName: getEnglishSpellName(cast.spellId, cast.spellName),
      casterName: enemy.name,
      casterId: enemy.id,
      kind: "self-save",
      mechanism: { kind: "reduction", pct },
      ...(own
        ? {
            observedSeconds: own.toS - own.fromS,
            ...earlyEndOf(enemy, own, own.spellId),
          }
        : { removedEarly: false }),
    });
  }

  // GH #225 A7 (user ruling 2026-12-01, GH #239): a heal fact press —
  // Impending Victory — prints `(heal Nk)` with what its own heal row
  // healed. Kind "self-save" with a `heal` mechanism: `ownSaveSpanS` cuts
  // no span for it, `selfSaveCasts` does not list it (no KILL ATTEMPTS
  // cause), and no wall reader asks its id — a fact only (the Feint
  // pattern, R52).
  for (const cast of enemy.spellCastEvents ?? []) {
    if (
      cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !cast.spellId ||
      !HEAL_FACT_LINE_IDS.has(cast.spellId)
    )
      continue;
    const atSeconds = (cast.logLine.timestamp - combat.startTime) / 1000;
    out.push({
      atSeconds,
      pressSeconds: atSeconds,
      spellId: cast.spellId,
      spellName: getEnglishSpellName(cast.spellId, cast.spellName),
      casterName: enemy.name,
      casterId: enemy.id,
      kind: "self-save",
      mechanism: { kind: "heal", healAbsorb: false },
      healedAmount:
        healFactAmount(enemy, cast.spellId, cast.logLine.timestamp) ?? 0,
      removedEarly: false,
    });
  }

  // fact10 D25 (user 2026-11-04): a passive absorb proc — a fact line only
  // (`PASSIVE_ABSORB_PROC_AURAS`, kind "passive")
  for (const iv of intervalsOf(enemy)) {
    const name = PASSIVE_ABSORB_PROC_AURAS.get(iv.spellId);
    if (!name || !isIntervalFrom(iv, enemy)) continue;
    const absorbed = absorbedDuring(enemy, inRound(iv), combat.startTime);
    out.push({
      atSeconds: iv.fromS,
      spellId: iv.spellId,
      spellName: name,
      casterName: enemy.name,
      casterId: enemy.id,
      kind: "passive",
      effect: "absorb",
      noPressLogged: true,
      observedSeconds: iv.toS - iv.fromS,
      ...(absorbed !== undefined ? { absorbedAmount: absorbed } : {}),
      ...earlyEndOf(enemy, iv, iv.spellId),
    });
  }

  // …the pet's press of an external-capable save on an ally included
  // (T549: Master's Call cast by the pet on a teammate)
  for (const cast of [
    ...(enemy.spellCastEvents ?? []),
    ...petPressedSaveRows(enemy, SELF_SAVE_IDS),
  ]) {
    if (cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    // F15 C1 (fact1215, 2026-10-16): a talent-shared wall's press that put
    // its copy on an ally (Flameshaper Obsidian Scales) is an external on
    // that ally as well — the caster's own copy keeps its self line above.
    // Before, the ally copy had no line at all (four presses on teammates in
    // 086019c0, a press whose caster copy was only REFRESHed in 332b9b2f).
    const allyCopy = allyCopyRecipient(enemy.id, cast, enemies);
    if (!cast.spellId || (!isExternalSaveId(cast.spellId) && !allyCopy))
      continue;
    const atSeconds = (cast.logLine.timestamp - combat.startTime) / 1000;
    // F-E1b / F-A1b (ruling A15): an area save is anchored on the cast — its
    // aura names no source (Anti-Magic Zone), is never applied (Darkness) or
    // lands on the whole team (Rallying Cry).
    if (ENEMY_AREA_SAVE_IDS.has(cast.spellId)) {
      out.push({
        atSeconds,
        spellId: cast.spellId,
        spellName: getEnglishSpellName(cast.spellId, cast.spellName),
        casterName: enemy.name,
        casterId: enemy.id,
        kind: "area",
        removedEarly: false,
      });
      continue;
    }
    // F-E6: an immunity the caster's summon applies (Guardian of the
    // Forgotten Queen: cast 228049, aura 228050 from the guardian). Cast on
    // an ally it is an external timed by that aura; cast on oneself the aura
    // loop above cannot see it (its source is the guardian), so it is emitted
    // here as the caster's own immunity.
    const immunityAuraId = ENEMY_IMMUNITY_EXTERNAL_CASTS[cast.spellId];
    if (immunityAuraId !== undefined && cast.destUnitId === enemy.id) {
      const own = intervalsOf(enemy).find(
        (iv) =>
          iv.spellId === immunityAuraId &&
          !isIntervalFrom(iv, enemy) &&
          Math.abs(iv.fromS - atSeconds) <= SAVE_CAST_AURA_PAIR_S,
      );
      if (own) {
        const observed = own.toS - own.fromS;
        claimedImmunity.add(own);
        out.push({
          atSeconds,
          spellId: cast.spellId,
          spellName: getEnglishSpellName(cast.spellId, cast.spellName),
          casterName: enemy.name,
          casterId: enemy.id,
          kind: "immune",
          observedSeconds: observed,
          pairedToS: own.toS,
          ...earlyEndOf(enemy, own, immunityAuraId),
        });
      }
      continue;
    }
    // fact2 C1: a talent-shared wall reached the ally its copy is on, not
    // the cast's dest (`allyCopyRecipient` looks on every unit)
    const recipient =
      allyCopy ??
      enemies.find((e) => e.id === cast.destUnitId && e.id !== enemy.id);
    if (!recipient) continue;
    // A grip / redirect is the move itself: no duration to report or to call
    // "removed early", and nothing was "done during it" (`externalAuraOf`).
    const pairedAuraId = immunityAuraId ?? cast.spellId;
    const observedAllyShell = isObservedAllyShell(cast.spellId);
    const recipientIntervals = intervalsOf(recipient);
    const paired =
      externalAuraOf(
        cast.spellId,
        atSeconds,
        observedAllyShell
          ? recipientIntervals.filter(
              (iv) => !iv.inferredStart && iv.srcUnitId === enemy.id,
            )
          : recipientIntervals,
        enemy.id,
      ) ??
      (observedAllyShell
        ? defensiveState.relistedExternalShieldAura(
            recipient,
            enemy,
            cast.spellId,
            recipientIntervals,
            cast.logLine.timestamp,
            combat.startTime,
          )
        : undefined);
    const absorbed =
      paired && observedAllyShell
        ? defensiveState.externalShieldAbsorbed(
            recipient,
            enemy,
            inRound(paired),
            combat.startTime,
            atSeconds,
          )
        : undefined;
    // fact3 D24 (3cf004cb 0:46): a press whose own miss row says it never
    // reached the ally (Pain Suppression IMMUNE on a cycloned DK, no aura
    // ever applied) put nothing on it. An unpaired press with no miss row
    // keeps its line — Lay on Hands leaves no aura.
    // …a pet's press (T549) by the pet's own miss row, under its own cast
    // id (batch review 80-WSL-B294-1 #2: the owner's rows under 272682
    // never hold it, and a press refused on the ally read as received)
    const petRow = "petCastSpellId" in cast ? (cast as PetPressRow) : undefined;
    if (
      !paired &&
      (petRow
        ? petSavePressMissed(enemy, petRow, enemies, SAVE_PRESS_MISS_MS)
        : externalPressMissed(enemy, cast, recipient.id))
    )
      continue;
    const observed = paired ? paired.toS - paired.fromS : undefined;
    out.push({
      atSeconds,
      spellId: cast.spellId,
      spellName: getEnglishSpellName(cast.spellId, cast.spellName),
      casterName: enemy.name,
      casterId: enemy.id,
      kind: "external",
      ...(petRow ? { petApplied: true as const } : {}),
      recipientId: recipient.id,
      recipientName: recipient.name,
      ...(paired && observedAllyShell
        ? { effect: "absorb", absorbedAmount: absorbed }
        : {}),
      // the ally copy's own price (`pctOnOthers`, 15 %): below the wall
      // floor, so no reader counts it as a wall (`isBelowWallFloorExternal`)
      ...(allyCopy
        ? {
            pct: wallDoorPct(cast.spellId, {
              carrierIsCaster: false,
              caster: enemy,
            }),
          }
        : {}),
      observedSeconds: observed,
      // where the paired aura ended, for every external — the immunity ones
      // too, which carry no `auraToS` (`renderedExternalSpanS`; codex
      // 85-tk-WIN-T163-1 #1: a Time Stop pressed 0.8 s before its aura)
      ...(paired ? { pairedToS: paired.toS } : {}),
      // The during-it measurement is defined for mitigation externals; an
      // immunity put on an ally reports its duration only.
      ...(paired && immunityAuraId === undefined
        ? {
            auraFromS: paired.fromS,
            auraToS: paired.toS,
            auraInferredStart: paired.inferredStart,
            auraInferredEnd: paired.inferredEnd,
            ...(paired.toRow ? { auraToRow: paired.toRow } : {}),
            auraSrcName: paired.srcUnitName,
          }
        : {}),
      ...(paired
        ? earlyEndOf(recipient, paired, pairedAuraId)
        : { removedEarly: false }),
    });
  }

  // Pipeline T566 (GH #225 E15): a summon-applied immunity pressed with NO
  // cast row. Guardian of the Forgotten Queen kept on the paladin logs its
  // SPELL_SUMMON 228048 and the paladin's own marker aura 228049, then the
  // guardian's 228050 on the paladin — and no SPELL_CAST_SUCCESS at all
  // (b303f290 r0 1:27.6 and 2:23.8; 19 of the 43 summons in three logs,
  // against 1 with a cast row naming the paladin and 23 naming an ally).
  // The loop above reads cast rows only, so the owner's immunity had no
  // line and the kill windows called it defenseless through it. The press
  // is the marker aura's APPLIED (`castlessImmunityPressesMs`); the aura
  // pairs with it as it does with a self cast.
  for (const [castId, immunityAuraId] of Object.entries(
    ENEMY_IMMUNITY_EXTERNAL_CASTS,
  )) {
    for (const ms of castlessImmunityPressesMs(enemy, castId)) {
      const atSeconds = (ms - combat.startTime) / 1000;
      const own = intervalsOf(enemy).find(
        (iv) =>
          iv.spellId === immunityAuraId &&
          !isIntervalFrom(iv, enemy) &&
          // not another unit's summon (two paladins: the other's guardian
          // sent to this one) — a source the round knows no owner of stays
          !summonOfAnother(iv.srcUnitId) &&
          Math.abs(iv.fromS - atSeconds) <= SAVE_CAST_AURA_PAIR_S,
      );
      // one event a shield: a cast row that took it keeps it (codex
      // 85-tk-L13-T566-1 #3)
      if (!own || claimedImmunity.has(own)) continue;
      claimedImmunity.add(own);
      out.push({
        atSeconds,
        spellId: castId,
        spellName: getEnglishSpellName(castId, ""),
        casterName: enemy.name,
        casterId: enemy.id,
        kind: "immune",
        observedSeconds: own.toS - own.fromS,
        pairedToS: own.toS,
        ...earlyEndOf(enemy, own, immunityAuraId),
      });
    }
  }

  // B4a (2026-09-25): the caster's own defensives outside the wall table,
  // each labelled by what it does (`selfDefensiveMechanism`, user ruling
  // 2026-10-11) — the label is the ability's, the figures are the log's.
  const selfSaves = selfSaveCasts(
    enemy,
    combat.startTime,
    // the round's units, when the caller handed the whole round: a pet's
    // press of its owner's save (Master's Call)
    Object.values(
      (combat as { units?: Record<string, ICombatUnit> }).units ?? {},
    ),
    // the round's end, the ledger's (codex 80-WSL-BWC-1 #8): the one the
    // caller handed, else `roundEndMs` of the combat — a bare start / end
    // span knows no bracket and reads the log's end (85-tk-L2-T276-bwc-1 #1)
    hiddenPressEndMs,
  );
  for (const c of selfSaves) {
    const classified = selfDefensiveMechanism(c.spellId);
    // a dodge that on THIS unit also takes a percentage off all damage
    // (Evasion for an Elusiveness holder — the table's talent-whole row,
    // priced by the one pricing path; ruling R52 (b), pipeline T214)
    const dodgeAllDamagePct =
      classified?.kind === "dodge"
        ? // what EVERY school loses, not the strongest school's (Bait and
          // Switch adds 15 % on magic alone: 20 % physical / 32 % magic)
          allSchoolsDoorPct(c.spellId, { carrierIsCaster: true, caster: enemy })
        : undefined;
    const mechanism =
      classified?.kind === "dodge" && dodgeAllDamagePct
        ? { ...classified, allDamagePct: dodgeAllDamagePct }
        : classified;
    // An absorb and a percentage reduction carry what the log shows of the
    // caster's own aura of the cast's id — how long it was up, with the
    // existing end notes, and for a shield what it absorbed (Feign Death's
    // form, ruling D8). With no such aura in the log the line says the
    // mechanism alone: `(absorb)`, `(25%)`.
    // Touch of Karma is the exception, and prints `(absorb)` alone: the
    // press's 10 s buff of the cast's id outlasts the shield (which is a
    // second aura, `karmaFeed.TOUCH_OF_KARMA_ABSORB_ID`, 0.8–7.5 s on six of
    // nine presses), and what it absorbed is the `| fed by` clause's
    // (ruling B20a) — a second figure here could only disagree with it.
    const figured =
      (mechanism?.kind === "absorb" && c.spellId !== TOUCH_OF_KARMA_ID) ||
      mechanism?.kind === "reduction";
    const own = figured
      ? auraPairedToCast(
          c.spellId,
          c.atSeconds,
          intervalsOf(enemy),
          c.presserId ?? enemy.id,
        )
      : undefined;
    const absorbed =
      own && mechanism?.kind === "absorb"
        ? absorbedDuring(enemy, inRound(own), combat.startTime)
        : undefined;
    // T480 (GH #258 A7): a mechanism whose label prints no length (spell
    // reflect, dodge, a control removal …) still says how its aura ended —
    // its end, not its length: e98d91d6 2:07, Greater Purge took Nether Ward
    // 1.8 s into its 3 s and the line said `(spell reflect)` alone
    // Not Touch of Karma: its cast-id buff outlasts the shield the
    // `(absorb)` label names, and the shield is the `| fed by` clause's
    // (codex 85-tk-L6-T480-1 #1, c5df5e4a r1 2:41: the shield was eaten
    // 50 ms before the death the buff's end read as `ended at death`)
    const endAura =
      !figured && mechanism && c.spellId !== TOUCH_OF_KARMA_ID
        ? auraPairedToCast(
            c.spellId,
            c.atSeconds,
            intervalsOf(enemy),
            // a pet's press: its aura on the unit carries the pet's source
            // (codex 85-tk-L11-T549-1 #4)
            c.presserId ?? enemy.id,
          )
        : undefined;
    // …and an aura's end belongs to the last activation inside its life: a
    // proc's run that a press then refreshed ends as the press's (codex
    // 85-tk-L6-T480-1 #3, constructed from 18e3feae r4 Frenzied
    // Regeneration)
    const endOnly =
      endAura &&
      !selfSaves.some(
        (o) =>
          o !== c &&
          o.spellId === c.spellId &&
          o.atSeconds > c.atSeconds &&
          o.atSeconds <= endAura.toS &&
          // …and only to a later press that pairs to this same aura life: one
          // outside the pairing window leaves the end with this one (codex
          // 85-tk-L6-T480-1b #1)
          (() => {
            const later = auraPairedToCast(
              o.spellId,
              o.atSeconds,
              intervalsOf(enemy),
              o.presserId ?? enemy.id,
            );
            return (
              later !== undefined &&
              later.fromS === endAura.fromS &&
              later.toS === endAura.toS
            );
          })(),
      )
        ? endAura
        : undefined;
    const endFields = (() => {
      if (!endOnly) return {};
      // its end only where the log gives the cause (dispelled, stolen, died,
      // used up) or it was still up at the round's end — never a bare
      // "removed early": a self-cancelled Alter Time was taken by no one
      // (global2, 2026-12-03: the rule `lengthFreeEnd` already applies)
      const e = lengthFreeEnd(earlyEndOf(enemy, endOnly, endOnly.spellId));
      return {
        ...(e.removedEarly
          ? {
              removedEarly: true,
              ...(e.earlyEnd ? { earlyEnd: e.earlyEnd } : {}),
              ...(e.earlyEndAtMs !== undefined
                ? { earlyEndAtMs: e.earlyEndAtMs }
                : {}),
            }
          : {}),
        ...(e.upAtRoundEnd ? { upAtRoundEnd: true as const } : {}),
        ...(e.endedByHit ? { endedByHit: true as const } : {}),
      };
    })();
    out.push({
      atSeconds: c.atSeconds,
      spellId: c.spellId,
      spellName: c.spellName,
      casterName: enemy.name,
      casterId: enemy.id,
      kind: "self-save",
      // the line says whose hand it was, as `petRemovalEvents`' does
      ...(c.presserId ? { petApplied: true as const } : {}),
      ...(c.unseenPress ? { unseenPress: true as const } : {}),
      ...(c.noPressLogged ? { noPressLogged: true as const } : {}),
      ...(c.procOwned ? { procOwned: true as const } : {}),
      ...(mechanism ? { mechanism } : {}),
      ...(mechanism?.kind === "absorb" ? { effect: "absorb" as const } : {}),
      ...(own
        ? {
            observedSeconds: own.toS - own.fromS,
            ...(absorbed !== undefined ? { absorbedAmount: absorbed } : {}),
            // a press made unseen is read as the wall line reads one (T321)
            ...(c.unseenPress
              ? unseenEnd(own, earlyEndOf(enemy, own, own.spellId))
              : earlyEndOf(enemy, own, own.spellId)),
          }
        : { removedEarly: false, ...endFields }),
    });
  }

  // Greater Invisibility (user rulings R58 + R61, 2026-11-18): no wall and no
  // immunity — a fact line, `(invisible, <how long the log shows its aura>)`.
  // Its own event, outside `SELF_SAVE_IDS`: KILL ATTEMPTS reads that set and
  // the kill windows read walls / immunities / absorbs, and none counts this.
  // Read from the unit's own aura, as the wall line was (one of 714
  // applications on the 605 files has no cast row beside it).
  for (const [castId, auraId] of Object.entries(INVISIBLE_FACT_LINE_IDS)) {
    for (const own of buildAuraIntervals(enemy, combat)) {
      // an aura up before the log's first row (`inferredStart`: only its
      // REMOVED row is there) is an event too, as the wall line had it — at
      // the round's start, no press beside it (T157-4: 14 `[PROC] … (no
      // press)` lines at 0:00 went with the skip)
      if (own.spellId !== auraId) continue;
      if (own.srcUnitId !== undefined && own.srcUnitId !== enemy.id) continue;
      const end = earlyEndOf(enemy, own, auraId);
      // the press that put it up, as an aura kind pairs it (F-E11): the
      // line's HP and its `[friendly offensive CD active]` tag are facts of
      // the PRESS instant (codex 85-tk-WIN-T157r58-1 #1)
      const press = (own.inferredStart ? [] : castSecondsOf(enemy.name, castId))
        .filter((s) => Math.abs(s - own.fromS) <= SAVE_CAST_AURA_PAIR_S)
        .sort((a, b) => Math.abs(a - own.fromS) - Math.abs(b - own.fromS))[0];
      out.push({
        atSeconds: own.fromS,
        // no press beside the aura, and none made while unseen: the aura
        // went up with no press logged, as the wall line said before R58 —
        // our side's `[PROC] … (no press)` line reads this flag
        // (`auraOnlyActivations`; R62 keeps every reader of our own button)
        ...(press !== undefined
          ? { pressSeconds: press }
          : unseenPressed(own)
            ? { unseenPress: true as const }
            : { noPressLogged: true as const }),
        spellId: castId,
        spellName: getEnglishSpellName(castId, own.spellName ?? ""),
        casterName: enemy.name,
        casterId: enemy.id,
        kind: "self-save",
        mechanism: INVISIBLE_MECHANISM,
        // the length the log shows, or that it shows none (`end not
        // logged`, ruling D6: the carrier goes unseen). No end note: an
        // invisibility a hit or the mage's own action ended is not a save
        // "removed early"
        ...(end.endNotLogged
          ? { endNotLogged: true as const }
          : { observedSeconds: end.observedSeconds ?? own.toS - own.fromS }),
        removedEarly: false,
      });
    }
  }

  // Aura-only externals (GH #103 class F, match 44f529e3): the log can carry the
  // recipient's SPELL_AURA_APPLIED without the caster's SPELL_CAST_SUCCESS
  // (Ironbark on an ally at 0:09, cast event absent — the caster was outside
  // the recorder's logging range). KILL ATTEMPTS reads the aura and said
  // "popped Ironbark" while no [ENEMY DEF] line existed for it. The aura is
  // the evidence both sides can see, so an external interval this enemy
  // applied to an ally with no cast already paired to it becomes an event too.
  // Intervals whose start was inferred (up before the log saw it) are skipped
  // — KILL ATTEMPTS only counts SPELL_AURA_APPLIED, and so does this.
  for (const mate of enemies) {
    if (mate.id === enemy.id) continue;
    for (const iv of intervalsOf(mate)) {
      if (!isIntervalFrom(iv, enemy)) continue;
      // Every external save the cast branch admits (`isExternalSaveId`):
      // the friendly roster, the enemy-only ally saves (Anti-Magic Shell
      // 410358 on an ally), the grips / redirects and the immunity
      // externals — the same aura evidence, the same missing cast (fact5
      // D13, 12b865cc 3:36: a Leap of Faith from a priest in Shadowmeld, its
      // interval built and no event out of it).
      // …and a rider absorb shield on an ally (T622, ruling R174: Chi
      // Cocoon): no press of its own exists to pair, the aura is the event
      const riderName = RIDER_ABSORB_SAVE_AURAS.get(iv.spellId);
      // …but not a copy the unit stole: it keeps the monk as its source,
      // and a stolen shield is nobody's save (user ruling 2026-10-30, #167)
      // — the theft question the own-shield reader asks
      // (`ownShieldAbsorb.ts`), one predicate (codex 80-WSL-B291-1 #4)
      if (
        riderName !== undefined &&
        isStolenAuraAcquisition(
          mate,
          iv.spellId,
          combat.startTime + iv.fromS * 1000,
        )
      )
        continue;
      if (riderName !== undefined && !iv.inferredStart) {
        const absorbed = absorbedDuring(mate, inRound(iv), combat.startTime);
        out.push({
          atSeconds: iv.fromS,
          spellId: iv.spellId,
          spellName: riderName,
          casterName: enemy.name,
          casterId: enemy.id,
          kind: "external",
          effect: "absorb",
          noPressLogged: true,
          ...(absorbed !== undefined ? { absorbedAmount: absorbed } : {}),
          recipientId: mate.id,
          recipientName: mate.name,
          observedSeconds: iv.toS - iv.fromS,
          auraFromS: iv.fromS,
          auraToS: iv.toS,
          auraInferredStart: iv.inferredStart,
          auraInferredEnd: iv.inferredEnd,
          ...(iv.toRow ? { auraToRow: iv.toRow } : {}),
          auraSrcName: iv.srcUnitName,
          // no press, so its own length is not a pressed spell's
          ...lengthFreeEnd(earlyEndOf(mate, iv, iv.spellId)),
        });
        continue;
      }
      if (!isExternalSaveId(iv.spellId) || iv.inferredStart) continue;
      const durationIsLowerBound = iv.cocoonSeenBeforeRelistS !== undefined;
      const paired = out.some(
        (d) =>
          d.kind === "external" &&
          d.recipientId === mate.id &&
          d.spellId === iv.spellId &&
          Math.abs((d.auraFromS ?? d.atSeconds) - iv.fromS) <=
            SAVE_CAST_AURA_PAIR_S,
      );
      if (paired) continue;
      // a grip / redirect is the move itself — no duration, nothing "done
      // during it", the cast branch's reading (`externalAuraOf`; codex
      // 20-F18-02 #4: Leap of Faith read `(4.0s)`)
      if (ENEMY_REDIRECT_SAVE_IDS.has(iv.spellId)) {
        out.push({
          atSeconds: iv.fromS,
          spellId: iv.spellId,
          spellName: getEnglishSpellName(iv.spellId, iv.spellName),
          casterName: enemy.name,
          casterId: enemy.id,
          kind: "external",
          recipientId: mate.id,
          recipientName: mate.name,
          observedSeconds: undefined,
          removedEarly: false,
        });
        continue;
      }
      const observedFromS = iv.cocoonSeenBeforeRelistS ?? iv.fromS;
      const observed = iv.toS - observedFromS;
      const absorb = isObservedAllyShell(iv.spellId)
        ? {
            effect: "absorb" as const,
            absorbedAmount: defensiveState.externalShieldAbsorbed(
              mate,
              enemy,
              inRound(iv),
              combat.startTime,
            ),
          }
        : {};
      out.push({
        atSeconds: observedFromS,
        spellId: iv.spellId,
        spellName: getEnglishSpellName(iv.spellId, iv.spellName),
        casterName: enemy.name,
        casterId: enemy.id,
        kind: "external",
        ...absorb,
        recipientId: mate.id,
        recipientName: mate.name,
        observedSeconds: observed,
        auraFromS: observedFromS,
        auraToS: iv.toS,
        auraInferredStart: durationIsLowerBound,
        auraInferredEnd: iv.inferredEnd,
        ...(iv.toRow ? { auraToRow: iv.toRow } : {}),
        auraSrcName: iv.srcUnitName,
        ...(durationIsLowerBound
          ? { durationIsLowerBound, noPressLogged: true as const, removedEarly: false }
          : earlyEndOf(mate, iv, iv.spellId)),
      });
    }
  }

  return out.sort((a, b) => a.atSeconds - b.atSeconds);
}

/**
 * The rider shields the `[ENEMY DEF]` listing folds, by the name the line
 * prints. User ruling 2026-12-09 on pipeline T622 (「每次赤尊合并成一行」,
 * then, on a measured grid, "25 s gap, no floor"): a Mistweaver's Chi Cocoon
 * comes from Invoke Chi-Ji / Yu'lon and from every Enveloping Mist — 10 logs
 * with a Mistweaver printed 348 `[ENEMY DEF]` Chi Cocoon lines, about 12 a
 * context for the monk's team; folded they are 185. The events stay one per
 * shield (KILL ATTEMPTS reads those).
 */
export const RIDER_SHIELD_FOLD_NAMES: ReadonlySet<string> = new Set([
  "Chi Cocoon",
]);
/** A folded line's chain: the next shield of the same caster on the same
 * unit starts at most this long after the previous one STARTED (the ruling's
 * 25 s; no press is asked for, and no shield is too small to count). */
export const RIDER_SHIELD_FOLD_GAP_S = 25;

/** A rider shield aura the listing folds (`RIDER_SHIELD_FOLD_NAMES`). */
export function isFoldedRiderShieldId(spellId: string): boolean {
  const name = RIDER_ABSORB_SAVE_AURAS.get(spellId);
  return name !== undefined && RIDER_SHIELD_FOLD_NAMES.has(name);
}

/** A rider absorb shield on an ally with no press of its own — the
 * aura-only external `enemyDefensiveEvents` builds for Chi Cocoon (T622).
 * It is a line and a KILL ATTEMPTS external; it is not a press of its
 * recipient's team to list as a proc on our side, and it ends a
 * `defenseless` span only by the absorb-shield rule. */
export function isRiderShieldExternal(
  d: Pick<
    IEnemyDefensiveEvent,
    "kind" | "noPressLogged" | "effect" | "spellId"
  >,
): boolean {
  return (
    d.kind === "external" &&
    !!d.noPressLogged &&
    d.effect === "absorb" &&
    RIDER_ABSORB_SAVE_AURAS.has(d.spellId)
  );
}

/** One folded `[ENEMY DEF]` line (`riderShieldFolds`). */
export interface IRiderShieldFold {
  /** how many shields the line stands for (≥ 2) */
  count: number;
  /** the sum of what they absorbed; undefined when the log names none */
  absorbedAmount?: number;
  /** when the last of them ended, seconds from the match start */
  toSeconds: number;
}

/**
 * The folds among one caster's events (`enemyDefensiveEvents`): the shields
 * of `RIDER_SHIELD_FOLD_NAMES` with no press of their own, on one unit (a
 * teammate, or the caster), chained while each starts within
 * `RIDER_SHIELD_FOLD_GAP_S` of the one before. `leaders` holds the first
 * shield of each chain of two or more, `folded` the rest; a shield alone in
 * its chain keeps its own line. `events` are the ones the listing prints —
 * the caller leaves out a start past the round's end, as `addEntry` does.
 */
export function riderShieldFolds(
  caster: Pick<ICombatUnit, "id">,
  events: readonly IEnemyDefensiveEvent[],
): {
  leaders: Map<IEnemyDefensiveEvent, IRiderShieldFold>;
  folded: Set<IEnemyDefensiveEvent>;
} {
  const byUnit = new Map<string, IEnemyDefensiveEvent[]>();
  for (const d of events) {
    if (!d.noPressLogged || d.effect !== "absorb") continue;
    if (d.kind !== "external" && d.kind !== "self-save") continue;
    if (!RIDER_SHIELD_FOLD_NAMES.has(d.spellName)) continue;
    // a shield whose end the log never showed keeps its own line and its
    // `end not logged`: a folded line prints the span's end as observed
    // (codex 85-tk-L13-T622-1 #5)
    if (d.endNotLogged || d.observedSeconds === undefined) continue;
    const key = `${d.spellName}|${d.kind === "external" ? d.recipientId : caster.id}`;
    byUnit.set(key, [...(byUnit.get(key) ?? []), d]);
  }
  const leaders = new Map<IEnemyDefensiveEvent, IRiderShieldFold>();
  const folded = new Set<IEnemyDefensiveEvent>();
  for (const list of byUnit.values()) {
    const sorted = [...list].sort((a, b) => a.atSeconds - b.atSeconds);
    const chains: IEnemyDefensiveEvent[][] = [];
    for (const d of sorted) {
      const chain = chains[chains.length - 1];
      if (
        chain &&
        d.atSeconds - chain[chain.length - 1]!.atSeconds <=
          RIDER_SHIELD_FOLD_GAP_S
      )
        chain.push(d);
      else chains.push([d]);
    }
    for (const chain of chains) {
      if (chain.length < 2) continue;
      const amounts = chain
        .map((d) => d.absorbedAmount)
        .filter((n): n is number => n !== undefined);
      leaders.set(chain[0]!, {
        count: chain.length,
        ...(amounts.length
          ? { absorbedAmount: amounts.reduce((x, y) => x + y, 0) }
          : {}),
        // each shield's printed end — its observed length, cut at the
        // round's end as its own line's is (#4: the raw aura end ran 2 s
        // past a Solo Shuffle round's deciding death)
        toSeconds: Math.max(
          ...chain.map((d) => d.atSeconds + (d.observedSeconds ?? 0)),
        ),
      });
      for (const d of chain.slice(1)) folded.add(d);
    }
  }
  return { leaders, folded };
}

/** A folded `[ENEMY DEF]` line's ` ×N … (absorb Nk total, m:ss–m:ss)`:
 * groups 1–2 = the span's ends. One reader for the gates that pair a KILL
 * ATTEMPTS cause with the line that names it (`checkEnemyDefRefConsistency`). */
export const RIDER_SHIELD_FOLD_LINE_RE =
  / ×\d+(?: → \S+)? \(absorb(?: (?:\d+|<1)k total)?, (\d+:\d\d)–(\d+:\d\d)\)/;

/** `absorb 310k total, 0:16–0:28` — the note of a folded line
 * (`riderShieldFolds`); `absorb, 0:16–0:28` when the log names no amount. */
export function riderShieldFoldNote(
  fold: IRiderShieldFold,
  fromSeconds: number,
): string {
  // the amount as one shield's line prints it (`enemySaveEffectNote`:
  // a positive amount that rounds to 0k reads `<1k`)
  const amount = enemySaveEffectNote("absorb", fold.absorbedAmount, "").slice(
    "absorb".length,
  );
  return `absorb${amount ? `${amount} total` : ""}, ${fmtTime(fromSeconds)}–${fmtTime(fold.toSeconds)}`;
}
