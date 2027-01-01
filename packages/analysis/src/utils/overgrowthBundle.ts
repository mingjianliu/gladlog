/**
 * The Rejuvenation row of an Overgrowth bundle — no press of the druid's
 * (pipeline T649, ruling R204).
 *
 * Nature's Swiftness gives a Restoration Druid the Overgrowth buff 1301989;
 * the next Regrowth or Incarnation: Tree of Life press spends it and puts
 * the bundle's heals over time on a target. Where that target already has
 * Rejuvenation the bundle writes a SPELL_CAST_SUCCESS of its own —
 * "Rejuvenation (Germination)" 155777, now and then "Rejuvenation" 774 —
 * 1–4 ms ahead of the press's own row, in the millisecond the buff leaves.
 * No DB2 trigger edge names it (scripted), so `PRESS_TRIGGERED_CAST_IDS`
 * cannot see it.
 *
 * 4da68e83 r2 0:28: Mind Freeze on Cyclone, a 3.0 s Nature lock; 67 ms later
 * a Tree of Life press (Physical, never locked) spent Overgrowth and its
 * Germination row was read as the Nature cast that proved the lock over —
 * the druid's next Nature cast is 3.001 s after the kick.
 *
 * 605 | 1215 (`t649Count`, job T649-3): 183 | 466 Overgrowth removals;
 * Rejuvenation / Germination rows within 5 ms of one, beside another press
 * within 10 ms: 67 | 144 (Regrowth 55 | 140, Tree of Life 12 | 4). The 9 | 3
 * rows at a removal with no other press beside them stay presses: nothing
 * in the log says which press spent the buff there.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

/** The buff Nature's Swiftness leaves for the next Regrowth / Tree of Life
 * press. */
export const OVERGROWTH_BUFF_ID = "1301989";
/** The bundle's own cast rows: Rejuvenation (Germination) and Rejuvenation. */
export const OVERGROWTH_BUNDLE_CAST_IDS: ReadonlySet<string> = new Set([
  "155777",
  "774",
]);
/** The presses that spend the buff: Regrowth and Incarnation: Tree of Life.
 * Every bundle row of the count had one of the two beside it (job T649-3);
 * another row beside it (a trinket, an off-GCD button) proves no bundle. */
export const OVERGROWTH_SPENDING_PRESS_IDS: ReadonlySet<string> = new Set([
  "8936",
  "33891",
]);
/** How far the bundle's row sits from the buff's removal (ms). */
export const OVERGROWTH_BUNDLE_ROW_MS = 5;
/** How far after the bundle's row the press that spent the buff is logged
 * (ms); before it, `OVERGROWTH_BUNDLE_ROW_MS`. */
export const OVERGROWTH_BUNDLE_PRESS_MS = 10;

/** When the unit's own Overgrowth buff left it (ms timestamps). */
export function overgrowthSpentMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
): number[] {
  return (unit.auraEvents ?? [])
    .filter(
      (a) =>
        a.spellId === OVERGROWTH_BUFF_ID &&
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        a.srcUnitId === unit.id &&
        a.destUnitId === unit.id,
    )
    .map((a) => a.logLine.timestamp);
}

/**
 * Is this SPELL_CAST_SUCCESS row the Rejuvenation an Overgrowth bundle
 * wrote: a 155777 / 774 row within `OVERGROWTH_BUNDLE_ROW_MS` of the unit's
 * Overgrowth buff leaving, with the press that spent it — a Regrowth or
 * Tree of Life row of the unit (`OVERGROWTH_SPENDING_PRESS_IDS`) — beside it? `rows` are the unit's SUCCESS rows,
 * `spentMs` is `overgrowthSpentMs(unit)`.
 */
export function isOvergrowthBundleRow<
  T extends { spellId?: string; logLine: { timestamp: number } },
>(e: T, rows: readonly T[], spentMs: readonly number[]): boolean {
  if (!e.spellId || !OVERGROWTH_BUNDLE_CAST_IDS.has(e.spellId)) return false;
  const t = e.logLine.timestamp;
  if (!spentMs.some((s) => Math.abs(s - t) <= OVERGROWTH_BUNDLE_ROW_MS))
    return false;
  return rows.some((o) => {
    if (o === e || !o.spellId || !OVERGROWTH_SPENDING_PRESS_IDS.has(o.spellId))
      return false;
    const d = o.logLine.timestamp - t;
    return d >= -OVERGROWTH_BUNDLE_ROW_MS && d <= OVERGROWTH_BUNDLE_PRESS_MS;
  });
}

/**
 * The unit's own Overgrowth bundle rows (`isOvergrowthBundleRow` over its
 * SPELL_CAST_SUCCESS rows) — for a reader that counts or lists the unit's
 * presses (pipeline T674, codex research candres-1 C1: 4da68e83 r2, the
 * Germination row Tree of Life's bundle wrote at 0:28.172 was the twelfth
 * Rejuvenation that tipped the healer cast fold into `(x12 over 79s)`).
 */
export function overgrowthBundleRowsOf<
  T extends { spellId?: string; logLine: { timestamp: number; event?: string } },
>(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  casts: readonly T[],
  throughMs = Infinity,
): ReadonlySet<T> {
  const spent = overgrowthSpentMs(unit).filter((ms) => ms <= throughMs);
  if (spent.length === 0) return new Set();
  const rows = casts.filter(
    (c) => c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && c.logLine.timestamp <= throughMs,
  );
  return new Set(rows.filter((c) => isOvergrowthBundleRow(c, rows, spent)));
}
