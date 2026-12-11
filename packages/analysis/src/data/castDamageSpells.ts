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

const NONE: readonly string[] = [];

export function damageSpellIdsForCast(castId: string): readonly string[] {
  return CAST_DAMAGE_SPELL_IDS.get(castId) ?? NONE;
}
