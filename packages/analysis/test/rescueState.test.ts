import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { buildRescueState } from "../src/utils/rescueState";
import { roundEvidence } from "../src/utils/roundEvidence";
import { roundState } from "../src/utils/roundState";
import {
  makeAdvancedAction,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

function fixture(extra: ReturnType<typeof makeSpellCastEvent>[] = []) {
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
    spellCastEvents: [cast, ...extra],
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
  const other = makeUnit("other");
  const enemy = makeUnit("enemy");
  const combat: AtomicArenaCombat = {
    dataType: "ArenaMatch",
    rawLines: [],
    units: { priest, target, other, enemy },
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
  const replay = roundState(combat, [priest, target, other], [enemy]);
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
  expect(api.targets("priest").map((p) => p.id)).toEqual([
    "priest",
    "target",
    "other",
  ]);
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

function logged(spell: string, at: number, target: string, name = spell) {
  return makeSpellCastEvent(
    spell,
    at,
    target,
    target,
    "priest",
    "priest",
    0,
    name,
  );
}

it.each([
  ["47540", "Penance"],
  ["1064", "Chain Heal"],
])(
  "keeps %s as a target-specific observation without adding a modeled rescue skill",
  (id, name) => {
    const press = logged(id, 2700, "target", name);
    const { api, combat, replay } = fixture([
      logged(id, 2600, "enemy", name),
      press,
    ]);
    expect(
      roundEvidence(combat, replay, api).find((row) => row.id === id),
    ).toMatchObject({
      observedOnly: true,
      missing: false,
      observed: true,
      target: "target",
    });
    expect(api.spells("priest", 1.6, "live").some((s) => s.id === id)).toBe(
      false,
    );
    expect(api.inspect(1.6, "review", "priest", id, "enemy").status).toBe(
      "inapplicable",
    );
    expect(api.spells("priest", 1.7, "live")).toContainEqual({
      id,
      name,
      observedOnly: true,
      observedNow: true,
    });
    expect(api.observedTarget("priest", id, 1.7)).toBe("target");
    expect(api.inspect(1.7, "live", "priest", id, "target")).toMatchObject({
      status: "observed",
      nominal: null,
      castLine: press.logLine.lineIndex,
    });
    expect(api.inspect(1.7, "live", "priest", id, "other").status).toBe(
      "inapplicable",
    );
    expect(api.inspect(1.8, "live", "priest", id, "target")).toMatchObject({
      status: "inapplicable",
      lastCast: { ms: 2700 },
    });
    expect(
      api
        .firstDeath(1.8, "review")
        ?.rescuedBy[0]?.options.some((s) => s.id === id),
    ).toBe(false);
  },
);

it("shows multiple same-millisecond targets for selection and preserves matching line identities", () => {
  const a = logged("2061", 2700, "target");
  const b = logged("2061", 2700, "other");
  const c = logged("2061", 2700, "target");
  const { api } = fixture([c, a, b]);
  expect(api.observedTarget("priest", "2061", 1.7)).toBeUndefined();
  expect(api.observedTargets("priest", "2061", 1.7)).toEqual([
    "target",
    "other",
  ]);
  expect(api.inspect(1.7, "live", "priest", "2061", "target")).toMatchObject({
    status: "observed",
    castLine: null,
    castLines: [a.logLine.lineIndex, c.logLine.lineIndex],
  });
  expect(api.inspect(1.7, "live", "priest", "2061", "other")).toMatchObject({
    status: "observed",
    castLine: b.logLine.lineIndex,
    castLines: [b.logLine.lineIndex],
  });
});

it("does not turn the Penance heal effect or a Germination companion into an independent button", () => {
  const { api } = fixture([
    logged("47750", 2750, "target"),
    logged("155777", 2850, "target"),
    logged("774", 2850, "target"),
  ]);
  expect(api.spells("priest", 1.75, "live").some((s) => s.id === "47750")).toBe(
    false,
  );
  expect(api.observedTargets("priest", "774", 1.85)).toEqual([]);
});

it("reconciles only in-round ally successes and preserves the exact log anchor", () => {
  const { combat, replay, api, cast } = fixture([
    makeSpellCastEvent("2061", 900, "target", "target", "priest"),
    makeSpellCastEvent("2061", 2200, "priest", "priest", "priest"),
    makeSpellCastEvent("2061", 2300, "enemy", "enemy", "priest"),
    makeSpellCastEvent("2061", 6000, "target", "target", "priest"),
  ]);
  const rows = roundEvidence(combat, replay, api);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    second: 1.5,
    actor: "priest",
    target: "target",
    line: cast.logLine.lineIndex,
    observed: true,
    healLine: null,
  });
  expect(roundEvidence(combat, replay)).toEqual(rows);
});
