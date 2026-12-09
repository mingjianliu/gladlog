/**
 * Pipeline T522, user ruling R166: `checkHealingRoundOverTail` holds a
 * `[HEALING]` block's `(round over)` last bucket to the renderer's fold —
 * narrower than 1 s on the grid with a bucket before it is a failure.
 */
import {
  computeHealingInWindow,
  renderHealingBlock,
} from "@gladlog/analysis/src/context/timelineHelpers";
import { describe, expect, it } from "vitest";

import { checkHealingRoundOverTail } from "../src/quality/promptQualityCheck";

const line = (block: string) => `      [HEALING]    ${block}`;

describe("checkHealingRoundOverTail (R166)", () => {
  it("fails the B285-2 shape", () => {
    expect(
      checkHealingRoundOverTail([
        line(
          "0–5s: 48.6k HPS | 5–5.003s: 0.0k HPS (round over) | Overheal: 3%",
        ),
      ]),
    ).toHaveLength(1);
  });

  it("fails a 0.9 s tail, passes a 1.0 s one", () => {
    expect(
      checkHealingRoundOverTail([
        line("0–5s: 1.0k HPS | 5–5.9s: 2.0k HPS (round over) | Overheal: 0%"),
      ]),
    ).toHaveLength(1);
    expect(
      checkHealingRoundOverTail([
        line("0–5s: 1.0k HPS | 5–6s: 2.0k HPS (round over) | Overheal: 0%"),
      ]),
    ).toEqual([]);
  });

  it("passes a folded block, a lone short bucket and an uncut short tail", () => {
    expect(
      checkHealingRoundOverTail([
        line("0–5.003s: 48.6k HPS (round over) | Overheal: 3%"),
        line("0–0.4s: 10.0k HPS (round over) | Overheal: 0%"),
        line("0–5s: 10.0k HPS | 5–5.4s: 10.0k HPS | Overheal: 0%"),
      ]),
    ).toEqual([]);
  });

  it("passes whatever the renderer prints for a cut window", () => {
    const T0 = 1_000_000;
    const heals = [1, 4, 6, 9.9, 10.004].map(
      (s) =>
        ({
          logLine: { timestamp: T0 + s * 1000 },
          effectiveAmount: 10_000,
          amount: 10_000,
        }) as never,
    );
    for (const toMs of [5_003, 5_400, 9_950, 10_005, 10_960, 12_340]) {
      const block = renderHealingBlock(
        computeHealingInWindow(heals, T0, T0 + toMs),
        true,
      );
      expect(checkHealingRoundOverTail([line(block)])).toEqual([]);
    }
  });
});
