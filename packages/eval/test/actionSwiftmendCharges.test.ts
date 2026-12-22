import { ensureAnalysisData } from "@gladlog/analysis";
import type { IMajorCooldownInfo } from "@gladlog/analysis/src/utils/cooldowns";
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { swiftmendWait } from "../scripts/roundState/actionSwiftmendCharges";

beforeAll(async () => { await ensureAnalysisData(); });
const start = 1797256759739;
const traits = [
  { id1: 82079, id2: 137507, count: 1 },
  { id1: 82060, id2: 103114, count: 1 },
];
function check({ times = [5000, 7000], ms = 7999, info = traits, source = "a",
  rate = "", summon = "", noLine = false, remaining = 7, row = {} as Partial<IMajorCooldownInfo> } = {}) {
  const casts = times.map((t) => makeSpellCastEvent("18562", start + t, "b", "ally", source));
  if (noLine) delete casts[0]!.logLine.lineIndex;
  const grant = makeSpellCastEvent(summon, start + 6000, "dryad", "dryad", "a");
  grant.logLine.event = LogEvent.SPELL_SUMMON;
  const actor = makeUnit("a", {
    spec: CombatUnitSpec.Druid_Restoration, info: { talents: info },
    spellCastEvents: casts,
    actionOut: summon ? [grant] : [],
    auraEvents: rate ? [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, rate, start + 6000, "a", "a", "BUFF")] : [],
  });
  const entry: IMajorCooldownInfo = {
    spellId: "18562", spellName: "Swiftmend", tag: "fixture", charges: 2,
    maxChargesDetected: 2, cooldownSeconds: 12.75, neverUsed: false,
    availableWindows: [], casts: times.map((t) => ({ timeSeconds: t / 1000 })), ...row,
  };
  return swiftmendWait(actor, entry, start, start + ms, remaining, 0.2);
}

it("credits each spend on the running bank and requires both clocks beyond the margin", () => {
  expect(check()).toMatchObject({
    state: "restricted", code: "swiftmend-prefix-estimate",
    refs: expect.arrayContaining(["estimated-wait-ms:3001", "allowance-ms:3000"]),
  });
  expect(check({ ms: 8000 })).toBeUndefined();
  expect(check({ remaining: 3 })).toBeUndefined();
  expect(check({ times: [5000] })).toBeUndefined();
  expect(check({ times: [5000, 7000, 12000], ms: 18499 })).toBeDefined();
  expect(check({ times: [5000, 7000, 12000], ms: 18500 })).toBeUndefined();
  expect(check({ times: [5000, 7000, 40000], ms: 41000 })).toBeUndefined();
  expect(check({ times: [5000, 7000, 7500], ms: 7700 })).toBeUndefined();
  // Real three-spend counterexample to treating only the first press as discounted.
  expect(check({ times: [99810, 102307], ms: 105967 })).toBeUndefined();
});

it("rejects other sources, unpriced rates, malformed talents and inconsistent stock", () => {
  expect(check({ source: "other" })).toBeUndefined();
  expect(check({ times: [5000, 5000] })).toBeUndefined();
  expect(check({ info: traits.slice(1) })).toBeUndefined();
  expect(check({ info: [...traits, { id1: 94591, id2: 117895, count: 1 }] })).toBeUndefined();
  expect(check({ info: [...traits, { id1: 109714, id2: 135972, count: 1 }] })).toBeUndefined();
  for (const rate of ["1264618", "1264911"]) expect(check({ rate })).toBeUndefined();
  expect(check({ row: { charges: 1 } })).toBeUndefined();
  expect(check({ row: { cooldownSeconds: 15 } })).toBeUndefined();
  expect(check({ row: { casts: [{ timeSeconds: 5 }, { timeSeconds: 7, freeRecast: true }] } })).toBeUndefined();
});

it("abandons a prefix even when the earlier success was inside the allowance", () => {
  expect(check({ times: [5000, 7000, 10000], ms: 18000 })).toBeUndefined();
  expect(check({ times: [5000, 7000, 10999], ms: 18000 })).toBeUndefined();
  expect(check({ times: [5000, 7000, 11000], ms: 18000 })).toBeDefined();
  expect(check({ noLine: true })).toBeUndefined();
});

it("vetoes either Dryad summon without relying on a matching aura", () => {
  expect(check({ info: [...traits, { id1: 109712, id2: 135970, count: 1 }] })).toBeUndefined();
  for (const summon of ["1264618", "1264911"]) expect(check({ summon })).toBeUndefined();
  expect(check({ summon: "102693" })).toBeDefined();
});

it("models one charge only when the extra-charge talent is resolved absent", () => {
  const info = traits.slice(1);
  const row = { charges: 1, maxChargesDetected: 1 };
  const sample = { info, row, times: [5000], ms: 12499 };
  expect(check(sample)).toMatchObject({
    state: "restricted", code: "swiftmend-prefix-estimate",
    refs: expect.arrayContaining(["absent-talent:200383", "capacity:1", "estimated-wait-ms:3001"]),
  });
  expect(check({ ...sample, ms: 12500 })).toBeUndefined();
  expect(check({ ...sample, info: traits })).toBeUndefined();
  expect(check({ ...sample, info: [...info, { id1: 0, id2: 0, count: 1 }] })).toBeUndefined();
  expect(check({ ...sample, times: [5000, 15499], ms: 16000 })).toBeUndefined();
  expect(check({ ...sample, times: [5000, 15500], ms: 16000 })).toBeDefined();
});
