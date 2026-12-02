/**
 * Press → impact edges official data cannot give (T475, GH #256 AU6), merged
 * into `PRESS_TRIGGERED_CAST_IDS` (castMissRows) on top of the generated
 * table (genPressTriggeredCasts: DB2 SpellEffect 96 / 149 with an
 * EffectTriggerSpell, both ends observed).
 *
 * Charge 100 → 126664. DB2 12.1.5.70391: Charge 100's effects are DUMMY (3)
 * and ENERGIZE (30) only; the charge itself is cast by script as 198337 /
 * 218104 / 457998 (Effect 96 CHARGE → EffectTriggerSpell 126664), ids never
 * logged, so the generated rule cannot reach 126664 from 100. In the log the
 * press is 100's SPELL_CAST_SUCCESS and the arrival 126664's, 0.4–1.1 s later:
 * same caster, within 1.5 s, 605 | 1215 2,956 of 3,100 | 2,035 of 2,134
 * presses paired; 126664 rows with no 100 before them 1 | 1.
 *
 * Probed and rejected (T475, do not retry): extending the generator to "a
 * press whose same-named unlogged Effect-96 variant triggers an observed id"
 * adds 7 edges; besides 100 → 126664 they are 432113 → 126664 (0 of 51 | 110
 * presses paired: wrong), Takedown 1250646 → 1253859 (209/243 | 129/149,
 * 31 | 14 impacts without the press), 105771 / 1253862 / 1258571 (never
 * pressed) and Shield Charge 385952 → 385954 (2/5 | 0, too sparse).
 */
export const PRESS_TRIGGERED_CAST_OVERRIDES: ReadonlyMap<
  string,
  readonly string[]
> = new Map([["100", ["126664"]]]);
