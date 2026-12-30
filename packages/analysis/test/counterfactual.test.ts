import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, test } from "vitest";

import { castKeyOfAura } from "../src/data/castEffectAuras";
import { IPlayerCCTrinketSummary } from "../src/utils/ccTrinketAnalysis";
import {
  HP_SAMPLE_RADIUS_MS,
  IMajorCooldownInfo,
  unitHpSampleAt,
} from "../src/utils/cooldowns";
import {
  computeMissedExternalCounterfactuals,
  computeMitigationAudit,
  computeUnusedSelfCounterfactuals,
  COUNTERFACTUAL_WINDOW_S,
  counterfactualTier,
  DECISIVE_MARGIN_PCT,
  isMitigationAuditKey,
} from "../src/utils/counterfactual";
import {
  IMissedExternal,
  offCooldownForLastSecondsBy,
} from "../src/utils/deathOutcomeAnalysis";
import { makeAuraEvent, makeHealEvent, makeSpellCastEvent } from "./ported/testHelpers";

// ---------------------------------------------------------------------------
// Fixture helpers (copied from deepDive.test.ts's mkUnit style: damageIn with
// {logLine:{timestamp}, effectiveAmount, spellSchoolId}; auraEvents with a
// top-level timestamp plus logLine.event — buildAuraIntervals uses the
// TOP-LEVEL timestamp; and advancedActions).
// ---------------------------------------------------------------------------

interface DamageSpec {
  atS: number;
  amount: number;
  school: string;
}
interface AuraSpec {
  spellId: string;
  spellName: string;
  fromS: number;
  toS: number;
}
interface HpSpec {
  atS: number;
  hp: number;
  maxHp: number;
}

function mkVictim(
  id: string,
  damage: DamageSpec[] = [],
  auras: AuraSpec[] = [],
  hpSamples: HpSpec[] = [],
): ICombatUnit {
  const damageIn = damage.map((d) => ({
    logLine: { timestamp: d.atS * 1000 },
    effectiveAmount: d.amount,
    spellSchoolId: d.school,
  }));

  const auraEvents = auras.flatMap((a) => [
    {
      spellId: a.spellId,
      spellName: a.spellName,
      destUnitId: id,
      srcUnitId: "caster",
      srcUnitName: "Caster",
      timestamp: a.fromS * 1000,
      logLine: { event: "SPELL_AURA_APPLIED", timestamp: a.fromS * 1000 },
    },
    {
      spellId: a.spellId,
      spellName: a.spellName,
      destUnitId: id,
      srcUnitId: "caster",
      srcUnitName: "Caster",
      timestamp: a.toS * 1000,
      logLine: { event: "SPELL_AURA_REMOVED", timestamp: a.toS * 1000 },
    },
  ]);

  const advancedActions = hpSamples.map((h) => ({
    logLine: { timestamp: h.atS * 1000 },
    advancedActorId: id,
    advancedActorCurrentHp: h.hp,
    advancedActorMaxHp: h.maxHp,
  }));

  return {
    id,
    name: id,
    damageIn,
    auraEvents,
    advancedActions,
  } as unknown as ICombatUnit;
}

const combatOf = (endTime = 120_000) =>
  ({ startTime: 0, endTime, units: {} }) as {
    startTime: number;
    endTime: number;
    units: Record<string, ICombatUnit>;
  };

describe("counterfactualTier(三档谓词,量化报告同口径)", () => {
  const maxHp = 1_000_000;
  test("decisive:saved > net + 15% maxHp", () => {
    expect(counterfactualTier(700_001 - 1 + 150_001, 700_000, maxHp)).toBe(
      "decisive",
    );
    expect(counterfactualTier(850_001, 700_000, maxHp)).toBe("decisive");
  });
  test("边界:恰等于明显线 → marginal(> 是严格的)", () => {
    expect(counterfactualTier(850_000, 700_000, maxHp)).toBe("marginal");
  });
  test("marginal 下界:saved ≤ 0.5×net → fatal", () => {
    expect(counterfactualTier(350_000, 700_000, maxHp)).toBe("fatal");
    expect(counterfactualTier(350_001, 700_000, maxHp)).toBe("marginal");
  });
  test("常量值:窗口 10s / 明显线余量 15%", () => {
    expect(COUNTERFACTUAL_WINDOW_S).toBe(10);
    expect(DECISIVE_MARGIN_PCT).toBe(15);
  });
});

