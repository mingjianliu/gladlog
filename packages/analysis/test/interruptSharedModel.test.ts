/**
 * GH #159 family 3 (pipeline T366): the interrupt readers read the shared
 * cooldown model when they have the round — `unitCooldownExactAt` on the
 * kicker's `unitCooldownEntry`, exact (no rendered-second slack, no press
 * clamped to its second: 0.4 s left is not ready) — and the model takes a
 * pet interrupt's pet rows as the owner's presses.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  unitCooldownEntry,
  unitCooldownExactAt,
} from "../src/utils/cooldowns";
import {
  interruptBackAtMs,
  interruptCooldownRemainingMs,
  interruptCooldownSeconds,
  interruptReadySinceMs,
} from "../src/utils/enemyInterrupts";
import { makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const row = (spellId: string, s: number, src = "H") => ({
  spellId,
  spellName: "x",
  srcUnitId: src,
  timestamp: T0 + s * 1000,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: T0 + s * 1000,
    parameters: [],
  },
});
const combatOf = (u: unknown) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: { [(u as { id: string }).id]: u },
  }) as unknown as AtomicArenaCombat;

const COUNTER_SHOT = "147362";
const hunter = (casts: number[]) =>
  makeUnit("H", {
    class: CombatUnitClass.Hunter,
    spec: CombatUnitSpec.Hunter_BeastMastery,
    spellCastEvents: casts.map((s) => row(COUNTER_SHOT, s)) as never,
  });

describe("unitCooldownExactAt (T366)", () => {
  it("reads at the instant: 0.2 s left is not ready, the return instant is", () => {
    const u = hunter([20.7]);
    const c = combatOf(u);
    const cd = unitCooldownEntry(u, c, COUNTER_SHOT)!.cooldownSeconds;
    const back = 20.7 + cd;
    expect(
      unitCooldownExactAt(u, c, COUNTER_SHOT, back - 0.2)!.remainingS,
    ).toBeCloseTo(0.2, 6);
    expect(unitCooldownExactAt(u, c, COUNTER_SHOT, back)).toEqual({
      remainingS: 0,
      readySinceS: back,
    });
    // in the press's own rendered second, before it: in hand, never out
    expect(unitCooldownExactAt(u, c, COUNTER_SHOT, 20.5)).toEqual({
      remainingS: 0,
      readySinceS: null,
    });
    // a press at the instant: spent, unless only presses before it count
    expect(
      unitCooldownExactAt(u, c, COUNTER_SHOT, 20.7)!.remainingS,
    ).toBeCloseTo(cd, 6);
    expect(
      unitCooldownExactAt(u, c, COUNTER_SHOT, 20.7, { pressesBefore: true }),
    ).toEqual({ remainingS: 0, readySinceS: null });
  });

  it("the interrupt readers with the round agree with their cast-list reading", () => {
    const u = hunter([10, 40.3]);
    const c = combatOf(u);
    const cd = interruptCooldownSeconds(COUNTER_SHOT, u)!;
    for (const s of [5, 10, 10.5, 33.9, 10 + cd, 40.3, 50, 40.3 + cd + 1]) {
      const ms = T0 + s * 1000;
      expect(
        interruptCooldownRemainingMs(u, COUNTER_SHOT, ms, { combat: c }),
      ).toBeCloseTo(interruptCooldownRemainingMs(u, COUNTER_SHOT, ms), 3);
      expect(
        interruptCooldownRemainingMs(u, COUNTER_SHOT, ms, {
          combat: c,
          kicksBefore: true,
        }),
      ).toBeCloseTo(
        interruptCooldownRemainingMs(u, COUNTER_SHOT, ms, {
          kicksBefore: true,
        }),
        3,
      );
      expect(interruptReadySinceMs(u, COUNTER_SHOT, ms, c)).toBe(
        interruptReadySinceMs(u, COUNTER_SHOT, ms),
      );
    }
    expect(interruptBackAtMs(u, COUNTER_SHOT, T0 + 40_400, cd, c)).toBe(
      interruptBackAtMs(u, COUNTER_SHOT, T0 + 40_400, cd),
    );
  });
});

describe("the model can only add time left (codex 85-tk-L10-T366-1)", () => {
  it("a model return earlier than the cast-list reading does not make the kick ready", () => {
    // Shambling Rush 91807: a DB2 row without a cooldown — no model answer,
    // the cast-list reading's 15 s fallback stays (#5)
    const SHAMBLING_RUSH = "91807";
    const dk = makeUnit("D", {
      class: CombatUnitClass.DeathKnight,
      spec: CombatUnitSpec.DeathKnight_Unholy,
      spellCastEvents: [row(SHAMBLING_RUSH, 10, "D")] as never,
    });
    const c = combatOf(dk);
    expect(unitCooldownExactAt(dk, c, SHAMBLING_RUSH, 11)).toBeUndefined();
    expect(
      interruptCooldownRemainingMs(dk, SHAMBLING_RUSH, T0 + 11_000, {
        combat: c,
      }),
    ).toBe(interruptCooldownRemainingMs(dk, SHAMBLING_RUSH, T0 + 11_000));
  });
  it("float noise at the return millisecond is ready (#7)", () => {
    const u = hunter([10.096]);
    const c = combatOf(u);
    const cd = unitCooldownEntry(u, c, COUNTER_SHOT)!.cooldownSeconds;
    expect(
      unitCooldownExactAt(u, c, COUNTER_SHOT, 10.096 + cd)!.remainingS,
    ).toBe(0);
  });
});

describe("a pet interrupt keeps the cast-list reading (T366: codex -1 #1, -1b #1, -1c #1)", () => {
  const SPELL_LOCK = "19647";
  const COMMAND_DEMON = "119910";
  const GRIMOIRE_SPELL_LOCK = "132409";
  const warlock = () =>
    makeUnit("W", {
      class: CombatUnitClass.Warlock,
      spec: CombatUnitSpec.Warlock_Affliction,
      // a command whose pet row is missing (be070452 r0), Grimoire of
      // Sacrifice's own Spell Lock (be070452 r2), the pet's own casts
      spellCastEvents: [
        row(COMMAND_DEMON, 30, "W"),
        row(GRIMOIRE_SPELL_LOCK, 108.298, "W"),
      ] as never,
      petSpellCastEvents: [
        row(SPELL_LOCK, 9.111, "Pet-1"),
        row(SPELL_LOCK, 110.428, "Pet-2"),
      ] as never,
    });
  it("remaining, ready-since and the return equal the cast-list reading at every instant", () => {
    const u = warlock();
    const c = combatOf(u);
    for (const s of [5, 9.5, 20, 31, 40, 54, 109, 110.426, 111, 120, 140]) {
      const ms = T0 + s * 1000;
      for (const id of [SPELL_LOCK, COMMAND_DEMON, GRIMOIRE_SPELL_LOCK]) {
        expect(
          interruptCooldownRemainingMs(u, id, ms, { combat: c }),
        ).toBe(interruptCooldownRemainingMs(u, id, ms));
        expect(interruptReadySinceMs(u, id, ms, c)).toBe(
          interruptReadySinceMs(u, id, ms),
        );
      }
    }
    expect(interruptBackAtMs(u, SPELL_LOCK, T0 + 110_430, 24, c)).toBe(
      interruptBackAtMs(u, SPELL_LOCK, T0 + 110_430, 24),
    );
  });
});

describe("an effect id with no castable twin keeps the cast-list reading (T366: codex -1d #1)", () => {
  // 944d21b0 r0: the Felguard's Axe Toss 89766, read through its interrupt
  // effect 347008 at a later cast start
  const AXE_TOSS_CAST = "89766";
  const AXE_TOSS_EFFECT = "347008";
  it("remaining, ready-since and the return equal the cast-list reading at every instant", () => {
    const u = makeUnit("W", {
      class: CombatUnitClass.Warlock,
      spec: CombatUnitSpec.Warlock_Demonology,
      spellCastEvents: [row(AXE_TOSS_CAST, 98.077, "W")] as never,
      petSpellCastEvents: [row(AXE_TOSS_CAST, 98.077, "Pet-1")] as never,
    });
    const c = combatOf(u);
    for (const s of [90, 98.1, 105, 119.426, 125, 140]) {
      const ms = T0 + s * 1000;
      for (const kicksBefore of [false, true])
        expect(
          interruptCooldownRemainingMs(u, AXE_TOSS_EFFECT, ms, {
            combat: c,
            kicksBefore,
          }),
        ).toBe(
          interruptCooldownRemainingMs(u, AXE_TOSS_EFFECT, ms, { kicksBefore }),
        );
      expect(interruptReadySinceMs(u, AXE_TOSS_EFFECT, ms, c)).toBe(
        interruptReadySinceMs(u, AXE_TOSS_EFFECT, ms),
      );
    }
    expect(interruptBackAtMs(u, AXE_TOSS_EFFECT, T0 + 98_100, 30, c)).toBe(
      interruptBackAtMs(u, AXE_TOSS_EFFECT, T0 + 98_100, 30),
    );
  });
});

describe("the model's remaining time is whole ms (T366: codex -1e #1)", () => {
  it("float noise in the model's seconds does not win over the cast list's whole ms", () => {
    // b54eb6bd r1: Counterspell 11,850 ms left at a cast start; the model's
    // 11850.000000000002 printed 11.9 s for 11.8
    // (26.853 + cd − 39.003) × 1000 carries the noise for any cd
    for (const at of [39.003, 30, 45.5]) {
      const u = hunter([26.853]);
      const c = combatOf(u);
      const ms = T0 + at * 1000;
      for (const kicksBefore of [false, true]) {
        const v = interruptCooldownRemainingMs(u, COUNTER_SHOT, ms, {
          combat: c,
          kicksBefore,
        });
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBe(
          interruptCooldownRemainingMs(u, COUNTER_SHOT, ms, { kicksBefore }),
        );
      }
    }
  });
});

describe("only float noise is snapped (T366: codex -1f)", () => {
  it("a sub-millisecond time left the model really has is kept", async () => {
    const cooldowns = await import("../src/utils/cooldowns");
    const u = hunter([26.853]);
    const c = combatOf(u);
    const spy = vi
      .spyOn(cooldowns, "unitCooldownExactAt")
      .mockReturnValue({ remainingS: 0.0004, readySinceS: null } as never);
    try {
      const v = interruptCooldownRemainingMs(u, COUNTER_SHOT, T0 + 60_000, {
        combat: c,
      });
      expect(v).toBeCloseTo(0.4, 6);
    } finally {
      spy.mockRestore();
    }
  });
});
