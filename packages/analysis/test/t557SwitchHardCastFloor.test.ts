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
  castSuccessKey,
  pairCastStartsInLogOrder,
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

  it("门槛 150 ms:触发的瞬发最多早 116 ms,最短真读条 200 ms", () => {
    expect(CAST_START_MIRROR_MAX_MS).toBe(150);
    expect(castStartOpensBar(20.85, 21)).toBe(true);
    expect(castStartOpensBar(20.851, 21)).toBe(false);
    expect(castStartOpensBar(14.9, 21)).toBe(false);
  });

  it("Hot Streak 炎爆早 116 ms 的 START 不是读条(codex -1b #3)", () => {
    expect(switchAfterKick(116).switchWasHardCast).toBe(false);
  });

  const row = (ms: number, lineIndex: number) => ({
    spellId: "1",
    logLine: { timestamp: ms, lineIndex },
  });
  it("排队的下一发 START 早于上一发 SUCCESS 2 ms:各配各的(codex -1b #1)", () => {
    // 1215 a66ce65f r4 Void Blast
    const m = pairCastStartsInLogOrder(
      [row(100_569, 1), row(101_359, 2)],
      [row(101_361, 3), row(102_217, 4)],
    );
    expect(m.get(castSuccessKey("1", 101_361))).toBe(100_569);
    expect(m.get(castSuccessKey("1", 102_217))).toBe(101_359);
  });
  it("被打断的读条不借给之后的瞬发(codex -1b #2)", () => {
    // 605 7686e97d r6 Pyroblast
    const m = pairCastStartsInLogOrder(
      [row(120_174, 1)],
      [row(120_334, 3)],
      [{ spellId: "1", ms: 120_257 }],
    );
    expect(m.get(castSuccessKey("1", 120_334))).toBeUndefined();
  });
  it("同毫秒的瞬发镜像仍配给自己的 SUCCESS", () => {
    const m = pairCastStartsInLogOrder(
      [row(10_000, 1), row(15_000, 3)],
      [row(12_000, 2), row(15_000, 4)],
    );
    expect(m.get(castSuccessKey("1", 12_000))).toBe(10_000);
    expect(m.get(castSuccessKey("1", 15_000))).toBe(15_000);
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
  it("打断清掉该技能所有未完的读条,包括更早失败的(codex -1c #2)", () => {
    // 605 c051aa9a r1 Lava Burst: begun 42.365 (out of sight), 45.011
    // (interrupted 45.911), a Lava Surge instant 47.865
    const m = pairCastStartsInLogOrder(
      [row(42_365, 1), row(45_011, 2)],
      [row(47_865, 4)],
      [{ spellId: "1", ms: 45_911 }],
    );
    expect(m.get(castSuccessKey("1", 47_865))).toBeUndefined();
  });
});
