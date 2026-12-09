/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `resCcRoundEndText` (T555): a control's bounds are the analysis's —
 * a recast REFRESH opens the next control, a re-send with no recast is the
 * same one (T555-1 check: 21 rows on 605 + 1215 were this gate's reading).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t555";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const POLY = "118";
const BASH = "5211";

const aura = (event: string, id: string, name: string, s: number) => ({
  timestamp: at(s),
  logLine: { event, timestamp: at(s) },
  spellId: id,
  spellName: name,
  srcUnitId: "e1",
  destUnitId: "u",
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
});
