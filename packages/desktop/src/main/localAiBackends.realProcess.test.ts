import {
  chmodSync,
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

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { __letStrangersAsk } from "./aiQuit";
import { PROMPT_VERSION } from "../shared/promptVersion";
import { createAnalysisService } from "./analysis";
import { createCoachChatService } from "./coachChat";
import {
  __resetCliQuit,
  asAiJob,
  claudeCliClientFactory,
  cliCallsEnding,
  codexClientFactory,
  defaultRun,
  mayStillRun,
  QUIT_GRACE_MS,
  STOP_CONFIRM_MS,
  stopAllCliCalls,
  withVersionHint,
} from "./localAiBackends";

// these call the clients directly, on nobody's behalf
__letStrangersAsk(true);

// 真进程,什么都不假:启动器是一段 node,它再起一个一直活着的工作进程。在
// Windows 上跑的就是真的 taskkill —— 合入前的真机清单靠这个文件。

const isWin = process.platform === "win32";
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Nothing here is ever killed by its number, which may be somebody else's by
// then: a process of these tests stays while its own file is there, and never
// longer than a minute.
const files = mkdtempSync(join(tmpdir(), "gl-stay-"));
let test = 0;
const stay = (who: string) => {
  const file = join(files, `${test}-${who}`);
  writeFileSync(file, "");
  return `const until = Date.now() + 60000; setInterval(() => {
    if (Date.now() > until || !require("fs").existsSync(${JSON.stringify(file)})) process.exit(0);
  }, 20);`;
};
const end = (who: string) => rmSync(join(files, `${test}-${who}`));
beforeEach(() => void test++);
afterEach(() => {
  vi.useRealTimers();
  for (const f of readdirSync(files)) rmSync(join(files, f));
});
afterAll(() => rmSync(files, { recursive: true }));

const spawnWorker = (name: string, options: object) =>
  `const ${name} = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(stay(name))}], ${JSON.stringify(options)});`;
/** Prints its own and the worker's pid; then stays, or runs `then`. */
const launcher = (worker: object, then = stay("launcher")) => `
  ${spawnWorker("w", worker)}
  console.log(process.pid + " " + w.pid);
  ${then}`;

async function start(file: string, args: string[], signal?: AbortSignal) {
  let said!: (l: string) => void;
  const line = new Promise<string>((res) => (said = res));
  const call = defaultRun(file, args, "", { signal, onStdoutLine: said }).then(
    () => null,
    (e: Error) => e,
  );
  const [top, worker] = (await line).split(" ").map(Number) as [number, number];
  return { call, top, worker };
}
const node = (code: string, signal?: AbortSignal) =>
  start(process.execPath, ["-e", code], signal);
/** The code behind a `.cmd`, as npm installs one. */
const cmdShim = (code: string) => {
  const dir = mkdtempSync(join(tmpdir(), "gl-cmd-"));
  writeFileSync(join(dir, "cli.js"), code);
  writeFileSync(join(dir, "cli.cmd"), '@node "%~dp0\\cli.js" %*\r\n');
  return join(dir, "cli.cmd");
};
const exited = (pid: number) =>
  vi.waitFor(() => expect(alive(pid)).toBe(false), 5_000);

describe("取消一次真的调用", () => {
  it.each([
    ["用启动器的管道", "inherit"],
    ["管道是自己的", "ignore"],
  ])("启动器还在,工作进程%s:两个都没了", async (_n, stdio) => {
    const ac = new AbortController();
    const { call, top, worker } = await node(launcher({ stdio }), ac.signal);
    const from = Date.now();
    ac.abort();
    expect((await call)!.message).toBe("aborted");
    // the figure the Windows run is asked for
    console.info(`[realProcess] ${stdio}: over after ${Date.now() - from} ms`);
    await exited(top);
    await exited(worker);
    expect(cliCallsEnding([ac.signal])).toBeNull();
  });

  it.runIf(isWin)("经 npm 那样的 .cmd 外壳起来的,也一样", async () => {
    const ac = new AbortController();
    const { call, top, worker } = await start(
      cmdShim(launcher({ stdio: "inherit" })),
      [],
      ac.signal,
    );
    const from = Date.now();
    ac.abort();
    expect((await call)!.message).toBe("aborted");
    console.info(`[realProcess] .cmd: over after ${Date.now() - from} ms`);
    await exited(top);
    await exited(worker);
  });

  const unconfirmed = async (
    code: string,
    first?: (top: number) => unknown,
  ) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ac = new AbortController();
    const { call, top, worker } = await node(code, ac.signal);
    await first?.(top);
    ac.abort();
    const ending = cliCallsEnding([ac.signal])!;
    let over = false;
    void ending.over.then(() => (over = true));
    let settled = false;
    void call.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(STOP_CONFIRM_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await ending.confirmed).toBe(false);
    expect((await call)!.message).toBe("aborted");
    expect(alive(worker)).toBe(true);
    expect(over).toBe(false);
    end("w");
    // moves the faked clock too: the group is looked at again
    await vi.waitFor(
      () => expect(cliCallsEnding([ac.signal])).toBeNull(),
      5_000,
    );
    await ending.over; // told a few microtasks after the call is off the list
  };

  // On Windows a child that is not detached ends with the node that started it
  // (the Windows run, 3 of 3: gone 500 ms after the launcher's exit).
  it("启动器先退了,工作进程占着管道:不杀,满时限才返回,仍算没停", () =>
    unconfirmed(
      launcher(
        { stdio: "inherit", detached: isWin, windowsHide: true },
        "w.unref(); process.exit(0);",
      ),
      async (top) => {
        while (alive(top)) await new Promise((r) => setImmediate(r));
      },
    ));

  it.skipIf(isWin)("工作进程脱离了进程组、占着管道:同样", () =>
    unconfirmed(launcher({ stdio: "inherit", detached: true })),
  );
});

