/* eslint-disable @typescript-eslint/no-explicit-any */
// pipeline T254 (user ruling R107, GH #225-A3): silences with a cooldown of
// their own are a control in the kit — the cooldown ledger and, through its
// Control tag, CC USE.
import {
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
} from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { silenceableCastInRun } from "../src/context/ccUse";
import {
  OWN_COOLDOWN_SILENCE_IDS,
  specOwnsCooldownSilence,
} from "../src/data/ownCooldownSilences";
import { isKickSpellId } from "../src/data/spellCategories";
import { ccSpellIds } from "../src/data/spellTags";
import { isControlCast, printsAsControlPress } from "../src/utils/castMissRows";
import { extractMajorCooldowns } from "../src/utils/cooldowns";
import { isSilenceableCast } from "../src/utils/spellMechanics";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const START = 1_700_000_000_000;
const combat = { startTime: START, endTime: START + 120_000 } as any;
const SILENCE = "15487";
const STRANGULATE = "47476";

const ledger = (u: ICombatUnit) => extractMajorCooldowns(u, combat);

describe("silences with a cooldown of their own (T254)", () => {
  it("the set is DB2's: Silence and Strangulate in; riders, kicks and non-silences out", () => {
    expect(OWN_COOLDOWN_SILENCE_IDS.has(SILENCE)).toBe(true);
    expect(OWN_COOLDOWN_SILENCE_IDS.has(STRANGULATE)).toBe(true);
    for (const id of [
      "1330", // Garrote - Silence: rides on Garrote
      "356727", // Spider Venom
      "374776", // Tightening Grasp
      "31935", // Avenger's Shield: a kick
      "217824", // Shield of Virtue's silence: its cast is a kick
      "215652",
      "410126", // Searing Glare
      "410201",
      "23920", // Spell Reflection
    ])
      expect([id, OWN_COOLDOWN_SILENCE_IDS.has(id)]).toEqual([id, false]);
  });

  it("the cooldown line prints them as a control press; a kick or a wall is not one", () => {
    expect(printsAsControlPress(SILENCE)).toBe(true);
    expect(printsAsControlPress(STRANGULATE)).toBe(true);
    expect(printsAsControlPress("118")).toBe(true); // Polymorph
    expect(printsAsControlPress("31935")).toBe(false); // Avenger's Shield
    expect(printsAsControlPress("23920")).toBe(false); // Spell Reflection
    expect(printsAsControlPress("410126")).toBe(isControlCast("410126"));
  });

  it("no member is a kick, and the hard-CC set is untouched", () => {
    for (const id of OWN_COOLDOWN_SILENCE_IDS) {
      expect([id, isKickSpellId(id)]).toEqual([id, false]);
      expect([id, ccSpellIds.has(id)]).toEqual([id, false]);
      expect([id, isControlCast(id)]).toEqual([id, false]);
    }
  });

  it("a priest who pressed Silence has it in the ledger as a control", () => {
    const priest = makeUnit("player-1", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Shadow,
      spellCastEvents: [
        makeSpellCastEvent(SILENCE, START + 20_000, "enemy-1"),
        makeSpellCastEvent(SILENCE, START + 70_000, "enemy-1"),
      ],
    });
    const row = ledger(priest).find((cd) => cd.spellId === SILENCE);
    expect(row?.tag).toBe("Control");
    expect(row?.casts).toHaveLength(2);
  });

  it("Shadow owns Silence by spec: a round with no press still has the row (codex -1 #1)", () => {
    expect(specOwnsCooldownSilence(SILENCE, CombatUnitSpec.Priest_Shadow)).toBe(
      true,
    );
    expect(
      specOwnsCooldownSilence(SILENCE, CombatUnitSpec.Priest_Discipline),
    ).toBe(false);
    expect(
      specOwnsCooldownSilence(STRANGULATE, CombatUnitSpec.DeathKnight_Unholy),
    ).toBe(false);
    const shadow = makeUnit("player-1", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Shadow,
    });
    const row = ledger(shadow).find((cd) => cd.spellId === SILENCE);
    expect(row?.tag).toBe("Control");
    expect(row?.casts).toHaveLength(0);
    const disc = makeUnit("player-1", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
    });
    expect(ledger(disc).some((cd) => cd.spellId === SILENCE)).toBe(false);
  });

  it("a death knight who pressed Strangulate has it too; one who did not has no row", () => {
    const dk = (casts: any[]) =>
      makeUnit("player-1", {
        class: CombatUnitClass.DeathKnight,
        spec: CombatUnitSpec.DeathKnight_Unholy,
        spellCastEvents: casts,
      });
    expect(
      ledger(
        dk([makeSpellCastEvent(STRANGULATE, START + 30_000, "enemy-1")]),
      ).find((cd) => cd.spellId === STRANGULATE)?.tag,
    ).toBe("Control");
    expect(
      ledger(dk([])).some((cd) => OWN_COOLDOWN_SILENCE_IDS.has(cd.spellId)),
    ).toBe(false);
  });

  it("no evidence, no row: an NPC or variant id of the set never enters on its own", () => {
    const mage = makeUnit("player-1", {
      class: CombatUnitClass.Mage,
      spec: CombatUnitSpec.Mage_Frost,
    });
    expect(
      ledger(mage).some((cd) => OWN_COOLDOWN_SILENCE_IDS.has(cd.spellId)),
    ).toBe(false);
  });

  // pipeline T467 (GH #256 Ctx5): the silence's bookmark is tested run by
  // run — the 1215-set's one line offered Strangulate for 0:17–0:21 on a
  // target whose silenceable casts were all in the window's other run
  it("a bookmark run needs a silenceable cast inside its own printed seconds", () => {
    const FLASH_HEAL = "2061";
    expect(isSilenceableCast(FLASH_HEAL)).toBe(true);
    const healer = makeUnit("enemy-1", {
      spellCastEvents: [
        makeSpellCastEvent(FLASH_HEAL, START + 9_400, "enemy-2"),
        makeSpellCastEvent(FLASH_HEAL, START + 21_900, "enemy-2"),
      ],
    });
    expect(silenceableCastInRun(healer, START, 17, 20)).toBe(false);
    // a cast the line's last second renders is inside the span
    expect(silenceableCastInRun(healer, START, 17, 21)).toBe(true);
    expect(silenceableCastInRun(healer, START, 5, 9)).toBe(true);
    expect(silenceableCastInRun(healer, START, 10, 16)).toBe(false);
  });

  // branch review 85-tk-L3-T467-1 #1
  it("a bar begun before the run and kicked inside it was in progress there", () => {
    const FLASH_HEAL = "2061";
    const kicked = makeUnit("enemy-1", {
      castStartEvents: [
        makeSpellCastEvent(FLASH_HEAL, START + 16_800, "enemy-2"),
      ],
      actionIn: [
        {
          logLine: {
            event: LogEvent.SPELL_INTERRUPT,
            timestamp: START + 17_400,
            parameters: [],
          },
          timestamp: START + 17_400,
          spellId: "1766",
          extraSpellId: FLASH_HEAL,
        },
      ],
    } as unknown as Parameters<typeof makeUnit>[1]);
    expect(silenceableCastInRun(kicked, START, 17, 21)).toBe(true);
    expect(silenceableCastInRun(kicked, START, 18, 21)).toBe(false);
  });
});
