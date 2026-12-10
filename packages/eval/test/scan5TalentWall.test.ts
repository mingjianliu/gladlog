/**
 * scan5 `talentWallPrinted` (pipeline T247): the wall's reduction is read
 * from the hits at each of its edges, component by component — not from the
 * round's median, and never the two edges pooled.
 */
import { describe, expect, it } from "vitest";

import {
  EDGE_GUARD_MS,
  EDGE_MS,
  edgeReadings,
  edgeStateReader,
  type IWallHit,
  nameToAuras,
} from "../scripts/scan5/talentWall";

const RUN: [number, number] = [100_000, 112_000];
const yes = () => true;
const hit = (ms: number, component: string, ratio: number): IWallHit => ({
  ms,
  component,
  ratio,
});
/** one component across the opening edge: `outside` before, `inside` after */
const open = (c: string, inside: number, outside = 1) => [
  hit(98_000, c, outside),
  hit(101_000, c, inside),
];
/** …and across the closing edge */
const close = (c: string, inside: number, outside = 1) => [
  hit(111_000, c, inside),
  hit(113_000, c, outside),
];

describe("scan5 talentWallPrinted — edge comparator", () => {
  it("three components across one edge: that edge's median ratio", () => {
    const r = edgeReadings(
      [...open("A", 0.63, 0.9), ...open("B", 0.56, 0.8), ...open("C", 0.7)],
      RUN,
      yes,
      yes,
    );
    expect(r).toHaveLength(1);
    expect(r[0]!.edge).toBe("open");
    expect(r[0]!.components).toBe(3);
    expect(r[0]!.reduction).toBeCloseTo(0.3, 2);
  });

  it("the edges are read apart, never pooled (review 1c #1)", () => {
    // two components at the start and one at the end: three ratios, but no
    // edge has three
    expect(
      edgeReadings(
        [...open("A", 0.7), ...open("B", 0.7), ...close("C", 0.7)],
        RUN,
        yes,
        yes,
      ),
    ).toEqual([]);
    // each edge with its own three: two readings
    const both = edgeReadings(
      [
        ...open("A", 0.67),
        ...open("B", 0.67),
        ...open("C", 0.67),
        ...close("A", 0.6),
        ...close("B", 0.6),
        ...close("C", 0.6),
      ],
      RUN,
      yes,
      yes,
    );
    expect(both.map((r) => r.edge)).toEqual(["open", "close"]);
    expect(both[0]!.reduction).toBeCloseTo(0.33, 2);
    expect(both[1]!.reduction).toBeCloseTo(0.4, 2);
  });

  it("only the edges the line owns are read (review 1c #3, #5)", () => {
    const hits = [
      ...open("A", 0.7),
      ...open("B", 0.7),
      ...open("C", 0.7),
      ...close("A", 0.85),
      ...close("B", 0.85),
      ...close("C", 0.85),
    ];
    expect(
      edgeReadings(hits, RUN, yes, yes, { open: false, close: true }).map(
        (r) => r.edge,
      ),
    ).toEqual(["close"]);
    expect(
      edgeReadings(hits, RUN, yes, yes, { open: true, close: false }).map(
        (r) => r.edge,
      ),
    ).toEqual(["open"]);
  });

  it("the round's other hits of the spell are not read", () => {
    // far from both edges: a 0.4 outside 30 s earlier would have said 0 %
    expect(
      edgeReadings(
        ["A", "B", "C"].flatMap((c) => [
          hit(70_000, c, 0.63),
          hit(106_000, c, 0.63),
        ]),
        RUN,
        yes,
        yes,
      ),
    ).toEqual([]);
    expect(EDGE_MS).toBeLessThan(30_000);
  });

  it("a component at 1.0 on both sides measures nothing", () => {
    expect(
      edgeReadings(
        [...open("A", 0.63, 0.9), ...open("B", 0.56, 0.8), ...open("copy", 1)],
        RUN,
        yes,
        yes,
      ),
    ).toEqual([]); // two real components only
  });

  it("rows on the edge itself, under another wall, or outside but not clean are left out", () => {
    const two = [
      ...close("A", 0.7),
      ...close("B", 0.7),
      hit(111_000, "C", 0.7),
    ];
    // C's outside row sits inside the guard
    expect(
      edgeReadings(
        [...two, hit(RUN[1] + EDGE_GUARD_MS - 1, "C", 1)],
        RUN,
        yes,
        yes,
      ),
    ).toEqual([]);
    // C's outside row lies under another reduction
    expect(
      edgeReadings(
        [...two, hit(113_500, "C", 1)],
        RUN,
        yes,
        (ms) => ms !== 113_500,
      ),
    ).toEqual([]);
    // C's inside row shares the wall with another one
    expect(
      edgeReadings(
        [...two, hit(113_500, "C", 1)],
        RUN,
        (ms) => ms !== 111_000,
        yes,
      ),
    ).toEqual([]);
    // …and with all three clean it is a reading
    expect(
      edgeReadings([...two, hit(113_500, "C", 1)], RUN, yes, yes),
    ).toHaveLength(1);
  });

  it("divided components are no reading (review 1 #5, 1b #3)", () => {
    // three of four agreeing is a reading
    expect(
      edgeReadings(
        [
          ...open("A", 0.7),
          ...open("B", 0.7),
          ...open("C", 0.7),
          ...open("D", 0.99),
        ],
        RUN,
        yes,
        yes,
      )[0]?.components,
    ).toBe(4);
    // two of three is not: a real component beside two damage copies
    expect(
      edgeReadings(
        [...open("A", 0.7), ...open("B", 0.99), ...open("C", 0.99)],
        RUN,
        yes,
        yes,
      ),
    ).toEqual([]);
  });

  it("a hit at the other edge's own millisecond is on neither side (review 1 #6)", () => {
    const short: [number, number] = [100_000, 103_000];
    expect(
      edgeReadings(
        ["A", "B", "C"].flatMap((c) => [
          hit(99_000, c, 0.8),
          hit(103_000, c, 0.8),
        ]),
        short,
        yes,
        yes,
      ),
    ).toEqual([]);
  });
});

