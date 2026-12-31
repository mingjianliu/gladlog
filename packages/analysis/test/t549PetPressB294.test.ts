/**
 * Pipeline T549 rework — batch review 80-WSL-B294-1 on the pet's press of
 * its owner's save (Master's Call logged only as the pet's 53271):
 *  #1 a press the game refused on the hunter keeps `[IMMUNE …]` on its
 *     friendly line (605 0418dc7a 1:17.296);
 *  #2 an enemy pet's press refused on an ally is no external it received;
 *  #3 an unrelated cooldown in the same ms does not hide an unjoined press;
 *  #4 position-mistake `refusedPresses` reads the pet's press as the save
 *     going out (605 bdce91c4 3:46.535).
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

import { refusedNeverWentOut } from "../src/analysis/candidateFindings";
import { buildMatchTimeline } from "../src/context/matchTimeline";
import { emitUnjoinedPetSavePressEntries } from "../src/context/timelineSections/friendlyUtilityPress";
import { ensureAnalysisData } from "../src/data/ensure";
import { extractMajorCooldowns } from "../src/utils/cooldowns";
import { enemyDefensiveEventsUncached } from "../src/utils/enemyDefensives";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const START = 1_000_000;
const PET = "Pet-0-1-1-1-165189-0000000001";
const HUNTER = "Player-1-00000001";
const ALLY = "Player-1-00000002";
const ENEMY = "Player-1-00000003";

/** the pet's one press: its button on `dest`, then the effect sub-spells */
function petPress(at: number, dest = HUNTER, destName = "Hunter") {
  return [
    makeSpellCastEvent("53271", at, dest, destName, PET, "Pet"),
    makeSpellCastEvent("62305", at + 2, "0000000000000000", "nil", PET, "Pet"),
    makeSpellCastEvent("54216", at + 2, dest, destName, PET, "Pet"),
  ];
}

