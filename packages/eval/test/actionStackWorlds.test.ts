/**
 * The rulers of `worlds.ts` by themselves: each on a pair of menus it has to
 * let pass and on the one next to it that it has to report.
 */
import type {
  AccusedButton,
  CandidateEvent,
} from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it } from "vitest";

import { START } from "../../analysis/test/support/stackRounds";
import { unprovenNew } from "../src/actionStack/compareCaptures";
import { policyViolations } from "../src/actionStack/policyMenus";
import {
  doubtsOfNothing,
  nobodyNear,
  onlyCut,
  premisesUp,
  worldViolations,
} from "../src/actionStack/worlds";
import { placed } from "./support/stage3Rounds";

const button = (over: Partial<AccusedButton> = {}): AccusedButton => ({
  holderId: "A",
  spellId: "527",
  name: "Purify",
  atS: 10,
  proven: true,
  ...over,
});
const card = (over: Partial<CandidateEvent> = {}): CandidateEvent => ({
  id: "x:1",
  type: "missed-cleanse",
  t: 10,
  unitNames: ["T"],
  facts: { t: "10" },
  accused: [button()],
  ...over,
});
const fields = (vs: readonly { field?: string; what: string }[]) =>
  vs.map((v) => v.field ?? v.what);
/** `kept` against the two worlds */
const worlds = (
  kept: CandidateEvent[],
  ready: CandidateEvent[],
  down: CandidateEvent[] = ready,
) =>
  worldViolations(kept, ready, down).map(
    (v) => `${v.world}:${v.field ?? v.what}`,
  );

describe("两种世界", () => {
  it("只许去掉,不许换、不许加", () => {
    expect(onlyCut("A、B、C", "A、C")).toBe(true);
    expect(onlyCut("A、B", "A、B、C")).toBe(false);
    expect(onlyCut("A、B", "B、A")).toBe(false);
    expect(onlyCut(3, 2)).toBe(false);
  });
  it("留下的卡有一边没有:报是哪一边", () => {
    expect(worlds([card()], [card()])).toEqual([]);
    expect(worlds([card()], [card()], [])).toEqual(["down:new-card"]);
    expect(worlds([card()], [], [card()])).toEqual(["ready:new-card"]);
  });
  it("旁边那句话:可以不说、少说;没有交代的字段一个字也不能变", () => {
    const says = (v: string | undefined, claimed = true) =>
      card({
        facts: { t: "10", ...(v !== undefined && { ownerSelfRemoval: v }) },
        ...(claimed && {
          handClaims: [{ facts: ["ownerSelfRemoval"], buttons: [button()] }],
        }),
      });
    expect(worlds([says(undefined)], [says("Cloak")])).toEqual([]);
    expect(worlds([says("Cloak")], [says("Cloak、Bubble")])).toEqual([]);
    expect(worlds([says("Cloak")], [says("Bubble")])).toEqual([
      "ready:ownerSelfRemoval",
      "down:ownerSelfRemoval",
    ]);
    expect(
      worlds([says("Cloak")], [says("Cloak、Bubble", false)]),
    ).toHaveLength(2);
  });
  it("按几个按钮一起算的秒数:只许往弱的一头动", () => {
    const free = (s: string) =>
      card({
        facts: { t: "10", ownerSelfRemovalFreeS: s },
        handClaims: [{ facts: ["ownerSelfRemovalFreeS"], buttons: [button()] }],
      });
    expect(worlds([free("2.0")], [free("3.0")])).toEqual([]);
    expect(worlds([free("3.0")], [free("2.0")])).toHaveLength(2);
  });
  it("「不知道」只能用这句话自己备好的说法", () => {
    const why = (v: string, otherwise = "unknown") =>
      card({
        type: "kick-priority-team",
        facts: { t: "10", ownerWhy: v },
        handClaims: [
          {
            facts: ["ownerWhy"],
            buttons: [button()],
            otherwise: { facts: { ownerWhy: otherwise } },
          },
        ],
      });
    expect(worlds([why("unknown")], [why("on cooldown (3s)")])).toEqual([]);
    expect(worlds([why("rooted")], [why("on cooldown (3s)")])).toHaveLength(2);
  });

  describe("例外:团队断法卡让位给个人卡", () => {
    const mate = button({ holderId: "B", spellId: "1766", name: "Kick" });
    const team = card({
      id: "team",
      type: "kick-priority-team",
      facts: { t: "10", ownerWhy: "unknown" },
      spellId: "2061",
      accused: [mate],
    });
    const mine = (over: Partial<CandidateEvent> = {}) =>
      card({
        id: "mine",
        type: "kick-priority-missed",
        spellId: "2061",
        handClaims: [{ facts: ["othersFeasible"], buttons: [mate] }],
        ...over,
      });
    const inReady = (kept: CandidateEvent, ready: CandidateEvent) =>
      worlds([kept], [ready], [kept]);
    it("同一刻、同一读条、列了同一位队友:过", () =>
      expect(inReady(team, mine())).toEqual([]));
    it.each<[string, CandidateEvent, CandidateEvent]>([
      ["另一刻", team, mine({ t: 11 })],
      ["另一个读条", team, mine({ spellId: "2060" })],
      ["没列这位队友", team, mine({ handClaims: [] })],
      [
        "说了本人为什么断不了",
        { ...team, facts: { t: "10", ownerWhy: "rooted" } },
        mine(),
      ],
      ["谁也没点名", { ...team, accused: [] }, mine()],
    ])("%s:报", (_, kept, ready) =>
      expect(inReady(kept, ready)).toEqual(["ready:new-card"]),
    );
  });

  it("例外:cd-hoarded 只印前三个;卡没了、别的字段变了照报", () => {
    const three = (names: string, more: Record<string, string> = {}) =>
      card({
        type: "cd-hoarded",
        spell: names.split("; ")[0],
        facts: { t: "10", readyCds: names, ...more },
      });
    expect(worlds([three("B; D")], [three("A; B; C")])).toEqual([]);
    expect(worlds([three("B; D")], [three("A; B; C")], [])).toEqual([
      "down:new-card",
    ]);
    expect(
      worlds([three("B", { minHp: "20" })], [three("B", { minHp: "30" })]),
    ).toEqual(["ready:minHp", "down:minHp"]);
  });
});

