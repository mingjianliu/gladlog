/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * FT-T08 step 3c: a `[SILENCE]` line says a dispel of the silence, or the
 * unit's death at its removal, when the log does (`auraEndFromLog`).
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitCcOnEnemyEntries } from "../src/context/timelineSections/ccOnEnemy";
import { emitSilenceEntries } from "../src/context/timelineSections/silence";
import { ensureAnalysisData } from "../src/data/ensure";
import { officialDurationS } from "../src/utils/auraIntervals";

const T0 = Date.UTC(2026, 9, 9);
const SILENCE = "15487"; // Priest: Silence
const aura = (event: LogEvent, atS: number): any => ({
  spellId: SILENCE,
  spellName: "Silence",
  srcUnitId: "e1",
  srcUnitName: "e1",
  destUnitId: "f1",
  destUnitName: "f1",
  timestamp: T0 + atS * 1000,
  logLine: { event, timestamp: T0 + atS * 1000, parameters: [] },
  auraType: "DEBUFF",
});
const unit = (id: string, over: Record<string, unknown> = {}): any => ({
  id,
  name: id,
  spellCastEvents: [],
  auraEvents: [],
  actionIn: [],
  deathRecords: [],
  ...over,
});
function render(victim: any, roundEndAtMs = T0 + 120_000): string[] {
  const lines: string[] = [];
  emitSilenceEntries({
    allUnits: [],
    friends: [victim, unit("f2")],
    enemies: [unit("e1")],
    ccTrinketSummaries: [],
    matchStartMs: T0,
    roundEndAtMs,
    pid: (n: string) => `F:${n}`,
    enemyPid: (n: string) => `E:${n}`,
    actorLabel: (n: string, side: "friendly" | "enemy") =>
      side === "friendly" ? `F:${n}` : `E:${n}`,
    addEntry: (_t: number, line: string) => lines.push(line),
    silenceLineCount: 0,
  } as never);
  return lines;
}
const silenced = [
  aura(LogEvent.SPELL_AURA_APPLIED, 20),
  aura(LogEvent.SPELL_AURA_REMOVED, 22),
];

