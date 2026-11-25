import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import {
  makeAuraEvent,
  makeDamageEvent,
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

function round(tickSeconds: number[], applied: number[], removed?: number) {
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
    .map((i) => [i.fromS, i.toS, i.inferredEnd, i.capFromS]);
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T193: an inferred aura end follows the source's ticks", () => {
  it("no tick past the cap: the holder's 18 s", () => {
    expect(round([12, 15, 18, 21, 24, 27], [9.012])).toEqual([
      [9.012, 27.012, true, 9.012],
    ]);
  });

  it("ticking past the cap with no REFRESH row: up to the last tick", () => {
    expect(round([12, 27, 29.268, 32.3], [9.012])).toEqual([
      [9.012, 32.3, true, undefined],
    ]);
  });

  it("a later application bounds the ticks of the run before it", () => {
    expect(round([29.268, 41, 62], [9.012, 40], 50)).toEqual([
      [9.012, 29.268, true, undefined],
      [40, 50, false, undefined],
    ]);
  });

  it("a logged REMOVED is the end, whatever ticks follow", () => {
    expect(round([20, 26], [9.012], 22)).toEqual([
      [9.012, 22, false, undefined],
    ]);
  });
});
