import type { IMajorCooldownInfo } from "@gladlog/analysis/src/utils/cooldowns";
import { describe, expect, it } from "vitest";

import {
  empiricalWait,
  variableLowerBound,
} from "../scripts/roundState/actionVariable";

const source: IMajorCooldownInfo = {
  spellId: "fixture",
  spellName: "Fixture",
  tag: "fixture",
  cooldownSeconds: 90,
  earliestCooldownSeconds: 50,
  casts: [{ timeSeconds: 5 }],
  maxChargesDetected: 1,
  charges: 1,
  neverUsed: false,
  availableWindows: [],
};

describe("variable cooldown optimistic history", () => {
  it("uses the corpus floor with a safety allowance", () => {
    expect(variableLowerBound(source, 50, 44)).toEqual({
      floorS: 50,
      remainingS: 1,
    });
    expect(variableLowerBound(source, 50, 45)).toBeUndefined();
  });

  it("warps known faster rates and applies confirmed resets", () => {
    expect(
      variableLowerBound(
        {
          ...source,
          rateWindows: [{ fromSeconds: 10, toSeconds: 20, mult: 2 }],
        },
        50,
        36,
      ),
    ).toBeUndefined();
    expect(
      variableLowerBound(
        {
          ...source,
          chargeEffects: { reductions: [{ atSeconds: 18, seconds: Infinity }] },
        },
        50,
        19,
      ),
    ).toBeUndefined();
  });

  it("never denies while a charge or a published free recast may be in hand", () => {
    expect(
      variableLowerBound({ ...source, charges: 2 }, 50, 6),
    ).toBeUndefined();
    expect(
      variableLowerBound(
        {
          ...source,
          casts: [{ timeSeconds: 5, freeRecastUntil: 18 }],
        },
        50,
        6,
      ),
    ).toBeUndefined();
  });

  it("shrinks the corpus floor when this player already recast sooner", () => {
    expect(
      variableLowerBound(
        {
          ...source,
          casts: [{ timeSeconds: 5 }, { timeSeconds: 17 }],
        },
        50,
        25,
      ),
    ).toEqual({ floorS: 12, remainingS: expect.closeTo(1.6) });
  });

  it("keeps at least the most favorable known per-press price", () => {
    expect(
      variableLowerBound(
        {
          ...source,
          casts: [{ timeSeconds: 5, cooldownSecondsOverride: 20 }],
        },
        50,
        26,
      ),
    ).toBeUndefined();
  });
});

it("limits empirical waits to priced banks and leaves grants uncertain", () => {
  const e = { ...source, spellId: "190784", charges: 2 };
  expect(empiricalWait("70", e, 20, false)).toBe(4);
  expect(empiricalWait("70", e, 4, false)).toBeUndefined();
  expect(empiricalWait("70", e, 20, true)).toBeUndefined();
  expect(empiricalWait("66", e, 20, false)).toBeUndefined();
  expect(empiricalWait("70", { ...e, charges: 1 }, 20, false)).toBeUndefined();
  expect(
    empiricalWait(
      "70",
      { ...e, casts: [{ timeSeconds: 1, bonusChargeSpent: true }] },
      20,
      false,
    ),
  ).toBeUndefined();
  expect(empiricalWait("70", e, Infinity, false)).toBeUndefined();
  expect(
    empiricalWait("105", { ...e, spellId: "18562" }, 8, false),
  ).toBeUndefined();
});

it("rejects a pair when the shortened clock could not fund every recorded spend", () => {
  for (const last of [120.6, 179.999, 180]) {
    const entry = {
      ...source, charges: 2, maxChargesDetected: 2,
      cooldownSeconds: 180, earliestCooldownSeconds: 100,
      casts: [20, 20.6, 120, last].map((timeSeconds) => ({ timeSeconds })),
    };
    expect(variableLowerBound(entry, 100, 185)).toBeDefined();
    const checked = variableLowerBound(entry, 100, 185, 0, true);
    if (last < 180) expect(checked).toBeUndefined();
    else expect(checked).toBeDefined();
  }
});
