import { DR_LEVEL_LABEL } from "@gladlog/analysis";
import { describe, expect, it } from "vitest";

import {
  dispelPriorityLabel,
  DR_LEVEL_KEY,
  drChip,
  drLevelLabel,
  exposureLevelLabel,
} from "../src/renderer/src/report/derive/enumLabels";

// T382 (T355 section C, user ruling 2026-11-29): analysis enums spliced into
// a report line go through dictionary keys; en is analysis's own wording.
describe("enumLabels — DR 档位 / 暴露 / 驱散优先级走词典(T382)", () => {
  it("en 的 DR 档位与 analysis DR_LEVEL_LABEL 逐字相同(单一来源)", () => {
    for (const level of Object.keys(DR_LEVEL_KEY) as Array<
      keyof typeof DR_LEVEL_KEY
    >) {
      expect(drLevelLabel("en", level)).toBe(DR_LEVEL_LABEL[level]);
      expect(drChip("en", level)).toBe(`DR:${DR_LEVEL_LABEL[level]}`);
    }
    expect(Object.keys(DR_LEVEL_KEY).sort()).toEqual(
      Object.keys(DR_LEVEL_LABEL).sort(),
    );
  });

  it("zh 用裁决后的措辞", () => {
    expect(drChip("zh", "50%")).toBe("递减 50%");
    expect(drChip("zh", "25%")).toBe("递减 25%");
    expect(drLevelLabel("zh", "Immune")).toBe("免疫");
    expect(drLevelLabel("zh", "Full")).toBe("未递减");
    expect(exposureLevelLabel("zh", "Exposed")).toBe("暴露");
    expect(exposureLevelLabel("zh", "Critical")).toBe("危急");
    expect(exposureLevelLabel("zh", "Pressured")).toBe("受压");
    expect(dispelPriorityLabel("zh", "Critical")).toBe("关键");
    expect(dispelPriorityLabel("zh", "High")).toBe("高");
  });

  it("en 的暴露 / 优先级就是枚举原文", () => {
    for (const l of ["Critical", "Exposed", "Pressured"] as const)
      expect(exposureLevelLabel("en", l)).toBe(l);
    for (const p of ["Critical", "High"] as const)
      expect(dispelPriorityLabel("en", p)).toBe(p);
  });
});
