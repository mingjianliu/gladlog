import {
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  ICombatUnit,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  buildMatchTimeline,
  DR_CLASH_LEGEND,
} from "../src/context/matchTimeline";
import { DR_CLASH_CAP } from "../src/context/timelineSections/contextFacts";
import { IOutgoingCCChain } from "../src/utils/drAnalysis";

const T0 = 1_000_000;

function makeUnit(overrides: Partial<ICombatUnit> = {}): ICombatUnit {
  return {
    id: "Player-1",
    name: "OwnerPlayer",
    type: CombatUnitType.Player,
    spec: CombatUnitSpec.Rogue_Subtlety,
    reaction: CombatUnitReaction.Friendly,
    spellCastEvents: [],
    auraEvents: [],
    damageIn: [],
    damageOut: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    absorbsOut: [],
    missesIn: [],
    missesOut: [],
    advancedActions: [],
    ...overrides,
  } as ICombatUnit;
}

const emptyDispel = {
  allyCleanse: [],
  ourPurges: [],
  hostilePurges: [],
  missedCleanseWindows: [],
  missedPurgeWindows: [],
};

describe("buildMatchTimeline — [DR CLASH] context lines (GH #67 S3)", () => {
  it("emits [DR CLASH] and legend when a teammate lands diminished CC after the owner's CC", () => {
    const owner = makeUnit({ id: "P1", name: "OwnerPlayer" });
    const teammate = makeUnit({
      id: "P2",
      name: "HunterTeammate",
      spec: CombatUnitSpec.Hunter_Survival,
    });
    const enemy = makeUnit({
      id: "E1",
      name: "EnemyHealer",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Shaman_Restoration,
    });

    const outgoingCCChains: IOutgoingCCChain[] = [
      {
        targetName: "EnemyHealer",
        targetSpec: "Restoration Shaman",
        applications: [
          {
            atSeconds: 10,
            durationSeconds: 4,
            spellId: "1776",
            spellName: "Gouge",
            casterName: "OwnerPlayer",
            casterSpec: "Subtlety Rogue",
            drInfo: {
              category: "Incapacitate",
              level: "Full",
              sequenceIndex: 0,
            },
          },
          {
            atSeconds: 20,
            durationSeconds: 3,
            spellId: "3355",
            spellName: "Freezing Trap",
            casterName: "HunterTeammate",
            casterSpec: "Survival Hunter",
            drInfo: {
              category: "Incapacitate",
              level: "50%",
              sequenceIndex: 1,
            },
          },
        ],
      },
    ];

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner, teammate],
      enemies: [enemy],
      allUnits: [owner, teammate, enemy],
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains,
    });

    expect(timeline).toContain("[DR CLASH]");
    expect(timeline).toContain(
      "HunterTeammate's Freezing Trap on EnemyHealer landed at 50% DR (Incapacitate) — your Gouge 10s earlier put them on DR",
    );
    // Legend included conditionally
    expect(timeline).toContain(DR_CLASH_LEGEND[0]);

    // FT board item: with the rosters' id maps the ENEMY target reads its
    // roster label too (it printed the bare character name)
    const labelled = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner, teammate],
      enemies: [enemy],
      allUnits: [owner, teammate, enemy],
      playerIdMap: new Map([
        [owner.name, 1],
        [teammate.name, 2],
      ]),
      enemyIdMap: new Map([[enemy.name, 4]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains,
    });
    const clash = labelled.split("\n").find((l) => l.includes("[DR CLASH]   "));
    expect(clash).toMatch(/Freezing Trap on 4\S* landed at 50% DR/);
    expect(clash).not.toContain("on EnemyHealer");
  });

  it("omits [DR CLASH] and legend when no teammate DR clash occurred", () => {
    const owner = makeUnit({ id: "P1", name: "OwnerPlayer" });
    const teammate = makeUnit({ id: "P2", name: "HunterTeammate" });
    const enemy = makeUnit({
      id: "E1",
      name: "EnemyHealer",
      reaction: CombatUnitReaction.Hostile,
    });

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner, teammate],
      enemies: [enemy],
      allUnits: [owner, teammate, enemy],
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    expect(timeline).not.toContain("[DR CLASH]");
    expect(timeline).not.toContain(DR_CLASH_LEGEND[0]);
  });
});

