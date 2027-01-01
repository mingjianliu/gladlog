import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  CombatUnitType,
  getUnitReaction,
  getUnitType,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { saveCoversPressureOn } from "../analysis/candidates/cooldownTiming";
import { DEATH_CC_LOOKBACK_S } from "../analysis/candidates/deathWindow";
import { isNotMajorDefensive } from "../data/abilityProfile";
import {
  BACKLASH_DAMAGE_SUFFIX,
  BACKLASH_DEBUFF_OF,
  backlashSharesDebuffName,
} from "../data/backlashCc";
import { ownEffectAurasOfCast } from "../data/castEffectAuras";
import {
  CHANNELED_SPELL_IDS,
  HASTE_DURATION_SPELL_IDS,
} from "../data/channeledGenerated";
import { DRUID_FORM_AURA_IDS, FORM_BOUND_BUFF_IDS } from "../data/druidForms";
import { getEnglishSpellName } from "../data/spellEffectData";
import {
  auraEndFromLog,
  DEATH_CASCADE_MS,
  type IAuraEndFromLog,
} from "../utils/auraEndCause";
import {
  AURA_REBROADCAST_GAP_MS,
  dropAuraRebroadcasts,
  officialDurationS,
} from "../utils/auraIntervals";
import { isNoWallButtonOf } from "../utils/auraMasteryBranch";
import { buffFullDurationForCaster } from "../utils/buffDuration";
import {
  deathLockChain,
  deathLockChainText,
  enemySourceIds,
  freeMsBefore,
  healerLockIntervals,
  namedCannotCastIntervals,
  pressBlockedIntervalsForSpells,
} from "../utils/cannotCastIntervals";
import { channelAuraTail, channelEndSeconds } from "../utils/castCommitSpans";
import {
  isCountedReflectRow,
  pressImmuneMissRows,
} from "../utils/castMissRows";
import {
  auraBreakAtRemoval,
  IPlayerCCTrinketSummary,
} from "../utils/ccTrinketAnalysis";
import { isControlledPlayerFlags } from "../utils/charmedPlayer";
import { isGhostAtRenderSecondOf } from "../utils/combatStates";
import {
  allyReachTalentNote,
  castSpellName,
  cdHelpsRecipient,
  cdIsDeathSaveOf,
  cdReadinessInTime,
  gridHpPct,
  IMajorCooldownInfo,
  isHealerSpec,
  isPassiveProcCast,
  isPressOfCooldown,
  lockoutDebuffStopsPressAtDeath,
  overhealPct,
  PASSIVE_SPELL_BLOCKLIST,
  pressSpentBy,
  rendersOnCaster,
  specToString,
  talentReplacementsOf,
} from "../utils/cooldowns";
import { doseStackCount, getDampeningPercentage } from "../utils/dampening";
import {
  defensiveAvailableAfterPressNote,
  defensiveAvailableRefusedNote,
  enemyTargetReaches,
  freeToPressMsBefore,
  kickClosesButtonAtDeath,
  lastPressBehindAvailability,
  positionalWallReaches,
  rejectRunTouchesLethalWindow,
} from "../utils/deathOutcomeAnalysis";
import {
  dispelReturnedRunAt,
  dispelReturnedRuns,
  type IDispelReturnedRun,
} from "../utils/dispelReturn";
import { IEnemyCDTimeline } from "../utils/enemyCDs";
import {
  AURA_BEFORE_CAST_MAX_S,
  SAVE_CAST_AURA_PAIR_S,
} from "../utils/enemyDefensives";
import {
  absorbedHitSchoolMask,
  DEFERRAL_SHIELD_DAMAGE_IDS,
  documentRecordsAttackSpell,
  hitSchoolId,
  isAttackerSideAbsorb,
  isDeferralAbsorb,
  isRedistributionRow,
} from "../utils/incomingPressure";
import {
  TOUCH_OF_KARMA_ABSORB_ID,
  TOUCH_OF_KARMA_ID,
} from "../utils/karmaFeed";
import { CHANNEL_STOPPED_MAX_SHARE } from "../utils/kickAudit";
import {
  attackerBlowFor,
  isAttackerDamageRow,
  playerKillingBlow,
  SPLIT_ABSORB_LEAD_MS,
  type UnitById,
} from "../utils/killingBlow";
import { getNpcIdFromGuid, GROUNDING_TOTEM_NPC_ID } from "../utils/npcGuid";
import { fmtTime } from "../utils/renderGrid";
import {
  attributedSrcFlags,
  isSameSideSource,
  type RosterSides,
} from "../utils/rosterSide";
import { SOLO_SHUFFLE_BRACKET } from "../utils/roundEnd";
import { getSpellSchoolName } from "../utils/spellSchools";
import { type Say, sayingHeld, toldOf } from "../utils/stackReadiness";
import { stealthOpenerAtRemoval } from "../utils/stealthActionEnd";
import { type SummonKindWord, summonKindWord } from "../utils/summonKind";
import {
  type INonPlayerUnitKill,
  nonPlayerUnitKill,
  summonedAtMs,
} from "../utils/summonLife";
import { summonOwnerById } from "../utils/summonOwner";
import { unitLogEpochMs } from "../utils/talents";
import {
  deathTeardownWindowsMs,
  removedInDeathTeardown,
} from "../utils/unitDeath";
import { roomFor } from "../utils/wholeLists";
import {
  type IRejectRun,
  reflectReturnOf,
  rejectRunWhy,
} from "./spellOutcomeLines";
import {
  type ReflectedAbsorbOwnIds,
  reflectedReturnAbsorbOwnIds,
} from "./spellOutcomeLines";
import {
  ALTER_TIME_CAST_ID,
  ALTER_TIME_RETURN_ID,
} from "./timelineSections/alterTime";
import { rosterLabelOfId } from "./unitLabel";

export { isPassiveProcCast, PASSIVE_SPELL_BLOCKLIST };

// ── Shared helpers ─────────────────────────────────────────────────────────

/** Returns the last cast at or before `timeSeconds`, or undefined if none. */
/** Most recent cast at or before the rendered instant — reads casts through
 * `pressSpentBy` like every other "available at t" predicate (GH #61, A45), so
 * the "on CD since / ready since" copy built from it agrees with cdAvailableAt
 * and the [RES] ledger. Consumers: matchNarrative,
 * candidates/death. */
export function lastCastBefore(cd: IMajorCooldownInfo, timeSeconds: number) {
  // A45 (triage res-readiness F-C1): the shared consumption rule
  return cd.casts
    .filter((c) => pressSpentBy(c.timeSeconds, timeSeconds))
    .slice(-1)[0];
}

export { getNpcIdFromGuid, GROUNDING_TOTEM_NPC_ID };
export const PSYFIEND_NPC_ID = "101398";
export const SPIRIT_LINK_TOTEM_NPC_ID = "53006";

/** Critical non-player units by npcId, with canonical English display names —
 * unit.name in the log is client-localized (地狱火爪牙 etc.), so renderers must
 * print these names, never the logged one (locale-leak audit 2026-07-14). */
/* Rot check: `packages/eval/scripts/npcRosterScan.ts` (runbook §7b) — this is a
 * hand id list the spell-id based curatedIdRegistry cannot hold. 2026-09-20
 * pass on 600 12.1 files (user ruling: "probably from earlier versions, gone"):
 * removed Earthen Wall 100943, Mana Tide 10467, Stone Bulwark 108270, Lightwell
 * 189820 and Fel Obelisk 179193 — zero summons, zero casts and zero damage
 * events under ANY id; renumbered Psyfiend and Pit Lord; renamed 105427. Static
 * Field 179867 was absent from that slice but present in another sample, which
 * is why absence alone is a lead, not a verdict. */
export const CRITICAL_NON_PLAYER_NPC_NAMES: Record<string, string> = {
  // Shaman Totems
  "3527": "Healing Stream Totem",
  // fact11 D40 (e4784cab r0 2:39): the talented Healing Stream Totem — a
  // different npc, so its kill by The Hunt had no [UNIT DESTROYED] line
  // while the plain one's did (0:23, same DH)
  "256196": "Stormstream Totem",
  "59764": "Healing Tide Totem",
  [SPIRIT_LINK_TOTEM_NPC_ID]: "Spirit Link Totem",
  [GROUNDING_TOTEM_NPC_ID]: "Grounding Totem",
  "5913": "Tremor Totem",
  "105427": "Totem of Wrath", // listed as "Skyfury Totem" until 2026-09-20; the log and spell 204330 both say Totem of Wrath
  "61245": "Capacitor Totem",
  "60561": "Earthgrab Totem",
  "179867": "Static Field Totem",
  "225409": "Surging Totem",
  // Priest
  "62982": "Mindbender",
  "19668": "Shadowfiend",
  // Live id. The list carried 121111 until 2026-09-20: 0 occurrences in 600
  // 12.1 files while 101398 was summoned 305× and killed 146× (GH #100).
  [PSYFIEND_NPC_ID]: "Psyfiend",
  "224466": "Voidwraith",
  "198236": "Divine Image",
  // Monk
  "63508": "Xuen",
  // Warlock
  "103673": "Darkglare",
  "135002": "Demonic Tyrant",
  "107024": "Fel Lord",
  "228574": "Pit Lord", // live id; 196111 occurs 0 times in 600 12.1 files, 228574 was summoned 21 times (spell 434400)
  "89": "Infernal",
  // Death Knight
  "27829": "Gargoyle",
};

/**
 * Summons a team is generally expected to answer by killing them (user ruling
 * 2026-09-20, BACKLOG #51: "the most dangerous target is sometimes an NPC").
 * A subset of the table above, so it rides on the same rot check. When one of
 * these on the ENEMY side is NOT killed, the prompt states how much the
 * owner's team hit it — a fact, not an accusation. Measured on 300 files:
 * Psyfiend 47 % killed / 13 % hit, not killed / 40 % untouched; Spirit Link
 * Totem 32 % / 11 % / 57 %. Tremor and Grounding Totems are deliberately NOT
 * here (85 % / 72 % are never touched — a line per totem would be noise);
 * they surface only when they did something: `enemyTremorNote` on
 * `[CC ON ENEMY]`, `[absorbed: Grounding Totem]` on the eaten cast.
 */
export const CONTESTABLE_ENEMY_SUMMON_NPC_IDS = new Set<string>([
  PSYFIEND_NPC_ID,
  SPIRIT_LINK_TOTEM_NPC_ID,
]);

export const CRITICAL_NON_PLAYER_NPC_IDS = new Set<string>(
  Object.keys(CRITICAL_NON_PLAYER_NPC_NAMES),
);

export function isCriticalNonPlayerUnit(unit: ICombatUnit): boolean {
  const npcId = getNpcIdFromGuid(unit.id);
  if (npcId && CRITICAL_NON_PLAYER_NPC_IDS.has(npcId)) return true;
  return false;
}

// ── Critical moment identification helpers ─────────────────────────────────

/**
 * Healer spell IDs that should appear as [YOU] [CAST] gap-fillers when they are NOT
 * already tracked by ownerCDs (to avoid double-counting).  Keep in sync with
 * classMetadata.ts as new specs / abilities ship.
 *
 * Sources: Wowhead / WoW API — verified against Patch 11.x spell IDs.
 */
// 2026-08-21 S2 corpus scan (10,682 matches): removed Holy Word: Salvation 265202, 316011 (Void Storm, not Symbol of Hope) — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const HEALER_CAST_SPELL_ID_TO_NAME: Record<string, string> = {
  // ── Priest ─────────────────────────────────────────────────────────────────
  "10060": "Power Infusion", // Holy/Disc — external DPS CD
  "33206": "Pain Suppression", // Disc — defensive external
  "200183": "Apotheosis", // Holy — healing amplifier
  "47788": "Guardian Spirit", // Holy — prevent-death external
  // ── Shaman ─────────────────────────────────────────────────────────────────
  "108280": "Healing Tide Totem", // Resto — party heal CD
  "98008": "Spirit Link Totem", // Resto — damage redistribution
  "114052": "Ascendance", // Resto — healing burst CD
  // ── Druid ──────────────────────────────────────────────────────────────────
  "29166": "Innervate", // Resto — mana external / self
  "740": "Tranquility", // Resto — AoE heal channel
  // ── Monk ───────────────────────────────────────────────────────────────────
  "116849": "Life Cocoon", // Mistweaver — absorb external
  "115310": "Revival", // Mistweaver — group dispel + heal
  // ── Paladin ────────────────────────────────────────────────────────────────
  "31884": "Avenging Wrath", // Holy — healing/damage amp
  "216331": "Avenging Crusader", // Holy alt-talent
  "114165": "Holy Prism", // not a CD but a high-value cast tracked in some builds
  "6940": "Blessing of Sacrifice", // Holy — damage redirect external
  // ── Evoker ─────────────────────────────────────────────────────────────────
  "363534": "Rewind", // Preservation — rewind time
  "370537": "Stasis", // Preservation — store heals
};

// ── Enemy major buff tracking (F67) ──────────────────────────────────────────

// Only spells that generate SPELL_AURA_APPLIED events on enemy players in WoW combat logs.
// Mass-buff effects (Bloodlust, Heroism, Time Warp) do NOT generate individual aura events for
// enemy team members — they are already visible via [ENEMY CD] / Enemy active in the prompt.
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const ENEMY_MAJOR_BUFF_SPELL_IDS: Record<
  string,
  { name: string; purgeable: boolean }
> = {
  "10060": { name: "Power Infusion", purgeable: true },
};

export interface IEnemyBuffInterval {
  spellId: string;
  spellName: string;
  startSeconds: number;
  endSeconds: number;
  purgeable: boolean;
  /** no REMOVED in the log: `endSeconds` is the official length's cap or the
   * log's end — not an end the log states */
  inferredEnd?: true;
}

/**
 * Scans each enemy unit's auraEvents and returns intervals during which a major
 * tracked buff (PI, Bloodlust, etc.) was active.  Unclosed buffs at match end are
 * clamped to matchEndMs so a buff active at the final snapshot is still visible.
 */
export function extractEnemyMajorBuffIntervals(
  enemies: ICombatUnit[],
  matchStartMs: number,
  matchEndMs: number,
): Map<string, IEnemyBuffInterval[]> {
  // (an interval that reaches the round's end gets no `[ENEMY BUFF END]`
  // line — decided where the line is printed, `emitEnemyBuffEntries`)
  const result = new Map<string, IEnemyBuffInterval[]>();
  // a buff whose REMOVED the log lost ends at its official length (the
  // `buildAuraIntervals` cap); a buff seeded before the round has no length
  // to anchor and keeps the end it is given
  const capOf = (spellId: string, startMs: number, endMs: number) => {
    if (startMs <= matchStartMs) return endMs;
    const d = officialDurationS(spellId, undefined, startMs);
    return d === null ? endMs : Math.min(endMs, startMs + d * 1000);
  };

  for (const enemy of enemies) {
    const intervals: IEnemyBuffInterval[] = [];
    // key: "${spellId}:${srcUnitId}" → startMs
    const openBuffs = new Map<string, number>();
    // WO3 #20: a re-broadcast (REMOVED + APPLIED ≤ 1 ms apart) is one buff,
    // not an end and a new one — the one predicate (`dropAuraRebroadcasts`)
    const auraEvents = dropAuraRebroadcasts(enemy.auraEvents);

    // Pre-match scan: seed buffs applied before match start that were not removed before start
    const preNetActive = new Map<string, boolean>();
    for (const event of auraEvents) {
      const ts: number = event.logLine.timestamp;
      if (ts >= matchStartMs) break; // auraEvents are chronological; stop at match start
      const spellId = event.spellId ?? "";
      if (!ENEMY_MAJOR_BUFF_SPELL_IDS[spellId]) continue;
      const stateKey = `${spellId}:${event.srcUnitId}`;
      if (event.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
        preNetActive.set(stateKey, true);
      } else if (event.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
        preNetActive.set(stateKey, false);
      }
    }
    for (const [stateKey, active] of preNetActive) {
      if (active) openBuffs.set(stateKey, matchStartMs);
    }

    // Main pass: process events during the match
    for (const event of auraEvents) {
      const spellId = event.spellId ?? "";
      const buffDef = ENEMY_MAJOR_BUFF_SPELL_IDS[spellId];
      if (!buffDef) continue;

      const stateKey = `${spellId}:${event.srcUnitId}`;
      const ts: number = event.logLine.timestamp;
      if (ts < matchStartMs) continue;

      if (event.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
        const open = openBuffs.get(stateKey);
        // an APPLIED past the open buff's official length: that buff's
        // REMOVED was lost — it ended at its length, this is a new one
        // (codex 60-POSTHOC-06a #2: a Power Infusion at 10 s with no REMOVED
        // and another at 140 s read as one 10–145 s buff)
        if (open !== undefined && ts > capOf(spellId, open, Infinity)) {
          intervals.push({
            spellId,
            spellName: buffDef.name,
            startSeconds: (open - matchStartMs) / 1000,
            endSeconds: (capOf(spellId, open, ts) - matchStartMs) / 1000,
            purgeable: buffDef.purgeable,
            inferredEnd: true,
          });
          openBuffs.delete(stateKey);
        }
        if (!openBuffs.has(stateKey)) {
          openBuffs.set(stateKey, ts);
        }
      } else if (event.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
        const startMs = openBuffs.get(stateKey);
        if (startMs !== undefined) {
          intervals.push({
            spellId,
            spellName: buffDef.name,
            startSeconds: (startMs - matchStartMs) / 1000,
            endSeconds: (ts - matchStartMs) / 1000,
            purgeable: buffDef.purgeable,
          });
          openBuffs.delete(stateKey);
        }
      }
    }

    // Clamp any unclosed buffs to match end
    for (const [stateKey, startMs] of openBuffs) {
      const spellId = stateKey.split(":")[0];
      const buffDef = ENEMY_MAJOR_BUFF_SPELL_IDS[spellId];
      if (buffDef) {
        intervals.push({
          spellId,
          spellName: buffDef.name,
          startSeconds: (startMs - matchStartMs) / 1000,
          endSeconds:
            (capOf(spellId, startMs, matchEndMs) - matchStartMs) / 1000,
          purgeable: buffDef.purgeable,
          inferredEnd: true,
        });
      }
    }

    if (intervals.length > 0) {
      result.set(enemy.name, intervals);
    }
  }

  return result;
}

// ── Owner CD buff expiry tracking (F70) ────────────────────────────────────────

export interface ICDExpiryEvent {
  spellId: string;
  spellName: string;
  castAtSeconds: number;
  expiresAtSeconds: number;
  /** true when no SPELL_AURA_REMOVED was found — expiry estimated from cast + known duration */
  isEstimated: boolean;
  /**
   * B129: why the buff faded. 'expired' = ran its full duration (or estimated to have). 'ended_early'
   * = removed before its natural duration (absorb consumed, dispelled, or cancelled). Distinguishing
   * these stops the model from inventing a dispel for a naturally-expired buff and lets it tell a
   * consumed absorb (e.g. Life Cocoon) from an expired one.
   *
   * FT-T08 step 3: the causes the log itself states are read off it —
   * 'dispelled' / 'stolen' = a SPELL_DISPEL / SPELL_STOLEN of this aura on its
   * holder at the removal (`endedBy`), whether or not the timing looked like
   * an expiry, and whatever died right after (the line names this aura; a
   * death cascade is read from timing); 'target_death' = the ally it was on
   * died at the removal; 'absorbed' = an absorb whose REMOVED line carries 0
   * left — or, for Touch of Karma, whose own aura left early in the ms of a
   * hit it absorbed (below). 'ended_early' is what remains: removed before
   * its time with none of those logged.
   *
   * F02a: Touch of Karma's end is its absorb aura's
   * (`TOUCH_OF_KARMA_ABSORB_ID`), not the 10 s buff's: 'target_debuff_off' =
   * that aura left early in the ms the Karma debuff came off the enemy it was
   * cast on (`lostOn`), 'target_death' when that enemy died there.
   *
   * F02b: 'round_end' = the round ended with the buff still up — its REMOVED
   * is logged at or after the round's end (`roundEndMs`; a Solo Shuffle log
   * runs ~2 s past the ending death and strips every aura there), or the log
   * has none and its official length reaches the round's end.
   * `expiresAtSeconds` is then the round's end. A removal the round-ending
   * death itself caused keeps 'death' / 'target_death'. Such a buff did not
   * end in the round: it gets no `[BUFF FADED]` line (user ruling
   * 2026-10-11, `emitBuffFadedEntries`); the cause is what the `[YOU] [CD]`
   * channel suffix reads (`still channeling when the round ended`).
   */
  cause:
    | "expired"
    | "ended_early"
    | "form_shift"
    | "death"
    | "dispelled"
    | "stolen"
    | "target_death"
    | "broken"
    | "target_debuff_off"
    | "absorbed"
    | "charges_spent"
    | "round_end";
  /** cause dispelled / stolen: who did it, with what */
  endedBy?: { unitId: string; unitName: string; spellName: string };
  /** cause broken: the breaking spell and, when the BROKEN line names one,
   * the breaker (`auraBreakAtRemoval`) */
  brokenBy?: { spellName: string; unitId?: string; unitName?: string };
  /** cause target_debuff_off: the enemy the debuff came off */
  lostOn?: { unitId: string; unitName: string };
  /** What this application absorbed (the SPELL_ABSORBED lines naming it) and
   * what its REMOVED line had left — `auraEndFromLog`. Present only when it
   * absorbed something. */
  absorb?: IAuraEndFromLog["absorb"];
  /** A dispel / steal of this spell is logged on the holder at the removal,
   * but not which copy it took (`IAuraEndFromLog.takeUnclear`): the line
   * must then not read "expired" or "no dispel logged". */
  dispelUnclear?: true;
  /** cause ended_early: the owner's own press that ended it in the
   * REMOVED's ms (Alter Time's return, 342247 — fact4 D23) */
  endedByOwnPress?: string;
  /** cause ended_early on a channel: how long it ran before it stopped
   * (fact4 D44: a Tranquility cut 1.9 s into its 8 s read "expired") */
  channelStoppedAfterS?: number;
  /** cause ended_early: how long it ran (press → removal) and the full
   * length it was read against — the line states "ended after N of M s",
   * not "ended early", on a buff the player often ends (GH #173, user
   * ruling 2026-11-07) */
  ranForS?: number;
  fullS?: number;
}

