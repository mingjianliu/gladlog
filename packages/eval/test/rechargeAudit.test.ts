import { expect, it } from "vitest";

import { rechargeFinding } from "../scripts/roundState/rechargeAudit";

const timer = {
  id: "123", name: "test", kind: "other" as const, state: "on-cooldown-modeled",
  pressMs: 10, readyMs: 1000, basis: "modeled",
};

it("identifies a previously unlisted spell from a witnessed early success", () => {
  expect(rechargeFinding(timer, "123", 6, 880)).toMatchObject({
    spell: "123", earlyMs: 120, prior: 10, line: 6, status: "blocked",
  });
  expect(rechargeFinding({ ...timer,
    possibleRecall: { nominalMs: 1000, lines: [1, 2, 3, 4] } }, "123", 6, 880))
    .toMatchObject({ status: "possible-reduction", earlyMs: 120, evidence: [1, 2, 3, 4] });
});

it("excludes ready charges, unobserved spends and ordinary returns", () => {
  for (const update of [{ state: "ready-modeled" }, { pressMs: null }, { pressMs: 880 },
    { readyMs: null }, { readyMs: 880 }, { id: "456" }])
    expect(rechargeFinding({ ...timer, ...update }, "123", 6, 880)).toBeUndefined();
});
