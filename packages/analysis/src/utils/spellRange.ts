/**
 * The range and reach a SPECIFIC caster gets out of a spell — official DB2
 * range / radius (`spellReachGenerated.json`) plus the passive range / radius
 * talents that caster actually holds. The one predicate for "could this
 * player reach that unit with that spell" (GH #83; user ruling 2026-09-23:
 * "戒律牧46码必须修 看天赋修 不管用不用 不能我们理解是错的 其他射程距离的也修").
 *
 * Why caster-aware: Phantom Reach 459559 is +15 % range on every priest heal
 * and 98 % of Discipline / 93 % of Holy priests hold it, so their heals and
 * externals reach 46 yd, not 40 — successful Discipline casts on a teammate
 * land out to p99 47.0 yd (`packages/eval/scripts/healReachGroundTruth.ts`,
 * 420 archive files). Astral Influence gives druids 45; Evoker heals and
 * dispels are officially 25 / 30 yd.
 *
 * Game order: flat modifiers first, then percentages —
 * `(base + Σflat) × (1 + Σpct / 100)`. A talent counts only when
 * `talentModifierOwnershipOf` says "yes": an unreadable loadout gets the base
 * number, never a longer one (the same "unknown never lengthens" rule as
 * `talentRankOf`).
 *
 * The distances callers compare against are model centres; the game measures
 * to the hitbox, so casts land ~2 yd past these numbers — callers that
 * ACCUSE on "out of range" should allow for it (`RANGE_HITBOX_SLACK_YD`).
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { castsOfEffectAura } from "../data/castEffectAuras";
import closeInRaw from "../data/ccCloseInGenerated.json";
import { masteryPointsOf } from "../data/hasteRating";
import raw from "../data/spellReachGenerated.json";
import { aimedAtEnemyUnit } from "../data/spellTargeting";
import { buildAuraIntervals } from "./auraIntervals";
import { epochWeakMap } from "./epochCache";
import { CC_MAX_CAST_RANGE_YARDS } from "./positionSampling";
import { specPassiveOwned } from "./talentModifiers";
import { talentModifierOwnershipOf } from "./talentOwnership";

interface RangeMod {
  talent: string;
  flat?: number;
  pct?: number;
  /** set when the source is a spec passive (DB2 SpecializationSpells — the
   * Preservation aura 356810 +5 yd, the Holy Paladin aura 1258016 +10 yd on
   * Divine Toll): every player of these specs owns it. It sits in no talent
   * tree, so `talentModifierOwnershipOf` would say "no" to everyone
   * (GH #120). Same contract as `ICDModifier.specIds`. */
  specIds?: string[];
  /** a mastery's percentage (Mastery: Sniper Training 193468 on every
   * Marksmanship shot): the row holds no number. The opening stat block
   * can price Scatter Shot's known share, while dynamic mastery remains
   * unknown. For a caster who owns the modifier the range is only a floor:
   * the accusing readers abstain (`spellReachToAccuse`,
   * `spellRangeIsFloor`). Pipeline T381. */
  unknownMagnitude?: boolean;
}
interface ReachEntry {
  rangeYards: number;
  radiusYards: number;
  reachYards: number;
  rangeMods?: RangeMod[];
  radiusMods?: RangeMod[];
}

const SPELLS = (
  raw as unknown as { spells: Record<string, ReachEntry | undefined> }
).spells;

/** Successful friendly casts land this far past the nominal range as a
 * matter of course — the log's positions are model centres, the game
 * measures to the hitbox: 40 yd specs cast out to p99 41.6–42.2 yd on 57,444
 * successful casts (`healReachGroundTruth.ts`, 2026-09-23). */
export const RANGE_HITBOX_SLACK_YD = 2;

