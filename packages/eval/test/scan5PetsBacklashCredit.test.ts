/**
 * Codex 85-tk-L2-T491-1 #5: scan5/pets' credit reader parsed a killing blow
 * labelled with the R126 backlash suffix ("Unstable Affliction (dispel
 * backlash)") to nothing, so `partyKillMismatch` skipped the line.
 */
import { describe, expect, it } from "vitest";

import { killCreditsOf } from "../scripts/scan5/pets";

describe("scan5/pets killCreditsOf — R126 backlash label", () => {
  it("驱散反噬作为击杀技能时照样解析出来源和技能", () => {
    expect(
      killCreditsOf("5 — Unstable Affliction (dispel backlash) [Shadow]"),
    ).toEqual([
      {
        label: "5",
        spell: "Unstable Affliction (dispel backlash)",
        amount: undefined,
      },
    ]);
    expect(
      killCreditsOf(
        "5 — Unstable Affliction (dispel backlash) [Shadow] (128k), 6 — Chaos Bolt [Chaos] (90k)",
      ).map((c) => [c.label, c.spell, c.amount]),
    ).toEqual([
      ["5", "Unstable Affliction (dispel backlash)", "128k"],
      ["6", "Chaos Bolt", "90k"],
    ]);
  });
  it("普通技能名不受影响", () => {
    expect(killCreditsOf("5 — Unstable Affliction [Shadow]")).toEqual([
      { label: "5", spell: "Unstable Affliction", amount: undefined },
    ]);
  });
});
