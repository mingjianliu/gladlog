import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  kickClosesButtonAtDeath,
  wasSpellLockedOutThroughWindow,
} from "../src/utils/deathOutcomeAnalysis";

// T672 (user ruling R234, 2026-12-12), shaped on 605 70ff0245 r0: Skull
// Bash interrupts Convoke (Nature) at 77.960, Maim 79.475–80.354, Mighty
// Bash 81.476–82.799, the druid dies at 82.800.
const SKULL_BASH = "93985"; // DB2 lockout 3 s
const CONVOKE = "391528"; // Nature
const FLASH_OF_LIGHT = "19750"; // Holy
const MAIM = "22570";
const MIGHTY_BASH = "5211";
const IRONBARK = "102342"; // Nature, not usable while stunned
const BARKSKIN = "22812"; // Nature, usable while stunned
const STRANGULATE = "47476"; // silence
const ENEMY = "Enemy-1";
const DEATH_S = 82.8;

beforeAll(async () => {
  await ensureAnalysisData();
});

function druid(kicks: Array<[atMs: number, interrupted: string]>): ICombatUnit {
  return {
    id: "Player-1",
    name: "druid",
    info: { pvpTalents: [], talents: [] },
    auraEvents: [],
    actionIn: kicks.map(([ts, interrupted]) => ({
      spellId: SKULL_BASH,
      srcUnitId: ENEMY,
      timestamp: ts,
      extraSpellId: interrupted,
      logLine: { event: LogEvent.SPELL_INTERRUPT, timestamp: ts },
    })),
  } as unknown as ICombatUnit;
}

const stuns = {
  playerName: "druid",
  ccInstances: [
    { spellId: MAIM, atSeconds: 79.475, durationSeconds: 0.879 },
    { spellId: MIGHTY_BASH, atSeconds: 81.476, durationSeconds: 1.323 },
  ],
} as unknown as Parameters<typeof kickClosesButtonAtDeath>[0]["summary"];

const ask = (
  holder: ICombatUnit,
  spellId: string,
  extra: Partial<Parameters<typeof kickClosesButtonAtDeath>[0]> = {},
) =>
  kickClosesButtonAtDeath({
    holder,
    summary: stuns,
    hostileIds: new Set([ENEMY]),
    spellId,
    units: [holder],
    matchStartMs: 0,
    deathSeconds: DEATH_S,
    onSelf: true,
    ...extra,
  });

describe("T672 / R234 — 踢断锁住的系别和控制一起算，要有连续 1 秒可按", () => {
  it("70ff0245 r0:铁木树皮最长空档 0.516 s(踢断到 80.960,蛮力猛击 81.476 起)→ 不列", () => {
    expect(ask(druid([[77_960, CONVOKE]]), IRONBARK)).toBe(true);
  });

  it("树皮术晕里能按:踢断 80.960 结束后到死亡 1.84 s 可按 → 照列", () => {
    expect(ask(druid([[77_960, CONVOKE]]), BARKSKIN)).toBe(false);
  });

  it("没有踢断:不表态,两张单子照旧(只有控制也一样)", () => {
    expect(ask(druid([]), IRONBARK)).toBe(false);
    // the controls alone close Ironbark too: still no say here
    expect(
      ask(druid([]), IRONBARK, {
        summary: {
          playerName: "druid",
          ccInstances: [
            { spellId: MIGHTY_BASH, atSeconds: 77, durationSeconds: 6 },
          ],
        } as never,
      }),
    ).toBe(false);
  });

  it("踢断锁的是别的系(神圣):铁木不受锁 → 不表态", () => {
    expect(ask(druid([[77_960, FLASH_OF_LIGHT]]), IRONBARK)).toBe(false);
  });

  it("踢断的锁在致死窗口开始前就结束了 → 不表态", () => {
    // 3 s lock 74.0–77.0, the window starts at 77.8
    expect(ask(druid([[74_000, CONVOKE]]), IRONBARK)).toBe(false);
  });

  it("没有控制,踢断留下 ≥1 s → 照列;按键冷却到死亡前 0.5 s 才好 → 不列", () => {
    const holder = druid([[77_960, CONVOKE]]);
    const none = { playerName: "druid", ccInstances: [] } as never;
    expect(ask(holder, IRONBARK, { summary: none })).toBe(false);
    // cast at 22.3 s on a 60 s cooldown: back at 82.3 s
    const cd = {
      spellId: IRONBARK,
      cooldownSeconds: 60,
      casts: [{ timeSeconds: 22.3 }],
      availableWindows: [],
    } as never;
    expect(ask(holder, IRONBARK, { summary: none, cd })).toBe(true);
  });

  it("踢断生效后，沉默也算锁(B296e-1 #2,7686e97d r6 绞袭):铁木空档被沉默吃掉 → 不列", () => {
    // no controls (Barkskin is unsilenceable, Ironbark is not)
    const none = { playerName: "druid", ccInstances: [] } as never;
    const silenced = (from: number, to: number): ICombatUnit => {
      const u = druid([[77_960, CONVOKE]]);
      (u as unknown as { auraEvents: unknown[] }).auraEvents = [
        {
          spellId: STRANGULATE,
          srcUnitId: ENEMY,
          timestamp: from,
          logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: from },
        },
        {
          spellId: STRANGULATE,
          srcUnitId: ENEMY,
          timestamp: to,
          logLine: { event: LogEvent.SPELL_AURA_REMOVED, timestamp: to },
        },
      ];
      return u;
    };
    // kick lock to 80.960, silence 81.500–82.800: 0.54 s left
    expect(ask(silenced(81_500, 82_800), IRONBARK, { summary: none })).toBe(
      true,
    );
    // silence 82.100–82.800: 80.960–82.100 = 1.14 s left
    expect(ask(silenced(82_100, 82_800), IRONBARK, { summary: none })).toBe(
      false,
    );
    // Barkskin goes through the silence: 80.960–82.800 stays open
    expect(ask(silenced(81_500, 82_800), BARKSKIN, { summary: none })).toBe(
      false,
    );
    // no kick: the silence alone gives the predicate no say
    const noKick = silenced(78_000, 82_800);
    (noKick as unknown as { actionIn: unknown[] }).actionIn = [];
    expect(ask(noKick, IRONBARK, { summary: none })).toBe(false);
  });

  it("extraLocks 只是加进间隙规则的锁,不带就和原来一样", () => {
    const lets = () => false;
    expect(
      wasSpellLockedOutThroughWindow(
        stuns!,
        DEATH_S,
        lets,
        undefined,
        undefined,
      ),
    ).toBe(false);
    expect(
      wasSpellLockedOutThroughWindow(
        stuns!,
        DEATH_S,
        lets,
        undefined,
        undefined,
        [{ fromS: 77.96, toS: 80.96 }],
      ),
    ).toBe(true);
  });
});