/** Caster-centred zones. Darkness uses the historical 8 yd tooltip
 * (196718, 2026-09-26). Generated reach for 12.1.7.71319 is 0/0/0.
 * User ruling 2026-12-31: use exactly 8 yd on both sides, without
 * hitbox slack or Cover of Darkness (+4 yd, 357419 / effect 891975). */
export const ZONE_EXTERNAL_RADIUS_YD: Readonly<Record<string, number>> = {
  "196718": 8, // Darkness
};

export function zoneExternalRadiusYd(spellId: string): number | undefined {
  return ZONE_EXTERNAL_RADIUS_YD[spellId];
}

type Caster = Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">;

const held = epochWeakMap<object, Map<string, boolean>>();
function holds(caster: Caster, mod: RangeMod): boolean {
  // a spec passive is owned by spec membership, never by the loadout
  if (mod.specIds) return specPassiveOwned(mod.specIds, String(caster.spec));
  let m = held.get(caster);
  if (!m) {
    m = new Map();
    held.set(caster, m);
  }
  let v = m.get(mod.talent);
  if (v === undefined) {
    v = talentModifierOwnershipOf(caster, mod.talent) === "yes";
    m.set(mod.talent, v);
  }
  return v;
}

function modified(
  base: number,
  mods: RangeMod[] | undefined,
  caster: Caster | null | undefined,
  pct = 0,
): number {
  if (!caster || base <= 0) return base;
  let flat = 0;
  for (const m of mods ?? []) {
    if (m.unknownMagnitude || !holds(caster, m)) continue;
    flat += m.flat ?? 0;
    pct += m.pct ?? 0;
  }
  return (base + flat) * (1 + pct / 100);
}

/**
 * The Marksmanship shots whose Sniper Training floor is priced from the
 * mastery rating logged at the round's start (`masteryPointsOf`). DB2
 * 193468 effect 283823 (aura 108 / op 5, class set 9, word 3 mask 33554432)
 * covers all three; 0.625 % range per mastery point, PvP multiplier 1.
 * GH #227: Scatter Shot (pipeline ee8162a20), then Counter Shot and
 * Tranquilizing Shot (pipeline T528, #227-a: on the five witness logs the
 * landed interrupts read out of reach 11/78 → 4/78, the landed dispels
 * 2/41 → 1/41). The range stays a floor (`spellRangeIsFloor`, T381).
 */
export const SNIPER_TRAINING_PRICED_IDS: ReadonlySet<string> = new Set([
  "213691", // Scatter Shot
  "147362", // Counter Shot
  "19801", // Tranquilizing Shot
]);

function modifiedRange(
  e: ReachEntry,
  spellId: string,
  caster: Caster | null | undefined,
): number {
  const masteryPct =
    SNIPER_TRAINING_PRICED_IDS.has(spellId) &&
    caster &&
    String(caster.spec) === "254"
      ? (masteryPointsOf(caster) ?? 0) * 0.625
      : 0;
  return modified(e.rangeYards, e.rangeMods, caster, masteryPct);
}

/** Does a modifier of unknown size (`RangeMod.unknownMagnitude`) apply to this
 * caster — owned, or of unknown ownership? */
function floorOnly(caster: Caster, mods: RangeMod[] | undefined): boolean {
  return (mods ?? []).some(
    (m) =>
      m.unknownMagnitude &&
      (m.specIds
        ? // an unreadable spec may be the owning one (codex -1 #6: spec "0"
          // gave Explosive Shot a finite out-of-range reach)
          !specKnown(caster) || holds(caster, m)
        : talentModifierOwnershipOf(caster, m.talent) !== "no"),
  );
}

/** Is the caster's spec readable (a non-zero spec id)? */
function specKnown(caster: Caster): boolean {
  const s = String(caster.spec ?? "");
  return s !== "" && s !== "0";
}

