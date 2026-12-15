/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, deathRecords) */
/**
 * scan5/t672.ts — pipeline T672 (user ruling R234, 2026-12-12): a defensive
 * whose school an enemy kick locked inside the lethal window, and that with
 * the holder's controls and its own cooldown never had one contiguous
 * pressable second there, is no "available but unused" defensive.
 *
 *  - `kickLockedUnused`: a `[DEATH]  P(…) … (Unused: X, Y)` entry, the dying
 *    unit's own button (onSelf).
 *  - `kickLockedAvailable`: a KILL SEQUENCE `[DEFENSIVE AVAILABLE]  P: X
 *    available but unused` line, the holder P's button, onSelf when P is the
 *    round's first dead unit.
 *
 * The verdict is the producer's own predicate (`kickClosesButtonAtDeath`)
 * over the producer's inputs: the holder's cooldown rows
 * (`extractMajorCooldowns(…, { withBaselineOnly: true })`, matched by the
 * printed name — `kitSpellNameOf` for the Unused list, the row's own name for
 * the kill sequence), its control summary (`analyzePlayerCCAndTrinket` with
 * the other side's pets and the round's cast-failed rows), the round's units
 * and the death record's own instant. Kind = the button's name.
 */
import { enemySourceIds } from "@gladlog/analysis/src/utils/cannotCastIntervals";
import { analyzePlayerCCAndTrinket } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  extractMajorCooldowns,
  kitSpellNameOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import { kickClosesButtonAtDeath } from "@gladlog/analysis/src/utils/deathOutcomeAnalysis";
import type { ICombatUnit } from "@gladlog/parser-compat";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["kickLockedUnused", "kickLockedAvailable"] as const;

const DEATH_UNUSED =
  /^\s*(\d+:\d\d)\s+\[DEATH\]\s+(\d+)\(.*?\(Unused: ([^)]+)\)/;
const AVAILABLE =
  /^\s*(\d+:\d\d)\s+\[DEFENSIVE AVAILABLE\]\s+(\d+)\([^)]*\): (.+?)(?: \([^)]*\))? available but unused/;

function deathSecondsOf(ctx: IRoundCtx, unit: any): number[] {
  return ((unit?.deathRecords ?? []) as any[]).map(
    (d) => (d.timestamp - ctx.legacy.startTime) / 1000,
  );
}

function closes(
  ctx: IRoundCtx,
  holder: any,
  cd: any,
  deathSeconds: number,
  onSelf: boolean,
): boolean {
  const roundUnits = Object.values(ctx.legacy.units ?? {}) as ICombatUnit[];
  const opponents = (ctx.players as ICombatUnit[]).filter(
    (u) => u.reaction !== holder.reaction,
  );
  const oppIds = new Set(opponents.map((o) => o.id));
  let castFailed;
  try {
    castFailed = ctx.rawStreams().castFailed;
  } catch {
    castFailed = undefined;
  }
  const summary = analyzePlayerCCAndTrinket(
    holder,
    opponents,
    ctx.legacy,
    roundUnits.filter((u) => u.ownerId && oppIds.has(u.ownerId)),
    castFailed,
  );
  return kickClosesButtonAtDeath({
    holder,
    summary,
    hostileIds: enemySourceIds(opponents, roundUnits),
    spellId: cd.spellId,
    units: roundUnits,
    matchStartMs: ctx.legacy.startTime,
    deathSeconds,
    onSelf,
    cd,
  });
}

function cdsOf(ctx: IRoundCtx, unit: any): any[] {
  try {
    return extractMajorCooldowns(unit, ctx.legacy, { withBaselineOnly: true });
  } catch {
    return [];
  }
}

export function run(ctx: IRoundCtx): void {
  // the round's first death, the kill sequence's death
  const firstDeath = (ctx.players as any[])
    .flatMap((u) => deathSecondsOf(ctx, u).map((s) => ({ u, s })))
    .sort((a, b) => a.s - b.s)[0];
  for (const line of ctx.lines) {
    const d = DEATH_UNUSED.exec(line);
    if (d) {
      const unit: any = ctx.unitOfPid(d[2]);
      if (!unit) continue;
      const printedS = secOf(d[1]!);
      const deathS = deathSecondsOf(ctx, unit).find(
        (s) => Math.floor(s) === printedS,
      );
      if (deathS === undefined) continue;
      const cds = cdsOf(ctx, unit);
      for (const raw of d[3]!.split(", ")) {
        const name = raw.trim();
        ctx.bump("kickLockedUnused");
        const cd = cds.find((c) => kitSpellNameOf(c, unit) === name);
        if (!cd || !closes(ctx, unit, cd, deathS, true)) continue;
        ctx.violate(
          "kickLockedUnused",
          name,
          ctx.legacy.startTime + deathS * 1000,
          `${unit.id}|${cd.spellId}|${Math.round(deathS * 1000)}`,
          `${name} listed unused at ${d[2]}'s death ${deathS.toFixed(3)}s: a kick locked its school in the lethal window and it had no contiguous pressable second`,
          line,
        );
      }
      continue;
    }
    const a = AVAILABLE.exec(line);
    if (!a || !firstDeath) continue;
    const holder: any = ctx.unitOfPid(a[2]);
    if (!holder) continue;
    const name = a[3]!;
    ctx.bump("kickLockedAvailable");
    const cd = cdsOf(ctx, holder).find((c) => c.spellName === name);
    if (
      !cd ||
      !closes(ctx, holder, cd, firstDeath.s, holder.id === firstDeath.u.id)
    )
      continue;
    ctx.violate(
      "kickLockedAvailable",
      name,
      ctx.legacy.startTime + firstDeath.s * 1000,
      `${holder.id}|${cd.spellId}|${Math.round(firstDeath.s * 1000)}`,
      `${name} of ${a[2]} available but unused at the ${firstDeath.s.toFixed(3)}s death: a kick locked its school in the lethal window and it had no contiguous pressable second`,
      line,
    );
  }
}
