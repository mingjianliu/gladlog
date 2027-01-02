// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { nameHider, showNames } from "../shared/globalCoach";
import type { MatchFacts } from "../shared/matchFacts";
import { importOldChats } from "./globalCoachImport";
import { createCoachStore } from "./globalCoachStore";
import { writeMatchFacts } from "./matchFactsFile";

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "coach-import-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const unit = (name: string, side: string) => ({ id: name, name, player: true, side, owner: null, spec: "Fire Mage" });
const match = (id: string, rounds = 1) => {
  mkdirSync(join(root, "matches", id), { recursive: true });
  writeMatchFacts(join(root, "matches", id), {
    producer: { schema: 1, prompt: 1, app: "1" }, matchId: id, kind: "shuffle", dropped: 0,
    rounds: Array.from({ length: rounds }, (_, i) => ({
      roundId: i === 0 ? id : `${id}-${i}`, startMs: 1000 + i, endMs: 2000, me: 0,
      units: [unit("Healbot-Area52", "me"), unit("Trapper-Area52", "ally")],
    })),
  } as unknown as MatchFacts);
};
const chat = (roundId: string, lang: string, threads: object) => {
  const dir = join(root, "matches", roundId);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, `coachChat.${lang}.json`);
  writeFileSync(p, JSON.stringify({ version: 1, threads }));
  return p;
};
const thread = (...pairs: [string, string, number][]) => ({
  sessionId: "s", model: "m",
  messages: pairs.flatMap(([q, a, at]) => [{ role: "user", content: q, at }, { role: "assistant", content: a, at }]),
});
const run = () => {
  const store = createCoachStore(join(root, "coach"));
  const n = importOldChats({
    matchesDir: join(root, "matches"), dir: join(root, "coach"), store,
    matchOf: (r) => (r.startsWith("m1-") ? "m1" : r), dirOf: (id) => join(root, "matches", id),
  });
  return { n, store };
};

it("每段旧聊天成为一段对话:范围是那一轮,名字换成代号,原文件不动;再跑不重复", () => {
  match("m1", 3);
  const p = chat("m1-2", "zh", {
    claudeCli: thread(["Trapper 为什么死", "**Trapper** 没交徽章", 5_000], ["然后呢", "没了", 6_000]),
    codex: thread(["你好", "好", 7_000]),
  });
  chat("m1", "en", { agy: thread(["why", "because", 9_000]) });
  const before = readFileSync(p, "utf8");
  const { n, store } = run();
  expect(n).toBe(3);
  const list = store.list();
  expect(list.map((c) => [c.title, c.updatedAt, c.scope])).toEqual([
    ["why", 9_000, { kind: "round", matchId: "m1", roundIndex: 0 }],
    ["你好", 7_000, { kind: "round", matchId: "m1", roundIndex: 2 }],
    ["Trapper 为什么死", 6_000, { kind: "round", matchId: "m1", roundIndex: 2 }],
  ]);
  const c = store.get(list[2]!.id)!;
  expect(c.turns.map((t) => [t.question, t.answer, t.status, t.backend])).toEqual([
    ["{p1} 为什么死", "**{p1}** 没交徽章", "done", "claudeCli"],
    ["然后呢", "没了", "done", "claudeCli"],
  ]);
  expect(showNames(c.turns[0]!.question, c.ledger)).toBe("Trapper 为什么死");
  expect(nameHider(c.ledger)("healbot")).toBe("me");
  // the old CLI conversation was told other things: it is not gone on with
  expect(c.session).toBeNull();
  expect(c.transcript.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
  expect(readFileSync(p, "utf8")).toBe(before);
  expect(run().n).toBe(0);
});

it("用户删掉搬来的对话,下次启动不再出现", () => {
  match("m1");
  chat("m1", "zh", { codex: thread(["a", "b", 1]) });
  const { store } = run();
  store.remove(store.list()[0]!.id);
  expect(run().n).toBe(0);
  expect(run().store.list()).toEqual([]);
});

it("事实还没算好的那场先不搬(名字没法换),算好了再搬;坏文件和空的跳过", () => {
  const dir = join(root, "matches", "late");
  mkdirSync(dir, { recursive: true });
  chat("late", "zh", { codex: thread(["a", "b", 1]) });
  match("m1");
  writeFileSync(join(root, "matches", "m1", "coachChat.zh.json"), "{oops");
  chat("m1", "en", { codex: { sessionId: "", model: "m", messages: [] } });
  expect(run().n).toBe(0);
  match("late");
  expect(run().n).toBe(1);
});

it("搬到一半写不进去:已经搬好的下次不再搬一遍", () => {
  match("m1", 2);
  chat("m1", "zh", { codex: thread(["a", "b", 1]) });
  chat("m1-1", "zh", { codex: thread(["c", "d", 2]) });
  const store = createCoachStore(join(root, "coach"));
  let n = 0;
  expect(() =>
    importOldChats({
      matchesDir: join(root, "matches"), dir: join(root, "coach"),
      store: { ...store, save: (c) => { if (n++ === 1) throw new Error("ENOSPC"); store.save(c); } },
      matchOf: () => "m1", dirOf: (id) => join(root, "matches", id),
    }),
  ).toThrow("ENOSPC");
  expect(run().n).toBe(1);
  expect(run().store.list().map((c) => c.title).sort()).toEqual(["a", "c"]);
});