/**
 * Is `spellRangeForCaster(caster, spellId)` only a floor for this caster —
 * the spell is lengthened by a modifier whose full size the log does not give
 * (a mastery: Mastery: Sniper Training on every Marksmanship shot)? A reader
 * may still say "inside the range" from the number; "outside it" — or "out of
 * its reach", the permission and accusation side — it may not. Pipeline T381:
 * on the range ground truth Marksmanship's Scatter Shot lands past 20 + 5 yd
 * on 25.7 % (605) / 16.3 % (1215) of the casts at or past 17 yd, with the
 * target sampled within 150 ms; Beast Mastery's 9.7 / 0.0 %.
 */
export function spellRangeIsFloor(
  caster: Caster | null | undefined,
  spellId: string,
): boolean {
  const e = SPELLS[spellId];
  return !!caster && !!e && floorOnly(caster, e.rangeMods);
}

/**
 * The reach an ACCUSATION may use ("cast out of range"): `spellReachForCaster`
 * plus the hitbox slack, or null — abstain — when the table does not know the
 * spell or when any range / radius talent that could lengthen it has unknown
 * ownership. `spellReachForCaster` gives an unreadable loadout the base
 * number, which is conservative for "could reach" and the opposite when the
 * claim is "could NOT reach" (codex astra, reliability round 2 W1f).
 */
export function spellReachToAccuse(
  caster: Caster | null | undefined,
  spellId: string,
): number | null {
  const e = SPELLS[spellId];
  if (!e || !caster) return null;
  for (const m of [...(e.rangeMods ?? []), ...(e.radiusMods ?? [])])
    if (!m.specIds && talentModifierOwnershipOf(caster, m.talent) === "unknown")
      return null;
  // a modifier of unknown size the caster owns: the reach is only a floor
  if (floorOnly(caster, [...(e.rangeMods ?? []), ...(e.radiusMods ?? [])]))
    return null;
  const reach = spellReachForCaster(caster, spellId);
  return reach === null ? null : reach + RANGE_HITBOX_SLACK_YD;
}

/** Cast range of `spellId` for this caster, yards; null when the table has no
 * positive range for it (unknown → callers degrade, never assume). */
export function spellRangeForCaster(
  caster: Caster | null | undefined,
  spellId: string,
): number | null {
  const e = SPELLS[spellId];
  if (!e || !(e.rangeYards > 0)) return null;
  return modifiedRange(e, spellId, caster);
}

/**
 * Each healer spec's core single-target heals — "can this healer heal that
 * teammate" is the longest of their talent-applied ranges. Official ranges:
 * every listed heal is 40 yd except Preservation (Echo / Reversion 30,
 * Living Flame / Verdant Embrace 25). Every id observed in the corpus
 * (2026-09-23); registered in `data/curatedIdRegistry.ts`.
 */
export const HEALER_REACH_SPELLS: Readonly<Record<string, readonly string[]>> =
  {
    "256": ["2061", "17"], // Discipline: Flash Heal, Power Word: Shield
    // Holy Priest: Flash Heal, Heal — no Power Word: Shield (0 of 390 Holy
    // combatants on the 605 cast it, 383 cast Heal; GH #218 8.3). The two
    // carry the same range and the same range talent, so the reach is the same.
    "257": ["2061", "2050"],
    "105": ["8936", "774"], // Restoration Druid: Regrowth, Rejuvenation
    "264": ["8004", "61295"], // Restoration Shaman: Healing Surge, Riptide
    "65": ["19750", "20473"], // Holy Paladin: Flash of Light, Holy Shock
    "270": ["116670", "115151"], // Mistweaver: Vivify, Renewing Mist
    // Preservation: Echo, Reversion, Living Flame, Verdant Embrace
    "1468": ["364343", "366155", "361469", "360995"],
  };

/** How far this healer can land a heal, yards — the longest of their spec's
 * core heals with the range talents they hold (Phantom Reach: 46; Astral
 * Influence: 45; Preservation: 30). `fallback` when the spec is not a healer
 * spec listed here. */
