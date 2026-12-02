import {
  HEALER_EXPOSURE_DANGER_LEGEND,
  HEALER_EXPOSURE_LINE_RE,
} from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import { describe, expect, it } from "vitest";

import { checkHealerExposureLegendCarrier } from "../src/quality/promptQualityCheck";

// 1449b795 r0 (rendered at T445): the label is relative to the whole round
const LINE =
  "0:10  [HEALER EXPOSURE]   Critical burst — healer trinket ready — exposure: Full DR, trinket ready";

describe("GH #225 R4: the [HEALER EXPOSURE] burst label's legend entry (T445)", () => {
  it("the line shape is the one the gate reads", () => {
    expect(HEALER_EXPOSURE_LINE_RE.test(LINE)).toBe(true);
    for (const l of ["High", "Moderate", "Low"])
      expect(HEALER_EXPOSURE_LINE_RE.test(LINE.replace("Critical", l))).toBe(
        true,
      );
    expect(
      HEALER_EXPOSURE_LINE_RE.test(HEALER_EXPOSURE_DANGER_LEGEND[0]!),
    ).toBe(false);
  });

  it("legend beside a line: no failure", () => {
    expect(
      checkHealerExposureLegendCarrier([
        ...HEALER_EXPOSURE_DANGER_LEGEND,
        LINE,
      ]),
    ).toEqual([]);
  });

  it("a line without the legend, the legend without a line, a cut legend: each a failure", () => {
    expect(checkHealerExposureLegendCarrier([LINE])).toHaveLength(1);
    expect(
      checkHealerExposureLegendCarrier([...HEALER_EXPOSURE_DANGER_LEGEND]),
    ).toHaveLength(1);
    expect(
      checkHealerExposureLegendCarrier([
        HEALER_EXPOSURE_DANGER_LEGEND[0]!,
        LINE,
      ]),
    ).toHaveLength(1);
    expect(checkHealerExposureLegendCarrier(["0:10  [STATE] x"])).toEqual([]);
  });
});