/** the pet's own IMMUNE row of its press, on `dest` */
function petImmune(at: number, dest: string, destName: string) {
  return {
    logLine: { event: LogEvent.SPELL_MISSED, timestamp: at },
    timestamp: at,
    spellId: "53271",
    spellName: "Master's Call",
    srcUnitId: PET,
    srcUnitName: "Pet",
    destUnitId: dest,
    destUnitName: destName,
    missType: "IMMUNE",
    amount: 0,
  };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T549 rework, batch review 80-WSL-B294-1", () => {
  it("#1: a pet's press refused on the hunter keeps its [IMMUNE] tag", () => {
    const at = START + 77_296;
    // (`makeUnit` takes no miss rows: they are set on the unit after it)
    const hunter = {
      ...makeUnit(HUNTER, {
        name: "Hunter",
        class: CombatUnitClass.Hunter,
        spec: CombatUnitSpec.Hunter_BeastMastery,
        reaction: CombatUnitReaction.Friendly,
        petSpellCastEvents: petPress(at) as never,
        // the Cyclone the press met
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "33786",
            at - 1_000,
            ENEMY,
            HUNTER,
            "DEBUFF",
          ),
        ] as never,
      }),
      missesIn: [petImmune(at, HUNTER, "Hunter")],
    } as ICombatUnit;
    const pet = {
      ...makeUnit(PET, {
        name: "Pet",
        reaction: CombatUnitReaction.Friendly,
        ownerId: HUNTER,
      }),
      type: CombatUnitType.Pet,
      missesOut: [petImmune(at, HUNTER, "Hunter")],
    } as ICombatUnit;
    const druid = makeUnit(ENEMY, {
      name: "Druid",
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Restoration,
      reaction: CombatUnitReaction.Hostile,
    }) as ICombatUnit;
    const combat = {
      startTime: START,
      endTime: START + 180_000,
      units: { [HUNTER]: hunter, [PET]: pet, [ENEMY]: druid },
    };
    const ownerCDs = extractMajorCooldowns(hunter, combat as never);
    expect(ownerCDs.flatMap((c) => c.casts.filter((x) => x.byPet)).length).toBe(
      1,
    );
    const emptyDispel = {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      missedPurgeWindows: [],
    };
    const text = buildMatchTimeline({
      owner: hunter,
      ownerSpec: "Beast Mastery Hunter",
      friends: [hunter],
      enemies: [druid],
      allUnits: [hunter, pet, druid],
      playerIdMap: new Map([["Hunter", 1]]),
      enemyIdMap: new Map([["Druid", 4]]),
      matchStartMs: START,
      matchEndMs: START + 180_000,
      isHealer: false,
      ownerCDs,
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      enemyCCSummaries: [],
      dispelSummary: emptyDispel as never,
      enemyDispelSummary: emptyDispel as never,
      pressureWindows: [],
      healingGaps: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      criticalWindowSeconds: new Set(),
      outgoingCCChains: [],
    } as never);
    const line = text.split("\n").find((l) => l.includes("Master's Call"));
    expect(line).toMatch(/^1:17 {2}\[YOU\] \[CD\] {3}Master's Call \(pet\)/);
    expect(line).toContain("[IMMUNE");
  });

  it("#2: an enemy pet's press refused on an ally is no external it received", () => {
    const at = START + 40_000;
    const hunterOf = () =>
      makeUnit(HUNTER, {
        name: "Hunter",
        class: CombatUnitClass.Hunter,
        spec: CombatUnitSpec.Hunter_BeastMastery,
        reaction: CombatUnitReaction.Hostile,
        petSpellCastEvents: petPress(at, ALLY, "Ally") as never,
      });
    const allyOf = (refused: boolean) =>
      ({
        ...makeUnit(ALLY, {
          name: "Ally",
          class: CombatUnitClass.Priest,
          spec: CombatUnitSpec.Priest_Discipline,
          reaction: CombatUnitReaction.Hostile,
        }),
        missesIn: refused ? [petImmune(at, ALLY, "Ally")] : [],
      }) as ICombatUnit;
    const externals = (refused: boolean) => {
      const h = hunterOf();
      const a = allyOf(refused);
      return enemyDefensiveEventsUncached(h, [h, a], {
        startTime: START,
        endTime: START + 180_000,
      } as never).filter(
        (e) => e.kind === "external" && e.recipientId === ALLY,
      );
    };
    expect(externals(false).map((e) => e.spellName)).toEqual(["Master's Call"]);
    expect(externals(true)).toEqual([]);
  });

  it("敌方猎人的宠物按的召唤:给自己、给队友两种行都在技能名后写 (pet)", () => {
    const line = (dest: string, name: string, own = false) => {
      const at = START + 40_000;
      const h = makeUnit(HUNTER, {
        name: "Hunter",
        class: CombatUnitClass.Hunter,
        spec: CombatUnitSpec.Hunter_BeastMastery,
        reaction: CombatUnitReaction.Hostile,
        ...(own
          ? {
              spellCastEvents: [
                makeSpellCastEvent("272682", at, dest, name, HUNTER, "Hunter"),
              ] as never,
            }
          : { petSpellCastEvents: petPress(at, dest, name) as never }),
      });
      const ally = makeUnit(ALLY, {
        name: "Ally",
        class: CombatUnitClass.Priest,
        spec: CombatUnitSpec.Priest_Discipline,
        reaction: CombatUnitReaction.Hostile,
      });
      const owner = makeUnit(ENEMY, {
        name: "Druid",
        class: CombatUnitClass.Druid,
        spec: CombatUnitSpec.Druid_Restoration,
        reaction: CombatUnitReaction.Friendly,
      });
      const none = {
        allyCleanse: [],
        ourPurges: [],
        hostilePurges: [],
        missedCleanseWindows: [],
        missedPurgeWindows: [],
      };
      return buildMatchTimeline({
        owner,
        ownerSpec: "Restoration Druid",
        friends: [owner],
        enemies: [h, ally],
        allUnits: [owner, h, ally],
        playerIdMap: new Map([["Druid", 1]]),
        enemyIdMap: new Map([
          ["Hunter", 4],
          ["Ally", 5],
        ]),
        matchStartMs: START,
        matchEndMs: START + 180_000,
        isHealer: true,
        ownerCDs: [],
        teammateCDs: [],
        enemyCDTimeline: { players: [], alignedBurstWindows: [] },
        ccTrinketSummaries: [],
        enemyCCSummaries: [],
        dispelSummary: none as never,
        enemyDispelSummary: none as never,
        pressureWindows: [],
        healingGaps: [],
        friendlyDeaths: [],
        enemyDeaths: [],
        criticalWindowSeconds: new Set(),
        outgoingCCChains: [],
      } as never)
        .split("\n")
        .find((l) => /^0:40 {2}\[ENEMY DEF\]/.test(l));
    };
    expect(line(HUNTER, "Hunter")).toMatch(
      /: Master's Call \(pet\) \(removes roots \/ snares\)/,
    );
    expect(line(ALLY, "Ally")).toMatch(
      /: Master's Call \(pet\) → 5\S* \(removes roots \/ snares\)/,
    );
    // the hunter's own row: no note
    expect(line(ALLY, "Ally", true)).toMatch(/: Master's Call → 5/);
  });

  it("敌方猎人自己吃到宠物的召唤:自救事件写明是宠物按的", () => {
    const at = START + 10_000;
    const own = (cast: { petSpellCastEvents?: never; spellCastEvents?: never }) =>
      enemyDefensiveEventsUncached(
        makeUnit(HUNTER, {
          name: "Hunter",
          class: CombatUnitClass.Hunter,
          spec: CombatUnitSpec.Hunter_BeastMastery,
          ...cast,
        }) as ICombatUnit,
        [],
        { startTime: START, endTime: START + 60_000 },
      )
        .filter((e) => e.kind === "self-save")
        .map((e) => [e.spellName, e.petApplied]);
    expect(own({ petSpellCastEvents: petPress(at) as never })).toEqual([
      ["Master's Call", true],
    ]);
    expect(
      own({
        spellCastEvents: [
          makeSpellCastEvent("272682", at, HUNTER, "Hunter", HUNTER, "Hunter"),
        ] as never,
      }),
    ).toEqual([["Master's Call", undefined]]);
  });

  it("#3: a cooldown of the owner's own in the same ms does not hide an unjoined pet press", () => {
    const at = START + 37_560;
    // a Marksmanship hunter: the ledger has no row its pet's 272682 joins
    // (its own Master's Call is 1241871); Aspect of the Turtle in the ms
    const mm = makeUnit(HUNTER, {
      name: "Hunter",
      class: CombatUnitClass.Hunter,
      spec: CombatUnitSpec.Hunter_Marksmanship,
      spellCastEvents: [
        makeSpellCastEvent("186265", at, HUNTER, "Hunter", HUNTER, "Hunter"),
        makeSpellCastEvent("1241871", START + 68_230, ALLY, "Ally", HUNTER),
      ] as never,
      petSpellCastEvents: petPress(at) as never,
    });
    const ledger = extractMajorCooldowns(
      mm as never,
      {
        startTime: START,
        endTime: START + 180_000,
        units: { [HUNTER]: mm },
      } as never,
    );
    expect(
      ledger.some((c) =>
        c.casts.some((x) => Math.abs(x.timeSeconds - 37.56) < 0.001),
      ),
    ).toBe(true);
    const lines: string[] = [];
    emitUnjoinedPetSavePressEntries({
      owner: { id: HUNTER } as never,
      friends: [mm] as never,
      pid: () => "2",
      friendlyPid: () => "1",
      addEntry: (_t: number, line: string) => void lines.push(line),
      matchStartMs: START,
      roundEndAtMs: START + 180_000,
      ledgerOf: () => ledger,
    } as never);
    expect(lines).toEqual(["0:37  [YOU] [CD]   Master's Call (pet)"]);
  });

  it("#4: the pet's press is the save going out for refusedPresses", () => {
    const at = START + 226_535;
    const hunter = makeUnit(HUNTER, {
      name: "Hunter",
      class: CombatUnitClass.Hunter,
      spec: CombatUnitSpec.Hunter_BeastMastery,
      petSpellCastEvents: petPress(at, ALLY, "Ally") as never,
    });
    const refusal = {
      unitGuid: HUNTER,
      spellId: 272682,
      spellName: "Master's Call",
      tSeconds: 226.535,
      reason: "Not yet recovered",
    };
    expect(
      refusedNeverWentOut(hunter as never, [refusal] as never, START, 220, 230),
    ).toEqual([]);
    // no pet press: the refusal stands
    const alone = makeUnit(HUNTER, { name: "Hunter" });
    expect(
      refusedNeverWentOut(alone as never, [refusal] as never, START, 220, 230),
    ).toEqual([refusal]);
  });
});
