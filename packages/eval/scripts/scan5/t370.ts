/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t370.ts — ticket T370 (GH #143 item 3): "how long was this control
 * going to run" has two computations, and they must give one answer.
 *
 *  - `ccExpectedLengthAgreement`: for every control on a player (both sides,
 *    once per round), the control summary's length (`analyzePlayerCCAndTrinket`
 *    → `expectedDurationSeconds`: the length the `[CC ON TEAM]` / `[CC ON
 *    ENEMY]` line and the break binder (`officialEndMs`, "cut short") read —
 *    the caster looked up among the holder's enemies and their pets, the DR
 *    level from the summary's own window walk) against the one the
 *    `[CC BROKEN]` / `[CC REMOVED]` "Ns left" reads (`ccRemainingSeconds` at
 *    the landing — the caster among the players, the DR level from
 *    `buildCcCategoryHistory` / `drLevelAtLanding`). Both are
 *    `ccFullDurationForApplication` × `drDurationFactor`; they differ by
 *    0.05 s or more → a violation, kind = caster `player` / `pet`. Counted:
 *    every control with a summary length the break reading also has.
 *    `noBreakReading` (not in the total): the break reading has none.
 *    Measured when added (2026-11-29): 0 of 23,820 (605) | 0 of 19,233 (1215)
 *    on friendly holders.
 */
import {
  ccLandingStateAtMs,
  ccRemainingSeconds,
} from "@gladlog/analysis/src/utils/ccBreakAnalysis";
import {
  analyzePlayerCCAndTrinket,
  ccLengthIsDrEvidence,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { fmtS, type IRoundCtx } from "./ctx";

export const CHECKS = ["ccExpectedLengthAgreement"] as const;
const C = "ccExpectedLengthAgreement";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `${C}|noBreakReading`,
]);

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const players = ctx.players;
  const unitById = new Map<string, any>(ctx.units.map((u: any) => [u.id, u]));
  const playerById = new Map<string, any>(players.map((u: any) => [u.id, u]));
  const roundEnd = roundEndMs(ctx.legacy, players);
  for (const p of players) {
    const foes = players.filter((u: any) => u.reaction !== p.reaction);
    const foeIds = new Set(foes.map((u: any) => u.id));
    const foePets = ctx.units.filter(
      (u: any) => !u.info && u.ownerId && foeIds.has(u.ownerId),
    );
    let summary: any;
    try {
      summary = analyzePlayerCCAndTrinket(p, foes, ctx.legacy, foePets);
    } catch {
      continue;
    }
    for (const cc of summary.ccInstances ?? []) {
      if (cc.expectedDurationSeconds === undefined) continue;
      const applyMs = ctx.start + Math.round(cc.atSeconds * 1000);
      const alt = ccRemainingSeconds({
        spellId: cc.spellId,
        holder: p,
        caster: playerById.get(cc.sourceId),
        applyMs,
        endMs: applyMs,
        srcUnitId: cc.sourceId,
        matchStartMs: ctx.start,
        landing: ccLandingStateAtMs(p, cc.spellId, applyMs),
        unitById,
        lengthIsDrEvidence: ccLengthIsDrEvidence,
        roundEndAtMs: roundEnd,
      });
      ctx.bump(C);
      if (alt === null) {
        ctx.violate(
          C,
          "noBreakReading",
          applyMs,
          `${p.name}|${cc.spellId}|${cc.atSeconds}`,
          `${cc.spellName} on ${p.name} @${fmtS(cc.atSeconds)}: summary ${cc.expectedDurationSeconds.toFixed(2)}s, no break reading`,
        );
        continue;
      }
      if (Math.abs(alt - cc.expectedDurationSeconds) < 0.05) continue;
      const pet = !playerById.has(cc.sourceId);
      ctx.violate(
        C,
        pet ? "pet" : "player",
        applyMs,
        `${p.name}|${cc.spellId}|${cc.atSeconds}`,
        `${cc.spellName} on ${p.name} @${fmtS(cc.atSeconds)}: summary ${cc.expectedDurationSeconds.toFixed(2)}s (DR ${cc.drInfo?.level ?? "?"}), break reading ${alt.toFixed(2)}s`,
      );
    }
  }
}
