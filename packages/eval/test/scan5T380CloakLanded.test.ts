/**
 * scan5 t380 `killAttemptCloakLanded` (FIX-CLOAK-SHARE review, 2026-12-30):
 * the magic that landed through a Cloak of Shadows, added up from the target's
 * hit rows alone, against what the producer took out of the covered part. The
 * older check asks the producer's own reading, so a hole in it passed.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  at,
  BLACK_ARROW,
  CHAOS_BOLT,
  cloakRound,
  type Hit,
  HOLY,
  JUDGMENT,
  PHYSICAL,
  SHADOW,
} from "@gladlog/analysis/test/support/cloakRound";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { cloakLandedHits, cloakLandedProblems } from "../scripts/scan5/t380";

beforeAll(() => ensureAnalysisData());

const arrow = (s: number, amount = 60_000): Hit => ({
  at: s,
  id: BLACK_ARROW,
  school: SHADOW,
  amount,
});
const eaten = (s: number): Hit => ({
  ...arrow(s, 0),
  absorbed: 60_000,
  whole: true,
});
const bare = (s: number): Hit => ({
  ...arrow(s, 0),
  absorbed: 60_000,
  bare: true,
});
/** in every share that needs one landed row */
const early: Hit = { at: 20.5, id: "19434", school: PHYSICAL, amount: 5_000 };
const shot: Hit = { at: 24, id: "19434", school: PHYSICAL, amount: 40_000 };

/** the kinds on this round; `taken`: what a (wrong) reading took out */
function kinds(
  hits: Hit[],
  over: Parameters<typeof cloakRound>[1] = {},
  taken?: number,
): string[] {
  const r = cloakRound([...hits, shot], over);
  return cloakLandedProblems(
    cloakLandedHits(r.iv, r.rogue, at(0), r.fromMs, r.toMs),
    taken === undefined ? r.reading : { landedThrough: taken },
  ).map((p) => p.kind);
}

// 414019 sits on the attacker: what it eats never was damage to the rogue.
// 3a5a665d r5, lines 131573-131575: Final Verdict, 36,401 landed, 7,689 eaten
// on the attacker, 15,684 by the rogue's shield.
const verdict: Hit = {
  at: 23.21,
  id: "383328",
  school: HOLY,
  amount: 36_401,
  absorbed: [7_689, 15_684],
  shields: ["414019", "1241866"],
};
// fd856420, lines 1615-1616: Soul Reaper, all of it eaten on the attacker
const reaper: Hit = {
  at: 23,
  id: "343294",
  school: "0x30",
  amount: 0,
  absorbed: 10_955,
  shields: ["414019"],
  whole: true,
};

const COVERED = "landed, still covered";
const MORE = "more taken out than landed";

describe("真实读数:每种形状都对得上", () => {
  const part = { ...arrow(21, 10_000), absorbed: 60_000, absorbAt: 20.999 };
  const rounds: Array<[string, Hit[], Parameters<typeof cloakRound>[1]?]> = [
    ["远程类", [arrow(23)]],
    ["近战类", [{ at: 22, id: JUDGMENT, school: HOLY, amount: 9_000 }]],
    ["神圣仲裁者", [{ at: 23, id: "1306923", school: HOLY, amount: 9_000 }]],
    ["第一秒内", [arrow(20.99)]],
    ["正好一秒", [arrow(21)]],
    ["按键早于尝试", [arrow(21.1)], { attempt: [20.37, 30] }],
    ["吸收行早 1 毫秒", [part]],
    ["两层盾", [{ ...arrow(22, 5), absorbed: [30_000, 30_000] }]],
    ["整发被吃掉", [{ ...arrow(22, 0), absorbed: 60_000, whole: true }]],
    ["法术类", [{ at: 22, id: CHAOS_BOLT, school: "0x24", amount: 9_000 }]],
    ["持续伤害", [{ ...arrow(22), event: LogEvent.SPELL_PERIODIC_DAMAGE }]],
    ["混合学派", [{ ...arrow(22), school: "0x21" }]],
    ["找不到按键", [arrow(23)], { presses: [] }],
    [
      "来路不明的吸收,旁边一发吃掉别的量",
      [
        { ...arrow(22, 0), absorbed: 60_000, bare: true },
        { ...arrow(22.006, 100), absorbed: 5_000 },
      ],
    ],
    // 51ff6e52 r4, 1:50: Wounded Quarry states 13,544 absorbed, no such row
    [
      "命中行写了吸收量,日志没有吸收行",
      [{ ...arrow(22, 54_178), absorbed: 13_544, logged: 0 }],
    ],
    // 3585afd8 r4, 2:08: Scourge Strike states 2,461, one shield's 879 logged
    [
      "两层盾只写了一层的吸收行",
      [{ ...arrow(22, 6_330), absorbed: [879, 1_582], logged: 1 }],
    ],
    // 56e4dea3 r1, 4:15: Shadowfiend's swings
    [
      "纯魔法的平砍",
      [{ ...arrow(22, 1_395), id: "0", event: LogEvent.SWING_DAMAGE }],
    ],
    ["来路不明的吸收", [{ ...arrow(22, 0), absorbed: 60_000, bare: true }]],
    ["一部分被攻击者自己身上的光环吃掉", [verdict]],
    ["整发被攻击者自己身上的光环吃掉", [reaper, early]],
    // Codex review 2026-12-31: correct readings the check called wrong
    ["同样数额、来路不明的吸收在后", [eaten(22), bare(22.003)]],
    ["同样数额、来路不明的吸收在前,分不清", [bare(21.997), eaten(22)]],
    [
      "吸收行在尝试开始前 1 毫秒",
      [{ ...arrow(22, 10_000), absorbed: 60_000, absorbAt: 21.999 }],
      { attempt: [22, 30] },
    ],
    [
      "吸收行在尝试里、命中行在尝试后 1 毫秒",
      [{ ...arrow(23.001, 10_000), absorbed: 60_000, absorbAt: 23 }, early],
      { attempt: [20, 23] },
    ],
    [
      "斗篷移除行之后、同一毫秒的命中",
      [early, arrow(25)],
      { auraLines: [900, 1002] },
    ],
    [
      "斗篷移除行之前、同一毫秒的命中",
      [early, arrow(25)],
      { auraLines: [900, 1003] },
    ],
    ["按键行比光环晚 100 毫秒", [arrow(22)], { presses: [20.1] }],
    ["旧存档没有行号", [eaten(22), arrow(23)], { noLines: true }],
    [
      "旧存档没有行号、吸收行的时刻晚 1 毫秒:分不清",
      [{ ...eaten(22), absorbAt: 22.001 }],
      { noLines: true },
    ],
  ];
  it.each(rounds)("%s", (_, hits, over) => {
    expect(kinds(hits, over)).toEqual([]);
  });
});

