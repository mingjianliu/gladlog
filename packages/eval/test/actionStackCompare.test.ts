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
  rogue,
  round,
  START,
  VIAL,
} from "../../analysis/test/support/stackRounds";
import {
  armProblems,
  type CapturePlan,
  type CompletionRecord,
  familiesOf,
  gateExit,
  inventoryProblems,
  type InventoryRow,
  planId,
  runsFor,
  switchTo,
} from "../src/actionStack/captureInventory";
import {
  type CapturedMenu,
  compareMenus,
  comparePolicies,
  contextsMissing,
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
  it("菜单成功、上下文没有:这一对算没比全,采集失败的另算", () => {
    const at = (context?: string) => [{ key: "k", menu: [], ...(context && { context }) }];
    expect(contextsMissing(compareMenus(at("a"), at("b")))).toBe(0);
    expect(contextsMissing(compareMenus(at("a"), at()))).toBe(1);
    expect(contextsMissing(compareMenus(at("a"), [{ key: "k", failed: "x" }]))).toBe(0);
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
  const who = () => ({ ownerId: "me", nameOf: () => undefined });
  const at = (key: string, ...menu: CandidateEvent[]): CapturedMenu => ({ key, menu });
  it("照旧那份半路停了:缺的视角算缺,不是零违反", () => {
    const full = [at("p1"), at("p2", card())];
    const got = comparePolicies(full, {
      accuse: [at("p1")],
      demote: full,
      drop: [at("p1"), at("p2")],
    }, who);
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
    expect(comparePolicies(full, { accuse: full, drop: full }, who)).toMatchObject({
      incomplete: { "demote|not captured": 1 },
      valid: false,
    });
    const failed = [{ key: "p1", menu: [card()], failed: "context: x" }];
    expect(
      comparePolicies(full, { accuse: full, demote: failed, drop: full }, who),
    ).toMatchObject({ incomplete: { "demote|failed": 1 }, valid: false });
    const none = [at("p1")];
    expect(
      comparePolicies(none, { accuse: none, demote: none, drop: none }, who).valid,
    ).toBe(false);
    expect(
      comparePolicies(full, { accuse: full, demote: full, drop: full }, who),
    ).toMatchObject({
      compared: 1,
      violations: [],
      unjudged: { "cd-hoarded": 1 },
      valid: true,
    });
  });
});

describe("采集对着计划核(阶段 1 第 2、3 轮)", () => {
  const plan: CapturePlan = {
    invocation: "now",
    manifest: "m",
    entries: ["0:a.txt", "1:b.txt"],
    arms: ["D"],
  };
  const whole = (name: string, invocation = "now", arms = plan.arms): InventoryRow[] => {
    const config = new Map(runsFor(arms)).get(name)!;
    const { switches, back } = switchTo(config);
    back();
    return [
      { row: "run", invocation, manifest: "m", truth: config.truth, switches },
      ...plan.entries.flatMap((file): InventoryRow[] => [
        { row: "file", file, rounds: 2 },
        ...[0, 1].flatMap((round): InventoryRow[] =>
          name.startsWith("truth")
            ? [{ row: "truth", file, round }]
            : [
                { row: "menu", file, round },
                { row: "menu", file, round },
                { row: "round", file, round },
              ],
        ),
      ]),
      { row: "end", entries: 2 },
    ];
  };
  const set = (over: Record<string, InventoryRow[] | undefined> = {}) => {
    const all = new Map(runsFor(plan.arms).map(([n]) => [n, whole(n)]));
    for (const [n, rows] of Object.entries(over))
      if (rows) all.set(n, rows);
      else all.delete(n);
    return all;
  };
  const without = (name: string, drop: (r: InventoryRow) => boolean) =>
    whole(name).filter((r) => !drop(r));
  const done = (over: Partial<CompletionRecord> = {}): CompletionRecord => ({
    invocation: "now",
    plan: planId(plan),
    exits: Object.fromEntries(runsFor(plan.arms).map(([n]) => [n, 0])),
    ...over,
  });
  const problems = (
    over: Record<string, InventoryRow[] | undefined> = {},
    record: CompletionRecord | undefined = done(),
  ) => inventoryProblems(plan, set(over), record);
  it("齐了:没有问题", () => {
    expect(problems()).toEqual([]);
  });
  it("拿上一次调用的、拿别的处理的顶替一份:报", () => {
    expect(problems({ "D-drop": whole("D-drop", "before") })).toEqual([
      "D-drop:是另一次调用采的",
    ]);
    for (const other of ["D-accuse", "D-drop-foe", "off"])
      expect(problems({ "D-drop": whole(other) }), other).toEqual([
        "D-drop:实际的臂、处理或开场配置和文件名不符",
      ]);
    // the truth is read under D's own switches: only its kind tells it apart
    const asMenus = whole("D-accuse").map((r) =>
      r.row === "run" ? { ...r, truth: true } : r,
    );
    expect(problems({ "D-accuse": asMenus })).toHaveLength(1);
    expect(problems({ off: whole("off").slice(1) })).toEqual([
      "off:没写自己是哪一次调用、什么配置",
    ]);
    const elsewhere = whole("off").map((r) =>
      r.row === "run" ? { ...r, manifest: "other" } : r,
    );
    expect(problems({ off: elsewhere })).toEqual(["off:采的是另一份清单"]);
  });
  it("没跑完、别次的完成记录、有一份非零退出:报", () => {
    expect(inventoryProblems(plan, set(), undefined)).toEqual([
      "没有完成记录:这次调用没跑完",
    ]);
    expect(problems({}, done({ invocation: "before" }))).toEqual([
      "完成记录是另一次调用的",
    ]);
    // the reviewer's: one log fewer in the plan, the rest left as it was
    const shorter = { ...plan, entries: plan.entries.slice(0, 1) };
    expect(inventoryProblems(shorter, set(), done())).toContain("计划在采完以后改过");
    const exits = { ...done().exits, "D-drop": 1, truth: null };
    expect(problems({}, done({ exits }))).toEqual([
      "truth:退出码 没有记录",
      "D-drop:退出码 1",
    ]);
  });
  it("臂:小写、重复、不认识的、一个没有,都不往下比", () => {
    for (const arms of [["d"], ["D", "D"], ["D", "toString"], []])
      expect(
        inventoryProblems({ ...plan, arms }, set(), done()),
        arms.join(),
      ).toHaveLength(1);
    expect(armProblems(["A", "B", "C", "D"])).toEqual([]);
  });
  it("计划的每个臂都有一组三种处理,全开那臂两组", () => {
    expect(familiesOf(["A", "D"]).map((f) => f.name)).toEqual([
      "A-*",
      "D-*",
      "D-*-foe",
    ]);
  });
  it("退出码:无效 > 违反 > 身份没评完 > 过", () => {
    const exit = (invalid: number, violations: number, unjudged: number) =>
      gateExit({ invalid, violations, unjudged });
    expect([exit(1, 1, 1), exit(0, 1, 1), exit(0, 0, 1), exit(0, 0, 0)]).toEqual([
      1, 2, 3, 0,
    ]);
  });
  it("真值只有第一份日志、收尾行自己对得上:报", () => {
    const short = [
      ...without("truth", (r) => r.file === "1:b.txt" || r.row === "end"),
      { row: "end", entries: 1 },
    ];
    expect(problems({ truth: short }).length).toBeGreaterThan(0);
  });
  it.each([
    ["truth", "truth"],
    ["D-drop", "round"],
    ["off", "menu"],
  ])("%s 少一条 %s 行、文件行都在:报", (name, kind) => {
    const rows = without(
      name,
      (r) => r.row === kind && r.file === "1:b.txt" && r.round === 1,
    );
    expect(problems({ [name]: rows })).toEqual([
      `${name}:1 个回合没有 ${kind} 行(1:b.txt#r1)`,
    ]);
  });
  it("少一族、多一族、没有计划:报", () => {
    expect(problems({ "truth-foe": undefined })).toEqual([
      "truth-foe:没有采集文件",
    ]);
    expect(problems({ "A-drop": whole("A-drop", "now", ["A"]) })).toEqual([
      "A-drop:不在计划里",
    ]);
    expect(inventoryProblems(undefined, set(), done())).toHaveLength(1);
  });
  it("一份日志的回合都在、它自己那一行没了:报", () => {
    const rows = without("off", (r) => r.row === "file" && r.file === "1:b.txt");
    expect(problems({ off: rows })).toEqual([
      "off:1 份日志没有或重复(1:b.txt)",
    ]);
  });
  it("采的是另一份清单:报", () => {
    const other = whole("off").map((r) =>
      r.file === "1:b.txt" ? { ...r, file: "1:c.txt" } : r,
    );
    expect(problems({ off: other }).length).toBeGreaterThan(0);
  });
});

describe("三层归属(A8)", () => {
  const layer = (id: string) => ({ me: "本人", mate: "队友", foe: "对手" })[id]!;
  const held = (...ids: string[]) =>
    ids.map((holderId) => ({ holderId, spellId: "1", name: "x", atS: 0, proven: true }));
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

  it("被拒按键按那一刻读,有没有行号都不吃显示宽限", () => {
    restore = setActionStack("D");
    const press = makeSpellCastEvent(VIAL, START + 5000, HERO, HERO, HERO, HERO);
    press.logLine.lineIndex = 20;
    const combat = round({ ...rogue, spellCastEvents: [press] });
    // Crimson Vial, 30 s: back at 35
    const said = (tSeconds: number, lineIndex?: number) =>
      Object.keys(
        only(
          truth(combat, {
            ...stackRoundOfUnit(combat.units[HERO]!)!.streams!,
            castFailed: [
              {
                tSeconds,
                unitGuid: HERO,
                spellId: Number(VIAL),
                spellName: "x",
                reason: "Not yet recovered",
                rawLineNumber: 90,
                ...(lineIndex !== undefined && { lineIndex }),
              },
            ],
          }),
          "refused|",
        ),
      ).map((k) => k.split("|").at(-1)!.split("→")[0]);
    expect([said(34.75, 90), said(34.75)]).toEqual([["down"], ["down"]]);
    expect([said(35.1, 90), said(35.1)]).toEqual([["ready"], ["ready"]]);
  });

  it("按键照旧台账的读者读:显示宽限之内算好了,之外没好", () => {
    restore = setActionStack("D");
    const ledgerSaid = (tSeconds: number) => {
      const presses = [5, tSeconds].map((t, i) => {
        const c = makeSpellCastEvent(VIAL, START + t * 1000, HERO, HERO, HERO, HERO);
        c.logLine.lineIndex = 20 + i;
        return c;
      });
      const out = { ready: 0, down: 0 };
      const tally = only(truth(round({ ...rogue, spellCastEvents: presses })), "press|cooldown|");
      for (const [k, n] of Object.entries(tally))
        out[k.split("|").at(-1)!.split("→")[0] as "ready" | "down"] += n;
      return out;
    };
    expect(ledgerSaid(34.75)).toEqual({ ready: 2, down: 0 });
    expect(ledgerSaid(34.25)).toEqual({ ready: 1, down: 1 });
  });
});
