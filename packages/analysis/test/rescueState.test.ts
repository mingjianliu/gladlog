import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it, vi } from "vitest";

import { buildRescueState, stasisCastKind } from "../src/utils/rescueState";
import { roundEvidence } from "../src/utils/roundEvidence";
import { roundState } from "../src/utils/roundState";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

function fixture(
  extra: ReturnType<typeof makeSpellCastEvent>[] = [],
  actorOverrides: Parameters<typeof makeUnit>[1] = {},
  otherOverrides: Parameters<typeof makeUnit>[1] = {},
) {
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
    ...actorOverrides,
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
  const other = makeUnit("other", otherOverrides);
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
    actor: priest,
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
  ) as ISpellEvent;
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

function stasisFixture(
  rows: ReturnType<typeof makeSpellCastEvent>[],
  complete = true,
) {
  const aura = (event: LogEvent, spell: string, timestamp: number) =>
    makeAuraEvent(event, spell, timestamp, "priest", "priest", "BUFF");
  const removed = aura(LogEvent.SPELL_AURA_REMOVED, "370562", 3100);
  return fixture(
    [
      ...(complete
        ? [
            logged("366155", 1200, "target"),
            logged("355913", 1850, "target"),
            logged("364343", 2600, "target"),
          ]
        : []),
      ...rows,
    ],
    {
      class: CombatUnitClass.Evoker,
      spec: CombatUnitSpec.Evoker_Preservation,
      auraEvents: [
        ...(complete
          ? [
              aura(LogEvent.SPELL_AURA_APPLIED, "370537", 1100),
              aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 1200),
              aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 1850),
              aura(LogEvent.SPELL_AURA_REMOVED, "370537", 2600),
              aura(LogEvent.SPELL_AURA_APPLIED, "370562", 2600),
            ]
          : []),
        removed,
      ],
    },
  );
}

it.each(["363916", "357170", "370665"])(
  "preserves a real %s inside the Stasis window without surfacing a stored Echo",
  (spell) => {
    const press = logged(spell, 3500, "other");
    const echo = logged("364343", 3900, "target");
    const { api, actor } = stasisFixture([press, echo]);
    for (const mode of ["live", "review"] as const) {
      expect(stasisCastKind(actor, echo, mode)).toBe("replay");
      expect(api.observedTargets("priest", "364343", 2.9, mode)).toEqual([]);
      expect(api.inspect(2.5, mode, "priest", spell, "other")).toMatchObject({
        status: "observed",
        castLine: press.logLine.lineIndex,
      });
    }
  },
);

it("leaves a storable cast uncertain without storage evidence or distinguishable lines", () => {
  const echo = logged("364343", 3900, "target");
  const partial = stasisFixture([echo], false);
  const first = logged("364343", 3900, "target");
  const second = logged("364343", 3900, "other");
  delete first.logLine.lineIndex;
  delete second.logLine.lineIndex;
  const ambiguous = stasisFixture([first, second]);
  for (const mode of ["live", "review"] as const) {
    expect(stasisCastKind(partial.actor, echo, mode)).toBe("uncertain");
    expect(stasisCastKind(ambiguous.actor, second, mode)).toBe("uncertain");
    expect(
      ambiguous.api.observedTargets("priest", "364343", 2.9, mode),
    ).toEqual([]);
  }
});

it("matches replay lines individually and gives live no later casts to reassign a dose", () => {
  const early = logged("366155", 3110, "other");
  const storedTarget = logged("366155", 3350, "target");
  const sameMsOther = logged("366155", 3350, "other");
  const { actor, api } = stasisFixture([early, storedTarget, sameMsOther]);
  expect(stasisCastKind(actor, early, "live")).toBe("replay");
  expect(stasisCastKind(actor, early, "review")).toBe("cast");
  expect(stasisCastKind(actor, storedTarget, "review")).toBe("replay");
  expect(stasisCastKind(actor, sameMsOther, "review")).toBe("cast");
  expect(api.observedTargets("priest", "366155", 2.11, "live")).toEqual([]);
  expect(api.observedTargets("priest", "366155", 2.11, "review")).toEqual([
    "other",
  ]);
  expect(api.observedTargets("priest", "366155", 2.35, "review")).toEqual([
    "other",
  ]);
});

