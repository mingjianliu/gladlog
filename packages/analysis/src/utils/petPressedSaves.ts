/**
 * T549 (GH #268 E1): a save the owner's controlled pet casts as its own spell
 * — Master's Call, logged as the pet's 53271 on the hunter with no 272682 row
 * of the hunter's (3fd27a0e 0:25 and 3:17) — is the owner's press of that
 * save. 605 manifest: every one of the pet's 178 Master's Call casts had no
 * owner row within `SAVE_CAST_AURA_PAIR_S` (97 by an enemy hunter's pet, 81
 * by a friendly one; 1215: 51 and 44), and none of them had a line.
 *
 * The pairing is DB2's: the pet's cast and the owner's save share an effect
 * aura (`effectAurasOfCast`: 53271 → 54216 / 62305, 272682 → 54216 /
 * 62305). Only a controlled pet's casts (`isControlledPetGuid`) — a totem or
 * a guardian is no one's button — and only a cast with a cooldown of its
 * own in DB2 (the button, as scan5/t99 reads a press): the pet's one press
 * also logs its effect sub-spells as casts (53271 at 15:03:00.986, then
 * 62305 and 54216 at .988 — f966f2d1), which share the effect aura too. A pet cast within `SAVE_CAST_AURA_PAIR_S`
 * of the owner's own row of the save is that press logged twice and adds
 * nothing.
 */
import type { ICombatUnit } from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";

import { effectAurasOfCast } from "../data/castEffectAuras";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "../data/spellEffectData";
import { SAVE_CAST_AURA_PAIR_S } from "./auraIntervals";
import { isControlledPetGuid } from "./cannotCastIntervals";

type CastRow = ICombatUnit["spellCastEvents"][number];

const saveOfPetCastCache = new WeakMap<
  ReadonlySet<string>,
  Map<string, string | null>
>();

/** The save of `saveIds` a pet's cast `petCastId` presses — the id itself
 * when it is a member, else the member it shares a DB2 effect aura with —
 * or undefined. */
export function ownerSaveOfPetCast(
  petCastId: string,
  saveIds: ReadonlySet<string>,
): string | undefined {
  let cache = saveOfPetCastCache.get(saveIds);
  if (!cache) {
    cache = new Map();
    saveOfPetCastCache.set(saveIds, cache);
  }
  const hit = cache.get(petCastId);
  if (hit !== undefined) return hit ?? undefined;
  let found: string | null = null;
  if (saveIds.has(petCastId)) found = petCastId;
  else if ((effectiveCooldownSeconds(petCastId) ?? 0) > 0) {
    const petEffects = effectAurasOfCast(petCastId);
    if (petEffects.length > 0)
      for (const s of saveIds) {
        const own = effectAurasOfCast(s);
        if (petEffects.some((a) => own.includes(a))) {
          found = s;
          break;
        }
      }
  }
  cache.set(petCastId, found);
  return found ?? undefined;
}

/**
 * The unit's controlled pets' SPELL_CAST_SUCCESS rows of a spell that
 * presses one of `saveIds` (`ownerSaveOfPetCast`), re-keyed as that save:
 * `spellId` / `spellName` the save's, the rest the pet's row (its source,
 * target, time and line). Rows the owner also logged as its own press are
 * left out.
 */
export function petPressedSaveRows(
  unit: Pick<ICombatUnit, "spellCastEvents" | "petSpellCastEvents">,
  saveIds: ReadonlySet<string>,
): CastRow[] {
  const out: CastRow[] = [];
  for (const c of unit.petSpellCastEvents ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (!c.spellId || !isControlledPetGuid(c.srcUnitId)) continue;
    const save = ownerSaveOfPetCast(c.spellId, saveIds);
    if (save === undefined) continue;
    const ms = c.logLine.timestamp;
    const ownerLogged = (unit.spellCastEvents ?? []).some(
      (o) =>
        o.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        o.spellId === save &&
        Math.abs(o.logLine.timestamp - ms) <= SAVE_CAST_AURA_PAIR_S * 1000,
    );
    if (ownerLogged) continue;
    out.push({
      ...c,
      spellId: save,
      spellName: getEnglishSpellName(save, c.spellName ?? ""),
    });
  }
  return out;
}
