import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { spellEffectData } from "../src/data/spellEffectData";
import { CLOAK_LONGEST_S, cloakPressMs } from "../src/utils/cloakLandedMagic";
import { killAttemptImmunityUpTimeReadingOf } from "../src/utils/killAttempts";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

/**
 * FIX-CLOAK-SHARE (user ruling 2026-12-26): magic of a melee- or ranged-class
 * attack that landed through Cloak of Shadows after its first second leaves
 * the covered part of a KILL ATTEMPT's share and stays in the total; the 50 %
 * bar is unchanged. Regression round full17 round 8, 3:02 (raw rows, no
 * player names): press 370 ms before the attempt, 237,183 of 342,244 was
 * landed ranged-class shadow, 141,154.5 refused — 78.3 % before, 29.2 % after.
 */
beforeAll(() => ensureAnalysisData());

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const CLOAK = "31224";
const BLESSING_OF_SPELLWARDING = "204018";
const BLACK_ARROW = "466930"; // shadow, ranged class
const JUDGMENT = "20271"; // holy, melee class
const CHAOS_BOLT = "116858"; // shadow + fire, a spell roll
const SHADOW = "0x20";
const HOLY = "0x2";
const PHYSICAL = "0x1";

interface Hit {
  at: number;
  id: string;
  school: string;
  amount: number;
  event?: LogEvent;
  /** eaten by a shield: this much, `whole` = all of it */
  absorbed?: number;
  whole?: boolean;
  /** the absorb row alone, with no row of the hit itself */
  bare?: boolean;
}

function reading(
  hits: Hit[],
  over: {
    presses?: number[];
    from?: number;
    to?: number;
    attempt?: [number, number];
    aura?: string;
  } = {},
) {
  const { presses = [20], from = 20, to = 25, aura = CLOAK } = over;
  const [lo, hi] = over.attempt ?? [20, 30];
  const damageIn: unknown[] = [];
  const absorbsIn: unknown[] = [];
  const missesIn: unknown[] = [];
  let line = 0;
  for (const h of hits) {
    const base = {
      spellId: h.id,
      spellName: h.id,
      srcUnitId: "F1",
      srcUnitName: "F1",
      destUnitId: "E1",
      destUnitName: "E1",
      timestamp: at(h.at),
    };
    const event = h.event ?? LogEvent.SPELL_DAMAGE;
    const log = (e: LogEvent, params: unknown[] = []) => ({
      event: e,
      timestamp: at(h.at),
      parameters: params,
      lineIndex: 1000 + ++line,
    });
    if (h.absorbed) {
      const parameters: unknown[] = [];
      parameters[10] = h.school;
      absorbsIn.push({
        ...base,
        spellId: "17",
        attackerId: "F1",
        attackSpellId: h.id,
        absorbedAmount: h.absorbed,
        logLine: log(LogEvent.SPELL_ABSORBED, parameters),
      });
      if (h.whole)
        missesIn.push({
          ...base,
          missType: "ABSORB",
          logLine: log(
            event === LogEvent.SPELL_PERIODIC_DAMAGE
              ? LogEvent.SPELL_PERIODIC_MISSED
              : LogEvent.SPELL_MISSED,
          ),
        });
    }
    if (!h.whole && !h.bare)
      damageIn.push({
        ...base,
        spellSchoolId: h.school,
        amount: -h.amount,
        effectiveAmount: -h.amount,
        logLine: log(event),
      });
  }
  const rogue = Object.assign(
    makeUnit("E1", {
      name: "E1",
      spec: CombatUnitSpec.Rogue_Subtlety,
      reaction: CombatUnitReaction.Hostile,
      damageIn: damageIn as never,
      absorbsIn: absorbsIn as never,
      spellCastEvents: presses.map((s) =>
        makeSpellCastEvent(CLOAK, at(s), "E1", "E1", "E1", "E1"),
      ),
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          aura,
          at(from),
          "E1",
          "E1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          aura,
          at(to),
          "E1",
          "E1",
          "BUFF",
        ),
      ],
    }),
    { missesIn },
  );
  const hunter = makeUnit("F1", {
    name: "F1",
    spec: CombatUnitSpec.Hunter_Marksmanship,
  });
  return killAttemptImmunityUpTimeReadingOf(
    { spellId: aura, fromS: from, toS: to, srcUnitId: "E1" } as never,
    rogue,
    [hunter],
    at(lo),
    at(hi),
    {
      startTime: T0,
      endTime: at(60),
      units: { E1: rogue, F1: hunter },
    } as never,
  );
}