it("reads cooldown at the previous millisecond and exposes an ally effect recipient only for review of that cast", () => {
  const spell = "363916";
  const { combat, replay } = fixture(
    [logged(spell, 2700, "target")],
    { class: CombatUnitClass.Evoker, spec: CombatUnitSpec.Evoker_Preservation },
    {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          spell,
          2701,
          "priest",
          "other",
          "BUFF",
        ),
      ],
    },
  );
  const at = vi.fn(replay.at);
  const api = buildRescueState(combat, { ...replay, at });
  const read = (at: number, mode: "live" | "review") =>
    replay.at(at, mode).canPress("priest", spell, "target").cd?.state;
  for (const mode of ["live", "review"] as const) {
    at.mockClear();
    const result = api.inspect(1.7, mode, "priest", spell, "target");
    expect(result.status).toBe("observed");
    expect(at.mock.calls).toEqual([
      [1.7, mode],
      [1.699, mode],
    ]);
    expect(result.cooldownBefore).toBe(read(1.699, mode) ?? "unknown");
    expect(result.cooldownEvidence.before?.atMs ?? 2699).toBe(2699);
    expect(result.effectTargetId).toBe(mode === "review" ? "other" : null);
  }
  expect(
    api.inspect(1.699, "review", "priest", spell, "target").effectTargetId,
  ).toBeNull();
  expect(
    api.inspect(1.701, "review", "priest", spell, "target").effectTargetId,
  ).toBeNull();
  expect(api.inspect(0, "live", "priest", spell, "target").cooldownBefore).toBe(
    "unknown",
  );
});

it("shows position sources and range disagreement without showing future samples live", () => {
  const spell = "357170";
  const { api } = fixture(
    [logged(spell, 1100, "other"), logged(spell, 2249, "other")],
    { class: CombatUnitClass.Evoker, spec: CombatUnitSpec.Evoker_Preservation },
    {
      advancedActions: [
        makeAdvancedAction(2000, 31, 1),
        makeAdvancedAction(2500, 111, 1),
      ],
    },
  );
  const live = api.inspect(1.249, "live", "priest", spell, "other");
  expect(live.positionEvidence).toMatchObject({
    target: {
      state: "fresh",
      method: "past",
      sampleMs: 2000,
      ageMs: 249,
      samples: [{ ms: 2000 }],
    },
    rawDistance: 30,
    rangeConflict: false,
    rangeReason: null,
    sightReason: "unmapped-arena",
    observedRangeConflict: false,
  });
  const review = api.inspect(1.249, "review", "priest", spell, "other");
  expect(review).toMatchObject({
    outOfRange: false,
    status: "observed",
    positionEvidence: {
      target: {
        state: "fresh",
        method: "interpolated",
        samples: [{ ms: 2000 }, { ms: 2500 }],
      },
      rawDistance: 30,
      rangeConflict: true,
      rangeReason: "position-conflict",
      observedRangeConflict: true,
    },
  });
  const stale = api.inspect(3.3, "live", "priest", spell, "other");
  expect(stale.distance).toBeNull();
  expect(stale.positionEvidence).toMatchObject({
    rangeReason: "stale-position",
    sightReason: "stale-position",
    target: { state: "stale", sampleMs: 2500, ageMs: 1800, point: null },
  });
  const missing = api.inspect(0.25, "live", "priest", spell, "other");
  expect(missing.positionEvidence).toMatchObject({
    rangeReason: "missing-position",
    sightReason: "missing-position",
    target: { state: "missing", sampleMs: null, ageMs: null, point: null },
  });
});

it("reports raw and interpolated sight disagreement at a mapped Nagrand obstacle", () => {
  const { api, combat } = fixture(
    [logged("2061", 2249, "other")],
    {
      advancedActions: [
        makeAdvancedAction(2000, -2050, 6621.5),
        makeAdvancedAction(2500, -2050, 6639),
      ],
    },
    {
      advancedActions: [
        makeAdvancedAction(2000, -2035, 6621.5),
        makeAdvancedAction(2500, -2035, 6639),
      ],
    },
  );
  combat.startInfo.zoneId = "1505";
  expect(api.inspect(1.249, "live", "priest", "2061", "other")).toMatchObject({
    geometry: "sample-obstacle",
    positionEvidence: {
      rawLineOfSight: false,
      interpolatedLineOfSight: null,
      sightConflict: false,
    },
  });
  expect(api.inspect(1.249, "review", "priest", "2061", "other")).toMatchObject(
    {
      status: "observed",
      geometry: "unknown",
      positionEvidence: {
        rawLineOfSight: false,
        interpolatedLineOfSight: true,
        sightConflict: true,
        sightReason: "position-conflict",
        observedSightConflict: true,
      },
    },
  );
});

