// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { AI_STALL_MS } from "./aiBudgets";
import { classifyAiError } from "./aiErrors";
import { __letStrangersAsk, __resetAiQuit, beginAiQuit } from "./aiQuit";
import { openaiClientFactory } from "./openaiClient";

__letStrangersAsk(true);
afterEach(() => {
  vi.useRealTimers();
  __resetAiQuit();
});

const frame = (o: object) => `event: ${(o as { type: string }).type}\ndata: ${JSON.stringify(o)}\n\n`;
const text = (delta: string) => frame({ type: "response.output_text.delta", delta });
const OUTPUT = [
  { type: "reasoning", id: "r", encrypted_content: "ENC" },
  { type: "message", role: "assistant", content: [{ type: "output_text", text: "你好" }] },
];
const USAGE = {
  input_tokens: 100,
  input_tokens_details: { cached_tokens: 70, cache_write_tokens: 20 },
  output_tokens: 9,
};
const done = frame({ type: "response.completed", response: { output: OUTPUT, usage: USAGE } });

function server(chunks: (string | Uint8Array)[] | Response) {
  const bodies: Record<string, unknown>[] = [];
  const inits: RequestInit[] = [];
  const fetchImpl = (async (_u: unknown, init: RequestInit) => {
    inits.push(init);
    bodies.push(JSON.parse(String(init.body)));
    if (chunks instanceof Response) return chunks;
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(c) {
          for (const x of chunks) c.enqueue(typeof x === "string" ? enc.encode(x) : x);
          c.close();
        },
      }),
    );
  }) as unknown as typeof fetch;
  return { bodies, inits, fetchImpl };
}
async function run(s: ReturnType<typeof server>, over: object = {}) {
  const out = { text: "", blocks: undefined as unknown, usage: undefined as unknown };
  for await (const ev of openaiClientFactory("sk-proj-a_b-c", s.fetchImpl, "zh").stream({
    model: "gpt-6.2-sol",
    max_tokens: 32_000,
    system: "SYS",
    messages: [{ role: "user", content: "q" }],
    ...over,
  })) {
    if (ev.delta) out.text += ev.delta;
    if (ev.blocks) out.blocks = ev.blocks;
    if (ev.usage) out.usage = ev.usage;
  }
  return out;
}

describe("OpenAI API", () => {
  it("一问一答:系统指令是开头的 developer 消息,不留存在 OpenAI 那边", async () => {
    const s = server([text("你"), text("好"), done]);
    expect(await run(s)).toEqual({ text: "你好", blocks: undefined, usage: undefined });
    expect(s.bodies[0]).toEqual({
      model: "gpt-6.2-sol",
      stream: true,
      store: false,
      max_output_tokens: 32_000,
      input: [
        { role: "developer", content: "SYS" },
        { role: "user", content: "q" },
      ],
    });
    expect((s.inits[0]!.headers as Record<string, string>).authorization).toBe("Bearer sk-proj-a_b-c");
  });

  it("接着聊:上一条回复的全部内容(含思考)原样带回,并报用量", async () => {
    const s = server([text("x"), done]);
    const r = await run(s, {
      ongoing: true,
      messages: [
        { role: "user", content: "1" },
        { role: "assistant", content: "你好", blocks: OUTPUT },
        { role: "user", content: "2" },
      ],
    });
    expect(s.bodies[0]!.input).toEqual([
      { role: "developer", content: "SYS" },
      { role: "user", content: "1" },
      ...OUTPUT,
      { role: "user", content: "2" },
    ]);
    expect(s.bodies[0]!.reasoning).toEqual({ context: "all_turns" });
    expect(r.blocks).toEqual(OUTPUT);
    expect(r.usage).toEqual({ input: 10, cached: 70, written: 20, output: 9 });
  });

  it("一个字的字节分在两块里也不坏", async () => {
    const all = new TextEncoder().encode(text("龙息术") + done);
    const s = server([all.slice(0, 75), all.slice(75, 76), all.slice(76)]);
    expect((await run(s)).text).toBe("龙息术");
  });

  it.each([
    ["没有结束事件就断了", [text("半")], "cutOff"],
    ["到了上限", [text("半"), frame({ type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } })], "cutOff"],
    ["中途失败", [text("半"), frame({ type: "response.failed", response: { error: { code: "server_error", message: "x" } } })], "cutOff"],
    ["错误事件", [frame({ type: "error", message: "x" })], "cutOff"],
    ["读不懂的一行", [text("半"), "data: {oops\n\n", done], "cutOff"],
    ["一个字都没有(拒答)", [done.replace('"output_text"', '"refusal"')], "unknown"],
  ])("不完整不算答完:%s", async (_n, chunks, code) => {
    const e = await run(server(chunks)).catch((x: unknown) => x);
    expect(classifyAiError(e).code).toBe(code);
  });

  it.each([
    [401, "keyRejected"],
    [404, "modelUnavailable"],
    [429, "quota"],
    [400, "rejected"],
    [503, "busy"],
  ])("HTTP %i → %s;报错里不带 key", async (status, code) => {
    const body = JSON.stringify({ error: { message: "bad key sk-proj-a_b-c and sk-other_x-1" } });
    const e = (await run(server(new Response(body, { status }))).catch((x: unknown) => x)) as Error;
    expect(classifyAiError(e).code).toBe(code);
    expect(e.message).not.toMatch(/a_b-c|other_x/);
  });

  it("思考时没有内容不算卡住;写到一半不动了才算", async () => {
    vi.useFakeTimers();
    let push!: (s: string) => void;
    const fetchImpl = (async () =>
      new Response(new ReadableStream({
        start(c) { push = (s) => c.enqueue(new TextEncoder().encode(s)); },
      }))) as unknown as typeof fetch;
    let end = "";
    const going = (async () => {
      for await (const _ of openaiClientFactory("k", fetchImpl, "zh").stream({
        model: "m", max_tokens: 1, messages: [{ role: "user", content: "q" }],
      }));
    })().catch((e: unknown) => (end = classifyAiError(e).code));
    await vi.advanceTimersByTimeAsync(0);
    push(frame({ type: "response.created" }));
    await vi.advanceTimersByTimeAsync(AI_STALL_MS * 3);
    expect(end).toBe("");
    push(text("半"));
    await vi.advanceTimersByTimeAsync(AI_STALL_MS + 1);
    await going;
    expect(end).toBe("timeout");
  });

  it("应用要退出了:不再发请求", async () => {
    const s = server([done]);
    beginAiQuit();
    await expect(run(s)).rejects.toThrow("aborted");
    expect(s.bodies).toEqual([]);
  });
});
