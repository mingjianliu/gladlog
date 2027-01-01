/**
 * kick-priority — GH #78 (2026-09-12, user "Ok" to start): the tutorial rules
 * say "the enemy healer finished a heal on your kill target and nobody
 * pressed the kick"; the archive said kick AVAILABILITY cannot be the
 * predicate (69 % of completed enemy hardcasts had a kick off cooldown, 38 per
 * round). So the decision point is narrow and target-referenced:
 *
 *   an enemy HEALER hardcast, started INSIDE one of our kill windows
 *   (`computeOffensiveWindows`), on a target the window names, while that
 *   target sat at ≤ KICK_PRIORITY_TARGET_HP_PCT (gridHpPct at the rendered
 *   second) — and, for each friendly with an interrupt, whether pressing it
 *   was actually possible: off cooldown (`computeEnemyInterruptAvailability`
 *   run on the friendly), not locked out (`buildCannotCastIntervals`), and
 *   inside the kick's OFFICIAL range (`spellRangeYards`, DB2 SpellRange —
 *   melee 5 yd + hitbox slack, ranged with line of sight via
 *   `canReachTargetAt`).
 *
 * Both outcomes of the cast are points: completed (the heal landed — the
 * `healAmount` is the SPELL_HEAL the healer put on the target right after
 * the cast) and interrupted (someone kicked it). The archive probe contrasts
 * the two (did the kill target die within 10 s); the product accuses only
 * the completed ones where the OWNER was feasible.
 *
 * The thresholds are hypotheses, not facts (skill: 用户给的数字是假设):
 * the probe reports sensitivity; the product keys on the constants here.
 */
import { MENU_TYPES } from "../../context/promptCarrierGrammar";
import { hardcastHealSpell } from "../../data/kickPriorityHealSpells";
import { getEnglishSpellName } from "../../data/spellEffectData";
import { MELEE_RANGE_YD, spellRangeYards } from "../../data/spellReach";
import {
  cannotCastIntervalsForSpells,
  enemySourceIds,
} from "../../utils/cannotCastIntervals";
import { castingLockIntervalsOf } from "../../utils/castingLocks";
import { gridHpPct, isHealerSpec } from "../../utils/cooldowns";
import {
  interruptCasterAt,
  interruptCooldownRemainingMs,
  interruptForUnit,
  interruptReadySinceMs,
} from "../../utils/enemyInterrupts";
import {
  distanceBetween,
  getUnitPositionAtTime,
} from "../../utils/losAnalysis";
import {
  computeOffensiveWindows,
  type IOffensiveWindow,
  windowsAt,
} from "../../utils/offensiveWindows";
import { RUN_SPEED_YD_S } from "../../utils/positionSampling";
import { LOS_SWEEP_GAP_MS } from "../../utils/positionSampling";
import { recordProductionFailure } from "../../utils/productionDiagnostics";
import { fmtTime, toRenderSecond } from "../../utils/renderGrid";
import {
  canReachTargetAt,
  rootIntervalsOf,
} from "../../utils/rootReachability";
import { roundEndMs } from "../../utils/roundEnd";
import {
  RANGE_HITBOX_SLACK_YD,
  spellRangeForCaster,
} from "../../utils/spellRange";
import {
  MAYBE,
  PROVEN,
  type Say,
  stackOn,
  STANDING,
} from "../../utils/stackReadiness";
import {
  interruptImmuneWindowAt,
  interruptImmuneWindows,
} from "../../utils/talentBehaviors";
import { firstDeathMs } from "../../utils/unitDeath";
import { petFunctionOf } from "../../utils/warlockPet";
import { roomFor } from "../../utils/wholeLists";
import { accusing } from "../accusedButtons";
import { fmtFactNum as fmt, fmtFactTime } from "../factFormat";
import { type PhrasePart, renderPhraseEn } from "../phraseParts";
import type { AccusedButton, CandidateEvent } from "../types";

/** The kill target must be at or below this HP (rendered-second grid) when
 * the heal starts for the cast to be "the heal that mattered". Hypothesis. */
export const KICK_PRIORITY_TARGET_HP_PCT = 50;
/** A completed cast shorter than this was not reactable (instant-ish, or a
 * haste-shortened flash the kicker could not have seen). Hypothesis. */
export const KICK_PRIORITY_MIN_CAST_S = 1.0;
/** A "completed cast" longer than this is a mis-pair (a cancelled start
 * followed by a proc-instant SUCCESS of the same spell has no CAST_START of
 * its own): no arena heal hardcast runs this long. */
export const KICK_PRIORITY_MAX_CAST_S = 4;
/** Melee kicks: the feasibility question is "could this player have closed
 * to the healer within the cast", not "were they in 5 yd when it started" —
 * a rogue Shadowsteps, a DH Fel Rushes, everyone runs 7 yd/s for 1.2 s.
 * Corpus-calibrated (kickPriorityOutcomeProbe, 21,101 archive files,
 * 2026-09-12): distance kicker→healer at cast start for LANDED melee kicks,
 * n=909 — p50 8.0 yd, p90 22.8 yd, p95 27.1 yd. The official 5 yd + a 3 yd
 * hitbox slack covered only 50 % of kicks that actually landed, so it was
 * calling half of all real melee kicks "impossible". 20 yd ≈ the p85; a
 * melee kicker further than this at cast start is not accused. Ranged
 * kicks keep their official range (their p90s sit at 0.9× the SpellRange
 * value, i.e. sample staleness only). */
export const KICK_MELEE_REACH_YD = 20;
/** Codex round-1 (2026-09-12, conceded): a fixed 20 yd licenses accusing a
 * melee who could not have arrived inside a 1 s cast. Reach is therefore
 * scaled by the cast: base envelope + run speed × cast duration, capped at
 * KICK_MELEE_REACH_YD (gap closers beyond that are not demonstrated).
 * Base 8 yd = the p50 of landed melee kicks (model centres + hitbox). */
export const KICK_MELEE_BASE_YD = 8;
export const KICK_RUN_SPEED_YD_S = RUN_SPEED_YD_S;

/**
 * A melee kicker's reach for a cast: the run envelope when they could run at
 * all, and only the kick's own range + hitbox slack when they could not
 * (rooted / locked for the whole stretch) — KICK_MELEE_BASE_YD is the p50 of
 * landed kicks measured at cast START, movement included, so it is not a
 * standing reach (codex, W1a 2026-09-26). `range - baseRange` keeps the
 * kicker's range talents.
 */
