import { vitalTimeline } from "@gladlog/analysis/src/utils/roundState";
import { expect, it } from "vitest";

import { makeAdvancedAction, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { actionLife } from "../scripts/roundState/actionLife";

function sample(at: number, hp = 100) {
  const row = makeAdvancedAction(at, 1, 2, 100, hp);
  row.logLine.lineIndex = at;
  row.advancedActorId = "p";
  return row;
}
const read = (rows: ReturnType<typeof sample>[], since: number | null = 0) => {
  const unit = makeUnit("p", { advancedActions: rows });
  function query(at: number) {
    const v = vitalTimeline(unit)(at, "live");
    return { ...actionLife({ p: unit }, () => since, 0)(at, [["p", v]]), hp: v.hp, pos: v.pos };
  }
  return { unit, query };
};

it("never turns a zero before the death record into an available action", () => {
  const { unit, query } = read([sample(10), sample(110, 0)]);
  expect(query(109).state).toBe("supported");
  expect(query(110)).toMatchObject({ state: "unknown", code: "zero-health" });
  expect(query(2000).state).toBe("unknown");
  unit.deathRecords.push({ timestamp: 120, lineIndex: 120 } as typeof unit.deathRecords[number]);
  expect(query(119).state).toBe("unknown");
  expect(query(120).state).toBe("restricted");
});

it("can retain life but never carry stale health or coordinates into a new frame", () => {
  const { query } = read([sample(10), sample(110)]);
  expect(query(2110)).toMatchObject({ state: "supported", code: "life-continuity", hp: null, pos: null });
  expect(query(6110)).toMatchObject({ state: "supported", code: "life-continuity", hp: null });
  expect(query(10111).state).toBe("unknown");
  for (const since of [null, 111])
    expect(read([sample(110)], since).query(2110).state).toBe("unknown");
  const missing = sample(110);
  delete missing.logLine.lineIndex;
  expect(read([missing]).query(2110).state).toBe("unknown");
});

it("does not cross incoming damage, an unconscious interval or resurrection", () => {
  const { unit, query } = read([sample(10), sample(110)]);
  const hit = makeSpellCastEvent("1", 2200, "p", "player", "other");
  unit.damageIn.push({ ...hit, amount: 100 } as typeof unit.damageIn[number]);
  expect(query(2199).state).toBe("supported");
  expect(query(2200).state).toBe("unknown");
  unit.damageIn.length = 0;
  unit.unconsciousRecords = [{ ...hit.logLine, timestamp: 2200, lineIndex: 20 }];
  expect(query(2200).state).toBe("unknown");
  unit.unconsciousRecords = [];
  hit.logLine.event = "SPELL_RESURRECT";
  unit.actionIn.push(hit as typeof unit.actionIn[number]);
  expect(query(2200).state).toBe("unknown");
});
