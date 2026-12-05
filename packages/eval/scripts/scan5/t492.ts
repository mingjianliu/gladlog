/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects */
/**
 * scan5/t492.ts — pipeline T492 (GH #258 A10, user ruling R127 2026-12-02
 * 「全按控制技处理」): a control press on no roster (a racial — Bull Rush, War
 * Stomp, Haymaker, Quaking Palm) is filed as a control, never as `[PRESS]`.
 *
 *  - `controlPressFiledAsPress`: counted — every press the `[PRESS]`
 *    producer holds (`extractOffListPresses`) of a racial control
 *    (`isRacialControlPress`, the producer's own predicate; until wsl2 scan
 *    T492-2 the check took every `printsAsControlPress` press, and that
 *    scan holds the class controls on no roster too: 155 | 81 `[PRESS]`
 *    lines of an enemy's Strangulate / Silence / Hex / Imprison and Ring of
 *    Fire, outside the ruling). A violation when a `[PRESS]` line of its unit names it
 *    within `PRESS_LINE_NEAR_S`. Kinds: whose press it is in this view
 *    (`owner` / `teammate` / `enemy`) and the spell. fe1efd0b 1:13:
 *    `[YOU] [PRESS]   Bull Rush (lasts 1.5s, 120s cd, back 3:13)` for a stun
 *    that landed on pets and guardians only.
 *  - `controlPressHasCcLine`: counted — the casts of the owner's side the
 *    cast line emitters print (`offKitControlCooldowns`, the producer's own
 *    cut of those presses). A violation when no `[YOU] [CC]` / `[TEAM] [CC]` cast line of the
 *    unit names the press within `PRESS_LINE_NEAR_S` (before the fix: every
 *    one of them, a landed one being stated by its `[CC ON ENEMY]` lines
 *    alone). Kinds as above, and `more [CC] lines than presses` when a
 *    unit's cast lines of one racial outnumber its presses of the round.
 *  - `controlLandingLine`: counted — every `[YOU] [CC]` / `[TEAM] [CC]` /
 *    `[CC CAST]` line that names a racial control a friendly unit pressed in
 *    the round. Violations (wsl2 check T492-3, both printed by the first
 *    fix): `[CC CAST] beside the cast line` — the press has its cast line
 *    and a later landing group still printed one of its own (d4244239 r1
 *    0:41); `an enemy listed twice` — one label twice after `→` (5dcb71bc r5
 *    0:13 `→ 6(HPaladin), 6(HPaladin) [2 enemies]`).
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  isRacialControlPress,
  offKitControlCooldowns,
  PRESS_LINE_NEAR_S,
  pressLineCaster,
} from "@gladlog/analysis/src/utils/offListPress";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { type IRoundCtx } from "./ctx";
import { roundOffListPresses } from "./perRound";

export const CHECKS = [
  "controlPressFiledAsPress",
  "controlPressHasCcLine",
  "controlLandingLine",
] as const;

const LINE_AT = /^\s*(\d+):(\d\d)\s+(.*)$/;
const CC_CAST_LINE = /\[(YOU|TEAM)\] \[CC\]/;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const C = "controlPressFiledAsPress";
  const D = "controlPressHasCcLine";
  const ownerPid = ctx.pidOf(ctx.owner.name);
  const timed = ctx.lines
    .map((l) => {
      const m = LINE_AT.exec(l);
      return m ? { t: +m[1]! * 60 + +m[2]!, text: m[3]! } : undefined;
    })
    .filter((x): x is { t: number; text: string } => x !== undefined);
  const pressLines = timed.filter((l) => l.text.includes("[PRESS]"));
  const ccLines = timed.filter((l) => CC_CAST_LINE.test(l.text));
  // the producer's own bound (`roundEndMs`: a 3v3 round runs past its first
  // death — codex 85-tk-L8-T492-1 #6)
  const presses = roundOffListPresses(ctx, roundEndMs(ctx.legacy));
  // the casts the cast line emitters print (`offKitControlCooldowns`: a
  // second SUCCESS row of one press is no cast of the entry), one line each
  // (codex 85-tk-L8-T492-1 #5, -1b: 995a7bff, a healer's Bull Rush on two
  // lines; a spurious third line beside a duplicate row)
  const friendly = (ctx.players as any[]).filter(
    (u) => u.reaction === (ctx.owner as any).reaction,
  );
  for (const unit of friendly) {
    const pid = ctx.pidOf(unit.name);
    const side = unit.id === ctx.owner.id ? "owner" : "teammate";
    for (const cd of offKitControlCooldowns(presses, unit.id)) {
      const name = getEnglishSpellName(cd.spellId, "");
      if (!name) continue;
      const lines = ccLines.filter(
        (l) =>
          l.text.includes(name) &&
          pressLineCaster(l.text, name, ownerPid) === pid,
      );
      for (const k of cd.casts) {
        ctx.bump(D);
        const sec = Math.floor(k.timeSeconds);
        if (lines.some((l) => Math.abs(l.t - sec) <= PRESS_LINE_NEAR_S))
          continue;
        ctx.violate(
          D,
          `${side}: ${name}`,
          ctx.start + k.timeSeconds * 1000,
          `${ctx.roundKey}|${unit.id}|${cd.spellId}|${sec}`,
          `${name} (${cd.spellId}) at ${k.timeSeconds.toFixed(1)}s by ${pid ?? "?"}`,
          timed
            .filter(
              (l) =>
                Math.abs(l.t - sec) <= PRESS_LINE_NEAR_S &&
                l.text.includes(name),
            )
            .map((l) => l.text.slice(0, 120))
            .join(" ‖ "),
        );
      }
      if (lines.length <= cd.casts.length) continue;
      ctx.bump(D);
      ctx.violate(
        D,
        `more [CC] lines than presses: ${name}`,
        ctx.start,
        `${ctx.roundKey}|${unit.id}|${name}|lines`,
        `${name} by ${pid ?? "?"}: ${lines.length} [CC] cast lines for ${cd.casts.length} press(es)`,
        lines
          .map((l) => l.text.slice(0, 80))
          .join(" ‖ ")
          .slice(0, 300),
      );
    }
  }
  const L = "controlLandingLine";
  const racialNames = new Set<string>();
  for (const unit of friendly)
    for (const cd of offKitControlCooldowns(presses, unit.id)) {
      const name = getEnglishSpellName(cd.spellId, "");
      if (name && isRacialControlPress(cd.spellId)) racialNames.add(name);
    }
  for (const l of timed) {
    const isCast = CC_CAST_LINE.test(l.text);
    const isAoe = l.text.includes("[CC CAST]");
    if (!isCast && !isAoe) continue;
    const name = [...racialNames].find((n) => l.text.includes(n));
    if (!name) continue;
    ctx.bump(L);
    const labels =
      (l.text.split("→")[1] ?? "").match(/\d+\([A-Za-z]+\)/g) ?? [];
    const kind = isAoe
      ? "[CC CAST] beside the cast line"
      : new Set(labels).size !== labels.length
        ? "an enemy listed twice"
        : undefined;
    if (isAoe && new Set(labels).size !== labels.length)
      ctx.violate(
        L,
        `an enemy listed twice: ${name}`,
        ctx.start + l.t * 1000,
        `${ctx.roundKey}|${name}|${l.t}|twice-aoe`,
        `${name} at ${l.t}s`,
        l.text.slice(0, 200),
      );
    if (!kind) continue;
    ctx.violate(
      L,
      `${kind}: ${name}`,
      ctx.start + l.t * 1000,
      `${ctx.roundKey}|${name}|${l.t}|${kind}`,
      `${name} at ${l.t}s`,
      l.text.slice(0, 200),
    );
  }
  for (const p of presses) {
    if (!isRacialControlPress(p.spellId)) continue;
    const name = getEnglishSpellName(p.spellId, "");
    if (!name) continue;
    ctx.bump(C);
    const unit = p.unit as any;
    const pid = ctx.pidOf(unit.name);
    const sec = Math.floor(p.timeSeconds);
    const names = (l: { t: number; text: string }) =>
      Math.abs(l.t - sec) <= PRESS_LINE_NEAR_S &&
      l.text.includes(name) &&
      pressLineCaster(l.text, name, ownerPid) === pid;
    const side =
      unit.id === ctx.owner.id
        ? "owner"
        : unit.reaction === (ctx.owner as any).reaction
          ? "teammate"
          : "enemy";
    const line = pressLines.find(names);
    if (!line) continue;
    ctx.violate(
      C,
      `${side}: ${name}`,
      ctx.start + p.timeSeconds * 1000,
      `${ctx.roundKey}|${unit.id}|${p.spellId}|${sec}`,
      `${name} (${p.spellId}) at ${p.timeSeconds.toFixed(1)}s by ${pid ?? "?"}`,
      line.text.slice(0, 200),
    );
  }
}
