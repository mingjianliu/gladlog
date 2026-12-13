import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { buildRescueState } from "../src/utils/rescueState";
import { roundState } from "../src/utils/roundState";
import {
  makeAdvancedAction,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

function fixture() {
  const cast = makeSpellCastEvent(
    "2061",
    2500,
    "target",
    "target",
    "priest",
    "priest",
    0,
    "Flash Heal",
  );
  const priest = makeUnit("priest", {
    spec: CombatUnitSpec.Priest_Discipline,
    spellCastEvents: [cast],
    advancedActions: [
      makeAdvancedAction(2000, 1, 1),
      makeAdvancedAction(2500, 3, 1),
    ],
  });
  const target = makeUnit("target", {
    spellCastEvents: [cast],
    advancedActions: [
      makeAdvancedAction(2000, 31, 1),
      makeAdvancedAction(2500, 36, 1),
    ],
    deathRecords: [
      {
        event: LogEvent.UNIT_DIED,
        timestamp: 4000,
        lineIndex: 19,
        parameters: [],
      },
    ],
  });
  const enemy = makeUnit("enemy");
  const combat: AtomicArenaCombat = {
    dataType: "ArenaMatch",
    rawLines: [],
    units: { priest, target, enemy },
    startTime: 1000,
    endTime: 5500,
    startInfo: { bracket: "2v2", zoneId: "unknown", isRanked: true },
    result: CombatResult.Win,
    winningTeamId: null,
    playerTeamId: null,
    playerId: priest.id,
    durationInSeconds: 4.5,
    hasAdvancedLogging: true,
    timezone: "UTC",
    wowVersion: "retail",
  };
  const replay = roundState(combat, [priest, target], [enemy]);
  return {
    replay,
    combat,
    api: buildRescueState(combat, replay),
    cast,
  };
}

it("uses past samples in live mode and only calls the exact explicit target cast observed", () => {
  const { api, cast } = fixture();
  const before = api.inspect(1.25, "live", "priest", "2061", "target");
  expect(before).toMatchObject({
    distance: 30,
    observedMs: null,
    lastCast: null,
    geometry: "unknown",
    status: "unknown",
  });
  expect(api.inspect(1.5, "live", "priest", "2061", "target")).toMatchObject({
    status: "observed",
    distance: 33,
    castLine: cast.logLine.lineIndex,
    observedMs: 2500,
  });
  expect(api.inspect(1.75, "live", "priest", "2061", "target")).toMatchObject({
    status: "unknown",
    observedMs: null,
    lastCast: { ms: 2500 },
  });
  expect(api.targets("priest").map((p) => p.id)).toEqual(["priest", "target"]);
});

it("keeps future death out of live and attaches pre-death rescue evidence in review", () => {
  const { api } = fixture();
  expect(api.firstDeath(1.25, "live")).toBeNull();
  const death = api.firstDeath(1.25, "review");
  expect(death).toMatchObject({
    id: "target",
    ms: 4000,
    checkpoint: 3000,
    line: 19,
  });
  expect(death?.rescuedBy[0]?.options[0]).toMatchObject({
    id: "2061",
    evidence: { lastCast: { ms: 2500 }, observedMs: null },
  });
});

it("suggests the logged friendly target only at the precise time for that spell", () => {
  const { api } = fixture();
  expect(api.observedTarget("priest", "2061", 1.499)).toBeUndefined();
  expect(api.observedTarget("priest", "2061", 1.5)).toBe("target");
  expect(api.observedTarget("priest", "2061", 1.501)).toBeUndefined();
  expect(api.observedTarget("priest", "17", 1.5)).toBeUndefined();
});

it("rejects an incoming spell as evidence of a self cast", () => {
  const frame = fixture().replay.at(1.5);
  expect(frame.canPress("priest", "2061", "target").state).toBe("observed");
  expect(frame.canPress("target", "2061", "target").state).not.toBe("observed");
});

it("keeps a trailing death and fractional out-of-round requests outside rescue", () => {
  const { combat, replay } = fixture();
  const api = buildRescueState(combat, { ...replay, duration: 1.75 });
  expect(api.firstDeath(1.75, "review")).toBeNull();
  expect(() => api.firstDeath(-0.0004, "review")).toThrow(RangeError);
  expect(() => api.spells("priest", 1.7501, "live")).toThrow(RangeError);
});
