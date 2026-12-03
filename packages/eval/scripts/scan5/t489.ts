/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, actionOut) */
/**
 * scan5/t489.ts — pipeline T489 (GH #258 A3, user ruling R124 2026-12-02
 * 「写出来，不进统计」): a dispel / purge / steal whose target is a summon of a
 * rostered player is printed, naming the summon, and is in no count.
 *
 *  - `summonTargetDispelPrinted`: counted — every SPELL_DISPEL / SPELL_STOLEN
 *    row of the round, up to the playable end, made by a rostered player or
 *    a unit one owns, whose target is not a player and is owned by a rostered
 *    player (`ownerId`). A `[MINOR DISPELS]` line of the remover says
 *    `(off <owner pid>(…)'s <kind>)` (`minorDispelOffSummon`, the printed
 *    form). Kinds: the target GUID's type, and whether the row's spell is a
 *    `DISPEL_EFFECT_PRESS_IDS` effect id (51cdd502 0:37: Mass Dispel 39897
 *    took Ice Wall off the enemy mage's wall unit, no line named it).
 */
import { minorDispelOffSummon } from "@gladlog/analysis/src/context/timelineSections/minorDispels";
import { LogEvent } from "@gladlog/parser-compat";

import type { IRoundCtx } from "./ctx";

export const CHECKS = ["summonTargetDispelPrinted"] as const;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const C = "summonTargetDispelPrinted";
  const playerById = new Map<string, any>(
    (ctx.players as any[]).map((p) => [p.id, p]),
  );
  const unitById = new Map<string, any>(
    (ctx.units as any[]).map((u) => [u.id, u]),
  );
  const minor = ctx.lines.filter((l) => l.includes("[MINOR DISPELS]"));
  const seen = new Set<any>();
  for (const u of ctx.units as any[]) {
    const remover = playerById.get(u.id) ?? playerById.get(u.ownerId);
    if (!remover) continue;
    for (const a of (u.actionOut ?? []) as any[]) {
      const e = a.logLine?.event;
      if (e !== LogEvent.SPELL_DISPEL && e !== LogEvent.SPELL_STOLEN) continue;
      if (!a.extraSpellId || seen.has(a.logLine)) continue;
      if (playerById.has(a.destUnitId)) continue;
      const owner = playerById.get(unitById.get(a.destUnitId)?.ownerId);
      if (!owner || a.timestamp > ctx.roundEndAt) continue;
      seen.add(a.logLine);
      ctx.bump(C);
      const ownerPid = ctx.pidOf(owner.name);
      const removerPid = ctx.pidOf(remover.name);
      const printed =
        ownerPid !== undefined &&
        removerPid !== undefined &&
        minor.some(
          (l) =>
            new RegExp(`\\[MINOR DISPELS\\]\\s+${removerPid}\\(`).test(l) &&
            l.includes(minorDispelOffSummon(`${ownerPid}(`).slice(0, -1)),
        );
      if (printed) continue;
      ctx.violate(
        C,
        `${String(a.destUnitId).split("-")[0]} target not printed`,
        a.timestamp,
        `${u.id}:${a.destUnitId}:${a.extraSpellId}:${Math.floor((a.timestamp - ctx.start) / 1000)}`,
        `${a.spellName} (${a.spellId}) removed ${a.extraSpellName} from a ${String(a.destUnitId).split("-")[0]} of ${ownerPid ?? "?"} at ${((a.timestamp - ctx.start) / 1000).toFixed(1)}s`,
        "",
      );
    }
  }
}
