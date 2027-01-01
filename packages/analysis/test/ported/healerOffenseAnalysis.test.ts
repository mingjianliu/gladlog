/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { ensureAnalysisData } from "../../src/data/ensure";
import { buildCannotCastIntervals } from "../../src/utils/cannotCastIntervals";
import { specToString } from "../../src/utils/cooldowns";
import { IEnemyCDTimeline } from "../../src/utils/enemyCDs";
import {
  buildHealerOffenseSummary,
  computeSlackSegments,
  formatHealerOffenseForContext,
  isCCReadyAt,
  KILL_WINDOW_CAST_BAR_BEGUN_LEGEND,
} from "../../src/utils/healerOffenseAnalysis";
import { medallionHiddenPressLeadMs } from "../../src/utils/pvpTrinketUses";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./testHelpers";

const T0 = 1_000_000; // match start ms

/** advancedActions giving a unit full HP for the whole match (samples every 5s for 120s). */
function fullHpActions(): unknown[] {
  const actions: unknown[] = [];
  for (let s = 0; s <= 120; s += 5)
    actions.push(makeAdvancedAction(T0 + s * 1000, 0, 0, 500_000, 500_000));
  return actions;
}

function makeFriend(
  id: string,
  overrides: Parameters<typeof makeUnit>[1] = {},
): ICombatUnit {
  return makeUnit(id, {
    reaction: CombatUnitReaction.Friendly,

    advancedActions: fullHpActions() as any[],
    ...overrides,
  });
}

function emptyEnemyTimeline(): IEnemyCDTimeline {
  return { players: [], alignedBurstWindows: [] };
}

const combat = { startTime: T0, endTime: T0 + 120_000 };

describe("computeSlackSegments", () => {
  it("returns one full-match slack segment when team is topped and nothing is active", () => {
    const owner = makeFriend("owner");
    const { advancedLoggingAvailable, segments } = computeSlackSegments(
      combat,
      owner,
      [owner],
      [makeUnit("enemy-1", { reaction: CombatUnitReaction.Hostile })],
      emptyEnemyTimeline(),
      [],
      [],
    );
    expect(advancedLoggingAvailable).toBe(true);
    expect(segments.length).toBe(1);
    expect(segments[0].fromSeconds).toBe(0);
    expect(segments[0].durationSeconds).toBeGreaterThanOrEqual(115);
    expect(segments[0].idle).toBe(true);
  });

  it("A3 (user 2026-10-24): the sweep ends at a Solo Shuffle round's deciding death, not the log's end", () => {
    const owner = makeFriend("owner", {
      info: {} as any,
      deathRecords: [{ timestamp: T0 + 100_000 } as any],
    });
    const { segments } = computeSlackSegments(
      { ...combat, startInfo: { bracket: "Rated Solo Shuffle" } },
      owner,
      [owner],
      [makeUnit("enemy-1", { reaction: CombatUnitReaction.Hostile })],
      emptyEnemyTimeline(),
      [],
      [],
    );
    const last = segments[segments.length - 1]!;
    expect(last.fromSeconds + last.durationSeconds).toBeLessThanOrEqual(100);
  });

  it("disables entirely when a friendly unit has no advancedActions", () => {
    const owner = makeFriend("owner");
    const mate = makeUnit("mate", { reaction: CombatUnitReaction.Friendly }); // no advancedActions
    const { advancedLoggingAvailable, segments } = computeSlackSegments(
      combat,
      owner,
      [owner, mate],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );
    expect(advancedLoggingAvailable).toBe(false);
    expect(segments).toEqual([]);
  });

  it("excludes seconds where a friendly is below 85% HP", () => {
    const owner = makeFriend("owner");
    // teammate drops to 60% HP from t=20s to t=40s (1s sample grid so the
    // nearest-sample HP reads have exact boundaries under the shared ±3s radius)
    const mateActions: unknown[] = [];
    for (let s = 0; s <= 120; s += 1) {
      const hp = s >= 20 && s < 40 ? 300_000 : 500_000;
      mateActions.push(makeAdvancedAction(T0 + s * 1000, 0, 0, 500_000, hp));
    }

    const mate = makeUnit("mate", {
      reaction: CombatUnitReaction.Friendly,
      advancedActions: mateActions as any[],
    });
    const { segments } = computeSlackSegments(
      combat,
      owner,
      [owner, mate],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );
    // no segment may overlap [20, 40)
    for (const seg of segments) {
      expect(seg.toSeconds <= 20 || seg.fromSeconds >= 40).toBe(true);
    }
    expect(segments.length).toBeGreaterThanOrEqual(2);
  });

  it("excludes seconds where an enemy offensive CD buff is active", () => {
    const owner = makeFriend("owner");
    const timeline: IEnemyCDTimeline = {
      alignedBurstWindows: [],
      players: [
        {
          playerName: "Enemy",
          specName: "Arms",
          offensiveCDs: [
            {
              spellId: "107574",
              spellName: "Avatar",
              castTimeSeconds: 30,
              cooldownSeconds: 90,
              availableAgainAtSeconds: 120,
              buffEndSeconds: 50,
              dangerWeight: 0,
            },
          ],
        },
      ],
    };
    const { segments } = computeSlackSegments(
      combat,
      owner,
      [owner],
      [],
      timeline,
      [],
      [],
    );
    for (const seg of segments) {
      expect(seg.toSeconds <= 30 || seg.fromSeconds >= 50).toBe(true);
    }
  });

  it("excludes seconds where the owner is CC-d and 3s after a speed-boost cast", () => {
    const owner = makeFriend("owner", {
      // Sprint-like: spells.json '2983' is type buffs_speed_boost
      spellCastEvents: [
        makeSpellCastEvent(
          "2983",
          T0 + 60_000,
          "owner",
          "Owner",
          "owner",
          "Owner",
        ),
      ],
    });
    const { segments } = computeSlackSegments(
      combat,
      owner,
      [owner],
      [],
      emptyEnemyTimeline(),
      [{ from: T0 + 10_000, to: T0 + 16_000 }], // owner could not cast 10–16s
      [],
    );
    for (const seg of segments) {
      expect(seg.toSeconds <= 10 || seg.fromSeconds >= 16).toBe(true); // CC exclusion
      expect(seg.toSeconds <= 60 || seg.fromSeconds >= 63).toBe(true); // mobility exclusion
    }
  });

  it("T100 (fact13 D13): a silence and a kick lockout are not slack, though neither is a CC instance", () => {
    // Garrote - Silence 30.0–33.0, then Pummel at 70.0 (its lockout)
    const owner = makeFriend("owner", {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "1330",
          T0 + 30_000,
          "enemy-1",
          "owner",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "1330",
          T0 + 33_000,
          "enemy-1",
          "owner",
        ),
      ] as never,
      actionIn: [
        makeInterruptEvent(
          "6552",
          "Pummel",
          "77472",
          "Healing Wave",
          T0 + 70_000,
          "enemy-1",
        ),
      ] as never,
    });
    const enemy = makeUnit("enemy-1", { reaction: CombatUnitReaction.Hostile });
    const summary = buildHealerOffenseSummary(
      { ...combat, units: { owner, "enemy-1": enemy } },
      owner,
      [owner],
      [enemy],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );
    const slackAt = (t: number) =>
      summary.slackSegments.some((g) => g.fromSeconds <= t && t < g.toSeconds);
    for (const t of [30, 31, 32, 70, 71]) expect(slackAt(t)).toBe(false);
    expect(slackAt(29)).toBe(true);
    expect(slackAt(33)).toBe(true);
    expect(slackAt(90)).toBe(true);
  });

  it("drops segments shorter than 4s and fills owner activity counters", () => {
    // slack only in [50, 53) (3s) via HP dips elsewhere → no segment survives
    const mateActions: unknown[] = [];
    for (let s = 0; s <= 120; s += 1) {
      const hp = s >= 50 && s < 53 ? 500_000 : 300_000;
      mateActions.push(makeAdvancedAction(T0 + s * 1000, 0, 0, 500_000, hp));
    }
    const owner = makeFriend("owner");

    const mate = makeUnit("mate", {
      reaction: CombatUnitReaction.Friendly,
      advancedActions: mateActions as any[],
    });
    const { segments } = computeSlackSegments(
      combat,
      owner,
      [owner, mate],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );
    expect(segments).toEqual([]);
  });

  it("counts owner damage, CC casts, purges and kicks inside a segment (idle=false)", () => {
    const enemy = makeUnit("enemy-1", { reaction: CombatUnitReaction.Hostile });
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "118",
          T0 + 20_000,
          "enemy-1",
          "Enemy",
          "owner",
          "Owner",
        ), // Polymorph: type cc
        makeSpellCastEvent(
          "57994",
          T0 + 30_000,
          "enemy-1",
          "Enemy",
          "owner",
          "Owner",
        ), // Wind Shear: type interrupts
      ],
    });
    // makeUnit hardcodes damageOut: [] — assign after construction
    (owner as unknown as { damageOut: unknown[] }).damageOut = [
      {
        logLine: {
          event: LogEvent.SPELL_DAMAGE,
          timestamp: T0 + 25_000,
          parameters: [],
        },
        timestamp: T0 + 25_000,
        effectiveAmount: 50_000,
        amount: 50_000,
        srcUnitId: "owner",
        destUnitId: "enemy-1",
      },
    ];
    const { segments } = computeSlackSegments(
      combat,
      owner,
      [owner],
      [enemy],
      emptyEnemyTimeline(),
      [],
      [40], // one purge at t=40s
    );
    expect(segments.length).toBe(1);
    expect(segments[0].ownerDamage).toBe(50_000);
    expect(segments[0].ownerCCCasts).toBe(1);
    expect(segments[0].ownerKickCasts).toBe(1);
    expect(segments[0].ownerPurgeCasts).toBe(1);
    expect(segments[0].idle).toBe(false);
  });
});

