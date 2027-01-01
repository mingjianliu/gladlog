import { describe, expect, it } from "vitest";

import { aiErrorText } from "../src/renderer/src/i18n/aiErrorText";
import { translate } from "../src/shared/i18n";

describe("额度恢复时间的显示", () => {
  const resetAt = new Date(2027, 0, 5, 9, 0).getTime();

  it.each([
    ["zh", "额度预计 1月5日 9:00 恢复。"],
    ["en", " The quota should be back Jan 5, 9:00 AM."],
  ] as const)("%s:接在固定说法后面,按界面语言写", (lang, tail) => {
    const message = translate(lang, "errors.ai.public.quota");
    expect(aiErrorText({ message, resetAt }, lang)).toBe(message + tail);
    expect(aiErrorText({ message }, lang)).toBe(message);
  });
});
