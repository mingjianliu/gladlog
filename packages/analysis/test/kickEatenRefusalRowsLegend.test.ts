/**
 * Advice repair 03 (C5): kick-eaten's `pressed Nx but rejected (…)` counts
 * SPELL_CAST_FAILED rows inside the lockout. The legend called them presses
 * ("they kept pressing"), and cards wrote "pressed five times" off a row
 * count (8cf5468e r4, 8d85ed23 r4, cb5e3ad0 r0). The fact text is unchanged
 * — the gates read it — and the legend says what N counts.
 */
import { describe, expect, it } from "vitest";

import { CHAIN_LEGENDS } from "../src/analysis/buildFindingsPrompt";

describe("kick-eaten 图例:pressed Nx 数的是拒绝记录,不是按键次数", () => {
  const legend = CHAIN_LEGENDS["kick-eaten"]!;

  it("写明 N 是日志的拒绝行数,日志不说明几次按键", () => {
    expect(legend).toContain(
      '"pressed Nx but rejected (…)" means the log has N refusal rows for spells the lock covers',
    );
    expect(legend).toContain("not key presses");
    expect(legend).toContain("never that they pressed N times");
  });

  it("括号里的例子也按拒绝行数说,不说成按键次数", () => {
    expect(legend).toContain(
      '"Riptide×3 +0.2/+0.9/+1.4s" = three refusal rows, in that order',
    );
    expect(legend).not.toContain("= three presses");
    expect(legend).toContain("never call them three key presses");
  });

  it("不再把这些行说成一直在按", () => {
    expect(legend).not.toContain("they kept pressing spells the lock covers");
  });

  it("原有的三种原因不可分的说明保留", () => {
    expect(legend).toContain(
      "the answer the game gives for a locked school, and also for a spell on its own cooldown or inside the global cooldown; the log does not tell these apart",
    );
  });
});
