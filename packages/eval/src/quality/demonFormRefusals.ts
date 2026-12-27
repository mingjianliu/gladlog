/**
 * demonFormRefusals.ts — the log rows a line with the demon-form note must
 * stand on. The reading of the form is the producer's own
 * (`demonFormBegunBefore`, one predicate for one fact), so this proves what
 * a line says of a row — caster, spell, target, second, form — and never
 * that reading itself. Kept out of `coverageManifest.ts`, which calls no
 * analysis reading at all.
 */
import { getEnglishSpellName } from "@gladlog/analysis";
import { isNotLandedControl } from "@gladlog/analysis/src/context/timelineSections/setup";
import { castsOfEffectAura } from "@gladlog/analysis/src/data/castEffectAuras";
import {
  demonFormBegunBefore,
  type DemonFormName,
} from "@gladlog/analysis/src/utils/demonFormStart";
import {
  CombatUnitReaction,
  CombatUnitType,
  type ICombatUnit,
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
  return side(CombatUnitReaction.Friendly)
    .flatMap((p) =>
      units
        .filter((u) => u.id === p.id || u.ownerId === p.id)
        .flatMap((u) => u.missesOut ?? [])
        .flatMap((m) => {
          const target = enemies.get(m.destUnitId);
          if (!target || m.missType !== "IMMUNE" || !m.spellId) return [];
          const form = isNotLandedControl(m.spellId)
            ? demonFormBegunBefore(target, m)
            : undefined;
          if (!form) return [];
          const names = [m.spellId, ...castsOfEffectAura(m.spellId)].map((id) =>
            getEnglishSpellName(
              id,
              id === m.spellId ? (m.spellName ?? "") : "",
            ),
          );
          return [
            {
              atMs: m.timestamp - combat.startTime,
              srcUnitName: p.name,
              destUnitName: target.name,
              spellNames: [...new Set(names.filter(Boolean))],
              form,
            },
          ];
        }),
    )
    .sort((a, b) => a.atMs - b.atMs);
}
