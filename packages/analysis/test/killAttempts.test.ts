/* eslint-disable @typescript-eslint/no-explicit-any */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { isDamageImmuneControl } from "../src/analysis/candidates/massDispel";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  extractSpiritOfRedemptionIntervals,
  PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS,
} from "../src/utils/combatStates";
import { DefensiveState } from "../src/utils/defensiveLifecycle";
import {
  ENEMY_PROC_SAVE_NAMES,
  SAVE_AURA_END_UNSEEN_NAMES,
} from "../src/utils/enemyDefensives";
import {
  anchorsKillAttempt,
  attemptSpanOutsideForm,
  extractKillAttempts,
  formatKillAttemptsForContext,
  type IKillAttemptAttribution,
  KILL_ATTEMPT_IMMUNITY_ALREADY_UP_NAME,
  KILL_ATTEMPTS_ALREADY_UP_LEGEND,
  KILL_ATTEMPTS_BURST_ANCHOR_LEGEND,
  KILL_ATTEMPTS_END_UNSEEN_LEGEND,
  KILL_ATTEMPTS_OWN_CONTROL_LEGEND,
  KILL_ATTEMPTS_POPPED_LEGEND,
  KILL_ATTEMPTS_PROC_LEGEND,
  KILL_ATTEMPTS_STEALTH_SELF_ENDED_LEGEND,
  killAttemptBracketMeetsControl,
  killAttemptOwnControlClause,
  ownImmuneControlsOverBracket,
  softerTargetAt,
} from "../src/utils/killAttempts";
import { SOLO_SHUFFLE_BRACKET } from "../src/utils/roundEnd";

/**
 * 钉的是四条会静默出错的边界,不是 happy path:
 *  1. DR 链分组:间隔恰在重置窗内/外的两个晕,归并与拆分要与 getDRLevel 的
 *     链走法一致(共享 drResetMsAt —— 12.1 后 20s)。
 *  2. 伤害地板:控住了但没打(< KW_BURST_MIN_DAMAGE=30k)不算尝试。
 *  3. 击杀记账:死亡落在 span+KILL_CREDIT_SLACK_S(5s)内才算转化。
 *  4. 归因优先级:徽章 > 免疫 > 减伤 > 外置 > 被奶,全 false 时落 pressure。
 */

// 12.1 之后的时代(PATCH_121_GOLIVE 之后)→ DR 重置窗 20s
const MATCH_START = Date.UTC(2026, 7, 15);
const ms = (s: number): number => MATCH_START + s * 1000;

function unit(id: string, over: Record<string, unknown> = {}): any {
  return {
    id,
    name: id,
    type: 1, // CombatUnitType.Player —— analyzeOutgoingCCChains 的目标过滤要求
    spec: "265", // Affliction Warlock(具体值不重要,specToString 能吃)
    reaction: 2,
    info: {},
    spellCastEvents: [],
    auraEvents: [],
    damageOut: [],
    damageIn: [],
    healIn: [],
    deathRecords: [],
    advancedActions: [],
    // read by analyzePlayerCCAndTrinket (the trinket binder's CC instances)
    actionIn: [],
    actionOut: [],
    ...over,
  };
}

/** 敌方 e1 身上被 f1 晕住的光环事件对(analyzeOutgoingCCChains 的输入形状)。 */
function stunAuras(
  targetId: string,
  spellId: string,
  fromS: number,
  durS: number,
): any[] {
  return [
    {
      spellId,
      spellName: `Stun${spellId}`,
      srcUnitId: "f1",
      srcUnitName: "f1",
      destUnitId: targetId,
      destUnitName: targetId,
      timestamp: ms(fromS),
      logLine: {
        event: LogEvent.SPELL_AURA_APPLIED,
        timestamp: ms(fromS),
        parameters: [],
      },
      auraType: "DEBUFF",
    },
    {
      spellId,
      spellName: `Stun${spellId}`,
      srcUnitId: "f1",
      srcUnitName: "f1",
      destUnitId: targetId,
      destUnitName: targetId,
      timestamp: ms(fromS + durS),
      logLine: {
        event: LogEvent.SPELL_AURA_REMOVED,
        timestamp: ms(fromS + durS),
        parameters: [],
      },
      auraType: "DEBUFF",
    },
  ];
}

function dmg(
  srcNotUsed: string,
  destId: string,
  atS: number,
  amount: number,
): any {
  return {
    destUnitId: destId,
    effectiveAmount: amount,
    logLine: {
      event: LogEvent.SPELL_DAMAGE,
      timestamp: ms(atS),
      parameters: [],
    },
  };
}

// Kidney Shot 408 是 DR 表里的 Stun 类
const KIDNEY = "408";

function makeCombat(f1: any, e1: any, extraEnemies: any[] = []): any {
  return {
    startTime: MATCH_START,
    endTime: MATCH_START + 300_000,
    // the trinket binder reads the target's CC instances (zone → LoS lookup)
    startInfo: { zoneId: "1505" },
    units: {
      f1,
      e1,
      ...Object.fromEntries(extraEnemies.map((e) => [e.id, e])),
    },
  };
}

describe("extractKillAttempts", () => {
  it("同一 DR 链的两个晕并成一次尝试;超出重置窗(20s)的拆成两次", () => {
    const e1 = unit("e1", {
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5), // 10–15s
        ...stunAuras("e1", KIDNEY, 20, 3), // 间隔 5s < 20s → 同链
        ...stunAuras("e1", KIDNEY, 60, 5), // 距上一段结束 37s > 20s → 新链
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 40_000), dmg("f1", "e1", 62, 40_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts).toHaveLength(2);
    expect(attempts[0].stuns).toHaveLength(2);
    expect(attempts[0].fromSeconds).toBe(10);
    expect(attempts[0].toSeconds).toBe(23);
    expect(attempts[1].stuns).toHaveLength(1);
  });

  it("F16 retest idx 5: a shorter stun applied inside a longer one does not cut the bracket — it ends at the latest end", () => {
    const e1 = unit("e1", {
      auraEvents: [
        ...stunAuras("e1", "119381", 28.178, 3.978), // Leg Sweep to 32.156
        ...stunAuras("e1", "372245", 28.767, 1.504), // Terror of the Skies to 30.271
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 29, 40_000)],
    });
    const [a] = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(a!.stuns).toHaveLength(2);
    expect(a!.toSeconds).toBeCloseTo(32.156, 3);
  });

  it("F16 retest idx 37: a trinket that broke a Fear layered inside a stun bracket is this attempt's trinket", () => {
    const FEAR = "5782";
    const e1 = unit("e1", {
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 3), // 10–13
        ...stunAuras("e1", FEAR, 11.5, 2.5), // to 14.0, taken by the Medallion
        ...stunAuras("e1", KIDNEY, 18, 2), // 18–20, same chain
      ],
      spellCastEvents: [
        {
          spellId: "336126",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: ms(14),
            parameters: [],
          },
        },
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const a = extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0];
    expect(a!.attribution?.trinketed).toBe(true);
  });

  it("fact10 D24 (733ef717 0:09–0:14): a trinket that took off a silence layered into the stun bracket is this attempt's trinket", () => {
    const STRANGULATE = "47476";
    const run = (silenceEndS: number, medallionS: number) => {
      const e1 = unit("e1", {
        auraEvents: [
          ...stunAuras("e1", "853", 9.984, 5.005), // Hammer of Justice
          ...stunAuras("e1", STRANGULATE, 14.299, silenceEndS - 14.299),
        ],
        spellCastEvents: [
          {
            spellId: "336126",
            logLine: {
              event: LogEvent.SPELL_CAST_SUCCESS,
              timestamp: ms(medallionS),
              parameters: [],
            },
          },
        ],
      });
      const f1 = unit("f1", {
        reaction: 1,
        damageOut: [dmg("f1", "e1", 12, 50_000)],
      });
      return extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0]!.attribution
        ?.trinketed;
    };
    // the Medallion removed the Strangulate in its own ms
    expect(run(16.352, 16.352)).toBe(true);
    // a Medallion 2 s after the silence ran out took nothing off
    expect(run(16.352, 18.4)).toBe(false);
  });

  it("codex 20-F25-05 #2: a trinket that took off two roots is the attempt's when either was of it", () => {
    const run = (withSecond: boolean) => {
      const e1 = unit("e1", {
        auraEvents: [
          ...stunAuras("e1", "853", 10, 4), // Hammer of Justice 10–14
          ...stunAuras("e1", "339", 13, 3), // Entangling Roots 13–16
          ...(withSecond ? stunAuras("e1", "102359", 15, 1) : []), // Mass Entanglement 15–16
        ],
        spellCastEvents: [
          {
            spellId: "336126",
            logLine: {
              event: LogEvent.SPELL_CAST_SUCCESS,
              timestamp: ms(16),
              parameters: [],
            },
          },
        ],
      });
      const f1 = unit("f1", {
        reaction: 1,
        damageOut: [dmg("f1", "e1", 12, 50_000)],
      });
      return extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0]!.attribution
        ?.trinketed;
    };
    expect(run(false)).toBe(true);
    // the second root, outside the attempt, does not hide the first
    expect(run(true)).toBe(true);
  });

  it("codex 20-F16-08 #1: a deferral shield's absorb row is not in the bracket figure", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 4) });
    const deferred = {
      ...dmg("f1", "e1", 12, 40_000),
      spellId: "410355",
      logLine: {
        event: LogEvent.SPELL_ABSORBED,
        timestamp: ms(12),
        parameters: [],
      },
    };
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 11, 35_000), deferred],
    });
    const [a] = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(a!.teamDamageToTargetInBracket).toBe(35_000);
  });

  it("伤害地板:控住了但团队伤害 < 30k → 不算尝试(那是 peel/铺垫)", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 5) });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 10_000)],
    });
    expect(extractKillAttempts([f1], [e1], makeCombat(f1, e1))).toHaveLength(0);
  });

  it("击杀记账用 KILL_CREDIT_SLACK_S:span 结束后 5s 内死算转化,之后不算", () => {
    const mk = (deathAtS: number) => {
      const e1 = unit("e1", {
        auraEvents: stunAuras("e1", KIDNEY, 10, 5),
        deathRecords: [{ timestamp: ms(deathAtS) }],
      });
      const f1 = unit("f1", {
        reaction: 1,
        damageOut: [dmg("f1", "e1", 12, 50_000)],
      });
      return extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0];
    };
    expect(mk(19).killed).toBe(true); // 15 + 5 = 20 边界内
    expect(mk(26).killed).toBe(false); // 边界外 → 有归因
    expect(mk(26).attribution?.primary).toBe("pressure");
  });

  it("teamOnTargetPct 按全队、含 slack 窗口:打了 e1 60k / e2 40k → 60%", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 5) });
    const e2 = unit("e2");
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 60_000), dmg("f1", "e2", 13, 40_000)],
    });
    const a = extractKillAttempts([f1], [e1, e2], makeCombat(f1, e1, [e2]))[0];
    expect(a.teamOnTargetPct).toBe(60);
  });

  it("归因优先级:span 内交徽章 → trinketed 压过其余全部", () => {
    // the Medallion at 12 s ends the stun in that ms (fact2 R3: a stun that
    // ran its full length was not broken by a press inside it)
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 10, 2),
      spellCastEvents: [
        {
          spellId: "336126",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: ms(12),
            parameters: [],
          },
        },
      ],
      healIn: [
        {
          effectiveAmount: 999_999,
          logLine: {
            event: LogEvent.SPELL_HEAL,
            timestamp: ms(13),
            parameters: [],
          },
        },
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const a = extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0];
    expect(a.killed).toBe(false);
    expect(a.attribution?.trinketed).toBe(true);
    expect(a.attribution?.outhealed).toBe(true);
    expect(a.attribution?.primary).toBe("trinketed");
  });

  it("被奶回来:span 内治疗 > 伤害且无其他救场 → outhealed", () => {
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 10, 5),
      damageIn: [
        {
          effectiveAmount: 50_000,
          logLine: {
            event: LogEvent.SPELL_DAMAGE,
            timestamp: ms(12),
            parameters: [],
          },
        },
      ],
      healIn: [
        {
          effectiveAmount: 80_000,
          logLine: {
            event: LogEvent.SPELL_HEAL,
            timestamp: ms(13),
            parameters: [],
          },
        },
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const a = extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0];
    expect(a.attribution?.primary).toBe("outhealed");
  });

  it("同一减伤在 span 内反复 APPLIED(变形闪烁)只记一次:知识古树 S2 语料 3 次施放 / 23 次 APPLIED 的形状", () => {
    // 473909 知识古树:MITIGATION_TABLE 30%(GH #44 登记),光环每次形态刷新都
    // 同毫秒 REMOVED+APPLIED 一对;1.5min CD 的墙在一次尝试里不可能交三次。
    const flicker = (atS: number, event: LogEvent): any => ({
      spellId: "473909",
      spellName: "Ancient of Lore",
      srcUnitId: "e1",
      srcUnitName: "e1",
      destUnitId: "e1",
      destUnitName: "e1",
      timestamp: ms(atS),
      logLine: { event, timestamp: ms(atS), parameters: [] },
      auraType: "BUFF",
    });
    const e1 = unit("e1", {
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5),
        flicker(11, LogEvent.SPELL_AURA_APPLIED),
        flicker(12, LogEvent.SPELL_AURA_REMOVED),
        flicker(12, LogEvent.SPELL_AURA_APPLIED),
        flicker(12.02, LogEvent.SPELL_AURA_REMOVED),
        flicker(12.02, LogEvent.SPELL_AURA_APPLIED),
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const a = extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0];
    expect(a.attribution?.defensivePopped).toEqual(["Ancient of Lore"]);
    expect(formatKillAttemptsForContext([a]).join("\n")).toContain(
      "popped Ancient of Lore",
    );
  });

  it("别人给目标上的黑曜鳞片(塑焰者共享,15%)不算目标「交了减伤」;目标自己开的(30%)才算", () => {
    const os = (src: string, atS: number, event: LogEvent): any => ({
      spellId: "363916",
      spellName: "Obsidian Scales",
      srcUnitId: src,
      srcUnitName: src,
      destUnitId: "e1",
      destUnitName: "e1",
      timestamp: ms(atS),
      logLine: { event, timestamp: ms(atS), parameters: [] },
      auraType: "BUFF",
    });
    const f1 = () =>
      unit("f1", { reaction: 1, damageOut: [dmg("f1", "e1", 12, 50_000)] });

    const byAlly = unit("e1", {
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5),
        os("e2", 11, LogEvent.SPELL_AURA_APPLIED),
        os("e2", 23, LogEvent.SPELL_AURA_REMOVED),
      ],
    });
    const a1 = extractKillAttempts(
      [f1()],
      [byAlly],
      makeCombat(f1(), byAlly),
    )[0];
    expect(a1.attribution?.defensivePopped).toEqual([]);

    const bySelf = unit("e1", {
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5),
        os("e1", 11, LogEvent.SPELL_AURA_APPLIED),
        os("e1", 23, LogEvent.SPELL_AURA_REMOVED),
      ],
    });
    const a2 = extractKillAttempts(
      [f1()],
      [bySelf],
      makeCombat(f1(), bySelf),
    )[0];
    expect(a2.attribution?.defensivePopped).toEqual(["Obsidian Scales"]);
  });
});

describe("softerTargetAt(更软目标谓词)", () => {
  // e1 徽章还在(locked)上的失败尝试;e2 交过徽章(prime)在场
  function lockedScenario() {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 5) });
    const e2 = unit("e2", {
      spellCastEvents: [
        {
          spellId: "336126",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: ms(1),
            parameters: [],
          },
        },
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    return { f1, e1, e2, combat: makeCombat(f1, e1, [e2]) };
  }

  it("G2 F-K6: a softer candidate sitting in our own breakable CC is skipped", () => {
    const { e1, e2, combat } = lockedScenario();
    expect(softerTargetAt(e1, [e1, e2], 10, combat)?.name).toBe("e2");
    expect(
      softerTargetAt(e1, [e1, e2], 10, combat, (e) => e.id === "e2"),
    ).toBeNull();
  });

  it("T105 (fact13 D23): a softer candidate inside a full immunity (Divine Shield) is no softer target then", () => {
    const { e1, e2, combat } = lockedScenario();
    // e2's own Divine Shield 5–15 s, as aura rows of its own
    e2.auraEvents = stunAuras("e2", "642", 5, 10).map((a: any) => ({
      ...a,
      srcUnitId: "e2",
      srcUnitName: "e2",
      auraType: "BUFF",
    }));
    expect(softerTargetAt(e1, [e1, e2], 10, combat)).toBeNull();
    expect(softerTargetAt(e1, [e1, e2], 16, combat)?.name).toBe("e2");
  });

  it("uses the relisted immunity end only when visibility confirms the relisting", () => {
    const { f1, e1, e2, combat } = lockedScenario();
    const aura = (id: string) => ({
      ...stunAuras(e2.id, id, 4, 8)[0],
      srcUnitId: e2.id,
      srcUnitName: e2.name,
      auraType: "BUFF",
    });
    e2.spellCastEvents.push({
      spellId: "642",
      destUnitId: e2.id,
      timestamp: ms(1),
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: ms(1),
        parameters: [],
      },
    });
    e2.auraEvents = [
      aura("642"),
      ...Array.from({ length: 6 }, (_, i) => aura(String(900000 + i))),
    ];
    expect(
      extractKillAttempts([f1], [e1, e2], combat)[0]?.softerTarget?.name,
    ).toBe(e2.name);
    e2.auraEvents = [aura("642")];
    expect(
      extractKillAttempts([f1], [e1, e2], makeCombat(f1, e1, [e2]))[0]
        ?.softerTarget,
    ).toBeUndefined();
  });

  it("T105: a school-limited immunity (Cloak of Shadows) does not disqualify the softer candidate", () => {
    const { e1, e2, combat } = lockedScenario();
    e2.auraEvents = stunAuras("e2", "31224", 5, 10).map((a: any) => ({
      ...a,
      srcUnitId: "e2",
      srcUnitName: "e2",
      auraType: "BUFF",
    }));
    expect(softerTargetAt(e1, [e1, e2], 10, combat)?.name).toBe("e2");
  });

  it("G2 F-K6 through extractKillAttempts: our Polymorph on the softer enemy skips it; our Kidney Shot does not", () => {
    const softerWith = (spellId: string) => {
      const { f1, e1, e2 } = lockedScenario();
      // our CC on e2 from 9 to 15 — the attempt on e1 opens at 10
      e2.auraEvents = stunAuras("e2", spellId, 9, 6);
      return extractKillAttempts([f1], [e1, e2], makeCombat(f1, e1, [e2]))[0]!
        .softerTarget;
    };
    // Polymorph (DR Incapacitate): damage would break it — no softer target
    expect(softerWith("118")).toBeUndefined();
    // Kidney Shot (DR Stun): a stunned enemy is still the softer target
    expect(softerWith(KIDNEY)?.name).toBe("e2");
  });

  it("prime 备选已阵亡 → 不进事实块", () => {
    const { f1, e1, e2 } = lockedScenario();
    e2.deathRecords = [{ timestamp: ms(5) }]; // 交过徽章,但 0:05 已倒
    const combat = makeCombat(f1, e1, [e2]);
    const attempts = extractKillAttempts([f1], [e1, e2], combat);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].softerTarget).toBeUndefined();
  });
});

