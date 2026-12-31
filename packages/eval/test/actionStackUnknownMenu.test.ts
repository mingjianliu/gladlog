/**
 * What an unknown may do to a menu (`policyMenus.ts`), on the reproductions of
 * the round-2 review (part B, P1-2 … P1-5).
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { applyUnknownPolicy } from "@gladlog/analysis/src/analysis/accusedButtons";
import { cdWasteEvents } from "@gladlog/analysis/src/analysis/candidateFindings";
import { missedSyncWindowEvents } from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import type {
  AccusedButton,
  CandidateEvent,
} from "@gladlog/analysis/src/analysis/types";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { kickersAtCastStart } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  registerStackProvider,
  type StackAnswer,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { makeAuraEvent } from "../../analysis/test/ported/testHelpers";
import {
  entryOf,
  FOE,
  HERO,
  MATE,
  round,
  START,
} from "../../analysis/test/support/stackRounds";
import {
  pairById,
  policyViolations,
  strengthened,
} from "../src/actionStack/policyMenus";

let restore = () => {};
beforeAll(() => ensureAnalysisData());
afterEach(() => {
  restore();
  restore = () => {};
});
/** the ledger's menu, and the finished one `drop` leaves when `unknownAt` is
 * unknown */
function menus(
  unknownAt: (spellId: string, ms: number) => boolean,
  read: () => CandidateEvent[],
) {
  const off = read();
  const real = stackProvider();
  const unknown: StackAnswer = { state: "unknown", code: "forced" };
  registerStackProvider({
    ...real,
    cooldown: (_r, _u, id, ms) => (unknownAt(id, ms) ? unknown : undefined),
  });
  restore = setActionStack("A", { unknown: "drop" });
  try {
    return { off, drop: applyUnknownPolicy(read()) };
  } finally {
    registerStackProvider(real);
  }
}

const card = (over: Partial<CandidateEvent>): CandidateEvent => ({
  id: "a",
  type: "cd-hoarded",
  t: 20,
  unitNames: ["h"],
  facts: { t: "20", readyCds: "A; B" },
  ...over,
});

describe("尺子自己", () => {
  it("只许少一张卡,或一张卡少点几个按钮", () => {
    const two = card({ spell: "A", spellId: "1" });
    const one = card({ spell: "B", spellId: "2", facts: { t: "20", readyCds: "B" } });
    expect(strengthened([two], [])).toEqual([]);
    expect(strengthened([two], [one])).toEqual([]);
    const what = (menu: CandidateEvent[]) =>
      strengthened([two], menu).map((v) => v.field ?? v.what);
    expect(what([card({ facts: { t: "20", readyCds: "C" } })])).toContain("readyCds");
    expect(what([card({ facts: { t: "20", readyCds: "A; B", othersFeasible: "x" } })])).toContain(
      "othersFeasible",
    );
    expect(what([two, card({ id: "b" })])).toEqual(["new-card"]);
  });
  it("责任转移也是多出来的卡", () => {
    const missed = card({ id: "kick-priority-missed:h:20", type: "kick-priority-missed" });
    const team = card({ id: "kick-priority-team:h:20", type: "kick-priority-team" });
    expect(strengthened([missed], [team])).toMatchObject([
      { what: "new-card", type: "kick-priority-team" },
    ]);
  });
  it("同一个 id 的两张卡各自配对,不互相盖掉", () => {
    const pairs = pairById([card({}), card({ t: 30 })], [card({})]);
    expect(pairs.map((p) => [p.a?.t, p.b?.t, p.shared])).toEqual([
      [20, 20, true],
      [30, undefined, true],
    ]);
  });
});

