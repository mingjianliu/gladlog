import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildOffensiveWasteSummary } from "../src/utils/offensiveWasteAnalysis";
import {
  evasionRound,
  type EvasionRow as Row,
  FULL209_ROUND5,
  FULL285_ROUND2,
  LIVE9_BOOMSTICK,
} from "./support/evasionRound";

/**
 * FIX-EVASION-RANGED, on the logs' own row order (second, line, event, spell
 * id; no player names): the two regression rounds, and the rounds the codex
 * review of 791188d2f misread.
 */
beforeAll(() => ensureAnalysisData());

const summaryOf = (rows: Row[]) => {
  const { legacy, friends, enemies } = evasionRound(rows);
  return buildOffensiveWasteSummary(legacy as never, friends, enemies);
};
/** what and its result, each shot of a clause */
const shots = (rows: Row[]) =>
  summaryOf(rows).rangedIntoEvasion.map((s) =>
    s.casts.map((c) => `${c.spellId} ${c.outcome}`),
  );

describe("真实行序:两场指定回归", () => {
  it("full285 第 2 局 0:25:黑蚀箭、瞄准射击、奥术射击三发全被闪", () => {
    expect(shots(FULL285_ROUND2)).toEqual([
      ["466930 dodged", "19434 dodged", "185358 dodged"],
    ]);
  });
  it("full209 第 5 局 0:43:四发,三闪一中(中的是第二发瞄准射击)", () => {
    expect(shots(FULL209_ROUND5)).toEqual([
      ["19434 dodged", "185358 dodged", "19434 hit", "466930 dodged"],
    ]);
  });
});

describe("真实行序:引导技能起手就被闪", () => {
  it("full199 第 6 局 0:19:急速射击同毫秒 DODGE、没建引导 = 被闪", () => {
    expect(
      shots([
        [19.469, 1100, "UP", "5277"],
        [20.796, 1205, "CAST", "257044"],
        [20.796, 1206, "DODGE", "257044"],
        [27.604, 2228, "CAST", "19434"],
        [27.915, 2283, "HIT", "19434"],
        [28.997, 2498, "CAST", "466930"],
        [29.476, 2611, "DOWN", "5277"],
        [30.104, 2694, "DODGE", "466930"],
        [30.375, 2745, "CAST", "257044"],
        [30.375, 2749, "AURA", "257044"],
      ]),
    ).toEqual([["257044 dodged", "19434 hit"]]);
  });
  it("full294 第 4 局 1:28:同一形状,后面两发也被闪", () => {
    expect(
      shots([
        [88.769, 4430, "UP", "5277"],
        [88.887, 4448, "CAST", "257044"],
        [88.887, 4449, "DODGE", "257044"],
        [90.321, 4581, "CAST", "185358"],
        [91.078, 4629, "DODGE", "185358"],
        [93.675, 4857, "CAST", "466930"],
        [94.23, 4919, "DODGE", "466930"],
        [98.7, 5100, "DOWN", "5277"],
      ]),
    ).toEqual([["257044 dodged", "185358 dodged", "466930 dodged"]]);
  });
  it("full2 第 9 局 3:14:引导建起来了,弹体有中有闪,仍没有单一结果", () => {
    expect(
      shots([
        [194.959, 17200, "UP", "5277"],
        [196.184, 17338, "CAST", "19434"],
        [196.385, 17362, "HIT", "19434"],
        [197.566, 17490, "CAST", "257044"],
        [197.567, 17494, "AURA", "257044"],
        [198.062, 17548, "HIT", "257045"],
        [198.353, 17576, "HIT", "257045"],
        [199.238, 17669, "DODGE", "257045"],
        [199.334, 17672, "HIT", "257045"],
        [204.9, 18000, "DOWN", "5277"],
      ]),
    ).toEqual([["19434 hit", "257044 unread"]]);
  });
  it("引导建起来、弹体全被闪或全命中,也不当作这一下的结果", () => {
    for (const out of ["DODGE", "HIT"] as const)
      expect(
        shots([
          [40, 100, "UP", "5277"],
          [41, 110, "CAST", "257044"],
          [41.001, 111, "AURA", "257044"],
          [41.5, 120, out, "257045"],
          [41.7, 121, out, "257045"],
          [44, 130, "CAST", "19434"],
          [44.4, 131, "DODGE", "19434"],
          [50, 200, "DOWN", "5277"],
        ]),
      ).toEqual([["257044 unread", "19434 dodged"]]);
  });
});

describe("真实行序:引导光环落在猎人自己身上(live9 的 Boomstick)", () => {
  it("引导建起来了、头两个弹体被整发吸收:没有单一结果", () => {
    expect(shots(LIVE9_BOOMSTICK)).toEqual([["1261193 unread", "259495 hit"]]);
  });
  it("弹体的未命中从来不是起手被拒,不管日志里有没有光环行", () => {
    for (const out of ["ABSORB", "DODGE"] as const)
      expect(
        shots(
          LIVE9_BOOMSTICK.filter((r) => r[2] !== "SELF").map((r): Row =>
            r[3] === "1261215" ? [r[0], r[1], out, r[3]] : r,
          ),
        ),
        out,
      ).toEqual([["1261193 unread", "259495 hit"]]);
  });
  it("自己 id 的拒绝行旁边有自己身上的引导光环:引导建起来了", () => {
    const rows = (...extra: Row[]): Row[] => [
      [40, 100, "UP", "5277"],
      [41, 110, "CAST", "257044"],
      [41, 111, "DODGE", "257044"],
      ...extra,
      [44, 130, "CAST", "19434"],
      [44.4, 131, "DODGE", "19434"],
      [50, 200, "DOWN", "5277"],
    ];
    expect(shots(rows([40.998, 109, "SELF", "257044"]))).toEqual([
      ["257044 unread", "19434 dodged"],
    ]);
    // the next press's channel is not this one's
    expect(
      shots(
        rows([42.2, 118, "CAST", "257044"], [42.199, 117, "SELF", "257044"]),
      ),
    ).toEqual([["257044 dodged", "257044 unread", "19434 dodged"]]);
  });
});