export function meleeKickReachYd(
  runS: number,
  range: number,
  baseRange: number,
): number {
  if (runS <= 0) return range + RANGE_HITBOX_SLACK_YD;
  return (
    Math.min(
      KICK_MELEE_REACH_YD,
      KICK_MELEE_BASE_YD + KICK_RUN_SPEED_YD_S * runS,
    ) +
    (range - baseRange)
  );
}
/** The kicker must have been free to act for at least this long inside the
 * cast (not the whole cast): a lockout that expires 50 ms before the heal
 * lands is not an opportunity (codex round-1). */
export const KICK_MIN_FREE_S = 0.5;
/** A cast that neither completed nor was interrupted within this is a
 * cancel / fake-cast, not a decision point. */
const CAST_PAIR_MAX_MS = 10_000;
/** SPELL_HEAL from the healer on the target within this after SPELL_CAST_SUCCESS. */
const HEAL_LAND_PAIR_MS = 500;
/**
 * Of the kill windows a heal cast started in (`startS` inside), the one whose
 * target was lowest at the cast, at or under `hpGate`; undefined when none.
 * Two targets' windows can overlap, and the first in list order alone made
 * the answer depend on how the windows sort (fact3, 605: 49643222 2:30 — a
 * Flash Heal on the 46 % hunter, inside both the hunter's span and the
 * priest's, was judged on the priest's 2:04 span until a Phase Shift cut
 * moved that span after the hunter's).
 */
export function lowestTargetWindowAt<
  W extends { targetUnitId: string; fromSeconds: number; toSeconds: number },
>(
  windows: readonly W[],
  startS: number,
  hpGate: number,
  hpOf: (targetUnitId: string) => number | null | undefined,
): { w: W; hp: number } | undefined {
  let pick: { w: W; hp: number } | undefined;
  for (const w of windows) {
    if (startS < w.fromSeconds || startS > w.toSeconds) continue;
    const hp = hpOf(w.targetUnitId);
    if (hp == null || hp > hpGate) continue;
    if (!pick || hp < pick.hp) pick = { w, hp };
  }
  return pick;
}

/**
 * How many casts of `sid` the heal pairing of a hardcast that finished at
 * `endMs` sums: the hardcast itself plus every later SPELL_CAST_SUCCESS of
 * the same spell inside the window the SPELL_HEAL rows are paired in
 * (`(endMs, endMs + HEAL_LAND_PAIR_MS]`). SPELL_HEAL names no cast, so an
 * instant cast of the same heal right behind the hardcast is summed into
 * `healAmount` and can only be counted, not separated (triage kick-priority
 * F-P4).
 */
export function healCastsPaired(
  successes: ReadonlyArray<{
    spellId?: string | null;
    logLine: { timestamp: number };
  }>,
  sid: string,
  endMs: number,
): number {
  let n = 1;
  for (const c of successes)
    if (
      c.spellId === sid &&
      c.logLine.timestamp > endMs &&
      c.logLine.timestamp <= endMs + HEAL_LAND_PAIR_MS
    )
      n++;
  return n;
}
export const KICK_PRIORITY_CAP = 2;

export interface KickPriorityFriend {
  id: string;
  name: string;
  kickSpellId: string;
  kickSpellName: string;
  /** 0 = ready at cast start. */
  cdRemainingS: number;
  /** The friendly never cast this interrupt before the cast (#88: "ready"
   * here is an assumption, not an observation). */
  neverObserved: boolean;
  /** The friendly had less than KICK_MIN_FREE_S of castable time inside the
   * cast (cannot-cast intervals subtracted). */
  locked: boolean;
  distanceYd: number | null;
  /** In official range (melee: + slack; ranged: with line of sight); null =
   * no position sample / unknown map. */
  inRange: boolean | null;
  feasible: boolean;
  /** Completed casts: still castable and in reach inside the ACTUAL cast
   * (start → landing), not only the nominal one. Accusations need both. */
  reachableBeforeLanding: boolean;
  /** A melee kicker who was castable but rooted for the whole cast: the run
   * budget is zero, so the reach collapsed to kick range + slack (triage
   * kick-priority F-P2). */
  rootedThroughCast: boolean;
  /** Set when the kick is the friend's pet's (GH #180 / T26 ruling R04):
   * the pet that throws it, by kind ("Felhunter", `petFunctionOf`) — its
   * logged name is a random one — else "pet". `distanceYd` is the pet's. */
  kickerPet?: string;
  /** This kicker's interrupt range (official + their range talents); null
   * when unknown. */
  rangeYd: number | null;
  /** Melee kicks only, and only when the feasibility tests leaned on it: the
   * run envelope from the cast start (the smaller of the nominal-cast and
   * the before-landing one when both ran) for a kicker who stood outside the
   * kick's standing reach. null for a ranged kick, without a position
   * sample, for a kicker already inside range + hitbox slack, and for one
   * rooted through the cast (triage kick-priority F-P3). */
  reachYd: number | null;
  /** Seconds the kick had been off cooldown at the cast start; null when it
   * was never observed before the cast, or not ready (triage kick-priority
   * F-P5, ruling A′3). */
  kickReadyForS: number | null;
  /** with the action stack on: could they still, counting nothing nobody can
   * tell (`couldKick` under `PROVEN`) */
  proven?: boolean;
  /** …and where they could not: is the reason (`refusalOf`) shown, or is it
   * the ledger's on something nobody can tell */
  refusalProven?: boolean;
  /** …and that the unit could not have, for one reason or another */
  couldNotProven?: boolean;
}

/** The kick this cast could have been answered with, before it landed. */
const couldKick = (f: KickPriorityFriend): boolean =>
  f.feasible && f.reachableBeforeLanding;
const kickOf = (f: KickPriorityFriend, name: string, atS: number) => ({
  holderId: f.id,
  spellId: f.kickSpellId,
  name,
  atS,
  proven: f.proven === true,
});

