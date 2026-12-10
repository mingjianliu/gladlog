/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T557 (GH #268 H4, b7f63b92 D3): a warlock's Command Demon logs a
 * SPELL_CAST_START 0–1 ms before its SUCCESS (it mirrors the demon's own
 * bar), and the kick-eaten switch read it `(Seduction; hard cast)`. A start
 * opens a bar only `CAST_START_MIRROR_MAX_MS` or more before its SUCCESS
 * (`castStartOpensBar`), and only the SUCCESS's own start, paired in log
 * order (`pairCastStartsInLogOrder`, codex 85-tk-L11-T557-1 #2).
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
  CAST_START_MIRROR_MAX_MS,
  castStartOpensBar,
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

const start = (ms: number) =>
  ({
    logLine: {
      event: LogEvent.SPELL_CAST_START,
      timestamp: ms,
      parameters: [],
    },
    timestamp: ms,
    spellId: "589",
  }) as any;
const swp = (ms: number) =>
  makeSpellCastEvent(
    "589",
    ms,
    "enemy-1",
    "EnemyRogue",
    "player-1",
    "PlayerPriest",
    0,
    "Shadow Word: Pain",
  );

function switchAfterKick(
  startLeadMs: number,
  earlier: { starts: any[]; casts: any[] } = { starts: [], casts: [] },
) {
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
    castStartEvents: [...earlier.starts, start(successMs - startLeadMs)],
    spellCastEvents: [...earlier.casts, swp(successMs)],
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

  it("门槛 100 ms:瞬发镜像 0–27 ms,最短真读条 200 ms", () => {
    expect(CAST_START_MIRROR_MAX_MS).toBe(100);
    expect(castStartOpensBar(20.9, 21)).toBe(true);
    expect(castStartOpensBar(20.901, 21)).toBe(false);
    expect(castStartOpensBar(14.9, 21)).toBe(false);
  });

  it("223 ms 的真读条是硬读条 (codex -1 #3)", () => {
    expect(switchAfterKick(223).switchWasHardCast).toBe(true);
  });

  it("早先一次瞬发用掉的 START 不借给后来的瞬发 (codex -1 #2)", () => {
    // 605 081952f3 r1:Hot Streak 炎爆 START+SUCCESS 同毫秒,之后又一次
    const t0 = MATCH_START + 18_000;
    const k = switchAfterKick(0, { starts: [start(t0)], casts: [swp(t0)] });
    expect(k.switchWasHardCast).toBe(false);
    expect(k.switchDelayS).toBe(1);
  });
});
