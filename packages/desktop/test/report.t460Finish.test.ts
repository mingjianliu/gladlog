// Pipeline T460 attempt 2 (GH #255): the header's "finish" death and the
// card's teammate-external counterfactual read the headline's predicates.
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { finishDeathOfLegacy } from "../src/renderer/src/report/derive/deathReasons";
import { givableCounterfactuals } from "../src/renderer/src/report/derive/deathRecap";

const T0 = 1_000_000;
const unit = (id: string, friendly: boolean, deathsS: number[]) => ({
  id,
  name: id,
  // a player: `threesDecidedMs` reads units with `info` only
  info: {},
  reaction: friendly ? CombatUnitReaction.Friendly : CombatUnitReaction.Hostile,
  deathRecords: deathsS.map((s) => ({ timestamp: T0 + s * 1000 })),
});
const legacyOf = (bracket: string, units: ReturnType<typeof unit>[]) =>
  ({
    startTime: T0,
    endTime: T0 + 200_000,
    startInfo: { bracket },
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  }) as never;
const marks = (units: ReturnType<typeof unit>[]) =>
  units.flatMap((u) =>
    u.deathRecords.map((d) => ({ t: d.timestamp, unitId: u.id })),
  );

describe("页头「终结时刻」:定局的那次阵亡", () => {
  it("3v3 定局后的收尾阵亡不是终结", () => {
    const us = [
      unit("a", true, [100]),
      unit("b", true, [112]),
      unit("c", true, []),
    ];
    const all = [...us, unit("x", false, [])];
    expect(finishDeathOfLegacy(marks(all), legacyOf("3v3", all))).toEqual({
      t: T0 + 100_000,
      unitId: "a",
    });
  });

  // user ruling R160 (2026-12-05): the finish follows the round's end
  // (T490: the first death that is no trade) — x's death at 90 s, untraded,
  // decided the round; y's at 120 s is after it
  it("我方没人阵亡(赢的一局)→ 定局的是对方第一次没被换掉的阵亡", () => {
    const all = [
      unit("a", true, []),
      unit("x", false, [90]),
      unit("y", false, [120]),
    ];
    expect(finishDeathOfLegacy(marks(all), legacyOf("3v3", all))?.unitId).toBe(
      "x",
    );
  });

  it("没有阵亡 → null", () => {
    const all = [unit("a", true, []), unit("x", false, [])];
    expect(finishDeathOfLegacy([], legacyOf("3v3", all))).toBeNull();
  });
});

describe("阵亡卡片的队友外减反事实:只在可给时写", () => {
  const hit = (casterName: string, spellId: string) =>
    ({
      spellId,
      spellName: "X",
      source: "missed-external",
      casterName,
      savedAmount: 1,
      savedPctMaxHp: 50,
      tier: "decisive",
    }) as never;
  it("可行性门拒绝的(couldGive false)不写;可给的保留", () => {
    const hits = [
      hit("Healer", "33206"),
      hit("Healer", "47788"),
      hit("Other", "33206"),
    ];
    expect(
      givableCounterfactuals(hits, [
        { casterName: "Healer", spellId: "33206", couldGive: false },
        { casterName: "Healer", spellId: "47788", couldGive: true },
      ]).map((h) => `${h.casterName}:${h.spellId}`),
    ).toEqual(["Healer:47788"]);
  });
});