export interface IKickPriorityPoint {
  healerId: string;
  healerName: string;
  spellId: string;
  spellName: string;
  castStartS: number;
  castEndS: number;
  durationS: number;
  outcome: "completed" | "interrupted";
  interruptedById: string | null;
  interruptedByName: string | null;
  targetId: string;
  targetName: string;
  /** gridHpPct of the kill target at the rendered second of the cast start. */
  targetHpPct: number;
  /** Completed only: SPELL_HEAL of this cast that landed on the kill target
   * (0 when it healed someone else or was fully overhealed — a fact, not an
   * inclusion rule: SPELL_CAST_START carries no destination in the log, so
   * neither arm can be conditioned on the heal's target). */
  healAmount: number;
  /** Completed only: who received this cast when it was not the kill target
   * (largest SPELL_HEAL recipient), null when it landed on the target or
   * nothing landed. */
  healOtherName: string | null;
  healOtherAmount: number;
  /** How many casts of this spell the amounts above sum: 1, plus every
   * SPELL_CAST_SUCCESS of it by the healer inside the heal pairing window
   * after the hardcast finished — an instant cast of the same heal half a
   * second behind it lands in the same window and cannot be told apart
   * (triage kick-priority F-P4: b711d4ac, 292k read as one cast was two). */
  healCasts: number;
  windowFromS: number;
  windowToS: number;
  /** what the kill window stands on (`IOffensiveWindow.defensesDown`) */
  defensesDown?: AccusedButton[];
  friends: KickPriorityFriend[];
}
const sayKey = (say: Say) =>
  say === STANDING ? "standing" : say === PROVEN ? "proven" : "maybe";

interface UnitLike {
  id: string;
  name: string;
  ownerId: string;
  info?: unknown;
  spec: number;
  castStartEvents?: any[];
  spellCastEvents: any[];
  petSpellCastEvents?: ReadonlyArray<{
    spellId: string;
    logLine: { event: string; timestamp: number };
  }>;
  actionIn: any[];
  healOut: any[];
  advancedActions: any[];
}