describe("formatKillAttemptsForContext — 徽章在手不是失误(用户裁决 2026-09-22)", () => {
  it("种族技能共享锁内:档位不动,字写 trinket locked(fact7 D17 / D43,用户裁决 2026-10-30)", () => {
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 5, 5),
      spellCastEvents: [
        {
          spellId: "7744", // Will of the Forsaken: 30 s
          spellName: "Will of the Forsaken",
          destUnitId: "e1",
          srcUnitId: "e1",
          timestamp: ms(2),
          logLine: { event: "SPELL_CAST_SUCCESS", timestamp: ms(2) },
        },
      ],
    });
    const e2 = unit("e2");
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 7, 50_000)],
    });
    const attempts = extractKillAttempts(
      [f1],
      [e1, e2],
      makeCombat(f1, e1, [e2]),
    );
    expect(attempts[0]!.opportunity.tier).toBe("locked");
    const text = formatKillAttemptsForContext(attempts).join("\n");
    expect(text).toContain(
      "opportunity: trinket locked by a racial (back 0:32; ",
    );
    expect(text).not.toContain("opportunity: trinket up");
  });
  it("开场同一秒按的徽章不是种族锁:没按种族就不写 locked(codex 03-1)", () => {
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 5.2, 5),
      spellCastEvents: [
        {
          spellId: "336126", // Medallion, 5.8 s: the printed second of the 5.2 s opener
          spellName: "Gladiator's Medallion",
          destUnitId: "e1",
          srcUnitId: "e1",
          timestamp: ms(5.8),
          logLine: { event: "SPELL_CAST_SUCCESS", timestamp: ms(5.8) },
        },
      ],
    });
    const e2 = unit("e2");
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 7, 50_000)],
    });
    const attempts = extractKillAttempts(
      [f1],
      [e1, e2],
      makeCombat(f1, e1, [e2]),
    );
    expect(attempts[0]!.opportunity.tier).toBe("locked");
    const text = formatKillAttemptsForContext(attempts).join("\n");
    expect(text).not.toContain("trinket locked by a racial");
    expect(text).toContain("opportunity: trinket up");
  });
  it("开场之后才按的种族不锁开场:按原始时刻读(codex 03-1)", () => {
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 5.2, 5),
      spellCastEvents: [
        {
          spellId: "7744",
          spellName: "Will of the Forsaken",
          destUnitId: "e1",
          srcUnitId: "e1",
          timestamp: ms(5.8),
          logLine: { event: "SPELL_CAST_SUCCESS", timestamp: ms(5.8) },
        },
      ],
    });
    const e2 = unit("e2");
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 7, 50_000)],
    });
    const attempts = extractKillAttempts(
      [f1],
      [e1, e2],
      makeCombat(f1, e1, [e2]),
    );
    const text = formatKillAttemptsForContext(attempts).join("\n");
    expect(text).not.toContain("trinket locked by a racial");
  });
  it("全员徽章在手(开场形状)→ 行写 no softer target、不出现 locked、汇总计 0", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 5, 5) });
    const e2 = unit("e2"); // 徽章还在
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 7, 50_000)],
    });
    const attempts = extractKillAttempts(
      [f1],
      [e1, e2],
      makeCombat(f1, e1, [e2]),
    );
    const text = formatKillAttemptsForContext(attempts).join("\n");
    expect(text).toContain("opportunity: trinket up (no softer target)");
    expect(text).not.toContain("locked");
    expect(text).toContain("0 opened while a softer target existed.");
  });

  it("槽位没有能按的 PvP 饰品:档位不变,只把字印成真话(裁决 2026-10-31)", async () => {
    await ensureAnalysisData();
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 5, 5),
      info: { equipment: Array.from({ length: 16 }, () => ({ id: "1" })) },
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 7, 50_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts[0].opportunity.tier).toBe("locked");
    const text = formatKillAttemptsForContext(attempts).join("\n");
    expect(text).toContain(
      "opportunity: no pressable PvP trinket (no softer target)",
    );
    expect(text).not.toContain("opportunity: trinket up");
    expect(text).toContain("`no pressable PvP trinket` = the target's");
    expect(text).toContain("not a targeting error");
  });

  it("存在 prime 备选 → 行点名 softer target、汇总计 1", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 5) });
    const e2 = unit("e2", {
      spellCastEvents: [
        {
          spellId: "336126",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: ms(1),
            parameters: [],
          },
        },
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const attempts = extractKillAttempts(
      [f1],
      [e1, e2],
      makeCombat(f1, e1, [e2]),
    );
    expect(attempts[0].softerTarget).toEqual({
      name: "e2",
      tier: "prime",
      wallsInHand: [],
    });
    const text = formatKillAttemptsForContext(attempts).join("\n");
    expect(text).toContain(
      "opportunity: trinket up (softer target then: e2 — PRIME)",
    );
    expect(text).toContain("1 opened while a softer target existed.");
  });
});

describe("formatKillAttemptsForContext", () => {
  it("渲染网格时间、无时长标注、gated 措辞避开门规 regex;空输入零行", () => {
    expect(formatKillAttemptsForContext([])).toHaveLength(0);
    const { f1, e1, e2, combat } = (() => {
      const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 70, 5) });
      const e2 = unit("e2");
      const f1 = unit("f1", {
        reaction: 1,
        damageOut: [dmg("f1", "e1", 71, 50_000)],
      });
      return { f1, e1, e2, combat: makeCombat(f1, e1, [e2]) };
    })();
    const lines = formatKillAttemptsForContext(
      extractKillAttempts([f1], [e1, e2], combat),
    );
    const text = lines.join("\n");
    expect(text).toContain("[1:10–1:15]");
    expect(text).toContain("Summary: 1 attempts");
    // 门规避撞:不出现 "(Ns)" 时长标注,也不出现 "available" 措辞
    expect(text).not.toMatch(/\(\d+s\)/);
    expect(text).not.toContain("available");
  });
});

// ── v2:大招锚定(2026-08-20)────────────────────────────────────────────────

/** 友方 f1 施放 Recklessness(1719,buffs_offensive)的施法事件。 */
function offensiveCast(atS: number): any {
  return {
    spellId: "1719",
    spellName: "Recklessness",
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(atS),
      parameters: [],
    },
  };
}

describe("extractKillAttempts — 大招锚定(v2)", () => {
  it("无晕但大招 span 内对主目标伤害 ≥30k → burst 锚尝试(anchor/开手名/无 DR 档)", () => {
    const e1 = unit("e1");
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(40)],
      damageOut: [dmg("f1", "e1", 42, 60_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.anchor).toBe("burst");
    expect(attempts[0]!.anchorSpellName).toBe("Recklessness");
    expect(attempts[0]!.stuns).toHaveLength(0);
    expect(attempts[0]!.openingDrLevel).toBeUndefined();
  });

  it("fact6 D14 (F20): a press the game refused IMMUNE on the target does not name the burst", () => {
    // 2b3fba97-r0 2:27: Deathmark into Time Stop was named `Deathmark burst`
    const aimed = (spellId: string, spellName: string, atS: number): any => ({
      ...offensiveCast(atS),
      spellId,
      spellName,
      destUnitId: "e1",
      destUnitName: "e1",
    });
    const run = (missesOut: any[]) => {
      const e1 = unit("e1");
      const f1 = unit("f1", {
        reaction: 1,
        spec: "71", // Arms Warrior
        spellCastEvents: [
          aimed("1719", "Recklessness", 40),
          aimed("107574", "Avatar", 40.5),
        ],
        damageOut: [dmg("f1", "e1", 42, 60_000)],
        missesOut,
      });
      return extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    };
    const refused = {
      spellId: "1719",
      missType: "IMMUNE",
      destUnitId: "e1",
      timestamp: ms(40.01),
      logLine: { event: LogEvent.SPELL_MISSED, timestamp: ms(40.01) },
    };
    // control: nothing refused — the first press into the target names it
    expect(run([])[0]!.anchorSpellName).toBe("Recklessness");
    expect(run([refused])[0]!.anchorSpellName).toBe("Avatar");
    // a later DoT tick meeting an immunity is not the press refused
    expect(
      run([
        {
          ...refused,
          timestamp: ms(41),
          logLine: { event: LogEvent.SPELL_PERIODIC_MISSED, timestamp: ms(41) },
        },
      ])[0]!.anchorSpellName,
    ).toBe("Recklessness");
  });

  it("GH #167 (user ruling 2026-11-07): an anchor every press of which was refused keeps its name and says so", () => {
    // 3c0bbb48 r3 2:09: `Ray of Frost (cast into <the target>) burst` with
    // every Ray of Frost into Ice Block — the anchor stays, the clause tells
    const run = (refusedAt: number[], over: Record<string, unknown> = {}) => {
      const e1 = unit("e1");
      const f1 = unit("f1", {
        reaction: 1,
        spec: "71", // Arms Warrior
        spellCastEvents: [
          {
            ...offensiveCast(40),
            destUnitId: "e1",
            destUnitName: "e1",
          },
        ],
        damageOut: [dmg("f1", "e1", 42, 60_000)],
        missesOut: refusedAt.map((s) => ({
          spellId: "1719",
          missType: "IMMUNE",
          destUnitId: "e1",
          timestamp: ms(s),
          logLine: { event: LogEvent.SPELL_MISSED, timestamp: ms(s) },
        })),
        ...over,
      });
      const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
      return {
        a: attempts[0]!,
        text: formatKillAttemptsForContext(attempts).join("\n"),
      };
    };
    const refused = run([40.01]);
    expect(refused.a.anchorAllImmune).toBe(true);
    expect(refused.text).toContain(
      "Recklessness (cast into e1) burst (no stun) | every Recklessness press into the target logged IMMUNE | opportunity:",
    );
    expect(refused.text).toContain(
      "`| every X press into the target logged IMMUNE` after a burst opener",
    );
    // control: the press went in — no clause, no legend
    const landed = run([]);
    expect(landed.a.anchorAllImmune).toBeUndefined();
    expect(landed.text).not.toContain("logged IMMUNE");
    // 1d9b0cbe 2:17: a hit of the caster's NEXT press of it is that press's,
    // not this one landing anyway — the refused press still says so; a hit
    // of its own before then does land it
    const own1719 = (atS: number) => ({
      ...dmg("f1", "e1", atS, 30_000),
      spellId: "1719",
      spellName: "Recklessness",
    });
    const later = (hitAtS: number) =>
      run([40.01], {
        spellCastEvents: [
          { ...offensiveCast(40), destUnitId: "e1", destUnitName: "e1" },
          offensiveCast(46),
        ],
        damageOut: [dmg("f1", "e1", 42, 60_000), own1719(hitAtS)],
      });
    expect(later(46.2).a.anchorAllImmune).toBe(true);
    expect(later(45.8).a.anchorAllImmune).toBeUndefined();
  });

  it("同目标已有重叠晕锚尝试 → 不再另立 burst 尝试(晕锚优先,去重)", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 40, 5) });
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(40)],
      damageOut: [dmg("f1", "e1", 42, 60_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.anchor).toBe("stun");
  });

  it("G2 F-K2: a covered burst cluster that alone reaches the kill is kept; the stun attempt did not get it", () => {
    // Kidney 40–45 (credit to 50); Recklessness from 40 (span to ~52);
    // the target dies at 55 — only the burst's credit window holds it
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 40, 5),
      deathRecords: [{ timestamp: ms(55) }],
    });
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(40)],
      damageOut: [dmg("f1", "e1", 42, 60_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts.map((a) => [a.anchor, a.killed])).toEqual([
      ["stun", false],
      ["burst", true],
    ]);
  });

  it("G2 F-K2: a covered cluster whose death goes to another row stays skipped (no extra FAILED row)", () => {
    // Kidney 40–45 (credit to 50) covers Recklessness 40–52 (credit to 57);
    // a second go at 53 runs past the death at 56, so it gets the kill
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 40, 5),
      deathRecords: [{ timestamp: ms(56) }],
    });
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(40), offensiveCast(53)],
      damageOut: [dmg("f1", "e1", 42, 60_000), dmg("f1", "e1", 54, 60_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts.map((a) => [a.anchor, a.fromSeconds, a.killed])).toEqual([
      ["stun", 40, false],
      ["burst", 53, true],
    ]);
  });

  it("G2: one death, one KILL — the attempt the death fell inside gets it; the other is a failed attempt", () => {
    // Kidney 40–45 credits a death up to 50; a burst opened at 46 (not
    // overlapping the stun) runs past the death at 48
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 40, 5),
      deathRecords: [{ timestamp: ms(48) }],
    });
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(46)],
      damageOut: [dmg("f1", "e1", 42, 60_000), dmg("f1", "e1", 47, 60_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts.filter((a) => a.killed)).toHaveLength(1);
    const kill = attempts.find((a) => a.killed)!;
    expect(kill.anchor).toBe("burst");
    expect(kill.killedAtSeconds).toBeCloseTo(48, 6);
    const other = attempts.find((a) => !a.killed)!;
    expect(other.anchor).toBe("stun");
    expect(other.attribution).toBeDefined();
  });

  it("G2 F-K1: a death credited to a KILL in its slack is not 'outside every attempt window'", () => {
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 10, 5),
      deathRecords: [{ timestamp: ms(18) }],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts[0]!.killed).toBe(true);
    const text = formatKillAttemptsForContext(attempts, [18, 70]).join("\n");
    // 18 s is the KILL's death (in the slack after 15 s); 70 s is outside
    expect(text).toContain(
      "Enemy deaths this round: 2 (1 outside every attempt window)",
    );
  });

  it("大招 span 内伤害 <30k → 不算尝试(同一伤害地板)", () => {
    const e1 = unit("e1");
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(40)],
      damageOut: [dmg("f1", "e1", 42, 10_000)],
    });
    expect(extractKillAttempts([f1], [e1], makeCombat(f1, e1))).toHaveLength(0);
  });

  it("formatter:burst 行带「burst (no stun)」,Summary 报锚定拆分", () => {
    const e1 = unit("e1");
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(40)],
      damageOut: [dmg("f1", "e1", 42, 60_000)],
    });
    const text = formatKillAttemptsForContext(
      extractKillAttempts([f1], [e1], makeCombat(f1, e1)),
    ).join("\n");
    expect(text).toContain("Recklessness burst (no stun)");
    expect(text).toContain("0 stun-anchored, 1 burst-anchored");
    expect(text).not.toMatch(/\(\d+s\)/);
    // advice repair 03 (C13): the words date the attempt, they are not a
    // statement about the bracket — legended when a row carries them
    expect(text.split("\n")).toContain(KILL_ATTEMPTS_BURST_ANCHOR_LEGEND);
    for (const part of [
      "the attempt was found from the offensive cooldown X, not from a stun chain",
      "The words say nothing about the bracket: it need not start at X's press",
      "the target may have been stunned or otherwise controlled at its start or inside it",
    ])
      expect(KILL_ATTEMPTS_BURST_ANCHOR_LEGEND).toContain(part);
    // scan5 readers find rows by ` burst (no stun) ` and by the bracket head
    expect(KILL_ATTEMPTS_BURST_ANCHOR_LEGEND).not.toContain(
      " burst (no stun) ",
    );
  });

  // codex 03c-r1: the bracket of a burst-anchored row need not start at the
  // cooldown's press — a start inside the target's pressed Spirit of
  // Redemption form is moved to the form's end, and the row still names X
  it("burst 行的括号起点可以不是大招按下的时刻,图例不说它从 X 起算", () => {
    const form = (at: number, event: LogEvent) => ({
      spellId: "215769",
      spellName: "Spirit of Redemption",
      srcUnitId: "e1",
      srcUnitName: "e1",
      destUnitId: "e1",
      destUnitName: "e1",
      timestamp: ms(at),
      logLine: { event, timestamp: ms(at), parameters: [] },
      auraType: "BUFF",
    });
    const e1 = unit("e1", {
      auraEvents: [
        form(16.4, LogEvent.SPELL_AURA_APPLIED),
        form(25.4, LogEvent.SPELL_AURA_REMOVED),
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(20)],
      damageOut: [dmg("f1", "e1", 26, 60_000)],
    });
    const text = formatKillAttemptsForContext(
      extractKillAttempts([f1], [e1], makeCombat(f1, e1)),
    ).join("\n");
    // pressed at 0:20, the bracket opens at 0:25
    expect(text).toMatch(
      /\[0:25[–-]0:\d\d\] on .* — Recklessness burst \(no stun\)/,
    );
    expect(text.split("\n")).toContain(KILL_ATTEMPTS_BURST_ANCHOR_LEGEND);
    expect(KILL_ATTEMPTS_BURST_ANCHOR_LEGEND).not.toContain("dated");
  });

  // 2026-09-15 Opus baseline: 230/309 prompts carried a client-locale name,
  // 328 runs from `popped …` and 93 from `saved by external (…)` — both
  // printed the logged aura/cast name raw instead of resolving it.
  it("popped / external names render in English even when the log is zh-client", async () => {
    await ensureAnalysisData();
    const ASTRAL_SHIFT = "108271";
    const e1 = unit("e1", {
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5),
        {
          spellId: ASTRAL_SHIFT,
          spellName: "星界转移",
          srcUnitId: "e1",
          srcUnitName: "e1",
          destUnitId: "e1",
          destUnitName: "e1",
          timestamp: ms(12),
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: ms(12),
            parameters: [],
          },
          auraType: "BUFF",
        },
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const a = extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0];
    expect(a.attribution?.primary).toBe("defensive");
    const text = formatKillAttemptsForContext([a]).join("\n");
    expect(text).toContain("popped Astral Shift");
    expect(text).not.toContain("星界转移");
  });
});

