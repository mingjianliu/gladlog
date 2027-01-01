import type { ICombatUnit } from "@gladlog/parser-compat";

import { recordedPassiveRank } from "../utils/talentOwnership";

// 71319 effects 1254943/1254944 address category 2432, not the
// separate 1 s lock. No finite duration is published for this grant.
export const shotInTheDark = {
  talent: "257505",
  button: "1833", aura: "257506",
  selected: (unit: ICombatUnit) => unit.spec === "261" && recordedPassiveRank(unit, shotInTheDark.talent)?.count === 1,
};
