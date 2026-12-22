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

const stamp = "12/14/2026 01:01:39.983-5  ";
const time = Date.UTC(2026, 11, 14, 6, 1, 39, 983);
const pair = "Player-2,B,0x512,0x0,Player-1,A,0x548,0x0";
const kill = stamp + "PARTY_KILL," + pair;
const hit = stamp + "SPELL_DAMAGE," + pair +
  ",343769,X,0x1,Player-1,0000000000000000,0,600,4036,765,1807,3739,0,0,0,29302,250000,0,264.92,299.75,0,0.7955,344,500,500,30,1,0,0,0,nil,nil,nil,ST";
const unsigned = hit.replace(",30,", ",-1,");
function lethal(lines = ["", hit], since: number | null = time - 10) {
  const id = "Player-1";
  const row = sample(time, 0);
  Object.assign(row, { advancedActorId: id, advancedActorMaxHp: 600 });
  row.logLine.lineIndex = 1;
  const unit = makeUnit(id, { advancedActions: [row] });
  const read = actionLife({ [id]: unit }, () => since, time - 10, lines);
  return { unit, at: (ms = time + 5) => read(ms, [[id, vitalTimeline(unit)(ms)]]) };
}

it("binds a lethal hit only after its timestamp, without waiting for a future death", () => {
  const { at } = lethal();
  expect(at(time).code).toBe("zero-health");
  expect(at(time + 1)).toMatchObject({ state: "restricted", code: "lethal-overkill" });
  expect(lethal([kill, unsigned]).at()).toMatchObject({
    state: "restricted", code: "lethal-party-kill", lethal: { killLine: 0, line: 1, hitMs: time, victim: "Player-1" },
  });
  expect(lethal(["", hit, stamp.replace(".983", ".995") + "UNIT_DIED," + pair]).at()).toEqual(at());
  for (const prior of ["", kill.replace("Player-2", "Player-3"), kill.replace("Player-1", "Player-4"),
    kill.replace(".983", ".982"), kill.replace("PARTY_KILL", "UNIT_DIED")])
    expect(lethal([prior, unsigned]).at().code).toBe("zero-health");
});

it("does not infer from rounded living HP, another unit, a reset or malformed damage", () => {
  for (const bad of [hit.replace(",0,600,", ",1,600,"), hit.replace(",600,", ",0,"),
    hit.replace("Player-1,000", "Player-2,000"), hit.replace("Player-1,A", "Player-4,A"),
    hit.replace("SPELL_DAMAGE", "SPELL_CAST_SUCCESS"), hit.replace(".983", ".982"),
    hit.replace(",30,", ",30x,"), hit.replace(",500,500", ",0,500")])
    expect(lethal(["", bad]).at().code).toBe("zero-health");
  for (const since of [null, time, time + 1]) expect(lethal(undefined, since).at().code).toBe("zero-health");
});

it("vetoes feign, unconsciousness, resurrection, new casts and relisting in the visible prefix", () => {
  for (const kind of ["feign", "unconscious", "resurrect", "cast", "resync"]) {
    const { unit, at } = lethal();
    const e = makeSpellCastEvent(kind === "feign" ? "5384" : "1", time + 2, unit.id, "A", unit.id);
    if (kind === "unconscious") unit.unconsciousRecords = [e.logLine];
    else if (kind === "resurrect") {
      e.logLine.event = "SPELL_RESURRECT";
      unit.actionIn.push(e as typeof unit.actionIn[number]);
    } else if (kind === "resync") {
      e.logLine.event = "SPELL_AURA_APPLIED";
      unit.auraEvents = Array(6).fill(e);
    } else unit.spellCastEvents.push(e as typeof unit.spellCastEvents[number]);
    expect(at(time + 1).state).toBe("restricted");
    expect(at().code, kind).toBe("zero-health");
  }
  const { unit, at } = lethal();
  const recovery = sample(time + 1);
  recovery.advancedActorId = unit.id;
  unit.advancedActions.push(recovery as typeof unit.advancedActions[number]);
  expect(at().state).toBe("supported");
});
