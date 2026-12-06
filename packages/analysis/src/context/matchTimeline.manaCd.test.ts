import {
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent } from "../../test/ported/testHelpers";
import { ensureAnalysisData } from "../data/ensure";
import { combatUpToRoundOver } from "../utils/arenaLeave";
import { buildMatchTimeline, BuildMatchTimelineParams } from "./matchTimeline";
import {
  ROT_PRESSURE_HP_PCT,
  ROT_PRESSURE_MIN_DOTS,
  ROT_PRESSURE_MIN_PERIODIC_SHARE,
  ROT_PRESSURE_MIN_SECONDS,
} from "./matchTimelineSections";

/**
 * Innervate (29166) is a MANA cooldown, and until 2026-08-23 it sat in
 * `HEALING_AMPLIFIER_SPELL_IDS` next to Power Infusion and Ascendance. That
 * path scores an amplifier's casts by `overhealPct*1000 - maxBucketHps` and
 * surfaces the WORST one, so the prompt was telling the model that a low-HPS
 * Innervate window is the mistake worth looking at — when low HPS is exactly
 * when a healer drinks.
 *
 * Measured on 200 archive files: Innervate ticks mana back through
 * SPELL_PERIODIC_ENERGIZE (258 hits) and the target's mana rises in 55 of 58
 * windows (0 fell, median +9.5pp).
 */

const INNERVATE = "29166";
const MATCH_START_MS = 0;
const MATCH_END_MS = 120_000;

function advSample(
  id: string,
  timestamp: number,
  manaCur: number,
  manaMax: number,
) {
  return {
    advancedActorPowers: [
      { type: CombatUnitPowerType.Mana, current: manaCur, max: manaMax },
    ],
    advancedActorCurrentHp: 100,
    advancedActorMaxHp: 100,
    advancedActorPositionX: 0,
    advancedActorPositionY: 0,
    advanced: true as const,
    timestamp,
    advancedActorId: id,
    logLine: { event: "ADVANCED_SAMPLE" as const, timestamp },
  };
}

function mkOwner(overrides: Partial<ICombatUnit> = {}): ICombatUnit {
  return {
    id: "o",
    name: "Druid-Ravencrest",
    ownerId: "",
    isWellFormed: true,
    type: CombatUnitType.Player,
    class: CombatUnitClass.Druid,
    spec: CombatUnitSpec.Druid_Restoration,
    reaction: CombatUnitReaction.Friendly,
    damageIn: [],
    damageOut: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    absorbsOut: [],
    auraEvents: [],
    spellCastEvents: [],
    castStartEvents: [],
    petSpellCastEvents: [],
    actionIn: [],
    actionOut: [],
    deathRecords: [],
    advancedActions: [],
    ...overrides,
  };
}

function paramsWith(owner: ICombatUnit): BuildMatchTimelineParams {
  return {
    owner,
    ownerSpec: "Druid_Restoration",
    ownerCDs: [
      {
        spellId: INNERVATE,
        spellName: "Innervate",
        tag: "Utility",
        cooldownSeconds: 180,
        maxChargesDetected: 1,
        casts: [{ timeSeconds: 30 }],
        availableWindows: [],
        neverUsed: false,
      },
    ],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [],
    dispelSummary: {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      lateCleanseWindows: [],
      ccEfficiency: [],
      missedPurgeWindows: [],
    },
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends: [owner],
    enemies: [],
    matchStartMs: MATCH_START_MS,
    matchEndMs: MATCH_END_MS,
    isHealer: true,
    criticalWindowSeconds: new Set<number>(),
  };
}

/** Cut at an untraded teammate death; the aura's removal lies past the cut,
 * so the cut round reads the buff on its pressed length (T516, R163). */
