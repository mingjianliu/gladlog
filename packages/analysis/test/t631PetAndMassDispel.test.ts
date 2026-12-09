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
  castPricedRemovalOnCooldown,
  CLEANSE_SPELLS_BY_TYPE,
  cleanseRecoveryOf,
  reconstructDispelSummary,
} from "../src/utils/dispelAnalysis";
import { warlockCleansePetSpans } from "../src/utils/warlockPet";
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
