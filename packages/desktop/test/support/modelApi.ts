/** The model APIs as their real clients see them: `fetch` answers with a server
 * stream the test writes event by event. */
export interface ApiCall {
  /** The request's text, system prompt first. */
  prompt: string;
  aborted(): boolean;
  /** Its connection is closed, by either side. */
  over(): boolean;
  /** Opens a block; `text` also starts writing. */
  start(kind?: "text" | "thinking"): void;
  write(text: string): void;
  ping(): void;
  /** The stop reason and `message_stop` (or not), then the connection
   * closes. */
  stop(reason?: string, last?: boolean): void;
  /** The connection closes, and that is all. */
  drop(): void;
  /** The service says in the middle of it that it failed, then ends the stream
   * as it always does. */
  fail(): void;
  /** One frame arrives broken; the rest, and the usual end, are fine. */
  garble(): void;
  /** A whole answer. */
  answer(text: string): void;
  /** Refused with this status before anything was sent. `hangs`: the error's
   * own text starts and never ends. */
  refuse(status: number, hangs?: boolean): void;
}

/** The raw side of one request. */
function connection(init: RequestInit | undefined) {
  const bytes = new TextEncoder();
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start: (c) => void (out = c),
  });
  let respond!: (r: Response) => void;
  let fail!: (e: unknown) => void;
  const response = new Promise<Response>((res, rej) => {
    respond = res;
    fail = rej;
  });
  let open = true;
  let answered = false;
  const signal = init?.signal;
  const abort = () => {
    const why = new DOMException("aborted", "AbortError");
    fail(why);
    if (open) out.error(why);
    open = false;
  };
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  const head = (status: number, type: string) => {
    if (!answered)
      respond(
        new Response(stream, {
          status,
          // the SDK asks again after this long
          headers: { "content-type": type, "retry-after-ms": "1000" },
        }),
      );
    answered = true;
  };
  return {
    response,
    aborted: () => signal?.aborted === true,
    over: () => !open,
    send(text: string, status = 200, type = "text/event-stream") {
      if (!open) return;
      head(status, type);
      out.enqueue(bytes.encode(text));
    },
    close() {
      if (open) out.close();
      open = false;
    },
  };
}
const refusal =
  (to: ReturnType<typeof connection>): ApiCall["refuse"] =>
  (status, hangs) => {
    to.send('{"type":"error"', status, "application/json");
    if (hangs) return;
    to.send(',"error":{}}');
    to.close();
  };

export function anthropicFetch(onCall: (call: ApiCall) => void): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      system?: string;
      messages: { content: string }[];
    };
    const to = connection(init);
    const send = (type: string, data: object = {}) =>
      to.send(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    let index = -1;
    const call: ApiCall = {
      prompt: [body.system, ...body.messages.map((m) => m.content)].join("\n"),
      aborted: to.aborted,
      over: to.over,
      start(kind = "text") {
        if (index < 0)
          send("message_start", {
            message: {
              id: "msg",
              type: "message",
              role: "assistant",
              model: "m",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          });
        else send("content_block_stop", { index });
        index++;
        send("content_block_start", {
          index,
          content_block:
            kind === "text"
              ? { type: "text", text: "" }
              : { type: "thinking", thinking: "", signature: "" },
        });
      },
      write: (text) =>
        send("content_block_delta", {
          index,
          delta: { type: "text_delta", text },
        }),
      ping: () => send("ping"),
      stop(reason = "end_turn", last = true) {
        send("content_block_stop", { index });
        send("message_delta", {
          delta: { stop_reason: reason, stop_sequence: null },
          usage: { output_tokens: 1 },
        });
        if (last) send("message_stop");
        call.drop();
      },
      drop: to.close,
      fail() {
        send("error", { error: { type: "overloaded_error", message: "x" } });
        call.drop();
      },
      garble() {
        to.send('event: content_block_delta\ndata: {"type":"content_bl\n\n');
        call.stop();
      },
      answer(text) {
        call.start();
        call.write(text);
        call.stop();
      },
      refuse: refusal(to),
    };
    onCall(call);
    return to.response;
  }) as typeof fetch;
}

/** DeepSeek's: OpenAI frames, and `[DONE]`. */
export function deepseekFetch(onCall: (call: ApiCall) => void): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      messages: { content: string }[];
    };
    const to = connection(init);
    const frame = (choice: object) =>
      to.send(`data: ${JSON.stringify({ choices: [choice] })}\n`);
    const call: ApiCall = {
      prompt: body.messages.map((m) => m.content).join("\n"),
      aborted: to.aborted,
      over: to.over,
      start: (kind = "text") =>
        frame({
          delta: kind === "text" ? { content: "" } : { reasoning_content: "…" },
        }),
      write: (text) => frame({ delta: { content: text } }),
      ping: () => to.send(": keep-alive\n"),
      stop(reason = "end_turn", last = true) {
        frame({
          delta: {},
          finish_reason:
            { end_turn: "stop", max_tokens: "length" }[reason] ?? reason,
        });
        if (last) to.send("data: [DONE]\n");
        to.close();
      },
      drop: to.close,
      fail() {
        to.send(
          'data: {"error":{"message":"stream interrupted","type":"server_error"}}\n',
        );
        to.send("data: [DONE]\n");
        to.close();
      },
      garble() {
        to.send('data: {"choices":[{"delta":{"content":" LOST\n');
        call.stop();
      },
      answer(text) {
        call.write(text);
        call.stop();
      },
      refuse: refusal(to),
    };
    onCall(call);
    return to.response;
  }) as typeof fetch;
}

/** Both, by address. */
export function modelFetch(onCall: (call: ApiCall) => void): typeof fetch {
  const anthropic = anthropicFetch(onCall);
  const deepseek = deepseekFetch(onCall);
  return ((url: unknown, init?: RequestInit) =>
    (String(url).includes("deepseek") ? deepseek : anthropic)(
      url as string,
      init,
    )) as typeof fetch;
}
