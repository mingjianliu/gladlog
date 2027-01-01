import { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  effectiveCooldownSeconds,
  shortSpellRecoveryMs,
} from "../src/data/spellEffectData";
import { nodeMaps } from "../src/data/talentStrings";
import {
  playerTalentIdSets,
  unitCooldownOf,
  unitStaticConditionalRechargeOf,
} from "../src/utils/cooldowns";
import { hasValidTalentPurchases } from "../src/utils/talents";
import { makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);

const unit = (spec: CombatUnitSpec, nodes?: [number, number][]) =>
  makeUnit("player-1", {
    spec,
    info: {
      talents: nodes?.map(([id1, id2]) => ({ id1, id2, count: 1 })),
      pvpTalents: [],
    },
  });

it("resolves Shadowstep's category from zero and keeps the one-second lock separate", () => {
  const grant: [number, number] = [90695, 112583];
  const sub = unit(CombatUnitSpec.Rogue_Subtlety, [grant, [90728, 112616]]);
  const assassination = unit(CombatUnitSpec.Rogue_Assassination, [grant]);
  const outlaw = unit(CombatUnitSpec.Rogue_Outlaw, [grant]);
  const deathstalker = unit(CombatUnitSpec.Rogue_Assassination, [grant, [95130, 125140]]);
  expect(unitStaticConditionalRechargeOf(sub, "36554")).toEqual({
    categoryId: "1206", maxCharges: 2, rechargeSeconds: 24,
  });
  expect(unitStaticConditionalRechargeOf(assassination, "36554")).toEqual({
    categoryId: "1206", maxCharges: 2, rechargeSeconds: 30,
  });
  expect(unitStaticConditionalRechargeOf(outlaw, "36554")).toBeUndefined();
  expect(unitStaticConditionalRechargeOf(deathstalker, "36554")).toEqual({
    categoryId: "1206", maxCharges: 2, rechargeSeconds: 40,
  });
  expect(shortSpellRecoveryMs("36554")).toBe(1000);
  expect(effectiveCooldownSeconds("36554")).toBeUndefined();
  expect(unitCooldownOf(sub, "36554")).toMatchObject({ charges: 3, cooldownSeconds: 0 });
});

it("prices Shaman's shared static category without granting the temporary button", () => {
  const resto = unit(CombatUnitSpec.Shaman_Restoration, [
    [103590, 127863], [81022, 101900], [81021, 101899], [109388, 135592],
  ]);
  const enh = unit(CombatUnitSpec.Shaman_Enhancement, [[103590, 127863]]);
  expect(unitStaticConditionalRechargeOf(resto, "5394")).toEqual({
    categoryId: "1569", maxCharges: 2, rechargeSeconds: 20,
  });
  expect(unitStaticConditionalRechargeOf(resto, "1267068")).toEqual({
    categoryId: "1569", maxCharges: 2, rechargeSeconds: 20,
  });
  expect(unitStaticConditionalRechargeOf(enh, "5394")).toEqual({
    categoryId: "1569", maxCharges: 1, rechargeSeconds: 30,
  });
  expect(effectiveCooldownSeconds("1267068")).toBeUndefined();
});

it("leaves missing, mismatched and ambiguous loadouts and absent category grants unresolved", () => {
  const grant: [number, number] = [90695, 112583];
  const cases: [CombatUnitSpec, [number, number][] | undefined, string][] = [
    [CombatUnitSpec.Rogue_Subtlety, undefined, "36554"],
    [CombatUnitSpec.None, [grant], "36554"],
    [CombatUnitSpec.Rogue_Subtlety, [grant, [90728, 0]], "36554"],
    [CombatUnitSpec.Rogue_Subtlety, [grant, [999999, 999999]], "36554"],
    [CombatUnitSpec.Rogue_Outlaw, [[95130, 125140]], "36554"],
    [CombatUnitSpec.Shaman_Restoration, [[109388, 135592]], "5394"],
    [CombatUnitSpec.Rogue_Subtlety, [grant], "1271967"],
    [CombatUnitSpec.Rogue_Subtlety, [grant], "1766"],
  ];
  for (const [spec, nodes, spellId] of cases) {
    expect(unitStaticConditionalRechargeOf(unit(spec, nodes), spellId)).toBeUndefined();
  }
});

