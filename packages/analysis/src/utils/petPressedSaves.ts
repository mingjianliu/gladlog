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

/** A pet's press re-keyed as its owner's save: the pet's own cast id kept
 * (`petCastSpellId`), for what the log wrote of the press itself — its miss
 * row is the pet's, under that id (codex 85-tk-L11-T549-1 #3). */
export type PetPressRow = CastRow & { petCastSpellId: string };

/** The fact note on a `[YOU]` / `[TEAM] [CD]` line of a press the unit's
 * pet logged as its own spell — one a cooldown entry took in
 * (`ICooldownCast.byPet`) or one none did (`emitUnjoinedPetSavePressEntries`)
 * — right after the save's name (T549, ruling R232). */
export const PET_PRESS_NOTE = " (pet)";

/** A `[CD]` line's save name without the `(pet)` note, for a reader that
 * looks the name up (fact2Scan, scan5/fact9d). */
export function withoutPetNote(name: string): string {
  return name.endsWith(PET_PRESS_NOTE)
    ? name.slice(0, -PET_PRESS_NOTE.length)
    : name;
}

/** How far from the pet's button row its effect sub-spell's row may sit
 * for that row to name who the press went to (`petPressedSaveRows`: 2 ms
 * on the corpus — 53271 at .986, 54216 at .988). */
const PET_EFFECT_ROW_PAIR_MS = 50;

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

type Logged = Pick<CastRow, "logLine">;
/** The owner's row and the pet's, close enough to be one press. */
export function isPetPressTwin(owner: Logged, pet: Logged): boolean {
  return (
    Math.abs(owner.logLine.timestamp - pet.logLine.timestamp) <=
    SAVE_CAST_AURA_PAIR_S * 1000
  );
}
/** Which of two rows the log wrote first. */
export function logOrder(a: Logged, b: Logged): number {
  return (
    a.logLine.timestamp - b.logLine.timestamp ||
    (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0)
  );
}

/**
 * The unit's controlled pets' SPELL_CAST_SUCCESS rows of a spell that
 * presses one of `saveIds` (`ownerSaveOfPetCast`), re-keyed as that save:
 * `spellId` / `spellName` the save's, the rest the pet's row (its source,
 * time and line). Its target is the unit the press went to: the button row's,
 * unless that names the pet itself — then the target of the pet's own row of
 * the save's effect in the same instant (codex 85-tk-L11-T549-1 #2, 1215
 * 4b54036e r4 1:11.680: 53271 on the pet, its 54216 on the hunter). Rows the
 * owner also logged as its own press are left out — with `firstRow`, only
 * where the owner's row is the earlier one (a reading as of an instant cannot
 * take a press back for a row written after it).
 */
export function petPressedSaveRows(
  unit: Partial<Pick<ICombatUnit, "spellCastEvents" | "petSpellCastEvents">>,
  saveIds: ReadonlySet<string>,
  { firstRow = false }: { firstRow?: boolean } = {},
): PetPressRow[] {
  const out: PetPressRow[] = [];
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
        isPetPressTwin(o, c) &&
        (!firstRow || logOrder(o, c) < 0),
    );
    if (ownerLogged) continue;
    const onItself = c.destUnitId === c.srcUnitId;
    const effectRow = onItself
      ? (unit.petSpellCastEvents ?? []).find(
          (e) =>
            e !== c &&
            e.srcUnitId === c.srcUnitId &&
            e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            !!e.spellId &&
            effectAurasOfCast(save).includes(e.spellId) &&
            !!e.destUnitId &&
            e.destUnitId !== "0000000000000000" &&
            e.destUnitId !== c.srcUnitId &&
            Math.abs(e.logLine.timestamp - ms) <= PET_EFFECT_ROW_PAIR_MS,
        )
      : undefined;
    out.push({
      ...c,
      ...(effectRow
        ? {
            destUnitId: effectRow.destUnitId,
            destUnitName: effectRow.destUnitName,
          }
        : {}),
      spellId: save,
      spellName: getEnglishSpellName(save, c.spellName ?? ""),
      petCastSpellId: c.spellId,
    });
  }
  return out;
}

/** The pet's press of its owner's save logged its own miss row (IMMUNE,
 * MISS …) on the unit it went to, under the pet's cast id, within
 * `missWindowMs` — and no aura of the save landed on that unit within
 * `SAVE_CAST_AURA_PAIR_S`: the press did nothing (codex 85-tk-L11-T549-1 #3,
 * 605 0418dc7a 1:17: 53271 SUCCESS and IMMUNE on the hunter in one ms). The
 * owner's own press reads its `missesOut` the same way
 * (`enemyDefensives.savePressMissed`), and its press on an ally the
 * recipient's (`externalPressMissed`; batch review 80-WSL-B294-1 #2: a pet's
 * press refused on an ally read as an external it received). */
export function petSavePressMissed(
  owner: Pick<ICombatUnit, "id" | "auraEvents"> &
    Partial<Pick<ICombatUnit, "missesIn">>,
  row: PetPressRow,
  units: readonly (Pick<ICombatUnit, "id"> &
    Partial<Pick<ICombatUnit, "missesIn" | "auraEvents">>)[],
  missWindowMs: number,
): boolean {
  const ms = row.logLine.timestamp;
  const target =
    row.destUnitId === owner.id
      ? owner
      : units.find((u) => u.id === row.destUnitId);
  const missed = (target?.missesIn ?? []).some(
    (m) =>
      m.spellId === row.petCastSpellId &&
      m.srcUnitId === row.srcUnitId &&
      Math.abs(m.timestamp - ms) <= missWindowMs,
  );
  if (!missed) return false;
  const ids = new Set([
    row.spellId ?? "",
    ...effectAurasOfCast(row.spellId ?? ""),
  ]);
  return !(target?.auraEvents ?? []).some(
    (a) =>
      !!a.spellId &&
      ids.has(a.spellId) &&
      a.destUnitId === target!.id &&
      a.logLine.event !== LogEvent.SPELL_AURA_REMOVED &&
      Math.abs(a.logLine.timestamp - ms) <= SAVE_CAST_AURA_PAIR_S * 1000,
  );
}
