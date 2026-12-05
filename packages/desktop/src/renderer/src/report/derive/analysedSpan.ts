/**
 * Where the analysed round ends, for the report UI (pipeline T507; user
 * rulings R125 / R131 / R137): the first death that is no trade, or a
 * player leaving the arena — `combatUpToRoundOver`, the one producer the
 * prompt, the candidate menu and the AI packs are cut by. The cards read
 * the round as logged and use this to MARK what lies after the end (event
 * cards) or to rate over the analysed span (per-minute numbers).
 */
import { combatUpToRoundOver, cutOfRound } from "@gladlog/analysis";

import { toLegacySafe } from "./legacySource";
import type { ReportSource } from "./types";

export interface AnalysedSpan {
  /** seconds from the round's start to its analysed end */
  endS: number;
  /** seconds from the round's start to the end of its log */
  loggedEndS: number;
  why: "death" | "leave";
}

/** The round's analysed span when it ends before its log does; undefined
 * for a round read to its logged end (and for a source that cannot be
 * converted — the cards then show the round as logged). */
export function analysedSpan(source: ReportSource): AnalysedSpan | undefined {
  try {
    const legacy = toLegacySafe(source);
    const cut = cutOfRound(combatUpToRoundOver(legacy));
    if (!cut) return undefined;
    return {
      endS: (cut.atMs - legacy.startTime) / 1000,
      loggedEndS: (cut.loggedEndMs - legacy.startTime) / 1000,
      why: cut.why,
    };
  } catch {
    return undefined;
  }
}

/** `analysedSpan`'s end alone. */
export function analysedEndSeconds(source: ReportSource): number | undefined {
  return analysedSpan(source)?.endS;
}

/**
 * Is this logged death outside the analysed round? Asked of the cut round
 * itself, not of the second: two deaths of one millisecond can fall either
 * side of the end by their log line (branch review 85-tk-L3-T507-1 #3 — the
 * cut kept the first, the card of the second still coached). Always false
 * for a round read to its logged end.
 */
export function deathOutsideAnalysedRound(
  source: ReportSource,
): (unitId: string, deathMs: number) => boolean {
  try {
    const round = combatUpToRoundOver(toLegacySafe(source));
    if (!cutOfRound(round)) return () => false;
    const units = round.units as Record<
      string,
      { deathRecords?: Array<{ timestamp: number }> } | undefined
    >;
    return (unitId, deathMs) =>
      !(units[unitId]?.deathRecords ?? []).some((d) => d.timestamp === deathMs);
  } catch {
    return () => false;
  }
}
