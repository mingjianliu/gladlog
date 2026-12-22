import { ensureAnalysisData } from "@gladlog/analysis";
import { CombatUnitPowerType, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";
import { invocationBar } from "../scripts/roundState/actionTriggered";
import { actionHistory } from "../scripts/roundState/alternatives";

beforeAll(() => ensureAnalysisData(), 60000);

function fixture(spell = "188196") {
  const row = (spellId: string, timestamp: number, lineIndex: number, event: LogEvent, cost?: number) => ({
    spellId, timestamp, logLine: { timestamp, lineIndex, event },
    srcUnitId: "Player-1", destUnitId: cost ? "Player-2" : "Player-1",
    powerCosts: cost ? [{ type: CombatUnitPowerType.Mana, cost }] : undefined,
  }) as ISpellEvent;
  const wind = { ...row("466772", 1000, 1, LogEvent.SPELL_AURA_APPLIED), auraType: "BUFF" as const };
  const parent = row("17364", 6659, 2, LogEvent.SPELL_CAST_SUCCESS, 1000);
  const weapon = { ...row("344179", 6659, 3, LogEvent.SPELL_AURA_REFRESH), auraType: "BUFF" as const };
  const bar = row(spell, 6679, 4, LogEvent.SPELL_CAST_START);
  const child = row(spell, 6679, 5, LogEvent.SPELL_CAST_SUCCESS, 500);
  const unit = {
    id: "Player-1", spec: "263", info: { talents: [{ id1: 80949, id2: 101813, count: 1 }] },
    spellCastEvents: [parent, child], castStartEvents: [bar], auraEvents: [wind, weapon],
  } as unknown as ICombatUnit;
  return { unit, child, parent, bar, wind, weapon };
}

it.each(["188196", "188443", "452201"])("retains Stormstrike but not its paired invocation %s", id => {
  const { unit, parent, child, bar } = fixture(id);
  expect(invocationBar(unit, child, [bar])).toBe(bar);
  const history = actionHistory(unit, 0, 9000);
  expect(history.recorded).toEqual([parent, child]);
  expect(history.presses).toEqual([parent]);
  for (const timestamp of [6678, 6677]) {
    const start = { ...bar, timestamp, logLine: { ...bar.logLine, timestamp } };
    expect(invocationBar(unit, child, [start])).toBe(timestamp === 6678 ? start : undefined);
  }
  expect(invocationBar(unit, child, [])).toBeUndefined();
  expect(invocationBar(unit, child, [bar, bar])).toBeUndefined();
  expect(invocationBar(unit, child, [{ ...bar, timestamp: 6678 }])).toBeUndefined();
  expect(invocationBar(unit, { ...child, destUnitId: "Player-3" }, [bar])).toBeUndefined();
});

it("requires the opening talent, actor, cost and both live auras in raw order", () => {
  const { unit, parent, child, bar, wind, weapon } = fixture();
  const check = (overrides: Partial<ICombatUnit>) =>
    invocationBar({ ...unit, ...overrides }, child, [bar]);
  expect(check({ spec: "264" as ICombatUnit["spec"] })).toBeUndefined();
  expect(check({ info: { ...unit.info!, talents: [] } })).toBeUndefined();
  expect(check({ spellCastEvents: [{ ...parent, powerCosts: [] }, child] })).toBeUndefined();
  expect(check({ spellCastEvents: [parent, parent, child] })).toBeUndefined();
  expect(check({ spellCastEvents: [{ ...parent, srcUnitId: "Player-3" }, child] })).toBeUndefined();
  expect(check({ auraEvents: [wind] })).toBeUndefined();
  expect(check({ auraEvents: [weapon] })).toBeUndefined();
  expect(check({ auraEvents: [{ ...wind, logLine: { ...wind.logLine, timestamp: -1321 } }, weapon] })).toBeUndefined();
  const removed = { ...wind, logLine: { ...wind.logLine, event: LogEvent.SPELL_AURA_REMOVED, timestamp: 6679 } };
  expect(check({ auraEvents: [wind, weapon, removed] })).toBeUndefined();
  expect(check({ auraEvents: [wind, weapon, { ...removed, logLine: { ...removed.logLine, lineIndex: 6 } }] })).toBe(bar);
});

it("spends the invoked bar before a later independent instant of the same spell", () => {
  const { unit, child } = fixture();
  const next = { ...child, timestamp: 8500, logLine: { ...child.logLine, timestamp: 8500, lineIndex: 6 } };
  const read = buildActionGcd({ ...unit, spellCastEvents: [...unit.spellCastEvents, next],
    healOut: [], actionIn: [], advancedActions: [] }, 0, 12000, []);
  expect(read("188196", 6689, 0).refs).toContain("Player-1@6659/17364");
  expect(read("188196", 8510, 0)).toMatchObject({
    state: "unknown", refs: expect.arrayContaining(["Player-1@8500/188196", "L6"]),
  });
  expect(actionHistory(unit, 5000, 9000).presses).toContain(child);
});