export function kickPriorityDecisionPoints(
  friends: any[],
  enemies: any[],
  combat: {
    startTime: number;
    endTime: number;
    startInfo?: { zoneId?: string };
    units?: Record<string, any>;
  },
  overrides?: {
    targetHpPct?: number;
    /** "table" (product): a cast qualifies iff its spell is in
     * data/kickPriorityHealSpellsGenerated.json; "bootstrap" (the archive probe
     * that GENERATES that table): the outcome-dependent per-round rule — a
     * spell this healer completed ≥ 1 s somewhere in the round with a
     * SPELL_HEAL landing. Never use bootstrap for a product or A/B build. */
    eligibility?: "table" | "bootstrap";
  },
): IKickPriorityPoint[] {
  const out: IKickPriorityPoint[] = [];
  const hpGate = overrides?.targetHpPct ?? KICK_PRIORITY_TARGET_HP_PCT;
  const friendPlayers = (friends as UnitLike[]).filter((f) => f.info);
  const enemyPlayers = (enemies as UnitLike[]).filter((e) => e.info);
  if (friendPlayers.length === 0 || enemyPlayers.length === 0) return out;
  const startMs = combat.startTime;
  // the round's end (`roundEndMs`: a Solo Shuffle round's ending death,
  // else the log's end)
  const roundEndAt = roundEndMs(combat as never);
  const rel = (ms: number) => (ms - startMs) / 1000;
  const zoneId = combat.startInfo?.zoneId;
  const friendIds = new Set(friendPlayers.map((f) => f.id));
  const units: UnitLike[] = Object.values(combat.units ?? {});
  // the friend's cannot-cast sources include enemy pets and totems (triage
  // 2026-09-29 H23)
  const cannotCastSrcIds = enemySourceIds(enemyPlayers, units);
  const friendPetIds = new Set(
    units.filter((u) => !u.info && friendIds.has(u.ownerId)).map((u) => u.id),
  );
  const isFriendlySource = (id: string) =>
    friendIds.has(id) || friendPetIds.has(id);

  let windows: Array<{
    targetUnitId: string;
    fromSeconds: number;
    toSeconds: number;
    defensesDown?: AccusedButton[];
    backAtEnd?: IOffensiveWindow["backAtEnd"];
  }>;
  try {
    windows = computeOffensiveWindows(
      enemyPlayers as never,
      friendPlayers as never,
      combat as never,
    );
  } catch {
    recordProductionFailure("kickPriority.offensiveWindows");
    return out;
  }
  if (windows.length === 0) return out;
  const enemyById = new Map(enemyPlayers.map((e) => [e.id, e]));
  const healers = enemyPlayers.filter((e) => isHealerSpec(e.spec as never));
  const lockedCache = new Map<string, Array<{ from: number; to: number }>>();
  const rootedCache = new Map<string, Array<{ from: number; to: number }>>();
  // Talent impact audit 2026-09-26: a healer carrying an interrupt-immunity
  // aura (official DB2 aura 77 mechanic 26, or a full school immunity —
  // Spiritwalker's Aegis 378078, Zen Focus Tea, Precognition, Obsidian
  // Mettle's Obsidian Scales, Unending Resolve …) cannot be kicked, so no
  // one "could have kicked" that cast. `interruptImmuneWindows` reads the
  // same official table the CC-immunity predicates read, plus the Spirit of
  // Redemption form (F16 retest idx 42); Obsidian Scales needs Obsidian
  // Mettle (GH #168).
  const immuneCache = new Map<
    string,
    ReturnType<typeof interruptImmuneWindows>
  >();
  const interruptImmuneAt = (u: UnitLike, ms: number): boolean => {
    let iv = immuneCache.get(u.id);
    if (!iv) {
      try {
        iv = interruptImmuneWindows(u as never, combat);
      } catch {
        recordProductionFailure("kickPriority.interruptImmunity");
        iv = [];
      }
      immuneCache.set(u.id, iv);
    }
    return interruptImmuneWindowAt(iv, ms) !== undefined;
  };
  const cannotCastOf = (f: UnitLike, say: Say) => {
    const key = `${f.id}|${sayKey(say)}`;
    let iv = lockedCache.get(key);
    if (!iv) {
      try {
        // CC from enemies, plus the friend's own casting locks (Bladestorm,
        // Ice Block, Dispersion …) — Pummel stays free in Bladestorm for an
        // Unrelenting Onslaught holder (castingLockIntervalsOf). Talent
        // impact audit 2026-09-26.
        const kit = interruptForUnit(f as never);
        iv = [
          // FT-T10: a kick lockout counts only when it locks the
          // school of this friend's interrupt (no kit → every lockout).
          // A pet's interrupt (`interruptForUnit` returns one only when the
          // pet was seen casting it) is asked of the PET: the Warlock's stun
          // does not lock Spell Lock, the Felhunter's does. The friend's own
          // casting locks below and the roots of the run budget stay the
          // friend's.
          ...cannotCastIntervalsForSpells(
            f as never,
            cannotCastSrcIds,
            kit ? [kit.spellId] : undefined,
            units as never,
            undefined,
            say,
          ),
          ...castingLockIntervalsOf(f as never, combat, kit?.spellId),
        ];
      } catch {
        recordProductionFailure("kickPriority.friendlyBlocks");
        iv = [];
      }
      lockedCache.set(key, iv);
    }
    return iv;
  };
  /** The kick's cannot-cast intervals as thrown by `kicker`: the friend's
   * own (`cannotCastOf`), or — for a pet's kick — the CC and kick lockouts
   * on THAT pet alone (`cannotCastIntervalsForSpells` asked of the pet) plus
   * the pet's own casting locks — the reading the enemy-interrupt side takes
   * (`castBlockingAuraAt(pet)`). Asked of the friend, the reading keeps only
   * what stops every pet that ever cast the spell this round: a dead
   * Felhunter's empty list erased its replacement's stun (codex review of
   * batch B10, T26). The owner's own locks are not the pet's: on the 605
   * capture 82 of 720 pet Spell Locks went out under an owner stun, fear,
   * horror, polymorph or silence (30 with the block >= 500 ms old, no command
   * logged) and one under the owner's Hex (scan5 t26petLock; T26 attempt 5,
   * assembly review of batch B21 P2: a Hexed Warlock's free Felhunter read
   * "locked"). */
  const kickerBlockedCache = new Map<
    string,
    Array<{ from: number; to: number }>
  >();
  const kickBlockedOf = (
    f: UnitLike,
    kicker: UnitLike | undefined,
    kitSpellId: string,
    say: Say,
  ): Array<{ from: number; to: number }> => {
    if (!kicker || kicker === f) return cannotCastOf(f, say);
    const key = `${f.id}|${kicker.id}|${sayKey(say)}`;
    let iv = kickerBlockedCache.get(key);
    if (!iv) {
      try {
        iv = [
          ...cannotCastIntervalsForSpells(
            kicker as never,
            cannotCastSrcIds,
            [kitSpellId],
            units as never,
            undefined,
            say,
          ),
          ...castingLockIntervalsOf(kicker as never, combat, kitSpellId),
        ];
      } catch {
        recordProductionFailure("kickPriority.kickerBlocks");
        iv = [];
      }
      kickerBlockedCache.set(key, iv);
    }
    return iv;
  };
  /** Roots on the unit (`rootIntervalsOf`), ms — castable, but no running
   * (reliability round 3 W1a, 6954: a Retribution Paladin rooted through the
   * whole heal was granted 16 yd of run). */
  const rootedOf = (f: UnitLike) => {
    let iv = rootedCache.get(f.id);
    if (!iv) {
      try {
        iv = rootIntervalsOf(f as never, combat).map((x) => ({
          from: startMs + x.fromS * 1000,
          to: startMs + x.toS * 1000,
        }));
      } catch {
        recordProductionFailure("kickPriority.roots");
        iv = [];
      }
      rootedCache.set(f.id, iv);
    }
    return iv;
  };
  /** The LONGEST CONTINUOUS stretch of seconds inside [a, b] outside the
   * blocked intervals (overlaps merged). Codex round-2 (2026-09-12): summing
   * fragments let a 1.5 s stun inside a 2 s cast count as "0.5 s free" while
   * the reach budget still assumed 2 s of running. The castable stretch
   * (cannot-cast) decides `locked`; the runnable one (cannot-cast ∪ roots)
   * the melee run budget — a conservative stand-in for accumulated movement,
   * never over-crediting it (codex, W1a 2026-09-26). */
  const longestOutside = (
    iv: Array<{ from: number; to: number }>,
    a: number,
    b: number,
  ): number => {
    const clipped = iv
      .map((x) => [Math.max(x.from, a), Math.min(x.to, b)] as [number, number])
      .filter(([x, y]) => y > x)
      .sort((p, q) => p[0] - q[0]);
    // merge, then walk the gaps between merged blocked intervals
    const merged: Array<[number, number]> = [];
    for (const [x, y] of clipped) {
      const last = merged[merged.length - 1];
      if (last && x <= last[1]) last[1] = Math.max(last[1], y);
      else merged.push([x, y]);
    }
    let best = 0;
    let cursor = a;
    for (const [x, y] of merged) {
      best = Math.max(best, x - cursor);
      cursor = Math.max(cursor, y);
    }
    best = Math.max(best, b - cursor);
    return Math.max(0, best / 1000);
  };
  const eligibility = overrides?.eligibility ?? "table";
  /** BOOTSTRAP ONLY (see overrides.eligibility): the old per-round rule, kept
   * so the archive probe can generate the corpus table without importing it. */
  const perRoundCache = new Map<string, Map<string, number>>();
  const perRoundSpells = (h: UnitLike): Map<string, number> => {
    let set = perRoundCache.get(h.id);
    if (set) return set;
    set = new Map<string, number>();
    const st = (h.castStartEvents ?? []).filter(
      (e) => e.logLine.event === "SPELL_CAST_START",
    );
    const su = h.spellCastEvents.filter(
      (e) => e.logLine.event === "SPELL_CAST_SUCCESS",
    );
    const healingIds = new Set<string>(
      (h.healOut ?? [])
        .filter((x) => x.logLine.event === "SPELL_HEAL")
        .map((x) => String(x.spellId)),
    );
    for (let j = 0; j < st.length; j++) {
      const a = st[j];
      const nx = st[j + 1]?.logLine.timestamp ?? Infinity;
      const d = su.find(
        (c) =>
          c.spellId === a.spellId &&
          c.logLine.timestamp >= a.logLine.timestamp &&
          c.logLine.timestamp <=
            Math.min(nx, a.logLine.timestamp + CAST_PAIR_MAX_MS),
      );
      if (!d) continue;
      const dur = (d.logLine.timestamp - a.logLine.timestamp) / 1000;
      if (
        dur >= KICK_PRIORITY_MIN_CAST_S &&
        dur <= KICK_PRIORITY_MAX_CAST_S &&
        healingIds.has(String(a.spellId))
      )
        set.set(String(a.spellId), dur);
    }
    perRoundCache.set(h.id, set);
    return set;
  };
  /** Nominal cast seconds for feasibility, or null when the spell is not an
   * eligible hardcast heal. Product path = the corpus table (outcome-
   * independent per round); bootstrap = per-round observation. */
  const nominalCastS = (healer: UnitLike, sid: string): number | null => {
    if (eligibility === "bootstrap")
      return perRoundSpells(healer).get(sid) ?? null;
    return hardcastHealSpell(sid)?.medianCastS ?? null;
  };

  for (const healer of healers) {
    const starts = (healer.castStartEvents ?? []).filter(
      (e) => e.logLine.event === "SPELL_CAST_START",
    );
    if (starts.length === 0) continue;
    const successes = healer.spellCastEvents.filter(
      (e) => e.logLine.event === "SPELL_CAST_SUCCESS",
    );
    const interrupts = healer.actionIn.filter(
      (a) => a.logLine.event === "SPELL_INTERRUPT",
    );
    for (let i = 0; i < starts.length; i++) {
      const s = starts[i];
      const sMs: number = s.logLine.timestamp;
      const sid: string = s.spellId ?? "";
      const nextStartMs: number = starts[i + 1]?.logLine.timestamp ?? Infinity;
      const hardLimit = Math.min(sMs + CAST_PAIR_MAX_MS, nextStartMs);
      const kick = interrupts.find(
        (a) =>
          a.logLine.timestamp >= sMs &&
          a.logLine.timestamp <= hardLimit &&
          a.extraSpellId === sid,
      );
      const done = successes.find(
        (c) =>
          c.spellId === sid &&
          c.logLine.timestamp >= sMs &&
          c.logLine.timestamp <= hardLimit,
      );
      let outcome: "completed" | "interrupted";
      let endMs: number;
      if (kick && (!done || kick.logLine.timestamp <= done.logLine.timestamp)) {
        outcome = "interrupted";
        endMs = kick.logLine.timestamp;
      } else if (done) {
        outcome = "completed";
        endMs = done.logLine.timestamp;
      } else continue; // cancelled / fake cast
      const durationS = (endMs - sMs) / 1000;
      if (outcome === "completed" && durationS < KICK_PRIORITY_MIN_CAST_S)
        continue;
      if (outcome === "completed" && durationS > KICK_PRIORITY_MAX_CAST_S)
        continue;
      const startS = rel(sMs);
      const pick = lowestTargetWindowAt(windowsAt(windows, startS), startS, hpGate, (id) => {
        const t = enemyById.get(id);
        return t
          ? gridHpPct(t as never, startMs + toRenderSecond(startS) * 1000)
          : null;
      });
      if (!pick) continue;
      const target = enemyById.get(pick.w.targetUnitId)!;
      const { w, hp } = pick;
      if (interruptImmuneAt(healer, sMs)) continue;

      // Both arms: eligibility comes from the corpus table (or the bootstrap
      // rule for the probe that builds it) — never from what this cast or this
      // round went on to do. No target condition on either arm; where the
      // completed cast landed is a rendered fact (healK / healedWhom).
      const nominalS = nominalCastS(healer, sid);
      if (nominalS == null) continue;
      const nominalEndMs = sMs + nominalS * 1000;
      let healAmount = 0;
      let healOtherName: string | null = null;
      let healOtherAmount = 0;
      let healCasts = 1;
      if (outcome === "completed") {
        healCasts = healCastsPaired(successes, sid, endMs);
        const byDest = new Map<string, number>();
        for (const h of healer.healOut ?? []) {
          const t = h.logLine.timestamp;
          if (
            h.spellId !== sid ||
            t < endMs ||
            t > endMs + HEAL_LAND_PAIR_MS ||
            h.logLine.event !== "SPELL_HEAL"
          )
            continue;
          const amt = Math.abs(h.effectiveAmount);
          if (h.destUnitId === target.id) healAmount += amt;
          else byDest.set(h.destUnitId, (byDest.get(h.destUnitId) ?? 0) + amt);
        }
        if (healAmount === 0 && byDest.size > 0) {
          const [id, amt] = [...byDest.entries()].sort(
            (a, b) => b[1] - a[1],
          )[0];
          healOtherName =
            units.find((u) => u.id === id)?.name ??
            enemyById.get(id)?.name ??
            id;
          healOtherAmount = amt;
        }
      }

      const readFriend = (
        f: UnitLike,
        kit: NonNullable<ReturnType<typeof interruptForUnit>>,
        say: Say,
      ): KickPriorityFriend => {
        // exact ms — 0.4 s left is not ready (codex round-1)
        const cdRemainingS =
          interruptCooldownRemainingMs(f as never, kit.spellId, sMs, {
            // the shared cooldown model, exact (GH #159 family 3, T366)
            combat: combat as never,
            say,
          }) / 1000;
        // a pet kick's casts are the pet's (`petSpellCastEvents`), as
        // `enemy interrupts UP`'s `seen` reads them (GH #180)
        const neverObserved = ![
          ...f.spellCastEvents,
          ...(f.petSpellCastEvents ?? []),
        ].some(
          (e) =>
            e.spellId === kit.spellId &&
            e.logLine.event === "SPELL_CAST_SUCCESS" &&
            e.logLine.timestamp < sMs,
        );
        // how long the kick had been back (F-P5): the cooldown predicate's
        // own ready instant, so it cannot disagree with `cdRemainingS`
        const readySinceMs = neverObserved
          ? null
          : interruptReadySinceMs(
              f as never,
              kit.spellId,
              sMs,
              combat as never,
            );
        const kickReadyForS =
          readySinceMs === null ? null : (sMs - readySinceMs) / 1000;
        // an unconfirmed kit (tree-availability fallback, pet) is
        // observed-or-nothing; a confirmed one (baseline / talent in the log)
        // needs no prior cast — codex round-1: the prior-cast rule was
        // silently selecting players who already kick
        const kitOk = kit.confirmed || !neverObserved;
        // GH #180 (T26): who throws this friend's kick at the cast start —
        // `interruptCasterAt`, the reading kick-eaten's kicker sweep and
        // `enemy interrupts UP` take. A pet kick (Spell Lock) is thrown by
        // the pet out then: its own position, range and death; a dead or
        // dismissed pet (`gone`, a later summon of another pet included) or
        // none out yet throws nothing. The cooldown stays the friend's (their
        // history holds the pets' casts); the cannot-cast reading asks the
        // selected pet (`kickBlockedOf`).
        const at = interruptCasterAt(
          f as never,
          kit.spellId,
          sMs,
          units as never,
        );
        const kicker: UnitLike | undefined = at.viaPet
          ? (at.caster as UnitLike | undefined)
          : f;
        // Feasibility is judged on the NOMINAL cast (same for a kicked and a
        // completed cast of the same spell), on the longest continuous
        // castable stretch inside it.
        // …up to the kicker's death and the round's end (codex
        // 60-POSTHOC-04c #1: a rogue dying 0.1 s into a Flash Heal, the
        // Shuffle round ending there, read as a kicker with the cast free)
        const castEndMs = Math.max(
          sMs,
          Math.min(
            nominalEndMs,
            firstDeathMs(f as never),
            kicker && kicker !== f ? firstDeathMs(kicker as never) : Infinity,
            roundEndAt,
          ),
        );
        const blocked = kickBlockedOf(f, kicker, kit.spellId, say);
        const freeS = kicker ? longestOutside(blocked, sMs, castEndMs) : 0;
        const locked = freeS < Math.min(KICK_MIN_FREE_S, nominalS);
        const runBlocked = [...blocked, ...(kicker ? rootedOf(kicker) : [])];
        const runS = longestOutside(runBlocked, sMs, castEndMs);
        const pos = kicker
          ? getUnitPositionAtTime(kicker as never, sMs, LOS_SWEEP_GAP_MS)
          : undefined;
        const hpos = getUnitPositionAtTime(
          healer as never,
          sMs,
          LOS_SWEEP_GAP_MS,
        );
        const distanceYd = pos && hpos ? distanceBetween(pos, hpos) : null;
        const baseRange = spellRangeYards(kit.spellId);
        // this kicker's range: official range + the range talents they hold
        // (GH #83 — Improved Disrupt +5 yd, …)
        const range = spellRangeForCaster(f as never, kit.spellId);
        let inRange: boolean | null = null;
        let reachableBeforeLanding = true;
        let rootedThroughCast = false;
        let reachYd: number | null = null;
        // an unconfirmed kit's range cannot be judged (a tree-availability
        // fallback), except a pet's: its kick is thrown from the pet out at
        // the cast start (GH #180, kick-eaten's kicker sweep, fact9 D30)
        if (
          pos &&
          baseRange != null &&
          range != null &&
          (kit.confirmed !== false || (at.viaPet && kicker !== undefined))
        ) {
          // melee is a property of the spell, not of the talented number: a
          // talented melee kick still needs no line of sight
          const melee = baseRange <= MELEE_RANGE_YD;
          // castable (not locked) with no runnable stretch = rooted through
          // the cast: `runBlocked` is cannot-cast ∪ rooted
          rootedThroughCast = melee && !locked && runS <= 0;
          if (melee) reachYd = meleeKickReachYd(runS, range, baseRange);
          // run budget = the runnable stretch (castable and not rooted), not
          // the cast length: a friendly stunned for 1.5 s of a 2 s cast can
          // run for 0.5 s, a rooted one not at all
          // LoS on the kicker's and the healer's raw samples, distance on
          // the interpolated points (`losAnalysis` contract; codex review of
          // batch B10: a Felhunter between two pillar-blocked samples read
          // in sight on its interpolated point)
          inRange = canReachTargetAt(
            pos,
            healer as never,
            sMs,
            zoneId,
            melee ? meleeKickReachYd(runS, range, baseRange) : range,
            !melee,
            kicker as never,
          );
          // An accusation needs the chance BEFORE the heal landed (codex,
          // W1a): the nominal cast keeps the kicked / completed arms
          // comparable for the reference table, but a completed cast that
          // landed early leaves less time than the nominal one.
          if (outcome === "completed" && endMs < nominalEndMs) {
            const freeB = longestOutside(blocked, sMs, endMs);
            const runB = longestOutside(runBlocked, sMs, endMs);
            // the number both accusation tests passed is the smaller reach
            if (melee)
              reachYd = Math.min(
                reachYd ?? Infinity,
                meleeKickReachYd(runB, range, baseRange),
              );
            reachableBeforeLanding =
              freeB >= Math.min(KICK_MIN_FREE_S, durationS) &&
              true ===
                canReachTargetAt(
                  pos,
                  healer as never,
                  sMs,
                  zoneId,
                  melee ? meleeKickReachYd(runB, range, baseRange) : range,
                  !melee,
                  kicker as never,
                );
          }
        }
        // reachYd is a fact only when the accusation leaned on the run
        // envelope: the kicker stood outside the kick's standing reach (range
        // + hitbox slack) and the envelope is wider than it. Standing inside
        // that reach, or rooted through the cast (envelope = standing reach),
        // "could have closed in" is not what happened (review 2026-10-02).
        const standingReachYd =
          range == null ? null : range + RANGE_HITBOX_SLACK_YD;
        const leanedOnRun =
          reachYd !== null &&
          standingReachYd !== null &&
          distanceYd !== null &&
          distanceYd > standingReachYd &&
          reachYd > standingReachYd;
        return {
          id: f.id,
          name: f.name,
          kickSpellId: kit.spellId,
          kickSpellName: kit.name,
          cdRemainingS,
          neverObserved,
          locked,
          distanceYd,
          inRange,
          // 2026-09-12 user correction ("奶龙和奶骑是没有打断的"): the kit table
          // is class-wide and stale; a kick this player NEVER cast in the
          // round is not evidence of a kick at all. Observed-or-nothing.
          feasible: kitOk && cdRemainingS <= 0 && !locked && inRange === true,
          reachableBeforeLanding,
          rootedThroughCast,
          rangeYd: range ?? null,
          reachYd: leanedOnRun ? reachYd : null,
          kickReadyForS,
          ...(kicker && kicker !== f
            ? {
                kickerPet: petFunctionOf(kicker as never)?.pet ?? "pet",
              }
            : {}),
        };
      };
      const friendsOut = friendPlayers.flatMap((f): KickPriorityFriend[] => {
        const kit = interruptForUnit(f as never);
        if (!kit) return [];
        const read = readFriend(f, kit, STANDING);
        if (!stackOn()) return [read];
        const maybe = readFriend(f, kit, MAYBE);
        return [
          {
            ...read,
            proven: couldKick(readFriend(f, kit, PROVEN)),
            ...(!couldKick(read) && {
              refusalProven: refusalOf(maybe) === refusalOf(read),
              couldNotProven: !couldKick(maybe),
            }),
          },
        ];
      });

      const kicker = kick
        ? units.find((u) => u.id === kick.srcUnitId)
        : undefined;
      out.push({
        healerId: healer.id,
        healerName: healer.name,
        spellId: sid,
        spellName: getEnglishSpellName(sid, s.spellName ?? sid),
        castStartS: startS,
        castEndS: rel(endMs),
        durationS,
        outcome,
        interruptedById: kick
          ? isFriendlySource(kick.srcUnitId)
            ? kick.srcUnitId
            : kick.srcUnitId
          : null,
        interruptedByName:
          kicker?.name ?? (kick ? (kick.srcUnitName ?? null) : null),
        targetId: target.id,
        targetName: target.name,
        targetHpPct: hp,
        healAmount,
        healOtherName,
        healOtherAmount,
        healCasts,
        windowFromS: w.fromSeconds,
        windowToS: w.toSeconds,
        ...(w.defensesDown && { defensesDown: w.defensesDown }),
        friends: friendsOut,
      });
    }
  }
  return out.sort((a, b) => a.castStartS - b.castStartS);
}

