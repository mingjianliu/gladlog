/**
 * FT-T16 (user decision D14, 2026-10-10): a control that lands seconds after
 * its cast — Capacitor Totem, Sigil of Misery, Ring of Frost — is paired with
 * its landing inside the spell's own landing window (`AOE_CC_LANDING_WINDOW_S`)
 * and is then no avoidance. 141470d0 printed, for one totem,
 *   6:56  [CC AVOIDED?]   1(PEvoker): Capacitor Totem (by 6(RShaman)) did not land; Nullifying Shroud (own) active
 *   6:58  [CC ON TEAM]   1(PEvoker) ← Capacitor Totem (by 6(RShaman)'s totem) | 1s …
 * (cast 01:01:50.336, stun 01:01:52.351 — 2.015 s, outside the 1.5 s window).
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { getEnglishSpellName } from "../src/data/spellEffectData";
import {
  analyzePlayerCCAndTrinket,
  CC_LANDED_MATCH_WINDOW_MS,
  ccLandedMatchWindowMs,
} from "../src/utils/ccTrinketAnalysis";
import { AOE_CC_LANDING_WINDOW_S } from "../src/utils/drAnalysis";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const MATCH_START = 1_000_000;
const CAST_AT = MATCH_START + 60_000;
const combat = {
  startTime: MATCH_START,
  endTime: MATCH_START + 300_000,
  startInfo: { zoneId: "1672" },
};
const BLADESTORM = "227847"; // an avoidance buff the real lines name
const CAPACITOR_TOTEM = "192058";
const STATIC_CHARGE = "118905";
const SIGIL_OF_MISERY = "207684";
const SIGIL_OF_MISERY_AURA = "207685";
const RING_OF_FROST = "113724";
const RING_OF_FROST_AURA = "82691";
const POLYMORPH = "118";
const FREEZING_TRAP = "187650";
const FREEZING_TRAP_AURA = "3355";

/** An enemy casts `castId` un-aimed at CAST_AT while the player has Bladestorm
 *  up; `landsAfterMs` = when `auraId` starts on the player (undefined: never). */
function analyze(
  castId: string,
  auraId: string,
  landsAfterMs: number | undefined,
  aimed = false,
  heldBy?: { id: string; from: number; to: number },
  /** the round's end, ms after the cast (default: the fixture's 300 s) */
  roundEndsAfterMs?: number,
) {
  const enemy = makeUnit("enemy-1", {
    name: "Enemy",
    spec: CombatUnitSpec.Shaman_Restoration,
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: [
      makeSpellCastEvent(
        castId,
        CAST_AT,
        aimed ? "player-1" : "0000000000000000",
        aimed ? "PlayerWarrior" : "nil",
        "enemy-1",
        "Enemy",
        0,
        getEnglishSpellName(castId),
      ),
    ],
  });
  const landing =
    landsAfterMs === undefined
      ? []
      : [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            auraId,
            CAST_AT + landsAfterMs,
            "enemy-1",
            "player-1",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            auraId,
            CAST_AT + landsAfterMs + 3_000,
            "enemy-1",
            "player-1",
          ),
        ];
  const player = makeUnit("player-1", {
    name: "PlayerWarrior",
    spec: CombatUnitSpec.Warrior_Arms,
    reaction: CombatUnitReaction.Friendly,
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        BLADESTORM,
        CAST_AT - 1_000,
        "player-1",
        "player-1",
        "BUFF",
      ),
      ...landing,
      ...(heldBy
        ? [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              heldBy.id,
              CAST_AT + heldBy.from,
              "enemy-1",
              "player-1",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              heldBy.id,
              CAST_AT + heldBy.to,
              "enemy-1",
              "player-1",
            ),
          ]
        : []),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        BLADESTORM,
        CAST_AT + 20_000,
        "player-1",
        "player-1",
        "BUFF",
      ),
    ].sort((a, b) => a.timestamp - b.timestamp),
  });
  const r = analyzePlayerCCAndTrinket(
    player,
    [enemy],
    (roundEndsAfterMs === undefined
      ? combat
      : { ...combat, endTime: CAST_AT + roundEndsAfterMs }) as never,
  );
  return {
    landed: r.ccInstances.map((c) => c.spellName),
    avoided: r.ccAvoidedInstances.map((a) => a.spellName),
  };
}

