/**
 * Triage 2026-09-29 missed-cleanse F-P2 / F-P3 (ruling A18 = A) and F-P1:
 * the [MINOR DISPELS] fold lists casts with what they removed; the owner's
 * purge skip uses the gap filler's own match predicate.
 */
import { CombatUnitReaction } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { purgeMatchesCast } from "../src/context/timelineSections/healerCastGapFiller";
import {
  DISPEL_EFFECT_PRESS_IDS,
  emitMinorDispelEntries,
  formatMinorDispelPart,
  MINOR_DISPEL_PASSIVE_TAG,
  MINOR_DISPEL_RIDER_TAG,
  minorDispelLineTail,
  minorDispelOffSummon,
  minorDispelPartTag,
  summonRemovalIsPrinted,
} from "../src/context/timelineSections/minorDispels";
import { BACKLASH_CC_SPELL_IDS } from "../src/data/backlashCc";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  DISPEL_PENALTY_SPELLS,
  type IDispelEvent,
  reconstructDispelSummary,
} from "../src/utils/dispelAnalysis";
import {
  addCastToIndex,
  classifyDispel,
  createCastMatchIndex,
  dispelCameWithOwnCast,
  dispelPressedBy,
} from "../src/utils/dispelKind";
import {
  makeDispelAction,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const ev = (t: number, id: string, name: string) => ({
  timeSeconds: t,
  removedSpellId: id,
  removedSpellName: name,
});

describe("formatMinorDispelPart", () => {
  it("f4647408: two Greater Purges, three removals → ×2 casts with names", () => {
    expect(
      formatMinorDispelPart({
        spellName: "Greater Purge",
        passive: false,
        events: [
          ev(60.066, "21562", "Power Word: Fortitude"),
          ev(112.649, "21562", "Power Word: Fortitude"),
          ev(112.649, "65081", "Body and Soul"),
        ],
      }),
    ).toBe(
      "Greater Purge ×2 (1:00 Power Word: Fortitude; 1:52 Power Word: Fortitude、Body and Soul)",
    );
  });
  it("WO3 #18 (eb8041ce): an Unstable Affliction removal says whether its silence landed, and is never folded into +N", () => {
    const ua = (t: number, landed: boolean) => ({
      ...ev(t, "1259790", "痛苦无常"),
      hasDispelPenalty: true,
      ...(landed ? { backlashCcSpellId: "196364" } : {}),
    });
    const out = formatMinorDispelPart({
      spellName: "Purify",
      passive: false,
      events: [
        ev(10, "172", "Corruption"),
        ev(20, "172", "Corruption"),
        ev(30, "172", "Corruption"),
        ev(40, "172", "Corruption"),
        ev(50, "172", "Corruption"),
        ua(140.76, false),
        ua(168.47, true),
      ],
    });
    expect(out).toBe(
      "Purify ×7 (0:10 Corruption; 0:20 Corruption; 0:30 Corruption; 0:40 Corruption; 2:20 Unstable Affliction — no backlash silence landed; 2:48 Unstable Affliction — backlash silence landed, +1)",
    );
  });
  it("every backlash-dispel debuff (DISPEL_PENALTY_SPELLS) is a never-folded backlash id (eval checkBacklashDispelWasPressed reads this)", () => {
    for (const id of DISPEL_PENALTY_SPELLS.keys())
      expect(BACKLASH_CC_SPELL_IDS.has(id), id).toBe(true);
  });
  it("more than four casts end in +N; removals ≤ 50 ms apart are one cast", () => {
    const out = formatMinorDispelPart({
      spellName: "Dispel Magic",
      passive: false,
      events: [
        ev(74.164, "48438", "Wild Growth"),
        ev(181.164, "33763", "Lifebloom"),
        ev(182.431, "774", "Rejuvenation"),
        ev(183.669, "774", "Rejuvenation"),
        ev(183.7, "1126", "Mark of the Wild"),
        ev(184.951, "1126", "Mark of the Wild"),
      ],
    });
    expect(out).toBe(
      "Dispel Magic ×5 (1:14 Wild Growth; 3:01 Lifebloom; 3:02 Rejuvenation; 3:03 Rejuvenation、Mark of the Wild, +1)",
    );
  });
  // T627 (GH #268 G2, ruling R179): its instants' times, as a deliberate
  // part lists its casts; past MINOR_DISPEL_CASTS_SHOWN, `+N`
  it("a passive part counts its instants and lists their times", () => {
    expect(
      formatMinorDispelPart({
        spellName: "Phantasm (passive)",
        passive: true,
        events: [ev(1, "1", "a"), ev(2, "1", "a")],
      }),
    ).toBe("Phantasm (passive) x2 (0:01, 0:02)");
    expect(
      formatMinorDispelPart({
        spellName: "Disengage (side effect of the cast)",
        passive: true,
        events: [7, 7.01, 33, 61, 62, 90].map((t) => ev(t, "1", "a")),
      }),
    ).toBe(
      "Disengage (side effect of the cast) x5 (0:07, 0:33, 1:01, 1:02, +1)",
    );
    // one instant: the line's own stamp is its time
    expect(
      formatMinorDispelPart({
        spellName: "Phantasm (passive)",
        passive: true,
        events: [ev(1, "1", "a"), ev(1.02, "2", "b")],
      }),
    ).toBe("Phantasm (passive)");
  });
});

describe("F11: a rider that came with its own cast is not `(passive)`", () => {
  const TELEPORT = "48020"; // Demonic Circle: Teleport — on the rider list
  const TREE = "33891"; // Incarnation: Tree of Life — on the rider list
  const index = createCastMatchIndex();
  addCastToIndex(index, "lock", TELEPORT, "Demonic Circle: Teleport", 51_000);
  const d = (src: string, id: string, name: string, t: number) => ({
    srcUnitId: src,
    spellId: id,
    spellName: name,
    timestamp: t,
  });

  it("the list still makes it a rider, cast or no cast", () => {
    const pressed = d("lock", TELEPORT, "Demonic Circle: Teleport", 51_040);
    const unpressed = d("druid", TREE, "Incarnation: Tree of Life", 90_000);
    expect(classifyDispel(index, pressed)).toBe("rider");
    expect(classifyDispel(index, unpressed)).toBe("rider");
    expect(dispelCameWithOwnCast(index, pressed)).toBe(true);
    // leaving the form: the removal is credited to 33891, no cast of it
    expect(dispelCameWithOwnCast(index, unpressed)).toBe(false);
    // the window is the classifier's own: 1 s either side, not 1.001
    expect(
      dispelCameWithOwnCast(
        index,
        d("lock", TELEPORT, "Demonic Circle: Teleport", 52_001),
      ),
    ).toBe(false);
  });

  it("the tag follows the cast, and only on a rider", () => {
    expect(
      minorDispelPartTag({ dispelKind: "rider", riderOfOwnCast: true }),
    ).toBe(MINOR_DISPEL_RIDER_TAG);
    expect(minorDispelPartTag({ dispelKind: "rider" })).toBe(
      MINOR_DISPEL_PASSIVE_TAG,
    );
    expect(minorDispelPartTag({ dispelKind: "proc" })).toBe(
      MINOR_DISPEL_PASSIVE_TAG,
    );
    expect(minorDispelPartTag({ dispelKind: "deliberate" })).toBeUndefined();
    expect(MINOR_DISPEL_RIDER_TAG).not.toMatch(/passive/);
  });

  it("the fold keeps the two apart for one unit and one spell", () => {
    const e = (t: number, over: Partial<IDispelEvent>): IDispelEvent =>
      ({
        timeSeconds: t,
        sourceName: "Druid",
        dispelSpellName: "Incarnation: Tree of Life",
        removedSpellId: "1",
        removedSpellName: "Chilled",
        priority: "Low",
        dispelKind: "rider",
        ...over,
      }) as IDispelEvent;
    const lines: string[] = [];
    emitMinorDispelEntries({
      dispelSummary: {
        allyCleanse: [
          e(22, { riderOfOwnCast: true }),
          e(126, { riderOfOwnCast: true }),
          e(60, {}),
        ],
        ourPurges: [],
        hostilePurges: [],
      } as never,
      pid: (n: string) => `2(${n})`,
      enemyPid: (n: string) => `4(${n})`,
      enemyDispelSummary: undefined,
      addEntry: ((_: number, line: string) => lines.push(line)) as never,
      _allUnits: [],
    });
    // T119 (ruling R49 = A): the passive part states no time, so it is on
    // its own line at its own first removal, never at the 0:22 of another
    expect(lines).toEqual([
      "0:22  [MINOR DISPELS]   2(Druid): Incarnation: Tree of Life (side effect of the cast) x2 (0:22, 2:06) (low-priority, folded)",
      "1:00  [MINOR DISPELS]   2(Druid): Incarnation: Tree of Life (passive) (low-priority, folded)",
    ]);
  });

  it("T119 (cf63da4a r0 0:22): each non-deliberate part on its own line at its first removal; the deliberate parts share one; one rendered second, one line", () => {
    const e = (
      t: number,
      spell: string,
      over: Partial<IDispelEvent>,
    ): IDispelEvent =>
      ({
        timeSeconds: t,
        sourceName: "Monk",
        dispelSpellName: spell,
        removedSpellId: "9990001",
        removedSpellName: "Earthbind",
        priority: "Low",
        dispelKind: "rider",
        ...(over.dispelKind === undefined ? { riderOfOwnCast: true } : {}),
        ...over,
      }) as IDispelEvent;
    const lines: string[] = [];
    emitMinorDispelEntries({
      dispelSummary: {
        allyCleanse: [
          e(22.93, "Swift Art", {}),
          e(63.55, "Swift Art", {}),
          e(107.74, "Swift Art", {}),
          e(103.535, "Fortifying Brew", {}),
          // a deliberate Detox at 0:30 and 1:20: one line at 0:30, its own
          // times listed
          e(30.2, "Detox", { dispelKind: "deliberate" }),
          e(80.4, "Detox", { dispelKind: "deliberate" }),
          // a proc in the Fortifying Brew's rendered second shares its line
          e(103.9, "Cleanse the Weak", {
            dispelKind: "proc",
          }),
        ],
        ourPurges: [],
        hostilePurges: [],
      } as never,
      pid: (n: string) => `1(${n})`,
      enemyPid: (n: string) => `4(${n})`,
      enemyDispelSummary: undefined,
      addEntry: ((_: number, line: string) => lines.push(line)) as never,
      _allUnits: [],
    });
    expect(lines).toEqual([
      "0:22  [MINOR DISPELS]   1(Monk): Swift Art (side effect of the cast) x3 (0:22, 1:03, 1:47) (low-priority, folded)",
      "0:30  [MINOR DISPELS]   1(Monk): Detox ×2 (0:30 Earthbind; 1:20 Earthbind) (low-priority, folded)",
      "1:43  [MINOR DISPELS]   1(Monk): Fortifying Brew (side effect of the cast), Cleanse the Weak (passive) (low-priority, folded)",
    ]);
  });
});

describe("T130 — a press with no cast row is not part of an older cast", () => {
  it("d7fbdf1a r4: a 1:45 Purify with no cast row stays its own press beside a 1:16 cast", () => {
    const priest = makeUnit("priest", {
      name: "Priest",
      spellCastEvents: [
        makeSpellCastEvent("527", 1_000 + 76_000, "x", "X", "priest", "Priest"),
      ],
    });
    const ev = (t: number, removed: string): IDispelEvent =>
      ({
        timeSeconds: t,
        sourceName: "Priest",
        dispelSpellId: "527",
        dispelSpellName: "Purify",
        removedSpellId: removed,
        removedSpellName: removed === "445474" ? "Wither" : "Earthbind",
        priority: "Low",
        dispelKind: "deliberate",
      }) as IDispelEvent;
    const lines: string[] = [];
    emitMinorDispelEntries({
      dispelSummary: {
        allyCleanse: [
          ev(76.0, "116947"),
          ev(76.0, "445474"),
          ev(105.159, "445474"),
        ],
        ourPurges: [],
        hostilePurges: [],
      } as never,
      pid: (n: string) => `5(${n})`,
      enemyPid: (n: string) => `4(${n})`,
      enemyDispelSummary: undefined,
      addEntry: ((_: number, line: string) => lines.push(line)) as never,
      _allUnits: [priest] as never,
      matchStartMs: 1_000,
    });
    expect(lines).toEqual([
      "1:16  [MINOR DISPELS]   5(Priest): Purify ×2 (1:16 Earthbind、Wither; 1:45 Wither) (low-priority, folded)",
    ]);
  });
});

describe("T215 — a channel's ticks are listed under its press", () => {
  it("ae1d0895 r0: three Kleptomania channels read as three presses with what each stole", () => {
    const mage = makeUnit("mage", {
      name: "Mage",
      spellCastEvents: [52_400, 82_405, 106_372].map((t) =>
        makeSpellCastEvent("198100", 1_000 + t, "x", "X", "mage", "Mage"),
      ),
    });
    const ev = (t: number, name: string): IDispelEvent =>
      ({
        timeSeconds: t,
        sourceName: "Mage",
        dispelSpellId: "1231112",
        dispelSpellName: "Spellsteal",
        removedSpellId: name,
        removedSpellName: name,
        priority: "Low",
        dispelKind: "deliberate",
        isSpellSteal: true,
      }) as IDispelEvent;
    const lines: string[] = [];
    emitMinorDispelEntries({
      dispelSummary: {
        allyCleanse: [],
        ourPurges: [
          ev(52.41, "Lifebloom"),
          ev(52.76, "Rejuvenation"),
          ev(53.11, "Mark of the Wild"),
          ev(82.75, "Regrowth"),
          ev(107.1, "Eternal Flame"),
          ev(109.9, "Rejuvenation"),
        ],
        hostilePurges: [],
      } as never,
      pid: (n: string) => `5(${n})`,
      enemyPid: (n: string) => `4(${n})`,
      enemyDispelSummary: undefined,
      addEntry: ((_: number, line: string) => lines.push(line)) as never,
      _allUnits: [mage] as never,
      matchStartMs: 1_000,
    });
    expect(lines).toEqual([
      "0:52  [MINOR DISPELS]   5(Mage): Spellsteal ×3 (0:52 Lifebloom、Rejuvenation、Mark of the Wild; 1:22 Regrowth; 1:47 Eternal Flame、Rejuvenation) (low-priority, folded)",
    ]);
  });
});

describe("codex T130-2 — a cast row logged after its removals keeps them one press", () => {
  it("Purify casts at 1.000 s and 10.200 s, removals at 10.000 s and 10.074 s → one press", () => {
    const priest = makeUnit("priest", {
      name: "Priest",
      spellCastEvents: [
        makeSpellCastEvent("527", 1_000 + 1_000, "x", "X", "priest", "Priest"),
        makeSpellCastEvent("527", 1_000 + 10_200, "x", "X", "priest", "Priest"),
      ],
    });
    const ev = (t: number, removed: string, name: string): IDispelEvent =>
      ({
        timeSeconds: t,
        sourceName: "Priest",
        dispelSpellId: "527",
        dispelSpellName: "Purify",
        removedSpellId: removed,
        removedSpellName: name,
        priority: "Low",
        dispelKind: "deliberate",
      }) as IDispelEvent;
    const lines: string[] = [];
    emitMinorDispelEntries({
      dispelSummary: {
        allyCleanse: [
          ev(10.0, "116947", "Earthbind"),
          ev(10.074, "445474", "Wither"),
        ],
        ourPurges: [],
        hostilePurges: [],
      } as never,
      pid: (n: string) => `5(${n})`,
      enemyPid: (n: string) => `4(${n})`,
      enemyDispelSummary: undefined,
      addEntry: ((_: number, line: string) => lines.push(line)) as never,
      _allUnits: [priest] as never,
      matchStartMs: 1_000,
    });
    expect(lines).toEqual([
      "0:10  [MINOR DISPELS]   5(Priest): Purify ×1 (0:10 Earthbind、Wither) (low-priority, folded)",
    ]);
  });
});

describe("purgeMatchesCast (F-P1)", () => {
  it("same target within 50 ms", () => {
    const p = { targetName: "X", timeSeconds: 10 };
    expect(purgeMatchesCast(p, { destUnitName: "X", timeSeconds: 10.04 })).toBe(
      true,
    );
    expect(purgeMatchesCast(p, { destUnitName: "X", timeSeconds: 10.06 })).toBe(
      false,
    );
    expect(purgeMatchesCast(p, { destUnitName: "Y", timeSeconds: 10 })).toBe(
      false,
    );
  });
});

describe("purgeMatchesCast — the cast must be the dispel (5677ba13 Holy Fire)", () => {
  it("a different spell on the same target in the same 50 ms does not match", () => {
    const p = { targetName: "X", timeSeconds: 10, dispelSpellId: "528" };
    expect(
      purgeMatchesCast(p, {
        destUnitName: "X",
        timeSeconds: 10,
        spellId: "14914",
      }),
    ).toBe(false);
    expect(
      purgeMatchesCast(p, {
        destUnitName: "X",
        timeSeconds: 10,
        spellId: "528",
      }),
    ).toBe(true);
    expect(purgeMatchesCast(p, { destUnitName: "X", timeSeconds: 10 })).toBe(
      true,
    );
  });
  it("codex review: two different ids that are both missing from the name table are not the same spell", () => {
    const p = { targetName: "X", timeSeconds: 10, dispelSpellId: "999999901" };
    expect(
      purgeMatchesCast(p, {
        destUnitName: "X",
        timeSeconds: 10,
        spellId: "999999902",
      }),
    ).toBe(false);
    // the same unknown id still matches itself
    expect(
      purgeMatchesCast(p, {
        destUnitName: "X",
        timeSeconds: 10,
        spellId: "999999901",
      }),
    ).toBe(true);
  });
});

describe("dispelPressedBy — a press on a teammate logged as the recipient's dispel (fact7 D18)", () => {
  const BANDAGE = "212640";
  const index = () => {
    const i = createCastMatchIndex();
    addCastToIndex(i, "hunter", BANDAGE, "Mending Bandage", 26_100, "warlock");
    return i;
  };
  const row = (timestamp: number, srcUnitId = "warlock") => ({
    srcUnitId,
    spellId: BANDAGE,
    spellName: "Mending Bandage",
    timestamp,
  });

  it("d2e6e70b 0:26: the hunter's cast aimed at the warlock explains the warlock's self rows", () => {
    expect(dispelPressedBy(index(), row(26_200))).toBe("hunter");
  });
  it("out of the match window, or a cast of the unit's own, names nobody", () => {
    expect(dispelPressedBy(index(), row(40_000))).toBeUndefined();
    const own = index();
    addCastToIndex(own, "warlock", BANDAGE, "Mending Bandage", 26_100);
    expect(dispelPressedBy(own, row(26_200))).toBeUndefined();
  });
  it("a cast aimed at another unit is not this unit's press", () => {
    expect(dispelPressedBy(index(), row(26_200, "priest"))).toBeUndefined();
  });
});

describe("reconstructDispelSummary — a pet's press on its owner is the owner's dispel", () => {
  const T0 = 1_000_000;
  const CHILLED = "205708";
  const MASTERS_CALL = "Master's Call";
  const summary = (ownerId: string) => {
    const hunter = makeUnit("hunter", {
      name: "Hunter-R-US",
      reaction: CombatUnitReaction.Friendly,
      actionOut: [
        {
          ...makeDispelAction(
            T0 + 23_000,
            "hunter",
            "hunter",
            "357148",
            CHILLED,
            "Chilled",
          ),
          spellName: MASTERS_CALL,
        },
      ],
    });
    const pet = makeUnit("pet", {
      name: "Raptor",
      ownerId,
      reaction: CombatUnitReaction.Friendly,
      spellCastEvents: [
        {
          ...makeSpellCastEvent(
            "53271",
            T0 + 23_000,
            "hunter",
            "Hunter-R-US",
            "pet",
            "Raptor",
          ),
          spellName: MASTERS_CALL,
        },
      ],
    });
    return reconstructDispelSummary(
      [hunter] as never,
      [] as never,
      { startTime: T0, endTime: T0 + 120_000 },
      [pet] as never,
    ).allyCleanse;
  };

  it("85a6cad9 0:23: the pet's cast is the hunter's press, filed under the hunter", () => {
    const [e] = summary("hunter");
    expect(e?.sourceName).toBe("Hunter-R-US");
    expect(e?.dispelKind).toBe("deliberate");
  });
  it("a pet with no owner on the log stays the actor", () => {
    expect(summary("0000000000000000")[0]?.sourceName).toBe("Raptor");
  });
});

describe("T489 (裁决 R124): 目标是召唤物的驱散写出来、不进统计", () => {
  const T0 = 1_000_000;
  const ICE_WALL = "353703";
  const row = (
    ms: number,
    src: string,
    dest: string,
    spellId: string,
    removed: string,
    removedName: string,
  ) => ({
    ...makeDispelAction(T0 + ms, src, dest, spellId, removed, removedName),
    spellName: "Mass Dispel",
  });
  const round = (wallOwner: string) => {
    const priest = makeUnit("priest", {
      name: "Priest-R-US",
      reaction: CombatUnitReaction.Friendly,
      spellCastEvents: [
        {
          ...makeSpellCastEvent(
            "32375",
            T0 + 37_000,
            "",
            "",
            "priest",
            "Priest-R-US",
          ),
          spellName: "Mass Dispel",
        },
      ],
      actionOut: [
        row(37_579, "priest", "monk", "32375", "445474", "Wither"),
        row(37_579, "priest", "wall", "39897", ICE_WALL, "Ice Wall"),
      ],
    });
    const monk = makeUnit("monk", {
      name: "Monk-R-US",
      reaction: CombatUnitReaction.Friendly,
    });
    const mage = makeUnit("mage", {
      name: "Mage-R-US",
      reaction: CombatUnitReaction.Hostile,
    });
    const wall = makeUnit("wall", {
      name: "Ice Wall",
      ownerId: wallOwner,
      reaction: CombatUnitReaction.Hostile,
    });
    const units = [priest, monk, mage, wall];
    const ds = reconstructDispelSummary(
      [priest, monk] as never,
      [mage] as never,
      { startTime: T0, endTime: T0 + 120_000, units: units as never },
      [],
      [wall] as never,
    );
    return { ds, units };
  };

  it("51cdd502 0:37: 敌方法师墙上的冰墙被群体驱散拿掉 —— 单独一类，三个旧桶不变", () => {
    const { ds } = round("mage");
    expect(ds.summonTargetDispels).toHaveLength(1);
    expect(ds.summonTargetDispels?.[0]).toMatchObject({
      removedSpellId: ICE_WALL,
      targetSummonUnitId: "wall",
      targetOwnerName: "Mage-R-US",
      targetOwnerFriendly: false,
      sourceFriendly: true,
    });
    expect(ds.allyCleanse.map((e) => e.removedSpellId)).toEqual(["445474"]);
    expect(ds.ourPurges).toEqual([]);
    expect(ds.hostilePurges).toEqual([]);
    expect(ds.missedPurgeWindows).toEqual([]);
  });
  it("对照: 主人不在名册上的单位不进任何一类", () => {
    const { ds } = round("0000000000000000");
    expect(ds.summonTargetDispels).toBeUndefined();
  });
  it("[MINOR DISPELS] 把它并进同一次按键，并写明是谁的召唤物", () => {
    const { ds, units } = round("mage");
    const lines: string[] = [];
    emitMinorDispelEntries({
      dispelSummary: ds,
      pid: (n: string) => `2(${n.split("-")[0]})`,
      enemyPid: (n: string) => `5(${n.split("-")[0]})`,
      enemyDispelSummary: undefined,
      addEntry: ((_: number, line: string) => lines.push(line)) as never,
      _allUnits: units as never,
      matchStartMs: T0,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^0:37 {2}\[MINOR DISPELS\] {3}2\(Priest\): Mass Dispel ×1 \(0:37 Wither、Ice Wall \(off 5\(Mage\)'s \w+\)\) \(low-priority, folded\)$/,
    );
    expect(lines[0]).toContain(minorDispelOffSummon("5(Mage)'s guardian"));
  });
  it("用户裁决 12-03 (1)=b: 召唤物身上被动/附带的驱散不写", () => {
    const e = (over: Partial<IDispelEvent>) =>
      ({
        timeSeconds: 20,
        dispelSpellId: "x",
        dispelSpellName: "Wilderness Medicine",
        removedSpellId: "188389",
        removedSpellName: "Flame Shock",
        sourceName: "Hunter",
        isPetDispel: false,
        priority: "Low",
        dispelKind: "proc",
        ...over,
      }) as IDispelEvent;
    const lines: string[] = [];
    emitMinorDispelEntries({
      dispelSummary: {
        allyCleanse: [e({ timeSeconds: 20.2 })],
        ourPurges: [],
        hostilePurges: [],
        summonTargetDispels: [
          e({
            targetSummonUnitId: "Pet-0-1-2-3-4-5",
            targetOwnerName: "Hunter",
            targetOwnerFriendly: true,
            sourceFriendly: true,
          }),
        ],
      } as never,
      pid: (n: string) => `1(${n})`,
      enemyPid: (n: string) => `4(${n})`,
      enemyDispelSummary: undefined,
      addEntry: ((_: number, line: string) => lines.push(line)) as never,
      _allUnits: [],
    });
    expect(lines).toEqual([
      "0:20  [MINOR DISPELS]   1(Hunter): Wilderness Medicine (passive) (low-priority, folded)",
    ]);
  });
  describe("codex 85-tk-L8-T489-1", () => {
    const ev = (over: Partial<IDispelEvent>) =>
      ({
        dispelSpellId: "527",
        dispelSpellName: "Purify",
        removedSpellId: "172",
        removedSpellName: "Corruption",
        sourceName: "Priest",
        isPetDispel: false,
        priority: "Low",
        dispelKind: "deliberate",
        ...over,
      }) as IDispelEvent;
    const offPet = {
      targetSummonUnitId: "Pet-0-1-2-3-4-5",
      targetOwnerName: "Hunter",
      targetOwnerFriendly: true,
      sourceFriendly: true,
    };
    const emit = (
      summary: Partial<Record<string, IDispelEvent[]>>,
      roundEndAtMs?: number,
    ) => {
      const lines: string[] = [];
      emitMinorDispelEntries({
        dispelSummary: {
          allyCleanse: [],
          ourPurges: [],
          hostilePurges: [],
          ...summary,
        } as never,
        pid: (n: string) => `1(${n})`,
        enemyPid: (n: string) => `4(${n})`,
        enemyDispelSummary: undefined,
        addEntry: ((_: number, line: string) => lines.push(line)) as never,
        _allUnits: [],
        ...(roundEndAtMs === undefined ? {} : { roundEndAtMs }),
      });
      return lines;
    };

    it("#2: 第五次施放拿掉的是召唤物身上的效果 —— 照样列出，不进 +N", () => {
      const lines = emit({
        allyCleanse: [10, 20, 30, 40].map((t) => ev({ timeSeconds: t })),
        summonTargetDispels: [
          ev({
            timeSeconds: 50,
            removedSpellId: "188389",
            removedSpellName: "Flame Shock",
            ...offPet,
          }),
        ],
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("Purify ×5");
      expect(lines[0]).toContain("0:50 Flame Shock (off 1(Hunter)'s pet)");
      expect(lines[0]).not.toContain("+1");
    });

    it("折叠前按每笔普通驱散截断，保留恰在回合结束的事件", () => {
      const summary = {
        ourPurges: [
          ev({ timeSeconds: 30 }),
          ev({ timeSeconds: 86.998 }),
          ev({ timeSeconds: 87.118, removedSpellName: "Renew" }),
        ],
      };
      expect(emit(summary, 86_998)).toEqual([
        "0:30  [MINOR DISPELS]   1(Priest): Purify ×2 (0:30 Corruption; 1:26 Corruption) (low-priority, folded)",
      ]);
      expect(emit(summary, 87_118)[0]).toContain("Purify ×3");
    });

    it("#7: 回合结束之后的召唤物驱散不写", () => {
      const late = {
        summonTargetDispels: [ev({ timeSeconds: 61, ...offPet })],
      };
      expect(emit(late, 60_000)).toEqual([]);
      expect(emit(late, 62_000)).toHaveLength(1);
    });

    it("用户裁决 12-03 (3)=b: 含有召唤物身上 High / Critical 驱散的那一行不带 (low-priority, folded)", () => {
      const at = { timeSeconds: 50, ...offPet };
      const tail = "(low-priority, folded)";
      for (const priority of ["High", "Critical"] as const) {
        const [line] = emit({ summonTargetDispels: [ev({ ...at, priority })] });
        expect(line).toBe(
          "0:50  [MINOR DISPELS]   1(Priest): Purify ×1 (0:50 Corruption (off 1(Hunter)'s pet))",
        );
      }
      // 对照: Low 的照旧带尾巴
      expect(emit({ summonTargetDispels: [ev(at)] })[0]).toContain(tail);
      expect(minorDispelLineTail([{ priority: "High" }])).toBe(` ${tail}`);
    });
    it("用户裁决 12-03 (1)=b: 只有主动按键的才写 (summonRemovalIsPrinted)", () => {
      expect(summonRemovalIsPrinted({ dispelKind: "deliberate" })).toBe(true);
      expect(summonRemovalIsPrinted({ dispelKind: "proc" })).toBe(false);
      expect(summonRemovalIsPrinted({ dispelKind: "rider" })).toBe(false);
      expect(
        emit({
          summonTargetDispels: [
            ev({ timeSeconds: 50, dispelKind: "rider", ...offPet }),
          ],
        }),
      ).toEqual([]);
    });

    it("#5: 群体驱散的两个效果 id 都算同一次按键", () => {
      expect(DISPEL_EFFECT_PRESS_IDS["32592"]).toBe("32375");
      expect(DISPEL_EFFECT_PRESS_IDS["39897"]).toBe("32375");
    });
  });

  it("表里的每个效果 id 和它的按键 id 都是语料里见过的法术", async () => {
    const observed = new Set<string>(
      (await import("../src/data/observedSpellIdsGenerated.json")).default.map(
        String,
      ),
    );
    for (const [effect, press] of Object.entries(DISPEL_EFFECT_PRESS_IDS)) {
      expect(observed.has(effect), effect).toBe(true);
      expect(observed.has(press), press).toBe(true);
    }
  });
});
