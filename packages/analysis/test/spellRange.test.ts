/**
 * GH #83 (user ruling 2026-09-23, "戒律牧46码必须修 看天赋修 … 其他射程距离的
 * 也修"): a spell's range is the CASTER's — official DB2 range plus the range
 * talents they hold. Talent ownership is mocked so the test pins the range
 * arithmetic and the tables, not the loadout reader.
 */
import { describe, expect, it, vi } from "vitest";

const held = new Set<string>();
const unreadable = new Set<string>();
vi.mock("../src/utils/talentOwnership", () => ({
  talentModifierOwnershipOf: (_u: unknown, talent: string) =>
    unreadable.has(talent) ? "unknown" : held.has(talent) ? "yes" : "no",
}));

import closeIn from "../src/data/ccCloseInGenerated.json";
import reachRaw from "../src/data/spellReachGenerated.json";
import {
  CLEANSE_SPELLS_BY_TYPE,
  dispelReachYards,
  PURGE_SPELLS_BY_SPEC,
} from "../src/utils/dispelAnalysis";
import { DR_CATEGORY_MAP } from "../src/utils/drAnalysis";
import { SPEC_PRIMARY_CC } from "../src/utils/healerExposureAnalysis";
import { CC_MAX_CAST_RANGE_YARDS } from "../src/utils/positionSampling";
import {
  CC_CLOSE_IN_MELEE_YD,
  CC_CLOSE_IN_RANGED_YD,
  ccThreatRadiusYards,
  ccThreatReachYards,
  healerReachToAccuse,
  healerReachYards,
  placingPressesOf,
  RANGE_HITBOX_SLACK_YD,
  spellRangeForCaster,
  spellRangeIsFloor,
  spellReachForCaster,
  spellReachToAccuse,
} from "../src/utils/spellRange";

const PHANTOM_REACH = "459559";
const ASTRAL_INFLUENCE = "197524";
const ARCANE_REACH = "454983";
/** the Preservation spec aura (SpecializationSpells, not a talent) */
const PRESERVATION_AURA = "356810";

function unit(spec: string, talents: string[] = [], unknown: string[] = []) {
  held.clear();
  unreadable.clear();
  for (const t of talents) held.add(t);
  for (const t of unknown) unreadable.add(t);
  // a fresh object per call: the ownership cache is keyed on the unit
  return { spec, info: {}, spellCastEvents: [] } as never;
}

