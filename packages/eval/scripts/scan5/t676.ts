/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, cast rows) */
/**
 * scan5/t676.ts — pipeline T676 (codex research candres-1 C5): a `[SILENCE]
 * … no aura logged` line stands for the enemy's press (the `[PRESS]` line
 * steps aside for it, `lineStatesPress`) and printed nothing of that
 * press's cooldown: 1215 2c832cac r2 0:22, Solar Beam's `[PRESS]` line read
 * `(60s cd, back 1:22)`, the silence line that replaced it nothing.
 *
 *  - `noAuraSilencePressCd`: every `m:ss  [SILENCE]  P ← X (by Q) … | no
 *    aura logged — …` line. The press is the producer's own (`[PRESS]`
 *    presses over `roundEndMs`, `roundOffListPresses`): the caster's press of
 *    X in the line's second. Its expected text is the `[PRESS]` formatter's
 *    (`pressCooldownParts`, with `free press` between, as that line puts
 *    it). Kind `missing`: the press has cooldown text and the line prints
 *    none; kind `differs`: the line prints other text.
 */
import { pressCooldownParts } from "@gladlog/analysis/src/context/timelineSections/offListPress";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { type IRoundCtx, secOf } from "./ctx";
import { roundOffListPresses } from "./perRound";

export const CHECKS = ["noAuraSilencePressCd"] as const;

const LINE =
  /^\s*(\d+:\d{2})\s+\[SILENCE\]\s+\S+ ← (.+?) \(by (.+?)\)(?: \(([^)]*)\))? \| no aura logged — /;

export function run(ctx: IRoundCtx): void {
  let presses: any[] | undefined;
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    ctx.bump("noAuraSilencePressCd");
    presses ??= roundOffListPresses(ctx, roundEndMs(ctx.legacy));
    const sec = secOf(m[1]!);
    const name = m[2]!;
    const candidates = presses.filter(
      (p) =>
        Math.floor(p.timeSeconds) === sec &&
        getEnglishSpellName(p.spellId, "") === name,
    );
    // the caster named by the line: its label resolves through the roster
    const by = /^(\d+)\(/.exec(m[3]!)?.[1];
    const caster = by ? ctx.unitOfPid(by) : undefined;
    const press = candidates.find((p) => !caster || p.unit.id === caster.id);
    if (!press) continue;
    const parts = pressCooldownParts(press, sec);
    const expected = [parts.cd, press.free ? "free press" : undefined, parts.back]
      .filter(Boolean)
      .join(", ");
    const printed = m[4] ?? "";
    if (printed === expected) continue;
    ctx.violate(
      "noAuraSilencePressCd",
      printed === "" ? "missing" : "differs",
      ctx.start + sec * 1000,
      `${name}#${m[1]}`,
      `${m[1]} ${name}: the silence line prints "${printed}", its press's line would print "${expected}"`,
      line,
    );
  }
}
