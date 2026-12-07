import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import { resentAuraApplications } from "../src/utils/auraSurelyUp";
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
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, regrowth, at(s), druidId, druidId);
    const first = applied(10);
    const repeated = applied(17.5);
    const druid = balance([first, repeated]);
    expect(resentAuraApplications(druid, druid.auraEvents, regrowth, druid)).toEqual(
      new Set([repeated]),
    );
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
