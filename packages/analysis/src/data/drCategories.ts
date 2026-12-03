/**
 * DR (diminishing returns) category table.
 * Made official 2026-07-25: the five main categories (stun / incapacitate /
 * disorient / silence / root) are now generated from DB2
 * SpellCategories.DiminishType (drCategoriesGenerated, genDrCategories), keyed
 * by **aura id** to match the combat log's SPELL_AURA_APPLIED. During the
 * migration the official data caught 2 misclassifications in the hand-written
 * table (Mind Control 605 incap→disorient, Scatter Shot 213691
 * disorient→incap) plus 5 dead entries keyed by cast ids that never matched a
 * log line (which is why Shockwave 46968's stun DR had never worked — its real
 * aura 132168, x512 across 30 matches, is in the official set).
 * disarm joined them 2026-11-11 (DiminishType 128, pipeline T68: the hand
 * list lacked Faerie Swarm 209749 and Sticky Tar Bomb 407032, which
 * SPELL_CATEGORIES already called disarms). knockback joined them
 * 2026-12-03 (DiminishType 8, pipeline T503: the hand list of Thunderstorm
 * 51490, Typhoon 132469 and Gorefiend's Grasp 108199 lacked Typhoon's 61391,
 * Wing Buffet 357214 and Rising Dragon Sweep 460280). No category is
 * hand-written here any more.
 * DB2's known quirks (Cyclone's independent DR, Incapacitating Roar actually
 * being disorient) are corrected afterwards by drAnalysis' override layer —
 * do not patch them here.
 */
import { DR_CATEGORIES_GENERATED } from "./drCategoriesGenerated";

const cat = (ids: string[]): { spellId: string }[] =>
  ids.map((spellId) => ({ spellId }));

export const spellClassMap = {
  diminishingReturns: {
    ...Object.fromEntries(
      Object.entries(DR_CATEGORIES_GENERATED).map(([c, ids]) => [c, cat(ids)]),
    ),
    // disarm (DiminishType 128, pipeline T68) and knockback (DiminishType
    // 8, pipeline T503) come from DB2 too; named here for its readers' type
    knockback: cat(DR_CATEGORIES_GENERATED["knockback"] ?? []),
  },
};