describe("formatKillAttemptsForContext — enemy deaths outside attempt windows are a time test (codex review of batch 8)", () => {
  it("a death inside an attempt's window on ANOTHER target is not 'outside every attempt window'", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 5, 5) });
    const e2 = unit("e2");
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 7, 50_000)],
    });
    const [a] = extractKillAttempts([f1], [e1, e2], makeCombat(f1, e1, [e2]));
    const inside = formatKillAttemptsForContext(
      [a!],
      [a!.fromSeconds + 1],
    ).join("\n");
    expect(inside).toContain("Enemy deaths this round: 1.");
    expect(inside).not.toContain("outside every attempt window");
    const after = formatKillAttemptsForContext([a!], [a!.toSeconds + 20]).join(
      "\n",
    );
    expect(after).toContain("(1 outside every attempt window)");
  });
});

/**
 * Triage 2026-09-29, enemy-def F-E7 / F-E4 / F-E9 (rulings A11, A20, U3): the
 * enemy-only save sets are failure causes, through the same predicate the
 * [ENEMY DEF] line renders from.
 */
describe("extractKillAttempts — enemy-only saves are failure causes", () => {
  const press = (spellId: string, dest: string, atS: number): any => ({
    spellId,
    spellName: `S${spellId}`,
    destUnitId: dest,
    destUnitName: dest,
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(atS),
      parameters: [],
    },
  });
  const attacker = () =>
    unit("f1", { reaction: 1, damageOut: [dmg("f1", "e1", 12, 50_000)] });

  it("the target's own Dark Pact inside the span → the self-save cause, worded `popped Dark Pact`", async () => {
    await ensureAnalysisData();
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 10, 5),
      spellCastEvents: [press("108416", "0000000000000000", 11)],
    });
    const f1 = attacker();
    const [a] = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(a.attribution?.primary).toBe("self-saved");
    // user ruling 2026-10-11: the word states the press, not a purpose
    const block = formatKillAttemptsForContext([a]).join("\n");
    expect(block).toMatch(/FAILED: popped Dark Pact$/m);
    expect(block).not.toContain("self-saved (");
    // … and each word is legended only where a line carries it
    expect(block).toContain(KILL_ATTEMPTS_POPPED_LEGEND);
    expect(block).not.toContain(KILL_ATTEMPTS_PROC_LEGEND);
  });

  it("a teammate's Lay on Hands or Leap of Faith on the target → saved by external, one name per spell", async () => {
    await ensureAnalysisData();
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 5) });
    const e2 = unit("e2", {
      spellCastEvents: [
        press("73325", "e1", 11),
        press("73325", "e1", 13),
        press("471195", "e1", 14),
      ],
    });
    const f1 = attacker();
    const [a] = extractKillAttempts([f1], [e1, e2], makeCombat(f1, e1, [e2]));
    expect(a.attribution?.primary).toBe("external");
    expect(a.attribution?.externalReceived).toEqual([
      "Leap of Faith",
      "Lay on Hands",
    ]);
  });

  it("a wall an ally put on the target is an external, by the aura's source (fact8 D2 / D20)", async () => {
    await ensureAnalysisData();
    const IRONBARK = "102342";
    const TIME_DILATION = "357170";
    const auraEv = (id: string, atS: number, event: LogEvent): any => ({
      spellId: id,
      spellName: `S${id}`,
      srcUnitId: "e2",
      srcUnitName: "e2",
      destUnitId: "e1",
      destUnitName: "e1",
      timestamp: ms(atS),
      logLine: { event, timestamp: ms(atS), parameters: [] },
      auraType: "BUFF",
    });
    for (const id of [IRONBARK, TIME_DILATION]) {
      const e1 = unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraEv(id, 11, LogEvent.SPELL_AURA_APPLIED),
          auraEv(id, 14, LogEvent.SPELL_AURA_REMOVED),
        ],
      });
      const e2 = unit("e2");
      const f1 = attacker();
      const [a] = extractKillAttempts([f1], [e1, e2], makeCombat(f1, e1, [e2]));
      expect(a.attribution?.primary, id).toBe("external");
      expect(a.attribution?.defensivePopped, id).toEqual([]);
      expect(a.attribution?.externalReceived, id).toHaveLength(1);
    }
  });

  it("Roar of Sacrifice the target cast on ITSELF is its self-save; cast on a teammate it is not this target's save", async () => {
    await ensureAnalysisData();
    const onSelf = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 10, 5),
      spellCastEvents: [press("53480", "e1", 11)],
    });
    const f1 = attacker();
    expect(
      extractKillAttempts([f1], [onSelf], makeCombat(f1, onSelf))[0].attribution
        ?.primary,
    ).toBe("self-saved");
    const onMate = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 10, 5),
      spellCastEvents: [press("53480", "e2", 11)],
    });
    const e2 = unit("e2");
    const f2 = attacker();
    expect(
      extractKillAttempts([f2], [onMate, e2], makeCombat(f2, onMate, [e2]))[0]
        .attribution?.primary,
    ).toBe("pressure");
  });
});

/** enemy-def F-E5 / F-E6 (ruling A25): an immunity-kind save inside the span
 * reads "forced a full immunity", whoever applied the aura. Ruling D8
 * (2026-10-10) took Feign Death, Nature's Guardian, Cheat Death and Cauterize
 * out of that kind: they take the self-save's place — worded `popped Feign
 * Death` (a press, user ruling 2026-10-11) and `self-saved (X)` for the three
 * procs, which nobody pressed. */
describe("extractKillAttempts — immunity-kind saves are immunity-baited; the effect saves are self-saved (ruling D8)", () => {
  const auraOn = (spellId: string, src: string, atS: number): any => ({
    spellId,
    spellName: `S${spellId}`,
    srcUnitId: src,
    srcUnitName: src,
    destUnitId: "e1",
    destUnitName: "e1",
    timestamp: ms(atS),
    logLine: {
      event: LogEvent.SPELL_AURA_APPLIED,
      timestamp: ms(atS),
      parameters: [],
    },
    auraType: "BUFF",
  });
  const attempt = (e1: any) => {
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    return extractKillAttempts([f1], [e1], makeCombat(f1, e1))[0];
  };

  it.each([
    ["378441", "e1", "Time Stop on itself"],
    ["11327", "e1", "Vanish"],
    [
      "228050",
      "guardian",
      "Guardian of the Forgotten Queen, applied by the summon",
    ],
  ])("aura %s from %s (%s) → immunity-baited", async (id, src) => {
    await ensureAnalysisData();
    const a = attempt(
      unit("e1", {
        auraEvents: [...stunAuras("e1", KIDNEY, 10, 5), auraOn(id, src, 12)],
      }),
    );
    expect(a.attribution?.primary).toBe("immunity-baited");
  });

  // T235 (codex 85-tk-L2-T235-2b #2): the cast the immunity stands for is
  // not named again as the external beside a trinket
  it("a trinket beside an ally's Guardian of the Forgotten Queen: the immunity, not also an external", async () => {
    await ensureAnalysisData();
    const TRINKET_ID = "336126";
    const cast = (id: string, dest: string, atS: number): any => ({
      spellId: id,
      spellName: `S${id}`,
      destUnitId: dest,
      destUnitName: dest,
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: ms(atS),
        parameters: [],
      },
    });
    const e1 = unit("e1", {
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 2),
        auraOn("228050", "guardian", 12.6),
      ],
      spellCastEvents: [cast(TRINKET_ID, "0000000000000000", 12)],
    });
    const e2 = unit("e2", { spellCastEvents: [cast("228049", "e1", 12.5)] });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 11, 50_000)],
    });
    const a = extractKillAttempts([f1], [e1, e2], makeCombat(f1, e1, [e2]))[0];
    expect(a.attribution?.primary).toBe("trinketed");
    expect(a.attribution?.immunityBaited).toBe(true);
    const line = formatKillAttemptsForContext([a]).find((l) =>
      l.includes("| FAILED: "),
    )!;
    expect(line).toContain("target trinketed out; forced a full immunity");
    expect(line).not.toContain("saved by external");
  });

  const heal = (atS: number): any => ({
    spellId: "31616",
    srcUnitId: "e1",
    destUnitId: "e1",
    effectiveAmount: 10,
    logLine: {
      event: LogEvent.SPELL_HEAL,
      timestamp: ms(atS),
      parameters: [],
    },
  });
  const auraOff = (spellId: string, src: string, atS: number): any => ({
    ...auraOn(spellId, src, atS),
    logLine: {
      event: LogEvent.SPELL_AURA_REMOVED,
      timestamp: ms(atS),
      parameters: [],
    },
  });
  const text = (a: any): string => formatKillAttemptsForContext([a]).join("\n");

  // The attempt is Kidney Shot 10–15 s; its kill-credit slack runs to 20 s.
  it.each([
    ["202748", "Feign Death"],
    ["45182", "Cheat Death"],
    ["87023", "Cauterize"],
  ])(
    "ruling D8: aura %s (%s) inside the span → self-saved, not a forced immunity (it was immunity-baited)",
    async (id, name) => {
      await ensureAnalysisData();
      const a = attempt(
        unit("e1", {
          auraEvents: [...stunAuras("e1", KIDNEY, 10, 5), auraOn(id, "e1", 12)],
        }),
      );
      expect(a.attribution?.immunityBaited).toBe(false);
      expect(a.attribution?.primary).toBe("self-saved");
      expect(a.attribution?.selfSaved).toEqual([name]);
      // Feign Death is a press; Cheat Death and Cauterize fired on their own
      expect(text(a)).toMatch(
        new RegExp(
          name === "Feign Death"
            ? "FAILED: popped Feign Death$"
            : `FAILED: self-saved \\(${name}\\)$`,
          "m",
        ),
      );
      expect(text(a).includes(KILL_ATTEMPTS_PROC_LEGEND)).toBe(
        name !== "Feign Death",
      );
      expect(text(a)).not.toContain("forced a full immunity");
    },
  );

  // B192 review 3 (b4112ca9 r1 0:39): Well-Honed Instincts' Frenzied
  // Regeneration — the aura and the proc's marker 382912 in one millisecond,
  // no cast row — is the talent's cast, not a press: `self-saved (…)`. The
  // druid's own press of it stays `popped` — and so does a proc's activation
  // with the druid's own press of it inside the span too (review 4, 36-3
  // 0:30 then 0:32).
  const frCast = (atS: number): any => ({
    spellId: "22842",
    srcUnitId: "e1",
    destUnitId: "e1",
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(atS),
      parameters: [],
    },
  });
  it.each([
    ["proc", "self-saved \\(Frenzied Regeneration\\)"],
    ["press", "popped Frenzied Regeneration"],
    ["proc then press", "popped Frenzied Regeneration"],
  ])(
    "Frenzied Regeneration inside the span, %s → FAILED: %s",
    async (kind, cause) => {
      await ensureAnalysisData();
      const proc = kind !== "press";
      const a = attempt(
        unit("e1", {
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraOn("22842", "e1", 12),
            ...(proc ? [auraOn("382912", "e1", 12)] : []),
            ...(kind === "proc then press" ? [auraOn("22842", "e1", 14)] : []),
          ],
          spellCastEvents:
            kind === "press"
              ? [frCast(12)]
              : kind === "proc then press"
                ? [frCast(14)]
                : [],
        }),
      );
      expect(a.attribution?.selfSaved).toEqual(["Frenzied Regeneration"]);
      expect(text(a)).toMatch(new RegExp(`FAILED: ${cause}$`, "m"));
      expect(text(a).includes(KILL_ATTEMPTS_PROC_LEGEND)).toBe(kind === "proc");
    },
  );
  it("review 4 (d59fd620 r1): the proc ended before the attempt, the press before it covers it → popped … [up since the press]", async () => {
    await ensureAnalysisData();
    const a = attempt(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraOn("22842", "e1", 8.4),
          auraOn("382912", "e1", 8.4),
          auraOff("22842", "e1", 8.8),
          auraOn("22842", "e1", 9),
        ],
        spellCastEvents: [frCast(9)],
      }),
    );
    expect(text(a)).toMatch(
      /FAILED: popped Frenzied Regeneration \[up since 0:09\]$/m,
    );
    expect(text(a)).toContain("Frenzied Regeneration already up since 0:09");
  });

  it("ruling D8: a Nature's Guardian heal on itself inside the span → self-saved (it was immunity-baited); outside it → not a cause", async () => {
    await ensureAnalysisData();
    const inside = attempt(
      unit("e1", {
        auraEvents: stunAuras("e1", KIDNEY, 10, 5),
        healIn: [heal(13)],
      }),
    );
    expect(inside.attribution?.immunityBaited).toBe(false);
    expect(inside.attribution?.primary).toBe("self-saved");
    expect(text(inside)).toContain("FAILED: self-saved (Nature's Guardian)");
    const later = attempt(
      unit("e1", {
        auraEvents: stunAuras("e1", KIDNEY, 10, 5),
        healIn: [heal(60)],
      }),
    );
    expect(later.attribution?.immunityBaited).toBe(false);
    expect(later.attribution?.selfSaved).toEqual([]);
  });

  it("ruling D8: the four take the self-save's window — one in the 5 s after the span is not the cause (as an immunity it was)", async () => {
    await ensureAnalysisData();
    // each falls through to the next cause in the order. The fixture's target
    // record holds no damage, so the heal row alone reads "healed through".
    for (const [e1, next] of [
      [
        unit("e1", {
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraOn("202748", "e1", 17),
          ],
        }),
        "pressure",
      ],
      [
        unit("e1", {
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraOn("87023", "e1", 17),
          ],
        }),
        "pressure",
      ],
      [
        unit("e1", {
          auraEvents: stunAuras("e1", KIDNEY, 10, 5),
          healIn: [heal(17)],
        }),
        "outhealed",
      ],
    ] as const) {
      const a = attempt(e1);
      expect(a.attribution?.immunityBaited).toBe(false);
      expect(a.attribution?.selfSaved).toEqual([]);
      expect(a.attribution?.primary).toBe(next);
    }
    // a real immunity in that slack still ends the go (ruling A29)
    const shield = attempt(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraOn("642", "e1", 17),
        ],
      }),
    );
    expect(shield.attribution?.primary).toBe("immunity-baited");
  });

  it("ruling D8, rule 2: Feign Death's shield still up when the attempt began is the save, with its second; a proc that fired before it is not", async () => {
    await ensureAnalysisData();
    const feign = attempt(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraOn("202748", "e1", 9.2),
          auraOff("202748", "e1", 11.2),
        ],
      }),
    );
    expect(feign.attribution?.primary).toBe("self-saved");
    expect(text(feign)).toContain("FAILED: popped Feign Death [up since 0:09]");
    // the shield had already dropped: nothing
    const dropped = attempt(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraOn("202748", "e1", 7),
          auraOff("202748", "e1", 9),
        ],
      }),
    );
    expect(dropped.attribution?.selfSaved).toEqual([]);
    // Cauterize fired at 8 s; its burn runs to 14 s, across the attempt's
    // start — the proc is a moment, and that moment was before the attempt
    for (const id of ["87023", "45182"]) {
      const proc = attempt(
        unit("e1", {
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraOn(id, "e1", 8),
            auraOff(id, "e1", 14),
          ],
        }),
      );
      expect(proc.attribution?.selfSaved, id).toEqual([]);
      expect(proc.attribution?.immunityBaited, id).toBe(false);
    }
  });

  it("T328 (user ruling 2026-11-28): 不死光环在尝试开始时还在 → self-saved;光环已经结束 → 不算", async () => {
    await ensureAnalysisData();
    for (const [id, name, len] of [
      ["1265600", "Kill or Be Killed", 8],
      ["116888", "Purgatory", 3],
    ] as const) {
      // fired before the attempt (10–15 s), the aura still up at its start
      const up = attempt(
        unit("e1", {
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraOn(id, "e1", 9),
            auraOff(id, "e1", 9 + len),
          ],
        }),
      );
      expect(up.attribution?.selfSaved, id).toEqual([name]);
      expect(up.attribution?.primary, id).toBe("self-saved");
      expect(up.attribution?.immunityBaited, id).toBe(false);
      // the aura ended before the attempt began: not its cause
      const over = attempt(
        unit("e1", {
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraOn(id, "e1", 9 - len - 1),
            auraOff(id, "e1", 8.5),
          ],
        }),
      );
      expect(over.attribution?.selfSaved, id).toEqual([]);
    }
  });

  it("ruling D8: the existing order holds — a real immunity or a wall in the same attempt still comes first; self-saves list in log order", async () => {
    await ensureAnalysisData();
    const withShield = attempt(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraOn("202748", "e1", 11),
          auraOn("642", "e1", 13),
        ],
      }),
    );
    expect(withShield.attribution?.primary).toBe("immunity-baited");
    const withWall = attempt(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraOn("202748", "e1", 11),
          auraOn("22812", "e1", 13),
        ],
      }),
    );
    expect(withWall.attribution?.primary).toBe("defensive");
    expect(text(withWall)).toContain("FAILED: popped Barkskin");
    // Dark Pact pressed at 13 s, the feign at 11 s
    const two = attempt(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraOn("202748", "e1", 11),
        ],
        spellCastEvents: [
          {
            spellId: "108416",
            spellName: "S108416",
            destUnitId: "0000000000000000",
            destUnitName: "",
            logLine: {
              event: LogEvent.SPELL_CAST_SUCCESS,
              timestamp: ms(13),
              parameters: [],
            },
          },
        ],
      }),
    );
    expect(two.attribution?.selfSaved).toEqual(["Feign Death", "Dark Pact"]);
    expect(text(two)).toMatch(/FAILED: popped Feign Death\/Dark Pact$/m);
  });
});

/** enemy-def F-E1a: Blur's wall is logged as aura 212800 while its table row
 * is the cast 198589 — the attribution resolves the aura to that row. */
describe("extractKillAttempts — a cast-keyed wall found under its aura id", () => {
  it("Blur (aura 212800) inside the span → popped Blur", async () => {
    await ensureAnalysisData();
    const e1 = unit("e1", {
      spec: "577",
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5),
        {
          spellId: "212800",
          spellName: "疾影",
          srcUnitId: "e1",
          srcUnitName: "e1",
          destUnitId: "e1",
          destUnitName: "e1",
          timestamp: ms(12),
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: ms(12),
            parameters: [],
          },
          auraType: "BUFF",
        },
      ],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const [a] = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(a.attribution?.primary).toBe("defensive");
    expect(formatKillAttemptsForContext([a]).join("\n")).toContain(
      "FAILED: popped Blur",
    );
  });
});

/**
 * Triage 2026-09-29, enemy-def F-E22 + crisis-external F-E22b + F-E24 + the
 * Anti-Magic Shell gate (rulings A29, A30, A′4, A7-补): what window each
 * failure cause is read over, and when a school-limited save counts.
 */