/** The accusation predicate for the OWNER — one place, shared with the probe. */
export function isOwnerMissedKick(
  p: IKickPriorityPoint,
  ownerId: string,
): boolean {
  if (p.outcome !== "completed") return false;
  const me = p.friends.find((f) => f.id === ownerId);
  return Boolean(me && couldKick(me));
}

export interface KickPriorityRef {
  /** completed vs interrupted casts in this state, kill-target death within 10 s */
  nCompleted: number;
  nInterrupted: number;
  deathCompletedPct: number;
  deathInterruptedPct: number;
}

const k = (x: number) => String(Math.round(x / 1000));
/** The corpus contrast as one copy-able sentence. n=78 A/B (2026-09-12): 2 of
 * 63 kick-priority citations inverted the two percentages into "survives
 * 11% vs 32%" — both are DEATH rates and the kicked figure is the higher one,
 * so the producer words it and the legend says to copy it. */
export const refContrast = (ref: KickPriorityRef): string =>
  `kill target died within 10 s in ${ref.deathInterruptedPct}% of kicked casts vs ${ref.deathCompletedPct}% of completed casts`;
/** Rendered recipient of a completed cast: the kill target, another unit
 * (with its amount), or nothing (fully overhealed / absorbed). */
const healedWhom = (p: IKickPriorityPoint): string =>
  p.healAmount > 0
    ? "target"
    : p.healOtherName
      ? `${p.healOtherName} (${k(p.healOtherAmount)}k)`
      : "none";