function cutBuffParams(
  params: BuildMatchTimelineParams,
  auraEndMs: number,
  deathMs: number,
  castMs = 30_000,
): BuildMatchTimelineParams {
  const { spellId, spellName } = params.ownerCDs[0]!;
  const { id, name } = params.owner;
  const aura = (event: LogEvent, atMs: number) => ({
    ...makeAuraEvent(event, spellId, atMs, id, id, "BUFF"),
    srcUnitName: name,
    destUnitName: name,
  });
  const owner = {
    ...params.owner,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: [
      makeSpellCastEvent(spellId, castMs, id, name, id, name, 0, spellName),
    ],
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, castMs),
      aura(LogEvent.SPELL_AURA_REMOVED, auraEndMs),
    ],
  };
  const mate = {
    ...mkOwner({ id: "mate", name: "Mate" }),
    info: { talents: [], pvpTalents: [] },
    deathRecords: [{ timestamp: deathMs }],
  };
  const logged = {
    startTime: MATCH_START_MS,
    endTime: MATCH_END_MS,
    units: { o: owner, mate },
  };
  const cut = combatUpToRoundOver(
    logged as unknown as NonNullable<BuildMatchTimelineParams["combat"]>,
  );
  expect(cut.endTime).toBe(deathMs);
  const cutOwner = cut.units.o!;
  return {
    ...params,
    owner: cutOwner,
    ownerCDs: params.ownerCDs.map((cd) => ({
      ...cd,
      casts: [{ timeSeconds: castMs / 1000 }],
    })),
    friends: [cutOwner, cut.units.mate!],
    matchEndMs: cut.endTime,
    combat: cut,
  };
}

describe("Innervate is reported as resource, not throughput", () => {
  beforeAll(async () => {
    // durationSeconds comes from the dynamically loaded official table.
    await ensureAnalysisData();
  });

  it("emits [MANA] with the before → after swing across the 8s window", () => {
    const owner = mkOwner({
      advancedActions: [
        advSample("o", MATCH_START_MS + 30_000, 22_000, 100_000), // 22%
        advSample("o", MATCH_START_MS + 38_000, 41_000, 100_000), // 41%
      ],
    });
    const timeline = buildMatchTimeline(paramsWith(owner));
    expect(timeline).toContain("[MANA]");
    expect(timeline).toContain("22% -> 41% mana (+19pp over 8s)");
  });

  it("T516 R163:回合后才移除的激活不延长取样窗，按主动施放时长读法力", () => {
    const owner = mkOwner({
      advancedActions: [
        advSample("o", 30_000, 22_000, 100_000),
        advSample("o", 38_000, 41_000, 100_000),
        advSample("o", 39_000, 54_000, 100_000),
        advSample("o", 40_000, 100_000, 100_000),
      ],
    });
    const params = cutBuffParams(paramsWith(owner), 40_000, 39_000);
    // Innervate reaches the timeline through promotion in normal output.
    params.ownerCDs = [];
    const mana = buildMatchTimeline(params)
      .split("\n")
      .filter((line) => line.startsWith("      [MANA]"));
    expect(mana).toEqual([
      "      [MANA]       self: 22% -> 41% mana (+19pp over 8s)",
    ]);
  });

  it("never scores the cast on healing throughput", () => {
    const owner = mkOwner({
      advancedActions: [
        advSample("o", MATCH_START_MS + 30_000, 22_000, 100_000),
        advSample("o", MATCH_START_MS + 38_000, 41_000, 100_000),
      ],
    });
    const timeline = buildMatchTimeline(paramsWith(owner));
    const innervateBlock = timeline
      .split("\n")
      .filter((l) => /Innervate|\[MANA\]|\[HEALING\]/.test(l))
      .join("\n");
    expect(innervateBlock).not.toContain("[HEALING]");
    expect(innervateBlock).not.toContain("Overheal");
  });

  it("says so plainly when the window has no resource reading", () => {
    const timeline = buildMatchTimeline(paramsWith(mkOwner()));
    expect(timeline).toContain("[MANA]");
    expect(timeline).toContain("no resource reading");
  });
  it("PRODUCTION SHAPE: fires through the B38 promotion path, with an empty ledger", () => {
    // Innervate is normally absent from extractMajorCooldowns, so the real
    // prompt renders it from spellCastEvents via the CD>=30s promotion branch.
    // Wiring only the ledger loop passed the tests above and produced nothing
    // on any real match — this case is the one that reflects production.
    const owner = mkOwner({
      spellCastEvents: [
        {
          spellId: INNERVATE,
          spellName: "Innervate",
          timestamp: MATCH_START_MS + 30_000,
          srcUnitFlags: 0,
          destUnitFlags: 0,
          srcUnitId: "o",
          srcUnitName: "Druid-Ravencrest",
          destUnitId: "o",
          destUnitName: "Druid-Ravencrest",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: MATCH_START_MS + 30_000,
            parameters: [],
          },
        },
      ],
      advancedActions: [
        advSample("o", MATCH_START_MS + 30_000, 22_000, 100_000),
        advSample("o", MATCH_START_MS + 38_000, 41_000, 100_000),
      ],
    });
    const params = paramsWith(owner);
    params.ownerCDs = [];
    const timeline = buildMatchTimeline(params);
    expect(timeline).toContain("[YOU] [CD]");
    expect(timeline).toContain("Innervate");
    expect(timeline).toContain("22% -> 41% mana (+19pp over 8s)");
  });
});

