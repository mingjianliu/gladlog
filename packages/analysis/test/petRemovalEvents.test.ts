import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { petRemovalEvents } from "../src/utils/enemyDefensives";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => { await ensureAnalysisData(); });

it("宠物成功与对应受益光环必须同时存在，主人按键优先且只列一次", () => {
  const petId = "Pet-1";
  const holder = makeUnit("hunter", {auraEvents: [
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "54216", 25060, petId, "hunter", "BUFF"),
  ]});
  const pet = makeUnit(petId, {ownerId: holder.id, spellCastEvents: [
    makeSpellCastEvent("54216", 25046, holder.id, "Hunter", petId, "Pet"),
  ]});
  const read = (u = pet, end = 30000, recorded: ReturnType<typeof petRemovalEvents> = []) =>
    petRemovalEvents(holder, {startTime: 1000, units: {[petId]:u}}, end, recorded);
  const events = read();
  expect(events).toMatchObject([{spellId:"272682", casterId:petId, petApplied:true, atSeconds:24.046,
    mechanism:{kind:"control removal"}}]);
  expect(read(pet, 30000, events)).toEqual([]);
  expect(read(pet, 30000, [{...events[0]!, casterId:holder.id, petApplied: undefined, spellId:"1241871"}])).toEqual([]);
  expect(read({...pet, ownerId:"other"})).toEqual([]);
  expect(read({...pet, spellCastEvents:[]})).toEqual([]);
  expect(read({...pet, spellCastEvents:pet.spellCastEvents.map(c=>({...c,destUnitId:"other"}))})).toEqual([]);
  expect(read(pet, 25050)).toEqual([]);
});
