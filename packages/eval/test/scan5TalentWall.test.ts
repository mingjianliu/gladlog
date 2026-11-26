/**
 * scan5 `talentWallPrinted` (pipeline T247): the wall's reduction is read
 * from the hits at its two edges, component by component — not from the
 * round's median.
 */
import { describe, expect, it } from "vitest";

import {
  EDGE_GUARD_MS,
  EDGE_MS,
  edgeReduction,
  type IWallHit,
} from "../scripts/scan5/talentWall";

const RUN: [number, number] = [100_000, 112_000];
const yes = () => true;
const hit = (ms: number, component: string, ratio: number): IWallHit => ({
  ms,
  component,
  ratio,
});

describe("scan5 talentWallPrinted — edge comparator", () => {
  it("three components either side of the edges: the median ratio", () => {
    const read = edgeReduction(
      [
        // start edge: A 0.9 → 0.63, B 0.8 → 0.56
        hit(98_000, "A", 0.9),
        hit(101_000, "A", 0.63),
        hit(99_000, "B", 0.8),
        hit(102_000, "B", 0.56),
        // end edge: C 0.5 inside, 0.714 outside
        hit(111_000, "C", 0.5),
        hit(113_000, "C", 0.714),
      ],
      RUN,
      yes,
      yes,
    );
    expect(read?.components).toBe(3);
    expect(read!.reduction).toBeCloseTo(0.3, 2);
  });

  it("the round's other hits of the spell are not read", () => {
    // far from both edges: a 0.4 outside 30 s earlier would have said 0 %
    expect(
      edgeReduction(
        [hit(70_000, "A", 0.63), hit(106_000, "A", 0.63)],
        RUN,
        yes,
        yes,
      ),
    ).toBeUndefined();
    expect(EDGE_MS).toBeLessThan(30_000);
  });

  it("a component at 1.0 on both sides measures nothing", () => {
    const base = [
      hit(98_000, "A", 0.9),
      hit(101_000, "A", 0.63),
      hit(99_000, "B", 0.8),
      hit(102_000, "B", 0.56),
    ];
    expect(
      edgeReduction(
        [...base, hit(99_500, "copy", 1), hit(100_500, "copy", 1)],
        RUN,
        yes,
        yes,
      ),
    ).toBeUndefined(); // two real components only
  });

  it("rows on the edge itself, under another wall, or outside but not clean are left out", () => {
    const three = [
      hit(98_000, "A", 0.9),
      hit(101_000, "A", 0.63),
      hit(99_000, "B", 0.8),
      hit(102_000, "B", 0.56),
      hit(111_000, "C", 0.5),
    ];
    // C's outside row sits inside the guard
    expect(
      edgeReduction(
        [...three, hit(RUN[1] + EDGE_GUARD_MS - 1, "C", 0.714)],
        RUN,
        yes,
        yes,
      ),
    ).toBeUndefined();
    // C's outside row lies under another table aura
    expect(
      edgeReduction(
        [...three, hit(113_000, "C", 0.714)],
        RUN,
        yes,
        (ms) => ms !== 113_000,
      ),
    ).toBeUndefined();
    // C's inside row shares the wall with another one
    expect(
      edgeReduction(
        [...three, hit(113_000, "C", 0.714)],
        RUN,
        (ms) => ms !== 111_000,
        yes,
      ),
    ).toBeUndefined();
  });

  it("divided components are no reading (review 85-tk-L3-T247-1 #5)", () => {
    // two hits the wall cut by a third, three damage copies it never touched
    const read = edgeReduction(
      [
        hit(98_000, "A", 0.9),
        hit(101_000, "A", 0.56),
        hit(99_000, "B", 0.8),
        hit(102_000, "B", 0.52),
        hit(98_500, "X", 0.9),
        hit(101_500, "X", 0.9),
        hit(98_600, "Y", 0.8),
        hit(101_600, "Y", 0.8),
        hit(98_700, "Z", 0.7),
        hit(101_700, "Z", 0.7),
      ],
      RUN,
      yes,
      yes,
    );
    expect(read).toBeUndefined(); // 3 of 5 at 1.00: under AGREE_SHARE
  });

  it("a hit at the other edge's own millisecond is on neither side (#6)", () => {
    const short: [number, number] = [100_000, 103_000];
    expect(
      edgeReduction(
        ["A", "B", "C"].flatMap((c) => [
          hit(99_000, c, 0.8),
          hit(103_000, c, 0.8),
        ]),
        short,
        yes,
        yes,
      ),
    ).toBeUndefined();
  });

  it("a component votes once, whichever number of edges read it (review 1b #3)", () => {
    // one real component (0.7) and one damage copy read at BOTH edges
    const hits = [
      hit(98_000, "real", 0.9),
      hit(101_000, "real", 0.63),
      hit(98_500, "copy", 0.8),
      hit(101_500, "copy", 0.8),
      hit(111_500, "copy", 0.8),
      hit(113_000, "copy", 0.8),
    ];
    // two distinct components: no reading, though three ratios exist
    expect(edgeReduction(hits, RUN, yes, yes)).toBeUndefined();
  });

  it("three of four components agreeing is a reading, two of three is not", () => {
    const pair = (c: string, inside: number) => [
      hit(98_000, c, 1),
      hit(101_000, c, inside),
    ];
    expect(
      edgeReduction(
        [
          ...pair("A", 0.7),
          ...pair("B", 0.7),
          ...pair("C", 0.7),
          ...pair("D", 0.99),
        ],
        RUN,
        yes,
        yes,
      )?.components,
    ).toBe(4);
    expect(
      edgeReduction(
        [...pair("A", 0.7), ...pair("B", 0.99), ...pair("C", 0.99)],
        RUN,
        yes,
        yes,
      ),
    ).toBeUndefined();
  });
});
