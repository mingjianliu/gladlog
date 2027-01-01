/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * Pipeline T674 (codex research candres-1 C1), shaped on 4da68e83 r2: the
 * Germination row an Overgrowth bundle writes 3 ms ahead of the Tree of
 * Life press that spent the buff is no press — `overgrowthBundleRowsOf`
 * picks it, and scan5 `t674` flags a cast line or fold it fed.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { SPAM_FOLD_THRESHOLD } from "@gladlog/analysis/src/context/timelineSections/healerCastGapFiller";
import { overgrowthBundleRowsOf } from "@gladlog/analysis/src/utils/overgrowthBundle";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t674";

const START = 1_000_000;
const at = (s: number) => START + Math.round(s * 1000);
const GERMINATION = "155777";
const TREE = "33891";
const OVERGROWTH = "1301989";

const cast = (id: string, s: number, name = id) => ({
  spellId: id,
  spellName: name,
  srcUnitId: "druid",
  destUnitId: "ally",
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(s) },
});

function druid(germinationPresses: number) {
  const bundle = cast(GERMINATION, 28.172, "Rejuvenation (Germination)");
  return {
    bundle,
    unit: {
      id: "druid",
      auraEvents: [
        {
          spellId: OVERGROWTH,
          srcUnitId: "druid",
          destUnitId: "druid",
          logLine: { event: LogEvent.SPELL_AURA_REMOVED, timestamp: at(28.173) },
        },
      ],
      spellCastEvents: [
        bundle,
        cast(TREE, 28.176, "Incarnation: Tree of Life"),
        ...Array.from({ length: germinationPresses }, (_, i) =>
          cast(GERMINATION, 37 + i * 5, "Rejuvenation (Germination)"),
        ),
      ],
    },
  };
}

function scan(lines: string[], presses: number): string[] {
  const hits: string[] = [];
  const { unit } = druid(presses);
  run({
    lines,
    start: START,
    roundEndAt: at(200),
    owner: unit,
    bump: () => {},
    violate: (check: string, kind: string) => hits.push(`${check}|${kind}`),
  } as any);
  return hits;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T674 Overgrowth bundle rows", () => {
  it("selects only the Germination row 3 ms before Tree of Life", () => {
    const { unit, bundle } = druid(3);
    const rows = overgrowthBundleRowsOf(unit as any, unit.spellCastEvents);
    expect([...rows]).toEqual([bundle]);
  });
  it("requires a logged Overgrowth removal", () => {
    const { unit } = druid(3);
    unit.auraEvents = [];
    expect(overgrowthBundleRowsOf(unit as any, unit.spellCastEvents).size).toBe(0);
  });
  it("flags eleven presses folded with one bundle row but accepts twelve real presses", () => {
    const fold = "0:28  [YOU] [CAST]   Rejuvenation (Germination) (x12 over 79s) → various";
    expect(scan([fold], SPAM_FOLD_THRESHOLD - 1)).toEqual(["castBundleFold|fold"]);
    expect(scan([fold], SPAM_FOLD_THRESHOLD)).toEqual([]);
  });
  it("accepts a two-press same-target run below the threshold", () => {
    expect(
      scan(["0:37  [YOU] [CAST]   Rejuvenation (Germination) (x2 over 5s) → ally"], 2),
    ).toEqual([]);
  });
  it("flags a bundle printed alone unless a real press shares its second", () => {
    expect(
      scan(["0:28  [YOU] [CAST]   Rejuvenation (Germination) → 2(DEvoker)"], 3),
    ).toEqual(["castBundleRow|row"]);
    expect(
      scan(["0:37  [YOU] [CAST]   Rejuvenation (Germination) → 2(DEvoker)"], 3),
    ).toEqual([]);
  });
});

it("accepts an eleven-press run on one target at the fold boundary", () => {
  const line = "0:37  [YOU] [CAST]   Rejuvenation (Germination) (x11 over 50s) → 2(BMHunter)";
  expect(scan([line], 11)).toEqual([]);
  expect(scan([line.replace("x11", "x12")], 11)).toEqual(["castBundleFold|fold"]);
});
