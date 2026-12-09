/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * T551 (GH #268 F1, 7792ca1a-r2 D3): a druid's shift into Bear Form wrote
 * rows whose current was partly rescaled ahead of the max — 97 % over the
 * old max between two 84 % readings. Such a row is on neither scale and is
 * no HP reading (`neitherScaleHpRows`, dropped by `hpReadingRows`).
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
    const rows = [...neitherScaleHpRows(u)].map((r) => r.logLine.timestamp - T);
    expect(rows).toEqual([17_561, 17_656]);
    expect(staleMaxHpRows(u).size).toBe(0);
    expect(hpReadingRows(u).map((r) => r.logLine.timestamp - T)).toEqual([
      17_000, 17_518, 18_098, 18_500,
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
