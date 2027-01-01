import {
  AtomicArenaCombat,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
// GH #31 ② (2026-09-02): shared official-face predicate replaces the hand set.
import {
  countsAsKillWindowDefensiveInHand,
  unpressedKitDefensiveInHand,
} from "../data/abilityProfile";
import { classMetadata } from "../data/classSpells";
import { MITIGATION_WALL_IDS } from "../data/mitigationData";
import {
  racialTrinketLockoutMs,
  SHARED_CD_RACIAL_SPELL_IDS,
} from "../data/racialAbilities";
import {
  effectiveCooldownSeconds,
  spellEffectData,
} from "../data/spellEffectData";
import { getSortedAdvancedActions } from "./advancedActions";
import { isNoWallButtonOf } from "./auraMasteryBranch";
import { breakAbilityPresses } from "./breakAbilityPresses";
import { buffFullDurationForCaster } from "./buffDuration";
import {
  cdHelpsRecipient,
  chargesAvailableAt,
  getUnitHpAtTimestamp,
  HP_SAMPLE_RADIUS_MS,
  hpTroughInEventSpan,
  isHealerSpec,
  specToString,
  unitCooldownOf,
  unitCooldownReadiness,
} from "./cooldowns";
import { epochWeakMap } from "./epochCache";
import {
  kwAuraReadPressesS,
  kwAuraReadUnpressedInHand,
} from "./kwAuraReadPresses";
import { IOffensiveWindow } from "./offensiveWindows";
import {
  MEDALLION_SPELL_ID,
  pvpTrinketUses,
  trinketUseRemainingSeconds,
} from "./pvpTrinketUses";
import { fmtTime } from "./renderGrid";
import { roundEndMs } from "./roundEnd";
import {
  ledgerSays,
  pressReadiness,
  type Readiness,
  type Say,
  STANDING,
  unlessDown,
  untold,
} from "./stackReadiness";
import { stealthImmunityPressActionEndS } from "./stealthActionEnd";
import { DPS_TRINKET_CD_S, HEALER_TRINKET_CD_S } from "./trinketCooldown";
import { hasPressablePvpTrinket } from "./trinketType";
import { isDeadAt } from "./unitDeath";
import { unusedKitRows } from "./unusedKitRows";

/** PvP trinket spell IDs that break CC / grant freedom. Exported 2026-08-18:
 * killAttempts.ts detects "target trinketed OUT of the stun" from the same id
 * set that getTrinketStateAtTime derives trinket state from. */
// 2026-08-21 S2 corpus scan (10,682 matches): removed 195710 Primal Gladiator's Badge, 208683 Might of the Alliance/Horde — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const PVP_TRINKET_SPELL_IDS = new Set<string>([
  "336126", // Gladiator's Medallion (active break-CC)
]);
// "Did X use their trinket" is `pvpTrinketUses` (G7-P2): the Medallion's cast
// above plus Adaptation's 283167 trigger aura. This set stays the list of
// trinket PRESS ids (a press-to-answer set in crisisDecisionPoints).

/** Minimum window duration to bother comparing (mirrors MIN_VULN_SECONDS in offensiveWindows).
 * Shared with burstLedger's targeting audit — same "window long enough to judge" fact. */
export const MIN_WINDOW_SECONDS = 5;

/**
 * "Wall in hand": a 20–99 % damage-reduction cooldown the target has NOT yet
 * spent (official mitigation table). Immunities (pct 100 — Divine Shield /
 * Ice Block) are deliberately excluded: user ruling 2026-08-18, "冰箱圣盾不管,
 * 交了也算我们赚" — baiting one out is a win, not a reason to avoid the target.
 *
 * This is the "gated" axis of the kill-opportunity tier.
 *
 * History of the door: the 2026-08-18 model keyed it on "usable WHILE
 * stunned" (mitigation ∩ the usable-while-stunned table), reasoning that a
 * stunned target cannot press the other walls. On 2026-09-04 the
 * usable-while-stunned table was corrected (named SpellMisc bits, BACKLOG #41
 * (8)) and the intersection shrank 17 → 6 ids; the re-validation on 18,447
 * stun landings (packages/eval/scripts/killTierValidationScan.ts) showed the
 * 523 landings that thereby moved from gated to prime converted ONCE (0.2 %):
 * Die by the Sword 0/115, Aura Mastery 0/109, Survival of the Fittest 0/102,
 * Darkness 0/84, Icebound Fortitude 0/64, Fortifying Brew 1/54, Anti-Magic
 * Zone 0/35, Obsidian Scales 0/25. A wall the stun blocks still comes the
 * moment the stun ends, so what predicts non-conversion is the wall IN HAND,
 * not its stun-usability. User ruling 2026-09-04 ("改吧"): the door is now
 * every 20–99 % wall in hand. Tier conversion with this door is recorded in
 * IEnemySnapshot.tier below.
 *
 * 2026-10-11 (R08 b): WHICH walls a unit has is the cooldown ledger's answer
 * (`unpressedWallsOwned` — a wall the unit owns and never pressed is in hand
 * too), not "it cast one this round". The set and the door are unchanged.
 *
 * 2026-10-13: the slice itself is `MITIGATION_WALL_IDS` (data/mitigationData),
 * aliased here — the walls a `defenseless` span is cut on are the same rows
 * (`computeOffensiveWindows` step 2b).
 */
export const WALL_IN_HAND_MIT_IDS: ReadonlySet<string> = MITIGATION_WALL_IDS;

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

