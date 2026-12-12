/**
 * T549 (GH #268 E1; 3fd27a0e 0:25 / 3:17): a Master's Call the hunter's pet
 * cast as its own 53271, with no 272682 row of the hunter's, is the hunter's
 * press — on `[ENEMY DEF]` (`selfSaveCasts`) and on the friendly ledger.
 */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitUnjoinedPetSavePressEntries } from "../src/context/timelineSections/friendlyUtilityPress";
import { ensureAnalysisData } from "../src/data/ensure";
import { ENEMY_ONLY_SAVE_IDS } from "../src/data/spellIdLists";
import { extractMajorCooldowns } from "../src/utils/cooldowns";
import { SELF_SAVE_IDS, selfSaveCasts } from "../src/utils/enemyDefensives";
import {
  ownerSaveOfPetCast,
  petPressedSaveRows,
  petSavePressMissed,
} from "../src/utils/petPressedSaves";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const START = 1_000_000;
const PRESS = START + 25_000;
const PET = "Pet-0-1-1-1-165189-0000000001";
const HUNTER = "Player-1-00000001";

/** the pet's one press as the log writes it: the button, then its effect
 *  sub-spells as casts of their own 2 ms later */
function petPress(at: number, src = PET) {
  return [
    makeSpellCastEvent("53271", at, HUNTER, "Hunter", src, "Pet"),
    makeSpellCastEvent("62305", at + 2, "0000000000000000", "nil", src, "Pet"),
    makeSpellCastEvent("54216", at + 2, HUNTER, "Hunter", src, "Pet"),
  ];
}

function hunter(petRows: object[], ownRows: object[] = []) {
  return makeUnit(HUNTER, {
    name: "Hunter",
    spec: CombatUnitSpec.Hunter_Survival,
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: ownRows as never,
    petSpellCastEvents: petRows as never,
  });
}

describe("petPressedSaveRows (T549)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("maps the pet's button to the owner's save through DB2's shared effect aura", () => {
    expect(ownerSaveOfPetCast("53271", SELF_SAVE_IDS)).toBe("272682");
    expect(ownerSaveOfPetCast("53271", ENEMY_ONLY_SAVE_IDS)).toBe("272682");
    // the effect sub-spells have no cooldown of their own: no button
    expect(ownerSaveOfPetCast("54216", SELF_SAVE_IDS)).toBeUndefined();
    expect(ownerSaveOfPetCast("62305", SELF_SAVE_IDS)).toBeUndefined();
  });

  it("one press, re-keyed as the owner's save", () => {
    const rows = petPressedSaveRows(hunter(petPress(PRESS)), SELF_SAVE_IDS);
    expect(rows.map((r) => [r.spellId, r.logLine.timestamp])).toEqual([
      ["272682", PRESS],
    ]);
    expect(rows[0]!.spellName).toBe("Master's Call");
    expect(rows[0]!.srcUnitId).toBe(PET);
  });

  it("nothing when the owner logged the press itself, or the caster is no controlled pet", () => {
    const own = makeSpellCastEvent(
      "272682",
      PRESS - 5,
      HUNTER,
      "Hunter",
      HUNTER,
    );
    expect(
      petPressedSaveRows(hunter(petPress(PRESS), [own]), SELF_SAVE_IDS),
    ).toEqual([]);
    expect(
      petPressedSaveRows(
        hunter(petPress(PRESS, "Creature-0-1-1-1-1-0000000002")),
        SELF_SAVE_IDS,
      ),
    ).toEqual([]);
  });

  it("selfSaveCasts lists the pet's press once, as a press", () => {
    const saves = selfSaveCasts(hunter(petPress(PRESS)), START);
    expect(saves).toEqual([
      {
        atSeconds: 25,
        spellId: "272682",
        spellName: "Master's Call",
        presserId: PET,
      },
    ]);
  });

  it("a button aimed at the pet goes to whom its effect row names (codex -1 #2)", () => {
    const rows = petPressedSaveRows(
      hunter([
        makeSpellCastEvent("53271", PRESS, PET, "Pet", PET, "Pet"),
        makeSpellCastEvent("54216", PRESS, HUNTER, "Hunter", PET, "Pet"),
      ]),
      SELF_SAVE_IDS,
    );
    expect(rows.map((r) => r.destUnitId)).toEqual([HUNTER]);
  });

  it("a press the log refused, with no aura after it, did nothing (codex -1 #3)", () => {
    const miss = {
      logLine: { event: LogEvent.SPELL_MISSED, timestamp: PRESS },
      timestamp: PRESS,
      spellId: "53271",
      srcUnitId: PET,
      destUnitId: HUNTER,
      missType: "IMMUNE",
      amount: 0,
    };
    const h = {
      ...hunter(petPress(PRESS)),
      missesIn: [miss],
    } as never;
    const [row] = petPressedSaveRows(h, SELF_SAVE_IDS);
    expect(petSavePressMissed(h, row!, [], 200)).toBe(true);
    expect(selfSaveCasts(h, START)).toEqual([]);
    // the aura landed after all: the press stands
    const landed = {
      ...(h as object),
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "54216",
          PRESS + 2,
          PET,
          HUNTER,
          "BUFF",
        ),
      ],
    } as never;
    expect(petSavePressMissed(landed, row!, [], 200)).toBe(false);
  });
});

