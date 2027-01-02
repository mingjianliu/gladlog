import { type Language, translate } from "../shared/i18n/index";
import type { AiMessage, AnthropicLike } from "./ai";
import { AI_CALL_TIMEOUT_MS, AI_STALL_MS } from "./aiBudgets";
import { AiError, codeOfStatus } from "./aiErrors";
import { aiQuitSignal, sendRequest } from "./aiQuit";
import { raceAgainstWatchdogs, scrubSecrets } from "./apiWatch";

/** The OpenAI API with the user's own key (Responses API, read as a stream).
 * Not local: the prompt leaves the machine for api.openai.com. */
const OPENAI_URL = "https://api.openai.com/v1/responses";

interface StreamEvent {
  type?: string;
  /** response.output_text.delta */
  delta?: string;
  /** error */
  message?: string;
  response?: {
    output?: unknown[];
    usage?: {
      input_tokens?: number;
      input_tokens_details?: {
        cached_tokens?: number;
        cache_write_tokens?: number;
      };
      output_tokens?: number;
    };
    error?: { code?: string; message?: string } | null;
    incomplete_details?: { reason?: string } | null;
  };
}

const inputOf = (m: AiMessage): unknown[] =>
  m.blocks ?? [{ role: m.role, content: m.content }];

export function openaiClientFactory(
  key: string,
  fetchImpl: typeof fetch = fetch,
  /** UI language for the errors this client throws. */
  lang: Language = "zh",
): AnthropicLike {
  return {
    async *stream(params) {
      if (!sendRequest()) throw new Error("aborted");
      const own = new AbortController();
      const signal = AbortSignal.any([
        own.signal,
        aiQuitSignal(),
        ...(params.signal ? [params.signal] : []),
      ]);
      const deadline = Date.now() + AI_CALL_TIMEOUT_MS;
      const within = <T>(work: Promise<T>, stallMs: number, at: "connect" | "stream") =>
        raceAgainstWatchdogs(work, deadline, stallMs, at, lang, "OpenAI");
      const failed = (what: string) =>
        new AiError(`OpenAI stream ${scrubSecrets(what, key)}`, "cutOff");
      // what an earlier reply thought is read again only when asked for
      const replays = params.messages.some((m) => m.blocks);
      try {
        const res = await within(
          fetchImpl(OPENAI_URL, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${key}`,
            },
            body: JSON.stringify({
              model: params.model,
              stream: true,
              store: false,
              max_output_tokens: params.max_tokens,
              ...(replays ? { reasoning: { context: "all_turns" } } : {}),
              input: [
                // not `instructions`: those are never read from the cache
                ...(params.system
                  ? [{ role: "developer", content: params.system }]
                  : []),
                ...params.messages.flatMap(inputOf),
              ],
            }),
            signal,
          }),
          AI_CALL_TIMEOUT_MS,
          "connect",
        );
        if (!res.ok || !res.body) {
          const detail = await within(res.text(), AI_STALL_MS, "stream").catch(
            () => "",
          );
          throw new AiError(
            `OpenAI API ${res.status}: ${scrubSecrets(detail, key).slice(0, 300)}`,
            codeOfStatus(res.status),
            { status: res.status },
          );
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let wrote = false;
        for (;;) {
          // It says nothing while it thinks; only text has to keep coming.
          const { value, done } = await within(
            reader.read(),
            wrote ? AI_STALL_MS : AI_CALL_TIMEOUT_MS,
            "stream",
          );
          buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = done ? "" : lines.pop()!;
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            let ev: StreamEvent;
            try {
              ev = JSON.parse(payload) as StreamEvent;
            } catch {
              throw failed("held a line that cannot be read");
            }
            switch (ev.type) {
              case "response.output_text.delta":
                if (ev.delta) {
                  wrote = true;
                  yield { delta: ev.delta };
                }
                break;
              // the next part may be thinking again
              case "response.output_text.done":
                wrote = false;
                break;
              case "response.completed": {
                const r = ev.response;
                const said = (r?.output ?? []).some((o) =>
                  (
                    (o as { content?: { type?: string }[] | null }).content ?? []
                  ).some((c) => c.type === "output_text"),
                );
                if (!said)
                  throw new AiError("OpenAI gave no answer (refused)", "unknown");
                if (params.ongoing) {
                  const u = r?.usage;
                  const cached = u?.input_tokens_details?.cached_tokens ?? 0;
                  const written =
                    u?.input_tokens_details?.cache_write_tokens ?? 0;
                  yield {
                    blocks: r!.output,
                    usage: {
                      input: (u?.input_tokens ?? 0) - cached - written,
                      cached,
                      written,
                      output: u?.output_tokens ?? 0,
                    },
                  };
                }
                return;
              }
              case "response.incomplete":
                throw failed(
                  `ended early (${ev.response?.incomplete_details?.reason ?? "incomplete"})`,
                );
              case "response.failed":
                throw failed(
                  `failed: ${ev.response?.error?.code ?? ""} ${ev.response?.error?.message ?? ""}`,
                );
              case "error":
                throw failed(`error: ${ev.message ?? ""}`);
            }
          }
          if (done)
            throw new AiError(
              translate(lang, "errors.api.earlyEnd", {
                  provider: "OpenAI",
                  end: "response.completed",
                }),
              "cutOff",
            );
        }
      } finally {
        // also when the consumer stops reading
        own.abort();
      }
    },
  };
}