// Task 2: Kill-window contribution analysis
import {
  computeWindowContributions,
  VULNERABLE_OWNER_DAMAGE_RE_SRC,
} from "../../src/utils/healerOffenseAnalysis";
import {
  computeBurstSubWindows,
  IOffensiveWindow,
} from "../../src/utils/offensiveWindows";

function makeWindow(
  fromSeconds: number,
  toSeconds: number,
  bursts?: IOffensiveWindow["bursts"],
): IOffensiveWindow {
  return {
    targetUnitId: "enemy-1",
    targetName: "Edk",
    targetSpec: "Frost Death Knight",
    fromSeconds,
    toSeconds,
    durationSeconds: toSeconds - fromSeconds,
    friendlyDamageInWindow: 0,
    friendlyAbsorbedInWindow: 0,
    friendlyOffensives: [],
    // Default: one burst spanning the whole window, so existing expectations
    // (contribution span == window span, [KILL WINDOW] label) keep holding.
    bursts: bursts ?? [{ fromSeconds, toSeconds, damage: 50_000, absorbed: 0 }],
  };
}

describe("computeWindowContributions", () => {
  const enemyHealer = makeUnit("enemy-h", {
    // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
    advancedActions: fullHpActions() as any[],
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    name: "Rsham",
  });
  const enemyDk = makeUnit("enemy-1", {
    reaction: CombatUnitReaction.Hostile,
    name: "Edk",
  });

  it("reports ready CC with enemy healer DR, no cast, free time and team HP", () => {
    // owner cast Psychic Scream (8122, type cc, 40s CD per spellEffectData) at t=100s → it was ready at t=40s
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    const result = computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(40, 50)],
      [], // owner never CC'd
      [], // enemy healer has no incoming CC history → DR Full,
      stubFactsComputer,
    );
    expect(result.length).toBe(1);
    expect(result[0].enemyHealerName).toBe("Rsham");
    expect(result[0].enemyHealerSpec).toBe(
      specToString(CombatUnitSpec.Shaman_Restoration),
    );
    expect(result[0].enemyHealerSpec).not.toBe(
      String(CombatUnitSpec.Shaman_Restoration),
    );
    expect(result[0].ownerCCReady).toEqual([
      { spellName: "Psychic Scream", enemyHealerDR: "Full" },
    ]);
    expect(result[0].ownerCastCCInWindow).toBe(false);
    expect(result[0].ownerFreeSeconds).toBe(10);
    expect(result[0].teamMinHpPct).toBe(100);
  });

  it("F16 retest idx 26 (179b83ac 2:53): a control aura the owner's press applied is CC cast in the window", () => {
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent("357210", T0 + 42_000, "", "", "owner", "Owner"),
      ],
    });
    const stunned = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      name: "Edk",
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "372245",
          T0 + 42_790,
          "owner",
          "enemy-1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "372245",
          T0 + 45_790,
          "owner",
          "enemy-1",
        ),
      ],
    });
    const run = (from: number, to: number) =>
      computeWindowContributions(
        combat,
        owner,
        [owner],
        [stunned, enemyHealer],
        [makeWindow(from, to)],
        [],
        [],
        stubFactsComputer,
      )[0]!.ownerCastCCInWindow;
    expect(run(40, 50)).toBe(true);
    // control: the stun before the window is not in it
    expect(run(44, 50)).toBe(false);
  });

  it("fact3 D14/D16 (270ef58d): a kit control cast under another id (Hex 210873 vs kit 51514) is one entry, on cooldown after the press", () => {
    const shaman = makeFriend("owner", {
      spec: CombatUnitSpec.Shaman_Restoration,
      class: CombatUnitClass.Shaman,
      // Hex 51514 taken (class node 103623) — the kit's control
      info: {
        talents: [{ id1: 103623, id2: 127903, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: [
        makeSpellCastEvent(
          "210873",
          T0 + 77_360,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
          0,
          "Hex",
        ),
      ],
    } as never);
    const w = computeWindowContributions(
      {
        ...combat,
        units: { owner: shaman, "enemy-1": enemyDk, "enemy-h": enemyHealer },
      } as never,
      shaman,
      [shaman],
      [enemyDk, enemyHealer],
      [makeWindow(85, 105), makeWindow(115, 125)],
      [],
      [],
      stubFactsComputer,
    );
    const hexIn = (i: number) =>
      w[i]!.ownerCCReady.filter((c) => c.spellName === "Hex").length;
    // back at 107.4 (30 s): not ready at 85, ready once at 115
    expect(hexIn(0)).toBe(0);
    expect(hexIn(1)).toBe(1);
  });

  it("F16 retest (e49b7c3b 3:39): a dead owner is not free and holds no ready CC", () => {
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
      deathRecords: [{ timestamp: T0 + 44_000 } as never],
    });
    const run = (from: number, to: number) =>
      computeWindowContributions(
        combat,
        owner,
        [owner],
        [enemyDk, enemyHealer],
        [makeWindow(from, to)],
        [],
        [],
        stubFactsComputer,
      )[0];
    // dead from 44 s: the window 40–50 is free 40–43 only
    const across = run(40, 50);
    expect(across.ownerFreeSeconds).toBe(4);
    expect(across.ownerCCReady).toEqual([
      { spellName: "Psychic Scream", enemyHealerDR: "Full" },
    ]);
    // a window opening after the death: nothing ready, nothing free
    const after = run(46, 53);
    expect(after.ownerFreeSeconds).toBe(0);
    expect(after.ownerCCReady).toEqual([]);
  });

  it("flags CC as NOT ready when inside its cooldown, and detects an in-window cast", () => {
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 35_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ), // cast at 35s → on CD at 40s
      ],
    });
    const result = computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(40, 50)],
      [],
      [],
      stubFactsComputer,
    );
    expect(result[0].ownerCCReady).toEqual([]); // 8122 on CD (35+40 > 40)
    expect(result[0].ownerCastCCInWindow).toBe(false);

    const result2 = computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(30, 40)],
      [],
      [],
      stubFactsComputer,
    );
    expect(result2[0].ownerCastCCInWindow).toBe(true); // cast at 35s ∈ [30, 40)
  });

  it("subtracts owner CC time from ownerFreeSeconds and reports decayed DR", () => {
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    const result = computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(40, 50)],
      [{ from: T0 + 42_000, to: T0 + 46_000 }], // owner could not cast 42–46
      // enemy healer feared at t=38 for 6s → same 'Disorient'-category DR window is still hot at 40
      [
        {
          atSeconds: 38,
          durationSeconds: 6,
          drInfo: { category: "Disorient", level: "Full", sequenceIndex: 0 },
        },
      ],
      stubFactsComputer,
    );
    expect(result[0].ownerFreeSeconds).toBe(6);
    expect(result[0].ownerCCReady[0].enemyHealerDR).toBe("50%");
  });

  it("does not double-count ownerFreeSeconds when owner CC instances overlap", () => {
    const owner = makeFriend("owner");
    const result = computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(40, 50)],
      [
        { from: T0 + 42_000, to: T0 + 46_000 }, // 42–46
        { from: T0 + 43_000, to: T0 + 46_000 }, // 43–46, overlaps the above
      ],
      [],
      stubFactsComputer,
    );
    // Union of blocked seconds is still {42,43,44,45} = 4s, so ownerFreeSeconds is 6, not 10-(4+3)=3.
    expect(result[0].ownerFreeSeconds).toBe(6);
  });

  it("a never-removed lock (to = Infinity) blocks every second after it starts", () => {
    const owner = makeFriend("owner");
    const result = computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(40, 50)],
      [{ from: T0 + 47_500, to: Infinity }],
      [],
      stubFactsComputer,
    );
    // seconds 48 and 49 start inside the lock; 47 starts before it
    expect(result[0].ownerFreeSeconds).toBe(8);
  });
});

