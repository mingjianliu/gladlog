/**
 * earlierRounds.ts — a press in an earlier round of the same lobby as proof
 * that the player HAS the button (a Solo Shuffle logs six rounds of one
 * lobby). Off by default, behind its own switch
 * (`ACTION_STACK_FLAGS.earlierRounds`), and it proves nothing else: every
 * round resets the cooldowns, so when the button was ready is still this
 * round's own evidence (`foeOpening.ts`).
 *
 * A press counts only
 *  - from a round that had ended before this one's gate, and
 *  - when the player's roster row of this round is the one they pressed it
 *    under: spec, talents, PvP talents and gear all the same, so whatever gave
 *    them the button then is still there.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";

import { OVERRIDE_VARIANTS_GENERATED } from "../data/overrideVariantsGenerated";
import { isNoPlayerPressRow } from "../utils/pressRow";

/** Carried by the round itself (a key no JSON writes), so every copy the
 * analysis makes of it — its cut at the first death, and by a rule of its own
 * the one at an asked instant (`roundPrefix.ts`) — still has it. */
export const EARLIER: unique symbol = Symbol("earlier rounds");
export type WithEarlier = { [EARLIER]?: readonly AtomicArenaCombat[] };

/** The round, told which rounds of its lobby there are. */
export const withEarlierRounds = <C extends AtomicArenaCombat>(
  combat: C,
  lobby: readonly AtomicArenaCombat[],
): C => ({
  ...combat,
  [EARLIER]: lobby.filter((r) => r.endTime <= combat.startTime),
});

const kits = new WeakMap<object, string>();
function kitOf(unit: ICombatUnit): string | undefined {
  const { info } = unit;
  if (!info?.talents?.length) return undefined;
  let kit = kits.get(info);
  if (kit === undefined) {
    const sorted = (rows: readonly unknown[] | undefined) =>
      (rows ?? []).map((r) => JSON.stringify(r)).sort();
    kit = JSON.stringify([
      unit.spec,
      sorted(info.talents),
      sorted(info.pvpTalents),
      sorted(info.equipment?.map((e) => e.id)),
    ]);
    kits.set(info, kit);
  }
  return kit;
}

const pressed = new WeakMap<ICombatUnit, ReadonlySet<string>>();
/** What the player pressed themselves in a round. */
function pressedIds(unit: ICombatUnit): ReadonlySet<string> {
  let ids = pressed.get(unit);
  if (!ids) {
    const own = unit.spellCastEvents.filter(
      (r) =>
        r.srcUnitId === unit.id &&
        r.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    );
    ids = new Set(
      own.filter((r) => !isNoPlayerPressRow(r, own)).map((r) => r.spellId!),
    );
    pressed.set(unit, ids);
  }
  return ids;
}

export function pressedInEarlierRound(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  spellId: string,
): boolean {
  // a form another button takes for a while is no button of its own
  if (OVERRIDE_VARIANTS_GENERATED[spellId]) return false;
  const kit = kitOf(unit);
  if (!kit) return false;
  return ((combat as WithEarlier)[EARLIER] ?? []).some((round) => {
    const then = round.units[unit.id];
    return !!then && kitOf(then) === kit && pressedIds(then).has(spellId);
  });
}
