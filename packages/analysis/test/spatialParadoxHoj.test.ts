import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { ccSamplerFor } from "../src/utils/ccTargetState";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import {
  analyzeHealerExposureAtBurst,
  formatEnemyCCKitHeader,
  formatHealerExposureEntries,
} from "../src/utils/healerExposureAnalysis";
import { ccThreatReachYards } from "../src/utils/spellRange";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const HOJ = "853";
const PARADOX = "406789";

function aura(
  event: LogEvent,
  second: number,
  spell = PARADOX,
  target = "paladin",
) {
  return makeAuraEvent(event, spell, at(second), "evoker", target, "BUFF");
}

function combatOf(...units: ICombatUnit[]): AtomicArenaCombat {
  return {
    startTime: START,
    endTime: at(40),
    startInfo: { zoneId: "" },
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  } as AtomicArenaCombat;
}

function positions(id: string, x: number) {
  return [4, 5, 6, 7, 8, 9, 10].map((s) => ({
    ...makeAdvancedAction(at(s), x, 0),
    advancedActorId: id,
  }));
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("Hammer of Justice under Spatial Paradox (#237)", () => {
  it("reads the caster's received aura at the instant, respecting same-ms row order", () => {
    const applied = aura(LogEvent.SPELL_AURA_APPLIED, 5);
    const removed = aura(LogEvent.SPELL_AURA_REMOVED, 8);
    const caster = makeUnit("paladin", { auraEvents: [applied, removed] });
    const combat = combatOf(caster);
    const reach = (s: number, lineIndex?: number, spellId = HOJ) =>
      ccThreatReachYards(caster, spellId, { combat, timestamp: at(s), lineIndex });

    expect(ccThreatReachYards(caster, HOJ)).toBe(10);
    expect(reach(4.999)).toBe(10);
    expect(reach(5, applied.logLine.lineIndex - 1)).toBe(10);
    expect(reach(5, applied.logLine.lineIndex + 1)).toBe(20);
    expect(reach(5)).toBe(20);
    expect(reach(8, removed.logLine.lineIndex - 1)).toBe(20);
    expect(reach(8, removed.logLine.lineIndex + 1)).toBe(10);
    expect(reach(8)).toBe(10);
    expect(reach(6, undefined, "2094")).toBe(15);
  });

  it("uses observed refreshes and caps a missing close at expiry", () => {
    const refresh = aura(LogEvent.SPELL_AURA_REFRESH, 8);
    const caster = makeUnit("paladin", {
      auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, 5), refresh],
    });
    const combat = combatOf(caster);
    const reach = (s: number) =>
      ccThreatReachYards(caster, HOJ, { combat, timestamp: at(s) });
    expect(reach(17.999)).toBe(20);
    expect(reach(18)).toBe(10);

    const refreshOnly = makeUnit("paladin", { auraEvents: [refresh] });
    const refreshCombat = combatOf(refreshOnly);
    const reachAfterRefresh = (s: number) =>
      ccThreatReachYards(refreshOnly, HOJ, {
        combat: refreshCombat,
        timestamp: at(s),
      });
    expect(reachAfterRefresh(7.999)).toBe(10);
    expect(reachAfterRefresh(8)).toBe(20);
  });

  it("does not borrow an earlier application when the aura falls and reopens in one ms", () => {
    const first = aura(LogEvent.SPELL_AURA_APPLIED, 5);
    const removed = aura(LogEvent.SPELL_AURA_REMOVED, 5);
    const press = makeSpellCastEvent(
      HOJ, at(5), "target", "Target", "paladin", "Paladin",
    );
    const second = aura(LogEvent.SPELL_AURA_APPLIED, 5);
    const caster = makeUnit("paladin", { auraEvents: [first, removed, second] });
    const combat = combatOf(caster);
    const reach = (lineIndex: number) =>
      ccThreatReachYards(caster, HOJ, { combat, timestamp: at(5), lineIndex });
    expect(reach(press.logLine.lineIndex)).toBe(10);
    expect(reach(second.logLine.lineIndex + 1)).toBe(20);
  });

  it("lone removals, a different receiver, and the evoker-side copy do not grant range", () => {
    const caster = makeUnit("paladin", {
      auraEvents: [
        aura(LogEvent.SPELL_AURA_REMOVED, 8),
        aura(LogEvent.SPELL_AURA_APPLIED, 5, PARADOX, "evoker"),
        aura(LogEvent.SPELL_AURA_APPLIED, 5, "406732"),
      ],
    });
    const combat = combatOf(caster);
    expect(ccThreatReachYards(caster, HOJ, { combat, timestamp: at(6) })).toBe(10);
  });

  it("samples reach at the grid second for the same caster and target", () => {
    const owner = makeUnit("paladin", {
      spec: CombatUnitSpec.Paladin_Holy,
      advancedActions: positions("paladin", 0),
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 5.2),
        aura(LogEvent.SPELL_AURA_REMOVED, 8),
      ],
    });
    const target = makeUnit("target", {
      reaction: CombatUnitReaction.Hostile,
      advancedActions: positions("target", 15),
    });
    const sampler = ccSamplerFor({
      combat: combatOf(owner, target),
      owner,
      cd: {
        spellId: HOJ,
        spellName: "Hammer of Justice",
        tag: "CC",
        cooldownSeconds: 60,
        maxChargesDetected: 1,
        casts: [],
        availableWindows: [],
        neverUsed: true,
      },
      enemyIds: new Set([target.id]),
    });
    expect(sampler?.stateAt(target, 5)).toEqual({
      ok: false,
      reason: "out-of-range",
    });
    expect(sampler?.stateAt(target, 6)).toMatchObject({
      ok: true,
      distanceYards: 15,
    });
    expect(sampler?.stateAt(target, 8)).toEqual({
      ok: false,
      reason: "out-of-range",
    });
  });

  it("lists the control and prints it in the enemy kit at the buffed burst opening", () => {
    const enemy = makeUnit("paladin", {
      name: "Paladin",
      spec: CombatUnitSpec.Paladin_Holy,
      reaction: CombatUnitReaction.Hostile,
      advancedActions: positions("paladin", 32),
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 5.8),
        aura(LogEvent.SPELL_AURA_REMOVED, 8),
      ],
    });
    const healer = makeUnit("healer", {
      spec: CombatUnitSpec.Priest_Discipline,
      advancedActions: positions("healer", 0),
    });
    const combat = combatOf(enemy, healer);
    const friendSummary = analyzePlayerCCAndTrinket(healer, [enemy], combat);
    const read = (fromSeconds: number) =>
      analyzeHealerExposureAtBurst(
        [{
          fromSeconds,
          toSeconds: fromSeconds + 4,
          activeCDs: [],
          threatScore: 4,
          threatLabel: "High",
          dangerScore: 4,
          dangerLabel: "High",
          dampeningPct: null,
          damageInWindow: 0,
          damageRatio: 0,
          healerCCed: false,
        }],
        [enemy],
        healer,
        friendSummary,
        [friendSummary],
        "",
        START,
        [enemy, healer],
        combat,
      );
    const exposure = read(6.2);
    expect(exposure.flatMap((e) => e.threats.map((t) => t.ccSpellName)))
      .toContain("Hammer of Justice");
    expect(formatHealerExposureEntries(exposure).map((e) => e.line).join("\n"))
      .toContain("Hammer of Justice");
    expect(formatEnemyCCKitHeader(exposure).join("\n")).toContain("Hammer of Justice");
    expect(read(5.7).flatMap((e) => e.threats)).toEqual([]);
    expect(read(8).flatMap((e) => e.threats)).toEqual([]);
  });
});
