/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, damageIn, absorbsIn) */
/**
 * scan5/t675.ts — pipeline T675 (user ruling R235, 2026-12-12): a copy of a
 * unit's own debuff that an enemy dispel sent back onto it (Fortifying
 * Brew, Reverse Magic) ticks caster → caster, and a Top sources list read it
 * `<spell> (own)` (1215 820bc81e r6: `Unstable Affliction (own) (193k; 27k of
 * it absorbed)`); the ruled entry is `<spell> (returned by <dispeller>)`.
 *
 * The returned copies are the producer's own reading (`dispelReturnedRuns`
 * over the round's units); the hits are the caster's own damage and absorb
 * rows of that spell inside a copy's run (`dispelReturnedRunAt`).
 *
 *  - `topSourceOwnReturned`: every `<spell> (own)` entry of a `Top
 *    sources:` / `Top damage in final Ns:` list. Kind = the spell (R235
 *    was asked about Unstable Affliction; the counts by spell show what
 *    else the reading reaches): one
 *    of the round's units took a hit of a returned copy of that spell in the
 *    list's own window (N s for `Top damage in final Ns`, a [DMG SPIKE]
 *    header's span, else t558's 15 s), on the unit the list is about when
 *    the timed line it hangs under names one.
 *  - `topSourceReturnedBy`: every `<spell> (returned by <pid label>)` entry.
 *    Kind `no such return`: no returned copy of that spell, dispelled back by
 *    the unit the label names, ticked on that unit in the list's window.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  dispelReturnedRunAt,
  dispelReturnedRuns,
} from "@gladlog/analysis/src/utils/dispelReturn";

import { fmtS, type IRoundCtx, tsOf } from "./ctx";
import { lineSecond } from "./t558";

export const CHECKS = ["topSourceOwnReturned", "topSourceReturnedBy"] as const;

const LIST = /Top (?:sources|damage in final \d+s): (.+)$/;
const OWN = /(?:^|, )((?:deferred )?[A-Z][^,()]*?) \(own\)/g;
const RETURNED = /(?:^|, )([A-Z][^,()]*?) \(returned by (\d+)\([^)]*\)\)/g;
const LOOKBACK_MS = 15_000;

export function run(ctx: IRoundCtx): void {
  const lines = ctx.lines.filter((l) => LIST.test(l));
  if (lines.length === 0) return;
  const runs = dispelReturnedRuns(ctx.units as never);
  // every hit of a returned copy: spell name → { instant, dispeller id,
  // the caster it ticked on }
  const hits = new Map<
    string,
    Array<{ t: number; by: string | undefined; on: string }>
  >();
  for (const u of ctx.units as any[]) {
    if (!runs.get(u.id)?.length) continue;
    const selfHits = [
      ...((u.damageIn ?? []) as any[])
        .filter((d) => d.srcUnitId === u.id)
        .map((d) => ({ id: d.spellId, name: d.spellName, ts: tsOf(d) })),
      ...((u.absorbsIn ?? []) as any[])
        .filter((a) => a.attackerId === u.id)
        .map((a) => ({
          id: a.attackSpellId,
          name: a.attackSpellName,
          ts: a.timestamp,
        })),
    ];
    for (const h of selfHits) {
      const id = String(h.id ?? "");
      const r = dispelReturnedRunAt(runs, u.id, id, h.ts);
      if (!r) continue;
      const name = getEnglishSpellName(id, h.name ?? "");
      const l = hits.get(name) ?? [];
      l.push({ t: h.ts, by: r.dispel.srcId, on: u.id });
      hits.set(name, l);
    }
  }
  let sec = 0;
  // the unit the list is about: the first roster label of the timed line
  // it hangs under (`[DEATH]  P(…)`, `[DMG SPIKE] … P(…)`; codex
  // 85-tk-L22-T675-1 #4), when it has one
  let victimId: string | undefined;
  // a window header's own start (`m:ss–m:ss`, a [DMG SPIKE]'s), else none
  let fromSec: number | undefined;
  for (const line of ctx.lines) {
    const at = lineSecond(line);
    if (at !== undefined) {
      sec = at;
      const range = /^\s*(\d+):(\d\d)–\d+:\d\d\s/.exec(line);
      fromSec = range ? Number(range[1]) * 60 + Number(range[2]) : undefined;
      const head = line.split(/Top (?:sources|damage in final)/)[0]!;
      const pid = /\]\s+\D*?(\d+)\(/.exec(head)?.[1];
      victimId = pid ? ctx.unitOfPid(pid)?.id : undefined;
    }
    const m = LIST.exec(line);
    if (!m) continue;
    const atMs = ctx.start + (sec + 1) * 1000;
    // the list's own window where the page states it (codex
    // 85-tk-L22-T675-1b #3): `Top damage in final Ns` reads N s up to the
    // death, a [DMG SPIKE]'s `Top sources` its header's span; otherwise
    // t558's 15 s bound. Whole seconds: one second of slack either side.
    const finalS = /Top damage in final (\d+)s/.exec(line)?.[1];
    const loMs =
      finalS !== undefined
        ? ctx.start + (sec - Number(finalS)) * 1000
        : fromSec !== undefined
          ? ctx.start + fromSec * 1000
          : atMs - LOOKBACK_MS;
    const inWindow = (name: string) =>
      (hits.get(name) ?? []).filter(
        (h) =>
          h.t <= atMs &&
          h.t >= loMs &&
          (victimId === undefined || h.on === victimId),
      );
    for (const o of m[1]!.matchAll(OWN)) {
      const name = o[1]!.replace(/^deferred /, "");
      ctx.bump("topSourceOwnReturned");
      if (inWindow(name).length === 0) continue;
      ctx.violate(
        "topSourceOwnReturned",
        name,
        atMs - 1000,
        `${name}#${sec}`,
        `${name} (own) at ${sec}s: a dispel-returned copy of it ticked on its caster in the list's window (from ${fmtS((loMs - ctx.start) / 1000)})`,
        line.trim(),
      );
    }
    for (const o of m[1]!.matchAll(RETURNED)) {
      const name = o[1]!;
      ctx.bump("topSourceReturnedBy");
      const by = ctx.unitOfPid(o[2])?.id;
      if (by && inWindow(name).some((h) => h.by === by)) continue;
      ctx.violate(
        "topSourceReturnedBy",
        "no such return",
        atMs - 1000,
        `${name}#${sec}#${o[2]}`,
        `${name} (returned by ${o[2]}) at ${sec}s: no copy of it that unit dispelled back ticked on this unit in the list's window (from ${fmtS((loMs - ctx.start) / 1000)})`,
        line.trim(),
      );
    }
  }
}
