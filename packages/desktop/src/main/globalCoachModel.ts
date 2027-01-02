import type { AiBackend } from "../shared/aiModels";
import { isCliAiBackend } from "../shared/aiModels";
import type { CoachConversation, CoachMessage } from "../shared/globalCoach";
import type { Language } from "../shared/i18n/index";
import {
  type AiClientSettings,
  type AnthropicLike,
  resolveAiClient,
} from "./ai";
import { API_MAX_TOKENS } from "./aiBudgets";
import { startCliSession } from "./cliSession";
import {
  type CliChatBackend,
  continueCliChat,
  mayStillRun,
} from "./localAiBackends";

/** Characters of a transcript before the oldest questions are cut down. */
const TRANSCRIPT_CHARS = 400_000;

type Usage = { input: number; cached: number; written: number; output: number };

/** A conversation with the model, whichever backend it is. What the model is
 * told is the same; only who remembers it differs: a CLI does so itself, an
 * API is sent everything each time. */
export interface CoachTalk {
  /** Send the next message, get the whole reply. Both go into the transcript
   * once the reply is there. */
  say(text: string, signal: AbortSignal): Promise<string>;
  /** The CLI conversation to go on with later; null for an API. */
  session(): CoachConversation["session"];
}

const sizeOf = (m: CoachMessage) =>
  m.content.length + (m.blocks ? JSON.stringify(m.blocks).length : 0);

/** Cut a long transcript: of the oldest questions only the question and the
 * answer stay. Thinking is valid only behind the messages it came after, so
 * all of it goes. */
export function trimTranscript(
  transcript: CoachMessage[],
  current: string,
  limit = TRANSCRIPT_CHARS,
): CoachMessage[] {
  let size = transcript.reduce((n, m) => n + sizeOf(m), 0);
  if (size <= limit) return transcript;
  let kept = transcript.map(({ blocks: _, ...m }): CoachMessage => m);
  size = kept.reduce((n, m) => n + sizeOf(m), 0);
  for (const turnId of new Set(kept.map((m) => m.turnId))) {
    if (size <= limit || turnId === current) break;
    const own = kept.filter((m) => m.turnId === turnId);
    const ends = new Set([own[0], own.at(-1)]);
    kept = kept.filter((m) => m.turnId !== turnId || ends.has(m));
    size = kept.reduce((n, m) => n + sizeOf(m), 0);
  }
  return kept;
}

/** null = no backend to ask: an API without its key. */
export function openTalk(o: {
  backend: AiBackend;
  model: string;
  lang: Language;
  system: string;
  turnId: string;
  session: CoachConversation["session"];
  /** Everything said so far. Grows in place. */
  transcript: CoachMessage[];
  settings: AiClientSettings;
  cmd?: string;
  onUsage?: (u: Usage) => void;
  /** Tests. */
  client?: AnthropicLike;
  resume?: typeof continueCliChat;
}): CoachTalk | null {
  const { backend, model, lang, system, turnId, transcript } = o;
  const client =
    o.client ??
    resolveAiClient({ ...o.settings, language: lang }, undefined, backend);
  if (!client) return null;
  const resume = o.resume ?? continueCliChat;
  let sessionId =
    o.session?.backend === backend && o.session.model === model
      ? o.session.id
      : null;

  const keep = (text: string, reply: string, blocks?: unknown[]) =>
    transcript.push(
      { turnId, role: "user", content: text },
      {
        turnId,
        role: "assistant",
        content: reply,
        ...(blocks ? { blocks, model } : {}),
      },
    );

  const sayToCli = async (
    cli: CliChatBackend,
    text: string,
    signal: AbortSignal,
  ) => {
    if (sessionId) {
      try {
        return await resume({
          backend: cli,
          cmd: o.cmd,
          sessionId,
          question: text,
          model,
          signal,
          lang,
        });
      } catch (e) {
        // a new one beside a call that may still run would be a second call
        if (signal.aborted || mayStillRun(e)) throw e;
        sessionId = null;
      }
    }
    const said = transcript.map(
      (m) => `[${m.role === "user" ? "APP" : "YOU"}]\n${m.content}`,
    );
    const started = await startCliSession({
      client,
      backend: cli,
      model,
      system,
      prompt:
        said.length > 0
          ? `The conversation so far:\n\n${said.join("\n\n")}\n\nIt goes on:\n\n[APP]\n${text}`
          : text,
      max_tokens: API_MAX_TOKENS.globalCoach,
      signal,
    });
    sessionId = started.sessionId;
    return started.reply;
  };

  return {
    async say(text, signal) {
      if (isCliAiBackend(backend)) {
        const reply = await sayToCli(backend, text, signal);
        keep(text, reply);
        return reply;
      }
      let reply = "";
      let blocks: unknown[] | undefined;
      for await (const ev of client.stream({
        model,
        max_tokens: API_MAX_TOKENS.globalCoach,
        system,
        ongoing: true,
        messages: [
          ...transcript.map((m) => ({
            role: m.role,
            content: m.content,
            ...(m.blocks && m.model === model ? { blocks: m.blocks } : {}),
          })),
          { role: "user" as const, content: text },
        ],
        signal,
      })) {
        if (ev.delta) reply += ev.delta;
        if (ev.blocks) blocks = ev.blocks;
        if (ev.usage) o.onUsage?.(ev.usage);
      }
      keep(text, reply, blocks);
      return reply;
    },
    session: () => (sessionId ? { backend, model, id: sessionId } : null),
  };
}
