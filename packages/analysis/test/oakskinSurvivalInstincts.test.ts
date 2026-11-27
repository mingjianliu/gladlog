/**
 * T296 (user ruling via the coordinator, 2026-11-26): Survival Instincts is
 * Feral's 50 % cut to 40 % by the 2026-09-01 PvP hotfix ("Survival Instincts
 * reduces damage taken by 40% in PvP combat (was 50%)"), plus Oakskin's 10
 * throughout. Feral Oakskin holders measure 0.400 before it and 0.500 after
 * it; the hotfix went live region by region, and a log inside that rollout
 * prints no settled number. Formerly (fact7 D39 / D57) the 0.500 had demoted
 * Oakskin instead.
 */
import { describe, expect, it, vi } from "vitest";

import {
  resolveMitigation,
  strongestComponentPct,
  wallDoorPct,
} from "../src/data/mitigationComponents";

vi.mock("../src/utils/talentOwnership", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/talentOwnership")>()),
  talentModifierOwnershipOf: (
    unit: { info: { holds: string[] } },
    talentSpellId: string,
  ) => (unit.info.holds.includes(talentSpellId) ? "yes" : "no"),
}));

import {
  HOTFIX_2026_09_01_FERAL_SI_FROM_EPOCH_MS as FROM,
  HOTFIX_2026_09_01_FERAL_SI_UNTIL_EPOCH_MS as UNTIL,
} from "../src/data/talentMitigationModifiers";
import {
  LOG_ZONE_LATE_UNCERTAINTY_MS,
  LOG_ZONE_UNCERTAINTY_MS,
  STATED_ZONE_UNCERTAINTY_MS,
} from "../src/utils/logEra";

const OAKSKIN = "449191";
const MIN = 60_000;
const AUG_20 = Date.UTC(2026, 7, 20, 20, 0, 0);
const OCT_18 = Date.UTC(2026, 9, 18, 0, 5, 0);

/** a caster whose log states its clock (`logClockOffsetMs`), asked at `atMs`
 * — or, with `bare`, a document that kept no offset */
const ctx = (spec: string, holds: string[], atMs: number, bare = false) => ({
  carrierIsCaster: true,
  caster: {
    spec,
    info: { holds },
    spellCastEvents: [],
    ...(bare ? {} : { logClockOffsetMs: 0 }),
  } as never,
  atMs,
});
const range = (c: ReturnType<typeof ctx>) =>
  strongestComponentPct(resolveMitigation("61336", c)!);

describe("Survival Instincts by date (T296, 2026-09-01 Feral PvP hotfix)", () => {
  it("Feral + Oakskin: 60 % before the hotfix, 50 % after it", () => {
    expect(range(ctx("103", [OAKSKIN], AUG_20))).toEqual({
      pctMin: 60,
      pctMax: 60,
    });
    expect(wallDoorPct("61336", ctx("103", [OAKSKIN], AUG_20))).toBe(60);
    expect(
      resolveMitigation("61336", ctx("103", [OAKSKIN], AUG_20))!.unresolved,
    ).toEqual([]);
    expect(range(ctx("103", [OAKSKIN], OCT_18))).toEqual({
      pctMin: 50,
      pctMax: 50,
    });
    expect(
      resolveMitigation("61336", ctx("103", [OAKSKIN], OCT_18))!.unresolved,
    ).toEqual([]);
  });

  it("Feral without Oakskin: 50 % before, 40 % after", () => {
    expect(range(ctx("103", [], AUG_20))).toEqual({ pctMin: 50, pctMax: 50 });
    expect(range(ctx("103", [], OCT_18))).toEqual({ pctMin: 40, pctMax: 40 });
  });

  it("the hotfix is Feral's: a Guardian keeps 50 %, Oakskin on it a range (unmeasured)", () => {
    for (const at of [AUG_20, OCT_18]) {
      const c = ctx("104", [OAKSKIN], at);
      expect(range(c)).toEqual({ pctMin: 50, pctMax: 60 });
      expect(resolveMitigation("61336", c)!.unresolved).toEqual([
        "talent 449191 on 61336: unvalidated for this spec",
      ]);
    }
    expect(range(ctx("104", [], OCT_18))).toEqual({ pctMin: 50, pctMax: 50 });
  });

  it("inside the regional rollout no number is settled: 50–60 %, and it says why", () => {
    for (const at of [
      FROM,
      Date.UTC(2026, 8, 1, 20, 39, 0), // EU still 0.406 here
      UNTIL - MIN,
      UNTIL + STATED_ZONE_UNCERTAINTY_MS - MIN, // a fractional zone's line
    ]) {
      const c = ctx("103", [OAKSKIN], at);
      expect(range(c)).toEqual({ pctMin: 50, pctMax: 60 });
      expect(resolveMitigation("61336", c)!.unresolved).toEqual([
        "talent 1256992 on 61336: hotfix rollout window",
      ]);
    }
    expect(range(ctx("103", [OAKSKIN], FROM - MIN))).toEqual({
      pctMin: 60,
      pctMax: 60,
    });
    expect(
      range(ctx("103", [OAKSKIN], UNTIL + STATED_ZONE_UNCERTAINTY_MS)),
    ).toEqual({ pctMin: 50, pctMax: 50 });
  });

  it("a bare timestamp is old only before the rollout in every zone, new only after it in every zone", () => {
    const bare = (at: number) => range(ctx("103", [OAKSKIN], at, true));
    expect(bare(FROM - LOG_ZONE_UNCERTAINTY_MS - MIN)).toEqual({
      pctMin: 60,
      pctMax: 60,
    });
    expect(bare(FROM - LOG_ZONE_UNCERTAINTY_MS + MIN)).toEqual({
      pctMin: 50,
      pctMax: 60,
    });
    expect(bare(UNTIL - MIN)).toEqual({ pctMin: 50, pctMax: 60 });
    // parsed late by up to 26 h (an eastern line read on a western machine)
    expect(bare(UNTIL + LOG_ZONE_LATE_UNCERTAINTY_MS - MIN)).toEqual({
      pctMin: 50,
      pctMax: 60,
    });
    expect(bare(UNTIL + LOG_ZONE_LATE_UNCERTAINTY_MS)).toEqual({
      pctMin: 50,
      pctMax: 50,
    });
  });

  it("Barkskin + Oakskin keeps its 30 %", () => {
    expect(wallDoorPct("22812", ctx("103", [OAKSKIN], AUG_20))).toBe(30);
    expect(wallDoorPct("22812", ctx("103", [OAKSKIN], OCT_18))).toBe(30);
  });
});
