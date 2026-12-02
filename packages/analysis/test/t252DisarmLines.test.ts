import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import {
  buildMatchTimeline,
  type BuildMatchTimelineParams,
} from "../src/context/matchTimeline";
import { isDisarmPress } from "../src/utils/castMissRows";
import {
  findBrokenDisarm,
  findBrokenRoot,
} from "../src/utils/ccTrinketAnalysis";

// Pipeline T252 (ruling R105, user 2026-11-22): our disarm on an enemy gets
// the `[DISARM]` line a disarm on our team has, and a disarm press the log
// refused carries the miss row's own word. Fact lines only.

const DISMANTLE = "207777";
const END_MS = 120_000;
const NAME: Record<string, string> = {
  o: "Me-Realm",
  m: "Mate-Realm",
  e: "Enemy-Realm",
};

function mkUnit(id: string, overrides: Partial<ICombatUnit> = {}): ICombatUnit {
  return {
    id,
    name: NAME[id]!,
    ownerId: "",
    isWellFormed: true,
    type: CombatUnitType.Player,
    class: CombatUnitClass.Rogue,
    spec: CombatUnitSpec.Rogue_Subtlety,
    reaction: CombatUnitReaction.Friendly,
    damageIn: [],
    damageOut: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    absorbsOut: [],
    auraEvents: [],
    spellCastEvents: [],
    castStartEvents: [],
    petSpellCastEvents: [],
    actionIn: [],
    actionOut: [],
    deathRecords: [],
    advancedActions: [],
    ...overrides,
  };
}
const row = (event: LogEvent, t: number, src: string, dest: string) => ({
  spellId: DISMANTLE,
  spellName: "Dismantle",
  timestamp: t,
  srcUnitFlags: 0,
  destUnitFlags: 0,
  srcUnitId: src,
  srcUnitName: NAME[src]!,
  destUnitId: dest,
  destUnitName: NAME[dest]!,
  logLine: { event, timestamp: t, parameters: [] },
});
const ledger = (atS: number) => ({
  spellId: DISMANTLE,
  spellName: "Dismantle",
  tag: "Utility",
  cooldownSeconds: 45,
  maxChargesDetected: 1,
  casts: [{ timeSeconds: atS, targetName: NAME.e }],
  availableWindows: [],
  neverUsed: false,
});
const disarm = (over: object) => ({
  atSeconds: 10,
  durationSeconds: 5,
  spellId: DISMANTLE,
  spellName: "Dismantle",
  sourceName: NAME.o,
  sourceId: "o",
  sourceSpec: "Subtlety Rogue",
  ...over,
});

