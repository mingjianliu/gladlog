import { type AtomicArenaCombat, LogEvent } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildActionReach } from "../scripts/roundState/actionReach";

const options = (spellId: string, targetId = "target") => ({
  actorId: "actor",
  targetId,
  spellId,
});
const position = (actor: string, x: number, ms: number, line: number) => {
  const row = makeAdvancedAction(ms, x, 10);
  return {
    ...row,
    advancedActorId: actor,
    logLine: { ...row.logLine, lineIndex: line },
  };
};

function reader(
  x: number,
  auras: Parameters<typeof makeUnit>[1] = {},
  caster: Parameters<typeof makeUnit>[1] = {},
  sampleMs = 2000,
) {
  const actor = makeUnit("actor", {
    advancedActions: [position("actor", 10, sampleMs, 11)],
    ...caster,
  });
  const target = makeUnit("target", {
    advancedActions: [position("target", x, sampleMs, 12)],
    ...auras,
  });
  const other = makeUnit("other");
  const combat = {
    units: { actor, target, other },
    startTime: 1000,
    endTime: 7000,
    startInfo: { zoneId: "0" },
  } as unknown as AtomicArenaCombat;
  const players = [
    { id: "actor", side: 0 },
    { id: "target", side: 0 },
    { id: "other", side: 1 },
  ] as Parameters<typeof buildActionReach>[1]["players"];
  return buildActionReach(combat, { players });
}

it("checks direct unit targeting and range without inferring line of sight on an unmapped arena", () => {
  expect(reader(25)(options("1044"), 2300)).toMatchObject([
    { key: "target", state: "supported" },
    {
      key: "range",
      state: "supported",
      refs: expect.arrayContaining(["L11", "L12"]),
    },
    { key: "sight", state: "unknown" },
  ]);
  expect(reader(65)(options("1044"), 2300)?.[1]).toMatchObject({
    key: "range",
    state: "unknown",
    code: "sampled-unit-range-over-bound",
  });
  expect(reader(25)(options("1044"), 2300, true)).toBeUndefined();
  expect(reader(25)(options("1044", "other"), 2300)?.[0]).toMatchObject({
    code: "not-friendly",
    state: "restricted",
  });
  expect(reader(25)(options("19236"), 2300)?.[0]).toMatchObject({
    code: "no-friendly-effect",
    state: "restricted",
  });
});

it("withholds future, stale and hitbox-edge evidence", () => {
  for (const [x, sampleMs, ms] of [
    [60, 2400, 2300],
    [60, 2000, 3800],
    [51, 2000, 2300],
  ]) {
    expect(reader(x!, {}, {}, sampleMs)(options("1044"), ms!)?.[1]?.state).toBe(
      "unknown",
    );
  }
});

it("uses an area only as an upper bound and does not infer a ground location", () => {
  expect(reader(35)(options("196718"), 2000)?.[0]).toMatchObject({
    code: "area-upper-bound",
    state: "restricted",
  });
  expect(reader(35)(options("196718"), 2300)?.[0]).toMatchObject({
    code: "area-coverage-unresolved",
    state: "unknown",
  });
  expect(reader(12)(options("196718"), 2300)?.[0]).toMatchObject({
    code: "area-coverage-unresolved",
    state: "unknown",
  });
  expect(reader(20)(options("98008"), 2300)?.[0]).toMatchObject({
    code: "area-coverage-unresolved",
    state: "unknown",
  });
  expect(reader(20)(options("1253593"), 2300)?.[0]).toMatchObject({
    state: "unknown", code: "area-coverage-unresolved", areaGap: "sight-unresolved",
  });
});

it("uses causal Forbearance on the recipient and keeps cast-batch ambiguity", () => {
  const apply = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    "25771",
    2100,
    "actor",
    "target",
  );
  const remove = makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    "25771",
    4200,
    "actor",
    "target",
  );
  const read = reader(15, { auraEvents: [remove, apply] });
  expect(read(options("1022"), 3800)?.[0]).toMatchObject({
    code: "recipient-forbearance",
    state: "restricted",
    refs: expect.arrayContaining([`L${apply.logLine.lineIndex}`]),
  });
  for (const t of [2000, 2100, 2101, 4200, 4500])
    expect(read(options("1022"), t)?.[0]?.code).toBe("direct-friendly-target");
  expect(read(options("1044"), 3800)?.[0]?.state).toBe("supported");
});

it("keeps geometry unresolved during active Spatial Paradox, including its opening batch", () => {
  const apply = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    "406789",
    2100,
    "other",
    "actor",
  );
  const read = reader(65, {}, { auraEvents: [apply] });
  expect(read(options("1044"), 2099)?.[1]?.code).toBe(
    "sampled-unit-range-over-bound",
  );
  expect(read(options("1044"), 2100)?.[1]).toMatchObject({
    code: "range-aura-unresolved",
    state: "unknown",
  });
  expect(read(options("1044"), 2101, true)?.[2]).toMatchObject({
    code: "sight-aura-unresolved",
    state: "unknown",
  });
});

it("holds conflicting coordinates in one batch unresolved", () => {
  const read = reader(45, {
    advancedActions: [
      position("target", 14, 2000, 12),
      position("target", 45, 2000, 13),
    ],
  });
  expect(read(options("196718"), 2000)?.[0]).toMatchObject({
    state: "unknown",
    refs: expect.arrayContaining(["L12", "L13"]),
  });
  expect(read(options("1044"), 2000)?.[1]?.state).toBe("unknown");
});

it("does not reject a talent-granted ally copy using base targeting alone", () => {
  expect(reader(25)(options("363916"), 2300)?.[0]).toMatchObject({
    key: "reach",
    state: "unknown",
    code: "ally-copy-talent",
  });
});

it("holds direct delivery through the removal batch on both geometry paths", () => {
  for (const id of ["33786", "605", "203337"]) {
    const event = (type: LogEvent, ms: number) =>
      makeAuraEvent(type, id, ms, "other", "target");
    const read = reader(25, { auraEvents: [
      event(LogEvent.SPELL_AURA_APPLIED, 1800),
      event(LogEvent.SPELL_AURA_REMOVED, 2100),
    ] });
    const candidate = options("1044");
    expect(read.directGate(candidate, 1799)).toBeUndefined();
    expect(read.directGate(options("1044", "actor"), 1900)).toBeUndefined();
    for (const ms of [1800, 2000, 2100]) {
      for (const gate of [read.directGate(candidate, ms), read(candidate, ms)?.[0]]) {
        expect(gate).toMatchObject({
          key: "target", state: "unknown", code: "unit-recipient-control",
          required: true, refs: expect.arrayContaining(["target@" + ms, "actor@" + ms + "/1044"]),
        });
      }
    }
    expect(read.directGate(candidate, 2101)).toBeUndefined();
    expect(read(candidate, 2101)?.[0]?.state).toBe("supported");
  }
});
