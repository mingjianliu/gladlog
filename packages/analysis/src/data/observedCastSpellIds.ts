import raw from "./observedCastSpellIdsGenerated.json";

/**
 * spellIds some unit logged a SPELL_CAST_SUCCESS row of across the corpus
 * (strings; `packages/eval/scripts/observedCastSpellIds.ts` writes the file,
 * its `meta` names the manifests). Pipeline T483: what DB2 cannot say — a
 * spell with a SpellCooldowns row and a cooldown that nothing ever presses
 * (Call of the Elder Druid 319454, Tyr's Deliverance 200652, Dark Archangel
 * 197871: no cast row on 605 + 1215 archives). Absence is evidence only as far
 * as the corpus reaches: read it through `canBeHiddenPress`
 * (utils/hiddenPress.ts), which keeps the buttons known to write no cast row.
 */
export const OBSERVED_CAST_SPELL_IDS: ReadonlySet<string> = new Set(
  (raw as { ids: number[] }).ids.map(String),
);
