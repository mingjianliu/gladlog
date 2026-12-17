import { type ICombatUnit,LogEvent } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { areaReceipt } from "../scripts/roundState/actionAreaReceipt";

const p = { actorId: "a", spellId: "64843", atMs: 1000, line: 10 };
const heal = {
  srcUnitId: "a", destUnitId: "b", timestamp: 1100, spellId: "64844",
  logLine: { lineIndex: 11, event: LogEvent.SPELL_HEAL },
};
const read = (r = heal, until = 1101, duplicate = false) =>
  areaReceipt(p.spellId, {
    id: "a", healOut: [r], spellCastEvents: duplicate ? [{
      srcUnitId: "a", spellId: p.spellId, timestamp: 1050, logLine: { lineIndex: 12 },
    }] : [],
  } as unknown as ICombatUnit, { id: "b" } as ICombatUnit, [p], until);

it("requires a single matching source, child spell and actual ally before the deadline", () => {
  expect(read()).toEqual({
    pressLine: 10, line: 11, atMs: 1100, spellId: "64844", event: "SPELL_HEAL",
  });
  expect(read(heal, 1100)).toBeUndefined();
  expect(read(heal, 1200, true)).toBeUndefined();
  for (const change of [
    { srcUnitId: "x" }, { destUnitId: "x" }, { timestamp: 999 },
    { timestamp: 1101 }, { spellId: "64843" },
    { logLine: { lineIndex: 10, event: LogEvent.SPELL_HEAL } },
    { logLine: { lineIndex: 11, event: LogEvent.SPELL_PERIODIC_HEAL } },
  ]) expect(read({ ...heal, ...change }, 1200)).toBeUndefined();
});

it("accepts a new team buff and excludes a refresh or any unsupported selector", () => {
  const actor = { id: "a", spellCastEvents: [] } as unknown as ICombatUnit;
  const use = (event: LogEvent, spellId = "97462") =>
    areaReceipt(spellId, actor, {
      id: "b", auraEvents: [{ ...heal, spellId: "97463", logLine: { event, lineIndex: 0 } }],
    } as unknown as ICombatUnit, [{ ...p, spellId }], 1101);
  expect(use(LogEvent.SPELL_AURA_APPLIED)?.line).toBe(0);
  expect(use(LogEvent.SPELL_AURA_REFRESH)).toBeUndefined();
  expect(use(LogEvent.SPELL_AURA_APPLIED, "2061")).toBeUndefined();
});
