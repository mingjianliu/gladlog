/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T557 (GH #268 H4, b7f63b92 D3): a warlock's Command Demon logs a
 * SPELL_CAST_START 0–1 ms before its SUCCESS (it mirrors the demon's own
 * bar), and the kick-eaten switch read it `(Seduction; hard cast)`. A start
 * opens a bar only `HARD_CAST_MIN_MS` or more before its SUCCESS — the
 * enemy hard-cast lines' floor, one constant (`castStartOpensBar`).
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  analyzePlayerCCAndTrinket,
  castStartOpensBar,
  HARD_CAST_MIN_MS,
} from "../src/utils/ccTrinketAnalysis";
import {
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const MATCH_START = 1_000_000;

beforeAll(async () => {
  await ensureAnalysisData();
});

function switchAfterKick(startLeadMs: number) {
  const enemy = makeUnit("enemy-1", {
    name: "EnemyRogue",
    spec: CombatUnitSpec.Rogue_Subtlety,
    reaction: CombatUnitReaction.Hostile,
  });
  const successMs = MATCH_START + 21_000;
  const player = makeUnit("player-1", {
    name: "PlayerPriest",
    spec: CombatUnitSpec.Priest_Discipline,
    reaction: CombatUnitReaction.Friendly,
    actionIn: [
      makeInterruptEvent(
        "1766",
        "Kick",
        "2061",
        "Flash Heal",
        MATCH_START + 20_000,
        "enemy-1",
        "EnemyRogue",
      ),
    ],
    castStartEvents: [
      {
        logLine: {
          event: LogEvent.SPELL_CAST_START,
          timestamp: successMs - startLeadMs,
          parameters: [],
        },
        timestamp: successMs - startLeadMs,
        spellId: "589",
      } as any,
    ],
    spellCastEvents: [
      makeSpellCastEvent(
        "589",
        successMs,
        "enemy-1",
        "EnemyRogue",
        "player-1",
        "PlayerPriest",
        0,
        "Shadow Word: Pain",
      ),
    ],
  });
  const res = analyzePlayerCCAndTrinket(player, [enemy], {
    startTime: MATCH_START,
    endTime: MATCH_START + 300_000,
    startInfo: { zoneId: "1672" },
  } as any);
  return res.interruptInstances[0]!;
}

describe("T557 — a cast start 0–1 ms before its SUCCESS is no bar", () => {
  it("1 ms 前的 START:不是硬读条,转系时刻是 SUCCESS", () => {
    const k = switchAfterKick(1);
    expect(k.postKick).toBe("switched");
    expect(k.switchWasHardCast).toBe(false);
    expect(k.switchDelayS).toBe(1);
  });

  it("0.8 秒前的 START:硬读条,转系时刻是读条开始", () => {
    const k = switchAfterKick(800);
    expect(k.switchWasHardCast).toBe(true);
    expect(k.switchDelayS).toBeCloseTo(0.2, 5);
  });

  it("门槛就是敌方硬读条行用的那个 300 ms", () => {
    expect(HARD_CAST_MIN_MS).toBe(300);
    expect(castStartOpensBar(20.7, 21)).toBe(true);
    expect(castStartOpensBar(20.701, 21)).toBe(false);
    expect(castStartOpensBar(14.9, 21)).toBe(false);
  });
});
