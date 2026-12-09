/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t504.ts — tickets T497 / T504 (GH #257 class 4): `[RES] rdy:` listed an
 * Obsidian Scales charge the game then refused (c8140551 1:26
 * `rdy:Obsidian Scales[1/2]`; the owner's press at 88.6 s got
 * SPELL_CAST_FAILED "Not yet recovered", the two charges spent at 15.9 s and
 * 26.1 s). A forward check from the log, the generalisation of
 * scan5/t136 `restlessBladesRefusedAfterBack` to every cooldown the ledger
 * carries.
 *
 *  - `refusedWhileLedgerReady`: the log owner's own refusals (only the
 *    owner's are logged) of a spell `[RES]` lists (the owner's major
 *    cooldowns, `extractMajorCooldowns`) with a not-ready reason
 *    (`NOT_READY_REASONS`), pressed at least once before, at an instant the
 *    model has the spell certainly back (`cdAvailableAt` on the presses
 *    before, `REFUSED_SLACK_S` after its return). Not judged, each the
 *    log's own reason for the refusal and not the cooldown (T504 triage,
 *    605 | 1215 refusals at the first count): an on-GCD spell with one of
 *    the owner's GCD anchors (`ownerGcdAnchorSeconds`) in the `GCD_S`
 *    before; a press the model itself has spent at the refusal (Feign
 *    Death, whose cooldown starts as the feign ends: 114 | 68); a kick's
 *    school lockout on the owner that stops the spell at that instant, the
 *    product's intervals (`namedCannotCastIntervals`,
 *    `intervalBlocksSpellAt`: 91 | 62). Kind = why the model has it back
 *    (first match: the spell's own cast row follows within
 *    `KEY_REPEAT_AFTER_SUCCESS_S` — the second key press of that cast
 *    logged ahead of it, or the cooldown ending there, 16 | 12; the press
 *    went through inside the GCD after; only through a recovery-rate
 *    window; only by a charge give-back (`chargeEffects.reductions`); only
 *    as a second charge; only by the hasted cooldown; the last press
 *    carries an override; the plain cooldown) and the spell, `xN` for a
 *    multi-charge entry. Checked = the refusals judged, after the GCD
 *    and lockout exclusions; one fact per recharge (the last press before).
 *  - `pressUnderRateWindows` (measured, the other direction): the owner's
 *    presses after the first of an entry with rate windows. Kinds: `needs
 *    the rate` (the model has it back at the press only with the windows:
 *    the log agreeing with them), `too early even with the rate`, `back
 *    either way`. Counted: those presses.
 *  - `pressUnderGiveBacks` (measured): the same three kinds for an entry
 *    with charge give-backs (Barrier Diffusion, Protector of the Frail),
 *    with and without them.
 *  - `chargePressBeforeBack` (measured): a press of a multi-charge entry at
 *    an instant the model has no charge in hand. Counted: its presses
 *    after the first.
 */
import { ownerGcdAnchorSeconds } from "@gladlog/analysis/src/analysis/candidateFindings";
import {
  INTENT_GUARD_GCD_S,
  KEY_REPEAT_AFTER_SUCCESS_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { OFF_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import {
  intervalBlocksSpellAt,
  namedCannotCastIntervals,
} from "@gladlog/analysis/src/utils/cannotCastIntervals";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  cdMaybeAvailableAt,
  cooldownViewBefore,
  extractMajorCooldowns,
} from "@gladlog/analysis/src/utils/cooldowns";

import { type IRoundCtx, nameOf, successesOf, tsOf } from "./ctx";

export const CHECKS = [
  "refusedWhileLedgerReady",
  "pressUnderRateWindows",
  "pressUnderGiveBacks",
  "chargePressBeforeBack",
] as const;
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "pressUnderRateWindows",
  "pressUnderGiveBacks",
  "chargePressBeforeBack",
]);

