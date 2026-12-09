/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (cast rows) */
/**
 * scan5/t554.ts — pipeline T554 (GH #268 G1; 9d8db00a r0 D1): a folded
 * `[YOU] [CAST]` line printed `(xN)` at its first second with no span — the
 * F151 run fold: `0:03 Holy Shock (x2)` for a second cast 10.7 s later.
 *
 *  - `castFoldSpan`: every `m:ss  [YOU] [CAST]   X (xN…)` line. The fold's
 *    casts are N of the owner's casts of X from the first one in the line's
 *    second; the N-th cast of X from there is the earliest its last can be
 *    (a lower bound: casts the fold left out only push it later). Kind
 *    `no span`: the line prints no `over Ns` while that lower bound is
 *    ≥ 0.5 s (`foldCountPart` rounds it to 1 s or more). Kind `gap`: the
 *    printed span is more than the folds' 30 s gap × (N − 1) — some gap
 *    inside it is longer than a fold may bridge.
 */
import { SPAM_FOLD_MAX_GAP_SECONDS } from "@gladlog/analysis/src/context/timelineSections/healerCastGapFiller";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";

import { type IRoundCtx, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["castFoldSpan"] as const;

const LINE =
  /^(\d+:\d\d) {2}\[YOU\] \[CAST\] {3}(.+?) \(x(\d+)(?: over (\d+)s)?\)/;

export function run(ctx: IRoundCtx): void {
  const owner: any = ctx.owner;
  if (!owner) return;
  const byName = new Map<string, number[]>();
  for (const c of successesOf(owner)) {
    const n = getEnglishSpellName(c.spellId ?? "", c.spellName ?? "");
    if (!n) continue;
    const l = byName.get(n) ?? [];
    l.push(tsOf(c));
    byName.set(n, l);
  }
  for (const l of byName.values()) l.sort((a, b) => a - b);
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    const name = m[2]!;
    const n = +m[3]!;
    const casts = byName.get(name);
    if (!casts || n < 2) continue;
    const lo = ctx.start + secOf(m[1]!) * 1000;
    const i = casts.findIndex((t) => t >= lo && t < lo + 1000);
    if (i < 0 || i + n - 1 >= casts.length) continue;
    ctx.bump("castFoldSpan");
    const minSpanS = (casts[i + n - 1]! - casts[i]!) / 1000;
    if (m[4] === undefined && minSpanS >= 0.5)
      ctx.violate(
        "castFoldSpan",
        "no span",
        casts[i]!,
        `${name}#${m[1]}`,
        `${m[1]} ${name} (x${n}) prints no span; its casts run at least ${minSpanS.toFixed(1)} s`,
        line,
      );
    else if (
      m[4] !== undefined &&
      +m[4] > SPAM_FOLD_MAX_GAP_SECONDS * (n - 1) + 1
    )
      ctx.violate(
        "castFoldSpan",
        "gap",
        casts[i]!,
        `${name}#${m[1]}`,
        `${m[1]} ${name} (x${n} over ${m[4]}s): a gap inside it is longer than ${SPAM_FOLD_MAX_GAP_SECONDS} s`,
        line,
      );
  }
}
