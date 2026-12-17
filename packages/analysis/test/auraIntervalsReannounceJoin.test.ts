import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import { resentAuraApplications } from "../src/utils/auraSurelyUp";
import { purgeableBuffIntervals } from "../src/utils/dispelAnalysis";
import {
  makeAuraEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

// GH #136.3 (triage enemy-def F-E12): a re-announced aura is one press for
// every reader of `buildAuraIntervals`, not only `[ENEMY DEF]` (f4eb8c87
// 2:47: one Divine Shield read as `0.9s` + `7.1s`).

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const DS = "642"; // Divine Shield, 8 s

function round(casts: number[], applied: number[], removed: number) {
  const pal = makeUnit("p1", {
    name: "Pal",
    reaction: CombatUnitReaction.Friendly,
    info: {},
    spellCastEvents: casts.map((s) =>
      makeSpellCastEvent(DS, at(s), "p1", "Pal", "p1", "Pal"),
    ),
    auraEvents: [
      ...applied.map((s) =>
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, DS, at(s), "p1", "p1"),
      ),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, DS, at(removed), "p1", "p1"),
    ],
  });
  return {
    pal,
    combat: { startTime: T0, endTime: at(120), units: { p1: pal } },
  };
}

const shields = (r: { spellId: string; fromS: number; toS: number }[]) =>
  r.filter((i) => i.spellId === DS).map((i) => [i.fromS, i.toS]);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("buildAuraIntervals joins a re-announced aura (GH #136.3)", () => {
  it("re-APPLIED 0.9 s after its one press: one interval", () => {
    const { pal, combat } = round([10], [10, 10.9], 18);
    expect(shields(buildAuraIntervals(pal, combat))).toEqual([[10, 18]]);
  });

  it("a source the round does not know stays split", () => {
    const { pal } = round([10], [10, 10.9], 18);
    const combat = { startTime: T0, endTime: at(120) };
    expect(shields(buildAuraIntervals(pal, combat))).toEqual([
      [10, 10.9],
      [10.9, 18],
    ]);
  });

  it("a press next to the second APPLIED and not the first is a new press", () => {
    const { pal, combat } = round([9.9], [2, 10], 18);
    expect(shields(buildAuraIntervals(pal, combat))).toEqual([
      [2, 10],
      [10, 18],
    ]);
  });

  it("two presses around the pieces stay two", () => {
    const { pal, combat } = round([10, 10.9], [10, 10.9], 18);
    expect(shields(buildAuraIntervals(pal, combat))).toHaveLength(2);
  });
});

describe("#238 愈合缺失移除时的区间", () => {
  const regrowth = "8936";
  const druidId = "druid";
  const balance = (auraEvents: ReturnType<typeof makeAuraEvent>[]) =>
    makeUnit(druidId, {
      spec: CombatUnitSpec.Druid_Balance,
      info: {
        talents: [{ id1: 82240, id2: 103319, count: 1 }],
        pvpTalents: [],
      },
      auraEvents,
    });

  it.each([
    [LogEvent.SPELL_AURA_REMOVED, 8.5, 0, 8.5],
    [LogEvent.SPELL_AURA_REFRESH, 12, 3, 21],
  ] as const)(
    "施加行缺失时也按实际目标推断起点（%s）",
    (event, time, fromS, toS) => {
      const druid = balance([
        makeAuraEvent(event, regrowth, at(time), druidId, druidId),
      ]);
      expect(
        buildAuraIntervals(druid, {
          startTime: T0,
          endTime: at(40),
          units: { [druidId]: druid },
        }),
      ).toMatchObject([{ fromS, toS, inferredStart: true }]);
    },
  );

  it("重报核对与区间构建都使用已知的自施目标", () => {
    const applied = (s: number) =>
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        regrowth,
        at(s),
        druidId,
        druidId,
      );
    const first = applied(10);
    const repeated = applied(17.5);
    const druid = balance([first, repeated]);
    expect(
      resentAuraApplications(druid, druid.auraEvents, regrowth, druid),
    ).toEqual(new Set([repeated]));
    expect(
      buildAuraIntervals(druid, {
        startTime: T0,
        endTime: at(40),
        units: { [druidId]: druid },
      }),
    ).toMatchObject([{ fromS: 10, toS: 19 }]);
  });

  it.each([
    [undefined, 33.613, true],
    [33.601, 33.601, false],
  ] as const)(
    "按自施天赋封顶，实录移除优先（%s）",
    (removed, end, inferred) => {
      // ff511764 r0: two same-source/target HoT ticks after the old 30.613 s cap.
      const aura = (event: LogEvent, s: number) =>
        makeAuraEvent(event, regrowth, at(s), druidId, druidId);
      const druid = makeUnit(druidId, {
        spec: CombatUnitSpec.Druid_Balance,
        info: {
          talents: [{ id1: 82240, id2: 103319, count: 1 }],
          pvpTalents: [],
        },
        spellCastEvents: [
          makeSpellCastEvent(regrowth, at(24.613), druidId, "Druid", druidId),
        ],
        auraEvents: [
          aura(LogEvent.SPELL_AURA_APPLIED, 24.613),
          ...(removed === undefined
            ? []
            : [aura(LogEvent.SPELL_AURA_REMOVED, removed)]),
        ],
        healIn: [31.679, 32.864].map((s) => {
          const heal = makeHealEvent(at(s), druidId, 100);
          return {
            ...heal,
            destUnitId: druidId,
            spellId: regrowth,
            logLine: { ...heal.logLine, event: LogEvent.SPELL_PERIODIC_HEAL },
          };
        }),
      });

      expect(
        buildAuraIntervals(druid, {
          startTime: T0,
          endTime: at(40),
          units: { [druidId]: druid },
        }),
      ).toMatchObject([{ fromS: 24.613, toS: end, inferredEnd: inferred }]);
    },
  );
});

