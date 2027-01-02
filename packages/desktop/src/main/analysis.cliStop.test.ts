import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMPARE_PROMPT_VERSION } from "@gladlog/analysis/src/compare/buildExemplarLedPrompt";
import { METRIC_REVISIONS } from "@gladlog/analysis/src/compare/metricRevisions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SentPayload } from "../../test/support/sentPayload";
import { stopAllAiActivity } from "./ai";
import { listAiDebug } from "./aiDebugLog";
import { __letStrangersAsk,aiQuitting } from "./aiQuit";
import { createAnalysisService } from "./analysis";
import { createBatchOwnership } from "./batchOwnership";
import { createCompareService } from "./compare";
import { createGlobalCoach } from "./globalCoach";
import { createLearningService } from "./learning";
import {
  __resetCliQuit,
  asAiJob,
  claudeCliClientFactory,
  cliCallsEnding,
  codexClientFactory,
  continueCliChat,
  defaultRun,
  LEFTOVER_CONFIRM_MS,
  mayStillRun,
  QUIT_GRACE_MS,
  STOP_CONFIRM_MS,
  stopAllCliCalls,
} from "./localAiBackends";
import { killProcessTree } from "./processTree";
import { createQuitLifecycleHandler } from "./quitLifecycle";

// the CLI runner is called directly, on nobody's behalf
__letStrangersAsk(true);

// 取消一轮本地 CLI 分析:没看到它结束之前,这一场不能悄悄再起一轮;等满时限
// 就告诉用户没能确认,由用户决定(第 5 单第 4、5 轮复审)。真的分析服务 + 真的
// CLI 调用层;进程和「杀进程树」是假的,什么时候算结束由用例说了算。真进程见
// localAiBackends.realProcess.test.ts。

interface IFakeCli extends EventEmitter {
  stdout: EventEmitter;
  /** Prints this. */
  say(text: string): void;
  /** Its whole answer is printed; it has not exited. */
  answer(text: string): void;
  /** It answers and ends by itself. */
  reply(text: string): void;
  /** It exited and nobody holds its pipes. */
  gone(code?: number): void;
  /** Kills sent to it. */
  kills: number;
  pid: number;
  exitCode: number | null;
  signalCode: null;
}
const cli = vi.hoisted(() => ({
  started: [] as unknown[],
  /** A worker is left in the process group. */
  left: false,
}));

vi.mock("node:child_process", async (original) => {
  const { EventEmitter: EE } = await import("node:events");
  return {
    ...(await original<object>()),
    spawn: vi.fn(() => {
      const c = new EE() as unknown as IFakeCli & {
        stdout: InstanceType<typeof EE>;
        stderr: InstanceType<typeof EE>;
        stdin: { end(): void };
        emit(event: string, ...args: unknown[]): boolean;
      };
      c.stdout = new EE();
      c.stderr = new EE();
      c.stdin = { end: () => {} };
      c.kills = 0;
      c.pid = 4242;
      c.exitCode = null;
      c.signalCode = null;
      c.gone = (code = 1) => {
        c.exitCode = code;
        c.emit("exit", code);
        c.emit("close", code);
      };
      c.say = (text: string) => void c.stdout.emit("data", Buffer.from(text));
      c.answer = (text: string) =>
        c.say(JSON.stringify({ type: "result", result: text }) + "\n");
      c.reply = (text: string) => {
        c.answer(text);
        c.gone(0);
      };
      cli.started.push(c);
      return c;
    }),
  };
});
vi.mock("./processTree", async (original) => ({
  ...(await original<object>()),
  killProcessTree: vi.fn((child: IFakeCli) => void child.kills++),
  leftWorkerBehind: () => cli.left,
}));

const started = cli.started as IFakeCli[];
const tick = () => new Promise<void>((r) => setTimeout(r, 5));
const nth = async (i: number) => {
  await vi.waitFor(() => expect(started[i]).toBeTruthy());
  return started[i]!;
};

const finding = {
  eventIds: ["death:a:30"],
  title: "t",
  severity: "high",
  category: "survival",
  explanation: "You died at {{t}}s.",
};
const input = (over = {}) => ({
  matchId: "m1",
  candidates: [
    {
      id: "death:a:30",
      type: "death" as const,
      t: 30,
      unitNames: ["Me-R"],
      facts: { t: "30", unit: "Me-R" },
    },
  ],
  richContext: "ctx",
  spec: "Discipline Priest",
  ...over,
});

function setup(o: { aiSelfReview?: boolean } = {}) {
  const emitted: Array<{ ch: string; p: SentPayload }> = [];
  const matchesDir = mkdtempSync(join(tmpdir(), "gl-clistop-"));
  const ownership = createBatchOwnership();
  const s = createAnalysisService({
    ownership,
    getSettings: () => ({
      anthropicApiKey: null,
      wowDirectory: null,
      aiBackend: "claudeCli" as const,
      aiBackendCommands: { claudeCli: "/fake/claude" },
      ...o,
    }),
    matchesDir,
    emit: (ch, p) =>
      emitted.push({ ch: ch.split(":").pop()!, p: p as SentPayload }),
  });
  const sent = () => emitted.map((e) => e.ch);
  return { s, ownership, emitted, matchesDir, sent };
}

beforeEach(() => {
  started.length = 0;
  cli.left = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(killProcessTree).mockImplementation(
    (child) => void (child as unknown as IFakeCli).kills++,
  );
  __resetCliQuit();
});

/** The waits of a stop run out. */
const waitOut = (ms = STOP_CONFIRM_MS) => vi.advanceTimersByTimeAsync(ms);

