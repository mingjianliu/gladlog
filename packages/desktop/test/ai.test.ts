import { describe, expect, it, vi } from "vitest";

import { realClientFactory } from "../src/main/ai";
import {
  __letStrangersAsk,
  __resetAiQuit,
  beginAiQuit,
} from "../src/main/aiQuit";

// these call the clients directly, on nobody's behalf
__letStrangersAsk(true);

const sdkAbortSpy = vi.fn();
const sdkStreamOptions: unknown[] = [];
vi.mock("@anthropic-ai/sdk", () => ({
  Anthropic: class {
    messages = {
      stream: (_body: unknown, options?: unknown) => (
        sdkStreamOptions.push(options),
        {
          abort: sdkAbortSpy,
          async *[Symbol.asyncIterator]() {
            yield {
              type: "content_block_delta",
              delta: { type: "text_delta", text: "hi" },
            };
            yield {
              type: "content_block_delta",
              delta: { type: "text_delta", text: "more" },
            };
          },
        }
      ),
    };
  },
}));

describe("ai client factory", () => {
  it("realClientFactory:消费方提前 break → 底层 SDK 流被 abort", async () => {
    sdkAbortSpy.mockClear();
    const stream = realClientFactory("sk-test").stream({
      model: "m",
      max_tokens: 16,
      messages: [{ role: "user", content: "c" }],
    });
    for await (const event of stream) {
      expect(event.delta).toBe("hi");
      break;
    }
    expect(sdkAbortSpy).toHaveBeenCalled();
  });

  it("realClientFactory:调用方的 signal 交给 SDK 请求本身(codex 50-SR-01 #2:挂住的 next() 期间 finally 跑不到)", async () => {
    sdkStreamOptions.length = 0;
    const ac = new AbortController();
    for await (const _ of realClientFactory("sk-test").stream({
      model: "m",
      max_tokens: 16,
      messages: [{ role: "user", content: "c" }],
      signal: ac.signal,
    }))
      break;
    for await (const _ of realClientFactory("sk-test").stream({
      model: "m",
      max_tokens: 16,
      messages: [{ role: "user", content: "c" }],
    }))
      break;
    const [own, none] = sdkStreamOptions as { signal: AbortSignal }[];
    expect([own!.signal.aborted, none!.signal.aborted]).toEqual([false, false]);
    ac.abort();
    expect([own!.signal.aborted, none!.signal.aborted]).toEqual([true, false]);
  });

  // 第 5 单第 10 轮复审 #1
  it("退出开始后:正在路上的请求中止(SDK 自己会重试),新的不再发", async () => {
    sdkStreamOptions.length = 0;
    const ask = async (signal?: AbortSignal) => {
      for await (const _ of realClientFactory("sk-test").stream({
        model: "m",
        max_tokens: 16,
        messages: [{ role: "user", content: "c" }],
        signal,
      }))
        break;
    };
    await ask();
    await ask(new AbortController().signal);
    beginAiQuit();
    expect(
      sdkStreamOptions.map(
        (o) => (o as { signal: AbortSignal }).signal.aborted,
      ),
    ).toEqual([true, true]);
    await expect(ask()).rejects.toThrow(/^aborted$/);
    expect(sdkStreamOptions).toHaveLength(2);
    __resetAiQuit();
  });
});