const FORM_SHIFT_PAIR_MS = 250;
// the death cascade's window lives with the aura-end reader (auraEndCause.ts)
export { DEATH_CASCADE_MS };

// 2026-08-21 S2 corpus scan (10,682 matches): removed Zen Meditation 115176; 421116 was a "Push Loot [DNT]" placeholder, not Ultimate Penitence (421453 is the real id) — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const CHANNELED_CD_SPELL_IDS = new Set<string>([
  "740", // Tranquility (Druid)
  "64843", // Divine Hymn (Priest)
  "370960", // Emerald Communion (Evoker)
  "421453", // Ultimate Penitence (Priest)
  "1257052", // Dark Harvest (Warlock): 1.7–2.1 s runs; the kick lands after its
  // SUCCESS row (129-5-742 0:22), 77 of 283 read "ended early" on the 605
]);

/** Is this press a channel — DB2's channel attribute (`CHANNELED_SPELL_IDS`),
 * or a channelled cooldown whose press id is the aura beside its channel
 * (`CHANNELED_CD_SPELL_IDS`: Ultimate Penitence's 421453 is the shield, its
 * channel 421434)? The `[ENEMY DEF]` / `[ENEMY CD]` "its bolts hit" clause
 * reads it (pipeline T02, fact12 D15: Blazing Barrier's reactive hits read
 * as channel bolts), and so does its gate, scan5 `t02`. */
export function isChannelledPress(spellId: string): boolean {
  return (
    CHANNELED_SPELL_IDS.has(spellId) || CHANNELED_CD_SPELL_IDS.has(spellId)
  );
}

/** A buff whose length moves with haste: a channel, or an aura DB2 marks so
 * (`HASTE_DURATION_SPELL_IDS`; fact8 D38, a39539f2 2:26: a full Bladestorm
 * under Bloodlust ran 4.16 s of 6, ten ticks, and read "ended early"). The
 * official length is no bound on it; `CHANNEL_STOPPED_MAX_SHARE` is. */
export function runsWithHaste(spellId: string): boolean {
  return (
    // T103: any channel — Convoke the Spirits, Celestial Conduit, Boomstick
    // ran 0.2–1.5 s short of their official 4 / 4 / 3 s and the 1.5 s
    // early-end slack had hidden it
    isChannelledPress(spellId) || HASTE_DURATION_SPELL_IDS.has(spellId)
  );
}

/** How long before a charge aura's dose row or removal the holder's cast
 * that spent it is logged (`cdExpiry`: `charges_spent`). scan5/t103 imports
 * it (it had a hand copy). */
export const CHARGE_CAST_MS = 100;

/** How close to a buff's removal the holder's own press counts as taking it,
 * and how far before the natural end it must be (`cdExpiry`, fact8 D35). */
const OWN_ACTION_TOOK_BUFF_MS = 5;
const OWN_ACTION_MIN_EARLY_S = 0.25;

// M-b: a real aura removal arrives at ~nominal duration plus minor server-tick/latency slack;
// a removal more than a couple seconds past nominal duration almost certainly belongs to a
// different (later) cast, not this one.
//
// GH #34 batch 4 (2026-08-28), measured on 300 matches / 4,699 healer-owner CD casts with a
// friendly-side aura: offset of the next SPELL_AURA_REMOVED from (cast + duration) —
// < −1.5 s 23.3 % · [−1.5, 0) 12.3 % · [0, +2] 41.8 % · (+2, +5] 18.1 % · (+5, +10] 1.9 % ·
// > +10 s 2.6 % (p25 −0.01, p50 0.00, p75 +0.02). The two tolerances sit where the
// on-time mass ends, BUT the tails are not latency: they are per-spell duration mismatches
// with what the game actually did (observed lifetime p10=p50=p90, i.e. deterministic):
// Time Dilation 8 → 10.4 s (100 % "estimated"), Power Infusion 20 → 15.0 s (100 % "ended
// early"), Avenging Wrath 20 → 30 s, Guardian Spirit 10 → 12 s, Divine Hymn 8 → 3.6 s
// (channel), Tranquility 6 → shorter (72/72 "ended early"). Those need per-spell duration
// corrections, not wider tolerances — do not widen these.
//
// 2026-09-06 follow-up: the corrections landed, and the cause was NOT a wrong table —
// it was a missing talent layer. Time Dilation and Guardian Spirit are now resolved by
// `utils/buffDuration.ts` → `buffFullDurationForCaster` (Timeless Magic +15 %/rank,
// Foreseen Circumstances +2 s); Power Infusion's DB2 duration is now 15 s and matches the
// corpus exactly. Avenging Wrath's Holy 30 s and the two channels remain open — see the
// "NOT registered" list on BUFF_DURATION_TALENT_MODIFIERS.
const BUFF_EXPIRY_PAIRING_TOLERANCE_S = 2;

/**
 * fact3 D42 / D48 (2026-10-21): a charge's aura — it ends when the charge
 * lands, so its removal is never "ended early" on length. The Hunt 370965:
 * APPLIED at the press, REMOVED 2 ms after the impact (8888b780 r0 0:14:
 * 0.155 s; 1:18: 0.044 s), against a 6 s hand override that is the DoT's.
 * Predator's Wake the same (134-6-787: 0.5–0.8 s), and a Deep Breath's aura
 * ends at the landing (48-4-857: 1.70 s of 6 s; 918 of 1256 lines on the wide
 * capture read "ended early").
 */
export const ENDS_WITH_ITS_CHARGE_IDS: ReadonlySet<string> = new Set([
  "370965", // The Hunt
  "1246167", // The Hunt (Devourer)
  "1259431", // Predator's Wake
  "357210", // Deep Breath
  "433874", // Deep Breath (Flameshaper)
]);

// B129: a removal within this slack of the natural end still counts as a normal expiry (log
// jitter); earlier than this means the buff was ended early (consumed/dispelled/cancelled).
// T103 (fact13 D3 / D17, measured on the 605 capture at PV547): of 19,048 logged `expired`
// fades, 15,630 sit −0.2…+0.05 s from the full length and 88 more at 0.05–0.2 s; the 1.5 s
// slack this was hid real early ends — Dispersion cancelled 0.8 s early, Touch of Karma's
// shield eaten through 0.78 s early (`expired; 666k absorbed`), Ice Block / Aspect of the
// Turtle cancelled. Haste-length buffs and channels are not judged on length at all
// (`runsWithHaste`).
export const BUFF_FADE_EARLY_TOLERANCE_S = 0.2;

/**
 * For each owner CD cast, finds when the buff actually expired by matching to the
 * chronologically-next SPELL_AURA_REMOVED event (cast by `ownerId`) across all
 * friendly units.  Falls back to `cast.timeSeconds + buffFullDurationForCaster(...)`
 * when no aura event is present.  Skips CDs that predicate cannot price.
 *
 * The duration comes from `buffFullDurationForCaster` (base + overrides +
 * caster's talent ranks), NOT from `spellEffectData` directly: the pairing
 * tolerance below is ±2 s, so a buff the caster's talents lengthen by more
 * than that had its REAL removal event rejected as "belongs to a different
 * cast" and fell back to an estimate at the wrong time.
 */
/**
 * A cooldown row split by the id each press logged (`ICooldownCast.pressedId`):
 * a press of a shared-cooldown override variant puts up the variant's own
 * aura, and its fade line names the variant as its press line does
 * (`castSpellName`). GH #167 (wide 74-6-1333 r6): two Predator's Wake 1259431
 * presses on a The Hunt 1246167 row were paired on 1246167's aura, found no
 * removal and printed `[BUFF FADED] The Hunt (expired, estimated)` — the
 * 1259431 buff's own REMOVED sat 9 ms after the 1:37 press.
 */
function byPressedVariant(cd: IMajorCooldownInfo): IMajorCooldownInfo[] {
  if (!cd.casts.some((c) => c.pressedId !== undefined)) return [cd];
  const byId = new Map<string, IMajorCooldownInfo["casts"]>();
  for (const c of cd.casts) {
    const id = c.pressedId ?? cd.spellId;
    byId.set(id, [...(byId.get(id) ?? []), c]);
  }
  return [...byId].map(([spellId, casts]) =>
    spellId === cd.spellId
      ? { ...cd, casts }
      : {
          ...cd,
          spellId,
          spellName: castSpellName(cd, casts[0]!),
          casts,
        },
  );
}

/** How far from a press its own aura row may sit (`pressRefreshedCopy`). */
const PRESS_AURA_ROW_NEAR_MS = 1_000;

/**
 * Pipeline T488: did the press at `nextPressMs` REFRESH the copy the press
 * at `castMs` put on this unit? The caster's own rows of the aura there: a
 * REFRESH beside the next press, and between the first press's own
 * application (required: an APPLIED / REFRESH beside it) and that row, in
 * log order, neither a REMOVED nor a fresh APPLIED (a REFRESH from a proc in
 * between keeps the run). Re-broadcast pairs are dropped first, as
 * everywhere the reader counts removals.
 */
export function pressRefreshedCopy(
  holderAuraEvents: readonly ICombatUnit["auraEvents"][number][],
  auraId: string,
  ownerId: string,
  castMs: number,
  nextPressMs: number,
): boolean {
  // log order: rows of one millisecond are read in the order written
  const rows = dropAuraRebroadcasts([...holderAuraEvents]).filter(
    (a) => a.spellId === auraId && a.srcUnitId === ownerId,
  );
  const evOf = (a: (typeof rows)[number]) => a.logLine.event as LogEvent;
  const puts = (a: (typeof rows)[number]) =>
    evOf(a) === LogEvent.SPELL_AURA_APPLIED ||
    evOf(a) === LogEvent.SPELL_AURA_REFRESH;
  // this press's own application: without one the log does not show the
  // copy going up, and a REFRESH beside the next press continues nothing of
  // it (codex 85-tk-L1-T488-1 #1, 06865b18 r1: Colossus Smash pressed
  // 10.685 s with no row, the next press's APPLIED and REFRESH in one ms)
  const from = rows.findIndex(
    (a) =>
      puts(a) &&
      Math.abs(a.logLine.timestamp - castMs) <= PRESS_AURA_ROW_NEAR_MS,
  );
  if (from < 0) return false;
  for (let k = from + 1; k < rows.length; k++) {
    const a = rows[k]!;
    const beside =
      Math.abs(a.logLine.timestamp - nextPressMs) <= PRESS_AURA_ROW_NEAR_MS;
    if (evOf(a) === LogEvent.SPELL_AURA_REFRESH && beside) return true;
    // the press's own rows (its APPLIED and a REFRESH in the same batch)
    if (a.logLine.timestamp <= castMs + PRESS_AURA_ROW_NEAR_MS && puts(a))
      continue;
    // the run ended, or a fresh copy went up, before any such REFRESH
    if (
      evOf(a) === LogEvent.SPELL_AURA_REMOVED ||
      evOf(a) === LogEvent.SPELL_AURA_APPLIED
    )
      return false;
  }
  return false;
}

