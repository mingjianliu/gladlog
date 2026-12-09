/**
 * T549 (GH #268 E1; 3fd27a0e 0:25 / 3:17): a Master's Call the hunter's pet
 * cast as its own 53271, with no 272682 row of the hunter's, is the hunter's
 * press — on `[ENEMY DEF]` (`selfSaveCasts`) and on the friendly ledger.
 */
import { CombatUnitReaction, CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { ENEMY_ONLY_SAVE_IDS } from "../src/data/spellIdLists";
import { SELF_SAVE_IDS, selfSaveCasts } from "../src/utils/enemyDefensives";
import {
  ownerSaveOfPetCast,
  petPressedSaveRows,
} from "../src/utils/petPressedSaves";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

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
      { atSeconds: 25, spellId: "272682", spellName: "Master's Call" },
    ]);
  });
});
