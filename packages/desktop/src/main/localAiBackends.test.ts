import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CJK_LEAK } from "@gladlog/analysis/src/utils/localizedText";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __letStrangersAsk } from "./aiQuit";
import { type AnthropicLike, resolveAiClient } from "./ai";
import { CliExitError, publicAiError } from "./aiErrors";
import { type CliVersionProbe, detectLocalCliCached } from "./cliDetect";
import {
  AGY_PROMPT_SPILL_DIR,
  agyClientFactory,
  assertNoWindowsCmdMetacharacters,
  CLAUDE_CLI_ISOLATION_ARGS,
  claudeCliClientFactory,
  CODEBUDDY_SAFETY_ARGS,
  codebuddyClientFactory,
  codexClientFactory,
  continueCliChat,
  defaultRun,
  ensureSpillDirSwept,
  parseCodebuddyJsonEnvelope,
  type Runner,
  stripAgyHeader,
  withVersionHint,
} from "./localAiBackends";

// these call the clients directly, on nobody's behalf
__letStrangersAsk(true);

// cliDetect.ts (imported transitively by localAiBackends.ts) also pulls
// `execFile` from this module, so this must partially mock it — only
// `spawn` is replaced, everything else (including `execFile`) stays real.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { EventEmitter: EE } = await import("node:events");
  return {
    ...actual,
    spawn: vi.fn(() => {
      const child = new EE() as import("node:events").EventEmitter & {
        stdout: import("node:events").EventEmitter;
        stderr: import("node:events").EventEmitter;
        stdin: { end: (s: string) => void };
        kill: () => void;
      };
      child.stdout = new EE();
      child.stderr = new EE();
      child.stdin = { end: () => {} };
      child.kill = () => {};
      return child;
    }),
  };
});

// Wrap the cached detector (real behaviour by default) so a test can make one
// lookup come back empty and exercise the "command not found" error.
vi.mock("./cliDetect", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cliDetect")>();
  return {
    ...actual,
    detectLocalCliCached: vi.fn(actual.detectLocalCliCached),
  };
});

// Spy on writeFileSync (real write still happens via `actual`) so the
// "spill file written with mode 0o600" test can assert the call args
// without a separate fake-fs seam.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) };
});

async function collect(client: AnthropicLike): Promise<string> {
  let out = "";
  for await (const ev of client.stream({
    model: "m",
    max_tokens: 10,
    messages: [{ role: "user", content: "hi" }],
  })) {
    if (ev.delta) out += ev.delta;
  }
  return out;
}

describe("defaultRun 累积 child process 输出(300 盘 agy 模拟发现的乱码 bug)", () => {
  function lastSpawnedChild() {
    return vi.mocked(spawn).mock.results.at(-1)!.value as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
  }

  it("stdout 多字节 UTF-8 字符跨 chunk 边界不产生 U+FFFD 乱码(产线界面语言常为 zh)", async () => {
    const promise = defaultRun("some-cli", [], "");
    const child = lastSpawnedChild();
    // "减" = E5 87 8F; deliberately split mid-character into two chunks to
    // simulate a cross-boundary read.
    const bytes = Buffer.from("减", "utf8");
    child.stdout.emit("data", bytes.subarray(0, 2));
    child.stdout.emit("data", bytes.subarray(2));
    child.emit("close", 0);
    expect(await promise).toBe("减");
  });

  it("stderr 同样的跨 chunk 多字节字符不乱码(非零退出时拼进错误信息)", async () => {
    const promise = defaultRun("some-cli", [], "");
    const child = lastSpawnedChild();
    const bytes = Buffer.from("失败：减速失败", "utf8");
    const mid = Math.floor(bytes.length / 2);
    child.stderr.emit("data", bytes.subarray(0, mid));
    child.stderr.emit("data", bytes.subarray(mid));
    child.emit("close", 1);
    await expect(promise).rejects.toThrow("失败：减速失败");
  });

  it("onStdoutLine 按行回调:跨 chunk 多字节不乱码、\\r\\n 去尾、收尾冲刷无换行残行(假流式修复)", async () => {
    const lines: string[] = [];
    const promise = defaultRun("some-cli", [], "", {
      onStdoutLine: (l) => lines.push(l),
    });
    const child = lastSpawnedChild();
    const buf = Buffer.from('{"a":"减"}\r\n{"b"', "utf8");
    child.stdout.emit("data", buf.subarray(0, 7)); // 减(3 字节)劈在中间
    child.stdout.emit("data", buf.subarray(7));
    child.stdout.emit("data", Buffer.from(':"速"}', "utf8")); // 无换行收尾
    child.emit("close", 0);
    await promise;
    expect(lines).toEqual(['{"a":"减"}', '{"b":"速"}']);
  });

  it("onStdoutLine 回调抛错不影响 CLI 调用本身(旁路语义)", async () => {
    const promise = defaultRun("some-cli", [], "", {
      onStdoutLine: () => {
        throw new Error("callback boom");
      },
    });
    const child = lastSpawnedChild();
    child.stdout.emit("data", Buffer.from("line1\nline2", "utf8"));
    child.emit("close", 0);
    expect(await promise).toBe("line1\nline2");
  });
});

