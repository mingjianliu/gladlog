/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";

import { ensureAnalysisData } from "../../src/data/ensure";
import {
  annotateDefensiveTimings,
  canHelpAnotherUnit,
  castRecovery,
  CD_ROLE_TAGS,
  cdAvailableAt,
  cdRoleTag,
  computePressureWindows,
  detectOverlappedDefensives,
  detectPanicDefensives,
  extractMajorCooldowns,
  findCheaperDefensiveAlternatives,
  getPressureThreshold,
  getUnitHpAtTimestamp,
  GUARDIAN_SPIRIT_SAVE_HEAL_ID,
  guardianSpiritCastCooldownSeconds,
  guardianSpiritSaved,
  IEnemyCDTimelineForTiming,
  IMajorCooldownInfo,
  isHealerSpec,
  isMeleeSpec,
  isPassiveProcCast,
  isSelfOnlyDefensive,
  isTeamHealCD,
  MAJOR_DEFENSIVE_IDS,
  rendersOnCaster,
  specToString,
  THROUGHPUT_EMPOWER_DEFENSIVE_IDS,
} from "../../src/utils/cooldowns";
import { fmtTime } from "../../src/utils/renderGrid";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeCombat,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./testHelpers";

// ─── fmtTime ──────────────────────────────────────────────────────────────────

// 官方技能事实(targeting / schools / abilityEffects)自 2026-08-22 起动态载入
// (见 spellTargetingGenerated.ts 头部:静态 import 会把 230 kB 压进 renderer 主
// chunk)。谓词在数据到位前按空表回答,所以任何**断言这些谓词具体取值**的地方都
// 必须先 await 聚合入口 —— 不 await 也可能碰巧过(微任务先解决),那是时序侥幸。
beforeAll(async () => {
  await ensureAnalysisData();
});

describe("fmtTime", () => {
  it('formats 0 as "0:00"', () => {
    expect(fmtTime(0)).toBe("0:00");
  });

  it('formats 9 as "0:09" (pads seconds)', () => {
    expect(fmtTime(9)).toBe("0:09");
  });

  it('formats 60 as "1:00"', () => {
    expect(fmtTime(60)).toBe("1:00");
  });

  it('formats 90 as "1:30"', () => {
    expect(fmtTime(90)).toBe("1:30");
  });

  it('formats 125 as "2:05"', () => {
    expect(fmtTime(125)).toBe("2:05");
  });

  it('formats 599 as "9:59"', () => {
    expect(fmtTime(599)).toBe("9:59");
  });

  it("formats values over 60 minutes correctly", () => {
    expect(fmtTime(3661)).toBe("61:01");
  });

  it("truncates sub-second fractions", () => {
    // 90.9 → 1:30 (floor of 90s)
    expect(fmtTime(90.9)).toBe("1:30");
  });
});

// ─── specToString ─────────────────────────────────────────────────────────────

describe("specToString", () => {
  it("returns correct names for all Death Knight specs", () => {
    expect(specToString(CombatUnitSpec.DeathKnight_Blood)).toBe(
      "Blood Death Knight",
    );
    expect(specToString(CombatUnitSpec.DeathKnight_Frost)).toBe(
      "Frost Death Knight",
    );
    expect(specToString(CombatUnitSpec.DeathKnight_Unholy)).toBe(
      "Unholy Death Knight",
    );
  });

  it("returns correct name for Havoc Demon Hunter", () => {
    expect(specToString(CombatUnitSpec.DemonHunter_Havoc)).toBe(
      "Havoc Demon Hunter",
    );
  });

  it('returns correct name for Devourer Demon Hunter (fixed from "Devoker" typo)', () => {
    expect(specToString(CombatUnitSpec.DemonHunter_Devourer)).toBe(
      "Devourer Demon Hunter",
    );
  });

  it("returns correct name for Frost Mage", () => {
    expect(specToString(CombatUnitSpec.Mage_Frost)).toBe("Frost Mage");
  });

  it("returns correct names for Druid specs", () => {
    expect(specToString(CombatUnitSpec.Druid_Balance)).toBe("Balance Druid");
    expect(specToString(CombatUnitSpec.Druid_Feral)).toBe("Feral Druid");
    expect(specToString(CombatUnitSpec.Druid_Restoration)).toBe(
      "Restoration Druid",
    );
  });

  it("returns correct names for all Evoker specs", () => {
    expect(specToString(CombatUnitSpec.Evoker_Devastation)).toBe(
      "Devastation Evoker",
    );
    expect(specToString(CombatUnitSpec.Evoker_Preservation)).toBe(
      "Preservation Evoker",
    );
    expect(specToString(CombatUnitSpec.Evoker_Augmentation)).toBe(
      "Augmentation Evoker",
    );
  });

  it('returns "Unknown" for an unrecognized spec value', () => {
    expect(specToString(9999 as unknown as CombatUnitSpec)).toBe("Unknown");
    expect(specToString(CombatUnitSpec.None)).toBe("Unknown");
  });
});

// ─── isHealerSpec ─────────────────────────────────────────────────────────────

describe("isHealerSpec", () => {
  it("returns true for all seven healer specs", () => {
    expect(isHealerSpec(CombatUnitSpec.Druid_Restoration)).toBe(true);
    expect(isHealerSpec(CombatUnitSpec.Monk_Mistweaver)).toBe(true);
    expect(isHealerSpec(CombatUnitSpec.Paladin_Holy)).toBe(true);
    expect(isHealerSpec(CombatUnitSpec.Priest_Discipline)).toBe(true);
    expect(isHealerSpec(CombatUnitSpec.Priest_Holy)).toBe(true);
    expect(isHealerSpec(CombatUnitSpec.Shaman_Restoration)).toBe(true);
    expect(isHealerSpec(CombatUnitSpec.Evoker_Preservation)).toBe(true);
  });

  it("returns false for DPS specs", () => {
    expect(isHealerSpec(CombatUnitSpec.Mage_Frost)).toBe(false);
    expect(isHealerSpec(CombatUnitSpec.Rogue_Assassination)).toBe(false);
    expect(isHealerSpec(CombatUnitSpec.Warrior_Arms)).toBe(false);
    expect(isHealerSpec(CombatUnitSpec.Hunter_BeastMastery)).toBe(false);
    expect(isHealerSpec(CombatUnitSpec.Warlock_Affliction)).toBe(false);
  });

  it("returns false for Feral Druid (not a healer despite being a Druid)", () => {
    expect(isHealerSpec(CombatUnitSpec.Druid_Feral)).toBe(false);
  });

  it("returns false for Balance Druid", () => {
    expect(isHealerSpec(CombatUnitSpec.Druid_Balance)).toBe(false);
  });
});

// ─── isMeleeSpec ─────────────────────────────────────────────────────────────

describe("isMeleeSpec", () => {
  it("returns true for melee DPS specs", () => {
    expect(isMeleeSpec(CombatUnitSpec.Warrior_Arms)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.Warrior_Fury)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.Rogue_Assassination)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.Rogue_Outlaw)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.Rogue_Subtlety)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.DemonHunter_Havoc)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.Druid_Feral)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.Monk_Windwalker)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.Shaman_Enhancement)).toBe(true);
  });

  it("returns true for Death Knight specs", () => {
    expect(isMeleeSpec(CombatUnitSpec.DeathKnight_Frost)).toBe(true);
    expect(isMeleeSpec(CombatUnitSpec.DeathKnight_Unholy)).toBe(true);
  });

  it("returns true for Survival Hunter only — Beast Mastery is ranged (corpus 2026-09-24: median 17.8 yd to its damage target, MM 18.0, SV 8.6)", () => {
    expect(isMeleeSpec(CombatUnitSpec.Hunter_BeastMastery)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Hunter_Survival)).toBe(true);
  });

  it("returns false for ranged/caster DPS", () => {
    expect(isMeleeSpec(CombatUnitSpec.Mage_Frost)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Mage_Fire)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Warlock_Affliction)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Hunter_Marksmanship)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Priest_Shadow)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Shaman_Elemental)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Druid_Balance)).toBe(false);
  });

  it("returns false for healer specs", () => {
    expect(isMeleeSpec(CombatUnitSpec.Priest_Holy)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Druid_Restoration)).toBe(false);
    expect(isMeleeSpec(CombatUnitSpec.Monk_Mistweaver)).toBe(false);
  });
});

// ─── getPressureThreshold ─────────────────────────────────────────────────────

describe("getPressureThreshold", () => {
  it("computes 15% of the observed max HP from advancedActions", () => {
    const unit = makeUnit("player-1", {
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(1000, 0, 0, 500_000) as any],
    });
    expect(getPressureThreshold(unit)).toBeCloseTo(500_000 * 0.15);
  });

  it("uses the maximum maxHp across all advancedActions snapshots", () => {
    const unit = makeUnit("player-1", {
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [
        makeAdvancedAction(1000, 0, 0, 400_000) as any,
        makeAdvancedAction(2000, 0, 0, 620_000) as any, // peak
        makeAdvancedAction(3000, 0, 0, 300_000) as any,
      ],
    });
    expect(getPressureThreshold(unit)).toBeCloseTo(620_000 * 0.15);
  });

  it("falls back to healer constant (70 000) when no advancedActions and spec is a healer", () => {
    const unit = makeUnit("healer", { spec: CombatUnitSpec.Priest_Holy });
    expect(getPressureThreshold(unit)).toBe(70_000);
  });

  it("falls back to tank constant (200 000) when no advancedActions and spec is a tank", () => {
    const unit = makeUnit("tank", { spec: CombatUnitSpec.DeathKnight_Blood });
    expect(getPressureThreshold(unit)).toBe(200_000);
  });

  it("falls back to DPS constant (60 000) for DPS specs with no advancedActions", () => {
    const unit = makeUnit("dps", { spec: CombatUnitSpec.Mage_Frost });
    expect(getPressureThreshold(unit)).toBe(60_000);
  });

  it("falls back to DPS constant for specs with no advancedActions and unknown spec", () => {
    const unit = makeUnit("unknown", { spec: CombatUnitSpec.None });
    expect(getPressureThreshold(unit)).toBe(60_000);
  });
});

// ─── computePressureWindows ───────────────────────────────────────────────────

