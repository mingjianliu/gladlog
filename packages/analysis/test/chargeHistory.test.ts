import { expect, it } from "vitest";

import { chargeAvailabilityTransitions, chargeHistoryAt, chargeStateAt } from "../src/utils/cooldowns";

it("串行充能的第二笔不重启第一笔，空池实按把旧矛盾留在账上", () => {
  const row = chargeHistoryAt([0, 1, 9, 40], 10, 2, 19);
  expect(row.history).toEqual([
    { kind: "spend", atSeconds: 0, charges: 1, nextSeconds: 10 },
    { kind: "spend", atSeconds: 1, charges: 0, nextSeconds: 10 },
    { kind: "reanchor", atSeconds: 9, charges: 0, nextSeconds: 19, priorDueSeconds: 10 },
    { kind: "recharge", atSeconds: 19, charges: 1, nextSeconds: 29 },
  ]);
});

it("有限减秒、返一层、重置和满层未消费均能复查，不改变现有可用区间", () => {
  const reductions = [
    { atSeconds: 3, seconds: 8 },
    { atSeconds: 5, seconds: Infinity, oneCharge: true as const },
    { atSeconds: 6, seconds: Infinity },
    { atSeconds: 7, seconds: 5 },
  ];
  const spends = [0,1,4];
  for (let at = 0; at < 20; at++) {
    const args = [spends, 10, 2, at, { reductions }] as const;
    const { history, flips, ...rest } = chargeHistoryAt(...args);
    expect(rest).toEqual(chargeStateAt(...args));
    expect(flips).toEqual(chargeAvailabilityTransitions(...args));
    expect(history.every(e => e.atSeconds <= at)).toBe(true);
    if (at === 7) {
      expect(history.map(e => e.kind)).toEqual(["spend","spend","reduce","spend","refund","reset","full"]);
      expect(history[2]).toMatchObject({ nextSeconds: 12, charges: 1 });
      expect(history[4]).toMatchObject({ nextSeconds: 12, charges: 1 });
      expect(JSON.parse(JSON.stringify(history))).toEqual(history);
    }
  }
});