describe("assertNoWindowsCmdMetacharacters(defaultRun 的 cmd.exe argv 兜底守卫,2026-07-31 审计 Critical)", () => {
  it("放行不含 shell 元字符/引号平衡的普通 flag/路径", () => {
    expect(() =>
      assertNoWindowsCmdMetacharacters(
        ["--print", "hello world", "--model", "m", "--sandbox"],
        "C:\\npm\\agy.cmd",
      ),
    ).not.toThrow();
  });

  it.each([
    ["&", "a & echo pwned"],
    ["|", "a | del c:\\"],
    ["^", "a^^b"],
    ["%", "42% HP left"],
    ["<", "a < b"],
    [">", "a > b"],
  ])("含 %s 的 argv 元素直接抛错,而不是带着注入风险硬跑", (_label, arg) => {
    expect(() =>
      assertNoWindowsCmdMetacharacters(["--print", arg], "C:\\npm\\agy.cmd"),
    ).toThrow(/cmd\.exe/);
  });

  it('未闭合双引号(奇数个 ")抛错——cmd.exe 重解析会让后续参数边界错位', () => {
    expect(() =>
      assertNoWindowsCmdMetacharacters(['a "unbalanced'], "C:\\npm\\agy.cmd"),
    ).toThrow(/双引号/);
  });

  it("界面语言为 en 时报错是英文(用户名含 & 的临时路径会撞上它)", () => {
    for (const arg of ["C:\\Users\\A&B\\AppData\\Local\\Temp\\x.txt", 'a "x']) {
      let msg = "";
      try {
        assertNoWindowsCmdMetacharacters([arg], "C:\\npm\\agy.cmd", "en");
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(
        /^Internal error: an argument passed to C:\\npm\\agy\.cmd/,
      );
      expect(msg).not.toMatch(CJK_LEAK);
    }
  });

  it("闭合的双引号(偶数个)不受影响", () => {
    expect(() =>
      assertNoWindowsCmdMetacharacters(['a "balanced"'], "C:\\npm\\agy.cmd"),
    ).not.toThrow();
  });
});

describe("defaultRun 在 win32 .cmd/.bat 上的 cmd.exe 包装 + 元字符守卫(2026-07-31 审计 Critical)", () => {
  const originalPlatform = process.platform;
  beforeEach(() => {
    vi.mocked(spawn).mockClear();
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it("win32 + .cmd + 含 & 的 argv:守卫先抛错,spawn 完全不被调用(红→绿的红:修复前这条会直接 spawn)", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    await expect(
      defaultRun("C:\\npm\\agy.cmd", ["--print", "x & echo pwned"], ""),
    ).rejects.toThrow(/cmd\.exe/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("win32 + .cmd + 含 %PATH% 的 argv:同样在 spawn 之前抛错", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    await expect(
      defaultRun("C:\\npm\\agy.cmd", ["--print", "leak %PATH% now"], ""),
    ).rejects.toThrow(/cmd\.exe/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("win32 + .cmd + 未闭合引号的 argv:同样在 spawn 之前抛错", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    await expect(
      defaultRun("C:\\npm\\agy.cmd", ["--print", 'say "hi'], ""),
    ).rejects.toThrow(/双引号/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("win32 + .cmd + 干净 argv:守卫放行,照常经 cmd.exe /c 包装 spawn", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    const promise = defaultRun(
      "C:\\npm\\agy.cmd",
      ["--print", "clean prompt no metachars"],
      "",
    );
    expect(spawn).toHaveBeenCalledWith(
      "cmd.exe",
      ["/c", "C:\\npm\\agy.cmd", "--print", "clean prompt no metachars"],
      expect.objectContaining({ stdio: ["pipe", "pipe", "pipe"] }),
    );
    const child = vi.mocked(spawn).mock.results.at(-1)!
      .value as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    child.emit("close", 0);
    await expect(promise).resolves.toBe("");
  });

  it("非 win32(mac/linux)不受守卫影响,即便 file 恰好叫 .cmd 也直接 spawn(file, args)", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    const promise = defaultRun(
      "/usr/local/bin/agy.cmd",
      ["--print", "x & echo pwned"],
      "",
    );
    expect(spawn).toHaveBeenCalledWith(
      "/usr/local/bin/agy.cmd",
      ["--print", "x & echo pwned"],
      expect.objectContaining({ stdio: ["pipe", "pipe", "pipe"] }),
    );
    const child = vi.mocked(spawn).mock.results.at(-1)!
      .value as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    child.emit("close", 0);
    await expect(promise).resolves.toBe("");
  });
});

describe("defaultRun abort 行为直测(终审 F2:直接练 defaultRun 的 signal 处理——此前只经 continueCliChat 的上层测试间接盖到,defaultRun 自身的 abort 分支从未被直接单测过)", () => {
  it('signal 在调用时已 aborted:不 spawn,promptly reject Error("aborted")', async () => {
    const spawnCallsBefore = vi.mocked(spawn).mock.calls.length;
    const controller = new AbortController();
    controller.abort();
    await expect(
      defaultRun("some-cli", ["--noop"], "", { signal: controller.signal }),
    ).rejects.toThrow("aborted");
    // No new spawn call was made — no child is in flight, so no result can
    // surface a beat later and be observed.
    expect(vi.mocked(spawn).mock.calls.length).toBe(spawnCallsBefore);
  });

  it("mid-flight abort:真实子进程(sleep 5)在约 50ms 后被 abort → 迅速 reject aborted,远早于 5s 睡眠跑完(linux/mac 通用,不用 shell/.sh,file 直接是 sleep 命令名)", async () => {
    // The top of this file mocks node:child_process's spawn wholesale (every
    // other test simulates the child by emitting events by hand) — this case
    // has to prove defaultRun really can kill a running child process, so just
    // this once we swap the real spawn back in (for this single call only;
    // mockImplementationOnce restores the file's fake spawn afterwards).
    const { spawn: realSpawn } =
      await vi.importActual<typeof import("node:child_process")>(
        "node:child_process",
      );
    vi.mocked(spawn).mockImplementationOnce(realSpawn);
    const controller = new AbortController();
    const start = Date.now();
    const promise = defaultRun("sleep", ["5"], "", {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    await expect(promise).rejects.toThrow("aborted");
    const elapsed = Date.now() - start;
    // Generous slack (2s ceiling, while the sleep is 5000ms and the abort came
    // after only 50ms): avoids false failures from slow CI machines while still
    // proving the rejection did not come from patiently waiting out the 5s
    // sleep — the sleep process was really SIGKILLed and produced no result.
    expect(elapsed).toBeLessThan(2000);
  }, 10_000);
});

describe("cmd.exe argv 守卫的报错跟随界面语言(经 defaultRun 到 AI 面板)", () => {
  const originalPlatform = process.platform;
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it("win32 上 .cmd + 含 & 的参数 + lang en → defaultRun 拒绝,报错是英文", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    const err = await defaultRun(
      "C:\\npm\\agy.cmd",
      ["--add-dir", "C:\\Users\\A&B\\AppData\\Local\\Temp\\gladlog-agy"],
      "",
      { lang: "en" },
    ).catch((e: unknown) => e as Error);
    expect((err as Error).message).toMatch(/^Internal error:/);
    expect((err as Error).message).not.toMatch(CJK_LEAK);
  });

  it("工厂把 lang 交给 Runner(defaultRun 才拿得到)", async () => {
    let gotLang: string | undefined;
    const run: Runner = async (_file, _args, _stdin, opts) => {
      gotLang = opts?.lang;
      return "OK";
    };
    await collect(claudeCliClientFactory({ cmd: "claude", run, lang: "en" }));
    expect(gotLang).toBe("en");
  });
});

describe("local AI backends", () => {
  it("claudeCli yields stdout as a delta and writes the prompt to stdin", async () => {
    let gotStdin = "";
    let gotArgs: string[] = [];
    const run: Runner = async (_file, args, stdin) => {
      gotStdin = stdin;
      gotArgs = args;
      return "FINDINGS_JSON";
    };
    expect(await collect(claudeCliClientFactory({ cmd: "claude", run }))).toBe(
      "FINDINGS_JSON",
    );
    expect(gotStdin).toBe("hi");
    expect(gotArgs).toContain("-p");
  });

  // claudeCli 真流式(假流式修复,2026-08-21)的 JSONL 行构造器
  const sjDelta = (text: string) =>
    JSON.stringify({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
      parent_tool_use_id: null,
    });
  const sjResult = (result: string) =>
    JSON.stringify({ type: "result", is_error: false, result });

  it("claudeCli 真流式:文字在 run 未结束时实时到达(只是进度),答案在最后,args 带 stream-json 三件套", async () => {
    let lineCb: ((l: string) => void) | undefined;
    let resolveRun!: (s: string) => void;
    let gotArgs: string[] = [];
    const run: Runner = (_f, args, _stdin, o) => {
      gotArgs = args;
      lineCb = o?.onStdoutLine;
      return new Promise((res) => {
        resolveRun = res;
      });
    };
    const it2 = claudeCliClientFactory({ cmd: "claude", run })
      .stream({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content: "hi" }],
      })
      [Symbol.asyncIterator]();
    const first = it2.next();
    await vi.waitFor(() => {
      if (!lineCb) throw new Error("run 还没被调用");
    });
    lineCb!(sjDelta("竞技"));
    expect((await first).value).toEqual({ preview: "竞技" }); // run 仍 pending
    lineCb!(sjDelta("场"));
    expect((await it2.next()).value).toEqual({ preview: "场" });
    lineCb!(sjResult("竞技场"));
    resolveRun("");
    expect((await it2.next()).value).toEqual({ delta: "竞技场" });
    expect((await it2.next()).done).toBe(true);
    for (const flag of [
      "--verbose",
      "stream-json",
      "--include-partial-messages",
      ...CLAUDE_CLI_ISOLATION_ARGS,
    ]) {
      expect(gotArgs).toContain(flag);
    }
  });

  // 第 5 单第 10 轮复审 #3:答案只认最后一条顶层、完整、没报错的 result
  describe("claudeCli:哪一条是答案", () => {
    const under = (line: string) =>
      JSON.stringify({ ...JSON.parse(line), parent_tool_use_id: "toolu_x" });
    const init = JSON.stringify({ type: "system", subtype: "init" });
    const cut = sjResult("新的答案").slice(0, -6);
    const ask = (lines: string[], stdout = lines.join("\n")) =>
      collect(
        claudeCliClientFactory({
          cmd: "claude",
          run: async (_f, _a, _s, o) => {
            for (const l of lines) o?.onStdoutLine?.(l);
            return stdout;
          },
        }),
      );

    it.each([
      ["只有 result", [sjResult("ABC")]],
      ["增量是它的前半", [sjDelta("AB"), sjResult("ABC")]],
      ["增量是正文之前的话", [sjDelta("Checking..."), sjResult("ABC")]],
      ["后面跟着下属的 result", [sjResult("ABC"), under(sjResult("X"))]],
      ["前面有下属的增量", [under(sjDelta("X")), sjResult("ABC")]],
      ["两条顶层的:后一条", [sjResult("X"), sjResult("ABC")]],
      ["没印完的一条之后又有完整的", [cut, sjResult("ABC")]],
      ["后面跟着别的完整记录", [sjResult("ABC"), init]],
      ["后面跟着不是 JSON 的一行", [sjResult("ABC"), "warning: x"]],
    ])("%s", async (_n, lines) => {
      expect(await ask(lines)).toBe("ABC");
    });

    it.each([
      ["完整的一条之后,新的没印完", [sjResult("旧的"), cut]],
      ["只有一条,没印完", [cut]],
      // 第 11 轮复审 P1:断得更早,或字段的顺序不同
      ...['{"typ', '{"', "{", '{"result":"half","type":"res'].flatMap(
        (l): [string, string[]][] => [
          [`只有 ${l}`, [l]],
          [`一行提示,然后 ${l}`, ["warning: x", l]],
          ...(l === "{"
            ? []
            : [[`${l},然后一行提示`, [l, "warning: x"]] as [string, string[]]]),
        ],
      ),
      ["只有增量", [sjDelta("Checking...")]],
      ["只有下属的 result", [under(sjResult("X"))]],
      [
        "后一条没有 result 字段(轮数用完)",
        [
          sjResult("旧的"),
          JSON.stringify({ type: "result", subtype: "error_max_turns" }),
        ],
      ],
    ])("没有答案,算失败:%s", async (_n, lines) => {
      await expect(ask(lines, lines.join("\n"))).rejects.toThrow(
        "without a complete result",
      );
    });

    it.each([
      "Hold your trinket.",
      "{t} is when you died.\nTrade there.",
      'Like this:\n{"a": 1,\n "b": 2}\nThat is all.',
      '{\n  "findings": []\n}',
      '{"findings": [],\n "summary": "x"}',
    ])("一行 stream-json 都没有的文字照旧是答案:%s", async (text) => {
      expect(await ask(text.split("\n"), text)).toBe(text);
    });

    it("出错退出、只印了一条没印完的:新参数它认得,不回退再问一次", async () => {
      const run = vi.fn<Runner>(async (_f, _a, _s, o) => {
        o?.onStdoutLine?.('{"typ');
        throw new Error("exit 1");
      });
      await expect(
        collect(claudeCliClientFactory({ cmd: "claude", run })),
      ).rejects.toThrow("exit 1");
      expect(run).toHaveBeenCalledTimes(1);
    });

    it("退出码是 0、它自己说出错:照它说的报,不当成答案", async () => {
      const said = JSON.stringify({
        type: "result",
        is_error: true,
        result: "You've hit your limit",
      });
      await expect(ask([sjDelta("一半"), said])).rejects.toThrow(
        "You've hit your limit",
      );
    });

    it("答案就是空的:照给空的,不拿增量顶替", async () => {
      expect(await ask([sjDelta("Checking..."), sjResult("")])).toBe("");
    });
  });

  it("claudeCli 兜底 1:失败且零 stream-json 行(老 CLI 不认 flag)→ 回退 --output-format text 重试", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      if (calls.length === 1)
        throw new Error("error: unknown option '--include-partial-messages'");
      return "LEGACY OUT";
    };
    expect(await collect(claudeCliClientFactory({ cmd: "claude", run }))).toBe(
      "LEGACY OUT",
    );
    expect(calls[0]).toContain("stream-json");
    expect(calls[1]).toContain("text");
    expect(calls[1]).not.toContain("stream-json");
    // the legacy fallback exists for CLIs too old for newer flags — it must not
    // carry the isolation args either
    for (const flag of CLAUDE_CLI_ISOLATION_ARGS)
      expect(calls[1]).not.toContain(flag);
  });

  it("claudeCli:用户 abort 不触发回退重试,原样抛 aborted", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      throw new Error("aborted");
    };
    await expect(
      collect(claudeCliClientFactory({ cmd: "claude", run })),
    ).rejects.toThrow(/^aborted$/);
    expect(calls).toHaveLength(1);
  });

  it("claudeCli:已解析出 stream-json 行的失败(真运行时错误)不回退,原样抛", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args, _s, o) => {
      calls.push(args);
      o?.onStdoutLine?.(JSON.stringify({ type: "system", subtype: "init" }));
      throw new Error("claude exited 1: mid-run boom");
    };
    await expect(
      collect(claudeCliClientFactory({ cmd: "claude", run })),
    ).rejects.toThrow(/mid-run boom/);
    expect(calls).toHaveLength(1);
  });

  it("surfaces the final Claude authentication error from stdout", async () => {
    const run: Runner = async (_file, _args, _stdin, opts) => {
      opts?.onStdoutLine?.(
        JSON.stringify({
          type: "result",
          is_error: true,
          result: "Failed to authenticate: this login reached its time limit.",
        }),
      );
      throw new Error("claude.exe exited 1: ");
    };
    await expect(
      collect(claudeCliClientFactory({ cmd: "claude", run, lang: "en" })),
    ).rejects.toThrow(
      /^Failed to authenticate: this login reached its time limit\. Run claude auth login to sign in again\.$/,
    );
  });

  it("reads the agy deadline diagnostic past the stderr preview limit", async () => {
    const pending = withVersionHint(
      () => defaultRun("agy.exe", [], ""),
      "agy",
      Promise.resolve({ ok: true, version: "1.0" }),
      "en",
    );
    const child = vi.mocked(spawn).mock.results.at(-1)!.value;
    child.stderr.emit(
      "data",
      Buffer.from(
        "x".repeat(350) +
          '\nAGY_ERROR: {"short_error":"partial output","status":"DEADLINE_EXCEEDED"}',
      ),
    );
    child.emit("close", 3);
    await expect(pending).rejects.toThrow(
      /^agy timed out waiting for a complete response\.$/,
    );
  });

  it("agy strips the [agy-run] header line", async () => {
    const run: Runner = async () =>
      "[agy-run] role=ask model=x\nREAL BODY\nmore";
    const a = agyClientFactory({ node: "node", script: "/x/agy.mjs", run });
    expect(await collect(a)).toBe("REAL BODY\nmore");
  });

  it("passes the prompt as an args element (no shell), not stdin, for agy", async () => {
    let gotArgs: string[] = [];
    const run: Runner = async (_f, args) => {
      gotArgs = args;
      return "ok";
    };
    await collect(agyClientFactory({ node: "node", script: "/x", run }));
    expect(gotArgs).toEqual([
      "/x",
      "ask",
      "--model",
      "m",
      "--timeout",
      "290",
      "hi",
    ]);
  });

  it("两个本地后端都把 params.model 透传成 --model(否则模型下拉对它们是摆设)", async () => {
    const seen: Record<string, string[]> = {};
    const capture =
      (key: string): Runner =>
      async (_f, args) => {
        seen[key] = args;
        return "ok";
      };
    await collect(
      claudeCliClientFactory({ cmd: "claude", run: capture("claudeCli") }),
    );
    await collect(
      agyClientFactory({ node: "node", script: "/x", run: capture("agy") }),
    );
    for (const key of ["claudeCli", "agy"]) {
      const args = seen[key];
      expect(args[args.indexOf("--model") + 1]).toBe("m");
    }
  });

  it("non-zero exit surfaces as an error (not silent)", async () => {
    const run: Runner = async () => {
      throw new Error("claude exited 1: boom");
    };
    await expect(
      collect(claudeCliClientFactory({ cmd: "claude", run })),
    ).rejects.toThrow(/exited 1/);
  });

  it("stripAgyHeader leaves non-header output alone", () => {
    expect(stripAgyHeader("PONG")).toBe("PONG");
  });

  it("agy 直调模式:--print/--model/--print-timeout/--new-project/--sandbox,不再依赖包装脚本", async () => {
    let gotFile = "";
    let gotArgs: string[] = [];
    const run: Runner = async (file, args) => {
      gotFile = file;
      gotArgs = args;
      return "REPLY";
    };
    expect(await collect(agyClientFactory({ cmd: "/bin/agy", run }))).toBe(
      "REPLY",
    );
    expect(gotFile).toBe("/bin/agy");
    expect(gotArgs[gotArgs.indexOf("--print") + 1]).toBe("hi");
    // unknown ids pass through unchanged (collect's model is "m")
    expect(gotArgs[gotArgs.indexOf("--model") + 1]).toBe("m");
    expect(gotArgs).toContain("--new-project");
    expect(gotArgs).toContain("--sandbox");
    expect(gotArgs[gotArgs.indexOf("--print-timeout") + 1]).toBe("290s");
  });

  it("agy 直调:--model 传 agy 自己的模型 id(gemini-4-carbon-high,不传显示名)", async () => {
    let gotArgs: string[] = [];
    const run: Runner = async (_f, args) => {
      gotArgs = args;
      return "ok";
    };
    const client = agyClientFactory({ cmd: "/bin/agy", run });
    for await (const _ of client.stream({
      model: "gemini-4-carbon-high",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    })) {
      /* drain */
    }
    expect(gotArgs[gotArgs.indexOf("--model") + 1]).toBe(
      "gemini-4-carbon-high",
    );
  });

  it("agy 直调:直调输出不剥头行(agy stdout 本来就是干净回复)", async () => {
    const run: Runner = async () => "[agy-run] 长得像头行但其实是回复\nbody";
    // cmd is not .mjs → direct-invocation mode, output kept verbatim
    const out = await collect(agyClientFactory({ cmd: "/bin/agy", run }));
    expect(out).toBe("[agy-run] 长得像头行但其实是回复\nbody");
  });

  it("agy 兼容:cmd 以 .mjs 结尾 → 走旧 node+包装脚本模式并剥头行", async () => {
    let gotFile = "";
    let gotArgs: string[] = [];
    const run: Runner = async (file, args) => {
      gotFile = file;
      gotArgs = args;
      return "[agy-run] role=ask\nREAL";
    };
    const out = await collect(
      agyClientFactory({ cmd: "/x/agy-run.mjs", node: "node", run }),
    );
    expect(out).toBe("REAL");
    expect(gotFile).toBe("node");
    expect(gotArgs[0]).toBe("/x/agy-run.mjs");
    expect(gotArgs).toContain("ask");
  });

  it("agy 兼容:legacy .mjs 模式在 win32 上同样受 argv 守卫(agy flash 复核 #3)", async () => {
    const run: Runner = async () => "should not run";
    const client = agyClientFactory({
      cmd: "/x/agy-run.mjs",
      node: "node",
      platform: "win32",
      run,
    });
    const big = "x".repeat(30_001);
    await expect(
      collect({
        stream: (p) =>
          client.stream({ ...p, messages: [{ role: "user", content: big }] }),
      } as AnthropicLike),
    ).rejects.toThrow(/32K/);
  });

  it("agy 直调:win32 超限 prompt 落盘中转(--print 换读文件引导语 + --add-dir),用后清理", async () => {
    let gotArgs: string[] = [];
    let fileContent = "";
    let filePath = "";
    const run: Runner = async (_f, args) => {
      gotArgs = args;
      const printArg = args[args.indexOf("--print") + 1]!;
      filePath = printArg.match(/at (.+?) in full/)![1]!;
      fileContent = readFileSync(filePath, "utf-8");
      return "ok";
    };
    const client = agyClientFactory({
      cmd: "C:\\bin\\agy.exe",
      platform: "win32",
      run,
    });
    const big = "x".repeat(30_001);
    await expect(
      collect({
        stream: (p) =>
          client.stream({ ...p, messages: [{ role: "user", content: big }] }),
      } as AnthropicLike),
    ).resolves.toBe("ok");
    const printArg = gotArgs[gotArgs.indexOf("--print") + 1]!;
    expect(printArg).toMatch(/Read the file/);
    expect(printArg.length).toBeLessThan(1000);
    expect(fileContent).toBe(big); // what was spilled to disk is the full prompt
    expect(gotArgs).toContain("--add-dir");
    expect(existsSync(filePath)).toBe(false); // cleaned up in finally
  });

  it("agy 直调:win32 经 cmd.exe 跑 .cmd 时任意非空 prompt 恒落盘(不再按长度分档);.exe 30K 内直传(agy flash 复核 #4 → 2026-07-31 审计 Critical 修复)", async () => {
    const printArgOf = async (cmd: string, content: string) => {
      let printArg = "";
      const run: Runner = async (_f, args) => {
        printArg = args[args.indexOf("--print") + 1]!;
        return "ok";
      };
      const client = agyClientFactory({ cmd, platform: "win32", run });
      for await (const _ of client.stream({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content }],
      })) {
        /* drain */
      }
      return printArg;
    };
    const mid = "x".repeat(8_000); // 8K: spilled on .cmd, passed inline on .exe
    expect(await printArgOf("C:\\npm\\agy.cmd", mid)).toMatch(/Read the file/);
    expect(await printArgOf("C:\\bin\\agy.exe", mid)).toBe(mid);
    // Before the fix: on .cmd anything under 7000 characters went straight into
    // argv without spilling — this fixture's short prompt (far below the old
    // WIN_BATCH_PROMPT_LIMIT=7000) must now be spilled too, otherwise the very
    // injection path this audit item closes is still open.
    const short = "hi";
    expect(await printArgOf("C:\\npm\\agy.cmd", short)).toMatch(
      /Read the file/,
    );
    // no length limit on mac, passed inline
    let macPrint = "";
    const run: Runner = async (_f, args) => {
      macPrint = args[args.indexOf("--print") + 1]!;
      return "ok";
    };
    const mac = agyClientFactory({ cmd: "/bin/agy", platform: "darwin", run });
    const big = "x".repeat(30_001);
    for await (const _ of mac.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: big }],
    })) {
      /* drain */
    }
    expect(macPrint).toBe(big);
  });

  it("agy 直调:win32 .cmd 上含 cmd.exe 元字符/未闭合引号的 prompt 经文件中转到达后端,argv 元素本身不含这些字符(2026-07-31 审计 Critical:命令注入)", async () => {
    // & / % / an unclosed " are the three high-risk character classes the audit
    // named — HP percentage text hits % almost every time.
    const dangerous = 'Player at 42% HP & echo pwned | del "everything^';
    let gotArgs: string[] = [];
    let fileContent = "";
    const run: Runner = async (_f, args) => {
      gotArgs = args;
      const printArg = args[args.indexOf("--print") + 1]!;
      const filePath = printArg.match(/at (.+?) in full/)![1]!;
      fileContent = readFileSync(filePath, "utf-8");
      return "ok";
    };
    const client = agyClientFactory({
      cmd: "C:\\npm\\agy.cmd",
      platform: "win32",
      run,
    });
    for await (const _ of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: dangerous }],
    })) {
      /* drain */
    }
    // The prompt reaches the backend — but through a file, not through argv.
    expect(fileContent).toBe(dangerous);
    // Not one argv element still carries those dangerous characters — the spill
    // actually works, it isn't just for show.
    for (const arg of gotArgs) {
      expect(arg).not.toContain(dangerous);
    }
    // And the whole argv passes the very same guard defaultRun really runs
    // (single-source predicate: not a separate ad-hoc "looks clean" check).
    expect(() =>
      assertNoWindowsCmdMetacharacters(gotArgs, "C:\\npm\\agy.cmd"),
    ).not.toThrow();
  });

  it("codex 拼装 exec/-/-m/model/sandbox read-only/-o 参数,prompt 走 stdin", async () => {
    let gotStdin = "";
    let gotArgs: string[] = [];
    const run: Runner = async (_file, args, stdin) => {
      gotStdin = stdin;
      gotArgs = args;
      return "";
    };
    await collect(codexClientFactory({ cmd: "codex", run }));
    expect(gotStdin).toBe("hi");
    expect(gotArgs).toContain("exec");
    expect(gotArgs).toContain("-");
    expect(gotArgs[gotArgs.indexOf("-m") + 1]).toBe("m");
    expect(gotArgs).toContain("--sandbox");
    expect(gotArgs[gotArgs.indexOf("--sandbox") + 1]).toBe("read-only");
    expect(gotArgs).toContain("-o");
  });

  it("codex 优先取 -o 文件内容(stdout 混杂 agent 日志,不是干净回复)", async () => {
    const run: Runner = async (_file, args) => {
      const outFile = args[args.indexOf("-o") + 1];
      writeFileSync(outFile, "CLEAN REPLY FROM FILE", "utf-8");
      return "noisy agent log lines mixed with the reply";
    };
    const out = await collect(codexClientFactory({ cmd: "codex", run }));
    expect(out).toBe("CLEAN REPLY FROM FILE");
  });

  it("codex 回退用 stdout(仅当 -o 文件缺失,readFileSync 抛错时)", async () => {
    let outFileSeen = "";
    const run: Runner = async (_file, args) => {
      outFileSeen = args[args.indexOf("-o") + 1];
      // Deliberately write no file, simulating an older codex that doesn't
      // understand -o.
      return "FALLBACK STDOUT";
    };
    const out = await collect(codexClientFactory({ cmd: "codex", run }));
    expect(out).toBe("FALLBACK STDOUT");
    // Best-effort cleanup in finally: unlinking a nonexistent file must not
    // throw, and nothing is left behind afterwards.
    expect(existsSync(outFileSeen)).toBe(false);
  });

  it("codex -o 文件存在但内容为空 → delta 为空串,不回退脏 stdout(空回复是合法模型输出)", async () => {
    const run: Runner = async (_file, args) => {
      const outFile = args[args.indexOf("-o") + 1];
      writeFileSync(outFile, "", "utf-8");
      return "noisy agent log lines that must NOT leak through";
    };
    const out = await collect(codexClientFactory({ cmd: "codex", run }));
    expect(out).toBe("");
  });

  it("codex 透传 params.model 成 -m(否则模型下拉是摆设)", async () => {
    let gotArgs: string[] = [];
    const run: Runner = async (_f, args) => {
      gotArgs = args;
      return "ok";
    };
    await collect(codexClientFactory({ cmd: "codex", run }));
    expect(gotArgs[gotArgs.indexOf("-m") + 1]).toBe("m");
  });
});

