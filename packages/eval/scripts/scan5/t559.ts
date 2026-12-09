/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t559.ts — pipeline T559 (GH #268 J1; 30570a19 r3 D4): a
 * `[PEEL OPTION]` span counted seconds its target was stealthed — a rogue
 * in Shadowmeld 1:02.048 to her Cheap Shot 1:04.435, Intimidation `usable
 * 6 s` over 1:00–1:05. A stealthed holder is no target for a control that
 * needs a unit target (an area one still lands).
 *
 *  - `peelUsableStealthed`: every `[PEEL OPTION]` line whose control needs
 *    a unit target (`controlNeedsUnitTarget` over the control ids of that
 *    English name). The counted seconds are read as `fact9e`'s
 *    `peelUsableUnseen` reads them (the whole span when `usable N s` is its
 *    length, else its two ends). Kind `stealthed`: a counted second
 *    overlaps a run the target was stealthed in (`stealthRunIntervals`, the
 *    runs `stealthedAt` reads — the product's blocker since T559).
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { controlNeedsUnitTarget } from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import { stealthRunIntervals } from "@gladlog/analysis/src/utils/stealthControl";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["peelUsableStealthed"] as const;

const PEEL =
  /^(\d+:\d{2})(?:–(\d+:\d{2}))? {2}\[PEEL OPTION\] {2}(\d+)\([^)]*\) (.+?) → (\d+)\([^)]*\).*?: usable (\d+) s/;

const needsTarget = new Map<string, boolean>();
function controlOfNameNeedsTarget(name: string): boolean {
  let v = needsTarget.get(name);
  if (v === undefined) {
    const ids = [...ccSpellIds].filter(
      (id) => getEnglishSpellName(id, "") === name,
    );
    v = ids.length > 0 && ids.every((id) => controlNeedsUnitTarget(id));
    needsTarget.set(name, v);
  }
  return v;
}

export function run(ctx: IRoundCtx): void {
  const C = "peelUsableStealthed";
  const runsOf = new Map<string, Array<{ fromMs: number; toMs: number }>>();
  for (const line of ctx.lines) {
    const m = PEEL.exec(line);
    if (!m) continue;
    const target = ctx.unitOfPid(m[5]);
    if (!target || !controlOfNameNeedsTarget(m[4]!)) continue;
    ctx.bump(C);
    const a = secOf(m[1]!);
    const b = m[2] ? secOf(m[2]) : a;
    const n = +m[6]!;
    const counted =
      n === b - a + 1
        ? Array.from({ length: n }, (_, i) => a + i)
        : [...new Set([a, b])];
    let runs = runsOf.get(target.id);
    if (!runs)
      runsOf.set(
        target.id,
        (runs = stealthRunIntervals(target, ctx.units as any[])),
      );
    const bad = counted.filter((s) => {
      const from = ctx.start + s * 1000;
      return runs!.some((r) => r.fromMs < from + 1000 && from < r.toMs);
    });
    if (bad.length === 0) continue;
    ctx.violate(
      C,
      "stealthed",
      ctx.start + bad[0]! * 1000,
      `${m[3]}#${m[4]}→${m[5]}@${m[1]}`,
      `${m[4]} → ${target.name}: counted ${bad.join(",")} while stealthed`,
      line.slice(0, 300),
    );
  }
}
