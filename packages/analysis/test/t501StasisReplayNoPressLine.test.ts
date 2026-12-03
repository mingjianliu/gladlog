/* eslint-disable @typescript-eslint/no-explicit-any */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import { isStasisReplayCast } from "../src/utils/combatStates";
import { makeUnit } from "./ported/testHelpers";

/**
 * Pipeline T501 (GH #257 class 8; bae6815f r0 0:57): the row Stasis writes
 * when it replays a stored spell printed as an owner cast line — a second
 * `[YOU] [CD] Cauterizing Flame` 38.6 s into its 60 s cooldown, under the
 * `[STASIS RELEASE]` line that names the copy. The owner cast lines read the
 * release line's own predicate (`isStasisReplayCast`).
 */

const START = 1_000_000;
const ms = (s: number) => START + Math.round(s * 1000);
const STORING = "370537";
const READY = "370562";
const CAUTERIZING_FLAME = "374251";
const REVERSION = "366155";
const ECHO = "364343";

function cast(spellId: string, spellName: string, atS: number): any {
  return {
    spellId,
    spellName,
    srcUnitId: "PlayerYou",
    srcUnitName: "PlayerYou",
    destUnitId: "Alice",
    destUnitName: "Alice",
    timestamp: ms(atS),
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(atS),
      parameters: [],
    },
  };
}
function aura(spellId: string, atS: number, event: LogEvent): any {
  return {
    spellId,
    spellName: "Stasis",
    srcUnitId: "PlayerYou",
    srcUnitName: "PlayerYou",
    destUnitId: "PlayerYou",
    destUnitName: "PlayerYou",
    timestamp: ms(atS),
    logLine: { event, timestamp: ms(atS), parameters: [] },
    auraType: "BUFF",
  };
}

function build(): { owner: any; text: string } {
  const owner = makeUnit("PlayerYou", {
    spec: CombatUnitSpec.Evoker_Preservation,
    auraEvents: [
      aura(STORING, 16, LogEvent.SPELL_AURA_APPLIED),
      aura(STORING, 18.8, LogEvent.SPELL_AURA_REMOVED_DOSE),
      aura(STORING, 20.3, LogEvent.SPELL_AURA_REMOVED_DOSE),
      aura(STORING, 21.8, LogEvent.SPELL_AURA_REMOVED),
      aura(READY, 21.8, LogEvent.SPELL_AURA_APPLIED),
      aura(READY, 57.358, LogEvent.SPELL_AURA_REMOVED),
    ],
    spellCastEvents: [
      cast(STORING, "Stasis", 16),
      cast(CAUTERIZING_FLAME, "Cauterizing Flame", 18.8),
      cast(REVERSION, "Reversion", 20.3),
      cast(ECHO, "Echo", 21.8),
      // the release's copies
      cast(CAUTERIZING_FLAME, "Cauterizing Flame", 57.39),
      cast(REVERSION, "Reversion", 57.746),
      cast(ECHO, "Echo", 58.106),
    ],
  });
  const alice = makeUnit("Alice", { spec: CombatUnitSpec.Hunter_BeastMastery });
  const empty = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  } as any;
  const text = buildMatchTimeline({
    owner,
    ownerSpec: "Preservation Evoker",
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
    matchEndMs: ms(120),
    isHealer: true,
    playerIdMap: new Map([
      ["PlayerYou", 1],
      ["Alice", 2],
    ]),
    enemyIdMap: new Map(),
    outgoingCCChains: [],
    criticalWindowSeconds: new Set<number>(),
  });
  return { owner, text };
}

describe("T501: a Stasis replay row is no owner cast line", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("the stored casts print, their replays at the release do not", () => {
    const { owner, text } = build();
    // the fixture is the shape the predicate reads as stored + replayed
    expect(isStasisReplayCast(owner, CAUTERIZING_FLAME, ms(18.8))).toBe(false);
    expect(isStasisReplayCast(owner, CAUTERIZING_FLAME, ms(57.39))).toBe(true);
    expect(isStasisReplayCast(owner, REVERSION, ms(57.746))).toBe(true);
    expect(isStasisReplayCast(owner, ECHO, ms(58.106))).toBe(true);

    const you = text
      .split("\n")
      .filter((l) => /\[YOU\] \[(CD|CAST|CC)\]/.test(l))
      .map((l) => l.replace(/\s+/g, " ").trim());
    const of = (name: string) => you.filter((l) => l.includes(name));
    expect(of("Cauterizing Flame")).toHaveLength(1);
    expect(of("Cauterizing Flame")[0]).toMatch(/^0:18 \[YOU\] \[CD\]/);
    expect(of("Reversion")).toHaveLength(1);
    expect(of("Reversion")[0]).toMatch(/^0:20 \[YOU\] \[CAST\]/);
    expect(of("Echo")).toHaveLength(1);
    expect(of("Echo")[0]).toMatch(/^0:21 \[YOU\] \[CAST\]/);
  });
});
