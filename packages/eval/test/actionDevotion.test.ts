import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildActionReach } from "../scripts/roundState/actionReach";

const time = "11/30/2026 20:10:00.000-8";
const start = parseRawTimestamp(time)!;
const actor = "Player-1";
const ally = "Player-2";
const self = actor + ",465,1";
const roster = (id: string, auras: string, side = "0") =>
  `${time}  COMBATANT_INFO,${id},${side},${"0,".repeat(25)}65,[],(),[],[${auras}],0,0`;
const gate = time + "  ARENA_MATCH_START,1505,42,3v3,0";
const opening = [gate, roster(actor, self), roster(ally, self)];
const event = (
  id: string,
  when: number,
  kind = LogEvent.SPELL_AURA_REMOVED,
  spell = "465",
  source = actor,
) => makeAuraEvent(kind, spell, start + when, source, id, "BUFF");

function evaluate({
  rawLines = opening,
  thirdAuras,
  thirdSpec = CombatUnitSpec.Paladin_Holy,
  auras = [],
  targetAuras = [],
  extended = false,
  yards = 12,
  age = 0,
  ms = 2000,
  y = 6655,
}: {
  rawLines?: string[];
  thirdAuras?: ReturnType<typeof event>[];
  thirdSpec?: CombatUnitSpec;
  auras?: ReturnType<typeof event>[];
  targetAuras?: ReturnType<typeof event>[];
  extended?: boolean;
  yards?: number;
  age?: number;
  ms?: number;
  y?: number;
} = {}) {
  const unit = (id: string, offset: number, auraEvents: typeof auras) => {
    const point = makeAdvancedAction(
      start + ms - (id === ally ? age : 0),
      -2060 + offset,
      y,
    );
    return makeUnit(id, {
      spec: CombatUnitSpec.Paladin_Holy,
      info: {
        teamId: "0",
        pvpTalents: extended && id === actor ? ["199324"] : [],
      },
      auraEvents,
      advancedActions: [
        {
          ...point,
          advancedActorId: id,
          logLine: { ...point.logLine, lineIndex: id === actor ? 11 : 12 },
        },
      ],
    });
  };
  const combat = {
    rawLines,
    units: {
      ...(thirdAuras ? {
        "Player-3": makeUnit("Player-3", {
          spec: thirdSpec, info: { teamId: "0" }, auraEvents: thirdAuras,
        }),
      } : {}),
      [actor]: unit(actor, 0, auras),
      [ally]: unit(ally, yards, targetAuras),
    },
    startInfo: { zoneId: "1505" },
    startTime: start,
    endTime: start + 20000,
  } as unknown as AtomicArenaCombat;
  const players = [actor, ally, ...(thirdAuras ? ["Player-3"] : [])].map((id) => ({ id, side: 0 })) as Parameters<
    typeof buildActionReach
  >[1]["players"];
  return buildActionReach(combat, { players })(
    { actorId: actor, targetId: ally, spellId: "31821" },
    start + ms,
  )?.[0];
}

it("requires the paladin's own opening aura and a source-qualified recipient", () => {
  expect(evaluate()).toMatchObject({
    state: "supported",
    refs: expect.arrayContaining([
      "L11",
      "L12",
      "roster-relative-line:2",
      "ally-relative-line:3:" + ally,
    ]),
  });
  for (const rawLines of [
    [gate, roster(actor, self)],
    [gate, roster(actor, ""), roster(ally, self)],
    [gate, roster(actor, self), roster(ally, "Player-3,465")],
    [gate, roster(actor, self), roster(ally, self + ",Player-3,465,1")],
    [gate, roster(actor, self), roster(ally, self, "1")],
    [gate, roster(actor, self + ",Player-1,317920,1"), roster(ally, self)],
  ])
    expect(evaluate({ rawLines })).toMatchObject({ state: "unknown", areaGap: "aura-branch" });
  expect(evaluate({ ms: 0 })).toMatchObject({ state: "unknown", areaGap: "aura-branch" });
  expect(
    evaluate({
      ms: 9000,
      rawLines: [
        ...opening,
        "11/30/2026 20:10:08.000-8  SPELL_DAMAGE,Player-1",
      ],
    }),
  ).toMatchObject({ state: "unknown", areaGap: "aura-branch" });
});

it("does not equate an opening aura with present footprint coverage", () => {
  expect(evaluate({ yards: 45, extended: true })?.state).toBe("supported");
  expect(evaluate({ yards: 45 })?.state).not.toBe("supported");
  for (const scenario of [
    { yards: 41 },
    { yards: 39, age: 500 },
    { age: 1501 },
    { yards: 30, y: 6623.5 },
  ])
    expect(evaluate(scenario)?.state).not.toBe("supported");
});

