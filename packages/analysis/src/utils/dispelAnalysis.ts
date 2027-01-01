import { CombatUnitSpec, ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { AccusedButton } from "../analysis/types";
import {
  dispelVerdictOf,
  type DispelWorth,
  type HealerCell,
} from "../data/dispelVerdicts";
import { CHANNEL_PROXY_IDS, DRINK_AURA_IDS } from "../data/occupancyAuras";
import { OFF_GCD_SPELL_IDS } from "../data/offGcdGenerated";
import {
  PURGE_REMOVALS_PER_TARGET,
  PURGE_TOOL_NAMES,
} from "../data/purgeRemovalsGenerated";
import { racialName } from "../data/racialAbilities";
import { ROOT_SPELL_IDS } from "../data/rootSpells";
import {
  ARCANE_TORRENT_NAME,
  SHATTERING_THROW_CAST_ID,
  SHATTERING_THROW_CAST_S,
  SHATTERING_THROW_REMOVES,
  SHIV_REMOVES,
  SHIV_SPELL_ID,
} from "../data/scopedPurges";
import { SELF_REMOVAL_BY_TYPE } from "../data/selfRemovals";
import { SPELL_CATEGORIES as spellsData } from "../data/spellCategories";
import { officialDispelType } from "../data/spellDispelType";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "../data/spellEffectData";
import spellIdListsData from "../data/spellIdLists";
import {
  auraBreaksBeforeRemoved,
  buildAuraIntervals,
  dropAuraRebroadcasts,
  type IAuraInterval,
  officialDurationS,
  supersededAuraBreaks,
} from "./auraIntervals";
import { ALLY_DISPEL_MATCH_TOLERANCE_S } from "./auraRebroadcast";
import {
  buildCannotCastIntervals,
  cannotCastIntervalsForSpells,
  petCastersOf,
} from "./cannotCastIntervals";
import {
  CHANNEL_AURA_LAG_MS,
  channelSpans,
  EMPOWER_PRESS_MATCH_MS,
  empowerSpans,
  tickEndedChannelSpans,
} from "./castCommitSpans";
import { ccLandingStateAtMs } from "./ccBreakAnalysis";
import { ccFullDurationForApplication } from "./ccDuration";
import {
  ccLengthIsDrEvidence,
  TARGET_BOUND_MOBILITY_IDS,
} from "./ccTrinketAnalysis";
import { charmedThrough } from "./charmedPlayer";
import {
  mixFingerprintString,
  roundFingerprint,
  roundValue,
  unitTokens,
} from "./combatMemo";
import {
  applyCdTalentModifiers,
  canonicalSpellId,
  cdWholeSecond,
  chargeStateAt,
  getPressureThreshold,
  isHealerSpec,
  isMeleeSpec,
  isPassiveProcCast,
  playerTalentIdSets,
  PVP_TALENT_REPLACES,
  specToString,
  unreleasedHoldMs,
} from "./cooldowns";
import {
  buildCcCategoryHistory,
  ccRecastBetween,
  ccRecastSplitsResend,
  DR_CATEGORY_MAP,
  drDurationFactor,
  drLevelAtLanding,
  getDRCategory,
  matchPendingCcKey,
  PATCH_121_GOLIVE_EPOCH_MS,
  reAppliedIsSameApplication,
} from "./drAnalysis";
import {
  GRIMOIRE_IMP_LORD_COOLDOWN_S,
  GRIMOIRE_IMP_LORD_ID,
  holdsGrimoireImpLord,
  impLordCleanseAt,
  isImpLordGuid,
  WARLOCK_SINGE_MAGIC_COOLDOWN_S,
  WARLOCK_SINGE_MAGIC_ID,
} from "./grimoireImpLord";
import {
  isRedistributedDamageRow,
  sumAbsorbedPressure,
  sumLandedPressure,
} from "./incomingPressure";
import { type LogInstant, logInstantOf, logIsFrom } from "./logEra";
import {
  distanceBetween,
  getUnitPositionAtTime,
  getUnitRawPositionAtTime,
  hasLineOfSight,
} from "./losAnalysis";
import { DISPEL_MAX_RANGE_YARDS, LOS_SWEEP_GAP_MS } from "./positionSampling";
import { fmtTime } from "./renderGrid";
import { buildRosterSides } from "./rosterSide";
import { roundEndMs } from "./roundEnd";
import { spellRangeForCaster, spellReachForCaster } from "./spellRange";
import {   backAtMs,
  dropsUnknown,
  MAYBE,
  pressReadiness,
  PROVEN,
  type ReturnDate,
  type Say,
  type StackAsk,
  stackOn,
  STANDING,
toldOf,
} from "./stackReadiness";
import { hasOffensivePurgeTalent } from "./talentBehaviors";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellIds,
  getSpecFreeOrEntrySpellIds,
  getSpecTalentTreeSpellIds,
  isLoadoutFullyResolved,
  talentsOf,
} from "./talents";
import { threatActiveAt } from "./threatAssessment";
import { firstDeathMs } from "./unitDeath";
import {
  warlockCleansePetSpans,
  warlockCleansePetUnitAt,
  warlockCleansePetUnits,
  warlockPurgePetSpans,
  warlockRanCleansePet,
  warlockRanPurgePet,
} from "./warlockPet";

export type DispelPriority = "Critical" | "High" | "Medium" | "Low";
import {
  buildCastMatchIndex,
  dispelAsPressed,
  dispelCameWithOwnCast,
  dispelIsDelayedRepeat,
  type DispelKind,
  dispelRodeOwnPress,
  isRiderDispel,
} from "./dispelKind";

type SpellEntry = { type: string; priority?: boolean };
const SPELLS = spellsData as Record<string, SpellEntry>;
const BIG_DEFENSIVE_IDS = new Set<string>(
  spellIdListsData.bigDefensiveSpellIds as string[],
);
const EXTERNAL_DEFENSIVE_IDS = new Set<string>(
  spellIdListsData.externalDefensiveSpellIds as string[],
);

// Reaction floors: a dispellable debuff must sit on a friendly (cleanse) / a
// purgeable buff on an enemy (purge) for at least this long before "you
// missed it" is a fair claim. GH #34 batch 4 (2026-08-28), 300 matches /
// 1,127 rounds, apply→removed lifetimes of ids that are officially dispellable
// AND corpus-observed dispelled: DEBUFFS on friendlies (n=108,615) [0,1) 8,321
// · [1,2) 9,233 · [2,3) 8,525 · [3,5) 16,890 · [5,8) 18,176 · [8,12) 15,936 ·
// [12,20) 18,027 · ≥ 20 13,505 (p50 6.3 s) → ≥ 2 s 83.8 % · **≥ 3 s 76.0 %** ·
// ≥ 5 s 60.4 %. BUFFS on enemies (n=141,840) [0,1) 54,183 · [1,2) 9,250 ·
// [2,3) 10,340 · [3,5) 23,499 · [5,8) 12,714 · [8,12) 10,838 · [12,20) 11,241
// · ≥ 20 9,771 (p50 3.0 s) → ≥ 2 s 55.3 % · **≥ 3 s 48.0 %** · ≥ 5 s 31.4 %.
// The sub-second spike on the buff side (38 %) is procs/short auras the
// threshold is exactly meant to exclude; the debuff side has no break at 3 s.
// Both editorial (a human reaction-time bar), measured, not official.
export const MISSED_CLEANSE_THRESHOLD_S = 3;
const MISSED_PURGE_THRESHOLD_S = 3;
// Pairs a dispel with the backlash aura it caused (±4 s). Log-latency window
// of the same kind as timelineHelpers' buff-expiry tolerances; not measured
// in GH #34 batch 4 (2026-08-28) — noted, editorial.
const PENALTY_WINDOW_MS = 4000;

// Seconds after CC application to measure incoming damage for post-CC pressure weighting
export const POST_CC_PRESSURE_WINDOW_S = 5;

// Spells that silence + damage the dispeller when removed.
// VT dispel-damage was removed in Legion; Flame Shock has no dispel penalty.
//
// 2026-08-18 (GH #23) — this table was ENTIRELY STALE for Unstable Affliction,
// the "curated list completeness" failure in its purest form: every id it
// carried was dead, and every id the corpus actually shows was missing.
// Measured over 300 matches / 1178 rounds:
//
//   id       applied to allies   dispelled   was listed
//   316099           0               0          yes      ← TWW leftover (row deleted 2026-08-21)
//   342938           0               0          yes      ← TWW leftover (row deleted 2026-08-21)
//   1259790       1153             519          NO       ← the live one
//
// The old comment said "confirmed present in BigDebuffs data for TWW" — and
// TWW is the previous expansion. The mechanic itself is alive and unchanged in
// 12.1 ("dealing Shadow damage to the dispeller and silences them for 4 sec"),
// so the exemption was silently doing nothing.
//
// 2026-08-21: the dead TWW rows 316099/342938 were DELETED on corpus evidence —
// S2 scan over 10,682 matches / 3.3M raw lines: 0 occurrences of either id
// (eval-private/reports/s2-health-2026-08-21). Only the live 1259790 remains.
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const DISPEL_PENALTY_SPELLS = new Map<string, string>([
  ["1259790", "Silences & damages the dispeller (Unstable Affliction)"],
  [
    "34914",
    "Horrifies the dispeller for 3 s (Vampiric Touch → Sin and Punishment)",
  ],
]);

// The backlash table (dispelled debuff → aura on the dispeller) lives in
// data/backlashCc.ts so ccTrinketAnalysis and the timeline read the same rows
// (GH #103); re-exported here for existing importers.
import { BACKLASH_CC_SPELL_IDS } from "../data/backlashCc";
export { BACKLASH_CC_SPELL_IDS };

/** Same landing evidence for the immediate receipt and the longer outcome window. */
export function dispelBacklashAuraId(
  source: Pick<ICombatUnit, "auraEvents"> | undefined,
  removedSpellId: string,
  atMs: number,
  windowMs: number,
): string | undefined {
  const want = BACKLASH_CC_SPELL_IDS.get(removedSpellId)?.backlashSpellId;
  if (!want || !source) return undefined;
  const landed = (source.auraEvents ?? []).some(
    (aura) =>
      aura.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      aura.spellId === want &&
      aura.timestamp >= atMs &&
      aura.timestamp <= atMs + windowMs,
  );
  return landed ? want : undefined;
}


// 12.1 Stellar Protection (1297521): baseline Balance passive (level 42) —
// dispelling the druid's Moonfire/Sunfire re-applies Stellar Flare to the
// cleansed ally, and dispelling Stellar Flare detonates it (damage + knock-up).
// Corpus proof (3v3-rall-any-102, 25 matches, 2026-08-13): 46/63
// Moonfire/Sunfire dispels re-applied Stellar Flare 202347 within 2s (the
// misses are non-Balance druid casters); the one observed Stellar Flare dispel
// detonated 202347 damage on the cleansed ally in the same 0.01s. All 565
// Stellar Flare occurrences in that corpus are id 202347 — the 1223418/1223420
// DB2 variants never appear in logs.
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const STELLAR_PROTECTION_PENALIZED_SPELLS = new Map<string, string>([
  ["164812", "Re-applies Stellar Flare on dispel (Stellar Protection)"], // Moonfire
  ["164815", "Re-applies Stellar Flare on dispel (Stellar Protection)"], // Sunfire
  ["202347", "Detonates on dispel — damage + knock-up (Stellar Protection)"], // Stellar Flare
]);

/**
 * Single dispel-penalty predicate for both the missed-cleanse exemption and
 * the actual-dispel annotation. The Stellar Protection tier is gated twice,
 * and both gates are predicates rather than data holes: era (the passive
 * shipped at 12.1 go-live — the 12.0 library must keep flagging these
 * debuffs) and caster spec (only Balance has the passive; Feral/Guardian/
 * Resto Moonfire stays freely dispellable).
 */
function getDispelPenalty(
  removedSpellId: string,
  casterMayBeBalanceDruid: boolean,
  epochMs: number,
): string | undefined {
  const base = DISPEL_PENALTY_SPELLS.get(removedSpellId);
  if (base !== undefined) return base;
  if (
    !casterMayBeBalanceDruid ||
    !logIsFrom(epochMs, PATCH_121_GOLIVE_EPOCH_MS)
  )
    return undefined;
  return STELLAR_PROTECTION_PENALIZED_SPELLS.get(removedSpellId);
}

/**
 * The dispel types a spell removes for `spec` — every `CLEANSE_SPELLS_BY_TYPE`
 * row that lists it (Purify Spirit: Magic and Curse; Cleanse: Magic, Poison
 * and Disease). One cast removes all of them.
 */
export function dispelTypesRemovedBy(
  spellId: string,
  spec: CombatUnitSpec,
): Set<DispelType> {
  const out = new Set<DispelType>();
  if (spec === CombatUnitSpec.Warlock_Demonology &&
      (spellId === GRIMOIRE_IMP_LORD_ID || spellId === WARLOCK_SINGE_MAGIC_ID))
    out.add("Magic");
  for (const [t, bySpec] of Object.entries(CLEANSE_SPELLS_BY_TYPE))
    if (bySpec[spec]?.includes(spellId)) out.add(t as DispelType);
  return out;
}

/**
 * F-C13: the backlash debuffs (the one penalty predicate, `getDispelPenalty`)
 * enemies had on `target` at any instant of [fromMs, toMs] whose dispel type
 * is in `dispelTypes` — a defensive dispel removes every debuff of every type
 * its spell removes, so these go with the CC when it is pressed while they
 * are up. WO3 #13 (2026-10-14): was the apply instant only, and the CC's own
 * type only (a Purify Spirit on a Magic CC also takes a Curse backlash).
 * @internal exported for tests
 */
export function coPresentBacklash(
  target: ICombatUnit,
  dispelTypes: ReadonlySet<string>,
  fromMs: number,
  toMs: number,
  enemyPlayerById: ReadonlyMap<string, ICombatUnit>,
): string[] {
  const up = new Map<string, { name: string; src: string }>();
  const seen = new Map<string, { name: string; src: string }>();
  for (const a of target.auraEvents ?? []) {
    if (a.logLine.timestamp > toMs) continue;
    if (!a.spellId) continue;
    const key = `${a.spellId}|${a.srcUnitId}`;
    const ev = a.logLine.event;
    if (
      ev === LogEvent.SPELL_AURA_APPLIED ||
      ev === LogEvent.SPELL_AURA_REFRESH ||
      ev === LogEvent.SPELL_AURA_APPLIED_DOSE
    ) {
      up.set(key, { name: a.spellName, src: a.srcUnitId });
      if (a.logLine.timestamp >= fromMs)
        seen.set(key, { name: a.spellName, src: a.srcUnitId });
    } else if (ev === LogEvent.SPELL_AURA_REMOVED) {
      // up into the window and removed inside it → it was up
      if (a.logLine.timestamp > fromMs && up.has(key))
        seen.set(key, up.get(key)!);
      up.delete(key);
    }
  }
  for (const [key, a] of up) seen.set(key, a);
  const names: string[] = [];
  for (const [key, a] of seen) {
    const id = key.split("|")[0]!;
    const caster = enemyPlayerById.get(a.src);
    if (!caster) continue;
    const t = getDispelType(id);
    if (!t || !dispelTypes.has(t)) continue;
    const isBalance = caster.spec === CombatUnitSpec.Druid_Balance;
    if (!getDispelPenalty(id, isBalance, fromMs)) continue;
    const name = getEnglishSpellName(id, a.name);
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

const teamHasBalanceDruid = (team: readonly ICombatUnit[]): boolean =>
  team.some((u) => u.spec === CombatUnitSpec.Druid_Balance);

/** What a cleanse press costs when the table above has no entry. */
export const DEFAULT_CLEANSE_CD_S = 8;

/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const DISPEL_COOLDOWNS_BY_SPELL = new Map<string, number>([
  ["374251", 60], // Cauterizing Flame (Preservation Evoker)
  // T631 (ruling R185): DB2 SpellCooldowns as `spellEffectData` holds them
  ["32375", 120], // Mass Dispel (talent rows in talentModifiers.json apply)
  ["89808", 15], // Singe Magic (the Imp's own cast)
  [WARLOCK_SINGE_MAGIC_ID, WARLOCK_SINGE_MAGIC_COOLDOWN_S],
  [GRIMOIRE_IMP_LORD_ID, GRIMOIRE_IMP_LORD_COOLDOWN_S],
  ["205604", 60], // Reverse Magic (pipeline T679, ruling R242; DB2 60 s)
  ["475", effectiveCooldownSeconds("475") ?? DEFAULT_CLEANSE_CD_S], // Remove Curse (Mage)
  ["2782", effectiveCooldownSeconds("2782") ?? DEFAULT_CLEANSE_CD_S], // Remove Corruption (Druid)
]);

/**
 * Removals whose cooldown runs from the PRESS, whatever it removed
 * (pipeline T631, ruling R185) — unlike a single-target cleanse, which
 * costs its cooldown only when it removes something, so the dispel events
 * are its whole history. Mass Dispel pressed on an enemy's Ice Block, or a
 * Singe Magic that found nothing, writes no friendly dispel row and is
 * still gone for its cooldown. Keyed by the removal's table id
 * (`CLEANSE_SPELLS_BY_TYPE`) → the cast ids its presses are logged under.
 */
export const CAST_PRICED_REMOVAL_PRESS_IDS: Readonly<
  Record<string, readonly string[]>
> = {
  "32375": ["32375"],
  "89808": ["89808", "119905", WARLOCK_SINGE_MAGIC_ID],
  [WARLOCK_SINGE_MAGIC_ID]: [WARLOCK_SINGE_MAGIC_ID],
  [GRIMOIRE_IMP_LORD_ID]: [GRIMOIRE_IMP_LORD_ID],
  // Reverse Magic (T679, R242): an area around the Demon Hunter, gone for
  // its cooldown whatever it found
  "205604": ["205604"],
};
const CAST_PRICED_REMOVAL_IDS: ReadonlySet<string> = new Set(
  Object.entries(CAST_PRICED_REMOVAL_PRESS_IDS).flatMap(([id, press]) => [
    id,
    ...press,
  ]),
);

/**
 * Is the dispeller's cast-priced removal `removalId` on cooldown at `atMs`:
 * a SPELL_CAST_SUCCESS of one of its press ids — the dispeller's own, or
 * one of its pets' (the Imp presses Singe Magic itself) — inside the
 * removal's cooldown (`cleanseRecoveryOf`, the dispeller's talents) before
 * `atMs`.
 */
export function castPricedRemovalOnCooldown(
  dispeller: ICombatUnit,
  removalId: string,
  atMs: number,
  units: Iterable<ICombatUnit>,
  say?: Say,
): boolean {
  return (
    castPricedRemovalBackAtMs(
      dispeller,
      removalId,
      atMs,
      units,
      undefined,
      say,
    ) > atMs
  );
}

/**
 * When the dispeller's cast-priced removal `removalId` is back, read at
 * `atMs`: its latest press before `atMs` plus its cooldown — `-Infinity`
 * with no press, or for a removal that is not cast-priced. Past `atMs` =
 * on cooldown then (`castPricedRemovalOnCooldown`).
 */
export function castPricedRemovalBackAtMs(
  dispeller: ICombatUnit,
  removalId: string,
  atMs: number,
  units: Iterable<ICombatUnit>,
  ask?: StackAsk,
  /** what an unknown counts as (`stackReadiness.ts`) */
  say: Say = STANDING,
  date?: ReturnDate,
): number {
  const pressIds = CAST_PRICED_REMOVAL_PRESS_IDS[removalId];
  if (!pressIds) return -Infinity;
  const { cooldownSeconds } = cleanseRecoveryOf(
    removalId,
    new Set((dispeller.info?.pvpTalents ?? []).map(String)),
    dispeller.spec,
    playerTalentIdSets(dispeller),
  );
  const rows = [
    ...(dispeller.spellCastEvents ?? []),
    ...(dispeller.petSpellCastEvents ?? []),
    ...[...units]
      .filter((u) => u.ownerId === dispeller.id)
      .flatMap((u) => u.spellCastEvents ?? []),
  ];
  let back = -Infinity;
  for (const c of rows)
    if (
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!c.spellId &&
      pressIds.includes(c.spellId) &&
      !isImpLordGuid(c.srcUnitId) &&
      !(removalId === SINGE_MAGIC_ID &&
        dispeller.spec === CombatUnitSpec.Warlock_Demonology &&
        c.spellId === WARLOCK_SINGE_MAGIC_ID) &&
      c.logLine.timestamp < atMs
    )
      back = Math.max(back, c.logLine.timestamp + cooldownSeconds * 1000);
  return backAtMs(back, dispeller, removalId, atMs, ask, say, date);
}

/** Is `id` a removal priced from its press (`CAST_PRICED_REMOVAL_PRESS_IDS`)? */
export const isCastPricedRemoval = (id: string): boolean =>
  CAST_PRICED_REMOVAL_IDS.has(id);

/**
 * Singe Magic as the warlock's own button: with Grimoire of Sacrifice the
 * Imp is gone and Command Demon casts 132411 from the warlock. The log
 * shows it only by that cast, so a warlock is read as holding it when one
 * is logged (codex 85-tk-L13-T631-1 #2: 30b08cd7, a sacrificed Imp's Singe
 * Magic took Strangulate off a teammate and the warlock read as unable to
 * cleanse Magic — no `Pet-` unit to find).
 */
export const SACRIFICED_SINGE_MAGIC_ID = WARLOCK_SINGE_MAGIC_ID;
export function warlockHoldsSacrificedCleanse(
  unit: Pick<ICombatUnit, "spec" | "spellCastEvents">,
): boolean {
  return (
    WARLOCK_SPECS.has(unit.spec) &&
    unit.spec !== CombatUnitSpec.Warlock_Demonology &&
    (unit.spellCastEvents ?? []).some(
      (c) =>
        c.spellId === SACRIFICED_SINGE_MAGIC_ID &&
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
  );
}

/** Do the Imp's spans (`warlockCleansePetSpans`; undefined = no pet logged,
 * nothing to cut by) leave the reaction floor inside [fromMs, toMs]? */
function cleansePetSpansCover(
  spans: ReturnType<typeof warlockCleansePetSpans>,
  matchStartMs: number,
  fromMs: number,
  toMs: number,
): boolean {
  if (spans === undefined) return true;
  const fromS = (fromMs - matchStartMs) / 1000;
  const toS = (toMs - matchStartMs) / 1000;
  return spans.some(
    (sp) =>
      Math.min(toS, sp.toSeconds) - Math.max(fromS, sp.fromSeconds) >=
      MISSED_CLEANSE_THRESHOLD_S,
  );
}

/**
 * The removals `unit` holds for `dispelType` that are in hand over a
 * window — `expectedRemovalSpellIdsFor` less what the window itself rules out
 * for THIS unit (codex 85-tk-L13-T631-1 #1 / #5): a cast-priced removal
 * (Singe Magic) returning too late to act, and the Imp's Singe Magic when the Imp is not the pet out for the
 * reaction floor of the window. A returning removal must leave the same
 * reaction floor for the owner and team. The window's team-level doors
 * ask whether ANYONE could act; a line that names one unit's button asks
 * this.
 */
export function removalIdsInHandOver(
  unit: ICombatUnit,
  dispelType: DispelType,
  targetCharmed: boolean | undefined,
  win: {
    matchStartMs: number;
    fromMs: number;
    toMs: number;
    roundEndMs?: number;
    targetName?: string;
    spentOrdinary?: ICleanseWindowRef["spentOrdinary"];
  },
  units: readonly ICombatUnit[],
  /** what an unknown counts as (`stackReadiness.ts`) */
  say: Say = STANDING,
): readonly string[] {
  // The ordinary cleanse is not read here by the ledger; the action stack is
  // asked for it too.
  const held = expectedRemovalSpellIdsFor(unit, dispelType, !!targetCharmed).filter(
    (id) =>
      isCastPricedRemoval(id) ||
      DISPEL_COOLDOWNS_BY_SPELL.get(id) === 0 ||
      say.ready(pressReadiness(true, unit, id, win.fromMs)),
  );
  if (targetCharmed) return held.filter(id => hasCleanseReactionTime(
    purgeButtonBackAtMs(unit, id, win.fromMs, win.matchStartMs), win.toMs,
  ));
  const impGone =
    dispelType === "Magic" &&
    WARLOCK_SPECS.has(unit.spec) &&
    !warlockHoldsSacrificedCleanse(unit) &&
    units.length > 0 &&
    !cleansePetSpansCover(
      warlockCleansePetSpans(unit, units, win.matchStartMs, win.roundEndMs),
      win.matchStartMs,
      win.fromMs,
      win.toMs,
    );
  const ready = held.filter(
    (id) =>
      !win.spentOrdinary?.some((r) => r.unitId === unit.id && r.spellId === id) &&
      !(impGone && id === SINGE_MAGIC_ID) &&
      !(id === SINGE_MAGIC_ID && unit.spec === CombatUnitSpec.Warlock_Demonology &&
        !canDefensiveCleanse(unit, dispelType)) &&
      hasCleanseReactionTime(castPricedRemovalBackAtMs(unit, id, win.fromMs, units, undefined, say), win.toMs),
  );
  const grimoire = dispelType === "Magic" && win.targetName !== undefined
    ? impLordCleanseAt(unit, win.targetName, win.fromMs, win.fromMs + MISSED_CLEANSE_THRESHOLD_S * 1000, units)
    : undefined;
  return grimoire === undefined ? ready : [...ready, grimoire];
}

/** The slice of a missed-cleanse window the at-the-moment reading needs. */
export interface ICleanseWindowRef {
  /** Eligible buttons for coaching. Late rows keep only the earliest tied starts. */
  actionableRemovals?: readonly { unitId: string; spellId: string; fromMs: number }[];
  /** Ordinary buttons returning too late to allow the reaction floor. */
  spentOrdinary?: readonly { unitId: string; spellId: string }[];
  dispelType: DispelType;
  targetCharmed?: boolean;
  targetName: string;
  timeSeconds: number;
  durationSeconds: number;
  /** R242: the Reverse Magic holders this window's own reading found able
   * to use it (`reverseMagicIsTheRemoval`); absent = none */
  reverseMagicReadyIds?: readonly string[];
}

/** The round a missed-cleanse window sits in: its clock, its units and its
 * end. Without the clock or the units the reading is the round-wide one. */
export interface ICleanseRoundRef {
  matchStartMs?: number;
  units?: readonly ICombatUnit[];
  roundEndAtMs?: number;
}

/** Use the round sweep when available. Older summaries only support the
 * in-hand reading, or the unit's kit if the clock or roster is absent. */
export function removalIdsInHandForWindow(
  unit: ICombatUnit,
  w: ICleanseWindowRef,
  round: ICleanseRoundRef,
  say?: Say,
): readonly string[] {
  if (w.actionableRemovals)
    return w.actionableRemovals
      .filter((c) => c.unitId === unit.id &&
        (say ?? STANDING).ready(pressReadiness(true, unit, c.spellId, c.fromMs)))
      .map((c) => c.spellId);
  const ids = expectedRemovalSpellIdsFor(unit, w.dispelType, w.targetCharmed);
  if (round.matchStartMs === undefined || !round.units) return ids;
  return removalIdsInHandOver(
    unit,
    w.dispelType,
    w.targetCharmed,
    {
      matchStartMs: round.matchStartMs,
      fromMs: round.matchStartMs + w.timeSeconds * 1000,
      targetName: w.targetName,
      spentOrdinary: w.spentOrdinary,
      toMs: round.matchStartMs + (w.timeSeconds + w.durationSeconds) * 1000,
      ...(round.roundEndAtMs !== undefined
        ? { roundEndMs: round.roundEndAtMs }
        : {}),
    },
    round.units,
    say,
  );
}

/** The menu, owner timeline and key seconds share the same continuous
 * opportunities. Only older summaries fall back to capability and cooldowns. */
export function canRemoveAtWindow(
  unit: ICombatUnit,
  w: ICleanseWindowRef,
  round: ICleanseRoundRef,
  /** what an unknown counts as (`stackReadiness.ts`) */
  say?: Say,
): boolean {
  if (w.actionableRemovals)
    return removalIdsInHandForWindow(unit, w, round, say).length > 0;
  if (unit.spec === CombatUnitSpec.Warlock_Demonology &&
      !w.targetCharmed && w.dispelType === "Magic" &&
      round.matchStartMs !== undefined && round.units)
    return removalIdsInHandForWindow(unit, w, round, say).length > 0;
  return (
    canRemoveFrom(
      unit,
      w.dispelType,
      w.targetCharmed,
      w.targetName,
      round.units,
      round.roundEndAtMs,
    ) &&
    (removalSpellIdsFor(unit, w.dispelType, w.targetCharmed).length === 0 ||
      removalIdsInHandForWindow(unit, w, round, say).length > 0) &&
    // R242 (T679): Reverse Magic only where the window found it usable —
    // the holder free to cast and the target in its radius
    (!reverseMagicIsTheRemoval(unit, w.dispelType, w.targetCharmed) ||
      (w.reverseMagicReadyIds ?? []).includes(unit.id))
  );
}

/** The Imp's Singe Magic, as `CLEANSE_SPELLS_BY_TYPE` lists it. */
export const SINGE_MAGIC_ID = "89808";

/**
 * The unit a dispeller's cleanse of `dispelType` leaves from at `atMs`: the
 * Imp for a warlock's Singe Magic — the Imp out then (alive, the latest
 * first seen by `atMs`; codex 85-tk-L13-T631-1 #11: the first Imp GUID of
 * the round read a dead Imp's last position after a second one was
 * summoned) — else the dispeller. One reading for the reach door and its
 * gate (scan5/singles14b).
 */
export function cleanseReachUnitAt(
  dispeller: ICombatUnit,
  dispelType: DispelType,
  units: readonly ICombatUnit[],
  atMs: number,
): ICombatUnit {
  if (
    dispelType !== "Magic" ||
    !WARLOCK_SPECS.has(dispeller.spec) ||
    warlockHoldsSacrificedCleanse(dispeller)
  )
    return dispeller;
  return warlockCleansePetUnitAt(dispeller, units, atMs) ?? dispeller;
}

/**
 * How far a dispeller's cleanse of `dispelType` reaches at `atMs`: the
 * longest range of the expected removals in hand then (a cast-priced one
 * inside its cooldown is left out while another remains; Mass Dispel's wider
 * reach is never lent, `RESERVED_REMOVAL_IDS`). `DISPEL_MAX_RANGE_YARDS` when the table knows none. One
 * reading for the reach door and its gate (scan5/singles14b).
 */
export function cleanseReachYardsAt(
  dispeller: ICombatUnit,
  dispelType: DispelType,
  atMs: number,
  units: readonly ICombatUnit[],
): number {
  const held = expectedRemovalSpellIdsFor(dispeller, dispelType);
  const ready = held.filter(
    (id) => !castPricedRemovalOnCooldown(dispeller, id, atMs, units),
  );
  let best: number | null = null;
  for (const id of ready.length ? ready : held) {
    // Reverse Magic is an area around the Demon Hunter: its radius (no range)
    const r = id === REVERSE_MAGIC_SPELL_ID
      ? spellReachForCaster(dispeller, id)
      : spellRangeForCaster(dispeller, id);
    if (r !== null && (best === null || r > best)) best = r;
  }
  return best ?? DISPEL_MAX_RANGE_YARDS;
}

/** Which caster and range each ready Magic removal contributes to a reach check. */
export function cleanseReachSourcesAt(
  unit: ICombatUnit,
  target: ICombatUnit,
  type: DispelType,
  units: readonly ICombatUnit[],
  fromMs: number,
  toMs: number,
): Array<{ caster: ICombatUnit; yards: number }> {
  const special = type === "Magic"
    ? impLordCleanseAt(unit, target.name, fromMs, Math.min(toMs, fromMs + MISSED_CLEANSE_THRESHOLD_S * 1000), units)
    : undefined;
  const normal = holdsExpectedCleanse(unit, type) &&
    (special === undefined || !castPricedRemovalOnCooldown(unit, SINGE_MAGIC_ID, fromMs, units));
  const sources = normal ? [{
    caster: cleanseReachUnitAt(unit, type, units, fromMs),
    yards: cleanseReachYardsAt(unit, type, fromMs, units),
  }] : [];
  if (special !== undefined) sources.push({
    caster: unit,
    yards: special === GRIMOIRE_IMP_LORD_ID ? 0 : (spellRangeForCaster(unit, special) ?? 30),
  });
  return sources;
}

/**
 * How long the caster's cleanse is actually gone for, and how many presses
 * they had in hand — the single predicate behind the missed-cleanse
 * feasibility gate ("was their cleanse even up?").
 *
 * The PvP-talent layer is NOT a hand table here: it goes through the same
 * generated DB2 modifiers the cooldown ledger uses (`applyCdTalentModifiers`
 * -> `talentModifiers.json`), which since 2026-09-11 includes the PvP talent
 * pool. That table carries exactly the two cases this gate used to get wrong:
 *   - `4987 Cleanse <- 199330 Cleanse the Weak, reduce_cd -4` — a NEGATIVE
 *     reduction, i.e. +4s. Measured on 250 S2 archive logs, round-segmented:
 *     177 consecutive Cleanse pairs, 23 (13%) closer together than 12s, which
 *     is why this must stay talent-gated rather than applied flat (the talent
 *     itself is picked by ~11–20% of Holy Paladins).
 *   - `527 Purify <- 196439 Purification, extra_charge 1`. Same logs: 813
 *     consecutive Purify pairs, **155 (19%) closer than the single-charge
 *     8s**, 39 of them inside one second — that is the second charge. Calling
 *     the priest locked out while a charge was in hand SUPPRESSES real
 *     missed-cleanse findings.
 *
 * Class / hero talent rows need the dispeller's talent tree (`casterTalents`,
 * `playerTalentIdSets`): Interwoven Threads −10 % on Naturalize / Expunge /
 * Cauterizing Flame was dropped while only PvP talents were passed (talent
 * impact audit 2026-09-26). Omitted → PvP + spec rows only, as before. The
 * ids live in the generated table, not here — naming them again locally is
 * how the two copies drift.
 */
export function cleanseRecoveryOf(
  dispelSpellId: string,
  casterPvpTalentIds?: ReadonlySet<string>,
  /** the dispeller's spec — owns spec-passive rows (GH #106) */
  casterSpecId?: string,
  casterTalents?: {
    talentedSpellIds: Set<string> | null;
    talentRanks: ReadonlyMap<string, number> | null;
    /** when the match was played, for a dated talent row (codex
     * 85-tk-L13-T631-1 #9: Improved Mass Dispel read 60 s here and 45 s
     * through the ledger); `playerTalentIdSets` carries it */
    logEpochMs?: LogInstant;
  },
): { cooldownSeconds: number; charges: number } {
  const base =
    DISPEL_COOLDOWNS_BY_SPELL.get(dispelSpellId) ?? DEFAULT_CLEANSE_CD_S;
  if (
    base === 0 ||
    (!casterPvpTalentIds?.size &&
      !casterSpecId &&
      !casterTalents?.talentedSpellIds)
  )
    return { cooldownSeconds: base, charges: 1 };
  return applyCdTalentModifiers(
    dispelSpellId,
    base,
    1,
    casterTalents?.talentedSpellIds ?? null,
    new Set(casterPvpTalentIds ?? []),
    {
      specId: casterSpecId,
      talentRanks: casterTalents?.talentRanks ?? null,
      ...(casterTalents?.logEpochMs !== undefined
        ? { logEpochMs: casterTalents.logEpochMs }
        : {}),
    },
  );
}

// Static spec → dispel-type maps. These represent specs whose cleanse ability is treated as
// baseline (virtually always present in arena). A few cleanses are technically talent-gated
// in the class/spec tree but are skipped so universally that treating them as static avoids
// noise without meaningful accuracy loss:
//   - Paladin Cleanse Toxins (Poison/Disease): class tree node, skipped only by very niche builds
//   - Druid Remove Corruption (Poison/Curse): class tree node, universal in arena
//   - Resto Druid Nature's Cure / Resto Shaman Purify Spirit: spec tree, always taken in arena
// Shadow Priest Purify Disease is the only talent-gated cleanse handled dynamically
// (via canDefensiveCleanse) because it is a meaningful variance in typical Shadow builds.
const MAGIC_REMOVERS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Paladin_Holy,
  CombatUnitSpec.Priest_Discipline,
  CombatUnitSpec.Priest_Holy,
  CombatUnitSpec.Druid_Restoration, // Nature's Cure — spec tree, always talented in arena
  CombatUnitSpec.Shaman_Restoration, // Purify Spirit — spec tree, always talented in arena
  CombatUnitSpec.Monk_Mistweaver, // Detox (also removes Poison/Disease)
  CombatUnitSpec.Evoker_Preservation, // Naturalize
]);

// Poison: all Paladins (Cleanse Toxins), all Druids (Remove Corruption), all Monks (Detox)
const POISON_REMOVERS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Paladin_Holy,
  CombatUnitSpec.Paladin_Protection,
  CombatUnitSpec.Paladin_Retribution,
  CombatUnitSpec.Druid_Balance,
  CombatUnitSpec.Druid_Feral,
  CombatUnitSpec.Druid_Guardian,
  CombatUnitSpec.Druid_Restoration,
  CombatUnitSpec.Monk_Mistweaver,
  CombatUnitSpec.Monk_Windwalker,
  CombatUnitSpec.Monk_Brewmaster,
  CombatUnitSpec.Evoker_Preservation, // Naturalize / Expunge / Cauterizing Flame
  CombatUnitSpec.Evoker_Devastation, // Expunge / Cauterizing Flame
  CombatUnitSpec.Evoker_Augmentation, // Expunge / Cauterizing Flame
]);