// Task 3: Window-creation opportunity facts
import {
  computeWindowCreationFacts,
  ISlackSegment,
} from "../../src/utils/healerOffenseAnalysis";

function slackSeg(fromSeconds: number, toSeconds: number): ISlackSegment {
  return {
    fromSeconds,
    toSeconds,
    durationSeconds: toSeconds - fromSeconds,
    ownerDamage: 0,
    ownerCCCasts: 0,
    ownerPurgeCasts: 0,
    ownerKickCasts: 0,
    idle: true,
    teamMinHpPct: 90,
  };
}

// T12 ⑤ (user ruling 2026-10-10): a window is on one enemy; the owner's
// damage beside it was his damage on every enemy, absorbs included.
describe("healer view: `your damage on it` is measured on the window's target (T12 ⑤)", () => {
  const enemyHealer = makeUnit("enemy-h", {
    // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
    advancedActions: fullHpActions() as any[],
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    name: "Rsham",
  });
  const enemyDk = makeUnit("enemy-1", {
    reaction: CombatUnitReaction.Hostile,
    name: "Edk",
  });
  const hit = (
    atS: number,
    amount: number,
    dest: string,
    absorbed = false,
  ) => ({
    logLine: {
      event: absorbed ? LogEvent.SPELL_ABSORBED : LogEvent.SPELL_DAMAGE,
      timestamp: T0 + atS * 1000,
      parameters: [],
    },
    timestamp: T0 + atS * 1000,
    // log convention: a damage row is negative, an absorbed row positive
    effectiveAmount: absorbed ? amount : -amount,
    amount,
    srcUnitId: "owner",
    destUnitId: dest,
  });
  const contributions = (damageOut: unknown[], unpunished = false) => {
    const owner = makeFriend("owner");

    (owner as any).damageOut = damageOut;
    return computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(40, 50, unpunished ? [] : undefined)],
      [],
      [],
      stubFactsComputer,
    );
  };

  it("damage on another enemy is not in it; the shield's part is kept apart", () => {
    const [w] = contributions([
      hit(42, 12_000, "enemy-1"),
      hit(43, 3_000, "enemy-1", true),
      hit(44, 208_000, "enemy-h"), // the old figure counted this
      hit(45, 9_000, "enemy-h", true),
      hit(39, 50_000, "enemy-1"), // before the window
      hit(50, 50_000, "enemy-1"), // the window's end second is not in it
    ]);
    expect(w!.ownerDamageOnTarget).toBe(12_000);
    expect(w!.ownerAbsorbedOnTarget).toBe(3_000);
  });

  it("the [VULNERABLE] line: the owner's figure sits beside the team's on the same target", () => {
    // the old line: `(team damage 0k total); …; your damage 208k`
    const windows = contributions([hit(44, 208_000, "enemy-h")], true);
    expect(windows[0]!.unpunished).toBe(true);
    const text = formatHealerOffenseForContext({
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: windows,
      windowCreationFacts: [],
      contestedTradeFacts: [],
    });
    const line = text.find((l) => l.includes("[VULNERABLE]"))!;
    expect(line).toContain("(team damage 0k total)");
    expect(line).toContain("; your damage on it 0k; ");
    expect(line).not.toContain("208k");
    expect(
      line.match(new RegExp(VULNERABLE_OWNER_DAMAGE_RE_SRC))?.slice(1),
    ).toEqual(["0", "0"]);
  });

  it("the clause and its legend", () => {
    const text = formatHealerOffenseForContext({
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: contributions([
        hit(42, 12_000, "enemy-1"),
        hit(43, 3_000, "enemy-1", true),
      ]),
      windowCreationFacts: [],
      contestedTradeFacts: [],
    });
    expect(text.find((l) => l.includes("[KILL WINDOW]"))).toContain(
      "; your damage on it 12k (+3k absorbed); ",
    );
    const legend = text.find((l) => l.includes("`your damage on it Nk`"))!;
    expect(legend).toContain(
      "the health that window's target lost to your hits in the printed span",
    );
    expect(legend).toContain("Your damage on other enemies is not in it.");
    // the legend names no line tag: readers count the window lines by tag
    expect(legend).not.toMatch(/\[[A-Z ]+\]/);
  });

  it("no window lines, no legend line", () => {
    const text = formatHealerOffenseForContext({
      advancedLoggingAvailable: true,
      slackSegments: [
        {
          fromSeconds: 10,
          toSeconds: 30,
          durationSeconds: 20,
          ownerDamage: 0,
          ownerCCCasts: 0,
          ownerPurgeCasts: 0,
          ownerKickCasts: 0,
          idle: true,
          teamMinHpPct: 95,
        },
      ],
      windowContributions: [],
      windowCreationFacts: [],
      contestedTradeFacts: [],
    });
    expect(text.join("\n")).not.toContain("your damage on it");
  });
});

describe("computeWindowCreationFacts", () => {
  const enemyHealerWithTrinketDown = makeUnit("enemy-h", {
    // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
    advancedActions: fullHpActions() as any[],
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    name: "Rsham",
    // trinket (336126) used at t=10s; healer trinket CD 90s → on CD until 100s
    spellCastEvents: [
      makeSpellCastEvent(
        "336126",
        T0 + 10_000,
        "enemy-h",
        "Rsham",
        "enemy-h",
        "Rsham",
      ),
    ],
  });

  it("emits a fact when CC ready + enemy healer DR Full + trinket on CD + no kill window overlapping", () => {
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    const facts = computeWindowCreationFacts(
      combat,
      owner,
      [enemyHealerWithTrinketDown],
      [slackSeg(40, 50)],
      [],
      [],
    );
    expect(facts.length).toBe(1);
    expect(facts[0].atSeconds).toBe(40);
    expect(facts[0].ccSpellName).toBe("Psychic Scream");
    expect(facts[0].enemyHealerDRLevel).toBe("Full");
    expect(facts[0].enemyHealerTrinketOnCD).toBe(true);
  });

  it("codex 35-CD-13b: a CC whose DR family is unknown (Chastise, no caster evidence) is never 'ready at Full DR'", () => {
    const chastise = (extra: object = {}) =>
      makeFriend("owner", {
        spellCastEvents: [
          makeSpellCastEvent(
            "88625",
            T0 + 100_000,
            "enemy-h",
            "Rsham",
            "owner",
            "Owner",
          ),
        ],
        ...extra,
      });
    const run = (healer: ReturnType<typeof makeUnit>) =>
      computeWindowCreationFacts(
        combat,
        chastise(),
        [healer],
        [slackSeg(40, 50)],
        [],
        [],
      );
    expect(run(enemyHealerWithTrinketDown)).toEqual([]);
    // control: the priest's stun variant 200200 on record (after the
    // segment, so no DR history at 40 s) → the family is known → Full
    const withEvidence = makeUnit("enemy-h", {
      // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
      advancedActions: fullHpActions() as any[],
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Shaman_Restoration,
      name: "Rsham",
      spellCastEvents: enemyHealerWithTrinketDown.spellCastEvents,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "200200",
          T0 + 100_010,
          "owner",
          "enemy-h",
        ),
      ],
    });
    const facts = run(withEvidence);
    expect(facts.length).toBe(1);
    expect(facts[0].enemyHealerDRLevel).toBe("Full");
  });

  it("suppresses facts during an active kill window, at decayed DR, and caps at 2 by slack length", () => {
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 115_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    // overlapping kill window suppresses the 40–50 segment
    const suppressed = computeWindowCreationFacts(
      combat,
      owner,
      [enemyHealerWithTrinketDown],
      [slackSeg(40, 50)],
      [makeWindow(45, 55)],
      [],
    );
    expect(suppressed).toEqual([]);

    // decayed DR suppresses (verify getDRCategory('8122') and reuse the real category string)
    const decayed = computeWindowCreationFacts(
      combat,
      owner,
      [enemyHealerWithTrinketDown],
      [slackSeg(40, 50)],
      [],
      [
        {
          atSeconds: 38,
          durationSeconds: 6,
          drInfo: { category: "Disorient", level: "Full", sequenceIndex: 0 },
        },
      ],
    );
    expect(decayed).toEqual([]);

    // 3 candidate segments → capped at 2, longest first
    const capped = computeWindowCreationFacts(
      combat,
      owner,
      [enemyHealerWithTrinketDown],
      [slackSeg(20, 25), slackSeg(40, 52), slackSeg(60, 68)],
      [],
      [],
    );
    expect(capped.length).toBe(2);
    expect(capped[0].atSeconds).toBe(40); // 12s slack
    expect(capped[1].atSeconds).toBe(60); // 8s slack
  });

  it("returns [] when there is no enemy healer or the owner has no observed CC", () => {
    const owner = makeFriend("owner");
    expect(
      computeWindowCreationFacts(
        combat,
        owner,
        [enemyHealerWithTrinketDown],
        [slackSeg(40, 50)],
        [],
        [],
      ),
    ).toEqual([]);
    const ownerWithCC = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent("8122", T0 + 100_000, "x", "X", "owner", "Owner"),
      ],
    });
    expect(
      computeWindowCreationFacts(
        combat,
        ownerWithCC,
        [makeUnit("enemy-1", { reaction: CombatUnitReaction.Hostile })],
        [slackSeg(40, 50)],
        [],
        [],
      ),
    ).toEqual([]);
  });

  it("从未观察到饰品使用 → 推定可用,不发 fact(开局重置推断,2026-07-22 拍板)", () => {
    // Old behavior: never observed = "state unknown" and a fact was emitted
    // anyway — 95.5% of all [OPPORTUNITY] lines in the corpus (1424/1491) rested
    // on that, implying an opportunity that may not exist. New behavior:
    // cooldowns reset at match start ⇒ never used means available ⇒ the enemy
    // healer can trinket out of the opener, so it is not a clean opportunity.
    const enemyHealerNoTrinket = makeUnit("enemy-h", {
      // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
      advancedActions: fullHpActions() as any[],
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Shaman_Restoration,
      name: "Rsham",
      spellCastEvents: [], // no trinket cast
    });
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 115_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    const facts = computeWindowCreationFacts(
      combat,
      owner,
      [enemyHealerNoTrinket],
      [slackSeg(40, 50)],
      [],
      [],
    );
    expect(facts).toHaveLength(0);
  });
});

