import {
  CombatUnitPowerType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  CAST_PARAM_DURATIONS,
  SUPERCHARGED_FINISHERS,
} from "../data/castParamDurations";
import { superchargedFinisherRows } from "./superchargedPoints";
import { talentRankOf } from "./talentOwnership";

/** How far before an aura's application its producing cast may land. The
 * empower press / finisher and the aura it applies share a timestamp or sit
 * a server tick apart; 400 ms covers the batching without reaching the
 * previous cast (breaths and finishers are ≥ 1 GCD apart). */
export const CAST_PARAM_WINDOW_MS = 400;

/** The fields `castParamAt` reads; callers without them get `null`. */
export type CastParamCaster = Partial<
  Pick<
    ICombatUnit,
    | "spellCastEvents"
    | "empowerEnds"
    | "empowerInterrupts"
    | "advancedActions"
    | "spec"
    | "info"
  >
>;

/**
 * The combo points a supercharged point added to the finisher this caster
 * pressed at `castTs` (`SUPERCHARGED_FINISHERS`): the charging press leaves
 * one point per Supercharger rank, each damaging finisher after it takes
 * one (`superchargedFinisherRows`, the cooldown ledger's walk too). 0 without the talent's rank read from the loadout (`talentRankOf`: an
 * unread rank never lengthens), for a spec not listed, or with no point left.
 */
export function superchargedPointsAt(
  caster: CastParamCaster | undefined,
  castTs: number,
  /** the finisher's own id: two finishers logged in one millisecond are
   * told apart by it (codex 85-tk-L1-T273-1b #6) */
  castId?: string,
): number {
  const spec = caster?.spec;
  const cfg =
    spec === undefined ? undefined : SUPERCHARGED_FINISHERS.bySpec[spec];
  if (!caster || !cfg || spec === undefined) return 0;
  const unit = {
    spec,
    info: caster.info,
    spellCastEvents: caster.spellCastEvents ?? [],
  };
  const rank = talentRankOf(unit, SUPERCHARGED_FINISHERS.talentSpellId);
  if (rank <= 0) return 0;
  const used = superchargedFinisherRows(
    unit.spellCastEvents,
    cfg.chargeCastIds,
    cfg.finisherCastIds,
    rank,
  );
  let took = false;
  for (const c of used)
    if (
      c.logLine.timestamp === castTs &&
      (castId === undefined || String(c.spellId) === castId)
    )
      took = true;
  if (!took) return 0;
  return (
    SUPERCHARGED_FINISHERS.pointsPerCharge +
    (talentRankOf(unit, SUPERCHARGED_FINISHERS.bonusTalentSpellId) > 0
      ? SUPERCHARGED_FINISHERS.bonusPoints
      : 0)
  );
}

/** How far after its aura a finisher's own cast row may be logged. */
export const CAST_PARAM_TRAIL_MS = 5;

/**
 * The parameter of the cast that produced `auraId` at `atMs` — the empower
 * level (1-based, from `SPELL_EMPOWER_END`) or the combo points the finisher
 * spent (the combo-point entry of the caster's advanced sample AT the
 * SPELL_CAST_SUCCESS: that snapshot is taken before the cost, and the
 * combo-point ledger closes 97.2 % — docs/log-observability-audit.md
 * direction 3; plus the points a consumed supercharged point stands for,
 * `superchargedPointsAt`). `null` when the aura is not parameter-scaled, or no producing
 * cast is within CAST_PARAM_WINDOW_MS before `atMs`, or the sample is missing.
 *
 * Single predicate (GH #65 item 1, 2026-09-23): `buffFullDurationForCaster`
 * prices with it and `castParamDurationScan.ts` measures with it.
 */
export function castParamAt(
  caster: CastParamCaster | undefined,
  auraId: string,
  atMs: number,
): number | null {
  const p = castParamPartsAt(caster, auraId, atMs);
  return p === null ? null : p.read + p.inferred;
}

/**
 * Did an empowered hold of `spellId` begun at `fromMs` end — released
 * (SPELL_EMPOWER_END) or cut short (SPELL_EMPOWER_INTERRUPT) — in
 * `[fromMs, toMs]`, counting a release at `exceptEndMs` (the one being read)
 * as no end? A hold the log shows interrupted produced nothing; a released
 * one is the release's (T435). Shared by `castParamPartsAt` and the
 * buffDurationScan per-app export.
 */
export function empowerHoldClosedBetween(
  caster: Pick<CastParamCaster, "empowerEnds" | "empowerInterrupts">,
  spellId: string,
  fromMs: number,
  toMs: number,
  exceptEndMs?: number,
  only: "any" | "interrupt" = "any",
): boolean {
  const hit = (
    rows: readonly { spellId?: string | null; logLine: { timestamp: number } }[] | undefined,
    skipAt?: number,
  ) =>
    (rows ?? []).some(
      (e) =>
        String(e.spellId) === spellId &&
        e.logLine.timestamp >= fromMs &&
        e.logLine.timestamp <= toMs &&
        e.logLine.timestamp !== skipAt,
    );
  return (
    hit(caster.empowerInterrupts) ||
    (only === "any" && hit(caster.empowerEnds, exceptEndMs))
  );
}

/**
 * `castParamAt` in its two parts: `read` is what the log states (the empower
 * level, the combo points on the bar), `inferred` what the presses add to it
 * with no row of their own (a consumed supercharged point). The duration is
 * priced on the sum; a measurement that reports the parameter keeps them
 * apart (codex 85-tk-L1-T273-1 #5: `castParamDurationScan` listed a 7-point
 * Between the Eyes under CP10).
 */
