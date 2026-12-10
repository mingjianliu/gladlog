import type { MatchResult } from "./model";

export function matchResult(
  winningTeamId: number | null,
  playerTeamId: number | null
): MatchResult {
  if (winningTeamId === null || playerTeamId === null || winningTeamId === 255) {
    return "Unknown";
  }
  return winningTeamId === playerTeamId ? "Win" : "Lose";
}

/**
 * A Solo Shuffle lobby's whole-match result for the recorder (pipeline T619,
 * user ruling R172). The closing ARENA_MATCH_END names a winning team that
 * matches the recorder's round tally whenever it names one; when it names
 * none (-1: 208 of 746 r2100 lobbies, 206 of them 3-3 and 2 of them 4-2) the
 * team comparison read every such lobby as a loss. The recorder's own rounds
 * decide it then — more won than lost: Win, fewer: Lose — and a fully
 * decided 3-3 (all six rounds) is a Draw whatever the closing row says
 * (ruling R210: only 3-3 is a Draw). A lobby cut short with an even tally
 * (1-1 at EOF, 2-2) is no Draw: the closing row decides it if it names a
 * team, and with no winner on it — or with undecided rounds — it is
 * Unknown.
 */
export function shuffleResult(
  endWinningTeamId: number | null,
  playerTeamId: number | null,
  roundResults: readonly MatchResult[],
): MatchResult {
  const wins = roundResults.filter((r) => r === "Win").length;
  const losses = roundResults.filter((r) => r === "Lose").length;
  const decided =
    roundResults.length > 0 && wins + losses === roundResults.length;
  if (decided && wins === 3 && losses === 3) return "Draw";
  if (endWinningTeamId === -1) {
    if (!decided || wins === losses) return "Unknown";
    return wins > losses ? "Win" : "Lose";
  }
  return matchResult(endWinningTeamId, playerTeamId);
}

export function roundWinner(
  deaths: { destId: string }[],
  teamOf: (unitId: string) => number | null
): number | null {
  if (deaths.length === 0) {
    return null;
  }
  const firstDeath = deaths[0]!;
  const team = teamOf(firstDeath.destId);
  if (team === null || team === undefined) {
    return null;
  }
  return team === 0 ? 1 : team === 1 ? 0 : null;
}
