/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects */
/**
 * T435 — three eval-side carries of codex 82-C-bundle-eval-rest:
 *  #1 the clean aura runs join a re-listing the holder had no charge to
 *     press, as the interval builder does (T276);
 *  #2 the Stasis gate's dose count reads the producer's dose walk, so a
 *     dose logged as the storing aura's REMOVED + APPLIED in one millisecond
 *     (a38e62d8 r0) is counted and a line that drops its spell fails;
 *  #5 the per-app `pressed` reads a cast the parameter table prices the
 *     aura from (Primal Wrath's Rip), as the bump path does.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { emitStasisEntries } from "@gladlog/analysis/src/context/timelineSections/stasis";
import { buildAuraIntervalsUncached } from "@gladlog/analysis/src/utils/auraIntervals";
import { extractStasisEvents } from "@gladlog/analysis/src/utils/combatStates";
import { CombatUnitPowerType, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  builderNewApplication,
  cleanAuraRuns,
  pressedAtApplication,
} from "../scripts/lib/auraRuns";
import { stasisListedFewerThanDoses } from "../scripts/scan5/t375";

beforeAll(async () => {
  await ensureAnalysisData();
});

// the hiddenPress.test T276 shape: Evasion pressed 30 s before a re-stating
// batch of 30 APPLIED rows it had no charge for, REMOVED 5 s after it
const T0 = 1_000_000;
const EVASION = "5277";
const BATCH_MS = T0 + 70_516;
const row = (event: LogEvent, id: string, ms: number, src = "rogue"): any => ({
  spellId: id,
  spellName: id,
  srcUnitId: src,
  destUnitId: "rogue",
  timestamp: ms,
  logLine: { event, timestamp: ms },
});
const rogueRows = [
  row(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS - 30_000),
  ...Array.from({ length: 29 }, (_, i) =>
    row(LogEvent.SPELL_AURA_APPLIED, String(900_000 + i), BATCH_MS, "x"),
  ),
  row(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS),
  row(LogEvent.SPELL_AURA_REMOVED, EVASION, BATCH_MS + 5_000),
];
const rogue: any = {
  id: "rogue",
  name: "rogue",
  auraEvents: rogueRows,
  spellCastEvents: [
    {
      spellId: EVASION,
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: BATCH_MS - 30_000,
      },
    },
  ],
};

describe("T435 #1 — clean aura runs join the builder's no-charge re-listing", () => {
  it("one run from the press to the REMOVED, as the builder reads it", () => {
    const runs = cleanAuraRuns(
      rogueRows.filter((a) => a.spellId === EVASION),
      { isNewApplication: builderNewApplication({ rogue }, EVASION) },
    ).map((r) => [r.fromMs - T0, r.toMs - T0]);
    expect(runs).toEqual([[40_516, 75_516]]);
    const built = buildAuraIntervalsUncached(rogue, {
      startTime: T0,
      endTime: T0 + 200_000,
    } as any)
      .filter((iv) => iv.spellId === EVASION)
      .map((iv) => [iv.fromS * 1000, iv.toS * 1000]);
    expect(built).toEqual([[40_516, 75_516]]);
  });
});

describe("T435 #5 — a cast the parameter table prices from is a press", () => {
  const T = 2_000_000;
  const feral: any = {
    spellCastEvents: [
      {
        spellId: "285381",
        logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T },
      },
    ],
    advancedActions: [
      {
        timestamp: T,
        advancedActorPowers: [
          { type: CombatUnitPowerType.ComboPoints, current: 5, max: 5 },
        ],
      },
    ],
  };
  it("Primal Wrath 1 ms before Rip: pressed", () => {
    expect(pressedAtApplication(feral, "1079", T + 1)).toBe(true);
  });
  it("no cast at all: not pressed", () => {
    expect(pressedAtApplication({ spellCastEvents: [] }, "1079", T + 1)).toBe(
      false,
    );
  });
});

const aura = (event: LogEvent, spellId: string, ms: number): any => ({
  logLine: { event, timestamp: ms },
  timestamp: ms,
  spellId,
  spellName: "Stasis",
  srcUnitId: "evoker",
  destUnitId: "evoker",
});
const cast = (spellId: string, spellName: string, ms: number): any => ({
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  spellId,
  spellName,
  srcUnitId: "evoker",
});
// the a38e62d8 r0 shape (analysis stasisRelease.test, T352)
const owner: any = {
  id: "evoker",
  auraEvents: [
    aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
    aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
    aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_000),
    aura(LogEvent.SPELL_AURA_APPLIED, "370537", 102_000),
    aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
    aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
    aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
  ],
  spellCastEvents: [
    cast("370537", "Stasis", 99_901),
    cast("366155", "Reversion", 101_290),
    cast("364343", "Echo", 101_990),
    cast("360995", "Verdant Embrace", 102_600),
    cast("361195", "Verdant Embrace", 102_880),
    cast("366155", "Reversion", 111_910),
    cast("364343", "Echo", 112_280),
    cast("361195", "Verdant Embrace", 112_650),
  ],
};
function check(line: string, unit = owner) {
  const v: string[] = [];
  let bumped = 0;
  stasisListedFewerThanDoses({
    owner: unit,
    ownerName: "Evoker",
    legacy: { startTime: 0, endTime: 130_000 },
    start: 0,
    lines: [line],
    bump: () => bumped++,
    violate: (_c: string, kind: string) => v.push(kind),
  } as any);
  return { v, bumped };
}

describe("T435 — Stasis gate reads the producer's dose walk", () => {
  it("all three named: checked, no violation", () => {
    expect(
      check("1:51  [YOU] [STASIS RELEASE] → Reversion, Echo, Verdant Embrace"),
    ).toEqual({ v: [], bumped: 1 });
  });
  it("does not expect a spell name for a dose beside only Hover", () => {
    const hover = {
      ...owner,
      spellCastEvents: [
        ...owner.spellCastEvents.filter(
          (c: { spellName: string }) => c.spellName !== "Verdant Embrace",
        ),
        cast("358267", "Hover", 102_880),
      ],
    };
    expect(
      check("1:51  [YOU] [STASIS RELEASE] → Reversion, Echo", hover),
    ).toEqual({
      v: [],
      bumped: 1,
    });
  });
  it("flags an actual stored line that omitted a cast-backed dispel", () => {
    const held = {
      ...owner,
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
      ],
      spellCastEvents: [
        cast("370537", "Stasis", 99_901),
        cast("374251", "Cauterizing Flame", 101_290),
        cast("364343", "Echo", 101_990),
        cast("361195", "Verdant Embrace", 102_880),
      ],
    };
    const lines: string[] = [];
    emitStasisEntries({
      stasisEvents: extractStasisEvents(held, {
        startTime: 0,
        endTime: 130_000,
      } as Parameters<typeof extractStasisEvents>[1]),
      addEntry: (_at, ...entries) => {
        lines.push(
          ...entries.filter(
            (entry): entry is string => typeof entry === "string",
          ),
        );
        return true;
      },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[STASIS STORED]");
    expect(check(lines[0]!, held)).toEqual({ v: ["fewer"], bumped: 1 });
  });
  it("the same-millisecond dose's spell dropped: a violation", () => {
    expect(
      check("1:51  [YOU] [STASIS RELEASE] → Reversion, Verdant Embrace").v,
    ).toEqual(["fewer"]);
  });
});
