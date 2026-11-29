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
 *    The shield ids are the product's set (`KW_HOLD_ENDS_AT_REMOVED_IDS`,
 *    registered in curatedIdRegistry); the REMOVED is read from the raw rows,
 *    independently of the product's interval reading.
 */
import { castAndEffectIds } from "@gladlog/analysis/src/data/castEffectAuras";
import { SAVE_CAST_AURA_PAIR_S } from "@gladlog/analysis/src/utils/auraIntervals";
import {
  computeOffensiveWindows,
  computeOffensiveWindowsUncached,
  KW_HOLD_ENDS_AT_REMOVED_IDS,
  kwTimedPressLengthS,
} from "@gladlog/analysis/src/utils/offensiveWindows";

import { APPLIED, ev, type IRoundCtx, REMOVED, successesOf, tsOf } from "./ctx";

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
    // the holder's aura rows in log order (a stable sort by timestamp keeps
    // the order of one millisecond's rows)
    const onHolder = ((u.auraEvents ?? []) as any[])
      .filter((a) => a.destUnitId === u.id)
      .map((a, i) => ({ a, i }))
      .sort((x, y) => tsOf(x.a) - tsOf(y.a) || x.i - y.i)
      .map((x) => x.a);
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
      const removed = closeOfPress(onHolder, u.id, ids, castMs);
      if (!removed) continue;
      const removedS = (tsOf(removed) - ctx.start) / 1000;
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
        tsOf(removed),
        `${u.id}#${id}#${Math.floor(castS)}`,
        `${u.name} ${id} pressed ${castS.toFixed(3)} s, REMOVED ${removedS.toFixed(3)} s, official end ${endS.toFixed(3)} s; kill window opens ${w.fromSeconds.toFixed(3)} s`,
      );
    }
  }
}

/**
 * The REMOVED that closed this press's own run on its holder, or undefined:
 * the holder's own APPLIED nearest the press within `SAVE_CAST_AURA_PAIR_S`
 * whose run was still open at the press, closed by the first REMOVED of the
 * aura after it in log order — the holder's own, or one with no source when
 * no other caster's run of the aura is open then (an ambiguous close is not
 * read).
 *  - nearest, not first in reach (codex 85-claude-b-T350-1 #4);
 *  - a run closed before the press is an earlier shield's, also when its
 *    REMOVED shares a millisecond with the new APPLIED (85-claude-b-T350-2
 *    #2);
 *  - a repeated APPLIED inside the run does not end it (#4 of -2: the
 *    product joins it into one run);
 *  - a source-less close with another caster's run open is ambiguous (#3).
 */
export function closeOfPress(
  onHolder: readonly any[],
  holderId: string,
  ids: ReadonlySet<string>,
  castMs: number,
): any {
  const closeAfter = (i: number, auraId: string): number => {
    for (let j = i + 1; j < onHolder.length; j++) {
      const r = onHolder[j];
      if (ev(r) !== REMOVED || String(r.spellId) !== auraId) continue;
      if (r.srcUnitId === holderId || isNilSource(r.srcUnitId)) return j;
    }
    return -1;
  };
  const candidates = onHolder
    .map((a, i) => ({ a, i }))
    .filter(
      ({ a }) =>
        ev(a) === APPLIED &&
        a.srcUnitId === holderId &&
        ids.has(String(a.spellId)) &&
        Math.abs(tsOf(a) - castMs) <= SAVE_CAST_AURA_PAIR_S * 1000,
    )
    .sort(
      (x, y) => Math.abs(tsOf(x.a) - castMs) - Math.abs(tsOf(y.a) - castMs),
    );
  for (const { a, i } of candidates) {
    const auraId = String(a.spellId);
    const j = closeAfter(i, auraId);
    if (j >= 0 && tsOf(onHolder[j]) <= castMs) continue;
    if (j < 0) return undefined;
    const close = onHolder[j];
    if (!isNilSource(close.srcUnitId)) return close;
    // another caster's run of the aura open at the close: whose it was is
    // not known. Runs are followed in log order; a source-less close before
    // it closes the one run then open, if only one is (codex
    // 85-claude-b-T350-3 #6: an ally's shield closed so at 7 s is no open
    // run at 11 s)
    const open = new Set<string>();
    for (let k = 0; k < j; k++) {
      const r = onHolder[k];
      if (String(r.spellId) !== auraId) continue;
      if (ev(r) === APPLIED && !isNilSource(r.srcUnitId)) open.add(r.srcUnitId);
      else if (ev(r) === REMOVED) {
        if (!isNilSource(r.srcUnitId)) open.delete(r.srcUnitId);
        else if (open.size === 1) open.clear();
      }
    }
    open.delete(holderId);
    return open.size > 0 ? undefined : close;
  }
  return undefined;
}
