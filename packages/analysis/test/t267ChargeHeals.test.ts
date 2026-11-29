/**
 * Pipeline T267 — the two charge heals the model called impossible to
 * re-press:
 *  - Penance: Discipline's passive recovers its charges by haste (DB2 aura
 *    457 on charge category 1230), so it is in the haste-scaled set and no
 *    line prints an exact return for it (T363: the Priest class passive's
 *    aura 416 reaches it for every priest spec too);
 *  - Swiftmend: Renewing Surge takes 15 % off its cooldown (a dummy aura,
 *    the hand row in scripts/datagen/customTalentModifiers.ts).
 */
import { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { CUSTOM_TALENT_MODIFIERS } from "../scripts/datagen/customTalentModifiers";
import manifest from "../src/data/datagen-manifest.json";
import { ensureAnalysisData } from "../src/data/ensure";
import { isHasteScaledCooldown } from "../src/data/hasteScaledCooldowns";
import raw from "../src/data/hasteScaledCooldownsGenerated.json";
import { applyCdModifiers } from "../src/utils/cooldowns";
import { CD_TALENT_MODIFIERS } from "../src/utils/talentModifiers";

const PENANCE = "47540";
const SWIFTMEND = "18562";
const RENEWING_SURGE = "470562";
const PROSPERITY = "200383";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T267 — charges a spec passive recovers by haste (DB2 aura 457)", () => {
  it("Penance for Discipline through its spec passive; the Priest class passive reaches every priest spec (T363)", () => {
    // Discipline's 457 row (category 1230) is a spec-passive row; since T363
    // the Priest class passive 137030's aura 416 row 179714 covers Penance's
    // mask for every priest spec. Holy and Shadow press no Penance in the
    // 605 + 1215 sets, so no line of theirs changes.
    const { meta } = raw as {
      meta: { rows: string[]; classPassiveRows: string[] };
    };
    expect(meta.rows).toContain("869197(137032)");
    expect(meta.classPassiveRows).toContain("179714(137030)");
    for (const spec of [
      CombatUnitSpec.Priest_Discipline,
      CombatUnitSpec.Priest_Holy,
      CombatUnitSpec.Priest_Shadow,
    ])
      expect(isHasteScaledCooldown(PENANCE, spec)).toBe(true);
  });
  it("a row of basePoints 0 counts (Holy's Prayer of Mending) as one of 100 (Retribution's Judgment)", () => {
    expect(isHasteScaledCooldown("33076", CombatUnitSpec.Priest_Holy)).toBe(
      true,
    );
    expect(
      isHasteScaledCooldown("20271", CombatUnitSpec.Paladin_Retribution),
    ).toBe(true);
  });
  it("Swiftmend's charges are not recovered by haste", () => {
    expect(
      isHasteScaledCooldown(SWIFTMEND, CombatUnitSpec.Druid_Restoration),
    ).toBe(false);
  });
  it("a charge category resolves through DB2 SpellCategories; one DB2 gives no spell is listed, not dropped silently (T363)", () => {
    // Preservation's Reversion (category 2010): no other row of the
    // inventory reaches it; SpellCategories does. Category 2298 (Havoc /
    // Vengeance) has no spell in SpellCategories, and the table says so.
    const { meta, bySpec } = raw as {
      meta: { unresolvedChargeCategories: string[] };
      bySpec: Record<string, string[]>;
    };
    expect(bySpec[String(CombatUnitSpec.Evoker_Preservation)]).toContain(
      "366155",
    );
    expect(meta.unresolvedChargeCategories).not.toContain("2010(356810)");
    expect(meta.unresolvedChargeCategories).toContain("2298(212612)");
  });
  it("the manifest counts the table's specs", () => {
    expect(
      (manifest as { artifacts: Record<string, { specs?: number }> }).artifacts[
        "hasteScaledCooldownsGenerated.json"
      ]!.specs,
    ).toBe(Object.keys((raw as { bySpec: object }).bySpec).length);
  });
});

