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

/** the step at which a flushed spend's placement is searched (s) */
const PLACE_STEP_S = 0.01;

/** Does the model's "impossible" for the press at `pt` rest on a press
 * stamped inside a log flush (pipeline T377, global2 call B)? Such a press
 * happened somewhere between the stall's start and its stamp. Each one
 * before `pt` — the unit's own and the shared pool's — is placed at the
 * earliest instant in that span where the model allows it given the spends
 * before it, in stamp order; its spend is kept, never dropped (codex
 * 85-claude-b-T377-1 #1 #6). The placement must be possible: every spend
 * the model allows in the stamped history must stay allowed after it, and
 * a flushed spend no instant allows stays at its stamp (-2 #1). A free
 * recast and the press it stands on (`freeRecast`, `freeRecastOf`,
 * `freeRecastUntil`) stay where they are: their deadlines are tied to each
 * other (-2 #2). Only then is the model asked about `pt`. */
export function anchoredOnFlushedPress(
  entry: IMajorCooldownInfo,
  pt: number,
  earliestOf: (t: number) => number,
): boolean {
  type Cast = IMajorCooldownInfo["casts"][number];
  const freeAnchors = new Set(
    entry.casts
      .filter((c) => c.freeRecastOf !== undefined)
      .map((c) => c.freeRecastOf!),
  );
  const pinned = (c: Cast) =>
    !!c.freeRecast ||
    c.freeRecastUntil !== undefined ||
    freeAnchors.has(c.timeSeconds);
  type Item = { c: Cast; own: boolean; t: number };
  const items: Item[] = [
    ...entry.casts
      .filter((c) => c.timeSeconds < pt && !c.timedAtLatest)
      .map((c) => ({ c, own: true, t: c.timeSeconds })),
    ...(entry.sharedCasts ?? [])
      .filter((c) => c.timeSeconds < pt)
      .map((c) => ({ c, own: false, t: c.timeSeconds })),
  ].sort((x, y) => x.t - y.t);
  const movable = (it: Item) =>
    earliestOf(it.c.timeSeconds) < it.c.timeSeconds && !pinned(it.c);
  if (!items.some(movable)) return false;
  // a spend's history is the spends before it in stamp order, whatever
  // their placed instants: a flushed spend placed at the stall's start ties
  // with the row before the stall, which still came first (codex
  // 85-claude-b-T377-3 #1). Rows before a flush are never later than its
  // stall start, so placement keeps the order.
  const at = (x: Item): Cast => ({ ...x.c, timeSeconds: x.t });
  const entryOf = (hist: Item[]) => ({
    ...entry,
    casts: hist.filter((x) => x.own).map(at),
    sharedCasts: hist.filter((x) => !x.own).map(at),
  });
  const allowed = (hist: Item[], t: number) => {
    const e = entryOf(hist);
    return (
      e.casts.length + e.sharedCasts.length === 0 ||
      cdAvailableAt(e, t) ||
      cdMaybeAvailableAt(e, t)
    );
  };
  // which spends the stamped history allows
  const allowedStamped = items.map((it, i) => allowed(items.slice(0, i), it.t));
  const placed = items.map((it) => ({ ...it }));
  for (let i = 0; i < placed.length; i++) {
    const it = placed[i]!;
    if (!movable(it)) continue;
    const stamp = it.c.timeSeconds;
    const from = Math.max(earliestOf(stamp), i ? placed[i - 1]!.t : -Infinity);
    for (let t = from; t < stamp; t += PLACE_STEP_S)
      if (allowed(placed.slice(0, i), t)) {
        it.t = t;
        break;
      }
  }
  // the placement must not make a spend impossible that was possible
  for (let i = 0; i < placed.length; i++)
    if (allowedStamped[i] && !allowed(placed.slice(0, i), placed[i]!.t))
      return false;
  const e = entryOf(placed);
  return (
    e.casts.length + e.sharedCasts.length === 0 ||
    cdAvailableAt(e, pt) ||
    cdMaybeAvailableAt(e, pt)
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
