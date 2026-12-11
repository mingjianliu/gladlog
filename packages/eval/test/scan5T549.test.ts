/* eslint-disable @typescript-eslint/no-explicit-any -- the scan context is a fake */
/**
 * scan5 `petPressedSaveNoLine` (T549): a friendly pet's press of its owner's
 * save that no cooldown row took prints `X (pet)` (user 2026-12-11) — the
 * gate reads it as the press's line; the note is no part of the name.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { run } from "../scripts/scan5/t549";

const T = 1_000_000;
const HUNTER = "Player-1-00000001";
const PET = "Pet-0-1-1-1-165189-0000000001";

const hunter = makeUnit(HUNTER, {
  name: "Hunter",
  class: CombatUnitClass.Hunter,
  spec: CombatUnitSpec.Hunter_Marksmanship,
  reaction: CombatUnitReaction.Friendly,
  spellCastEvents: [] as never,
  petSpellCastEvents: [
    makeSpellCastEvent("53271", T + 37_560, HUNTER, "Hunter", PET, "Pet"),
    makeSpellCastEvent("54216", T + 37_562, HUNTER, "Hunter", PET, "Pet"),
  ] as never,
});

function scan(lines: string[], owner = hunter, pid = "2") {
  let checked = 0;
  const details: string[] = [];
  run({
    lines,
    start: T,
    roundEndAt: T + 120_000,
    owner,
    players: [hunter],
    units: [hunter],
    pidOf: (name: string) => (name === "Hunter" ? pid : "1"),
    bump: () => checked++,
    violate: (_c: string, _k: string, _t: number, _f: string, d: string) =>
      details.push(d),
  } as any);
  return { checked, details };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5/t549 reads a `(pet)` press line", () => {
  it("the owner's `[YOU] [CD]   Master's Call (pet)` states the press", () => {
    expect(scan(["0:37  [YOU] [CD]   Master's Call (pet)"])).toEqual({
      checked: 1,
      details: [],
    });
  });

  it("…and a teammate's view's `[TEAM] [CD]` line, with its ally", () => {
    const teammate = { ...hunter, name: "Mate", id: "Player-1-00000009" };
    expect(
      scan(
        [
          "0:37  [TEAM] [CD]   2(MHunter) (Marksmanship Hunter): Master's Call (pet) → 1(RDruid)",
        ],
        teammate as never,
      ).details,
    ).toEqual([]);
  });

  it("no line is still a violation", () => {
    expect(scan(["0:38  [YOU] [CD]   Aspect of the Turtle"]).details).toEqual([
      "Hunter's pet pressed Master's Call at 0:37; no [YOU]/[TEAM] [CD] line",
    ]);
  });
});
