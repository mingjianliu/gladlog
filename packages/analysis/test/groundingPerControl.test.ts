import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import { groundingRedirectsPerControl } from "../src/utils/groundingRedirects";
import { computeHealerMetrics } from "../src/utils/healerMetrics";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

/**
 * FIX-GROUNDING-CC (user ruling 2026-12-26): a Grounding Totem is credited
 * once per control it took. Regression round fresh205 round 3 (raw rows, no
 * player names): totem summoned 170.148 s, Hex IMMUNE on it 170.587 s,
 * Cyclone IMMUNE on it 172.607 s — one totem, two controls avoided.
 */
beforeAll(() => ensureAnalysisData());

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const TOTEM = "Creature-0-3888-572-1234-5925-0000AAAAAA";
const TOTEM_2 = "Creature-0-3888-572-1234-5925-0000BBBBBB";
const NAME: Record<string, string> = {
  "51514": "Hex",
  "33786": "Cyclone",
  "3355": "Freezing Trap",
  "187650": "Freezing Trap",
};
let line = 0;
const immune = (spellId: string, s: number, src: string, totem = TOTEM) => ({
  spellId,
  spellName: NAME[spellId],
  missType: "IMMUNE",
  srcUnitId: src,
  destUnitId: totem,
  destUnitName: "Grounding Totem",
  timestamp: at(s),
  logLine: {
    event: LogEvent.SPELL_MISSED,
    timestamp: at(s),
    parameters: [],
    lineIndex: 1_000_000 + ++line,
  },
});
const cast = (
  spellId: string,
  s: number,
  src: string,
  totem: string | null = TOTEM,
) =>
  makeSpellCastEvent(
    spellId,
    at(s),
    totem ?? "0000000000000000",
    totem ? "Grounding Totem" : "nil",
    src,
    src,
    0,
    NAME[spellId],
  );
const enemy = (id: string, casts: unknown[], misses: unknown[]) =>
  Object.assign(
    makeUnit(id, {
      name: id,
      spec: CombatUnitSpec.Druid_Balance,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: casts as never,
      info: { talents: [], pvpTalents: [] },
    }),
    { missesOut: misses },
  );
const round = (enemies: ReturnType<typeof enemy>[], totems = [TOTEM]) => {
  const shaman = makeUnit("F1", {
    name: "F1",
    class: CombatUnitClass.Shaman,
    spec: CombatUnitSpec.Shaman_Restoration,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: [
      makeSpellCastEvent("204336", at(170.148), "", "", "F1", "F1"),
    ],
  });
  const units = [
    shaman,
    ...enemies,
    ...totems.map((id) => makeUnit(id, { ownerId: "F1" })),
  ];
  return {
    shaman,
    enemies,
    combat: {
      startTime: T0,
      endTime: at(300),
      startInfo: { zoneId: "1672", bracket: "Rated Solo Shuffle" },
      units: Object.fromEntries(units.map((u) => [u.id, u])),
    },
  };
};
const credits = (enemies: ReturnType<typeof enemy>[], totems?: string[]) => {
  const r = round(enemies, totems);
  return analyzePlayerCCAndTrinket(
    r.shaman,
    enemies,
    r.combat as never,
  ).ccAvoidedInstances.map((a) => `${a.spellName}@${a.atSeconds}`);
};

describe("根基图腾:挡下几次控制就记几次", () => {
  const hexer = enemy("E1", [], [immune("51514", 170.587, "E1")]);
  const druid = enemy("E2", [], [immune("33786", 172.607, "E2")]);

  it("fresh205 第 3 局的形状:同一个图腾先后接下妖术和旋风,记两次", () => {
    expect(credits([hexer, druid])).toEqual(["Hex@170.587", "Cyclone@172.607"]);
  });
  it("只接下一次,记一次", () => {
    expect(credits([hexer])).toEqual(["Hex@170.587"]);
  });
  it("躲控成功率的分子和分母一起变", () => {
    const of = (enemies: ReturnType<typeof enemy>[]) =>
      computeHealerMetrics(round(enemies).combat as never, "F1");
    expect(of([hexer])).toMatchObject({
      ccAvoidedCount: 1,
      ccLandedCount: 0,
      ccAvoidanceRate: 1 / 2,
    });
    expect(of([hexer, druid])).toMatchObject({
      ccAvoidedCount: 2,
      ccLandedCount: 0,
      ccAvoidanceRate: 2 / 3,
    });
  });
  it("同一次控制写了好几行,只记一次", () => {
    // the cast row and its miss row; two miss rows of one cast
    expect(
      credits([
        enemy(
          "E2",
          [cast("33786", 171, "E2")],
          [immune("33786", 171.01, "E2"), immune("33786", 171.4, "E2")],
        ),
      ]),
    ).toEqual(["Cyclone@171"]);
    // a trap has no cast destination: only its miss rows name the totem
    expect(
      credits([
        enemy(
          "E1",
          [cast("187650", 170, "E1", null)],
          [immune("3355", 171, "E1"), immune("3355", 171.2, "E1")],
        ),
      ]),
    ).toEqual(["Freezing Trap@171"]);
  });
  it("同一个人又放了一次,是另一次控制", () => {
    expect(
      credits([
        enemy(
          "E2",
          [cast("33786", 170.5, "E2"), cast("33786", 172.3, "E2")],
          [immune("33786", 170.51, "E2"), immune("33786", 172.31, "E2")],
        ),
      ]),
    ).toEqual(["Cyclone@170.5", "Cyclone@172.3"]);
    expect(
      credits([
        enemy(
          "E1",
          [cast("187650", 170, "E1", null), cast("187650", 171.5, "E1", null)],
          [immune("3355", 171, "E1"), immune("3355", 172, "E1")],
        ),
      ]),
    ).toEqual(["Freezing Trap@171", "Freezing Trap@172"]);
  });
  it("两个人各放一次同名控制,是两次", () => {
    expect(
      credits([
        enemy("E1", [], [immune("33786", 171, "E1")]),
        enemy("E2", [], [immune("33786", 171.3, "E2")]),
      ]),
    ).toEqual(["Cyclone@171", "Cyclone@171.3"]);
  });
  it("进了两个图腾的不合并", () => {
    const e = enemy(
      "E2",
      [],
      [immune("33786", 171, "E2"), immune("33786", 172, "E2", TOTEM_2)],
    );
    expect(groundingRedirectsPerControl(e, [])).toHaveLength(2);
    expect(credits([e], [TOTEM, TOTEM_2])).toHaveLength(2);
  });
});
