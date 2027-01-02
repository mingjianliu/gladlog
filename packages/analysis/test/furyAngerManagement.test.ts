import {
  CombatResult,
  CombatUnitClass,
  CombatUnitSpec,
  type IArenaMatch,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { RAMPAGING_BERSERKER_DISCOUNT } from "../src/data/furyAngerManagement";
import inventory from "../src/data/talentEffectInventoryGenerated.json";
import { EVENT_COOLDOWN_REDUCTIONS, powerSpendTriggers } from "../src/data/talentScriptedCooldowns";
import { cdAvailableAt, unitCooldownEntry } from "../src/utils/cooldowns";
import { replayReductions } from "../src/utils/replayReductions";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const start = 1_000_000;
const end = start + 100_000;
const self = "self";
const buttons = ["1719", "107574"];

function warrior(rank: number, angerManagement = true) {
  const talents = [{ id1: 110412, id2: 137004, count: 1 }];
  if (rank) talents.push({ id1: 110412, id2: 137003, count: rank });
  if (angerManagement) talents.push({ id1: 108543, id2: 134032, count: 1 });
  const rampage = (ms: number) => ({
    ...makeSpellCastEvent("184367", start + ms, "target", "", self),
    powerCosts: [{ type: 1, cost: 800 }],
  });
  return makeUnit(self, {
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Fury,
    info: { talents, pvpTalents: [] },
    spellCastEvents: [
      ...buttons.map((id) => makeSpellCastEvent(id, start + 1000, self, "", self)),
      rampage(3000),
      rampage(15000),
    ],
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "1719", start + 1000, self, self, "BUFF"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "1719", start + 13000, self, self, "BUFF"),
    ],
  });
}

describe("Fury Anger Management", () => {
  it("takes each rank's discount from the official row: rank x |base value|", () => {
    const rows = inventory.rows.filter((r) => r.rowId === "1281055");
    expect(rows.map((r) => [r.spellId, r.basePoints, r.pvpMultiplier])).toEqual([
      [RAMPAGING_BERSERKER_DISCOUNT.talentId, -150, 1],
    ]);
    const perRank = Math.abs(rows[0]!.basePoints);
    expect(RAMPAGING_BERSERKER_DISCOUNT.flatByRank.amounts).toEqual([perRank, 2 * perRank]);
  });

  it.each([0, 1, 2])("prices only the Rampage during Recklessness at rank %i", (rank) => {
    const unit = warrior(rank);
    const combat: IArenaMatch = {
      dataType: "ArenaMatch",
      startTime: start,
      endTime: end,
      units: { self: unit },
      startInfo: { bracket: "2v2", zoneId: "1505", isRanked: true },
      playerId: self,
      playerTeamId: "0",
      result: CombatResult.Unknown,
      winningTeamId: null,
      rawLines: [],
      durationInSeconds: (end - start) / 1000,
      hasAdvancedLogging: false,
      timezone: "UTC",
      wowVersion: "retail",
    };
    const discounted = [8, 6.5, 5][rank]!;
    for (const id of buttons) {
      const entry = unitCooldownEntry(unit, combat, id)!;
      expect(entry.casts[0]?.reductions?.map((r) => r.seconds)).toEqual([discounted, 8]);
      const ready = 1 + 90 - discounted - 8;
      expect(cdAvailableAt(entry, ready - 1)).toBe(false);
      expect(cdAvailableAt(entry, ready)).toBe(true);
    }
  });

  it("uses the opening rank for the replay floor and requires Anger Management", () => {
    const unit = warrior(2);
    const replay = replayReductions(unit, unit, start, start + 4000);
    const without = warrior(2, false);
    for (const id of buttons) {
      expect(replay(id).map((r) => r.seconds)).toEqual([5]);
      expect(replayReductions(without, without, start, end)(id)).toEqual([]);
    }
  });

  it("adds exactly the uncredited part of a full payment when replay sees it", () => {
    const unit = warrior(2);
    const cast = unit.spellCastEvents.at(-1)!;
    const sample = (offset: number, current: number) => ({
      timestamp: cast.timestamp + offset,
      logLine: { lineIndex: cast.logLine.lineIndex! + offset },
      advancedActorPowers: [{ type: 1, current, max: 1000 }],
    });
    const { advancedActions } = makeUnit(self, {
      advancedActions: [sample(0, 900), sample(1, 100)],
    });
    const replay = replayReductions({ ...unit, advancedActions }, unit, start, end);
    expect(replay("1719").map((r) => r.seconds)).toEqual([5, 5, 3]);
  });

  it.each(["71", "73"])("keeps the old Rage price outside Fury for spec %s", (spec) => {
    const power = EVENT_COOLDOWN_REDUCTIONS["152278"]!.triggerPowerSpend!;
    const rows = powerSpendTriggers(warrior(2), power, spec, () => false, () => 2);
    expect(rows.map((r) => r.seconds)).toEqual([4, 4]);
  });
});
