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
 *
 * Review 85-tk-L3-T247-1 (real rounds each):
 *  - "outside every reduction" reads the official own-aura reductions
 *    beside the table (`talentMitigationGenerated`: Roar of Sacrifice ran
 *    across a Survival of the Fittest and the pair of single-wall
 *    populations read 0 %), and each other aura keeps its own run (one
 *    shared `open` closed Blessing of Sacrifice at Ironbark's removal);
 *  - a fully absorbed hit is a hit: its `_MISSED … ABSORB` row carries the
 *    absorbed amount and the base (a Barkskin read 22 % on 10 ratios without
 *    them, 26 % on 32 with);
 *  - deferred and redistributed damage is no hit of an attacker (Fel
 *    Armor's own tick read 0.996 across an Unending Resolve);
 *  - components that disagree measure nothing: fewer than `AGREE_SHARE` of
 *    the ratios within `TOLERANCE_PTS` of their median is no reading (two
 *    hits at 0.62 / 0.65 beside three damage-copies at 1.00 said 0 %);
 *  - a row inside `EDGE_GUARD_MS` of EITHER edge is left out of both passes;
 *  - one run is measured once, whatever number of lines print it (a proc
 *    and the press that refreshed it).
 * Review 85-tk-L3-T247-1b (real rounds each):
 *  - a row keyed by its cast is read under the aura the log carries
 *    (`SELF_WALL_AURA_TO_CAST_ID`: Anti-Magic Zone 145629 sat in a Divine
 *    Protection's baseline; Blur 212800 and Fortifying Brew 120954 were
 *    never measured);
 *  - an aura still up at the end of play runs to it (an Obsidian Scales
 *    re-applied 2.5 s before the end read as removed);
 *  - only a BUFF is a reduction on its carrier (Demolish 436358 is a debuff
 *    on the warrior's victim);
 *  - a component votes once: its two edge ratios are one reading, and
 *    `AGREE_SHARE` of the components has to agree (two Void Shield ratios
 *    were the whole majority against one real component);
 *  - a miss row has no block field: a component with a blocked hit in the
 *    window is read from its damage rows only (absorbed / base 0.285
 *    against 0.444 with the block);
 *  - a line whose printed length ends before its run does is a segment of
 *    a longer run (a 0.5 s proc the press refreshed) and is not measured.
 */
import {
  MITIGATION_TABLE,
  SELF_WALL_AURA_TO_CAST_ID,
} from "@gladlog/analysis/src/data/mitigationData";
import talentMitigationGenerated from "@gladlog/analysis/src/data/talentMitigationGenerated.json";
import { TALENT_MITIGATION_MODIFIERS } from "@gladlog/analysis/src/data/talentMitigationModifiers";
import { wallStartOfRowMs } from "@gladlog/analysis/src/utils/auraMasteryBranch";
import {
  isDeferredTickId,
  REDISTRIBUTION_DAMAGE_IDS,
} from "@gladlog/analysis/src/utils/incomingPressure";
import { parseLine } from "@gladlog/parser";

import { APPLIED, ev, type IRoundCtx, nameOf, REMOVED, tsOf } from "./ctx";

export const CHECKS = ["talentWallPrinted"] as const;

const MIN_COMPONENTS = 3;
const TOLERANCE_PTS = 7;
/** the share of the component ratios that has to sit within `TOLERANCE_PTS`
 * of their median for the median to be a reading */
export const AGREE_SHARE = 3 / 4;
/** a printed length this much short of its run's end is a segment */
const SEGMENT_SLACK_MS = 1500;
/** every aura the data prices as a reduction: the table's walls and the
 * official own-aura reductions outside it (Roar of Sacrifice 53480) */
const REDUCTION_AURA_IDS: ReadonlySet<string> = new Set([
  ...Object.keys(MITIGATION_TABLE),
  // the aura the log carries for a row keyed by its cast
  ...Object.keys(SELF_WALL_AURA_TO_CAST_ID),
  ...Object.values(
    (
      talentMitigationGenerated as {
        entries: Record<string, { pct: number; auraSpellId: string }>;
      }
    ).entries,
  )
    .filter((r) => r.pct > 0 && !!r.auraSpellId)
    .map((r) => r.auraSpellId),
]);
/** `…,ABSORB,<off hand>,<absorbed>,<base>,<critical>` of a `_MISSED` row */
const ABSORB_MISS = /,ABSORB,[^,]*,(\d+),(\d+),(nil|1)/;
/** how far from a wall's edge a hit is still "at the edge" */
export const EDGE_MS = 6000;
/** rows this close to the edge are on the side the row order put them */
export const EDGE_GUARD_MS = 100;
/** a REMOVED → APPLIED of the wall this close together is one run */
export const REBROADCAST_MS = 100;
const LINE =
  /^\s*(\d+):(\d\d)\s+\[(?:ENEMY DEF|YOU\] \[CD|TEAM\] \[CD)\]\s+(?:(\d+)\([^)]*\)(?: \([^)]*\))?: )?(.+?) \((\d+)%, (?:(\d+(?:\.\d+)?)s)?/;
/** the ids a wall's run is logged under: its key and its carrier auras */
const loggedIdsOf = (key: string): Set<string> =>
  new Set([
    key,
    ...Object.entries(SELF_WALL_AURA_TO_CAST_ID)
      .filter(([, cast]) => cast === key)
      .map(([aura]) => aura),
  ]);
const TALENTED = new Set(TALENT_MITIGATION_MODIFIERS.map((m) => m.auraSpellId));
const nameToAura = new Map([...TALENTED].map((id) => [nameOf(id), id]));
const median = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/** [from, to] runs of `id` on the unit, from its own aura rows; a run the
 * log re-states (REMOVED and APPLIED inside `REBROADCAST_MS`) is one run */
function runsOf(
  unit: any,
  ids: ReadonlySet<string>,
  endOfPlayMs: number,
  oneWall = false,
): [number, number][] {
  const out: [number, number][] = [];
  // one opening per aura: two of them overlapping are two runs
  const opens = new Map<string, number>();
  for (const a of (unit.auraEvents ?? []) as any[]) {
    if (!ids.has(a.spellId) || a.destUnitId !== unit.id) continue;
    // the same id as a DEBUFF is something done to the unit, not its wall
    if (a.auraType === "DEBUFF") continue;
    const open = opens.get(a.spellId);
    if (ev(a) === APPLIED && open === undefined) opens.set(a.spellId, tsOf(a));
    else if (ev(a) === REMOVED && open !== undefined) {
      // a run is a wall from the product's one reading of it
      // (`wallStartOfRowMs`: an Aura Mastery run from its switch to
      // Devotion Aura, or not at all — 80-PIPE-170c-B156)
      const from = wallStartOfRowMs(String(a.spellId), unit, open);
      if (from !== undefined && from < tsOf(a)) {
        const last = out[out.length - 1];
        if (oneWall && last && from - last[1] <= REBROADCAST_MS)
          last[1] = tsOf(a);
        else out.push([from, tsOf(a)]);
      }
      opens.delete(a.spellId);
    }
  }
  // still up at the end of play: the run reaches it
  for (const [id, open] of opens) {
    const from = wallStartOfRowMs(id, unit, open);
    if (from === undefined || from >= endOfPlayMs) continue;
    const last = out[out.length - 1];
    if (oneWall && last && from - last[1] <= REBROADCAST_MS)
      last[1] = endOfPlayMs;
    else out.push([from, endOfPlayMs]);
  }
  return out;
}

export interface IWallHit {
  ms: number;
  /** attacker | event kind | spell */
  component: string;
  /** (amount + absorbed + blocked) / base */
  ratio: number;
  /** read from a fully absorbed hit's miss row (no block field) */
  fromMiss?: true;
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
  const byComponent = new Map<string, number[]>();
  for (const [edge, insideAfter] of [
    [run[0], true],
    [run[1], false],
  ] as const) {
    const inside = new Map<string, number[]>();
    const outside = new Map<string, number[]>();
    for (const h of hits) {
      const d = h.ms - edge;
      if (Math.abs(d) > EDGE_MS) continue;
      if (
        Math.abs(h.ms - run[0]) < EDGE_GUARD_MS ||
        Math.abs(h.ms - run[1]) < EDGE_GUARD_MS
      )
        continue;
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
      if (b > 0)
        byComponent.set(component, [
          ...(byComponent.get(component) ?? []),
          a / b,
        ]);
    }
  }
  // a component is one reading, whichever number of edges gave it a ratio
  const ratios = [...byComponent.values()].map(
    (rs) => rs.reduce((x, y) => x + y, 0) / rs.length,
  );
  if (ratios.length < MIN_COMPONENTS) return undefined;
  const mid = median(ratios);
  const agreeing = ratios.filter(
    (r) => Math.abs(r - mid) * 100 <= TOLERANCE_PTS,
  ).length;
  if (agreeing < ratios.length * AGREE_SHARE) return undefined;
  return { reduction: 1 - mid, components: ratios.length };
}

export function run(ctx: IRoundCtx): void {
  const measuredRuns = new Set<string>();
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
    const wallIds = loggedIdsOf(aura);
    const wallRuns = runsOf(unit, wallIds, ctx.roundEndAt, true);
    const run = wallRuns.find(([a, b]) => b >= at && a < at + 1000);
    if (!run) continue;
    // a printed length that ends before the run does is one segment of it
    if (m[6] && run[1] - at - +m[6] * 1000 > SEGMENT_SLACK_MS + 1000) continue;
    const runKey = `${unit.id}|${aura}|${run[0]}|${printed}`;
    if (measuredRuns.has(runKey)) continue;
    measuredRuns.add(runKey);
    const others = runsOf(
      unit,
      new Set([...REDUCTION_AURA_IDS].filter((id) => !wallIds.has(id))),
      ctx.roundEndAt,
    );
    const anyWall = [...others, ...wallRuns];
    const blockedComponents = new Set<string>();
    const hits: IWallHit[] = [];
    for (const raw of ctx.rawLines) {
      if (!raw.includes(unit.id)) continue;
      const isDamage = raw.includes("_DAMAGE,");
      // a fully absorbed hit has no damage row: its miss row is the hit
      const miss = isDamage ? null : ABSORB_MISS.exec(raw);
      if (!isDamage && (!miss || !raw.includes("_MISSED,"))) continue;
      const pl: any = parseLine(raw);
      if (!pl?.base || pl.base.destGuid !== unit.id) continue;
      if (pl.eventName === "DAMAGE_SPLIT" || pl.eventName.startsWith("SWING"))
        continue;
      const ms = pl.timestamp as number;
      if (ms < run[0] - EDGE_MS || ms > run[1] + EDGE_MS) continue;
      const spellId = String(pl.spell?.spellId ?? "");
      // damage held back earlier and handed on, or moved between allies,
      // is not a hit the wall prices
      if (isDeferredTickId(spellId) || REDISTRIBUTION_DAMAGE_IDS.has(spellId))
        continue;
      let ratio: number;
      if (miss) {
        if (miss[3] === "1" || !+miss[2]!) continue;
        ratio = +miss[1]! / +miss[2]!;
      } else {
        if (!pl.damage || pl.damage.critical || !pl.damage.baseAmount) continue;
        ratio =
          (pl.damage.amount + pl.damage.absorbed + pl.damage.blocked) /
          pl.damage.baseAmount;
      }
      const component = `${pl.base.srcGuid}|${pl.eventName.replace("_MISSED", "_DAMAGE")}|${spellId}`;
      if (!miss && pl.damage.blocked > 0) blockedComponents.add(component);
      hits.push({ ms, component, ratio, ...(miss ? { fromMiss: true } : {}) });
    }
    const read = edgeReduction(
      // a miss row cannot say what was blocked
      hits.filter((h) => !h.fromMiss || !blockedComponents.has(h.component)),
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