it("reads ready talent data even if the legacy reader cached the unit while cold", () => {
  const spec = CombatUnitSpec.Rogue_Subtlety;
  const sub = unit(spec, [[90695, 112583], [90728, 112616]]);
  const loaded = nodeMaps[Number(spec)]!;
  delete nodeMaps[Number(spec)];
  try {
    expect(playerTalentIdSets(sub).talentedSpellIds).toBeNull();
    expect(unitStaticConditionalRechargeOf(sub, "36554")).toBeUndefined();
  } finally {
    nodeMaps[Number(spec)] = loaded;
  }
  expect(unitStaticConditionalRechargeOf(sub, "36554")).toEqual({
    categoryId: "1206", maxCharges: 2, rechargeSeconds: 24,
  });
  expect(playerTalentIdSets(sub).talentedSpellIds).toBeNull();
});

it("leaves an all-empty or zero-rank loadout unresolved", () => {
  for (const talents of [[null], [{ id1: 90695, id2: 112583, count: 0 }]]) {
    const sub = makeUnit("player-1", {
      spec: CombatUnitSpec.Rogue_Subtlety,
      info: { talents },
    });
    expect(unitStaticConditionalRechargeOf(sub, "36554")).toBeUndefined();
  }
});


it("distinguishes absent PvP data from a missing relevant PvP modifier", () => {
  const resto = makeUnit("player-1", {
    spec: CombatUnitSpec.Shaman_Restoration,
    info: { talents: [{ id1: 103590, id2: 127863, count: 1 }] },
  });
  expect(unitStaticConditionalRechargeOf(resto, "5394")).toEqual({
    categoryId: "1569", maxCharges: 1, rechargeSeconds: 30,
  });
});

it("can require a readable tiered entry for static modifier pricing", () => {
  const spec = Number(CombatUnitSpec.Shaman_Restoration);
  const tiered = { id1: 110403, id2: 0, count: 1 };
  expect(hasValidTalentPurchases(spec, [tiered])).toBe(false);
  expect(hasValidTalentPurchases(spec, [{ ...tiered, id2: 136975 }])).toBe(true);
});

it("requires a unique purchased entry and a legal rank on each priced loadout", () => {
  const spec = CombatUnitSpec.Rogue_Subtlety;
  const grant = { id1: 90695, id2: 112583, count: 1 };
  const shorter = { id1: 90728, id2: 112616, count: 1 };
  const read = (talents: (typeof grant | null)[]) =>
    unitStaticConditionalRechargeOf(
      makeUnit("player-1", { spec, info: { talents, pvpTalents: [] } }),
      "36554",
    );
  for (const count of [-1, 0.5, 2, NaN, Infinity]) {
    expect(read([{ ...grant, count }, shorter])).toBeUndefined();
    expect(read([grant, { ...shorter, count }])).toBeUndefined();
  }
  expect(read([{ ...grant, id2: 0 }, shorter])).toBeUndefined();
  expect(read([grant, grant])).toBeUndefined();
  expect(read([grant, shorter, { ...shorter, id2: 136808 }])).toBeUndefined();
  expect(read([grant, null])).toBeUndefined();
  const tiered = { id1: 110432, id2: 137063, count: 2 };
  expect(read([grant, tiered, { ...tiered, id2: 137064, count: 1 }]))
    .toMatchObject({ maxCharges: 2, rechargeSeconds: 30 });
  expect(read([grant, tiered, tiered])).toBeUndefined();
  expect(read([grant, { ...tiered, count: 3 }])).toBeUndefined();
});

it("applies the signed Templar Strikes (406646) charge loss from the shipped table", () => {
  const spec = CombatUnitSpec.Paladin_Retribution;
  const templar = unit(spec, [[109374, 115473]]);
  const crusading = unit(spec, [[109374, 136809]]);
  const unknown = unit(spec);
  for (const id of ["35395", "407480", "1279187"]) {
    expect.soft(unitCooldownOf(templar, id)?.charges, id).toBe(1);
    expect.soft(unitCooldownOf(crusading, id)?.charges, id).toBe(2);
    expect.soft(unitCooldownOf(unknown, id)?.charges, id).toBe(2);
  }
});
