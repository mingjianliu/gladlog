/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, absorbsIn) */
/**
 * scan5/allyShield.ts — D37 of the round-7 audit (fact7 F21, user ruling
 * 2026-10-30): an absorb shield an ally pressed on the target ends
 * `defenseless`, as the target's own pressed shield does.
 *
 * `allyShieldDefenseless`: every `[KILL WINDOW] … (defenseless a–b)` and
 * `[VULNERABLE] … no major defensives` span. Log truth: an absorb row on the
 * target inside the span, from a shield of a same-side other unit, with a
 * SPELL_CAST_SUCCESS of that unit at the target that names the shield or makes
 * it (the riders' table lookup is fine: it is a lookup), from a second before
 * the run's start to the row, and at most a minute before the row. A run starts
 * at an APPLIED, or at a REFRESH its source's press sits beside (a re-press on
 * somebody else that carries the aura here: Reversion's echo, 19-1 4:39). A
 * proc shield with no such press is no violation. A press with no target
 * (fact8 D10, multi-target Void Shield) counts when it sits beside the run's
 * start. A run starts no later than the shield's first absorb for the target
 * since it last came off (fact11 D19: an APPLIED re-stated late, after the
 * target was unseen). Pipeline T621 (ruling R173): a run that starts while
 * the target carries the buff a press put on it (Holy Bulwark's 432496, from
 * a press at the target or a self-press's Solidarity copy) is that press's.
 */
