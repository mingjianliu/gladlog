/**
 * Pipeline T407 (GH #173.53; foreman ruling 2026-11-30, option A): which rows
 * say a hard-cast bolt reached its target — the one reading of `landed` for
 * the `[ENEMY HARD CAST]` line (`hardCastResultOf`) and its gate
 * (`fact2Scan.ts` `hardCastLanded`).
 */
import type { ICombatUnit } from "@gladlog/parser-compat";

import { REFLECT_DIRECT_RETURN_MS } from "../context/spellOutcomeLines";
import { landedHitRows } from "../data/talentScriptedCooldowns";
import { isCountedReflectRow } from "./castMissRows";

export interface HardCastImpact {
  destUnitId: string;
  ms: number;
  /** the row's place in the log, for same-millisecond throw order */
  lineIndex: number;
}

/**
 * The caster's rows of the bolt's cast id that reached a target, in log
 * order:
 *  - its landed hits (`landedHitRows`: a SPELL_DAMAGE, or a SPELL_MISSED
 *    ABSORB — a hit a shield ate whole);
 *  - an absorb-only impact: a SPELL_ABSORBED of that id from the caster on a
 *    unit (its `absorbsIn`, attacker-keyed) with no landed hit of it there
 *    within 1 ms (1d890654 r6 0:28: a Chaos Bolt a Guardian Spirit death-save
 *    ate logged two SPELL_ABSORBED rows and nothing else). This counts here
 *    and not in `landedHitRows`: a cooldown trigger needs the hit's damage,
 *    `landed` only that the bolt reached its target.
 * By id, never by name: a summon's same-named spell (Overfiend Chaos Bolt
 * 434589, Pyroblast 450461) merged into its owner's rows is not the bolt
 * (a9c2deb9 r6 1:23).
 * Without a reflected return: the first such row on a unit inside
 * `REFLECT_DIRECT_RETURN_MS` after that unit's own bolt was reflected by the
 * caster (a counted REFLECT row, `isCountedReflectRow`) is that bolt coming
 * back under the reflector's name, not the caster's (74b8b3ce 5:00: a Nether
 * Ward return 0.94 s after the REFLECT, 345 ms after the caster's own
 * completion, read as its bolt `landed`).
 */
export function hardCastLandedImpacts(
  caster: Pick<ICombatUnit, "id" | "damageOut"> &
    Partial<Pick<ICombatUnit, "missesOut">>,
  castId: string,
  units: ReadonlyArray<
    Pick<ICombatUnit, "id"> &
      Partial<Pick<ICombatUnit, "absorbsIn" | "missesOut">>
  >,
): HardCastImpact[] {
  const hits: HardCastImpact[] = landedHitRows(caster, [castId])
    .filter((d) => !!d.destUnitId)
    .map((d) => ({
      destUnitId: d.destUnitId!,
      ms: d.logLine.timestamp,
      lineIndex: d.logLine.lineIndex ?? 0,
    }));
  const absorbOnly: HardCastImpact[] = [];
  for (const u of units)
    for (const a of u.absorbsIn ?? []) {
      if (a.attackerId !== caster.id || a.attackSpellId !== castId) continue;
      const ms = a.logLine?.timestamp ?? a.timestamp;
      if (
        hits.some((h) => h.destUnitId === u.id && Math.abs(h.ms - ms) <= 1) ||
        absorbOnly.some((h) => h.destUnitId === u.id && h.ms === ms)
      )
        continue;
      absorbOnly.push({
        destUnitId: u.id,
        ms,
        lineIndex: a.logLine?.lineIndex ?? 0,
      });
    }
  const rows = [...hits, ...absorbOnly].sort(
    (a, b) => a.ms - b.ms || a.lineIndex - b.lineIndex,
  );
  // each counted reflect of a unit's bolt by the caster takes the first row
  // on that unit after it, inside the return's flight
  const returned = new Set<HardCastImpact>();
  for (const u of units) {
    const reflects = (u.missesOut ?? [])
      .filter(
        (m) =>
          isCountedReflectRow(m) &&
          m.spellId === castId &&
          m.destUnitId === caster.id,
      )
      .map((m) => m.logLine?.timestamp ?? m.timestamp)
      .sort((a, b) => a - b);
    for (const r of reflects) {
      const back = rows.find(
        (x) =>
          x.destUnitId === u.id &&
          !returned.has(x) &&
          x.ms >= r &&
          x.ms - r <= REFLECT_DIRECT_RETURN_MS,
      );
      if (back) returned.add(back);
    }
  }
  return rows.filter((x) => !returned.has(x));
}
