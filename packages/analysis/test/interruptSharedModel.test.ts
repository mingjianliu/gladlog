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
import { beforeAll, describe, expect, it } from "vitest";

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

describe("a pet interrupt's pet rows are the owner's presses (T366)", () => {
  const SPELL_LOCK = "19647";
  const COMMAND_DEMON = "119910";
  const warlock = () =>
    makeUnit("W", {
      class: CombatUnitClass.Warlock,
      spec: CombatUnitSpec.Warlock_Affliction,
      // the warlock commands one Spell Lock (84.353 s); the felhunter casts
      // it then and twice on its own
      spellCastEvents: [row(COMMAND_DEMON, 84.353, "W")] as never,
      petSpellCastEvents: [
        row(SPELL_LOCK, 46.275, "Pet-1"),
        row(SPELL_LOCK, 84.4, "Pet-1"),
        row(SPELL_LOCK, 135.323, "Pet-1"),
      ] as never,
    });
  it("one press per Spell Lock, the commanded one once, dated at the pet's row (codex 85-tk-L10-T366-1 #1)", () => {
    const u = warlock();
    expect(
      unitCooldownEntry(u, combatOf(u), SPELL_LOCK)!.casts.map(
        (c) => c.timeSeconds,
      ),
    ).toEqual([46.275, 84.4, 135.323]);
  });
  it("the owner's own Spell Lock (Grimoire of Sacrifice 132409) is not the pet's press (codex 85-tk-L10-T366-1b #1)", () => {
    const u = makeUnit("W", {
      class: CombatUnitClass.Warlock,
      spec: CombatUnitSpec.Warlock_Affliction,
      spellCastEvents: [row("132409", 108.298, "W")] as never,
      petSpellCastEvents: [
        row(SPELL_LOCK, 46.275, "Pet-1"),
        row(SPELL_LOCK, 110.428, "Pet-2"),
      ] as never,
    });
    expect(
      unitCooldownEntry(u, combatOf(u), SPELL_LOCK)!.casts.map(
        (c) => c.timeSeconds,
      ),
    ).toEqual([46.275, 110.428]);
  });
  it("the pet's own Spell Lock spends the owner's cooldown in the model", () => {
    const u = warlock();
    const c = combatOf(u);
    expect(
      interruptCooldownRemainingMs(u, SPELL_LOCK, T0 + 50_000, { combat: c }),
    ).toBeGreaterThan(0);
  });
});
