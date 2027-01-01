/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T674 (wsl2 lead decision B, 2026-12-16): the spam fold's
 * threshold (`SPAM_FOLD_THRESHOLD`, a noise heuristic) keeps counting the
 * copy rows the cast lines never print — only the Overgrowth bundle row is
 * left out of it. The fold's own xN counts presses only.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { deathSetupHealerCasts, dispellerPressedFact } from "../src/analysis/candidateFindings";
import { externalStretchDecisions } from "../src/analysis/externalStretch";
import { pressOpportunityDecisions } from "../src/analysis/pressOpportunities";
import { ReviewDecisions } from "../src/analysis/reviewDecisions";
import { buildMatchTimeline } from "../src/context/matchTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import { pressedHeals } from "../src/utils/cannotCastIntervals";
import { noPressForUnit } from "../src/utils/castPress";
import { extractRotations } from "../src/utils/crisisEvents";
import { computeHealerMetrics } from "../src/utils/healerMetrics";
import { makeReplayControl } from "../src/utils/replayControl";
import { buildRescueState } from "../src/utils/rescueState";
import { rootedCastsOnOthers } from "../src/utils/rootReachability";
import { roundEvidence } from "../src/utils/roundEvidence";
import { makeUnit } from "./ported/testHelpers";

const START = 1_000_000;
const ms = (s: number) => START + s * 1000;
const VE_PRESS = "360995"; // Verdant Embrace
const VE_COPY = "361195"; // its copy row (COPY_CAST_IDS)

// alternating targets: no F151 same-target run fold
const cast = (spellId: string, atS: number, dest: string): any => ({
  spellId,
  spellName: "Verdant Embrace",
  destUnitId: dest,
  destUnitName: dest,
  timestamp: ms(atS),
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: ms(atS),
    parameters: [],
  },
});