describe("FT-T08 step 3c — [SILENCE] logged end", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("F02b: 回合结束时还在身上的沉默截在回合结束处并写明;回合结束后才落下的不印", () => {
    // removed at 22 s, the round ended at 21 s (a Solo Shuffle log runs on)
    expect(render(unit("f1", { auraEvents: silenced }), T0 + 21_000)).toEqual([
      "0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | still on them when the round ended, 1s in",
    ]);
    // a death at the removal is past the round's end too: no cause is read
    const died = unit("f1", {
      auraEvents: silenced,
      deathRecords: [{ timestamp: T0 + 22_000 }],
    });
    expect(render(died, T0 + 21_000)).toEqual([
      "0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | still on them when the round ended, 1s in",
    ]);
    // removed in the round-ending ms itself: it ended, the round did not cut it
    expect(render(unit("f1", { auraEvents: silenced }), T0 + 22_000)).toEqual([
      "0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | 2s",
    ]);
    expect(render(unit("f1", { auraEvents: silenced }), T0 + 20_000)).toEqual(
      [],
    );
  });

  it("没有日志原因:只印时长", () => {
    expect(render(unit("f1", { auraEvents: silenced }))).toEqual([
      "0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | 2s",
    ]);
  });

  it("FT-T09: 不到半秒的沉默印 <1s,不印 0s", () => {
    const blip = [
      aura(LogEvent.SPELL_AURA_APPLIED, 20),
      aura(LogEvent.SPELL_AURA_REMOVED, 20.2),
    ];
    expect(render(unit("f1", { auraEvents: blip }))).toEqual([
      "0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | <1s",
    ]);
  });

  it("被队友驱散 / 在移除时死亡", () => {
    const dispelled = unit("f1", {
      auraEvents: silenced,
      actionIn: [
        {
          logLine: {
            event: LogEvent.SPELL_DISPEL,
            timestamp: T0 + 22_000,
            parameters: [],
          },
          timestamp: T0 + 22_000,
          spellId: "527",
          spellName: "Purify",
          srcUnitId: "f2",
          srcUnitName: "f2",
          destUnitId: "f1",
          extraSpellId: SILENCE,
        },
      ],
    });
    expect(render(dispelled)).toEqual([
      "0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | 2s | dispelled by F:f2's Purify",
    ]);
    const died = unit("f1", {
      auraEvents: silenced,
      deathRecords: [{ timestamp: T0 + 22_030 }],
    });
    expect(render(died)).toEqual([
      "0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | 2s | ended at their death",
    ]);
  });

  it("an enemy trinket in the same millisecond does not take credit for a logged dispel", () => {
    const renderEnemyTrinket = (hasDispel: boolean) => {
      const owner = unit("e1");
      const target = unit("f1", {
        advancedActions: [],
        auraEvents: silenced,
        actionIn: hasDispel
          ? [
              {
                logLine: {
                  event: LogEvent.SPELL_DISPEL,
                  timestamp: T0 + 22_000,
                  parameters: [],
                },
                timestamp: T0 + 22_000,
                spellId: "527",
                spellName: "Purify",
                srcUnitId: "f2",
                srcUnitName: "f2",
                destUnitId: "f1",
                extraSpellId: SILENCE,
              },
            ]
          : [],
      });
      const lines: string[] = [];
      emitCcOnEnemyEntries({
        owner,
        allUnits: [owner, target, unit("f2")],
        friends: [owner],
        enemies: [target, unit("f2")],
        enemyCCSummaries: [
          { playerName: "f1", trinketUseTimes: [22], ccInstances: [] },
        ],
        roundBounds: { startTime: T0, endTime: T0 + 120_000 },
        matchStartMs: T0,
        roundEndAtMs: T0 + 120_000,
        actorLabel: (n: string) => n,
        enemyPid: (n: string) => n,
        addEntry: (_t: number, line: string) => lines.push(line),
      } as never);
      return lines[0];
    };
    expect(renderEnemyTrinket(false)).toContain(
      "used PvP trinket out of Silence",
    );
    expect(renderEnemyTrinket(true)).toBe(
      "0:22  [ENEMY TRINKET]   f1 used PvP trinket",
    );
  });

  it("GH #173 第 17 项:跑满官方时长的沉默是自己到期的,同一刻死亡也不印 ended at their death", () => {
    const full = officialDurationS(SILENCE, undefined)!;
    expect(full).toBeGreaterThan(0);
    const ranOut = (extraS: number) =>
      unit("f1", {
        auraEvents: [
          aura(LogEvent.SPELL_AURA_APPLIED, 20),
          aura(LogEvent.SPELL_AURA_REMOVED, 20 + full + extraS),
        ],
        deathRecords: [{ timestamp: T0 + (20 + full + extraS) * 1000 + 30 }],
      });
    // 605 132-3 r3 2:48: a 3 s silence removed at 3.012 s, in the death's ms
    expect(render(ranOut(0.012))).toEqual([
      `0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | ${full}s`,
    ]);
    // cut short by the death: still the death's
    expect(render(ranOut(-1))).toEqual([
      `0:20  [SILENCE]   F:f1 ← Silence (by E:e1) | ${full - 1}s | ended at their death`,
    ]);
  });

  it("codex 3c P2-2: 敌方交徽章解掉沉默、随后死亡 —— 不印 ended at their death([ENEMY TRINKET] 行说了)", () => {
    const lines: string[] = [];
    const enemy = unit("e9", {
      auraEvents: [
        {
          ...aura(LogEvent.SPELL_AURA_APPLIED, 20),
          srcUnitId: "f2",
          srcUnitName: "f2",
          destUnitId: "e9",
          destUnitName: "e9",
        },
        {
          ...aura(LogEvent.SPELL_AURA_REMOVED, 22),
          srcUnitId: "f2",
          srcUnitName: "f2",
          destUnitId: "e9",
          destUnitName: "e9",
        },
      ],
      spellCastEvents: [
        {
          spellId: "336126",
          spellName: "Gladiator's Medallion",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T0 + 22_000,
            parameters: [],
          },
        },
      ],
      deathRecords: [{ timestamp: T0 + 22_030 }],
    });
    emitSilenceEntries({
      allUnits: [],
      friends: [unit("f2")],
      enemies: [enemy],
      ccTrinketSummaries: [],
      matchStartMs: T0,
      roundEndAtMs: T0 + 120_000,
      pid: (n: string) => `F:${n}`,
      enemyPid: (n: string) => `E:${n}`,
      actorLabel: (n: string, side: "friendly" | "enemy") =>
        side === "friendly" ? `F:${n}` : `E:${n}`,
      addEntry: (_t: number, line: string) => lines.push(line),
      silenceLineCount: 0,
    } as never);
    expect(lines).toEqual(["0:20  [SILENCE]   E:e9 ← Silence (by F:f2) | 2s"]);
  });
});
