/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (cast rows) */
/**
 * scan5/t557.ts — pipeline T557 (GH #268 H4; b7f63b92 D3): the kick-eaten
 * `postKick` switch said `(Seduction; hard cast)` for a warlock's instant
 * Command Demon — its SPELL_CAST_START mirrors the demon's own bar and is
 * logged 0–1 ms before its SUCCESS, and `switchWasHardCast` took any start
 * of the spell in the 6 s before the SUCCESS.
 *
 *  - `switchHardCastFloor`: every kick-eaten menu row that says
 *    `acted on another school Ds later (X; hard cast)` or `(X; not a hard
 *    cast)`. X's row is the owner's first SUCCESS of that name from the
 *    stated delay (the bar's start or the SUCCESS, printed to 0.1 s) to the
 *    end of the post-kick window. The truth is whether a start of the same
 *    spell opens its bar (`castStartOpensBar`: at least `HARD_CAST_MIN_MS`
 *    before it, at most `CAST_START_LOOKBACK_S`, the enemy hard-cast lines'
 *    floor). Kind `instant read as hard cast` / `bar read as instant`. A
 *    row the scan cannot find is not read.
 */
import {
  castStartOpensBar,
  POST_KICK_WINDOW_S,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";

import { ev, type IRoundCtx, nameOf, SUCCESS, tsOf } from "./ctx";

export const CHECKS = ["switchHardCastFloor"] as const;

const ROW =
  /type=kick-eaten t=([\d.]+)s .*?acted on another school ([\d.]+)s later \(([^;)]+); (hard cast|not a hard cast)\)/;

export function run(ctx: IRoundCtx): void {
  const C = "switchHardCastFloor";
  const owner: any = ctx.owner;
  if (!owner || !ctx.menu.includes("acted on another school")) return;
  const rows = ((owner.spellCastEvents ?? []) as any[]).slice();
  const successes = rows
    .filter((c) => ev(c) === SUCCESS)
    .sort((a, b) => tsOf(a) - tsOf(b));
  // the parser keeps cast starts apart from the cast rows
  // (`castStartEvents`, the analysis's own source — T557-1 check: read
  // from `spellCastEvents` alone, this gate saw no start and read 0 rows)
  const starts = [...((owner.castStartEvents ?? []) as any[]), ...rows].filter(
    (c) => ev(c) === "SPELL_CAST_START",
  );
  if (starts.length === 0) return;
  for (const line of ctx.menu.split("\n")) {
    const m = ROW.exec(line);
    if (!m) continue;
    const kickMs = ctx.start + Number(m[1]) * 1000;
    const from = kickMs + Number(m[2]) * 1000 - 60;
    const name = m[3]!;
    const cast = successes.find(
      (c) =>
        tsOf(c) >= from &&
        tsOf(c) <= kickMs + POST_KICK_WINDOW_S * 1000 + 1 &&
        nameOf(c.spellId, c.spellName ?? "") === name,
    );
    if (!cast) continue;
    ctx.bump(C);
    const bar = starts.some(
      (st) =>
        String(st.spellId) === String(cast.spellId) &&
        castStartOpensBar(tsOf(st) / 1000, tsOf(cast) / 1000),
    );
    const saidHard = m[4] === "hard cast";
    if (bar === saidHard) continue;
    const lead = starts
      .filter(
        (st) =>
          String(st.spellId) === String(cast.spellId) && tsOf(st) <= tsOf(cast),
      )
      .map((st) => tsOf(cast) - tsOf(st))
      .sort((a, b) => a - b)[0];
    ctx.violate(
      C,
      saidHard ? "instant read as hard cast" : "bar read as instant",
      kickMs,
      `${owner.id}#${Math.floor(Number(m[1]) * 10)}`,
      `${name} at +${m[2]}s after the kick: says ${m[4]}, nearest start ${lead === undefined ? "none" : `${lead} ms`} before its SUCCESS`,
      line.trim(),
    );
  }
}