export function healerReachYards(
  healer: Caster | null | undefined,
  fallback: number,
): number {
  const ids = healer ? HEALER_REACH_SPELLS[String(healer.spec)] : undefined;
  let best: number | null = null;
  for (const id of ids ?? []) {
    const r = spellRangeForCaster(healer, id);
    if (r !== null && (best === null || r > best)) best = r;
  }
  return best ?? fallback;
}

/**
 * How far a healer must be from a teammate before a line may say they
 * "could not be healed" — `healerReachYards` on the accusing side: the
 * longest of the spec's core heals (`HEALER_REACH_SPELLS`) with the range
 * talents the healer holds AND those whose ownership is unknown (an
 * unreadable loadout gets the longest range it could have: the claim is
 * "could NOT reach", `spellReachToAccuse`'s direction), plus the hitbox
 * slack every such claim adds. null when the spec is not a healer spec
 * listed there or the table has no range for its heals. T170 (round 14 D6 /
 * D7, 3c8cd2a3 r0): [ROOT] read a Holy Priest's reach as the flat 40 yd and
 * called a Warrior at 41–45 yd `out of range/LoS — could not be healed`
 * while Prayer of Mending and Divine Hymn landed on him (Phantom Reach: 46).
 */
export function healerReachToAccuse(
  healer: Caster | null | undefined,
): number | null {
  const ids = healer ? HEALER_REACH_SPELLS[String(healer.spec)] : undefined;
  let best: number | null = null;
  for (const id of ids ?? []) {
    const e = SPELLS[id];
    if (!e || !(e.rangeYards > 0)) continue;
    let flat = 0;
    let pct = 0;
    // a modifier of unknown size this healer owns: no upper bound to accuse on
    if (floorOnly(healer!, e.rangeMods)) return null;
    for (const m of e.rangeMods ?? []) {
      const owned = m.specIds
        ? holds(healer!, m)
        : talentModifierOwnershipOf(healer!, m.talent) !== "no";
      if (!owned) continue;
      flat += m.flat ?? 0;
      pct += m.pct ?? 0;
    }
    const r = (e.rangeYards + flat) * (1 + pct / 100);
    if (best === null || r > best) best = r;
  }
  return best === null ? null : best + RANGE_HITBOX_SLACK_YD;
}

/** DB2's "Vision Range (AOI)" row (100 yd) sits on triggered auras and
 * area-trigger payloads (Binding Shot 117526, Freezing Trap 3355): it is a
 * placeholder, not a cast range. The generator (genSpellReach.ts) reads the
 * same bound when it lets a triggered id inherit its cast's range (GH #120). */
export const PLACEHOLDER_RANGE_YD = 100;

/**
 * A control whose DB2 cast range is not how far it is used from — the reach
 * every "could this player CC that unit" reader gets instead, by cast id and
 * by the aura id the log records (user ruling R26, 2026-11-11).
 *
 * Song of Chi-Ji 198898 / 198909: DB2 gives the cast 40 yd and the disorient
 * the 100 yd placeholder, but the cast is not aimed at a unit — a cloud
 * creeps forward from the monk and disorients what it touches. The user:
 * "这个技能不是那种指向性的,它是在地上一点一点缓慢挪过去的 … 大多数时间这个控用的
 * 实际距离比较短,所以我觉得可以用 15 码吧". Measured on the 605 capture: 265
 * landings (247 casts), 216 with positions, caster → target at the landing
 * p50 3.8 / p85 8.6 / p95 14.5 / max 34.9 yd. At 40 yd, `[HEALER EXPOSURE]`,
 * the CC target sampler (CC USE, peel options, `[CC BOOKMARK]`) and
 * healer-offense's "healer in reach" counted a Mistweaver across the arena.
 * Not a talent's number: range talents do not move it. Registered in
 * `data/curatedIdRegistry.ts`.
 */
