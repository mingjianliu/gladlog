/**
 * petPresses.ts — a save the owner's controlled pet casts as its own spell is
 * the owner's press of that save.
 *
 * Master's Call is logged as the pet's 53271, with no row of the hunter's
 * 272682: a reader keyed on the hunter's casts saw a button never pressed
 * (T549, GH #268 E1; bdce91c4 0:50.709 and 3:46.535). Ruling 2026-12-30 (④):
 * the action stack counts it as one successful press, for either side alike.
 *
 * The pairing is 0.3.2's (`petPressedSaves.ts`): the pet's cast and the
 * owner's save share a DB2 effect aura (`effectAurasOfCast`: 53271 → 54216 /
 * 62305, 272682 → 54216 / 62305); the pet cast has a cooldown of its own (the
 * button, not the effect sub-spells the same press logs as casts); the caster
 * is a controlled pet, not a totem or a guardian; and a pet cast within
 * `SAVE_CAST_AURA_PAIR_S` of the owner's own row of the save is that press
 * logged twice.
 *
 * It is done once, on the units a round hands to the stack
 * (`withPetPresses`): every reader behind it sees one ordinary press row,
 * at the pet row's own instant and log line.
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";

import { effectAurasOfCast } from "../data/castEffectAuras";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "../data/spellEffectData";
import { ENEMY_ONLY_SAVE_IDS } from "../data/spellIdLists";
import { SAVE_CAST_AURA_PAIR_S } from "./auraIntervals";
import { isControlledPetGuid } from "./cannotCastIntervals";

type CastRow = ICombatUnit["spellCastEvents"][number];

/** The pet's row re-keyed as its owner's press; the pet and its own cast id
 * stay on it, for what the log wrote of the press itself (its miss row). */
export type PetPressRow = CastRow & {
  petUnitId: string;
  petCastSpellId: string;
};

/** How far from the pet's button row its effect sub-spell's row may sit for
 * that row to name who the press went to (2 ms on the corpus). */
const PET_EFFECT_ROW_PAIR_MS = 50;

const saveCache = new Map<string, string | null>();

/** The save (`ENEMY_ONLY_SAVE_IDS`) a pet's cast presses, or undefined. */
export function ownerSaveOfPetCast(petCastId: string): string | undefined {
  const known = saveCache.get(petCastId);
  if (known !== undefined) return known ?? undefined;
  let found: string | undefined;
  if (ENEMY_ONLY_SAVE_IDS.has(petCastId)) found = petCastId;
  else if ((effectiveCooldownSeconds(petCastId) ?? 0) > 0) {
    const effects = effectAurasOfCast(petCastId);
    if (effects.length)
      found = [...ENEMY_ONLY_SAVE_IDS].find((save) =>
        effectAurasOfCast(save).some((aura) => effects.includes(aura)),
      );
  }
  saveCache.set(petCastId, found ?? null);
  return found;
}

/** The unit's presses its pet logged, as rows of the unit. */
export function petPressRows(
  unit: Pick<ICombatUnit, "id" | "name" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "petSpellCastEvents">>,
): PetPressRow[] {
  const pets = (unit.petSpellCastEvents ?? []).filter(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!c.spellId &&
      isControlledPetGuid(c.srcUnitId),
  );
  return pets.flatMap((c) => {
    const save = ownerSaveOfPetCast(c.spellId!);
    if (save === undefined) return [];
    const ms = c.logLine.timestamp;
    if (
      unit.spellCastEvents.some(
        (o) =>
          o.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          o.srcUnitId === unit.id &&
          o.spellId === save &&
          Math.abs(o.logLine.timestamp - ms) <= SAVE_CAST_AURA_PAIR_S * 1000,
      )
    )
      return [];
    // The button row can name the pet itself; the pet's own row of the save's
    // effect in the same instant then names who it went to.
    const effect =
      c.destUnitId === c.srcUnitId
        ? pets.find(
            (e) =>
              e !== c &&
              e.srcUnitId === c.srcUnitId &&
              effectAurasOfCast(save).includes(e.spellId!) &&
              !!e.destUnitId &&
              e.destUnitId !== "0000000000000000" &&
              e.destUnitId !== c.srcUnitId &&
              Math.abs(e.logLine.timestamp - ms) <= PET_EFFECT_ROW_PAIR_MS,
          )
        : undefined;
    return [
      {
        ...c,
        ...(effect && {
          destUnitId: effect.destUnitId,
          destUnitName: effect.destUnitName,
        }),
        srcUnitId: unit.id,
        srcUnitName: unit.name,
        spellId: save,
        spellName: getEnglishSpellName(save, c.spellName ?? ""),
        petUnitId: c.srcUnitId,
        petCastSpellId: c.spellId!,
      },
    ];
  });
}

const rounds = new WeakMap<AtomicArenaCombat, AtomicArenaCombat>();

/** The round with each pet-logged press among its owner's casts, in log
 * order. The same round when it has none; a round already read stays itself. */
export function withPetPresses<C extends AtomicArenaCombat>(combat: C): C {
  const known = rounds.get(combat);
  if (known) return known as C;
  let units: AtomicArenaCombat["units"] | undefined;
  for (const [id, unit] of Object.entries(combat.units)) {
    if (!unit.info) continue;
    const rows = petPressRows(unit);
    if (!rows.length) continue;
    units ??= { ...combat.units };
    units[id] = {
      ...unit,
      spellCastEvents: [...unit.spellCastEvents, ...rows].sort(
        (a, b) =>
          a.logLine.timestamp - b.logLine.timestamp ||
          (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
      ),
    };
  }
  const read = units ? { ...combat, units } : combat;
  rounds.set(combat, read);
  rounds.set(read, read);
  return read;
}
