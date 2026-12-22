/**
 * DB2 12.1.7.71319 scripts whose target category is absent from the generic
 * cooldown evidence. These veto an offline static-history signature. They
 * supply neither charges nor a time to any cooldown model.
 */
export const CONDITIONAL_POOL_AMBIGUITIES: Readonly<Record<string, {
  selectedTalents?: readonly string[];
  seenCasts?: readonly string[];
}>> = {
  "1206": {
    // Death's Arrival 1156968 carries free aura 457333 (411/500); its 453
    // is the static surcharge. A real second cast can consume the free use.
    // Shadewalker 1161719 and Intent to Kill 1012593 carry script points;
    // their tooltips name Shadowstep. The latter needs the owner's Garrote
    // on the target. Keep both unpriced without the complete event model.
    // Silhouette 290814 is a PvP script on friendly-target Shadowstep.
    selectedTalents: ["454433", "457057", "381630", "197899"],
  },
  "1569": {
    // Totemic Recall's dummy effect 119342 resets the last eligible totem.
    // Healing Stream can be that totem. The cast alone cannot identify it.
    seenCasts: ["108285"],
  },
};
