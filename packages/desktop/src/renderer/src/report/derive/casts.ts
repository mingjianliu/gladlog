import {
  ALLY_REACH_GRANTED_BY_TALENT,
  allyCopyRecipient,
  ENEMY_TARGET_DEFENSIVE_IDS,
  isAllyCopyWallId,
  isAutoEffectRow,
  isEnemyCdWindowSpell,
  isStasisReplayCast,
  rendersOnCaster,
  SPELL_CATEGORIES,
  SPELL_ICONS_GENERATED,
  STASIS_REPLAY_UPGRADED_FROM,
} from "@gladlog/analysis";

import { CAST_BAR_MAX_MS, deriveCastBars } from "./castBars";
import { toLegacySafe } from "./legacySource";
import { sideOfUnit } from "./teamSide";
import type { ReportSource } from "./types";

export interface CastRow {
  t: number;
  spellId: number;
  spellName: string;
  /** The unit the press was put on; "" when the cast row's destination is
   * no target (`castRowDestinationIsNoTarget` — pipeline T239). */
  targetName: string;
  byPet: boolean;
  /** Index of the successful cast in the round log, when recorded. */
  lineIndex?: number;
  /** Icon base name (from the mined spellIconsGenerated table); undefined when
   * the table has no entry → falls back to the first letter. */
  icon?: string;
}

/** Whether this aura belongs to the curated PvP category set (CC / root /
 * immunity / defensive CD / offensive CD / disarm / interrupt …). */
export function auraCategory(spellId: number): string | undefined {
  return SPELL_CATEGORIES[String(spellId)]?.type;
}

/** Whether this cast is a major / key cooldown (immunity, defensive CD,
 * offensive CD, disarm) — used to highlight it in the GCD lane.
 *
 * The offensive leg is analysis's own answer, imported, not a category of
 * this file's: `isEnemyCdWindowSpell` — the predicate that makes a press an
 * `[ENEMY CD]` line (a member of the canonical offensive table whose official
 * cooldown is inside the tracked band). User ruling R71 (2026-11-18, pipeline
 * T154): the lane read `SPELL_CATEGORIES`' `buffs_offensive` rows, which
 * never held Champion's Spear 376079 after ruling A8 made it an offensive
 * cooldown — nor 43 other cooldown presses the prompt calls one. `spec` is
 * the unit's (a spec-gated member — Divine Toll, Convoke the Spirits — is
 * one only in its spec's hands). The other three kinds stay category rows.
 * `docs/predicate-index.md` "Report UI"; the flip list is pinned in
 * `test/report.majorcd.test.ts`. */
const MAJOR_CD_TYPES = new Set(["immunities", "buffs_defensive", "disarms"]);
export function isMajorCd(spellId: number, spec?: number | string): boolean {
  if (isEnemyCdWindowSpell(String(spellId), spec)) return true;
  const c = auraCategory(spellId);
  return c != null && MAJOR_CD_TYPES.has(c);
}

/** A press whose cast row's destination is not a unit it was put on: the
 * prompt renders it on its caster (`rendersOnCaster` — a personal
 * defensive's SPELL_CAST_SUCCESS row logs the caster's current target:
 * Survival of the Fittest "→" the enemy Discipline Priest, 69915cc5 r1,
 * pipeline T239). Two exceptions keep the name: a defensive pressed ON an
 * enemy (`ENEMY_TARGET_DEFENSIVE_IDS`: Touch of Karma — the prompt reads
 * that press on its caster too, and the lane's arrow is the cast's target),
 * and a self wall a talent can put on an ally
 * (`ALLY_REACH_GRANTED_BY_TALENT`: Obsidian Scales with Lifecinders) when
 * the named unit is not known to be on the other side (`destOnOtherSide`;
 * the talent itself is not read here). All three legs are analysis's,
 * imported; scan5 `t239` counts the same rows. */
