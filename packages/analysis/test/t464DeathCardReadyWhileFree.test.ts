/**
 * Pipeline T464 (codex 85-tk-L8-T464-1 #1): the desktop death card's cheaper
 * saves. With the alternatives read as ready AT the death (any stretch, not
 * one that sat ready 3 s), one that came off cooldown inside the lethal
 * window is offered only when the unit had a free stretch from then to the
 * death. 605 s3/2-6-18 r6 2:37: Alter Time, ready for the last 0.1 s;
 * s3/25-1-178 r1 2:18: Ice Barrier, ready for the last 1.3 s, the mage held
 * through them.
 */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { cheaperDefensivesAtDeath } from "../src/utils/deathOutcomeAnalysis";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const HAMMER_OF_JUSTICE = "853";

beforeAll(async () => {
  await ensureAnalysisData();
});

const row = (
  spellId: string,
  spellName: string,
  cooldownSeconds: number,
  readyFromS: number,
) => {
  const w = {
    fromSeconds: readyFromS,
    toSeconds: 120,
    durationSeconds: 120 - readyFromS,
  };
  return {
    spellId,
    spellName,
    tag: "Defensive",
    cooldownSeconds,
    maxChargesDetected: 1,
    casts: [],
    availableWindows: [w],
    readyWindows: [w],
    neverUsed: true,
  };
};

/** a mage dying at 60 s with Ice Block in hand; Ice Barrier ready from
 * `readyFromS`; stunned by the enemy over `stun` */
const offered = (readyFromS: number, stun?: [number, number]) => {
  const mage = makeUnit("mage", {
    name: "Mage",
    class: CombatUnitClass.Mage,
    spec: CombatUnitSpec.Mage_Frost,
    reaction: CombatUnitReaction.Friendly,
    auraEvents: stun
      ? [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            HAMMER_OF_JUSTICE,
            at(stun[0]),
            "pal",
            "mage",
            "DEBUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            HAMMER_OF_JUSTICE,
            at(stun[1]),
            "pal",
            "mage",
            "DEBUFF",
          ),
        ]
      : [],
  });
  const iceBlock = row("45438", "Ice Block", 240, 0);
  return cheaperDefensivesAtDeath({
    unit: mage,
    unpressed: iceBlock as never,
    victimCds: [iceBlock, row("11426", "Ice Barrier", 25, readyFromS)] as never,
    atSeconds: 60,
    cannotCastSourceIds: new Set(["pal"]),
    combat: { startTime: T0, endTime: at(120) },
  });
};

describe("T464: 死亡卡片的更省替代要在转好之后有过能按的空当", () => {
  it("整个致命窗口都转好着、没被控 → 列出", () => {
    expect(offered(0)).toEqual(["Ice Barrier"]);
  });
  it("死前 0.1 秒才转好 → 不列", () => {
    expect(offered(59.9)).toEqual([]);
  });
  it("死前 1.3 秒转好、这 1.3 秒没被控 → 列出", () => {
    expect(offered(58.7)).toEqual(["Ice Barrier"]);
  });
  it("死前 1.3 秒转好、这段一直被晕(之前有过空当) → 不列", () => {
    expect(offered(58.7, [58, 61])).toEqual([]);
    // the same stun with the button ready throughout: the free stretch
    // before it counts
    expect(offered(0, [58, 61])).toEqual(["Ice Barrier"]);
  });
});