function timelineOf(opts: {
  owner?: Partial<ICombatUnit>;
  mate?: Partial<ICombatUnit>;
  ownerCDs?: unknown;
  teammateCDs?: (mate: ICombatUnit) => unknown;
  disarms?: object[];
  trinketUseTimes?: number[];
  /** a disarm summary of our owner's (the friendly [DISARM] / [TRINKET]) */
  ownDisarms?: object[];
  ownTrinketUseTimes?: number[];
}): string[] {
  const owner = mkUnit("o", opts.owner);
  const mate = mkUnit("m", opts.mate);
  const enemy = mkUnit("e", { reaction: CombatUnitReaction.Hostile });
  const params: BuildMatchTimelineParams = {
    owner,
    ownerSpec: "Rogue_Subtlety",
    ownerCDs: (opts.ownerCDs ?? []) as never,
    teammateCDs: (opts.teammateCDs?.(mate) ?? []) as never,
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: (opts.ownDisarms
      ? [
          {
            playerName: NAME.o,
            playerSpec: "Subtlety",
            trinketType: "Gladiator",
            trinketCooldownSeconds: 120,
            ccInstances: [],
            trinketUseTimes: opts.ownTrinketUseTimes ?? [],
            missedTrinketWindows: [],
            rootInstances: [],
            disarmInstances: opts.ownDisarms,
            interruptInstances: [],
            ccAvoidedInstances: [],
          },
        ]
      : []) as never,
    dispelSummary: {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      lateCleanseWindows: [],
      ccEfficiency: [],
      missedPurgeWindows: [],
    },
    enemyCCSummaries: [
      {
        playerName: NAME.e,
        playerSpec: "Arms",
        trinketType: "Gladiator",
        trinketCooldownSeconds: 120,
        ccInstances: [],
        trinketUseTimes: opts.trinketUseTimes ?? [],
        missedTrinketWindows: [],
        rootInstances: [],
        disarmInstances: opts.disarms ?? [],
        interruptInstances: [],
        ccAvoidedInstances: [],
      },
    ] as never,
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends: [owner, mate],
    enemies: [enemy],
    allUnits: [owner, mate, enemy],
    matchStartMs: 0,
    matchEndMs: END_MS,
    isHealer: false,
    criticalWindowSeconds: new Set<number>(),
  };
  return buildMatchTimeline(params).split("\n");
}
const disarmLines = (lines: string[]) =>
  lines.filter((l) => /^\d+:\d{2}\s+\[DISARM\]/.test(l));

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T252: our disarm on an enemy", () => {
  it("prints a [DISARM] line with target, source and length, and the legend", () => {
    const lines = timelineOf({ disarms: [disarm({})] });
    expect(disarmLines(lines)).toEqual([
      "0:10  [DISARM]   Enemy ← Dismantle (by Me) | 5s",
    ]);
    expect(lines.some((l) => l.includes("[DISARM] = a disarm on"))).toBe(true);
  });

  it("a teammate's disarm names the teammate", () => {
    expect(
      disarmLines(
        timelineOf({
          disarms: [disarm({ sourceName: NAME.m, sourceId: "m" })],
        }),
      ),
    ).toEqual(["0:10  [DISARM]   Enemy ← Dismantle (by Mate) | 5s"]);
  });

  it("the enemy's trinket press that ended it takes the tail", () => {
    expect(
      disarmLines(
        timelineOf({
          disarms: [disarm({ durationSeconds: 2 })],
          trinketUseTimes: [12],
        }),
      ),
    ).toEqual([
      "0:10  [DISARM]   Enemy ← Dismantle (by Me) | trinket broke this disarm after 2s (cut short — it had not expired)",
    ]);
  });

  it("a disarm the round ended on takes no tail from a press after it", () => {
    // 605 1405c83e r1 2:54: Disarm on at the deciding death, its removal
    // and the Medallion logged 32 ms later
    expect(
      disarmLines(
        timelineOf({
          disarms: [disarm({ durationSeconds: 1.3, stillOnAtRoundEnd: true })],
          trinketUseTimes: [11.332],
        }),
      ),
    ).toEqual([
      "0:10  [DISARM]   Enemy ← Dismantle (by Me) | still on them when the round ended, 1s in",
    ]);
  });

  it("T297: a disarm on our team the round ended on takes no tail, and the press names no disarm", () => {
    const enemyDisarm = {
      ...disarm({ durationSeconds: 1.3, stillOnAtRoundEnd: true }),
      sourceName: NAME.e,
      sourceId: "e",
    };
    const lines = timelineOf({
      ownDisarms: [enemyDisarm],
      ownTrinketUseTimes: [11.25],
    });
    expect(disarmLines(lines)).toEqual([
      "0:10  [DISARM]   Me ← Dismantle (by Enemy) | still on them when the round ended, 1s in",
    ]);
    expect(lines.filter((l) => /^\d+:\d{2}\s+\[TRINKET\]/.test(l))).toEqual([
      "0:11  [TRINKET]   Me used PvP trinket",
    ]);
    // the binder itself, and the root binder that shares it
    expect(findBrokenDisarm([enemyDisarm as never], 0, 11_250)).toBeUndefined();
    expect(findBrokenRoot([enemyDisarm as never], 0, 11_250)).toBeUndefined();
    // the same window without the round's end is the press's
    const { stillOnAtRoundEnd: _, ...open } =
      enemyDisarm as typeof enemyDisarm & {
        stillOnAtRoundEnd?: true;
      };
    void _;
    expect(findBrokenDisarm([open as never], 0, 11_250)).toBe(open);
  });

  it("no disarm, no line and no legend", () => {
    const lines = timelineOf({});
    expect(disarmLines(lines)).toEqual([]);
    expect(lines.some((l) => l.includes("[DISARM] ="))).toBe(false);
  });
});

