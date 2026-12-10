/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5/t559 `bookmarkStealthed` (T559): a `[CC BOOKMARK]` span for a
 * unit-targeted control must not run over its target's stealth (T559-1
 * check: the fix's whole effect on 605 + 1215 was 9 bookmark spans, which
 * the gate read none of).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t559";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const SHADOWMELD = "58984";
const DRUID = "Player-6-DRUID";

const meld = (event: LogEvent, s: number) => ({
  spellId: SHADOWMELD,
  spellName: "Shadowmeld",
  srcUnitId: DRUID,
  destUnitId: DRUID,
  logLine: { event, timestamp: at(s) },
});
const druid = {
  id: DRUID,
  name: "6(RDruid)",
  auraEvents: [
    meld(LogEvent.SPELL_AURA_APPLIED, 95.2),
    meld(LogEvent.SPELL_AURA_REMOVED, 99.6),
  ],
};

function scan(line: string): string[] {
  const kinds: string[] = [];
  run({
    lines: [line],
    units: [druid],
    start: START,
    unitOfPid: (pid: string) => (pid === "6" ? druid : undefined),
    bump: () => {},
    violate: (c: string, kind: string) => kinds.push(`${c}/${kind}`),
  } as any);
  return kinds;
}

const mark = (span: string) =>
  `${span}  [CC BOOKMARK]  Mortal Coil → 6(RDruid): during your Burst #2 (1:33–1:48) on 5(AWarrior), their healer was not CC'd`;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 bookmarkStealthed (T559)", () => {
  it("a span over the target's Shadowmeld is flagged", () => {
    expect(scan(mark("1:35–1:40"))).toEqual(["bookmarkStealthed/stealthed"]);
  });
  it("a span starting the second after the Shadowmeld ends is clean", () => {
    expect(scan(mark("1:40–1:45"))).toEqual([]);
  });
  it("a span's printed end seconds are its own: a hide inside one is flagged (codex -1b #2)", () => {
    // Shadowmeld settled 95.7–99.6: second 99 overlaps it
    expect(scan(mark("1:39–1:45"))).toEqual(["bookmarkStealthed/stealthed"]);
    expect(scan(mark("1:30–1:35"))).toEqual(["bookmarkStealthed/stealthed"]);
  });
  it("a Blind peel by the caster's own Blind 2094 is read (codex -1 #4)", () => {
    const rogue = {
      id: "Player-3-ROGUE",
      name: "3(SRogue)",
      spellCastEvents: [
        {
          spellId: "2094",
          spellName: "Blind",
          logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(10) },
        },
      ],
    };
    const kinds: string[] = [];
    run({
      lines: [
        "1:35–1:40  [PEEL OPTION]  3(SRogue) Blind → 6(RDruid) (out of a kill window): usable 6 s",
      ],
      units: [druid, rogue],
      start: START,
      owner: rogue,
      unitOfPid: (pid: string) =>
        pid === "6" ? druid : pid === "3" ? rogue : undefined,
      bump: () => {},
      violate: (c: string, kind: string) => kinds.push(`${c}/${kind}`),
    } as any);
    expect(kinds).toEqual(["peelUsableStealthed/stealthed"]);
  });
  it("a Shadowmeld shorter than its settle blocks nothing (codex -1 #1)", () => {
    const short = {
      ...druid,
      auraEvents: [
        meld(LogEvent.SPELL_AURA_APPLIED, 96.2),
        meld(LogEvent.SPELL_AURA_REMOVED, 96.5),
      ],
    };
    const kinds: string[] = [];
    run({
      lines: [mark("1:35–1:40")],
      units: [short],
      start: START,
      unitOfPid: (pid: string) => (pid === "6" ? short : undefined),
      bump: () => {},
      violate: (c: string, kind: string) => kinds.push(`${c}/${kind}`),
    } as any);
    expect(kinds).toEqual([]);
  });
  it("a span longer than its count: the clear seconds must hold it (codex -1b #3)", () => {
    // 1:33–1:41 is 9 seconds, 95–99 hidden: 4 clear, `usable 5 s` too many
    const peel = (n: number) =>
      `1:33–1:41  [PEEL OPTION]  3(SRogue) Mortal Coil → 6(RDruid) (out of a kill window): usable ${n} s`;
    const rogue = { id: "Player-3-ROGUE", name: "3(SRogue)" };
    const scanPeel = (line: string) => {
      const kinds: string[] = [];
      run({
        lines: [line],
        units: [druid, rogue],
        start: START,
        unitOfPid: (pid: string) =>
          pid === "6" ? druid : pid === "3" ? rogue : undefined,
        bump: () => {},
        violate: (c: string, kind: string) => kinds.push(`${c}/${kind}`),
      } as any);
      return kinds;
    };
    expect(scanPeel(peel(4))).toEqual([]);
    expect(scanPeel(peel(5))).toEqual(["peelUsableStealthed/stealthed"]);
  });
});
