/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (absorbsIn, spellCastEvents) */
/**
 * scan5/t562.ts — pipeline T562 (GH #268 J4; db0c41fc D4): the Touch of
 * Karma `| fed by` clause counts presses "1 s or more after it went up",
 * but cut from the monk's cast row, 1 ms after the absorb aura went up — a
 * hunter's instant Aimed Shot exactly 1.000 s after the aura (92,682
 * absorbed) was filed under "pressed before that" and the line read
 * "nobody pressed into it".
 *
 *  - `karmaFedFromAura`: every `[ENEMY DEF] … Touch of Karma` line with a
 *    `| fed by` clause whose press (the monk's 122470 cast row in the line's
 *    second) went up before its cast row (`karmaUpMs`). Kind `pressed in
 *    the lag`: a player of ours whose absorbed hits pressed (`pressBehindDamage`)
 *    from 1 s after the aura to 1 s after the cast row come to 0.5k or more
 *    and who is not named in the clause's fed list.
 */
import { pressBehindDamage } from "@gladlog/analysis/src/utils/damagePress";
import {
  karmaUpMs,
  TOUCH_OF_KARMA_ID,
} from "@gladlog/analysis/src/utils/karmaFeed";

import { ev, type IRoundCtx, secOf, SUCCESS, tsOf } from "./ctx";

export const CHECKS = ["karmaFedFromAura"] as const;

const LINE =
  /^(\d+:\d{2}) {2}\[ENEMY DEF\] +(\d+)\([^)]*\).*?: Touch of Karma /;

export function run(ctx: IRoundCtx): void {
  const C = "karmaFedFromAura";
  for (const line of ctx.lines) {
    if (!line.includes("Touch of Karma") || !line.includes(" | fed by"))
      continue;
    const m = LINE.exec(line);
    if (!m) continue;
    const monk = ctx.unitOfPid(m[2]);
    if (!monk) continue;
    const sec = secOf(m[1]!);
    const press = ((monk.spellCastEvents ?? []) as any[]).find(
      (c) =>
        ev(c) === SUCCESS &&
        String(c.spellId) === TOUCH_OF_KARMA_ID &&
        Math.floor((tsOf(c) - ctx.start) / 1000) === sec,
    );
    if (!press) continue;
    const pressMs = tsOf(press);
    const upMs = karmaUpMs(monk, pressMs);
    ctx.bump(C);
    if (upMs >= pressMs) continue;
    // the clause's fed list: its head's player and the bare `pid Nk` parts
    const parts = line.slice(line.indexOf(" | fed by") + 3).split(" · ");
    const named = new Set(
      parts
        .map(
          (p, i) =>
            (i === 0
              ? /\): (\d+)\([^)]*\) \d+k$/.exec(p)
              : /^(\d+)\([^)]*\) \d+k$/.exec(p))?.[1],
        )
        .filter((x): x is string => !!x),
    );
    const ours = new Map<string, any>(
      (ctx.players as any[])
        .filter((p) => p.reaction !== monk.reaction)
        .map((p) => [p.id, p]),
    );
    const lagFed = new Map<string, number>();
    for (const a of (monk.absorbsIn ?? []) as any[]) {
      if (a.spellId !== TOUCH_OF_KARMA_ID) continue;
      if (a.timestamp < pressMs || a.timestamp > pressMs + 10_050) continue;
      const p = ours.get(a.attackerId ?? "");
      if (!p) continue;
      const pm = pressBehindDamage(
        p,
        a.attackSpellId,
        a.attackSpellName,
        a.timestamp,
      );
      if (pm === null || pm < upMs + 1000 || pm >= pressMs + 1000) continue;
      lagFed.set(p.id, (lagFed.get(p.id) ?? 0) + a.absorbedAmount);
    }
    for (const [id, amount] of lagFed) {
      if (Math.round(amount / 1000) <= 0) continue;
      const unit = ours.get(id);
      const isNamed = [...named].some((n) => ctx.unitOfPid(n)?.id === id);
      if (isNamed) continue;
      ctx.violate(
        C,
        "pressed in the lag",
        pressMs,
        `${monk.id}#${pressMs}#${id}`,
        `${unit?.name ?? id}: ${Math.round(amount / 1000)}k pressed ${upMs - pressMs} ms before the cast row's 1 s cut, not in the fed list`,
        line.slice(0, 300),
      );
    }
  }
}
