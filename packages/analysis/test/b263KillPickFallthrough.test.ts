/**
 * B263 assembly review (codex sol 80-WSL-BW57-1 / -2) on pipeline T283: the
 * kill-attempt pick ranks enemies by what the team SENT and floors it on
 * what the target TOOK. A leader whose sent damage is held up by a deferral
 * shield (Time Dilation) can lead the ranking and fail the floor; the
 * cluster's attempt must then go to the next enemy that clears it, not be
 * dropped — and with it the Mass Dispel line the attempt is the pressure of.
 */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { extractCandidateFindings } from "../src/analysis/candidateFindings";
import { CANDIDATE_TYPE_FLAGS } from "../src/data/candidateTypeFlags";
import { ensureAnalysisData } from "../src/data/ensure";
import { extractKillAttempts } from "../src/utils/killAttempts";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const ms = (s: number) => T0 + s * 1000;
const TIME_DILATION = "357170";
const CYCLONE = "33786";
const RECK = "1719";

const hp = (untilS = 120) =>
  Array.from({ length: untilS + 1 }, (_, s) =>
    makeAdvancedAction(ms(s), 0, 0, 100, 100),
  );
const hit = (dest: string, s: number, amount: number) => ({
  ...makeDamageEvent(ms(s), amount, dest),
  srcUnitId: "e1",
  srcUnitName: "War",
});
const held = (dest: string, s: number, amount: number) => ({
  spellId: TIME_DILATION,
  spellName: "Time Dilation",
  srcUnitId: "e1",
  destUnitId: dest,
  timestamp: ms(s),
  effectiveAmount: amount,
  logLine: { event: LogEvent.SPELL_ABSORBED, timestamp: ms(s), parameters: [] },
});
const cyclone = (dest: string, s: number) => [
  makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, CYCLONE, ms(s), "e2", dest),
  makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, CYCLONE, ms(s + 5), "e2", dest),
];

/** A takes 20k and Time Dilation holds 20k more of what the warrior sent it
 * (sent 40k, taken 20k); B takes 35k in the credit seconds after the
 * Recklessness bracket. Cyclones land on A at 34 s and on B at 43 s. */
function round(heldOnA: number) {
  const owner = makeUnit("player-1", {
    name: "Owner",
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Discipline,
    reaction: CombatUnitReaction.Friendly,
    info: {},
    advancedActions: hp(),
  });
  const a = makeUnit("f2", {
    name: "MateA",
    class: CombatUnitClass.Mage,
    spec: CombatUnitSpec.Mage_Frost,
    reaction: CombatUnitReaction.Friendly,
    info: {},
    advancedActions: hp(),
    auraEvents: cyclone("f2", 34),
  });
  const b = makeUnit("f3", {
    name: "MateB",
    class: CombatUnitClass.Hunter,
    spec: CombatUnitSpec.Hunter_Marksmanship,
    reaction: CombatUnitReaction.Friendly,
    info: {},
    advancedActions: hp(),
    auraEvents: cyclone("f3", 43),
  });
  const war = makeUnit("e1", {
    name: "War",
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
    reaction: CombatUnitReaction.Hostile,
    info: {},
    advancedActions: hp(),
    spellCastEvents: [
      makeSpellCastEvent(
        RECK,
        ms(30),
        "e1",
        "War",
        "e1",
        "War",
        0,
        "Recklessness",
      ),
    ],
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        RECK,
        ms(30),
        "e1",
        "e1",
        "BUFF",
      ),
    ],
    damageOut: [
      hit("f2", 35, 20_000),
      ...(heldOnA ? [held("f2", 36, heldOnA)] : []),
      hit("f3", 43, 35_000),
    ] as never,
  });
  const druid = makeUnit("e2", {
    name: "Druid",
    class: CombatUnitClass.Druid,
    spec: CombatUnitSpec.Druid_Restoration,
    reaction: CombatUnitReaction.Hostile,
    info: {},
    advancedActions: hp(),
  });
  const evoker = makeUnit("e3", {
    name: "Evo",
    class: CombatUnitClass.Evoker,
    spec: CombatUnitSpec.Evoker_Preservation,
    reaction: CombatUnitReaction.Hostile,
    info: {},
    advancedActions: hp(),
  });
  const units: Record<string, unknown> = {};
  for (const u of [owner, a, b, war, druid, evoker]) units[u.id] = u;
  return {
    combat: {
      startTime: T0,
      endTime: ms(120),
      startInfo: { bracket: "3v3" },
      units,
    },
    friends: [owner, a, b],
    enemies: [war, druid, evoker],
  };
}

describe("B263 — a kill pick under the taken floor passes to the next enemy that clears it", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("sent 40k into A (20k taken, 20k held), 35k taken by B: the attempt is on B", () => {
    const { combat, friends, enemies } = round(20_000);
    const out = extractKillAttempts(enemies, friends, combat as never);
    expect(out.map((k) => k.targetName)).toEqual(["MateB"]);
  });

  it("the Mass Dispel line the attempt is the pressure of survives", () => {
    const mdRows = () =>
      extractCandidateFindings(round(20_000).combat as never, "player-1").filter(
        (e) => e.type === "md-cyclone-window",
      );
    // paused (user ruling 37, 2027-01-01): nothing is emitted by default
    expect(mdRows()).toHaveLength(0);
    const savedFlags = { ...CANDIDATE_TYPE_FLAGS };
    try {
      CANDIDATE_TYPE_FLAGS.mdCycloneWindow = true;
      const md = mdRows();
      expect(md).toHaveLength(1);
      expect(md[0]!.t).toBe(43);
      expect(md[0]!.facts.pressure).toContain("enemy kill attempt on MateB");
    } finally {
      Object.assign(CANDIDATE_TYPE_FLAGS, savedFlags);
    }
  });

  it("control: with nothing held, A leads neither ranking nor floor and B is the pick as before", () => {
    const { combat, friends, enemies } = round(0);
    const out = extractKillAttempts(enemies, friends, combat as never);
    expect(out.map((k) => k.targetName)).toEqual(["MateB"]);
  });
});
