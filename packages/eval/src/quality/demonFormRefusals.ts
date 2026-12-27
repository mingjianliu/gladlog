/**
 * demonFormRefusals.ts — the log rows a line with the demon-form note must
 * stand on. The reading of the form is the producer's own
 * (`demonFormBegunBefore`, one predicate for one fact), so this proves what
 * a line says of a row — caster, spell, target, second, form — and never
 * that reading itself. Which row a line is about is the producer's too:
 * `pressImmuneMissRows` for a cast line, `missRowName` and the rendered
 * second for `[CC NOT LANDED]`. Kept out of `coverageManifest.ts`, which calls no
 * analysis reading at all.
 */
import { getEnglishSpellName } from "@gladlog/analysis";
import { isNotLandedControl } from "@gladlog/analysis/src/context/timelineSections/setup";
import { castsOfEffectAura } from "@gladlog/analysis/src/data/castEffectAuras";
import {
  missRowName,
  pressImmuneMissRows,
  pressOfMissRow,
} from "@gladlog/analysis/src/utils/castMissRows";
import {
  demonFormBegunBefore,
  type DemonFormName,
} from "@gladlog/analysis/src/utils/demonFormStart";
import { toRenderSecond } from "@gladlog/analysis/src/utils/renderGrid";
import {
  CombatUnitReaction,
  CombatUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import type { ParsedCombat } from "./coverageManifest";

/** One control row an enemy Demon Hunter's form had just made immune
 * (`demonFormBegunBefore`): what a line with the demon-form note must stand
 * on (`checkDemonFormStartNote`). */
export interface DemonFormRefusal {
  /** ms after the combat start */
  atMs: number;
  /** the player: a summon's row is its owner's */
  srcUnitName: string;
  destUnitName: string;
  /** English names a line can call it by: the row's own and its casts' */
  spellNames: string[];
  form: DemonFormName;
  /** a `[CC NOT LANDED]` line of its second is about this row: rows of one
   * control, caster, target and second print one line, about the first */
  ownLine: boolean;
  /** ms after the combat start of the presses whose cast line is about this
   * row: the first row that press was refused with on this target */
  castAtMs: number[];
}

/** Every `DemonFormRefusal` of the combat as given — for a prompt, the round
 * up to its end: a landing row after it is not in the prompt's log either. */
export function demonFormRefusals(combat: ParsedCombat): DemonFormRefusal[] {
  const units = Object.values(combat.units) as ICombatUnit[];
  const players = units.filter((u) => u.type === CombatUnitType.Player);
  const side = (reaction: CombatUnitReaction) =>
    players.filter((p) => p.reaction === reaction);
  const enemies = new Map(
    side(CombatUnitReaction.Hostile).map((e) => [e.id, e]),
  );
  type Miss = NonNullable<ICombatUnit["missesOut"]>[number];
  const sinceStart = (ms: number) => ms - combat.startTime;
  return side(CombatUnitReaction.Friendly)
    .flatMap((p) => {
      const sources = units.filter((u) => u.id === p.id || u.ownerId === p.id);
      const refused = (m: Miss) =>
        !!m.spellId &&
        m.missType === "IMMUNE" &&
        enemies.has(m.destUnitId) &&
        isNotLandedControl(m.spellId);
      const lineOf = (u: ICombatUnit, m: Miss) =>
        [
          m.destUnitId,
          missRowName(pressOfMissRow(u.spellCastEvents, m), m),
          toRenderSecond(sinceStart(m.timestamp) / 1000),
        ].join("|");
      const pressesOf = (m: Miss): number[] => {
        const misses = sources
          .flatMap((u) => u.missesOut ?? [])
          .sort((a, b) => a.timestamp - b.timestamp);
        return sources.flatMap((u) => {
          const casts = (u.spellCastEvents ?? []).filter(
            (c) =>
              c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS && !!c.spellId,
          );
          const applied = units.flatMap((x) =>
            (x.auraEvents ?? []).filter((a) => a.srcUnitId === u.id),
          );
          return casts
            .filter(
              (c) =>
                pressImmuneMissRows(
                  misses,
                  c.spellId!,
                  casts
                    .filter((x) => x.spellId === c.spellId)
                    .map((x) => x.timestamp),
                  c.timestamp,
                  c.destUnitId
                    ? { casts, destUnitId: c.destUnitId }
                    : undefined,
                  [...(u.damageOut ?? []), ...(u.healOut ?? [])],
                  applied,
                ).find((r) => r.destUnitId === m.destUnitId) === m,
            )
            .map((c) => sinceStart(c.timestamp));
        });
      };
      return sources.flatMap((u) => {
        const rows = (u.missesOut ?? []).filter(refused);
        const seen = new Set<string>();
        return rows.flatMap((m): DemonFormRefusal[] => {
          const key = lineOf(u, m);
          const ownLine =
            m.logLine?.event === LogEvent.SPELL_MISSED && !seen.has(key);
          if (ownLine) seen.add(key);
          const target = enemies.get(m.destUnitId)!;
          const form = demonFormBegunBefore(target, m);
          if (!form) return [];
          const names = [m.spellId!, ...castsOfEffectAura(m.spellId!)].map(
            (id) =>
              getEnglishSpellName(
                id,
                id === m.spellId ? (m.spellName ?? "") : "",
              ),
          );
          return [
            {
              atMs: sinceStart(m.timestamp),
              srcUnitName: p.name,
              destUnitName: target.name,
              spellNames: [...new Set(names.filter(Boolean))],
              form,
              ownLine,
              castAtMs: pressesOf(m),
            },
          ];
        });
      });
    })
    .sort((a, b) => a.atMs - b.atMs);
}
