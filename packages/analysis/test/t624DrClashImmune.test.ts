/**
 * T624 (GH #268 B, ruling R176): a friendly control the game refused IMMUNE
 * because the target's DR was already at Immune, the latest application of
 * that family on it from a teammate, prints a `[DR CLASH]` Immune line worded
 * like the 50 % line: `… on N was IMMUNE (Stun DR) — …`. Before, only 50 %
 * landings were read (0 of 6,491 lines Immune).
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import {
  detectTeammateDrClashes,
  IOutgoingCCChain,
} from "../src/utils/drAnalysis";
import { makeAuraEvent } from "./ported/testHelpers";

const T0 = Date.UTC(2026, 8, 1, 0, 0, 0);

function unit(
  id: string,
  name: string,
  over: Partial<ICombatUnit> = {},
): ICombatUnit {
  return {
    id,
    name,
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
    ...over,
  } as ICombatUnit;
}

const emptyDispel = {
  allyCleanse: [],
  ourPurges: [],
  hostilePurges: [],
  missedCleanseWindows: [],
  missedPurgeWindows: [],
};

const app = (
  atSeconds: number,
  durationSeconds: number,
  spellId: string,
  spellName: string,
  casterName: string,
  level: "Full" | "50%",
  sequenceIndex: number,
) => ({
  atSeconds,
  durationSeconds,
  spellId,
  spellName,
  casterName,
  casterSpec: "x",
  drInfo: { category: "Stun", level, sequenceIndex },
});

/** Owner's Kidney Shot at 5 s (5 s), the teammate's Storm Bolt at 12 s
 * (2 s, 50 %), then `immuneBy`'s Cheap Shot at 15 s refused IMMUNE. */
function timeline(
  immuneBy: "P1" | "P2",
  ownerRows: { misses?: unknown[]; casts?: unknown[] } = {},
): string {
  const aura = (ev: LogEvent, id: string, s: number, src: string) =>
    makeAuraEvent(ev, id, T0 + s * 1000, src, "E1");
  const enemy = unit("E1", "EnemyHealer", {
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, "408", 5, "P1"),
      aura(LogEvent.SPELL_AURA_REMOVED, "408", 10, "P1"),
      aura(LogEvent.SPELL_AURA_APPLIED, "132169", 12, "P2"),
      aura(LogEvent.SPELL_AURA_REMOVED, "132169", 14, "P2"),
    ] as never,
  });
  const miss = {
    spellId: "1833",
    spellName: "Cheap Shot",
    srcUnitId: immuneBy,
    destUnitId: "E1",
    missType: "IMMUNE",
    timestamp: T0 + 15_000,
    logLine: { event: LogEvent.SPELL_MISSED, timestamp: T0 + 15_000 },
  };
  const owner = unit("P1", "Owner", {
    missesOut: (ownerRows.misses ?? (immuneBy === "P1" ? [miss] : [])) as never,
    spellCastEvents: (ownerRows.casts ?? []) as never,
  });
  const mate = unit("P2", "Mate", {
    spec: CombatUnitSpec.Warrior_Arms,
    missesOut: (immuneBy === "P2" ? [miss] : []) as never,
  });
  const outgoingCCChains: IOutgoingCCChain[] = [
    {
      targetName: "EnemyHealer",
      targetSpec: "Restoration Shaman",
      applications: [
        app(5, 5, "408", "Kidney Shot", "Owner", "Full", 0),
        app(12, 2, "132169", "Storm Bolt", "Mate", "50%", 1),
      ],
    },
  ];
  return buildMatchTimeline({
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
    dispelSummary: emptyDispel as never,
    enemyDispelSummary: emptyDispel as never,
    pressureWindows: [],
    healingGaps: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    criticalWindowSeconds: new Set(),
    outgoingCCChains,
  });
}

