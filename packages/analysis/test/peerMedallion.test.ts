import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import aggregate from "../src/data/peerMedallionAggregate.json";
import trinkets from "../src/data/trinketItemIds.json";
import { peerMedallionWindows } from "../src/utils/peerMedallion";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const start = 1_794_000_000_000;
beforeAll(async () => {
  await ensureAnalysisData();
});

function fixture() {
  const enemy = makeUnit("Player-enemy");
  const ownerId = "Player-owner";
  const owner = makeUnit(ownerId, {
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
    info: {
      equipment: Array.from({ length: 14 }, (_, i) => ({
        id: i === 12 ? trinkets.gladiatorItemIds[0] : "0",
      })),
    },
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "119381",
        start + 6_030,
        enemy.id,
        ownerId,
      ),
    ],
    spellCastEvents: [
      makeSpellCastEvent("336126", start + 7_300, ownerId, ownerId, ownerId),
    ],
    advancedActions: [makeAdvancedAction(start + 6_200, 10, 10, 100, 88)],
  });
  const friends = [
    owner,
    ...[55, 75].map((hp, i) =>
      makeUnit(`Player-ally-${i}`, {
        advancedActions: [
          makeAdvancedAction(start + 6_200, 11 + i, 11, 100, hp),
        ],
      }),
    ),
  ];
  const enemies = [
    enemy,
    makeUnit("Player-enemy-two"),
    makeUnit("Player-enemy-three"),
  ];
  const combat: AtomicArenaCombat = {
    dataType: "ShuffleRound",
    sequenceNumber: 1,
    playerId: owner.id,
    playerTeamId: "0",
    result: CombatResult.Unknown,
    winningTeamId: null,
    durationInSeconds: 15,
    hasAdvancedLogging: true,
    timezone: "UTC",
    wowVersion: "retail",
    startTime: start,
    endTime: start + 15_000,
    rawLines: [],
    units: Object.fromEntries(
      [...friends, ...enemies].map((unit) => [unit.id, unit]),
    ),
    startInfo: {
      bracket: "Rated Solo Shuffle",
      zoneId: "unknown",
      isRanked: true,
    },
  };
  return { combat, friends, enemies, owner };
}

it("looks up a newly supplied round with only its own observed press outcome", () => {
  const { combat, friends, enemies, owner } = fixture();
  expect(peerMedallionWindows(combat, friends, enemies, owner)).toEqual([
    expect.objectContaining({
      atSeconds: 6.5,
      ownHp: 88,
      partyMinHp: 55,
      role: "other",
      control: expect.objectContaining({ spellId: "119381" }),
      observedPress: expect.objectContaining({ atSeconds: 7.3 }),
      reference: expect.objectContaining({
        partyHealth: "atMost60",
        ratePct: 45,
      }),
    }),
  ]);
  owner.spellCastEvents = [];
  expect(
    peerMedallionWindows(combat, friends, enemies, owner)[0],
  ).toMatchObject({
    atSeconds: 6.5,
    ownHp: 88,
    observedPress: null,
  });
});

it("requires fresh team HP and the supported bracket", () => {
  const { combat, friends, enemies, owner } = fixture();
  friends[1].advancedActions = [];
  expect(peerMedallionWindows(combat, friends, enemies, owner)).toEqual([]);
  const next = fixture();
  next.combat.startInfo.bracket = "3v3";
  expect(
    peerMedallionWindows(next.combat, next.friends, next.enemies, next.owner),
  ).toEqual([]);
});

it("uses the anonymous healer rate for the active health band", () => {
  const { combat, friends, enemies, owner } = fixture();
  owner.class = CombatUnitClass.Paladin;
  owner.spec = CombatUnitSpec.Paladin_Holy;
  const cell = aggregate.cells.find(
    (row) =>
      row.role === "healer" &&
      (row.partyHealth === "atMost60" || row.partyHealth === "all"),
  );
  expect(cell).toBeDefined();
  expect(
    peerMedallionWindows(combat, friends, enemies, owner)[0],
  ).toMatchObject({
    role: "healer",
    partyMinHp: 55,
    observedPress: { atSeconds: 7.3 },
    reference: {
      minimumPersonalRating: aggregate.minimumPersonalRating,
      partyHealth: cell?.partyHealth,
      sampleBand: cell?.sampleBand,
      ratePct: cell?.ratePct,
    },
  });
});

it("publishes disjoint coarse cells with no record-level data", () => {
  expect(Object.keys(aggregate).sort()).toEqual([
    "cells",
    "minimumPersonalRating",
    "version",
  ]);
  for (const cell of aggregate.cells) {
    expect(Object.keys(cell).sort()).toEqual([
      "partyHealth",
      "ratePct",
      "role",
      "sampleBand",
    ]);
    expect(cell.ratePct % 5).toBe(0);
    expect(["15–24", "25–49", "50+"]).toContain(cell.sampleBand);
    expect(
      aggregate.cells.some(
        (candidate) =>
          candidate !== cell &&
          candidate.role === cell.role &&
          (candidate.partyHealth === "all" || cell.partyHealth === "all"),
      ),
    ).toBe(false);
  }
});
