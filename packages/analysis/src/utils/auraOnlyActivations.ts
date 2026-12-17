/**
 * fact8 class 5 (D11 D17 D22 D26 D40): a tracked cooldown's own aura that goes
 * up on its unit with no press of it — a talent's proc, a rider of another
 * spell. The enemy side has read two of the three families since F15 / F18;
 * the friendly timeline walks the cooldown ledger only, and a unit that also
 * pressed the button keeps its ledger clean of aura-only rows
 * (`auraOnlyActivationSeconds` is fallback-only), so these had no line on our
 * side, and the enemy's healing majors had no reading at all.
 *
 * One reading per family, the ones the enemy lines already use:
 *  - a save: `enemyDefensiveEvents`' own `noPressLogged` rows;
 *  - an offensive cooldown: `auraOffensiveOccurrences`' occurrences no press
 *    backs (the `(no press)` ones — a 12.1.5 Doom Winds proc among them; a
 *    12.1.0 Doom Winds whose press is unlogged is a press, fact11 D44);
 *  - a healing major: `castlessHealCdAuras` below.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { castsOfEffectAura, effectAurasOfCast } from "../data/castEffectAuras";
import { ENEMY_HEAL_CD_IDS, isEnemyHealCdFor } from "../data/enemyHealCds";
import { getEnglishSpellName } from "../data/spellEffectData";
import { AURA_PRESS_BY_ERA, auraStandsForPressAt } from "./auraActivationEra";
import { dropAuraRebroadcasts } from "./auraIntervals";
import { isAuraMasterySwitchWallEvent } from "./auraMasteryBranch";
import type { DefensiveState } from "./defensiveLifecycle";
import {
  enemyDefensiveEvents,
  isRiderShieldExternal,
  SAVE_CAST_AURA_PAIR_S,
  SELF_SAVE_IDS,
} from "./enemyDefensives";
import {
  chargelessBatchAuraMs,
  isReforestationWithoutRemovalAt,
  isResyncBatchAt,
  relistedRunAt,
} from "./hiddenPress";
import { logInstantOf } from "./logEra";
import {
  auraOffensiveOccurrences,
  NO_PRESS_SUFFIX,
} from "./offensiveAuraOccurrences";

export interface IAuraOnlyActivation {
  atSeconds: number;
  /** the cooldown's id, the ledger's */
  spellId: string;
  /** the name a line prints, without the `(no press)` suffix */
  spellName: string;
  /** `unlogged-press`: a cooldown whose aura stands for a press the log did
   * not write, on this log's date (`AURA_PRESS_BY_ERA`: Doom Winds before
   * 12.1.5) — a press, the button spent (GH #193) */
  family: "save" | "offensive" | "heal" | "unlogged-press";
  /** the producer's own reading (`enemyDefensiveEvents`' `procOwned`: Well-
   * Honed Instincts' Frenzied Regeneration) — a talent cast it, and a press
   * of the same button beside it is the player's own on top, with its own
   * line (T259 B194 review: 85a6cad9 r4, the proc 56.791 s, the press
   * 57.778 s — the friendly timeline kept the press alone) */
  procOwned?: true;
  /** beside a `procOwned` activation: the logged presses of the same button
   * the producer states as their own events (a cast row, never an aura) */
  pressesBesideSeconds?: readonly number[];
}

/** The suffix of an `unlogged-press` line: a press the log shows only as its
 * aura (GH #193, user ruling 2026-11-07). */
export const UNLOGGED_PRESS_SUFFIX = " (pressed; the log has only its aura)";

/** A healing major's own aura the unit put on itself with no press beside it
 * (Deeply Rooted Elements' Ascendance, Reforestation's Tree of Life). */
