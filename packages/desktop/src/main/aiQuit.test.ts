import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { realClientFactory } from "./ai";
import {
  __resetAiQuit,
  beginAiQuit,
  byClick,
  FREE_TO_ASK,
  freeToAsk,
  mayAsk,
  sendRequest,
  withPermit,
} from "./aiQuit";
import { deepseekClientFactory } from "./deepseekClient";
import { defaultRun } from "./localAiBackends";

// 第 6 单复审 t6r4:没有许可的自动路径漏过一次(学习归并),默认就该是拒绝
afterEach(() => {
  __resetAiQuit();
  vi.unstubAllGlobals();
});

const ask = async (client: ReturnType<typeof realClientFactory>) => {
  for await (const _ of client.stream({
    model: "m",
    max_tokens: 1,
    messages: [{ role: "user", content: "x" }],
  }));
};
const CLIENTS: Record<string, () => Promise<unknown>> = {
  anthropic: () => ask(realClientFactory("k")),
  deepseek: () => ask(deepseekClientFactory("k")),
  cli: () => defaultRun(process.execPath, ["-e", "0"], ""),
};

describe("谁可以发请求", () => {
  it.each(Object.entries(CLIENTS))(
    "%s:没有许可就不发;点过的发,账上记一笔",
    async (name, call) => {
      const fetch = vi.fn(async () => new Response("{}", { status: 400 }));
      vi.stubGlobal("fetch", fetch);
      await expect(call()).rejects.toThrow("aborted");
      expect(fetch).not.toHaveBeenCalled();
      const sent = vi.fn();
      await withPermit({ may: () => true, sent }, call).catch(() => {});
      expect(sent).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(name === "cli" ? 0 : 1);
      sent.mockClear();
      await expect(
        withPermit({ may: () => false, sent }, call),
      ).rejects.toThrow("aborted");
      expect(sent).not.toHaveBeenCalled();
    },
  );

  it("许可跟着它引起的事走;退出之后谁都不行", async () => {
    expect(mayAsk()).toBe(false);
    let may = true;
    let later: Promise<boolean> | undefined;
    withPermit({ may: () => may }, () => {
      later = new Promise((r) => setTimeout(r, 1)).then(() => sendRequest());
    });
    may = false;
    expect(await later).toBe(false);
    const click = byClick("learning again", () => mayAsk());
    expect(click()).toBe(true);
    beginAiQuit();
    expect([click(), withPermit(freeToAsk("analysis"), mayAsk)]).toEqual([
      false,
      false,
    ]);
  });

  it("不要许可的名单:main 里用到的正好是这几处,一处一次", () => {
    const used = readdirSync(join(import.meta.dirname))
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .filter((f) => f !== "aiQuit.ts")
      .flatMap((f) => [
        ...readFileSync(join(import.meta.dirname, f), "utf8").matchAll(
          /\b(?:freeToAsk|byClick)\(\s*"([^"]+)"/g,
        ),
      ])
      .map((m) => m[1]!);
    expect(used.sort()).toEqual([...FREE_TO_ASK].sort());
  });
});
