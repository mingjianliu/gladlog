/**
 * hiddenPress.ts — a cooldown pressed while its holder was unseen by the
 * recorder (fact3 D35, 2026-10-21).
 *
 * While a unit is out of the recorder's sight (Mass Invisibility, stealth,
 * out of range) the log writes none of its rows. When it is seen again the
 * log re-states the unit's whole aura state in one millisecond — a batch of
 * SPELL_AURA_APPLIED rows on it (its poisons, Dampening, every buff up). An
 * aura in that batch that was NOT up before is a new application: its press
 * happened while the unit was unseen, and the press row is lost.
 *
 * 5f4142ec round 1: the enemy rogue went into an ally's Mass Invisibility at
 * 1:07.6; at 1:10.515–.516 thirty APPLIED rows re-stated it, Evasion among
 * them (up to 1:20.0, not up before in the round, no SPELL_CAST_SUCCESS of
 * 5277) — the kill target's kit read `Evasion [UNUSED]` and it had no
 * `[ENEMY DEF]` line.
 *
 * 605-file capture (every 30th of the new-season manifest), self-applied
 * save auras with no cast row within 1 s, in a batch of ≥ 6 APPLIED rows on
 * the unit: 39 Evasion / 132 Feint / 38 Crimson Vial / 25 Cloak of Shadows …
 * re-stated while already up (the state re-sync `AURA_ONLY_ACTIVATION_IDS`'
 * note documents — not presses), against 4 Evasion / 7 Feint / 16 Crimson
 * Vial / 4 Cloak of Shadows / 1 Ice Block … that were not up before.
 *
 * The press's own instant is not in the log: it lies between the unit going
 * unseen and the batch. The batch's instant is the reading (an upper bound).
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { AURA_ONLY_ACTIVATION_IDS } from "../data/auraActivation";
import {
  castsOwningEffectAura,
  effectAuraViaName,
  ownEffectAurasOfCast,
} from "../data/castEffectAuras";
import { FORM_COOLDOWN_BUFF_BY_CAST_ID } from "../data/druidForms";
import { OBSERVED_CAST_SPELL_IDS } from "../data/observedCastSpellIds";
import { getEnglishSpellName, spellEffectData } from "../data/spellEffectData";
import { ENEMY_IMMUNITY_EXTERNAL_CASTS } from "../data/spellIdLists";
import { auraStandsForPressAt } from "./auraActivationEra";
import { dropAuraRebroadcasts, SAVE_CAST_AURA_PAIR_S } from "./auraIntervals";
import { buffFullDurationForCaster } from "./buffDuration";
import { FORM_COOLDOWN_BUFF_PAIR_MS, isFormReshiftCast } from "./castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "./castRowLag";
import {
  DREAM_BREATH_REPLAY_ID,
  stasisDreamBreathReleaseMs,
} from "./combatStates";
// a call-time use only (cooldowns.ts imports this module)
import {
  cooldownMayReturnEarlyFor,
  SPELL_CANONICAL_IDS,
  unitCooldownOf,
} from "./cooldowns";
import { epochValue } from "./epochCache";
import { logInstantOf } from "./logEra";
import { isProcOwnActivationAt } from "./procTriggeredCast";
import {
  isResyncBatchAt,
  lowerBound,
  RESYNC_BATCH_MIN_APPLIED,
  RESYNC_BATCH_SPAN_MS,
  upperBound,
} from "./resyncBatch";

// in a leaf module since GH #179 batch 3c (talentScriptedCooldowns reads the
// batch test; importing it from here closed an import cycle)
export {
  isResyncBatchAt,
  lowerBound,
  RESYNC_BATCH_MIN_APPLIED,
  RESYNC_BATCH_SPAN_MS,
  upperBound,
};

/** Herald of the Sun's proc Avenging Wrath comes with its own bundle in one
 * ms — Blessing of An'she 445206, Hammer of Wrath 1241410 (Born in
 * Sunlight, Empyrean Legacy beside them) — enough APPLIED rows to look like a
 * re-listing; an Avenging Wrath (31884 / 454351) beside either is the proc,
 * not a press made unseen (corpusFactScan2 duplicateLine, 136-1-737 2:12:
 * `(proc 5 of 5) [pressed while unseen]` and `(no press)` for one APPLIED;
 * corpusFactScan's heraldProcSkipped reads this set). */
export const HERALD_PROC_BUNDLE_IDS: ReadonlySet<string> = new Set([
  "445206",
  "1241410",
]);
/** Avenging Wrath and its Radiant Glory form. */
export const AVENGING_WRATH_AURA_IDS = new Set(["31884", "454351"]);

/** A summon that brings a press's own aura with it, by summon spell → the
 * aura ids: Blessing of the Forge 434132 ("Avenging Wrath summons an
 * additional Sacred Weapon", talent 433011) puts Sacred Weapon 432502 on the
 * paladin and an ally in the Avenging Crusader's own millisecond, inside its
 * bundle of APPLIED rows — the talent's weapon, no Holy Armaments press and
 * no charge spent (fact10 D7, 070c4933 0:39.94 / 1:59.55: SPELL_SUMMON 434132
 * beside both, the presses alternate Holy Bulwark / Sacred Weapon around
 * them). */
/** An aura that only the press of a cooldown with no aura of its own puts
 * up, by cooldown id: Freezing Rain 270232 (talent 270233, an aura-42 proc,
 * "Frozen Orb makes Blizzard instant cast") on Frozen Orb 84714 / 198149.
 * New in a re-stating batch with no orb row, it is the orb pressed unseen
 * (fact10 D23, 733ef717 0:09.8: Greater Invisibility from 0:03.3, Freezing
 * Rain re-stated new at 0:09.816 and the orb's damage from 0:10.3; cover
 * set: 152 of 178 own Freezing Rain APPLIED rows within 200 ms of an own
 * 84714 SUCCESS, and every new one in a batch without an orb row came out
 * of an invisibility).
 * Ray of Frost 205021's own aura is the debuff on its target; on the mage it
 * runs as the channel buff 269748 (DB2 names it after the cast, Mage class
 * options). New in a re-stating batch with no 205021 row, it is the channel
 * pressed unseen (fact12 D34, fcee94ea r0 0:18.2: Greater Invisibility from
 * 0:04, 269748 re-stated new at 21:00:08.322 beside the target's 205021 and
 * the ticks, no SUCCESS — the later presses read `cast 1 of 2` / `2 of 2`).
 * Corpus split in the commit that added it. 269748 is not in
 * `observedSpellIdsGenerated` (an older season's universe); the 12.1.x logs
 * apply it with nearly every Ray of Frost press. */
export const PRESS_PROOF_AURA_IDS: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["84714", ["270232"]],
    ["198149", ["270232"]],
    ["205021", ["269748"]],
  ]);

/** The cooldowns whose press `PRESS_PROOF_AURA_IDS` says this aura proves. */
function pressesProvenBy(auraId: string): string[] {
  return [...PRESS_PROOF_AURA_IDS]
    .filter(([, auras]) => auras.includes(auraId))
    .map(([cd]) => cd);
}

export const SUMMON_BORNE_AURA_IDS: ReadonlyMap<string, readonly string[]> =
  new Map([["434132", ["432502"]]]);

/**
 * Cast → the auras that cast itself puts on its caster, each the aura of
 * ANOTHER cooldown: no press of that cooldown, lost or logged. Divine Hymn
 * 64843 (DB2 description: "You gain Guardian Spirit while channeling Divine
 * Hymn") puts Guardian Spirit 47788 on the priest with no cast row of it;
 * the Hymn's aura batch re-lists enough rows to read as a re-stated unit, and
 * the copy read as a Guardian Spirit press made unseen — one the cooldown
 * cannot have had (pipeline T336, scan5/t316 `cdResidual`: 3 presses on the
 * 605 capture, 2.4 / 8.5 / 38.8 s after or before a real one; scan5/t335
 * `pressRow`: every one sits on a Divine Hymn cast row). The enemy side
 * already reads the copy as a save with no press (`enemyDefensives`, user
 * ruling 2026-10-27).
 */
export const CAST_BORNE_AURA_IDS: ReadonlyMap<string, readonly string[]> =
  new Map([["64843", ["47788"]]]);

