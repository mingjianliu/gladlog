/**
 * Pipeline T476 (GH #256 AU6 part b, after T475): `claimLandingRow`'s span
 * for a refused press ends strictly before the next press of the spell when
 * that press bounds it. A hit logged in the next press's own millisecond is
 * that press's, so it no longer clears this press's IMMUNE refusal (605 9 |
 * 1215 9 refusals restored; 1215 5e2218a8 r4 0:36, a Mortal Strike refused
 * under Time Stop, the next one's hit 1,345 ms later at its own press).
 */
import { describe, expect, it } from "vitest";

import {
  claimLandingRow,
  REFLECT_ROW_LAG_MS,
} from "../src/utils/offensiveWasteAnalysis";

const at = (r: { atMs: number }) => r.atMs;
const refusal = { atMs: 10_050, hit: false, immune: true as const };

describe("T476 — 下一次按键的那一毫秒不属于这次按键", () => {
  it("下一次按键同毫秒的命中不抵消这次的 IMMUNE:整次被拒", () => {
    expect(
      claimLandingRow(
        [refusal, { atMs: 11_345, hit: true }],
        0,
        at,
        10_000,
        [10_000, 11_345],
      ).refusedOutright,
    ).toBe(true);
  });

  it("下一次按键前 1 ms 的命中仍算这次落地", () => {
    expect(
      claimLandingRow(
        [refusal, { atMs: 11_344, hit: true }],
        0,
        at,
        10_000,
        [10_000, 11_345],
      ).refusedOutright,
    ).toBe(false);
  });

  it("下一次按键在 REFLECT_ROW_LAG_MS 之外:窗口照旧到 LAG 为止(含端点)", () => {
    const end = 10_000 + REFLECT_ROW_LAG_MS;
    expect(
      claimLandingRow([refusal, { atMs: end, hit: true }], 0, at, 10_000, [
        10_000,
        end + 200,
      ]).refusedOutright,
    ).toBe(false);
    expect(
      claimLandingRow([refusal, { atMs: end + 1, hit: true }], 0, at, 10_000, [
        10_000,
        end + 200,
      ]).refusedOutright,
    ).toBe(true);
  });

  it("下一次按键恰在 LAG 端点:严格截在它之前", () => {
    const end = 10_000 + REFLECT_ROW_LAG_MS;
    expect(
      claimLandingRow([refusal, { atMs: end, hit: true }], 0, at, 10_000, [
        10_000,
        end,
      ]).refusedOutright,
    ).toBe(true);
  });
});