// Curse: all Druids (Remove Corruption), all Mages (Remove Curse), Resto Shaman (Purify Spirit)
const CURSE_REMOVERS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Druid_Balance,
  CombatUnitSpec.Druid_Feral,
  CombatUnitSpec.Druid_Guardian,
  CombatUnitSpec.Druid_Restoration,
  CombatUnitSpec.Mage_Arcane,
  CombatUnitSpec.Mage_Fire,
  CombatUnitSpec.Mage_Frost,
  CombatUnitSpec.Shaman_Restoration,
  CombatUnitSpec.Evoker_Preservation, // Cauterizing Flame
  CombatUnitSpec.Evoker_Devastation, // Cauterizing Flame
  CombatUnitSpec.Evoker_Augmentation, // Cauterizing Flame
]);

// Disease: all Paladins (Cleanse Toxins), Holy/Disc Priest (Purify), all Monks (Detox)
// Shadow Priest (Purify Disease) is talent-gated and handled in canDefensiveCleanse, not here.
const DISEASE_REMOVERS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Paladin_Holy,
  CombatUnitSpec.Paladin_Protection,
  CombatUnitSpec.Paladin_Retribution,
  CombatUnitSpec.Priest_Discipline,
  CombatUnitSpec.Priest_Holy,
  CombatUnitSpec.Monk_Mistweaver,
  CombatUnitSpec.Monk_Windwalker,
  CombatUnitSpec.Monk_Brewmaster,
  CombatUnitSpec.Evoker_Preservation, // Cauterizing Flame
  CombatUnitSpec.Evoker_Devastation, // Cauterizing Flame
  CombatUnitSpec.Evoker_Augmentation, // Cauterizing Flame
]);

// Bleed: Evokers
const BLEED_REMOVERS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Evoker_Preservation, // Cauterizing Flame
  CombatUnitSpec.Evoker_Devastation, // Cauterizing Flame
  CombatUnitSpec.Evoker_Augmentation, // Cauterizing Flame
]);

// Specs capable of removing Magic buffs from enemies (offensive dispel / spellsteal / devour)
const OFFENSIVE_PURGERS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Priest_Discipline, // Dispel Magic (offensive target)
  CombatUnitSpec.Priest_Holy, // Dispel Magic (offensive target)
  CombatUnitSpec.Priest_Shadow, // Dispel Magic (offensive target)
  CombatUnitSpec.Shaman_Restoration, // Purge
  CombatUnitSpec.Shaman_Elemental, // Purge
  CombatUnitSpec.Shaman_Enhancement, // Purge
  CombatUnitSpec.Mage_Arcane, // Spellsteal
  CombatUnitSpec.Mage_Fire, // Spellsteal
  CombatUnitSpec.Mage_Frost, // Spellsteal
  CombatUnitSpec.DemonHunter_Havoc, // Consume Magic
  CombatUnitSpec.DemonHunter_Vengeance, // Consume Magic
  // Triage 2026-09-29 missed-cleanse F-P5: the Devourer DH (Consume Magic
  // 278326) and every Hunter spec (Tranquilizing Shot 19801) purge in the log
  // (8c5b6ec5, f94a7604, 1b930c17) and read "CANNOT offensive purge". Both
  // are talent-gated like DH (`PURGE_TALENT_GATE`).
  CombatUnitSpec.DemonHunter_Devourer, // Consume Magic
  CombatUnitSpec.Hunter_BeastMastery, // Tranquilizing Shot
  CombatUnitSpec.Hunter_Marksmanship, // Tranquilizing Shot
  CombatUnitSpec.Hunter_Survival, // Tranquilizing Shot
  CombatUnitSpec.Warlock_Affliction, // Devour Magic (Felhunter)
  CombatUnitSpec.Warlock_Demonology, // Devour Magic (Felhunter)
  CombatUnitSpec.Warlock_Destruction, // Devour Magic (Felhunter)
]);

/**
 * GH #83 (user ruling 2026-09-23, "戒律牧46码必须修 看天赋修 … 其他射程距离的
 * 也修"): the spell each spec removes each debuff type with, so the reach
 * gate of a missed-cleanse / missed-purge blame is THAT spell's range for
 * THIS dispeller (`spellRangeForCaster`: official DB2 range + the range
 * talents they hold) instead of one 40 yd for everybody. Official ranges:
 * Purify 40 (46 with Phantom Reach), Nature's Cure / Remove Corruption 40
 * (45 with Astral Influence), Naturalize 30, Expunge and Cauterizing Flame 25
 * (30 with Arcane Reach), Dispel Magic and Purge 30. The flat 40 blamed a
 * Preservation Evoker 26–40 yd away for a cleanse it could not reach, and a
 * purger 30–40 yd away for a purge. Every id observed in the corpus
 * (checked 2026-09-23); registered in `data/curatedIdRegistry.ts`. A spec
 * not listed keeps DISPEL_MAX_RANGE_YARDS — the Felhunter's Devour Magic in
 * particular, whose range runs from the pet, not the warlock.
 */
export const CLEANSE_SPELLS_BY_TYPE: Readonly<
  Record<DispelType, Readonly<Partial<Record<string, readonly string[]>>>>
> = {
  Magic: {
    [CombatUnitSpec.Paladin_Holy]: ["4987"], // Cleanse
    // Purify; Mass Dispel 32375 where talented (T631) — what the button
    // removes. No late / missed judgment expects it (`RESERVED_REMOVAL_IDS`)
    [CombatUnitSpec.Priest_Discipline]: ["527", "32375"],
    [CombatUnitSpec.Priest_Holy]: ["527", "32375"],
    [CombatUnitSpec.Priest_Shadow]: ["32375"],
    // the Imp's Singe Magic (T631, ruling R185: a pet's dispel counts)
    [CombatUnitSpec.Warlock_Affliction]: ["89808"],
    [CombatUnitSpec.Warlock_Demonology]: ["89808"],
    [CombatUnitSpec.Warlock_Destruction]: ["89808"],
    [CombatUnitSpec.Druid_Restoration]: ["88423"], // Nature's Cure
    [CombatUnitSpec.Shaman_Restoration]: ["77130"], // Purify Spirit
    [CombatUnitSpec.Monk_Mistweaver]: ["115450"], // Detox
    [CombatUnitSpec.Evoker_Preservation]: ["360823"], // Naturalize
    // Reverse Magic, a PvP talent (T679, ruling R242, 2026-12-16), where
    // held: `holdsReverseMagic`
    [CombatUnitSpec.DemonHunter_Havoc]: ["205604"],
    [CombatUnitSpec.DemonHunter_Vengeance]: ["205604"],
    [CombatUnitSpec.DemonHunter_Devourer]: ["205604"],
  },
  Poison: {
    [CombatUnitSpec.Paladin_Holy]: ["4987"],
    [CombatUnitSpec.Paladin_Protection]: ["213644"], // Cleanse Toxins
    [CombatUnitSpec.Paladin_Retribution]: ["213644"],
    [CombatUnitSpec.Druid_Restoration]: ["88423"],
    [CombatUnitSpec.Druid_Balance]: ["2782"], // Remove Corruption
    [CombatUnitSpec.Druid_Feral]: ["2782"],
    [CombatUnitSpec.Druid_Guardian]: ["2782"],
    [CombatUnitSpec.Monk_Mistweaver]: ["115450"],
    [CombatUnitSpec.Monk_Windwalker]: ["218164"], // Detox
    [CombatUnitSpec.Monk_Brewmaster]: ["218164"],
    // Naturalize / Expunge / Cauterizing Flame
    [CombatUnitSpec.Evoker_Preservation]: ["360823", "365585", "374251"],
    [CombatUnitSpec.Evoker_Devastation]: ["365585", "374251"],
    [CombatUnitSpec.Evoker_Augmentation]: ["365585", "374251"],
  },
  Curse: {
    [CombatUnitSpec.Druid_Restoration]: ["88423"],
    [CombatUnitSpec.Druid_Balance]: ["2782"],
    [CombatUnitSpec.Druid_Feral]: ["2782"],
    [CombatUnitSpec.Druid_Guardian]: ["2782"],
    [CombatUnitSpec.Mage_Arcane]: ["475"], // Remove Curse
    [CombatUnitSpec.Mage_Fire]: ["475"],
    [CombatUnitSpec.Mage_Frost]: ["475"],
    [CombatUnitSpec.Shaman_Restoration]: ["77130"],
    [CombatUnitSpec.Evoker_Preservation]: ["374251"], // Cauterizing Flame
    [CombatUnitSpec.Evoker_Devastation]: ["374251"],
    [CombatUnitSpec.Evoker_Augmentation]: ["374251"],
  },
  Disease: {
    [CombatUnitSpec.Paladin_Holy]: ["4987"],
    [CombatUnitSpec.Paladin_Protection]: ["213644"],
    [CombatUnitSpec.Paladin_Retribution]: ["213644"],
    [CombatUnitSpec.Priest_Discipline]: ["527"],
    [CombatUnitSpec.Priest_Holy]: ["527"],
    [CombatUnitSpec.Priest_Shadow]: ["213634"], // Purify Disease
    [CombatUnitSpec.Monk_Mistweaver]: ["115450"],
    [CombatUnitSpec.Monk_Windwalker]: ["218164"],
    [CombatUnitSpec.Monk_Brewmaster]: ["218164"],
    [CombatUnitSpec.Evoker_Preservation]: ["374251"],
    [CombatUnitSpec.Evoker_Devastation]: ["374251"],
    [CombatUnitSpec.Evoker_Augmentation]: ["374251"],
  },
  Bleed: {
    [CombatUnitSpec.Evoker_Preservation]: ["374251"],
    [CombatUnitSpec.Evoker_Devastation]: ["374251"],
    [CombatUnitSpec.Evoker_Augmentation]: ["374251"],
  },
};

/** Same rule for offensive purges (see CLEANSE_SPELLS_BY_TYPE). */
export const PURGE_SPELLS_BY_SPEC: Readonly<
  Partial<Record<string, readonly string[]>>
> = {
  [CombatUnitSpec.Priest_Discipline]: ["528"], // Dispel Magic
  [CombatUnitSpec.Priest_Holy]: ["528"],
  [CombatUnitSpec.Priest_Shadow]: ["528"],
  [CombatUnitSpec.Shaman_Restoration]: ["370"], // Purge
  [CombatUnitSpec.Shaman_Elemental]: ["370"],
  [CombatUnitSpec.Shaman_Enhancement]: ["370"],
  [CombatUnitSpec.Mage_Arcane]: ["30449"], // Spellsteal
  [CombatUnitSpec.Mage_Fire]: ["30449"],
  [CombatUnitSpec.Mage_Frost]: ["30449"],
  [CombatUnitSpec.DemonHunter_Havoc]: ["278326"], // Consume Magic
  [CombatUnitSpec.DemonHunter_Vengeance]: ["278326"],
  [CombatUnitSpec.DemonHunter_Devourer]: ["278326"], // F-P5
  [CombatUnitSpec.Hunter_BeastMastery]: ["19801"], // Tranquilizing Shot (F-P5)
  [CombatUnitSpec.Hunter_Marksmanship]: ["19801"],
  [CombatUnitSpec.Hunter_Survival]: ["19801"],
};

/** A dispeller's reach with the spells it would use: the longest of their
 * talent-applied ranges; DISPEL_MAX_RANGE_YARDS when the spec has no listed
 * spell or the table knows no range for it. */
export function dispelReachYards(
  unit: ICombatUnit,
  spellIds: readonly string[] | undefined,
): number {
  let best: number | null = null;
  for (const id of spellIds ?? []) {
    const r = spellRangeForCaster(unit, id);
    if (r !== null && (best === null || r > best)) best = r;
  }
  return best ?? DISPEL_MAX_RANGE_YARDS;
}

/**
 * The offensive-purge spell a purger presses (user ruling A19 = C,
 * 2026-09-30; triage missed-cleanse F-P5 / F-P7). Its DB2 cooldown decides
 * the "Critical only" gate (`isCdGatedPurger`) — this replaced the hand spec
 * list CD_GATED_PURGERS, which missed the 12 s Greater Purge and the Hunters.
 * Priest 528 / Mage 30449 / Shaman 370 have no cooldown; Shaman 378773 (when
 * talented or cast) 12 s, DH 278326 10 s, Warlock 19505 15 s, Evoker
 * (Scouring Flame → Fire Breath) 357208 30 s, Hunter 19801 10 s.
 */
export const PURGE_GATE_SPELL_BY_SPEC: Readonly<
  Partial<Record<string, string>>
> = {
  [CombatUnitSpec.Priest_Discipline]: "528", // Dispel Magic
  [CombatUnitSpec.Priest_Holy]: "528",
  [CombatUnitSpec.Priest_Shadow]: "528",
  [CombatUnitSpec.Mage_Arcane]: "30449", // Spellsteal
  [CombatUnitSpec.Mage_Fire]: "30449",
  [CombatUnitSpec.Mage_Frost]: "30449",
  [CombatUnitSpec.Shaman_Restoration]: "370", // Purge (378773 when talented / cast)
  [CombatUnitSpec.Shaman_Elemental]: "370",
  [CombatUnitSpec.Shaman_Enhancement]: "370",
  [CombatUnitSpec.DemonHunter_Havoc]: "278326", // Consume Magic
  [CombatUnitSpec.DemonHunter_Vengeance]: "278326",
  [CombatUnitSpec.DemonHunter_Devourer]: "278326",
  [CombatUnitSpec.Warlock_Affliction]: "19505", // Devour Magic (Felhunter)
  [CombatUnitSpec.Warlock_Demonology]: "19505",
  [CombatUnitSpec.Warlock_Destruction]: "19505",
  [CombatUnitSpec.Evoker_Preservation]: "357208", // Scouring Flame → Fire Breath
  [CombatUnitSpec.Evoker_Devastation]: "357208",
  [CombatUnitSpec.Evoker_Augmentation]: "357208",
  [CombatUnitSpec.Hunter_BeastMastery]: "19801", // Tranquilizing Shot
  [CombatUnitSpec.Hunter_Marksmanship]: "19801",
  [CombatUnitSpec.Hunter_Survival]: "19801",
};
/** GH #174: the PvP talent that replaced this purge is the button readiness
 *  follows (Kleptomania 198100 for Spellsteal: 20 s, where Spellsteal is free). */
function pvpTalentReplacing(
  unit: ICombatUnit,
  spellId: string,
): string | undefined {
  return unit.info?.pvpTalents?.find((t) =>
    PVP_TALENT_REPLACES[t]?.includes(spellId),
  );
}
export function purgeSpellOf(unit: ICombatUnit): string | null {
  const base = PURGE_GATE_SPELL_BY_SPEC[unit.spec] ?? null;
  const replacing = base === null ? undefined : pvpTalentReplacing(unit, base);
  if (replacing !== undefined) return replacing;
  if (
    base === "370" &&
    (playerTalentIdSets(unit).talentedSpellIds?.has(GREATER_PURGE_SPELL_ID) ||
      unitCastSpellIds(unit).has(GREATER_PURGE_SPELL_ID))
  )
    return GREATER_PURGE_SPELL_ID;
  return base;
}
export const GREATER_PURGE_SPELL_ID = "378773";

/** The purger's purge cooldown and charges as it plays it: the DB2 value
 *  through the ledger's talent layer (`applyCdTalentModifiers`, the
 *  `cleanseRecoveryOf` shape). */
function purgeRecoveryOf(
  unit: ICombatUnit,
  spellId: string,
): { cooldownSeconds: number; charges: number } {
  // a free base still takes the talents: Improved Spellsteal 1270827 (aura
  // 107 misc 11, +4000 ms on Spellsteal 30449) gives the free spell a 4 s
  // cooldown — the ledger read it, this did not (codex 85-tk-L10-T367-1b
  // #1, 1ed23e4a r0: Spellsteal at 25.428 s read ready again at 25.5 s)
  const base = effectiveCooldownSeconds(spellId) ?? 0;
  const t = playerTalentIdSets(unit);
  return applyCdTalentModifiers(
    spellId,
    base,
    1,
    t.talentedSpellIds,
    new Set((unit.info?.pvpTalents ?? []).map(String)),
    { specId: unit.spec, talentRanks: t.talentRanks },
  );
}

/** A19 = C: a purger whose purge spell has a cooldown only answers Critical
 *  buffs ("they can't spam purge every GCD"). */
export function isCdGatedPurger(unit: ICombatUnit): boolean {
  const sp = purgeSpellOf(unit);
  return sp !== null && purgeRecoveryOf(unit, sp).cooldownSeconds > 0;
}

/**
 * F-P7 (codex r2 09-30): when this purger's purge is next usable, from its
 * cooldown-consuming CASTS (a purge that removes nothing still spends it —
 * f94a7604 243.483), in match seconds; −∞ = ready at `atMs`. The ability set
 * is the purger's purge spell(s) plus any dispel spell it removed something
 * with; a Felhunter's casts count for its warlock. Charge-aware.
 */
export function purgeReadyAtSeconds(
  unit: ICombatUnit,
  extraSpellIds: ReadonlySet<string>,
  atMs: number,
  matchStartMs: number,
  say?: Say,
): number {
  // a removal the log names by the replaced id is still the talent's button
  const held = [...extraSpellIds].filter(
    (id) => pvpTalentReplacing(unit, id) === undefined,
  );
  return abilitiesReadyAtSeconds(
    unit,
    purgeSpellIdsOf(unit),
    new Set(held),
    atMs,
    matchStartMs,
    say,
  );
}

/** The purge abilities this unit HAS: its purge spell (Greater Purge
 *  replaces Purge), else the spec's list. One of them that was never cast,
 *  or has no cooldown, is ready — an unused Dispel Magic keeps a priest
 *  ready whatever its Mass Dispel is doing (codex review of F-P7).
 *  FT-T10: also the spells "purger locked" asks a kick lockout about. */
function purgeSpellIdsOf(unit: ICombatUnit): Set<string> {
  const own = purgeSpellOf(unit);
  const listed = PURGE_SPELLS_BY_SPEC[unit.spec] ?? [];
  const available = new Set<string>(
    own !== null && !listed.includes(own) ? [own] : listed,
  );
  if (own !== null) available.add(own);
  return available;
}

/** `purgeReadyAtSeconds`'s ledger over an explicit ability set: `available`
 *  are abilities the unit holds (never pressed ⇒ ready), `extraSpellIds` ones
 *  it was only seen using. */
function abilitiesReadyAtSeconds(
  unit: ICombatUnit,
  available: ReadonlySet<string>,
  extraSpellIds: ReadonlySet<string>,
  atMs: number,
  matchStartMs: number,
  say: Say = STANDING,
): number {
  const ids = new Set<string>([...available, ...extraSpellIds]);
  // T487: a press logged under a talent's variant id is a press of the button
  // it overrides (Fire Breath under Font of Magic logs 382266, Scouring
  // Flame's purge is keyed 357208) — read through the shared alias source
  const presses = (
    c: { spellId: string; logLine: { timestamp: number } },
    id: string,
  ): boolean => {
    if (c.spellId === id) return true;
    const at = logInstantOf(unit, c.logLine.timestamp);
    return canonicalSpellId(c.spellId, at) === canonicalSpellId(id, at);
  };
  const casts = [
    ...(unit.spellCastEvents ?? []),
    ...(unit.petSpellCastEvents ?? []),
  ].filter(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!c.spellId &&
      [...ids].some((id) => presses(c, id)) &&
      c.logLine.timestamp < atMs &&
      // an empowered hold cut short (SPELL_EMPOWER_INTERRUPT) spent no
      // charge — the cooldown ledger's own reading (`unreleasedHoldMs`;
      // codex 85-tk-L2-T487-1 #1, 33f98dfd r1 143.558 s: the alias admitted
      // the hold's SUCCESS row of 382266)
      unreleasedHoldMs(unit, String(c.spellId), [c.logLine.timestamp])
        .length === 0,
  );
  const atS = (atMs - matchStartMs) / 1000;
  let back = -Infinity;
  for (const id of ids) {
    const times = casts
      .filter((c) => presses(c, id))
      .map((c) => (c.logLine.timestamp - matchStartMs) / 1000);
    // a dispel spell it used elsewhere, no press on record
    if (!times.length && !available.has(id)) continue;
    const { cooldownSeconds, charges } = purgeRecoveryOf(unit, id);
    if (!(cooldownSeconds > 0)) return -Infinity; // a free purge is always there
    // held and never pressed: ready
    const st = times.length
      ? chargeStateAt(times, cooldownSeconds, charges, atS)
      : undefined;
    const ledgerBack = !st || st.charges > 0 ? -Infinity : st.nextRecharge;
    const ledgerMs = matchStartMs + ledgerBack * 1000;
    const settled = backAtMs(ledgerMs, unit, id, atMs, undefined, say);
    const next =
      settled === ledgerMs ? ledgerBack : (settled - matchStartMs) / 1000;
    if (next === -Infinity || (next !== ledgerBack && settled <= atMs))
      return -Infinity;
    back = back === -Infinity ? next : Math.min(back, next);
  }
  return back;
}

/**
 * A removal that is not a spec's Magic purge (user ruling P-P5b = C,
 * 2026-10-01; evidence in `data/scopedPurges.ts`). It counts only inside its
 * own scope and never makes its holder a general purger (`canOffensivePurge`
 * stays the Magic-purge roster).
 */
export type ScopedPurgeScope = "immunity" | "enrage" | "magic";
export interface IScopedPurgeTool {
  /** the press — its cooldown and reach are the tool's */
  castSpellId: string;
  name: string;
  scope: ScopedPurgeScope;
  /** what it removes, as the prompt states it */
  note: string;
  /** its cast time — a buff must outlast the reaction bar PLUS this to be a
   *  miss (0 for an instant) */
  castSeconds: number;
}
const WARRIOR_SPECS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Warrior_Arms,
  CombatUnitSpec.Warrior_Fury,
  CombatUnitSpec.Warrior_Protection,
]);
const ROGUE_SPECS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Rogue_Assassination,
  CombatUnitSpec.Rogue_Outlaw,
  CombatUnitSpec.Rogue_Subtlety,
]);

/** How far the tool reaches from its holder: Shattering Throw's cast range,
 *  Arcane Torrent's radius around the caster (`spellReachForCaster`). */
export function scopedToolReachYards(
  unit: ICombatUnit,
  tool: Pick<IScopedPurgeTool, "castSpellId">,
): number {
  return spellReachForCaster(unit, tool.castSpellId) ?? DISPEL_MAX_RANGE_YARDS;
}

/**
 * The scoped removals `unit` holds this match:
 *  - a Warrior with Shattering Throw (a choice node: talented, or — whatever
 *    the loadout says — observed casting it) → immunity shields;
 *  - a Rogue (Shiv is every Rogue's) → enrage effects;
 *  - anyone OBSERVED casting Arcane Torrent this match who has no Magic purge
 *    of their own → one Magic buff, enemies within its radius (the log has no
 *    race field, so an unpressed racial is not asserted).
 */
export function scopedPurgeToolsOf(
  unit: ICombatUnit,
  /** the round's units, for a warlock's pet (`canOffensivePurge`) */
  units?: Iterable<ICombatUnit>,
  /** the round's end, for the same (`canOffensivePurge`) */
  roundEndAtMs?: number,
): IScopedPurgeTool[] {
  const tools: IScopedPurgeTool[] = [];
  const cast = unitCastSpellIds(unit);
  if (
    WARRIOR_SPECS.has(unit.spec) &&
    (cast.has(SHATTERING_THROW_CAST_ID) ||
      hasTalentedAbility(unit, SHATTERING_THROW_CAST_ID))
  )
    tools.push({
      castSpellId: SHATTERING_THROW_CAST_ID,
      name: getEnglishSpellName(SHATTERING_THROW_CAST_ID),
      scope: "immunity",
      note: `immunity shields only, ${SHATTERING_THROW_CAST_S}s cast`,
      castSeconds: SHATTERING_THROW_CAST_S,
    });
  if (ROGUE_SPECS.has(unit.spec))
    tools.push({
      castSpellId: SHIV_SPELL_ID,
      name: getEnglishSpellName(SHIV_SPELL_ID),
      scope: "enrage",
      note: "enrage effects only",
      castSeconds: 0,
    });
  if (!canOffensivePurge(unit, units, roundEndAtMs)) {
    const torrent = [...cast].find(
      (id) => racialName(id) === ARCANE_TORRENT_NAME,
    );
    if (torrent !== undefined)
      tools.push({
        castSpellId: torrent,
        name: ARCANE_TORRENT_NAME,
        scope: "magic",
        note: `one Magic buff from enemies within ${scopedToolReachYards(unit, { castSpellId: torrent })} yd of the caster`,
        castSeconds: 0,
      });
  }
  return tools;
}

/** A Magic buff an offensive purge can take: officially Magic and not on the
 *  blocklist. One predicate for the missed-purge universe and the "magic"
 *  scope. */
export function isMagicPurgeTarget(spellId: string): boolean {
  return getDispelType(spellId) === "Magic" && !PURGE_BLOCKLIST.has(spellId);
}

/**
 * Is that aura inside this scoped tool's scope — what `purgerRosterScan`
 * accepts as the explanation of an OBSERVED removal. "magic" is the dispel
 * type alone (Arcane Torrent did strip Power Word: Fortitude); whether a
 * tool can carry a missed-purge window is `scopedToolAnswers`.
 */
export function scopedToolRemoves(
  tool: Pick<IScopedPurgeTool, "scope">,
  auraSpellId: string,
): boolean {
  switch (tool.scope) {
    case "immunity":
      return SHATTERING_THROW_REMOVES.has(auraSpellId);
    case "enrage":
      return SHIV_REMOVES.has(auraSpellId);
    case "magic":
      return getDispelType(auraSpellId) === "Magic";
  }
}

/**
 * Could a missed-purge window on that buff be this tool's. Only Shattering
 * Throw accuses (user ruling P-P5b-land, 2026-10-02): Arcane Torrent is
 * stated in the PURGE RESPONSIBILITY header and never produces a
 * [MISSED PURGE OPPORTUNITY] line — its caster cannot choose which buff it
 * strips; Shiv's enrage effects carry no purge priority.
 */
export function scopedToolAnswers(
  tool: Pick<IScopedPurgeTool, "scope">,
  auraSpellId: string,
): boolean {
  return tool.scope === "immunity" && scopedToolRemoves(tool, auraSpellId);
}

// Spell IDs that have Magic dispelType in the game DB but cannot actually be targeted
// by player offensive purge abilities in practice. Covers three categories:
//   1. Immunity shells — target is spell-immune while active, so purge cannot land
//   2. Passive/visual auras — registered as Magic but not dispel-targetable
//   3. Cross-team targeting issues — buff is on your ally, not an enemy
/**
 * The blocklist entries that cannot be REMOVED at all by a purge — immunity
 * shells, passive / visual auras, the two the user ruled unpurgeable
 * (2026-08-21). The rest of `PURGE_BLOCKLIST` (raid buffs, Nature's
 * Swiftness, Innervate) can be purged and is only not worth a missed-purge
 * line. `purgeableBuffIntervals` counts what a purge could take, so it reads
 * this subset; a test pins it inside the blocklist.
 */
export const UNPURGEABLE_MAGIC_AURAS: ReadonlySet<string> = new Set([
  "642", // Divine Shield
  "45438", // Ice Block
  "186265", // Aspect of the Turtle
  "188501", // Spectral Sight
  "6940", // Blessing of Sacrifice
  "378441", // Time Stop
]);

/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const PURGE_BLOCKLIST = new Set<string>([
  // ── Immunity shells (target is spell-immune; purge cannot land) ──────────────────
  "642", // Divine Shield (Paladin) — full spell immunity while active
  "45438", // Ice Block (Mage) — full spell immunity while active
  "186265", // Aspect of the Turtle (Hunter) — full spell + attack immunity
  // ── Passive / visual auras — registered as Magic but not dispel-targetable ───────
  "188501", // Spectral Sight (DH) — passive/visual, not purgeable
  "132158", // Nature's Swiftness — instant-cast buff, expires before purge lands
  // ── 2026-08-21 双向完备性检查新增(12.1 语料 2114 回合,用户裁定;三条官方
  //    都标 Magic,零实驱由用户按机制归类,不是仅凭语料推断)──────────────────
  "6940", // Blessing of Sacrifice — 用户裁定:根本不可驱(1398 指控 / 0 实驱)
  "378441", // Time Stop (Evoker) — 用户裁定:根本不可驱;目标停滞期免疫(25/0)
  "378081", // Nature's Swiftness(萨满版)— 用户裁定:可驱但瞬发即耗、实战来
  //           不及 —— 与德版 132158 同理不同 id(21/0)
  // ── 常驻团队增益(2026-08-13 审计):官方可驱散,但驱了立刻免费重上 ──────────
  // 判据是官方时长 3600s(赛前团队增益)且全队通刷 —— 与 Earth Shield 这种需要
  // 逐个维持的定向增益不同,后者登记为 buffs_defensive 而不在此。
  "21562", // Power Word: Fortitude(162 段)
  "1459", // Arcane Intellect(117 段)
  "1126", // Mark of the Wild(82 段)
  "462854", // Skyfury(71 段)
  // ── Cross-team targeting issues ──────────────────────────────────────────────────
  "29166", // Innervate — targeted at an ally, not an enemy; removed by defensive cleanse
  "605", // Mind Control — debuff on your ally, removed via defensive cleanse not offensive purge
]);

// Single source of truth — DispelType is derived from this array so adding a new type here
// automatically widens the union without needing a second edit.
const ALL_DISPEL_TYPES = [
  "Magic",
  "Poison",
  "Curse",
  "Disease",
  "Bleed",
] as const;
type DispelType = (typeof ALL_DISPEL_TYPES)[number];

// DH Consume Magic is in the TWW talent tree — only available if the player took the node.
const CONSUME_MAGIC_SPELL_ID = "278326";
// Warlock Felhunter: Summon Felhunter is in the talent tree; Devour Magic is a pet ability (not player talent).
// We use the Summon Felhunter talent as a proxy, falling back to cast evidence.
const SUMMON_FELHUNTER_SPELL_ID = "30146";
// Shadow Priest: Purify Disease is in the talent tree (not baseline like Holy/Disc).
// 213634 is confirmed in talentIdMap.json as both the talent node spellId and the cast spell ID,
// so it works for both talentedIds.has() checks and cast-evidence fallback.
const PURIFY_DISEASE_SPELL_ID = "213634";

const WARLOCK_SPECS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Warlock_Affliction,
  CombatUnitSpec.Warlock_Demonology,
  CombatUnitSpec.Warlock_Destruction,
]);
const DH_SPECS = new Set<CombatUnitSpec>([
  CombatUnitSpec.DemonHunter_Havoc,
  CombatUnitSpec.DemonHunter_Vengeance,
  CombatUnitSpec.DemonHunter_Devourer,
]);
const HUNTER_SPECS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Hunter_BeastMastery,
  CombatUnitSpec.Hunter_Marksmanship,
  CombatUnitSpec.Hunter_Survival,
]);
const TRANQUILIZING_SHOT_SPELL_ID = "19801";

