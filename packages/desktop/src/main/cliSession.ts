import { randomUUID } from "node:crypto";

import type { AnthropicLike } from "./ai";
import type { CliChatBackend } from "./localAiBackends";

/** Start a conversation a local CLI will remember: `continueCliChat` goes on
 * with the id. null = the CLI did not say which one it was. */
export async function startCliSession(o: {
  client: AnthropicLike;
  backend: CliChatBackend;
  model: string;
  system: string;
  prompt: string;
  max_tokens: number;
  /** Ends the CLI itself, not only the wait for it. */
  signal: AbortSignal;
}): Promise<{ sessionId: string | null; reply: string }> {
  let reply = "";
  let sessionId: string | null = null;
  for await (const ev of o.client.stream({
    model: o.model,
    max_tokens: o.max_tokens,
    system: o.system,
    messages: [{ role: "user", content: o.prompt }],
    signal: o.signal,
    // claude takes an id, the others say theirs
    ...(o.backend === "claudeCli"
      ? { sessionIdHint: randomUUID() }
      : { captureSession: true }),
  })) {
    if (ev.delta) reply += ev.delta;
    if (ev.sessionId) sessionId = ev.sessionId;
  }
  return { sessionId, reply };
}
