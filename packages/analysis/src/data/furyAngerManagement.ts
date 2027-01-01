// 12.1.7.71319: Recklessness effect 1281154 (aura 107, op 14) covers
// Rampage through mask word 3 bit 4096. Rampaging Berserker supplies
// -150 per rank (1281055, PvP x1, definition 141766, curve 98640).
// Against SpellPower 10117's 800, rank two spends 500 while the aura
// runs and 800 outside it. Fury's Anger Management credits 5 s and 8 s.
export const RAMPAGING_BERSERKER_DISCOUNT = {
  castIds: ["184367"],
  whileAuraId: "1719",
  talentId: "1269309",
  flatByRank: { specId: "72", amounts: [150, 300] },
} as const;
