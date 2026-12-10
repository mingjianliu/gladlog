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
 *    end of the post-kick window (the kick's printed second floors it: up to
 *    0.1 s + `COMPANION_SUCCESS_MS` past — codex 85-tk-L11-T557-1 #5); of
 *    same-name rows within `COMPANION_SUCCESS_MS` of the first, the press
 *    with a start of its own (#4: a Living Flame copy 361509 1 ms before the
 *    cast 361469). The truth is whether the SUCCESS's own start
 *    (`pairCastStartsInLogOrder`) opens its bar (`castStartOpensBar`). Kind
 *    `instant read as hard cast` / `bar read as instant`. A row the scan
 *    cannot find is not read.
 */
import {
  barStopRowsOf,
  castStartOpensBar,
  castSuccessKey,
  COMPANION_SUCCESS_MS,
  pairCastStartsInLogOrder,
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
  // the bars an interrupt or an interruption failure ended (the
  // producer's `barStopRowsOf`)
  const rs = ctx.rawStreams();
  const paired = pairCastStartsInLogOrder(
    starts,
    successes,
    barStopRowsOf(
      owner,
      rs.available ? rs.castFailed.filter((f) => f.unitGuid === owner.id) : [],
      ctx.start,
    ),
  );
  const startOf = (c: any) =>
    paired.get(castSuccessKey(String(c.spellId), tsOf(c)));
  for (const line of ctx.menu.split("\n")) {
    const m = ROW.exec(line);
    if (!m) continue;
    const kickMs = ctx.start + Number(m[1]) * 1000;
    const from = kickMs + Number(m[2]) * 1000 - 60;
    const name = m[3]!;
    const named = successes.filter(
      (c) =>
        tsOf(c) >= from &&
        tsOf(c) <=
          kickMs + POST_KICK_WINDOW_S * 1000 + 100 + COMPANION_SUCCESS_MS &&
        nameOf(c.spellId, c.spellName ?? "") === name,
    );
    if (named.length === 0) continue;
    const press = named.filter(
      (c) => tsOf(c) - tsOf(named[0]) <= COMPANION_SUCCESS_MS,
    );
    const cast = press.find((c) => startOf(c) !== undefined) ?? press[0];
    ctx.bump(C);
    const own = startOf(cast);
    const bar =
      own !== undefined && castStartOpensBar(own / 1000, tsOf(cast) / 1000);
    const saidHard = m[4] === "hard cast";
    if (bar === saidHard) continue;
    const lead = own === undefined ? undefined : tsOf(cast) - own;
    ctx.violate(
      C,
      saidHard ? "instant read as hard cast" : "bar read as instant",
      kickMs,
      `${owner.id}#${Math.floor(Number(m[1]) * 10)}`,
      `${name} at +${m[2]}s after the kick: says ${m[4]}, its own start ${lead === undefined ? "none" : `${lead} ms`} before its SUCCESS`,
      line.trim(),
    );
  }
}
