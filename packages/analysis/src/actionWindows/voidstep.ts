import type { ICombatUnit } from "@gladlog/parser-compat";

import { talentOwnershipFromTables } from "../utils/talentOwnership";

// Hungering Slash is an active selection. 71319 effects 1341959 and
// 1341972 affect category 1601 for six seconds, not every Retreat.
export const voidstep = {
  removalLagMs: 1277, // 271 late removals in 1,856 pairs.
  talent: "1239519",
  button: "198793", aura: "1223157",
  selected: (unit: ICombatUnit) => unit.spec === "1480" && talentOwnershipFromTables(unit, voidstep.talent) === "yes",
};