describe("spellRangeForCaster", () => {
  it("Discipline with Phantom Reach reaches 46 yd; without it 40", () => {
    expect(spellRangeForCaster(unit("256", [PHANTOM_REACH]), "2061")).toBe(46);
    expect(spellRangeForCaster(unit("256"), "2061")).toBe(40);
    // Pain Suppression rides the same talent
    expect(spellRangeForCaster(unit("256", [PHANTOM_REACH]), "33206")).toBe(46);
  });

  it("no caster, or an unlisted spell: the official number / null", () => {
    expect(spellRangeForCaster(null, "2061")).toBe(40);
    expect(spellRangeForCaster(null, "999999999")).toBeNull();
  });

  it("Astral Influence is +5 yd flat on druid heals", () => {
    expect(spellRangeForCaster(unit("105", [ASTRAL_INFLUENCE]), "8936")).toBe(
      45,
    );
  });

  it("a placed area keeps its radius on top of the talented range", () => {
    // Mass Dispel: 30 yd range × 1.15 + 15 yd radius
    expect(
      spellReachForCaster(unit("256", [PHANTOM_REACH]), "32375"),
    ).toBeCloseTo(49.5, 5);
  });

  it("a possession row's radius does not extend reach (Mind Control 34.5, not 134.5)", () => {
    // Reliability round 3 (1bad): 605's MOD_POSSESS row carries a 100 yd
    // radius on a single-target row — not an area around the target.
    expect(
      spellReachForCaster(unit("258", [PHANTOM_REACH]), "605"),
    ).toBeCloseTo(34.5, 5);
    // the rule is aura-type scoped: a caster-centred aura and a placed
    // area keep their radius
    expect(spellReachForCaster(unit("1467"), "374227")).toBe(20); // Zephyr
    expect(spellReachForCaster(unit("250"), "51052")).toBe(38); // AMZ 30 + 8
  });

  // GH #120: 357715dd put spec passives (SpecializationSpells) into the
  // talent inventory; the reach table now carries them with `specIds`. A
  // spec aura is nobody's talent — `talentModifierOwnershipOf` says "no" for
  // every player — so it is owned by SPEC MEMBERSHIP, never by the loadout
  // reader. The game agrees: Preservation Living Flame lands at p99 35.3 yd
  // on a 25 yd row (spellRangeGroundTruth.ts, 2026-09-26).
  it("a spec passive is held by every player of that spec, no loadout needed", () => {
    // Living Flame 25 + Preservation aura 5
    expect(spellRangeForCaster(unit("1468"), "361469")).toBe(30);
    // … and Arcane Reach stacks on top
    expect(spellRangeForCaster(unit("1468", [ARCANE_REACH]), "361469")).toBe(
      35,
    );
    // Devastation casts the same spell without the Preservation aura
    expect(spellRangeForCaster(unit("1467"), "361469")).toBe(25);
    // Holy Paladin aura: Divine Toll 30 → 40; Retribution keeps 30
    expect(spellRangeForCaster(unit("65"), "375576")).toBe(40);
    expect(spellRangeForCaster(unit("70"), "375576")).toBe(30);
  });

  // GH #120 (codex astra): Sniper's Advantage's +30 % sits on 1217104, an aura
  // up only during Trueshot / Volley — a buff-gated modifier the table does
  // not carry. A holder of the PvP talent 1217102 keeps the official 40.
  it("a buff-gated range modifier is not attributed to the talent that grants the buff", () => {
    expect(spellRangeForCaster(unit("254", ["1217102"]), "19434")).toBe(40);
  });

  it("an accusation never abstains over a spec passive — only over an unreadable talent", () => {
    // the loadout reader cannot read a spec aura; that is not "unknown"
    expect(
      spellReachToAccuse(unit("1468", [], [PRESERVATION_AURA]), "361469"),
    ).toBe(32); // 30 + RANGE_HITBOX_SLACK_YD
    // an unreadable range TALENT still abstains
    expect(
      spellReachToAccuse(unit("1468", [], [ARCANE_REACH]), "361469"),
    ).toBeNull();
  });

  // Pipeline T381: Mastery: Sniper Training 193468 lengthens every
  // Marksmanship shot by a share of mastery not known mid-round (DB2:
  // aura 108 on SpellMod range with base points 0, a Marksmanship spec
  // spell). Range ground truth at d6be4e375, target sampled within 150 ms,
  // casts at or past the model - 3 yd: Marksmanship's Scatter Shot past
  // 20 + 5 yd on 25.7 % (605) / 16.3 % (1215), Beast Mastery's 9.7 / 0.0 %.
  it("without a stat block mastery leaves the base range as a floor and the accusation abstains", () => {
    const mm = unit("254");
    expect(spellRangeForCaster(mm, "213691")).toBe(20);
    expect(spellRangeIsFloor(mm, "213691")).toBe(true);
    expect(spellReachToAccuse(mm, "213691")).toBeNull();
    expect(spellRangeIsFloor(unit("254"), "147362")).toBe(true); // Counter Shot
    const bm = unit("253");
    expect(spellRangeForCaster(bm, "213691")).toBe(20);
    expect(spellRangeIsFloor(bm, "213691")).toBe(false);
    expect(spellReachToAccuse(unit("253"), "213691")).toBe(
      20 + RANGE_HITBOX_SLACK_YD,
    );
    // an unreadable spec may be Marksmanship (codex -1 #6: spec "0" gave
    // Explosive Shot a finite out-of-range reach)
    expect(spellRangeIsFloor(unit("0"), "213691")).toBe(true);
    expect(spellReachToAccuse(unit("0"), "213691")).toBeNull();
    // a spell no mastery touches
    expect(spellRangeIsFloor(unit("254"), "2061")).toBe(false);
    expect(spellRangeIsFloor(unit("0"), "2061")).toBe(false);
    expect(spellRangeIsFloor(null, "213691")).toBe(false);
  });

  it("prices the logged Marksmanship Scatter Shot floor and keeps T381 abstention (#227)", () => {
    function rated(spec: string, rating: number, at = Date.UTC(2026, 7, 14)) {
      const statValues = Array<number>(22).fill(0);
      statValues[17] = rating;
      return { spec, info: { statValues }, logStatedStartMs: at } as never;
    }
    const mm = rated("254", 754);
    const floor = 20 * (1 + (8 + 754 / 46) * 0.00625);
    expect(spellRangeForCaster(mm, "213691")).toBeCloseTo(floor);
    expect(spellReachForCaster(mm, "213691")).toBeCloseTo(floor);
    expect(ccThreatReachYards(mm, "213691")).toBeCloseTo(floor);
    expect(spellRangeIsFloor(mm, "213691")).toBe(true);
    expect(spellReachToAccuse(mm, "213691")).toBeNull();
    // pipeline T528 (#227-a): Counter Shot and Tranquilizing Shot share the
    // same effect, so the same priced floor
    const floor40 = 40 * (1 + (8 + 754 / 46) * 0.00625);
    expect(spellRangeForCaster(mm, "147362")).toBeCloseTo(floor40);
    expect(spellRangeForCaster(mm, "19801")).toBeCloseTo(floor40);
    expect(spellRangeIsFloor(mm, "147362")).toBe(true);
    expect(spellRangeIsFloor(mm, "19801")).toBe(true);
    expect(spellReachToAccuse(mm, "147362")).toBeNull();
    expect(spellReachToAccuse(mm, "19801")).toBeNull();
    expect(spellRangeForCaster(rated("253", 754), "147362")).toBe(40);
    expect(spellRangeForCaster(rated("253", 754), "19801")).toBe(40);
    expect(spellRangeForCaster(rated("253", 754), "213691")).toBe(20);
    expect(spellRangeForCaster(rated("254", -1), "213691")).toBe(20);
    expect(spellRangeForCaster(rated("254", NaN), "213691")).toBe(20);
    expect(spellRangeForCaster(rated("254", 754, NaN), "213691")).toBe(20);
    expect(
      spellRangeForCaster(rated("254", 754, Date.UTC(2026, 0, 1)), "213691"),
    ).toBe(20);
    expect(spellRangeForCaster(rated("254", 0), "213691")).toBe(21);
    // 45 points before diminishing is 43 after it, plus 8 baseline.
    expect(spellRangeForCaster(rated("254", 45 * 46), "213691")).toBeCloseTo(
      26.375,
    );
  });
});

