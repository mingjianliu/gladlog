// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CoachMessage } from "../shared/globalCoach";
import type { AnthropicLike } from "./ai";
import { __letStrangersAsk } from "./aiQuit";
import { openTalk, trimTranscript } from "./globalCoachModel";

__letStrangersAsk(true);
afterEach(() => vi.unstubAllGlobals());
const signal = new AbortController().signal;
const base = { lang: "zh" as const, system: "SYS", turnId: "t2" };
const before = (): CoachMessage[] => [
  { turnId: "t1", role: "user", content: "Q1" },
  { turnId: "t1", role: "assistant", content: "<query>A</query>" },
  { turnId: "t1", role: "user", content: "ROWS" },
  { turnId: "t1", role: "assistant", content: "A1" },
];

describe("本地 CLI", () => {
  const cli = (session: string | null = "s-new") => {
    const prompts: string[] = [];
    const client: AnthropicLike = {
      async *stream(p) {
        prompts.push(`start ${p.system}|${p.messages[0]!.content}`);
        yield { delta: "r1" };
        if (session) yield { sessionId: session };
      },
    };
    return { prompts, client };
  };
  const open = (
    o: Partial<Parameters<typeof openTalk>[0]>,
    c: ReturnType<typeof cli>,
    resume: (q: string, id: string) => Promise<string>,
  ) =>
    openTalk({
      ...base,
      backend: "codex",
      model: "gpt-6.2-astra",
      session: null,
      transcript: [],
      settings: { anthropicApiKey: null },
      client: c.client,
      resume: (i) => resume(i.question, i.sessionId),
      ...o,
    })!;

  it("第一句开新会话,之后只发新的一句", async () => {
    const c = cli();
    const sent: string[] = [];
    const transcript: CoachMessage[] = [];
    const t = open({ transcript }, c, async (q, id) => (sent.push(`${id}|${q}`), "r2"));
    expect(await t.say("one", signal)).toBe("r1");
    expect(await t.say("two", signal)).toBe("r2");
    expect(c.prompts).toEqual(["start SYS|one"]);
    expect(sent).toEqual(["s-new|two"]);
    expect(t.session()).toEqual({ backend: "codex", model: "gpt-6.2-astra", id: "s-new" });
    expect(transcript.map((m) => [m.turnId, m.role, m.content])).toEqual([
      ["t2", "user", "one"], ["t2", "assistant", "r1"],
      ["t2", "user", "two"], ["t2", "assistant", "r2"],
    ]);
  });

  it("会话接不上:带着存下的整段来回重开,接着答", async () => {
    const c = cli();
    const t = open(
      { transcript: before(), session: { backend: "codex", model: "gpt-6.2-astra", id: "gone" } },
      c,
      async () => { throw new Error("no such session"); },
    );
    expect(await t.say("Q2", signal)).toBe("r1");
    for (const part of ["Q1", "<query>A</query>", "ROWS", "A1", "Q2"])
      expect(c.prompts[0]).toContain(part);
    expect(t.session()!.id).toBe("s-new");
  });

  it("换了后端或模型:不续旧会话", async () => {
    const c = cli();
    const resume = vi.fn(async () => "no");
    await open(
      { transcript: before(), session: { backend: "codex", model: "other", id: "s-old" } },
      c, resume,
    ).say("Q2", signal);
    expect(resume).not.toHaveBeenCalled();
    expect(c.prompts[0]).toContain("ROWS");
  });

  it("用户停止:不重开,也不记进来回", async () => {
    const c = cli();
    const ac = new AbortController();
    const transcript = before();
    const t = open(
      { transcript, session: { backend: "codex", model: "gpt-6.2-astra", id: "s" } },
      c,
      async () => { ac.abort(); throw new Error("aborted"); },
    );
    await expect(t.say("Q2", ac.signal)).rejects.toThrow("aborted");
    expect(c.prompts).toEqual([]);
    expect(transcript).toHaveLength(4);
  });
});