/** A cast-borne aura goes up with its cast: this long after the cast's row,
 * and no earlier before it than an aura is logged ahead of its own cast row
 * (`AURA_BEFORE_CAST_ROW_MAX_MS`; the copies on both manifests sit 1–12 ms
 * before the Hymn's row, none more than 1 s after — codex
 * 85-tk-L8-T336-1). */
const CAST_BORNE_PAIR_MS = 1000;

/** Is the unit's own aura `auraId` that went up at `ms` one another cast of
 * the unit brought (`CAST_BORNE_AURA_IDS`)? One reading for the hidden-press
 * reader (no press was lost), the save reader (the copy is stated as a save
 * with no press even inside a re-stating batch — `selfSaveCasts`) and the
 * gate (`corpusFactScan` hiddenPressUnused). */
export function isCastBorneAuraAt(
  unit: Pick<ICombatUnit, "spellCastEvents">,
  auraId: string,
  ms: number,
): boolean {
  return (unit.spellCastEvents ?? []).some(
    (e) =>
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!e.spellId &&
      (CAST_BORNE_AURA_IDS.get(e.spellId) ?? []).includes(auraId) &&
      ms - e.logLine.timestamp <= CAST_BORNE_PAIR_MS &&
      ms - e.logLine.timestamp >= -AURA_BEFORE_CAST_ROW_MAX_MS,
  );
}

export const GIFT_QUEEN_PAIR_MS = 50;
export const GIFT_QUEEN_AURA_ID = "393879";

/** Gift of the Golden Val'kyr (393108, SpellEffect 1031832) puts
 * 393879 on the paladin. Its simultaneous self marker is evidence of the
 * proc, not a lost Queen press. A logged cast still wins. A REFRESH
 * of Gift cannot veto a press, and a REFRESH of 228049 never supplies one. */
export function isGiftQueenMarker(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents">,
  marker: ICombatUnit["auraEvents"][number],
  throughMs = Infinity,
): boolean {
  if (
    marker.spellId !== "228049" ||
    marker.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
    marker.srcUnitId !== unit.id || marker.destUnitId !== unit.id
  ) return false;
  const ms = marker.logLine.timestamp;
  return ms <= throughMs && (unit.auraEvents ?? []).some(a =>
    a.spellId === GIFT_QUEEN_AURA_ID && a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
    a.srcUnitId === unit.id && a.destUnitId === unit.id &&
    a.logLine.timestamp <= throughMs && Math.abs(a.logLine.timestamp - ms) <= GIFT_QUEEN_PAIR_MS,
  ) && !(unit.spellCastEvents ?? []).some(c =>
    c.spellId === marker.spellId && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    c.logLine.timestamp <= throughMs &&
    Math.abs(c.logLine.timestamp - ms) <= SAVE_CAST_AURA_PAIR_S * 1000,
  );
}

/**
 * Pipeline T566: the presses (ms) of a summon-applied immunity
 * (`ENEMY_IMMUNITY_EXTERNAL_CASTS`, cast id ≠ aura id) that the log wrote
 * no cast row for — the unit's own marker aura under the CAST's id going up
 * on itself (Guardian of the Forgotten Queen 228049 without Gift, beside its
 * SPELL_SUMMON), with no SPELL_CAST_SUCCESS of that id from the unit within
 * `SAVE_CAST_AURA_PAIR_S`. A press with a cast row is read off that row —
 * it names the unit the guardian goes to. One reading for the `[ENEMY DEF]`
 * line and the cooldown ledger's presses (`unitCooldownEntry`; codex
 * 85-tk-L13-T566-1 #2: the line said pressed at 87.627 and 143.777 s and
 * the ledger, with no press there, said the button ready at 145 s). It
 * lives here, beside the other press readings the ledger shares, because
 * `enemyDefensives` imports `cooldowns`.
 */
export function castlessImmunityPressesMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents">,
  castId: string,
): number[] {
  const auraId = ENEMY_IMMUNITY_EXTERNAL_CASTS[castId];
  if (auraId === undefined || auraId === castId) return [];
  const castMs = (unit.spellCastEvents ?? [])
    .filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && c.spellId === castId,
    )
    .map((c) => c.logLine.timestamp);
  // …a cast aimed at the unit itself: the only one the line lets take the
  // unit's own shield (codex 85-tk-L13-T566-3: a cast row with no target
  // claims nothing, and the marker stays the press)
  const selfCastMs = (unit.spellCastEvents ?? [])
    .filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.spellId === castId &&
        c.destUnitId === unit.id,
    )
    .map((c) => c.logLine.timestamp);
  const pairMs = SAVE_CAST_AURA_PAIR_S * 1000;
  // the shields a cast row took: the immunity aura going up on the unit
  // beside one. A marker beside such a shield is that cast's, however far
  // the cast row is from the marker itself — the line reads the press off
  // the cast row there (codex 85-tk-L13-T566-2: marker 87.627, shield
  // 87.819, cast 89.227 s — the line said 89.227, the ledger 87.627)
  const castShieldMs = (unit.auraEvents ?? [])
    .filter(
      (a) =>
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        a.spellId === auraId &&
        a.destUnitId === unit.id &&
        selfCastMs.some((ms) => Math.abs(ms - a.logLine.timestamp) <= pairMs),
    )
    .map((a) => a.logLine.timestamp);
  return (
    (unit.auraEvents ?? [])
      .filter(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          a.spellId === castId &&
          a.srcUnitId === unit.id &&
          a.destUnitId === unit.id &&
          !castMs.some((ms) => Math.abs(ms - a.logLine.timestamp) <= pairMs) &&
          !isGiftQueenMarker(unit, a) &&
          !castShieldMs.some(
            (ms) => Math.abs(ms - a.logLine.timestamp) <= pairMs,
          ),
      )
      .map((a) => a.logLine.timestamp)
      .sort((x, y) => x - y)
      // a marker row beside the one before it is the same press
      .reduce<number[]>((kept, ms) => {
        if (
          kept.length === 0 ||
          ms - kept[kept.length - 1]! > SAVE_CAST_AURA_PAIR_S * 1000
        )
          kept.push(ms);
        return kept;
      }, [])
  );
}

/** A press row this close to the aura is the aura's own press, not a lost
 * one. */
const PRESS_ROW_PAIR_MS = 1000;
/** How soon after a copy of the caster's aura comes off one unit an APPLIED
 * of it on another is that copy moving on, not a press (Prayer of Mending's
 * bounce: 605 787ddef6 r1, off one ally at 11.566 and on the next at 11.824
 * — codex 85-tk-L11-T550-1b #2). */
const COPY_HOP_MS = 1000;
/** A carrier's press row beside the aura it put up: the same instant, the
 * rows' own order apart (Divine Hymn's cast 1 ms after its Guardian Spirit,
 * b81efd46 r1). */
const CARRIER_PRESS_PAIR_MS = 50;

type ReforestationUnit = Pick<
  ICombatUnit,
  "id" | "auraEvents" | "spellCastEvents"
> &
  Partial<Pick<ICombatUnit, "healOut" | "deathRecords" | "actionIn">>;

/** GH #235 / pipeline T531, d02ff7c4 r6 63.757 s: with no Swiftmend heal
 * logged, a fresh Soul of the Forest (114108 APPLIED, not a refresh) on the
 * druid up to this long after the re-listed form stands for the Swiftmend
 * that consumed the three stacks — Swiftmend is what grants it (#235: 1,352 of
 * 1,355 visible Swiftmends paired to a new or refreshed one). On the visible
 * Swiftmend procs with their marker removal and heal logged, the new or
 * refreshed buff lands 0–199 ms after the form: 605 343, 1215 432 procs
 * (T531 scratch scan); d02ff7c4's lands 62 ms after it. */
export const REFORESTATION_SOTF_LAG_MS = 200;

/** The ids `isReforestationWithoutRemovalAt` reads (curatedIdRegistry). */
export const REFORESTATION_PROOF = {
  tree: "33891", // Incarnation: Tree of Life
  swiftmend: "18562",
  marker: "392360", // Reforestation's stack counter
  soulOfTheForest: "114108", // the buff Swiftmend grants
} as const;

/** GH #235, 76a56909 r1 112.098s: in the Tree of Life re-listing the
 * Reforestation marker's removal is missing. Its last row gave three stacks,
 * the druid's Swiftmend heal precedes the paired form auras by 40 ms, and
 * the next Swiftmend starts the marker again. With no heal logged, a fresh
 * Soul of the Forest stands for it (`REFORESTATION_SOTF_LAG_MS`, T531). Read
 * the same evidence for the cooldown and the healing-major aura line.
 * Callers check the batch. */
