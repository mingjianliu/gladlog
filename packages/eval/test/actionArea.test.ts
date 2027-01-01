import { ensureAnalysisData } from "@gladlog/analysis";
import {
  type AtomicArenaCombat,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildActionReach } from "../scripts/roundState/actionReach";
import { buildActorTimeStop } from "../scripts/roundState/actionRecipient";

type Overrides = NonNullable<Parameters<typeof makeUnit>[1]>;
const point = (id: string, yards: number, ms = 3000, y = 6655) => {
  const row = makeAdvancedAction(ms, -2060 + yards, y);
  return {
    ...row,
    advancedActorId: id,
    logLine: { ...row.logLine, lineIndex: id === "a" ? 11 : 12 },
  };
};
function reader(
  yards: number,
  actor: Overrides = {},
  ally: Overrides = {},
  zoneId = "1505",
) {
  const units = {
    a: makeUnit("a", { advancedActions: [point("a", 0)], ...actor }),
    b: makeUnit("b", { advancedActions: [point("b", yards)], ...ally }),
  };
  const combat = {
    startTime: 1000,
    endTime: 7000,
    startInfo: { zoneId },
    units,
  } as unknown as AtomicArenaCombat;
  const players = Object.keys(units).map((id) => ({
    id,
    side: 0,
  })) as Parameters<typeof buildActionReach>[1]["players"];
  const read = buildActionReach(combat, { players });
  return (spellId: string, ms = 3000, liveSkill = false) =>
    read({ actorId: "a", targetId: "b", spellId }, ms, liveSkill);
}
const supported = (result: ReturnType<ReturnType<typeof reader>>) =>
  !!result?.length && result.every((r) => r.state === "supported");

it("uses only the caster footprint, including the actual friendly pulse", () => {
  for (const id of [
    "363534",
    "97462",
    "388615",
    "115310",
    "740",
    "64843",
    "85222",
  ]) {
    expect(reader(39)(id)?.[0]).toMatchObject({
      state: "supported",
      code: "sampled-caster-area",
      refs: expect.arrayContaining(["L11", "L12"]),
    });
    expect(supported(reader(41)(id))).toBe(false);
  }
  expect(reader(11)("132157")?.[0]?.refs).toContain("footprint:281265");
  expect(supported(reader(13)("132157"))).toBe(false);
  expect(reader(5)("53385")).toBeUndefined();
});

it("requires a reachable centre and never uses cast range plus radius as a positive witness", () => {
  for (const [id, range, centre] of [
    ["51052", 30, "ground"],
    ["98008", 40, "ground"],
    ["34861", 40, "ground"],
    ["62618", 40, "ground"],
    ["48438", 40, "ally"],
    ["1253593", 40, "ally"],
  ] as const) {
    expect(reader(range)(id)?.[0]).toMatchObject({
      code: `sampled-${centre}-area`,
      state: "supported",
      reason: expect.stringContaining("application unverified"),
    });
    expect(supported(reader(range + 1)(id))).toBe(false);
  }
  // Downranking near the edge is not evidence of an out-of-range refusal.
  expect(reader(30)("51052", 3250)?.[0]?.state).toBe("unknown");
});

it.each([{ slots: undefined }, { slots: [] }, { slots: ["357419"] }])(
  "uses the fixed Darkness boundary for loadout %j",
  ({ slots: pvpTalents }) => {
    const actor = pvpTalents ? { info: { pvpTalents } } : {};
    const inside = reader(8, actor)("196718")?.[0];
    expect(inside?.state).toBe("supported");
    expect(inside?.refs).not.toContain("talent:357419");
    expect(reader(8.01, actor)("196718")?.[0]).toMatchObject({
      state: "restricted",
      code: "area-upper-bound",
      reason: expect.not.stringContaining("including slack"),
    });
  },
);

it("keeps the footprint separate from Cyclone or Mind Control eligibility", () => {
  for (const id of ["33786", "605"]) {
    const start = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      id,
      2600,
      "other",
      "b",
    );
    const end = makeAuraEvent(
      LogEvent.SPELL_AURA_REMOVED,
      id,
      3100,
      "other",
      "b",
    );
    const read = reader(12, {}, { auraEvents: [start, end] });
    expect(read("363534")).toMatchObject([
      { key: "reach", state: "supported" },
      {
        key: "target",
        state: "unknown",
        refs: expect.arrayContaining([`L${start.logLine.lineIndex}`]),
      },
    ]);
    expect(supported(read("363534", 3100))).toBe(false);
    expect(supported(read("363534", 3101))).toBe(true);
  }
});