export function extractOwnerCDBuffExpiry(
  ownerCDs: IMajorCooldownInfo[],
  ownerId: string,
  friends: ICombatUnit[],
  matchStartMs: number,
  /**
   * The owner unit itself — the CASTER of every cd in `ownerCDs`. Passed
   * explicitly rather than looked up in `friends` so a roster that does not
   * contain the owner degrades loudly at the call site instead of silently
   * dropping every talent-lengthened duration back to its base value.
   */
  owner?: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> &
    Partial<
      Pick<
        ICombatUnit,
        | "auraEvents"
        | "deathRecords"
        | "id"
        | "missesOut"
        | "damageOut"
        | "healOut"
      >
    >,
  /** the other side's units: Touch of Karma's debuff sits on one of them */
  enemies: ReadonlyArray<
    Pick<ICombatUnit, "id" | "name" | "auraEvents"> &
      Partial<Pick<ICombatUnit, "deathRecords">>
  > = [],
  /** the round's end, epoch ms (`roundEndMs`); a press at or after it is not
   * in the round and gets no expiry */
  roundEnd: number = Number.POSITIVE_INFINITY,
  /** the owner's kicks and controls (`ccTrinketSummaries`): the `[YOU] [CD]`
   * channel suffix's "interrupted" evidence (`channelWasInterrupted`) */
  ownerCC?: Pick<IPlayerCCTrinketSummary, "ccInstances" | "interruptInstances">,
): ICDExpiryEvent[] {
  // each death's teardown, from its lethal hit to its UNIT_DIED (fact12 D32)
  const ownerTeardowns = owner ? deathTeardownWindowsMs(owner) : [];
  // Owner's own form removals (ms) — a buff removed at the same instant was
  // ended by the shapeshift, not dispelled or consumed.
  const formRemovalsMs = (owner?.auraEvents ?? [])
    .filter(
      (a) =>
        DRUID_FORM_AURA_IDS.has(a.spellId) &&
        (a.logLine.event as LogEvent) === LogEvent.SPELL_AURA_REMOVED,
    )
    .map((a) => a.logLine.timestamp as number);
  const result: ICDExpiryEvent[] = [];

  for (const cd of ownerCDs.flatMap(byPressedVariant)) {
    // 光环从没在友方身上出现过的技能:friends 的 auraEvents 里永远配不到
    // SPELL_AURA_REMOVED,于是每次施放都退回「cast + 官方时长」的估值,印出一条
    // `[BUFF FADED] …(expired, estimated)` —— 对一个不在我方身上的光环,那个估值
    // 没有意义(还会被递减进一步缩短)。
    //
    // 判据用**日志真值**而不是任何一张表(GH #29 第 5 项,2026-08-23 同日两版):
    //  · 原判据 `tag === "Control"` 只是「落在敌人身上」的代理,漏掉非 Control 的
    //    敌方光环 —— 治疗视角量不到(0/1385),DPS 视角 **37/1275**,全是死亡标记
    //    这类进攻 debuff;
    //  · 第二版改用官方 targeting(`hitsEnemy && !selfAura`),**当场被自己的清单
    //    否掉**:奥术涌动的 cast id 在 DB2 里根本没有光环行、符文武器增效的自身
    //    增益挂在被触发的法术上,可日志里这两个 buff 都真实存在 —— 官方表答不了
    //    「日志里看不看得到」这个问题;
    //  · 现在直接问日志:这一局里,friends 身上出现过这个光环吗?没有就别估。
    //    Control CC 天然落在这一侧,原来的 tag 短路因此成了多余,一并删掉。
    //  · fact2 C10 (2026-10-20): the cooldown's own aura may carry another id
    //    (Alter Time 342245 → 342246, Fortifying Brew 115203 → 120954, Blur
    //    198589 → 212800) — asked through the one cast→effect resolution, it
    //    had no fade line at all.
    const ownAuraIds = new Set([
      cd.spellId,
      ...ownEffectAurasOfCast(cd.spellId),
    ]);
    // fact2 (2026-10-20): a BUFF — the owner's control reflected back onto
    // the owner lands as the owner's own DEBUFF (3f21c5db 0:24: Mortal Coil
    // 6789, Dekayla > Dekayla) and is no cooldown buff of the owner's
    const isOwnBuffRow = (event: { auraType?: string }) =>
      event.auraType !== "DEBUFF";
    const seenAuraId = (id: string) =>
      friends.some((friend) =>
        friend.auraEvents.some(
          (event) =>
            event.spellId === id &&
            isOwnBuffRow(event) &&
            event.srcUnitId === ownerId &&
            ((event.logLine.event as LogEvent) ===
              LogEvent.SPELL_AURA_APPLIED ||
              (event.logLine.event as LogEvent) ===
                LogEvent.SPELL_AURA_REMOVED),
        ),
      );
    const seenOnFriendly = friends.some((friend) =>
      friend.auraEvents.some(
        (event) =>
          ownAuraIds.has(event.spellId) &&
          isOwnBuffRow(event) &&
          event.srcUnitId === ownerId &&
          ((event.logLine.event as LogEvent) === LogEvent.SPELL_AURA_APPLIED ||
            (event.logLine.event as LogEvent) === LogEvent.SPELL_AURA_REMOVED),
      ),
    );
    if (!seenOnFriendly) continue;
    // the aura the log shows for it: the cast's own id first, else its own
    // effect aura — timed by THAT aura's official length (Alter Time's cast
    // row says 20 s, its 342246 aura 10 s), as the kill-window state machine
    // times a cast-keyed wall
    const runAuraId = seenAuraId(cd.spellId)
      ? cd.spellId
      : (ownEffectAurasOfCast(cd.spellId).find(seenAuraId) ?? cd.spellId);
    const baseDuration =
      buffFullDurationForCaster(runAuraId, owner) ??
      buffFullDurationForCaster(cd.spellId, owner);
    if (!baseDuration || baseDuration <= 0) continue;
    // F02a: the aura whose REMOVED is this cooldown's end. Touch of Karma is
    // an absorb with an aura of its own (`TOUCH_OF_KARMA_ABSORB_ID`); the
    // cast id's buff is a 10 s marker that outlives it — 2abc9185 read
    // `1:22 [BUFF FADED] Touch of Karma (expired; 582k absorbed)` for a
    // shield that was eaten through at 1:15. A log that never shows the
    // absorb aura keeps the cast id's.
    const endAuraId =
      cd.spellId === TOUCH_OF_KARMA_ID &&
      friends.some((friend) =>
        friend.auraEvents.some(
          (event) =>
            event.spellId === TOUCH_OF_KARMA_ABSORB_ID &&
            event.srcUnitId === ownerId,
        ),
      )
        ? TOUCH_OF_KARMA_ABSORB_ID
        : runAuraId;

    // Collect all SPELL_AURA_REMOVED timestamps for this spell cast by the owner,
    // across all friendly units, sorted ascending.
    // the recipient travels with each removal (codex c2 09-30): only a
    // removal from the owner can be the owner's death cascade
    const removals: Array<{ ms: number; unitId: string; amount?: number }> = [];
    for (const friend of friends) {
      // a same-ms REMOVED→APPLIED re-broadcast is not the buff ending (3306:
      // "Obsidian Scales ended early" on a Dracthyr visage swap)
      for (const event of dropAuraRebroadcasts(friend.auraEvents)) {
        const isMatch = event.spellId === endAuraId && isOwnBuffRow(event);
        if (
          isMatch &&
          event.srcUnitId === ownerId &&
          (event.logLine.event as LogEvent) === LogEvent.SPELL_AURA_REMOVED
        ) {
          removals.push({
            ms: event.logLine.timestamp as number,
            unitId: friend.id,
            amount: event.amount,
          });
        }
      }
    }
    removals.sort((a, b) => a.ms - b.ms);
    const removalTimestampsMs = removals.map((r) => r.ms);

    // Match each cast (ascending) to the chronologically-next removal after
    // the cast that no earlier cast took. A removal before the cast started
    // is an orphan / a prior application's. agy 40-FT-98 #1: a removal is
    // used once, but one an earlier cast stepped over (it took its own
    // target's later copy) stays there for the next cast.
    const used = removals.map(() => false);
    // the unit a press was on: its friendly target, else (no target) the
    // owner; a target that is no friendly unit (a pet) prefers no copy —
    // agy 40-FT-98
    // fact2 R8 (2026-10-20): a cast row that names a HOSTILE unit is a
    // self-buff pressed with an enemy targeted (Survival of the Fittest's
    // SUCCESS names the hunter's target) — its copy is the owner's; read as
    // "no holder", the refresh rule below never fired and a refreshed press
    // printed `expired, estimated` (8a820ea3 0:32)
    // …and a self-only wall's press stays on its caster whoever the row
    // names, unless the log shows its copy on the ally (`allyCopyOn`): an
    // Obsidian Scales cast row naming a teammate without Lifecinders put
    // nothing there (4-3-31 0:07 → 0:19 `expired, estimated` while the
    // evoker's own copy, refreshed by the next press, ran to 0:28)
    const holderOf = (c: (typeof cd.casts)[number]): string | undefined =>
      c.targetName === undefined ||
      enemies.some((e) => e.name === c.targetName) ||
      (rendersOnCaster(cd.spellId) && !c.allyCopyOn)
        ? (owner?.id ?? ownerId)
        : friends.find((f) => f.name === c.targetName)?.id;
    for (let i = 0; i < cd.casts.length; i++) {
      const cast = cd.casts[i]!;
      const castMs = matchStartMs + cast.timeSeconds * 1000;
      // this press's own length: a per-event extension (Spiritwalker's
      // Momentum) grows with the casts after it (codex 20-F16-13 #1: the
      // owner's expiry read 15 s, the aura builder 19 s)
      const duration =
        buffFullDurationForCaster(runAuraId, owner, castMs) ??
        buffFullDurationForCaster(cd.spellId, owner, castMs) ??
        baseDuration;
      if (castMs >= roundEnd) break;

      let expiresAtSeconds: number;
      let isEstimated: boolean;

      // M-b: only accept the chronologically-next removal as this cast's real expiry when it
      // falls within duration + tolerance of the cast. Otherwise it likely belongs to a later
      // cast (this cast's own removal is missing from the log) — fall back to estimated and
      // leave the removal unused so it remains available for that later cast.
      // GH #34 ① (2026-08-29): a removal is this cast's as long as it lands
      // before the NEXT cast of the same spell — a removal later than
      // duration + tolerance is not "someone else's", it is the buff lasting
      // longer than the hand table said (Avenging Wrath 20 → 24/27/30 s by
      // talent, Time Dilation 8 → 10.4 s: 662/697 Time Dilations rendered
      // "expired, estimated" with the removal sitting right there in the log).
      // The LAST cast has no later cast that could own the removal, so any
      // later removal is its own (Avenging Wrath is cast once per round and
      // runs 24–30 s on a 20 s table entry: 61/90 stayed "estimated" with the
      // last-cast fence at duration + tolerance).
      const nextCastMs =
        i + 1 < cd.casts.length
          ? matchStartMs + cd.casts[i + 1]!.timeSeconds * 1000
          : Number.POSITIVE_INFINITY;
      const windowEndMs = Math.max(
        nextCastMs,
        castMs + (duration + BUFF_EXPIRY_PAIRING_TOLERANCE_S) * 1000,
      );
      // WO6 #3 (n45, dfcccbf2): a buff one press put on several friendlies
      // ends with the copy on the unit it was pressed on — the target the
      // cast names (Power Infusion on a teammate: theirs, not the priest's
      // talent copy), or the owner for a press with no friendly target
      // (Mass Invisibility: the mage's own, not the first teammate's copy to
      // go). That unit's first copy to end inside this press's window wins;
      // with none, the first removal stays this press's end.
      const holderId = holderOf(cast);
      // agy 40-FT-99: a removal on a unit at or after a LATER press on that
      // same unit is that press's (a refresh with no REMOVED between: the
      // copy that ends is the refreshed one) — neither the target search
      // nor the fallback below takes it (GH #34's own rule, "a removal is
      // this cast's as long as it lands before the next cast", per unit)
      const claimedByLater = (r: (typeof removals)[number]) => {
        for (let k = i + 1; k < cd.casts.length; k++) {
          const kMs = matchStartMs + cd.casts[k]!.timeSeconds * 1000;
          if (kMs > r.ms) return false;
          if (holderOf(cd.casts[k]!) === r.unitId) return true;
        }
        return false;
      };
      // A press pressed again on the same unit while its copy was still up
      // (no removal of that copy in between, inside its length) was
      // refreshed: its buff did not fade — the refreshing press's line
      // says when it did (Ice Barrier at 0:43 and 0:49, gone at 1:07: no
      // "expired, estimated" for the 0:43 press)
      const nextOnHolder =
        holderId === undefined
          ? undefined
          : cd.casts.slice(i + 1).find((c) => holderOf(c) === holderId);
      const nextOnHolderMs =
        nextOnHolder === undefined
          ? undefined
          : matchStartMs + nextOnHolder.timeSeconds * 1000;
      // (agy 40-FT-100: only a press inside the round — one after the round's
      // end refreshes nothing the round shows, and its own reading breaks
      // off there)
      // A removal the log lost reads the same as a refresh (a re-APPLIED
      // with no REMOVED is the same application everywhere else): no line
      // rather than an estimate at the press's own length.
      // T488 (GH #225 §E 10; bfa9e37e 0:39): …or the next press on that
      // unit REFRESHED the copy, whatever length the table gives it. A
      // REFRESH row is the log saying the aura was still up — a lapsed one
      // comes back as APPLIED (Recklessness up 0:15.7, refreshed by the
      // press at 0:52.5, off at 1:24.8: the 18 s entry printed `expired,
      // estimated` at 0:39 inside the run).
      const refreshedByNext =
        nextOnHolderMs !== undefined &&
        holderId !== undefined &&
        pressRefreshedCopy(
          friends.find((f) => f.id === holderId)?.auraEvents ?? [],
          endAuraId,
          ownerId,
          castMs,
          nextOnHolderMs,
        );
      if (
        nextOnHolderMs !== undefined &&
        nextOnHolderMs < roundEnd &&
        (nextOnHolderMs < castMs + duration * 1000 || refreshedByNext) &&
        !removals.some(
          (r) =>
            r.unitId === holderId && r.ms >= castMs && r.ms < nextOnHolderMs,
        )
      )
        continue;
      let pick = -1;
      let firstOpen = -1;
      for (let j = 0; j < removals.length; j++) {
        const r = removals[j]!;
        if (used[j] || r.ms < castMs) continue;
        if (r.ms >= windowEndMs) break;
        if (claimedByLater(r)) continue;
        if (firstOpen < 0) firstOpen = j;
        if (r.unitId === holderId) {
          pick = j;
          break;
        }
      }
      if (pick < 0) pick = firstOpen;
      const withinWindow = pick >= 0;

      let removedFromId: string | undefined;
      if (withinWindow) {
        expiresAtSeconds = (removalTimestampsMs[pick]! - matchStartMs) / 1000;
        isEstimated = false;
        removedFromId = removals[pick]!.unitId;
        used[pick] = true;
      } else {
        // fact4 D1 (190bbc57 2:41): a press whose own row MISSED (IMMUNE —
        // Time Stop) and whose aura never went up put no buff anywhere —
        // no fade to estimate. Asked of the log: the press's own IMMUNE row
        // (`pressImmuneMissRows`, the one "was this press refused" reading)
        // and no application of its aura by the owner from the press to its
        // length.
        const sameSpellCastMs = cd.casts.map(
          (c) => matchStartMs + c.timeSeconds * 1000,
        );
        // the press's own cast row: its target, for a follow-up impact
        // row's IMMUNE (`pressFollowUpCastRows`)
        const pressDest = (owner?.spellCastEvents ?? []).find(
          (e) =>
            e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            e.spellId === cd.spellId &&
            Math.abs(e.timestamp - castMs) <= 100,
        )?.destUnitId;
        const missed =
          pressImmuneMissRows(
            owner?.missesOut,
            cd.spellId,
            sameSpellCastMs,
            castMs,
            owner && pressDest
              ? { casts: owner.spellCastEvents ?? [], destUnitId: pressDest }
              : undefined,
            owner
              ? [...(owner.damageOut ?? []), ...(owner.healOut ?? [])]
              : undefined,
          ).length > 0;
        const applied = friends.some((f) =>
          f.auraEvents.some(
            (a) =>
              ownAuraIds.has(a.spellId) &&
              isOwnBuffRow(a) &&
              a.srcUnitId === ownerId &&
              ((a.logLine.event as LogEvent) === LogEvent.SPELL_AURA_APPLIED ||
                (a.logLine.event as LogEvent) ===
                  LogEvent.SPELL_AURA_REFRESH) &&
              (a.logLine.timestamp as number) >=
                castMs - AURA_BEFORE_CAST_MAX_S * 1000 &&
              (a.logLine.timestamp as number) <= castMs + duration * 1000,
          ),
        );
        if (missed && !applied) continue;
        // T142 (round-14 D27): the press's copy went up on its holder and
        // the log shows no REMOVED of it there, and no later press on that
        // holder, up to the round's end — it was up when the round ended,
        // whatever the table says its length is (bd6d44c1: Recklessness up
        // at 4:24.9 on an 18 s table entry, the round over at 4:47.9 with
        // no REMOVED; every other run of it that round lasted 24 s or
        // more). The log's rows, not the estimate.
        const endHolderId = holderId ?? owner?.id ?? ownerId;
        const upOnHolder = friends.some(
          (f) =>
            f.id === endHolderId &&
            f.auraEvents.some(
              (a) =>
                a.spellId === endAuraId &&
                isOwnBuffRow(a) &&
                a.srcUnitId === ownerId &&
                ((a.logLine.event as LogEvent) ===
                  LogEvent.SPELL_AURA_APPLIED ||
                  (a.logLine.event as LogEvent) ===
                    LogEvent.SPELL_AURA_REFRESH) &&
                (a.logLine.timestamp as number) >=
                  castMs - AURA_BEFORE_CAST_MAX_S * 1000 &&
                (a.logLine.timestamp as number) <= castMs + duration * 1000,
            ),
        );
        if (
          Number.isFinite(roundEnd) &&
          upOnHolder &&
          !(nextOnHolderMs !== undefined && nextOnHolderMs < roundEnd) &&
          !removals.some(
            (r) =>
              r.unitId === endHolderId && r.ms >= castMs && r.ms < roundEnd,
          )
        ) {
          result.push({
            spellId: cd.spellId,
            spellName: cd.spellName,
            castAtSeconds: cast.timeSeconds,
            expiresAtSeconds: (roundEnd - matchStartMs) / 1000,
            isEstimated: false,
            cause: "round_end",
          });
          continue;
        }
        expiresAtSeconds = cast.timeSeconds + duration;
        isEstimated = true;
      }

      // B129: classify the fade cause. An estimated expiry (no removal event) is assumed to have run
      // its full duration. A confirmed removal more than a tick before the natural end means the buff
      // was ended early (absorb consumed, dispelled, or cancelled) rather than expiring.
      const naturalEndSeconds = cast.timeSeconds + duration;
      // GH #34 ① (2026-08-29): a channel's aura ends with the channel, whose
      // length is haste-dependent — "ended early (absorbed, dispelled, or
      // cancelled)" fired on 190/190 Divine Hymns against a hand-typed 8 s.
      // Channels are never dispelled; whether one was interrupted is stated on
      // the [YOU] line from kick/CC evidence (matchTimeline), so here they
      // always read "expired".
      // F16 retest (2026-10-21): the slack is never more than half the
      // buff's own length — Vanish 11327 lasts 1.5 s, so a 1.5 s slack put
      // the "early" line at the press itself and a Vanish broken by its own
      // Cheap Shot 0.39 s in read "(expired)" (19c03171 0:38 / 0:59)
      const earlyToleranceS = Math.min(
        BUFF_FADE_EARLY_TOLERANCE_S,
        duration / 2,
      );
      let cause: ICDExpiryEvent["cause"] =
        !runsWithHaste(cd.spellId) &&
        !ENDS_WITH_ITS_CHARGE_IDS.has(cd.spellId) &&
        !isEstimated &&
        expiresAtSeconds < naturalEndSeconds - earlyToleranceS
          ? "ended_early"
          : "expired";
      // fact4 D23 (3ec01728 r0 2:26): Alter Time's return press takes the
      // aura in its own ms — 9 s of 10 is inside the early tolerance, and
      // the line read "(expired)" for a buff the mage ended
      let endedByOwnPress: string | undefined;
      if (
        !isEstimated &&
        cd.spellId === ALTER_TIME_CAST_ID &&
        (owner?.spellCastEvents ?? []).some(
          (c) =>
            c.spellId === ALTER_TIME_RETURN_ID &&
            (c.logLine.event as LogEvent) === LogEvent.SPELL_CAST_SUCCESS &&
            Math.abs(
              (c.logLine.timestamp as number) -
                (matchStartMs + expiresAtSeconds * 1000),
            ) <= AURA_REBROADCAST_GAP_MS,
        )
      ) {
        cause = "ended_early";
        endedByOwnPress = "Alter Time return";
      }
      // fact4 D44 (63d13f66 r0 2:58): a channel that ran under
      // `CHANNEL_STOPPED_MAX_SHARE` of its official length — kick audit's
      // "the channel stopped" bound, far below any hasted natural end —
      // ended early; above it the haste-dependent length keeps "expired"
      // (GH #34 ①)
      let channelStoppedAfterS: number | undefined;
      // fact8 D35 (a07baece 2:08): the holder's own action in the removal's
      // millisecond took the buff — a Vanish broken by its Cheap Shot 0.98 s
      // into 1.5 s sits inside the tolerance above and read "(expired)". The
      // log says what ended it; only a removal well before the natural end
      // reads so, a buff running out beside a cast is not one.
      if (
        !isEstimated &&
        cause === "expired" &&
        !runsWithHaste(cd.spellId) &&
        !ENDS_WITH_ITS_CHARGE_IDS.has(cd.spellId) &&
        expiresAtSeconds < naturalEndSeconds - OWN_ACTION_MIN_EARLY_S &&
        (owner?.spellCastEvents ?? []).some(
          (c) =>
            (c.logLine.event as LogEvent) === LogEvent.SPELL_CAST_SUCCESS &&
            c.spellId !== cd.spellId &&
            Math.abs(
              (c.logLine.timestamp as number) -
                (matchStartMs + expiresAtSeconds * 1000),
            ) <= OWN_ACTION_TOOK_BUFF_MS,
        )
      )
        cause = "ended_early";
      if (
        !isEstimated &&
        runsWithHaste(cd.spellId) &&
        expiresAtSeconds - cast.timeSeconds <
          duration * CHANNEL_STOPPED_MAX_SHARE
      ) {
        cause = "ended_early";
        channelStoppedAfterS = expiresAtSeconds - cast.timeSeconds;
      }
      // GH #173.3 (pipeline T19): a channel the press line reads
      // "interrupted" — the kick / control evidence of `channelWasInterrupted`
      // on the same channel end (`channelEndSeconds`) — stopped, whatever
      // share of its haste-dependent length it ran. 605: a Dark Harvest
      // kicked at 1.6 s of ~2 s read `(interrupted at 1.6s, ended 0:23)` on
      // its press and `Dark Harvest (expired)` here (18 lines). An aura that
      // outlives the channel (`channelAuraTail`) ends on its own terms.
      if (
        !isEstimated &&
        cause === "expired" &&
        // T103: every channel `runsWithHaste` now lets run past the share
        // cut (Convoke kicked at 2.4 s of 4: codex 85-tk-L-T103-1 #1)
        isChannelledPress(cd.spellId) &&
        ownerCC &&
        owner?.id !== undefined
      ) {
        const channelEndS = channelEndSeconds(
          {
            ...owner,
            id: owner.id,
            damageOut: owner.damageOut ?? [],
            healOut: owner.healOut ?? [],
          },
          cd.spellId,
          cast.timeSeconds,
          expiresAtSeconds,
          matchStartMs,
          cd.spellName,
        );
        if (
          channelAuraTail(cd.spellId, channelEndS, expiresAtSeconds) === "" &&
          channelWasInterrupted(ownerCC, cast.timeSeconds, channelEndS)
        ) {
          cause = "ended_early";
          channelStoppedAfterS = channelEndS - cast.timeSeconds;
        }
      }
      // F-B1 (triage death-kill): removed from the owner and the owner died
      // within DEATH_CASCADE_MS after — the death stripped it, unless that
      // removal is the buff's own natural end (`removedByDeath`). Checked
      // before the shapeshift reading.
      const removedMsForDeath = matchStartMs + expiresAtSeconds * 1000;
      const naturalEndMs = matchStartMs + naturalEndSeconds * 1000;
      if (
        !isEstimated &&
        removedFromId !== undefined &&
        removedFromId === (owner?.id ?? ownerId) &&
        removedInDeathTeardown(ownerTeardowns, removedMsForDeath, naturalEndMs)
      )
        cause = "death";
      // Only a form-bound buff on the owner: the removal must be in the
      // owner's own aura events (dest = owner) and the spell one that cannot
      // outlive the form (FORM_BOUND_BUFF_IDS); then a form removal within
      // FORM_SHIFT_PAIR_MS explains it.
      // F16 retest (2026-10-21): a form shift is read off the log, so it
      // needs no early-end slack — only a removal before the buff's end
      // (4b2e238d 1:43: Frenzied Regeneration removed 0.68 s early, 10 ms
      // after Bear Form came off, read "(expired)")
      if (
        (cause === "ended_early" ||
          (cause === "expired" &&
            !isEstimated &&
            expiresAtSeconds <
              naturalEndSeconds - FORM_SHIFT_PAIR_MS / 1000)) &&
        FORM_BOUND_BUFF_IDS.has(cd.spellId)
      ) {
        const removedMs = matchStartMs + expiresAtSeconds * 1000;
        const onOwner = (owner?.auraEvents ?? []).some(
          (a) =>
            a.spellId === cd.spellId &&
            (a.logLine.event as LogEvent) === LogEvent.SPELL_AURA_REMOVED &&
            (a.logLine.timestamp as number) === removedMs,
        );
        if (
          onOwner &&
          formRemovalsMs.some(
            (t) => Math.abs(t - removedMs) <= FORM_SHIFT_PAIR_MS,
          )
        )
          cause = "form_shift";
      }

      // FT-T08 step 3: what the log itself says ended it, read off the
      // holder's own lines. A dispel is a dispel even when the removal fell
      // inside the expiry tolerance (a Greater Purge at 3.2 s of a 4 s Ice
      // Barrier read "(expired)").
      const holder =
        removedFromId === undefined
          ? undefined
          : friends.find((f) => f.id === removedFromId);
      let endedBy: ICDExpiryEvent["endedBy"];
      let lostOn: ICDExpiryEvent["lostOn"];
      let absorb: ICDExpiryEvent["absorb"];
      let brokenBy: ICDExpiryEvent["brokenBy"];
      let dispelUnclear = false;
      if (!isEstimated && holder) {
        const span = {
          // this press's application: from the press (its aura can be
          // logged a few ms before the cast line) …
          fromMs: Math.round(castMs - AURA_BEFORE_CAST_MAX_S * 1000),
          // … back to the REMOVED line's own millisecond
          removedMs: Math.round(matchStartMs + expiresAtSeconds * 1000),
          naturalEndMs,
        };
        // the absorb lines name the cast id as the shield; a dispel line
        // would name the aura that came off
        // T488 (ec3ec11e 5:36): with the end read off a companion aura
        // (Touch of Karma's 125174), the hit that used the shield up can be
        // logged one ms after that aura's REMOVED — the same event
        // (`sameEvent` below reads it as the cause; the total must hold it)
        const ofCast = auraEndFromLog(
          holder,
          cd.spellId,
          endAuraId === cd.spellId
            ? span
            : {
                ...span,
                absorbThroughMs: span.removedMs + AURA_REBROADCAST_GAP_MS,
              },
          ownerId,
        );
        const end =
          endAuraId === cd.spellId
            ? ofCast
            : {
                ...auraEndFromLog(holder, endAuraId, span, ownerId),
                absorb: ofCast.absorb,
              };
        absorb = end.absorb;
        dispelUnclear = end.takeUnclear === true;
        // F02a: Touch of Karma's absorb aura that left before its time. Its
        // lines carry no amount, so "used up" is read off the hit: an absorb
        // line naming Karma on the monk in the REMOVED's own ms (one event's
        // lines can straddle a ms boundary — `AURA_REBROADCAST_GAP_MS`).
        // Otherwise the Karma debuff coming off the enemy it was cast on in
        // that ms — the shield goes with it; whether that enemy died there
        // is in the log too.
        if (
          endAuraId !== cd.spellId &&
          cause === "ended_early" &&
          !end.takenBy
        ) {
          const sameEvent = (ms: number) =>
            Math.abs(ms - span.removedMs) <= AURA_REBROADCAST_GAP_MS;
          const emptiedByHit = (holder.absorbsIn ?? []).some(
            (x) =>
              x.spellId === cd.spellId &&
              x.srcUnitId === ownerId &&
              sameEvent(x.logLine.timestamp),
          );
          const target = emptiedByHit
            ? undefined
            : enemies.find((e) =>
                e.auraEvents.some(
                  (a) =>
                    a.spellId === cd.spellId &&
                    a.srcUnitId === ownerId &&
                    (a.logLine.event as LogEvent) ===
                      LogEvent.SPELL_AURA_REMOVED &&
                    sameEvent(a.logLine.timestamp as number),
                ),
              );
          if (emptiedByHit && absorb) {
            cause = "absorbed";
          } else if (target) {
            const died = removedInDeathTeardown(
              deathTeardownWindowsMs(target),
              span.removedMs,
              naturalEndMs,
            );
            cause = died ? "target_death" : "target_debuff_off";
            if (!died) lostOn = { unitId: target.id, unitName: target.name };
          }
        }
        // The dispel line names this aura; a death right after it is a
        // cascade read from timing. The line wins (codex review of step 3a).
        if (end.takenBy) {
          cause = end.takenBy.kind;
          endedBy = {
            unitId: end.takenBy.unitId,
            unitName: end.takenBy.unitName,
            spellName: end.takenBy.spellName,
          };
        } else if (cause !== "death") {
          if (holder.id !== (owner?.id ?? ownerId) && end.holderDied) {
            cause = "target_death";
          } else if (
            cause !== "form_shift" &&
            cause !== "target_death" &&
            cause !== "target_debuff_off" &&
            absorb?.left === 0
          ) {
            cause = "absorbed";
          }
        }
        // fact3 D55 (dff2c7a6 r0): a buff spent by its charges — a dose came
        // off it during this application and the last one took it
        // (Stormkeeper's two Lightning Bolts: REMOVED_DOSE at the first,
        // REMOVED 2 ms after the second) — was used up, not ended early
        // codex 21-R12-a #4: and the last one took it — the holder cast the
        // spell that spent a dose (its cast ≤ 100 ms before the dose came
        // off) again ≤ 100 ms before the removal; one dose spent, then the
        // buff cancelled, is no charges spent
        const castRowsBefore = (ms: number) =>
          (holder.spellCastEvents ?? []).filter(
            (c) =>
              (c.logLine.event as LogEvent) === LogEvent.SPELL_CAST_SUCCESS &&
              c.logLine.timestamp <= ms &&
              ms - c.logLine.timestamp <= CHARGE_CAST_MS,
          );
        const castsBefore = (ms: number) =>
          castRowsBefore(ms).map((c) => c.spellId);
        const doseRows = holder.auraEvents.filter(
          (a) =>
            a.spellId === endAuraId &&
            (a.logLine.event as LogEvent) ===
              LogEvent.SPELL_AURA_REMOVED_DOSE &&
            (a.logLine.timestamp as number) >= span.fromMs &&
            (a.logLine.timestamp as number) <= span.removedMs,
        );
        const spenders = new Set(
          doseRows.flatMap((a) => castsBefore(a.logLine.timestamp as number)),
        );
        // …or, by another spell that spends it, the LAST charge: the last
        // dose row left one (codex 20-F17-04 #4: Stormkeeper's Lightning
        // Bolt, then Chain Lightning took the last charge — read
        // `ended_early`)
        const lastDose = doseRows.at(-1);
        const onLastCharge =
          lastDose !== undefined &&
          doseStackCount(lastDose.logLine.parameters?.[12]) === 1;
        // fact13 D7 (26c4ac25 r0 0:13): a one-charge application logs no
        // dose row — Power Siphon's single stack went 7 ms after the
        // Demonbolt that spends it. Its spender is the spell that spent a
        // dose of the same aura elsewhere in the round (the 2:00 press's two
        // stacks: Demonbolt, then REMOVED_DOSE). Only a dose row with one
        // cast id in its window names a spender: a cast that merely
        // coincided (Blood Fury 50 ms before a Demonbolt) is no evidence
        // (codex 85-tk-L-T103-1 #2).
        const roundSpenders =
          doseRows.length > 0
            ? spenders
            : new Set(
                holder.auraEvents
                  .filter(
                    (a) =>
                      a.spellId === endAuraId &&
                      a.srcUnitId === ownerId &&
                      (a.logLine.event as LogEvent) ===
                        LogEvent.SPELL_AURA_REMOVED_DOSE,
                  )
                  .flatMap((a) => {
                    const ids = new Set(
                      castsBefore(a.logLine.timestamp as number).filter(
                        (id) => !!id,
                      ),
                    );
                    return ids.size === 1 ? [...ids] : [];
                  }),
              );
        const finalCasts = castsBefore(span.removedMs).filter((id) => !!id);
        if (
          cause === "ended_early" &&
          finalCasts.length > 0 &&
          (finalCasts.some((id) => roundSpenders.has(id)) ||
            (onLastCharge && spenders.size > 0))
        )
          cause = "charges_spent";
        // pipeline T192 (user ruling R121, 2026-11-25): the stealth a
        // Vanish leaves (11327) that came off right after its holder's
        // opener was ended by that press (`stealthOpenerAtRemoval`: a cast
        // at an enemy, after the stealth went up, that stealth does not
        // allow or that dealt its own damage). The line read `ended after
        // 0.4 of 1.5s — no dispel logged`; with no such press at the removal
        // it stays as it was.
        if (
          cause === "ended_early" &&
          !endedByOwnPress &&
          holder.id === ownerId
        ) {
          const opener = stealthOpenerAtRemoval(
            holder,
            endAuraId,
            cd.spellId,
            castMs,
            span.removedMs,
            new Set(friends.map((f) => f.id)),
          );
          if (opener)
            endedByOwnPress = getEnglishSpellName(
              opener.spellId!,
              opener.spellName ?? "",
            );
        }
        // WO6 #3 (n45): a BROKEN line ended it — enemy damage broke the
        // aura (Mass Invisibility broken by Refining Fire), which the log
        // names: the shared break reader of the CC lines
        if (cause === "ended_early" || cause === "expired") {
          const brk = auraBreakAtRemoval(
            holder,
            endAuraId,
            span.fromMs,
            span.removedMs,
            ownerId,
          );
          if (brk) {
            cause = "broken";
            brokenBy = {
              spellName: brk.spellName,
              ...(brk.byUnitId && brk.byName
                ? { unitId: brk.byUnitId, unitName: brk.byName }
                : {}),
            };
          }
        }
      }

      // F02b: the round ended on it. Nothing logged at or after the round's
      // end is the buff's own end — not the removal, not a dispel, not what
      // it absorbed by then.
      if (
        Math.round(matchStartMs + expiresAtSeconds * 1000) >= roundEnd &&
        cause !== "death" &&
        cause !== "target_death"
      ) {
        result.push({
          spellId: cd.spellId,
          spellName: cd.spellName,
          castAtSeconds: cast.timeSeconds,
          expiresAtSeconds: (roundEnd - matchStartMs) / 1000,
          isEstimated: false,
          cause: "round_end",
        });
        continue;
      }

      result.push({
        ...(endedBy ? { endedBy } : {}),
        ...(lostOn ? { lostOn } : {}),
        ...(brokenBy ? { brokenBy } : {}),
        ...(absorb ? { absorb } : {}),
        ...(dispelUnclear ? { dispelUnclear: true as const } : {}),
        ...(endedByOwnPress && cause === "ended_early"
          ? { endedByOwnPress }
          : {}),
        ...(channelStoppedAfterS !== undefined && cause === "ended_early"
          ? { channelStoppedAfterS }
          : {}),
        ...(cause === "ended_early" && !isEstimated
          ? {
              ranForS: expiresAtSeconds - cast.timeSeconds,
              fullS: duration,
            }
          : {}),
        spellId: cd.spellId,
        spellName: cd.spellName,
        castAtSeconds: cast.timeSeconds,
        expiresAtSeconds,
        isEstimated,
        cause,
      });
    }
  }

  return result;
}

