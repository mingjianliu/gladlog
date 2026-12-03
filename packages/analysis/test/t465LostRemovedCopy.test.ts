import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  casterCopiesElsewhere,
  copyOpenOn,
  copyTickPeriodMs,
  LOST_REMOVED_MISSED_TICKS,
  targetlessSpendPlacement,
} from "../src/utils/buffDuration";
import { makeAuraEvent, makeDamageEvent, makeUnit } from "./ported/testHelpers";

// Pipeline T465 (GH #256 AU2): a Dawnlight copy whose REMOVED the log never
// wrote read open until the caster's next REMOVED on that unit, or for good,
// and every targetless spend in that stretch read "shared". 1215: applied at
// 2:19, ticking to 2:36, no REMOVED, applied again at 3:37.
const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const DAWNLIGHT = "431380";
const PAL = "paladin";

const hit = (unit: string, s: number, event: string) => {
  const e = makeDamageEvent(at(s), 1_000, unit);
  return {
    ...e,
    logLine: { ...e.logLine, event },
    srcUnitId: PAL,
    spellId: DAWNLIGHT,
  };
};
const tick = (unit: string, s: number) => hit(unit, s, "SPELL_PERIODIC_DAMAGE");
const row = (ev: LogEvent, unit: string, s: number) =>
  makeAuraEvent(ev, DAWNLIGHT, at(s), PAL, unit);
const scene = (auraRows: ReturnType<typeof row>[], ticksS: number[]) => {
  const paladin = makeUnit(PAL, {
    damageOut: ticksS.map((s) => tick("enemy-2", s)),
  });
  const other = makeUnit("enemy-2", { auraEvents: auraRows });
  return casterCopiesElsewhere(DAWNLIGHT, PAL, "enemy-1", [paladin, other]);
};

describe("casterCopiesElsewhere:丢了 REMOVED 的副本", () => {
  it("没有 REMOVED、静默后又 APPLIED:前一段到它最后一跳为止", () => {
    const o = scene(
      [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10),
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 80),
        row(LogEvent.SPELL_AURA_REMOVED, "enemy-2", 88),
      ],
      [11.6, 13.2, 14.8, 16.4],
    );
    expect(o.open.get("enemy-2")).toEqual([
      [at(10), at(16.4)],
      [at(80), at(88)],
    ]);
    expect(copyOpenOn(o, "enemy-2", at(15))).toBe(true);
    expect(copyOpenOn(o, "enemy-2", at(50))).toBe(false);
    // a targetless spend in the silent stretch is this copy's alone
    expect(targetlessSpendPlacement(o, at(50))).toBe("sole");
  });

  it("活着的副本被再次 APPLIED(跳动没断):仍是一段", () => {
    const o = scene(
      [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10),
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 14.3),
        row(LogEvent.SPELL_AURA_REMOVED, "enemy-2", 22),
      ],
      [11.6, 13.2],
    );
    expect(o.open.get("enemy-2")).toEqual([[at(10), at(22)]]);
  });

  it("到最后都没有收尾行:开到最后一跳之后漏满两跳(按它自己的跳动间隔)", () => {
    const o = scene(
      [row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10)],
      [11.6, 13.2],
    );
    // its own period is 1.6 s
    expect(o.open.get("enemy-2")).toEqual([
      [at(10), at(13.2) + LOST_REMOVED_MISSED_TICKS * 1600],
    ]);
    expect(copyOpenOn(o, "enemy-2", at(100))).toBe(false);
  });

  it("只有一跳:周期回落到 DB2(2 s)", () => {
    expect(copyTickPeriodMs(DAWNLIGHT, [at(11.6)])).toBe(2000);
    const o = scene([row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10)], [11.6]);
    expect(o.open.get("enemy-2")).toEqual([
      [at(10), at(11.6) + LOST_REMOVED_MISSED_TICKS * 2000],
    ]);
  });

  it("没有跳动的副本(非周期):照旧一直开着", () => {
    expect(copyTickPeriodMs(DAWNLIGHT, [])).toBeUndefined();
    const never = scene([row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10)], []);
    expect(never.open.get("enemy-2")).toEqual([[at(10), Infinity]]);
    const again = scene(
      [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10),
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 80),
        row(LogEvent.SPELL_AURA_REMOVED, "enemy-2", 88),
      ],
      [],
    );
    expect(again.open.get("enemy-2")).toEqual([[at(10), at(88)]]);
  });

  it("再次 APPLIED 前只漏了不到两跳:仍是一段;漏满两跳:前一段结束", () => {
    const rows = (s: number) => [
      row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10),
      row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", s),
      row(LogEvent.SPELL_AURA_REMOVED, "enemy-2", 30),
    ];
    // period 1.6 s, last tick 13.2 s: two ticks are missing after 16.4 s
    expect(scene(rows(16.3), [11.6, 13.2]).open.get("enemy-2")).toEqual([
      [at(10), at(30)],
    ]);
    expect(scene(rows(16.5), [11.6, 13.2]).open.get("enemy-2")).toEqual([
      [at(10), at(13.2)],
      [at(16.5), at(30)],
    ]);
  });

  it("被护盾整个吃掉的跳动(missesOut)也算还在跳", () => {
    // codex 85-tk-L5-T465-1 #1: 605 e7444643 r6
    const paladin = {
      ...makeUnit(PAL, { damageOut: [tick("enemy-2", 11.6)] }),
      missesOut: [
        ...[13.2, 14.8, 16.4].map((x) => ({
          ...hit("enemy-2", x, "SPELL_PERIODIC_MISSED"),
          missType: "ABSORB",
        })),
        // a direct miss of the same id is no tick (85-tk-L5-T465-1b #1)
        { ...hit("enemy-2", 40, "SPELL_MISSED"), missType: "IMMUNE" },
      ],
    } as never;
    const other = makeUnit("enemy-2", {
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10),
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 80),
      ],
    });
    const o = casterCopiesElsewhere(DAWNLIGHT, PAL, "enemy-1", [
      paladin,
      other,
    ]);
    expect(o.open.get("enemy-2")![0]).toEqual([at(10), at(16.4)]);
  });

  it("施法者不在 allUnits 里:用调用方给的行", () => {
    const paladin = makeUnit(PAL, {
      damageOut: [11.6, 13.2].map((s) => tick("enemy-2", s)),
    });
    const other = makeUnit("enemy-2", {
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10),
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 80),
      ],
    });
    const o = casterCopiesElsewhere(
      DAWNLIGHT,
      PAL,
      "enemy-1",
      [other],
      undefined,
      paladin,
    );
    expect(o.open.get("enemy-2")![0]).toEqual([at(10), at(13.2)]);
  });

  it("调用方给的施法者缺某一路行:那一路回落到 allUnits", () => {
    // 85-tk-L5-T465-1b #2
    const paladin = makeUnit(PAL, {
      damageOut: [11.6, 13.2].map((s) => tick("enemy-2", s)),
    });
    const other = makeUnit("enemy-2", {
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10),
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 80),
      ],
    });
    const o = casterCopiesElsewhere(
      DAWNLIGHT,
      PAL,
      "enemy-1",
      [paladin, other],
      undefined,
      { healOut: [] },
    );
    expect(o.open.get("enemy-2")![0]).toEqual([at(10), at(13.2)]);
  });

  it("有自己的 REMOVED 的副本不变", () => {
    const o = scene(
      [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 10),
        row(LogEvent.SPELL_AURA_REMOVED, "enemy-2", 40),
      ],
      [11.6],
    );
    expect(o.open.get("enemy-2")).toEqual([[at(10), at(40)]]);
  });
});