it("never revives a removed or replaced aura and never uses future evidence", () => {
  expect(evaluate({ auras: [event(actor, 1500)] })).toMatchObject({ state: "unknown", areaGap: "aura-branch" });
  for (const targetAuras of [
    [event(ally, 1500)],
    [event(ally, 1400, LogEvent.SPELL_AURA_APPLIED, "317920")],
    [event(ally, 2000)],
    [event(ally, 1500, LogEvent.SPELL_AURA_REFRESH, "465", "Player-3")],
    [event(ally, 2000, LogEvent.SPELL_AURA_REFRESH)],
  ])
    expect(evaluate({ targetAuras })).toMatchObject({ state: "unknown", areaGap: "aura-branch" });
  for (const spell of ["317920", "32223", "465"])
    expect(
      evaluate({
        auras: [
          event(actor, 1000, LogEvent.SPELL_AURA_APPLIED, spell),
          event(actor, 1450, LogEvent.SPELL_AURA_REMOVED, spell),
          event(actor, 1500, LogEvent.SPELL_AURA_APPLIED),
        ],
      }),
    ).toMatchObject({ state: "unknown", areaGap: "aura-branch" });
  expect(evaluate({ targetAuras: [event(ally, 2100)] })).toEqual(evaluate());
  const rawLines = [gate, roster(actor, self), roster(ally, "")];
  const apply = (ms: number) => event(ally, ms, LogEvent.SPELL_AURA_APPLIED);
  expect(evaluate({ rawLines, targetAuras: [apply(2100)] })).toMatchObject({ state: "unknown", areaGap: "aura-branch" });
  expect(evaluate({ rawLines, targetAuras: [apply(1600)] })?.state).toBe(
    "supported",
  );
});

it("separates a teammate's Concentration from the caster's own Devotion", () => {
  const apply = LogEvent.SPELL_AURA_APPLIED;
  const own = event(actor, 100, apply);
  const received = event(ally, 120, apply);
  const concentration = event(actor, 110, apply, "317920", ally);
  const source = event(ally, 105, apply, "317920", ally);
  const auras = [own, concentration];
  const targetAuras = [source, received];
  expect(evaluate({ auras, targetAuras })).toMatchObject({
    state: "supported",
    refs: expect.arrayContaining([own, received, concentration, source].map((a) => "L" + a.logLine.lineIndex)),
  });
  for (const args of [
    { auras: [concentration] },
    { auras: [own, event(actor, 110, apply, "317920")] },
    { auras: [...auras, event(actor, 2000, apply, "317920")] },
    { targetAuras: [source] },
    { targetAuras: [received] },
    { targetAuras: [received, event(ally, 2000, apply, "317920", ally)] },
    { targetAuras: [...targetAuras, event(ally, 500, LogEvent.SPELL_AURA_REMOVED, "317920", ally)] },
    { rawLines: [gate, roster(actor, self), roster(ally, self, "1")] },
    { yards: 55 },
  ]) expect(evaluate({ auras, targetAuras, ...args })?.state).not.toBe("supported");
});

it("allows a batched external aura from a third Paladin but not a late source", () => {
  const third = "Player-3";
  const apply = LogEvent.SPELL_AURA_APPLIED;
  const check = (at: number, received = 105, thirdSpec = CombatUnitSpec.Paladin_Holy) =>
    evaluate({
      rawLines: [...opening, roster(third, "")],
      auras: [event(actor, 100, apply), event(actor, received, apply, "317920", third)],
      targetAuras: [event(ally, 110, apply)],
      thirdAuras: [event(third, at, apply, "317920", third)],
      thirdSpec,
    });
  expect(check(107)).toMatchObject({
    state: "supported",
    refs: expect.arrayContaining(["concentration-relative-line:4:" + third, "ally-relative-line:3:" + ally]),
  });
  expect(check(110)?.state).toBe("supported");
  expect(check(111)?.state).not.toBe("supported");
  expect(check(1999, 2000)?.state).not.toBe("supported");
  expect(check(100, 105, CombatUnitSpec.Priest_Discipline)?.state).not.toBe("supported");
});

it("uses two distinct opening sources only with reciprocal same-side evidence", () => {
  const third = "Player-3";
  const both = self + "," + third + ",465,1";
  const rawLines = [gate, roster(actor, both), roster(ally, both), roster(third, both)];
  const setup = { rawLines, thirdAuras: [] };
  expect(evaluate(setup)).toMatchObject({
    state: "supported",
    refs: expect.arrayContaining(["roster-relative-line:2", "ally-relative-line:3:" + ally,
      "teammate-relative-line:4:" + third]),
  });
  for (const args of [
    { rawLines: rawLines.slice(0, 3) },
    { rawLines: [...rawLines.slice(0, 3), roster(third, both, "1")] },
    { rawLines: [...rawLines.slice(0, 3), roster(third, self)] },
    { rawLines: [gate, roster(actor, both), roster(ally, self), roster(third, both)] },
    { rawLines: rawLines.map((r) => r.replaceAll(third, actor)) },
    { rawLines: [...rawLines.slice(0, 3), roster(third, both + "," + third + ",317920,1")] },
    { thirdSpec: CombatUnitSpec.Priest_Discipline },
    { thirdAuras: [event(third, 1500, LogEvent.SPELL_AURA_REMOVED, "465", third)] },
    { targetAuras: [event(ally, 1500)] },
    { auras: [event(actor, 2000)] },
    { yards: 55 },
  ]) expect(evaluate({ ...setup, ...args })?.state).not.toBe("supported");
  expect(evaluate({ ...setup, thirdAuras: [event(third, 2001)] })).toEqual(evaluate(setup));
});
