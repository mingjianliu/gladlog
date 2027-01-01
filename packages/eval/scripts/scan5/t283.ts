/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy damageOut rows */
/**
 * scan5/t283.ts — ticket T283, user ruling 2026-11-26: a deferral shield's
 * absorb row (`DEFERRAL_SHIELD_DAMAGE_IDS`: Stagger, Time Dilation, Fel
 * Armor, Stretch Time, Refractive Images) is damage the attacker SENT, with
 * its sign (`damageSentAmount`), and none the target took yet
 * (`isDamageTakenRow`). The part that lands later is the holder's own tick.
 *
 *  - `deferredTickSent`: a row of a player's `damageOut` under a deferred
 *    tick id (`isDeferredTickId`) whose target is on the other side — a tick
 *    an attacker-side sum would count beside the absorb row it repays (a
 *    double count). 0: the log writes the tick with the holder as its
 *    source and target. Counted: every deferred tick row in a `damageOut`,
 *    landed or eaten by a shield (an absorb row whose `attackSpellId` is
 *    the tick).
 *  - `deferralRowsSent`: inventory, never a failure — per round and shield,
 *    the deferral rows players put on the other side (rows, signed sum,
 *    negative rows). Kind = the shield.
 */
import { isHealerSpec } from "@gladlog/analysis/src/utils/cooldowns";
import { computeHealerMetrics } from "@gladlog/analysis/src/utils/healerMetrics";
import {
  damageSentAmount,
  DEFERRAL_SHIELD_DAMAGE_IDS,
  deferredTickIdOfRow,
  isDeferralDamageRow,
} from "@gladlog/analysis/src/utils/incomingPressure";

import { type IRoundCtx, nameOf } from "./ctx";

export const CHECKS = ["deferredTickSent", "deferralRowsSent", "deferredHealerOffense"] as const;

export const OUT_OF_TOTAL: ReadonlySet<string> = new Set(
  Object.keys(DEFERRAL_SHIELD_DAMAGE_IDS).map(
    (id) => `deferralRowsSent|${nameOf(id, id)}`,
  ),
);

export function run(ctx: IRoundCtx): void {
  // T589: removing self ticks must leave the healer's offensive index
  // unchanged. Recompute only for affected owners, keeping every other row.
  const h = ctx.owner;
  if (h && isHealerSpec(h.spec)) {
    const damageOut = h.damageOut.filter(
      (d: any) =>
        d.srcUnitId !== h.id ||
        d.destUnitId !== h.id ||
        deferredTickIdOfRow(d) === undefined,
    );
    if (damageOut.length !== h.damageOut.length) {
      ctx.bump("deferredHealerOffense");
      const actual = computeHealerMetrics(ctx.legacy, h.name).offensiveIndex;
      const clean = computeHealerMetrics(
        {
          ...ctx.legacy,
          units: { ...ctx.legacy.units, [h.id]: { ...h, damageOut } },
        },
        h.name,
      ).offensiveIndex;
      if (actual !== clean)
        ctx.violate(
          "deferredHealerOffense",
          "index",
          ctx.start,
          h.id,
          `offensive index ${actual} becomes ${clean} without self ticks`,
        );
    }
  }
  if (!ctx.firstOwnerOfRound) return;
  const sideOf = new Map<string, unknown>(
    ctx.players.map((p: any) => [p.id, p.reaction]),
  );
  const sent = new Map<string, { rows: number; sum: number; neg: number }>();
  const firstAt = new Map<string, number>();
  for (const p of ctx.players as any[]) {
    for (const d of (p.damageOut ?? []) as any[]) {
      const destSide = sideOf.get(d.destUnitId);
      const across = destSide !== undefined && destSide !== p.reaction;
      // a tick that landed carries its id as `spellId`; one a shield ate
      // is an absorb row whose `attackSpellId` is the tick (T283 review 1b
      // #5)
      const tickId = deferredTickIdOfRow(d);
      if (tickId !== undefined) {
        ctx.bump("deferredTickSent");
        if (across)
          ctx.violate(
            "deferredTickSent",
            nameOf(tickId, String(tickId)),
            d.logLine.timestamp,
            `${p.name}#${d.destUnitId}#${d.logLine.timestamp}`,
            `a ${tickId} tick from ${p.name} on the other side`,
          );
        continue;
      }
      if (!across || !isDeferralDamageRow(d)) continue;
      const k = String(d.spellId);
      const s = sent.get(k) ?? { rows: 0, sum: 0, neg: 0 };
      s.rows++;
      s.sum += damageSentAmount({
        ...d,
        effectiveAmount: d.effectiveAmount ?? 0,
      });
      if ((d.effectiveAmount ?? 0) < 0) s.neg++;
      sent.set(k, s);
      if (!firstAt.has(k)) firstAt.set(k, d.logLine.timestamp);
    }
  }
  for (const [k, s] of sent) {
    ctx.bump("deferralRowsSent");
    ctx.violate(
      "deferralRowsSent",
      nameOf(k, k),
      firstAt.get(k)!,
      `${k}#round`,
      `${s.rows} rows, ${Math.round(s.sum)} signed, ${s.neg} negative`,
    );
  }
}