describe("ccLandedMatchWindowMs — the cast ↔ landing window, one function for the producer and the gate", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("a spell with no landing delay keeps CC_LANDED_MATCH_WINDOW_MS both ways", () => {
    expect(CC_LANDED_MATCH_WINDOW_MS).toBe(1500);
    for (const name of ["Polymorph", "Hammer of Justice", "no such spell"])
      expect(ccLandedMatchWindowMs(name), name).toEqual({
        beforeMs: 1500,
        afterMs: 1500,
      });
  });

  it("a delayed control is matched as far after its cast as the landing table says", () => {
    expect(ccLandedMatchWindowMs("Capacitor Totem")).toEqual({
      beforeMs: 1500,
      afterMs: 4500,
    });
    expect(ccLandedMatchWindowMs("Sigil of Misery")).toEqual({
      beforeMs: 1500,
      afterMs: 3000,
    });
    expect(ccLandedMatchWindowMs("Ring of Frost")).toEqual({
      beforeMs: 1500,
      afterMs: 10500,
    });
  });

  it("reads AOE_CC_LANDING_WINDOW_S — every entry with a window, by the name its cast id prints", () => {
    const entries = Object.entries(AOE_CC_LANDING_WINDOW_S);
    expect(entries.length).toBeGreaterThan(0);
    for (const [castId, landing] of entries) {
      const name = getEnglishSpellName(castId);
      // a name, not the id echoed back: the gate only has the printed name
      expect(name, castId).not.toBe(castId);
      expect(ccLandedMatchWindowMs(name).afterMs, name).toBe(
        landing
          ? Math.max(CC_LANDED_MATCH_WINDOW_MS, landing.toS * 1000)
          : CC_LANDED_MATCH_WINDOW_MS,
      );
    }
  });
});

describe("[CC AVOIDED?] — a delayed control that landed is not an avoidance", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("141470d0 6:56: Capacitor Totem's stun 2.015 s after the cast — landed, no avoidance", () => {
    expect(analyze(CAPACITOR_TOTEM, STATIC_CHARGE, 2_015)).toEqual({
      landed: ["Capacitor Totem"],
      avoided: [],
    });
  });

  it("a totem that stunned nobody is still an avoidance line; so is a stun outside the totem's window", () => {
    expect(analyze(CAPACITOR_TOTEM, STATIC_CHARGE, undefined)).toEqual({
      landed: [],
      avoided: ["Capacitor Totem"],
    });
    // 4.5 s is the table's bound — not "any later stun"
    expect(analyze(CAPACITOR_TOTEM, STATIC_CHARGE, 5_000).avoided).toEqual([
      "Capacitor Totem",
    ]);
  });

  it("GH #225 B5 3c8cd2a3 r0 2:57: a totem whose window opens after the round ended avoided nothing; one the round outlived still did", () => {
    const w = AOE_CC_LANDING_WINDOW_S[CAPACITOR_TOTEM]!;
    const endingAfter = (ms: number) =>
      analyze(CAPACITOR_TOTEM, STATIC_CHARGE, undefined, false, undefined, ms)
        .avoided;
    // summoned 2:57.627, round over 2:58.663 — before the window opened
    expect(endingAfter(1_036)).toEqual([]);
    // the round ended inside the window, before it could close: censored
    expect(endingAfter(w.toS * 1000 - 100)).toEqual([]);
    // the round outlived the window: still an avoidance line
    expect(endingAfter(w.toS * 1000 + 1_000)).toEqual(["Capacitor Totem"]);
  });

  it("fact7 D65 6ab51f91 0:10: a control with no target that landed on nobody is no avoidance by a player held by a hard control", () => {
    const CYCLONE = "33786";
    const held = { id: CYCLONE, from: -1_000, to: 4_000 };
    expect(
      analyze(FREEZING_TRAP, FREEZING_TRAP_AURA, undefined, false, held).avoided,
    ).toEqual([]);
    // the same trap on a player free again by the time it was placed
    expect(
      analyze(FREEZING_TRAP, FREEZING_TRAP_AURA, undefined, false, {
        ...held,
        to: -100,
      }).avoided,
    ).toEqual(["Freezing Trap"]);
  });

  it("74f541c0: Sigil of Misery triggers 2.093 s after the cast — landed; 3.5 s is past its window", () => {
    expect(analyze(SIGIL_OF_MISERY, SIGIL_OF_MISERY_AURA, 2_093)).toEqual({
      landed: ["Sigil of Misery"],
      avoided: [],
    });
    expect(
      analyze(SIGIL_OF_MISERY, SIGIL_OF_MISERY_AURA, 3_500).avoided,
    ).toEqual(["Sigil of Misery"]);
  });

  it("4f36fe3a / 1b7f19cc: Ring of Frost freezes a player who walks in 7.009 s and 9.395 s after the cast — landed; 11 s is past the ring's life", () => {
    for (const afterMs of [7_009, 9_395])
      expect(
        analyze(RING_OF_FROST, RING_OF_FROST_AURA, afterMs),
        `${afterMs}`,
      ).toEqual({ landed: ["Ring of Frost"], avoided: [] });
    expect(analyze(RING_OF_FROST, RING_OF_FROST_AURA, 11_000).avoided).toEqual([
      "Ring of Frost",
    ]);
  });

  it("a control with no landing delay is not given one: Polymorph 2 s after its cast is another cast's", () => {
    expect(analyze(POLYMORPH, POLYMORPH, 1_400, true).avoided).toEqual([]);
    expect(analyze(POLYMORPH, POLYMORPH, 2_000, true).avoided).toEqual([
      "Polymorph",
    ]);
  });
});