function render(rows: any[], druid?: any): string[] {
  const owner = druid ?? makeUnit("PlayerYou", {
    spec: CombatUnitSpec.Evoker_Preservation,
    spellCastEvents: rows,
  });
  const alice = makeUnit("Alice", { spec: CombatUnitSpec.Hunter_BeastMastery });
  const bob = makeUnit("Bob", { spec: CombatUnitSpec.Mage_Fire });
  const empty = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  } as any;
  return buildMatchTimeline({
    owner,
    ownerSpec: druid ? "Restoration Druid" : "Preservation Evoker",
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
    friends: [owner, alice, bob],
    enemies: [],
    allUnits: [owner, alice, bob],
    matchStartMs: START,
    matchEndMs: ms(200),
    isHealer: true,
    playerIdMap: new Map([
      ["PlayerYou", 1],
      ["Alice", 2],
      ["Bob", 3],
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

describe("T674 counts copies toward the threshold and presses toward the displayed count", () => {
  const presses = Array.from({ length: 8 }, (_, i) => 10 + i * 5);
  const to = (i: number) => (i % 2 === 0 ? "Alice" : "Bob");

  it("folds eight presses with eight copies into one x8 line", () => {
    const rows = presses.flatMap((t, i) => [
      cast(VE_PRESS, t, to(i)),
      cast(VE_COPY, t + 0.02, to(i)),
    ]);
    const lines = render(rows);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Verdant Embrace \(x8 over 35s\) → various/);
  });

  it("prints eight presses individually without copies", () => {
    const lines = render(presses.map((t, i) => cast(VE_PRESS, t, to(i))));
    expect(lines).toHaveLength(8);
    expect(lines.every((l) => !/\(x\d/.test(l))).toBe(true);
  });
});

function druid(count = 0, alternate = false) {
  const rows = [
    cast("155777", 28.172, "Alice"),
    cast("8936", 28.176, "Alice"),
    ...Array.from({ length: count }, (_, i) =>
      cast("155777", 37 + 5 * i, alternate && i % 2 ? "Bob" : "Alice"),
    ),
  ].map((r) => ({
    ...r,
    srcUnitId: "PlayerYou",
    spellName: r.spellId === "8936" ? "Regrowth" : "Rejuvenation (Germination)",
  }));
  return makeUnit("PlayerYou", {
    spec: CombatUnitSpec.Druid_Restoration,
    spellCastEvents: rows,
    auraEvents: [{
      spellId: "1301989",
      srcUnitId: "PlayerYou",
      destUnitId: "PlayerYou",
      logLine: { event: LogEvent.SPELL_AURA_REMOVED, timestamp: ms(28.173) },
    }],
    healOut: [{ spellId: "155777", destUnitId: "Alice", effectiveAmount: 1,
      logLine: { timestamp: ms(29), event: LogEvent.SPELL_HEAL } }],
  });
}

it("records just the spender between controls", () => {
  expect(deathSetupHealerCasts(druid())).toEqual([
    { atMs: ms(28.176), spellName: "Regrowth" },
  ]);
});

it("does not claim the bundle was a pressed heal", () => {
  expect(pressedHeals(druid(1)).get("155777")).toEqual([ms(37)]);
});

it("records just the spender for the dispeller", () => {
  expect(dispellerPressedFact(druid(), START, 28, 29)).toEqual({
    dispellerPressed: "Regrowth +0.1s",
  });
});

it("counts one effective cast with the smoothing denominator", () => {
  const unit = druid();
  const combat = { units: { PlayerYou: unit }, startTime: START, endTime: ms(100), startInfo: {} };
  expect(computeHealerMetrics(combat as never, unit.name).effectiveCastRatio).toBe(0.5);
});

it("excludes the bundle from both the fold threshold and the printed presses", () => {
  const lines = render([], druid(11, true)).filter((l) => l.includes("Rejuvenation"));
  expect(lines).toHaveLength(11);
  expect(lines.every((l) => !l.startsWith("0:28") && !l.includes("(x"))).toBe(true);
  expect(render([], druid(11)).filter((l) => l.includes("Rejuvenation"))).toEqual([
    expect.stringContaining("(x11 over 50s)"),
  ]);
});

it("does not borrow a later spender or buff removal in a live query", () => {
  const unit = druid();
  const rows = unit.spellCastEvents;
  expect(noPressForUnit(unit, rows, ms(28.175))(rows[0]!)).toBe(false);
  expect(noPressForUnit(unit, rows, ms(28.176))(rows[0]!)).toBe(true);
  unit.auraEvents[0]!.logLine.timestamp = ms(28.177);
  expect(noPressForUnit(unit, rows, ms(28.176))(rows[0]!)).toBe(false);
  expect(noPressForUnit(unit, rows)(rows[0]!)).toBe(true);
});

function bundleRound() {
  const owner = druid();
  owner.info = {} as any;
  const ally = makeUnit("Alice", { info: {} });
  const combat: any = {
    startTime: START, endTime: ms(40), playerId: owner.id,
    units: { PlayerYou: owner, Alice: ally },
  };
  const replay: any = {
    duration: 40,
    players: [owner, ally].map(u => ({ id: u.id, side: 0, healer: u === owner })),
  };
  return { owner, ally, combat, replay };
}

it("reports one cast on another player while rooted", () => {
  const { owner, ally } = bundleRound();
  expect(rootedCastsOnOthers(owner, [owner, ally], ms(28), ms(29)))
    .toEqual([{ spellName: "Regrowth", destId: ally.id, atMs: ms(28.176) }]);
});

it("keeps the spender alone in the crisis note and its evidence", () => {
  const { owner, ally, combat } = bundleRound();
  const review = new ReviewDecisions();
  review.responded.push({ unit: ally, time: 28, hp: 12, ready: [] });
  const event: any = { id: "death", t: 29, type: "death", facts: { unit: ally.name } };
  review.attach(combat, owner, [event], ms(40));
  expect(event.decisionEvidence.find((e: any) => e.kind === "crisis").nearby)
    .toEqual([{ spellId: "8936", atS: 28.176 }]);
  expect(event.decisionNotes.join(" ")).toContain("Regrowth at 28.176s");
  expect(event.decisionNotes.join(" ")).not.toContain("28.172s");
});

it("keeps deliberate second stages in nearby crisis actions", () => {
  const { owner, ally, combat } = bundleRound();
  owner.spec = CombatUnitSpec.Warrior_Arms;
  owner.spellCastEvents = [{ ...cast("1271980", 28.172, "Alice"), srcUnitId: owner.id }];
  const review = new ReviewDecisions();
  review.responded.push({ unit: ally, time: 28, hp: 12, ready: [] });
  const event: any = { id: "death", t: 29, type: "death", facts: { unit: ally.name } };
  review.attach(combat, owner, [event], ms(40));
  expect(event.decisionEvidence.find((e: any) => e.kind === "crisis").nearby)
    .toEqual([{ spellId: "1271980", atS: 28.172 }]);
});

it("does not put the bundle in the reference opener", () => {
  const { owner, combat } = bundleRound();
  expect(extractRotations(owner, combat).opener).toEqual(["Regrowth"]);
});

it("does not charge the 774 bundle against an external opportunity", () => {
  const { owner, ally, combat } = bundleRound();
  owner.spellCastEvents[0]!.spellId = "774";
  const notes = pressOpportunityDecisions(combat, owner,
    [{ type: "external-unused", id: "save", t: 30 } as any],
    [{ eventId: "save", spellId: "102342", spellName: "Ironbark",
      deathT: 30, fromS: 27, toS: 30,
      wide: { ownerId: owner.id, victimId: ally.id, fromS: 26, covers: [], reachYd: 40, reachNotRead: [] },
    } as any]);
  const evidence = notes[0]!.evidence[0] as any;
  expect(evidence.presses.map((p: any) => p.atS)).toEqual([28.176]);
});

it("does not offer the bundle as an observed rescue in review", () => {
  const { owner, combat, replay } = bundleRound();
  const api = buildRescueState(combat, replay);
  const observed = (s: number) => api.spells(owner.id, s, "review")
    .filter(row => row.observedNow).map(row => row.id);
  expect(observed(28.172)).toEqual([]);
  expect(observed(28.176)).toEqual(["8936"]);
});

it("does not inspect the bundle as a cast when collecting round evidence", () => {
  const { combat, replay } = bundleRound();
  const api = { inspect: () => ({ status: "observed", castLines: [], cooldownEvidence: { before: null }, positionEvidence: {} }) } as any;
  const rows = roundEvidence(combat, replay, api);
  expect(rows.map(e => [e.id, e.kind])).toEqual([["155777", "uncertain"], ["8936", "cast"]]);
});

it("distinguishes the spender from a bundled heal in review and live locks", () => {
  const { owner, combat } = bundleRound();
  const foe = makeUnit("Foe", { reaction: 1 });
  combat.units.Foe = foe;
  owner.spellCastEvents[0]!.spellId = "774";
  owner.actionIn = [{ srcUnitId: foe.id, destUnitId: owner.id, spellId: "1766",
    extraSpellId: "8936", timestamp: ms(28),
    logLine: { timestamp: ms(28), event: LogEvent.SPELL_INTERRUPT } } as any];
  const read = makeReplayControl(combat, owner, [foe], []);
  expect(read(ms(28.174), "review").locks).toHaveLength(1);
  expect(read(ms(28.177), "review").locks).toHaveLength(0);
  expect(read(ms(28.177), "live").locks).toHaveLength(0);
  // A Tree of Life spender can be used through the lock.
  owner.spellCastEvents[1]!.spellId = "33891";
  const tree = makeReplayControl(combat, owner, [foe], []);
  expect(tree(ms(28.177), "live").locks).toHaveLength(1);
});

it("keeps bundled 774 out of the external stretch's GCD evidence", () => {
  const { owner, combat } = bundleRound();
  owner.spellCastEvents[0]!.spellId = "774";
  const [note] = externalStretchDecisions(combat, owner, [
    { id: "save", type: "external-unused", facts: { owner: owner.name } } as any,
  ], [{ eventId: "save", spellId: "204018", spellName: "Blessing of Spellwarding", fromS: 28, toS: 29, deathT: 29 }]);
  expect(note?.evidence?.[0]).toMatchObject({
    kind: "freeStretch", castsTotal: 1, casts: [{ spellId: "8936" }],
  });
});
