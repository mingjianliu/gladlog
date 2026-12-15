import { expect, it } from "vitest";

import { type CatalogueGap, gcdBudget, intervalBucket } from "../scripts/roundState/actionGcdBudget";

function gap(atMs: number): CatalogueGap {
  return { atMs, startMs: 1000, nativeMs: 1500, spellId: "774", line: 0, kind: "instant" };
}

it("keeps timer sensitivity separate from simultaneous missing or restricted gates", () => {
  const gcd = { key: "gcd", reason: "", refs: [], state: "unknown" as const };
  const resource = { ...gcd, key: "resource" };
  const slots = [
    { atMs: 1800, constraints: [gcd] },
    { atMs: 2200, constraints: [gcd, { ...resource, required: false }] },
    { atMs: 2300, constraints: [gcd] },
    { atMs: 2400, constraints: [gcd, resource] },
    { atMs: 2450, constraints: [gcd, { ...resource, state: "restricted" as const }] },
  ];
  expect(gcdBudget(slots, (t) => t === 2300 ? undefined : gap(t))).toEqual({
    eligible: 3, unpriced: 1, best: gap(2200), bucket: "251-500",
  });
  expect(gcdBudget(slots.slice(3), gap)).toBeUndefined();
  expect(gcdBudget(slots, () => undefined)?.bucket).toBe("unpriced");
  expect([1999, 2000, 2250, 2400, 2500].map((t) => intervalBucket(gap(t))))
    .toEqual(["over-500", "251-500", "101-250", "1-100", "lag-only"]);
});

it("does not price a release collision from an unrelated earlier timer", () => {
  const gcd = { key: "gcd", reason: "", refs: [], state: "unknown" as const };
  const collision = { atMs: 2399, constraints: [{ ...gcd, code: "gcd-control-release" }] };
  const ordinary = { atMs: 1800, constraints: [gcd] };
  expect(gcdBudget([collision], gap)).toEqual({
    eligible: 1, unpriced: 1, best: null, bucket: "unpriced",
  });
  expect(gcdBudget([ordinary, collision], gap)).toEqual({
    eligible: 2, unpriced: 1, best: gap(1800), bucket: "over-500",
  });
});
