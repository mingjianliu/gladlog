import { beforeAll, expect, it } from "vitest";

import { externalUnusedInputOf, hoardedManaGate } from "../src/analysis/candidateFindings";
import { ensureAnalysisData } from "../src/data/ensure";
import { deathWindowFreedom } from "../src/utils/deathOutcomeAnalysis";
import { affordableAt } from "../src/utils/resourceAt";

beforeAll(async () => { await ensureAnalysisData(); });

const combat = { startTime: 10000, endTime: 30000 };
const spell = "357170";
const evoker = (current: number) => ({
  id: "self", spec: "1468", name: "self",
  info: { talents: [{ id1: 93263, id2: 115568, count: 1 }] },
  auraEvents: [], spellCastEvents: [],
  advancedActions: [17000].map(timestamp => ({
    advancedActorId: "self", logLine: { timestamp },
    advancedActorPowers: [{ type: 0, current, max: 250000 }],
  })),
} as never);

it("death freedom keeps a Time Dilation discount from authorizing blame", () => {
  const free = (mana: number) => deathWindowFreedom(
    evoker(mana), new Set(), 10000, 12, 5, spell, undefined, combat,
  )?.longestFreeS;
  expect(affordableAt(evoker(4700), spell, 19000, undefined, combat)?.cost).toBe(4675);
  expect(free(5500)).toBe(5);
  expect(free(4700)).toBe(0);
});

it("cd-hoarded uses the nominal Time Dilation gate at round-relative times", () => {
  const gate = (mana: number) => hoardedManaGate(evoker(mana), combat, undefined)(spell, 7, 12);
  expect(gate(5500)).toBe(true);
  expect(gate(4700)).toBe(false);
});

it("external-unused keeps the whole final five seconds exempt", () => {
  const unpaid = (mana: number) => externalUnusedInputOf({
    owner: evoker(mana), combat, start: combat.startTime, victim: { id: "ally" },
    deathT: 12, enemies: [], units: [], ownerCds: [], ownerCcInstances: () => [],
  }).unaffordable!(spell);
  expect(unpaid(5500)).toEqual([]);
  expect(unpaid(4700)).toEqual([{ atSeconds: 7, durationSeconds: 5 }]);
});
