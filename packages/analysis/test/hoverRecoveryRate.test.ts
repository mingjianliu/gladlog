import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  cdChargesReadyAt,
  cdMaybeAvailableAt,
  cdRealisedSecondsUntilReady,
  unitCooldownEntry,
  warpClock,
} from "../src/utils/cooldowns";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const HOVER = "358267";
const BRONZE = "381748";
const TIME_SKIP = "404977";
const FLOW_STATE = "390148";
const TEMPORAL_BURST = "431698";
const VERDANT_EMBRACE = "360995";
const BRONZE_RATE = 1 / 0.85;
const PLAYER = "player-1";
const ALLY = "player-2";
const T0 = 1_000_000;

beforeAll(ensureAnalysisData);

function aura(spell: string, start: number, end: number, source = PLAYER) {
  return [
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED, spell, T0 + start * 1000, source, PLAYER, "BUFF",
    ),
    makeAuraEvent(
      LogEvent.SPELL_AURA_REMOVED, spell, T0 + end * 1000, source, PLAYER, "BUFF",
    ),
  ];
}

function entry(
  auraEvents: ReturnType<typeof aura>,
  spell = HOVER,
  spellCastEvents = [cast(spell, 5)],
  talents: Array<{ id1: number; id2: number; count: number }> = [],
) {
  const unit = makeUnit(PLAYER, {
    class: CombatUnitClass.Evoker,
    spec: CombatUnitSpec.Evoker_Augmentation,
    info: { talents, pvpTalents: [] },
    spellCastEvents,
    auraEvents: auraEvents.sort((a, b) => a.timestamp - b.timestamp),
  });
  const combat = {
    startTime: T0,
    endTime: T0 + 60_000,
    units: { [PLAYER]: unit },
  } as unknown as AtomicArenaCombat;
  return unitCooldownEntry(unit, combat, spell)!;
}

function cast(spell: string, seconds: number) {
  return makeSpellCastEvent(spell, T0 + seconds * 1000, PLAYER);
}

describe("Hover recovery under Time Skip and Blessing of the Bronze (GH #254)", () => {
  it("multiplies only during overlap and updates the ledger's ready instant", () => {
    const hover = entry([
      ...aura(BRONZE, 10, 16, ALLY),
      ...aura(TIME_SKIP, 12, 14),
    ]);
    const { tau, inverse } = warpClock(hover.rateWindows ?? []);
    expect(tau(12) - tau(10)).toBeCloseTo(2 * BRONZE_RATE, 8);
    expect(tau(14) - tau(12)).toBeCloseTo(2 * 11 * BRONZE_RATE, 8);
    expect(tau(16) - tau(14)).toBeCloseTo(2 * BRONZE_RATE, 8);
    expect(inverse(tau(5) + hover.cooldownSeconds)).toBeCloseTo(15.5, 8);
    expect(cdRealisedSecondsUntilReady(hover, 10)).toBeCloseTo(5.5, 8);
    expect(cdAvailableAt(hover, 14.9)).toBe(false);
    expect(cdAvailableAt(hover, 15.1)).toBe(true);
    expect(cdChargesReadyAt(hover, 15.1)).toBe(1);
  });

  it.each([
    ["Bronze alone", aura(BRONZE, 10, 12, ALLY), 2 * BRONZE_RATE + 2],
    ["Time Skip alone", aura(TIME_SKIP, 12, 14), 2 + 2 * 11],
    [
      "touching windows",
      [...aura(BRONZE, 10, 12, ALLY), ...aura(TIME_SKIP, 12, 14)],
      2 * BRONZE_RATE + 2 * 11,
    ],
  ])("preserves the old rate with %s", (_case, auras, expected) => {
    const { tau } = warpClock(entry(auras).rateWindows ?? []);
    expect(tau(14) - tau(10)).toBeCloseTo(expected, 8);
  });

  it("does not apply the interaction to Verdant Embrace", () => {
    const other = entry(
      [...aura(BRONZE, 10, 16, ALLY), ...aura(TIME_SKIP, 12, 14)],
      VERDANT_EMBRACE,
    );
    const { tau } = warpClock(other.rateWindows ?? []);
    expect(tau(14) - tau(12)).toBeCloseTo(2 * (11 + BRONZE_RATE - 1), 8);
  });

  it("counts the overlap once when Bronze is logged by two sources", () => {
    const hover = entry([
      ...aura(BRONZE, 10, 16, ALLY),
      ...aura(BRONZE, 11, 15),
      ...aura(TIME_SKIP, 12, 14),
    ]);
    const { tau } = warpClock(hover.rateWindows ?? []);
    expect(tau(14) - tau(12)).toBeCloseTo(
      2 * (11 * BRONZE_RATE + BRONZE_RATE - 1),
      8,
    );
  });

  it("keeps Time Spiral free and Slipstream a one-charge return", () => {
    const hover = entry(
      [
        ...aura(BRONZE, 4, 16, ALLY),
        ...aura(TIME_SKIP, 7, 9),
        ...aura("375234", 7.5, 8.005, ALLY),
      ],
      HOVER,
      [cast(HOVER, 5), cast(HOVER, 6), cast(HOVER, 8), cast("403631", 9)],
      [
        { id1: 93352, id2: 115667, count: 1 }, // Aerial Mastery
        { id1: 94943, id2: 120123, count: 1 }, // Slipstream
      ],
    );
    expect(hover.charges).toBe(2);
    expect(hover.casts.map((row) => row.freeRecast ?? false)).toEqual([
      false, false, true,
    ]);
    expect(hover.chargeEffects?.reductions).toEqual([
      { atSeconds: 9, seconds: Infinity, oneCharge: true },
    ]);
    expect(cdChargesReadyAt(hover, 8.4)).toBe(0);
    expect(cdChargesReadyAt(hover, 9)).toBe(1);
  });
});

describe("Hover recovery under Flow State and Blessing of the Bronze (GH #254)", () => {
  it("applies the pair without Time Skip and keeps the possible and certain bounds on that clock", () => {
    const hover = entry([
      ...aura(BRONZE, 10, 30, ALLY),
      ...aura(FLOW_STATE, 12, 28),
    ]);
    const { tau, inverse } = warpClock(hover.rateWindows ?? []);
    expect(tau(28) - tau(12)).toBeCloseTo(16 * 1.1 * BRONZE_RATE, 8);
    const earliestCooldownSeconds = hover.cooldownSeconds - 1;
    const earliest = inverse(tau(5) + earliestCooldownSeconds);
    const latest = inverse(tau(5) + hover.cooldownSeconds);
    const query = (earliest + latest) / 2 - CD_INSTANT_SLACK_S;
    const bounded = { ...hover, earliestCooldownSeconds };
    expect(cdAvailableAt(bounded, query)).toBe(false);
    expect(cdMaybeAvailableAt(bounded, query)).toBe(true);
  });

  it("adds both confirmed pair terms when Temporal Burst is also active", () => {
    const hover = entry([
      ...aura(BRONZE, 10, 16, ALLY),
      ...aura(TIME_SKIP, 12, 14),
      ...aura(FLOW_STATE, 12, 14),
      ...aura(TEMPORAL_BURST, 12, 14),
    ]);
    const { tau } = warpClock(hover.rateWindows ?? []);
    // Temporal Burst opens with 30 stacks, contributing 0.15 to the rate.
    expect(tau(14) - tau(12)).toBeCloseTo(
      2 * (11 * BRONZE_RATE + 0.1 * BRONZE_RATE + 0.15),
      8,
    );
  });
});
