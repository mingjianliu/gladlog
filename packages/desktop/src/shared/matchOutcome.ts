/**
 * A stored match's outcome for the recorder — one predicate for the stats
 * pages, the match list (day summary, row colour, result filter) and the
 * learning ledger's win flag (T652 review: the ledger read `result` alone
 * and wrote a 3-3 lobby stored as Lose before T619 as a loss). Moved here
 * from the renderer's dashboard.ts so the main process reads the same.
 */

import { roundWin } from "./roundOffsets";

/** One stored round as meta.json holds it (`StoredMatchMeta.roundStats`). */
export interface StoredRound {
  win: boolean;
  /** the log names no winner for the round (not a loss; B290c) */
  undecided?: boolean;
  /** the round's enemy specs; empty when the round had no player team */
  enemySpecIds?: readonly number[];
}

/** The fields of a stored match meta the outcome reads (StoredMatchMeta, or
 * the subset of meta.json learning.ts parses). */
export interface OutcomeMeta {
  kind?: string;
  result: string;
  roundStats?: ReadonlyArray<StoredRound>;
  /** the parser's completeness codes (`round-no-winner`: a round closed
   * with no decisive death); absent on rows stored before they existed */
  structuralIssues?: readonly string[];
}

/** A shuffle round's outcome for the recorder. */
export type RoundOutcome = "win" | "loss" | "undecided";

/**
 * The one reading of "did the recorder win this round" (B290 review 2: an
 * undecided round is no loss). From a parsed round: `roundWin` — no winner
 * on the round, or no player team, is undecided.
 */
export function roundOutcomeOf(r: {
  winningTeamId?: number | null;
  playerTeamId?: number | null;
}): RoundOutcome {
  const won = roundWin(r);
  return won === null ? "undecided" : won ? "win" : "loss";
}

/**
 * The same reading from a stored meta's `roundStats`, re-derived on load:
 * a round marked `undecided` (B290c and later) is undecided; `win` is a win.
 * Rows stored before the mark existed wrote an undecided round as
 * `win: false`: their `false` is a certain loss only when the meta's own
 * completeness codes say every round had a winner (`structuralIssues`
 * present without `round-no-winner`). Otherwise `lossesCertain` is false —
 * the losses may hide undecided rounds, and readers keep the old
 * (pre-mark) reading, which never makes a draw of them.
 */
export function storedRoundOutcomes(
  m: Pick<OutcomeMeta, "roundStats" | "structuralIssues">,
): { rounds: RoundOutcome[]; lossesCertain: boolean } {
  const rs = m.roundStats ?? [];
  const marked = rs.some((r) => r.undecided === true);
  const lossesCertain =
    marked ||
    (m.structuralIssues !== undefined &&
      !m.structuralIssues.includes("round-no-winner"));
  return {
    rounds: rs.map((r) =>
      r.undecided === true ? "undecided" : r.win ? "win" : "loss",
    ),
    lossesCertain,
  };
}

export const isWin = (m: OutcomeMeta): boolean =>
  m.result.toLowerCase() === "win";
/** A drawn Solo Shuffle lobby (parser T619, ruling R172): the recorder went
 * 3-3. */
export const isDraw = (m: OutcomeMeta): boolean =>
  m.result.toLowerCase() === "draw";

/** Rounds for a shuffle lobby that has roundStats, the match otherwise — the
 * same unit as Dashboard.rateGames. A shuffle counts its decided rounds
 * (`storedRoundOutcomes`: 3W / 2L / 1 undecided is 3 of 5, B290 review 2). */
export function rateOf(m: OutcomeMeta): {
  w: number;
  n: number;
  perRound: boolean;
} {
  if (m.kind === "shuffle" && m.roundStats && m.roundStats.length > 0) {
    const { rounds } = storedRoundOutcomes(m);
    return {
      w: rounds.filter((r) => r === "win").length,
      n: rounds.filter((r) => r !== "undecided").length,
      perRound: true,
    };
  }
  // T620 (ruling R172): a drawn lobby with no rounds stored is 3 of 6
  if (m.kind === "shuffle" && isDraw(m)) return { w: 3, n: 6, perRound: true };
  return { w: isWin(m) ? 1 : 0, n: 1, perRound: false };
}

/** A Solo Shuffle lobby's round count. */
const SHUFFLE_ROUNDS = 6;

/** 1 / 0 / -1: won, even (a 3-3 lobby), lost. A shuffle lobby with exactly
 * six stored rounds, all DECIDED with certainty (`storedRoundOutcomes`), is
 * judged by them, and only 3 decided wins against 3 decided losses is even
 * (ruling R210; B290 review #1 and #3: an undecided round stored as a loss,
 * or a seventh stored round, made a lobby given to the other team read
 * 3-3). Otherwise — fewer or more rounds, an undecided one, or a pre-mark
 * row whose losses may hide one — the parser's lobby result decides when it
 * names one (Win / Lose / Draw: the closing row's winner beats an
 * incomplete tally, T620 review); with no named result the rounds decide,
 * and an even tally is no draw (a 1-1 cut at EOF is not won: -1, like any
 * unknown match). A shuffle with no rounds stored, and every other match,
 * reads its `result`. */
export function matchOutcome(m: OutcomeMeta): 1 | 0 | -1 {
  if (m.kind === "shuffle" && m.roundStats && m.roundStats.length > 0) {
    const { rounds, lossesCertain } = storedRoundOutcomes(m);
    const w = rounds.filter((r) => r === "win").length;
    const l = rounds.filter((r) => r === "loss").length;
    if (
      lossesCertain &&
      rounds.length === SHUFFLE_ROUNDS &&
      w + l === SHUFFLE_ROUNDS
    )
      return w > l ? 1 : w < l ? -1 : 0;
    const res = m.result.toLowerCase();
    if (res === "win") return 1;
    if (res === "draw") return 0;
    if (res === "lose" || res === "loss") return -1;
    return w > l ? 1 : -1;
  }
  const r = rateOf(m);
  if (!r.perRound) return r.w ? 1 : -1;
  const l = r.n - r.w;
  return r.w > l ? 1 : r.w < l ? -1 : 0;
}
