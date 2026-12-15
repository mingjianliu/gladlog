/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (cast rows) */
/**
 * scan5/t554.ts — pipeline T554 (GH #268 G1; 9d8db00a r0 D1): a folded
 * `[YOU] [CAST]` line printed `(xN)` at its first second with no span — the
 * F151 run fold: `0:03 Holy Shock (x2)` for a second cast 10.7 s later.
 *
 *  - `castFoldSpan`: every `m:ss  [YOU] [CAST]   X (xN…)` line. The fold's
 *    casts are N of the owner's casts of X from the first one in the line's
 *    second; the N-th cast of X from there is the earliest its last can be
 *    (a lower bound: casts the fold left out only push it later). A cast
 *    the renderer dedups (B21: same name, same target, within
 *    `CAST_DEDUP_WINDOW_SECONDS` of a kept one) is not one of them (codex
 *    85-tk-L11-T554-1 #1: 605 90c01e7f 3:09, a Flash Heal re-logged 62 ms
 *    later; 1215 e95500e6 2:17 and cb42ff4c 2:00, a Living Flame copy 1 ms
 *    after its press — each read as the fold's second cast). Kind
 *    `no span`: the line prints no `over Ns` while that lower bound is
 *    ≥ 0.5 s (`foldCountPart` rounds it to 1 s or more). Kind `gap`: the
 *    printed span is more than the folds' 30 s gap × (N − 1) — some gap
 *    inside it is longer than a fold may bridge; checked from the line
 *    alone (codex -1 #4: it was skipped when fewer than N casts were found).
 */
import {
  CAST_DEDUP_WINDOW_SECONDS,
  SPAM_FOLD_MAX_GAP_SECONDS,
} from "@gladlog/analysis/src/context/timelineSections/healerCastGapFiller";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { overgrowthBundleRowsOf } from "@gladlog/analysis/src/utils/overgrowthBundle";

import { type IRoundCtx, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["castFoldSpan"] as const;

const LINE =
  /^(\d+:\d\d) {2}\[YOU\] \[CAST\] {3}(.+?) \(x(\d+)(?: over (\d+)s)?\)/;

export function run(ctx: IRoundCtx): void {
  const owner: any = ctx.owner;
  if (!owner) return;
  const byName = new Map<string, number[]>();
  const kept: { name: string; target: string; t: number }[] = [];
  // an Overgrowth bundle's Rejuvenation row is no cast of the fold's (the
  // producer's selection, `overgrowthBundleRowsOf`; pipeline T674)
  const bundle = overgrowthBundleRowsOf(owner, owner.spellCastEvents ?? []);
  const rows = [...successesOf(owner)]
    .filter((c) => !bundle.has(c))
    .sort((a, b) => tsOf(a) - tsOf(b));
  for (const c of rows) {
    const n = getEnglishSpellName(c.spellId ?? "", c.spellName ?? "");
    if (!n) continue;
    const target = String(c.destUnitName ?? "");
    const t = tsOf(c);
    if (
      kept.some(
        (k) =>
          k.name === n &&
          k.target === target &&
          Math.abs(k.t - t) <= CAST_DEDUP_WINDOW_SECONDS * 1000,
      )
    )
      continue;
    kept.push({ name: n, target, t });
    const l = byName.get(n) ?? [];
    l.push(t);
    byName.set(n, l);
  }
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    const name = m[2]!;
    const n = +m[3]!;
    if (n < 2) continue;
    const lo = ctx.start + secOf(m[1]!) * 1000;
    if (m[4] !== undefined) {
      ctx.bump("castFoldSpan");
      if (+m[4] > SPAM_FOLD_MAX_GAP_SECONDS * (n - 1) + 1)
        ctx.violate(
          "castFoldSpan",
          "gap",
          lo,
          `${name}#${m[1]}`,
          `${m[1]} ${name} (x${n} over ${m[4]}s): a gap inside it is longer than ${SPAM_FOLD_MAX_GAP_SECONDS} s`,
          line,
        );
      continue;
    }
    const casts = byName.get(name);
    if (!casts) continue;
    const i = casts.findIndex((t) => t >= lo && t < lo + 1000);
    if (i < 0 || i + n - 1 >= casts.length) continue;
    ctx.bump("castFoldSpan");
    const minSpanS = (casts[i + n - 1]! - casts[i]!) / 1000;
    if (minSpanS >= 0.5)
      ctx.violate(
        "castFoldSpan",
        "no span",
        casts[i]!,
        `${name}#${m[1]}`,
        `${m[1]} ${name} (x${n}) prints no span; its casts run at least ${minSpanS.toFixed(1)} s`,
        line,
      );
  }
}
