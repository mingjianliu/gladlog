import {
  CombatUnitClass as Class,
  CombatUnitSpec as Spec,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  formCooldownSeconds,
  isPressOutsideForm,
} from "../src/utils/demonHunterFormCooldown";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 14);
const id = "Player-1";
const row = (event: LogEvent, ms: number, line: number, dest = id) => {
  const a = makeAuraEvent(event, "1217607", start + ms, dest, dest, "BUFF");
  a.logLine.lineIndex = line;
  return a;
};
const unit = makeUnit(id, {
  class: Class.DemonHunter,
  spec: Spec.DemonHunter_Devourer,
  auraEvents: [
    row(LogEvent.SPELL_AURA_APPLIED, 1000, 5, "Player-2"),
    row(LogEvent.SPELL_AURA_APPLIED, 5000, 10),
    row(LogEvent.SPELL_AURA_REMOVED, 9000, 20),
  ],
});
const outside = (ms: number, line?: number, spell = "473728") =>
  isPressOutsideForm(unit, spell, { atMs: start + ms, line });

it("只有虚空射线带形态冷却", () => {
  expect(formCooldownSeconds("473728")).toBe(16);
  expect(formCooldownSeconds("1226019")).toBeUndefined();
});

it("别人的形态不算,自己的形态从进到出", () => {
  expect(outside(2000, 7)).toBe(true);
  expect(outside(6000, 12)).toBe(false);
  expect(outside(9500, 25)).toBe(true);
});

it("同一毫秒按行序", () => {
  expect(outside(5000, 9)).toBe(true);
  expect(outside(5000, 11)).toBe(false);
  expect(outside(9000, 19)).toBe(false);
  expect(outside(9000, 21)).toBe(true);
});

it("没有这条规则的技能永远是 false", () => {
  expect(outside(2000, 7, "1226019")).toBe(false);
});
