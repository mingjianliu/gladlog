import {
  CombatUnitPowerType,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { PRESS_APPLICATIONS_OVERLAP } from "../src/data/castParamDurations";
import { ensureAnalysisData } from "../src/data/ensure";
import { pressDuration } from "../src/utils/offListPress";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

/**
 * Pipeline T397 (ruling A1, 2026-11-30): Between the Eyes' presses each run
 * their own length (2 + 2 × points) and the buff is up while any runs; the
 * 12.1.5 log re-states it as REMOVED + APPLIED, 6 ms ahead of each press.
 * The `[PRESS]` line's `lasts` is how long it stays up after the press.
 */
const T0 = 1_000_000;
const BTE = "315341";
const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;

beforeAll(async () => {
  await ensureAnalysisData();
});

/** [seconds after T0, combo points] — each press re-states the aura 6 ms ahead */
const rogue = (
  presses: Array<[number, number?]>,
  extraRows: ReturnType<typeof makeAuraEvent>[] = [],
) => {
  const u = makeUnit("r", {
    spec: CombatUnitSpec.Rogue_Outlaw,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: presses.map(([s]) =>
      makeSpellCastEvent(BTE, T0 + s * 1000, "e"),
    ),
    advancedActions: presses.map(([s, cp]) => ({
      timestamp: T0 + s * 1000,
      advancedActorPowers:
        cp === undefined
          ? [{ type: CombatUnitPowerType.Energy, current: 45, max: 100 }]
          : [{ type: CombatUnitPowerType.ComboPoints, current: cp, max: 7 }],
    })),
  } as unknown as Parameters<typeof makeUnit>[1]);
  const rows: ReturnType<typeof makeAuraEvent>[] = [];
  presses.forEach(([s], i) => {
    const ms = T0 + s * 1000 - 6;
    if (i > 0) rows.push(makeAuraEvent(REMOVED, BTE, ms, "r", "r", "BUFF"));
    rows.push(makeAuraEvent(APPLIED, BTE, ms, "r", "r", "BUFF"));
  });
  (u as { auraEvents: unknown[] }).auraEvents = [...rows, ...extraRows].sort(
    (a, b) => a.logLine.timestamp - b.logLine.timestamp,
  );
  return u;
};

describe("T397 A1: Between the Eyes lasts as long as an earlier press still runs", () => {
  it("is registered", () => {
    expect(PRESS_APPLICATIONS_OVERLAP.has(BTE)).toBe(true);
  });

  it("0f780baf r1: a 5-point press 1 s after a 7-point one lasts 15 s, not 12", () => {
    const u = rogue([
      [0, 7],
      [1, 5],
    ]);
    const d = pressDuration(u, u.spellCastEvents[1]!, [u], u.spellCastEvents);
    // the 7-point press ends 16 s after its cast; read from the second
    // press's row (1 s − 6 ms in)
    expect(d?.durationSeconds).toBeCloseTo(15.006, 3);
  });

  it("a press whose only row is its stack (APPLIED_DOSE 6 ms ahead) reads that row (codex 85-tk-L8-T397-1 #1)", () => {
    const u = rogue([
      [0, 7],
      [1, 5],
    ]);
    // the second press logged as a stack, not a re-stated pair
    (u as { auraEvents: unknown[] }).auraEvents = [
      makeAuraEvent(APPLIED, BTE, T0 - 6, "r", "r", "BUFF"),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED_DOSE,
        BTE,
        T0 + 994,
        "r",
        "r",
        "BUFF",
      ),
    ];
    const d = pressDuration(u, u.spellCastEvents[1]!, [u], u.spellCastEvents);
    expect(d?.row.logLine.event).toBe(LogEvent.SPELL_AURA_APPLIED_DOSE);
    expect(d?.durationSeconds).toBeCloseTo(15.006, 3);
  });

  it("its own row 1 ms ahead wins over a REFRESH logged after the cast (codex 85-tk-L8-T397-1b #1, 62d13045)", () => {
    const u = rogue([[0, 6]]);
    const own = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED_DOSE,
      BTE,
      T0 - 1,
      "r",
      "r",
      "BUFF",
    );
    (u as { auraEvents: unknown[] }).auraEvents = [
      makeAuraEvent(APPLIED, BTE, T0 - 5000, "r", "r", "BUFF"),
      own,
      makeAuraEvent(
        LogEvent.SPELL_AURA_REFRESH,
        BTE,
        T0 + 658,
        "r",
        "r",
        "BUFF",
      ),
    ];
    const d = pressDuration(u, u.spellCastEvents[0]!, [u], u.spellCastEvents);
    expect(d?.row).toBe(own);
    expect(d?.durationSeconds).toBe(14);
  });

  it("an APPLIED in the cast's millisecond wins over a stack's REFRESH 34 ms ahead (codex 85-tk-L8-T397-1c #1, aec54f60)", () => {
    const u = rogue([[0, 7]]);
    const own = makeAuraEvent(APPLIED, BTE, T0, "r", "r", "BUFF");
    (u as { auraEvents: unknown[] }).auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_REFRESH,
        BTE,
        T0 - 34,
        "r",
        "r",
        "BUFF",
      ),
      own,
    ];
    const d = pressDuration(u, u.spellCastEvents[0]!, [u], u.spellCastEvents);
    expect(d?.row).toBe(own);
    expect(d?.durationSeconds).toBe(16);
  });

  it("a DOSE ahead wins over a REFRESH 9 ms before it (codex 85-tk-L8-T397-1c #1, d4a76158)", () => {
    const u = rogue([[0, 7]]);
    const own = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED_DOSE,
      BTE,
      T0 - 6,
      "r",
      "r",
      "BUFF",
    );
    (u as { auraEvents: unknown[] }).auraEvents = [
      makeAuraEvent(APPLIED, BTE, T0 - 5000, "r", "r", "BUFF"),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REFRESH,
        BTE,
        T0 - 15,
        "r",
        "r",
        "BUFF",
      ),
      own,
      makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, BTE, T0 - 6, "r", "r", "BUFF"),
    ];
    const d = pressDuration(u, u.spellCastEvents[0]!, [u], u.spellCastEvents);
    expect(d?.row).toBe(own);
    expect(d?.durationSeconds).toBe(16);
  });

  it("its own length when it outlasts the earlier press", () => {
    const u = rogue([
      [0, 5],
      [8, 7],
    ]);
    const d = pressDuration(u, u.spellCastEvents[1]!, [u], u.spellCastEvents);
    expect(d?.durationSeconds).toBe(16);
  });

  it("an earlier press whose run the log closed (a REMOVED no APPLIED re-states) adds nothing", () => {
    const u = rogue(
      [
        [0, 7],
        [5, 5],
      ],
      [makeAuraEvent(REMOVED, BTE, T0 + 3000, "r", "r", "BUFF")],
    );
    const d = pressDuration(u, u.spellCastEvents[1]!, [u], u.spellCastEvents);
    expect(d?.durationSeconds).toBe(12);
  });
});

describe("GH #179: Between the Eyes with no logged combo points", () => {
  it("be315629 r6: the energy-only SUCCESS leaves its 2-second placeholder unprinted", () => {
    const u = rogue([[0, 4], [39.084], [70, 3]]);
    const rows = u.spellCastEvents;
    expect(pressDuration(u, rows[0]!, [u], rows)?.durationSeconds).toBe(10);
    expect(pressDuration(u, rows[1]!, [u], rows)).toBeUndefined();
    expect(pressDuration(u, rows[2]!, [u], rows)?.durationSeconds).toBe(8);
  });

  it("keeps the independently priced earlier stack with points", () => {
    const u = rogue([[0, 7], [1]]);
    const rows = u.spellCastEvents;
    expect(pressDuration(u, rows[1]!, [u], rows)?.durationSeconds).toBeCloseTo(15.006);
  });
});
