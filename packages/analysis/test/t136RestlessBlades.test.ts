/**
 * T136 — three talents that change what a finisher gives back through
 * Restless Blades: Supercharger (+ Forced Induction), Coup de Grace and
 * Dragon-Bone Dice.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  EVENT_COOLDOWN_REDUCTIONS,
  eventReducedCooldownSeconds,
  eventTriggersFor,
  powerSpendTriggers,
} from "../src/data/talentScriptedCooldowns";

const T0 = 1_000_000;
const rb = EVENT_COOLDOWN_REDUCTIONS["79096"]!.triggerPowerSpend!;
const cast = (spellId: string, atS: number, comboPoints?: number) => ({
  spellId,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: T0 + Math.round(atS * 1000),
  },
  powerCosts: comboPoints === undefined ? [] : [{ type: 4, cost: comboPoints }],
});
const aura = (spellId: string, event: LogEvent, atS: number) => ({
  spellId,
  srcUnitId: "r",
  destUnitId: "r",
  logLine: { event, timestamp: T0 + Math.round(atS * 1000) },
});
const AR = "13750";
const DISPATCH = "2098";
const BTE = "315341";
const KIDNEY = "408";
const COUP = "441776";
const holds =
  (...ids: string[]) =>
  (t: string) =>
    ids.includes(t);
const seconds = (
  u: unknown,
  h: (t: string) => boolean,
  rankOf?: (t: string) => number,
) =>
  powerSpendTriggers(u as never, rb, "260", h, rankOf).map(
    (g) => Math.round(g.seconds * 100) / 100,
  );

describe("Supercharger — the first damaging finisher after Adrenaline Rush counts 2 points more", () => {
  const u = {
    id: "r",
    spellCastEvents: [
      cast(DISPATCH, 5, 7),
      cast(AR, 10),
      cast(KIDNEY, 11, 5),
      cast(DISPATCH, 12, 7),
      cast(BTE, 13, 7),
    ],
    auraEvents: [],
  };
  it("a holder: the Dispatch after the press, not the Kidney Shot before it nor the next finisher", () => {
    expect(seconds(u, holds("470347"))).toEqual([5.6, 4, 7.2, 5.6]);
  });
  it("with Forced Induction: 3 more", () => {
    expect(seconds(u, holds("470347", "470668"))).toEqual([5.6, 4, 8, 5.6]);
  });
  it("Forced Induction alone, or no talent known: the stated points", () => {
    expect(seconds(u, holds("470668"))).toEqual([5.6, 4, 5.6, 5.6]);
    expect(seconds(u, () => false)).toEqual([5.6, 4, 5.6, 5.6]);
  });
});

describe("Supercharger — the point in hand (codex 85-tk-CD-T136-1 #2 #3)", () => {
  it("a finisher whose cost the log does not state still takes the point", () => {
    const u = {
      id: "r",
      spellCastEvents: [
        cast(AR, 10),
        cast(DISPATCH, 11), // no cost stated
        cast(DISPATCH, 13, 7),
      ],
      auraEvents: [],
    };
    expect(seconds(u, holds("470347", "470668"))).toEqual([5.6]);
  });
  it("a second Adrenaline Rush with the point unused adds another", () => {
    const u = {
      id: "r",
      spellCastEvents: [
        cast(AR, 10),
        cast(AR, 12),
        cast(DISPATCH, 13, 7),
        cast(DISPATCH, 14, 7),
        cast(DISPATCH, 15, 7),
      ],
      auraEvents: [],
    };
    expect(seconds(u, holds("470347", "470668"))).toEqual([8, 8, 5.6]);
  });
  // This replaces the assertion that a second finisher gets its stated
  // points only. It rested on server refusals (6bf9a4d0 r3, 0-based) read at
  // 1.0 s a point; at R119's 0.8 s the same refusals allow the second point.
  // Numbers at `powerSpendTriggers`.
  const two = {
    id: "r",
    spellCastEvents: [
      cast(AR, 10),
      cast(BTE, 11, 7),
      cast(BTE, 12, 6),
      cast(DISPATCH, 13, 7),
    ],
    auraEvents: [],
  };
  const both = holds("470347", "470668");
  it("rank 2: one point per rank, so the second finisher counts 3 more too, the third does not", () => {
    expect(seconds(two, both, (t) => (t === "470347" ? 2 : 1))).toEqual([
      8, 7.2, 5.6,
    ]);
  });
  it("rank 1, or a rank that cannot be read: one point", () => {
    expect(seconds(two, both, () => 1)).toEqual([8, 4.8, 5.6]);
    expect(seconds(two, both, () => 0)).toEqual([8, 4.8, 5.6]);
    expect(seconds(two, both)).toEqual([8, 4.8, 5.6]);
  });
  it("the ledger's own path hands the rank down (`eventTriggersFor`)", () => {
    const got = eventTriggersFor(
      { ...two, spec: "260" } as never,
      [EVENT_COOLDOWN_REDUCTIONS["79096"]!],
      both,
      (t) => (t === "470347" ? 2 : 1),
    ).map((g) => Math.round(g.seconds * 100) / 100);
    expect(got).toEqual([8, 7.2, 5.6]);
  });
});

describe("Coup de Grace — counts 5 points more than its row states", () => {
  it("441776 stating 7 counts 12 points: 9.6 s at 0.8 s a point (R119)", () => {
    const u = {
      id: "r",
      spellCastEvents: [cast(DISPATCH, 5, 7), cast(COUP, 9, 7)],
      auraEvents: [],
    };
    expect(seconds(u, () => false)).toEqual([5.6, 9.6]);
  });
});

describe("Dragon-Bone Dice — the Roll the Bones bonus is 10 points greater", () => {
  const u = {
    id: "r",
    spellCastEvents: [cast(DISPATCH, 5, 7), cast(DISPATCH, 20, 7)],
    auraEvents: [
      aura("1214935", LogEvent.SPELL_AURA_APPLIED, 1),
      aura("1214935", LogEvent.SPELL_AURA_REMOVED, 10),
    ],
  };
  it("30 % without it, 40 % with it, only while the outcome is up", () => {
    expect(seconds(u, () => false)).toEqual([7.28, 5.6]);
    expect(seconds(u, holds("1259481"))).toEqual([7.84, 5.6]);
  });
});

describe("the audited pair (round 14 D24)", () => {
  it("Sprint pressed 98.39 s: 33 points at 40 % — back at 121.4 s at 0.8 s a point (R119); it was pressed again at 115.35 s", () => {
    // the ruled rate leaves this real press 6.1 s early by the model (at
    // 1.0 s a point it was back at 112.2 s): the under-credit side R119
    // accepts, counted by scan5/t136 `restlessBladesPressBeforeBack`
    // Adrenaline Rush 99.94 s, then Dispatch 7, Kidney Shot 5, Between the
    // Eyes 7 / 6 / 5, all under Triple Threat; the holder has all three
    const u = {
      id: "r",
      spellCastEvents: [
        cast(AR, 99.94),
        cast(DISPATCH, 100.72, 7),
        cast(KIDNEY, 102.42, 5),
        cast(BTE, 104.23, 7),
        cast(BTE, 105.02, 6),
        cast(BTE, 105.82, 5),
      ],
      auraEvents: [aura("1214935", LogEvent.SPELL_AURA_APPLIED, 90)],
    };
    const h = holds("470347", "470668", "1259481");
    const triggers = powerSpendTriggers(u as never, rb, "260", h).map((g) => ({
      atSeconds: (g.atMs - T0) / 1000,
      seconds: g.seconds,
    }));
    expect(eventReducedCooldownSeconds(98.39, 60, triggers)).toBeCloseTo(
      60 - 33 * 1.4 * 0.8,
      6,
    );
    // without the three talents: 60 − 30 × 1.3 × 0.8 = 28.8 s
    const bare = powerSpendTriggers(u as never, rb, "260", () => false).map(
      (g) => ({ atSeconds: (g.atMs - T0) / 1000, seconds: g.seconds }),
    );
    expect(eventReducedCooldownSeconds(98.39, 60, bare)).toBeCloseTo(28.8, 6);
  });
});