describe("attributeFailure — windows, bound trinket, school gates", () => {
  const POLYMORPH = "118";
  const BARKSKIN = "22812";
  const DIVINE_SHIELD = "642";
  const BOP = "1022";
  const AMS = "48707";
  const GUARDIAN_SPIRIT = "47788";
  const BOSAC = "6940";
  const TRINKET = "336126";
  const MASS_INVISIBILITY = "414664";
  const BURROW = "409293";
  const TIME_STOP = "378441";

  const auraEv = (
    spellId: string,
    src: string,
    dest: string,
    atS: number,
    event: LogEvent,
  ): any => ({
    spellId,
    spellName: `S${spellId}`,
    srcUnitId: src,
    srcUnitName: src,
    destUnitId: dest,
    destUnitName: dest,
    timestamp: ms(atS),
    logLine: { event, timestamp: ms(atS), parameters: [] },
    auraType: "BUFF",
  });
  const up = (
    id: string,
    src: string,
    dest: string,
    fromS: number,
    toS: number,
  ) => [
    auraEv(id, src, dest, fromS, LogEvent.SPELL_AURA_APPLIED),
    auraEv(id, src, dest, toS, LogEvent.SPELL_AURA_REMOVED),
  ];
  const press = (spellId: string, dest: string, atS: number): any => ({
    spellId,
    spellName: `S${spellId}`,
    destUnitId: dest,
    destUnitName: dest,
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(atS),
      parameters: [],
    },
  });
  /** team damage on e1 at 12 s in one school (0x1 physical, 0x20 shadow) */
  const hit = (school: string, amount = 50_000): any => ({
    ...dmg("f1", "e1", 12, amount),
    spellSchoolId: school,
  });
  const attacker = (hits: any[] = [hit("0x1")]) =>
    unit("f1", { reaction: 1, damageOut: hits });
  // the stun runs 10–15 s; the kill-credit slack ends at 20 s
  const stunned = (over: Record<string, unknown> = {}) =>
    unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 5), ...over });
  // One hit is one record on both sides of a parsed log: the attacker's
  // `damageOut` and the victim's `damageIn` (the school share reads the
  // victim's, so a pet's hits and absorbed hits are in it).
  const run = (
    e1: any,
    f1 = attacker(),
    mates: any[] = [],
    defensiveState?: DefensiveState,
  ) => {
    const target = {
      ...e1,
      damageIn: [
        ...(e1.damageIn ?? []),
        ...f1.damageOut.filter((d: any) => d.destUnitId === e1.id),
      ],
    };
    return extractKillAttempts(
      [f1],
      [target, ...mates],
      makeCombat(f1, target, mates),
      defensiveState,
    )[0];
  };
  /** a hit on e1 at 12 s that a shield ate whole (SPELL_ABSORBED, spell form) */
  const eaten = (school: string, amount: number): any => ({
    spellId: "48707",
    spellName: "Anti-Magic Shell",
    srcUnitId: "e1",
    destUnitId: "e1",
    attackerId: "f1",
    attackSpellId: "999999999",
    absorbedAmount: amount,
    timestamp: ms(12),
    logLine: {
      event: "SPELL_ABSORBED",
      timestamp: ms(12),
      parameters: [0, 0, 0, 0, 0, 0, 0, 0, 999999999, "x", school],
    },
  });

  it("rule 3′: a wall popped in the slack after the span is not the cause; one popped inside it is", async () => {
    await ensureAnalysisData();
    const after = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BARKSKIN, "e1", "e1", 17, 29),
        ],
      }),
    );
    expect(after.attribution?.defensivePopped).toEqual([]);
    expect(after.attribution?.primary).toBe("pressure");
    const inside = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BARKSKIN, "e1", "e1", 13, 25),
        ],
      }),
    );
    expect(inside.attribution?.primary).toBe("defensive");
  });

  it("rule 2: a wall already up when the attempt began is the cause, rendered with the second it went up", async () => {
    await ensureAnalysisData();
    const a = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BARKSKIN, "e1", "e1", 4.3, 16.3),
        ],
      }),
    );
    expect(a.attribution?.primary).toBe("defensive");
    expect(formatKillAttemptsForContext([a]).join("\n")).toContain(
      "FAILED: popped Barkskin [up since 0:04]",
    );
    // one that had already ended before the attempt is nothing
    const ended = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BARKSKIN, "e1", "e1", 1, 9),
        ],
      }),
    );
    expect(ended.attribution?.primary).toBe("pressure");
  });

  it("Greater Invisibility is no cause of a kill attempt (user ruling R58: no wall, no immunity) — up before it, seen to end inside it, or pressed inside it", async () => {
    await ensureAnalysisData();
    const GREATER_INVIS_AURA = "110960"; // cast 110959; no table row
    const applied = (atS: number) =>
      auraEv(GREATER_INVIS_AURA, "e1", "e1", atS, LogEvent.SPELL_AURA_APPLIED);
    for (const auraEvents of [
      // no REMOVED in the log
      [...stunAuras("e1", KIDNEY, 10, 5), applied(4)],
      // the log saw it end after the attempt began (D6 called this a cause)
      [
        ...stunAuras("e1", KIDNEY, 10, 5),
        ...up(GREATER_INVIS_AURA, "e1", "e1", 4, 13),
      ],
      // pressed inside the attempt
      [...stunAuras("e1", KIDNEY, 10, 5), applied(12)],
    ]) {
      const a = run(stunned({ auraEvents }));
      expect(a.attribution?.defensivePopped).toEqual([]);
      expect(a.attribution?.primary).not.toBe("defensive");
      expect(formatKillAttemptsForContext([a]).join("\n")).not.toContain(
        "Greater Invisibility",
      );
    }
    // every other wall keeps the cap (P-FU-b8 names the unseen carriers only):
    // a Barkskin with no logged REMOVED is still up when the attempt begins
    const barkskinUnseen = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraEv(BARKSKIN, "e1", "e1", 4.3, LogEvent.SPELL_AURA_APPLIED),
        ],
      }),
    );
    expect(barkskinUnseen.attribution?.defensivePopped).toEqual(["Barkskin"]);
  });

  it("the legend names the auras that are never a cause `already up` on the cap alone — the predicate's own set", () => {
    expect([...SAVE_AURA_END_UNSEEN_NAMES]).toEqual([
      "Burrow",
      "Vanish",
      "Mass Invisibility",
    ]);
    expect(KILL_ATTEMPTS_END_UNSEEN_LEGEND).toContain(
      "  Burrow / Vanish / Mass Invisibility: ",
    );
  });

  it("the save window is the attempt as it renders: a wall in the span's last rendered second counts, one in the next does not", async () => {
    await ensureAnalysisData();
    // Kidney 10–15.5 s renders [0:10–0:15]
    const at = (fromS: number) =>
      run(
        unit("e1", {
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5.5),
            ...up(BARKSKIN, "e1", "e1", fromS, fromS + 8),
          ],
        }),
      );
    expect(at(15.4).attribution?.primary).toBe("defensive");
    expect(at(15.6).attribution?.primary).toBe("defensive"); // also 0:15
    expect(at(16.1).attribution?.primary).toBe("pressure"); // 0:16
  });

  it("an immunity keeps the slack: popped after the span, inside the credit window, it still ends the go", async () => {
    await ensureAnalysisData();
    const a = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(DIVINE_SHIELD, "e1", "e1", 17, 25),
        ],
      }),
    );
    expect(a.attribution?.primary).toBe("immunity-baited");
  });

  it("rule 2 for an immunity: one already up when the attempt began says since when; a 'moment' immunity whose aura lingers is not a cause", async () => {
    await ensureAnalysisData();
    // Blessing of Protection up 4.3–14.3 s, a physical go at 10–15 s
    const bop = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BOP, "e2", "e1", 4.3, 14.3),
        ],
      }),
    );
    expect(bop.attribution?.primary).toBe("immunity-baited");
    expect(bop.attribution?.immunityUpSinceS).toBeCloseTo(4.3, 6);
    expect(formatKillAttemptsForContext([bop]).join("\n")).toContain(
      "FAILED: forced a full immunity [up since 0:04] (Blessing of Protection, a win — re-open after it drops)",
    );
    // Mass Invisibility (aura 414664) counts exactly like Vanish (user ruling
    // U-KA3b, 2026-10-06): up on the target as the attempt began, it is why
    // the attempt failed. Until then it was a 'moment' immunity and this
    // attempt read "pressure".
    const massInvis = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(MASS_INVISIBILITY, "e2", "e1", 9.5, 10.4),
        ],
      }),
    );
    expect(massInvis.attribution?.primary).toBe("immunity-baited");
    expect(massInvis.attribution?.immunityUpSinceS).toBeCloseTo(9.5, 6);
    // …and gone before the attempt began, it is nothing
    const massInvisOver = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(MASS_INVISIBILITY, "e2", "e1", 4, 4.6),
        ],
      }),
    );
    expect(massInvisOver.attribution?.immunityBaited).toBe(false);
    // User ruling P-FU-b8 (option C): only an aura the log SAW end. A Mass
    // Invisibility whose REMOVED was never logged is closed at its official
    // 12 s by the interval builder (`inferredEnd`) — "up" at the attempt's
    // start by that cap alone, with a stun landing on the target.
    const massInvisUnseen = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraEv(MASS_INVISIBILITY, "e2", "e1", 4, LogEvent.SPELL_AURA_APPLIED),
        ],
      }),
    );
    expect(massInvisUnseen.attribution?.immunityBaited).toBe(false);
    // the same for Vanish and Burrow: one rule for the ruled-in auras
    for (const id of ["11327", BURROW]) {
      const unseen = run(
        stunned({
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraEv(id, "e1", "e1", 9, LogEvent.SPELL_AURA_APPLIED),
          ],
        }),
      );
      expect(unseen.attribution?.immunityBaited, id).toBe(false);
    }
    // User ruling 2026-11-27 (pipeline T325): a Vanish pressed inside the
    // attempt whose end the log never shows, and whose holder then acted —
    // its own opener 1.3 s in, before the 1.5 s official length — forced
    // nothing (D47's rule, beyond Mass Invisibility). With no own action it
    // ran its length and still counts.
    const swingAt = (atS: number): any => ({
      srcUnitId: "f1",
      destUnitId: "e1",
      timestamp: ms(atS),
      logLine: {
        event: LogEvent.SWING_DAMAGE,
        timestamp: ms(atS),
        parameters: [],
      },
    });
    const vanishPress = (acted: boolean, swingS?: number) =>
      run(
        stunned({
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraEv("11327", "e1", "e1", 12.5, LogEvent.SPELL_AURA_APPLIED),
          ],
          ...(swingS === undefined ? {} : { damageIn: [swingAt(swingS)] }),
          spellCastEvents: acted
            ? [
                {
                  ...press("1833", "f1", 13.8),
                  srcUnitId: "e1",
                  srcUnitName: "e1",
                },
              ]
            : [],
        }),
      );
    expect(vanishPress(true).attribution?.immunityBaited).toBe(false);
    expect(vanishPress(false).attribution?.immunityBaited).toBe(true);
    // …and is named as that, in the immunity's place (user-approved wording
    // 2026-11-28), not left to fall through to `not enough damage`
    const acted = vanishPress(true);
    expect(acted.attribution?.stealthSelfEnded).toEqual([
      { name: "Vanish", fromS: 12.5, endS: 13.8 },
    ]);
    expect(acted.attribution?.primary).toBe("immunity-baited");
    const actedText = formatKillAttemptsForContext([acted]).join("\n");
    expect(actedText).toContain(
      "FAILED: Vanish (0:12) ended by the target's own action 1.3 s in",
    );
    expect(actedText).toContain(KILL_ATTEMPTS_STEALTH_SELF_ENDED_LEGEND);
    // User ruling 2026-11-28 (option 2): the causes below the immunity are
    // listed after the clause, as beside a trinket — not hidden as a forced
    // immunity hides them; `not enough damage` is not added
    expect(actedText).not.toMatch(/FAILED: Vanish[^\n|]*not enough damage/);
    const withCauses = (extra: Partial<IKillAttemptAttribution>) =>
      formatKillAttemptsForContext([
        { ...acted, attribution: { ...acted.attribution!, ...extra } },
      ]).join("\n");
    expect(
      withCauses({
        defensivePopped: ["Crimson Vial"],
        defensivePoppedAtS: [13],
      }),
    ).toContain(
      "FAILED: Vanish (0:12) ended by the target's own action 1.3 s in; popped Crimson Vial",
    );
    expect(
      withCauses({
        externalReceived: ["Guardian Spirit"],
        externalReceivedAtS: [13],
      }),
    ).toContain(
      "FAILED: Vanish (0:12) ended by the target's own action 1.3 s in; saved by external (Guardian Spirit)",
    );
    expect(withCauses({ outhealed: true })).toContain(
      "FAILED: Vanish (0:12) ended by the target's own action 1.3 s in; healed through",
    );
    // …while a forced full immunity beside it still stands alone
    expect(withCauses({ immunityBaited: true, outhealed: true })).toContain(
      "FAILED: forced a full immunity (a win — re-open after it drops); Vanish (0:12) ended by the target's own action 1.3 s in\n",
    );
    // A swing after the opener (`overBeforeHit`, pipeline T113) came when
    // the Vanish was already over: the action ended it, and it is named so;
    // one at or before the opener (GH #195) ended it, and it is not
    expect(vanishPress(true, 13.9).attribution?.stealthSelfEnded).toEqual([
      { name: "Vanish", fromS: 12.5, endS: 13.8 },
    ]);
    expect(
      formatKillAttemptsForContext([vanishPress(true, 13.9)]).join("\n"),
    ).toContain(
      "FAILED: Vanish (0:12) ended by the target's own action 1.3 s in",
    );
    const hitFirst = vanishPress(true, 13.7);
    expect(hitFirst.attribution?.stealthSelfEnded).toBeUndefined();
    expect(hitFirst.attribution?.immunityBaited).toBe(false);
    expect(formatKillAttemptsForContext([hitFirst]).join("\n")).not.toContain(
      KILL_ATTEMPTS_STEALTH_SELF_ENDED_LEGEND,
    );
    // …and inside the round: an opener after a Solo Shuffle round's ending
    // death (another player's, at 13.6 s) ended nothing in it (codex
    // 85-tk-L1-T325-2 #1); the Vanish up at that death counts
    const inShuffle = (
      deathS: number,
      { swingS, vanishS = 12.5, actS = 13.8 } = {} as {
        swingS?: number;
        vanishS?: number;
        actS?: number;
      },
    ) => {
      const f1 = attacker();
      const e1 = {
        ...stunned({
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            auraEv("11327", "e1", "e1", vanishS, LogEvent.SPELL_AURA_APPLIED),
          ],
          spellCastEvents: [
            {
              ...press("1833", "f1", actS),
              srcUnitId: "e1",
              srcUnitName: "e1",
            },
          ],
        }),
        damageIn: [
          ...f1.damageOut,
          ...(swingS === undefined ? [] : [swingAt(swingS)]),
        ],
      };
      const e2 = unit("e2", { deathRecords: [{ timestamp: ms(deathS) }] });
      return extractKillAttempts([f1], [e1, e2], {
        ...makeCombat(f1, e1, [e2]),
        startInfo: { zoneId: "1505", bracket: SOLO_SHUFFLE_BRACKET },
      })[0]!;
    };
    expect(inShuffle(14.5).attribution?.stealthSelfEnded).toEqual([
      { name: "Vanish", fromS: 12.5, endS: 13.8 },
    ]);
    const afterRound = inShuffle(13.6);
    expect(afterRound.attribution?.stealthSelfEnded).toBeUndefined();
    expect(afterRound.attribution?.immunityBaited).toBe(true);
    // …nor a swing after that death (codex 85-tk-L1-T325-3 #2): the Vanish
    // still counts, it does not fall through to `not enough damage`
    const hitAfterRound = inShuffle(13.6, { swingS: 13.9 });
    expect(hitAfterRound.attribution?.immunityBaited).toBe(true);
    expect(hitAfterRound.attribution?.stealthSelfEnded).toBeUndefined();
    // an opener at the Vanish's own expiry, in whole ms (codex
    // 85-tk-L1-T325-3 #3: 14.502 + 1.5 read 16.002000000000002 s), is not
    // before it
    const atExpiry = inShuffle(30, { vanishS: 14.502, actS: 16.002 });
    expect(atExpiry.attribution?.stealthSelfEnded).toBeUndefined();
    expect(atExpiry.attribution?.immunityBaited).toBe(true);
    expect(
      inShuffle(30, { vanishS: 14.502, actS: 16.001 }).attribution
        ?.stealthSelfEnded,
    ).toEqual([{ name: "Vanish", fromS: 14.502, endS: 16.001 }]);
    expect(vanishPress(false).attribution?.stealthSelfEnded).toBeUndefined();
    expect(
      formatKillAttemptsForContext([vanishPress(false)]).join("\n"),
    ).not.toContain(KILL_ATTEMPTS_STEALTH_SELF_ENDED_LEGEND);
    // a pct-100 table row keeps the cap: a Divine Shield with no logged
    // REMOVED is still why the attempt failed
    const shieldUnseen = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          auraEv(DIVINE_SHIELD, "e1", "e1", 8, LogEvent.SPELL_AURA_APPLIED),
        ],
      }),
    );
    expect(shieldUnseen.attribution?.primary).toBe("immunity-baited");
    // Burrow (user ruling U-KA3, 2026-10-06): the unit cannot be attacked
    // while it is burrowed — up at the start, it is why the attempt failed.
    // What lands through it is a DoT already ticking and area damage (605
    // files: 78 of 89 auras take a periodic tick, 16 any other damage row).
    const burrow = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BURROW, "e1", "e1", 9, 14),
        ],
      }),
    );
    expect(burrow.attribution?.primary).toBe("immunity-baited");
    expect(burrow.attribution?.immunityUpSinceS).toBeCloseTo(9, 6);
    // Vanish, the same ruling: the aura 11327 up as the attempt began
    const vanish = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up("11327", "e1", "e1", 9.4, 10.9),
        ],
      }),
    );
    expect(vanish.attribution?.primary).toBe("immunity-baited");
    expect(vanish.attribution?.immunityUpSinceS).toBeCloseTo(9.4, 6);
    // Cauterize's aura lingers 6 s after the hit it refused — still a moment,
    // and since ruling D8 no immunity either way: not this attempt's cause
    const cauterize = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up("87023", "e1", "e1", 8, 14),
        ],
      }),
    );
    expect(cauterize.attribution?.immunityBaited).toBe(false);
    expect(cauterize.attribution?.selfSaved).toEqual([]);
    // Time Stop's aura IS the immunity (DB2 aura 39, every school): thrown
    // on the target before the attempt, it is why the attempt failed
    const timeStop = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(TIME_STOP, "e2", "e1", 9.2, 14.2),
        ],
      }),
    );
    expect(timeStop.attribution?.primary).toBe("immunity-baited");
    expect(timeStop.attribution?.immunityUpSinceS).toBeCloseTo(9.2, 6);
    // …but going up INSIDE the attempt it is the immunity ruling A25 signed,
    // and carries no [up since]
    const inside = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(MASS_INVISIBILITY, "e2", "e1", 13, 25),
        ],
      }),
    );
    expect(inside.attribution?.primary).toBe("immunity-baited");
    expect(inside.attribution?.immunityUpSinceS).toBeUndefined();
    expect(formatKillAttemptsForContext([inside]).join("\n")).toContain(
      "FAILED: forced a full immunity (Mass Invisibility, a win — re-open after it drops)",
    );
  });

  it("rule 1: a trinket in the slack that broke ANOTHER control is not this attempt's trinket", async () => {
    await ensureAnalysisData();
    // Kidney 10–15; a Polymorph lands at 17 and the trinket at 18 breaks it
    const other = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...stunAuras("e1", POLYMORPH, 17, 1),
        ],
        spellCastEvents: [press(TRINKET, "0000000000000000", 18)],
      }),
    );
    expect(other.attribution?.trinketed).toBe(false);
    expect(other.attribution?.primary).toBe("pressure");
    // the trinket that ends the Kidney itself counts
    const own = run(
      stunned({
        auraEvents: stunAuras("e1", KIDNEY, 10, 2),
        spellCastEvents: [press(TRINKET, "0000000000000000", 12)],
      }),
    );
    expect(own.attribution?.primary).toBe("trinketed");
  });

  it("A29: a bound trinket and an immunity are both named", async () => {
    await ensureAnalysisData();
    const a = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 2),
          ...up(DIVINE_SHIELD, "e1", "e1", 13, 21),
        ],
        spellCastEvents: [press(TRINKET, "0000000000000000", 12)],
      }),
    );
    expect(a.attribution?.primary).toBe("trinketed");
    expect(formatKillAttemptsForContext([a]).join("\n")).toContain(
      "FAILED: target trinketed out; forced a full immunity (Divine Shield, a win — re-open after it drops)",
    );
  });

  it("A30: Blessing of Protection is a full immunity against a physical go, an external against a magic one", async () => {
    await ensureAnalysisData();
    const withBop = () =>
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BOP, "e2", "e1", 12, 22),
        ],
      });
    const pal = () => unit("e2", { spellCastEvents: [press(BOP, "e1", 12)] });
    const physical = run(withBop(), attacker([hit("0x1")]), [pal()]);
    expect(physical.attribution?.primary).toBe("immunity-baited");
    const magic = run(
      withBop(),
      attacker([hit("0x20", 76_000), hit("0x1", 24_000)]),
      [pal()],
    );
    expect(magic.attribution?.immunityBaited).toBe(false);
    expect(magic.attribution?.primary).toBe("external");
    expect(magic.attribution?.externalReceived).toEqual([
      "Blessing of Protection",
    ]);
  });

  it("R133 (GH #258 D1): a school-limited immunity's share is read over its own up-time inside the attempt", async () => {
    await ensureAnalysisData();
    const CLOAK = "31224";
    const SUNFIRE = "164815";
    // 8c340abf 3:54 in small: the target's Cloak of Shadows 11–13 s inside
    // the stun 10–15 s; the go while it was up, then after it dropped (still
    // inside the attempt + 5 s)
    const cloaked = () =>
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(CLOAK, "e1", "e1", 11, 13),
        ],
        spellCastEvents: [press(CLOAK, "0000000000000000", 11)],
      });
    const at = (school: string, atS: number, amount: number): any => ({
      ...dmg("f1", "e1", atS, amount),
      spellId: school === "0x1" ? "1" : SUNFIRE,
      spellSchoolId: school,
    });
    // only a swing landed while Cloak was up; 80 % of the attempt + 5 s is
    // the magic after it — not "a full immunity" any more, the popped Cloak
    const physicalWhileUp = run(
      cloaked(),
      attacker([at("0x1", 12, 20_000), at("0x40", 14, 80_000)]),
    );
    expect(physicalWhileUp.attribution?.immunityBaited).toBe(false);
    expect(physicalWhileUp.attribution?.defensivePopped).toEqual([
      "Cloak of Shadows",
    ]);
    // R165 (user ruling 2026-12-05, "没伤害时，挡掉过攻击才算覆盖"): nothing
    // landed while it was up — it covers only when it refused an attack
    // there (995a7bff r1 3:22: nothing aimed at it, no cover)…
    const quiet = () =>
      attacker([at("0x1", 10.5, 20_000), at("0x40", 14, 80_000)]);
    const quietWhileUp = run(cloaked(), quiet());
    expect(quietWhileUp.attribution?.immunityBaited).toBe(false);
    expect(quietWhileUp.attribution?.defensivePopped).toEqual([
      "Cloak of Shadows",
    ]);
    // …and with a magic attack refused under it, it does (58778f62 r1 1:18:
    // a Peaceweaver that refused a Flame Shock and let nothing land)
    const quietRefused = run(cloaked(), {
      ...quiet(),
      missesOut: [
        {
          destUnitId: "e1",
          spellId: SUNFIRE,
          spellSchoolId: "0x40",
          missType: "IMMUNE",
          logLine: {
            event: LogEvent.SPELL_MISSED,
            timestamp: ms(12.5),
            parameters: [],
          },
        },
      ],
    });
    expect(quietRefused.attribution?.immunityBaited).toBe(true);
    expect(formatKillAttemptsForContext([quietRefused]).join("\n")).toContain(
      "forced a full immunity (Cloak of Shadows, a win — re-open after it drops)",
    );
    // …but a shield that ate a hit of no known school under it is damage
    // there (in the total, stopped by no school): the share is not empty, so
    // the refusal does not decide (codex 85-tk-L9-T505-5, constructed)
    const absorbedUnknown = run(
      { ...cloaked(), absorbsIn: [eaten("0x0", 60_000)] },
      {
        ...quiet(),
        missesOut: [
          {
            destUnitId: "e1",
            spellId: SUNFIRE,
            spellSchoolId: "0x40",
            missType: "IMMUNE",
            logLine: {
              event: LogEvent.SPELL_MISSED,
              timestamp: ms(12.5),
              parameters: [],
            },
          },
        ],
      },
    );
    expect(absorbedUnknown.attribution?.immunityBaited).toBe(false);
    // R162 (user ruling 2026-12-05, "去掉这条规则，照 R133 字面"): the magic
    // sent into it and refused (an IMMUNE miss, no amount) is no cover of
    // its own — only the share of what landed while it was up counts
    const refused = run(cloaked(), {
      ...attacker([at("0x1", 12, 20_000), at("0x40", 14, 80_000)]),
      missesOut: [
        {
          destUnitId: "e1",
          spellId: SUNFIRE,
          spellSchoolId: "0x40",
          missType: "IMMUNE",
          logLine: {
            event: LogEvent.SPELL_MISSED,
            timestamp: ms(12.5),
            parameters: [],
          },
        },
      ],
    });
    expect(refused.attribution?.immunityBaited).toBe(false);
    expect(refused.attribution?.defensivePopped).toEqual(["Cloak of Shadows"]);
  });

  it("R133 (codex 85-tk-L9-T505-1 #1 / #3): the up-span ends on the aura's own rows, and a hit is in its share only when it stops every school of it", async () => {
    await ensureAnalysisData();
    const CLOAK = "31224";
    const SUNFIRE = "164815";
    const row = (r: any, lineIndex: number): any => ({
      ...r,
      logLine: { ...r.logLine, lineIndex },
    });
    // Cloak of Shadows 11–13 s: its APPLIED is row 100, its REMOVED row 200
    const cloaked = () => {
      const [applied, removed] = up(CLOAK, "e1", "e1", 11, 13);
      return stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          row(applied, 100),
          row(removed, 200),
        ],
        spellCastEvents: [press(CLOAK, "0000000000000000", 11)],
      });
    };
    const at = (school: string, atS: number, amount: number): any => ({
      ...dmg("f1", "e1", atS, amount),
      spellId: school === "0x1" ? "1" : SUNFIRE,
      spellSchoolId: school,
    });
    const after = at("0x40", 14, 80_000);
    // #1, the opening edge: a magic hit of Cloak's own millisecond is in its
    // up-time only when it is logged after Cloak's APPLIED (30k magic + 20k
    // physical is 60 % its schools; the physical alone is none)
    const magicAt = (lineIndex: number) =>
      run(
        cloaked(),
        attacker([
          row(at("0x40", 11, 30_000), lineIndex),
          at("0x1", 12, 20_000),
          after,
        ]),
      );
    expect(magicAt(93).attribution?.immunityBaited).toBe(false);
    expect(magicAt(107).attribution?.immunityBaited).toBe(true);
    // #1, the closing edge: a swing of Cloak's last millisecond landed under
    // it only when it is logged before the REMOVED (beside 10k shadow at
    // 12 s: a third of its schools with the swing, all of them without)
    const swingAt = (lineIndex: number) =>
      run(
        cloaked(),
        attacker([
          at("0x20", 12, 10_000),
          row(at("0x1", 13, 20_000), lineIndex),
          after,
        ]),
      );
    expect(swingAt(199).attribution?.immunityBaited).toBe(false);
    expect(swingAt(201).attribution?.immunityBaited).toBe(true);
    // #3: a physical+shadow hit lands through Cloak — not in its share; a
    // shadow one is
    const mixed = run(cloaked(), attacker([at("0x21", 12, 20_000), after]));
    expect(mixed.attribution?.immunityBaited).toBe(false);
    const shadow = run(cloaked(), attacker([at("0x20", 12, 20_000), after]));
    expect(shadow.attribution?.immunityBaited).toBe(true);
    // …and a hit of no known school is in no immunity's share
    const unknown = run(
      cloaked(),
      attacker([at("0x0", 12, 60_000), at("0x1", 12.5, 40_000), after]),
    );
    expect(unknown.attribution?.immunityBaited).toBe(false);
  });

  it("A7-补: Anti-Magic Shell is the save only when at least half of the team's damage was magic", async () => {
    await ensureAnalysisData();
    const dk = () =>
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(AMS, "e1", "e1", 11, 16),
        ],
        spellCastEvents: [press(AMS, "0000000000000000", 11)],
      });
    const magic = run(
      dk(),
      attacker([hit("0x20", 60_000), hit("0x1", 40_000)]),
    );
    expect(magic.attribution?.primary).toBe("self-saved");
    expect(magic.attribution?.selfSaved).toEqual(["Anti-Magic Shell"]);
    const physical = run(
      dk(),
      attacker([hit("0x20", 44_000), hit("0x1", 56_000)]),
    );
    expect(physical.attribution?.selfSaved).toEqual([]);
    expect(physical.attribution?.primary).toBe("pressure");
  });

  it("the school share reads the target's record: a pet's hits and the hits the shield ate count", async () => {
    await ensureAnalysisData();
    // A hunter's pet: its physical hits are in the target's damageIn and in
    // no friendly PLAYER's damageOut. 30k shadow from the player, 70k
    // physical from the pet → Blessing of Protection is the immunity.
    const bopped = stunned({
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5),
        ...up(BOP, "e2", "e1", 12, 22),
      ],
      damageIn: [{ ...hit("0x1", 70_000), srcUnitId: "pet-of-f1" }],
    });
    const pal = unit("e2", { spellCastEvents: [press(BOP, "e1", 12)] });
    const pet = run(bopped, attacker([hit("0x20", 30_000)]), [pal]);
    expect(pet.attribution?.primary).toBe("immunity-baited");
    // Anti-Magic Shell: 44k shadow landed against 56k physical — but the
    // shell ate another 20k of shadow. 64 of 120 is its school.
    const dk = (absorbsIn: any[]) =>
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(AMS, "e1", "e1", 11, 16),
        ],
        spellCastEvents: [press(AMS, "0000000000000000", 11)],
        absorbsIn,
      });
    const hits = () => attacker([hit("0x20", 44_000), hit("0x1", 56_000)]);
    expect(run(dk([]), hits()).attribution?.primary).toBe("pressure");
    const ate = run(dk([eaten("0x20", 20_000)]), hits());
    expect(ate.attribution?.primary).toBe("self-saved");
    expect(ate.attribution?.selfSaved).toEqual(["Anti-Magic Shell"]);
  });

  async function expectOwnShieldDamage(explicitState: boolean) {
    await ensureAnalysisData();
    const state = () => (explicitState ? new DefensiveState() : undefined);
    const attempt = (e1: any, f1: ReturnType<typeof attacker>) =>
      run(e1, f1, [], state());
    const IGNORE_PAIN = "190456";
    const shield = (id: string, name: string, amount: number): any => ({
      ...eaten("0x20", amount),
      spellId: id,
      spellName: name,
    });
    // Anti-Magic Shell held out by the school test (A7-补: 60k shadow eaten
    // against 200k physical), so the reason stays and the amount is added
    const dk = (absorbsIn: any[], ignorePainPressed = true) =>
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(AMS, "e1", "e1", 11, 16),
          ...up(IGNORE_PAIN, "e1", "e1", 11, 16),
        ],
        spellCastEvents: [
          press(AMS, "0000000000000000", 11),
          ...(ignorePainPressed ? [press(IGNORE_PAIN, "e1", 11)] : []),
        ],
        absorbsIn,
      });
    const physical = () => attacker([hit("0x1", 200_000)]);
    const ams = attempt(
      dk([shield(AMS, "Anti-Magic Shell", 60_400)]),
      physical(),
    );
    expect(ams.attribution?.primary).toBe("pressure");
    expect(formatKillAttemptsForContext([ams]).join("\n")).toContain(
      "FAILED: not enough damage (Anti-Magic Shell absorbed 60k)",
    );
    // below the 50k floor: the reason alone
    const small = attempt(
      dk([shield(AMS, "Anti-Magic Shell", 49_000)]),
      physical(),
    );
    expect(formatKillAttemptsForContext([small]).join("\n")).toMatch(
      /FAILED: not enough damage(?! \()/,
    );
    // two shields: both, largest first
    const two = attempt(
      dk([
        shield(AMS, "Anti-Magic Shell", 60_000),
        shield(IGNORE_PAIN, "Ignore Pain", 95_000),
      ]),
      physical(),
    );
    expect(formatKillAttemptsForContext([two]).join("\n")).toContain(
      "FAILED: not enough damage (Ignore Pain absorbed 95k; Anti-Magic Shell absorbed 60k)",
    );
    // a shield the target did not press (no press of it, none carrying it:
    // ruling F20's pressed span) is not named, whatever it ate
    const unpressed = attempt(
      dk([shield(IGNORE_PAIN, "Ignore Pain", 95_000)], false),
      physical(),
    );
    expect(unpressed.attribution?.ownShieldAbsorbed).toBeUndefined();
    // the team's hits only: a shield's soak of someone else's hit is not counted
    const other = attempt(
      dk([{ ...shield(AMS, "Anti-Magic Shell", 60_000), attackerId: "x9" }]),
      physical(),
    );
    expect(other.attribution?.ownShieldAbsorbed).toBeUndefined();
    // R168: Tranquility's damage reduction is logged as absorbs on its own
    // id; it is no shield, whatever it ate (1215 7b14969f r4: 107k)
    const TRANQUILITY = "740";
    const druid = stunned({
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5),
        ...up(TRANQUILITY, "e1", "e1", 11, 16),
      ],
      spellCastEvents: [press(TRANQUILITY, "e1", 11)],
      absorbsIn: [shield(TRANQUILITY, "Tranquility", 107_000)],
    });
    const tranq = attempt(druid, physical());
    expect(tranq.attribution?.ownShieldAbsorbed).toBeUndefined();
    expect(formatKillAttemptsForContext([tranq]).join("\n")).toMatch(
      /FAILED: not enough damage(?! \()/,
    );
    // FT-T02b: a deferral shield's absorb rows are not absorbed damage —
    // Time Dilation self-cast that held back 120k is not named either
    const TIME_DILATION = "357170";
    const evoker = stunned({
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 5),
        ...up(TIME_DILATION, "e1", "e1", 11, 16),
      ],
      spellCastEvents: [press(TIME_DILATION, "e1", 11)],
      absorbsIn: [shield(TIME_DILATION, "Time Dilation", 120_000)],
    });
    expect(
      attempt(evoker, physical()).attribution?.ownShieldAbsorbed,
    ).toBeUndefined();
    // review 2: a summon's hits are its owner's — absorbsIn keys a pet's hit
    // by the pet's own GUID (1215 5e2218a8 r2: a Dracthyr Commando's six hits
    // took Holy Bulwark from 80k to 111k). 30k from the player + 25k from
    // its pet clears the floor; the same 25k from a pet of someone else
    // does not.
    const withPet = (petOwner: string) => {
      const target = dk([
        shield(AMS, "Anti-Magic Shell", 30_000),
        { ...shield(AMS, "Anti-Magic Shell", 25_000), attackerId: "pet1" },
      ]);
      const f1 = physical();
      const e1 = {
        ...target,
        damageIn: f1.damageOut.filter((d: any) => d.destUnitId === "e1"),
      };
      const pet = unit("pet1", { reaction: 1, ownerId: petOwner });
      const combat = {
        ...makeCombat(f1, e1),
        units: { f1, e1, pet1: pet },
      };
      return extractKillAttempts([f1], [e1], combat, state())[0];
    };
    expect(formatKillAttemptsForContext([withPet("f1")!]).join("\n")).toContain(
      "FAILED: not enough damage (Anti-Magic Shell absorbed 55k)",
    );
    expect(withPet("x9")?.attribution?.ownShieldAbsorbed).toBeUndefined();
    // T653: one shield under two aura ids — Chi Cocoon 406220 with Invoke
    // Chi-Ji, 1260681 with the Enveloping Mist under it — is one entry,
    // its amounts summed (605: `Chi Cocoon absorbed …; Chi Cocoon absorbed …`)
    const COCOON = "406220";
    const COCOON_ENV = "1260681";
    const monk = (second: number) =>
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(COCOON, "e1", "e1", 11, 16),
          ...up(COCOON_ENV, "e1", "e1", 11.5, 16),
        ],
        spellCastEvents: [
          press("325197", "e1", 11),
          press("124682", "e1", 11.5),
        ],
        absorbsIn: [
          shield(COCOON, "Chi Cocoon", 60_000),
          shield(COCOON_ENV, "Chi Cocoon", second),
        ],
      });
    const cocoon = attempt(monk(55_000), physical());
    expect(cocoon.attribution?.ownShieldAbsorbed).toEqual([
      { spellId: COCOON, name: "Chi Cocoon", absorbed: 115_000 },
    ]);
    expect(formatKillAttemptsForContext([cocoon]).join("\n")).toContain(
      "FAILED: not enough damage (Chi Cocoon absorbed 115k)",
    );
    // the floor is read on the sum; the entry carries the larger id
    const halves = attempt(
      stunned({
        ...monk(0),
        absorbsIn: [
          shield(COCOON, "Chi Cocoon", 20_000),
          shield(COCOON_ENV, "Chi Cocoon", 35_000),
        ],
      }),
      physical(),
    );
    expect(halves.attribution?.ownShieldAbsorbed).toEqual([
      { spellId: COCOON_ENV, name: "Chi Cocoon", absorbed: 55_000 },
    ]);
  }

  it.each([
    ["default lifecycle", false],
    ["supplied lifecycle", true],
  ] as const)(
    "T511 (ruling R147): counts only qualifying own shield absorbs in %s kill attempts",
    (_mode, explicitState) => expectOwnShieldDamage(explicitState),
  );

  it("a target whose own record holds no damage: an immunity still counts, an absorb does not", async () => {
    await ensureAnalysisData();
    // An attempt needs 30k on the target in the attackers' `damageOut`, so
    // this needs a target record with nothing in it — built here without
    // the mirroring `run` does. (Every hit into Blessing of Protection is an
    // IMMUNE miss with no amount; a shell nothing hit saved nobody.) With
    // nothing landed under it, the immunity covers by the attack it refused
    // (R165, 2026-12-05).
    const bare = (e1: any, mates: any[] = []) => {
      const f1 = {
        ...attacker(),
        missesOut: [
          {
            srcUnitId: "f1",
            destUnitId: "e1",
            missType: "IMMUNE",
            logLine: {
              event: LogEvent.SWING_MISSED,
              timestamp: ms(13),
              parameters: [],
            },
          },
        ],
      };
      return extractKillAttempts(
        [f1],
        [e1, ...mates],
        makeCombat(f1, e1, mates),
      )[0];
    };
    const bop = bare(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BOP, "e2", "e1", 12, 22),
        ],
      }),
    );
    expect(bop.attribution?.primary).toBe("immunity-baited");
    const ams = bare(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(AMS, "e1", "e1", 11, 16),
        ],
        spellCastEvents: [press(AMS, "0000000000000000", 11)],
      }),
    );
    expect(ams.attribution?.selfSaved).toEqual([]);
    expect(ams.attribution?.primary).toBe("pressure");
  });

  it("rule 2 for an external: thrown before the attempt and still on the target when it began", async () => {
    await ensureAnalysisData();
    const AMS_ALLY = "410358";
    const LEAP_OF_FAITH = "73325";
    const SPELLWARDING = "204018";
    const withAura = (id: string, fromS: number, toS: number) =>
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(id, "e2", "e1", fromS, toS),
        ],
      });
    const mate = (id: string, atS: number) =>
      unit("e2", { spellCastEvents: [press(id, "e1", atS)] });
    // the ally's Anti-Magic Shell 0.5 s before the first stun, a magic go
    const shell = run(
      withAura(AMS_ALLY, 9.5, 15.5),
      attacker([hit("0x20", 70_000), hit("0x1", 30_000)]),
      [mate(AMS_ALLY, 9.5)],
    );
    expect(shell.attribution?.primary).toBe("external");
    expect(formatKillAttemptsForContext([shell]).join("\n")).toContain(
      "FAILED: saved by external (Anti-Magic Shell [up since 0:09])",
    );
    // cast 0.1 s before the attempt, its aura going up 0.1 s into it
    const justBefore = run(
      withAura(AMS_ALLY, 10.1, 16.1),
      attacker([hit("0x20", 70_000), hit("0x1", 30_000)]),
      [mate(AMS_ALLY, 9.9)],
    );
    expect(justBefore.attribution?.externalReceived).toEqual([
      "Anti-Magic Shell",
    ]);
    // …one that had dropped before the attempt began is nothing
    const dropped = run(
      withAura(AMS_ALLY, 3, 9),
      attacker([hit("0x20", 70_000), hit("0x1", 30_000)]),
      [mate(AMS_ALLY, 3)],
    );
    expect(dropped.attribution?.externalReceived).toEqual([]);
    // a grip is a moment: before the attempt it is not its cause
    const grip = run(withAura(LEAP_OF_FAITH, 9.5, 10.5), attacker(), [
      mate(LEAP_OF_FAITH, 9.5),
    ]);
    expect(grip.attribution?.externalReceived).toEqual([]);
    expect(grip.attribution?.primary).toBe("pressure");
    // the cast missing from the log: the aura alone renders an [ENEMY DEF]
    // external line, and KILL ATTEMPTS reads that same event
    const auraOnly = run(
      withAura(AMS_ALLY, 9.5, 15.5),
      attacker([hit("0x20", 70_000), hit("0x1", 30_000)]),
      [unit("e2")],
    );
    expect(auraOnly.attribution?.primary).toBe("external");
    expect(auraOnly.attribution?.externalReceived).toEqual([
      "Anti-Magic Shell",
    ]);
    // c2058ed4 R:623 to the millisecond: Spellwarding at 10.04 s, the first
    // stun at 10.14 s — the same rendered second — and a physical go
    const sameSecond = run(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10.14, 2.73),
          ...up(SPELLWARDING, "e2", "e1", 10.04, 20.04),
        ],
      }),
      attacker(),
      [mate(SPELLWARDING, 10.04)],
    );
    expect(sameSecond.attribution?.externalReceived).toEqual([]);
    expect(sameSecond.attribution?.immunityBaited).toBe(false);
    // c2058ed4 R:623: Blessing of Spellwarding still up, the go is physical
    const warded = run(withAura(SPELLWARDING, 9.86, 19.86), attacker(), [
      mate(SPELLWARDING, 9.86),
    ]);
    expect(warded.attribution?.immunityBaited).toBe(false);
    expect(warded.attribution?.externalReceived).toEqual([]);
    expect(warded.attribution?.primary).toBe("pressure");
  });

  it("GH #146 item 2: an already-up external is named only when the target would have died without it — once, however many readers saw it", async () => {
    await ensureAnalysisData();
    const IRONBARK = "102342";
    // the target's own HP readings: 18k left after the 0:12 hit
    const reading = (atS: number, cur: number): any => ({
      timestamp: ms(atS),
      advancedActorId: "e1",
      advancedActorCurrentHp: cur,
      advancedActorMaxHp: 1_000_000,
      advancedActorPowers: [],
      logLine: { event: "ADVANCED_SAMPLE", timestamp: ms(atS) },
    });
    const attempt = (left: number, auraFromS = 9, id = IRONBARK) =>
      run(
        stunned({
          auraEvents: [
            ...stunAuras("e1", KIDNEY, 10, 5),
            ...up(id, "e2", "e1", auraFromS, 21),
          ],
          advancedActions: [reading(12, left)],
        }),
        // 64k landed under Ironbark 20 %: 16k more without it
        attacker([hit("0x1", 64_000)]),
        [unit("e2", { spellCastEvents: [press(id, "e1", 9)] })],
      );
    // 16k more against 10k left: it decided the attempt
    expect(attempt(10_000).attribution?.externalReceived).toEqual(["Ironbark"]);
    // against 18k left it did not — and its two readers (the cast and the
    // ally wall) are one save, not two multiplied (codex review 2026-11-04)
    const kept = attempt(18_000).attribution;
    expect(kept?.externalReceived).toEqual([]);
    expect(kept?.externalTogether).toBeUndefined();
    expect(kept?.externalAccountDropped).toBe(true);
    // cast before the attempt, its aura up only inside it: an external of
    // the attempt, not on trial (codex review 2026-11-04)
    // a shield that ate nothing: on trial it would go (codex's Life Cocoon)
    expect(
      attempt(18_000, 10.1, "116849").attribution?.externalReceived,
    ).toEqual(["Life Cocoon"]);
    expect(attempt(18_000, 9, "116849").attribution?.externalReceived).toEqual(
      [],
    );
  });

  it("rule 2 for a self-save: Guardian Spirit pressed on oneself just before the first stun counts; Blessing of Sacrifice thrown at an ally does not", async () => {
    await ensureAnalysisData();
    // 537209d8: self Guardian Spirit 0.14 s before the first stun
    const priest = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(GUARDIAN_SPIRIT, "e1", "e1", 9.86, 21.86),
        ],
        spellCastEvents: [press(GUARDIAN_SPIRIT, "e1", 9.86)],
      }),
    );
    expect(priest.attribution?.primary).toBe("self-saved");
    expect(formatKillAttemptsForContext([priest]).join("\n")).toContain(
      "FAILED: popped Guardian Spirit [up since 0:09]",
    );
    // pressed before the attempt, aura only up after it: no save of it
    const late = run(
      unit("e1", {
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 0.2),
          ...up(GUARDIAN_SPIRIT, "e1", "e1", 11.1, 21.1),
        ],
        spellCastEvents: [press(GUARDIAN_SPIRIT, "e1", 9.8)],
      }),
    );
    expect(late.attribution?.selfSaved).toEqual([]);
    // the paladin's own 6940 aura after casting it on a teammate
    const pal = run(
      stunned({
        auraEvents: [
          ...stunAuras("e1", KIDNEY, 10, 5),
          ...up(BOSAC, "e1", "e1", 7, 19),
        ],
        spellCastEvents: [press(BOSAC, "e2", 7)],
      }),
      attacker(),
      [unit("e2")],
    );
    expect(pal.attribution?.selfSaved).toEqual([]);
  });

  it("A′4: an external cast in the slack after the span is not the save", async () => {
    await ensureAnalysisData();
    const mate = unit("e2", {
      spellCastEvents: [press(GUARDIAN_SPIRIT, "e1", 18.3)],
    });
    const a = run(stunned(), attacker(), [mate]);
    expect(a.attribution?.externalReceived).toEqual([]);
    expect(a.attribution?.primary).toBe("pressure");
  });
});

