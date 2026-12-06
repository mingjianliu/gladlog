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

  it("a cut a few ms past a bucket boundary: the end to the ms (review -4 #5)", () => {
    const h = computeHealingInWindow([heal(10.005, 40_000)], T0, T0 + 10_012);
    expect(renderHealingBlock(h, true)).toBe(
      "0–5s: 0.0k HPS | 5–10s: 0.0k HPS | 10–10.012s: 3333.3k HPS (round over) | Overheal: 0%",
    );
  });

  it("no heal in the window", () => {
    expect(
      renderHealingBlock(computeHealingInWindow([], T0, T0 + 15_000), true),
    ).toBe("No healing logged during this window");
  });
});
