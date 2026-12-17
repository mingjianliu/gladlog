import type { IAdvancedAction, ICombatUnit } from "@gladlog/parser-compat";

import { INTERP_MAX_GAP_MS } from "./positionSampling";

export const HEALTH_ESTIMATE_MAX_AGE_MS = 3000;

type Anchor = Pick<
  IAdvancedAction,
  | "timestamp"
  | "logLine"
  | "advancedActorCurrentHp"
  | "advancedActorMaxHp"
  | "advancedActorLoggedMaxHp"
>;
type Barrier = { timestamp: number; lineIndex?: number | null };

export function makeHealthEstimateReader(
  events: readonly Barrier[],
  maxAgeMs = HEALTH_ESTIMATE_MAX_AGE_MS,
) {
  const barriers = [...events].sort(
    (a, b) =>
      a.timestamp - b.timestamp ||
      (a.lineIndex ?? Number.MAX_SAFE_INTEGER) -
        (b.lineIndex ?? Number.MAX_SAFE_INTEGER),
  );
  return (
    previous: Anchor | undefined,
    anchor: Anchor | undefined,
    at: number,
  ) => {
    if (!previous || !anchor) return null;
    const ageMs = at - anchor.timestamp;
    if (
      ageMs <= INTERP_MAX_GAP_MS ||
      ageMs > maxAgeMs ||
      anchor.timestamp <= previous.timestamp ||
      anchor.timestamp - previous.timestamp > INTERP_MAX_GAP_MS
    )
      return null;
    const hp = anchor.advancedActorCurrentHp;
    const cap = anchor.advancedActorLoggedMaxHp ?? anchor.advancedActorMaxHp;
    if (
      !Number.isFinite(hp) ||
      hp <= 0 ||
      !Number.isFinite(cap) ||
      hp > cap ||
      cap !==
        (previous.advancedActorLoggedMaxHp ?? previous.advancedActorMaxHp) ||
      !Number.isFinite(previous.advancedActorCurrentHp) ||
      previous.advancedActorCurrentHp <= 0 ||
      previous.advancedActorCurrentHp > cap
    )
      return null;
    let lo = 0,
      hi = barriers.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (barriers[mid].timestamp <= at) lo = mid + 1;
      else hi = mid;
    }
    const barrier = barriers[lo - 1];
    const line = anchor.logLine.lineIndex;
    if (
      barrier &&
      (barrier.timestamp > anchor.timestamp ||
        (barrier.timestamp === anchor.timestamp &&
          (line == null ||
            barrier.lineIndex == null ||
            barrier.lineIndex > line)))
    )
      return null;
    return { hp: (100 * hp) / cap, ageMs, line: line ?? null };
  };
}

export function replayHealthEstimate(unit: ICombatUnit) {
  return makeHealthEstimateReader(
    [
      ...unit.damageIn,
      ...unit.healIn,
      ...unit.absorbsIn,
      ...(unit.auraEvents ?? []),
      ...(unit.actionIn ?? []).filter(
        (e) => String(e.logLine.event) === "SPELL_RESURRECT",
      ),
    ].map((e) => ({ timestamp: e.timestamp, lineIndex: e.logLine?.lineIndex })),
  );
}

export const HEALTH_HISTORY_MAX_AGE_MS = 10000;

/** An actual past sample for display when its current value is no longer known. */
export function replayHealthHistory(
  unit: ICombatUnit,
  samples: readonly Anchor[],
) {
  const readings = samples.flatMap((sample) => {
    const hp = sample.advancedActorCurrentHp;
    const cap = sample.advancedActorLoggedMaxHp ?? sample.advancedActorMaxHp;
    return Number.isFinite(hp) && hp > 0 && Number.isFinite(cap) && hp <= cap
      ? [
          {
            timestamp: sample.timestamp,
            hp: (100 * hp) / cap,
            line: sample.logLine.lineIndex ?? null,
          },
        ]
      : [];
  });
  const breaks = [
    ...(unit.unconsciousRecords ?? []),
    ...(unit.actionIn ?? []).filter(
      (e) => String(e.logLine.event) === "SPELL_RESURRECT",
    ),
  ];
  return (at: number) => {
    let lo = 0,
      hi = readings.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (readings[mid].timestamp <= at) lo = mid + 1;
      else hi = mid;
    }
    const sample = readings[lo - 1];
    if (!sample) return null;
    const ageMs = at - sample.timestamp;
    if (
      ageMs <= INTERP_MAX_GAP_MS ||
      ageMs > HEALTH_HISTORY_MAX_AGE_MS ||
      breaks.some((e) => sample.timestamp <= e.timestamp && e.timestamp <= at)
    )
      return null;
    return { hp: sample.hp, ageMs, line: sample.line };
  };
}
