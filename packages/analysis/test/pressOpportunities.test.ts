import { describe, expect, it } from "vitest";

import {
  type IPressOpportunityInput,
  pressOpportunities,
} from "../src/analysis/pressOpportunities";

const base = (o: Partial<IPressOpportunityInput> = {}): IPressOpportunityInput => ({
  fromS: 90,
  lethalS: 100,
  externalGcd: "on",
  covers: [],
  notRead: [],
  presses: [],
  ...o,
});
const press = (atS: number, gcd: "on" | "off" | "unknown" = "on", spellId = "853") => ({
  atS,
  spellId,
  gcd,
});
const shape = (r: ReturnType<typeof pressOpportunities>) =>
  r.segments.map((s) => `${s.fromS}-${s.toS} ${s.state.kind}${"why" in s.state ? ":" + s.state.why : ""}`);

describe("按键机会：致命伤前逐段读「这一刻能不能按这个外援」", () => {
  it("什么都没挡、本人没按键 → 整段是一个推算空档", () => {
    expect(shape(pressOpportunities(base()))).toEqual(["90-100 gap"]);
  });

  it("门的四类限制原样成为不可行段，同一段的多个原因并列", () => {
    const r = pressOpportunities(
      base({
        covers: [
          { fromS: 92, toS: 95, reason: "blocked" },
          { fromS: 94, toS: 96, reason: "cost" },
        ],
      }),
    );
    expect(shape(r)).toEqual([
      "90-92 gap",
      "92-94 notFeasible",
      "94-95 notFeasible",
      "95-96 notFeasible",
      "96-100 gap",
    ]);
    expect(r.segments[2]!.state).toEqual({ kind: "notFeasible", reasons: ["blocked", "cost"] });
  });

  it("本人按了占公共冷却的技能：这一刻是换键，之后 0.75 秒不可追加，0.75–1.5 秒未知", () => {
    const r = pressOpportunities(base({ presses: [press(93)] }));
    expect(shape(r)).toEqual([
      "90-93 gap",
      "93-93.75 noAddedPress:gcd",
      "93.75-94.5 unknown:gcd",
      "94.5-100 gap",
    ]);
    expect(r.exchanges).toEqual([{ atS: 93, spellId: "853", verdict: "exchange", reasons: [] }]);
  });

  it("窗口开始前按的键，公共冷却带进窗口", () => {
    const r = pressOpportunities(base({ presses: [press(89.5)] }));
    expect(shape(r)).toEqual(["90-90.25 noAddedPress:gcd", "90.25-91 unknown:gcd", "91-100 gap"]);
    expect(r.exchanges).toEqual([]);
  });

  it("本人按的是不占公共冷却的技能 → 不挡追加，也不是换键", () => {
    const r = pressOpportunities(base({ presses: [press(93, "off")] }));
    expect(shape(r)).toEqual(["90-100 gap"]);
    expect(r.exchanges).toEqual([]);
  });

  it("本人按的技能占不占公共冷却没有记录 → 1.5 秒内都写未知，换键也写未知", () => {
    const r = pressOpportunities(base({ presses: [press(93, "unknown")] }));
    expect(shape(r)).toEqual(["90-93 gap", "93-94.5 unknown:pressGcdClass", "94.5-100 gap"]);
    expect(r.exchanges[0]!.verdict).toBe("unknown");
  });

  it("外援不占公共冷却 → 本人的瞬发按键不挡它，也不需要换键", () => {
    const r = pressOpportunities(base({ externalGcd: "off", presses: [press(93), press(95)] }));
    expect(shape(r)).toEqual(["90-100 gap"]);
    expect(r.exchanges.map((e) => e.verdict)).toEqual(["notNeeded", "notNeeded"]);
  });

  it("外援占不占公共冷却没有记录 → 本人按键后 1.5 秒内写未知，不写成可追加", () => {
    const r = pressOpportunities(base({ externalGcd: "unknown", presses: [press(93)] }));
    expect(shape(r)).toEqual(["90-93 gap", "93-94.5 unknown:externalGcdClass", "94.5-100 gap"]);
    expect(r.exchanges[0]!.verdict).toBe("unknown");
  });

  it("读条有结束记录：读条期间不可追加；公共冷却从读条开始算", () => {
    const r = pressOpportunities(
      base({ presses: [{ ...press(93), bar: { endS: 95 } }] }),
    );
    expect(shape(r)).toEqual(["90-93 gap", "93-95 noAddedPress:castBar", "95-100 gap"]);
    const short = pressOpportunities(
      base({ presses: [{ ...press(93), bar: { endS: 93.4 } }] }),
    );
    expect(shape(short)).toEqual([
      "90-93 gap",
      "93-93.4 noAddedPress:castBar",
      "93.4-93.75 noAddedPress:gcd",
      "93.75-94.5 unknown:gcd",
      "94.5-100 gap",
    ]);
  });

  it("读条没有结束记录 → 到给定的最晚结束为止都是未知，不当手空；没有给就一直未知", () => {
    const r = pressOpportunities(
      base({ presses: [{ ...press(93), bar: { endS: null, latestEndS: 96 } }, press(96)] }),
    );
    expect(shape(r)).toEqual([
      "90-93 gap",
      "93-96 unknown:castBarEnd",
      "96-96.75 noAddedPress:gcd",
      "96.75-97.5 unknown:gcd",
      "97.5-100 gap",
    ]);
    const open = pressOpportunities(base({ presses: [{ ...press(98), bar: { endS: null } }] }));
    expect(shape(open)).toEqual(["90-98 gap", "98-100 unknown:castBarEnd"]);
  });

  it("没有结束记录的读条最多未知到读条上限，之后不再占着手", () => {
    const r = pressOpportunities(
      base({ presses: [{ ...press(91), bar: { endS: null, latestEndS: 95 } }] }),
    );
    expect(shape(r)).toEqual(["90-91 gap", "91-95 unknown:castBarEnd", "95-100 gap"]);
  });

  it("外援不占公共冷却时，读条期间写未知（读条中能不能按没有读过），读条起点不需要换键", () => {
    const r = pressOpportunities(
      base({ externalGcd: "off", presses: [{ ...press(93), bar: { endS: 95 } }] }),
    );
    expect(shape(r)).toEqual(["90-93 gap", "93-95 unknown:castBarOffGcd", "95-100 gap"]);
    expect(r.exchanges[0]!.verdict).toBe("notNeeded");
  });

  it("没有位置采样的时段：本来是空档的写未知，不写成够得着", () => {
    const r = pressOpportunities(base({ notRead: [{ fromS: 94, toS: 96, what: "reach" }] }));
    expect(shape(r)).toEqual(["90-94 gap", "94-96 unknown:reach", "96-100 gap"]);
  });

  it("换键那一刻被限制挡着 → 换键不可行并带原因；没有位置 → 换键未知", () => {
    const r = pressOpportunities(
      base({
        covers: [{ fromS: 92, toS: 94, reason: "reach" }],
        notRead: [{ fromS: 96, toS: 98, what: "reach" }],
        presses: [press(93), press(97)],
      }),
    );
    expect(r.exchanges).toEqual([
      { atS: 93, spellId: "853", verdict: "notFeasible", reasons: ["reach"] },
      { atS: 97, spellId: "853", verdict: "unknown", reasons: [] },
    ]);
  });

  it("外援不占公共冷却只免掉因公共冷却而换键：受控、够不着、目标限制照样单独判", () => {
    const r = pressOpportunities(
      base({
        externalGcd: "off",
        covers: [{ fromS: 92, toS: 94, reason: "targetLockout" }],
        notRead: [{ fromS: 96, toS: 98, what: "target" }],
        presses: [press(93), press(97), press(99)],
      }),
    );
    expect(r.exchanges.map((e) => [e.verdict, e.reasons])).toEqual([
      ["notFeasible", ["targetLockout"]],
      ["unknown", []],
      ["notNeeded", []],
    ]);
    expect(shape(r)).toEqual([
      "90-92 gap",
      "92-94 notFeasible",
      "94-96 gap",
      "96-98 unknown:target",
      "98-100 gap",
    ]);
  });

  it("目标限制早有晚无、早无晚有、读不出：各自拆段", () => {
    const early = pressOpportunities(
      base({ covers: [{ fromS: 88, toS: 93, reason: "targetLockout" }] }),
    );
    expect(shape(early)).toEqual(["90-93 notFeasible", "93-100 gap"]);
    const late = pressOpportunities(
      base({ covers: [{ fromS: 97, toS: 130, reason: "targetLockout" }] }),
    );
    expect(shape(late)).toEqual(["90-97 gap", "97-100 notFeasible"]);
    const unread = pressOpportunities(
      base({ notRead: [{ fromS: 95, toS: 95.2, what: "target" }] }),
    );
    expect(shape(unread)).toEqual(["90-95 gap", "95-95.2 unknown:target", "95.2-100 gap"]);
  });

  it("按键当刻的目标限制有逐行读数时以它为准（同毫秒的先后只有行号能证明）", () => {
    const r = pressOpportunities(
      base({
        covers: [{ fromS: 93, toS: 99, reason: "targetLockout" }],
        presses: [
          { ...press(93), targetAtPress: "ok" as const },
          { ...press(95), targetAtPress: "unknown" as const },
          { ...press(99), targetAtPress: "blocked" as const },
        ],
      }),
    );
    expect(r.exchanges.map((e) => [e.verdict, e.reasons])).toEqual([
      ["exchange", []],
      ["unknown", []],
      ["notFeasible", ["targetLockout"]],
    ]);
  });

  it("限制优先于手上的状态：被挡着的时段不写成公共冷却或未知", () => {
    const r = pressOpportunities(
      base({ covers: [{ fromS: 93.5, toS: 94.2, reason: "blocked" }], presses: [press(93)] }),
    );
    expect(shape(r)).toEqual([
      "90-93 gap",
      "93-93.5 noAddedPress:gcd",
      "93.5-94.2 notFeasible",
      "94.2-94.5 unknown:gcd",
      "94.5-100 gap",
    ]);
  });

  it("致命伤之后的按键和限制不进清单，也不改变之前的任何一段", () => {
    const before = pressOpportunities(base({ presses: [press(93)] }));
    const after = pressOpportunities(
      base({
        presses: [press(93), press(100), press(100.2, "unknown"), { ...press(101), bar: { endS: null } }],
        covers: [{ fromS: 100, toS: 105, reason: "blocked" }],
        notRead: [{ fromS: 100, toS: 101, what: "reach" }],
      }),
    );
    expect(after).toEqual(before);
  });

  it("各段首尾相接、盖满窗口、没有零长度段、相邻段不同", () => {
    const r = pressOpportunities(
      base({
        covers: [
          { fromS: 89, toS: 90.4, reason: "cooldown" },
          { fromS: 95.5, toS: 96.1, reason: "blocked" },
        ],
        notRead: [{ fromS: 97.75, toS: 98.25, what: "target" }],
        presses: [press(91.1), { ...press(92.9), bar: { endS: 94.3 } }, press(96.05, "off"), press(98)],
      }),
    );
    expect(r.segments[0]!.fromS).toBe(90);
    expect(r.segments[r.segments.length - 1]!.toS).toBe(100);
    r.segments.forEach((s, i) => {
      expect(s.toS).toBeGreaterThan(s.fromS);
      if (i > 0) {
        expect(s.fromS).toBe(r.segments[i - 1]!.toS);
        expect(s.state).not.toEqual(r.segments[i - 1]!.state);
      }
    });
  });

  it("按键的先后顺序不影响结果（输入数组换序）", () => {
    const presses = [press(91.1), { ...press(92.9), bar: { endS: 94.3 } }, press(96.05, "off"), press(98)];
    const a = pressOpportunities(base({ presses }));
    const b = pressOpportunities(base({ presses: [...presses].reverse() }));
    expect(b).toEqual(a);
  });

  it("窗口第一毫秒的按键也是这段时间里的按键：算换键", () => {
    const r = pressOpportunities(base({ presses: [press(90)] }));
    expect(r.exchanges).toEqual([{ atS: 90, spellId: "853", verdict: "exchange", reasons: [] }]);
  });

  it("按键当刻有逐行的目标读数时，只有位置没读到才算未读；目标读不出的时段不再让它变未知", () => {
    const r = pressOpportunities(
      base({
        notRead: [{ fromS: 92, toS: 94, what: "target" }],
        presses: [{ ...press(93), targetAtPress: "ok" }],
      }),
    );
    expect(r.exchanges[0]!.verdict).toBe("exchange");
    const noReach = pressOpportunities(
      base({
        notRead: [{ fromS: 92, toS: 94, what: "reach" }],
        presses: [{ ...press(93), targetAtPress: "ok" }],
      }),
    );
    expect(noReach.exchanges[0]!.verdict).toBe("unknown");
  });

  // codex round 1 #1
  it("不占公共冷却的按键不解除此前按键占着的公共冷却；窗口前带进来的也一样", () => {
    const want = ["90-93 gap", "93-93.75 noAddedPress:gcd", "93.75-94.5 unknown:gcd", "94.5-100 gap"];
    expect(shape(pressOpportunities(base({ presses: [press(93), press(93.2, "off", "96231")] })))).toEqual(want);
    expect(shape(pressOpportunities(base({ presses: [press(89.5), press(90.1, "off", "96231")] })))).toEqual([
      "90-90.25 noAddedPress:gcd",
      "90.25-91 unknown:gcd",
      "91-100 gap",
    ]);
  });

  it("占不占没有记录的按键：不把确定占着的那 0.75 秒改成未知，之后按它自己的 1.5 秒写未知", () => {
    const r = pressOpportunities(base({ presses: [press(93), press(93.2, "unknown", "999")] }));
    expect(shape(r)).toEqual(["90-93 gap", "93-93.75 noAddedPress:gcd", "93.75-94.7 unknown:pressGcdClass", "94.7-100 gap"]);
  });

  // codex round 2 #3
  it("没有结束记录的读条：不占公共冷却的按键不截断它，到给定的最晚结束为止是未知，之后手空", () => {
    const bar = { ...press(93, "on", "19750"), bar: { endS: null, latestEndS: 95 } };
    expect(shape(pressOpportunities(base({ presses: [bar, press(95, "off", "96231")] })))).toEqual([
      "90-93 gap",
      "93-95 unknown:castBarEnd",
      "95-100 gap",
    ]);
    // …and it does not release the global cooldown another press still holds
    expect(shape(pressOpportunities(base({ presses: [bar, press(94.8), press(95, "off", "96231")] })))).toEqual([
      "90-93 gap",
      "93-94.8 unknown:castBarEnd",
      "94.8-95.55 noAddedPress:gcd",
      "95.55-96.3 unknown:gcd",
      "96.3-100 gap",
    ]);
  });

  // codex round 3 #2, #3
  it("没有结束记录的读条很早就被顶掉：它自己的公共冷却照样从起点算", () => {
    const bar = { ...press(93, "on", "19750"), bar: { endS: null, latestEndS: 93.2 } };
    expect(shape(pressOpportunities(base({ presses: [bar, press(93.2, "off", "96231")] })))).toEqual([
      "90-93 gap",
      "93-93.2 unknown:castBarEnd",
      "93.2-93.75 noAddedPress:gcd",
      "93.75-94.5 unknown:gcd",
      "94.5-100 gap",
    ]);
  });
  it("没有结束记录的读条：后面的按键本身不截断它，占不占没有记录的也一样", () => {
    const bar = { ...press(93, "on", "19750"), bar: { endS: null, latestEndS: 97 } };
    const r = shape(pressOpportunities(base({ presses: [bar, press(93.2, "unknown", "999")] })));
    // no gap before the bar's own bound: the later press's unread global cooldown, then the bar again
    expect(r).toEqual([
      "90-93 gap",
      "93-93.2 unknown:castBarEnd",
      "93.2-94.7 unknown:pressGcdClass",
      "94.7-97 unknown:castBarEnd",
      "97-100 gap",
    ]);
  });
});
