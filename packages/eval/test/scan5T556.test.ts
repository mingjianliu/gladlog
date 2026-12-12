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
  damageOut: [
    ev("Waterbolt"),
    ev("Crackling Tiger Lightning"),
    ev("Fire Blast"),
    ev("Axe Toss"),
  ],
  auraEvents: [
    { ...ev("Regrowth"), destUnitId: "Creature-0-1-78116" },
    {
      ...ev("Chi Cocoon"),
      destUnitId: "Creature-0-1-78116",
      logLine: { event: "SPELL_AURA_REMOVED", timestamp: 32_532 },
    },
    {
      ...ev("Master of the Glaive"),
      destUnitId: "Creature-0-1-78116",
      logLine: { event: "SPELL_AURA_REMOVED", timestamp: 43_100 },
    },
  ],
};
const earth = {
  id: "Creature-0-1-61056",
  name: "Primal Earth Elemental",
  ownerId: "Player-1",
  type: CombatUnitType.Guardian,
  auraEvents: [
    {
      ...ev("Chi Cocoon"),
      destUnitId: "Creature-0-1-61056",
      logLine: { event: "SPELL_AURA_REMOVED", timestamp: 32_532 },
    },
  ],
};
const ghoul = {
  id: "Creature-0-1-26125",
  name: "Ghoul",
  ownerId: "Player-1",
  type: CombatUnitType.Guardian,
  damageOut: [ev("Claw")],
};

const phoenix = {
  id: "Creature-0-1-0000",
  name: "Arcane Phoenix",
  ownerId: "Player-1",
  type: CombatUnitType.Guardian,
  actionOut: [ev("Spellsteal")],
};

function scan(line: string, at = "0:38"): string[] {
  return scanFull(line, at).map((v) => v.kind);
}
function scanFull(
  line: string,
  at = "0:38",
): Array<{ kind: string; ms: number }> {
  const out: Array<{ kind: string; ms: number }> = [];
  run({
    lines: [`${at}  ${line}`],
    units: [owner, elemental, earth, ghoul, phoenix],
    start: 0,
    unitOfPid: (pid: string) => (pid === "1" ? owner : undefined),
    bump: () => {},
    violate: (_c: string, kind: string, ms: number) => out.push({ kind, ms }),
  } as any);
  return out;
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
  it("the [MINOR DISPELS] `LABEL: X` form is read (B293 review)", () => {
    expect(
      scan(
        "[MINOR DISPELS]   1(AMage)'s pet: Spellsteal (passive) (low-priority, folded)",
      ),
    ).toEqual(["pet"]);
    expect(
      scan(
        "[MINOR DISPELS]   1(AMage)'s guardian: Spellsteal (passive) x2 (low-priority, folded)",
      ),
    ).toEqual([]);
  });
  it("a label naming nothing a summon did is not read", () => {
    expect(
      scan("Top sources: 1(FMage)'s guardian — Frostbolt [Frost]"),
    ).toEqual([]);
  });
  it("a Grounding Totem annotation and `(by …; cast …)` are read (codex -1b #2)", () => {
    expect(
      scan(
        "[YOU] [CD]   Grounding Totem [ABSORBED: Fire Blast (1(FMage)'s guardian), Lava Burst (1(FMage))]",
      ),
    ).toEqual(["guardian"]);
    expect(
      scan(
        "[CC ON ENEMY]   4(FMage) ← Axe Toss (by 1(FMage)'s guardian; cast 0:35) (2s)",
      ),
    ).toEqual(["guardian"]);
  });
  it("a name with several lowercase words, at its folded entry's time (codex -1b #3, #4)", () => {
    expect(
      scanFull(
        "[MINOR DISPELS]   2(Hunter): Master's Call ×2 (0:43 Master of the Glaive (off 1(FMage)'s guardian)) (folded)",
        "0:22",
      ),
    ).toEqual([{ kind: "guardian", ms: 43_000 }]);
  });
  it("two summons lost the aura in one second: one guardian label is right (codex -1b #1)", () => {
    const line = (labels: string) =>
      `[MINOR DISPELS]   3(Evoker): Arcane Torrent ×1 (0:32 ${labels})`;
    expect(
      scan(
        line(
          "Chi Cocoon (off 1(FMage)'s guardian)、Chi Cocoon (off 1(FMage)'s guardian)",
        ),
        "0:10",
      ),
    ).toEqual(["guardian"]);
    expect(
      scan(
        line(
          "Chi Cocoon (off 1(FMage)'s guardian)、Chi Cocoon (off 1(FMage)'s pet)",
        ),
        "0:10",
      ),
    ).toEqual([]);
  });
  it("two copies dispelled off one pet are two pet labels (codex -1c #1)", () => {
    const dispel = (ms: number) => ({
      extraSpellId: "0",
      extraSpellName: "Virulent Plague",
      destUnitId: "Creature-0-1-78116",
      logLine: { event: "SPELL_DISPEL", timestamp: ms },
    });
    const withDispels = {
      ...elemental,
      actionIn: [dispel(33_987), dispel(33_988)],
      // the aura's own REMOVED is logged once for the two copies
      auraEvents: [
        ...elemental.auraEvents,
        {
          ...ev("Virulent Plague"),
          destUnitId: "Creature-0-1-78116",
          logLine: { event: "SPELL_AURA_REMOVED", timestamp: 33_988 },
        },
      ],
    };
    const out: string[] = [];
    run({
      lines: [
        "0:33  [MINOR DISPELS]   3(Shaman): Restoral ×1 (0:33 Virulent Plague (off 1(FMage)'s pet)、Virulent Plague (off 1(FMage)'s pet))",
      ],
      units: [owner, withDispels, earth, ghoul],
      start: 0,
      unitOfPid: (pid: string) => (pid === "1" ? owner : undefined),
      bump: () => {},
      violate: (_c: string, kind: string) => out.push(kind),
    } as any);
    expect(out).toEqual([]);
  });
  it("a folded cast's removals across a second boundary (codex -1c #2)", () => {
    // Chi Cocoon off the earth (guardian) at 32.532, off the pet at 33.024
    const late = {
      ...elemental,
      auraEvents: [
        {
          ...ev("Chi Cocoon"),
          destUnitId: "Creature-0-1-78116",
          logLine: { event: "SPELL_AURA_REMOVED", timestamp: 33_024 },
        },
      ],
    };
    const out: string[] = [];
    run({
      lines: [
        "0:32  [MINOR DISPELS]   3(Evoker): Arcane Torrent ×1 (0:32 Chi Cocoon (off 1(FMage)'s guardian)、Chi Cocoon (off 1(FMage)'s pet))",
      ],
      units: [owner, late, earth, ghoul],
      start: 0,
      unitOfPid: (pid: string) => (pid === "1" ? owner : undefined),
      bump: () => {},
      violate: (_c: string, kind: string) => out.push(kind),
    } as any);
    expect(out).toEqual([]);
  });
});
