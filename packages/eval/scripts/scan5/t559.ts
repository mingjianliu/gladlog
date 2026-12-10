/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t559.ts — pipeline T559 (GH #268 J1; 30570a19 r3 D4): a
 * `[PEEL OPTION]` span counted seconds its target was stealthed — a rogue
 * in Shadowmeld 1:02.048 to her Cheap Shot 1:04.435, Intimidation `usable
 * 6 s` over 1:00–1:05. A stealthed holder is no target for a control that
 * needs a unit target (an area one still lands).
 *
 *  - `peelUsableStealthed`: every `[PEEL OPTION]` line whose control needs
 *    a unit target (`controlNeedsUnitTarget` over the caster's own casts of
 *    that English name, else every control id of it — codex
 *    85-tk-L11-T559-1 #4: player Blind 2094 needs one, another Blind 178058
 *    does not, and the gate skipped every Blind). The counted seconds are
 *    read as `fact9e`'s `peelUsableUnseen` reads them (the whole span when
 *    `usable N s` is its length, else its two ends). Kind `stealthed`: a
 *    counted second overlaps a span the target was hidden from the caster
 *    (`settledStealthIntervals` — the product's blocker since T559: a
 *    stealth run from its settle to the first reveal, less the caster's
 *    Spectral Sight).
 *  - `bookmarkStealthed`: the same blocker on a `[CC BOOKMARK]` span (T559-1
 *    check: no `[PEEL OPTION]` line changed on 605 + 1215; the fix's whole
 *    effect was 9 bookmark spans, 605 5 and 1215 4, which this gate did not
 *    read). Kind `stealthed`: a stealth run of the target overlaps the
 *    span's seconds, both printed ends included — the span is a run of
 *    whole usable seconds and the product blocks a second any blocker
 *    overlaps (codex 85-tk-L11-T559-1b #2).
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { extractMajorCooldowns } from "@gladlog/analysis/src/utils/cooldowns";
import {
  controlNeedsUnitTarget,
  settledStealthIntervals,
} from "@gladlog/analysis/src/utils/healerExposureAnalysis";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["peelUsableStealthed", "bookmarkStealthed"] as const;

const PEEL =
  /^(\d+:\d{2})(?:–(\d+:\d{2}))? {2}\[PEEL OPTION\] {2}(\d+)\([^)]*\) (.+?) → (\d+)\([^)]*\).*?: usable (\d+) s/;

const BOOKMARK =
  /^(\d+:\d{2})–(\d+:\d{2}) {2}\[CC BOOKMARK\] {2}(.+?) → (\d+)\([^)]*\):/;

const needsTarget = new Map<string, boolean>();
/** the caster's cooldown-ledger ids of that name — the product's
 * `cd.spellId`, an entry with no cast included (codex 85-tk-L11-T559-1b #1:
 * 605 7710b7e8 r1 Blind 2094 never cast, 1215 c27cae13 r5 Imprison) — and
 * its own cast ids of it, else every control id of it */
function controlOfNameNeedsTarget(
  caster: any,
  name: string,
  combat: any,
): boolean {
  let ledger: string[] = [];
  try {
    ledger = caster
      ? extractMajorCooldowns(caster, combat).map((cd) => String(cd.spellId))
      : [];
  } catch {
    ledger = [];
  }
  const own = [
    ...new Set(
      [
        ...ledger,
        ...((caster?.spellCastEvents ?? []) as any[]).map((c) =>
          String(c.spellId ?? ""),
        ),
      ].filter((id) => id && getEnglishSpellName(id, "") === name),
    ),
  ].sort();
  const key = `${name}#${own.join(",")}`;
  let v = needsTarget.get(key);
  if (v === undefined) {
    const ids =
      own.length > 0
        ? own
        : [...ccSpellIds].filter((id) => getEnglishSpellName(id, "") === name);
    v = ids.length > 0 && ids.every((id) => controlNeedsUnitTarget(id));
    needsTarget.set(key, v);
  }
  return v;
}

export function run(ctx: IRoundCtx): void {
  const C = "peelUsableStealthed";
  const runsOf = new Map<string, Array<{ fromMs: number; toMs: number }>>();
  const hiddenFrom = (target: any, caster: any) => {
    const key = `${target.id}#${caster?.id ?? ""}`;
    let runs = runsOf.get(key);
    if (!runs)
      runsOf.set(
        key,
        (runs = settledStealthIntervals(target, ctx.units as any[], caster)),
      );
    return runs;
  };
  for (const line of ctx.lines) {
    const m = PEEL.exec(line);
    if (!m) continue;
    const target = ctx.unitOfPid(m[5]);
    const caster = ctx.unitOfPid(m[3]);
    if (!target || !controlOfNameNeedsTarget(caster, m[4]!, ctx.legacy))
      continue;
    ctx.bump(C);
    const a = secOf(m[1]!);
    const b = m[2] ? secOf(m[2]) : a;
    const n = +m[6]!;
    const counted =
      n === b - a + 1
        ? Array.from({ length: n }, (_, i) => a + i)
        : [...new Set([a, b])];
    const runs = hiddenFrom(target, caster);
    const hidden = (s: number) => {
      const from = ctx.start + s * 1000;
      return runs.some((r) => r.fromMs < from + 1000 && from < r.toMs);
    };
    const bad = counted.filter(hidden);
    // a span longer than its count: the seconds left clear must still hold
    // the count (codex -1b #3)
    if (bad.length === 0 && n < b - a + 1) {
      const clear = Array.from({ length: b - a + 1 }, (_, i) => a + i).filter(
        (s) => !hidden(s),
      ).length;
      if (clear < n) {
        const first = Array.from({ length: b - a + 1 }, (_, i) => a + i).find(
          hidden,
        )!;
        bad.push(first);
      }
    }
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
    // a bookmark is the owner's control
    const caster: any = ctx.owner;
    if (!target || !controlOfNameNeedsTarget(caster, m[3]!, ctx.legacy))
      continue;
    ctx.bump("bookmarkStealthed");
    // the span is a run of whole usable seconds, its ends included, and the
    // product blocks a second any blocker overlaps (`overlapsSecond`) —
    // codex -1b #2: 605 fb198a1a r1 Prowl 20.020–20.190 in a 0:20–0:27 span
    const fromMs = ctx.start + secOf(m[1]!) * 1000;
    const toMs = ctx.start + (secOf(m[2]!) + 1) * 1000;
    const hit = hiddenFrom(target, caster).find(
      (r) => r.fromMs < toMs && fromMs < r.toMs,
    );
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