export const CC_THREAT_REACH_RULED_YD: Readonly<Record<string, number>> = {
  "198898": 15, // Song of Chi-Ji (cast)
  "198909": 15, // Song of Chi-Ji (disorient)
};

const HAMMER_OF_JUSTICE_ID = "853";
export const SPATIAL_PARADOX_HEALER_AURA_ID = "406789";

interface CcReachMoment {
  combat: Parameters<typeof buildAuraIntervals>[1];
  timestamp: number;
  /** A real log row can distinguish an application or removal in its ms. */
  lineIndex?: number;
}

export function spatialParadoxActive(
  caster: ICombatUnit,
  { combat, timestamp, lineIndex }: CcReachMoment,
): boolean {
  const seconds = (timestamp - combat.startTime) / 1000;
  const rows = caster.auraEvents?.filter(
    (aura) =>
      aura.spellId === SPATIAL_PARADOX_HEALER_AURA_ID &&
      aura.destUnitId === caster.id,
  );
  if (!rows?.length) return false;
  const openings = rows.filter(
    (aura) =>
      (aura.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        aura.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
      (aura.timestamp < timestamp ||
        (aura.timestamp === timestamp &&
          (lineIndex === undefined ||
            aura.logLine.lineIndex === undefined ||
            aura.logLine.lineIndex < lineIndex))),
  );
  if (!openings.length) return false;
  // The interval builder joins same-ms rebroadcasts for time-based readers.
  // For a press row, a REMOVED before that row still needs a subsequent opening.
  const closes = new Map<string, number>();
  if (lineIndex !== undefined) {
    for (const row of rows) {
      const index = row.logLine.lineIndex;
      if (
        row.timestamp === timestamp &&
        row.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        index !== undefined && index < lineIndex
      ) {
        const source = row.srcUnitId;
        closes.set(source, Math.max(closes.get(source) ?? -1, index));
      }
    }
  }
  return buildAuraIntervals(caster, combat).some(
    (interval) =>
      interval.spellId === SPATIAL_PARADOX_HEALER_AURA_ID &&
      (seconds < interval.toS ||
        (seconds === interval.toS &&
          interval.toRow?.ms === timestamp &&
          lineIndex !== undefined &&
          lineIndex < interval.toRow.lineIndex)) &&
      // A lone removal can backfill an interval, and a first refresh can
      // backdate its start. Require a logged opening of this run.
      openings.some(
        (aura) =>
          aura.srcUnitId === interval.srcUnitId &&
          (aura.timestamp - combat.startTime) / 1000 >=
            (interval.seenFromS ?? interval.fromS) &&
          (!closes.has(aura.srcUnitId) ||
            (aura.timestamp === timestamp &&
              (aura.logLine.lineIndex ?? -1) > closes.get(aura.srcUnitId)!)),
      ),
  );
}

/**
 * How far a crowd control reaches from its caster, for "could this enemy CC
 * that unit" — GH #83 (user 2026-09-23: "距离都可以算进来"). A cast range when
 * the spell has one (Polymorph 30, Cyclone 20, Kidney Shot 5 — talents
 * included), else the radius of a caster-centred one (Psychic Scream 8,
 * Dragon's Breath 12, Blinding Light 10). Aura ids the log records for a CC
 * resolve through the cast that triggers them (genSpellReach, Fear 118699 →
 * 5782). null when neither is known or the only number is the 100 yd
 * placeholder — callers fall back to their generic bound. A ruled reach
 * (`CC_THREAT_REACH_RULED_YD`) comes first. Without a moment, the reach
 * has no temporary aura modifiers.
 */
export function ccThreatReachYards(
  caster: ICombatUnit | null | undefined,
  spellId: string,
  moment?: CcReachMoment,
): number | null {
  const ruled = CC_THREAT_REACH_RULED_YD[spellId];
  if (ruled !== undefined) return ruled;
  const e = SPELLS[spellId];
  if (!e) return null;
  if (e.rangeYards > 0 && e.rangeYards < PLACEHOLDER_RANGE_YD) {
    const range = modifiedRange(e, spellId, caster);
    // GH #237: DB2 SpellEffect 1081271, aura 218 / op 5, adds 100%
    // to label 16 (853), with PvP multiplier 1, on the healer's copy.
    return spellId === HAMMER_OF_JUSTICE_ID &&
      caster && moment && spatialParadoxActive(caster, moment)
      ? 2 * range
      : range;
  }
  if (
    e.rangeYards === 0 &&
    e.radiusYards > 0 &&
    e.radiusYards < PLACEHOLDER_RANGE_YD
  )
    return modified(e.radiusYards, e.radiusMods, caster);
  return null;
}

/** How far CC casters close in before their CC lands — `ccCloseInScan.ts`:
 * the caster → target distance 2 s before the aura, minus the spell's reach.
 * The 2 s matches `[HEALER EXPOSURE]`'s ±2 s sweep. It depends on the SPELL:
 * everyone runs in for an 8 yd Psychic Scream, melee run in for a 15–20 yd
 * Blind / Paralysis / Imprison, nobody runs in for a 30 yd Polymorph. So each
 * CC with enough landings uses its own measured p85
 * (`data/ccCloseInGenerated.json`); the rest fall back to the reach split
 * below (1,000 season files: reach ≤ 12 yd p85 13.4, longer p85 1.2).
 * User 2026-09-23: "距离都可以算进来". */
export const CC_CLOSE_IN_MELEE_YD = 13;
export const CC_CLOSE_IN_RANGED_YD = 1;
/** reach at or below this counts as melee / caster-centred for the fallback */
export const CC_MELEE_REACH_MAX_YD = 12;
const CLOSE_IN = (
  closeInRaw as unknown as {
    spells: Record<string, { n: number; p85: number } | undefined>;
  }
).spells;

/** How close an enemy has to be for this CC of theirs to be a threat around
 * a moment: its reach (`ccThreatReachYards`) plus how far such casters close
 * in (measured per spell, else the reach split).
 *
 * A landed control is often logged under an effect aura with no reach row of
 * its own (Shockwave's stun 132168, Freezing Trap 3355, Wake of Ashes' stun
 * 255941): the threat's reach is then the press's — the casts whose effect
 * the aura is (`castsOfEffectAura`), the widest of those with a reach (the
 * over-listing direction: Terror of the Skies 372245 by Deep Breath 357210,
 * not by a breath with no row). A press not aimed at an enemy unit that is
 * placed at a range and has an area there (`aimedAtEnemyUnit` false, a
 * range and a radius) reaches the range plus the radius: Ring of Frost
 * 30 + 8, Binding Shot 30 + 5. Pipeline T311, codex 85-tk-L3-T305-1c #1
 * (dc14b796 r1 0:08: a warrior 37.75 yd from the healer listed with a 10 yd
 * Shockwave, 23 with the close-in allowance) and 85-tk-L8-T311-1 #1
 * (227fb570 r1 2:22 Ring of Frost at 35.50 yd, 1f7baf49 r1 6:05 Binding
 * Shot at 34.72 yd). The 11 control auras this resolves are pinned in
 * test/spellRange.test.ts.
 *
 * An aura with a reach row of its own keeps it, also where that row is the
 * effect's radius around a thing a press put elsewhere (`placingPressesOf`:
 * Capacitor Totem's stun 118905, 8 yd around a totem placed up to 40 yd
 * away) — unless `pressReady` says such a press is in hand: the caster can
 * still put the thing down anywhere in the press's reach, and the radius is
 * then the press's (pipeline T356, user ruling 2026-11-29: "放图腾本身可以放
 * 很远" — with the press ready it threatens within the 40 yd bound). A thing
 * already down is not moved (Totemic Projection: out for now, same ruling).
 *
 * The generic CC_MAX_CAST_RANGE_YARDS when neither the id nor a press of it
 * has a reach. */
export function ccThreatRadiusYards(
  caster: ICombatUnit | null | undefined,
  spellId: string | undefined,
  /** is that press of the control in the caster's hand at the moment
   * (`placingPressReadyAt` in healerExposureAnalysis); absent = no press is */
  pressReady?: (pressId: string) => boolean,
  moment?: CcReachMoment,
): number {
  if (!spellId) return CC_MAX_CAST_RANGE_YARDS;
  const own = ownThreatRadiusYards(caster, spellId, false, moment);
  if (own !== null) {
    const placed = pressReady
      ? placingPressesOf(spellId)
          .filter((p) => pressReady(p))
          .map((p) => ownThreatRadiusYards(caster, p, true, moment))
          .filter((r): r is number => r !== null)
      : [];
    return Math.max(own, ...placed);
  }
  const byPress = castsOfEffectAura(spellId)
    .map((press) => ownThreatRadiusYards(caster, press, true, moment))
    .filter((r): r is number => r !== null);
  return byPress.length > 0 ? Math.max(...byPress) : CC_MAX_CAST_RANGE_YARDS;
}

/** The presses that put down the thing a control aura's own reach row is
 * the radius around: the aura's row is caster-centred (no range, a radius
 * under the placeholder) and the press (`castsOfEffectAura`) is placed at a
 * range, not aimed at an enemy unit. Capacitor Totem's stun 118905 (8 yd)
 * ← 192058 (a totem placed up to 40 yd away) is the only such aura in the
 * data (pinned in test/spellRange.test.ts); pipeline T356. */
export function placingPressesOf(spellId: string): string[] {
  const e = SPELLS[spellId];
  if (
    !e ||
    !(e.rangeYards === 0) ||
    !(e.radiusYards > 0 && e.radiusYards < PLACEHOLDER_RANGE_YD)
  )
    return [];
  return castsOfEffectAura(spellId).filter((p) => {
    const pe = SPELLS[p];
    return (
      p !== spellId &&
      !!pe &&
      pe.rangeYards > 0 &&
      pe.rangeYards < PLACEHOLDER_RANGE_YD &&
      aimedAtEnemyUnit(p) === false
    );
  });
}

/** A press's reach for `ccThreatRadiusYards`: `ccThreatReachYards`, and
 * - for a placed area (not aimed at an enemy unit, a range and a radius, no
 *   ruled reach) the range plus the radius;
 * - null for a press that is neither aimed at one enemy unit nor has an
 *   area of its own — a charge along a path, whose range is not how far the
 *   control lands: Bull Rush 255654 "charges forward for 1 s" with a 6 yd
 *   range and stunned a healer 23.38 yd from the press (482fcaab r5 1:39,
 *   codex 85-tk-L8-T311-1b #1); Overrun 202246 the same shape. Their
 *   auras keep the generic bound. */
function pressThreatReachYards(
  caster: ICombatUnit | null | undefined,
  spellId: string,
  moment?: CcReachMoment,
): number | null {
  const reach = ccThreatReachYards(caster, spellId, moment);
  const e = SPELLS[spellId];
  if (
    reach === null ||
    !e ||
    CC_THREAT_REACH_RULED_YD[spellId] !== undefined ||
    aimedAtEnemyUnit(spellId) !== false
  )
    return reach;
  const area = e.radiusYards > 0 && e.radiusYards < PLACEHOLDER_RANGE_YD;
  if (!area) return null;
  return e.rangeYards > 0 && e.rangeYards < PLACEHOLDER_RANGE_YD
    ? reach + modified(e.radiusYards, e.radiusMods, caster)
    : reach;
}

/** The radius of one id's own reach row, null without one. A talent that
 * lengthens the reach past the melee split never shrinks the radius:
 * Shockwave with Rumbling Earth reaches 16 yd, and 16 + the ranged close-in
 * is 17 where the 10 yd one is 23 (job T311-1: 28-1 r1 0:35, the warrior
 * 21.06 yd away) — a lengthened reach's radius is no smaller than the
 * untalented one. A shortened reach keeps its own (Perpetual Paralysis:
 * 15 yd, codex 85-tk-L8-T311-1 #3). */
function ownThreatRadiusYards(
  caster: ICombatUnit | null | undefined,
  spellId: string,
  asPress: boolean,
  moment?: CcReachMoment,
): number | null {
  const reachOf = (c: ICombatUnit | null | undefined) =>
    asPress
      ? pressThreatReachYards(c, spellId, moment)
      : ccThreatReachYards(c, spellId, moment);
  const reach = reachOf(caster);
  if (reach === null) return null;
  const measured = CLOSE_IN[spellId]?.p85;
  const radiusOf = (r: number) =>
    r +
    (measured ??
      (r <= CC_MELEE_REACH_MAX_YD
        ? CC_CLOSE_IN_MELEE_YD
        : CC_CLOSE_IN_RANGED_YD));
  const base = reachOf(null);
  return base !== null && reach > base
    ? Math.max(radiusOf(reach), radiusOf(base))
    : radiusOf(reach);
}

/** Is the spell centred on its caster — no cast range, only a radius (Ebon
 * Might 395152: range 0, radius 500)? For such a spell `spellReachForCaster`
 * is how far its effect spreads, not how far from a kicker the caster could
 * stand: kick-eaten prints no `yourReachYd` for it (triage 2026-09-29
 * F-K6c). False when the table has no row. */
export function isCasterCentredSpell(spellId: string): boolean {
  const e = SPELLS[spellId];
  return !!e && !(e.rangeYards > 0) && e.radiusYards > 0;
}

/** The spell's effect radius in yards with the caster's radius talents
 * applied (DB2 SpellEffect radius — Freezing Trap 3, Capacitor Totem 8,
 * Ring of Frost 8), or null when the table has none / only the placeholder.
 * F20 D28: how far from where it went off a ground control could reach. */
export function spellRadiusForCaster(
  caster: Caster | null | undefined,
  spellId: string,
): number | null {
  const e = SPELLS[spellId];
  if (!e || !(e.radiusYards > 0) || e.radiusYards >= PLACEHOLDER_RANGE_YD)
    return null;
  return modified(e.radiusYards, e.radiusMods, caster);
}

/**
 * Does the table's row for `spellId` carry DB2's placeholder instead of a
 * distance — a range or a radius of `PLACEHOLDER_RANGE_YD` or more (the
 * 100 yd vision-range row, the 50000 yd "anywhere" row) on a heal's effect
 * id, a pet's or a triggered aura's? `spellReachForCaster` hands such a row
 * back as it stands, which is the safe side for "could NOT reach" and the
 * accusing side for "was in reach": a reader that claims the second asks
 * this first (pipeline T242, GH #227). False when the table has no row.
 */
export function isPlaceholderReach(spellId: string): boolean {
  const e = SPELLS[spellId];
  return (
    !!e &&
    (e.rangeYards >= PLACEHOLDER_RANGE_YD ||
      e.radiusYards >= PLACEHOLDER_RANGE_YD)
  );
}

/** How far from the caster the spell can take effect: range for a targeted
 * spell, range + radius for a placed area, radius for a caster-centred one —
 * the `reachYards` semantics of the generated table, with the caster's range
 * and radius talents applied. null when the table knows neither. */
export function spellReachForCaster(
  caster: Caster | null | undefined,
  spellId: string,
): number | null {
  const e = SPELLS[spellId];
  if (!e) return null;
  const range = modifiedRange(e, spellId, caster);
  const radius = modified(e.radiusYards, e.radiusMods, caster);
  const reach = radius > 0 ? (range > 0 ? range + radius : radius) : range;
  return reach > 0 ? reach : null;
}
