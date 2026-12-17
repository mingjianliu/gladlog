import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it, vi } from "vitest";

import {
  observationCards,
  reviewObservations,
  withObservations,
} from "../scripts/roundState/tacticalObservations";
import type { TimingInput } from "../scripts/roundState/tacticalPreflight";
import { draftFixture } from "./tacticalFixture";
const start = {
  at: 1000,
  id: "33786",
  kind: "SPELL_CAST_START",
  src: "enemy",
  dst: "unknown",
  line: 1,
  name: "Cyclone",
};
const success = {
  ...start,
  kind: "SPELL_CAST_SUCCESS",
  at: 2000,
  dst: "ally",
  line: 2,
};
const own = {
  ...start,
  at: 3000,
  id: "395152",
  name: "Ebon Might",
  src: "owner",
  line: 3,
};
const kick = {
  ...start,
  kind: "SPELL_INTERRUPT",
  at: 4000,
  id: "96231",
  name: "Rebuke",
  dst: "owner",
  line: 4,
};
const facts = {
  kick: "Rebuke",
  interrupted: "Ebon Might",
  sourceDistYd: "9.6",
  kickRangeYd: "5",
  outRangeable: "no (the spell has no cast range of its own)",
};
const event = {
  type: "kick-eaten",
  id: "kick-eaten:owner:4",
  t: 4,
  facts,
} as const;
const input: TimingInput = {
  start: 100000,
  owner: "owner",
  roster: { 1: "owner", 2: "ally", 3: "enemy" },
  enemies: ["enemy"],
  events: [event],
  actions: [start, success, own, kick],
  controls: [],
  windows: [],
  bars: [{ src: "owner", id: own.id, at: own.at, to: kick.at, end: "kicked" }],
  channels: [],
};
const read = (change: Partial<TimingInput> = {}) =>
  observationCards({ ...input, ...change }, () => []);
describe("recorded start versus hindsight", () => {
  it("never transfers a later success recipient to the start", () => {
    expect(read().casts[0].reportedAtStart).toBeNull();
    expect(
      read({ actions: [{ ...start, dst: "owner" }, success] }).casts[0]
        .reportedAtStart,
    ).toBe("1");
    expect(read({ actions: [start, start, success] }).casts).toEqual([]);
    expect(read({ actions: [{ ...start, at: 4001 }] }).casts).toEqual([]);
  });
  it("checks the enemy and millisecond strictly before each start and keeps blockers", () => {
    const ally = {
      ally: "2",
      skill: "Pummel",
      state: "restricted",
      blocking: ["1833"],
      cooldown: "unknown",
      schoolLocked: false,
      distanceYd: null,
      nominalYd: 5,
      floorOnly: false,
      sight: "unknown",
    };
    const probe = vi.fn(() => [ally]);
    const result = observationCards(input, probe);
    expect(probe.mock.calls).toEqual([
      ["enemy", 999],
      ["enemy", 2999],
    ]);
    expect(result.kicks[0].setup?.allies).toEqual([ally]);
    expect(result.casts[0].allies).toEqual([ally]);
  });
  it("separates no own range from enemy range and initial separation", () => {
    expect(read().kicks[0]).toMatchObject({
      ownReachYd: null,
      enemyNominalYd: "5",
      separationAtStartYd: "9.6",
      landedAt: 4000,
      landedFromYd: null,
    });
    expect(read({ actions: [kick, kick] }).kicks).toEqual([]);
    expect(read({ actions: [kick] }).kicks[0].setup).toBeUndefined();
    expect(
      read({ actions: [{ ...own, name: "Other" }, kick] }).kicks[0].setup,
    ).toBeUndefined();
    expect(
      read({ bars: [...input.bars, ...input.bars] }).kicks[0].setup,
    ).toBeUndefined();
  });
  it("binds channel activation independently of a cast bar", () => {
    const channel = { ...input.bars[0], end: "removed" };
    const r = read({
      channels: [channel],
      bars: [],
      actions: [{ ...own, kind: "SPELL_CAST_SUCCESS" }, kick],
    });
    expect(r.kicks[0].setup?.sample).toBe(2999);
  });
  it("reviews only linked claims and keeps the prompt opt-in", () => {
    const row: RawFinding = {
      eventIds: [event.id],
      severity: "med",
      category: "kick",
      title: "Rebuke",
      explanation: "Rebuke has no range. See Cyclone start on your healer.",
    };
    expect(reviewObservations([row], read())[0].reasons).toEqual([
      "start-target",
      "range-owner",
    ]);
    expect(
      reviewObservations([{ ...row, eventIds: ["unrelated"] }], read()),
    ).toEqual([]);
    const prompt =
      draftFixture("timing");
    expect(withObservations(prompt, read({ events: [] }))).toBe(prompt);
    expect(() =>
      withObservations(withObservations(prompt, read()), read()),
    ).toThrow();
  });
});

it("holds claims about unrecorded targets and uncertain gap closers for review", () => {
  const row: RawFinding = {
    eventIds: [event.id],
    title: "Pressure",
    severity: "med",
    category: "kick",
    explanation:
      "Save it for a Cyclone aimed at your priest. You couldn't cast out of reach.",
  };
  const c = read({
    events: [
      {
        ...event,
        facts: {
          ...facts,
          outRangeable: "no (Shadowstep ready state unknown)",
        },
      },
    ],
  });
  expect(reviewObservations([row], c)[0].reasons).toEqual([
    "start-target",
    "uncertain-distance",
  ]);
  expect(
    reviewObservations([{ ...row, explanation: "A root ended earlier." }], c),
  ).toEqual([]);
});

it("does not transfer a start distance to the later receipt", () => {
  const row: RawFinding = {
    eventIds: [event.id],
    title: "Timing",
    severity: "med",
    category: "kick",
    explanation: "Rebuke interrupted the cast from about 9.6 yards.",
  };
  expect(reviewObservations([row], read())[0].reasons).toEqual([
    "distance-time",
  ]);
  expect(
    reviewObservations(
      [{ ...row, explanation: "They used Rebuke on you from 9.6 yd." }],
      read(),
    )[0].reasons,
  ).toEqual(["distance-time"]);
  expect(
    reviewObservations(
      [
        {
          ...row,
          explanation:
            "Rebuke landed later. They were 9.6 yd away at the start.",
        },
      ],
      read(),
    ),
  ).toEqual([]);
  expect(
    reviewObservations(
      [row],
      read({
        events: [{ ...event, facts: { ...facts, kickLandedFromYd: "9.6" } }],
      }),
    ),
  ).toEqual([]);
});