/** Returns the set of spell IDs the unit successfully cast during the match. */
function unitCastSpellIds(unit: ICombatUnit): Set<string> {
  return new Set<string>(
    unit.spellCastEvents
      .filter((e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
      .map((e) => e.spellId)
      .filter((id): id is string => id !== null),
  );
}

/** Two instants this close are one moment for "was the buff on the unit
 * then": the removed buff's interval ends at the purge, the missed buff's
 * begins at its application. */
const PURGEABLE_AT_SLACK_S = 0.05;

/**
 * B-tier B13e (user ruling 2026-10-07): the Magic buffs on `unit` an
 * offensive purge could take — official dispel type Magic (`getDispelType`,
 * DB2 — not a corpus stand-in), a BUFF on the unit, and not one of
 * `UNPURGEABLE_MAGIC_AURAS`. Raid buffs count: they are purgeable
 * and they are what a purge most often takes (21562 / 1459 / 1126 lead the
 * corpus's dispelled ids). Intervals come from `buildAuraIntervals`, so a
 * buff that was up before the log began is on the list.
 */
export function purgeableBuffIntervals(
  unit: ICombatUnit,
  sameSideIds: ReadonlySet<string>,
  /** with the round's `units`: a buff's caster prices its length and dates
   * the press a re-stating batch first lists it from (`buildAuraIntervals`) */
  combat: {
    startTime: number;
    endTime: number;
    units?: Readonly<Record<string, ICombatUnit>>;
  },
): IAuraInterval[] {
  const auraEvents = unit.auraEvents.filter((a) => {
    if (!a.spellId) return false;
    // A BUFF is one whoever cast it: a buff the unit STOLE keeps its first
    // caster as the source (69546267 round 3: Body and Soul stolen from our
    // priest, then purged back off the mage). Only a row with no marker
    // falls back to "its own side put it there".
    const type = getAuraType(a);
    if (type === "DEBUFF") return false;
    if (type === null && !sameSideIds.has(a.srcUnitId)) return false;
    return isPurgeableMagicBuff(a.spellId);
  });
  // the holder's whole stream as `resyncRows` (pipeline T423, GH #242): the
  // builder's re-stating batch test counts every APPLIED on the holder, and
  // the purgeable-only stream holds too few rows to show a batch — a buff
  // cast before the unit went unseen and listed again in the batch then
  // started at the batch row, not at its cast
  return buildAuraIntervals(
    { ...unit, auraEvents },
    combat,
    undefined,
    unit.auraEvents,
  );
}

/** B13e: an aura that counts as one of the `N purgeable buffs` — official
 * dispel type Magic and not `UNPURGEABLE_MAGIC_AURAS`. One predicate for N
 * (`purgeableBuffIntervals`, which removals carry `purgeableOnTarget`) and
 * for k (`purgePressRemovalCount`: an Enrage a Tranquilizing Shot took with
 * the Magic buff is not one of them — F20 wide residual, "2 of 1"). */
export function isPurgeableMagicBuff(spellId: string): boolean {
  return (
    getDispelType(spellId) === "Magic" && !UNPURGEABLE_MAGIC_AURAS.has(spellId)
  );
}

/** How many Magic buffs one press removes from one target, in words, from
 * DB2 Effect 38 base points (`PURGE_REMOVALS_PER_TARGET`), for the purge
 * legend and the missed-purge menu definition (one wording, two readers).
 * F20 D31 (2026-10-28): Greater Purge 378773 and Fire Breath 357209
 * (Scouring Flame) remove 2; the B13e model "a purge removes ONE" was
 * wrong for both. Reads `1 for most purges, 2 for Greater Purge and Fire
 * Breath`. A count of 99+
 * is a "remove all" (Mass Dispel, the friendly cleanses) — not a purge a
 * player aims at one buff with — and is left out. */
export const PURGE_PRESS_REMOVALS_TEXT: string = (() => {
  const byCount = new Map<number, string[]>();
  for (const [id, n] of Object.entries(PURGE_REMOVALS_PER_TARGET)) {
    if (n < 2 || n >= 99) continue;
    // the generated official name: the spell-name table loads in the
    // background, so at module load a name lookup falls back to the id
    const name = PURGE_TOOL_NAMES[id];
    if (!name) continue;
    const names = byCount.get(n) ?? [];
    if (!names.includes(name)) names.push(name);
    byCount.set(n, names);
  }
  const join = (xs: string[]) =>
    xs.length <= 1
      ? (xs[0] ?? "")
      : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
  return [
    "1 for most purges",
    ...[...byCount.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([n, names]) => `${n} for ${join(names)}`),
  ].join(", ");
})();

/** `4 purgeable buffs` — the count's one wording (the timeline lines and
 * their legend); "" for an absent count. */
export const purgeableCountText = (n: number | undefined): string =>
  n === undefined ? "" : `${n} purgeable buff${n === 1 ? "" : "s"}`;

/** How many distinct purgeable buffs (`purgeableBuffIntervals`) were on the
 * unit at `atSeconds` (round seconds). */
export function purgeableBuffCountAt(
  intervals: readonly IAuraInterval[],
  atSeconds: number,
): number {
  const ids = new Set<string>();
  for (const iv of intervals)
    if (
      iv.fromS <= atSeconds + PURGEABLE_AT_SLACK_S &&
      iv.toS >= atSeconds - PURGEABLE_AT_SLACK_S
    )
      ids.add(iv.spellId);
  return ids.size;
}

/** Where an aura row carries its BUFF / DEBUFF marker (0-based combat-log
 * parameter): right after the spell triple, except on SPELL_AURA_BROKEN_SPELL,
 * whose breaking spell's triple (id, name, school) comes first — the layout
 * the parser decodes (`parseLine.ts`: `decodeAura(params, 14)` beside
 * `decodeExtraSpell(params, 11)`). */
export const AURA_MARKER_PARAM = 11;
export const AURA_MARKER_PARAM_BROKEN_SPELL = 14;

/**
 * The BUFF / DEBUFF marker of an aura row; null when the row carries none
 * (older fixtures, edge log lines), so a caller decides how to treat an
 * unknown. The one reading of the marker for every consumer that keeps the
 * "unknown" case.
 *
 * Pipeline T219 (round-14 D41, e7a3569f r0 0:39): this read parameter 11 on
 * every row. On SPELL_AURA_BROKEN_SPELL that field is the breaking spell's
 * id, so every such row read "no marker" and `purgeableBuffIntervals`' same-
 * side fallback admitted a DEBUFF its holder broke out of as a buff of its
 * own: our mage's Frost Nova, broken by the monk it was on, counted as that
 * monk's third purgeable buff (`1 of 3 purgeable buffs on it`).
 *
 * The BROKEN_SPELL marker is read from the parser's decoded `auraType`: the
 * stored params keep only positions 0–12 (`SLIM_PARAMS_KEEP` in
 * packages/parser/src/slim.ts — the production path slims every event), so
 * parameter 14 is gone on every real row and survives only in an unslimmed
 * fixture. The decoded field defaults an absent marker to BUFF, so it is
 * read only on that event, where the parser saw position 14 before slimming;
 * every other row keeps the raw parameter 11 (kept by the slimming) and its
 * null for "no marker".
 */
export function getAuraType(aura: {
  auraType?: string;
  logLine: { event?: string; parameters: (string | number)[] };
}): "BUFF" | "DEBUFF" | null {
  const isBrokenSpell = aura.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL;
  const raw =
    aura.logLine.parameters[
      isBrokenSpell ? AURA_MARKER_PARAM_BROKEN_SPELL : AURA_MARKER_PARAM
    ] ?? (isBrokenSpell ? aura.auraType : undefined);
  if (raw === "BUFF" || raw === "DEBUFF") return raw;
  return null;
}

/**
 * Returns true if a talent-gated spell is confirmed available for the unit.
 * - Has talent data and took the talent → true
 * - Has talent data and didn't take it → false
 * - No talent data + has COMBATANT_INFO → fall back to cast evidence
 * - No COMBATANT_INFO at all → false (can't verify; avoid false positives)
 */
function hasTalentedAbility(unit: ICombatUnit, spellId: string): boolean {
  const specIdNum = parseInt(unit.spec, 10);
  const talentTreeIds = getSpecTalentTreeSpellIds(specIdNum);
  if (!talentTreeIds.has(spellId)) return false; // not a talent for this spec

  const talentedIds = talentsOf(unit)
    ? getPlayerTalentedSpellIds(specIdNum, talentsOf(unit)!)
    : null;
  if (talentedIds !== null) return talentedIds.has(spellId);

  // No parsed talent data — use cast evidence if COMBATANT_INFO was present
  if (unit.info !== undefined) return unitCastSpellIds(unit).has(spellId);

  return false; // no COMBATANT_INFO — can't verify
}

/**
 * Debuff types a spec removes ONLY through a talent (any one of the listed
 * talent spells). The spec sets above say what the spec's cleanse CAN reach;
 * this table says which of those types need a talent the player may have
 * skipped. Talent impact audit 2026-09-26 (pick rates from COMBATANT_INFO,
 * 09-13 scan): Improved Purify is taken by 8 % of Discipline and 15 % of
 * Holy priests, Cleanse Toxins by 6 % of Retribution paladins, Improved
 * Purify Spirit by 88 % of Restoration shamans, Remove Corruption by 78 % of
 * Balance druids, Remove Curse by 68 % of Arcane mages, Detox by 66 % of
 * Windwalkers — the sets used to assume all of them. A confirmed "did not
 * take it" removes the type; unknown talents keep it (never filter on
 * missing data). Registered in curatedIdRegistry.
 * @internal exported for data/curatedIdRegistry
 */
export const DISPEL_TYPE_TALENT_GATES: Readonly<
  Partial<
    Record<CombatUnitSpec, Partial<Record<DispelType, readonly string[]>>>
  >
> = {
  [CombatUnitSpec.Shaman_Restoration]: { Curse: ["383016"] }, // Improved Purify Spirit
  [CombatUnitSpec.Priest_Discipline]: { Disease: ["390632"] }, // Improved Purify
  [CombatUnitSpec.Priest_Holy]: { Disease: ["390632"] },
  [CombatUnitSpec.Monk_Mistweaver]: {
    Poison: ["388874"], // Improved Detox
    Disease: ["388874"],
  },
  [CombatUnitSpec.Monk_Windwalker]: { Poison: ["218164"], Disease: ["218164"] }, // Detox
  [CombatUnitSpec.Monk_Brewmaster]: { Poison: ["218164"], Disease: ["218164"] },
  [CombatUnitSpec.Paladin_Holy]: {
    Poison: ["393024"], // Improved Cleanse
    Disease: ["393024"],
  },
  [CombatUnitSpec.Paladin_Protection]: {
    Poison: ["213644"], // Cleanse Toxins
    Disease: ["213644"],
  },
  [CombatUnitSpec.Paladin_Retribution]: {
    Poison: ["213644"],
    Disease: ["213644"],
  },
  [CombatUnitSpec.Druid_Restoration]: {
    Curse: ["392378"], // Improved Nature's Cure
    Poison: ["392378"],
  },
  [CombatUnitSpec.Druid_Balance]: { Curse: ["2782"], Poison: ["2782"] }, // Remove Corruption
  [CombatUnitSpec.Druid_Feral]: { Curse: ["2782"], Poison: ["2782"] },
  [CombatUnitSpec.Druid_Guardian]: { Curse: ["2782"], Poison: ["2782"] },
  [CombatUnitSpec.Mage_Arcane]: { Curse: ["475"] }, // Remove Curse
  [CombatUnitSpec.Mage_Fire]: { Curse: ["475"] },
  [CombatUnitSpec.Mage_Frost]: { Curse: ["475"] },
  // Evoker: Naturalize (Preservation baseline) covers Poison; Expunge /
  // Cauterizing Flame are class talents
  [CombatUnitSpec.Evoker_Devastation]: {
    Poison: ["365585", "374251"],
    Curse: ["374251"],
    Disease: ["374251"],
    Bleed: ["374251"],
  },
  [CombatUnitSpec.Evoker_Augmentation]: {
    Poison: ["365585", "374251"],
    Curse: ["374251"],
    Disease: ["374251"],
    Bleed: ["374251"],
  },
  [CombatUnitSpec.Evoker_Preservation]: {
    Curse: ["374251"],
    Disease: ["374251"],
    Bleed: ["374251"],
  },
};

/** false only when the unit's talents are known and it holds none of the
 * gating talents for this type. */
function passesDispelTalentGate(
  unit: ICombatUnit,
  dispelType: DispelType,
): boolean {
  const gate = DISPEL_TYPE_TALENT_GATES[unit.spec]?.[dispelType];
  if (!gate) return true;
  // the same talent reads as hasTalentedAbility: a gate talent is judged
  // only when it is in the spec's tree and the loadout is parsed
  const specIdNum = parseInt(unit.spec, 10);
  const tree = getSpecTalentTreeSpellIds(specIdNum);
  const judged = gate.filter((t) => tree.has(t));
  if (judged.length < gate.length) return true;
  // a free / entry node is never listed in the loadout (Improved Nature's
  // Cure, Expunge are granted to every Restoration druid / Devastation and
  // Augmentation evoker) — held, not "skipped"
  const free = getSpecFreeOrEntrySpellIds(specIdNum);
  if (gate.some((t) => free.has(t))) return true;
  // the talentOwnership "unknown" guards (codex review 2026-09-26): an empty
  // loadout, a loadout with node ids this build cannot resolve, or an
  // unreadable choice selection proves nothing about the gate talent
  const talents = talentsOf(unit);
  if (!talents || talents.length === 0) return true;
  if (!isLoadoutFullyResolved(specIdNum, talents)) return true;
  if (gate.some((t) => !choiceSelectionResolved(specIdNum, talents, t)))
    return true;
  const talented = getPlayerTalentedSpellIds(specIdNum, talents);
  if (talented === null) return true;
  return judged.some((t) => talented.has(t));
}

/** Mass Dispel: a priest class talent; removes Magic from allies in its
 * area (and purges enemies). */
export const MASS_DISPEL_SPELL_ID = "32375";

/**
 * Reverse Magic: a Demon Hunter PvP talent that removes harmful Magic from
 * the Demon Hunter and every ally within 10 yd of them. It is an area
 * around the Demon Hunter, not a targeted dispel. User ruling R242
 * (pipeline T679, 2026-12-16, GH #225 §E8): it counts as a Magic cleanse in
 * missed-cleanse when all of these hold:
 *  - the holder has the talent or cast it this round (`holdsReverseMagic`);
 *  - it is off cooldown (`CAST_PRICED_REMOVAL_PRESS_IDS`);
 *  - the holder is not under a control that stops casting;
 *  - for an ally, the ally is in its radius on the shared reach sweep.
 * No position data credits nothing (`reverseMagicReadyIds`).
 */
export const REVERSE_MAGIC_SPELL_ID = "205604";

/**
 * Defensive removals that are deliberately NOT cleanses (pipeline T679,
 * GH #225 §E8; ruling R242 credits Reverse Magic alone). They are listed so
 * the curated-id scans see them (`curatedIdRegistry.ts`); none of them
 * enters `canDefensiveCleanse`. Corpus count (job T679-1, 605 | 1215):
 *  - forward, SPELL_DISPEL rows: Emergency Salve 459521 self 219 | 210;
 *    Mending Bandage 212640 self 78 | 42, ally 0 | 31; Poison Cleansing
 *    Totem none under 383013 / 383014 / 383015 / 403922;
 *  - missed-cleanse rows of a type one removes, with the owner or a
 *    teammate holding it: 0 | 0.
 * Every id is in `observedSpellIdsGenerated.json`.
 */
export const DEFENSIVE_REMOVALS_NOT_CLEANSES: Readonly<
  Record<string, { name: string; types: readonly DispelType[] }>
> = {
  // Survival Hunter PvP talent: Poison / Disease / Bleed on its target
  "212640": { name: "Mending Bandage", types: ["Poison", "Disease", "Bleed"] },
  // Hunter talent: Poison / Disease on the hunter alone
  "459521": { name: "Emergency Salve", types: ["Poison", "Disease"] },
  // the totem's cast, its summon, and its pulse ids
  "383013": { name: "Poison Cleansing Totem", types: ["Poison"] },
  "383014": { name: "Poison Cleansing Totem", types: ["Poison"] },
  "383015": { name: "Poison Cleansing", types: ["Poison"] },
  "403922": { name: "Poison Cleansing Totem", types: ["Poison"] },
};

const DEMON_HUNTER_SPECS: ReadonlySet<string> = new Set([
  CombatUnitSpec.DemonHunter_Havoc,
  CombatUnitSpec.DemonHunter_Vengeance,
  CombatUnitSpec.DemonHunter_Devourer,
]);

/** Is Reverse Magic the removal `unit` would use: a Demon Hunter, a Magic
 * debuff, the target not charmed (a charmed one takes Consume Magic). */
export function reverseMagicIsTheRemoval(
  unit: Pick<ICombatUnit, "spec">,
  dispelType: DispelType,
  targetCharmed: boolean | undefined,
): boolean {
  return (
    dispelType === "Magic" &&
    !targetCharmed &&
    DEMON_HUNTER_SPECS.has(unit.spec)
  );
}

/**
 * Could Reverse Magic holder `holder` use it on a debuff that sat on
 * `target` over [fromMs, toMs] (ruling R242)? The cleanses' own test
 * (`removalOpportunity`): three seconds on end with it off cooldown, the
 * holder free to cast, and the target the holder or within its 10 yd. No
 * position data credits nothing. The missed-cleanse window (`capableFor`)
 * and its gate (scan5/singles14b) both ask this.
 */
export function reverseMagicReadyForWindow(
  holder: ICombatUnit,
  target: ICombatUnit,
  dispelType: DispelType,
  fromMs: number,
  toMs: number,
  ctx: {
    /** the round's roster (cannot-cast readings) */
    units: ICombatUnit[];
    enemyIds: Iterable<string>;
    /** the holder side's pets (cooldown rows) */
    pets: Iterable<ICombatUnit>;
    zoneId: string | undefined;
    matchStartMs: number;
  },
): boolean {
  return (
    removalOpportunity(
      holder, REVERSE_MAGIC_SPELL_ID, dispelType, target, fromMs, toMs, false,
      {
        cannotCastSrc: {
          enemyIds: new Set(ctx.enemyIds),
          units: ctx.units,
          memo: new Map(),
        },
        pets: [...ctx.pets],
        roundUnits: ctx.units,
        rosterUnits: ctx.units,
        zoneId: ctx.zoneId,
        startMs: ctx.matchStartMs,
        // (it is priced from its presses)
        cleanses: [],
      },
    ).fromMs !== undefined
  );
}

/** A Demon Hunter holding Reverse Magic: the PvP talent in
 * COMBATANT_INFO, or a successful cast this round (R242). */
export function holdsReverseMagic(
  unit: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">,
): boolean {
  if (!DEMON_HUNTER_SPECS.has(unit.spec)) return false;
  if (
    (unit.info?.pvpTalents ?? []).some(
      (id) => String(id) === REVERSE_MAGIC_SPELL_ID,
    )
  )
    return true;
  return (unit.spellCastEvents ?? []).some(
    (c) =>
      c.spellId === REVERSE_MAGIC_SPELL_ID &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
}

/**
 * Removals a player is never expected to spend on an ordinary debuff (user
 * ruling 34, 2027-01-01, narrowing R185: 「保守起见，我们不应该算」). Mass
 * Dispel is kept for an enemy immunity or a kill it opens; until a value model
 * prices that, its being ready makes nobody able to cleanse in a missed / late
 * window, nor an available dispeller of a backlash debuff (ruling 37, the same
 * day). What it did remove is still printed.
 *
 * A hand list, not a cooldown threshold: DB2 gives Grimoire: Imp Lord the
 * same 120 s and Cauterizing Flame 60 s, and the ruling is about Mass Dispel
 * alone.
 */
export const RESERVED_REMOVAL_IDS: ReadonlySet<string> = new Set([
  MASS_DISPEL_SPELL_ID,
]);

/**
 * Returns true if the unit can defensively cleanse the given debuff type from an ally,
 * accounting for talent-gated abilities (e.g. Shadow Priest Purify Disease).
 */
export function canDefensiveCleanse(
  unit: ICombatUnit,
  dispelType: DispelType,
): boolean {
  if (!passesDispelTalentGate(unit, dispelType)) return false;
  switch (dispelType) {
    case "Magic":
      if (MAGIC_REMOVERS.has(unit.spec)) return true;
      // T631 (user ruling R185, 2026-12-08): Mass Dispel and a pet's
      // dispel are cleanses the unit holds (the missed / late judgments
      // leave Mass Dispel out, `RESERVED_REMOVAL_IDS`). A Shadow priest holds Mass Dispel as a class talent
      // (Discipline / Holy are removers by Purify already); a warlock's
      // Singe Magic is the Imp's, so the Imp must be the pet the log shows
      // (`warlockRanCleansePet`; no pet logged = not claimed).
      if (unit.spec === CombatUnitSpec.Priest_Shadow)
        return hasTalentedAbility(unit, MASS_DISPEL_SPELL_ID);
      // T679 (R242): a Demon Hunter's Reverse Magic, where held
      if (DEMON_HUNTER_SPECS.has(unit.spec)) return holdsReverseMagic(unit);
      if (WARLOCK_SPECS.has(unit.spec))
        return (
          warlockRanCleansePet(unit) === true ||
          // …or the sacrificed Imp's, by its logged cast
          warlockHoldsSacrificedCleanse(unit)
        );
      return false;
    case "Poison":
      return POISON_REMOVERS.has(unit.spec);
    case "Curse":
      return CURSE_REMOVERS.has(unit.spec);
    case "Disease":
      if (DISEASE_REMOVERS.has(unit.spec)) return true;
      // Shadow Priest can talent into Purify Disease — not in DISEASE_REMOVERS by default
      if (unit.spec === CombatUnitSpec.Priest_Shadow)
        return hasTalentedAbility(unit, PURIFY_DISEASE_SPELL_ID);
      return false;
    case "Bleed":
      return BLEED_REMOVERS.has(unit.spec);
  }
}

/**
 * Could `unit` remove a `dispelType` effect from a teammate — by a defensive
 * cleanse normally, by an offensive purge (Magic only) when the teammate was
 * charmed (reliability round 2 W1d, `charmedPlayer.ts`). One predicate for
 * the dispel windows, the missed-cleanse menu and the timeline lines.
 */
/**
 * The dispel spell(s) `unit` would press for a `dispelType` debuff (triage
 * missed-cleanse F-C12): the spec's `CLEANSE_SPELLS_BY_TYPE` list, and where
 * it lists several, only those that are baseline for the spec or talented
 * (the `hasTalentedAbility` reading `passesDispelTalentGate` uses). English
 * names.
 */
export function removalSpellIdsFor(
  unit: ICombatUnit,
  dispelType: DispelType,
  targetCharmed = false,
): readonly string[] {
  // a charmed teammate is hostile: only the offensive purge reaches them
  // (`canRemoveFrom`'s W1d distinction; codex review of F-C12 — a Discipline
  // priest's spell there is Dispel Magic, not Purify)
  if (targetCharmed) return [...purgeSpellIdsOf(unit)];
  // Reverse Magic only where held (R242; codex 85-tk-L11-T679-1 #3: a
  // Demon Hunter without it read its 10 yd as the reach of a Mind Control's
  // Consume Magic)
  const ids = (CLEANSE_SPELLS_BY_TYPE[dispelType]?.[unit.spec] ?? []).filter(
    (id) => id !== REVERSE_MAGIC_SPELL_ID || holdsReverseMagic(unit),
  );
  if (ids.length <= 1) return ids;
  const specIdNum = parseInt(unit.spec, 10);
  const tree = getSpecTalentTreeSpellIds(specIdNum);
  // a free / entry node is never listed in the loadout (Expunge for
  // Devastation / Augmentation) — held, as `passesDispelTalentGate` reads it
  const free = getSpecFreeOrEntrySpellIds(specIdNum);
  const f = ids.filter(
    (id) =>
      // Mass Dispel beside the spec's own cleanse is listed only when the
      // loadout shows it (T631): an unread loadout claims no second button
      (id !== MASS_DISPEL_SPELL_ID || hasTalentedAbility(unit, id)) &&
      (!tree.has(id) || free.has(id) || hasTalentedAbility(unit, id)),
  );
  return f.length ? f : ids;
}

/** The removals a missed / late judgment expects of `unit`: what it holds
 * (`removalSpellIdsFor`) less the reserved ones. */
export function expectedRemovalSpellIdsFor(
  unit: ICombatUnit,
  dispelType: DispelType,
  targetCharmed = false,
): readonly string[] {
  return removalSpellIdsFor(unit, dispelType, targetCharmed).filter(
    (id) => !RESERVED_REMOVAL_IDS.has(id),
  );
}

/** Can `unit` cleanse `dispelType` with more than a reserved removal? A spec
 * whose button the table does not list stays able, as `canDefensiveCleanse`
 * reads it. */
export function holdsExpectedCleanse(
  unit: ICombatUnit,
  dispelType: DispelType,
): boolean {
  return (
    canDefensiveCleanse(unit, dispelType) &&
    (removalSpellIdsFor(unit, dispelType).length === 0 ||
      expectedRemovalSpellIdsFor(unit, dispelType).length > 0)
  );
}

export function cleanseSpellNamesFor(
  unit: ICombatUnit,
  dispelType: DispelType,
  targetCharmed = false,
): string[] {
  return removalSpellIdsFor(unit, dispelType, targetCharmed).map((id) =>
    getEnglishSpellName(id),
  );
}

export function canRemoveFrom(
  unit: ICombatUnit,
  dispelType: DispelType,
  targetCharmed: boolean | undefined,
  targetName?: string,
  /** the round's units, for a warlock's pet (`canOffensivePurge`) */
  units?: Iterable<ICombatUnit>,
  /** the round's end, for the same (`canOffensivePurge`) */
  roundEndAtMs?: number,
): boolean {
  // the charmed player is under enemy control: never their own dispeller
  // (509-1-3009: a Scouring-Flame Devastation Evoker "able to purge" the
  // Mind Control he was under)
  if (targetCharmed && unit.name === targetName) return false;
  return targetCharmed
    ? dispelType === "Magic" && canOffensivePurge(unit, units, roundEndAtMs)
    : canDefensiveCleanse(unit, dispelType);
}

/**
 * Returns true if the unit can actually perform an offensive purge, accounting for
 * talent gating (DH Consume Magic) and pet requirements (Warlock Felhunter).
 */
/** Grimoire of Sacrifice: the warlock's buff, and the shadow damage it
 * adds to their spells */
const GRIMOIRE_OF_SACRIFICE_AURA_ID = "196099";
const GRIMOIRE_OF_SACRIFICE_DAMAGE_ID = "196100";

export function canOffensivePurge(
  unit: ICombatUnit,
  /** the round's units, for the warlock's pet (`warlockRanPurgePet`); absent
   *  = the pets the warlock's own pet casts name */
  units?: Iterable<ICombatUnit>,
  /** the round's end (`roundEndMs`): a warlock's pet first seen past it is
   *  not this round's (`warlockPetChronology`, pipeline T484); absent = no
   *  cut */
  roundEndAtMs?: number,
): boolean {
  // B139: some specs gain an offensive purge only from a PvP talent — Preservation Evoker has no baseline
  // offensive purge (Naturalize is a defensive ally-dispel), but Scouring Flame gives Fire Breath one.
  if (hasOffensivePurgeTalent(unit.info?.pvpTalents)) return true;
  if (!OFFENSIVE_PURGERS.has(unit.spec)) return false;

  const specIdNum = parseInt(unit.spec, 10);
  const talentTreeIds = getSpecTalentTreeSpellIds(specIdNum);
  const talentedIds = talentsOf(unit)
    ? getPlayerTalentedSpellIds(specIdNum, talentsOf(unit)!)
    : null;
  const hasCombatantInfo = unit.info !== undefined;
  // castSpellIds is computed lazily (only when talentedIds is null) to avoid iterating
  // potentially thousands of cast events on the hot path where COMBATANT_INFO is present.
  let castSpellIds: Set<string> | null = null;
  const getCastSpellIds = () => {
    if (castSpellIds === null) castSpellIds = unitCastSpellIds(unit);
    return castSpellIds;
  };

  // DH: Consume Magic is talent-gated; Hunters: Tranquilizing Shot (F-P5),
  // the same reading.
  const gateId = DH_SPECS.has(unit.spec)
    ? CONSUME_MAGIC_SPELL_ID
    : HUNTER_SPECS.has(unit.spec)
      ? TRANQUILIZING_SHOT_SPELL_ID
      : null;
  if (gateId !== null && talentTreeIds.has(gateId)) {
    if (talentedIds !== null && !talentedIds.has(gateId)) return false;
    if (
      talentedIds === null &&
      hasCombatantInfo &&
      !getCastSpellIds().has(gateId)
    )
      return false;
  }

  // Warlock: Devour Magic requires an active Felhunter pet.
  // Summon Felhunter (30146) is in the talent tree; if the player has talent data and didn't
  // take it, they likely have a different pet. Fall back to cast evidence for the summon.
  if (WARLOCK_SPECS.has(unit.spec)) {
    // the pet the log shows decides (the roster's predicate): a Sayaad /
    // Felguard / Imp warlock has no Devour Magic, whatever the talent says
    const purgePet = warlockRanPurgePet(unit, units, roundEndAtMs);
    if (purgePet !== undefined) return purgePet;
    // no pet logged and Grimoire of Sacrifice in use (its aura 196099, or
    // its damage 196100): the demon was sacrificed, and a sacrificed demon
    // lends no Devour Magic (fact4 D37, 4dee936a: the warlock's only Command
    // Demon press was the sacrificed Imp's Singe Magic, and the prompt read
    // "CAN offensive purge")
    if (
      (unit.auraEvents ?? []).some(
        (a) => a.spellId === GRIMOIRE_OF_SACRIFICE_AURA_ID,
      ) ||
      (unit.damageOut ?? []).some(
        (d) => d.spellId === GRIMOIRE_OF_SACRIFICE_DAMAGE_ID,
      )
    )
      return false;
    if (talentTreeIds.has(SUMMON_FELHUNTER_SPELL_ID)) {
      if (talentedIds !== null && !talentedIds.has(SUMMON_FELHUNTER_SPELL_ID)) {
        // Didn't take Summon Felhunter talent — check cast evidence as final fallback
        // (they may have summoned it before the match started, so cast may not appear)
        if (!getCastSpellIds().has(SUMMON_FELHUNTER_SPELL_ID)) return false;
      }
    }
  }

  return true;
}

/**
 * DISPEL_TYPE_FALLBACK tombstone (emptied 2026-07-25 on two lines of
 * evidence): it used to hold 8 hand-written "confirmed dispellable in
 * practice" entries (Blind / Paralysis / Quaking Palm / Freezing Trap 203337 /
 * Intimidating Shout ×3 / Incapacitating Roar). Audit result: all 8 were
 * (a) dispelType null in the official DB2 data, and (b) never once observed
 * being dispelled across the 1245-match corpus.
 * Freezing Trap's **real aura id 3355** is officially Magic and does have
 * corpus evidence.
 *
 * 2026-08-19 correction to a stale claim: this note used to call 203337 "a
 * dead id that never appears in aura events". Measured on the current corpus
 * that is FALSE — 203337 IS the aura a Diamond-Ice (203340) hunter's trap
 * lands (249 applications / 0 dispels vs 3355's 1,949 / 218; Detainment's
 * Imprison behaves identically: 221527 101/0 vs 217832's 574/67, zero mixed
 * rows). The 2026-07-25 DECISION stands for the right reason though: 203337
 * must not be in any dispellable-fallback because the talented variant is
 * officially dispelType=None and behaviorally never dispelled — the official
 * per-variant ids handle the user's "钻石寒冰/拘禁版不可驱" intel with no
 * caster-talent gate needed (pinned by dispelVerdicts.test.ts).
 *
 * Conclusion: the official dispelType is the complete predicate;
 * no hand-maintained layer remains. */
const DISPEL_TYPE_FALLBACK: Record<string, DispelType> = {};

/**
 * Returns the dispel type for a spell ID from game data, or null if the spell
 * cannot be dispelled.
 *
 * Exported 2026-08-18: this is THE "is this debuff removable, and by which
 * cleanse" predicate, and #20's layer-2 (priority/worth) work needs to ask the
 * same question from outside this module. Copying `spellEffectData[id]
 * ?.dispelType` at a second call site would silently drop whatever this
 * function grows next (it already carries the DISPEL_TYPE_FALLBACK tombstone,
 * empty since 2026-07-25) — exactly the shared-predicate failure CLAUDE.md is
 * about.
 */
export function getDispelType(spellId: string): DispelType | null {
  const type = officialDispelType(spellId);
  if (type !== null) return type;
  // Fall back to our curated map for CC spells missing from spellEffects.json.
  return DISPEL_TYPE_FALLBACK[spellId] ?? null;
}

function buildTeamDispelTypes(friends: ICombatUnit[]): Set<DispelType> {
  const types = new Set<DispelType>();
  for (const unit of friends) {
    for (const type of ALL_DISPEL_TYPES) {
      if (canDefensiveCleanse(unit, type)) types.add(type);
    }
  }
  return types;
}

/** Returns which friendly units can remove each dispel type. */
function buildTeamDispelCapability(
  friends: ICombatUnit[],
  units?: readonly ICombatUnit[],
): Map<DispelType, ICombatUnit[]> {
  const map = new Map<DispelType, ICombatUnit[]>();
  const add = (type: DispelType, unit: ICombatUnit) => {
    const list = map.get(type) ?? [];
    list.push(unit);
    map.set(type, list);
  };
  for (const unit of friends) {
    for (const type of ALL_DISPEL_TYPES) {
      if (canDefensiveCleanse(unit, type) || (type === "Magic" && holdsGrimoireImpLord(unit, units)))
        add(type, unit);
    }
  }
  return map;
}

export interface IDispelEvent {
  timeSeconds: number;
  dispelSpellId: string;
  dispelSpellName: string;
  removedSpellId: string;
  removedSpellName: string;
  sourceName: string;
  sourceSpec: string;
  targetName: string;
  targetSpec: string;
  priority: DispelPriority;
  hasDispelPenalty: boolean;
  penaltyDescription?: string;
  /** Damage taken by the dispeller in the 4s after the dispel (only set when hasDispelPenalty) */
  penaltyDamageTaken?: number;
  /** Damage taken by the dispeller in the 4s before the dispel — baseline context */
  penaltyDamageBaseline?: number;
  isSpellSteal: boolean;
  /** True when the dispel was performed by a pet/NPC merged into the player's actionOut (e.g. Warlock Felhunter Devour Magic, Imp Singe Magic). */
  isPetDispel: boolean;
  /** The summon's own unit id when `isPetDispel` (F15 R2) — what the line
   * names it as (`summonKindOf`: pet / guardian / totem). */
  summonUnitId?: string;
  /** deliberate = a cast produced it; proc = passive trigger (Cleanse the
   * Weak …); rider = side effect of a movement/form action. One predicate,
   * utils/dispelKind.ts — the desktop counts and the prompt fold read this. */
  dispelKind: DispelKind;
  /** pipeline T191: the delayed repeat of an earlier press
   * (`dispelIsDelayedRepeat` — Improved Spellsteal's re-steal as its debuff
   * ends): no press of its own at this instant, so a line naming "the press
   * at T" never cites it. Absent otherwise. */
  delayedRepeat?: true;
  /** A `rider` whose own source logged the cast of the dispelling spell at
   * the removal (`dispelCameWithOwnCast`), or (fact2 C5) any non-deliberate
   * removal its source made with a press of another button at that instant
   * (`dispelRodeOwnPress`: Phantasm on Fade): a side effect of a press, which
   * the [MINOR DISPELS] fold must not call passive. Absent otherwise. */
  riderOfOwnCast?: true;
  /** B13e, our purges of a Magic buff only: how many purgeable buffs
   * (`purgeableBuffIntervals`) were on the target at the removal, the
   * removed one included. Absent when the removed aura is not one (an
   * enrage, an immunity a scoped tool took) or the count came out 0. */
  purgeableOnTarget?: number;
  wasFatal?: boolean;
  fatalUnitName?: string;
  fatalUnitSpec?: string;
  backlashCcSpellId?: string;
  /** T489 (ruling R124), `summonTargetDispels` only: the removal came off a
   * summon (pet, guardian, totem, a wall unit) — its unit id, the player it
   * belongs to, and whether that player and the remover are on the
   * summary's friendly side. */
  targetSummonUnitId?: string;
  targetOwnerName?: string;
  targetOwnerFriendly?: boolean;
  sourceFriendly?: boolean;
}

export interface IMissedCleanseWindow extends Pick<ICleanseWindowRef, "spentOrdinary" | "actionableRemovals"> {
  /** Who ended the control, even when only a teammate could act earlier. */
  actualRemoverId?: string;
  /** Later opportunities prevent a false denial without changing the team clock. */
  laterDispellerIds?: readonly string[];
  /** Missing positions could have concealed a full opportunity. */
  unknownReachIds?: readonly string[];
  /** R242 (T679): the Reverse Magic holders who could use it on this
   * window (`reverseMagicReadyField`); absent = no holder among the
   * dispellers */
  reverseMagicReadyIds?: string[];
  timeSeconds: number;
  durationSeconds: number;
  targetName: string;
  targetSpec: string;
  spellName: string;
  spellId: string;
  priority: DispelPriority;
  dispelType: DispelType; // always set; null case is filtered before pushing
  /** Damage the target took in the first POST_CC_PRESSURE_WINDOW_S seconds after CC was applied
   * (`sumLandedPressure`: landed hits, same-side redistribution left out) */
  postCcDamage: number;
  /** What its shields ate in that same window (`sumAbsorbedPressure`). A
   * separate figure beside `postCcDamage`, which stays landed for #39's
   * consequence gate (fact7 D70, 6ac699c9 0:25: 0 landed, 272k absorbed). */
  postCcAbsorbed?: number;
  /** BACKLOG #39 (user ruling A, 2026-08-25): true when this window's a-priori
   * tier said Critical but the measured consequence was zero (no damage in the
   * pressure window, target survived) and it was therefore demoted to High.
   * Kept visible so scans can count "would-have-been Critical" directly. */
  consequenceDemoted?: boolean;
  /** True if the healer who could remove this dispelType had their cleanse on CD */
  cleanseWasOnCD: boolean;
  /** …and whether it was is not known: no line says so (`untold`) */
  cdUntold?: true;
  cdBurnedOn?: {
    spellName: string;
    priority: DispelPriority;
    secondsBefore: number;
  };
  /** Feasibility gate b+c (user-decided 2026-08-02): hard-CC/silence auras ∪
   * kick lockout. True when every dispeller capable of this cleanse had free
   * time < the reaction threshold (MISSED_CLEANSE_THRESHOLD_S) inside the
   * window — you can't cleanse while CC'd/locked out, so it isn't a miss. */
  dispellersLockedOut: boolean;
  /** Seconds of the window during which every capable dispeller was unable to
   * cast — the intersection the gate above reads (`dispellersBlockedMsInWindow`);
   * absent when there is no dispeller. Facts only (work order 2026-10-14c #12). */
  dispellersBlockedS?: number;
  /** whether anyone could have dispelled it at all is not told (`untold`):
   * no line and no count is made of it */
  untold?: true;
  /** …nor whether they were locked out of it */
  lockUntold?: true;
  /** with the action stack on: `freedomUnproven`, unit ids */
  freedomUnproven?: string[];
  /** …the dispellers who could not have done it by themselves, unit ids
   * (`notAloneIds`) */
  notAloneIds?: string[];
  /** WO3 #11: how long the TARGET itself could not press its own
   * self-removal (`SELF_REMOVAL_BY_TYPE`) inside the window — facts only;
   * absent when the type has no self-removal. */
  targetSelfBlockedS?: number;
  /** the same per self-removal button (`SELF_REMOVAL_BY_TYPE`), seconds */
  targetSelfBlockedSById?: Record<string, number>;
  /** The target was charmed (Mind Control, `charmedThrough`) for the
   * window: only a friendly offensive purge could remove anything on them
   * (`canRemoveFrom`). Absent on hand-built fixtures = false. */
  targetCharmed?: boolean;
  /** Triage missed-cleanse F-C13 (ruling A44 = A): English names of the
   * backlash debuffs (`getDispelPenalty`) of the same dispel type on the
   * target when the CC landed — a cleanse would have removed them too and
   * the dispeller would eat the penalty. A fact, never an exemption. */
  coRemovesBacklash?: string;
  /** F-C4 (A39 = B): the signed 08-19 cell, after DR and U6's zero-damage
   * demotion — replaces `priority` for both rendering and menu admission.
   * Absent for ids with no signed row (they keep the legacy tier). */
  worth?: DispelWorth | HealerCell;
  /** Feasibility gate a (tri-state): true = at least one dispeller was in
   * reach during the reaction window (≤40 yd and LoS not false); false =
   * position data exists and nobody was in reach; null = no position data, so
   * **do not change the verdict** (treating "no data" as infeasible would
   * swallow all coaching on non-advanced corpus logs). */
  losReachable: boolean | null;
  /** fact7 D66: with `losReachable` false, the first second a dispeller was
   * in reach later in the window. The gate stays the reaction window's; this
   * is what the line says of the rest (`laterReachSeconds`). */
  reachFromSeconds?: number;
  /** Value gate d: the target's DR category was fully fresh at the time, and
   * within DR_CHAIN_LOOKAHEAD_S after the window ended they ate another CC of
   * the same category — dispelling here likely trades into a full-duration
   * chain, so the annotation softens to a cautious suggestion, not a block. */
  drChainRisk: boolean;
  /** DISPEL-002 (2026-08-06, signal-expansion batch 1, design:
   * docs/superpowers/specs/2026-08-07-signal-expansion-batch1-design.md): set
   * ONLY on entries in `IDispelSummary.lateCleanseWindows` — a cleanse DID
   * eventually land on this CC, but the apply→dispel latency was long enough
   * to matter (>= MISSED_CLEANSE_THRESHOLD_S). Undefined on every entry of
   * `missedCleanseWindows` (the "never cleansed" array), which is unaffected
   * by this addition. */
  lateDispelSeconds?: number;
}

export interface ICCEfficiencyStat {
  targetName: string;
  targetSpec: string;
  /** Critical + High CC windows applied by enemies (that the team could have cleansed) */
  totalCCWindows: number;
  /** CC windows dispelled quickly (< threshold) or explicitly dispelled by a teammate */
  cleanseCount: number;
  /** CC windows that lasted > threshold without a friendly dispel; none, like
   * the rate, where one of them turns on what nothing is said of (`untold`) */
  missedCount?: number;
  /** CC windows that ended because of incoming damage (SPELL_AURA_BROKEN_SPELL), not dispelled */
  brokenCount: number;
  /** cleanseCount / (cleanseCount + missedCount), ignoring broken-by-damage windows */
  cleanseRate?: number;
}

export interface IMissedPurgeWindow {
  timeSeconds: number;
  /** How long the buff sat uncontested inside the round: to its removal, or
   * to the round's end (`roundEndMs`) when it was still up then — never past
   * it. */
  durationSeconds: number;
  enemyName: string;
  enemySpec: string;
  spellName: string;
  spellId: string;
  priority: DispelPriority;
  /** with the action stack on: whose purge the window says was in hand */
  heldBy?: IHeldPurge[];
  /** B13e: how many purgeable buffs (`purgeableBuffIntervals`) were on the
   * enemy when this one went up, this one included. Absent for a buff only a
   * scoped tool answers (not a Magic purge target) or when the count is 0. */
  purgeableOnTarget?: number;
  /** True if all eligible purgers had their purge ability on CD at the start of the miss window */
  purgeWasOnCD: boolean;
  /** …and whether it was, or when it came back, is not known: no line says
   * so, and nobody is charged (`untold`) */
  cdUntold?: true;
  /** F-P7: when the team's purge came back (match seconds), only when it
   * was on cooldown at application. */
  purgeReadyAtSeconds?: number;
  /** What the purger last used their ability on before the miss (only set when purgeWasOnCD) */
  cdBurnedOn?: {
    spellName: string;
    priority: DispelPriority;
    secondsBefore: number;
  };
  /**
   * True if friendly team was under meaningful pressure during the miss window.
   * Uses role-aware getPressureThreshold (post B8 fix).
   */
  teamUnderPressure: boolean;
  /** True when the missed purge fell inside a friendly kill window (offensiveWindows intersection).
   *  Optional: only set when annotateMissedPurgesWithKillWindows has run. */
  duringKillWindow?: boolean;
  /** …and what that window stands on (`IOffensiveWindow.defensesDown`) */
  killWindowDefensesDown?: AccusedButton[];
  /** Feasibility gate b+c (same treatment as the cleanse side): every eligible
   * purger was hard-CC'd/kick-locked down to free time < the reaction
   * threshold. */
  purgersLockedOut: boolean;
  /** …is not told (`untold`) */
  lockUntold?: true;
  /** …nor, at all, whether any of them could have: no line is made of it */
  untold?: true;
  /** fact2: seconds of the window during which every purger the gate above
   * asks was unable to cast (`dispellersBlockedMsInWindow`, the gate's own
   * intersection) — the exemption prints it, so "CC'd/locked out" is a
   * measured share, not a bare claim. Absent when there is no purger. */
  purgersBlockedS?: number;
  /** Feasibility gate a (tri-state, same semantics as the cleanse side). */
  losReachable: boolean | null;
  /** Same as the cleanse side's. */
  reachFromSeconds?: number;
  /** The reach facts leave a CD-gated purger out (`isCdGatedPurger`: below
   * Critical it is not asked, on any fact of the window), so the line's subject
   * is the purgers without a cooldown (user ruling 2026-10-31, D66: 233
   * `no purger had…` lines on the 605, a Hunter in reach of the buff). */
  cdGatedPurgerLeftOut?: boolean;
  /**
   * P-P5b = C: friends whose SCOPED removal answers this buff (Shattering
   * Throw on an immunity shield) and who were
   * not locked out for the whole window — each with ITS OWN feasibility, read
   * off its tool's cooldown and reach. The window-level facts above stay the
   * general Magic purgers' whenever one carried the window; a window no
   * general purger carried lives in `scopedMissedPurgeWindows`, its
   * window-level facts the scoped holders'.
   */
  scopedPurgers?: IScopedPurgerFacts[];
  /** Set by `missedPurgesFor`: the removal the asked-about player holds for
   *  this buff when it is a scoped one. */
  viaScopedTool?: Pick<
    IScopedPurgeTool,
    "name" | "scope" | "note" | "castSeconds"
  >;
}

/** One purger's button in a missed-purge window. */
export interface IHeldPurge {
  holderId: string;
  spellId: string;
  name: string;
  /** in hand at the application and free to press, by the action stack alone */
  proven: boolean;
  /** `AccusedButton.alone` (`notAloneIds`) */
  alone?: false;
}

export interface IScopedPurgerFacts {
  /** whether its tool was back is not known (`untold`) */
  cdUntold?: true;
  purgerName: string;
  tool: Pick<IScopedPurgeTool, "name" | "scope" | "note" | "castSeconds">;
  /** when the tool came back, only when it was on cooldown at application */
  purgeReadyAtSeconds?: number;
  lockedOut: boolean;
  /** fact2: the seconds `lockedOut` measured (`purgersBlockedS`, this purger
   * and its tool alone) */
  blockedS?: number;
  losReachable: boolean | null;
  reachFromSeconds?: number;
}

/**
 * The missed-purge windows `unit` itself could have answered, with the
 * feasibility facts that apply to IT (Value-Gate feasibility: "could the
 * player have done it"). A general purger keeps the team's windows exactly as
 * they are; a player who holds only a scoped removal gets the windows that
 * tool covers, judged on that tool's cooldown and reach.
 */
export function missedPurgesFor(
  unit: ICombatUnit,
  summary: Pick<
    IDispelSummary,
    "missedPurgeWindows" | "scopedMissedPurgeWindows"
  >,
  /** the round's units, for a warlock's pet (`canOffensivePurge`; codex
   * 20-F15-29: the header and this list read different pets) */
  units?: Iterable<ICombatUnit>,
  /** the round's end, for the same (`canOffensivePurge`) */
  roundEndAtMs?: number,
): IMissedPurgeWindow[] {
  const told = (ws: IMissedPurgeWindow[] | undefined) =>
    ws?.some((w) => w.untold) ? ws.filter((w) => !w.untold) : (ws ?? []);
  if (canOffensivePurge(unit, units, roundEndAtMs))
    return told(summary.missedPurgeWindows);
  return [
    ...told(summary.missedPurgeWindows),
    ...told(summary.scopedMissedPurgeWindows),
  ]
    .sort((a, b) => a.timeSeconds - b.timeSeconds)
    .flatMap((w) => {
      const mine = w.scopedPurgers?.find((p) => p.purgerName === unit.name);
      if (!mine) return [];
      const {
        purgeReadyAtSeconds: _teamReadyAt,
        cdBurnedOn: _teamBurn,
        purgersBlockedS: _teamBlocked,
        cdUntold: _teamCdUntold,
        reachFromSeconds: _teamReachFrom,
        ...rest
      } = w;
      return [
        {
          ...rest,
          purgeWasOnCD: mine.purgeReadyAtSeconds !== undefined,
          ...(mine.cdUntold && { cdUntold: true as const }),
          ...(mine.purgeReadyAtSeconds !== undefined
            ? { purgeReadyAtSeconds: mine.purgeReadyAtSeconds }
            : {}),
          purgersLockedOut: mine.lockedOut,
          ...(mine.blockedS !== undefined
            ? { purgersBlockedS: mine.blockedS }
            : {}),
          losReachable: mine.losReachable,
          ...(mine.reachFromSeconds !== undefined
            ? { reachFromSeconds: mine.reachFromSeconds }
            : {}),
          viaScopedTool: mine.tool,
        },
      ];
    });
}

/**
 * The length a missed-purge line states for its window — `unpurged for Ns`,
 * the window's seconds rounded. One formatter for the two lines that print
 * it: `[MISSED PURGE OPPORTUNITY]` (`emitCleanseEntries`) and the note the
 * owner's qualifying miss leaves on an `[ENEMY BUFF]` / `[ENEMY CD]` line
 * (`foldMissedPurges`).
 *
 * The window ends at or before the round's end (`roundEndMs`), and the line
 * it prints on starts in the application's second (`fmtTime` floors), so on
 * the render grid start + N is at most ONE second past the round-end second
 * — what `checkUnpurgedWithinRound` holds every such line to.
 */
export function unpurgedForText(
  w: Pick<IMissedPurgeWindow, "durationSeconds">,
): string {
  return `unpurged for ${Math.round(w.durationSeconds)}s`;
}
/** `unpurgedForText`, read back: 1 = the whole seconds it printed. */
export const UNPURGED_FOR_RE_SRC = String.raw`unpurged for (\d+)s`;

/** Marks missed purges that fell inside a friendly kill window — with the
 * windows read more than one way (`IKillWindowsTold.ways`), in each of them.
 * Mutates in place;
 *  kept separate from reconstructDispelSummary so its signature (and all call sites) stay unchanged. */
export function annotateMissedPurgesWithKillWindows(
  missedPurgeWindows: IMissedPurgeWindow[],
  ...ways: ReadonlyArray<
    ReadonlyArray<{
      fromSeconds: number;
      toSeconds: number;
      defensesDown?: AccusedButton[];
    }>
  >
): void {
  for (const miss of missedPurgeWindows) {
    const insideOf = ways.map((windows) =>
      windows.filter(
        (w) =>
          miss.timeSeconds >= w.fromSeconds && miss.timeSeconds < w.toSeconds,
      ),
    );
    miss.duringKillWindow = insideOf.every((inside) => inside.length > 0);
    if (!miss.duringKillWindow) continue;
    const inside = insideOf.flat();
    // one window that is shown is enough
    const shown =
      inside.find((w) => w.defensesDown?.every((b) => b.proven)) ?? inside[0];
    if (shown?.defensesDown) miss.killWindowDefensesDown = shown.defensesDown;
  }
}

export interface IDispelSummary {
  /** Our team removed debuffs from our allies */
  allyCleanse: IDispelEvent[];
  /** Our team purged / spell-stole buffs from enemies */
  ourPurges: IDispelEvent[];
  /** Enemies stripped buffs from our team */
  hostilePurges: IDispelEvent[];
  missedCleanseWindows: IMissedCleanseWindow[];
  /** DISPEL-002 (2026-08-06, signal-expansion batch 1): windows where a
   * Critical/High CC WAS eventually cleansed, but late (>=
   * MISSED_CLEANSE_THRESHOLD_S apply→dispel latency). A separate array on
   * purpose — matchTimeline.ts's [UNCLEANSED DEBUFF] narration and the
   * desktop dispel dashboard's missed count both read `missedCleanseWindows`
   * verbatim and must keep treating it as "never cleansed"; folding late
   * dispels into that array would make them narrate a cleanse that did
   * happen as one that never did. Only candidateFindings.ts's
   * `missedCleanseEvents` consumes this field (concatenated with
   * `missedCleanseWindows` before the type/cap/sort pipeline). */
  lateCleanseWindows: IMissedCleanseWindow[];
  ccEfficiency: ICCEfficiencyStat[];
  /** Critical/High magic buffs on enemies that sat >3s while we had an offensive purger */
  missedPurgeWindows: IMissedPurgeWindow[];
  /**
   * P-P5b = C: windows NO general purger carried — only a scoped removal
   * (Shattering Throw on an immunity shield) could have answered. A separate
   * array on purpose, the `lateCleanseWindows` reasoning: every reader of
   * `missedPurgeWindows` (the desktop dispel dashboard and mistakes card, the
   * retired missed-purge candidate) keeps exactly the universe it had; only
   * the timeline's owner view (`missedPurgesFor`) reads this one. Optional so
   * hand-built summaries need not carry it.
   */
  scopedMissedPurgeWindows?: IMissedPurgeWindow[];
  /**
   * T489 (GH #258 A3, user ruling R124 2026-12-02 「写出来，不进统计」):
   * removals off a SUMMON of a rostered player (51cdd502 0:37: a Mass Dispel
   * took Ice Wall off the enemy mage's wall unit), by either side. They were
   * in no bucket. A separate array on purpose, the `lateCleanseWindows`
   * reasoning: every reader of the three buckets above — the counts, the
   * missed-purge accounting, the [PURGE] / [CLEANSE] lines — keeps exactly
   * the universe it had; only [MINOR DISPELS] prints these, naming the
   * summon. Optional so hand-built summaries need not carry it.
   */
  summonTargetDispels?: IDispelEvent[];
}

/**
 * Buffs whose purge value depends on the OWN team's composition rather than on
 * the buff itself (2026-08-13 user ruling): "Blessing of Freedom's priority
 * depends on the matchup — all-melee slugfest, it does not matter; put a hunter
 * or a mage on our side and the enemy's Freedom becomes high priority."
 *
 * Modelled as a gate rather than a fixed tier: the buff keeps its normal
 * priority when our side actually has a spec whose pressure comes from kiting
 * (snares/roots), and drops to Low — i.e. never a missed-purge finding — when
 * it does not. The spec list starts at the two the user named; extend it with
 * evidence, not impressions.
 */
const SNARE_DEPENDENT_SPECS = new Set<CombatUnitSpec>([
  CombatUnitSpec.Hunter_BeastMastery,
  CombatUnitSpec.Hunter_Marksmanship,
  CombatUnitSpec.Hunter_Survival,
  CombatUnitSpec.Mage_Arcane,
  CombatUnitSpec.Mage_Fire,
  CombatUnitSpec.Mage_Frost,
]);
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const COMP_DEPENDENT_PURGE_TARGETS = new Set<string>([
  "1044", // Blessing of Freedom
]);

/** Does our own team contain a spec whose game plan needs the enemy slowed? */
function ownTeamNeedsSnares(ownTeam: readonly ICombatUnit[]): boolean {
  return ownTeam.some((u) => SNARE_DEPENDENT_SPECS.has(u.spec));
}

/** The tier of a dispel that HAPPENED (the [ENEMY CLEANSE] / [PURGE] line's
 * pick): `getPriority`, with a disarm raised to High. */
export function removedDispelPriority(spellId: string): DispelPriority {
  return SPELLS[spellId]?.type === "disarms" ? "High" : getPriority(spellId);
}

/** Exported for tests only: the comp-dependent gate is a ruling that must be
 * pinned directly, not inferred from a whole-summary assertion. */
export function purgePriorityForTest(
  spellId: string,
  ownTeam?: readonly ICombatUnit[],
): DispelPriority {
  return getPriority(spellId, ownTeam);
}

/**
 * BACKLOG #39 — user ruling A (2026-08-25): a Critical missed/late-cleanse
 * accusation must be backed by an actual consequence. The a-priori tier
 * (getPriority: dispellability × comp) answers "how bad COULD this be"; on the
 * paired video corpus 22 of 125 Critical windows (17.6%) measured ZERO
 * follow-up damage — one in five of the coach's sternest accusations was
 * about a moment that cost nothing. Ruling A: Critical requires
 * postCcDamage > 0 OR the target dying around the window; otherwise demote
 * one tier to High (the habit is still worth a mention — B's concern — it
 * just no longer leads).
 *
 * postCcDamage is the damageIn sum over POST_CC_PRESSURE_WINDOW_S (the same
 * field the corpus measurement used). Note it deliberately excludes absorbed
 * pressure for now — same basis as the 22/125 baseline; folding
 * incomingPressure in would change the ruling's evidence base and is a
 * separate call. Since triage missed-cleanse F-C1 (2026-10-06) the sum is
 * `sumLandedPressure`: the same landed rows minus same-side redistribution
 * (`REDISTRIBUTION_DAMAGE_IDS`, user ruling A22 = B) — a teammate's Void
 * Leech is not a consequence of the missed dispel. The 22/125 baseline was
 * measured on the unfiltered sum.
 */
export function consequenceGatedPriority(
  priority: DispelPriority,
  postCcDamage: number,
  targetDied: boolean,
): { priority: DispelPriority; consequenceDemoted: boolean } {
  if (priority === "Critical" && consequenceDemotes(postCcDamage, targetDied)) {
    return { priority: "High", consequenceDemoted: true };
  }
  return { priority, consequenceDemoted: false };
}

/** #39's consequence test, one predicate for the legacy tier and the signed
 *  cell: no damage after the CC landed and the target did not die. */
export function consequenceDemotes(
  postCcDamage: number,
  targetDied: boolean,
): boolean {
  return !(postCcDamage > 0) && !targetDied;
}

/**
 * The signed 08-19 cell a window renders and is admitted by (triage
 * missed-cleanse F-C4; user rulings 2026-09-30: A39 = B, U4 = B-all, U6).
 * A `must` cell renders one tier down (`worth`) when #39's consequence test
 * says nothing came of it — the legacy Critical → High rule carried onto the
 * signed tier. worth / situational never demote.
 */
export function consequenceGatedWorth(
  cell: DispelWorth | HealerCell,
  postCcDamage: number,
  targetDied: boolean,
): { worth: DispelWorth | HealerCell; demoted: boolean } {
  return cell === "must" && consequenceDemotes(postCcDamage, targetDied)
    ? { worth: "worth", demoted: true }
    : { worth: cell, demoted: false };
}

/** #39: did the CC'd target die during the CC or its pressure window (+ the
 * pressure window's own span past removal)? Death linkage keeps Critical even
 * at zero damage — a kill secured by the CC itself. */
function targetDiedAround(
  unit: { deathRecords?: Array<{ timestamp: number }> },
  applyTs: number,
  removalTs: number,
): boolean {
  const endMs = Math.max(removalTs, applyTs + POST_CC_PRESSURE_WINDOW_S * 1000);
  return (unit.deathRecords ?? []).some(
    (d) => d.timestamp >= applyTs && d.timestamp <= endMs,
  );
}

function getPriority(
  spellId: string,
  /** Our own team; only consulted for COMP_DEPENDENT_PURGE_TARGETS. Omitted by
   * the call sites that judge a purge that ALREADY happened (there the buff's
   * intrinsic tier is what matters, not whether we should have gone for it). */
  ownTeam?: readonly ICombatUnit[],
): DispelPriority {
  if (
    ownTeam !== undefined &&
    COMP_DEPENDENT_PURGE_TARGETS.has(spellId) &&
    !ownTeamNeedsSnares(ownTeam)
  )
    return "Low";

  // WoW-flagged major defensives take precedence
  if (BIG_DEFENSIVE_IDS.has(spellId) || EXTERNAL_DEFENSIVE_IDS.has(spellId))
    return "Critical";

  const spell = SPELLS[spellId];
  if (!spell) return "Low";

  switch (spell.type) {
    case "cc":
    case "immunities":
      return "Critical";
    case "roots":
    case "immunities_spells":
    case "buffs_offensive":
    case "debuffs_offensive":
    case "buffs_defensive":
      return "High";
    case "buffs_other":
      return "Medium";
    default:
      return "Low";
  }
}

/**
 * Returns true if the given CC windows (sorted by start) cover every millisecond of [start, end].
 */
function isWindowFullyCovered(
  ccWindows: Array<{ from: number; to: number }>,
  start: number,
  end: number,
): boolean {
  const relevant = ccWindows.filter((w) => w.from <= end && w.to >= start);
  if (relevant.length === 0) return false;
  relevant.sort((a, b) => a.from - b.from);
  let covered = start;
  for (const w of relevant) {
    if (w.from > covered) return false; // gap — purger was free
    covered = Math.max(covered, w.to);
    if (covered >= end) return true;
  }
  return covered >= end;
}

// `buildCannotCastIntervals` (cast-blocking auras ∪ kick lockouts) moved to
// utils/cannotCastIntervals.ts on 2026-09-02 so healingGaps.ts consumes the
// same predicate (BACKLOG #38 (e)); the gate b+c semantics are unchanged.

export interface IHardCastOccupancy {
  /** ms of [windowStart, windowEnd] spent inside the unit's own hard casts */
  occupiedMs: number;
  /** true when a counted cast STARTED before the window opened — the player
   * was already committed when the thing-to-react-to happened ("couldn't"),
   * as opposed to starting a cast after it ("chose otherwise"). */
  startedBeforeWindow: boolean;
  /** spellName of every counted cast, in order (duplicates preserved) */
  spellNames: string[];
}

/**
 * #34(b2) 2026-08-23: how much of [windowStartMs, windowEndMs] the unit spent
 * committed to its OWN hard casts. buildCannotCastIntervals above models
 * "the enemy kept you from acting" (CC + kick lockouts); this models the
 * complementary "you had already committed your GCD yourself" — the two must
 * stay disjoint, so a cast interval is cut at the earliest of:
 *   (a) its spell's next CAST_SUCCESS (the cast completed),
 *   (b) any next CAST_START (you cannot channel two bars at once),
 *   (c) the start of a cannot-cast interval (the cast broke; from that
 *       instant the time belongs to buildCannotCastIntervals, not here).
 * A start with none of these observed (cancel with no signal / log end) is
 * dropped rather than guessed — this quantity is a lower bound; instants
 * never emit CAST_START and are invisible to it by design.
 *
 * Returns null when the parse carries no castStartEvents field (old
 * archives): "unknown", never "was idle" — tri-state iron rule.
 *
 * If a feasibility gate on this quantity is ever adopted (#34(b2) question
 * ②), it MUST consume this export — do not restate the predicate.
 */
/** Longest bar a player can be committed to (empowers and long hardcasts
 * are ≤ ~5 s at base; 12 s leaves room for pushback and slow-cast effects). */
const HARD_CAST_MAX_MS = 12_000;

export function hardCastOccupancyWithin(
  unit: ICombatUnit,
  enemyIds: Set<string>,
  windowStartMs: number,
  windowEndMs: number,
  failedCasts?: ReadonlyArray<{ spellId: string; ms: number }>,
): IHardCastOccupancy | null {
  const bars = hardCastBarsWithin(
    unit,
    enemyIds,
    windowStartMs,
    windowEndMs,
    failedCasts,
  );
  if (bars === null) return null;
  const out: IHardCastOccupancy = {
    occupiedMs: 0,
    startedBeforeWindow: false,
    spellNames: [],
  };
  for (const b of bars) {
    out.occupiedMs +=
      Math.min(b.to, windowEndMs) - Math.max(b.from, windowStartMs);
    if (b.from < windowStartMs) out.startedBeforeWindow = true;
    out.spellNames.push(b.spellName);
  }
  return out;
}

/** One counted bar of `hardCastBarsWithin` (overlapping the window). */
export interface IOccupancyInterval {
  from: number;
  to: number;
  spellId: string;
  /** English (F-C17: the log's localized name leaked into the facts) */
  spellName: string;
}

/** `hardCastOccupancyWithin`'s bars, each as an interval; null when the unit
 *  carries no cast-start stream. */
function hardCastBarsWithin(
  unit: ICombatUnit,
  enemyIds: Set<string>,
  windowStartMs: number,
  windowEndMs: number,
  /** Reliability audit A5 (2026-09-25): the unit's own SPELL_CAST_FAILED
   * (absolute ms, from the raw stream). A same-spell failure after a bar
   * started, with no same-spell success before the next bar, is that bar
   * being cancelled (moved, juked, interrupted) — 7c598eeb r0: Holy Fire
   * started 5.99 and failed "interrupted" at 6.19, yet the bar was counted
   * as running through the 9.18–14.78 Mind Control window ("you were mid
   * hard cast", preCommitted=yes). Absent = the pre-A5 cuts only. */
  failedCasts?: ReadonlyArray<{ spellId: string; ms: number }>,
): IOccupancyInterval[] | null {
  const starts = unit.castStartEvents;
  if (!Array.isArray(starts)) return null;
  if (windowEndMs <= windowStartMs || starts.length === 0) return [];
  const cutters = buildCannotCastIntervals(unit, enemyIds)
    .map((iv) => iv.from)
    .sort((a, b) => a - b);
  const sorted = [...starts].sort((a, b) => a.timestamp - b.timestamp);
  const successes = unit.spellCastEvents ?? [];
  const out: IOccupancyInterval[] = [];
  // A success already paired with an earlier bar is not this bar's success
  // (codex review 2026-09-26: 585 starts 1/3/5 s, successes 3/5/7 s — bar 2
  // must pair with 5 s, not re-read bar 1's 3 s).
  // A success already paired with an earlier bar is not this bar's success
  // (codex review 2026-09-26: 585 starts 1/3/5 s, successes 3/5/7 s — bar 2
  // must pair with 5 s, not re-read bar 1's 3 s). Tracked by event identity
  // (two different spells' successes can share a ms) and consumed only once
  // the success is established as THIS bar's end (a cancelled bar must not
  // eat the next bar's success).
  const consumed = new Set<object>();
  for (let i = 0; i < sorted.length; i++) {
    const from = sorted[i].timestamp;
    if (from >= windowEndMs) break;
    // Reliability round 2 W2c (9d89 / 21cc / 539f): (a) a CAST_SUCCESS at the
    // bar's own ms is an instant (zero-length bar) — it must not fall through
    // to the next bar / window end and count as a long commit; (b) the success
    // lookup is bounded — a bar cancelled without a FAILED line must not be
    // paired with the same spell's success a minute later.
    const succ = successes.find(
      (e) =>
        e.spellId === sorted[i].spellId &&
        e.timestamp >= from &&
        e.timestamp - from <= HARD_CAST_MAX_MS &&
        !consumed.has(e),
    );
    if (succ !== undefined && succ.timestamp === from) {
      consumed.add(succ);
      continue;
    }
    const cut = cutters.find((c) => c > from);
    const nextStart = sorted[i + 1]?.timestamp;
    // A5: the bar's own cancel — a same-spell failure before the next bar,
    // when the spell did not also succeed before the next bar (a failure
    // followed by the success is a mid-cast spam press, not a cancel).
    const completedBeforeNext =
      succ !== undefined &&
      (nextStart === undefined || succ.timestamp <= nextStart);
    const cancel = completedBeforeNext
      ? undefined
      : failedCasts?.find(
          (f) =>
            f.spellId === String(sorted[i].spellId) &&
            f.ms > from &&
            (nextStart === undefined || f.ms <= nextStart),
        )?.ms;
    // Work order 2026-10-14b fix 5: a success of ANOTHER spell on the global
    // cooldown means the bar was gone — nothing on the GCD goes out while a
    // bar runs (24b6a229: a Hex started 68.412 with no end line, then five
    // instants 70.459–75.769, ran to the next start at 80.275 and read
    // "busy casting Hex" through a 77.1–80.1 Binding Shot). Off-GCD buttons
    // (DB2 `OFF_GCD_SPELL_IDS`) and passive procs logged as casts do not cut.
    const otherGcdPress = successes.find(
      (e) =>
        e.timestamp > from &&
        e.spellId !== sorted[i].spellId &&
        !OFF_GCD_SPELL_IDS.has(String(e.spellId ?? "")) &&
        !isPassiveProcCast(e),
    )?.timestamp;
    const ends = [
      succ?.timestamp,
      nextStart,
      cut,
      cancel,
      otherGcdPress,
    ].filter((x): x is number => typeof x === "number" && x > from);
    if (ends.length === 0) continue;
    const end = Math.min(...ends);
    // The success completed this bar only if nothing ended the bar first.
    if (succ !== undefined && succ.timestamp === end) consumed.add(succ);
    // Whatever supplies the end, a bar cannot run longer than a bar can: an
    // abandoned start whose only end is the next start a minute later is
    // unsupported and dropped (the lower-bound rule above).
    if (end - from > HARD_CAST_MAX_MS) continue;
    const overlap = Math.min(end, windowEndMs) - Math.max(from, windowStartMs);
    if (overlap <= 0) continue;
    out.push({
      from,
      to: end,
      spellId: String(sorted[i].spellId),
      spellName: getEnglishSpellName(
        String(sorted[i].spellId),
        sorted[i].spellName,
      ),
    });
  }
  return out;
}

/** What occupied a unit, for the acceptance split (F-C11). */
export type OccupancyKind =
  "hardcast" | "empower" | "channel" | "proxy" | "drink";

export interface IOccupancy extends IHardCastOccupancy {
  kinds: OccupancyKind[];
}

/** The unit's own self-aura intervals for `ids` (APPLIED → REMOVED, open
 *  ones closed at `openEndMs`). */
function selfAuraIntervals(
  unit: ICombatUnit,
  ids: ReadonlySet<string>,
  openEndMs: number,
): IOccupancyInterval[] {
  const out: IOccupancyInterval[] = [];
  const open = new Map<string, { from: number; name: string }>();
  for (const a of unit.auraEvents ?? []) {
    if (!a.spellId || !ids.has(a.spellId) || a.srcUnitId !== unit.id) continue;
    const ev = a.logLine.event;
    if (ev === LogEvent.SPELL_AURA_APPLIED && !open.has(a.spellId))
      open.set(a.spellId, { from: a.logLine.timestamp, name: a.spellName });
    else if (ev === LogEvent.SPELL_AURA_REMOVED) {
      const o = open.get(a.spellId);
      if (!o) continue;
      open.delete(a.spellId);
      out.push({
        from: o.from,
        to: a.logLine.timestamp,
        spellId: a.spellId,
        spellName: getEnglishSpellName(a.spellId, o.name),
      });
    }
  }
  for (const [id, o] of open)
    out.push({
      from: o.from,
      to: openEndMs,
      spellId: id,
      spellName: getEnglishSpellName(id, o.name),
    });
  return out;
}

/**
 * The one "was this player busy" predicate (triage missed-cleanse F-C11,
 * user ruling A43 = B, 2026-09-30) — the owner's `ownerCasting*` and a
 * teammate dispeller's `dispellerCasting*` both read it. The union of:
 *  - `hardCastOccupancyWithin`'s bars;
 *  - an empowered cast being held and a channel whose length the log
 *    records — the two commitments with no SPELL_CAST_START bar, read from
 *    `castCommitSpans.ts` (triage F-C10, 2026-10-01). Before this an
 *    Evoker's breaths and Disintegrate counted as free hands. Cut at the
 *    first cannot-cast interval like a bar (rule (c)), and one press is one
 *    entry: an empower that is also in the channelled table is its hold, and
 *    a channel that begins at its own bar's success extends that bar;
 *  - a channel the log shows only as the caster's self-aura
 *    (`CHANNEL_PROXY_IDS`, Ultimate Penitence 421453);
 *  - drinking (`DRINK_AURA_IDS`).
 * occupiedMs is the union's overlap with the window; startedBeforeWindow is
 * true when any counted interval began before it. null = no cast-start
 * stream and no aura (unknown, not idle).
 */
export function occupancyWithin(
  unit: ICombatUnit,
  enemyIds: Set<string>,
  windowStartMs: number,
  windowEndMs: number,
  failedCasts?: ReadonlyArray<{ spellId: string; ms: number }>,
): IOccupancy | null {
  const tagged = occupancyIntervalsWithin(
    unit,
    enemyIds,
    windowStartMs,
    windowEndMs,
    failedCasts,
  );
  if (tagged === null) return null;
  const out: IOccupancy = {
    occupiedMs: 0,
    startedBeforeWindow: false,
    spellNames: [],
    kinds: [],
  };
  let curFrom = -Infinity;
  let curTo = -Infinity;
  for (const b of tagged) {
    const from = Math.max(b.from, windowStartMs);
    const to = Math.min(b.to, windowEndMs);
    if (from > curTo) {
      if (curTo > curFrom) out.occupiedMs += curTo - curFrom;
      curFrom = from;
      curTo = to;
    } else curTo = Math.max(curTo, to);
    if (b.from < windowStartMs) out.startedBeforeWindow = true;
    out.spellNames.push(b.spellName);
    if (!out.kinds.includes(b.kind)) out.kinds.push(b.kind);
  }
  if (curTo > curFrom) out.occupiedMs += curTo - curFrom;
  return out;
}

/**
 * `occupancyWithin`'s intervals themselves — every counted commitment that
 * overlaps the window, unclipped, in start order — for a reader that needs
 * WHEN the unit was committed, not how long (T88: the no-heal stretch ends
 * where a cast or channel begins). null like `occupancyWithin`.
 */
export function occupancyIntervalsWithin(
  unit: ICombatUnit,
  enemyIds: Set<string>,
  windowStartMs: number,
  windowEndMs: number,
  failedCasts?: ReadonlyArray<{ spellId: string; ms: number }>,
): Array<IOccupancyInterval & { kind: OccupancyKind }> | null {
  const bars = hardCastBarsWithin(
    unit,
    enemyIds,
    windowStartMs,
    windowEndMs,
    failedCasts,
  );
  if (bars === null && !Array.isArray(unit.auraEvents)) return null;
  const barItems = (bars ?? []).map((b) => ({
    ...b,
    kind: "hardcast" as OccupancyKind,
  }));
  const cutters = buildCannotCastIntervals(unit, enemyIds)
    .map((iv) => iv.from)
    .sort((a, b) => a - b);
  const holds = empowerSpans(unit) ?? [];
  // the aura-ended channels and the ones whose end only a kick or their
  // own last tick logs (`tickEndedChannelSpans`, fact1215 R9)
  const channels = [
    ...channelSpans(unit),
    ...tickEndedChannelSpans(unit),
  ].filter(
    (c) =>
      !holds.some(
        (h) =>
          h.spellId === c.spellId &&
          Math.abs(h.startMs - c.startMs) <= EMPOWER_PRESS_MATCH_MS,
      ),
  );
  const noBar: Array<IOccupancyInterval & { kind: OccupancyKind }> = [];
  // A bar takes at most ONE channel: once extended, its `to` is the channel's
  // end, and a second channel of the same spell starting right there is a
  // second press, not the first one's tail.
  const extended = new Set<IOccupancyInterval>();
  for (const [kind, spans] of [
    ["empower", holds],
    ["channel", channels],
  ] as const) {
    for (const span of spans) {
      const cut = cutters.find((c) => c > span.startMs);
      const to = Math.min(span.endMs, cut ?? Infinity);
      const ownBar =
        kind === "channel"
          ? barItems.find(
              (b) =>
                !extended.has(b) &&
                b.spellId === span.spellId &&
                Math.abs(b.to - span.startMs) <= CHANNEL_AURA_LAG_MS,
            )
          : undefined;
      if (ownBar) {
        extended.add(ownBar);
        ownBar.to = Math.max(ownBar.to, to);
        continue;
      }
      noBar.push({
        from: span.startMs,
        to,
        spellId: span.spellId,
        spellName: getEnglishSpellName(span.spellId, span.spellName),
        kind,
      });
    }
  }
  return [
    ...barItems,
    ...noBar,
    ...selfAuraIntervals(unit, CHANNEL_PROXY_IDS, windowEndMs).map((b) => ({
      ...b,
      kind: "proxy" as const,
    })),
    ...selfAuraIntervals(unit, DRINK_AURA_IDS, windowEndMs).map((b) => ({
      ...b,
      kind: "drink" as const,
    })),
  ]
    .filter(
      (b) => b.to > windowStartMs && b.from < windowEndMs && b.to > b.from,
    )
    .sort((a, b) => a.from - b.from);
}

/** What "the dispeller / purger was locked out" is asked with: the hostile
 * sources (enemy players and their summons) and the round's units — the
 * second so that a removal the unit's pet casts is asked of the pet. */
interface CannotCastSrc {
  enemyIds: Set<string>;
  units: ICombatUnit[];
  /** what an unknown control or lock counts as (`stackReadiness.ts`); its
   * readings are kept apart, in a `memo` of its own */
  say?: Say;
  /** a unit's cannot-cast intervals per spell set, built once per summary —
   * they are whole-round facts, asked again for every window (the ×12
   * first-paint fixture spent seconds rebuilding them per render) */
  memo?: Map<ICombatUnit, Map<string, CannotCastIntervals>>;
  /** a warlock's spans with no purge pet out (the Felhunter's Devour Magic
   * cannot be cast then) — locked time for that purge, the way a stun is
   * (codex 21-R12-b #2) */
  purgePetAbsentOf?: (unit: ICombatUnit) => Array<{ from: number; to: number }>;
  /** the same for the Imp and its Singe Magic (T631) */
  cleansePetAbsentOf?: (
    unit: ICombatUnit,
  ) => Array<{ from: number; to: number }>;
}

/** The complement of a warlock's purge-pet spans (`warlockPurgePetSpans`,
 * seconds from `startMs`), epoch ms — when its purge cannot be cast. */
export function purgePetAbsentSpansMs(
  spans: ReadonlyArray<{ fromSeconds: number; toSeconds: number }>,
  startMs: number,
): Array<{ from: number; to: number }> {
  const ms = (sec: number) =>
    Number.isFinite(sec) ? startMs + sec * 1000 : sec;
  const out: Array<{ from: number; to: number }> = [];
  let cursor = -Infinity;
  for (const sp of [...spans].sort((a, b) => a.fromSeconds - b.fromSeconds)) {
    const from = ms(sp.fromSeconds);
    if (from > cursor) out.push({ from: cursor, to: from });
    cursor = Math.max(cursor, ms(sp.toSeconds));
  }
  if (cursor < Infinity) out.push({ from: cursor, to: Infinity });
  return out.filter((a) => a.to > a.from);
}

/** The Felhunter's Devour Magic — the purge a warlock's pet must be out for. */
const DEVOUR_MAGIC_ID = "19505";

type CannotCastIntervals = ReturnType<typeof cannotCastIntervalsForSpells>;

/** `cannotCastIntervalsForSpells` through the summary's memo. Readers never
 * mutate the returned intervals. */
function cannotCastOf(
  src: CannotCastSrc,
  unit: ICombatUnit,
  spellIds: readonly string[] | undefined,
): CannotCastIntervals {
  const build = (): CannotCastIntervals => {
    if (unit.spec === CombatUnitSpec.Warlock_Demonology &&
        spellIds?.includes(SINGE_MAGIC_ID) &&
        spellIds.some((id) => id === GRIMOIRE_IMP_LORD_ID || id === WARLOCK_SINGE_MAGIC_ID)) {
      const pet = mergeIntervals(cannotCastOf(src, unit, [SINGE_MAGIC_ID]));
      const own = mergeIntervals(cannotCastOf(src, unit, spellIds.filter((id) => id !== SINGE_MAGIC_ID)));
      return intersectIntervalSets(pet, own).map((iv) => ({
        ...iv, spellId: SINGE_MAGIC_ID, lockout: false, self: true,
      }));
    }
    // Singe Magic is the Imp's, whether or not the log shows the Imp
    // casting it this round (`petCastersOf` goes by observed casts): asked
    // of the Imp unit(s), each up to its own death (codex 85-tk-L13-T631-1
    // #6: an Imp known by its Firebolt, stunned through the window, read
    // free, and a stun on the warlock read as blocking it)
    const castingUnits = unit.spec === CombatUnitSpec.Warlock_Demonology && spellIds?.includes(SINGE_MAGIC_ID)
      ? src.units?.filter((u) => !isImpLordGuid(u.id))
      : src.units;
    const imps =
      spellIds?.length &&
      spellIds.every((id) => id === SINGE_MAGIC_ID) &&
      !warlockHoldsSacrificedCleanse(unit) &&
      petCastersOf(unit, castingUnits, SINGE_MAGIC_ID).length === 0
        ? warlockCleansePetUnits(unit, castingUnits ?? [])
        : [];
    const ivs =
      imps.length > 0
        ? imps.flatMap((imp) => {
            const diedMs = firstDeathMs(imp);
            return cannotCastIntervalsForSpells(
              imp,
              src.enemyIds,
              undefined,
              castingUnits,
              undefined,
              src.say,
            )
              .filter((iv) => iv.from < diedMs)
              .map((iv) => ({
                ...iv,
                to: Math.min(iv.to, diedMs),
                onPetId: imp.id,
              }));
          })
        : cannotCastIntervalsForSpells(
            unit,
            src.enemyIds,
            spellIds,
            castingUnits,
            undefined,
            src.say,
          );
    // a purge only the pet casts, asked of a warlock whose Felhunter was
    // not the pet out: that time is locked too (codex 21-R12-b #2: the
    // presence filter and the feasibility read different spans — a
    // Felhunter stunned 25–30 s and replaced at 30 s left 30–35 s "free")
    const petOnly = (id: string) =>
      !!spellIds?.length && spellIds.every((s) => s === id);
    const absentId = petOnly(DEVOUR_MAGIC_ID)
      ? DEVOUR_MAGIC_ID
      : petOnly(SINGE_MAGIC_ID)
        ? SINGE_MAGIC_ID
        : null;
    const absent =
      absentId === DEVOUR_MAGIC_ID
        ? (src.purgePetAbsentOf?.(unit) ?? [])
        : absentId === SINGE_MAGIC_ID
          ? (src.cleansePetAbsentOf?.(unit) ?? [])
          : [];
    return absent.length === 0 || absentId === null
      ? ivs
      : [
          ...ivs,
          ...absent.map((a) => ({
            ...a,
            spellId: absentId,
            lockout: false,
            self: true as const,
          })),
        ];
  };
  if (!src.memo) return build();
  let byUnit = src.memo.get(unit);
  if (!byUnit) src.memo.set(unit, (byUnit = new Map()));
  const key = spellIds === undefined ? "*" : spellIds.join(",");
  let ivs = byUnit.get(key);
  if (!ivs) {
    ivs = build();
    byUnit.set(key, ivs);
  }
  return ivs;
}

/**
 * Returns true if the unit was unable to cast (cast-blocking aura or kick
 * lockout — see buildCannotCastIntervals) for the ENTIRETY of
 * [windowStartMs, windowEndMs].
 */
function isPurgerFullyBlockedDuringWindow(
  purger: ICombatUnit,
  windowStartMs: number,
  windowEndMs: number,
  src: CannotCastSrc,
  // FT-T10: the removal(s) the unit would press — a kick lockout
  // counts only when it stops every one of them; absent → every lockout.
  // A removal the unit's pet casts (Devour Magic) is asked of the pet: a
  // stunned Warlock is not "locked" for it, a stunned Felhunter is.
  spellIds?: readonly string[],
): boolean {
  return isWindowFullyCovered(
    cannotCastOf(src, purger, spellIds),
    windowStartMs,
    windowEndMs,
  );
}

/** Milliseconds within [start, end] covered by the union of the intervals. */
function coveredMsWithin(
  intervals: Array<{ from: number; to: number }>,
  start: number,
  end: number,
): number {
  const clipped = intervals
    .map((w) => ({ from: Math.max(w.from, start), to: Math.min(w.to, end) }))
    .filter((w) => w.to > w.from)
    .sort((a, b) => a.from - b.from);
  let covered = 0;
  let cursor = start;
  for (const w of clipped) {
    if (w.to <= cursor) continue;
    covered += w.to - Math.max(w.from, cursor);
    cursor = Math.max(cursor, w.to);
  }
  return covered;
}

/**
 * Feasibility gate b+c: over [startMs, endMs], the time during which ALL
 * dispellers are simultaneously unable to cast (the intersection of their
 * individual cannot-cast intervals) leaves less than freeThresholdMs of free
 * time. If any one dispeller is free at an instant, that instant does not
 * count — intersection semantics.
 */
function dispellersLockedOutForWindow(
  dispellers: ICombatUnit[],
  startMs: number,
  endMs: number,
  src: CannotCastSrc,
  freeThresholdMs: number,
  // FT-T10: each dispeller's removal(s) — a kick lockout counts only
  // when it stops every one of them; absent → every lockout. A removal the
  // dispeller's pet casts is asked of the pet.
  spellIdsOf?: (d: ICombatUnit) => readonly string[] | undefined,
): boolean {
  const blockedMs = dispellersBlockedMsInWindow(
    dispellers,
    startMs,
    endMs,
    src,
    spellIdsOf,
  );
  if (blockedMs === null) return false;
  return endMs - startMs - blockedMs < freeThresholdMs;
}

/**
 * The milliseconds of [startMs, endMs] during which EVERY dispeller was
 * unable to cast — the intersection `dispellersLockedOutForWindow` gates on,
 * exported for the fact that states it (work order 2026-10-14c #12:
 * 29aabcc2's druid stunned 1.94 of the 6.0 s and the row said nothing).
 * Null when there is no dispeller or no window.
 */
export function dispellersBlockedMsInWindow(
  dispellers: ICombatUnit[],
  startMs: number,
  endMs: number,
  src: CannotCastSrc,
  spellIdsOf?: (d: ICombatUnit) => readonly string[] | undefined,
): number | null {
  if (dispellers.length === 0 || endMs <= startMs) return null;
  // The intersection is "everyone locked" millisecond by millisecond, which is
  // the window minus the time "at least one is free". Numerically: free time =
  // window length - intersection coverage. Build it as a per-unit union, then
  // intersect the unions.
  let intersection: Array<{ from: number; to: number }> | null = null;
  for (const d of dispellers) {
    const merged = mergeIntervals(cannotCastOf(src, d, spellIdsOf?.(d)));
    intersection =
      intersection === null
        ? merged
        : intersectIntervalSets(intersection, merged);
    if (intersection.length === 0) return 0; // someone was free throughout
  }
  return coveredMsWithin(intersection ?? [], startMs, endMs);
}

/** The seconds every one of them was unable to cast and whether that left
 * them no time, as a line may say it (`untold`): `both` = nothing unknown a
 * lock, and all of it. */
function lockTold(
  dispellers: ICombatUnit[],
  startMs: number,
  endMs: number,
  both: readonly CannotCastSrc[] | undefined,
  freeThresholdMs: number,
  spellIdsOf: (d: ICombatUnit) => readonly string[],
): { lockUntold?: true; blockedUntold?: true } {
  if (!both) return {};
  const [least, most] = both.map((src) => ({
    out: dispellersLockedOutForWindow(
      dispellers,
      startMs,
      endMs,
      src,
      freeThresholdMs,
      spellIdsOf,
    ),
    // as the line prints it
    said: blockedSecondsText(
      (dispellersBlockedMsInWindow(
        dispellers,
        startMs,
        endMs,
        src,
        spellIdsOf,
      ) ?? 0) / 1000,
    ),
  }));
  return {
    ...(least!.out !== most!.out && { lockUntold: true as const }),
    ...(least!.said !== most!.said && { blockedUntold: true as const }),
  };
}

/** Of these dispellers, the ones whose time free for the press rests on a
 * control or lock nothing proves either way: alone, they are locked out by
 * one of the two readings and not by the other. */
function freedomUnproven(
  dispellers: ICombatUnit[],
  startMs: number,
  endMs: number,
  src: CannotCastSrc,
  proven: CannotCastSrc | undefined,
  freeThresholdMs: number,
  spellIdsOf: (d: ICombatUnit) => readonly string[],
): { freedomUnproven?: string[] } {
  if (!proven) return {};
  const [standing, shown] = [src, proven].map(
    (by) => (d: ICombatUnit) =>
      dispellersLockedOutForWindow(
        [d],
        startMs,
        endMs,
        by,
        freeThresholdMs,
        spellIdsOf,
      ),
  );
  const ids = dispellers.filter((d) => standing!(d) !== shown!(d));
  return ids.length ? { freedomUnproven: ids.map((d) => d.id) } : {};
}

/** The gates of a missed removal are the team's — one of them was in reach,
 * one of them was free. With the action stack on a holder nothing proves may
 * come off the card, and the ones left have to pass them by themselves: of
 * these, who does not. */
function notAloneIds(
  holders: ICombatUnit[],
  startMs: number,
  endMs: number,
  src: CannotCastSrc,
  freeThresholdMs: number,
  spellIdsOf: (d: ICombatUnit) => readonly string[],
  reachable: (d: ICombatUnit) => boolean | null,
): string[] {
  if (!stackOn()) return [];
  return holders
    .filter(
      (d) =>
        reachable(d) === false ||
        dispellersLockedOutForWindow(
          [d],
          startMs,
          endMs,
          src,
          freeThresholdMs,
          spellIdsOf,
        ),
    )
    .map((d) => d.id);
}

/** WO3 #11: `targetSelfBlockedS` — the target's own cannot-cast time for its
 *  self-removals of `dispelType`, on the same interval reading as
 *  `dispellersBlockedMsInWindow`. */
function targetSelfBlocked(
  target: ICombatUnit,
  dispelType: string,
  startMs: number,
  endMs: number,
  src: CannotCastSrc,
): {
  targetSelfBlockedS?: number;
  targetSelfBlockedSById?: Record<string, number>;
} {
  const ids = SELF_REMOVAL_BY_TYPE[dispelType];
  if (!ids?.length) return {};
  const b = dispellersBlockedMsInWindow(
    [target],
    startMs,
    endMs,
    src,
    () => ids,
  );
  // per button too: a kick lockout of one school stops one of them, and the
  // reader names only the button the target holds (codex 60-POSTHOC-10c #1:
  // a Holy-locked Retribution Paladin read free 6.0 s through Cloak of
  // Shadows / Ice Block, 1.0 s through its own Divine Shield)
  const byId: Record<string, number> = {};
  for (const id of ids) {
    const one = dispellersBlockedMsInWindow(
      [target],
      startMs,
      endMs,
      src,
      () => [id],
    );
    if (one !== null) byId[id] = one / 1000;
  }
  return b === null
    ? {}
    : { targetSelfBlockedS: b / 1000, targetSelfBlockedSById: byId };
}

/** The units still alive at `ms` (no death record at or before it). */
function aliveAt(units: ICombatUnit[], ms: number): ICombatUnit[] {
  return units.filter(
    (u) => !(u.deathRecords ?? []).some((d) => d.timestamp <= ms),
  );
}

function mergeIntervals(
  intervals: Array<{ from: number; to: number }>,
): Array<{ from: number; to: number }> {
  const sorted = [...intervals].sort((a, b) => a.from - b.from);
  const out: Array<{ from: number; to: number }> = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w.from <= last.to) last.to = Math.max(last.to, w.to);
    else out.push({ ...w });
  }
  return out;
}

function intersectIntervalSets(
  a: Array<{ from: number; to: number }>,
  b: Array<{ from: number; to: number }>,
): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const from = Math.max(a[i].from, b[j].from);
    const to = Math.min(a[i].to, b[j].to);
    if (to > from) out.push({ from, to });
    if (a[i].to < b[j].to) i++;
    else j++;
  }
  return out;
}

