/**
 * scan5/t216 `taggedLineParts` (T216, Mac job T216-1): the tagged owner
 * lines the check reads — with a named unit and without one.
 */
import { describe, expect, it } from "vitest";

import { run, taggedCcLineParts, taggedLineParts } from "../scripts/scan5/t216";

describe("scan5/t216 taggedLineParts", () => {
  it("a cast line that names its unit", () => {
    expect(
      taggedLineParts(
        "1:12  [YOU] [CAST]   Prayer of Mending → 3(FMage) [IMMUNE — Cyclone was up]",
      ),
    ).toEqual({ time: "1:12", name: "Prayer of Mending", pid: "3" });
  });
  it("a cooldown line that names no unit is read too (it was skipped)", () => {
    expect(
      taggedLineParts(
        "2:31  [YOU] [CD]   The Hunt (self: 98% HP, +9%/s, 98k DPS) [IMMUNE — Cloak of Shadows was up] | dampening: 10%",
      ),
    ).toEqual({ time: "2:31", name: "The Hunt" });
    expect(
      taggedLineParts(
        "3:59  [YOU] [CD]   Feral Frenzy [IMMUNE — Divine Shield was up]",
      ),
    ).toEqual({ time: "3:59", name: "Feral Frenzy" });
  });
  it("an untagged line, a team line and a bare tag are not read", () => {
    expect(
      taggedLineParts("1:12  [YOU] [CAST]   Prayer of Mending → 3(FMage)"),
    ).toBeNull();
    expect(
      taggedLineParts(
        "1:16  [TEAM] [CD]   2(FMage) (Frost Mage): Ray of Frost [IMMUNE — Blessing of Spellwarding was up]",
      ),
    ).toBeNull();
    expect(
      taggedLineParts("1:12  [YOU] [CAST]   Smite → 5(RDruid) [IMMUNE]"),
    ).toBeNull();
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
describe("scan5/t216 ccImmuneTagAfterSameAura (T494, ruling R129)", () => {
  const START = 5_000_000;
  const at = (s: number) => START + s * 1000;
  const SNOWDRIFT = "389794";
  const PULSE = "389823";
  const LINE =
    "0:30  [YOU] [CC]   Snowdrift [IMMUNE: 6(HPriest) — Blessing of Freedom was up]";
  const scan = (missS: number[], upS: number[], lines = [LINE]) => {
    const enemy = {
      id: "e",
      name: "Priest",
      auraEvents: upS.map((s) => ({
        spellId: PULSE,
        spellName: "Snowdrift",
        srcUnitId: "o",
        destUnitId: "e",
        timestamp: at(s),
        logLine: { event: "SPELL_AURA_APPLIED", timestamp: at(s) },
      })),
    };
    const owner = {
      id: "o",
      name: "Mage",
      spellCastEvents: [
        {
          spellId: SNOWDRIFT,
          spellName: "Snowdrift",
          srcUnitId: "o",
          timestamp: at(30.2),
          logLine: { event: "SPELL_CAST_SUCCESS", timestamp: at(30.2) },
        },
      ],
      missesOut: missS.map((s) => ({
        spellId: PULSE,
        spellName: "Snowdrift",
        missType: "IMMUNE",
        destUnitId: "e",
        timestamp: at(s),
        logLine: { event: "SPELL_MISSED", timestamp: at(s) },
      })),
    };
    const seen: string[] = [];
    let counted = 0;
    run({
      lines,
      owner,
      units: [owner, enemy],
      unitOfPid: (pid: string) => (pid === "6" ? enemy : undefined),
      start: START,
      violate: (_c: string, kind: string) => seen.push(kind),
      bump: (c: string) => {
        if (c === "ccImmuneTagAfterSameAura") counted++;
      },
    } as any);
    return { seen, counted };
  };

  it("reads the unit from the tag's label, else from the line's target", () => {
    expect(taggedCcLineParts(LINE)).toEqual({
      time: "0:30",
      name: "Snowdrift",
      pid: "6",
    });
    expect(
      taggedCcLineParts(
        "0:20  [YOU] [CC]   Psychic Scream → 5(AWarlock) [DR: Disorient Full] [IMMUNE — Anti-Magic Shell was up]",
      ),
    ).toEqual({ time: "0:20", name: "Psychic Scream", pid: "5" });
    expect(taggedCcLineParts("0:30  [YOU] [CC]   Snowdrift")).toBeNull();
  });
  it("a first refusal on the unit: counted, no violation", () => {
    expect(scan([30.4], [])).toEqual({ seen: [], counted: 1 });
    // the aura went up there only after the refusal
    expect(scan([30.4], [31])).toEqual({ seen: [], counted: 1 });
  });
  it("the same aura had landed on the unit before every refusal: the tag is wrong", () => {
    expect(scan([31.3, 32.3], [30.4])).toEqual({
      seen: ["the same aura up before every IMMUNE row"],
      counted: 1,
    });
  });
  it("one refusal before it landed keeps the tag", () => {
    expect(scan([30.3, 31.3], [30.4]).seen).toEqual([]);
  });
  it("the line without its tag is not read", () => {
    expect(scan([31.3], [30.4], ["0:30  [YOU] [CC]   Snowdrift"])).toEqual({
      seen: [],
      counted: 0,
    });
  });
});
