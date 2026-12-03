/**
 * Core benchmark metrics computation
 */

import type { AtomicArenaCombat, IArenaMatch } from "@gladlog/parser-compat";
import {
  CombatUnitReaction,
  CombatUnitType,
  LogEvent,
} from "@gladlog/parser-compat";

import { listedSpellNameOf, specToString } from "../utils/cooldowns";
import {
  annotateDefensiveTimings,
  extractMajorCooldowns,
  IEnemyCDTimelineForTiming,
} from "../utils/cooldowns";
import { dampeningReadersAt, getDampeningPercentage } from "../utils/dampening";
import { canOffensivePurge } from "../utils/dispelAnalysis";
import { reconstructEnemyCDTimeline } from "../utils/enemyCDs";
import { roundEndMs } from "../utils/roundEnd";
import { toSortedFinite } from "../utils/stats";

// ── Config ────────────────────────────────────────────────────────────────────

const WINDOW_SECONDS = 10;
const MIN_SAMPLES_FOR_SUMMARY = 5;

// ── Types ─────────────────────────────────────────────────────────────────────

interface TimingCounts {
  optimal: number;
  early: number;
  late: number;
  reactive: number;
  unknown: number;
}

interface SpecStats {
  sampleCount: number;
  pressureWindowsSamples: number[];
  hpsSamples: number[];
  dpsSamples: number[];
  cdFirstUse: Record<string, Array<number | null>>;
  defensiveTimings: TimingCounts & { total: number };
  purgesPerMinuteSamples: number[];
  matchDurationSamples: number[];
  dampeningAtDeathSamples: number[];
}

interface Percentiles {
  p50: number;
  p75: number;
  p90: number;
  p95: number;
}

interface CDSummary {
  neverUsedRate: number;
  medianFirstUseSeconds: number | null;
  p75FirstUseSeconds: number | null;
}

interface SpecSummary {
  sampleCount: number;
  pressureWindows: Percentiles;
  hps: Percentiles | null;
  dps: Percentiles;
  matchDuration: Percentiles;
  cdUsage: Record<string, CDSummary>;
  defensiveTiming: {
    sampleCasts: number;
    optimalPct: number;
    earlyPct: number;
    latePct: number;
    reactivePct: number;
    unknownPct: number;
  } | null;
  purgesPerMinute: Percentiles | null;
  dampeningAtDeath: Percentiles | null;
}

interface BenchmarkOutput {
  bySpec: Record<string, SpecSummary>;
}

// ── Stat helpers ──────────────────────────────────────────────────────────────

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function toPercentiles(values: number[]): Percentiles {
  const s = toSortedFinite(values);
  return {
    p50: percentile(s, 50),
    p75: percentile(s, 75),
    p90: percentile(s, 90),
    p95: percentile(s, 95),
  };
}

function specLabel(spec: string | number): string {
  const label = specToString(spec as never);
  return label && label !== "Unknown" ? label : String(spec);
}

function emptyTimingCounts(): TimingCounts & { total: number } {
  return { optimal: 0, early: 0, late: 0, reactive: 0, unknown: 0, total: 0 };
}

function ensureSpec(acc: Record<string, SpecStats>, label: string): SpecStats {
  if (!acc[label]) {
    acc[label] = {
      sampleCount: 0,
      pressureWindowsSamples: [],
      hpsSamples: [],
      dpsSamples: [],
      cdFirstUse: {},
      defensiveTimings: emptyTimingCounts(),
      purgesPerMinuteSamples: [],
      matchDurationSamples: [],
      dampeningAtDeathSamples: [],
    };
  }
  return acc[label];
}

// ── Core extraction ───────────────────────────────────────────────────────────