describe("agy --add-dir 收窄到专用子目录,不再是整个 OS 临时目录(2026-07-31 审计 Important)", () => {
  it("--add-dir 的值是 AGY_PROMPT_SPILL_DIR,不是 tmpdir();spill 文件本身也落在这个子目录下(红→绿:修复前 addDirArg === tmpdir())", async () => {
    let gotArgs: string[] = [];
    const run: Runner = async (_f, args) => {
      gotArgs = args;
      return "ok";
    };
    const client = agyClientFactory({
      cmd: "C:\\bin\\agy.exe",
      platform: "win32",
      run,
    });
    const big = "x".repeat(30_001);
    for await (const _ of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: big }],
    })) {
      /* drain */
    }
    const addDirArg = gotArgs[gotArgs.indexOf("--add-dir") + 1]!;
    expect(addDirArg).not.toBe(tmpdir());
    expect(addDirArg).toBe(AGY_PROMPT_SPILL_DIR);
    const printArg = gotArgs[gotArgs.indexOf("--print") + 1]!;
    const filePath = printArg.match(/at (.+?) in full/)![1]!;
    expect(filePath.startsWith(AGY_PROMPT_SPILL_DIR)).toBe(true);
  });

  it("spill 文件写入时带 mode 0o600(POSIX 收紧;Windows ACL 下 no-op,见实现注释)", async () => {
    vi.mocked(writeFileSync).mockClear();
    const run: Runner = async () => "ok";
    const client = agyClientFactory({
      cmd: "C:\\bin\\agy.exe",
      platform: "win32",
      run,
    });
    const big = "x".repeat(30_001);
    for await (const _ of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: big }],
    })) {
      /* drain */
    }
    const spillCall = vi
      .mocked(writeFileSync)
      .mock.calls.find(([path]) =>
        String(path).startsWith(AGY_PROMPT_SPILL_DIR),
      );
    expect(spillCall).toBeDefined();
    expect(spillCall![2]).toMatchObject({ mode: 0o600 });
  });
});