// Task 4: Summary entry point + context formatter

describe("buildHealerOffenseSummary + formatHealerOffenseForContext", () => {
  it("returns an empty format block when advanced logging is missing", () => {
    const owner = makeUnit("owner", { reaction: CombatUnitReaction.Friendly }); // no advancedActions
    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner],
      [],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );
    expect(summary.advancedLoggingAvailable).toBe(false);
    expect(formatHealerOffenseForContext(summary)).toEqual([]);
  });

  it("renders header, aggregate slack line, idle segments, window and opportunity lines", () => {
    const enemyHealer = makeUnit("enemy-h", {
      // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
      advancedActions: fullHpActions() as any[],
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Shaman_Restoration,
      name: "Rsham",
      spellCastEvents: [
        makeSpellCastEvent(
          "336126",
          T0 + 10_000,
          "enemy-h",
          "Rsham",
          "enemy-h",
          "Rsham",
        ),
      ],
    });
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 115_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    // Enemy offensive CD from 40-50s (matching kill window) creates a gap in slack segments
    // This allows segment [50, 120) to exist without overlapping the kill window
    const enemyTimeline: IEnemyCDTimeline = {
      players: [
        {
          playerName: "Enemy DPS",
          specName: "Arms",
          offensiveCDs: [
            {
              spellId: "107574",
              spellName: "Avatar",
              castTimeSeconds: 40,
              cooldownSeconds: 90,
              availableAgainAtSeconds: 130,
              buffEndSeconds: 50,
              dangerWeight: 0,
            },
          ],
        },
      ],
      alignedBurstWindows: [],
    };
    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner],
      [enemyHealer],
      [makeWindow(40, 50)],
      enemyTimeline,
      [],
      [],
    );
    const lines = formatHealerOffenseForContext(summary);
    const text = lines.join("\n");
    expect(text).toContain("HEALER OFFENSE");
    expect(text).toContain("slack");
    expect(text).toContain("[KILL WINDOW]");
    expect(text).toContain("you cast no CC");
    expect(text).toContain("[OPPORTUNITY]");
    expect(text).toContain("opportunity, not a verdict");
    // Note trimmed 2026-07-09 (week-eval tokens.md #4): redundant guidance lives in the system
    // prompt; only the load-bearing "outranks" rule remains in the block.
    expect(text).toContain("healing under pressure always outranks offense");
    // GH #103 A4: every [SLACK] line states its own team min HP — since the
    // 2026-10-17 ruling (F15, 「改成真最低」) the true minimum, which can sit
    // below the band the span is judged on (the legend line says so)
    const slackLines = lines.filter((l) => l.startsWith("  [SLACK]"));
    expect(slackLines.length).toBeGreaterThan(0);
    for (const l of slackLines) {
      const m = l.match(/team min HP (\d+)%/);
      expect(m).not.toBeNull();
    }
    expect(text).toContain("so N can sit below the band");
  });
});

describe("[KILL WINDOW] free seconds vs the rendered window (2026-09-30)", () => {
  it("never prints more free seconds than the window it sits in", () => {
    // 40.1–60.7: the rendered window floors to 60 − 40 = 20 s while the
    // continuous span is 20.6 s — the old line read "free 21s of 20s".
    const enemyHealer = makeUnit("enemy-h", {
      // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
      advancedActions: fullHpActions() as any[],
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Shaman_Restoration,
      name: "Rsham",
    });
    const owner = makeFriend("owner", {});
    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner],
      [enemyHealer],
      [makeWindow(40.1, 60.7)],
      emptyEnemyTimeline(),
      [],
      [],
    );
    const line = formatHealerOffenseForContext(summary).find((l) =>
      l.includes("[KILL WINDOW]"),
    );
    const m = line?.match(/free (\d+)s of (\d+)s/);
    expect(m).not.toBeNull();
    expect(Number(m![2])).toBe(20);
    expect(Number(m![1])).toBeLessThanOrEqual(Number(m![2]));
  });
});

describe("[KILL WINDOW] free seconds are castable seconds (triage other F-O12)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const enemyHealer = makeUnit("enemy-h", {
    // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
    advancedActions: fullHpActions() as any[],
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    name: "Rsham",
  });
  const enemyDk = makeUnit("enemy-1", {
    reaction: CombatUnitReaction.Hostile,
    name: "Edk",
  });
  const freeOf = (
    owner: ICombatUnit,
    units?: Record<string, ICombatUnit>,
  ): number => {
    const summary = buildHealerOffenseSummary(
      { ...combat, units },
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(40, 55)],
      emptyEnemyTimeline(), // the [CC ON TEAM] instance list sees neither lock below
      [],
      [],
    );
    return summary.windowContributions[0]!.ownerFreeSeconds;
  };

  it("a silence and a kick lockout are not free time, though neither is a CC instance", () => {
    expect(freeOf(makeFriend("owner"))).toBe(15);
    // Strangulate 42.0–46.0 (4 s), then Pummel at 50.0 (its lockout)
    const owner = makeFriend("owner", {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "47476",
          T0 + 42_000,
          "enemy-1",
          "owner",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "47476",
          T0 + 46_000,
          "enemy-1",
          "owner",
        ),
      ] as never,
      actionIn: [
        makeInterruptEvent(
          "6552",
          "Pummel",
          "2061",
          "Flash Heal",
          T0 + 50_000,
          "enemy-1",
        ),
      ] as never,
    });
    const blocked = buildCannotCastIntervals(
      owner,
      new Set(["enemy-1", "enemy-h"]),
    );
    expect(blocked).toHaveLength(2);
    const lockoutS = (blocked[1]!.to - blocked[1]!.from) / 1000;
    expect(lockoutS).toBeGreaterThanOrEqual(3);
    // 4 silenced seconds + the lockout's whole seconds inside 50–55
    expect(freeOf(owner)).toBe(15 - 4 - Math.min(5, Math.ceil(lockoutS)));
  });

  it("an enemy pet's stun counts when the round's units name its owner", () => {
    const pet = makeUnit("pet-1", {
      reaction: CombatUnitReaction.Hostile,
      name: "Pet",
      ownerId: "enemy-1",
    } as never);
    const owner = makeFriend("owner", {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "853",
          T0 + 44_000,
          "pet-1",
          "owner",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "853",
          T0 + 47_000,
          "pet-1",
          "owner",
        ),
      ] as never,
    });
    expect(freeOf(owner)).toBe(15); // no units: the pet is nobody's
    expect(
      freeOf(owner, {
        "enemy-1": enemyDk,
        "enemy-h": enemyHealer,
        "pet-1": pet,
      }),
    ).toBe(12);
  });
});