describe("computePressureWindows", () => {
  const START = 1_000_000;
  const END = START + 300_000;
  const combat = makeCombat(START, END);

  it("returns empty array when no players are supplied", () => {
    const result = computePressureWindows([], combat as any);
    expect(result).toHaveLength(0);
  });

  it("returns empty array for a player with no damage taken", () => {
    const player = makeUnit("player-1");
    const result = computePressureWindows([player], combat as any);
    expect(result).toHaveLength(0);
  });

  it("detects a single damage cluster", () => {
    const burstStart = START + 30_000;
    const player = makeUnit("player-1", {
      spec: CombatUnitSpec.Priest_Holy,
      damageIn: [
        makeDamageEvent(burstStart, 80_000) as any,
        makeDamageEvent(burstStart + 1_000, 80_000) as any,
        makeDamageEvent(burstStart + 2_000, 80_000) as any,
      ],
    });
    const result = computePressureWindows([player], combat as any, 10, 5);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].totalDamage).toBeCloseTo(240_000);
  });

  it("includes correct targetName and targetSpec", () => {
    const burstStart = START + 30_000;
    const player = makeUnit("player-1", {
      name: "AceHealer",
      spec: CombatUnitSpec.Priest_Holy,
      damageIn: [makeDamageEvent(burstStart, 100_000) as any],
    });
    const result = computePressureWindows([player], combat as any, 10, 5);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].targetName).toBe("AceHealer");
    expect(result[0].targetSpec).toBe("Holy Priest");
  });

  it("returns non-overlapping windows ordered by totalDamage descending", () => {
    const burst1 = START + 30_000;
    const burst2 = START + 120_000; // far enough to be non-overlapping in a 10s window
    const player = makeUnit("player-1", {
      spec: CombatUnitSpec.Priest_Holy,
      damageIn: [
        makeDamageEvent(burst1, 200_000) as any,
        makeDamageEvent(burst1 + 1_000, 200_000) as any,
        makeDamageEvent(burst2, 50_000) as any,
        makeDamageEvent(burst2 + 1_000, 50_000) as any,
      ],
    });
    const result = computePressureWindows([player], combat as any, 10, 5);
    expect(result.length).toBeGreaterThanOrEqual(2);
    expect(result[0].totalDamage).toBeGreaterThanOrEqual(result[1].totalDamage);
  });

  it("fromSeconds and toSeconds are relative to match start", () => {
    const burstTs = START + 45_000; // 45s into match
    const player = makeUnit("player-1", {
      damageIn: [makeDamageEvent(burstTs, 100_000) as any],
    });
    const result = computePressureWindows([player], combat as any, 10, 5);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].fromSeconds).toBeCloseTo(45);
    expect(result[0].toSeconds).toBeCloseTo(55); // 45 + 10s window
  });

  it("respects topN limit", () => {
    // 6 distinct bursts, topN=3 → at most 3 results
    const player = makeUnit("player-1", {
      damageIn: [0, 60, 120, 180, 240, 300].map(
        (offSec) => makeDamageEvent(START + offSec * 1_000, 100_000) as any,
      ),
    });
    const result = computePressureWindows([player], combat as any, 10, 3);
    expect(result.length).toBeLessThanOrEqual(3);
  });
});

// ─── annotateDefensiveTimings ─────────────────────────────────────────────────

describe("annotateDefensiveTimings", () => {
  const START = 1_000_000;
  const END = START + 300_000;
  const combat = makeCombat(START, END);

  function makeDefensiveCooldown(castTimeSeconds: number): IMajorCooldownInfo {
    return {
      spellId: "22812", // Barkskin — Defensive tag
      spellName: "Barkskin",
      tag: "Defensive",
      cooldownSeconds: 60,
      maxChargesDetected: 1,
      casts: [{ timeSeconds: castTimeSeconds }],
      availableWindows: [],
      neverUsed: false,
    };
  }

  /** 17a: an external (a spellId on the EXTERNAL_DEFENSIVE_IDS whitelist —
   * Pain Suppression). */
  function makeExternalCooldown(
    castTimeSeconds: number,
    overrides: { targetName?: string; targetHpPct?: number } = {},
  ): IMajorCooldownInfo {
    return {
      spellId: "33206", // Pain Suppression — externalDefensiveSpellIds
      spellName: "Pain Suppression",
      tag: "Defensive",
      cooldownSeconds: 8,
      maxChargesDetected: 1,
      casts: [
        {
          timeSeconds: castTimeSeconds,
          targetName: overrides.targetName,
          targetHpPct: overrides.targetHpPct,
        },
      ],
      availableWindows: [],
      neverUsed: false,
    };
  }

  it("does not annotate Offensive-tagged CDs", () => {
    const offensiveCd: IMajorCooldownInfo = {
      spellId: "190319",
      spellName: "Combustion",
      tag: "Offensive",
      cooldownSeconds: 120,
      maxChargesDetected: 1,
      casts: [{ timeSeconds: 30 }],
      availableWindows: [],
      neverUsed: false,
    };
    const unit = makeUnit("player-1");
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [offensiveCd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBeUndefined();
  });

  it("labels Optimal when cast is inside an aligned burst window", () => {
    const cd = makeDefensiveCooldown(35); // inside window [30, 50]
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [{ fromSeconds: 30, toSeconds: 50 }],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBe("Optimal");
    expect(result[0].casts[0].timingContext).toContain("burst window");
  });

  it("labels Early when cast is 1–5s before a burst window", () => {
    const cd = makeDefensiveCooldown(27); // 3s before burst at 30s
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [{ fromSeconds: 30, toSeconds: 50 }],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBe("Early");
    expect(result[0].casts[0].timingContext).toContain("pre-wall");
  });

  it("does not label Early when cast is >5s before burst window", () => {
    const cd = makeDefensiveCooldown(20); // 10s before burst at 30s — outside PRE_WALL_SECONDS=5
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [{ fromSeconds: 30, toSeconds: 50 }],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    // Should not be Early — fallback to Reactive/Unknown
    expect(result[0].casts[0].timingLabel).not.toBe("Early");
  });

  it("labels Late when cast is 1–8s after burst window ends", () => {
    const cd = makeDefensiveCooldown(56); // 6s after burst ends at 50s
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [{ fromSeconds: 30, toSeconds: 50 }],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBe("Late");
    expect(result[0].casts[0].timingContext).toContain(
      "after burst window ended",
    );
  });

  it("does not label Late when cast is >8s after burst window", () => {
    const cd = makeDefensiveCooldown(60); // 10s after burst ends at 50s — outside LATE_WINDOW=8
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [{ fromSeconds: 30, toSeconds: 50 }],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).not.toBe("Late");
  });

  it("labels Optimal when cast during a single enemy CD window (no aligned burst)", () => {
    const cd = makeDefensiveCooldown(35); // inside single enemy CD window 30–55s
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [],
      players: [
        {
          offensiveCDs: [
            {
              spellName: "Combustion",
              castTimeSeconds: 30,
              buffEndSeconds: 55,
            },
          ],
        },
      ],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBe("Optimal");
    expect(result[0].casts[0].timingContext).toContain("Combustion");
  });

  it("labels Reactive when damage peaks sharply before cast with no burst signal", () => {
    const castTimeSeconds = 60;
    const castMs = START + castTimeSeconds * 1000;

    const cd = makeDefensiveCooldown(castTimeSeconds);
    const damageIn = [
      // 300k in 3s BEFORE cast (> 50k threshold), 5k after — ratio ~60:1 > REACTIVE_RATIO=1.75
      makeDamageEvent(castMs - 2_000, 150_000) as any,
      makeDamageEvent(castMs - 1_000, 150_000) as any,
      makeDamageEvent(castMs + 1_000, 5_000) as any,
    ];
    const unit = makeUnit("player-1", { damageIn });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBe("Reactive");
    expect(result[0].casts[0].timingContext).toContain("before");
  });

  it("labels Unknown when no burst signal and no clear damage pattern", () => {
    const cd = makeDefensiveCooldown(60);
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBe("Unknown");
    expect(result[0].casts[0].timingContext).toContain("no enemy burst");
  });

  // ─── 17a: Unnecessary (the sixth tier) ───────────────────────────────────

  it("Unnecessary: 无爆发对齐 + 目标无尖峰 + 目标高血 → 第六档", () => {
    const targetUnit = makeUnit("ally-1", { name: "Ally", damageIn: [] });
    const localCombat = { ...combat, units: { "ally-1": targetUnit } };
    const cd = makeExternalCooldown(30, {
      targetName: "Ally",
      targetHpPct: 92,
    });
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      localCombat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBe("Unnecessary");
    expect(result[0].casts[0].timingContext).toContain("no pressure");
    // A match with no burst windows: the context must say plainly "there is no
    // window to compare against", never leave it blank or mislead into "it was
    // very close"
    expect(result[0].casts[0].timingContext).toContain(
      "no burst windows this match",
    );
    expect(result[0].casts[0].nearestBurstGapS).toBeUndefined();
  });

  it("Unnecessary 的 timingContext 含最近爆发窗距离(brief 要求:目标名/HP/最近爆发窗距离三者俱全)", () => {
    const targetUnit = makeUnit("ally-1", { name: "Ally", damageIn: [] });
    const localCombat = { ...combat, units: { "ally-1": targetUnit } };
    const cd = makeExternalCooldown(100, {
      targetName: "Ally",
      targetHpPct: 90,
    });
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [
        { fromSeconds: 10, toSeconds: 20 }, // 80s away from 100 — the farther one
        // 20s away from 100 — beyond LATE_WINDOW_SECONDS=8, so stage 1 does not
        // claim it as Late first; this only verifies that the "nearest burst
        // window gap" is computed correctly and written into the context, not
        // the stage 1/2 alignment judgement.
        { fromSeconds: 70, toSeconds: 80 },
      ],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      localCombat as any,
      timeline,
    );
    const cast = result[0]!.casts[0]!;
    expect(cast.timingLabel).toBe("Unnecessary");
    // All three clauses must appear in the same context sentence: target name,
    // HP, and the gap to the nearest burst window
    expect(cast.timingContext).toContain("Ally");
    expect(cast.timingContext).toContain("90% HP");
    expect(cast.timingContext).toContain("20.0s away");
    expect(cast.nearestBurstGapS).toBeCloseTo(20, 1);
  });

  it("三条件各自独立否决:有尖峰→不判;目标 78% 血→不判;窗口边缘(PRE_WALL 内)→仍是 Early", () => {
    // a) the target takes an 80k hit within 3s of the cast — that is not
    //    "no pressure"
    {
      const targetUnit = makeUnit("ally-1", {
        name: "Ally",
        damageIn: [makeDamageEvent(START + 60_000 + 500, 80_000, "ally-1")],
      });
      const localCombat = { ...combat, units: { "ally-1": targetUnit } };
      const cd = makeExternalCooldown(60, {
        targetName: "Ally",
        targetHpPct: 92,
      });
      const unit = makeUnit("player-1", { damageIn: [] });
      const timeline: IEnemyCDTimelineForTiming = {
        alignedBurstWindows: [],
        players: [],
      };
      const result = annotateDefensiveTimings(
        [cd],
        unit,
        localCombat as any,
        timeline,
      );
      expect(result[0].casts[0].timingLabel).not.toBe("Unnecessary");
    }
    // b) the target is at 78% HP — below the UNNECESSARY_TARGET_HP_PCT=80
    //    threshold
    {
      const targetUnit = makeUnit("ally-1", { name: "Ally", damageIn: [] });
      const localCombat = { ...combat, units: { "ally-1": targetUnit } };
      const cd = makeExternalCooldown(60, {
        targetName: "Ally",
        targetHpPct: 78,
      });
      const unit = makeUnit("player-1", { damageIn: [] });
      const timeline: IEnemyCDTimelineForTiming = {
        alignedBurstWindows: [],
        players: [],
      };
      const result = annotateDefensiveTimings(
        [cd],
        unit,
        localCombat as any,
        timeline,
      );
      expect(result[0].casts[0].timingLabel).not.toBe("Unnecessary");
    }
    // c) at the window edge (within PRE_WALL_SECONDS=5) — stage 1 matches
    //    Early first, and the sixth tier must not preempt it
    {
      const targetUnit = makeUnit("ally-1", { name: "Ally", damageIn: [] });
      const localCombat = { ...combat, units: { "ally-1": targetUnit } };
      const cd = makeExternalCooldown(27, {
        targetName: "Ally",
        targetHpPct: 95,
      }); // 3s before burst@30
      const unit = makeUnit("player-1", { damageIn: [] });
      const timeline: IEnemyCDTimelineForTiming = {
        alignedBurstWindows: [{ fromSeconds: 30, toSeconds: 50 }],
        players: [],
      };
      const result = annotateDefensiveTimings(
        [cd],
        unit,
        localCombat as any,
        timeline,
      );
      expect(result[0].casts[0].timingLabel).toBe("Early");
    }
  });

  it("目标不可解析 → 尖峰判定回退施法者 damageIn 且 context 注明", () => {
    const cd = makeExternalCooldown(60, {
      targetName: "Ghost",
      targetHpPct: 90,
    }); // 'Ghost' is not in combat.units
    const unit = makeUnit("player-1", { damageIn: [] }); // no spike on the caster side either → still Unnecessary after the fallback
    const localCombat = { ...combat, units: {} };
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      localCombat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).toBe("Unnecessary");
    expect(result[0].casts[0].timingContext).toContain("caster-side fallback");
  });

  it("非外置(自保墙)不进 Unnecessary 判定(仍走原五档)", () => {
    const cd = makeDefensiveCooldown(60); // Barkskin — not in externalDefensiveSpellIds
    cd.casts[0]!.targetHpPct = 95; // even at high HP the sixth tier must not fire (spellId is not on the whitelist)
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts[0].timingLabel).not.toBe("Unnecessary");
  });

  it("returns the same cooldowns array (mutates in place)", () => {
    const cds: IMajorCooldownInfo[] = [makeDefensiveCooldown(35)];
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [{ fromSeconds: 30, toSeconds: 50 }],
      players: [],
    };
    const result = annotateDefensiveTimings(cds, unit, combat as any, timeline);
    expect(result).toBe(cds); // same reference
  });

  it("handles a CD with no casts (neverUsed)", () => {
    const cd: IMajorCooldownInfo = {
      spellId: "22812",
      spellName: "Barkskin",
      tag: "Defensive",
      cooldownSeconds: 60,
      maxChargesDetected: 1,
      casts: [], // no casts
      availableWindows: [],
      neverUsed: true,
    };
    const unit = makeUnit("player-1", { damageIn: [] });
    const timeline: IEnemyCDTimelineForTiming = {
      alignedBurstWindows: [],
      players: [],
    };
    const result = annotateDefensiveTimings(
      [cd],
      unit,
      combat as any,
      timeline,
    );
    expect(result[0].casts).toHaveLength(0); // nothing to annotate
  });
});

