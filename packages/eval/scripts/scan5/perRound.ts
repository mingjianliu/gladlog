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
import { burstWindowDecisionPoints } from "@gladlog/analysis/src/analysis/burstWindowDecisionPoints";
import { extractKillAttempts } from "@gladlog/analysis/src/utils/killAttempts";
import { extractOffListPresses } from "@gladlog/analysis/src/utils/offListPress";
import { parseLine } from "@gladlog/parser";

type Memo = { ok: true; v: unknown } | { ok: false; e: unknown };
const memos = new WeakMap<object, Map<string, Memo>>();

/** `GLADLOG_SCAN5_FREEZE_MEMO=1`: every shared result is deep-frozen, so a
 * reader that writes into one throws (a probe run, not the default) */
const FREEZE = process.env.GLADLOG_SCAN5_FREEZE_MEMO === "1";
function deepFreeze(o: unknown, seen = new Set<unknown>()): void {
  if (o === null || typeof o !== "object" || seen.has(o)) return;
  seen.add(o);
  if (o instanceof Map || o instanceof Set) {
    for (const v of o.values()) deepFreeze(v, seen);
    if (o instanceof Map) for (const k of o.keys()) deepFreeze(k, seen);
    return;
  }
  for (const v of Object.values(o)) deepFreeze(v, seen);
  Object.freeze(o);
}

/** `compute()` once per round (`legacy`, the round's shared parse) and `key` */
export function perRound<T>(legacy: object, key: string, compute: () => T): T {
  // no round object (a unit test's bare context): nothing to share
  if (legacy === null || typeof legacy !== "object") return compute();
  let m = memos.get(legacy);
  if (!m) memos.set(legacy, (m = new Map()));
  let hit = m.get(key);
  if (!hit) {
    try {
      const v = compute();
      if (FREEZE) deepFreeze(v);
      hit = { ok: true, v };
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

/** the round's raw lines parsed once (`parseLine`, unparsable lines left
 * out), keyed on the round's own `rawLines` array; t213 / t214 read it for
 * every press they measure (pipeline T421) */
export function roundParsedRows(ctx: {
  rawLines: readonly string[];
}): NonNullable<ReturnType<typeof parseLine>>[] {
  return perRound(ctx.rawLines, "parsedRows", () =>
    ctx.rawLines.flatMap((line) => parseLine(line) ?? []),
  );
}

/** the round's burst-window decision points for the `side` it is friendly
 * to, as the product reads them (`burstWindowDecisionPoints(legacy,
 * { friendlyReaction })`): t180-t185, t222, t224, t226, t234 (its reading
 * as parsed; its cut counterfactuals stay its own), t256-t258 (pipeline
 * T421) */
export function roundBurstDecisionPoints(
  ctx: { legacy: any },
  side: number,
): ReturnType<typeof burstWindowDecisionPoints> {
  return perRound(ctx.legacy, `burstDecisionPoints|${side}`, () =>
    burstWindowDecisionPoints(ctx.legacy, { friendlyReaction: side }),
  );
}

/** the round's span as t160 / t162 / t163 hand it to the product
 * (`{ ...legacy, startTime, endTime }`), one object per round: the
 * product's own memo (combatMemo, keyed on that object) then serves
 * computeOffensiveWindows / enemyDefensiveEvents once per round instead of
 * once per fresh copy (pipeline T421) */
export function roundCombatSpan(ctx: {
  legacy: any;
  start: number;
  end: number;
}): any {
  return perRound(ctx.legacy, `combatSpan|${ctx.start}|${ctx.end}`, () => ({
    ...ctx.legacy,
    startTime: ctx.start,
    endTime: ctx.end,
  }));
}
