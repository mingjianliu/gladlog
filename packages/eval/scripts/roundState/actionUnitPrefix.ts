import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

// Clip the combat evidence before invoking an analysis reader that normally
// sees the whole round. Keep same-millisecond rows out of the prefix.
function rowTime(row: {
  timestamp?: number;
  logLine?: { timestamp?: number };
}) {
  return row?.logLine?.timestamp ?? row?.timestamp ?? Infinity;
}

type TimedRow = Parameters<typeof rowTime>[0];
const rowLists = new WeakMap<
  ICombatUnit,
  Array<{ key: string; rows: TimedRow[]; ordered: boolean }>
>();
export function prefixUnit(unit: ICombatUnit, beforeMs: number): ICombatUnit {
  let lists = rowLists.get(unit);
  if (!lists) {
    lists = Object.entries(unit).flatMap(([key, rows]) =>
      Array.isArray(rows)
        ? [
            {
              key,
              rows,
              ordered: rows.every(
                (row, i) => !i || rowTime(rows[i - 1]) <= rowTime(row),
              ),
            },
          ]
        : [],
    );
    rowLists.set(unit, lists);
  }
  const result = { ...unit };
  for (const { key, rows, ordered } of lists) {
    let clipped: TimedRow[];
    if (!ordered) clipped = rows.filter((row) => rowTime(row) < beforeMs);
    else {
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rowTime(rows[mid]!) < beforeMs) lo = mid + 1;
        else hi = mid;
      }
      clipped = lo === rows.length ? rows : rows.slice(0, lo);
    }
    (result as unknown as Record<string, unknown>)[key] = clipped;
  }
  return result;
}

// Common snapshots are reused across actors and spells. Retaining a whole
// round for every sample would keep all of its event arrays and ledger caches.
const snapshots = new WeakMap<
  AtomicArenaCombat,
  Map<number, AtomicArenaCombat>
>();
export function prefixCombat(combat: AtomicArenaCombat, beforeMs: number) {
  let cache = snapshots.get(combat);
  if (!cache) snapshots.set(combat, (cache = new Map()));
  const cached = cache.get(beforeMs);
  if (cached) return cached;
  const units = Object.fromEntries(
    Object.entries(combat.units).map(([id, unit]) => [
      id,
      prefixUnit(unit, beforeMs),
    ]),
  );
  const endTime = beforeMs - 1;
  const prefix = {
    ...combat,
    endTime,
    durationInSeconds: (endTime - combat.startTime) / 1000,
    units,
    rawLines: [],
  };
  cache.set(beforeMs, prefix);
  if (cache.size > 16) cache.delete(cache.keys().next().value!);
  return prefix;
}