// ─── detectOverlappedDefensives ───────────────────────────────────────────────

describe("detectOverlappedDefensives", () => {
  const START = 1_000_000;
  const combat = { startTime: START };

  // Real spell IDs from MAJOR_DEFENSIVE_IDS (externalOrBigDefensiveSpellIds)
  // An ally-castable major (8 s): a self-only one (Divine Protection 498)
  // sits on its caster whatever unit its cast row names (GH #150)
  const ALLY_WALL = "33206"; // Pain Suppression — 8s duration
  const PAIN_SUPPRESSION = "33206"; // 180s CD, 8s duration
  const BLESSING_OF_SACRIFICE = "6940"; // 120s CD, 12s duration

  it("returns empty array when no friendly spells cast", () => {
    const result = detectOverlappedDefensives(
      [makeUnit("a"), makeUnit("b")],
      combat,
    );
    expect(result).toHaveLength(0);
  });

  it("a self-only defensive logged against a selected ally sits on its caster (GH #150)", () => {
    // codex review of #150: Survival of the Fittest pressed with the priest
    // selected, then the priest's own Pain Suppression — two units, no overlap
    const sotf = makeSpellCastEvent(
      "264735",
      START + 10_000,
      "priest",
      "Priest",
      "hunter",
      "Hunter",
    );
    const ps = makeSpellCastEvent(
      PAIN_SUPPRESSION,
      START + 11_000,
      "priest",
      "Priest",
      "priest",
      "Priest",
    );
    const hunter = makeUnit("hunter", {
      name: "Hunter",
      spec: CombatUnitSpec.Hunter_BeastMastery,
      spellCastEvents: [sotf as any],
    });
    const priest = makeUnit("priest", {
      name: "Priest",
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [ps as any],
    });
    expect(detectOverlappedDefensives([hunter, priest], combat)).toHaveLength(
      0,
    );
  });

  it("a Lifecinders Obsidian Scales copy keeps its ally as the recipient (GH #150)", () => {
    // codex re-review: the copy's aura on the ally is the proof — the ally's
    // own Pain Suppression a second later overlaps it
    const scales = makeSpellCastEvent(
      "363916",
      START + 60_000,
      "mate",
      "Mate",
      "evoker",
      "Evoker",
    );
    const copy = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "363916",
      START + 60_000,
      "evoker",
      "mate",
      "BUFF",
    );
    const ps = makeSpellCastEvent(
      PAIN_SUPPRESSION,
      START + 61_000,
      "mate",
      "Mate",
      "priest",
      "Priest",
    );
    const evoker = makeUnit("evoker", {
      name: "Evoker",
      spec: CombatUnitSpec.Evoker_Preservation,
      spellCastEvents: [scales as any],
    });
    const mate = makeUnit("mate", { name: "Mate", auraEvents: [copy as any] });
    const priest = makeUnit("priest", {
      name: "Priest",
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [ps as any],
    });
    const result = detectOverlappedDefensives([evoker, mate, priest], combat);
    expect(result).toHaveLength(1);
    expect(result[0].targetName).toBe("Mate");
  });

  it("a Lifecinders copy does not take the wall off its caster (GH #150)", () => {
    // codex third pass: Scales with the evoker itself selected, copied to an
    // unpressured ally, the evoker under 100k of damage, then Pain
    // Suppression on the evoker — the overlap is on the evoker, no panic
    const scales = makeSpellCastEvent(
      "363916",
      START + 60_000,
      "evoker",
      "Evoker",
      "evoker",
      "Evoker",
    );
    const copy = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "363916",
      START + 60_000,
      "evoker",
      "mate",
      "BUFF",
    );
    const ps = makeSpellCastEvent(
      PAIN_SUPPRESSION,
      START + 61_000,
      "evoker",
      "Evoker",
      "priest",
      "Priest",
    );
    const evoker = makeUnit("evoker", {
      name: "Evoker",
      spec: CombatUnitSpec.Evoker_Preservation,
      spellCastEvents: [scales as any],
      damageIn: [makeDamageEvent(START + 59_000, 100_000, "evoker") as any],
    });
    const mate = makeUnit("mate", { name: "Mate", auraEvents: [copy as any] });
    const priest = makeUnit("priest", {
      name: "Priest",
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [ps as any],
    });
    const overlaps = detectOverlappedDefensives([evoker, mate, priest], combat);
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0].targetName).toBe("Evoker");
    expect(
      detectPanicDefensives([evoker, mate, priest], [], {
        startTime: START,
      }).filter((p) => p.spellId === "363916"),
    ).toHaveLength(0);
  });

  it("detects an overlap when two different casters use majors within 8s on the same target", () => {
    const targetId = "target-1";
    // Caster-1 at t=10s, Caster-2 at t=13s — gap=3s, Divine Protection duration=8s → overlap=5s
    const cast1 = makeSpellCastEvent(
      ALLY_WALL,
      START + 10_000,
      targetId,
      "Target",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      ALLY_WALL,
      START + 13_000,
      targetId,
      "Target",
      "caster-2",
    );

    const caster1 = makeUnit("caster-1", {
      spec: CombatUnitSpec.Paladin_Holy,
      spellCastEvents: [cast1 as any],
    });
    const caster2 = makeUnit("caster-2", {
      spec: CombatUnitSpec.Paladin_Protection,
      spellCastEvents: [cast2 as any],
    });
    const target = makeUnit(targetId);

    const result = detectOverlappedDefensives(
      [caster1, caster2, target],
      combat,
    );
    expect(result).toHaveLength(1);
    expect(result[0].firstCasterName).toBe("caster-1");
    expect(result[0].secondCasterName).toBe("caster-2");
    expect(result[0].targetUnitId).toBe(targetId);
    expect(result[0].simultaneousSeconds).toBeGreaterThan(0);
  });

  it("reports correct simultaneousSeconds (duration − gap)", () => {
    const targetId = "target-1";
    // Divine Protection: 8s duration, gap = 3s → simultaneous = 5s
    const cast1 = makeSpellCastEvent(
      ALLY_WALL,
      START + 30_000,
      targetId,
      "Target",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      ALLY_WALL,
      START + 33_000,
      targetId,
      "Target",
      "caster-2",
    );

    const result = detectOverlappedDefensives(
      [
        makeUnit("caster-1", { spellCastEvents: [cast1 as any] }),
        makeUnit("caster-2", { spellCastEvents: [cast2 as any] }),
        makeUnit(targetId),
      ],
      combat,
    );
    expect(result[0].simultaneousSeconds).toBeCloseTo(5);
  });

  it("does not flag same-player double cast on same target", () => {
    const targetId = "target-1";
    const cast1 = makeSpellCastEvent(
      ALLY_WALL,
      START + 10_000,
      targetId,
      "Target",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      PAIN_SUPPRESSION,
      START + 12_000,
      targetId,
      "Target",
      "caster-1",
    );

    const caster = makeUnit("caster-1", {
      spellCastEvents: [cast1 as any, cast2 as any],
    });
    const target = makeUnit(targetId);

    const result = detectOverlappedDefensives([caster, target], combat);
    expect(result).toHaveLength(0);
  });

  it("does not flag casts targeting different units", () => {
    const cast1 = makeSpellCastEvent(
      ALLY_WALL,
      START + 10_000,
      "target-1",
      "T1",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      ALLY_WALL,
      START + 12_000,
      "target-2",
      "T2",
      "caster-2",
    );

    const result = detectOverlappedDefensives(
      [
        makeUnit("caster-1", { spellCastEvents: [cast1 as any] }),
        makeUnit("caster-2", { spellCastEvents: [cast2 as any] }),
        makeUnit("target-1"),
        makeUnit("target-2"),
      ],
      combat,
    );
    expect(result).toHaveLength(0);
  });

  it("does not flag casts that are more than 8s apart (gap > duration)", () => {
    const targetId = "target-1";
    // Divine Protection: 8s duration; gap = 9s → no overlap
    const cast1 = makeSpellCastEvent(
      ALLY_WALL,
      START + 10_000,
      targetId,
      "Target",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      ALLY_WALL,
      START + 19_000,
      targetId,
      "Target",
      "caster-2",
    );

    const result = detectOverlappedDefensives(
      [
        makeUnit("caster-1", { spellCastEvents: [cast1 as any] }),
        makeUnit("caster-2", { spellCastEvents: [cast2 as any] }),
        makeUnit(targetId),
      ],
      combat,
    );
    expect(result).toHaveLength(0);
  });

  it("ignores non-major defensive spell IDs not in MAJOR_DEFENSIVE_IDS", () => {
    const targetId = "target-1";
    const NON_MAJOR = "12345"; // not in the list
    const cast1 = makeSpellCastEvent(
      NON_MAJOR,
      START + 10_000,
      targetId,
      "Target",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      NON_MAJOR,
      START + 12_000,
      targetId,
      "Target",
      "caster-2",
    );

    const result = detectOverlappedDefensives(
      [
        makeUnit("caster-1", { spellCastEvents: [cast1 as any] }),
        makeUnit("caster-2", { spellCastEvents: [cast2 as any] }),
        makeUnit(targetId),
      ],
      combat,
    );
    expect(result).toHaveLength(0);
  });

  it("ignores casts whose dest is not a friendly unit", () => {
    const targetId = "enemy-1"; // NOT in the friends list
    const cast = makeSpellCastEvent(
      ALLY_WALL,
      START + 10_000,
      targetId,
      "Enemy",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      ALLY_WALL,
      START + 13_000,
      targetId,
      "Enemy",
      "caster-2",
    );

    const result = detectOverlappedDefensives(
      [
        makeUnit("caster-1", { spellCastEvents: [cast as any] }),
        makeUnit("caster-2", { spellCastEvents: [cast2 as any] }),
        // targetId NOT added to the friends list
      ],
      combat,
    );
    // Dest not in friendlyIds → filtered out
    expect(result).toHaveLength(0);
  });

  it("reports correct timeSeconds (first cast relative to match start)", () => {
    const targetId = "target-1";
    const cast1 = makeSpellCastEvent(
      ALLY_WALL,
      START + 45_000,
      targetId,
      "Target",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      PAIN_SUPPRESSION,
      START + 47_000,
      targetId,
      "Target",
      "caster-2",
    );

    const result = detectOverlappedDefensives(
      [
        makeUnit("caster-1", { spellCastEvents: [cast1 as any] }),
        makeUnit("caster-2", { spellCastEvents: [cast2 as any] }),
        makeUnit(targetId),
      ],
      combat,
    );
    expect(result).toHaveLength(1);
    expect(result[0].timeSeconds).toBeCloseTo(45);
    expect(result[0].secondCastTimeSeconds).toBeCloseTo(47);
  });

  it("uses Blessing of Sacrifice 12s duration when available from spellEffectData", () => {
    const targetId = "target-1";
    // Blessing of Sacrifice: 12s duration. Gap = 7s → simultaneous = 5s (>= MIN=2).
    // Gap must be ≤ MAX_CAST_GAP_FOR_OVERLAP_CHECK_S (8s) for the inner loop to run.
    const cast1 = makeSpellCastEvent(
      BLESSING_OF_SACRIFICE,
      START + 10_000,
      targetId,
      "Target",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      BLESSING_OF_SACRIFICE,
      START + 17_000,
      targetId,
      "Target",
      "caster-2",
    );

    const result = detectOverlappedDefensives(
      [
        makeUnit("caster-1", { spellCastEvents: [cast1 as any] }),
        makeUnit("caster-2", { spellCastEvents: [cast2 as any] }),
        makeUnit(targetId),
      ],
      combat,
    );
    expect(result).toHaveLength(1);
    expect(result[0].simultaneousSeconds).toBeCloseTo(5); // 12 - 7 = 5
  });

  it("detects overlap for 12s duration spell with a 9s gap (exceeding old 8s static gap limit)", () => {
    const targetId = "target-1";
    // Blessing of Sacrifice: 12s duration. Gap = 9s -> overlap = 3s (>= MIN=2).
    const cast1 = makeSpellCastEvent(
      BLESSING_OF_SACRIFICE,
      START + 10_000,
      targetId,
      "Target",
      "caster-1",
    );
    const cast2 = makeSpellCastEvent(
      BLESSING_OF_SACRIFICE,
      START + 19_000,
      targetId,
      "Target",
      "caster-2",
    );

    const result = detectOverlappedDefensives(
      [
        makeUnit("caster-1", { spellCastEvents: [cast1 as any] }),
        makeUnit("caster-2", { spellCastEvents: [cast2 as any] }),
        makeUnit(targetId),
      ],
      combat,
    );
    expect(result).toHaveLength(1);
    expect(result[0].simultaneousSeconds).toBeCloseTo(3); // 12 - 9 = 3
  });

  it("detects overlaps for additional defensives and falls back to caster on empty destUnitId", () => {
    const targetId = "caster-1";
    // Caster-1 casts Dark Pact (self-cast, destUnitId is empty/nil)
    const cast1 = makeSpellCastEvent(
      "108416",
      START + 10_000,
      "0000000000000000",
      "Target",
      "caster-1",
    );
    // Caster-2 (healer) casts Pain Suppression on Caster-1 at t=12s
    const cast2 = makeSpellCastEvent(
      PAIN_SUPPRESSION,
      START + 12_000,
      targetId,
      "Target",
      "caster-2",
    );

    const caster1 = makeUnit("caster-1", {
      spec: CombatUnitSpec.Warlock_Destruction,
      spellCastEvents: [cast1 as any],
    });
    const caster2 = makeUnit("caster-2", {
      spec: CombatUnitSpec.Priest_Holy,
      spellCastEvents: [cast2 as any],
    });

    const result = detectOverlappedDefensives([caster1, caster2], combat);
    expect(result).toHaveLength(1);
    expect(result[0].firstSpellName).toBe("Dark Pact");
    expect(result[0].secondSpellName).toBe("Pain Suppression");
    expect(result[0].targetUnitId).toBe("caster-1");
  });
});

