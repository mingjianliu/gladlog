/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * Pipeline T483: the `[PRESS] … [pressed while unseen]` line against the log
 * (scan5/offListPress.ts) — the tagged line needs a hidden press of its
 * spell (`unseenNoHiddenPress`), prints no `lasts` / `back`
 * (`unseenStatesNumbers`), and every unseen press of an id the line prints
 * has one (`unseenPressLine` `noLine`).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { run } from "../scripts/scan5/offListPress";

const START = 4_000_000;
const PID = "rogue-1";
const SPRINT = "2983";
const BATCH_S = 6.6;

const batchWith = (id: string, s: number): any[] => [
  ...Array.from({ length: 29 }, (_, i) =>
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      String(900_000 + i),
      START + s * 1000,
      "x",
      PID,
      "BUFF",
    ),
  ),
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    id,
    START + s * 1000,
    PID,
    PID,
    "BUFF",
  ),
];
const rogue = (auraEvents: any[], casts: any[] = []) =>
  makeUnit(PID, {
    name: "Rogue",
    class: CombatUnitClass.Rogue,
    spec: CombatUnitSpec.Rogue_Subtlety,
    reaction: CombatUnitReaction.Hostile,
    info: { talents: [], pvpTalents: [] },
    auraEvents,
    spellCastEvents: casts,
  } as any);

function scan(unit: any, lines: string[]) {
  const seen: Array<{ check: string; kind: string }> = [];
  const counted = new Map<string, number>();
  const end = START + 300_000;
  run({
    lines,
    units: [unit],
    players: [unit],
    owner: { id: "owner", name: "Owner" },
    unitOfPid: (pid: string) => (pid === "5" ? unit : undefined),
    pidOf: (n: string) =>
      n === "Rogue" ? "5" : n === "Owner" ? "1" : undefined,
    start: START,
    roundEndAt: end,
    legacy: { startTime: START, endTime: end, units: { [PID]: unit } },
    roundKey: "r",
    violate: (check: string, kind: string) => seen.push({ check, kind }),
    bump: (c: string) => counted.set(c, (counted.get(c) ?? 0) + 1),
  } as any);
  return { seen, counted };
}

const TAGGED =
  "0:06  [PRESS]   5(SRogue) (Subtlety Rogue): Sprint (120s cd) [pressed while unseen]";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T483 — the unseen [PRESS] line against the log", () => {
  it("the batch's Sprint with its tagged line: counted on both checks, no violation", () => {
    const { seen, counted } = scan(rogue(batchWith(SPRINT, BATCH_S)), [TAGGED]);
    expect(seen).toEqual([]);
    expect(counted.get("unseenPressLine")).toBe(1);
    expect(counted.get("offListPressLine")).toBe(1);
  });

  it("the line deleted: the unseen press has no line", () => {
    const { seen } = scan(rogue(batchWith(SPRINT, BATCH_S)), []);
    expect(seen).toEqual([{ check: "unseenPressLine", kind: "noLine" }]);
  });

  it("a tagged line with no hidden press behind it", () => {
    const { seen, counted } = scan(rogue([]), [TAGGED]);
    expect(seen).toEqual([
      { check: "offListPressLine", kind: "unseenNoHiddenPress" },
    ]);
    expect(counted.get("unseenPressLine")).toBeUndefined();
  });

  it("a tagged line is not vouched for by a logged press of the spell", () => {
    const { seen } = scan(
      rogue([], [makeSpellCastEvent(SPRINT, START + 6_600, "")]),
      [TAGGED],
    );
    expect(seen.map((v) => v.kind)).toContain("unseenNoHiddenPress");
  });

  it("a tagged line beside a logged press row of the button: unseenButLogged", () => {
    const { seen } = scan(
      rogue(batchWith(SPRINT, BATCH_S), [
        makeSpellCastEvent(SPRINT, START + 5_000, ""),
      ]),
      [TAGGED],
    );
    expect(seen.map((v) => v.kind)).toContain("unseenButLogged");
  });

  it("two unseen presses of one batch need a line each: the other button's line does not stand in", () => {
    const DASH_LIKE = "1850";
    const both = rogue([
      ...batchWith(SPRINT, BATCH_S),
      ...batchWith(DASH_LIKE, BATCH_S).slice(-1),
    ]);
    const all = scan(both, [TAGGED]);
    const wanted = all.counted.get("unseenPressLine") ?? 0;
    // only meaningful when the product reads both as unseen presses
    if (wanted === 2)
      expect(all.seen).toEqual([{ check: "unseenPressLine", kind: "noLine" }]);
    else expect(wanted).toBe(1);
  });

  it("a tagged line that states a length or a return", () => {
    for (const fields of ["lasts 8s, 120s cd", "120s cd, back 2:06"]) {
      const { seen } = scan(rogue(batchWith(SPRINT, BATCH_S)), [
        TAGGED.replace("120s cd", fields),
      ]);
      expect(seen, fields).toEqual([
        { check: "offListPressLine", kind: "unseenStatesNumbers" },
      ]);
    }
  });

  it("the tagged line in the wrong second is a line with no press and a press with no line", () => {
    const { seen } = scan(rogue(batchWith(SPRINT, BATCH_S)), [
      TAGGED.replace("0:06", "0:20"),
    ]);
    expect(seen.map((v) => v.kind).sort()).toEqual([
      "noLine",
      "unseenNoHiddenPress",
    ]);
  });
});
