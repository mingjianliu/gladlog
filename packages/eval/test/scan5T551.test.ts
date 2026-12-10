/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t551 `neitherScaleTickRead` (T551): a tick printing a row on
 * neither scale, or leaving its unit off as at full (codex 85-tk-L11-T551-1
 * #6: a 109 % row clamped to full dropped the unit from the line, and the
 * gate, reading printed values only, never saw it).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { makeAdvancedAction } from "../../analysis/test/ported/testHelpers";
import { run } from "../scripts/scan5/t551";

const START = 1_000_000;
const row = (s: number, max: number, cur: number): any => ({
  ...makeAdvancedAction(START + s * 1000, 0, 0, max, cur),
  advancedActorId: "druid",
});

/** 0:26.0 95 %, 0:26.5 109 % over the old max (a partial rescale), 0:27.3
 * on the new max at 95 % */
const druid = {
  id: "druid",
  name: "1(FDruid)",
  advancedActions: [
    row(26, 1_000_000, 950_000),
    row(26.5, 1_000_000, 1_090_000),
    row(27.3, 1_500_000, 1_425_000),
  ],
};
const mage = { id: "mage", name: "2(FMage)", advancedActions: [] };

function scan(line: string): string[] {
  const kinds: string[] = [];
  run({
    lines: [line],
    units: [druid, mage],
    players: [druid, mage],
    start: START,
    unitOfPid: (pid: string) =>
      pid === "1" ? druid : pid === "2" ? mage : undefined,
    bump: () => {},
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as any);
  return kinds;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 neitherScaleTickRead (T551)", () => {
  it("a unit left off at full while its reading is 95: omitted", () => {
    expect(scan("0:27  [STATE]   friends 2(FMage):74")).toEqual(["omitted"]);
  });
  it("the unit printed at its reading: clean", () => {
    expect(scan("0:27  [STATE]   friends 1(FDruid):95 2(FMage):74")).toEqual(
      [],
    );
  });
});
