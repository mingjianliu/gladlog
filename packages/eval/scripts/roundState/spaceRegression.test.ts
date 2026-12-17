import { describe, expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeSpellCastEvent,
  makeUnit,
} from "../../../analysis/test/ported/testHelpers";
import { spaceReader, type SpaceRow } from "./spaceCapture";
import {
  paradoxLabels,
  referenceCoverage,
  regressions,
  scoreSpace,
  summarize,
} from "./spaceRegression";
const labels = paradoxLabels(
  "ID,LabelID,SpellID\n1,16,853\n2,16,366155\n3,2695,123\n4,16,123",
);
const base: SpaceRow = {
  zone: "980",
  ms: 100,
  line: 1,
  spell: "366155",
  distance: 50.7,
  upper: 32,
  aura: true,
  move: null,
  sight: true,
  outcome: "success",
};
describe("space regression", () => {
  it("applies a known label to reach once and never doubles the tolerance", () => {
    expect(scoreSpace(base, labels, "current").range).toBe(true);
    expect(scoreSpace(base, labels, "aura")).toMatchObject({
      upper: 62,
      range: false,
    });
    expect(
      scoreSpace({ ...base, distance: 62.1 }, labels, "combined").range,
    ).toBe(true);
    expect(scoreSpace({ ...base, aura: false }, labels, "combined").range).toBe(
      true,
    );
  });
  it("keeps missing evidence and overlapping modifiers unknown", () => {
    for (const r of [
      { ...base, upper: null },
      { ...base, spell: "123" },
      { ...base, distance: null },
    ]) {
      expect(scoreSpace(r, labels, "combined").range).toBeNull();
    }
    expect(
      scoreSpace({ ...base, spell: "999" }, labels, "combined").upper,
    ).toBe(32);
    expect(() => paradoxLabels("ID,LabelID,SpellID")).toThrow();
  });
  it("counts a dual conflict once, with a withdrawal distinct from a correction", () => {
    const row = { ...base, sight: false, move: "119996" };
    expect(summarize([row], labels, "current")).toMatchObject({
      range: 1,
      sight: 1,
      conflicts: 1,
    });
    expect(summarize([row], labels, "combined")).toMatchObject({
      resolved: 0,
      withdrawn: 1,
      rangeUnknown: 1,
      sightUnknown: 1,
    });
    expect(summarize([base], labels, "combined")).toMatchObject({
      resolved: 1,
      withdrawn: 0,
    });
  });
  it("matches failure reasons separately and retains unknowns in the denominators", () => {
    expect(
      summarize(
        [
          { ...base, outcome: "sight", sight: false },
          { ...base, outcome: "range", move: "1953" },
        ],
        labels,
        "combined",
      ),
    ).toMatchObject({
      success: 0,
      rangeFails: 1,
      rangeHits: 0,
      rangeAbstain: 1,
      sightFails: 1,
      sightHits: 1,
    });
  });
  it("waits for a later sample after transfer and ignores later cast lines", () => {
    const e = makeSpellCastEvent("119996", 100, "player-1");
    e.logLine.lineIndex = 4;
    const u = makeUnit("player-1", {
      spellCastEvents: [e],
      advancedActions: [100, 300].map((ms) => ({
        ...makeAdvancedAction(ms, 9, 7),
        advancedActorId: "player-1",
      })),
    });
    const read = spaceReader(u);
    expect(read(100, 3).move).toBeNull();
    expect(read(100, 5).move).toBe("119996");
    expect(read(298, 6).move).toBe("119996");
    expect(read(300, 7).move).toBeNull();
  });
});

it("rejects losing even one correctly detected failed cast", () => {
  const fail = { ...base, outcome: "range" as const };
  expect(regressions([base, fail], labels)).toEqual([fail]);
  const blocked = {
    ...base,
    sight: false,
    move: "1953",
    outcome: "sight" as const,
  };
  expect(regressions([blocked], labels)).toEqual([blocked]);
});

it("does not promote a numeric cast reference into an eligibility verdict", () => {
  const ref = { yards: 40, unitTarget: true, mismatch: false };
  const event = { ...base, distance: 30, upper: null, rangeReference: ref };
  const rows: SpaceRow[] = [
    event,
    base,
    { ...event, outcome: "range" },
    { ...event, distance: null },
    { ...event, rangeReference: null },
    { ...event, rangeReference: { ...ref, unitTarget: false } },
    { ...event, distance: 50, rangeReference: { ...ref, mismatch: true } },
  ];
  expect(referenceCoverage(rows)).toEqual({
    unknown: 5,
    missingDistance: 1,
    missingRange: 1,
    mismatch: 1,
    unitReference: 1,
    unverifiedTarget: 1,
  });
  expect(summarize(rows, labels, "current")).toMatchObject({
    rangeUnknown: 5,
    rangeFails: 1,
    rangeAbstain: 1,
  });
});
