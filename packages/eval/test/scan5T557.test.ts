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
const row = (
  event: string,
  s: number,
  spellId = PYRO,
  spellName = "Pyroblast",
) => ({
  timestamp: at(s),
  logLine: { event, timestamp: at(s) },
  spellId,
  spellName,
});

/** kinds the gate reports for one kick-eaten row: kick at 20 s, the switch
 * SUCCESS at 21 s, its start `leadS` before it */
function scan(
  says: string,
  leadS: number,
  extra: { casts?: any[]; starts?: any[]; name?: string } = {},
): string[] {
  const kinds: string[] = [];
  const owner = {
    id: "o",
    spellCastEvents: [...(extra.casts ?? []), row("SPELL_CAST_SUCCESS", 21)],
    castStartEvents: [
      ...(extra.starts ?? []),
      row("SPELL_CAST_START", 21 - leadS),
    ],
  };
  run({
    menu: `  - id=kick-eaten:o:20 type=kick-eaten t=20s units=a/b facts={postKick=acted on another school 1.0s later (${extra.name ?? "Pyroblast"}; ${says})}`,
    start: START,
    owner,
    rawStreams: () => ({ available: false, castFailed: [] }),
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
  it("a start an earlier SUCCESS used is not this one's (codex -1 #2)", () => {
    // a Hot Streak pair at 18.000, then an instant at 21 with its own start
    // in its millisecond
    const earlier = {
      casts: [row("SPELL_CAST_SUCCESS", 18)],
      starts: [row("SPELL_CAST_START", 18)],
    };
    expect(scan("hard cast", 0, earlier)).toEqual([
      "instant read as hard cast",
    ]);
    expect(scan("not a hard cast", 0, earlier)).toEqual([]);
  });
  it("of a copy and the press 1 ms apart, the press is read (codex -1 #4)", () => {
    // Living Flame's copy 361509 at 20.999, the press 361469 at 21.000
    // with its bar from 20.1
    const lf = (event: string, s: number, id: string) =>
      row(event, s, id, "Living Flame");
    const kinds: string[] = [];
    run({
      menu: "  - id=kick-eaten:o:20 type=kick-eaten t=20s units=a/b facts={postKick=acted on another school 0.1s later (Living Flame; hard cast)}",
      start: START,
      owner: {
        id: "o",
        spellCastEvents: [
          lf("SPELL_CAST_SUCCESS", 20.999, "361509"),
          lf("SPELL_CAST_SUCCESS", 21, "361469"),
        ],
        castStartEvents: [lf("SPELL_CAST_START", 20.1, "361469")],
      },
      rawStreams: () => ({ available: false, castFailed: [] }),
      bump: () => {},
      violate: (_c: string, kind: string) => kinds.push(kind),
    } as any);
    expect(kinds).toEqual([]);
  });
  it("an interrupted bar's start is not the later instant's (codex -1b #2)", () => {
    const kinds: string[] = [];
    run({
      menu: "  - id=kick-eaten:o:20 type=kick-eaten t=20s units=a/b facts={postKick=acted on another school 1.0s later (Pyroblast; hard cast)}",
      start: START,
      owner: {
        id: "o",
        spellCastEvents: [row("SPELL_CAST_SUCCESS", 21)],
        castStartEvents: [row("SPELL_CAST_START", 20.5)],
      },
      rawStreams: () => ({
        available: true,
        castFailed: [
          {
            tSeconds: 20.7,
            unitGuid: "o",
            spellId: Number(PYRO),
            spellName: "Pyroblast",
            reason: "Interrupted",
          },
        ],
      }),
      bump: () => {},
      violate: (_c: string, kind: string) => kinds.push(kind),
    } as any);
    expect(kinds).toEqual(["instant read as hard cast"]);
  });
});