/**
 * How long after a control lands the channel it cut is REMOVED. Measured on
 * the 605-file S2 sample, the four channelled cooldowns (Divine Hymn,
 * Tranquility, Emerald Communion, Ultimate Penitence; 1,219 channels;
 * fix-FT/t08-channel-end-605.txt): of the debuffs that landed on a
 * channelling caster, 43 landed at most 50 ms before the channel's end —
 * hard controls almost to a line (Hammer of Justice, Freezing Trap, Fear,
 * Polymorph …); between 51 and 250 ms before it there are still eight hard
 * controls (Blind, Incapacitating Roar, Polymorph, Silence, a Binding Shot
 * stun, Intimidating Shout, Psychic Scream, Sleep Walk); between 251 and
 * 500 ms none. The cut lags its control by up to a quarter second. (The 60
 * re-eval logs alone showed 1–19 ms for ten controls; the bound was not read
 * off them.) A kick's SPELL_INTERRUPT is logged after the channel's
 * REMOVED, in the same ms — 24 of 24.
 */
export const CHANNEL_CUT_BY_CC_MS = 250;

/**
 * Did something landing at `atMs` cut the channel that ran [startMs, endMs]?
 * It landed after the channel began and the channel ended at its landing.
 * One predicate for the `[YOU] [CD]` channel suffix (`channelWasInterrupted`)
 * and the `[YOU] [CAST]` `[channel cut by CC …]` note (healer gap-filler),
 * which decided the same fact with a 250 ms constant of its own.
 */
export function landingCutChannel(
  atMs: number,
  startMs: number,
  endMs: number,
): boolean {
  return (
    atMs > startMs &&
    // a kick's line follows the REMOVED it caused; the two can sit on either
    // side of a millisecond boundary
    atMs <= endMs + AURA_REBROADCAST_GAP_MS &&
    endMs - atMs <= CHANNEL_CUT_BY_CC_MS
  );
}

/** H13: true if a kick (interruptInstance) or a control-CC (ccInstance)
 * landed on the caster DURING the channel and the channel ended at its
 * landing (`landingCutChannel`). Used to confirm an early-ended channel was
 * actually interrupted, vs. a self-cancel/movement.
 *
 * FT-T08 step 5: a control already on the caster at the press, or one that
 * landed and left the channel running, cut nothing — Emerald Communion is
 * pressed while stunned, and 141470d0's two full 3.7 s channels read
 * "interrupted" for the Binding Shot / Intimidation they were cast under.
 * The same holds for a kick: one that hit the cast before the channel, or
 * the cast after it, used to count through a ±0.5 s window (agy review). */
export function channelWasInterrupted(
  ownerSummary:
    | Pick<IPlayerCCTrinketSummary, "ccInstances" | "interruptInstances">
    | undefined,
  startSeconds: number,
  endSeconds: number,
): boolean {
  if (!ownerSummary) return false;
  const startMs = Math.round(startSeconds * 1000);
  const endMs = Math.round(endSeconds * 1000);
  return [...ownerSummary.interruptInstances, ...ownerSummary.ccInstances].some(
    (x) => landingCutChannel(Math.round(x.atSeconds * 1000), startMs, endMs),
  );
}

/** Rendered timeline lines start with an `M:SS ` timestamp column (e.g. `0:13  [DMG SPIKE]   …`). */
const TIMESTAMPED_LINE_REGEX = /^(\d+):(\d{2})\s/;

/**
 * Merges pre-rendered, timestamped insert lines into rendered timeline lines by chronology.
 * Each insert goes before the first timestamped line whose time is strictly greater than
 * `atSeconds` (so at equal timestamps, existing timeline lines keep precedence); inserts
 * later than every timeline timestamp go right after the last timestamped line. Lines
 * without a leading timestamp (headers, blanks) are position anchors only — an insert is
 * never placed before the headers that precede the first timestamped line. Insert order is
 * stable for equal `atSeconds`.
 */
export function mergeTimestampedLines(
  timelineLines: string[],
  inserts: Array<{ atSeconds: number; line: string }>,
): string[] {
  if (inserts.length === 0) return [...timelineLines];

  const sortedInserts = inserts
    .map((insert, index) => ({ ...insert, index }))
    .sort((a, b) => a.atSeconds - b.atSeconds || a.index - b.index);

  const lineTimes = timelineLines.map((line) => {
    const m = TIMESTAMPED_LINE_REGEX.exec(line);
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
  });
  const lastTimestampedIndex = lineTimes.reduce(
    (last, t, i) => (t !== null ? i : last),
    -1,
  );

  const result: string[] = [];
  let nextInsert = 0;
  for (let i = 0; i < timelineLines.length; i++) {
    const t = lineTimes[i];
    if (t !== null) {
      while (
        nextInsert < sortedInserts.length &&
        sortedInserts[nextInsert].atSeconds < t
      ) {
        result.push(sortedInserts[nextInsert].line);
        nextInsert++;
      }
    }
    result.push(timelineLines[i]);
    if (i === lastTimestampedIndex) {
      while (nextInsert < sortedInserts.length) {
        result.push(sortedInserts[nextInsert].line);
        nextInsert++;
      }
    }
  }
  // No timestamped line at all — append the inserts at the end.
  while (nextInsert < sortedInserts.length) {
    result.push(sortedInserts[nextInsert].line);
    nextInsert++;
  }
  return result;
}

// ── Module-level constants shared across builders ──────────────────────────

/**
 * 压力窗口达到多少总伤害才算一次 `[DMG SPIKE]`。
 *
 * **实测出处**(S2 归档 2026/08 快照(18,134 文件)均匀子样 585 个 / 1,155 回合,2026-08-23):`computePressureWindows` 产出的 5,697 个窗口
 * (注意 population 本身已是「全队合计 top-5、同一目标的窗口互不重叠」—— 不是每个目标各 5 个;
 * 此前这行写的是「每个目标 top-5」,与代码不符,T12 ② / D4 2026-10-10 更正)
 * p10 341,518 · p25 590,816 · **中位 840,101** · p75 1,109,881 · p90 1,366,300 · max 2,382,051。
 * 现值 300,000 落在**第 8.3 分位**,即 91.7% 的窗口会被标记;每局约 4.8 行,
 * 只有 1% 的回合一行都没有。
 *
 * **为什么量出「偏低」也不动它**(用户 2026-08-23 裁定「保持原样」):这不是一个
 * 标签的阈值,它还有两个下游职责 ——
 *  1. `criticalWindows.ts` 里每个过门的窗口贡献 ±5s 进「关键窗口」集合,该集合决定
 *     `[STATE]` 是否逐秒密采、以及 HP 采样半径取 ±1.5s 还是 ±3s。**抬高阈值 = 压力
 *     时刻的 prompt 变粗糙**,而 2026-07-20 那次 50 场 eval 里 31+6 个缺陷的根因正是
 *     这套半径没对齐;
 *  2. 桌面端战报时间线底部的红色承压条用同一个门,有测试钉死「条数 == prompt 行数」。
 *
 * 抬高的代价实测:840,000(中位)→ 每局 2.6 行、17% 的回合归零;
 * 1,110,000(p75)→ 每局 1.2 行、**48% 的回合归零**。
 *
 * 「按 HP 掉幅而不是伤害总量」的替代口径也量过(同批 2,600 个窗口:掉幅中位 23pp,
 * ≥25pp 占 47.3%、≥35pp 占 34.8%),产出量与 840k 相当但保留的是完全不同的一批窗口。
 * 未采纳:按掉幅裁会丢掉「被治疗顶住的高伤害窗口」,而那正是治疗做对了的证据。
 */
export const DMG_SPIKE_THRESHOLD = 300_000;

/** The damage-spike windows a burst-target claim reads: the pressure windows
 * at or above `DMG_SPIKE_THRESHOLD` — the set the [DMG SPIKE] / [OFFENSIVE
 * WINDOW] headers render. Every `computeOwnerPositionEvents` caller (prompt,
 * menu, deep dive, report) passes this, so the melee STAYED_IN suppression
 * reads one burst target and a menu event cannot lose its POSITIONING line
 * (triage sync-burst F-L2, position X-L2). */
export function dmgSpikeWindowsOf(
  pressureWindows: ReadonlyArray<{
    fromSeconds: number;
    toSeconds: number;
    targetName: string;
    totalDamage: number;
  }>,
): Array<{ fromSeconds: number; toSeconds: number; targetName: string }> {
  return pressureWindows
    .filter((pw) => pw.totalDamage >= DMG_SPIKE_THRESHOLD)
    .map((pw) => ({
      fromSeconds: pw.fromSeconds,
      toSeconds: pw.toSeconds,
      targetName: pw.targetName,
    }));
}

/**
 * Spell IDs for healing-amplifier CDs where we measure throughput during the buff window
 * and append a [HEALING] line (per-5s HPS + overheal %). Restricted to pure healing amps.
 */
export const HEALING_AMPLIFIER_SPELL_IDS = new Set([
  "10060", // Power Infusion (15s)
  "114052", // Ascendance (15s)
  // Innervate (29166) was here until 2026-08-23 and did not belong: it is a
  // MANA cooldown, not a throughput one. Measured on 200 archive files — it
  // ticks mana back through SPELL_PERIODIC_ENERGIZE (258 hits) and the target's
  // mana climbs in 55 of 58 windows (0 fell, median +9.5pp), while casts inside
  // the window still cost mana 16% of the time, so it is a restore that
  // outpaces spending rather than "free casts". Scoring it as an amplifier
  // ranked its casts by `overhealPct*1000 - maxBucketHps` and fed the WORST one
  // to the model, i.e. it taught the model that low HPS during Innervate is a
  // mistake — when low HPS is exactly when you drink. Mana CDs get the [MANA]
  // line instead (see MANA_COOLDOWN_SPELL_IDS).
]);

/**
 * T121 (ruling R46 = A, 2026-11-15): a press gets the `[HEALING]` block only
 * when its id is a healing amplifier AND its presser is a healer spec — a
 * Shadow Priest's Power Infusion is a damage cooldown (fcee94ea r0 0:27: 76 %
 * of the block was the Vampiric Embrace pressed 0.25 s before it). The
 * `[YOU] [CD]` line itself is unchanged. One predicate for the emission
 * choice (`ownerCdSetup`), the block (`ownerCd`) and scan5/t121.
 */
export function pressGetsHealingBlock(
  spellId: string,
  presser: Pick<ICombatUnit, "spec">,
): boolean {
  return HEALING_AMPLIFIER_SPELL_IDS.has(spellId) && isHealerSpec(presser.spec);
}

/**
 * Cooldowns whose job is the healer's resource, not their throughput. These get
 * a `[MANA]` line — resource before → after across the buff — instead of the
 * HPS/overheal block a throughput amplifier gets.
 */
export const MANA_COOLDOWN_SPELL_IDS = new Set([
  "29166", // Innervate (8s) — Resto Druid, ticks mana back over the window
]);

/** CD cast within this many seconds of match start is considered "early" for healing-window suppression. */
export const HEALING_WINDOW_EARLY_CD_SECONDS = 10;

/**
 * 每桶 HPS 低于此值视为没有实质治疗活动。
 *
 * **实测出处**(S2 归档 2026/08 快照(18,134 文件)均匀子样 585 个 / 1,155 回合,2026-08-23):治疗者每 5s HPS 桶 n=70,648,
 * p10 3,136 · **中位 45,144** · p75 83,549 · p90 129,979 · max 571,292。
 * 现值 1,000 落在**第 6.9 分位** —— 它排掉的正是那 6.9% 的空桶,与「视为无活动」
 * 的意图一致,故不改值。
 */
export const HEALING_WINDOW_MIN_HPS = 1_000;

/** What follows `[HEALING]    ` on a block's line: the buckets of
 * `computeHealingInWindow` over the window and the overheal share — one
 * renderer for the line (`ownerCd.ts`) and the gates (scan5/t516). With
 * `roundOver` (user ruling R164: the round's end cut the window,
 * `ownerBuffWindow`) the last bucket reads to the round's end to the tenth
 * (to the ms where the tenth equals its start: review 85-tk-L3-T516-4 #5)
 * and is marked `(round over)`. */
export const HEALING_ROUND_OVER_MARK = " (round over)";

/**
 * User rulings R166 (T522) and R206 (T650): a last `[HEALING]` bucket
 * narrower than this on the rendering grid (its printed end minus its start)
 * folds into the bucket before it, whether the round's end cut the window
 * (`0–5s: 48.6k HPS | 5–5.003s: 0.0k HPS (round over)` prints
 * `0–5.003s: … (round over)`) or the buff's logged end fell just past a
 * bucket edge (`10–15s | 15–15.007s` prints `10–15.007s`). The one test for
 * the renderer (`renderHealingBlock`) and the gate (`checkHealingShortTail`).
 */
export const HEALING_TAIL_FOLD_S = 1;
export function isFoldedHealingTail(
  fromSeconds: number,
  printedEndSeconds: number,
): boolean {
  return printedEndSeconds - fromSeconds < HEALING_TAIL_FOLD_S;
}

export function renderHealingBlock(
  healStats: ReturnType<typeof computeHealingInWindow>,
  roundOver: boolean,
): string {
  if (!healStats || healStats.buckets.length === 0)
    return "No healing logged during this window";
  // to the tenth; to the ms when the tenth would print no width (`10–10s`)
  // or, on a folded bucket, the grid edge it absorbed (`0–5s` for 0–5.003)
  const cutEnd = (from: number, to: number, edge?: number) => {
    const tenth = Number(to.toFixed(1));
    return tenth === from || tenth === edge ? Number(to.toFixed(3)) : tenth;
  };
  // the last bucket's end as printed: cut by the round's end, or as is
  const printedEnd = (from: number, to: number, edge?: number) =>
    roundOver ? cutEnd(from, to, edge) : to;
  let buckets = healStats.buckets;
  let foldedEdge: number | undefined;
  if (buckets.length >= 2) {
    const tail = buckets[buckets.length - 1]!;
    if (
      isFoldedHealingTail(
        tail.fromSeconds,
        printedEnd(tail.fromSeconds, tail.toSeconds),
      )
    ) {
      const prev = buckets[buckets.length - 2]!;
      const prevS = prev.toSeconds - prev.fromSeconds;
      const tailS = tail.toSeconds - tail.fromSeconds;
      buckets = [
        ...buckets.slice(0, -2),
        {
          fromSeconds: prev.fromSeconds,
          toSeconds: tail.toSeconds,
          hps: (prev.hps * prevS + tail.hps * tailS) / (prevS + tailS),
        },
      ];
      foldedEdge = prev.toSeconds;
    }
  }
  const last = buckets.length - 1;
  return `${buckets
    .map((b, i) =>
      i === last
        ? `${b.fromSeconds}–${printedEnd(b.fromSeconds, b.toSeconds, foldedEdge)}s: ${(b.hps / 1000).toFixed(1)}k HPS${roundOver ? HEALING_ROUND_OVER_MARK : ""}`
        : `${b.fromSeconds}–${b.toSeconds}s: ${(b.hps / 1000).toFixed(1)}k HPS`,
    )
    .join(" | ")} | Overheal: ${healStats.overhealPct}%`;
}

