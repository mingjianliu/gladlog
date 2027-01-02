import { describe, expect, it } from "vitest";

import {
  AI_BACKENDS,
  AI_DEFAULT_MODEL,
  AI_MODELS,
  API_KEY_FIELD,
  hasApiKey,
  isCliAiBackend,
  isKnownModel,
  modelLabel,
  resolveAiModel,
} from "./aiModels";

describe("aiModels catalog", () => {
  it("每个后端都有非空模型表,且默认值在表内", () => {
    for (const backend of AI_BACKENDS) {
      expect(AI_MODELS[backend].length).toBeGreaterThan(0);
      expect(isKnownModel(backend, AI_DEFAULT_MODEL[backend])).toBe(true);
    }
  });

  it("同一后端内 model id 不重复", () => {
    for (const backend of AI_BACKENDS) {
      const ids = AI_MODELS[backend].map((m) => m.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe("modelLabel", () => {
  it("纯字符串标签两种语言相同;带标注的走词典,zh 原样", () => {
    const opus = AI_MODELS.anthropic.find((m) => m.id === "claude-opus-5-5")!;
    expect(modelLabel(opus, "zh")).toBe("Claude Opus 5.5");
    expect(modelLabel(opus, "en")).toBe("Claude Opus 5.5");
    const flash = AI_MODELS.codebuddy.find((m) => m.id === "deepseek-v4-flash")!;
    expect(modelLabel(flash)).toBe("DeepSeek-V4-Flash(x0.17,快)");
    expect(modelLabel(flash, "en")).toBe("DeepSeek-V4-Flash (x0.17, fast)");
  });
});

describe("resolveAiModel", () => {
  it("无设置时按后端取默认值", () => {
    expect(resolveAiModel({})).toBe("claude-opus-5-5");
    expect(resolveAiModel({ aiBackend: "agy" })).toBe("gemini-4-carbon-high");
    expect(resolveAiModel({ aiBackend: "claudeCli" })).toBe("claude-opus-5-5");
  });

  it("取当前后端那一格,不串用别的后端的选择", () => {
    const aiModels = {
      anthropic: "claude-opus-4-8",
      agy: "gemini-4-neon-medium",
    };
    expect(resolveAiModel({ aiBackend: "anthropic", aiModels })).toBe(
      "claude-opus-4-8",
    );
    expect(resolveAiModel({ aiBackend: "agy", aiModels })).toBe(
      "gemini-4-neon-medium",
    );
    // Nothing stored in the claudeCli slot -> the default, not a borrowed
    // anthropic value
    expect(resolveAiModel({ aiBackend: "claudeCli", aiModels })).toBe(
      "claude-opus-5-5",
    );
  });

  it("存了跨后端的非法 id 时退回默认值", () => {
    // An agy alias fed to the anthropic backend is invalid
    expect(
      resolveAiModel({
        aiBackend: "anthropic",
        aiModels: { anthropic: "gemini-4-carbon-high" },
      }),
    ).toBe("claude-opus-5-5");
    expect(
      resolveAiModel({
        aiBackend: "agy",
        aiModels: { agy: "claude-opus-5" },
      }),
    ).toBe("gemini-4-carbon-high");
    // An agy alias stored before 2026-12-03 (pro/flash/...) is no longer in
    // the table and falls back to the default too.
    expect(
      resolveAiModel({ aiBackend: "agy", aiModels: { agy: "pro" } }),
    ).toBe("gemini-4-carbon-high");
  });
});

describe("2027-01-02 更新", () => {
  it("官方停用的 DeepSeek 旧名退回默认,不再发出去", () => {
    for (const old of ["deepseek-chat", "deepseek-reasoner"])
      expect(
        resolveAiModel({ aiBackend: "deepseek", aiModels: { deepseek: old } }),
      ).toBe("deepseek-flash");
  });
  it("API 后端都有存 key 的设置项,本地 CLI 都没有", () => {
    for (const b of AI_BACKENDS)
      expect(b in API_KEY_FIELD).toBe(!isCliAiBackend(b));
    expect(hasApiKey({ openaiApiKey: "k" }, "openai")).toBe(true);
    expect(hasApiKey({ openaiApiKey: "k" }, "anthropic")).toBe(false);
    expect(hasApiKey({ openaiApiKey: "k" }, "codex")).toBe(false);
  });
});

describe("Claude Sonnet 5.5 (added 2026-09-29)", () => {
  it("is selectable on both Anthropic backends — an id missing from the list silently fell back to the default", () => {
    for (const backend of ["claudeCli", "anthropic"] as const) {
      expect(isKnownModel(backend, "claude-sonnet-5-5")).toBe(true);
      expect(
        resolveAiModel({
          aiBackend: backend,
          aiModels: { [backend]: "claude-sonnet-5-5" },
        }),
      ).toBe("claude-sonnet-5-5");
    }
  });
});
