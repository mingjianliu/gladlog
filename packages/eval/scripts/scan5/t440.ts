/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, the cooldown ledger) */
/**
 * scan5/t440.ts — pipeline ticket T440 (GH #225 E4 + R5, user ruling R5
 * 2026-12-02): a ready baseline defensive the owner never pressed this round
 * (`IMajorCooldownInfo.baselineOnly`, ruling P-W6) counts as available.
 * P-W6 blocks the positive "should have pressed" accusation only.
 *
 *  - `stayedInNoDefensiveWhileReady`: counted — every STAYED IN line that
 *    says `no defensive CD available` (plain, or `… at the start (X back at
 *    m:ss)`). Truth is the owner's loadout ledger
 *    (`extractMajorCooldowns(…, { withBaselineOnly: true })`, the rows [RES]
 *    prints): a major Defensive row (`isNotMajorDefensive` false) ready for
 *    the whole of the line's first printed second contradicts it (1449b795
 *    r0 1:14: Unending Resolve). The whole second, because the line samples
 *    the span's own start instant and prints its floor. Kinds: `a
 *    baseline-only row ready`, `an evidence-owned row ready`.
 *  - `cheaperIgnoresBaselineFlag`: counted — every press of a Defensive row
 *    in the owner's ledger. `findCheaperDefensiveAlternatives` at the press
 *    names the same buttons with the ledger's `baselineOnly` flags as
 *    without them: whether a button is offered never depends on a press
 *    later in the round (e878f487 0:23: Divine Protection). No caller gate
 *    is applied on either side. Kind: `depends on the flag`.
 */
import { extractMajorCooldowns } from "@gladlog/analysis";
import { isNotMajorDefensive } from "@gladlog/analysis/src/data/abilityProfile";
import { findCheaperDefensiveAlternatives } from "@gladlog/analysis/src/utils/cooldowns";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = [
  "stayedInNoDefensiveWhileReady",
  "cheaperIgnoresBaselineFlag",
] as const;

const NO_DEF =
  /^\s*(\d+:\d\d)–(\d+:\d\d) \[.* — no defensive CD available(?: at the start \(.*\))?/;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  let ledger: any[];
  try {
    ledger = extractMajorCooldowns(ctx.owner, ctx.legacy, {
      withBaselineOnly: true,
    });
  } catch {
    return;
  }
  const majors = ledger.filter(
    (cd) => cd.tag === "Defensive" && !isNotMajorDefensive(cd.spellId),
  );
  const readyThrough = (cd: any, from: number, to: number): boolean =>
    (cd.readyWindows ?? cd.availableWindows).some(
      (w: any) => w.fromSeconds <= from && w.toSeconds >= to,
    );
  const A = "stayedInNoDefensiveWhileReady";
  for (const l of ctx.lines) {
    const m = NO_DEF.exec(l);
    if (!m) continue;
    ctx.bump(A);
    const a = secOf(m[1]!);
    const ready = majors.filter((cd) => readyThrough(cd, a, a + 1));
    if (ready.length === 0) continue;
    ctx.violate(
      A,
      ready.some((cd) => !cd.baselineOnly)
        ? "an evidence-owned row ready"
        : "a baseline-only row ready",
      ctx.start + a * 1000,
      `${ctx.owner.id}:${a}`,
      `STAYED IN ${m[1]}–${m[2]} says no defensive CD available; ready through ${m[1]}: ${ready.map((cd) => cd.spellName).join(", ")}`,
      l.trim().slice(0, 220),
    );
  }
  const B = "cheaperIgnoresBaselineFlag";
  const stripped = ledger.map((cd) => {
    const { baselineOnly: _flag, ...rest } = cd;
    return rest;
  });
  for (const cd of ledger) {
    if (cd.tag !== "Defensive") continue;
    for (const cast of cd.casts) {
      ctx.bump(B);
      const withFlag = findCheaperDefensiveAlternatives(
        cd,
        ledger,
        cast.timeSeconds,
      );
      const without = findCheaperDefensiveAlternatives(
        cd,
        stripped as any,
        cast.timeSeconds,
      );
      const lost = without.filter((n) => !withFlag.includes(n));
      if (lost.length === 0) continue;
      ctx.violate(
        B,
        "depends on the flag",
        ctx.start + cast.timeSeconds * 1000,
        `${ctx.owner.id}:${cd.spellId}:${Math.floor(cast.timeSeconds)}`,
        `${cd.spellName} at ${cast.timeSeconds.toFixed(1)}s: ${lost.join(", ")} offered only once pressed in the round`,
        "",
      );
    }
  }
}