describe("fact2 — an untargeted area control that missed the player under an avoidance buff", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  it("0b72c44e 1:05: Psychic Scream (no destination) MISS on the player while Bladestorm is up → avoided", () => {
    const enemy = makeUnit("enemy-1", {
      name: "Enemy",
      spec: CombatUnitSpec.Priest_Discipline,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [
        makeSpellCastEvent("8122", CAST_AT, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Psychic Scream"),
      ],
    });
    const player = makeUnit("player-1", {
      name: "PlayerWarrior",
      spec: CombatUnitSpec.Warrior_Arms,
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, BLADESTORM, CAST_AT - 1_000, "player-1", "player-1", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, BLADESTORM, CAST_AT + 5_000, "player-1", "player-1", "BUFF"),
      ],
    });
    const miss = (missType: string) => ({
      spellId: "8122",
      spellName: "Psychic Scream",
      srcUnitId: "enemy-1",
      srcUnitName: "Enemy",
      destUnitId: "player-1",
      destUnitName: "PlayerWarrior",
      timestamp: CAST_AT + 169,
      missType,
      logLine: { timestamp: CAST_AT + 169, event: LogEvent.SPELL_MISSED },
    });
    (player as { missesIn?: unknown[] }).missesIn = [miss("IMMUNE")];
    const r = analyzePlayerCCAndTrinket(player, [enemy], combat as never);
    expect(r.ccAvoidedInstances.map((a) => a.spellName)).toEqual(["Psychic Scream"]);
    // control: no miss row on the player → it never reached them, nothing avoided
    (player as { missesIn?: unknown[] }).missesIn = [];
    expect(
      analyzePlayerCCAndTrinket(player, [enemy], combat as never).ccAvoidedInstances,
    ).toEqual([]);
  });
});

