import type { CandidateEvent } from "@gladlog/analysis";

import { resolveJumpTarget, splitEvidence } from "./jumpTarget";

// a candidate with a moment carries it as `facts.t` (the menu's `t=…s`)
const ev = (id: string, t: number, unitNames: string[] = []): CandidateEvent =>
  ({
    id,
    t,
    type: "death",
    unitNames,
    facts: { t: String(t) },
  }) as unknown as CandidateEvent;
// a whole-round observation: placeholder t 0 and no `facts.t`
// (candidateFindings: `t: 0, // whole-round observation`)
const whole = (id: string, unitNames: string[] = []): CandidateEvent =>
  ({
    id,
    t: 0,
    type: "cd-waste",
    unitNames,
    facts: { spell: "Blessing of Spellwarding" },
  }) as unknown as CandidateEvent;

describe("resolveJumpTarget", () => {
  it("命中不到候选事件 → null(调用方据此不跳转,而不是跳到 0:00)", () => {
    expect(resolveJumpTarget([ev("a", 5)], ["nope"])).toBeNull();
    expect(resolveJumpTarget([], ["a"])).toBeNull();
  });

  it("取引用事件里最早的时刻", () => {
    const cands = [ev("a", 30), ev("b", 12), ev("c", 44)];
    expect(resolveJumpTarget(cands, ["a", "b", "c"])?.t).toBe(12);
  });

  it("只看被引用的事件,不被更早的无关事件带偏", () => {
    const cands = [ev("early", 1), ev("a", 30), ev("b", 20)];
    expect(resolveJumpTarget(cands, ["a", "b"])?.t).toBe(20);
  });

  // Advice repair F1: a death card that also cites a "never pressed this
  // round" row replayed at 0:00 — the placeholder t of the whole-round row
  // won the "earliest" pick (solo sample: a death at 119.375 s).
  it("混引死亡和整轮观察:定位到死亡时刻,不落到占位的 0 秒", () => {
    const cands = [
      whole("cd-waste:P6:204018", ["甲"]),
      ev("death:P6:119", 119.375, ["甲"]),
      ev("death-setup:P6:112", 112.4, ["乙"]),
    ];
    const target = resolveJumpTarget(cands, [
      "cd-waste:P6:204018",
      "death:P6:119",
    ]);
    expect(target?.t).toBe(119.375);
    expect(target?.unitNames).toEqual(["甲"]);
    // whichever order the card lists them in
    expect(
      resolveJumpTarget(cands, ["death:P6:119", "cd-waste:P6:204018"])?.t,
    ).toBe(119.375);
    // several timed events beside it: still the earliest of the timed ones
    expect(
      resolveJumpTarget(cands, [
        "cd-waste:P6:204018",
        "death:P6:119",
        "death-setup:P6:112",
      ])?.t,
    ).toBe(112.4);
  });

  it("只引整轮观察:没有时刻 → null,不跳到 0:00", () => {
    const cands = [whole("cd-waste:P6:204018", ["甲"]), ev("a", 30)];
    expect(resolveJumpTarget(cands, ["cd-waste:P6:204018"])).toBeNull();
  });

  it("真实发生在开场 0 秒的事件仍然定位到 0", () => {
    const cands = [ev("kick:0", 0, ["甲"]), ev("b", 20)];
    expect(resolveJumpTarget(cands, ["kick:0"])?.t).toBe(0);
    expect(resolveJumpTarget(cands, ["kick:0", "b"])?.t).toBe(0);
    // and beside a whole-round row it is the timed one that is taken
    const mixed = [...cands, whole("w")];
    expect(resolveJumpTarget(mixed, ["w", "b"])?.t).toBe(20);
    expect(resolveJumpTarget(mixed, ["w", "kick:0"])?.t).toBe(0);
  });

  it("splitEvidence:有时刻的按时间排,整轮观察单列", () => {
    const cands = [whole("w1"), ev("a", 30), whole("w2"), ev("b", 12)];
    const s = splitEvidence(cands, ["w1", "a", "w2", "b", "nope"]);
    expect(s.timed.map((c) => c.id)).toEqual(["b", "a"]);
    expect(s.wholeRound.map((c) => c.id)).toEqual(["w1", "w2"]);
    expect(splitEvidence(cands, []).timed).toEqual([]);
  });

  it("合并涉及单位并去重", () => {
    const cands = [ev("a", 10, ["甲", "乙"]), ev("b", 20, ["乙", "丙"])];
    expect(resolveJumpTarget(cands, ["a", "b"])?.unitNames).toEqual([
      "甲",
      "乙",
      "丙",
    ]);
  });
});
