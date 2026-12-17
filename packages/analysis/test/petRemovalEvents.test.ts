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
  const events = petRemovalEvents(holder, [pet], 0, 30000, []);
  expect(events).toMatchObject([{spellId:"272682", casterId:petId, petApplied:true, atSeconds:25.046}]);
  expect(petRemovalEvents(holder, [pet], 0, 30000, events)).toEqual([]);
  expect(petRemovalEvents(holder, [{...pet, ownerId:"other"}], 0, 30000, [])).toEqual([]);
  expect(petRemovalEvents(holder, [{...pet, spellCastEvents:[]}], 0, 30000, [])).toEqual([]);
  expect(petRemovalEvents(holder, [pet], 0, 25050, [])).toEqual([]);
});
