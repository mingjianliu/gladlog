/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t490.ts — pipeline ticket T490 (GH #258 A4, GH #225 R6; user ruling
 * R125, 2026-12-02): a player leaving the arena ends the analysed span at
 * that instant, like the round's end. A leave is the arena's Dampening aura
 * coming off a living player (51cdd502: our Holy Priest's Dampening removed
 * at 3:44.5, the teammate died at 3:50.5, and the death's lines read the
 * priest as present).
 *
 *  - `lineAfterArenaLeave`: counted — every timestamped line of a round in
 *    which a player left (the producer's `arenaLeave` on the round as
 *    logged — one predicate for the cut and the check). Violation: the
 *    line's second is after the second of that leave. Kind: the line's tag.
 *  - `lineAfterRoundOver` (the ticket as widened 2026-12-03, the user:
 *    「人死了或者退出了 这盘就结束了」): the round is over at the first death
 *    of any player, either side, or the first leave, whichever is first,
 *    in every bracket. Counted — every timestamped line of a round that is
 *    over before its logged end. Violation: the line's second is after
 *    that instant's second. Kind: `<bracket>, <what ended it> | <tag>`,
 *    where what ended it is `a friendly died first`, `an enemy died first`
 *    or `a player left first` (sides as the log's owner has them). Out of
 *    the total, `rounds over before the logged end | <bracket>, <what>,
 *    <how long before the logged end>`, one per round.
 *  - out of the total, `inventory | first leave before the logged end by`:
 *    one fact per round with a leave, by how long before the round's
 *    logged end it was (the round's own end takes the aura off every
 *    player up to a few hundred ms before the end row), and whether
 *    another living player kept the aura at least a second longer.
 */
import {
  dampeningOffAtDeath,
  roundOver as producerRoundOver,
} from "@gladlog/analysis/src/utils/arenaLeave";

import { type IRoundCtx, tsOf } from "./ctx";

export const CHECKS = ["lineAfterArenaLeave", "lineAfterRoundOver"] as const;
const INVENTORY = "first leave before the logged end by";
const OVER_INVENTORY = "rounds over before the logged end";
/** the framework's rule is `(check, kind)`: an inventory row is no
 * violation (branch review 85-tk-L3-T490-1 #14 — the one-argument form read
 * the check's name, so every inventory row was in the total) */
export const outOfTotalKind = (check: string, kind: string): boolean =>
  (CHECKS as readonly string[]).includes(check) &&
  (kind.startsWith(INVENTORY) || kind.startsWith(OVER_INVENTORY));

const DAMPENING = "110310";
/** a timeline line, by its first second — a range (`0:36–0:46  [DMG
 * SPIKE]`) is a line too (branch review 85-tk-L3-T490-1 #15) */
const LINE =
  /^\s*(\d+):(\d\d)(?:[–-]\d+:\d\d)?\s+(?:\[(?:YOU|TEAM|ENEMY)\] )?\[([A-Z][A-Z ]*)/;

const bucket = (ms: number): string =>
  ms <= 500
    ? "≤0.5 s"
    : ms <= 1000
      ? "≤1 s"
      : ms <= 2000
        ? "≤2 s"
        : ms <= 5000
          ? "≤5 s"
          : ">5 s";

export function run(ctx: IRoundCtx): void {
  const C = "lineAfterArenaLeave";
  // the round as logged: `ctx.legacy` is already cut at the leave
  const logged: any = ctx.logged;
  const loggedEnd: number = logged.endTime;
  const players = (Object.values(logged.units ?? {}) as any[]).filter(
    (u) => u.info,
  );
  let first: { unit: any; ms: number } | undefined;
  const offAt = new Map<string, number | undefined>();
  for (const unit of players) {
    let ms: number | undefined;
    for (const a of (unit.auraEvents ?? []) as any[])
      if (
        String(a.spellId) === DAMPENING &&
        a.logLine.event === "SPELL_AURA_REMOVED" &&
        tsOf(a) >= ctx.start &&
        tsOf(a) <= loggedEnd &&
        (ms === undefined || tsOf(a) < ms)
      )
        ms = tsOf(a);
    offAt.set(unit.id, ms);
    if (ms === undefined) continue;
    // the producer's own test (branch review -3 #4)
    if (dampeningOffAtDeath(unit, ms)) continue;
    if (!first || ms < first.ms) first = { unit, ms };
  }
  if (first && ctx.firstOwnerOfRound) {
    const leave = first;
    const stayed = players.some((u: any) => {
      if (u.id === leave.unit.id) return false;
      if (
        ((u.deathRecords ?? []) as any[]).some(
          (d) => d.timestamp <= leave.ms + 1000,
        )
      )
        return false;
      const off = offAt.get(u.id);
      return off === undefined || off >= leave.ms + 1000;
    });
    ctx.violate(
      C,
      // only where the log covers that second (branch review -2 #8)
      `${INVENTORY} ${bucket(loggedEnd - leave.ms)}${stayed && loggedEnd - leave.ms >= 1000 ? ", another player stayed ≥ 1 s" : ""}`,
      leave.ms,
      `${leave.unit.name}#left`,
      `${leave.unit.name} left at ${((leave.ms - ctx.start) / 1000).toFixed(2)}s; the round ends ${((loggedEnd - ctx.start) / 1000).toFixed(2)}s`,
    );
  }
  roundOver(ctx, logged, players, loggedEnd);
  // the leave the round was cut at, if it was one: the producer's answer
  // (a Solo Shuffle round's end batch is no leave — branch review -2 #5)
  const ended = producerRoundOver(logged);
  const cut =
    ended?.why === "leave"
      ? { atMs: ended.atMs, unitId: ended.unitId }
      : undefined;
  if (!cut) return;
  const leave = {
    ms: cut.atMs,
    unit: players.find((u) => u.id === cut.unitId) ?? { name: cut.unitId },
  };
  const leaveSec = Math.floor((leave.ms - ctx.start) / 1000);
  ctx.lines.forEach((l, i) => {
    const m = LINE.exec(l);
    if (!m) return;
    ctx.bump(C);
    const sec = Number(m[1]) * 60 + Number(m[2]);
    if (sec <= leaveSec) return;
    ctx.violate(
      C,
      `[${m[3]!.trim()}]`,
      ctx.start + sec * 1000,
      `line#${i}`,
      `a line at ${m[1]}:${m[2]}; ${leave.unit.name} left at ${((leave.ms - ctx.start) / 1000).toFixed(2)}s (the log ends ${((loggedEnd - ctx.start) / 1000).toFixed(2)}s)`,
      l.trim().slice(0, 200),
    );
  });
}

function roundOver(
  ctx: IRoundCtx,
  logged: any,
  players: any[],
  loggedEnd: number,
): void {
  const C = "lineAfterRoundOver";
  // the producer's instant (`roundOver` on the round as logged): one
  // predicate for the cut and the check
  const over = producerRoundOver(logged);
  if (!over) return;
  const overMs = over.atMs;
  const firstDead = players
    .flatMap((u) =>
      ((u.deathRecords ?? []) as any[])
        .filter((d) => d.timestamp >= ctx.start)
        .map((d) => ({ u, ms: d.timestamp as number })),
    )
    .sort((a, b) => a.ms - b.ms)[0]?.u;
  const what =
    over.why === "leave"
      ? // a death still inside its 5 s when the player left is in the round
        // and came first (branch review -2 #7)
        players.some((u) =>
          ((u.deathRecords ?? []) as any[]).some(
            (d) => d.timestamp >= ctx.start && d.timestamp <= overMs,
          ),
        )
        ? "a player left after a death"
        : "a player left first"
      : // whose death was FIRST, not the deciding one's side (-3 #3)
        firstDead?.reaction === ctx.owner?.reaction
        ? "a friendly died first"
        : "an enemy died first";
  const bracket = String(logged.startInfo?.bracket ?? "?")
    .replace(/^Rated /, "")
    .trim();
  // R131: a trade (a death on each side within 5 s) does not end the
  // round — how it ended: at a lone death, or at one after a trade chain
  const cls = `${bracket}, ${what}${over.trades > 0 ? " after a trade chain" : ""}`;
  // a Solo Shuffle round's ending death is not cut by the product (its
  // readers stop there already; its [MATCH END] stays): inventory only
  const notCut = over.why === "death" && bracket === "Solo Shuffle";
  if (ctx.firstOwnerOfRound)
    ctx.violate(
      C,
      `${OVER_INVENTORY} | ${cls}, ${bucket(loggedEnd - overMs)}`,
      overMs,
      "round#over",
      `over at ${((overMs - ctx.start) / 1000).toFixed(2)}s; the log ends ${((loggedEnd - ctx.start) / 1000).toFixed(2)}s`,
    );
  if (notCut) return;
  const overSec = Math.floor((overMs - ctx.start) / 1000);
  ctx.lines.forEach((l, i) => {
    const m = LINE.exec(l);
    if (!m) return;
    ctx.bump(C);
    const sec = Number(m[1]) * 60 + Number(m[2]);
    if (sec <= overSec) return;
    ctx.violate(
      C,
      `${cls} | [${m[3]!.trim()}]`,
      ctx.start + sec * 1000,
      `line#${i}`,
      `a line at ${m[1]}:${m[2]}; the round was over at ${((overMs - ctx.start) / 1000).toFixed(2)}s (the log ends ${((loggedEnd - ctx.start) / 1000).toFixed(2)}s)`,
      l.trim().slice(0, 200),
    );
  });
}
