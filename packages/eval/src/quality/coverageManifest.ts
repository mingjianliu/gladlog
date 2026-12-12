/**
 * coverageManifest.ts
 *
 * Ground-truth coverage manifest for a parsed combat, computed ONLY from raw
 * parser event arrays, static spell tables (spellTags), and the signed
 * round boundaries. It must never call the prompt-building utilities (buildMatchContext,
 * reconstructEnemyCDTimeline, …): the manifest exists to check the prompt
 * builder's output from the outside, and sharing code with the builder would
 * make the check circular — a builder bug that drops events would silently
 * drop them from the manifest too.
 *
 * Consumed by promptQualityCheck.ts (deterministic sufficiency check) and
 * written per-match by buildHealerPromptCorpus.ts as manifests/NNN.json.
 */

import {
  ADAPTATION_TRIGGER_AURA_ID,
  ccSpellIds,
  endRowLine,
  getEnglishSpellName,
  MOVEMENT_ROOT_BREAK_DISPEL_IDS,
  pvpTrinketUses,
  roundOver,
  SOLO_SHUFFLE_BRACKET,
  specToString,
  trinketSpellIds,
} from "@gladlog/analysis";
import { disarmSpellIds } from "@gladlog/analysis/src/data/spellTags";
import type { IArenaMatch, IShuffleRound } from "@gladlog/parser-compat";
import {
  CombatUnitReaction,
  CombatUnitType,
  ICombatUnit,
} from "@gladlog/parser-compat";

export type ParsedCombat = IArenaMatch | IShuffleRound;

export interface ManifestEvent {
  /** Seconds relative to combat start, rounded to 1 decimal. */
  tRelSec: number;
  srcUnitName: string;
  destUnitName: string;
  spellId: string | null;
  /** Spell name as logged — localized to the log's client language (may be Chinese, German, …). */
  spellName: string | null;
  /** Canonical English name derived from the spellId; what EN-rendered prompts print. */
  spellNameEn: string | null;
}

export interface ManifestDeath {
  tRelSec: number;
  /** Exact ordering at a round cutoff. Absent in older manifests. */
  tRelMs?: number;
  lineIndex?: number;
  unitName: string;
  reaction: "friendly" | "hostile";
}

export interface ManifestDisarmTiming {
  unitName: string;
  trinketMs: number[];
  auraRows: Array<{
    spellId: string;
    spellName: string;
    sourceId: string;
    tRelMs: number;
    event: string;
  }>;
}

export interface CoverageManifest {
  matchId: string;
  durationSec: number;
  players: { name: string; spec: string; reaction: "friendly" | "hostile" }[];
  /** UNIT_DIED records for player units (excludes feign-style conscious deaths). */
  deaths: ManifestDeath[];
  /** Earlier analyzed end for death coverage, derived from raw events. */
  deathCoverageEnd?: { tRelMs: number; lineIndex?: number };
  /** Exact logged anchors used to disambiguate whole-second disarm checks. */
  disarmTiming?: ManifestDisarmTiming[];
  /** SPELL_AURA_APPLIED of CC-typed spells (spellTags ccSpellIds) landing on player units. */
  ccApplied: ManifestEvent[];
  /** SPELL_INTERRUPT events between player units. */
  interrupts: ManifestEvent[];
  /** SPELL_DISPEL events between player units. */
  dispels: ManifestEvent[];
  /** PvP-trinket uses: Medallion casts (spellTags trinketSpellIds) and
   * Adaptation triggers (its self-aura APPLIED — Adaptation logs no cast). */
  trinketCasts: ManifestEvent[];
  counts: {
    deaths: number;
    friendlyDeaths: number;
    ccApplied: number;
    interrupts: number;
    dispels: number;
    trinketCasts: number;
  };
}

const TRINKET_SPELL_ID_SET = new Set<string>(trinketSpellIds);
const DISARM_TIMING_EVENTS = new Set([
  "SPELL_AURA_APPLIED",
  "SPELL_AURA_REFRESH",
  "SPELL_AURA_REMOVED",
]);

function playerUnits(combat: ParsedCombat): ICombatUnit[] {
  return (Object.values(combat.units) as ICombatUnit[]).filter(
    (u) =>
      u.type === CombatUnitType.Player &&
      (u.reaction === CombatUnitReaction.Friendly ||
        u.reaction === CombatUnitReaction.Hostile),
  );
}

function reactionLabel(u: ICombatUnit): "friendly" | "hostile" {
  return u.reaction === CombatUnitReaction.Friendly ? "friendly" : "hostile";
}