describe("defaultRun:停掉的调用", () => {
  it("看到退出、管道也全关了才拒绝;在那之前 cliCallsEnding 查得到", async () => {
    const ac = new AbortController();
    let ended = false;
    const p = defaultRun("x", [], "", { signal: ac.signal }).catch(
      (e: Error) => {
        ended = true;
        return e.message;
      },
    );
    expect(cliCallsEnding([ac.signal])).toBeNull(); // running, nobody stopped it
    ac.abort();
    expect(started[0]!.kills).toBe(1);
    const ending = cliCallsEnding([new AbortController().signal, ac.signal])!;
    started[0]!.emit("exit", null); // the launcher alone is not enough
    await tick();
    expect(ended).toBe(false);
    started[0]!.gone();
    expect(await p).toBe("aborted");
    expect(await ending.confirmed).toBe(true);
    await ending.over;
    expect(cliCallsEnding([ac.signal])).toBeNull();
    expect(cliCallsEnding([new AbortController().signal])).toBeNull();
  });

  it("超时也一样:结束了才报超时", async () => {
    vi.useFakeTimers();
    let msg = "";
    let error: unknown;
    const p = defaultRun("x", [], "").catch((e) => {
      error = e;
      msg = e.message;
    });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(started[0]!.kills).toBe(1);
    expect(msg).toBe("");
    started[0]!.gone();
    await p;
    expect(msg).toContain("timed out");
    expect(mayStillRun(error)).toBe(true);
  });

  it("自己正常结束的:超时的计时器也撤掉", async () => {
    vi.useFakeTimers();
    const p = defaultRun("x", [], "");
    started[0]!.gone(0);
    await p;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("已经在杀了又发来「杀不掉」的 error 事件:不当成结束", async () => {
    const ac = new AbortController();
    const p = defaultRun("x", [], "", { signal: ac.signal }).catch(() => {});
    ac.abort();
    started[0]!.emit("error", new Error("kill EPERM"));
    expect(cliCallsEnding([ac.signal])).not.toBeNull();
    started[0]!.gone();
    await p;
  });

  // 第 5 轮复审 #1:重试按数字 PID 杀,PID 已经是别人的了
  it.each(["darwin", "win32"] as const)(
    "%s:第一次没杀成,启动器随后退出、管道关闭:60 秒后加退出应用,破坏性命令总共还是那一次",
    async (platform) => {
      vi.useFakeTimers();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { killProcessTree: real } =
        await vi.importActual<typeof import("./processTree")>("./processTree");
      const sent: unknown[] = [];
      const fail = () => {
        throw Object.assign(new Error("no"), { code: "EPERM" });
      };
      vi.mocked(killProcessTree).mockImplementation((child) =>
        real(child, {
          platform,
          signal: (pid, sig) => (sent.push([pid, sig]), fail()),
          taskkill: async (pid) => (sent.push(pid), "Access is denied."),
        }),
      );
      const ac = new AbortController();
      const p = defaultRun("x", [], "", { signal: ac.signal }).catch(() => {});
      ac.abort();
      expect(sent).toHaveLength(1);
      await waitOut(1_000);
      started[0]!.gone();
      await p;
      await waitOut(60_000);
      await stopAllCliCalls();
      expect(sent).toHaveLength(1);
    },
  );

  it("启动器退了、管道还开着:退出应用时也不对它的 PID 发命令", async () => {
    const { killProcessTree: real } =
      await vi.importActual<typeof import("./processTree")>("./processTree");
    const signal = vi.fn();
    vi.mocked(killProcessTree).mockImplementation((child) =>
      real(child, { platform: "linux", signal, taskkill: vi.fn() }),
    );
    const p = defaultRun("x", [], "").catch(() => {});
    started[0]!.exitCode = 0;
    started[0]!.emit("exit", 0);
    void stopAllCliCalls();
    expect(signal).not.toHaveBeenCalled();
    started[0]!.gone();
    await p;
  });
});

describe("退出", () => {
  it("claude 的老版本回退不会再起第二次,别的新调用也起不来", async () => {
    const client = claudeCliClientFactory({ cmd: "/fake/claude" });
    const reply = (async () => {
      for await (const _ of client.stream({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content: "p" }],
      }));
    })().catch((e) => e as Error);
    await nth(0);
    let stopped = false;
    const quit = stopAllAiActivity().then(() => (stopped = true));
    await tick();
    expect(stopped).toBe(false);
    started[0]!.gone();
    await quit;
    expect((await reply)!.message).toBe("aborted");
    await expect(defaultRun("x", [], "")).rejects.toThrow("aborted");
    expect(started).toHaveLength(1);
  });

  // 答案只认正常结束的调用:退出码 0、管道全关(第 9 轮复审)
  describe("还在跑的调用", () => {
    const running = () => {
      const call = defaultRun("agy", [], "").then(
        (out) => out,
        (e: Error) => e.message,
      );
      return { call, child: started.at(-1)! };
    };
    beforeEach(() => void vi.useFakeTimers());

    it("宽限里自己正常退了:给完整的答案,不杀,也不等满", async () => {
      const { call, child } = running();
      child.say("答案的前半,");
      const from = Date.now();
      const quit = stopAllCliCalls();
      await vi.advanceTimersByTimeAsync(300);
      child.say("后半");
      child.gone(0);
      await quit;
      expect(Date.now() - from).toBe(300);
      expect(await call).toBe("答案的前半,后半");
      expect(child.kills).toBe(0);
    });

    it("宽限里退了,还留着工作进程:不再等它", async () => {
      cli.left = true;
      const { call, child } = running();
      child.say("答案");
      const quit = stopAllCliCalls();
      child.gone(0);
      await quit;
      expect(await call).toBe("答案");
    });

    it.each([
      ["印了一半", "Only trade when"],
      ["印完了,看着是完整的 JSON", '{"answer":"yes"}'],
      ["什么都没印", ""],
    ])("%s,到宽限用完还没退:杀掉,不给", async (_n, said) => {
      const { call, child } = running();
      if (said) child.say(said);
      const quit = stopAllCliCalls();
      await vi.advanceTimersByTimeAsync(QUIT_GRACE_MS - 1);
      expect(child.kills).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(child.kills).toBe(1);
      child.gone();
      await quit;
      expect(await call).toBe("aborted");
    });

    it("启动器以 0 退了、管道还被占着:后半句可能还没到,不给", async () => {
      const { call, child } = running();
      child.say("Only trade when");
      child.exitCode = 0;
      child.emit("exit", 0);
      const quit = stopAllCliCalls();
      await vi.advanceTimersByTimeAsync(QUIT_GRACE_MS);
      child.say(" their trinket is down");
      child.emit("close", 0);
      await quit;
      expect(await call).toBe("aborted");
    });

    // Windows 真机有一次退出用了 3,898 毫秒:每一种卡住的都有上界
    describe("应用最迟什么时候退", () => {
      const exitAfter = async () => {
        const from = Date.now();
        let ms = -1;
        const quit = createQuitLifecycleHandler({
          stopRecorder: async () => {},
          stopHost: () => {},
          stopAiActivity: stopAllAiActivity,
          quit: () => (ms = Date.now() - from),
          timeoutMs: 4_000,
        });
        quit.onBeforeQuit({ preventDefault: () => {} });
        await vi.advanceTimersByTimeAsync(10_000);
        return ms;
      };

      it("杀了就关的:宽限一完就退", async () => {
        const { child } = running();
        vi.mocked(killProcessTree).mockImplementation(
          (c) => void setTimeout(() => (c as unknown as IFakeCli).gone(), 300),
        );
        expect(await exitAfter()).toBe(QUIT_GRACE_MS + 300);
        expect(child.exitCode).toBe(1);
      });

      it("已经退了、管道被占着的:杀不着它,宽限一完就退,不等关管道", async () => {
        const { child } = running();
        child.exitCode = 0;
        child.emit("exit", 0);
        expect(await exitAfter()).toBe(QUIT_GRACE_MS);
      });

      it("怎么杀都不关的:到 4 秒上限照退", async () => {
        const { child } = running();
        expect(await exitAfter()).toBe(4_000);
        expect(child.kills).toBe(1);
      });
    });

    it("宽限里答完了、还没存完:等它存完", async () => {
      let saved = false;
      const over = asAiJob(async () => {
        await defaultRun("agy", [], "");
        await new Promise((r) => setTimeout(r, QUIT_GRACE_MS + 200));
        saved = true;
      })();
      const quit = stopAllCliCalls().then(() => saved);
      started.at(-1)!.gone(0);
      await vi.advanceTimersByTimeAsync(QUIT_GRACE_MS + 200);
      expect(await quit).toBe(true);
      await over;
    });

    it("几个调用共用一个宽限", async () => {
      const all = [running(), running(), running()];
      void stopAllCliCalls();
      await vi.advanceTimersByTimeAsync(QUIT_GRACE_MS);
      expect(all.map((a) => a.child.kills)).toEqual([1, 1, 1]);
    });

    it("用户已经取消的:不给宽限,退出时答案到了也不给", async () => {
      const ac = new AbortController();
      const out = defaultRun("agy", [], "", { signal: ac.signal }).catch(
        (e: Error) => e.message,
      );
      const child = started.at(-1)!;
      ac.abort();
      child.say("答案");
      const quit = stopAllCliCalls();
      expect(child.kills).toBe(2);
      child.gone(0);
      await quit;
      expect(await out).toBe("aborted");
    });
  });

  it("取消还在等的时候退出:马上再杀一次,不沿用取消的等待", async () => {
    vi.useFakeTimers();
    const { s } = setup();
    void s.run(input());
    await nth(0);
    void s.cancel("m1");
    expect(started[0]!.kills).toBe(1);
    await waitOut(3_000);
    let quit = false;
    void stopAllAiActivity().then(() => (quit = true));
    expect(started[0]!.kills).toBe(2);
    await waitOut(60_000);
    expect(quit).toBe(false); // the quit has its own cap
    expect(started[0]!.kills).toBe(2);
    started[0]!.gone();
    await waitOut(0);
    expect(quit).toBe(true);
  });

  it("超时、再取消、再退出:平时只杀一次,退出时再试一次", async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    const p = defaultRun("x", [], "", { signal: ac.signal }).catch(() => {});
    await waitOut(300_000);
    expect(started[0]!.kills).toBe(1);
    ac.abort();
    expect(started[0]!.kills).toBe(1);
    void stopAllCliCalls();
    expect(started[0]!.kills).toBe(2);
    started[0]!.gone();
    await p;
  });

  it("只剩一个留下的工作进程:没有可杀的,不等它", async () => {
    vi.useFakeTimers();
    cli.left = true;
    const p = defaultRun("x", [], "");
    started[0]!.reply("[]");
    await waitOut(LEFTOVER_CONFIRM_MS);
    await p;
    await expect(stopAllCliCalls()).resolves.toBeUndefined();
  });

  it("没有在跑的调用:马上完成", async () => {
    await expect(stopAllCliCalls()).resolves.toBeUndefined();
  });
});

