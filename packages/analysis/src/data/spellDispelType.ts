/**
 * A spell's official dispel type (DB2 SpellCategories.DispelType, mined into
 * `spellEffectData` by `genSpellEffects.ts`), or null when it has none the
 * game's cleanses act on. Lives in data/ so a data module can ask it without
 * importing `utils/dispelAnalysis` (whose `getDispelType` reads it too):
 * `breakRemovesCc` asks it for a control a self-cleansing break removes
 * (pipeline T370).
 */
import { spellEffectData } from "./spellEffectData";

export type OfficialDispelType =
  "Magic" | "Poison" | "Curse" | "Disease" | "Bleed";

export function officialDispelType(spellId: string): OfficialDispelType | null {
  const type = spellEffectData[spellId]?.dispelType;
  return type === "Magic" ||
    type === "Poison" ||
    type === "Curse" ||
    type === "Disease" ||
    type === "Bleed"
    ? type
    : null;
}
