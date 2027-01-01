import { CombatUnitClass as Class, LogEvent } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { eradicatePressMs } from "../src/utils/demonHunterEradicate";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 14);
const id = "Player-1";
const removed = (ms: number, dest = id) =>
  makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "1239524", start + ms, id, dest, "BUFF");
const fury = (ms: number, source = id) =>
  makeAuraEvent(LogEvent.SPELL_ENERGIZE, "1261679", start + ms, source, source, "BUFF");
const read = (auras: object[], out: object[], casts: object[] = []) =>
  eradicatePressMs(
    makeUnit(id, {
      class: Class.DemonHunter,
      auraEvents: auras,
      actionOut: out,
      spellCastEvents: casts,
    }),
  ).map((ms) => ms - start);

it("增益被消耗且同时回怒气,就是一次按键", () => {
  expect(read([removed(9000), removed(5000)], [fury(4999), fury(9002)])).toEqual([
    5000, 9000,
  ]);
});

it("没有怒气行、别人的怒气、别人的增益都不算", () => {
  expect(read([removed(5000)], [])).toEqual([]);
  expect(read([removed(5000)], [fury(5000, "Player-2")])).toEqual([]);
  expect(read([removed(5000, "Player-2")], [fury(5000)])).toEqual([]);
});

it("同一刻已有收割成功行,不重复算", () => {
  const reap = makeSpellCastEvent("1226019", start + 5001, "Player-2", "Enemy", id);
  expect(read([removed(5000)], [fury(5000)], [reap])).toEqual([]);
});

it("50 毫秒以外的怒气不配对", () => {
  expect(read([removed(5000)], [fury(5050)])).toEqual([5000]);
  expect(read([removed(5000)], [fury(5051)])).toEqual([]);
});
