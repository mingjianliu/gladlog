/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T554 (GH #268 G1, 9d8db00a r0 D1): the F151 run fold of
 * `[YOU] [CAST]` printed `(xN)` at its first second with no span and no gap
 * limit — `0:03 Holy Shock (x2)` for a second cast 10.7 s later. It now
 * prints the span with the spam fold's own formatter (`foldCountPart`) and
 * breaks on the spam fold's gap.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { foldCountPart } from "../src/context/timelineSections/healerCastGapFiller";
import { ensureAnalysisData } from "../src/data/ensure";
import { makeUnit } from "./ported/testHelpers";

const START = 1_000_000;
const ms = (s: number) => START + s * 1000;
const RIPTIDE = "61295";

const cast = (atS: number): any => ({
  spellId: RIPTIDE,
  spellName: "Riptide",
  destUnitId: "Alice",
  destUnitName: "Alice",
  timestamp: ms(atS),
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: ms(atS),
    parameters: [],
  },
});

function render(castTimes: number[]): string[] {
  const owner = makeUnit("PlayerYou", {
    spec: CombatUnitSpec.Shaman_Restoration,
    spellCastEvents: castTimes.map(cast),
  });
  const alice = makeUnit("Alice", { spec: CombatUnitSpec.Hunter_BeastMastery });
  const empty = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  } as any;
  return buildMatchTimeline({
    owner,
    ownerSpec: "Restoration Shaman",
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] } as any,
    ccTrinketSummaries: [],
    dispelSummary: empty,
    enemyDispelSummary: empty,
    enemyCCSummaries: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends: [owner, alice],
    enemies: [],
    allUnits: [owner, alice],
    matchStartMs: START,
    matchEndMs: ms(200),
    isHealer: true,
    playerIdMap: new Map([
      ["PlayerYou", 1],
      ["Alice", 2],
    ]),
    enemyIdMap: new Map(),
    outgoingCCChains: [],
    criticalWindowSeconds: new Set<number>(),
  } as any)
    .split("\n")
    .filter((l) => /^\d+:\d\d {2}\[YOU\] \[CAST\]/.test(l));
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T554 — the [CAST] run fold states its span and breaks on a long gap", () => {
  it("two casts 10.7 s apart: `(x2 over 11s)`", () => {
    const lines = render([3.2, 13.9]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^0:03 {2}\[YOU\] \[CAST\] {3}Riptide \(x2 over 11s\)/,
    );
  });

  it("two casts 0.6 s apart: the span rounds to `over 1s` (within 0.5 s they are one, B21)", () => {
    const lines = render([3.1, 3.7]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Riptide \(x2 over 1s\)/);
  });

  it("a gap past the spam fold's 30 s starts a new line", () => {
    const lines = render([3, 10, 50]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^0:03 .*Riptide \(x2 over 7s\)/);
    expect(lines[1]).toMatch(/^0:50 .*Riptide(?! \(x)/);
  });

  it("one formatter for both folds", () => {
    expect(foldCountPart(1, 3, 3)).toBe("");
    expect(foldCountPart(2, 3.2, 3.6)).toBe(" (x2)");
    expect(foldCountPart(14, 2, 58)).toBe(" (x14 over 56s)");
  });
});
