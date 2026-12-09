/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t547.ts — pipeline T547 (GH #268 C; user 2026-12-08 「只修光环已结束的」):
 * a `[CC AVOIDED?] P: X (by C) did not land; M active` line credits a
 * repositioning move M whose own aura was over before the control hit
 * (1215 1e2d3b73 r0 1:07: a Wild Charge over 0.29 s before the Freezing
 * Trap sprang; 605 b4473d67 r0 2:52: Shadowmeld over 0.18 s before a
 * Capacitor Totem's pulse).
 *
 *  - `mobilityAuraOverBeforeHit`: every such line whose M is a repositioning
 *    move (`REPOSITIONING_SPELL_IDS`) and reads `active` (a `pressed +N.Ns`
 *    press came after the hit, ruling 2026-10-27, and is not this class).
 *    The press is P's cast of M nearest the line's second (±1.5 s, the
 *    producer's window); its aura is `mobilityPressAura` (the producer's
 *    reading). The hit: for a ground control (`isGroundCc`), its first
 *    landing — an APPLIED of its cast-and-effect family
 *    (`castAndEffectIds`: Capacitor Totem → Static Charge), a failed-control
 *    miss row of it, or a summon's cast row of it (the totem's pulse) —
 *    from C or a summon of C on any unit, from the line's second to 12 s
 *    after it; a ground control with no landing is skipped (no hit
 *    instant). For any other control, the start of the line's second (the
 *    rendered instant floored: an aura over before it was over before the
 *    hit). A violation when the press came no later than the hit and the
 *    aura ended before it. Kind = M.
 */
import { castAndEffectIds } from "@gladlog/analysis/src/data/castEffectAuras";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { CONTROL_FAILED_MISS_TYPES } from "@gladlog/analysis/src/utils/castMissRows";
import {
  isGroundCc,
  mobilityPressAura,
  REPOSITIONING_SPELL_IDS,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";

import { APPLIED, ev, type IRoundCtx, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["mobilityAuraOverBeforeHit"] as const;

const LINE =
  /^\s*(\d+:\d\d)\s+\[CC AVOIDED\?\]\s+(\d+)\([^)]*\): (.+?) \(by (\d+)\([^)]*\)[^)]*\) did not land; (.+?)(?: \(own\))? active(?: —|$)/;
const PRESS_WINDOW_MS = 1500;
const GO_OFF_SPAN_MS = 12_000;

const MOBILITY_IDS_BY_NAME = new Map<string, string[]>();
for (const [id, name] of REPOSITIONING_SPELL_IDS)
  MOBILITY_IDS_BY_NAME.set(name, [
    ...(MOBILITY_IDS_BY_NAME.get(name) ?? []),
    id,
  ]);

export function run(ctx: IRoundCtx): void {
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    const moveIds = MOBILITY_IDS_BY_NAME.get(m[5]!);
    if (!moveIds) continue;
    const player = ctx.unitOfPid(m[2]);
    const caster = ctx.unitOfPid(m[4]);
    if (!player || !caster) continue;
    ctx.bump("mobilityAuraOverBeforeHit");
    const lo = ctx.start + secOf(m[1]!) * 1000;
    const press = successesOf(player)
      .filter(
        (c: any) =>
          moveIds.includes(String(c.spellId)) &&
          tsOf(c) >= lo - PRESS_WINDOW_MS &&
          tsOf(c) <= lo + 999 + PRESS_WINDOW_MS,
      )
      .sort(
        (a: any, b: any) =>
          Math.abs(tsOf(a) - lo - 500) - Math.abs(tsOf(b) - lo - 500),
      )[0];
    if (!press) continue;
    const control = m[3]!;
    const controlId = (successesOf(caster) as any[]).find(
      (c) =>
        getEnglishSpellName(String(c.spellId), c.spellName ?? "") === control,
    )?.spellId;
    let hitMs: number | undefined = lo;
    if (controlId !== undefined && isGroundCc(String(controlId))) {
      const family = castAndEffectIds(String(controlId));
      const summons = (ctx.units as any[]).filter(
        (u) => u.ownerId === caster.id,
      );
      hitMs = undefined;
      const rows = [
        ...(ctx.units as any[]).flatMap((u) => [
          ...((u.auraEvents ?? []) as any[]).filter((a) => ev(a) === APPLIED),
          ...((u.missesIn ?? []) as any[]).filter((x) =>
            CONTROL_FAILED_MISS_TYPES.has(x.missType),
          ),
        ]),
        ...summons.flatMap((u) => successesOf(u) as any[]),
        ...((caster.petSpellCastEvents ?? []) as any[]),
      ];
      for (const r of rows) {
        const t = tsOf(r);
        if (t < lo || t > lo + GO_OFF_SPAN_MS) continue;
        if (!r.spellId || !family.has(String(r.spellId))) continue;
        if (
          r.srcUnitId !== caster.id &&
          !summons.some((u) => u.id === r.srcUnitId)
        )
          continue;
        if (hitMs === undefined || t < hitMs) hitMs = t;
      }
      if (hitMs === undefined) continue;
    }
    if (tsOf(press) > hitMs) continue;
    const aura = mobilityPressAura(
      player,
      { spellId: String(press.spellId), logLine: { timestamp: tsOf(press) } },
      (src) =>
        src === player.id ||
        (ctx.units as any[]).some(
          (u) => u.id === src && u.ownerId === player.id,
        ),
    );
    if (!aura || aura.untilMs >= hitMs) continue;
    ctx.violate(
      "mobilityAuraOverBeforeHit",
      m[5]!,
      hitMs,
      `${player.name}#${control}#${m[1]}`,
      `${player.name}: ${control} credited to ${m[5]} active, its aura over ${((hitMs - aura.untilMs) / 1000).toFixed(2)} s before the hit`,
      line,
    );
  }
}
