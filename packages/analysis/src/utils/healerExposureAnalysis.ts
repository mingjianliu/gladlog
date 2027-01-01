/**
 * healerExposureAnalysis.ts
 *
 * At each enemy aligned burst window, snapshots healer CC vulnerability:
 *   1. Trinket availability
 *   2. Which enemies have LoS to the healer (can land CC)
 *   3. Healer DR state per CC category at burst start
 *
 * Exposure labels (WoW 12.0, Full → 50% → Immune chain):
 *   Critical  — trinket unavailable + Full DR threat in LoS
 *   Exposed   — Full DR threat in LoS (trinket available), OR 50% DR + trinket unavailable
 *   Pressured — only 50% DR threats in LoS, trinket available
 *   Safe      — all threats pillar-blocked or healer Immune in all relevant categories
 */
import {
  AtomicArenaCombat,
  CombatUnitReaction,
  CombatUnitSpec,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { damageImmuneControlUpAt } from "../analysis/candidates/massDispel";
import { CARRIER_TAGS } from "../context/promptCarrierGrammar";
import { BACKLASH_AURA_CC_TYPE } from "../data/backlashCc";
import { castsOfEffectAura, effectAuraViaName } from "../data/castEffectAuras";
import { getEnglishSpellName } from "../data/spellEffectData";
import { aimedAtEnemyUnit } from "../data/spellTargeting";
import { getSortedAdvancedActions } from "./advancedActions";
import { buildAuraIntervals } from "./auraIntervals";
import { firstSampleAfter } from "./binarySearch";
import { hardCcAuraAt } from "./cannotCastIntervals";
import {
  CONTROL_FAILED_MISS_TYPES,
  missPressCount,
  missReportsControl,
} from "./castMissRows";
import { ccFullDurationForCaster } from "./ccDuration";
import {
  analyzePlayerCCAndTrinket,
  avoidanceBuffCoversCc,
  ccAvoidanceBuffsUpAt,
  IPlayerCCTrinketSummary,
  isGroundCc,
  pvpTrinketStateAt,
  rendersCcOnTeamLine,
} from "./ccTrinketAnalysis";
import { charmedStrictlyAt } from "./charmedPlayer";
import { auraIsImmunityForm } from "./combatStates";
import {
  canonicalSpellId,
  cdWholeSecond,
  chargeAvailabilityTransitions,
  earliestCooldownSecondsFor,
  isDeadAtRenderSecond,
  isHealerSpec,
  specToString,
  unitCooldownAvailableAt,
  unitCooldownOf,
} from "./cooldowns";
import {
  controlLandsOnCreatureType,
  playerCreatureTypeAt,
} from "./creatureType";
import {
  AOE_CC_LANDING_WINDOW_S,
  DR_CATEGORY_MAP,
  DRLevel,
  getDRLevelAtTime,
} from "./drAnalysis";
import { IAlignedBurstWindow, reconstructEnemyCDTimeline } from "./enemyCDs";
import {
  SAVE_AURA_END_UNSEEN_IDS,
  stealthImmunityHitMs,
} from "./enemyDefensives";
import { formatExposureEnemyRef } from "./exposureEnemyRef";
import { logInstantOf } from "./logEra";
import {
  distanceBetween,
  getUnitPositionAtTime,
  getUnitRawPositionAtTime,
  IPosition,
  losSweepInSight,
  nearestLosBreakOption,
} from "./losAnalysis";
import {
  CC_MAX_CAST_RANGE_YARDS,
  INTERP_MAX_GAP_MS,
  LOS_SWEEP_SLACK_S,
} from "./positionSampling";
import { fmtTime,toRenderSecond } from "./renderGrid";
import { ccThreatRadiusYards, placingPressesOf } from "./spellRange";
import { controlReading, dropsUnknown,pressReadiness, type Say, stackOn, STANDING, toldOf } from "./stackReadiness";
import { KW_UNTARGETABLE_AURA_IDS, untargetableEndS } from "./stealthActionEnd";
import {
  firstHostileInteractionMs,
  OUT_OF_COMBAT_ONLY_CONTROL_IDS,
  seesHiddenAt,
  seesHiddenIntervals,
  stealthControlUsableAt,
  stealthedSinceAt,
  stealthRunIntervals,
} from "./stealthControl";
import { summonOwnerById } from "./summonOwner";

// An enemy standing outside cast range cannot land a CC, line of sight or not.
// The range is the single-source export from positionSampling — note that it and
// "the trusted distance ceiling when recomputing a CC that already happened" are
// two different facts (see the comments in that file); this file makes a
// **forward-looking** judgement, so it uses the range itself, not the number
// carrying an observation tolerance.
// G5 grounding guard (2026-07-14 full-scale audit, same rule as positionAnalysis /
// ccTrinketAnalysis) + G5 take 2 (2026-07-15): the LoS predicate mirrors the eval
// positioning gate. All three constants are imported from the single source
// positionSampling — they used to be declared privately in this file with a
// comment saying "MUST stay equal to positioningScan.ts", whereas CLAUDE.md
// mandates "export the predicate from one place and import it on both sides…
// don't rely on comments".
const POSITION_MAX_GAP_MS = INTERP_MAX_GAP_MS;

/** Returns true if the enemy has an active CC aura at the given timestamp (ms). */
/** Is `enemy` in hard CC at `atMs`? The shared pairing (`hardCcAuraAt`:
 * by caster, a lost REMOVED capped at the control's official length) — the
 * raw APPLIED / REMOVED replay this was kept a CC never removed "in CC" to
 * the round's end (F-K5b, 69546267's Chastise). `ourSideIds` are the
 * sources whose controls count: the healer's side and its summons. */
function isEnemyInCC(
  enemy: ICombatUnit,
  atMs: number,
  ourSideIds: Set<string>,
): boolean {
  return hardCcAuraAt(enemy, ourSideIds, atMs) !== undefined;
}

// ---------------------------------------------------------------------------
// Spec → primary CC fallback (for enemies not yet observed casting CC)
//
// NOTE: This list is class-level, not spec-level. It's a best-effort heuristic
// for enemies who haven't cast CC yet in this match. Observed CC data from
// buildEnemyCCHistory() is always preferred over these defaults.
// Known imprecisions: Rogue (Sub primary = Blind, not Kidney), Druid (Feral
// primary = Cyclone/Maim), Warrior (Stormbolt often > Intimidating Shout).
// Order matters: check "Demon Hunter" before "Hunter".
// ---------------------------------------------------------------------------

// GH #83 (2026-09-23): each entry now names the CC AURA id — the id the log
// records for a landed CC, the same key `buildEnemyCCHistory` uses — so the
// DR category comes from `DR_CATEGORY_MAP` (never hand-typed) and the reach
// from `ccThreatReachYards` (through the cast that triggers the aura). Two rows
// corrected on corpus evidence while doing so: Paladin Repentance (20066 and
// every other Repentance id: 0 occurrences in 63,303 season files) → Hammer of
// Justice (3,094 landed on a 1,000-file slice); Evoker Landslide (a root — no
// DR category exists for it, the old "Disorient" was invented) → Sleep Walk
// (Disorient, 1,255 landed). Registered in data/curatedIdRegistry.ts.
export const SPEC_PRIMARY_CC: ReadonlyArray<{
  keyword: string;
  spellName: string;
  spellId: string;
}> = [
  { keyword: "Demon Hunter", spellName: "Imprison", spellId: "217832" },
  { keyword: "Death Knight", spellName: "Strangulate", spellId: "47476" },
  { keyword: "Mage", spellName: "Polymorph", spellId: "118" },
  { keyword: "Rogue", spellName: "Kidney Shot", spellId: "408" },
  { keyword: "Warlock", spellName: "Fear", spellId: "118699" },
  { keyword: "Druid", spellName: "Cyclone", spellId: "33786" },
  { keyword: "Hunter", spellName: "Freezing Trap", spellId: "3355" },
  { keyword: "Shaman", spellName: "Hex", spellId: "51514" },
  { keyword: "Paladin", spellName: "Hammer of Justice", spellId: "853" },
  { keyword: "Warrior", spellName: "Intimidating Shout", spellId: "5246" },
  { keyword: "Monk", spellName: "Paralysis", spellId: "115078" },
  { keyword: "Priest", spellName: "Psychic Scream", spellId: "8122" },
  { keyword: "Evoker", spellName: "Sleep Walk", spellId: "360806" },
];

function getPrimaryCC(
  specName: string,
): { spellName: string; spellId: string; category: string } | null {
  for (const entry of SPEC_PRIMARY_CC) {
    if (!specName.includes(entry.keyword)) continue;
    const category = DR_CATEGORY_MAP[entry.spellId];
    return category ? { ...entry, category } : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type HealerExposureLabel = "Critical" | "Exposed" | "Pressured" | "Safe";

export interface IHealerCCThreat {
  enemyName: string;
  enemySpec: string;
  /** DR category of the threat (e.g. "Incapacitate") */
  ccCategory: string;
  /** Representative spell name (e.g. "Polymorph") */
  ccSpellName: string;
  /** DR level healer would be at if this CC lands now */
  healerDRLevel: Exclude<DRLevel, "Immune">;
  /** true = this enemy is behind a pillar relative to the healer */
  losBlocked: boolean;
  /** cc-dr F-KT1: the CC is the spec's default (`getPrimaryCC`), not one this
   * enemy was seen landing */
  fromTemplate?: boolean;
  /** With `fromTemplate`: how many times the enemy pressed that control this
   * round without it landing on the team (cast starts, else successes) —
   * work order 2026-10-14c #9: a Hex started 4× read "(spec default, not
   * seen)". */
  pressedCount?: number;
}

/** `untold`: the action stack does not know it, and an unknown is left out. */
type HealerTrinketState =
  | "available"
  | "on_cooldown"
  | "passive"
  | "none"
  | "untold";

export interface IHealerBurstExposure {
  atSeconds: number;
  burstDangerLabel: string;
  trinketState: HealerTrinketState;
  /** Seconds from match start when trinket returns, if on_cooldown */
  trinketAvailableAtSeconds: number | null;
  /** All non-Immune threats (both exposed and pillar-blocked) */
  threats: IHealerCCThreat[];
  /** none where it turns on a trinket, or a control, nobody knows the state of */
  exposureLabel?: HealerExposureLabel;
  /** With the action stack on: a control in sight that is none of `threats`,
   * nobody knowing whether it was in hand — how many there were is not told.
   * `"Full"`: on full DR, with none of that listed. */
  threatUntold?: "Full" | "beside";
  /** F194: nearest verified LoS-breaking reposition against an exposed threat.
   *  null when the zone is unmapped or no obstacle blocks any exposed threat. */
  losBreak?: { repositionYards: number; blocksEnemyName: string } | null;
  /** cc-dr F-EX1: the healer's CC active at the window start (the
   * `[CC ON TEAM]` instances, `at <= t < at + duration`) */
  alreadyIn?: { spellName: string; untilSeconds: number };
}

/** The exposure list of a round, with T128's count of burst windows whose
 * every threat an up avoidance aura of the healer's stopped
 * (`healerCcCoverAt`) — windows the list itself leaves out. */
export type IHealerExposureList = IHealerBurstExposure[] & {
  coveredWindows?: number;
  /** T635: burst windows that state nothing because a control whose line of
   * sight the two readings disagree on (R72) kept them from reading `Safe`
   * or from counting as covered. A count for the corpus scans; no line
   * prints it. */
  disputedWindows?: number;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * T128 (CXA13 D28, ba2503cc r0): the healer's own CC-avoidance auras up at an
 * instant (`ccAvoidanceBuffsUpAt`, the reading every `[IMMUNE — X was up]` /
 * `[CC AVOIDED?]` cause uses — Druid forms too, the log's start list read
 * from `logStartMs`) and, per control, the first of them that would stop it
 * (`avoidanceBuffCoversCc`, cc-avoidable's buff test). A Nullifying Shroud
 * up when an exposure window opened let Blinding Light and Hammer of
 * Justice be listed as Full-DR threats. The exposure threat filter and
 * scan5/t128 both ask this.
 */
export function healerCcCoverAt(
  healer: ICombatUnit,
  atMs: number,
  logStartMs: number,
  unitsById?: ReadonlyMap<string, ICombatUnit>,
): (ccSpellId: string) => string | undefined {
  const up = ccAvoidanceBuffsUpAt(healer, atMs, {
    withForms: true,
    logStartMs,
    ...(unitsById
      ? {
          casterOf: (id: string) => unitsById.get(id),
          units: [...unitsById.values()],
        }
      : {}),
  });
  return (ccSpellId) =>
    up.find((b) => avoidanceBuffCoversCc(b.spellId, ccSpellId))?.name;
}

function getTrinketStateAtSeconds(
  summary: IPlayerCCTrinketSummary,
  atSeconds: number,
): {
  state: HealerTrinketState;
  availableAtSeconds: number | null;
} {
  // No PvP trinket equipped (W1j, 0e0663e6): nothing to press, never "ready"
  if (summary.trinketType === "None")
    return { state: "none", availableAtSeconds: null };
  // Relentless = passive DR reduction; Adaptation = auto-proc break — neither has a manual CD
  if (
    summary.trinketType === "Relentless" ||
    summary.trinketType === "Adaptation"
  )
    return { state: "passive", availableAtSeconds: null };
  // The one readiness predicate (W1j): own cooldown AND the racial lock —
  // e10c6bea printed "healer trinket ready" while the game was still
  // rejecting the Medallion press after Will to Survive.
  const at = pvpTrinketStateAt(summary, atSeconds);
  if (at?.state === "out")
    return {
      state: "on_cooldown",
      availableAtSeconds:
        at.remainingS === undefined ? null : atSeconds + at.remainingS,
    };
  // (a return the ledger alone leaves open has always read as back here)
  return {
    state: at?.state === "uncertain" && dropsUnknown() ? "untold" : "available",
    availableAtSeconds: null,
  };
}

function computeExposureLabel(
  trinketState: HealerTrinketState,
  exposedThreats: IHealerCCThreat[],
): HealerExposureLabel | undefined {
  if (trinketState === "untold") {
    const [up, gone] = (["available", "on_cooldown"] as const).map((state) =>
      computeExposureLabel(state, exposedThreats),
    );
    return up === gone ? up : undefined;
  }
  if (exposedThreats.length === 0) return "Safe";
  const hasFullDR = exposedThreats.some((t) => t.healerDRLevel === "Full");
  const has50DR = exposedThreats.some((t) => t.healerDRLevel === "50%");
  const trinketUnavailable =
    trinketState === "on_cooldown" || trinketState === "none";
  if (hasFullDR && trinketUnavailable) return "Critical";
  if (hasFullDR) return "Exposed";
  if (has50DR && trinketUnavailable) return "Exposed";
  if (has50DR) return "Pressured";
  return "Safe";
}

/** What a window says of its level beside controls in sight that nobody knows
 * to be in hand or gone (`maybe`): the label where it is one either way. */
export function exposureTold(
  trinketState: HealerTrinketState,
  listed: IHealerCCThreat[],
  maybe: IHealerCCThreat[],
): Pick<IHealerBurstExposure, "exposureLabel" | "threatUntold"> {
  const label = computeExposureLabel(trinketState, listed);
  if (maybe.length === 0) return { exposureLabel: label };
  const full = (of: IHealerCCThreat[]) =>
    of.some((t) => t.healerDRLevel === "Full");
  return {
    exposureLabel:
      label === computeExposureLabel(trinketState, [...listed, ...maybe])
        ? label
        : undefined,
    threatUntold: full(maybe) && !full(listed) ? "Full" : "beside",
  };
}

/**
 * Build a map of enemyName → observed CC categories from all friendly CC summaries.
 * Prefer observed data over spec inference — only falls back to spec if no CC observed.
 */
/**
 * The CC each enemy PLAYER landed on our team, keyed by that player's name.
 * Triage pets-summons F-PS3 (ruling A17 = A): a summon's CC (a Capacitor
 * Totem's stun, a pet's Intimidation) is its owner's — the source player
 * itself, else `summonOwnerById` (the GH #99 resolver `[CC ON TEAM]` uses),
 * else it is skipped; `cc.sourceName` is no longer the key (a totem's name
 * matched no enemy, so its owner fell back to a spec template).
 * FLAG (accepted under A17): the threat's reach / LoS is then measured from
 * the OWNER's position, while a totem's area sits at the totem — registered
 * in predicate-index "Not yet unified"; the DB2-radius check is in Needs.
 */
export function buildEnemyCCHistory(
  allFriendlyCCSummaries: IPlayerCCTrinketSummary[],
  enemies: readonly ICombatUnit[],
  allUnits?: Iterable<ICombatUnit>,
): Map<
  string,
  Array<{ spellName: string; spellId: string; category: string }>
> {
  const result = new Map<
    string,
    Array<{ spellName: string; spellId: string; category: string }>
  >();
  for (const summary of allFriendlyCCSummaries) {
    for (const cc of summary.ccInstances) {
      const category = DR_CATEGORY_MAP[cc.spellId];
      if (!category) continue;
      const owner =
        enemies.find((e) => e.id === cc.sourceId) ??
        summonOwnerById(allUnits, cc.sourceId, enemies);
      if (!owner) continue;
      const existing = result.get(owner.name) ?? [];
      // every distinct control, in landing order: the threat list reads each
      // one that is off cooldown at the window (`enemyCcOnCooldownAt`, fact2)
      if (!existing.some((e) => e.spellId === cc.spellId)) {
        existing.push({
          spellName: cc.spellName,
          spellId: cc.spellId,
          category,
        });
      }
      result.set(owner.name, existing);
    }
  }
  return result;
}

/** The spec template control the threat list falls back to for `enemy`
 * (`SPEC_PRIMARY_CC`), whatever it landed — the reading a gate keeps for an
 * enemy whose sources do not list a printed name (re-review
 * 85-tk-L3-T305g-3 #1: a Fire Mage's Polymorph is 118, not every id of the
 * name). */
export function enemySpecTemplateControl(
  enemy: ICombatUnit,
): { spellName: string; spellId: string; category: string } | null {
  return getPrimaryCC(specToString(enemy.spec));
}

/** The controls the threat list reads for `enemy` (one producer reading, the
 * gates import it): the ones it landed on our team (`buildEnemyCCHistory`),
 * else its spec's template control (`SPEC_PRIMARY_CC`), else none. */
export function enemyThreatSources(
  enemy: ICombatUnit,
  history: ReturnType<typeof buildEnemyCCHistory>,
): Array<{ spellName: string; spellId: string; category: string }> {
  const observed = history.get(enemy.name) ?? [];
  if (observed.length > 0) return observed;
  const primary = enemySpecTemplateControl(enemy);
  return primary ? [primary] : [];
}

/** `enemyThreatSources` for a round read from its units, the CC summaries
 * derived as `computeHealerExposureEvents` derives them without `pre`
 * (`analyzePlayerCCAndTrinket` per friend, the enemies' summons as their
 * sources). For a reader that holds the round, not the producer's pieces —
 * the scan gates (bundle B review 80-WSL-BWB-1 #6 and its re-review
 * 85-tk-L3-T305g-2 #1: which enemy of a bare spec a listed threat is). */
export function enemyThreatSourcesOfRound(
  combat: AtomicArenaCombat,
  enemies: readonly ICombatUnit[],
  friends: readonly ICombatUnit[],
  units: readonly ICombatUnit[],
): (
  enemy: ICombatUnit,
) => Array<{ spellName: string; spellId: string; category: string }> {
  const enemyIds = new Set(enemies.map((u) => u.id));
  const enemyPets = units.filter((u) => !!u.ownerId && enemyIds.has(u.ownerId));
  const history = buildEnemyCCHistory(
    friends.map((p) =>
      analyzePlayerCCAndTrinket(p, [...enemies], combat, enemyPets),
    ),
    enemies,
    units,
  );
  return (enemy) => enemyThreatSources(enemy, history);
}

// ---------------------------------------------------------------------------
// Main analysis
// ---------------------------------------------------------------------------

/**
 * The control a `[HEALER EXPOSURE]` line says the healer is "already in …
 * until m:ss" at a window's start: of the controls on at that instant, the
 * one that ends LAST — the line states how long the healer stays controlled,
 * and with two on at once the first one found said the earlier end (T174,
 * round 13 P4: "already in Intimidation until 0:09" under a Freezing Trap
 * that held until 0:13.9). Equal ends keep the earlier-listed one. Scan side
 * `packages/eval/scripts/scan5/t174.ts`.
 */
export function healerControlAtWindow<
  T extends { atSeconds: number; durationSeconds: number },
>(ccInstances: readonly T[], windowFromSeconds: number): T | undefined {
  let best: T | undefined;
  for (const c of ccInstances) {
    const end = c.atSeconds + c.durationSeconds;
    if (c.atSeconds > windowFromSeconds || windowFromSeconds >= end) continue;
    if (!best || end > best.atSeconds + best.durationSeconds) best = c;
  }
  return best;
}

/**
 * Whether the healer is dead at a burst window's rendered second — no
 * `[HEALER EXPOSURE]` line is said for it. The `[STATE]` tick's reading
 * (`isDeadAtRenderSecond` at the window's floored start); scan side
 * `packages/eval/scripts/scan5/t173.ts`.
 */
export function healerDeadAtExposureWindow(
  healer: ICombatUnit,
  matchStartMs: number,
  windowFromSeconds: number,
): boolean {
  return isDeadAtRenderSecond(
    healer,
    matchStartMs,
    Math.floor(windowFromSeconds),
  );
}

/**
 * Can a listed control be aimed at the healer at `ms`? (pipeline T305)
 *  - `untargetable` — nothing lands: an aura that makes it no target
 *    (`KW_UNTARGETABLE_AURA_IDS`: Phase Shift; `SAVE_AURA_END_UNSEEN_IDS`:
 *    Vanish, Burrow) to the end the CC samplers read (`untargetableEndS`, as
 *    `ccTargetBlockerIntervals`), or a Cyclone on it (immune to everything;
 *    `damageImmuneControlUpAt`, capped at its applier's full length — codex
 *    85-tk-L3-T305-1 #2, 18e3feae r1 0:30: Cheap Shot and Blind listed
 *    against a Cycloned priest);
 *  - `stealthed` — Prowl or Shadowmeld (`stealthedAt`, over at the holder's
 *    first own action), or an invisibility (`INVISIBLE_NOT_UNTARGETABLE_AURA_IDS`,
 *    same interval and end as `untargetable`): a control that needs a unit
 *    target does not land,
 *    an area control still does (`controlNeedsUnitTarget`). 5376e795 r1 0:02
 *    (codex 85-tk-L3-T280-1g): Cyclone and Hammer of Justice listed against
 *    a druid in Prowl;
 *  - `charmed` — nothing lands: the healer is the enemy's own for the span
 *    (`charmedStrictlyAt`, the unit's flags; codex -1b #1, 2c207b38 r5 2:35: seven
 *    controls listed against a Mind Controlled healer).
 * `spellId` names the aura (empty for `charmed`). Undefined when it is a
 * target.
 */
/** The unseen auras an area or ground control still lands under: Mass
 * Invisibility and Greater Invisibility hide the unit, they do not make it
 * immune. Measured (stealthActionEnd.ts, user ruling 2026-10-21): every
 * landed hit > 0.5 s into a Mass Invisibility was area damage; codex
 * 85-tk-L3-T305-1f #1 (REAL-LOG, 91864a9e r3 0:41.351): a Freezing Trap
 * landed on a healer under Mass Invisibility (up 0:40.853–0:47.539), and
 * 374b434a r1 0:13 lost its Freezing Trap line to the `untargetable` read.
 * Registered in curatedIdRegistry. */
export const INVISIBLE_NOT_UNTARGETABLE_AURA_IDS: ReadonlySet<string> = new Set(
  ["414664", "110960"], // Mass Invisibility, Greater Invisibility
);

export function healerTargetabilityAt(
  healer: ICombatUnit,
  ms: number,
  combat?: Parameters<typeof buildAuraIntervals>[1],
  units?: Iterable<ICombatUnit>,
):
  | {
      kind: "untargetable" | "stealthed" | "charmed";
      spellId: string;
      atMs: number;
    }
  | undefined {
  const all = [...(units ?? [])];
  // the state BEFORE the window's own millisecond: an aura applied in it,
  // logged after the opener, is the window's outcome (codex
  // 85-tk-L3-T305-1g #2, 7e113dc8 r1 0:35.905: the Cyclone a press of that
  // ms put on the healer suppressed its own threat)
  const at = ms - 1;
  // …a charm by its open span: the window's own ms is outside it when it is
  // the first controlled row, and so is the first ordinary row (codex -1h #2)
  if (charmedStrictlyAt(healer, ms))
    return { kind: "charmed", spellId: "", atMs: ms };
  // …and a Cyclone or an untargetable aura only when it is up both just
  // before the window's ms and at it: one removed in that ms, logged before
  // a press of it, did not stop the press (codex -1i #4, 50b433c2 r5
  // 0:49.601: Cyclone REMOVED, then Sleep Walk's SUCCESS, same ms)
  const fullFor = (id: string, src: string) =>
    ccFullDurationForCaster(
      id,
      all.find((u) => u.id === src),
    );
  const cyclone =
    damageImmuneControlUpAt(healer, ms, fullFor) &&
    damageImmuneControlUpAt(healer, at, fullFor);
  if (cyclone)
    return { kind: "untargetable", spellId: cyclone.spellId, atMs: ms };
  if (combat) {
    const s = (at - combat.startTime) / 1000;
    const sMs = (ms - combat.startTime) / 1000;
    const up = buildAuraIntervals(healer, combat).filter(
      (iv) =>
        (KW_UNTARGETABLE_AURA_IDS.has(iv.spellId) ||
          SAVE_AURA_END_UNSEEN_IDS.has(iv.spellId)) &&
        iv.fromS <= s &&
        s < untargetableEndS(healer, iv, combat.startTime, all),
    );
    // nothing lands wins over hidden (codex -1g #3, bdd3f01c r4 0:10.5: a
    // Phase Shift inside an earlier Mass Invisibility)
    const immune = up.find(
      (iv) =>
        !INVISIBLE_NOT_UNTARGETABLE_AURA_IDS.has(iv.spellId) &&
        sMs < untargetableEndS(healer, iv, combat.startTime, all),
    );
    if (immune)
      return { kind: "untargetable", spellId: immune.spellId, atMs: ms };
    // …and a hide, like a Cyclone, only while still up at the window's ms:
    // one removed in it is over (codex -1j #2, 374b434a r1 0:13.728: Mass
    // Invisibility removed in that ms, Intimidation dropped)
    const unseen = up.find(
      (iv) =>
        sMs < untargetableEndS(healer, iv, combat.startTime, all) &&
        (s - iv.fromS) * 1000 >= HIDE_SETTLE_MS &&
        !hideRevealedBefore(
          healer,
          combat.startTime + iv.fromS * 1000,
          ms,
          all,
        ),
    );
    if (unseen) return { kind: "stealthed", spellId: unseen.spellId, atMs: ms };
  }
  // (the same for a stealth run: 310e5c6d r4 0:07.485, Prowl removed in
  // the window's ms, Mortal Coil dropped — codex -1j #2)
  const hidden = stealthedSinceAt(healer, at, all, HIDE_SETTLE_MS);
  return hidden &&
    stealthedSinceAt(healer, ms, all) !== undefined &&
    !hideRevealedBefore(healer, hidden.fromMs, ms, all)
    ? { kind: "stealthed", spellId: hidden.spellId, atMs: ms }
    : undefined;
}

/**
 * Was a hidden healer shown a target before `ms`, after its hide settled? A
 * hostile unit's successful cast aimed at it (`SPELL_CAST_SUCCESS` with the
 * healer as its target), or a hit that makes a stealthed unit a target
 * (`stealthImmunityHitMs`: a swing, or a spell its caster aimed at it).
 * Codex 85-tk-L3-T305-1h #1 (REAL-LOG, e7264a66 r4: Shadowmeld up 2:04.526,
 * its REMOVED never logged, Cheap Shot cast and landed on the healer at
 * 2:06.569 — the 2:07.171 window still read it hidden). Over-listing
 * direction.
 */
function hideRevealedBefore(
  healer: ICombatUnit,
  fromMs: number,
  ms: number,
  all: readonly ICombatUnit[],
): boolean {
  return hideRevealMs(healer, fromMs, ms, all) !== undefined;
}

/** The first instant, at or before `untilMs`, that showed a hide which went
 * up at `fromMs` a target (`hideRevealedBefore`'s evidence): a hostile
 * SUCCESS aimed at the unit after the hide settled, or a hit from its settle
 * on. From that instant on the unit reads targetable. */
export function hideRevealMs(
  healer: ICombatUnit,
  fromMs: number,
  untilMs: number,
  all: readonly ICombatUnit[],
): number | undefined {
  const settled = fromMs + HIDE_SETTLE_MS;
  let first: number | undefined;
  // through the window's own ms: a press aimed at the healer then shows it a
  // target (codex -1i #3, ca8f595d r6 1:48.682: Fear's SUCCESS and APPLIED
  // on the Shadowmelded healer in that ms)
  for (const u of all) {
    if (u.id === healer.id || u.reaction === healer.reaction) continue;
    for (const c of u.spellCastEvents ?? []) {
      const t = c.logLine.timestamp;
      if (
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.destUnitId === healer.id &&
        t > settled &&
        t <= untilMs &&
        (first === undefined || t < first)
      )
        first = t;
    }
  }
  // a hit counts from the hide's own settle, not a second after it (codex
  // -1i #2, b07dba73 r4 0:28.462: a pet's swing 1,363 ms into a Mass
  // Invisibility)
  const hit = stealthImmunityHitMs(
    healer,
    fromMs,
    untilMs + 1,
    all,
    undefined,
    HIDE_SETTLE_MS,
  );
  return hit !== undefined && (first === undefined || hit < first)
    ? hit
    : first;
}

/**
 * The spans a stealth run hides `unit` from a control that needs a unit
 * target, as `healerTargetabilityAt` reads a hide: each run
 * (`stealthRunIntervals`) from `HIDE_SETTLE_MS` after it went up to the
 * first instant that showed it a target (`hideRevealMs`), half-open in log
 * ms, less the spans `caster` sees hidden units (`seesHiddenIntervals`).
 * Pipeline T559 (GH #268 J1), codex 85-tk-L11-T559-1: a 231 ms Prowl blocked
 * two whole seconds of a Blind bookmark (#1, 1215 a91a6313 r6); a Demon
 * Hunter in Spectral Sight was blocked off a Prowling druid it Imprisoned
 * (#2, 605 7710b7e8 r5); Shadowstep aimed at a Shadowmelded healer showed
 * it a target before the log removed the aura (#3, 1215 e7264a66 r4). Read
 * by `ccTargetBlockerIntervals` and scan5/t559.
 */
export function settledStealthIntervals(
  unit: ICombatUnit,
  units: Iterable<ICombatUnit>,
  caster?: ICombatUnit,
): Array<{ spellId: string; fromMs: number; toMs: number }> {
  const all = [...units];
  let out: Array<{ spellId: string; fromMs: number; toMs: number }> = [];
  for (const r of stealthRunIntervals(unit, all)) {
    const fromMs = r.fromMs + HIDE_SETTLE_MS;
    const toMs = Math.min(
      r.toMs,
      hideRevealMs(unit, r.fromMs, r.toMs, all) ?? Infinity,
    );
    if (toMs > fromMs) out.push({ spellId: r.spellId, fromMs, toMs });
  }
  for (const sight of caster ? seesHiddenIntervals(caster) : [])
    out = out.flatMap((r) =>
      sight.toMs <= r.fromMs || r.toMs <= sight.fromMs
        ? [r]
        : [
            ...(sight.fromMs > r.fromMs ? [{ ...r, toMs: sight.fromMs }] : []),
            ...(sight.toMs < r.toMs ? [{ ...r, fromMs: sight.toMs }] : []),
          ],
    );
  return out;
}

/** A hide (stealth, invisibility) is no shield in its first half second: a
 * press the server took before it lands. Measured (stealthActionEnd.ts,
 * ruling 2026-10-21): direct single-target hits on a unit under Mass
 * Invisibility all within 0.5 s of it going up but area damage; codex
 * 85-tk-L3-T305-1g #1 (d9aa790f r6): Hammer of Justice cast and landed
 * 227 ms into a Shadowmeld. Over-listing direction. */
export const HIDE_SETTLE_MS = 500;

/**
 * Does a control need a unit target — the one it is aimed at — to land, and
 * reach nobody else? The
 * official targeting of its press (`aimedAtEnemyUnit`, DB2 ImplicitTarget):
 * a landed control is often logged under its effect aura, whose own row is
 * aimed at each unit it lands on, so an aura is judged by the casts whose
 * effect it is (`castsOfEffectAura`: Shockwave's stun 132168 ← the 46968
 * cone, Freezing Trap 3355 ← 187650, Binding Shot 117526 ← 109248, Bull Rush
 * 255723 ← 255654, Terror of the Skies 372245 ← Deep Breath; a talent's
 * control on another button by `TALENT_TRIGGERED_CONTROL_BUTTONS`: Absolute
 * Zero 377048 ← Frostwyrm's Fury, codex -1e #3). Yes only when every such
 * press with a row reaches only its aimed enemy (Hammer of Justice, Cyclone,
 * Polymorph); a press with an area recipient too (Intimidating Shout, Void
 * Nova, Storm Bolt — codex -1e #1 #2), a ground control (`isGroundCc`) or
 * unknown targeting: no. Pipeline T305, codex 85-tk-L3-T305-1 to -1d
 * (310e5c6d r5 0:08, 352b7bd2 r3 0:06, 58a92059 r1 0:08, d9aa790f r2 0:09,
 * 50b433c2 r5 0:09, eee45a66 r3 0:10).
 */
export function controlNeedsUnitTarget(spellId: string): boolean {
  if (isGroundCc(spellId)) return false;
  const presses = [
    ...castsOfEffectAura(spellId),
    ...(TALENT_TRIGGERED_CONTROL_BUTTONS[spellId] ?? []),
  ].filter((p) => aimedAtEnemyUnit(p) !== undefined);
  const read = presses.length > 0 ? presses : [spellId];
  return read.every((p) => aimedAtEnemyUnit(p) === true);
}

/** Does `spellId` land on the healer in the state `healerTargetabilityAt`
 * read? Stealthed: a control that needs no unit target. Untargetable or
 * charmed: none. */
export function controlLandsOnHealer(
  state: ReturnType<typeof healerTargetabilityAt>,
  spellId: string,
  /** the enemy pressing it: one that sees hidden units (`seesHiddenAt`:
   * Spectral Sight) aims at a stealthed or invisible healer as at any */
  caster?: ICombatUnit,
): boolean {
  if (!state) return true;
  if (state.kind !== "stealthed") return false;
  if (caster && seesHiddenAt(caster, state.atMs)) return true;
  return !controlNeedsUnitTarget(spellId);
}

/**
 * Is the press that places a control (`placingPressesOf`: Capacitor Totem
 * 192058) in the enemy's hand at a window's opening instant — the cooldown
 * ledger's reading (`unitCooldownAvailableAt`, presses before the instant:
 * one on the instant itself is the control being thrown), at the instant's
 * rendered second as a `[RES]` row there reads it, so the ledger's 0.5 s
 * slack never reaches past the printed second (scan5/controlCooldown
 * `controlListedWhileSpent` holds a listed control spent to that second's
 * end). Pipeline T356,
 * user ruling 2026-11-29: with the press ready the totem's stun threatens
 * within the 40 yd bound. False when the ledger has no row. The
 * `[HEALER EXPOSURE]` gate (scan5/t356) reads this same predicate.
 */
export function placingPressReadyAt(
  enemy: ICombatUnit,
  combat: AtomicArenaCombat,
  pressId: string,
  atSeconds: number,
  say: Say = STANDING,
): boolean {
  const today = unitCooldownAvailableAt(enemy, combat, pressId, atSeconds, {
    before: true,
    atRenderSecond: true,
  });
  // (no such button on this enemy)
  if (today === undefined || today === null) return false;
  return say.ready(
    pressReadiness(
      today,
      enemy,
      pressId,
      combat.startTime + toRenderSecond(atSeconds) * 1000,
    ),
  );
}

/**
 * From when the healer is in combat: its first direct hostile interaction
 * with the enemy team — a hit on, or a hit from, an enemy player or an enemy
 * player's summon (`firstHostileInteractionMs`) — to the end of the round. An
 * out-of-combat-only control (`OUT_OF_COMBAT_ONLY_CONTROL_IDS`: Sap) is no
 * exposure threat from then on. User ruling 2026-11-27 (pipeline T305,
 * option 1, 「首次交手起就算」); own casts and heals before the gate are no
 * interaction. Infinity when the healer never traded a blow.
 */
export function healerInCombatFromMs(
  healer: ICombatUnit,
  enemies: readonly Pick<ICombatUnit, "id">[],
  allUnits?: Iterable<Pick<ICombatUnit, "id" | "ownerId">>,
): number {
  const enemyIds = new Set(enemies.map((e) => e.id));
  const side = new Set<string>(enemyIds);
  for (const u of allUnits ?? [])
    if (u.ownerId && enemyIds.has(u.ownerId)) side.add(u.id);
  return firstHostileInteractionMs(healer, side);
}

export function analyzeHealerExposureAtBurst(
  burstWindows: readonly IAlignedBurstWindow[],
  enemies: ICombatUnit[],
  healer: ICombatUnit,
  healerCCSummary: IPlayerCCTrinketSummary,
  allFriendlyCCSummaries: IPlayerCCTrinketSummary[],
  zoneId: string,
  matchStartMs: number,
  /** every unit of the round, so a summon's CC is credited to its owner
   * (pets-summons F-PS3); absent = player-sourced CC only */
  allUnits?: Iterable<ICombatUnit>,
  /** The round, for immunity-form spans, placed controls' cooldowns
   * (`placingPressReadyAt`) and temporary range buffs. */
  combat?: AtomicArenaCombat,
): IHealerExposureList {
  const enemyCCHistory = buildEnemyCCHistory(
    allFriendlyCCSummaries,
    enemies,
    allUnits,
  );
  const results: IHealerExposureList = [];
  let coveredWindows = 0;
  let disputedWindows = 0;
  const unitsById = new Map<string, ICombatUnit>(
    [...(allUnits ?? [])].map((u) => [u.id, u]),
  );
  const enemyIds = new Set(enemies.map((e) => e.id));
  const ourSideIds = new Set<string>([healer.id]);
  for (const u of allUnits ?? [])
    if (!enemyIds.has(u.id) && !(u.ownerId && enemyIds.has(u.ownerId)))
      ourSideIds.add(u.id);
  // without the round's units: every source of a control on an enemy that is
  // not an enemy (what the raw replay counted)
  if (allUnits === undefined)
    for (const e of enemies)
      for (const a of e.auraEvents)
        if (a.srcUnitId && !enemyIds.has(a.srcUnitId))
          ourSideIds.add(a.srcUnitId);

  const healerDrHistory = [
    ...healerCCSummary.ccInstances,
    ...(healerCCSummary.drHistoryOnly ?? []),
  ];
  // the healer's immunity-form spans (`auraIsImmunityForm`: Spirit of
  // Redemption, immune to control — user ruling fact2 5 / F20): no control
  // threatens a healer in one (fact11 D27, 9efe5b38 2:58: Polymorph and Mind
  // Control listed against a priest in the form). Read off the shared
  // intervals, as the CC bookmark's blocker does (`ccTargetBlockerIntervals`)
  const formSpans = combat
    ? buildAuraIntervals(healer, combat).filter((iv) =>
        auraIsImmunityForm(iv.spellId),
      )
    : [];
  // A priest in Spirit of Redemption can heal, but cannot cast hostile
  // controls. Use the same half-open form spans on both sides of the check.
  const casterForms = new Map(
    enemies
      .filter((enemy) =>
        combat && enemy.auraEvents?.some((a) => auraIsImmunityForm(a.spellId ?? "")),
      )
      .map((enemy) => [
        enemy,
        buildAuraIntervals(enemy, combat!).filter((iv) => auraIsImmunityForm(iv.spellId)),
      ] as const),
  );
  const inCombatFromMs = healerInCombatFromMs(healer, enemies, allUnits);
  for (const window of burstWindows) {
    const windowMs = matchStartMs + window.fromSeconds * 1000;
    const reachMoment = combat ? { combat, timestamp: windowMs } : undefined;
    // T128: a control the healer's up avoidance aura would stop is no threat
    const coverOf = healerCcCoverAt(healer, windowMs, matchStartMs, unitsById);
    if (
      formSpans.some(
        (iv) => iv.fromS <= window.fromSeconds && window.fromSeconds < iv.toS,
      )
    )
      continue;

    // a healer a control cannot be aimed at (T305): per control below
    const targetability = healerTargetabilityAt(
      healer,
      windowMs,
      combat,
      allUnits,
    );

    // T312: the healer's creature type at the window (a form changes it)
    const healerCreatureType = playerCreatureTypeAt(healer, windowMs);

    // a dead healer is exposed to nothing (T173, round 14 D18: 95d4affb
    // 6:43, "healer trinket ready … LoS break" 1 s after the healer died in
    // a 3v3 that went on). On the render grid, as the `[STATE]` tick prints
    // it: dead from the death's own second (`isDeadAtRenderSecond`)
    if (healerDeadAtExposureWindow(healer, matchStartMs, window.fromSeconds))
      continue;

    const healerPos = getUnitPositionAtTime(
      healer,
      windowMs,
      POSITION_MAX_GAP_MS,
    );
    if (!healerPos) continue; // no position data — skip
    const healerRawPosForBreak =
      getUnitRawPositionAtTime(healer, windowMs, POSITION_MAX_GAP_MS) ??
      healerPos;

    const {
      state: trinketState,
      availableAtSeconds: trinketAvailableAtSeconds,
    } = getTrinketStateAtSeconds(healerCCSummary, window.fromSeconds);

    const threats: IHealerCCThreat[] = [];
    let covered = 0;
    let disputedThreat = false;
    let disputedSight = false;
    /** those nobody knows to be in hand or gone */
    const maybe: IHealerCCThreat[] = [];
    const enemyPosByName = new Map<string, IPosition>();

    for (const enemy of enemies) {
      if (casterForms.get(enemy)?.some(
        (iv) => iv.fromS <= window.fromSeconds && window.fromSeconds < iv.toS,
      )) continue;
      const enemyPos = getUnitPositionAtTime(
        enemy,
        windowMs,
        POSITION_MAX_GAP_MS,
      );
      if (!enemyPos) continue;

      // LoS uses the exact semantics of the eval positioning gate (G5) — the
      // one function `losSweepInSight`: sweep ±2s at integer seconds, each
      // on both readings since T635 (3s max gap); the enemy is "in
      // LoS" if ANY evaluable instant has LoS (unmapped geometry = visible).
      // A single-instant check pairs non-simultaneous samples; the sweep is
      // what makes one reading consistent (G5 take 2, 2026-07-15 audit).
      // Until pipeline T38 the sweep read interpolated points, which cross
      // pillar edges neither real position crossed.
      // The sweep anchors on the FLOORED second: the prompt renders fmtTime
      // (floored), and the gate re-parses that rendered time — sweeping from
      // fractional fromSeconds probes different instants than the gate and
      // flips borderline pillar geometry (death-trace fix, same class).
      const flooredWindowMs =
        matchStartMs + Math.floor(window.fromSeconds) * 1000;
      // Blocked only when positions exist and every swept instant is blocked
      // on BOTH readings (T635, R189). A sweep the two readings disagree on
      // supports neither `IN LoS:` nor `Pillar-blocked:` (R72: each side
      // needs both), so the enemy is left off the line; a sweep with no
      // sample pair stays on the IN LoS side, as before.
      // …but a control of it that would have been listed is remembered
      // (`disputedThreat`): the window is then neither `Safe` nor covered
      // (codex 85-tk-L13-T635-1 #2).
      const sight = losSweepInSight(zoneId, healer, enemy, flooredWindowMs);
      const disputed = sight === "disputed";
      const losBlocked = sight === false;

      // B26: enemies beyond CC range or in CC cannot threaten the healer.
      // GH #83: "beyond CC range" is per CC below (its own reach + how far
      // such casters close in); the flat bound stays as the outer limit.
      const distance = distanceBetween(healerPos, enemyPos);
      if (distance > CC_MAX_CAST_RANGE_YARDS) continue;
      const enemyInCC = isEnemyInCC(enemy, windowMs, ourSideIds);
      if (!stackOn() && enemyInCC) continue;

      // Store the RAW position when one exists — the losBreak suggestion below
      // does pillar geometry and real samples beat interpolated points there.
      enemyPosByName.set(
        enemy.name,
        getUnitRawPositionAtTime(enemy, windowMs, POSITION_MAX_GAP_MS) ??
          enemyPos,
      );

      const enemySpec = specToString(enemy.spec);

      // Use observed CC history; fall back to spec-based primary CC
      const observedCCs = enemyCCHistory.get(enemy.name) ?? [];
      const primaryCC = getPrimaryCC(enemySpec);
      const fromTemplate = observedCCs.length === 0 && !!primaryCC;
      const pressedCount =
        fromTemplate && primaryCC
          ? (() => {
              const of = (
                list: ReadonlyArray<{ spellId?: string }> | undefined,
              ) =>
                (list ?? []).filter((e) => e.spellId === primaryCC.spellId)
                  .length;
              return of(enemy.castStartEvents) || of(enemy.spellCastEvents);
            })()
          : 0;
      const ccSources = enemyThreatSources(enemy, enemyCCHistory);

      for (const { spellName, spellId, category } of ccSources) {
        // a placed control's press in hand by the cooldown ledger (T356):
        // the ledger reads the press's cooldown reductions (Storm Conduit's
        // per-bolt seconds on Capacitor Totem), the gate below does not —
        // its press rows are then the ledger's, its landings with no press
        // row still its own (codex 85-tk-L8-T356-1 #1)
        const threatens = (say: Say): boolean => {
          const pressReady = combat
            ? (press: string) =>
                placingPressReadyAt(
                  enemy,
                  combat,
                  press,
                  window.fromSeconds,
                  say,
                )
            : undefined;
          const placedReady =
            !!pressReady && placingPressesOf(spellId).some(pressReady);
          return (
            !enemyCcOnCooldownAt(
              enemy,
              spellId,
              matchStartMs,
              window.fromSeconds,
              allUnits ?? [healer],
              placedReady,
              say,
            ) &&
            (!stackOn() ||
              say.ready(
                controlReading(
                  !enemyInCC,
                  enemy,
                  controlButtonOf(enemy, spellId).cooldownId ?? spellId,
                  windowMs,
                ),
              )) &&
            // a stealth-only control (Rake's stun) only with stealth up or a
            // means to it in hand (user ruling 2026-10-26)
            stealthControlUsableAt(
              enemy,
              spellId,
              windowMs,
              allUnits ?? [],
              say,
            ) &&
            // every ready control that reaches, not one per DR family: a
            // ready Shockwave kept a ready Storm Bolt off every list and out
            // of the kit (fact8 D25, 969a6b07: cast 8×, 0 listed). A second
            // control of a family carries the same DR, so the exposure label
            // cannot move.
            // a placed control (Capacitor Totem) reaches as far as its press
            // could put it while that press is in hand (T356)
            distance <=
              ccThreatRadiusYards(enemy, spellId, pressReady, reachMoment)
          );
        };
        // one the log does not settle is neither a threat nor `Safe`
        const threat = toldOf(threatens);
        if (threat === false) continue;
        // a control that cannot be aimed at the healer then (T305)
        if (!controlLandsOnHealer(targetability, spellId, enemy)) continue;
        // a control that lands only on creature types the healer is not
        // (T312: Wake of Ashes' stun, Demon / Undead)
        if (!controlLandsOnCreatureType(spellId, healerCreatureType)) continue;
        // a control for targets out of combat only (Sap) once the healer
        // has traded a blow with the enemy team (T305)
        if (
          OUT_OF_COMBAT_ONLY_CONTROL_IDS.has(spellId) &&
          windowMs >= inCombatFromMs
        )
          continue;
        // Q2 at the window's instant — a control landing on that very ms is
        // on (fact6 D10: the window opened on the Cyclone's own ms; the line
        // said "already in Cyclone … the DR levels count it" and printed
        // Full DR) — over the healer's whole DR history
        const healerDRLevel = getDRLevelAtTime(
          healerDrHistory,
          category,
          window.fromSeconds,
          matchStartMs,
        );
        if (healerDRLevel === "Immune") continue; // healer is immune — not a threat
        if (coverOf(spellId)) {
          covered++; // an up avoidance aura stops it (T128)
          continue;
        }
        // asked after the cover: an aura that stops the control stops it on
        // either reading of the sightline (codex 85-tk-L13-T635-2)
        if (disputed || threat === undefined) disputedThreat = true;
        if (disputed) {
          disputedSight = true;
          continue;
        }

        (threat === undefined ? maybe : threats).push({
          enemyName: enemy.name,
          enemySpec,
          ccCategory: category,
          ccSpellName: spellName,
          healerDRLevel: healerDRLevel as Exclude<DRLevel, "Immune">,
          losBlocked,
          ...(fromTemplate ? { fromTemplate: true } : {}),
          ...(pressedCount > 0 ? { pressedCount } : {}),
        });
      }
    }

    if (threats.length === 0) {
      if (covered > 0 && !disputedThreat) coveredWindows++;
      else if (covered > 0) disputedWindows++;
      continue;
    }

    const exposedThreats = threats.filter((t) => !t.losBlocked);
    const maybeExposed = maybe.filter((t) => !t.losBlocked);
    const { exposureLabel, threatUntold } = exposureTold(
      trinketState,
      exposedThreats,
      maybeExposed,
    );
    // `Safe` says no control of a listed enemy reaches the healer in sight;
    // with a control whose sight the two readings disagree on, it is not
    // supported (R72) and the window states nothing
    if (computeExposureLabel(trinketState, exposedThreats) === "Safe" &&
      (disputedSight || exposureLabel !== "Safe")) {
      disputedWindows++;
      continue;
    }

    // F194: directional pillar hint — only offer a spot that verifiably breaks LoS to one
    // of the exposed threats, instead of bare nearest-obstacle geometry (threat-blind).
    const breakOf = (of: readonly IHealerCCThreat[]) => {
      const exposedEnemyPositions = Array.from(
        new Set(of.map((t) => t.enemyName)),
      )
        .map((name) => ({ name, pos: enemyPosByName.get(name) }))
        .filter(
          (e): e is { name: string; pos: IPosition } => e.pos !== undefined,
        );
      return exposedEnemyPositions.length > 0
        ? nearestLosBreakOption(
            zoneId,
            healerRawPosForBreak,
            exposedEnemyPositions,
          )
        : null;
    };
    const nearest = breakOf(exposedThreats);
    // (the nearest of them all, or none is named)
    const losBreak =
      maybeExposed.length > 0 &&
      JSON.stringify(breakOf([...exposedThreats, ...maybeExposed])) !==
        JSON.stringify(nearest)
        ? null
        : nearest;

    results.push({
      atSeconds: window.fromSeconds,
      burstDangerLabel: window.dangerLabel,
      trinketState,
      trinketAvailableAtSeconds,
      threats,
      exposureLabel,
      ...(threatUntold && { threatUntold }),
      losBreak: losBreak
        ? {
            repositionYards: Math.round(losBreak.repositionYards * 10) / 10,
            blocksEnemyName: losBreak.blocksEnemyName,
          }
        : null,
      ...(() => {
        // cc-dr F-EX1: the healer's CC active at the window start
        const cc = healerControlAtWindow(
          healerCCSummary.ccInstances,
          window.fromSeconds,
        );
        return cc
          ? {
              alreadyIn: {
                spellName: cc.spellName,
                untilSeconds: cc.atSeconds + cc.durationSeconds,
              },
            }
          : {};
      })(),
    });
  }

  if (coveredWindows > 0) results.coveredWindows = coveredWindows;
  if (disputedWindows > 0) results.disputedWindows = disputedWindows;
  return results;
}

// ---------------------------------------------------------------------------
// Formatters
//
// The enemy CC kit (spell + DR category per enemy) is static for the match, so
// it is stated ONCE in a kit header instead of being re-enumerated inside every
// burst-window entry (2026-07-09 week-eval, reports/tokens.md proposal #1:
// measured −173 tok/match recoverable). Per-window entries carry only the state
// that actually varies window to window: trinket, DR level, LoS, verdict.
// ---------------------------------------------------------------------------

const EXPOSURE_ENTRY_TAG = CARRIER_TAGS.exposure + "   ";

/**
 * GH #225 R4 (user ruling 2026-12-02): the line's `<label> burst` stays, and
 * the legend says what it is measured against — the burst window's damage
 * rate on the team over the team's average rate across the WHOLE round
 * (`avgDamageRate`, `enemyCDs.ts`), so damage taken later in the round moves
 * a label printed earlier. Printed only when a `[HEALER EXPOSURE]` line is
 * (`buildMatchContext`'s `healerExposureLinesRendered`); the prompt gate
 * `checkHealerExposureLegendCarrier` reads this text and
 * `HEALER_EXPOSURE_LINE_RE`.
 */
export const HEALER_EXPOSURE_DANGER_LEGEND: readonly string[] = [
  "  [HEALER EXPOSURE] `Critical / High / Moderate / Low burst` = the burst window's danger, relative to this round: the window's",
  "    damage rate on your team is weighed against your team's average damage rate over the WHOLE round (later damage counts too) — not a fixed amount.",
];
/**
 * Advice repair 02 (C10; 3 observations): what the line's two sight parts
 * read. `IN LoS:` is `losSweepInSight` — position samples against the pillar
 * model over the 2 s either side of the line's second, unmapped geometry
 * reading as visible — and `LoS break` is `nearestLosBreakOption`, a spot
 * tested against the one enemy it names. Neither is a log event. Printed
 * after `HEALER_EXPOSURE_DANGER_LEGEND`, on the same condition.
 */
export const HEALER_EXPOSURE_SIGHT_LEGEND: readonly string[] = [
  `    \`IN LoS: <enemy>: <its controls>\` = a geometry reading, not a log event: in the ${LOS_SWEEP_SLACK_S} s either side of the line's second, that enemy's and your`,
  "    healer's position samples had at least one instant the pillar model does not block (an arena without mapped pillars reads as in sight).",
  "    It does not say a cast at the healer would have gone through. `LoS break ~Nyd away (pillar-blocks <enemy>)` = a spot that far from the",
  "    healer from which the same model blocks that ONE enemy; the other listed enemies are not tested from it.",
];
/** a `[HEALER EXPOSURE]` line (`formatHealerExposureEntries`), after its
 * `m:ss` */
export const HEALER_EXPOSURE_LINE_RE =
  /^\d+:\d\d\s+\[HEALER EXPOSURE\]\s+(?:Critical|High|Moderate|Low) burst\b/;

export interface IHealerExposureEntry {
  atSeconds: number;
  /** Single line, prefixed with `[HEALER EXPOSURE]   ` — callers prepend their own
   *  timestamp presentation (timeline column or bracketed block style). */
  line: string;
}

/**
 * Enemy reference used inside per-window entries: bare spec when that spec is unique
 * among the enemies appearing in this match's exposures; `Spec (Name)` when two+
 * enemies share a spec. The kit header always carries `Spec (Name)`, so a spec-only
 * reference still resolves unambiguously against it.
 */
function buildEnemyRefMap(
  exposures: IHealerBurstExposure[],
  labelOfName?: (name: string) => string,
): Map<string, string> {
  const specByEnemyName = new Map<string, string>();
  for (const e of exposures) {
    for (const t of e.threats) {
      if (!specByEnemyName.has(t.enemyName))
        specByEnemyName.set(t.enemyName, t.enemySpec);
    }
  }

  const specCounts = new Map<string, number>();
  for (const spec of specByEnemyName.values()) {
    specCounts.set(spec, (specCounts.get(spec) ?? 0) + 1);
  }

  const refMap = new Map<string, string>();
  for (const [name, spec] of specByEnemyName) {
    refMap.set(
      name,
      formatExposureEnemyRef(
        spec,
        labelOfName ? labelOfName(name) : name,
        (specCounts.get(spec) ?? 0) > 1,
      ),
    );
  }
  return refMap;
}

/** One control of the `ENEMY CC KIT` line that LANDED on the kit's unit this
 * round (`landedControlsForKit`). */
export interface IKitLandedControl {
  /** the enemy PLAYER credited — the caster, or its summon's owner */
  enemyName: string;
  enemySpec: string;
  spellName: string;
  /** `DR_CATEGORY_MAP`'s family of the landed aura — the kit's one category
   * source; undefined for a control no DR family claims */
  category?: string;
  /** how many `[CC ON TEAM]` lines */
  count: number;
}

/**
 * Every control that landed on the kit's unit this round, per enemy player
 * and control, in order of first landing (FT R03, user ruling 2026-10-11,
 * option b — it reopens A17's "labels only"). ONE source with the timeline:
 * the unit's own `ccInstances` of the summaries the `[CC ON TEAM]` lines are
 * printed from, under the emitter's own test (`rendersCcOnTeamLine`), so a
 * count is a number of lines; the round is the summary's (a CC applied at or
 * after `roundEndMs` is not in it).
 *
 * The enemy credited is `buildEnemyCCHistory`'s: the source player, else its
 * summon's owner (`summonOwnerById`, ruling pets R1 = A). A control whose
 * source is neither — the unit's own CC reflected back, a source the round
 * cannot place — is on no enemy's list.
 */
export function landedControlsForKit(
  unitCCSummary: Pick<IPlayerCCTrinketSummary, "ccInstances">,
  enemies: readonly ICombatUnit[],
  allUnits?: Iterable<ICombatUnit>,
  /** the silences the unit's `[SILENCE]` lines print (fact11 D5, user ruling
   * 2026-10-16: a silence is a form of control): `silenceIntervalsInRound`,
   * plus the owner's `unloggedSilencesOnOwner`; epoch ms, the round's start
   * `startMs` */
  silences?: {
    startMs: number;
    landed: ReadonlyArray<{
      atMs: number;
      spellId: string;
      spellName: string;
      sourceId: string;
    }>;
  },
): IKitLandedControl[] {
  const out: IKitLandedControl[] = [];
  const units = allUnits ? [...allUnits] : undefined;
  const landed: Array<{
    atSeconds: number;
    spellId: string;
    spellName: string;
    sourceId: string;
  }> = [];
  for (const cc of unitCCSummary.ccInstances) {
    if (!rendersCcOnTeamLine(cc)) continue;
    // fact3 D37: a dispel-backlash silence is a [SILENCE] line, not a
    // control that landed (Unstable Affliction "landed 3×" in the kit)
    if (BACKLASH_AURA_CC_TYPE.get(cc.spellId) === "silence") continue;
    landed.push(cc);
  }
  for (const x of silences?.landed ?? [])
    landed.push({ ...x, atSeconds: (x.atMs - silences!.startMs) / 1000 });
  for (const cc of landed.sort((a, b) => a.atSeconds - b.atSeconds)) {
    const enemy =
      enemies.find((e) => e.id === cc.sourceId) ??
      summonOwnerById(units, cc.sourceId, enemies);
    if (!enemy) continue;
    const category = DR_CATEGORY_MAP[cc.spellId];
    const seen = out.find(
      (l) =>
        l.enemyName === enemy.name &&
        l.spellName === cc.spellName &&
        l.category === category,
    );
    if (seen) seen.count++;
    else
      out.push({
        enemyName: enemy.name,
        enemySpec: specToString(enemy.spec),
        spellName: cc.spellName,
        ...(category ? { category } : {}),
        count: 1,
      });
  }
  return out;
}

/** A kit entry's two marks. `(spec default, not seen)` (cc-dr F-KT1): the
 * spec's default, listed for an enemy seen landing no control on the team.
 * `(landed N×)` (FT R03): it landed on the kit's unit N times this round. */
const KIT_SPEC_DEFAULT_MARK = "(spec default, not seen)";
/** …and the same default the enemy did press, never landing it (#9) */
const kitPressedMark = (count: number) =>
  `(spec default, pressed ${count}×, never landed)`;
const kitAimedMark = (count: number, at: "you" | "them") =>
  `(aimed at ${at} ${count}×, never landed)`;
const kitLandedMark = (count: number) => `(landed ${count}×)`;
/** What the header says once the landed controls are on the line. */
const kitLandedClause = (who: "you" | "them") =>
  `, plus every control that landed on ${who} this round, marked \`landed N×\``;

/**
 * Once-per-match enemy CC kit header: the per-enemy union of (spell, DR category)
 * across ALL burst windows, both in-LoS and pillar-blocked. Stable order: enemies
 * by first appearance, spells by first appearance within each enemy.
 *
 * With `landed` (FT R03) the line is that list ∪ every control that landed
 * on the unit this round: an entry that landed carries `(landed N×)` — also
 * when it was a burst-window threat — and a control or an enemy the windows
 * never listed is appended, in order of first landing. The burst-window
 * entries themselves and the `(spec default, not seen)` mark are untouched —
 * the line prints when the union has an entry (T179: a threat, a landed or
 * an aimed control; before, only with a threat) — and so is every
 * other reader of the threat table — `[HEALER EXPOSURE]`'s `IN LoS:` list
 * states what could reach the healer at that window, not what an enemy has
 * landed.
 */
/**
 * Controls the enemy aimed at the kit's unit that the log writes as failing on
 * it (`CONTROL_FAILED_MISS_TYPES`, `missReportsControl` — the `[CC NOT LANDED]`
 * / `[CC AVOIDED?]` reading of the same row), per enemy player and control.
 * fact8 D42 (b71edaa9 r0): a hunter's Intimidation MISS and Freezing Trap
 * IMMUNE at the owner, and a Howl of Terror IMMUNE, on no entry of a list
 * headed "threats to you".
 * Counted per press (`missPressCount`): a row that is the twin of an
 * earlier press's first row (`isTwinMissRow`, the `[CC NOT LANDED]` reading — fact12 D30,
 * ee79ddb7 r0 0:45: one Intimidation logged IMMUNE under 474421 and 24394
 * read "aimed at them 2×") is that press.
 */
export function aimedControlsForKit(
  unit: Pick<ICombatUnit, "missesIn">,
  enemies: readonly ICombatUnit[],
  fromMs: number,
  toMs: number,
  allUnits?: Iterable<ICombatUnit>,
): IKitLandedControl[] {
  const out: IKitLandedControl[] = [];
  const units = allUnits ? [...allUnits] : undefined;
  const rows = new Map<IKitLandedControl, NonNullable<typeof unit.missesIn>>();
  for (const m of unit.missesIn ?? []) {
    if (!m.spellId || !CONTROL_FAILED_MISS_TYPES.has(m.missType)) continue;
    if (!missReportsControl(m.spellId)) continue;
    if (m.timestamp < fromMs || m.timestamp > toMs) continue;
    const enemy =
      enemies.find((e) => e.id === m.srcUnitId) ??
      summonOwnerById(units, m.srcUnitId, enemies);
    if (!enemy) continue;
    const spellName = getEnglishSpellName(m.spellId, m.spellName);
    const seen = out.find(
      (l) => l.enemyName === enemy.name && l.spellName === spellName,
    );
    if (seen) {
      rows.get(seen)!.push(m);
    } else {
      const category = DR_CATEGORY_MAP[m.spellId];
      const entry: IKitLandedControl = {
        enemyName: enemy.name,
        enemySpec: specToString(enemy.spec),
        spellName,
        ...(category ? { category } : {}),
        count: 1,
      };
      out.push(entry);
      rows.set(entry, [m]);
    }
  }
  for (const [entry, own] of rows) entry.count = missPressCount(own, fromMs);
  return out;
}

export function formatEnemyCCKitHeader(
  exposures: IHealerExposureList,
  /** cc-dr F-KT1 (ruling A17, cc-dr R3 = A): the healer's roster label when
   * the log owner is not the healer — the kit is threats to THAT healer at
   * enemy burst windows, not to the reader (33 DPS-owner rounds read "threats
   * to you") */
  healerLabel?: string,
  /** `landedControlsForKit` of that unit; absent = the burst-window list
   * alone, under the header that promises no more */
  landed?: readonly IKitLandedControl[],
  /** `aimedControlsForKit` of that unit */
  aimed?: readonly IKitLandedControl[],
): string[] {
  const enemyOrder: string[] = [];
  const kits = new Map<
    string,
    {
      spec: string;
      spells: Array<{
        spellName: string;
        category?: string;
        fromTemplate?: boolean;
        pressedCount?: number;
        landed?: number;
        aimed?: number;
      }>;
    }
  >();

  for (const e of exposures) {
    for (const t of e.threats) {
      let kit = kits.get(t.enemyName);
      if (!kit) {
        kit = { spec: t.enemySpec, spells: [] };
        kits.set(t.enemyName, kit);
        enemyOrder.push(t.enemyName);
      }
      if (
        !kit.spells.some(
          (s) => s.spellName === t.ccSpellName && s.category === t.ccCategory,
        )
      ) {
        kit.spells.push({
          spellName: t.ccSpellName,
          category: t.ccCategory,
          ...(t.fromTemplate ? { fromTemplate: true } : {}),
          ...(t.pressedCount ? { pressedCount: t.pressedCount } : {}),
        });
      }
    }
  }

  // T179 (GH #221 g1, #218 8.1): a line that promises "every control that
  // landed" no longer hangs on a burst-window threat — given the landed
  // list, a round with none still states what landed and what was aimed
  // (605: 295 contexts had [CC ON TEAM] lines on the healer and no kit).
  // Without the landed list the line is the burst-window list alone and
  // needs a threat, or a window whose threats were all covered (T128).
  if (enemyOrder.length === 0 && !exposures.coveredWindows && !landed)
    return [];

  for (const l of landed ?? []) {
    let kit = kits.get(l.enemyName);
    if (!kit) {
      kit = { spec: l.enemySpec, spells: [] };
      kits.set(l.enemyName, kit);
      enemyOrder.push(l.enemyName);
    }
    const entry = kit.spells.find(
      (s) => s.spellName === l.spellName && s.category === l.category,
    );
    if (entry) entry.landed = (entry.landed ?? 0) + l.count;
    else
      kit.spells.push({
        spellName: l.spellName,
        ...(l.category ? { category: l.category } : {}),
        landed: l.count,
      });
  }

  for (const a of aimed ?? []) {
    let kit = kits.get(a.enemyName);
    if (!kit) {
      kit = { spec: a.enemySpec, spells: [] };
      kits.set(a.enemyName, kit);
      enemyOrder.push(a.enemyName);
    }
    const entry = kit.spells.find((s) => s.spellName === a.spellName);
    if (entry) entry.aimed = a.count;
    else
      kit.spells.push({
        spellName: a.spellName,
        ...(a.category ? { category: a.category } : {}),
        aimed: a.count,
      });
  }

  // nothing to list — no threat, nothing landed, nothing aimed: no line
  if (enemyOrder.length === 0) return [];

  const aimedAt = healerLabel ? "them" : "you";
  const parts = enemyOrder.map((name) => {
    const kit = kits.get(name)!;
    // cc-dr F-KT1: a spec default the enemy was never seen landing says so;
    // FT R03: a control that landed on the unit says how many times
    const spellsStr = kit.spells
      .map(
        (s) =>
          `${s.spellName}${s.category ? ` [${s.category}]` : ""}${s.landed ? ` ${kitLandedMark(s.landed)}` : s.aimed ? ` ${kitAimedMark(s.aimed, aimedAt)}` : s.fromTemplate ? ` ${s.pressedCount ? kitPressedMark(s.pressedCount) : KIT_SPEC_DEFAULT_MARK}` : ""}`,
      )
      .join(", ");
    return `${kit.spec} (${name}): ${spellsStr}`;
  });

  const who = healerLabel
    ? `threats to your healer ${healerLabel} at enemy burst windows${landed ? kitLandedClause("them") : ""}`
    : `threats to you${landed ? kitLandedClause("you") : ""}`;
  return [`ENEMY CC KIT (${who}): ${parts.join("; ")}`];
}

/** An `ENEMY CC KIT` line read back (`parseEnemyCcKitLine`). */
export interface IParsedEnemyCcKit {
  /** the healer's roster label (`3(RDruid)`); null = the line is about the
   * log owner */
  healerLabel: string | null;
  /** the header promises the landed controls (`formatEnemyCCKitHeader` was
   * given them) */
  statesLanded: boolean;
  enemies: Array<{
    spec: string;
    name: string;
    entries: Array<{
      spellName: string;
      category?: string;
      /** 0 = no `(landed N×)` mark */
      landed: number;
      specDefault: boolean;
    }>;
  }>;
}

const KIT_LINE_RE =
  /^ENEMY CC KIT \(threats to (?:you|your healer (\S+) at enemy burst windows)(, plus every control that landed on (?:you|them) this round, marked `landed N×`)?\): (.+)$/;
const KIT_ENEMY_RE = /^(.+?) \((\S+)\): (.+)$/;
/** One entry and the separator after it: the name, its `[family]`, one mark.
 * Read entry by entry — the spec-default mark has a `, ` of its own, so the
 * list cannot be split on it. */
const KIT_ENTRY_RE =
  /(.+?)(?: \[([^\]]+)\])?(?: \((?:landed (\d+)×|aimed at (?:you|them) \d+×, never landed|(spec default, (?:not seen|pressed \d+×, never landed)))\))?(?:, |$)/y;

/** `formatEnemyCCKitHeader`'s line read back to its end — the gate's reader
 * (`checkEnemyCcKitLanded`). Null when the line is not in the generated
 * format. */
export function parseEnemyCcKitLine(line: string): IParsedEnemyCcKit | null {
  const m = KIT_LINE_RE.exec(line);
  if (!m) return null;
  const who = m[2] ? (m[1] ? "them" : "you") : undefined;
  if (who && m[2] !== kitLandedClause(who)) return null;
  const enemies: IParsedEnemyCcKit["enemies"] = [];
  for (const part of m[3]!.split("; ")) {
    const e = KIT_ENEMY_RE.exec(part);
    if (!e) return null;
    const entries: IParsedEnemyCcKit["enemies"][number]["entries"] = [];
    const list = e[3]!;
    KIT_ENTRY_RE.lastIndex = 0;
    while (KIT_ENTRY_RE.lastIndex < list.length) {
      const s = KIT_ENTRY_RE.exec(list);
      if (!s) return null;
      entries.push({
        spellName: s[1]!,
        ...(s[2] ? { category: s[2] } : {}),
        landed: s[3] ? Number(s[3]) : 0,
        specDefault: s[4] !== undefined,
      });
    }
    enemies.push({ spec: e[1]!, name: e[2]!, entries });
  }
  return {
    healerLabel: m[1] ?? null,
    statesLanded: who !== undefined,
    enemies,
  };
}

/** Compact single-line-per-window exposure entries (see module comment above). */
export function formatHealerExposureEntries(
  exposures: IHealerBurstExposure[],
  /** roster label for a player NAME (FT board item, user ruling
   * 2026-10-09: `pillar-blocks Hamisha-Misha-US` → `pillar-blocks
   * 4(RPaladin)`); absent = the name as it is */
  labelOfName?: (name: string) => string,
): IHealerExposureEntry[] {
  if (exposures.length === 0) return [];

  const refMap = buildEnemyRefMap(exposures, labelOfName);
  const refOf = (t: IHealerCCThreat) =>
    refMap.get(t.enemyName) ??
    formatExposureEnemyRef(
      t.enemySpec,
      labelOfName ? labelOfName(t.enemyName) : t.enemyName,
      true,
    );

  return exposures.map((e) => {
    // Make the subject explicit (2026-07-16 DPS baseline: in matches 021 and
    // 056 the responder read this trinket state as the owner's own trinket —
    // it is the healer's trinket and must say so)
    const trinketStr =
      e.trinketState === "available"
        ? "healer trinket ready"
        : e.trinketState === "passive"
          ? "healer trinket passive"
          : e.trinketState === "none"
            ? "healer has no PvP trinket"
            : e.trinketState === "untold"
              ? undefined
              : `healer trinket on CD${e.trinketAvailableAtSeconds !== null ? ` (back ${fmtTime(cdWholeSecond(e.trinketAvailableAtSeconds))})` : ""}`;

    const trinketUnavailable =
      e.trinketState === "on_cooldown" || e.trinketState === "none";
    const noTrinket = e.trinketState === "none";
    const fullDr = e.threats.some(
      (t) => !t.losBlocked && t.healerDRLevel === "Full",
    );
    const labelStr =
      e.exposureLabel === undefined
        ? // (the highest DR level is not told either)
          e.threatUntold === "Full"
          ? undefined
          : `exposure: ${fullDr ? "Full" : "50%"} DR`
        : e.exposureLabel === "Critical"
        ? noTrinket
          ? "exposure: Full DR, no trinket"
          : "exposure: Full DR, trinket on CD"
        : e.exposureLabel === "Exposed"
          ? trinketUnavailable
            ? noTrinket
              ? "exposure: 50% DR, no trinket"
              : "exposure: 50% DR, trinket on CD"
            : "exposure: Full DR, trinket ready"
          : e.exposureLabel === "Pressured"
            ? "exposure: 50% DR, trinket ready"
            : e.exposureLabel;

    // Actionable pillar hint: only on dangerous windows, only when a verified LoS-breaking
    // spot is within realistic repositioning distance (~30yd).
    const pillarStr =
      (e.exposureLabel === "Critical" ||
        e.exposureLabel === "Exposed" ||
        // (either way, whatever the trinket)
        (e.exposureLabel === undefined && fullDr)) &&
      e.losBreak &&
      e.losBreak.repositionYards <= 30
        ? // "that enemy only" (reliability round 2, 6fcb): a pillar that blocks
          // the Hunter was advised against the Rogue's melee Kidney Shot.
          // Kept outside the parenthesis — the G5 gate captures the name
          // inside it.
          ` — LoS break ~${e.losBreak.repositionYards}yd away (pillar-blocks ${labelOfName ? labelOfName(e.losBreak.blocksEnemyName) : e.losBreak.blocksEnemyName}) — that enemy only`
        : "";

    const exposed = e.threats.filter((t) => !t.losBlocked);
    const blocked = e.threats.filter((t) => t.losBlocked);

    // IN LoS threats grouped per enemy: "<ref>: <Spell> <DR>, <Spell> <DR>; <ref>: …".
    // Duration implication ("full/half duration") is defined once in the system-prompt DR legend —
    // repeating it on all ~9k corpus lines cost ~40 tok/match (2026-07-09 week-eval, tokens.md #2).
    const losOrder: string[] = [];
    const losSpells = new Map<string, string[]>();
    for (const t of exposed) {
      const ref = refOf(t);
      let spells = losSpells.get(ref);
      if (!spells) {
        spells = [];
        losSpells.set(ref, spells);
        losOrder.push(ref);
      }
      spells.push(
        `${t.ccSpellName} ${t.healerDRLevel === "Full" ? "Full DR" : "50% DR"}`,
      );
    }
    const losStr = losOrder
      .map((ref) => `${ref}: ${(losSpells.get(ref) ?? []).join(", ")}`)
      .join("; ");

    const blockedRefs = [...new Set(blocked.map(refOf))].join(", ");

    // labelBias fix (2026-07-15): judges across three independent batches
    // docked the old verdict phrasings ("trinket is the only answer",
    // "healer cannot answer CC") as pre-drawn conclusions. State the same
    // facts neutrally and let the coach draw the verdict.
    let verdict = "";
    if (e.exposureLabel === "Critical") {
      verdict = "healer has no trinket available while Full-DR CC is in LoS";
    } else if (
      e.exposureLabel === "Exposed" &&
      exposed.some((t) => t.healerDRLevel === "Full")
    ) {
      verdict = "Full-DR CC in LoS; healer trinket up";
    }

    // cc-dr F-EX1: the window opens while the healer is already in a CC —
    // say so (its DR counts in the levels below), and (ruling A′19) drop
    // the LoS-break advice to a healer who cannot move
    const alreadyStr = e.alreadyIn
      ? ` — healer already in ${e.alreadyIn.spellName} until ${fmtTime(e.alreadyIn.untilSeconds)} (the DR levels count it)`
      : "";
    let body = `${e.burstDangerLabel} burst${trinketStr === undefined ? "" : ` — ${trinketStr}`}${alreadyStr}${labelStr === undefined ? "" : ` — ${labelStr}`}${e.alreadyIn ? "" : pillarStr}`;
    if (losStr) body += ` | IN LoS: ${losStr}`;
    if (blockedRefs) body += ` | Pillar-blocked: ${blockedRefs}`;
    if (verdict) body += ` | → ${verdict}`;

    return { atSeconds: e.atSeconds, line: `${EXPOSURE_ENTRY_TAG}${body}` };
  });
}

// ─── Healer CC avoidance (#7) ──────────────────────────────────────────────

interface IAvoidanceSpell {
  spellId: string;
  name: string;
  cooldownSeconds: number;
}

/**
 * 每个奶专精一条,**必须全覆盖**(`test/healerAvoidance.test.ts` 断言,漏一个 CI 红)。
 *
 * 语义分两种,不能混:
 *  - 数组  = 已勘查,这些是它的规避手段(空数组 = 已勘查、确实没有)
 *  - `null` = **还没勘查**,不许被渲染成「没有规避手段」这种肯定句
 *
 * 2026-08-17(docs/coaching-grounding-audit.md §D2):此前这张表是
 * `Partial<Record<...>>`,恢复德根本不在里面,查不到走 `?? []`,于是恢复德每次
 * 吃控都被渲染成一句肯定的事实 `no avoidance tools available` ——
 * **一个关于本表覆盖率的事实,被说成了关于游戏的事实**。修法刻意不是替恢复德
 * 编一个技能填进去(那正是审计在批评的「发明」),而是把「没有」和「不知道」
 * 分开;恢复德留 `null` 待裁定人按 `data/mitigationVerdicts.ts` 的签字方式补。
 *
 * 这张表本身仍无出处、且语义偏松(黑曜鳞片是 30% 减伤不是规避手段),
 * 属于审计 §A 记录的未接地项,补齐 `null` 之外的接地是另一件事。
 */
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
// 2026-08-21 S2 corpus scan (10,682 matches): removed Diffuse Magic 122783 — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21); 8177 → 204336 (live Grounding Totem)
export const HEALER_AVOIDANCE_SPELLS: Record<
  CombatUnitSpec,
  IAvoidanceSpell[] | null
> = {
  [CombatUnitSpec.Shaman_Restoration]: [
    { spellId: "204336", name: "Grounding Totem", cooldownSeconds: 25 }, // 2026-08-21: was 8177 (no DB2 name)
  ],
  [CombatUnitSpec.Priest_Holy]: [
    { spellId: "586", name: "Fade", cooldownSeconds: 30 },
  ],
  [CombatUnitSpec.Priest_Discipline]: [
    { spellId: "586", name: "Fade", cooldownSeconds: 30 },
  ],
  [CombatUnitSpec.Paladin_Holy]: [
    { spellId: "642", name: "Divine Shield", cooldownSeconds: 300 },
  ],
  // Empty since 2026-08-21: Diffuse Magic 122783 (the only entry) is gone in 12.x.
  [CombatUnitSpec.Monk_Mistweaver]: [] as IAvoidanceSpell[],
  [CombatUnitSpec.Evoker_Preservation]: [
    { spellId: "363916", name: "Obsidian Scales", cooldownSeconds: 60 },
  ],
  // 还没勘查 —— 不是「恢复德没有规避手段」,是没人裁定过它有哪些。
  // 补的时候照签字纪律走,别凭印象填。
  [CombatUnitSpec.Druid_Restoration]: null,
} as Record<CombatUnitSpec, IAvoidanceSpell[] | null>;

/** 已勘查返回数组(可能为空);**未勘查返回 null,调用方必须据此闭嘴**。 */
export function healerAvoidanceSpells(
  spec: CombatUnitSpec,
): IAvoidanceSpell[] | null {
  return HEALER_AVOIDANCE_SPELLS[spec] ?? null;
}

export interface IHealerAvoidanceTool {
  spellId: string;
  spellName: string;
  idleForSeconds: number;
}

export interface IHealerCCReceived {
  atSeconds: number;
  ccSpellName: string;
  ccCategory: string;
  durationSeconds: number;
  teammateLowHp: boolean;
  avoidanceToolsAvailable: IHealerAvoidanceTool[];
  /**
   * 这个专精的规避手段**有没有被勘查过**。false 时 `avoidanceToolsAvailable`
   * 为空只代表「不知道」,渲染层必须据此不说「没有规避手段」。
   */
  avoidanceSurveyed: boolean;
}

/** Presses of an avoidance tool at or before `atSeconds` (match seconds,
 * sorted). Truncated at the query instant: until 2026-09-26 this took the
 * match-wide LAST cast, so one later press made every earlier CC read "tool on
 * cooldown" (the deathOutcome lastCastSeconds bug of 2026-07-31, again). */
function avoidanceCastSeconds(
  unit: ICombatUnit,
  spellId: string,
  matchStartMs: number,
  atSeconds: number,
): number[] {
  return unit.spellCastEvents
    .filter(
      (e) =>
        e.spellId === spellId &&
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
    .map((e) => (e.logLine.timestamp - matchStartMs) / 1000)
    .filter((t) => t <= atSeconds)
    .sort((a, b) => a - b);
}

/**
 * fact3 D44 (2026-10-21): controls a talent triggers off another button —
 * the control is ready only when that button is. Terror of the Skies 372245:
 * DB2 puts it on the talent 371032 (aura 4, trigger 372245), whose tooltip
 * ties it to Deep Breath. 605 capture (every 30th new-season file): of 1,014
 * 372245 landings, 534 followed a 433874 Deep Breath press and 290 a 357210
 * one, 8 a 403631 Breath of Eons, all within 3.6 s (median 1.1 s); 178 had no
 * press row of either at all. [HEALER EXPOSURE] listed it as an in-LoS
 * threat 45 s into Deep Breath's 120 s (8888b780 r3 1:03).
 */
export const TALENT_TRIGGERED_CONTROL_BUTTONS: Readonly<
  Record<string, readonly string[]>
> = {
  "372245": ["433874", "357210", "403631"], // Terror of the Skies ← Deep Breath / Breath of Eons
  // fact9 D22 (6f7c0839 r0 0:49 / 1:11): Absolute Zero 377048 is the stun
  // the talent 377047 puts on Frostwyrm's Fury — DB2 has no trigger link
  // (377047: effect 6, aura 108, misc 11, −50; 377048: aura 12), the
  // tooltip ties it to the breath. Round-9 audit's 30 raw logs: 40 of 40
  // landings within 2 s after a 279302 press; holders' Frostwyrm's Fury
  // recasts ≥ 91.7 s apart (the −50 is not a cooldown change). Listed IN LoS
  // 21 s and 43 s into the 90 s cooldown.
  "377048": ["279302"], // Absolute Zero ← Frostwyrm's Fury
};
/** T487 (codex 85-tk-L2-T487-1 #4): a press logged under a talent's variant
 * id is a press of the button it overrides — Breath of Eons under
 * Maneuverability logs 442204 (`canonicalSpellId` → 403631, the shared alias
 * source). 1215: 14 Augmentation 442204 presses (T487-2). */
function buttonAliasOf(
  unit: ICombatUnit,
  spellId: string,
  atMs: number,
  buttons: readonly string[],
): boolean {
  const at = logInstantOf(unit, atMs);
  const canon = canonicalSpellId(spellId, at);
  return buttons.some((b) => canonicalSpellId(b, at) === canon);
}

/** A landing within this of a press (or of an earlier landing) is that
 * press's: 3.6 s measured max, one flight stunning several units. Read for
 * every control: a landing with no press beside it is a press the log lost
 * (fact7 D63: Intimidation's stun at 0:08 with no cast row, listed IN LoS 4 s
 * and 22 s into its 40 s cooldown). */
const TRIGGERED_CONTROL_LANDING_S = 5;

/** Match seconds of the APPLIED rows of `auraId`, or a same-named harmful
 * aura, from `enemy` or a summon of theirs on `units`. */
function auraLandingsFrom(
  enemy: ICombatUnit,
  auraId: string,
  units: Iterable<ICombatUnit>,
  matchStartMs: number,
): number[] {
  const list = [...units];
  const sources = new Set([
    enemy.id,
    ...list.filter((u) => u.ownerId === enemy.id).map((u) => u.id),
  ]);
  const name = getEnglishSpellName(auraId, "");
  return list
    .flatMap((u) => u.auraEvents ?? [])
    .filter(
      (a) =>
        (a.spellId === auraId ||
          (name !== "" &&
            !!a.spellId &&
            a.auraType === "DEBUFF" &&
            getEnglishSpellName(a.spellId, "") === name)) &&
        sources.has(a.srcUnitId) &&
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED,
    )
    .map((a) => (a.logLine.timestamp - matchStartMs) / 1000)
    .sort((a, b) => a - b);
}

/** The button behind a control: the casts this enemy pressed that are it, and
 * the id whose cooldown it runs on (none: the control has no cooldown). */
function controlButtonOf(
  enemy: ICombatUnit,
  ccSpellId: string,
): { castIds: ReadonlySet<string>; cooldownId: string | undefined } {
  // the casts this enemy pressed that ARE this control's button: its own
  // id, a cast whose effect it is by DB2 name (Ring of Frost 113724 →
  // 82691, which lands on under 90 % of its casts, so the own-effect share
  // test cannot be asked here), or a same-named variant (Hex 51514 and
  // 269352 are one button — 26-4 1:47 listed a Hex pressed 2 s earlier)
  const ccName = getEnglishSpellName(ccSpellId, "");
  const castIds = new Set(
    (enemy.spellCastEvents ?? [])
      .filter((e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
      .map((e) => e.spellId)
      .filter(
        (id): id is string =>
          !!id &&
          (id === ccSpellId ||
            effectAuraViaName(id, ccSpellId) ||
            (ccName !== "" && getEnglishSpellName(id, "") === ccName)),
      ),
  );
  // fact3 D44: a control a talent triggers off another button (Terror of
  // the Skies off Deep Breath) — that button's presses, and the control's
  // own landings from this enemy where no press row is logged
  const buttons = TALENT_TRIGGERED_CONTROL_BUTTONS[ccSpellId] ?? [];
  for (const e of enemy.spellCastEvents ?? [])
    if (
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      e.spellId &&
      (buttons.includes(e.spellId) ||
        buttonAliasOf(enemy, e.spellId, e.logLine.timestamp, buttons))
    )
      castIds.add(e.spellId);
  // the button's cooldown: a pressed id's first, else the control's own —
  // the first that has one (Maim's stun aura 203123 has a row with no
  // cooldown; its button 22570 carries the 30 s), else a cast whose effect
  // the aura is (no press row of it at all in the round)
  const cooldownId = [
    ...castIds,
    ...buttons,
    ccSpellId,
    ...castsOfEffectAura(ccSpellId),
  ].find((id) => (unitCooldownOf(enemy, id)?.cooldownSeconds ?? 0) > 0);
  return { castIds, cooldownId };
}

/**
 * fact2 (2026-10-20): whether the enemy's control `ccSpellId` (the landed
 * aura id, or the spec template's) is certainly on cooldown at the window's
 * opening instant — the threat list named Mighty Bash 4 s after a press with
 * a 60 s cooldown, and Sigil of Misery 33 s into its 120 s. The press is the
 * enemy's own SPELL_CAST_SUCCESS of that id or of a cast whose effect the
 * aura is by the cast's own DB2 name (`effectAuraViaName`: Sigil of Misery
 * 207684 → 207685, Ring of Frost 113724 → 82691);
 * the cooldown and charges are the enemy's talent-resolved ones
 * (`unitCooldownOf`) and the charge timeline is the shared one
 * (`inHandSince`). A press from the opening on still counts as a threat (it
 * is the control being thrown); one earlier in that second is spent (fact7
 * D23: Paralysis 0.9 s before Volley); without talents the base
 * cooldown could overstate the wait, so nothing is dropped then. A summon's
 * control pressed by the summon is never on the owner's cast list → kept.
 */
export function enemyCcOnCooldownAt(
  enemy: ICombatUnit,
  ccSpellId: string,
  matchStartMs: number,
  /** the window's opening instant, seconds since the match began */
  atSeconds: number,
  /** the units the control can have landed on */
  landingUnits: Iterable<ICombatUnit>,
  /** the cooldown ledger has the button in hand (`placingPressReadyAt`,
   * T356): its press rows are read there, with their cooldown reductions;
   * only landings no press row explains still count here */
  castsReadByLedger = false,
  say: Say = STANDING,
): boolean {
  const today = controlCoolingByPresses(
    enemy,
    ccSpellId,
    matchStartMs,
    atSeconds,
    landingUnits,
    castsReadByLedger,
  );
  const { cooldownId } = controlButtonOf(enemy, ccSpellId);
  // (without a cooldown there is nothing to ask)
  if (cooldownId === undefined) return today;
  return !say.ready(
    pressReadiness(
      !today,
      enemy,
      cooldownId,
      matchStartMs + atSeconds * 1000,
    ),
  );
}

/** The same by the presses and landings the log shows. */
function controlCoolingByPresses(
  enemy: ICombatUnit,
  ccSpellId: string,
  matchStartMs: number,
  atSeconds: number,
  landingUnits: Iterable<ICombatUnit>,
  castsReadByLedger: boolean,
): boolean {
  const { castIds, cooldownId: cdId } = controlButtonOf(enemy, ccSpellId);
  const castPresses = [...castIds].flatMap((id) =>
    avoidanceCastSeconds(enemy, id, matchStartMs, atSeconds),
  );
  // a ground control lands over its area's life, not at its press (fact7 r6,
  // codex 01-1; 605 raw logs: 122 Ring of Frost and 116 Freezing Trap landings
  // past the 5 s, up to 10.0 s and 46.6 s after a press): the walker-in is
  // that press, and did not restart the cooldown
  const pressLandingS = Math.max(
    TRIGGERED_CONTROL_LANDING_S,
    ...[...castIds].map((id) => AOE_CC_LANDING_WINDOW_S[id]?.toS ?? 0),
  );
  const landingPresses: number[] = [];
  for (const t of auraLandingsFrom(
    enemy,
    ccSpellId,
    landingUnits,
    matchStartMs,
  ))
    if (
      !castPresses.some((p) => t >= p && t - p <= pressLandingS) &&
      !landingPresses.some(
        (p) => t >= p && t - p <= TRIGGERED_CONTROL_LANDING_S,
      )
    )
      landingPresses.push(t);
  const presses = [...(castsReadByLedger ? [] : castPresses), ...landingPresses]
    .filter((t) => t < atSeconds)
    .sort((a, b) => a - b);
  if (presses.length === 0) return false;
  const cd = cdId === undefined ? undefined : unitCooldownOf(enemy, cdId);
  if (!cd || !cd.talentsKnown || !(cd.cooldownSeconds > 0)) return false;
  // a cooldown the game shortens on the fly (Holy Words by Smite) is
  // certainly down only until its measured recast floor — the reading the
  // [RES] rows' `a–b s` range gives (`earliestCooldownSecondsFor`)
  const certainS =
    earliestCooldownSecondsFor(
      cdId!,
      enemy.spec,
      cd.cooldownSeconds,
      cd.unhastedCooldownSeconds,
    ) ?? cd.cooldownSeconds;
  return inHandSince(presses, certainS, cd.charges, atSeconds) === null;
}

/** Since when a tool has had a charge in hand at `atSeconds` (0 = since the
 * start), or null when it has none — read off the shared charge timeline
 * (`chargeAvailabilityTransitions`). */
function inHandSince(
  casts: readonly number[],
  cooldownSeconds: number,
  cap: number,
  atSeconds: number,
): number | null {
  const last = chargeAvailabilityTransitions(
    casts,
    cooldownSeconds,
    cap,
    atSeconds,
  ).pop();
  if (!last) return 0;
  return last.available ? last.atSeconds : null;
}

function anyTeammateLowHp(
  friends: ICombatUnit[],
  atSeconds: number,
  matchStartMs: number,
): boolean {
  const windowMs = 2_000;
  const targetMs = atSeconds * 1000;
  const startMs = targetMs - windowMs;
  const endMs = targetMs + windowMs;

  for (const unit of friends) {
    const actions = getSortedAdvancedActions(unit);
    const timeOf = (row: (typeof actions)[number]) =>
      row.logLine.timestamp - matchStartMs;
    let firstIdx = firstSampleAfter(actions, startMs, timeOf);
    // Include all rows of the first millisecond, just as the window does.
    while (firstIdx > 0 && timeOf(actions[firstIdx - 1]!) === startMs)
      firstIdx--;

    for (let i = firstIdx; i < actions.length; i++) {
      const action = actions[i];
      const t = timeOf(action);
      if (t > endMs) break;

      if (action.advancedActorMaxHp > 0) {
        const hpPct = action.advancedActorCurrentHp / action.advancedActorMaxHp;
        if (hpPct < 0.75) return true;
      }
    }
  }
  return false;
}

export function buildHealerCCReceivedEvents(
  combat: Pick<AtomicArenaCombat, "startTime">,
  healer: ICombatUnit,
  friends: ICombatUnit[],
  ccSummary: Pick<IPlayerCCTrinketSummary, "ccInstances">,
): IHealerCCReceived[] {
  const matchStartMs = combat.startTime;
  const surveyed = healerAvoidanceSpells(healer.spec);
  const avoidanceSpells = surveyed ?? [];
  const result: IHealerCCReceived[] = [];

  for (const cc of ccSummary.ccInstances) {
    const teammateLowHp = anyTeammateLowHp(friends, cc.atSeconds, matchStartMs);
    if (!teammateLowHp) continue;

    const avoidanceToolsAvailable: IHealerAvoidanceTool[] = [];
    for (const spell of avoidanceSpells) {
      // The healer's talent-resolved cooldown and charges (`unitCooldownOf`):
      // the hand numbers missed Improved Fade rank 2 (20 s) and Obsidian
      // Bulwark's second charge, and Grounding Totem's 25 already held Totemic
      // Surge (DB2 30) — talent impact audit 2026-09-26. The table value is
      // only the fallback for a spell DB2 has no row for.
      const own = unitCooldownOf(healer, spell.spellId);
      const availableSince = inHandSince(
        avoidanceCastSeconds(healer, spell.spellId, matchStartMs, cc.atSeconds),
        own?.cooldownSeconds ?? spell.cooldownSeconds,
        own?.charges ?? 1,
        cc.atSeconds,
      );
      if (availableSince === null) continue;
      const idleDuration = cc.atSeconds - availableSince;
      if (idleDuration < 1.5) continue;
      avoidanceToolsAvailable.push({
        spellId: spell.spellId,
        spellName: spell.name,
        idleForSeconds: idleDuration,
      });
    }

    result.push({
      atSeconds: cc.atSeconds,
      ccSpellName: cc.spellName,
      ccCategory: cc.drInfo?.category ?? "Unknown",
      durationSeconds: cc.durationSeconds,
      teammateLowHp,
      avoidanceToolsAvailable,
      avoidanceSurveyed: surveyed !== null,
    });
  }

  return result;
}

export function formatHealerCCReceivedForContext(
  events: IHealerCCReceived[],
): string {
  if (events.length === 0) return "";
  const lines: string[] = ["HEALER CC RECEIVED"];
  for (const ev of events) {
    const t = fmtTime(ev.atSeconds);
    if (ev.avoidanceToolsAvailable.length > 0) {
      const tools = ev.avoidanceToolsAvailable
        .map(
          (a) =>
            `${a.spellName} available ${Math.round(a.idleForSeconds)}s prior`,
        )
        .join(", ");
      lines.push(
        `  [${t}] ${ev.ccSpellName} (${ev.durationSeconds}s) — ${tools}`,
      );
    } else if (ev.avoidanceSurveyed) {
      lines.push(
        `  [${t}] ${ev.ccSpellName} (${ev.durationSeconds}s) — no avoidance tools available`,
      );
    } else {
      // 这个专精还没被勘查过 —— 说「没有规避手段」会把本表的覆盖缺口
      // 说成游戏事实(§D2)。只陈述吃到的控制,不对手段下断言。
      lines.push(`  [${t}] ${ev.ccSpellName} (${ev.durationSeconds}s)`);
    }
  }
  return lines.join("\n");
}

// ─── Orchestrator (#4: pressure / exposure lanes) ─────────────────────────

export interface IHealerExposurePre {
  alignedBurstWindows: readonly IAlignedBurstWindow[];
  ccTrinketSummaries: IPlayerCCTrinketSummary[];
  healerUnit: ICombatUnit | undefined;
  /** The team sets the caller already resolved (#4 final review, Important #2):
   *  the pre branch uses exactly these two and no longer the friends/enemies
   *  this function derives itself — the self-derived sets only serve the no-pre
   *  path. In the old code the caller's `enemies` reached
   *  analyzeHealerExposureAtBurst literally, and that equivalence must hold. */
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
}

/** Single source for orchestrating healer exposure (#4): buildMatchContext
 * passes precomputed pieces (zero duplicate computation); when the renderer
 * passes none, they are derived here (all derivation goes through the shared
 * predicates analyzePlayerCCAndTrinket / reconstructEnemyCDTimeline). Both paths
 * converge on the same analyzeHealerExposureAtBurst call — the lanes and the
 * prompt must never fork. */
export function computeHealerExposureEvents(
  combat: AtomicArenaCombat,
  pre?: IHealerExposurePre,
): IHealerExposureList {
  const units = Object.values(combat.units ?? {}) as ICombatUnit[];
  const players = units.filter((u) => (u as { info?: unknown }).info);
  // The pre branch uses the caller's pieces exclusively, not the friends/enemies
  // derived here — the self-derived sets only serve the no-pre path (see the
  // comment on IHealerExposurePre).
  const friends = pre
    ? pre.friends
    : players.filter((u) => u.reaction === CombatUnitReaction.Friendly);
  const enemies = pre
    ? pre.enemies
    : players.filter((u) => u.reaction !== CombatUnitReaction.Friendly);
  if (friends.length === 0 || enemies.length === 0) return [];

  const healerUnit =
    pre !== undefined
      ? pre.healerUnit
      : friends.find((p) => isHealerSpec(p.spec));
  if (!healerUnit) return [];

  let alignedBurstWindows: readonly IAlignedBurstWindow[];
  let ccTrinketSummaries: IPlayerCCTrinketSummary[];
  if (pre) {
    ({ alignedBurstWindows, ccTrinketSummaries } = pre);
  } else {
    // Owner resolution mirrors renderer/buildAnalysisInput: playerId first,
    // falling back to the healer
    const owner =
      friends.find(
        (u) => u.id === (combat as { playerId?: string }).playerId,
      ) ?? healerUnit;
    const enemyIds = new Set(enemies.map((u) => u.id));
    const enemyPets = units.filter(
      (u) =>
        (u as { ownerId?: string }).ownerId &&
        enemyIds.has((u as { ownerId?: string }).ownerId!),
    );
    ccTrinketSummaries = friends.map((p) =>
      analyzePlayerCCAndTrinket(p, enemies, combat, enemyPets),
    );
    alignedBurstWindows = reconstructEnemyCDTimeline(
      enemies,
      combat,
      owner,
      friends,
    ).alignedBurstWindows;
  }

  const healerCCSummary = ccTrinketSummaries.find(
    (s) => s.playerName === healerUnit.name,
  );
  if (!healerCCSummary) return [];

  // Graceful absence of coordinates comes from getUnitPositionAtTime returning
  // null → continue, NOT from swallowing exceptions here (#4 final review,
  // Important #1): a try/catch would only catch real bugs and turn failures on
  // the prompt path from loud into silent. The renderer side already has a
  // backstop catch around pressureLanes.ts — graceful degradation belongs there
  // and must not be reimplemented, worse, inside this single-source
  // orchestrator.
  return analyzeHealerExposureAtBurst(
    alignedBurstWindows,
    enemies,
    healerUnit,
    healerCCSummary,
    ccTrinketSummaries,
    combat.startInfo?.zoneId ?? "",
    combat.startTime,
    units,
    combat,
  );
}
