/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  DEATH_WINDOW_S,
  DEATH_WINDOW_UNFOLD_CAP,
} from "../src/data/timelineLineFlags";
import {
  extractKillAttempts,
  formatKillAttemptsForContext,
} from "../src/utils/killAttempts";
import { makeUnit } from "./ported/testHelpers";

/**
 * GH #97 — the two timeline lines it added:
 *  - `[ENEMY DEF]`: an enemy defensive at the aura's start, with the official
 *    pct and the observed duration;
 *  - death-window unfold: a spam-folded spell's casts inside the
 *    DEATH_WINDOW_S before a friendly death print one line each with the
 *    target's HP at the press, capped at DEATH_WINDOW_UNFOLD_CAP.
 * Both were one position of a three-way switch (`TIMELINE_LINE_FLAGS`) until
 * GH #150 D3 removed the positions nothing rendered ("off", "stamp",
 * "summary").
 */

const START = 1_000_000;
const ms = (s: number) => START + s * 1000;
const RIPTIDE = "61295";
const BARKSKIN = "22812";
const DEATH_AT = 60;

function cast(atS: number, dest: string): any {
  return {
    spellId: RIPTIDE,
    spellName: "Riptide",
    destUnitId: dest,
    destUnitName: dest,
    timestamp: ms(atS),
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(atS),
      parameters: [],
    },
  };
}
function hpTick(unitId: string, atS: number, pct: number): any {
  return {
    advancedActorId: unitId,
    advancedActorMaxHp: 100_000,
    advancedActorCurrentHp: pct * 1000,
    logLine: {
      event: LogEvent.SPELL_DAMAGE,
      timestamp: ms(atS),
      parameters: [],
    },
  };
}
function aura(
  spellId: string,
  name: string,
  src: string,
  dest: string,
  atS: number,
  event: LogEvent,
): any {
  return {
    spellId,
    spellName: name,
    srcUnitId: src,
    srcUnitName: src,
    destUnitId: dest,
    destUnitName: dest,
    timestamp: ms(atS),
    logLine: { event, timestamp: ms(atS), parameters: [] },
    auraType: "BUFF",
  };
}

function render(
  over: {
    isHealer?: boolean;
    druidOwner?: ReturnType<typeof makeUnit>;
    ownerCDs?: any[];
    pressureWindows?: any[];
    pressureWindowsNotListed?: any[];
    /** advanced samples of the owner (mana readings for the F-C3 legend) */
    ownerAdvancedActions?: any[];
    ccTrinketSummaries?: any[];
    /** indices of the casts that go to an unnamed pet (non-ASCII name) */
    petCasts?: number[];
  } = {},
): string {
  // 14 Riptides ≥ SPAM_FOLD_THRESHOLD (12) so the fold engages; the last
  // three sit inside the death window (DEATH_AT − 10 … DEATH_AT).
  const castTimes = [2, 5, 8, 11, 14, 17, 20, 23, 26, 29, 32, 52, 55, 58];
  const owner = over.druidOwner ?? makeUnit("PlayerYou", {
    spec: CombatUnitSpec.Shaman_Restoration,
    spellCastEvents: castTimes.map((t, i) =>
      over.petCasts?.includes(i)
        ? { ...cast(t, "Pet-0-1-1-1-416-0104D28E67"), destUnitName: "塔洛特" }
        : cast(t, "Alice"),
    ),
    ...(over.ownerAdvancedActions
      ? { advancedActions: over.ownerAdvancedActions }
      : {}),
  });
  const alice = makeUnit("Alice", {
    spec: CombatUnitSpec.Hunter_BeastMastery,
    advancedActions: [
      // the reading just before each press (HP on a press line is the HP at
      // the press, ruling A21)
      hpTick("Alice", 51.9, 70),
      hpTick("Alice", 54.9, 40),
      hpTick("Alice", 57.9, 15),
    ],
  });
  const enemy = makeUnit("Enemy1", {
    spec: CombatUnitSpec.Druid_Restoration,
    reaction: CombatUnitReaction.Hostile,
    auraEvents: [
      aura(
        BARKSKIN,
        "Barkskin",
        "Enemy1",
        "Enemy1",
        30,
        LogEvent.SPELL_AURA_APPLIED,
      ),
      aura(
        BARKSKIN,
        "Barkskin",
        "Enemy1",
        "Enemy1",
        42,
        LogEvent.SPELL_AURA_REMOVED,
      ),
    ],
  });
  const empty = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  } as any;
  return buildMatchTimeline({
    owner,
    ownerSpec: over.druidOwner ? "Restoration Druid" : "Restoration Shaman",
    ownerCDs: over.ownerCDs ?? [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] } as any,
    ccTrinketSummaries: over.ccTrinketSummaries ?? [],
    dispelSummary: empty,
    enemyDispelSummary: empty,
    enemyCCSummaries: [],
    friendlyDeaths: [
      { spec: "Beast Mastery Hunter", name: "Alice", atSeconds: DEATH_AT },
    ],
    enemyDeaths: [],
    pressureWindows: over.pressureWindows ?? [],
    pressureWindowsNotListed: over.pressureWindowsNotListed,
    healingGaps: [],
    friends: [owner, alice],
    enemies: [enemy],
    allUnits: [owner, alice, enemy],
    matchStartMs: START,
    matchEndMs: ms(120),
    isHealer: over.isHealer ?? true,
    playerIdMap: new Map([
      ["PlayerYou", 1],
      ["Alice", 2],
    ]),
    enemyIdMap: new Map([["Enemy1", 4]]),
    outgoingCCChains: [],
    criticalWindowSeconds: new Set<number>(),
  });
}

