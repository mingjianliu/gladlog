// The presses `localFloorReceipt` (actionGcdFloor.ts) reads a minimum global
// from. A stored round keeps the text of these rows only (`keepsText`,
// utils/roundLines.ts), so the table is one for both.
export const GCD_FLOOR_MANA: Record<string, Record<string, number>> = {
  "65": { "20473": 5000, "275773": 3000, "853": 1750, "4987": 3250 },
  "70": { "20271": 1500, "853": 1750, "1044": 3500 },
  "256": { "527": 3250, "17": 6500, "589": 4500, "32379": 1250 },
  "257": { "2050": 5938, "33076": 4375, "88625": 1500, "32379": 1250 },
  "258": { "17": 25000, "589": 750, "32379": 1250 },
  "264": { "61295": 3800, "73685": 2000, "77130": 3250 },
  "267": { "445468": 3750 },
  "270": { "115151": 4500, "115450": 3250, "467307": 3125 },
};

/** Every trigger of the receipt: the table's, and the Holy Power presses and
 * the generator it checks by their own cost shape. */
export const GCD_FLOOR_TRIGGERS: ReadonlySet<string> = new Set([
  ...Object.values(GCD_FLOOR_MANA).flatMap((spells) => Object.keys(spells)),
  "85673", "156322", "184575", "383328",
]);
