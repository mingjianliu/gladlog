/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t350.ts — ticket T350 (GitHub #223, user ruling R50 2026-11-18): an
 * absorb shield (Anti-Magic Shell 48707 / 410358) ends a kill-window
 * "not defenseless" hold at its own REMOVED row; every other wall keeps
 * D76's official length.
 *
 *  - `kwAbsorbShieldHeldPastRemoved`: a self press of one of those shields
 *    the span machine times (`kwTimedPressLengthS`), whose own aura run on
 *    its holder (the APPLIED within `SAVE_CAST_AURA_PAIR_S` of the press,
 *    then its first REMOVED) ended before press + official length — against
 *    the producer's own kill windows on that holder (`computeOffensiveWindows`):
 *    one opening at press + official itself, later than the REMOVED, read
 *    the broken shield as up to its official end. Unless something else held
 *    the unit to there: the producer, asked to read this press as holding
 *    nothing (`computeOffensiveWindowsUncached`'s exclusion), still opens a
 *    span at the same instant (t113's counterfactual). Checked = those
 *    presses with an early REMOVED (each round once); kind = spell id.
 */
import { castAndEffectIds } from "@gladlog/analysis/src/data/castEffectAuras";
import { SAVE_CAST_AURA_PAIR_S } from "@gladlog/analysis/src/utils/auraIntervals";
import {
  computeOffensiveWindows,
  computeOffensiveWindowsUncached,
  kwTimedPressLengthS,
} from "@gladlog/analysis/src/utils/offensiveWindows";

import { APPLIED, ev, type IRoundCtx, REMOVED, successesOf, tsOf } from "./ctx";

export const CHECKS = ["kwAbsorbShieldHeldPastRemoved"] as const;

/** R50: the absorb shields whose hold ends at their own REMOVED */
const SHIELDS: ReadonlySet<string> = new Set(["48707", "410358"]);
/** a REMOVED this close to the official end is the official end */
const END_SLACK_S = 0.05;

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const C = "kwAbsorbShieldHeldPastRemoved";
  for (const u of ctx.players) {
    const presses = successesOf(u).filter(
      (c: any) =>
        SHIELDS.has(String(c.spellId)) &&
        (!c.destUnitId ||
          c.destUnitId === u.id ||
          /^0+$/.test(String(c.destUnitId))),
    );
    if (presses.length === 0) continue;
    const rows = ((u.auraEvents ?? []) as any[])
      .filter((a) => a.destUnitId === u.id && a.srcUnitId === u.id)
      .sort((a, b) => tsOf(a) - tsOf(b));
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
      const ids = castAndEffectIds(id);
      const applied = rows.find(
        (a) =>
          ev(a) === APPLIED &&
          ids.has(String(a.spellId)) &&
          Math.abs(tsOf(a) - castMs) <= SAVE_CAST_AURA_PAIR_S * 1000,
      );
      if (!applied) continue;
      const removed = rows.find(
        (a) =>
          ev(a) === REMOVED &&
          String(a.spellId) === String(applied.spellId) &&
          tsOf(a) >= tsOf(applied),
      );
      if (!removed) continue;
      const removedS = (tsOf(removed) - ctx.start) / 1000;
      if (removedS >= endS - END_SLACK_S) continue;
      ctx.bump(C);
      windows ??= computeOffensiveWindows(team, others, ctx.legacy).filter(
        (w) => w.targetName === u.name,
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
          x.targetName === u.name &&
          Math.abs(x.fromSeconds - w.fromSeconds) < 0.001,
      );
      if (heldByOther) continue;
      ctx.violate(
        C,
        id,
        tsOf(removed),
        `${u.id}#${id}#${Math.floor(castS)}`,
        `${u.name} ${id} pressed ${castS.toFixed(3)} s, REMOVED ${removedS.toFixed(3)} s, official end ${endS.toFixed(3)} s; kill window opens ${w.fromSeconds.toFixed(3)} s`,
      );
    }
  }
}