it("distinguishes an unknown height from unknown range talents and observed-only casts", () => {
  const { api, combat } = fixture(
    [logged("2061", 2500, "other"), logged("47540", 2500, "other")],
    { advancedActions: [makeAdvancedAction(2500, 1285, 1650)] },
    { advancedActions: [makeAdvancedAction(2500, 1285, 1665)] },
  );
  combat.startInfo.zoneId = "572";
  expect(api.inspect(1.5, "live", "priest", "2061", "other")).toMatchObject({
    status: "observed",
    distance: 15,
    upper: null,
    geometry: "unknown",
    positionEvidence: {
      rangeReason: "unknown-range-modifier",
      sightReason: "height-ambiguous",
    },
  });
  expect(api.inspect(1.5, "review", "priest", "47540", "other")).toMatchObject({
    status: "observed",
    nominal: null,
    positionEvidence: {
      rangeReason: "observed-only",
      sightReason: "height-ambiguous",
    },
  });
});

it("cites the actual interpolation endpoint when the nearest raw timestamp has two rows", () => {
  const first = makeAdvancedAction(2000, 10, 1);
  const endpoint = makeAdvancedAction(2000, 20, 1);
  const future = makeAdvancedAction(2500, 30, 1);
  first.logLine.lineIndex = 10;
  endpoint.logLine.lineIndex = 11;
  future.logLine.lineIndex = 30;
  const { api } = fixture(
    [],
    {},
    { advancedActions: [first, endpoint, future] },
  );
  expect(
    api.inspect(1.1, "review", "priest", "2061", "other").positionEvidence,
  ).toMatchObject({
    rawTargetSample: { method: "nearest", sampleLine: 10, point: [10, 1] },
    target: {
      method: "interpolated",
      sampleMs: 2000,
      sampleLine: 11,
      samples: [
        { ms: 2000, line: 11 },
        { ms: 2500, line: 30 },
      ],
      point: [22, 1],
    },
  });
});

it("confirms 0-yard self reach only on the exact single-target cast and its self effect", () => {
  const press = logged("17", 2700, "priest");
  const aura = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    "17",
    2700,
    "priest",
    "priest",
    "BUFF",
  );
  const bare = fixture([press], { advancedActions: [] });
  const witnessed = fixture([press], {
    advancedActions: [],
    auraEvents: [aura],
  });
  const ambiguous = fixture([press, logged("17", 2700, "target")], {
    auraEvents: [aura],
  });
  const laterEffect = fixture([press], {
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "17",
        2701,
        "priest",
        "priest",
        "BUFF",
      ),
    ],
  });
  for (const mode of ["live", "review"] as const) {
    const exact = witnessed.api.inspect(1.7, mode, "priest", "17", "priest");
    expect(exact).toMatchObject({
      status: "observed",
      castLine: press.logLine.lineIndex,
      distance: 0,
      geometry: "self",
      upper: null,
      positionEvidence: { rangeReason: "self-observed", sightReason: null },
    });
    for (const input of [bare, ambiguous, laterEffect]) {
      expect(
        input.api.inspect(1.7, mode, "priest", "17", "priest").positionEvidence
          .rangeReason,
      ).toBe("unknown-range-modifier");
    }
    expect(
      witnessed.api.inspect(1.701, mode, "priest", "17", "priest")
        .positionEvidence.rangeReason,
    ).toBe("unknown-range-modifier");
  }
});

it("separates a logged button's range from target eligibility and the out-of-range verdict", () => {
  const { api } = fixture(
    [logged("1064", 2700, "other")],
    {},
    {
      advancedActions: [makeAdvancedAction(2700, 55, 1)],
    },
  );
  for (const mode of ["live", "review"] as const) {
    const read = (at: number, target = "other") =>
      api.inspect(at, mode, "priest", "1064", target);
    expect(read(1.7)).toMatchObject({
      status: "observed",
      upper: null,
      nominal: null,
      outOfRange: false,
      positionEvidence: {
        rangeReference: { yards: 40, unitTarget: false, mismatch: true },
        observedRangeConflict: false,
      },
    });
    expect(read(1.701).positionEvidence.rangeReference).toBeNull();
    expect(read(1.699).positionEvidence.rangeReference).toBeNull();
    expect(read(1.7, "target").positionEvidence.rangeReference).toBeNull();
  }
});

