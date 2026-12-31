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

function scan(
  lines: string[],
  owner = hunter,
  pid = "2",
  unit: any = hunter,
  check = "petPressedSaveNoLine",
) {
  let checked = 0;
  const details: string[] = [];
  run({
    lines,
    start: T,
    roundEndAt: T + 120_000,
    owner,
    players: [unit],
    units: [unit],
    pidOf: (name: string) => (name === "Hunter" ? pid : "1"),
    bump: (c: string) => void (c === check && checked++),
    violate: (c: string, _k: string, _t: number, _f: string, d: string) =>
      void (c === check && details.push(d)),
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

// batch review 80-WSL-B294-1 #1 (605 0418dc7a 1:17.296): the pet's press
// met an immunity on the hunter — its own IMMUNE row under 53271, no aura
describe("scan5/t549 `petPressNoteMissing`", () => {
  const enemyHunter = { ...hunter, reaction: CombatUnitReaction.Hostile };
  const noted = (line: string, unit: any = enemyHunter) => {
    const owner =
      unit === enemyHunter ? { ...hunter, name: "Mate", id: "P-9" } : hunter;
    return scan([line], owner as never, "2", unit, "petPressNoteMissing");
  };
  const ENEMY = "0:37  [ENEMY DEF]   2(MHunter) (Marksmanship Hunter): ";
  it("两边的行都要写 (pet),旧写法和漏写都报", () => {
    for (const [line, unit] of [
      [`${ENEMY}Master's Call (pet) (removes roots / snares)`, enemyHunter],
      [`${ENEMY}Master's Call (pet) → 4(AWarlock)`, enemyHunter],
      ["0:37  [YOU] [CD]   Master's Call (pet)", hunter],
    ] as const)
      expect(noted(line, unit)).toEqual({ checked: 1, details: [] });
    for (const [line, unit] of [
      [
        `${ENEMY}Master's Call (removes roots / snares) [pet cast on owner]`,
        enemyHunter,
      ],
      [`${ENEMY}Master's Call → 4(AWarlock)`, enemyHunter],
      ["0:37  [YOU] [CD]   Master's Call", hunter],
    ] as const)
      expect(noted(line, unit).details).toHaveLength(1);
  });
});

describe("scan5/t549 `petSaveRefusedNoTag`", () => {
  const refused = {
    ...hunter,
    missesIn: [
      {
        logLine: { event: "SPELL_MISSED", timestamp: T + 37_560 },
        timestamp: T + 37_560,
        spellId: "53271",
        srcUnitId: PET,
        destUnitId: HUNTER,
        destUnitName: "Hunter",
        missType: "IMMUNE",
      },
    ],
  };
  const tagged = (line: string) =>
    scan([line], refused as never, "2", refused, "petSaveRefusedNoTag");

  it("a refused press's line without [IMMUNE] is a violation", () => {
    expect(tagged("1:17  [YOU] [CD]   Master's Call (pet)")).toEqual({
      checked: 0,
      details: [],
    });
    expect(tagged("0:37  [YOU] [CD]   Master's Call (pet)")).toEqual({
      checked: 1,
      details: [
        "Hunter's pet pressed Master's Call at 0:37 into an immunity; its line has no [IMMUNE",
      ],
    });
  });

  it("…and with it, none", () => {
    expect(
      tagged(
        "0:37  [YOU] [CD]   Master's Call (pet) [IMMUNE — Cyclone was up]",
      ),
    ).toEqual({ checked: 1, details: [] });
  });

  it("a press that was not refused is not counted", () => {
    expect(
      scan(
        ["0:37  [YOU] [CD]   Master's Call (pet)"],
        hunter,
        "2",
        hunter,
        "petSaveRefusedNoTag",
      ),
    ).toEqual({ checked: 0, details: [] });
  });
});
