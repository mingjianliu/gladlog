import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitReaction,
  CombatUnitSpec,
  type IAbsorbEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it, vi } from "vitest";

import { extractCandidateFindings } from "../src/analysis/candidateFindings";
import {
  createRoundDefense,
  DefensiveState,
} from "../src/utils/defensiveLifecycle";
import { enemyDefensiveEvents } from "../src/utils/enemyDefensives";
import {
  computeOffensiveWindows,
  computeOffensiveWindowsUncached,
} from "../src/utils/offensiveWindows";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const start = 1_798_000_000_000;
const at = (seconds: number) => start + Math.round(1000 * seconds);
const allyShell = "410358";
const hostile = CombatUnitReaction.Hostile;
const aura = (event: LogEvent, id: string, time: number, source: string) => ({
  ...makeAuraEvent(event, id, at(time), source, "target", "BUFF"),
  srcUnitName: source,
});
const bind = (time: number, src: string): IAbsorbEvent => ({
  timestamp: at(time),
  spellId: allyShell,
  spellName: "Anti-Magic Shell",
  srcUnitId: src,
  srcUnitName: src,
  srcUnitFlags: 0,
  destUnitId: "target",
  destUnitName: "target",
  destUnitFlags: 0,
  attackerId: "attacker",
  absorbedAmount: 80_000,
  logLine: {
    timestamp: at(time),
    event: LogEvent.SPELL_ABSORBED,
    parameters: [],
  },
});

function shellRound(qualifying = true) {
  const dk = makeUnit("caster", {
    name: "caster",
    reaction: hostile,
    spec: CombatUnitSpec.DeathKnight_Frost,
    info: {},
    spellCastEvents: [
      makeSpellCastEvent(allyShell, at(32), "target", "target", "caster"),
    ],
  });
  const when = 34;
  const druid = makeUnit("target", {
    name: "target",
    reaction: hostile,
    spec: CombatUnitSpec.Druid_Feral,
    info: {},
    spellCastEvents: [
      makeSpellCastEvent("22812", at(10), "target", "target", "target"),
    ],
    auraEvents: [
      ...Array.from({ length: qualifying ? 6 : 0 }, (_, index) =>
        aura(
          LogEvent.SPELL_AURA_APPLIED,
          String(900000 + index),
          when,
          "target",
        ),
      ),
      aura(LogEvent.SPELL_AURA_APPLIED, allyShell, when, "caster"),
      aura(LogEvent.SPELL_AURA_REMOVED, allyShell, 36, "caster"),
    ],
    absorbsIn: [bind(33, "caster"), bind(35, "caster")],
  });
  const attacker = makeUnit("attacker", {
    reaction: CombatUnitReaction.Friendly,
  });
  const combat: AtomicArenaCombat = {
    dataType: "ArenaMatch",
    startTime: start,
    endTime: at(68),
    durationInSeconds: 68,
    playerId: "attacker",
    playerTeamId: null,
    result: CombatResult.Unknown,
    winningTeamId: null,
    startInfo: { bracket: "2v2", zoneId: "unknown", isRanked: true },
    units: { caster: dk, target: druid, attacker },
    rawLines: [],
    timezone: "UTC",
    wowVersion: "retail",
    hasAdvancedLogging: true,
  };
  return { combat, enemies: [druid, dk], friends: [attacker], dk };
}

it("shares the lifecycle reader for external shields while preserving a witnessed cut", () => {
  const { combat, enemies, friends, dk } = shellRound();
  const state = new DefensiveState();
  const bounds = vi.spyOn(state, "boundedAuraIntervals");
  const current = computeOffensiveWindows(enemies, friends, combat);
  expect(
    computeOffensiveWindowsUncached(enemies, friends, combat, undefined, state),
  ).toEqual(current);
  expect(bounds).toHaveBeenCalledWith(
    enemies[0],
    expect.any(Array),
    combat.units,
    combat.startTime,
  );
  expect(
    enemyDefensiveEvents(dk, enemies, combat, undefined, new DefensiveState()),
  ).toContainEqual(
    expect.objectContaining({
      spellId: allyShell,
      atSeconds: 32,
      pairedToS: 36,
      absorbedAmount: 160_000,
    }),
  );
  expect(
    current
      .filter((row) => row.targetUnitId === "target")
      .map(({ fromSeconds, toSeconds }) => [fromSeconds, toSeconds]),
  ).toEqual([
    [22, 32],
    [36, 68],
  ]);
});

it("does not backdate the late aura without a visibility re-listing", () => {
  const { combat, enemies, dk } = shellRound(false);
  const shell = enemyDefensiveEvents(dk, enemies, combat).filter(
    (event) => event.spellId === allyShell,
  );
  expect(shell.find((event) => event.atSeconds === 32)?.pairedToS).toBeUndefined();
  expect(shell).toContainEqual(
    expect.objectContaining({ auraFromS: 34, absorbedAmount: 80_000 }),
  );
});

it("keeps an excluded-window query apart from the factual shield state", () => {
  const { combat, enemies, friends } = shellRound();
  const state = new DefensiveState();
  const factual = computeOffensiveWindowsUncached(
    enemies, friends, combat, undefined, state,
  );
  const bounds = vi.spyOn(state, "boundedAuraIntervals");
  const excluded = { holderId: "target", spellId: allyShell, fromS: 32 };
  const without = computeOffensiveWindowsUncached(
    enemies, friends, combat, excluded, state,
  );
  expect(bounds).not.toHaveBeenCalled();
  expect(without).not.toEqual(factual);
  expect(without).toEqual(
    computeOffensiveWindowsUncached(enemies, friends, combat, excluded),
  );
  expect(computeOffensiveWindowsUncached(
    enemies, friends, combat, undefined, state,
  )).toEqual(factual);
});

it("lets one candidate extraction use its caller's defence evidence without sharing the replay history", () => {
  const { combat, enemies } = shellRound();
  const owner = makeUnit("attacker", {
    info: {},
    reaction: CombatUnitReaction.Friendly,
    spec: CombatUnitSpec.Paladin_Retribution,
    spellCastEvents: [
      makeSpellCastEvent("31884", at(31), "attacker", "attacker", "attacker"),
    ],
    damageOut: [{
      ...makeDamageEvent(at(34), 70_000, "target"),
      srcUnitId: "attacker",
    }],
  });
  combat.units[owner.id] = owner;
  const state = new DefensiveState();
  const bounds = vi.spyOn(state, "boundedAuraIntervals");
  const current = extractCandidateFindings(combat, owner.id, undefined, state);
  expect(bounds).toHaveBeenCalledWith(
    enemies[0],
    expect.any(Array),
    combat.units,
    combat.startTime,
  );
  expect(current).toEqual(extractCandidateFindings({ ...combat }, combat.playerId));

  const replay = createRoundDefense(combat, [owner], enemies);
  expect(replay).not.toBe(state);
  expect(replay.lives).toEqual(createRoundDefense(combat, [owner], enemies).lives);
});