describe("取消一轮 CLI 分析", () => {
  it("进程没了之前:仍算在跑,手动和批量都起不来,不说已取消;没了之后才行", async () => {
    const { s, ownership, sent } = setup();
    ownership.begin(["m1"]);
    const batch = s.run(input(), {} as never);
    await nth(0);
    let settled = false;
    const cancel = s.cancel("m1", true).then(() => (settled = true));
    await tick();
    expect(await s.isRunning("m1")).toBe(true);
    expect((await s.getState("m1")).running).toBe(true);
    expect(await s.run(input())).toBe(false);
    expect(await s.run(input(), {} as never)).toBe(false);
    expect(sent()).not.toContain("cancelled");
    expect(settled).toBe(false);

    started[0]!.gone();
    await cancel;
    await batch;
    expect(sent().filter((c) => c === "cancelled")).toHaveLength(1);
    expect(await s.isRunning("m1")).toBe(false);
    const again = s.run(input());
    (await nth(1)).reply(JSON.stringify([finding]));
    expect(await again).toBe(true);
    expect(sent()).toContain("done");
    expect(started).toHaveLength(2);
  });

  it("点两次取消:只说一次已取消,也不放掉后来的一轮", async () => {
    const { s, sent } = setup();
    void s.run(input());
    await nth(0);
    const both = Promise.all([s.cancel("m1"), s.cancel("m1")]);
    started[0]!.gone();
    await both;
    expect(sent().filter((c) => c === "cancelled")).toHaveLength(1);
  });

  it("别的场不用等它", async () => {
    const { s } = setup();
    void s.run(input());
    await nth(0);
    void s.cancel("m1");
    const other = s.run(input({ matchId: "m2" }));
    (await nth(1)).reply("[]");
    expect(await other).toBe(true);
    started[0]!.gone();
  });

  it("自查那一步取消:带自己时限的调用也要等", async () => {
    const { s, sent } = setup({ aiSelfReview: true });
    const run = s.run(input());
    (await nth(0)).reply(JSON.stringify([finding]));
    const review = await nth(1);
    const cancel = s.cancel("m1");
    await tick();
    expect(review.kills).toBe(1);
    expect(await s.isRunning("m1")).toBe(true);
    expect(sent()).not.toContain("cancelled");
    review.gone();
    await cancel;
    await run;
    expect(sent()).toContain("cancelled");
    expect(sent()).not.toContain("done");
  });
});

describe("没能确认已停止", () => {
  const unstopped = async () => {
    vi.useFakeTimers();
    const h = setup();
    const first = h.s.run(input());
    await nth(0);
    const cancel = h.s.cancel("m1");
    await waitOut(STOP_CONFIRM_MS - 1);
    expect((await h.s.getState("m1")).running).toBe(true);
    expect(h.sent()).not.toContain("cancelled");
    await waitOut(1);
    await cancel;
    await first;
    return h;
  };
  const cancelled = (h: ReturnType<typeof setup>) =>
    h.emitted.filter((e) => e.ch === "cancelled").map((e) => e.p);

  it("等满时限:说没能确认;普通开始和批量都拒绝,再取消也不改变", async () => {
    const h = await unstopped();
    const state = await h.s.getState("m1");
    expect([state.running, state.unstopped]).toEqual([false, true]);
    expect(cancelled(h)).toEqual([{ matchId: "m1", unstopped: true }]);
    expect(await h.s.run(input())).toBe(false);
    expect(await h.s.run(input(), {} as never)).toBe(false);
    expect(await h.s.run(input({ evenIfUnstopped: true }), {} as never)).toBe(
      false,
    );
    await h.s.cancel("m1");
    expect((await h.s.getState("m1")).unstopped).toBe(true);
    expect(cancelled(h)).toHaveLength(1);
    expect(started).toHaveLength(1);
    expect(started[0]!.kills).toBe(1);
  });

  it("后来还是结束了:自动放开,并再说一次", async () => {
    const h = await unstopped();
    started[0]!.gone();
    await waitOut(0);
    expect((await h.s.getState("m1")).unstopped).toBeUndefined();
    expect(cancelled(h)[1]).toEqual({ matchId: "m1" });
    const again = h.s.run(input());
    (await nth(1)).reply(JSON.stringify([finding]));
    expect(await again).toBe(true);
  });

  it("用户仍要重新分析:开新的一轮;旧调用迟到的回答丢弃,也不放掉新的一轮", async () => {
    const h = await unstopped();
    const again = h.s.run(input({ evenIfUnstopped: true }));
    await nth(1);
    expect((await h.s.getState("m1")).unstopped).toBeUndefined();
    started[0]!.reply(JSON.stringify([{ ...finding, title: "OLD" }]));
    await waitOut(0);
    expect(h.sent()).not.toContain("done");
    expect(cancelled(h)).toHaveLength(1);
    expect(await h.s.isRunning("m1")).toBe(true);
    started[1]!.reply(JSON.stringify([{ ...finding, title: "NEW" }]));
    expect(await again).toBe(true);
    const done = h.emitted.filter((e) => e.ch === "done");
    expect(done.map((e) => e.p.result.findings[0].title)).toEqual(["NEW"]);
    expect((await h.s.getState("m1")).unstopped).toBeUndefined();
  });

  it("仍要重新分析的那一轮自己正常结束:不再提旧的", async () => {
    const h = await unstopped();
    const again = h.s.run(input({ evenIfUnstopped: true }));
    (await nth(1)).reply("[]");
    await again;
    expect((await h.s.getState("m1")).unstopped).toBeUndefined();
  });

  it("超时的一轮杀不掉:先报超时,再说没能确认", async () => {
    vi.useFakeTimers();
    const h = setup();
    const run = h.s.run(input());
    await nth(0);
    await waitOut(300_000 + STOP_CONFIRM_MS);
    expect(await run).toBe(true);
    expect(h.emitted.find((e) => e.ch === "error")!.p.code).toBe("timeout");
    expect(cancelled(h)).toEqual([{ matchId: "m1", unstopped: true }]);
    expect((await h.s.getState("m1")).unstopped).toBe(true);
    expect(started).toHaveLength(1); // no fallback beside it
  });
});

// 第 6 轮复审 #1:启动器退了、管道也关了,可进程组里还有成员
describe("留下了工作进程", () => {
  const ended = async (h: ReturnType<typeof setup>, how: () => void) => {
    vi.useFakeTimers();
    const run = h.s.run(input());
    await nth(0);
    cli.left = true;
    how();
    await waitOut(LEFTOVER_CONFIRM_MS - 1);
    expect(h.sent()).not.toContain("done");
    await waitOut(1);
    expect(await run).toBe(true);
    expect(started).toHaveLength(1);
    expect((await h.s.getState("m1")).unstopped).toBe(true);
    expect(await h.s.run(input(), {} as never)).toBe(false);
    // it ends after all: the next look finds it, and the match is free
    cli.left = false;
    await waitOut(2_000);
    expect((await h.s.getState("m1")).unstopped).toBeUndefined();
    expect(h.emitted.at(-1)).toEqual({
      ch: "cancelled",
      p: { matchId: "m1" },
    });
  };
  const done = (h: ReturnType<typeof setup>) =>
    h.emitted.find((e) => e.ch === "done")?.p.result;

  it("正常退出、什么都没答:不自动再问一次", async () => {
    const h = setup();
    await ended(h, () => started[0]!.gone(0));
    expect(done(h)!.fallbackReason).toBe("bad-json");
  });

  it("正常退出、答好了:结果照出", async () => {
    const h = setup();
    await ended(h, () => started[0]!.reply(JSON.stringify([finding])));
    expect(done(h)!.findings).toHaveLength(1);
  });

  it("出错退出:报错,不再起一次", async () => {
    const h = setup();
    await ended(h, () => started[0]!.gone(1));
    expect(h.sent()).toContain("error");
  });

  it("马上就跟着退了:等到它退,照旧重试,也不说没能确认", async () => {
    vi.useFakeTimers();
    const h = setup();
    const run = h.s.run(input());
    await nth(0);
    cli.left = true;
    started[0]!.gone(0);
    await waitOut(LEFTOVER_CONFIRM_MS / 2);
    expect(started).toHaveLength(1);
    cli.left = false;
    await waitOut(LEFTOVER_CONFIRM_MS / 2 - 1);
    (await nth(1)).reply(JSON.stringify([finding]));
    expect(await run).toBe(true);
    expect(h.sent()).not.toContain("cancelled");
    expect(done(h)!.findings).toHaveLength(1);
  });

  it("出错退出、它马上也跟着退了:老版本回退照旧", async () => {
    vi.useFakeTimers();
    const h = setup();
    const run = h.s.run(input());
    await nth(0);
    cli.left = true;
    started[0]!.gone(1);
    await waitOut(10);
    cli.left = false;
    await waitOut(LEFTOVER_CONFIRM_MS / 2);
    const old = await nth(1); // an old version answers in plain text
    old.stdout.emit("data", Buffer.from(JSON.stringify([finding])));
    old.gone(0);
    expect(await run).toBe(true);
    expect(done(h)!.findings).toHaveLength(1);
  });

  it("取消在等的时候管道关了:工作进程还在,就仍是没能确认", async () => {
    vi.useFakeTimers();
    const h = setup();
    const run = h.s.run(input());
    await nth(0);
    cli.left = true;
    started[0]!.exitCode = 0;
    started[0]!.emit("exit", 0); // before the cancel
    const cancel = h.s.cancel("m1");
    await waitOut(100);
    started[0]!.emit("close", 0);
    await waitOut(STOP_CONFIRM_MS - 101);
    expect(h.sent()).not.toContain("cancelled");
    await waitOut(1);
    await cancel;
    await run;
    expect(h.emitted.at(-1)!.p).toEqual({ matchId: "m1", unstopped: true });
    expect(await h.s.run(input(), {} as never)).toBe(false);
  });

  it("退出时组里已经没人:以后不再问那个组号(它可能是别人的了)", async () => {
    const { signal } = new AbortController();
    const p = defaultRun("x", [], "", { signal });
    started[0]!.emit("exit", 0);
    cli.left = true;
    started[0]!.emit("close", 0);
    expect(cliCallsEnding([signal])).toBeNull();
    await p;
  });
});

