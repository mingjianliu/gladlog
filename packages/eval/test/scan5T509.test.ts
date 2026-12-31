/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `t509` (pipeline T509; FIX-GROUNDING-CC): every control a
 * `[GROUNDED]` line states has its own `[CC AVOIDED?]` credit. The lines are
 * written out by hand; whose rows are one control is the producer's reading.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import {
  FRESH205_ROUND3,
  FULL188_ROUND1,
  groundingRound,
  type GroundingRow,
  TOTEM_A,
  TOTEM_B,
} from "../../analysis/test/support/groundingRound";
import { run } from "../scripts/scan5/t509";
import { checkCcAvoidedLandedConsistency } from "../src/quality/promptQualityCheck";

beforeAll(() => ensureAnalysisData());

const who: Record<string, string> = {
  E1: "4(BDruid)",
  E2: "5(BDruid)",
  P1: "4(BDruid)'s pet",
};
const mmss = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const grounded = (s: number, spell: string, by = "E1") =>
  `${mmss(s)}  [GROUNDED]   ${who[by]}'s ${spell} was redirected into 1(RShaman)'s Grounding Totem`;
const credit = (s: number, spell: string, by = "E1", tail = "") =>
  `${mmss(s)}  [CC AVOIDED?]   1(RShaman): ${spell} (by ${who[by]}) did not land; Grounding Totem (own) active${tail}`;

function scan(
  rows: GroundingRow[],
  lines: string[],
  petOf: Record<string, string> = {},
) {
  const r = groundingRound(rows, petOf);
  const hits: string[] = [];
  run({
    lines,
    start: r.combat.startTime,
    units: r.units,
    owner: r.shaman,
    roundKey: "r",
    unitOfPid: (pid?: string) =>
      pid === "1"
        ? r.shaman
        : r.enemies.find((e) => who[e.id]?.startsWith(`${pid}(`)),
    bump: () => {},
    violate: (_c: string, kind: string, atMs: number) =>
      hits.push(`${mmss((atMs - r.combat.startTime) / 1000)} ${kind}`),
  } as any);
  return hits;
}
const HARD = "player caster, hard control, no landing line";

describe("scan5 t509:真实行序", () => {
  const f205 = [grounded(170.587, "Hex"), grounded(172.608, "Cyclone", "E2")];
  it("fresh205 第 3 局:两次都有才算齐,少哪次报哪次", () => {
    const [hex, cyclone] = [
      credit(170.587, "Hex"),
      credit(172.608, "Cyclone", "E2"),
    ];
    expect(scan(FRESH205_ROUND3, [...f205, hex, cyclone])).toEqual([]);
    expect(scan(FRESH205_ROUND3, [...f205, hex])).toEqual([`2:52 ${HARD}`]);
    expect(scan(FRESH205_ROUND3, [...f205, cyclone])).toEqual([`2:50 ${HARD}`]);
  });
  it("full188 第 1 局:后一发旋风打中萨满,不替前一发免掉这次缺失", () => {
    const lines = [
      grounded(112.273, "Cyclone"),
      grounded(114.19, "Imprison", "E2"),
      grounded(115.197, "Cyclone"),
      credit(112.273, "Cyclone"),
      credit(114.19, "Imprison", "E2"),
    ];
    expect(scan(FULL188_ROUND1, lines)).toEqual([`1:55 ${HARD}`]);
    expect(
      scan(FULL188_ROUND1, [
        ...lines,
        credit(115.197, "Cyclone", "E1", " — recast landed +1.4s"),
      ]),
    ).toEqual([]);
  });
});

