import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import { makeAuraEvent, makeDamageEvent, makeUnit } from "./ported/testHelpers";

// pipeline T193 (codex 85-tk-L3-T193-1 #1): Virulent Plague is 18 s for an
// Ebon Fever holder and is kept running with no REFRESH row. An end the log
// never showed follows the source's ticks, not the 18 s cap. The real shape:
// applied at 9.012 s, no REFRESH / REMOVED, still ticking at 29.268 s.

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const PLAGUE = "191587";
const EBON_FEVER = { id1: 76197, id2: 96334, count: 1 };

function round(
  tickSeconds: number[],
  applied: number[],
  removed?: number,
  /** a batch re-stating the holder at this second (six other auras) */
  batchAt?: number,
) {
  const dk = makeUnit("dk", {
    spec: CombatUnitSpec.DeathKnight_Unholy,
    info: { talents: [EBON_FEVER], pvpTalents: [] },
  });
  const tick = (s: number, event: LogEvent) => {
    const d = makeDamageEvent(at(s), 100, "t1");
    return {
      ...d,
      logLine: { ...d.logLine, event },
      spellId: PLAGUE,
      srcUnitId: "dk",
    };
  };
  const target = makeUnit("t1", {
    auraEvents: [
      ...applied.map((s) =>
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, PLAGUE, at(s), "dk", "t1"),
      ),
      ...(batchAt === undefined
        ? []
        : ["1", "2", "3", "4", "5", "6"].map((id) =>
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              `99990${id}`,
              at(batchAt),
              "t1",
              "t1",
              "BUFF",
            ),
          )),
      ...(removed === undefined
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              PLAGUE,
              at(removed),
              "dk",
              "t1",
            ),
          ]),
    ],
    damageIn: tickSeconds.map((s) => tick(s, LogEvent.SPELL_PERIODIC_DAMAGE)),
  });
  const combat = { startTime: T0, endTime: at(120), units: { dk, t1: target } };
  return buildAuraIntervals(target, combat)
    .filter((i) => i.spellId === PLAGUE)
    .map((i) => [i.fromS, i.toS, i.inferredEnd, i.capFromS, i.capToS]);
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T193: an inferred aura end follows the source's ticks", () => {
  it("no tick past the cap: the holder's 18 s", () => {
    expect(round([12, 15, 18, 21, 24, 27], [9.012])).toEqual([
      [9.012, 27.012, true, 9.012, undefined],
    ]);
  });

  it("ticking past the cap with no REFRESH row: up to the last tick", () => {
    expect(round([12, 27, 29.268, 32.3], [9.012])).toEqual([
      // the official length stays readable: capToS − capFromS = 18
      [9.012, 32.3, true, 9.012, 27.012],
    ]);
  });

  it("a later application bounds the ticks of the run before it", () => {
    expect(round([29.268, 41, 62], [9.012, 40], 50)).toEqual([
      [9.012, 29.268, true, 9.012, 27.012],
      [40, 50, false, undefined, undefined],
    ]);
  });

  it("a logged REMOVED is the end, whatever ticks follow", () => {
    expect(round([20, 26], [9.012], 22)).toEqual([
      [9.012, 22, false, undefined, undefined],
    ]);
  });

  // codex 85-tk-L3-T193-1b #1 (real shape: ticks at 106.042 and 107.502, a
  // batch re-stating the plague at 107.468): one aura, no gap at 107.0
  it("re-stated past its length while ticking: the same run", () => {
    expect(round([27, 30, 33, 34.5, 36], [9.012, 34.4], 40)).toEqual([
      [9.012, 40, false, undefined, undefined],
    ]);
  });

  // codex 85-tk-L3-T193-1c #1: the tick before the batch lies BEFORE the cap
  // (capped at 27.012; ticks 26.9 and 28.4, the batch at 28.3)
  it("re-stated in a batch just past the cap, the last tick just before it", () => {
    expect(round([24, 26.9, 28.4, 31], [9.012, 28.3], undefined, 28.3)).toEqual(
      [[9.012, 31, true, 9.012, 27.012]],
    );
  });

  // codex 85-tk-L3-T193-1d #1 (287ee68f r0, Expurgation): the same rows with
  // no batch are a re-application — every DoT ticks in its last seconds
  it("applied again just past the cap, no batch: a new run", () => {
    expect(round([24, 26.9, 28.4, 31], [9.012, 28.3])).toEqual([
      [9.012, 27.012, true, 9.012, undefined],
      [28.3, 46.3, true, 28.3, undefined],
    ]);
  });

  // codex 85-tk-L3-T193-1c #3: the re-statement itself is evidence
  it("re-stated after its last tick: up at least to that row", () => {
    expect(round([27, 30, 33], [9.012, 34])).toEqual([
      [9.012, 34, true, 9.012, 27.012],
    ]);
  });

  it("applied again long after its last tick: a new run", () => {
    expect(round([27, 30], [9.012, 34.4], 40)).toEqual([
      [9.012, 30, true, 9.012, 27.012],
      [34.4, 40, false, undefined, undefined],
    ]);
  });

  // codex 85-tk-L3-T193-1b #3: the memo sees a missed tick added later
  it("the memo is keyed on the missed-tick stream too", () => {
    const dk = makeUnit("dk", {
      spec: CombatUnitSpec.DeathKnight_Unholy,
      info: { talents: [EBON_FEVER], pvpTalents: [] },
    });
    const target = makeUnit("t1", {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          PLAGUE,
          at(9.012),
          "dk",
          "t1",
        ),
      ],
      damageIn: [],
    });
    const misses: unknown[] = [];
    (target as unknown as { missesIn: unknown[] }).missesIn = misses;
    const combat = {
      startTime: T0,
      endTime: at(120),
      units: { dk, t1: target },
    };
    const end = () =>
      buildAuraIntervals(target, combat).find((i) => i.spellId === PLAGUE)!.toS;
    expect(end()).toBeCloseTo(27.012);
    const miss = makeDamageEvent(at(29.268), 0, "t1");
    misses.push({
      ...miss,
      logLine: { ...miss.logLine, event: LogEvent.SPELL_PERIODIC_MISSED },
      spellId: PLAGUE,
      srcUnitId: "dk",
    });
    expect(end()).toBeCloseTo(29.268);
  });
});