export function castRowDestinationIsNoTarget(
  spellId: string,
  destOnOtherSide: boolean,
): boolean {
  if (!rendersOnCaster(spellId)) return false;
  if (ENEMY_TARGET_DEFENSIVE_IDS.has(spellId)) return false;
  return destOnOtherSide || ALLY_REACH_GRANTED_BY_TALENT[spellId] === undefined;
}

export function deriveCasts(m: ReportSource, unitId: string): CastRow[] {
  const u = m.units[unitId];
  if (!u) return [];
  // a destination known to be on the other side; an unknown side is no
  // evidence (`sideOfUnit`: an import with no playerTeamId, an unowned NPC)
  const casterSide = sideOfUnit(m, unitId);
  const onOtherSide = (destId: string): boolean => {
    const side = sideOfUnit(m, destId);
    return (
      casterSide !== "unknown" && side !== "unknown" && side !== casterSide
    );
  };
  // T592 (GH #252 C3): a talent-shared wall's copy lands on whichever ally the
  // log shows it on, not on the cast's destination (the caster's target,
  // often someone else or an enemy) — analysis's `allyCopyRecipient`, the
  // reading of the prompt's `+ 15% copy → ally` clause; no copy → no target.
  // The legacy units are built only for a unit that pressed such a wall;
  // undefined (no conversion) keeps the destination reading below.
  let legacyUnits: ReturnType<typeof toLegacySafe>["units"] | null | undefined;
  const readLegacyUnits = () => {
    if (legacyUnits === undefined) {
      try {
        legacyUnits = toLegacySafe(m).units;
      } catch {
        legacyUnits = null;
      }
    }
    return legacyUnits;
  };
  const allyCopyTarget = (e: (typeof u.casts)[number]): string | undefined => {
    if (!isAllyCopyWallId(String(e.spellId))) return undefined;
    const units = readLegacyUnits();
    if (!units) return undefined;
    const copy = allyCopyRecipient(
      unitId,
      {
        spellId: String(e.spellId),
        destUnitId: e.destId,
        logLine: { timestamp: e.timestamp },
      },
      Object.values(units),
    );
    return copy?.name ?? "";
  };
  const row =
    (byPet: boolean) =>
    (e: (typeof u.casts)[number]): CastRow => ({
      t: e.timestamp,
      spellId: e.spellId,
      spellName: e.spellName,
      // analysis's own answer, imported: the prompt renders such a press
      // on its caster (`rendersOnCaster`, the `[YOU] [CD]` / `[TEAM]` lines)
      targetName:
        (byPet ? undefined : allyCopyTarget(e)) ??
        (castRowDestinationIsNoTarget(String(e.spellId), onOtherSide(e.destId))
          ? ""
          : e.destName),
      byPet,
      ...(e.lineIndex === undefined ? {} : { lineIndex: e.lineIndex }),
      icon: SPELL_ICONS_GENERATED[String(e.spellId)],
    });
  // A row the game wrote for a press already made is no action of its own:
  // a companion row (Germination's 774 beside its 155777, Evangelism's own
  // 194509 Radiance beside the 472433 press — GH #187), a hit / swing / tick
  // row (Odyn's Fury's 385060 / 385061 / 385062 after the 385059 button) or
  // a charge's impact (The Hunt's 370966) — GH #244. Analysis's own answer,
  // imported (`isAutoEffectRow`, the moment snapshot's cast flow reads it
  // too); a button's deliberate later stage stays.
  const asRow = (e: (typeof u.casts)[number]) => ({
    spellId: String(e.spellId),
    destUnitId: e.destId,
    destUnitName: e.destName,
    logLine: {
      timestamp: e.timestamp,
      event: "SPELL_CAST_SUCCESS",
      lineIndex: e.lineIndex,
    },
  });
  const ownRows = u.casts.map(asRow);
  const own = u.casts.filter((_, i) => {
    const r = ownRows[i]!;
    if (isAutoEffectRow(r, ownRows)) return false;
    // A genuine Merithra's Blessing uses the upgraded Reversion button. Stasis
    // can replay the same ID without a press; use the timeline's row matcher.
    if (!STASIS_REPLAY_UPGRADED_FROM.has(r.spellId)) return true;
    const caster = readLegacyUnits()?.[unitId];
    return (
      !caster ||
      !isStasisReplayCast(
        caster,
        r.spellId,
        r.logLine.timestamp,
        r.logLine.lineIndex,
      )
    );
  });
  return [...own.map(row(false)), ...u.petCasts.map(row(true))].sort(
    (a, b) => a.t - b.t,
  );
}