it("自查超时:它的进程没了才出结果,不和下一轮叠在一起", async () => {
  const { s, sent } = setup({ aiSelfReview: true });
  const run = s.run(input());
  (await nth(0)).reply(JSON.stringify([finding]));
  vi.useFakeTimers();
  try {
    const review = await nth(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(review.kills).toBe(1);
    expect(sent()).not.toContain("done");
    review.gone();
    await run;
  } finally {
    vi.useRealTimers();
  }
  expect(sent()).toContain("done");
});

it("改一句的调用写个没完:印出来的文字超过 4096 就停,不等它答完", async () => {
  const { s } = setup();
  const run = s.run(input());
  const explanation =
    "At {{t}}s you were low. You died because you lost the trade. Check your positioning.";
  (await nth(0)).reply(JSON.stringify([{ ...finding, explanation }]));
  const repair = await nth(1);
  const line = (text: string) =>
    JSON.stringify({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text },
      },
    }) + "\n";
  repair.say(line("x".repeat(4_000)));
  await tick();
  expect(repair.kills).toBe(0);
  repair.say(line("x".repeat(97)));
  await vi.waitFor(() => expect(repair.kills).toBe(1));
  repair.gone();
  await run;
});

it("改一句的调用超时又停不下来:不接着开自查,结果照出,也说没能确认", async () => {
  const { s, sent } = setup({ aiSelfReview: true });
  const [first] = input().candidates;
  const run = s.run(
    input({ candidates: [first, { ...first, id: "death:a:40" }] }),
  );
  const broken = {
    ...finding,
    eventIds: ["death:a:40"],
    explanation:
      "At {{t}}s you were low. You died because you lost the trade. Check your positioning.",
  };
  vi.useFakeTimers();
  // the good one is left for the review to read
  (await nth(0)).reply(JSON.stringify([finding, broken]));
  await nth(1); // the one-sentence repair
  await waitOut(60_000 + STOP_CONFIRM_MS);
  expect(await run).toBe(true);
  expect(started).toHaveLength(2);
  expect(sent().slice(-2).sort()).toEqual(["cancelled", "done"]);
  expect((await s.getState("m1")).unstopped).toBe(true);
});

describe("深挖", () => {
  const pack = {
    findingIndex: 0,
    anchorFrom: 100,
    anchorTo: 150,
    items: [
      {
        key: "p1",
        kind: "cc",
        t: 128,
        label: "Fear",
        unitNames: ["Healer-R"],
        facts: { t: "128", spell: "Fear" },
      },
    ],
    facts: { "p1.t": "128", "p1.spell": "Fear" },
  };
  async function diving() {
    const h = setup();
    const first = h.s.run(input());
    (await nth(0)).reply(JSON.stringify([finding]));
    await first;
    const dive = h.s.deepen({
      contentLang: "zh",
      matchId: "m1",
      findings: h.emitted.find((e) => e.ch === "done")!.p.result.findings,
      packs: [pack],
      spec: "Frost Mage",
    } as never);
    return { ...h, dive, cli: await nth(1) };
  }

  it("手动重新分析顶掉深挖:等深挖的进程没了才起自己的", async () => {
    const h = await diving();
    const run = h.s.run(input());
    await tick();
    expect(h.cli.kills).toBe(1);
    expect(started).toHaveLength(2);
    h.cli.gone();
    (await nth(2)).reply(JSON.stringify([finding]));
    expect(await run).toBe(true);
    await h.dive;
  });

  it("还在等时又取消:仍要等到深挖的进程没了,才能再开始", async () => {
    const h = await diving();
    const run = h.s.run(input());
    await tick();
    const cancel = h.s.cancel("m1");
    await run;
    expect(await h.s.isRunning("m1")).toBe(true);
    expect(h.sent()).not.toContain("cancelled");
    h.cli.gone();
    await cancel;
    expect(h.sent()).toContain("cancelled");
    expect(await h.s.isRunning("m1")).toBe(false);
    expect(started).toHaveLength(2); // the round it stopped never asked
  });

  it("深挖停不下来:不自动开新的一轮,等用户决定", async () => {
    const h = await diving();
    vi.useFakeTimers();
    const run = h.s.run(input());
    await waitOut();
    expect(await run).toBe(true);
    expect(started).toHaveLength(2);
    const state = await h.s.getState("m1");
    expect([state.running, state.unstopped]).toEqual([false, true]);
    const again = h.s.run(input({ evenIfUnstopped: true }));
    (await nth(2)).reply("[]");
    expect(await again).toBe(true);
  });

  it("等的时候被取消的一轮没有候选:也不出结果", async () => {
    const h = await diving();
    const before = h.sent().filter((c) => c === "done").length;
    const run = h.s.run(input({ candidates: [] }));
    await tick();
    const cancel = h.s.cancel("m1");
    await run;
    h.cli.gone();
    await cancel;
    expect(h.sent().filter((c) => c === "done")).toHaveLength(before);
  });

  it("存着的模型已经退役:不拿默认模型去深挖它的槽", async () => {
    const h = setup();
    const dir = join(h.matchesDir, "m1");
    mkdirSync(dir, { recursive: true });
    const first = h.s.run(input());
    (await nth(0)).reply(JSON.stringify([finding]));
    await first;
    const { readFileSync } = await import("node:fs");
    const path = join(dir, "analysis-v2.zh.json");
    const doc = JSON.parse(readFileSync(path, "utf-8"));
    const key = doc.lastSlotKey;
    doc.lastSlotKey = "claudeCli:claude-retired-1";
    doc.slots = { [doc.lastSlotKey]: doc.slots[key] };
    writeFileSync(path, JSON.stringify(doc));
    await h.s.deepen({
      contentLang: "zh",
      matchId: "m1",
      findings: h.emitted.find((e) => e.ch === "done")!.p.result.findings,
      packs: [pack],
      spec: "Frost Mage",
    } as never);
    expect(started).toHaveLength(1);
    const after = JSON.parse(readFileSync(path, "utf-8"));
    expect(after.slots["claudeCli:claude-retired-1"].result.deepened).toBe(
      true, // asked once, not on every visit
    );
  });
});

it("一轮还没进自己的错误处理就出错:发这一场的错误,原因进诊断记录,对局放开", async () => {
  const emitted: unknown[] = [];
  const s = createAnalysisService({
    getSettings: () => {
      throw new Error("settings are broken");
    },
    matchesDir: mkdtempSync(join(tmpdir(), "gl-clistop-")),
    emit: (ch, p) => emitted.push({ ch, p: p as SentPayload }),
  });
  expect(await s.run(input())).toBe(true);
  expect(emitted).toEqual([
    {
      ch: "gladlog:analysis:error",
      p: { matchId: "m1", code: "unknown", message: expect.any(String) },
    },
  ]);
  expect(listAiDebug()[0]!.raw).toContain("settings are broken");
  expect(await s.isRunning("m1")).toBe(false);
});

it("启动失败的说明用界面语言", async () => {
  const { publicAiError } = await import("./aiErrors");
  const emitted: Array<{ ch: string; p: SentPayload }> = [];
  let broken = false;
  const s = createAnalysisService({
    getSettings: () => ({
      anthropicApiKey: null,
      wowDirectory: null,
      language: "en" as const,
      aiBackend: "claudeCli" as const,
      get aiSelfReview(): boolean {
        if (broken) throw new Error("x");
        return false;
      },
    }),
    matchesDir: mkdtempSync(join(tmpdir(), "gl-clistop-")),
    emit: (ch, p) => emitted.push({ ch, p: p as SentPayload }),
  });
  broken = true;
  await s.run(input());
  expect(emitted.map((e) => e.p.message)).toEqual([
    publicAiError(new Error("x"), "claudeCli", "en").message,
  ]);
});

