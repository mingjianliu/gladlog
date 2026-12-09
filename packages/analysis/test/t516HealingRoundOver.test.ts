/**
 * Pipeline T516, user ruling R164 (2026-12-05): the owner's buff window a
 * `[HEALING]` block reads ends at the round's end, as the `[MANA]` line's
 * does, and its last bucket reads to it marked `(round over)` — no whole
 * 0.0k bucket of a round that was over.
 */
import { describe, expect, it } from "vitest";

import {
  computeHealingInWindow,
  renderHealingBlock,
} from "../src/context/timelineHelpers";

const T0 = 1_000_000;
const heal = (s: number, amount: number) =>
  ({
    logLine: { timestamp: T0 + s * 1000 },
    effectiveAmount: amount,
    amount,
  }) as never;

describe("[HEALING] stops at the round's end (R164)", () => {
  const healOut = [heal(1, 50_000), heal(6, 40_000), heal(11, 8_200)];

  it("a window the round's end cut: last bucket to the end, marked", () => {
    // pressed at 0, the round over at 12.34 s, the buff's 15 s not reached
    const h = computeHealingInWindow(healOut, T0, T0 + 12_340);
    expect(renderHealingBlock(h, true)).toBe(
      "0–5s: 10.0k HPS | 5–10s: 8.0k HPS | 10–12.3s: 3.5k HPS (round over) | Overheal: 0%",
    );
  });

  it("a window the round's end did not cut: as before", () => {
    const h = computeHealingInWindow(healOut, T0, T0 + 15_000);
    expect(renderHealingBlock(h, false)).toBe(
      "0–5s: 10.0k HPS | 5–10s: 8.0k HPS | 10–15s: 1.6k HPS | Overheal: 0%",
    );
  });

  it("a cut a few ms past a bucket boundary: folded, the end to the ms (review -4 #5, R166)", () => {
    const h = computeHealingInWindow([heal(10.005, 40_000)], T0, T0 + 10_012);
    // was `… | 5–10s: 0.0k HPS | 10–10.012s: 3333.3k HPS (round over)`
    expect(renderHealingBlock(h, true)).toBe(
      "0–5s: 0.0k HPS | 5–10.012s: 8.0k HPS (round over) | Overheal: 0%",
    );
  });

  it("no heal in the window", () => {
    expect(
      renderHealingBlock(computeHealingInWindow([], T0, T0 + 15_000), true),
    ).toBe("No healing logged during this window");
  });
});

describe("[HEALING] folds a very short last bucket (R166 T522, R206 T650)", () => {
  it("the B285-2 shape: 5–5.003s folds into 0–5s, read to the ms", () => {
    // 1215 0cfef4d1 r5 2:18: 242,776 effective healing in the first 5 s
    const h = computeHealingInWindow([heal(2, 242_776)], T0, T0 + 5_003);
    // uncut, it folds as well (R206)
    expect(renderHealingBlock(h, false)).toBe(
      "0–5.003s: 48.5k HPS | Overheal: 0%",
    );
    // was `0–5s: 48.6k HPS | 5–5.003s: 0.0k HPS (round over)`; over 5.003 s
    expect(renderHealingBlock(h, true)).toBe(
      "0–5.003s: 48.5k HPS (round over) | Overheal: 0%",
    );
  });

  it("a tail printing 0.9 s wide folds; the merged HPS is over the whole span", () => {
    const h = computeHealingInWindow(
      [heal(1, 50_000), heal(6, 40_000), heal(10.5, 9_400)],
      T0,
      T0 + 10_940,
    );
    expect(renderHealingBlock(h, true)).toBe(
      "0–5s: 10.0k HPS | 5–10.9s: 8.3k HPS (round over) | Overheal: 0%",
    );
  });

  it("a tail printing 1.0 s wide stays (the grid, not the ms)", () => {
    const h = computeHealingInWindow(
      [heal(1, 50_000), heal(6, 40_000), heal(10.5, 9_600)],
      T0,
      T0 + 10_960,
    );
    expect(renderHealingBlock(h, true)).toBe(
      "0–5s: 10.0k HPS | 5–10s: 8.0k HPS | 10–11s: 10.0k HPS (round over) | Overheal: 0%",
    );
  });

  it("a single short bucket has nothing to fold into", () => {
    const h = computeHealingInWindow([heal(0.2, 4_000)], T0, T0 + 400);
    expect(renderHealingBlock(h, true)).toBe(
      "0–0.4s: 10.0k HPS (round over) | Overheal: 0%",
    );
  });

  it("a short tail the round's end did not cut folds too (R206, T650)", () => {
    const h = computeHealingInWindow(
      [heal(1, 50_000), heal(5.2, 4_000)],
      T0,
      T0 + 5_400,
    );
    // was `0–5s: 10.0k HPS | 5–5.4s: 10.0k HPS`
    expect(renderHealingBlock(h, false)).toBe(
      "0–5.4s: 10.0k HPS | Overheal: 0%",
    );
  });

  it("an uncut tail a few ms past an edge prints its own end (R206)", () => {
    const h = computeHealingInWindow(
      [heal(1, 50_000), heal(6, 40_000), heal(11, 30_000), heal(15.01, 9_000)],
      T0,
      T0 + 15_015,
    );
    // was `… | 10–15s: 6.0k HPS | 15–15.015s: 600.0k HPS`
    expect(renderHealingBlock(h, false)).toBe(
      "0–5s: 10.0k HPS | 5–10s: 8.0k HPS | 10–15.015s: 7.8k HPS | Overheal: 0%",
    );
  });

  it("an uncut tail of 1 s or more stays", () => {
    const h = computeHealingInWindow([heal(1, 50_000)], T0, T0 + 6_000);
    expect(renderHealingBlock(h, false)).toBe(
      "0–5s: 10.0k HPS | 5–6s: 0.0k HPS | Overheal: 0%",
    );
  });
});