describe("computeMitigationAudit(A 形态)", () => {
  test("reads nearest absolute HP independently of the grid's past-preferred reading", () => {
    const victim = mkVictim("victim", [], [], [
      { atS: 49, hp: 700, maxHp: 1000 },
      { atS: 50.25, hp: 550, maxHp: 1000 },
      { atS: 50.25, hp: 400, maxHp: 1000 },
      { atS: 60, hp: 0, maxHp: 1000 },
    ]);
    expect(computeMitigationAudit(victim, combatOf(), 60)).toMatchObject({
      netDamage: 400,
      maxHp: 1000,
    });
    expect(unitHpSampleAt(victim, 50_000)).toMatchObject({
      pct: 70,
      sampleMs: 49_000,
    });
    expect(unitHpSampleAt(victim, 50_000, 250)).toMatchObject({
      pct: 55,
      sampleMs: 50_250,
    });
  });

  test("keeps the earlier nearest millisecond and accepts the radius endpoint", () => {
    const victim = mkVictim("victim", [], [], [
      { atS: 47, hp: 600, maxHp: 1000 },
      { atS: 53, hp: 400, maxHp: 1000 },
    ]);
    const atBoundary = computeMitigationAudit(
      victim,
      combatOf(),
      47 + HP_SAMPLE_RADIUS_MS / 1000 + COUNTERFACTUAL_WINDOW_S,
    );
    expect(atBoundary).toMatchObject({ netDamage: 600, maxHp: 1000 });
    const noDeathSample = computeMitigationAudit(victim, combatOf(), 63.001);
    expect(noDeathSample).toMatchObject({ netDamage: 400, maxHp: 1000 });
    expect(computeMitigationAudit(victim, combatOf(), 66.001)).toMatchObject({
      netDamage: null,
      maxHp: null,
    });
  });

  test.each([[1, 0], [78, 0], [78, -2], [78, 20]])("prices a Smoke Screen copy (+%d ms) and its direct refresh (%d ms) separately", (delayMs, directLagMs) => {
    const hunter = mkVictim("hunter", [
      { atS: 53, amount: 87_500, school: "0x4" },
      { atS: 56, amount: 75_000, school: "0x4" },
    ]);
    const wall = "264735";
    const ownAura = (event: LogEvent, time: number) =>
      makeAuraEvent(event, wall, time, hunter.id, hunter.id, "BUFF");
    hunter.spec = CombatUnitSpec.Hunter_Marksmanship;
    hunter.info = { talents: [{ id1: 94959, id2: 123779, count: 1 }] } as ICombatUnit["info"];
    hunter.auraEvents = [
      ownAura(LogEvent.SPELL_AURA_APPLIED, 52_000),
      ownAura(LogEvent.SPELL_AURA_REFRESH, 54_000),
      ownAura(LogEvent.SPELL_AURA_REMOVED, 58_000),
    ].map((a) => ({
      ...a,
      srcUnitName: hunter.name,
    })) as typeof hunter.auraEvents;
    hunter.auraEvents[0].logLine.lineIndex = 40;
    hunter.auraEvents[1].logLine.lineIndex = 49;
    const heal = makeHealEvent(52_000, hunter.id, 10_000) as unknown as ICombatUnit["healOut"][number];
    hunter.healOut = [{
      ...heal,
      spellId: "109304",
      destUnitId: hunter.id,
      logLine: { ...heal.logLine, lineIndex: 41 },
    }];
    const exhilaration = makeSpellCastEvent("109304", 52_000 + delayMs, hunter.id, hunter.name, hunter.id);
    hunter.spellCastEvents = [
      { ...exhilaration, logLine: { ...exhilaration.logLine, lineIndex: 42 } },
      makeSpellCastEvent(wall, 54_000 + directLagMs, "0000000000000000", "nil", hunter.id),
    ] as typeof hunter.spellCastEvents;
    hunter.spellCastEvents[1].logLine.lineIndex = directLagMs < 0 ? 48 : 50;
    const combat = { ...combatOf(), units: { [hunter.id]: hunter } };
    const rows = computeMitigationAudit(hunter, combat, 60).rows.filter(
      (r) => r.spellId === wall,
    );
    expect(rows.map((r) => r.blockedAmount)).toEqual([12_500, 25_000]);
  });

  test("pipeline T124: Anti-Magic Zone 51052 runs as 145629 on the players in it (always source-less) — the audit keys it by the cast", () => {
    expect(isMitigationAuditKey("145629")).toBe(false);
    expect(isMitigationAuditKey("51052")).toBe(true);
    expect(castKeyOfAura("145629", isMitigationAuditKey)).toBe("51052");
    const victim = mkVictim(
      "v1",
      [{ atS: 56, amount: 100_000, school: "0x20" }],
      [{ spellId: "145629", spellName: "Anti-Magic Zone", fromS: 55, toS: 60 }],
      [{ atS: 51, hp: 900_000, maxHp: 1_000_000 }],
    );
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    expect(rows.filter((r) => r.spellName === "Anti-Magic Zone")).toHaveLength(
      1,
    );
  });
  // Synthetic: death at t=60s, window [50,60]; Barkskin (22812, 20%, 0x7f)
  // active over [52,58]; damageIn inside the window: 52.5s 100k (0x1 physical),
  // 55s 200k (0x20 shadow), 59s 300k (0x4 fire, outside the aura interval)
  test("deferred(FT-T02b):Time Dilation 不反推「挡掉」,取日志里它推迟的量", () => {
    // Time Dilation (357170) up over [52,58]. 300k landed in the overlap, and
    // the log has the shield "absorbing" 120k + 60k of it (delayed) there, plus
    // 40k outside the overlap. The old arith row read 300k × 50/50 = 300k
    // "blocked".
    const victim = mkVictim(
      "v1",
      [{ atS: 55, amount: 300_000, school: "0x20" }],
      [{ spellId: "357170", spellName: "Time Dilation", fromS: 52, toS: 58 }],
      [{ atS: 51, hp: 900_000, maxHp: 1_000_000 }],
    );
    const absorb = (atS: number, amount: number) => ({
      spellId: "357170",
      spellName: "Time Dilation",
      absorbedAmount: amount,
      timestamp: atS * 1000,
      logLine: { event: "SPELL_ABSORBED", timestamp: atS * 1000 },
    });
    (victim as { absorbsIn: unknown[] }).absorbsIn = [
      absorb(53, 120_000),
      absorb(55, 60_000),
      absorb(59, 40_000),
    ];
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    const td = rows.filter((r) => r.spellId === "357170");
    expect(td).toHaveLength(1);
    expect(td[0]).toMatchObject({
      kind: "deferred",
      deferredAmount: 180_000,
      deferredPctMaxHp: 18,
    });
    expect(td[0]!.blockedAmount).toBeUndefined();
  });

  test("GH #201 (T59): one press's cast aura and effect aura, both unmodelled, are one row", () => {
    // Touch of Karma: 122470 and its own-effect aura 125174, 1 ms apart
    const karma = (twinFromS: number) =>
      computeMitigationAudit(
        mkVictim(
          "v1",
          [{ atS: 59.5, amount: 100_000, school: "0x1" }],
          [
            {
              spellId: "125174",
              spellName: "Touch of Karma",
              fromS: twinFromS,
              toS: 60,
            },
            {
              spellId: "122470",
              spellName: "Touch of Karma",
              fromS: 59.2,
              toS: 59.9,
            },
          ],
          [{ atS: 51, hp: 900_000, maxHp: 1_000_000 }],
        ),
        combatOf(),
        60,
      ).rows.filter((r) => r.spellName === "Touch of Karma");
    const one = karma(59.201);
    expect(one).toHaveLength(1);
    // the cast's id stands, with the longer of the two overlaps
    expect(one[0]).toMatchObject({
      spellId: "122470",
      kind: "mechanic",
      activeOverlapS: 0.8,
    });
    // two auras that did not start together are two presses' worth: both stay
    expect(karma(55)).toHaveLength(2);
  });

  test("GH #201 (T59): beside the absorb row of its own press, the unmodelled twin row goes — the measured row stands", () => {
    const victim = mkVictim(
      "v1",
      [{ atS: 59.5, amount: 100_000, school: "0x1" }],
      [
        {
          spellId: "125174",
          spellName: "Touch of Karma",
          fromS: 55,
          toS: 60,
        },
        {
          spellId: "122470",
          spellName: "Touch of Karma",
          fromS: 55.001,
          toS: 59.5,
        },
      ],
      [{ atS: 51, hp: 900_000, maxHp: 1_000_000 }],
    );
    (victim as { absorbsIn: unknown[] }).absorbsIn = [
      {
        spellId: "122470",
        spellName: "Touch of Karma",
        absorbedAmount: 40_000,
        timestamp: 57_000,
        logLine: { event: "SPELL_ABSORBED", timestamp: 57_000 },
      },
    ];
    const rows = computeMitigationAudit(victim, combatOf(), 60).rows.filter(
      (r) => r.spellName === "Touch of Karma",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      spellId: "122470",
      kind: "absorb",
      absorbedAmount: 40_000,
      activeOverlapS: 5,
    });
  });

  test("百分比减伤按「落地 + 被盾吃掉」定价:百分比先于吸收结算(fact7 D77)", () => {
    const priced = (absorbed: boolean) => {
      const victim = mkVictim(
        "v1",
        [{ atS: 55, amount: 100_000, school: "0x1" }],
        [{ spellId: "22812", spellName: "Barkskin", fromS: 52, toS: 58 }],
      );
      (victim as { absorbsIn: unknown[] }).absorbsIn = absorbed
        ? [
            {
              spellId: "17",
              spellName: "Power Word: Shield",
              attackSpellId: "1",
              attackSpellSchool: "0x1",
              absorbedAmount: 100_000,
              timestamp: 55_000,
              logLine: { event: "SPELL_ABSORBED", timestamp: 55_000 },
            },
          ]
        : [];
      return computeMitigationAudit(victim, combatOf(), 60).rows.find(
        (r) => r.spellId === "22812",
      )!.blockedAmount;
    };
    expect(priced(true)).toBe(2 * priced(false)!);
  });

  test("deferred(FT-T02b):减伤表里没有的延迟盾(Stretch Time)绝不落进 absorb 类", () => {
    const victim = mkVictim(
      "v1",
      [{ atS: 55, amount: 100_000, school: "0x20" }],
      [{ spellId: "410355", spellName: "Stretch Time", fromS: 52, toS: 58 }],
    );
    (victim as { absorbsIn: unknown[] }).absorbsIn = [
      {
        spellId: "410355",
        spellName: "Stretch Time",
        absorbedAmount: 50_000,
        timestamp: 54_000,
        logLine: { event: "SPELL_ABSORBED", timestamp: 54_000 },
      },
    ];
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    // whether the death-window whitelist admits this aura or not, it must
    // never be reported as an absorb
    expect(rows.filter((r) => r.kind === "absorb")).toEqual([]);
    // Stretch Time is not in the death-window whitelist today (no row at
    // all); if it ever is, its row must be the deferred kind.
    for (const r of rows.filter((x) => x.spellId === "410355"))
      expect(r).toMatchObject({ kind: "deferred", deferredAmount: 50_000 });
  });

  // T60 (GH #202 item 1): the Holy Priest's proc Power Word: Shield is aura
  // 1246768 (no cast row); Void Shield 1253593 and Unfolding Vision's copies
  // are the pressed shield 17's DB2 family too. The audit listed 17 alone.
  test("吸收盾:Power Word: Shield 的整个 DB2 族都进审计,不只是按键的 17", () => {
    for (const [spellId, spellName] of [
      ["17", "Power Word: Shield"],
      ["1246768", "Power Word: Shield"],
      ["1253593", "Void Shield"],
      ["1300008", "Power Word: Shield (Unfolding Vision)"],
      ["1300009", "Void Shield (Unfolding Vision)"],
    ] as const) {
      const victim = mkVictim(
        "v1",
        [{ atS: 55, amount: 100_000, school: "0x20" }],
        [{ spellId, spellName, fromS: 52, toS: 58 }],
      );
      (victim as { absorbsIn: unknown[] }).absorbsIn = [
        {
          spellId,
          spellName,
          absorbedAmount: 50_000,
          timestamp: 54_000,
          logLine: { event: "SPELL_ABSORBED", timestamp: 54_000 },
        },
      ];
      const { rows } = computeMitigationAudit(victim, combatOf(), 60);
      expect(rows.filter((r) => r.spellId === spellId)).toMatchObject([
        { kind: "absorb", activeOverlapS: 6, absorbedAmount: 50_000 },
      ]);
      // up and eating nothing: the row still says it was up
      (victim as { absorbsIn: unknown[] }).absorbsIn = [];
      expect(
        computeMitigationAudit(victim, combatOf(), 60).rows.filter(
          (r) => r.spellId === spellId,
        ),
      ).toMatchObject([{ kind: "mechanic", activeOverlapS: 6 }]);
    }
  });

  // T60 (integration, scan5 auditSplitLabel 0 -> 9): two applications whose
  // overlaps round alike printed the same off-table line twice
  test("表外光环在窗口内上了几次只出一行:时长取并集,吸收量相加", () => {
    const pws = { spellId: "1246768", spellName: "Power Word: Shield" };
    const victim = mkVictim(
      "v1",
      [{ atS: 55, amount: 100_000, school: "0x20" }],
      [
        { ...pws, fromS: 52, toS: 52.236 },
        { ...pws, fromS: 56, toS: 56.228 },
        // the pressed shield, up over the second proc: counted once
        {
          spellId: "17",
          spellName: "Power Word: Shield",
          fromS: 56.1,
          toS: 57,
        },
        { spellId: "1253593", spellName: "Void Shield", fromS: 53, toS: 54 },
      ],
    );
    const rows = () =>
      computeMitigationAudit(victim, combatOf(), 60).rows.map((r) => ({
        spellName: r.spellName,
        kind: r.kind,
        activeOverlapS: r.activeOverlapS,
        absorbedAmount: r.absorbedAmount,
      }));
    expect(rows()).toEqual([
      {
        spellName: "Power Word: Shield",
        kind: "mechanic",
        activeOverlapS: 1.2,
        absorbedAmount: undefined,
      },
      {
        spellName: "Void Shield",
        kind: "mechanic",
        activeOverlapS: 1,
        absorbedAmount: undefined,
      },
    ]);
    (victim as { absorbsIn: unknown[] }).absorbsIn = [52.1, 56.1].map((s) => ({
      ...pws,
      absorbedAmount: 20_000,
      timestamp: s * 1000,
      logLine: { event: "SPELL_ABSORBED", timestamp: s * 1000 },
    }));
    expect(rows()[0]).toEqual({
      spellName: "Power Word: Shield",
      kind: "absorb",
      activeOverlapS: 1.2,
      absorbedAmount: 40_000,
    });
  });

  // codex 85-tk-H-T60-1 #1 / #2
  const fromCaster = (victim: ICombatUnit, n: number, ids: string[]) => {
    for (const a of victim.auraEvents as unknown as Array<{
      spellId: string;
      srcUnitId: string;
      srcUnitName: string;
      timestamp: number;
    }>)
      if (ids.includes(`${a.spellId}@${a.timestamp}`)) {
        a.srcUnitId = `caster${n}`;
        a.srcUnitName = `Caster${n}`;
      }
  };
  test("合并行的吸收量:两个施法者同一个盾重叠时,一条吸收行只算一次", () => {
    const pws = { spellId: "17", spellName: "Power Word: Shield" };
    const victim = mkVictim(
      "v1",
      [{ atS: 55, amount: 100_000, school: "0x20" }],
      [
        { ...pws, fromS: 52, toS: 58 },
        { ...pws, fromS: 53, toS: 57 },
      ],
    );
    fromCaster(victim, 2, ["17@53000", "17@57000"]);
    (victim as { absorbsIn: unknown[] }).absorbsIn = [
      {
        ...pws,
        absorbedAmount: 50_000,
        timestamp: 54_000,
        logLine: { event: "SPELL_ABSORBED", timestamp: 54_000 },
      },
    ];
    expect(
      computeMitigationAudit(victim, combatOf(), 60).rows.filter(
        (r) => r.spellName === pws.spellName,
      ),
    ).toMatchObject([
      { kind: "absorb", activeOverlapS: 6, absorbedAmount: 50_000 },
    ]);
  });

  test("合并行的时长:并进同一次按键的孪生光环也算进并集", () => {
    const cry = (spellId: string, fromS: number, toS: number) => ({
      spellId,
      spellName: "Rallying Cry",
      fromS,
      toS,
    });
    const victim = mkVictim(
      "v1",
      [{ atS: 55, amount: 100_000, school: "0x1" }],
      [
        cry("97462", 52, 53),
        cry("97463", 52.001, 55),
        cry("97462", 57, 58),
        cry("97463", 57.001, 59),
      ],
    );
    fromCaster(victim, 2, [
      "97462@57000",
      "97462@58000",
      "97463@57001",
      "97463@59000",
    ]);
    const rows = computeMitigationAudit(victim, combatOf(), 60).rows.filter(
      (r) => r.spellName === "Rallying Cry",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.activeOverlapS).toBe(5);
  });

  test("arith:反推只吃激活区间∩窗口∩schoolMask 命中的观测伤害", () => {
    const victim = mkVictim(
      "v1",
      [
        { atS: 52.5, amount: 100_000, school: "0x1" },
        { atS: 55, amount: 200_000, school: "0x20" },
        { atS: 59, amount: 300_000, school: "0x4" },
      ],
      [{ spellId: "22812", spellName: "Barkskin", fromS: 52, toS: 58 }],
    );
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    const bark = rows.find((r) => r.spellId === "22812")!;
    expect(bark.kind).toBe("arith");
    // (100k+200k) × 20/(100-20) = 75k; the 59s hit is outside the interval and
    // does not count
    expect(bark.blockedAmount).toBe(75_000);
    expect(bark.activeOverlapS).toBe(6);
  });

  test("immunity(pct=100):不反推,报覆盖秒数与期内观测承伤", () => {
    // Divine Shield 642 active over [54,56], 0 damage observed during it
    const victim = mkVictim(
      "v2",
      [],
      [{ spellId: "642", spellName: "Divine Shield", fromS: 54, toS: 56 }],
    );
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    const ds = rows.find((r) => r.spellId === "642")!;
    expect(ds.kind).toBe("immunity");
    expect(ds.blockedAmount).toBeUndefined();
    expect(ds.damageTakenDuringImmunity).toBe(0);
    expect(ds.activeOverlapS).toBe(2);
  });

  test("机制类(白名单内但表外,如 6940)→ kind=mechanic 无数字", () => {
    const victim = mkVictim(
      "v3",
      [],
      [
        {
          spellId: "6940",
          spellName: "Blessing of Sacrifice",
          fromS: 53,
          toS: 57,
        },
      ],
    );
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    const m = rows.find((r) => r.spellId === "6940")!;
    expect(m.kind).toBe("mechanic");
    expect(m.blockedAmount).toBeUndefined();
  });

  test("positional(196718)跳过不出行", () => {
    const victim = mkVictim(
      "v4",
      [],
      [{ spellId: "196718", spellName: "Darkness", fromS: 50, toS: 60 }],
    );
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    expect(rows.some((r) => r.spellId === "196718")).toBe(false);
  });

  test("netDamage=窗口起点绝对 HP;取不到 → null 且 rows 照出(挡掉量不依赖 netDamage)", () => {
    // No advancedActions → absHpAt is always null, but the rows' arithmetic
    // does not depend on HP sampling.
    const victim = mkVictim(
      "v5",
      [{ atS: 52.5, amount: 100_000, school: "0x1" }],
      [{ spellId: "22812", spellName: "Barkskin", fromS: 50, toS: 60 }],
      [],
    );
    const result = computeMitigationAudit(victim, combatOf(), 60);
    expect(result.netDamage).toBeNull();
    expect(result.maxHp).toBeNull();
    const bark = result.rows.find((r) => r.spellId === "22812")!;
    expect(bark.blockedAmount).toBe(25_000); // 100k × 20/80
    expect(bark.blockedPctMaxHp).toBeUndefined();
  });

  test("开局早死(deathS < 窗口):窗口起点夹到 0,不因负数时刻丢采样(agy flash 复核发现)", () => {
    // deathS=5 < COUNTERFACTUAL_WINDOW_S (10): without clamping to zero the
    // window start lands 5s BEFORE matchStartMs, which exceeds
    // HP_SAMPLE_RADIUS_MS (3s) and can never hit a sample, losing netDamage and
    // maxHp entirely. Clamped, the window starts at 0 and the sampling lands on
    // the opening sample.
    const victim = mkVictim(
      "v6b",
      [{ atS: 2, amount: 100_000, school: "0x1" }],
      [{ spellId: "22812", spellName: "Barkskin", fromS: 0, toS: 5 }],
      [
        { atS: 0, hp: 100_000, maxHp: 200_000 },
        { atS: 5, hp: 1, maxHp: 200_000 },
      ],
    );
    const result = computeMitigationAudit(victim, combatOf(), 5);
    expect(result.netDamage).toBe(100_000);
    expect(result.maxHp).toBe(200_000);
    const bark = result.rows.find((r) => r.spellId === "22812")!;
    expect(bark.activeOverlapS).toBe(5); // [0,5]∩[0,5]
  });

  test("schoolMask 过滤:0x7e 仅魔法条目不吃 0x1 物理伤害", () => {
    // Anti-Magic Zone (51052, 15%, 0x7e magic only) active over [50,60]; the
    // only damage inside the window is a 0x1 physical hit → the school does not
    // match, so the back-computed observed amount is 0.
    const victim = mkVictim(
      "v6",
      [{ atS: 55, amount: 100_000, school: "0x1" }],
      [
        {
          spellId: "51052",
          spellName: "Anti-Magic Zone",
          fromS: 50,
          toS: 60,
        },
      ],
    );
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    const amz = rows.find((r) => r.spellId === "51052")!;
    expect(amz.kind).toBe("arith");
    expect(amz.blockedAmount).toBe(0);
  });
});

