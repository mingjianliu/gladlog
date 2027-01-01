// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CohortDimsTable } from "../src/renderer/src/report/components/CohortDimsTable";
import {
  type CohortDim,
  cohortDims,
} from "../src/renderer/src/report/derive/cohortDims";
import { checkFaithful } from "../src/renderer/src/report/derive/faithfulness";

const dims: CohortDim[] = [
  {
    key: "offensiveIndex",
    value: 0.31,
    p10: 0.2,
    p50: 0.49,
    p90: 0.7,
    percentile: 30,
    verdict: "low",
  },
  {
    key: "uptime",
    value: 0.95,
    p10: 0.6,
    p50: 0.8,
    p90: 0.9,
    percentile: 96,
    verdict: "high",
  },
];

describe("checkFaithful: cohort", () => {
  it("faithful render has no divergences", () => {
    const model = cohortDims(dims);
    const { container } = render(<CohortDimsTable rows={model} />);
    expect(checkFaithful("cohort", container, model)).toEqual([]);
  });

  it("HAS TEETH: a fabricated value text is caught (view-faithful)", () => {
    const model = cohortDims(dims);
    const { container } = render(<CohortDimsTable rows={model} />);
    const valEl = container.querySelector<HTMLElement>(
      '[data-dim-key="offensiveIndex"] .rpt-cohort-value',
    );
    valEl!.textContent = "9.99 (99th)"; // lie
    const divs = checkFaithful("cohort", container, model);
    expect(
      divs.some(
        (d) =>
          d.element === "offensiveIndex" && d.invariant === "view-faithful",
      ),
    ).toBe(true);
  });

  it("HAS TEETH: a value below p10 shown at a high percentile is caught (order-consistent)", () => {
    // Model itself lies: value 0.1 <= p10 0.2 but percentile claims 80.
    const lyingModel = cohortDims([
      {
        key: "offensiveIndex",
        value: 0.1,
        p10: 0.2,
        p50: 0.49,
        p90: 0.7,
        percentile: 80,
        verdict: "?",
      },
    ]);
    const { container } = render(<CohortDimsTable rows={lyingModel} />);
    const divs = checkFaithful("cohort", container, lyingModel);
    expect(divs.some((d) => d.invariant === "order-consistent")).toBe(true);
  });

  it("NO FALSE-FAIL: a clustered cohort (value == all anchors) with a mid percentile is not flagged", () => {
    // Degenerate distribution: everyone scored 10, so p10==p50==p90==value.
    // A tie can legitimately assign the 50th percentile — the strict-outer /
    // inclusive-middle rule must not reject it (agy review finding #1).
    const clustered = cohortDims([
      {
        key: "uptime",
        value: 10,
        p10: 10,
        p50: 10,
        p90: 10,
        percentile: 50,
        verdict: "median",
      },
    ]);
    const { container } = render(<CohortDimsTable rows={clustered} />);
    expect(checkFaithful("cohort", container, clustered)).toEqual([]);
  });
});

describe.each(["zh", "en"] as const)("%s:一行里看得到的每个数", (lang) => {
  const draw = (value: number, p10: number, p50: number, p90: number) => {
    const verdict = "higher than most of your cohort";
    const model = cohortDims(
      [{ key: "offensiveIndex", value, p10, p50, p90, percentile: value > p90 ? 97 : 87, verdict }],
      lang,
    );
    const { container } = render(<CohortDimsTable rows={model} lang={lang} />);
    expect(checkFaithful("cohort", container, model)).toEqual([]);
    const at = (c: string) => container.querySelector<HTMLElement>(c)!;
    return {
      html: container.innerHTML,
      row: at(".rpt-cohort-value").textContent,
      measured: at(".rpt-cohort-value").title,
      score: at(".rpt-cohort-dist").title,
    };
  };

  it.each([
    [
      "长小数取两位",
      [0.18632064033622464, 0.0512345678, 0.1234567891, 0.2],
      "0.19",
      "p10 0.05 · p50 0.12 · p90 0.20",
    ],
    [
      "比 0.005 还小的数仍分得出高低",
      [0.004, 0.001, 0.002, 0.003],
      "0.0040",
      "p10 0.0010 · p50 0.0020 · p90 0.0030",
    ],
  ] as const)("%s", (_n, [value, p10, p50, p90], shown, anchors) => {
    const d = draw(value, p10, p50, p90);
    // the Chinese row prints no value, only where it stands
    if (lang === "en") expect(d.row).toMatch(new RegExp(`^${shown} \\(`));
    else expect(d.row).not.toMatch(/\d\.\d/);
    expect(d.measured).toMatch(new RegExp(`(^|\\s)${shown}$`));
    expect(d.score).toContain(anchors);
    expect(d.html).not.toMatch(/\d\.\d{5}/);
  });
});

// FIX-GROUNDING-CC: a metric the reference table counts another way is not
// ranked; its place says so instead of the row just being gone.
describe("参照数据待更新的一项", () => {
  const show = (at: number, model = cohortDims(dims), lang?: "en" | "zh") =>
    render(
      <CohortDimsTable
        rows={model}
        pending={[{ key: "ccAvoidanceRate", at }]}
        lang={lang}
      />,
    ).container;
  const texts = (c: HTMLElement) =>
    [...c.querySelectorAll(".rpt-cohort-row")].map(
      (r) => r.querySelector(".rpt-cohort-key")!.textContent,
    );

  it.each([
    ["zh", "进攻输出指数", "有效施法占比", "该项的参照数据待更新,暂不比较"],
    ["en", "Offensive output index", "Effective cast ratio", "Reference data for this metric is being updated; not compared for now"],
  ] as const)("shows both pending healer metrics in %s without ranking them", (lang, first, second, note) => {
    const { container } = render(
      <CohortDimsTable rows={[]} lang={lang} pending={[
        { key: "offensiveIndex", at: 0 },
        { key: "effectiveCastRatio", at: 0 },
      ]} />,
    );
    expect(texts(container)).toEqual([first, second]);
    expect(container.textContent!.split(note)).toHaveLength(3);
    expect(container.querySelector('[data-testid="cohort-summary"]')).toBeNull();
  });
  it("写在它原来的位置上,中英各一句", () => {
    const zh = show(1);
    expect(texts(zh)[1]).toBe("躲控成功率");
    expect(texts(zh)).toHaveLength(3);
    expect(zh.textContent).toContain("该项的参照数据待更新,暂不比较");
    expect(texts(show(2))[2]).toBe("躲控成功率");
    const en = show(0, cohortDims(dims), "en");
    expect(texts(en)[0]).toBe("CC avoidance rate");
    expect(en.textContent).toContain(
      "Reference data for this metric is being updated; not compared for now",
    );
  });
  it("不进综合评分,也不算一个被比较的维度", () => {
    const model = cohortDims(dims);
    const plain = render(<CohortDimsTable rows={model} />).container;
    const c = show(1, model);
    const summary = (x: HTMLElement) =>
      x.querySelector('[data-testid="cohort-summary"]')!.textContent;
    expect(summary(c)).toBe(summary(plain));
    expect(checkFaithful("cohort", c, model)).toEqual([]);
  });
  it("只剩这一项时照样写,不写综合评分", () => {
    const c = show(0, []);
    expect(texts(c)).toEqual(["躲控成功率"]);
    expect(c.textContent).not.toContain("NaN");
    expect(c.textContent).not.toContain("综合评分");
  });
});