// ─── detectPanicDefensives ────────────────────────────────────────────────────

describe("detectPanicDefensives", () => {
  const START = 1_000_000;
  const combat = { startTime: START };
  // an ally-castable major: a self-only one sits on its caster (GH #150)
  const ALLY_WALL = "33206"; // Pain Suppression, in MAJOR_DEFENSIVE_IDS

  it("returns empty when there are no defensive casts", () => {
    const friends = [makeUnit("player-1")];
    const enemies = [
      makeUnit("enemy-1", { reaction: CombatUnitReaction.Hostile }),
    ];
    expect(detectPanicDefensives(friends, enemies, combat)).toHaveLength(0);
  });

  it("flags a panic press when there is no enemy threat and low damage", () => {
    const targetId = "target-1";
    const castTime = START + 60_000;
    const cast = makeSpellCastEvent(
      ALLY_WALL,
      castTime,
      targetId,
      "Target",
      "player-1",
    );

    const caster = makeUnit("player-1", { spellCastEvents: [cast as any] });
    const target = makeUnit(targetId, {
      spec: CombatUnitSpec.Mage_Frost,
      damageIn: [],
    });
    const enemy = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [],
    });

    const result = detectPanicDefensives([caster, target], [enemy], combat);
    expect(result).toHaveLength(1);
    expect(result[0].spellId).toBe(ALLY_WALL);
    expect(result[0].casterName).toBe("player-1");
    expect(result[0].timeSeconds).toBeCloseTo(60);
  });

  it("does not flag when pre-cast damage exceeds DPS threshold (60k)", () => {
    const targetId = "target-1";
    const castTime = START + 60_000;
    const cast = makeSpellCastEvent(
      ALLY_WALL,
      castTime,
      targetId,
      "Target",
      "player-1",
    );

    const target = makeUnit(targetId, {
      spec: CombatUnitSpec.Mage_Frost,
      damageIn: [makeDamageEvent(castTime - 2_000, 80_000) as any], // 80k > 60k threshold
    });
    const caster = makeUnit("player-1", { spellCastEvents: [cast as any] });
    const enemy = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [],
    });

    expect(
      detectPanicDefensives([caster, target], [enemy], combat),
    ).toHaveLength(0);
  });

  it("does not flag when post-cast damage exceeds threshold (valid pre-wall)", () => {
    const targetId = "target-1";
    const castTime = START + 60_000;
    const cast = makeSpellCastEvent(
      ALLY_WALL,
      castTime,
      targetId,
      "Target",
      "player-1",
    );

    const target = makeUnit(targetId, {
      spec: CombatUnitSpec.Mage_Frost,
      damageIn: [makeDamageEvent(castTime + 2_000, 80_000) as any], // 80k after cast
    });
    const caster = makeUnit("player-1", { spellCastEvents: [cast as any] });
    const enemy = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [],
    });

    expect(
      detectPanicDefensives([caster, target], [enemy], combat),
    ).toHaveLength(0);
  });

  it("does not flag when enemy has an Offensive-tagged self-buff active at cast time", () => {
    const targetId = "target-1";
    const castTime = START + 60_000;
    const cast = makeSpellCastEvent(
      ALLY_WALL,
      castTime,
      targetId,
      "Target",
      "player-1",
    );

    // Enemy has Combustion (190319, buffs_offensive) applied 5s before cast, removed 20s after
    const buffApplied = {
      logLine: {
        event: LogEvent.SPELL_AURA_APPLIED,
        timestamp: castTime - 5_000,
        parameters: [],
      },
      timestamp: castTime - 5_000,
      spellId: "190319",
      spellName: "Combustion",
      srcUnitId: "enemy-1",
      srcUnitName: "Enemy",
      destUnitId: "enemy-1",
      destUnitName: "Enemy",
    };
    const buffRemoved = {
      logLine: {
        event: LogEvent.SPELL_AURA_REMOVED,
        timestamp: castTime + 20_000,
        parameters: [],
      },
      timestamp: castTime + 20_000,
      spellId: "190319",
      spellName: "Combustion",
      srcUnitId: "enemy-1",
      srcUnitName: "Enemy",
      destUnitId: "enemy-1",
      destUnitName: "Enemy",
    };

    const caster = makeUnit("player-1", { spellCastEvents: [cast as any] });
    const target = makeUnit(targetId, {
      spec: CombatUnitSpec.Mage_Frost,
      damageIn: [],
    });
    const enemy = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [buffApplied as any, buffRemoved as any],
    });

    expect(
      detectPanicDefensives([caster, target], [enemy], combat),
    ).toHaveLength(0);
  });

  it("does not flag when enemy offensive CD starts within 2s after cast (pre-wall window)", () => {
    const targetId = "target-1";
    const castTime = START + 60_000;
    const cast = makeSpellCastEvent(
      ALLY_WALL,
      castTime,
      targetId,
      "Target",
      "player-1",
    );

    // Enemy offensive buff applied 1.5s AFTER cast (within ENEMY_BURST_POST_CAST_WINDOW_MS=2s)
    const buffApplied = {
      logLine: {
        event: LogEvent.SPELL_AURA_APPLIED,
        timestamp: castTime + 1_500,
        parameters: [],
      },
      timestamp: castTime + 1_500,
      spellId: "190319", // Combustion → offensive
      spellName: "Combustion",
      srcUnitId: "enemy-1",
      srcUnitName: "Enemy",
      destUnitId: "enemy-1",
      destUnitName: "Enemy",
    };

    const caster = makeUnit("player-1", { spellCastEvents: [cast as any] });
    const target = makeUnit(targetId, {
      spec: CombatUnitSpec.Mage_Frost,
      damageIn: [],
    });
    const enemy = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [buffApplied as any],
    });

    expect(
      detectPanicDefensives([caster, target], [enemy], combat),
    ).toHaveLength(0);
  });

  it("returns results sorted by timeSeconds ascending", () => {
    const targetId = "target-1";
    // Two panic presses: first at 120s, second at 60s → sorted as [60, 120]
    const cast1 = makeSpellCastEvent(
      ALLY_WALL,
      START + 120_000,
      targetId,
      "Target",
      "caster-a",
    );
    const cast2 = makeSpellCastEvent(
      ALLY_WALL,
      START + 60_000,
      targetId,
      "Target",
      "caster-b",
    );

    const casterA = makeUnit("caster-a", { spellCastEvents: [cast1 as any] });
    const casterB = makeUnit("caster-b", { spellCastEvents: [cast2 as any] });
    const target = makeUnit(targetId, {
      spec: CombatUnitSpec.Mage_Frost,
      damageIn: [],
    });
    const enemy = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [],
    });

    const result = detectPanicDefensives(
      [casterA, casterB, target],
      [enemy],
      combat,
    );
    if (result.length >= 2) {
      expect(result[0].timeSeconds).toBeLessThanOrEqual(result[1].timeSeconds);
    }
  });

  it("uses higher threshold for healer target (35k, not DPS 60k)", () => {
    const targetId = "healer-target";
    const castTime = START + 60_000;
    const cast = makeSpellCastEvent(
      ALLY_WALL,
      castTime,
      targetId,
      "HealerTarget",
      "player-1",
    );

    // 80k pre-cast damage — above healer threshold (70k)
    const target = makeUnit(targetId, {
      spec: CombatUnitSpec.Priest_Holy, // healer → threshold = 70k
      damageIn: [makeDamageEvent(castTime - 1_000, 80_000) as any],
    });
    const caster = makeUnit("player-1", { spellCastEvents: [cast as any] });
    const enemy = makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [],
    });

    // 80k > 70k healer threshold → not a panic
    expect(
      detectPanicDefensives([caster, target], [enemy], combat),
    ).toHaveLength(0);
  });
});

