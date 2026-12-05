/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents, missesOut) */
/**
 * scan5/t216.ts — pipeline T216 (fact14 D35): an owner cast line tagged
 * `[IMMUNE — <aura> was up]` for a press that had landed. Truth is read from
 * the raw rows and by name, not through the product's id tables: the
 * owner's press of the printed spell on the printed unit in the line's
 * second, the first non-periodic IMMUNE row of that name by the owner on
 * that unit in the 2.5 s after the press, and the owner's APPLIED / REFRESH
 * of an aura of that name on that unit between the two.
 *
 *  - `immuneTagAfterOwnAura`: counted, every `[YOU] [CAST]` / `[YOU] [CD]`
 *    line with the tag whose press and IMMUNE row are found. A violation
 *    when the press's own aura went up on the unit more than 100 ms before
 *    that IMMUNE row: the row is a later application refused (a bounce, a
 *    jump, the rest of a flurry), the press landed. A control is left out
 *    (the product keeps a refused control's tag whatever else of it
 *    landed).
 *    A line that names its unit (`Spell → 3(…)`) is judged on that unit. A
 *    cooldown line that names none (`[YOU] [CD] The Hunt (self: …)`; Mac
 *    job T216-1: three such presses lost the tag uncounted — The Hunt's and
 *    Feral Frenzy's hit and debuff landed, Cloak of Shadows / Divine Shield
 *    / Blessing of Protection went up 0.4-1.4 s later) is judged on every
 *    unit the press has such an IMMUNE row on: a violation only when the
 *    aura was up first on each of them.
 *  - `ccImmuneTagAfterSameAura` (pipeline T494, ruling R129): the control
 *    lines (`[YOU] [CC]`), see `runCc`.
 */
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { isStasisReplayCast } from "@gladlog/analysis/src/utils/combatStates";

import {
  APPLIED,
  ev,
  type IRoundCtx,
  nameOf,
  REFRESH,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "immuneTagAfterOwnAura",
  "ccImmuneTagAfterSameAura",
] as const;

/** T494: an owner control line and the unit its `[IMMUNE …]` tag is about —
 * the tag's own label (`[IMMUNE: 6(HPriest) — …]`), else the line's target
 * (`Spell → 5(…)`) */
const CC_LINE_RE =
  /^(\d+:\d\d)\s+\[YOU\] \[CC\]\s+(.+?)\s*\[IMMUNE(?:: (\d+)\([^)]*\))?(?: — [^\]]*)?\]/;

