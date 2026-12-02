/**
 * GH #250 (pipeline T428): scan5 checks whose rows are not prompt defects
 * leave the total without a real check being relaxed.
 */
import { describe, expect, it } from "vitest";

import { scan } from "../scripts/corpusFactScan5";
import { CHECKS as T194A, outOfTotalKind } from "../scripts/scan5/t194a";
import { AT_DEADLINE_KIND, CHECKS as T284 } from "../scripts/scan5/t284";
import { CHECKS as T293 } from "../scripts/scan5/t293";

describe("GH #250 scan5 gate hygiene", () => {
  it("statedInstantInZoneBand: a round in a later region's ruled band is out of the total, a zone-band round stays in", () => {
    expect(T194A).toContain("statedInstantInZoneBand");
    expect(
      outOfTotalKind(
        "statedInstantInZoneBand",
        "regional band (ruled): PATCH_1215_GOLIVE_EPOCH_MS",
      ),
    ).toBe(true);
    expect(
      outOfTotalKind("statedInstantInZoneBand", "PATCH_1215_GOLIVE_EPOCH_MS"),
    ).toBe(false);
  });

  it("burstSpanEndsWhileUp stays in the total; only a span that runs to the aura's official end leaves it (T308)", () => {
    expect(T284).toContain("burstSpanEndsWhileUp");
    expect(scan.inTotal!("burstSpanEndsWhileUp", AT_DEADLINE_KIND)).toBe(
      false,
    );
    expect(scan.inTotal!("burstSpanEndsWhileUp", "Malevolence")).toBe(true);
    expect(
      scan.inTotal!("channelEndedBeforeItsBolts", "Ultimate Penitence"),
    ).toBe(true);
  });

  it("crisisSelfHealProcFollowUp stays in the total; only a credit the other heals reach on their own leaves it", () => {
    expect(T293).toContain("crisisSelfHealProcFollowUp");
    expect(
      scan.inTotal!("crisisSelfHealProcFollowUp", "other heals reach the bar"),
    ).toBe(false);
    expect(scan.inTotal!("crisisSelfHealProcFollowUp", "Blood Draw")).toBe(
      true,
    );
  });
});