describe("ensureSpillDirSwept:spill 子目录初始化 + 崩溃遗留清扫(2026-07-31 审计 Important)", () => {
  it("清扫超过阈值(>1h)的陈旧文件,保留新鲜文件", () => {
    const dir = join(
      tmpdir(),
      `gladlog-agy-prompts-test-stale-${process.pid}-${Date.now()}`,
    );
    mkdirSync(dir, { recursive: true });
    const staleFile = join(dir, "stale.txt");
    const freshFile = join(dir, "fresh.txt");
    writeFileSync(staleFile, "leftover match data from a crashed process");
    writeFileSync(freshFile, "recent");
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(staleFile, twoHoursAgo, twoHoursAgo);

    ensureSpillDirSwept(dir);

    expect(existsSync(staleFile)).toBe(false);
    expect(existsSync(freshFile)).toBe(true);
    unlinkSync(freshFile);
  });

  it("同一目录只在首次调用时扫描:第二次调用不会清掉后来才变陈旧的文件", () => {
    const dir = join(
      tmpdir(),
      `gladlog-agy-prompts-test-once-${process.pid}-${Date.now()}`,
    );
    mkdirSync(dir, { recursive: true });
    ensureSpillDirSwept(dir); // first call: marks this directory as swept

    const lateStale = join(dir, "late-stale.txt");
    writeFileSync(lateStale, "x");
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(lateStale, twoHoursAgo, twoHoursAgo);

    ensureSpillDirSwept(dir); // second call: already in the swept set, no rescan

    expect(existsSync(lateStale)).toBe(true);
    unlinkSync(lateStale);
  });
});