/** Printed by formatTimeline only when a [HEALING] line carries the mark. */
export const HEALING_ROUND_OVER_LEGEND: readonly string[] = [
  "  `(round over)` on a [HEALING] block's last bucket = the round ended before the buff did: that bucket and the block stop at",
  "    the round's end (seconds after the press, rounded; its HPS is over the time to the round's end itself), and nothing",
  "    after it is counted.",
];

/** Bucket width of the [HEALING] block, in seconds. */
export const HEALING_BUCKET_S = 5;

/** FT-T15 M5: the [HEALING] block had no definition anywhere in the prompt
 * (893 lines on the 605 capture, 0 legends). Printed by formatTimeline only
 * when a block rendered. It states what `computeHealingInWindow` measures
 * (the owner's own `healOut`, effective amounts, over the buff's nominal
 * duration) and which presses get a block (`ownerCdSetup.ts`: the first
 * eligible one and the worst-scoring later one). */
export const HEALING_BLOCK_LEGEND: readonly string[] = [
  "  [HEALING] under one of your own throughput-cooldown presses = YOUR OWN healing over that buff's full duration from the",
  `    press, in ${HEALING_BUCKET_S} s buckets: \`a–bs\` = seconds after the press, HPS = your effective healing per second (overheal left`,
  "    out); `Overheal` = the share of your healing in the whole span that was overheal. When a last bucket would print",
  `    narrower than ${HEALING_TAIL_FOLD_S} s and another bucket comes before it, it is folded into that one, which then runs up to ${HEALING_TAIL_FOLD_S} s longer`,
  "    than the others. At most two presses of a spell get the block: the first, and of the later ones the one with the",
  "    most overheal and the lowest peak bucket — that spell's weakest later use, not a typical one. A press in the first",
  `    ${HEALING_WINDOW_EARLY_CD_SECONDS} s with every bucket under ${HEALING_WINDOW_MIN_HPS / 1000}k HPS gets none. A press without the block was not measured.`,
];

/** The clause a throughput-buff press on a teammate carries when the log
 * shows the same buff on the caster too — one string for the producer
 * (`ownerCd.ts`) and for the legend's "did it render" test. */
export const OWN_AURA_CLAUSE_PREFIX = " | also on you ";

/** Printed by formatTimeline only when a line carries the clause. */
export const OWN_AURA_CLAUSE_LEGEND: readonly string[] = [
  "  `| also on you for Ns` on one of your own throughput-cooldown lines = that press went to a teammate and the log shows",
  "    the same buff applied to you by it as well, on you for N s (`end not logged` = the log has no removal for it). A",
  "    healing block under such a line is your own healing with the buff on you too; a press on a teammate without the",
  "    clause = the log shows no such aura on you.",
];

/**
 * FT-T15 ④ (user ruling 2026-10-10): the caster's OWN aura from a buff they
 * pressed on someone else — Power Infusion with the twin talent logs one
 * cast and two SPELL_AURA_APPLIED, the teammate's and, 8 ms later, the
 * priest's (5677ba13 1:06). The [HEALING] block under such a press measures
 * the priest's own healing, and nothing in the prompt said the priest had
 * the buff (60 re-eval prompts: 8 of 8 `Power Infusion → teammate` blocks
 * had the owner's aura in the log).
 *
 * Read from the log only, never from the talent: an aura of `spellId` on
 * `caster`, cast by `caster`, applied within `SAVE_CAST_AURA_PAIR_S` of the
 * press (the cast ↔ aura pairing radius the external-save reader uses).
 * `seconds` = applied → that aura's first SPELL_AURA_REMOVED; null when the
 * log has none. Returns null when the log shows no such aura.
 */
