import {
  cdAvailableAt,
  cdMaybeAvailableAt,
  type IMajorCooldownInfo,
} from "@gladlog/analysis/src/utils/cooldowns";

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
 *   except 1 | 3 bursts of 468 | 88, 300, 765 (a fourth 1215 reading,
 *   49,136 in bdd3f01c, was the calibration script counting time of day
 *   across midnight; on absolute timestamps it peaks at 5 — codex
 *   85-claude-b-T377-1 #7);
 * - 1–2 s gaps peak higher in ordinary play (up to 449 on 605), so the gap
 *   floor is 3 s, and 80 rows per 100 ms separates the bursts from it.
 * The window is the 2 s after the first row past the gap: the f281cc6f
 * presses sit 1.73 s after it. A row inside it happened no earlier than the
 * last row before the gap (`stallFrom`), the earliest instant a reader may
 * place it at.
 */
export const STALL_MIN_GAP_MS = 3000;
/** gaps past this are between rounds / matches, not a stall */
export const STALL_MAX_GAP_MS = 60_000;
export const FLUSH_MIN_ROWS_PER_100MS = 80;
export const FLUSH_WINDOW_MS = 2000;

export interface FlushWindow {
  /** the last row before the stall: the earliest a flushed row happened */
  stallFrom: number;
  /** the first row past the stall */
  from: number;
  to: number;
}

/** The flush windows of one log (or one round's rows), in its own ms, from
 * every row's timestamp in file order. The rows of a window are counted in
 * time order, so a clock that steps back inside the burst does not stack two
 * groups into one 100 ms (codex 85-claude-b-T377-1 #2). Pass one round's
 * rows (`flushWindowsWithin`): the break between Solo Shuffle rounds is a
 * gap like any other (codex -1 #3). */
export function flushWindows(rowMs: readonly number[]): FlushWindow[] {
  const out: FlushWindow[] = [];
  for (let i = 1; i < rowMs.length; i++) {
    const gap = rowMs[i]! - rowMs[i - 1]!;
    if (gap < STALL_MIN_GAP_MS || gap > STALL_MAX_GAP_MS) continue;
    const from = rowMs[i]!;
    const to = from + FLUSH_WINDOW_MS;
    const inWin: number[] = [];
    for (let k = i; k < rowMs.length; k++) {
      const t = rowMs[k]!;
      if (t > to) break;
      if (t >= from) inWin.push(t);
    }
    inWin.sort((a, b) => a - b);
    let peak = 0;
    let lo = 0;
    for (let k = 0; k < inWin.length; k++) {
      while (inWin[k]! - inWin[lo]! > 100) lo++;
      peak = Math.max(peak, k - lo + 1);
    }
    if (peak >= FLUSH_MIN_ROWS_PER_100MS)
      out.push({ stallFrom: rowMs[i - 1]!, from, to });
  }
  return out;
}

/** `flushWindows` over the rows stamped in `[startMs, endMs]` only — one
 * round of a file that holds several. */
export function flushWindowsWithin(
  rowMs: readonly number[],
  startMs: number,
  endMs: number,
): FlushWindow[] {
  return flushWindows(rowMs.filter((t) => t >= startMs && t <= endMs));
}

/** The earliest instant a row stamped at `ms` can have happened: the stall's
 * start when it lies in a flush window, else `ms` itself. */
export function earliestPlausibleMs(
  windows: readonly FlushWindow[],
  ms: number,
): number {
  for (const w of windows) if (ms >= w.from && ms <= w.to) return w.stallFrom;
  return ms;
}

export const inFlush = (windows: readonly FlushWindow[], ms: number): boolean =>
  windows.some((w) => ms >= w.from && ms <= w.to);

/** Does the model's "impossible" for the press at `pt` rest on a press
 * stamped inside a log flush (pipeline T377, global2 call B)? Such a press
 * happened somewhere between the stall's start and its stamp, so each one
 * before `pt` — the unit's own and the shared pool's — is moved to the
 * earliest instant it can have happened (`earliestOf`, in round seconds)
 * and the model is asked again. Its spend is kept, never dropped (codex
 * 85-claude-b-T377-1 #1: a press 12 s before the next one even at its
 * earliest is still a lock; #6: the blocking spend can be a sibling's). */
export function anchoredOnFlushedPress(
  entry: IMajorCooldownInfo,
  pt: number,
  earliestOf: (t: number) => number,
): boolean {
  const before = entry.casts.filter((c) => c.timeSeconds < pt);
  const shared = (entry.sharedCasts ?? []).filter((c) => c.timeSeconds < pt);
  if (
    !before.some((c) => earliestOf(c.timeSeconds) < c.timeSeconds) &&
    !shared.some((c) => earliestOf(c.timeSeconds) < c.timeSeconds)
  )
    return false;
  // a free press keeps pointing at the press it rides on
  const moved = (t: number | undefined) =>
    t === undefined ? undefined : earliestOf(t);
  const shift = <
    C extends {
      timeSeconds: number;
      freeRecastOf?: number;
      freeRecastUntil?: number;
    },
  >(
    c: C,
  ): C => {
    const t = earliestOf(c.timeSeconds);
    return {
      ...c,
      timeSeconds: t,
      ...(c.freeRecastOf !== undefined
        ? { freeRecastOf: moved(c.freeRecastOf) }
        : {}),
      ...(c.freeRecastUntil !== undefined
        ? { freeRecastUntil: c.freeRecastUntil - (c.timeSeconds - t) }
        : {}),
    };
  };
  const byTime = (a: { timeSeconds: number }, b: { timeSeconds: number }) =>
    a.timeSeconds - b.timeSeconds;
  const earliest = {
    ...entry,
    casts: before
      .filter((c) => !c.timedAtLatest)
      .map(shift)
      .sort(byTime),
    sharedCasts: shared.map(shift).sort(byTime),
  };
  return (
    earliest.casts.length + earliest.sharedCasts.length === 0 ||
    cdAvailableAt(earliest, pt) ||
    cdMaybeAvailableAt(earliest, pt)
  );
}

/** round seconds → the earliest round second a row stamped then can have
 * happened at (`earliestPlausibleMs`) */
export function earliestRoundSecondsOf(
  flushes: readonly FlushWindow[],
  startMs: number,
): (t: number) => number {
  return (t) =>
    flushes.length
      ? (earliestPlausibleMs(flushes, startMs + t * 1000) - startMs) / 1000
      : t;
}
