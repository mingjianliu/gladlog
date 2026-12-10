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
  it("a span starting in the second the Shadowmeld ends is clean", () => {
    expect(scan(mark("1:39–1:45"))).toEqual([]);
  });
});