// ─── extractMajorCooldowns ────────────────────────────────────────────────────

describe("extractMajorCooldowns", () => {
  const T0 = 1_000_000; // match start ms
  const T_END = 1_180_000; // match end ms (3 min)

  function makeCombatFull(units: Record<string, ReturnType<typeof makeUnit>>) {
    return {
      startTime: T0,
      endTime: T_END,
      units,
    } as unknown as import("@gladlog/parser-compat").AtomicArenaCombat;
  }

  it("includes Avenging Crusader (216331) for Holy Paladin who cast it", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Holy,
      spellCastEvents: [makeSpellCastEvent("216331", T0 + 30_000, "enemy-1")],
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    const ac = cds.find((c) => c.spellId === "216331");
    expect(ac).toBeDefined();
    expect(ac?.casts).toHaveLength(1);
    expect(ac?.casts[0].timeSeconds).toBeCloseTo(30, 1);
  });

  it("PvP 天赋替换:选灼热凝视(410126)→ Blinding Light 两个 id 都不入账", () => {
    // 115750 = the cast id (the dynamic-discovery path): putting it into
    // pvpTalents takes the "selected counts as available" branch, which
    // PVP_TALENT_REPLACES must block; 105421 = the aura id from the static
    // table.
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Holy,
      spellCastEvents: [],
      info: {
        talents: [],
        pvpTalents: ["410126", "115750"],
      } as unknown as ReturnType<typeof makeUnit>["info"],
    });
    const combat = makeCombatFull({ "player-1": owner });
    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellName === "Blinding Light")).toBeUndefined();
  });

  it("does not include Avenging Crusader for Retribution Paladin", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
      spellCastEvents: [],
      info: { talents: [], pvpTalents: [] } as unknown as ReturnType<
        typeof makeUnit
      >["info"],
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "216331")).toBeUndefined();
  });

  it("does not include Avenging Crusader for Retribution Paladin without COMBATANT_INFO", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
      spellCastEvents: [],
      // info omitted → hasCombatantInfo = false; SPEC_EXCLUSIVE_SPELLS is the only guard
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "216331")).toBeUndefined();
  });

  it("includes Aura Mastery (31821) for Holy Paladin who cast it", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Holy,
      spellCastEvents: [makeSpellCastEvent("31821", T0 + 60_000, "player-1")],
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "31821")).toBeDefined();
  });

  it("lets a cast override SPEC_EXCLUSIVE_SPELLS — casting it proves the player has it (W1g)", () => {
    // The table is a hand list and rots (13 stale rows on 2026-09-26: a
    // Windwalker's Fortifying Brew, a Retribution's Blessing of Sacrifice…);
    // a cast is ground truth, so it wins over the row.
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
      spellCastEvents: [makeSpellCastEvent("31821", T0 + 60_000, "player-1")],
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "31821")).toBeDefined();
  });

  it("keeps a table-excluded spell out without evidence (no cast, not talented)", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
      spellCastEvents: [],
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "31821")).toBeUndefined();
  });

  it("admits a Windwalker's Fortifying Brew (the stale Brewmaster-only row, W1g)", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Monk,
      spec: CombatUnitSpec.Monk_Windwalker,
      spellCastEvents: [makeSpellCastEvent("115203", T0 + 60_000, "player-1")],
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "115203")?.tag).toBe("Defensive");
  });

  it("includes Ardent Defender (31850) for Protection Paladin who cast it", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Protection,
      spellCastEvents: [makeSpellCastEvent("31850", T0 + 45_000, "player-1")],
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "31850")).toBeDefined();
  });

  it("includes Guardian Spirit (47788) for Priest Holy who cast it", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      spellCastEvents: [makeSpellCastEvent("47788", T0 + 30_000, "friendly-1")],
    });
    const combat = makeCombatFull({ "player-1": owner });
    const cds = extractMajorCooldowns(owner, combat);
    const gs = cds.find((c) => c.spellId === "47788");
    expect(gs).toBeDefined();
    expect(gs?.spellName).toBe("Guardian Spirit");
    expect(gs?.cooldownSeconds).toBe(180);
  });

  it("does NOT include Guardian Spirit for Priest Discipline without evidence (SPEC_EXCLUSIVE guard)", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      // No cast: a cast would prove ownership and override the row (W1g).
      spellCastEvents: [],
    });
    const combat = makeCombatFull({ "player-1": owner });
    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "47788")).toBeUndefined();
  });

  it("includes Divine Hymn (64843) for Priest Holy who cast it", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      spellCastEvents: [makeSpellCastEvent("64843", T0 + 45_000, "player-1")],
    });
    const combat = makeCombatFull({ "player-1": owner });
    const cds = extractMajorCooldowns(owner, combat);
    const dh = cds.find((c) => c.spellId === "64843");
    expect(dh).toBeDefined();
    expect(dh?.spellName).toBe("Divine Hymn");
    expect(dh?.cooldownSeconds).toBe(180);
  });

  it("does NOT include Divine Hymn for Priest Discipline without evidence (SPEC_EXCLUSIVE guard)", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      // No cast: a cast would prove ownership and override the row (W1g).
      spellCastEvents: [],
    });
    const combat = makeCombatFull({ "player-1": owner });
    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "64843")).toBeUndefined();
  });

  it("includes Tranquility (740) for Druid Restoration who cast it", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Restoration,
      spellCastEvents: [makeSpellCastEvent("740", T0 + 60_000, "player-1")],
    });
    const combat = makeCombatFull({ "player-1": owner });
    const cds = extractMajorCooldowns(owner, combat);
    const tranq = cds.find((c) => c.spellId === "740");
    expect(tranq).toBeDefined();
    expect(tranq?.spellName).toBe("Tranquility");
    expect(tranq?.cooldownSeconds).toBe(180);
  });

  it("does NOT include Tranquility for Druid Balance without evidence (SPEC_EXCLUSIVE guard)", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Balance,
      // No cast: a cast would prove ownership and override the row (W1g).
      spellCastEvents: [],
    });
    const combat = makeCombatFull({ "player-1": owner });
    const cds = extractMajorCooldowns(owner, combat);
    expect(cds.find((c) => c.spellId === "740")).toBeUndefined();
  });

  it("Empower Rune Weapon is not on a Frost Death Knight's ledger, talented and cast or not (triage kick-eaten F-K2: neither the catalog nor talent discovery admits it)", () => {
    // talent node 76096 / entry 96225 = Empower Rune Weapon 47568 (active);
    // 101929 / 125874 = Pillar of Frost 51271, the control that stays
    const ERW_TALENT = { id1: 76096, id2: 96225, count: 1 };
    const PILLAR_TALENT = { id1: 101929, id2: 125874, count: 1 };
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.DeathKnight,
      spec: CombatUnitSpec.DeathKnight_Frost,
      info: { talents: [ERW_TALENT, PILLAR_TALENT], pvpTalents: [] } as never,
      spellCastEvents: [
        makeSpellCastEvent(
          "47568",
          T0 + 10_000,
          "player-1",
          "Target",
          "player-1",
          "Empower Rune Weapon",
        ),
        makeSpellCastEvent(
          "51271",
          T0 + 12_000,
          "player-1",
          "Target",
          "player-1",
          "Pillar of Frost",
        ),
      ],
    });
    const combat = makeCombatFull({ "player-1": owner });
    const ids = extractMajorCooldowns(owner, combat).map((c) => c.spellId);
    expect(ids).toContain("51271");
    expect(ids).not.toContain("47568");
  });

  it("B102: deduplicates consecutive casts of the same major cooldown within 2 seconds", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.DeathKnight,
      spec: CombatUnitSpec.DeathKnight_Frost,
      spellCastEvents: [
        makeSpellCastEvent(
          "51271",
          T0 + 10_000,
          "player-1",
          "Target",
          "player-1",
          "Pillar of Frost",
        ), // Manual cast
        makeSpellCastEvent(
          "51271",
          T0 + 10_500,
          "player-1",
          "Target",
          "player-1",
          "Pillar of Frost",
        ), // Duplicate at +0.5s
        makeSpellCastEvent(
          "51271",
          T0 + 11_500,
          "player-1",
          "Target",
          "player-1",
          "Pillar of Frost",
        ), // Duplicate at +1.5s
        makeSpellCastEvent(
          "51271",
          T0 + 30_000,
          "player-1",
          "Target",
          "player-1",
          "Pillar of Frost",
        ), // Separate cast > 2s
      ] as any,
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    const pillar = cds.find((c) => c.spellId === "51271");
    expect(pillar).toBeDefined();
    expect(pillar?.casts).toHaveLength(2); // Should only keep 10s and 30s
    expect(pillar?.casts[0].timeSeconds).toBe(10);
    expect(pillar?.casts[1].timeSeconds).toBe(30);
  });

  it("B102: filters out casts that match the PASSIVE_SPELL_BLOCKLIST", () => {
    const owner = makeUnit("player-1", {
      class: CombatUnitClass.DeathKnight,
      spec: CombatUnitSpec.DeathKnight_Frost,
      spellCastEvents: [
        makeSpellCastEvent(
          "51271",
          T0 + 10_000,
          "player-1",
          "Target",
          "player-1",
          "Player",
          0,
          "Divine Purpose",
        ),
      ] as any,
    });
    const combat = makeCombatFull({ "player-1": owner });

    const cds = extractMajorCooldowns(owner, combat);
    const pillar = cds.find((c) => c.spellId === "51271");
    expect(pillar).toBeDefined();
    expect(pillar?.casts).toHaveLength(0); // Filtered out by name
  });

  describe("isPassiveProcCast (2026-09-11: id-keyed passive procs)", () => {
    it("matches on spell id, so a non-English log filters the same as an English one", () => {
      // The whole point of the change: the blocklist used to hold English
      // NAMES and compare them with the raw log's localized spellName. On 300
      // S2 archive logs, 844 of Reclamation's 3,604 casts (23.4%) are logged
      // as 回收复用 / Rückgewinnung and used to sail straight through.
      expect(
        isPassiveProcCast({ spellId: "415388", spellName: "回收复用" }),
      ).toBe(true);
      expect(
        isPassiveProcCast({ spellId: "415388", spellName: "Rückgewinnung" }),
      ).toBe(true);
      expect(
        isPassiveProcCast({ spellId: "415388", spellName: "Reclamation" }),
      ).toBe(true);
    });

    it("keeps the English-name fallback for procs whose id is not pinned", () => {
      expect(
        isPassiveProcCast({ spellId: "47568", spellName: "Divine Purpose" }),
      ).toBe(true);
      // …and documents what the fallback still cannot do: an unpinned proc on
      // a localized client. Pin its id (with corpus evidence) to fix that one.
      expect(
        isPassiveProcCast({ spellId: "47568", spellName: "神圣目的" }),
      ).toBe(false);
    });

    it("leaves a real press alone", () => {
      expect(
        isPassiveProcCast({ spellId: "47788", spellName: "Guardian Spirit" }),
      ).toBe(false);
    });
  });

  describe("Guardian Angel is outcome-conditional (2026-09-11)", () => {
    const priest = (healOut: any[]) => ({ healOut }) as any;

    it("guardianSpiritSaved only fires for the save heal inside the window", () => {
      const saved = priest([
        { spellId: GUARDIAN_SPIRIT_SAVE_HEAL_ID, timestamp: T0 + 12_000 },
      ]);
      expect(guardianSpiritSaved(saved, 5, T0)).toBe(true);
      // 15s window (12s buff + 3s slack): a heal long after the buff expired
      // belongs to a later press, not this one.
      expect(guardianSpiritSaved(saved, 5, T0 - 10_000)).toBe(false);
      // A normal heal is not evidence of a save.
      expect(
        guardianSpiritSaved(
          priest([{ spellId: "2061", timestamp: T0 + 6_000 }]),
          5,
          T0,
        ),
      ).toBe(false);
    });

    it("cdAvailableAt honours a per-cast cooldown override", () => {
      const fast = {
        casts: [{ timeSeconds: 10 }],
        cooldownSeconds: 60,
        neverUsed: false,
        charges: 1,
      };
      expect(cdAvailableAt(fast, 71)).toBe(true);
      expect(cdAvailableAt(fast, 40)).toBe(false);
      // The press that actually saved someone keeps the official 180s.
      const slow = {
        ...fast,
        casts: [{ timeSeconds: 10, cooldownSecondsOverride: 180 }],
      };
      expect(cdAvailableAt(slow, 71)).toBe(false);
      expect(cdAvailableAt(slow, 191)).toBe(true);
    });

    // Reliability audit C4 (2026-09-25): the expired press comes back 60 s
    // after the BUFF ended (less the measured 1 s logging lag), not 60 s
    // after the press.
    describe("the expired branch counts from the buff's end", () => {
      const removed = (src: string, tMs: number) => ({
        auraEvents: [
          {
            spellId: "47788",
            srcUnitId: src,
            timestamp: tMs,
            logLine: { event: LogEvent.SPELL_AURA_REMOVED },
          },
        ],
      });
      const gs = (healOut: any[], units: any[]) =>
        guardianSpiritCastCooldownSeconds(
          { id: "priest", healOut, auraEvents: [] } as any,
          units,
          10,
          T0,
          180,
          60,
        );

      it("buff removed 4 s after the press → 4 − 1 + 60 = 63", () => {
        expect(gs([], [removed("priest", T0 + 14_000)])).toBe(63);
      });
      it("no removal logged → the full buff duration − 1 + 60", () => {
        // no COMBATANT_INFO → the typical caster's 12 s (10 + Foreseen
        // Circumstances, spellEffectOverrides)
        expect(gs([], [])).toBe(71);
      });
      it("another priest's removal, or one before the press, is not this buff's end", () => {
        expect(
          gs(
            [],
            [removed("other", T0 + 12_000), removed("priest", T0 + 9_000)],
          ),
        ).toBe(71);
      });
      // T282 (audit-1215 19-a8512cca r1 D1): a Divine Hymn copy on the priest
      // removed 2.7 s after a press on an ally is not the pressed buff's end
      it("only the press's target's removal ends the buff", () => {
        const onUnit = (unitId: string, tMs: number) => ({
          id: unitId,
          auraEvents: [
            {
              spellId: "47788",
              srcUnitId: "priest",
              destUnitId: unitId,
              timestamp: tMs,
              logLine: { event: LogEvent.SPELL_AURA_REMOVED },
            },
          ],
        });
        const priest = {
          id: "priest",
          healOut: [],
          auraEvents: [],
          spellCastEvents: [
            {
              spellId: "47788",
              destUnitId: "ally",
              logLine: {
                event: LogEvent.SPELL_CAST_SUCCESS,
                timestamp: T0 + 10_000,
              },
            },
          ],
        } as unknown as Parameters<typeof guardianSpiritCastCooldownSeconds>[0];
        const units = [
          onUnit("priest", T0 + 12_700),
          onUnit("ally", T0 + 21_000),
        ] as unknown as Parameters<typeof guardianSpiritCastCooldownSeconds>[1];
        // the ally's buff ran 11 s: 11 − 1 + 60
        expect(
          guardianSpiritCastCooldownSeconds(priest, units, 10, T0, 180, 60),
        ).toBe(70);
        // no press row → any unit's removal still counts (2.7 − 1 + 60)
        expect(
          guardianSpiritCastCooldownSeconds(
            { ...priest, spellCastEvents: [] },
            units,
            10,
            T0,
            180,
            60,
          ),
        ).toBeCloseTo(61.7, 5);
      });
      it("the saved press keeps the official 180", () => {
        expect(
          gs(
            [{ spellId: GUARDIAN_SPIRIT_SAVE_HEAL_ID, timestamp: T0 + 13_000 }],
            [removed("priest", T0 + 13_000)],
          ),
        ).toBe(180);
      });
      it("castRecovery prices a raw press by the ledger cast it merged into", () => {
        const cd = {
          cooldownSeconds: 60,
          casts: [{ timeSeconds: 10, cooldownSecondsOverride: 64 }],
        };
        expect(castRecovery(cd, 10)).toEqual({
          fromSeconds: 10,
          cooldownSeconds: 64,
        });
        // same 2 s cluster: the override counts from the merged cast's own time
        expect(castRecovery(cd, 11.5)).toEqual({
          fromSeconds: 10,
          cooldownSeconds: 64,
        });
        expect(castRecovery(cd, 13)).toEqual({
          fromSeconds: 13,
          cooldownSeconds: 60,
        }); // not that cast
      });
    });
  });

  describe("getUnitHpAtTimestamp (optimized with binary search)", () => {
    const advancedActions = (
      [
        {
          ...makeAdvancedAction(1000, 0, 0, 1000, 100),
          advancedActorId: "player-1",
        }, // HP 10%
        {
          ...makeAdvancedAction(2000, 0, 0, 1000, 500),
          advancedActorId: "player-1",
        }, // HP 50%
        {
          ...makeAdvancedAction(3000, 0, 0, 1000, 200),
          advancedActorId: "player-1",
        }, // HP 20%
        {
          ...makeAdvancedAction(4000, 0, 0, 1000, 800),
          advancedActorId: "player-1",
        }, // HP 80%
      ] as any[]
    ).sort((a, b) => a.logLine.timestamp - b.logLine.timestamp); // Ensure sorted for binary search

    const unit = makeUnit("player-1", { advancedActions });

    it("should find the exact HP at a given timestamp", () => {
      expect(getUnitHpAtTimestamp(unit, 2000)).toBe(50);
    });

    it("should find the closest HP before the timestamp", () => {
      // Target 2100, closest is 2000
      expect(getUnitHpAtTimestamp(unit, 2100)).toBe(50);
    });

    it("fact2: the last reading at or before the timestamp, not a nearer one after it", () => {
      // Target 2900: 3000 is nearer, but the state at 2900 is the 2000 reading
      expect(getUnitHpAtTimestamp(unit, 2900)).toBe(50);
    });

    it("should handle timestamp before the first action", () => {
      expect(getUnitHpAtTimestamp(unit, 500)).toBe(10);
    });

    it("should handle timestamp after the last action", () => {
      expect(getUnitHpAtTimestamp(unit, 4500)).toBe(80);
    });

    it("should return null if no advancedActions are present", () => {
      const emptyUnit = makeUnit("player-empty", { advancedActions: [] });
      expect(getUnitHpAtTimestamp(emptyUnit, 2000)).toBeNull();
    });

    it("should respect maxDtMs and return null if no close action", () => {
      // Target 1500, closest is 1000. Diff = 500. maxDtMs = 200
      expect(getUnitHpAtTimestamp(unit, 1500, 200)).toBeNull();
    });

    it("should find closest within maxDtMs", () => {
      // Target 1500, closest is 1000. Diff = 500. maxDtMs = 600
      expect(getUnitHpAtTimestamp(unit, 1500, 600)).toBe(10);
    });
  });
});

