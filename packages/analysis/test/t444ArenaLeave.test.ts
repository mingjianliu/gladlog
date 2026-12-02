/**
 * Pipeline T444 (GH #225 R1, user ruling 2026-12-02): a unit that leaves the
 * arena is reset to full before its Dampening comes off. That row and what
 * follows are no HP of the fight (ba983780 4:24.9; d2f4b973 r0: 11 % at
 * 4:55.83, full at 4:55.95, Dampening off at 4:56.23, the match's end at
 * 4:56.54).
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  ARENA_LEAVE_AURA_ID,
  ARENA_LEAVE_RESET_LEAD_MS,
  arenaLeaveCutIndex,
  hpReadingRows,
} from "../src/utils/advancedActions";
import {
  getUnitHpAtTimestamp,
  gridHpPct,
  hpTroughInWindow,
} from "../src/utils/cooldowns";
import { DAMPENING_AURA_ID } from "../src/utils/dampening";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeHealEvent,
  makeUnit,
} from "./ported/testHelpers";

const MAX = 1_000;
const leaver = (
  opts: {
    dampOffMs?: number;
    heal?: number;
    resetMs?: number;
    deathMs?: number;
  } = {},
) => {
  const resetMs = opts.resetMs ?? 9_950;
  const u = makeUnit("unit-1", {
    name: "Leaver",
    advancedActions: [
      makeAdvancedAction(5_000, 0, 0, MAX, 600),
      makeAdvancedAction(9_830, 0, 0, MAX, 110),
      makeAdvancedAction(resetMs, 0, 0, MAX, MAX),
      makeAdvancedAction(resetMs + 60, 0, 0, MAX, 990),
      makeAdvancedAction(resetMs + 120, 0, 0, MAX, MAX),
    ],
    auraEvents:
      opts.dampOffMs === undefined
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              ARENA_LEAVE_AURA_ID,
              opts.dampOffMs,
              "unit-1",
              "unit-1",
            ),
          ],
    deathRecords:
      opts.deathMs === undefined ? [] : [{ timestamp: opts.deathMs }],
  });
  if (opts.heal)
    (u as { healIn: unknown[] }).healIn = [
      makeHealEvent(resetMs - 1, "healer-1", opts.heal),
    ];
  return u;
};

describe("a unit's HP rows stop at its leaving the arena (T444)", () => {
  it("is keyed on the arena's Dampening aura", () => {
    expect(ARENA_LEAVE_AURA_ID).toBe(DAMPENING_AURA_ID);
  });

  it("the reset row and every row after it are no reading", () => {
    const u = leaver({ dampOffMs: 10_230 });
    expect(arenaLeaveCutIndex(u)).toBe(2);
    expect(hpReadingRows(u)).toHaveLength(2);
    // the last real reading stands: the tick, the point reading, the end
    expect(gridHpPct(u, 10_000)).toBe(11);
    expect(getUnitHpAtTimestamp(u, 10_500)).toBe(11);
    // …and a trough is not lifted by the rows after the reset
    expect(hpTroughInWindow(u, 0, 5, 11)?.pct).toBe(11);
  });

  it("without a Dampening removal, or with a heal that covers the jump, nothing is cut", () => {
    expect(arenaLeaveCutIndex(leaver())).toBe(5);
    expect(gridHpPct(leaver(), 10_000)).toBe(100);
    // a heal of the missing 890 logged between the two rows: a real heal;
    // only the rows after the removal are out
    const healed = leaver({ dampOffMs: 10_230, heal: 890 });
    expect(arenaLeaveCutIndex(healed)).toBe(5);
    expect(gridHpPct(healed, 10_000)).toBe(100);
  });

  it("a jump further back than the lead is no reset; rows after the removal are still out", () => {
    const u = leaver({ dampOffMs: 9_950 + ARENA_LEAVE_RESET_LEAD_MS + 1 });
    // rows at 9.95, 10.01 and 10.07 s all precede the removal at 10.451 s
    expect(arenaLeaveCutIndex(u)).toBe(5);
    const shuffle = leaver({ dampOffMs: 9_900 });
    // the round's end takes the aura off first: the reset comes after it
    expect(arenaLeaveCutIndex(shuffle)).toBe(2);
    expect(gridHpPct(shuffle, 10_000)).toBe(11);
  });

  // branch review 85-tk-L3-T444-1 #3 #4 #5 #8
  it("a stale-max row, a heal logged a line later, a row after the removal's line", () => {
    const row = (ms: number, line: number, max: number, hp: number) => {
      const a = makeAdvancedAction(ms, 0, 0, max, hp);
      a.logLine.lineIndex = line;
      return a;
    };
    const off = (ms: number, line: number) => {
      const e = makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        ARENA_LEAVE_AURA_ID,
        ms,
        "unit-1",
        "unit-1",
      );
      e.logLine.lineIndex = line;
      return e;
    };
    // #3: 1000 / 1000 just before the max steps to 1200 is 83 %, no reset
    const stale = makeUnit("unit-1", {
      advancedActions: [
        row(9_600, 1, 1_000, 800),
        row(9_800, 2, 1_000, 1_000),
        row(9_900, 3, 1_200, 1_000),
      ],
      auraEvents: [off(10_000, 4)],
    });
    expect(arenaLeaveCutIndex(stale)).toBe(3);
    expect(gridHpPct(stale, 10_000)).toBe(83);
    // #4: the heal that made the row is logged one line after it
    const healed = makeUnit("unit-1", {
      advancedActions: [row(9_800, 1, 1_000, 100), row(9_900, 2, 1_000, 1_000)],
      auraEvents: [off(10_000, 4)],
    });
    const heal = makeHealEvent(9_900, "healer-1", 900);
    heal.logLine.lineIndex = 3;
    (healed as { healIn: unknown[] }).healIn = [heal];
    expect(arenaLeaveCutIndex(healed)).toBe(2);
    expect(gridHpPct(healed, 10_000)).toBe(100);
    // #5: a row in the removal's millisecond, logged after it
    const sameMs = makeUnit("unit-1", {
      advancedActions: [
        row(9_950, 1, 1_000, 980),
        row(10_000, 31, 1_000, 1_000),
      ],
      auraEvents: [off(10_000, 30)],
    });
    expect(arenaLeaveCutIndex(sameMs)).toBe(1);
    expect(gridHpPct(sameMs, 11_000)).toBe(98);
    // #8: a caller with only the rows does not fix the answer for the unit
    const full = leaver({ dampOffMs: 10_230 });
    expect(
      hpReadingRows({ id: full.id, advancedActions: full.advancedActions }),
    ).toHaveLength(5);
    expect(gridHpPct(full, 10_000)).toBe(11);
  });

  it("a Dampening removal at the unit's death is the death's", () => {
    const u = leaver({ dampOffMs: 10_230, deathMs: 10_240 });
    expect(arenaLeaveCutIndex(u)).toBe(5);
  });
});