export function isReforestationWithoutRemovalAt(
  unit: ReforestationUnit,
  auraId: string,
  ms: number,
  fromMs: number,
  toMs: number,
): boolean {
  if (auraId !== REFORESTATION_PROOF.tree) return false;
  const { swiftmend, marker } = REFORESTATION_PROOF;
  const healStart = Math.max(fromMs, ms - CARRIER_PRESS_PAIR_MS);
  const healEnd = Math.min(toMs, ms + CARRIER_PRESS_PAIR_MS);
  const swiftmendHeal = (unit.healOut ?? []).find(
    (h) =>
      h.srcUnitId === unit.id &&
      h.spellId === swiftmend &&
      h.logLine.event === LogEvent.SPELL_HEAL &&
      h.logLine.timestamp >= healStart &&
      h.logLine.timestamp <= healEnd,
  );
  // T531: no heal logged — a fresh Soul of the Forest just after the form
  const anchorMs =
    swiftmendHeal?.logLine.timestamp ??
    (unit.auraEvents ?? []).find(
      (a) =>
        a.spellId === REFORESTATION_PROOF.soulOfTheForest &&
        a.srcUnitId === unit.id &&
        a.destUnitId === unit.id &&
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        a.logLine.timestamp >= ms &&
        a.logLine.timestamp <= Math.min(toMs, ms + REFORESTATION_SOTF_LAG_MS),
    )?.logLine.timestamp;
  if (anchorMs === undefined) return false;
  const casts = unit.spellCastEvents ?? [];
  if (
    casts.some(
      (c) =>
        c.spellId === auraId &&
        c.srcUnitId === unit.id &&
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        Math.abs(c.logLine.timestamp - ms) <= PRESS_ROW_PAIR_MS &&
        !isFormReshiftCast(unit, c),
    )
  )
    return false;

  const selfAuras = (unit.auraEvents ?? []).filter(
    (a) =>
      a.srcUnitId === unit.id &&
      a.destUnitId === unit.id &&
      a.logLine.timestamp >= fromMs &&
      a.logLine.timestamp <= toMs,
  );
  if (
    !selfAuras.some(
      (a) =>
        a.spellId === FORM_COOLDOWN_BUFF_BY_CAST_ID[auraId] &&
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        Math.abs(a.logLine.timestamp - ms) <= RESYNC_BATCH_SPAN_MS,
    )
  )
    return false;

  const markers = selfAuras.filter((a) => a.spellId === marker);
  const batchStart = ms - RESYNC_BATCH_SPAN_MS;
  const previous = markers
    .filter((a) => a.logLine.timestamp < batchStart)
    .at(-1);
  const reset = markers.find((a) => a.logLine.timestamp >= batchStart);
  if (
    previous?.logLine.event !== LogEvent.SPELL_AURA_APPLIED_DOSE ||
    previous.amount !== 3 ||
    previous.logLine.timestamp >= anchorMs ||
    reset?.logLine.event !== LogEvent.SPELL_AURA_APPLIED
  )
    return false;

  const laterSwiftmends = casts.filter(
    (c) =>
      c.srcUnitId === unit.id &&
      c.spellId === swiftmend &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.logLine.timestamp > previous.logLine.timestamp &&
      c.logLine.timestamp <= reset.logLine.timestamp,
  );
  if (laterSwiftmends.some((c) => c.logLine.timestamp < healStart))
    return false;
  const nextSwiftmend = laterSwiftmends.find(
    (c) => c.logLine.timestamp > healEnd,
  );
  if (
    !nextSwiftmend ||
    reset.logLine.timestamp - nextSwiftmend.logLine.timestamp >
      FORM_COOLDOWN_BUFF_PAIR_MS
  )
    return false;

  // A death, dispel or steal can explain the new one-stack application
  // without the observed Swiftmend having consumed the previous stacks.
  const sinceLastStack = (at: number) =>
    at >= previous.logLine.timestamp && at <= reset.logLine.timestamp;
  return (
    !(unit.deathRecords ?? []).some((d) => sinceLastStack(d.timestamp)) &&
    !(unit.actionIn ?? []).some(
      (a) =>
        a.destUnitId === unit.id &&
        a.extraSpellId === marker &&
        (a.logLine.event === LogEvent.SPELL_DISPEL ||
          a.logLine.event === LogEvent.SPELL_STOLEN) &&
        sinceLastStack(a.logLine.timestamp),
    )
  );
}

const HIDDEN_AURA_LIFE_SLACK_MS = 1000;

/** A talent lengthens a run, not without end: an APPLIED re-lists the run under
 * way only this many of its lives (`hiddenAuraLifeMs`) after the run's last
 * row. The re-listings on the 605 raw logs reach 1.7 (Recklessness 21.7 s after
 * its APPLIED, 12 s + 1; Combustion 15.3 s, Malevolence 28.3 s, Arcane Surge
 * 17.0 s). */
const RELISTED_RUN_MAX_LIVES = 2;

/**
 * How long `unit` can have been out of the log's sight before the batch at
 * `batchMs` re-stated it: from the last row of its own state before the
 * batch — an aura row on it, a cast row of its own, an advanced sample of it
 * — to the batch. A press made unseen lies inside that span, so its aura can
 * have been up that much longer than the log shows. Its damage and heals are
 * no such row: a stealthed unit's hits and ticks are still written while its
 * own rows are not (pipeline T321, 0284fcd9 r1: Vanish at 2:34.618, the
 * rogue's aura / cast / sample rows stop there and its damage rows run to
 * 27 ms before the batch at 2:37.729 that re-stated Cloak of Shadows with
 * 2.4 s of its 5.0 s left). Infinity when the unit has no such row before.
 */
export function unseenLeadMs(
  unit: Pick<
    ICombatUnit,
    "id" | "auraEvents" | "spellCastEvents" | "advancedActions"
  >,
  batchMs: number,
): number {
  const before = batchMs - RESYNC_BATCH_SPAN_MS - 1;
  let last = -Infinity;
  const see = (t: number) => {
    if (t <= before && t > last) last = t;
  };
  for (const a of unit.auraEvents ?? [])
    if (a.destUnitId === unit.id) see(a.logLine.timestamp);
  for (const c of unit.spellCastEvents ?? [])
    if (c.srcUnitId === unit.id) see(c.logLine.timestamp);
  for (const s of unit.advancedActions ?? []) see(s.timestamp);
  return Number.isFinite(last) ? batchMs - last : Infinity;
}

/** How long an own aura whose REMOVED the log lost is still read as up
 * after its last (re)application: its official length + 1 s, else for good
 * (codex 21-R12-a #3). The corpus scan's `hiddenPressUnused` reads it too. */
export function hiddenAuraLifeMs(
  spellId: string,
  /** the aura's caster, when known: its talents lengthen it (codex
   * 20-F17-04 #3 / 62-POSTHOC-13f #2: Invigorating Fury's 11 s Enraged
   * Regeneration expired at the base 9 s + 1, and a re-listing at 20 s read
   * as a second press) */
  caster?: unknown,
  atMs?: number,
): number {
  const unit = caster as ICombatUnit | undefined;
  const paramAtMs =
    spellId === DREAM_BREATH_REPLAY_ID && atMs !== undefined && unit?.id
      ? stasisDreamBreathReleaseMs(unit, atMs)
      : undefined;
  const talented =
    unit?.spellCastEvents !== undefined
      ? buffFullDurationForCaster(spellId, unit, atMs, { paramAtMs })
      : null;
  const d = talented ?? spellEffectData[spellId]?.durationSeconds;
  return typeof d === "number" && d > 0
    ? d * 1000 + HIDDEN_AURA_LIFE_SLACK_MS
    : Infinity;
}

/** Lower bound on the press that put up a re-stated own aura: its first
 * subsequent row must be REMOVED, and the aura has a finite maximum life.
 * If the bound falls after the batch, that removal cannot prove a press at
 * or before the batch. No overlap is inferred through a later application. */