/**
 * One caster, one target, one instant: both have a position
 * (`LOS_SWEEP_GAP_MS`), they are within `reachYd`, and line of sight is not
 * disproven (no geometry → range alone). null = no position pair to read.
 * The test of feasibility gate a's sweep (`firstDispellerReachMs`), exported
 * so a second "could the caster reach the target" reader asks the same
 * question (T88: the no-heal stretch before a teammate's death).
 *
 * LoS is topological — it reads the nearest RAW samples, never the
 * interpolated point (`losAnalysis` contract; codex review of F-C9: an
 * interpolated position between two in-LoS samples can sit inside a pillar
 * and wrongly exempt the window). Distance keeps interpolating. No raw
 * sample in reach of this instant = LoS not disproven.
 */
export function pairInReachAt(
  caster: ICombatUnit,
  target: ICombatUnit,
  tMs: number,
  zoneId: string | undefined,
  /** asked only once both units have a position */
  reachYd: number | (() => number),
): boolean | null {
  const targetPos = getUnitPositionAtTime(target, tMs, LOS_SWEEP_GAP_MS);
  if (!targetPos) return null;
  const casterPos = getUnitPositionAtTime(caster, tMs, LOS_SWEEP_GAP_MS);
  if (!casterPos) return null;
  const reach = typeof reachYd === "number" ? reachYd : reachYd();
  if (distanceBetween(casterPos, targetPos) > reach) return false;
  const casterRaw = zoneId
    ? getUnitRawPositionAtTime(caster, tMs, LOS_SWEEP_GAP_MS)
    : null;
  const targetRaw = zoneId
    ? getUnitRawPositionAtTime(target, tMs, LOS_SWEEP_GAP_MS)
    : null;
  const los =
    zoneId && casterRaw && targetRaw
      ? hasLineOfSight(zoneId, casterRaw, targetRaw)
      : null;
  return los !== false;
}

