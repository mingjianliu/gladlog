/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5/t190 `friendlyHealProcLine` (pipeline T482): a friendly low-health
 * heal proc and its `[PROC] … (heal proc)` line, both ways.
 */
import { describe, expect, it } from "vitest";

import { runFriendlyHealProc } from "../scripts/scan5/t190";

const START = 7_000_000;
const at = (s: number) => START + s * 1000;
const NG = "31616";
const BLOOD_DRAW = "454871";

const scan = (
  lines: string[],
  opts: {
    heals?: number[];
    auras?: number[];
    /** the drain's health gained behind each Blood Draw aura (default: some) */
    drain?: number;
    /** a death: it ends the ctx's own cut, not a 3v3 timeline */
    deathAt?: number;
  },
) => {
  const owner: any = {
    id: "o",
    name: "Shaman",
    reaction: 1,
    healIn: (opts.heals ?? []).map((s) => ({
      spellId: NG,
      srcUnitId: "o",
      destUnitId: "o",
      logLine: { event: "SPELL_HEAL", timestamp: at(s) },
    })),
    auraEvents: [],
  };
  const mate: any = {
    id: "m",
    name: "Knight",
    reaction: 1,
    healIn: (opts.auras ?? []).map((s) => ({
      spellId: "374606",
      srcUnitId: "m",
      destUnitId: "m",
      amount: 40_000,
      effectiveAmount: opts.drain ?? 40_000,
      logLine: { event: "SPELL_HEAL", timestamp: at(s) },
    })),
    auraEvents: (opts.auras ?? []).map((s) => ({
      spellId: BLOOD_DRAW,
      srcUnitId: "m",
      destUnitId: "m",
      logLine: { event: "SPELL_AURA_APPLIED", timestamp: at(s) },
    })),
  };
  const enemy: any = {
    id: "e",
    name: "Foe",
    reaction: 2,
    healIn: [
      {
        spellId: NG,
        srcUnitId: "e",
        destUnitId: "e",
        logLine: { event: "SPELL_HEAL", timestamp: at(10) },
      },
    ],
    auraEvents: [],
  };
  const seen: string[] = [];
  let counted = 0;
  runFriendlyHealProc({
    lines,
    owner,
    players: [owner, mate, enemy],
    unitOfPid: (pid: string) => (pid === "2" ? mate : undefined),
    start: START,
    // the ctx's own cut is the first death; the timeline's is `roundEndMs`
    roundEndAt: at(opts.deathAt ?? 180),
    legacy: {
      startTime: START,
      endTime: at(180),
      startInfo: { bracket: "3v3" },
      units: {
        o: {
          ...owner,
          info: {},
          deathRecords: opts.deathAt ? [{ timestamp: at(opts.deathAt) }] : [],
        },
      },
    },
    roundKey: "r",
    violate: (_c: string, kind: string) => seen.push(kind),
    bump: () => counted++,
  } as any);
  return { seen, counted };
};
const YOU = "1:01  [YOU] [PROC]   Nature's Guardian (heal proc)";
const TEAM =
  "0:42  [TEAM] [PROC]   2(BDK) (Blood Death Knight): Blood Draw (heal proc)";

describe("scan5/t190 friendlyHealProcLine (T482)", () => {
  it("a proc with its line, on the owner and on a teammate: counted, clean (an enemy's proc is not read)", () => {
    expect(scan([YOU, TEAM], { heals: [61.2], auras: [42.5] })).toEqual({
      seen: [],
      counted: 4,
    });
  });
  it("a proc with no line", () => {
    expect(scan([], { heals: [61.2], auras: [42.5] }).seen).toEqual([
      "noLine | Nature's Guardian",
      "noLine | Blood Draw",
    ]);
  });
  it("a line with no proc row, or one on the other unit", () => {
    expect(scan([YOU], {}).seen).toEqual(["noProc | Nature's Guardian"]);
    expect(scan([TEAM], { heals: [42.5] }).seen).toEqual([
      "noLine | Nature's Guardian",
      "noProc | Blood Draw",
    ]);
  });
  it("a Blood Draw whose drain gained no health wants no line, and a line for it has no proc", () => {
    expect(scan([], { auras: [42.5], drain: 0 })).toEqual({
      seen: [],
      counted: 0,
    });
    expect(scan([TEAM], { auras: [42.5], drain: 0 }).seen).toEqual([
      "noProc | Blood Draw",
    ]);
  });
  it("a 3v3 round runs on past its first death: a proc after it is the timeline's (9a69fc17 r1)", () => {
    expect(scan([YOU], { heals: [61.2], deathAt: 50 }).seen).toEqual([]);
  });
  it("a proc after the round's end wants no line; two rows of one proc are one", () => {
    expect(scan([], { heals: [185] })).toEqual({ seen: [], counted: 0 });
    expect(scan([YOU], { heals: [61.2, 61.5] })).toEqual({
      seen: [],
      counted: 2,
    });
  });
});