/** a refusal this soon after an own cast is the global cooldown's */
const GCD_S = INTENT_GUARD_GCD_S;
/** the model's return must be at least this far behind the refusal */
const REFUSED_SLACK_S = 1;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner as any;
  if (!owner) return;
  // the owner's GCD anchors, the product's (`ownerGcdAnchorSeconds`: on-GCD
  // successes and cast-bar starts; an off-GCD press such as Counterspell
  // starts none — codex 85-tk-L5-T504-1 #1)
  const gcdAnchors = ownerGcdAnchorSeconds(owner, ctx.start);
  // the kick lockouts on the owner, the product's intervals
  const lockouts = namedCannotCastIntervals(
    owner,
    new Set(ctx.units.map((u: any) => u.id as string)),
    ctx.units,
  ).filter((iv) => iv.lockout);
  // the entries `[RES]` lists: the owner's major cooldowns
  const ledger = new Map(
    extractMajorCooldowns(owner, ctx.legacy).map((cd) => [cd.spellId, cd]),
  );
  for (const [id, cd] of ledger) {
    if (!cd.rateWindows?.length || cd.isProcOnly) continue;
    for (const [i, c] of cd.casts.entries()) {
      if (i === 0 || c.freeRecast) continue;
      const t = c.timeSeconds;
      const prior = cooldownViewBefore(cd, t);
      const withRate = cdAvailableAt(prior, t) || cdMaybeAvailableAt(prior, t);
      const bare = { ...prior, rateWindows: undefined };
      const without = cdAvailableAt(bare, t) || cdMaybeAvailableAt(bare, t);
      ctx.bump("pressUnderRateWindows");
      ctx.violate(
        "pressUnderRateWindows",
        `${without ? "back either way" : withRate ? "needs the rate" : "too early even with the rate"}: ${nameOf(id)} ${id}`,
        ctx.start + t * 1000,
        `${ctx.roundKey}|${owner.id}|${id}|${Math.floor(t)}`,
        `${nameOf(id)} pressed at ${t.toFixed(2)}s; presses before ${prior.casts.map((x) => x.timeSeconds.toFixed(1)).join(", ")}; model ${cd.cooldownSeconds}s x${cd.charges ?? 1}; windows ${cd.rateWindows.map((w) => `${w.fromSeconds.toFixed(1)}-${w.toSeconds.toFixed(1)} x${w.mult}`).join(" ")}`,
      );
    }
  }
  for (const f of ctx.rawStreams().castFailed) {
    if (f.unitGuid !== owner.id || !NOT_READY_REASONS.has(f.reason)) continue;
    const id = String(f.spellId);
    const t = f.tSeconds;
    if (t < 0) continue;
    // a spell off the global cooldown is never refused for it
    if (
      !OFF_GCD_SPELL_IDS.has(id) &&
      gcdAnchors.some((s) => s <= t && t - s < GCD_S)
    )
      continue;
    const cd = ledger.get(id);
    if (!cd || cd.isProcOnly) continue;
    const prior = cooldownViewBefore(cd, t);
    if (prior.casts.length === 0) continue;
    // a press the ledger holds in the refusal's own millisecond is the press
    // the row was written with: a pet's press of its owner's save logs the
    // owner's not-ready row beside the pet's success (T549, 605 bdce91c4 r1
    // 3:46.535: Master's Call, the pet's 53271 on an ally and the hunter's
    // 272682 "Not yet recovered" in one ms, 176 s after the press before).
    // It holds for every spell, not only a pet's: a double press logs SUCCESS
    // then "Not yet recovered" in the same ms, never a ledger contradiction
    // (T549-2: 605 9 | 1215 19 pre-existing rows left, among them Bloodlust,
    // Heroism, Ironbark, Barkskin, and Feign Death, whose ledger press is the
    // 202748 aura of that ms; each read in the raw log, none a refusal logged
    // before its success). The order inside the ms is not checked:
    // CastFailedEvent carries no line index, and a refusal logged before a
    // success of the same ms is the one shape skipped here that could still be
    // a true violation.
    if (cd.casts.some((c) => Math.abs(c.timeSeconds - t) < 0.0005)) continue;
    // inside a kick's school lockout on the owner the log gives the same
    // reason (T504 triage: 605 91 | 1215 62 refusals); the product's own
    // reading of a lock for a spell at an instant, its end exclusive
    const tMs = ctx.start + t * 1000;
    if (
      lockouts.some(
        (iv) =>
          tMs >= iv.from && tMs < iv.to && intervalBlocksSpellAt(iv, id, tMs),
      )
    )
      continue;
    ctx.bump("refusedWhileLedgerReady");
    const back = REFUSED_SLACK_S + CD_INSTANT_SLACK_S;
    // `cdAvailableAt` reads `CD_INSTANT_SLACK_S` ahead: take it off too
    if (!cdAvailableAt(prior, t - back)) continue;
    const last = prior.casts[prior.casts.length - 1]!;
    const charges = cd.charges ?? 1;
    const next = cd.casts.find((c) => c.timeSeconds > t)?.timeSeconds;
    // triage, first match: why the model and the log disagree
    const bare = { ...prior, rateWindows: undefined };
    // a press the model already has spent at the refusal (Feign Death's
    // cooldown starts as the feign ends: T504 triage, 605 114 | 1215 68)
    if (last.timeSeconds > t - back || !cdAvailableAt(prior, t)) continue;
    // the same spell's own cast row (a success, a cast bar's start) inside
    // the global cooldown after the refusal: the press went through. Within
    // the key-repeat window it may be the second key press of that cast
    // logged ahead of it, or the cooldown ending there — a kind of its own
    // (codex 85-tk-L5-T504-1 #3)
    const afterS = [
      ...successesOf(owner),
      ...((owner.castStartEvents ?? []) as any[]),
    ]
      .filter((c) => String(c.spellId) === id)
      .map((c) => (tsOf(c) - ctx.start) / 1000 - t)
      .filter((d) => d > 0 && d <= GCD_S);
    const through = afterS.some((d) => d <= KEY_REPEAT_AFTER_SUCCESS_S)
      ? "its cast row follows within the key repeat"
      : afterS.length > 0
        ? "pressed through inside the GCD after"
        : undefined;
    const gives: ReadonlyArray<{ atSeconds: number; seconds: number }> =
      (cd as any).chargeEffects?.reductions ?? [];
    const why = through
      ? through
      : cd.rateWindows?.length && !cdAvailableAt(bare, t - back)
        ? "back only by a rate window"
        : gives.length &&
            !cdAvailableAt(
              { ...prior, chargeEffects: undefined } as typeof prior,
              t - back,
            )
          ? "back only by a charge give-back"
          : charges > 1 && !cdAvailableAt({ ...prior, charges: 1 }, t - back)
            ? "back only as a second charge"
            : cd.unhastedCooldownSeconds !== undefined &&
                !cdAvailableAt(
                  { ...prior, cooldownSeconds: cd.unhastedCooldownSeconds },
                  t - back,
                )
              ? "back only by the hasted cooldown"
              : last.cooldownSecondsOverride !== undefined ||
                  last.freeRecast ||
                  last.bonusChargeHeld
                ? "last press carries an override"
                : "back by the plain cooldown";
    ctx.violate(
      "refusedWhileLedgerReady",
      `${why}: ${nameOf(id)} ${id}${charges > 1 ? ` x${charges}` : ""}`,
      ctx.start + t * 1000,
      `${ctx.roundKey}|${owner.id}|${id}|${last.timeSeconds.toFixed(1)}`,
      `${nameOf(id)} refused at ${t.toFixed(2)}s (${f.reason}); presses before ${prior.casts.map((c) => c.timeSeconds.toFixed(1)).join(", ")}; next press ${next?.toFixed(1) ?? "none"}; ${(t - last.timeSeconds).toFixed(1)}s after the last; model ${cd.cooldownSeconds}s${cd.unhastedCooldownSeconds !== undefined ? ` (unhasted ${cd.unhastedCooldownSeconds}s)` : ""} x${charges}${last.cooldownSecondsOverride !== undefined ? `, last press override ${last.cooldownSecondsOverride}s` : ""}${cd.rateWindows?.length ? `, ${cd.rateWindows.length} rate windows` : ""}${
        gives.length
          ? `, give-backs ${gives
              .filter((g) => g.atSeconds <= t)
              .map((g) => `${g.atSeconds.toFixed(1)} -${g.seconds}`)
              .join(" ")}`
          : ""
      } (spec ${owner.spec})`,
    );
  }
  // a press of a multi-charge entry the model has nothing in hand for
  for (const [id, cd] of ledger) {
    if ((cd.charges ?? 1) < 2 || cd.isProcOnly) continue;
    for (const [i, c] of cd.casts.entries()) {
      if (i === 0 || c.freeRecast) continue;
      const t = c.timeSeconds;
      const prior = cooldownViewBefore(cd, t);
      ctx.bump("chargePressBeforeBack");
      if (cdAvailableAt(prior, t) || cdMaybeAvailableAt(prior, t)) continue;
      ctx.violate(
        "chargePressBeforeBack",
        `${nameOf(id)} ${id}`,
        ctx.start + t * 1000,
        `${ctx.roundKey}|${owner.id}|${id}|${Math.floor(t)}`,
        `${nameOf(id)} pressed at ${t.toFixed(2)}s; presses before ${prior.casts.map((x) => x.timeSeconds.toFixed(1)).join(", ")}; model ${cd.cooldownSeconds}s x${cd.charges} (spec ${owner.spec})`,
      );
    }
  }
  // the other direction for a charge entry's give-backs
  for (const [id, cd] of ledger) {
    const gives = (cd as any).chargeEffects?.reductions as
      unknown[] | undefined;
    if (!gives?.length || cd.isProcOnly) continue;
    for (const [i, c] of cd.casts.entries()) {
      if (i === 0 || c.freeRecast) continue;
      const t = c.timeSeconds;
      const prior = cooldownViewBefore(cd, t);
      const withIt = cdAvailableAt(prior, t) || cdMaybeAvailableAt(prior, t);
      const bare = { ...prior, chargeEffects: undefined } as typeof prior;
      const without = cdAvailableAt(bare, t) || cdMaybeAvailableAt(bare, t);
      ctx.bump("pressUnderGiveBacks");
      ctx.violate(
        "pressUnderGiveBacks",
        `${without ? "back either way" : withIt ? "needs the give-back" : "too early even with the give-back"}: ${nameOf(id)} ${id}`,
        ctx.start + t * 1000,
        `${ctx.roundKey}|${owner.id}|${id}|${Math.floor(t)}`,
        `${nameOf(id)} pressed at ${t.toFixed(2)}s; presses before ${prior.casts.map((x) => x.timeSeconds.toFixed(1)).join(", ")}; model ${cd.cooldownSeconds}s x${cd.charges ?? 1} (spec ${owner.spec})`,
      );
    }
  }
}