describe("起手被拒只认贴着按键的那一行", () => {
  const late = (ms: number): Row[] => [
    [40, 100, "UP", "5277"],
    [41, 110, "CAST", "257044"],
    [41 + ms / 1000, 120, "DODGE", "257044"],
    [44, 130, "CAST", "19434"],
    [44.4, 131, "DODGE", "19434"],
    [50, 200, "DOWN", "5277"],
  ];
  it("+1 毫秒、+50 毫秒算;+51、+900 毫秒不算", () => {
    for (const [ms, outcome] of [
      [1, "dodged"],
      [50, "dodged"],
      [51, "unread"],
      [900, "unread"],
    ] as const)
      expect(shots(late(ms)), `+${ms} ms`).toEqual([
        [`257044 ${outcome}`, "19434 dodged"],
      ]);
  });
});

describe("真实行序:同名子效果不是这一下的结果", () => {
  it("full10 第 9 局 2:29:黑蚀箭 466930 命中,同名 468037 有闪有中", () => {
    expect(
      shots([
        [149.402, 20100, "UP", "5277"],
        [149.561, 20141, "CAST", "466930"],
        [150.242, 20215, "DODGE", "466930"],
        [150.411, 20230, "DODGE", "468037"],
        [150.618, 20247, "DODGE", "468037"],
        [150.784, 20276, "DODGE", "468037"],
        [150.942, 20323, "DODGE", "468037"],
        [154.291, 20686, "CAST", "19434"],
        [154.444, 20711, "HIT", "19434"],
        [155.636, 20808, "CAST", "257044"],
        [155.637, 20813, "AURA", "257044"],
        [156.287, 20853, "HIT", "257045"],
        [156.489, 20899, "HIT", "257045"],
        [157.447, 20994, "CAST", "466930"],
        [157.617, 21018, "HIT", "466930"],
        [157.623, 21020, "AURA", "468572"],
        [158.271, 21101, "DODGE", "468037"],
        [158.447, 21126, "HIT", "468037"],
        [158.486, 21134, "DODGE", "468037"],
        [158.94, 21156, "CAST", "19434"],
        [159.143, 21176, "HIT", "19434"],
        [159.411, 21198, "DOWN", "5277"],
      ]),
    ).toEqual([
      [
        "466930 dodged",
        "19434 hit",
        "257044 unread",
        "466930 hit",
        "19434 hit",
      ],
    ]);
  });
  it("自己没有结果行时,不借同名子效果的结果", () => {
    expect(
      shots([
        [40, 100, "UP", "5277"],
        [41, 110, "CAST", "466930"],
        [41.6, 120, "DODGE", "468037"],
        [44, 130, "CAST", "19434"],
        [44.4, 131, "DODGE", "19434"],
        [50, 200, "DOWN", "5277"],
      ]),
    ).toEqual([["466930 unread", "19434 dodged"]]);
  });
  it("上一发的子效果晚到,不占下一发的结果", () => {
    expect(
      shots([
        [40, 100, "UP", "5277"],
        [41, 110, "CAST", "466930"],
        [41.4, 112, "DODGE", "466930"],
        [42, 120, "CAST", "466930"],
        [42.1, 121, "DODGE", "468037"],
        [42.5, 125, "HIT", "466930"],
        [50, 200, "DOWN", "5277"],
      ]),
    ).toEqual([["466930 dodged", "466930 hit"]]);
  });
  it("full347 第 4 局 2:34:野火炸弹的结果写在 265157 下,照样算它的", () => {
    expect(
      shots([
        [154.628, 14500, "UP", "5277"],
        [154.814, 14574, "CAST", "259495"],
        [155.412, 14669, "AURA", "269747"],
        [155.419, 14671, "HIT", "265157"],
        [156.123, 14740, "CAST", "259495"],
        [156.147, 14755, "HIT", "1253733"],
        [156.871, 14851, "DODGE", "265157"],
        [164.6, 15900, "DOWN", "5277"],
      ]),
    ).toEqual([["259495 hit", "259495 dodged"]]);
  });
});

describe("出手时刻两头都按日志行序", () => {
  /** the second shot: its dodge, then the cast row, around Evasion's end */
  const rows = (dodge: [number, number], cast: [number, number]): Row[] => [
    [40, 100, "UP", "5277"],
    [42, 200, "CAST", "19434"],
    [42.4, 210, "DODGE", "19434"],
    [dodge[0], dodge[1], "DODGE", "185358"],
    [50, 300, "DOWN", "5277"],
    [cast[0], cast[1], "CAST", "185358"],
  ];
  it("同毫秒先闪避结束、后施放:不是朝闪避打的,只剩一发就不写", () => {
    expect(shots(rows([50, 290], [50, 310]))).toEqual([]);
  });
  it("闪避结束后几十毫秒才写施放行,也不算", () => {
    expect(shots(rows([49.99, 290], [50.02, 310]))).toEqual([]);
  });
  it("同毫秒但施放行在结束行之前:算", () => {
    expect(shots(rows([50, 291], [50, 290]))).toEqual([
      ["19434 dodged", "185358 dodged"],
    ]);
  });
});
