/**
 * GH #65 item 1 (2026-09-23, user ruling 2026-09-22: empower- and combo-point-
 * scaled durations are one shape): an aura's length set by a parameter of the
 * cast that produced it, read from the log (`castParamAt`), and priced by
 * `buffFullDurationForCaster(…, atMs)` with the talent layer on top.
 */
import {
  CombatUnitPowerType,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import {
  CAST_PARAM_WINDOW_MS,
  castParamAt,
  castParamPartsAt,
  empowerHoldClosedBetween,
} from "../src/utils/castParam";
import { makeUnit } from "./ported/testHelpers";

const T = 1_000_000;
const cast = (spellId: string, ms: number) =>
  ({
    spellId,
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  }) as never;
const sample = (ms: number, cp: number, max = 5) =>
  ({
    timestamp: ms,
    advancedActorPowers: [
      { type: CombatUnitPowerType.ComboPoints, current: cp, max },
    ],
  }) as never;
const empower = (spellId: string, ms: number, level: number) =>
  ({
    spellId,
    level,
    logLine: { event: "SPELL_EMPOWER_END", timestamp: ms },
  }) as never;

describe("castParamAt — the parameter of the producing cast", () => {
  it("combo points: the finisher's own sample, before the cost", () => {
    const feral = {
      spellCastEvents: [cast("1079", T)],
      advancedActions: [sample(T, 5)],
    };
    expect(castParamAt(feral, "1079", T + 50)).toBe(5);
  });

  it("empower level: the SPELL_EMPOWER_END just before the application", () => {
    const evoker = { empowerEnds: [empower("355936", T, 2)] };
    expect(castParamAt(evoker, "355941", T + 10)).toBe(2);
  });

  it("outside the window, a different cast, or no sample → null (never inferred)", () => {
    const u = {
      spellCastEvents: [cast("1079", T)],
      advancedActions: [sample(T, 5)],
      empowerEnds: [empower("357208", T, 1)],
    };
    expect(castParamAt(u, "1079", T + CAST_PARAM_WINDOW_MS + 1)).toBeNull();
    expect(castParamAt(u, "355941", T + 10)).toBeNull(); // Fire Breath press ≠ Dream Breath
    expect(
      castParamAt({ spellCastEvents: [cast("1079", T)] }, "1079", T),
    ).toBeNull();
    expect(castParamAt(u, "774", T)).toBeNull(); // not a cast-parameter aura
  });

  it("T435: a hold the log shows interrupted is no Tip the Scales press (1215 8c449c7d r0: Dream Breath held 39.196 s, interrupted 39.483 s at a Stasis release)", () => {
    const interrupt = (spellId: string, ms: number) =>
      ({
        spellId,
        level: 1,
        logLine: { event: "SPELL_EMPOWER_INTERRUPT", timestamp: ms },
      }) as never;
    const held = { spellCastEvents: [cast("355936", T)] };
    // no END, no INTERRUPT: Tip the Scales, max level, that cast its source
    expect(castParamPartsAt(held, "355941", T + 287)).toEqual({
      read: 3,
      inferred: 0,
      source: { ms: T, spellId: "355936" },
    });
    expect(
      castParamAt(
        { ...held, empowerInterrupts: [interrupt("355936", T + 287)] },
        "355941",
        T + 287,
      ),
    ).toBeNull();
    // a released hold names its own SUCCESS as the source
    expect(
      castParamPartsAt(
        { ...held, empowerEnds: [empower("355936", T + 1500, 2)] },
        "355941",
        T + 1510,
      )?.source,
    ).toEqual({ ms: T, spellId: "355936" });
    // a release whose own SUCCESS the log lost: no source, the level still
    // read (1215 dac75479 r5: hold 125.451–125.853 s, an END at 163.442 s)
    const lost = castParamPartsAt(
      {
        ...held,
        empowerEnds: [
          empower("355936", T + 400, 2),
          empower("355936", T + 38_000, 1),
        ],
      },
      "355941",
      T + 38_010,
    );
    expect(lost).toEqual({ read: 1, inferred: 0 });
  });
});

describe("buffFullDurationForCaster(…, atMs) — formula base + talent layer", () => {
  it("Rip 4 × (CP + 1); Circle of Life and Death × Veinripper MULTIPLY (24 × 0.8 × 1.25 = 24)", () => {
    const CIRCLE = { id1: 82092, id2: 103152, count: 1 };
    const noVeinripper = makeUnit("f1", {
      spec: CombatUnitSpec.Druid_Feral,
      info: { talents: [CIRCLE], pvpTalents: [] },
      spellCastEvents: [cast("1079", T)],
      advancedActions: [sample(T, 5)],
    });
    expect(buffFullDurationForCaster("1079", noVeinripper, T)).toBeCloseTo(
      19.2,
    );
    const cp3 = makeUnit("f3", {
      spec: CombatUnitSpec.Druid_Feral,
      info: { talents: [CIRCLE], pvpTalents: [] },
      spellCastEvents: [cast("1079", T)],
      advancedActions: [sample(T, 3)],
    });
    expect(buffFullDurationForCaster("1079", cp3, T)).toBeCloseTo(12.8);
  });

  it("pipeline T290:原始之怒上的撕扯按 2 × (CP + 1),撕扯自己按 4 × (CP + 1)", () => {
    const CIRCLE = { id1: 82092, id2: 103152, count: 1 };
    const feral = (castId: string, cp: number) =>
      makeUnit("f", {
        spec: CombatUnitSpec.Druid_Feral,
        info: { talents: [CIRCLE], pvpTalents: [] },
        spellCastEvents: [cast(castId, T)],
        advancedActions: [sample(T, cp)],
      });
    // 2 × 6 = 12, × 0.8 Circle of Life and Death
    expect(
      buffFullDurationForCaster("1079", feral("285381", 5), T + 20),
    ).toBeCloseTo(9.6);
    expect(
      buffFullDurationForCaster("1079", feral("285381", 2), T + 20),
    ).toBeCloseTo(4.8);
    expect(
      buffFullDurationForCaster("1079", feral("1079", 5), T + 20),
    ).toBeCloseTo(19.2);
  });

  it("Rupture 7 CP = 32; Envenom 7 CP = 7", () => {
    const rogue = makeUnit("r1", {
      spec: CombatUnitSpec.Rogue_Subtlety,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [cast("1943", T), cast("32645", T + 5000)],
      advancedActions: [sample(T, 7, 7), sample(T + 5000, 7, 7)],
    });
    expect(buffFullDurationForCaster("1943", rogue, T)).toBe(32);
    expect(buffFullDurationForCaster("32645", rogue, T + 5000)).toBe(7);
  });

  it("Dream Breath 20 − 4 × level, Fire Breath 30 − 6 × level", () => {
    // makeUnit does not carry empowerEnds — attach it after
    const evoker = {
      ...makeUnit("e1", {
        spec: CombatUnitSpec.Evoker_Preservation,
        info: { talents: [], pvpTalents: [] },
      }),
      empowerEnds: [empower("355936", T, 1), empower("357208", T + 9000, 3)],
    };
    expect(buffFullDurationForCaster("355941", evoker, T + 5)).toBe(16);
    expect(buffFullDurationForCaster("357209", evoker, T + 9005)).toBe(12);
  });

  it("no atMs, or an unreadable parameter → exactly the previous answer", () => {
    expect(buffFullDurationForCaster("1079", undefined)).toBe(4);
    const blind = makeUnit("b1", { spec: CombatUnitSpec.Rogue_Subtlety });
    expect(buffFullDurationForCaster("1943", blind, T)).toBe(4);
  });

  it("T435: empowerHoldClosedBetween — an interrupt closes a hold; with `interrupt`, a release does not (1215 bdd3f01c r1: a hold begun 45 ms before a Stasis replay, interrupted by it)", () => {
    const u = {
      empowerEnds: [empower("355936", T + 30, 1)],
      empowerInterrupts: [
        {
          spellId: "357208",
          level: 0,
          logLine: { event: "SPELL_EMPOWER_INTERRUPT", timestamp: T + 44 },
        } as never,
      ],
    };
    expect(empowerHoldClosedBetween(u, "357208", T, T + 45)).toBe(true);
    expect(empowerHoldClosedBetween(u, "357208", T + 45, T + 90)).toBe(false);
    expect(empowerHoldClosedBetween(u, "355936", T, T + 45)).toBe(true);
    expect(
      empowerHoldClosedBetween(u, "355936", T, T + 45, undefined, "interrupt"),
    ).toBe(false);
    expect(empowerHoldClosedBetween(u, "355936", T, T + 45, T + 30)).toBe(
      false,
    );
  });
});