// FT-T15 M5 (2026-10-10): [HEALING] and [ROT PRESSURE] had no definition
// anywhere in the prompt (893 and 1,155 lines on the 605 capture, 0 legends).
// Each legend prints only when a line of its family rendered.
describe("[HEALING] / [ROT PRESSURE] legends print only with their line family", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  const POWER_INFUSION = "10060";
  const heal = (atMs: number, amount: number, effectiveAmount: number) =>
    ({
      timestamp: atMs,
      amount,
      effectiveAmount,
      spellId: "2061",
      spellName: "Flash Heal",
      srcUnitId: "o",
      destUnitId: "o",
      logLine: { event: "SPELL_HEAL", timestamp: atMs, parameters: [] },
    }) as unknown as ICombatUnit["healOut"][number];

  function piParams(owner: ICombatUnit): BuildMatchTimelineParams {
    const params = paramsWith(owner);
    params.ownerCDs = [
      {
        spellId: POWER_INFUSION,
        spellName: "Power Infusion",
        tag: "Offensive",
        cooldownSeconds: 120,
        maxChargesDetected: 1,
        casts: [{ timeSeconds: 30 }],
        availableWindows: [],
        neverUsed: false,
      },
    ] as BuildMatchTimelineParams["ownerCDs"];
    return params;
  }

  it("neither family rendered → neither legend (and no stray tag for a scan to count)", () => {
    const timeline = buildMatchTimeline(paramsWith(mkOwner()));
    expect(timeline).not.toContain("[HEALING]");
    expect(timeline).not.toContain("[ROT PRESSURE]");
  });

  it("T516 R163:截短回合看不到光环移除时，治疗桶按主动施放时长结束", () => {
    const owner = mkOwner({
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      healOut: [
        heal(31_000, 45_000, 45_000),
        heal(45_500, 20_000, 20_000),
        heal(47_500, 1_000_000, 1_000_000),
      ],
    });
    const params = cutBuffParams(piParams(owner), 48_000, 47_000);
    const healing = buildMatchTimeline(params)
      .split("\n")
      .filter((line) => line.startsWith("      [HEALING]"));
    expect(healing).toEqual([
      "      [HEALING]    0–5s: 9.0k HPS | 5–10s: 0.0k HPS | 10–15s: 0.0k HPS | Overheal: 0%",
    ]);
  });

  it("T516 R163:起手的治疗块按截短回合里的窗口决定是否显示", () => {
    const owner = mkOwner({
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      healOut: [heal(6_000, 500, 500), heal(21_000, 6_000, 6_000)],
    });
    const params = cutBuffParams(piParams(owner), 23_000, 22_000, 5_000);
    const healing = buildMatchTimeline(params)
      .split("\n")
      .filter((line) => line.startsWith("      [HEALING]"));
    // The 21 s heal lies past the pressed-length window (5–20 s), so the
    // block has nothing worth printing.
    expect(healing).toEqual([]);
  });

  it("a Power Infusion press with healing logged → the block and its legend, once", () => {
    const owner = mkOwner({
      healOut: [
        heal(MATCH_START_MS + 31_000, 60_000, 45_000),
        heal(MATCH_START_MS + 37_000, 40_000, 30_000),
      ],
    });
    const lines = buildMatchTimeline(piParams(owner)).split("\n");
    const block = lines.filter((l) => l.startsWith("      [HEALING]"));
    expect(block).toEqual([
      "      [HEALING]    0–5s: 9.0k HPS | 5–10s: 6.0k HPS | 10–15s: 0.0k HPS | Overheal: 25%",
    ]);
    const legend = lines.filter((l) => l.startsWith("  [HEALING] "));
    expect(legend).toHaveLength(1);
    expect(legend[0]).toContain("YOUR OWN healing");
    const text = lines.join("\n");
    expect(text).toContain("in 5 s buckets");
    expect(text).toContain(
      "`Overheal` = the share of your healing in the whole span that was overheal",
    );
    expect(text).toContain("At most two presses of a spell get");
    expect(text).not.toContain("[ROT PRESSURE]");
  });

  // FT-T15 ④ (user ruling 2026-10-10): Power Infusion pressed on a teammate
  // lands on the priest too with the twin talent — one cast, two
  // SPELL_AURA_APPLIED (5677ba13 1:06: the priest's own 8 ms after the
  // teammate's, removed 15.0 s later). The [HEALING] block under that press
  // measures the priest's own healing; the press line now says the priest
  // had the buff — only when the priest's own aura is in the log.
  describe("Power Infusion on a teammate: `| also on you` only when the owner's own aura is logged", () => {
    const PRESS_MS = MATCH_START_MS + 30_000;
    const aura = (
      event: LogEvent,
      atMs: number,
      srcUnitId = "o",
    ): ICombatUnit["auraEvents"][number] =>
      ({
        timestamp: atMs,
        spellId: POWER_INFUSION,
        spellName: "Power Infusion",
        srcUnitId,
        srcUnitName: "Source",
        destUnitId: "o",
        destUnitName: "Druid-Ravencrest",
        auraType: "BUFF",
        logLine: {
          event,
          timestamp: atMs,
          parameters: Object.assign([], { 11: "BUFF" }),
        },
      }) as unknown as ICombatUnit["auraEvents"][number];
    const mate = mkOwner({ id: "m", name: "Lock-Illidan" });

    function timelineOf(
      ownerAuras: ICombatUnit["auraEvents"],
      pressedOn: "teammate" | "self" = "teammate",
    ): string[] {
      const targetName = pressedOn === "self" ? undefined : mate.name;
      const owner = mkOwner({
        auraEvents: ownerAuras,
        healOut: [heal(PRESS_MS + 1_000, 60_000, 45_000)],
      });
      const params = piParams(owner);
      params.ownerCDs[0]!.casts = [{ timeSeconds: 30, targetName }];
      params.friends = [owner, mate];
      params.playerIdMap = new Map([
        [owner.name, 1],
        [mate.name, 2],
      ]);
      return buildMatchTimeline(params).split("\n");
    }
    const pressOf = (lines: string[]) =>
      lines.find((l) => /^0:30\s+\[YOU\] \[CD\]\s+Power Infusion/.test(l))!;
    const legendOf = (lines: string[]) =>
      lines.filter((l) => l.startsWith("  `| also on you for Ns`"));

    it("the owner's own aura, applied 8 ms after the press and removed 15 s later → the clause, the legend, and the block unchanged", () => {
      const lines = timelineOf([
        aura(LogEvent.SPELL_AURA_APPLIED, PRESS_MS + 8),
        aura(LogEvent.SPELL_AURA_REMOVED, PRESS_MS + 15_008),
      ]);
      const press = pressOf(lines);
      expect(press).toContain("Power Infusion → 2(");
      expect(press).toContain(" | also on you for 15.0s");
      expect(legendOf(lines)).toHaveLength(1);
      expect(lines.filter((l) => l.startsWith("      [HEALING]"))).toEqual([
        "      [HEALING]    0–5s: 9.0k HPS | 5–10s: 0.0k HPS | 10–15s: 0.0k HPS | Overheal: 25%",
      ]);
    });

    it("no aura of it on the owner in the log → no clause and no legend (never assumed from the talent)", () => {
      const lines = timelineOf([]);
      expect(pressOf(lines)).toContain("Power Infusion → 2(");
      expect(pressOf(lines)).not.toContain("also on you");
      expect(legendOf(lines)).toHaveLength(0);
    });

    it("an aura on the owner from ANOTHER caster is not this press's", () => {
      const lines = timelineOf([
        aura(LogEvent.SPELL_AURA_APPLIED, PRESS_MS + 8, "other-priest"),
        aura(LogEvent.SPELL_AURA_REMOVED, PRESS_MS + 15_008, "other-priest"),
      ]);
      expect(pressOf(lines)).not.toContain("also on you");
    });

    it("applied but never removed in the log → `(end not logged)`, no invented duration", () => {
      const lines = timelineOf([
        aura(LogEvent.SPELL_AURA_APPLIED, PRESS_MS + 8),
      ]);
      expect(pressOf(lines)).toContain(" | also on you (end not logged)");
    });

    it("an aura that ended early says how long it was on the owner", () => {
      const lines = timelineOf([
        aura(LogEvent.SPELL_AURA_APPLIED, PRESS_MS + 8),
        aura(LogEvent.SPELL_AURA_REMOVED, PRESS_MS + 3_208),
      ]);
      expect(pressOf(lines)).toContain(" | also on you for 3.2s");
    });

    it("pressed on the owner themselves → no clause (the line names no teammate)", () => {
      const lines = timelineOf(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, PRESS_MS),
          aura(LogEvent.SPELL_AURA_REMOVED, PRESS_MS + 15_000),
        ],
        "self",
      );
      expect(pressOf(lines)).not.toContain("→");
      expect(pressOf(lines)).not.toContain("also on you");
      expect(legendOf(lines)).toHaveLength(0);
    });
  });

  const debuff = (
    spellId: string,
    destUnitId: string,
    event: string = LogEvent.SPELL_AURA_APPLIED,
    atMs = MATCH_START_MS,
  ) =>
    ({
      timestamp: atMs,
      spellId,
      spellName: spellId,
      srcUnitId: "src",
      srcUnitName: "Source",
      destUnitId,
      destUnitName: "Dest",
      logLine: {
        event,
        timestamp: atMs,
        parameters: Object.assign([], { 11: "DEBUFF" }),
      },
    }) as unknown as ICombatUnit["auraEvents"][number];
  const hpAt = (id: string, sec: number, hp: number) => ({
    ...advSample(id, MATCH_START_MS + sec * 1000, 50_000, 100_000),
    advancedActorCurrentHp: hp,
  });
  /** Three DoTs on from the first second, under 40 % HP from 0:10 to 0:14. */
  const rotting = (id: string): Partial<ICombatUnit> => ({
    // Agony / Corruption / Unstable Affliction
    // (refreshed at 0:08: a DoT with no later row ends at its official length)
    auraEvents: ["980", "146739", "1259790"].flatMap((spellId) => [
      debuff(spellId, id),
      debuff(spellId, id, LogEvent.SPELL_AURA_REFRESH, MATCH_START_MS + 8_000),
    ]),
    advancedActions: [
      hpAt(id, 8, 80),
      hpAt(id, 10, 30),
      hpAt(id, 11, 30),
      hpAt(id, 12, 30),
      hpAt(id, 13, 30),
      hpAt(id, 14, 30),
      hpAt(id, 20, 80),
    ],
    // the DoTs' ticks: the stretch's damage is all periodic (T07 — no damage
    // at all is no rot pressure)
    damageIn: [10, 11, 12, 13, 14].map((sec) => ({
      logLine: {
        event: LogEvent.SPELL_PERIODIC_DAMAGE,
        timestamp: MATCH_START_MS + sec * 1000,
        parameters: [],
      },
      timestamp: MATCH_START_MS + sec * 1000,
      amount: -10,
      effectiveAmount: -10,
      srcUnitId: "enemy-src",
      srcUnitName: "Enemy",
      destUnitId: id,
      destUnitName: id,
      spellId: "980",
      spellName: "Agony",
    })) as never[],
  });

  // FT-T15 ⑤a: `pid` knows the friendly roster only, so an enemy's line
  // printed its bare character name (`Jamosqueeze (Windwalker Monk)`, realm
  // cut off) — 660 of 1,155 lines on the 605 capture.
  it("an ENEMY's rot-pressure line carries its roster label, not the bare character name", () => {
    const owner = mkOwner();
    const enemy = mkOwner({
      id: "e5",
      name: "Jamosqueeze-Tichondrius-US",
      class: CombatUnitClass.Monk,
      spec: CombatUnitSpec.Monk_Windwalker,
      reaction: CombatUnitReaction.Hostile,
      ...rotting("e5"),
    });
    const params = paramsWith(owner);
    params.enemies = [enemy];
    params.playerIdMap = new Map([[owner.name, 1]]);
    params.enemyIdMap = new Map([[enemy.name, 5]]);
    const rot = buildMatchTimeline(params)
      .split("\n")
      .filter((l) => /^\d+:\d\d\s+\[ROT PRESSURE\]/.test(l));
    expect(rot).toEqual([
      "0:13  [ROT PRESSURE]   5(WMonk) (Windwalker Monk) at 30% HP with 3 active DoTs",
    ]);
  });

  // GH #173 item 19 (605 51-5 r5 2:47, 13-1 r1 2:06): a run whose REMOVED the
  // log lost is closed at its official length unless its ticks say it ran on
  // — and a tick a shield ate whole is a SPELL_PERIODIC_MISSED row.
  it("a DoT past its official length still ticking into shields is counted", () => {
    const base = rotting("o");
    const missed = (sec: number) => ({
      logLine: {
        event: LogEvent.SPELL_PERIODIC_MISSED,
        timestamp: MATCH_START_MS + sec * 1000,
        parameters: [],
      },
      timestamp: MATCH_START_MS + sec * 1000,
      srcUnitId: "src",
      srcUnitName: "Source",
      destUnitId: "o",
      destUnitName: "o",
      spellId: "431380",
      spellName: "Dawnlight",
      missType: "ABSORB",
      amount: 10,
    });
    const rotOf = (missesIn: unknown[]) =>
      buildMatchTimeline(
        paramsWith(
          mkOwner({
            ...base,
            // Dawnlight (8 s), applied at 0:02 and never seen to end
            auraEvents: [
              ...(base.auraEvents ?? []),
              debuff(
                "431380",
                "o",
                LogEvent.SPELL_AURA_APPLIED,
                MATCH_START_MS + 2_000,
              ),
            ],
            missesIn: missesIn as never[],
          }),
        ),
      )
        .split("\n")
        .filter((l) => /^\d+:\d\d\s+\[ROT PRESSURE\]/.test(l))
        .map((l) => /with (\d+) active DoTs/.exec(l)?.[1]);
    expect(rotOf([])).toEqual(["3"]);
    expect(rotOf([missed(11.5), missed(13.2)])).toEqual(["4"]);
  });

  it("a rot-pressure stretch → the line and its legend, with the predicate's own numbers", () => {
    const owner = mkOwner(rotting("o"));
    const lines = buildMatchTimeline(paramsWith(owner)).split("\n");
    expect(
      lines.filter((l) => /^\d+:\d\d\s+\[ROT PRESSURE\]/.test(l)),
    ).toHaveLength(1);
    const legend = lines.filter((l) => l.startsWith("  [ROT PRESSURE] = "));
    expect(legend).toHaveLength(1);
    const text = lines.join("\n");
    expect(text).toContain(
      `spent ${ROT_PRESSURE_MIN_SECONDS} whole seconds in a row under ${ROT_PRESSURE_HP_PCT}% HP with ${ROT_PRESSURE_MIN_DOTS} or more tracked`,
    );
    expect(text).toContain(
      `at least ${ROT_PRESSURE_MIN_PERIODIC_SHARE * 100}% of the damage they took`,
    );
  });
});
