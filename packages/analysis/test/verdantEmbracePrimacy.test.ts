import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  cdChargesReadyAt,
  unitCooldownEntry,
  warpClock,
} from "../src/utils/cooldowns";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const VERDANT = "360995";
const PRIMACY = "431654";
const TEMPORAL_BURST = "431698";
const PLAYER = "player-1";
const START = Date.UTC(2026, 7, 15);
const time = (seconds: number) => START + seconds * 1000;

beforeAll(ensureAnalysisData);

function aura(
  event: LogEvent,
  seconds: number,
  amount?: number,
  id = PRIMACY,
  holder = PLAYER,
) {
  return {
    ...makeAuraEvent(event, id, time(seconds), PLAYER, holder, "BUFF"),
    amount,
  };
}

function cast(seconds: number, id = VERDANT) {
  return makeSpellCastEvent(id, time(seconds), PLAYER, PLAYER, PLAYER);
}

function ledger(
  auraEvents: ReturnType<typeof aura>[],
  {
    casts = [cast(1)],
    rating = 0,
    twoCharges = false,
    spell = VERDANT,
  } = {},
) {
  const statValues = Array<number>(22).fill(0);
  statValues[15] = rating;
  const unit = makeUnit(PLAYER, {
    class: CombatUnitClass.Evoker,
    spec: CombatUnitSpec.Evoker_Preservation,
    info: {
      statValues,
      talents: twoCharges ? [{ id1: 93243, id2: 133503, count: 1 }] : [],
      pvpTalents: [],
    },
    spellCastEvents: casts,
    auraEvents,
  });
  return unitCooldownEntry(unit, {
    startTime: START,
    endTime: time(60),
    units: { [PLAYER]: unit },
  } as unknown as AtomicArenaCombat, spell)!;
}

describe("Verdant Embrace recovery under Primacy (GH #219)", () => {
  it("credits the holder's dose once across a same-ms refresh and stops at removal", () => {
    const dose = aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 4, 3);
    const refresh = aura(LogEvent.SPELL_AURA_REFRESH, 4);
    const entry = ledger([
      aura(LogEvent.SPELL_AURA_APPLIED, 2),
      refresh,
      dose,
      { ...dose },
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, 7, 2),
      aura(LogEvent.SPELL_AURA_REMOVED, 8),
    ], { rating: 1100 });
    const { tau } = warpClock(entry.rateWindows ?? []);
    expect(entry.cooldownSeconds).toBeCloseTo(14.4, 8);
    expect(tau(4) - tau(2)).toBeCloseTo(2.048, 8);
    expect(tau(7) - tau(4)).toBeCloseTo(3.216, 8);
    expect(tau(8) - tau(7)).toBeCloseTo(1.048, 8);
    expect(tau(10) - tau(8)).toBeCloseTo(2, 8);
  });

  it("adds only the observed Primacy increment on top of Temporal Burst", () => {
    const events = [
      aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 3, 3),
      aura(LogEvent.SPELL_AURA_APPLIED, 4, undefined, TEMPORAL_BURST),
      aura(LogEvent.SPELL_AURA_REMOVED, 6, undefined, TEMPORAL_BURST),
      aura(LogEvent.SPELL_AURA_REMOVED, 7),
    ];
    const verdant = warpClock(ledger(events).rateWindows ?? []).tau;
    const hover = warpClock(ledger(events, { spell: "358267", casts: [cast(1, "358267")] }).rateWindows ?? []).tau;
    expect(verdant(6) - verdant(4)).toBeCloseTo(2.48, 8);
    expect(hover(6) - hover(4)).toBeCloseTo(2.30, 8);
  });

  it("does not infer stacks from a cast, a refresh-only opening, or another holder", () => {
    const entry = ledger([
      aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 2, 3, PRIMACY, "ally"),
      aura(LogEvent.SPELL_AURA_REFRESH, 3),
      aura(LogEvent.SPELL_AURA_REMOVED, 8),
      aura(LogEvent.SPELL_AURA_APPLIED, 20), // open at the end of the recording
    ]);
    expect(warpClock(entry.rateWindows ?? []).tau(55)).toBe(55);
  });

  it("recharges two spent charges in series and leaves the Stasis landing free", () => {
    const entry = ledger([
      aura(LogEvent.SPELL_AURA_APPLIED, 0.999, undefined, "370537"),
      aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 1, 3),
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, 1.4, 2, "370537"),
      aura(LogEvent.SPELL_AURA_REMOVED, 4, undefined, "370537"),
      aura(LogEvent.SPELL_AURA_APPLIED, 4, undefined, "370562"),
      aura(LogEvent.SPELL_AURA_REMOVED, 12, undefined, "370562"),
      aura(LogEvent.SPELL_AURA_REMOVED, 20),
    ], {
      casts: [cast(0.999, "370537"), cast(1), cast(1.4, "361195"), cast(3), cast(12.39, "361195")],
      twoCharges: true,
    });
    expect(entry.charges).toBe(2);
    expect(entry.casts.map((row) => row.timeSeconds)).toEqual([1, 3]);
    // Exact returns are 17.514 s and 35.29 s. Availability includes 0.5 s slack.
    expect(cdChargesReadyAt(entry, 16.9)).toBe(0);
    expect(cdChargesReadyAt(entry, 17.1)).toBe(1);
    expect(cdChargesReadyAt(entry, 34.7)).toBe(1);
    expect(cdChargesReadyAt(entry, 34.9)).toBe(2);
  });
});
