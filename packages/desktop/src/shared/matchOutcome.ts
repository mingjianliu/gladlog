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
  /** `roundStats` carries the `undecided` mark (stored from B290c on) */
  roundOutcomesMarked?: boolean;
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
 * The same reading from a stored meta's `roundStats`: a round marked
 * `undecided` (stored from B290c on) is undecided, `win` is a win, the rest
 * losses. `marked`: the meta was stored with the mark (its
 * `roundOutcomesMarked` flag, or a marked round) — a lobby stored before
 * the mark existed cannot tell an undecided round from a loss, and is read
 * as 0.3.2 read it (`matchOutcome`; user ruling 12-10, B290 review 3: no
 * inference from the completeness codes).
 */
export function storedRoundOutcomes(
  m: Pick<OutcomeMeta, "roundStats" | "roundOutcomesMarked">,
): {
  rounds: RoundOutcome[];
  marked: boolean;
} {
  const rs = m.roundStats ?? [];
  return {
    rounds: rs.map((r) =>
      r.undecided === true ? "undecided" : r.win ? "win" : "loss",
    ),
    marked:
      m.roundOutcomesMarked === true || rs.some((r) => r.undecided === true),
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

/** 1 / 0 / -1: won, even (a 3-3 lobby), lost.
 *
 * A shuffle lobby whose rounds carry the `undecided` mark (B290c on) is
 * judged by exactly six stored rounds, all decided, split 3-3 for even
 * (ruling R210; B290 review #1 and #3); otherwise the parser's lobby result
 * decides when it names one (Win / Lose / Draw: the closing row's winner
 * beats an incomplete tally, T620 review), and with none an even tally is
 * not won (-1).
 *
 * A lobby stored without the mark is read as 0.3.2 read it — by its stored
 * rounds, wins against the rest (user ruling 12-10, B290 review 3: nothing
 * reads worse than before; an old 4-2 stored Lose stays a win, an old
 * decided 3-3 stored Lose stays even). A shuffle with no rounds stored, and
 * every other match, reads its `result`. */
export function matchOutcome(m: OutcomeMeta): 1 | 0 | -1 {
  if (m.kind === "shuffle" && m.roundStats && m.roundStats.length > 0) {
    const { rounds, marked } = storedRoundOutcomes(m);
    const w = rounds.filter((r) => r === "win").length;
    const l = rounds.filter((r) => r === "loss").length;
    // stored before the mark: 0.3.2's reading, by the rounds
    if (!marked) return w > l ? 1 : w < l ? -1 : 0;
    if (rounds.length === SHUFFLE_ROUNDS && w + l === SHUFFLE_ROUNDS)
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