it("requires the same paladin's existing Devotion branch for Aura Mastery", () => {
  const aura = (id: string, target: string, source = "a") =>
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      id,
      2100,
      source,
      target,
      "BUFF",
    );
  const self = aura("465", "a"),
    ally = aura("465", "b");
  const direct = { auraEvents: [self] };
  const receiving = { auraEvents: [ally] };
  expect(supported(reader(12, direct, receiving)("31821"))).toBe(true);
  expect(
    supported(
      reader(12, direct, { auraEvents: [aura("465", "b", "other")] })("31821"),
    ),
  ).toBe(false);
  expect(
    supported(
      reader(
        12,
        { auraEvents: [self, aura("317920", "a")] },
        receiving,
      )("31821"),
    ),
  ).toBe(false);
});

it("requires fresh in-round anchors, open mapped sight and an unambiguous batch", () => {
  const id = "363534";
  for (const ms of [900, 1400, 3100]) {
    expect(
      supported(reader(8, {}, { advancedActions: [point("b", 8, ms)] })(id)),
    ).toBe(false);
  }
  expect(supported(reader(8, {}, {}, "0")(id))).toBe(false);
  expect(
    supported(
      reader(
        30,
        { advancedActions: [point("a", 0, 3000, 6623.5)] },
        { advancedActions: [point("b", 30, 3000, 6623.5)] },
      )(id),
    ),
  ).toBe(false);
  expect(
    supported(
      reader(8, {}, { advancedActions: [point("b", 8), point("b", 18)] })(id),
    ),
  ).toBe(false);
  expect(
    supported(
      reader(8, {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "406789",
            3000,
            "other",
            "a",
          ),
        ],
      })(id),
    ),
  ).toBe(false);
});

it("does not read a later position or a future range modifier cast", () => {
  const spec = CombatUnitSpec.Priest_Discipline;
  const past = reader(42, { spec });
  const full = reader(
    42,
    { spec, spellCastEvents: [makeSpellCastEvent("459559", 3100, "a")] },
    { advancedActions: [point("b", 42), point("b", 10, 3100)] },
  );
  expect(supported(past("1253593"))).toBe(false);
  expect(full("1253593")).toEqual(past("1253593"));
});

it("holds a banished recipient open only for the immune control variant", () => {
  for (const [id, eligible] of [
    ["221527", false],
    ["217832", true],
    ["203337", false],
    ["3355", true],
    ["710", false],
    ["642", true],
  ] as const) {
    const applied = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      id,
      2400,
      "other",
      "b",
    );
    const read = reader(12, {}, { auraEvents: [applied] });
    expect(supported(read("48438")), id).toBe(eligible);
  }
});

it("caps a missing Diamond Ice removal and reads Roar only up to application", () => {
  const trap = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    "203337",
    1200,
    "other",
    "b",
  );
  const roar = (ms: number) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "372048", ms, "other", "b");
  const at = 5400;
  const check = (auras: (typeof trap)[]) =>
    reader(
      12,
      { advancedActions: [point("a", 0, at)] },
      { advancedActions: [point("b", 12, at)], auraEvents: auras },
    )("1253593", at);
  expect(supported(check([trap]))).toBe(true);
  expect(supported(check([trap, roar(2000)]))).toBe(true);
  expect(supported(check([roar(1100), trap]))).toBe(false);
});

it("uses the immediate Restoration pulse only with the active Ascendance choice", async () => {
  await ensureAnalysisData();
  const kit = (id2: number) => ({
    spec: CombatUnitSpec.Shaman_Restoration,
    info: { talents: [{ id1: 81032, id2, count: 1 }] },
  });
  const actor = kit(101912);
  expect(reader(20, actor)("114052")?.[0]).toMatchObject({
    code: "sampled-caster-area",
    refs: expect.arrayContaining(["footprint:294020", "active-talent:114052"]),
  });
  expect(supported(reader(21, actor)("114052"))).toBe(false);
  expect(supported(reader(20, actor)("114052", 3001))).toBe(false);
  expect(supported(reader(1, actor)("114052", 4501))).toBe(false);
  for (const invalid of [{}, kit(0), kit(135486), {
    ...actor, info: { talents: [{ id1: 81051, id2: 101937, count: 1 }] },
  }]) expect(supported(reader(10, invalid)("114052"))).toBe(false);
});

