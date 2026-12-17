import { ensureAnalysisData } from "@gladlog/analysis";
import type { IMajorCooldownInfo } from "@gladlog/analysis/src/utils/cooldowns";
import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { makeAuraEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { armamentWait } from "../scripts/roundState/actionArmament";

beforeAll(async () => { await ensureAnalysisData(); });
const start = 1797208840749;
const holy = CombatUnitSpec.Paladin_Holy;
const traits = [
  { id1: 81615, id2: 102603, count: 1 },
  { id1: 95236, id2: 117885, count: 1 },
  { id1: 81573, id2: 102556, count: 1 },
];
const reductions = [10, 20, 30, 40, 50].map((atSeconds) => ({ atSeconds, seconds: 15 }));
const spend = { timeSeconds: 5, reductions, cooldownSecondsOverride: 177 };
const entry: IMajorCooldownInfo = {
  spellId: "471195", spellName: "Lay on Hands", tag: "fixture",
  cooldownSeconds: 252, earliestCooldownSeconds: 118.7,
  casts: [spend], maxChargesDetected: 1, charges: 1, neverUsed: false, availableWindows: [],
};
const events = [7, 10, 20, 30, 40, 50].map((s, i) => {
  const event = makeAuraEvent(i === 0 ? LogEvent.SPELL_AURA_APPLIED :
    i === 5 ? LogEvent.SPELL_AURA_REMOVED : LogEvent.SPELL_AURA_REFRESH,
  "432496", start + s * 1000, "a", "a", "BUFF");
  return { ...event, logLine: { ...event.logLine, lineIndex: i + 10 } };
});
function check({ ms = 60000, spec = holy as CombatUnitSpec, info = traits,
  auras = events, row = entry, exact = undefined as number | undefined } = {}) {
  const actor = { ...makeUnit("a"), spec, info: { talents: info }, logStatedStartMs: start,
    auraEvents: auras } as unknown as ICombatUnit;
  return armamentWait(actor, row, start, start + ms, exact ?? 177 - (ms - 5000) / 1000, row.earliestCooldownSeconds!, 0.2);
}

describe("Holy Lay on Hands Armament credits", () => {
  it("requires both shortened clocks and retains all five source rows", () => {
    expect(check()).toMatchObject({
      state: "restricted", code: "armament-prefix-estimate",
      refs: expect.arrayContaining(["L11", "L12", "L13", "L14", "L15", "creditSeconds:75"]),
    });
    expect(check({ ms: 99959 })).toBeDefined();
    expect(check({ ms: 99960 })).toBeUndefined();
  });
  it("also stops at the shortened base when many credits arrive", () => {
    const credits = Array.from({ length: 9 }, (_, i) => ({ atSeconds: 10 + 5 * i, seconds: 15 }));
    const row = { ...entry, casts: [{ ...spend, cooldownSecondsOverride: 117, reductions: credits }] };
    const auras = [events[0]!, ...credits.map(({ atSeconds }, i) => {
      const source = i === 8 ? events[5]! : events[1]!;
      const timestamp = start + 1000 * atSeconds;
      return { ...source, timestamp, logLine: { ...source.logLine, timestamp, lineIndex: 11 + i } };
    })];
    expect(check({ ms: 71599, exact: 50.401, row, auras })).toBeDefined();
    expect(check({ ms: 71600, exact: 50.4, row, auras })).toBeUndefined();
  });
  it("keeps the longer loadout distinct and ignores a later credit outside the prefix", () => {
    const row = { ...entry, cooldownSeconds: 420, earliestCooldownSeconds: 197.8,
      casts: [{ ...spend, cooldownSecondsOverride: 345 }] };
    const info = [traits[0]!, traits[1]!];
    expect(check({ row, info, exact: 290 })?.refs).toContain("base:420");
    expect(check({ row, exact: 290 })).toBeUndefined();
    const timestamp = start + 60001;
    const future = { ...events[5]!, timestamp, logLine: { ...events[5]!.logLine, timestamp, lineIndex: 16 } };
    expect(check({ auras: [...events, future] })).toEqual(check());
    expect(check({ auras: [...events, future], ms: 60002 })).toBeUndefined();
  });
  it("withholds an estimate on mismatched credits, foreign effects or unrelated talents", () => {
    for (const opts of [
      { spec: CombatUnitSpec.Paladin_Retribution }, { info: traits.slice(1) },
      { info: traits.slice(0, 2) }, { auras: events.slice(0, -1) },
      { auras: [...events, { ...events[5]!, srcUnitId: "other" }] },
      { row: { ...entry, charges: 2 } }, { row: { ...entry, casts: [{ ...spend, freeRecast: true }] } },
      { row: { ...entry, rateWindows: [{ fromSeconds: 10, toSeconds: 11, mult: 2 }] } },
      { row: { ...entry, casts: [{ ...spend, reductions: [...reductions].reverse() }] } },
      { exact: 121 }, { exact: 0 },
    ]) expect(check(opts)).toBeUndefined();
  });
});