describe("computeUnusedSelfCounterfactuals(窄门)", () => {
  const neverUsedCd = (
    spellId: string,
    spellName: string,
    tag = "Defensive",
  ): IMajorCooldownInfo =>
    ({
      spellId,
      spellName,
      tag,
      cooldownSeconds: 60,
      maxChargesDetected: 1,
      casts: [],
      availableWindows: [],
      neverUsed: true,
    }) as unknown as IMajorCooldownInfo;

  const noLockoutCC = {
    playerName: "v",
    ccInstances: [],
  } as unknown as Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">;

  test("Cloak cannot promise survival from ten seconds of magic damage", () => {
    const v = mkVictim(
      "v",
      [51, 59].map((atS) => ({ atS, amount: 80_000, school: "0x20" })),
      [],
      [
        { atS: 50, hp: 100_000, maxHp: 200_000 },
        { atS: 60, hp: 100, maxHp: 200_000 },
      ],
    );
    const hits = computeUnusedSelfCounterfactuals(
      v,
      [
        neverUsedCd("31224", "Cloak of Shadows"),
        neverUsedCd("642", "Divine Shield"),
      ],
      noLockoutCC,
      combatOf(),
      60,
    );
    expect(hits.map((h) => h.spellId)).toEqual(["642"]);
  });

  test("CC 死锁(wasLockedOutThroughWindow)→ 空数组", () => {
    const victim = mkVictim(
      "v7",
      [{ atS: 55, amount: 5_000_000, school: "0x1" }],
      [],
      [
        { atS: 50, hp: 100_000, maxHp: 200_000 },
        { atS: 60, hp: 100, maxHp: 200_000 },
      ],
    );
    // CC'd for the whole 5s before death (LETHAL_WINDOW_SECONDS defaults to
    // 5s; the CC covers [54,62] ∩ window = [55,60])
    const lockedOutCC = {
      playerName: "v7",
      ccInstances: [
        { atSeconds: 54, durationSeconds: 8, trinketState: "available_unused" },
      ],
    } as unknown as Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">;
    const hits = computeUnusedSelfCounterfactuals(
      victim,
      [neverUsedCd("22812", "Barkskin")],
      lockedOutCC,
      combatOf(),
      60,
    );
    expect(hits).toEqual([]);
  });

  test("decisive 才返回;marginal/fatal 静默", () => {
    const victim = mkVictim(
      "v8",
      [
        { atS: 55, amount: 700_000, school: "0x1" },
        { atS: 56, amount: 10_000, school: "0x20" },
      ],
      [],
      [
        { atS: 50, hp: 100_000, maxHp: 200_000 },
        { atS: 60, hp: 100, maxHp: 200_000 },
      ],
    );
    const hits = computeUnusedSelfCounterfactuals(
      victim,
      [
        neverUsedCd("22812", "Barkskin"), // 20%, 0x7f → saved 142k > decisive line 130k → decisive
        neverUsedCd("51052", "Anti-Magic Zone"), // 15%, 0x7e → saved 1.5k <= marginal floor 50k → fatal, silent
      ],
      noLockoutCC,
      combatOf(),
      60,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].spellId).toBe("22812");
    expect(hits[0].tier).toBe("decisive");
    expect(hits[0].source).toBe("unused-self");
  });

  test("an unpressed Aura Mastery under Concentration Aura would have reduced nothing; under Devotion Aura it is priced (T213 reader audit, 80-PIPE-170b-B156)", () => {
    const mk = (runningAura: string) => {
      const v = mkVictim(
        `vp${runningAura}`,
        [
          { atS: 55, amount: 700_000, school: "0x1" },
          { atS: 56, amount: 10_000, school: "0x20" },
        ],
        [],
        [
          { atS: 50, hp: 100_000, maxHp: 200_000 },
          { atS: 60, hp: 100, maxHp: 200_000 },
        ],
      );
      return Object.assign(v, {
        class: CombatUnitClass.Paladin,
        spec: CombatUnitSpec.Paladin_Holy,
        auraEvents: [
          {
            spellId: runningAura,
            srcUnitId: v.id,
            destUnitId: v.id,
            timestamp: 1000,
            logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: 1000 },
          },
        ],
      }) as ICombatUnit;
    };
    const hitsOf = (runningAura: string) =>
      computeUnusedSelfCounterfactuals(
        mk(runningAura),
        [neverUsedCd("31821", "Aura Mastery")],
        noLockoutCC,
        combatOf(),
        60,
      ).map((h) => h.spellId);
    expect(hitsOf("317920")).toEqual([]); // Concentration Aura
    expect(hitsOf("465")).toEqual(["31821"]); // Devotion Aura
  });

  test("a replaced button is read as the holder's own spell: Ice Cold is no immunity, and its 6 s cover is not priced over the window (T61, codex 85-tk-G-T61-2b #1, 2c #1)", () => {
    const mk = (
      iceCold: boolean,
      hits = [{ atS: 55, amount: 80_000, school: "0x1" }],
    ) =>
      Object.assign(
        mkVictim(
          iceCold ? "vc" : "vb",
          hits,
          [],
          [
            { atS: 50, hp: 60_000, maxHp: 100_000 },
            { atS: 60, hp: 100, maxHp: 100_000 },
          ],
        ),
        {
          class: CombatUnitClass.Mage,
          spec: CombatUnitSpec.Mage_Frost,
          // Ice Block (62122 / 80181) and, for a holder, Ice Cold (62085 /
          // 80141) — the fixture of talentReplaces.test.ts
          info: {
            talents: [
              { id1: 62122, id2: 80181, count: 1 },
              ...(iceCold ? [{ id1: 62085, id2: 80141, count: 1 }] : []),
            ],
            pvpTalents: [],
          },
        },
      ) as ICombatUnit;
    const hitsOf = (v: ICombatUnit) =>
      computeUnusedSelfCounterfactuals(
        v,
        [neverUsedCd("45438", "Ice Block")],
        noLockoutCC,
        combatOf(),
        60,
      );
    // Ice Block: the whole 80k, decisive
    const block = hitsOf(mk(false));
    expect(block.map((h) => [h.spellName, h.savedAmount])).toEqual([
      ["Ice Block", 80_000],
    ]);
    // Ice Cold: no immunity claim
    expect(hitsOf(mk(true))).toEqual([]);
    // …and no claim from 70 % of every hit in the window either: two 60k
    // hits 9 s apart are not both under one 6 s press (84k "decisive"
    // before 2c #1; one press covers one hit, 42k)
    const twoHits = [
      { atS: 50.5, amount: 60_000, school: "0x1" },
      { atS: 59.5, amount: 60_000, school: "0x1" },
    ];
    expect(hitsOf(mk(true, twoHits))).toEqual([]);
  });

  test("a row owned on the spec baseline alone is never priced (Fable review of F-W6, round 8; ruling P-W6)", () => {
    // the decisive load above, with the same Barkskin row flagged baselineOnly
    const victim = mkVictim(
      "v8c",
      [
        { atS: 55, amount: 700_000, school: "0x1" },
        { atS: 56, amount: 10_000, school: "0x20" },
      ],
      [],
      [
        { atS: 50, hp: 100_000, maxHp: 200_000 },
        { atS: 60, hp: 100, maxHp: 200_000 },
      ],
    );
    const run = (baselineOnly: boolean) =>
      computeUnusedSelfCounterfactuals(
        victim,
        [
          {
            ...neverUsedCd("22812", "Barkskin"),
            ...(baselineOnly ? { baselineOnly } : {}),
          },
        ],
        noLockoutCC,
        combatOf(),
        60,
      );
    expect(run(false)).toHaveLength(1);
    expect(run(true)).toEqual([]);
  });

  test("walls whose coverage is unmodelled stay silent (GI 110959, Retribution DP 403876 — codex 2026-09-26)", () => {
    // The same load that makes a 20 % Barkskin decisive would make a 60 %
    // Greater Invisibility decisive under the full-window discount — but GI
    // covers only while invisible + 3 s, so no claim is made for it.
    const victim = mkVictim(
      "v8b",
      [
        { atS: 55, amount: 700_000, school: "0x1" },
        { atS: 56, amount: 10_000, school: "0x20" },
      ],
      [],
      [
        { atS: 50, hp: 100_000, maxHp: 200_000 },
        { atS: 60, hp: 100, maxHp: 200_000 },
      ],
    );
    const hits = computeUnusedSelfCounterfactuals(
      victim,
      [
        neverUsedCd("110959", "Greater Invisibility"),
        neverUsedCd("403876", "Divine Protection"),
        neverUsedCd("22812", "Barkskin"),
      ],
      noLockoutCC,
      combatOf(),
      60,
    );
    expect(hits.map((h) => h.spellId)).toEqual(["22812"]);
  });

  test("positional 候选跳过", () => {
    const victim = mkVictim(
      "v9",
      [{ atS: 55, amount: 5_000_000, school: "0x1" }],
      [],
      [
        { atS: 50, hp: 1_000, maxHp: 10_000 },
        { atS: 60, hp: 100, maxHp: 10_000 },
      ],
    );
    const hits = computeUnusedSelfCounterfactuals(
      victim,
      [neverUsedCd("196718", "Darkness", "Defensive")],
      noLockoutCC,
      combatOf(),
      60,
    );
    expect(hits).toEqual([]);
  });
});

