import {
  type AtomicArenaCombat,
  CombatUnitSpec,
  type ICombatUnit,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  makeHealEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildActionReach } from "../scripts/roundState/actionReach";

const layOnHands = { id1: 81597, id2: 102583, count: 1 };
function read(
  spec: CombatUnitSpec,
  talents: Array<typeof layOnHands | null>,
  healOut: ICombatUnit["healOut"] = [],
) {
  const actor = makeUnit("a", { spec, info: { talents }, healOut });
  const combat = {
    units: { a: actor, b: makeUnit("b") },
    startTime: 1000,
    endTime: 9000,
    startInfo: { zoneId: "0" },
  } as unknown as AtomicArenaCombat;
  const players = ["a", "b"].map((id) => ({ id, side: 0 })) as Parameters<
    typeof buildActionReach
  >[1]["players"];
  const check = buildActionReach(combat, { players });
  return (spellId: string, kind = "heal", targetId = "b", ms = 3000) =>
    check({ actorId: "a", targetId, spellId, kind }, ms)?.find(
      (c) => c.code === "missing-ally-heal-talent",
    );
}

it.each([
  ["53385", CombatUnitSpec.Paladin_Retribution, 93008, 115239, "403479"],
  ["53600", CombatUnitSpec.Paladin_Protection, 103850, 128240, "406468"],
  ["415091", CombatUnitSpec.Paladin_Holy, 103852, 128242, "406468"],
  ["2812", CombatUnitSpec.Paladin_Holy, 103852, 128242, "406468"],
] as const)(
  "gates only the ally heal of %s using the spec's actual passive",
  (spell, spec, id1, id2, talent) => {
    const absent = read(spec, [layOnHands]);
    expect(absent(spell)).toMatchObject({
      key: "target",
      state: "restricted",
      refs: expect.arrayContaining(["absent-talent:" + talent]),
    });
    expect(absent(spell, "defensive")).toBeUndefined();
    expect(absent(spell, "heal", "a")).toBeUndefined();
    expect(absent("633")).toBeUndefined();
    expect(
      read(spec, [layOnHands, { id1, id2, count: 1 }])(spell),
    ).toBeUndefined();
  },
);

it("leaves absent, unresolved and other-spec loadouts open", () => {
  const spec = CombatUnitSpec.Paladin_Retribution;
  for (const talents of [
    [],
    [layOnHands, null],
    [layOnHands, { id1: 9999999, id2: 9999999, count: 1 }],
  ]) {
    expect(read(spec, talents)("53385")).toBeUndefined();
  }
  expect(
    read(CombatUnitSpec.Paladin_Holy, [layOnHands])("53385"),
  ).toBeUndefined();
});

it("vetoes an absence claim only after a conflicting trigger is visible", () => {
  const allyHeal = {
    ...makeHealEvent(3100, "a", 500),
    destUnitId: "b",
    spellId: "403460",
  };
  const ask = read(CombatUnitSpec.Paladin_Retribution, [layOnHands], [
    allyHeal,
  ] as ICombatUnit["healOut"]);
  expect(ask("53385")?.state).toBe("restricted");
  expect(ask("53385", "heal", "b", 3100)).toBeUndefined();
});
