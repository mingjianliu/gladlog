/**
 * **Single source of truth** for AI backends and their selectable models
 * (shared across processes).
 *
 * All three consumers must import from here instead of hardcoding their own:
 *   - main/settingsStore.ts —— validates the model id in a patch
 *   - main/analysis.ts, main/compare.ts —— resolve the current backend's model
 *   - renderer/components/SettingsPanel.tsx —— renders the dropdown options
 *
 * Living in shared/ is a build constraint, not fastidiousness: a value import
 * from renderer into main/* drags fs/path into the renderer bundle (the v0.0.4
 * packaging incident), and it only blows up under electron-vite build.
 */
import { type Language, type MessageKey, translate } from "./i18n/index";

export type AiBackend =
  | "anthropic"
  | "openai"
  | "claudeCli"
  | "agy"
  | "codex"
  | "codebuddy"
  | "deepseek";
export const AI_BACKENDS: AiBackend[] = [
  "anthropic",
  "openai",
  "claudeCli",
  "agy",
  "codex",
  "codebuddy",
  "deepseek",
];

interface AiModelOption {
  /** The actual value handed to the backend: the Anthropic API `model`, or the
   * CLI's --model argument. */
  id: string;
  /** Display name: a plain string when it reads the same in every UI
   * language (brand + version), a dictionary key when it carries a
   * translatable note. Read it through `modelLabel`. */
  label: string | { key: MessageKey };
  /**
   * The full name `--model` requires when invoking agy directly (matching the
   * `agy models` listing verbatim). label is display-only and may be changed
   * freely; cliName is a protocol value — changing it changes the model.
   */
  cliName?: string;
}

/**
 * Selectable models per backend.
 * anthropic/claudeCli use official Anthropic model ids; agy uses agy's own
 * model ids (`agy models`, passed as `--model`); codex uses the model id of
 * `codex exec -m <id>` (the user's default model in ~/.codex/config.toml).
 * The three namespaces are not interchangeable, hence one table per backend.
 */