export function casterOwnAuraOfPress(
  caster: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  pressMs: number,
): { seconds: number | null } | null {
  // one re-broadcast (REMOVED + APPLIED ≤ 1 ms apart) is one aura — work
  // order 2026-10-14d #9: its REMOVED would end "also on you for Ns" early
  const mine = dropAuraRebroadcasts(caster.auraEvents ?? []).filter(
    (a) => a.spellId === spellId && a.srcUnitId === caster.id,
  );
  let appliedMs: number | null = null;
  for (const a of mine) {
    if (a.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
    const gap = Math.abs(a.logLine.timestamp - pressMs);
    if (gap > SAVE_CAST_AURA_PAIR_S * 1000) continue;
    if (appliedMs === null || gap < Math.abs(appliedMs - pressMs))
      appliedMs = a.logLine.timestamp;
  }
  if (appliedMs === null) return null;
  const from = appliedMs;
  // its own REMOVED: before the next application of it — a lost REMOVED is
  // no end the next copy can lend (codex 60-POSTHOC-06a #2: "also on you for
  // 135.0s" off a later Power Infusion's removal); none → no length stated
  const nextApplied = mine.find(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      a.logLine.timestamp > from,
  )?.logLine.timestamp;
  const removedMs = mine
    .filter(
      (a) =>
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        a.logLine.timestamp >= from &&
        a.logLine.timestamp < (nextApplied ?? Infinity),
    )
    .reduce<number | null>(
      (lo, a) =>
        lo === null || a.logLine.timestamp < lo ? a.logLine.timestamp : lo,
      null,
    );
  return { seconds: removedMs === null ? null : (removedMs - from) / 1000 };
}

/** `casterOwnAuraOfPress` as the press line's clause; "" when the log shows
 * no such aura. */
export function casterOwnAuraClause(
  caster: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  pressMs: number,
): string {
  const own = casterOwnAuraOfPress(caster, spellId, pressMs);
  if (!own) return "";
  return own.seconds === null
    ? `${OWN_AURA_CLAUSE_PREFIX}(end not logged)`
    : `${OWN_AURA_CLAUSE_PREFIX}for ${own.seconds.toFixed(1)}s`;
}

/**
 * Computes healing throughput during a CD's active window.
 * Returns per-5s HPS buckets and overall overheal % from healOut events.
 * Returns null if no healing events fall within [fromMs, toMs].
 *
 * Bucket upper bounds are exclusive except for the last bucket (inclusive at toMs)
 * so every event in the window is counted exactly once.
 */
export function computeHealingInWindow(
  healOut: ICombatUnit["healOut"],
  fromMs: number,
  toMs: number,
): {
  buckets: Array<{ fromSeconds: number; toSeconds: number; hps: number }>;
  overhealPct: number;
} | null {
  const events = healOut.filter(
    (h) => h.logLine.timestamp >= fromMs && h.logLine.timestamp <= toMs,
  );
  if (events.length === 0) return null;

  const windowSeconds = (toMs - fromMs) / 1000;
  const BUCKET_SIZE = HEALING_BUCKET_S;
  const buckets: Array<{
    fromSeconds: number;
    toSeconds: number;
    hps: number;
  }> = [];

  for (
    let bucketStart = 0;
    bucketStart < windowSeconds;
    bucketStart += BUCKET_SIZE
  ) {
    const bucketEnd = Math.min(bucketStart + BUCKET_SIZE, windowSeconds);
    const isLastBucket = bucketEnd >= windowSeconds;
    const bucketFromMs = fromMs + bucketStart * 1000;
    const bucketToMs = fromMs + bucketEnd * 1000;
    const bucketDuration = bucketEnd - bucketStart;

    const bucketEffective = events
      .filter(
        (h) =>
          h.logLine.timestamp >= bucketFromMs &&
          (isLastBucket
            ? h.logLine.timestamp <= bucketToMs
            : h.logLine.timestamp < bucketToMs),
      )
      .reduce((sum, h) => sum + h.effectiveAmount, 0);

    buckets.push({
      fromSeconds: bucketStart,
      toSeconds: bucketEnd,
      hps: bucketEffective / bucketDuration,
    });
  }

  return { buckets, overhealPct: overhealPct(events) };
}

/**
 * "source — spell [school]" for one damage event: numeric player ids through
 * the two id maps, `[pet]` for pets/guardians and for any non-ASCII summon
 * name, English spell name. The ONE label behind `killed by:` on death blocks
 * and the `[UNIT DESTROYED]` final blow — two renderers of "who hit this unit
 * with what" must not drift.
 */
export function damageEventLabel(
  d: ICombatUnit["damageIn"][number],
  playerIdMap?: Map<string, number>,
  enemyIdMap?: Map<string, number>,
  summonOwners?: ReadonlyMap<string, string>,
): string {
  const p = damageEventParts(d, playerIdMap, enemyIdMap, summonOwners);
  return `${p.ability}${p.school ? ` [${p.school}]` : ""}`;
}

/**
 * The English name a damage row of `spellId` prints under — the spell part of
 * `damageEventParts`. A dispel backlash's damage that shares its debuff's
 * name takes `BACKLASH_DAMAGE_SUFFIX` (user ruling R126: Unstable
 * Affliction's 196364 prints "Unstable Affliction (dispel backlash)", its own
 * Top-sources entry, still in the total).
 */
export function damageSpellLabel(
  spellId: string,
  spellName: string | null | undefined,
): string {
  const name = getEnglishSpellName(spellId, spellName);
  return backlashSharesDebuffName(spellId, (id) =>
    id === spellId ? name : getEnglishSpellName(id, ""),
  )
    ? `${name}${BACKLASH_DAMAGE_SUFFIX}`
    : name;
}

/**
 * The parts of `damageEventLabel`: `ability` = "source — spell" (the source
 * label and the English spell name — who hit with WHAT), `school` = the
 * event's school name or null. `getTopDamageSourcesInWindow` sums by
 * `ability`: one ability's damage is logged under several spell ids, and
 * they do not all carry the same school (FT F22).
 */
export function damageEventParts(
  d: ICombatUnit["damageIn"][number],
  playerIdMap?: Map<string, number>,
  enemyIdMap?: Map<string, number>,
  summonOwners?: ReadonlyMap<string, string>,
): { ability: string; school: string | null } {
  // B24: pet/guardian units may have localized (non-ASCII) names from non-en-US clients;
  // replace with "[pet]" to keep attribution readable without localization noise.
  const srcType = getUnitType(d.srcUnitFlags);
  // A Mind-Controlled PLAYER logs with the PET type for as long as the charm
  // lasts (`isControlledPlayerFlags`): it is that player, not somebody's pet
  // (605-file slice: "[pet] — Rune of Unleashed Fire" for a charmed teammate).
  const charmed = isControlledPlayerFlags(d.srcUnitId, d.srcUnitFlags);
  // round-1 retest idx 39: a summon is one by its GUID's owner, whatever
  // type flag a row carries — a Death Knight's Lesser Ghouls logged 0xa28
  // (NPC) on 36 rows and 0x2148 (Guardian) on 12, and the NPC rows formed a
  // bucket of their own beside `4's guardian — Death Order`
  const ownedSummon =
    !charmed &&
    srcType !== CombatUnitType.Player &&
    !!d.srcUnitId &&
    !!summonOwners?.has(d.srcUnitId);
  const isPet =
    !charmed &&
    (srcType === CombatUnitType.Pet ||
      srcType === CombatUnitType.Guardian ||
      ownedSummon);
  const summonType =
    ownedSummon &&
    srcType !== CombatUnitType.Pet &&
    srcType !== CombatUnitType.Guardian
      ? CombatUnitType.Guardian
      : srcType;

  let srcName = "Unknown";
  if (!isPet && d.srcUnitName) {
    const cleanSrcName = d.srcUnitName.split("-")[0];
    const isSrcFriendly =
      getUnitReaction(d.srcUnitFlags) === CombatUnitReaction.Friendly;
    // The full name (name-realm) identifies the player whatever the event's
    // reaction flags say — a mind-controlled enemy logs as friendly, and the
    // flag-chosen roster then matched a same-named teammate by short name
    // (codex review of batch 12: enemy 4's Starsurge credited to friendly 1).
    const fullF = playerIdMap?.get(d.srcUnitName);
    const fullE = enemyIdMap?.get(d.srcUnitName);
    // D3 (user 2026-10-24): the roster label, `N(Spec)` (`rosterLabelOfId`)
    if (fullF !== undefined && fullE === undefined) {
      srcName = rosterLabelOfId(playerIdMap, fullF);
    } else if (fullE !== undefined && fullF === undefined) {
      srcName = rosterLabelOfId(enemyIdMap, fullE);
    } else if (isSrcFriendly && playerIdMap) {
      const id =
        playerIdMap.get(d.srcUnitName) ?? playerIdMap.get(cleanSrcName);
      srcName =
        id !== undefined ? rosterLabelOfId(playerIdMap, id) : cleanSrcName;
    } else if (!isSrcFriendly && enemyIdMap) {
      const id = enemyIdMap.get(d.srcUnitName) ?? enemyIdMap.get(cleanSrcName);
      srcName =
        id !== undefined ? rosterLabelOfId(enemyIdMap, id) : cleanSrcName;
    } else {
      srcName = cleanSrcName;
    }
    // A summon flagged NPC rather than Pet/Guardian (a Death Knight's
    // ghoul logs as 0xa28) slipped past the B24 relabel and printed its
    // client-locale name — 9 of the 309 prompts in the 2026-09-15 Opus
    // baseline (`次级食尸鬼 — Death Order`). Same last resort as
    // `actorLabel` / `rootSourceLabel`: not a player, not ASCII → [pet].
    if (
      !/^\d+(?:\([A-Za-z]+\))?$/.test(srcName) &&
      [...srcName].some((c) => c.charCodeAt(0) > 127)
    )
      srcName = "[pet]";
  } else if (isPet) {
    srcName = summonLabel(d, summonType, playerIdMap, enemyIdMap, summonOwners);
  }
  if (srcName === "[pet]" && !isPet && !charmed)
    srcName = summonLabel(d, summonType, playerIdMap, enemyIdMap, summonOwners);
  if (charmed) srcName = `${srcName} (mind-controlled)`;

  const baseSpellLabel = d.spellId
    ? damageSpellLabel(d.spellId, d.spellName)
    : (d.spellName ?? "melee");

  return {
    ability: `${srcName} — ${baseSpellLabel}`,
    school: getSpellSchoolName(hitSchoolId(d)),
  };
}

/** Between the schools of one `Top sources` entry whose damage came in more
 * than one (`Eviscerate [Physical + Shadow]`) — not the `/` of a single
 * multi-school hit. The legend line is printed when an entry carries it. */
export const TOP_SOURCE_SCHOOL_JOIN = " + ";
/** A `Top sources` / `Top damage in final Ns` entry with such a tag. */
export const TOP_SOURCE_MIXED_SCHOOL_RE =
  / — [^\n[\]]+ \[[A-Za-z/]+(?: \+ [A-Za-z/]+)+\] \(\d+k/;
/** A rendered `Top sources: …` / `Top damage in final Ns: …` line; group 1 is
 * the list. */
export const TOP_SOURCE_LIST_RE = /Top (?:sources|damage in final \d+s): (.+)$/;
const TOP_SOURCE_ENTRY_RE =
  /(.+?)(?: \[([^\]]+)\])? \((\d+)k(?:; \d+k of it absorbed)?\)(?:, |$)/y;
/**
 * The entries of such a list, read back as `getTopDamageSourcesInWindow`
 * writes them: `ability` = "source — spell", the schools of its tag, the
 * printed thousands. null when the text is not that format to its end. The
 * gate's reader (`checkTopSourcesOneEntryPerAbility`): no two entries of one
 * list may share an `ability`.
 */
export function parseTopSourceEntries(
  list: string,
): Array<{ ability: string; schools: string[]; k: number }> | null {
  const out: Array<{ ability: string; schools: string[]; k: number }> = [];
  const re = new RegExp(TOP_SOURCE_ENTRY_RE.source, "y");
  let at = 0;
  while (at < list.length) {
    re.lastIndex = at;
    const m = re.exec(list);
    if (!m) return null;
    out.push({
      ability: m[1]!,
      schools: m[2] ? m[2].split(TOP_SOURCE_SCHOOL_JOIN) : [],
      k: Number(m[3]),
    });
    at = re.lastIndex;
  }
  return out.length ? out : null;
}
export const TOP_SOURCE_MIXED_SCHOOL_LEGEND =
  "  `[A + B]` after an ability in a `Top sources` / `Top damage` list = its damage there came in both schools (largest first); the entry is their sum.";

/**
 * `buildSummonOwnerNames`' map: summon GUID → owner's full name, and beside
 * it each summon's kind word read with the unit's own evidence
 * (`summonKindOf(id, unit)`: its SPELL_SUMMON row). The damage rows
 * (`summonLabel`) get the map and not the unit, so the kind rides on it —
 * pipeline T218 (round-14 D36, 3c8cd2a3 r0 2:49): a Counterstrike Totem,
 * whose npc no table lists, read `4(EShaman)'s guardian — Counterstrike`
 * beside the same prompt's `'s totem` on its control lines.
 */
export class SummonOwnerNames extends Map<string, string> {
  readonly kinds = new Map<string, SummonKindWord>();
}

/** summon GUID → owner's full name, for every unit that carries an owner. */
export function buildSummonOwnerNames(
  allUnits: readonly ICombatUnit[],
): SummonOwnerNames {
  const byId = new Map(allUnits.map((u) => [u.id, u]));
  const out = new SummonOwnerNames();
  for (const u of allUnits) {
    if (!u.ownerId || u.ownerId === "0000000000000000") continue;
    const owner = byId.get(u.ownerId);
    if (owner && owner.id !== u.id) {
      out.set(u.id, owner.name);
      out.kinds.set(u.id, summonKindOf(u.id, u));
    }
  }
  return out;
}

/** "5's guardian" / "5's pet" — the summon named through its owner's roster
 * id (reliability round 3, f4da: a Grimoire Imp Lord's Greater Felbolt as a
 * bare "[pet]" was credited to the Felguard, the one pet the prompt named).
 * "[pet]" when the owner cannot be resolved. */
function summonLabel(
  d: ICombatUnit["damageIn"][number],
  srcType: CombatUnitType,
  playerIdMap?: Map<string, number>,
  enemyIdMap?: Map<string, number>,
  summonOwners?: ReadonlyMap<string, string>,
): string {
  const ownerName = d.srcUnitId ? summonOwners?.get(d.srcUnitId) : undefined;
  if (!ownerName) return "[pet]";
  // the full name in either roster first; a short name only when exactly one
  // roster has it (codex review 2026-09-26: an enemy "Alex-Enemy-US" and a
  // friendly "Alex-Friendly-US" both map "Alex" — the friendly-first short
  // lookup labelled the enemy's Imp "1's guardian")
  const short = ownerName.split("-")[0];
  // a name without a realm IS a short name — never the unambiguous full key
  // (agy re-review: a short owner name hit the friendly roster first)
  const full = ownerName.includes("-")
    ? (playerIdMap?.get(ownerName) ?? enemyIdMap?.get(ownerName))
    : undefined;
  const fs = playerIdMap?.get(short);
  const es = enemyIdMap?.get(short);
  const id =
    full ??
    (fs !== undefined && es === undefined
      ? fs
      : es !== undefined && fs === undefined
        ? es
        : undefined);
  if (id === undefined) return "[pet]";
  const map =
    full !== undefined
      ? playerIdMap?.get(ownerName) !== undefined
        ? playerIdMap
        : enemyIdMap
      : fs !== undefined
        ? playerIdMap
        : enemyIdMap;
  // the kind read with the unit's own summon row when the map carries it
  // (T218); a bare map (a document without units) keeps the GUID reading
  const kind =
    (summonOwners instanceof SummonOwnerNames
      ? summonOwners.kinds.get(d.srcUnitId)
      : undefined) ??
    summonKindOf(d.srcUnitId || undefined, undefined, srcType);
  return `${rosterLabelOfId(map, id)}'s ${kind}`;
}

/** `summonKindWord` with both kinds of evidence the timeline has: the unit's
 * own SPELL_SUMMON line and its npc's listed name (a Static Field Totem is
 * in the log with no summon line of its own). The one call every `X's
 * <kind>` label on the timeline goes through. The damage rows (`summonLabel`)
 * have the source's GUID but not its unit: they read the kind
 * `buildSummonOwnerNames` took with the unit (`SummonOwnerNames.kinds`,
 * T218 — an unlisted totem that deals damage read `guardian`). */
export function summonKindOf(
  sourceId: string | undefined,
  unit?: Pick<ICombatUnit, "actionIn"> &
    Partial<Pick<ICombatUnit, "name" | "type">>,
  srcType?: CombatUnitType,
): SummonKindWord {
  return summonKindWord(sourceId, {
    unit,
    srcType,
    npcName:
      CRITICAL_NON_PLAYER_NPC_NAMES[getNpcIdFromGuid(sourceId ?? "") ?? ""],
  });
}

/**
 * F15 / fact1215 R2 (2026-10-16): the actor a dispel line names — the
 * player's roster label, or `<label>'s <kind>` when a summon cast it
 * (`isPetDispel`; `summonKindOf`, the [KICK] lines' word: a Felhunter is
 * `pet`, Poison Cleansing Totem `totem`, an Arcane Phoenix `guardian`). The
 * [PURGE] / [ENEMY PURGE] / [ENEMY CLEANSE] / [MINOR DISPELS] lines named the
 * warlock for his Felhunter's Devour Magic (06356dd9, 0f894aee, 364e3201,
 * 519781fd, 62fdbf2e, 8cd58545). The line groups key on this label, so a
 * summon's and its owner's removals in one second stay apart.
 */
export function dispelActorLabel(
  e: { sourceName: string; isPetDispel: boolean; summonUnitId?: string },
  labelOf: (name: string) => string,
  allUnits: readonly ICombatUnit[],
): string {
  const label = labelOf(e.sourceName);
  if (!e.isPetDispel) return label;
  const src = allUnits.find((u) => u.id === e.summonUnitId);
  return `${label}'s ${summonKindOf(e.summonUnitId, src)}`;
}

/**
 * Damage events on `unit` from the side opposing `unitSide` — "did the other
 * team hit it". Counts events, and distinct source units. Says nothing about
 * how long the unit lived: 12.x logs carry no despawn event, so an unkilled
 * summon's end is unknown and no duration is claimed.
 */
export function opposingHitsOnUnit(
  unit: ICombatUnit,
  unitSide: CombatUnitReaction,
  /** the round's roster sides — while the recorder is charmed the log flips
   * every reaction flag, and the flag test counted the wrong team's hits
   * (`killed by:` beside it has read `isSameSideSource` since triage
   * death-kill F-T1) */
  sides?: RosterSides,
): {
  hits: number;
  hitters: string[];
  firstHit?: ICombatUnit["damageIn"][number];
} {
  const victim = { id: unit.id, reaction: unitSide };
  const mine = unit.damageIn.filter((row) => {
    if (row.srcUnitId === unit.id) return false;
    // a tick of an aura applied under a charm: that application's flags
    // (`attributedSrcFlags`, ruling B12)
    const d = {
      ...row,
      srcUnitFlags: attributedSrcFlags(unit, {
        spellId: row.spellId,
        srcUnitId: row.srcUnitId,
        srcUnitFlags: row.srcUnitFlags,
        atMs: row.logLine?.timestamp ?? row.timestamp,
        line: row.logLine?.lineIndex,
        periodic: row.logLine?.event === LogEvent.SPELL_PERIODIC_DAMAGE,
      }),
    };
    const side =
      (d.srcUnitId ? sides?.get(d.srcUnitId) : undefined) ??
      getUnitReaction(d.srcUnitFlags);
    return (
      (side === CombatUnitReaction.Friendly ||
        side === CombatUnitReaction.Hostile) &&
      !isSameSideSource(
        victim,
        d.srcUnitId,
        d.srcUnitFlags,
        sides,
        d.destUnitFlags,
      )
    );
  });
  return {
    hits: mine.length,
    hitters: [...new Set(mine.map((d) => d.srcUnitId))],
    firstHit: mine[0],
  };
}

// `playerKillingBlow` lives in utils/killingBlow.ts (one predicate with the
// death block's execute line); re-exported for this module's importers.
export { playerKillingBlow };

// `summonedAtMs`, `INonPlayerUnitKill` and `nonPlayerUnitKill` live in
// utils/summonLife.ts since fact2 R6 (ccTrinketAnalysis reads them and
// cannot import this module); re-exported for this module's importers.
export { nonPlayerUnitKill, summonedAtMs };
export type { INonPlayerUnitKill };

/**
 * How long a non-player unit stood before the blow that killed it: its own
 * SPELL_SUMMON to the kill, in seconds to one decimal; `null` when either end
 * is unknown. GH #86, user wording rule 2026-09-22: say how long it stood and
 * when it was killed — never an "expected" or "full" lifetime, which the log
 * cannot observe (no despawn event on 12.x).
 */
export function summonLifetimeAtKillS(
  unit: ICombatUnit,
  kill: INonPlayerUnitKill,
): number | null {
  const summonMs = summonedAtMs(unit);
  if (summonMs === null || kill.timestamp < summonMs) return null;
  return Math.round(((kill.timestamp - summonMs) / 1000) * 10) / 10;
}

/**
 * Extracts the top-N damage sources that hit `unit` within the `windowMs` window
 * ending at `deathMs`. Returns an array of formatted "source — spell (Xk)" strings.
 *
 * One entry per ABILITY of a source — the source label and the English spell
 * name (FT F22). The entries were keyed on the whole label, school tag
 * included, so an ability the log writes under several spell ids was split
 * wherever those ids did not carry the same tag: Eviscerate 196819
 * (Physical) and its Shadowed Finishers half 328082 (Shadow) — 1b930c17
 * `4 — Eviscerate [Physical] (85k), …, 4 — Eviscerate [Shadow] (69k)` —
 * and The Hunt's impact 370966, absorbed whole (an absorb row carries no
 * school here), beside its DoT 370969 — f94a7604 `4 — The Hunt (116k; 116k
 * of it absorbed), 4 — The Hunt [Chaos] (108k)`. 312 of 20,847 such lists on
 * the 605-file capture named one source + ability twice. The tag of a summed
 * entry lists the schools its damage rows carried, largest first
 * (`TOP_SOURCE_SCHOOL_JOIN`); a part the log gives no school for adds none.
 */
/** Self → self periodic damage that is damage DELAYED from earlier hits —
 * the ids the deferral shields' delayed damage lands as
 * (`DEFERRAL_SHIELD_DAMAGE_IDS`, the one table: Time Dilation 361029 — b12b:
 * 255k in the last 10 s of a death — Stretch Time 413924, Fel Armor 387846
 * and Refraction 1309786, each with its evidence at the table).
 * selfDamageScan.ts (every 60th of the 12.1 archive, 303 files, 2026-09-26):
 * 2,642 and 1,005 ticks; Tempered in Battle / Blessing of Dawn and reflected
 * own spells are the unit's own damage too, but not deferred. Registered in
 * curatedIdRegistry. */
export const DEFERRED_DAMAGE_SPELL_IDS: ReadonlySet<string> = new Set(
  Object.values(DEFERRAL_SHIELD_DAMAGE_IDS),
);

export function getTopDamageSourcesInWindow(
  unit: ICombatUnit,
  endMs: number,
  windowMs: number,
  topN = 3,
  playerIdMap?: Map<string, number>,
  enemyIdMap?: Map<string, number>,
  summonOwners?: ReadonlyMap<string, string>,
  unitNames?: ReadonlyMap<string, string>,
  /** roster side by GUID (`buildRosterSides`); see the B20 note below */
  sides?: RosterSides,
  /** the units a split row's source is looked up in (`attackerBlowFor`) */
  unitById?: UnitById,
  /** the absorb rows the `[REFLECTED]` allocator credited to a direct
   * return (`reflectedReturnAbsorbOwnIds` over the round's units) */
  reflectedAbsorbOwnIds?: ReflectedAbsorbOwnIds,
  /** the copies of a unit's own debuffs a dispel sent back onto it
   * (`dispelReturnedRuns` over the round's units; T675, ruling R235) */
  dispelReturns?: ReadonlyMap<string, readonly IDispelReturnedRun[]>,
): string[] {
  const startMs = endMs - windowMs;
  // the unit's own spells an enemy reflected (pipeline T558): a reflected
  // copy logs caster → caster, and its damage is the reflector's
  const ownReflects = (unit.missesOut ?? [])
    .filter(isCountedReflectRow)
    .map((m) => ({
      t: m.logLine.timestamp,
      spellId: String(m.spellId),
      reflectorId: m.destUnitId,
      reflectorName: m.destUnitName,
      reflectorFlags: m.destUnitFlags,
    }))
    .sort((x, y) => x.t - y.t);
  /** `<reflector> — <spell> (reflected)` for the unit's own spell that came
   * back on it from a reflect (`reflectReturnOf`, the reading scan5
   * `burstRatioOwnSideDamage` shares; GH #268 I2: eb13e321 r3, a reflected
   * Pestilence ticking on its Death Knight read `Pestilence (own)`), the
   * label the ruled `(reflected)` form gives it (#268 I1); null otherwise */
  const reflectedSelfHit = (
    spellId: string | undefined,
    spellName: string | undefined,
    atMs: number,
    school: string | null,
  ): { ability: string; school: string | null } | null => {
    if (!spellId || ownReflects.length === 0) return null;
    // a dispel backlash on the caster is its side's own dispel of the copy
    // — its own entry (R126; codex 85-tk-L2-T491-1 #1), not the reflector's
    if (BACKLASH_DEBUFF_OF.has(spellId)) return null;
    const r = reflectReturnOf(unit, unit.id, ownReflects, spellId, atMs);
    if (!r?.reflectorId) return null;
    const parts = damageEventParts(
      {
        spellId,
        spellName,
        srcUnitId: r.reflectorId,
        srcUnitName: r.reflectorName,
        srcUnitFlags: r.reflectorFlags,
      } as ICombatUnit["damageIn"][number],
      playerIdMap,
      enemyIdMap,
      summonOwners,
    );
    return { ability: `${parts.ability} (reflected)`, school };
  };
  /** `<spell> (returned by <dispeller>)` for the unit's own debuff a
   * dispel sent back onto it, ticking there (`dispelReturnedRunAt`; T675,
   * user ruling R235, 1215 820bc81e r6: `Unstable Affliction (own)` for the
   * copy a monk's Fortifying Brew dispelled back) — the entry keeps the
   * spell and names who returned it; null otherwise */
  const returnedSelfLabel = (
    spellId: string | undefined,
    spellName: string | undefined,
    atMs: number,
  ): string | null => {
    if (!dispelReturns || !spellId) return null;
    const r = dispelReturnedRunAt(dispelReturns, unit.id, spellId, atMs);
    if (!r?.dispel.srcId) return null;
    const spell = damageSpellLabel(spellId, spellName ?? "");
    const parts = damageEventParts(
      {
        spellId,
        spellName,
        srcUnitId: r.dispel.srcId,
        srcUnitName: r.dispel.srcName,
        srcUnitFlags: r.dispel.srcFlags,
      } as ICombatUnit["damageIn"][number],
      playerIdMap,
      enemyIdMap,
      summonOwners,
    );
    const who = parts.ability.endsWith(` — ${spell}`)
      ? parts.ability.slice(0, -` — ${spell}`.length)
      : null;
    return who ? `${spell} (returned by ${who})` : null;
  };
  // a melee swing is spellId "0" on a damage event and no attack spell on an
  // absorb — one key for both (agy review of batch 12: 70 "melee" lines split
  // from their "Melee" hits)
  const hitSpellKey = (id: string | undefined) => (!id || id === "0" ? "" : id);
  const buckets = new Map<string, number>();
  /** bucket → the part of it a shield absorbed */
  const absorbedIn = new Map<string, number>();
  /** bucket → school name → the part of it that came in that school */
  const schoolsIn = new Map<string, Map<string, number>>();
  const add = (key: string, school: string | null, amount: number) => {
    buckets.set(key, (buckets.get(key) ?? 0) + amount);
    if (!school) return;
    let m = schoolsIn.get(key);
    if (!m) schoolsIn.set(key, (m = new Map()));
    m.set(school, (m.get(school) ?? 0) + amount);
  };
  /** `${attackerId}|${spellId}|${charmed}` → the bucket its damage events
   *  went to and their school, so an absorbed part joins the same line as
   *  the hit's landed part. The attacker's charm state is part of the key:
   *  the label is (`(mind-controlled)`), and an absorbed part carries its
   *  own row's state (GH #225 B10, pipeline T375 — 38f35d92 r0: Rake ticks
   *  absorbed before and after the druid's Mind Control read `(mind-
   *  controlled) — Rake`, the label of the last tick, one under the charm) */
  const keyOfHit = new Map<string, ReturnType<typeof damageEventParts>>();
  /** the holders' hits already paired with a split of this window */
  const splitPaired: NonNullable<Parameters<typeof attackerBlowFor>[2]> =
    new Set();
  const hitKey = (
    srcId: string,
    spellId: string | undefined,
    flags: number | undefined,
  ) =>
    `${srcId}|${hitSpellKey(spellId)}|${isControlledPlayerFlags(srcId, flags) ? 1 : 0}`;
  /** the bucket a split's paired hit goes to: the attacker's hit on the
   * holder, judged as it is on its own victim — a tick of an aura applied
   * there under a charm keeps that application's flags
   * (`attributedSrcFlags`, B12; codex 85-tk-L7-T375-1 #10); null when no
   * hit was found or its attacker is on this unit's side */
  const creditedSplitHit = (
    raw: ReturnType<typeof attackerBlowFor>,
    d: ICombatUnit["damageIn"][number],
  ): ReturnType<typeof damageEventParts> | null => {
    const holder = d.srcUnitId ? unitById?.(d.srcUnitId) : undefined;
    const blow =
      raw && holder?.id && holder.auraEvents
        ? {
            ...raw,
            srcUnitFlags: attributedSrcFlags(
              { id: holder.id, auraEvents: holder.auraEvents },
              {
                spellId: raw.spellId,
                srcUnitId: raw.srcUnitId,
                srcUnitFlags: raw.srcUnitFlags,
                atMs: raw.logLine?.timestamp ?? raw.timestamp,
                line: raw.logLine?.lineIndex,
                periodic: raw.logLine?.event === LogEvent.SPELL_PERIODIC_DAMAGE,
              },
            ),
          }
        : raw;
    if (
      !blow?.srcUnitId ||
      isSameSideSource(
        unit,
        blow.srcUnitId,
        blow.srcUnitFlags,
        sides,
        d.destUnitFlags,
      )
    )
      return null;
    return damageEventParts(blow, playerIdMap, enemyIdMap, summonOwners);
  };
  /** a split's part a shield on this unit ate is its hit's, like the split's
   * landed part (bundle C review 80-WSL-BWC-1 #3, 2c832cac r6 07:31:47.549:
   * Lunar Bolt's 1,072 split + 2,961 absorbed read `Blessing of Sacrifice
   * (3k; 3k of it absorbed)`). The absorb stream writes that part under the
   * transfer's id (6940), one row per shield, just before the split row —
   * in its ms or a tick earlier (1c534191 r1 19:28:26.552 / .553; 2c832cac
   * r6 line 88199: 370 + 230 + 1,251 for a 1,851 split). Each split takes
   * the unclaimed rows of its spell logged before it, nearest first, up to
   * its own `absorbed` (`SPLIT_ABSORB_LEAD_MS`); a row maps to the split's
   * hit, or to null (no attacker credited) */
  const splitAbsorbHit = new Map<
    NonNullable<ICombatUnit["absorbsIn"]>[number],
    ReturnType<typeof damageEventParts> | null
  >();
  /** the spells this unit's splits move: an absorb under one of them is a
   * split's part, never an attack of that name */
  const splitSpellIds = new Set<string>();
  const transferAbsorbs = new Map<
    string,
    NonNullable<ICombatUnit["absorbsIn"]>
  >();
  for (const row of unit.damageIn)
    if (!isAttackerDamageRow(row) && row.spellId)
      splitSpellIds.add(row.spellId);
  for (const a of unit.absorbsIn ?? []) {
    if (!a.attackSpellId || !splitSpellIds.has(a.attackSpellId)) continue;
    const list = transferAbsorbs.get(a.attackSpellId) ?? [];
    list.push(a);
    transferAbsorbs.set(a.attackSpellId, list);
  }
  for (const list of transferAbsorbs.values())
    // ties in log order: the parser groups absorbs by shield owner (review
    // 85-tk-L7-T375-bwc-2 #3)
    list.sort(
      (x, y) =>
        x.timestamp - y.timestamp ||
        (x.logLine?.lineIndex ?? 0) - (y.logLine?.lineIndex ?? 0),
    );
  const noteSplitAbsorbed = (
    row: ICombatUnit["damageIn"][number],
    hit: ReturnType<typeof damageEventParts> | null,
  ) => {
    let budget = row.absorbed ?? 0;
    const list = budget > 0 ? transferAbsorbs.get(row.spellId) : undefined;
    if (!list) return;
    const at = row.logLine.timestamp;
    const line = row.logLine.lineIndex;
    // the last row at or before the split's ms
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]!.timestamp <= at) lo = mid + 1;
      else hi = mid;
    }
    for (let k = lo - 1; k >= 0 && budget > 0; k--) {
      const a = list[k]!;
      if (at - a.timestamp > SPLIT_ABSORB_LEAD_MS) break;
      if (splitAbsorbHit.has(a)) continue;
      const aLine = a.logLine?.lineIndex;
      if (aLine !== undefined && line !== undefined && aLine > line) continue;
      const amt = Math.abs(a.absorbedAmount);
      if (amt <= 0 || amt > budget) continue;
      splitAbsorbHit.set(a, hit);
      budget -= amt;
    }
  };
  for (const row of unit.damageIn) {
    if (row.logLine.timestamp > endMs + SPLIT_ABSORB_LEAD_MS) continue;
    // a split just past the window still claims its absorb rows, which may
    // lie inside it (review 85-tk-L7-T375-bwc-2 #2, 1c534191 r1: absorb
    // .552, split .553); its own amount is not the window's
    if (row.logLine.timestamp > endMs) {
      if (!isAttackerDamageRow(row))
        noteSplitAbsorbed(
          row,
          creditedSplitHit(attackerBlowFor(row, unitById, splitPaired), row),
        );
      continue;
    }
    // every split before the window is paired too, so a hit one of them
    // moved is not free for a split inside it: the pairing is the round's,
    // not the window's (bundle C review 80-WSL-BWC-1 #4: a window opening
    // after a fully absorbed Sunfire split gave the next split to Sunfire)
    if (row.logLine.timestamp < startMs) {
      if (!isAttackerDamageRow(row)) {
        attackerBlowFor(row, unitById, splitPaired);
        // …and claims its absorbed rows, which lie before the window too
        noteSplitAbsorbed(row, null);
      }
      continue;
    }
    const dmg = Math.abs(row.effectiveAmount);
    if (dmg <= 0) {
      // a split a shield ate whole still moved its own hit's damage: it
      // takes that hit, so a later split cannot (codex 85-tk-L7-T375-3 #3,
      // 2c832cac r6 lines 88216 / 88239: Sunfire's 1,954 transfer fully
      // absorbed, then an 11-point one credited to Sunfire)
      if (!isAttackerDamageRow(row)) {
        const raw = attackerBlowFor(row, unitById, splitPaired);
        noteSplitAbsorbed(row, creditedSplitHit(raw, row));
      }
      continue;
    }
    // the tick of an aura applied under a charm is judged by that
    // application's flags (`attributedSrcFlags`, ruling B12)
    const srcFlags = attributedSrcFlags(unit, {
      spellId: row.spellId,
      srcUnitId: row.srcUnitId,
      srcUnitFlags: row.srcUnitFlags,
      atMs: row.logLine.timestamp,
      line: row.logLine.lineIndex,
      periodic: row.logLine.event === LogEvent.SPELL_PERIODIC_DAMAGE,
    });
    const d =
      srcFlags === row.srcUnitFlags ? row : { ...row, srcUnitFlags: srcFlags };
    // a split row's source is the unit whose damage was moved here (Blessing
    // of Sacrifice's protected ally — same side, dropped below): the damage
    // is the attacker's hit on that unit (`attackerBlowFor`, the killing
    // blow's reading). GH #225 B11 (pipeline T375, 95d4affb 6:16: 92
    // DAMAGE_SPLIT rows, 176k of a 0.44M spike, the list named only the
    // absorbed parts). One with no attacker hit found stays out.
    if (!isAttackerDamageRow(d)) {
      // every split of the window is paired with its own hit on the holder
      // (`splitPaired`: two hits in one ms write two splits)
      const hit = creditedSplitHit(
        attackerBlowFor(d, unitById, splitPaired),
        d,
      );
      noteSplitAbsorbed(row, hit);
      if (hit) add(hit.ability, hit.school, dmg);
      // a split is moved damage: credited to its attacker or to no one —
      // never formatted as a hit by the holder (codex #10: an unresolved
      // split from a charmed holder read `Holder (mind-controlled) —
      // Blessing of Sacrifice`)
      continue;
    }
    // B20: exclude same-team sources (e.g. Time Dilation from Preservation Evoker buff)
    // — except the unit's OWN deferred damage (Time Dilation's delayed
    // ticks 361029 land as self → self periodic damage: b12b, 255k in the
    // last 10 s, previously invisible here).
    // The side is the ROSTER's (triage death-kill F-T1): while the log owner
    // is charmed the log flips every reaction flag, and the flag test dropped
    // the enemy's damage as "same team" (ba8c0510: 113k of a 199k Ray of
    // Frost; 17 of the 60 triage rounds carry flipped rows).
    const self = !!d.srcUnitId && d.srcUnitId === unit.id;
    // moved health is no source of damage, the unit's own included (fact7
    // D54, 7e7b1e51 0:28: `Tempered in Battle (own) (79k)` beside a total
    // that leaves it out)
    if (
      isRedistributionRow(
        unit,
        d.spellId,
        d.srcUnitId,
        d.srcUnitFlags,
        d.destUnitFlags,
        sides,
      )
    )
      continue;
    if (
      !self &&
      isSameSideSource(
        unit,
        d.srcUnitId,
        d.srcUnitFlags,
        sides,
        d.destUnitFlags,
      )
    )
      continue;
    // "deferred" only for an identified delayed-damage effect — a direct
    // self-hit (Shadow Word: Death) is the unit's own, not deferred (codex
    // review of batch 7)
    // a self-dispelled backlash is its own entry here too (R126, codex
    // 85-tk-L2-T491-1 #1: ec7bd3f5 r0 0:55.590 merged into the DoT's `(own)`)
    const selfName = damageSpellLabel(d.spellId ?? "", d.spellName ?? "");
    const hit = self
      ? (reflectedSelfHit(
          d.spellId,
          d.spellName,
          d.logLine.timestamp,
          damageEventParts(d, playerIdMap, enemyIdMap, summonOwners).school,
        ) ?? {
          ability:
            returnedSelfLabel(d.spellId, d.spellName, d.logLine.timestamp) ??
            (DEFERRED_DAMAGE_SPELL_IDS.has(d.spellId ?? "")
              ? `deferred ${selfName} (own)`
              : `${selfName} (own)`),
          school: null,
        })
      : damageEventParts(d, playerIdMap, enemyIdMap, summonOwners);
    if (d.srcUnitId)
      keyOfHit.set(hitKey(d.srcUnitId, d.spellId, d.srcUnitFlags), hit);
    add(hit.ability, hit.school, dmg);
  }
  // Absorbed parts of hits (reliability round 3 N13, b12b: "Starsurge 43k"
  // for 151k of Starsurge, most of it eaten by shields). The victim-keyed
  // stream carries the attacker and its spell; `srcUnitFlags` there describe
  // the ATTACKER (parser-compat convert.ts), so the same-side rule applies.
  // A missing attackSpellId means a swing only on documents that record the
  // field at all (parsed on or after 2026-09-20, convert.ts): older stored
  // documents lack it for spell absorbs too, and a fully absorbed Starsurge
  // read "Melee [Physical]" (codex review of batch 12). The document's era
  // is read off this unit's own absorbs; unknown → no ability named.
  const recordsAttackSpell = (unit.absorbsIn ?? []).some(
    (a) => a.attackSpellId !== undefined,
  );
  for (const a of unit.absorbsIn ?? []) {
    if (a.timestamp < startMs || a.timestamp > endMs) continue;
    // a split's part a shield here ate is the split's hit's, or no one's —
    // asked before the attacker tests, which read the transfer's own id
    // (80-WSL-BWC-1 review round 1: `Blessing of Sacrifice (own)` on the
    // holder's own damage moved back)
    if (splitAbsorbHit.has(a)) {
      const splitHit = splitAbsorbHit.get(a);
      const amt = Math.abs(a.absorbedAmount);
      // eaten by an aura on the attacker (R84), or delayed rather than
      // absorbed (the "deferred …" row when it lands): no shielding here
      // either (review 85-tk-L7-T375-bwc-2 #1)
      if (
        splitHit &&
        amt > 0 &&
        !isAttackerSideAbsorb(a) &&
        !isDeferralAbsorb(a)
      ) {
        add(splitHit.ability, splitHit.school, amt);
        absorbedIn.set(
          splitHit.ability,
          (absorbedIn.get(splitHit.ability) ?? 0) + amt,
        );
      }
      continue;
    }
    // …and one no split claimed is no attack of the transfer's name
    if (a.attackSpellId && splitSpellIds.has(a.attackSpellId)) continue;
    if (!a.attackerId) continue;
    const aFlags = attributedSrcFlags(unit, {
      spellId: a.attackSpellId,
      srcUnitId: a.attackerId,
      srcUnitFlags: a.srcUnitFlags,
      atMs: a.timestamp,
      line: a.logLine?.lineIndex,
    });
    if (
      isRedistributionRow(
        unit,
        a.attackSpellId,
        a.attackerId,
        aFlags,
        a.destUnitFlags,
        sides,
      )
    )
      continue;
    // round-1 retest idx 32: the unit's own damage a shield of its ate is
    // part of its `(own)` entry, as the hits that landed are (15b4d4ec: a
    // Refraction 100k landed + 41k eaten by its own Prismatic Barrier read
    // `Refraction (own) (100k)`)
    // eaten by an aura on the attacker: no hit on this unit (R84)
    if (isAttackerSideAbsorb(a)) continue;
    if (a.attackerId === unit.id) {
      if (isDeferralAbsorb(a)) continue;
      const amt = Math.abs(a.absorbedAmount);
      const spellKey = hitSpellKey(a.attackSpellId);
      if (amt <= 0 || spellKey === "") continue;
      const selfName = damageSpellLabel(
        a.attackSpellId ?? "",
        a.attackSpellName ?? "",
      );
      // …or the reflector's, when the reflect brought it back (T558)
      const reflected = reflectedSelfHit(
        a.attackSpellId,
        a.attackSpellName,
        a.timestamp,
        // a landed hit's school, else the absorbed hit's own
        // (`absorbedHitSchoolMask`; codex 85-tk-L11-T558-1 #5: a fully
        // absorbed reflected Ray of Frost, f9db22a8 r4, lost its [Frost])
        keyOfHit.get(hitKey(a.attackerId, a.attackSpellId, a.srcUnitFlags))
          ?.school ??
          ((m) =>
            m === undefined
              ? null
              : damageEventParts(
                  {
                    spellId: a.attackSpellId,
                    spellName: a.attackSpellName,
                    spellSchoolId: `0x${m.toString(16)}`,
                  } as ICombatUnit["damageIn"][number],
                  playerIdMap,
                  enemyIdMap,
                  summonOwners,
                ).school)(absorbedHitSchoolMask(a, recordsAttackSpell)),
      );
      const ability = reflected
        ? reflected.ability
        : (returnedSelfLabel(
            a.attackSpellId,
            a.attackSpellName,
            a.timestamp,
          ) ??
          (DEFERRED_DAMAGE_SPELL_IDS.has(a.attackSpellId ?? "")
            ? `deferred ${selfName} (own)`
            : `${selfName} (own)`));
      add(ability, reflected?.school ?? null, amt);
      absorbedIn.set(ability, (absorbedIn.get(ability) ?? 0) + amt);
      continue;
    }
    if (isSameSideSource(unit, a.attackerId, aFlags, sides, a.destUnitFlags))
      continue;
    const amt = Math.abs(a.absorbedAmount);
    if (amt <= 0) continue;
    // delayed, not absorbed — it is the "deferred …" row when it lands
    if (isDeferralAbsorb(a)) continue;
    // T629 (GH #268 I1, ruling R183): the part of a reflected return a
    // shield ate is logged under the reflected spell's id — it joins the
    // reflector's return entry (`… — Spell Reflection` / `… — Nether Ward`),
    // not an attack of the reflector's under that spell's name
    const reflectOwnId = reflectedAbsorbOwnIds?.get(a);
    if (reflectOwnId !== undefined) {
      // the entry is the return's; the school is this part's own (codex
      // 85-tk-L2-T629-1 #5, 127a193d 1:56: a Fire Incinerate's absorbed
      // 275k took the landed Chaos Bolt return's school)
      const own = damageEventParts(
        {
          srcUnitId: a.attackerId,
          srcUnitName: unitNames?.get(a.attackerId) ?? "",
          srcUnitFlags: aFlags,
          spellId: reflectOwnId,
          spellName: getEnglishSpellName(reflectOwnId, ""),
          spellSchoolId: ((m) =>
            m === undefined ? undefined : `0x${m.toString(16)}`)(
            absorbedHitSchoolMask(a, recordsAttackSpell),
          ),
        } as ICombatUnit["damageIn"][number],
        playerIdMap,
        enemyIdMap,
        summonOwners,
      );
      const ret =
        keyOfHit.get(hitKey(a.attackerId, reflectOwnId, aFlags)) ?? own;
      add(ret.ability, own.school, amt);
      absorbedIn.set(ret.ability, (absorbedIn.get(ret.ability) ?? 0) + amt);
      continue;
    }
    const noSpell = hitSpellKey(a.attackSpellId) === "";
    const swing = noSpell && recordsAttackSpell;
    const unknownAttack = noSpell && !recordsAttackSpell;
    const hit =
      keyOfHit.get(hitKey(a.attackerId, a.attackSpellId, aFlags)) ??
      damageEventParts(
        {
          srcUnitId: a.attackerId,
          // the attacker by GUID — the raw name parameter is empty on stored
          // (slimmed) documents and was not the attacker's here anyway: 1,228
          // "Unknown — … absorbed" mentions on the 605-file slice (agy review)
          srcUnitName: unitNames?.get(a.attackerId) ?? "",
          srcUnitFlags: aFlags,
          spellId: noSpell ? undefined : a.attackSpellId,
          spellName: swing
            ? "Melee"
            : unknownAttack
              ? "unrecorded ability"
              : a.attackSpellName,
          // the absorbed hit's own school (`absorbedHitSchoolMask`, the
          // school split's reading): the line's attack-school field, else
          // the spell's official mask; a swing is physical
          spellSchoolId: ((m) =>
            m === undefined ? undefined : `0x${m.toString(16)}`)(
            absorbedHitSchoolMask(a, recordsAttackSpell),
          ),
        } as ICombatUnit["damageIn"][number],
        playerIdMap,
        enemyIdMap,
        summonOwners,
      );
    add(hit.ability, hit.school, amt);
    absorbedIn.set(hit.ability, (absorbedIn.get(hit.ability) ?? 0) + amt);
  }
  return [...buckets.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([k, v]) => {
      const abs = Math.round((absorbedIn.get(k) ?? 0) / 1000);
      const schools = [...(schoolsIn.get(k)?.entries() ?? [])]
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);
      const tag = schools.length
        ? ` [${schools.join(TOP_SOURCE_SCHOOL_JOIN)}]`
        : "";
      return `${k}${tag} (${Math.round(v / 1000)}k${abs > 0 ? `; ${abs}k of it absorbed` : ""})`;
    });
}

