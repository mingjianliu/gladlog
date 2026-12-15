/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * T673 (codex research candres-1 C3): a resync batch that lists a unit's
 * own copy of an aura whose copies were moving between units (Prayer of
 * Mending's bounce) is that copy landing back on its caster — no unseen
 * press (`movingCopyBefore`). 605 ec96f167 r3: off Isperia at 112.961, the
 * priest's batch at 113.715 read as a 33076 spend that merged away the
 * logged 114.846.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  hiddenPressReadings,
  movingCopyBefore,
} from "../src/utils/hiddenPress";

const T0 = 1_000_000;
const EVASION = "5277";
const BATCH_MS = T0 + 70_516;
const LIFE = 10_000;

const row = (
  event: LogEvent,
  ms: number,
  dest: string,
  id = EVASION,
  src = "rogue",
): any => ({
  spellId: id,
  spellName: id,
  srcUnitId: src,
  destUnitId: dest,
  timestamp: ms,
  logLine: { event, timestamp: ms },
});
const on = (ms: number, dest: string) =>
  row(LogEvent.SPELL_AURA_APPLIED, ms, dest);
const off = (ms: number, dest: string) =>
  row(LogEvent.SPELL_AURA_REMOVED, ms, dest);
/** the re-stating batch: 30 APPLIED rows on the rogue in one ms */
const batch = (): any[] => [
  ...Array.from({ length: 29 }, (_, i) =>
    row(LogEvent.SPELL_AURA_APPLIED, BATCH_MS, "rogue", String(900_000 + i), "x"),
  ),
  row(LogEvent.SPELL_AURA_APPLIED, BATCH_MS, "rogue"),
];
const rogue = (actionOut: any[]): any => ({
  id: "rogue",
  name: "rogue",
  auraEvents: batch(),
  actionOut,
  spellCastEvents: [],
});
const moving = (actionOut: any[], lifeMs = LIFE) =>
  movingCopyBefore({ id: "rogue", actionOut } as any, EVASION, BATCH_MS, lifeMs);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T673 movingCopyBefore", () => {
  it("一份副本从 A 身上下来、之后落到 B 身上:在移动", () => {
    expect(
      moving([on(BATCH_MS - 3_000, "a"), off(BATCH_MS - 2_000, "a"), on(BATCH_MS - 1_000, "b")]),
    ).toBe(true);
  });
  it("1215 e9306c04 r1:落到一个日志里还挂着旧副本的人身上也算", () => {
    expect(
      moving([
        on(BATCH_MS - 9_000, "a"),
        on(BATCH_MS - 8_700, "b"),
        off(BATCH_MS - 4_300, "a"),
        on(BATCH_MS - 2_800, "b"),
        off(BATCH_MS - 2_790, "b"),
      ]),
    ).toBe(true);
  });
  it("一次按键同时给全队(激奋咆哮):不算移动", () => {
    expect(
      moving([on(BATCH_MS - 3_000, "a"), on(BATCH_MS - 3_000, "b"), on(BATCH_MS - 3_000, "c")]),
    ).toBe(false);
    // …taken off together at its end: still no move
    expect(
      moving([on(BATCH_MS - 3_000, "a"), on(BATCH_MS - 3_000, "b"), off(BATCH_MS - 1_000, "a"), off(BATCH_MS - 1_000, "b")]),
    ).toBe(false);
  });
  it("下来又落回同一个人:不算;移动在光环寿命之外:不算", () => {
    expect(moving([off(BATCH_MS - 2_000, "a"), on(BATCH_MS - 1_000, "a")])).toBe(false);
    expect(moving([off(BATCH_MS - 12_000, "a"), on(BATCH_MS - 11_000, "b")])).toBe(false);
  });
  it("hiddenPressReadings:移动中的副本落回施法者的批次不是按键;一起上的副本照旧把批次读成按键", () => {
    const pressesWith = (actionOut: any[]) =>
      hiddenPressReadings(rogue(actionOut), EVASION, T0, T0 + 200_000);
    expect(
      pressesWith([on(BATCH_MS - 3_000, "a"), off(BATCH_MS - 2_000, "a"), on(BATCH_MS - 1_000, "b")]),
    ).toEqual([]);
    expect(pressesWith([on(BATCH_MS - 3_000, "a"), on(BATCH_MS - 3_000, "b")])).toHaveLength(1);
  });
});
