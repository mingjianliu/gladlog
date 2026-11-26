/**
 * T280 (12.1.5 audit 16-6cc00636 D2): a `[CC ON TEAM]` distance read across
 * a span of the log with no position rows. The stealthed rogue logged
 * nothing between 0:01.080 and 0:08.266; its Sap landed at 0:07.057 on a
 * paladin whose own samples sit at 0:06.93 and 0:22.2 (held, then idle). The
 * old read drew the rogue's straight line across the 7.2 s span (33.7 yd for
 * a ~10 yd control); a guarded read now takes the nearer sample, and a
 * distance beyond the control's reach on such a sample is not printed.
 */
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import { distanceBetween } from "../src/utils/losAnalysis";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_700_000_000_000;
const SAP = "6770";
const PALADIN = { x: 529.36, y: 620.28 };
const ROGUE_EARLY = { x: 631.75, y: 630.43 };

const rogue = (late: { x: number; y: number }, lateMs = 8266) =>
  makeUnit("r", {
    reaction: CombatUnitReaction.Hostile,
    advancedActions: [
      makeAdvancedAction(T0 + 1080, ROGUE_EARLY.x, ROGUE_EARLY.y),
      makeAdvancedAction(T0 + lateMs, late.x, late.y),
    ],
  });
const paladin = (sampleMs = 6930) =>
  makeUnit("p", {
    advancedActions: [
      makeAdvancedAction(T0 + sampleMs, PALADIN.x, PALADIN.y),
      makeAdvancedAction(T0 + 22_245, PALADIN.x + 3, PALADIN.y),
    ],
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, SAP, T0 + 7057, "r", "p"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, SAP, T0 + 13_057, "r", "p"),
    ],
  });
const combat = {
  startTime: T0,
  endTime: T0 + 60_000,
  startInfo: { zoneId: "1505" },
};
const sapOf = (
  late: { x: number; y: number },
  lateMs?: number,
  paladinMs?: number,
) =>
  analyzePlayerCCAndTrinket(
    paladin(paladinMs),
    [rogue(late, lateMs)],
    combat,
  ).ccInstances.find((c) => c.spellId === SAP)!;

describe("[CC ON TEAM] distance across a long position span (T280)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("the audit's shape: the nearer sample is beyond Sap's reach, so no distance", () => {
    const late = { x: 548.99, y: 621.4 };
    expect(distanceBetween(late, PALADIN)).toBeCloseTo(19.7, 1);
    const sap = sapOf(late);
    expect(sap).toBeDefined();
    expect(sap.distanceYards).toBeNull();
    expect(sap.losBlocked).toBeNull();
  });

  // codex 85-tk-L3-T280-1b #1 (f0882be6 r1 0:04): a Sap read on a sample
  // 1.3 s away printed 41.6 yd; however far past reach, a stale spot is no
  // reading
  it("far beyond reach on a stale sample: no distance", () => {
    const late = { x: 570.3, y: 621.4 };
    expect(distanceBetween(late, PALADIN)).toBeGreaterThan(40);
    expect(sapOf(late).distanceYards).toBeNull();
  });

  // codex 85-tk-L3-T280-1 #1 / -1b #2 (3435d009 r1 1:38 Hammer of Justice,
  // 9bd4c01f r1 2:23 Cyclone, samples 11 / 54 ms old): a fresh caster
  // sample keeps its distance
  it("beyond reach on a fresh caster sample (within HELD_SAMPLE_FRESH_MS): the distance stays", () => {
    const late = { x: 548.99, y: 621.4 };
    expect(sapOf(late, 7060, 7000).distanceYards).toBeCloseTo(19.7, 1);
  });

  // codex 85-tk-L3-T280-1c (176ed919 r1 0:31, 169ee83b r1 1:45): the
  // holder's age does not count, a held unit stands where it was
  it("beyond reach on a stale holder sample only: the distance stays", () => {
    const late = { x: 548.99, y: 621.4 };
    expect(sapOf(late, 7060, 5600).distanceYards).toBeCloseTo(19.7, 1);
  });

  it("a nearer sample within reach is the distance printed, not the line across the span", () => {
    const late = { x: 535.36, y: 620.28 };
    const sap = sapOf(late);
    expect(sap.distanceYards).toBe(6);
  });
});
