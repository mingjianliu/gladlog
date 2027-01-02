/**
 * The ruler of what a reader is told where the action stack does not know
 * (`support/threeWorlds.ts`), held to account: whatever a review got past the
 * rulers before it is put back here, one at a time, and must be reported.
 */
import { buildFindingsPrompt, type CandidateEvent } from "@gladlog/analysis";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { PEEL_SECTION_HEADER } from "@gladlog/analysis/src/context/peelOptions";
import {
  registerStackProvider,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { readWholeLists } from "@gladlog/analysis/src/utils/wholeLists";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

import { productSurface, storedRounds, type Surface } from "./support/productSurface";
import type { Norm } from "./support/readerStatements";
import {
  answeredOnce,
  inWorld,
  notInFull,
  staleAfterSwitch,
  uncutAgrees,
  whereUnknown,
  type World,
  worldViolations,
} from "./support/threeWorlds";
import { AFTER_1215, writtenRound } from "./support/writtenRounds";

const PALADIN = "Player-1-0000000A";
const PROMPT = `coach.prompt.${PALADIN}`;
const rawText = writtenRound(AFTER_1215);
const { source } = storedRounds(rawText)[0]!;
const real = stackProvider();
const forced = (world: World) => {
  const back = setActionStack("D", { unknown: world === "unknown" ? "drop" : "accuse" });
  registerStackProvider(inWorld(real, world, (q) => q === "cooldown"));
  return () => {
    registerStackProvider(real);
    back();
  };
};
let n = 0;
const read = async (world: World | "off") => {
  const undo = [world === "off" ? setActionStack("off") : forced(world), readWholeLists()];
  try {
    return await productSurface(
      { ...structuredClone(source), id: `${source.id}~${n++}` },
      { rawText, menus: true, want: (e) => !/^(inspector|actionReview|cold)/.test(e) },
    );
  } finally {
    for (const back of undo.reverse()) back();
  }
};
let off: Surface, ready: Surface, down: Surface;
/** what both worlds say of the round, as near as a surface has it: the one of
 * the world `with` in which the statement put back is not there */
beforeAll(async () => {
  [off, ready, down] = [await read("off"), await read("ready"), await read("down")];
}, 60_000);

const line = (v: { what: string; about: string; says: string }) => `${v.what} | ${v.about} | ${v.says}`;
/** what is reported with the mutation in and is not without it */
const reported = (was: Surface, mutated: Surface, worlds = { ready, down }) => {
  const all = (s: Surface) => worldViolations(worlds.ready, worlds.down, s).violations.map(line);
  const before = new Set(all(was));
  return all(mutated).filter((v) => !before.has(v));
};
const text = (s: Surface, edit: (prompt: string) => string): Surface => ({
  ...s,
  [PROMPT]: edit(String(s[PROMPT])),
});

describe("放回去就要报:真实读出来的整页", () => {
  it("三遍都一样的,什么也不报", () => {
    expect(worldViolations(down, down, down).violations).toEqual([]);
    expect(worldViolations(ready, down, ready).violations.length).toBeGreaterThan(0);
  });
  it("切法:切开报的每一句,都出自一行不切也报的", () => {
    const got = uncutAgrees(ready, down, off);
    expect(got.cut).toBeGreaterThan(0);
    expect(got.hidden).toEqual([]);
  });
  it("一段只在一个世界里有,它后面不相干的行不算变", () => {
    const at = (section: string): Surface => ({ [PROMPT]: `MATCH FACTS\n  a\n\n${section}NOTE: the same\n<tag>\nthe same` });
    const [one, other] = [at("KILL WINDOWS\n  one\n\n"), at("")];
    expect(worldViolations(one, other, one).violations.map((v) => v.says)).toEqual(["KILL WINDOWS", "one"]);
    expect(worldViolations(one, other, other).violations).toEqual([]);
  });
  it("失误页:把撤掉的那一行原样放回", () => {
    const rows = (s: Surface) => s["mistakes.en"] as { type: string; tS: number }[];
    const back = rows(off).find((m) => m.type === "cd-hoarded" && m.tS === 58)!;
    expect(rows(down)).not.toContainEqual(back);
    const got = reported(down, { ...down, "mistakes.en": [back, ...rows(down)] });
    expect(got.join("\n")).toContain("cd-hoarded");
  });
  it("失误页:不放回、也不撤——两个世界都有的那一行少了", () => {
    const rows = down["mistakes.en"] as { type: string }[];
    const kept = rows.filter((m) => m.type !== "position-mistake");
    expect(kept).not.toHaveLength(rows.length);
    expect(reported(down, { ...down, "mistakes.en": kept }).join("\n")).toMatch(/^missing .*position-mistake/m);
  });
  it("整份提示词:放回关栈的那一份", () => {
    const got = reported(down, { ...down, [PROMPT]: off[PROMPT] });
    expect(got.join("\n")).toContain("card cd-hoarded t=58s");
    expect(got.join("\n")).toContain("readyCds ∋ Divine Shield");
  });
  it("窗口包:空的那一份里塞一条「好了」", () => {
    const [key, pack] = Object.entries(down).find(([k, v]) => k.startsWith("coach.window.") && v)! as [
      string,
      { pack: { facts: object } },
    ];
    const told = { ...pack, pack: { ...pack.pack, facts: { ...pack.pack.facts, readyCds: "Divine Shield" } } };
    expect(reported(down, { ...down, [key]: told }).join("\n")).toContain("readyCds: Divine Shield");
    const empty = Object.keys(down).find((k) => k.startsWith("coach.window.") && !down[k])!;
    expect(reported(down, { ...down, [empty]: { facts: { readyCds: "Divine Shield" } } }).join("\n")).toContain(
      "readyCds: Divine Shield",
    );
  });
  it("[RES] 可用列表:2:50 的牺牲祝福", () => {
    const row = /\n2:50 [^\n]*\n(?:(?! {6}\[RES\])[^\n]*\n)* {6}\[RES\] rdy:[^\n]*Blessing of Sacrifice[^\n]*/.exec(
      String(ready[PROMPT]),
    )?.[0];
    expect(row).toBeDefined();
    const res = row!.split("\n").at(-1)!;
    // (the row as the other world has it, with the button back on it)
    const got = reported(ready, text(ready, (p) => p), { ready, down });
    expect(got).toEqual([]);
    expect(
      worldViolations(ready, down, ready).violations.some(
        (v) => v.what === "not in down" && v.about.startsWith("[RES]") && v.says === "ready Blessing of Sacrifice",
      ),
    ).toBe(true);
    expect(res).toContain("Blessing of Sacrifice");
  });
  it("[RES] 冷却列表:一个按钮的剩余秒数", () => {
    const got = reported(
      down,
      text(down, (p) => p.replace(/( {6}\[RES\] rdy:[^\n]*? {2}cd:)/, "$1Aura Mastery(115s),")),
    );
    expect(got.join("\n")).toMatch(/\[RES\] .* on cooldown Aura Mastery\(115s\)/);
  });
  it("击杀窗口:只在一个世界里成立的那一行", () => {
    const span = / {2}\[KILL WINDOW\][^\n]*target defenseless[^\n]*\n/.exec(String(down[PROMPT]))![0];
    const got = reported(ready, text(ready, (p) => p.replace("Event menu", `${span}Event menu`)));
    expect(got.join("\n")).toContain("target defenseless");
  });
});

describe("复审 f8d8f1129 找到的四个缺口", () => {
  const page = (...lines: string[]): Surface => ({ [PROMPT]: ["MATCH FACTS", "  a", "", ...lines].join("\n") });
  const what = (r: Surface, d: Surface, u: Surface) =>
    worldViolations(r, d, u).violations.map((v) => `${v.what} ${v.says}`);

  it("限定词跟着它说的那一项:两项对调要报", () => {
    const [a, b] = [page("  A (ready) | B (spent)"), page("  A (spent) | B (ready)")];
    expect(what(a, a, a)).toEqual([]);
    expect(what(a, a, b)).toEqual(
      expect.arrayContaining(["in neither (spent) of A", "in neither (ready) of B"]),
    );
    expect(what(page("  has: A (ready), B (spent)"), page("  has: A (ready), B (spent)"), page("  has: A (spent), B (ready)"))).not.toEqual([]);
  });
  it("[RES] 增量行里离开的是谁:-Foo 换成 -Bar 要报;印成全量行不算漏", () => {
    const row = (rdy: string) => page("1:00  [YOU] [CD] x", `      [RES] rdy:${rdy}  cd:—`);
    const foo = row("Δ -Foo");
    expect(what(foo, foo, foo)).toEqual([]);
    expect(what(foo, foo, row("Δ -Bar"))).toEqual(
      expect.arrayContaining(["in neither left Bar", "missing left Foo"]),
    );
    expect(what(foo, foo, row("—"))).toEqual([]);
  });
  it("最后一项没了、表头还留着:要报", () => {
    const option = "  0:31 Kidney Shot on X";
    const [full, bare] = [page(PEEL_SECTION_HEADER, option, ""), page(PEEL_SECTION_HEADER, "", "")];
    expect(what(full, page(""), page(""))).toEqual([]);
    expect(what(full, full, full)).toEqual([]);
    expect(what(full, page(""), bare).join()).toContain("PEEL OPTIONS");
  });
  it("两行同名:谁的结论配谁的数,对调要报;两边都一样就不报", () => {
    const rows = (...of: [string, number][]): Surface => ({
      bursts: { players: [{ name: "A", presses: of.map(([verdict, damage]) => ({ tS: 41, verdict, damage })) }] },
    });
    const world = rows(["good", 1], ["bad", 2]);
    expect(what(world, world, world)).toEqual([]);
    expect(what(world, world, rows(["bad", 2], ["good", 1]))).toEqual([]);
    expect(what(world, world, rows(["good", 2], ["bad", 1]))).toContain("in neither verdict: good beside damage: 2");
  });
  it("两行同名、目标在里层:谁的目标配谁的血量,对调要报", () => {
    const rows = (...of: [string, string, number][]): Surface => ({
      bursts: {
        targetSelection: of.map(([name, verdict, hpPct]) => ({
          fromSeconds: 41,
          toSeconds: 49,
          focusedTarget: { name, verdict, hpPct },
        })),
      },
    });
    const world = rows(["A", "gated", 20], ["B", "prime", 90]);
    expect(what(world, world, world)).toEqual([]);
    const got = what(world, world, rows(["A", "gated", 90], ["B", "prime", 20]));
    expect(got.join()).toContain("focusedTarget.name: A beside focusedTarget.hpPct: 90");
  });
  it("按键行括号里逐项算:只少了转好时刻不报,换了时刻要报", () => {
    const line = (inside: string): Surface => ({ "coach.prompt.P": `0:10  [PRESS]   4(RShaman): Ancestral Swiftness (${inside})` });
    const [ready, down] = [line("30s cd, ready again"), line("30s cd, back 0:40")];
    expect(what(ready, down, line("30s cd"))).toEqual([]);
    expect(what(ready, down, line("30s cd, back 0:41"))).not.toEqual([]);
    expect(what(ready, down, line("45s cd"))).not.toEqual([]);
  });
  it("击杀窗口的名单逐项比:少一个不报、多一个要报;判定单独算", () => {
    const line = (list: string, verdict: string): Surface => ({
      "coach.prompt.P": `KILL WINDOWS\n  [VULNERABLE] 0:57–1:16 on Holy Priest (P): no major defensives${verdict} (team damage 19k total); team offensive CDs ready at 0:57: ${list}.`,
    });
    const [ready, down] = [line("A、B", ", never punished"), line("A", ", not punished — not accountable (x)")];
    expect(what(ready, down, line("A", ""))).toEqual([]);
    expect(what(ready, down, line("A、B", ""))).not.toEqual([]);
    expect(what(ready, down, line("A", ", never punished"))).not.toEqual([]);
  });
  it("换视角:同一份证据、换了录制者,公共冷却各问各的", () => {
    let n = 0;
    const once = answeredOnce({ ...real, gcd: () => ({ state: "ready", code: String(++n) }) });
    const as = (playerId: string) => ({ content: ["s"], rows: 1, no: 1, streams: undefined, combat: { startTime: 0, endTime: 1, playerId } }) as never;
    const ask = (who: string) => once.gcd(as(who), "u", "1", 5)?.code;
    expect([ask("a"), ask("a"), ask("b"), ask("a")]).toEqual(["1", "1", "2", "1"]);
  });
  it("结论不同、起止相同的一行:两边都说的内容不许跟着没", () => {
    const rows = (...of: object[]): Surface => ({ bursts: { players: [{ name: "A", presses: of }] } });
    const press = (verdict: string) => ({ tS: 41, verdict, damage: 10 });
    const got = what(rows(press("good")), rows(press("bad")), rows());
    expect(got).toContain("missing damage: 10");
    expect(got.join()).not.toContain("verdict");
  });
});

describe("放回去就要报:手写的菜单", () => {
  const card = (type: string, t: number, facts: Record<string, string>, more: Partial<CandidateEvent> = {}): CandidateEvent => ({
    id: `${type}:A:${more.spellId ?? ""}:${t}`,
    type,
    t,
    unitNames: ["A"],
    // (the cd-waste row has no t of its own)
    facts: { ...(type !== "cd-waste" && { t: String(t) }), ...facts },
    ...more,
  });
  const page = (...candidates: CandidateEvent[]): Surface => ({
    [`coach.input.${PALADIN}`]: { candidates, richContext: "", spec: "Holy Paladin" },
    [PROMPT]: buildFindingsPrompt(candidates, "", "Holy Paladin"),
  });
  const said = (r: CandidateEvent[], d: CandidateEvent[], u: CandidateEvent[]) =>
    worldViolations(page(...r), page(...d), page(...u)).violations.map(line).join("\n");

  it("本人的卡在另一边,意思却相反", () => {
    const team = card("kick-priority-team", 70, { teammates: "B (Kick)", ownerWhy: "unknown" });
    const own = card("kick-priority-missed", 70, { othersFeasible: "none" });
    expect(said([own], [team], [team])).toContain("teammates ∋ B (Kick)");
  });
  it("换了编号的同一句话,多带一条点名的危机说明", () => {
    const note = (list: string) => ({
      decisionNotes: [`Crisis on A at 58s (38% HP): response recorded. Cooldown list: ${list}. This does not prove usability.`],
    });
    const waste = (spellId: string, list: string) =>
      card("cd-waste", 0, { spell: "Blessing of Protection" }, { spellId, ...note(list) });
    expect(said([waste("1", "Lay on Hands")], [waste("2", "Lay on Hands")], [waste("2", "Lay on Hands")])).toBe("");
    expect(
      said([waste("1", "Lay on Hands")], [waste("2", "Lay on Hands")], [waste("2", "Lay on Hands, Divine Shield")]),
    ).toContain("Divine Shield");
  });
  it("并进别的卡的那一次,多说了一个时刻", () => {
    const lock = (t: number, also?: string) =>
      card("missed-sync-window", t, { healer: "H", readyCds: "Combustion", ...(also && { alsoHeldAt: also }) });
    // the same two locks, as one card and as two
    expect(notInFull(page(lock(58, "1:07")), page(lock(58), lock(67)))).toEqual([]);
    expect(notInFull(page(lock(58, "1:07, 1:32")), page(lock(58), lock(67))).map(line).join()).toContain(
      "the lock on H at 1:32 | held Combustion",
    );
    expect(said([lock(67)], [lock(67)], [lock(67, "1:32")])).toContain("the lock on H at 1:32 | held Combustion");
  });
  it("名额被两张不相干的卡占满", () => {
    const held = (t: number, readyCds: string) => card("cd-hoarded", t, { readyCds });
    const others = [held(22, "Blessing of Protection"), held(45, "Blessing of Protection")];
    expect(said(others, [held(67, "Divine Shield")], [held(67, "Divine Shield")])).toContain("card cd-hoarded t=67s");
  });
  it("「在冷却时被拒的按键」跟着未知走", () => {
    const crisis = (more: Record<string, string>) => card("cd-hoarded", 63, { readyCds: "Ice Block", ...more });
    const [bare, tried] = [crisis({}), crisis({ otherAttempts: "Ice Barrier ×2" })];
    expect(said([bare], [tried], [bare])).toBe("");
    expect(said([bare], [tried], [tried])).toContain("otherAttempts ∋ Ice Barrier ×2");
  });
  it("只剩标题的一行可以跟着它下面的最后一行走;底下还有两边都说的,就不许", () => {
    const rows = (...of: [number, number][]): Surface => ({
      bursts: { players: of.length ? [{ name: "A", classId: 2, targeting: of.map(([from, to]) => ({ windowFromSeconds: from, windowToSeconds: to, onTargetPct: 3 })) }] : [] },
    });
    const missing = (r: Surface, d: Surface, u: Surface) => worldViolations(r, d, u).violations.map((v) => v.what);
    expect(missing(rows([41, 50]), rows([41, 74]), rows())).toEqual([]);
    expect(missing(rows([41, 50], [80, 90]), rows([41, 74], [80, 90]), rows()).length).toBeGreaterThan(0);
    expect(missing(rows([41, 50], [80, 90]), rows([41, 74], [80, 90]), rows([80, 90]))).toEqual([]);
    // the window told with an end neither world has
    expect(missing(rows([41, 50]), rows([41, 74]), rows([41, 60]))).toContain("in neither");
  });
  describe("一行讲的是哪个窗口,连起止一起认", () => {
    const window = (to: number, more: object = {}) => ({ windowFromSeconds: 41, windowToSeconds: to, ...more });
    const pageOf = (windows: object[], mistakes: object[] = []): Surface => ({
      bursts: { players: [{ name: "A", kicks: [{ tS: 3, result: "landed" }], targeting: windows }] },
      "mistakes.zh": mistakes,
    });
    const what = (r: Surface, d: Surface, u: Surface, leaveOn?: ReadonlySet<Norm>) =>
      worldViolations(r, d, u, leaveOn).violations.map((v) => `${v.what} ${v.says}`);
    it("起止在两个世界里一样,只是别的字段不明:整行消失算多撤", () => {
      const got = what(
        pageOf([window(50, { onTargetPct: 3, damage: 10 })]),
        pageOf([window(50, { onTargetPct: 3, damage: 20 })]),
        pageOf([]),
      );
      expect(got).toContain("missing onTargetPct: 3");
      expect(got.join()).not.toContain("damage");
    });
    it("起点相同、终点不同:整行撤;留着一行却不给终点,是两边都没说过的", () => {
      const [r, d] = [pageOf([window(50, { onTargetPct: 3 })]), pageOf([window(74, { onTargetPct: 3 })])];
      expect(what(r, d, pageOf([]))).toEqual([]);
      expect(what(r, d, pageOf([{ windowFromSeconds: 41, onTargetPct: 3 }]))).toContain("in neither onTargetPct: 3");
      expect(what(r, d, pageOf([window(60, { onTargetPct: 3 })]))).toContain("in neither windowToSeconds: 60");
      // the norm left on: the row is asked for again
      expect(what(r, d, pageOf([]), new Set<Norm>(["row-identity"]))).toContain("missing onTargetPct: 3");
    });
    it("窗口长短不明,窗口里那次漏驱散两边都成立:跟着没了要报(9af1eba3 r5)", () => {
      const purge = { type: "missed-purge-kill-window", tS: 79.056, unitName: "R", label: "击杀窗口内漏 purge" };
      const [r, d] = [pageOf([window(85)], [purge]), pageOf([window(99)], [purge])];
      expect(what(r, d, pageOf([], [purge]))).toEqual([]);
      expect(what(r, d, pageOf([]))).toContain("missing label: 击杀窗口内漏 purge");
    });
  });
  it("说明重复一遍、多一个字段、少一个字段,都报", () => {
    const a = card("cc-avoidable", 5, { avoidableWith: "Deep Breath" });
    expect(said([a], [a], [a, a])).toContain("in neither");
    expect(said([a], [a], [])).toContain("missing");
    expect(said([a], [a], [{ ...a, facts: { ...a.facts, cc: "Fear" } }])).toContain("cc ∋ Fear");
  });
});

it("不强制:只换栈真不知道的,知道的一概照答", () => {
  const answers = { a: "ready", b: "down", c: "unknown", d: "unknown" } as const;
  const stack = {
    ...real,
    cooldown: (_r: unknown, _u: string, id: string) => ({ state: answers[id as "a"], code: `why ${id}` }),
  } as typeof real;
  const seen: string[] = [];
  const say = (world: World) => {
    const p = whereUnknown(stack, world, (x) => (seen.push(`${x.spellId} ${x.code}`), x.spellId === "c"));
    return ["a", "b", "c", "d"].map((id) => p.cooldown({} as never, "u", id, 5, undefined)!);
  };
  expect(say("ready").map((x) => x.state)).toEqual(["ready", "down", "ready", "unknown"]);
  expect(say("down").map((x) => x.state)).toEqual(["ready", "down", "down", "unknown"]);
  expect(say("down")[2]!.readyMs).toBe(10_005);
  expect(say("unknown").map((x) => x.state)).toEqual(["ready", "down", "unknown", "unknown"]);
  expect(new Set(seen)).toEqual(new Set(["c why c", "d why d"]));
});

it("开着的页面和重新打开的页面,换了策略就要重算", async () => {
  expect(await staleAfterSwitch(source, rawText, undefined, () => forced("unknown"))).toEqual([]);
}, 60_000);

describe("手写的回合,栈对所有按钮都答不知道", () => {
  const ROUNDS = {
    "the shaman dies": rawText,
    "the paladin dies": writtenRound(AFTER_1215, "paladin"),
    "a Havoc": writtenRound(AFTER_1215, "shaman", "havoc"),
  };
  const violationsOf = async (raw: string, question: string) => {
    const { source: stored } = storedRounds(raw)[0]!;
    const in_ = async (world: World) => {
      const undo = [setActionStack("D", { unknown: "drop" }), readWholeLists()];
      registerStackProvider(inWorld(real, world, (q) => q === question));
      try {
        return await productSurface(
          { ...structuredClone(stored), id: `${stored.id}~${n++}` },
          { rawText: raw, menus: true, want: (e) => !/^(inspector|actionReview|cold)/.test(e) },
        );
      } finally {
        registerStackProvider(real);
        for (const back of undo.reverse()) back();
      }
    };
    return worldViolations(await in_("ready"), await in_("down"), await in_("unknown")).violations;
  };
  it.each(Object.entries(ROUNDS))("冷却:只说两个世界都说的,也不漏:%s", async (_, raw) => {
    // (a stored control's trinket column has a word for "not known")
    const untold = "computed.ccReceived.rows: uncertain";
    expect(
      (await violationsOf(raw, "cooldown")).filter((v) => v.says !== untold).map(line),
    ).toEqual([]);
  }, 60_000);
  it.each(Object.entries(ROUNDS))("控制:不多说一句:%s", async (_, raw) => {
    // (an option nobody can tell was free to press is left out whole, though
    // both worlds list it — each with its own word on that; and how many HP
    // samples fill a pack is of the room the rest of it leaves)
    const got = await violationsOf(raw, "control");
    expect(
      got
        .filter((v) => v.what !== "missing" && !/HP (?:轨迹|trajectory)$/.test(v.says))
        .map(line),
    ).toEqual([]);
  }, 60_000);
});

it("demote 没有给读者看的说法,产品和这把尺子都不许开它", () => {
  const src = new URL("../../", import.meta.url).pathname;
  const users = ["analysis/src", "desktop/src", "eval/src"].flatMap((dir) =>
    readdirSync(join(src, dir), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /unknown:\s*["']demote["']/.test(readFileSync(join(src, dir, f), "utf8")))
      .map((f) => `${dir}/${f}`),
  );
  expect(users).toEqual([]);
});