describe("[DR CLASH] cap keeps the owner's clashes first (triage cc-dr F-DC1)", () => {
  it("an owner clash later than a cap's worth of teammate clashes still renders (R216: 6)", () => {
    const owner = makeUnit({ id: "P1", name: "OwnerPlayer" });
    const mate = makeUnit({ id: "P2", name: "MateA" });
    const mate2 = makeUnit({ id: "P3", name: "MateB" });
    const app = (atSeconds: number, casterName: string, level: string) => ({
      atSeconds,
      durationSeconds: 3,
      spellId: "1776",
      spellName: "Gouge",
      casterName,
      casterSpec: "Subtlety Rogue",
      drInfo: { category: "Incapacitate", level, sequenceIndex: 0 },
    });
    const chain = (target: string, t: number, second: string) => ({
      targetName: target,
      targetSpec: "Restoration Shaman",
      applications: [app(t, "MateA", "Full"), app(t + 4, second, "50%")],
    });
    expect(DR_CLASH_CAP).toBe(6);
    // a cap's worth of teammate clashes, one more, then the owner's own
    const names = Array.from({ length: DR_CLASH_CAP + 2 }, (_, i) => `E${i + 1}`);
    const enemies = names.map((n) =>
      makeUnit({ id: n, name: n, reaction: CombatUnitReaction.Hostile }),
    );
    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner, mate, mate2],
      enemies,
      allUnits: [owner, mate, mate2, ...enemies],
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: names.map((n, i) =>
        chain(n, 5 + i * 6, i === names.length - 1 ? "OwnerPlayer" : "MateB"),
      ) as IOutgoingCCChain[],
    });
    const clashLines = timeline
      .split("\n")
      .filter((l) => l.includes("[DR CLASH]   "));
    expect(clashLines).toHaveLength(DR_CLASH_CAP);
    expect(clashLines.some((l) => l.includes("your Gouge on"))).toBe(true);
    // rendered in time order
    const times = clashLines.map((l) => l.trim().slice(0, 4));
    expect([...times].sort()).toEqual(times);
  });
});

describe("[DR CLASH] gap under the line's tenth-second grid", () => {
  const clashLine = (priorAt: number, at: number): string => {
    const owner = makeUnit({ id: "P1", name: "OwnerPlayer" });
    const mate = makeUnit({ id: "P2", name: "MateA" });
    const enemy = makeUnit({
      id: "E1",
      name: "E1",
      reaction: CombatUnitReaction.Hostile,
    });
    const app = (atSeconds: number, casterName: string, level: string) => ({
      atSeconds,
      durationSeconds: 3,
      spellId: "1776",
      spellName: "Gouge",
      casterName,
      casterSpec: "Subtlety Rogue",
      drInfo: { category: "Incapacitate", level, sequenceIndex: 0 },
    });
    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner, mate],
      enemies: [enemy],
      allUnits: [owner, mate, enemy],
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [
        {
          targetName: "E1",
          targetSpec: "Restoration Shaman",
          applications: [
            app(priorAt, "MateA", "Full"),
            app(at, "OwnerPlayer", "50%"),
          ],
        },
      ] as IOutgoingCCChain[],
    });
    const line = timeline.split("\n").find((l) => l.includes("[DR CLASH]   "));
    expect(line).toBeDefined();
    return line!;
  };

  it("two landings within 50 ms read `<0.1s earlier`, not `0s earlier`", () => {
    // 20 ms apart, and on the same millisecond
    for (const prior of [19.98, 20]) {
      const line = clashLine(prior, 20);
      expect(line).toContain("MateA's Gouge <0.1s earlier put them on DR");
      expect(line).not.toMatch(/ 0s earlier/);
    }
  });

  it("from a tenth of a second up the gap prints as before", () => {
    expect(clashLine(19.9, 20)).toContain("Gouge 0.1s earlier put them");
    expect(clashLine(19.7, 20)).toContain("Gouge 0.3s earlier put them");
    expect(clashLine(18.5, 20)).toContain("Gouge 1.5s earlier put them");
    expect(clashLine(16, 20)).toContain("Gouge 4s earlier put them");
  });
});
