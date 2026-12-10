/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `resCcRoundEndText` (T555): a control's bounds are the analysis's —
 * a recast REFRESH opens the next control, a re-send with no recast is the
 * same one (T555-1 check: 24 rows on 605 + 1215 were this gate's reading).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t555";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const POLY = "118";
const BASH = "5211";

const KIDNEY = "408";
const CYCLONE = "33786";

const aura = (
  event: string,
  id: string,
  name: string,
  s: number,
  src = "e1",
) => ({
  timestamp: at(s),
  logLine: { event, timestamp: at(s) },
  spellId: id,
  spellName: name,
  srcUnitId: src,
  destUnitId: "u",
  auraType: "DEBUFF",
});
const cast = (id: string, s: number) => ({
  timestamp: at(s),
  logLine: { event: "SPELL_CAST_SUCCESS", timestamp: at(s) },
  spellId: id,
  destUnitId: "u",
});

/** kinds the gate reports for one `[RES]` row at `sec`, the round ending
 * at a death at `deathS` */
function scan(
  sec: number,
  cc: string,
  auras: any[],
  casts: any[],
  deathS: number,
): string[] {
  const kinds: string[] = [];
  const units = [
    { id: "u", reaction: 1, auraEvents: auras },
    { id: "e1", reaction: 2, spellCastEvents: casts },
  ];
  const mm = Math.floor(sec / 60);
  const ss = String(sec % 60).padStart(2, "0");
  run({
    lines: [`  ${mm}:${ss}  [RES] rdy:—  cc:${cc}`],
    start: START,
    legacy: {
      endTime: at(600),
      startInfo: { bracket: "Rated Solo Shuffle" },
      units: [{ info: {}, deathRecords: [{ timestamp: at(deathS) }] }],
    },
    units,
    unitOfPid: (pid: string) => (pid === "1" ? units[0] : undefined),
    bump: () => {},
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as any);
  return kinds;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 resCcRoundEndText control bounds (T555)", () => {
  // 869a16c0 r2 shape: cast at 62.0, recast REFRESH at 67.0, REMOVED at 70.1
  // past the round's end at 68.4
  const polyAuras = [
    aura("SPELL_AURA_APPLIED", POLY, "Polymorph", 62),
    aura("SPELL_AURA_REFRESH", POLY, "Polymorph", 67),
    aura("SPELL_AURA_REMOVED", POLY, "Polymorph", 70.1),
  ];
  it("a recast REFRESH ends the first cast: seconds to the recast are its own", () => {
    const casts = [cast(POLY, 61.9), cast(POLY, 66.95)];
    expect(scan(66, "1/Polymorph-1s", polyAuras, casts, 68.4)).toEqual([]);
    // the recast is the one the round ended on
    expect(scan(68, "1/Polymorph-<1s", polyAuras, casts, 68.4)).toEqual([
      "seconds",
    ]);
  });
  it("a REFRESH no cast is behind stays inside the control", () => {
    const casts = [cast(POLY, 61.9)];
    expect(scan(66, "1/Polymorph-1s", polyAuras, casts, 68.4)).toEqual([
      "seconds",
    ]);
  });
  it("a re-send with no recast is one control the round ended on", () => {
    // e7264a66 r1 shape: REMOVED → APPLIED in one ms at 26.208, REMOVED past
    // the round's end at 26.9
    const auras = [
      aura("SPELL_AURA_APPLIED", BASH, "Mighty Bash", 24.676),
      aura("SPELL_AURA_REMOVED", BASH, "Mighty Bash", 26.208),
      aura("SPELL_AURA_APPLIED", BASH, "Mighty Bash", 26.208),
      aura("SPELL_AURA_REMOVED", BASH, "Mighty Bash", 28.681),
    ];
    const casts = [cast(BASH, 24.67)];
    expect(
      scan(25, "1/Mighty Bash-on when the round ended", auras, casts, 26.879),
    ).toEqual([]);
    expect(scan(25, "1/Mighty Bash-1s", auras, casts, 26.879)).toEqual([
      "seconds",
    ]);
  });
  it("no end row: the caster's full length, though no effect row has one (codex -1 #2)", () => {
    // Kidney Shot applied at 30.0, no REMOVED, the round ends at 32.5
    const auras = [aura("SPELL_AURA_APPLIED", KIDNEY, "Kidney Shot", 30)];
    const casts = [cast(KIDNEY, 29.99)];
    expect(scan(31, "1/Kidney Shot-1s", auras, casts, 32.5)).toEqual([
      "seconds",
    ]);
    expect(
      scan(31, "1/Kidney Shot-on when the round ended", auras, casts, 32.5),
    ).toEqual([]);
  });
  it("a control reflected back onto its holder is read (codex -1 #3)", () => {
    // 445c32d4 r4 shape: the holder's own Cyclone, logged self-applied
    const auras = [
      aura("SPELL_AURA_APPLIED", CYCLONE, "Cyclone", 76.9, "u"),
      aura("SPELL_AURA_REMOVED", CYCLONE, "Cyclone", 82.9, "u"),
    ];
    expect(scan(79, "1/Cyclone-1s", auras, [], 79.5)).toEqual(["seconds"]);
  });
});