/**
 * The sweep behind feasibility gate a: the whole-second grid from the sweep's
 * start (`dispelReachSweepStartMs`) to `toMs`, stopping at the first second
 * some dispeller and the target both have a position, are within that
 * dispeller's `reachOf`, and LoS is not false (no geometry → null → range
 * alone). `sawSamplePair` = some second had a position pair at all.
 */
function firstDispellerReachMs(
  dispellers: ICombatUnit[],
  target: ICombatUnit,
  applyTs: number,
  toMs: number,
  zoneId: string | undefined,
  reachOf: (dispeller: ICombatUnit) => number,
  matchStartMs: number,
): { atMs: number | null; sawSamplePair: boolean } {
  const t0 = dispelReachSweepStartMs(applyTs, matchStartMs);
  let sawSamplePair = false;
  for (let t = t0; t <= toMs; t += 1000) {
    for (const d of dispellers) {
      const reach = pairInReachAt(d, target, t, zoneId, () => reachOf(d));
      if (reach === null) continue;
      sawSamplePair = true;
      if (reach) return { atMs: t, sawSamplePair }; // in range and LoS not disproven
    }
  }
  return { atMs: null, sawSamplePair };
}

/**
 * Feasibility gate a (tri-state): sample the reaction window
 * [applyTs, applyTs+reactMs]. A reachable pair at any second → true
 * (reachable, the criticism stands). If the full sweep yields samples but
 * never a reachable pair → false (exempt). If no sample pair exists at all →
 * null (do not change the verdict; the tri-state rule — see the losAnalysis /
 * ccTrinketAnalysis precedents).
 */
export function anyDispellerReachable(
  dispellers: ICombatUnit[],
  target: ICombatUnit,
  applyTs: number,
  reactMs: number,
  zoneId: string | undefined,
  /** this dispeller's reach for the removal in question (GH #83) */
  reachOf: (dispeller: ICombatUnit) => number,
  /** the round's start (absolute ms) — the render grid is round-relative */
  matchStartMs: number,
): boolean | null {
  if (dispellers.length === 0) return null;
  const { atMs, sawSamplePair } = firstDispellerReachMs(
    dispellers,
    target,
    applyTs,
    applyTs + reactMs,
    zoneId,
    reachOf,
    matchStartMs,
  );
  return atMs !== null ? true : sawSamplePair ? false : null;
}

/**
 * Gate a's reading plus what its exemption can truthfully say. The gate
 * measures the reaction window and only that; a line that states it for the
 * whole buff claims more (fact7 D66, 6ab51f91 0:30: "no purger had range/line
 * of sight" for a 15 s Power Infusion, the owner in reach from 0:38). So an
 * exempt window is swept on to its end, on the gate's own grid and test:
 * `reachFromSeconds` is the first second in reach, whole on the render grid.
 * It moves no verdict: `losReachable` stays the reaction window's.
 */
export function reachFacts(
  dispellers: ICombatUnit[],
  target: ICombatUnit,
  applyTs: number,
  reactMs: number,
  windowEndMs: number,
  zoneId: string | undefined,
  reachOf: (dispeller: ICombatUnit) => number,
  matchStartMs: number,
): { losReachable: boolean | null; reachFromSeconds?: number } {
  const losReachable = anyDispellerReachable(
    dispellers,
    target,
    applyTs,
    reactMs,
    zoneId,
    reachOf,
    matchStartMs,
  );
  if (losReachable !== false) return { losReachable };
  const { atMs } = firstDispellerReachMs(
    dispellers,
    target,
    applyTs,
    windowEndMs,
    zoneId,
    reachOf,
    matchStartMs,
  );
  return atMs === null
    ? { losReachable }
    : { losReachable, reachFromSeconds: (atMs - matchStartMs) / 1000 };
}

/**
 * The reach exemption of a window, as a line says it: ` | no <who> had
 * range/line of sight`, then
 *  - ` — not actionable` when none was in reach to the window's end;
 *  - ` until m:ss (Ns of the <what> left)` when one was later, with the same
 *    closing only if what was left is under the reaction bar (`barS`).
 */
function noReachText(
  w: Pick<
    IMissedCleanseWindow,
    "losReachable" | "reachFromSeconds" | "timeSeconds" | "durationSeconds"
  >,
  who: "purger" | "purger without a cooldown" | "dispeller",
  what: "buff" | "debuff",
  barS: number,
): string {
  if (w.losReachable !== false) return "";
  const out = ` | no ${who} had range/line of sight`;
  if (w.reachFromSeconds === undefined) return `${out} — not actionable`;
  const left = w.timeSeconds + w.durationSeconds - w.reachFromSeconds;
  return `${out} until ${fmtTime(w.reachFromSeconds)} (${Math.round(left)}s of the ${what} left)${
    left < barS ? " — not actionable" : ""
  }`;
}

/**
 * First instant of the reach sweep (user ruling A42 = A, 2026-09-30; triage
 * missed-cleanse F-C8): the round-relative whole second `start + k·1000`,
 * from ceil(applyRel) — never a sample before the CC landed. Flooring the
 * ABSOLUTE epoch ms put the grid at "second + the match's ms remainder" and
 * could sample before the debuff (95127ab4: 45.317 for a fear at 45.793).
 */
export function dispelReachSweepStartMs(
  applyTs: number,
  matchStartMs: number,
): number {
  return matchStartMs + Math.ceil((applyTs - matchStartMs) / 1000) * 1000;
}

/** Look-ahead window (seconds) for value gate d's re-CC check: only if the
 * target eats another CC of the same DR category within this long after the
 * missed-cleanse window ends does it count as evidence that "dispelling would
 * have traded into a chain" (an observed chain, not a guess). Corpus: 22.6% of
 * candidates hit (Dragon's Breath 46.7%). */
export const DR_CHAIN_LOOKAHEAD_S = 10;

/**
 * Value gate d: at applyTs the target's DR category for this CC was **fully
 * fresh** (`drLevelAtLanding`, the one DR walk; do not write a second copy
 * of the chain-level math), AND within DR_CHAIN_LOOKAHEAD_S after the window
 * ended the enemy applied another CC of the same category. When both hold,
 * dispelling this window could have traded into a full-duration chain, so the
 * coach should advise cautiously rather than blame.
 */
/**
 * DR level of THIS CC application (Full / 50% / Immune) — the 裁定册's
 * `afterDR` axis. Same single-source machinery as `computeDrChainRisk` right
 * below: buildCcCategoryHistory (every DR source — fact6 F20: a control
 * reflected back onto the target and a pet's count) + `drLevelAtLanding`,
 * never a second copy of the chain math. Root-category ids fall back to self-DR (`spell:<id>`)
 * because of #24's ruling, but every signed root row has `afterDR: null`, so
 * the gate never consults this for them.
 */
function drLevelAtApply(
  target: ICombatUnit,
  ccSpellId: string,
  applyTs: number,
  matchStartMs: number,
  unitById?: ReadonlyMap<string, ICombatUnit>,
  /** the round's end (`roundEndMs`): a removal after it is no DR length
   * evidence (codex 20-F25b-02 #2) */
  roundEndAtMs?: number,
): "Full" | "50%" | "25%" | "Immune" {
  const category = getDRCategory(ccSpellId);
  const history = buildCcCategoryHistory(
    target,
    category,
    matchStartMs,
    unitById,
    ccLengthIsDrEvidence,
    roundEndAtMs,
  );
  return drLevelAtLanding(history, { applyMs: applyTs, spellId: ccSpellId });
}

export function computeDrChainRisk(
  target: ICombatUnit,
  ccSpellId: string,
  applyTs: number,
  windowEndTs: number,
  enemyIds: Set<string>,
  matchStartMs: number,
  unitById?: ReadonlyMap<string, ICombatUnit>,
  /** as `drLevelAtApply`'s */
  roundEndAtMs?: number,
): boolean {
  // Triage missed-cleanse F-C16: an id no DR family claims (a curse) falls
  // back to `spell:<id>` self-DR, and a curse re-applied 0.08 s after its
  // dispel then read "DR was fresh and the enemy re-CC'd right after"
  // (9d899d10 Curse of Tongues). Only roots keep that self-DR (#24 ruling).
  // (`getDRCategory` never returns empty, so the old `!category` test was
  // dead.)
  if (!(ccSpellId in DR_CATEGORY_MAP) && !ROOT_SPELL_IDS.has(ccSpellId))
    return false;
  const category = getDRCategory(ccSpellId);

  // Single source for instance history: buildCcCategoryHistory (drAnalysis) —
  // it shares the same pairing logic ccBreakAnalysis uses for remaining-
  // duration math. Two separate copies would be a breeding ground for drift.
  const history = buildCcCategoryHistory(
    target,
    category,
    matchStartMs,
    unitById,
    ccLengthIsDrEvidence,
    roundEndAtMs,
  );
  const level = drLevelAtLanding(history, {
    applyMs: applyTs,
    spellId: ccSpellId,
  });
  if (level !== "Full") return false;

  // Re-CC evidence: within the lookahead after the window ends, an enemy
  // applies another CC of the same category to the target (we look at the
  // apply event itself; a successful later pairing is not required).
  return target.auraEvents.some(
    (aura) =>
      aura.spellId !== null &&
      enemyIds.has(aura.srcUnitId) &&
      aura.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      getDRCategory(aura.spellId) === category &&
      aura.timestamp > windowEndTs &&
      aura.timestamp <= windowEndTs + DR_CHAIN_LOOKAHEAD_S * 1000,
  );
}

export function getFatalDeath(
  unit: ICombatUnit,
  dispelTimestamp: number,
): { name: string; spec: string } | null {
  const fatalDeath = (unit.deathRecords ?? []).find(
    (d) =>
      d.timestamp >= dispelTimestamp && d.timestamp <= dispelTimestamp + 4000,
  );
  if (fatalDeath) {
    return { name: unit.name, spec: specToString(unit.spec) };
  }
  return null;
}

/**
 * Checks if a specific CC/debuff removal was due to a friendly dispel.
 *
 * NOTE: Short CC that is neither dispelled nor broken by damage counts as nothing.
 * Previously, any short CC was misclassified as a cleanse.
 */
export function wasRemovedByAllyDispel(
  allyCleanse: IDispelEvent[],
  spellId: string,
  targetName: string,
  removalSeconds: number,
): boolean {
  return allyDispelAt(allyCleanse, spellId, targetName, removalSeconds) !== undefined;
}

function allyDispelAt(
  allyCleanse: readonly IDispelEvent[], spellId: string, targetName: string, removalSeconds: number,
): IDispelEvent | undefined {
  // B11: the original < 0.5s proximity window was too loose (mismatched distinct events).
  // SPELL_DISPEL and SPELL_AURA_REMOVED usually share the same millisecond, but ~5% of real
  // pairs have a 1ms skew, so a strict equality (< 0.001) false-flags those as missed cleanses.
  // A 50ms window tolerates log skew while still being far tighter than a distinct re-cast.
  // Match is further constrained by removedSpellId + targetName, so cross-debuff collisions
  // within 50ms are not a concern.
  // Reliability audit D1 (2026-09-25): a `rider` removal (a form shift, a
  // movement ability — dispelKind.ts) is not a cleanse. a9bc48b5 @2:51: Tree of
  // Life expiring broke Entangling Roots, logged as SPELL_DISPEL, and the prompt
  // said "[CLEANSE] … (Incarnation: Tree of Life)" and "cleansed 4 s late".
  // Procs (Cleanse the Weak) still count: the debuff really was stripped by a
  // dispel. Same predicate the desktop dispel dash already uses.
  return allyCleanse.find(
    (d) =>
      !isRiderDispel(d) &&
      d.removedSpellId === spellId &&
      d.targetName === targetName &&
      Math.abs(d.timeSeconds - removalSeconds) <= ALLY_DISPEL_MATCH_TOLERANCE_S,
  );
}

// The 50 ms SPELL_DISPEL ↔ SPELL_AURA_REMOVED pairing tolerance (see B11
// above) lives in the leaf `auraRebroadcast.ts` so `buffDuration.ts` reads it
// without an import cycle; re-exported for the existing importers.
export { ALLY_DISPEL_MATCH_TOLERANCE_S };

/** A root's removal this close to one of its DR-tier lengths is it running
 * out (T118). */
export const ROOT_RAN_OUT_SLACK_MS = 150;

/**
 * T118: did a root that lasted `ranMs` run out — at or past its full
 * `lengthS`, or at its DR tier (`drDurationFactor("50%")` of it)? Roots' DR
 * history is not read (codex 85-tk-L-T118-1b #1: `getDRCategory` gives each
 * root its own family, so an Entangling Roots before a Frost Nova read Full),
 * so a root freed in the instant its DR'd length ends reads as ran out — the
 * conservative side. Shared with scan5/t118.
 */
export function rootRanOutAtDrTier(ranMs: number, lengthS: number): boolean {
  const full = lengthS * 1000;
  return (
    ranMs >= full - ROOT_RAN_OUT_SLACK_MS ||
    Math.abs(ranMs - full * drDurationFactor("50%")) <= ROOT_RAN_OUT_SLACK_MS
  );
}

/**
 * T118 (fact12 retest M3, 60bfdea9 2:16): was this ROOT removed by a
 * teammate's — or the unit's own — Blessing of Freedom / Tiger's Lust cast on
 * it (`TARGET_BOUND_MOBILITY_IDS`) in the same instant? Those casts free
 * their target of roots and log a SPELL_DISPEL only sometimes (Tiger's Lust:
 * self-casts in 4cacc702 / 7edc099d / 5d145b70 do, a teammate cast in
 * 60bfdea9 does not); with the row, `wasRemovedByAllyDispel` already counts
 * the removal as a deliberate cleanse (`MOVEMENT_ROOT_BREAK_DISPEL_IDS`
 * leaves them out on purpose). Without it a Frost Nova freed after 4.0 s by
 * the Mistweaver the item named was filed as never cleansed. The cast row
 * names the unit and shares the removal's instant within the dispel pairing
 * tolerance; only a root qualifies (a stun ending as one is cast is no
 * freedom), and only one that did not run out (`rootRanOutAtDrTier`: a root
 * whose removal is its own length, or half of it, ran out as the cast went
 * out — codex 85-tk-L-T118-1 / -1b).
 */
export function wasFreedByTargetBoundCast(
  friends: readonly Pick<ICombatUnit, "spellCastEvents">[],
  ccSpellId: string,
  unitId: string,
  applyMs: number,
  removalMs: number,
  /** the application's caster- and landing-resolved length
   * (`ccFullDurationForApplication`); unknown credits nothing */
  lengthS: number | undefined,
): boolean {
  if (!ROOT_SPELL_IDS.has(ccSpellId)) return false;
  if (lengthS === undefined || rootRanOutAtDrTier(removalMs - applyMs, lengthS))
    return false;
  return friends.some((f) =>
    (f.spellCastEvents ?? []).some(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!e.spellId &&
        TARGET_BOUND_MOBILITY_IDS.has(e.spellId) &&
        e.destUnitId === unitId &&
        Math.abs(e.logLine.timestamp - removalMs) <=
          ALLY_DISPEL_MATCH_TOLERANCE_S * 1000,
    ),
  );
}

/**
 * One cleanse press removing several debuffs logs one SPELL_DISPEL per
 * removal at the same instant — `allyCleanse` then holds that press several
 * times. A cooldown / charge replay must count PRESSES (triage
 * missed-cleanse F-B2, codex review: a two-charge Purify taking two debuffs
 * at t = 10 read as both charges spent). Removal times within the dispel
 * pairing tolerance of the previous kept one are the same press.
 */
export function distinctDispelPressSeconds(times: readonly number[]): number[] {
  const out: number[] = [];
  for (const t of [...times].sort((a, b) => a - b))
    if (!out.length || t - out[out.length - 1]! > ALLY_DISPEL_MATCH_TOLERANCE_S)
      out.push(t);
  return out;
}

/** Earliest return of one ordinary removal, using successful removal
 * times before the decision. Multiple effects can describe one press. */
export function ordinaryCleanseBackAt(
  unit: ICombatUnit,
  spellId: string,
  times: readonly number[],
  atSeconds: number,
): number {
  const { cooldownSeconds, charges } = cleanseRecoveryOf(
    spellId,
    new Set((unit.info?.pvpTalents ?? []).map(String)),
    String(unit.spec),
    playerTalentIdSets(unit),
  );
  if (!(cooldownSeconds > 0)) return -Infinity;
  const state = chargeStateAt(
    distinctDispelPressSeconds(times.filter((t) => t < atSeconds)),
    cooldownSeconds,
    charges,
    atSeconds,
  );
  return state.charges > 0 ? -Infinity : state.nextRecharge;
}

