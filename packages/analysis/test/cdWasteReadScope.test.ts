/**
 * Advice repair 02 (C9, 48252ebf r0): a cd-waste row on a round cut at its
 * first death says where the reading stops. The row had no scope, and "never
 * cast in this round" was written up as "unused all match" for a cooldown
 * pressed twice in the 102 s the log ran on.
 */
import { describe, expect, it } from "vitest";

import { buildFindingsPrompt } from "../src/analysis/buildFindingsPrompt";
import { cdWasteEvents } from "../src/analysis/candidateFindings";

const me = { id: "Player-1", name: "Mage-R" };
const ALTER = {
  spellId: "342245",
  spellName: "Alter Time",
  neverUsed: true,
  isThroughput: false,
};

describe("cd-waste on a cut round", () => {
  it("carries where the reading stops and where the log ended", () => {
    const [e] = cdWasteEvents([ALTER], me, 40, undefined, {
      readToS: 78.166,
      logRanToS: 180.4,
    });
    expect(e!.facts["readTo"]).toBe("78.1");
    expect(e!.facts["logRanTo"]).toBe("180.4");
  });
  it("a round read to its logged end carries neither", () => {
    const [e] = cdWasteEvents([ALTER], me, 40);
    expect(e!.facts["readTo"]).toBeUndefined();
    expect(e!.facts["logRanTo"]).toBeUndefined();
  });
  it("the legend names the scope only beside such a row", () => {
    const cut = cdWasteEvents([ALTER], me, 40, undefined, {
      readToS: 78.166,
      logRanToS: 180.4,
    });
    const whole = cdWasteEvents([ALTER], me, 40);
    const ctx = "x";
    expect(buildFindingsPrompt(cut, ctx, "Mage")).toContain("facts.readTo");
    expect(buildFindingsPrompt(whole, ctx, "Mage")).not.toContain(
      "facts.readTo",
    );
  });
});