function extractCombatStats(
  combat: AtomicArenaCombat,
  acc: Record<string, SpecStats>,
  ratingFloor: number,
): void {
  const matchStartMs = combat.startTime;
  const matchEndMs = combat.endTime;
  const durationSeconds = (matchEndMs - matchStartMs) / 1000;
  if (durationSeconds < 30) return;

  const allUnits = Object.values(combat.units);
  const friendlies = allUnits.filter(
    (u) =>
      u.type === CombatUnitType.Player &&
      u.reaction === CombatUnitReaction.Friendly,
  );
  const enemies = allUnits.filter(
    (u) =>
      u.type === CombatUnitType.Player &&
      u.reaction === CombatUnitReaction.Hostile,
  );

  if (friendlies.length === 0 || enemies.length === 0) return;

  const owner =
    friendlies.find((u) => u.id === (combat as IArenaMatch).playerId) ??
    friendlies[0];
  const enemyCDTimeline = reconstructEnemyCDTimeline(
    enemies,
    combat,
    owner,
    friendlies,
  );

  const totalFriendlyDmg = friendlies
    .flatMap((f) => f.damageOut)
    .reduce((s, d) => {
      // Damage is negative in the log convention (absorbs positive): abs(·),
      // not max(0,·), or DPS baselines count absorbed-only damage.
      return "effectiveAmount" in d ? s + Math.abs(d.effectiveAmount) : s;
    }, 0);
  const avgDmgPerSec =
    durationSeconds > 0 ? totalFriendlyDmg / durationSeconds : 0;

  for (const unit of friendlies) {
    if (ratingFloor > 0 && (unit.info?.personalRating ?? 0) < ratingFloor)
      continue;
    const label = specLabel(unit.spec);
    const stats = ensureSpec(acc, label);
    stats.sampleCount++;
    stats.matchDurationSamples.push(durationSeconds);

    // ── 1. Damage taken per WINDOW_SECONDS buckets ─────────────────────────
    const bucketCount = Math.ceil(durationSeconds / WINDOW_SECONDS);
    const buckets = new Array<number>(bucketCount).fill(0);
    for (const d of unit.damageIn) {
      // effectiveAmount may be absent (same `in` guard as at
      // totalFriendlyDmg). Without the guard, Math.abs(undefined) = NaN would
      // poison the whole bucket and then wreck the sort -- see
      // toSortedFinite.
      if (!("effectiveAmount" in d) || !Number.isFinite(d.effectiveAmount))
        continue;
      const t = (d.logLine.timestamp - matchStartMs) / 1000;
      const bi = Math.min(Math.floor(t / WINDOW_SECONDS), bucketCount - 1);
      // When bi is not finite, buckets[NaN] writes a non-index property --
      // silently dropped when spread, not accumulated.
      if (!Number.isInteger(bi) || bi < 0) continue;
      buckets[bi] += Math.abs(d.effectiveAmount);
    }
    stats.pressureWindowsSamples.push(...buckets);

    // ── 2. HPS ────────────────────────────────────────────────────────────
    const totalHeal = unit.healOut.reduce(
      (s, h) => s + Math.max(0, h.effectiveAmount),
      0,
    );
    if (totalHeal > 0) stats.hpsSamples.push(totalHeal / durationSeconds);

    // ── 3. DPS ────────────────────────────────────────────────────────────
    stats.dpsSamples.push(avgDmgPerSec);

    // ── 4. CD usage + defensive timing annotation ─────────────────────────
    const cooldowns = extractMajorCooldowns(unit, combat);
    annotateDefensiveTimings(
      cooldowns,
      unit,
      combat,
      enemyCDTimeline as IEnemyCDTimelineForTiming,
    );

    for (const cd of cooldowns) {
      // the listed button's name, the key `formatSpecBaselines` reads
      // (`listedSpellNameOf`): a row named as its holder's kit (Ice Cold)
      // stays in the listed button's cohort — keyed by `spellName`, a
      // regenerated table had no "Ice Block" row for the formatter to find
      // (codex 85-tk-G-T61-2e)
      const spellLabel = listedSpellNameOf(cd);
      if (!stats.cdFirstUse[spellLabel]) stats.cdFirstUse[spellLabel] = [];
      const firstCast = cd.neverUsed
        ? null
        : (cd.casts[0]?.timeSeconds ?? null);
      while (stats.cdFirstUse[spellLabel].length < stats.sampleCount - 1) {
        stats.cdFirstUse[spellLabel].push(null);
      }
      stats.cdFirstUse[spellLabel].push(firstCast);

      if (cd.tag === "Defensive") {
        for (const cast of cd.casts) {
          const timing = cast.timingLabel ?? "Unknown";
          stats.defensiveTimings.total++;
          if (timing === "Optimal") stats.defensiveTimings.optimal++;
          else if (timing === "Early") stats.defensiveTimings.early++;
          else if (timing === "Late") stats.defensiveTimings.late++;
          else if (timing === "Reactive") stats.defensiveTimings.reactive++;
          // 17a added a sixth label, "Unnecessary" (annotateDefensiveTimings);
          // it falls into the unknown bucket here along with any future labels
          // -- the spec baselines are an offline five-label measure and are
          // not regenerated for a new label; TimingCounts has no
          // `unnecessary` field.
          else stats.defensiveTimings.unknown++;
        }
      }
    }

    for (const arr of Object.values(stats.cdFirstUse)) {
      while (arr.length < stats.sampleCount) arr.push(null);
    }

    // ── 5. Purge rate ─────────────────────────────────────────────────────
    if (canOffensivePurge(unit, allUnits, roundEndMs(combat))) {
      const enemyIds = new Set(enemies.map((e) => e.id));
      // the unit's own rows and its pets' (a Felhunter's Devour Magic is
      // logged under the pet — codex 62-POSTHOC-13b #2: 5 purges read 0;
      // `reconstructDispelSummary` credits the owner the same way)
      const purgeCount = [
        unit,
        ...(allUnits ?? []).filter((u) => u.ownerId === unit.id),
      ]
        .flatMap((u) => u.actionOut ?? [])
        .filter(
          (a) =>
            (a.logLine.event === LogEvent.SPELL_DISPEL ||
              a.logLine.event === LogEvent.SPELL_STOLEN) &&
            enemyIds.has(a.destUnitId),
        ).length;
      stats.purgesPerMinuteSamples.push(purgeCount / (durationSeconds / 60));
    }

    // ── 6. Dampening at friendly deaths ───────────────────────────────────
    // Read on the players, like every prompt line (FT-T13, D10): `allUnits`
    // carries pets, and a unit list is what `dampeningRulesOf` classifies.
    const bracket = (combat as IArenaMatch).startInfo?.bracket ?? "3v3";
    const players = [...friendlies, ...enemies];
    for (const death of unit.deathRecords) {
      // the dead unit's own doses, its team's before its first
      // (`dampeningReadersAt`; fact1215 R11 the team, codex 62-POSTHOC-13b
      // #3: 72 % for a 71 %)
      const dampPct = getDampeningPercentage(
        bracket,
        dampeningReadersAt(unit, friendlies, death.timestamp),
        death.timestamp,
        players,
      );
      // null = none stated (a 2v2 round that logged no stack,
      // `getInitialDampening`): no sample, rather than a hand value.
      if (dampPct !== null) stats.dampeningAtDeathSamples.push(dampPct / 100);
    }
  }
}