// ── [MATCH END] block (F96) ───────────────────────────────────────────────────

/** What `[MATCH END]` says when the round was cut at a leave (T490): the
 * log runs on, and nothing after this instant is read. */
/** What `[MATCH END]` says when the round ended at a death before its log
 * did (T490, user ruling R132; worded like the leave's note): a death that
 * was no trade ends the analysed round, and the log ran on to `mss`. */
export const ROUND_OVER_AT_DEATH_NOTE = (mss: string): string =>
  `(the log runs on to ${mss}; nothing after this death is read)`;
/** What `[MATCH END]` says in a Solo Shuffle round whose log ran past the
 * second of its first death (advice repair 02, C10): the round is over at
 * that death (`roundEndMs`), while this line, its dampening and the roster
 * under it are read where the log ends — up to 2 s later, after healing and
 * damage the round's readers do not count (16 of 19 deep-reviewed Solo
 * Shuffle rounds print the line 2 s after the first `[DEATH]` line; one read
 * a teammate at 83 % who was at 65 % at the death). Both instants are the
 * printed seconds. Read back by `MATCH_END_AFTER_FIRST_DEATH_RE`. */
export const MATCH_END_AFTER_FIRST_DEATH_NOTE = (
  deathMss: string,
  endMss: string,
): string =>
  `(the round's first death is at ${deathMss}; this line and the roster under it read ${endMss}, where the log ends)`;