describe("scan5 talentWallPrinted — printed name to aura ids (T295)", () => {
  it("a name printed for several talented auras keeps every id", () => {
    // Holy's Divine Protection 498 and Protection / Retribution's 403876
    // print under one name; a one-id map dropped 498
    expect([...(nameToAuras.get("Divine Protection") ?? [])].sort()).toEqual([
      "403876",
      "498",
    ]);
  });
});

describe("scan5 talentWallPrinted — the state a hit lands in (pipeline T535, GH #247)", () => {
  const aura = (
    event: string,
    spellId: string,
    ms: number,
    src: string,
    dest = "victim",
    amount?: number,
  ) => ({
    spellId,
    srcUnitId: src,
    destUnitId: dest,
    amount,
    auraType: "DEBUFF",
    logLine: { event, timestamp: ms },
  });
  const SPHERE = "411038";
  const HAUNT = "48181";
  const WAR = "327096";
  const DEVOTION = "465";

  it("a damage-taken debuff on the unit changes every attacker's state, at its own rows", () => {
    const victim = {
      id: "victim",
      auraEvents: [
        aura("SPELL_AURA_APPLIED", SPHERE, 100_000, "lock"),
        aura("SPELL_AURA_REFRESH", SPHERE, 103_000, "lock"),
        aura("SPELL_AURA_REMOVED", SPHERE, 110_000, "lock"),
      ],
    };
    const state = edgeStateReader(victim, [victim]);
    expect(state(99_999, "mage")).toBe("");
    expect(state(100_000, "mage")).toBe(state(105_000, "rogue"));
    expect(state(105_000, "mage")).not.toBe("");
    expect(state(110_000, "mage")).toBe("");
  });

  it("an attacker's own amp is a state of that attacker's and its pets' hits only", () => {
    const victim = {
      id: "victim",
      auraEvents: [aura("SPELL_AURA_APPLIED", HAUNT, 100_000, "lock")],
    };
    const pet = { id: "felhunter", ownerId: "lock", auraEvents: [] };
    const state = edgeStateReader(victim, [victim, pet]);
    expect(state(101_000, "lock")).not.toBe("");
    expect(state(101_000, "felhunter")).toBe(state(101_000, "lock"));
    expect(state(101_000, "mage")).toBe("");
  });

  it("each stack count is its own state", () => {
    const victim = {
      id: "victim",
      auraEvents: [
        aura("SPELL_AURA_APPLIED", WAR, 100_000, "dk"),
        aura("SPELL_AURA_APPLIED_DOSE", WAR, 102_000, "dk", "victim", 2),
        aura("SPELL_AURA_REFRESH", WAR, 103_000, "dk"),
        aura("SPELL_AURA_REMOVED_DOSE", WAR, 106_000, "dk", "victim", 1),
      ],
    };
    const state = edgeStateReader(victim, [victim]);
    expect(state(101_000, "dk")).not.toBe(state(102_500, "dk"));
    // a refresh keeps the count
    expect(state(102_500, "dk")).toBe(state(104_000, "dk"));
    expect(state(107_000, "dk")).toBe(state(101_000, "dk"));
  });

  it("an aura first seen at its removal was on since before the round", () => {
    const victim = {
      id: "victim",
      auraEvents: [aura("SPELL_AURA_REMOVED", DEVOTION, 100_000, "paladin")],
    };
    const state = edgeStateReader(victim, [victim]);
    expect(state(50_000, "mage")).not.toBe("");
    expect(state(100_500, "mage")).toBe("");
  });

  it("Devotion Aura under its paladin's Aura Mastery is another state", () => {
    const victim = {
      id: "victim",
      auraEvents: [aura("SPELL_AURA_APPLIED", DEVOTION, 90_000, "paladin")],
    };
    const paladin = {
      id: "paladin",
      auraEvents: [
        {
          ...aura("SPELL_AURA_APPLIED", "31821", 100_000, "paladin", "paladin"),
          auraType: "BUFF",
        },
        {
          ...aura("SPELL_AURA_REMOVED", "31821", 108_000, "paladin", "paladin"),
          auraType: "BUFF",
        },
      ],
    };
    const state = edgeStateReader(victim, [victim, paladin]);
    expect(state(95_000, "mage")).not.toBe(state(104_000, "mage"));
    expect(state(95_000, "mage")).toBe(state(109_000, "mage"));
  });

  it("Windveil on the unit is a state of every attacker's hits (T535 follow-up, bf182e5d r1)", () => {
    const victim = {
      id: "victim",
      auraEvents: [
        aura("SPELL_AURA_APPLIED", "355634", 100_000, "other"),
        aura("SPELL_AURA_REMOVED", "355634", 110_000, "other"),
      ],
    };
    const state = edgeStateReader(victim, [victim]);
    expect(state(105_000, "mage")).not.toBe(state(99_000, "mage"));
    expect(state(111_000, "mage")).toBe(state(99_000, "mage"));
  });
});
