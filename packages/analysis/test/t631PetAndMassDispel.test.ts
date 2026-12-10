/**
 * Pipeline T631 (user ruling R185, 2026-12-08): a pet's dispel (the Imp's
 * Singe Magic) and Mass Dispel count as feasible cleanses, behind the usual
 * cooldown, range and control doors.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { CURATED_ID_TABLES } from "../src/data/curatedIdRegistry";
import {
  canDefensiveCleanse,
  CAST_PRICED_REMOVAL_PRESS_IDS,
  castPricedRemovalBackAtMs,
  castPricedRemovalOnCooldown,
  CLEANSE_SPELLS_BY_TYPE,
  cleanseReachSweepUnits,
  cleanseReachUnitAt,
  cleanseReachYardsAt,
  cleanseRecoveryOf,
  reconstructDispelSummary,
  removalIdsInHandOver,
} from "../src/utils/dispelAnalysis";
import {
  warlockCleansePetSpans,
  warlockCleansePetUnitAt,
} from "../src/utils/warlockPet";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

const START = 1_000_000;
const IMP = "Pet-0-1-1-1-416-0000000001";
const FELHUNTER = "Pet-0-1-1-1-417-0000000002";

const cast = (srcUnitId: string, spellId: string, atMs: number) => ({
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: atMs },
  timestamp: atMs,
  srcUnitId,
  spellId,
  spellName: "x",
});

function warlockWith(petId: string, petCasts: Array<[string, number]>) {
  const rows = petCasts.map(([id, t]) => cast(petId, id, t));
  const lock = makeUnit("w", {
    name: "Lock",
    spec: CombatUnitSpec.Warlock_Affliction,
    petSpellCastEvents: rows,
  });
  const pet = makeUnit(petId, { name: "Pet", ownerId: "w" });
  Object.assign(pet, { spellCastEvents: rows as never });
  return { lock, pet };
}

describe("T631 一个专精能否净化魔法", () => {
  it("术士:小鬼在场才算,地狱犬或没有宠物不算", () => {
    const imp = warlockWith(IMP, [["89808", START + 5_000]]);
    expect(canDefensiveCleanse(imp.lock, "Magic")).toBe(true);
    const fel = warlockWith(FELHUNTER, [["19505", START + 5_000]]);
    expect(canDefensiveCleanse(fel.lock, "Magic")).toBe(false);
    const none = makeUnit("w2", { spec: CombatUnitSpec.Warlock_Destruction });
    expect(canDefensiveCleanse(none, "Magic")).toBe(false);
    // only Magic
    expect(canDefensiveCleanse(imp.lock, "Curse")).toBe(false);
  });

  it("暗牧:读不到天赋时不声称有群体驱散", () => {
    const shadow = makeUnit("s", { spec: CombatUnitSpec.Priest_Shadow });
    expect(canDefensiveCleanse(shadow, "Magic")).toBe(false);
  });

  it("小鬼换成别的宠物后,它在场的时段到换宠为止", () => {
    const { lock, pet } = warlockWith(IMP, [["89808", START + 5_000]]);
    const fel = makeUnit(FELHUNTER, { name: "Fel", ownerId: "w" });
    Object.assign(fel, {
      spellCastEvents: [cast(FELHUNTER, "19505", START + 40_000)] as never,
    });
    expect(warlockCleansePetSpans(lock, [pet, fel], START)).toEqual([
      { fromSeconds: -Infinity, toSeconds: 40 },
    ]);
  });
});

describe("T631 按键计冷却的驱散", () => {
  it("表里的每个技能都有自己的冷却,不落到默认的 8 秒", () => {
    expect(cleanseRecoveryOf("32375").cooldownSeconds).toBe(120);
    expect(cleanseRecoveryOf("89808").cooldownSeconds).toBe(15);
    for (const id of Object.keys(CAST_PRICED_REMOVAL_PRESS_IDS))
      expect(
        Object.values(CLEANSE_SPELLS_BY_TYPE.Magic).some((l) =>
          l?.includes(id),
        ),
      ).toBe(true);
  });

  it("小鬼自己按的、术士指挥恶魔按的,都在冷却内算用掉", () => {
    const { lock, pet } = warlockWith(IMP, [["89808", START + 10_000]]);
    expect(
      castPricedRemovalOnCooldown(lock, "89808", START + 20_000, [pet]),
    ).toBe(true);
    expect(
      castPricedRemovalOnCooldown(lock, "89808", START + 25_000, [pet]),
    ).toBe(false);
    // a press after the instant asked about is not a press before it
    expect(
      castPricedRemovalOnCooldown(lock, "89808", START + 9_000, [pet]),
    ).toBe(false);
    const commanded = makeUnit("w3", {
      spec: CombatUnitSpec.Warlock_Affliction,
    });
    Object.assign(commanded, {
      spellCastEvents: [cast("w3", "119905", START + 10_000)] as never,
    });
    expect(
      castPricedRemovalOnCooldown(commanded, "89808", START + 20_000, []),
    ).toBe(true);
  });

  it("群体驱散按在敌人身上也占它自己的 120 秒", () => {
    const priest = makeUnit("p", { spec: CombatUnitSpec.Priest_Shadow });
    Object.assign(priest, {
      spellCastEvents: [cast("p", "32375", START + 10_000)] as never,
    });
    expect(
      castPricedRemovalOnCooldown(priest, "32375", START + 100_000, []),
    ).toBe(true);
    expect(
      castPricedRemovalOnCooldown(priest, "32375", START + 131_000, []),
    ).toBe(false);
  });

  it("登记在 curatedIdRegistry", () => {
    expect(
      CURATED_ID_TABLES.some((t) => t.name === "CAST_PRICED_REMOVAL_PRESS_IDS"),
    ).toBe(true);
  });
});

describe("T631 漏驱散窗口", () => {
  const run = (petCasts: Array<[string, number]>, petId = IMP) => {
    const { lock, pet } = warlockWith(petId, petCasts);
    const mate = makeUnit("t", {
      name: "Mate",
      spec: CombatUnitSpec.Warrior_Arms,
    });
    Object.assign(mate, {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "118",
          START + 30_000,
          "e",
          "t",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "118",
          START + 38_000,
          "e",
          "t",
        ),
      ] as never,
    });
    const enemy = makeUnit("e", { reaction: CombatUnitReaction.Hostile });
    return reconstructDispelSummary([lock, mate], [enemy], {
      startTime: START,
      endTime: START + 120_000,
      units: { w: lock, t: mate, e: enemy, [petId]: pet },
    } as never).missedCleanseWindows;
  };

  it("小鬼在场、烧灼驱魔没按过:队友吃满的变形术是一个漏驱散窗口", () => {
    const w = run([["3110", START + 5_000]]);
    expect(w).toHaveLength(1);
    expect(w[0].cleanseWasOnCD).toBe(false);
  });

  it("烧灼驱魔 5 秒前刚按过:记为冷却中", () => {
    const w = run([["89808", START + 25_000]]);
    expect(w).toHaveLength(1);
    expect(w[0].cleanseWasOnCD).toBe(true);
  });

  it("带的是地狱犬:队里没人能驱魔法,没有窗口", () => {
    expect(run([["19505", START + 5_000]], FELHUNTER)).toHaveLength(0);
  });
});

// Review round 1 (codex 85-tk-L13-T631-1)
describe("T631 审查第一轮", () => {
  const IMP2 = "Pet-0-1-1-1-416-0000000003";
  const win = (fromS: number, toS: number) => ({
    matchStartMs: START,
    fromMs: START + fromS * 1000,
    toMs: START + toS * 1000,
  });

  it("#1 这个人手里的驱散:群体驱散按过 33.7 秒时不在手里,冷却转好后在", () => {
    const priest = makeUnit("p", { spec: CombatUnitSpec.Priest_Shadow });
    Object.assign(priest, {
      spellCastEvents: [cast("p", "32375", START + 90_758)] as never,
    });
    expect(
      removalIdsInHandOver(priest, "Magic", false, win(124.506, 130), [priest]),
    ).toEqual([]);
    expect(
      removalIdsInHandOver(priest, "Magic", false, win(211, 217), [priest]),
    ).toEqual(["32375"]);
    expect(
      (castPricedRemovalBackAtMs(priest, "32375", START + 124_506, []) -
        START) /
        1000,
    ).toBeCloseTo(210.758, 3);
  });

  it("#2 献祭了小鬼:术士自己按出的烧灼驱魔 132411 算他能驱魔法", () => {
    const lock = makeUnit("w4", { spec: CombatUnitSpec.Warlock_Affliction });
    expect(canDefensiveCleanse(lock, "Magic")).toBe(false);
    Object.assign(lock, {
      spellCastEvents: [cast("w4", "132411", START + 31_530)] as never,
    });
    expect(canDefensiveCleanse(lock, "Magic")).toBe(true);
    // …and it leaves from the warlock, with no Imp span to cut by
    expect(cleanseReachUnitAt(lock, "Magic", [lock], START + 40_000)).toBe(
      lock,
    );
    expect(
      removalIdsInHandOver(lock, "Magic", false, win(60, 66), [lock]),
    ).toEqual(["89808"]);
  });

  it("#4 群体驱散够得着的距离是射程加半径", () => {
    const priest = makeUnit("p", { spec: CombatUnitSpec.Priest_Shadow });
    expect(cleanseReachYardsAt(priest, "Magic", START, [])).toBe(45);
    const paladin = makeUnit("h", { spec: CombatUnitSpec.Paladin_Holy });
    expect(cleanseReachYardsAt(paladin, "Magic", START, [])).toBe(40);
  });

  it("#5 #11 小鬼死了:烧灼驱魔不在手里;换了第二只小鬼后从第二只算", () => {
    const { lock, pet } = warlockWith(IMP, [["3110", START + 5_000]]);
    Object.assign(pet, { deathRecords: [{ timestamp: START + 20_000 }] });
    expect(
      removalIdsInHandOver(lock, "Magic", false, win(30, 38), [lock, pet]),
    ).toEqual([]);
    const second = makeUnit(IMP2, { name: "Pet2", ownerId: "w" });
    Object.assign(second, {
      spellCastEvents: [cast(IMP2, "3110", START + 25_000)] as never,
    });
    expect(warlockCleansePetUnitAt(lock, [pet, second], START + 30_000)).toBe(
      second,
    );
    expect(warlockCleansePetUnitAt(lock, [pet, second], START + 10_000)).toBe(
      pet,
    );
    expect(
      removalIdsInHandOver(lock, "Magic", false, win(30, 38), [
        lock,
        pet,
        second,
      ]),
    ).toEqual(["89808"]);
  });

  it("#9 群体驱散的冷却按对局日期读带日期的天赋行", () => {
    const talents = {
      talentedSpellIds: new Set(["426438"]),
      talentRanks: null,
    };
    const undated = cleanseRecoveryOf("32375", undefined, "258", talents);
    const dated = cleanseRecoveryOf("32375", undefined, "258", {
      ...talents,
      logEpochMs: Date.UTC(2026, 10, 15),
    });
    expect(dated.cooldownSeconds).toBeLessThan(undated.cooldownSeconds + 1);
    expect([dated.cooldownSeconds, undated.cooldownSeconds]).toEqual([45, 60]);
  });
});

describe("T631 审查第一轮:窗口", () => {
  const run = (o: { impDiesAt?: number; stunOn?: "imp" | "lock" }) => {
    const { lock, pet } = warlockWith(IMP, [["3110", START + 5_000]]);
    if (o.impDiesAt !== undefined)
      Object.assign(pet, {
        deathRecords: [{ timestamp: START + o.impDiesAt * 1000 }],
      });
    const stun = (on: string) => [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "408",
        START + 29_000,
        "e",
        on,
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "408",
        START + 39_000,
        "e",
        on,
      ),
    ];
    if (o.stunOn === "imp")
      Object.assign(pet, { auraEvents: stun(IMP) as never });
    if (o.stunOn === "lock")
      Object.assign(lock, { auraEvents: stun("w") as never });
    const mate = makeUnit("t", {
      name: "Mate",
      spec: CombatUnitSpec.Warrior_Arms,
    });
    Object.assign(mate, {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "118",
          START + 30_000,
          "e",
          "t",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "118",
          START + 38_000,
          "e",
          "t",
        ),
      ] as never,
    });
    const enemy = makeUnit("e", { reaction: CombatUnitReaction.Hostile });
    return reconstructDispelSummary(
      [lock, mate],
      [enemy],
      {
        startTime: START,
        endTime: START + 120_000,
        units: { w: lock, t: mate, e: enemy, [IMP]: pet },
      } as never,
      [pet],
    ).missedCleanseWindows;
  };
  it("#5 唯一的小鬼在控制落地前死了:没有窗口", () => {
    expect(run({})).toHaveLength(1);
    expect(run({ impDiesAt: 20 })).toHaveLength(0);
  });
  it("#6 没见过小鬼放烧灼驱魔也按小鬼读:小鬼全程被晕没有窗口,术士被晕不影响", () => {
    expect(run({ stunOn: "imp" })).toHaveLength(0);
    expect(run({ stunOn: "lock" })).toHaveLength(1);
  });
});

// Review round 2 (codex 85-tk-L13-T631-2)
describe("T631 审查第二轮", () => {
  const IMP2 = "Pet-0-1-1-1-416-0000000003";
  it("用掉的群体驱散不替别人手里的驱散够距离;全队都用掉时照旧都算", () => {
    const priest = makeUnit("p", { spec: CombatUnitSpec.Priest_Shadow });
    Object.assign(priest, {
      spellCastEvents: [cast("p", "32375", START + 1_000)] as never,
    });
    const paladin = makeUnit("h", { spec: CombatUnitSpec.Paladin_Holy });
    const at = START + 30_000;
    expect(
      cleanseReachSweepUnits([priest, paladin], "Magic", at, [priest, paladin])
        .from,
    ).toEqual([paladin]);
    expect(
      cleanseReachSweepUnits([priest], "Magic", at, [priest]).from,
    ).toEqual([priest]);
    // back in hand after its 120 s
    expect(
      cleanseReachSweepUnits([priest, paladin], "Magic", START + 122_000, [
        priest,
        paladin,
      ]).from,
    ).toEqual([priest, paladin]);
  });

  it("窗口里转好的群体驱散:转好后还剩得下反应时间就在手里", () => {
    const priest = makeUnit("p", { spec: CombatUnitSpec.Priest_Shadow });
    Object.assign(priest, {
      spellCastEvents: [cast("p", "32375", START + 1_000)] as never,
    });
    const win = (fromS: number, toS: number) => ({
      matchStartMs: START,
      fromMs: START + fromS * 1000,
      toMs: START + toS * 1000,
    });
    // back 121 s: 3.5 s of a window to 124.5 s left
    expect(
      removalIdsInHandOver(priest, "Magic", false, win(116, 124.5), [priest]),
    ).toEqual(["32375"]);
    // 1.5 s left: not in hand
    expect(
      removalIdsInHandOver(priest, "Magic", false, win(116, 122.5), [priest]),
    ).toEqual([]);
  });

  it("#11 射程按每一刻在场的那只小鬼扫:死掉的不再算,后来的那只从它出现起算", () => {
    const { lock, pet } = warlockWith(IMP, [["3110", START + 5_000]]);
    Object.assign(pet, { deathRecords: [{ timestamp: START + 30_500 }] });
    const second = makeUnit(IMP2, { name: "Pet2", ownerId: "w" });
    Object.assign(second, {
      spellCastEvents: [cast(IMP2, "3110", START + 31_000)] as never,
    });
    const sweep = cleanseReachSweepUnits([lock], "Magic", START + 30_000, [
      lock,
      pet,
      second,
    ]);
    expect(sweep.from).toEqual([pet, second]);
    expect(sweep.ownerOf.get(second)).toBe(lock);
    expect(sweep.outAt(pet, START + 30_000)).toBe(true);
    expect(sweep.outAt(second, START + 30_000)).toBe(false);
    expect(sweep.outAt(pet, START + 32_000)).toBe(false);
    expect(sweep.outAt(second, START + 32_000)).toBe(true);
  });

  it("#6 前一只小鬼放过烧灼驱魔、已死:后一只被晕照样算被控", () => {
    const run = (firstCast: string) => {
      const { lock, pet } = warlockWith(IMP, [[firstCast, START + 5_000]]);
      Object.assign(pet, { deathRecords: [{ timestamp: START + 20_000 }] });
      const second = makeUnit(IMP2, { name: "Pet2", ownerId: "w" });
      Object.assign(second, {
        spellCastEvents: [cast(IMP2, "3110", START + 25_000)] as never,
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "408",
            START + 29_000,
            "e",
            IMP2,
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "408",
            START + 39_000,
            "e",
            IMP2,
          ),
        ] as never,
      });
      const mate = makeUnit("t", {
        name: "Mate",
        spec: CombatUnitSpec.Warrior_Arms,
      });
      Object.assign(mate, {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "118",
            START + 30_000,
            "e",
            "t",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "118",
            START + 38_000,
            "e",
            "t",
          ),
        ] as never,
      });
      const enemy = makeUnit("e", { reaction: CombatUnitReaction.Hostile });
      return reconstructDispelSummary(
        [lock, mate],
        [enemy],
        {
          startTime: START,
          endTime: START + 120_000,
          units: { w: lock, t: mate, e: enemy, [IMP]: pet, [IMP2]: second },
        } as never,
        [pet, second],
      ).missedCleanseWindows;
    };
    expect(run("3110")).toHaveLength(0);
    expect(run("89808")).toHaveLength(0);
  });
});
