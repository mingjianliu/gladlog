/**
 * What moves a hit's damage at a wall's edge besides the wall — the states
 * scan5 `talentWallPrinted` (packages/eval/scripts/scan5/talentWall.ts)
 * holds equal on the two sides of an edge, and the damage rows it leaves
 * out. The check compares one attacker's one spell just inside the wall
 * with the same just outside it; a damage-taken debuff landing, a second
 * reduction ending or an attacker's own amp on the target between the two
 * hits was read as the wall (GH #247 / #267 #247-a -b -c, pipeline T535).
 *
 * No product reader consumes these lists and none of them is a price: the
 * scan pairs hits only within one state, so no percentage is asserted here.
 * They live in the analysis package so that `curatedIdRegistry.ts` can
 * register them (Curated-List Completeness Rule).
 */

/**
 * Auras on the hit unit whose presence (and stack count) changes what a hit
 * does. `all`: every attacker's hits. `source`: only the hits of the aura's
 * own source and of that source's pets — every other attacker reads the
 * same with and without it (Haunt, c. ×1.20 for its warlock and ×1 for the
 * rest; Stellar Amplification ×1.16 for its druid; Soul Reaper and War for
 * their death knight and its minions — GH #247 records of 12-07 / 12-08).
 */
export const WALL_EDGE_STATE_AURAS: ReadonlyMap<
  string,
  { scope: "all" | "source"; note: string }
> = new Map([
  [
    "411038",
    {
      scope: "all",
      note: "Sphere of Despair — +10 % damage taken by its target from every attacker",
    },
  ],
  [
    "354610",
    {
      scope: "all",
      note: "Glimpse — the Demon Hunter's damage reduction during Vengeful Retreat, outside the mitigation tables",
    },
  ],
  [
    "435551",
    {
      scope: "all",
      note: "Enduring Bloodstone — a c. 5 % step in damage taken while the gem's buff is up",
    },
  ],
  [
    "465",
    {
      scope: "all",
      note: "Devotion Aura — a teammate's aura; its value changes with that paladin's Aura Mastery (WALL_EDGE_SOURCE_BOOSTS)",
    },
  ],
  [
    "48181",
    { scope: "source", note: "Haunt — its warlock's damage to the target" },
  ],
  [
    "450214",
    {
      scope: "source",
      note: "Stellar Amplification — its druid's damage to the target",
    },
  ],
  [
    "1241521",
    {
      scope: "source",
      note: "Soul Reaper — its death knight's (and minions') damage to the target",
    },
  ],
  [
    "327096",
    {
      scope: "source",
      note: "War — per stack, its death knight's (and minions') damage to the target",
    },
  ],
]);

/** state aura on the hit unit → the buff on the aura's SOURCE that changes
 * its value while both are up (Devotion Aura under Aura Mastery) */
export const WALL_EDGE_SOURCE_BOOSTS: ReadonlyMap<string, string> = new Map([
  ["465", "31821"],
]);

/**
 * Damage rows that are a share of another amount, not a hit the target's
 * mitigation prices the way it prices the attacker's spells: their
 * amount / base says nothing about the wall.
 */
export const WALL_EDGE_DERIVED_DAMAGE_IDS: ReadonlyMap<string, string> =
  new Map([
    [
      "1253828",
      "Void Shield — the reflection, c. 10 % of what the shield absorbed",
    ],
    [
      "1280134",
      "Searing Light — ticks of a pool, c. 20 % of the Penance that filled it",
    ],
    [
      "1263250",
      "Astral Smolder — a share of the hit that started it, base = amount on both sides of a wall",
    ],
  ]);