// ── Summarise ─────────────────────────────────────────────────────────────────

function summarise(
  acc: Record<string, SpecStats>,
): Record<string, SpecSummary> {
  const out: Record<string, SpecSummary> = {};

  for (const [label, stats] of Object.entries(acc)) {
    if (stats.sampleCount < MIN_SAMPLES_FOR_SUMMARY) continue;

    const cdUsage: Record<string, CDSummary> = {};
    for (const [spellLabel, timings] of Object.entries(stats.cdFirstUse)) {
      const used = timings.filter((t): t is number => t !== null);
      const sorted = toSortedFinite(used);
      cdUsage[spellLabel] = {
        neverUsedRate:
          Math.round(((timings.length - used.length) / timings.length) * 1000) /
          1000,
        medianFirstUseSeconds:
          sorted.length > 0 ? percentile(sorted, 50) : null,
        p75FirstUseSeconds: sorted.length > 0 ? percentile(sorted, 75) : null,
      };
    }

    const dt = stats.defensiveTimings;
    const defensiveTiming =
      dt.total >= 10
        ? {
            sampleCasts: dt.total,
            optimalPct: Math.round((dt.optimal / dt.total) * 1000) / 10,
            earlyPct: Math.round((dt.early / dt.total) * 1000) / 10,
            latePct: Math.round((dt.late / dt.total) * 1000) / 10,
            reactivePct: Math.round((dt.reactive / dt.total) * 1000) / 10,
            unknownPct: Math.round((dt.unknown / dt.total) * 1000) / 10,
          }
        : null;

    out[label] = {
      sampleCount: stats.sampleCount,
      pressureWindows: toPercentiles(stats.pressureWindowsSamples),
      hps:
        stats.hpsSamples.length >= MIN_SAMPLES_FOR_SUMMARY
          ? toPercentiles(stats.hpsSamples)
          : null,
      dps: toPercentiles(stats.dpsSamples),
      matchDuration: toPercentiles(stats.matchDurationSamples),
      cdUsage,
      defensiveTiming,
      purgesPerMinute:
        stats.purgesPerMinuteSamples.length >= MIN_SAMPLES_FOR_SUMMARY
          ? toPercentiles(stats.purgesPerMinuteSamples)
          : null,
      dampeningAtDeath:
        stats.dampeningAtDeathSamples.length >= MIN_SAMPLES_FOR_SUMMARY
          ? toPercentiles(stats.dampeningAtDeathSamples)
          : null,
    };
  }

  return out;
}

// ── Public API ────────────────────────────────────────────────────────────────

/** Streaming aggregation: feed one match at a time and discard it, so the
 * whole corpus never has to stay resident in memory */
export function createBenchmarkAccumulator(ratingFloor: number = 0): {
  add(combat: AtomicArenaCombat): void;
  finalize(): BenchmarkOutput;
} {
  const acc: Record<string, SpecStats> = {};
  return {
    add(combat) {
      extractCombatStats(combat, acc, ratingFloor);
    },
    finalize() {
      return { bySpec: summarise(acc) };
    },
  };
}
