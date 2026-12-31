/**
 * petPresses.ts — the round as the action stack reads it: a save the owner's
 * controlled pet logged as its own spell is one ordinary press row of the
 * owner's, for either side alike (ruling 2026-12-30 ④).
 *
 * Which pet casts are such a press, and who they went to, is
 * `petPressedSaveRows` (T549) — the cooldown ledger reads the same rows. Here
 * they are only re-keyed to the owner (`srcUnitId`) and put among its casts at
 * the pet row's own instant and log line, so nothing behind it needs to know.
 *
 * A press both units logged is the earlier of its two rows: the spend is known
 * from then on, and a query between the two may not read the later one. The
 * later one is left out (one press). Where the pet's button row names the pet
 * itself its target is the effect row's, up to 50 ms later — whom it went to,
 * never whether it went out.
 */
import { type AtomicArenaCombat, LogEvent } from "@gladlog/parser-compat";

import { ENEMY_ONLY_SAVE_IDS } from "../data/spellIdLists";
import {
  isPetPressTwin,
  logOrder,
  petPressedSaveRows,
} from "./petPressedSaves";

const rounds = new WeakMap<AtomicArenaCombat, AtomicArenaCombat>();

/** The round with each pet-logged press among its owner's casts, in log
 * order. The same round when it has none; a round already read stays itself. */
export function withPetPresses<C extends AtomicArenaCombat>(combat: C): C {
  const known = rounds.get(combat);
  if (known) return known as C;
  let units: AtomicArenaCombat["units"] | undefined;
  for (const [id, unit] of Object.entries(combat.units)) {
    if (!unit.info) continue;
    const rows = petPressedSaveRows(unit, ENEMY_ONLY_SAVE_IDS, {
      firstRow: true,
    }).map((row) => ({
      ...row,
      srcUnitId: unit.id,
      srcUnitName: unit.name,
    }));
    if (!rows.length) continue;
    units ??= { ...combat.units };
    units[id] = {
      ...unit,
      spellCastEvents: [
        ...unit.spellCastEvents.filter(
          (own) =>
            own.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
            !rows.some(
              (pet) => pet.spellId === own.spellId && isPetPressTwin(own, pet),
            ),
        ),
        ...rows,
      ].sort(logOrder),
    };
  }
  const read = units ? { ...combat, units } : combat;
  rounds.set(combat, read);
  rounds.set(read, read);
  return read;
}
