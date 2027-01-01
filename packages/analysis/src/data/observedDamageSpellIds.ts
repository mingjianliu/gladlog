import raw from "./observedDamageSpellIdsGenerated.json";

/**
 * Spell ids a direct hit was logged under — landed, missed or eaten by a
 * shield (strings; `packages/eval/scripts/observedDamageSpellIds.ts` writes
 * the file). With `observedSpellIdsGenerated.json`
 * the universe `genSpellDamageClass.ts` asks DB2 about; read it through
 * `damageClassAsked` (`spellDamageClass.ts`).
 */
export const OBSERVED_DAMAGE_SPELL_IDS: ReadonlySet<string> = new Set(
  (raw as number[]).map(String),
);