describe("答案已经印完、进程还没退时退出应用", () => {
  // prints its pid, then a long answer; ends `after` ms later, or stays
  const code = (after?: number) =>
    `console.log(process.pid); process.stdout.write("x".repeat(200000) + "END"); ${
      after === undefined ? stay("cli") : `setTimeout(() => {}, ${after});`
    }`;
  const quit = async (file: string, args: string[]) => {
    let said!: (l: string) => void;
    const line = new Promise<string>((res) => (said = res));
    const call = defaultRun(file, args, "", { onStdoutLine: said }).catch(
      (e: Error) => e.message,
    );
    const pid = Number(await line);
    expect(alive(pid)).toBe(true);
    const from = Date.now();
    await stopAllCliCalls();
    const ms = Date.now() - from;
    console.info(`[realProcess] quit after ${ms} ms`);
    await exited(pid);
    return { out: await call, ms };
  };
  afterEach(__resetCliQuit);

  const cases: [string, (c: string) => [string, string[]]][] = [
    ["直接起的", (c) => [process.execPath, ["-e", c]]],
  ];
  if (isWin) cases.push(["经 .cmd 外壳的", (c) => [cmdShim(c), []]]);

  it.each(cases)("%s,300 毫秒后自己退:答案完整", async (_n, how) => {
    const { out, ms } = await quit(...how(code(300)));
    expect(out).toMatch(/^\d+\r?\nx{200000}END$/);
    expect(ms).toBeLessThan(QUIT_GRACE_MS);
  });

  it.each(cases)("%s,一直不退:杀掉,不给", async (_n, how) => {
    const { out, ms } = await quit(...how(code()));
    expect(out).toBe("aborted");
    expect(ms).toBeGreaterThanOrEqual(QUIT_GRACE_MS - 5);
    expect(ms).toBeLessThan(4_000); // the quit's own limit
  });
});

