import { describe, expect, it, vi } from "vitest";

import {
  resolveMitigation,
  strongestComponentPct,
  wallDoorPct,
} from "../src/data/mitigationComponents";
import { MITIGATION_TABLE } from "../src/data/mitigationData";
import observed from "../src/data/observedSpellIdsGenerated.json";
import {
  HOTFIX_2026_08_25_EPOCH_MS,
  talentMitigationModifiersFor,
} from "../src/data/talentMitigationModifiers";
import { LOG_ZONE_UNCERTAINTY_MS } from "../src/utils/logEra";

// GH #164 / GH #126 row 203 (2026-11-05, 605 new-season files): Havoc's Blur
// is 35 % with Desperate Instincts (holders 0.650, Devourer 0.750); Fade
// reduces nothing without Translucent Image (holders 0.900, non-holders
// 1.000).
vi.mock("../src/utils/talentOwnership", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/talentOwnership")>()),
  talentModifierOwnershipOf: (
    unit: { info: { holds: string[] } },
    talentSpellId: string,
  ) => (unit.info.holds.includes(talentSpellId) ? "yes" : "no"),
}));

const caster = (spec: string, holds: string[]) =>
  ({ spec, info: { holds }, spellCastEvents: [] }) as never;
const pct = (spellId: string, spec: string, holds: string[]) =>
  strongestComponentPct(
    resolveMitigation(spellId, {
      carrierIsCaster: true,
      caster: caster(spec, holds),
    })!,
  );

describe("Blur + Desperate Instincts", () => {
  const cutover = HOTFIX_2026_08_25_EPOCH_MS;

  it.each([
    ["577", ["205411"], 35, 25],
    ["577", [], 25, 15],
    ["1480", [], 25, 15],
  ])(
    "prices spec %s with talents %j on both sides of the hotfix",
    (spec, holds, before, since) => {
      const ctx = { carrierIsCaster: true, caster: caster(spec, holds) };
      const oldAt = cutover - LOG_ZONE_UNCERTAINTY_MS - 1;
      for (const [atMs, expected] of [
        [oldAt, before],
        [cutover, since],
      ]) {
        const at = { ...ctx, atMs };
        expect(strongestComponentPct(resolveMitigation("198589", at)!)).toEqual(
          {
            pctMin: expected,
            pctMax: expected,
          },
        );
        expect(wallDoorPct("198589", at)).toBe(expected);
      }
    },
  );

  it("reads the current baseline for an undated log and preserves unknown talent ownership", () => {
    expect(
      strongestComponentPct(
        resolveMitigation("198589", { carrierIsCaster: true })!,
      ),
    ).toEqual({ pctMin: 15, pctMax: 25 });
  });

  it("dates an aura-only caster from its stated log clock", () => {
    const atMs = cutover + 60_000;
    const auraOnly = {
      spec: "1480",
      info: { holds: [] },
      spellCastEvents: [],
      auraEvents: [{ logLine: { timestamp: atMs } }],
      logClockOffsetMs: -2 * 60_000,
    } as never;
    expect(
      wallDoorPct("198589", { carrierIsCaster: true, caster: auraOnly }),
    ).toBe(25);
    expect(
      wallDoorPct("198589", {
        carrierIsCaster: true,
        atMs: cutover - 60_000,
      }),
    ).toBe(15);
  });

  const regionalContext = (
    region: string | undefined,
    statedMs: number,
    spec: string,
    holds: string[],
  ) => {
    const logClockOffsetMs = 6 * 60 * 60 * 1000;
    return {
      carrierIsCaster: true,
      caster: Object.assign(caster(spec, holds), {
        logRegion: region,
        logClockOffsetMs,
      }),
      atMs: statedMs - logClockOffsetMs,
    };
  };

  it.each([
    ["EU", Date.UTC(2026, 7, 25, 18, 25), "577", ["205411"], 35],
    ["US", Date.UTC(2026, 7, 25, 18, 25), "577", ["205411"], 25],
    [undefined, Date.UTC(2026, 7, 25, 18, 25), "577", ["205411"], 25],
    ["EU", Date.UTC(2026, 7, 26, 0, 39, 32, 984), "577", ["205411"], 35],
    ["EU", Date.UTC(2026, 7, 26, 3, 6, 34, 154), "577", ["205411"], 25],
    ["CN", Date.UTC(2026, 7, 26, 9, 50), "1480", [], 25],
    ["CN", Date.UTC(2026, 7, 26, 14, 4, 14, 926), "577", ["205411"], 35],
    ["CN", Date.UTC(2026, 7, 27, 12, 11, 41, 865), "1480", [], 15],
  ])(
    "prices region %s at stated instant %d for spec %s",
    (region, statedMs, spec, holds, expected) => {
      const ctx = regionalContext(region, statedMs, spec, holds);
      const resolved = resolveMitigation("198589", ctx)!;
      expect(strongestComponentPct(resolved)).toEqual({
        pctMin: expected,
        pctMax: expected,
      });
      expect(resolved.unresolved).toEqual([]);
      expect(wallDoorPct("198589", ctx)).toBe(expected);
    },
  );

  it.each([
    ["EU", Date.UTC(2026, 7, 26, 0, 39, 32, 985), "577", ["205411"], 25, 35],
    ["CN", Date.UTC(2026, 7, 27, 12, 11, 41, 864), "1480", [], 15, 25],
  ])(
    "retains both possible strengths for region %s during the rollout",
    (region, statedMs, spec, holds, pctMin, pctMax) => {
      const ctx = regionalContext(region, statedMs, spec, holds);
      const resolved = resolveMitigation("198589", ctx)!;
      expect(strongestComponentPct(resolved)).toEqual({ pctMin, pctMax });
      expect(resolved.unresolved).toEqual([
        "mitigation 198589: hotfix rollout window",
      ]);
      expect(wallDoorPct("198589", ctx)).toBe(pctMin);
    },
  );
});

describe("Fade is Translucent Image's 10 %", () => {
  it("the table keeps the signed 10 %, gated on the talent", () => {
    expect(MITIGATION_TABLE["586"]).toMatchObject({
      pct: 10,
      wholeReductionTalentId: "373446",
    });
    expect(talentMitigationModifiersFor("586")).toEqual([]);
  });

  it("10 % for a holder, 0 % without the talent, 0–10 % unknown", () => {
    expect(pct("586", "257", ["373446"])).toEqual({ pctMin: 10, pctMax: 10 });
    expect(pct("586", "257", [])).toEqual({ pctMin: 0, pctMax: 0 });
    const unknown = resolveMitigation("586", { carrierIsCaster: true })!;
    expect(strongestComponentPct(unknown)).toEqual({ pctMin: 0, pctMax: 10 });
    expect(unknown.unresolved).toEqual([
      "talent 373446 on 586: caster unknown",
    ]);
  });

  it("the ids the corpus split read are live", () => {
    const ids = (observed as unknown as Array<string | number>).map(String);
    expect(ids).toContain("586");
    expect(ids).toContain("212800");
  });
});