/** `healCasts`, present only when the amounts sum more than one cast. */
const healCastsFact = (p: IKickPriorityPoint): { healCasts?: string } =>
  p.healCasts > 1 ? { healCasts: String(p.healCasts) } : {};

const OWNER_WHY_UNKNOWN: PhrasePart = {
  kind: "ownerWhy",
  params: { reason: "unknown" },
};
/** What kept a friend from kicking: the first of the predicate's reasons. */
const refusalOf = (f: KickPriorityFriend) =>
  f.cdRemainingS > 0
    ? Number.isFinite(f.cdRemainingS)
      ? "onCooldown"
      : "unknown"
    : f.locked
      ? "locked"
      : f.inRange === false
        ? // F-P2: a castable melee kicker rooted for the whole cast is
          // not "out of range" by the same rule as the teammates listed
          // at a larger distance — say what held them
          f.rootedThroughCast
          ? "rooted"
          : "outOfRange"
        : "unknown";

export function kickPriorityMissedEvents(
  points: IKickPriorityPoint[],
  owner: { id: string; name: string },
  probes: {
    lookup: () => KickPriorityRef | null;
    /** B7b (user ruling 2026-10-06; a fact, the verdict is unchanged): what
     * the player was hard-casting or channelling while the heal was being
     * cast — the names `occupancyWithin` (the one "was this player busy"
     * predicate, missed-cleanse's `ownerCastingSpells`) returns for
     * [castStartS, castEndS], "、"-joined; "" or absent ⇒ no fact. */
    ownerBusyWith?: (castStartS: number, castEndS: number) => string;
  },
  overrides?: { cap?: number },
): CandidateEvent[] {
  const cap = overrides?.cap ?? roomFor(KICK_PRIORITY_CAP);
  const ref = probes.lookup();
  if (!ref) return [];
  const mine = points.filter((p) => isOwnerMissedKick(p, owner.id));
  const out: CandidateEvent[] = mine.map((p) => {
    const me = p.friends.find((f) => f.id === owner.id)!;
    const mates = p.friends.filter((f) => f.id !== owner.id && couldKick(f));
    const others = mates.map((f) => f.name);
    const mateButtons = mates.map((f) =>
      kickOf(f, f.kickSpellName, p.castStartS),
    );
    const shown = others.filter((_, i) => mateButtons[i]!.proven);
    // "none" says of every other kick that it could not be had
    const refused = p.friends
      .filter(
        (f) => f.id !== owner.id && f.couldNotProven !== undefined,
      )
      .map((f) => ({
        ...kickOf(f, f.kickSpellName, p.castStartS),
        proven: f.couldNotProven!,
      }));
    const asked = others.length ? mateButtons : refused;
    const kickerPart: PhrasePart | undefined = me.kickerPet
      ? { kind: "pet", params: { owner: owner.name, pet: me.kickerPet } }
      : undefined;
    const youChannelling =
      probes.ownerBusyWith?.(p.castStartS, p.castEndS) ?? "";
    return {
      id: `kick-priority-missed:${owner.id}:${Math.round(p.castStartS)}`,
      type: MENU_TYPES.priorityMissed,
      t: p.castStartS,
      unitNames: [p.healerName],
      spell: p.spellName,
      spellId: p.spellId,
      ...accusing(() => [
        kickOf(me, me.kickSpellName, p.castStartS),
        ...(p.defensesDown ?? []),
      ]),
      // who else could have: named beside the charge, each by its own button
      ...(stackOn() &&
        asked.length && {
          handClaims: [
            {
              facts: ["othersFeasible"],
              buttons: asked,
              ...(shown.length && {
                otherwise: {
                  facts: {
                    othersFeasible: renderPhraseEn({
                      kind: "names",
                      params: { items: shown },
                    }),
                  },
                  factParts: {
                    othersFeasible: { kind: "names", params: { items: shown } },
                  },
                },
              }),
            },
          ],
        }),
      facts: {
        t: fmtFactTime(p.castStartS),
        healer: p.healerName,
        heal: p.spellName,
        castS: fmt(p.durationS),
        target: p.targetName,
        targetHpPct: String(p.targetHpPct),
        healK: k(p.healAmount),
        ...healCastsFact(p),
        healedWhom: healedWhom(p),
        // the detector's span (F-P1): the whole defenseless span of the
        // target, which the rendered KILL WINDOW lines (the bursts) sit inside
        windowFrom: fmtTime(p.windowFromS),
        windowTo: fmtTime(p.windowToS),
        kick: me.kickSpellName,
        // whole yards, as kick-eaten prints the same kick's range: a priced
        // range floor (Sniper Training) is fractional (T528 head capture:
        // `kickRangeYd=45.73913043478261` on 605 and 1215)
        ...(me.rangeYd === null
          ? {}
          : { kickRangeYd: String(Math.round(me.rangeYd)) }),
        kickNeverUsed: me.neverObserved ? "yes" : "no",
        ...(me.kickReadyForS === null
          ? {}
          : { kickReadyForS: fmt(me.kickReadyForS) }),
        // a pet's kick (Spell Lock) is judged from the pet: name it and give
        // its distance as the pet's, never as the player's (codex review of
        // batch B10: 169-2 @134.2 printed the Felhunter's 19 yd as
        // `distanceYd`, the Warlock stood at 22)
        ...(kickerPart
          ? {
              kicker: renderPhraseEn(kickerPart),
              kickerYd:
                me.distanceYd == null ? "?" : String(Math.round(me.distanceYd)),
            }
          : {
              distanceYd:
                me.distanceYd == null ? "?" : String(Math.round(me.distanceYd)),
            }),
        ...(me.reachYd === null
          ? {}
          : { reachYd: String(Math.round(me.reachYd)) }),
        othersFeasible: others.length
          ? renderPhraseEn({ kind: "names", params: { items: others } })
          : "none",
        ...(youChannelling ? { youChannelling } : {}),
        refNCompleted: String(ref.nCompleted),
        refNInterrupted: String(ref.nInterrupted),
        refDeathCompleted: String(ref.deathCompletedPct),
        refDeathInterrupted: String(ref.deathInterruptedPct),
        refContrast: refContrast(ref),
      },
      ...(others.length || kickerPart
        ? {
            factParts: {
              ...(others.length
                ? {
                    othersFeasible: {
                      kind: "names",
                      params: { items: others },
                    } satisfies PhrasePart,
                  }
                : {}),
              ...(kickerPart ? { kicker: kickerPart } : {}),
            },
          }
        : {}),
    };
  });
  return out
    .sort((a, b) => Number(b.facts.healK) - Number(a.facts.healK) || a.t - b.t)
    .slice(0, cap)
    .sort((a, b) => a.t - b.t);
}

