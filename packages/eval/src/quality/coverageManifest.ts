/**
 * coverageManifest.ts
 *
 * Ground-truth coverage manifest for a parsed combat, computed ONLY from raw
 * parser event arrays plus static spell tables (spellTags). It must never call
 * the prompt-building/analysis utilities (buildMatchContext,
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
  getEnglishSpellName,
  MOVEMENT_ROOT_BREAK_DISPEL_IDS,
  specToString,
  trinketSpellIds,
} from "@gladlog/analysis";
import {
  ALLY_REACH_GRANTED_BY_TALENT,
  ALLY_REACH_REQUIRES_PVP_TALENT,
  cooldownTalentAllyReach,
  playerTalentIdSets,
} from "@gladlog/analysis/src/utils/cooldowns";
import type { IArenaMatch, IShuffleRound } from "@gladlog/parser-compat";
import {
  CombatUnitReaction,
  CombatUnitType,
  ICombatUnit,
} from "@gladlog/parser-compat";

import type { DemonFormRefusal } from "./demonFormRefusals";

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
  unitName: string;
  reaction: "friendly" | "hostile";
}

export interface CoverageManifest {
  matchId: string;
  durationSec: number;
  players: {
    name: string;
    spec: string;
    reaction: "friendly" | "hostile";
    /** Known talent reach decisions only. Null keeps ordinary targeting. */
    allyReachBySpell?: Record<string, boolean | null>;
  }[];
  /** UNIT_DIED records for player units (excludes feign-style conscious deaths). */
  deaths: ManifestDeath[];
  /** SPELL_AURA_APPLIED of CC-typed spells (spellTags ccSpellIds) landing on player units. */
  ccApplied: ManifestEvent[];
  /** SPELL_INTERRUPT events between player units. */
  interrupts: ManifestEvent[];
  /** SPELL_DISPEL events between player units. */
  dispels: ManifestEvent[];
  /** PvP-trinket uses: Medallion casts (spellTags trinketSpellIds) and
   * Adaptation triggers (its self-aura APPLIED — Adaptation logs no cast). */
  trinketCasts: ManifestEvent[];
  /** Set by `buildPromptCoverage`; absent = not read, and not checked. */
  demonFormRefusals?: DemonFormRefusal[];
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
const TALENT_REACH_SPELL_IDS = new Set([
  ...Object.keys(ALLY_REACH_GRANTED_BY_TALENT),
  ...Object.keys(ALLY_REACH_REQUIRES_PVP_TALENT),
]);

export function allyReachBySpell(unit: ICombatUnit): Record<string, boolean | null> {
  const talents = playerTalentIdSets(unit);
  const known: Record<string, boolean | null> = {};
  for (const spellId of TALENT_REACH_SPELL_IDS) {
    const reach = cooldownTalentAllyReach(
      spellId,
      talents,
      Array.isArray(unit.info?.pvpTalents),
    );
    if (reach !== undefined) known[spellId] = reach;
  }
  return known;
}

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
  // The caller supplies the exact prompt boundary, never rounded seconds.
  // Without one this remains the manifest for the entire original log.
  cut?: { atMs: number; lineIndex?: number },
): CoverageManifest {
  const inScope = (row: { timestamp: number; lineIndex?: number }) =>
    !cut || row.timestamp < cut.atMs ||
    (row.timestamp === cut.atMs &&
      (row.lineIndex === undefined || cut.lineIndex === undefined ||
       row.lineIndex <= cut.lineIndex));
  const startTime = combat.startTime;
  const rel = (timestamp: number) =>
    Math.round(((timestamp - startTime) / 1000) * 10) / 10;
  const players = playerUnits(combat);
  const playerNames = new Set(players.map((p) => p.name));

  const deaths: ManifestDeath[] = [];
  const ccApplied: ManifestEvent[] = [];
  const interrupts: ManifestEvent[] = [];
  const dispels: ManifestEvent[] = [];
  const trinketCasts: ManifestEvent[] = [];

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
    for (const record of unit.deathRecords) {
      if (!inScope(record)) continue;
      deaths.push({
        tRelSec: rel(record.timestamp),
        unitName: unit.name,
        reaction: reactionLabel(unit),
      });
    }

    for (const aura of unit.auraEvents) {
      if (!inScope(aura.logLine)) continue;
      if (aura.logLine.event !== "SPELL_AURA_APPLIED") continue;
      if (!aura.spellId || !ccSpellIds.has(aura.spellId)) continue;
      if (!playerNames.has(aura.destUnitName)) continue;
      pushUnique(ccApplied, aura);
    }

    for (const action of [...unit.actionOut, ...unit.actionIn]) {
      if (!inScope(action.logLine)) continue;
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
      if (!inScope(cast.logLine)) continue;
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
      if (!inScope(aura.logLine)) continue;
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
    durationSec: Math.round(((cut?.atMs ?? combat.endTime) - combat.startTime) / 1000),
    players: players.map((p) => ({
      name: p.name,
      spec: specToString(p.spec),
      reaction: reactionLabel(p),
      allyReachBySpell: allyReachBySpell(p),
    })),
    deaths: byTime(deaths),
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
