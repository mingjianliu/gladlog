import { describe, expect, it } from "vitest";

import {
  buildTalentInventory,
  compileCooldownModifiers,
  deriveClassFamilies,
  MAX_TRIGGER_HOPS,
  talentClassMapOf,
} from "../../scripts/datagen/lib/talentInventory";

// GH #96 M1 — design D1 fixtures (codex astra R2 ruling 1). Synthetic trees so
// the fixtures do not depend on the real talent map.
const tree = (classId: number, specId: number, spellIds: string[]) => ({
  classId,
  specId,
  classNodes: [{ entries: spellIds.map((spellId) => ({ spellId })) }],
});
const effect = (
  spellId: string,
  id: string,
  extra: Record<string, string> = {},
): Record<string, string> => ({
  ID: id,
  SpellID: spellId,
  EffectIndex: "0",
  Effect: "6",
  EffectAura: "107",
  EffectBasePointsF: "-10000",
  EffectMiscValue_0: "11",
  EffectSpellClassMask_0: "1",
  EffectSpellClassMask_1: "0",
  EffectSpellClassMask_2: "0",
  EffectSpellClassMask_3: "0",
  EffectTriggerSpell: "0",
  ...extra,
});
const target = {
  SpellID: "900001",
  SpellClassSet: "8",
  SpellClassMask_0: "1",
  SpellClassMask_1: "0",
  SpellClassMask_2: "0",
  SpellClassMask_3: "0",
};

describe("talent evidence inventory (GH #96 M1)", () => {
  it("a row reached from two talents is stored once with an edge per talent, and compiles once", () => {
    // talents 800001 and 800002 both trigger carrier 800100, whose row R carries the SpellMod
    const inv = buildTalentInventory({
      talentTrees: [tree(4, 259, ["800001", "800002"])],
      pvpPool: {},
      spellEffectRows: [
        effect("800001", "1", {
          EffectAura: "42",
          EffectTriggerSpell: "800100",
          EffectMiscValue_0: "0",
          EffectSpellClassMask_0: "0",
        }),
        effect("800002", "2", {
          EffectAura: "42",
          EffectTriggerSpell: "800100",
          EffectMiscValue_0: "0",
          EffectSpellClassMask_0: "0",
        }),
        effect("800100", "3"),
      ],
      spellClassOptionsRows: [target],
      spellCategoriesRows: [],
      trackedSpellIds: new Set(["900001"]),
    });
    expect(inv.rows.filter((r) => r.rowId === "3")).toHaveLength(1);
    const reach = inv.edges.filter((e) => e.spellId === "800100");
    expect(reach.map((e) => e.talentSpellId).sort()).toEqual([
      "800001",
      "800002",
    ]);
    expect(reach.every((e) => e.hop === 1)).toBe(true);
    // trigger-reached rows are inventory, not permanent cooldown rules
    expect(compileCooldownModifiers(inv, new Set(["900001"]))).toEqual({});
  });

  it("activation is unknown without duration evidence, whileAura for a finite carrier, passive only when SpellMisc covers it", () => {
    const base = {
      talentTrees: [tree(4, 259, ["800001", "800002", "800003"])],
      pvpPool: {},
      spellEffectRows: [
        effect("800001", "1"),
        effect("800002", "2"),
        effect("800003", "3"),
      ],
      spellClassOptionsRows: [target],
      spellCategoriesRows: [],
    };
    const inv = buildTalentInventory({
      ...base,
      temporarySpellIds: new Set(["800002"]),
      knownDurationSpellIds: new Set(["800002", "800003"]),
    });
    const act = Object.fromEntries(
      inv.rows.map((r) => [r.spellId, r.activation]),
    );
    expect(act).toEqual({
      "800001": "unknown",
      "800002": "whileAura",
      "800003": "passive",
    });
  });

  it("trigger chains longer than MAX_TRIGGER_HOPS are recorded as truncated, not silently cut", () => {
    const chain = ["800001", "800101", "800102", "800103"];
    const rows = chain.map((id, i) =>
      effect(id, String(i + 1), {
        EffectAura: "42",
        EffectMiscValue_0: "0",
        EffectSpellClassMask_0: "0",
        EffectTriggerSpell: chain[i + 1] ?? "0",
      }),
    );
    const inv = buildTalentInventory({
      talentTrees: [tree(4, 259, ["800001"])],
      pvpPool: {},
      spellEffectRows: rows,
      spellClassOptionsRows: [],
      spellCategoriesRows: [],
    });
    expect(Math.max(...inv.edges.map((e) => e.hop))).toBe(MAX_TRIGGER_HOPS);
    expect(inv.meta.truncatedTriggerEdges).toBe(1);
  });

  it("class family is read from DB2 when the class's talent spells carry SpellClassOptions", () => {
    const talentClass = talentClassMapOf(
      [tree(10, 268, ["800001", "800002", "800003"])],
      {},
    );
    const opts = ["800001", "800002", "800003"].map((SpellID) => ({
      SpellID,
      SpellClassSet: "53",
    }));
    expect(deriveClassFamilies(talentClass, opts).derived).toEqual({ 10: 53 });
  });

  it("a SpellMod op code in MiscValue_0 never becomes a charge-category target", () => {
    const inv = buildTalentInventory({
      talentTrees: [tree(4, 259, ["800001"])],
      pvpPool: {},
      spellEffectRows: [effect("800001", "1", { EffectSpellClassMask_0: "0" })],
      spellClassOptionsRows: [],
      spellCategoriesRows: [{ SpellID: "900011", ChargeCategory: "11" }],
    });
    expect(inv.rows[0]!.targets.some((t) => t.via === "chargeCategory")).toBe(
      false,
    );
  });
});