describe("API key", () => {
  const sse = (events: object[]) =>
    new Response(
      events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  const reply = (text: string) =>
    sse([
      { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 7, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "SIG" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } },
      { type: "message_stop" },
    ]);
  const anthropic = (over = {}) =>
    openTalk({
      ...base,
      backend: "anthropic",
      model: "claude-opus-5-5",
      session: null,
      transcript: [],
      settings: { anthropicApiKey: "k" },
      ...over,
    });

  it("Anthropic:每次带上全部来回,开头逐字不变,要求缓存,思考原样带回", async () => {
    const bodies: { messages: unknown[]; system: unknown; cache_control: unknown }[] = [];
    vi.stubGlobal("fetch", async (_u: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return reply(`r${bodies.length}`);
    });
    const used: unknown[] = [];
    const t = anthropic({ onUsage: (u: unknown) => used.push(u) })!;
    expect(await t.say("one", signal)).toBe("r1");
    expect(await t.say("two", signal)).toBe("r2");
    await t.say("three", signal);
    expect(bodies.map((b) => b.messages.length)).toEqual([1, 3, 5]);
    for (let i = 1; i < bodies.length; i++)
      expect(JSON.stringify(bodies[i]!.messages.slice(0, bodies[i - 1]!.messages.length))).toBe(
        JSON.stringify(bodies[i - 1]!.messages),
      );
    for (const b of bodies) {
      expect(b.system).toBe("SYS");
      expect(b.cache_control).toEqual({ type: "ephemeral" });
    }
    expect(bodies[1]!.messages[1]).toEqual({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "", signature: "SIG" },
        expect.objectContaining({ type: "text", text: "r1" }),
      ],
    });
    expect(used[0]).toEqual({ input: 5, cached: 90, written: 7, output: 3 });
    expect(t.session()).toBeNull();
  });

  it("思考被拒收(比如换了 key):去掉思考重发一次,之后也不再带", async () => {
    const bodies: { messages: { content: unknown }[] }[] = [];
    vi.stubGlobal("fetch", async (_u: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 2
        ? new Response('{"type":"error","error":{"type":"invalid_request_error","message":"thinking block"}}', { status: 400, headers: { "content-type": "application/json" } })
        : reply("r");
    });
    const transcript: CoachMessage[] = [];
    const t = anthropic({ transcript })!;
    await t.say("one", signal);
    expect(await t.say("two", signal)).toBe("r");
    expect(bodies).toHaveLength(3);
    expect(Array.isArray(bodies[1]!.messages[1]!.content)).toBe(true);
    expect(bodies[2]!.messages[1]!.content).toBe("r");
    expect(transcript[1]!.blocks).toBeUndefined();
  });

  it("指令变了(应用更新、换语言):旧的思考不带", async () => {
    let body: { messages: { content: unknown }[] } | undefined;
    vi.stubGlobal("fetch", async (_u: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return reply("r");
    });
    const transcript: CoachMessage[] = [];
    await anthropic({ transcript })!.say("one", signal);
    await anthropic({ transcript, system: "SYS2" })!.say("two", signal);
    expect(body!.messages[1]!.content).toBe("r");
  });

  it("OpenAI:同样带全部来回和思考", async () => {
    const bodies: { input: unknown[] }[] = [];
    const output = [{ type: "reasoning", encrypted_content: "E" }, { type: "message", role: "assistant", content: [{ type: "output_text", text: "r" }] }];
    vi.stubGlobal("fetch", async (_u: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(
        `data: {"type":"response.output_text.delta","delta":"r"}\n\ndata: ${JSON.stringify({ type: "response.completed", response: { output } })}\n\n`,
      );
    });
    const t = openTalk({
      ...base, backend: "openai", model: "gpt-6.2-sol", session: null, transcript: [],
      settings: { anthropicApiKey: null, openaiApiKey: "k" },
    })!;
    await t.say("one", signal);
    await t.say("two", signal);
    expect(bodies[1]!.input).toEqual([...bodies[0]!.input, ...output, { role: "user", content: "two" }]);
  });

  it("换了模型:旧的思考不带,文字照带", async () => {
    let body: { messages: unknown[] } | undefined;
    vi.stubGlobal("fetch", async (_u: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return reply("r");
    });
    const transcript: CoachMessage[] = [
      { turnId: "t1", role: "user", content: "Q1" },
      { turnId: "t1", role: "assistant", content: "A1", from: "anthropic:claude-opus-5:x", blocks: [{ type: "thinking" }] },
    ];
    await anthropic({ transcript })!.say("Q2", signal);
    expect(body!.messages[1]).toEqual({ role: "assistant", content: "A1" });
  });

  it("DeepSeek:同样带全部来回,只有文字", async () => {
    let body: { messages: unknown[] } | undefined;
    vi.stubGlobal("fetch", async (_u: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response('data: {"choices":[{"delta":{"content":"r"},"finish_reason":"stop"}]}\ndata: [DONE]\n');
    });
    const t = openTalk({
      ...base, backend: "deepseek", model: "deepseek-v4-pro", session: null,
      transcript: before(), settings: { anthropicApiKey: null, deepseekApiKey: "k" },
    })!;
    expect(await t.say("Q2", signal)).toBe("r");
    expect(body!.messages).toEqual([
      { role: "system", content: "SYS" },
      ...before().map(({ role, content }) => ({ role, content })),
      { role: "user", content: "Q2" },
    ]);
  });

  it("没填 key:没有可用的后端", () => {
    expect(anthropic({ settings: { anthropicApiKey: null } })).toBeNull();
  });
});

describe("来回太长时", () => {
  it("从最早的一题起只留问答,当前这题不动,思考全去掉", () => {
    const long = "x".repeat(100);
    const t: CoachMessage[] = [
      { turnId: "a", role: "user", content: "Qa" },
      { turnId: "a", role: "assistant", content: "query", blocks: [1] },
      { turnId: "a", role: "user", content: long },
      { turnId: "a", role: "assistant", content: "Aa", blocks: [1] },
      { turnId: "b", role: "user", content: "Qb" },
      { turnId: "b", role: "assistant", content: "query", blocks: [1] },
    ];
    expect(trimTranscript(structuredClone(t), "b", 1_000)).toEqual(t);
    const cut = trimTranscript(structuredClone(t), "b", 60);
    expect(cut.map((m) => m.content)).toEqual(["Qa", "Aa", "Qb", "query"]);
    expect(cut.every((m) => m.blocks === undefined)).toBe(true);
  });

  it("超了就一次剪到一半以下,不然每问一题都要重剪、缓存每次作废", () => {
    const t: CoachMessage[] = ["a", "b", "c"].flatMap((turnId) => [
      { turnId, role: "user" as const, content: "Q" },
      { turnId, role: "user" as const, content: "x".repeat(40) },
      { turnId, role: "assistant" as const, content: "A" },
    ]);
    expect(trimTranscript(t, "d", 100).map((m) => m.content.length)).toEqual([1, 1, 1, 1, 1, 40, 1]);
  });
});