it("checks a selected Radiance centre without extending the reach by its splash", async () => {
  await ensureAnalysisData();
  const actor = {
    spec: CombatUnitSpec.Priest_Discipline,
    info: { talents: [{ id1: 82593, id2: 103722, count: 1 }] },
  };
  expect(reader(40, actor)("194509")?.[0]).toMatchObject({
    state: "supported", code: "sampled-ally-area",
    refs: expect.arrayContaining(["active-talent:194509", "L11", "L12"]),
  });
  expect(reader(10, actor)("194509", 3000, true)).toBeUndefined();
  expect(supported(reader(41, actor)("194509"))).toBe(false);
  expect(supported(reader(10)("194509"))).toBe(false);
  expect(supported(reader(10, actor, {}, "0")("194509"))).toBe(false);
  const cc = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "33786", 2950, "other", "b");
  expect(supported(reader(12, actor, { auraEvents: [cc] })("194509"))).toBe(false);
});

it("withholds ally delivery during Time Stop, including the removal batch", () => {
  const event = (kind: LogEvent, ms: number) =>
    makeAuraEvent(kind, "378441", ms, "b", "b", "BUFF");
  const up = event(LogEvent.SPELL_AURA_APPLIED, 1000);
  const off = event(LogEvent.SPELL_AURA_REMOVED, 3100);
  const read = reader(8, {}, { auraEvents: [up, off] });
  expect(read("98008", 3000)).toContainEqual(expect.objectContaining({
    code: "link-redistribution-only", state: "supported",
    refs: expect.arrayContaining(["aura:378441", "L11", "L12", "footprint:98008"]),
  }));
  const banish = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "33786", 2950, "other", "b");
  expect(supported(reader(8, {}, { auraEvents: [up, banish] })("98008"))).toBe(false);
  expect(supported(reader(60, {}, { auraEvents: [up] })("98008"))).toBe(false);
  for (const id of ["363534", "1022", "774"]) {
    expect(read(id, 3000)).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "target", state: "unknown" }),
    ]));
    expect(supported(read(id, 3100))).toBe(false);
    expect(supported(read(id, 3101))).toBe(true);
  }
  const missing = reader(8, { advancedActions: [point("a", 0, 6000)] }, {
    auraEvents: [up], advancedActions: [point("b", 8, 6000)],
  });
  expect(supported(missing("363534", 6000))).toBe(false);
  expect(supported(missing("363534", 6016))).toBe(false);
  expect(supported(missing("363534", 6101))).toBe(true);
});

it("checks the actor's Time Stop independently of the recipient and of enemy controls", () => {
  const event = (kind: LogEvent, ms: number, src = "evo", dst = "a") =>
    makeAuraEvent(kind, "378441", ms, src, dst, "BUFF");
  const open = event(LogEvent.SPELL_AURA_APPLIED, 1000);
  const off = event(LogEvent.SPELL_AURA_REMOVED, 3100);
  const wrong = event(LogEvent.SPELL_AURA_REMOVED, 1700, "other");
  const read = (...auraEvents: ReturnType<typeof event>[]) =>
    buildActorTimeStop(makeUnit("a", { auraEvents }), 100, {});
  const gate = read(off, wrong, open);
  expect(gate.at("358267", 999)).toBeUndefined();
  for (const ms of [1000, 1701, 3099]) {
    expect(gate.at("358267", ms)).toBe(open);
    expect(gate.at("358267", ms)).toEqual(read(open).at("358267", ms));
  }
  expect(gate.at("358267", 3100)).toBeDefined();
  expect(gate.at("358267", 3101)).toBeUndefined();
  expect(gate.at("336126", 2441)).toBeUndefined();
  expect(read(open, off).releases).toEqual([3100]);
  expect(read(open).at("109304", 6016)).toBe(open);
  expect(read(open).at("109304", 6100)).toBe(open);
  expect(read(open).at("109304", 6101)).toBeUndefined();
  expect(read(event(LogEvent.SPELL_AURA_REFRESH, 1010, "a")).at("109304", 1100)).toBeDefined();
  expect(read(event(LogEvent.SPELL_AURA_APPLIED, 500, "a", "b")).at("109304", 1100)).toBeUndefined();
  expect(read(event(LogEvent.SPELL_AURA_APPLIED, 99)).at("109304", 1100)).toBeUndefined();
});