describe("三种处理按按钮身份互相比(持有者、技能、目标)", () => {
  const held = (
    name: string,
    proven: boolean,
    over: Partial<AccusedButton> = {},
  ): AccusedButton => ({
    holderId: "me",
    spellId: `#${name}`,
    name,
    atS: 0,
    proven,
    ...over,
  });
  const says = (...buttons: AccusedButton[]) =>
    card({
      facts: { t: "20", readyCds: buttons.map((b) => b.name).join("; ") },
      accused: buttons,
    });
  const marked = (c: CandidateEvent, buttons: string[]): CandidateEvent => ({
    ...c,
    readiness: "unverified",
    unverified: { buttons },
  });
  const [A, B] = [held("A", true), held("B", false)];
  const who = {
    ownerId: "me",
    nameOf: (id: string) => ({ me: "Me-R", mate: "Friend-Realm" })[id],
  };
  type Three = [CandidateEvent[], CandidateEvent[], CandidateEvent[]];
  const fields = (...menus: Three) =>
    policyViolations(...menus, who).violations.map((v) => v.field ?? v.what);

  it("少掉的正好是未知的那个、降级点了它的名:没有违反", () => {
    const both = says(A, B);
    expect(fields([both], [marked(both, ["B"])], [says(A)])).toEqual([]);
    expect(fields([says(B)], [marked(says(B), ["B"])], [])).toEqual([]);
    expect(fields([says(A)], [says(A)], [says(A)])).toEqual([]);
  });
  it("身份换了人,别的一字不差:撤卡、降级两处都报", () => {
    const mates = { ...says(A), accused: [{ ...A, holderId: "mate" }] };
    expect(fields([says(A)], [says(A)], [mates])).toEqual([".accused"]);
    expect(fields([says(A)], [mates], [says(A)])).toEqual([".accused"]);
    const aimed = { ...says(A), accused: [{ ...A, targetId: "mate" }] };
    expect(fields([says(A)], [says(A)], [aimed])).toEqual([".accused"]);
  });
  it("少掉的是证实了的那个:报", () => {
    const both = says(A, B);
    expect(fields([both], [marked(both, ["B"])], [says(B)])).toContain(".accused");
  });
  it("降级没点名、点错名、该标没标:报", () => {
    const both = says(A, B);
    for (const wrong of [[], ["A"], ["A", "B"]])
      expect(fields([both], [marked(both, wrong)], [says(A)])).toEqual([".unverified"]);
    expect(fields([both], [both], [says(A)])).toEqual([".readiness", ".unverified"]);
  });
  it("留着未知的卡、撤掉证实的卡、前提未知还留着:报", () => {
    expect(fields([says(B)], [marked(says(B), ["B"])], [says(B)])).toContain("card");
    expect(fields([says(A)], [says(A)], [])).toContain("card");
    const wall = held("Wall", false, { holderId: "foe", premise: true });
    const rests = { ...says(A), accused: [A, wall] };
    expect(fields([rests], [marked(rests, ["Wall"])], [])).toEqual([]);
    expect(fields([rests], [marked(rests, ["Wall"])], [says(A)])).toContain("card");
  });
  it("卡上写的按钮和带的身份对不上:报", () => {
    const both = says(A, B);
    const wrong = { ...says(B), accused: [A] };
    expect(fields([both], [marked(both, ["B"])], [wrong])).toEqual(["readyCds"]);
  });
  it("结构化短语没跟着少(第 4 轮 2):事实、名字、身份都对,印出来的还是两个", () => {
    const parts = (...items: string[]) => ({
      factParts: { readyCds: { kind: "names", params: { items } } } as never,
    });
    const both = { ...says(A, B), ...parts("A", "B") };
    const demoted = marked(both, ["B"]);
    expect(fields([both], [demoted], [{ ...says(A), ...parts("A") }])).toEqual([]);
    expect(fields([both], [demoted], [{ ...says(A), ...parts("A", "B") }])).toEqual([
      ".factParts",
    ]);
    // …nor on a card nothing happened to
    const odd = { ...says(A), ...parts("A", "B") };
    expect(fields([odd], [odd], [odd])).toContain(".factParts");
  });
  it("没有 .spell 的卡,.spellId 照样核(第 4 轮 3)", () => {
    const headed = (c: CandidateEvent, spellId: string) => ({ ...c, spellId });
    const both = headed(says(B, A), B.spellId);
    const demoted = marked(both, ["B"]);
    expect(fields([both], [demoted], [headed(says(A), A.spellId)])).toEqual([]);
    expect(fields([both], [demoted], [headed(says(A), B.spellId)])).toEqual([".spellId"]);
  });
  it("没有身份:单独计数(没变的也数),不混进换持有者;印出来的名字照样核", () => {
    const [plain, thin] = [card({}), card({ facts: { t: "20", readyCds: "A" } })];
    const said = (buttons: string[] | null, drop: CandidateEvent[]) =>
      policyViolations([plain], [buttons ? marked(plain, buttons) : plain], drop, who);
    const open = { unjudged: { "cd-hoarded": 1 }, noneHeld: {}, judged: 0 };
    expect(said(["B"], [thin])).toEqual({ violations: [], ...open });
    expect(said([], [thin])).toMatchObject({ violations: [{ field: ".unverified" }], ...open });
    expect(said(["A"], [thin])).toMatchObject({ violations: [{ field: ".unverified" }] });
    expect(said(["A", "B"], [])).toEqual({ violations: [], ...open });
    expect(said(null, [thin]).violations.map((v) => v.field)).toEqual([
      ".readiness",
      ".unverified",
    ]);
    // nothing happened to it: still a card nobody could judge
    expect(said(null, [plain])).toEqual({ violations: [], ...open });
    const death = card({ type: "death", facts: { t: "20" } });
    expect(policyViolations([death], [death], [death], who)).toEqual({
      violations: [],
      unjudged: {},
      noneHeld: {},
      judged: 0,
    });
  });
  it("写明没有谁的按钮在手:算评过、单独计数;印了按钮却这么写:报", () => {
    const none = card({ type: "crisis-no-response", facts: { t: "20" }, accused: [] });
    expect(policyViolations([none], [none], [none], who)).toEqual({
      violations: [],
      unjudged: {},
      noneHeld: { "crisis-no-response": 1 },
      judged: 1,
    });
    expect(fields([none], [none], [])).toEqual(["card"]);
    const lie = card({ accused: [] });
    expect(fields([lie], [lie], [lie])).toEqual([".accused", "readyCds", "readyCds"]);
  });
  it("漏驱散:本人不能驱时,少掉的是名单里那位队友,印的专精跟着少", () => {
    const mates = (...accused: AccusedButton[]) =>
      card({
        type: "missed-cleanse",
        facts: {
          t: "20",
          ownerCanDispel: "no",
          eligibleDispellers:
            accused.map((b) => b.name).join(", ") || "no one on your team",
        },
        accused,
      });
    const druid = held("Restoration Druid", false, { holderId: "mate" });
    const holy = held("Holy Priest", true, { holderId: "third" });
    const both = mates(druid, holy);
    const demote = [marked(both, ["Restoration Druid"])];
    expect(fields([both], demote, [mates(holy)])).toEqual([]);
    expect(fields([both], demote, [mates(druid)])).toContain(".accused");
    expect(
      fields([both], demote, [{ ...both, accused: [holy] }]),
    ).toEqual(["eligibleDispellers"]);
    expect(fields([mates()], [mates()], [mates()])).toEqual([]);
  });
  describe("瘦身不放过别的变化", () => {
    const PI = "Power Infusion";
    const [mine, his] = [
      held(PI, true),
      held(PI, false, { holderId: "mate" }),
    ];
    const lock = (readyCds: string, accused: AccusedButton[], over = {}) =>
      card({
        type: "missed-sync-window",
        spell: "Fear",
        spellId: "5782",
        facts: { t: "20", readyCds },
        accused,
        ...over,
      });
    const both = lock(`${PI} (yours)、${PI} (Friend-Realm's)`, [mine, his]);
    it("留下的是本人的身份、印的是队友那一条:报", () => {
      expect(fields([both], [marked(both, [PI])], [lock(`${PI} (yours)`, [mine])])).toEqual([]);
      expect(
        fields([both], [marked(both, [PI])], [lock(`${PI} (Friend-Realm's)`, [mine])]),
      ).toEqual(["readyCds"]);
    });
    it("同一次瘦身里换了控制技能:报", () => {
      const blind = lock(`${PI} (yours)`, [mine], { spell: "Blind", spellId: "2094" });
      expect(fields([both], [marked(both, [PI])], [blind]).sort()).toEqual([
        ".spell",
        ".spellId",
      ]);
      // nor for the button that is left: the control is what the card is about
      const asButton = lock(`${PI} (yours)`, [mine], { spell: PI, spellId: `#${PI}` });
      expect(fields([both], [marked(both, [PI])], [asButton]).sort()).toEqual([
        ".spell",
        ".spellId",
      ]);
    });
    it("cd-hoarded 的头一个按钮:只许换成留下来的头一个,编号跟着它", () => {
      const [a, b] = [held("A", false), held("B", true)];
      const two = { ...says(a, b), spell: "A", spellId: "#A" };
      const left = (spell: string, spellId: string) => [{ ...says(b), spell, spellId }];
      const demote = [marked(two, ["A"])];
      expect(fields([two], demote, left("B", "#B"))).toEqual([]);
      // …both of them, also where one did not move
      expect(fields([two], demote, left("A", "#A"))).toEqual([".spell", ".spellId"]);
      expect(fields([two], demote, left("B", "#A"))).toEqual([".spellId"]);
      expect(fields([two], demote, left("C", "#B"))).toEqual([".spell"]);
      expect(fields([two], demote, left("B", "#C"))).toEqual([".spellId"]);
    });
    it("留下的是证实了的那个编号、印的却是撤掉的名字:报", () => {
      const fury = held("Blood Fury", false);
      const pair = lock(`${PI} (yours)、Blood Fury (yours)`, [mine, fury]);
      const demote = [marked(pair, ["Blood Fury"])];
      expect(fields([pair], demote, [lock(`${PI} (yours)`, [mine])])).toEqual([]);
      const renamed = lock("Blood Fury (yours)", [{ ...mine, name: "Blood Fury" }]);
      expect(fields([pair], demote, [renamed])).toEqual([".accused", "readyCds"]);
    });
    it("没有身份的卡也核头一个按钮:名字换了,编号不许还是旧的", () => {
      const plain = card({ spell: "A", spellId: "1" });
      const left = (spell: string, spellId: string) => [
        card({ spell, spellId, facts: { t: "20", readyCds: "B" } }),
      ];
      const demote = [marked(plain, ["A"])];
      expect(fields([plain], demote, left("B", "2"))).toEqual([]);
      expect(fields([plain], demote, left("B", "1"))).toEqual([".spellId"]);
      expect(fields([plain], demote, left("A", "1"))).toEqual([".spell", ".spellId"]);
    });
    it("factParts 里别的键变了、或按钮那一键和印的不一样:报", () => {
      const names = (...items: string[]) => ({ kind: "names", params: { items } }) as const;
      const two = { ...says(held("A", true), B), factParts: { readyCds: names("A", "B") } };
      const left = (factParts: object) =>
        [{ ...says(held("A", true)), factParts }] as CandidateEvent[];
      const demote = [marked(two, ["B"])];
      expect(fields([two], demote, left({ readyCds: names("A") }))).toEqual([]);
      expect(fields([two], demote, left({ readyCds: names("B") }))).toEqual([".factParts"]);
      expect(
        fields([two], demote, left({ readyCds: names("A"), rangeEvidence: names("x") })),
      ).toEqual([".factParts"]);
    });
  });
  it("名字带后缀的一列里撤掉一个:降级点得出名,撤掉的正是它", () => {
    const yours = (...names: string[]) =>
      card({
        type: "missed-sync-window",
        facts: { t: "20", readyCds: names.map((n) => `${n} (yours)`).join("、") },
        accused: names.map((n) => held(n, n !== "Blood Fury")),
      });
    const both = yours("Power Infusion", "Blood Fury");
    const kept = yours("Power Infusion");
    const under = (unknown: "demote" | "drop") => {
      const back = setActionStack("A", { unknown });
      try {
        return applyUnknownPolicy([both]);
      } finally {
        back();
      }
    };
    expect(under("demote")).toEqual([marked(both, ["Blood Fury"])]);
    expect(under("drop")).toEqual([kept]);
    expect(fields([both], under("demote"), under("drop"))).toEqual([]);
  });
});