/** Use successful ordinary removals, never delayed ticks of an earlier press. */
function ordinaryCleanseHistory(
  unit: ICombatUnit,
  spellId: string,
  cleanses: readonly IDispelEvent[],
  through: number,
): IDispelEvent[] {
  return cleanses.filter((c) =>
    c.sourceName === unit.name && c.dispelSpellId === spellId &&
    c.dispelKind === "deliberate" && !c.delayedRepeat && c.timeSeconds <= through,
  );
}

/** A charmed ally calls for an offensive purge. Only its own casts spend it. */
function purgeButtonBackAtMs(unit: ICombatUnit, id: string, atMs: number, startMs: number): number {
  return startMs + Math.round(abilitiesReadyAtSeconds(
    unit, new Set([id]), new Set(), atMs, startMs,
  ) * 1000);
}

/** Earliest return of this particular button, in absolute milliseconds: its
 * own charges, spent by its own deliberate presses. Shared with the backlash
 * points (`candidates/backlashDispel.ts` `readyAt`). */
export function removalBackAtMs(
  unit: ICombatUnit, id: string, atMs: number, startMs: number,
  cleanses: readonly IDispelEvent[], pets: readonly ICombatUnit[], charmed: boolean,
  /** what an unknown counts as (`stackReadiness.ts`) */
  say: Say = STANDING,
  date?: ReturnDate,
): number {
  if (charmed)
    return backAtMs(purgeButtonBackAtMs(unit, id, atMs, startMs), unit, id, atMs, undefined, say, date);
  if (isCastPricedRemoval(id))
    return castPricedRemovalBackAtMs(unit, id, atMs, pets, undefined, say, date);
  const at = (atMs - startMs) / 1000;
  const times = ordinaryCleanseHistory(unit, id, cleanses, at).map(c => c.timeSeconds);
  const back = startMs + Math.round(ordinaryCleanseBackAt(unit, id, times, at) * 1000);
  return DISPEL_COOLDOWNS_BY_SPELL.get(id) === 0
    ? back
    : backAtMs(back, unit, id, atMs, undefined, say, date);
}

/** Compare whole milliseconds so an exact three seconds remains actionable. */
function hasCleanseReactionTime(backMs: number, endMs: number): boolean {
  return Math.round(endMs) - Math.round(backMs) >= MISSED_CLEANSE_THRESHOLD_S * 1000;
}

/** What one caster's use of one removal is read from. */
export interface RemovalOpportunityCtx {
  cannotCastSrc: CannotCastSrc;
  /** the caster side's pets */
  pets: readonly ICombatUnit[];
  /** every unit of the round, for whose body a removal leaves from */
  roundUnits: readonly ICombatUnit[];
  rosterUnits: readonly ICombatUnit[];
  zoneId: string | undefined;
  startMs: number;
  /** the side's ordinary cleanses */
  cleanses: readonly IDispelEvent[];
}

/** One continuous opportunity belongs to one caster and one button: from when
 * in [fromMs, toMs] `unit` had `id` in hand, was free to cast and in its reach
 * of `target` for three seconds on end (`fromMs` absent: never).
 * Sample reach on the round grid and at exact changes in readiness/control.
 * A missing position cannot establish reach or bridge two shorter runs;
 * `unknownReach`: it could have hidden such a run. */
export function removalOpportunity(
  unit: ICombatUnit, id: string, type: DispelType, target: ICombatUnit,
  fromMs: number, toMs: number, charmed: boolean,
  { cannotCastSrc, pets, roundUnits, rosterUnits, zoneId, startMs, cleanses }: RemovalOpportunityCtx,
): { fromMs?: number; unknownReach: boolean } {
  const end = Math.min(toMs, firstDeathMs(unit));
  const backAt = (at: number) =>
    removalBackAtMs(unit, id, at, startMs, cleanses, pets, charmed);
  const start = Math.max(fromMs, backAt(fromMs));
  if (!hasCleanseReactionTime(start, end)) return { unknownReach: false };
  const blocks = mergeIntervals(cannotCastOf(cannotCastSrc, unit, [id]));
  const cuts = new Set([start, end]);
  for (const { from, to } of blocks) {
    if (from > start && from < end) cuts.add(from);
    if (to > start && to < end) cuts.add(to);
  }
  // A removal spent on another target can interrupt the opportunity.
  // Read just after each press because the cooldown queries exclude ties.
  const spends = charmed || isCastPricedRemoval(id)
    ? [...(unit.spellCastEvents ?? []), ...(unit.petSpellCastEvents ?? []),
        ...pets.filter(p => p.ownerId === unit.id).flatMap(p => p.spellCastEvents ?? [])]
        .filter(c => c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          (charmed || CAST_PRICED_REMOVAL_PRESS_IDS[id]?.includes(c.spellId)))
        .map(c => c.logLine.timestamp)
    : ordinaryCleanseHistory(unit, id, cleanses, (end - startMs) / 1000)
        .map(c => startMs + Math.round(c.timeSeconds * 1000));
  for (const t of spends) {
    if (t < fromMs || t >= end) continue;
    const back = Math.min(end, backAt(t + 1));
    if (back > Math.max(t, start)) {
      blocks.push({ from: t, to: back });
      cuts.add(Math.max(start, t));
      cuts.add(back);
    }
  }
  for (let t = dispelReachSweepStartMs(start, startMs); t < end; t += 1000)
    cuts.add(t);
  const ticks = [...cuts].sort((a, b) => a - b);
  // (Reverse Magic is an area around the Demon Hunter: its radius, R242)
  const yards = id === REVERSE_MAGIC_SPELL_ID
    ? spellReachForCaster(unit, id) ?? DISPEL_MAX_RANGE_YARDS
    : id === GRIMOIRE_IMP_LORD_ID ? 0
    : id === WARLOCK_SINGE_MAGIC_ID ? spellRangeForCaster(unit, id) ?? 30
    : dispelReachYards(unit, [id]);
  let unknownReach = false;
  let possibleSince: number | undefined;
  let since: number | undefined;
  for (let i = 0; i + 1 < ticks.length; i++) {
    const at = ticks[i]!;
    const caster = id === SINGE_MAGIC_ID ? cleanseReachUnitAt(unit, type, roundUnits, at)
      : id === DEVOUR_MAGIC_ID ? petCastersOf(unit, rosterUnits, id).find(p => firstDeathMs(p) > at) ?? unit
      : unit;
    const reach = blocks.some(b => b.from <= at && at < b.to)
      ? false : caster === target || pairInReachAt(caster, target, at, zoneId, yards);
    // Count unknown samples only for deciding whether a denial is safe.
    // They never establish a positive opportunity.
    if (reach === false) possibleSince = undefined;
    else possibleSince ??= at;
    if (possibleSince !== undefined &&
        hasCleanseReactionTime(possibleSince, ticks[i + 1]!))
      unknownReach = true;
    if (reach !== true) {
      since = undefined;
      continue;
    }
    since ??= at;
    if (hasCleanseReactionTime(since, ticks[i + 1]!)) {
      return { fromMs: since, unknownReach };
    }
  }
  return { unknownReach };
}

export function outOfCleanses(
  unit: ICombatUnit,
  type: DispelType,
  atMs: number,
  endMs: number,
  startMs: number,
  cleanses: readonly IDispelEvent[],
  pets: readonly ICombatUnit[],
  held: readonly string[] = expectedRemovalSpellIdsFor(unit, type),
  charmed = false,
  onBurn?: (event: IDispelEvent) => void,
  /** what an unknown counts as (`stackReadiness.ts`) */
  say: Say = STANDING,
): boolean {
  return held.length > 0 && held.every(id => {
    const back = removalBackAtMs(unit, id, atMs, startMs, cleanses, pets, charmed, say);
    if (hasCleanseReactionTime(back, endMs)) return false;
    if (onBurn && !charmed && !isCastPricedRemoval(id)) {
      const at = (atMs - startMs) / 1000;
      for (const c of ordinaryCleanseHistory(unit, id, cleanses, at)) {
        if (c.timeSeconds < at) onBurn(c);
      }
    }
    return true;
  });
}

/** Name a personal button only if it leaves time to react. */
export function spentOrdinaryRemovals(
  units: readonly ICombatUnit[],
  cleanses: readonly IDispelEvent[],
  type: DispelType,
  from: number,
  to: number,
): NonNullable<ICleanseWindowRef["spentOrdinary"]> {
  const spent: { unitId: string; spellId: string }[] = [];
  for (const unit of units) {
    for (const id of removalSpellIdsFor(unit, type)) {
      if (isCastPricedRemoval(id)) continue;
      const times = ordinaryCleanseHistory(unit, id, cleanses, from).map(c => c.timeSeconds);
      if (!hasCleanseReactionTime(ordinaryCleanseBackAt(unit, id, times, from) * 1000, to * 1000))
        spent.push({ unitId: unit.id, spellId: id });
    }
  }
  return spent;
}

/** Did the debuffed unit free ITSELF with a rider (its own form shift /
 * movement ability, or a form expiring) at this removal? User ruling
 * 2026-09-24 (reliability audit D1): 「自己变形解掉的，当然不算」 — such a
 * window is not a cleanse window at all. */
export function wasRemovedBySelfRider(
  allyCleanse: IDispelEvent[],
  spellId: string,
  targetName: string,
  removalSeconds: number,
): boolean {
  return allyCleanse.some(
    (d) =>
      d.dispelKind === "rider" &&
      d.sourceName === targetName &&
      d.removedSpellId === spellId &&
      d.targetName === targetName &&
      Math.abs(d.timeSeconds - removalSeconds) <= ALLY_DISPEL_MATCH_TOLERANCE_S,
  );
}

/**
 * Exemption-context suffix for the [UNCLEANSED DEBUFF] timeline line.
 * cleanseWasOnCD used to be rendered only on the single "worst" entry of the
 * DISPEL SUMMARY; the findings model reads mostly the timeline, where it saw a
 * missed cleanse with no exemption context and went on blaming the healer.
 * (Windows where every dispeller was CC'd throughout are skipped at the
 * source and never reach here — no annotation needed.)
 */
export function formatMissedCleanseExemption(
  w: Pick<
    IMissedCleanseWindow,
    | "cleanseWasOnCD"
    | "cdUntold"
    | "cdBurnedOn"
    | "dispellersLockedOut"
    | "lockUntold"
    | "dispellersBlockedS"
    | "losReachable"
    | "reachFromSeconds"
    | "timeSeconds"
    | "durationSeconds"
    | "drChainRisk"
  >,
): string {
  let out = "";
  if (w.cleanseWasOnCD && !w.cdUntold) {
    const burned = w.cdBurnedOn
      ? ` (used on ${w.cdBurnedOn.spellName} ${w.cdBurnedOn.secondsBefore.toFixed(1)}s before)`
      : "";
    out += ` | cleanse was ON CD${burned}`;
  }
  // Feasibility gates (2026-08-02): infeasible windows are still rendered (the
  // fact layer hides nothing), but carry explicit exemption context so the
  // model stops calling an impossible dispel a mistake.
  if (w.dispellersLockedOut && !w.lockUntold)
    out += ` | dispellers were CC'd/locked out${blockedForText(w.dispellersBlockedS)} — not actionable`;
  out += noReachText(w, "dispeller", "debuff", MISSED_CLEANSE_THRESHOLD_S);
  if (w.drChainRisk)
    out +=
      " | target's DR was fresh and the enemy re-CC'd right after — a dispel here likely trades into a full-duration chain; advise cautiously, not as a mistake";
  return out;
}

/**
 * B-tier B13d (user ruling 2026-10-06, "照出但加注"): while this buff sat
 * unpurged, did `ownerName` take the SAME caster's other copy of it off
 * another enemy? 0068182d 0:17: Blessing of Freedom "unpurged for 8s" on the
 * Paladin while the owner Spellstole the Paladin's Freedom off the Warrior
 * at 0:20. The line still prints; this is the note it gains.
 *
 * "The same caster's" is read off the auras: the unit that applied this
 * buff to the window's enemy (latest SPELL_AURA_APPLIED of the id at or
 * before the window's start) must be the one that applied the removed copy
 * to its target (latest at or before the removal). A copy whose source the
 * log does not show is not claimed. The removal must fall inside the
 * window, be the owner's, and be on a different enemy. The first such
 * removal is returned.
 */
