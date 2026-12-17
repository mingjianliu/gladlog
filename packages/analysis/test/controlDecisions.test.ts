import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { controlDecisions } from "../src/analysis/controlDecisions";
import { fmtFactTime } from "../src/analysis/factFormat";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const start = 1_000_000;
const at = (seconds: number) => start + Math.round(seconds * 1_000);
const healer = "healer";
const victim = "victim";
const enemy = "enemy";
const pain = "33206";
const song = "198909";
const trap = "3355";
const legSweep = "119381";
const fear = "5246";
const medallion = "336126";
const applied = LogEvent.SPELL_AURA_APPLIED;
const removed = LogEvent.SPELL_AURA_REMOVED;
const cc = (id: string, event: LogEvent, time: number, source = enemy) =>
  makeAuraEvent(event, id, at(time), source, healer);
const cast = (id: string, time: number, target = victim) =>
  makeSpellCastEvent(id, at(time), target, target, healer);

beforeAll(async () => ensureAnalysisData());

function fixture(
  auras: ReturnType<typeof cc>[],
  presses: ReturnType<typeof cast>[],
  death = 126.072,
) {
  const owner = makeUnit(healer, {
    name: healer,
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Discipline,
    info: {},
    auraEvents: auras,
    spellCastEvents: presses,
  });
  const mate = makeUnit(victim, {
    name: victim,
    info: {},
    deathRecords: [{ timestamp: at(death), event: LogEvent.UNIT_DIED }],
  });
  const attacker = makeUnit(enemy, {
    name: enemy, info: {}, reaction: CombatUnitReaction.Hostile,
  });
  const combat = {
    units: { healer: owner, victim: mate, enemy: attacker },
    startTime: start,
    endTime: at(death + 0.9),
    startInfo: { zoneId: "unknown", bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  const event: CandidateEvent = {
    type: "death-setup",
    id: `death-setup:${victim}:${Math.round(death)}:healer-locked`,
    t: death - 3,
    unitNames: [healer, victim],
    facts: { kind: "healer-locked", healer, victim, deathT: fmtFactTime(death) },
  };
  return { owner, combat, event };
}

it("区分昏迷例外和随后重叠的恐惧，并保留死前实际压制", () => {
  const { combat, owner, event } = fixture([
    cc(legSweep, applied, 43), cc(legSweep, removed, 45),
    cc(song, applied, 118.8), cc(song, removed, 119.451),
    cc(legSweep, applied, 120.045), cc(legSweep, removed, 122.045),
    cc(fear, applied, 121.2), cc(fear, removed, 124.8),
  ], [cast(pain, 44), cast(medallion, 119.452, healer), cast(pain, 125.417)]);
  const { note, evidence } = controlDecisions(combat, owner, [event])[0]!;
  expect(evidence).toContainEqual({
    kind: "release", spell: "Song of Chi-Ji", atMs: 119451, cause: "trinket",
    spellId: song, sourceUnitId: enemy, targetUnitId: healer, fromMs: 118800,
    lineIndex: expect.any(Number), closeLineIndex: expect.any(Number),
  });
  expect(evidence).toContainEqual({
    kind: "save", spell: "Pain Suppression", spellId: pain, sourceUnitId: healer, targetUnitId: victim, lineIndex: expect.any(Number), recipient: "victim", atMs: 125417, deathMs: 126072,
  });
  expect(note).toContain("Leg Sweep did not block it");
  expect(note).toContain("earlier same-round press: Pain Suppression at 44.000s during Leg Sweep");
  expect(note).toContain("121.200s–122.045s blocked by Intimidating Shout");
  expect(note).toContain("logged press: Pain Suppression on victim at 125.417s (655 ms before death)");
  expect(note).toContain("release: Song of Chi-Ji at 119.451s by PvP trinket (cut short; had not expired)");
});

it("分开陷阱解除与死后成功行，保留未知的自然结束原因", () => {
  const { combat, owner, event } = fixture([
    cc(trap, applied, 79.440), cc(trap, removed, 82.890),
  ], [cast(medallion, 83.152, healer), cast(pain, 83.2)], 82.943);
  const rows = controlDecisions(combat, owner, [event]);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.evidence).toContainEqual({kind: "trinket", spellId: medallion, sourceUnitId: healer, targetUnitId: healer, lineIndex: expect.any(Number), atMs: 83152, deathMs: 82943});
  expect(rows[0]!.evidence.some(r => r.kind === "save" || (r.kind === "release" && r.cause === "trinket"))).toBe(false);
  expect(rows[0]).toMatchObject({ eventId: event.id });
  expect(rows[0]?.note).toContain("control: Freezing Trap 79.440s–82.890s");
  expect(rows[0]?.note).toContain("trinket success: PvP trinket at 83.152s (209 ms after death)");
  expect(rows[0]?.note).not.toMatch(/by PvP trinket|logged press: Pain Suppression/);
});

it("拒绝错人或错回合的死亡锚点", () => {
  const { combat, owner, event } = fixture(
    [cc(song, applied, 121), cc(song, removed, 122)], [],
  );
  expect(controlDecisions(combat, owner, [
    { ...event, id: "death-setup:other:126:healer-locked" },
    { ...event, facts: { ...event.facts, deathT: "128" } },
    { ...event, facts: { ...event.facts, healer: "other" } },
  ])).toEqual([]);
});
