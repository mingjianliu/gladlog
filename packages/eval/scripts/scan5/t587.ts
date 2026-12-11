/** Check rendered defensive reach with the holder's parsed talent evidence. */
import { allyReachBySpell } from "../../src/quality/coverageManifest";
import { checkSelfOnlyDefensiveClaims } from "../../src/quality/promptQualityCheck";
import type { IRoundCtx } from "./ctx";

const CHECK = "selfOnlyDefensiveClaims";
export const CHECKS = [CHECK] as const;

export function run(ctx: IRoundCtx): void {
  ctx.bump(CHECK);
  const players = ctx.players.map((unit) => ({
    name: unit.name,
    allyReachBySpell: allyReachBySpell(unit),
  }));
  const failures = checkSelfOnlyDefensiveClaims(ctx.lines, players);
  failures.forEach((detail, i) => {
    ctx.violate(CHECK, "holder reach", ctx.start, `${ctx.ref.where}|${i}`, detail);
  });
}
