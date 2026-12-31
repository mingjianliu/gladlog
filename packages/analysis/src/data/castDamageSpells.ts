/** Combat-log damage ids for presses whose damage is written under a
 * different id. Direction matters: a damage id is never itself evidence
 * that the player pressed this particular cast id. */
export const CAST_DAMAGE_SPELL_IDS: ReadonlyMap<string, readonly string[]> =
  new Map([
    // DB2 SpellEffect 738982 triggers 260798 (c5b55e06 r5).
    ["281000", ["260798"]],
    // DB2 229520 triggers the same damage for Fury's 163201 (245 of 251
    // logged presses with a matching 260798 row in the 605 raw scan).
    ["163201", ["260798"]],
    // DB2 291023 carries a scripted periodic trigger, without a populated
    // EffectTriggerSpell. Same class and label 66; 7dc02282 r2 logs 198030.
    ["198013", ["198030"]],
    // Abyssal Gaze has the same periodic trigger (1153692) and label 66.
    // Its own press accounts for the Eye Beam damage rows in 3911b6fd.
    ["452497", ["198030"]],
    // DB2 SpellEffect 159495 triggers 117418 (57f3beea r6).
    ["113656", ["117418"]],
  ]);

/** The same fact for the ranged attacks whose result the Evasion line states
 * (`rangedShotKey`): press → the id its own hit and its own refusal are
 * logged under. Read there alone; the readers of `CAST_DAMAGE_SPELL_IDS`
 * were not measured with these.
 *
 * Forward check (60 random archives, 12.1.7: every press of a ranged-class id
 * on a player, against the same caster's same-named rows on that player
 * within 1.5 s): these four are the only presses with rows under another id
 * alone, besides two that are left out on purpose —
 *  - Rapid Fire 257044 → 257045 (513 of 528): a channel's projectiles, no
 *    one of which is the press's result;
 *  - Explosive Shot 212431 → 212680 (4 of 245): its later explosion.
 * Black Arrow 466930 writes its own id (818 of 825); 468037 beside it is
 * another hit of the same name. */
export const RANGED_SHOT_DAMAGE_IDS: ReadonlyMap<string, string> = new Map([
  // 90 of 90 presses. DB2 259495's only trigger, 265163, is a scripted
  // missile (effect 179) that names no damage spell.
  ["259495", "265157"], // Wildfire Bomb
  // 97 of 98 presses with a row; DB2 392060 effect 32 triggers 392058
  ["392060", "392058"], // Wailing Arrow
  // 12 of 12; DB2 1261193 aura 23 triggers 1261215
  ["1261193", "1261215"], // Boomstick
  // 6 of 6; no trigger in DB2
  ["1264949", "1266081"], // Moonlight Chakram
]);

const NONE: readonly string[] = [];

export function damageSpellIdsForCast(castId: string): readonly string[] {
  return CAST_DAMAGE_SPELL_IDS.get(castId) ?? NONE;
}