export function buildCoverageManifest(
  combat: ParsedCombat,
  matchId: string,
): CoverageManifest {
  const startTime = combat.startTime;
  const rel = (timestamp: number) =>
    Math.round(((timestamp - startTime) / 1000) * 10) / 10;
  const players = playerUnits(combat);
  const playerNames = new Set(players.map((p) => p.name));
  const over = roundOver(combat);
  // Solo Shuffle death lines follow the logged end (B103). A leave still
  // truncates them, as does the signed R125/R131 end in other brackets.
  const deathCoverageEnd =
    over && over.atMs < combat.endTime &&
    !(over.why === "death" && combat.startInfo?.bracket === SOLO_SHUFFLE_BRACKET)
      ? { tRelMs: over.atMs - startTime, lineIndex: endRowLine(combat, over) }
      : undefined;

  const deaths: ManifestDeath[] = [];
  const ccApplied: ManifestEvent[] = [];
  const interrupts: ManifestEvent[] = [];
  const dispels: ManifestEvent[] = [];
  const trinketCasts: ManifestEvent[] = [];
  const disarmTiming: ManifestDisarmTiming[] = [];

  // T5 denominator hygiene: passive root-breaks from movement/form shifts
  // (druid forms, Disengage/Posthaste, Phantasm, …) also emit SPELL_DISPEL in
  // the log, but they are not a "dispel decision" and must not enter the
  // coverage denominator. The id list (MOVEMENT_ROOT_BREAK_DISPEL_IDS) lives
  // in analysis's utils/dispelKind.ts since 2026-08-21 and is imported here —
  // it is a static data table, the same class as ccSpellIds/trinketSpellIds
  // above, not prompt-builder logic, so sharing it keeps the manifest an
  // outside check. Completeness is pinned by scripts/dispelKindScan.ts.

  // De-dup: the same action can appear on both src's actionOut and dest's actionIn.
  const seen = new Set<string>();
  const pushUnique = (
    list: ManifestEvent[],
    a: {
      timestamp: number;
      srcUnitName: string;
      destUnitName: string;
      spellId: string | null;
      spellName: string | null;
    },
  ) => {
    const key = `${a.timestamp}|${a.srcUnitName}|${a.destUnitName}|${a.spellId}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({
      tRelSec: rel(a.timestamp),
      srcUnitName: a.srcUnitName,
      destUnitName: a.destUnitName,
      spellId: a.spellId,
      spellName: a.spellName,
      spellNameEn: a.spellId ? getEnglishSpellName(a.spellId) || null : null,
    });
  };

  for (const unit of players) {
    const auraRows = unit.auraEvents
      .filter(
        (a) => disarmSpellIds.has(a.spellId) && a.destUnitId === unit.id
          && DISARM_TIMING_EVENTS.has(a.logLine.event),
      )
      .map((a) => ({
        spellId: a.spellId,
        spellName: getEnglishSpellName(a.spellId, a.spellName),
        sourceId: a.srcUnitId,
        tRelMs: a.logLine.timestamp - startTime,
        event: a.logLine.event,
      }));
    if (auraRows.length > 0) {
      const trinketMs = pvpTrinketUses(unit).map((p) => p.atMs - startTime);
      if (trinketMs.length > 0)
        disarmTiming.push({ unitName: unit.name, trinketMs, auraRows });
    }
    for (const record of unit.deathRecords) {
      deaths.push({
        tRelSec: rel(record.timestamp),
        tRelMs: record.timestamp - startTime,
        lineIndex: record.lineIndex,
        unitName: unit.name,
        reaction: reactionLabel(unit),
      });
    }

    for (const aura of unit.auraEvents) {
      if (aura.logLine.event !== "SPELL_AURA_APPLIED") continue;
      if (!aura.spellId || !ccSpellIds.has(aura.spellId)) continue;
      if (!playerNames.has(aura.destUnitName)) continue;
      pushUnique(ccApplied, aura);
    }

    for (const action of [...unit.actionOut, ...unit.actionIn]) {
      const event = action.logLine.event;
      if (event === "SPELL_INTERRUPT") {
        pushUnique(interrupts, action);
      } else if (event === "SPELL_DISPEL") {
        if (
          action.spellId &&
          MOVEMENT_ROOT_BREAK_DISPEL_IDS.has(action.spellId)
        )
          continue;
        pushUnique(dispels, action);
      }
    }

    for (const cast of unit.spellCastEvents) {
      if (cast.logLine.event !== "SPELL_CAST_SUCCESS") continue;
      if (!cast.spellId || !TRINKET_SPELL_ID_SET.has(cast.spellId)) continue;
      pushUnique(trinketCasts, cast);
    }
    // Adaptation logs no cast — its use is the self-aura 283167 APPLIED on
    // the holder (codex 62-POSTHOC-13g #3: 0a84aa96 r dc067a1e, Medallion
    // 15.8 s + Adaptation 57.8 s counted one use, so an omitted Adaptation
    // annotation passed). A static id, not the analysis reader: the manifest
    // stays outside the builder.
    for (const aura of unit.auraEvents) {
      if (aura.logLine.event !== "SPELL_AURA_APPLIED") continue;
      if (aura.spellId !== ADAPTATION_TRIGGER_AURA_ID) continue;
      if (aura.destUnitName !== unit.name) continue;
      pushUnique(trinketCasts, aura);
    }
  }

  const byTime = <T extends { tRelSec: number }>(list: T[]) =>
    list.sort((a, b) => a.tRelSec - b.tRelSec);

  return {
    matchId,
    durationSec: Math.round((combat.endTime - combat.startTime) / 1000),
    players: players.map((p) => ({
      name: p.name,
      spec: specToString(p.spec),
      reaction: reactionLabel(p),
    })),
    deaths: byTime(deaths),
    ...(deathCoverageEnd ? { deathCoverageEnd } : {}),
    ...(disarmTiming.length > 0 ? { disarmTiming } : {}),
    ccApplied: byTime(ccApplied),
    interrupts: byTime(interrupts),
    dispels: byTime(dispels),
    trinketCasts: byTime(trinketCasts),
    counts: {
      deaths: deaths.length,
      friendlyDeaths: deaths.filter((d) => d.reaction === "friendly").length,
      ccApplied: ccApplied.length,
      interrupts: interrupts.length,
      dispels: dispels.length,
      trinketCasts: trinketCasts.length,
    },
  };
}
