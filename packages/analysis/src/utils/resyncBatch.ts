/**
 * resyncBatch.ts — the re-stating batch test (`isResyncBatchAt`) and its
 * sorted-instant helpers: a leaf module (parser-compat only), so a data table
 * can read the batch test without an import cycle (GH #179 batch 3c).
 * `hiddenPress.ts` re-exports every symbol.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

/** A re-stating batch: at least this many SPELL_AURA_APPLIED rows on the
 * unit in one millisecond (5f4142ec: 30; a press that applies several
 * auras at once — Deep Breath's five — stays under it). */
export const RESYNC_BATCH_MIN_APPLIED = 6;

/** One batch's rows can straddle a millisecond boundary (0284fcd9 r1 0:12:
 * ten rows at .108, five at .109, Tranquility among the second five). */
export const RESYNC_BATCH_SPAN_MS = 5;

// A proven press can share a batch with a replay of old auras. Preserve
// the veto if an application re-lists an observed live copy of any aura.
export function hasLiveRelist(actor: ICombatUnit, at: number) {
  const from = at - RESYNC_BATCH_SPAN_MS;
  const to = at + RESYNC_BATCH_SPAN_MS;
  const key = (row: ICombatUnit["auraEvents"][number]) => row.srcUnitId + "/" + row.spellId;
  const active = new Set<string>();
  for (const row of actor.auraEvents) {
    if (row.destUnitId !== actor.id || row.logLine.timestamp >= from) continue;
    const event = row.logLine.event;
    if (event === LogEvent.SPELL_AURA_APPLIED || event === LogEvent.SPELL_AURA_REFRESH)
      active.add(key(row));
    else if (event === LogEvent.SPELL_AURA_REMOVED) active.delete(key(row));
  }
  return actor.auraEvents.some(row =>
    row.destUnitId === actor.id && row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
    row.logLine.timestamp >= from && row.logLine.timestamp <= to && active.has(key(row)));
}

// Callers walk a single application until its first removal or refresh.
// Re-listing a still-live copy changes neither its origin nor its deadline.
type AuraRow = ICombatUnit["auraEvents"][number];
export function relistsLiveAura(
  holder: Pick<ICombatUnit, "id" | "auraEvents">,
  original: AuraRow,
  row: AuraRow,
  deadlineMs: number,
  casts: readonly ICombatUnit["spellCastEvents"][number][],
  pressId: string,
): boolean {
  const ms = row.logLine.timestamp;
  return row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
    row.spellId === original.spellId && row.srcUnitId === original.srcUnitId &&
    original.destUnitId === holder.id && row.destUnitId === holder.id &&
    ms > original.logLine.timestamp && ms < deadlineMs &&
    isResyncBatchAt(holder, ms) &&
    !casts.some(c => c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.spellId === pressId && c.logLine.timestamp > original.logLine.timestamp &&
      c.logLine.timestamp <= ms + RESYNC_BATCH_SPAN_MS);
}

/**
 * Is `ms` inside a batch that re-states `unit` after it was unseen —
 * `RESYNC_BATCH_MIN_APPLIED` APPLIED rows on it within
 * `RESYNC_BATCH_SPAN_MS`? An aura row in it is when the log showed the aura
 * again, not when it went up — `hiddenPressMs`' batch reading (codex
 * 20-F19-07: one helper, 0 disagreements with the inline count over 42,510
 * batch evaluations).
 */
export function isResyncBatchAt(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  ms: number,
): boolean {
  return resyncBatchWitnessAt(unit, ms) !== null;
}

/** The first instant at which the batch can be recognized from a live
 * prefix. Callers must still wait for the queried aura itself to arrive. */
export function resyncBatchWitnessAt(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  ms: number,
): number | null {
  const rows = unit.auraEvents;
  if (!rows || rows.length < RESYNC_BATCH_MIN_APPLIED) return null;
  // a non-finite instant never satisfies |t − ms| <= span (codex 20-F24-17
  // #1): the index holds the finite rows only
  if (!Number.isFinite(ms)) return null;
  const at = appliedOnSelfMs(rows, unit.id);
  // the index only narrows the rows; each is still read by the scan's own
  // test, so float edges (|0.2 − 5.2| is 5, 5.2 − 5 is not 0.2 — codex
  // 20-F24-17 #3) stay where they were. The 1 ms slack covers them.
  const hi = upperBound(at, ms + RESYNC_BATCH_SPAN_MS + 1);
  let n = 0;
  for (let i = lowerBound(at, ms - RESYNC_BATCH_SPAN_MS - 1); i < hi; i++)
    if (
      Math.abs(at[i]! - ms) <= RESYNC_BATCH_SPAN_MS &&
      ++n >= RESYNC_BATCH_MIN_APPLIED
    )
      return at[i]!;
  return null;
}

/** Performance only (the 2026-11-03 first-paint regression: a scan of the
 * whole stream per call made the aura-interval build quadratic — ×12 report
 * fixture, `isResyncBatchAt` 65 → 1,561 ms): the sorted instants of the
 * APPLIED rows on the holder itself (finite ones: no other row can count),
 * cached per stream array and holder.
 * Rebuilt when the array's length changes; a stream is never edited in
 * place at the same length. `test/restatedIndex.test.ts` holds it
 * to the plain scan. */
const appliedOnSelfCache = new WeakMap<
  object,
  { len: number; byId: Map<string, number[]> }
>();
function appliedOnSelfMs(
  rows: NonNullable<ICombatUnit["auraEvents"]>,
  unitId: string,
): number[] {
  let entry = appliedOnSelfCache.get(rows);
  if (!entry || entry.len !== rows.length) {
    entry = { len: rows.length, byId: new Map() };
    appliedOnSelfCache.set(rows, entry);
  }
  let at = entry.byId.get(unitId);
  if (!at) {
    at = [];
    for (const a of rows)
      if (
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        a.destUnitId === unitId &&
        Number.isFinite(a.logLine.timestamp)
      )
        at.push(a.logLine.timestamp);
    at.sort((x, y) => x - y);
    entry.byId.set(unitId, at);
  }
  return at;
}

/** first index whose value is >= x (sorted ascending) */
export function lowerBound(arr: readonly number[], x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** first index whose value is > x (sorted ascending) */
export function upperBound(arr: readonly number[], x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// An active buff carried across a re-entry may have been spent while
// hidden. A dispel or death ends the proof even without a REMOVED row.
// For a raw-line cut the caller supplies the clipped aura stream.
export function buffProofBroken(
  unit: ICombatUnit, spell: string, gained: number, through: number,
  restated: (from: number, to: number) => boolean, beforeLine?: number,
) {
  const inSlice = (r: { timestamp: number; lineIndex?: number }) =>
    r.timestamp >= gained && r.timestamp <= through &&
    (beforeLine === undefined || r.lineIndex == null || r.lineIndex < beforeLine);
  return restated(gained, through) || unit.deathRecords?.some(inSlice) ||
    unit.actionIn?.some(e => e.destUnitId === unit.id && e.extraSpellId === spell &&
      (e.logLine.event === LogEvent.SPELL_DISPEL || e.logLine.event === LogEvent.SPELL_STOLEN) &&
      inSlice(e.logLine)) || false;
}
