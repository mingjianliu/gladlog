import { analysisDataEpoch } from "../data/ensure";

/**
 * Caches of readings that may have fallen back because a lazily loaded table
 * (`data/ensure.ts`: spell names, talents, hero talents) was not in yet.
 *
 * The app opens the newest match by itself at launch, so the report's first
 * derives race the background load. A per-unit cache that kept what it read
 * then went on serving it: a Holy Paladin with Unbreakable Spirit printed
 * `Divine Shield [300s]` instead of `[210s]` for as long as the match was
 * open (next-round-1230, TICKET-STALE-TALENT-READINGS).
 *
 * Every access first compares `analysisDataEpoch()` — all three tables, not
 * `analysisDataReady()`'s one — with the epoch the table was filled under,
 * and starts an empty one when it moved. Nothing is withheld from the cache
 * before the tables are in: the page draws then, and each reader rebuilding
 * the cooldown ledger would cost the first paint; and a table that failed to
 * load would switch caching off for good.
 *
 * `combatMemo` / `roundValue` carry the epoch in their fingerprints and need
 * none of this. A cache of log rows alone (an index by spell id, a sort)
 * reads no table and stays a plain `WeakMap`; `test/epochCacheRegistry.test.ts`
 * lists those, and a new module-level `WeakMap` must choose one or the other.
 *
 * These are functions, and neither asks for the epoch before its first use:
 * `data/ensure.ts` imports `utils/talents.ts`, so a module in that cycle may
 * create its cache before `ensure` has been evaluated.
 */
export type EpochWeakMap<K extends WeakKey, V> = Pick<
  WeakMap<K, V>,
  "get" | "set" | "has" | "delete"
>;

export function epochWeakMap<K extends WeakKey, V>(): EpochWeakMap<K, V> {
  let epoch: number | undefined;
  let map = new WeakMap<K, V>();
  const current = (): WeakMap<K, V> => {
    const now = analysisDataEpoch();
    if (now !== epoch) {
      epoch = now;
      map = new WeakMap();
    }
    return map;
  };
  const self: EpochWeakMap<K, V> = {
    get: (key) => current().get(key),
    has: (key) => current().has(key),
    delete: (key) => current().delete(key),
    set: (key, value) => {
      current().set(key, value);
      return self as WeakMap<K, V>;
    },
  };
  return self;
}

/** One value built on first use and kept for the session (an index by English
 * name), built again when a table has come in since. */
export function epochValue<T>(build: () => T): () => T {
  let kept: { epoch: number; value: T } | undefined;
  return () => {
    const epoch = analysisDataEpoch();
    if (kept?.epoch !== epoch) kept = { epoch, value: build() };
    return kept.value;
  };
}
