import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { analyzeMitigationTiming } from "../src/utils/mitigationTiming";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const startTime = Date.UTC(2026, 11, 3);
const at = (s: number) => startTime + s * 1000;
const wall = "498";

function reportedCombat(
  persistedDamage: boolean,
  absorbed: boolean = false,
): AtomicArenaCombat {
  const hp = (s: number, damage: number) => ({
    ...makeDamageEvent(at(s), damage, "paladin"),
    srcUnitId: "attacker",
    damageSchoolId: "0x01",
    ...(persistedDamage
      ? { mitigationBaseAmount: s === 18.5 && absorbed ? null : 1000 }
      : {}),
  });
  const paladin = makeUnit("paladin", {
    info: {},
    spec: CombatUnitSpec.Paladin_Holy,
    spellCastEvents: [
      makeSpellCastEvent(wall, at(10), "paladin", "Paladin", "paladin"),
    ],
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        wall,
        at(10),
        "paladin",
        "paladin",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        wall,
        at(18),
        "paladin",
        "paladin",
        "BUFF",
      ),
    ],
    damageIn: [
      ...[1, 2, 3, 4, 5, 8.5].map((s) => hp(s, 1000)),
      hp(9.5, 1100),
      ...[10.5, 11.5, 14, 15, 16, 16.5, 17.5].map((s) => hp(s, 650)),
      hp(18.5, 1000),
      hp(19.5, 1000),
    ],
    advancedActions: [8, 9, 11, 12].map((s) =>
      makeAdvancedAction(at(s), 3, 4, 50000, 35000),
    ),
  });
  const attacker = makeUnit("attacker", {
    reaction: CombatUnitReaction.Hostile,
  });
  return {
    dataType: "ArenaMatch",
    units: { paladin, attacker },
    startTime,
    endTime: at(35),
    durationInSeconds: 35,
    startInfo: { bracket: "3v3", zoneId: "1825", isRanked: true },
    playerId: paladin.id,
    playerTeamId: null,
    result: CombatResult.Unknown,
    winningTeamId: null,
    hasAdvancedLogging: true,
    timezone: "UTC",
    wowVersion: "retail",
    rawLines: [],
  };
}

it("backtests a stored report with rawLines omitted and excludes ineligible saved hits", () => {
  const report = analyzeMitigationTiming(reportedCombat(true, true));
  expect(report.counts).toMatchObject({ paired: 1, baselinePassed: 1 });
  const cast = report.results[0]!;
  expect(cast).toMatchObject({
    id: wall,
    unitId: "paladin",
    baseline: { n: 7, wape: 0 },
  });
  const shifted = cast.variants.find((row) => row.movement === 2000);
  expect(shifted?.gainedProtection).toBeCloseTo(350);
  expect(shifted?.lostProtection).toBeCloseTo(700);
  expect(shifted?.excluded).toBe(1);
  expect(report.counts.estimatedVariants).toBeUndefined();
});

it("labels old documents as conditional and allows callers to require evidence", () => {
  const old = reportedCombat(false);
  const report = analyzeMitigationTiming(old);
  expect(report.results[0]?.baseline).toBeNull();
  expect(report.counts.baselineChecked).toBeUndefined();
  expect(report.counts.estimatedVariants).toBeGreaterThan(0);
  expect(
    analyzeMitigationTiming(old, { includeEstimates: false }).results,
  ).toEqual([]);
});