export function castParamPartsAt(
  caster: CastParamCaster | undefined,
  auraId: string,
  atMs: number,
): {
  read: number;
  inferred: number;
  /** combo only: the finisher the points were read at (`castIds`) */
  castId?: string;
  /** the cast row the parameter was read from: an empowered cast's own
   * SUCCESS (logged when the hold began), a finisher's row — the one press
   * that produced the application (T435, codex 85-tk-L2-T435-1 #1) */
  source?: { ms: number; spellId: string };
} | null {
  const cfg = CAST_PARAM_DURATIONS[auraId];
  if (!cfg || !caster) return null;
  if (cfg.param === "empower") {
    let best: {
      dt: number;
      level: number;
      spellId: string;
      endMs: number;
    } | null = null;
    for (const e of caster.empowerEnds ?? []) {
      if (!cfg.castIds.includes(String(e.spellId))) continue;
      const dt = atMs - e.logLine.timestamp;
      if (dt >= 0 && dt <= CAST_PARAM_WINDOW_MS && (!best || dt < best.dt))
        best = {
          dt,
          level: e.level,
          spellId: String(e.spellId),
          endMs: e.logLine.timestamp,
        };
    }
    if (best) {
      if (best.level < 1) return null;
      // the released hold's own SUCCESS: the last of its id at or before
      // the release with no END / INTERRUPT of that id after it — a hold
      // whose SUCCESS the log lost has no source (codex 85-tk-L2-T435-2
      // #1: 1215 dac75479 r5, an END at 163.442 s with no SUCCESS since the
      // 125.451 s hold ended at 125.853 s; 3 of 4651 released applications)
      const endRow = best;
      let startMs: number | undefined;
      for (const c of caster.spellCastEvents ?? [])
        if (
          c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS &&
          String(c.spellId) === endRow.spellId &&
          c.logLine.timestamp <= endRow.endMs
        )
          startMs = c.logLine.timestamp;
      if (
        startMs !== undefined &&
        empowerHoldClosedBetween(
          caster,
          endRow.spellId,
          startMs,
          endRow.endMs,
          endRow.endMs,
        )
      )
        startMs = undefined;
      return {
        read: best.level,
        inferred: 0,
        ...(startMs !== undefined
          ? { source: { ms: startMs, spellId: best.spellId } }
          : {}),
      };
    }
    // Tip the Scales: no empower at all — the cast row and its effect, no
    // SPELL_EMPOWER_END in between, at the spell's maximum level
    // …and no SPELL_EMPOWER_INTERRUPT either: a hold cut short produced
    // nothing (T435, codex 85-tk-L2-T435-1 #1: 1215 8c449c7d r0, a Dream
    // Breath held from 39.196 s and interrupted at 39.483 s, when Stasis
    // released its stored one — read as a max-level press; 6 of the 499
    // applications this branch reads on the 1215)
    for (const c of caster.spellCastEvents ?? []) {
      if (c.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      const level = cfg.maxLevelByCastId?.[String(c.spellId)];
      if (level === undefined) continue;
      const dt = atMs - c.logLine.timestamp;
      if (dt < 0 || dt > CAST_PARAM_WINDOW_MS) continue;
      if (
        empowerHoldClosedBetween(
          caster,
          String(c.spellId),
          c.logLine.timestamp,
          atMs,
        )
      )
        continue;
      return {
        read: level,
        inferred: 0,
        source: { ms: c.logLine.timestamp, spellId: String(c.spellId) },
      };
    }
    return null;
  }
  let castTs: number | null = null;
  let castId: string | undefined;
  for (const c of caster.spellCastEvents ?? []) {
    if (c.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (!cfg.castIds.includes(String(c.spellId))) continue;
    const dt = atMs - c.logLine.timestamp;
    // the cast row can trail its aura by a ms or two (codex 62-POSTHOC-13e
    // #2: an Envenom cast 1 ms after its aura was rejected — 49 of 322
    // finisher applications in 20 files read a 0 s duration)
    if (dt >= -CAST_PARAM_TRAIL_MS && dt <= CAST_PARAM_WINDOW_MS) {
      castTs = c.logLine.timestamp;
      castId = String(c.spellId);
    }
  }
  if (castTs === null) return null;
  for (const s of caster.advancedActions ?? []) {
    if (s.timestamp !== castTs) continue;
    const cp = (s.advancedActorPowers ?? []).find(
      (p) => p.type === CombatUnitPowerType.ComboPoints,
    );
    if (cp) {
      const n = Math.min(cp.current, cp.max);
      // a supercharged point counts on top of the points the bar held
      return n >= 1
        ? {
            read: n,
            inferred: superchargedPointsAt(caster, castTs, castId),
            ...(castId !== undefined
              ? { castId, source: { ms: castTs, spellId: castId } }
              : {}),
          }
        : null;
    }
  }
  return null;
}

/** The parameter-set base duration, or `null` when the parameter is unknown. */
export function castParamBaseSeconds(
  caster: CastParamCaster | undefined,
  auraId: string,
  atMs: number,
): number | null {
  const cfg = CAST_PARAM_DURATIONS[auraId];
  const p = castParamPartsAt(caster, auraId, atMs);
  if (!cfg || p === null) return null;
  // the finisher that applied it sets the formula when it has its own
  // (`byCastId`: Primal Wrath's Rip runs half of Rip's)
  const f = (p.castId !== undefined && cfg.byCastId?.[p.castId]) || cfg;
  const d = f.baseSeconds + f.perUnitSeconds * (p.read + p.inferred);
  return d > 0 ? d : null;
}
