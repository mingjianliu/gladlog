import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, expect, it, vi } from "vitest";

import type { IRoundCtx } from "../scripts/scan5/ctx";
import { run } from "../scripts/scan5/t170";

beforeAll(ensureAnalysisData);

it("rejects a six-second reach claim across a bundled landing", () => {
  const row = (spellId: string, timestamp: number, event: string, destUnitId = "d") => ({
    spellId, timestamp, destUnitId, srcUnitId: spellId === "122" ? "m" : "d",
    logLine: { timestamp, event, parameters: [] },
  });
  const druid = {
    id: "d", name: "d", spec: "105", auraEvents: [
      row("122", 5000, "SPELL_AURA_APPLIED"),
      row("1301989", 6173, "SPELL_AURA_REMOVED"),
      row("122", 11000, "SPELL_AURA_REMOVED"),
    ],
    spellCastEvents: [
      row("155777", 6172, "SPELL_CAST_SUCCESS", "a"),
      row("33891", 6176, "SPELL_CAST_SUCCESS"),
    ],
  };
  const players = [druid, { id: "a" }];
  const violate = vi.fn();
  const check = (seconds: number) => run({
    start: 0, legacy: { startTime: 0, endTime: 20000 }, players, bump: vi.fn(), violate,
    unitOfPid: (id: string) => players[Number(id) - 1],
    lines: [`0:05  [ROOT]   Frost Nova (from mage) rooted friendly 1(d) (healer) for 6.0s — 2(a) (taking damage) out of range/LoS in ${seconds} sampled seconds`],
  } as unknown as IRoundCtx);
  check(5);
  expect(violate).not.toHaveBeenCalled();
  check(6);
  expect(violate.mock.calls[0]?.[0]).toBe("rootReachVsLandedCast");
});
