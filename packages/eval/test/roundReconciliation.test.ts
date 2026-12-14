import { describe, expect, it } from "vitest";

import {
  compareInventory,
  compareRounds,
  fingerprint,
  outputs,
  type RecordDigest,
} from "../scripts/roundState/reconciliation";

function sample(): RecordDigest {
  return {
    facts: Object.fromEntries(
      outputs.map((k) => [k, fingerprint(k)]),
    ) as RecordDigest["facts"],
    stats: { completed: 4 },
    bars: 4,
    unmatched: 0,
    excess: 0,
    discrepancies: [fingerprint("old")],
  };
}
describe("round reconciliation", () => {
  it("pairs exact round identities, even when input order changes", () => {
    expect(compareInventory(["a", "b"], ["b", "a"])).toEqual({
      paired: ["a", "b"],
      missing: [],
      fresh: [],
    });
    expect(compareInventory(["a", "b"], ["b", "c"])).toEqual({
      paired: ["b"],
      missing: ["a"],
      fresh: ["c"],
    });
  });
  it("rejects empty, duplicated, or incomplete evidence", () => {
    for (const keys of [[], ["a", "a"]]) {
      expect(() => compareInventory(keys, ["a"])).toThrow();
      expect(() => compareInventory(["a"], keys)).toThrow();
    }
    const missing = sample();
    missing.facts.rows = "";
    expect(() => compareRounds(sample(), missing)).toThrow();
  });
  it("flags changed outputs even with equal aggregate counts", () => {
    expect(compareRounds(sample(), sample())).toEqual({
      changed: [],
      added: [],
      removed: [],
      coverageChanged: false,
      excess: 0,
    });
    for (const key of outputs) {
      const changed = sample();
      changed.facts[key] = fingerprint(null);
      expect(compareRounds(sample(), changed).changed).toEqual([key]);
    }
  });
  it("keeps both sides of replaced discrepancies and flags over-credit", () => {
    const changed = sample();
    changed.discrepancies = [fingerprint("new")];
    changed.excess = 1;
    expect(compareRounds(sample(), changed)).toMatchObject({
      added: changed.discrepancies,
      removed: sample().discrepancies,
      excess: 1,
    });
  });
  it("detects lost coverage and redistributed outcomes", () => {
    for (const delta of [
      { bars: 3 },
      { unmatched: 1 },
      { stats: { completed: 3, kicked: 1 } },
    ])
      expect(
        compareRounds(sample(), { ...sample(), ...delta }).coverageChanged,
      ).toBe(true);
  });
});
