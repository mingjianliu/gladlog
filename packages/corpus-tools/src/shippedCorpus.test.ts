import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// The shipped cohort corpus (data/reference_vectors.json) as the desktop
// compare service reads it. GH #115 regen #9 (pipeline T573) found two ways a
// tiered merge can break it without any test going red (codex
// 85-tk-L22-T573-1): a non-numeric wowPatchVersion makes compare.ts's
// major.minor check call the corpus stale and drop every build-specific
// cohort, and a merge key without enemyComp folds the matchup cells into
// their parents.
const corpus = JSON.parse(
  readFileSync(
    join(__dirname, "..", "data", "reference_vectors.json"),
    "utf-8",
  ),
) as {
  wowPatchVersion: string;
  cells: Array<Record<string, unknown>>;
};

describe("shipped reference_vectors.json", () => {
  it("wowPatchVersion 是数字版本(compare.ts 按 major.minor 比对)", () => {
    expect(corpus.wowPatchVersion).toMatch(/^\d+\.\d+\.\d+(\.\d+)?$/);
  });

  it("每个 cohort(含 enemyComp)只出现一次", () => {
    const keys = corpus.cells.map((c) =>
      [c.spec, c.bracket, c.archetype, c.buildGroup, c.enemyComp ?? "*"].join(
        "|",
      ),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("对阵 cohort 的父 cell 还在", () => {
    for (const c of corpus.cells.filter((x) => x.enemyComp)) {
      const parent = corpus.cells.find(
        (p) =>
          !p.enemyComp &&
          p.spec === c.spec &&
          p.bracket === c.bracket &&
          p.archetype === c.archetype &&
          p.buildGroup === c.buildGroup,
      );
      expect(
        parent,
        `${String(c.spec)} ${String(c.bracket)} ${String(c.enemyComp)}`,
      ).toBeDefined();
    }
  });
});
