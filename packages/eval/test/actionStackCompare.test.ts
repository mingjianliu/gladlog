/**
 * The comparison's own arithmetic on the reproductions of the round-2 review
 * (part A P1-5 … P2-12, part B P1-7).
 */
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it } from "vitest";

import {
  compareMenus,
  layersOf,
  runsOf,
  steadyState,
} from "../src/actionStack/compareCaptures";
import { refusedQuestion } from "../src/actionStack/logTruth";

const card = (over: Partial<CandidateEvent> = {}): CandidateEvent => ({
  id: "cd-hoarded:h:20",
  type: "cd-hoarded",
  t: 20,
  unitNames: ["h"],
  facts: { t: "20" },
  ...over,
});
const one = (...menu: CandidateEvent[]) => [{ key: "f r0 h", menu }];

describe("候选配对(A6、B7)", () => {
  it("一张菜单里两张卡同 id:都在", () => {
    const { changes } = compareMenus(one(card(), card({ t: 21 })), one(card()));
    expect(changes.map((c) => [c.change, c.sharedId])).toEqual([
      ["same", true],
      ["gone", true],
    ]);
  });
  it("id 和事实相同、技能或时刻不同:算变了", () => {
    const was = card({ spell: "A", spellId: "1" });
    for (const now of [
      card({ spell: "B", spellId: "2" }),
      { ...was, t: 21 },
      { ...was, decisionNotes: ["x"] },
    ])
      expect(compareMenus(one(was), one(now)).changes[0]!.change).toBe("changed");
  });
  it("旧 A、照旧 B、撤卡 C:照旧与撤卡直接比,看得见 B → C", () => {
    const [b, c] = ["B", "C"].map((spell) => card({ spell }));
    expect(compareMenus(one(b!), one(c!)).changes[0]).toMatchObject({
      change: "changed",
      fields: [".spell"],
    });
  });
});

describe("采集状态(A10)", () => {
  it("一侧失败不算新增或消失,两侧失败不算零差异,空菜单单独数", () => {
    const failed = [{ key: "f r0 h", failed: "x" }];
    for (const [a, b, why] of [
      [failed, one(card()), "左侧采集失败"],
      [one(card()), failed, "右侧采集失败"],
      [failed, failed, "两侧采集失败"],
      [[], one(card()), "左侧没采到"],
    ] as const) {
      const got = compareMenus(a, b);
      expect([got.compared, got.changes.length, got.excluded]).toEqual([
        0,
        0,
        { [why]: 1 },
      ]);
    }
    expect(compareMenus(one(), one())).toMatchObject({ compared: 1, bothEmpty: 1 });
  });
  it("上下文只比两侧都采到的", () => {
    const at = (context?: string) => [{ key: "k", menu: [], ...(context && { context }) }];
    expect(compareMenus(at("a"), at("b"))).toMatchObject({ contexts: 1, contextsChanged: ["k"] });
    expect(compareMenus(at("a"), at())).toMatchObject({ contexts: 0, contextsChanged: [] });
  });
});

describe("三层归属(A8)", () => {
  const layer = (id: string) => ({ me: "本人", mate: "队友", foe: "对手" })[id]!;
  const held = (...ids: string[]) =>
    ids.map((holderId) => ({ holderId, spellId: "1", name: "x", atMs: 0, proven: true }));
  it("按持有者的 GUID,几个人就算几层;没有身份的不算到本人头上", () => {
    expect(layersOf(card({ accused: held("mate", "me") }), layer)).toEqual(["本人", "队友"]);
    expect(
      layersOf(card({ type: "kick-priority-team", accused: held("mate") }), layer),
    ).toEqual(["队友"]);
    expect(layersOf(card({ type: "kick-priority-team" }), layer)).toEqual(["未带身份"]);
    expect(layersOf(card({ type: "death" }), layer)).toEqual(["不问按钮"]);
  });
});

describe("被拒按键(A5)", () => {
  it("按它自己那一行问;没有行号时退到那一毫秒之前", () => {
    const row = { spellId: 5, tSeconds: 226.535 };
    expect(refusedQuestion("u", { ...row, lineIndex: 26780 }, 1000)).toMatchObject({
      ms: 227_535,
      cut: { line: 26780 },
    });
    expect(refusedQuestion("u", row, 1000).cut).toBe("before");
  });
});

describe("真值(A7、A11)", () => {
  it("按键落在两段同样「没好」的边界上:不是边界,是没好", () => {
    const spans = [
      { fromMs: 9000, state: "down" },
      { fromMs: 11_000, state: "down" },
      { fromMs: 14_001, state: "ready" },
    ];
    expect(steadyState(spans, 10_950, 11_050)).toBe("down");
    expect(steadyState(spans, 13_980, 14_050)).toBe("edge");
    expect(steadyState([], 0, 1)).toBe("none");
  });
  it("按钮秒数加起来等于回合长度,最后一段也在", () => {
    const answers = Array.from({ length: 60 }, (_, s) => (s < 50 ? "ready" : "down"));
    const runs = runsOf(answers, (a) => a);
    expect(runs).toEqual([
      { from: 0, to: 50, first: "ready" },
      { from: 50, to: 60, first: "down" },
    ]);
    expect(runs.reduce((n, r) => n + r.to - r.from, 0)).toBe(60);
  });
});
