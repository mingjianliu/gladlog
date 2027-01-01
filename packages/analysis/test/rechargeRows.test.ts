import { describe, expect, it } from "vitest";

import { RECHARGE_MECHANISMS, rowsBy } from "../src/actionWindows/rechargeMechanisms";
import { ROWS_READ_MS } from "../src/utils/stackReadiness";

describe("机制取行", () => {
  const at = (timestamp: number) => ({ logLine: { timestamp } });
  const rows = [at(999), at(1000), at(1001)];
  const ms = (x: ReturnType<typeof at>[]) => x.map((r) => r.logLine.timestamp);
  it("问的那一刻之后的行不算已经发生;那一毫秒的行看问的是它之前还是之后", () => {
    expect(ms(rowsBy(rows, 1000 - ROWS_READ_MS))).toEqual([999]);
    expect(ms(rowsBy(rows, 1000 + ROWS_READ_MS))).toEqual([999, 1000]);
    expect(rowsBy(undefined, 1000)).toEqual([]);
  });
  it("登记的机制不自己按时刻筛行", () => {
    for (const [id, fn] of Object.entries(RECHARGE_MECHANISMS))
      expect(fn.toString(), id).not.toMatch(/timestamp\s*(<|>|<=|>=)\s*(q\.)?ms/);
  });
});