describe("findCheaperDefensiveAlternatives (review C2)", () => {
  function makeCD(over: Partial<IMajorCooldownInfo>): IMajorCooldownInfo {
    return {
      spellId: "0",
      spellName: "X",
      tag: "Defensive",
      cooldownSeconds: 100,
      maxChargesDetected: 1,
      casts: [],
      availableWindows: [
        { fromSeconds: 0, toSeconds: 600, durationSeconds: 600 },
      ],
      neverUsed: false,
      isThroughput: false,
      ...over,
    };
  }

  const painSupp = makeCD({
    spellId: "33206",
    spellName: "Pain Suppression",
    cooldownSeconds: 180,
  });
  // Power Infusion is tagged [Defensive, Offensive] — a throughput CD, not a survival tool.
  const powerInfusion = makeCD({
    spellId: "10060",
    spellName: "Power Infusion",
    cooldownSeconds: 120,
    isThroughput: true,
  });
  const desperatePrayer = makeCD({
    spellId: "19236",
    spellName: "Desperate Prayer",
    cooldownSeconds: 90,
  });

  it("excludes throughput cooldowns (Power Infusion) from the cheaper list", () => {
    const result = findCheaperDefensiveAlternatives(
      painSupp,
      [painSupp, powerInfusion, desperatePrayer],
      60,
    );
    expect(result).toContain("Desperate Prayer");
    expect(result).not.toContain("Power Infusion");
  });

  it("excludes the cast itself and anything not cheaper (longer/equal CD)", () => {
    const result = findCheaperDefensiveAlternatives(
      painSupp,
      [painSupp, desperatePrayer],
      60,
    );
    expect(result).toEqual(["Desperate Prayer"]);
  });

  it("only includes tools available at the cast time", () => {
    const onCd = makeCD({
      spellId: "47788",
      spellName: "Guardian Spirit",
      cooldownSeconds: 60,
      availableWindows: [],
    });
    const result = findCheaperDefensiveAlternatives(
      painSupp,
      [painSupp, onCd, desperatePrayer],
      60,
    );
    expect(result).toEqual(["Desperate Prayer"]);
  });

  it('excludes mobility/dispel/utility "defensives" that cannot substitute for a survival CD (B138)', () => {
    // These carry a Defensive tag and a shorter CD, but none mitigate damage or heal.
    const spiritWalk = makeCD({
      spellId: "58875",
      spellName: "Spirit Walk",
      cooldownSeconds: 60,
    });
    const cauterizing = makeCD({
      spellId: "374251",
      spellName: "Cauterizing Flame",
      cooldownSeconds: 60,
    });
    const rescue = makeCD({
      spellId: "370665",
      spellName: "Rescue",
      cooldownSeconds: 60,
    });
    const grounding = makeCD({
      spellId: "204336",
      spellName: "Grounding Totem",
      cooldownSeconds: 30,
    });
    const result = findCheaperDefensiveAlternatives(
      painSupp,
      [painSupp, spiritWalk, cauterizing, rescue, grounding, desperatePrayer],
      60,
    );
    expect(result).toEqual(["Desperate Prayer"]); // only the real self-heal survives
    expect(result).not.toContain("Spirit Walk");
    expect(result).not.toContain("Cauterizing Flame");
    expect(result).not.toContain("Rescue");
    expect(result).not.toContain("Grounding Totem");
  });

  // H11: when the annotated cast was an external thrown on a teammate (e.g. Ironbark on an
  // ally), only suggest cheaper alternatives that can themselves target a teammate. Self-only
  // tools (e.g. Barkskin) cannot help the teammate and must not be suggested.
  describe("castTargetIsTeammate option (H11)", () => {
    // Ironbark — present in spellIdLists.json externalDefensiveSpellIds (can target a teammate).
    const ironbark = makeCD({
      spellId: "102342",
      spellName: "Ironbark",
      cooldownSeconds: 60,
    });
    // Barkskin — self-only, NOT in externalDefensiveSpellIds.
    const barkskin = makeCD({
      spellId: "22812",
      spellName: "Barkskin",
      cooldownSeconds: 60,
    });
    const longCast = makeCD({
      spellId: "710",
      spellName: "Tranquility",
      cooldownSeconds: 180,
    });

    // GH #36 item 4: the teammate-reach predicate is canHelpAnotherUnit (official
    // targeting), so an unlisted team heal is a legitimate cheaper alternative for
    // an external thrown on an ally, while a self-only tool still is not.
    it("suggests an officially ally-reaching team heal (Revival) for a teammate cast even though it is not in externalDefensiveSpellIds", () => {
      const revival = makeCD({
        spellId: "115310",
        spellName: "Revival",
        cooldownSeconds: 120,
      });
      const bigExternal = makeCD({
        spellId: "116849",
        spellName: "Life Cocoon",
        cooldownSeconds: 180,
      });
      const result = findCheaperDefensiveAlternatives(
        bigExternal,
        [bigExternal, revival, barkskin],
        60,
        { castTargetIsTeammate: true },
      );
      expect(result).toEqual(["Revival"]);
    });

    it("only returns externals when castTargetIsTeammate is true", () => {
      const result = findCheaperDefensiveAlternatives(
        longCast,
        [longCast, ironbark, barkskin],
        60,
        {
          castTargetIsTeammate: true,
        },
      );
      expect(result).toEqual(["Ironbark"]);
      expect(result).not.toContain("Barkskin");
    });

    it("returns both externals and self-only tools when castTargetIsTeammate is omitted", () => {
      const result = findCheaperDefensiveAlternatives(
        longCast,
        [longCast, ironbark, barkskin],
        60,
      );
      expect(result).toEqual(expect.arrayContaining(["Ironbark", "Barkskin"]));
      expect(result).toHaveLength(2);
    });

    it("returns both externals and self-only tools when castTargetIsTeammate is false", () => {
      const result = findCheaperDefensiveAlternatives(
        longCast,
        [longCast, ironbark, barkskin],
        60,
        {
          castTargetIsTeammate: false,
        },
      );
      expect(result).toEqual(expect.arrayContaining(["Ironbark", "Barkskin"]));
      expect(result).toHaveLength(2);
    });
  });

  // #10 T5 follow-up (a High-severity finding from the agy flash review,
  // verified and fixed): Blessing of
  // Sacrifice redirects damage FROM target TO caster — self-cast (target ===
  // caster) is a mechanical no-op. Only excluded in a self-cast context;
  // a real teammate-cast context (castTargetIsTeammate: true) is unaffected.
  describe("SELF_CAST_NOOP_EXTERNAL_IDS (#10 T5 follow-up)", () => {
    const divineShield = makeCD({
      spellId: "642",
      spellName: "Divine Shield",
      cooldownSeconds: 300,
    });
    const blessingOfSacrifice = makeCD({
      spellId: "6940",
      spellName: "Blessing of Sacrifice",
      cooldownSeconds: 120,
    });

    it("excludes Blessing of Sacrifice when the annotated context is self-cast (opts omitted)", () => {
      const result = findCheaperDefensiveAlternatives(
        divineShield,
        [divineShield, blessingOfSacrifice],
        60,
      );
      expect(result).not.toContain("Blessing of Sacrifice");
    });

    it("excludes Blessing of Sacrifice when castTargetIsTeammate is explicitly false", () => {
      const result = findCheaperDefensiveAlternatives(
        divineShield,
        [divineShield, blessingOfSacrifice],
        60,
        { castTargetIsTeammate: false },
      );
      expect(result).not.toContain("Blessing of Sacrifice");
    });

    it("still suggests Blessing of Sacrifice when the cast actually targeted a teammate", () => {
      const result = findCheaperDefensiveAlternatives(
        divineShield,
        [divineShield, blessingOfSacrifice],
        60,
        { castTargetIsTeammate: true },
      );
      expect(result).toContain("Blessing of Sacrifice");
    });
  });

  describe("isTeamHealCD (B136)", () => {
    it("classifies team-wide healing CDs so the timeline shows lowest-ally HP, not caster self-HP", () => {
      // one per healer spec that has such a CD
      expect(isTeamHealCD("64843")).toBe(true); // Divine Hymn — Holy Priest
      expect(isTeamHealCD("115310")).toBe(true); // Revival — Mistweaver
      expect(isTeamHealCD("363534")).toBe(true); // Rewind — Preservation Evoker
      expect(isTeamHealCD("359816")).toBe(true); // Dream Flight — Preservation Evoker
      expect(isTeamHealCD("388615")).toBe(true); // Restoral — Mistweaver
      expect(isTeamHealCD("325197")).toBe(true); // Invoke Chi-Ji — Mistweaver
      expect(isTeamHealCD("740")).toBe(true); // Tranquility — Restoration Druid
      expect(isTeamHealCD("108280")).toBe(true); // Healing Tide Totem — Restoration Shaman
    });

    it("does NOT classify self-oriented or defensive CDs as team heals", () => {
      // Emerald Communion 370960 moved IN on 2026-09-30 (user ruling A9-1:
      // its overheal lands on an ally as 370984 — A9-EVIDENCE §1)
      expect(isTeamHealCD("370960")).toBe(true);
      expect(isTeamHealCD("642")).toBe(false); // Divine Shield — self defensive
      expect(isTeamHealCD("")).toBe(false);
    });
  });
});

