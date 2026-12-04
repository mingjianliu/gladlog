/**
 * scan5/t194a `statedInstantInZoneBand`: a round inside a later region's
 * ruled go-live band is an inventory row (`regional band (ruled): …`) even
 * where T438's `REGIONAL_BAND_TAKES` pins both `zoneBandTakes` choices to one
 * side — membership is classified before the ambiguity test (bundle 1
 * assembly review 80-WSL-B284-1 #4; archive 5c48e842, EU 08-18 18:54 UTC,
 * six rounds, zero rows before the fix). Synthetic rows.
 */
import { describe, expect, it } from "vitest";

import { HOTFIX_2026_08_18_EPOCH_MS } from "../../analysis/src/utils/logEra";
import type { IRoundCtx } from "../scripts/scan5/ctx";
import { outOfTotalKind, run } from "../scripts/scan5/t194a";

function zoneBandRows(startMs: number, region: string) {
  const u = {
    id: "u",
    name: "U",
    spec: "70",
    auraEvents: [],
    spellCastEvents: [],
    deathRecords: [],
    logClockOffsetMs: 0,
    logRegion: region,
  };
  const out: Array<{ check: string; kind: string }> = [];
  run({
    firstOwnerOfRound: true,
    start: startMs,
    roundEndAt: startMs + 120_000,
    roundKey: "a|1",
    legacy: {
      startTime: startMs,
      endTime: startMs + 120_000,
      units: { u },
      logClockOffsetMs: 0,
      logRegion: region,
    },
    players: [u],
    units: [u],
    lines: [],
    bump: () => undefined,
    violate: (check: string, kind: string) => out.push({ check, kind }),
  } as unknown as IRoundCtx);
  return out.filter((x) => x.check === "statedInstantInZoneBand");
}

describe("scan5/t194a statedInstantInZoneBand: regional band rows", () => {
  it("EU 08-18 18:54 UTC(热修 EU 带内):仍出一条 ruled 行,且不计入总数", () => {
    const r = zoneBandRows(
      HOTFIX_2026_08_18_EPOCH_MS + (3 * 60 + 54) * 60_000,
      "EU",
    ).filter((x) => x.kind.includes("HOTFIX_2026_08_18_EPOCH_MS"));
    expect(r.map((x) => x.kind)).toEqual([
      "regional band (ruled): HOTFIX_2026_08_18_EPOCH_MS",
    ]);
    expect(outOfTotalKind(r[0]!.check, r[0]!.kind)).toBe(true);
  });
  it("EU 带结束之后(08-19 10:00 UTC):这次热修不再出 regional 行", () => {
    const r = zoneBandRows(
      HOTFIX_2026_08_18_EPOCH_MS + 19 * 3_600_000,
      "EU",
    ).filter((x) =>
      x.kind.startsWith("regional band (ruled): HOTFIX_2026_08_18"),
    );
    expect(r).toEqual([]);
  });
});
