/**
 * A stored match's outcome for the recorder — one predicate for the stats
 * pages, the match list (day summary, row colour, result filter) and the
 * learning ledger's win flag (T652 review: the ledger read `result` alone
 * and wrote a 3-3 lobby stored as Lose before T619 as a loss). Moved here
 * from the renderer's dashboard.ts so the main process reads the same.
 */

/** The fields of a stored match meta the outcome reads (StoredMatchMeta, or
 * the subset of meta.json learning.ts parses). */
export interface OutcomeMeta {
  kind?: string;
  result: string;
  /** `undecided`: the log names no winner for that round (not a loss) */
  roundStats?: ReadonlyArray<{ win: boolean; undecided?: boolean }>;
}

export const isWin = (m: OutcomeMeta): boolean =>
  m.result.toLowerCase() === "win";
/** A drawn Solo Shuffle lobby (parser T619, ruling R172): the recorder went
 * 3-3. */
export const isDraw = (m: OutcomeMeta): boolean =>
  m.result.toLowerCase() === "draw";

/** Rounds for a shuffle lobby that has roundStats, the match otherwise — the
 * same unit as Dashboard.rateGames. */
export function rateOf(m: OutcomeMeta): {
  w: number;
  n: number;
  perRound: boolean;
} {
  if (m.kind === "shuffle" && m.roundStats && m.roundStats.length > 0) {
    return {
      w: m.roundStats.filter((r) => r.win).length,
      n: m.roundStats.length,
      perRound: true,
    };
  }
  // T620 (ruling R172): a drawn lobby with no rounds stored is 3 of 6
  if (m.kind === "shuffle" && isDraw(m)) return { w: 3, n: 6, perRound: true };
  return { w: isWin(m) ? 1 : 0, n: 1, perRound: false };
}

/** A Solo Shuffle lobby's round count. */
const SHUFFLE_ROUNDS = 6;

/** 1 / 0 / -1: won, even (a 3-3 lobby), lost. A shuffle lobby with six
 * DECIDED rounds is judged by them, and only 3 decided wins against 3
 * decided losses is even (ruling R210; B290 review #1: an undecided round
 * stored as a loss made 3-2-1 lobbies, given to the other team, read 3-3).
 * Otherwise — fewer rounds stored, or one the log names no winner for — the
 * parser's lobby result decides when it names one (Win / Lose / Draw: the
 * closing row's winner beats an incomplete tally, T620 review); with no
 * named result the rounds decide, and an even incomplete tally is no draw
 * (a 1-1 cut at EOF is not won: -1, like any unknown match). A shuffle with
 * no rounds stored, and every other match, reads its `result`. */
export function matchOutcome(m: OutcomeMeta): 1 | 0 | -1 {
  if (m.kind === "shuffle" && m.roundStats && m.roundStats.length > 0) {
    const w = m.roundStats.filter((r) => r.win).length;
    const l = m.roundStats.filter((r) => !r.win && !r.undecided).length;
    if (w + l === SHUFFLE_ROUNDS) return w > l ? 1 : w < l ? -1 : 0;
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