describe("T624: [DR CLASH] Immune level (ruling R176)", () => {
  it("the owner's Cheap Shot refused at Stun DR Immune after the teammate's Storm Bolt", () => {
    const clash = timeline("P1")
      .split("\n")
      .filter((l) => l.includes("[DR CLASH]   "));
    expect(clash).toEqual([
      "0:12  [DR CLASH]   Mate's Storm Bolt on EnemyHealer landed at 50% DR (Stun) — your Kidney Shot 7s earlier put them on DR",
      "0:15  [DR CLASH]   your Cheap Shot on EnemyHealer was IMMUNE (Stun DR) — Mate's Storm Bolt 3s earlier put them on DR",
    ]);
  });

  it("one clash per press: Cheap Shot and Kidney Shot refused in one second both print (codex 85-tk-L2-T624-1 #2, 0cf7193d r5)", () => {
    const miss = (spellId: string, spellName: string, ms: number) => ({
      spellId,
      spellName,
      srcUnitId: "P1",
      destUnitId: "E1",
      missType: "IMMUNE",
      timestamp: T0 + ms,
      logLine: { event: LogEvent.SPELL_MISSED, timestamp: T0 + ms },
    });
    const cast = (spellId: string, spellName: string, ms: number) => ({
      spellId,
      spellName,
      srcUnitId: "P1",
      destUnitId: "E1",
      timestamp: T0 + ms,
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T0 + ms },
    });
    const clash = timeline("P1", {
      misses: [
        miss("1833", "Cheap Shot", 15_000),
        miss("408", "Kidney Shot", 15_400),
      ],
      casts: [
        cast("1833", "Cheap Shot", 15_000),
        cast("408", "Kidney Shot", 15_400),
      ],
    })
      .split("\n")
      .filter((l) => l.includes("was IMMUNE (Stun DR)"));
    expect(clash.map((l) => /your (.+?) on/.exec(l)?.[1])).toEqual([
      "Cheap Shot",
      "Kidney Shot",
    ]);
  });

  it("names the refused control as [CC NOT LANDED] does: Terror of the Skies, not Deep Breath (codex 85-tk-L2-T624-1 #1, 8f110f66 r1)", () => {
    const row = (
      event: LogEvent,
      spellId: string,
      spellName: string,
      ms: number,
    ) => ({
      spellId,
      spellName,
      srcUnitId: "P1",
      destUnitId: "E1",
      missType: "IMMUNE",
      timestamp: T0 + ms,
      logLine: { event, timestamp: T0 + ms },
    });
    const clash = timeline("P1", {
      misses: [
        row(LogEvent.SPELL_MISSED, "372245", "Terror of the Skies", 15_000),
      ],
      casts: [
        row(LogEvent.SPELL_CAST_SUCCESS, "357210", "Deep Breath", 14_900),
      ],
    })
      .split("\n")
      .filter((l) => l.includes("was IMMUNE (Stun DR)"));
    expect(clash.map((l) => /your (.+?) on/.exec(l)?.[1])).toEqual([
      "Terror of the Skies",
    ]);
  });

  it("the caster of the latest application refused by its own DR prints nothing", () => {
    expect(timeline("P2")).not.toContain("was IMMUNE (Stun DR)");
  });

  it("detector: a predecessor that ended a reset before the refusal is no clash (codex 85-tk-L2-T624-1 #4)", () => {
    const chains: IOutgoingCCChain[] = [
      {
        targetName: "T",
        targetSpec: "x",
        applications: [app(5, 5, "408", "Kidney Shot", "A", "Full", 0)],
      },
    ];
    const att = (atSeconds: number) => ({
      targetName: "T",
      category: "Stun",
      atSeconds,
      casterName: "B",
      casterSpec: "x",
      spellId: "1833",
      spellName: "Cheap Shot",
    });
    expect(detectTeammateDrClashes(chains, T0, [att(55)])).toEqual([]);
    expect(detectTeammateDrClashes(chains, T0, [att(20)])).toMatchObject([
      { level: "Immune", priorCasterName: "A" },
    ]);
  });

  it("detector: the reset runs from the chain's last end, and in whole ms (codex 85-tk-L2-T624-1b #1 a6b5045d r3, #3)", () => {
    const att = (atSeconds: number) => ({
      targetName: "T",
      category: "Stun",
      atSeconds,
      casterName: "B",
      casterSpec: "x",
      spellId: "1833",
      spellName: "Cheap Shot",
    });
    // B's control outlasts A's later one: 26 s is 22 s after A's end, 18 s after the chain's
    const overlap: IOutgoingCCChain[] = [
      {
        targetName: "T",
        targetSpec: "x",
        applications: [
          app(0, 8, "408", "Kidney Shot", "B", "Full", 0),
          app(1, 3, "1833", "Cheap Shot", "A", "50%", 1),
        ],
      },
    ];
    const immune = (at: number) =>
      detectTeammateDrClashes(overlap, T0, [att(at)]).filter(
        (c) => c.level === "Immune",
      );
    expect(immune(26)).toMatchObject([
      { level: "Immune", priorCasterName: "A" },
    ]);
    expect(immune(28)).toEqual([]);
    const edge: IOutgoingCCChain[] = [
      {
        targetName: "T",
        targetSpec: "x",
        applications: [app(10.032, 2, "408", "Kidney Shot", "A", "Full", 0)],
      },
    ];
    expect(detectTeammateDrClashes(edge, T0, [att(32.032)])).toEqual([]);
  });

  it("detector: a DR-only predecessor, another target or another family is no clash", () => {
    const chains: IOutgoingCCChain[] = [
      {
        targetName: "T",
        targetSpec: "x",
        applications: [app(5, 2, "408", "Kidney Shot", "A", "Full", 0)],
        drHistory: [
          app(5, 2, "408", "Kidney Shot", "A", "Full", 0),
          { ...app(8, 2, "408", "Kidney Shot", "T", "50%", 1), drOnly: true },
        ],
      },
    ];
    const att = {
      targetName: "T",
      category: "Stun",
      atSeconds: 10,
      casterName: "B",
      casterSpec: "x",
      spellId: "1833",
      spellName: "Cheap Shot",
    };
    expect(detectTeammateDrClashes(chains, T0, [att])).toEqual([]);
    const plain = [{ ...chains[0]!, drHistory: undefined }];
    expect(detectTeammateDrClashes(plain, T0, [att])).toMatchObject([
      {
        level: "Immune",
        priorCasterName: "A",
        diminishedCasterName: "B",
        gapSeconds: 5,
      },
    ]);
    expect(
      detectTeammateDrClashes(plain, T0, [{ ...att, targetName: "U" }]),
    ).toEqual([]);
    expect(
      detectTeammateDrClashes(plain, T0, [
        { ...att, category: "Incapacitate" },
      ]),
    ).toEqual([]);
  });
});