describe("T363 — haste-scaled cooldowns on class passives (GH #219)", () => {
  it("Monk's class passive recovers Rising Sun Kick / Rushing Wind Kick charges by haste (row 1319513, category 1518)", () => {
    const { meta } = raw as { meta: { classPassiveRows: string[] } };
    expect(meta.classPassiveRows).toContain("1319513(137022)");
    for (const spec of [
      CombatUnitSpec.Monk_Mistweaver,
      CombatUnitSpec.Monk_Windwalker,
    ])
      expect(isHasteScaledCooldown("107428", spec)).toBe(true);
    expect(
      isHasteScaledCooldown("467307", CombatUnitSpec.Monk_Mistweaver),
    ).toBe(true);
    // Windwalker's own passive 1258122 takes Rushing Wind Kick's cooldown
    // off whole (row 1305800, aura 218 on label 6424, -100 %; codex
    // 85-claude-b-T363-2 #1)
    expect(
      isHasteScaledCooldown("467307", CombatUnitSpec.Monk_Windwalker),
    ).toBe(false);
    // another class's spec is not reached
    expect(
      isHasteScaledCooldown("467307", CombatUnitSpec.Priest_Discipline),
    ).toBe(false);
  });
  it("Fire Blast (Mage class passive), Kill Command (Hunter), Flurry (newly resolved category 2031)", () => {
    expect(isHasteScaledCooldown("108853", CombatUnitSpec.Mage_Fire)).toBe(
      true,
    );
    expect(
      isHasteScaledCooldown("34026", CombatUnitSpec.Hunter_BeastMastery),
    ).toBe(true);
    expect(isHasteScaledCooldown("44614", CombatUnitSpec.Mage_Frost)).toBe(
      true,
    );
  });
  it("an aura 416 row with basePoints 0 scales too: Fists of Fury for Windwalker (Monk class passive row 179705)", () => {
    const { meta } = raw as { meta: { classPassiveRows: string[] } };
    expect(meta.classPassiveRows).toContain("179705(137022)");
    expect(
      isHasteScaledCooldown("113656", CombatUnitSpec.Monk_Windwalker),
    ).toBe(true);
    expect(
      isHasteScaledCooldown("60103", CombatUnitSpec.Shaman_Enhancement),
    ).toBe(true);
  });
  it("a cooldown the spec's own passive takes away whole is no haste-scaled cooldown: Execute for Protection (Improved Execute 397708, -100 %)", () => {
    const { meta } = raw as { meta: { cooldownRemovedBySpec: string[] } };
    expect(meta.cooldownRemovedBySpec).toContain(
      `${CombatUnitSpec.Warrior_Protection}:163201`,
    );
    expect(
      isHasteScaledCooldown("163201", CombatUnitSpec.Warrior_Protection),
    ).toBe(false);
    // the same -100 % row's mask resolved over the Warrior family's DB2
    // spells, not only the inventory's list (codex 85-claude-b-T363-2 #2)
    expect(
      isHasteScaledCooldown("317349", CombatUnitSpec.Warrior_Protection),
    ).toBe(false);
    // Fury's Execute keeps its haste-scaled cooldown
    expect(isHasteScaledCooldown("5308", CombatUnitSpec.Warrior_Fury)).toBe(
      true,
    );
  });
  it("a spec-passive 416 target with no cooldown or charges has nothing to scale: Temporal Anomaly's absorb 373862 (codex 85-claude-b-T363-2 #3)", () => {
    expect(
      isHasteScaledCooldown("373862", CombatUnitSpec.Evoker_Preservation),
    ).toBe(false);
  });
  it("a spec-passive 416 mask resolves over the class family's DB2 spells: Empowered Void Spear for Devourer (row 1195347; codex 85-claude-b-T363-3 #1)", () => {
    expect(
      isHasteScaledCooldown("1217611", CombatUnitSpec.DemonHunter_Devourer),
    ).toBe(true);
  });
  it("a hunter pet's skill line is no class's: Hunter Pet 34902 is not a source", () => {
    const { meta } = raw as { meta: { classPassiveRows: string[] } };
    expect(meta.classPassiveRows.some((r) => r.endsWith("(34902)"))).toBe(
      false,
    );
  });
  it("a spell no haste row reaches stays out (Swiftmend, Overpower)", () => {
    expect(
      isHasteScaledCooldown(SWIFTMEND, CombatUnitSpec.Druid_Restoration),
    ).toBe(false);
    expect(isHasteScaledCooldown("7384", CombatUnitSpec.Warrior_Arms)).toBe(
      false,
    );
  });
});

describe("T267 — Renewing Surge takes 15 % off Swiftmend", () => {
  it("the generated table carries the hand row", () => {
    const hand = CUSTOM_TALENT_MODIFIERS[SWIFTMEND]!;
    expect(hand).toEqual([
      { talentSpellId: RENEWING_SURGE, effect: "reduce_cd_pct", value: 15 },
    ]);
    expect(CD_TALENT_MODIFIERS[SWIFTMEND]).toContainEqual(hand[0]);
  });
  it("15 s → 12.75 s with the talent, two charges with Prosperity; 15 s without", () => {
    const mods = CD_TALENT_MODIFIERS[SWIFTMEND];
    const spec = { specId: String(CombatUnitSpec.Druid_Restoration) };
    expect(
      applyCdModifiers(
        mods,
        15,
        1,
        new Set([RENEWING_SURGE, PROSPERITY]),
        new Set(),
        spec,
      ),
    ).toEqual({ cooldownSeconds: 12.75, charges: 2 });
    expect(
      applyCdModifiers(mods, 15, 1, new Set([PROSPERITY]), new Set(), spec),
    ).toEqual({ cooldownSeconds: 15, charges: 2 });
  });
});