/** enemy-def F-E21 (ruling A′15): a racial or class ability that removed a
 * stun of the attempt is its cause, like the trinket; and a trinket-equivalent
 * racial locks the trinket for the kill-opportunity tier. */
describe("extractKillAttempts — broke out with a racial / class ability", () => {
  const press = (spellId: string, atS: number): any => ({
    spellId,
    spellName: `S${spellId}`,
    destUnitId: "0000000000000000",
    destUnitName: "nil",
    timestamp: ms(atS),
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(atS),
      parameters: [],
    },
  });
  const attacker = () =>
    unit("f1", { reaction: 1, damageOut: [dmg("f1", "e1", 11, 50_000)] });

  it("Will to Survive ending the stun → broke out (Will to Survive); the racial's trinket lock does NOT change the next attempt's tier (ruling P-b7)", async () => {
    await ensureAnalysisData();
    const e1 = unit("e1", {
      // first stun broken at 12 s by Will to Survive; a second one at 40 s
      auraEvents: [
        ...stunAuras("e1", KIDNEY, 10, 2),
        ...stunAuras("e1", KIDNEY, 40, 5),
      ],
      spellCastEvents: [press("59752", 12)],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 11, 50_000), dmg("f1", "e1", 42, 50_000)],
    });
    const [first, second] = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(first.attribution?.primary).toBe("broke-out");
    expect(formatKillAttemptsForContext([first]).join("\n")).toContain(
      "FAILED: broke out (Will to Survive)",
    );
    expect(first.opportunity.tier).toBe("locked"); // trinket up at 10 s
    // 40 s is inside the racial's shared lock (12 + 60). User ruling P-b7
    // (2026-10-01): that lock must not make the target "trinket-less".
    expect(second.opportunity.trinketAvailable).toBe(true);
    expect(second.opportunity.tier).toBe("locked");
  });

  it("Blink out of the stun → broke out (Blink); Icebound Fortitude that took the stun off is a break too (ruling A17), a wall when it took nothing off", async () => {
    await ensureAnalysisData();
    const mage = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 10, 2),
      spellCastEvents: [press("1953", 12)],
    });
    const f1 = attacker();
    expect(
      extractKillAttempts([f1], [mage], makeCombat(f1, mage))[0].attribution
        ?.primary,
    ).toBe("broke-out");
    const ibfAura: any = {
      spellId: "48792",
      spellName: "Icebound Fortitude",
      srcUnitId: "e1",
      srcUnitName: "e1",
      destUnitId: "e1",
      destUnitName: "e1",
      timestamp: ms(12),
      logLine: {
        event: LogEvent.SPELL_AURA_APPLIED,
        timestamp: ms(12),
        parameters: [],
      },
      auraType: "BUFF",
    };
    const dkWith = (stunS: number) =>
      unit("e1", {
        spec: "252",
        auraEvents: [...stunAuras("e1", KIDNEY, 10, stunS), ibfAura],
        spellCastEvents: [press("48792", 12)],
      });
    // the stun came off at the press (12 s): the legend's order names the
    // break before the wall it also is
    const f2 = attacker();
    const broke = dkWith(2);
    const a = extractKillAttempts([f2], [broke], makeCombat(f2, broke))[0];
    expect(a.attribution?.brokeOut).toEqual(["Icebound Fortitude"]);
    expect(a.attribution?.primary).toBe("broke-out");
    expect(formatKillAttemptsForContext([a]).join("\n")).toContain(
      "FAILED: broke out (Icebound Fortitude)",
    );
    // control: the stun ran on to 15 s — the press took nothing off
    const f3 = attacker();
    const wall = dkWith(5);
    const w = extractKillAttempts([f3], [wall], makeCombat(f3, wall))[0];
    expect(w.attribution?.brokeOut).toEqual([]);
    expect(w.attribution?.primary).toBe("defensive");
  });
});

