import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitReaction,
  CombatUnitSpec,
  type IAbsorbEvent,
  type IAuraEvent,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it, vi } from "vitest";

import { extractCandidateFindings } from "../src/analysis/candidateFindings";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import { unitCooldownEntry } from "../src/utils/cooldowns";
import {
  createRoundDefense,
  DefensiveState,
} from "../src/utils/defensiveLifecycle";
import { enemyDefensiveEvents } from "../src/utils/enemyDefensives";
import { kwAuraReadPressesS } from "../src/utils/kwAuraReadPresses";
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
const aura = (
  event: LogEvent,
  id: string,
  time: number,
  source: string,
  dest = "target",
): IAuraEvent => ({
  ...(makeAuraEvent(event, id, at(time), source, dest, "BUFF") as unknown as IAuraEvent),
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
  const lazy = createRoundDefense();
  expect(lazy.lives).toEqual([]);
  expect(createRoundDefense()).not.toBe(lazy);
  expect(lazy).not.toBe(replay);
  expect(replay).not.toBe(state);
  expect(replay.lives).toEqual(createRoundDefense(combat, [owner], enemies).lives);
});

it("作茧缚命无成功行也消费冷却，同时保留同回合可见按键（#271 E）", () => {
  const { combat, dk } = shellRound(false);
  const cocoon = "116849";
  dk.spec = CombatUnitSpec.Monk_Mistweaver;
  dk.spellCastEvents = [
    makeSpellCastEvent(cocoon, at(60), "target", "target", "caster") as unknown as ISpellEvent,
  ];
  combat.units.target!.auraEvents = [
    aura(LogEvent.SPELL_AURA_APPLIED, cocoon, 10, "caster"),
    aura(LogEvent.SPELL_AURA_REMOVED, cocoon, 22, "caster"),
    aura(LogEvent.SPELL_AURA_APPLIED, cocoon, 60, "caster"),
  ];
  expect(kwAuraReadPressesS(dk, combat).get(cocoon)).toEqual([10, 60]);
  expect(unitCooldownEntry(dk, combat, cocoon)?.casts[0]).toMatchObject({
    targetName: "target",
    timedAtLatest: true,
  });
});

it("作茧缚命重列前的本盾吸收只给持续时间下界（#271 F2）", () => {
  const { combat, dk, enemies } = shellRound();
  const cocoon = "116849";
  dk.spec = CombatUnitSpec.Monk_Mistweaver;
  dk.spellCastEvents = [];
  const target = combat.units.target!;
  target.auraEvents = [
    ...target.auraEvents.filter((row) => row.spellId !== allyShell),
    aura(LogEvent.SPELL_AURA_APPLIED, cocoon, 34, "caster"),
    aura(LogEvent.SPELL_AURA_REMOVED, cocoon, 45.178, "caster"),
  ];
  target.absorbsIn = [
    { ...bind(33, "caster"), spellId: "406220" },
    { ...bind(33.1, "someone"), spellId: cocoon },
    { ...bind(33.262, "caster"), spellId: cocoon },
  ];
  expect(buildAuraIntervals(target, combat)).toContainEqual(
    expect.objectContaining({
      spellId: cocoon,
      fromS: 34,
      inferredStart: false,
      cocoonSeenBeforeRelistS: 33.262,
    }),
  );
  const shield = enemyDefensiveEvents(dk, enemies, combat).find(
    (event) => event.spellId === cocoon,
  );
  expect(shield).toMatchObject({
    auraFromS: 33.262,
    auraInferredStart: true,
    durationIsLowerBound: true,
  });
  expect(shield?.observedSeconds).toBeCloseTo(11.916);
});

it("作茧缚命本人光环整批重列时只计一次已知按键（#271 E）", () => {
  const { combat, dk } = shellRound();
  const cocoon = "116849";
  dk.spec = CombatUnitSpec.Monk_Mistweaver;
  dk.spellCastEvents = [
    makeSpellCastEvent(cocoon, at(32), "caster", "caster", "caster") as unknown as ISpellEvent,
  ];
  dk.auraEvents = [
    aura(LogEvent.SPELL_AURA_APPLIED, cocoon, 32, "caster", "caster"),
    ...Array.from({ length: 6 }, (_, index) =>
      aura(LogEvent.SPELL_AURA_APPLIED, String(900000 + index), 34, "caster", "caster"),
    ),
    aura(LogEvent.SPELL_AURA_APPLIED, cocoon, 34, "caster", "caster"),
    aura(LogEvent.SPELL_AURA_REMOVED, cocoon, 42, "caster", "caster"),
  ];
  expect(kwAuraReadPressesS(dk, combat).get(cocoon)).toEqual([32]);
});

it.each(["external", "self", "ambiguous", "relisted"] as const)(
  "只从明确的首次施加补足作茧缚命目标（%s，#271 E）",
  (kind) => {
    const { combat, dk, enemies, friends } = shellRound(false);
    const cocoon = "116849";
    dk.spec = CombatUnitSpec.Monk_Mistweaver;
    dk.spellCastEvents = [];
    combat.units.target!.auraEvents =
      kind === "self"
        ? []
        : [
            aura(LogEvent.SPELL_AURA_APPLIED, cocoon, 10, "caster"),
            aura(LogEvent.SPELL_AURA_REMOVED, cocoon, 22, "caster"),
            ...Array.from({ length: kind === "relisted" ? 6 : 0 }, (_, index) =>
              aura(LogEvent.SPELL_AURA_APPLIED, String(900000 + index), 10, "target"),
            ),
          ];
    dk.auraEvents =
      kind === "self" || kind === "ambiguous"
        ? [
            aura(LogEvent.SPELL_AURA_APPLIED, cocoon, 10, "caster", "caster"),
            aura(LogEvent.SPELL_AURA_REMOVED, cocoon, 22, "caster", "caster"),
          ]
        : [];
    if (kind === "external") {
      const windows = computeOffensiveWindows(enemies, friends, combat)
        .filter((window) => window.targetUnitId === dk.id)
        .map(({ fromSeconds, toSeconds }) => [fromSeconds, toSeconds]);
      expect(windows).toEqual([[10, 68]]);
    }
    expect(unitCooldownEntry(dk, combat, cocoon)?.casts).toEqual([
      expect.objectContaining({ timeSeconds: 10, timedAtLatest: true }),
    ]);
    expect(unitCooldownEntry(dk, combat, cocoon)?.casts[0]?.targetName).toBe(
      kind === "external" ? "target" : kind === "self" ? "caster" : undefined,
    );
  },
);