it("历史槽里有一格是 null:查询照常,坏的那格不列出来", async () => {
  const { s, matchesDir } = setup();
  const run = s.run(input());
  (await nth(0)).reply(JSON.stringify([finding]));
  await run;
  const { readFileSync } = await import("node:fs");
  const path = join(matchesDir, "m1", "analysis-v2.zh.json");
  const doc = JSON.parse(readFileSync(path, "utf-8"));
  doc.slots["agy:old"] = null;
  writeFileSync(path, JSON.stringify(doc));
  const state = await s.getState("m1");
  expect(state.slots.map((x) => x.key)).toEqual([doc.lastSlotKey]);
  expect(state.cached?.findings).toHaveLength(1);
});

// 第 7 轮复审:一次调用正常答完、组里还留着工作进程。两件事对所有会存结果的
// 功能都一样:不自动再起第二次付费调用;这时退出应用,答好的结果先存上再退。
describe("答好了、留下了工作进程:每一种会存结果的功能", () => {
  const cc = {
    key: "p1",
    kind: "cc",
    t: 40,
    label: "Fear",
    unitNames: ["O-R"],
    facts: { t: "40", spell: "Fear" },
  };
  const pack = {
    findingIndex: 0,
    anchorFrom: 30,
    anchorTo: 60,
    items: [cc],
    facts: { "p1.t": "40", "p1.spell": "Fear" },
  };
  const dive = (deepDive: string) =>
    JSON.stringify([
      { findingIndex: 0, title: "控制窗口", deepDive, citedKeys: ["p1"] },
    ]);
  const settings = {
    anthropicApiKey: null,
    wowDirectory: null,
    aiBackend: "claudeCli" as const,
    aiBackendCommand: "/fake/claude",
    aiBackendCommands: { claudeCli: "/fake/claude" },
    language: "zh" as const,
  };
  const cell = {
    spec: "Discipline Priest",
    bracket: "3v3",
    archetype: "hybrid",
    buildGroup: "*",
    sampleN: 40,
    insufficient: false,
    metrics: { offensiveIndex: { p10: 0.2, p50: 0.49, p90: 0.7, n: 40 } },
    exemplarCrises: [],
  };
  /** The last window is closed: whatever is sent to it throws. */
  let closed = false;
  beforeEach(() => {
    closed = false;
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.mocked(console.warn).mockRestore());
  const deps = (dir: string) => ({
    getSettings: () => settings,
    matchesDir: dir,
    emit: () => {
      if (closed) throw new TypeError("Object has been destroyed");
    },
  });
  it("旧参照和旧存档都没有指标版本时，对照待更新，一轮分析仍启动并落盘", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-legacy-"));
    mkdirSync(join(dir, "m1"));
    const wowPatchVersion = "12.1.0.68629";
    writeFileSync(
      join(dir, "m1/compare.json"),
      JSON.stringify({
        corpusVersion: wowPatchVersion,
        promptVersion: COMPARE_PROMPT_VERSION,
        language: "zh",
        createdAt: Date.now(),
        result: {
          cellMeta: { ...cell, fellBackTo: null },
          verifiedComparison: { dims: [], facts: {} },
          droppedReason: null,
          report: "old",
        },
      }),
    );
    const compare = createCompareService({
      ...deps(dir),
      loadCorpus: () => ({
        wowPatchVersion,
        builtAt: "old",
        sourceFloor: 2300,
        buildGroups: {},
        cells: [cell],
      }),
      gameBuild: () => wowPatchVersion,
    });
    expect(await compare.getCached("m1")).toBeNull();
    // StructuredAnalysisPanel starts comparison without waiting for it.
    const comparison = compare.run({
      matchId: "m1",
      healerMetrics: { offensiveIndex: 0.31 },
      spec: cell.spec,
      talents: [],
      bracket: "3v3",
      archetype: "hybrid",
      wowBuild: wowPatchVersion,
    });
    const analysis = createAnalysisService(deps(dir));
    const run = analysis.run(input());
    (await nth(0)).reply(JSON.stringify([finding]));
    await Promise.all([comparison, run]);
    expect(started).toHaveLength(1);
    expect(await compare.getState("m1")).toMatchObject({
      phase: "done",
      result: {
        droppedReason: "NO_DIMS",
        verifiedComparison: {
          dims: [],
          pending: [{ key: "offensiveIndex", at: 0 }],
        },
      },
    });
    expect((await createAnalysisService(deps(dir)).getState("m1")).cached?.findings).toHaveLength(1);
  });

  type Kind = {
    /** Up to its model call. */
    ask(dir: string): Promise<unknown>;
    file: string;
    good: string;
    /** An answer that makes it ask again, when it has one. */
    bad?: string;
  };
  const kinds: Record<string, Kind> = {
    一轮分析: {
      ask: (dir) => createAnalysisService(deps(dir)).run(input()),
      file: "m1/analysis-v2.zh.json",
      good: JSON.stringify([
        { ...finding, explanation: `${finding.explanation} SAVED.` },
      ]),
      bad: "not json",
    },
    深挖: {
      ask: async (dir) => {
        const s = createAnalysisService(deps(dir));
        const first = s.run(input());
        (await nth(0)).reply(JSON.stringify([finding]));
        await first;
        started.length = 0;
        const { slots, lastSlotKey } = JSON.parse(
          readFileSync(join(dir, "m1/analysis-v2.zh.json"), "utf8"),
        );
        const { findings } = slots[lastSlotKey].result;
        return s.deepen({
          contentLang: "zh",
          matchId: "m1",
          findings,
          packs: [pack],
          spec: "Frost Mage",
        } as never);
      },
      file: "m1/analysis-v2.zh.json",
      good: dive("At {{p1.t}}s you ate {{p1.spell}}. SAVED."),
      bad: dive("You ate Fear at 40s."),
    },
    窗口分析: {
      ask: (dir) =>
        createAnalysisService(deps(dir)).analyzeWindow({
          contentLang: "zh",
          matchId: "m1",
          fromS: 30,
          toS: 60,
          pack,
          kind: "survival",
          spec: "Holy Paladin",
          ownerName: "O-Realm",
        } as never),
      file: "m1/windowAnalysis.zh.json",
      good: dive("At {{p1.t}}s you ate {{p1.spell}}. SAVED."),
      bad: dive("You ate Fear at 40s."),
    },
    同段位对比: {
      ask: (dir) =>
        createCompareService({
          ...deps(dir),
          loadCorpus: () =>
            ({
              metricRevisions: METRIC_REVISIONS,
              wowPatchVersion: "12.1.0.68629",
              buildGroups: {},
              cells: [cell],
            }) as never,
          gameBuild: () => "12.1.0.68629",
        }).run({
          matchId: "m1",
          healerMetrics: { offensiveIndex: 0.31 },
          spec: "Discipline Priest",
          talents: [],
          bracket: "3v3",
          archetype: "hybrid",
          wowBuild: "12.1.0.68629",
        } as never),
      file: "m1/compare.json",
      good: "You hit {{offensiveIndex}}. SAVED.",
      bad: "You hit 83% of it.",
    },
    教练: {
      ask: (dir) => coachAsk(dir),
      file: "coach/c.json",
      good: "SAVED.",
    },
  };
  /** Resolves when the question is over, or stays as it is for the next start. */
  function coachAsk(dir: string): Promise<unknown> {
    let over = () => {};
    const done = new Promise<void>((r) => (over = r));
    const coach = createGlobalCoach({
      getSettings: () => ({ ...settings, anthropicApiKey: null }) as never,
      matchesDir: dir,
      matches: () => [{ id: "m1", startTime: 1 }],
      dirOf: (id) => join(dir, id),
      store: {
        list: () => [],
        get: () => null,
        remove: () => {},
        save: (c) => {
          mkdirSync(join(dir, "coach"), { recursive: true });
          writeFileSync(join(dir, "coach/c.json"), JSON.stringify(c));
        },
      },
      db: {
        open: async () => ({
          ledger: { rounds: [], players: [], me: [] },
          coverage: { matches: 1, rounds: 1, logMatches: 1, missing: 0 },
          schema: "",
        }),
        query: async () => ({ columns: [], rows: [], total: 0 }),
      } as never,
      log: () => {},
      onProgress: () => {},
      onChange: (c) => {
        if (c.turns[0]!.status !== "pending") over();
      },
    });
    void coach.ask({ id: null, question: "问", scope: { kind: "all" } });
    // closing: the question stays as stored, and nobody is told
    const closing = setInterval(() => {
      if (aiQuitting()) over();
    }, 20);
    return done.finally(() => clearInterval(closing));
  }
  async function answered(kind: Kind, text: string) {
    const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
    mkdirSync(join(dir, "m1"));
    const over = kind.ask(dir);
    let cliCall!: IFakeCli;
    await vi.waitFor(() => {
      cliCall = started.at(-1)!;
      expect(cliCall?.exitCode).toBeNull();
    });
    cli.left = true;
    cliCall.reply(text);
    return { over, saved: () => readFileSync(join(dir, kind.file), "utf8") };
  }

  it.each(Object.entries(kinds))(
    "%s:这时退出,结果先存上,不等满确认的时间",
    async (_n, kind) => {
      const { over, saved } = await answered(kind, kind.good);
      await tick();
      closed = true;
      const from = Date.now();
      await stopAllAiActivity();
      expect(Date.now() - from).toBeLessThan(LEFTOVER_CONFIRM_MS / 2);
      expect(saved()).toContain("SAVED");
      await over;
    },
  );

  /** Started, and not over. */
  async function asked(kind: Kind) {
    const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
    mkdirSync(join(dir, "m1"));
    const over = kind.ask(dir);
    await vi.waitFor(() => expect(started.at(-1)?.exitCode).toBeNull());
    const file = join(dir, kind.file);
    const read = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
    return { over, child: started.at(-1)!, read };
  }

  it.each(Object.entries(kinds))(
    "%s:答完了、过一会儿才退,期间退出应用:照平时那样存",
    async (_n, kind) => {
      const { over, child, read } = await asked(kind);
      child.answer(kind.good);
      closed = true;
      const quit = stopAllAiActivity();
      setTimeout(() => child.gone(0), 30);
      await quit;
      expect(child.kills).toBe(0);
      expect(read()).toContain("SAVED");
      await over;
    },
  );

  // 上一条 result 是旧的或下属的,新的那条还没印完:都不是答案
  it.each(Object.entries(kinds))(
    "%s:印了答案、一直不退:不存",
    async (_n, kind) => {
      const { over, child, read } = await asked(kind);
      vi.useFakeTimers();
      child.say(
        JSON.stringify({
          type: "result",
          parent_tool_use_id: "t1",
          result: kind.good,
        }) + "\n",
      );
      child.answer(kind.good);
      child.say('{"type":"result","result":"');
      closed = true;
      const quit = stopAllAiActivity();
      await vi.advanceTimersByTimeAsync(QUIT_GRACE_MS);
      expect(child.kills).toBe(1);
      child.gone(1); // what taskkill leaves
      await quit;
      await over.catch(() => {});
      expect(read()).not.toContain("SAVED");
    },
  );

  // 第 10 轮复审 #3:正常结束,最后印的却不是答案
  const result = (text: string, more = {}) =>
    JSON.stringify({ type: "result", result: text, ...more }) + "\n";
  const typing = (text: string) =>
    JSON.stringify({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text },
      },
    }) + "\n";
  describe.each(Object.entries(kinds))(
    "%s:正常结束时哪一条算答案",
    (_n, kind) => {
      const print = async (text: string) => {
        started.length = 0;
        const { over, child, read } = await asked(kind);
        child.say(text);
        child.gone(0);
        await over.catch(() => {});
        return read();
      };

      it("后面有下属的 result、前面有正文之前的话:存的都是顶层那条", async () => {
        const under = result("SUBORDINATE", { parent_tool_use_id: "t1" });
        expect(await print(result(kind.good) + under)).toContain("SAVED");
        const saved = await print(typing("Checking...") + result(kind.good));
        expect(saved).toContain("SAVED");
        expect(saved).not.toContain("Checking");
      });

      it("之后又来一条没印完的:旧的那条不存,也不再问一次", async () => {
        const { over, child, read } = await asked(kind);
        const n = started.length;
        child.say(result(kind.good) + '{"type":"result","result":"Only tra');
        child.gone(0);
        await over.catch(() => {});
        expect(read()).not.toContain("SAVED");
        expect(started).toHaveLength(n);
      });

      // 第 11 轮复审 P1:教练对话把 `{"typ` 存成了一条回答
      it.each(['{"typ', '{"result":"half","type":"res'])(
        "只印了 %s:不存,也不再问一次",
        async (cut) => {
          const { over, child, read } = await asked(kind);
          const n = started.length;
          child.say(cut);
          child.gone(0);
          await over.catch(() => {});
          expect(read()).not.toContain(JSON.stringify(cut).slice(1, -1));
          expect(started).toHaveLength(n);
        },
      );
    },
  );

  // 第 10 轮复审 #1:宽限里正常完成的一次调用,后面顺带发起的付费请求
  describe("宽限里答完,顺带的那一次不再发起,也不留下「做过了」", () => {
    const quitDuring = async (over: Promise<unknown>, answer: string) => {
      const child = started.at(-1)!;
      const quit = stopAllAiActivity();
      child.reply(answer);
      await quit;
      await over;
    };
    /** A match on disk: without its meta.json no ledger row is written. */
    const played = (matchesDir: string, id: string) => {
      mkdirSync(join(matchesDir, id), { recursive: true });
      writeFileSync(
        join(matchesDir, id, "meta.json"),
        JSON.stringify({ id, startTime: 1, result: "loss", teams: [] }),
      );
    };
    const slot = (dir: string) => {
      const { slots, lastSlotKey } = JSON.parse(
        readFileSync(join(dir, "m1/analysis-v2.zh.json"), "utf8"),
      );
      return slots[lastSlotKey].result;
    };

    it("第 20 场记进台账:不去提炼规律,规律文件也不动;下次记一场时补上", async () => {
      const fetched = vi.fn(async () => new Response("no", { status: 500 }));
      vi.stubGlobal("fetch", fetched);
      const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
      const api = {
        ...settings,
        aiBackend: "deepseek" as const,
        deepseekApiKey: "sk-x",
      };
      const learningDir = join(dir, "learning");
      const matchesDir = join(dir, "matches");
      mkdirSync(learningDir);
      mkdirSync(matchesDir);
      writeFileSync(join(learningDir, "backfill-done.json"), "{}");
      const rules = join(learningDir, "rules.json");
      const learning = createLearningService({
        ...deps(matchesDir),
        getSettings: () => api,
        learningDir,
      } as never);
      const record = (matchId: string) => {
        played(matchesDir, matchId);
        learning.recordAnalysis({
          matchId,
          findings: [finding] as never,
          candidates: input().candidates as never,
        });
      };
      for (let i = 0; i < 5; i++) record(`old${i}`); // the first rules
      await vi.waitFor(() => expect(existsSync(rules)).toBe(true));
      await vi.waitFor(async () =>
        expect((await learning.getState()).consolidating).toBe(false),
      );
      for (let i = 0; i < 9; i++) record(`new${i}`);
      const asked = fetched.mock.calls.length;
      expect(asked).toBe(1);
      played(matchesDir, "m1"); // the tenth since
      const before = readFileSync(rules, "utf8");

      const s = createAnalysisService({
        ...deps(matchesDir),
        getSettings: () => api,
        onFindings: (e) => learning.recordAnalysis(e),
      });
      const over = s.run(
        input({
          backendOverride: { backend: "claudeCli", model: "claude-sonnet-5" },
        }) as never,
      );
      await nth(0);
      await quitDuring(over, kinds["一轮分析"]!.good);
      await tick();
      expect(fetched).toHaveBeenCalledTimes(asked);
      expect(readFileSync(rules, "utf8")).toBe(before);

      __resetCliQuit(); // the next start
      record("next");
      await vi.waitFor(() => expect(fetched.mock.calls.length).toBe(asked + 1));
    });

    it("提炼的请求正在路上时退出:不当成提炼过", async () => {
      const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
      const learningDir = join(dir, "learning");
      mkdirSync(learningDir);
      mkdirSync(join(dir, "matches"));
      writeFileSync(join(learningDir, "backfill-done.json"), "{}");
      const learning = createLearningService({
        ...deps(join(dir, "matches")),
        learningDir,
      } as never);
      for (let i = 0; i < 5; i++) {
        played(join(dir, "matches"), `m${i}`);
        learning.recordAnalysis({
          matchId: `m${i}`,
          findings: [finding] as never,
          candidates: input().candidates as never,
        });
      }
      const child = await nth(0);
      const quit = stopAllAiActivity();
      child.gone(1);
      await quit;
      expect(existsSync(join(learningDir, "rules.json"))).toBe(false);
    });

    it("页面收到完成就去深挖:不发起,也不记成深挖过", async () => {
      const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
      mkdirSync(join(dir, "m1"));
      let dug: Promise<unknown> | undefined;
      const s: ReturnType<typeof createAnalysisService> = createAnalysisService(
        {
          ...deps(dir),
          emit: (ch, p) => {
            if (ch.endsWith(":done"))
              dug = s.deepen({
                contentLang: "zh",
                matchId: "m1",
                findings: (p as SentPayload).result.findings,
                packs: [pack],
                spec: "Frost Mage",
              } as never);
          },
        },
      );
      const over = s.run(input());
      await nth(0);
      await quitDuring(over, kinds["一轮分析"]!.good);
      await dug;
      expect(started).toHaveLength(1);
      expect(slot(dir).findings).toHaveLength(1);
      expect(slot(dir).deepened).toBeUndefined();
    });

    it("深挖到一半退出,被杀掉:不记成深挖过", async () => {
      const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
      mkdirSync(join(dir, "m1"));
      const over = kinds["深挖"]!.ask(dir);
      await vi.waitFor(() => expect(started.at(-1)?.exitCode).toBeNull());
      const child = started.at(-1)!;
      const quit = stopAllAiActivity();
      child.gone(1);
      await quit;
      await over;
      expect(slot(dir).deepened).toBeUndefined();
    });

    it.each(["深挖", "窗口分析"])(
      "%s:答案没过检查,补问被拒:不存成「没有发现」",
      async (name) => {
        const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
        mkdirSync(join(dir, "m1"));
        const over = kinds[name]!.ask(dir);
        await vi.waitFor(() => expect(started.at(-1)?.exitCode).toBeNull());
        const n = started.length;
        await quitDuring(over, kinds[name]!.bad!);
        expect(started).toHaveLength(n);
        if (name === "深挖") expect(slot(dir).deepened).toBeUndefined();
        else
          expect(existsSync(join(dir, "m1/windowAnalysis.zh.json"))).toBe(
            false,
          );
      },
    );
  });

  describe("codex 的答案文件", () => {
    const outFile = () => {
      const args = vi.mocked(spawn).mock.lastCall![1] as string[];
      return args[args.indexOf("-o") + 1]!;
    };
    const session = "00000000-0000-4000-8000-000000000000";
    const first = async () => {
      let out = "";
      const ask = { model: "m", max_tokens: 1, messages: [] };
      for await (const e of codexClientFactory({ cmd: "/c" }).stream(ask))
        out += e.delta ?? "";
      return out;
    };
    const resume = () =>
      continueCliChat({
        backend: "codex",
        cmd: "/c",
        sessionId: session,
        question: "问",
        model: "m",
      });

    it.each([
      ["第一次问", first],
      ["续聊", resume],
    ])("%s:写了一半时退出应用,不给;退了的照给", async (_n, ask) => {
      const half = ask().catch((e: Error) => e.message);
      const child = await nth(0);
      vi.useFakeTimers();
      writeFileSync(outFile(), "Only trade when");
      const quit = stopAllCliCalls();
      await vi.advanceTimersByTimeAsync(QUIT_GRACE_MS);
      child.gone();
      await quit;
      expect(await half).toBe("aborted");
      vi.useRealTimers();
      __resetCliQuit();
      const whole = ask();
      const next = await nth(1);
      writeFileSync(outFile(), "全文");
      next.gone(0);
      expect(await whole).toBe("全文");
    });

    // 第 10 轮复审 #2:启动器以 0 退、管道也关了,工作进程还在写那个文件
    describe.each([
      ["第一次问", first],
      ["续聊", resume],
    ])("%s:启动器退了、工作进程还在写", (_n, ask) => {
      const half = async () => {
        const call = asAiJob(ask)().then(
          (out) => out,
          (e: unknown) => e,
        );
        const child = await nth(0);
        vi.useFakeTimers();
        cli.left = true;
        writeFileSync(outFile(), "Only trade when");
        child.gone(0);
        return { call, file: outFile() };
      };
      const whole = (file: string) => {
        writeFileSync(file, "全文");
        cli.left = false;
      };

      it("平时:等它写完;到时限还在写就不给,也算可能还在跑", async () => {
        const a = await half();
        await waitOut(LEFTOVER_CONFIRM_MS * 3);
        whole(a.file);
        await waitOut(2_000);
        expect(await a.call).toBe("全文");
        vi.useRealTimers();
        started.length = 0;
        const b = await half();
        await waitOut();
        const e = await b.call;
        expect((e as Error).message).toContain("still be writing");
        expect(mayStillRun(e)).toBe(true);
        expect(existsSync(b.file)).toBe(false);
      });

      it("退出:宽限里写完的给;没写完的不给,宽限一完就退", async () => {
        const a = await half();
        await waitOut(5_000); // asked every 2 s by now
        const from = Date.now();
        let after = -1;
        void stopAllCliCalls().then(() => (after = Date.now() - from));
        await waitOut(1_010);
        whole(a.file);
        await waitOut(QUIT_GRACE_MS);
        expect(after).toBeGreaterThan(1_000);
        expect(after).toBeLessThan(1_200);
        expect(await a.call).toBe("全文");
        vi.useRealTimers();
        __resetCliQuit();
        started.length = 0;
        const b = await half();
        let ms = -1;
        const start = Date.now();
        void stopAllCliCalls().then(() => (ms = Date.now() - start));
        await waitOut(QUIT_GRACE_MS);
        expect(ms).toBe(QUIT_GRACE_MS);
        expect(await b.call).toBeInstanceOf(Error);
      });

      // 第 11 轮复审 P2:上一次问和截止之间写完的
      it("时限前最后一刻写完的:平时、退出时都给", async () => {
        const a = await half();
        await waitOut(STOP_CONFIRM_MS - 10);
        whole(a.file);
        await waitOut(10);
        expect(await a.call).toBe("全文");
        vi.useRealTimers();
        started.length = 0;
        const b = await half();
        const quit = stopAllCliCalls();
        await waitOut(QUIT_GRACE_MS - 10);
        whole(b.file);
        await waitOut(10);
        await quit;
        expect(await b.call).toBe("全文");
      });

      it("用户取消的、留下了工作进程:退出时不等它", async () => {
        const ac = new AbortController();
        const call = asAiJob(() =>
          defaultRun("codex", [], "", {
            signal: ac.signal,
            answerInFile: true,
          }),
        )().catch((e: Error) => e.message);
        const child = started.at(-1)!;
        ac.abort();
        cli.left = true;
        child.gone(0);
        const from = Date.now();
        await stopAllCliCalls();
        expect(Date.now() - from).toBeLessThan(QUIT_GRACE_MS / 2);
        expect(await call).toBe("aborted");
      });
    });

    it("每次调用一个没人用过的路径:重启后进程号和序号相同也碰不到旧文件", async () => {
      const seen = new Set<string>();
      for (const ask of [first, first, resume, resume]) {
        const n = started.length;
        const call = ask();
        const child = await nth(n);
        expect(outFile()).toMatch(
          /gladlog-codex-[0-9a-f]{8}-[0-9a-f-]{27}\.txt$/,
        );
        expect(existsSync(outFile())).toBe(false);
        seen.add(outFile());
        child.gone(0);
        await call;
      }
      expect(seen.size).toBe(4);
    });
  });

  it("用户取消时答案已经到了:照样丢掉,原来的结果不动", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
    mkdirSync(join(dir, "m1"));
    const s = createAnalysisService(deps(dir));
    const run = s.run(input());
    const child = await nth(0);
    child.answer(kinds["一轮分析"]!.good);
    const cancel = s.cancel("m1");
    child.gone();
    await Promise.all([run, cancel]);
    expect(existsSync(join(dir, "m1/analysis-v2.zh.json"))).toBe(false);
  });

  it.each(Object.entries(kinds).filter(([, k]) => k.bad))(
    "%s:答案没过检查,也不自动再问一次;没留下进程的照旧再问",
    async (_n, kind) => {
      const { over } = await answered(kind, kind.bad!);
      await over;
      expect(started).toHaveLength(1);

      started.length = 0;
      cli.left = false;
      const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
      mkdirSync(join(dir, "m1"));
      const plain = kind.ask(dir);
      await vi.waitFor(() => expect(started.at(-1)?.exitCode).toBeNull());
      started.at(-1)!.reply(kind.bad!);
      (await nth(1)).reply(kind.good);
      await plain;
      expect(readFileSync(join(dir, kind.file), "utf8")).toContain("SAVED");
    },
  );

  it("同段位对比没再问:照「没过核对」出数字,不当成出错", async () => {
    const { over, saved } = await answered(
      kinds["同段位对比"]!,
      "You hit 83% of it.",
    );
    await over;
    expect(JSON.parse(saved()).result.droppedReason).toBe("CLAIM_CHECK_FAILED");
  });

  describe("对比的取消(批量用)", () => {
    const service = () => {
      const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
      const ownership = createBatchOwnership();
      ownership.begin(["m1"]);
      const s = createCompareService({
        ownership,
        ...deps(dir),
        loadCorpus: () =>
          ({
            metricRevisions: METRIC_REVISIONS,
            wowPatchVersion: "12.1.0.68629",
            buildGroups: {},
            cells: [cell],
          }) as never,
        gameBuild: () => "12.1.0.68629",
      });
      const ask = (batch?: { id: number; again: boolean }) =>
        s.run(
          {
            matchId: "m1",
            healerMetrics: { offensiveIndex: 0.31 },
            spec: "Discipline Priest",
            talents: [],
            bracket: "3v3",
            archetype: "hybrid",
            wowBuild: "12.1.0.68629",
          },
          batch,
        );
      return { s, ask, ownership, file: join(dir, "m1/compare.json") };
    };
    const batch = { id: 1, again: false };

    it("杀掉进程;没了之前仍算在跑,批量再来的等着;没了之后才起", async () => {
      const { s, ask, ownership, file } = service();
      const run = ask(batch);
      const child = await nth(0);
      let over = false;
      const cancel = s.cancel("m1", true).then(() => (over = true));
      expect(child.kills).toBe(1);
      await tick();
      expect(over).toBe(false);
      expect((await s.getState("m1")).phase).toBe("running");
      const again = ask({ ...batch, id: ownership.begin(["m1"]) });
      await tick();
      expect(started).toHaveLength(1);
      child.reply("You hit {{offensiveIndex}}. LATE."); // it had answered
      await cancel;
      expect(await run).toBe("stopped");
      expect(existsSync(file)).toBe(false);

      (await nth(1)).reply("You hit {{offensiveIndex}}. SAVED.");
      expect(await again).toBe("saved");
      expect(readFileSync(file, "utf8")).toContain("SAVED");
    });

    it("杀不掉的:等满时限就放开;进程可能还在,批量不起,用户点的照起", async () => {
      vi.useFakeTimers();
      const { s, ask, ownership } = service();
      const run = ask(batch);
      await nth(0);
      const cancel = s.cancel("m1", true);
      await waitOut();
      await cancel;
      expect(await run).toBe("stopped");
      const next = { ...batch, id: ownership.begin(["m1"]) };
      expect(await ask(next)).toBe("unsaved");
      expect(started).toHaveLength(1);
      const mine = ask();
      await waitOut();
      expect(started).toHaveLength(2);
      started[1]!.reply("You hit {{offensiveIndex}}.");
      expect(await mine).toBe("saved");
      started[0]!.gone();
      await waitOut(0);
    });

    it("用户重新对比顶掉在跑的:等它的进程没了才起自己的", async () => {
      const { ask } = service();
      const first = ask(batch);
      const old = await nth(0);
      const mine = ask();
      await tick();
      expect(old.kills).toBe(1);
      expect(started).toHaveLength(1);
      old.gone();
      (await nth(1)).reply("You hit {{offensiveIndex}}.");
      expect(await mine).toBe("saved");
      expect(await first).toBe("saved"); // the batch waited for it
      expect(started).toHaveLength(2);
    });

    it("已经在退出:不发起,不存,也不说做好了", async () => {
      const { ask, file } = service();
      await stopAllAiActivity();
      expect(await ask(batch)).toBe("unsaved");
      expect(started).toHaveLength(0);
      expect(existsSync(file)).toBe(false);
    });
  });

  it.each([
    ["自动提炼时退出", false],
    ["整理旧场次时窗口就关了", true],
  ])("学到的规律:%s,也先存上", async (_n, closedFirst) => {
    closed = closedFirst;
    const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
    for (let i = 0; i < 20; i++) {
      const at = join(dir, "matches", `m${i}`);
      mkdirSync(at, { recursive: true });
      const startTime = 1_000_000 + i * 60_000;
      writeFileSync(
        join(at, "meta.json"),
        JSON.stringify({ id: `m${i}`, startTime, result: "loss", teams: [] }),
      );
      writeFileSync(
        join(at, "analysis-v2.zh.json"),
        JSON.stringify({
          schemaVersion: 1,
          promptVersion: 7,
          language: "zh",
          createdAt: startTime,
          result: { findings: [finding], dropped: 0, hadNarration: true },
        }),
      );
    }
    const s = createLearningService({
      ...deps(join(dir, "matches")),
      learningDir: join(dir, "learning"),
    } as never);
    s.init();
    const call = await nth(0);
    cli.left = true;
    call.reply(
      JSON.stringify([
        {
          patternId: "cat:survival",
          description: "近 {{windowMatches}} 场里 {{hits}} 场。SAVED",
          advice: "留意。",
        },
      ]),
    );
    await tick();
    closed = true;
    await stopAllAiActivity();
    expect(JSON.stringify(await s.getRules())).toContain("SAVED");
  });

  // 第 8 轮复审 #1:窗口关了,主进程还在做完手上的
  it.each(Object.entries(kinds))(
    "%s:窗口关着时答完,照样存上,这一场也放开",
    async (_n, kind) => {
      const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
      mkdirSync(join(dir, "m1"));
      const over = kind.ask(dir);
      await vi.waitFor(() => expect(started.at(-1)?.exitCode).toBeNull());
      closed = true;
      started.at(-1)!.reply(kind.good);
      await over;
      expect(readFileSync(join(dir, kind.file), "utf8")).toContain("SAVED");
    },
  );

  it("窗口关着、留下的工作进程后来退了:这一场自动放开", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
    mkdirSync(join(dir, "m1"));
    const s = createAnalysisService(deps(dir));
    const run = s.run(input());
    const call = await nth(0);
    closed = true;
    cli.left = true;
    call.reply(JSON.stringify([finding]));
    await run;
    expect((await s.getState("m1")).unstopped).toBe(true);
    cli.left = false;
    await vi.waitFor(
      async () => expect((await s.getState("m1")).unstopped).toBeFalsy(),
      { timeout: 5_000 },
    );
  });

  it("发给页面的「完成」到的时候,结果已经在盘上,台账也记了", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-left-"));
    mkdirSync(join(dir, "m1"));
    const seen: string[] = [];
    const s = createAnalysisService({
      ...deps(dir),
      onFindings: () => void seen.push("ledger"),
      emit: (ch) => {
        if (!/:(done|cancelled)$/.test(ch)) return;
        seen.push(
          readFileSync(join(dir, "m1/analysis-v2.zh.json"), "utf8")
            ? ch.split(":").pop()!
            : "",
        );
      },
    });
    const run = s.run(input());
    const call = await nth(0);
    cli.left = true; // so the match is told to be unstopped, too
    call.reply(JSON.stringify([finding]));
    await run;
    expect(seen).toEqual(["ledger", "cancelled", "done"]);
  });

  it("退出以后不再问那个组还在不在", async () => {
    vi.useFakeTimers();
    const { signal } = new AbortController();
    const p = defaultRun("x", [], "", { signal });
    cli.left = true;
    started[0]!.reply("[]");
    await waitOut(10);
    void stopAllCliCalls();
    await p;
    cli.left = false;
    await waitOut(60_000);
    expect(cliCallsEnding([signal])).not.toBeNull(); // nobody asked any more
  });

  it("退出时还在跑的:自己出错退了就算完,组里还有人也不等、不再问", async () => {
    vi.useFakeTimers();
    const { signal } = new AbortController();
    const p = defaultRun("x", [], "", { signal }).catch((e) => e as Error);
    let ended = false;
    void p.then(() => (ended = true));
    void stopAllCliCalls();
    await waitOut(100);
    expect(ended).toBe(false); // still in the grace
    cli.left = true;
    started[0]!.gone();
    await waitOut(0);
    expect(((await p) as Error).message).toContain("exited 1");
    cli.left = false;
    await waitOut(60_000);
    expect(cliCallsEnding([signal])).not.toBeNull();
  });
});
