/**
 * Pipeline T516, branch review 85-tk-L3-T516-4 #2 (1215: 6 presses at or
 * after the round's end): under R164 such a press has no window left. It is
 * no candidate for the [HEALING] block — scoring as an empty block it beat a
 * productive press, then printed nothing, so the owner lost a block.
 */
import { CombatUnitClass, CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import { makeHealEvent, makeUnit } from "./ported/testHelpers";

const PI = "10060";

describe("T516 — a press the round's end empties is no [HEALING] candidate", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  it("the 2:25 press keeps its block when a press lands after the round's end", () => {
    const owner = makeUnit("o", {
      name: "Priest-Realm",
      spec: CombatUnitSpec.Priest_Holy,
      class: CombatUnitClass.Priest,
      healOut: [21, 24, 146, 150, 155].map((s) =>
        makeHealEvent(s * 1000, "o", 20_000),
      ),
    });
    const text = buildMatchTimeline({
      owner,
      ownerSpec: String(CombatUnitSpec.Priest_Holy),
      ownerCDs: [
        {
          spellId: PI,
          spellName: "Power Infusion",
          tag: "Offensive",
          cooldownSeconds: 120,
          maxChargesDetected: 1,
          casts: [
            { timeSeconds: 20 },
            { timeSeconds: 145 },
            { timeSeconds: 270 },
          ],
          availableWindows: [],
          neverUsed: false,
        },
      ],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      dispelSummary: {
        allyCleanse: [],
        ourPurges: [],
        hostilePurges: [],
        missedCleanseWindows: [],
        lateCleanseWindows: [],
        ccEfficiency: [],
        missedPurgeWindows: [],
      },
      friendlyDeaths: [],
      enemyDeaths: [],
      pressureWindows: [],
      healingGaps: [],
      friends: [owner],
      enemies: [],
      matchStartMs: 0,
      matchEndMs: 269_900,
      isHealer: true,
      criticalWindowSeconds: new Set<number>(),
    } as never);
    const lines = text.split("\n");
    const blockAfter = (t: string) => {
      const i = lines.findIndex((l) =>
        new RegExp(`^${t}\\s+\\[YOU\\] \\[CD\\]\\s+Power Infusion`).test(l),
      );
      return (
        i >= 0 && lines.slice(i + 1, i + 4).some((l) => l.includes("[HEALING]"))
      );
    };
    expect(blockAfter("0:20")).toBe(true);
    expect(blockAfter("2:25")).toBe(true);
  });
});
