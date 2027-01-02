import { type Language, translate } from "../shared/i18n/index";
import { AI_CALL_TIMEOUT_MS } from "./aiBudgets";
import { AiError } from "./aiErrors";

/** What the clients that read an API's stream themselves (DeepSeek, OpenAI)
 * share: limits on every wait, and keys kept out of error texts. */

// Generic sk-xxxx shaped token (the key prefix of DeepSeek and OpenAI,
// whose keys also hold dashes and underscores).
const GENERIC_KEY_RE = /sk-[A-Za-z0-9_-]+/g;

/** An upstream error body may echo back the request headers (including
 * Authorization) — passing it through verbatim would put key fragments into the
 * UI error banner. Strip the configured key itself plus any sk-xxxx shaped
 * token before rethrowing. */
export function scrubSecrets(text: string, key: string): string {
  let out = text;
  if (key) out = out.split(key).join("[REDACTED]");
  return out.replace(GENERIC_KEY_RE, "[REDACTED]");
}

/**
 * Races `work` against two watchdogs, the overall timeout and the stall
 * timeout: whichever settles first wins. An empty catch is attached to `work`
 * up front so that, if it settles after a watchdog already fired, it does not
 * become an unhandledRejection (common with the late rejection of a mocked or
 * real fetch after abort). `stage` only affects the error wording (connect
 * phase vs mid-stream); the behavior is identical.
 */
export async function raceAgainstWatchdogs<T>(
  work: Promise<T>,
  overallDeadline: number,
  stallMs: number,
  stage: "connect" | "stream",
  lang: Language,
  provider: string,
): Promise<T> {
  work.catch(() => {});
  const overallMs = Math.max(0, overallDeadline - Date.now());
  let overallTimer: ReturnType<typeof setTimeout> | undefined;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const overallPromise = new Promise<never>((_, reject) => {
    overallTimer = setTimeout(() => {
      reject(
        new AiError(
          translate(lang, "errors.api.timeout", {
            provider,
            seconds: AI_CALL_TIMEOUT_MS / 1000,
          }),
          "timeout",
        ),
      );
    }, overallMs);
  });
  const stallPromise = new Promise<never>((_, reject) => {
    stallTimer = setTimeout(() => {
      reject(
        new AiError(
          translate(
            lang,
            stage === "connect"
              ? "errors.api.stallConnect"
              : "errors.api.stallStream",
            { provider, seconds: stallMs / 1000 },
          ),
          "timeout",
        ),
      );
    }, stallMs);
  });
  try {
    return await Promise.race([work, overallPromise, stallPromise]);
  } finally {
    clearTimeout(overallTimer);
    clearTimeout(stallTimer);
  }
}