// ─── canHelpAnotherUnit (GH #28) ─────────────────────────────────────────────

describe("canHelpAnotherUnit", () => {
  // 用户报的原话:「我玩牧师,绝望祷言全场没用,然后我队友生命垂危的时候我应该
  // 用 —— 这技能只能给自己加血。」这个谓词就是那句话的机制化:按下去能不能帮到
  // 施法者以外的人。它是 #25-1(SELF_CAST_NOOP_EXTERNAL_IDS,「外放技能救不了
  // 自己」)的镜像。
  it("自保技能救不了队友", () => {
    expect(canHelpAnotherUnit("19236")).toBe(false); // 绝望祷言 —— 用户报的那条
    expect(canHelpAnotherUnit("642")).toBe(false); // 圣盾术
    expect(canHelpAnotherUnit("22812")).toBe(false); // 树皮
    expect(canHelpAnotherUnit("363916")).toBe(false); // 黑曜石鳞甲
    expect(canHelpAnotherUnit("498")).toBe(false); // 圣佑术
  });

  it("能作用到队友的防御 CD 照常通过 —— 含手工外放表没登记的三条", () => {
    expect(canHelpAnotherUnit("33206")).toBe(true); // 苦修(指定队友)
    expect(canHelpAnotherUnit("62618")).toBe(true); // 真言术:壁垒(区域)
    expect(canHelpAnotherUnit("97462")).toBe(true); // 集结呐喊(团队)
    expect(canHelpAnotherUnit("740")).toBe(true); // 宁静
    expect(canHelpAnotherUnit("64843")).toBe(true); // 神圣赞美诗
    expect(canHelpAnotherUnit("31821")).toBe(true); // 光环大师
  });

  it("控制/进攻 CD 不归这道门管 —— 「你屯着变形术没救队友」是成立的教练意见", () => {
    expect(canHelpAnotherUnit("115078")).toBe(true); // 定身术(武僧)
    expect(canHelpAnotherUnit("119381")).toBe(true); // 扫堂腿
    expect(canHelpAnotherUnit("8122")).toBe(true); // 心灵尖啸
    expect(canHelpAnotherUnit("31884")).toBe(true); // 复仇之怒(进攻)
  });

  it("被标成 Defensive 的自身产出增益(神圣显灵)要放行 —— 它提高的是你给队友的治疗", () => {
    expect(THROUGHPUT_EMPOWER_DEFENSIVE_IDS.has("200183")).toBe(true);
    expect(canHelpAnotherUnit("200183")).toBe(true);
  });
});

