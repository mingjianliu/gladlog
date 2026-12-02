/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t318.ts — ticket T318: a teammate's Lead the Charge (Paladin 469780:
 * "Divine Steed reduces the cooldown of nearby allies' major movement
 * ability by 3 sec") on the cooldown model, both directions. The audit found
 * `back` printed 3–6 s after the observed re-press of Shimmer and Divine
 * Steed (c96dcb74 r1 0:19, 90c01e7f r2 3:26).
 *
 * Every player, every "major movement ability" (Time Spiral's per-class
 * list, `TIME_SPIRAL_FREE_PRESSES`, read as a list only — the candidates,
 * wider than the classes the row is established for, so the classes left
 * out stay counted), on the entry the lines read (`unitCooldownEntry`). The
 * two groups are told apart by the producer's own reading of the teammates'
 * triggers (`allyCooldownTriggersOf`): a press with at least one such
 * trigger in the round before it, and a press with none. A change of the
 * row moves presses between the groups: compare the two groups' sum.
 *
 *  - `moveRepressAllyCharge` / `moveRepressNoAllyCharge`: a press after the
 *    first, not a free one, that the model has impossible with the presses
 *    before it (`cdAvailableAt`, then `cdMaybeAvailableAt`). Kind = the
 *    spell. Checked = the presses judged. The detail lists every Divine
 *    Steed of a talent-holding teammate before the press with the distance
 *    the producer reads (`yardsBetweenAt`), `*` on the ones it counted.
 *  - `moveRefusedAllyCharge` / `moveRefusedNoAllyCharge`: the log owner's
 *    own refusals (only the owner's are logged) of such a spell with a
 *    not-ready reason (`NOT_READY_REASONS`), no own cast success in the
 *    `GCD_S` before it (an off-GCD spell, `OFF_GCD_SPELL_IDS`, is set aside
 *    only inside `SAME_PRESS_S` of its own cast row: the key held down), at
 *    an instant the model has the spell certainly back (`cdAvailableAt` on
 *    the presses before, both at the refusal and `REFUSED_SLACK_S` before
 *    it), inside the round (`roundEndMs`). Kind = the spell. Checked = the
 *    refusals judged.
 */
import {
  INTENT_GUARD_GCD_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { OFF_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import {
  ALLY_CAST_COOLDOWN_REDUCTIONS,
  TIME_SPIRAL_FREE_PRESSES,
} from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import {
  allyCooldownTriggersOf,
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  cdMaybeAvailableAt,
  cdSecondsUntilReady,
  type IMajorCooldownInfo,
  playerTalentIdSets,
  unitCooldownEntry,
  yardsBetweenAt,
} from "@gladlog/analysis/src/utils/cooldowns";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { type IRoundCtx, nameOf, successesOf, tsOf } from "./ctx";

export const CHECKS = [
  "moveRepressAllyCharge",
  "moveRepressNoAllyCharge",
  "moveRefusedAllyCharge",
  "moveRefusedNoAllyCharge",
] as const;

const LEAD_THE_CHARGE = "469780";
const ROW = ALLY_CAST_COOLDOWN_REDUCTIONS[LEAD_THE_CHARGE]!;
/** a refusal this soon after an own cast is the global cooldown's */
const GCD_S = INTENT_GUARD_GCD_S;
/** the model's return must be at least this far behind the refusal */
const REFUSED_SLACK_S = 1;
/**
 * A refusal of an off-GCD spell this soon after its own cast row is the same
 * key press repeated. Measured on the 605 | 1215 sets: 364 | 515 of the
 * off-GCD refusals the model had "back" sat within 0.5 s of the spell's own
 * row, 10 | 20 between 0.5 and 1.5 s.
 */
const SAME_PRESS_S = 0.5;

/** the entry as it stood before `t`: its later presses out, and the charge
 * simulation's give-backs from `t` on with them (a Steed 0.25 s after a
 * press is inside `cdAvailableAt`'s look-ahead and must not explain it) */
function before(cd: IMajorCooldownInfo, t: number): IMajorCooldownInfo {
  const keep = (c: { timeSeconds: number }) => c.timeSeconds < t;
  const fx = cd.chargeEffects;
  return {
    ...cd,
    casts: cd.casts.filter(keep),
    ...(cd.sharedCasts ? { sharedCasts: cd.sharedCasts.filter(keep) } : {}),
    ...(fx?.reductions
      ? {
          chargeEffects: {
            ...fx,
            reductions: fx.reductions.filter((r) => r.atSeconds < t),
          },
        }
      : {}),
  };
}

/** every Divine Steed of a teammate holding the talent before `toS`, with
 * the distance the producer reads (`yardsBetweenAt`) — in range or not; the
 * ones the producer counted are marked `*` */
function triggerList(ctx: IRoundCtx, u: any, id: string, toS: number): string {
  const counted = new Set(
    allyCooldownTriggersOf(u, ctx.legacy, id).map((g) => g.atMs),
  );
  return (ctx.players as any[])
    .filter((m) => m.id !== u.id && m.reaction === u.reaction)
    .flatMap((m) =>
      successesOf(m)
        .filter(
          (c) =>
            ROW.triggerCastIds.includes(String(c.spellId)) &&
            (tsOf(c) - ctx.start) / 1000 < toS &&
            playerTalentIdSets(m).talentedSpellIds?.has(LEAD_THE_CHARGE),
        )
        .map((c) => {
          const d = yardsBetweenAt(m, u, tsOf(c));
          return {
            atMs: tsOf(c),
            text: `${((tsOf(c) - ctx.start) / 1000).toFixed(1)}s/${d === undefined ? "?" : d.toFixed(0)}yd${counted.has(tsOf(c)) ? "*" : ""}`,
          };
        }),
    )
    .sort((a, b) => a.atMs - b.atMs)
    .map((x) => x.text)
    .join(" ");
}

export function run(ctx: IRoundCtx): void {
  // movement abilities only: a `notMovement` row (the Mistweaver set's
  // kicks, pipeline T360 codex -1 #4) is not one Lead the Charge reads
  const targets = Object.values(TIME_SPIRAL_FREE_PRESSES)
    .filter((r) => !r.notMovement)
    .flatMap((r) => r.spellIds);
  const groupOf = (u: any, id: string, t: number) =>
    allyCooldownTriggersOf(u, ctx.legacy, id).some(
      (g) => (g.atMs - ctx.start) / 1000 < t,
    )
      ? "AllyCharge"
      : "NoAllyCharge";
  if (ctx.firstOwnerOfRound)
    for (const u of ctx.players as any[]) {
      const seen = new Set<string>();
      for (const id of targets) {
        const cd = unitCooldownEntry(u, ctx.legacy, id);
        if (!cd || seen.has(String(cd.spellId))) continue;
        seen.add(String(cd.spellId));
        for (const [i, c] of cd.casts.entries()) {
          if (i === 0 || c.freeRecast) continue;
          const t = c.timeSeconds;
          const check = `moveRepress${groupOf(u, id, t)}`;
          ctx.bump(check);
          const prior = before(cd, t);
          if (cdAvailableAt(prior, t) || cdMaybeAvailableAt(prior, t)) continue;
          const last = prior.casts[prior.casts.length - 1]!.timeSeconds;
          ctx.violate(
            check,
            nameOf(id),
            ctx.start + t * 1000,
            `${ctx.roundKey}|${u.id}|${id}|${Math.floor(t)}`,
            `${u.spec} ${nameOf(id)} at ${t.toFixed(2)}s: ${(t - last).toFixed(1)}s after the press before, model ${cd.cooldownSeconds}s x${cd.charges ?? 1}, ${cdSecondsUntilReady(prior, t).toFixed(1)}s short; ally triggers before: ${triggerList(ctx, u, id, t) || "none"}`,
          );
        }
      }
    }
  const owner = ctx.owner as any;
  if (!owner) return;
  const ownRows = successesOf(owner).map((c) => ({
    id: String(c.spellId),
    s: (tsOf(c) - ctx.start) / 1000,
  }));
  const own = ownRows.map((r) => r.s);
  const roundEnd = roundEndMs(ctx.legacy);
  for (const f of ctx.rawStreams().castFailed) {
    if (f.unitGuid !== owner.id || !NOT_READY_REASONS.has(f.reason)) continue;
    const id = String(f.spellId);
    if (!targets.includes(id)) continue;
    const t = f.tSeconds;
    // a refusal after the round's end (`roundEndMs`, where the ledger stops)
    // is not judged (codex 85-tk-L9-T318-1c #3)
    if (ctx.start + t * 1000 >= roundEnd) continue;
    // an off-GCD spell (Shimmer) is not refused by the global cooldown
    if (
      OFF_GCD_SPELL_IDS.has(id)
        ? ownRows.some((r) => r.id === id && r.s <= t && t - r.s < SAME_PRESS_S)
        : own.some((s) => s <= t && t - s < GCD_S)
    )
      continue;
    const cd = unitCooldownEntry(owner, ctx.legacy, id);
    if (!cd) continue;
    const prior = before(cd, t);
    if (prior.casts.length === 0) continue;
    const check = `moveRefused${groupOf(owner, id, t)}`;
    ctx.bump(check);
    // `cdAvailableAt` reads `CD_INSTANT_SLACK_S` ahead: take it off too.
    // Back at the margin AND at the refusal: a charge spent inside the
    // margin leaves the spell back a second ago and gone now (codex
    // 85-tk-L9-T318-1c #1: Roll spent 15.00 s, refused 15.63 s)
    if (
      !cdAvailableAt(prior, t - REFUSED_SLACK_S - CD_INSTANT_SLACK_S) ||
      !cdAvailableAt(prior, t - CD_INSTANT_SLACK_S)
    )
      continue;
    const last = prior.casts[prior.casts.length - 1]!.timeSeconds;
    ctx.violate(
      check,
      nameOf(id),
      ctx.start + t * 1000,
      `${ctx.roundKey}|${owner.id}|${id}|${Math.floor(t)}`,
      `${owner.spec} ${nameOf(id)} refused at ${t.toFixed(2)}s (${f.reason}), ${(t - last).toFixed(1)}s after the press before; the model has it back; ally triggers before: ${triggerList(ctx, owner, id, t) || "none"}`,
    );
  }
}
