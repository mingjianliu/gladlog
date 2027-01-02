import type {
  CoachLedger,
  CoachMoment,
  CoachRound,
} from "../../../shared/globalCoach";

export type Placed = CoachMoment & { round: CoachRound };

/** The newest match first, then in the order they happened. */
export function placeMoments(
  moments: readonly CoachMoment[],
  ledger: CoachLedger,
): Placed[] {
  return moments
    .flatMap((m): Placed[] => {
      const round = ledger.rounds[m.r - 1];
      return round ? [{ ...m, round }] : [];
    })
    .sort(
      (a, b) =>
        b.round.matchStartMs - a.round.matchStartMs ||
        a.round.roundIndex - b.round.roundIndex ||
        a.tS - b.tS,
    );
}

/** A row per match, a cell per round with the indexes of its moments. */
export function gridRows(placed: readonly Placed[]) {
  const byMatch = new Map<string, { round: CoachRound; cells: number[][] }>();
  placed.forEach((m, i) => {
    const row = byMatch.get(m.round.matchId) ?? {
      round: m.round,
      cells: Array.from({ length: m.round.roundsInMatch }, () => []),
    };
    row.cells[m.round.roundIndex]?.push(i);
    byMatch.set(m.round.matchId, row);
  });
  return [...byMatch.values()];
}

/** How strongly a cell is coloured. */
export const heat = (n: number) => Math.min(3, n);