it("separates known footprint gaps from missing models without turning distance into a refusal", () => {
  expect(reader(14)("132157")?.[0]).toMatchObject({
    key: "reach", state: "unknown", code: "area-coverage-unresolved", areaGap: "outside-sampled-centre",
    footprint: { effect: "281265", centre: "caster", radius: 12, distance: 14 },
  });
  expect(reader(11)("132157", 3250)?.[0]?.areaGap).toBe("movement-margin");
  expect(reader(3)("132157", 4501)?.[0]?.areaGap).toBe("stale-position");
  expect(reader(5, {}, {}, "0")("132157")?.[0]?.areaGap).toBe("sight-unresolved");
  expect(reader(5)("31821")?.[0]?.areaGap).toBe("aura-branch");
});

it("separates Divine Storm's talented friendly pulse from its attack and self heal", () => {
  const actor = {
    spec: CombatUnitSpec.Paladin_Retribution,
    info: { talents: [{ id1: 93008, id2: 115239, count: 1 }] },
  };
  expect(reader(11, actor)("53385")?.[0]).toMatchObject({
    code: "sampled-caster-area",
    refs: expect.arrayContaining(["talent:403479", "footprint:403460"]),
  });
  expect(supported(reader(13, actor)("53385"))).toBe(false);
  // An unrelated unpurchased row must neither grant nor invalidate this talent.
  expect(supported(reader(5, { ...actor, info: {
    talents: [...actor.info.talents, { id1: 0, id2: 0, count: 0 }],
  } })("53385"))).toBe(true);
  for (const count of [0, -1, 0.5]) {
    expect(supported(reader(5, { ...actor, info: {
      talents: [{ id1: 93008, id2: 115239, count }],
    } })("53385"))).toBe(false);
  }
  expect(supported(reader(5, { ...actor, spec: CombatUnitSpec.Paladin_Holy })("53385"))).toBe(false);
});

it("uses the cast range for a proposed centre, not the outer splash", () => {
  for (const [id, code] of [["1237885", "sampled-ground-area"], ["399491", "sampled-ally-area"]] as const) {
    expect(reader(39)(id)?.[0]?.code).toBe(code);
    expect(supported(reader(41)(id))).toBe(false);
  }
});

it("attributes Thorn Bloom to its 10 yd friendly pulse, including movement at the edge", () => {
  expect(reader(5)("1237885")?.[0]?.refs).toContain("footprint:1238467");
  expect(reader(5)("1237885", 4499)?.[0]).toMatchObject({
    state: "unknown", areaGap: "movement-margin",
    footprint: { effect: "1238467", radius: 10, cast: 40 },
  });
});

it("lets Holy Nova heal across a pillar without opening other area routes", () => {
  const behind = reader(0,
    { advancedActions: [point("a", 10, 3000, 6623.5)] },
    { advancedActions: [point("b", 21, 3000, 6623.5)] });
  expect(behind("132157")?.[0]).toMatchObject({
    code: "sampled-caster-area-through-obstacle", state: "supported",
    refs: expect.arrayContaining(["L11", "L12", "footprint:281265", "sample-ms:3000/3000"]),
  });
  expect(behind("132157", 3250)?.[0]?.areaGap).toBe("movement-margin");
  for (const id of ["97462", "98008", "51052"])
    expect(behind(id)?.[0]?.areaGap).toBe("sampled-obstacle");
});

import { type IRoundCtx } from "../scripts/scan5/ctx";
import { run as checkExternalReach } from "../scripts/scan5/t171";

it.each([8, 8.01, 9, 11])("checks the Darkness free gap at %d yd", (yards) => {
  const samples = (x: number) =>
    Array.from({ length: 6 }, (_, i) => makeAdvancedAction(1000 + i * 1000, x, 20));
  const owner = makeUnit("a", {
    advancedActions: samples(10),
    info: { pvpTalents: ["357419"] },
  });
  const victim = makeUnit("b", { advancedActions: samples(10 + yards) });
  const violations: string[] = [];
  let checked = 0;
  checkExternalReach({
    start: 1000,
    roundKey: "test",
    menu: "type=external-unused t=5s units=a/b facts={t=5, victim=b, owner=a, external=Darkness, freeGapS=5}",
    byName: new Map([["a", owner], ["b", victim]]),
    bump: () => { checked++; },
    violate: (_key: string, reason: string) => { violations.push(reason); },
  } as unknown as IRoundCtx);
  expect(checked).toBe(1);
  expect(violations).toEqual(yards > 8 ? ["under the reaction allowance"] : []);
});
