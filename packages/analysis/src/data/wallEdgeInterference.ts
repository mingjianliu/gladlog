/**
 * What moves a hit's damage at a wall's edge besides the wall — the states
 * scan5 `talentWallPrinted` (packages/eval/scripts/scan5/talentWall.ts)
 * holds equal on the two sides of an edge, and the damage rows it leaves
 * out. The check compares one attacker's one spell just inside the wall
 * with the same just outside it; a damage-taken debuff landing, a second
 * reduction ending or an attacker's own amp on the target between the two
 * hits was read as the wall (GH #247 / #267 #247-a -b -c, pipeline T535).
 *
 * No product reader consumes these lists. The scan may pair across a state
 * whose damage factor is known independently of the wall.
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
 *
 * Which hits an aura reaches at all (codex 85-tk-L1-T535-1 #1 — a hit it
 * cannot touch is in one state with and without it):
 *  - `schoolMask`: only hits of a school in the mask (DB2 SpellEffect
 *    EffectMiscValue_0 of the aura 87 row);
 *  - `sourceSpells`: of the source's OWN hits only these spells (the DB2
 *    aura 271 row's class mask); its pets' hits are reached whatever the
 *    spell (the aura 380 / 381 rows).
 */
export interface IWallEdgeStateAura {
  scope: "all" | "source";
  note: string;
  schoolMask?: number;
  sourceSpells?: ReadonlySet<string>;
  /** Damage taken with one active copy, relative to the same hit without it. */
  damageFactor?: number;
  /** Owner spells with the same factor across the observed client builds. */
  damageFactorSourceSpells?: ReadonlySet<string>;
  /**
   * The holder specs (COMBATANT_INFO spec id) the factor is proven for. A
   * holder of another spec, or of no known spec, keeps the aura in the
   * exact-state comparison.
   */
  damageFactorHolderSpecs?: ReadonlySet<string>;
}

/**
 * The death knight's own spells War reaches: DB2 12.1.7.71319 SpellEffect
 * 818436 of 327096 (aura 271, EffectSpellClassMask_1 = 0xA00) over the
 * family-15 spells of `SpellClassOptions`, kept where the corpus has the id
 * (`observedSpellIdsGenerated.json`): 71 of 156. Its trinket, rune and
 * racial damage is not among them. A new spell under the mask has to be
 * added here; until then its hits pair across a War stack change.
 */
export const WALL_EDGE_WAR_SPELL_IDS: ReadonlySet<string> = new Set(
  (
    "47632 49184 49998 50401 50842 52212 55078 55090 55095 66188 66196 66198 " +
    "77575 85948 155166 191587 195182 195292 195975 196771 206930 207150 " +
    "207230 212739 222024 222026 228645 253597 279303 316239 325461 325464 " +
    "343294 374606 383313 390220 433895 435802 436304 439594 439843 441277 " +
    "441424 441426 444633 444826 444834 458128 1228433 1228436 1228443 " +
    "1231082 1231083 1233619 1237388 1240996 1241167 1241171 1241786 1242172 " +
    "1242174 1242178 1242564 1263566 1263602 1263752 1264082 1264083 1264084 " +
    "1277016 1279656"
  ).split(" "),
);

// Brittle's mask is 0xA00 in 12.1.5 and 12.1.7 (0x800 in 12.1.0 per T658's
// evidence; that build is not re-read here). The 0x200 bit's two spells,
// Virulent / Dread Plague (Erupt), stay split by state with no factor.
const BRITTLE_STABLE_SOURCE_SPELL_IDS = new Set(WALL_EDGE_WAR_SPELL_IDS);
BRITTLE_STABLE_SOURCE_SPELL_IDS.delete("1241167");
BRITTLE_STABLE_SOURCE_SPELL_IDS.delete("1241171");

export const WALL_EDGE_STATE_AURAS: ReadonlyMap<string, IWallEdgeStateAura> =
  new Map<string, IWallEdgeStateAura>([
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
        // SpellEffect 1174590 of 435550 passes −5 to aura 87 (1126235);
        // school 127 and no spell mask. Same in 12.1.0 and 12.1.7.
        damageFactor: 0.95,
        note: "Enduring Bloodstone — −5 % damage taken while the gem's proc is up (69ef5e02 r1)",
      },
    ],
    [
      "451230",
      {
        scope: "all",
        // SpellEffect 1151687: aura 87, −10, school 127, no spell mask.
        damageFactor: 0.9,
        // Windwalker only: Brewmaster 137023 row 1317394 (aura 219, misc0 3,
        // +2, label 6596) modifies 451230's points, so a spec-268 holder is
        // not at −10. The corpus split is Windwalker (69ef5e02 r1).
        damageFactorHolderSpecs: new Set(["269"]),
        note: "Predictive Training — −10 % damage taken across all schools for a Windwalker holder (69ef5e02 r1); Brewmaster's own label row changes its points",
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
      "355634",
      {
        scope: "all",
        // DB2 SpellEffect 888884: aura 87, −15, EffectMiscValue_0 126 — every
        // school but physical
        schoolMask: 126,
        note: "Windveil — c. ×0.85 on every hit while up; applied 2.06 s into a wall and removed 2.13 s after it (bf182e5d r1). Tempered in Battle's 469704 redistributes health, so 469703 supplies no numeric mitigation factor",
      },
    ],
    [
      "5487",
      {
        scope: "all",
        // DB2 SpellEffect 887526: aura 87, −3, EffectMiscValue_0 63 (every
        // school but arcane); 1090524: aura 87, −6, 64 (arcane) — every hit
        note: "Bear Form — −3 % damage taken (−6 % arcane) while in the form; a shift at an edge read Barkskin at 38 % and 19 % against a printed 30 % (be315629 r2). Added after review 85-tk-L1-T535-1 #5: with it 605 6 | 1215 4 walls read that did not, 1 | 3 go unread, and 0 | 3 reports (all three Bear Form shifts) go (T535/tally1b.out.txt)",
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
      "374557",
      {
        scope: "source",
        sourceSpells: WALL_EDGE_WAR_SPELL_IDS,
        damageFactor: 1.06,
        damageFactorSourceSpells: BRITTLE_STABLE_SOURCE_SPELL_IDS,
        // SpellEffect 1000451 (271), 1000470 (381), 1008336 (380).
        note: "Brittle — ×1.06 for the Death Knight's matching spells and its own pets (2036ffbf)",
      },
    ],
    [
      "327096",
      {
        scope: "source",
        sourceSpells: WALL_EDGE_WAR_SPELL_IDS,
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
