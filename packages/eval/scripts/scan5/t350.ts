/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t350.ts — ticket T350 (GitHub #223, user ruling R50 2026-11-18): an
 * absorb shield (Anti-Magic Shell 48707 / 410358) ends a kill-window
 * "not defenseless" hold at its own REMOVED row; every other wall keeps
 * D76's official length.
 *
 *  - `kwAbsorbShieldHeldPastRemoved`: a self press of one of those shields
 *    (`KW_HOLD_ENDS_AT_REMOVED_IDS`) the span machine times
 *    (`kwTimedPressLengthS`), whose own run closed before press + official
 *    length (`kwShieldPressCloseS`, the machine's one reading of the close)
 *    — against the producer's own kill windows on that holder
 *    (`computeOffensiveWindows`): one opening at press + official itself,
 *    later than the close, read the broken shield as up to its official
 *    end. Unless something else held the unit to there: the producer, asked
 *    to read this press as holding nothing (`computeOffensiveWindowsUncached`'s
 *    exclusion), still opens a span at the same instant (t113's
 *    counterfactual). Checked = those presses (each round once); kind =
 *    spell id. On c7c07f9e0 (no predicate there) the count used the same
 *    raw-row reading inlined.
 */
import {
  computeOffensiveWindows,
  computeOffensiveWindowsUncached,
  KW_HOLD_ENDS_AT_REMOVED_IDS,
  kwShieldPressCloseS,
  kwTimedPressLengthS,
} from "@gladlog/analysis/src/utils/offensiveWindows";

import { type IRoundCtx, successesOf, tsOf } from "./ctx";

export const CHECKS = ["kwAbsorbShieldHeldPastRemoved"] as const;

/** a REMOVED this close to the official end is the official end */
const END_SLACK_S = 0.05;

/** a source the log left empty (`0000000000000000`) */
const isNilSource = (id: unknown): boolean => !id || /^0+$/.test(String(id));

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const C = "kwAbsorbShieldHeldPastRemoved";
  for (const u of ctx.players) {
    const presses = successesOf(u).filter(
      (c: any) =>
        KW_HOLD_ENDS_AT_REMOVED_IDS.has(String(c.spellId)) &&
        (isNilSource(c.destUnitId) || c.destUnitId === u.id),
    );
    if (presses.length === 0) continue;
    const team = ctx.players.filter((p) => p.info?.teamId === u.info?.teamId);
    const others = ctx.players.filter((p) => p.info?.teamId !== u.info?.teamId);
    let windows: any[] | undefined;
    for (const c of presses) {
      const id = String(c.spellId);
      const castMs = tsOf(c);
      const officialS = kwTimedPressLengthS(u, id, castMs);
      if (officialS === null) continue;
      const castS = (castMs - ctx.start) / 1000;
      const endS = castS + officialS;
      const removedS = kwShieldPressCloseS(u, id, castMs, ctx.start);
      if (removedS === undefined) continue;
      if (removedS >= endS - END_SLACK_S) continue;
      ctx.bump(C);
      // this holder's windows only (#5: a same-named teammate's)
      windows ??= computeOffensiveWindows(team, others, ctx.legacy).filter(
        (w) => w.targetUnitId === u.id,
      );
      const w = windows.find(
        (x) =>
          Math.abs(x.fromSeconds - endS) < 0.001 && x.fromSeconds > removedS,
      );
      if (!w) continue;
      const heldByOther = computeOffensiveWindowsUncached(
        team,
        others,
        ctx.legacy,
        { holderId: u.id, spellId: id, fromS: castS },
      ).some(
        (x) =>
          x.targetUnitId === u.id &&
          Math.abs(x.fromSeconds - w.fromSeconds) < 0.001,
      );
      if (heldByOther) continue;
      ctx.violate(
        C,
        id,
        Math.round(ctx.start + removedS * 1000),
        `${u.id}#${id}#${Math.floor(castS)}`,
        `${u.name} ${id} pressed ${castS.toFixed(3)} s, REMOVED ${removedS.toFixed(3)} s, official end ${endS.toFixed(3)} s; kill window opens ${w.fromSeconds.toFixed(3)} s`,
      );
    }
  }
}