describe("[KILL WINDOW] `free` under half a second is `<1s`; no free second at all stays `0s`", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const enemyHealer = makeUnit("enemy-h", {
    // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
    advancedActions: fullHpActions() as any[],
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    name: "Rsham",
  });
  const enemyDk = makeUnit("enemy-1", {
    reaction: CombatUnitReaction.Hostile,
    name: "Edk",
  });
  /** The window 40.0–42.3 (rendered 0:40–0:42, 2 s; sampled seconds 40, 41,
   *  42) with the owner Strangulated from `fromMs` to `toMs`. */
  const freeText = (silence?: [number, number]): string => {
    const owner = makeFriend("owner", {
      auraEvents: (silence
        ? [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "47476",
              T0 + silence[0],
              "enemy-1",
              "owner",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "47476",
              T0 + silence[1],
              "enemy-1",
              "owner",
            ),
          ]
        : []) as never,
    });
    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(40, 42.3)],
      emptyEnemyTimeline(),
      [],
      [],
    );
    const line = formatHealerOffenseForContext(summary).find((l) =>
      l.includes("[KILL WINDOW]"),
    );
    const m = line?.match(/\bfree (\S+) of 2s/);
    expect(m).not.toBeNull();
    return m![1]!;
  };

  it("one free sampled second in a window that ends 0.3 s into it: `free <1s`", () => {
    // seconds 40 and 41 blocked, 42 free: 2.3 − 2 = 0.3 s
    expect(freeText([40_000, 42_000])).toBe("<1s");
  });
  it("every sampled second blocked: `free 0s` is the fact", () => {
    expect(freeText([39_500, 43_000])).toBe("0s");
  });
  it("a whole second and more prints as before", () => {
    expect(freeText()).toBe("2s");
    // second 40 blocked: 2.3 − 1 = 1.3 s
    expect(freeText([40_000, 41_000])).toBe("1s");
  });
});

import {
  type IWindowContribution,
  MAX_KILL_WINDOW_LINES,
  ownerCcBackClause,
  ownerCcBackSecond,
  ownerCcSpellsOf,
} from "../../src/utils/healerOffenseAnalysis";

// GH #31 ① test stub: an always-accountable facts computer so pre-existing
// window tests keep exercising their own concern; gate behaviour has its own
// dedicated cases below/in killWindowFacts tests.
const stubFactsComputer = {
  facts: () => ({
    readyOffCds: ["Avenging Wrath"],
    reachable: true as boolean | null,
    healerLocked: false,
    accountable: true,
  }),
};

describe("burst sub-windows (2026-07-17 kill-window redesign)", () => {
  it("computeBurstSubWindows: splits on gaps, drops sub-threshold clusters, caps count, clamps to span", () => {
    const events = [
      // burst 1: 40k at t=10..12
      { t: 10, amount: 20_000 },
      { t: 12, amount: 20_000 },
      // gap > KW_BURST_GAP_S
      { t: 30, amount: 5_000 }, // lone dribble < KW_BURST_MIN_DAMAGE → dropped
      // burst 2: 100k at t=50..53
      { t: 50, amount: 60_000 },
      { t: 53, amount: 40_000 },
    ];
    const bursts = computeBurstSubWindows(events, 5, 60);
    expect(bursts.length).toBe(2);
    expect(bursts[0].damage).toBe(40_000);
    expect(bursts[1].damage).toBe(100_000);
    // chronological, padded ±0.5s, clamped inside [5, 60]
    expect(bursts[0].fromSeconds).toBeCloseTo(9.5);
    expect(bursts[0].toSeconds).toBeCloseTo(12.5);
    expect(bursts[1].fromSeconds).toBeCloseTo(49.5);
    expect(bursts[1].toSeconds).toBeCloseTo(53.5);
  });

  it("computeBurstSubWindows: single big hit gets a non-zero-width span", () => {
    const bursts = computeBurstSubWindows([{ t: 20, amount: 80_000 }], 0, 100);
    expect(bursts.length).toBe(1);
    expect(bursts[0].toSeconds - bursts[0].fromSeconds).toBeGreaterThanOrEqual(
      1.5,
    );
  });

  it("computeWindowContributions: one contribution per burst carrying the vuln span; empty bursts → unpunished full span", () => {
    const owner = makeFriend("owner", { spellCastEvents: [] });
    const enemyDk = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      name: "Edk",
    });
    const withBursts = makeWindow(40, 140, [
      { fromSeconds: 50, toSeconds: 55, damage: 90_000, absorbed: 0 },
      { fromSeconds: 100, toSeconds: 108, damage: 60_000, absorbed: 0 },
    ]);
    const punished = computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk],
      [withBursts],
      [],
      [],
      stubFactsComputer,
    );
    expect(punished.length).toBe(2);
    expect(punished[0]).toMatchObject({
      fromSeconds: 50,
      toSeconds: 55,
      vulnFromSeconds: 40,
      vulnToSeconds: 140,
      unpunished: false,
    });
    expect(punished[1].fromSeconds).toBe(100);

    const unpunished = computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk],
      [makeWindow(40, 140, [])],
      [],
      [],
      stubFactsComputer,
    );
    expect(unpunished.length).toBe(1);
    expect(unpunished[0]).toMatchObject({
      fromSeconds: 40,
      toSeconds: 140,
      unpunished: true,
    });
  });

  it("format: bursts render [KILL WINDOW] with the defenseless span note; unpunished renders [VULNERABLE] never punished", () => {
    const base = {
      targetName: "Edk",
      targetSpec: "Frost Death Knight",
      enemyHealerName: "Rsham",
      enemyHealerSpec: "Restoration Shaman",
      ownerCCReady: [],
      ownerCastCCInWindow: false,
      ownerDamageOnTarget: 12_000,
      ownerAbsorbedOnTarget: 0,
      ownerFreeSeconds: 5,
      teamMinHpPct: 80,
    };
    const summary = {
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: [
        {
          ...base,
          fromSeconds: 50,
          toSeconds: 55,
          vulnFromSeconds: 40,
          vulnToSeconds: 140,
          unpunished: false,
          teamDamageInVulnSpan: 90_000,
          teamAbsorbedInVulnSpan: 0,
          gateFacts: stubFactsComputer.facts(),
        },
        {
          ...base,
          fromSeconds: 200,
          toSeconds: 260,
          vulnFromSeconds: 200,
          vulnToSeconds: 260,
          unpunished: true,
          teamDamageInVulnSpan: 8_000,
          teamAbsorbedInVulnSpan: 0,
          gateFacts: stubFactsComputer.facts(),
        },
      ],
      windowCreationFacts: [],
      contestedTradeFacts: [],
    };
    const text = formatHealerOffenseForContext(summary).join("\n");
    expect(text).toContain(
      "[KILL WINDOW] 0:50–0:55 on Frost Death Knight (Edk)",
    );
    expect(text).toContain("target defenseless 0:40–2:20");
    expect(text).toContain(
      "[VULNERABLE] 3:20–4:20 (60s) on Frost Death Knight (Edk): no major defensives, never punished (team damage 8k total)",
    );
  });
});