describe("withVersionHint(#21 item6:版本探测结果 threading 进错误提示)", () => {
  it("成功路径不受影响,versionProbe 完全不被读取", async () => {
    const out = await withVersionHint(
      async () => "ok",
      "claude",
      Promise.resolve<CliVersionProbe>({ ok: false }),
    );
    expect(out).toBe("ok");
  });

  it("失败 + versionProbe 探测成功 → 错误信息附「检测到的 X 版本 Y」", async () => {
    await expect(
      withVersionHint(
        async () => {
          throw new Error("claude exited 1: boom");
        },
        "claude",
        Promise.resolve<CliVersionProbe>({ ok: true, version: "1.2.3" }),
      ),
    ).rejects.toThrow(/boom.*检测到的 claude 版本 1\.2\.3.*可能版本不兼容/s);
  });

  it("失败 + versionProbe 探测失败 → 错误信息附「版本探测失败」", async () => {
    await expect(
      withVersionHint(
        async () => {
          throw new Error("agy exited 1: boom");
        },
        "agy",
        Promise.resolve<CliVersionProbe>({ ok: false }),
      ),
    ).rejects.toThrow(/boom.*版本探测失败.*可能版本不兼容/s);
  });

  it("界面语言为 en 时版本提示是英文", async () => {
    const err = await withVersionHint(
      async () => {
        throw new Error("claude exited 1: boom");
      },
      "claude",
      Promise.resolve<CliVersionProbe>({ ok: true, version: "1.2.3" }),
      "en",
    ).catch((e: Error) => e);
    expect((err as Error).message).toBe(
      "claude exited 1: boom (detected claude version 1.2.3; the version may be incompatible)",
    );
    expect(CJK_LEAK.test((err as Error).message)).toBe(false);
  });

  it("失败 + versionProbe 为 null(手填命令路径,未走自动检测)→ 原始错误不附加任何提示", async () => {
    await expect(
      withVersionHint(
        async () => {
          throw new Error("codex exited 1: boom");
        },
        "codex",
        null,
      ),
    ).rejects.toThrow(/^codex exited 1: boom$/);
  });

  it('失败信息恰为 "aborted"(用户取消)+ versionProbe 非 null(生产自动检测路径)→ 原样抛出,不附版本提示', async () => {
    await expect(
      withVersionHint(
        async () => {
          throw new Error("aborted");
        },
        "claude",
        Promise.resolve<CliVersionProbe>({ ok: true, version: "1.2.3" }),
      ),
    ).rejects.toThrow(/^aborted$/);
  });
});