describe("两种世界:按卡种放行的几处,旁边一格都要报", () => {
  const kept = (c: CandidateEvent, menu: CandidateEvent[]) => {
    const why: string[] = [];
    const out = worldViolations([c], menu, [c], (w) => why.push(w)).map(
      (v) => v.field ?? v.what,
    );
    return { out, why };
  };
  it("一池两个技能换了首位编号:话一样才放", () => {
    const waste = (id: string, spell: string) =>
      card({ id, type: "cd-waste", facts: { spell } });
    expect(
      kept(waste("w:1022", "Spellwarding"), [
        waste("w:204018", "Spellwarding"),
      ]),
    ).toEqual({
      out: [],
      why: ["the same words, another id"],
    });
    expect(
      kept(waste("w:1022", "Spellwarding"), [waste("w:204018", "Protection")])
        .out,
    ).toEqual(["new-card"]);
    expect(
      kept({ ...waste("w:1022", "S"), t: 11 }, [waste("w:204018", "S")]).out,
    ).toEqual(["new-card"]);
  });
  it("并进了另一张卡的「也还拿着」:时刻、治疗、控制、按钮都要对上", () => {
    const sync = (id: string, t: string, more: Partial<CandidateEvent> = {}) =>
      card({
        id,
        type: "missed-sync-window",
        facts: { t, healer: "H", cc: "Cyclone" },
        ...more,
      });
    const list = (alsoHeldAt: string, over: Partial<CandidateEvent> = {}) =>
      sync("s:1", "0:40", {
        facts: { t: "0:40", healer: "H", cc: "Cyclone", alsoHeldAt },
        ...over,
      });
    const later = sync("s:2", "1:07");
    expect(kept(later, [list("1:07, 1:30")])).toEqual({
      out: [],
      why: ["in another card's list"],
    });
    expect(kept(later, [list("1:08")]).out).toEqual(["new-card"]);
    expect(
      kept(later, [list("1:07", { accused: [button({ name: "Other" })] })]).out,
    ).toEqual(["new-card"]);
    expect(kept({ ...later, accused: [] }, [list("1:07")]).out).toEqual([
      "new-card",
    ]);
  });
  it("名额满了、挤它的是撤卡那份没有的一张:放;没满、或两张都在:报", () => {
    const hoarded = (id: string, t = 10) =>
      card({ id, type: "cd-hoarded", t, facts: { t: String(t) } });
    const mine = hoarded("c");
    expect(kept(mine, [hoarded("a"), hoarded("b")])).toEqual({
      out: [],
      why: ["no room for it"],
    });
    expect(kept(mine, [hoarded("a")]).out).toEqual(["new-card"]);
    const other = { ...hoarded("a"), type: "death" };
    expect(
      kept({ ...mine, type: "death" }, [other, { ...other, id: "b" }]).out,
    ).toEqual(["new-card"]);
    expect(
      worldViolations(
        [mine, hoarded("a"), hoarded("b")],
        [hoarded("a"), hoarded("b")],
        [],
      ).filter((v) => v.world === "ready"),
    ).toHaveLength(1);
  });
  it("站远些:「可能有位移」哪边都成立;点名说好了的不成立", () => {
    const eaten = (outRangeable: string) =>
      card({ type: "kick-eaten", facts: { t: "10", outRangeable } });
    const unsure = "withhold (a gap-closer of theirs may have been ready)";
    for (const was of ["yes (20 yd)", "withhold (kicker 5.7 yd beyond)"]) {
      expect(kept(eaten(unsure), [eaten(was)]).out).toEqual([]);
      expect(kept(eaten("withhold (Harpoon ready)"), [eaten(was)]).out).toEqual(
        ["outRangeable"],
      );
    }
    expect(kept(eaten("yes (20 yd)"), [eaten(unsure)]).out).toEqual([
      "outRangeable",
    ]);
  });
  it("危机说明:名单只许变短;别的字、多一个名字都报", () => {
    const note = (list: string, hp = "35") =>
      card({
        type: "death",
        decisionNotes: [
          `Crisis on A at 70s (${hp}% HP): response recorded. Cooldown list: ${list}. This does not prove usability, use or late play.`,
        ],
        decisionEvidence: [
          { kind: "crisis", hp: Number(hp), readyIds: list.split(", ") },
        ] as never,
      });
    expect(kept(note("B"), [note("A, B")]).out).toEqual([]);
    expect(kept(card({ type: "death" }), [note("A, B")]).out).toEqual([]);
    for (const other of [note("A, C"), note("A", "3")])
      expect(kept(other, [note("A, B")]).out.sort()).toEqual([
        ".decisionEvidence",
        ".decisionNotes",
      ]);
  });
});

