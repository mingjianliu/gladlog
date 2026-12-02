/* eslint-disable @typescript-eslint/no-explicit-any -- the producer ledger rows and legacy aura rows are read untyped */
/**
 * scan5/t282.ts — pipeline T282 (audit-1215 19-a8512cca r1 D1): Guardian
 * Angel gives an unsaved Guardian Spirit press 60 s from the END of the buff
 * that press put up. The ledger (`guardianSpiritCastCooldownSeconds`) took
 * the priest's first 47788 REMOVED on ANY unit after the press, so the copy
 * a Divine Hymn press puts on the priest (removed when the Hymn was kicked,
 * 1:19.8) started the clock instead of the pressed buff on its target
 * (expired 1:29.2): `[RES]` printed 60 s / 33 s, the log reads ~69 / ~43.
 *
 * `unsavedAnchor`: per unsaved Guardian Spirit press of the producer's own
 * ledger (`extractMajorCooldowns`; the row's `cooldownSecondsOverride`, set
 * only under Guardian Angel), the log's reading of the same rule — the
 * press's own SPELL_CAST_SUCCESS names its target; the buff's end is that
 * target's first 47788 REMOVED from this priest after the press (the
 * product's re-broadcast filter `dropAuraRebroadcasts`), capped at the
 * caster's full duration (`buffFullDurationForCaster`); then − the logged
 * expiry lag + the row's entry-level cooldown. A violation when the
 * ledger's override is more than 0.05 s off it. Kind `copyOnAnotherUnit`
 * when a removal from this priest on another unit came first (the audited
 * mechanism), else `other`. Saved presses (the official value) are not
 * checked; `pressesChecked` counts the denominator.
 */
import { dropAuraRebroadcasts } from "@gladlog/analysis/src/utils/auraRebroadcast";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import {
  extractMajorCooldowns,
  GUARDIAN_ANGEL_LOGGED_EXPIRY_LAG_S,
  GUARDIAN_SPIRIT_SPELL_ID,
  guardianSpiritSaved,
} from "@gladlog/analysis/src/utils/cooldowns";

import { ev, fmtS, type IRoundCtx, REMOVED, successesOf, tsOf } from "./ctx";

export const CHECKS = ["unsavedAnchor"] as const;

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const C = "unsavedAnchor";
  for (const u of ctx.players) {
    const presses = successesOf(u).filter(
      (c) => String(c.spellId) === GUARDIAN_SPIRIT_SPELL_ID,
    );
    if (presses.length === 0) continue;
    const row = (
      extractMajorCooldowns(u, ctx.legacy, { withBaselineOnly: true }) as any[]
    ).find((cd) => String(cd.spellId) === GUARDIAN_SPIRIT_SPELL_ID);
    if (!row) continue;
    for (const c of (row.casts ?? []) as any[]) {
      if (c.cooldownSecondsOverride === undefined) continue;
      if (guardianSpiritSaved(u, c.timeSeconds, ctx.start)) continue;
      const castMs = ctx.start + c.timeSeconds * 1000;
      const press = presses.find((p) => Math.abs(tsOf(p) - castMs) <= 1);
      if (!press?.destUnitId) continue;
      ctx.bump(C);
      const full =
        buffFullDurationForCaster(GUARDIAN_SPIRIT_SPELL_ID, u, castMs) ?? 0;
      const firstRemovalOn = (unit: any): number => {
        let s = Infinity;
        for (const a of dropAuraRebroadcasts(unit.auraEvents ?? []) as any[])
          if (
            String(a.spellId) === GUARDIAN_SPIRIT_SPELL_ID &&
            a.srcUnitId === u.id &&
            ev(a) === REMOVED
          ) {
            const d = (tsOf(a) - castMs) / 1000;
            if (d >= 0 && d < s) s = d;
          }
        return s;
      };
      const target = ctx.units.find((x) => x.id === press.destUnitId);
      const onTarget = target ? Math.min(full, firstRemovalOn(target)) : full;
      const expected =
        onTarget - GUARDIAN_ANGEL_LOGGED_EXPIRY_LAG_S + row.cooldownSeconds;
      const got = c.cooldownSecondsOverride as number;
      if (Math.abs(got - expected) <= 0.05) continue;
      const elsewhere = ctx.units.some(
        (x) => x.id !== press.destUnitId && firstRemovalOn(x) < onTarget,
      );
      ctx.violate(
        C,
        elsewhere ? "copyOnAnotherUnit" : "other",
        castMs,
        `${u.name}@${fmtS(c.timeSeconds)}`,
        `${u.name} pressed Guardian Spirit on ${press.destUnitName} at ${c.timeSeconds.toFixed(3)}s: ledger cooldown ${got.toFixed(1)}s, the press's own buff (ended +${onTarget.toFixed(3)}s) gives ${expected.toFixed(1)}s`,
      );
    }
  }
}
