/**
 * Pipeline T247: Shell Cover (472707, DB2 aura 107 −10 on Survival of the
 * Fittest's effect) is added to the wall's −30 before the wall's
 * PvpMultiplier 0.8333 prices the sum — 33.33 % in PvP, which is what 230
 * holder units measured (0.667) and what the hits at the wall's edges read.
 */
import { describe, expect, it, vi } from "vitest";

import {
  resolveMitigation,
  strongestComponentPct,
  wallDoorPct,
} from "../src/data/mitigationComponents";

const own = vi.hoisted(() => ({ value: "yes" as "yes" | "no" | "unknown" }));
vi.mock("../src/utils/talentOwnership", () => ({
  talentModifierOwnershipOf: () => own.value,
}));

const ctx = { carrierIsCaster: true, caster: { spec: "253" } as never };

describe("Survival of the Fittest + Shell Cover", () => {
  it("a holder's wall prints 33 %, with nothing left unresolved", () => {
    own.value = "yes";
    expect(wallDoorPct("264735", ctx)).toBe(33);
    expect(strongestComponentPct(resolveMitigation("264735", ctx)!)).toEqual({
      pctMin: 33,
      pctMax: 33,
    });
    expect(resolveMitigation("264735", ctx)!.unresolved).toEqual([]);
  });
  it("a hunter without the talent keeps 25 %", () => {
    own.value = "no";
    expect(wallDoorPct("264735", ctx)).toBe(25);
  });
  it("unknown ownership: 25 % with 33 % as the upper bound", () => {
    own.value = "unknown";
    expect(strongestComponentPct(resolveMitigation("264735", ctx)!)).toEqual({
      pctMin: 25,
      pctMax: 33,
    });
  });
});