const paladin = {
  spec: CombatUnitSpec.Paladin_Holy,
  class: CombatUnitClass.Paladin,
  info: { teamId: "0", talents: [{ id1: 81616, id2: 102604, count: 1 }] },
};
const priest = {
  spec: CombatUnitSpec.Priest_Shadow,
  class: CombatUnitClass.Priest,
  info: { teamId: "0", talents: [{ id1: 82665, id2: 103808, count: 1 }] },
};
const INFUSION = "10060";
const BLOOD_FURY = "20572";

describe("B 段复现:撤卡只减不增", () => {
  it("B2 敌方打断好没好未知:起读时的打断者一个不少,「站远些就断不到」靠的那几项都不变", () => {
    const mage = {
      spec: CombatUnitSpec.Mage_Frost,
      class: CombatUnitClass.Mage,
    };
    const combat = round(paladin);
    const foe = Object.assign(combat.units[FOE]!, mage);
    const kickers = () =>
      kickersAtCastStart({
        enemies: [foe],
        castStartMs: START + 20_000,
        kickMs: START + 20_500,
        roundUnits: Object.values(combat.units),
        roundCombat: combat,
        hostileToEnemies: new Set([HERO, MATE]),
      }).kickers.map(({ kicker, late, range, floor, pos }) =>
        card({
          id: kicker.id,
          type: "kick-eaten",
          facts: { late: `${late}`, range: `${range}`, floor: `${floor}`, pos: `${pos}` },
        }),
      );
    const { off, drop } = menus(() => true, kickers);
    expect(off).toHaveLength(1);
    expect(drop).toEqual(off);
  });

  it("B3 共用冷却:被拒的那一下跟着未知的按钮一起没了", () => {
    const combat = round(paladin);
    const cds = () =>
      ["1022", "204018"].map((id) => ({
        ...entryOf(combat, id),
        tag: "Defensive" as const,
      }));
    const { off, drop } = menus(
      (id) => id === "204018",
      () =>
        cdWasteEvents(cds(), combat.units[HERO]!, null, {
          rawStreams: {
            available: true,
            manaSamples: [],
            castFailed: [
              {
                tSeconds: 24.7,
                unitGuid: HERO,
                spellId: 204018,
                spellName: "Blessing of Spellwarding",
                reason: "Can't do that while stunned",
              },
            ],
          },
          untilS: 60,
        }),
    );
    expect(off[0]!.facts.attempted).toBeDefined();
    expect(strengthened(off, drop)).toEqual([]);
  });

  const sync = (
    combat: AtomicArenaCombat,
    ids: string[],
    locks: [number, number, string][],
    refused?: { id: string; tS: number },
  ) => {
    const owner = combat.units[HERO]!;
    return missedSyncWindowEvents(
      locks.map(([fromSeconds, toSeconds, spellName]) => ({
        fromSeconds,
        toSeconds,
        spellName,
        spellId: spellName,
        healerName: "H1",
      })),
      ids.map((id) => ({
        ...entryOf(combat, id),
        owner,
        ownerEnemyIds: new Set([FOE]),
        matchStartMs: combat.startTime,
        roundUnits: Object.values(combat.units),
      })) as never,
      {
        enemyMinHpPctAt: () => 50,
        enemyDeathS: [],
        ownerId: HERO,
        ownerName: owner.name,
        ownerRefusedAt: (wanted: readonly string[], from: number, to: number) =>
          refused &&
          wanted.includes(refused.id) &&
          refused.tS >= from &&
          refused.tS <= to
            ? [{ spellName: refused.id, tS: refused.tS, why: "not ready yet" }]
            : [],
        ref: {
          cellKey: "3v3",
          nEntered: 174,
          killEnteredPct: 18,
          nUnentered: 174,
          killUnenteredPct: 8,
        },
      } as never,
    );
  };

  it("B4 第一个起点未知:改从第二个起点算,凭空多一张", () => {
    const stun = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "118", START + s * 1000, FOE, HERO, "DEBUFF");
    const combat = round({
      ...priest,
      auraEvents: [
        stun(LogEvent.SPELL_AURA_APPLIED, 40),
        stun(LogEvent.SPELL_AURA_REMOVED, 44),
      ],
    });
    combat.units[FOE]!.reaction = CombatUnitReaction.Hostile;
    const { off, drop } = menus(
      (_id, ms) => ms < START + 43_000,
      () =>
        sync(combat, [INFUSION], [
          [40, 44, "Fear"],
          [44, 46, "Blind"],
        ]),
    );
    expect(off).toHaveLength(0);
    expect(strengthened(off, drop)).toEqual([]);
  });

  it("B5 未知的那个按钮带走了锁内被拒的尝试", () => {
    const combat = round(priest);
    const { off, drop } = menus(
      (id) => id === BLOOD_FURY,
      () =>
        sync(combat, [INFUSION, BLOOD_FURY], [[40, 44, "Fear"]], {
          id: BLOOD_FURY,
          tS: 41,
        }),
    );
    expect(off[0]!.facts.refusedInLock).toBeDefined();
    expect(drop).toHaveLength(1);
    expect(strengthened(off, drop)).toEqual([]);
  });
});