describe("healerReachToAccuse (T170)", () => {
  it("the held range talent plus the hitbox slack", () => {
    expect(healerReachToAccuse(unit("257", [PHANTOM_REACH]))).toBe(
      46 + RANGE_HITBOX_SLACK_YD,
    );
    expect(healerReachToAccuse(unit("257"))).toBe(40 + RANGE_HITBOX_SLACK_YD);
    expect(healerReachToAccuse(unit("1468"))).toBe(30 + RANGE_HITBOX_SLACK_YD);
  });
  it("a range talent of unknown ownership counts as held: the claim is 'could NOT reach'", () => {
    expect(healerReachToAccuse(unit("257", [], [PHANTOM_REACH]))).toBe(
      46 + RANGE_HITBOX_SLACK_YD,
    );
  });
  it("not a listed healer spec: null", () => {
    expect(healerReachToAccuse(unit("71"))).toBeNull();
    expect(healerReachToAccuse(null)).toBeNull();
  });
});

describe("healerReachYards", () => {
  it("is the longest core heal with the healer's talents", () => {
    expect(healerReachYards(unit("256", [PHANTOM_REACH]), 40)).toBe(46);
    expect(healerReachYards(unit("105", [ASTRAL_INFLUENCE]), 40)).toBe(45);
    expect(healerReachYards(unit("264"), 40)).toBe(40);
    // Preservation: Echo / Reversion 30 — shorter than the old flat 40
    expect(healerReachYards(unit("1468"), 40)).toBe(30);
    expect(healerReachYards(unit("1468", [ARCANE_REACH]), 40)).toBe(35);
  });

  it("falls back for a spec it does not list", () => {
    expect(healerReachYards(unit("71"), 40)).toBe(40);
  });
});

describe("dispelReachYards", () => {
  it("uses the dispeller's own cleanse, talents included", () => {
    const pres = CLEANSE_SPELLS_BY_TYPE.Poison["1468"];
    const dev = CLEANSE_SPELLS_BY_TYPE.Poison["1467"];
    expect(dispelReachYards(unit("1468"), pres)).toBe(30); // Naturalize
    expect(dispelReachYards(unit("1467"), dev)).toBe(25); // Expunge
    expect(
      dispelReachYards(
        unit("256", [PHANTOM_REACH]),
        CLEANSE_SPELLS_BY_TYPE.Magic["256"],
      ),
    ).toBe(46);
  });

  it("offensive purges are 30 yd, not 40", () => {
    expect(dispelReachYards(unit("262"), PURGE_SPELLS_BY_SPEC["262"])).toBe(30);
    expect(
      dispelReachYards(
        unit("258", [PHANTOM_REACH]),
        PURGE_SPELLS_BY_SPEC["258"],
      ),
    ).toBeCloseTo(34.5, 5);
  });

  it("a spec with no listed spell keeps the old 40", () => {
    expect(dispelReachYards(unit("265"), PURGE_SPELLS_BY_SPEC["265"])).toBe(40);
  });
});

