/**
 * Pipeline T381 (GH #227): Mastery: Sniper Training lengthens a Marksmanship
 * Hunter's Counter Shot by a share of mastery the log does not give, so its
 * 40 yd table range is only a floor (`spellRangeIsFloor`). The out-range
 * verdict's "yes" is a permission built on "the kicker stood outside its
 * kick range": against a floor that is unknown, and the verdict closes —
 * for the source's kick (`kickRangeFloor`) and for another ready kicker who
 * stood past such a floor (`otherKickRangeFloor`). Every closing reason
 * before it holds against a floor, so only the opening verdict moves.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";

import { kickEatenEvents } from "../src/analysis/candidateFindings";
import { ensureAnalysisData } from "../src/data/ensure";

beforeAll(async () => {
  await ensureAnalysisData();
});

const kick = (extra: Record<string, unknown> = {}) => ({
  atSeconds: 50,
  lockoutDurationSeconds: 3,
  kickSpellName: "Counter Shot",
  interruptedSpellName: "Penance",
  sourceName: "Hunter",
  postKick: "idle" as const,
  firstActionDelayS: null,
  switchSpellName: null,
  switchDelayS: null,
  switchWasHardCast: null,
  nearestKickerDistYd: 47,
  kickersInRange: 0,
  kickDepthPct: null,
  ccInWindowS: null,
  // 47 yd away at cast start: past 40 + the 2 yd hitbox slack, and the 7 yd
  // past the kick range is more than a 0.5 s cast lets it walk (3.5 yd)
  sourceDistYd: 47,
  castWindowS: 0.5,
  ...extra,
});
const owner = { id: "o", name: "Owner" };
const verdict = (k: any, floor: boolean) =>
  kickEatenEvents([k] as any[], owner, undefined, () => ({
    yourReachYd: 46,
    yourCastRangeYd: 46,
    kickRangeYd: 40,
    ...(floor ? { kickRangeFloor: true as const } : {}),
  }))[0]!.facts["outRangeable"];

describe("out-range verdict over a kick range that is only a floor (T381)", () => {
  it("opens on a table range, closes on a floor", () => {
    expect(verdict(kick(), false)).toMatch(/^yes /);
    expect(verdict(kick(), true)).toBe(
      "no (the kick reaches farther than its table range by a share of the kicker's mastery — not in the log)",
    );
  });

  it("a closing reason that holds against a floor keeps its text", () => {
    // inside 40 yd is inside any longer range too
    expect(verdict(kick({ sourceDistYd: 38 }), true)).toBe(
      "no (kicker already inside kick range at cast start)",
    );
  });

  it("another ready kicker past a floor-only range closes it as well", () => {
    expect(verdict(kick({ otherKickRangeFloor: 40 }), false)).toBe(
      "no (another ready kicker's 40 yd kick reaches farther by a share of its mastery — not in the log)",
    );
  });
});