export interface IEnemySnapshot {
  unitId: string;
  playerName: string;
  playerSpec: string;
  /** HP% at window start, 0–100. null when advanced logging is absent. */
  hpPercent: number | null;
  /** Major defensive CDs that are available (not on cooldown, not active). */
  defensivesAvailable: string[];
  /** Major defensive CDs that are on cooldown or whose buff is currently active. */
  defensivesUnavailable: string[];
  /** …and one or more on neither list: nobody can tell (`untold`) */
  defensivesUntold?: true;
  /** true = trinket off cooldown (including never observed being used — the
   * start-of-match reset means it is ready), false = on cooldown; none where
   * the action stack does not know (`untold`). */
  trinketAvailable?: boolean;
  /** the slots hold no PvP trinket to press (`hasPressablePvpTrinket`); the
   * tier does not read it (ruling 2026-10-31) */
  noPressableTrinket?: boolean;
  /**
   * Kill-opportunity tier (user-ruled model, 2026-08-18; door re-ruled
   * 2026-09-04 to "any 20–99 % wall in hand" — 10s kill conversion per tier,
   * killTierValidationScan on the S2 archive every-30, 18,447 stun landings;
   * the 08-18 numbers on 8,791 landings were prime 4.8 / locked 1.9 / gated 0.8):
   *   prime   no trinket, no 20–99 % wall in hand
   *   locked  trinket still available
   *   gated   no trinket, but a 20–99 % wall (WALL_IN_HAND_MIT_IDS) in hand
   * Conversion with the re-ruled door: see the WALL_IN_HAND_MIT_IDS comment /
   * BACKLOG #41 (8) for the measured numbers. With an owned, unpressed wall
   * counted as in hand (2026-10-11, R08 b; 605 new-season files, 18,322
   * landings): prime 5.7 / gated 2.4 / locked 1.8 — it was 5.2 / 1.9 / 1.8
   * on the same landings with casts only (the header of
   * packages/eval/scripts/killTierValidationScan.ts has the counts).
   * Replaces the former continuous softnessScore
   * (50·(1−hp) + 50·defensivesFraction + trinket 15), whose defensives
   * denominator only counted spells the enemy had already cast this match —
   * 26.1% of snapshots had a denominator of 1, making scores incomparable
   * across enemies (a 100%-HP warrior outscored a 33%-HP DH). Absolute-state
   * tiers need no shared denominator.
   * None where a button it stands on is one nothing is said of (`untold`).
   */
  tier?: KillOpportunityTier;
  /**
   * Display names of the 20–99 % walls currently IN HAND (`wallsInHandAt`:
   * pressed this round and off cooldown, or owned and never pressed — the
   * kit line's `[UNUSED]` rows). Non-empty exactly when the gated tier
   * applies; rendered so the coach can say WHICH card to bait.
   */
  wallsInHand: string[];
}

/** See IEnemySnapshot.tier. Ordering claims are only made prime-vs-rest —
 * the gated/locked conversion gap is confounded in both directions. */
export type KillOpportunityTier = "prime" | "gated" | "locked";