describe("resolveAiClient", () => {
  it("returns a client for the claudeCli backend with no API key", () => {
    expect(
      resolveAiClient({ anthropicApiKey: null, aiBackend: "claudeCli" }),
    ).not.toBeNull();
  });
  it("returns a client for the agy backend with no API key", () => {
    expect(
      resolveAiClient({ anthropicApiKey: null, aiBackend: "agy" }),
    ).not.toBeNull();
  });
  it("returns a client for the codex backend with no API key", () => {
    expect(
      resolveAiClient({ anthropicApiKey: null, aiBackend: "codex" }),
    ).not.toBeNull();
  });
  it("anthropic backend without a key returns null (falls back)", () => {
    expect(
      resolveAiClient({ anthropicApiKey: null, aiBackend: "anthropic" }),
    ).toBeNull();
  });
  it("anthropic backend with a key returns a client", () => {
    expect(
      resolveAiClient({ anthropicApiKey: "sk-x", aiBackend: "anthropic" }),
    ).not.toBeNull();
  });
  it("deepseek:无 key → null(确定性回退);有 key → client", () => {
    expect(
      resolveAiClient({
        anthropicApiKey: null,
        deepseekApiKey: null,
        aiBackend: "deepseek",
      }),
    ).toBeNull();
    expect(
      resolveAiClient({
        anthropicApiKey: null,
        deepseekApiKey: "sk-ds",
        aiBackend: "deepseek",
      }),
    ).not.toBeNull();
  });
});

describe("system prompt 经本地后端(backlog #1)", () => {
  it("claudeCli:system 拼接在 prompt 最前", async () => {
    const seen: string[] = [];
    const client = claudeCliClientFactory({
      cmd: "claude",
      run: async (_cmd, _args, stdin) => {
        seen.push(stdin);
        return "ok";
      },
    });
    for await (const _ of client.stream({
      model: "m",
      max_tokens: 1,
      system: "SYS-LANG",
      messages: [{ role: "user", content: "PROMPT" }],
    })) {
      /* drain */
    }
    expect(seen[0]).toBe("SYS-LANG\nPROMPT");
  });
});

describe("claudeCli sessionIdHint(coach chat 会话事件)", () => {
  it("claudeCli:传 sessionIdHint 时追加 --session-id 并回报 sessionId 事件", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      return "回答文本";
    };
    const client = claudeCliClientFactory({ cmd: "/bin/claude", run });
    const events: Array<{ delta?: string; sessionId?: string }> = [];
    for await (const ev of client.stream({
      model: "claude-sonnet-5",
      max_tokens: 1024,
      messages: [{ role: "user", content: "hi" }],
      sessionIdHint: "11111111-2222-3333-4444-555555555555",
    })) {
      events.push(ev);
    }
    expect(calls[0]).toContain("--session-id");
    expect(calls[0]).toContain("11111111-2222-3333-4444-555555555555");
    expect(events).toEqual([
      { delta: "回答文本" },
      { sessionId: "11111111-2222-3333-4444-555555555555" },
    ]);
  });

  it("claudeCli:不传 sessionIdHint 时 args 与事件保持旧形状", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      return "ok";
    };
    const client = claudeCliClientFactory({ cmd: "/bin/claude", run });
    const events: unknown[] = [];
    for await (const ev of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    })) {
      events.push(ev);
    }
    expect(calls[0]).not.toContain("--session-id");
    expect(events).toEqual([{ delta: "ok" }]);
  });
});

describe("agy 会话捕获", () => {
  const ENVELOPE = JSON.stringify({
    conversation_id: "b013bd24-0cbc-46fb-a95f-67a267a90c4b",
    status: "SUCCESS",
    response: "教练回答",
  });

  it("captureSession:args 含 --output-format json,信封拆出回答与会话 id", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      return ENVELOPE;
    };
    const client = agyClientFactory({ cmd: "/bin/agy", run });
    const events: Array<{ delta?: string; sessionId?: string }> = [];
    for await (const ev of client.stream({
      model: "gemini-3-pro",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
      captureSession: true,
    })) {
      events.push(ev);
    }
    expect(calls[0]).toContain("--output-format");
    expect(calls[0]).toContain("json");
    expect(events).toEqual([
      { delta: "教练回答" },
      { sessionId: "b013bd24-0cbc-46fb-a95f-67a267a90c4b" },
    ]);
  });

  it("captureSession:status 非 SUCCESS 抛错(带 status 便于归因)", async () => {
    const run: Runner = async () =>
      JSON.stringify({ conversation_id: "x", status: "ERROR", response: "" });
    const client = agyClientFactory({ cmd: "/bin/agy", run });
    await expect(async () => {
      for await (const _ of client.stream({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content: "hi" }],
        captureSession: true,
      })) {
        /* drain */
      }
    }).rejects.toThrow(/ERROR/);
  });

  it("captureSession:信封解析失败回退当纯文本,无 sessionId 事件(分析不因此失败)", async () => {
    const run: Runner = async () => "不是 json 的输出";
    const client = agyClientFactory({ cmd: "/bin/agy", run });
    const events: Array<{ delta?: string; sessionId?: string }> = [];
    for await (const ev of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
      captureSession: true,
    })) {
      events.push(ev);
    }
    expect(events).toEqual([{ delta: "不是 json 的输出" }]);
  });

  it("不传 captureSession:args 不含 --output-format(旧行为字节不变)", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      return "raw";
    };
    const client = agyClientFactory({ cmd: "/bin/agy", run });
    for await (const _ of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    })) {
      /* drain */
    }
    expect(calls[0]).not.toContain("--output-format");
  });
});

describe("codex 会话捕获", () => {
  it("captureSession:args 含 --json 去 --ephemeral,JSONL 抓 session id,回答取 -o 文件", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      // simulate codex writing the -o file
      const oIdx = args.indexOf("-o");
      writeFileSync(args[oIdx + 1]!, "最终回答", "utf-8");
      return [
        JSON.stringify({
          type: "session_configured",
          session_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        }),
        JSON.stringify({ type: "agent_message", text: "噪声" }),
      ].join("\n");
    };
    const client = codexClientFactory({ cmd: "/bin/codex", run });
    const events: Array<{ delta?: string; sessionId?: string }> = [];
    for await (const ev of client.stream({
      model: "gpt-x",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
      captureSession: true,
    })) {
      events.push(ev);
    }
    expect(calls[0]).toContain("--json");
    expect(calls[0]).not.toContain("--ephemeral");
    expect(events).toEqual([
      { delta: "最终回答" },
      { sessionId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
    ]);
  });

  it("captureSession:JSONL 无 id 时只出 delta(分析不因此失败)", async () => {
    const run: Runner = async (_f, args) => {
      const oIdx = args.indexOf("-o");
      writeFileSync(args[oIdx + 1]!, "回答", "utf-8");
      return "非 json 行\n另一行";
    };
    const client = codexClientFactory({ cmd: "/bin/codex", run });
    const events: Array<{ delta?: string; sessionId?: string }> = [];
    for await (const ev of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
      captureSession: true,
    })) {
      events.push(ev);
    }
    expect(events).toEqual([{ delta: "回答" }]);
  });

  it("不传 captureSession:args 保留 --ephemeral 无 --json(旧行为)", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      const oIdx = args.indexOf("-o");
      writeFileSync(args[oIdx + 1]!, "x", "utf-8");
      return "";
    };
    const client = codexClientFactory({ cmd: "/bin/codex", run });
    for await (const _ of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    })) {
      /* drain */
    }
    expect(calls[0]).toContain("--ephemeral");
    expect(calls[0]).not.toContain("--json");
  });
});

