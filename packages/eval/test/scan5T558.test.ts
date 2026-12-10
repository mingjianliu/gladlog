/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `topSourceOwnReflected` (T558): a `[DMG SPIKE]` list is read at its
 * window header's end (T558-1 check: the header's `m:ss–m:ss` was not read,
 * the list kept the line before's second and 3 of the 5 lists the fix
 * changed went uncounted).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { lineSecond, run } from "../scripts/scan5/t558";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const FLURRY = "44614";
const MAGE = "Player-1-MAGE";
const LOCK = "Player-2-LOCK";

const units = [
  {
    id: MAGE,
    missesOut: [
      {
        missType: "REFLECT",
        spellId: FLURRY,
        spellName: "Flurry",
        srcUnitId: MAGE,
        destUnitId: LOCK,
        logLine: { timestamp: at(104) },
      },
    ],
    damageIn: [
      {
        spellId: FLURRY,
        spellName: "Flurry",
        srcUnitId: MAGE,
        destUnitId: MAGE,
        effectiveAmount: -88_000,
        logLine: { timestamp: at(104.2) },
      },
    ],
  },
  { id: LOCK },
];

function scan(lines: string[]): string[] {
  const kinds: string[] = [];
  run({
    lines,
    units,
    start: START,
    bump: () => {},
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as any);
  return kinds;
}

const LIST =
  "                 Top sources: 6(DWarlock) — Soul Fire [Fire] (153k), Flurry (own) (88k)";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 topSourceOwnReflected (T558)", () => {
  it("reads a window header at its end", () => {
    expect(lineSecond("1:40–1:50  [DMG SPIKE]   2(FMage): 0.81M in 10s")).toBe(
      110,
    );
    expect(lineSecond("1:39  [STATE]   friends 2(FMage):74")).toBe(99);
    expect(lineSecond("      [RES] rdy:Δ -2:Meteor")).toBeUndefined();
  });
  it("a reflected return inside a spike window flags the window's list", () => {
    expect(
      scan([
        "1:20  [STATE]   friends 2(FMage):74",
        "1:40–1:50  [DMG SPIKE]   2(FMage) (Frost Mage): 0.81M in 10s",
        LIST,
      ]),
    ).toEqual(["reflected copy"]);
  });
  it("a return past the list's 15 s stays clean", () => {
    expect(
      scan([
        "2:20–2:30  [DMG SPIKE]   2(FMage) (Frost Mage): 0.81M in 10s",
        LIST,
      ]),
    ).toEqual([]);
  });
  it("a return a shield ate whole is a return (codex -1 #4)", () => {
    const shielded = [
      {
        ...units[0],
        damageIn: [],
        absorbsIn: [
          {
            attackerId: MAGE,
            attackSpellId: FLURRY,
            attackSpellName: "Flurry",
            absorbedAmount: 40_000,
            timestamp: at(104.2),
          },
        ],
      },
      units[1],
    ];
    const kinds: string[] = [];
    run({
      lines: ["1:40–1:50  [DMG SPIKE]   2(FMage): 0.81M in 10s", LIST],
      units: shielded,
      start: START,
      bump: () => {},
      violate: (_c: string, kind: string) => kinds.push(kind),
    } as any);
    expect(kinds).toEqual(["reflected copy"]);
  });
});
