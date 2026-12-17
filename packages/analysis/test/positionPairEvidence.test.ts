import { expect, it } from "vitest";

import {
  positionPairEvidence,
  sampledPositionReadings,
} from "../src/utils/losAnalysis";
import { makeAdvancedAction, makeUnit } from "./ported/testHelpers";

it("keeps conflicting raw and selected positions as two pieces of evidence", () => {
  const rawActor = { point: { x: -2053, y: 6623.5 } };
  const rawTarget = { point: { x: -2036, y: 6623.5 } };
  const shortOfPillar = { point: { x: -2051, y: 6623.5 } };
  const reading = positionPairEvidence(
    "1505",
    { raw: rawActor, selected: rawActor },
    { raw: rawTarget, selected: shortOfPillar },
  );
  expect(reading).toMatchObject({
    raw: { distance: 17, lineOfSight: false, gap: null },
    selected: { distance: 2, lineOfSight: true, gap: null },
    blockedOnBoth: false,
  });
});

it("keeps each sampling guard and distinguishes absent and stale evidence", () => {
  const at = 1_000_100;
  const unit = makeUnit("unit", {
    advancedActions: [makeAdvancedAction(at - 100, 15, 20)],
  });
  const readings = sampledPositionReadings(unit, at, 100, 50);
  const stale = { point: null, gap: "stale-position" as const };
  const missing = { point: null };
  const reading = positionPairEvidence(undefined, readings, {
    selected: stale,
    raw: missing,
  });
  expect(reading.selected).toEqual({
    distance: null, lineOfSight: null, gap: "stale-position",
  });
  expect(reading.raw).toEqual({
    distance: null, lineOfSight: null, gap: "missing-position",
  });
  expect(reading.blockedOnBoth).toBe(false);
});