export function taggedCcLineParts(
  l: string,
): { time: string; name: string; pid?: string } | null {
  const m = CC_LINE_RE.exec(l);
  if (!m) return null;
  const body = m[2]!;
  const arrow = / → (\d+)\([^)]*\)/.exec(body);
  const name = body
    .replace(/ → .*$/, "")
    .replace(/\s+[([].*$/, "")
    .trim();
  const pid = m[3] ?? arrow?.[1];
  return { time: m[1]!, name, ...(pid ? { pid } : {}) };
}

/** T494 (ruling R129) `ccImmuneTagAfterSameAura`: an owner `[YOU] [CC]` line
 * whose `[IMMUNE …]` tag is about a unit on which every IMMUNE row of the
 * press (by the spell's name, non-periodic, within `MISS_WINDOW_MS`) came
 * after the owner's APPLIED / REFRESH of that same aura id there — the
 * control had landed on the unit and a later application was refused. Raw
 * rows, by the miss row's own id. Counted: such lines whose press and unit
 * are found with at least one IMMUNE row. */
function runCc(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  for (const l of ctx.lines) {
    const parts = taggedCcLineParts(l);
    if (!parts || parts.pid === undefined) continue;
    const unit = ctx.unitOfPid(parts.pid);
    if (!unit) continue;
    const name = parts.name;
    const secMs = ctx.start + secOf(parts.time) * 1000;
    const named = (r: any) => nameOf(r.spellId, r.spellName ?? "") === name;
    const press = successesOf(owner).find(
      (c) => named(c) && tsOf(c) >= secMs && tsOf(c) < secMs + 1000,
    );
    if (!press) continue;
    const pressMs = tsOf(press);
    const misses = ((owner.missesOut ?? []) as any[]).filter(
      (x) =>
        x.missType === "IMMUNE" &&
        x.destUnitId === unit.id &&
        named(x) &&
        !String(ev(x)).startsWith("SPELL_PERIODIC") &&
        tsOf(x) >= pressMs &&
        tsOf(x) <= pressMs + MISS_WINDOW_MS,
    );
    if (misses.length === 0) continue;
    ctx.bump("ccImmuneTagAfterSameAura");
    const upBefore = (miss: any) =>
      ((unit.auraEvents ?? []) as any[]).find(
        (a) =>
          a.srcUnitId === owner.id &&
          String(a.spellId) === String(miss.spellId) &&
          (ev(a) === APPLIED || ev(a) === REFRESH) &&
          tsOf(a) >= pressMs &&
          tsOf(a) < tsOf(miss) - SAME_INSTANT_MS,
      );
    if (misses.some((m) => !upBefore(m))) continue;
    const miss = misses[0]!;
    ctx.violate(
      "ccImmuneTagAfterSameAura",
      "the same aura up before every IMMUNE row",
      pressMs,
      `${owner.id}:${press.spellId}:${pressMs}:${unit.id}`,
      `${name} pressed +${pressMs - ctx.start}ms, its aura ${miss.spellId} on the unit +${tsOf(upBefore(miss)) - pressMs}ms after the press, the IMMUNE row +${tsOf(miss) - pressMs}ms after it`,
      l,
    );
  }
}

const LINE_RE =
  /^(\d+:\d\d)\s+\[YOU\] \[(?:CAST|CD)\]\s+(.+?)\s*\[IMMUNE — .+ was up\]/;

/** the spell a tagged owner line prints, and the unit it names (if any) */
export function taggedLineParts(
  l: string,
): { time: string; name: string; pid?: string; self?: true } | null {
  const m = LINE_RE.exec(l);
  if (!m) return null;
  const body = m[2]!;
  const arrow = / → (\d+)\([^)]*\)/.exec(body);
  const name = body
    .replace(/ → .*$/, "")
    .replace(/\s+[([].*$/, "")
    .trim();
  // `→ self`: the owner (the product's `resolveTarget`; codex
  // 85-tk-L9-T520-2)
  const self = !arrow && / → self\b/.test(body);
  return {
    time: m[1]!,
    name,
    ...(arrow ? { pid: arrow[1] } : {}),
    ...(self ? { self: true as const } : {}),
  };
}
const MISS_WINDOW_MS = 2500;
const SAME_INSTANT_MS = 100;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  runCc(ctx);
  for (const l of ctx.lines) {
    const parts = taggedLineParts(l);
    if (!parts) continue;
    const named1 =
      parts.pid !== undefined
        ? ctx.unitOfPid(parts.pid)
        : parts.self
          ? owner
          : null;
    if (parts.pid !== undefined && !named1) continue;
    const name = parts.name;
    const secMs = ctx.start + secOf(parts.time) * 1000;
    const named = (r: any) => nameOf(r.spellId, r.spellName ?? "") === name;
    // a Stasis replay row is no press (`isStasisReplayCast`, T501; T520);
    // with no other press on the unit the line is read off the replay (the
    // parent's reading), never skipped (codex 85-tk-L9-T520-1 #1)
    const candidates = successesOf(owner).filter(
      (c) =>
        named(c) &&
        (!named1 || c.destUnitId === named1.id) &&
        tsOf(c) >= secMs &&
        tsOf(c) < secMs + 1000,
    );
    const press =
      candidates.find(
        (c) =>
          !isStasisReplayCast(
            owner,
            String(c.spellId),
            tsOf(c),
            c.logLine?.lineIndex,
          ),
      ) ?? candidates[0];
    if (!press || ccSpellIds.has(String(press.spellId))) continue;
    const pressMs = tsOf(press);
    // the first such IMMUNE row per unit
    const firstMiss = new Map<string, any>();
    for (const x of ((owner.missesOut ?? []) as any[])
      .filter(
        (x) =>
          x.missType === "IMMUNE" &&
          (!named1 || x.destUnitId === named1.id) &&
          named(x) &&
          !String(ev(x)).startsWith("SPELL_PERIODIC") &&
          tsOf(x) >= pressMs &&
          tsOf(x) <= pressMs + MISS_WINDOW_MS,
      )
      .sort((a, b) => tsOf(a) - tsOf(b)))
      if (!firstMiss.has(x.destUnitId)) firstMiss.set(x.destUnitId, x);
    if (firstMiss.size === 0) continue;
    ctx.bump("immuneTagAfterOwnAura");
    const ups = [...firstMiss.entries()].map(([destId, miss]) => {
      const dest = (ctx.units as any[]).find((u) => u.id === destId);
      const up = ((dest?.auraEvents ?? []) as any[]).find(
        (a) =>
          a.srcUnitId === owner.id &&
          named(a) &&
          (ev(a) === APPLIED || ev(a) === REFRESH) &&
          tsOf(a) >= pressMs &&
          tsOf(a) < tsOf(miss) - SAME_INSTANT_MS,
      );
      return { miss, up };
    });
    if (ups.some((x) => !x.up)) continue;
    const { miss, up } = ups[0]!;
    ctx.violate(
      "immuneTagAfterOwnAura",
      "aura up before the IMMUNE row",
      pressMs,
      `${owner.id}:${press.spellId}:${pressMs}`,
      `${name} pressed +${pressMs - ctx.start}ms, its aura on the unit +${tsOf(up) - pressMs}ms after the press, the IMMUNE row +${tsOf(miss) - pressMs}ms after it`,
      l,
    );
  }
}
