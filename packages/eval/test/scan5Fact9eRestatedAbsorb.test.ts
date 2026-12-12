/**
 * scan5 fact9e `restatedAuraStart` reads an absorb save's length after its
 * amount note (T597, B293 bundle review 80-WSL-B293-1 #2): an ally
 * Anti-Magic Shell prints `(absorb <1k, 6.0s)`, and a length taken from the
 * re-stated row (`5.7s`) must still be caught behind that prefix.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/fact9e";

const AMS_ALLY = "410358";
const at = (s: number) => s * 1000;
const row = (event: string, spellId: string, s: number, src = "Player-DK") => ({
  spellId,
  srcUnitId: src,
  destUnitId: "Player-WAR",
  logLine: { event, timestamp: at(s) },
});

function scan(paren: string): { checked: number; keys: string[] } {
  // press 9.051, 341 absorbed at 9.385, the log re-states the warrior at
  // 9.395 (six APPLIED rows inside 5 ms), the shell comes off at 15.051
  const holder = {
    id: "Player-WAR",
    name: "Warrior",
    auraEvents: [
      ...["1459", "21562", "1126", "6673", "381748"].map((id) =>
        row("SPELL_AURA_APPLIED", id, 9.394, "Player-X"),
      ),
      row("SPELL_AURA_APPLIED", AMS_ALLY, 9.395),
      row("SPELL_AURA_REMOVED", AMS_ALLY, 15.051),
    ],
    absorbsIn: [
      {
        spellId: AMS_ALLY,
        srcUnitId: "Player-DK",
        absorbedAmount: 341,
        logLine: { event: "SPELL_ABSORBED", timestamp: at(9.385) },
      },
    ],
    spellCastEvents: [],
  };
  const dk = {
    id: "Player-DK",
    name: "Knight",
    auraEvents: [],
    spellCastEvents: [
      {
        spellId: AMS_ALLY,
        spellName: "Anti-Magic Shell",
        destUnitId: "Player-WAR",
        logLine: { event: "SPELL_CAST_SUCCESS", timestamp: at(9.051) },
      },
    ],
  };
  let checked = 0;
  const keys: string[] = [];
  run({
    owner: holder,
    ownerName: "Warrior",
    players: [holder, dk],
    units: [holder, dk],
    menu: "",
    lines: [
      `0:09  [ENEMY DEF]   5(Knight) (Unholy Death Knight): Anti-Magic Shell → 4(Warrior) ${paren} (target at 51% HP)`,
    ],
    start: 0,
    firstOwnerOfRound: true,
    bump: (check: string) => {
      if (check === "restatedAuraStart") checked++;
    },
    violate: (check: string, _kind: string, _ms: number, key: string) => {
      if (check === "restatedAuraStart") keys.push(key);
    },
  } as never);
  return { checked, keys };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 restatedAuraStart behind an absorb note", () => {
  it("a length from the re-stated row is caught with or without the amount", () => {
    for (const paren of [
      "(5.7s)",
      "(absorb, 5.7s)",
      "(absorb <1k, 5.7s)",
      "(absorb 131k, 5.7s)",
    ])
      expect(scan(paren), paren).toEqual({
        checked: 1,
        keys: ["Warrior#Anti-Magic Shell@0:09"],
      });
  });

  it("the press's own length passes, and is still checked", () => {
    for (const paren of ["(6.0s)", "(absorb <1k, 6.0s)"])
      expect(scan(paren), paren).toEqual({ checked: 1, keys: [] });
  });
});
