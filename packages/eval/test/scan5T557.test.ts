/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `switchHardCastFloor` (T557): the switch's cast start is read from
 * the parser's `castStartEvents` (T557-1 check: read from the cast rows
 * alone, the gate saw no start and read 0 rows on 605 + 1215).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t557";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const PYRO = "11366";
const row = (event: string, s: number) => ({
  timestamp: at(s),
  logLine: { event, timestamp: at(s) },
  spellId: PYRO,
  spellName: "Pyroblast",
});

/** kinds the gate reports for one kick-eaten row: kick at 20 s, the switch
 * SUCCESS at 21 s, its start `leadS` before it */
function scan(says: string, leadS: number): string[] {
  const kinds: string[] = [];
  const owner = {
    id: "o",
    spellCastEvents: [row("SPELL_CAST_SUCCESS", 21)],
    castStartEvents: [row("SPELL_CAST_START", 21 - leadS)],
  };
  run({
    menu: `  - id=kick-eaten:o:20 type=kick-eaten t=20s units=a/b facts={postKick=acted on another school 1.0s later (Pyroblast; ${says})}`,
    start: START,
    owner,
    bump: () => {},
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as any);
  return kinds;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 switchHardCastFloor (T557)", () => {
  it("a start logged 1 ms before its SUCCESS opens no bar", () => {
    expect(scan("hard cast", 0.001)).toEqual(["instant read as hard cast"]);
    expect(scan("not a hard cast", 0.001)).toEqual([]);
  });
  it("a start 2 s before its SUCCESS is a bar", () => {
    expect(scan("not a hard cast", 2)).toEqual(["bar read as instant"]);
    expect(scan("hard cast", 2)).toEqual([]);
  });
});
