// @vitest-environment node
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import {
  type CoachConversation,
  type CoachTurn,
  emptyCoachLedger,
} from "../shared/globalCoach";
import { createCoachStore, titleOf } from "./globalCoachStore";

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "coach-store-"));
  dir = join(root, "coach");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const turn = (o: Partial<CoachTurn> = {}): CoachTurn => ({
  id: "t",
  askedAt: 1,
  question: "q",
  scope: { kind: "last", n: 10 },
  status: "done",
  answer: "a",
  backend: "b",
  model: "m",
  ...o,
});
const talk = (n: number, o: Partial<CoachConversation> = {}): CoachConversation => ({
  v: 1,
  id: ID(n),
  title: `t${n}`,
  createdAt: n,
  updatedAt: n,
  lang: "zh",
  session: null,
  ledger: emptyCoachLedger(),
  turns: [turn()],
  transcript: [{ turnId: "t", role: "user", content: "x" }],
  ...o,
});

it("存取往返;列表按最近更新在前,范围取最后一问", () => {
  const s = createCoachStore(dir);
  expect(s.list()).toEqual([]);
  s.save(talk(1));
  const last = { kind: "match", matchId: "m1" } as const;
  s.save(talk(2, { turns: [turn(), turn({ scope: last })] }));
  expect(s.get(ID(2))).toEqual(talk(2, { turns: [turn(), turn({ scope: last })] }));
  expect(s.list()).toEqual([
    { id: ID(2), title: "t2", updatedAt: 2, scope: last },
    { id: ID(1), title: "t1", updatedAt: 1, scope: { kind: "last", n: 10 } },
  ]);
  s.remove(ID(2));
  s.remove(ID(2));
  expect(s.list().map((c) => c.id)).toEqual([ID(1)]);
});

it("坏文件、更新版本写的文件不进列表,也不被改写", () => {
  const s = createCoachStore(dir);
  s.save(talk(1));
  writeFileSync(join(dir, `${ID(2)}.json`), "{oops");
  const newer = JSON.stringify({ ...talk(3), v: 2 });
  writeFileSync(join(dir, `${ID(3)}.json`), newer);
  writeFileSync(join(dir, "imported.json"), "[]");
  expect(s.list().map((c) => c.id)).toEqual([ID(1)]);
  expect(s.get(ID(3))).toBeNull();
  expect(() => s.save(talk(3))).toThrow();
  expect(readFileSync(join(dir, `${ID(3)}.json`), "utf8")).toBe(newer);
});

it("id 不是 UUID 的一律不读不写不删", () => {
  mkdirSync(dir, { recursive: true });
  const outside = join(root, "settings.json");
  writeFileSync(outside, "{}");
  const s = createCoachStore(dir);
  expect(s.get("../settings")).toBeNull();
  s.remove("../settings");
  expect(existsSync(outside)).toBe(true);
  expect(() => s.save(talk(1, { id: "../settings" }))).toThrow();
  expect(readdirSync(dir)).toEqual([]);
});

it("应用重启后,没答完的问题是失败,问题还在", () => {
  createCoachStore(dir).save(talk(1, { turns: [turn({ status: "pending", answer: undefined })] }));
  const again = createCoachStore(dir);
  expect(again.get(ID(1))!.turns[0]).toMatchObject({ status: "failed", question: "q" });
  // the one this run is answering stays what it is
  again.save(talk(2, { turns: [turn({ status: "pending" })] }));
  expect(again.get(ID(2))!.turns[0]!.status).toBe("pending");
});

it("标题是首个问题的前 30 个字,换行变空格", () => {
  expect(titleOf("  昨天我\n打破了几次队友的控制?  ")).toBe("昨天我 打破了几次队友的控制?");
  expect(titleOf("长".repeat(40))).toBe(`${"长".repeat(30)}…`);
});
