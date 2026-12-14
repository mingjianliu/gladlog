/**
 * The item of a timestamp-sorted array nearest to `targetTimestamp`.
 *
 * Ties are resolved by a fixed rule, never by which index a bisection happens
 * to visit (GH #100, user ruling 2026-09-23):
 *  1. equal distance on both sides → the EARLIER timestamp;
 *  2. several items at the chosen timestamp → the LAST one in array order.
 *
 * Rule 2 is what the HP / resource samplers mean by "the state at that
 * instant". The advanced log attaches a snapshot to every event line, so one
 * 0.1 ms stamp can carry several — e.g. a DoT tick line at 88 % then a heal
 * line at 90 % — and the game writes lines in the order it processed them.
 * The last line is the state after everything at that instant. The parser
 * keeps line order (records are collected in order, the compat sort is
 * stable), so array order is log order.
 *
 * Before this rule the pick among equals depended on array position: one
 * extra unrelated sample anywhere shifted the bisection path and flipped the
 * rendered HP (3.03 % of player `[STATE]` grid readings on a 57-file slice,
 * spread up to 48 pp — `packages/eval/scripts/hpTieScan.ts`).
 *
 * `arr` must be sorted ascending by `keyFn`.
 */
export function binarySearchClosest<T>(
  arr: T[],
  targetTimestamp: number,
  keyFn: (item: T) => number,
): T | null {
  if (arr.length === 0) {
    return null;
  }

  // First index whose key is >= target.
  let low = 0;
  let high = arr.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (keyFn(arr[mid]) < targetTimestamp) low = mid + 1;
    else high = mid;
  }

  // `low - 1` is already the last item of its timestamp (everything from
  // `low` on is later). `low` is the FIRST of its timestamp, so walk to the
  // last.
  const before = low - 1;
  let after = low;
  if (after < arr.length) {
    const t = keyFn(arr[after]);
    while (after + 1 < arr.length && keyFn(arr[after + 1]) === t) after++;
  }

  if (before < 0) return arr[after];
  if (after >= arr.length) return arr[before];
  const dBefore = targetTimestamp - keyFn(arr[before]);
  const dAfter = keyFn(arr[after]) - targetTimestamp;
  return dAfter < dBefore ? arr[after] : arr[before];
}

/** First index of ascending-sorted `sorted` whose value is strictly greater
 * than `target`; `sorted.length` when none is. */
export function upperBound(sorted: readonly number[], target: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sorted[mid] <= target) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Index at a timestamp boundary in a sorted stream. With after=true,
 * the boundary follows every equal-time row; otherwise it precedes them. */
export function sampleBoundary<T>(
  rows: readonly T[],
  ms: number,
  timeOf: (row: T) => number,
  after = false,
): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const time = timeOf(rows[mid]!);
    if (time < ms || (after && time === ms)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First row strictly after ms in a time-ordered stream. Equal-time rows
 * retain their original event order. */
export function firstSampleAfter<T extends { timestamp: number }>(
  rows: readonly T[],
  ms: number,
  timeOf: (row: T) => number = (row) => row.timestamp,
) {
  return sampleBoundary(rows, ms, timeOf, true);
}

/** Raw position and event-density readers need the first row of the
 * nearest timestamp. A tie between timestamps goes to the earlier one.
 * Do not use for a frame's end-of-millisecond HP. */
export function nearestFirstSample<T extends { timestamp: number }>(
  rows: readonly T[],
  ms: number,
  next = firstSampleAfter(rows, ms),
): T | undefined {
  let prev = next - 1;
  const past = rows[prev],
    future = rows[next];
  if (!past || (future && future.timestamp - ms < ms - past.timestamp))
    return future;
  while (prev > 0 && rows[prev - 1]!.timestamp === past.timestamp) prev--;
  return rows[prev];
}