/** Deny list for auto-triggered casts / internal variants (every entry meets
 * all of: outside the table + high frequency across the user's 10-match corpus
 * + not a player keypress; for the "variant" entries the keypress id is already
 * in the keep set, so denying only de-duplicates and loses no information).
 * Rot defence = an evidence comment per entry + a corpus rescan (the
 * evidenceDist / dropped-list human review process). */
const AUTO_CAST_DENY: ReadonlySet<string> = new Set([
  "341263", // Shadowy Apparition: priest apparition entity cast, x747, not a keypress
  "415388", // Recycled reuse: BM auto-trigger, x1030, 93% sub-GCD
  "393035", // Throw Glaive auto variant: the keypress version (Throw Glaive in the spellbook) is kept, x338
  "337819", // Throw Glaive auto variant: same as above, x311
  "1226019", // Reaping: DK hero-talent auto, x490
  "469270", // Wind of Ruin: warrior hero-talent auto, x258
  "228537", // Shattered Souls: DH soul-fragment generation event, x220
  "408385", // Expedition Strike: hero-talent auto follow-up, x316
  "1242174", // Death Coil variant: DK hero-talent auto, x157
  "126664", // Charge displacement internal id: the keypress version 100 is kept, x173
]);
// Re-review record (2026-07-25, confirmed by the user): 155777 was once wrongly
// placed on the deny list — its official name is "Rejuvenation (Germination)",
// a genuine second Rejuvenation keypress granted by the Germination talent, not
// a duplicate instance. Lesson: look up the official name before adding an
// entry (anything with a talent name in parentheses is a talent-granted cast);
// talent-granted spell ids are NOT in talentIdMap (that holds talent NODE ids),
// so "not in the talent tree" is not grounds for calling a cast auto-triggered.

/** GCD floor (ms): at extreme haste the GCD is ≈ 0.75s, so consecutive casts of
 * the same spell closer than this cannot physically be player GCD behaviour
 * (they are resource procs / aura-tick style casts). */
const SUB_GCD_MS = 700;
/** Minimum sample size and sub-GCD interval ratio for calling a spell noise. */
const NOISE_MIN_CASTS = 4;
const NOISE_SUB_GCD_RATIO = 0.5;

/**
 * The cast stream under the GCD-lane definition (2026-07-25, from the user's
 * hands-on feedback; two gates):
 *  1) **Official-data gate**: the player keypress table (SkillLineAbility
 *     spellbook ∪ talent tree ∪ PvP talents, generated by genGcdSpells) ∪
 *     curated (an item-spell fallback). Triggered sub-spells / engine-internal
 *     ids (soul fragments, mage Snowdrift, the Hymn healing-effect id) can be
 *     outside the table. SpellCooldowns alone cannot tell a press from a
 *     triggered effect.
 *  2) **Physical layer**: consecutive casts of the same-named spell are mostly
 *     closer than the 700ms GCD floor (a hard game rule — at extreme haste the
 *     GCD is ≈ 750ms) → channel tick-by-tick CAST-event spam (variants with
 *     the same name are counted together).
 *  3) Pet casts are kept only inside the curated PvP categories (so key events
 *     such as a felhunter's Spell Lock still show).
 */
