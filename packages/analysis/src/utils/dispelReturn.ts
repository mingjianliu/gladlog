import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { BACKLASH_DEBUFF_OF } from "../data/backlashCc";
import { dropAuraRebroadcasts } from "./auraRebroadcast";
import { type ISendBackDispel, roundDispelRows } from "./cooldowns";

/**
 * Pipeline T675 (user ruling R235, 2026-12-12): how far apart the returned
 * copy's self-APPLIED row and the SPELL_DISPEL that sent it back can lie.
 * Observed: 0 ms (1215 820bc81e r6 01:20:06.411, Fortifying Brew's dispel of
 * Unstable Affliction; e34064e8 19:50:32.221, Reverse Magic) and 24 ms
 * (e34064e8 19:45:19.380 → .404, a Reverse Magic "Not yet recovered" row
 * between), the copy logged first both times.
 */
export const DISPEL_RETURN_PAIR_MS = 100;
/** How far the copy's REMOVED off the dispelled unit can lie from the
 * SPELL_DISPEL row: 0 ms in 820bc81e / e34064e8, 1 ms in 605 a8816095 r4
 * 18:39:06.052 → .053 (codex 85-tk-L22-T675-1 #1). */
export const DISPEL_REMOVED_PAIR_MS = 50;

/** One copy of a unit's own debuff a dispel sent back onto it. */
export interface IDispelReturnedRun {
  spellId: string;
  casterId: string;
  fromMs: number;
  /** the copy's REMOVED on the caster, or Infinity when none was logged */
  toMs: number;
  /** the dispel row that returned it */
  dispel: ISendBackDispel;
}

type ReturnUnits = ReadonlyArray<
  Pick<ICombatUnit, "id" | "actionOut"> & Partial<Pick<ICombatUnit, "auraEvents">>
>;

const RUNS = new WeakMap<
  object,
  { n: number; runs: ReadonlyMap<string, IDispelReturnedRun[]> }
>();
/** the rows the answer was read from: a row appended to any unit's lists
 * is read again (codex 85-tk-L22-T675-1 #5) */
const rowCount = (units: ReturnUnits): number =>
  units.reduce(
    (n, u) => n + (u.auraEvents?.length ?? 0) + (u.actionOut?.length ?? 0),
    units.length,
  );

/**
 * Every copy of a unit's own debuff that a dispel sent back onto it, by
 * caster id. The log writes the returned copy as a self-sourced,
 * self-targeted APPLIED of the debuff on its caster, next to the
 * SPELL_DISPEL of that debuff off another unit (the dispeller is that row's
 * source; Reverse Magic 205604, Fortifying Brew 115203); the copy taken off
 * that unit is REMOVED there with the caster as its source, in the dispel's
 * millisecond. Row facts (1215 820bc81e r6, e34064e8 r1 / r4):
 *  - the self-APPLIED comes first, 0–24 ms before the dispel row
 *    (`DISPEL_RETURN_PAIR_MS`), the REMOVED off the dispelled unit 0–1 ms
 *    from it (`DISPEL_REMOVED_PAIR_MS`);
 *  - one dispel row per copy; two casters' copies off one unit in one ms
 *    are two dispel rows and two REMOVED rows, each REMOVED naming its
 *    copy's caster — so a dispel pairs with a caster only where the unit it
 *    was taken off logs a REMOVED of the debuff by that caster at the
 *    dispel's ms (e34064e8 19:50:32.221: Papertrails' copy was dispelled
 *    and not returned, Fiberoptx's came back);
 *  - the copy runs to its own REMOVED on the caster.
 * The nearest such dispel wins. A dispel backlash (`BACKLASH_DEBUFF_OF`)
 * is the dispeller's own entry and never a returned copy (R126).
 * `units` = the round's units (`combat.units` values).
 */
export function dispelReturnedRuns(
  units: ReturnUnits | undefined,
): ReadonlyMap<string, IDispelReturnedRun[]> {
  if (!units) return new Map();
  const n = rowCount(units);
  const memo = RUNS.get(units);
  if (memo && memo.n === n) return memo.runs;
  const out = new Map<string, IDispelReturnedRun[]>();
  const dispels = roundDispelRows(units);
  if (dispels.length > 0) {
    const byId = new Map(units.map((u) => [u.id, u]));
    for (const u of units) {
      const own = (u.auraEvents ?? []).filter(
        (a) =>
          a.auraType === "DEBUFF" &&
          !!a.spellId &&
          a.srcUnitId === u.id &&
          a.destUnitId === u.id &&
          !BACKLASH_DEBUFF_OF.has(String(a.spellId)),
      );
      if (own.length === 0) continue;
      const kept = new Set(dropAuraRebroadcasts(own));
      const open = new Map<string, IDispelReturnedRun>();
      for (const a of own) {
        const id = String(a.spellId);
        const t = a.logLine.timestamp;
        const ev = a.logLine.event;
        const run = open.get(id);
        if (!kept.has(a)) continue;
        if (ev === LogEvent.SPELL_AURA_REMOVED) {
          if (run) {
            run.toMs = t;
            open.delete(id);
          }
          continue;
        }
        if (ev !== LogEvent.SPELL_AURA_APPLIED) continue;
        let best: ISendBackDispel | undefined;
        for (const d of dispels) {
          if (d.spellId !== id || d.destId === u.id) continue;
          if (Math.abs(d.ms - t) > DISPEL_RETURN_PAIR_MS) continue;
          const from = byId.get(d.destId);
          if (
            from?.auraEvents &&
            !from.auraEvents.some(
              (r) =>
                r.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
                String(r.spellId) === id &&
                r.srcUnitId === u.id &&
                Math.abs(r.logLine.timestamp - d.ms) <= DISPEL_REMOVED_PAIR_MS,
            )
          )
            continue;
          if (!best || Math.abs(d.ms - t) < Math.abs(best.ms - t)) best = d;
        }
        // an APPLIED with the run still open and no dispel of its own is the
        // copy re-stated, the run going on (codex 85-tk-L22-T675-1 #3); one
        // a new dispel sent back starts a run of its own
        if (!best) continue;
        if (run) {
          run.toMs = t - 1;
          open.delete(id);
        }
        const r: IDispelReturnedRun = {
          spellId: id,
          casterId: u.id,
          fromMs: t,
          toMs: Infinity,
          dispel: best,
        };
        const list = out.get(u.id) ?? [];
        list.push(r);
        out.set(u.id, list);
        open.set(id, r);
      }
    }
  }
  RUNS.set(units, { n, runs: out });
  return out;
}

/** The returned copy of `spellId` running on `casterId` at `atMs` (a tick
 * at the copy's REMOVED millisecond still counts), or undefined. */
export function dispelReturnedRunAt(
  runs: ReadonlyMap<string, readonly IDispelReturnedRun[]>,
  casterId: string,
  spellId: string | undefined,
  atMs: number,
): IDispelReturnedRun | undefined {
  if (!spellId) return undefined;
  return runs
    .get(casterId)
    ?.find((r) => r.spellId === spellId && r.fromMs <= atMs && atMs <= r.toMs);
}
