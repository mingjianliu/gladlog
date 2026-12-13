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
 *  - each edge is read on its own and `AGREE_SHARE` of its components has
 *    to agree (two Void Shield ratios, one per edge, were the whole
 *    majority against one real component);
 *  - a miss row has no block field: a component with a blocked hit in the
 *    window is read from its damage rows only (absorbed / base 0.285
 *    against 0.444 with the block);
 *  - a line whose printed length ends before its run does is a segment of
 *    a longer run (a 0.5 s proc the press refreshed) and is not measured.
 * Review 85-tk-L3-T247-1c (real rounds each):
 *  - the edges are never pooled (`edgeReadings`): a wall is disputed when
 *    every edge with a reading disputes the print, passes when none does,
 *    and is no verdict when they disagree;
 *  - a run is cut at the end of play, and has a closing edge only when it
 *    ended in play;
 *  - a line reads the application that opens in its second, and a line
 *    that starts inside a run owns that run's end only.
 * Review 85-tk-L3-T247-1d: where a line starts inside its run is read from
 * its printed length when the run ended in play (b2219b52 r3: a proc and
 * its refresh in one printed second). Recorded, constructed: two distinct
 * applications opening in one printed second with one print are one check.
 * KNOWN LIMIT (same review, #2): the hits either side of an edge are
 * compared whatever else changed between them — a damage-taken debuff
 * landing (Sphere of Despair), a second defensive outside the reduction
 * tables (Windveil, Predictive Training, an ally's Aura Mastery), a
 * drifting baseline. Eight facts of the 605 are that, each with the print
 * confirmed on a narrower pair (the review's table); a dispute from this
 * scan is a lead to replay, not a verdict.
 * Pipeline T535 (GH #247, #267 #247-a -b -c) takes the part of that limit a
 * table can name: a hit's component carries the state of
 * `WALL_EDGE_STATE_AURAS` it landed in (Sphere of Despair, Glimpse, Enduring
 * Bloodstone, Devotion Aura with its paladin's Aura Mastery, Windveil, Bear
 * Form; Haunt, Stellar Amplification, Soul Reaper and War for their
 * source's hits). First read each pair within one state. If neither edge
 * yields a reading, retry with independently measured factors for the
 * supported parts of each hit's state. The unknown parts must still
 * match. Exclude `WALL_EDGE_DERIVED_DAMAGE_IDS` rows such as Void Shield's
 * reflection, Searing Light and Astral Smolder from both passes.
 * `talentWallStateUnread` (measured only) counts walls whose hits give a
 * reading when the states are ignored, but no consistent reading with
 * the known states held equal or accounted for.
 * Review 85-tk-L1-T535-1 (605 | 1215 walls, runs/next-round-2026-12-08/T535/
 * tally1b.out.txt): a state counts only for a hit it reaches — its school
 * mask, War's own spells (#1); a spell paired in two states is one vote (#2);
 * rows of one millisecond keep their raw order (#3); a lost removal ends at
 * the aura's DB2 duration (#4); a no-duration aura the round-start snapshot
 * names was on from the start (#6); a wall whose edges disagree within one
 * state but not pooled is counted unread too (#7); Bear Form joins the table
 * (#5). Reported 8 | 9 → 9 | 6, judged 1219 | 1272 → 1223 | 1261, unread
 * 59 | 72 → 59 | 75 (the #7 count before and after).
 */
import {
  MITIGATION_TABLE,
  SELF_WALL_AURA_TO_CAST_ID,
} from "@gladlog/analysis/src/data/mitigationData";
import { spellEffectData } from "@gladlog/analysis/src/data/spellEffectData";
import talentMitigationGenerated from "@gladlog/analysis/src/data/talentMitigationGenerated.json";
import { TALENT_MITIGATION_MODIFIERS } from "@gladlog/analysis/src/data/talentMitigationModifiers";
import {
  type IWallEdgeStateAura,
  WALL_EDGE_DERIVED_DAMAGE_IDS,
  WALL_EDGE_SOURCE_BOOSTS,
  WALL_EDGE_STATE_AURAS,
} from "@gladlog/analysis/src/data/wallEdgeInterference";
import { wallStartOfRowMs } from "@gladlog/analysis/src/utils/auraMasteryBranch";
import {
  isDeferredTickId,
  REDISTRIBUTION_DAMAGE_IDS,
} from "@gladlog/analysis/src/utils/incomingPressure";
import { parseLine } from "@gladlog/parser";

import { APPLIED, ev, type IRoundCtx, nameOf, REMOVED, tsOf } from "./ctx";

export const CHECKS = ["talentWallPrinted", "talentWallStateUnread"] as const;
/** a wall the state split leaves without a reading says nothing about its
 * line: the open gap, counted */
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "talentWallStateUnread",
]);
/** a hit's component without the state it landed in */
const stateless = (component: string): string =>
  component.split("|").slice(0, 3).join("|");

const MIN_COMPONENTS = 3;
const TOLERANCE_PTS = 7;
/** the share of the component ratios that has to sit within `TOLERANCE_PTS`
 * of their median for the median to be a reading */
export const AGREE_SHARE = 3 / 4;
/** a printed length this much short of its run's end is a segment */
const SEGMENT_SLACK_MS = 1500;
/** a line whose printed length puts its start this far into its run does
 * not own the run's opening (lengths print to 0.1 s) */
const OPENING_SLACK_MS = 500;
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
/**
 * name → every talented aura id printed under it. One name can carry several
 * ids (Divine Protection: 498 Holy, 403876 Protection / Retribution); a
 * one-id map kept the last and never checked the other (T295).
 */
export const nameToAuras = new Map<string, string[]>();
for (const id of TALENTED)
  nameToAuras.set(nameOf(id), [...(nameToAuras.get(nameOf(id)) ?? []), id]);
const median = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/** [from, to] runs of `id` on the unit, from its own aura rows; a run the
 * log re-states (REMOVED and APPLIED inside `REBROADCAST_MS`) is one run */
function runsOf(
  unit: any,
  ids: ReadonlySet<string>,
  endOfPlayMs: number,
  oneWall = false,
  /** the aura's own rows as they are, not the product's reading of a wall */
  rawRows = false,
): [number, number][] {
  const startOf = (id: string, open: number) =>
    rawRows ? open : wallStartOfRowMs(id, unit, open);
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
      const from = startOf(String(a.spellId), open);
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
    const from = startOf(id, open);
    if (from === undefined || from >= endOfPlayMs) continue;
    const last = out[out.length - 1];
    if (oneWall && last && from - last[1] <= REBROADCAST_MS)
      last[1] = endOfPlayMs;
    else out.push([from, endOfPlayMs]);
  }
  return out;
}

const DOSE_EVENTS: ReadonlySet<string> = new Set([
  "SPELL_AURA_APPLIED_DOSE",
  "SPELL_AURA_REMOVED_DOSE",
]);

/** an instant in the log: its millisecond and, where known, its raw row */
interface IPos {
  ms: number;
  li?: number;
}
/** is a row at (`ms`, `li`) at or after `p` — in one millisecond the raw
 * line order decides (codex 85-tk-L1-T535-1 #3: 6fe24f02 r6, a hit at row
 * 13716 and Enduring Bloodstone's removal at row 13718 of one millisecond) */
const atOrAfter = (ms: number, li: number | undefined, p: IPos): boolean =>
  ms > p.ms ||
  (ms === p.ms && (li === undefined || p.li === undefined || li > p.li));
const before = (ms: number, li: number | undefined, p: IPos): boolean =>
  ms < p.ms ||
  (ms === p.ms && li !== undefined && p.li !== undefined && li < p.li);
const liOf = (a: any): number | undefined => a.logLine?.lineIndex;

/** what the state reader may know of the hit besides its attacker */
export interface IEdgeHit {
  /** the hit's raw row */
  li?: number;
  /** its school mask */
  school?: number;
  spellId?: string;
}

/** a missing removal is over this long after the aura's DB2 duration */
const LOST_REMOVAL_SLACK_MS = 1000;

/**
 * The state of `WALL_EDGE_STATE_AURAS` a hit on `unit` lands in, as a key:
 * which of them are on the unit at `ms` (with their stack count, and
 * whether the aura's source holds its `WALL_EDGE_SOURCE_BOOSTS` buff), the
 * `source`-scoped ones only for a hit of the aura's source or of one of its
 * pets, and each only for a hit it reaches (`schoolMask`, `sourceSpells`).
 * Two hits with one key differ by nothing this table knows.
 *
 * An aura whose first row in the round is not an APPLIED was on from the
 * start (Devotion Aura put up before the gates), and so was one with no
 * duration that the round-start snapshot names (`interestingAurasJSON` —
 * review 1 #6: 4fb9ee24 r6, a second paladin's Devotion Aura whose first
 * application row comes 15.7 s in). An application that follows the one
 * before with no removal between, later than the aura can last, did not
 * continue it: the lost removal is bounded by the DB2 duration (review 1
 * #4: 2623a86e r5, two 6 s Enduring Bloodstones 35 s apart).
 */
export function wallEdgeStates(
  unit: any,
  units: readonly any[],
  table: ReadonlyMap<string, IWallEdgeStateAura> = WALL_EDGE_STATE_AURAS,
): (ms: number, srcGuid: string, hit?: IEdgeHit) => {
  key: string;
  normalizedKey: string;
  damageFactor: number;
} {
  interface ISeg {
    id: string;
    src: string;
    from: IPos;
    to: IPos;
    stacks: number;
    /** its latest row */
    lastMs: number;
  }
  const segs: ISeg[] = [];
  const open = new Map<string, ISeg>();
  const seen = new Set<string>();
  const durMsOf = (id: string): number | undefined => {
    const s = spellEffectData[id]?.durationSeconds;
    return s !== undefined && s > 0 ? s * 1000 : undefined;
  };
  const closeLost = (s: ISeg): ISeg => {
    const dur = durMsOf(s.id);
    return dur !== undefined && Number.isFinite(s.lastMs)
      ? { ...s, to: { ms: s.lastMs + dur + LOST_REMOVAL_SLACK_MS } }
      : { ...s, to: { ms: Infinity } };
  };
  // the round-start snapshot: [casterGuid, spellId, 1, …]
  try {
    const snap = JSON.parse(
      unit.info?.interestingAurasJSON ?? "[]",
    ) as unknown[];
    for (let i = 0; i + 1 < snap.length; i += 3) {
      const id = String(snap[i + 1]);
      if (!table.has(id) || durMsOf(id) !== undefined) continue;
      const src = String(snap[i]);
      const key = `${id}|${src}`;
      seen.add(key);
      open.set(key, {
        id,
        src,
        from: { ms: -Infinity },
        to: { ms: Infinity },
        stacks: 1,
        lastMs: -Infinity,
      });
    }
  } catch {
    // no snapshot: the rows alone
  }
  for (const a of (unit.auraEvents ?? []) as any[]) {
    const id = String(a.spellId);
    if (!table.has(id) || a.destUnitId !== unit.id) continue;
    const key = `${id}|${a.srcUnitId}`;
    const at = tsOf(a);
    const pos: IPos = { ms: at, li: liOf(a) };
    let cur =
      open.get(key) ??
      // first seen by a row that is not its application: on since before
      (ev(a) !== APPLIED && !seen.has(key)
        ? {
            id,
            src: String(a.srcUnitId),
            from: { ms: -Infinity },
            to: pos,
            stacks: 1,
            lastMs: at,
          }
        : undefined);
    seen.add(key);
    // a fresh application later than the open one can have lasted: its
    // removal was lost
    const dur = durMsOf(id);
    if (
      cur &&
      ev(a) === APPLIED &&
      dur !== undefined &&
      at - cur.lastMs > dur + LOST_REMOVAL_SLACK_MS
    ) {
      segs.push(closeLost(cur));
      open.delete(key);
      cur = undefined;
    }
    if (ev(a) === REMOVED) {
      if (cur) segs.push({ ...cur, to: pos });
      open.delete(key);
      continue;
    }
    // a stack change closes the segment at the old count
    const stacks = DOSE_EVENTS.has(ev(a))
      ? Number(a.amount) || (cur?.stacks ?? 1)
      : ev(a) === APPLIED
        ? Number(a.amount) || 1
        : (cur?.stacks ?? 1);
    if (cur && cur.stacks !== stacks) segs.push({ ...cur, to: pos });
    open.set(
      key,
      cur && cur.stacks === stacks
        ? { ...cur, lastMs: at }
        : {
            id,
            src: String(a.srcUnitId),
            from: pos,
            to: { ms: Infinity },
            stacks,
            lastMs: at,
          },
    );
  }
  for (const s of open.values()) segs.push(closeLost(s));
  // the boost buff's runs on each state aura's source, by its own rows
  const boostRuns = new Map<string, [IPos, IPos][]>();
  const boostedAt = (s: ISeg, ms: number, li: number | undefined): boolean => {
    const boost = WALL_EDGE_SOURCE_BOOSTS.get(s.id);
    if (!boost) return false;
    const key = `${boost}|${s.src}`;
    let runs = boostRuns.get(key);
    if (!runs) {
      runs = [];
      const srcUnit = units.find((u) => u.id === s.src);
      let from: IPos | undefined;
      for (const a of (srcUnit?.auraEvents ?? []) as any[]) {
        if (String(a.spellId) !== boost || a.destUnitId !== srcUnit.id)
          continue;
        if (a.auraType === "DEBUFF") continue;
        const pos: IPos = { ms: tsOf(a), li: liOf(a) };
        if (ev(a) === APPLIED && !from) from = pos;
        else if (ev(a) === REMOVED && from) {
          runs.push([from, pos]);
          from = undefined;
        }
      }
      // a boost with no removal row lasts to the end (review 1b #2:
      // 4fb9ee24 r6, Aura Mastery applied and the log ends before its removal)
      if (from) runs.push([from, { ms: Infinity }]);
      boostRuns.set(key, runs);
    }
    return runs.some(([a, b]) => atOrAfter(ms, li, a) && before(ms, li, b));
  };
  const ownerOf = new Map<string, string>(
    units.filter((u) => u.ownerId).map((u) => [u.id, String(u.ownerId)]),
  );
  return (ms, srcGuid, hit) => {
    const active = segs.filter((s) => {
      if (!atOrAfter(ms, hit?.li, s.from) || !before(ms, hit?.li, s.to))
        return false;
      const row = table.get(s.id)!;
      // a school the aura does not reach
      if (
        row.schoolMask !== undefined &&
        hit?.school !== undefined &&
        (hit.school & row.schoolMask) === 0
      )
        return false;
      if (row.scope === "all") return true;
      if (ownerOf.get(srcGuid) === s.src) return true;
      if (s.src !== srcGuid) return false;
      // of its source's own spells, only the ones it names
      return (
        !row.sourceSpells ||
        hit?.spellId === undefined ||
        row.sourceSpells.has(hit.spellId)
      );
    });
    const key: string[] = [];
    const unresolved: string[] = [];
    let damageFactor = 1;
    for (const s of active) {
      const boosted = boostedAt(s, ms, hit?.li);
      const token = `${s.id}@${s.src}x${s.stacks}${boosted ? "+" : ""}`;
      key.push(token);
      const row = table.get(s.id)!;
      const factor = row.damageFactor;
      const supported = (row.damageFactorSourceSpells === undefined ||
        ownerOf.get(srcGuid) === s.src ||
        (hit?.spellId !== undefined && row.damageFactorSourceSpells.has(hit.spellId))) &&
        (row.damageFactorHolderSpecs === undefined ||
          (unit.spec !== undefined && row.damageFactorHolderSpecs.has(String(unit.spec))));
      // A single known proc has an independently measured factor. Leave
      // boosted, stacked or duplicate copies in the exact-state comparison.
      if (factor !== undefined && supported && !boosted && s.stacks === 1 &&
          !active.some((other) => other !== s && other.id === s.id)) {
        damageFactor *= factor;
      } else {
        unresolved.push(token);
      }
    }
    return {
      key: key.sort().join(","),
      normalizedKey: unresolved.sort().join(","),
      damageFactor,
    };
  };
}

export function edgeStateReader(
  unit: any,
  units: readonly any[],
  table: ReadonlyMap<string, IWallEdgeStateAura> = WALL_EDGE_STATE_AURAS,
): (ms: number, srcGuid: string, hit?: IEdgeHit) => string {
  const read = wallEdgeStates(unit, units, table);
  return (ms, srcGuid, hit) => read(ms, srcGuid, hit).key;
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

export interface IEdgeReading {
  edge: "open" | "close";
  /** the reduction the edge's components measure, as a fraction */
  reduction: number;
  /** distinct attacker | event | spell with a pair across the edge */
  components: number;
}

/** what an owned edge had to read, reading or not */
export interface IEdgeEvidence {
  edge: "open" | "close";
  /** distinct components with a pair across the edge */
  paired: number;
  /** of them within `TOLERANCE_PTS` of their median */
  agreeing: number;
}

/**
 * What the hits at each of a wall's edges measure — one reading per edge
 * that has `MIN_COMPONENTS` component ratios of which `AGREE_SHARE` agree,
 * never the two pooled (review 85-tk-L3-T247-1c #1: 32.7 % and 33.3 % at the
 * two edges of one wall averaged per component to 31.6 % and passed a
 * printed 25 %). `clean(ms)` says the instant lies outside every reduction;
 * `soleWall(ms)` that no other one is up inside the run; `which` names the
 * edges that are this line's own.
 */
export function edgeReadings(
  hits: readonly IWallHit[],
  run: readonly [number, number],
  soleWall: (ms: number) => boolean,
  clean: (ms: number) => boolean,
  which: { open: boolean; close: boolean } = { open: true, close: true },
  /** filled with every owned edge's evidence when given */
  evidence?: IEdgeEvidence[],
): IEdgeReading[] {
  const out: IEdgeReading[] = [];
  for (const [name, edge, insideAfter] of [
    ["open", run[0], true],
    ["close", run[1], false],
  ] as const) {
    if (!which[name]) continue;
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
    // the pair is made within one state; the vote is the spell's: one
    // attacker's one spell paired in two states is one component, not two
    // (review 1 #2: a70ff89c r6 passed on "4 components", all of them one
    // druid's Moonfire and Sunfire)
    const bySpell = new Map<string, number[]>();
    for (const [component, ins] of inside) {
      const outs = outside.get(component);
      if (!outs) continue;
      const a = median(ins);
      const b = median(outs);
      // a component the target's mitigation never touches measures nothing
      if (Math.abs(a - 1) < 1e-6 && Math.abs(b - 1) < 1e-6) continue;
      if (b > 0) {
        const spell = stateless(component);
        bySpell.set(spell, [...(bySpell.get(spell) ?? []), a / b]);
      }
    }
    const ratios = [...bySpell.values()].map(median);
    const mid = ratios.length ? median(ratios) : 0;
    const agreeing = ratios.filter(
      (r) => Math.abs(r - mid) * 100 <= TOLERANCE_PTS,
    ).length;
    evidence?.push({ edge: name, paired: ratios.length, agreeing });
    if (ratios.length < MIN_COMPONENTS) continue;
    if (agreeing < ratios.length * AGREE_SHARE) continue;
    out.push({ edge: name, reduction: 1 - mid, components: ratios.length });
  }
  return out;
}

export function run(ctx: IRoundCtx): void {
  const measuredRuns = new Set<string>();
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    const auras = nameToAuras.get(m[4]!);
    if (!auras) continue;
    const unit = m[3] ? ctx.unitOfPid(m[3]) : ctx.owner;
    if (!unit) continue;
    const printed = +m[5]!;
    const t = +m[1]! * 60 + +m[2]!;
    const at = ctx.start + t * 1000;
    // the printed name's id with a run on the unit at the line (T295)
    const found = auras.flatMap((aura) => {
      const wallIds = loggedIdsOf(aura);
      const wallRuns = runsOf(unit, wallIds, ctx.roundEndAt, true);
      // the application that opens in the printed second before one that
      // merely reaches into it (1c #4: a proc 0.8 s after the press's end)
      const logged =
        wallRuns.find(([a]) => a >= at && a < at + 1000) ??
        wallRuns.find(([a, b]) => b >= at && a < at + 1000);
      return logged ? [{ aura, wallIds, wallRuns, logged }] : [];
    })[0];
    if (!found) continue;
    const { aura, wallIds, wallRuns, logged } = found;
    // the wall the line describes ends with play (1c #3: a removal logged
    // 5 s after the round's end made a 1.6 s line look like a segment)
    const endedInPlay = logged[1] < ctx.roundEndAt;
    const run: [number, number] = [
      logged[0],
      Math.min(logged[1], ctx.roundEndAt),
    ];
    if (run[1] <= run[0]) continue;
    // a printed length that ends before the run does is one segment of it
    if (m[6] && run[1] - at - +m[6] * 1000 > SEGMENT_SLACK_MS + 1000) continue;
    // …and a line that starts inside a run (the press that refreshed a
    // proc) owns the run's end, not its opening (1c #5)
    // The printed length says where the line starts when the run ended in
    // play (1d #1: a proc at 138.178 s and its refresh at 138.990 s both
    // print 2:18; the 8.0 s line starts 8.0 s before the removal, 0.8 s
    // into the run). Otherwise the printed second does.
    const lineStart =
      m[6] && endedInPlay ? run[1] - +m[6] * 1000 : Math.min(at, run[0]);
    const ownsOpening =
      m[6] && endedInPlay
        ? lineStart - run[0] <= OPENING_SLACK_MS
        : at - run[0] <= SEGMENT_SLACK_MS;
    const runKey = `${unit.id}|${aura}|${run[0]}|${printed}`;
    if (measuredRuns.has(runKey)) continue;
    measuredRuns.add(runKey);
    const others = runsOf(
      unit,
      new Set([...REDUCTION_AURA_IDS].filter((id) => !wallIds.has(id))),
      ctx.roundEndAt,
    );
    const anyWall = [...others, ...wallRuns];
    const edgeState = wallEdgeStates(unit, ctx.units);
    const blockedComponents = new Set<string>();
    const hits: Array<IWallHit & { normalizedComponent: string; damageFactor: number }> = [];
    for (let li = 0; li < ctx.rawLines.length; li++) {
      const raw = ctx.rawLines[li]!;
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
      // nor is a share of another amount (a reflection, a pool's ticks)
      if (WALL_EDGE_DERIVED_DAMAGE_IDS.has(spellId)) continue;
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
      // one attacker's one spell in one state of everything else the
      // table knows to move a hit (`edgeStateReader`): a pair across the
      // edge differs by the wall only
      const school: number | undefined =
        (pl.damage?.school > 0 ? pl.damage.school : pl.spell?.spellSchool) ||
        undefined;
      const state = edgeState(ms, pl.base.srcGuid, { li, school, spellId });
      const spell = `${pl.base.srcGuid}|${pl.eventName.replace("_MISSED", "_DAMAGE")}|${spellId}`;
      const component = `${spell}|${state.key}`;
      if (!miss && pl.damage.blocked > 0) blockedComponents.add(component);
      hits.push({
        ms, component, ratio, ...(miss ? { fromMiss: true } : {}),
        normalizedComponent: `${spell}|${state.normalizedKey}`,
        damageFactor: state.damageFactor,
      });
    }
    const usable = hits.filter(
      // a miss row cannot say what was blocked
      (h) => !h.fromMiss || !blockedComponents.has(h.component),
    );
    const edgeArgs = [
      run,
      (ms: number) => !others.some(([a, b]) => ms >= a && ms <= b),
      (ms: number) => !anyWall.some(([a, b]) => ms >= a && ms <= b),
      { open: ownsOpening, close: endedInPlay },
    ] as const;
    const evidence: IEdgeEvidence[] = [];
    let readings = edgeReadings(usable, ...edgeArgs, evidence);
    if (readings.length === 0 && usable.some((h) => h.damageFactor !== 1)) {
      const blockedWhenNormalized = new Set(
        hits.filter((h) => blockedComponents.has(h.component)).map((h) => h.normalizedComponent),
      );
      readings = edgeReadings(
        usable
          .filter((h) => !h.fromMiss || !blockedWhenNormalized.has(h.normalizedComponent))
          .map((h) => ({ ...h, component: h.normalizedComponent, ratio: h.ratio / h.damageFactor })),
        ...edgeArgs,
      );
    }
    // what the hits would read with the states ignored: where that is a
    // verdict and the state split leaves none, the wall goes unjudged
    const pooled = edgeReadings(
      usable.map((h) => ({ ...h, component: stateless(h.component) })),
      ...edgeArgs,
    );
    const offOf = (rs: readonly IEdgeReading[]) =>
      rs.filter(
        (r) =>
          Math.abs(Math.round(r.reduction * 100) - printed) > TOLERANCE_PTS,
      );
    /** two edges that disagree about the print are no verdict */
    const disputed = (rs: readonly IEdgeReading[]) => {
      const n = offOf(rs).length;
      return n > 0 && n < rs.length;
    };
    const say = (rs: readonly IEdgeReading[]) =>
      rs
        .map(
          (r) =>
            `${Math.round(r.reduction * 100)}% at its ${r.edge === "open" ? "start" : "end"} (${r.components} components)`,
        )
        .join(", ");
    if (pooled.length > 0) {
      ctx.bump("talentWallStateUnread");
      // lost: no edge reads within one state, or (review 1 #7: fc0bed09
      // r4, 66 % and 50 % against a printed 50 %) the edges that do read
      // disagree about the print where the pooled ones did not
      const lost =
        readings.length === 0 || (disputed(readings) && !disputed(pooled));
      if (lost) {
        const why =
          readings.length > 0
            ? `within one state its edges disagree about the print: ${say(readings)}`
            : evidence.every((e) => e.paired === 0)
              ? "no pair of hits within one state of WALL_EDGE_STATE_AURAS"
              : `too few agreeing pairs within one state of WALL_EDGE_STATE_AURAS (${evidence
                  .map(
                    (e) =>
                      `${e.edge === "open" ? "start" : "end"}: ${e.agreeing} of ${e.paired} components agree`,
                  )
                  .join(
                    ", ",
                  )}; ${MIN_COMPONENTS} needed, ${AGREE_SHARE * 100}% of them agreeing)`;
        ctx.violate(
          "talentWallStateUnread",
          m[4]!,
          at,
          `${unit.name}#${aura}#${run[0]}`,
          `${unit.name} ${m[4]} printed ${printed}%: ${why}; across states ${say(pooled)} — not a reading`,
          line,
        );
      }
    }
    if (readings.length === 0) continue;
    const off = offOf(readings);
    if (disputed(readings)) continue;
    ctx.bump("talentWallPrinted");
    if (off.length === 0) continue;
    const words = say(off);
    ctx.violate(
      "talentWallPrinted",
      m[4]!,
      at,
      `${unit.name}#${aura}#${run[0]}`,
      `${unit.name} ${m[4]} printed ${printed}%, measured ${words}`,
      line,
    );
  }
}
