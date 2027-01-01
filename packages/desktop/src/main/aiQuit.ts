/**
 * The app is on its way out: one flag for every AI backend, local CLI or API.
 * Nothing that is paid for starts once it is set. A call that ends well in the
 * quit's grace (`stopAllCliCalls`) goes on to what it always sets off — a
 * retry, a self-review, the deep dive, the learning rules — so each client
 * looks here right before it asks (codex t5r10 P1: the 20th match of the
 * ledger, saved in the grace, sent a DeepSeek request).
 *
 * What was refused is not a failure to store: a caller that saves something in
 * place of a failed answer saves nothing now, and it is asked for next time.
 */
let quit = new AbortController();

export const beginAiQuit = (): void => quit.abort();
export const aiQuitting = (): boolean => quit.signal.aborted;
/** For a client that repeats a request by itself (the Anthropic SDK). */
export const aiQuitSignal = (): AbortSignal => quit.signal;
/** Throws what a cancelled call throws. */
export const refuseWhenQuitting = (): void => {
  if (aiQuitting()) throw new Error("aborted");
};

/** Test-only. */
export const __resetAiQuit = (): void => void (quit = new AbortController());
