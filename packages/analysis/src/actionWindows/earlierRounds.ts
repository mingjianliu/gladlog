/**
 * earlierRounds.ts — a press in an earlier round of the same lobby as proof
 * that the player HAS the button (a Solo Shuffle logs six rounds of one
 * lobby). Off by default, behind its own switch
 * (`ACTION_STACK_FLAGS.earlierRounds`), and it proves nothing else: every
 * round resets the cooldowns, so when the button was ready is still this
 * round's own evidence (`foeOpening.ts`).
 *
 * A press counts only
 *  - from a round of the same lobby logged before this one, with every round
 *    between them in time order too: a clock that ran back says nothing of
 *    which came first;
 *  - inside that round's own bounds;
 *  - when the player's roster row of this round is the one they pressed it
 *    under: spec, talents, PvP talents and gear all readable and all the same,
 *    so whatever gave them the button then is still there. One that cannot be
 *    read may be the one that gave it: then nothing is shown;
 *  - of a button whose clock is its own. A racial that breaks a control and
 *    the PvP trinket share a lockout this proof does not follow.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";

import { OVERRIDE_VARIANTS_GENERATED } from "../data/overrideVariantsGenerated";
import { SHARED_CD_RACIAL_SPELL_IDS } from "../data/racialAbilities";
import { isNoPlayerPressRow } from "../utils/pressRow";
import { MEDALLION_SPELL_ID } from "../utils/pvpTrinketUses";
import {
  choiceSelectionsResolved,
  isLoadoutFullyResolved,
  talentsOf,
} from "../utils/talents";

/** Carried by the round itself (a key no JSON writes), so every copy the
 * analysis makes of it — its cut at the first death, and by a rule of its own
 * the one at an asked instant (`roundPrefix.ts`) — still has it. */
export const EARLIER: unique symbol = Symbol("earlier rounds");
export type WithEarlier = { [EARLIER]?: readonly AtomicArenaCombat[] };

/** The `at`-th round of a lobby, told the rounds before it. `lobby`: the rounds
 * of ONE lobby in log order (the parser's shuffle), never those of a file. */
export function withEarlierRounds<C extends AtomicArenaCombat>(
  lobby: readonly C[],
  at: number,
): C {
  const earlier: C[] = [];
  let next = lobby[at]!;
  for (let i = at - 1; i >= 0; i--) {
    const round = lobby[i]!;
    if (!(round.startTime < round.endTime && round.endTime <= next.startTime))
      break;
    earlier.push(round);
    next = round;
  }
  return { ...lobby[at]!, [EARLIER]: earlier };
}

const kits = new WeakMap<ICombatUnit, string | null>();
/** What the roster row says the player brought, or null where part of it is
 * not there to be read. */
function kitOf(unit: ICombatUnit): string | null {
  let kit = kits.get(unit);
  if (kit !== undefined) return kit;
  const { info } = unit;
  const spec = Number(unit.spec);
  const talents = talentsOf(unit);
  const sorted = (rows: readonly unknown[]) =>
    rows.map((r) => JSON.stringify(r)).sort();
  kit =
    talents?.length &&
    isLoadoutFullyResolved(spec, talents) &&
    choiceSelectionsResolved(spec, talents) &&
    info?.pvpTalents &&
    info.equipment?.length
      ? JSON.stringify([
          unit.spec,
          sorted(talents),
          sorted(info.pvpTalents),
          sorted(info.equipment.map((e) => e.id)),
        ])
      : null;
  kits.set(unit, kit);
  return kit;
}

const pressed = new WeakMap<ICombatUnit, ReadonlySet<string>>();
/** What the player pressed themselves in a round. */
function pressedIds(
  { startTime, endTime }: AtomicArenaCombat,
  unit: ICombatUnit,
): ReadonlySet<string> {
  let ids = pressed.get(unit);
  if (!ids) {
    const own = unit.spellCastEvents.filter(
      (r) =>
        r.srcUnitId === unit.id &&
        r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        r.logLine.timestamp >= startTime &&
        r.logLine.timestamp <= endTime,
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
  if (SHARED_CD_RACIAL_SPELL_IDS.has(spellId) || spellId === MEDALLION_SPELL_ID)
    return false;
  const kit = kitOf(unit);
  if (kit === null) return false;
  return ((combat as WithEarlier)[EARLIER] ?? []).some((round) => {
    const then = round.units[unit.id];
    return (
      !!then && kitOf(then) === kit && pressedIds(round, then).has(spellId)
    );
  });
}