describe("ccThreatReachYards / ccThreatRadiusYards (GH #83)", () => {
  it("a targeted CC is its cast range, a caster-centred one its radius", () => {
    expect(ccThreatReachYards(null, "408")).toBe(5); // Kidney Shot
    expect(ccThreatReachYards(null, "118")).toBe(30); // Polymorph
    expect(ccThreatReachYards(null, "8122")).toBe(8); // Psychic Scream
  });

  it("an aura id resolves through the cast that triggers it", () => {
    // Fear's aura 118699 carries no range; the Fear cast 5782 is 30 yd
    expect(ccThreatReachYards(null, "118699")).toBe(30);
  });

  it("R26: Song of Chi-Ji reaches 15 yd by its cast id and by its aura id, not DB2's 40 / placeholder", () => {
    expect(ccThreatReachYards(null, "198898")).toBe(15);
    expect(ccThreatReachYards(null, "198909")).toBe(15);
    // the exposure radius adds the close-in of a reach past the melee split
    expect(ccThreatRadiusYards(null, "198898")).toBe(
      15 + CC_CLOSE_IN_RANGED_YD,
    );
    // the cast range itself (what a kick reads) stays DB2's
    expect(spellRangeForCaster(null, "198898")).toBe(40);
  });

  it("the 100 yd 'vision range' placeholder is not a range", () => {
    expect(ccThreatReachYards(null, "3355")).toBeNull(); // Freezing Trap aura
  });

  it("T311: 没有自身射程的效果光环,威胁半径取它的施法", () => {
    // Shockwave's stun has no reach row; the 46968 press reaches 10 yd, a
    // melee-split reach
    expect(ccThreatReachYards(null, "132168")).toBeNull();
    expect(ccThreatRadiusYards(null, "132168")).toBe(10 + CC_CLOSE_IN_MELEE_YD);
    expect(ccThreatRadiusYards(null, "132168")).toBe(
      ccThreatRadiusYards(null, "46968"),
    );
    // every control aura the resolution moves off the 40 yd fallback, by the
    // radius its press gives (aura ← press)
    const resolved: Record<string, number> = {
      "3355": 44, // Freezing Trap ← 187650, thrown 40 yd + its 3 yd area
      "203337": 44, // Freezing Trap (Diamond Ice) ← 187650
      "24394": 41, // Intimidation ← 474421 (19577 has no reach)
      "82691": 39, // Ring of Frost ← 113724, placed 30 yd + 8
      "117526": 36, // Binding Shot ← 109248, placed 30 yd + 5
      "132168": 23, // Shockwave ← 46968
      "163505": 18, // Rake ← 1822
      "207685": 39, // Sigil of Misery ← 207684, placed 30 yd + 8
      "255941": 15, // Wake of Ashes ← 255937
      "353084": 39.5, // Ring of Fire ← 353082, placed 30 yd + 8.5
      "372245": 57, // Terror of the Skies ← Deep Breath 357210, the widest
    };
    for (const [aura, yd] of Object.entries(resolved)) {
      expect(ccThreatReachYards(null, aura), aura).toBeNull();
      expect(ccThreatRadiusYards(null, aura), aura).toBe(yd);
    }
  });

  it("T311: 光环自己有射程行时不换成按键的(电能图腾、恐惧)", () => {
    // Capacitor Totem's stun 118905: 8 yd around the totem, kept while its
    // press is not in hand (T356 below)
    expect(ccThreatReachYards(null, "118905")).toBe(8);
    expect(ccThreatRadiusYards(null, "118905")).toBe(8 + CC_CLOSE_IN_MELEE_YD);
    const p85 = (id: string) =>
      (closeIn as { spells: Record<string, { p85: number }> }).spells[id]!.p85;
    expect(ccThreatRadiusYards(null, "118699")).toBeCloseTo(
      30 + p85("118699"),
      5,
    );
  });

  it("T356: 电能图腾按键在手时,威胁半径是按键能放到的距离(40 码上限内)", () => {
    // user ruling 2026-11-29: the press ready → the totem can go down
    // anywhere in its 40 yd range, and stuns 8 yd around it
    expect(placingPressesOf("118905")).toEqual(["192058"]);
    const ready = ccThreatRadiusYards(null, "118905", (p) => p === "192058");
    expect(ready).toBeGreaterThanOrEqual(CC_MAX_CAST_RANGE_YARDS);
    expect(ready).toBeCloseTo(40 + 8 + CC_CLOSE_IN_RANGED_YD, 5);
    // on cooldown (or no ledger): the totem's own 8 yd, as before
    expect(ccThreatRadiusYards(null, "118905", () => false)).toBe(
      8 + CC_CLOSE_IN_MELEE_YD,
    );
    // a control with a press of its own is not widened by a ready press
    expect(ccThreatRadiusYards(null, "118699", () => true)).toBe(
      ccThreatRadiusYards(null, "118699"),
    );
  });

  it("T356: 「放下的东西周围」这一形状在数据里只有电能图腾", () => {
    // every aura of the reach table: a new one is a reach the ruling did not
    // cover — look at it before it widens a list
    const ids = Object.keys(
      (reachRaw as { spells: Record<string, unknown> }).spells,
    ).filter((id) => placingPressesOf(id).length > 0);
    expect(ids).toEqual(["118905"]);
  });

  it("T311: 缩短射程的天赋照它自己的射程算(codex 85-tk-L8-T311-1 #3)", () => {
    // Perpetual Paralysis 357495: Paralysis 20 → 15 yd
    const monk = unit("269", ["357495"]);
    const p85 = (closeIn as { spells: Record<string, { p85: number }> }).spells[
      "115078"
    ]!.p85;
    expect(ccThreatReachYards(monk, "115078")).toBe(15);
    expect(ccThreatRadiusYards(monk, "115078")).toBeCloseTo(15 + p85, 5);
    expect(ccThreatRadiusYards(null, "115078")).toBeCloseTo(20 + p85, 5);
  });

  it("T311: 加长射程的天赋不会让威胁半径变小(隆隆大地的冲击波)", () => {
    // Rumbling Earth 275339: Shockwave's cone 10 → 16 yd; 16 + the ranged
    // close-in (17) is under the untalented 10 + the melee one (23)
    const warrior = unit("71", ["275339"]);
    expect(ccThreatReachYards(warrior, "46968")).toBe(16);
    expect(ccThreatRadiusYards(warrior, "46968")).toBe(23);
    expect(ccThreatRadiusYards(warrior, "132168")).toBe(23);
    expect(ccThreatRadiusYards(unit("71"), "132168")).toBe(23);
  });

  it("T311: 沿路径冲锋的按键不给射程,光环留在 40 码兜底(codex 85-tk-L8-T311-1b #1)", () => {
    // Bull Rush 255654: range 6, no area, not aimed at a unit — it stunned a
    // healer 23.38 yd from the press (482fcaab r5 1:39)
    expect(ccThreatRadiusYards(null, "255723")).toBe(CC_MAX_CAST_RANGE_YARDS);
    // Overrun 202246: the same shape
    expect(ccThreatRadiusYards(null, "202244")).toBe(CC_MAX_CAST_RANGE_YARDS);
  });

  it("T311: 光环和施法都没有射程时仍是 40 码兜底", () => {
    // Snowdrift 389831: none of its three presses has a reach row
    expect(ccThreatRadiusYards(null, "389831")).toBe(CC_MAX_CAST_RANGE_YARDS);
    // an id with no press in the table
    expect(ccThreatRadiusYards(null, "290105")).toBe(CC_MAX_CAST_RANGE_YARDS);
  });

  it("adds the spell's measured close-in: melee runs in, ranged casts in place", () => {
    const p85 = (id: string) =>
      (closeIn as { spells: Record<string, { p85: number }> }).spells[id]!.p85;
    expect(ccThreatRadiusYards(null, "408")).toBeCloseTo(5 + p85("408"), 5); // Kidney Shot
    expect(ccThreatRadiusYards(null, "2094")).toBeCloseTo(15 + p85("2094"), 5); // Blind
    expect(ccThreatRadiusYards(null, "118")).toBeCloseTo(30 + p85("118"), 5); // Polymorph
    // the table's own shape: short CC runs in, ranged CC does not
    expect(p85("408")).toBeGreaterThan(8);
    expect(p85("118")).toBeLessThan(2);
  });

  it("falls back to the reach split for a CC with too few landings", () => {
    // Freezing Trap's cast 187650 is never an aura id → not in the table
    expect(
      (closeIn as { spells: Record<string, unknown> }).spells["187650"],
    ).toBeUndefined();
    expect(ccThreatRadiusYards(null, "187650")).toBe(
      40 + CC_CLOSE_IN_RANGED_YD,
    );
    expect(ccThreatRadiusYards(null, undefined)).toBe(CC_MAX_CAST_RANGE_YARDS);
    expect(CC_CLOSE_IN_MELEE_YD).toBeGreaterThan(CC_CLOSE_IN_RANGED_YD);
  });

  it("every fallback primary CC has a DR category (never hand-typed)", () => {
    for (const e of SPEC_PRIMARY_CC)
      expect(DR_CATEGORY_MAP[e.spellId], e.spellName).toBeTruthy();
  });
});