describe("#238 逆转主版与回响副本的末跳下界", () => {
  const reversion = "366155";
  const echoReversion = "367364";
  const targetId = "target";
  const sourceId = "evoker";
  const aura = (event: LogEvent, spell: string, s: number) =>
    makeAuraEvent(event, spell, at(s), sourceId, targetId);
  const tick = (
    spell: string,
    s: number,
    source = sourceId,
    target = targetId,
  ): ReturnType<typeof makeUnit>["healIn"][number] => {
    const heal = makeHealEvent(at(s), source, 100);
    return {
      ...heal,
      destUnitId: target,
      spellId: spell,
      logLine: { ...heal.logLine, event: LogEvent.SPELL_PERIODIC_HEAL },
    } as ReturnType<typeof makeUnit>["healIn"][number];
  };
  const roundWith = (target: ReturnType<typeof makeUnit>) => ({
    startTime: T0,
    endTime: at(340),
    units: { [targetId]: target, [sourceId]: makeUnit(sourceId) },
  });

  it("两种 ID 分别读本来源、本目标的周期治疗，忽略其他来源、目标和直接治疗", () => {
    // d9af1082 r0 (main) and f87e13c3 r0 (Echo): both tick past their cap.
    const direct = tick(reversion, 154);
    direct.logLine.event = LogEvent.SPELL_HEAL;
    const target = makeUnit(targetId, {
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, reversion, 134.322),
        aura(LogEvent.SPELL_AURA_APPLIED, echoReversion, 304.83),
        aura(LogEvent.SPELL_AURA_APPLIED, "8936", 330),
      ],
      healIn: [
        tick(reversion, 147.46),
        tick(reversion, 151, "another-evoker"),
        tick(reversion, 153, sourceId, "another-ally"),
        direct,
        tick(echoReversion, 321.682),
        tick("8936", 337),
      ],
    });

    expect(buildAuraIntervals(target, roundWith(target))).toMatchObject([
      { spellId: reversion, fromS: 134.322, toS: 147.46, inferredEnd: true },
      {
        spellId: echoReversion,
        fromS: 304.83,
        toS: 321.682,
        inferredEnd: true,
      },
      // pipeline T533: Regrowth's own tick carries it too (was toS 336)
      { spellId: "8936", fromS: 330, toS: 337, inferredEnd: true },
    ]);
  });

  it("治疗跳不越过已记录的移除", () => {
    const target = makeUnit(targetId, {
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, reversion, 134.322),
        aura(LogEvent.SPELL_AURA_REMOVED, reversion, 147.8),
      ],
      healIn: [tick(reversion, 147.46), tick(reversion, 150)],
    });

    expect(buildAuraIntervals(target, roundWith(target))).toMatchObject([
      { fromS: 134.322, toS: 147.8, inferredEnd: false },
    ]);
  });

  it("末跳只延长推断下界，不能把下一次施加并入上一段", () => {
    const target = makeUnit(targetId, {
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, reversion, 134.322),
        aura(LogEvent.SPELL_AURA_APPLIED, reversion, 148),
        aura(LogEvent.SPELL_AURA_REMOVED, reversion, 151),
      ],
      healIn: [tick(reversion, 147.46), tick(reversion, 149)],
    });

    expect(buildAuraIntervals(target, roundWith(target))).toMatchObject([
      { fromS: 134.322, toS: 147.46, inferredEnd: true },
      { fromS: 148, toS: 151, inferredEnd: false },
    ]);
  });

  it("同一个区间缓存接到新治疗跳后重读推断下界", () => {
    const target = makeUnit(targetId, {
      auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, reversion, 134.322)],
    });
    const combat = roundWith(target);
    expect(buildAuraIntervals(target, combat)[0]?.toS).toBeCloseTo(146.322);

    target.healIn.push(tick(reversion, 147.46));
    expect(buildAuraIntervals(target, combat)[0]?.toS).toBeCloseTo(147.46);
  });
});

