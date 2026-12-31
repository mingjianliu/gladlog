/**
 * The comparison's own arithmetic on the reproductions of the round-2 review
 * (part A P1-5 … P2-12, part B P1-7) and of round 3's first one.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import type { RawStreams } from "@gladlog/analysis/src/utils/rawStreams";
import { stackRoundOfUnit } from "@gladlog/analysis/src/utils/stackReadiness";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
} from "../../analysis/test/ported/testHelpers";
import {
  CALL,
  FOE,
  HERO,
  MATE,
  PET,
  round,
  START,
} from "../../analysis/test/support/stackRounds";
import {
  type CapturedMenu,
  compareMenus,
  comparePolicies,
  layersOf,
  perspectiveKey,
  runsOf,
  steadyState,
} from "../src/actionStack/compareCaptures";
import { refusedQuestion, truthOf } from "../src/actionStack/logTruth";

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

describe("连接键(阶段 1 复审 5)", () => {
  it("短文件名、回合、角色名都相同的两份日志:键不同;同一个键出现两次就不比", () => {
    const [a, b] = ["0:WoWCombatLog-123026.txt", "1:WoWCombatLog-123126.txt"].map(
      (entry) => perspectiveKey(entry, 0, "Player-1"),
    );
    expect(a).not.toBe(b);
    const off = [
      { key: a!, menu: [card()] },
      { key: b!, menu: [] },
    ];
    expect(compareMenus(off, [off[0]!, { key: b!, menu: [card()] }]).changes).toMatchObject([
      { change: "same" },
      { change: "new", key: b },
    ]);
    expect(() => compareMenus([off[0]!, off[0]!], off)).toThrow(/captured twice/);
  });
});

describe("三种处理的完整性(阶段 1 复审 4)", () => {
  const at = (key: string, ...menu: CandidateEvent[]): CapturedMenu => ({ key, menu });
  it("照旧那份半路停了:缺的视角算缺,不是零违反", () => {
    const full = [at("p1"), at("p2", card())];
    const got = comparePolicies(full, {
      accuse: [at("p1")],
      demote: full,
      drop: [at("p1"), at("p2")],
    });
    expect(got).toMatchObject({
      expected: 2,
      compared: 1,
      allEmpty: 1,
      incomplete: { "accuse|not captured": 1 },
      valid: false,
    });
  });
  it("整份策略没有、某个视角失败、四份都空:都不算有效", () => {
    const full = [at("p1", card())];
    expect(comparePolicies(full, { accuse: full, drop: full })).toMatchObject({
      incomplete: { "demote|not captured": 1 },
      valid: false,
    });
    const failed = [{ key: "p1", menu: [card()], failed: "context: x" }];
    expect(
      comparePolicies(full, { accuse: full, demote: failed, drop: full }),
    ).toMatchObject({ incomplete: { "demote|failed": 1 }, valid: false });
    const none = [at("p1")];
    expect(
      comparePolicies(none, { accuse: none, demote: none, drop: none }).valid,
    ).toBe(false);
    expect(
      comparePolicies(full, { accuse: full, demote: full, drop: full }),
    ).toMatchObject({ compared: 1, violations: [], valid: true });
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

describe("真值里的旧台账真是旧台账(阶段 1 复审 1、2)", () => {
  let restore = () => {};
  beforeAll(() => ensureAnalysisData());
  afterEach(() => {
    restore();
    restore = () => {};
  });
  const truth = (combat: AtomicArenaCombat, streams?: RawStreams) =>
    truthOf(
      combat,
      streams ?? stackRoundOfUnit(combat.units[HERO]!)!.streams!,
      HERO,
    ).tally;
  const only = (tally: Record<string, number>, start: string) =>
    Object.fromEntries(Object.entries(tally).filter(([k]) => k.startsWith(start)));

  it("自律 5–35 s:旧台账不认目标锁定,这 30 秒 × 两个按钮是「就绪 → 没好」", () => {
    restore = setActionStack("D");
    const forbearance = (dest: string) => ({
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "25771", START + 5000, FOE, dest, "DEBUFF"),
      ],
    });
    const combat = round(
      {
        spec: CombatUnitSpec.Paladin_Holy,
        class: CombatUnitClass.Paladin,
        // Blessing of Protection picked; Divine Shield is the spec's own
        info: { teamId: "0", talents: [{ id1: 81616, id2: 102604, count: 1 }] },
        ...forbearance(HERO),
      },
      { mate: forbearance(MATE) },
    );
    const seconds = only(truth(combat), "seconds|本人");
    expect(seconds["seconds|本人|down→down"] ?? 0).toBe(0);
    expect(seconds["seconds|本人|ready→down"]).toBe(60);
    // every button once a second, whatever the two sides say
    const { "seconds|本人|buttons": buttons, "seconds|本人|sampled": sampled, ...cells } =
      seconds;
    expect(sampled).toBe(buttons! * 60);
    expect(Object.values(cells).reduce((a, b) => a + b, 0)).toBe(sampled);
  });

  // bdce91c4 r0 226.535: the pet's 53271 on line 26780, the owner's own
  // 272682 refused on the line after it
  it("被拒那一行之前、同一毫秒的成功:旧台账也看见了", () => {
    restore = setActionStack("D");
    const row = makeSpellCastEvent("53271", START + 16_535, HERO, HERO, PET, "Pet");
    row.logLine.lineIndex = 100;
    const combat = round({
      spec: CombatUnitSpec.Hunter_BeastMastery,
      class: CombatUnitClass.Hunter,
      info: { teamId: "0", talents: [{ id1: 102397, id2: 126461, count: 1 }] },
      petSpellCastEvents: [row],
    });
    const refusedAt = (lineIndex: number): RawStreams => ({
      ...stackRoundOfUnit(combat.units[HERO]!)!.streams!,
      castFailed: [
        {
          tSeconds: 16.535,
          unitGuid: HERO,
          spellId: Number(CALL),
          spellName: "x",
          reason: "Not yet recovered",
          lineIndex,
          rawLineNumber: lineIndex,
        } as never,
      ],
    });
    const said = (lineIndex: number) =>
      Object.keys(only(truth(combat, refusedAt(lineIndex)), "refused|")).map(
        (k) => k.split("|").at(-1)!.split("→")[0],
      );
    expect(said(101)).toEqual(["down"]);
    expect(said(99)).toEqual(["ready"]);
  });
});