/** The note above, with its two printed instants. */
export const MATCH_END_AFTER_FIRST_DEATH_RE =
  /\(the round's first death is at (\d+:\d{2}); this line and the roster under it read (\d+:\d{2}), where the log ends\)/;
export const ARENA_LEFT_NOTE = (label: string): string =>
  `(${label} left the arena here; the log runs on, nothing after this is read)`;

export function buildMatchEndBlock(params: {
  matchStartMs: number;
  matchEndMs: number;
  matchEndSeconds: number;
  bracket?: string;
  owner: ICombatUnit;
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
  friendlyDeaths: Array<{ name: string; atSeconds: number }>;
  enemyDeaths: Array<{ name: string; atSeconds: number }>;
  pid: (name: string) => string;
  enemyPid: (name: string) => string;
  /** T490: the round was cut where this player left the arena — its label
   * (`pid` / `enemyPid`), said on the line */
  leftArena?: string;
  /** T490 / R132: the round was cut at a death before its log ended — the
   * log's own end, seconds from the round's start, said on the line */
  logRanOnToSeconds?: number;
}): string[] {
  const {
    matchEndMs,
    matchEndSeconds,
    bracket,
    owner,
    friends,
    enemies,
    friendlyDeaths,
    enemyDeaths,
    pid,
    enemyPid,
  } = params;

  const lines: string[] = [];

  // Final dampening — only when bracket is available
  const finalDampPct = bracket
    ? getDampeningPercentage(bracket, friends, matchEndMs, [
        ...friends,
        ...enemies,
      ])
    : null;
  const dampStr =
    finalDampPct !== null ? `   damp: ${Math.round(finalDampPct)}%` : "";

  lines.push("");
  // advice repair 02 (C10): a Solo Shuffle round is over at its first death;
  // when this line prints a later second, it says so
  const firstDeathS =
    bracket === SOLO_SHUFFLE_BRACKET
      ? Math.min(
          ...[...friendlyDeaths, ...enemyDeaths].map((d) => d.atSeconds),
        )
      : Infinity;
  const firstDeathNote =
    Number.isFinite(firstDeathS) &&
    Math.floor(firstDeathS) < Math.floor(matchEndSeconds)
      ? `   ${MATCH_END_AFTER_FIRST_DEATH_NOTE(fmtTime(firstDeathS), fmtTime(matchEndSeconds))}`
      : "";
  // T490 (user ruling R125): a player leaving the arena ends the analysed
  // span; the line says whose leave it stands at
  const leftStr = params.leftArena
    ? `   ${ARENA_LEFT_NOTE(params.leftArena)}`
    : // also when both instants print the same second (branch review
      // 85-tk-L3-T490-2 #4; 605: 1 round): the cut is stated wherever it is
      params.logRanOnToSeconds !== undefined
      ? `   ${ROUND_OVER_AT_DEATH_NOTE(fmtTime(params.logRanOnToSeconds))}`
      : firstDeathNote;
  lines.push(`${fmtTime(matchEndSeconds)}  [MATCH END]${dampStr}${leftStr}`);

  // Build sets of dead players for quick lookup
  const deadFriendlyNames = new Set(friendlyDeaths.map((d) => d.name));
  const deadEnemyNames = new Set(enemyDeaths.map((d) => d.name));
  // For players who died multiple times, use the last death timestamp
  const friendDeathTimeByName = new Map<string, number>();
  for (const d of friendlyDeaths)
    friendDeathTimeByName.set(d.name, d.atSeconds);
  const enemyDeathTimeByName = new Map<string, number>();
  for (const d of enemyDeaths) enemyDeathTimeByName.set(d.name, d.atSeconds);

  // B36: stable ordering — log owner always first, then other friendlies in their original order.
  // T486 (GH #225 §E 13, GH #257 class 2): the HP here is a grid reading at
  // the line's own printed second, the `[STATE]` tick's reading
  // (`gridHpPct`) — not one at the unfloored end instant, which took a row
  // logged after that second (94968d97 2:23: 52 % beside `[STATE]` 51 %;
  // 752313de 2:44: 96 % vs 95 %, a Renew 34 ms past the second). Match-end
  // HP is none of the Shared-Predicate rule's signed exceptions.
  const endGridMs = params.matchStartMs + Math.floor(matchEndSeconds) * 1000;
  // T514: a priest in Spirit of Redemption form at that second is `ghost`,
  // as on the `[STATE]` tick of the same second (`isGhostAtRenderSecondOf`,
  // the tick's own rule) — the form has no HP reading (605 150 | 1215 45
  // end rows printed a number beside a `ghost` tick).
  const endSecond = Math.floor(matchEndSeconds);
  const matchEndHpToken = (u: ICombatUnit): string => {
    if (isGhostAtRenderSecondOf(u, params.matchStartMs, endSecond))
      return "ghost";
    const hp = gridHpPct(u, endGridMs);
    return hp !== null ? `${hp}%` : "?";
  };
  const orderedFriendsForEnd = [
    owner,
    ...friends.filter((u) => u.id !== owner.id),
  ];
  const friendParts = orderedFriendsForEnd.map((u) => {
    if (deadFriendlyNames.has(u.name)) {
      const deathAt = friendDeathTimeByName.get(u.name) ?? 0;
      return `${pid(u.name)}:dead(${fmtTime(deathAt)})`;
    }
    return `${pid(u.name)}:${matchEndHpToken(u)}`;
  });

  const enemyParts = enemies.map((u) => {
    if (deadEnemyNames.has(u.name)) {
      const deathAt = enemyDeathTimeByName.get(u.name) ?? 0;
      return `${enemyPid(u.name)}:dead(${fmtTime(deathAt)})`;
    }
    return `${enemyPid(u.name)}:${matchEndHpToken(u)}`;
  });

  const stateParts: string[] = [];
  if (friendParts.length > 0)
    stateParts.push(`friends ${friendParts.join(" ")}`);
  if (enemyParts.length > 0) stateParts.push(`enemies ${enemyParts.join(" ")}`);
  if (stateParts.length > 0) {
    lines.push(`  ${stateParts.join(" / ")}`);
  }

  return lines;
}

// ── [KILL SEQUENCE] block (F113) ──────────────────────────────────────────────

/** [KILL SEQUENCE] `[HEALER CC]`: the death-setup look-back (`DEATH_CC_LOOKBACK_S`). */
const KILL_SEQ_LOCK_LOOKBACK_S = DEATH_CC_LOOKBACK_S;

export function buildKillSequenceBlock(params: {
  matchStartMs: number;
  matchEndSeconds: number;
  owner: ICombatUnit;
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
  ownerCDs: IMajorCooldownInfo[];
  teammateCDs: Array<{
    player: ICombatUnit;
    spec: string;
    cds: IMajorCooldownInfo[];
  }>;
  enemyCDTimeline: IEnemyCDTimeline;
  ccTrinketSummaries: IPlayerCCTrinketSummary[];
  friendlyDeaths: Array<{ spec: string; name: string; atSeconds: number }>;
  enemyDeaths: Array<{ spec: string; name: string; atSeconds: number }>;
  isHealer: boolean;
  pid: (name: string) => string;
  /**
   * Actor-label predicate (matchTimeline's actorLabel). It **must** be passed
   * and cannot be replaced by pid: pid only maps friendly units, while CC
   * usually comes from an enemy — on a lookup miss it falls back to the bare
   * character name, so [HEALER CC] prints "(by Fatalbur)" while everywhere else
   * in the document says "5(EShaman)" and the model cannot cross-identify the
   * two; on a Chinese client the log additionally leaks CJK unit names.
   * Full-corpus audit 2026-07-20: 100/100 of these lines used bare names,
   * against just 0.3% for [CC ON TEAM].
   * The same bug was fixed on the [CC ON TEAM] and [KICK] paths on 2026-07-17;
   * this was the third path that got missed.
   */
  actorLabel: (name: string, side: "friendly" | "enemy") => string;
  /** roster ids for damage-event labels (codex review of batch 7: without
   * them a player-flagged killer with a localized name read "[pet]") */
  playerIdMap?: Map<string, number>;
  enemyIdMap?: Map<string, number>;
  /** summon GUID → owner name (`buildSummonOwnerNames`) */
  summonOwners?: ReadonlyMap<string, string>;
  /** unit GUID → roster side (`buildRosterSides`) */
  rosterSides?: RosterSides;
  /** unit GUID → name (absorbed-hit attackers) */
  unitNames?: ReadonlyMap<string, string>;
  /** every unit of the round — the cannot-cast sources include pets (cc-dr
   * F-KS1); absent = players only */
  allUnits?: ReadonlyArray<{ id: string; ownerId?: string }>;
  /** Arena zone id — `enemyTargetReaches`' line-of-sight test (GH #141). */
  zoneId?: string;
  /** The round — the healer lock chain asks the shared cooldown model
   * whether a heal was spent across a lockout (`healerLockIntervals`, the
   * reading death-setup makes with the same argument; pipeline T240).
   * Absent: the static cooldown. */
  combat?: AtomicArenaCombat;
  /** The `[REJECTED]` runs the timeline printed (the recorder's own refused
   * presses, `emitSpellOutcomeEntries`): a `[DEFENSIVE AVAILABLE]` line of
   * the recorder's button points at the ones in the lethal window (N3).
   * Absent: no note. */
  rejectRunsPrinted?: readonly IRejectRun[];
}): string[] {
  const {
    matchStartMs,
    matchEndSeconds,
    owner,
    friends,
    enemies,
    zoneId,
    ownerCDs,
    teammateCDs,
    enemyCDTimeline,
    ccTrinketSummaries,
    friendlyDeaths,
    enemyDeaths,
    pid,
    actorLabel,
  } = params;

  const lines: string[] = [];

  if (matchEndSeconds < 90) {
    const firstFriendlyDeath = friendlyDeaths[0];
    const firstEnemyDeath = enemyDeaths[0];
    const firstDeath = !firstFriendlyDeath
      ? firstEnemyDeath
      : !firstEnemyDeath
        ? firstFriendlyDeath
        : firstFriendlyDeath.atSeconds < firstEnemyDeath.atSeconds
          ? firstFriendlyDeath
          : firstEnemyDeath;

    if (firstDeath) {
      const deathTime = firstDeath.atSeconds;
      const killSeqEntries: Array<{
        timeSeconds: number;
        label: string;
        text: string;
      }> = [];

      // 1. Healer CC
      const isFriendlyDeath = friends.some((f) => f.name === firstDeath.name);
      const dyingTeam = isFriendlyDeath ? friends : enemies;
      const dyingHealer = dyingTeam.find((u) => isHealerSpec(u.spec));

      if (dyingHealer) {
        // Detailed CC summary is available for friends.
        const healerSummary = ccTrinketSummaries.find(
          (s) => s.playerName === dyingHealer.name,
        );
        // cc-dr F-KS1: the lock chain of the death-setup facts (unclipped
        // cannot-cast runs touching the 12 s, `deathLockChain`), not only the
        // latest-starting CC (7d1f14af: Strangulate → Blinding Sleet →
        // Polymorph, locked 10.2 of the last 12 s)
        const deathMs = matchStartMs + Math.round(deathTime * 1000);
        const lockSources = enemySourceIds(
          isFriendlyDeath ? enemies : friends,
          params.allUnits ?? [],
        );
        // (none where whether a heal was in hand across a kick's lock is not
        // known, and the lock turns on it)
        const lockChain = toldOf((say) =>
          deathLockChain(
          healerLockIntervals(
            dyingHealer as ICombatUnit,
            namedCannotCastIntervals(
              dyingHealer as ICombatUnit,
              lockSources,
              (params.allUnits ?? []) as readonly ICombatUnit[],
            ),
            params.combat,
            say,
          ),
          deathMs,
          KILL_SEQ_LOCK_LOOKBACK_S * 1000,
        ),
        );
        // our healer only, as before (a summary exists for friends only):
        // the enemy healer has no roster label here and would print a bare
        // character name
        if (lockChain === undefined) {
          // how long is not told
        } else if (healerSummary && lockChain.links.length > 0) {
          // WO6 #4 (n25, 82a2d681): two runs are not one chain
          const chainText = deathLockChainText(lockChain, (iv) =>
            getEnglishSpellName(iv.spellId),
          );
          killSeqEntries.push({
            timeSeconds: (lockChain.links[0]!.from - matchStartMs) / 1000,
            label: "[HEALER CC]",
            text: `${pid(dyingHealer.name)} (${specToString(dyingHealer.spec)}) ← ${chainText} (locked ${(Math.round(lockChain.lockedMs / 100) / 10).toFixed(1)} of the last ${KILL_SEQ_LOCK_LOOKBACK_S}s)`,
          });
        } else if (healerSummary) {
          const relevantCC = [...healerSummary.ccInstances]
            .filter(
              (cc) =>
                cc.atSeconds <= deathTime &&
                cc.atSeconds + cc.durationSeconds >= deathTime - 12,
            )
            .sort((a, b) => b.atSeconds - a.atSeconds)[0];
          if (relevantCC) {
            // The caster is on the opposite side from the dying healer: a
            // friendly death means an enemy cast it, and vice versa.
            const ccSide = isFriendlyDeath ? "enemy" : "friendly";
            killSeqEntries.push({
              timeSeconds: relevantCC.atSeconds,
              label: "[HEALER CC]",
              text: `${pid(dyingHealer.name)} (${specToString(dyingHealer.spec)}) ← ${relevantCC.spellName} (by ${actorLabel(relevantCC.sourceName, ccSide)})`,
            });
          }
        }
      }

      // 2. Enemy CD active
      if (isFriendlyDeath) {
        const activeBurst = enemyCDTimeline.alignedBurstWindows.find(
          (w) => w.fromSeconds <= deathTime && w.toSeconds >= deathTime - 12,
        );
        if (activeBurst) {
          // F-L7 (triage sync-burst): each CD at its own cast second — the
          // line is stamped at the window's first second, and a bare list read
          // as "everything popped then" (ba8c0510 0:21: Ray of Frost was 0:39).
          // fact9 D4: only what was already pressed at the death — a member
          // of the window cast after it is no cooldown of this kill (the
          // fallback below clips the same way; 066572a4 1:00: Ultimate
          // Penitence @1:02 and Volley @1:07 under a 1:00 death)
          const cdNames = activeBurst.activeCDs
            .filter((c) => c.castSeconds <= deathTime)
            .map((c) =>
              Math.floor(c.castSeconds) === Math.floor(activeBurst.fromSeconds)
                ? c.spellName
                : `${c.spellName} @${fmtTime(c.castSeconds)}`,
            )
            .join(", ");
          killSeqEntries.push({
            timeSeconds: activeBurst.fromSeconds,
            label: "[ENEMY CD]",
            text: `${cdNames} active`,
          });
        } else {
          const individualCDs = enemyCDTimeline.players.flatMap((p) =>
            p.offensiveCDs.filter(
              (cd) =>
                // a press the game refused was never active (T29, codex
                // T29-1b #2)
                !cd.refusedAtPress &&
                cd.castTimeSeconds <= deathTime &&
                cd.castTimeSeconds >= deathTime - 15,
            ),
          );
          if (individualCDs.length > 0) {
            const latest = [...individualCDs].sort(
              (a, b) => b.castTimeSeconds - a.castTimeSeconds,
            )[0];
            killSeqEntries.push({
              timeSeconds: latest.castTimeSeconds,
              label: "[ENEMY CD]",
              text: `${latest.spellName} active`,
            });
          }
        }
      }

      // 3. Defensive available but unused (only for friendly deaths)
      if (isFriendlyDeath) {
        const dyingUnit = friends.find((f) => f.name === firstDeath.name);
        if (dyingUnit) {
          const allFriendlyCDs = [
            ...ownerCDs.map((cd) => ({ player: owner, cd })),
            ...teammateCDs.flatMap((t) =>
              t.cds.map((cd) => ({ player: t.player, cd })),
            ),
          ];
          const unusedDefensives = allFriendlyCDs.filter(({ player, cd }) => {
            if (cd.tag !== "Defensive") return false;
            // fact9 D17: a heal is no defensive left unused
            if (isNotMajorDefensive(cd.spellId)) return false;
            // an Aura Mastery that is no wall in its holder's hand this round
            // — the silence / interrupt immunity — is no defensive left
            // unused at a death (`isNoWallButtonOf`, ruling R53; assembly
            // review 80-PIPE-170c-B156, the reader sweep)
            if (
              isNoWallButtonOf(cd.spellId, player, {
                startTime: matchStartMs,
                endTime: matchStartMs + matchEndSeconds * 1000,
              })
            )
              return false;

            // Relevant if it was the dying player's OWN cooldown, or it can
            // actually reach them.
            //
            // GH #28 (2026-08-22): this used to read
            // `isDyingPlayer || isExternal || isHealerSpec(player.spec)`, and
            // the middle term is dead code (`cd.tag === "External"` — no spell
            // carries that tag, see cooldowns.ts's own note). So the live rule
            // was "every defensive of every healer", which printed
            // `[DEFENSIVE AVAILABLE] 1(HPriest): Desperate Prayer available but
            // unused` one second before a TEAMMATE's death — a self-heal
            // offered as the answer to somebody else's kill. canHelpAnotherUnit
            // is the official-data predicate for that (and it revives the
            // intent of the dead `isExternal` branch: a DPS teammate's Rallying
            // Cry / Anti-Magic Zone now qualifies, which the healer-only rule
            // silently dropped).
            // F20 D1: and never the dying player's own ally-only external
            // (Blessing of Sacrifice cannot target its caster) — one
            // predicate with cd-hoarded / [DEATH] Unused.
            const isDyingPlayer = player.name === dyingUnit.name;
            if (!cdHelpsRecipient(cd, isDyingPlayer)) return false;
            // T24 ruling R05: Feign Death without Survival Tactics is no
            // save — one predicate with [DEATH] Unused
            if (!cdIsDeathSaveOf(cd, player as ICombatUnit)) return false;
            // a row owned on the spec baseline alone (never pressed this
            // round) is cd-hoarded's only (ruling P-W6) — not "available but
            // unused" here, where no CC / usability gate stands behind it
            if (cd.baselineOnly) return false;
            // …and a positional wall (Darkness' zone) only when its holder
            // stood within reach of the dying player — the 2026-07-30 ruling;
            // one predicate with cd-hoarded (F-MC1). Without it the retag of
            // Darkness as a Defensive printed "Darkness available but unused"
            // at a teammate's death wherever the Demon Hunter stood (605-file
            // capture: 9 of the 20 new lines).
            if (
              !isDyingPlayer &&
              !positionalWallReaches(
                cd.spellId,
                player as ICombatUnit,
                dyingUnit as ICombatUnit,
                matchStartMs + deathTime * 1000,
              )
            )
              return false;

            // …and a defensive cast ON AN ENEMY (Touch of Karma) only with a
            // living enemy in its reach — cd-hoarded's predicate (codex
            // round 6 on F-W6)
            if (
              !enemyTargetReaches(
                cd.spellId,
                player as ICombatUnit,
                enemies as ICombatUnit[],
                matchStartMs + deathTime * 1000,
                zoneId,
              )
            )
              return false;

            // …and not a save Forbearance stops for the unit it would land
            // on (review of cd-hoarded F-W6: an unpressed baseline Divine
            // Shield named 10 s after a self Lay on Hands), nor an Ice Block
            // under Hypothermia (FT F22)
            if (
              lockoutDebuffStopsPressAtDeath(
                player as ICombatUnit,
                cd.spellId,
                dyingUnit as ICombatUnit,
                [...friends, ...enemies],
                deathTime,
                matchStartMs,
              )
            )
              return false;
            // …and a school-limited save only when it covered what was
            // killing them — the `[DEATH] (Unused: …)` list's rule
            // (`saveCoversPressureOn`; codex R6C-04 #2: Blessing of
            // Protection offered against an all-magic death)
            if (
              !saveCoversPressureOn(
                cd.spellId,
                dyingUnit as ICombatUnit,
                matchStartMs + deathTime * 1000,
                {
                  sides: params.rosterSides,
                  recordsAttackSpell: documentRecordsAttackSpell([
                    ...friends,
                    ...enemies,
                  ] as ICombatUnit[]),
                },
              )
            )
              return false;
            // Single-source predicate (BACKLOG #18 Minor #3): shares the same
            // judgement as matchTimelineSections' [DEATH] Unused and
            // candidateFindings' death-unused-defensive / external-unused; we
            // no longer compute readyAt by hand.
            if (
              !sayingHeld().ready(
                cdReadinessInTime(cd, deathTime, { target: dyingUnit?.id }),
              )
            )
              return false;
            // T672 (user ruling R234): a button whose school an enemy kick
            // locked inside the lethal window needs one contiguous
            // pressable second, the kick's lock counted with the holder's
            // controls — the [DEATH] Unused list's predicate
            return !kickClosesButtonAtDeath({
              holder: player as ICombatUnit,
              summary: ccTrinketSummaries.find(
                (s) => s.playerName === player.name,
              ),
              hostileIds: enemySourceIds(enemies, params.allUnits ?? []),
              spellId: cd.spellId,
              units: params.allUnits as ICombatUnit[] | undefined,
              matchStartMs,
              deathSeconds: deathTime,
              onSelf: isDyingPlayer,
              targetId: dyingUnit?.id,
              cd,
              say: sayingHeld(),
            });
          });

          if (unusedDefensives.length > 0) {
            const topUnused = [...unusedDefensives]
              .sort((a, b) => b.cd.cooldownSeconds - a.cd.cooldownSeconds)
              .slice(0, roomFor(2));
            topUnused.forEach((u) => {
              // cc-dr F-KS1: the holder's free time just before the death —
              // crisis-external F-D2's `freeBeforeDeathS` (`freeMsBefore`, the
              // same intervals); nothing when no lock started before it
              // FT-T10: asked for the defensive the line names — a
              // kick lockout counts only when it locks that spell's school,
              // and a defensive the holder's pet casts is asked of the pet
              // ("free to press it" is the spell's own free time either way)
              // fact7 D21: a stun counts only against what the game does not
              // let a stunned player press
              // T32: …and clipped to the spell's return from cooldown — a
              // defensive back inside the free stretch was free to press
              // only from then (`freeToPressMsBefore`, the gate's predicate)
              const freeMsBy = (say: Say) =>
                freeToPressMsBefore(
                freeMsBefore(
                  pressBlockedIntervalsForSpells(
                    u.player as ICombatUnit,
                    enemySourceIds(enemies, params.allUnits ?? []),
                    [u.cd.spellId],
                    params.allUnits as ICombatUnit[] | undefined,
                    u.player.name === dyingUnit.name,
                    // T656 (ruling R214): the death line keeps a big
                    // life-saving immunity as pressable through the stun
                    // (「快死时交就是保命」). T659 (R218 / R219): any
                    // other hard control is read per spell as well
                    { lifeSavingCounts: true, hardCcPerSpell: true, say },
                  ),
                  matchStartMs + Math.round(deathTime * 1000),
                ),
                u.cd,
                deathTime,
                { target: dyingUnit.id },
                say,
              );
              const freeNoteOf = (freeMs: number | undefined) =>
                freeMs === undefined
                  ? ""
                  : // "to press it", not bare "free": this is the named
                    // spell's own free time (a lockout on another school
                    // does not count), where death-setup's
                    // `freeBeforeDeathS` is the unit's free time for any
                    // cast — the same words on both read as one number
                    // (review 40-FT-54)
                    ` (free to press it for the last ${(Math.round(freeMs / 100) / 10).toFixed(1)}s before the death)`;
              const freeNote = toldOf((say) => freeNoteOf(freeMsBy(say))) ?? "";
              // Advice repair 02 (C4): the button was pressed and the
              // ledger reads it available ever since — say which use this is
              const pressedAt = lastPressBehindAvailability(
                u.cd,
                deathTime,
                { target: dyingUnit.id },
                sayingHeld(),
              );
              const pressedNote =
                pressedAt === undefined
                  ? ""
                  : defensiveAvailableAfterPressNote(
                      fmtTime(pressedAt.atSeconds),
                      pressedAt.atLatest,
                    );
              // N3: the recorder pressed this button in the lethal window
              // and the game refused it — the `[REJECTED]` line says so, and
              // "unused" beside it read as never tried. Only the recorder's
              // refusals are in the log, and only printed lines are named.
              const refusedNote =
                u.player.id !== owner.id
                  ? ""
                  : defensiveAvailableRefusedNote(
                      (params.rejectRunsPrinted ?? [])
                        .filter(
                          (run) =>
                            rejectRunTouchesLethalWindow(
                              run.fromSeconds,
                              run.toSeconds,
                              deathTime,
                            ) &&
                            isPressOfCooldown(
                              {
                                spellId: run.spellId,
                                logLine: {
                                  event: LogEvent.SPELL_CAST_SUCCESS,
                                  timestamp: unitLogEpochMs(owner),
                                },
                              },
                              u.cd.spellId,
                              u.cd.spellName,
                              talentReplacementsOf(owner),
                              owner,
                            ),
                        )
                        .map((run) => ({
                          atMss: fmtTime(run.fromSeconds),
                          spellName: run.spellName,
                          count: run.count,
                          why: rejectRunWhy(run),
                        })),
                    );
              // a self-only wall a talent lets its holder put on an ally
              // says so when the death is another unit's (user ruling
              // 2026-10-27 — the gate reads it back)
              const reachNote =
                u.player.name !== dyingUnit.name
                  ? allyReachTalentNote(u.cd)
                  : undefined;
              killSeqEntries.push({
                timeSeconds: Math.max(0, deathTime - 1),
                label: "[DEFENSIVE AVAILABLE]",
                text: `${pid(u.player.name)}: ${u.cd.spellName}${reachNote ? ` (${reachNote})` : ""} available but unused${freeNote}${refusedNote}${pressedNote}`,
              });
            });
          }
        }
      }

      // 4. Kill source
      const dyingUnit = isFriendlyDeath
        ? friends.find((f) => f.name === firstDeath.name)
        : enemies.find((e) => e.name === firstDeath.name);
      if (dyingUnit) {
        const topSources = getTopDamageSourcesInWindow(
          dyingUnit,
          matchStartMs + deathTime * 1000,
          5000,
          3,
          params.playerIdMap,
          params.enemyIdMap,
          params.summonOwners,
          params.unitNames,
          params.rosterSides,
          // the full units this block holds; `allUnits` entries may carry
          // only an id and an owner (codex 85-tk-L7-T375-1 #1: a split's
          // holder read off them had no damageIn)
          // (a pet holder — Soul Link's Sayaad — is read off `allUnits`
          // only when it carries its rows)
          (id) =>
            friends.find((u) => u.id === id) ??
            enemies.find((u) => u.id === id) ??
            (params.allUnits as readonly Partial<ICombatUnit>[] | undefined)
              ?.filter(
                (u): u is ICombatUnit =>
                  u.id === id && Array.isArray(u.damageIn),
              )
              .at(0),
          // T629: the [REFLECTED] allocator's direct-return absorbs, over
          // the units the [REFLECTED] lines read (`_allUnits`)
          reflectedReturnAbsorbOwnIds(
            (params.allUnits as readonly ICombatUnit[] | undefined) ?? [
              ...friends,
              ...enemies,
            ],
            params.matchStartMs,
          ),
          // T675 (ruling R235): the dispel-returned copies — caster,
          // dispeller and the unit it came off are players; the full ones
          // this block holds (`allUnits` entries may carry only an id)
          dispelReturnedRuns([...friends, ...enemies] as ICombatUnit[]),
        );
        // Reliability round 3 N13 (7d1f): "Killer" was the largest 5 s source
        // (a 93k Scorch 2 s earlier) while the last half second was DK + pets.
        // The killing blow is the overkill hit — the same evidence
        // `nonPlayerUnitKill` reads — and the largest source is named as such.
        // a split overkill row's attacker is the hit on its link holder,
        // a player of either side (`attackerBlowFor`)
        const blow = playerKillingBlow(
          dyingUnit,
          matchStartMs + deathTime * 1000,
          (id) => [...friends, ...enemies].find((u) => u.id === id),
        );
        if (topSources.length > 0) {
          const blowPart = blow
            ? `killing blow: ${damageEventLabel(blow, params.playerIdMap, params.enemyIdMap, params.summonOwners)}; `
            : "";
          killSeqEntries.push({
            timeSeconds: deathTime,
            label: "[KILL]",
            // an ENEMY death through the enemy roster: `pid` maps friendly
            // units only and fell back to the bare (often CJK / Cyrillic)
            // character name — 433 [KILL] lines on the 605-file slice
            // (found 2026-09-26, reliability leftovers batch 12)
            text: `${actorLabel(firstDeath.name, isFriendlyDeath ? "friendly" : "enemy")} (${firstDeath.spec}) dead (${blowPart}most damage in final 5s: ${topSources[0]})`,
          });
        }
      }

      if (killSeqEntries.length > 0) {
        lines.push("");
        lines.push("KILL SEQUENCE");
        killSeqEntries
          .sort((a, b) => a.timeSeconds - b.timeSeconds)
          .forEach((e) => {
            lines.push(
              `${fmtTime(e.timeSeconds)}  ${e.label.padEnd(22)} ${e.text}`,
            );
          });
      }
    }
  }

  return lines;
}

/**
 * The owning player of a summon (totem / pet / guardian) that produced an
 * event — **the one predicate** behind every `(by X's pet)` credit the prompt
 * renders (GH #99, 2026-09-20).
 *
 * `sourceId` (the event's own source GUID) is the key. Resolving by the unit
 * NAME cannot work: both teams field same-named summons, so with a shaman on
 * each side `find` returned whichever "Capacitor Totem" the unit table held
 * first — 48 lines across 16 of the 309 prompts in the 2026-09-15 Opus
 * baseline credited the wrong side, including `3(EShaman) ← Capacitor Totem
 * (by 3(EShaman)'s pet)`, a teammate rendered as stunning his own team.
 *
 * The name path survives only for documents stored without a source id, and
 * then only under `side`: a CC that landed on our team can only have come from
 * an enemy-owned summon, so the same-side filter is what keeps the fallback
 * from reproducing the bug. Callers with no side (the `[KICK]` lines) pass
 * none and accept either roster — for them the GUID is the only exact key.
 */
export function resolveSummonOwner(params: {
  allUnits?: ICombatUnit[];
  friends: ICombatUnit[];
  enemies?: ICombatUnit[];
  /** The summon's unit name, used only by the no-id fallback. */
  name: string;
  sourceId?: string;
  /** Restrict the name fallback to the side that could have cast it. */
  side?: "friendly" | "enemy";
}): ICombatUnit | undefined {
  const { allUnits, friends, enemies, name, sourceId, side } = params;
  const roster = [...friends, ...(enemies ?? [])];
  // a known summon GUID is final — its owner or nothing, never the name path
  if (
    sourceId &&
    allUnits?.some((u) => u.id === sourceId && Boolean(u.ownerId))
  )
    return summonOwnerById(allUnits, sourceId, roster);
  const allowed =
    side === undefined
      ? roster
      : side === "friendly"
        ? friends
        : (enemies ?? []);
  for (const pet of allUnits ?? []) {
    if (pet.name !== name || !pet.ownerId) continue;
    const owner = allowed.find((u) => u.id === pet.ownerId);
    if (owner) return owner;
  }
  return undefined;
}