export function filterGcdNoise(
  rows: CastRow[],
  verifiedPressLines?: ReadonlySet<number>,
): CastRow[] {
  const bySpell = new Map<string, number[]>();
  // Equal names can carry alternating effect IDs, so per-ID frequency alone
  // can miss a stream of ticks.
  const keyOf = (r: CastRow) => `${r.spellName}:${r.byPet ? 1 : 0}`;
  // a deny-list row is dropped whatever the frequency says, so it must not
  // make its button's name look like tick spam: Throw Glaive's glaives
  // 337819 / 393035 are logged with the button 185123, and the whole name
  // was dropped (pipeline T436, codex 85-tk-L3-T436-1 #2, 96ada059 r0: 0 of
  // 26 button rows kept). Analysis' `COPY_CAST_IDS` is not read here: it
  // also holds deliberate later stages of a button (Champion's Spear's
  // re-press), which the lane shows.
  const neverPress = (r: CastRow) =>
    !r.byPet && AUTO_CAST_DENY.has(String(r.spellId));
  for (const r of rows) {
    if (neverPress(r)) continue;
    const arr = bySpell.get(keyOf(r)) ?? [];
    arr.push(r.t);
    bySpell.set(keyOf(r), arr);
  }
  const noisy = new Set<string>();
  for (const [key, ts] of bySpell) {
    if (ts.length < NOISE_MIN_CASTS) continue;
    let sub = 0;
    for (let i = 1; i < ts.length; i++)
      if (ts[i]! - ts[i - 1]! < SUB_GCD_MS) sub++;
    if (sub >= (ts.length - 1) * NOISE_SUB_GCD_RATIO) noisy.add(key);
  }
  return rows.filter((r) => {
    const sid = String(r.spellId);
    if (r.byPet) return !!SPELL_CATEGORIES[sid];
    if (neverPress(r)) return false;
    if (r.lineIndex !== undefined && verifiedPressLines?.has(r.lineIndex))
      return true;
    if (noisy.has(keyOf(r))) return false;
    return true; // keep by default when out of table (SkillLineAbility is incomplete; hard-dropping would kill real keypresses)
  });
}

const BENEDICTION_ID = 1262763;
// 04c7c2f2 r4: the real 1.417 s / 1.051 s bars end in direct heals; an
// automatic cast can log START and SUCCESS only 0–1 ms apart next to them.
// The heal on the matched cast's own target was at SUCCESS or 17 ms after it.
const BENEDICTION_HARD_CAST_MIN_MS = 450;
const BENEDICTION_HEAL_PAIR_MS = 25;

function benedictionPressLines(m: ReportSource, unitId: string): Set<number> {
  const unit = m.units[unitId]!;
  const casts = new Map(
    unit.casts
      .filter((c) => c.spellId === BENEDICTION_ID && c.lineIndex !== undefined)
      .map((c) => [c.lineIndex!, c]),
  );
  const heals = (unit.healOut ?? []).filter(
    (h) => h.spellId === BENEDICTION_ID && h.srcId === unitId,
  );
  const verified = new Set<number>();
  if (!casts.size || !heals.length) return verified;
  for (const bar of deriveCastBars(m, unitId)) {
    const lengthMs = bar.toMs - bar.fromMs;
    if (
      bar.spellId !== BENEDICTION_ID ||
      bar.successLineIndex === undefined ||
      lengthMs < BENEDICTION_HARD_CAST_MIN_MS ||
      lengthMs > CAST_BAR_MAX_MS
    )
      continue;
    const cast = casts.get(bar.successLineIndex);
    if (
      cast &&
      heals.some(
        (h) =>
          h.destId === cast.destId &&
          Math.abs(h.timestamp - cast.timestamp) <= BENEDICTION_HEAL_PAIR_MS,
      )
    )
      verified.add(bar.successLineIndex);
  }
  return verified;
}

/** The cast stream the GCD lane consumes = all casts minus GCD noise. */
export function deriveGcdCasts(m: ReportSource, unitId: string): CastRow[] {
  const rows = deriveCasts(m, unitId);
  const verifiedPressLines = rows.some(
    (r) => !r.byPet && r.spellId === BENEDICTION_ID,
  )
    ? benedictionPressLines(m, unitId)
    : undefined;
  return filterGcdNoise(rows, verifiedPressLines);
}
