import { AsyncLocalStorage } from "node:async_hooks";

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

/** What a piece of work may pay for. Every request needs one: work without a
 * permit is refused, so a path nobody thought of pays for nothing (reviews
 * t6r3, t6r4). */
export interface Permit {
  /** May it send a request now? Asked before each, however long after its
   * start: a module loads, the SDK repeats a request, an answer is repaired. */
  may(): boolean;
  /** A request goes out now. */
  sent?(): void;
}
const permits = new AsyncLocalStorage<Permit>();
export const withPermit = <T>(permit: Permit, work: () => T): T =>
  permits.run(permit, work);

/** Who may ask for as long as the app runs: what the user has clicked, and what
 * that sets off. Everything else holds a permit somebody can take back. */
export const FREE_TO_ASK = [
  "analysis",
  "comparison",
  "window analysis",
  "coach chat",
  "global coach",
  "learning again",
] as const;
const free: Permit = { may: () => true };
export const freeToAsk = (_who: (typeof FREE_TO_ASK)[number]): Permit => free;
/** The same for a whole function: every call of it is a click. */
export const byClick = <A extends unknown[], T>(
  who: (typeof FREE_TO_ASK)[number],
  work: (...a: A) => T,
) => {
  const permit = freeToAsk(who);
  return (...a: A): T => withPermit(permit, () => work(...a));
};

/** Test-only: clients under test are called by nobody in particular. */
let strangers = false;
export const __letStrangersAsk = (on: boolean): void => void (strangers = on);

/** May this work send a request to a model now? */
export const mayAsk = (): boolean =>
  !aiQuitting() && (permits.getStore()?.may() ?? strangers);
/** The last thing every client does before it sends one: asks, and has it put
 * on the account. */
export const sendRequest = (): boolean => {
  if (!mayAsk()) return false;
  permits.getStore()?.sent?.();
  return true;
};
/** Throws what a cancelled call throws. */
export const refuseRequest = (): void => {
  if (!mayAsk()) throw new Error("aborted");
};

/** Test-only. */
export const __resetAiQuit = (): void => void (quit = new AbortController());
