import { expect, it } from "vitest";

import { getUnitRawPositionAtTime } from "../src/utils/losAnalysis";
import { makeReviewPosition } from "../src/utils/replayPosition";
import { makeEventHealthReader } from "../src/utils/roundSamples";
import { vitalTimeline } from "../src/utils/roundState";
import { makeAdvancedAction, makeUnit } from "./ported/testHelpers";

function sample(
  t: number,
  lineIndex: number | undefined,
  hp: number,
  x: number,
) {
  const row = makeAdvancedAction(t, x, 5, 100, hp);
  row.logLine.lineIndex = lineIndex;
  return row;
}
const unit = (...advancedActions: ReturnType<typeof sample>[]) =>
  makeUnit("unit-1", { advancedActions });

it("reads an event's own line and the frame's last row at the same millisecond", () => {
  const u = unit(
    sample(1000, 1, 75, 1),
    sample(1000, 2, 20, 2),
    sample(1000, 3, 30, 3),
  );
  const read = makeEventHealthReader(u, 2000);
  expect(read({ timestamp: 1000, lineIndex: 2 }, 55).range).toEqual({
    hpBeforePct: 75,
    hpAfterPct: 20,
  });
  expect(read({ timestamp: 1000, lineIndex: 3 }, -10).range).toEqual({
    hpBeforePct: 20,
    hpAfterPct: 30,
  });
  expect(vitalTimeline(u)(1000).hp).toBe(30);
  for (const lineIndex of [99, undefined])
    expect(read({ timestamp: 1000, lineIndex }, 1).range).toBeUndefined();
  expect(read({ timestamp: 999, lineIndex: 1 }, 1)).toEqual({
    thresholdMax: 100,
    range: undefined,
  });
});

it("keeps only unambiguous legacy matches and never borrows a foreign or invalid sample", () => {
  const foreign = { ...sample(1000, 1, 80, 1), advancedActorId: "other" };
  const u = unit(
    foreign,
    sample(1000, undefined, 50, 2),
    sample(1100, 2, 120, 2),
    sample(1600, 3, 55, 2),
  );
  // makeUnit normally stamps every sample with the owner.
  u.advancedActions[0]!.advancedActorId = "other";
  const read = makeEventHealthReader(u, 1500);
  expect(read({ timestamp: 1000 }, 0).range?.hpAfterPct).toBe(50);
  expect(read({ timestamp: 1100, lineIndex: 2 }, 0).range).toBeUndefined();
  expect(read({ timestamp: 1600, lineIndex: 3 }, 0).range).toBeUndefined();
  const duplicate = makeEventHealthReader(
    unit(sample(1000, 1, 80, 1), sample(1000, 1, 40, 2)),
    2000,
  );
  expect(duplicate({ timestamp: 1000, lineIndex: 1 }, 0).range).toBeUndefined();
});

it("uses the first raw tie for sight and the last past row for interpolation", () => {
  const u = unit(
    sample(100, 1, 80, 1),
    sample(100, 2, 60, 2),
    sample(200, 3, 60, 4),
  );
  const review = makeReviewPosition(u);
  expect(getUnitRawPositionAtTime(u, 150, 50)).toEqual({ x: 1, y: 5 });
  expect(review(150).raw.sampleLine).toBe(1);
  expect(review(150).selected.point).toEqual([3, 5]);
  expect(getUnitRawPositionAtTime(u, 151, 50)).toEqual({ x: 4, y: 5 });
  expect(getUnitRawPositionAtTime(u, 99, 1)).toEqual({ x: 1, y: 5 });
  expect(getUnitRawPositionAtTime(u, 300, 99)).toBeNull();
  expect(getUnitRawPositionAtTime(unit(), 100, 100)).toBeNull();
});
