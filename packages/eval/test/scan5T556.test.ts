/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t556 `summonPetTypeWord` (T556, codex 85-tk-L11-T556-1): every label
 * form is read — `'s guardian's X`, `'s guardian — X [`, `X (by …)`,
 * `X (off …)` — and the summon is the one that did (or had) X, by its
 * casts, damage, heals or auras.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { CombatUnitType } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t556";

const ev = (spellName: string) => ({ spellId: "0", spellName });
const owner = { id: "Player-1", name: "Mage" };
const elemental = {
  id: "Creature-0-1-78116",
  name: "Water Elemental",
  ownerId: "Player-1",
  type: CombatUnitType.Pet,
  spellCastEvents: [],
  damageOut: [ev("Waterbolt"), ev("Crackling Tiger Lightning")],
  auraEvents: [{ ...ev("Regrowth"), destUnitId: "Creature-0-1-78116" }],
};
const ghoul = {
  id: "Creature-0-1-26125",
  name: "Ghoul",
  ownerId: "Player-1",
  type: CombatUnitType.Guardian,
  damageOut: [ev("Claw")],
};

function scan(line: string): string[] {
  const kinds: string[] = [];
  run({
    lines: [`0:38  ${line}`],
    units: [owner, elemental, ghoul],
    start: 0,
    unitOfPid: (pid: string) => (pid === "1" ? owner : undefined),
    bump: () => {},
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as any);
  return kinds;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 summonPetTypeWord (T556)", () => {
  it("the `'s X` form stops at the ability's name (codex -1 #2)", () => {
    expect(
      scan(
        "[CC BROKEN] 1(FMage)'s guardian's Waterbolt broke own team's Gouge",
      ),
    ).toEqual(["guardian"]);
  });
  it("the dash form is read (codex -1 #2)", () => {
    expect(
      scan("Top sources: 1(FMage)'s guardian — Waterbolt [Frost] (12k)"),
    ).toEqual(["guardian"]);
  });
  it("an ability only in the damage rows counts (codex -1 #1)", () => {
    expect(
      scan("Gouge broken by 1(FMage)'s guardian's Crackling Tiger Lightning"),
    ).toEqual(["guardian"]);
  });
  it("`(off …)` is the summon that had it (codex -1 #3)", () => {
    expect(scan("Regrowth (off 1(FMage)'s guardian)")).toEqual(["guardian"]);
  });
  it("a Guardian-typed summon is a guardian; `pet` there is wrong", () => {
    expect(scan("Top sources: 1(FMage)'s guardian — Claw [Physical]")).toEqual(
      [],
    );
    expect(scan("Top sources: 1(FMage)'s pet — Claw [Physical]")).toEqual([
      "pet",
    ]);
  });
  it("a label naming nothing a summon did is not read", () => {
    expect(
      scan("Top sources: 1(FMage)'s guardian — Frostbolt [Frost]"),
    ).toEqual([]);
  });
});