describe("没有一处不明时", () => {
  it("三种处理一样、按钮都有证据:过", () =>
    expect(doubtsOfNothing([card()], [card()], [card()])).toEqual([]));
  it("还带着未证的按钮、卡少了一张、多了记号:都报", () => {
    const open = card({ accused: [button({ proven: false })] });
    expect(fields(doubtsOfNothing([open], [open], [open]))).toEqual([
      ".proven",
    ]);
    expect(fields(doubtsOfNothing([card()], [card()], []))).toEqual([
      "new-card",
    ]);
    const marked = card({ readiness: "unverified" });
    expect(fields(doubtsOfNothing([card()], [marked], [card()]))).toContain(
      ".readiness",
    );
  });
});

it("前提在卡片那一刻已经好了:报;别类卡、未证的、不是前提的不归它管", () => {
  const kick = (
    over: Partial<AccusedButton> = {},
    type = "kick-priority-missed",
  ) => card({ type, accused: [button({ premise: true, ...over })] });
  const up = () => true;
  expect(fields(premisesUp([kick()], up))).toEqual([".premise"]);
  expect(premisesUp([kick()], () => false)).toEqual([]);
  expect(premisesUp([kick({ proven: false })], up)).toEqual([]);
  expect(premisesUp([kick({ premise: undefined })], up)).toEqual([]);
  expect(premisesUp([kick({}, "missed-sync-window")], up)).toEqual([]);
});

describe("没人够得到", () => {
  const unit = (id: string, name: string, y: number) =>
    [id, { id, name, advancedActions: placed(id, 0, y, 100, 30) }] as const;
  const at = (yd: number) =>
    ({
      startTime: START,
      units: Object.fromEntries([
        unit("A", "A", yd),
        unit("B", "B", 90),
        unit("T", "T", 0),
      ]),
    }) as never;
  const far = button({ holderId: "B" });
  it("全员都远才报;有一个够得到、本人自解、没有坐标都不报", () => {
    expect(fields(nobodyNear([card()], at(60)))).toEqual([".accused"]);
    expect(nobodyNear([card()], at(39))).toEqual([]);
    expect(nobodyNear([card({ accused: [far, button()] })], at(39))).toEqual(
      [],
    );
    expect(
      nobodyNear([card({ accused: [far, button()] })], at(60)),
    ).toHaveLength(1);
    expect(
      nobodyNear([card({ accused: [button({ holderId: "T" })] })], at(60)),
    ).toEqual([]);
    expect(nobodyNear([card({ t: 100 })], at(60))).toEqual([]);
    expect(nobodyNear([card({ type: "cd-waste" })], at(60))).toEqual([]);
  });
});

describe("尺子:空身份与新冒出来的卡", () => {
  const judge = (c: CandidateEvent) =>
    fields(
      policyViolations([c], [c], [c], { ownerId: "A", nameOf: () => undefined })
        .violations,
    );
  it("这类卡没有按钮就不成立:空名单报;危机没应对的空名单不报", () => {
    expect(judge(card({ type: "cd-hoarded", accused: [] }))).toEqual([
      ".accused",
    ]);
    expect(judge(card({ type: "crisis-no-response", accused: [] }))).toEqual(
      [],
    );
  });
  it("关栈没有、开栈多出来的卡:要么有证据,要么是递补", () => {
    const open = card({ accused: [button({ proven: false })] });
    const other = card({ id: "y:2" });
    expect(unprovenNew([], [card()])).toEqual([]);
    expect(unprovenNew([], [open])).toHaveLength(1);
    expect(unprovenNew([other], [open])).toEqual([]);
    expect(unprovenNew([other], [other, open])).toHaveLength(1);
  });
});
