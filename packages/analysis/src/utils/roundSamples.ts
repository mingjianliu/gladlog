import type { IAdvancedAction, ICombatUnit } from "@gladlog/parser-compat";

import {
  getSortedAdvancedActions,
  STALE_MAX_HP_LOOKBACK_MS,
  staleMaxHpNewMax,
} from "./advancedActions";
import { firstSampleAfter, nearestFirstSample } from "./binarySearch";

export function ownSamples(unit: ICombatUnit) {
  return getSortedAdvancedActions(unit).filter(
    (row) => row.advancedActorId === unit.id,
  );
}

// Frames read the last row of a millisecond. An event reads its own line.
// Both paths use the same validity checks and retrospective cap evidence.
export function healthSample(
  unit: ICombatUnit,
  samples: readonly IAdvancedAction[],
  index: number,
  mode: "live" | "review",
  endMs: number,
) {
  const s = samples[index];
  // Conversion can correct the max with later evidence for retrospective readers.
  let max =
    mode === "live"
      ? (s?.advancedActorLoggedMaxHp ?? s?.advancedActorMaxHp)
      : s?.advancedActorMaxHp;
  let healthCapWitness: { ms: number; line: number | null } | null = null;
  // Keep the original current HP and sample anchor. Require the new cap's log row.
  if (
    mode === "review" &&
    s &&
    max !== undefined &&
    s.advancedActorCurrentHp > max
  ) {
    const repaired = staleMaxHpNewMax(unit).get(s);
    if (repaired !== undefined && repaired >= s.advancedActorCurrentHp) {
      for (let i = index + 1; i < samples.length; i++) {
        const witness = samples[i]!;
        if (
          witness.timestamp > endMs ||
          witness.timestamp - s.timestamp > STALE_MAX_HP_LOOKBACK_MS
        )
          break;
        if (
          (witness.advancedActorLoggedMaxHp ?? witness.advancedActorMaxHp) !==
          repaired
        )
          continue;
        max = repaired;
        healthCapWitness = {
          ms: witness.timestamp,
          line: witness.logLine.lineIndex ?? null,
        };
        break;
      }
    }
  }
  const maxHp = max !== undefined && max > 0 ? max : null;
  const hpRatio =
    maxHp &&
    s &&
    s.advancedActorCurrentHp >= 0 &&
    s.advancedActorCurrentHp <= maxHp
      ? s.advancedActorCurrentHp / maxHp
      : null;
  return { hpRatio, maxHp, healthCapWitness };
}

/** The death recap is retrospective. A missing line index on older logs
 * permits only a single sample at this instant, never a conflicting line. */
export function makeEventHealthReader(unit: ICombatUnit, endMs: number) {
  const samples = ownSamples(unit);
  const caps = samples.filter(
    (s) => s.advancedActorMaxHp > 0 && s.timestamp <= endMs,
  );
  return (
    event: { timestamp: number; lineIndex?: number },
    amountTowardBefore: number,
  ) => {
    const ms = event.timestamp;
    const end = firstSampleAfter(samples, ms);
    let start = end;
    while (start > 0 && samples[start - 1]!.timestamp === ms) start--;
    let index = -1;
    if (ms <= endMs)
      for (let i = start; i < end; i++) {
        const line = samples[i]!.logLine.lineIndex;
        if (
          event.lineIndex != null && line != null
            ? line !== event.lineIndex
            : end - start !== 1
        )
          continue;
        if (index !== -1) {
          index = -1;
          break;
        }
        index = i;
      }
    const { hpRatio, maxHp } = healthSample(
      unit,
      samples,
      index,
      "review",
      endMs,
    );
    // Nearest cap is only for the existing fold threshold. It cannot
    // supply a missing event's health bar.
    const thresholdMax =
      maxHp ?? nearestFirstSample(caps, ms)?.advancedActorMaxHp ?? null;
    if (hpRatio === null || maxHp === null)
      return { thresholdMax, range: undefined };
    const hpAfterPct = 100 * hpRatio;
    return {
      thresholdMax,
      range: {
        hpAfterPct,
        hpBeforePct: Math.min(
          100,
          Math.max(0, hpAfterPct + 100 * (amountTowardBefore / maxHp)),
        ),
      },
    };
  };
}