it("withholds references for ambiguous targets, missing anchors and unknown modifiers", () => {
  const noLine = logged("1064", 2650, "other");
  delete noLine.logLine.lineIndex;
  const { api } = fixture([
    noLine,
    logged("1064", 2700, "other"),
    logged("1064", 2700, "target"),
    logged("47540", 2800, "other"),
  ]);
  for (const [second, id] of [
    [1.65, "1064"],
    [1.7, "1064"],
    [1.8, "47540"],
  ] as const) {
    const result = api.inspect(second, "live", "priest", id, "other");
    expect(result.status).toBe("observed");
    expect(result.positionEvidence.rangeReference).toBeNull();
  }
});

it("reports Healing Wave's direct reference without granting a rescue on a different target", () => {
  const { api } = fixture([logged("77472", 2700, "target", "Healing Wave")]);
  expect(api.inspect(1.7, "live", "priest", "77472", "target")).toMatchObject({
    status: "observed",
    observedOnly: true,
    upper: null,
    positionEvidence: {
      rangeReference: { yards: 40, unitTarget: true, mismatch: false },
    },
  });
  expect(api.inspect(1.7, "live", "priest", "77472", "other")).toMatchObject({
    status: "inapplicable",
    positionEvidence: { rangeReference: null },
  });
});

it.each(["375576", "21562"])(
  "never treats an area or placeholder on %s as a targeted reference",
  (spell) => {
    const { api } = fixture([logged(spell, 2700, "target")]);
    expect(
      api.inspect(1.7, "live", "priest", spell, "target").positionEvidence
        .rangeReference,
    ).toBeNull();
  },
);

it("keeps replay interpolation separate from the live pair and the inspector point", () => {
  const { replay, api } = fixture();
  const live = replay.at(1.25, "live").facts("priest");
  const review = replay.at(1.25, "review").facts("priest");
  expect(review.position.past.point).toEqual([1, 1]);
  expect(review.position.pair().selected).toMatchObject({
    method: "interpolated", point: [2, 1], samples: [{ ms: 2000 }, { ms: 2500 }],
  });
  expect(live.position.pair().selected).toMatchObject({
    method: "past", point: [1, 1], samples: [{ ms: 2000 }],
  });
  for (const mode of ["live", "review"] as const) {
    const at = replay.at(1.25, mode);
    const r = api.inspect(1.25, mode, "priest", "2061", "target");
    expect(r.positionEvidence.actor).toEqual(at.facts("priest").position.pair().selected);
    expect(r.positionEvidence.target).toEqual(at.facts("target").position.pair().selected);
    expect(r.positionEvidence.rawActorSample).toEqual(at.facts("priest").position.pair().raw);
    expect(r.actorSample).toEqual(at.facts("priest").sample);
    expect(at.facts("other").position.past.state).toBe("missing");
  }
});

it("keeps sparse press reads and frame cooldowns aligned on both sides of a cast", () => {
  const id = "363916";
  const { replay } = fixture([logged(id, 2700, "target")], {
    class: CombatUnitClass.Evoker, spec: CombatUnitSpec.Evoker_Preservation,
  });
  for (const mode of ["review", "live"] as const) {
    for (const ms of [2700, 2699, 2701, 1000]) {
      const frame = replay.at((ms - 1000) / 1000, mode);
      const read = replay.cooldownAt("priest", id, ms, mode);
      expect(read).toEqual(frame.facts("priest").cooldown(id));
      expect(read).toEqual(frame.canPress("priest", id, "target").cd);
      if (mode === "live") expect(read?.nextPressMs ?? null).toBeNull();
      if (ms === 2700) expect(read?.pressMs).toBe(ms);
    }
  }
  for (const ms of [999, 1000.5, NaN, 5501])
    expect(() => replay.cooldownAt("priest", id, ms, "live")).toThrow();
  expect(() => replay.cooldownAt("unknown", id, 2700, "review")).toThrow();
});
