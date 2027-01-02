import type {
  ContentBlockParam,
  MessageStreamEvent,
} from "@anthropic-ai/sdk/resources/messages";

import { AI_CALL_TIMEOUT_MS, AI_STALL_MS } from "./aiBudgets";
import { AiError } from "./aiErrors";
import { aiQuitSignal, refuseRequest, sendRequest } from "./aiQuit";
import {
  abortAllDeepSeekStreams,
  deepseekClientFactory,
} from "./deepseekClient";
import {
  agyClientFactory,
  claudeCliClientFactory,
  codebuddyClientFactory,
  codexClientFactory,
  stopAllCliCalls,
} from "./localAiBackends";
import { openaiClientFactory } from "./openaiClient";

/**
 * Called from the quitLifecycle exit hook (#21 item9, a completeness fix rather
 * than a bug -- once the host process exits these connections/child processes
 * would die or be orphaned and reaped by the OS anyway): tears down the
 * in-flight local CLI child processes (claude/agy/codex) together with the
 * DeepSeek fetches instead of each side remembering its own list. Each
 * backend's own tracking set (cliCalls/activeControllers) stays in its
 * own module -- this is only the aggregate entry point. `stopAllCliCalls` also
 * sets the flag every backend reads before a request (aiQuit.ts), and that
 * ends the Anthropic ones. Resolves when the CLI processes are gone.
 */
export async function stopAllAiActivity(): Promise<void> {
  const cli = stopAllCliCalls();
  abortAllDeepSeekStreams();
  await cli;
}

export { PROMPT_VERSION } from "../shared/promptVersion";

export interface AiMessage {
  /** "assistant" only for a backend that is sent the whole conversation (an
   * API): a CLI joins what it gets into one prompt. */
  role: "user" | "assistant";
  content: string;
  /** An API's reply as it came, thinking included: sent in place of
   * `content`, to the same API. */
  blocks?: unknown[];
}

export interface AnthropicLike {
  stream(params: {
    model: string;
    max_tokens: number;
    /** Coach persona + output-language instruction (backlog #1); local backends
     * prepend it to the prompt. */
    system?: string;
    messages: AiMessage[];
    /** API only: this conversation goes on. What is sent is cached for the
     * next request, and the reply's `blocks` come at the end. */
    ongoing?: boolean;
    /** coach chat (2026-08-02 spec): claudeCli only -- the caller generates a
     * UUID, the factory appends `--session-id <hint>` and yields
     * {sessionId: hint} after the text. */
    sessionIdHint?: string;
    /** coach chat: agy/codex only -- switches to an output format from which
     * the session id can be captured and yields {sessionId}. A failed capture
     * does not throw, it just means no sessionId event. */
    captureSession?: boolean;
    /** Aborting it stops the call for real: a local CLI is killed, an API
     * request is aborted. A backend may take its time over it, so a caller
     * that must not wait races it (`replyOf.ts`). */
    signal?: AbortSignal;
  }): AsyncIterable<{
    /** The answer, or the next piece of it. */
    delta?: string;
    sessionId?: string;
    /** `ongoing`: the whole reply, to be sent back as it is. */
    blocks?: unknown[];
    /** `ongoing`: tokens of this request. */
    usage?: { input: number; cached: number; written: number; output: number };
    /** Text as it is being written, from a backend that gives the answer whole
     * at the end: it shows that the call is alive, and may not be part of the
     * answer. Never to be kept. */
    preview?: string;
  }>;
}

/** Alias of the UI language: the coach replies in the language the UI shows. */
export type AiLanguage = Language;

/**
 * Coach system prompt (backlog #1): persona plus output language. The language
 * is a request parameter, not a prompt-builder change -- PROMPT_VERSION is not
 * bumped, and the timeline prompt itself stays in English.
 *
 * `markdown` is opt-in per call site (only the follow-up chat turns it on): the
 * analysis/compare/learning paths parse the reply as JSON, so asking them for
 * Markdown headings and tables would be actively harmful.
 */
export function buildCoachSystemPrompt(
  lang: AiLanguage,
  opts?: { markdown?: boolean },
): string {
  const language =
    lang === "zh"
      ? 'Respond entirely in Simplified Chinese (简体中文). Keep spell/ability names in English exactly as written in the data — never translate them into Chinese, even inline; you may explain them in Chinese, but the name token itself must stay English. Every other fact string quoted from the data (facts.postKick such as "pressed 3x but rejected (Not yet recovered)", lockout / reach / DR labels, [BURST ANSWERED] extras) must be rendered in Chinese in your own words — never paste an English phrase other than a spell name into the reply (reliability round 3 N12: English postKick text appeared verbatim in Chinese replies).'
      : "Respond in English.";
  const parts = [
    `You are a World of Warcraft arena coach reviewing a player's match. Be direct, specific, and grounded strictly in the provided events. ${language}`,
  ];
  if (opts?.markdown)
    parts.push(
      "Format your answer with Markdown: short headings (## level) for each section, bullet or numbered lists for steps, **bold** for spell names and key terms, and a table when you compare two or more options. Never wrap the whole reply in a code fence.",
    );
  return parts.join(" ");
}

export type { AiBackend } from "../shared/aiModels";
import {
  type AiBackend,
  type AiBackendCommands,
  resolveAiCommand,
} from "../shared/aiModels";
import type { Language } from "../shared/i18n/index";

