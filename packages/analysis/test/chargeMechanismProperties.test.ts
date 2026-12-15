import { describe, expect, it } from "vitest";

import { chargeStateAt } from "../src/utils/cooldowns";

// Independent discrete model: one unit of missing work per recharge tick.
// No wall-clock timer, event sort or production helper in the oracle.
const events = ["idle", "spend", "twice", "refund", "one", "reset", "refund+spend"] as const;
type Event = (typeof events)[number];

function check(sequence: Event[], cap: number, period: number) {
  const casts: number[] = [];
  const reductions: { atSeconds: number; seconds: number; oneCharge?: true }[] = [];
  const expected = [];
  let work = 0;
  for (let t = 0; t < sequence.length + period * cap + 1; t++) {
    work = Math.max(0, work - 1);
    const event = sequence[t];
    if (event === "refund" || event === "refund+spend") {
      // Larger than one period, exercising carry between two depleted charges.
      reductions.push({ atSeconds: t, seconds: period + 1 });
      work = Math.max(0, work - period - 1);
    } else if (event === "one" || event === "reset") {
      reductions.push({ atSeconds: t, seconds: Infinity, oneCharge: event === "one" ? true : undefined });
      work = event === "one" ? Math.max(0, work - period) : 0;
    }
    const spends = event === "twice" ? 2 : event === "spend" || event === "refund+spend" ? 1 : 0;
    for (let i = 0; i < spends; i++) {
      casts.push(t);
      // A witnessed success at zero stock re-anchors the empty bank.
      work = Math.min(work + period, cap * period);
    }
    expected.push({
      charges: cap - Math.ceil(work / period),
      nextRecharge: work ? t + ((work - 1) % period) + 1 : Infinity,
    });
  }
  // Reverse seeks on an unsorted event tape. Future presses and returns
  // must not affect any earlier query. Same-time refunds precede spends.
  casts.reverse();
  reductions.reverse();
  for (let t = expected.length - 1; t >= 0; t--) {
    const actual = chargeStateAt(casts, period, cap, t, { reductions });
    const target = expected[t]!;
    if (actual.charges !== target.charges || actual.nextRecharge !== target.nextRecharge)
      expect(actual, sequence.join("/") + " at " + t).toEqual(target);
  }
}

describe("sequential charge invariants", () => {
  for (const cap of [1, 2, 3]) {
    for (const period of [2, 5]) {
      it(`checks every four-event history for capacity ${cap}, period ${period}`, () => {
        let tested = 0;
        for (const a of events)
          for (const b of events)
            for (const c of events)
              for (const d of events) {
                check([a, b, c, d], cap, period);
                tested++;
              }
        expect(tested).toBe(2401);
      });
    }
  }
});
