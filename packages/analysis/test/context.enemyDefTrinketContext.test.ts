import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import {
  ICCInstance,
  IPlayerCCTrinketSummary,
  TREMOR_TOTEM_CAST_SPELL_ID,
} from "../src/utils/ccTrinketAnalysis";

const T0 = 1_000_000;

function makeUnit(overrides: Partial<ICombatUnit> = {}): ICombatUnit {
  // a row in a unit's aura list is a row ON that unit — the interval
  // builder reads only those (pipeline T341: the offensive reader takes
  // its runs from it)
  const id = overrides.id ?? "P1";
  if (overrides.auraEvents)
    overrides = {
      ...overrides,
      auraEvents: overrides.auraEvents.map((a) => ({
        ...a,
        destUnitId: a.destUnitId ?? id,
      })),
    };
  return {
    id: "P1",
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

// HP on [ENEMY DEF] / [ENEMY TRINKET] is the HP at the press (`hpAtPress`,
// ruling A21): the last sample strictly BEFORE the press, so the fixtures put
// the reading 0.1 s ahead of the press it describes.
function hpTick(unitId: string, atSec: number, pct: number) {
  return {
    advancedActorId: unitId,
    logLine: {
      timestamp: T0 + atSec * 1000,
    },
    advancedActorCurrentHp: pct,
    advancedActorMaxHp: 100,
  } as any;
}

const emptyDispel = {
  allyCleanse: [],
  ourPurges: [],
  hostilePurges: [],
  missedCleanseWindows: [],
  missedPurgeWindows: [],
};

function makeCCInstance(overrides: Partial<ICCInstance> = {}): ICCInstance {
  return {
    atSeconds: 40,
    durationSeconds: 6,
    spellId: "408",
    spellName: "Kidney Shot",
    sourceName: "OwnerPlayer",
    sourceId: "P1",
    sourceSpec: "Subtlety Rogue",
    damageTakenDuring: 50_000,
    trinketState: "used",
    distanceYards: null,
    losBlocked: null,
    drInfo: null,
    ...overrides,
  } as ICCInstance;
}

function makeCCTrinketSummary(
  overrides: Partial<IPlayerCCTrinketSummary> = {},
): IPlayerCCTrinketSummary {
  return {
    playerName: "EnemyRogue",
    playerSpec: "Subtlety Rogue",
    trinketType: "GladiatorsMedallion",
    trinketCooldownSeconds: 120,
    trinketUseTimes: [],
    ccInstances: [],
    ccAvoidedInstances: [],
    missedTrinketWindows: [],
    totalEnduredCCSeconds: 0,
    ...overrides,
  } as IPlayerCCTrinketSummary;
}

describe("buildMatchTimeline — [ENEMY DEF] and [ENEMY TRINKET] context enrichment (GH #69 / C2)", () => {
  it("1. [ENEMY TRINKET] breaking hard CC with friendly offensive CD active and target HP", () => {
    // Owner with offensive CD active at 42s (Shadow Blades 121471 from 40s to 48s)
    const owner = makeUnit({
      id: "P1",
      name: "OwnerPlayer",
      spec: CombatUnitSpec.Rogue_Subtlety,
      auraEvents: [
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 40_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 40_000,
          },
        },
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 48_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 48_000,
          },
        },
      ] as any,
    });

    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Subtlety,
      advancedActions: [hpTick("E1", 41.9, 31)],
    });

    const enemyCCSummaries: IPlayerCCTrinketSummary[] = [
      makeCCTrinketSummary({
        playerName: "EnemyRogue",
        trinketUseTimes: [42],
        ccInstances: [makeCCInstance()],
      }),
    ];

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [enemyRogue],
      allUnits: [owner, enemyRogue],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries,
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    expect(timeline).toContain("[ENEMY TRINKET]");
    expect(timeline).toContain(
      "used PvP trinket out of Kidney Shot (by 1(SRogue))",
    );
    expect(timeline).toContain("[friendly offensive CD active]");
    expect(timeline).toContain("(target at 31% HP)");
    expect(timeline).toMatch(
      /0:42\s+\[ENEMY TRINKET\]\s+2\(SRogue\) used PvP trinket out of Kidney Shot \(by 1\(SRogue\)\) \[friendly offensive CD active\] \(target at 31% HP\)/,
    );
  });

  it("2. [ENEMY TRINKET] with no matching hard CC omits 'out of ...' and does NOT assert 'off-CC'", () => {
    const owner = makeUnit({
      id: "P1",
      name: "OwnerPlayer",
      auraEvents: [
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 40_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 40_000,
          },
        },
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 48_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 48_000,
          },
        },
      ] as any,
    });

    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Subtlety,
      advancedActions: [hpTick("E1", 41.9, 68)],
    });

    const enemyCCSummaries: IPlayerCCTrinketSummary[] = [
      makeCCTrinketSummary({
        playerName: "EnemyRogue",
        trinketUseTimes: [42],
        ccInstances: [], // No matching CC
      }),
    ];

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [enemyRogue],
      allUnits: [owner, enemyRogue],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries,
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    const trinketLine = timeline
      .split("\n")
      .find((l) => l.includes("[ENEMY TRINKET]   "))!;
    expect(trinketLine).toBeDefined();
    expect(trinketLine).toContain(
      "used PvP trinket [friendly offensive CD active] (target at 68% HP)",
    );
    expect(trinketLine).not.toContain("out of");
    expect(trinketLine).not.toContain("off-CC");
    expect(trinketLine).toMatch(
      /0:42\s+\[ENEMY TRINKET\]\s+2\(SRogue\) used PvP trinket \[friendly offensive CD active\] \(target at 68% HP\)/,
    );
  });

  it("2b. a break racial renders on every press — Escape Artist too, which locks nothing and names no CC; a class break only when it broke one", () => {
    const owner = makeUnit({ id: "P1", name: "OwnerPlayer" });
    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Subtlety,
      advancedActions: [hpTick("E1", 42, 68)],
    });
    const enemyCCSummaries: IPlayerCCTrinketSummary[] = [
      makeCCTrinketSummary({
        playerName: "EnemyRogue",
        trinketUseTimes: [],
        ccInstances: [],
        breakAbilityUses: [
          {
            atSeconds: 42,
            spellId: "20589",
            name: "Escape Artist",
            sharesTrinketLock: false,
          },
          // a Blink that broke nothing is just a Blink
          {
            atSeconds: 50,
            spellId: "1953",
            name: "Blink",
            sharesTrinketLock: false,
          },
        ],
      }),
    ];
    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [enemyRogue],
      allUnits: [owner, enemyRogue],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries,
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });
    const lines = timeline
      .split("\n")
      .filter((l) => l.includes("[ENEMY TRINKET]   "));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /0:42\s+\[ENEMY TRINKET\]\s+2\(SRogue\) used Escape Artist/,
    );
    expect(lines[0]).not.toContain("out of");
  });

  it("3. Fractional-second snapping: samples HP and offensive CD at second 42, evaluates CC break at raw ms ±250ms", () => {
    // Friendly offensive CD active only at 42.0s (42000ms), ended at 42.2s (before raw 42.6s = 42600ms)
    const owner = makeUnit({
      id: "P1",
      name: "OwnerPlayer",
      auraEvents: [
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 41_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 41_000,
          },
        },
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 42_200,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 42_200,
          },
        },
      ] as any,
    });

    // HP at second 42 is 50%, HP at second 43 is 10%
    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Subtlety,
      advancedActions: [hpTick("E1", 42, 50), hpTick("E1", 43, 10)],
    });

    // CC ended at 42.58s (42580ms).
    // Raw trinket cast is at 42.6s (42600ms). 42600 - 42580 = 20ms <= 50ms
    // (TRINKET_BREAK_AFTER_REMOVAL_MS) -> matches CC break!
    const enemyCCSummaries: IPlayerCCTrinketSummary[] = [
      makeCCTrinketSummary({
        playerName: "EnemyRogue",
        trinketUseTimes: [42.6],
        ccInstances: [
          makeCCInstance({
            atSeconds: 38,
            durationSeconds: 4.58, // ends at 42.58s
            damageTakenDuring: 20_000,
          }),
        ],
      }),
    ];

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [enemyRogue],
      allUnits: [owner, enemyRogue],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries,
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    // Snapped to 0:42
    expect(timeline).toContain("0:42  [ENEMY TRINKET]");
    expect(timeline).toContain("out of Kidney Shot");
    expect(timeline).toContain("[friendly offensive CD active]");
    expect(timeline).toContain("(target at 50% HP)");
  });

  it("4. Overlapping CCs broken by trinket: selects the longest duration CC (B111)", () => {
    const owner = makeUnit({ id: "P1", name: "OwnerPlayer" });
    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Subtlety,
    });

    // Both Cheap Shot (4s) and Kidney Shot (6s) active at 42s
    const enemyCCSummaries: IPlayerCCTrinketSummary[] = [
      makeCCTrinketSummary({
        playerName: "EnemyRogue",
        trinketUseTimes: [42],
        ccInstances: [
          makeCCInstance({
            atSeconds: 40,
            durationSeconds: 4, // Cheap Shot 4s (ends 44s)
            spellId: "1833",
            spellName: "Cheap Shot",
            damageTakenDuring: 10_000,
          }),
          makeCCInstance({
            atSeconds: 40,
            durationSeconds: 6, // Kidney Shot 6s (ends 46s)
            spellId: "408",
            spellName: "Kidney Shot",
            damageTakenDuring: 10_000,
          }),
        ],
      }),
    ];

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [enemyRogue],
      allUnits: [owner, enemyRogue],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries,
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    expect(timeline).toContain("out of Kidney Shot");
    expect(timeline).not.toContain("out of Cheap Shot");
  });

  it("5. [ENEMY DEF] self/immune: formats immune and displays friendly burst and target HP", () => {
    const owner = makeUnit({
      id: "P1",
      name: "OwnerPlayer",
      auraEvents: [
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 40_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 40_000,
          },
        },
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 50_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 50_000,
          },
        },
      ] as any,
    });

    // Cloak of Shadows (spellId 31224, immune, 5.0s)
    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Subtlety,
      // the press behind the aura (F15 C5: a wall with no press of it logged
      // is a copy, `[no press logged]`)
      spellCastEvents: [
        {
          spellId: "31224",
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 45_000,
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T0 + 45_000,
          },
        },
      ] as any,
      auraEvents: [
        {
          spellId: "31224",
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 45_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 45_000,
          },
        },
        {
          spellId: "31224",
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 50_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 50_000,
          },
        },
      ] as any,
      advancedActions: [hpTick("E1", 44.9, 28)],
    });

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [enemyRogue],
      allUnits: [owner, enemyRogue],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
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

    expect(timeline).toContain("[ENEMY DEF]");
    expect(timeline).toContain(
      "Cloak of Shadows (brief magic immunity, then resists most harmful spells, 5.0s) [friendly offensive CD active] (at 28% HP)",
    );
    expect(timeline).toMatch(
      /0:45\s+\[ENEMY DEF\]\s+2\(SRogue\) \(Subtlety Rogue\): Cloak of Shadows \(brief magic immunity, then resists most harmful spells, 5\.0s\) \[friendly offensive CD active\] \(at 28% HP\)/,
    );
  });

  it("6. [ENEMY DEF] external: resolves target HP via d.recipientId", () => {
    const owner = makeUnit({
      id: "P1",
      name: "OwnerPlayer",
      auraEvents: [
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 40_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 40_000,
          },
        },
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 50_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 50_000,
          },
        },
      ] as any,
    });

    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Subtlety,
      advancedActions: [hpTick("E1", 45.9, 24)],
      auraEvents: [
        {
          spellId: "33206",
          spellName: "Pain Suppression",
          srcUnitId: "E2",
          srcUnitName: "EnemyPriest",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 46_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 46_000,
          },
        },
        {
          spellId: "33206",
          spellName: "Pain Suppression",
          srcUnitId: "E2",
          srcUnitName: "EnemyPriest",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 54_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 54_000,
          },
        },
      ] as any,
    });

    const enemyPriest = makeUnit({
      id: "E2",
      name: "EnemyPriest",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Priest_Discipline,
      advancedActions: [hpTick("E2", 45.9, 90)], // Caster HP is 90%, target HP is 24%
      spellCastEvents: [
        {
          spellId: "33206",
          spellName: "Pain Suppression",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T0 + 46_000,
          },
        } as any,
      ],
    });

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [enemyRogue, enemyPriest],
      allUnits: [owner, enemyRogue, enemyPriest],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([
        ["EnemyRogue", 2],
        ["EnemyPriest", 3],
      ]),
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

    expect(timeline).toContain("[ENEMY DEF]");
    expect(timeline).toContain(
      "Pain Suppression → 2(SRogue) (8.0s) [friendly offensive CD active] (target at 24% HP)",
    );
    expect(timeline).not.toContain("target at 90% HP");
    expect(timeline).toMatch(
      /0:46\s+\[ENEMY DEF\]\s+3\(DPriest\) \(Discipline Priest\): Pain Suppression → 2\(SRogue\) \(8\.0s\) \[friendly offensive CD active\] \(target at 24% HP\)/,
    );
  });

  it("7. Missing HP data: gracefully omitted without formatting artifacts or undefined", () => {
    const owner = makeUnit({
      id: "P1",
      name: "OwnerPlayer",
      auraEvents: [
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 40_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 40_000,
          },
        },
        {
          spellId: "121471",
          srcUnitId: "P1",
          timestamp: T0 + 50_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 50_000,
          },
        },
      ] as any,
    });

    // Enemy rogue has no advancedActions (no HP ticks)
    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Subtlety,
      advancedActions: [],
      // the press behind the aura (F15 C5: a wall with no press of it logged
      // is a copy, `[no press logged]`)
      spellCastEvents: [
        {
          spellId: "31224",
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 45_000,
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T0 + 45_000,
          },
        },
      ] as any,
      auraEvents: [
        {
          spellId: "31224",
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 45_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 45_000,
          },
        },
        {
          spellId: "31224",
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 50_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 50_000,
          },
        },
      ] as any,
    });

    const enemyCCSummaries: IPlayerCCTrinketSummary[] = [
      makeCCTrinketSummary({
        playerName: "EnemyRogue",
        trinketUseTimes: [42],
        ccInstances: [],
      }),
    ];

    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [enemyRogue],
      allUnits: [owner, enemyRogue],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries,
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    expect(timeline).not.toContain("undefined");
    expect(timeline).not.toContain("NaN");
    expect(timeline).not.toContain("(at % HP)");
    expect(timeline).not.toContain("(target at % HP)");
    expect(timeline).toContain(
      "Cloak of Shadows (brief magic immunity, then resists most harmful spells, 5.0s) [friendly offensive CD active]",
    );
    expect(timeline).toContain(
      "used PvP trinket [friendly offensive CD active]",
    );
  });

  it("8. Legend entries describe [friendly offensive CD active] and target HP context", () => {
    const owner = makeUnit();
    const timeline = buildMatchTimeline({
      owner,
      ownerSpec: "Subtlety Rogue",
      friends: [owner],
      enemies: [],
      allUnits: [owner],
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries: [
        makeCCTrinketSummary({
          playerName: "EnemyRogue",
          trinketUseTimes: [42],
          ccInstances: [],
        }),
      ],
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    expect(timeline).toContain("[ENEMY DEF] = ");
    expect(timeline).toContain("[ENEMY TRINKET] = ");
    expect(timeline).toContain("[friendly offensive CD active]");
    expect(timeline).toContain("(target at N% HP)");
  });

  it("9. Attributes offensive debuffs (e.g. Deathmark 360194) by source team: enemy Deathmark on friendly does NOT trigger [friendly offensive CD active], friendly Deathmark on enemy DOES", () => {
    const DEATHMARK = "360194";

    // Scenario A: Enemy rogue puts Deathmark on friendly owner. Friendly has NO offensive CD.
    const ownerWithEnemyDeathmark = makeUnit({
      id: "P1",
      name: "OwnerPlayer",
      auraEvents: [
        {
          spellId: DEATHMARK,
          srcUnitId: "E1", // Enemy cast it
          timestamp: T0 + 10_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 10_000,
            parameters: [],
          },
        },
        {
          spellId: DEATHMARK,
          srcUnitId: "E1",
          timestamp: T0 + 26_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 26_000,
            parameters: [],
          },
        },
      ] as any,
    });

    const enemyRogue = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Assassination,
      auraEvents: [
        {
          spellId: "31224", // Cloak of Shadows (immune)
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 12_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 12_000,
          },
        },
        {
          spellId: "31224",
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 17_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 17_000,
          },
        },
      ] as any,
    });

    const timelineA = buildMatchTimeline({
      owner: ownerWithEnemyDeathmark,
      ownerSpec: "Assassination Rogue",
      friends: [ownerWithEnemyDeathmark],
      enemies: [enemyRogue],
      allUnits: [ownerWithEnemyDeathmark, enemyRogue],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries: [],
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    const defLineA = timelineA
      .split("\n")
      .find((l) => l.includes("[ENEMY DEF]   2(ARogue)"))!;
    expect(defLineA).toBeDefined();
    // Must NOT contain [friendly offensive CD active] because Deathmark was from an enemy!
    expect(defLineA).not.toContain("[friendly offensive CD active]");

    // Scenario B: Friendly rogue puts Deathmark on enemy rogue.
    const cleanOwner = makeUnit({
      id: "P1",
      name: "OwnerPlayer",
    });
    const enemyWithFriendlyDeathmark = makeUnit({
      id: "E1",
      name: "EnemyRogue",
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Rogue_Assassination,
      auraEvents: [
        {
          spellId: DEATHMARK,
          srcUnitId: "P1", // Friendly cast it
          timestamp: T0 + 10_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 10_000,
            parameters: [],
          },
        },
        {
          spellId: DEATHMARK,
          srcUnitId: "P1",
          timestamp: T0 + 26_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 26_000,
            parameters: [],
          },
        },
        {
          spellId: "31224", // Cloak of Shadows (immune)
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 12_000,
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 12_000,
          },
        },
        {
          spellId: "31224",
          spellName: "Cloak of Shadows",
          srcUnitId: "E1",
          srcUnitName: "EnemyRogue",
          destUnitId: "E1",
          destUnitName: "EnemyRogue",
          timestamp: T0 + 17_000,
          logLine: {
            event: LogEvent.SPELL_AURA_REMOVED,
            timestamp: T0 + 17_000,
          },
        },
      ] as any,
    });

    const timelineB = buildMatchTimeline({
      owner: cleanOwner,
      ownerSpec: "Assassination Rogue",
      friends: [cleanOwner],
      enemies: [enemyWithFriendlyDeathmark],
      allUnits: [cleanOwner, enemyWithFriendlyDeathmark],
      playerIdMap: new Map([["OwnerPlayer", 1]]),
      enemyIdMap: new Map([["EnemyRogue", 2]]),
      matchStartMs: T0,
      matchEndMs: T0 + 60_000,
      isHealer: false,
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries: [],
      dispelSummary: emptyDispel as any,
      enemyDispelSummary: emptyDispel as any,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    });

    const defLineB = timelineB
      .split("\n")
      .find((l) => l.includes("[ENEMY DEF]   2(ARogue)"))!;
    expect(defLineB).toBeDefined();
    // MUST contain [friendly offensive CD active] because friendly player applied Deathmark!
    expect(defLineB).toContain("[friendly offensive CD active]");
  });

  it("10. Ordinary debuffs without cooldowns (Curse of Weakness 702, Curse of Tongues 1714, Ignite 12654) do NOT trigger [friendly offensive CD active]", () => {
    const cleanOwner = makeUnit({ id: "P1", name: "OwnerPlayer" });

    for (const spellId of ["702", "1714", "12654"]) {
      const enemy = makeUnit({
        id: "E1",
        name: "EnemyRogue",
        reaction: CombatUnitReaction.Hostile,
        spec: CombatUnitSpec.Rogue_Assassination,
        auraEvents: [
          {
            spellId,
            srcUnitId: "P1", // Friendly cast it
            timestamp: T0 + 10_000,
            logLine: {
              event: LogEvent.SPELL_AURA_APPLIED,
              timestamp: T0 + 10_000,
              parameters: Array(12).fill("DEBUFF"),
            },
          },
          {
            spellId,
            srcUnitId: "P1",
            timestamp: T0 + 26_000,
            logLine: {
              event: LogEvent.SPELL_AURA_REMOVED,
              timestamp: T0 + 26_000,
              parameters: Array(12).fill("DEBUFF"),
            },
          },
          {
            spellId: "31224", // Cloak of Shadows (immune)
            spellName: "Cloak of Shadows",
            srcUnitId: "E1",
            srcUnitName: "EnemyRogue",
            destUnitId: "E1",
            destUnitName: "EnemyRogue",
            timestamp: T0 + 12_000,
            logLine: {
              event: LogEvent.SPELL_AURA_APPLIED,
              timestamp: T0 + 12_000,
              parameters: Array(12).fill("BUFF"),
            },
          },
          {
            spellId: "31224",
            spellName: "Cloak of Shadows",
            srcUnitId: "E1",
            srcUnitName: "EnemyRogue",
            destUnitId: "E1",
            destUnitName: "EnemyRogue",
            timestamp: T0 + 17_000,
            logLine: {
              event: LogEvent.SPELL_AURA_REMOVED,
              timestamp: T0 + 17_000,
              parameters: Array(12).fill("BUFF"),
            },
          },
        ] as any,
      });

      const timeline = buildMatchTimeline({
        owner: cleanOwner,
        ownerSpec: "Assassination Rogue",
        friends: [cleanOwner],
        enemies: [enemy],
        allUnits: [cleanOwner, enemy],
        playerIdMap: new Map([["OwnerPlayer", 1]]),
        enemyIdMap: new Map([["EnemyRogue", 2]]),
        matchStartMs: T0,
        matchEndMs: T0 + 60_000,
        isHealer: false,
        ownerCDs: [],
        teammateCDs: [],
        enemyCDTimeline: { players: [], alignedBurstWindows: [] },
        ccTrinketSummaries: [],
        enemyCCSummaries: [],
        dispelSummary: emptyDispel as any,
        enemyDispelSummary: emptyDispel as any,
        pressureWindows: [],
        healingGaps: [],
        friendlyDeaths: [],
        enemyDeaths: [],
        criticalWindowSeconds: new Set(),
        outgoingCCChains: [],
      });

      const defLine = timeline
        .split("\n")
        .find((l) => l.includes("[ENEMY DEF]   2(ARogue)"))!;
      expect(defLine).toBeDefined();
      expect(defLine).not.toContain("[friendly offensive CD active]");
    }
  });

  describe("W3: [CC ON ENEMY] Tremor Totem attribution guard", () => {
    it("suppresses enemy Tremor Totem attribution when enemy used trinket to break fear", () => {
      const owner = makeUnit();
      const enemyPriest = makeUnit({
        id: "Enemy-1",
        name: "EnemyPriest",
        class: CombatUnitClass.Priest,
        spec: CombatUnitSpec.Priest_Discipline,
        reaction: CombatUnitReaction.Hostile,
      });
      const enemyShaman = makeUnit({
        id: "Enemy-2",
        name: "EnemyShaman",
        class: CombatUnitClass.Shaman,
        spec: CombatUnitSpec.Shaman_Restoration,
        reaction: CombatUnitReaction.Hostile,
        spellCastEvents: [
          {
            spellId: TREMOR_TOTEM_CAST_SPELL_ID,
            spellName: "Tremor Totem",
            timestamp: T0 + 10_500,
            logLine: {
              event: LogEvent.SPELL_CAST_SUCCESS,
              timestamp: T0 + 10_500,
            } as any,
          } as any,
        ],
      });

      // Fear applied at 10s, broke at 10.6s by trinket (within 500ms of Tremor at 10.5s)
      const ccFear: ICCInstance = makeCCInstance({
        spellId: "8122", // Psychic Scream
        spellName: "Psychic Scream",
        atSeconds: 10,
        durationSeconds: 0.6,
        sourceId: "P1",
        sourceName: "OwnerPlayer",
        trinketState: "used",
      });

      const enemyCCSummary: IPlayerCCTrinketSummary = {
        playerName: "EnemyPriest",
        playerSpec: "Discipline",
        trinketType: "Gladiator",
        trinketCooldownSeconds: 120,
        ccInstances: [ccFear],
        trinketUseTimes: [10.6],
        missedTrinketWindows: [],
        rootInstances: [],
        disarmInstances: [],
        interruptInstances: [],
        ccAvoidedInstances: [],
      };

      const timeline = buildMatchTimeline({
        owner,
        ownerSpec: "Subtlety Rogue",
        friends: [owner],
        enemies: [enemyPriest, enemyShaman],
        allUnits: [owner, enemyPriest, enemyShaman],
        playerIdMap: new Map([["OwnerPlayer", 1]]),
        enemyIdMap: new Map([
          ["EnemyPriest", 2],
          ["EnemyShaman", 3],
        ]),
        matchStartMs: T0,
        matchEndMs: T0 + 60_000,
        isHealer: false,
        ownerCDs: [],
        teammateCDs: [],
        enemyCDTimeline: { players: [], alignedBurstWindows: [] },
        ccTrinketSummaries: [],
        enemyCCSummaries: [enemyCCSummary],
        dispelSummary: emptyDispel as any,
        enemyDispelSummary: emptyDispel as any,
        pressureWindows: [],
        healingGaps: [],
        friendlyDeaths: [],
        enemyDeaths: [],
        criticalWindowSeconds: new Set(),
        outgoingCCChains: [],
      });

      const lines = timeline.split("\n");
      const trinketLine = lines.find(
        (l) => l.includes("[ENEMY TRINKET]") && !l.includes(" = "),
      );
      expect(trinketLine).toBeDefined();
      expect(trinketLine).toContain("out of Psychic Scream");

      const ccLine = lines.find((l) => l.includes("[CC ON ENEMY]"));
      expect(ccLine).toBeDefined();
      expect(ccLine).toContain("Psychic Scream");
      expect(ccLine).not.toContain("Tremor Totem");
    });

    it("suppresses enemy Tremor Totem attribution when enemy CC was cleansed by teammate", () => {
      const owner = makeUnit();
      const enemyPriest = makeUnit({
        id: "Enemy-1",
        name: "EnemyPriest",
        class: CombatUnitClass.Priest,
        spec: CombatUnitSpec.Priest_Discipline,
        reaction: CombatUnitReaction.Hostile,
      });
      const enemyShaman = makeUnit({
        id: "Enemy-2",
        name: "EnemyShaman",
        class: CombatUnitClass.Shaman,
        spec: CombatUnitSpec.Shaman_Restoration,
        reaction: CombatUnitReaction.Hostile,
        spellCastEvents: [
          {
            spellId: TREMOR_TOTEM_CAST_SPELL_ID,
            spellName: "Tremor Totem",
            timestamp: T0 + 10_500,
            logLine: {
              event: LogEvent.SPELL_CAST_SUCCESS,
              timestamp: T0 + 10_500,
            } as any,
          } as any,
        ],
      });

      const ccFear: ICCInstance = makeCCInstance({
        spellId: "8122", // Psychic Scream
        spellName: "Psychic Scream",
        atSeconds: 10,
        durationSeconds: 0.6,
        sourceId: "P1",
        sourceName: "OwnerPlayer",
        trinketState: "available_unused",
      });

      const enemyCCSummary: IPlayerCCTrinketSummary = {
        playerName: "EnemyPriest",
        playerSpec: "Discipline",
        trinketType: "Gladiator",
        trinketCooldownSeconds: 120,
        ccInstances: [ccFear],
        trinketUseTimes: [],
        missedTrinketWindows: [],
        rootInstances: [],
        disarmInstances: [],
        interruptInstances: [],
        ccAvoidedInstances: [],
      };

      const enemyDispelSummary = {
        ...emptyDispel,
        allyCleanse: [
          {
            timeSeconds: 10.6,
            dispelSpellId: "51886",
            dispelSpellName: "Cleanse Spirit",
            removedSpellId: "8122",
            removedSpellName: "Psychic Scream",
            sourceName: "EnemyShaman",
            sourceSpec: "Restoration Shaman",
            targetName: "EnemyPriest",
            targetSpec: "Discipline Priest",
            priority: "Critical",
            hasDispelPenalty: false,
            isSpellSteal: false,
            isPetDispel: false,
            dispelKind: "deliberate",
            wasFatal: false,
          },
        ],
      };

      const timeline = buildMatchTimeline({
        owner,
        ownerSpec: "Subtlety Rogue",
        friends: [owner],
        enemies: [enemyPriest, enemyShaman],
        allUnits: [owner, enemyPriest, enemyShaman],
        playerIdMap: new Map([["OwnerPlayer", 1]]),
        enemyIdMap: new Map([
          ["EnemyPriest", 2],
          ["EnemyShaman", 3],
        ]),
        matchStartMs: T0,
        matchEndMs: T0 + 60_000,
        isHealer: false,
        ownerCDs: [],
        teammateCDs: [],
        enemyCDTimeline: { players: [], alignedBurstWindows: [] },
        ccTrinketSummaries: [],
        enemyCCSummaries: [enemyCCSummary],
        dispelSummary: emptyDispel as any,
        enemyDispelSummary: enemyDispelSummary as any,
        pressureWindows: [],
        healingGaps: [],
        friendlyDeaths: [],
        enemyDeaths: [],
        criticalWindowSeconds: new Set(),
        outgoingCCChains: [],
      });

      const ccLine = timeline
        .split("\n")
        .find((l) => l.includes("[CC ON ENEMY]"));
      expect(ccLine).toBeDefined();
      expect(ccLine).toContain("Psychic Scream");
      expect(ccLine).not.toContain("Tremor Totem");
    });
  });
});
