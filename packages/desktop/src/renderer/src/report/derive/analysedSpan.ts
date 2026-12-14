/**
 * Where the analysed round ends, for the report UI (pipeline T507; user
 * rulings R125 / R131 / R137): the first death that is no trade, or a
 * player leaving the arena — `combatUpToRoundOver`, the one producer the
 * prompt, the candidate menu and the AI packs are cut by. The cards read
 * the round as logged and use this to MARK what lies after the end (event
 * cards) or to rate over the analysed span (per-minute numbers).
 */
import { combatUpToRoundOver, cutOfRound, roundOver } from "@gladlog/analysis";

import { toLegacySafe } from "./legacySource";
import { sourceMemo } from "./sourceMemo";
import type { ReportSource } from "./types";

export interface AnalysedSpan {
  /** seconds from the round's start to its analysed end */
  endS: number;
  /** seconds from the round's start to the end of its log */
  loggedEndS: number;
  why: "death" | "leave";
}

function analysedBoundary(source: ReportSource) {
  return sourceMemo(source, "analysedBoundary", () => {
    try {
      const legacy = toLegacySafe(source);
      const over = roundOver(legacy);
      if (!over || over.atMs >= legacy.endTime) return undefined;
      return { legacy, over };
    } catch {
      return undefined;
    }
  });
}

/** The round's analysed span when it ends before its log does. */
export function analysedSpan(source: ReportSource): AnalysedSpan | undefined {
  const boundary = analysedBoundary(source);
  if (!boundary) return undefined;
  const { legacy, over } = boundary;
  return {
    endS: (over.atMs - legacy.startTime) / 1000,
    loggedEndS: (legacy.endTime - legacy.startTime) / 1000,
    why: over.why,
  };
}

/** The analysed end on the log clock, for the timeline and replay. */
export function analysedEndTime(source: ReportSource): number | undefined {
  return analysedBoundary(source)?.over.atMs;
}

/** `analysedSpan`'s end alone. */
export function analysedEndSeconds(source: ReportSource): number | undefined {
  return analysedSpan(source)?.endS;
}

/** The cut keeps log order for deaths tied at the last millisecond. Shuffle
 * keeps the full legacy record, but its first death still ends play. */
export function deathOutsideAnalysedRound(
  source: ReportSource,
): (unitId: string, deathMs: number) => boolean {
  const boundary = analysedBoundary(source);
  if (!boundary) return () => false;
  const { legacy, over } = boundary;
  const cut = combatUpToRoundOver(legacy);
  if (!cutOfRound(cut)) {
    return (unitId, deathMs) =>
      deathMs > over.atMs ||
      (deathMs === over.atMs && over.why === "death" && unitId !== over.unitId);
  }
  return (unitId, deathMs) =>
    !(cut.units[unitId]?.deathRecords ?? []).some(
      (d) => d.timestamp === deathMs,
    );
}