describe("scan5 t509:哪几次该各有一条", () => {
  it("同一个人先后进两个图腾,只有第一次有:报第二次", () => {
    const rows: GroundingRow[] = [
      [10, 100, "IMMUNE", "33786", "E1", TOTEM_A],
      [40, 200, "IMMUNE", "33786", "E1", TOTEM_B],
    ];
    const lines = [grounded(10, "Cyclone"), grounded(40, "Cyclone")];
    expect(scan(rows, [...lines, credit(10, "Cyclone")])).toEqual([
      `0:40 ${HARD}`,
    ]);
    expect(
      scan(rows, [...lines, credit(10, "Cyclone"), credit(40, "Cyclone")]),
    ).toEqual([]);
  });
  it("同一秒里两个人各放一次同名控制:少一条就报一次", () => {
    const rows: GroundingRow[] = [
      [10.1, 100, "IMMUNE", "33786", "E1", TOTEM_A],
      [10.6, 110, "IMMUNE", "33786", "E2", TOTEM_A],
    ];
    const lines = [grounded(10, "Cyclone"), grounded(10, "Cyclone", "E2")];
    expect(scan(rows, [...lines, credit(10, "Cyclone")])).toEqual([
      `0:10 ${HARD}`,
    ]);
    expect(
      scan(rows, [
        ...lines,
        credit(10, "Cyclone"),
        credit(10, "Cyclone", "E2"),
      ]),
    ).toEqual([]);
  });
  it("别人同一秒的同名施法,不把这个人的两行拆成两次", () => {
    const rows: GroundingRow[] = [
      [10.1, 100, "IMMUNE", "3355", "E1", TOTEM_A],
      [11.2, 110, "IMMUNE", "3355", "E1", TOTEM_A],
      [11.1, 105, "CAST", "187650", "E2", null],
    ];
    expect(
      scan(rows, [
        grounded(10, "Freezing Trap"),
        grounded(11, "Freezing Trap"),
        credit(10, "Freezing Trap"),
      ]),
    ).toEqual([]);
  });
  it("同一秒里同一个人的两次,一条记账只抵一次", () => {
    const rows: GroundingRow[] = [
      [10.0, 100, "IMMUNE", "33786", "E1", TOTEM_A],
      [10.9, 110, "IMMUNE", "33786", "E1", TOTEM_B],
    ];
    const lines = [grounded(10, "Cyclone"), grounded(10, "Cyclone")];
    expect(scan(rows, [...lines, credit(10, "Cyclone")])).toEqual([
      `0:10 ${HARD}`,
    ]);
  });
  it("记账写在别的秒,或写成别人放的,都不算数", () => {
    const rows: GroundingRow[] = [[10, 100, "IMMUNE", "33786", "E1", TOTEM_A]];
    const l = grounded(10, "Cyclone");
    expect(scan(rows, [l, credit(12, "Cyclone")])).toEqual([`0:10 ${HARD}`]);
    expect(scan(rows, [l, credit(10, "Cyclone", "E2")])).toEqual([
      `0:10 ${HARD}`,
    ]);
  });
  it("宠物放的:缺了归到宠物一类,有了不报", () => {
    const rows: GroundingRow[] = [
      [17, 100, "CAST", "6358", "P1", TOTEM_A],
      [17, 101, "IMMUNE", "6358", "P1", TOTEM_A],
    ];
    const l = grounded(17, "Seduction", "P1");
    expect(scan(rows, [l], { P1: "E1" })).toEqual(["0:17 summon caster"]);
    expect(
      scan(rows, [l, credit(17, "Seduction", "P1")], { P1: "E1" }),
    ).toEqual([]);
  });
  it("日志里没有对应的行:没有记账就报", () => {
    expect(scan([], [grounded(17, "Cyclone")])).toEqual([
      "0:17 no control of the log stands behind the line",
    ]);
  });
});

describe("scan5 t509:记账不得多于日志里的按键(不问生产方的归属)", () => {
  const OVER = "more credits than casts of it";
  const trap = (s: number) => credit(s, "Freezing Trap");
  const placed = (...s: number[]) =>
    s.map((x, i): GroundingRow => [x, 10 + i, "CAST", "187650", "E1", null]);
  it("一次陷阱记了两次账:报;161 秒前那次没触发的不能拿来抵", () => {
    expect(scan(placed(10, 171.001), [trap(171), trap(171)])).toEqual([
      `2:51 ${OVER}`,
    ]);
    expect(scan(placed(10, 171.001), [trap(171)])).toEqual([]);
  });
  it("窗口里有两次按键就能记两次", () => {
    expect(scan(placed(140, 171.001), [trap(171), trap(171)])).toEqual([]);
    expect(scan(placed(140, 171.001), [trap(150), trap(180)])).toEqual([]);
    expect(
      scan(placed(140, 171.001), [trap(150), trap(180), trap(181)]),
    ).toEqual([`3:01 ${OVER}`]);
  });
  it("后来才放的那次,抵不了先前的记账", () => {
    expect(scan(placed(171, 180), [trap(171), trap(171)])).toEqual([
      `2:51 ${OVER}`,
    ]);
  });
  it("一次按键写了两行成功,仍是一次", () => {
    expect(scan(placed(171, 171), [trap(171), trap(171)])).toEqual([
      `2:51 ${OVER}`,
    ]);
  });
  it("别人的按键不算;日志里一次按键都没有就不判", () => {
    const others: GroundingRow[] = [
      ...placed(171),
      [171.3, 20, "CAST", "187650", "E2", null],
    ];
    expect(scan(others, [trap(171), trap(171)])).toEqual([`2:51 ${OVER}`]);
    expect(scan([], [trap(171), trap(171)])).toEqual([]);
  });
  it("宠物放的,数宠物自己的按键", () => {
    const rows: GroundingRow[] = [[17, 100, "CAST", "6358", "P1", TOTEM_A]];
    const c = credit(17, "Seduction", "P1");
    expect(scan(rows, [c], { P1: "E1" })).toEqual([]);
    expect(scan(rows, [c, c], { P1: "E1" })).toEqual([`0:17 ${OVER}`]);
  });
});

describe("文字门禁:根基行写明了再放落地,就不算矛盾", () => {
  const landed =
    "1:55  [CC ON TEAM]   1(RShaman) ← Cyclone (by 4(BDruid)) | 6s";
  it("写了才放行", () => {
    expect(
      checkCcAvoidedLandedConsistency([
        credit(115, "Cyclone", "E1", " — recast landed +0.7s"),
        landed,
      ]),
    ).toEqual([]);
    expect(
      checkCcAvoidedLandedConsistency([credit(115, "Cyclone"), landed]),
    ).toHaveLength(1);
  });
});
