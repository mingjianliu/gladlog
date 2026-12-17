import type { TacticalDraft } from "../src/quality/tacticalPlan";

export function draftFixture(
  stage: "timing" | "selection" | "claims",
  context = "原始上下文",
): TacticalDraft {
  return {
    parts: { body: [context], fields: "字段", category: "分类" },
    stages: new Map([[stage, "翻译后的说明"]]),
  };
}