describe("读数错了要报", () => {
  it("落地的还算「挡住」:整次、只剩被盾吃掉的那部分", () => {
    expect(kinds([arrow(23)], {}, 0)).toEqual([COVERED]);
    const part = { ...arrow(21, 10_000), absorbed: 60_000, absorbAt: 20.999 };
    expect(kinds([part], {}, 10_000)).toEqual([COVERED]);
    const swing = { ...arrow(22), id: "0", event: LogEvent.SWING_DAMAGE };
    expect(kinds([swing], {}, 0)).toEqual([COVERED]);
  });
  it("吸收行对不齐时只放过那几行,命中本身照查", () => {
    const part = { ...arrow(22, 6_330), absorbed: [879, 1_582], logged: 1 };
    expect(kinds([part], {}, 6_330)).toEqual([]);
    expect(kinds([part], {}, 6_330 + 879)).toEqual([]);
    expect(kinds([part], {}, 0)).toEqual([COVERED]);
    expect(kinds([part], {}, 6_330 + 2_461)).toEqual([MORE]);
  });
  it("拿多了:一秒内的、持续伤害、来路不明的吸收", () => {
    expect(kinds([arrow(20.99)], {}, 60_000)).toEqual([MORE]);
    const tick = { ...arrow(22), event: LogEvent.SPELL_PERIODIC_DAMAGE };
    expect(kinds([tick], {}, 60_000)).toEqual([MORE]);
    const bare = { ...arrow(22, 0), absorbed: 60_000, bare: true };
    expect(kinds([bare, arrow(22.006, 100)], {}, 60_100)).toEqual([MORE]);
  });
  it("后来的吸收不能替这一发作证;归得清的吸收漏拿也要报", () => {
    const lost = { ...arrow(22, 100), absorbed: 60_000, logged: 0 };
    expect(kinds([lost, bare(22.006)], {}, 60_100)).toEqual([MORE]);
    expect(kinds([eaten(22), bare(22.003)], {}, 0)).toEqual([COVERED]);
    expect(kinds([eaten(22), bare(22.003)], {}, 120_000)).toEqual([MORE]);
    expect(kinds([eaten(20.999), eaten(21.001)], {}, 0)).toEqual([COVERED]);
    expect(kinds([eaten(20.999), eaten(21.001)], {}, 120_000)).toEqual([MORE]);
    // nobody can tell which of the two rows it was: one of them at most
    const either = [bare(21.997), eaten(22)];
    expect(kinds(either, {}, 60_000)).toEqual([]);
    expect(kinds(either, {}, 120_000)).toEqual([MORE]);
  });
  it("攻击者身上的光环吃掉的不算落地", () => {
    expect(kinds([verdict], {}, 36_401 + 15_684)).toEqual([]);
    expect(kinds([verdict], {}, 36_401 + 15_684 + 7_689)).toEqual([MORE]);
    expect(kinds([verdict], {}, 36_401)).toEqual([COVERED]); // rows add up
    expect(kinds([reaper, early], {}, 10_955)).toEqual([MORE]);
  });
  it("份额边界外的一发拿掉了", () => {
    const over = { auraLines: [900, 1002] as [number, number] };
    expect(kinds([early, arrow(25)], over, 60_000)).toEqual([MORE]);
    expect(
      kinds([early, arrow(25)], { auraLines: [900, 1003] }, 0),
    ).toEqual([COVERED]);
  });
  it("按键行比光环晚:一秒仍从按键起算", () => {
    expect(kinds([arrow(21.05)], { presses: [20.1] }, 60_000)).toEqual([MORE]);
  });
  it("从尝试开始起算一秒", () => {
    expect(kinds([arrow(21.1)], { attempt: [20.37, 30] }, 0)).toEqual([
      COVERED,
    ]);
  });
  it("落地的 id 从没查过类别", () => {
    const unknown = { at: 22, id: "999999999", school: SHADOW, amount: 5_000 };
    expect(kinds([unknown])).toEqual([
      "hit of an id never asked for its class",
    ]);
  });
});