export function hiddenPressEarliestMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  auraId: string,
  latestMs: number,
  throughMs = Infinity,
): number | undefined {
  const life = hiddenAuraLifeMs(auraId, unit, latestMs);
  if (!Number.isFinite(life)) return;
  let nextMs = Infinity;
  let isRemoval = false;
  for (const aura of unit.auraEvents ?? []) {
    if (
      String(aura.spellId) !== auraId ||
      aura.srcUnitId !== unit.id ||
      aura.destUnitId !== unit.id
    )
      continue;
    const ms = aura.logLine?.timestamp ?? aura.timestamp;
    if (ms > latestMs && ms <= throughMs && ms < nextMs) {
      nextMs = ms;
      isRemoval = aura.logLine?.event === LogEvent.SPELL_AURA_REMOVED;
    }
  }
  if (isRemoval) return nextMs - life;
}

/**
 * Is the aura of `row` — an APPLIED of the unit's own aura on itself, one of
 * `rows` (the unit's own rows, re-broadcasts dropped) — already up just
 * before it: the log re-listing an aura still running, not a new
 * application? An aura is up only within its life (`hiddenAuraLifeMs`: the
 * official, caster-resolved length + the lost-REMOVED slack) from the row
 * that started its run — an APPLIED made while it was not up, or its latest
 * REFRESH — or until its REMOVED, whichever comes first; never until a
 * REMOVED the log does not show. An APPLIED while it is up (the unit's
 * re-listing batch) re-states the run and does not restart its clock.
 * Pipeline T259 (8416188b r1: Frenzied Regeneration pressed 20:01:57.596,
 * no REMOVED, re-listed in a 19-row batch at 58.885; the Well-Honed
 * Instincts proc at 20:02:02.347 was read as that run re-listed and lost its
 * line). A row not among `rows` is not up.
 */
export function ownAuraUpBeforeRow<
  R extends {
    spellId?: string | null;
    logLine: { event: string; timestamp: number };
  },
>(caster: unknown, rows: readonly R[], row: R): boolean {
  const id = row.spellId;
  if (!id) return false;
  const life = (ms: number) => hiddenAuraLifeMs(id, caster, ms);
  let runAt: number | undefined;
  for (const b of rows) {
    if (b === row) {
      return (
        runAt !== undefined && row.logLine.timestamp <= runAt + life(runAt)
      );
    }
    if (b.spellId !== id) continue;
    const t = b.logLine.timestamp;
    const ev = b.logLine.event;
    if (ev === LogEvent.SPELL_AURA_REMOVED) runAt = undefined;
    else if (ev === LogEvent.SPELL_AURA_REFRESH) runAt = t;
    else if (
      ev === LogEvent.SPELL_AURA_APPLIED &&
      (runAt === undefined || t > runAt + life(runAt))
    )
      runAt = t;
  }
  return false;
}

/**
 * The unit's own same-named auras on itself that the LOG's rows show up at
 * `atMs` (a row of a re-stating batch): for each id of that name, its last
 * row before `atMs` is an APPLIED / REFRESH — no REMOVED after it — and
 * either its REMOVED is still to come in the log or its official length
 * + 1 s has not run out (a run whose REMOVED the log lost is not up for
 * ever). Rows only, no caster-resolved length: the reading scan5/unseenPress
 * `unseenPressStillUp` checks a `[pressed while unseen]` line against, and
 * the one the unseen `[PRESS]` line asks before it prints (pipeline T483:
 * dac75479 r6, a Dream Breath heal-over-time 355941 refreshed at 16.07 s and
 * listed again at 25.12 s with no REMOVED until 154 s — DB2 gives the aura
 * 2 s, its real run is set by the empower rank).
 */
export function sameNamedSelfAurasUpAt(
  unit: {
    id: string;
    auraEvents?: readonly {
      spellId?: string | null;
      spellName?: string | null;
      srcUnitId: string;
      destUnitId: string;
      logLine: { event: string; timestamp: number };
    }[];
  },
  name: string,
  atMs: number,
): string[] {
  const rows = (unit.auraEvents ?? []).filter(
    (a) =>
      !!a.spellId &&
      a.srcUnitId === unit.id &&
      a.destUnitId === unit.id &&
      getEnglishSpellName(a.spellId, a.spellName ?? "") === name,
  );
  const up: string[] = [];
  for (const id of new Set(rows.map((a) => a.spellId as string))) {
    let last: (typeof rows)[number] | undefined;
    let endsLater = false;
    for (const a of rows) {
      if (a.spellId !== id) continue;
      if (a.logLine.timestamp < atMs) last = a;
      else if (
        a.logLine.timestamp > atMs &&
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED
      )
        endsLater = true;
    }
    if (
      !last ||
      (last.logLine.event !== LogEvent.SPELL_AURA_APPLIED &&
        last.logLine.event !== LogEvent.SPELL_AURA_REFRESH)
    )
      continue;
    const d = spellEffectData[id]?.durationSeconds;
    if (
      !endsLater &&
      d &&
      d > 0 &&
      atMs > last.logLine.timestamp + (d + 1) * 1000
    )
      continue;
    up.push(id);
  }
  return up;
}

/** A same-named id that is a press of its own — the form variants of one
 * button (Stampeding Roar 106898 / bear 77761 / cat 77764: each an 8 s aura
 * with the 120 s cooldown in DB2). The ledger's variant-press rule
 * (`isPressOfCooldown` → `isVariantPress`) read off the official cooldown;
 * fact5 D25 (8d0ed9e9 r0 0:12): the cat-form roar pressed unseen came back
 * as 77764 and the kit printed `[UNUSED]`. */
export function isPressVariantOf(id: string, spellId: string): boolean {
  if (id === spellId) return false;
  const name = getEnglishSpellName(spellId, "");
  return (
    name !== "" &&
    getEnglishSpellName(id, "") === name &&
    (spellEffectData[id]?.cooldownSeconds ?? 0) > 0
  );
}

const observedCastNames = epochValue(() => {
  const names = new Set<string>();
  for (const id of OBSERVED_CAST_SPELL_IDS) {
    if (!((spellEffectData[id]?.cooldownSeconds ?? 0) > 0)) continue;
    const n = getEnglishSpellName(id, "");
    if (n !== "") names.add(n);
  }
  return names;
});
let observedCastButtons: Set<string> | undefined;

/**
 * Can an aura of `spellId` first seen in a re-listing batch be a press made
 * while its holder was unseen — is `spellId` a button whose press the log
 * writes at all? Pipeline T483 (GH #258 A8): `hiddenPressMs` read every such
 * aura with a cooldown as a lost press, and some are auras nothing presses —
 * Call of the Elder Druid 319454 (51 | 75 readings on 605 | 1215), Tyr's
 * Deliverance 200652 (20 | 38), Dark Archangel 197871 (16 | 10), Nullifying
 * Shroud 378464: DB2 gives each a SpellCooldowns row and a cooldown, and the
 * corpus has no SPELL_CAST_SUCCESS of them. Yes when
 *  - the corpus has a cast row of the id (`OBSERVED_CAST_SPELL_IDS`), or of a
 *    same-named id with a cooldown (the press rows `hiddenPressMs` itself
 *    pairs: `isPressVariantOf` — Stampeding Roar's form variants, Blur's
 *    aura 212800 beside its cast 198589), or
 *  - the button is one whose press writes no cast row and shows as its aura
 *    (`AURA_ONLY_ACTIVATION_IDS`: Feign Death, Doom Winds, Rain from Above).
 * One predicate for every reader of a hidden press (the ledger, `[ENEMY CD]`,
 * `[ENEMY HEAL CD]`, `[ENEMY DEF]`, `[PRESS]`): `batchAuraReadings` asks it.
 */
export function canBeHiddenPress(spellId: string): boolean {
  if (OBSERVED_CAST_SPELL_IDS.has(spellId)) return true;
  if (spellId in AURA_ONLY_ACTIVATION_IDS) return true;
  // the button a logged cast id stands for (`SPELL_CANONICAL_IDS`: Heroic
  // Leap 6544 logs its landing 52174, Havoc Metamorphosis 191427 its
  // 200166 — codex 85-tk-L1-T483-1 #2)
  if (!observedCastButtons) {
    observedCastButtons = new Set();
    for (const id of OBSERVED_CAST_SPELL_IDS) {
      const button = SPELL_CANONICAL_IDS[id];
      if (button) observedCastButtons.add(button);
    }
  }
  if (observedCastButtons.has(spellId)) return true;
  const name = getEnglishSpellName(spellId, "");
  if (name === "") return false;
  return observedCastNames().has(name);
}

type OwnAuraRow = NonNullable<ICombatUnit["auraEvents"]>[number];

