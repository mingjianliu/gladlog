/**
 * Pipeline T364: a silence with its own cooldown prints as a control press
 * (T254); its `[YOU] [CC]` line now carries the `[DR: Silence …]` of the
 * landing that press made, read from the target's whole Silence history —
 * and a silence sent back onto its own caster is DR history on that caster.
 */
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
import {
  buildCcCategoryHistory,
  drLevelNextAt,
  isDrHistorySource,
} from "../src/utils/drAnalysis";
import { makeAuraEvent, makeSpellCastEvent } from "./ported/testHelpers";

const STRANGULATE = "47476";
const SILENCE = "15487";
const ME = "Me-Realm";
const FOE = "Enemy-Realm";

function mkUnit(
  id: string,
  name: string,
  overrides: Partial<ICombatUnit> = {},
): ICombatUnit {
  return {
    id,
    name,
    ownerId: "",
    isWellFormed: true,
    type: CombatUnitType.Player,
    class: CombatUnitClass.DeathKnight,
    spec: CombatUnitSpec.DeathKnight_Unholy,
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

/** one silence on `dest` from `src`: applied at `at`, removed `len` later */
const silenceOn = (
  spellId: string,
  src: string,
  dest: string,
  at: number,
  len: number,
) => [
  makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spellId, at, src, dest),
  makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, spellId, at + len, src, dest),
];

function strangulateLines(
  pressesS: number[],
  enemyAuras: unknown[],
  spellId = STRANGULATE,
): string[] {
  const owner = mkUnit("o", ME, {
    spellCastEvents: pressesS.map((s) =>
      makeSpellCastEvent(spellId, s * 1000, "o", "e"),
    ) as never,
  });
  const mate = mkUnit("m", "Mate-Realm");
  const enemy = mkUnit("e", FOE, {
    reaction: CombatUnitReaction.Hostile,
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Holy,
    auraEvents: enemyAuras as never,
  });
  const params: BuildMatchTimelineParams = {
    owner,
    ownerSpec: "DeathKnight_Unholy",
    ownerCDs: [
      {
        spellId,
        spellName: spellId === STRANGULATE ? "Strangulate" : "Silence",
        tag: "Control",
        cooldownSeconds: 45,
        maxChargesDetected: 1,
        casts: pressesS.map((timeSeconds) => ({
          timeSeconds,
          targetName: FOE,
        })),
        availableWindows: [],
        neverUsed: false,
      },
    ] as never,
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [],
    dispelSummary: {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      lateCleanseWindows: [],
      ccEfficiency: [],
      missedPurgeWindows: [],
    },
    outgoingCCChains: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends: [owner, mate],
    enemies: [enemy],
    allUnits: [owner, mate, enemy],
    matchStartMs: 0,
    matchEndMs: 120_000,
    isHealer: false,
    criticalWindowSeconds: new Set<number>(),
  };
  return buildMatchTimeline(params)
    .split("\n")
    .filter((l) => l.includes("[YOU] [CC]"));
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T364 — the silence press line carries its landing's DR", () => {
  it("a first Strangulate lands at Full; a second inside the DR window at 50%", () => {
    const l = strangulateLines(
      [20, 30],
      [
        ...silenceOn(STRANGULATE, "o", "e", 20_050, 4000),
        ...silenceOn(STRANGULATE, "o", "e", 30_050, 2000),
      ],
    );
    expect(l).toHaveLength(2);
    expect(l[0]).toContain("[DR: Silence Full]");
    expect(l[1]).toContain("[DR: Silence 50%]");
  });

  it("another unit's silence of the family is history: Strangulate after an enemy-side Silence is 50%", () => {
    const l = strangulateLines(
      [30],
      [
        ...silenceOn(SILENCE, "m", "e", 20_000, 4000),
        ...silenceOn(STRANGULATE, "o", "e", 30_050, 2000),
      ],
    );
    expect(l).toHaveLength(1);
    expect(l[0]).toContain("[DR: Silence 50%]");
  });

  it("no landing of this press on the named unit, no tag", () => {
    const l = strangulateLines([20], []);
    expect(l).toHaveLength(1);
    expect(l[0]).not.toContain("[DR:");
  });
});

describe("T364 — a silence reflected back onto its caster is DR history on it", () => {
  it("the source test: a holder-self silence DEBUFF counts, a holder-self BUFF or a non-control does not", () => {
    expect(isDrHistorySource("dk", "dk", STRANGULATE, "DEBUFF")).toBe(true);
    expect(isDrHistorySource("dk", "dk", STRANGULATE, "BUFF")).toBe(false);
    expect(isDrHistorySource("dk", "dk", "48707", "DEBUFF")).toBe(false);
    expect(isDrHistorySource("dk", "other", STRANGULATE, "DEBUFF")).toBe(true);
  });

  it("the next silence on that caster reads 50%, not Full", () => {
    const dk = mkUnit("dk", "Dk-Realm", {
      auraEvents: silenceOn(STRANGULATE, "dk", "dk", 20_000, 4000) as never,
    });
    const history = buildCcCategoryHistory(dk, "Silence", 0);
    expect(history).toHaveLength(1);
    expect(drLevelNextAt(history, 30_000)).toBe("50%");
  });
});