describe("computeMissedExternalCounterfactuals(B)", () => {
  const victim = mkVictim(
    "v10",
    [{ atS: 55, amount: 800_000, school: "0x1" }],
    [],
    [
      { atS: 50, hp: 100_000, maxHp: 200_000 },
      { atS: 60, hp: 100, maxHp: 200_000 },
    ],
  );
  const combat = { startTime: 0 };

  test("表内外置(如 33206 40%)→ saved = 窗内命中学派伤害×40%,decisive 才返回", () => {
    const missed: IMissedExternal[] = [
      {
        casterName: "Heal-Area52",
        casterSpec: "Discipline Priest",
        spellId: "33206",
        spellName: "Pain Suppression",
        casterWasInCC: false,
      },
    ];
    const hits = computeMissedExternalCounterfactuals(
      missed,
      victim,
      combat,
      60,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].spellId).toBe("33206");
    expect(hits[0].tier).toBe("decisive");
    expect(hits[0].source).toBe("missed-external");
    expect(hits[0].casterName).toBe("Heal-Area52");
    expect(hits[0].savedAmount).toBe(320_000); // 800k × 40%
  });

  test("表外外置(如 633 圣疗)跳过", () => {
    const missed: IMissedExternal[] = [
      {
        casterName: "Pal-Area52",
        casterSpec: "Holy Paladin",
        spellId: "633",
        spellName: "Lay on Hands",
        casterWasInCC: false,
      },
    ];
    const hits = computeMissedExternalCounterfactuals(
      missed,
      victim,
      combat,
      60,
    );
    expect(hits).toEqual([]);
  });
});

