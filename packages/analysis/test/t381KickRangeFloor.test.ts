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

import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";

import { kickEatenEvents } from "../src/analysis/candidateFindings";
import { ensureAnalysisData } from "../src/data/ensure";
import kitRaw from "../src/data/interruptKitGenerated.json";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import {
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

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
      "withhold (the kick reaches farther than its table range by a share of the kicker's mastery — not in the log)",
    );
  });

  it("a closing reason that holds against a floor keeps its text", () => {
    // inside 40 yd is inside any longer range too
    expect(verdict(kick({ sourceDistYd: 38 }), true)).toBe(
      "withhold (kicker already inside kick range at cast start)",
    );
  });

  it("another ready kicker past a floor-only range closes it as well", () => {
    expect(verdict(kick({ otherKickRangeFloor: 40 }), false)).toBe(
      "withhold (another ready kicker's 40 yd kick reaches farther by a share of its mastery — not in the log)",
    );
  });
});

/**
 * The kicker sweep (codex review 85-tk-L4-T381-1 #1 / #2). A Rogue kicks a
 * Healing Wave; a ready Hunter stands `hunterYd` away. A Marksmanship
 * Hunter's 40 yd Counter Shot (seen cast at 0:01, ready again) is only a floor: past it, the count of kickers
 * in range is a lower bound and is not given (6fe24f02 r4 1:39 printed
 * kickersInRange=0 for a Marksmanship Hunter 48.2 yd away who landed Counter
 * Shot from 48.1); at any distance, the out-range verdict closes.
 */
describe("the kicker sweep over a Marksmanship Hunter (T381)", () => {
  const START = 1_000_000;
  const CAST = START + 60_000;
  const combat = {
    startTime: START,
    endTime: START + 300_000,
    startInfo: { zoneId: "1672" },
  };
  const at = (x: number, y: number) =>
    [
      { timestamp: CAST, advancedActorPositionX: x, advancedActorPositionY: y },
    ] as never;
  const counterShotNode = (spec: CombatUnitSpec) => {
    const node = (
      kitRaw as unknown as {
        interrupts: Record<
          string,
          { talent: Record<string, { nodeId: number; entryId: number }> }
        >;
      }
    ).interrupts["147362"]!.talent[spec]!;
    return { id1: node.nodeId, id2: node.entryId, count: 1 };
  };
  const sweep = (hunterSpec: CombatUnitSpec, hunterYd: number | null) => {
    const owner = makeUnit("player-1", {
      actionIn: [
        makeInterruptEvent(
          "1766",
          "Kick",
          "77472",
          "Healing Wave",
          CAST + 1_000,
          "enemy-1",
          "Rogue",
        ),
      ],
      castStartEvents: [
        {
          spellId: "77472",
          logLine: { event: LogEvent.SPELL_CAST_START, timestamp: CAST },
        },
      ] as never,
      advancedActions: at(0, 0),
    });
    const rogue = makeUnit("enemy-1", {
      name: "Rogue",
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Assassination,
      advancedActions: at(0, 2),
    });
    const hunter = makeUnit("enemy-2", {
      name: "Hunter",
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.Hunter,
      spec: hunterSpec,
      // null: the log has no position sample for the Hunter (T434)
      advancedActions: hunterYd === null ? ([] as never) : at(0, hunterYd),
      // Counter Shot is a talent: the loadout confirms the kit
      info: { talents: [counterShotNode(hunterSpec)], pvpTalents: [] } as never,
      // one Counter Shot at 0:01 confirms the kit; 24 s later it is ready
      spellCastEvents: [
        makeSpellCastEvent(
          "147362",
          START + 1_000,
          "player-1",
          "Owner",
          "enemy-2",
          "Hunter",
          0,
          "Counter Shot",
        ),
      ] as never,
    });
    return analyzePlayerCCAndTrinket(owner, [rogue, hunter], combat)
      .interruptInstances[0]!;
  };

  it("past a floor-only range the count is not given; inside it, it is", () => {
    const far = sweep(CombatUnitSpec.Hunter_Marksmanship, 48);
    expect(far.kickersInRange).toBeNull();
    expect(far.otherKickRangeFloor).toBe(40);
    const near = sweep(CombatUnitSpec.Hunter_Marksmanship, 30);
    expect(near.kickersInRange).toBe(2);
    // inside the floor the Hunter's reach is still unknown (codex -1 #1)
    expect(near.otherKickRangeFloor).toBe(40);
  });

  it("a Beast Mastery Hunter's Counter Shot is a full range: unchanged", () => {
    const far = sweep(CombatUnitSpec.Hunter_BeastMastery, 48);
    expect(far.kickersInRange).toBe(1);
    expect(far.otherKickRangeFloor).toBeNull();
    // the Hunter is swept: inside 40 yd it counts
    expect(sweep(CombatUnitSpec.Hunter_BeastMastery, 30).kickersInRange).toBe(
      2,
    );
  });

  // pipeline T434 (codex 82-C-bundle-analysis #2): a ready kicker the log
  // has no position for was skipped, so the count printed exact — one
  // kicker — and a Marksmanship Hunter's floor went unrecorded
  it("a ready kicker with no position: the count is not given; a floor-only range is still recorded (T434)", () => {
    const mm = sweep(CombatUnitSpec.Hunter_Marksmanship, null);
    expect(mm.kickersInRange).toBeNull();
    expect(mm.otherKickRangeFloor).toBe(40);
    const bm = sweep(CombatUnitSpec.Hunter_BeastMastery, null);
    expect(bm.kickersInRange).toBeNull();
    expect(bm.otherKickRangeFloor).toBeNull();
    // the Hunter may have stood nearest, and its 40 yd kick may have been
    // the longest in range: neither is named (codex 85-tk-L2-T434-1 #1,
    // 605 0c0a7854 r1 0:10.699)
    expect(bm.nearestKickerName).toBeNull();
    expect(bm.nearestKickerDistYd).toBeNull();
    expect(bm.maxKickRangeYd).toBeNull();
    // the Rogue's kick still landed: the verdict's slack maximum stands
    expect(bm.maxKickRangeSlackYd).toBe(5);
  });

  // codex 85-tk-L2-T434-1 #2: the kick came from a pet the sweep does not
  // reach (its owner is no enemy here), ready, with no position sample
  it("a ready source pet with no position: the count is not given (T434)", () => {
    const owner = makeUnit("player-1", {
      actionIn: [
        makeInterruptEvent(
          "19647",
          "Spell Lock",
          "77472",
          "Healing Wave",
          CAST + 1_000,
          "Pet-0-1-1-1-417-01",
          "Felhunter",
        ),
      ],
      castStartEvents: [
        {
          spellId: "77472",
          logLine: { event: LogEvent.SPELL_CAST_START, timestamp: CAST },
        },
      ] as never,
      advancedActions: at(0, 0),
    });
    const rogue = makeUnit("enemy-1", {
      name: "Rogue",
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Assassination,
      advancedActions: at(0, 2),
    });
    const pet = makeUnit("Pet-0-1-1-1-417-01", {
      name: "Felhunter",
      reaction: CombatUnitReaction.Hostile,
      ownerId: "enemy-9",
      advancedActions: [] as never,
    });
    const k = analyzePlayerCCAndTrinket(
      owner,
      [rogue],
      {
        ...combat,
        units: { [owner.id]: owner, [rogue.id]: rogue, [pet.id]: pet },
      },
      [pet],
    ).interruptInstances[0]!;
    expect(k.kickersInRange).toBeNull();
    expect(k.nearestKickerName).toBeNull();
  });
});
