import { describe, expect, it } from "vitest";

import {
  categoryLabel,
  severityLabel,
} from "../src/renderer/src/report/derive/findingDisplay";

// 第 5 单复审 #4:标签函数自己也不原样显示认不得的词。
describe("类别和级别的标签", () => {
  it.each(["MARK 你总是不按", "constructor", ""])("认不得的 %s", (word) => {
    expect(categoryLabel(word, "zh")).toBe("其他");
    expect(categoryLabel(word, "en")).toBe("Other");
    expect(severityLabel(word as never, "zh")).toBe("低");
    expect(severityLabel(word as never, "en")).toBe("Low");
  });

  it("别名照旧归一", () => {
    expect(categoryLabel("目标选择", "en")).toBe("Target selection");
    expect(severityLabel("high", "zh")).toBe("高");
  });
});