describe("T252: a disarm press the log refused", () => {
  const refused = (src: string, missType: string) => ({
    spellCastEvents: [row(LogEvent.SPELL_CAST_SUCCESS, 30_000, src, "e")],
    missesOut: [
      {
        ...row(LogEvent.SPELL_MISSED, 30_000, src, "e"),
        missType,
        amount: 0,
      },
    ],
  });
  it("the owner's press line carries the miss word", () => {
    for (const [type, tag] of [
      ["PARRY", "[PARRIED by Enemy]"],
      ["DODGE", "[DODGED by Enemy]"],
      ["MISS", "[MISSED on Enemy]"],
    ] as const) {
      const press = timelineOf({
        owner: refused("o", type) as never,
        ownerCDs: [ledger(30)],
      }).filter((l) => l.includes("[YOU] [CD]"));
      expect(press).toHaveLength(1);
      expect(press[0]).toContain(`Dismantle → Enemy`);
      expect(press[0]).toContain(tag);
    }
  });

  it("a teammate's press line carries it too", () => {
    const press = timelineOf({
      mate: refused("m", "PARRY") as never,
      teammateCDs: (mate) => [
        { player: mate, spec: "Subtlety Rogue", cds: [ledger(30)] },
      ],
    }).filter((l) => l.includes("[TEAM] [CD]"));
    expect(press).toHaveLength(1);
    expect(press[0]).toContain("Dismantle");
    expect(press[0]).toContain("[PARRIED by Enemy]");
  });

  it("a press whose disarm is an effect aura of the cast carries it", () => {
    // Sticky Tar Bomb: pressed as 407028, refused under its disarm 407032
    // (12.1.5 69372d87 r1: the press lines carried no tag at all)
    expect(isDisarmPress("407028")).toBe(true);
    expect(isDisarmPress(DISMANTLE)).toBe(true);
    expect(isDisarmPress("408")).toBe(false);
    const tar = { spellId: "407028", spellName: "Sticky Tar Bomb" };
    const press = timelineOf({
      owner: {
        spellCastEvents: [
          { ...row(LogEvent.SPELL_CAST_SUCCESS, 30_000, "o", "e"), ...tar },
        ],
        missesOut: [
          {
            ...row(LogEvent.SPELL_MISSED, 30_000, "o", "e"),
            spellId: "407032",
            spellName: "Sticky Tar Bomb",
            missType: "MISS",
            amount: 0,
          },
        ],
      } as never,
      ownerCDs: [{ ...ledger(30), ...tar }],
    }).filter((l) => l.includes("[YOU] [CD]"));
    expect(press).toHaveLength(1);
    expect(press[0]).toContain("Sticky Tar Bomb");
    expect(press[0]).toContain("[MISSED on Enemy]");
  });

  it("a press that landed carries no tag", () => {
    const press = timelineOf({
      owner: {
        spellCastEvents: [row(LogEvent.SPELL_CAST_SUCCESS, 30_000, "o", "e")],
      } as never,
      ownerCDs: [ledger(30)],
    }).filter((l) => l.includes("[YOU] [CD]"));
    expect(press).toHaveLength(1);
    expect(press[0]).not.toMatch(/PARRIED|DODGED|MISSED/);
  });
});