export interface AiClientSettings {
  anthropicApiKey: string | null;
  deepseekApiKey?: string | null;
  openaiApiKey?: string | null;
  aiBackend?: AiBackend | null;
  aiBackendCommand?: string | null;
  aiBackendCommands?: AiBackendCommands;
  /** UI language: the local / DeepSeek / OpenAI clients throw their errors in it. */
  language?: Language | null;
}

/**
 * Pick the LLM client for the configured backend. Local backends (claudeCli,
 * agy, codex) need no API key; the Anthropic backend returns null without one
 * so the service falls back to deterministic output.
 */
export function resolveAiClient(
  settings: AiClientSettings,
  anthropicFactory?: (key: string) => AnthropicLike,
  backend = settings.aiBackend ?? "anthropic",
): AnthropicLike | null {
  const cmd = resolveAiCommand(settings, backend) ?? undefined;
  const lang = settings.language ?? "zh";
  if (backend === "claudeCli") return claudeCliClientFactory({ cmd, lang });
  // When cmd ends in .mjs, agyClientFactory internally uses the legacy wrapper-
  // script compatibility mode
  if (backend === "agy") return agyClientFactory({ cmd, lang });
  if (backend === "codex") return codexClientFactory({ cmd, lang });
  if (backend === "codebuddy") return codebuddyClientFactory({ cmd, lang });
  // Official DeepSeek API: same semantics as anthropic -- no key -> null ->
  // deterministic fallback
  if (backend === "deepseek")
    return settings.deepseekApiKey
      ? deepseekClientFactory(settings.deepseekApiKey, fetch, lang)
      : null;
  if (backend === "openai")
    return settings.openaiApiKey
      ? openaiClientFactory(settings.openaiApiKey, fetch, lang)
      : null;
  if (!settings.anthropicApiKey) return null;
  return (anthropicFactory ?? realClientFactory)(settings.anthropicApiKey);
}

/** `work`, or a timeout error at `deadline` (ms). */
async function before<T>(work: Promise<T>, deadline: number): Promise<T> {
  work.catch(() => {}); // it may settle after the limit
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AiError("Anthropic stream timed out", "timeout")),
      Math.max(0, deadline - Date.now()),
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The answer is given as it comes, and only one that ended as a whole answer
 * ends the iteration: anything else throws. */
export function realClientFactory(key: string): AnthropicLike {
  return {
    async *stream(params) {
      const { Anthropic } = await import("@anthropic-ai/sdk");
      const refused = new AbortController();
      const client = new Anthropic({
        apiKey: key,
        // the SDK repeats a failed request by itself, seconds later
        fetch: (url, init) => {
          if (sendRequest()) return fetch(url, init);
          refused.abort();
          throw new Error("aborted");
        },
      });
      // `signal` aborts the HTTP request itself: a consumer that gives up on a
      // stalled read (the self-review deadline) cannot reach the `finally`
      // below while next() is still pending (codex review 50-SR-01 #2).
      // The quit's signal too: the SDK repeats a failed request by itself.
      refuseRequest();
      const stream = await client.messages.stream(
        {
          model: params.model,
          max_tokens: params.max_tokens,
          ...(params.system ? { system: params.system } : {}),
          ...(params.ongoing ? { cache_control: { type: "ephemeral" } } : {}),
          messages: params.messages.map((m) => ({
            role: m.role,
            content: (m.blocks as ContentBlockParam[] | undefined) ?? m.content,
          })),
        },
        {
          signal: AbortSignal.any([
            ...(params.signal ? [params.signal] : []),
            aiQuitSignal(),
            refused.signal,
          ]),
        },
      );

      const deadline = Date.now() + AI_CALL_TIMEOUT_MS;
      // The SDK swallows the pings, so every event is something new. Only text
      // that is being written has to keep coming: the API may send nothing at
      // all while the model thinks (thinking is not shown by default), and
      // before the first event the SDK may be repeating a refused request.
      let quiet = true;
      let stopReason: string | null = null;
      let whole = false;
      const events = stream[Symbol.asyncIterator]();
      try {
        for (;;) {
          const step: IteratorResult<MessageStreamEvent> = await before(
            events.next(),
            quiet ? deadline : Math.min(deadline, Date.now() + AI_STALL_MS),
          );
          if (step.done) break;
          const event: MessageStreamEvent = step.value;
          if (event.type === "content_block_start")
            quiet = event.content_block.type !== "text";
          else if (event.type === "content_block_stop") quiet = true;
          if (
            event.type === "content_block_delta" &&
            event.delta.type === "text_delta"
          )
            yield { delta: event.delta.text };
          else if (event.type === "message_delta")
            stopReason = event.delta.stop_reason;
          else if (event.type === "message_stop") whole = true;
        }
        // The connection can end anywhere, and the answer at its limit or
        // refused half way: half an answer is none (review t6r2).
        if (
          !whole ||
          (stopReason !== "end_turn" && stopReason !== "stop_sequence")
        )
          throw new AiError(
            `Anthropic stream ended early (${whole ? stopReason : "no message_stop"})`,
            stopReason === "refusal" ? "unknown" : "cutOff",
          );
        if (params.ongoing) {
          const { content, usage } = await before(
            stream.finalMessage(),
            deadline,
          );
          yield {
            blocks: content,
            usage: {
              input: usage.input_tokens,
              cached: usage.cache_read_input_tokens ?? 0,
              written: usage.cache_creation_input_tokens ?? 0,
              output: usage.output_tokens,
            },
          };
        }
      } finally {
        // Ensure the underlying HTTP stream is torn down when the consumer
        // breaks early (cancellation)
        stream.abort();
      }
    },
  };
}
