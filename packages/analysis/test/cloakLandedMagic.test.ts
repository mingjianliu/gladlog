import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { spellEffectData } from "../src/data/spellEffectData";
import { CLOAK_LONGEST_S, cloakPressMs } from "../src/utils/cloakLandedMagic";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";
import {
  at,
  BLACK_ARROW,
  BLESSING_OF_SPELLWARDING,
  CHAOS_BOLT,
  CLOAK,
  cloakRound,
  type Hit,
  HOLY,
  JUDGMENT,
  PHYSICAL,
  SHADOW,
} from "./support/cloakRound";

/**
 * FIX-CLOAK-SHARE (user ruling 2026-12-26): magic of a melee- or ranged-class
 * attack that landed through Cloak of Shadows after its first second leaves
 * the covered part of a KILL ATTEMPT's share and stays in the total; the 50 %
 * bar is unchanged. Regression round full17 round 8, 3:02 (raw rows, no
 * player names): press 370 ms before the attempt, 237,183 of 342,244 was
 * landed ranged-class shadow, 141,154.5 refused — 78.3 % before, 29.2 % after.
 */
beforeAll(() => ensureAnalysisData());

const reading = (...a: Parameters<typeof cloakRound>) =>
  cloakRound(...a).reading;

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
  it("从按键起算,不从尝试开始起算:按键后 1.1 秒、尝试开始后 0.73 秒落地的也去掉", () => {
    const over = { attempt: [20.37, 30] as [number, number] };
    expect(reading([arrow(21.1), shot(23)], over).share?.covered).toBe(0);
    expect(reading([arrow(20.99), shot(23)], over).share?.covered).toBe(60_000);
  });
  it("神圣仲裁者 1306923 是近战类(new28 第 5、6 局):落地就去掉", () => {
    const arbiter = { at: 23.015, id: "1306923", school: HOLY, amount: 60_000 };
    expect(reading([arbiter, shot(24)]).share).toEqual({
      covered: 0,
      total: 100_000,
    });
  });
  it("一次命中只有一个落地时刻:吸收行早 1 毫秒落在一秒内,跟命中行走", () => {
    // Codex review 2026-12-30: 60,000 eaten at +999 ms, the hit's row at +1,000
    const part = { ...arrow(21, 10_000), absorbed: 60_000, absorbAt: 20.999 };
    expect(reading([part, shot(23)]).share).toEqual({
      covered: 0,
      total: 110_000,
    });
    const whole = { ...arrow(21, 0), absorbed: 60_000, absorbAt: 20.999 };
    expect(reading([{ ...whole, whole: true }, shot(23)]).share).toEqual({
      covered: 0,
      total: 100_000,
    });
    // and the other way round: a hit inside the first second stays whole
    const early = { ...arrow(20.999, 10_000), absorbed: 60_000, absorbAt: 21 };
    expect(reading([early, shot(23)]).share?.covered).toBe(70_000);
  });
  it("旁边一次没被吸收的命中,不替来路不明的吸收作证", () => {
    const bare = { ...arrow(22, 0), absorbed: 60_000, bare: true };
    expect(reading([bare, arrow(22.006, 100), shot(23)]).share).toEqual({
      covered: 60_000,
      total: 100_100,
    });
    // nor one whose shield ate another amount
    const other = { ...arrow(22.006, 100), absorbed: 5_000 };
    expect(reading([bare, other, shot(23)]).share).toEqual({
      covered: 60_000,
      total: 105_100,
    });
  });
  it("一次命中吃掉的量只认一次;分不清是哪一行就都留着", () => {
    const hit = { ...arrow(22, 0), absorbed: 60_000, whole: true };
    const bare = { ...arrow(21.997, 0), absorbed: 60_000, bare: true };
    expect(reading([bare, hit, shot(23)]).share?.covered).toBe(120_000);
    // the order of the log tells: this one came after the hit
    const after = { ...bare, at: 22.003 };
    expect(reading([hit, after, shot(23)]).share?.covered).toBe(60_000);
    // two hits, two rows: whichever is whose, both landed through
    expect(reading([hit, { ...hit, at: 22.003 }, shot(23)]).share).toEqual({
      covered: 0,
      total: 160_000,
    });
  });
  // Codex review 2026-12-31: the game writes a hit's absorb rows before the hit
  it("命中行之后的吸收不是它的,哪怕数额正好", () => {
    const lost = { ...arrow(22, 100), absorbed: 60_000, logged: 0 };
    const bare = { ...arrow(22.006, 0), absorbed: 60_000, bare: true };
    expect(reading([lost, bare, shot(23)]).share).toEqual({
      covered: 60_000,
      total: 100_100,
    });
    // same millisecond: the log line decides
    expect(
      reading([lost, { ...bare, at: 22 }, shot(23)]).share?.covered,
    ).toBe(60_000);
  });
  it("同样数额的两发挨着一秒线:各归各的吸收行", () => {
    const eaten = (s: number) => ({
      ...arrow(s, 0),
      absorbed: 60_000,
      whole: true,
    });
    expect(reading([eaten(20.999), eaten(21.001), shot(23)]).share).toEqual({
      covered: 60_000,
      total: 160_000,
    });
    // one of them a tick, in one millisecond
    const tick = { ...eaten(22), event: LogEvent.SPELL_PERIODIC_DAMAGE };
    for (const two of [
      [tick, eaten(22)],
      [eaten(22), tick],
    ])
      expect(reading([...two, shot(23)]).share?.covered).toBe(60_000);
  });
  it("吸收行不越过中间那一发(哪怕那发没被吸收)去配后面的命中", () => {
    const bare = { ...arrow(22, 0), absorbed: 60_000, bare: true };
    const lost = { ...arrow(22.002, 100), absorbed: 60_000, logged: 0 };
    expect(
      reading([bare, arrow(22.001, 100), lost, shot(23)]).share?.covered,
    ).toBe(60_000);
    expect(reading([bare, lost, shot(23)]).share?.covered).toBe(0);
  });
  it("离命中行超过 50 毫秒的吸收行不算它的,哪怕中间有别的行连着", () => {
    const row = (s: number, n: number) => ({
      ...arrow(s, 0),
      absorbed: n,
      bare: true,
    });
    const lost = { ...arrow(22.03, 100), absorbed: 60_000, logged: 0 };
    expect(
      reading([row(21.95, 60_000), row(21.99, 5_000), lost, shot(23)]).share
        ?.covered,
    ).toBe(65_000);
  });
  it("旧存档没有行号:只认不晚于命中的吸收行,分不清就留着", () => {
    const old = (hits: Hit[]) =>
      reading([...hits, shot(23)], { noLines: true }).share?.covered;
    const eaten = { ...arrow(22, 0), absorbed: 60_000, whole: true };
    expect(old([{ ...eaten, absorbAt: 21.999 }])).toBe(0);
    expect(old([{ ...eaten, absorbAt: 22.001 }])).toBe(60_000);
    expect(old([{ ...eaten, at: 20.999 }, { ...eaten, at: 21.001 }])).toBe(
      60_000,
    );
    const bare = { ...arrow(21.999, 0), absorbed: 60_000, bare: true };
    expect(old([bare, eaten])).toBe(120_000);
  });
  it("几层盾分吃一次命中:几行加起来等于这次命中的吸收量", () => {
    const hit = { ...arrow(22, 1_000), absorbed: [370, 230, 58_400] };
    expect(reading([hit, shot(23)]).share).toEqual({
      covered: 0,
      total: 100_000,
    });
  });
  it("一秒边界两侧挨着的两次命中各归各的", () => {
    const before = { ...arrow(20.99, 0), absorbed: 30_000, whole: true };
    const after = { ...arrow(21.01, 0), absorbed: 50_000, whole: true };
    expect(reading([before, after, shot(23)]).share?.covered).toBe(30_000);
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
