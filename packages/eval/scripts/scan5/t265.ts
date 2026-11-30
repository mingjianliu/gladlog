/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, casts) */
/**
 * scan5/t265.ts — pipeline T265: a gap-closer a player pressed was up. The
 * observable ground truth is the press itself (`SPELL_CAST_SUCCESS`): the
 * game let it through, so one charge of that button was back.
 *
 *  - `gapCloserPressedNotReady`: every press of a listed gap-closer
 *    (`GAP_CLOSER_BUTTONS`) by a player inside the round, once per round.
 *    The product's own per-button reading (`gapCloserButtonAt`, the one
 *    `gapCloserStateAt` folds over the buttons — kick-eaten's "cast from
 *    outside kick range" gate) is asked 1 ms before the instant the reader
 *    dates the press at (`gapCloserPressesOf`: the row, or a Metamorphosis's
 *    activation): seen, not ready and not unknown there is the reading that
 *    leaves the advice open, and the press that follows says the button was
 *    ready. A press while the button's previous press is still "just used"
 *    for the reader (from its instant to `GAP_CLOSER_USED_WINDOW_S` past its
 *    landing) is not asked — the state there is `used`, whatever the charge
 *    says — nor is a button's first press of the round. Kind = the button's
 *    name | the gap since its last press, as a share of the cooldown
 *    `unitCooldownOf` gives.
 *    Rebuilt 2026-11-29 on the shared-model reader of T359 (GH #159.1);
 *    the counts on that reader are in the T265 commit.
 */
import { effectiveCooldownSeconds } from "@gladlog/analysis/src/data/spellEffectData";
import { unitCooldownOf } from "@gladlog/analysis/src/utils/cooldowns";
import {
  GAP_CLOSER_BUTTONS,
  GAP_CLOSER_USED_WINDOW_S,
  gapCloserButtonAt,
  gapCloserPressesOf,
} from "@gladlog/analysis/src/utils/gapClosers";

import { type IRoundCtx, nameOf, successesOf } from "./ctx";

export const CHECKS = ["gapCloserPressedNotReady"] as const;

export function run(ctx: IRoundCtx): void {
  const C = "gapCloserPressedNotReady";
  const combat = ctx.legacy as any;
  if (!ctx.firstOwnerOfRound) return;
  for (const u of ctx.players as any[]) {
    let presses: ReturnType<typeof gapCloserPressesOf>;
    try {
      presses = gapCloserPressesOf(u, combat).filter(
        (p) => p.landedMs >= ctx.start && p.landedMs <= ctx.roundEndAt,
      );
    } catch {
      continue;
    }
    if (presses.length === 0) continue;
    const rows = successesOf(u);
    for (const ids of GAP_CLOSER_BUTTONS) {
      const mine = presses
        .filter((p) => ids.includes(p.spellId))
        .sort((a, b) => a.atMs - b.atMs);
      for (let i = 1; i < mine.length; i++) {
        const prev = mine[i - 1]!;
        const cur = mine[i]!;
        const askMs = cur.atMs - 1;
        // the previous press is "just used" for the reader there (the same
        // press logged twice, or a second charge inside the window)
        if (
          prev.atMs <= askMs &&
          prev.landedMs >= askMs - GAP_CLOSER_USED_WINDOW_S * 1000
        )
          continue;
        ctx.bump(C);
        let b: ReturnType<typeof gapCloserButtonAt>;
        try {
          b = gapCloserButtonAt(u, combat, ids, askMs);
        } catch {
          continue;
        }
        if (!b || b.ready || b.unknown) continue;
        const gapS = (cur.atMs - prev.atMs) / 1000;
        const cdId = ids.find(
          (id) => effectiveCooldownSeconds(id) !== undefined,
        );
        const cd = cdId ? unitCooldownOf(u, cdId) : undefined;
        const share = cd ? gapS / cd.cooldownSeconds : NaN;
        const row = rows.find(
          (c: any) => c.logLine?.timestamp === cur.landedMs,
        );
        const name = nameOf(ids[0]!, String(row?.spellName ?? ids[0]));
        ctx.violate(
          C,
          `${name} | ${share < 0.5 ? "under half the cooldown" : share < 0.9 ? "50-90 % of the cooldown" : "90 %+ of the cooldown"}`,
          cur.landedMs,
          `${ctx.roundKey}|${u.id}|${ids[0]}|${cur.landedMs}`,
          `${u.name} pressed ${name} ${gapS.toFixed(1)} s after the last one; the reader had it not ready (cooldown ${cd?.cooldownSeconds ?? "?"} s x${cd?.charges ?? "?"})`,
        );
      }
    }
  }
}
