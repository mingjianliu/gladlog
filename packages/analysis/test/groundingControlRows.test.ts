import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import {
  analyzePlayerCCAndTrinket,
  ccAvoidedRecastTag,
} from "../src/utils/ccTrinketAnalysis";
import { groundingRedirectsPerControl } from "../src/utils/groundingRedirects";
import {
  FRESH205_ROUND3,
  FULL188_ROUND1,
  groundingRound,
  type GroundingRow,
  TOTEM_A,
  TOTEM_B,
} from "./support/groundingRound";

/**
 * FIX-GROUNDING-CC, on the logs' own row order: which rows are one control
 * into one totem (codex on b8cc6feb4).
 */
beforeAll(() => ensureAnalysisData());

const credits = (rows: GroundingRow[]) => {
  const r = groundingRound(rows);
  return analyzePlayerCCAndTrinket(
    r.shaman,
    r.enemies,
    r.combat as never,
  ).ccAvoidedInstances.map(
    (a) => `${a.spellName}@${a.atSeconds}${ccAvoidedRecastTag(a)}`,
  );
};
const controls = (rows: GroundingRow[]) => {
  const r = groundingRound(rows);
  return r.enemies.flatMap((e) =>
    groundingRedirectsPerControl(e, r.units).map(
      (g) => `${g.spellId}@${(g.timestampMs - 1_000_000) / 1000}`,
    ),
  );
};

describe("真实行序", () => {
  it("fresh205 第 3 局:妖术、旋风各有按键行和 IMMUNE 行,记两次", () => {
    expect(credits(FRESH205_ROUND3)).toEqual([
      "Hex@170.587",
      "Cyclone@172.608",
    ]);
  });
  it("full188 第 1 局:图腾挡了三次;1.354 秒后打中萨满的是第三发旋风,写明", () => {
    expect(credits(FULL188_ROUND1)).toEqual([
      "Cyclone@112.273",
      "Imprison@114.19",
      "Cyclone@115.197 — recast landed +1.4s",
    ]);
  });
  it("同一发既进图腾又打中萨满、中间没有再放:仍不记", () => {
    expect(
      credits([
        [115.197, 13313, "CAST", "33786", "E1", TOTEM_A],
        [115.197, 13314, "IMMUNE", "33786", "E1", TOTEM_A],
        [115.25, 13320, "AURA", "33786", "E1", "F1"],
        [121.25, 13990, "GONE", "33786", "E1", "F1"],
      ]),
    ).toEqual([]);
  });
  it("… 按键行写在 IMMUNE 行之后 1 毫秒时也一样:那是它自己的按键,不是再放", () => {
    expect(
      credits([
        [115.197, 13313, "IMMUNE", "33786", "E1", TOTEM_A],
        [115.198, 13314, "CAST", "33786", "E1", null],
        [115.25, 13320, "AURA", "33786", "E1", "F1"],
        [121.25, 13990, "GONE", "33786", "E1", "F1"],
      ]),
    ).toEqual([]);
  });
});

describe("哪些行是同一次施法", () => {
  it("同毫秒两条重复的按键行加一条 IMMUNE,是一次", () => {
    expect(
      controls([
        [171, 100, "CAST", "33786", "E1", TOTEM_A],
        [171, 101, "CAST", "33786", "E1", TOTEM_A],
        [171, 102, "IMMUNE", "33786", "E1", TOTEM_A],
      ]),
    ).toEqual(["33786@171"]);
  });
  it("一次没有目标的陷阱,第一条 IMMUNE 早于按键行 1 毫秒,是一次", () => {
    expect(
      controls([
        [171, 100, "IMMUNE", "3355", "E1", TOTEM_A],
        [171.001, 101, "CAST", "187650", "E1", null],
        [171.2, 102, "IMMUNE", "3355", "E1", TOTEM_A],
      ]),
    ).toEqual(["3355@171"]);
  });
  it("两次陷阱,第二次按键和第一次的 IMMUNE 同毫秒、行序在后,是两次", () => {
    expect(
      controls([
        [170, 90, "CAST", "187650", "E1", null],
        [171, 100, "IMMUNE", "3355", "E1", TOTEM_A],
        [171, 101, "CAST", "187650", "E1", null],
        [172, 110, "IMMUNE", "3355", "E1", TOTEM_A],
      ]),
    ).toEqual(["3355@171", "3355@172"]);
  });
  it("前一发已经有了结果,早 1 毫秒的 IMMUNE 是后一发的", () => {
    expect(
      controls([
        [170, 90, "CAST", "33786", "E1", TOTEM_A],
        [170, 91, "IMMUNE", "33786", "E1", TOTEM_A],
        [171.7, 100, "IMMUNE", "33786", "E1", TOTEM_A],
        [171.701, 101, "CAST", "33786", "E1", null],
        [171.9, 102, "IMMUNE", "33786", "E1", TOTEM_A],
      ]),
    ).toEqual(["33786@170", "33786@171.7"]);
  });
  it("进图腾的一发之后 3 秒内,同一个人没有目标的第二发另算", () => {
    expect(
      controls([
        [170, 90, "CAST", "33786", "E1", TOTEM_A],
        [170, 91, "IMMUNE", "33786", "E1", TOTEM_A],
        [171.7, 100, "CAST", "33786", "E1", null],
        [171.71, 101, "IMMUNE", "33786", "E1", TOTEM_A],
      ]),
    ).toEqual(["33786@170", "33786@171.71"]);
  });
  it("同一个人先后进两个图腾,各算各的", () => {
    expect(
      controls([
        [10, 90, "IMMUNE", "33786", "E1", TOTEM_A],
        [40, 100, "IMMUNE", "33786", "E1", TOTEM_B],
      ]),
    ).toEqual(["33786@10", "33786@40"]);
  });
});
