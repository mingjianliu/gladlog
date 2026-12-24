import { type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { prefixCombat } from "../src/actionWindows/actionUnitPrefix";
import { unitCooldownEntry, unitCooldownLedger } from "../src/utils/cooldowns";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const startTime = 1_000_000;
function fight() {
  const actor = makeUnit("p", {
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: ["52174", "446035", "167105", "6552", "20572", "18499", "52174"].map((id, i) =>
      makeSpellCastEvent(id, startTime + 10_000 + 10_000 * i, "", "", "p"),
    ),
  });
  return { startTime, endTime: startTime + 120_000, units: { p: actor } } as unknown as AtomicArenaCombat;
}

it("a one-button prefix query preserves aliases, roster entries and fallback without caching a partial kit", () => {
  const cut = startTime + 70_000;
  const combat = fight();
  const expected = prefixCombat(combat, cut);
  const kit = unitCooldownLedger(expected.units.p!, expected);
  expect(kit.length).toBeGreaterThan(1);
  for (const id of new Set([...kit.map(entry => entry.spellId), "6544", "52174", "119996", "999999999"])) {
    const sample = prefixCombat(structuredClone(combat), cut);
    const actor = sample.units.p!;
    const one = unitCooldownEntry(actor, sample, id, { singleRead: true });
    expect(one, id).toEqual(unitCooldownEntry(expected.units.p!, expected, id));
    if (id === "52174" || id === "6544") expect(one?.casts).toHaveLength(1);
    if (id === "119996") expect(one).toBeDefined();
    if (id === "999999999") expect(one).toBeUndefined();
    expect(unitCooldownLedger(actor, sample)).toEqual(kit);
  }
});
