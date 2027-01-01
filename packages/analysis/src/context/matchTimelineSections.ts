import { ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { CD_WASTE_PRESSURE_HP_PCT } from "../analysis/candidateFindings";
import { saveCoversPressureOn } from "../analysis/candidates/cooldownTiming";
import { isNotMajorDefensive } from "../data/abilityProfile";
import { BACKLASH_AURA_CC_TYPE } from "../data/backlashCc";
import {
  CLOAK_OF_SHADOWS_ID,
  CLOAK_OF_SHADOWS_LABEL,
  CLOAK_OF_SHADOWS_SHORT_LABEL,
} from "../data/cloakOfShadowsLabel";
import { PERIODIC_DAMAGE_AURA_IDS } from "../data/periodicAuraGenerated";
import { getEnglishSpellName } from "../data/spellEffectData";
import { buildAuraIntervals } from "../utils/auraIntervals";
import { isNoWallButtonOf } from "../utils/auraMasteryBranch";
import {
  controlLetsPress,
  enemySourceIds,
} from "../utils/cannotCastIntervals";
import {
  breakableCcBeforeDeath,
  deathCutCcBeforeDeath,
  deathNoBreakableCcPhrase,
  IPlayerCCTrinketSummary,
  pvpTrinketStateAt,
  renderedCcDuration,
  rendersCcOnTeamLine,
} from "../utils/ccTrinketAnalysis";
import { isGhostAtRenderSecondOf } from "../utils/combatStates";
import {
  cdCanHelpAnotherUnit,
  cdHelpsRecipient,
  cdIsDeathSaveOf,
  cdIsProcOnly,
  cdNeverSpent,
  cdReadinessInTime,
  DEFENSIVE_TAGS,
  getUnitHpAtTimestamp,
  ghostEndTroughInWindow,
  gridEndpointHpPct,
  gridHpSample,
  HP_SAMPLE_RADIUS_MS,
  IDamageBucket,
  IMajorCooldownInfo,
  isGhostEndWindow,
  isHealerSpec,
  isHpTroughWorthPrinting,
  isSpikeHealedThrough,
  kitSpellNameOf,
  lockoutDebuffStopsPressAtDeath,
  PRESSURE_WINDOWS_TOP_N,
  specToBenchmarkKey,
  specToString,
  usableWhileStunned,
  windowTroughOffGhost,
} from "../utils/cooldowns";
import {
  COUNTERFACTUAL_WINDOW_S,
  DECISIVE_MARGIN_PCT,
  ICounterfactualHit,
  IMitigationAuditRow,
} from "../utils/counterfactual";
import { controlUntoldAtDeath,
  enemyTargetReaches,
  kickClosesButtonAtDeath,
  lockoutWindowCcSpellIds,
  wasLockedOutByStunOnly,
  wasLockedOutThroughWindow,
  wasSpellLockedOutThroughWindow,
} from "../utils/deathOutcomeAnalysis";
import { TIME_DILATION_ID } from "../utils/deferralShield";
import { getAuraType } from "../utils/dispelAnalysis";
import type { IDispelReturnedRun } from "../utils/dispelReturn";
import {
  ENEMY_DEF_DEFLECTS_WORDS,
  immunitySchoolWords,
} from "../utils/enemyDefensives";
import {
  HEAL_ABSORB_SELF_SAVE_IDS,
  healAbsorbDeathLine,
  healAbsorbUseOf,
  healerCreditOf,
} from "../utils/healAbsorbSave";
import {
  documentRecordsAttackSpell,
  isRedistributedDamageRow,
  sumAbsorbedPressure,
} from "../utils/incomingPressure";
import { executeKillingBlowOf } from "../utils/killingBlow";
import {
  fmtTime,
  renderedWindowSeconds,
  toRenderSecond,
} from "../utils/renderGrid";
import { type ManaFallback, manaReadingAt } from "../utils/resourceAt";
import { buildRosterSides, type RosterSides } from "../utils/rosterSide";
import { benchmarks } from "../utils/specBaselines";
import { OFFENSIVE_CD_SPELL_IDS } from "../utils/spellDanger";
import { sayingHeld } from "../utils/stackReadiness";
import type { ReflectedAbsorbOwnIds } from "./spellOutcomeLines";
import {
  damageEventLabel,
  DMG_SPIKE_THRESHOLD,
  getTopDamageSourcesInWindow,
} from "./timelineHelpers";

// ── Rot Pressure (F147) ─────────────────────────────────────────────────────

/**
 * Auras DB2 gives a periodic damage effect that the log never ticks on a
 * player: applied in 31, 21 and 18 of the 91 fact7 files, no
 * SPELL_PERIODIC_DAMAGE row of any of them. A root is no DoT.
 * @internal exported for data/curatedIdRegistry (corpus rot scan)
 */
export const DOT_AURA_NEVER_TICKS_IDS: ReadonlySet<string> = new Set([
  "339", // Entangling Roots
  "102359", // Mass Entanglement
  "460614", // Entangling Roots (the 3 s variant)
]);

/**
 * Is this aura a damage-over-time: DB2 says it deals periodic damage
 * (`PERIODIC_DAMAGE_AURA_IDS`, aura 3 / 53 / 89), and the log does tick it.
 * Replaced a hand list of ids and name substrings (fact7 D32, F21): see
 * `scripts/datagen/genPeriodicAuras.ts` for what the forward check found.
 * Re-runnable: `corpusFactScan5` `dotTableForward`.
 */
/**
 * The `N%/s` of a `[DMG SPIKE]` line's HP span (advice repair 03, C16). A
 * rate under half a point a second rounded to a signed zero — `96% -> 92%
 * HP, -0%/s`, `45% -> 47% HP, +0%/s` (383f093b r0; 12 of the 612 rates on the
 * 37 deep-review rounds) — so it keeps one decimal there (`-0.4%/s`), and a
 * rate that is zero at one decimal is a plain `0%/s`. Every other rate is
 * the whole number it was.
 */
/** The two clause heads of a `[DMG SPIKE]` line's CC-cover note. */
export const ENEMY_CC_IN_WINDOW_WORDS = "enemy CC in window";

/**
 * What the CC-cover note counts (advice repair 03, C13). The list mirrors
 * the `[CC ON TEAM]` lines (`ccInstances` through `rendersCcOnTeamLine`), so
 * a silence with a `[SILENCE]` line or a kick's school lockout is not in
 * it — and `no enemy CC in window` read as "nobody was stopped from acting"
 * (a98213b2 r0: the healer was silenced for 2 s inside a window that said
 * it). Legended when a line carries either clause. The legend does not
 * spell the line's bracketed tag or put a colon after the words: the gate
 * (`checkDmgSpikeCcCoverConsistency`) finds data lines by both.
 */
export const ENEMY_CC_IN_WINDOW_LEGEND = `  \`${ENEMY_CC_IN_WINDOW_WORDS}\` / \`no ${ENEMY_CC_IN_WINDOW_WORDS}\` on a damage-spike line count only the controls on your team that have a [CC ON TEAM] line. A silence (its [SILENCE] line) or a kick's school lockout in the window is not in it: \`no ${ENEMY_CC_IN_WINDOW_WORDS}\` does not say nobody on your team was silenced or locked out then.`;

export function fmtHpRatePerSec(pctPerSec: number): string {
  const sign = pctPerSec > 0 ? "+" : "";
  const whole = pctPerSec.toFixed(0);
  if (Number(whole) !== 0) return `${sign}${whole}%/s`;
  const tenth = pctPerSec.toFixed(1);
  return Number(tenth) === 0 ? "0%/s" : `${sign}${tenth}%/s`;
}

export function isDotAura(spellId: string): boolean {
  return (
    PERIODIC_DAMAGE_AURA_IDS.has(spellId) &&
    !DOT_AURA_NEVER_TICKS_IDS.has(spellId)
  );
}

interface IDotInterval {
  spellId: string;
  spellName: string;
  startMs: number;
  endMs: number;
}

function extractPlayerDotIntervals(
  player: ICombatUnit,
  matchStartMs: number,
  matchEndMs: number,
  casters: ReadonlyMap<string, ICombatUnit>,
  /** every unit of the round, pets included: the other holders of a
   * caster's copy a per-hit walk reads (T345 Dawnlight) */
  units?: Readonly<Record<string, ICombatUnit>>,
): IDotInterval[] {
  // fact8 D19: `buildAuraIntervals`' runs, not a reading of its own: a run
  // whose REMOVED the log lost ends at its official length and a later
  // APPLIED opens its own (34d5e5bc: the first Deathmark stayed open from
  // 27.8 s to the second one's REMOVED at 202.7 s, one DoT too many at 2:36).
  // A DoT a Mind-Controlled unit put on, its REMOVED under the controller,
  // closes there too (87ba9256).
  const dots = (player.auraEvents ?? []).filter(
    (e) =>
      e.logLine.timestamp <= matchEndMs &&
      isDotAura(e.spellId ?? "") &&
      getAuraType(e) !== "BUFF",
  );
  const runs = buildAuraIntervals(
    { ...player, auraEvents: dots } as ICombatUnit,
    { startTime: matchStartMs, endTime: matchEndMs, units },
    casters,
    player.auraEvents,
  );
  return runs.map((iv) => {
    const startMs = matchStartMs + Math.round(iv.fromS * 1000);
    const cappedEndMs = matchStartMs + Math.round(iv.toS * 1000);
    return {
      spellId: iv.spellId,
      spellName: getEnglishSpellName(iv.spellId, iv.spellName),
      startMs,
      // An official-length cap is a guess the ticks overrule — in the
      // interval builder, for every reader (pipeline T193; first met here:
      // Deadly Poison re-applied writes no REFRESH, 0a7d35e2 capped at 276.3
      // with its last tick at 281.5).
      endMs: cappedEndMs,
    };
  });
}

/** [ROT PRESSURE]'s four numbers — the predicate below and the legend that
 * defines the line read the same constants (FT-T15 M5). */
export const ROT_PRESSURE_HP_PCT = 40;
export const ROT_PRESSURE_MIN_DOTS = 3;
export const ROT_PRESSURE_MIN_SECONDS = 4;
export const ROT_PRESSURE_MIN_PERIODIC_SHARE = 0.5;

/** FT-T15 M5: the family had no definition anywhere in the prompt (1,155
 * lines on the 605 capture, 0 legends). Printed by formatTimeline only when
 * a line of the family rendered. States what `emitRotPressureEntries`
 * computes, nothing more. */
export const ROT_PRESSURE_LEGEND: readonly string[] = [
  `  [ROT PRESSURE] = a player of either team spent ${ROT_PRESSURE_MIN_SECONDS} whole seconds in a row under ${ROT_PRESSURE_HP_PCT}% HP with ${ROT_PRESSURE_MIN_DOTS} or more tracked`,
  `    damage-over-time debuffs on them, and at least ${Math.round(ROT_PRESSURE_MIN_PERIODIC_SHARE * 100)}% of the damage they took in those ${ROT_PRESSURE_MIN_SECONDS} s was periodic. Printed once per`,
  "    such stretch, at the second it is reached, with the HP and the DoT count of that second.",
];

/**
 * Rot Pressure Detection (F147). Emits a [ROT PRESSURE] entry for each player that
 * sustains ≥ROT_PRESSURE_MIN_SECONDS consecutive seconds below ROT_PRESSURE_HP_PCT% HP
 * with ≥ROT_PRESSURE_MIN_DOTS active DoTs, where the recent damage was majority
 * periodic. Pushes entries via the `addEntry` callback.
 */
export function emitRotPressureEntries(params: {
  allPlayers: ICombatUnit[];
  /** every unit of the round (pets too), when the caller has them; absent
   * ⇒ the players stand in for them */
  allUnits?: readonly ICombatUnit[];
  matchStartMs: number;
  matchEndMs: number;
  matchDurationS: number;
  pid: (name: string) => string;
  /** FT-T15 ⑤a: the timeline's roster label for a player of EITHER side
   * (`allPlayers` holds both teams, and `pid` knows the friendly roster
   * only — an enemy printed as its bare character name, realm cut off:
   * 660 of 1,155 lines on the 605 capture). Resolved by the unit, not its
   * name. Absent ⇒ `pid(name)` as before, for callers without a roster. */
  labelOf?: (player: ICombatUnit) => string;
  addEntry: (timeSeconds: number, ...lines: string[]) => void;
}): void {
  const {
    allPlayers,
    allUnits,
    matchStartMs,
    matchEndMs,
    matchDurationS,
    pid,
    labelOf,
    addEntry,
  } = params;
  const rotSides = buildRosterSides(allPlayers);

  const casters = new Map(allPlayers.map((u) => [u.id, u]));
  const units = allUnits
    ? Object.fromEntries(allUnits.map((u) => [u.id, u]))
    : undefined;
  for (const player of allPlayers) {
    const dotIntervals = extractPlayerDotIntervals(
      player,
      matchStartMs,
      matchEndMs,
      casters,
      units,
    );
    const durationSeconds = Math.floor(matchDurationS);
    const dotCounts = new Array(durationSeconds + 1).fill(0);
    for (const interval of dotIntervals) {
      const startSec = Math.max(
        0,
        Math.ceil((interval.startMs - matchStartMs) / 1000),
      );
      const endSec = Math.min(
        durationSeconds,
        Math.floor((interval.endMs - matchStartMs) / 1000),
      );
      for (let t = startSec; t <= endSec; t++) {
        dotCounts[t]++;
      }
    }

    let consecutiveRotSeconds = 0;
    let emittedForThisBlock = false;

    for (let t = 0; t <= durationSeconds; t++) {
      const tsMs = matchStartMs + t * 1000;
      const dotCount = dotCounts[t];

      // a `ghost` second (Spirit of Redemption) has no HP reading: the form's
      // HP fields keep the last value, and every tick on it is IMMUNE (T07,
      // fact12 A12: 7edc099d r0 2:37 `at 36% HP with 3 active DoTs`)
      const hp = isGhostAtRenderSecondOf(player, matchStartMs, t)
        ? null
        : getUnitHpAtTimestamp(player, tsMs, HP_SAMPLE_RADIUS_MS);

      if (
        hp !== null &&
        hp < ROT_PRESSURE_HP_PCT &&
        dotCount >= ROT_PRESSURE_MIN_DOTS
      ) {
        consecutiveRotSeconds++;
        if (
          consecutiveRotSeconds >= ROT_PRESSURE_MIN_SECONDS &&
          !emittedForThisBlock
        ) {
          const windowStartMs = tsMs - ROT_PRESSURE_MIN_SECONDS * 1000;
          const windowEndMs = tsMs;

          const { periodicDmg, totalDmg } = rotPressureDamageInWindow(
            player,
            windowStartMs,
            windowEndMs,
            rotSides,
          );

          // no damage at all is no "at least half of it periodic" (T07,
          // fact12 B14: the form's window passed on `totalDmg === 0`)
          if (
            totalDmg > 0 &&
            periodicDmg / totalDmg >= ROT_PRESSURE_MIN_PERIODIC_SHARE
          ) {
            addEntry(
              t,
              `${fmtTime(t)}  [ROT PRESSURE]   ${labelOf ? labelOf(player) : pid(player.name)} (${specToString(player.spec)}) at ${Math.round(hp)}% HP with ${dotCount} active DoTs`,
            );
            emittedForThisBlock = true;
          }
        }
      } else {
        consecutiveRotSeconds = 0;
        emittedForThisBlock = false;
      }
    }
  }
}

/**
 * The damage a `[ROT PRESSURE]` window weighs (its four seconds before the
 * line's second, both ends inclusive): every `damageIn` row's amount, and
 * the periodic part. The line needs `totalDmg > 0` and a periodic share of
 * at least `ROT_PRESSURE_MIN_PERIODIC_SHARE`; scan5 `fact12d`
 * (`rotPressureNoDamage`) reads this same sum (codex B9 #3: a zero-amount
 * periodic row is a row, not damage).
 */
export function rotPressureDamageInWindow(
  player: Pick<ICombatUnit, "id" | "reaction" | "damageIn">,
  windowStartMs: number,
  windowEndMs: number,
  /** the round's roster sides (`buildRosterSides` over the players) */
  sides?: RosterSides,
): { periodicDmg: number; totalDmg: number } {
  let periodicDmg = 0;
  let totalDmg = 0;
  for (const dmg of player.damageIn) {
    // health the player's own side moved onto it is no damage to take a
    // periodic share of (pipeline T223; codex 85-tk-WIN-T223-1 #4)
    if (isRedistributedDamageRow(player, dmg, sides)) continue;
    if (dmg.timestamp >= windowStartMs && dmg.timestamp <= windowEndMs) {
      const amount = Math.abs(dmg.effectiveAmount || dmg.amount);
      totalDmg += amount;
      if (
        dmg.logLine.event === "SPELL_PERIODIC_DAMAGE" ||
        dmg.logLine.event === "SPELL_PERIODIC_DAMAGE_SUPPORT"
      ) {
        periodicDmg += amount;
      }
    }
  }
  return { periodicDmg, totalDmg };
}

// ── [DMG SPIKE] events ──────────────────────────────────────────────────────

/** A spike total as every `[DMG SPIKE]` figure prints it: `0.89M`. */
const spikeM = (totalDamage: number): string =>
  `${(totalDamage / 1_000_000).toFixed(2)}M`;

/**
 * D4 (user ruling 2026-10-10): the legend sentence that says the `[DMG SPIKE]`
 * list is capped, by the ranking `selectPressureWindows` uses — the largest
 * `PRESSURE_WINDOWS_TOP_N` totals over the whole team, a unit's own windows
 * never overlapping, each at least `DMG_SPIKE_THRESHOLD`. The cap itself is
 * the signed 2026-08-23 ruling and does not move; until now nothing in the
 * prompt said it existed (88 % of 3,520 prompts print exactly five lines).
 * A function, not a constant: both numbers are other modules' and are read
 * when the legend is built, not while this module loads.
 */
export function dmgSpikeListLegend(): string {
  return `    Only the round's ${PRESSURE_WINDOWS_TOP_N} largest windows are listed — ranked by \`N\` across your whole team, no two of one unit's overlapping — and only those of ${spikeM(DMG_SPIKE_THRESHOLD)} or more.`;
}

/**
 * D4, second half: the one line that counts the windows the cap dropped —
 * `Not listed this round: 8 more [DMG SPIKE] windows of 0.30M or more
 * (largest: 0.89M on 2(HDHunter) at 1:01–1:11).` — printed under the legend
 * sentence, and only when there is one. It opens on a word, not on the
 * count: a legend line must never read as a timestamped entry to anything
 * that looks at a line's first characters.
 *
 * `notListed` is `selectPressureWindows(...).notListed` with
 * `notListedMinDamage = DMG_SPIKE_THRESHOLD`: the same greedy walk that
 * picked the listed five, carried on past the cap — never a second
 * derivation. A window that starts past the match end would not have printed
 * even without the cap (`addEntry`, B103) and is not counted. Every figure is
 * formatted as the `[DMG SPIKE]` lines format theirs (total, roster label,
 * `fmtTime` bounds), and the gate reads the line back through
 * `parseDmgSpikesNotListed`.
 */
export function formatDmgSpikesNotListed(params: {
  notListed: ReadonlyArray<IDamageBucket>;
  matchEndSeconds: number;
  pid: (name: string) => string;
}): string | null {
  const dropped = params.notListed.filter(
    (w) =>
      w.totalDamage >= DMG_SPIKE_THRESHOLD &&
      w.fromSeconds <= params.matchEndSeconds,
  );
  if (dropped.length === 0) return null;
  // largest first already (the walk's order); do not rely on it
  const top = dropped.reduce((a, b) => (b.totalDamage > a.totalDamage ? b : a));
  const one = dropped.length === 1;
  return (
    `    Not listed this round: ${dropped.length} more [DMG SPIKE] window${one ? "" : "s"} of ${spikeM(DMG_SPIKE_THRESHOLD)} or more ` +
    `(${one ? "" : "largest: "}${spikeM(top.totalDamage)} on ${params.pid(top.targetName)} at ${fmtTime(top.fromSeconds)}–${fmtTime(top.toSeconds)}).`
  );
}

const DMG_SPIKES_NOT_LISTED_RE =
  /^\s*Not listed this round: (\d+) more \[DMG SPIKE\] windows? of (\d+\.\d{2})M or more \((?:largest: )?(\d+\.\d{2})M on (\S+) at (\d+):(\d{2})–(\d+):(\d{2})\)\.$/;
/** `formatDmgSpikesNotListed`'s line read back (amounts in M, bounds in
 * whole seconds); null for any other line. */
export function parseDmgSpikesNotListed(line: string): {
  count: number;
  thresholdM: number;
  largestM: number;
  unit: string;
  fromSec: number;
  toSec: number;
} | null {
  const m = line.match(DMG_SPIKES_NOT_LISTED_RE);
  if (!m) return null;
  return {
    count: Number(m[1]),
    thresholdM: Number(m[2]),
    largestM: Number(m[3]),
    unit: m[4]!,
    fromSec: Number(m[5]) * 60 + Number(m[6]),
    toSec: Number(m[7]) * 60 + Number(m[8]),
  };
}

/**
 * Emits [DMG SPIKE] entries for each pressure window at or above DMG_SPIKE_THRESHOLD,
 * annotating HP velocity, absorbs, and top damage sources. Pushes entries via `addEntry`.
 */
export function emitDmgSpikeEntries(params: {
  pressureWindows: IDamageBucket[];
  friends: ICombatUnit[];
  matchStartMs: number;
  pid: (name: string) => string;
  playerIdMap?: Map<string, number>;
  enemyIdMap?: Map<string, number>;
  /** summon GUID → owner name (`buildSummonOwnerNames`) */
  summonOwners?: ReadonlyMap<string, string>;
  /** unit GUID → roster side (`buildRosterSides`) */
  rosterSides?: RosterSides;
  /** unit GUID → name, to label an attacker known only by id (absorbs) */
  unitNames?: ReadonlyMap<string, string>;
  /** 与 [CC ON TEAM] 行同源的 CC 实例(analyzePlayerCCAndTrinket 产出)——
   *  「敌方 CC 掩护」标注只做窗口重叠 join,不重新推导任何 CC 事实。
   *  缺省时不渲染标注(手搭 fixture 兼容;生产调用点总是传)。 */
  ccTrinketSummaries?: IPlayerCCTrinketSummary[];
  /** owner 名(角色化命名用:you)。 */
  ownerName?: string;
  /** 治疗名单(角色化命名用:healer)。 */
  healerNames?: string[];
  /** the round's end (`roundEndMs`); a low is not read past it (fact10 D30) */
  roundEndAtMs?: number;
  /** T629: the absorb rows the [REFLECTED] allocator credited to a direct
   * return (`reflectedReturnAbsorbOwnIds` over the units the [REFLECTED]
   * lines read) — the top sources fold them into the return's entry */
  reflectedAbsorbOwnIds?: ReflectedAbsorbOwnIds;
  /** T675 (ruling R235): `dispelReturnedRuns` over the round's units */
  dispelReturns?: ReadonlyMap<string, readonly IDispelReturnedRun[]>;
  addEntry: (timeSeconds: number, ...lines: string[]) => void;
}): void {
  const {
    pressureWindows,
    friends,
    matchStartMs,
    pid,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
    ccTrinketSummaries,
    ownerName,
    healerNames,
    roundEndAtMs,
    reflectedAbsorbOwnIds,
    dispelReturns,
    addEntry,
  } = params;

  for (const pw of pressureWindows) {
    if (pw.totalDamage < DMG_SPIKE_THRESHOLD) continue;
    const dmgM = (pw.totalDamage / 1_000_000).toFixed(2);
    // The width of the DISPLAYED endpoints (`renderedWindowSeconds`): 10 for a
    // full bucket, as before; fewer for one that closed at its victim's death
    // or the round's end (T12 ① c) — `0:39–0:45 … in 6s`, not a raw 6.7
    // rounded to 7 beside endpoints 6 apart.
    const windowSec = renderedWindowSeconds(pw.fromSeconds, pw.toSeconds);
    // B20: Prevent Infinityk DPS on sub-second windows
    const dpsK = Math.round(pw.totalDamage / Math.max(1, windowSec) / 1000);

    const targetUnit = friends.find((f) => f.name === pw.targetName);
    // The sampling instant MUST be snapped to the render grid first: this
    // line's timestamp goes through fmtTime (floor), while [STATE] samples on
    // whole seconds. Sampling at the fractional pw.fromSeconds hits a different
    // advancedAction, so two lines under the same displayed second disagree
    // about HP (2026-07-20 eval: 26/50 matches, median 7pp). The radius is
    // HP_SAMPLE_RADIUS_MS everywhere, matching the [STATE] tick (same instant +
    // same radius ⇒ necessarily the same reading). A narrower ±1.5s for
    // critical windows once existed and has been deleted, see cooldowns.ts.
    const fromSec = toRenderSecond(pw.fromSeconds);
    const toSec = toRenderSecond(pw.toSeconds);
    // Both ends are the `[STATE]` tick of their second as a number
    // (`gridEndpointHpPct`, the burst ledger's `Target:` reading): the tick's
    // sampler with its clamp at 100, and 0 on a second the tick prints `dead`.
    //  - T12 ① c: a unit dead at the END second reads 0 there. The sampler
    //    alone returned whatever advanced action sat within its radius of a
    //    second the unit did not live to see (121-5-690: `33% -> 100% HP,
    //    +7%/s` over a death), or nothing at all.
    //  - 2026-10-11: the START is asked the same question. A bucket can open
    //    in its victim's death second (no earlier hit in the 10 s before the
    //    death opened one that covers it), and its start printed the last
    //    pre-death sample —
    //    `60% -> 0% HP, -60%/s` beside a tick reading `dead`. It reads
    //    `0% -> 0% HP, 0%/s` now, with no low and no outcome word
    //    (`isSpikeHealedThrough` needs a live end).
    const hpFrom = targetUnit
      ? gridEndpointHpPct(targetUnit, matchStartMs, fromSec)
      : null;
    const hpTo = targetUnit
      ? gridEndpointHpPct(targetUnit, matchStartMs, toSec)
      : null;
    let hpStr = "";
    if (hpFrom !== null && hpTo !== null) {
      const hpDelta = hpTo - hpFrom;
      const hpVelocity = hpDelta / Math.max(1, windowSec);
      // labelBias fix (3 independent judge batches, 2026-07-15): a [DMG SPIKE]
      // whose target ends the window at equal-or-higher HP reads as a severity
      // verdict on a non-event. Keep the tag and the percent format (the
      // Layer-A HP gate parses them) but state the outcome explicitly.
      //
      // …unless the endpoints hide a trough (2026-09-15 Opus baseline: 73/309
      // prompts read `81% -> 87% — healed through` over a window whose own
      // [STATE] tick showed 37%). "Worth printing" is isHpTroughWorthPrinting
      // (≥ 10 points under both endpoints, ruling A′14).
      //
      // FT-T03 (user ruling 2026-10-10, D7): the low is a TROUGH — the true
      // minimum of every sample inside the displayed seconds
      // (hpTroughInWindow), printed at the second it occurred — no longer the
      // lowest whole-second tick (141470d0: `low 33% @4:15` over a 6 % reading
      // 0.4 s later; 0e0663e6: `82% -> 98% HP — healed through` over 65 %).
      // The endpoints A / B stay [STATE] readings. The eval gate verifies the
      // weaker invariant: no tick inside the window reads below the low.
      const low = targetUnit
        ? // no low on a ghost second (codex 85-tk-B-T07-2)
          windowTroughOffGhost(
            targetUnit,
            matchStartMs,
            fromSec,
            toSec,
            roundEndAtMs,
          )
        : null;
      const trough =
        low !== null && isHpTroughWorthPrinting(hpFrom, hpTo, low.pct)
          ? low
          : null;
      const troughTag = trough
        ? `, low ${trough.pct}% @${fmtTime(trough.atSec)}`
        : "";
      const outcomeTag = isSpikeHealedThrough(hpFrom, hpTo, trough !== null)
        ? " — healed through"
        : "";
      hpStr = ` (${hpFrom}% -> ${hpTo}% HP, ${fmtHpRatePerSec(hpVelocity)}${troughTag}${outcomeTag})`;
    } else if (
      targetUnit &&
      hpFrom !== null &&
      isGhostEndWindow(targetUnit, matchStartMs, fromSec, toSec)
    ) {
      // codex B9 #2: the ghost end is withheld, the trough before it is not
      // (no rate, no outcome word: there is no end reading)
      const low = ghostEndTroughInWindow(
        targetUnit,
        matchStartMs,
        fromSec,
        toSec,
        roundEndAtMs,
        hpFrom,
      );
      hpStr = ` (${hpFrom}% -> ghost${low ? `, low ${low.pct}% @${fmtTime(low.atSec)}` : ""})`;
    }

    const benchmarkKey = targetUnit ? specToBenchmarkKey(targetUnit.spec) : "";
    let b = benchmarks.bySpec[benchmarkKey];

    // Fallback logic for missing specs: try generic spec for same class (e.g. Shadow -> Holy Priest baseline)
    if (!b && targetUnit) {
      const className = benchmarkKey.split(" ")[0];
      const fallbackKey = Object.keys(benchmarks.bySpec).find((k) =>
        k.startsWith(className),
      );
      if (fallbackKey) b = benchmarks.bySpec[fallbackKey];
    }

    const fromMs = matchStartMs + pw.fromSeconds * 1000;
    const toMs = matchStartMs + pw.toSeconds * 1000;
    // This used to scan `damageIn` for SPELL_ABSORBED — an event class that
    // array cannot contain (absorbs are their own group), so the annotation
    // printed on 0 of 2,952 windows across 600 new-season rounds. It reads the
    // shared incoming-pressure predicate now, same source the window itself
    // is built from.
    const totalAbsorbed = targetUnit
      ? sumAbsorbedPressure(targetUnit, fromMs, toMs, rosterSides)
      : 0;

    // printed whenever it has a figure, as the burst ledger's `(A of it
    // absorbed)`: the legend defines the part with no floor (fact7 D49,
    // 7acbefeb 1:05: 85k of a 1.77M spike unsaid)
    const absorbedM = (totalAbsorbed / 1_000_000).toFixed(2);
    const absorbStr = absorbedM === "0.00" ? "" : ` (${absorbedM}M absorbed)`;

    const topSources = targetUnit
      ? getTopDamageSourcesInWindow(
          targetUnit,
          toMs,
          pw.toSeconds * 1000 - pw.fromSeconds * 1000,
          3,
          playerIdMap,
          enemyIdMap,
          summonOwners,
          unitNames,
          rosterSides,
          (id) => friends.find((u) => u.id === id),
          reflectedAbsorbOwnIds,
          dispelReturns,
        )
      : [];
    const sourceStr =
      topSources.length > 0
        ? `\n                 Top sources: ${topSources.join(", ")}`
        : "";

    // 「敌方 CC 掩护」标注(2026-08-26,逐行探针报告 R4 —— 模型点名想要的三样
    // 事实之一;GH #34 系列)。三条措辞纪律:
    //  · 只陈述事实不写判决词(labelBias 教训,2026-07-15 三批判官实锤);
    //  · 无 CC 时**显式**写 no enemy CC in window —— 植入实验(100 局)证明缺省
    //    是歧义的(「没看」还是「没有」),而模型对写出来的话照单全收;
    //  · 时间用与 [CC ON TEAM] 行同一个 fmtTime,promptQualityCheck 的
    //    checkDmgSpikeCcCoverConsistency 据此逐条交叉校验(防未来两处漂移)。
    // 排序:受害者(被控 = 不能自保,信息量最大)→ 治疗/owner → 其他;上限 3 条。
    let ccStr = "";
    if (ccTrinketSummaries) {
      const hits: { at: number; pri: number; txt: string }[] = [];
      for (const summary of ccTrinketSummaries) {
        for (const cc of summary.ccInstances) {
          if (
            cc.atSeconds >= pw.toSeconds ||
            cc.atSeconds + cc.durationSeconds <= pw.fromSeconds
          )
            continue;
          // fact3 D30: a dispel-backlash silence is a [SILENCE] line, not
          // enemy CC (the [CC ON TEAM] lines this list mirrors)
          if (BACKLASH_AURA_CC_TYPE.get(cc.spellId) === "silence") continue;
          // …and one of no length prints no [CC ON TEAM] line
          // (`rendersCcOnTeamLine`; wide 234-3 1:57: a Polymorph cleansed in
          // the ms it landed was cited with no line to match)
          if (!rendersCcOnTeamLine(cc)) continue;
          const isTarget = summary.playerName === pw.targetName;
          const isOwner =
            ownerName !== undefined && summary.playerName === ownerName;
          const isHealerUnit =
            healerNames?.includes(summary.playerName) ?? false;
          const who = isTarget
            ? isOwner
              ? "the target(you)"
              : "the target"
            : isOwner
              ? "you"
              : isHealerUnit
                ? "healer"
                : pid(summary.playerName);
          hits.push({
            at: cc.atSeconds,
            pri: isTarget ? 0 : isOwner || isHealerUnit ? 1 : 2,
            // cc-dr F-DU1: whole seconds, the one CC formatter
            txt: `${cc.spellName}\u2192${who}@${fmtTime(cc.atSeconds)} (${renderedCcDuration(cc)})`,
          });
        }
      }
      hits.sort((a, b) => a.pri - b.pri || a.at - b.at);
      ccStr = hits.length
        ? ` | ${ENEMY_CC_IN_WINDOW_WORDS}: ${hits
            .slice(0, 3)
            .map((h) => h.txt)
            .join(", ")}${hits.length > 3 ? ` +${hits.length - 3} more` : ""}`
        : ` | no ${ENEMY_CC_IN_WINDOW_WORDS}`;
    }

    addEntry(
      pw.fromSeconds,
      `${fmtTime(pw.fromSeconds)}–${fmtTime(pw.toSeconds)}  [DMG SPIKE]   ${pid(pw.targetName)} (${pw.targetSpec}): ${dmgM}M in ${windowSec}s (${dpsK}k DPS)${hpStr}${absorbStr}${ccStr}${sourceStr}`,
    );
  }
}

// ── [MANA] markers (F144) ───────────────────────────────────────────────────

/**
 * Adds [MANA] context markers every 30s for long matches (>300s). Pushes entries via
 * `addEntry`. Caller gates the whole block on matchDurationS > 300.
 */
export function emitManaMarkerEntries(params: {
  owner: ICombatUnit;
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
  matchStartMs: number;
  matchDurationS: number;
  friendlyDeathAtByName: Map<string, number>;
  enemyDeathAtByName: Map<string, number>;
  pid: (name: string) => string;
  enemyPid: (name: string) => string;
  addEntry: (timeSeconds: number, ...lines: string[]) => void;
  /** Raw-pass mana fallback (`manaReadingAt`). */
  manaFallback?: ManaFallback;
}): void {
  const {
    manaFallback,
    owner,
    friends,
    enemies,
    matchStartMs,
    matchDurationS,
    friendlyDeathAtByName,
    enemyDeathAtByName,
    pid,
    enemyPid,
    addEntry,
  } = params;

  const friendlyHealers = [
    owner,
    ...friends.filter((f) => f.id !== owner.id),
  ].filter((u) => isHealerSpec(u.spec));
  const enemyHealers = enemies.filter((u) => isHealerSpec(u.spec));
  if (friendlyHealers.length > 0 || enemyHealers.length > 0) {
    for (let t = 0; t <= Math.floor(matchDurationS); t += 30) {
      const tsMs = matchStartMs + t * 1000;

      const friendlyParts: string[] = [];
      for (const u of friendlyHealers) {
        const deathAt = friendlyDeathAtByName.get(u.name);
        const isDead = deathAt !== undefined && t >= Math.floor(deathAt);
        if (isDead) continue;

        const mana = manaReadingAt(u, tsMs, manaFallback);
        if (mana) friendlyParts.push(`${pid(u.name)}:${mana.pct}%`);
      }

      const enemyParts: string[] = [];
      for (const u of enemyHealers) {
        const deathAt = enemyDeathAtByName.get(u.name);
        const isDead = deathAt !== undefined && t >= Math.floor(deathAt);
        if (isDead) continue;

        const mana = manaReadingAt(u, tsMs, manaFallback);
        if (mana) enemyParts.push(`${enemyPid(u.name)}:${mana.pct}%`);
      }

      if (friendlyParts.length > 0 || enemyParts.length > 0) {
        let manaParts: string;
        if (friendlyParts.length > 0 && enemyParts.length > 0) {
          manaParts = `friends ${friendlyParts.join(" ")} / enemies ${enemyParts.join(" ")}`;
        } else if (friendlyParts.length > 0) {
          manaParts = `friends ${friendlyParts.join(" ")}`;
        } else {
          manaParts = `enemies ${enemyParts.join(" ")}`;
        }
        addEntry(t, `${fmtTime(t)}  [MANA]   ${manaParts}`);
      }
    }
  }
}

// T is the same whole second as the death line and [STATE]. Keep the
// grid value, but identify a later fallback or a reading a full tick old.
// A run of equal percentages alone cannot establish continuous coverage.
function deathHpTrajectory(
  unit: ICombatUnit,
  deathS: number,
  matchStartMs: number,
): string | null {
  const trajectory: string[] = [];
  for (const secondsBefore of [15, 10, 5, 3, 2, 1]) {
    const t = matchStartMs + (Math.floor(deathS) - secondsBefore) * 1000;
    const sample = gridHpSample(unit, t);
    if (!sample) continue;
    const delta = sample.sampleMs - t;
    const source =
      delta > 0
        ? ` (sampled ${delta} ms later)`
        : delta <= -1000
          ? ` (sampled ${-delta} ms earlier)`
          : "";
    trajectory.push(`${Math.round(sample.pct)}% at T-${secondsBefore}s${source}`);
  }
  return trajectory.length
    ? `               HP (T = ${fmtTime(deathS)}, the death line's second): ${trajectory.join(" → ")} → dead`
    : null;
}

// ── [DEATH] events ──────────────────────────────────────────────────────────

/** ` | dampening: N%` on a `[DEATH]` line — nothing where no value is stated
 * (a 2v2 round that logged no stack; `getInitialDampening`, FT-T13 D11). */
function dampeningSuffix(
  dampeningAt:
    ((atSeconds: number, unit?: ICombatUnit) => number | null) | undefined,
  atSeconds: number,
  unit?: ICombatUnit,
): string {
  // the dying unit's own doses (fact4 D53)
  const pct = dampeningAt ? dampeningAt(atSeconds, unit) : null;
  return pct === null ? "" : ` | dampening: ${pct}%`;
}

/**
 * Low-pressure guard note (2026-08-01 production feedback: "damage taken ≈ 0
 * and it still scolded me for not using mitigation").
 *
 * The owner's unused markers in the loadout / cooldown sections ([UNUSED] /
 * STATUS: NEVER USED) are kit facts and ignore pressure; the cd-waste candidate
 * does have a pressure gate (CD_WASTE_PRESSURE_HP_PCT) keeping it off the menu,
 * but the model still improvises "you didn't use your defensives" straight off
 * the unused markers — measured on the local library, 72/92 prompts from
 * low-pressure rounds (minHP >= threshold) carried ungated unused markers while
 * 0 carried a cd-waste candidate.
 *
 * Predicate single-source: this consumes the same constant and the same
 * matchMinHpPct sample as cdWasteEvents (passed in by the caller); both decide
 * the same fact — "was this match actually dangerous" — and they are exactly
 * complementary at the threshold (>= threshold → no cd-waste + this note shows;
 * < threshold → cd-waste fires + this note is absent).
 * Returns null = no note (real pressure / pressure unknown / no unused
 * non-throughput CD).
 *
 * 口径更正(2026-08-22,GH #29 第 5 项逐处量化时发现):上面这行原本写的是
 * 「no unused **mitigation wall**」,但代码判的是 `neverUsed && !isThroughput`,
 * 而 `!isThroughput` 只等于「不是 Offensive-tagged」—— 整个 Control 集合都算数,
 * 一个没放的冰冻陷阱就能触发这条注。**行为不改**:这条注只在 minHP ≥ 阈值
 * (确实没压力)时出现,内容是「别教他交防御」,那在低压力局里无论未用的是墙
 * 还是控都是对的判断,属于抑制性守护注,误触发不产生假指控。语料实测(250 场 /
 * 312 治疗轮,数据完整载入口径):出现 117 次。真要收紧成「墙」,现在有
 * data/abilityProfile.ts 的 isSurvivalWall 可用,但那要先有能证明它修好什么的
 * 数字 —— 目前没有。
 */
export function lowPressureUnusedDefensiveNote(
  cds: (Pick<
    IMajorCooldownInfo,
    "spellId" | "spellName" | "neverUsed" | "isThroughput"
  > &
    Partial<Pick<IMajorCooldownInfo, "tag" | "sharedCasts">> & {
      isProcOnly?: boolean;
    })[],
  minHpPct: number | null,
  /** cast bars the owner began of a cooldown this round
   * (`castBarsOfCooldown`): a press started and stopped — kicked — was no
   * hold (fact2, 2026-10-20: 0d08dd90 Ultimate Penitence kicked at 1:41,
   * the kit `[UNUSED — started 1×, never finished]`, the NOTE "correctly
   * HELD") */
  barsStarted?: (
    cd: Pick<IMajorCooldownInfo, "spellId" | "spellName">,
  ) => number,
): string | null {
  if (minHpPct === null || minHpPct < CD_WASTE_PRESSURE_HP_PCT) return null;
  // 这句注印的是「他没用的 **defensive** cooldowns 是正确留着的」,所以触发它的
  // 也只能是 Defensive-tagged 的 CD。原判据 `!isThroughput` 只等于「不是 Offensive」,
  // 于是一个没放的雷鸣怒吼 / 压迫怒吼 / 心灵尖啸就能让这句话冒出来 —— 与 cd-waste
  // 同一个洞、同一个改法。实测(S2 归档非本人治疗 396 轮):这句注出现 218 轮,
  // 其中 **12 轮(5.5%)未用的 CD 里一个 Defensive 都没有**。tag 可选,缺省退回原判据。
  // Triage 2026-09-29 W4: the gate is the OWNER's HP, so it only speaks for
  // what protects the owner. It names the never-spent cooldowns that cannot
  // help another unit (`canHelpAnotherUnit`, the gate cd-hoarded itself uses)
  // and no longer says "do NOT coach pressing defensives" for the whole
  // match — ba8c0510 printed that beside a teammate cd-hoarded line accusing
  // a held Time Dilation. An ally-reaching cooldown is never called "held
  // correctly" here: the owner's HP says nothing about the teammate's.
  // (`!isSelfOnlyDefensive` is NOT the selector: it was true for Tranquility,
  // Divine Hymn and Apotheosis until GH #150 derived the list, and it only
  // covers the big-defensive roster.)
  const held = cds.filter(
    (cd) =>
      cdNeverSpent(cd) &&
      // a proc-only entry has no button to hold (`PROC_ONLY_ACTIVATION_IDS`;
      // the loadout marks it [PASSIVE]) — agy review: Renewing Blaze was
      // named "correctly HELD" in 27 NOTEs
      !cdIsProcOnly(cd) &&
      !cd.isThroughput &&
      (cd.tag === undefined || DEFENSIVE_TAGS.has(cd.tag)) &&
      // fact9 D17: a heal is no defensive "correctly HELD"
      !isNotMajorDefensive(cd.spellId) &&
      !cdCanHelpAnotherUnit(cd) &&
      // a cooldown that is also an offensive one is no self-only defensive
      // (fact7 D62, 6ab51f91: Ultimate Penitence, whose bolts hit and heal
      // other units; `OFFENSIVE_CD_SPELL_IDS`, user ruling 2026-10-20)
      !OFFENSIVE_CD_SPELL_IDS.has(cd.spellId) &&
      (barsStarted?.(cd) ?? 0) === 0,
  );
  if (held.length === 0) return null;
  return `  NOTE: the log owner's lowest HP this match was ${Math.floor(minHpPct)}% — they were never under meaningful pressure themselves. Their never-used self-only defensive cooldowns (${held.map((cd) => cd.spellName).join(", ")}) were correctly HELD, not wasted.`;
}

/**
 * Form-A (mitigation audit) independent-estimate disclosure (#17b Task4 review,
 * Important #2) — each arith/immunity/mechanic row is computed on its own; no
 * same-window stacking is modeled. The card header already carries a Chinese
 * version of "each row independent, stacking not modeled", but the prompt side
 * was missing the same sentence; buildMatchContext's closure prepends it as the
 * first array element whenever auditLines is non-empty.
 * causalLint-safe: it states a computation convention, with no causal verbs.
 */
export const MITIGATION_AUDIT_INDEPENDENT_NOTE =
  "Mitigation audit note: each row below is an independent single-technique estimate — no stacking/interaction across rows is modeled";

/**
 * Mitigation audit (form A) single-line formatter (#17b Task4) —
 * buildMatchContext's counterfactualOf closure and this file's tests share one
 * formatter, so numbers/wording are never defined a second time (gate
 * predicates ARE the spec). The kind=arith blocked amount is already
 * back-computed by Task1's computeMitigationAudit; this only renders it. When
 * maxHp is missing (blockedPctMaxHp undefined) the percentage parenthetical is
 * omitted rather than extrapolated.
 */
export function formatMitigationAuditLine(row: IMitigationAuditRow): string {
  const overlap = row.activeOverlapS.toFixed(1);
  // a split entry's component rows name the school each prices (T33, ruling
  // R07 (5): Evasion's two rows over the same seconds were indistinguishable)
  const name =
    row.schoolMask !== undefined
      ? `${row.spellName} (${immunitySchoolWords(row.schoolMask)} damage)`
      : row.spellName;
  // triage G7-P5 (other F-O5 + cc-dr F-MA1, one wording): every form says the
  // overlap is inside the final window before the death
  const inWindow = `in the final ${COUNTERFACTUAL_WINDOW_S}s`;
  if (row.kind === "arith") {
    const blockedK = Math.round((row.blockedAmount ?? 0) / 1000);
    const pctPart =
      row.blockedPctMaxHp !== undefined
        ? ` (≈${row.blockedPctMaxHp}% max HP)`
        : "";
    return `Mitigation audit: ${name} blocked ~${blockedK}k${pctPart} over ${overlap}s active ${inWindow}`;
  }
  if (row.kind === "deferred") {
    const deferredK = Math.round((row.deferredAmount ?? 0) / 1000);
    const pctPart =
      row.deferredPctMaxHp !== undefined
        ? ` (≈${row.deferredPctMaxHp}% max HP)`
        : "";
    return `Mitigation audit: ${row.spellName} held back ~${deferredK}k${pctPart} over ${overlap}s active ${inWindow} — it lands later as the unit's own damage`;
  }
  if (row.kind === "immunity") {
    const dmgK = Math.round((row.damageTakenDuringImmunity ?? 0) / 1000);
    const outsideK = Math.round((row.damageOutsideImmunitySchool ?? 0) / 1000);
    if (row.spellId === CLOAK_OF_SHADOWS_ID) {
      const label =
        row.cloakPhase === "first"
          ? CLOAK_OF_SHADOWS_SHORT_LABEL
          : CLOAK_OF_SHADOWS_LABEL;
      const tail =
        row.cloakPhase === "tail"
          ? ", its first second already past when the window began"
          : "";
      const physical =
        row.schoolMask === undefined ? "physical" : "physical or part physical";
      const split = outsideK > 0 ? `; ~${outsideK}k of it ${physical}` : "";
      return `Mitigation audit: ${name} (${label}) was up ${overlap}s ${inWindow}${tail} (incoming ~${dmgK}k during it${split})`;
    }
    const outsidePart =
      outsideK > 0 ? `; ~${outsideK}k of it outside the immunity's school` : "";
    return `Mitigation audit: ${name} immunity covered ${overlap}s ${inWindow} (still took ~${dmgK}k during it — dmg the immunity did not block${outsidePart})`;
  }
  if (row.kind === "deflection") {
    // fact9 D3 (user rulings 2026-10-21 / 11-03): a deflection in the
    // legend's own words (`ENEMY_DEF_DEFLECTS_WORDS`), never an immunity
    const dmgK = Math.round((row.damageTakenDuringImmunity ?? 0) / 1000);
    return `Mitigation audit: ${name} (${ENEMY_DEF_DEFLECTS_WORDS}) covered ${overlap}s ${inWindow} (still took ~${dmgK}k during it)`;
  }
  // other F-O5: 24 of 25 such rows were shields, dodges or heals — "redirect /
  // reflect" named one; say only what is true of all of them
  return `Mitigation audit: ${row.spellName} active ${overlap}s ${inWindow} (not in the mitigation table — not modeled in the arithmetic)`;
}

/**
 * Counterfactual (form B / narrow gate, decisive only) single-line formatter
 * (#17b Task4). causalLint-compatible: uses the hypothetical "would have"
 * rather than causal verbs ("led to / caused / resulted in"). The margin number
 * references DECISIVE_MARGIN_PCT directly (Task1's single-source constant)
 * instead of redefining it.
 */
export function formatDecisiveCounterfactualLine(
  hit: ICounterfactualHit,
): string {
  const subject =
    hit.source === "missed-external" && hit.casterName
      ? `${hit.spellName} from ${hit.casterName}`
      : hit.spellName;
  // Time Dilation defers, it does not prevent: say what it would still have
  // held back at the death (`savedByTimeDilation`), and the press it assumes
  const deferral =
    hit.spellId === TIME_DILATION_ID
      ? ` (pressed when ${hit.pressedWhenReady ? "it came off cooldown" : "the window opened"}: ~${Math.round(hit.savedAmount / 1000)}k of the damage still held back at the death)`
      : "";
  return `Counterfactual (arithmetic, single-factor): ${subject}${deferral} would have cut window damage below lethal (margin >${DECISIVE_MARGIN_PCT}% max HP)`;
}

/**
 * Emits friendly [DEATH] entries: unused-defensive / trinket-availability annotations,
 * a deferred resource snapshot, HP trajectory, and top damage sources in the final 10s.
 * `S` is the caller's deferred-snapshot placeholder type; `requestSnapshotPlaceholder`
 * and `addEntry` are passed in so the caller's closure state is preserved.
 */
export function emitFriendlyDeathEntries<S>(params: {
  friendlyDeaths: Array<{
    spec: string;
    name: string;
    atSeconds: number;
    note?: string;
  }>;
  unitsByName: Map<string, ICombatUnit>;
  /** the round's units, pets included: a kick's lockout and the pet
   * reading of `kickClosesButtonAtDeath` (T672) */
  allUnits?: readonly ICombatUnit[];
  ccTrinketSummaries: IPlayerCCTrinketSummary[];
  owner: ICombatUnit;
  ownerCDs: IMajorCooldownInfo[];
  teammateCDs: Array<{
    player: ICombatUnit;
    spec: string;
    cds: IMajorCooldownInfo[];
  }>;
  /** Enemy players: a defensive pressed ON AN ENEMY (Touch of Karma) is
   * "Unused" only with a living enemy in reach (`enemyTargetReaches`).
   * Omitted → none in reach, so such a defensive is never listed. */
  enemies?: readonly ICombatUnit[];
  /** Arena zone id — `enemyTargetReaches`' line-of-sight test (GH #141). */
  zoneId?: string;
  matchStartMs: number;
  /** the round's end, for the readings asked over a round
   * (`isNoWallButtonOf`); a caller without it gets no such filter */
  matchEndMs?: number;
  pid: (name: string) => string;
  playerIdMap?: Map<string, number>;
  enemyIdMap?: Map<string, number>;
  /** summon GUID → owner name (`buildSummonOwnerNames`) */
  summonOwners?: ReadonlyMap<string, string>;
  /** unit GUID → roster side (`buildRosterSides`) */
  rosterSides?: RosterSides;
  /** unit GUID → name, to label an attacker known only by id (absorbs) */
  unitNames?: ReadonlyMap<string, string>;
  /** GH #103 A1: the dampening at the death instant, same getter as the
   * `[CD] … | dampening: N%` lines. Without it the responder quoted the value
   * of a neighbouring line ("died at 3:15 at 66%" — 66% was 3:16's). Omitted,
   * or `null` at that instant (a 2v2 round that logged no stack) → no
   * suffix. */
  dampeningAt?: (atSeconds: number, unit?: ICombatUnit) => number | null;
  /**
   * Mitigation audit / counterfactual (#17b Task4): given (victim name, death
   * instant), return a set of already-formatted lines (auditLines /
   * decisiveLines, rendered by formatMitigationAuditLine /
   * formatDecisiveCounterfactualLine). **atSeconds is mandatory** — when the
   * same player dies twice inside one combat, looking up by name alone renders
   * both deaths with the first death's numbers (a critical bug found in the
   * 2026-07-30 review, c.f. the fix record in task-4-report.md). Optional; when
   * omitted no lines are emitted — zero breakage for old callers. An empty
   * array likewise emits nothing (honesty ethic: omit rather than placeholder).
   */
  counterfactualOf?: (
    victimName: string,
    atSeconds: number,
  ) => {
    auditLines: string[];
    decisiveLines: string[];
  };
  requestSnapshotPlaceholder: (
    timeSeconds: number,
    forceFull?: boolean,
    bypassDebounce?: boolean,
    deathOfUnitId?: string,
  ) => S;
  /** T629: the [REFLECTED] allocator's absorb rows (see `emitDmgSpikeEntries`) */
  reflectedAbsorbOwnIds?: ReflectedAbsorbOwnIds;
  /** T675 (ruling R235): `dispelReturnedRuns` over the round's units */
  dispelReturns?: ReadonlyMap<string, readonly IDispelReturnedRun[]>;
  addEntry: (timeSeconds: number, ...lines: (string | S)[]) => void;
}): void {
  const {
    friendlyDeaths,
    unitsByName,
    allUnits: roundUnits,
    ccTrinketSummaries,
    owner,
    ownerCDs,
    teammateCDs,
    enemies = [],
    zoneId,
    matchStartMs,
    matchEndMs,
    pid,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
    counterfactualOf,
    requestSnapshotPlaceholder,
    reflectedAbsorbOwnIds,
    dispelReturns,
    addEntry,
  } = params;

  const allUnitsById = new Map(
    Array.from(unitsByName.values()).map((u) => [u.id, u]),
  );
  for (const death of friendlyDeaths) {
    const dyingUnit = unitsByName.get(death.name);
    let unusedDefensives = "";
    let trinketAvailable = false;
    if (dyingUnit) {
      const summary = ccTrinketSummaries.find(
        (s) => s.playerName === death.name,
      );
      if (
        summary &&
        (summary.trinketType === "Gladiator" ||
          summary.trinketType === "Adaptation")
      ) {
        // The one readiness predicate (W1j): own cooldown AND the racial lock
        // (e10c6bea: Will to Survive locked the Medallion past this line).
        // A ready claim: an unseen press holds it to its latest return (T368).
        trinketAvailable =
          pvpTrinketStateAt(summary, death.atSeconds)?.state === "ready";
      }

      // F145: Teammate Defensive Persistence Check — find big buttons that were available at death
      const allPlayerCDs = [
        ...ownerCDs.filter(() => owner.name === death.name),
        ...teammateCDs
          .filter((tc) => tc.player.name === death.name)
          .flatMap((tc) => tc.cds),
      ];

      const isLockedOut = summary
        ? wasLockedOutThroughWindow(summary, death.atSeconds)
        : false;
      // finding #1 (2026-08-14 final review): USABLE_WHILE_CC_SPELL_IDS is a
      // stunned-only table — checking it against a lockout window that
      // contains non-stun hard CC (fear/disorient/incap) over-accuses (a
      // stunned-usable wall isn't necessarily fear-usable). Only consult the
      // table when the whole lockout window was stun. See
      // wasLockedOutByStunOnly's doc comment for the full story.
      const isLockedOutStunOnly = summary
        ? wasLockedOutByStunOnly(summary, death.atSeconds)
        : false;
      const allUnits = Array.from(unitsByName.values());
      // "unused" says it was in hand
      const held = sayingHeld();

      const readyAtDeath = allPlayerCDs
        // fact9 D17: a heal is no unused defensive
        .filter(
          (cd) => cd.tag === "Defensive" && !isNotMajorDefensive(cd.spellId),
        )
        // a row owned on the spec baseline alone is cd-hoarded's only (ruling
        // P-W6): this list has no school gate for a button never shown
        // (Fable review of F-W6, round 9: an Unholy DK killed by pure
        // physical damage read "Unused: Anti-Magic Shell")
        .filter((cd) => !cd.baselineOnly)
        // Single-source predicate (BACKLOG #18 Minor #3): availability at the
        // death instant shares one decision with candidateFindings'
        // death-unused-defensive / external-unused, and no longer goes through
        // availableWindows (that table also applies GRACE_SECONDS short-window
        // trimming, which serves the "cheaper alternative" advice and does not
        // apply to a point-in-time death query).
        .filter((cd) =>
          held.ready(
            cdReadinessInTime(cd, death.atSeconds, { target: dyingUnit.id }),
          ),
        )
        // B12/C3: only flag if it was actually usable (not locked out through the lethal window, or
        // is a stunned-usable defensive AND the lockout window was stun-only — see finding #1 above).
        .filter(
          (cd) =>
            !isLockedOut ||
            // 同 death.ts:走谓词而不是直接查无条件集合(单源)。条件层要看
            // 死者的 PvP 天赋(2026-09-26 天赋影响审计:之前传 undefined,
            // 条件层在死亡行里永远不生效)。
            // U-T1: the list is the dying unit's own saves, so a
            // school-limited purge is judged against the stuns that held it.
            (isLockedOutStunOnly &&
              usableWhileStunned(
                cd.spellId,
                new Set<string>(dyingUnit.info?.pvpTalents ?? []),
                summary
                  ? lockoutWindowCcSpellIds(summary, death.atSeconds)
                  : undefined,
              )) ||
            // T659 (user rulings R218 / R219): …or the button had its own
            // pressable time in the window — only the controls that do not
            // let it through count as locks (by aura type as well as
            // mechanic, a breaker that ends the control, Divine Shield / Ice
            // Block under any control: the death line keeps the game's
            // answer for those, R214). `controlLetsPress`, the one predicate.
            (!!summary &&
              !wasSpellLockedOutThroughWindow(
                summary,
                death.atSeconds,
                (ccId) =>
                  controlLetsPress(
                    { spellId: ccId, lockout: false },
                    cd.spellId,
                    {
                      pvpTalentIds: new Set<string>(
                        dyingUnit.info?.pvpTalents ?? [],
                      ),
                      onSelf: true,
                      lifeSavingCounts: true,
                    },
                  ),
                undefined,
                cd,
                [],
                { target: dyingUnit.id },
                held,
              )),
        )
        .filter(
          (cd) =>
            !controlUntoldAtDeath({
              holder: dyingUnit,
              summary,
              hostileIds: enemySourceIds(enemies, roundUnits ?? allUnits),
              spellId: cd.spellId,
              units: roundUnits ?? allUnits,
              matchStartMs,
              deathSeconds: death.atSeconds,
              onSelf: true,
            }),
        )
        // T672 (user ruling R234): a button whose school an enemy kick
        // locked inside the lethal window needs one contiguous pressable
        // second, the kick's lock counted with the controls above
        // (`kickClosesButtonAtDeath`, the one predicate with
        // [DEFENSIVE AVAILABLE] and scan5 t672)
        .filter(
          (cd) =>
            !kickClosesButtonAtDeath({
              holder: dyingUnit,
              summary,
              hostileIds: enemySourceIds(
                enemies,
                roundUnits ?? allUnits,
              ),
              spellId: cd.spellId,
              units: roundUnits ?? allUnits,
              matchStartMs,
              deathSeconds: death.atSeconds,
              onSelf: true,
              cd,
              say: held,
            }),
        )
        // Forbearance: a paladin can't press Spellwarding/BoP/LoH/Divine Shield if it self-applied
        // Forbearance in the last 30s — don't list those as "unused" (false accusation).
        // Light's Revocation holders keep Divine Shield (forbearanceBlocks).
        // One predicate with cd-hoarded and the kill sequence
        // (`lockoutDebuffStopsPress`, recipient = the dying unit itself) —
        // which also keeps an Ice Block under Hypothermia off the list
        // (FT F22).
        .filter(
          (cd) =>
            !lockoutDebuffStopsPressAtDeath(
              dyingUnit,
              cd.spellId,
              dyingUnit,
              allUnits,
              death.atSeconds,
              matchStartMs,
            ),
        )
        // Damage-redirect externals are a mechanical no-op on yourself (Blessing
        // of Sacrifice sends 30% of the damage TO the caster), so listing one as
        // a wall this player failed to press at their own death blames them for
        // a button that could not have saved them — 4 of 9 death lines carrying
        // an Unused list across 80 local matches were exactly this. The same set
        // already guards the "cheaper available" advice in cooldowns.ts; both
        // sides import it rather than each keeping a list.
        .filter((cd) => cdHelpsRecipient(cd, true))
        // T24 ruling R05: Feign Death without Survival Tactics is no save
        .filter((cd) => cdIsDeathSaveOf(cd, dyingUnit))
        // A defensive pressed ON AN ENEMY (Touch of Karma) only with a living
        // enemy in its reach — cd-hoarded's and the kill sequence's predicate
        // (codex review of F-W6, round 7: a Windwalker with no Karma cast
        // died with the only enemy 40 yd away, "Unused: Touch of Karma")
        .filter((cd) =>
          enemyTargetReaches(
            cd.spellId,
            dyingUnit,
            enemies as ICombatUnit[],
            matchStartMs + death.atSeconds * 1000,
            zoneId,
          ),
        )
        // B-tier B3a (user ruling 2026-10-06): a school-limited save is
        // "unused" only when it covered what was killing them — cd-hoarded's
        // rule over the 2 s up to the death (`saveCoversPressureOn`)
        .filter((cd) =>
          saveCoversPressureOn(
            cd.spellId,
            dyingUnit,
            matchStartMs + death.atSeconds * 1000,
            {
              sides: rosterSides,
              recordsAttackSpell: documentRecordsAttackSpell(allUnits),
            },
          ),
        )
        // an Aura Mastery that is no wall in the dying unit's hand this
        // round — the silence / interrupt immunity — would have reduced
        // nothing (`isNoWallButtonOf`, ruling R53; assembly review
        // 80-PIPE-170c-B156, the reader sweep)
        .filter(
          (cd) =>
            matchEndMs === undefined ||
            !isNoWallButtonOf(cd.spellId, dyingUnit, {
              startTime: matchStartMs,
              endTime: matchEndMs,
            }),
        )
        // the dying unit's own name for the button (`kitSpellNameOf`, T61)
        .map((cd) => kitSpellNameOf(cd, dyingUnit));

      if (readyAtDeath.length > 0) {
        unusedDefensives = ` (Unused: ${readyAtDeath.join(", ")})`;
      }
    }

    // A28 (user 2026-09-30, triage F-E28): say whether a CC worth breaking
    // was on them — a bare "available" invited "should have trinketed".
    const trinketSummary = ccTrinketSummaries.find(
      (s) => s.playerName === death.name,
    );
    // F20 D13 (user ruling 4, 2026-10-28): a control the death cut short of
    // A28's length is named, not denied (`deathCutCcBeforeDeath`)
    const deathCut =
      trinketAvailable &&
      trinketSummary &&
      dyingUnit &&
      !breakableCcBeforeDeath(trinketSummary, death.atSeconds)
        ? deathCutCcBeforeDeath(
            trinketSummary,
            dyingUnit,
            matchStartMs,
            death.atSeconds,
          )
        : undefined;
    const trinketPart = !trinketAvailable
      ? ""
      : trinketSummary &&
          breakableCcBeforeDeath(trinketSummary, death.atSeconds)
        ? " (PvP Trinket available)"
        : deathCut
          ? ` (PvP Trinket available; ${deathCut.spellName} landed ${deathCut.leadSeconds} s before the death)`
          : ` (PvP Trinket available; ${deathNoBreakableCcPhrase()})`;
    const notePart = death.note ? ` [${death.note}]` : "";
    const deathLines: (string | S)[] = [
      `${fmtTime(death.atSeconds)}  [DEATH]  ${pid(death.name)} (${death.spec} — friendly)${unusedDefensives}${trinketPart}${notePart}${dampeningSuffix(params.dampeningAt, death.atSeconds, unitsByName.get(death.name))}`,
      // Anchored at the rendered instant: this [RES] sits directly under the
      // [DEATH] line above and carries no timestamp of its own, so a reader
      // (and the gate) can only read it as the same instant as the death.
      // It used to sample T-3s (uncommented, carried in wholesale by the
      // c54d051 port), so if a cooldown came up during those 3 seconds the
      // ledger printed "on cooldown" while the co-second DEATHS WITH MISSED
      // OPTIONS block printed "available" — neither side miscomputed its own
      // instant; the rendering juxtaposed two instants into one.
      // unusedDefensives on the same line and the MISSED OPTIONS block are both
      // evaluated at death.atSeconds, so this aligns with them. 2026-07-20
      // full corpus: 3/1245 matches contradicted themselves because of this.
      // B14a: under a friendly death, a positional cooldown whose holder
      // stood out of its reach of the dying player is not `rdy:`
      requestSnapshotPlaceholder(death.atSeconds, true, true, dyingUnit?.id),
    ];
    if (dyingUnit) {
      const hpLine = deathHpTrajectory(dyingUnit, death.atSeconds, matchStartMs);
      if (hpLine) deathLines.push(hpLine);

      // Top damage sources in final COUNTERFACTUAL_WINDOW_S seconds — same
      // window as the death-recap counterfactual (#17b Task4)/M-1 hardening:
      // uses shared helper to avoid duplication, and the window length is
      // derived from the constant (not a sibling literal) so the caption
      // can't silently drift from the counterfactual math it describes.
      const deathMs = matchStartMs + death.atSeconds * 1000;
      const topSources = getTopDamageSourcesInWindow(
        dyingUnit,
        deathMs,
        COUNTERFACTUAL_WINDOW_S * 1000,
        3,
        playerIdMap,
        enemyIdMap,
        summonOwners,
        unitNames,
        rosterSides,
        (id) => allUnitsById.get(id),
        reflectedAbsorbOwnIds,
        dispelReturns,
      );
      if (topSources.length > 0) {
        deathLines.push(
          `               Top damage in final ${COUNTERFACTUAL_WINDOW_S}s: ${topSources.join(", ")}`,
        );
      }
      // B15a step 2: the death fell under the dying unit's own heal absorb
      // (Death Pact) — quote what it ate, the fact its press line carries
      {
        const press = (dyingUnit.spellCastEvents ?? [])
          .filter(
            (c) =>
              c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              !!c.spellId &&
              HEAL_ABSORB_SELF_SAVE_IDS.has(c.spellId) &&
              c.logLine.timestamp <= deathMs,
          )
          .sort((a, b) => b.logLine.timestamp - a.logLine.timestamp)[0];
        const use = press
          ? healAbsorbUseOf(
              dyingUnit,
              press.spellId!,
              press.logLine.timestamp,
              deathMs,
              healerCreditOf(Array.from(unitsByName.values()), summonOwners),
            )
          : null;
        if (press && use && use.ended === "death" && use.endMs === deathMs) {
          const numId = (unitId: string): string => {
            const u = allUnitsById.get(unitId);
            const n = u ? playerIdMap?.get(u.name) : undefined;
            return n !== undefined ? String(n) : (u?.name ?? unitId);
          };
          deathLines.push(
            `               ${healAbsorbDeathLine(
              use,
              getEnglishSpellName(press.spellId!, press.spellName ?? ""),
              dyingUnit.id,
              numId,
              (ms) => fmtTime((ms - matchStartMs) / 1000),
            )}`,
          );
        }
      }
      // B15c-U11: the killing blow, only when it was an execute
      const execute = executeKillingBlowOf(dyingUnit, deathMs, (id) =>
        allUnitsById.get(id),
      );
      if (execute) {
        deathLines.push(
          `               Killing blow: ${damageEventLabel(execute, playerIdMap, enemyIdMap, summonOwners)} (an execute)`,
        );
      }

      // Mitigation audit / decisive counterfactual (#17b Task4) — caller
      // (buildMatchContext) already ran Task1's counterfactual.ts functions
      // and formatted the lines via formatMitigationAuditLine /
      // formatDecisiveCounterfactualLine; we just thread + indent them here.
      // Omitted param or empty arrays → no lines (honest-by-default, no
      // placeholder for the silent marginal/fatal tiers).
      if (counterfactualOf) {
        const { auditLines, decisiveLines } = counterfactualOf(
          death.name,
          death.atSeconds,
        );
        for (const line of auditLines)
          deathLines.push(`               ${line}`);
        for (const line of decisiveLines)
          deathLines.push(`               ${line}`);
      }
    }

    addEntry(death.atSeconds, ...deathLines);
  }
}

/**
 * Emits enemy [DEATH] entries: the death line, a [ROSTER] removal line, a deferred
 * resource snapshot, HP trajectory, and top damage sources in the final 10s.
 */
export function emitEnemyDeathEntries<S>(params: {
  enemyDeaths: Array<{ spec: string; name: string; atSeconds: number }>;
  unitsByName: Map<string, ICombatUnit>;
  matchStartMs: number;
  enemyPid: (name: string) => string;
  playerIdMap?: Map<string, number>;
  enemyIdMap?: Map<string, number>;
  /** summon GUID → owner name (`buildSummonOwnerNames`) */
  summonOwners?: ReadonlyMap<string, string>;
  /** unit GUID → roster side (`buildRosterSides`) */
  rosterSides?: RosterSides;
  /** unit GUID → name, to label an attacker known only by id (absorbs) */
  unitNames?: ReadonlyMap<string, string>;
  /** GH #103 A1 (see emitFriendlyDeathEntries): the dampening at the death instant, same getter as the
   * `[CD] … | dampening: N%` lines. Without it the responder quoted the value
   * of a neighbouring line ("died at 3:15 at 66%" — 66% was 3:16's). Omitted,
   * or `null` at that instant (a 2v2 round that logged no stack) → no
   * suffix. */
  dampeningAt?: (atSeconds: number, unit?: ICombatUnit) => number | null;
  requestSnapshotPlaceholder: (
    timeSeconds: number,
    forceFull?: boolean,
    bypassDebounce?: boolean,
  ) => S;
  /** T629: the [REFLECTED] allocator's absorb rows (see `emitDmgSpikeEntries`) */
  reflectedAbsorbOwnIds?: ReflectedAbsorbOwnIds;
  /** T675 (ruling R235): `dispelReturnedRuns` over the round's units */
  dispelReturns?: ReadonlyMap<string, readonly IDispelReturnedRun[]>;
  addEntry: (timeSeconds: number, ...lines: (string | S)[]) => void;
}): void {
  const {
    enemyDeaths,
    unitsByName,
    matchStartMs,
    enemyPid,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
    dampeningAt,
    requestSnapshotPlaceholder,
    reflectedAbsorbOwnIds,
    dispelReturns,
    addEntry,
  } = params;
  const enemyUnitsById = new Map(
    Array.from(unitsByName.values()).map((u) => [u.id, u]),
  );

  for (const death of enemyDeaths) {
    const dyingUnit = unitsByName.get(death.name);
    const deathLines: (string | S)[] = [
      `${fmtTime(death.atSeconds)}  [DEATH]  ${enemyPid(death.name)} (${death.spec} — enemy)${dampeningSuffix(dampeningAt, death.atSeconds, dyingUnit)}`,
      `${fmtTime(death.atSeconds)}  [ROSTER]  enemy ${enemyPid(death.name)} removed (dead)`,
      // Anchored at the rendered instant: this [RES] sits directly under the
      // [DEATH] line above and carries no timestamp of its own, so a reader
      // (and the gate) can only read it as the same instant as the death.
      // It used to sample T-3s (uncommented, carried in wholesale by the
      // c54d051 port), so if a cooldown came up during those 3 seconds the
      // ledger printed "on cooldown" while the co-second DEATHS WITH MISSED
      // OPTIONS block printed "available" — neither side miscomputed its own
      // instant; the rendering juxtaposed two instants into one.
      // unusedDefensives on the same line and the MISSED OPTIONS block are both
      // evaluated at death.atSeconds, so this aligns with them. 2026-07-20
      // full corpus: 3/1245 matches contradicted themselves because of this.
      requestSnapshotPlaceholder(death.atSeconds, true, true),
    ];

    if (dyingUnit) {
      const hpLine = deathHpTrajectory(dyingUnit, death.atSeconds, matchStartMs);
      if (hpLine) deathLines.push(hpLine);

      // Top damage sources in final COUNTERFACTUAL_WINDOW_S seconds — derived
      // from the constant (see friendly-death twin above / M-1 hardening).
      const deathMs = matchStartMs + death.atSeconds * 1000;
      const topSources = getTopDamageSourcesInWindow(
        dyingUnit,
        deathMs,
        COUNTERFACTUAL_WINDOW_S * 1000,
        3,
        playerIdMap,
        enemyIdMap,
        summonOwners,
        unitNames,
        rosterSides,
        (id) => enemyUnitsById.get(id),
        reflectedAbsorbOwnIds,
        dispelReturns,
      );
      if (topSources.length > 0) {
        deathLines.push(
          `               Top damage in final ${COUNTERFACTUAL_WINDOW_S}s: ${topSources.join(", ")}`,
        );
      }
    }

    addEntry(death.atSeconds, ...deathLines);
  }
}
