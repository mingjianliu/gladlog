/**
 * Pipeline T524 (GH #266.1): the acquisition-path predicate that keeps the
 * DiminishType table's creature copies and dead variants out of the
 * cooldown-modifier universe.
 */
import { describe, expect, it } from "vitest";

import {
  obtainableSpellIds,
  unobtainableNominations,
} from "../../scripts/datagen/lib/obtainable";
import { CD_TALENT_MODIFIERS } from "../../src/utils/talentModifiers";

const tables = (
  over: Partial<Parameters<typeof obtainableSpellIds>[0]> = {},
) => ({
  skillLineAbilityRows: [],
  specializationSpellRows: [],
  spellEffectRows: [],
  talentSpellIds: [],
  ...over,
});

describe("obtainableSpellIds — DB2 的每一条获取途径", () => {
  it("技能线教的法术算可获得,SupercedesSpell 和 0 不算", () => {
    const got = obtainableSpellIds(
      tables({
        skillLineAbilityRows: [
          { Spell: "357214", SupercedesSpell: "999" },
          { Spell: "0", SupercedesSpell: "0" },
        ],
      }),
    );
    expect([...got]).toEqual(["357214"]);
  });

  it("专精法术、天赋、触发目标、动作条覆盖光环(332 / 333)的目标都算", () => {
    const got = obtainableSpellIds(
      tables({
        specializationSpellRows: [{ SpecID: "62", SpellID: "11" }],
        talentSpellIds: ["22"],
        spellEffectRows: [
          { EffectTriggerSpell: "33", EffectAura: "0", EffectBasePointsF: "0" },
          {
            EffectTriggerSpell: "0",
            EffectAura: "332",
            EffectBasePointsF: "44",
          },
          {
            EffectTriggerSpell: "0",
            EffectAura: "333",
            EffectBasePointsF: "55.0",
          },
          // another aura's points are a number, not a spell
          {
            EffectTriggerSpell: "0",
            EffectAura: "219",
            EffectBasePointsF: "66",
          },
          {
            EffectTriggerSpell: "0",
            EffectAura: "332",
            EffectBasePointsF: "-120000",
          },
        ],
      }),
    );
    expect([...got].sort()).toEqual(["11", "22", "33", "44", "55"]);
  });
});

describe("unobtainableNominations — 只有 DR 表提名的法术", () => {
  const obtainable = new Set(["357214"]);
  it("别的来源已跟踪的、或 DB2 有获取途径的保留;其余剔除", () => {
    const out = unobtainableNominations(
      ["357214", "461039", "5246"],
      new Set(["5246"]),
      obtainable,
    );
    expect([...out]).toEqual(["461039"]);
  });

  it("没有提名时为空", () => {
    expect(unobtainableNominations([], new Set(), obtainable).size).toBe(0);
  });
});

describe("生成表:Wing Buffet 的两个 id", () => {
  it("种族技能 357214 带 Heavy Wingbeats 的冷却修正;没人学得到的 461039 不在表里", () => {
    expect(
      CD_TALENT_MODIFIERS["357214"]?.some(
        (m) => m.talentSpellId === "368838" && m.effect === "reduce_cd",
      ),
    ).toBe(true);
    expect(CD_TALENT_MODIFIERS["461039"]).toBeUndefined();
  });
});
