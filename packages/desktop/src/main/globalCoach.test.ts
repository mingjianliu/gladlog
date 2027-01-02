// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import {
  type CoachAsk,
  type CoachConversationView,
  type CoachLedger,
  type CoachMoment,
  type CoachProgress,
} from "../shared/globalCoach";
import { createGlobalCoach } from "./globalCoach";
import type { CoachDbClient } from "./globalCoachDbClient";
import type { openTalk } from "./globalCoachModel";
import { createCoachStore } from "./globalCoachStore";
import { readMatchRecord } from "./matchRecord";

const NOW = new Date(2027, 0, 2, 21, 0);
const at = (d: number, h = 20) => new Date(2027, 0, d, h, 0).getTime();
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "coach-"));
  mkdirSync(join(root, "matches"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const LEDGER: CoachLedger = {
  rounds: [
    { roundId: "m1", matchId: "m1", roundIndex: 0, roundsInMatch: 2, matchStartMs: at(1), spec: "Holy Priest" },
    { roundId: "m1b", matchId: "m1", roundIndex: 1, roundsInMatch: 2, matchStartMs: at(1), spec: "Holy Priest" },
    { roundId: "v3", matchId: "v3", roundIndex: 0, roundsInMatch: 1, matchStartMs: at(1), spec: "Holy Priest" },
  ],
  players: [{ name: "Trapper-Area52", spec: "Survival Hunter" }, { name: "Elsewhere-Area52", spec: "Fire Mage" }],
  me: ["Healbot"],
};

function setup(o: {
  replies?: (string | Error | (() => Promise<string>))[];
  matches?: { id: string; startTime: number }[];
  query?: (sql: string) => unknown;
  moments?: (sql: string) => { moments: CoachMoment[]; dropped: number };
  coverage?: object;
  settings?: object;
}) {
  const sent: string[] = [];
  const talks: Parameters<typeof openTalk>[0][] = [];
  const opened: { matchId: string; roundIndex?: number }[][] = [];
  const replies = [...(o.replies ?? [])];
  const progress: CoachProgress[] = [];
  let latest: CoachConversationView | null = null;
  let wake: (() => void) | null = null;
  const store = createCoachStore(join(root, "coach"));
  const settings = { aiBackend: "codex", language: "zh", anthropicApiKey: null, ...o.settings };
  const db = {
    open: async (i: { sources: never[] }) => {
      opened.push(i.sources);
      return {
        ledger: structuredClone(LEDGER),
        coverage: { matches: 1, rounds: 2, logMatches: 1, missing: 0, ...o.coverage },
        schema: "deaths(r)",
      };
    },
    query: async (sql: string) => {
      if (sql.includes("GROUP BY match_id"))
        return { columns: [], rows: [[1, "2027-01-01 20:00", "3v3", 2, "Holy Priest", "{p1}(Survival Hunter) "]], total: 1 };
      const v = o.query?.(sql) ?? { columns: ["n"], rows: [[15]], total: 1 };
      if (v instanceof Error) throw v;
      return v;
    },
    moments: async (sql: string) => {
      if (!o.moments) return { moments: [], dropped: 0 };
      return o.moments(sql);
    },
    stop: () => {},
  } as unknown as CoachDbClient;
  const coach = createGlobalCoach({
    getSettings: () => settings as never,
    matchesDir: join(root, "matches"),
    matches: () => o.matches ?? [{ id: "m1", startTime: at(1) }],
    dirOf: (id) => join(root, "matches", id),
    store,
    db,
    now: () => NOW,
    log: () => {},
    onProgress: (p) => progress.push(p),
    onChange: (c) => {
      latest = c;
      wake?.();
    },
    openTalk: ((i: Parameters<typeof openTalk>[0]) => {
      talks.push(i);
      if (i.backend === "anthropic" && !i.settings.anthropicApiKey) return null;
      return {
        async say(text: string, signal: AbortSignal) {
          sent.push(text);
          const r = replies.shift();
          const reply = typeof r === "function" ? await r() : r;
          signal.throwIfAborted();
          if (reply instanceof Error) throw reply;
          if (reply === undefined) throw new Error("the test has no more replies");
          i.transcript.push(
            { turnId: i.turnId, role: "user", content: text },
            { turnId: i.turnId, role: "assistant", content: reply },
          );
          return reply;
        },
        session: () => ({ backend: i.backend, model: i.model, id: "S" }),
      };
    }) as unknown as typeof openTalk,
  });
  const settled = async () => {
    while (!latest || latest.turns.at(-1)!.status === "pending")
      await new Promise<void>((r) => (wake = r));
    return latest;
  };
  const ask = async (question: string, more: Partial<CoachAsk> = {}) => {
    const r = await coach.ask({ id: null, question, scope: { kind: "last", n: 10 }, ...more });
    if (r.status !== "started") throw new Error(r.status);
    const c = await settled();
    latest = null;
    return c;
  };
  return { coach, ask, sent, talks, opened, progress, store, settings, settled };
}
const MANY = Array.from({ length: 15 }, (_, i) => ({ r: 1, tS: i, label: "x" }));

it("查询 → 结果 → 草稿 → 核对 → 定稿;存的是核对后的那版", async () => {
  const s = setup({
    replies: ["<query>Q1</query>", "共 14 次<moments>M</moments>", "共 15 次<moments>M2</moments>"],
    moments: () => ({ moments: MANY, dropped: 0 }),
  });
  const c = await s.ask("我打破了几次?");
  expect(c.turns[0]).toMatchObject({
    status: "done", answer: "共 15 次", backend: "codex",
    coverage: { matches: 1, rounds: 2 },
  });
  expect(c.turns[0]!.moments).toHaveLength(15);
  expect(s.sent[0]).toContain("QUESTION: 我打破了几次?");
  expect(s.sent[1]).toContain("RESULT 1: 1 rows");
  expect(s.sent[2]).toContain("15 moments in 1 rounds");
  expect(s.progress.map((p) => p.phase)).toEqual(["loading", "thinking", "querying", "thinking", "checking"]);
  expect(c).not.toHaveProperty("transcript");
  const kept = s.store.get(c.id)!;
  expect(kept.transcript).toHaveLength(6);
  expect(kept.session).toEqual({ backend: "codex", model: expect.any(String), id: "S" });
});

it("核对时还要再查,查完给定稿", async () => {
  const s = setup({ replies: ["<query>A</query>", "草稿", "<query>B</query>", "定稿"] });
  expect((await s.ask("?")).turns[0]!.answer).toBe("定稿");
});

it("没查过数据的回答不用核对", async () => {
  const s = setup({ replies: ["你好"] });
  expect((await s.ask("你好")).turns[0]!.answer).toBe("你好");
  expect(s.sent).toHaveLength(1);
});

it("查询出错:把错误发回去,让模型改", async () => {
  const s = setup({
    replies: ["<query>BAD</query>", "<query>OK</query>", "a", "b"],
    query: (sql) => (sql === "BAD" ? new Error("no such column: q") : undefined),
  });
  expect((await s.ask("?")).turns[0]!.status).toBe("done");
  expect(s.sent[1]).toContain("ERROR: no such column: q");
});

it("一直在查:第 12 条前要求直接作答;还不作答就失败,问题还在", async () => {
  const s = setup({ replies: Array.from({ length: 20 }, () => "<query>A</query>") });
  const c = await s.ask("无底洞");
  expect(s.sent).toHaveLength(12);
  expect(s.sent[11]).toContain("final answer now");
  expect(c.turns[0]).toMatchObject({ status: "failed", question: "无底洞" });
  expect(c.turns[0]!.error).toContain("换个问法");
});

it("核对时一直查不完:用草稿,不算失败", async () => {
  const s = setup({ replies: ["<query>A</query>", "草稿", ...Array.from({ length: 9 }, () => "<query>A</query>")] });
  expect((await s.ask("?")).turns[0]).toMatchObject({ status: "done", answer: "草稿" });
});

it("时刻查询失败:告诉模型;定稿里还是失败就只留正文", async () => {
  const s = setup({
    replies: ["<query>A</query>", "a<moments>M</moments>", "b<moments>M</moments>"],
    moments: () => { throw new Error("no such table: zzz"); },
  });
  const c = await s.ask("?");
  expect(s.sent[2]).toContain("no such table: zzz");
  expect(c.turns[0]).toMatchObject({ status: "done", answer: "b" });
  expect(c.turns[0]!.moments).toBeUndefined();
});

it("昨天没打:不调用模型,说最近一次是哪天", async () => {
  const s = setup({ matches: [{ id: "m1", startTime: at(-3) }] });
  const c = await s.ask("?", { scope: { kind: "yesterday" } });
  expect(s.sent).toEqual([]);
  expect(c.turns[0]!.answer).toMatch(/昨天\(1月1日\)没有对局。最近一次是 12月28日/);
});

it("范围里的对局数据都没算好:不调用模型,直接说明", async () => {
  const s = setup({ coverage: { matches: 0, rounds: 0, missing: 3 } });
  const c = await s.ask("?");
  expect(s.sent).toEqual([]);
  expect(c.turns[0]!.answer).toContain("3 场");
});

it("范围:最近 10 场、昨天、这场、这一轮、全部(最多 200)", async () => {
  const matches = Array.from({ length: 230 }, (_, i) => ({ id: `m${i}`, startTime: at(2) - i * 3_600_000 }));
  const s = setup({ matches, replies: Array(5).fill("a") });
  await s.ask("?");
  await s.ask("?", { scope: { kind: "yesterday" } });
  await s.ask("?", { scope: { kind: "match", matchId: "m7" } });
  await s.ask("?", { scope: { kind: "round", matchId: "m7", roundIndex: 3 } });
  await s.ask("?", { scope: { kind: "all" } });
  expect(s.opened.map((x) => x.length)).toEqual([10, 24, 1, 1, 200]);
  expect(s.opened[3]![0]).toMatchObject({ matchId: "m7", roundIndex: 3 });
  expect(s.sent[4]).toContain("the newest 200 of 230 stored matches");
});

it("问题里的队友名字发给模型前换成代号,存下的也是代号", async () => {
  const s = setup({ replies: ["a"] });
  const c = await s.ask("trapper 的陷阱被我打破了吗");
  expect(s.sent.join()).not.toMatch(/trapper/i);
  expect(c.turns[0]!.question).toBe("{p1} 的陷阱被我打破了吗");
});

it("接着问:同一段对话、同一份来回;换了语言就不续旧会话", async () => {
  const s = setup({ replies: ["a", "b", "c"] });
  const c = await s.ask("一");
  await s.ask("二", { id: c.id });
  expect(s.talks[1]!.session).toEqual({ backend: "codex", model: expect.any(String), id: "S" });
  expect(s.talks[1]!.transcript).toHaveLength(4);
  s.settings.language = "en";
  const last = await s.ask("三", { id: c.id });
  expect(s.talks[2]!.session).toBeNull();
  expect(last.turns.map((t) => t.answer)).toEqual(["a", "b", "c"]);
  expect(last.title).toBe("一");
});

it("停止:状态是已停止,问题还在;重试在原处作答", async () => {
  let release = (_: string) => {};
  const s = setup({ replies: [() => new Promise((r) => (release = r)), "好了"] });
  const r = await s.coach.ask({ id: null, question: "慢", scope: { kind: "last", n: 10 } });
  if (r.status !== "started") throw new Error();
  while (s.sent.length === 0) await new Promise((x) => setImmediate(x));
  expect(await s.coach.ask({ id: null, question: "又来", scope: { kind: "all" } })).toEqual({ status: "busy" });
  s.coach.stop();
  release("晚了");
  const stopped = await s.settled();
  expect(stopped.turns[0]).toMatchObject({ status: "stopped", question: "慢" });
  const again = await s.coach.ask({ id: r.id, question: "", scope: { kind: "last", n: 10 }, retry: r.turnId });
  expect(again).toMatchObject({ status: "started", turnId: r.turnId });
  const done = await s.settled();
  expect(done.turns).toHaveLength(1);
  expect(done.turns[0]).toMatchObject({ status: "done", answer: "好了", question: "慢" });
});

it("后端报错:给用户看的是固定说法,不是后端原文", async () => {
  const s = setup({ replies: [new Error("You've hit your usage limit SECRET")] });
  const t = (await s.ask("?")).turns[0]!;
  expect(t.status).toBe("failed");
  expect(t.error).not.toContain("SECRET");
  expect(t.error!.length).toBeGreaterThan(0);
});

it("没选 CLI 也没填 key:不存、不问", async () => {
  const s = setup({ settings: { aiBackend: "anthropic" } });
  expect(s.coach.available()).toBe(false);
  expect(await s.coach.ask({ id: null, question: "?", scope: { kind: "all" } })).toEqual({ status: "unsupported" });
  expect(s.store.list()).toEqual([]);
  s.settings.anthropicApiKey = "k" as never;
  expect(s.coach.available()).toBe(true);
});

it("页面传来的东西不对就不收", async () => {
  const s = setup({});
  for (const bad of [
    { id: null, question: "  ", scope: { kind: "all" } },
    { id: null, question: 5, scope: { kind: "all" } },
    { id: null, question: "?", scope: { kind: "round", matchId: "m1" } },
    { id: null, question: "?", scope: { kind: "x" } },
    { id: "nope", question: "?", scope: { kind: "all" } },
    null,
  ])
    expect(await s.coach.ask(bad as never)).toEqual({ status: "invalid" });
});

it("只问一轮的问答也记进那一轮的记录,名字换回来", async () => {
  const s = setup({ replies: ["{p1} 的陷阱"] });
  await s.ask("谁的?", { scope: { kind: "round", matchId: "m1", roundIndex: 1 } });
  expect(readMatchRecord(join(root, "matches"), "m1b")!.turns[0]).toMatchObject({
    question: "谁的?",
    answer: "Trapper 的陷阱",
  });
});

it("答到一半删掉对话:不会又冒出来", async () => {
  let release = (_: string) => {};
  const s = setup({ replies: [() => new Promise((r) => (release = r))] });
  const r = await s.coach.ask({ id: null, question: "慢", scope: { kind: "last", n: 10 } });
  if (r.status !== "started") throw new Error();
  while (s.sent.length === 0) await new Promise((x) => setImmediate(x));
  s.coach.remove(r.id);
  release("晚了");
  await new Promise((x) => setTimeout(x, 20));
  expect(s.store.list()).toEqual([]);
  expect(s.coach.get(r.id)).toBeNull();
});

it("记进那一轮的记录里时,不在那一轮的人不写名字(那一轮的资料换不掉它)", async () => {
  const s = setup({ replies: ["{p1} 不如 {p2}"] });
  await s.ask("谁强?", { scope: { kind: "round", matchId: "m1", roundIndex: 1 } });
  expect(readMatchRecord(join(root, "matches"), "m1b")!.turns[0]!.answer).toBe("Trapper 不如 某位玩家");
});

it("只有一回合的 3v3 也记;一整场单排不归任何一轮", async () => {
  const s = setup({ replies: ["好", "好"], matches: [{ id: "v3", startTime: at(1) }, { id: "m1", startTime: at(1) }] });
  await s.ask("这场呢?", { scope: { kind: "match", matchId: "v3" } });
  await s.ask("整场呢?", { scope: { kind: "match", matchId: "m1" } });
  expect(readMatchRecord(join(root, "matches"), "v3")!.turns).toHaveLength(1);
  expect(readMatchRecord(join(root, "matches"), "m1")).toBeNull();
});

it("范围里没有对局时,问题里已经认得的名字也换成代号", async () => {
  const s = setup({ replies: ["好"] });
  const c = await s.ask("你好");
  const again = await s.ask("昨天 Trapper 呢?", { id: c.id, scope: { kind: "match", matchId: "gone" } });
  expect(again.turns[1]).toMatchObject({ status: "done", question: "昨天 {p1} 呢?" });
});

it("停止时后面的查询不再跑", async () => {
  const ran: string[] = [];
  let stop = () => {};
  const s = setup({
    replies: ["<query>A</query><query>B</query><query>C</query>"],
    query: (sql) => { ran.push(sql); stop(); return undefined; },
  });
  stop = () => s.coach.stop();
  expect((await s.ask("慢")).turns[0]!.status).toBe("stopped");
  expect(ran).toEqual(["A"]);
});
