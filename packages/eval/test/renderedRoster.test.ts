import { refusedPressesRosterAttr } from "@gladlog/analysis/src/utils/refusedPressVisibility";
import { CombatUnitReaction, CombatUnitSpec } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { renderedRoster } from "../src/quality/renderedRoster";

const owner = '  <unit id="1" name="U1" spec="Holy Priest" role="log owner">';
const enemy = '  <unit id="2" name="U2" spec="Frost Mage" role="enemy">';
const players = [
  {
    name: "U1",
    spec: CombatUnitSpec.Priest_Holy,
    reaction: CombatUnitReaction.Friendly,
  },
  {
    name: "U2",
    spec: CombatUnitSpec.Mage_Frost,
    reaction: CombatUnitReaction.Hostile,
  },
];
describe("renderedRoster", () => {
  it("indexes a complete roster in both directions", () => {
    const roster = renderedRoster([owner, enemy], players, "U1");
    expect(roster.kind).toBe("ok");
    if (roster.kind !== "ok") throw new Error(roster.reason);
    expect(roster.pidName.get("2")).toBe("U2");
    expect(roster.pidByName.get("U1")).toBe("1");
  });
  it.each([
    ["empty", [], "invalid"],
    ["dropped", [owner], "invalid"],
    ["identical duplicate", [owner, enemy, enemy], "conflict"],
    ["duplicate id", [owner, enemy.replace('2" name', '1" name')], "conflict"],
    ["duplicate name", [owner, enemy.replace("U2", "U1")], "conflict"],
    ["malformed", [owner, enemy.replace("id=", "id = ")], "invalid"],
    ["unknown", [owner, enemy.replace("U2", "U3")], "unknown"],
    ["empty spec", [owner, enemy.replace("Frost Mage", "")], "invalid"],
    [
      "wrong spec",
      [owner, enemy.replace("Frost Mage", "Holy Priest")],
      "conflict",
    ],
    ["wrong role", [owner, enemy.replace("enemy", "log owner")], "conflict"],
    ["unknown role", [owner, enemy.replace("enemy", "other")], "invalid"],
  ] as const)("rejects %s before indexing", (_, rows, kind) => {
    const r = renderedRoster(rows, players, "U1");
    expect(r.kind).toBe(kind);
    expect(r).not.toHaveProperty("pidName");
  });
});

it("returns unknown for a missing side or an unregistered specialization", () => {
  for (const patch of [
    { reaction: -1 as CombatUnitReaction },
    { spec: "future" as CombatUnitSpec },
  ]) {
    const r = renderedRoster(
      [owner, enemy],
      [players[0], { ...players[1], ...patch }],
      "U1",
    );
    expect(r.kind).toBe("unknown");
    expect(r).not.toHaveProperty("pidName");
  }
});
it("uses the parsed players even if the round's last namesake is a pet", () => {
  const pet = { ...players[1], pet: true };
  const units = [...players, pet];
  const roster = renderedRoster(
    [owner, enemy],
    units.filter((u) => !("pet" in u)),
    "U1",
  );
  if (roster.kind !== "ok") throw new Error(roster.reason);
  expect(new Map(units.map((u) => [u.name, u])).get("U2")).toBe(pet);
  expect(roster.playerByName.get("U2")).toBe(players[1]);
});

describe("owner refused-press visibility", () => {
  it.each(["yes", "no", "unknown"] as const)(
    "accepts the renderer's %s form",
    (state) => {
      const row = owner.replace(">", refusedPressesRosterAttr(state) + ">");
      expect(renderedRoster([row, enemy], players, "U1").kind).toBe("ok");
    },
  );
  const attr = refusedPressesRosterAttr("no");
  it.each([
    [owner.replace(">", attr + attr + ">"), enemy],
    [owner.replace(">", ' refused_presses="maybe">'), enemy],
    [owner, enemy.replace(">", attr + ">")],
    [owner.replace(">", ' extra="value">'), enemy],
  ])(
    "rejects a duplicate, invalid, misplaced or unexpected attribute",
    (a, b) => {
      expect(renderedRoster([a, b], players, "U1").kind).toBe("invalid");
    },
  );
});