describe("GH #97 timeline lines", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("[ENEMY DEF] renders with official pct + observed duration", () => {
    const on = render();
    expect(on).toContain(
      // 20 + the Restoration PvP aura's 10 (GH #163)
      "0:30  [ENEMY DEF]   4(RDruid) (Restoration Druid): Barkskin (30%, 12.0s)",
    );
    expect(on).toContain("[ENEMY DEF] = ");
    // ruling D6: the legend that calls Ts OBSERVED says what stands there
    // when the log has no end for the aura
    expect(on).toContain("OBSERVED duration in this round;");
    expect(on).toContain(
      "`end not logged` in place of Ts = the log never shows that aura end",
    );
  });

  it("death-window unfold: per-cast lines carry the target's HP at the press and stop at the cap", () => {
    const on = render();
    expect(on).toContain("0:52  [YOU] [CAST]   Riptide → 2(BMHunter) (70% HP)");
    expect(on).toContain("0:55  [YOU] [CAST]   Riptide → 2(BMHunter) (40% HP)");
    expect(on).toContain("0:58  [YOU] [CAST]   Riptide → 2(BMHunter) (15% HP)");
    // the fold still covers the pre-window spam — and counts the three
    // printed per cast, as the legend says (fact1215 R11: it said x11)
    expect(on).toContain("0:02  [YOU] [CAST]   Riptide (x14 over 56s) → 2");
    expect(on).not.toContain("0:29  [YOU] [CAST]   Riptide");
    expect(DEATH_WINDOW_UNFOLD_CAP).toBeGreaterThanOrEqual(3);
    expect(DEATH_WINDOW_S).toBe(10);
    expect(on).not.toContain("[YOU] [HEALS]");
  });

  it("F16 retest idx 22: an annotated cast of the folded spell prints alone and the fold still counts it", () => {
    const text = render({
      ccTrinketSummaries: [
        {
          playerName: "PlayerYou",
          ccInstances: [
            {
              atSeconds: 20.4,
              durationSeconds: 3,
              spellId: "853",
              spellName: "Hammer of Justice",
              sourceName: "Enemy1",
              sourceId: "Enemy1",
              sourceSpec: "Restoration Druid",
              damageTakenDuring: 0,
              trinketState: "available_unused",
              drInfo: null,
              distanceYards: null,
              losBlocked: null,
              applyMs: ms(20.4),
              removeMs: ms(23.4),
            },
          ],
          trinketUseTimes: [],
          missedTrinketWindows: [],
          rootInstances: [],
          disarmInstances: [],
          interruptInstances: [],
          ccAvoidedInstances: [],
        },
      ],
    });
    expect(text).toMatch(
      /0:20 {2}\[YOU\] \[CAST\] {3}Riptide → 2\(BMHunter\) \[cast succeeded before CC landed\]/,
    );
    // all 14 presses in the count, the annotated one among them
    expect(text).toContain("0:02  [YOU] [CAST]   Riptide (x14 over 56s) → 2");
  });

  it("fact3 D21: casts on a unit the label cannot name make the fold say `various`, not claim the named target", () => {
    const text = render({ petCasts: [1, 2, 3] });
    expect(text).toContain(
      "0:02  [YOU] [CAST]   Riptide (x14 over 56s) → various",
    );
    // control: all on Alice → the one named target
    expect(render()).toContain(
      "0:02  [YOU] [CAST]   Riptide (x14 over 56s) → 2",
    );
  });

  it("KILL ATTEMPTS names the popped defensive without a time stamp (its second is the [ENEMY DEF] line's)", () => {
    // minimal popped-defensive attempt: e1 stunned 10–15 s by f1, hit for 50k
    // at 12 s, Barkskin (20 %) applied by e1 at 12 s → attribution "defensive"
    const KIDNEY = "408";
    const stun = (event: LogEvent, atS: number): any => ({
      spellId: KIDNEY,
      spellName: "Kidney Shot",
      srcUnitId: "f1",
      srcUnitName: "f1",
      destUnitId: "e1",
      destUnitName: "e1",
      timestamp: ms(atS),
      logLine: { event, timestamp: ms(atS), parameters: [] },
      auraType: "DEBUFF",
    });
    const e1: any = {
      ...makeUnit("e1", {
        reaction: CombatUnitReaction.Hostile,
        spec: CombatUnitSpec.Druid_Restoration,
      }),
      type: 1,
      info: {},
      auraEvents: [
        stun(LogEvent.SPELL_AURA_APPLIED, 10),
        stun(LogEvent.SPELL_AURA_REMOVED, 15),
        aura(
          BARKSKIN,
          "Barkskin",
          "e1",
          "e1",
          12.4,
          LogEvent.SPELL_AURA_APPLIED,
        ),
        aura(
          BARKSKIN,
          "Barkskin",
          "e1",
          "e1",
          24.4,
          LogEvent.SPELL_AURA_REMOVED,
        ),
      ],
    };
    const f1: any = {
      ...makeUnit("f1"),
      type: 1,
      info: {},
      damageOut: [
        {
          destUnitId: "e1",
          effectiveAmount: 50_000,
          logLine: {
            event: LogEvent.SPELL_DAMAGE,
            timestamp: ms(12),
            parameters: [],
          },
        },
      ],
    };
    const combat: any = {
      startTime: START,
      endTime: ms(300),
      units: { f1, e1 },
      startInfo: { zoneId: "1672" },
    };
    const attempts = () => extractKillAttempts([f1], [e1], combat);
    const attempt = attempts()[0];
    expect(attempt.attribution?.defensivePopped).toEqual(["Barkskin"]);
    expect(attempt.attribution?.defensivePoppedAtS).toEqual([12.4]);
    const text = formatKillAttemptsForContext([attempt]).join("\n");
    expect(text).toContain("popped Barkskin");
    expect(text).not.toContain("Barkskin@");
  });
});

