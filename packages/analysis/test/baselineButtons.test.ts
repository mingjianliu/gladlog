/** What the opening proof takes as held without a talent
 * (`BASELINE_BUTTONS_BY_SPEC`, genBaselineButtons.ts). */
import { beforeAll, describe, expect, it } from "vitest";

import {
  BASELINE_BUTTONS_BY_SPEC,
  heldBasis,
} from "../src/actionWindows/foeOpening";
import baselineDefensives from "../src/data/baselineDefensivesGenerated.json";
import { ensureAnalysisData } from "../src/data/ensure";
import { HERO, rogue, round } from "./support/stackRounds";

beforeAll(() => ensureAnalysisData());

describe("专精自带的按钮", () => {
  it("四十个专精都有;自带的防御技能一个不少", () => {
    expect(Object.keys(BASELINE_BUTTONS_BY_SPEC)).toHaveLength(40);
    for (const [spec, rows] of Object.entries(baselineDefensives.bySpec))
      for (const r of rows)
        expect(BASELINE_BUTTONS_BY_SPEC[spec]).toContain(r.id);
  });

  it("职业自带的在每个专精里,别的专精、别的职业的不在", () => {
    for (const spec of ["259", "260", "261"])
      expect(BASELINE_BUTTONS_BY_SPEC[spec]).toContain("1856"); // Vanish
    expect(BASELINE_BUTTONS_BY_SPEC["258"]).toContain("15286"); // Vampiric Embrace
    expect(BASELINE_BUTTONS_BY_SPEC["257"]).not.toContain("15286");
    expect(BASELINE_BUTTONS_BY_SPEC["70"]).not.toContain("1856");
  });

  it("种族技能、宠物技能不算:日志里没有种族,宠物可能不在", () => {
    const all = new Set(Object.values(BASELINE_BUTTONS_BY_SPEC).flat());
    for (const id of ["20572", "33702", "33697", "19647", "272682"])
      expect(all.has(id)).toBe(false);
  });

  it("PvP 天赋给的按钮按天赋自己的编号认:救赎之魂 215769 由 215982 带来", () => {
    const priest = (pvpTalents: string[]) =>
      round({
        ...rogue,
        spec: "257" as never,
        info: { ...rogue.info, pvpTalents } as never,
      }).units[HERO]!;
    expect(heldBasis(priest(["215982"]), "215769")).toBe("pvp-talent");
    expect(heldBasis(priest([]), "215769")).toBeUndefined();
  });
});
