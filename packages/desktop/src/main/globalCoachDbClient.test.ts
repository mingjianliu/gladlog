// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { emptyCoachLedger } from "../shared/globalCoach";
import {
  type CoachDbProcess,
  createCoachDbClient,
  type DbRequest,
} from "./globalCoachDbClient";

let root: string;
beforeEach(() => {
  vi.useFakeTimers();
  root = mkdtempSync(join(tmpdir(), "coach-client-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

/** A process that answers at once, except a query that says "hang". */
function farm() {
  const log: string[] = [];
  let alive = 0;
  const spawn = (): CoachDbProcess => {
    alive++;
    log.push("spawn");
    let answer: (m: never) => void = () => {};
    let exit = () => {};
    let loaded = false;
    return {
      onMessage: (f) => (answer = f),
      onExit: (f) => (exit = f),
      postMessage(m: DbRequest) {
        // what the real process says (globalCoachDbWorker.ts)
        if (m.op === "open") loaded = true;
        else if (m.op === "details") {
          log.push("details");
          answer({ id: m.id, value: [] } as never);
          return;
        } else if (!loaded) {
          answer({ id: m.id, error: "no database is open" } as never);
          return;
        }
        const name = m.op === "open" ? `open ${m.sources.length}` : `${m.op} ${m.sql}`;
        log.push(name);
        if (m.op !== "open" && m.sql === "hang") return;
        if (m.op !== "open" && m.sql === "die") {
          exit();
          return;
        }
        const value =
          m.op === "open"
            ? { ledger: m.ledger, coverage: {}, schema: "s" }
            : { columns: [], rows: [], total: 0 };
        answer(
          (m.op !== "open" && m.sql === "bad"
            ? { id: m.id, error: "no such column: x" }
            : { id: m.id, value }) as never,
        );
      },
      kill() {
        alive--;
        log.push("end");
      },
    };
  };
  return { log, spawn, alive: () => alive };
}
const input = (n = 1) => ({
  matchesDir: root,
  sources: Array.from({ length: n }, (_, i) => ({
    matchId: `m${i}`,
    dir: root,
    startMs: i,
  })),
  ledger: emptyCoachLedger(),
});

it("查询超时:进程结束,这条失败,下一条先用原来的范围重开再查", async () => {
  const f = farm();
  const c = createCoachDbClient({ spawn: f.spawn });
  await c.open(input(2));
  const slow = expect(c.query("hang")).rejects.toThrow("query took too long");
  await vi.advanceTimersByTimeAsync(20_000);
  await slow;
  await c.query("ok");
  expect(f.log).toEqual(["spawn", "open 2", "query hang", "end", "spawn", "open 2", "query ok"]);
});

it("进程崩了:这条失败并说明原因,下一条照常", async () => {
  const f = farm();
  const c = createCoachDbClient({ spawn: f.spawn });
  await c.open(input());
  await expect(c.query("die")).rejects.toThrow("the database stopped");
  await expect(c.query("ok")).resolves.toEqual({ columns: [], rows: [], total: 0 });
});

it("查询写错只是这条失败,库还在", async () => {
  const f = farm();
  const c = createCoachDbClient({ spawn: f.spawn });
  await c.open(input());
  await expect(c.query("bad")).rejects.toThrow("no such column: x");
  await c.moments("ok");
  expect(f.log.filter((x) => x === "spawn")).toHaveLength(1);
});

it("空闲 3 分钟后进程结束,再查时自动重开", async () => {
  const f = farm();
  const c = createCoachDbClient({ spawn: f.spawn });
  await c.open(input());
  await vi.advanceTimersByTimeAsync(180_000);
  expect(f.alive()).toBe(0);
  await c.query("ok");
  expect(f.log.slice(-3)).toEqual(["spawn", "open 1", "query ok"]);
});

it("同样的范围、事实没更新:不重装;事实更新了就重装", async () => {
  const f = farm();
  const c = createCoachDbClient({ spawn: f.spawn });
  const first = await c.open(input());
  expect(await c.open({ ...input(), ledger: first.ledger })).toBe(first);
  writeFileSync(join(root, "facts.meta.json"), "{}");
  await c.open(input());
  expect(f.log.filter((x) => x.startsWith("open"))).toHaveLength(2);
});

it("stop 之后不留进程,正在等的查询失败", async () => {
  const f = farm();
  const c = createCoachDbClient({ spawn: f.spawn });
  await c.open(input());
  const waiting = expect(c.query("hang")).rejects.toThrow("stopped");
  c.stop();
  await waiting;
  expect(f.alive()).toBe(0);
});

it("空闲结束后先导出网页(新进程里没有库),再查时会重新装", async () => {
  const f = farm();
  const c = createCoachDbClient({ spawn: f.spawn });
  const first = await c.open(input());
  await vi.advanceTimersByTimeAsync(180_000);
  await c.details({ dirs: {}, ledger: emptyCoachLedger(), moments: [] });
  await c.open({ ...input(), ledger: first.ledger });
  await expect(c.query("ok")).resolves.toMatchObject({ total: 0 });
  expect(f.log.slice(-4)).toEqual(["spawn", "details", "open 1", "query ok"]);
});

it("停止:正在跑的查询立刻结束,还在排队的不再跑;下一题照常", async () => {
  const f = farm();
  const c = createCoachDbClient({ spawn: f.spawn });
  await c.open(input());
  const stop = new AbortController();
  const slow = expect(c.query("hang", stop.signal)).rejects.toThrow();
  const next = expect(c.query("later", stop.signal)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(0);
  stop.abort(new Error("aborted"));
  await slow;
  await next;
  expect(f.alive()).toBe(0);
  await c.query("ok");
  expect(f.log.slice(1)).toEqual(["open 1", "query hang", "end", "spawn", "open 1", "query ok"]);
});
