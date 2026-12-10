/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * T551 (GH #268 F1, 7792ca1a-r2 D3): a druid's shift into Bear Form wrote
 * rows whose current was partly rescaled ahead of the max — 97 % over the
 * old max between two 84 % readings. Such a row is on neither scale: its
 * reading is the one before the step carried by the heals and hits since
 * (`neitherScaleHpRows`, read in its place by `hpReadingRows`).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  hpReadingRows,
  neitherScaleHpRows,
  staleMaxHpRows,
} from "../src/utils/advancedActions";
import { getUnitHpAtTimestamp } from "../src/utils/cooldowns";
import { makeAdvancedAction, makeUnit } from "./ported/testHelpers";

const T = 1_000_000;
const row = (ms: number, max: number, cur: number): any =>
  makeAdvancedAction(T + ms, 0, 0, max, cur);

beforeAll(async () => {
  await ensureAnalysisData();
});

/** 0:17.518 84.3 %, the shift's two rows at 0:17.561 / .656 (96.9 % over the
 * old max), 0:18.098 on the new max at 84.3 % */
const bear = (extra: any[] = []) =>
  makeUnit("unit-1", {
    advancedActions: [
      row(17_000, 1_100_020, 930_000),
      row(17_518, 1_100_020, 927_117),
      row(17_561, 1_100_020, 1_066_184),
      row(17_656, 1_100_020, 1_066_184),
      row(18_098, 1_644_523, 1_387_069),
      row(18_500, 1_644_523, 1_387_069),
      ...extra,
    ],
  } as any);

describe("rows on neither scale (T551)", () => {
  it("the part-rescaled rows of a Bear Form shift", () => {
    const u = bear();
    const rows = [...neitherScaleHpRows(u)].map(([r, cur]) => [
      r.logLine.timestamp - T,
      cur,
    ]);
    // each carries the reading before the step: 927,117 (no heal, no hit)
    expect(rows).toEqual([
      [17_561, 927_117],
      [17_656, 927_117],
    ]);
    expect(staleMaxHpRows(u).size).toBe(0);
    expect(
      hpReadingRows(u).map((r) => [
        r.logLine.timestamp - T,
        r.advancedActorCurrentHp,
      ]),
    ).toEqual([
      [17_000, 930_000],
      [17_518, 927_117],
      [17_561, 927_117],
      [17_656, 927_117],
      [18_098, 1_387_069],
      [18_500, 1_387_069],
    ]);
  });

  it("the 0:18 tick reads 84, not 97", () => {
    expect(Math.round(getUnitHpAtTimestamp(bear(), T + 18_000)!)).toBe(84);
  });

  it("a real heal into the shift is HP: not flagged", () => {
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(17_518, 1_100_020, 927_117),
        row(17_561, 1_100_020, 1_066_184),
        row(18_098, 1_644_523, 1_590_000),
      ],
    } as any);
    expect(neitherScaleHpRows(u).size).toBe(0);
  });

  it("a step up with the current carried at once is the stale-max reading's", () => {
    // Fortifying Brew: the grant added to the current, the max follows
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 1_057_720, 453_513),
        row(1_100, 1_057_720, 665_067),
        row(1_300, 1_269_274, 665_067),
      ],
    } as any);
    expect(neitherScaleHpRows(u).size).toBe(0);
  });

  it("a row already on the new scale between counts too (codex -1 #1)", () => {
    // 1215 a91a6313 r2: 568,077 / 1,042,560 (54 %), a partial row, then a
    // row rescaled under the old max (848,342 = 54 % of the new max)
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 1_042_560, 568_077),
        row(1_100, 1_042_560, 653_288),
        row(1_200, 1_042_560, 848_342),
        row(1_400, 1_558_641, 848_342),
      ],
    } as any);
    expect([...neitherScaleHpRows(u).values()]).toEqual([568_077, 568_077]);
    expect(Math.round(getUnitHpAtTimestamp(u, T + 1_250)!)).toBe(54);
  });

  it("a hit inside the rows is carried (codex -1 #2)", () => {
    // a partial row, a 55,962 hit, the partial row less it, the new max
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 1_100_020, 600_000),
        row(1_100, 1_100_020, 672_109),
        row(1_300, 1_100_020, 616_147),
        row(1_500, 1_636_565, 808_000),
      ],
      damageIn: [
        {
          effectiveAmount: -55_962,
          logLine: { timestamp: T + 1_200 },
        },
      ],
    } as any);
    expect([...neitherScaleHpRows(u).values()]).toEqual([600_000, 544_038]);
    // 544,038 / 1,100,020 = 49 %, not the pre-hit 55 %
    expect(Math.round(getUnitHpAtTimestamp(u, T + 1_400)!)).toBe(49);
  });

  it("a pet's heal the parser zeroed still explains its rise (codex -1 #3)", () => {
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 549_000, 495_636),
        row(1_100, 549_000, 514_847),
        // 92.5 % of the new max: within reach of 90.3 % before the heal
        row(1_300, 700_000, 647_500),
      ],
      healIn: [
        {
          amount: 19_211,
          effectiveAmount: 0,
          logLine: { timestamp: T + 1_050 },
        },
      ],
    } as any);
    expect(neitherScaleHpRows(u).size).toBe(0);
  });

  it("the window runs from the first such row, not the reading before (codex -1 #5)", () => {
    // 605 4d147ebf r0: the reading 1,440 ms before the new max, the rows 250
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 1_100_020, 927_117),
        row(2_190, 1_100_020, 1_066_184),
        row(2_440, 1_644_523, 1_387_069),
      ],
    } as any);
    expect(neitherScaleHpRows(u).size).toBe(1);
  });

  it("too far before the new max: not looked at", () => {
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(15_000, 1_100_020, 927_117),
        row(15_100, 1_100_020, 1_066_184),
        row(18_098, 1_644_523, 1_387_069),
      ],
    } as any);
    expect(neitherScaleHpRows(u).size).toBe(0);
  });
});