import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import { castsOfEffectAura } from "@gladlog/analysis/src/data/castEffectAuras";
import { riderCastsOfShield } from "@gladlog/analysis/src/data/ownShieldLinks";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import {
  ALLY_SHIELD_PRESS_PAIR_MS,
  allyShieldCarrierSpansMs,
  isStolenAuraAcquisition,
  NO_TARGET_GUID,
  OWN_SHIELD_PRESS_LOOKBACK_MS,
  ownPressedShieldSpansMs,
  SAVE_CAST_AURA_PAIR_S,
  saveAuraIntervals,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";

import {
  ABSORBED,
  APPLIED,
  ev,
  type IRoundCtx,
  nameOf,
  REFRESH,
  REMOVED,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = ["allyShieldDefenseless"] as const;

/**
 * Inventory, each round once, out of the total (pipeline T164, user ruling
 * R99): every run of a DB2 absorb aura on a player that the PRODUCT's
 * intervals (`saveAuraIntervals`) hold with no length — applied and removed
 * in one millisecond — by whether an ABSORBED row of that aura from its
 * source sits in that millisecond, and by whether the product then reads it
 * as a pressed shield (`ownPressedShieldSpansMs` asked for that instant).
 */
const ONE_MS = {
  pressed: "one-ms run: absorbed, a pressed shield (cuts)",
  notPressed: "one-ms run: absorbed, no press of it (does not cut)",
  noAbsorb: "one-ms run: no absorb row (does not cut)",
} as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set(
  Object.values(ONE_MS).map((k) => `allyShieldDefenseless|${k}`),
);

export const SPAN =
  /^\s+\[(KILL WINDOW|VULNERABLE)\] (\d+:\d\d)–(\d+:\d\d)(?: \(\d+s\))? on [^(]+ \(([^()]+(?:\([^()]*\)[^()]*)*)\):(.*)$/;

export function run(ctx: IRoundCtx): void {
  shieldDefenseless(ctx, "allyShieldDefenseless", "same");
  if (!ctx.firstOwnerOfRound) return;
  const C = "allyShieldDefenseless";
  const units = Object.values(ctx.legacy.units) as any[];
  for (const u of ctx.players as any[]) {
    const team = (ctx.players as any[]).filter(
      (p) => p.reaction === u.reaction,
    );
    for (const iv of saveAuraIntervals(u, team, ctx.legacy as never)) {
      if (iv.toS !== iv.fromS || !abilityProfile(iv.spellId).absorbs) continue;
      const ms = ctx.start + iv.fromS * 1000;
      const absorbed = ((u.absorbsIn ?? []) as any[]).some(
        (a) =>
          String(a.spellId) === iv.spellId &&
          a.srcUnitId === iv.srcUnitId &&
          tsOf(a) === ms,
      );
      const caster = units.find((x) => x.id === iv.srcUnitId);
      const kind = !absorbed
        ? ONE_MS.noAbsorb
        : caster &&
            ownPressedShieldSpansMs(u, iv.spellId, ms, ms, caster).length > 0
          ? ONE_MS.pressed
          : ONE_MS.notPressed;
      ctx.violate(
        C,
        kind,
        ms,
        `${u.id}#${iv.spellId}#${ms}#onems`,
        `${u.name}: ${nameOf(iv.spellId, iv.spellName)} ${iv.spellId} from ${caster?.name ?? iv.srcUnitId}${caster ? (caster.id === u.id ? " (own)" : caster.reaction === u.reaction ? " (ally)" : " (other side)") : ""} at +${ms - ctx.start}ms`,
      );
    }
  }
}

/**
 * The check, for the shield's caster on the target's side (`same`, D37) or
 * on the other side (`other`, T127: a shield a priest pressed on the unit it
 * had Mind-Controlled, applied as the control ended).
 */
export function shieldDefenseless(
  ctx: IRoundCtx,
  check: string,
  side: "same" | "other",
): void {
  const seen = new Set<string>();
  for (const line of ctx.lines) {
    const m = SPAN.exec(line);
    if (!m) continue;
    const u = ctx.byName.get(m[4]!);
    if (!u) continue;
    const dl = /\(defenseless (\d+:\d\d)–(\d+:\d\d)\)/.exec(m[5]!);
    const span = dl
      ? [secOf(dl[1]!), secOf(dl[2]!)]
      : m[1] === "VULNERABLE" && /no major defensives/.test(m[5]!)
        ? [secOf(m[2]!), secOf(m[3]!)]
        : undefined;
    if (!span) continue;
    const key = `${u.id}:${span[0]}:${span[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ctx.bump(check);
    const fromMs = ctx.start + (span[0]! + 1) * 1000;
    const toMs = ctx.start + span[1]! * 1000;
    // one `stolen` a shield a span: an absorb before the re-stated row
    // reads the same run as the ones after it
    const stolenSeen = new Set<string>();
    for (const r of (u.absorbsIn ?? []) as any[]) {
      if (ev(r) !== undefined && ev(r) !== ABSORBED) continue;
      const t = tsOf(r);
      if (t < fromMs || t > toMs || r.srcUnitId === u.id) continue;
      const caster = ctx.players.find(
        (p: any) =>
          p.id === r.srcUnitId &&
          (p.reaction === u.reaction) === (side === "same"),
      );
      if (!caster) continue;
      const id = String(r.spellId);
      const name = nameOf(id, id);
      const makers = new Set([id, ...castsOfEffectAura(id)]);
      const pressedRefresh = (a: any) =>
        ev(a) === REFRESH &&
        successesOf(caster).some(
          (c: any) =>
            makers.has(String(c.spellId)) &&
            Math.abs(tsOf(c) - tsOf(a)) <= SAVE_CAST_AURA_PAIR_S * 1000,
        );
      const starts = ((u.auraEvents ?? []) as any[]).filter(
        (a) =>
          String(a.spellId) === id &&
          a.srcUnitId === caster.id &&
          (ev(a) === APPLIED || pressedRefresh(a)),
      );
      // …or, for an absorb before the run's first logged row, the row the
      // log re-stated the shield with after it — the start the product
      // moves back to this absorb (codex 85-tk-L13-T621-2 #1: carrier
      // 10.020, absorb 12.010, shield listed again 13.600 s)
      const runStart =
        starts.filter((a) => tsOf(a) <= t).pop() ??
        starts.find(
          (a) =>
            isResyncBatchAt(u, tsOf(a)) &&
            !((u.auraEvents ?? []) as any[]).some(
              (r) =>
                String(r.spellId) === id &&
                r.srcUnitId === caster.id &&
                ev(r) === REMOVED &&
                tsOf(r) >= t &&
                tsOf(r) < tsOf(a),
            ),
        );
      if (!runStart) continue;
      // fact11 D19: the run began no later than the shield's first absorb
      // for u since the shield last came off u — an APPLIED the log wrote
      // late (u unseen, the aura re-stated when it came back) is no start
      const lastOff = Math.max(
        -Infinity,
        ...((u.auraEvents ?? []) as any[])
          .filter(
            (a) =>
              String(a.spellId) === id &&
              a.srcUnitId === caster.id &&
              ev(a) === REMOVED &&
              tsOf(a) < tsOf(runStart),
          )
          .map(tsOf),
      );
      // only a start the log re-stated late (`isResyncBatchAt`, the
      // product's own condition — codex 20-F26-04 #5) moves back
      const startMs = !isResyncBatchAt(u, tsOf(runStart))
        ? tsOf(runStart)
        : Math.min(
            tsOf(runStart),
            ...((u.absorbsIn ?? []) as any[])
              .filter(
                (r) =>
                  (ev(r) === undefined || ev(r) === ABSORBED) &&
                  String(r.spellId) === id &&
                  r.srcUnitId === caster.id &&
                  tsOf(r) > lastOff &&
                  tsOf(r) < tsOf(runStart),
              )
              .map(tsOf),
          );
      // a copy the target stole keeps its victim's caster as its source: a
      // stolen shield does not end `defenseless` (user ruling 2026-10-30,
      // #167) — the producer's own reading, from the reconstructed start
      // (batch reviews 80-PIPE-87-B78, 80-PIPE-97-B85)
      if (
        side === "other" &&
        isStolenAuraAcquisition(u, id, startMs, tsOf(runStart))
      ) {
        if (stolenSeen.has(id)) continue;
        stolenSeen.add(id);
        ctx.violate(
          check,
          "stolen",
          t,
          `${u.id}#${span[0]}#${id}#stolen`,
          `${u.name} span ${m[2]}: ${name} ${id} is a copy it stole from ${caster.name}`,
        );
        continue;
      }
      const press = successesOf(caster).find(
        (c: any) =>
          tsOf(c) <= t &&
          tsOf(c) >= startMs - ALLY_SHIELD_PRESS_PAIR_MS &&
          tsOf(c) >= t - OWN_SHIELD_PRESS_LOOKBACK_MS &&
          (c.destUnitId === u.id ||
            ((!c.destUnitId || c.destUnitId === NO_TARGET_GUID) &&
              Math.abs(tsOf(c) - startMs) <= ALLY_SHIELD_PRESS_PAIR_MS)) &&
          (String(c.spellId) === id ||
            nameOf(String(c.spellId), c.spellName ?? "") === name ||
            castsOfEffectAura(id).includes(String(c.spellId)) ||
            riderCastsOfShield(id).includes(String(c.spellId))),
      );
      // pipeline T621 (ruling R173): …or the run started while u carried
      // the buff a press of the caster put on it — aimed at u, or at the
      // caster with its copy on u (`allyShieldCarrierSpansMs`, the product's
      // own reading of the carrier; the run's logged start and the press's
      // lookback are checked here)
      const carried = press
        ? undefined
        : allyShieldCarrierSpansMs(u, caster, id).find(
            (p) =>
              tsOf(runStart) >= p.fromMs - AURA_BEFORE_CAST_ROW_MAX_MS &&
              tsOf(runStart) <= p.toMs &&
              // the producer's span starts at the press, less the
              // aura-before-cast lag (codex 85-tk-L13-T621-1 #4)
              t >= p.pressMs - AURA_BEFORE_CAST_ROW_MAX_MS &&
              t <= p.pressMs + OWN_SHIELD_PRESS_LOOKBACK_MS,
          );
      if (!press && !carried) continue;
      ctx.violate(
        check,
        "pressed",
        t,
        `${u.id}#${span[0]}#${id}`,
        press
          ? `${u.name} span ${m[2]} ate ${name} ${id} from ${caster.name} (press ${press.spellId} +${tsOf(press) - ctx.start}ms)`
          : `${u.name} span ${m[2]} ate ${name} ${id} from ${caster.name} (laid by the carrier of its press +${carried!.pressMs - ctx.start}ms)`,
        line,
      );
      break;
    }
  }
}
