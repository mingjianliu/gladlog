import { type AiBackend, BACKEND_CLI_TOOL } from "../shared/aiModels";
import {
  type Language,
  type MessageKey,
  type MessageParams,
  translate,
} from "../shared/i18n/index";
import { parseQuotaReset } from "./quotaReset";

/**
 * What a failed AI call may say outside main. A backend's own diagnostic can
 * quote the reply or the prompt, so it stays in the AI debug log, and the page
 * gets one of these fixed messages (user ruling 2026-12-30; codex review of
 * f4f91c325, A3). A reason the user can act on has a code of its own.
 */
const PUBLIC_MESSAGE = {
  notLoggedIn: "errors.ai.public.notLoggedIn",
  keyRejected: "errors.ai.public.keyRejected",
  quota: "errors.ai.public.quota",
  cliNotFound: "errors.ai.cliNotFound",
  nodeNotFound: "errors.ai.nodeNotFound",
  cliFailed: "errors.ai.public.cliFailed",
  unsafeArg: "errors.ai.public.unsafeArg",
  promptTooLong: "errors.ai.agyPromptTooLong",
  modelUnavailable: "errors.ai.public.modelUnavailable",
  timeout: "errors.ai.public.timeout",
  cutOff: "errors.ai.public.cutOff",
  busy: "errors.ai.public.busy",
  network: "errors.ai.public.network",
  rejected: "errors.ai.public.rejected",
  noCorpus: "errors.ai.public.noCorpus",
  unknown: "errors.ai.public.unknown",
} as const satisfies Record<string, MessageKey>;
export type AiErrorCode = keyof typeof PUBLIC_MESSAGE;

/** An error whose cause is known where it is thrown. `message` is the full
 * diagnostic, for main's own use. Without a code it is a CLI's own words, and
 * the text is classified. */
export class AiError extends Error {
  constructor(
    message: string,
    readonly code?: AiErrorCode,
    readonly params: MessageParams = {},
  ) {
    super(message);
  }
}

export class CliExitError extends Error {
  constructor(
    file: string,
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(`${file} exited ${exitCode}: ${stderr.slice(0, 300)}`);
  }
}

/** Causes recognised in a backend's text, first match wins. Only the code
 * leaves this file, so a wrong match costs a wrong hint, never a leak. */
const BY_TEXT: ReadonlyArray<[AiErrorCode, RegExp]> = [
  [
    "notLoggedIn",
    /failed to authenticate|authentication failed|not logged in|not signed in|please (?:log|sign) ?in|login (?:expired|reached its time limit)/i,
  ],
  ["keyRejected", /invalid (?:x-)?api[- ]key|incorrect api key/i],
  [
    "quota",
    /(?:hit|reached) your (?:\w+ )?(?:usage )?limit|usage limit reached|rate[ _-]?limit|quota (?:exceeded|exhausted|reached)|exceeded your (?:\w+ )?quota|resource_exhausted|too many requests|credit balance is too low|insufficient balance/i,
  ],
  [
    "modelUnavailable",
    /model\b[^\n]{0,80}(?:not found|not supported|does not exist|may not exist|is not available)|unknown model/i,
  ],
  ["busy", /overloaded|service unavailable/i],
  [
    "network",
    /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|connection error/i,
  ],
];

/** HTTP status of an API backend (the Anthropic SDK's errors carry one too). */
export function codeOfStatus(status: number): AiErrorCode {
  if (status === 401 || status === 403) return "keyRejected";
  if (status === 402 || status === 429) return "quota";
  if (status === 404) return "modelUnavailable";
  return status >= 500 ? "busy" : "rejected";
}

type Classified = { code: AiErrorCode; params: MessageParams };

/** Why an AI call failed, as a code and values of a fixed shape. Out of quota:
 * `resetAt` (ms) when the text says when it is back. */
export function classifyAiError(err: unknown): Classified {
  const e = (err ?? {}) as { status?: unknown; code?: unknown };
  const text = `${err instanceof Error ? err.message : String(err)}\n${
    err instanceof CliExitError ? err.stderr : ""
  }`;
  const withReset = (c: Classified): Classified => {
    const resetAt = c.code === "quota" ? parseQuotaReset(text) : null;
    return resetAt === null ? c : { ...c, params: { ...c.params, resetAt } };
  };
  if (err instanceof AiError && err.code)
    return withReset({ code: err.code, params: err.params });
  const byText = BY_TEXT.find(([, re]) => re.test(text))?.[0];
  if (typeof e.status === "number") {
    const code = codeOfStatus(e.status);
    // 400 is also how an empty balance is reported
    return withReset(
      code === "rejected"
        ? { code: byText ?? code, params: { status: e.status } }
        : { code, params: {} },
    );
  }
  if (e.code === "ENOENT") return { code: "cliNotFound", params: {} };
  if (byText) return withReset({ code: byText, params: {} });
  if (err instanceof AiError) return { code: "cliFailed", params: {} };
  if (err instanceof CliExitError)
    return {
      code: "cliFailed",
      params: err.exitCode === null ? {} : { exit: err.exitCode },
    };
  return { code: "unknown", params: {} };
}

/** The message of a failed AI call for the page, in the run's language. The
 * page formats `resetAt` itself (renderer i18n/aiErrorText.ts). */
export function publicAiError(
  err: unknown,
  backend: AiBackend,
  lang: Language,
): { code: AiErrorCode; message: string; resetAt?: number } {
  const { code, params } = classifyAiError(err);
  return {
    code,
    ...(typeof params.resetAt === "number" ? { resetAt: params.resetAt } : {}),
    message: translate(lang, PUBLIC_MESSAGE[code], {
      tool: BACKEND_CLI_TOOL[backend] ?? "AI",
      ...params,
    }),
  };
}

/** The full diagnostic, for the AI debug log. */
export const aiErrorDetail = (err: unknown): string =>
  `[error] ${err instanceof Error ? err.message : String(err)}`;
