import { describe, expect, it } from "vitest";

import { AiError, CliExitError, publicAiError } from "./aiErrors";
import { withVersionHint } from "./localAiBackends";

// 后端失败只给一句固定的话(复审 A3)。每条原文都埋标记和路径,输出里都不能有。

const say = (err: unknown, backend = "claudeCli", lang = "zh") =>
  publicAiError(err, backend as never, lang as never);
const exit = (stderr: string, code: number | null = 1) =>
  new CliExitError("/Users/someone/bin/x", code, stderr);
const http = (status: number, message = "MARK") =>
  Object.assign(new Error(`${status} ${message}`), { status });

describe("publicAiError", () => {
  it.each([
    ["Claude 登录过期", exit("MARK Failed to authenticate"), "notLoggedIn"],
    ["订阅额度", new AiError("You've hit your limit · MARK"), "quota"],
    ["订阅额度(每周)", exit("hit your weekly limit MARK"), "quota"],
    ["agy 额度", exit("RESOURCE_EXHAUSTED MARK"), "quota"],
    ["key 不对", http(401), "keyRejected"],
    ["请求太多", http(429), "quota"],
    [
      "余额不足也是 400",
      http(400, "Your credit balance is too low MARK"),
      "quota",
    ],
    ["其他 400", http(400), "rejected"],
    ["过载", http(529), "busy"],
    ["流中途过载", new Error('{"type":"overloaded_error"} MARK'), "busy"],
    [
      "模型用不了",
      exit("The model MARK does not exist or you lack access"),
      "modelUnavailable",
    ],
    ["断网", new Error("getaddrinfo ENOTFOUND api MARK"), "network"],
    [
      "填的命令不存在",
      Object.assign(new Error("spawn /Users/someone/x ENOENT"), {
        code: "ENOENT",
      }),
      "cliNotFound",
    ],
    ["退出码", exit("MARK at 83%", 3), "cliFailed"],
    ["CLI 自己的一句话", new AiError("bad output: MARK"), "cliFailed"],
    ["认不出", new Error("MARK"), "unknown"],
    ["不是 Error", "MARK", "unknown"],
  ])("%s", (_name, err, code) => {
    for (const lang of ["zh", "en"]) {
      const r = say(err, "claudeCli", lang);
      expect(r.code).toBe(code);
      expect(r.message).not.toMatch(/MARK|someone|83%|undefined|[{}]/);
    }
  });

  // 第 5 单第 3 轮复审 #7:整条「诊断 → 公开提示」
  it.each([
    ["普通 stderr", "Individual quota reached. Resets in 12m5s."],
    [
      "认不得的状态",
      `AGY_ERROR: ${JSON.stringify({ status: "SOMETHING_NEW", short_error: "Individual quota reached. Resets in 12m5s." })}`,
    ],
    [
      "没有状态",
      `AGY_ERROR: ${JSON.stringify({ short_error: "Individual quota reached. Resets in 12m5s." })}`,
    ],
  ])("agy 额度用完(%s):说额度,带恢复时间", async (_n, stderr) => {
    const from = Date.now();
    const r = await withVersionHint(
      () => Promise.reject(exit(stderr)),
      "agy",
      Promise.resolve({ ok: true, version: "1.0.0" }),
    ).then(
      () => null as never,
      (e) => say(e, "agy"),
    );
    expect(r.code).toBe("quota");
    expect(r.resetAt! - from).toBeGreaterThan(12 * 60_000);
    expect(r.resetAt! - from).toBeLessThan(14 * 60_000);
    expect(r.message).not.toMatch(/Individual|12m5s|SOMETHING/);
  });

  it("能照着做的说清楚:登录命令、退出码、版本号", async () => {
    expect(say(exit("not logged in"), "codex").message).toContain(
      "codex login",
    );
    const hinted = (version: string) =>
      withVersionHint(
        () => Promise.reject(exit("MARK", 3)),
        "claude",
        Promise.resolve({ ok: true, version }),
      ).then(
        () => null,
        (e) => say(e).message,
      );
    expect(await hinted("2.1.0")).toContain(
      "claude 运行出错(退出码 3,版本 2.1.0)。",
    );
    // a first line that is no version number is left out
    expect(await hinted("MARK build")).toContain("claude 运行出错(退出码 3)。");
  });
});