// GH #96 M6 (2026-09-14): SpellMods keyed by SpellCategories.Category (aura 341)
// and by SpellLabel (aura 218 / 219) — Angel's Mercy / Frequent Donor shapes.
describe("category-cooldown and label SpellMods (GH #96 M6)", () => {
  const base = {
    talentTrees: [tree(5, 256, ["810001", "810002", "810003"])],
    pvpPool: {},
    spellClassOptionsRows: [],
    trackedSpellIds: new Set(["19236", "108416", "900002"]),
  };

  it("aura 341 reduces the cooldown of every spell in the SpellCategories Category", () => {
    const inv = buildTalentInventory({
      ...base,
      spellEffectRows: [
        effect("810001", "11", {
          EffectAura: "341",
          EffectMiscValue_0: "671",
          EffectBasePointsF: "-20000",
          EffectSpellClassMask_0: "0",
        }),
      ],
      spellCategoriesRows: [
        {
          SpellID: "19236",
          Category: "671",
          ChargeCategory: "0",
          DifficultyID: "0",
        },
      ],
    });
    expect(compileCooldownModifiers(inv, base.trackedSpellIds)).toEqual({
      "19236": [
        {
          talentSpellId: "810001",
          effect: "reduce_cd",
          value: 20,
          sourceRowId: "11",
        },
      ],
    });
  });

  it("aura 219 op 11 (flat) and aura 218 op 11 (pct) resolve their targets through SpellLabel", () => {
    const inv = buildTalentInventory({
      ...base,
      spellEffectRows: [
        effect("810002", "12", {
          EffectAura: "219",
          EffectMiscValue_0: "11",
          EffectMiscValue_1: "3001",
          EffectBasePointsF: "-15000",
          EffectSpellClassMask_0: "0",
        }),
        effect("810003", "13", {
          EffectAura: "218",
          EffectMiscValue_0: "11",
          EffectMiscValue_1: "3002",
          EffectBasePointsF: "-10",
          EffectSpellClassMask_0: "0",
        }),
      ],
      spellCategoriesRows: [],
      spellLabelRows: [
        { SpellID: "108416", LabelID: "3001" },
        { SpellID: "900002", LabelID: "3002" },
      ],
    });
    const out = compileCooldownModifiers(inv, base.trackedSpellIds);
    expect(out["108416"]).toEqual([
      {
        talentSpellId: "810002",
        effect: "reduce_cd",
        value: 15,
        sourceRowId: "12",
      },
    ]);
    expect(out["900002"]).toEqual([
      {
        talentSpellId: "810003",
        effect: "reduce_cd_pct",
        value: 10,
        sourceRowId: "13",
      },
    ]);
    // a label id or category id is never read as a spell id
    expect(
      inv.rows.flatMap((r) => r.targets).some((t) => t.via === "direct"),
    ).toBe(false);
  });

  it("keeps a positive percentage cooldown increase as a negative reduction", () => {
    const inv = buildTalentInventory({
      ...base,
      spellEffectRows: [
        effect("810003", "13", {
          EffectAura: "218",
          EffectMiscValue_0: "11",
          EffectMiscValue_1: "3002",
          EffectBasePointsF: "10",
          EffectSpellClassMask_0: "0",
        }),
      ],
      spellCategoriesRows: [],
      spellLabelRows: [{ SpellID: "900002", LabelID: "3002" }],
    });
    expect(compileCooldownModifiers(inv, base.trackedSpellIds)["900002"]).toEqual([
      { talentSpellId: "810003", effect: "reduce_cd_pct", value: -10, sourceRowId: "13" },
    ]);
  });

  it("a label row with an op other than 11 compiles no cooldown modifier", () => {
    const inv = buildTalentInventory({
      ...base,
      spellEffectRows: [
        effect("810002", "14", {
          EffectAura: "219",
          EffectMiscValue_0: "1",
          EffectMiscValue_1: "3001",
          EffectBasePointsF: "2000",
          EffectSpellClassMask_0: "0",
        }),
      ],
      spellCategoriesRows: [],
      spellLabelRows: [{ SpellID: "108416", LabelID: "3001" }],
    });
    expect(compileCooldownModifiers(inv, base.trackedSpellIds)).toEqual({});
  });
});