describe("斗篷:一秒后落地的近战 / 远程类纯魔法不再算「挡得住」", () => {
  const arrow = (s: number, amount = 60_000): Hit => ({
    at: s,
    id: BLACK_ARROW,
    school: SHADOW,
    amount,
  });
  const shot = (s: number, amount = 40_000): Hit => ({
    at: s,
    id: "19434",
    school: PHYSICAL,
    amount,
  });

  it("full17 第 8 局的形状:按键在尝试开始前 370 毫秒,分子去掉、分母不变", () => {
    const r = reading([arrow(23), shot(22)], { attempt: [20.37, 30] });
    expect(r.share).toEqual({ covered: 0, total: 100_000 });
    expect(r.landedThrough).toBe(60_000);
    expect(r.covers).toBe(false);
  });
  it("近战类也一样", () => {
    const r = reading([
      { at: 22, id: JUDGMENT, school: HOLY, amount: 60_000 },
      shot(23),
    ]);
    expect(r.share).toEqual({ covered: 0, total: 100_000 });
  });
  it("第一秒内落地的不动,正好一秒起才去掉", () => {
    expect(reading([arrow(20.999), shot(22)]).share?.covered).toBe(60_000);
    expect(reading([arrow(21), shot(22)]).share?.covered).toBe(0);
  });
  it("50% 的线不变", () => {
    const bolt = (amount: number): Hit => ({
      at: 23,
      id: CHAOS_BOLT,
      school: "0x24",
      amount,
    });
    // 50 of 100 covered: a full immunity; 49 of 100: not
    expect(reading([bolt(50_000), arrow(22, 50_000)]).covers).toBe(true);
    expect(reading([bolt(49_000), arrow(22, 51_000)]).covers).toBe(false);
  });
  it("被盾吃掉的一下也算落地,一下的两行各算各的、不重不漏", () => {
    expect(
      reading([{ ...arrow(22, 50_000), absorbed: 10_000 }, shot(23)]).share,
    ).toEqual({ covered: 0, total: 100_000 });
    expect(
      reading([{ ...arrow(22, 0), absorbed: 60_000, whole: true }, shot(23)])
        .share,
    ).toEqual({ covered: 0, total: 100_000 });
  });
  it("持续伤害、法术判定、不知类别、说不清是不是一跳的吸收:都不动", () => {
    const tick = LogEvent.SPELL_PERIODIC_DAMAGE;
    const covered = (h: Hit) => reading([h, shot(23)]).share?.covered;
    expect(covered({ ...arrow(22), event: tick })).toBe(60_000);
    expect(
      covered({ ...arrow(22, 0), event: tick, absorbed: 60_000, whole: true }),
    ).toBe(60_000);
    expect(covered({ ...arrow(22, 0), absorbed: 60_000, bare: true })).toBe(
      60_000,
    );
    expect(
      covered({ at: 22, id: CHAOS_BOLT, school: "0x24", amount: 60_000 }),
    ).toBe(60_000);
    expect(
      covered({ at: 22, id: "999999999", school: SHADOW, amount: 60_000 }),
    ).toBe(60_000);
  });
  it("混合学派本来就不在分子里,照旧", () => {
    const r = reading([
      { at: 22, id: BLACK_ARROW, school: "0x21", amount: 60_000 },
      shot(23),
    ]);
    expect(r.share).toEqual({ covered: 0, total: 100_000 });
    expect(r.landedThrough).toBeUndefined();
  });
  it("同一次按键里重新上身,不重新开始第一秒", () => {
    const r = reading([arrow(23.2), shot(24)], { from: 23, to: 25 });
    expect(r.share?.covered).toBe(0);
  });
  it("找不到按键的斗篷不推断,照旧", () => {
    for (const presses of [[], [5]])
      expect(reading([arrow(23), shot(22)], { presses }).share?.covered).toBe(
        60_000,
      );
  });
  it("别的单学派免疫不受影响", () => {
    const r = reading([arrow(23), shot(22)], {
      aura: BLESSING_OF_SPELLWARDING,
    });
    expect(r.share).toEqual({ covered: 60_000, total: 100_000 });
  });
});

describe("cloakPressMs", () => {
  const press = (...s: number[]) =>
    makeUnit("E1", {
      spellCastEvents: s.map((x) =>
        makeSpellCastEvent(CLOAK, at(x), "E1", "E1", "E1", "E1"),
      ),
    });
  it("按键行可以比光环行晚几毫秒;取最近的一次", () => {
    expect(cloakPressMs(press(20.01), at(20))).toBe(at(20.01));
    expect(cloakPressMs(press(18, 20), at(20))).toBe(at(20));
    expect(cloakPressMs(press(21), at(20))).toBeUndefined();
  });
  it("一次按键最长撑多久:DB2 时长加虚渺斗篷的 2 秒", () => {
    expect(CLOAK_LONGEST_S).toBe(spellEffectData[CLOAK]!.durationSeconds! + 2);
    expect(cloakPressMs(press(13), at(20))).toBe(at(13));
    expect(cloakPressMs(press(12.9), at(20))).toBeUndefined();
  });
});