/**
 * Is the APPLIED row `own[j]` a re-listing of the run whose last row is
 * `own[i]` — an aura a talent had taken past its official length, listed
 * again when its holder came back into the log's sight? Its own REMOVED
 * then comes sooner than a press at that row would have run. Another
 * APPLIED before the REMOVED is the run listed once more (a mage seen again
 * after Greater Invisibility, and again after Mass Invisibility): the
 * REMOVED that follows is still this row's test — stopping there read the
 * first re-listing as a press (T85, wide s0/68 r1: Combustion pressed
 * 68.4 s, listed 81.9 s and 82.8 s, off 83.8 s, `cast 3 of 3`). Past
 * `RELISTED_RUN_MAX_LIVES` of the run's last row it is a new press first
 * seen late, whatever its own REMOVED says (codex 04-1).
 */
function relistsRunUnderWay(
  own: readonly OwnAuraRow[],
  kept: ReadonlySet<OwnAuraRow>,
  i: number,
  j: number,
  lifeMs: (id: string, ms: number) => number,
): boolean {
  const at = own[j]!.logLine.timestamp;
  const id = own[j]!.spellId!;
  const runAt = own[i]!.logLine.timestamp;
  if (at - runAt > RELISTED_RUN_MAX_LIVES * lifeMs(id, runAt)) return false;
  for (let k = j + 1; k < own.length; k++) {
    const b = own[k]!;
    if (b.spellId !== id || !kept.has(b)) continue;
    if (b.logLine.event === LogEvent.SPELL_AURA_APPLIED) continue;
    if (b.logLine.event === LogEvent.SPELL_AURA_REMOVED)
      return (
        b.logLine.timestamp - at < lifeMs(id, at) - HIDDEN_AURA_LIFE_SLACK_MS
      );
  }
  return false;
}

/**
 * The same reading for one aura id of the unit's own, asked by its row: is
 * the APPLIED of `auraId` at `appliedMs` a re-listing of that aura's run
 * under way (no REMOVED of it since the row before)? The interval builder
 * closes a run at its official length and opens another at such a row
 * (`buildAuraIntervals`' anti-artefact split); the readers of "an aura that
 * went up with no press" ask here before calling it one.
 */
export function relistedRunAt(
  unit: Pick<ICombatUnit, "id" | "auraEvents"> &
    Partial<Pick<ICombatUnit, "spellCastEvents">>,
  auraId: string,
  appliedMs: number,
  /** the reading's window end — the round's (`roundEndMs`), as the ledger's
   * hidden-press call: a press logged past it is no press of the round
   * (codex 80-WSL-BWC-1 #8) */
  toMs: number = Infinity,
): boolean {
  const own = (unit.auraEvents ?? []).filter(
    (a) =>
      a.spellId === auraId &&
      a.destUnitId === unit.id &&
      a.srcUnitId === unit.id,
  );
  const kept = new Set(dropAuraRebroadcasts(own));
  const rows = own.filter((a) => kept.has(a));
  const j = rows.findIndex(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      Math.abs(a.logLine.timestamp - appliedMs) <= 1,
  );
  if (j <= 0) return false;
  // the run under way: its last row is no REMOVED
  if (rows[j - 1]!.logLine.event === LogEvent.SPELL_AURA_REMOVED) return false;
  if (
    relistsRunUnderWay(rows, kept, j - 1, j, (id, ms) =>
      hiddenAuraLifeMs(id, unit as never, ms),
    )
  )
    return true;
  // T276: or the unit had no charge to press it with — the run it listed
  // before, never REMOVED, is the one up (Malevolence 1215 3409b19c r1:
  // APPLIED 15.3 s, listed again 38.2 s, REMOVED 67.4 s — past a press's
  // length from either row, so the REMOVED test above cannot tell)
  const at = rows[j]!.logLine.timestamp;
  return chargelessOwnAuraMs(
    { spellCastEvents: [], ...unit },
    auraId,
    -Infinity,
    toMs,
  ).includes(at);
}

/**
 * The instants (ms) of `spellId`'s hidden presses by `unit` in
 * [fromMs, toMs]: an APPLIED of its own aura (same id) from the unit on
 * itself inside a re-stating batch (`RESYNC_BATCH_MIN_APPLIED` rows within
 * `RESYNC_BATCH_SPAN_MS`), the aura
 * not up before it in the window, and no SPELL_CAST_SUCCESS of the spell
 * by the unit within `PRESS_ROW_PAIR_MS`.
 */
export function hiddenPressMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "actionOut">>,
  spellId: string,
  fromMs: number,
  toMs: number = Infinity,
): number[] {
  return hiddenPressReadings(unit, spellId, fromMs, toMs).map((r) => r.pressMs);
}

/**
 * `hiddenPressMs`' presses with both instants: `batchMs`, the batch row
 * that re-stated the unit's own aura, and `pressMs`, the instant the press
 * is dated at — the batch, or earlier when the unit's own copy of the aura
 * on an ally shows the press sooner (`sameCasterCopyCapMs`, T550 / GH #268
 * E4: 04941e19 0:03, a Stampeding Roar re-listed on the druid 3.3 s after
 * the druid's copy went on an ally at 0:00.311). A reader that pairs the
 * press with the aura's own interval (it starts at the batch) reads
 * `batchMs`.
 */
export function hiddenPressReadings(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "actionOut">>,
  spellId: string,
  fromMs: number,
  toMs: number = Infinity,
): { batchMs: number; pressMs: number }[] {
  return batchAuraReadings(unit, spellId, fromMs, toMs)
    .filter((r) => !r.noCharge)
    .map((r) => ({ batchMs: r.ms, pressMs: r.pressMs }));
}

/**
 * The batch rows `hiddenPressMs` would read as a press but for the charge
 * (T276): the unit's logged presses in the cooldown before them had spent
 * every charge. No press was made there; what the row is, its readers say —
 * the run under way listed again (`relistedRunAt`), or an aura another spell
 * put up, which gets the `(no press)` line every such aura gets. (Divine
 * Hymn's Guardian Spirit on the priest is refused before this reading, by
 * `isCastBorneAuraAt` — T336.)
 */
export function chargelessBatchAuraMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "actionOut">>,
  spellId: string,
  fromMs: number,
  toMs: number = Infinity,
): number[] {
  return batchAuraReadings(unit, spellId, fromMs, toMs)
    .filter((r) => r.noCharge)
    .map((r) => r.ms);
}

/**
 * The rows of aura `auraId` on `unit` that `chargelessBatchAuraMs` refuses,
 * the charge decided by the cooldown that owns the aura — the aura's own id
 * and every cast whose own effect it is (`castsOwningEffectAura`: Alter
 * Time is pressed as 342245 and runs as 342246) — each reading kept only
 * for this aura's own rows. The one charge decision for a reader holding an
 * aura id (the interval builder, `relistedRunAt`; codex 80-WSL-BWC-1 #6:
 * under 342246 the charge was never asked and the run split).
 */
export function chargelessOwnAuraMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "actionOut">>,
  auraId: string,
  fromMs: number,
  toMs: number = Infinity,
): number[] {
  const out = new Set<number>();
  for (const id of new Set([auraId, ...castsOwningEffectAura(auraId)]))
    for (const r of batchAuraReadings(unit, id, fromMs, toMs))
      if (r.noCharge && r.auraId === auraId) out.add(r.ms);
  return [...out].sort((a, b) => a - b);
}

/**
 * T550 (GH #268 E4): the earliest instant the unit's own copy of `auraId` on
 * an ally (an APPLIED in its `actionOut`, source the unit, target another
 * unit) shows a hidden press was made, no later than `batchMs` — the batch
 * row that re-stated the unit's own copy. Only a copy inside the aura's life
 * before the batch (`lifeMs`: the press cannot be older than its aura),
 * after the unit's own run before it ended (`notBeforeMs`), and with no
 * logged press of the spell from `PRESS_ROW_PAIR_MS` before it to the batch
 * (a logged press's copy is that press's), and that starts the ally's run of
 * it — an APPLIED re-listing a copy of the unit's already up there (no
 * REMOVED since its earlier APPLIED) is that copy's, not a press's (codex
 * 85-tk-L11-T550-1 #1: 1215 dac75479 r6, Dream Breath logged at 16.071 and
 * on the ally at 16.072, re-listed in the ally's 18.993 batch — the
 * caster's 25.118 batch was dated 18.993) — for no longer than the aura's
 * life (a lost REMOVED; codex 1b #4); and that is no hop of a copy off
 * another unit (`COPY_HOP_MS`; codex 1b #2: a Prayer of Mending bounce
 * dated a spend the log never had). The first such copy in the window
 * decides; a re-listing or a hop before it ends the search (codex 1c).
 * `batchMs` when there is none.
 * 04941e19 0:03: Stampeding Roar 77764 on an ally from the druid at
 * 0:00.311, the druid's own copy listed at 0:03.661, all three removed
 * together at 0:08.317.
 */