describe("the friendly ledger reads a pet's press by id (T549, B291c-1)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  const hunterOf = (
    spec: CombatUnitSpec,
    petRows: object[],
    ownRows: object[] = [],
  ) =>
    makeUnit(HUNTER, {
      name: "Hunter",
      class: CombatUnitClass.Hunter,
      spec,
      spellCastEvents: ownRows as never,
      petSpellCastEvents: petRows as never,
    });
  const pressesOf = (u: { id: string }, spellId: string) =>
    extractMajorCooldowns(
      u as never,
      {
        startTime: START,
        endTime: START + 180_000,
        units: { [u.id]: u },
      } as never,
    )
      .filter((c) => c.spellId === spellId)
      .flatMap((c) => c.casts.map((x) => x.timeSeconds));

  // 605 352b7bd2 r6: the Marksmanship hunter's own Master's Call 1241871 at
  // 1:08.23, 30.7 s after its pet's 53271 at 0:37.56 — the pet's cooldown is
  // not the hunter's button (45 s on both), whatever their shared name
  it("a pet's press stays off the owner's same-name button of another id", () => {
    const mm = hunterOf(
      CombatUnitSpec.Hunter_Marksmanship,
      petPress(START + 37_560),
      [
        makeSpellCastEvent(
          "1241871",
          START + 68_230,
          "Player-1-00000002",
          "Ally",
          HUNTER,
          "Hunter",
        ),
      ],
    );
    expect(pressesOf(mm, "1241871")).toEqual([68.23]);
  });

  it("…and still lands on the save it is the press of (272682)", () => {
    const sv = hunterOf(
      CombatUnitSpec.Hunter_Survival,
      petPress(START + 37_560),
    );
    expect(pressesOf(sv, "272682")).toEqual([37.56]);
  });

  // ruling R232: a pet press a cooldown row took in is flagged, so its
  // [YOU] / [TEAM] [CD] line carries the `(pet)` note; the owner's own is not
  it("a pet's press a row took in is flagged byPet, the owner's own press is not", () => {
    const byPetOf = (u: { id: string }, spellId: string) =>
      extractMajorCooldowns(
        u as never,
        {
          startTime: START,
          endTime: START + 180_000,
          units: { [u.id]: u },
        } as never,
      )
        .filter((c) => c.spellId === spellId)
        .flatMap((c) => c.casts.map((x) => [x.timeSeconds, x.byPet ?? false]));
    const sv = hunterOf(
      CombatUnitSpec.Hunter_Survival,
      petPress(START + 37_560),
    );
    expect(byPetOf(sv, "272682")).toEqual([[37.56, true]]);
    const mmAlone = hunterOf(
      CombatUnitSpec.Hunter_Marksmanship,
      petPress(START + 37_560),
    );
    expect([
      ...byPetOf(mmAlone, "272682"),
      ...byPetOf(mmAlone, "1241871"),
    ]).toEqual([[37.56, true]]);
    const mm = hunterOf(
      CombatUnitSpec.Hunter_Marksmanship,
      [],
      [
        makeSpellCastEvent(
          "1241871",
          START + 68_230,
          "Player-1-00000002",
          "Ally",
          HUNTER,
          "Hunter",
        ),
      ],
    );
    expect(byPetOf(mm, "1241871")).toEqual([[68.23, false]]);
  });

  // batch review 80-WSL-B292-1: with the id-only join the 352b7bd2 pet's
  // 0:37 press is in no cooldown row of the Marksmanship hunter's — it gets a
  // line of its own, the press alone: no back time, the 1241871 row untouched
  const linesOf = (
    u: { id: string; name: string },
    ownerId: string,
    allies: { id: string }[] = [],
  ) => {
    const ledger = extractMajorCooldowns(
      u as never,
      {
        startTime: START,
        endTime: START + 180_000,
        units: { [u.id]: u },
      } as never,
    );
    const lines: string[] = [];
    emitUnjoinedPetSavePressEntries({
      owner: { id: ownerId } as never,
      friends: [u, ...allies] as never,
      pid: () => "2",
      friendlyPid: () => "1",
      addEntry: (_t: number, line: string) => void lines.push(line),
      matchStartMs: START,
      roundEndAtMs: START + 180_000,
      ledgerOf: (id: string) => (id === u.id ? ledger : []),
    } as never);
    return lines;
  };
  const mm352 = () =>
    hunterOf(CombatUnitSpec.Hunter_Marksmanship, petPress(START + 37_560), [
      makeSpellCastEvent(
        "1241871",
        START + 68_230,
        "Player-1-00000002",
        "Ally",
        HUNTER,
        "Hunter",
      ),
    ]);

  it("a pet's press no row took has its own press line", () => {
    expect(linesOf(mm352(), HUNTER)).toEqual([
      "0:37  [YOU] [CD]   Master's Call (pet)",
    ]);
    expect(linesOf(mm352(), "Player-1-00000009")).toEqual([
      "0:37  [TEAM] [CD]   2 (Marksmanship Hunter): Master's Call (pet)",
    ]);
  });

  it("…with its ally after the note, as the press shapes put it", () => {
    const ally = "Player-1-00000002";
    // the hunter's own 1241871 later, as in 352b7bd2 (its kit has that row)
    const mm = hunterOf(
      CombatUnitSpec.Hunter_Marksmanship,
      [makeSpellCastEvent("53271", START + 37_560, ally, "Ally", PET, "Pet")],
      [
        makeSpellCastEvent(
          "1241871",
          START + 68_230,
          ally,
          "Ally",
          HUNTER,
          "Hunter",
        ),
      ],
    );
    expect(linesOf(mm, HUNTER, [{ id: ally }])).toEqual([
      "0:37  [YOU] [CD]   Master's Call (pet) → 1",
    ]);
  });

  it("…and none where a row of the owner's took it (272682)", () => {
    const sv = hunterOf(
      CombatUnitSpec.Hunter_Survival,
      petPress(START + 37_560),
    );
    expect(linesOf(sv, HUNTER)).toEqual([]);
  });
});