describe("#238-b 愈合缺移除时以本来源、本目标的周期治疗为下界(T533)", () => {
  const regrowth = "8936";
  const targetId = "target";
  const sourceId = "druid";
  const aura = (event: LogEvent, s: number, source = sourceId) =>
    makeAuraEvent(event, regrowth, at(s), source, targetId);
  const heal = (
    s: number,
    event = LogEvent.SPELL_PERIODIC_HEAL,
    source = sourceId,
    target = targetId,
  ): ReturnType<typeof makeUnit>["healIn"][number] => {
    const h = makeHealEvent(at(s), source, 100);
    return {
      ...h,
      destUnitId: target,
      spellId: regrowth,
      logLine: { ...h.logLine, event },
    } as ReturnType<typeof makeUnit>["healIn"][number];
  };
  const roundWith = (target: ReturnType<typeof makeUnit>) => ({
    startTime: T0,
    endTime: at(300),
    units: { [targetId]: target, [sourceId]: makeUnit(sourceId) },
  });

  it("推断终点延到最后一跳;他人、他人目标的跳和直接治疗不算", () => {
    const target = makeUnit(targetId, {
      auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, 24.613)],
      healIn: [
        heal(24.613, LogEvent.SPELL_HEAL),
        heal(31.679),
        heal(32.864),
        heal(33.5, LogEvent.SPELL_PERIODIC_HEAL, "another-druid"),
        heal(33.6, LogEvent.SPELL_PERIODIC_HEAL, sourceId, "another-ally"),
        heal(33.7, LogEvent.SPELL_HEAL),
      ],
    });
    // no caster info: the 6 s cap; ff511764 r0's ticks at 31.679 / 32.864
    expect(buildAuraIntervals(target, roundWith(target))).toMatchObject([
      { spellId: regrowth, fromS: 24.613, toS: 32.864, inferredEnd: true },
    ]);
  });

  it("下一次施加之后的跳归新的一段", () => {
    const target = makeUnit(targetId, {
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 24.613),
        aura(LogEvent.SPELL_AURA_APPLIED, 32),
        aura(LogEvent.SPELL_AURA_REMOVED, 40),
      ],
      healIn: [heal(31.679), heal(33)],
    });
    expect(buildAuraIntervals(target, roundWith(target))).toMatchObject([
      { fromS: 24.613, toS: 31.679, inferredEnd: true },
      { fromS: 32, toS: 40, inferredEnd: false },
    ]);
  });

  it("已记录的移除优先", () => {
    const target = makeUnit(targetId, {
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 24.613),
        aura(LogEvent.SPELL_AURA_REMOVED, 29),
      ],
      healIn: [heal(31.679)],
    });
    expect(buildAuraIntervals(target, roundWith(target))).toMatchObject([
      { fromS: 24.613, toS: 29, inferredEnd: false },
    ]);
  });
});

it("恢复的本来源周期治疗延长可驱散增益的可见区间（#271 J）", () => {
  const tick = makeHealEvent(at(20), "priest", 100);
  const target = makeUnit("target", {
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "139", at(1), "priest", "target", "BUFF"),
    ],
    healIn: [{
      ...tick,
      spellId: "139",
      destUnitId: "target",
      logLine: { ...tick.logLine, event: LogEvent.SPELL_PERIODIC_HEAL },
    }],
  });
  expect(purgeableBuffIntervals(target, new Set(["priest"]), {
    startTime: T0,
    endTime: at(30),
  })).toContainEqual(expect.objectContaining({ spellId: "139", toS: 20 }));
});
