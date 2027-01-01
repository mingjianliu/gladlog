import { verifiedComparison } from "@gladlog/analysis";
import { describe, expect, it } from "vitest";

import { type CohortDim, cohortDims } from "./cohortDims";

const dim = (partial: Partial<CohortDim>): CohortDim => ({
  key: "offensiveIndex",
  value: 0.31,
  p10: 0.2,
  p50: 0.49,
  p90: 0.7,
  percentile: 30,
  verdict: "bottom quartile",
  ...partial,
});

describe("cohortDims", () => {
  it("formats value + percentile labels, passes anchors through", () => {
    const [row] = cohortDims([dim({})]);
    expect(row.valueLabel).toBe("0.31");
    expect(row.percentileLabel).toBe("30th");
    expect(row.p90).toBe(0.7);
    expect(row.verdict).toBe("bottom quartile");
  });

  it("长小数取两位,整数原样;和解说引用的事实是同一个写法", () => {
    const value = 0.18632064033622464;
    const label = (v: number) => cohortDims([dim({ value: v })])[0].valueLabel;
    expect(label(value)).toBe("0.19");
    expect(label(12)).toBe("12");
    const { facts } = verifiedComparison(
      { offensiveIndex: value },
      { metrics: { offensiveIndex: { p10: 0, p50: 0.1, p90: 0.2, n: 9 } } } as never,
    );
    expect(facts.offensiveIndex).toBe(label(value));
  });

  it("不是零的数不写成 0.00:留两位有效数字,解说的四个数同样", () => {
    const label = (v: number) => cohortDims([dim({ value: v })])[0].valueLabel;
    expect([0.004, 0.000186, 0.0049999, -0.004].map(label)).toEqual([
      "0.0040",
      "0.00019",
      "0.0050",
      "-0.0040",
    ]);
    expect([0, 0.005, 0.0051, 0.05].map(label)).toEqual([
      "0",
      "0.01",
      "0.01",
      "0.05",
    ]);
    const { facts } = verifiedComparison(
      { offensiveIndex: 0.004 },
      {
        metrics: {
          offensiveIndex: { p10: 0.001, p50: 0.002, p90: 0.003, n: 9 },
        },
      } as never,
    );
    expect([
      facts["offensiveIndex.p10"],
      facts["offensiveIndex.cohortMedian"],
      facts["offensiveIndex.p90"],
      facts.offensiveIndex,
    ]).toEqual(["0.0010", "0.0020", "0.0030", "0.0040"]);
  });

  it("renders null value as N/A", () => {
    const [row] = cohortDims([dim({ value: null })]);
    expect(row.valueLabel).toBe("N/A");
    expect(row.value).toBeNull();
  });

  it("评分方向修正:正向指标 score=percentile,反向指标 score=100-percentile", () => {
    const [pos] = cohortDims([dim({ key: "offensiveIndex", percentile: 30 })]);
    expect(pos.score).toBe(30);
    const [neg] = cohortDims([dim({ key: "reactionLatency", percentile: 30 })]);
    expect(neg.score).toBe(70);
  });
});
