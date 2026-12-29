import { describe, expect, it } from "vitest";

import { freeMsWithin, longestFreeMsWithin } from "../src/utils/cannotCastIntervals";

const iv = (from: number, to: number) => ({ from, to });

describe("空闲时间的总数与最长连续一段", () => {
  it("两段空闲：总数是和，最长一段是较长的那段", () => {
    // free 0–900 and 3900–5000 of a 5 s window
    const blocked = [iv(-3900, -900), iv(900, 3900)];
    expect(freeMsWithin(blocked, 0, 5000)).toBe(2000);
    expect(longestFreeMsWithin(blocked, 0, 5000)).toBe(1100);
  });
  it("一整段空闲时两者相等；全被盖住时都是 0", () => {
    expect(longestFreeMsWithin([iv(-10, 1000)], 0, 5000)).toBe(freeMsWithin([iv(-10, 1000)], 0, 5000));
    expect(longestFreeMsWithin([], 0, 5000)).toBe(5000);
    expect(longestFreeMsWithin([iv(-1, 6000)], 0, 5000)).toBe(0);
    expect(longestFreeMsWithin([], 5000, 5000)).toBe(0);
    expect(longestFreeMsWithin([], 5000, 0)).toBe(0);
  });
  it("重叠、嵌套、乱序的区间不把同一段算两次，也不把空隙接起来", () => {
    const blocked = [iv(3000, 3500), iv(1000, 2000), iv(1500, 1800), iv(1900, 2600)];
    expect(freeMsWithin(blocked, 0, 5000)).toBe(1000 + 400 + 1500);
    expect(longestFreeMsWithin(blocked, 0, 5000)).toBe(1500);
  });
  it("任何输入下最长一段都不超过总数", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let n = 0; n < 500; n++) {
      const blocked = Array.from({ length: Math.floor(rnd() * 5) }, () => {
        const from = Math.floor(rnd() * 6000) - 500;
        return iv(from, from + Math.floor(rnd() * 2500));
      });
      const total = freeMsWithin(blocked, 0, 5000);
      const longest = longestFreeMsWithin(blocked, 0, 5000);
      expect(longest).toBeLessThanOrEqual(total);
      if (total > 0) expect(longest).toBeGreaterThan(0);
    }
  });
});
