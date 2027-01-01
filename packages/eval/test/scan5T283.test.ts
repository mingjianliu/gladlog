import { expect, it, vi } from "vitest";

import type { IRoundCtx } from "../scripts/scan5/ctx";
import { run } from "../scripts/scan5/t283";

vi.mock("@gladlog/analysis/src/utils/healerMetrics", () => ({
  // Mutate the reader back to counting all damage, with one unit of healing.
  computeHealerMetrics: (match: { units: { h: { damageOut: unknown[] } } }) => ({
    offensiveIndex: match.units.h.damageOut.length,
  }),
}));

it("flags a healer index counting a shielded self tick but keeps enemy damage", () => {
  const tick = {
    srcUnitId: "h",
    destUnitId: "h",
    attackSpellId: "361029",
    spellId: "209426",
    logLine: { event: "SPELL_ABSORBED" },
  };
  const owner = {
    id: "h",
    name: "h",
    spec: "1468",
    damageOut: [tick, { ...tick, destUnitId: "enemy" }],
  };
  const violate = vi.fn();
  run({
    owner,
    legacy: { units: { h: owner } },
    start: 0,
    bump: vi.fn(),
    violate,
  } as unknown as IRoundCtx);
  expect(violate.mock.calls).toEqual([
    ["deferredHealerOffense", "index", 0, "h", "offensive index 2 becomes 1 without self ticks"],
  ]);
});