describe("F16 retest — a ground control's press and its summon's pulse are one avoidance", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  it("0d08dd90 0:18: Capacitor Totem 192058 pressed, the totem's 118905 pulse MISSes the player once → one line, stamped with the press", () => {
    const pulseAt = CAST_AT + 2_008;
    const enemy = makeUnit("enemy-1", {
      name: "Enemy",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
      ],
    });
    (enemy as { petSpellCastEvents?: unknown[] }).petSpellCastEvents = [
      makeSpellCastEvent(STATIC_CHARGE, pulseAt, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Static Charge"),
    ];
    const player = makeUnit("player-1", {
      name: "PlayerWarrior",
      spec: CombatUnitSpec.Warrior_Arms,
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, BLADESTORM, CAST_AT - 1_000, "player-1", "player-1", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, BLADESTORM, CAST_AT + 5_000, "player-1", "player-1", "BUFF"),
      ],
    });
    (player as { missesIn?: unknown[] }).missesIn = [
      {
        spellId: STATIC_CHARGE,
        spellName: "Static Charge",
        srcUnitId: "enemy-1",
        srcUnitName: "Enemy",
        destUnitId: "player-1",
        destUnitName: "PlayerWarrior",
        timestamp: pulseAt,
        missType: "MISS",
        logLine: { timestamp: pulseAt, event: LogEvent.SPELL_MISSED },
      },
    ];
    const r = analyzePlayerCCAndTrinket(player, [enemy], combat as never);
    expect(r.ccAvoidedInstances).toHaveLength(1);
    expect(r.ccAvoidedInstances[0].castAtSeconds).toBeCloseTo(60, 3);
    expect(r.ccAvoidedInstances[0].atSeconds).toBeCloseTo(62.008, 3);
    // control: a second press with its own pulse and miss is a second line
    const later = CAST_AT + 30_000;
    enemy.spellCastEvents.push(
      makeSpellCastEvent(CAPACITOR_TOTEM, later, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem") as never,
    );
    (enemy as { petSpellCastEvents: unknown[] }).petSpellCastEvents.push(
      makeSpellCastEvent(STATIC_CHARGE, later + 2_008, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Static Charge"),
    );
    player.auraEvents.push(
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, BLADESTORM, later - 1_000, "player-1", "player-1", "BUFF") as never,
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, BLADESTORM, later + 5_000, "player-1", "player-1", "BUFF") as never,
    );
    const misses = (player as unknown as { missesIn: Array<Record<string, unknown>> }).missesIn;
    misses.push({
      ...misses[0],
      timestamp: later + 2_008,
      logLine: { timestamp: later + 2_008, event: LogEvent.SPELL_MISSED },
    });
    expect(
      analyzePlayerCCAndTrinket(player, [enemy], combat as never).ccAvoidedInstances,
    ).toHaveLength(2);
  });
  it("GH #167 533229d9 r6 1:15: the totem's own 118905 row at the pulse is the press's go-off, not a second line", () => {
    const pulseAt = CAST_AT + 2_004;
    const enemy = makeUnit("enemy-1", {
      name: "Enemy",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
      ],
    });
    // the totem's row: its own GUID, not the owner's
    (enemy as { petSpellCastEvents?: unknown[] }).petSpellCastEvents = [
      makeSpellCastEvent(STATIC_CHARGE, pulseAt, "0000000000000000", "nil", "totem-1", "Capacitor Totem", 0, "Capacitor Totem"),
    ];
    const player = makeUnit("player-1", {
      name: "PlayerWarrior",
      spec: CombatUnitSpec.Warrior_Arms,
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, BLADESTORM, CAST_AT - 1_000, "player-1", "player-1", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, BLADESTORM, CAST_AT + 5_000, "player-1", "player-1", "BUFF"),
      ],
    });
    const r = analyzePlayerCCAndTrinket(player, [enemy], combat as never);
    expect(r.ccAvoidedInstances).toHaveLength(1);
    expect(r.ccAvoidedInstances[0].castAtSeconds).toBeCloseTo(60, 3);
    // control: a summon row with no press of its owner before it stands alone
    enemy.spellCastEvents.length = 0;
    expect(
      analyzePlayerCCAndTrinket(player, [enemy], combat as never).ccAvoidedInstances,
    ).toHaveLength(1);
  });
  it("codex 20-G167-01: two totems 2 s apart, each pulse's own MISS → two lines; a pulse that caught no one is timed by the totem's row", () => {
    const totemMiss = (ms: number) => ({
      spellId: STATIC_CHARGE,
      spellName: "Static Charge",
      srcUnitId: "totem-1",
      srcUnitName: "Capacitor Totem",
      destUnitId: "player-1",
      destUnitName: "PlayerWarrior",
      timestamp: ms,
      missType: "MISS",
      logLine: { timestamp: ms, event: LogEvent.SPELL_MISSED },
    });
    const enemy = makeUnit("enemy-1", {
      name: "Enemy",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT + 2_000, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
      ],
    });
    (enemy as { petSpellCastEvents?: unknown[] }).petSpellCastEvents = [
      makeSpellCastEvent(STATIC_CHARGE, CAST_AT + 2_004, "0000000000000000", "nil", "totem-1", "Capacitor Totem", 0, "Capacitor Totem"),
      makeSpellCastEvent(STATIC_CHARGE, CAST_AT + 4_004, "0000000000000000", "nil", "totem-2", "Capacitor Totem", 0, "Capacitor Totem"),
    ];
    const player = makeUnit("player-1", {
      name: "PlayerWarrior",
      spec: CombatUnitSpec.Warrior_Arms,
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, BLADESTORM, CAST_AT - 1_000, "player-1", "player-1", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, BLADESTORM, CAST_AT + 5_000, "player-1", "player-1", "BUFF"),
      ],
    });
    (player as { missesIn?: unknown[] }).missesIn = [
      totemMiss(CAST_AT + 2_004),
      { ...totemMiss(CAST_AT + 4_004), srcUnitId: "totem-2" },
    ];
    expect(
      analyzePlayerCCAndTrinket(player, [enemy], combat as never).ccAvoidedInstances.map((a) => [
        a.castAtSeconds,
        a.atSeconds,
      ]),
    ).toEqual([
      [60, 62.004],
      [62, 64.004],
    ]);
    // a pulse with no aura and no miss: the buff up only around the pulse
    // (61–66 s) is read at the totem's row, not at the press
    enemy.spellCastEvents.length = 1;
    (enemy as { petSpellCastEvents: unknown[] }).petSpellCastEvents.length = 1;
    (player as { missesIn?: unknown[] }).missesIn = [];
    player.auraEvents.length = 0;
    player.auraEvents.push(
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, BLADESTORM, CAST_AT + 1_000, "player-1", "player-1", "BUFF") as never,
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, BLADESTORM, CAST_AT + 6_000, "player-1", "player-1", "BUFF") as never,
    );
    const r = analyzePlayerCCAndTrinket(player, [enemy], combat as never).ccAvoidedInstances;
    expect(r).toHaveLength(1);
    expect(r[0].castAtSeconds).toBeCloseTo(60, 3);
    expect(r[0].atSeconds).toBeCloseTo(62.004, 3);
  });
  it("codex 20-G167-05 #1: a pulse's stun 1 ms after its totem's row is that press's, not the next press's", () => {
    const enemy = makeUnit("enemy-1", {
      name: "Enemy",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT + 1_500, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
      ],
    });
    (enemy as { petSpellCastEvents?: unknown[] }).petSpellCastEvents = [
      makeSpellCastEvent(STATIC_CHARGE, CAST_AT + 3_004, "0000000000000000", "nil", "totem-1", "Capacitor Totem", 0, "Capacitor Totem"),
      makeSpellCastEvent(STATIC_CHARGE, CAST_AT + 4_504, "0000000000000000", "nil", "totem-2", "Capacitor Totem", 0, "Capacitor Totem"),
    ];
    const mate = makeUnit("mate-1", {
      name: "Mate",
      spec: CombatUnitSpec.Priest_Discipline,
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, STATIC_CHARGE, CAST_AT + 3_005, "totem-1", "mate-1", "DEBUFF"),
      ],
    });
    const player = makeUnit("player-1", {
      name: "PlayerWarrior",
      spec: CombatUnitSpec.Warrior_Arms,
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, BLADESTORM, CAST_AT - 1_000, "player-1", "player-1", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, BLADESTORM, CAST_AT + 6_000, "player-1", "player-1", "BUFF"),
      ],
    });
    const totems = ["totem-1", "totem-2"].map((id) =>
      makeUnit(id, { name: "Capacitor Totem", reaction: CombatUnitReaction.Hostile, ownerId: "enemy-1" } as never),
    );
    const r = analyzePlayerCCAndTrinket(
      player,
      [enemy],
      {
        ...combat,
        units: { "enemy-1": enemy, "mate-1": mate, "player-1": player, "totem-1": totems[0], "totem-2": totems[1] },
      } as never,
      totems,
    ).ccAvoidedInstances;
    // the first pulse caught the teammate (no position: no reach, no line);
    // the second caught no one and is the one Bladestorm answered
    expect(r.map((a) => [a.castAtSeconds, a.atSeconds])).toEqual([[61.5, 64.504]]);
    // codex 20-G167-13: the same stun written with the owner as its source
    (mate.auraEvents[0] as { srcUnitId: string }).srcUnitId = "enemy-1";
    expect(
      analyzePlayerCCAndTrinket(
        player,
        [enemy],
        {
          ...combat,
          units: { "enemy-1": enemy, "mate-1": mate, "player-1": player, "totem-1": totems[0], "totem-2": totems[1] },
        } as never,
        totems,
      ).ccAvoidedInstances.map((a) => [a.castAtSeconds, a.atSeconds]),
    ).toEqual([[61.5, 64.504]]);
  });
  it("codex 20-G167-05 #2: a move after the totem's pulse row did not dodge it — the row is the go-off", () => {
    const ROLL = "109132";
    const enemy = makeUnit("enemy-1", {
      name: "Enemy",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
      ],
    });
    (enemy as { petSpellCastEvents?: unknown[] }).petSpellCastEvents = [
      makeSpellCastEvent(STATIC_CHARGE, CAST_AT + 2_004, "0000000000000000", "nil", "totem-1", "Capacitor Totem", 0, "Capacitor Totem"),
    ];
    const lines = (rollAt: number) => {
      const player = makeUnit("player-1", {
        name: "PlayerMonk",
        spec: CombatUnitSpec.Monk_Windwalker,
        reaction: CombatUnitReaction.Friendly,
        spellCastEvents: [
          makeSpellCastEvent(ROLL, CAST_AT + rollAt, "player-1", "PlayerMonk", "player-1", "PlayerMonk", 0, "Roll"),
        ],
      });
      return analyzePlayerCCAndTrinket(player, [enemy], combat as never).ccAvoidedInstances;
    };
    expect(lines(3_000)).toEqual([]);
    // control: a Roll before the pulse is still the dodge
    expect(lines(1_500)).toHaveLength(1);
  });
  it("codex 20-G167-10: two totems' pulses 50 ms apart are two pulses; an older totem's pulse before this press's window opens does not bound its dodge", () => {
    const ROLL = "109132";
    const totemRow = (ms: number, totem: string) =>
      makeSpellCastEvent(STATIC_CHARGE, ms, "0000000000000000", "nil", totem, "Capacitor Totem", 0, "Capacitor Totem");
    const enemy = makeUnit("enemy-1", {
      name: "Enemy",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT + 2_000, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
      ],
    });
    (enemy as { petSpellCastEvents?: unknown[] }).petSpellCastEvents = [
      totemRow(CAST_AT + 4_000, "totem-1"),
      totemRow(CAST_AT + 4_050, "totem-2"),
    ];
    const mate = makeUnit("mate-1", {
      name: "Mate",
      spec: CombatUnitSpec.Priest_Discipline,
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, STATIC_CHARGE, CAST_AT + 4_051, "totem-2", "mate-1", "DEBUFF"),
      ],
    });
    const player = makeUnit("player-1", {
      name: "PlayerWarrior",
      spec: CombatUnitSpec.Warrior_Arms,
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, BLADESTORM, CAST_AT - 1_000, "player-1", "player-1", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, BLADESTORM, CAST_AT + 6_000, "player-1", "player-1", "BUFF"),
      ],
    });
    const totems = ["totem-1", "totem-2"].map((id) =>
      makeUnit(id, { name: "Capacitor Totem", reaction: CombatUnitReaction.Hostile, ownerId: "enemy-1" } as never),
    );
    const r = analyzePlayerCCAndTrinket(
      player,
      [enemy],
      {
        ...combat,
        units: { "enemy-1": enemy, "mate-1": mate, "player-1": player, "totem-1": totems[0], "totem-2": totems[1] },
      } as never,
      totems,
    ).ccAvoidedInstances;
    // the first totem caught no one (Bladestorm's line); the second caught
    // the teammate (no position: no reach, no line)
    expect(r.map((a) => [a.castAtSeconds, a.atSeconds])).toEqual([[60, 64]]);

    // an older totem's folded pulse 0.5 s after a press, this press's own at
    // +2 s, a Roll between them: the Roll dodged this press's pulse
    const enemy2 = makeUnit("enemy-1", {
      name: "Enemy",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [
        makeSpellCastEvent(CAPACITOR_TOTEM, CAST_AT + 2_000, "0000000000000000", "nil", "enemy-1", "Enemy", 0, "Capacitor Totem"),
      ],
    });
    (enemy2 as { petSpellCastEvents?: unknown[] }).petSpellCastEvents = [
      totemRow(CAST_AT + 2_500, "totem-0"),
      totemRow(CAST_AT + 4_000, "totem-1"),
    ];
    const monk = makeUnit("player-1", {
      name: "PlayerMonk",
      spec: CombatUnitSpec.Monk_Windwalker,
      reaction: CombatUnitReaction.Friendly,
      spellCastEvents: [
        makeSpellCastEvent(ROLL, CAST_AT + 3_500, "player-1", "PlayerMonk", "player-1", "PlayerMonk", 0, "Roll"),
      ],
    });
    expect(
      analyzePlayerCCAndTrinket(monk, [enemy2], combat as never).ccAvoidedInstances.map((a) => [
        a.castAtSeconds,
        a.atSeconds,
      ]),
    ).toEqual([[62, 64]]);
  });
});
