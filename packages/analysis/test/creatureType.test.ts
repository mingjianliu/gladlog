/**
 * Pipeline T312: the creature-type gate of a control. The hand table is
 * pinned row by row (its evidence is a DB2 description, not a field), the
 * player's type comes off the generated shapeshift table.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import observed from "../src/data/observedSpellIdsGenerated.json";
import { SHAPESHIFT_CREATURE_TYPE_BY_AURA } from "../src/data/shapeshiftCreatureTypeGenerated";
import {
  CONTROL_TARGET_CREATURE_TYPES,
  controlLandsOnCreatureType,
  CREATURE_TYPE,
  creatureTypeName,
  playerCreatureTypeAt,
} from "../src/utils/creatureType";
import { DR_CATEGORY_MAP } from "../src/utils/drAnalysis";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

describe("CONTROL_TARGET_CREATURE_TYPES (T312)", () => {
  it("钉住手工表:灰烬觉醒的昏迷 255941 只对恶魔和亡灵生效", () => {
    // DB2 Spell.Description_lang of the 255937 press (12.1.5): "Demon and
    // Undead enemies are also stunned for $255941d."
    expect([...CONTROL_TARGET_CREATURE_TYPES]).toEqual([
      ["255941", [CREATURE_TYPE.Demon, CREATURE_TYPE.Undead]],
    ]);
  });

  it("表里每个 id 都在语料里出现过,而且是一个有递减类别的控制", () => {
    const seen = new Set((observed as number[]).map(String));
    for (const id of CONTROL_TARGET_CREATURE_TYPES.keys()) {
      expect(seen.has(id), id).toBe(true);
      expect(DR_CATEGORY_MAP[id], id).toBeDefined();
    }
  });

  it("没有限制行的控制对任何类型都生效", () => {
    expect(controlLandsOnCreatureType("255941", CREATURE_TYPE.Humanoid)).toBe(
      false,
    );
    expect(controlLandsOnCreatureType("255941", CREATURE_TYPE.Beast)).toBe(
      false,
    );
    expect(controlLandsOnCreatureType("255941", CREATURE_TYPE.Undead)).toBe(
      true,
    );
    expect(controlLandsOnCreatureType("255941", CREATURE_TYPE.Demon)).toBe(
      true,
    );
    expect(controlLandsOnCreatureType("853", CREATURE_TYPE.Humanoid)).toBe(
      true,
    );
    expect(controlLandsOnCreatureType("853", CREATURE_TYPE.Undead)).toBe(true);
  });

  it("变形光环表:巫妖之躯是亡灵,德鲁伊的动物形态是野兽", () => {
    expect(SHAPESHIFT_CREATURE_TYPE_BY_AURA.get("49039")).toBe(
      CREATURE_TYPE.Undead,
    );
    expect(SHAPESHIFT_CREATURE_TYPE_BY_AURA.get("768")).toBe(
      CREATURE_TYPE.Beast,
    );
    expect(SHAPESHIFT_CREATURE_TYPE_BY_AURA.get("5487")).toBe(
      CREATURE_TYPE.Beast,
    );
    // Demon Hunter Metamorphosis carries no shapeshift effect: not encoded
    // (foreman ruling 2026-11-28); scan5/t312 is the forward check
    expect(SHAPESHIFT_CREATURE_TYPE_BY_AURA.has("162264")).toBe(false);
    expect(SHAPESHIFT_CREATURE_TYPE_BY_AURA.has("187827")).toBe(false);
    expect(creatureTypeName(6)).toBe("Undead");
  });

  it("玩家的生物类型:回合开始名单里的形态也算(codex 85-tk-L8-T312-1 #1)", () => {
    const T0 = 1_000_000;
    const aura = (event: LogEvent, id: string, ms: number) =>
      makeAuraEvent(event, id, T0 + ms, "u", "u", "BUFF");
    // no form: a Humanoid
    expect(playerCreatureTypeAt(makeUnit("u"), T0 + 5_000)).toBe(
      CREATURE_TYPE.Humanoid,
    );
    // Cat Form on the start list, its first row an APPLIED 9.8 s in
    const listed = makeUnit("u", {
      info: { interestingAurasJSON: JSON.stringify(["u", 768, 1]) } as never,
      auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, "768", 9_834)],
    });
    expect(playerCreatureTypeAt(listed, T0)).toBe(CREATURE_TYPE.Beast);
    expect(playerCreatureTypeAt(listed, T0 + 5_000)).toBe(CREATURE_TYPE.Beast);
    // Lichborne: Undead from its application, still in the ms it is removed,
    // a Humanoid after
    const dk = makeUnit("u", {
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "49039", 2_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "49039", 12_000),
      ],
    });
    expect(playerCreatureTypeAt(dk, T0 + 1_999)).toBe(CREATURE_TYPE.Humanoid);
    expect(playerCreatureTypeAt(dk, T0 + 2_000)).toBe(CREATURE_TYPE.Undead);
    expect(playerCreatureTypeAt(dk, T0 + 12_000)).toBe(CREATURE_TYPE.Undead);
    expect(playerCreatureTypeAt(dk, T0 + 12_001)).toBe(CREATURE_TYPE.Humanoid);
    // a Lichborne that runs past its 10 s DB2 length is up to its REMOVED;
    // one whose REMOVED the log never shows is over at that length
    const long = makeUnit("u", {
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "49039", 2_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "49039", 16_000),
      ],
    });
    expect(playerCreatureTypeAt(long, T0 + 15_000)).toBe(CREATURE_TYPE.Undead);
    const lost = makeUnit("u", {
      auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, "49039", 2_000)],
    });
    expect(playerCreatureTypeAt(lost, T0 + 11_000)).toBe(CREATURE_TYPE.Undead);
    expect(playerCreatureTypeAt(lost, T0 + 15_000)).toBe(
      CREATURE_TYPE.Humanoid,
    );
  });
});