describe("时间膨胀按「死时还压着多少」定价(2026-10-30)", () => {
  // window [50, 60], TD pressed at 50 s (no caster in the roster: the
  // talented 10.4 s); 800k at 50.5 s → 400k deferred, ticks from 51.5 s at
  // 50k a second → 8 ticks by 58.5 s, nothing left at the death
  const missed: IMissedExternal[] = [
    {
      casterName: "Evo-Area52",
      casterSpec: "Preservation Evoker",
      spellId: "357170",
      spellName: "Time Dilation",
      casterWasInCC: false,
    },
  ];
  const hp = [
    { atS: 50, hp: 100_000, maxHp: 200_000 },
    { atS: 60, hp: 100, maxHp: 200_000 },
  ];
  test("推后的伤害在窗口里已经回来 → 不算省下(旧算法 50%×800k = 400k decisive)", () => {
    const victim = mkVictim(
      "v20",
      [{ atS: 50.5, amount: 800_000, school: "0x1" }],
      [],
      hp,
    );
    expect(
      computeMissedExternalCounterfactuals(
        missed,
        victim,
        { startTime: 0 },
        60,
      ),
    ).toEqual([]);
  });
  test("死前刚吸收的还没回来 → 省下的是死时还压着的量", () => {
    // 600k at 57.5 s: 300k deferred, ticks at 58.5 and 59.5 (37.5k each) →
    // 225k still held back at 60 s
    const victim = mkVictim(
      "v21",
      [{ atS: 57.5, amount: 600_000, school: "0x1" }],
      [],
      hp,
    );
    const hits = computeMissedExternalCounterfactuals(
      missed,
      victim,
      { startTime: 0 },
      60,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].savedAmount).toBe(225_000);
    expect(hits[0].pressedWhenReady).toBeUndefined();
  });
  test("队友转移过来的血量不是打在它身上的伤害,时间膨胀不推迟它 (T231)", () => {
    // the same 600k at 57.5 s, plus 400k of a teammate's Void Leech at 58 s:
    // still 225k held back at the death, not 225k + a share of the 400k
    const victim = mkVictim(
      "v21b",
      [{ atS: 57.5, amount: 600_000, school: "0x1" }],
      [],
      hp,
    );
    // the side of the row's source is read against the victim's own
    (victim as { reaction: number }).reaction = CombatUnitReaction.Friendly;
    const first = victim.damageIn[0]!;
    victim.damageIn.push({
      ...first,
      logLine: { ...first.logLine, timestamp: 58_000 },
      timestamp: 58_000,
      amount: -400_000,
      effectiveAmount: -400_000,
      spellId: "451963",
      spellName: "Void Leech",
      srcUnitId: "mate",
      srcUnitFlags: 0x511,
    } as never);
    const hits = computeMissedExternalCounterfactuals(
      missed,
      victim,
      { startTime: 0 },
      60,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].savedAmount).toBe(225_000);
  });
  test("冷却 58 秒才转好 → 57.5 秒那一下按不出来,不算省下(codex 审查)", () => {
    const victim = mkVictim(
      "v22",
      [{ atS: 57.5, amount: 600_000, school: "0x1" }],
      [],
      hp,
    );
    expect(
      computeMissedExternalCounterfactuals(
        [{ ...missed[0], offCooldownSinceS: 58 }],
        victim,
        { startTime: 0 },
        60,
      ),
    ).toEqual([]);
  });
  test("冷却 57 秒转好 → 从转好那一刻按,照样 225k,并标明按在转好时", () => {
    const victim = mkVictim(
      "v23",
      [{ atS: 57.5, amount: 600_000, school: "0x1" }],
      [],
      hp,
    );
    const hits = computeMissedExternalCounterfactuals(
      [{ ...missed[0], offCooldownSinceS: 57 }],
      victim,
      { startTime: 0 },
      60,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].savedAmount).toBe(225_000);
    expect(hits[0].pressedWhenReady).toBe(true);
  });
  test("自己的时间膨胀:冷却 57 秒转好 → 从转好时按,225k;58 秒才转好 → 不算(codex 复审)", () => {
    const tdCd = (returnsAtS: number): IMajorCooldownInfo =>
      ({
        spellId: "357170",
        spellName: "Time Dilation",
        tag: "External",
        cooldownSeconds: returnsAtS,
        maxChargesDetected: 1,
        casts: [{ timeSeconds: 0 }],
        availableWindows: [],
        neverUsed: false,
      }) as unknown as IMajorCooldownInfo;
    const cc = {
      playerName: "v25",
      ccInstances: [],
    } as unknown as Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">;
    const victim = () =>
      mkVictim("v25", [{ atS: 57.5, amount: 600_000, school: "0x1" }], [], hp);
    const ready57 = computeUnusedSelfCounterfactuals(
      victim(),
      [tdCd(57)],
      cc,
      { startTime: 0, units: {} },
      60,
    );
    expect(ready57).toHaveLength(1);
    expect(ready57[0].savedAmount).toBe(225_000);
    expect(ready57[0].pressedWhenReady).toBe(true);
    expect(
      computeUnusedSelfCounterfactuals(
        victim(),
        [tdCd(58)],
        cc,
        { startTime: 0, units: {} },
        60,
      ),
    ).toEqual([]);
  });
  test("就绪回看按反事实的 10 秒走:114 秒转好、120 秒死 → 6 秒(5 秒回看会当成整窗就绪)", () => {
    // the predicate carries the rendered second's slack, as isAvailableAt does
    const available = (t: number) => t + 0.5 >= 114;
    expect(offCooldownForLastSecondsBy(available, 120, 5)).toBeUndefined();
    expect(offCooldownForLastSecondsBy(available, 120, 10)).toBe(6);
    expect(offCooldownForLastSecondsBy(() => true, 120, 10)).toBeUndefined();
    // a return 0.4 s after the window opens: the slack hides it from a walk
    // that stops at the window's start; the counterfactual walks the slack too
    const at504 = (t: number) => t + 0.5 >= 50.4;
    expect(offCooldownForLastSecondsBy(at504, 60, 10)).toBeUndefined();
    expect(offCooldownForLastSecondsBy(at504, 60, 10.5)).toBe(9.6);
  });
  test("死亡同一毫秒的那一下也算进去:300k 全压着(codex 审查)", () => {
    const victim = mkVictim(
      "v24",
      [{ atS: 60, amount: 600_000, school: "0x1" }],
      [],
      hp,
    );
    const hits = computeMissedExternalCounterfactuals(
      missed,
      victim,
      { startTime: 0 },
      60,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].savedAmount).toBe(300_000);
  });
});

