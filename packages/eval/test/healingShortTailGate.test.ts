/**
 * Pipeline T522 / T650, user rulings R166 / R206: `checkHealingShortTail`
 * holds a `[HEALING]` block's last bucket to the renderer's fold — narrower
 * than 1 s on the grid with a bucket before it is a failure, whether the
 * round's end cut it or not.
 */
import {
  computeHealingInWindow,
  renderHealingBlock,
} from "@gladlog/analysis/src/context/timelineHelpers";
import { describe, expect, it } from "vitest";

import { checkHealingShortTail } from "../src/quality/promptQualityCheck";

const line = (block: string) => `      [HEALING]    ${block}`;

describe("checkHealingShortTail (R166, R206)", () => {
  it("fails the B285-2 shape (round over)", () => {
    expect(
      checkHealingShortTail([
        line(
          "0–5s: 48.6k HPS | 5–5.003s: 0.0k HPS (round over) | Overheal: 3%",
        ),
      ]),
    ).toHaveLength(1);
  });

  it("fails an uncut tail a few ms past an edge (R206)", () => {
    expect(
      checkHealingShortTail([
        line(
          "0–5s: 88.2k HPS | 5–10s: 153.7k HPS | 10–15s: 95.9k HPS | 15–15.015s: 1385.8k HPS | Overheal: 39%",
        ),
      ]),
    ).toHaveLength(1);
  });

  it("fails a 0.9 s tail, passes a 1.0 s one", () => {
    expect(
      checkHealingShortTail([
        line("0–5s: 1.0k HPS | 5–5.9s: 2.0k HPS (round over) | Overheal: 0%"),
      ]),
    ).toHaveLength(1);
    expect(
      checkHealingShortTail([
        line("0–5s: 1.0k HPS | 5–6s: 2.0k HPS (round over) | Overheal: 0%"),
        line("0–5s: 1.0k HPS | 5–6s: 2.0k HPS | Overheal: 0%"),
      ]),
    ).toEqual([]);
  });

  it("passes folded blocks and a lone short bucket", () => {
    expect(
      checkHealingShortTail([
        line("0–5.003s: 48.6k HPS (round over) | Overheal: 3%"),
        line(
          "0–5s: 1.0k HPS | 5–10s: 2.0k HPS | 10–15.007s: 3.0k HPS | Overheal: 0%",
        ),
        line("0–0.4s: 10.0k HPS (round over) | Overheal: 0%"),
        line("0–0.4s: 10.0k HPS | Overheal: 0%"),
      ]),
    ).toEqual([]);
  });

  it("passes whatever the renderer prints, cut or not", () => {
    const T0 = 1_000_000;
    const heals = [1, 4, 6, 9.9, 10.004, 15.002].map(
      (s) =>
        ({
          logLine: { timestamp: T0 + s * 1000 },
          effectiveAmount: 10_000,
          amount: 10_000,
        }) as never,
    );
    for (const toMs of [
      400, 5_003, 5_400, 9_950, 10_005, 10_960, 12_340, 15_000, 15_007, 15_999,
    ])
      for (const roundOver of [true, false]) {
        const block = renderHealingBlock(
          computeHealingInWindow(heals, T0, T0 + toMs),
          roundOver,
        );
        expect(checkHealingShortTail([line(block)])).toEqual([]);
      }
  });
});
