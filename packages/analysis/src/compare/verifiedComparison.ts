import type { ReferenceCell } from "./corpusTypes";

export interface PerDim {
  key: string;
  value: number | null;
  p10: number;
  p50: number;
  p90: number;
  percentile: number;
  verdict: string;
}
export interface VerifiedComparison {
  dims: PerDim[];
  facts: Record<string, string>;
  /** metrics left out because the corpus counts them another way, each with
   * the number of `dims` before its place — the panel says so there. Never in
   * `facts`: the commentary does not mention them. */
  pending: Array<{ key: string; at: number }>;
}

/**
 * Piecewise-linear percentile from the 3 stored anchors; clamped to [10,90].
 * Assumes p10 ≤ p50 ≤ p90 — always true from the corpus builder (percentiles of
 * ascending-sorted values), including lower-is-better metrics (the distribution
 * is not inverted; only the value's meaning is).
 */
export function percentileRank(
  value: number,
  d: { p10: number; p50: number; p90: number },
): number {
  // At the median → 50, checked FIRST so a value sitting on a degenerate/sparse
  // clump (e.g. value=0 when p10=p50=0) reads "mid-pack", not "bottom quartile".
  if (value === d.p50) return 50;
  if (value <= d.p10) return 10;
  if (value >= d.p90) return 90;
  if (value < d.p50) {
    const t = (value - d.p10) / (d.p50 - d.p10 || 1);
    return 10 + t * 40;
  }
  const t = (value - d.p50) / (d.p90 - d.p50 || 1);
  return 50 + t * 40;
}

// Direction-neutral rank band. Uses "higher/lower than most" rather than
// "top/bottom quartile" so a high-is-bad metric (e.g. reactionLatency) doesn't
// read as praise — it states where the VALUE sits, letting the reader judge.
function verdictFor(percentile: number): string {
  if (percentile < 25) return "lower than most of your cohort";
  if (percentile > 75) return "higher than most of your cohort";
  return "around the cohort median";
}

/** A cohort metric as the player reads it: in the comparison's prose (its facts)
 * and in the panel's rows and hover texts. Two decimals; a number they would
 * turn into 0.00 keeps two significant digits instead. */
export function fmtCohortValue(n: number): string {
  if (Number.isInteger(n)) return String(n);
  const two = n.toFixed(2);
  return Number(two) === 0 ? n.toPrecision(2) : two;
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

export function verifiedComparison(
  metrics: Record<string, number | null>,
  cell: ReferenceCell,
  /** metrics the cell's corpus counts another way (`incomparableMetrics`) */
  skip: ReadonlySet<string> = new Set(),
): VerifiedComparison {
  const dims: PerDim[] = [];
  const facts: Record<string, string> = {};
  const pending: VerifiedComparison["pending"] = [];
  for (const [key, dist] of Object.entries(cell.metrics)) {
    const value = metrics[key];
    if (typeof value !== "number" || Number.isNaN(value)) continue;
    // No cohort samples for this dim → the p10/p50/p90 are all 0 (empty pool),
    // so any comparison is bogus. Skip it rather than show a fake percentile.
    if (!dist || dist.n === 0) continue;
    if (skip.has(key)) {
      pending.push({ key, at: dims.length });
      continue;
    }
    const percentile = Math.round(percentileRank(value, dist));
    const verdict = verdictFor(percentile);
    dims.push({
      key,
      value,
      p10: dist.p10,
      p50: dist.p50,
      p90: dist.p90,
      percentile,
      verdict,
    });
    facts[key] = fmtCohortValue(value);
    facts[`${key}.cohortMedian`] = fmtCohortValue(dist.p50);
    facts[`${key}.p10`] = fmtCohortValue(dist.p10);
    facts[`${key}.p90`] = fmtCohortValue(dist.p90);
    facts[`${key}.percentile`] = ordinal(percentile); // "10th" — the LLM adds "percentile"
    facts[`${key}.verdict`] = verdict;
  }
  return { dims, facts, pending };
}