export function ownerRemovedOtherCopy(
  miss: Pick<
    IMissedPurgeWindow,
    "timeSeconds" | "durationSeconds" | "enemyName" | "spellId"
  >,
  ownerName: string,
  ourPurges: readonly IDispelEvent[],
  enemies: ReadonlyArray<Pick<ICombatUnit, "name" | "auraEvents">>,
  matchStartMs: number,
): { atSeconds: number; isSpellSteal: boolean } | null {
  /** who applied `spellId` to `unitName`, as of round second `atS` */
  const sourceOf = (unitName: string, atS: number): string | undefined => {
    const unit = enemies.find((e) => e.name === unitName);
    const atMs = matchStartMs + atS * 1000 + AURA_SOURCE_SLACK_MS;
    let src: string | undefined;
    let best = -Infinity;
    for (const a of unit?.auraEvents ?? []) {
      if (a.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
      if (a.spellId !== miss.spellId || a.timestamp > atMs) continue;
      if (a.timestamp >= best) {
        best = a.timestamp;
        src = a.srcUnitId || undefined;
      }
    }
    return src;
  };
  const caster = sourceOf(miss.enemyName, miss.timeSeconds);
  if (!caster) return null;
  const end = miss.timeSeconds + miss.durationSeconds;
  const hit = ourPurges
    .filter(
      (p) =>
        p.sourceName === ownerName &&
        p.removedSpellId === miss.spellId &&
        p.targetName !== miss.enemyName &&
        p.timeSeconds >= miss.timeSeconds &&
        p.timeSeconds <= end &&
        sourceOf(p.targetName, p.timeSeconds) === caster,
    )
    .sort((a, b) => a.timeSeconds - b.timeSeconds)[0];
  return hit
    ? { atSeconds: hit.timeSeconds, isSpellSteal: hit.isSpellSteal }
    : null;
}
/** A buff's SPELL_AURA_APPLIED may be written a tick after the instant a
 * window or a removal is stamped at. */
const AURA_SOURCE_SLACK_MS = 100;

/**
 * Why a missed-purge window was not actionable for the purgers its facts
 * describe — the three conditions `formatMissedPurgeExemption` words as "not
 * actionable". ONE predicate, two readers: that formatter (the prompt's
 * `[MISSED PURGE OPPORTUNITY]` line) and the desktop dispel panel's scoped
 * rows (B-tier X1), so the panel cannot label a window differently from the
 * prompt.
 *  - lockedOut: every purger was CC'd / locked out for the window;
 *  - noReach: no purger had range / line of sight in the reaction window
 *    (`false` only — unknown is not a reason);
 *  - reachedInTime: of those, one came in reach later with the reaction bar
 *    still left of the buff (fact7 D66): no verdict moves, `noReach` stays
 *    what the gates and the desktop's card read, but the lines do not say
 *    "not actionable" of it;
 *  - onCooldownThroughout: the removal came back with less of the buff left
 *    than the reaction threshold plus its own cast time.
 */
export function missedPurgeNotActionable(
  w: Pick<
    IMissedPurgeWindow,
    | "purgersLockedOut"
    | "losReachable"
    | "reachFromSeconds"
    | "purgeReadyAtSeconds"
    | "timeSeconds"
    | "durationSeconds"
    | "viaScopedTool"
    | "cdUntold"
  >,
): {
  lockedOut: boolean;
  noReach: boolean;
  reachedInTime: boolean;
  onCooldownThroughout: boolean;
} {
  const barS = missedPurgeBarS(w);
  return {
    lockedOut: w.purgersLockedOut,
    noReach: w.losReachable === false,
    reachedInTime:
      w.losReachable === false &&
      w.reachFromSeconds !== undefined &&
      w.timeSeconds + w.durationSeconds - w.reachFromSeconds >= barS,
    onCooldownThroughout:
      // (a return nobody dates may have been in time)
      w.purgeReadyAtSeconds !== undefined &&
      w.purgeReadyAtSeconds !== Infinity &&
      !w.cdUntold &&
      w.timeSeconds + w.durationSeconds - w.purgeReadyAtSeconds < barS,
  };
}

/** The buff that must be left for a purge to be answerable: the reaction
 * threshold plus the removal's own cast time. */
function missedPurgeBarS(w: Pick<IMissedPurgeWindow, "viaScopedTool">): number {
  return MISSED_PURGE_THRESHOLD_S + (w.viaScopedTool?.castSeconds ?? 0);
}

/** fact2 (2026-10-20): the measured share behind a "CC'd/locked out"
 *  exemption — ` for N.Ns of it` (the desktop dispel list prints the same
 *  number through `blockedSecondsText`), floored to 0.1 s like the menu's
 *  `dispellersCcS`. The gate is free time < the reaction bar, so the blocked
 *  part can be well under half the window (a 2.2 s Sleep Walk in a 5 s
 *  Blessing of Sanctuary); the old wording ("for most of this", or nothing)
 *  claimed more than the log shows. Empty when unmeasured. */
export function blockedSecondsText(
  blockedS: number | undefined,
): string | undefined {
  if (blockedS === undefined) return undefined;
  return (Math.floor(blockedS * 10 + 1e-9) / 10).toFixed(1);
}
function blockedForText(blockedS: number | undefined): string {
  const s = blockedSecondsText(blockedS);
  return s === undefined ? "" : ` for ${s}s of it`;
}

/** Feasibility-exemption suffix for the [MISSED PURGE OPPORTUNITY] line (same
 *  treatment as the cleanse side). */
export function formatMissedPurgeExemption(
  w: Pick<
    IMissedPurgeWindow,
    | "purgersLockedOut"
    | "purgersBlockedS"
    | "lockUntold"
    | "losReachable"
    | "reachFromSeconds"
    | "cdUntold"
    | "purgeReadyAtSeconds"
    | "timeSeconds"
    | "durationSeconds"
    | "viaScopedTool"
    | "cdGatedPurgerLeftOut"
  >,
): string {
  let out = "";
  // P-P5b = C: the owner's removal for this buff is a scoped one — name it,
  // the facts after it are that tool's cooldown and reach
  if (w.viaScopedTool)
    out += ` | your removal for it: ${w.viaScopedTool.name} (${w.viaScopedTool.note})`;
  const why = missedPurgeNotActionable(w);
  if (why.lockedOut && !w.lockUntold)
    out += ` | purgers were CC'd/locked out${blockedForText(w.purgersBlockedS)} — not actionable`;
  out += noReachText(
    w,
    w.cdGatedPurgerLeftOut ? "purger without a cooldown" : "purger",
    "buff",
    missedPurgeBarS(w),
  );
  // F-P7 (codex r2 09-30): say WHEN the purge came back — "on cooldown at
  // application" alone hides 9 s of a buff that was purgeable after.
  // …and where nobody can (`stackReadiness.ts` `backAtMs`), that it was down
  // is all there is to say
  if (w.cdUntold) return out;
  if (w.purgeReadyAtSeconds === Infinity)
    out += " | purge on cooldown at application";
  else if (w.purgeReadyAtSeconds !== undefined) {
    const left = w.timeSeconds + w.durationSeconds - w.purgeReadyAtSeconds;
    out += why.onCooldownThroughout
      ? ` | purge on cooldown for the whole buff (ready ${fmtTime(cdWholeSecond(w.purgeReadyAtSeconds))}) — not actionable`
      : ` | purge on cooldown at application — ready at ${fmtTime(cdWholeSecond(w.purgeReadyAtSeconds))} (${Math.round(left)}s of the buff left)`;
  }
  return out;
}

export function reconstructDispelSummary(
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  // zoneId lets feasibility gate a look up arena geometry (LoS); omit it and
  // the gate judges on range alone (still tri-state). The legacy match carries
  // it under startInfo (triage missed-cleanse F-C9: every caller passed the
  // legacy match, so LoS was never evaluated).
  combat: {
    startTime: number;
    endTime: number;
    zoneId?: string;
    startInfo?: { zoneId?: string; bracket?: string };
    // the round's units, for `roundEndMs` (missed-cleanse F-C3); absent =
    // the round ends at `endTime`
    units?: Record<string, unknown> | ReadonlyArray<unknown>;
  },
  // B45: friendly pet/guardian units whose dispels should be attributed to their owner player
  friendlyPets: ICombatUnit[] = [],
  // Coverage tail fix: dispels by enemy pets (Felhunter Devour Magic etc.)
  // previously landed in no bucket at all, leaving hostilePurges blind to pet
  // purges — completed symmetrically with friendlyPets.
  enemyPets: ICombatUnit[] = [],
): IDispelSummary {
  // T81: the dispel dashboard, the candidate menu, the prompt context and
  // every deep-dive pack ask for the same summary; one per round object and
  // argument identity. Shared and read-only — except the missed-purge rows:
  // `annotateMissedPurgesWithKillWindows` writes `duringKillWindow` onto
  // them, each caller against its own kill windows, so every caller gets its
  // own copy of those rows (and its own summary object), as it always had.
  const shared = roundValue(
    combat,
    `dispelSummary|${unitTokens(friends)}|${unitTokens(enemies)}|${unitTokens(friendlyPets)}|${unitTokens(enemyPets)}`,
    mixFingerprintString(
      mixFingerprintString(
        roundFingerprint(combat, friends, enemies, friendlyPets, enemyPets),
        combat.zoneId ?? combat.startInfo?.zoneId,
      ),
      combat.startInfo?.bracket,
    ),
    () =>
      reconstructDispelSummaryUncached(
        friends,
        enemies,
        combat,
        friendlyPets,
        enemyPets,
      ),
  );
  return {
    ...shared,
    missedPurgeWindows: shared.missedPurgeWindows.map((w) => ({ ...w })),
    ...(shared.scopedMissedPurgeWindows
      ? {
          scopedMissedPurgeWindows: shared.scopedMissedPurgeWindows.map(
            (w) => ({ ...w }),
          ),
        }
      : {}),
  };
}

/** Build the round's shared opportunity reader once. Pet availability,
 * charm, death and school lockouts all affect the eligible buttons. */
export function cleanseOpportunitiesForRound(
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  combat: Parameters<typeof reconstructDispelSummary>[2],
  friendlyPets: ICombatUnit[] = [],
  enemyPets: ICombatUnit[] = [],
) {
  const zoneId = combat.zoneId ?? combat.startInfo?.zoneId;
  const roundEnd = roundEndMs(combat);
  // Whose side a damage row's source is on, for `postCcDamage`'s
  // redistribution rule — the round's roster as every pressure reader builds
  // it; the units this call was handed when the caller passed no roster.
  const roundUnits = (
    Array.isArray(combat.units)
      ? combat.units
      : Object.values(combat.units ?? {})
  ) as ICombatUnit[];
  const rosterUnits =
    roundUnits.length > 0
      ? roundUnits
      : [...friends, ...enemies, ...friendlyPets, ...enemyPets];
  // "dispeller / purger was locked out" reads the one cannot-cast predicate
  // with pets and totems as sources (a Felhunter's Spell Lock locks as hard
  // as a Kick; triage 2026-09-29 H23) — `enemyIds` stays players-only for its
  // other readers here (DR history, aura attribution).
  // `units`: the round's roster, so a removal the dispeller's PET casts
  // (Devour Magic, Singe Magic) is asked of the pet and not of its owner
  // (`cannotCastIntervalsForSpells`).
  const cannotCastSrc: CannotCastSrc = {
    enemyIds: new Set([...enemies, ...enemyPets].map(u => u.id)),
    units: rosterUnits,
    memo: new Map(),
  };
  // …and with nothing counted but what the action stack proves
  const provenSrc: CannotCastSrc | undefined = stackOn()
    ? { ...cannotCastSrc, say: PROVEN, memo: new Map() }
    : undefined;
  /** what a line says of the locks is said where it is the same with the
   * unknown ones no lock and all of them one (`untold`) */
  const eitherWay: readonly [CannotCastSrc, CannotCastSrc] | undefined =
    dropsUnknown()
      ? [{ ...cannotCastSrc, say: MAYBE, memo: new Map() }, provenSrc!]
      : undefined;
  const teamDispelCapability = buildTeamDispelCapability(friends, rosterUnits);
  // Reliability round 2 W1d (2026-09-25): a charmed teammate (Mind Control)
  // is hostile for the duration — a friendly Cleanse cannot touch anything
  // on them; only an offensive purge can, and only Magic (a5a8d31b: "your
  // Cleanse was available" on a Mind-Controlled rogue, a team with no
  // purge). Everything else keeps the defensive-cleanse capability.
  const friendlyPurgers = friends.filter((f) =>
    canOffensivePurge(
      f,
      roundUnits.length > 0 ? roundUnits : undefined,
      roundEnd,
    ),
  );
  // a warlock purges only while the Felhunter is the pet out (F16 retest
  // idx 50: a mid-round swap to a Sayaad) — the window must leave it the
  // reaction bar of Felhunter time
  const purgePetSpanCache = new Map<
    string,
    ReturnType<typeof warlockPurgePetSpans>
  >();
  const purgePetOutDuring = (
    u: ICombatUnit,
    fromMs: number,
    toMs: number,
  ): boolean => {
    if (roundUnits.length === 0) return true;
    if (!purgePetSpanCache.has(u.id))
      purgePetSpanCache.set(
        u.id,
        warlockPurgePetSpans(u, roundUnits, combat.startTime, roundEnd),
      );
    const spans = purgePetSpanCache.get(u.id);
    if (spans === undefined) return true;
    const fromS = (fromMs - combat.startTime) / 1000;
    const toS = (toMs - combat.startTime) / 1000;
    return spans.some(
      (sp) =>
        Math.min(toS, sp.toSeconds) - Math.max(fromS, sp.fromSeconds) >=
        MISSED_PURGE_THRESHOLD_S,
    );
  };
  // T631 (ruling R185): a warlock cleanses Magic only while the Imp is the
  // pet out — the same reading, for the Imp's spans
  const cleansePetSpanCache = new Map<
    string,
    ReturnType<typeof warlockCleansePetSpans>
  >();
  const cleansePetOutDuring = (
    u: ICombatUnit,
    fromMs: number,
    toMs: number,
  ): boolean => {
    if (!WARLOCK_SPECS.has(u.spec) || roundUnits.length === 0) return true;
    // a sacrificed Imp's Singe Magic is the warlock's own button
    if (warlockHoldsSacrificedCleanse(u)) return true;
    if (!cleansePetSpanCache.has(u.id))
      cleansePetSpanCache.set(
        u.id,
        warlockCleansePetSpans(u, roundUnits, combat.startTime, roundEnd),
      );
    return cleansePetSpansCover(
      cleansePetSpanCache.get(u.id),
      combat.startTime,
      fromMs,
      toMs,
    );
  };
  // Singe Magic's 30 yd run from the Imp, not the warlock: the reach door
  // sweeps the Imp's own positions for a warlock dispeller (none logged:
  // the warlock's, as before) — `cleanseReachUnitAt`
  // …and the control door reads the same spans: outside them Singe Magic
  // is locked (`cannotCastOf`; codex 85-tk-L13-T631-1 #6: an Imp stunned
  // until its death read free for the rest of the window)
  cannotCastSrc.cleansePetAbsentOf = (u) => {
    if (!WARLOCK_SPECS.has(u.spec) || roundUnits.length === 0) return [];
    if (warlockHoldsSacrificedCleanse(u)) return [];
    if (!cleansePetSpanCache.has(u.id))
      cleansePetSpanCache.set(
        u.id,
        warlockCleansePetSpans(u, roundUnits, combat.startTime, roundEnd),
      );
    const spans = cleansePetSpanCache.get(u.id);
    return spans === undefined
      ? []
      : purgePetAbsentSpansMs(spans, combat.startTime);
  };
  // …and the feasibility reads the same spans: outside them the warlock's
  // purge is locked (`cannotCastOf`)
  cannotCastSrc.purgePetAbsentOf = (u) => {
    if (roundUnits.length === 0) return [];
    if (!purgePetSpanCache.has(u.id))
      purgePetSpanCache.set(
        u.id,
        warlockPurgePetSpans(u, roundUnits, combat.startTime, roundEnd),
      );
    const spans = purgePetSpanCache.get(u.id);
    return spans === undefined
      ? []
      : purgePetAbsentSpansMs(spans, combat.startTime);
  };
  const removalIdsForOpportunity = (
    d: ICombatUnit,
    type: DispelType,
    charmed: boolean,
    target: ICombatUnit,
    fromMs: number,
    toMs: number,
  ): readonly string[] => {
      const base = expectedRemovalSpellIdsFor(d, type, charmed);
      if (!holdsGrimoireImpLord(d, rosterUnits) || type !== "Magic" || charmed) return base;
      const special = impLordCleanseAt(d, target.name, fromMs, Math.min(toMs, fromMs + MISSED_CLEANSE_THRESHOLD_S * 1000), rosterUnits);
      const ordinary = canDefensiveCleanse(d, type) && cleansePetOutDuring(d, fromMs, toMs) ? base : [];
      return special === undefined ? ordinary : [...ordinary, special];
    };
  const capableFor = (
    type: DispelType,
    target: ICombatUnit,
    fromMs: number,
    toMs: number,
  ): { units: ICombatUnit[]; charmed: boolean; heldThisRound?: boolean } =>
    // charmed for all but < MISSED_CLEANSE_THRESHOLD_S of the window — the
    // same reaction floor the dispellers-locked-out gate uses
    charmedThrough(target, fromMs, toMs, MISSED_CLEANSE_THRESHOLD_S * 1000)
      ? {
          units:
            type === "Magic"
              ? friendlyPurgers.filter(
                  (u) =>
                    u.id !== target.id && purgePetOutDuring(u, fromMs, toMs),
                )
              : [],
          charmed: true,
        }
      : {
          units: (teamDispelCapability.get(type) ?? []).filter(
            (u) =>
              (type !== "Magic" ||
                (holdsGrimoireImpLord(u, rosterUnits)
                  ? removalIdsForOpportunity(u, type, false, target, fromMs, toMs).length > 0
                  : holdsExpectedCleanse(u, type) && cleansePetOutDuring(u, fromMs, toMs))) &&
              // R242: a Reverse Magic holder only where it could use it
              (!reverseMagicIsTheRemoval(u, type, false) ||
                reverseMagicOn(u, target, type, fromMs, toMs).fromMs !== undefined),
          ),
          charmed: false,
          // someone holds a removal of this type this round, in the window
          // or not, a reserved one included (the no-one-alive guard reads it:
          // a team whose only Magic removal is Mass Dispel has no window)
          heldThisRound: (teamDispelCapability.get(type) ?? []).length > 0,
        };
  const opportunityCtx = {
    cannotCastSrc, pets: friendlyPets, roundUnits, rosterUnits, zoneId,
    startMs: combat.startTime,
  };
  // R242 (T679): a Reverse Magic holder is a window's dispeller only when it
  // had its opportunity in it; the window records the ones that had
  // (`reverseMagicReadyIds`), which is what the owner / teammate credit of an
  // older summary reads (`canRemoveAtWindow`). One whose missing positions
  // may hide the opportunity is no dispeller, and is not denied either
  // (`unknownReachIds`).
  const reverseMagicMemo = new Map<string, ReturnType<typeof removalOpportunity>>();
  const reverseMagicOn = (
    d: ICombatUnit,
    target: ICombatUnit,
    type: DispelType,
    fromMs: number,
    toMs: number,
  ) => {
    const k = `${d.id}|${target.id}|${type}|${fromMs}|${toMs}`;
    let v = reverseMagicMemo.get(k);
    if (v === undefined) {
      v = removalOpportunity(
        d, REVERSE_MAGIC_SPELL_ID, type, target, fromMs, toMs, false,
        { ...opportunityCtx, cleanses: [] },
      );
      reverseMagicMemo.set(k, v);
    }
    return v;
  };
  const reverseMagicUnknown = (
    type: DispelType, target: ICombatUnit, fromMs: number, toMs: number, charmed: boolean,
  ): string[] =>
    (charmed ? [] : teamDispelCapability.get(type) ?? [])
      .filter((u) => {
        if (!reverseMagicIsTheRemoval(u, type, charmed)) return false;
        const o = reverseMagicOn(u, target, type, fromMs, toMs);
        return o.fromMs === undefined && o.unknownReach;
      })
      .map((u) => u.id);
  const reverseMagicReadyField = (
    dispellers: readonly ICombatUnit[],
    type: DispelType,
    charmed: boolean,
  ): { reverseMagicReadyIds?: string[] } => {
    const ids = dispellers
      .filter((d) => reverseMagicIsTheRemoval(d, type, charmed))
      .map((d) => d.id);
    return ids.length > 0 ? { reverseMagicReadyIds: ids } : {};
  };
  const activeFor = (type: DispelType, target: ICombatUnit, fromMs: number, toMs: number) => {
    const cap = capableFor(type, target, fromMs, toMs);
    const removalIds = (d: ICombatUnit) =>
      removalIdsForOpportunity(d, type, cap.charmed, target, fromMs, toMs);
    const capableDispellers = aliveAt(cap.units, fromMs);
    const activeUnder = (src: CannotCastSrc) => capableDispellers.filter(d =>
      !isPurgerFullyBlockedDuringWindow(d, fromMs, toMs, src, removalIds(d)));
    return { ...cap, removalIds, capableDispellers, activeDispellers: activeUnder(cannotCastSrc), activeUnder };
  };
  // Early team reach remains a timeline annotation, independent of the menu.
  const cleanseReach = (
    windowDispelType: DispelType, unit: ICombatUnit, applyTs: number, toMs: number,
    only?: readonly ICombatUnit[], onlyCharmed?: boolean,
  ) => {
    const cap = capableFor(windowDispelType, unit, applyTs, toMs);
    const charmed = onlyCharmed ?? cap.charmed;
    const capableDispellers = only ?? aliveAt(cap.units, applyTs);
    const sources = new Map<ICombatUnit, number>();
    for (const d of capableDispellers) {
      const choices = charmed
        ? [{
            caster: cleanseReachUnitAt(d, windowDispelType, roundUnits, applyTs),
            yards: cleanseReachYardsAt(d, windowDispelType, applyTs, friendlyPets),
          }]
        : cleanseReachSourcesAt(d, unit, windowDispelType, roundUnits, applyTs, toMs);
      for (const { caster, yards } of choices)
        sources.set(caster, Math.max(sources.get(caster) ?? 0, yards));
    }
    return reachFacts(
      [...sources.keys()], unit, applyTs, MISSED_CLEANSE_THRESHOLD_S * 1000,
      toMs, zoneId, (d) => sources.get(d)!, combat.startTime,
    );
  };
  // Each caster's own opportunity with each button (`removalOpportunity`).
  const actionableFor = (
    type: DispelType, target: ICombatUnit, fromMs: number, toMs: number,
    cleanses: readonly IDispelEvent[], late: boolean,
  ) => {
    const { activeDispellers, removalIds, charmed } = activeFor(type, target, fromMs, toMs);
    const choices: { unitId: string; spellId: string; fromMs: number }[] = [];
    const unknownReach = new Set<string>(
      reverseMagicUnknown(type, target, fromMs, toMs, charmed),
    );
    for (const unit of activeDispellers) {
      for (const id of removalIds(unit)) {
        const o = removalOpportunity(unit, id, type, target, fromMs, toMs, charmed, {
          ...opportunityCtx, cleanses,
        });
        if (o.unknownReach) unknownReach.add(unit.id);
        if (o.fromMs !== undefined)
          choices.push({ unitId: unit.id, spellId: id, fromMs: o.fromMs });
      }
    }
    const first = Math.min(...choices.map(c => c.fromMs));
    return {
      unknownReachIds: [...unknownReach].filter(id => !choices.some(c => c.unitId === id)),
      choices: late ? choices.filter(c => c.fromMs === first) : choices,
      laterDispellerIds: late
        ? [...new Set(choices.filter(c => c.fromMs > first).map(c => c.unitId))]
        : [],
      seconds: Number.isFinite(first) ? (toMs - first) / 1000 : undefined,
    };
  };
  return {
    zoneId, roundEnd, roundUnits, rosterUnits, cannotCastSrc, friendlyPurgers, purgePetOutDuring,
    capableFor, removalIdsForOpportunity, activeFor, actionableFor, cleanseReach,
    provenSrc, eitherWay, reverseMagicReadyField,
  };
}

function reconstructDispelSummaryUncached(
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  // zoneId lets feasibility gate a look up arena geometry (LoS); omit it and
  // the gate judges on range alone (still tri-state). The legacy match carries
  // it under startInfo (triage missed-cleanse F-C9: every caller passed the
  // legacy match, so LoS was never evaluated).
  combat: {
    startTime: number;
    endTime: number;
    zoneId?: string;
    startInfo?: { zoneId?: string; bracket?: string };
    // the round's units, for `roundEndMs` (missed-cleanse F-C3); absent =
    // the round ends at `endTime`
    units?: Record<string, unknown> | ReadonlyArray<unknown>;
  },
  // B45: friendly pet/guardian units whose dispels should be attributed to their owner player
  friendlyPets: ICombatUnit[] = [],
  // Coverage tail fix: dispels by enemy pets (Felhunter Devour Magic etc.)
  // previously landed in no bucket at all, leaving hostilePurges blind to pet
  // purges — completed symmetrically with friendlyPets.
  enemyPets: ICombatUnit[] = [],
): IDispelSummary {
  const {
    zoneId, roundEnd, roundUnits, rosterUnits, cannotCastSrc, friendlyPurgers, purgePetOutDuring,
    capableFor, removalIdsForOpportunity, activeFor, actionableFor, cleanseReach,
    provenSrc, eitherWay, reverseMagicReadyField,
  } = cleanseOpportunitiesForRound(friends, enemies, combat, friendlyPets, enemyPets);
  const rosterSides = buildRosterSides(rosterUnits);
  const friendlyIds = new Set(friends.map((u) => u.id));
  const enemyIds = new Set(enemies.map((u) => u.id));
  // B45: pets are also considered friendly sources; owner lookup is via ownerId
  const friendlyPetIds = new Set(friendlyPets.map((u) => u.id));
  const enemyPetIds = new Set(enemyPets.map((u) => u.id));
  const friendlyPlayerById = new Map(friends.map((u) => [u.id, u]));
  const enemyPlayerById = new Map(enemies.map((u) => [u.id, u]));
  // the CC's possible casters for the DR history's recast test
  const rosterUnitById = new Map(rosterUnits.map((u) => [u.id, u]));
  const teamDispelTypes = buildTeamDispelTypes(friends);
  const unitMap = new Map<string, ICombatUnit>(
    [...friends, ...enemies, ...friendlyPets, ...enemyPets].map((u) => [
      u.id,
      u,
    ]),
  );

  const allyCleanse: IDispelEvent[] = [];
  const ourPurges: IDispelEvent[] = [];
  const hostilePurges: IDispelEvent[] = [];
  const summonTargetDispels: IDispelEvent[] = [];

  // Cast index keyed on the RAW source GUID of each cast (pets index their
  // own casts — see dispelKind.ts). Built once per call over every unit.
  const castIndex = buildCastMatchIndex(unitMap.values());

  for (const unit of [...friends, ...friendlyPets, ...enemies, ...enemyPets]) {
    const isPetUnit = friendlyPetIds.has(unit.id) || enemyPetIds.has(unit.id);
    // For pet units, attribute the dispel to the owner player (if known)
    const ownerPlayer = friendlyPetIds.has(unit.id)
      ? friendlyPlayerById.get(unit.ownerId)
      : enemyPetIds.has(unit.id)
        ? enemyPlayerById.get(unit.ownerId)
        : undefined;

    for (const action of unit.actionOut) {
      const isDispel = action.logLine.event === LogEvent.SPELL_DISPEL;
      const isSteal = action.logLine.event === LogEvent.SPELL_STOLEN;
      if (!isDispel && !isSteal) continue;
      // In the old parser CombatExtraSpellAction was a class; compat expresses
      // the same check via presence of the field
      if (action.extraSpellId === undefined) continue;

      const removedSpellId = action.extraSpellId;
      if (!removedSpellId) continue;

      // F16 retest (2026-10-21, idx 13): a removed disarm is a control on a
      // melee — filed Low it fell into the [MINOR DISPELS] fold below a DoT
      // (0c8b1932 1:11: one Purify took Faerie Swarm and Ignite; the line
      // named Ignite). The removal's tier only: an uncleansed disarm is no
      // missed-cleanse (the signed verdict matrix has no disarm row).
      const priority = removedDispelPriority(removedSpellId);
      const destUnit = unitMap.get(action.destUnitId);
      const loggedDispel = {
        srcUnitId: action.srcUnitId,
        srcOwnerId: unitMap.get(action.srcUnitId)?.ownerId,
        spellId: action.spellId,
        spellName: action.spellName,
        timestamp: action.timestamp,
        srcFlags: action.srcUnitFlags,
      };
      // a press on a teammate logged as the recipient's own dispel: the
      // presser is the actor and it is a deliberate press
      const {
        dispel: dispelToClassify,
        presserId,
        kind: dispelKind,
      } = dispelAsPressed(
        castIndex,
        loggedDispel,
        (id) => unitMap.get(id)?.reaction === unit.reaction,
      );
      const pressedByAlly =
        presserId === undefined ? undefined : unitMap.get(presserId);

      // Treat a pet owned by a friendly player as a friendly source
      // Pets passed via friendlyPets are always friendly — we already filtered them by reaction
      const srcFriendly =
        friendlyIds.has(unit.id) || friendlyPetIds.has(unit.id);
      const srcEnemy = enemyIds.has(unit.id) || enemyPetIds.has(unit.id);
      const destFriendly = friendlyIds.has(action.destUnitId);
      const destEnemy = enemyIds.has(action.destUnitId);

      // The removed debuff's caster sits on the opposite team of the unit it
      // was removed from (pet dests — neither set — get no Stellar attribution).
      const casterTeam = destFriendly ? enemies : destEnemy ? friends : [];
      const penaltyDesc = getDispelPenalty(
        removedSpellId,
        teamHasBalanceDruid(casterTeam),
        action.timestamp,
      );

      // B45: pet dispels are attributed to the owner player; source name shows the player
      // so Claude sees "[CLEANSE] Warlock dispelled X (pet)" rather than "[CLEANSE] Imp dispelled X"
      // A presser that is a pet is its owner's press: Master's Call from the
      // pet bar logs only the pet's cast, aimed at the hunter (85a6cad9 0:23).
      const pressOwner = pressedByAlly && unitMap.get(pressedByAlly.ownerId);
      const actor = pressOwner ?? pressedByAlly ?? ownerPlayer ?? unit;
      const sourceName = actor.name;
      const sourceSpec = specToString(actor.spec);

      const event: IDispelEvent = {
        timeSeconds: (action.timestamp - combat.startTime) / 1000,
        dispelSpellId: action.spellId ?? "",
        dispelSpellName: getEnglishSpellName(
          action.spellId ?? "",
          action.spellName,
        ),
        removedSpellId,
        removedSpellName: getEnglishSpellName(
          removedSpellId,
          action.extraSpellName,
        ),
        sourceName,
        sourceSpec,
        targetName: action.destUnitName,
        targetSpec: destUnit ? specToString(destUnit.spec) : "Unknown",
        priority,
        hasDispelPenalty: penaltyDesc !== undefined,
        penaltyDescription: penaltyDesc,
        isSpellSteal: isSteal,
        // B45: pet unit actions are always pet dispels; player actions only when srcUnit ≠ player
        isPetDispel: isPetUnit || action.srcUnitId !== unit.id,
        ...(isPetUnit || action.srcUnitId !== unit.id
          ? { summonUnitId: isPetUnit ? unit.id : action.srcUnitId }
          : {}),
        dispelKind,
        ...(dispelIsDelayedRepeat(castIndex, dispelToClassify)
          ? { delayedRepeat: true as const }
          : {}),
        // a removal a press of its source made: the dispelling spell's own
        // cast, or (fact2 C5) any press at that instant — a talent's rider
        // on a differently named button
        ...((dispelKind === "rider" &&
          dispelCameWithOwnCast(castIndex, dispelToClassify)) ||
        (dispelKind !== "deliberate" &&
          dispelRodeOwnPress(castIndex, dispelToClassify))
          ? { riderOfOwnCast: true as const }
          : {}),
        wasFatal: false,
      };

      const targetUnitForPenalty = ownerPlayer ?? unit;

      if (penaltyDesc !== undefined) {
        const fatalDeath = getFatalDeath(
          targetUnitForPenalty,
          action.timestamp,
        );
        if (fatalDeath) {
          event.wasFatal = true;
          event.fatalUnitName = fatalDeath.name;
          event.fatalUnitSpec = fatalDeath.spec;
        }

        // The owner gets credit, but the actual dispelling unit takes the CC.
        const backlash = dispelBacklashAuraId(
          unitMap.get(action.srcUnitId),
          removedSpellId,
          action.timestamp,
          100,
        );
        if (backlash) event.backlashCcSpellId = backlash;
      }

      if (srcFriendly && destFriendly) {
        // We cleansed a debuff off our ally
        if (penaltyDesc !== undefined) {
          // Measure backlash: damage to the dispeller in the window before and after
          const ts = action.timestamp;
          // what the dispeller TOOK: a teammate's moved health is no hit
          // on it (`isRedistributedDamageRow`, rulings R84 / R87, T231)
          event.penaltyDamageTaken = targetUnitForPenalty.damageIn
            .filter(
              (d) =>
                d.logLine.timestamp >= ts &&
                d.logLine.timestamp <= ts + PENALTY_WINDOW_MS &&
                !isRedistributedDamageRow(targetUnitForPenalty, d, rosterSides),
            )
            .reduce((sum, d) => sum + Math.abs(d.effectiveAmount), 0);
          event.penaltyDamageBaseline = targetUnitForPenalty.damageIn
            .filter(
              (d) =>
                d.logLine.timestamp >= ts - PENALTY_WINDOW_MS &&
                d.logLine.timestamp < ts &&
                !isRedistributedDamageRow(targetUnitForPenalty, d, rosterSides),
            )
            .reduce((sum, d) => sum + Math.abs(d.effectiveAmount), 0);
        }
        allyCleanse.push(event);
      } else if (srcFriendly && destEnemy) {
        // We purged / spell-stole a buff off an enemy
        ourPurges.push(event);
      } else if (srcEnemy && destFriendly) {
        // Enemy stripped a buff off us
        hostilePurges.push(event);
      } else if ((srcFriendly || srcEnemy) && !destFriendly && !destEnemy) {
        // T489 (R124): off a rostered player's summon — printed, in no count
        const summon = destUnit ?? rosterUnitById.get(action.destUnitId);
        const owner = summon?.ownerId
          ? (friendlyPlayerById.get(summon.ownerId) ??
            enemyPlayerById.get(summon.ownerId))
          : undefined;
        if (owner)
          summonTargetDispels.push({
            ...event,
            targetSummonUnitId: action.destUnitId,
            targetOwnerName: owner.name,
            targetOwnerFriendly: friendlyPlayerById.has(owner.id),
            sourceFriendly: srcFriendly,
          });
      }
    }
  }

  allyCleanse.sort((a, b) => a.timeSeconds - b.timeSeconds);
  const personalSpends = (type: DispelType, fromMs: number, toMs: number) => {
    const spentOrdinary = spentOrdinaryRemovals(
      friends, allyCleanse, type,
      (fromMs - combat.startTime) / 1000, (toMs - combat.startTime) / 1000,
    );
    return spentOrdinary.length ? { spentOrdinary } : {};
  };
  ourPurges.sort((a, b) => a.timeSeconds - b.timeSeconds);
  hostilePurges.sort((a, b) => a.timeSeconds - b.timeSeconds);
  summonTargetDispels.sort((a, b) => a.timeSeconds - b.timeSeconds);

  // Missed cleanse detection: Critical/High CC on friendly by enemy lasting > threshold without dispel.
  // SPELL_AURA_BROKEN_SPELL = broke from incoming damage (not a missed cleanse, the CC ended by other means).
  const missedCleanseWindows: IMissedCleanseWindow[] = [];
  // DISPEL-002 (2026-08-06, signal-expansion batch 1): populated inside the
  // same loop below, in the `removedByDispel` branch — see IDispelSummary's
  // doc comment for why this is a separate array from missedCleanseWindows.
  const lateCleanseWindows: IMissedCleanseWindow[] = [];

  // Efficiency tracking: per friendly unit, count CC windows and cleansed/missed
  const efficiencyMap = new Map<
    string,
    {
      targetName: string;
      targetSpec: string;
      totalCCWindows: number;
      cleanseCount: number;
      missedCount: number;
      brokenCount: number;
      untold?: true;
    }
  >();

  for (const unit of friends) {
    // 裁定册的目标角色轴(治疗/近战/远程)—— 与裁定网页同一划分。
    const role: "healer" | "melee" | "ranged" = isHealerSpec(unit.spec)
      ? "healer"
      : isMeleeSpec(unit.spec)
        ? "melee"
        : "ranged";
    // agy 40-FT-94 #2 / #3, 40-FT-95: the CC pairings' walk
    // (`buildCcCategoryHistory`, `disarmIntervals`) — keyed by spell AND
    // source; a removal closes its source's open application, else the
    // earliest open one of the spell (`matchPendingCcKey`: a BROKEN names the
    // breaker), and is consumed. It used to pair every APPLIED with the
    // first later removal of the spell, whoever's.
    const windows = new Map<
      string,
      {
        ts: number;
        spellName: string;
        src: string;
        removal: {
          ts: number;
          brokenByDamage: boolean;
          /** the window closed on its aura's own SPELL_AURA_REMOVED row —
           * not on a bare BROKEN row, nor on an end inferred from a later
           * application (T118 credits a freedom cast only at a logged
           * removal: codex 85-tk-L-T118-1c #1, batch review
           * 80-PIPE-91-B80b #1) */
          removedRow?: boolean;
        };
      }[]
    >();
    const pending = new Map<
      string,
      { applyMs: number; spellId: string; spellName: string; src: string }
    >();
    const closeWindow = (
      open: {
        applyMs: number;
        spellId: string;
        spellName: string;
        src: string;
      },
      removal: {
        ts: number;
        brokenByDamage: boolean;
        /** the window closed on its aura's own SPELL_AURA_REMOVED row —
         * not on a bare BROKEN row, nor on an end inferred from a later
         * application (T118 credits a freedom cast only at a logged
         * removal: codex 85-tk-L-T118-1c #1, batch review
         * 80-PIPE-91-B80b #1) */
        removedRow?: boolean;
      },
    ) =>
      windows.set(open.spellId, [
        ...(windows.get(open.spellId) ?? []),
        { ts: open.applyMs, spellName: open.spellName, src: open.src, removal },
      ]);
    const lengthOf = (spellId: string, srcUnitId: string, applyMs: number) =>
      ccFullDurationForApplication(
        spellId,
        enemyPlayerById.get(srcUnitId),
        ccLandingStateAtMs(unit, spellId, applyMs),
      ) ?? null;
    // A BROKEN line its aura's own REMOVED follows is not the end (FT-T08):
    // the window closes at the REMOVED, which still carries "broken by
    // damage" when a BROKEN_SPELL line from an enemy came before it — the
    // lines this loop read as a removal before (it only reads enemy-sourced
    // events).
    const notTheEnd = supersededAuraBreaks(unit.auraEvents);
    // WO3 Part 2 (readers.json fact 3): one re-broadcast is one
    // application (`dropAuraRebroadcasts`) — it used to end the window at
    // its own ms and pair the re-APPLIED with the same-ms REMOVED
    // … unless its source recast it (`ccRecastSplitsResend`, fact1215
    // 112-1 — codex 20-F15-35: a Polymorph recast 1 ms after its expiry
    // read as one 7 s control here and a late cleanse)
    for (const aura of dropAuraRebroadcasts(
      unit.auraEvents,
      ccRecastSplitsResend(unit.id, unit.auraEvents, (id) => unitMap.get(id)),
    )) {
      const spellId = aura.spellId;
      if (!spellId) continue;

      // Only CC applied by enemies. A BROKEN row names the BREAKER, whoever
      // that is (raw.txt: Dragon's Breath broken by a warrior's Champion's
      // Spear logs the warrior; an enemy pet's Kill Command logs the pet; a
      // teammate's Blessing of Sacrifice or the holder's own Time Dilation
      // logs that friendly — 65 of 1,360 BROKEN_SPELL rows in 60 matches) —
      // agy 40-FT-96 / 40-FT-97: those rows were dropped here, so the window
      // never read "broken by damage". A break only closes an open
      // application, and only an enemy's opens one
      const isBreak =
        aura.logLine.event === LogEvent.SPELL_AURA_BROKEN ||
        aura.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL;
      if (!enemyIds.has(aura.srcUnitId) && !isBreak) continue;

      // B11 fix: skip BUFF auras. When a friendly Mage spellsteals an enemy buff (e.g.
      // Blessing of Freedom 1044), the resulting SPELL_AURA_APPLIED on the Mage carries
      // the original enemy as srcUnit — but the aura is a BUFF on our side, not a debuff
      // the healer should cleanse. Without this filter the loop fabricates a missed
      // cleanse window for every spellsteal.
      const auraType = getAuraType(aura);
      if (auraType !== null && auraType !== "DEBUFF") continue;

      // ── 裁定册接线(2026-08-19 签字,GH #20 第 2 层)────────────────────
      // 签字行以裁定册为准,替代手工 Critical/High 优先级;未签字的 id 走
      // 旧门不变。此门在收集层生效,所以 skip/退出行连 lateCleanseWindows
      // 和 CC 效率统计也一并不进 —— 「不值得驱」的东西,驱晚了同样不构成
      // 批评。三类拦截:
      //   exitCandidate    点燃/风领主之击 —— 伤害类随「DoT 暂不收」退出
      //   skip             该角色格签了不驱(如 定身×远程、语言诅咒×近战)
      //   self-impossible  硬控×治疗自身 —— 被硬控的治疗不能施法,自驱
      //                    物理上不可能;这是运行时唯一驱散者豁免的静态
      //                    声明,两者相互印证
      const verdict = dispelVerdictOf(spellId);
      if (verdict !== null) {
        if (verdict.exitCandidate === true) continue;
        const roleCell =
          role === "healer"
            ? verdict.healer
            : role === "melee"
              ? verdict.melee
              : verdict.ranged;
        if (roleCell === "skip" || roleCell === "self-impossible") continue;
      } else {
        const priority = getPriority(spellId);
        if (priority !== "Critical" && priority !== "High") continue;
      }

      // The backlash exemption must be a predicate, not a side effect of a data
      // gap: dispelling UA/VT silences and damages the dispeller, so NOT
      // dispelling is the correct play and can never count as a missed cleanse.
      // Until 2026-08-18 the UA/VT rows simply happened to have no entry in
      // spellEffectData — one data refresh and this would have blown up.
      // Stellar Protection tier (12.1): here the aura's caster is known
      // precisely, so gate on that unit's spec rather than team composition.
      // (on the APPLIED only: a removal row's source can be the breaker — an
      // application this skipped is never open, so its removal pairs nothing)
      const casterIsBalance =
        enemyPlayerById.get(aura.srcUnitId)?.spec ===
        CombatUnitSpec.Druid_Balance;
      if (
        aura.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        getDispelPenalty(spellId, casterIsBalance, aura.timestamp)
      )
        continue;

      // Skip spells that cannot be dispelled (DispelType=None in game data)
      const dispelType = getDispelType(spellId);
      if (!dispelType) continue;

      // Only flag if the team has someone capable of removing this debuff type
      if (!teamDispelTypes.has(dispelType)) continue;

      const key = `${spellId}:${aura.srcUnitId}`;
      if (aura.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
        // work order 2026-10-15 Part 2 (user 「好」): a re-APPLIED while this
        // source's application of the spell is still open and inside its
        // length is that application (`reAppliedIsSameApplication`; a recast
        // by the source — `ccRecastBetween` — is a new one); past it, or
        // recast, the open one's REMOVED was lost and it ends at this
        // application or its length, whichever is first
        const open = pending.get(key);
        if (open !== undefined) {
          const lengthS = lengthOf(spellId, aura.srcUnitId, open.applyMs);
          const src = enemyPlayerById.get(aura.srcUnitId);
          if (
            reAppliedIsSameApplication(
              open.applyMs,
              aura.timestamp,
              lengthS,
              src !== undefined &&
                ccRecastBetween(
                  [src],
                  spellId,
                  unit.id,
                  open.applyMs,
                  aura.timestamp,
                ),
            )
          )
            continue;
          closeWindow(open, {
            ts: Math.min(
              aura.timestamp,
              lengthS === null ? Infinity : open.applyMs + lengthS * 1000,
            ),
            brokenByDamage: false,
            // no removal row: this end is inferred (no `removedRow`)
          });
        }
        pending.set(key, {
          applyMs: aura.timestamp,
          spellId,
          spellName: getEnglishSpellName(spellId, aura.spellName),
          src: aura.srcUnitId,
        });
      } else if (
        aura.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
        aura.logLine.event === LogEvent.SPELL_AURA_BROKEN ||
        aura.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL
      ) {
        if (notTheEnd.has(aura)) continue;
        const k = matchPendingCcKey(pending, spellId, key);
        const open = k ? pending.get(k) : undefined;
        if (!k || !open) continue;
        pending.delete(k);
        const brokenByDamage =
          aura.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL ||
          auraBreaksBeforeRemoved(unit.auraEvents, aura).some(
            (b) => b.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL,
          );
        closeWindow(open, {
          ts: aura.timestamp,
          brokenByDamage,
          removedRow: aura.logLine.event === LogEvent.SPELL_AURA_REMOVED,
        });
      }
    }
    // an application never removed stays out (no removal to pair, as before)

    // Ensure efficiency entry exists for this unit
    const effKey = unit.id;
    if (!efficiencyMap.has(effKey)) {
      efficiencyMap.set(effKey, {
        targetName: unit.name,
        targetSpec: specToString(unit.spec),
        totalCCWindows: 0,
        cleanseCount: 0,
        missedCount: 0,
        brokenCount: 0,
      });
    }
    const eff = efficiencyMap.get(effKey);
    if (!eff) continue;

    for (const [spellId, applications] of windows) {
      const priority = getPriority(spellId);

      for (const {
        ts: applyTs,
        spellName,
        src,
        removal: paired,
      } of applications) {
        // Triage 2026-09-29 missed-cleanse F-C3 (with cc-dr F-CI1, one round
        // end): a window ends at `roundEndMs`. A CC still up when the round
        // ended paired with a removal logged after it and read as a full-
        // length uncleansed window (ba8c0510 Polymorph: 0.6 s in the round,
        // "6s", missed-cleanse High). A CC applied at or after the end is
        // not in the round. A removal after the end is the round ending, not
        // a dispel, a rider or a break.
        if (applyTs >= roundEnd) continue;
        const clippedAtRoundEnd = paired.ts > roundEnd;
        const removal = clippedAtRoundEnd
          ? { ts: roundEnd, brokenByDamage: false }
          : paired;

        const durationSeconds = (removal.ts - applyTs) / 1000;

        // D1: freed by its own rider (form shift / form expiry) → not a
        // cleanse window at all (user ruling 2026-09-24).
        if (
          !clippedAtRoundEnd &&
          wasRemovedBySelfRider(
            allyCleanse,
            spellId,
            unit.name,
            (removal.ts - combat.startTime) / 1000,
          )
        )
          continue;
        const aloneField = (
          dispellers: ICombatUnit[],
          charmed: boolean,
          spellIdsOf: (d: ICombatUnit) => readonly string[],
        ) => {
          const type = getDispelType(spellId) as DispelType;
          const ids = notAloneIds(
            dispellers, applyTs, removal.ts, cannotCastSrc,
            MISSED_CLEANSE_THRESHOLD_S * 1000, spellIdsOf,
            (d) => cleanseReach(type, unit, applyTs, removal.ts, [d], charmed).losReachable,
          );
          return ids.length ? { notAloneIds: ids } : {};
        };

        // Resolve the actual remover independently of who could have acted earlier.
        const dispel = clippedAtRoundEnd ? undefined : allyDispelAt(
          allyCleanse, spellId, unit.name, (removal.ts - combat.startTime) / 1000,
        );
        const freedom = !clippedAtRoundEnd && !dispel && paired.removedRow === true
          ? friends.find(f => wasFreedByTargetBoundCast(
              [f], spellId, unit.id, applyTs, removal.ts, lengthOf(spellId, src, applyTs) ?? undefined,
            ))
          : undefined;
        const removedByDispel = dispel !== undefined || freedom !== undefined;

        // CC broke from incoming damage — not a missed cleanse, but not a healer cleanse either
        if (removal.brokenByDamage) {
          eff.totalCCWindows++;
          eff.brokenCount++;
          continue;
        }

        if (removedByDispel) {
          eff.totalCCWindows++;
          eff.cleanseCount++;
          // DISPEL-002 upgrade (2026-08-06, signal-expansion batch 1,
          // design: docs/superpowers/specs/2026-08-07-signal-expansion-batch1-design.md):
          // a cleanse DID land here, but reaction latency is itself a
          // coaching signal distinct from "never cleansed" — a 200-match
          // empirical scan found 69 late (>=3s) dispels against 903 prompt
          // ones (7.1% of dispels that landed), too thin a slice to earn a
          // whole new candidate type, so it rides the missed-cleanse window
          // shape (via the sibling lateCleanseWindows array) with an added
          // lateDispelSeconds fact instead. Check early reach and control
          // independently of the eventual success.
          if (durationSeconds >= MISSED_CLEANSE_THRESHOLD_S) {
            // 裁定册递减门 + 时机门,与 missed 分支同判据(生效档位 skip →
            // 不进 lateCleanse;situational 且整窗威胁覆盖 → 同样不进 ——
            // 承压期驱一个 situational 的东西驱晚了,不构成批评)。放在
            // cleanseCount++ 之后:驱散确实发生了,效率统计照记,只有
            // 「批评窗口」被拦。
            const lateVerdict = dispelVerdictOf(spellId);
            let lateCell: DispelWorth | HealerCell | undefined;
            if (lateVerdict !== null) {
              let lateWorth: DispelWorth | HealerCell =
                role === "healer"
                  ? lateVerdict.healer
                  : role === "melee"
                    ? lateVerdict.melee
                    : lateVerdict.ranged;
              if (
                lateVerdict.afterDR !== null &&
                drLevelAtApply(
                  unit,
                  spellId,
                  applyTs,
                  combat.startTime,
                  rosterUnitById,
                  roundEnd,
                ) !== "Full"
              ) {
                lateWorth = lateVerdict.afterDR;
              }
              if (lateWorth === "skip") continue;
              lateCell = lateWorth;
              {
                const fromS = Math.floor((applyTs - combat.startTime) / 1000);
                const toS = Math.floor((removal.ts - combat.startTime) / 1000);
                let hadCalmSecond = false;
                for (let t = fromS; t <= toS; t++) {
                  if (!threatActiveAt(t, enemies, friends, combat)) {
                    hadCalmSecond = true;
                    break;
                  }
                }
                if (!hadCalmSecond) continue;
              }
            }
            const windowDispelType = getDispelType(spellId) as DispelType;
            const windowEndMs = applyTs + POST_CC_PRESSURE_WINDOW_S * 1000;
            const postCcDamage = sumLandedPressure(
              unit,
              applyTs,
              windowEndMs,
              rosterSides,
            );
            const lateDied = targetDiedAround(unit, applyTs, removal.ts);
            const lateGate = consequenceGatedPriority(
              priority,
              postCcDamage,
              lateDied,
            );
            const lateW =
              lateCell !== undefined
                ? consequenceGatedWorth(lateCell, postCcDamage, lateDied)
                : undefined;
            const { seconds: lateSeconds, choices, laterDispellerIds, unknownReachIds } = actionableFor(
              windowDispelType, unit, applyTs, removal.ts, allyCleanse, true,
            );
            if (lateSeconds === undefined) continue;
            const lateCap = capableFor(windowDispelType, unit, applyTs, removal.ts);
            lateCleanseWindows.push({
              ...reverseMagicReadyField(
                aliveAt(lateCap.units, applyTs),
                windowDispelType,
                lateCap.charmed,
              ),
              actionableRemovals: choices,
              ...(unknownReachIds.length ? { unknownReachIds } : {}),
              ...(laterDispellerIds.length ? { laterDispellerIds } : {}),
              actualRemoverId: freedom?.id ?? friends.find(f => f.name === dispel?.sourceName)?.id,
              ...(!lateCap.charmed ? personalSpends(windowDispelType, applyTs, removal.ts) : {}),
              ...(lateW ? { worth: lateW.worth } : {}),
              timeSeconds: (applyTs - combat.startTime) / 1000,
              durationSeconds,
              targetName: unit.name,
              targetSpec: specToString(unit.spec),
              spellName,
              spellId,
              priority: lateGate.priority,
              consequenceDemoted:
                lateGate.consequenceDemoted || (lateW?.demoted ?? false),
              dispelType: windowDispelType,
              postCcDamage,
              postCcAbsorbed: sumAbsorbedPressure(
                unit,
                applyTs,
                windowEndMs,
                rosterSides,
              ),
              cleanseWasOnCD: false,
              // Reliability round 2 W1a (2026-09-25): was hard-coded false —
              // "a dispel landed, so nobody was locked out" — which charged a
              // healer stunned until 0.1 s before his cleanse with 5 s of
              // latency (21cc, ad63). The same gate the missed windows use,
              // over the same alive-capable dispellers.
              targetCharmed: lateCap.charmed,
              dispellersLockedOut: dispellersLockedOutForWindow(
                aliveAt(lateCap.units, applyTs),
                applyTs,
                removal.ts,
                cannotCastSrc,
                MISSED_CLEANSE_THRESHOLD_S * 1000,
                // FT-T10: asked for the dispel(s) each would press
                (d) =>
                  removalIdsForOpportunity(d, windowDispelType, lateCap.charmed, unit, applyTs, removal.ts),
              ),
              ...(() => {
                const b = dispellersBlockedMsInWindow(
                  aliveAt(lateCap.units, applyTs),
                  applyTs,
                  removal.ts,
                  cannotCastSrc,
                  (d) => removalIdsForOpportunity(d, windowDispelType, lateCap.charmed, unit, applyTs, removal.ts),
                );
                return b === null ? {} : { dispellersBlockedS: b / 1000 };
              })(),
              ...freedomUnproven(
                aliveAt(lateCap.units, applyTs),
                applyTs,
                removal.ts,
                cannotCastSrc,
                provenSrc,
                MISSED_CLEANSE_THRESHOLD_S * 1000,
                (d) =>
                  removalIdsForOpportunity(d, windowDispelType, lateCap.charmed, unit, applyTs, removal.ts),
              ),
              ...targetSelfBlocked(
                unit,
                windowDispelType,
                applyTs,
                removal.ts,
                cannotCastSrc,
              ),
              ...cleanseReach(windowDispelType, unit, applyTs, removal.ts),
              ...aloneField(
                aliveAt(lateCap.units, applyTs),
                lateCap.charmed,
                (d) =>
                  removalIdsForOpportunity(d, windowDispelType, lateCap.charmed, unit, applyTs, removal.ts),
              ),
              drChainRisk: computeDrChainRisk(
                unit,
                spellId,
                applyTs,
                removal.ts,
                enemyIds,
                combat.startTime,
                rosterUnitById,
                roundEnd,
              ),
              lateDispelSeconds: lateSeconds,
            });
          }
          continue;
        }

        // Only count as a window (missed opportunity) if it lasted long enough for a human to react
        if (durationSeconds >= MISSED_CLEANSE_THRESHOLD_S) {
          // 裁定册第 2+3 层(签字 2026-08-19):生效档位 = 已递减且行有
          // afterDR 时用 afterDR,否则用角色格(收集层已滤掉 skip /
          // self-impossible,此处角色格只会是 must/worth/situational)。
          //
          // 递减门(规则 ①「已递减的控制和 DoT 一档」):生效档位 skip →
          // 整窗不计,与 <3s 窗口同等待遇(完全退出效率统计 —— 不是 miss,
          // 也不该稀释 cleanse 比率)。
          //
          // 时机门(规则 ③,第 3 层):situational = 「看情况」,情况就是
          // 时机 ——「平稳期(对方输出不高)该驱;承压以后再驱已经晚了」。
          // 逐渲染秒(floor,与 fmtTime 同网格)采样 threatAssessment 的
          // `threatActiveAt`(threatAssessment 的单源谓词,注入语义,绝不
          // 重写):窗口内存在平稳秒 → 有过该驱的时机,批评成立;整窗威胁
          // 覆盖 → 豁免。语料标定(n=300,接线前):situational 580 窗中
          // 362(62.4%)整窗覆盖。「关键爆发前」那半句适用于主动驱长 DoT,
          // DoT 按裁定不在候选,故此处只落地平稳期判据。
          //
          // 时机门覆盖全部三档(2026-08-19 二次裁定「worth/must也扩上时机门」)。
          // 首版只门 situational,标定发现三档威胁覆盖率几乎相同
          // (situational 62.4% / worth 68.8% / must 65.6%)—— 敌人本来就在
          // 爆发期上控;把这一发现摆给用户后,用户裁定「承压以后再驱已经
          // 晚了」适用于所有签字档位。未签字 id 不受此门(走旧优先级,无
          // 裁定依据不豁免)。
          const windowVerdict = dispelVerdictOf(spellId);
          let windowCell: DispelWorth | HealerCell | undefined;
          if (windowVerdict !== null) {
            let effectiveWorth: DispelWorth | HealerCell =
              role === "healer"
                ? windowVerdict.healer
                : role === "melee"
                  ? windowVerdict.melee
                  : windowVerdict.ranged;
            if (
              windowVerdict.afterDR !== null &&
              drLevelAtApply(
                unit,
                spellId,
                applyTs,
                combat.startTime,
                rosterUnitById,
                roundEnd,
              ) !== "Full"
            ) {
              effectiveWorth = windowVerdict.afterDR;
            }
            if (effectiveWorth === "skip") continue;
            windowCell = effectiveWorth;
            {
              const fromS = Math.floor((applyTs - combat.startTime) / 1000);
              const toS = Math.floor((removal.ts - combat.startTime) / 1000);
              let hadCalmSecond = false;
              for (let t = fromS; t <= toS; t++) {
                if (!threatActiveAt(t, enemies, friends, combat)) {
                  hadCalmSecond = true;
                  break;
                }
              }
              if (!hadCalmSecond) continue;
            }
          }
          eff.totalCCWindows++;

          // dispelType is non-null here (null case is filtered above)
          const windowDispelType = getDispelType(spellId) as DispelType;

          // Skip if every capable dispeller was themselves CC'd for the entire window —
          // you can't dispel while hard-CC'd.
          // Reliability round 2 W1a (2026-09-25): and a dispeller already dead
          // is not capable — 1e37 got "call for a dispel" naming a druid who
          // had died 13.7 s earlier. No one alive who could dispel → no window.
          const {
            units: teamCapable,
            charmed,
            heldThisRound, removalIds, capableDispellers, activeDispellers, activeUnder,
          } = activeFor(windowDispelType, unit, applyTs, removal.ts);
          // …nor is a warlock whose Imp was not out for the window (codex
          // 85-tk-L13-T631-1 #5: the span filter emptied the list, and the
          // empty list then read as "a team with no dispeller", which keeps
          // its windows)
          if (
            (charmed || teamCapable.length > 0 || heldThisRound) &&
            capableDispellers.length === 0
          )
            continue;
          const allBlocked = (active: readonly ICombatUnit[]) =>
            capableDispellers.length > 0 && active.length === 0;
          const missUntold =
            !!eitherWay &&
            allBlocked(activeUnder(eitherWay[0])) !== allBlocked(activeUnder(eitherWay[1]));
          if (missUntold) eff.untold = true;
          if (allBlocked(activeDispellers)) {
            // Not a missed opportunity — no one could act
            continue;
          }

          eff.missedCount++;

          // Measure post-CC pressure: damage taken in first POST_CC_PRESSURE_WINDOW_S seconds
          const windowEndMs = applyTs + POST_CC_PRESSURE_WINDOW_S * 1000;
          const postCcDamage = sumLandedPressure(
            unit,
            applyTs,
            windowEndMs,
            rosterSides,
          );

          let cleanseWasOnCD = false;
          let cdUntold = false;
          let cdBurnedOn:
            | {
                spellName: string;
                priority: DispelPriority;
                secondsBefore: number;
              }
            | undefined;

          if (capableDispellers.length > 0) {
            const applyRelative = (applyTs - combat.startTime) / 1000;
            let lastCleanse: IDispelEvent | undefined;
            const recordBurn = (c: IDispelEvent) => {
              if (!lastCleanse || lastCleanse.timeSeconds <= c.timeSeconds) lastCleanse = c;
            };
            const allOut = (
              say?: Say,
              onBurn?: (event: IDispelEvent) => void,
            ) =>
              activeDispellers.every(d => outOfCleanses(
                d, windowDispelType, applyTs, removal.ts, combat.startTime, allyCleanse,
                friendlyPets, removalIds(d), charmed, onBurn, say,
              ));
            cdUntold =
              activeDispellers.length > 0 &&
              toldOf((say) => allOut(say)) === undefined;
            if (activeDispellers.length > 0 && allOut(undefined, recordBurn)) {
              cleanseWasOnCD = true;
              // allyCleanse is sorted by timeSeconds; a dispeller whose only
              // removal is cast-priced leaves no cleanse event to name
              if (lastCleanse)
                cdBurnedOn = {
                  spellName: lastCleanse.removedSpellName,
                  priority: lastCleanse.priority,
                  secondsBefore: applyRelative - lastCleanse.timeSeconds,
                };
            }
          }

          const missDied = targetDiedAround(unit, applyTs, removal.ts);
          const missGate = consequenceGatedPriority(
            priority,
            postCcDamage,
            missDied,
          );
          const missW =
            windowCell !== undefined
              ? consequenceGatedWorth(windowCell, postCcDamage, missDied)
              : undefined;
          const { choices, unknownReachIds } = actionableFor(
            windowDispelType, unit, applyTs, removal.ts, allyCleanse, false,
          );
          missedCleanseWindows.push({
            ...reverseMagicReadyField(
              capableDispellers,
              windowDispelType,
              charmed,
            ),
            actionableRemovals: choices,
            ...(unknownReachIds.length ? { unknownReachIds } : {}),
            // Keep the explicit team cooldown exemption visible in the timeline.
            ...(!charmed && !cleanseWasOnCD ? personalSpends(windowDispelType, applyTs, removal.ts) : {}),
            ...(missW ? { worth: missW.worth } : {}),
            timeSeconds: (applyTs - combat.startTime) / 1000,
            durationSeconds,
            targetName: unit.name,
            targetSpec: specToString(unit.spec),
            spellName,
            spellId,
            priority: missGate.priority,
            consequenceDemoted:
              missGate.consequenceDemoted || (missW?.demoted ?? false),
            dispelType: windowDispelType,
            postCcDamage,
            postCcAbsorbed: sumAbsorbedPressure(
              unit,
              applyTs,
              windowEndMs,
              rosterSides,
            ),
            cleanseWasOnCD,
            ...(cdUntold && { cdUntold: true as const }),
            cdBurnedOn,
            ...(() => {
              // the types every capable dispeller's own button removes
              // (a backlash only some of them would take is not claimed)
              let types: Set<string> | undefined;
              for (const d of capableDispellers) {
                const own = new Set<string>();
                for (const sid of removalIds(d))
                  for (const t of dispelTypesRemovedBy(sid, d.spec)) own.add(t);
                own.add(windowDispelType);
                types = types
                  ? new Set([...types].filter((t) => own.has(t)))
                  : own;
              }
              // a button that takes one effect off a target cannot take
              // the control and the backlash debuff with one press (codex
              // 85-tk-L13-T631-1 #10: Singe Magic, `PURGE_REMOVALS_PER_TARGET`)
              if (
                capableDispellers.some((d) => {
                  const ids = removalIds(d);
                  return (
                    ids.length > 0 &&
                    ids.every((sid) =>
                      PURGE_REMOVALS_PER_TARGET[sid === GRIMOIRE_IMP_LORD_ID ? SINGE_MAGIC_ID : sid] === 1,
                    )
                  );
                })
              )
                return {};
              const co = coPresentBacklash(
                unit,
                types ?? new Set([windowDispelType]),
                applyTs,
                removal.ts,
                enemyPlayerById,
              );
              return co.length ? { coRemovesBacklash: co.join("、") } : {};
            })(),
            // Feasibility / value gates (user-decided 2026-08-02; measured on
            // a 150-match corpus, together they hold back ~24% of the blame
            // candidates):
            targetCharmed: charmed,
            ...(missUntold && { untold: true as const }),
            dispellersLockedOut: dispellersLockedOutForWindow(
              capableDispellers,
              applyTs,
              removal.ts,
              cannotCastSrc,
              MISSED_CLEANSE_THRESHOLD_S * 1000,
              // FT-T10: asked for the dispel(s) each would press
              (d) => removalIds(d),
            ),
            ...(() => {
              const { blockedUntold, ...lock } = lockTold(
                capableDispellers,
                applyTs,
                removal.ts,
                eitherWay,
                MISSED_CLEANSE_THRESHOLD_S * 1000,
                removalIds,
              );
              const b = dispellersBlockedMsInWindow(
                capableDispellers,
                applyTs,
                removal.ts,
                cannotCastSrc,
                (d) => removalIds(d),
              );
              return b === null || blockedUntold
                ? lock
                : { ...lock, dispellersBlockedS: b / 1000 };
            })(),
            ...freedomUnproven(
              capableDispellers,
              applyTs,
              removal.ts,
              cannotCastSrc,
              provenSrc,
              MISSED_CLEANSE_THRESHOLD_S * 1000,
              removalIds,
            ),
            ...targetSelfBlocked(
              unit,
              windowDispelType,
              applyTs,
              removal.ts,
              cannotCastSrc,
            ),
            ...cleanseReach(windowDispelType, unit, applyTs, removal.ts),
            ...aloneField(capableDispellers, charmed, removalIds),
            drChainRisk: computeDrChainRisk(
              unit,
              spellId,
              applyTs,
              removal.ts,
              enemyIds,
              combat.startTime,
              rosterUnitById,
              roundEnd,
            ),
          });
        }
      }
    }
  }

  missedCleanseWindows.sort((a, b) => a.timeSeconds - b.timeSeconds);
  lateCleanseWindows.sort((a, b) => a.timeSeconds - b.timeSeconds);

  // Missed offensive purge detection: Critical/High magic buffs on enemies that sat >threshold
  // without being purged, when our team had the capability to purge.
  const missedPurgeWindows: IMissedPurgeWindow[] = [];
  const scopedMissedPurgeWindows: IMissedPurgeWindow[] = [];
  // (friendlyPurgers: declared once at the top of this function, W1d)
  // P-P5b = C: friends holding a scoped removal — each answers only what its
  // scope covers, and only Shattering Throw answers at all
  // (`scopedToolAnswers`).
  const scopedHolders = friends
    .map((unit) => ({
      unit,
      tools: scopedPurgeToolsOf(
        unit,
        roundUnits.length > 0 ? roundUnits : undefined,
        roundEnd,
      ),
    }))
    .filter((h) => h.tools.length > 0);
  /** the scoped tool this holder would answer `spellId` with; like any purge
   *  with a cooldown it answers Critical buffs only (A19 = C) */
  const scopedToolFor = (
    h: (typeof scopedHolders)[number],
    spellId: string,
    priority: DispelPriority,
  ): IScopedPurgeTool | undefined =>
    h.tools.find(
      (t) =>
        scopedToolAnswers(t, spellId) &&
        (priority === "Critical" ||
          !(purgeRecoveryOf(h.unit, t.castSpellId).cooldownSeconds > 0)),
    );

  if (friendlyPurgers.length > 0 || scopedHolders.length > 0) {
    for (const enemy of enemies) {
      const appliedTimes = new Map<
        string,
        { ts: number; spellName: string; srcUnitId: string }[]
      >();
      const removedTimes = new Map<
        string,
        Array<{ ts: number; src: string | undefined; broken: boolean }>
      >();

      // one re-broadcast is one application (02c8e3ac: an Obsidian Scales
      // run cut to 3.3 s of its 12 s)
      for (const aura of dropAuraRebroadcasts(enemy.auraEvents)) {
        const spellId = aura.spellId;
        if (!spellId) continue;
        // Only consider buffs applied by the enemy's own side — skip debuffs our team placed on them
        if (!enemyIds.has(aura.srcUnitId)) continue;
        // Symmetric to the cleanse fix: only treat actual buffs on enemies as purge targets.
        // A debuff briefly hitting an enemy with an enemy as srcUnit (reflects, cross-team
        // weirdness) is not something our offensive purge should handle.
        const auraType = getAuraType(aura);
        if (auraType !== null && auraType !== "BUFF") continue;
        const priority = getPriority(spellId, friends);
        if (priority !== "Critical" && priority !== "High") continue;
        if (
          !(friendlyPurgers.length > 0 && isMagicPurgeTarget(spellId)) &&
          !scopedHolders.some((h) => scopedToolFor(h, spellId, priority))
        )
          continue;

        if (aura.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
          const bucket = appliedTimes.get(spellId) ?? [];
          appliedTimes.set(spellId, [
            ...bucket,
            {
              ts: aura.timestamp,
              spellName: getEnglishSpellName(spellId, aura.spellName),
              srcUnitId: aura.srcUnitId,
            },
          ]);
        } else if (
          aura.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
          aura.logLine.event === LogEvent.SPELL_AURA_BROKEN ||
          aura.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL
        ) {
          const bucket = removedTimes.get(spellId) ?? [];
          removedTimes.set(spellId, [
            ...bucket,
            {
              ts: aura.timestamp,
              src: aura.srcUnitId || undefined,
              // a BROKEN row names the breaker, not the aura's caster
              broken: aura.logLine.event !== LogEvent.SPELL_AURA_REMOVED,
            },
          ]);
        }
      }

      for (const [spellId, applications] of appliedTimes) {
        const priority = getPriority(spellId, friends);
        const removals = removedTimes.get(spellId) ?? [];
        /** per source: the end of the last window emitted for this spell on
         * this enemy (codex 20-F15-09: two casters' re-logs interleave) */
        const emittedEndBySrc = new Map<string, number>();

        for (const { ts: applyTs, spellName, srcUnitId } of applications) {
          // The window ends at the round's end (`roundEndMs` — the one the
          // uncleansed windows above stop at, F-C3). A round's units keep
          // the rows logged after its ending death, so a buff still up then
          // paired with a removal written in the strip between two rounds,
          // or with none and ran to `combat.endTime`: Power Infusion up
          // 7.7 s when a Solo Shuffle round ended at 2:29 read "unpurged for
          // 14s" (287ee68f round 2: its REMOVED is 6.0 s after the death,
          // 4.0 s after `combat.endTime`). A buff applied at or after the
          // end is not in the round, and neither is a removal — or a purge
          // of ours — logged after it. Everything below (the length, the
          // reaction floor, "purged by us", the purgers' lockouts, the
          // pressure reading) is asked of [applyTs, windowEndMs].
          if (applyTs >= roundEnd) continue;
          // its own removal: the caster's REMOVED (or a BROKEN / a row with
          // no source) — two priests' shields on one target are two
          // applications (codex 60-POSTHOC-10c #3: B's Power Word: Shield
          // read 8 s off A's removal, 15 s in the log); and an application
          // of it by the same caster past this one's official length means
          // this one's REMOVED was lost — it ended at its length (10c #2: a
          // Power Infusion at 10 s with no REMOVED took the 150 s one's
          // removal, "unpurged for 145s")
          const ownRemoval = removals.find(
            (r) =>
              r.ts >= applyTs &&
              (r.broken || r.src === undefined || r.src === srcUnitId),
          )?.ts;
          const officialS = officialDurationS(spellId, undefined, applyTs);
          const lostAt =
            officialS === null
              ? undefined
              : applications.find(
                    (a) =>
                      a.srcUnitId === srcUnitId &&
                      a.ts > applyTs + officialS * 1000 &&
                      (ownRemoval === undefined || a.ts < ownRemoval),
                  )
                ? applyTs + officialS * 1000
                : undefined;
          const removalTs = lostAt ?? ownRemoval;
          const windowEndMs = Math.min(removalTs ?? combat.endTime, roundEnd);
          const durationSeconds = (windowEndMs - applyTs) / 1000;
          // F15 / fact1215 R8: an APPLIED inside a window already emitted for
          // this spell by the same source, ending at the same removal, is
          // that aura re-logged
          // (62fdbf2e 0:14: one Alter Time cast 0:13.35, re-APPLIED 0:14.88
          // during Mass Invisibility with no REMOVED — a second "unpurged
          // for 3s"; 105-1: Power Infusion 0:18 with its 0:21 re-log printed
          // as two windows of one buff). Only a window emitted inside the
          // round absorbs it (see below).
          // the SAME source's aura: another caster's press ending at the
          // same removal is a new application (codex 20-F15-08: two priests'
          // Power Infusions, the second feasible, read as one)
          if (emittedEndBySrc.get(srcUnitId) === windowEndMs) continue;

          if (durationSeconds < MISSED_PURGE_THRESHOLD_S) continue;

          // Was it actually purged by our team within this window?
          const applyRelative = (applyTs - combat.startTime) / 1000;
          // The window's end on the purge events' own clock: a purge shares
          // its timestamp with the removal it causes, and `applyRelative +
          // durationSeconds` is not that number in floating point (75.922 +
          // 6.933 = 82.85499999999999 < the purge's 82.855 — a Shattering
          // Throw that took Blessing of Protection off read "unpurged for
          // 7s", 17664ae3 round 1).
          const endRelative = (windowEndMs - combat.startTime) / 1000;
          const purgedByUs = ourPurges.some(
            (p) =>
              p.removedSpellId === spellId &&
              p.targetName === enemy.name &&
              p.timeSeconds >= applyRelative &&
              p.timeSeconds <= endRelative,
          );

          if (!purgedByUs) {
            // Only flag if at least one purger was free during the window AND
            // the priority meets the bar for that purger's spec (CD-gated purgers
            // only get flagged for Critical misses — they can't spam purge every GCD).
            const generalPurgers = isMagicPurgeTarget(spellId)
              ? friendlyPurgers.filter(
                  (p) =>
                    (priority === "Critical" || !isCdGatedPurger(p)) &&
                    purgePetOutDuring(p, applyTs, windowEndMs),
                )
              : [];
            const openUnder = (src: CannotCastSrc) =>
              generalPurgers.length > 0 &&
              !generalPurgers.every((purger) =>
                isPurgerFullyBlockedDuringWindow(
                  purger,
                  applyTs,
                  windowEndMs,
                  src,
                  // FT-T10: a lockout on another school leaves the purge
                  [...purgeSpellIdsOf(purger)],
                ),
              );
            const generalOpen = openUnder(cannotCastSrc);
            const windowUntold =
              !!eitherWay && openUnder(eitherWay[0]) !== openUnder(eitherWay[1]);
            // P-P5b = C: scoped holders whose tool covers this buff and who
            // were not locked out for the whole window
            const scoped = scopedHolders.flatMap((h) => {
              const tool = scopedToolFor(h, spellId, priority);
              return tool !== undefined &&
                // a cast-time removal needs the reaction bar plus its cast
                // (Shattering Throw: 1.5 s; fastest observed removal 2.3 s
                // after the shield, median 3.1 s)
                durationSeconds >=
                  MISSED_PURGE_THRESHOLD_S + tool.castSeconds &&
                !isPurgerFullyBlockedDuringWindow(
                  h.unit,
                  applyTs,
                  windowEndMs,
                  cannotCastSrc,
                  // FT-T10: asked for the scoped tool's own press
                  [tool.castSpellId],
                )
                ? [{ unit: h.unit, tool }]
                : [];
            });
            const scopedToolOf = new Map(
              scoped.map((x) => [x.unit.id, x.tool]),
            );
            // the purgers the window-level facts speak for: the general Magic
            // purgers when one carried the window (unchanged by P-P5b), else
            // the scoped holders — and then the window goes to
            // `scopedMissedPurgeWindows`, not to the team's list
            const eligiblePurgers = generalOpen
              ? generalPurgers
              : scoped.map((x) => x.unit);
            const readyAtOf = (p: ICombatUnit, say?: Say): number => {
              const tool = generalOpen ? undefined : scopedToolOf.get(p.id);
              return tool !== undefined
                ? abilitiesReadyAtSeconds(
                    p,
                    new Set([tool.castSpellId]),
                    new Set(),
                    applyTs,
                    combat.startTime,
                    say,
                  )
                : purgeReadyAtSeconds(
                    p,
                    new Set(
                      ourPurges
                        .filter((x) => x.sourceName === p.name)
                        .map((x) => x.dispelSpellId),
                    ),
                    applyTs,
                    combat.startTime,
                    say,
                  );
            };
            const reachOf = (d: ICombatUnit): number => {
              const tool = generalOpen ? undefined : scopedToolOf.get(d.id);
              return tool !== undefined
                ? scopedToolReachYards(d, tool)
                : dispelReachYards(d, PURGE_SPELLS_BY_SPEC[d.spec]);
            };
            const reachableBy = (purgers: ICombatUnit[]) =>
              reachFacts(
                purgers,
                enemy,
                applyTs,
                MISSED_PURGE_THRESHOLD_S * 1000,
                windowEndMs,
                zoneId,
                reachOf,
                combat.startTime,
              );
            // the purge each purger had in hand: the one the action stack
            // shows, where it shows one
            const heldPurges = (
              fromMs: number,
              toMs: number,
              proven: CannotCastSrc,
            ): IHeldPurge[] => {
              const open = freedomUnproven(
                generalPurgers,
                fromMs,
                toMs,
                cannotCastSrc,
                proven,
                MISSED_PURGE_THRESHOLD_S * 1000,
                (p) => [...purgeSpellIdsOf(p)],
              ).freedomUnproven;
              const notAlone = notAloneIds(
                generalPurgers,
                fromMs,
                toMs,
                cannotCastSrc,
                MISSED_PURGE_THRESHOLD_S * 1000,
                (p) => [...purgeSpellIdsOf(p)],
                (p) => reachableBy([p]).losReachable,
              );
              return generalPurgers
                .filter((p) => readyAtOf(p) <= applyRelative)
                .map((p) => {
                  const ids = [...purgeSpellIdsOf(p)];
                  const inHand = (say: Say) =>
                    ids.find(
                      (id) =>
                        abilitiesReadyAtSeconds(
                          p,
                          new Set([id]),
                          new Set(),
                          fromMs,
                          combat.startTime,
                          say,
                        ) <= applyRelative,
                    );
                  const shown = inHand(PROVEN);
                  const spellId = shown ?? inHand(STANDING) ?? ids[0] ?? "";
                  return {
                    holderId: p.id,
                    spellId,
                    name: getEnglishSpellName(spellId),
                    proven: shown !== undefined && !open?.includes(p.id),
                    ...(notAlone.includes(p.id) && { alone: false as const }),
                  };
                });
            };
            // "free for less than the reaction bar" — for a cast-time tool
            // the bar is the reaction time PLUS the cast (codex review of
            // P-P5b: a warrior stunned until 3.5 s before an Ice Block ended
            // could not have thrown it off)
            const freeBarMs = (tool?: IScopedPurgeTool): number =>
              (MISSED_PURGE_THRESHOLD_S + (tool?.castSeconds ?? 0)) * 1000;
            if (eligiblePurgers.length > 0) {
              // F-P7 (codex r1 / r2 09-30, ruling A19 = C): the team's purge
              // is back at the earliest eligible purger's readiness, read from
              // its cooldown-consuming casts — not a constant 8 s, not only
              // when every purger is CD-gated, not from removals only.
              const teamReadyAt = Math.min(...eligiblePurgers.map((p) => readyAtOf(p)));
              const purgeWasOnCD = teamReadyAt > applyRelative;
              const purgeCdUntold =
                toldOf((say) =>
                  Math.min(...eligiblePurgers.map((p) => readyAtOf(p, say))),
                ) === undefined;
              let cdBurnedOn:
                | {
                    spellName: string;
                    priority: DispelPriority;
                    secondsBefore: number;
                  }
                | undefined;
              if (purgeWasOnCD) {
                const lastPurge = ourPurges
                  .filter(
                    (p) =>
                      eligiblePurgers.some((pu) => pu.name === p.sourceName) &&
                      p.timeSeconds < applyRelative,
                  )
                  .at(-1);
                if (lastPurge)
                  cdBurnedOn = {
                    spellName: lastPurge.removedSpellName,
                    priority: lastPurge.priority,
                    secondsBefore: applyRelative - lastPurge.timeSeconds,
                  };
              }

              // Healing pressure: was the friendly team taking significant damage at the moment of application?
              // We check a strict burst window (3s) instead of the entire unpurged duration so we don't falsely
              // excuse missed purges during long, unpressured periods.
              const pressureWindowEndMs = Math.min(
                applyTs + POST_CC_PRESSURE_WINDOW_S * 1000,
                windowEndMs,
              );
              const purgePressureSides = buildRosterSides([
                ...friends,
                ...enemies,
                ...friendlyPets,
                ...enemyPets,
              ]);
              const teamUnderPressure = friends.some((f) => {
                const threshold = getPressureThreshold(f);
                const dmg = f.damageIn
                  .filter(
                    (d) =>
                      d.logLine.timestamp >= applyTs &&
                      d.logLine.timestamp <= pressureWindowEndMs &&
                      // moved health is no pressure (pipeline T223; codex
                      // 85-tk-WIN-T223-1 #3)
                      !isRedistributedDamageRow(f, d, purgePressureSides),
                  )
                  .reduce((sum, d) => sum + Math.abs(d.effectiveAmount), 0);
                return dmg >= threshold;
              });

              // only a window that started in the round absorbs a re-log (one
              // opened before `combat.startTime` is not a line of the round)
              if (applyTs >= combat.startTime)
                emittedEndBySrc.set(srcUnitId, windowEndMs);
              (generalOpen
                ? missedPurgeWindows
                : scopedMissedPurgeWindows
              ).push({
                timeSeconds: applyRelative,
                durationSeconds,
                enemyName: enemy.name,
                enemySpec: specToString(enemy.spec),
                spellName,
                spellId,
                priority,
                ...(windowUntold && { untold: true as const }),
                purgeWasOnCD,
                ...(purgeCdUntold && { cdUntold: true as const }),
                ...(purgeWasOnCD ? { purgeReadyAtSeconds: teamReadyAt } : {}),
                cdBurnedOn,
                teamUnderPressure,
                ...(provenSrc && generalOpen
                  ? { heldBy: heldPurges(applyTs, windowEndMs, provenSrc) }
                  : {}),
                // FT-T10: each purger's lockouts are asked for its own
                // purge / scoped tool (the spells the gate above asks about)
                ...(() => {
                  const b = generalOpen
                    ? dispellersBlockedMsInWindow(
                        eligiblePurgers,
                        applyTs,
                        windowEndMs,
                        cannotCastSrc,
                        (p) => [...purgeSpellIdsOf(p)],
                      )
                    : dispellersBlockedMsInWindow(
                        scoped.map(({ unit }) => unit),
                        applyTs,
                        windowEndMs,
                        cannotCastSrc,
                        (u) =>
                          scoped
                            .filter((x) => x.unit === u)
                            .map((x) => x.tool.castSpellId),
                      );
                  const { blockedUntold, ...lock } = generalOpen
                    ? lockTold(
                        eligiblePurgers,
                        applyTs,
                        windowEndMs,
                        eitherWay,
                        MISSED_PURGE_THRESHOLD_S * 1000,
                        (p) => [...purgeSpellIdsOf(p)],
                      )
                    : {};
                  return b === null || blockedUntold
                    ? lock
                    : { ...lock, purgersBlockedS: b / 1000 };
                })(),
                purgersLockedOut: generalOpen
                  ? dispellersLockedOutForWindow(
                      eligiblePurgers,
                      applyTs,
                      windowEndMs,
                      cannotCastSrc,
                      MISSED_PURGE_THRESHOLD_S * 1000,
                      (p) => [...purgeSpellIdsOf(p)],
                    )
                  : // scoped holders: each against its own tool's bar
                    scoped.every(({ unit, tool }) =>
                      dispellersLockedOutForWindow(
                        [unit],
                        applyTs,
                        windowEndMs,
                        cannotCastSrc,
                        freeBarMs(tool),
                        () => [tool.castSpellId],
                      ),
                    ),
                ...(friendlyPurgers.some(
                  (p) => isCdGatedPurger(p) && !eligiblePurgers.includes(p),
                )
                  ? { cdGatedPurgerLeftOut: true }
                  : {}),
                ...reachableBy(eligiblePurgers),
                ...(scoped.length > 0
                  ? {
                      scopedPurgers: scoped.map(({ unit, tool }) => {
                        const readyBy = (say?: Say) =>
                          abilitiesReadyAtSeconds(
                            unit,
                            new Set([tool.castSpellId]),
                            new Set(),
                            applyTs,
                            combat.startTime,
                            say,
                          );
                        const readyAt = readyBy();
                        return {
                          ...(toldOf(readyBy) === undefined && {
                            cdUntold: true as const,
                          }),
                          purgerName: unit.name,
                          tool: {
                            name: tool.name,
                            scope: tool.scope,
                            note: tool.note,
                            castSeconds: tool.castSeconds,
                          },
                          ...(readyAt > applyRelative
                            ? { purgeReadyAtSeconds: readyAt }
                            : {}),
                          lockedOut: dispellersLockedOutForWindow(
                            [unit],
                            applyTs,
                            windowEndMs,
                            cannotCastSrc,
                            freeBarMs(tool),
                            () => [tool.castSpellId],
                          ),
                          ...(() => {
                            const b = dispellersBlockedMsInWindow(
                              [unit],
                              applyTs,
                              windowEndMs,
                              cannotCastSrc,
                              () => [tool.castSpellId],
                            );
                            return b === null ? {} : { blockedS: b / 1000 };
                          })(),
                          ...reachFacts(
                            [unit],
                            enemy,
                            applyTs,
                            MISSED_PURGE_THRESHOLD_S * 1000,
                            windowEndMs,
                            zoneId,
                            () => scopedToolReachYards(unit, tool),
                            combat.startTime,
                          ),
                        };
                      }),
                    }
                  : {}),
              });
            }
          }
        }
      }
    }

    missedPurgeWindows.sort((a, b) => a.timeSeconds - b.timeSeconds);
    scopedMissedPurgeWindows.sort((a, b) => a.timeSeconds - b.timeSeconds);
  }

  // B13e: a purge takes some of the purgeable buffs on its target — one, or
  // `purgeRemovalsPerPress` (Greater Purge / Fire Breath: 2, F20 D31) — and
  // not the ones the player picks, so every purge of ours and every
  // missed-purge window says how many were there.
  {
    // the round's units with it: a buff the batch that re-states its holder
    // first lists runs from its caster's logged press, which the builder
    // finds on that caster (pipeline T423, codex 85-tk-L1-T423-1 #1: a bare
    // span read it from the batch row and the count missed it before then)
    const span = {
      startTime: combat.startTime,
      endTime: combat.endTime,
      units: (combat as { units?: Readonly<Record<string, ICombatUnit>> })
        .units,
    };
    // a pet's buff on its owner's team is theirs too (Master's Call)
    const enemySideIds = new Set([...enemyIds, ...enemyPetIds]);
    const cache = new Map<string, IAuraInterval[]>();
    const countOn = (enemyName: string, atSeconds: number): number => {
      // 138e632d: the unit is "Antagonist", its event rows name
      // "Antagonist-Balnazzar-US" — the bare name is tried second
      const enemy =
        enemies.find((e) => e.name === enemyName) ??
        enemies.find((e) => e.name === enemyName.split("-")[0]);
      if (!enemy) return 0;
      let ivs = cache.get(enemy.id);
      if (!ivs) {
        ivs = purgeableBuffIntervals(enemy, enemySideIds, span);
        cache.set(enemy.id, ivs);
      }
      return purgeableBuffCountAt(ivs, atSeconds);
    };
    for (const p of ourPurges) {
      if (!isPurgeableMagicBuff(p.removedSpellId)) continue;
      const n = countOn(p.targetName, p.timeSeconds);
      if (n > 0) p.purgeableOnTarget = n;
    }
    for (const w of [...missedPurgeWindows, ...scopedMissedPurgeWindows]) {
      if (!isPurgeableMagicBuff(w.spellId)) continue;
      const n = countOn(w.enemyName, w.timeSeconds);
      if (n > 0) w.purgeableOnTarget = n;
    }
  }

  const ccEfficiency: ICCEfficiencyStat[] = [...efficiencyMap.values()]
    .filter((e) => e.totalCCWindows > 0)
    .map(({ untold: open, ...e }) => {
      if (open) {
        const { missedCount: _untold, ...told } = e;
        return told;
      }
      const dispelableWindows = e.cleanseCount + e.missedCount;
      return {
        ...e,
        // Rate only counts windows where dispel was possible (excludes broken-by-damage)
        cleanseRate:
          dispelableWindows > 0 ? e.cleanseCount / dispelableWindows : 1,
      };
    })
    .sort((a, b) => b.totalCCWindows - a.totalCCWindows);

  return {
    allyCleanse,
    ourPurges,
    hostilePurges,
    missedCleanseWindows,
    lateCleanseWindows,
    ccEfficiency,
    missedPurgeWindows,
    scopedMissedPurgeWindows,
    ...(summonTargetDispels.length > 0 ? { summonTargetDispels } : {}),
  };
}

/**
 * Itemized enemy in-team cleanses (found in the 2026-07-18 baseline triage):
 * the enemy healer removing your CC/dots from their own teammates. This whole
 * event class used to go unrendered (Purify missing in 42/176 matches) — it is
 * key coaching information ("your Hex got instantly cleansed") and was the main
 * gap in the coverage gate's sufficiency. Capped at 8 lines; the rest folds.
 */
export function formatEnemyDispelsForContext(
  enemySummary: IDispelSummary,
): string[] {
  const evs = enemySummary.allyCleanse;
  if (evs.length === 0) return [];
  const lines: string[] = [
    "ENEMY DISPELS (their team cleansing your CC/dots off themselves):",
  ];
  const shown = evs.slice(0, 8);
  for (const e of shown) {
    lines.push(
      `  ${fmtTime(e.timeSeconds)}  ${e.sourceSpec} ${e.dispelSpellName} removed ${e.removedSpellName} from ${e.targetSpec}`,
    );
  }
  if (evs.length > shown.length) {
    lines.push(`  [+${evs.length - shown.length} more enemy dispels folded]`);
  }
  return lines;
}

export function formatDispelContextForAI(summary: IDispelSummary): string[] {
  const lines: string[] = [];
  const { missedCleanseWindows, ccEfficiency, missedPurgeWindows } = summary;

  lines.push("DISPEL SUMMARY:");

  // Cleanse summary
  const totalCCWindows = ccEfficiency.reduce((s, e) => s + e.totalCCWindows, 0);
  const totalMissed = ccEfficiency.reduce(
    (s, e) => s + (e.missedCount ?? 0),
    0,
  );
  const totalCleansed = ccEfficiency.reduce((s, e) => s + e.cleanseCount, 0);
  const totalBroken = ccEfficiency.reduce((s, e) => s + e.brokenCount, 0);

  if (totalCCWindows === 0) {
    lines.push("  No significant CC applied to your team.");
  } else {
    const brokenStr =
      totalBroken > 0 ? `, ${totalBroken} broken by damage` : "";
    lines.push(
      `  CC windows on your team: ${totalCCWindows} total — ${totalMissed} missed, ${totalCleansed} cleansed${brokenStr}`,
    );

    // Worst missed cleanse
    const significantMissed = missedCleanseWindows.filter(
      (w) =>
        w.priority === "Critical" ||
        (w.priority === "High" &&
          (w.durationSeconds > 5 || w.postCcDamage > 50_000)),
    );
    if (significantMissed.length > 0) {
      const worst = [...significantMissed].sort(
        (a, b) => b.durationSeconds - a.durationSeconds,
      )[0];
      const dmgStr =
        worst.postCcDamage > 0
          ? `, ${Math.round(worst.postCcDamage / 1000)}k dmg taken`
          : "";
      lines.push(
        `  Worst missed cleanse: ${worst.spellName} [${worst.priority}] on ${worst.targetSpec} at ${fmtTime(worst.timeSeconds)} (${Math.round(worst.durationSeconds)}s${dmgStr})`,
      );
      if (worst.cleanseWasOnCD && worst.cdBurnedOn) {
        lines.push(
          `    - Note: Cleanse was on cooldown (burned on ${worst.cdBurnedOn.spellName} [${worst.cdBurnedOn.priority} priority] ${worst.cdBurnedOn.secondsBefore.toFixed(1)}s before)`,
        );
      }
      const highDamageMisses = significantMissed.filter(
        (w) => w.postCcDamage > 100_000,
      );
      if (highDamageMisses.length > 0) {
        lines.push(
          `  High-damage missed cleanses: ${highDamageMisses.length} with >100k dmg taken during CC`,
        );
      }
    }
  }

  // Purge summary
  // NOTE: kept as the original Critical/High-only filter (pre-duringKillWindow escalation) so the
  // "worst" pick and its rendered line stay byte-identical to the pre-existing behavior for all
  // inputs — including in-window duration ties/wins that would otherwise silently swap which item
  // is reported as worst (e.g. a High 5s not-in-window miss vs. a Medium 20s in-window miss).
  const significantMissedPurges = missedPurgeWindows.filter(
    (w) => w.priority === "Critical" || w.priority === "High",
  );
  if (significantMissedPurges.length === 0) {
    lines.push("  Missed purge windows: None (Critical/High)");
  } else {
    const worst = [...significantMissedPurges].sort(
      (a, b) => b.durationSeconds - a.durationSeconds,
    )[0];
    const pressureStr = worst.teamUnderPressure ? " during pressure" : "";
    lines.push(
      `  Missed purge windows: ${significantMissedPurges.length} — worst: ${worst.spellName} on ${worst.enemySpec} (${Math.round(worst.durationSeconds)}s unpurged${pressureStr})`,
    );
  }

  // Kill-window misses are always surfaced, regardless of priority (a friendly kill can be blown by
  // a Medium-priority buff just as easily as a Critical one) — rendered as dedicated lines rather
  // than folded into the "worst" pick above so they can never be hidden by a longer non-window miss.
  const killWindowMisses = missedPurgeWindows.filter(
    (w) => w.duringKillWindow === true,
  );
  for (const miss of killWindowMisses) {
    lines.push(
      // Use fmtTime for the timestamp, consistent with every other timestamp in
      // the prompt — this used to render as bare seconds ("at 94s"), which both
      // broke the document's notation and read as a duration rather than an
      // absolute point in time.
      `  MISSED PURGE DURING FRIENDLY KILL WINDOW: ${miss.spellName} on ${miss.enemySpec} (${miss.enemyName}) at ${fmtTime(miss.timeSeconds)} (${Math.round(miss.durationSeconds)}s unpurged, priority ${miss.priority})`,
    );
  }

  return lines;
}