export function sameCasterCopyCapMs(
  unit: Pick<ICombatUnit, "id"> &
    Partial<Pick<ICombatUnit, "actionOut" | "auraEvents">>,
  auraId: string,
  batchMs: number,
  opts: {
    lifeMs: number;
    pressMs: readonly number[];
    notBeforeMs?: number;
  },
): number {
  const lo = Math.max(batchMs - opts.lifeMs, opts.notBeforeMs ?? -Infinity);
  const copies = (unit.actionOut ?? [])
    .filter(
      (b) =>
        b.spellId === auraId &&
        b.srcUnitId === unit.id &&
        !!b.destUnitId &&
        b.destUnitId !== unit.id &&
        (b.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          b.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
          b.logLine.event === LogEvent.SPELL_AURA_REMOVED),
    )
    .sort((x, y) => x.logLine.timestamp - y.logLine.timestamp);
  /** an APPLIED or REFRESH on `dest` inside the aura's life before `b`
   * with no REMOVED there since (codex 1c #4: a refresh keeps it up) */
  const relisting = (b: (typeof copies)[number]): boolean => {
    let upAt: number | undefined;
    for (const c of copies) {
      if (c === b)
        return upAt !== undefined && b.logLine.timestamp - upAt <= opts.lifeMs;
      if (c.destUnitId !== b.destUnitId) continue;
      upAt =
        c.logLine.event === LogEvent.SPELL_AURA_REMOVED
          ? undefined
          : c.logLine.timestamp;
    }
    return false;
  };
  // a copy of the caster's coming off any unit, the caster's own included
  const offAt = [
    ...copies.filter((c) => c.logLine.event === LogEvent.SPELL_AURA_REMOVED),
    ...(unit.auraEvents ?? []).filter(
      (a) =>
        a.spellId === auraId &&
        a.srcUnitId === unit.id &&
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED,
    ),
  ].map((c) => ({ ms: c.logLine.timestamp, dest: c.destUnitId }));
  const hop = (b: (typeof copies)[number]): boolean =>
    offAt.some(
      (o) =>
        o.dest !== b.destUnitId &&
        o.ms <= b.logLine.timestamp &&
        b.logLine.timestamp - o.ms <= COPY_HOP_MS,
    );
  // the first copy in the window decides: a logged press's copy is passed
  // over, but a re-listing or a hop means the copies are a running one's
  // moving about, and no later copy of it dates a press either (codex
  // 85-tk-L11-T550-1c #1 / #2: past a rejected bounce the cap took the
  // next landing — 605 ec96f167 r4 Prayer of Mending 113.715, whose spend
  // merged away the logged 114.846 — or a Rapid Diffusion copy, 1215
  // 06865b18 r1 Renewing Mist 136.575 off an Enveloping Mist)
  for (const b of copies) {
    if (b.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
    const t = b.logLine.timestamp;
    if (t < lo || t >= batchMs) continue;
    if (relisting(b) || hop(b)) return batchMs;
    if (opts.pressMs.some((p) => p >= t - PRESS_ROW_PAIR_MS && p <= batchMs))
      continue;
    return t;
  }
  return batchMs;
}

/** How long after one of a unit's copies of an aura comes off a unit a copy
 * of it going up on another still reads as that copy moving on (T673): the
 * longest such hop of the three Prayer of Mending repros is 1.458 s (1215
 * e9306c04 r1, off Synnabar 9.023, on Kmwizz 10.481). A copy that goes up
 * 7.7 s after the last one ended is a new one (codex 85-tk-L22-T673-1 #2,
 * 605 30846f8e r4 Soothing Mist 134.389 → 142.143). */
export const COPY_MOVE_MS = 2000;

/**
 * T673 (codex research candres-1 C3): were the unit's own copies of
 * `auraId` moving between units since its last logged press of the spell,
 * that press inside the aura's life before `batchMs` — a copy of the unit's
 * came off one unit and, within `COPY_MOVE_MS`, one went up on another, in
 * log order (Prayer of Mending's bounce)? Then a resync batch that lists the
 * unit's own copy is that logged press's copy landing on its caster, which
 * no new press is needed to explain: the log shows the unit holding the
 * aura, not spending the button. 605 ec96f167 r3: off Isperia at 112.961,
 * the priest's batch at 113.715 read as an unseen 33076 spend that merged
 * away the logged 114.846; 605 0eb2ad2a r1 (55.085 / 56.153) and 1215
 * e9306c04 r1 (13.312 / 14.512) the same, the last hop unseen.
 * Only after a logged press: a unit with no logged press keeps its batch as
 * the press (codex 85-tk-L22-T673-1 #1, 1215 e9306c04 r0 — without it the
 * ledger fell back to reading every bounce as a spend). A press's copies
 * that only go up together (Stampeding Roar, T550's 04941e19) never move.
 */
export function movingCopyBefore(
  unit: Pick<ICombatUnit, "id"> &
    Partial<Pick<ICombatUnit, "actionOut" | "auraEvents">>,
  auraId: string,
  batchMs: number,
  lifeMs: number,
  /** the unit's logged presses of the spell (ms) */
  pressMs: readonly number[],
): boolean {
  const press = pressMs
    .filter((p) => p < batchMs && p >= batchMs - lifeMs)
    .reduce((a, b) => Math.max(a, b), -Infinity);
  if (!Number.isFinite(press)) return false;
  // both streams in log order: the line index breaks a same-ms tie (codex
  // -1 #4: a self REMOVED logged before an ally APPLIED in one ms)
  const rows = [
    ...(unit.actionOut ?? []).filter(
      (b) =>
        b.spellId === auraId &&
        b.srcUnitId === unit.id &&
        !!b.destUnitId &&
        b.destUnitId !== unit.id,
    ),
    ...(unit.auraEvents ?? []).filter(
      (a) =>
        a.spellId === auraId &&
        a.srcUnitId === unit.id &&
        a.destUnitId === unit.id,
    ),
  ]
    .filter((r) => r.logLine.timestamp >= press && r.logLine.timestamp < batchMs)
    .sort(
      (x, y) =>
        x.logLine.timestamp - y.logLine.timestamp ||
        (x.logLine.lineIndex ?? 0) - (y.logLine.lineIndex ?? 0),
    );
  // every copy that came off a unit, kept as long as a move could follow it
  // (codex -1 #3: a later removal off the landing unit hid the earlier one)
  const offs: Array<{ ms: number; dest: string }> = [];
  for (const r of rows) {
    const ev = r.logLine.event;
    const t = r.logLine.timestamp;
    if (ev === LogEvent.SPELL_AURA_REMOVED) {
      offs.push({ ms: t, dest: r.destUnitId });
      continue;
    }
    if (
      ev === LogEvent.SPELL_AURA_APPLIED &&
      offs.some((o) => o.dest !== r.destUnitId && t - o.ms <= COPY_MOVE_MS)
    )
      return true;
  }
  return false;
}

function batchAuraReadings(
  unit: ReforestationUnit & Partial<Pick<ICombatUnit, "actionOut">>,
  spellId: string,
  fromMs: number,
  toMs: number,
): { ms: number; pressMs: number; noCharge: boolean; auraId: string }[] {
  const rows = (unit.auraEvents ?? []).filter(
    (a) => a.logLine.timestamp >= fromMs && a.logLine.timestamp <= toMs,
  );
  // the press's own aura: its id, or its own same-named effect aura (Alter
  // Time is pressed as 342245 and runs as 342246 — corpusFactScan
  // hiddenPressUnused, 149-6 0:20)
  const auraIds = new Set([
    spellId,
    ...ownEffectAurasOfCast(spellId).filter((a) =>
      effectAuraViaName(spellId, a),
    ),
    ...(PRESS_PROOF_AURA_IDS.get(spellId) ?? []),
  ]);
  const own = rows.filter(
    (a) =>
      !!a.spellId &&
      (auraIds.has(a.spellId) || isPressVariantOf(a.spellId, spellId)) &&
      a.destUnitId === unit.id &&
      a.srcUnitId === unit.id,
  );
  if (own.length === 0) return [];
  // an aura nothing presses is no lost press (`canBeHiddenPress`, T483)
  if (!canBeHiddenPress(spellId)) return [];
  const pressMs = (unit.spellCastEvents ?? [])
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!e.spellId &&
        (e.spellId === spellId || isPressVariantOf(e.spellId, spellId)),
    )
    .map((e) => e.logLine.timestamp);
  // an application the batch then re-states (a second APPLIED of it inside
  // the batch's span, no REMOVED between) was made while the unit was still
  // seen — a copy another logged press put up, not a press lost while unseen
  // (71-5 0:35: Exhilaration's Smoke Screen Survival of the Fittest at
  // .200, re-stated with Dampening at .201). A press of another spell in the
  // batch's ms is no such sign: a stealth opener re-lists the unit in the
  // ms of its first cast (51-4 0:08 Trueshot beside Moonlight Chakram,
  // 170-1 0:10 Incarnation beside Rake, 117-4 0:11 Shadow Blades beside
  // Shadow Dance)
  // — the SAME aura id: a press's two same-named auras listed together
  // (Incarnation: Avatar of Ashamane 252071 beside 102543 — b38, 50 feral
  // re-listings lost their press) are not a re-statement
  const restated = (i: number) => {
    const ms = own[i]!.logLine.timestamp;
    for (let j = i + 1; j < own.length; j++) {
      const b = own[j]!;
      if (b.logLine.timestamp - ms > RESYNC_BATCH_SPAN_MS) return false;
      if (b.spellId !== own[i]!.spellId) continue;
      if (b.logLine.event === LogEvent.SPELL_AURA_REMOVED) return false;
      if (b.logLine.event === LogEvent.SPELL_AURA_APPLIED) return true;
    }
    return false;
  };
  const heraldProc = (id: string, ms: number) =>
    AVENGING_WRATH_AURA_IDS.has(id) &&
    rows.some(
      (b) =>
        !!b.spellId &&
        HERALD_PROC_BUNDLE_IDS.has(b.spellId) &&
        b.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        b.destUnitId === unit.id &&
        Math.abs(b.logLine.timestamp - ms) <= RESYNC_BATCH_SPAN_MS,
    );
  const summonBorne = (id: string, ms: number) =>
    (unit.actionOut ?? []).some(
      (b) =>
        b.logLine.event === LogEvent.SPELL_SUMMON &&
        b.srcUnitId === unit.id &&
        !!b.spellId &&
        (SUMMON_BORNE_AURA_IDS.get(b.spellId) ?? []).includes(id) &&
        Math.abs(b.logLine.timestamp - ms) <= RESYNC_BATCH_SPAN_MS,
    );
  const out: {
    ms: number;
    pressMs: number;
    noCharge: boolean;
    auraId: string;
  }[] = [];
  // up until its REMOVED — or, when the log lost the REMOVED, until the
  // aura's official length (+ 1 s) after its last (re)application (codex
  // 21-R12-a #3: an Evasion APPLIED at 10 s with no REMOVED kept `up` true
  // for the round and hid a fresh unseen press at 140 s)
  // Per aura id: a press's same-named auras end on their own (fact7 D34 /
  // D41: Prowl removes Incarnation's 252071 while its 102543 runs on, and the
  // batch that re-states the druid re-lists 102543 — one clock for both read
  // that as a third press). The press is up while any of them is.
  const upUntilMs = new Map<string, number>();
  const anyUpAt = (ms: number) =>
    [...upUntilMs.values()].some((until) => ms <= until);
  // a same-ms REMOVED → APPLIED re-broadcast is the aura staying up, not a
  // new application (codex 62-POSTHOC-13f #1: a second Evasion "press")
  const kept = new Set(dropAuraRebroadcasts(own));
  const lifeMs = (id: string, ms: number) => hiddenAuraLifeMs(id, unit, ms);
  // up to its own REMOVED when the log has one (before another APPLIED of
  // it) — even past the official length (an extended Voidform); the
  // length caps only a run whose REMOVED was lost
  // An APPLIED with no REMOVED before it whose own REMOVED comes sooner than a
  // press would have run is a re-listing of the run under way, which a talent
  // had taken past the official length (d510865c r5: Arcane Surge APPLIED
  // 122.2 s, re-listed 139.2 s, REMOVED 139.6 s; 15 facts on the 605 capture,
  // Combustion, Recklessness, Malevolence, each 11–22 s after its press).
  // Past RELISTED_RUN_MAX_LIVES of the run's last row it is a new press first
  // seen late, whatever its own REMOVED says (codex 04-1).
  const relisting = (i: number, j: number): boolean =>
    relistsRunUnderWay(own, kept, i, j, lifeMs);
  const untilOf = (i: number, ms: number): number => {
    const id = own[i]!.spellId;
    for (let j = i + 1; j < own.length; j++) {
      const b = own[j]!;
      if (b.spellId !== id || !kept.has(b)) continue;
      if (b.logLine.event === LogEvent.SPELL_AURA_REMOVED) return Infinity;
      if (b.logLine.event === LogEvent.SPELL_AURA_APPLIED && !relisting(i, j))
        break;
    }
    return ms + lifeMs(id!, ms);
  };
  // a form cooldown's buff still up from an earlier press makes the form
  // aura's re-listing a shift back, not a press (`isFormReshiftCast`'s
  // reading, for a cast the log lost): wide 36-22 2:20, a Tree of Life buff
  // 117679 pressed at 2:03 and re-listed with the form at 2:20 read as a
  // third press 17 s into its own 30 s buff. Up to its REMOVED, or its
  // official length when the log lost that.
  const formBuffId = FORM_COOLDOWN_BUFF_BY_CAST_ID[spellId];
  const formBuffUpBefore = (ms: number): boolean => {
    if (formBuffId === undefined) return false;
    let upUntil = -Infinity;
    for (const b of unit.auraEvents ?? []) {
      const at = b.logLine.timestamp;
      if (at >= ms - RESYNC_BATCH_SPAN_MS) break;
      if (b.spellId !== formBuffId || b.destUnitId !== unit.id) continue;
      const ev = b.logLine.event;
      if (ev === LogEvent.SPELL_AURA_REMOVED) upUntil = -Infinity;
      else if (
        ev === LogEvent.SPELL_AURA_APPLIED ||
        ev === LogEvent.SPELL_AURA_REFRESH
      )
        upUntil = at + hiddenAuraLifeMs(formBuffId, unit, at);
    }
    return ms <= upUntil;
  };
  // T276: no press without a charge. The batch is the latest the press can
  // have been made; when the unit's logged presses in the cooldown before it
  // already spent every charge, none was back at the batch nor at any instant
  // since the last of them — the aura is the run under way listed again (a
  // proc or a talent took it past its length: Malevolence up 52 s, 1215
  // 3409b19c r1, re-listed 22.9 s after its press on a 60 s cooldown and
  // read `cast 2 of 3 [pressed while unseen]`) or another spell's copy
  // (Divine Hymn's Guardian Spirit on the priest 2.4 s after the press on an
  // ally, 605 e7444643 r5). The unit's own cooldown and charges, talents
  // applied (`unitCooldownOf`); a reset or reduction an event grants is not
  // read here. 605 + 1215: 45 hidden presses that are not their spell's
  // first, 4 without a charge by this count — the 4 the ledger's own model
  // has impossible after a logged press (scan5/t276).
  // A cooldown the ledger can bring back before that number (an event
  // reduction, a conditional buff, a corpus floor —
  // `cooldownMayReturnEarlyFor`) is not judged here: the count is no proof
  // (43f2b54c r3: a Bladestorm pressed under Mass Invisibility 56.8 s after
  // the press before, its cooldown 90 s here and 55 s on that press).
  const ownCd = unitCooldownOf(unit as ICombatUnit, spellId);
  let mayReturnEarly: boolean | undefined;
  /** the earliest the press of the batch row `i` can have been: the aura's
   * life before its REMOVED (an aura cannot outlive its length); with no
   * REMOVED of it logged, unknown — and a REMOVED past the button's next
   * logged press may be that press's own (its APPLIED lost; codex
   * 85-tk-L2-T276-1b #2) — a press on the unit itself or with no target:
   * one made on an ally puts nothing on the unit to remove (-1c #1) */
  const selfPressMs = (unit.spellCastEvents ?? [])
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!e.spellId &&
        (e.spellId === spellId || isPressVariantOf(e.spellId, spellId)) &&
        (!e.destUnitId ||
          e.destUnitId === unit.id ||
          e.destUnitId === "0000000000000000"),
    )
    .map((e) => e.logLine.timestamp);
  const earliestPressMs = (i: number): number | undefined => {
    const id = own[i]!.spellId!;
    const at = own[i]!.logLine.timestamp;
    for (let j = i + 1; j < own.length; j++) {
      const b = own[j]!;
      if (b.spellId !== id || !kept.has(b)) continue;
      return b.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        !selfPressMs.some(
          (p) => p > at + PRESS_ROW_PAIR_MS && p <= b.logLine.timestamp,
        )
        ? Math.min(
            own[i]!.logLine.timestamp,
            b.logLine.timestamp - lifeMs(id, own[i]!.logLine.timestamp),
          )
        : undefined;
    }
    return undefined;
  };
  const noChargeAt = (i: number, ms: number): boolean => {
    if (!ownCd || !(ownCd.cooldownSeconds > 0)) return false;
    const cdMs = ownCd.cooldownSeconds * 1000;
    const charges = Math.max(1, ownCd.charges);
    // …nor one a logged press after it could not follow: pressed at the
    // earliest instant the aura's own end allows, it would still leave the
    // unit's next logged presses without a charge (605 a431153b r2:
    // Guardian Spirit up on the priest in Divine Hymn's instant at 98.5 s
    // and gone with the channel 1.2 s later, the button pressed on an ally
    // 8.5 s after that — codex 85-tk-L2-T276-1 #7). The batch is only the
    // LATEST the press can have been (605 ba1c3609 r1: Shadow Blades listed
    // at 7.9 s, up its 16 s, pressed again 89.97 s after the batch on a
    // 90 s cooldown — a press made a moment before the batch).
    const earliest = earliestPressMs(i);
    if (
      pressMs.filter((p) => p > ms - cdMs && p < ms - PRESS_ROW_PAIR_MS)
        .length < charges &&
      (earliest === undefined ||
        // (the presses of this reading's own window: a cast kept past
        // `toMs`, the round's end, is no press of the round — -1b #3)
        pressMs.filter(
          (p) => p > ms + PRESS_ROW_PAIR_MS && p < earliest + cdMs && p <= toMs,
        ).length < charges)
    )
      return false;
    mayReturnEarly ??= cooldownMayReturnEarlyFor(unit as ICombatUnit, spellId);
    return !mayReturnEarly;
  };
  // The count alone refuses no press: the static number is wrong where a
  // source the model lacks brings the button back (605 capture: 165 of 258
  // gaps between a unit's logged Blur presses in a round are under 58 s of
  // its 60). It refuses one where the log shows what the aura is instead —
  // the run a press began, never REMOVED since (Malevolence), or a press of
  // another spell in the batch row's own instant, its carrier (Divine Hymn's
  // Guardian Spirit).
  const runUnderWayAt = (i: number): boolean => {
    for (let k = i - 1; k >= 0; k--) {
      const b = own[k]!;
      if (b.spellId !== own[i]!.spellId || !kept.has(b)) continue;
      return b.logLine.event !== LogEvent.SPELL_AURA_REMOVED;
    }
    return false;
  };
  const otherPressAt = (ms: number): boolean =>
    (unit.spellCastEvents ?? []).some(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!e.spellId &&
        e.spellId !== spellId &&
        !isPressVariantOf(e.spellId, spellId) &&
        Math.abs(e.logLine.timestamp - ms) <= CARRIER_PRESS_PAIR_MS,
    );
  // T673 (codex research candres-1 C3): a batch re-listing the unit's own
  // copy of an aura whose copies move between units is that copy landing
  // back on its caster, not a press (`movingCopyBefore`)
  const movingCopy = (id: string, ms: number): boolean =>
    movingCopyBefore(unit, id, ms, lifeMs(id, ms), pressMs);
  // the end of the aura's run on the unit before `ms`: a copy on an ally
  // before it belongs to that run's press, not this one
  const lastRemovedBefore = (id: string, ms: number): number => {
    let at = -Infinity;
    for (const b of own)
      if (
        b.spellId === id &&
        b.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        b.logLine.timestamp < ms
      )
        at = b.logLine.timestamp;
    return at;
  };
  for (const [i, a] of own.entries()) {
    if (!kept.has(a)) continue;
    const ms = a.logLine.timestamp;
    const up = anyUpAt(ms);
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED)
      upUntilMs.delete(a.spellId!);
    else if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      if (
        !up &&
        isResyncBatchAt({ id: unit.id, auraEvents: rows }, ms) &&
        !pressMs.some((p) => Math.abs(p - ms) <= PRESS_ROW_PAIR_MS) &&
        !restated(i) &&
        !heraldProc(a.spellId!, ms) &&
        !isGiftQueenMarker(unit, a, toMs) &&
        // a low-HP proc's own activation, its marker beside it (Well-Honed
        // Instincts' Frenzied Regeneration, T134): no press made unseen —
        // the proc spends no charge
        !isProcOwnActivationAt(unit, spellId, ms) &&
        !isReforestationWithoutRemovalAt(unit, a.spellId!, ms, fromMs, toMs) &&
        !summonBorne(a.spellId!, ms) &&
        !isCastBorneAuraAt(unit, a.spellId!, ms) &&
        !formBuffUpBefore(ms) &&
        !movingCopy(a.spellId!, ms) &&
        // an aura that on this log's date stands for no press (Doom Winds
        // from 12.1.5, `auraStandsForPressAt`) proves no press lost while
        // unseen either: the round reads it `(no press)` (fact11 D44)
        auraStandsForPressAt(spellId, logInstantOf(unit, ms))
      )
        out.push({
          ms,
          pressMs: sameCasterCopyCapMs(unit, a.spellId!, ms, {
            lifeMs: lifeMs(a.spellId!, ms),
            pressMs,
            notBeforeMs: lastRemovedBefore(a.spellId!, ms),
          }),
          noCharge: noChargeAt(i, ms) && (runUnderWayAt(i) || otherPressAt(ms)),
          auraId: a.spellId!,
        });
      upUntilMs.set(a.spellId!, untilOf(i, ms));
    } else upUntilMs.set(a.spellId!, untilOf(i, ms)); // a REFRESH / dose row: it is up
  }
  return out;
}

