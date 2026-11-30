/**
 * Recording-client stalls (pipeline T377, global2 call B): the client stops
 * writing the log for seconds, then flushes the backlog in a burst, and the
 * rows of that burst carry the time they were WRITTEN, not the time they
 * happened (f281cc6f round 4: no row for 15.7 s, then ~1,650 rows in
 * 0.3 s; a Volley and a Blinding Light press stamped inside it read as
 * pressed early on their next use). A press stamped inside a flush is an
 * undated anchor in the recast scan (`cooldownRecastScan`); the product's
 * printed times stay as stamped.
 *
 * Thresholds from the corpus distribution (max rows in any 100 ms within 2 s
 * after a row gap of 1–60 s, 605 | 1215, 6,136 | 5,784 gaps):
 * - gaps of 3 s or more resume at p99 35–44 rows per 100 ms, at most 47,
 *   except 1 | 4 bursts of 468 | 88, 300, 765, 49,136;
 * - 1–2 s gaps peak higher in ordinary play (up to 449 on 605), so the gap
 *   floor is 3 s, and 80 rows per 100 ms separates the bursts from it.
 * The window is the 2 s after the first row past the gap: the f281cc6f
 * presses sit 1.73 s after it.
 */
export const STALL_MIN_GAP_MS = 3000;
/** gaps past this are between rounds / matches, not a stall */
export const STALL_MAX_GAP_MS = 60_000;
export const FLUSH_MIN_ROWS_PER_100MS = 80;
export const FLUSH_WINDOW_MS = 2000;

/** The flush windows of one log, `[from, to]` in its own ms, from every
 * row's timestamp in file order. */
export function flushWindows(
  rowMs: readonly number[],
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 1; i < rowMs.length; i++) {
    const gap = rowMs[i]! - rowMs[i - 1]!;
    if (gap < STALL_MIN_GAP_MS || gap > STALL_MAX_GAP_MS) continue;
    const from = rowMs[i]!;
    const to = from + FLUSH_WINDOW_MS;
    let peak = 0;
    let lo = i;
    for (let k = i; k < rowMs.length && rowMs[k]! <= to; k++) {
      while (rowMs[k]! - rowMs[lo]! > 100) lo++;
      peak = Math.max(peak, k - lo + 1);
    }
    if (peak >= FLUSH_MIN_ROWS_PER_100MS) out.push([from, to]);
  }
  return out;
}

export const inFlush = (
  windows: ReadonlyArray<readonly [number, number]>,
  ms: number,
): boolean => windows.some(([a, b]) => ms >= a && ms <= b);