export interface IKillWindowTargetEval {
  windowFromSeconds: number;
  windowToSeconds: number;
  /** The enemy whose defensives triggered this window. */
  focusedTarget: IEnemySnapshot;
  /** All other enemies at this window start. */
  otherTargets: IEnemySnapshot[];
  /** true when the focused target is NOT prime while another enemy IS —
   * the only tier comparison the corpus validation supports (prime converts
   * 2.5–6x above the other tiers; gated-vs-locked is confounded). None where
   * it turns on a button nothing is said of (`untold`). */
  betterTargetExists?: boolean;
  /** Name of the better target, if any; none where an enemy of a tier not
   * told may have been the one. */
  betterTargetName?: string;
  betterTargetSpec?: string;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Returns the unit's HP% (0–100) at `atSeconds`, using the nearest advancedAction
 * entry at or before that time. Returns null when advanced logging is unavailable.
 */
export function getHpPercentAtTime(
  enemy: ICombatUnit,
  atSeconds: number,
  matchStartMs: number,
  maxDtMs: number = HP_SAMPLE_RADIUS_MS,
): number | null {
  // B4 residual fix (2026-07-14 audit): the old implementation returned the nearest
  // sample AT OR BEFORE the instant with NO time bound — a unit idle/CC'd for 20s got a
  // 20s-stale HP printed as "HP at T-15s", contradicting the [STATE]/[DMG SPIKE] lines
  // sampled near the same instant and demonstrably feeding coach errors. All prompt HP
  // claims now share one bounded nearest-sample primitive (getUnitHpAtTimestamp,
  // HP_SAMPLE_RADIUS_MS); instants without a near-enough reading render nothing.
  const pct = getUnitHpAtTimestamp(
    enemy,
    matchStartMs + atSeconds * 1000,
    maxDtMs,
  );
  return pct === null ? null : Math.min(100, Math.max(0, pct));
}

/**
 * The lowest HP% (0–100, whole) `unit` reached within [fromSeconds,
 * toSeconds] (fractional match seconds) — the shared trough over the event's
 * own span (`hpTroughInEventSpan`): its sample-validity rules (a 0-HP
 * killing-blow row and anything after the death are no reading, a row over
 * two max-HP scales reads its new max, the unit's own rows only). null when
 * the window holds no reading (advanced logging off).
 *
 * GH #138 (predicate-index "Not yet unified", 2026-10-10 WP-E item 4): this
 * was a third reading — every raw advanced row between its own ms bounds,
 * none of the validity rules — under `matchMinHpPct`'s printed NOTE, threat
 * assessment, the moment snapshot and the healing-gap low.
 *
 * A death inside the window reads 0 — the death is the lowest the unit got
 * (the `[STATE]` tick's `dead`, STAYED IN's death-second 0). The raw scan
 * gave 0 there through the killing blow's 0-HP row, which the trough does
 * not count as a live reading; every reader asks "how bad did it get", and a
 * dead owner must not read as "never under meaningful pressure".
 *
 * Unbounded ends (`matchMinHpPct` with no round) read the unit's whole log.
 */
export function getLowestHpPercentInWindow(
  unit: ICombatUnit,
  fromSeconds: number,
  toSeconds: number,
  matchStartMs: number,
): number | null {
  // every row, for the bounds and the death test below; the trough itself
  // reads `hpReadingRows` (T444, codex 85-tk-L3-T444-1 #6)
  const actions = getSortedAdvancedActions(unit);
  if (actions.length === 0) return null;
  const firstS = (actions[0]!.logLine.timestamp - matchStartMs) / 1000;
  const lastS =
    (actions[actions.length - 1]!.logLine.timestamp - matchStartMs) / 1000;
  const fromS = Number.isFinite(fromSeconds) ? fromSeconds : firstS;
  const toS = Number.isFinite(toSeconds) ? toSeconds : lastS;
  if (toS < fromS) return null;
  // a death is read against the window as asked: an unbounded end keeps a
  // death logged after the unit's last sample (codex 20-cat4A-01 #3)
  const deathFromMs = Number.isFinite(fromSeconds)
    ? matchStartMs + fromSeconds * 1000
    : -Infinity;
  const deathToMs = Number.isFinite(toSeconds)
    ? matchStartMs + toSeconds * 1000
    : Infinity;
  if (
    (unit.deathRecords ?? []).some(
      (d) => d.timestamp >= deathFromMs && d.timestamp <= deathToMs,
    )
  )
    return 0;
  return hpTroughInEventSpan(unit, matchStartMs, fromS, toS)?.pct ?? null;
}

/** Lowest HP% of the round (delegates to the windowed predicate, single
 * source). Consumed by "was this match actually dangerous" decisions such as
 * the cd-waste pressure gate; no advanced samples → null.
 *
 * `combat` bounds the read to the round (triage 2026-09-29, hp-state F-M1): a
 * round's unit carries advanced samples logged AFTER its end in 20 of the 60
 * triage rounds, and the NOTE "lowest HP this match was 81%" of d692582c was
 * a sample 3.7 s past the round end (92 % inside it). Both production
 * callers pass it; without it the read is unbounded, as before.
 *
 * The end is `roundEndMs` — a Solo Shuffle round's ending death, the one
 * round end every other "in the round" reader uses (acceptance 7e2a3c95 #6:
 * 7d1f14af's NOTE "lowest HP this match was 69%" read a sample 1.2 s after
 * the round's first death; 71.4 % inside the round). */
export function matchMinHpPct(
  unit: ICombatUnit,
  combat?: Parameters<typeof roundEndMs>[0] & { startTime: number },
): number | null {
  return combat
    ? getLowestHpPercentInWindow(
        unit,
        0,
        (roundEndMs(combat) - combat.startTime) / 1000,
        combat.startTime,
      )
    : getLowestHpPercentInWindow(unit, -Infinity, Infinity, 0);
}

/**
 * Reconstructs whether each major defensive is available, on cooldown, or has
 * active buff at `windowStartSeconds`, by replaying the enemy's cast history.
 */
export function getDefensiveStateAtTime(
  enemy: ICombatUnit,
  windowStartSeconds: number,
  matchStartMs: number,
  combat?: AtomicArenaCombat,
  /** as in `killOpportunityAt`: with none, a button nobody can tell the state
   * of is on neither list */
  say?: Say,
): { available: string[]; unavailable: string[]; untold: boolean } {
  let open = false;
  const available: string[] = [];
  const unavailable: string[] = [];

  // Collect all major defensive casts by this enemy before the window
  type DefCast = { spellId: string; spellName: string; castSeconds: number };
  const castsBySpell = new Map<string, DefCast[]>();

  for (const cast of enemy.spellCastEvents) {
    if (cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    const { spellId } = cast;
    if (!spellId || !countsAsKillWindowDefensiveInHand(spellId)) continue;
    // F20 D1: an external that cannot target its caster is never its
    // holder's save in hand — the span's reading (`computeOffensiveWindows`)
    if (!cdHelpsRecipient({ spellId }, true)) continue;
    // …nor is an Aura Mastery that reduces nothing (`isNoWallButtonOf`,
    // ruling R53, pipeline T213)
    if (combat && isNoWallButtonOf(spellId, enemy, combat)) continue;

    const castSeconds = (cast.logLine.timestamp - matchStartMs) / 1000;
    if (castSeconds >= windowStartSeconds) continue; // after our snapshot time

    const effectData = spellEffectData[spellId];
    if (!effectData) continue;
    const cdSeconds = effectiveCooldownSeconds(spellId) ?? 0;
    if (cdSeconds < 30) continue;

    const spellName = effectData.name;
    const existing = castsBySpell.get(spellId) ?? [];
    existing.push({ spellId, spellName, castSeconds });
    castsBySpell.set(spellId, existing);
  }

  // a press the log never writes as a success (Feign Death): the ledger's
  // aura-read activations, as the span reads them (`kwAuraReadPressesS`)
  for (const [spellId, pressS] of combat
    ? kwAuraReadPressesS(enemy, combat)
    : []) {
    if (castsBySpell.has(spellId)) continue;
    const before = pressS.filter((t) => t < windowStartSeconds);
    const spellName = spellEffectData[spellId]!.name;
    // not pressed yet: ready since the gates, as the span reads it (codex
    // 85-tk-K-T106-1 #2)
    if (before.length === 0) {
      available.push(spellName);
      continue;
    }
    castsBySpell.set(
      spellId,
      before.map((castSeconds) => ({ spellId, spellName, castSeconds })),
    );
  }

  // For each tracked defensive, determine state at window start
  for (const [spellId, casts] of castsBySpell) {
    const effectData = spellEffectData[spellId];
    if (!effectData) continue;

    // Talent-adapted, not raw. Reading the base numbers here was the third
    // instance of the same defect (after `ccAvoidanceOptionsAt`): the enemy's
    // real cooldown is the base number run through `applyCdTalentModifiers`,
    // and the error is accusation-shaped — a defensive judged spent when it is
    // actually back inflates `defensivesFraction`, inflates `softnessScore`,
    // and manufactures "there was a softer target you should have gone for".
    // Corpus scale before this fix: 2,971 casts across 1,178 rounds landed
    // while the model believed the enemy held zero charges, concentrated
    // exactly on the abilities whose talents change these two numbers — Pain
    // Suppression 678 (Protector of the Frail, +1 charge), Time Dilation 695
    // (Just in Time, +1 charge / −10s), Blessing of Sacrifice 490 (Sacrifice
    // of the Just, −60s), Obsidian Scales 385 (Obsidian Bulwark, +1 charge).
    // (2026-08-18, user ruling 「这些数值要做成活的,根据玩家的天赋适应」;
    // since 2026-09-26 through the one per-unit resolver, `unitCooldownOf` —
    // no COMBATANT_INFO degrades to the base numbers, the old behaviour.)
    const { cooldownSeconds: cdSeconds, charges: maxCharges } = unitCooldownOf(
      enemy,
      spellId,
    )!;
    // The caster's buff length (Ironbark 16 s with Regenerative Heartwood,
    // not 12) — the talent-aware duration predicate every "when did this buff
    // end" consumer reads (talent impact audit 2026-09-26).
    const lastCastMs =
      matchStartMs + casts[casts.length - 1]!.castSeconds * 1000;
    const castBuff = buffFullDurationForCaster(spellId, enemy, lastCastMs);
    const buffSeconds = castBuff && castBuff > 0 ? castBuff : 8;

    // Charge state comes from the shared predicate (2026-08-18). This used to
    // be a hand-rolled sequential-regen loop — the same algorithm
    // `cooldowns.ts` → `chargesAvailableAt` implements, written independently,
    // and the two did NOT agree: when the log shows a cast with no charges in
    // hand by the model's reckoning, `chargesAvailableAt` re-anchors the
    // recharge timer to that cast ("the log is ground truth — a charge
    // demonstrably existed"), while this loop left an already-running timer
    // alone and drifted further out of sync. One fact, one predicate
    // (docs/predicate-index.md).
    casts.sort((a, b) => a.castSeconds - b.castSeconds);
    const currentCharges = chargesAvailableAt(
      casts.map((c) => c.castSeconds),
      cdSeconds,
      maxCharges,
      windowStartSeconds,
    );

    // a timed stealth-kind immunity (Burrow, Vanish) its holder ended with
    // its own action is over there (`stealthImmunityPressActionEndS`, the
    // kill windows' press timer; pipeline T113)
    const lastCastS = casts[casts.length - 1].castSeconds;
    const actionEndS = combat
      ? stealthImmunityPressActionEndS(enemy, combat, lastCastS, spellId)
      : undefined;
    const buffActive =
      Math.min(lastCastS + buffSeconds, actionEndS ?? Infinity) >
      windowStartSeconds;
    // the shared cooldown model's answer (per-press talent effects, press
    // identification — cooldown mastery round 2026-10-20) when the round is
    // known; the cast list above only for a hand-built caller
    const inHand =
      combat &&
      unitCooldownReadiness(enemy, combat, spellId, windowStartSeconds, {
        before: true,
      });
    const cdOnCooldown = inHand === undefined
      ? currentCharges === 0
      : STANDING.down(inHand) && (!!say || !untold(inHand));

    if (buffActive || cdOnCooldown) {
      unavailable.push(effectData.name);
    } else if (say || !untold(inHand)) {
      available.push(effectData.name);
    } else open = true;
  }
  const unpressed = (spellId: string, name: string) => {
    const r = unpressedReadiness(enemy, combat!, spellId, windowStartSeconds);
    if (!say && untold(r)) open = true;
    else if ((say ?? STANDING).ready(r)) available.push(name);
  };
  // a roster defensive in the kit and never pressed is in hand the whole
  // round (user ruling 2026-10-20, fact1215 retest idx 60 — the span's
  // reading, `computeOffensiveWindows`)
  for (const r of combat ? unusedKitRows(enemy, combat) : [])
    if (
      unpressedKitDefensiveInHand(r.spellId) &&
      !castsBySpell.has(r.spellId) &&
      !isNoWallButtonOf(r.spellId, enemy, combat!)
    )
      unpressed(r.spellId, r.name);
  // …and an aura-read baseline defensive never pressed (Feign Death,
  // codex 85-tk-K-T106-1 #1)
  for (const id of combat ? kwAuraReadUnpressedInHand(enemy, combat) : [])
    unpressed(id, spellEffectData[id]!.name);

  return { available, unavailable, untold: open };
}

/**
 * Returns whether this enemy's PvP trinket is available at `windowStartSeconds`.
 *
 * Never-observed = available (it no longer returns null). Game fact: cooldowns
 * reset at the arena gates, so the trinket is necessarily ready; the friendly
 * path has always reasoned "never used = available", and treating the enemy as
 * "unknown" was an asymmetry about the same fact (2026-07-21 evidence-gap
 * survey §6.5, decided by the user 2026-07-22). Previously 95.5% of
 * [OPPORTUNITY] lines (1424/1491) rested on "state unknown" — hinting at an
 * opportunity that may not exist at all, which is worse than missing evidence.
 */
export function getTrinketStateAtTime(
  enemy: ICombatUnit,
  windowStartSeconds: number,
  matchStartMs: number,
  isHealer: boolean,
): boolean {
  const trinketCD = isHealer ? HEALER_TRINKET_CD_S : DPS_TRINKET_CD_S;
  // A trinket-equivalent racial (Will to Survive, Will of the Forsaken …)
  // locks the trinket for 30–90 s, and this predicate deliberately does NOT
  // read that lock. User ruling P-b7 (2026-10-01): the shared lock is short,
  // the enemy who pressed the racial was usually being controlled rather than
  // focused, and "softer" is not established by it (they have other tools) —
  // so a racial press must not turn a target into the trinket-less PRIME
  // tier. On the 605 S2 files honouring the lock re-tiered 1,227 of 28,154
  // KILL ATTEMPTS lines and added one burst-into-mitigation candidate. The
  // press itself is rendered as a fact (`[ENEMY TRINKET] … used X`). A study
  // of racial × trinket shared cooldowns and "softer target" is on the
  // brainstorm list.
  // G7-P2 (triage F-E19 / F-C15): the shared use predicate — an Adaptation
  // trigger aura counts, and its lockout interval says when it is back.
  // The state AT the attempt's raw start, through the shared use primitive in
  // its exact-time mode (the mode the [CC ON TEAM] note and the death line
  // read). Deliberately NOT the render grid: a trinket pressed in the same
  // second as the opener is the target's RESPONSE to it — on the grid 259
  // attempts of the 605-file capture read "PRIME (no trinket)" on a line
  // whose outcome is "target trinketed out" (measured 2026-10-01).
  return (
    trinketUseRemainingSeconds(
      pvpTrinketUses(enemy).map((u) => ({
        atSeconds: (u.atMs - matchStartMs) / 1000,
        readyAtSeconds:
          u.readyAtMs !== undefined
            ? (u.readyAtMs - matchStartMs) / 1000
            : undefined,
      })),
      trinketCD,
      windowStartSeconds,
      false,
    ) <= 0
  );
}

/**
 * Builds a full snapshot for one enemy at the given window start.
 */
function snapshotEnemy(
  enemy: ICombatUnit,
  windowStartSeconds: number,
  combat: AtomicArenaCombat,
  say?: Say,
): IEnemySnapshot {
  const matchStartMs = combat.startTime;
  const hpPercent = getHpPercentAtTime(enemy, windowStartSeconds, matchStartMs);
  const {
    available,
    unavailable,
    untold: defensivesUntold,
  } = getDefensiveStateAtTime(
    enemy,
    windowStartSeconds,
    matchStartMs,
    combat,
    say,
  );
  // 2026-08-17(审计 §D2 同族):此处原本写死 false,注释称「做基于专精的治疗
  // 判断需要 import cooldowns」—— 而本文件第一行就在 import cooldowns,
  // isHealerSpec 也从同一模块导出。后果是每个敌方治疗都按 DPS 的 120s 饰品
  // 冷却计,饰品被判为「仍在冷却」的时间凭空多出 30s,defensivesFraction 偏高,
  // 该目标显得比实际更软 —— 正好偏向产出「本来有更好的目标(去打他们的奶)」。
  const { tier, trinketAvailable, wallsInHand } = killOpportunityAt(
    enemy,
    windowStartSeconds,
    combat,
    say,
  );

  return {
    unitId: enemy.id,
    playerName: enemy.name,
    playerSpec: specToString(enemy.spec),
    hpPercent,
    defensivesAvailable: available,
    defensivesUnavailable: unavailable,
    ...(defensivesUntold && { defensivesUntold: true as const }),
    trinketAvailable,
    noPressableTrinket: !hasPressablePvpTrinket(enemy, combat),
    tier,
    wallsInHand,
  };
}

export interface IKillOpportunity {
  /** none = a button the tier stands on is one nothing is said of
   * (`untold`); so is `trinketAvailable`, and such a wall is not listed */
  tier?: KillOpportunityTier;
  trinketAvailable?: boolean;
  wallsInHand: string[];
}

/**
 * The kill-opportunity tier of one enemy at one instant — THE single source
 * for the 2026-08-18 tier model (see IEnemySnapshot.tier for the model and
 * its corpus validation). snapshotEnemy (target-selection) and
 * killAttempts.ts (attempt extraction) both consume this; neither re-derives
 * the tier.
 */
export function killOpportunityAt(
  enemy: ICombatUnit,
  atSeconds: number,
  /** the round: its start, and the unit's cooldown ledger in it (which walls
   * the unit owns — `unpressedWallsOwned`) */
  combat: AtomicArenaCombat,
  /** what a button nothing proves counts as (`stackReadiness.ts`): a rule
   * that settles it on its card. None for a reader who states the tier. */
  say?: Say,
): IKillOpportunity {
  const by = say ?? STANDING;
  const open = (r: Readiness | undefined) => !say && untold(r);
  const trinket = trinketReadiness(enemy, atSeconds, combat);
  const walls = wallsAt(enemy, atSeconds, combat);
  const wallsInHand = walls
    .filter(
      (w) => w.inHand !== undefined && !open(w.inHand) && by.ready(w.inHand),
    )
    .map((w) => w.name);
  const trinketAvailable = open(trinket) ? undefined : by.ready(trinket);
  const tier: KillOpportunityTier | undefined =
    trinketAvailable === undefined
      ? undefined
      : trinketAvailable
        ? "locked"
        : wallsInHand.length > 0
          ? "gated"
          : walls.some((w) => open(w.inHand))
            ? undefined
            : "prime";
  return { tier, trinketAvailable, wallsInHand };
}

/**
 * The 20–99 % walls (`WALL_IN_HAND_MIT_IDS`) a unit OWNS and has not pressed
 * this round: the rows of its cooldown ledger the kit line tags `[UNUSED]`
 * (`extractMajorCooldowns(…, { withBaselineOnly: true })` — the ledger the
 * loadout renders — and `kitRowUnused`, the tag's own reading), by the name
 * the kit prints. Memoised per (unit, round): the tier is asked per attempt
 * and per window of every enemy, and the answer is the round's.
 *
 * What stands behind a row is the ledger's ownership rule, not a cast: a
 * talent-tree wall only when COMBATANT_INFO's talents hold it (never when it
 * was not taken; with an undecodable talent blob, or no COMBATANT_INFO row
 * at all, only on a cast), a wall outside the spec's tree on a PvP-talent
 * pick or on the spec's DB2 baseline (`BASELINE_DEFENSIVE_BY_SPEC`, ruling
 * C4). 605 new-season files, every
 * player-round: 2,122 such rows — 1,363 on a taken talent, 755 on the
 * baseline, 4 on a PvP talent, none on anything else; 0 talent blobs
 * undecoded (fix-FT/wp-kill-attempt-judgments/r08_tierPaired-605.txt).
 */
const unpressedWallsCache = epochWeakMap<
  ReadonlyArray<{ spellId: string; name: string }>,
  ReadonlyArray<{ spellId: string; name: string }>
>();
export function unpressedWallsOwned(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): ReadonlyArray<{ spellId: string; name: string }> {
  // keyed by the memoised kit rows: the same round answers with the same
  // array (the tier is asked per attempt and per window)
  const rows = unusedKitRows(unit, combat);
  let walls = unpressedWallsCache.get(rows);
  if (!walls) {
    // an Aura Mastery in a Concentration-Aura paladin's hand is no wall
    // (`isNoWallButtonOf`, ruling R53: no `gated (Aura Mastery in hand)`)
    walls = rows.filter(
      (r) =>
        WALL_IN_HAND_MIT_IDS.has(r.spellId) &&
        !isNoWallButtonOf(r.spellId, unit, combat),
    );
    unpressedWallsCache.set(rows, walls);
  }
  return walls;
}

/**
 * The names a kit line can print for a `WALL_IN_HAND_MIT_IDS` wall — the
 * class catalog's name of the id and the official one — so the gate that
 * reads the tier back off the text (`checkKillTierWallOwnership`) asks "is
 * this `[UNUSED]` kit entry a 20–99 % wall" of the same set the tier does. No
 * catalog ability carries one of these names under an id outside the set
 * (pinned in killTierWallOwnership.test.ts).
 */
export function wallInHandKitNames(): ReadonlySet<string> {
  const names = new Set<string>();
  for (const id of WALL_IN_HAND_MIT_IDS) {
    const official = spellEffectData[id]?.name;
    if (official) names.add(official);
    for (const cls of classMetadata)
      for (const a of cls.abilities) if (a.spellId === id) names.add(a.name);
  }
  return names;
}

/**
 * The enemy's walls of WALL_IN_HAND_MIT_IDS, each with "was it in hand at
 * `atSeconds`". This asks
 * a different question from getDefensiveStateAtTime above ("is any major
 * defensive up") — the id set is the 20–99 % wall subset and the answer feeds
 * the tier, so it gets its own pass rather than filtering that function's
 * name-keyed output.
 *
 * Two ways a wall is in hand:
 *  - the unit PRESSED it (a cast anywhere in its events) and it is off
 *    cooldown at `atSeconds` — cdAvailableAt over the observed casts,
 *    unchanged;
 *  - the unit OWNS it and has not pressed it this round (`unpressedWallsOwned`)
 *    — ready the whole round, since nothing spent it. R08 (b), user ruling
 *    2026-10-11: until then only the first counted ("no cast, no proof they
 *    run it" — the reasoning of ccAvoidanceOptionsAt), while the loadout had
 *    decided ownership from talents and the spec baseline since 2026-09-30
 *    (C4). One prompt printed `Unending Resolve [180s, lasts 8s] [UNUSED]`
 *    for an enemy and called him `PRIME (no trinket, no 20-99% wall in hand)`
 *    — the less a unit had pressed, the softer it read (f4da82c5; the
 *    PV334 audit ruled a swap-target conclusion built on it OVERSTATED).
 *    "Does he have the wall" is now the ledger's answer in both places; the
 *    tier model itself (prime > gated > locked, 2026-08-18; any 20–99 % wall,
 *    2026-09-04; immunities take no part) is untouched.
 */
export function wallsAt(
  enemy: ICombatUnit,
  atSeconds: number,
  combat: AtomicArenaCombat,
): { spellId: string; name: string; inHand?: Readiness }[] {
  const pressed = pressedWallsAt(enemy, atSeconds, combat);
  return [
    ...pressed,
    // A wall with a cast anywhere in the unit's events is among the pressed,
    // whatever they say.
    ...unpressedWallsOwned(enemy, combat)
      .filter((row) => !pressed.some((w) => w.spellId === row.spellId))
      .map((row) => ({
        ...row,
        inHand: unpressedReadiness(enemy, combat, row.spellId, atSeconds),
      })),
  ];
}

/** A button the ledger's ownership rule gives the unit and nobody pressed:
 * in hand all round by the ledger, and what the action stack says of it. */
function unpressedReadiness(
  enemy: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  atSeconds: number,
): Readiness {
  return pressReadiness(
    true,
    enemy,
    spellId,
    combat.startTime + atSeconds * 1000,
    { button: true },
  );
}

/** The enemy's PvP trinket beside the action stack's answer, as the tier
 * takes it: a racial's shared lock softens nobody (ruling P-b7), so a trinket
 * only that lock holds is the trinket's own ledger's. */
export function trinketReadiness(
  enemy: ICombatUnit,
  atSeconds: number,
  combat: AtomicArenaCombat,
): Readiness {
  const isHealer = isHealerSpec(enemy.spec);
  const today = getTrinketStateAtTime(
    enemy,
    atSeconds,
    combat.startTime,
    isHealer,
  );
  const atMs = combat.startTime + atSeconds * 1000;
  const r = pressReadiness(today, enemy, MEDALLION_SPELL_ID, atMs, {
    button: true,
  });
  const locked = () =>
    breakAbilityPresses(enemy).some(
      (p) =>
        SHARED_CD_RACIAL_SPELL_IDS.has(p.spellId) &&
        p.ts <= atMs &&
        atMs < p.ts + racialTrinketLockoutMs(p.spellId, isHealer),
    );
  return today && !STANDING.ready(r) && locked() ? ledgerSays(true) : r;
}

/** The walls of `WALL_IN_HAND_MIT_IDS` the enemy pressed this round, each
 * with "was it in hand at `atSeconds`" — none where the wall is not asked. */
function pressedWallsAt(
  enemy: ICombatUnit,
  atSeconds: number,
  combat: AtomicArenaCombat,
): { spellId: string; name: string; inHand?: Readiness }[] {
  const matchStartMs = combat.startTime;
  const castsBySpell = new Map<string, { timeSeconds: number }[]>();
  for (const cast of enemy.spellCastEvents) {
    if (cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    const { spellId } = cast;
    if (!spellId || !WALL_IN_HAND_MIT_IDS.has(spellId)) continue;
    if (isNoWallButtonOf(spellId, enemy, combat)) continue;
    const arr = castsBySpell.get(spellId) ?? [];
    arr.push({
      timeSeconds: (cast.logLine.timestamp - matchStartMs) / 1000,
    });
    castsBySpell.set(spellId, arr);
  }
  return [...castsBySpell.keys()].map((spellId) => {
    const name = spellEffectData[spellId]?.name ?? spellId;
    // admission on the official number, like every other ≥ 30 s gate
    if ((effectiveCooldownSeconds(spellId) ?? 0) < 30) return { spellId, name };
    // The enemy's talent-resolved cooldown and charges, as the sibling
    // getDefensiveStateAtTime reads them: a second charge or a talented
    // cooldown was read as "spent" and the tier went prime instead of gated
    // (talent impact audit 2026-09-26).
    // the shared cooldown model (`unitCooldownReadiness`, cooldown mastery
    // round 2026-10-20) — the enemy's own presses with their per-press
    // talent effects
    // "in hand when the attempt began": only presses strictly before it
    // spend it — the ledger's same-instant slack read a Darkness pressed
    // 41 ms after the Bestial Wrath that opened the attempt as already
    // spent and called the target PRIME (fact5 retest r2 e49b7c3b 2:40)
    const inHand = unitCooldownReadiness(enemy, combat, spellId, atSeconds, {
      before: true,
    });
    return { spellId, name, inHand };
  });
}

// ---------------------------------------------------------------------------
// Main analysis
// ---------------------------------------------------------------------------

/**
 * For each offensive window (from computeOffensiveWindows), snapshots ALL enemies
 * at the window start and flags whether a better target was available than the
 * enemy whose defensives triggered the window.
 *
 * Only surfaces windows where at least two enemies are present (otherwise there's
 * no target selection decision to make).
 *
 * `windows` is narrowed to a `Pick` (not the full `IOffensiveWindow`) because
 * that is the entire surface this function reads — OFFENSIVE-002
 * (burst-into-mitigation, candidateFindings.ts) feeds it a synthetic window
 * built straight from a burst-ledger entry's own span/target, reusing this
 * exact softness-comparison predicate instead of re-deriving betterTarget
 * logic a second time (CLAUDE.md shared-predicate rule) or fabricating the
 * unused `IOffensiveWindow` fields (friendlyDamageInWindow, bursts, …).
 */
export function analyzeKillWindowTargetSelection(
  windows: Pick<
    IOffensiveWindow,
    "targetUnitId" | "fromSeconds" | "toSeconds" | "durationSeconds"
  >[],
  enemies: ICombatUnit[],
  combat: AtomicArenaCombat,
  /** what a wall nothing proves counts as: in hand it makes the attacked
   * enemy the wrong choice, gone it makes another the better one. None for
   * a reader who states it: he is told what holds whatever it was. */
  say?: Say,
): IKillWindowTargetEval[] {
  if (enemies.length < 2) return [];

  const results: IKillWindowTargetEval[] = [];

  for (const window of windows) {
    if (window.durationSeconds < MIN_WINDOW_SECONDS) continue;

    const focusedEnemy = enemies.find((e) => e.id === window.targetUnitId);
    if (!focusedEnemy) continue;

    // a dead enemy is no alternative (codex 85-tk-L5-T278-1 #1: a monk
    // dead at 3:24.845 ranked "prime" for a 3:30 window once his wiped
    // Adaptation lockout read on cooldown, T278)
    const windowStartMs = combat.startTime + window.fromSeconds * 1000;
    const otherEnemies = enemies.filter(
      (e) => e.id !== window.targetUnitId && !isDeadAt(e, windowStartMs),
    );
    if (otherEnemies.length === 0) continue;

    const focusedSnapshot = snapshotEnemy(
      focusedEnemy,
      window.fromSeconds,
      combat,
      say,
    );
    const otherSnapshots = otherEnemies.map((e) =>
      snapshotEnemy(e, window.fromSeconds, combat, say && unlessDown(say)),
    );

    // The only claim the 2026-08-18 corpus validation supports: focusing a
    // non-prime enemy while a prime one exists (prime converts 2.5–6x above
    // the rest). No margin constant, no score arithmetic — a strict tier
    // difference or nothing. Among multiple prime alternatives, name the
    // lowest-HP one (HP was the strongest same-tier ranking signal measured:
    // top-vs-bottom quartile 27.7x). Unknown HP sorts last, never invented.
    const lowestHp = (of: readonly IEnemySnapshot[]) =>
      of.reduce<IEnemySnapshot | null>((best, s) => {
        if (!best) return s;
        return (s.hpPercent ?? Infinity) < (best.hpPercent ?? Infinity)
          ? s
          : best;
      }, null);
    const bestAlternative = lowestHp(
      otherSnapshots.filter((s) => s.tier === "prime"),
    );
    const open = otherSnapshots.some((s) => !s.tier);
    const anyPrime = bestAlternative !== null || (open ? undefined : false);
    // (one nobody knows the tier of, and that would be named if it is prime:
    // "should have hit" has no name that holds, and says nothing without one)
    const named =
      lowestHp(otherSnapshots.filter((s) => s.tier === "prime" || !s.tier)) ===
      bestAlternative;
    const betterTargetExists =
      focusedSnapshot.tier === "prime" || anyPrime === false
        ? false
        : focusedSnapshot.tier && anyPrime && named
          ? true
          : undefined;

    results.push({
      windowFromSeconds: window.fromSeconds,
      windowToSeconds: window.toSeconds,
      focusedTarget: focusedSnapshot,
      otherTargets: otherSnapshots,
      betterTargetExists,
      betterTargetName: betterTargetExists
        ? bestAlternative?.playerName
        : undefined,
      betterTargetSpec: betterTargetExists
        ? bestAlternative?.playerSpec
        : undefined,
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// Formatter
// ---------------------------------------------------------------------------

function fmtHp(hp: number | null): string {
  if (hp === null) return "HP unknown";
  return `${Math.round(hp)}% HP`;
}

function fmtDefensives(snap: IEnemySnapshot): string {
  if (
    snap.defensivesAvailable.length === 0 &&
    snap.defensivesUnavailable.length === 0
  ) {
    // (…that anybody could tell of)
    return snap.defensivesUntold ? "" : "no defensives tracked";
  }
  const parts: string[] = [];
  if (snap.defensivesUnavailable.length > 0) {
    parts.push(
      `no defensives (${snap.defensivesUnavailable.join(", ")} spent)`,
    );
  } else if (snap.defensivesAvailable.length > 0) {
    parts.push(`defensives up: ${snap.defensivesAvailable.join(", ")}`);
  }
  parts.push(
    snap.noPressableTrinket
      ? "no pressable PvP trinket"
      : snap.trinketAvailable === undefined
        ? ""
        : snap.trinketAvailable
          ? "trinket available"
          : "trinket on CD",
  );
  return parts.filter(Boolean).join(", ");
}

export function formatKillWindowTargetSelectionForContext(
  evals: IKillWindowTargetEval[],
): string[] {
  if (evals.length === 0) return [];

  const lines: string[] = [];
  lines.push(
    "KILL WINDOW TARGET SELECTION — per-window enemy state comparison:",
  );

  for (const ev of evals) {
    lines.push("");
    lines.push(
      `  Window ${fmtTime(ev.windowFromSeconds)}–${fmtTime(ev.windowToSeconds)}:`,
    );

    // Focused target
    const f = ev.focusedTarget;
    lines.push(
      `    Focused: ${f.playerSpec} (${f.playerName}) — ${fmtHp(f.hpPercent)}, ${fmtDefensives(f)} ${fmtTier(f)}`,
    );

    // Alternatives
    for (const o of ev.otherTargets) {
      lines.push(
        `    Other:   ${o.playerSpec} (${o.playerName}) — ${fmtHp(o.hpPercent)}, ${fmtDefensives(o)} ${fmtTier(o)}`,
      );
    }

    if (ev.betterTargetExists && ev.betterTargetSpec && ev.betterTargetName) {
      lines.push(
        `    ⚠ Better target available: ${ev.betterTargetSpec} (${ev.betterTargetName}) had no trinket and no stun-usable defensive, while the focused target did`,
      );
    }
    // No line otherwise — the old "✓ Focused target was the correct or
    // equivalent choice" certificate was backed by the same unvalidated score
    // as the accusation and printed on 61.9% of windows; absent a validated
    // claim, print facts only (2026-08-18 redesign).
  }

  return lines;
}

/** Tier annotation for the prompt: the state itself plus what makes it so —
 * for gated the coach needs to know WHICH card to bait. */
function fmtTier(snap: IEnemySnapshot): string {
  switch (snap.tier) {
    case "prime":
      return "[kill-opportunity: PRIME — no trinket, no 20-99% wall in hand]";
    case "gated":
      return `[kill-opportunity: gated — ${snap.wallsInHand.join("/")} in hand]`;
    case "locked":
      return snap.noPressableTrinket
        ? "[kill-opportunity: locked — no pressable PvP trinket]"
        : "[kill-opportunity: locked — trinket up]";
    default:
      return "";
  }
}
