/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t276.ts — ticket T276 (d): a press the ledger took from a re-stating
 * batch (`hiddenPressMs`: the unit came back into the log's sight with the
 * cooldown's own aura newly listed, no press row beside it) at an instant the
 * cooldown model has no charge for. The batch is the LATEST the press can
 * have been made, so a cooldown that is not back at the batch was not back
 * at any earlier instant since the press before either: no press — the run
 * under way listed again (a talent took it past its official length, or a
 * proc put it up again: Malevolence 442726 from Wither's ticks).
 *
 *  - `hiddenPressBeforeBack`: every ledger entry (`extractMajorCooldowns`) of
 *    every player, every press of it that `hiddenPressMs` gives (the
 *    producer's own selection, matched by its instant) and that is not the
 *    entry's first: with the presses before it the model has no charge —
 *    `cdAvailableAt`, then `cdMaybeAvailableAt` (scan5/t135's pair). Kinds
 *    `logged` (the press before it has a press row) / `undated` (the press
 *    before it is itself placed at its latest: the model's "not back" then
 *    rests on a placement, not on a row). Checked = the hidden presses
 *    judged. Once per round (`firstOwnerOfRound`).
 *  - `chargelessBatchHasCharge`: the other direction — every batch row the
 *    producer refused a press for (`chargelessBatchAuraMs`, its own
 *    selection) of every ledger entry: with the presses before it the
 *    ledger's model HAS a charge (`cdAvailableAt` or `cdMaybeAvailableAt`) —
 *    the refusal read a cooldown the ledger does not. Checked = the rows
 *    refused.
 */
import { appendFileSync } from "node:fs";

import {
  cdAvailableAt,
  cdMaybeAvailableAt,
  cdSecondsUntilReady,
  extractMajorCooldowns,
  type IMajorCooldownInfo,
} from "@gladlog/analysis/src/utils/cooldowns";
import {
  chargelessBatchAuraMs,
  hiddenPressMs,
} from "@gladlog/analysis/src/utils/hiddenPress";

import { type IRoundCtx } from "./ctx";

export const CHECKS = [
  "hiddenPressBeforeBack",
  "chargelessBatchHasCharge",
] as const;

/** the entry with only the presses before `t` */
function before(cd: IMajorCooldownInfo, t: number): IMajorCooldownInfo {
  const keep = (c: { timeSeconds: number }) => c.timeSeconds < t;
  return {
    ...cd,
    casts: cd.casts.filter(keep),
    ...(cd.sharedCasts ? { sharedCasts: cd.sharedCasts.filter(keep) } : {}),
  };
}

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  for (const u of ctx.players as any[]) {
    let entries: IMajorCooldownInfo[];
    try {
      entries = extractMajorCooldowns(u, ctx.legacy);
    } catch {
      continue;
    }
    for (const cd of entries) {
      if (cd.isProcOnly) continue;
      for (const ms of chargelessBatchAuraMs(u, cd.spellId, ctx.start)) {
        const t = (ms - ctx.start) / 1000;
        ctx.bump("chargelessBatchHasCharge");
        const prior = before(cd, t);
        // T276_INVENTORY=<file>: every refused row, one per line — the rows
        // whose lines the no-charge reading changes
        if (process.env.T276_INVENTORY) {
          const lastPress = prior.casts[prior.casts.length - 1];
          appendFileSync(
            process.env.T276_INVENTORY,
            `${ctx.roundKey}\t${u.name}\t${u.spec}\t${cd.spellName}\t${cd.spellId}\t${t.toFixed(2)}\t${lastPress ? (t - lastPress.timeSeconds).toFixed(1) : "-"}\t${cd.cooldownSeconds}x${cd.charges ?? 1}\n`,
          );
        }
        const sure = cdAvailableAt(prior, t);
        if (!sure && !cdMaybeAvailableAt(prior, t)) continue;
        const last = prior.casts[prior.casts.length - 1];
        ctx.violate(
          "chargelessBatchHasCharge",
          sure ? "ready" : "maybeReady",
          ms,
          `${ctx.roundKey}|${u.id}|${cd.spellId}|${Math.floor(t)}`,
          `${u.name} ${u.spec} ${cd.spellName} ${cd.spellId} batch row at ${t.toFixed(2)}s refused: ${last ? (t - last.timeSeconds).toFixed(1) + "s after the press before" : "no press before"}, model ${cd.cooldownSeconds}s x${cd.charges ?? 1}, earliest ${cd.earliestCooldownSeconds ?? "-"}, last override ${last?.cooldownSecondsOverride ?? "-"}`,
        );
      }
      if (!cd.casts.some((c) => c.timedAtLatest)) continue;
      const hidden = hiddenPressMs(u, cd.spellId, ctx.start).map(
        (ms) => (ms - ctx.start) / 1000,
      );
      if (hidden.length === 0) continue;
      for (const [i, c] of cd.casts.entries()) {
        if (i === 0 || c.freeRecast || !c.timedAtLatest) continue;
        const t = c.timeSeconds;
        if (!hidden.some((h) => Math.abs(h - t) < 0.002)) continue;
        ctx.bump("hiddenPressBeforeBack");
        const prior = before(cd, t);
        if (cdAvailableAt(prior, t) || cdMaybeAvailableAt(prior, t)) continue;
        const last = [...prior.casts, ...(prior.sharedCasts ?? [])].sort(
          (a, b) => a.timeSeconds - b.timeSeconds,
        )[prior.casts.length + (prior.sharedCasts?.length ?? 0) - 1]!;
        ctx.violate(
          "hiddenPressBeforeBack",
          (last as { timedAtLatest?: boolean }).timedAtLatest
            ? "undated"
            : "logged",
          ctx.start + t * 1000,
          `${ctx.roundKey}|${u.id}|${cd.spellId}|${Math.floor(t)}`,
          `${u.name} ${u.spec} ${cd.spellName} ${cd.spellId} hidden press at ${t.toFixed(2)}s: ${(t - last.timeSeconds).toFixed(1)}s after the press before, model ${cd.cooldownSeconds}s x${cd.charges ?? 1}, ${cdSecondsUntilReady(prior, t).toFixed(1)}s short`,
        );
      }
    }
  }
}