describe("A 形态 × pctOnOthers:黑曜鳞片按「谁身上」定价(2026-09-12)", () => {
  // 100k physical at 55s inside the aura interval [52,58]; death at 60.
  const spec = () => [{ atS: 55, amount: 100_000, school: "0x1" }];
  const aura = () => [
    { spellId: "363916", spellName: "Obsidian Scales", fromS: 52, toS: 58 },
  ];
  test("受害者身上是别人(奶龙)给的黑曜鳞片 → 15%:100k × 15/85", () => {
    // mkVictim stamps srcUnitName "Caster" ≠ the victim's name → ally-applied
    const victim = mkVictim("v3", spec(), aura());
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    const os = rows.find((r) => r.spellId === "363916")!;
    expect(os.kind).toBe("arith");
    expect(os.blockedAmount).toBe(Math.round((100_000 * 15) / 85));
  });
  test("受害者自己开的黑曜鳞片 → 30%:100k × 30/70", () => {
    const victim = mkVictim("v4", spec(), aura());
    for (const a of (
      victim as unknown as { auraEvents: Array<{ srcUnitName: string }> }
    ).auraEvents)
      a.srcUnitName = "v4";
    const { rows } = computeMitigationAudit(victim, combatOf(), 60);
    const os = rows.find((r) => r.spellId === "363916")!;
    expect(os.blockedAmount).toBe(Math.round((100_000 * 30) / 70));
  });
});
