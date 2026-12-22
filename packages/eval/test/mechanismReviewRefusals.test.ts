import { expect, it } from "vitest";

import { nearbyRefusals } from "../scripts/roundState/mechanismReviewRefusals";

it("limits review witnesses to the actor, spell, radius and half-open decision window", () => {
  const cast = {
    rawLineNumber: 1,
    unitGuid: "p",
    spellId: 17,
    reason: "rejected",
    absMs: 1500,
    spellName: "test",
  };
  const rows = [
    ...[999, 1000, 1500, 1999, 2000].map((absMs, i) => ({ ...cast, absMs, rawLineNumber: 11 + i })),
    { ...cast, unitGuid: "q" },
    { ...cast, spellId: 18 },
  ];
  const query = (radius: number) =>
    nearbyRefusals(rows, "p", "17", 1000, 1500, 2000, radius).map(
      (x) => x.offsetMs,
    );
  expect(query(600)).toEqual([-500, 0, 499]);
  expect(query(499)).toEqual([0, 499]);
  expect(nearbyRefusals(rows, "p", "17", 1000, 1500, 2000, 0)[0]?.rawLineNumber).toBe(13);
  expect(query(0)).toEqual([0]);
  expect(() => query(-1)).toThrow();
});