// ─── isSelfOnlyDefensive (B112/B127) ──────────────────────────────────────────

describe("isSelfOnlyDefensive", () => {
  // Self-only big defensives: present in MAJOR_DEFENSIVE_IDS but NOT ally-castable.
  const BARKSKIN = "22812";
  const DIVINE_SHIELD = "642";
  const ICE_BLOCK = "45438";
  // External (ally-castable) big defensives: present in BOTH sets → not self-only.
  const PAIN_SUPPRESSION = "33206";
  const IRONBARK = "102342";
  const BLESSING_OF_SACRIFICE = "6940";
  const LIFE_COCOON = "116849";

  it("returns true for self-only big defensives (major, not ally-castable)", () => {
    expect(isSelfOnlyDefensive(BARKSKIN)).toBe(true);
    expect(isSelfOnlyDefensive(DIVINE_SHIELD)).toBe(true);
    expect(isSelfOnlyDefensive(ICE_BLOCK)).toBe(true);
  });

  it("returns false for externals that CAN be cast on an ally", () => {
    expect(isSelfOnlyDefensive(PAIN_SUPPRESSION)).toBe(false);
    expect(isSelfOnlyDefensive(IRONBARK)).toBe(false);
    expect(isSelfOnlyDefensive(BLESSING_OF_SACRIFICE)).toBe(false);
    expect(isSelfOnlyDefensive(LIFE_COCOON)).toBe(false);
  });

  it("returns false for spells that are not major defensives at all (conservative)", () => {
    expect(isSelfOnlyDefensive("190319")).toBe(false); // Combustion — offensive
    expect(isSelfOnlyDefensive("0")).toBe(false);
    expect(isSelfOnlyDefensive("not-a-real-id")).toBe(false);
  });

  it("only ever returns true for ids that are in MAJOR_DEFENSIVE_IDS", () => {
    // Definitional guard: an external missing from the ally-castable list must never be
    // mis-flagged as self-only unless it is genuinely a tracked major defensive.
    for (const id of [BARKSKIN, DIVINE_SHIELD, ICE_BLOCK]) {
      expect(MAJOR_DEFENSIVE_IDS.has(id)).toBe(true);
    }
    expect(isSelfOnlyDefensive("12345")).toBe(false);
    expect(MAJOR_DEFENSIVE_IDS.has("12345")).toBe(false);
  });
});

// ─── rendersOnCaster (triage 2026-09-29, hp-state F-S1) ───────────────────────

describe("rendersOnCaster", () => {
  it("covers every self-only big defensive", () => {
    for (const id of ["22812", "642", "45438"]) {
      expect(isSelfOnlyDefensive(id)).toBe(true);
      expect(rendersOnCaster(id)).toBe(true);
    }
  });

  it("the healing cooldowns the derived list dropped still render on the caster (GH #150)", () => {
    // Divine Hymn / Tranquility take the B136 team-heal branch from there
    for (const id of ["64843", "740", "200183"]) {
      expect(isSelfOnlyDefensive(id)).toBe(false);
      expect(rendersOnCaster(id)).toBe(true);
    }
  });

  it("Survival of the Fittest renders on the caster", () => {
    // the cast line names the hunter's current target. Since GH #150
    // (2026-11-06) the major-defensive list is derived from
    // bigDefensiveSpellIds, which carries it, so the first arm answers.
    expect(isSelfOnlyDefensive("264735")).toBe(true);
    expect(rendersOnCaster("264735")).toBe(true);
  });

  it("stays false for an external and for a cooldown outside the static catalog", () => {
    expect(rendersOnCaster("33206")).toBe(false); // Pain Suppression
    expect(rendersOnCaster("6940")).toBe(false); // Blessing of Sacrifice
    expect(rendersOnCaster("421453")).toBe(false); // Ultimate Penitence — injected at runtime
    expect(rendersOnCaster("190319")).toBe(false); // Combustion — not a defensive
  });
});

// ─── cdRoleTag / CD_ROLE_TAGS (B113/B130) ─────────────────────────────────────

describe("cdRoleTag", () => {
  it("returns the tagged role descriptor for a known throughput/modifier CD", () => {
    expect(cdRoleTag("388615")).toBe("heal+cleanse CD"); // Restoral (round-1 retest idx 0)
    expect(cdRoleTag("325197")).toBe("healing CD"); // Invoke Chi-Ji
    expect(cdRoleTag("116680")).toBe("heal amplifier"); // Thunder Focus Tea
    // Time Dilation — FT F01: not "ally heal-over-time", it heals nothing
    // (test/deferralRoleTag.test.ts)
    expect(cdRoleTag("357170")).toBe("delays damage on its target");
    expect(cdRoleTag("370553")).toBe("cast-time modifier"); // Tip the Scales
    expect(cdRoleTag("358267")).toBe("mobility"); // Hover
  });

  it("returns undefined for an untagged spell id", () => {
    expect(cdRoleTag("22812")).toBeUndefined(); // Barkskin — a defensive, no role tag
    expect(cdRoleTag("0")).toBeUndefined();
    expect(cdRoleTag("not-a-real-id")).toBeUndefined();
  });

  it("reads through CD_ROLE_TAGS (same source of truth)", () => {
    for (const [id, tag] of Object.entries(CD_ROLE_TAGS)) {
      expect(cdRoleTag(id)).toBe(tag);
    }
  });

  it("has non-empty role descriptors for every tagged CD", () => {
    for (const tag of Object.values(CD_ROLE_TAGS)) {
      expect(tag.length).toBeGreaterThan(0);
    }
  });
});