// B-tier B16b (user ruling 2026-10-06, "照 A29 两个都写"): the target's own
// save and an external in one attempt are both named.
describe("FAILED cause: own save + external in one attempt (B16b)", () => {
  const attempt = (attribution: Record<string, unknown>): any => ({
    targetUnitId: "e1",
    targetName: "Warrior-R",
    anchor: "burst",
    anchorSpellName: "Adrenaline Rush",
    fromSeconds: 307.2,
    toSeconds: 322.4,
    stuns: [],
    opportunity: { tier: "locked", wallsInHand: [] },
    teamDamageToTarget: 980_000,
    teamDamageToTargetInBracket: 980_000,
    teamDamageTotal: 980_000,
    teamOnTargetPct: 100,
    killed: false,
    attribution: {
      trinketed: false,
      brokeOut: [],
      immunityBaited: false,
      defensivePopped: [],
      defensivePoppedAtS: [],
      externalReceived: [],
      externalReceivedAtS: [],
      selfSaved: [],
      selfSavedAtS: [],
      outhealed: false,
      ...attribution,
    },
  });
  const failed = (attribution: Record<string, unknown>) =>
    formatKillAttemptsForContext([attempt(attribution)])
      .find((l) => l.includes("| FAILED: "))!
      .split("| FAILED: ")[1];

  // User rulings R98 + R115 (2026-11-24, T235): the external is named
  // after the trinket / break and after the immunity; the target's own wall
  // is not added; an ally's break is not named again as the external.
  it("a trinket or a break beside an external names the external last (R115)", () => {
    const ext = {
      defensivePopped: ["Barkskin"],
      defensivePoppedAtS: [318],
      externalReceived: ["Guardian Spirit"],
      externalReceivedAtS: [319.4],
    };
    expect(failed({ primary: "trinketed", ...ext })).toBe(
      "target trinketed out; saved by external (Guardian Spirit)",
    );
    expect(failed({ primary: "trinketed", immunityBaited: true, ...ext })).toBe(
      "target trinketed out; forced a full immunity (a win — re-open after it drops); saved by external (Guardian Spirit)",
    );
    expect(
      failed({
        primary: "broke-out",
        brokeOut: ["Will of the Forsaken"],
        ...ext,
        externalReceived: ["Guardian Spirit", "Pain Suppression"],
        externalReceivedAtS: [300, 319.4],
      }),
    ).toBe(
      "broke out (Will of the Forsaken); saved by external (Guardian Spirit [up since 5:00]/Pain Suppression)",
    );
    expect(
      failed({
        primary: "broke-out",
        brokeOut: ["Blessing of Sanctuary"],
        externalReceived: ["Blessing of Sanctuary"],
        externalReceivedAtS: [319.4],
      }),
    ).toBe("broke out (Blessing of Sanctuary)");
    expect(failed({ primary: "trinketed" })).toBe("target trinketed out");
    // codex 85-tk-L2-T235-2 #1: an external that decided the attempt only
    // together with the target's own wall is named alone here — `Ironbark
    // + Barkskin together` would add the wall
    expect(
      failed({
        primary: "trinketed",
        defensivePopped: ["Barkskin"],
        defensivePoppedAtS: [306],
        externalReceived: ["Ironbark"],
        externalReceivedAtS: [305],
        externalTogether: { names: ["Ironbark"], with: ["Barkskin"] },
      }),
    ).toBe(
      "target trinketed out; saved by external (Ironbark [up since 5:05])",
    );
    // …and the cast the immunity clause stands for is not named again
    expect(
      failed({
        primary: "trinketed",
        immunityBaited: true,
        immunityNames: ["Blessing of Protection"],
        externalReceived: ["Blessing of Protection", "Ironbark"],
        externalReceivedAtS: [319, 319.4],
      }),
    ).toBe(
      "target trinketed out; forced a full immunity (a win — re-open after it drops); saved by external (Ironbark)",
    );
  });

  it("a wall and an external: both, the wall first (7f67e778 [5:07–5:22])", () => {
    expect(
      failed({
        primary: "defensive",
        defensivePopped: ["Enraged Regeneration"],
        defensivePoppedAtS: [317.1],
        externalReceived: ["Lay on Hands"],
        externalReceivedAtS: [319.4],
      }),
    ).toBe("popped Enraged Regeneration; saved by external (Lay on Hands)");
  });

  it("an external and the target's own non-wall defensive: both; all three when all three were there", () => {
    expect(
      failed({
        primary: "external",
        externalReceived: ["Life Cocoon"],
        externalReceivedAtS: [310],
        selfSaved: ["Desperate Prayer"],
        selfSavedAtS: [312],
      }),
    ).toBe("saved by external (Life Cocoon); popped Desperate Prayer");
    expect(
      failed({
        primary: "defensive",
        defensivePopped: ["Barkskin"],
        defensivePoppedAtS: [300], // already up when the attempt began
        externalReceived: ["Ironbark"],
        externalReceivedAtS: [311],
        selfSaved: ["Renewal"],
        selfSavedAtS: [313],
      }),
    ).toBe(
      "popped Barkskin [up since 5:00]; saved by external (Ironbark); popped Renewal",
    );
  });

  it("a spell on both lists is named once", () => {
    // 605 S2 files: the first cut printed `popped Pain Suppression; saved by
    // external (Pain Suppression)` on 113 lines, when the wall list still
    // named every wall aura on the target. Since fact8 D2 only a name the
    // target itself put up can sit on both.
    expect(
      failed({
        primary: "defensive",
        defensivePopped: ["Pain Suppression"],
        defensivePoppedAtS: [311],
        externalReceived: ["Pain Suppression"],
        externalReceivedAtS: [311],
        selfSaved: ["Desperate Prayer"],
        selfSavedAtS: [313],
      }),
    ).toBe("popped Pain Suppression");
    expect(
      failed({
        primary: "defensive",
        defensivePopped: ["Pain Suppression"],
        defensivePoppedAtS: [311],
        externalReceived: ["Pain Suppression", "Leap of Faith"],
        externalReceivedAtS: [311, 300],
      }),
    ).toBe(
      "popped Pain Suppression; saved by external (Leap of Faith [up since 5:00])",
    );
  });

  it("without an external nothing changes: one cause, as `primary` orders them", () => {
    expect(
      failed({
        primary: "defensive",
        defensivePopped: ["Barkskin"],
        defensivePoppedAtS: [310],
        selfSaved: ["Renewal"],
        selfSavedAtS: [313],
      }),
    ).toBe("popped Barkskin");
    expect(
      failed({
        primary: "external",
        externalReceived: ["Ironbark"],
        externalReceivedAtS: [311],
      }),
    ).toBe("saved by external (Ironbark)");
    expect(
      failed({
        primary: "self-saved",
        selfSaved: ["Renewal"],
        selfSavedAtS: [313],
      }),
    ).toBe("popped Renewal");
  });

  it("user ruling 2026-10-11: the target's own press is worded `popped X`, a proc `self-saved (X)` — same selection, same place in the order", () => {
    // alone: the attempt still names it, by the press
    expect(
      failed({
        primary: "self-saved",
        selfSaved: ["Ultimate Penitence"],
        selfSavedAtS: [313],
      }),
    ).toBe("popped Ultimate Penitence");
    // already up when the attempt began: the stamp is the self-save's
    expect(
      failed({
        primary: "self-saved",
        selfSaved: ["Alter Time"],
        selfSavedAtS: [300],
      }),
    ).toBe("popped Alter Time [up since 5:00]");
    // several presses: one clause, in log order
    expect(
      failed({
        primary: "self-saved",
        selfSaved: ["Desperate Prayer", "Ultimate Penitence"],
        selfSavedAtS: [310, 313],
      }),
    ).toBe("popped Desperate Prayer/Ultimate Penitence");
    // a proc nobody pressed keeps its own word, after the presses
    for (const proc of ENEMY_PROC_SAVE_NAMES)
      expect(
        failed({
          primary: "self-saved",
          selfSaved: [proc, "Dark Pact"],
          selfSavedAtS: [310, 313],
        }),
        proc,
      ).toBe(`popped Dark Pact; self-saved (${proc})`);
    expect([...ENEMY_PROC_SAVE_NAMES].sort()).toEqual([
      "Cauterize",
      "Cheat Death",
      "Defy Fate",
      "Kill or Be Killed",
      "Nature's Guardian",
      "Purgatory",
    ]);
    // beside an external it is named after it, as before
    expect(
      failed({
        primary: "external",
        externalReceived: ["Life Cocoon"],
        externalReceivedAtS: [310],
        selfSaved: ["Evasion"],
        selfSavedAtS: [312],
      }),
    ).toBe("saved by external (Life Cocoon); popped Evasion");
    // behind a wall it stays unnamed, as before
    expect(
      failed({
        primary: "defensive",
        defensivePopped: ["Pain Suppression"],
        defensivePoppedAtS: [311],
        selfSaved: ["Ultimate Penitence"],
        selfSavedAtS: [313],
      }),
    ).toBe("popped Pain Suppression");
  });
});

