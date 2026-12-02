/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t460.ts — ticket T460 (GH #255 M1–M3): what the desktop death recap
 * says about a death, read through the renderer's own functions
 * (`deathRecapsOfLegacy` → `deathReasons`, `headlineRecapOfLegacy`) once per
 * round, both sides' deaths. No prompt line is read: the report's headline,
 * the GCD lane notes and the death card are not in the capture.
 *
 *  - `deathNoteExternalGiven` (M1): a "could have given" entry
 *    (`deathReasons(recap).missed`) whose caster's log rows say the external
 *    was given: a SPELL_CAST_SUCCESS of that spell on the victim inside the
 *    last `EXTERNAL_FREE_WINDOW_S` (`cast on the victim`), else the spell's
 *    aura from that caster open on the victim at the death — its last
 *    APPLIED / REFRESH / REMOVED row there is no REMOVED before the death
 *    and is at most `OPEN_AURA_MAX_MS` old (`aura on the victim`). Counted: every such entry.
 *  - `deathNoteExternalGate` (M2): a "could have given" entry analysis's
 *    feasibility gate refuses — `givableExternalsAtDeath` over
 *    `externalUnusedInputOf` for that caster, the ledger built here
 *    (`extractMajorCooldowns`), does not hold the spell (`gate refuses`).
 *    The gate is the reference, not re-derived. Counted: every entry.
 *  - `headlineDeathPlayable` (M3): the headline's death
 *    (`headlineRecapOfLegacy`, no fallback) is after the round's last
 *    playable instant, the capture's own `roundEndAt` (`after the playable
 *    end`). Counted: every round with a headline.
 *  - `deathCounterfactualNotGivable` (measured, not in the total — the card
 *    prints the prompt's own counterfactual, `computeMissedExternalCounterfactuals`,
 *    and this ticket leaves it): a decisive `missed-external` counterfactual
 *    on the death card whose external `couldGive` refuses (`priced, not
 *    givable`). Counted: every such counterfactual.
 */
import {
  analyzePlayerCCAndTrinket,
  externalUnusedInputOf,
  extractMajorCooldowns,
  givableExternalsAtDeath,
} from "@gladlog/analysis";
import { EXTERNAL_FREE_WINDOW_S } from "@gladlog/analysis/src/analysis/candidates/death";

import {
  deathReasons,
  headlineRecapOfLegacy,
} from "../../../desktop/src/renderer/src/report/derive/deathReasons";
import { deathRecapsOfLegacy } from "../../../desktop/src/renderer/src/report/derive/deathRecap";
import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  REFRESH,
  REMOVED,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "deathNoteExternalGiven",
  "deathNoteExternalGate",
  "headlineDeathPlayable",
  "deathCounterfactualNotGivable",
] as const;
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "deathCounterfactualNotGivable",
]);

/** An open aura row older than this is a lost REMOVED, not an external
 * still up: the longest of these auras lasts 12 s (1215 s1/81 r5: a Pain
 * Suppression "on" for 33 s). */
const OPEN_AURA_MAX_MS = 20_000;

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const recaps = deathRecapsOfLegacy(ctx.legacy, "en");
  if (recaps.length === 0) return;
  const units = ctx.units;
  const players = ctx.players;
  for (const r of recaps) {
    const victim = ctx.legacy.units[r.unitId];
    if (!victim) continue;
    const deathMs = ctx.start + r.deathS * 1000;
    const team = players.filter((p: any) => p.reaction === victim.reaction);
    const enemies = players.filter((p: any) => p.reaction !== victim.reaction);
    for (const h of r.counterfactuals) {
      if (h.source !== "missed-external") continue;
      ctx.bump("deathCounterfactualNotGivable");
      const m = r.missedExternals.find(
        (x) => x.casterName === h.casterName && x.spellId === h.spellId,
      );
      if (!m?.couldGive)
        ctx.violate(
          "deathCounterfactualNotGivable",
          "priced, not givable",
          Math.round(deathMs),
          `${r.unitId}|${Math.round(deathMs)}|${h.casterName}|${h.spellId}`,
          `${h.casterName}'s ${h.spellName} at ${victim.name}'s death ${fmtS(r.deathS)}: priced as decisive (${h.savedPctMaxHp}% of max HP), the gate refuses it`,
        );
    }
    for (const m of deathReasons(r).missed) {
      const caster = team.find((p: any) => p.name === m.casterName);
      if (!caster) continue;
      const factId = `${r.unitId}|${Math.round(deathMs)}|${caster.id}|${m.spellId}`;
      const what = `${m.casterName}'s ${m.spellName} at ${victim.name}'s death ${fmtS(r.deathS)}`;

      ctx.bump("deathNoteExternalGiven");
      const cast = successesOf(caster).find(
        (c: any) =>
          c.spellId === m.spellId &&
          c.destUnitId === victim.id &&
          tsOf(c) >= deathMs - EXTERNAL_FREE_WINDOW_S * 1000 &&
          tsOf(c) <= deathMs,
      );
      let last: any;
      for (const a of (victim.auraEvents ?? []) as any[]) {
        if (a.spellId !== m.spellId || a.srcUnitId !== caster.id) continue;
        if (tsOf(a) >= deathMs) break;
        const e = ev(a);
        if (e === APPLIED || e === REFRESH || e === REMOVED) last = a;
      }
      if (cast)
        ctx.violate(
          "deathNoteExternalGiven",
          "cast on the victim",
          Math.round(deathMs),
          factId,
          `${what}: cast on the victim ${((deathMs - tsOf(cast)) / 1000).toFixed(1)} s before the death`,
        );
      else if (
        last &&
        ev(last) !== REMOVED &&
        deathMs - tsOf(last) <= OPEN_AURA_MAX_MS
      )
        ctx.violate(
          "deathNoteExternalGiven",
          "aura on the victim",
          Math.round(deathMs),
          factId,
          `${what}: its aura from the caster on the victim since ${fmtS((tsOf(last) - ctx.start) / 1000)}`,
        );

      ctx.bump("deathNoteExternalGate");
      let givable: boolean;
      try {
        givable = givableExternalsAtDeath(
          externalUnusedInputOf({
            combat: ctx.legacy,
            units,
            start: ctx.start,
            enemies,
            owner: caster,
            victim,
            deathT: r.deathS,
            ownerCds: extractMajorCooldowns(caster, ctx.legacy),
            ownerCcInstances: () =>
              analyzePlayerCCAndTrinket(
                caster,
                enemies,
                ctx.legacy,
                units.filter((u: any) =>
                  enemies.some((e: any) => e.id === u.ownerId),
                ),
              ).ccInstances,
          }),
        ).some((g) => g.cd.spellId === m.spellId);
      } catch {
        givable = false;
      }
      if (!givable)
        ctx.violate(
          "deathNoteExternalGate",
          "gate refuses",
          Math.round(deathMs),
          factId,
          `${what}: not ready and free for long enough in the last ${EXTERNAL_FREE_WINDOW_S} s`,
        );
    }
  }
  const head = headlineRecapOfLegacy(recaps, ctx.legacy, false);
  if (head) {
    ctx.bump("headlineDeathPlayable");
    const headMs = ctx.start + head.deathS * 1000;
    if (headMs > ctx.roundEndAt)
      ctx.violate(
        "headlineDeathPlayable",
        "after the playable end",
        Math.round(headMs),
        `${head.unitId}|${Math.round(headMs)}`,
        `headline death ${head.unitName} ${fmtS(head.deathS)}, the round was decided at ${fmtS((ctx.roundEndAt - ctx.start) / 1000)}`,
      );
  }
}
