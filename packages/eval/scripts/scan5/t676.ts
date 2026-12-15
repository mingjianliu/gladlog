/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, cast rows) */
/**
 * scan5/t676.ts — pipeline T676 (codex research candres-1 C5): a `[SILENCE]
 * … no aura logged` line stands for the enemy's press (the `[PRESS]` line
 * steps aside for it, `lineStatesPress`) and printed nothing of that
 * press's cooldown: 1215 2c832cac r2 0:22, Solar Beam's `[PRESS]` line read
 * `(60s cd, back 1:22)`, the silence line that replaced it nothing.
 *
 *  - `noAuraSilencePressCd`: every `m:ss  [SILENCE]  P ← X (by Q) … | no
 *    aura logged — …` line. The silence is the producer's own
 *    (`unloggedSilencesOnOwner`), its press the producer's (`[PRESS]` presses
 *    over `roundEndMs`, `roundOffListPresses`) at the silence cast's own ms. Its expected text is the `[PRESS]` formatter's
 *    (`pressCooldownParts`, with `free press` between, as that line puts
 *    it). Kind `missing`: the press has cooldown text and the line prints
 *    none; kind `differs`: the line prints other text.
 */
import { pressCooldownParts } from "@gladlog/analysis/src/context/timelineSections/offListPress";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { unloggedSilencesOnOwner } from "@gladlog/analysis/src/utils/unloggedSilence";

import { type IRoundCtx, secOf } from "./ctx";
import { roundOffListPresses } from "./perRound";

export const CHECKS = ["noAuraSilencePressCd"] as const;

const LINE =
  /^\s*(\d+:\d{2})\s+\[SILENCE\]\s+\S+ ← (.+?) \(by (.+?)\)(?: \(([^)]*)\))? \| no aura logged — /;

export function run(ctx: IRoundCtx): void {
  let presses: any[] | undefined;
  let silences: ReturnType<typeof unloggedSilencesOnOwner> | undefined;
  const used = new Set<ReturnType<typeof unloggedSilencesOnOwner>[number]>();
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    ctx.bump("noAuraSilencePressCd");
    presses ??= roundOffListPresses(ctx, roundEndMs(ctx.legacy));
    const sec = secOf(m[1]!);
    const name = m[2]!;
    // the silence the line stands for, as the producer reads it
    // (`unloggedSilencesOnOwner`: its cast's own ms — codex
    // 85-tk-L22-T676-1 #2: two presses in one second), then that cast's
    // press, as the line's renderer picks it
    silences ??= unloggedSilencesOnOwner({
      owner: ctx.owner,
      allUnits: ctx.units,
      enemies: (ctx.players as any[]).filter(
        (u) => u.reaction !== ctx.owner?.reaction,
      ),
      matchStartMs: ctx.start,
      roundEndAtMs: roundEndMs(ctx.legacy),
      rawStreams: ctx.rawStreams(),
    } as never);
    // each line its own silence, in order (codex 85-tk-L22-T676-1b #1: two
    // lines of one second both took the first)
    const silence = silences.find(
      (s) =>
        !used.has(s) &&
        Math.floor((s.castMs - ctx.start) / 1000) === sec &&
        getEnglishSpellName(s.spellId, s.spellName) === name,
    );
    if (!silence) continue;
    used.add(silence);
    const offMs = (p: any) =>
      Math.abs(ctx.start + p.timeSeconds * 1000 - silence.castMs);
    const ofCaster = presses.filter(
      (p) => p.unit.id === silence.srcId && p.spellId === silence.spellId,
    );
    const press =
      ofCaster.find((p) => offMs(p) < 0.5) ??
      ofCaster.find((p) => offMs(p) <= 1);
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