// Triage 2026-09-29 res-readiness F-C20 / G7-P9: an aura-332 override whose
// base points are not a spell (Shamanism 193876 row 301624, value 8) must not
// become a replace_spell — it turned every Bloodlust / Heroism id proc-only.
describe("replace_spell must name a real spell (G7-P9)", () => {
  const inv = {
    meta: { maxTriggerHops: 0, truncatedTriggerEdges: 0 },
    classFamily: {},
    rows: [
      {
        rowId: "301624",
        spellId: "193876",
        effectIndex: 1,
        effect: 6,
        aura: 332,
        misc0: 0,
        basePoints: 8,
        pvpMultiplier: 1,
        schoolMask: 0,
        masks: [0, 64, 0, 0],
        targets: [{ spellId: "204361", via: "mask" as const }],
        activation: "passive" as const,
      },
    ],
    edges: [
      { talentSpellId: "193876", spellId: "193876", hop: 0, path: "pvp" as const, classId: 7 },
    ],
    chargedSpellIds: new Set<string>(),
  };
  it("dropped when the SpellName table has no such spell; kept without the table (synthetic tests)", () => {
    expect(compileCooldownModifiers(inv, new Set(["204361"]), new Set(["204361", "2825"]))).toEqual({});
    expect(compileCooldownModifiers(inv, new Set(["204361"]))["204361"]?.[0]?.effect).toBe("replace_spell");
  });
});

it("extends the Misery amount only for its verified row, never Silence", () => {
  const tracked = new Set(["207684", "202137"]);
  function compile(miseryId: string) {
    const inv = buildTalentInventory({
      talentTrees: [tree(12, 581, ["320418"])],
      pvpPool: {},
      spellClassOptionsRows: [],
      spellCategoriesRows: [
        { SpellID: "207684", ChargeCategory: "1607" },
        { SpellID: "202137", ChargeCategory: "1608" },
      ],
      spellEffectRows: [
        effect("320418", miseryId, {
          EffectAura: "453",
          EffectMiscValue_0: "1607",
          EffectBasePointsF: "-30000",
          EffectSpellClassMask_0: "0",
        }),
        effect("320418", "1279441", {
          EffectIndex: "1",
          EffectAura: "453",
          EffectMiscValue_0: "1608",
          EffectBasePointsF: "-15000",
          EffectSpellClassMask_0: "0",
        }),
      ],
    });
    return compileCooldownModifiers(inv, tracked, undefined, (_, i) =>
      i === 0 ? ["577", "1480"] : ["581"],
    );
  }
  const actual = compile("807466");
  expect(actual["207684"]).toMatchObject([
    { onlySpecIds: ["577", "1480", "581"], value: 30 },
  ]);
  expect(actual["202137"]).toMatchObject([
    { onlySpecIds: ["581"], value: 15 },
  ]);
  expect(compile("999999")["207684"]).toMatchObject([
    { onlySpecIds: ["577", "1480"], value: 30 },
  ]);
});

it("retains fractional SpellEffect base points with either sign", () => {
  const inv = buildTalentInventory({
    talentTrees: [tree(4, 259, ["800001"])],
    pvpPool: {},
    spellEffectRows: ["0.5", "-0.5", "11.60000038147"].map((n, i) =>
      effect("800001", String(i + 1), { EffectBasePointsF: n })),
    spellClassOptionsRows: [target],
    spellCategoriesRows: [],
    trackedSpellIds: new Set(["900001"]),
  });
  expect(inv.rows.map((row) => row.basePoints)).toEqual([0.5, -0.5, 11.60000038147]);
});

it("preserves a charge loss for each category 1627 button", () => {
  const buttons = ["35395", "407480", "1279187"];
  const trackedSpellIds = new Set(buttons);
  const inv = buildTalentInventory({
    talentTrees: [tree(2, 70, ["406646"])],
    pvpPool: {},
    spellEffectRows: [effect("406646", "1073914", {
      EffectAura: "411", EffectBasePointsF: "-1", EffectMiscValue_0: "1627",
      EffectSpellClassMask_0: "0",
    })],
    spellClassOptionsRows: [],
    spellCategoriesRows: buttons.map((SpellID) => ({ SpellID, ChargeCategory: "1627" })),
    trackedSpellIds,
  });
  const compiled = compileCooldownModifiers(inv, trackedSpellIds);
  expect(buttons.map((id) => compiled[id]?.[0]?.value)).toEqual([-1, -1, -1]);
});
