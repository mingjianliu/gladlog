import { isDeepStrictEqual } from "node:util";

import { expect, it } from "vitest";

import {
  boundaryCuts,
  checkedRows,
  clippedUnit,
  compareFields,
} from "../scripts/roundState/foundationReplay.mjs";
import { fingerprint } from "../scripts/roundState/reconciliation";

it("clips unsorted parsed columns at the query millisecond without editing the round", () => {
  const rows = [{ timestamp: 103 }, { timestamp: 101 }, { timestamp: 102 }];
  const unit = {
    id: "a",
    rows,
    info: { talents: [1] },
    hits: [{ logLine: { timestamp: 103 } }],
  };
  const prefix = clippedUnit(unit, 102);
  expect(prefix.rows).toEqual(rows.slice(1));
  expect(unit.rows).toHaveLength(3);
  expect(prefix.hits).toEqual([]);
  expect(prefix.info).toBe(unit.info);
  expect(() => clippedUnit({ rows: [{ timestamp: NaN }] }, 102)).toThrow();
});
it("detects late leakage and missing fields on either side of a real-time comparison", () => {
  const keys = [];
  compareFields(
    { hp: 25, controls: [{ until: 5000 }], pos: [1, 2] },
    { hp: 25, controls: [{ until: null }], locks: [] },
    (key, a, b) => {
      if (!isDeepStrictEqual(a, b)) keys.push(key);
    },
  );
  expect(keys).toEqual(["controls", "pos", "locks"]);
});
it("rejects incomplete, stale or mutated replay shards", () => {
  const rows = [
    { identity: "x", start: 1 },
    { identity: "y", start: 2 },
  ];
  const batch = { rows, checksum: fingerprint(rows), hash: "a", version: "v" };
  expect(checkedRows(batch, "a", "v", rows)).toEqual(rows);
  for (const patch of [
    { hash: "b" },
    { version: "old" },
    { rows: rows.slice(1) },
    { rows: rows.slice().reverse() },
    { rows: [{ ...rows[0], start: 4 }, rows[1]] },
  ]) {
    expect(() => checkedRows({ ...batch, ...patch }, "a", "v", rows)).toThrow();
  }
});

it("deduplicates touching boundaries but preserves per-event opportunities", () => {
  const { cuts, opportunities } = boundaryCuts(
    [
      {
        id: "a",
        deathRecords: [{ timestamp: 109 }],
        unconsciousRecords: [{ timestamp: 100 }, { timestamp: 130 }],
        castStartEvents: [
          { timestamp: 98, srcUnitId: "a" },
          { timestamp: 101, srcUnitId: "a" },
        ],
      },
    ],
    { castFailed: [{ unitGuid: "a", tSeconds: 0.009 }] },
    100,
    109,
  );
  expect([...cuts].sort()).toEqual([100, 101, 102, 108, 109]);
  expect(opportunities).toEqual({
    "boundary/death": 1,
    "boundary/refusal": 1,
    "boundary/bar": 1,
    "boundary/unconscious": 1,
  });
});
