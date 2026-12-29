/**
 * Advice repair 02 / 03 (C3, C10, C12, C16): three timeline legends gave a
 * figure with no word on what it is read from, and cards quoted each as a
 * measured fact. The lines and their numbers are unchanged; the legends now
 * say what they rest on.
 *  - `[PRESS] … lasts Ns` is the talented length of the aura the press put up
 *    (`pressDuration`), not how long it stood — only `lasts Ns observed` is
 *    measured.
 *  - `[HEALER EXPOSURE] … IN LoS:` / `LoS break` are position samples against
 *    the pillar model (`losSweepInSight`, `nearestLosBreakOption`).
 *  - `[DMG SPIKE] … in Ns (k DPS)` divides by the printed span
 *    (`renderedWindowSeconds`).
 */
import { describe, expect, it } from "vitest";

import { DMG_SPIKE_RATE_LEGEND } from "../src/context/timelineSections/formatTimeline";
import { OFF_LIST_PRESS_LEGEND } from "../src/context/timelineSections/offListPress";
import {
  HEALER_EXPOSURE_DANGER_LEGEND,
  HEALER_EXPOSURE_LINE_RE,
  HEALER_EXPOSURE_SIGHT_LEGEND,
} from "../src/utils/healerExposureAnalysis";
import { LOS_SWEEP_SLACK_S } from "../src/utils/positionSampling";
import { renderedWindowSeconds } from "../src/utils/renderGrid";

describe("图例写明读数的依据", () => {
  it("[PRESS] 的 lasts Ns 是标称时长,不是量到的", () => {
    const legend = OFF_LIST_PRESS_LEGEND.join("\n");
    expect(legend).not.toContain("how long its effect runs");
    expect(legend).toContain(
      "`lasts Ns` = the listed length, with that player's talents, of the",
    );
    expect(legend).toContain(
      "not a measurement: the effect may have ended sooner, or been refreshed and run on, and the line does not say",
    );
    // the measured form keeps its own entry
    expect(legend).toContain(
      "`lasts Ns observed` = the log shows the same application start and end",
    );
  });

  it("[HEALER EXPOSURE] 的 IN LoS / LoS break 是几何读数,不是日志事件", () => {
    const legend = HEALER_EXPOSURE_SIGHT_LEGEND.join("\n");
    expect(legend).toContain("a geometry reading, not a log event");
    // the sweep's own constant, the one the positioning gate aliases
    expect(legend).toContain(
      `in the ${LOS_SWEEP_SLACK_S} s either side of the line's second`,
    );
    expect(legend).toContain(
      "It does not say a cast at the healer would have gone through",
    );
    expect(legend).toContain(
      "blocks that ONE enemy; the other listed enemies are not tested from it",
    );
    // a legend row must never read as an entry, nor as the danger legend's
    // head row the gate keys on (`checkHealerExposureLegendCarrier`)
    for (const row of HEALER_EXPOSURE_SIGHT_LEGEND) {
      expect(HEALER_EXPOSURE_LINE_RE.test(row)).toBe(false);
      expect(row).not.toBe(HEALER_EXPOSURE_DANGER_LEGEND[0]);
      expect(row.startsWith("    ")).toBe(true);
    }
  });

  it("[DMG SPIKE] 的速率按印出的整秒差算,图例照此写", () => {
    expect(DMG_SPIKE_RATE_LEGEND).toContain(
      "`in Ns` = END minus START as printed, and `k DPS` = the total over that N (over 1 s when N is 0)",
    );
    // a lone killing blow: both bounds print the same second
    expect(renderedWindowSeconds(39.8, 39.9)).toBe(0);
    // the claim itself: a 9.2 s window printed 0:10–0:20 states 10
    expect(renderedWindowSeconds(10.9, 20.1)).toBe(10);
    expect(renderedWindowSeconds(10.1, 19.9)).toBe(9);
  });
});
