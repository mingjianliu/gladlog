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
 *  - `bookmarkStealthed`: the same blocker on a `[CC BOOKMARK]` span (T559-1
 *    check: no `[PEEL OPTION]` line changed on 605 + 1215; the fix's whole
 *    effect was 9 bookmark spans, 605 5 and 1215 4, which this gate did not
 *    read). Kind `stealthed`: a stealth run of the target overlaps the
 *    span's interior — after its first printed second, before its last
 *    (the span's ends are floored to the second, its interior is not
 *    ambiguous).
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { controlNeedsUnitTarget } from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import { stealthRunIntervals } from "@gladlog/analysis/src/utils/stealthControl";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["peelUsableStealthed", "bookmarkStealthed"] as const;

const PEEL =
  /^(\d+:\d{2})(?:–(\d+:\d{2}))? {2}\[PEEL OPTION\] {2}(\d+)\([^)]*\) (.+?) → (\d+)\([^)]*\).*?: usable (\d+) s/;

const BOOKMARK =
  /^(\d+:\d{2})–(\d+:\d{2}) {2}\[CC BOOKMARK\] {2}(.+?) → (\d+)\([^)]*\):/;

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
  for (const line of ctx.lines) {
    const m = BOOKMARK.exec(line);
    if (!m) continue;
    const target = ctx.unitOfPid(m[4]);
    if (!target || !controlOfNameNeedsTarget(m[3]!)) continue;
    ctx.bump("bookmarkStealthed");
    const fromMs = ctx.start + (secOf(m[1]!) + 1) * 1000;
    const toMs = ctx.start + secOf(m[2]!) * 1000;
    let runs = runsOf.get(target.id);
    if (!runs)
      runsOf.set(
        target.id,
        (runs = stealthRunIntervals(target, ctx.units as any[])),
      );
    const hit = runs.find((r) => r.fromMs < toMs && fromMs < r.toMs);
    if (!hit) continue;
    ctx.violate(
      "bookmarkStealthed",
      "stealthed",
      Math.max(fromMs, hit.fromMs),
      `${m[3]}→${m[4]}@${m[1]}`,
      `${m[3]} → ${target.name}: span ${m[1]}–${m[2]} overlaps a stealth run ${((hit.fromMs - ctx.start) / 1000).toFixed(1)}–${((hit.toMs - ctx.start) / 1000).toFixed(1)}s`,
      line.slice(0, 300),
    );
  }
}
