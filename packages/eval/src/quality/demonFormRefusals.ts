/**
 * demonFormRefusals.ts — the log rows a line with the demon-form note must
 * stand on. The reading of the form is the producer's own
 * (`demonFormBegunBefore`, one predicate for one fact), so this proves what
 * a line says of a row — caster, spell, target, second, form — and never
 * that reading itself. Which row a line is about is the producer's too:
 * `pressImmuneMissRows` for a cast line; for `[CC NOT LANDED]`, the first row
 * of its name and second that no cast line states (`missRowStatedBy`). Kept
 * out of `coverageManifest.ts`, which calls no analysis reading at all.
 */
import { getEnglishSpellName } from "@gladlog/analysis";
import {
  isNotLandedControl,
  refusedControlBehindTag,
} from "@gladlog/analysis/src/context/timelineSections/setup";
import {
  castAndEffectIds,
  castsOfEffectAura,
} from "@gladlog/analysis/src/data/castEffectAuras";
import {
  CAST_MISS_LEAD_MS,
  CONTROL_FAILED_MISS_TYPES,
  missBelongsToCast,
  missRowName,
  pressImmuneMissRows,
  pressImmuneRowsLandedAgain,
  pressOfMissRow,
} from "@gladlog/analysis/src/utils/castMissRows";
import {
  demonFormBegunBefore,
  type DemonFormName,
} from "@gladlog/analysis/src/utils/demonFormStart";
import {
  CombatUnitReaction,
  CombatUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import type { ParsedCombat } from "./coverageManifest";

/** One failed row of ours on an enemy Demon Hunter: a control its form had
 * just made immune (`form`), which a line with the demon-form note must stand
 * on, or a row beside one, which decides what row a line is about. */
export interface DemonFormRefusal {
  /** ms after the combat start */
  atMs: number;
  /** the unit of the row, and the player a line names: a summon's owner */
  srcUnitId: string;
  srcUnitName: string;
  destUnitId: string;
  destUnitName: string;
  spellId: string;
  spellName: string;
  missType: string;
  /** a row `[CC NOT LANDED]` may be about (`isNotLandedControl`) */
  control: boolean;
  /** what that line calls it (`missRowName`) */
  lineName: string;
  /** English names a cast line can call it by: its own and its casts' */
  spellNames: string[];
  form?: DemonFormName;
  /** ms after the combat start of the presses whose cast line states this
   * row: for an IMMUNE, the first row that press was refused with here */
  castAtMs: number[];
  /** … and of the presses whose cast line states another row, no control, and
   * whose note reads this one (`refusedControlBehindTag`) */
  noteCastAtMs?: number[];
  /** those presses print no tag for it: the control's own aura had landed
   * there before (`pressImmuneRowsLandedAgain`) */
  untagged?: true;
}

/** Rows this near a noted one can share its rendered second, or be the twin
 * of a row that does. */
const BESIDE_MS = 1000 + CAST_MISS_LEAD_MS;

/** Every `DemonFormRefusal` of the combat as given, in log order — for a
 * prompt, the round up to its end: a landing row after it is not in the
 * prompt's log either. */
export function demonFormRefusals(combat: ParsedCombat): DemonFormRefusal[] {
  const units = Object.values(combat.units) as ICombatUnit[];
  const players = units.filter((u) => u.type === CombatUnitType.Player);
  const side = (reaction: CombatUnitReaction) =>
    players.filter((p) => p.reaction === reaction);
  const enemies = new Map(
    side(CombatUnitReaction.Hostile).map((e) => [e.id, e]),
  );
  type Miss = NonNullable<ICombatUnit["missesOut"]>[number];
  const formOf = (m: Miss): DemonFormName | undefined =>
    m.missType === "IMMUNE" && isNotLandedControl(m.spellId!)
      ? demonFormBegunBefore(enemies.get(m.destUnitId)!, m)
      : undefined;
  const sinceStart = (ms: number) => ms - combat.startTime;

  return side(CombatUnitReaction.Friendly)
    .flatMap((p) => {
      const sources = units.filter((u) => u.id === p.id || u.ownerId === p.id);
      const failed = sources
        .flatMap((u) => u.missesOut ?? [])
        .filter(
          (m) =>
            m.logLine?.event === LogEvent.SPELL_MISSED &&
            !!m.spellId &&
            CONTROL_FAILED_MISS_TYPES.has(m.missType) &&
            enemies.has(m.destUnitId),
        )
        .sort((a, b) => a.timestamp - b.timestamp);
      const met = failed.filter(formOf);
      return failed
        .filter((m) =>
          met.some((f) => Math.abs(f.timestamp - m.timestamp) <= BESIDE_MS),
        )
        .map((m): DemonFormRefusal => {
          const presses = pressesStating(m, sources, units, combat.startTime);
          const own = getEnglishSpellName(m.spellId!, m.spellName ?? "");
          const casts = castsOfEffectAura(m.spellId!).map((id) =>
            getEnglishSpellName(id, ""),
          );
          const form = formOf(m);
          return {
            atMs: sinceStart(m.timestamp),
            srcUnitId: m.srcUnitId,
            srcUnitName: p.name,
            destUnitId: m.destUnitId,
            destUnitName: enemies.get(m.destUnitId)!.name,
            spellId: m.spellId!,
            spellName: m.spellName ?? "",
            missType: m.missType,
            control: isNotLandedControl(m.spellId!),
            lineName: missRowName(
              pressOfMissRow(
                sources.find((u) => u.id === m.srcUnitId)?.spellCastEvents,
                m,
              ),
              m,
            ),
            spellNames: [...new Set([own, ...casts].filter(Boolean))],
            ...(form ? { form } : {}),
            castAtMs: presses.at.map(sinceStart),
            ...(presses.noteAt.length > 0
              ? { noteCastAtMs: presses.noteAt.map(sinceStart) }
              : {}),
            ...(presses.untagged ? { untagged: true as const } : {}),
          };
        });
    })
    .sort((a, b) => a.atMs - b.atMs);
}

/** The presses of a player and its summons whose cast line states `miss` —
 * the producer's readings (`ccImmuneTagFor`, `ccMissTagFor`). */
function pressesStating(
  miss: NonNullable<ICombatUnit["missesOut"]>[number],
  sources: readonly ICombatUnit[],
  units: readonly ICombatUnit[],
  startMs: number,
): { at: number[]; noteAt: number[]; untagged: boolean } {
  const misses = sources
    .flatMap((u) => u.missesOut ?? [])
    .sort((a, b) => a.timestamp - b.timestamp);
  let untagged = false;
  const noteAt: number[] = [];
  const at = sources.flatMap((u) => {
    const casts = (u.spellCastEvents ?? []).filter(
      (c) => c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS && !!c.spellId,
    );
    const applied = units.flatMap((x) =>
      (x.auraEvents ?? []).filter((a) => a.srcUnitId === u.id),
    );
    return casts
      .filter((c) => {
        const times = casts
          .filter((x) => x.spellId === c.spellId)
          .map((x) => x.timestamp);
        if (miss.missType !== "IMMUNE")
          return (
            castAndEffectIds(c.spellId!).has(miss.spellId!) &&
            missBelongsToCast(times, c.timestamp, miss.timestamp)
          );
        const followUp = c.destUnitId
          ? { casts, destUnitId: c.destUnitId }
          : undefined;
        const now = pressImmuneMissRows(
          misses,
          c.spellId!,
          times,
          c.timestamp,
          followUp,
          [...(u.damageOut ?? []), ...(u.healOut ?? [])],
          applied,
        );
        const again = pressImmuneRowsLandedAgain(
          misses,
          c.spellId!,
          times,
          c.timestamp,
          followUp,
          applied,
        );
        const rows = again.length
          ? misses.filter((m) => now.includes(m) || again.includes(m))
          : now;
        const first = rows.find((r) => r.destUnitId === miss.destUnitId);
        if (first !== miss) {
          if (
            first &&
            now.includes(first) &&
            refusedControlBehindTag(now, first, startMs) === miss
          )
            noteAt.push(c.timestamp);
          return false;
        }
        untagged ||= again.includes(miss);
        return true;
      })
      .map((c) => c.timestamp);
  });
  return { at, noteAt, untagged };
}