describe("continueCliChat", () => {
  it("claudeCli:--resume <id>,问题走 stdin", async () => {
    const calls: Array<{ args: string[]; stdin: string }> = [];
    const run: Runner = async (_f, args, stdin) => {
      calls.push({ args, stdin });
      return "续聊回答";
    };
    const out = await continueCliChat({
      backend: "claudeCli",
      cmd: "/bin/claude",
      sessionId: "11111111-1111-4111-8111-111111111111",
      question: "为什么该开减伤?",
      model: "claude-sonnet-5",
      run,
    });
    expect(out).toBe("续聊回答");
    expect(calls[0]!.args).toEqual([
      "-p",
      "--output-format",
      "text",
      "--model",
      "claude-sonnet-5",
      "--resume",
      "11111111-1111-4111-8111-111111111111",
      "--tools=",
      "--strict-mcp-config",
      "--disable-slash-commands",
    ]);
    expect(calls[0]!.stdin).toBe("为什么该开减伤?");
  });

  it("agy:--conversation <id>,无 --new-project,问题在 argv,剥 [agy-run] 头", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      return "[agy-run] header\n回答";
    };
    const out = await continueCliChat({
      backend: "agy",
      cmd: "/bin/agy",
      sessionId: "22222222-2222-4222-8222-222222222222",
      question: "问题",
      model: "flash",
      run,
    });
    expect(out).toBe("回答");
    expect(calls[0]![calls[0]!.indexOf("--print-timeout") + 1]).toBe("290s");
    expect(calls[0]).toContain("--conversation");
    expect(calls[0]).toContain("22222222-2222-4222-8222-222222222222");
    expect(calls[0]).not.toContain("--new-project");
  });

  it("codex:exec resume <id>,问题走 stdin,回答取 -o 文件", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args, stdin) => {
      calls.push(args);
      expect(stdin).toBe("问题");
      const oIdx = args.indexOf("-o");
      writeFileSync(args[oIdx + 1]!, "codex 回答", "utf-8");
      return "";
    };
    const out = await continueCliChat({
      backend: "codex",
      cmd: "/bin/codex",
      sessionId: "33333333-3333-4333-8333-333333333333",
      question: "问题",
      model: "gpt-x",
      run,
    });
    expect(out).toBe("codex 回答");
    expect(calls[0]).toEqual([
      "exec",
      "--sandbox",
      "read-only",
      "--color",
      "never",
      "resume",
      "33333333-3333-4333-8333-333333333333",
      "-",
      "-m",
      "gpt-x",
      "--skip-git-repo-check",
      "-o",
      expect.any(String),
    ]);
    expect(calls[0]).not.toContain("--ephemeral");
  });
});

describe("parseCodebuddyJsonEnvelope", () => {
  it("parses cbc event-array format (assistant message with output_text blocks)", () => {
    const stdout = JSON.stringify([
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "hi" }],
      },
      { type: "file-history-snapshot", id: "x", timestamp: 1 },
      { type: "reasoning", id: "y", timestamp: 2 },
      {
        type: "message",
        role: "assistant",
        sessionId: "sess-abc",
        content: [
          {
            providerData: { annotations: [] },
            type: "output_text",
            text: "Hello",
          },
        ],
        id: "z",
        timestamp: 3,
      },
      { type: "result", id: "w", timestamp: 4 },
    ]);
    const env = parseCodebuddyJsonEnvelope(stdout);
    expect(env).not.toBeNull();
    expect(env!.response).toBe("Hello");
    expect(env!.sessionId).toBe("sess-abc");
  });

  it("concatenates multiple output_text blocks in one assistant message", () => {
    const stdout = JSON.stringify([
      {
        type: "message",
        role: "assistant",
        sessionId: "s1",
        content: [
          { type: "output_text", text: "Hello " },
          { type: "output_text", text: "world" },
        ],
      },
    ]);
    expect(parseCodebuddyJsonEnvelope(stdout)!.response).toBe("Hello world");
  });

  it("falls back to result event text when assistant message has no content", () => {
    const stdout = JSON.stringify([
      { type: "message", role: "assistant", sessionId: "s2", content: [] },
      { type: "result", result: "fallback text" },
    ]);
    expect(parseCodebuddyJsonEnvelope(stdout)!.response).toBe("fallback text");
  });

  it("returns null for event array with no extractable text", () => {
    const stdout = JSON.stringify([
      { type: "message", role: "user", content: [] },
      { type: "file-history-snapshot" },
    ]);
    expect(parseCodebuddyJsonEnvelope(stdout)).toBeNull();
  });

  it("handles flat single-object format (defensive)", () => {
    const stdout = JSON.stringify({
      response: "flat response",
      sessionId: "flat-sid",
    });
    const env = parseCodebuddyJsonEnvelope(stdout);
    expect(env!.response).toBe("flat response");
    expect(env!.sessionId).toBe("flat-sid");
  });

  it("returns null for invalid JSON", () => {
    expect(parseCodebuddyJsonEnvelope("not json")).toBeNull();
  });
});

describe("codebuddy factory / continueCliChat(PR #35 review #1:argv 形状与 stdin 契约钉死)", () => {
  const envelope = JSON.stringify([
    {
      type: "message",
      role: "assistant",
      sessionId: "sess-cb",
      content: [{ type: "output_text", text: "分析结果" }],
    },
  ]);

  it("captureSession:json 模式 argv + 安全参数单源 + prompt 走 stdin + sessionId 事件", async () => {
    let gotArgs: string[] = [];
    let gotStdin = "";
    const run: Runner = async (_f, args, stdin) => {
      gotArgs = args;
      gotStdin = stdin;
      return envelope;
    };
    const events: Array<{ delta?: string; sessionId?: string }> = [];
    for await (const ev of codebuddyClientFactory({ cmd: "cbc", run }).stream({
      model: "m",
      max_tokens: 10,
      messages: [{ role: "user", content: "hi" }],
      captureSession: true,
    })) {
      events.push(ev);
    }
    expect(gotArgs).toEqual([
      "-p",
      "--output-format",
      "json",
      "--model",
      "m",
      ...CODEBUDDY_SAFETY_ARGS,
    ]);
    // 整个后端建立在「cbc -p 从 stdin 读 prompt」这个契约上 —— argv 里没有
    // prompt 位置参数,契约破了所有调用发的都是空 prompt,必须钉死。
    expect(gotStdin).toContain("hi");
    expect(events.map((e) => e.delta).join("")).toBe("分析结果");
    expect(events.some((e) => e.sessionId === "sess-cb")).toBe(true);
  });

  it("非 captureSession(对比):text 模式 argv + 原文透传", async () => {
    let gotArgs: string[] = [];
    const run: Runner = async (_f, args) => {
      gotArgs = args;
      return "TEXT_OUT";
    };
    expect(await collect(codebuddyClientFactory({ cmd: "cbc", run }))).toBe(
      "TEXT_OUT",
    );
    expect(gotArgs).toEqual([
      "-p",
      "--output-format",
      "text",
      "--model",
      "m",
      ...CODEBUDDY_SAFETY_ARGS,
    ]);
  });

  it("continueCliChat codebuddy:--resume + 安全参数同一单源,问题走 stdin", async () => {
    const calls: Array<{ args: string[]; stdin: string }> = [];
    const run: Runner = async (_f, args, stdin) => {
      calls.push({ args, stdin });
      return "续聊回答";
    };
    const out = await continueCliChat({
      backend: "codebuddy",
      cmd: "/bin/cbc",
      sessionId: "sid-cb",
      question: "为什么该开减伤?",
      model: "hy3",
      run,
    });
    expect(out).toBe("续聊回答");
    expect(calls[0]!.args).toEqual([
      "-p",
      "--output-format",
      "text",
      "--model",
      "hy3",
      "--resume",
      "sid-cb",
      ...CODEBUDDY_SAFETY_ARGS,
    ]);
    expect(calls[0]!.stdin).toBe("为什么该开减伤?");
  });

  it("安全参数形状钉死:--tools 空串与 --max-turns 1 成对(win 空参风险见常量注释)", () => {
    expect([...CODEBUDDY_SAFETY_ARGS]).toEqual([
      "--tools",
      "",
      "--max-turns",
      "1",
    ]);
  });
});