describe("formatHealerOffenseForContext KILL WINDOW cap", () => {
  function synthWindow(i: number, freeSeconds: number) {
    return {
      fromSeconds: i * 20,
      toSeconds: i * 20 + 10,
      vulnFromSeconds: i * 20,
      vulnToSeconds: i * 20 + 10,
      unpunished: false,
      teamDamageInVulnSpan: 50_000,
      teamAbsorbedInVulnSpan: 0,
      targetName: `Enemy${i}`,
      targetSpec: "Frost Death Knight",
      enemyHealerName: "Rsham",
      enemyHealerSpec: "Restoration Shaman",
      ownerCCReady: [],
      ownerCastCCInWindow: i % 2 === 0,
      ownerDamageOnTarget: 1000 * i,
      ownerAbsorbedOnTarget: 0,
      ownerFreeSeconds: freeSeconds,
      teamMinHpPct: 95,
      gateFacts: stubFactsComputer.facts(),
    };
  }

  it("caps [KILL WINDOW] lines at MAX_KILL_WINDOW_LINES, keeps most-free windows chronologically, rolls up the rest", () => {
    const n = MAX_KILL_WINDOW_LINES + 3;
    // Free time increases with index, so the FIRST 3 windows (least free) get omitted.
    const summary = {
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: Array.from({ length: n }, (_, i) =>
        synthWindow(i, i + 1),
      ),
      windowCreationFacts: [],
      contestedTradeFacts: [],
    };
    const text = formatHealerOffenseForContext(summary).join("\n");
    const killLines = (text.match(/\[KILL WINDOW\]/g) ?? []).length;
    expect(killLines).toBe(MAX_KILL_WINDOW_LINES);
    // Omitted = windows 0..2 (least free); shown windows keep chronological order.
    expect(text).toContain(`[+3 more windows omitted`);
    expect(text).not.toContain("(Enemy0)");
    expect(text).not.toContain("(Enemy1):");
    expect(text).toContain("(Enemy3)");
    const idxA = text.indexOf("(Enemy3)");
    const idxB = text.indexOf(`(Enemy${n - 1})`);
    expect(idxA).toBeGreaterThan(-1);
    expect(idxB).toBeGreaterThan(idxA);
    // Rollup aggregates: damage of omitted 0+1+2 = 3k, CC cast in windows 0 and 2 => 2 of 3
    expect(text).toContain(
      "your damage on their targets 3k total, CC cast in 2 of 3",
    );
  });

  it("leaves blocks at or under the cap untouched", () => {
    const summary = {
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: Array.from(
        { length: MAX_KILL_WINDOW_LINES },
        (_, i) => synthWindow(i, i + 1),
      ),
      windowCreationFacts: [],
      contestedTradeFacts: [],
    };
    const text = formatHealerOffenseForContext(summary).join("\n");
    expect((text.match(/\[KILL WINDOW\]/g) ?? []).length).toBe(
      MAX_KILL_WINDOW_LINES,
    );
    expect(text).not.toContain("more windows omitted");
  });
});

describe("F193 V2 — contested trade facts", () => {
  const enemyHealer = makeUnit("enemy-h", {
    // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
    advancedActions: fullHpActions() as any[],
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    name: "Rsham",
  });

  it("1. emits fact and contains [CONTESTED] and EV framing when team is at 75% HP and CC is ready at Full DR", () => {
    const partialHpActions = [];
    for (let s = 0; s <= 120; s += 5) {
      partialHpActions.push(
        makeAdvancedAction(T0 + s * 1000, 0, 0, 500_000, 375_000),
      );
    }

    const mate = makeFriend("mate", {
      advancedActions: partialHpActions as any[],
    });
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    // Add an enemy with an interrupt to test enemyInterruptsReady count
    const enemyWarrior = makeUnit("enemy-w", {
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.Warrior,
      name: "Ewar",
    });

    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner, mate],
      [enemyHealer, enemyWarrior],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );

    expect(summary.advancedLoggingAvailable).toBe(true);
    expect(summary.contestedTradeFacts.length).toBe(1);
    const fact = summary.contestedTradeFacts[0];
    expect(fact.teamMinHpPct).toBe(75);
    expect(fact.ccSpellName).toBe("Psychic Scream");
    expect(fact.enemyHealerTrinket).toBe("available"); // never observed being used → presumed available by the match-start reset (ruling 2026-07-22)
    // 2 since 2026-09-12 (GH #78 official interrupt kit): the Warrior's Pummel
    // (class baseline) AND the Restoration Shaman healer's Wind Shear — a
    // spec-tree talent, counted as available because the fixture carries no
    // COMBATANT_INFO talent list (explicit degradation; 56.7 % of Resto
    // Shaman archive rounds cast it). The old hand table keyed on class only
    // and this fixture's healer has no class set, so it used to count 0.
    expect(fact.enemyInterruptsReady).toBe(2);
    // FT I12: Psychic Scream 8122 is instant by DB2 — no cast-risk clause and
    // no interrupt count on its line
    expect(fact.ccSpellId).toBe("8122");
    expect(fact.ccInterruptible).toBe("none");

    const spent = buildHealerOffenseSummary(
      combat,
      owner,
      [owner, mate],
      [enemyHealer, enemyWarrior],
      [],
      emptyEnemyTimeline(),
      [],
      [],
      [],
      {
        trinketCooldownSeconds: 90,
        trinketHiddenPressTimes: [fact.fromSeconds],
      },
    );
    expect(formatHealerOffenseForContext(spent).join("\n")).toContain(
      "(DR Full, trinket on CD)",
    );
    // claude-review T589-1 P3-2: a hidden press more than one cooldown
    // before the segment holds nothing — still "available"; the `out` bound
    // ends at the earliest press instant (batch − lead) + cd
    const withHidden = (pressS: number) =>
      formatHealerOffenseForContext(
        buildHealerOffenseSummary(
          combat,
          owner,
          [owner, mate],
          [enemyHealer, enemyWarrior],
          [],
          emptyEnemyTimeline(),
          [],
          [],
          [],
          { trinketCooldownSeconds: 90, trinketHiddenPressTimes: [pressS] },
        ),
      ).join("\n");
    expect(withHidden(fact.fromSeconds - 91)).toContain(
      "(DR Full, trinket available)",
    );
    const leadMs = medallionHiddenPressLeadMs();
    const lastOut = (fact.fromSeconds * 1000 - 90_000 + leadMs) / 1000;
    expect(withHidden(lastOut)).toContain("(DR Full, trinket available)");
    expect(withHidden(lastOut + 0.001)).toContain("(DR Full, trinket on CD)");

    const lines = formatHealerOffenseForContext(summary);
    const text = lines.join("\n");
    expect(text).toContain("[CONTESTED]");
    expect(text).toContain("EV question, not a verdict");
    expect(text).toContain(
      "cast 1 CC — contested trade: a CC here competed with continued healing (instant: no cast to interrupt) (EV question, not a verdict).",
    );
    expect(text).not.toContain("cast risk");
    expect(text).not.toContain("enemy interrupts ready");
  });

  it("fact5 D18: a CC that cannot reach the enemy healer in the span (Psychic Scream 8 yd, healer 60 yd off) offers no contested trade", () => {
    const partialHpActions = [];
    for (let s = 0; s <= 120; s += 5)
      partialHpActions.push(
        makeAdvancedAction(T0 + s * 1000, 0, 0, 500_000, 375_000),
      );
    const mate = makeFriend("mate", {
      advancedActions: partialHpActions as any[],
    });
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    const far = {
      ...enemyHealer,
      advancedActions: [] as unknown[],
    } as ICombatUnit;
    for (let s = 0; s <= 120; s += 5)
      far.advancedActions.push(
        makeAdvancedAction(T0 + s * 1000, 60, 0) as never,
      );
    const run = (healer: ICombatUnit) =>
      buildHealerOffenseSummary(
        combat,
        owner,
        [owner, mate],
        [healer],
        [],
        emptyEnemyTimeline(),
        [],
        [],
      ).contestedTradeFacts.length;
    expect(run(enemyHealer)).toBe(1);
    expect(run(far)).toBe(0);
  });

  it("1b. a control with a cast time keeps the interrupt count and the cast-risk clause (FT I12)", () => {
    const partialHpActions = [];
    for (let s = 0; s <= 120; s += 5) {
      partialHpActions.push(
        makeAdvancedAction(T0 + s * 1000, 0, 0, 500_000, 375_000),
      );
    }
    const mate = makeFriend("mate", {
      advancedActions: partialHpActions as never[],
    });
    const owner = makeFriend("owner", {
      spellCastEvents: [
        // Cyclone: 1.7 s base cast
        makeSpellCastEvent(
          "33786",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });
    const enemyWarrior = makeUnit("enemy-w", {
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.Warrior,
      name: "Ewar",
    });
    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner, mate],
      [enemyHealer, enemyWarrior],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );
    expect(summary.contestedTradeFacts.length).toBe(1);
    expect(summary.contestedTradeFacts[0].ccInterruptible).toBe("bar");
    expect(formatHealerOffenseForContext(summary).join("\n")).toContain(
      "cast 1 CC; enemy interrupts ready: 2 — contested trade: a CC here competed with continued healing AND carried cast risk (EV question, not a verdict).",
    );
  });

  it("2. emits no facts when team is at 60% HP (below the band)", () => {
    const partialHpActions = [];
    for (let s = 0; s <= 120; s += 5) {
      partialHpActions.push(
        makeAdvancedAction(T0 + s * 1000, 0, 0, 500_000, 300_000),
      );
    }

    const mate = makeFriend("mate", {
      advancedActions: partialHpActions as any[],
    });
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });

    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner, mate],
      [enemyHealer],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );

    expect(summary.contestedTradeFacts.length).toBe(0);
  });

  it("3. emits no facts when enemy healer DR level is not Full at segment start", () => {
    const partialHpActions = [];
    for (let s = 0; s <= 120; s += 5) {
      partialHpActions.push(
        makeAdvancedAction(T0 + s * 1000, 0, 0, 500_000, 375_000),
      );
    }

    const mate = makeFriend("mate", {
      advancedActions: partialHpActions as any[],
    });
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });

    // Enemy healer has been CC'd recently, so DR is not Full (e.g. 50%)
    const enemyHealerCCInstances = [
      {
        atSeconds: -2,
        durationSeconds: 6,
        drInfo: { category: "Disorient", level: "Full", sequenceIndex: 0 },
      },
    ];

    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner, mate],
      [enemyHealer],
      [],
      emptyEnemyTimeline(),

      enemyHealerCCInstances as any[],
      [],
    );

    expect(summary.contestedTradeFacts.length).toBe(0);
  });

  it("5. does not eat slack when all friends are at 100% HP (contested segments empty)", () => {
    // Both owner and mate at 100% HP (covered by slack)
    const mate = makeFriend("mate");
    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 100_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });

    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner, mate],
      [enemyHealer],
      [],
      emptyEnemyTimeline(),
      [],
      [],
    );

    // slackSegments should have the full-match slack segment, contestedTradeFacts should be empty
    expect(summary.slackSegments.length).toBe(1);
    expect(summary.contestedTradeFacts.length).toBe(0);
  });

  it("covers contested segment early endings, damage/healing in contested segments, damage in windows, and multi-CC formatting", () => {
    // mate at 80% HP (contested band) from t=10s to t<25s, full HP otherwise.
    // 1s sample grid: the shared ±3s nearest-sample HP reader (B4 fix) no longer
    // back-fills sparse gaps, so the contested window must be actually sampled.
    const mateActions: unknown[] = [];
    for (let s = 0; s <= 120; s += 1) {
      const hp = s >= 10 && s < 25 ? 160_000 : 200_000;
      mateActions.push(makeAdvancedAction(T0 + s * 1000, 0, 0, 200_000, hp));
    }
    const mate = makeFriend("mate", {
      advancedActions: mateActions as any[],
    });

    const enemy = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      name: "Edk",
    });

    const enemyHealer = makeUnit("enemy-h", {
      // a position beside the owner's (0, 0): the CC can reach (fact5 D18)
      advancedActions: fullHpActions() as any[],
      reaction: CombatUnitReaction.Hostile,
      spec: CombatUnitSpec.Shaman_Restoration,
      name: "Rsham",
      spellCastEvents: [
        makeSpellCastEvent(
          "336126",
          T0 + 5000,
          "enemy-h",
          "Rsham",
          "enemy-h",
          "Rsham",
        ),
      ],
    });

    const owner = makeFriend("owner", {
      spellCastEvents: [
        makeSpellCastEvent(
          "8122",
          T0 + 50_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
        makeSpellCastEvent(
          "118",
          T0 + 60_000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ],
    });

    (owner as any).damageOut = [
      {
        logLine: {
          event: LogEvent.SPELL_DAMAGE,
          timestamp: T0 + 15_000,
          parameters: [],
          gateFacts: stubFactsComputer.facts(),
        },
        timestamp: T0 + 15_000,
        effectiveAmount: 10_000,
        amount: 10_000,
        srcUnitId: "owner",
        destUnitId: "enemy-1",
      },
      {
        logLine: {
          event: LogEvent.SPELL_DAMAGE,
          timestamp: T0 + 32_000,
          parameters: [],
        },
        timestamp: T0 + 32_000,
        effectiveAmount: 30_000,
        amount: 30_000,
        srcUnitId: "owner",
        destUnitId: "enemy-1",
      },
    ];
    (owner as any).healOut = [
      {
        logLine: {
          event: LogEvent.SPELL_HEAL,
          timestamp: T0 + 20_000,
          parameters: [],
        },
        timestamp: T0 + 20_000,
        effectiveAmount: 20_000,
        amount: 20_000,
        srcUnitId: "owner",
        destUnitId: "mate",
      },
    ];

    const summary = buildHealerOffenseSummary(
      combat,
      owner,
      [owner, mate],
      [enemy, enemyHealer],
      [makeWindow(30, 36)],
      emptyEnemyTimeline(),
      [],
      [],
    );

    expect(summary.contestedTradeFacts.length).toBe(1);
    expect(summary.contestedTradeFacts[0].ownerHealing).toBe(20_000);
    expect(summary.windowContributions[0].ownerDamageOnTarget).toBe(30_000);

    const lines = formatHealerOffenseForContext(summary);
    const text = lines.join("\n");
    expect(text).toContain("your CC ready:");
  });
});

