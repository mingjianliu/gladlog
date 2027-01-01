import type { AnthropicLike } from "./ai";
import { refuseRequest } from "./aiQuit";
import { cliCallsEnding } from "./localAiBackends";

/**
 * The events of one model call, for as long as nobody has stopped it. Once
 * `signal` aborts this throws, whether or not the backend reacts to the
 * signal; and a call that comes after the abort is never made (it would be
 * paid for). It throws only when the call's CLI is over, or did not stop in
 * time.
 */
export async function* replyOf(
  client: AnthropicLike,
  params: Parameters<AnthropicLike["stream"]>[0] & { signal: AbortSignal },
) {
  const { signal } = params;
  signal.throwIfAborted();
  refuseRequest();
  let stop = () => {};
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
  });
  stopped.catch(() => {}); // it may abort while nobody waits on it
  signal.addEventListener("abort", stop, { once: true });
  const it = client.stream(params)[Symbol.asyncIterator]();
  let open = true;
  try {
    for (;;) {
      // `stopped` first: with both settled, the abort wins
      const step = await Promise.race([stopped, it.next()]);
      if (step.done) {
        open = false;
        return;
      }
      yield step.value;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    // not awaited: a backend stuck in `next` would hold the caller
    if (open) Promise.resolve(it.return?.()).catch(() => {});
    await cliCallsEnding([signal])?.confirmed;
  }
}
