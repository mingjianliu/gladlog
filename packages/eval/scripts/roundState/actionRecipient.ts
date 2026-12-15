import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import {
  SCHOOL_ALL_MAGIC,
  SCHOOL_PHYSICAL,
} from "@gladlog/analysis/src/data/spellSchools";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { oppressingRoarOnAtMs } from "@gladlog/analysis/src/utils/ccBreakAnalysis";
import { ccFullDurationForApplication } from "@gladlog/analysis/src/utils/ccDuration";
import { TIME_STOP_AURA_IDS } from "@gladlog/analysis/src/utils/offListPress";
import type { ICombatUnit, ISpellEvent } from "@gladlog/parser-compat";

// Mind Control changes allegiance. For banishes use the *aura's* school
// mask and hostility. This separates Detainment / Diamond Ice from their
// ordinary variants without treating Divine Shield as an enemy control.
export const recipientControlIds = [
  "605",
  // Friendly stasis can also make an ally immune to the heal even
  // when the caster succeeded. Unlike a banish it uses the buff clock.
  ...TIME_STOP_AURA_IDS,
  ...[...ccSpellIds].filter((id) => {
    const profile = abilityProfile(id);
    return (
      profile.hitsEnemy &&
      profile.immuneSchools === (SCHOOL_PHYSICAL | SCHOOL_ALL_MAGIC)
    );
  }),
];

/** A missing removal must not leave the recipient uncertain all round.
 * Only price lengthening that was already visible when the control landed.
 * Ignoring shortening and DR gives a ceiling, never a confirmed duration. */
export function recipientControlMayRemain(
  target: ICombatUnit,
  caster: ICombatUnit | undefined,
  effect: string,
  row: ISpellEvent,
  ms: number,
) {
  if (row.timestamp === ms) return true;
  const loadout = caster && { ...caster, spellCastEvents: [], auraEvents: [] };
  const ceiling = TIME_STOP_AURA_IDS.has(effect)
    ? buffFullDurationForCaster(effect, loadout, row.timestamp)
    : ccFullDurationForApplication(effect, loadout, {
        roar: oppressingRoarOnAtMs(target, effect, row.timestamp),
        prismaticBarrier: false,
      });
  return ceiling === undefined || ms - row.timestamp <= ceiling * 1000;
}
