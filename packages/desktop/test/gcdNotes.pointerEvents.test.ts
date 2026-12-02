import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// GH #255 M5: the death-recap notes sit over the casts of the seconds before
// the death (99 of 181 note groups on the local library cover at least one
// cast block with one-line notes). jsdom applies no CSS, so the rule itself
// is pinned: clicks and hovers must fall through the notes to those blocks.
describe("GCD 泳道死亡笔记不吞施法块的点击(GH #255 M5)", () => {
  it(".rpt-gcd-notes 带 pointer-events: none", () => {
    const css = readFileSync(
      join(__dirname, "../src/renderer/src/styles.css"),
      "utf-8",
    );
    const block = /\.rpt-gcd-notes\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(block).toMatch(/pointer-events:\s*none/);
  });
});
