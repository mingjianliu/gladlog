/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * T673 (codex research candres-1 C3): a resync batch that lists a unit's
 * own copy of an aura whose copies were moving between units since its last
 * logged press (Prayer of Mending's bounce) is that copy landing back on
 * its caster — no unseen press (`movingCopyBefore`). 605 ec96f167 r3: off
 * Isperia at 112.961, the priest's batch at 113.715 read as a 33076 spend
 * that merged away the logged 114.846.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  chargelessBatchAuraMs,
  COPY_MOVE_MS,
  hiddenPressReadings,
  movingCopyBefore,
} from "../src/utils/hiddenPress";

const T0 = 1_000_000;
const POM_CAST = "33076";
const POM = "41635";
const BATCH_MS = T0 + 70_516;
const LIFE = 30_000;
const PRESS = BATCH_MS - 9_000;

let line = 0;
const row = (
  event: LogEvent,
  ms: number,
  dest: string,
  id = POM,
  src = "priest",
): any => ({
  spellId: id,
  spellName: id,
  srcUnitId: src,
  destUnitId: dest,
  timestamp: ms,
  logLine: { event, timestamp: ms, lineIndex: line++ },
});
const on = (ms: number, dest: string) =>
  row(LogEvent.SPELL_AURA_APPLIED, ms, dest);
const off = (ms: number, dest: string) =>
  row(LogEvent.SPELL_AURA_REMOVED, ms, dest);
const moving = (rows: any[], pressMs: number[] = [PRESS]) =>
  movingCopyBefore(
    {
      id: "priest",
      actionOut: rows.filter((r) => r.destUnitId !== "priest"),
      auraEvents: rows.filter((r) => r.destUnitId === "priest"),
    } as any,
    POM,
    BATCH_MS,
    LIFE,
    pressMs,
  );

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T673 movingCopyBefore", () => {
  it("上次按键之后,一份从 A 下来、随后落到 B:在移动", () => {
    expect(
      moving([
        on(PRESS + 100, "a"),
        off(BATCH_MS - 2_000, "a"),
        on(BATCH_MS - 1_000, "b"),
      ]),
    ).toBe(true);
  });
  it("1215 e9306c04 r1:1.458 s 的一跳也算", () => {
    expect(
      moving([
        on(PRESS + 200, "a"),
        on(PRESS + 500, "b"),
        off(BATCH_MS - 4_300, "a"),
        on(BATCH_MS - 2_842, "b"),
        off(BATCH_MS - 2_800, "b"),
      ]),
    ).toBe(true);
  });
  it("没有记到的按键:不认(codex -1 #1,1215 e9306c04 r0)", () => {
    expect(
      moving([off(BATCH_MS - 2_000, "a"), on(BATCH_MS - 1_000, "b")], []),
    ).toBe(false);
    // …nor one older than the aura's life
    expect(
      moving(
        [off(BATCH_MS - 2_000, "a"), on(BATCH_MS - 1_000, "b")],
        [BATCH_MS - LIFE - 1],
      ),
    ).toBe(false);
  });
  it("下来之后隔了 COPY_MOVE_MS 以上才在别人身上出现:是新的一份(codex -1 #2)", () => {
    expect(
      moving([
        off(BATCH_MS - 8_000, "a"),
        on(BATCH_MS - 8_000 + COPY_MOVE_MS + 1, "b"),
      ]),
    ).toBe(false);
  });
  it("连续两次下来(A、B),再落到 B:A→B 的移动不会被 B 的下来盖掉(codex -1 #3)", () => {
    expect(
      moving([
        off(BATCH_MS - 800, "a"),
        off(BATCH_MS - 500, "b"),
        on(BATCH_MS - 300, "b"),
      ]),
    ).toBe(true);
  });
  it("同一毫秒里先自身 REMOVED 后落到队友:按日志行序算移动(codex -1 #4)", () => {
    const selfOff = off(BATCH_MS - 500, "priest");
    const allyOn = on(BATCH_MS - 500, "a");
    expect(moving([allyOn, selfOff])).toBe(true);
  });
  it("一次按键同时给全队(激奋咆哮的形状):不算移动", () => {
    expect(
      moving([
        on(PRESS + 10, "a"),
        on(PRESS + 10, "b"),
        off(BATCH_MS - 1_000, "a"),
        off(BATCH_MS - 1_000, "b"),
      ]),
    ).toBe(false);
  });
  it("读法本身:移动中的副本落回施法者的批次既不是按键,也不是无充能批次", () => {
    const batch = (): any[] => [
      ...Array.from({ length: 29 }, (_, i) =>
        row(
          LogEvent.SPELL_AURA_APPLIED,
          BATCH_MS,
          "priest",
          String(900_000 + i),
          "x",
        ),
      ),
      row(LogEvent.SPELL_AURA_APPLIED, BATCH_MS, "priest"),
    ];
    const priest = (actionOut: any[]): any => ({
      id: "priest",
      name: "priest",
      auraEvents: batch(),
      actionOut,
      spellCastEvents: [
        {
          spellId: POM_CAST,
          spellName: "Prayer of Mending",
          srcUnitId: "priest",
          destUnitId: "a",
          logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: PRESS },
        },
      ],
    });
    const read = (actionOut: any[]) => [
      ...hiddenPressReadings(priest(actionOut), POM_CAST, T0, T0 + 200_000).map(
        (r) => r.batchMs,
      ),
      ...chargelessBatchAuraMs(priest(actionOut), POM_CAST, T0, T0 + 200_000),
    ];
    // copies that never moved: the batch is read (a press, or a batch the
    // charge refuses) as before
    expect(read([on(PRESS + 10, "a")])).toEqual([BATCH_MS]);
    expect(
      read([
        on(PRESS + 10, "a"),
        off(BATCH_MS - 2_000, "a"),
        on(BATCH_MS - 1_000, "b"),
      ]),
    ).toEqual([]);
  });
});