describe("T50: 窗口开始时在冷却、窗口内回来的控制写出回来的秒", () => {
  const enemyHealer = makeUnit("enemy-h", {
    advancedActions: fullHpActions() as any[],
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    name: "Rsham",
  });
  const enemyDk = makeUnit("enemy-1", {
    reaction: CombatUnitReaction.Hostile,
    name: "Edk",
  });
  // Psychic Scream 8122: 40 s (spellEffectData)
  const ownerPressedAt = (seconds: number[], deaths: number[] = []) =>
    makeFriend("owner", {
      spellCastEvents: seconds.map((s) =>
        makeSpellCastEvent(
          "8122",
          T0 + s * 1000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
        ),
      ),
      deathRecords: deaths.map((s) => ({ timestamp: T0 + s * 1000 })) as any[],
    });
  const windowOf = (
    owner: ICombatUnit,
    from: number,
    to: number,
  ): IWindowContribution =>
    computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(from, to)],
      [],
      [],
      stubFactsComputer,
    )[0]!;
  const lineOf = (w: IWindowContribution): string =>
    formatHealerOffenseForContext({
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: [w],
      windowCreationFacts: [],
      contestedTradeFacts: [],
      ownerCCSpellsObserved: ["Psychic Scream"],
    } as never).find((l) => l.includes("[KILL WINDOW]"))!;

  it("按在 2.25 s、窗口 41–48:42.25 回来 → 第一个读到就绪的整秒", () => {
    const w = windowOf(ownerPressedAt([2.25]), 41.4, 48.2);
    expect(w.ownerCCReady).toEqual([]);
    expect(w.ownerCCBack).toEqual([
      { spellName: "Psychic Scream", atSeconds: 43 },
    ]);
    expect(lineOf(w)).toContain(
      "; your CC on cooldown (back inside: Psychic Scream 0:43); you cast no CC;",
    );
  });

  it("窗口内没回来:措辞不变,字段缺省", () => {
    const w = windowOf(ownerPressedAt([20]), 41, 48);
    expect(w.ownerCCBack).toBeUndefined();
    expect(lineOf(w)).toContain("; your CC on cooldown; you cast no CC;");
  });

  it("窗口开始时已就绪的不算回来", () => {
    const w = windowOf(ownerPressedAt([0.5]), 41, 48);
    expect(w.ownerCCReady.map((c) => c.spellName)).toEqual(["Psychic Scream"]);
    expect(w.ownerCCBack).toBeUndefined();
  });

  it("回来之前 owner 已死:不写", () => {
    const w = windowOf(ownerPressedAt([2.25], [42]), 41, 48);
    expect(w.ownerCCBack).toBeUndefined();
  });

  it("ownerCcBackSecond 只读整秒格 a+1 … b", () => {
    const [spell] = ownerCcSpellsOf(combat, ownerPressedAt([2.25]));
    expect(ownerCcBackSecond(spell!, 41, 48)).toBe(43);
    expect(ownerCcBackSecond(spell!, 41.9, 48.9)).toBe(43);
    expect(ownerCcBackSecond(spell!, 36, 42)).toBeUndefined();
    expect(ownerCcBackSecond(spell!, 41, 48, 43)).toBeUndefined();
    expect(ownerCcBackClause({})).toBe("");
  });

  it("同一秒里回来又按掉:按键就是证据,写回来的那一秒 (codex 85-tk-WIN-T167-1,合成)", () => {
    // back at 42.25, pressed again at 42.5: no whole second reads it ready
    const [spell] = ownerCcSpellsOf(combat, ownerPressedAt([2.25, 42.5]));
    expect(ownerCcBackSecond(spell!, 41, 48)).toBe(42);
    // a press after the window's end proves nothing about the window
    expect(ownerCcBackSecond(spell!, 36, 42.4)).toBeUndefined();
    // …nor one inside the last rendered second past its floor: the gate
    // re-parses `0:36–0:42` (codex 85-tk-WIN-T167-2, 合成)
    expect(ownerCcBackSecond(spell!, 36, 42.9)).toBeUndefined();
    expect(ownerCcBackSecond(spell!, 36, 42.9)).toBe(
      ownerCcBackSecond(spell!, 36, 42),
    );
  });
});

