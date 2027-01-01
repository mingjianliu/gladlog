/**
 * [YOU] [NO HEAL CAST] — a stretch before the round's first death (a
 * teammate's) in which the healer owner pressed no heal while free to
 * (T88, ruling R27). A fact line: it states the stretch and the dying
 * teammate's HP at its two ends, and names a form the log shows the healer
 * in. The reading is `noHealStretchesBeforeFirstDeath`.
 *
 * "no heal pressed" only when the log shows the healer's refused presses and
 * none in the stretch may have been a heal (a refused heal ends a stretch);
 * otherwise "no successful heal cast logged" (user ruling 2026-12-31).
 */
import type { ICombatUnit } from "@gladlog/parser-compat";

import { MANA_PRESSURE_LOW_PCT } from "../../analysis/candidates/mana";
import { noHealStretchesBeforeFirstDeath } from "../../utils/noHealCast";
import {
  provenNotPressed,
  refusedPressesVisible,
} from "../../utils/refusedPressVisibility";
import { fmtTime, NO_HEAL_CAST_LINE_TAG } from "../../utils/renderGrid";
import type { TimelineCtx } from "./ctx";

export function emitNoHealCastEntries(
  ctx: Pick<
    TimelineCtx,
    | "isHealer"
    | "owner"
    | "friends"
    | "enemies"
    | "_allUnits"
    | "matchStartMs"
    | "friendlyDeaths"
    | "enemyDeaths"
    | "rawStreams"
    | "addEntry"
    | "pid"
  > & { zoneId: string | undefined },
): void {
  if (!ctx.isHealer) return;
  const sec = (ms: number) => (ms - ctx.matchStartMs) / 1000;
  const refusalsRead =
    refusedPressesVisible(ctx.rawStreams, ctx.owner.id) === "yes";
  for (const s of noHealStretchesBeforeFirstDeath({
    owner: ctx.owner as ICombatUnit,
    friends: ctx.friends ?? [],
    enemies: ctx.enemies ?? [],
    allUnits: ctx._allUnits,
    startMs: ctx.matchStartMs,
    friendlyDeaths: ctx.friendlyDeaths,
    enemyDeaths: ctx.enemyDeaths,
    zoneId: ctx.zoneId,
    rawStreams: ctx.rawStreams,
    lowManaPct: MANA_PRESSURE_LOW_PCT,
  })) {
    // inside the parenthesis, facts from the log only (R30): the mana
    // reading when it is low, what was pressed instead, a form
    const mana =
      s.manaPct !== null && s.manaPct < MANA_PRESSURE_LOW_PCT
        ? `; mana ${Math.floor(s.manaPct)}%`
        : "";
    const noHeal =
      refusalsRead && !s.refusalMayBeHeal
        ? "no heal pressed"
        : "no successful heal cast logged";
    const counts = new Map<string, number>();
    for (const n of s.pressed) counts.set(n, (counts.get(n) ?? 0) + 1);
    const pressed =
      counts.size === 0
        ? provenNotPressed(
            ctx.rawStreams,
            ctx.owner.id,
            null,
            sec(s.fromMs),
            sec(s.toMs),
          )
          ? "; nothing else pressed"
          : "; no other successful cast logged"
        : `; pressed ${[...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ")}`;
    const form = s.form
      ? `; in ${s.form.name}${s.form.fromMs === null ? "" : ` from ${fmtTime(Math.max(0, sec(s.form.fromMs)))}`}`
      : "";
    // both readings are known: the reader keeps only a stretch that lost HP
    const hp = ` ${Math.round(s.hpFromPct!)}% → ${Math.round(s.hpToPct!)}%`;
    // the length is the stretch's own, to one decimal: the signed exception
    // to `renderedWindowSeconds` (R37, `RAW_LENGTH_LINE_TAGS`)
    ctx.addEntry(
      sec(s.fromMs),
      `${fmtTime(sec(s.fromMs))}–${fmtTime(sec(s.toMs))}  ${NO_HEAL_CAST_LINE_TAG}   ${((s.toMs - s.fromMs) / 1000).toFixed(1)}s with ${noHeal} (free to cast${mana}${pressed}${form}) — ${ctx.pid(s.targetName)}${hp}`,
    );
  }
}
