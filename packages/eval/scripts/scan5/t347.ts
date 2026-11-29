/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t347.ts — pipeline T347: a kick's lock and the spell a buff put on
 * the bar after the kicked cast began (T322's mechanism), on the readers
 * that ask whether the lock STOPPED a spell.
 *
 * Every player's lockout intervals (`namedCannotCastIntervals`, the
 * producer's own list) that carry a late override (`lateOverrideSpans`: the
 * spell and when inside the lock it sat on the bar).
 *
 *  - `lockStopsLateOverride`: per such interval and spell. A violation when
 *    the product still reads the spell as stopped at an instant it was on
 *    the bar — a piece of `cannotCastIntervalsForSpells` for that one spell,
 *    from this kick, overlapping one of its spans. Kind = the spell.
 *    Checked = the interval × spell pairs.
 *  - `healerLockLateOverride`: the same spans against the healer-lock
 *    reading (`healerLockIntervals`, what death-setup's `healer-locked` and
 *    the `[HEALER CC]` line read): a lockout it keeps as "no heal could be
 *    pressed" overlapping a span of a spell the unit pressed as a heal this
 *    round (`pressedHeals`). Kind = the spell. Not counted: a heal the
 *    producer has on cooldown for the whole lock (`healSpentAcross`), and
 *    the time a heal was cooling down (`healCoolingRuns`). Checked = the lockout intervals of
 *    units with a pressed heal.
 *
 * In both, time another interval of the unit stops the spell on its own (a
 * second kick's lock, a stun) is not counted.
 */
import {
  blockedForEverySpell,
  cannotCastIntervalsForSpells,
  enemySourceIds,
  healCoolingRuns,
  healerLockIntervals,
  healSpentAcross,
  namedCannotCastIntervals,
  pressedHeals,
} from "@gladlog/analysis/src/utils/cannotCastIntervals";

import { fmtS, type IRoundCtx, nameOf } from "./ctx";

export const CHECKS = [
  "lockStopsLateOverride",
  "healerLockLateOverride",
] as const;

/** `spans` less `cuts` */
const less = (
  spans: ReadonlyArray<{ from: number; to: number }>,
  cuts: ReadonlyArray<{ from: number; to: number }>,
): Array<{ from: number; to: number }> => {
  let out = spans.map((s) => ({ from: s.from, to: s.to }));
  for (const c of cuts)
    out = out.flatMap((s) =>
      c.to <= s.from || c.from >= s.to
        ? [s]
        : [
            ...(c.from > s.from ? [{ from: s.from, to: c.from }] : []),
            ...(c.to < s.to ? [{ from: c.to, to: s.to }] : []),
          ],
    );
  return out;
};

const overlapMs = (
  a: { from: number; to: number },
  b: { from: number; to: number },
): number => Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const units = ctx.units as any[];
  for (const u of ctx.players as any[]) {
    const enemyIds = enemySourceIds(
      (ctx.players as any[]).filter((p) => p.reaction !== u.reaction),
      units,
    );
    let named: ReturnType<typeof namedCannotCastIntervals>;
    try {
      named = namedCannotCastIntervals(u, enemyIds, units);
    } catch {
      continue;
    }
    const locks = named.filter((iv) => iv.lockout);
    if (locks.length === 0) continue;
    const heals = pressedHeals(u);
    const healerKept =
      heals.size > 0 ? healerLockIntervals(u, named, ctx.legacy) : [];
    for (const iv of locks) {
      if (heals.size > 0) ctx.bump("healerLockLateOverride");
      if (!iv.lateOverrideSpans) continue;
      const at = fmtS((iv.from - ctx.start) / 1000);
      for (const [spellId, spans] of iv.lateOverrideSpans) {
        const spanText = spans
          .map(
            (s) =>
              `+${((s.from - iv.from) / 1000).toFixed(2)}–${((s.to - iv.from) / 1000).toFixed(2)}s`,
          )
          .join(", ");
        const key = `${ctx.roundKey}|${u.id}|${iv.from}|${spellId}`;
        // what another interval stops on its own is not this lock's
        // reading: a second kick's lock holds a spell that was on the bar
        // before ITS kicked cast began, a stun holds everything
        const free = less(
          spans,
          blockedForEverySpell(
            named.filter((o) => o !== iv),
            [spellId],
          ),
        );
        ctx.bump("lockStopsLateOverride");
        const stopped = cannotCastIntervalsForSpells(
          u,
          enemyIds,
          [spellId],
          units,
        )
          .filter((p) => p.lockout && p.to > iv.from && p.from < iv.to)
          .reduce(
            (n, p) => n + free.reduce((m, s) => m + overlapMs(p, s), 0),
            0,
          );
        if (stopped > 0)
          ctx.violate(
            "lockStopsLateOverride",
            nameOf(spellId, spellId),
            iv.from,
            key,
            `${u.spec} ${nameOf(spellId, spellId)} on the bar ${spanText} of the ${((iv.to - iv.from) / 1000).toFixed(1)}s lock at ${at} (${nameOf(iv.spellId)}); read as stopped for ${(stopped / 1000).toFixed(2)}s of it`,
          );
        if (!heals.has(spellId)) continue;
        // a heal the producer has spent across the lock (`healSpentAcross`)
        // frees nothing, and one cooling down inside a stretch frees the
        // rest of it only (`healCoolingRuns`): the lock kept there is the
        // right reading (codex 85-tk-L9-T347-1 #5, 1b #6)
        const pressesMs = heals.get(spellId) ?? [];
        if (healSpentAcross(u, spellId, pressesMs, iv, ctx.legacy)) continue;
        const inHand = less(
          free,
          healCoolingRuns(u, spellId, pressesMs, ctx.legacy),
        );
        const kept = healerKept
          .filter((p) => p.lockout && p.to > iv.from && p.from < iv.to)
          .reduce(
            (n, p) => n + inHand.reduce((m, s) => m + overlapMs(p, s), 0),
            0,
          );
        if (kept > 0)
          ctx.violate(
            "healerLockLateOverride",
            nameOf(spellId, spellId),
            iv.from,
            key,
            `${u.spec} healer lock at ${at} (${nameOf(iv.spellId)}, ${((iv.to - iv.from) / 1000).toFixed(1)}s) kept as "no heal could be pressed" for ${(kept / 1000).toFixed(2)}s in which ${nameOf(spellId, spellId)} was on the bar (${spanText})`,
          );
      }
    }
  }
}
