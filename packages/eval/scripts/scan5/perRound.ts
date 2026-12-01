/* eslint-disable @typescript-eslint/no-explicit-any -- the checks walk the untyped legacy parse objects */
/**
 * scan5/perRound.ts — a producer extractor's whole-round result, computed
 * once per round and handed to every module and owner context that reads
 * it (pipeline T404). `verify/rounds.ts` builds a round's legacy match once
 * and shares it, with its `players`, between the owners' contexts; the
 * memo is keyed on that object, so it lives as long as the round does.
 *
 * Before this, extractKillAttempts ran in killAttemptFacts, fact10 and t231
 * for the same side of the same round, extractOffListPresses in t40 and
 * t143, and t255 re-ran analyzePlayerCCAndTrinket / enemyDefensiveEvents
 * for every tagged line of a unit. The readers only read the results (they
 * filter, find and map into fresh arrays), so one result serves them all.
 * A throw is kept too and re-thrown to every reader, as each would have hit
 * it on its own.
 *
 * The time moves with the work: `timing.txt` charges a shared extractor to
 * whichever module asks for it first in the round.
 */
import { extractKillAttempts } from "@gladlog/analysis/src/utils/killAttempts";
import { extractOffListPresses } from "@gladlog/analysis/src/utils/offListPress";

type Memo = { ok: true; v: unknown } | { ok: false; e: unknown };
const memos = new WeakMap<object, Map<string, Memo>>();

/** `compute()` once per round (`legacy`, the round's shared parse) and `key` */
export function perRound<T>(legacy: object, key: string, compute: () => T): T {
  let m = memos.get(legacy);
  if (!m) memos.set(legacy, (m = new Map()));
  let hit = m.get(key);
  if (!hit) {
    try {
      hit = { ok: true, v: compute() };
    } catch (e) {
      hit = { ok: false, e };
    }
    m.set(key, hit);
  }
  if (!hit.ok) throw hit.e;
  return hit.v as T;
}

/** the kill attempts of the players on `side` on the others, as the product
 * extracts them (`extractKillAttempts(friends, enemies, legacy)`) */
export function roundKillAttempts(
  ctx: { legacy: any; players: any[] },
  side: number,
): ReturnType<typeof extractKillAttempts> {
  return perRound(ctx.legacy, `killAttempts|${side}`, () =>
    extractKillAttempts(
      ctx.players.filter((u) => u.reaction === side),
      ctx.players.filter((u) => u.reaction !== side),
      ctx.legacy,
    ),
  );
}

/** the round's off-list presses up to `roundEnd`; two readers share them
 * only when they read to the same end */
export function roundOffListPresses(
  ctx: { legacy: any; players: any[] },
  roundEnd: number,
): ReturnType<typeof extractOffListPresses> {
  return perRound(ctx.legacy, `offListPresses|${roundEnd}`, () =>
    extractOffListPresses(ctx.players, ctx.legacy, roundEnd),
  );
}