describe("找不到命令的报错跟随界面语言", () => {
  async function notFoundMessage(
    settings: Parameters<typeof resolveAiClient>[0],
  ): Promise<string> {
    vi.mocked(detectLocalCliCached).mockResolvedValueOnce(null);
    const client = resolveAiClient(settings)!;
    const err = await collect(client).catch((e: Error) => e);
    return (err as Error).message;
  }

  it("设置为 en 时,「找不到命令」的报错不含中文", async () => {
    const msg = await notFoundMessage({
      anthropicApiKey: null,
      aiBackend: "claudeCli",
      language: "en",
    });
    expect(msg).toBe(
      "claude command not found: install it first, or enter its full path under Settings → AI analysis → Command path",
    );
    expect(CJK_LEAK.test(msg)).toBe(false);
  });

  it("设置为 zh(或缺省)时仍是原来的中文", async () => {
    const msg = await notFoundMessage({
      anthropicApiKey: null,
      aiBackend: "codex",
    });
    expect(msg).toBe(
      "未检测到 codex 命令:请先安装,或在 设置 → AI 分析 → 命令路径 填写完整路径",
    );
  });
});

// 第 5 单复审 #8:会话号来自命令行的输出,是又一个不受限的字符串。只收像会话号的。
describe("会话号的格式", () => {
  const SENTENCE = "MARK You lost 99999% here";
  const UUID = "b013bd24-0cbc-46fb-a95f-67a267a90c4b";
  const agy = (id: string) =>
    agyClientFactory({
      cmd: "/bin/agy",
      run: async () =>
        JSON.stringify({
          conversation_id: id,
          status: "SUCCESS",
          response: "ok",
        }),
    });
  const cbc = (id: string) =>
    codebuddyClientFactory({
      cmd: "/bin/cbc",
      run: async () =>
        JSON.stringify([
          {
            type: "message",
            role: "assistant",
            sessionId: id,
            content: [{ type: "output_text", text: "ok" }],
          },
        ]),
    });
  const flat = (id: string) =>
    codebuddyClientFactory({
      cmd: "/bin/cbc",
      run: async () => JSON.stringify({ response: "ok", id }),
    });
  const events = async (client: ReturnType<typeof agy>) => {
    const got: unknown[] = [];
    for await (const ev of client.stream({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
      captureSession: true,
    }))
      got.push(ev);
    return got;
  };

  it.each([
    ["agy 一句话", agy(SENTENCE)],
    ["agy 不是 UUID", agy("conv-1")],
    ["agy UUID 后面跟字", agy(UUID + " MARK")],
    ["cbc 一句话", cbc(SENTENCE)],
    ["cbc 像命令行选项", cbc("--dangerously-skip-permissions")],
    ["cbc 太长", cbc("a".repeat(65))],
    ["cbc 单对象一句话", flat(SENTENCE)],
  ])("%s:回答照收,会话号不要", async (_n, client) => {
    expect(await events(client)).toEqual([{ delta: "ok" }]);
  });

  it.each([
    ["agy", agy(UUID), UUID],
    ["cbc UUID", cbc(UUID), UUID],
    ["cbc 短号", cbc("sess_cb-1"), "sess_cb-1"],
  ])("%s:正常的会话号照收", async (_n, client, id) => {
    expect(await events(client)).toEqual([{ delta: "ok" }, { sessionId: id }]);
  });

  it.each([
    ["claudeCli", "sid-1"],
    ["agy", SENTENCE],
    ["codex", "--last"],
    ["codebuddy", "--dangerously-skip-permissions"],
  ] as const)(
    "%s 续聊:旧缓存里不像会话号的不进命令行",
    async (backend, sessionId) => {
      const run = vi.fn(async () => "x");
      await expect(
        continueCliChat({
          backend,
          cmd: "/bin/x",
          sessionId,
          question: "q",
          model: "m",
          run,
        }),
      ).rejects.toThrow();
      expect(run).not.toHaveBeenCalled();
    },
  );
});

// 第 5 单复审 #7:agy 自己报了原因的,要按原因分类,不能都落到「没跑成」。
describe("agy 的结构化错误", () => {
  const failed = async (diagnostic: unknown) => {
    const client = agyClientFactory({
      cmd: "/bin/agy",
      run: async () => {
        throw new CliExitError(
          "agy",
          1,
          `log line\nAGY_ERROR: ${JSON.stringify(diagnostic)}\n`,
        );
      },
    });
    const err = await collect(client).catch((e: unknown) => e);
    return publicAiError(err, "agy", "zh");
  };

  it.each([
    ["RESOURCE_EXHAUSTED", "quota"],
    ["UNAUTHENTICATED", "notLoggedIn"],
    ["UNAVAILABLE", "busy"],
    ["DEADLINE_EXCEEDED", "timeout"],
  ])("状态 %s → %s;原文不外发", async (status, code) => {
    for (const short_error of ["MARK went wrong", undefined]) {
      const e = await failed({ status, short_error });
      expect(e.code).toBe(code);
      expect(JSON.stringify(e)).not.toMatch(/MARK/);
    }
  });

  it("状态优先于文字;认不得的状态才看文字", async () => {
    expect(
      (await failed({ status: "UNAUTHENTICATED", short_error: "rate limit" }))
        .code,
    ).toBe("notLoggedIn");
    expect(
      (await failed({ status: "ERROR", short_error: "quota exceeded" })).code,
    ).toBe("quota");
    for (const status of ["constructor", 7, undefined])
      expect((await failed({ status, short_error: "MARK odd" })).code).toBe(
        "cliFailed",
      );
  });

  it("额度的恢复时间照样取得到;说不清的不给", async () => {
    const status = "RESOURCE_EXHAUSTED";
    const at = Date.now();
    const e = await failed({ status, short_error: "Resets in 4h2m18s." });
    expect(e.resetAt! - at).toBeGreaterThan(4 * 3_600_000);
    expect(e.resetAt! - at).toBeLessThan(4 * 3_600_000 + 5 * 60_000);
    expect(
      await failed({ status, short_error: "Resets in MARK 5 days" }),
    ).not.toHaveProperty("resetAt");
  });

  it("命令成功退出、信封里报的状态也认", async () => {
    const client = agyClientFactory({
      cmd: "/bin/agy",
      run: async () =>
        JSON.stringify({ status: "UNAUTHENTICATED", response: "" }),
    });
    const err = await (async () => {
      for await (const _ of client.stream({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content: "hi" }],
        captureSession: true,
      })) {
        /* drain */
      }
    })().catch((e: unknown) => e);
    expect(publicAiError(err, "agy", "zh").code).toBe("notLoggedIn");
  });
});
