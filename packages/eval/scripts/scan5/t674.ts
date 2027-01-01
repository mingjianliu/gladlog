/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (cast rows) */
/**
 * scan5/t674.ts — pipeline T674 (codex research candres-1 C1): an Overgrowth
 * bundle's Rejuvenation row (`isOvergrowthBundleRow`, no press of the
 * druid's — ruling R204) was counted and printed by the healer cast lines.
 * 4da68e83 r2: the Germination row Tree of Life's bundle wrote at 0:28.172
 * was the twelfth Rejuvenation, which tipped the fold into `0:28 [YOU]
 * [CAST] Rejuvenation (x12 over 79s) → various`.
 *
 * The bundle rows are the producer's own selection
 * (`overgrowthBundleRowsOf`); names are the renderer's
 * (`HEALER_CAST_SPELL_ID_TO_NAME`, else the English name).
 *
 *  - `castBundleFold`: a folded `[YOU] [CAST] X (xN…)` line of a name whose
 *    round count without the bundle rows is under `SPAM_FOLD_THRESHOLD` and
 *    with them at or over it — the spam fold exists only because a bundle
 *    row was counted (a run fold of a few casts needs no threshold). Kind
 *    `fold`.
 *  - `castBundleRow`: an unfolded `[YOU] [CAST] X` line at the second of a
 *    bundle row of name X with no other cast row of X in that second — the
 *    line prints the bundle row as a cast. Kind `row`.
 */
import { HEALER_CAST_SPELL_ID_TO_NAME } from "@gladlog/analysis/src/context/timelineHelpers";
import { foldCountPart, SPAM_FOLD_MAX_GAP_SECONDS, SPAM_FOLD_THRESHOLD } from "@gladlog/analysis/src/context/timelineSections/healerCastGapFiller";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { overgrowthBundleRowsOf } from "@gladlog/analysis/src/utils/overgrowthBundle";

import { type IRoundCtx, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["castBundleFold", "castBundleRow"] as const;

const LINE = /^(\d+:\d\d) {2}\[YOU\] \[CAST\] {3}(.+?)(?: \(x(\d+)(?: over (\d+)s)?\))?(?: → (.*))?$/;

export function run(ctx: IRoundCtx): void {
  const owner: any = ctx.owner;
  if (!owner) return;
  const casts = owner.spellCastEvents ?? [];
  const bundle = overgrowthBundleRowsOf(owner, casts);
  if (bundle.size === 0) return;
  const nameOf = (c: any): string =>
    HEALER_CAST_SPELL_ID_TO_NAME[c.spellId] ??
    getEnglishSpellName(c.spellId ?? "", c.spellName ?? "");
  const inRound = (c: any) => tsOf(c) >= ctx.start && tsOf(c) <= ctx.roundEndAt;
  const pressCount = new Map<string, number>();
  for (const c of successesOf(owner)) {
    if (!inRound(c) || bundle.has(c)) continue;
    const n = nameOf(c);
    if (n) pressCount.set(n, (pressCount.get(n) ?? 0) + 1);
  }
  const bundleCount = new Map<string, number>();
  for (const c of [...bundle].filter(inRound))
    bundleCount.set(nameOf(c), (bundleCount.get(nameOf(c)) ?? 0) + 1);
  const bundleNames = new Set(bundleCount.keys());
  for (const line of ctx.lines) {
    const m = LINE.exec(line.trim() === line ? line : line.replace(/^\s+/, ""));
    if (!m) continue;
    const name = m[2]!.trim();
    if (!bundleNames.has(name)) continue;
    const sec = secOf(m[1]!);
    if (m[3] !== undefined) {
      ctx.bump("castBundleFold");
      // only a spam fold the bundle rows tipped over the threshold: a run
      // fold of a few same-target casts needs no threshold (codex
      // 85-tk-L22-T674-1 #3)
      const presses = pressCount.get(name) ?? 0;
      const withBundle = presses + (bundleCount.get(name) ?? 0);
      if (presses >= SPAM_FOLD_THRESHOLD || withBundle < SPAM_FOLD_THRESHOLD)
        continue;
      // F151 folds consecutive presses on one target even below the
      // spam threshold. Verify the displayed run, including its time span.
      if (m[5] && m[5] !== "various") {
        const rows = successesOf(owner).filter(
          (c: any) => inRound(c) && !bundle.has(c) && nameOf(c) === name,
        );
        const count = Number(m[3]);
        const time = (c: any) => (tsOf(c) - ctx.start) / 1000;
        if (rows.some((first: any, i: number) => {
          if (Math.floor(time(first)) !== sec || !first.destUnitId) return false;
          const run = rows.slice(i, i + count);
          if (run.length !== count || !run.every((c: any, j: number) =>
            c.destUnitId === first.destUnitId &&
            (!j || time(c) - time(run[j - 1]) <= SPAM_FOLD_MAX_GAP_SECONDS),
          )) return false;
          const suffix = foldCountPart(count, time(first), time(run[count - 1]));
          return line.includes(name + suffix + " → ");
        })) continue;
      }
      ctx.violate(
        "castBundleFold",
        "fold",
        ctx.start + sec * 1000,
        `${name}#${m[1]}`,
        `${name} folded (x${m[3]}) on ${pressCount.get(name) ?? 0} presses without the Overgrowth bundle rows (fold at ${SPAM_FOLD_THRESHOLD})`,
        line,
      );
      continue;
    }
    ctx.bump("castBundleRow");
    const inSec = (c: any) => Math.floor((tsOf(c) - ctx.start) / 1000) === sec;
    const rowsHere = successesOf(owner).filter(
      (c: any) => inSec(c) && nameOf(c) === name,
    );
    if (rowsHere.length === 0 || rowsHere.some((c: any) => !bundle.has(c)))
      continue;
    ctx.violate(
      "castBundleRow",
      "row",
      ctx.start + sec * 1000,
      `${name}#${m[1]}`,
      `${m[1]} ${name} printed as a cast: the only ${name} row of that second is an Overgrowth bundle row`,
      line,
    );
  }
}
