import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { makeReplayCooldown, type RechargeTrace } from "../src/utils/replayCooldown";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);

const start = Date.UTC(2026, 11, 13);
const hunter = "hunter";

function round(variant?: string) {
  const cast = (id: string, at: number, lineIndex: number) => {
    const row = makeSpellCastEvent(id, start + at, "enemy", "enemy", hunter);
    row.logLine.lineIndex = lineIndex;
    return row;
  };
  const aura = (id: string, at: number, lineIndex: number, event = LogEvent.SPELL_AURA_APPLIED) => {
    const row = makeAuraEvent(event, id, start + at, hunter, hunter, "BUFF");
    row.logLine.lineIndex = lineIndex;
    return row;
  };
  const aimed = cast("19434", 8000, 20);
  const gain = aura("1277549", 8000, 23);
  const paid = [cast("257044", 5000, 10), aimed, cast("257044", 12000, 40)];
  const auras = [gain];
  const talents = [{ id1: 104130, id2: 128717, count: 1 }, { id1: 103979, id2: 128401, count: 1 }];
  switch (variant) {
    case "refresh":
      gain.logLine.event = LogEvent.SPELL_AURA_REFRESH;
      break;
    case "immediate-removal":
      auras.push(aura("1277549", 8000, 24, LogEvent.SPELL_AURA_REMOVED));
      break;
    case "duplicate-gain":
      auras.push(aura("1277549", 8000, 24));
      break;
    case "repeat":
      auras.unshift(aura("1277549", 7999, 19));
      break;
    case "foreign":
      gain.srcUnitId = "pet";
      break;
    case "wrong-holder":
      gain.destUnitId = "enemy";
      break;
    case "no-surging":
      talents.shift();
      break;
    case "no-focus":
      talents.pop();
      break;
    case "failed":
      aimed.logLine.event = LogEvent.SPELL_CAST_FAILED;
      break;
    case "not-same-ms":
      aimed.timestamp -= 1;
      aimed.logLine.timestamp -= 1;
      break;
    case "wrong-order":
      aimed.logLine.lineIndex = 24;
      break;
    case "simultaneous-aimed":
      paid.push(cast("19434", 8000, 22));
      break;
    case "same-ms-rapid-fire":
      paid.push(cast("257044", 8000, 24));
      break;
    case "relist":
      auras.push(
        ...Array.from({ length: 5 }, (_, i) => aura(String(900000 + i), 8005, 25 + i)),
      );
      break;
  }
  const unit = makeUnit(hunter, {
    class: CombatUnitClass.Hunter,
    spec: CombatUnitSpec.Hunter_Marksmanship,
    info: { talents, specId: "254", equipment: [], pvpTalents: [] },
    spellCastEvents: paid,
    auraEvents: auras,
  });
  const enemy = makeUnit("enemy");
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { hunter: unit, enemy },
    rawLines: [],
    startInfo: {},
  } as unknown as AtomicArenaCombat;
  const read = makeReplayCooldown(combat, unit, (id) => id === "257044");
  return (ms: number, beforeLine?: number) => {
    let trace: RechargeTrace | undefined;
    const reading = read(start + ms, "live", {
      id: "257044",
      beforeLine,
      record: (audit) => { trace = audit; },
    }).find((r) => r.id === "257044");
    return { reading, trace };
  };
}

it("estimates a witnessed Surging Shots return without granting readiness or changing payments", () => {
  const at = round();
  expect(at(8005).trace?.adjustments).toBeUndefined();
  expect(at(8006, 23).trace?.adjustments).toBeUndefined();
  const result = at(8006, 24);
  expect(result.trace?.adjustments).toMatchObject([
    { source: "391559", kind: "refund", atMs: start + 8000, lines: [20, 23] },
  ]);
  expect(result.trace?.paidMs).toEqual([start + 5000]);
  expect(result.reading?.state).toBe("unknown");
  expect(at(12001).trace?.paidMs).toEqual([start + 5000, start + 12000]);
  expect(at(12001).reading?.state).not.toBe("ready-modeled");
});

it.each([
  "refresh", "repeat", "duplicate-gain", "immediate-removal", "foreign", "wrong-holder", "no-surging", "no-focus", "failed",
  "not-same-ms", "wrong-order", "simultaneous-aimed", "same-ms-rapid-fire", "relist",
])("discards incomplete Surging Shots evidence (%s)", (variant) => {
  expect(round(variant)(8006).trace?.adjustments).toBeUndefined();
});