// 第 10 轮复审 #2 的复现:codex 的启动器以 0 退、管道关了,工作进程还在写答案
describe.skipIf(isWin)("答案在文件里、工作进程还在写", () => {
  /** Writes half, exits 0; its worker writes the rest `after` ms later. */
  const fakeCodex = (after: number) => {
    const cmd = join(mkdtempSync(join(tmpdir(), "gl-codex-")), "codex");
    const worker = `setTimeout(() => require("fs").appendFileSync(process.argv[1], " their trinket is down"), ${after});`;
    writeFileSync(
      cmd,
      `#!${process.execPath}
      const out = process.argv[process.argv.indexOf("-o") + 1];
      if (!process.argv.includes("-o")) process.exit(0);
      require("fs").writeFileSync(out, "Only trade when");
      require("fs").writeFileSync(__dirname + "/up", "");
      require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(worker)}, out], { stdio: "ignore" }).unref();`,
    );
    chmodSync(cmd, 0o755);
    return cmd;
  };
  const ask = (cmd: string) =>
    asAiJob(async () => {
      let out = "";
      const p = { model: "m", max_tokens: 1, messages: [] };
      for await (const e of codexClientFactory({ cmd }).stream(p))
        out += e.delta ?? "";
      return out;
    })().catch((e: Error) => e.message);
  afterEach(__resetCliQuit);

  it("平时、退出时:都等它写完,给全文;宽限里写不完的不给", async () => {
    const whole = "Only trade when their trinket is down";
    expect(await ask(fakeCodex(400))).toBe(whole);
    const quitDuring = async (after: number) => {
      const cmd = fakeCodex(after);
      const call = ask(cmd);
      await vi.waitFor(() => expect(existsSync(join(cmd, "../up"))).toBe(true));
      const from = Date.now();
      await stopAllCliCalls();
      const ms = Date.now() - from;
      console.info(`[realProcess] codex file: quit after ${ms} ms`);
      __resetCliQuit();
      return { out: await call, ms };
    };
    expect((await quitDuring(700)).out).toBe(whole);
    const late = await quitDuring(QUIT_GRACE_MS + 1_500);
    expect(late.out).toContain("still be writing");
    expect(late.ms).toBeLessThan(QUIT_GRACE_MS + 300);
  });
});

