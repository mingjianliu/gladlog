/**
 * Pipeline T479 (GH #258 A2): an effect a press holds through the unit it
 * summoned is cut when that summon's own aura is dispelled, stolen or
 * broken beside the effect's end (`summonCutCause`). 51cdd502 0:33: Ice
 * Wall `lasts 15s`, though Mass Dispel took the wall's 353703 at 0:37.6 and
 * the wall died 37 ms later. A wall killed early with no such row is
 * `destroyed` at the effect's REMOVED (user, 2026-12-03).
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { pressDuration, pressEffectCutShort } from "../src/utils/offListPress";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T = 1_000_000;
const ICE_WALL = "352278";
const WALL_AURA = "353703";
const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;

const row = (event: LogEvent, ms: number, o: object = {}) =>
  ({
    logLine: { event, timestamp: ms, parameters: [] },
    timestamp: ms,
    ...o,
  }) as never;

function iceWall(o: {
  removedAt: number;
  summonAt?: number;
  dispelAt?: number;
  dispelled?: string;
  wallAuraSrc?: string;
  diedAt?: number;
  mageDiedAt?: number;
  wallOverkillAt?: number;
}) {
  const cast = makeSpellCastEvent(ICE_WALL, T, "", "", "mage", "Mage");
  const mage = makeUnit("mage", {
    name: "Mage",
    spellCastEvents: [cast],
    auraEvents: [
      makeAuraEvent(APPLIED, ICE_WALL, T, "mage", "mage", "BUFF"),
      makeAuraEvent(REMOVED, ICE_WALL, T + o.removedAt, "mage", "mage", "BUFF"),
    ],
    deathRecords:
      o.mageDiedAt === undefined
        ? []
        : [{ timestamp: T + o.mageDiedAt } as never],
  });
  const wall = makeUnit("wall", {
    name: "Ice Wall",
    actionIn: [
      row(LogEvent.SPELL_SUMMON, T + (o.summonAt ?? 0), {
        srcUnitId: "mage",
        destUnitId: "wall",
        spellId: ICE_WALL,
      }),
      ...(o.dispelAt === undefined
        ? []
        : [
            row(LogEvent.SPELL_DISPEL, T + o.dispelAt, {
              srcUnitId: "priest",
              destUnitId: "wall",
              spellId: "32375",
              extraSpellId: o.dispelled ?? WALL_AURA,
            }),
          ]),
    ],
    auraEvents: [
      makeAuraEvent(
        APPLIED,
        WALL_AURA,
        T,
        o.wallAuraSrc ?? "wall",
        "wall",
        "BUFF",
      ),
    ],
    deathRecords:
      o.diedAt === undefined ? [] : [{ timestamp: T + o.diedAt } as never],
    damageIn:
      o.wallOverkillAt === undefined
        ? []
        : [
            row(LogEvent.SPELL_DAMAGE, T + o.wallOverkillAt, {
              srcUnitId: "rogue",
              destUnitId: "wall",
              spellId: "1",
              amount: 100,
              overkill: 40,
            }),
          ],
  });
  const all = [mage, wall];
  const dur = pressDuration(mage, cast as never, all, mage.spellCastEvents)!;
  return {
    dur,
    cut: pressEffectCutShort(
      dur,
      mage,
      cast as never,
      all,
      mage.spellCastEvents,
    ),
  };
}

describe("T479 — 召唤物承载的效果被提前结束", () => {
  it("51cdd502 形状:群体驱散在墙本身的光环上,墙 37 ms 后死,法师光环同时移除 → dispelled,时刻取驱散那一行", () => {
    const r = iceWall({ removedAt: 4_637, dispelAt: 4_600, diedAt: 4_637 });
    expect(r.dur.durationSeconds).toBeGreaterThan(10);
    expect(r.cut).toEqual({ cause: "dispelled", atMs: T + 4_600 });
  });

  it("墙晚按键 1 ms 召出也是这次按键的(db71ab33 r0 1:43.594)", () => {
    expect(
      iceWall({ removedAt: 4_637, dispelAt: 4_600, summonAt: 1 }).cut,
    ).toEqual({ cause: "dispelled", atMs: T + 4_600 });
  });

  it("驱散只挨着墙的死亡(离法师光环移除 > 50 ms)也算", () => {
    expect(
      iceWall({ removedAt: 4_800, dispelAt: 4_600, diedAt: 4_637 }).cut,
    ).toEqual({ cause: "dispelled", atMs: T + 4_600 });
  });

  // ruling R135, pipeline T506 (2026-12-03, 「写『在某时被打掉』」): 74b8b3ce
  // r0, a wall summoned at 1:01.263 died with the mage's 352278 REMOVED at
  // 1:05.230
  it("墙被打死、没有驱散行:destroyed,时刻取法师光环的移除", () => {
    expect(iceWall({ removedAt: 4_637, diedAt: 4_637 }).cut).toEqual({
      cause: "destroyed",
      atMs: T + 4_637,
    });
    // a dispel far from both anchors names nothing: the death does
    expect(
      iceWall({ removedAt: 4_637, dispelAt: 3_000, diedAt: 4_637 }).cut,
    ).toEqual({ cause: "destroyed", atMs: T + 4_637 });
  });

  it("墙到时自然消失(UNIT_DIED 也会记):满 15 秒不写;死亡离移除 > 50 ms 也不写", () => {
    // the same round's 2:50.889 wall: REMOVED at 15.0 s, UNIT_DIED 12 ms on
    expect(
      iceWall({ removedAt: 15_000, diedAt: 15_012 }).cut,
    ).toBeUndefined();
    expect(iceWall({ removedAt: 4_637, diedAt: 2_000 }).cut).toBeUndefined();
    expect(iceWall({ removedAt: 4_637 }).cut).toBeUndefined();
  });

  it("法师自己死了、墙随之 UNIT_DIED:是死亡，不是 destroyed(codex 85-tk-L6-T506-1 #1, f08202c8 r0 0:34.791)", () => {
    expect(
      iceWall({ removedAt: 4_637, diedAt: 4_661, mageDiedAt: 4_637 }).cut,
    ).toBeUndefined();
    // …but a wall with its own killing blow in that ms was destroyed (codex
    // 85-tk-L6-T506-1b, constructed)
    expect(
      iceWall({
        removedAt: 4_637,
        diedAt: 4_661,
        mageDiedAt: 4_637,
        wallOverkillAt: 4_637,
      }).cut,
    ).toEqual({ cause: "destroyed", atMs: T + 4_637 });
  });

  it("驱散的是别人挂在墙上的光环、离两处都远、或召唤不在按键后 5 ms 内:都不算", () => {
    expect(
      iceWall({ removedAt: 4_637, dispelAt: 4_600, dispelled: "1" }).cut,
    ).toBeUndefined();
    expect(
      iceWall({ removedAt: 4_637, dispelAt: 4_600, wallAuraSrc: "priest" }).cut,
    ).toBeUndefined();
    expect(
      iceWall({ removedAt: 4_637, dispelAt: 4_600, summonAt: 6 }).cut,
    ).toBeUndefined();
    expect(
      iceWall({ removedAt: 4_637, dispelAt: 4_600, summonAt: -1 }).cut,
    ).toBeUndefined();
  });
});