/** The team form (user ruling 2026-09-12 (3) "也可以做 但是记得算距离"): the
 * OWNER could not kick (no interrupt / on cooldown / locked / out of range)
 * but ≥ 1 teammate was feasible by the same predicate — range included. A
 * call-out ("ask X to kick"), never "you should have". */
export function kickPriorityTeamEvents(
  points: IKickPriorityPoint[],
  owner: { id: string; name: string },
  probes: { lookup: () => KickPriorityRef | null },
  overrides?: { cap?: number },
): CandidateEvent[] {
  const cap = overrides?.cap ?? roomFor(KICK_PRIORITY_CAP);
  const ref = probes.lookup();
  if (!ref) return [];
  const out: CandidateEvent[] = [];
  for (const p of points) {
    if (p.outcome !== "completed") continue;
    if (isOwnerMissedKick(p, owner.id)) continue; // the owner form owns it
    const mates = p.friends.filter((f) => f.id !== owner.id && couldKick(f));
    if (mates.length === 0) continue;
    const me = p.friends.find((f) => f.id === owner.id);
    // a pet's kick: the lock and the distance are the pet's — say whose
    // (codex review of batch B10, as on the owner form's `kicker`)
    const pet = me?.kickerPet
      ? { owner: owner.name, pet: me.kickerPet }
      : undefined;
    const yd = me?.distanceYd == null ? "?" : String(Math.round(me.distanceYd));
    const reason = me ? refusalOf(me) : "noInterrupt";
    const ownerWhyPart: PhrasePart = {
      kind: "ownerWhy",
      params: {
        reason,
        ...(reason === "onCooldown" && { s: fmt(me!.cdRemainingS) }),
        ...((reason === "rooted" || reason === "outOfRange") && { yd }),
        ...(pet && ["locked", "rooted", "outOfRange"].includes(reason)
          ? { pet }
          : {}),
      },
    };
    const ownerWhy = renderPhraseEn(ownerWhyPart);
    const mateItems = mates.map((f) => ({
      name: f.name,
      ...(f.kickerPet ? { pet: f.kickerPet } : {}),
      yd: f.distanceYd == null ? "?" : String(Math.round(f.distanceYd)),
    }));
    const teammatesPart: PhrasePart = {
      kind: "teammates",
      params: { items: mateItems },
    };
    out.push({
      id: `kick-priority-team:${owner.id}:${Math.round(p.castStartS)}`,
      type: MENU_TYPES.priorityTeam,
      t: p.castStartS,
      unitNames: [p.healerName],
      spell: p.spellName,
      spellId: p.spellId,
      // why the owner could not is said beside it: the owner's part is
      // settled (`isOwnerMissedKick`), the reason may be nobody's to tell
      ...(me?.refusalProven !== undefined &&
        reason !== "unknown" && {
          handClaims: [
            {
              facts: ["ownerWhy"],
              buttons: [
                {
                  ...kickOf(me, me.kickSpellName, p.castStartS),
                  proven: me.refusalProven,
                },
              ],
              otherwise: {
                facts: { ownerWhy: renderPhraseEn(OWNER_WHY_UNKNOWN) },
                factParts: { ownerWhy: OWNER_WHY_UNKNOWN },
              },
            },
          ],
        }),
      // the card names who could have kicked, not with what
      ...accusing(() => [
        ...mates.map((f, i) =>
          kickOf(
            f,
            renderPhraseEn({
              kind: "teammates",
              params: { items: [mateItems[i]!] },
            }),
            p.castStartS,
          ),
        ),
        ...(p.defensesDown ?? []),
      ]),
      facts: {
        t: fmtFactTime(p.castStartS),
        healer: p.healerName,
        heal: p.spellName,
        castS: fmt(p.durationS),
        target: p.targetName,
        targetHpPct: String(p.targetHpPct),
        healK: k(p.healAmount),
        ...healCastsFact(p),
        healedWhom: healedWhom(p),
        windowFrom: fmtTime(p.windowFromS),
        windowTo: fmtTime(p.windowToS),
        ownerWhy,
        // name + distance only (user ruling 2026-09-15): the interrupt's
        // name was one more audited token per teammate and the coaching
        // line is "call the kick", not "call Counterspell"; a pet's kick
        // names the pet and its own distance (T26 ruling R04):
        // `<owner>'s Felhunter 19 yd`, not the owner's name over the pet's
        // distance
        teammates: renderPhraseEn(teammatesPart),
        refNCompleted: String(ref.nCompleted),
        refNInterrupted: String(ref.nInterrupted),
        refDeathCompleted: String(ref.deathCompletedPct),
        refDeathInterrupted: String(ref.deathInterruptedPct),
        refContrast: refContrast(ref),
      },
      factParts: { ownerWhy: ownerWhyPart, teammates: teammatesPart },
    });
  }
  return out
    .sort((a, b) => Number(b.facts.healK) - Number(a.facts.healK) || a.t - b.t)
    .slice(0, cap)
    .sort((a, b) => a.t - b.t);
}