// B-tier B15c-U10 (user ruling 2026-10-06): our Holy Paladin's Avenging Wrath
// does not anchor a kill attempt — it neither opens a burst cluster nor
// extends one. Any other spec's wings, and any other cooldown, still do.
describe("opportunity clause: what was already up when the attempt began (R08 c)", () => {
  const attempt = (
    tier: "prime" | "gated" | "locked",
    attribution: Record<string, unknown>,
    over: Record<string, unknown> = {},
  ): any => ({
    targetUnitId: "e1",
    targetName: "Druid-R",
    anchor: "burst",
    anchorSpellName: "Adrenaline Rush",
    fromSeconds: 307.2,
    toSeconds: 322.4,
    stuns: [],
    opportunity: {
      tier,
      wallsInHand: tier === "gated" ? ["Ironbark"] : [],
    },
    teamDamageToTarget: 980_000,
    teamDamageToTargetInBracket: 980_000,
    teamDamageTotal: 980_000,
    teamOnTargetPct: 100,
    killed: false,
    attribution: {
      trinketed: false,
      brokeOut: [],
      immunityBaited: false,
      defensivePopped: [],
      defensivePoppedAtS: [],
      externalReceived: [],
      externalReceivedAtS: [],
      selfSaved: [],
      selfSavedAtS: [],
      outhealed: false,
      ...attribution,
    },
    ...over,
  });
  const oppOf = (a: any, block = formatKillAttemptsForContext([a])) =>
    block
      .find((l) => l.includes("| opportunity: "))!
      .split("| opportunity: ")[1]!
      .split(" | ")[0];
  const barkskinUp = {
    primary: "defensive",
    defensivePopped: ["Barkskin"],
    defensivePoppedAtS: [300], // 5:00, the attempt opens at 5:07
  };

  it("121c7e15's shape: PRIME, and the wall the FAILED clause marks `[up since]` is said beside the tier — the tier is not changed by it", () => {
    const a = attempt("prime", barkskinUp);
    const block = formatKillAttemptsForContext([a]);
    expect(oppOf(a, block)).toBe(
      "PRIME (no trinket, no 20-99% wall in hand; Barkskin already up since 5:00)",
    );
    expect(block.join("\n")).toContain(
      "FAILED: popped Barkskin [up since 5:00]",
    );
    expect(block.join("\n")).toContain("1 on PRIME targets");
    expect(block).toContain(KILL_ATTEMPTS_ALREADY_UP_LEGEND);
  });

  it("gated and trinket-up lines carry it too, between the tier's own facts and the softer target", () => {
    expect(oppOf(attempt("gated", barkskinUp))).toBe(
      "gated (Ironbark in hand; Barkskin already up since 5:00; no softer target)",
    );
    expect(
      oppOf(
        attempt("locked", barkskinUp, {
          softerTarget: { name: "Mage-R", tier: "prime", wallsInHand: [] },
        }),
      ),
    ).toBe(
      "trinket up (Barkskin already up since 5:00; softer target then: Mage-R — PRIME)",
    );
  });

  it("an immunity that was already up names no spell: `a full immunity`; an external and the target's own defensive are restated like a wall", () => {
    expect(
      oppOf(
        attempt("prime", {
          primary: "immunity-baited",
          immunityBaited: true,
          immunityUpSinceS: 304.3,
        }),
      ),
    ).toBe(
      `PRIME (no trinket, no 20-99% wall in hand; ${KILL_ATTEMPT_IMMUNITY_ALREADY_UP_NAME} already up since 5:04)`,
    );
    expect(
      oppOf(
        attempt("prime", {
          primary: "defensive",
          defensivePopped: ["Barkskin"],
          defensivePoppedAtS: [300],
          externalReceived: ["Leap of Faith"],
          externalReceivedAtS: [301],
          selfSaved: ["Renewal"],
          selfSavedAtS: [302],
        }),
      ),
    ).toBe(
      "PRIME (no trinket, no 20-99% wall in hand; Barkskin already up since 5:00; Leap of Faith already up since 5:01; Renewal already up since 5:02)",
    );
  });

  it("only what the FAILED clause prints: a wall that went up inside the attempt, or a clause the fixed order hides, adds nothing — and then no legend line", () => {
    // went up inside the attempt
    const inside = attempt("prime", {
      primary: "defensive",
      defensivePopped: ["Barkskin"],
      defensivePoppedAtS: [310],
    });
    expect(oppOf(inside)).toBe("PRIME (no trinket, no 20-99% wall in hand)");
    // the wall prints; the own defensive that was up is not printed (no
    // external beside them), so it is not restated either
    const hidden = attempt("prime", {
      primary: "defensive",
      defensivePopped: ["Barkskin"],
      defensivePoppedAtS: [310],
      selfSaved: ["Renewal"],
      selfSavedAtS: [300],
    });
    const block = formatKillAttemptsForContext([hidden]);
    expect(block.join("\n")).toContain("FAILED: popped Barkskin");
    expect(oppOf(hidden, block)).toBe(
      "PRIME (no trinket, no 20-99% wall in hand)",
    );
    expect(block).not.toContain(KILL_ATTEMPTS_ALREADY_UP_LEGEND);
    // a trinket hides a wall that was up: the FAILED clause does not mark
    // it, the opportunity clause does not state it
    expect(
      oppOf(attempt("prime", { ...barkskinUp, primary: "trinketed" })),
    ).toBe("PRIME (no trinket, no 20-99% wall in hand)");
    // a KILL has no FAILED clause
    expect(
      oppOf(
        attempt("prime", barkskinUp, { killed: true, attribution: undefined }),
      ),
    ).toBe("PRIME (no trinket, no 20-99% wall in hand)");
  });
});

describe("our own Cyclone on the kill target: a fact clause after the outcome (I10)", () => {
  const CYCLONE = "33786";
  const cc = (spellId: string, atSeconds: number, durationSeconds: number) => ({
    spellId,
    spellName: spellId === CYCLONE ? "Cyclone" : "Polymorph",
    atSeconds,
    durationSeconds,
  });

  it("the predicate is the product's Cyclone reading, on the printed seconds — both ends included", () => {
    expect(isDamageImmuneControl(CYCLONE)).toBe(true);
    expect(isDamageImmuneControl("118")).toBe(false); // Polymorph: breakable, hittable
    expect(isDamageImmuneControl(null)).toBe(false);
    // bracket [0:40–0:45]
    expect(killAttemptBracketMeetsControl(40, 45, 42, 47)).toBe(true);
    expect(killAttemptBracketMeetsControl(40, 45, 45, 50)).toBe(true); // shares 0:45
    expect(killAttemptBracketMeetsControl(40, 45, 35, 40)).toBe(true); // shares 0:40
    // B4 (user 2026-10-24): the 5 s after the bracket, where the outcome is
    // read, count — a Cyclone that began at 0:46 … 0:50 meets it
    expect(killAttemptBracketMeetsControl(40, 45, 46, 51)).toBe(true);
    expect(killAttemptBracketMeetsControl(40, 45, 50, 55)).toBe(true);
    expect(killAttemptBracketMeetsControl(40, 45, 51, 56)).toBe(false);
    expect(killAttemptBracketMeetsControl(40, 45, 34, 39)).toBe(false);
  });

  it("only Cyclone, only an instance that prints a second or more, on the `[CC ON ENEMY]` line's own interval", () => {
    expect(
      ownImmuneControlsOverBracket(
        [
          cc("118", 41, 6), // Polymorph over the whole bracket: not this fact
          cc(CYCLONE, 42.7, 4.6), // prints 0:42 … (5s)
          cc(CYCLONE, 44.2, 0.3), // prints `<1s`
          cc(CYCLONE, 60, 5), // after the bracket
        ],
        40.3,
        45.9,
      ),
    ).toEqual([{ spellName: "Cyclone", fromSecond: 42, toSecond: 47 }]);
    expect(
      killAttemptOwnControlClause([
        { spellName: "Cyclone", fromSecond: 42, toSecond: 47 },
        { spellName: "Cyclone", fromSecond: 50, toSecond: 55 },
      ]),
    ).toBe("target in your team's Cyclone 0:42–0:47, 0:50–0:55");
  });

  // a Kidney Shot 10–15 s on e1 with team damage behind it; f1's Cyclone on
  // e1 12.4–17.4 s (2c6e85ec's shape: the stunned target blown up by its own
  // attackers' Druid)
  const cyclone = (targetId: string, fromS: number, durS: number) =>
    stunAuras(targetId, CYCLONE, fromS, durS);
  const build = (auraEvents: any[], extra: any[] = []) => {
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 11, 60_000)],
    });
    const e1 = unit("e1", { auraEvents });
    return extractKillAttempts([f1], [e1, ...extra], makeCombat(f1, e1, extra));
  };

  it("the clause sits after the outcome; the outcome and the tier are what they were without the Cyclone", async () => {
    await ensureAnalysisData();
    const plain = build(stunAuras("e1", KIDNEY, 10, 5));
    const withCyclone = build([
      ...stunAuras("e1", KIDNEY, 10, 5),
      ...cyclone("e1", 12.4, 5),
    ]);
    expect(withCyclone).toHaveLength(1);
    expect(withCyclone[0].ownImmuneControl).toEqual([
      { spellName: "Cyclone", fromSecond: 12, toSecond: 17 },
    ]);
    expect(plain[0].ownImmuneControl).toBeUndefined();
    expect(withCyclone[0].attribution).toEqual(plain[0].attribution);
    expect(withCyclone[0].opportunity).toEqual(plain[0].opportunity);
    const lineOf = (as: any[]) =>
      formatKillAttemptsForContext(as).find((l) => l.includes("] on e1 — "))!;
    expect(lineOf(withCyclone)).toBe(
      `${lineOf(plain)} | target in your team's Cyclone 0:12–0:17`,
    );
    expect(lineOf(plain)).toMatch(/\| FAILED: not enough damage$/);
    // the legend sentence only when a line carries the clause
    expect(formatKillAttemptsForContext(withCyclone)).toContain(
      KILL_ATTEMPTS_OWN_CONTROL_LEGEND,
    );
    expect(formatKillAttemptsForContext(plain)).not.toContain(
      KILL_ATTEMPTS_OWN_CONTROL_LEGEND,
    );
  });

  it("a Cyclone on ANOTHER enemy, or one that ended before the bracket's first second, adds nothing", async () => {
    await ensureAnalysisData();
    const other = unit("e2", { auraEvents: cyclone("e2", 12.4, 5) });
    expect(
      build(stunAuras("e1", KIDNEY, 10, 5), [other])[0].ownImmuneControl,
    ).toBeUndefined();
    expect(
      build([...stunAuras("e1", KIDNEY, 10, 5), ...cyclone("e1", 3.2, 5)])[0]
        .ownImmuneControl,
    ).toBeUndefined();
  });
});

describe("a bracket does not run across the target's Spirit of Redemption form (F17)", () => {
  const FORM = "215769";
  // the form on e1 itself, 16.4–25.4 s
  const form = (fromS = 16.4, toS = 25.4): any[] =>
    stunAuras("e1", FORM, fromS, toS - fromS).map((a) => ({
      ...a,
      srcUnitId: "e1",
      srcUnitName: "e1",
      auraType: "BUFF",
    }));

  it("attemptSpanOutsideForm: ends where the form begins, starts where a form it opened in ends, null when the form holds it all", () => {
    const forms = [{ startSeconds: 16.4, endSeconds: 25.4 }];
    // no form meets the span: the span itself
    expect(attemptSpanOutsideForm(forms, 2, 9)).toEqual({
      fromSeconds: 2,
      toSeconds: 9,
    });
    expect(attemptSpanOutsideForm([], 10, 30)).toEqual({
      fromSeconds: 10,
      toSeconds: 30,
    });
    expect(attemptSpanOutsideForm(forms, 10, 30)).toEqual({
      fromSeconds: 10,
      toSeconds: 16.4,
    });
    expect(attemptSpanOutsideForm(forms, 20, 40)).toEqual({
      fromSeconds: 25.4,
      toSeconds: 40,
    });
    expect(attemptSpanOutsideForm(forms, 18, 22)).toBeNull();
    // codex 40-FT-74: a span the form covers to its LAST second leaves
    // nothing — not a zero-length `[25.4–25.4]` attempt
    expect(attemptSpanOutsideForm(forms, 17, 25.4)).toBeNull();
    // a span that was one instant to begin with, outside any form, stays
    expect(attemptSpanOutsideForm(forms, 30, 30)).toEqual({
      fromSeconds: 30,
      toSeconds: 30,
    });
  });

  it("only the PRESSED form is cut around — the on-death form is the kill (codex 40-FT-74)", () => {
    expect([...PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS]).toEqual(["215769"]);
    const aura = (id: string, at: number, event: string) => ({
      spellId: id,
      destUnitId: "e1",
      logLine: { event, timestamp: at * 1000 },
    });
    const priest = {
      id: "e1",
      auraEvents: [
        aura("27827", 12, "SPELL_AURA_APPLIED"),
        aura("27827", 27, "SPELL_AURA_REMOVED"),
        aura("215769", 40, "SPELL_AURA_APPLIED"),
        aura("215769", 49, "SPELL_AURA_REMOVED"),
      ],
    } as never;
    const combat = { startTime: 0, endTime: 100_000 };
    // the [STATE] reader sees both forms …
    expect(extractSpiritOfRedemptionIntervals(priest, combat)).toEqual([
      { startSeconds: 12, endSeconds: 27 },
      { startSeconds: 40, endSeconds: 49 },
    ]);
    // … the attempt cut only the pressed one
    expect(
      extractSpiritOfRedemptionIntervals(
        priest,
        combat,
        PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS,
      ),
    ).toEqual([{ startSeconds: 40, endSeconds: 49 }]);
  });

  it("183-3-1104's shape: a stun before the form and a stun after it, inside one DR window, are two attempts — neither bracket holds the form", () => {
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 11, 60_000), dmg("f1", "e1", 28, 60_000)],
    });
    const stuns = [
      ...stunAuras("e1", KIDNEY, 10, 5),
      ...stunAuras("e1", KIDNEY, 27, 3),
    ];
    const without = unit("e1", { auraEvents: stuns });
    const one = extractKillAttempts([f1], [without], makeCombat(f1, without));
    // one DR chain (27 s is 12 s after the first stun's end): one bracket
    expect(one.map((a) => [a.fromSeconds, a.toSeconds])).toEqual([[10, 30]]);
    expect(one[0].stuns).toHaveLength(2);

    const e1 = unit("e1", { auraEvents: [...stuns, ...form()] });
    const two = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(two.map((a) => [a.fromSeconds, a.toSeconds])).toEqual([
      [10, 15],
      [27, 30],
    ]);
    expect(two.map((a) => a.stuns.length)).toEqual([1, 1]);
    // the DR level of the second go's opener is the chain's, untouched
    expect(two[1].openingDrLevel).toBe(one[0].stuns[1].drLevel);
  });

  it("a burst cluster on the priest ends where the form begins; left under the damage floor it is no attempt", async () => {
    await ensureAnalysisData();
    const build = (auraEvents: any[], damageAt: number[]) => {
      const f1 = unit("f1", {
        reaction: 1,
        spec: "71",
        spellCastEvents: [offensiveCast(10)],
        damageOut: damageAt.map((s) => dmg("f1", "e1", s, 60_000)),
      });
      const e1 = unit("e1", { auraEvents });
      return extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    };
    const plain = build([], [12, 26]);
    expect(plain).toHaveLength(1);
    expect(plain[0].anchor).toBe("burst");
    expect(plain[0].fromSeconds).toBe(10);
    expect(plain[0].toSeconds).toBeGreaterThan(16.4);
    // the form begins at 16.4 s: the bracket ends there, and the sums are
    // the cut span's — the hit at 26 s (after the form) is not in them
    const cut = build(form(), [12, 26]);
    expect(cut.map((a) => [a.fromSeconds, a.toSeconds])).toEqual([[10, 16.4]]);
    expect(cut[0].teamDamageToTarget).toBe(60_000);
    expect(cut[0].teamDamageToTargetInBracket).toBe(60_000);
    // every hit came after the form: nothing landed in the cut span
    expect(build(form(), [26, 27])).toEqual([]);
  });
});

