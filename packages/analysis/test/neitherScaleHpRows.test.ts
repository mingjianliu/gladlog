/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * T551 (GH #268 F1, 7792ca1a-r2 D3): a druid's shift into Bear Form wrote
 * rows whose current was partly rescaled ahead of the max — 97 % over the
 * old max between two 84 % readings. Such a row is on neither scale: its
 * reading is the first new-max row's taken back over the heals and hits
 * between (`neitherScaleHpRows`, read in its place by `hpReadingRows`).
 */
import { CombatUnitType } from "@gladlog/parser-compat";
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
/** a current over the new max `m1` as one over the old max `m0` */
const back = (cur: number, m0: number, m1: number) =>
  Math.round((cur * m0) / m1);
const values = (u: any) =>
  [...neitherScaleHpRows(u).values()].map((v) => Math.round(v));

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
  it("does not rescan distant combat rows for every pair in a single step", () => {
    const u = bear();
    let reads = 0;
    const distant = Array.from({ length: 256 }, (_, offset) => ({
      get logLine() {
        reads++;
        return { timestamp: T + offset };
      },
      effectiveAmount: -500,
    }));
    u.damageIn = distant as any;
    staleMaxHpRows(u);
    reads = 0;
    const v = back(1_387_069, 1_100_020, 1_644_523);
    expect(values(u)).toEqual([v, v]);
    expect(reads).toBeLessThanOrEqual(distant.length * 2);
  });

  it("keeps both boundary milliseconds and line order even for unordered hits", () => {
    const before = row(1_000, 1_100_020, 600_000);
    const between = row(3_900, 1_100_020, 720_000);
    const after = row(4_000, 1_644_523, 800_000);
    before.logLine.lineIndex = 5;
    after.logLine.lineIndex = 20;
    const hit = (ms: number, lineIndex: number, amount: number) => ({
      logLine: { timestamp: T + ms, lineIndex },
      effectiveAmount: -amount,
    });
    const u = makeUnit("unit-1", {
      advancedActions: [before, between, after],
      damageIn: [hit(4_000, 21, 400_000), hit(4_000, 20, 35_000),
        hit(1_000, 6, 30_000), hit(1_000, 5, 400_000)],
    } as any);
    expect(values(u)).toEqual([back(835_000, 1_100_020, 1_644_523)]);
  });

  it("the part-rescaled rows of a Bear Form shift", () => {
    const u = bear();
    const rows = [...neitherScaleHpRows(u)].map(([r, cur]) => [
      r.logLine.timestamp - T,
      Math.round(cur),
    ]);
    // each reads the new max's 1,387,069 taken back (no heal, no hit)
    const v = back(1_387_069, 1_100_020, 1_644_523);
    expect(rows).toEqual([
      [17_561, v],
      [17_656, v],
    ]);
    expect(staleMaxHpRows(u).size).toBe(0);
    expect(
      hpReadingRows(u).map((r) => [
        r.logLine.timestamp - T,
        Math.round(r.advancedActorCurrentHp),
      ]),
    ).toEqual([
      [17_000, 930_000],
      [17_518, 927_117],
      [17_561, v],
      [17_656, v],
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
    const v = back(848_342, 1_042_560, 1_558_641);
    expect(values(u)).toEqual([v, v]);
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
    // the row before the hit: the new max's 808,000 + the hit, taken back
    expect(values(u)).toEqual([
      back(808_000 + 55_962, 1_100_020, 1_636_565),
      back(808_000, 1_100_020, 1_636_565),
    ]);
    // 49 %, not the pre-hit 55 %
    expect(Math.round(getUnitHpAtTimestamp(u, T + 1_400)!)).toBe(49);
  });

  it("a pet's heal the parser zeroed still explains its rise (codex -1 #3)", () => {
    const u = makeUnit("Pet-0-1", {
      type: CombatUnitType.Pet,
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

  it("a row the new max recovers on the old scale is a reading (codex -1b #1)", () => {
    // 605 ba4a6967 r0: an unlogged rise under Polymorph, then 872,556 /
    // 982,480 rescaled whole by 1.1 to the new max
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 982_480, 835_000),
        row(1_100, 982_480, 872_556),
        row(1_300, 1_080_728, 959_812),
      ],
    } as any);
    expect(neitherScaleHpRows(u).size).toBe(0);
  });

  it("an additive grant inside the rows is read back from the new max (codex -1b #2)", () => {
    // 605 17664ae3 r1: Rallying Cry's 163,577 on the current under the old
    // max, the new max 755 ms after a 5,621 hit, 13 healed between
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 962_220, 783_270),
        row(1_100, 962_220, 941_226),
        row(1_855, 1_125_797, 941_239),
      ],
      damageIn: [
        { effectiveAmount: -5_621, logLine: { timestamp: T + 1_050 } },
      ],
      healIn: [
        { amount: 13, effectiveAmount: 13, logLine: { timestamp: T + 1_800 } },
      ],
    } as any);
    expect(values(u)).toEqual([back(941_226, 962_220, 1_125_797)]);
    expect(Math.round(getUnitHpAtTimestamp(u, T + 1_500)!)).toBe(84);
  });

  it("a player's full overheal is no heal (codex -1b #4)", () => {
    // 605 4d147ebf r0: a Word of Glory all overheal into the shift
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 1_100_020, 927_117),
        row(1_100, 1_100_020, 1_066_184),
        row(1_300, 1_644_523, 1_387_069),
      ],
      healIn: [
        {
          amount: 120_000,
          effectiveAmount: 0,
          logLine: { timestamp: T + 1_050 },
        },
      ],
    } as any);
    expect(neitherScaleHpRows(u).size).toBe(1);
  });

  it("a row already on the new scale within 5 points of the old one stays in the run (codex -1c #1)", () => {
    // 605 1fe176c6 r0 3:04 shape: 491,168 under the old max with the grant
    // on it, the new max's first row a 168 hit later at 491,000
    const u = makeUnit("unit-1", {
      advancedActions: [
        row(1_000, 1_227_876, 400_000),
        row(1_100, 1_227_876, 491_168),
        row(1_300, 1_352_876, 491_000),
      ],
      damageIn: [{ effectiveAmount: -168, logLine: { timestamp: T + 1_200 } }],
    } as any);
    expect(values(u)).toEqual([back(491_168, 1_227_876, 1_352_876)]);
    expect(Math.round(getUnitHpAtTimestamp(u, T + 1_150)!)).toBe(36);
  });
});
