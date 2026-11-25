/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/talentWall.ts — class 11 of the round-7 audit (fact7 F21, D39 / D57):
 * a wall printed at a percentage a talent modifier raised, against what the
 * round's hits measured. Oakskin's 10 points on Survival Instincts read 60 %
 * on lines where the log halves each hit.
 *
 * Printed truth: `<wall> (N%, …)` on a press line of an aura in
 * `TALENT_MITIGATION_MODIFIERS`. Log truth, rows only, read at the wall's
 * two EDGES (pipeline T247, codex scan triage 2026-11-22 #2 #14 #21 #22 #24
 * #28 #31): the first comparator set each hit inside the wall over the
 * median of the same spell's hits anywhere in the round, so every other
 * modifier that moved during the round — another attacker's own modifiers, a
 * buff or debuff outside the mitigation table — was read as the wall
 * (Barkskin printed 30 %, the round median said 42 %, the hits either side
 * of its end say 30.04 %). Now:
 *  - a run is the wall's own run with a REMOVED → APPLIED re-statement
 *    inside `REBROADCAST_MS` joined (#28: a Wound Poison pair straddled a
 *    same-millisecond re-broadcast, not the wall's end);
 *  - a component is one attacker's one spell in one event kind (direct /
 *    periodic), non-critical rows, (amount + absorbed + blocked) / base;
 *  - at each edge, a component with a hit inside the wall within `EDGE_MS`
 *    of the edge and a hit outside every table aura within `EDGE_MS` on the
 *    other side gives one ratio, median inside / median outside; rows inside
 *    `EDGE_GUARD_MS` of the edge are left out (their side is the row order);
 *  - a component whose rows read exactly 1.0 on both sides carries no
 *    mitigation at all (#22: Shadow Blades' copy) and is no measurement.
 * Needs ≥ `MIN_COMPONENTS` such ratios; a wall whose measured reduction (the
 * median ratio) sits within `TOLERANCE_PTS` of the print passes.
 */
import { MITIGATION_TABLE } from "@gladlog/analysis/src/data/mitigationData";
import { TALENT_MITIGATION_MODIFIERS } from "@gladlog/analysis/src/data/talentMitigationModifiers";
import { wallStartOfRowMs } from "@gladlog/analysis/src/utils/auraMasteryBranch";
import { parseLine } from "@gladlog/parser";

import { APPLIED, ev, type IRoundCtx, nameOf, REMOVED, tsOf } from "./ctx";

export const CHECKS = ["talentWallPrinted"] as const;

const MIN_COMPONENTS = 3;
const TOLERANCE_PTS = 7;
/** how far from a wall's edge a hit is still "at the edge" */
export const EDGE_MS = 6000;
/** rows this close to the edge are on the side the row order put them */
export const EDGE_GUARD_MS = 100;
/** a REMOVED → APPLIED of the wall this close together is one run */
export const REBROADCAST_MS = 100;
const LINE =
  /^\s*(\d+):(\d\d)\s+\[(?:ENEMY DEF|YOU\] \[CD|TEAM\] \[CD)\]\s+(?:(\d+)\([^)]*\)(?: \([^)]*\))?: )?(.+?) \((\d+)%, /;
const TALENTED = new Set(TALENT_MITIGATION_MODIFIERS.map((m) => m.auraSpellId));
const nameToAura = new Map([...TALENTED].map((id) => [nameOf(id), id]));
const median = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/** [from, to] runs of `id` on the unit, from its own aura rows; a run the
 * log re-states (REMOVED and APPLIED inside `REBROADCAST_MS`) is one run */
function runsOf(unit: any, ids: ReadonlySet<string>): [number, number][] {
  const out: [number, number][] = [];
  let open: number | undefined;
  for (const a of (unit.auraEvents ?? []) as any[]) {
    if (!ids.has(a.spellId) || a.destUnitId !== unit.id) continue;
    if (ev(a) === APPLIED && open === undefined) open = tsOf(a);
    else if (ev(a) === REMOVED && open !== undefined) {
      // a run is a wall from the product's one reading of it
      // (`wallStartOfRowMs`: an Aura Mastery run from its switch to
      // Devotion Aura, or not at all — 80-PIPE-170c-B156)
      const from = wallStartOfRowMs(String(a.spellId), unit, open);
      if (from !== undefined && from < tsOf(a)) {
        const last = out[out.length - 1];
        if (ids.size === 1 && last && from - last[1] <= REBROADCAST_MS)
          last[1] = tsOf(a);
        else out.push([from, tsOf(a)]);
      }
      open = undefined;
    }
  }
  return out;
}

export interface IWallHit {
  ms: number;
  /** attacker | event kind | spell */
  component: string;
  /** (amount + absorbed + blocked) / base */
  ratio: number;
}

/**
 * The reduction the hits at a wall's two edges measure, as a fraction, with
 * the number of component ratios behind it — undefined below
 * `MIN_COMPONENTS`. `clean(ms)` says the instant lies outside every table
 * aura; `soleWall(ms)` that no other table aura is up inside the run.
 */
export function edgeReduction(
  hits: readonly IWallHit[],
  run: readonly [number, number],
  soleWall: (ms: number) => boolean,
  clean: (ms: number) => boolean,
): { reduction: number; components: number } | undefined {
  const ratios: number[] = [];
  for (const [edge, insideAfter] of [
    [run[0], true],
    [run[1], false],
  ] as const) {
    const inside = new Map<string, number[]>();
    const outside = new Map<string, number[]>();
    for (const h of hits) {
      const d = h.ms - edge;
      if (Math.abs(d) < EDGE_GUARD_MS || Math.abs(d) > EDGE_MS) continue;
      const isInside = insideAfter ? d > 0 : d < 0;
      if (isInside) {
        if (h.ms < run[0] || h.ms > run[1] || !soleWall(h.ms)) continue;
        inside.set(h.component, [...(inside.get(h.component) ?? []), h.ratio]);
      } else if (clean(h.ms))
        outside.set(h.component, [
          ...(outside.get(h.component) ?? []),
          h.ratio,
        ]);
    }
    for (const [component, ins] of inside) {
      const outs = outside.get(component);
      if (!outs) continue;
      const a = median(ins);
      const b = median(outs);
      // a component the target's mitigation never touches measures nothing
      if (Math.abs(a - 1) < 1e-6 && Math.abs(b - 1) < 1e-6) continue;
      if (b > 0) ratios.push(a / b);
    }
  }
  if (ratios.length < MIN_COMPONENTS) return undefined;
  return { reduction: 1 - median(ratios), components: ratios.length };
}

export function run(ctx: IRoundCtx): void {
  const allTable = new Set(Object.keys(MITIGATION_TABLE));
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    const aura = nameToAura.get(m[4]!);
    if (!aura) continue;
    const unit = m[3] ? ctx.unitOfPid(m[3]) : ctx.owner;
    if (!unit) continue;
    const printed = +m[5]!;
    const t = +m[1]! * 60 + +m[2]!;
    const at = ctx.start + t * 1000;
    const run = runsOf(unit, new Set([aura])).find(
      ([a, b]) => b >= at && a < at + 1000,
    );
    if (!run) continue;
    const others = runsOf(
      unit,
      new Set([...allTable].filter((id) => id !== aura)),
    );
    const anyWall = [...others, ...runsOf(unit, new Set([aura]))];
    const hits: IWallHit[] = [];
    for (const raw of ctx.rawLines) {
      if (!raw.includes("_DAMAGE,") || !raw.includes(unit.id)) continue;
      const pl: any = parseLine(raw);
      if (!pl?.damage || !pl.base || pl.base.destGuid !== unit.id) continue;
      if (pl.eventName === "DAMAGE_SPLIT" || pl.eventName.startsWith("SWING"))
        continue;
      if (pl.damage.critical || !pl.damage.baseAmount) continue;
      const ms = pl.timestamp as number;
      if (ms < run[0] - EDGE_MS || ms > run[1] + EDGE_MS) continue;
      hits.push({
        ms,
        component: `${pl.base.srcGuid}|${pl.eventName}|${pl.spell?.spellId ?? ""}`,
        ratio:
          (pl.damage.amount + pl.damage.absorbed + pl.damage.blocked) /
          pl.damage.baseAmount,
      });
    }
    const read = edgeReduction(
      hits,
      run,
      (ms) => !others.some(([a, b]) => ms >= a && ms <= b),
      (ms) => !anyWall.some(([a, b]) => ms >= a && ms <= b),
    );
    if (!read) continue;
    ctx.bump("talentWallPrinted");
    const measured = Math.round(read.reduction * 100);
    if (Math.abs(measured - printed) <= TOLERANCE_PTS) continue;
    ctx.violate(
      "talentWallPrinted",
      m[4]!,
      at,
      `${unit.name}#${aura}#${run[0]}`,
      `${unit.name} ${m[4]} printed ${printed}%, measured ${measured}% at its edges (${read.components} components)`,
      line,
    );
  }
}