export const AI_MODELS: Record<AiBackend, AiModelOption[]> = {
  // Model lists refreshed 2027-01-02 (user: update every backend's models):
  // anthropic / claudeCli from Anthropic's current model table; openai from
  // the models and pricing pages of developers.openai.com; agy 1.6.7 from
  // `agy models` (it takes the model id itself as --model, so cliName = id;
  // its orchestrators are left out: they run several agents); codex 0.180.0
  // from its model listing (~/.codex/models_cache.json, visibility "list").
  anthropic: [
    { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
    { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-opus-4-8", label: "Claude Opus 4.8" },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ],
  openai: [
    { id: "gpt-6.3-astra", label: "GPT-6.3-Astra" },
    { id: "gpt-6.2-astra", label: "GPT-6.2-Astra" },
    { id: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6-luna", label: "GPT-6-Luna" },
  ],
  claudeCli: [
    { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
    { id: "claude-fable-5-1", label: "Claude Fable 5.1" },
    { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ],
  agy: [
    { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)", cliName: "gemini-4-carbon-high" },
    { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)", cliName: "gemini-4-carbon-medium" },
    { id: "gemini-4-carbon-low", label: "Gemini 4 Carbon (Low)", cliName: "gemini-4-carbon-low" },
    { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)", cliName: "gemini-4-neon-xhigh" },
    { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", cliName: "gemini-4-neon-high" },
    { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)", cliName: "gemini-4-neon-medium" },
    { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)", cliName: "gemini-4-neon-low" },
    { id: "gemini-helium-xhigh", label: "Gemini Helium (XHigh)", cliName: "gemini-helium-xhigh" },
    { id: "gemini-helium-high", label: "Gemini Helium (High)", cliName: "gemini-helium-high" },
    { id: "gemini-helium-medium", label: "Gemini Helium (Medium)", cliName: "gemini-helium-medium" },
    { id: "gemini-helium-low", label: "Gemini Helium (Low)", cliName: "gemini-helium-low" },
    { id: "gemini-4-hydrogen-xhigh", label: "Gemini 4 Hydrogen (XHigh)", cliName: "gemini-4-hydrogen-xhigh" },
    { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)", cliName: "gemini-4-hydrogen-high" },
    { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)", cliName: "gemini-4-hydrogen-medium" },
    { id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (Low)", cliName: "gemini-4-hydrogen-low" },
    { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)", cliName: "claude-opus-5-5-high" },
    { id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)", cliName: "claude-opus-5-5-medium" },
    { id: "claude-opus-5-5-low", label: "Claude Opus 5.5 (Low)", cliName: "claude-opus-5-5-low" },
    { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)", cliName: "claude-sonnet-5-5-high" },
    { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)", cliName: "claude-sonnet-5-5-medium" },
    { id: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 (Low)", cliName: "claude-sonnet-5-5-low" },
  ],
  codex: [
    { id: "gpt-6.3-astra", label: "GPT-6.3-Astra" },
    { id: "gpt-6.2-astra", label: "GPT-6.2-Astra" },
    { id: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
    { id: "gpt-6-astra", label: "GPT-6-Astra" },
    { id: "gpt-6-sol", label: "GPT-6-Sol" },
    { id: "gpt-6-luna", label: "GPT-6-Luna" },
    { id: "gpt-5.6-luna", label: "GPT-5.6-Luna" },
  ],
  // CodeBuddy Code CLI (腾讯云代码助手, 可执行文件 `cbc`).
  // 模型列表来自 codebuddy-code 2.193.0 包内的国内版清单(product.internal.json,
  // 2027-01-02;本机没装、没有实测);id 直接传给 --model;label 后缀的 (xN)
  // 是 credits 倍率,仅供用户选型参考,不影响调用。
  codebuddy: [
    { id: "hy3", label: { key: "settings.model.option.hy3" } },
    { id: "hy3-x", label: "Hy3-X(x0.05)" },
    { id: "hy4", label: "Hy4(x0.29)" },
    { id: "hy4-x", label: "Hy4-X(x0.29)" },
    { id: "glm-5.3", label: "GLM-5.3(x0.79)" },
    { id: "glm-5.3-flash", label: "GLM-5.3-Flash(x0.06)" },
    { id: "glm-5.3-flashx", label: "GLM-5.3-FlashX(x0.14)" },
    { id: "glm-5.2", label: "GLM-5.2(x0.79)" },
    { id: "glm-5.1", label: "GLM-5.1(x0.79)" },
    {
      id: "glm-5v-turbo",
      label: { key: "settings.model.option.glm5vTurbo" },
    },
    { id: "minimax-m3-pay", label: "MiniMax-M3(x0.25)" },
    { id: "minimax-m2.7", label: "MiniMax-M2.7(x0.26)" },
    { id: "kimi-k3-2", label: "Kimi-K3(x1.62)" },
    { id: "kimi-k2.8-preview", label: "Kimi-K2.8-Preview(x0.77)" },
    { id: "kimi-k2.7", label: "Kimi-K2.7-Code(x0.57)" },
    { id: "kimi-k2.6", label: "Kimi-K2.6(x0.52)" },
    { id: "deepseek-v4-pro", label: "DeepSeek-V4-Pro(x0.51)" },
    { id: "deepseek-v4.1-flash", label: "DeepSeek-V4.1-Flash(x0.03)" },
    {
      id: "deepseek-v4-flash",
      label: { key: "settings.model.option.deepseekV4Flash" },
    },
  ],
  // DeepSeek's official API (OpenAI-compatible; not local — data leaves the
  // machine). id = the API model name.
  // deepseek-flash (DeepSeek-V4.1-Flash) and deepseek-v4-pro are the API's
  // current names (api-docs.deepseek.com pricing page, 2027-01-02); chat /
  // reasoner were discontinued on 2026-07-24 (its changelog), and a stored one
  // falls back to the default.
  deepseek: [
    { id: "deepseek-flash", label: "DeepSeek V4.1 Flash" },
    { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
  ],
};

/** A model option's display name in the given UI language. */
export function modelLabel(
  m: Pick<AiModelOption, "label">,
  lang: Language = "zh",
): string {
  return typeof m.label === "string" ? m.label : translate(lang, m.label.key);
}

/** Per-backend default when no model has been explicitly selected.
 * Anthropic backends default to Opus 5.6 since 2027-01-02 (user ruling); Opus
 * 5.5 from 2026-09-23 (GH #103, after the 5.0 vs 5.5 judge comparison), Opus 5
 * from 2026-09-12, Sonnet 5 before that. The eval responder and judge did not
 * move with 5.6: their numbers stay comparable until they are recalibrated.
 * Changing a default does not re-analyze anything: the cache shows
 * `lastSlotKey`'s slot and batch/auto-analyze skip on that, so existing results
 * stay visible and only new analyses land in the new default's slot. */
export const AI_DEFAULT_MODEL: Record<AiBackend, string> = {
  anthropic: "claude-opus-5-6",
  openai: "gpt-6.2-sol",
  claudeCli: "claude-opus-5-6",
  agy: "gemini-4-carbon-high",
  codex: "gpt-6.3-astra",
  codebuddy: "deepseek-v4.1-flash",
  deepseek: "deepseek-flash",
};

/**
 * Local backend → executable name. Shared by main's auto-detection
 * (cliDetect.ts) and the renderer's "xx not detected" hint copy — kept in
 * shared to avoid a value import from renderer into main.
 */
export const BACKEND_CLI_TOOL: Partial<
  Record<AiBackend, "claude" | "agy" | "codex" | "cbc">
> = {
  claudeCli: "claude",
  agy: "agy",
  codex: "codex",
  codebuddy: "cbc",
};

/**
 * The `--model` argument for direct agy invocation: alias id → full CLI name.
 * Since 2026-12-03 the ids are agy's own model ids (cliName = id). Settings
 * holding an old alias (pro/flash/…) are no longer in the table, so
 * resolveAiModel falls back to the default; unknown ids pass through unchanged
 * here, so hand-edited configs that write a model id directly keep working.
 */
export function agyCliModelName(id: string): string {
  return AI_MODELS.agy.find((m) => m.id === id)?.cliName ?? id;
}

/** The setting that holds an API backend's key; a local CLI has none. */
export const API_KEY_FIELD = {
  anthropic: "anthropicApiKey",
  openai: "openaiApiKey",
  deepseek: "deepseekApiKey",
} as const satisfies Partial<Record<AiBackend, string>>;
export type ApiKeyField = (typeof API_KEY_FIELD)[keyof typeof API_KEY_FIELD];

/** Is this an API backend whose key is set? (The page sees a sentinel.) */
export const hasApiKey = (
  settings: Partial<Record<ApiKeyField, string | null>>,
  backend: AiBackend,
): boolean =>
  backend in API_KEY_FIELD &&
  Boolean(settings[API_KEY_FIELD[backend as keyof typeof API_KEY_FIELD]]);

/** Model selection remembered per backend; switching backends does not clobber
 * the others. */
export type AiModelSelection = Partial<Record<AiBackend, string>>;

/**
 * Single-source predicate (final review F3): "is this backend a local CLI (with
 * a resumable session)" used to be hardcoded as the same claudeCli/agy/codex
 * list in three places — analysis.ts (inline isCliBackend), coachChat.ts
 * (CLI_BACKENDS) and localAiBackends.ts (the CliChatBackend literal union).
 * Coach chat resumes the CLI session captured during the analysis phase, so
 * both sides must judge by the same constant, not by three literals that
 * "happen to look alike". All three now import from here;
 * localAiBackends.ts's `CliChatBackend` is now an alias of this type (the
 * public name is unchanged, so consumers' imports need no edits).
 */
export const CLI_AI_BACKENDS = [
  "claudeCli",
  "agy",
  "codex",
  "codebuddy",
] as const;
export type CliAiBackend = (typeof CLI_AI_BACKENDS)[number];

/** Type-narrowing predicate: whether `backend` is in CLI_AI_BACKENDS. */
export function isCliAiBackend(backend: string): backend is CliAiBackend {
  return (CLI_AI_BACKENDS as readonly string[]).includes(backend);
}

export type AiBackendCommands = Partial<Record<CliAiBackend, string | null>>;

export function resolveAiCommand(
  settings: {
    aiBackend?: AiBackend | null;
    aiBackendCommand?: string | null;
    aiBackendCommands?: AiBackendCommands;
  },
  backend = settings.aiBackend,
): string | null {
  if (!backend || !isCliAiBackend(backend)) return null;
  const command = settings.aiBackendCommands
    ? settings.aiBackendCommands[backend]
    : backend === settings.aiBackend
      ? settings.aiBackendCommand
      : null;
  return typeof command === "string" ? command.trim() || null : null;
}

/** Is this a backend and a model it offers. Takes anything: main also asks it
 * of what the page or a file named, before the name goes on a command line. */
export function isKnownModel(backend: unknown, id: unknown): boolean {
  return AI_BACKENDS.some(
    (b) => b === backend && AI_MODELS[b].some((m) => m.id === id),
  );
}

/**
 * The model currently in effect. All three call paths — analysis, comparison
 * and local CLI — go through here; do not write scattered defaults like
 * `settings.anthropicModel ?? "<some model id>"` again.
 * If an unknown id is stored (hand-edited config file, downgrade fallback), we
 * fall back to that backend's default.
 */
export function resolveAiModel(settings: {
  aiBackend?: AiBackend | null;
  aiModels?: AiModelSelection | null;
}): string {
  const backend = settings.aiBackend ?? "anthropic";
  const picked = settings.aiModels?.[backend];
  return picked && isKnownModel(backend, picked)
    ? picked
    : AI_DEFAULT_MODEL[backend];
}
