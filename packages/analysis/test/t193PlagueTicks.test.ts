import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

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

// B269 (codex 80-WSL-BW57-12): The Hunt (cast 370965, DoT 370969), whose
// new copy lands 1.6 s after its cast — past the 1 s re-APPLIED pairing.
describe("B269: the ticks carry a run only up to the press its re-APPLIED stands for", () => {
  const HUNT = "370965";
  const HUNT_DOT = "370969";
  const dot = (src: string, s: number) => {
    const d = makeDamageEvent(at(s), 100, "t1");
    return {
      ...d,
      logLine: { ...d.logLine, event: LogEvent.SPELL_PERIODIC_DAMAGE },
      spellId: HUNT_DOT,
      srcUnitId: src,
    };
  };
  const dh = (id: string, castSeconds: number[], elsewhere: number[] = []) =>
    makeUnit(id, {
      spec: CombatUnitSpec.DemonHunter_Havoc,
      spellCastEvents: [
        ...castSeconds.map((s) =>
          makeSpellCastEvent(HUNT, at(s), "t1", "Target", id, "Source"),
        ),
        ...elsewhere.map((s) =>
          makeSpellCastEvent(HUNT, at(s), "t2", "Other", id, "Source"),
        ),
      ],
    });
  const intervals = (
    units: Record<string, ReturnType<typeof makeUnit>>,
    target: ReturnType<typeof makeUnit>,
  ) =>
    buildAuraIntervals(target, {
      startTime: T0,
      endTime: at(120),
      units: { ...units, t1: target },
    })
      .filter((i) => i.spellId === HUNT_DOT)
      .map((i) => [i.srcUnitId, i.fromS, i.toS, i.inferredEnd]);

  // #1: cast at 10, applied 10.4, REMOVED lost; pressed again at 100, the new
  // copy's first tick at 101.599, APPLIED 101.600, REMOVED 107
  it("a press's new copy ticking before its APPLIED is a new run, not the old one still up", () => {
    const target = makeUnit("t1", {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          HUNT_DOT,
          at(10.4),
          "dh",
          "t1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          HUNT_DOT,
          at(101.6),
          "dh",
          "t1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          HUNT_DOT,
          at(107),
          "dh",
          "t1",
        ),
      ],
      damageIn: [11.4, 12.4, 13.4, 14.4, 15.4, 101.599, 103, 105].map((s) =>
        dot("dh", s),
      ),
    });
    const ivs = intervals({ dh: dh("dh", [10, 100]) }, target);
    expect(ivs).toHaveLength(2);
    expect(ivs[0]![1]).toBeCloseTo(10.4, 3);
    // the old run ends at its official cap, not at the new copy's tick
    expect(ivs[0]![2] as number).toBeLessThan(17);
    expect(ivs[0]![3]).toBe(true);
    expect(ivs[1]).toEqual(["dh", 101.6, 107, false]);
  });

  it("…while with no press between, the ticks still carry the run (T193)", () => {
    const target = makeUnit("t1", {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          HUNT_DOT,
          at(10.4),
          "dh",
          "t1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          HUNT_DOT,
          at(19.6),
          "dh",
          "t1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          HUNT_DOT,
          at(21),
          "dh",
          "t1",
        ),
      ],
      damageIn: [11.4, 13.4, 15.4, 17.4, 19.599].map((s) => dot("dh", s)),
    });
    expect(intervals({ dh: dh("dh", [10]) }, target)).toEqual([
      ["dh", 10.4, 21, false],
    ]);
    // …nor does a press aimed at another unit end it (an Outbreak elsewhere
    // while a Virulent Plague ticks here)
    expect(intervals({ dh: dh("dh", [10], [18]) }, target)).toEqual([
      ["dh", 10.4, 21, false],
    ]);
    // …nor one here the APPLIED does not pair with, more than
    // PRESS_EFFECT_AURA_LAG_MS before it: Outbreak re-presses Virulent
    // Plague with no REFRESH row and its ticks run on (54c07981 r6)
    expect(intervals({ dh: dh("dh", [10, 17.5]) }, target)).toEqual([
      ["dh", 10.4, 21, false],
    ]);
  });

  // #2: two Demon Hunters of one name. dh1's copy (REMOVED lost) last ticks at
  // 36.600, the ms dh2's copy is APPLIED (its cast 1.7 s before); dh2's ends
  // at 40. Two sources: never one interval under dh1's GUID.
  it("two same-name sources' abutting runs stay two, each under its own GUID", () => {
    const target = makeUnit("t1", {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          HUNT_DOT,
          at(28),
          "dh1",
          "t1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          HUNT_DOT,
          at(36.6),
          "dh2",
          "t1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          HUNT_DOT,
          at(40),
          "dh2",
          "t1",
        ),
      ],
      damageIn: [
        ...[29, 31, 33, 35, 36.6].map((s) => dot("dh1", s)),
        ...[37.6, 39].map((s) => dot("dh2", s)),
      ],
    });
    expect(
      intervals({ dh1: dh("dh1", [27.6]), dh2: dh("dh2", [34.9]) }, target),
    ).toEqual([
      ["dh1", 28, 36.6, true],
      ["dh2", 36.6, 40, false],
    ]);
  });
});