// Triage 2026-09-29 res-readiness F-C16 / F-C17 (agy review: pin the legend
// conditions).
describe("legends follow the lines they explain (F-C16 / F-C17)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const PER_CAST_LEGEND = "[YOU] [CAST] lines inside the";
  const SPIKE_LEGEND = "`next spike in Ns on X` on a [YOU] [CD] line";
  const astralShift = {
    spellId: "108271",
    spellName: "Astral Shift",
    tag: "Defensive",
    cooldownSeconds: 90,
    maxChargesDetected: 1,
    casts: [{ timeSeconds: 20 }],
    availableWindows: [],
    neverUsed: false,
  };

  it("F-C17: the per-cast legend is printed for a healer owner only", () => {
    expect(render({ isHealer: true })).toContain(PER_CAST_LEGEND);
    expect(render({ isHealer: false })).not.toContain(PER_CAST_LEGEND);
  });

  it("fact7 D50: the next spike is the nearest window of the walk, listed or not", () => {
    const spike = (fromSeconds: number, totalDamage: number) => ({
      fromSeconds,
      toSeconds: fromSeconds + 10,
      totalDamage,
      targetName: "Alice",
      targetSpec: "Beast Mastery Hunter",
    });
    const text = render({
      ownerCDs: [astralShift],
      pressureWindows: [spike(44, 2_000_000)],
      pressureWindowsNotListed: [spike(23, 400_000)],
    });
    expect(text).toMatch(
      /0:20 {2}\[YOU\] \[CD\] .*Astral Shift.*, next spike in 3s on 2/,
    );
  });

  it("F-C16: the hindsight legend appears exactly when a [YOU] [CD] line carries `next spike in`", () => {
    const withSpike = render({
      ownerCDs: [astralShift],
      pressureWindows: [
        {
          fromSeconds: 27,
          toSeconds: 37,
          totalDamage: 500_000,
          targetName: "Alice",
          targetSpec: "Beast Mastery Hunter",
        },
      ],
    });
    expect(withSpike).toMatch(
      /0:20 {2}\[YOU\] \[CD\] .*Astral Shift.*, next spike in 7s on 2/,
    );
    expect(withSpike).toContain(SPIKE_LEGEND);
    const noSpike = render({ ownerCDs: [astralShift] });
    expect(noSpike).toMatch(/0:20 {2}\[YOU\] \[CD\] .*Astral Shift/);
    expect(noSpike).not.toContain("next spike in");
    expect(noSpike).not.toContain(SPIKE_LEGEND);
  });

  it("a spike whose first hit lands under half a second after the press reads `in <1s`, not `in 0s`", () => {
    const SUB_SECOND_LEGEND =
      "`in <1s` = its first hit landed within half a second of the press.";
    const spikeAt = (fromSeconds: number) =>
      render({
        ownerCDs: [astralShift],
        pressureWindows: [
          {
            fromSeconds,
            toSeconds: fromSeconds + 10,
            totalDamage: 500_000,
            targetName: "Alice",
            targetSpec: "Beast Mastery Hunter",
          },
        ],
      });
    // 0.3 s after the press, and on the press's own millisecond
    for (const from of [20.3, 20]) {
      const text = spikeAt(from);
      expect(text).toMatch(
        /0:20 {2}\[YOU\] \[CD\] .*Astral Shift.*, next spike in <1s on 2/,
      );
      expect(text).not.toMatch(/next spike in 0s/);
      expect(text).toContain(SPIKE_LEGEND);
      expect(text).toContain(SUB_SECOND_LEGEND);
    }
    // half a second and more: the rounded whole second, as before — and the
    // `<1s` clause of the legend is printed only where a line carries it
    for (const [from, shown] of [
      [20.5, "1s"],
      [21.4, "1s"],
      [27, "7s"],
    ] as const) {
      const text = spikeAt(from);
      expect(text).toMatch(
        new RegExp(String.raw`Astral Shift.*, next spike in ${shown} on 2`),
      );
      expect(text).toContain(SPIKE_LEGEND);
      expect(text).not.toContain(SUB_SECOND_LEGEND);
    }
  });

  it("explains a definite mana shortfall without quoting an unknown balance", () => {
    // The success row proves a shortfall even if Rejuvenation cost nothing.
    const logLine = {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(DEATH_AT),
      lineIndex: 1,
      parameters: [],
    };
    const druidOwner = makeUnit("PlayerYou", {
      spec: CombatUnitSpec.Druid_Restoration,
      spellCastEvents: [
        {
          ...cast(DEATH_AT, "Alice"),
          srcUnitId: "PlayerYou",
          spellId: "774",
          spellName: "Rejuvenation",
          powerCosts: [{ type: 0, cost: 4725 }],
          logLine,
        },
      ],
      advancedActions: [
        {
          ...hpTick("PlayerYou", DEATH_AT, 100),
          advancedActorPowers: [{ type: 0, current: 5000, max: 262_500 }],
          logLine,
        },
      ],
    });
    const text = render({
      druidOwner,
      ownerCDs: [
        { ...astralShift, spellId: "740", spellName: "Tranquility", casts: [], neverUsed: true },
      ],
    });
    expect(text).toContain("Tranquility(no mana)");
    expect(text).toContain("`X(no mana)` = X is off cooldown");
    expect(text).not.toContain("`X(no mana a/b)`");
  });

  it("F-C3: the `(no mana a/b)` legend appears exactly when a [RES] row carries the tag", () => {
    const NO_MANA_LEGEND = "`X(no mana a/b)` = X is off cooldown";
    // Restoral 388615 costs 4.374 % of base mana (10,935 of 250,000; T17 — not of the 262,500 max)
    const restoral = {
      spellId: "388615",
      spellName: "Restoral",
      tag: "Defensive",
      cooldownSeconds: 180,
      maxChargesDetected: 1,
      casts: [],
      availableWindows: [],
      neverUsed: true,
    };
    const mana = (current: number) =>
      Array.from({ length: 60 }, (_, s) => ({
        advancedActorId: "PlayerYou",
        timestamp: ms(s),
        logLine: { timestamp: ms(s) },
        advancedActorCurrentHp: 100,
        advancedActorMaxHp: 100,
        advancedActorPowers: [{ type: 0, current, max: 262_500 }],
      }));
    const low = render({
      ownerCDs: [astralShift, restoral],
      ownerAdvancedActions: mana(6_055),
    });
    expect(low).toContain("Restoral(no mana 6.1k/10.9k)");
    expect(low).toContain(NO_MANA_LEGEND);
    const full = render({
      ownerCDs: [astralShift, restoral],
      ownerAdvancedActions: mana(200_000),
    });
    expect(full).toContain("Restoral");
    expect(full).not.toContain("(no mana");
    expect(full).not.toContain(NO_MANA_LEGEND);
  });
});
