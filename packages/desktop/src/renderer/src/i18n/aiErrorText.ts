import { type Language, translate } from "../../../shared/i18n";
import { formatDateTime } from "./format";

/** What main says of a failed AI call (main/aiErrors.ts): a fixed message and,
 * when the backend gave a time main could read, when the quota is back (ms). */
export type AiFailure = { message: string; resetAt?: number };

/** `failure` as shown: the time is written here, in the page's own format. */
export function aiErrorText(
  { message, resetAt }: AiFailure,
  lang: Language,
): string {
  if (resetAt === undefined) return message;
  const time = formatDateTime(resetAt, lang, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return message + translate(lang, "errors.ai.public.quotaBack", { time });
}
