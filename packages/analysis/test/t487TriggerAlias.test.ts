/**
 * T487 (codex 85-tk-L2-T487-1 #4): Terror of the Skies 372245 is ready only
 * when the breath that triggers it is (`TALENT_TRIGGERED_CONTROL_BUTTONS`).
 * Breath of Eons under Maneuverability logs its press as 442204, the
 * override variant of 403631 (`canonicalSpellId`): that press is the
 * button's press too. 1215: 14 Augmentation 442204 presses (T487-2).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { CombatUnitReaction, CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { enemyCcOnCooldownAt } from "../src/utils/healerExposureAnalysis";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const START = 1_700_000_000_000;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T487 — a talent-triggered control's button read through the alias source", () => {
  const aug = (pressId: string | null) =>
    makeUnit("aug", {
      name: "Aug",
      spec: CombatUnitSpec.Evoker_Augmentation,
      reaction: CombatUnitReaction.Hostile,
      info: { talents: [], pvpTalents: [] } as never,
      spellCastEvents:
        pressId === null
          ? []
          : [
              makeSpellCastEvent(
                pressId,
                START + 2_000,
                "",
                "",
                "aug",
                "Aug",
                0,
                "Breath of Eons",
              ),
            ],
    });
  it("Breath of Eons 按成 442204 也算按过,Terror of the Skies 4 秒后仍在冷却", () => {
    expect(enemyCcOnCooldownAt(aug("403631"), "372245", START, 6, [])).toBe(
      true,
    );
    expect(enemyCcOnCooldownAt(aug("442204"), "372245", START, 6, [])).toBe(
      true,
    );
    expect(enemyCcOnCooldownAt(aug(null), "372245", START, 6, [])).toBe(false);
  });
});