/** A press as the cast-reading families hold it — the logged
 * SPELL_CAST_SUCCESS rows plus the hidden presses (`hiddenPressMs`) of the
 * spells `keep` admits, marked `unseenPress`, in time order. */
export interface IPressRow {
  spellId: string;
  spellName: string;
  logLine: { event: string; timestamp: number };
  unseenPress?: true;
}

export function pressRowsWithHidden(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents">,
  keep: (spellId: string) => boolean,
  fromMs: number,
  /** the hidden-press reading's window end — the round's (`roundEndMs`), as
   * the ledger's own call (pipeline T423, GH #242). The logged cast rows are
   * handed over whole: each caller cuts them at its own end. */
  toMs: number = Infinity,
): IPressRow[] {
  const ids = hiddenPressCandidates(unit, keep);
  return [
    ...(unit.spellCastEvents ?? []).map((c) => ({
      spellId: c.spellId ?? "",
      spellName: c.spellName ?? "",
      logLine: c.logLine,
    })),
    ...[...ids].flatMap((id) =>
      hiddenPressMs(unit, id, fromMs, toMs).map((ms) => ({
        spellId: id,
        spellName: "",
        logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
        unseenPress: true as const,
      })),
    ),
  ].sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
}

/** The presses `keep` admits whose aura the unit carries — by the aura's own
 * id, or the cast whose own effect it is (`castsOwningEffectAura`: Alter
 * Time 342245 for its 342246). The ids `hiddenPressMs` is asked about. */
export function hiddenPressCandidates(
  unit: Pick<ICombatUnit, "auraEvents">,
  keep: (spellId: string) => boolean,
): Set<string> {
  const out = new Set<string>();
  for (const a of unit.auraEvents ?? []) {
    if (!a.spellId) continue;
    for (const id of [
      a.spellId,
      ...castsOwningEffectAura(a.spellId),
      ...pressesProvenBy(a.spellId),
    ])
      if (keep(id)) out.add(id);
  }
  return out;
}