it("keeps both the owner's and shared presses at the CC probe out of the spend history", () => {
  const spell = {
    spellId: "X", spellName: "X", cooldownSeconds: 20, charges: 2,
    castTimesSeconds: [10, 20],
  };
  const model = (sharedAt: number) => ({
    ...spell,
    model: {
      casts: [{ timeSeconds: 10 }, { timeSeconds: 20 }],
      sharedCasts: [{ timeSeconds: sharedAt }],
      cooldownSeconds: 20, charges: 2, neverUsed: false,
    },
  });
  expect(isCCReadyAt(model(20) as never, 20)).toBe(true);
  expect(isCCReadyAt(model(19.9) as never, 20)).toBe(false);
});

it("keeps the cast-only one-charge CC fallback exact", () => {
  const spell = {
    spellId: "X", spellName: "X", cooldownSeconds: 20, charges: 1,
    castTimesSeconds: [10, 30.2],
  };
  expect(isCCReadyAt(spell, 29.9)).toBe(false);
  expect(isCCReadyAt(spell, 30)).toBe(true);
  expect(isCCReadyAt(spell, 30.2)).toBe(true);
});

// Advice repair 02 (C9): `you cast no CC` counts casts that went off. A window
// in which the owner began a Cyclone twice — refused for line of sight, then
// stopped — read as a window with no attempt at all.
describe("击杀窗口写 you cast no CC 时列出窗口内起手的控制读条", () => {
  const enemyHealer = makeUnit("enemy-h", {
    advancedActions: fullHpActions() as any[],
    reaction: CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.Shaman_Restoration,
    name: "Rsham",
  });
  const enemyDk = makeUnit("enemy-1", {
    reaction: CombatUnitReaction.Hostile,
    name: "Edk",
  });
  const CYCLONE = "33786";
  const startRow = (s: number, spellId = CYCLONE, spellName = "Cyclone") => ({
    spellId,
    spellName,
    timestamp: T0 + s * 1000,
    logLine: {
      event: LogEvent.SPELL_CAST_START,
      timestamp: T0 + s * 1000,
    },
  });
  const ownerWith = (starts: any[], successAt: number[] = []) =>
    makeFriend("owner", {
      castStartEvents: starts,
      spellCastEvents: successAt.map((s) =>
        makeSpellCastEvent(
          CYCLONE,
          T0 + s * 1000,
          "enemy-h",
          "Rsham",
          "owner",
          "Owner",
          0,
          "Cyclone",
        ),
      ),
    } as any);
  const windowOf = (owner: ICombatUnit, from: number, to: number) =>
    computeWindowContributions(
      combat,
      owner,
      [owner],
      [enemyDk, enemyHealer],
      [makeWindow(from, to)],
      [],
      [],
      stubFactsComputer,
    )[0]!;
  const render = (w: IWindowContribution): string[] =>
    formatHealerOffenseForContext({
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: [w],
      windowCreationFacts: [],
      contestedTradeFacts: [],
      ownerCCSpellsObserved: ["Cyclone"],
    } as never);
  const lineOf = (w: IWindowContribution): string =>
    render(w).find((l) => l.includes("[KILL WINDOW]"))!;

  it("窗口内起手两次、都没放出来:列出两次起手的秒", () => {
    const w = windowOf(ownerWith([startRow(71.2), startRow(74.6)]), 70.3, 92.1);
    expect(w.ownerCastCCInWindow).toBe(false);
    expect(w.ownerCcBarsBegun).toEqual([
      { spellName: "Cyclone", atSeconds: 71 },
      { spellName: "Cyclone", atSeconds: 74 },
    ]);
    expect(lineOf(w)).toContain(
      "; you cast no CC (cast bar begun inside: Cyclone 1:11, Cyclone 1:14);",
    );
    expect(render(w)).toContain(KILL_WINDOW_CAST_BAR_BEGUN_LEGEND);
  });

  it("带子句的窗口被折叠进省略行时不印图例", () => {
    const bare = (from: number, to: number) => ({
      ...windowOf(ownerWith([]), from, to),
      ownerFreeSeconds: 5,
    });
    const shown = [0, 1, 2, 3, 4, 5].map((i) =>
      bare(100 + i * 30, 110 + i * 30),
    );
    const clause = {
      ...windowOf(ownerWith([startRow(71.2)]), 70.3, 92.1),
      ownerFreeSeconds: 1,
    };
    expect(clause.ownerCcBarsBegun).toHaveLength(1);
    const out = formatHealerOffenseForContext({
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: [clause, ...shown],
      windowCreationFacts: [],
      contestedTradeFacts: [],
      ownerCCSpellsObserved: ["Cyclone"],
    } as never);
    expect(out.some((l) => l.includes("more windows omitted"))).toBe(true);
    expect(out.some((l) => l.includes("cast bar begun inside"))).toBe(false);
    expect(out).not.toContain(KILL_WINDOW_CAST_BAR_BEGUN_LEGEND);
    // the same seven with the clause window among the kept ones: legended
    const kept = formatHealerOffenseForContext({
      advancedLoggingAvailable: true,
      slackSegments: [],
      windowContributions: [{ ...clause, ownerFreeSeconds: 9 }, ...shown],
      windowCreationFacts: [],
      contestedTradeFacts: [],
      ownerCCSpellsObserved: ["Cyclone"],
    } as never);
    expect(kept).toContain(KILL_WINDOW_CAST_BAR_BEGUN_LEGEND);
  });

  it("窗口内没有起手:措辞不变,字段缺省,不印图例", () => {
    const w = windowOf(ownerWith([]), 70, 92);
    expect(w.ownerCcBarsBegun).toBeUndefined();
    expect(lineOf(w)).toContain("; you cast no CC;");
    expect(render(w)).not.toContain(KILL_WINDOW_CAST_BAR_BEGUN_LEGEND);
  });

  it("窗口内有控制放出来:照旧写 you cast CC,不列起手", () => {
    const w = windowOf(ownerWith([startRow(71.2)], [72.9]), 70, 92);
    expect(w.ownerCastCCInWindow).toBe(true);
    expect(w.ownerCcBarsBegun).toBeUndefined();
    expect(lineOf(w)).toContain("; you cast CC in this window;");
  });

  it("起手在窗口外(前一秒、后一秒)不列;边界整秒按渲染网格算在内", () => {
    const w = windowOf(
      ownerWith([
        startRow(69.9),
        startRow(70.0),
        startRow(92.9),
        startRow(93.0),
      ]),
      70.3,
      92.1,
    );
    expect(w.ownerCcBarsBegun).toEqual([
      { spellName: "Cyclone", atSeconds: 70 },
      { spellName: "Cyclone", atSeconds: 92 },
    ]);
  });

  it("不是控制的读条不列", () => {
    // Regrowth 8936
    const w = windowOf(ownerWith([startRow(71.2, "8936", "Regrowth")]), 70, 92);
    expect(w.ownerCcBarsBegun).toBeUndefined();
  });

  it("本人已死之后的起手行不列", () => {
    const owner = ownerWith([startRow(71.2), startRow(80.5)]);
    (owner as any).deathRecords = [{ timestamp: T0 + 75_000 }];
    const w = windowOf(owner, 70, 92);
    expect(w.ownerCcBarsBegun).toEqual([
      { spellName: "Cyclone", atSeconds: 71 },
    ]);
  });
});
