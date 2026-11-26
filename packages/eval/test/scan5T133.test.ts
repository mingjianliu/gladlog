/* eslint-disable @typescript-eslint/no-explicit-any -- the scan context is a fake */
/**
 * scan5/t133 `pressedInsideSplit` (T133): a `pressed inside` entry on no
 * ready / back list, split by whether the model had the press possible.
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
import { pressedInsideEntries } from "../scripts/scan5/fact11";
import { run } from "../scripts/scan5/t133";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T = 1_000_000;
const SMASH = "167105"; // Colossus Smash, 45 s

function scan(castSeconds: number[], line: string) {
  const warrior = makeUnit("P1", {
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
    reaction: CombatUnitReaction.Friendly,
    spellCastEvents: castSeconds.map((s) =>
      makeSpellCastEvent(
        SMASH,
        T + s * 1000,
        "E1",
        "Enemy",
        "P1",
        "P1",
        0,
        "Colossus Smash",
      ),
    ),
  });
  const target = makeUnit("E1", { reaction: CombatUnitReaction.Hostile });
  const kinds: string[] = [];
  let checked = 0;
  run({
    text: line,
    lines: [line],
    start: T,
    owner: warrior,
    players: [warrior, target],
    units: [warrior, target],
    legacy: {
      startTime: T,
      endTime: T + 300_000,
      units: { P1: warrior, E1: target },
    },
    bump: (c: string) => {
      if (c === "pressedInsideSplit") checked++;
    },
    violate: (c: string, k: string) => {
      if (c === "pressedInsideSplit") kinds.push(k);
    },
  } as any);
  return { checked, kinds };
}

describe("scan5 pressedInsideSplit", () => {
  it("back and pressed inside one second, on no list: a line gap", () => {
    expect(
      scan(
        [10.68, 55.88],
        "  [KILL WINDOW] 0:48–1:00 on X (Y): team burst 100k (defenseless 0:48–1:00); team offensive CDs ready at 0:48: none (pressed inside: Colossus Smash 0:55).",
      ),
    ).toEqual({
      checked: 1,
      kinds: ["line: back in the press's own second | Colossus Smash"],
    });
  });

  it("a press the model has no charge for: a model gap", () => {
    expect(
      scan(
        [10, 40.2],
        "  [KILL WINDOW] 0:30–0:45 on X (Y): team burst 100k (defenseless 0:30–0:45); team offensive CDs ready at 0:30: none (pressed inside: Colossus Smash 0:40).",
      ),
    ).toEqual({
      checked: 1,
      kinds: ["model: not back at the press | Colossus Smash"],
    });
  });

  it("an entry the sentence lists as back is not judged", () => {
    expect(
      scan(
        [10.68, 55.88],
        "  [KILL WINDOW] 0:48–1:00 on X (Y): team burst 100k (defenseless 0:48–1:00); team offensive CDs ready at 0:48: none (back inside: Colossus Smash 0:55; pressed inside: Colossus Smash 0:55).",
      ),
    ).toEqual({ checked: 0, kinds: [] });
  });
});

// T275: Predator's Wake 1259431 is The Hunt 1246167's button on a 12.1.5 log
// (Category 2427): the producer lists the row as `The Hunt` and prints the
// press under its own name — a listed press, judged by neither check
describe("scan5 pressedInsideNeverBack: a variant's press of a listed row", () => {
  const T1215 = Date.UTC(2026, 10, 10, 18, 0, 0);
  function scanDevourer(line: string) {
    const dh = makeUnit("P1", {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Devourer,
      reaction: CombatUnitReaction.Friendly,
      spellCastEvents: [
        makeSpellCastEvent(
          "1246167",
          T1215 + 5_000,
          "E1",
          "Enemy",
          "P1",
          "P1",
          0,
          "The Hunt",
        ),
        makeSpellCastEvent(
          "1259431",
          T1215 + 105_400,
          "E1",
          "Enemy",
          "P1",
          "P1",
          0,
          "Predator's Wake",
        ),
      ],
    });
    const target = makeUnit("E1", { reaction: CombatUnitReaction.Hostile });
    const kinds: string[] = [];
    const ctx = {
      text: line,
      lines: [line],
      menu: "",
      start: T1215,
      owner: dh,
      ownerName: "P1",
      players: [dh, target],
      units: [dh, target],
      legacy: {
        startTime: T1215,
        endTime: T1215 + 300_000,
        units: { P1: dh, E1: target },
      },
      bump: () => {},
      violate: (c: string, k: string) => {
        if (c === "pressedInsideSplit") kinds.push(k);
      },
    } as any;
    const offList = [...pressedInsideEntries(ctx)].map(
      (e) => `${e.name}: ${e.offList ? "off list" : "listed"}`,
    );
    run(ctx);
    return { offList, kinds };
  }
  const sentence = (lists: string) =>
    `  [KILL WINDOW] 1:40–1:50 on X (Y): team burst 100k (defenseless 1:40–1:50); team offensive CDs ready at 1:40: ${lists}.`;

  it("the row on the ready list, its press under the variant's name", () => {
    expect(
      scanDevourer(sentence("The Hunt (pressed inside: Predator's Wake 1:45)")),
    ).toEqual({ offList: ["Predator's Wake: listed"], kinds: [] });
  });

  it("the row on no list: still reported, split as a variant's press", () => {
    expect(
      scanDevourer(sentence("none (pressed inside: Predator's Wake 1:45)")),
    ).toEqual({
      offList: ["Predator's Wake: off list"],
      kinds: ["line: listed under another name | Predator's Wake"],
    });
  });
});
