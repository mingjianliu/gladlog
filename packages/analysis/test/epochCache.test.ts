import { beforeEach, describe, expect, it, vi } from "vitest";

import { epochValue, epochWeakMap } from "../src/utils/epochCache";

// The epoch is driven by hand here; the real delayed import is
// packages/desktop/test/lazyTablesStale.test.ts.
let epoch = 0;
const asked = vi.fn(() => epoch);
vi.mock("../src/data/ensure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/data/ensure")>()),
  analysisDataEpoch: () => asked(),
}));

beforeEach(() => {
  epoch = 0;
  asked.mockClear();
});

describe("epochWeakMap", () => {
  it("同一版本内与 WeakMap 一样,包括存 undefined", () => {
    const m = epochWeakMap<object, number | undefined>();
    const a = {};
    expect(m.has(a)).toBe(false);
    expect(m.set(a, 1)).toBe(m);
    expect(m.get(a)).toBe(1);
    m.set(a, undefined);
    expect(m.has(a)).toBe(true);
    expect(m.delete(a)).toBe(true);
    expect(m.has(a)).toBe(false);
  });

  // each table on its own: `analysisDataReady()` would see only the 2
  it.each([1, 2, 4])("任何一张表到齐(位 %i)都作废旧值", (bit) => {
    const m = epochWeakMap<object, string>();
    const a = {};
    const b = {};
    m.set(a, "before");
    epoch |= bit;
    expect(m.get(a)).toBeUndefined();
    expect(m.has(a)).toBe(false);
    m.set(b, "after");
    expect(m.get(b)).toBe("after");
    expect(m.get(a)).toBeUndefined();
  });

  it("版本变后先写再读,旧值不回来", () => {
    const m = epochWeakMap<object, string>();
    const a = {};
    m.set(a, "before");
    epoch = 7;
    m.set({}, "x");
    expect(m.get(a)).toBeUndefined();
  });

  it("建表时不问版本(data/ensure 的循环引用)", () => {
    const m = epochWeakMap<object, string>();
    const v = epochValue(() => 1);
    expect(asked).not.toHaveBeenCalled();
    m.get({});
    v();
    expect(asked).toHaveBeenCalledTimes(2);
  });
});

it("epochValue:同一版本只建一次,版本变了重建", () => {
  const build = vi.fn(() => ({ epoch }));
  const v = epochValue(build);
  const first = v();
  expect(v()).toBe(first);
  epoch = 2;
  expect(v()).toEqual({ epoch: 2 });
  v();
  expect(build).toHaveBeenCalledTimes(2);
});