describe("burst anchor: a Holy Paladin's Avenging Wrath is not one (B15c-U10)", () => {
  const cast = (spellId: string, spellName: string, atS: number): any => ({
    spellId,
    spellName,
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: ms(atS),
      parameters: [],
    },
  });
  const wings = (atS: number) => cast("31884", "Avenging Wrath", atS);

  it("the predicate: Holy Paladin + Avenging Wrath (or its activation) only", () => {
    const holy = { spec: CombatUnitSpec.Paladin_Holy };
    const ret = { spec: CombatUnitSpec.Paladin_Retribution };
    expect(anchorsKillAttempt(holy, "31884")).toBe(false);
    expect(anchorsKillAttempt(holy, "454351")).toBe(false); // Radiant Glory's proc of it
    expect(anchorsKillAttempt(ret, "31884")).toBe(true);
    expect(anchorsKillAttempt(holy, "1719")).toBe(true);
  });

  it("wings alone with real team damage behind them: no attempt for Holy, one for Retribution", async () => {
    await ensureAnalysisData();
    const attemptsFor = (spec: CombatUnitSpec) => {
      const e1 = unit("e1");
      const f1 = unit("f1", {
        reaction: 1,
        spec,
        spellCastEvents: [wings(40)],
        damageOut: [dmg("f1", "e1", 42, 60_000)],
      });
      return extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    };
    expect(attemptsFor(CombatUnitSpec.Paladin_Holy)).toHaveLength(0);
    const ret = attemptsFor(CombatUnitSpec.Paladin_Retribution);
    expect(ret).toHaveLength(1);
    expect(ret[0]!.anchorSpellName).toBe("Avenging Wrath");
  });

  it("it does not open a teammate's cluster either: the attempt starts at the teammate's cooldown and carries its name", async () => {
    await ensureAnalysisData();
    const e1 = unit("e1");
    const pal = unit("f1", {
      reaction: 1,
      spec: CombatUnitSpec.Paladin_Holy,
      spellCastEvents: [wings(40)],
    });
    const war = unit("f2", {
      reaction: 1,
      spellCastEvents: [offensiveCast(46)],
      damageOut: [dmg("f2", "e1", 48, 60_000)],
    });
    const combat = makeCombat(pal, e1);
    combat.units.f2 = war;
    const attempts = extractKillAttempts([pal, war], [e1], combat);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.anchorSpellName).toBe("Recklessness");
    expect(attempts[0]!.fromSeconds).toBe(46);
  });
});

// T12 ① d (user ruling 2026-10-10): a kill-attempt line does not run past the
// target's death or the round's end.
describe("extractKillAttempts — brackets end at the round's end and at the kill (T12 ① d)", () => {
  // 101-3-555 (Duration 2:20): `[2:18–2:21] on … Storm Bolt opener` — the
  // stun's nominal end, 1 s after ARENA_MATCH_END.
  it("a stun anchor's end is the round's end, not the stun's nominal end", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 138, 3.5) });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 139, 60_000)],
    });
    const combat = makeCombat(f1, e1);
    const open = extractKillAttempts([f1], [e1], combat);
    expect(open[0]!.toSeconds).toBeCloseTo(141.5, 6);

    combat.endTime = MATCH_START + 140_000;
    const cut = extractKillAttempts([f1], [e1], combat);
    expect(cut).toHaveLength(1);
    expect(cut[0]!.fromSeconds).toBe(138);
    expect(cut[0]!.toSeconds).toBe(140);
    expect(formatKillAttemptsForContext(cut).join("\n")).toContain(
      "[2:18–2:20] on e1",
    );
  });

  // 100-2-534: `[2:02–2:16] on … Zenith burst (no stun) | … | KILL`, the
  // target dead at 2:14 — the cooldown's own reach.
  it("a KILL's bracket ends at the death it is credited with", () => {
    const mk = (deathS?: number) => {
      const e1 = unit("e1", {
        deathRecords: deathS === undefined ? [] : [{ timestamp: ms(deathS) }],
      });
      const f1 = unit("f1", {
        reaction: 1,
        spellCastEvents: [offensiveCast(122)],
        damageOut: [dmg("f1", "e1", 124, 60_000)],
      });
      return extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    };
    const reach = mk()[0]!.toSeconds;
    expect(reach).toBeGreaterThan(130);

    const [kill] = mk(128.4);
    expect(kill!.killed).toBe(true);
    expect(kill!.killedAtSeconds).toBeCloseTo(128.4, 6);
    expect(kill!.toSeconds).toBeCloseTo(128.4, 6);
    // the damage figure is the anchor's, unchanged
    expect(kill!.teamDamageToTarget).toBe(60_000);
    const text = formatKillAttemptsForContext([kill!], [128.4]).join("\n");
    expect(text).toContain("[2:02–2:08] on e1 — Recklessness burst (no stun)");
    expect(text).toContain("| KILL");
    expect(text).not.toContain("outside every attempt window");
  });

  // fact9 D16 (409d2e4e r0 [2:10–2:12]): the Solo Shuffle round ended at a
  // teammate's death at 2:14; the team's damage in the log tail after it was
  // read into `team focus` and the `incl. the 5 s after` figure
  it("the kill-credit slack stops at the round's end", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 5) });
    const e2 = unit("e2");
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [
        dmg("f1", "e1", 12, 50_000),
        dmg("f1", "e1", 16, 20_000),
        dmg("f1", "e1", 18, 30_000), // after the round-ending death
        dmg("f1", "e2", 18.5, 40_000),
      ],
    });
    const f2 = unit("f2", {
      reaction: 1,
      info: {},
      deathRecords: [{ timestamp: ms(17) }],
    });
    const combat = makeCombat(f1, e1, [e2]);
    combat.units.f2 = f2;
    const [open] = extractKillAttempts([f1, f2], [e1, e2], combat);
    expect(open!.teamDamageToTarget).toBe(100_000);
    expect(open!.teamOnTargetPct).toBe(71);
    combat.startInfo.bracket = "Rated Solo Shuffle";
    const [cut] = extractKillAttempts([f1, f2], [e1, e2], combat);
    expect(cut!.teamDamageToTarget).toBe(70_000);
    expect(cut!.teamOnTargetPct).toBe(100);
  });

  it("a death in the kill-credit slack after the bracket leaves the bracket alone", () => {
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 10, 5),
      deathRecords: [{ timestamp: ms(18) }],
    });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 12, 50_000)],
    });
    const [a] = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(a!.killed).toBe(true);
    expect(a!.toSeconds).toBe(15);
    expect(a!.killedAtSeconds).toBeCloseTo(18, 6);
  });

  it("a FAILED attempt keeps its anchor's end", () => {
    const e1 = unit("e1");
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(122)],
      damageOut: [dmg("f1", "e1", 124, 60_000)],
    });
    const [a] = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(a!.killed).toBe(false);
    expect(a!.toSeconds).toBeGreaterThan(130);
  });

  it("a Solo Shuffle round ends at its first player death: the anchor ends there, and one opened after it is not an attempt", () => {
    const shuffle = (f1: any, e1: any, e2: any) => {
      const combat = makeCombat(f1, e1, [e2]);
      combat.startInfo = { ...combat.startInfo, bracket: "Rated Solo Shuffle" };
      return combat;
    };
    // e2 dies at 126 s: the round is over; the log runs on to 300 s
    const e2 = unit("e2", { deathRecords: [{ timestamp: ms(126) }] });
    const e1 = unit("e1");
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(122)],
      damageOut: [dmg("f1", "e1", 124, 60_000)],
    });
    const [a] = extractKillAttempts([f1], [e1, e2], shuffle(f1, e1, e2));
    expect(a!.targetUnitId).toBe("e1");
    expect(a!.toSeconds).toBe(126);

    const late = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(127)],
      damageOut: [dmg("f1", "e1", 128, 60_000)],
    });
    expect(
      extractKillAttempts([late], [e1, e2], shuffle(late, e1, e2)),
    ).toHaveLength(0);
    const lateStun = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 127, 3),
    });
    const hitter = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 128, 60_000)],
    });
    expect(
      extractKillAttempts(
        [hitter],
        [lateStun, e2],
        shuffle(hitter, lateStun, e2),
      ),
    ).toHaveLength(0);
  });

  // Post-hoc review 45-FT-98, finding 2: "two attempts on one target both
  // cover its death; the one not kept is un-killed and then not cut, so it
  // prints `[0:10–0:30] … FAILED` for a target dead at 0:24".
  it("the reviewed pair — a burst cluster 10–22 over a stun 14–19, the target dead at 18 — is one row, the KILL, cut at the death", () => {
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 14, 5),
      deathRecords: [{ timestamp: ms(18) }],
    });
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(10)],
      damageOut: [dmg("f1", "e1", 12, 60_000), dmg("f1", "e1", 16, 60_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    // the cluster is under a stun attempt that got the kill: not a row (F-K2)
    expect(
      attempts.map((a) => [a.anchor, a.fromSeconds, a.toSeconds, a.killed]),
    ).toEqual([["stun", 14, 18, true]]);
  });

  it("the row a shared death was not given to ended before it: it stays a FAILED row of its own, with its anchor's end", () => {
    // Kidney 40–45 (credit to 50), a burst opened at 46, the target dead at 48
    const e1 = unit("e1", {
      auraEvents: stunAuras("e1", KIDNEY, 40, 5),
      deathRecords: [{ timestamp: ms(48) }],
    });
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(46)],
      damageOut: [dmg("f1", "e1", 42, 60_000), dmg("f1", "e1", 47, 60_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(
      attempts.map((a) => [a.anchor, a.fromSeconds, a.toSeconds, a.killed]),
    ).toEqual([
      ["stun", 40, 45, false],
      ["burst", 46, 48, true],
    ]);
    const text = formatKillAttemptsForContext(attempts, [48]).join("\n");
    expect(text).toMatch(/\[0:40–0:45\] on e1 .* \| FAILED: /);
    expect(text).toMatch(/\[0:46–0:48\] on e1 .* \| KILL/);
  });

  // The property, over every way the two anchors can sit around one death:
  // no bracket holds its target's death and runs on, and one death is one
  // KILL. A grid, not a sample — 0 violations is the claim "the builders
  // cannot produce the reviewed line", and the cut on every credited row
  // (`extractKillAttempts`) is what keeps it true if a builder changes.
  it("no attempt's bracket runs past its target's death, whatever the anchors — stun × burst × second burst × death, 1,440 rounds", () => {
    const STUNS: Array<[number, number] | null> = [
      null,
      [20, 4],
      [33, 5],
      [41, 3],
      [47, 6],
    ];
    const BURSTS: Array<number | null> = [null, 12, 30, 39, 46, 52];
    const SECOND_BURSTS: Array<number | null> = [null, 14, 16, 30];
    const DEATHS = [21, 24.5, 36, 43, 44, 45.5, 48, 50, 53.2, 56, 58.9, 66];
    let rounds = 0;
    let sharedDeaths = 0;
    let rows = 0;
    for (const stun of STUNS)
      for (const burst of BURSTS)
        for (const gap of SECOND_BURSTS)
          for (const deathS of DEATHS) {
            rounds++;
            const casts =
              burst === null
                ? []
                : gap === null
                  ? [offensiveCast(burst)]
                  : [offensiveCast(burst), offensiveCast(burst + gap)];
            const e1 = unit("e1", {
              auraEvents: stun ? stunAuras("e1", KIDNEY, stun[0], stun[1]) : [],
              deathRecords: [{ timestamp: ms(deathS) }],
            });
            const f1 = unit("f1", {
              reaction: 1,
              spellCastEvents: casts,
              // a hit a second up to the death: every anchor clears the floor
              damageOut: Array.from({ length: 70 }, (_, i) => i + 5)
                .filter((s) => s <= deathS)
                .map((s) => dmg("f1", "e1", s, 60_000)),
            });
            const attempts = extractKillAttempts(
              [f1],
              [e1],
              makeCombat(f1, e1),
            );
            rows += attempts.length;
            const at = `stun ${stun} burst ${burst}+${gap} death ${deathS}`;
            for (const a of attempts) {
              // a bracket that holds the death ends at it
              if (a.fromSeconds <= deathS)
                expect(a.toSeconds, at).toBeLessThanOrEqual(deathS);
              expect(a.toSeconds, at).toBeGreaterThanOrEqual(a.fromSeconds);
              expect(a.attribution !== undefined, at).toBe(!a.killed);
            }
            const kills = attempts.filter((a) => a.killed);
            expect(kills.length, at).toBeLessThanOrEqual(1);
            // a second row whose kill-credit window held the same death
            if (
              kills.length === 1 &&
              attempts.some(
                (a) =>
                  !a.killed &&
                  a.fromSeconds <= deathS &&
                  deathS <= a.toSeconds + 5,
              )
            )
              sharedDeaths++;
          }
    expect(rounds).toBe(1440);
    // the grid reaches the tie-break — the property is not vacuous
    expect(sharedDeaths).toBeGreaterThan(20);
    expect(rows).toBeGreaterThan(rounds);
  });
});

// T12 ④ (user ruling 2026-10-10: print both numbers): the line printed the
// bracket beside a sum taken over the bracket + the 5 s kill-credit slack.
describe("KILL ATTEMPTS — the damage inside the bracket and with the 5 s after it (T12 ④)", () => {
  // ae9d6fbc: `[5:41–5:46] … Maim opener … (0.87M on target) | FAILED: not
  // enough damage` — 0.39M inside the Maim, 0.87M through the 5 s after it.
  const maim = () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 341, 5) });
    const e2 = unit("e2");
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [
        dmg("f1", "e1", 343, 390_000),
        dmg("f1", "e1", 349, 480_000),
        dmg("f1", "e2", 344, 65_000),
        dmg("f1", "e1", 352, 500_000), // past the slack: in neither
        dmg("f1", "e1", 340, 500_000), // before the bracket: in neither
      ],
    });
    const combat = makeCombat(f1, e1, [e2]);
    combat.endTime = MATCH_START + 400_000;
    return extractKillAttempts([f1], [e1, e2], combat);
  };

  it("both sums are on the attempt; the one the outcome reads is unchanged", () => {
    const [a] = maim();
    expect(a!.fromSeconds).toBe(341);
    expect(a!.toSeconds).toBe(346);
    expect(a!.teamDamageToTargetInBracket).toBe(390_000);
    expect(a!.teamDamageToTarget).toBe(870_000);
    // team focus stays on the [from, to + 5 s] span: 870 / (870 + 65)
    expect(a!.teamOnTargetPct).toBe(93);
    expect(a!.attribution?.primary).toBe("pressure");
  });

  it("the line prints both, and the legend says which is which", () => {
    const text = formatKillAttemptsForContext(maim());
    // (the opener's name and the tier depend on loaded spell data — not pinned)
    const line = text.find((l) => l.startsWith("  [5:41–5:46] on e1 — "));
    expect(line).toMatch(
      / \| team focus 93% \(0\.39M on target inside it, 0\.87M incl\. the 5 s after\) \| FAILED: not enough damage$/,
    );
    const legend = text.find((l) => l.includes("on target inside it, B M"));
    expect(legend).toContain(
      "A inside the printed bracket, B over the bracket and the 5 s after it",
    );
    expect(legend).toContain("are read over that longer span (B)");
    expect(text.join("\n")).not.toContain("M on target)");
  });

  it("damage only in the 5 s after the bracket: still an attempt (the 30k floor reads the longer span), 0.00M inside", () => {
    const e1 = unit("e1", { auraEvents: stunAuras("e1", KIDNEY, 10, 5) });
    const f1 = unit("f1", {
      reaction: 1,
      damageOut: [dmg("f1", "e1", 18, 60_000)],
    });
    const attempts = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.teamDamageToTargetInBracket).toBe(0);
    expect(attempts[0]!.teamDamageToTarget).toBe(60_000);
    expect(formatKillAttemptsForContext(attempts).join("\n")).toContain(
      "(0.00M on target inside it, 0.06M incl. the 5 s after)",
    );
  });

  it("a KILL's inside figure stops at the bracket it prints — the death", () => {
    const e1 = unit("e1", {
      deathRecords: [{ timestamp: ms(128.4) }],
    });
    const f1 = unit("f1", {
      reaction: 1,
      spellCastEvents: [offensiveCast(122)],
      damageOut: [
        dmg("f1", "e1", 124, 60_000),
        dmg("f1", "e1", 128.4, 25_000), // the killing blow, at the death
        dmg("f1", "e1", 129, 7_000), // logged after the death
      ],
    });
    const [kill] = extractKillAttempts([f1], [e1], makeCombat(f1, e1));
    expect(kill!.killed).toBe(true);
    expect(kill!.toSeconds).toBeCloseTo(128.4, 6);
    expect(kill!.teamDamageToTargetInBracket).toBe(85_000);
    expect(kill!.teamDamageToTarget).toBe(92_000);
  });
});