export function castlessHealCdAuras(
  unit: ICombatUnit,
  matchStartMs: number,
  endMs: number,
): IAuraOnlyActivation[] {
  const castOf = new Map<string, string>();
  for (const id of ENEMY_HEAL_CD_IDS) {
    // a save has its reading (Frenzied Regeneration: the `[ENEMY DEF]` line)
    if (!isEnemyHealCdFor(id, unit.spec) || SELF_SAVE_IDS.has(id)) continue;
    for (const a of [id, ...effectAurasOfCast(id)])
      if (!castOf.has(a)) castOf.set(a, id);
  }
  if (castOf.size === 0) return [];
  const presses = new Map<string, number[]>();
  const pressesOf = (castId: string, auraId: string): number[] => {
    const hit = presses.get(castId);
    if (hit) return hit;
    const ids = new Set([
      castId,
      ...effectAurasOfCast(castId),
      ...castsOfEffectAura(auraId),
    ]);
    const out = (unit.spellCastEvents ?? [])
      .filter(
        (c) =>
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          !!c.spellId &&
          ids.has(c.spellId),
      )
      .map((c) => c.logLine.timestamp);
    presses.set(castId, out);
    return out;
  };
  const out: IAuraOnlyActivation[] = [];
  for (const a of dropAuraRebroadcasts(unit.auraEvents ?? [])) {
    if (a.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
    if (a.srcUnitId !== unit.id || a.destUnitId !== unit.id) continue;
    const castId = a.spellId ? castOf.get(a.spellId) : undefined;
    if (castId === undefined) continue;
    const ms = a.logLine.timestamp;
    if (ms < matchStartMs || ms > endMs) continue;
    // A batch row is the hidden-press reading's, except for a confirmed
    // Reforestation proc or a chargeless aura that is new (T276).
    const inBatch = isResyncBatchAt(unit, ms);
    const reforestationProc =
      inBatch &&
      isReforestationWithoutRemovalAt(unit, a.spellId!, ms, matchStartMs, endMs);
    if (
      inBatch &&
      !reforestationProc &&
      !(
        chargelessBatchAuraMs(unit, castId, matchStartMs, endMs).includes(ms) &&
        !relistedRunAt(unit, a.spellId!, ms, endMs)
      )
    )
      continue;
    // A confirmed proc has already checked the batch's press pairing.
    // A Tree of Life cast outside that pair is a separate event.
    if (
      !reforestationProc &&
      pressesOf(castId, a.spellId!).some(
        (p) => Math.abs(p - ms) <= SAVE_CAST_AURA_PAIR_S * 1000,
      )
    )
      continue;
    out.push({
      atSeconds: (ms - matchStartMs) / 1000,
      spellId: castId,
      spellName: getEnglishSpellName(castId, a.spellName ?? ""),
      family: "heal",
    });
  }
  return out;
}

/** Every aura-only activation of one unit inside the round (at or before
 * `endMs`, the round's end), by time. `logEndMs` is the log's end: the saves
 * are read over the log's span with the round's end passed as its own
 * argument, as the `[ENEMY DEF]` renderer reads them — with the round's end
 * as the span, an aura that went up after it was clamped to it (T287). */
export function auraOnlyActivations(
  unit: ICombatUnit,
  units: readonly ICombatUnit[],
  matchStartMs: number,
  endMs: number,
  logEndMs: number = endMs,
  /** the bounds the offensive occurrences are read over: the timeline's
   * own (`roundBounds`, with the round's players and bracket), so a life
   * T308 runs on past its official end owns its own effect here as on the
   * enemy side (sol 80-WSL-BW57-7 #1: Kingsbane 10 s / 394095 26 s / a tick
   * 28 s printed `0:26 [YOU] [PROC] Kingsbane (no press)` on unit-less
   * bounds). Without it: the round's span, no units (T308's run-on off). */
  readBounds?: { startTime: number; endTime: number },
  defensiveState?: DefensiveState,
): IAuraOnlyActivation[] {
  const out = castlessHealCdAuras(unit, matchStartMs, endMs);
  const bounds = readBounds ?? { startTime: matchStartMs, endTime: endMs };
  const saves = enemyDefensiveEvents(
    unit,
    [...units],
    {
      startTime: matchStartMs,
      endTime: Math.max(endMs, logEndMs),
      units: Object.fromEntries(units.map((player) => [player.id, player])),
    },
    endMs,
    defensiveState,
  );
  for (const e of saves) {
    // a passive shield (fact10 D25) is no press at all, hidden or not
    if (!e.noPressLogged || e.procSource || e.kind === "passive") continue;
    // a rider shield on a teammate (T622: Chi Cocoon) is that teammate's
    // shield, not a second activation of the unit's own (codex
    // 85-tk-L13-T622-1 #3, 5b724629 r0 0:47: `[YOU] [PROC] Chi Cocoon
    // (no press)` three times for one application on three units)
    if (isRiderShieldExternal(e)) continue;
    // a wall a switch of auras opened has no line of its own: the press
    // has its line (`isAuraMasterySwitchWallEvent`)
    if (
      isAuraMasterySwitchWallEvent(
        unit,
        e,
        matchStartMs + Math.round(e.atSeconds * 1000),
      )
    )
      continue;
    out.push({
      atSeconds: e.atSeconds,
      spellId: e.spellId,
      spellName: e.spellName,
      family: "save",
      ...(e.procOwned
        ? {
            procOwned: true as const,
            pressesBesideSeconds: saves
              .filter(
                (p) =>
                  p.kind === "self-save" &&
                  p.spellId === e.spellId &&
                  !p.noPressLogged &&
                  !p.unseenPress,
              )
              .map((p) => p.atSeconds),
          }
        : {}),
    });
  }
  for (const o of auraOffensiveOccurrences(unit, bounds).occurrences) {
    if (o.burstRole !== "burst") continue;
    // a 12.1.0 Doom Winds with no press row is an unlogged press
    // (`auraStandsForPressAt`), never a `(no press)` line (fact11 D44) — it
    // has a line of its own as a press (GH #193, user ruling 2026-11-07:
    // before it had none on our side); from 12.1.5 it is a proc and carries
    // the suffix like every other
    if (
      o.provenance === "press-inferred" &&
      AURA_PRESS_BY_ERA[o.spellId] !== undefined &&
      auraStandsForPressAt(o.spellId, logInstantOf(unit, o.startMs))
    ) {
      out.push({
        atSeconds: (o.startMs - matchStartMs) / 1000,
        spellId: o.spellId,
        spellName: o.spellName,
        family: "unlogged-press",
      });
      continue;
    }
    const hasNoPressSuffix = o.spellName.endsWith(NO_PRESS_SUFFIX);
    const demonic = o.spellId === "162264" && o.provenance === "proc";
    if (!hasNoPressSuffix && !demonic) continue;
    // a healer's throughput major on the offensive roster (fact11 D16: Holy
    // Paladin Avenging Wrath) is read once — as the heal family's line
    if (
      out.some(
        (h) =>
          h.family === "heal" &&
          h.spellId === o.spellId &&
          Math.abs(h.atSeconds * 1000 + matchStartMs - o.startMs) <=
            SAVE_CAST_AURA_PAIR_S * 1000,
      )
    )
      continue;
    out.push({
      atSeconds: (o.startMs - matchStartMs) / 1000,
      spellId: o.spellId,
      spellName: hasNoPressSuffix
        ? o.spellName.slice(0, -NO_PRESS_SUFFIX.length)
        : o.spellName,
      family: "offensive",
    });
  }
  // the round ends at `endMs` for every family, as the heal family's own
  // walk reads it: the press lane (the cooldown ledger) stops there, so a
  // save whose aura went up after it read as `(no press)` — T287,
  // audit-1215 06 D1 (2c832cac r0 1:29: a Barkskin pressed 0.49 s after the
  // round-ending death, its aura clamped to the death's instant)
  return out
    .filter((a) => matchStartMs + a.atSeconds * 1000 <= endMs)
    .sort((a, b) => a.atSeconds - b.atSeconds);
}