describe.skipIf(isWin)("启动器出错退出、留下管道是自己的工作进程", () => {
  const code = () =>
    launcher({ stdio: "ignore" }, "w.unref(); process.exitCode = 1;");

  it("原来的错误照报,并记下它可能还在跑", async () => {
    const { call, worker } = await node(code());
    const e = await call;
    expect(e!.message).toContain("exited 1");
    expect(alive(worker)).toBe(true);
    expect(mayStillRun(e)).toBe(true);
    const plain = await defaultRun(
      process.execPath,
      ["-e", "process.exit(1)"],
      "",
    ).catch((x) => x);
    expect(mayStillRun(plain)).toBe(false);
    // the version hint makes a new error of it
    const probe = Promise.resolve({ ok: false as const });
    const hinted = (err: Error) =>
      withVersionHint(() => Promise.reject(err), "claude", probe).catch(
        (x) => x,
      );
    expect(await hinted(e!)).not.toBe(e);
    expect(mayStillRun(await hinted(e!))).toBe(true);
    expect(mayStillRun(await hinted(plain))).toBe(false);
  });

  /** An executable that notes each start, then runs `script`. */
  const fakeClaude = (script: string) => {
    const dir = mkdtempSync(join(tmpdir(), "gl-claude-"));
    const cmd = join(dir, "claude");
    const log = join(dir, "calls");
    writeFileSync(
      cmd,
      `#!${process.execPath}\nrequire("fs").appendFileSync(${JSON.stringify(log)}, "x\\n");${script}`,
    );
    chmodSync(cmd, 0o755);
    return {
      dir,
      cmd,
      calls: () =>
        existsSync(log) ? readFileSync(log, "utf8").split("\n").length - 1 : 0,
    };
  };
  const ask = async (script: string) => {
    const { cmd, calls } = fakeClaude(script);
    const e = await (async () => {
      for await (const _ of claudeCliClientFactory({ cmd }).stream({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content: "p" }],
      }));
    })().catch((x) => x as Error);
    return { e, calls: calls() };
  };

  it("claude 不再走老版本回退;没留下进程的照旧回退", async () => {
    const left = await ask(code());
    expect(left.e!.message).toContain("exited 1");
    expect(left.calls).toBe(1);
    expect((await ask("process.exitCode = 1;")).calls).toBe(2);
  });

  const service = (cmd: string, dir: string) => {
    const emitted: { ch: string; p: unknown }[] = [];
    const s = createAnalysisService({
      getSettings: () => ({
        anthropicApiKey: null,
        wowDirectory: null,
        aiBackend: "claudeCli" as const,
        aiBackendCommands: { claudeCli: cmd },
      }),
      matchesDir: dir,
      emit: (ch, p) => emitted.push({ ch: ch.split(":").pop()!, p }),
    });
    const candidate = {
      id: "death:a:30",
      type: "death" as const,
      t: 30,
      unitNames: ["Me-R"],
      facts: { t: "30", unit: "Me-R" },
    };
    const input = {
      matchId: "m1",
      candidates: [candidate],
      richContext: "ctx",
      spec: "Discipline Priest",
    };
    return { s, emitted, input };
  };

  // 第 6 轮复审 #1 的三个复现
  it.each([
    ["正常退出、什么都没答", 0, "done"],
    ["出错退出", 1, "error"],
  ])("%s:不自动再起一次,批量也起不来,直到它没了", async (_n, exit, ch) => {
    const { cmd, dir, calls } = fakeClaude(
      `${spawnWorker("w", { stdio: "ignore" })} w.unref(); process.exitCode = ${exit};`,
    );
    const { s, emitted, input } = service(cmd, dir);
    expect(await s.run(input)).toBe(true);
    expect(emitted.map((e) => e.ch)).toContain(ch);
    expect((await s.getState("m1")).unstopped).toBe(true);
    expect(await s.run(input, {} as never)).toBe(false);
    expect(calls()).toBe(1);
    end("w");
    await vi.waitFor(
      async () => expect((await s.getState("m1")).unstopped).toBeUndefined(),
      5_000,
    );
  });

  it("取消前启动器就退了,帮手占着 stderr、随后退出,工作进程还在:不说已取消", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { cmd, dir, calls } = fakeClaude(
      `${spawnWorker("w", { stdio: "ignore" })} w.unref();
       ${spawnWorker("helper", { stdio: ["ignore", "ignore", "inherit"] })} helper.unref();
       require("fs").writeFileSync(__dirname + "/pid", String(process.pid));`,
    );
    const { s, emitted, input } = service(cmd, dir);
    const run = s.run(input);
    const pid = join(dir, "pid");
    await vi.waitFor(() => {
      expect(existsSync(pid)).toBe(true);
      expect(alive(Number(readFileSync(pid, "utf8")))).toBe(false);
    }, 5_000);
    const cancel = s.cancel("m1");
    end("helper");
    await new Promise((res) => setImmediate(res));
    await vi.advanceTimersByTimeAsync(STOP_CONFIRM_MS);
    await cancel;
    await run;
    expect(emitted.map((e) => e.p)).toEqual(
      expect.arrayContaining([{ matchId: "m1", unstopped: true }]),
    );
    expect(await s.run(input, {} as never)).toBe(false);
    expect(calls()).toBe(1);
  });

  it("教练对话的续聊:报错,不让页面重新播种", async () => {
    const { cmd, dir, calls } = fakeClaude(code());
    mkdirSync(join(dir, "m1"));
    writeFileSync(
      join(dir, "m1", "analysis-v2.zh.json"),
      JSON.stringify({
        schemaVersion: 2,
        language: "zh",
        lastSlotKey: "claudeCli:claude-sonnet-5",
        slots: {
          "claudeCli:claude-sonnet-5": {
            promptVersion: PROMPT_VERSION,
            createdAt: 1,
            result: {
              findings: [],
              dropped: 0,
              hadNarration: true,
              sessionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
            },
          },
        },
      }),
    );
    const chat = createCoachChatService({
      getSettings: () => ({
        aiBackend: "claudeCli" as const,
        aiBackendCommand: cmd,
        language: "zh" as const,
      }),
      matchesDir: dir,
    });
    const got = await chat.send({ matchId: "m1", question: "问", lang: "zh" });
    expect(got.status).toBe("error");
    expect(calls()).toBe(1);
  });
});
