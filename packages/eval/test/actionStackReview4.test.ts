/**
 * The reproductions of the second stage-3 review (2026-12-31), as seeds of the
 * rulers: each is a round, a set of answers and one reader's cards. On the
 * code the review read, the rulers (`ruled`) report every one of them; here
 * they say nothing. What the card has to be is stated beside it.
 */
import {
  extractCandidateFindings,
  missedPurgeCharge,
  missedPurgeEvents,
} from "@gladlog/analysis/src/analysis/candidateFindings";
import { kickPriorityMissedEvents } from "@gladlog/analysis/src/analysis/candidates/kickPriority";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import {
  annotateMissedPurgesWithKillWindows,
  reconstructDispelSummary,
} from "@gladlog/analysis/src/utils/dispelAnalysis";
import { analyzeKillWindowTargetSelection } from "@gladlog/analysis/src/utils/killWindowTargetSelection";
import { computeOffensiveWindowsUncached } from "@gladlog/analysis/src/utils/offensiveWindows";
import {
  attachStackRound,
  type StackAnswer,
} from "@gladlog/analysis/src/utils/stackReadiness";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeDispelAction,
  makeInterruptEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  FOE,
  HERO,
  MATE,
  round,
  START,
} from "../../analysis/test/support/stackRounds";
import { type Force, forced, restoreStack, ruled } from "./support/forcedStack";
import {
  BARK,
  healedDruid,
  KICK_ID,
  kicksOn,
  placed,
  press,
  REF,
  switchRound,
  TRINKET,
} from "./support/stage3Rounds";

beforeAll(() => ensureAnalysisData());
afterEach(restoreStack);

type Said = StackAnswer["state"];
const THIRD = "Player-1-00000004";
const player = (
  spec: CombatUnitSpec,
  cls: CombatUnitClass,
  teamId = "0",
  talents: unknown[] = [],
) => ({
  spec,
  class: cls,
  info: { teamId, talents },
});
const aura = (
  id: string,
  [fromS, toS]: [number, number],
  on: string,
  by = FOE,
  kind = "DEBUFF",
) =>
  [LogEvent.SPELL_AURA_APPLIED, LogEvent.SPELL_AURA_REMOVED].map((event, i) =>
    makeAuraEvent(
      event as never,
      id,
      START + (i ? toS : fromS) * 1000,
      by,
      on,
      kind as never,
    ),
  );
const ofType = (combat: AtomicArenaCombat, type: string) => () =>
  extractCandidateFindings(combat as never, HERO).filter(
    (c) => c.type === type,
  );

const CLEANSE = "4987";
const PURIFY = "527";
const sheeped = (
  priestY: number,
  priestAuras: unknown[],
  dispelled: boolean,
  paladinAuras: unknown[] = [],
) => {
  const combat = round(
    {
      ...player(CombatUnitSpec.Warrior_Arms, CombatUnitClass.Warrior),
      advancedActions: placed(HERO, 0, 0) as never,
      auraEvents: aura("118", [10, 15], HERO) as never,
    },
    {
      mate: {
        ...player(CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin),
        advancedActions: placed(MATE, 0, 2) as never,
        auraEvents: paladinAuras as never,
        ...(dispelled && {
          spellCastEvents: [press(CLEANSE, 15, MATE, HERO)],
          actionOut: [
            makeDispelAction(
              START + 15_000,
              MATE,
              HERO,
              CLEANSE,
              "118",
              "Polymorph",
              HERO,
              MATE,
            ),
          ] as never,
        }),
      },
    },
  );
  Object.assign(combat.units[FOE]!, {
    ...player(CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, "1"),
    advancedActions: placed(FOE, 0, 20),
  });
  combat.units[THIRD] = makeUnit(THIRD, {
    ...player(CombatUnitSpec.Priest_Discipline, CombatUnitClass.Priest),
    advancedActions: placed(THIRD, 0, priestY) as never,
    auraEvents: priestAuras as never,
  });
  return combat;
};
const cleanseSays =
  (paladin: Said): Force =>
  (id) =>
    id === CLEANSE ? paladin : id === PURIFY ? "ready" : undefined;

describe("P1-1 撤掉一位驱散者,责任不转给做不到的人", () => {
  it.each([
    ["晚驱:牧师在 85 码外", () => sheeped(85, [], true)],
    [
      "漏驱:牧师在范围内,但 9–15 秒被晕",
      () => sheeped(3, aura("853", [9, 15.5], THIRD), false),
    ],
  ])("%s", (_, build) => {
    const combat = build();
    const got = ruled(
      cleanseSays("unknown"),
      ofType(combat, "missed-cleanse"),
      combat,
    );
    expect(got.accuse).toHaveLength(1);
    expect(got.accuse[0]!.facts.eligibleDispellers).toBe(
      "Holy Paladin, Discipline Priest",
    );
    expect(got.reports).toEqual([]);
    expect(got.drop).toEqual([]);
    expect(got.down).toEqual([]);
    // the paladin shown to have it: the card stands
    expect(
      ruled(cleanseSays("ready"), ofType(combat, "missed-cleanse"), combat)
        .drop,
    ).toHaveLength(1);
  });
});

describe("第 1 轮 P1-1 撤掉的那位在忙什么,也跟着走", () => {
  it("圣骑只忙 2 秒但不明,牧师整段在喝水:留下的写牧师的", () => {
    const DRINK = "1291791";
    const combat = sheeped(
      3,
      aura(DRINK, [9, 20], THIRD, THIRD, "BUFF"),
      false,
      aura(DRINK, [13, 30], MATE, MATE, "BUFF"),
    );
    const got = ruled(
      cleanseSays("unknown"),
      ofType(combat, "missed-cleanse"),
      combat,
    );
    expect(got.accuse[0]!.facts.dispellerCastingS).toBe("2.0");
    expect(got.reports).toEqual([]);
    expect(got.drop[0]!.facts.dispellerCastingS).toBe("5.0");
  });
});

describe("P1-2 敌方位移、打断不明,不能放行「站远些就断不到」", () => {
  const [CHARGE, LEAP, PUMMEL] = ["100", "6544", "6552"];
  const eaten = () => {
    const bar = press("118", 50, HERO, FOE);
    Object.assign(bar.logLine, { event: LogEvent.SPELL_CAST_START });
    const combat = round(
      {
        ...player(CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage),
        advancedActions: placed(HERO, 0, 0, 30) as never,
        castStartEvents: [bar],
        actionIn: [
          Object.assign(
            makeInterruptEvent(
              PUMMEL,
              "Pummel",
              "118",
              "Polymorph",
              START + 51_000,
              FOE,
              FOE,
            ),
            { destUnitId: HERO, destUnitName: HERO },
          ),
        ] as never,
      },
      { endS: 120 },
    );
    Object.assign(combat.units[FOE]!, {
      ...player(CombatUnitSpec.Warrior_Arms, CombatUnitClass.Warrior, "1"),
      // 20 yd off as the bar starts, in reach a second later
      advancedActions: [
        ...placed(FOE, 0, 20).slice(0, 51),
        ...placed(FOE, 0, 3).slice(51),
      ],
      spellCastEvents: [
        press(CHARGE, 10, FOE),
        press(LEAP, 45, FOE),
        press(PUMMEL, 51, FOE, HERO),
      ],
    });
    return combat;
  };
  const says =
    (charge: Said, leap: Said, kick: Said = "ready"): Force =>
    (id, unitId) =>
      unitId !== FOE
        ? undefined
        : id === CHARGE
          ? charge
          : id === LEAP
            ? leap
            : id === PUMMEL
              ? kick
              : undefined;

  it("冲锋没好、飞跃不明:留下的卡不说「可以」", () => {
    const combat = eaten();
    const read = ofType(combat, "kick-eaten");
    const got = ruled(says("down", "unknown"), read, combat);
    expect(got.accuse[0]!.facts.outRangeable).toMatch(/^yes/);
    expect(got.ready[0]!.facts.outRangeable).toBe(
      "withhold (Heroic Leap ready)",
    );
    expect(got.reports).toEqual([]);
    expect(got.drop[0]!.facts.outRangeable).toBeUndefined();
    expect(got.demote[0]!.unverified!.facts).toContain("outRangeable");
    const shut = ruled(says("down", "down"), read, combat);
    expect(shut.drop[0]!.facts.outRangeable).toMatch(/^yes/);
    expect(shut.reports).toEqual([]);
  });
  it("谁能断、有几个:打断不明就不说", () => {
    const combat = eaten();
    const got = ruled(
      says("down", "down", "unknown"),
      ofType(combat, "kick-eaten"),
      combat,
    );
    expect(got.accuse[0]!.facts.kickersInRange).toBeDefined();
    expect(got.reports).toEqual([]);
    expect(got.drop[0]!.facts.kickersInRange).toBeUndefined();
  });
});

describe("P1-3 / P1-6 击杀窗:每个防御的每一刻都要有证据", () => {
  const windowsOf = (combat: AtomicArenaCombat) =>
    computeOffensiveWindowsUncached(
      [combat.units[FOE]!, combat.units[MATE]!],
      [combat.units[HERO]!],
      combat,
    ).filter((w) => w.targetUnitId === FOE);
  const purge = (combat: AtomicArenaCombat) => () => {
    const row = {
      timeSeconds: 112,
      durationSeconds: 5,
      enemyName: "F",
      spellName: "Buff",
      spellId: "1",
      priority: "High",
      purgeWasOnCD: false,
      heldBy: [
        { holderId: HERO, spellId: "528", name: "Dispel Magic", proven: true },
      ],
    };
    annotateMissedPurgesWithKillWindows([row as never], windowsOf(combat));
    return missedPurgeEvents([row as never]);
  };
  it("P1-3 本来就该驱的增益:卡留着,「在击杀窗内」撤掉", () => {
    const combat = healedDruid();
    const force: Force = (id, _, ms) => {
      if (id !== BARK) return undefined;
      const s = (ms - START) / 1000;
      return s < 110 ? "unknown" : s < 113 ? "down" : "ready";
    };
    const got = ruled(force, purge(combat), combat);
    expect(got.accuse[0]!.facts.inKillWindow).toBe("yes");
    expect(got.reports).toEqual([]);
    expect(got.drop[0]!.facts.inKillWindow).toBeUndefined();
    expect(got.demote[0]!.unverified).toEqual({
      buttons: [],
      facts: ["inKillWindow"],
    });
  });

  it("P1-3 页面自己的行(不在菜单里)按同一笔账:撤、标、关栈没有这一项", () => {
    const bark = { holderId: FOE, spellId: BARK, name: "Barkskin", atS: 5, premise: true as const };
    const row = (proven: boolean) =>
      ({
        timeSeconds: 10,
        priority: "High",
        duringKillWindow: true,
        heldBy: [{ holderId: HERO, spellId: "528", name: "Dispel Magic", atS: 10, proven: true }],
        killWindowDefensesDown: [{ ...bark, proven }],
      }) as never;
    expect(missedPurgeCharge(row(false))).toEqual({});
    for (const [policy, open] of [
      ["accuse", { readiness: undefined }],
      ["demote", { readiness: "unverified" }],
      ["drop", undefined],
    ] as const) {
      forced(() => undefined, policy);
      const said = missedPurgeCharge(row(false));
      if (open) expect(said?.readiness).toBe(open.readiness);
      else expect(said).toBeUndefined();
      expect(missedPurgeCharge(row(true))?.accused).toHaveLength(2);
      restoreStack();
    }
  });

  const kicks = (combat: AtomicArenaCombat) => () =>
    kickPriorityMissedEvents(
      kicksOn(combat, [HERO]),
      { id: HERO, name: "H" },
      { lookup: () => REF },
    );
  it.each([
    ["好了", "ready"],
    ["不明", "unknown"],
  ] as const)("P1-6 树皮术正好在起读那一刻转好(%s)", (_, at) => {
    const combat = healedDruid({}, 10);
    const got = ruled(
      (id, _u, ms) =>
        id === KICK_ID
          ? "ready"
          : id !== BARK
            ? undefined
            : ms < START + 70_000
              ? "down"
              : at,
      kicks(combat),
      combat,
    );
    expect(got.accuse).toHaveLength(at === "ready" ? 0 : 1);
    expect(got.reports).toEqual([]);
    expect(got.drop).toEqual([]);
  });
  it("P1-6 没按过的不灭决心也问:都没好就有窗,没好才算", () => {
    const [PACT, RESOLVE] = ["108416", "104773"];
    const combat = healedDruid();
    Object.assign(combat.units[FOE]!, {
      ...player(
        CombatUnitSpec.Warlock_Demonology,
        CombatUnitClass.Warlock,
        "1",
        [{ id1: 71936, id2: 91444, count: 1 }],
      ),
      spellCastEvents: [press(PACT, 50, FOE)],
    });
    const says =
      (resolve: Said): Force =>
      (id) =>
        id === KICK_ID
          ? "ready"
          : id === PACT
            ? "down"
            : id === RESOLVE
              ? resolve
              : undefined;
    const got = ruled(says("down"), kicks(combat), combat, [RESOLVE]);
    expect(got.reports).toEqual([]);
    expect(got.accuse).toHaveLength(1);
    expect(
      got.accuse[0]!.accused!.filter((b) => b.premise).map((b) => b.name),
    ).toEqual(expect.arrayContaining(["Dark Pact", "Unending Resolve"]));
    for (const s of ["ready", "unknown"] as const)
      expect(ruled(says(s), kicks(combat), combat).accuse).toEqual([]);
  });
});

describe("P1-4 漏驱增益:责任不转给够不到的那位", () => {
  const CONSUME = "278326";
  const shielded = () => {
    const havoc = (y: number, id: string) => ({
      ...player(
        CombatUnitSpec.DemonHunter_Havoc,
        CombatUnitClass.DemonHunter,
        "0",
        [{ id1: 91006, id2: 112926, count: 1 }],
      ),
      advancedActions: placed(id, 0, y) as never,
      // they have it: pressed earlier
      spellCastEvents: [press(CONSUME, 1, id, FOE)],
    });
    const combat = round(havoc(80, HERO), { mate: havoc(2, MATE) });
    Object.assign(combat.units[FOE]!, {
      ...player(
        CombatUnitSpec.Paladin_Retribution,
        CombatUnitClass.Paladin,
        "1",
      ),
      advancedActions: placed(FOE, 0, 0),
      auraEvents: aura("1022", [20, 30], FOE, FOE, "BUFF"),
    });
    return combat;
  };
  it("有证据的在 80 码外,不明的在 2 码:整张撤", () => {
    const combat = shielded();
    const read = () =>
      missedPurgeEvents(
        reconstructDispelSummary(
          [combat.units[HERO]!, combat.units[MATE]!],
          [combat.units[FOE]!],
          combat as never,
        ).missedPurgeWindows,
      );
    const says =
      (mate: Said): Force =>
      (id, unitId) =>
        id !== CONSUME ? undefined : unitId === HERO ? "ready" : mate;
    const got = ruled(says("unknown"), read, combat);
    expect(got.accuse).toHaveLength(1);
    expect(got.reports).toEqual([]);
    expect(got.drop).toEqual([]);
    expect(ruled(says("ready"), read, combat).drop).toHaveLength(1);
  });
});

describe("P1-5 卡片旁边顺带说的「他也有」", () => {
  it("自己能解的那个按钮不明:不说", () => {
    const [CLOAK, PURIFY] = ["31224", "527"];
    const combat = round(
      {
        ...player(
          CombatUnitSpec.Rogue_Assassination,
          CombatUnitClass.Rogue,
          "0",
          [{ id1: 90697, id2: 112585, count: 1 }],
        ),
        advancedActions: placed(HERO, 0, 0) as never,
        spellCastEvents: [press(CLOAK, 1)],
        auraEvents: aura("122", [10, 14], HERO) as never,
      },
      {
        mate: {
          ...player(CombatUnitSpec.Priest_Discipline, CombatUnitClass.Priest),
          advancedActions: placed(MATE, 0, 3) as never,
        },
      },
    );
    Object.assign(combat.units[FOE]!, {
      ...player(CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, "1"),
      advancedActions: placed(FOE, 0, 20),
    });
    const says =
      (cloak: Said): Force =>
      (id) =>
        id === PURIFY ? "ready" : id === CLOAK ? cloak : undefined;
    const read = ofType(combat, "missed-cleanse");
    const shown = ruled(says("ready"), read, combat);
    expect(shown.drop[0]!.facts).toMatchObject({
      ownerSelfRemoval: "Cloak of Shadows",
    });
    // (the ledger has it on cooldown: said to be ready by nobody, not said)
    const got = ruled(says("unknown"), read, combat);
    expect(got.reports).toEqual([]);
    expect(got.drop[0]?.facts.ownerSelfRemoval).toBeUndefined();
  });

  it("还有谁能断:只列有证据的", () => {
    const combat = healedDruid({
      spellCastEvents: [press(KICK_ID, 20, HERO, FOE)],
    });
    combat.units[THIRD] = Object.assign({}, combat.units[HERO]!, {
      id: THIRD,
      name: "Mate-R-US",
      spellCastEvents: [press(KICK_ID, 20, THIRD, FOE)],
      advancedActions: placed(THIRD, 0, 1),
    });
    const read = () =>
      kickPriorityMissedEvents(
        kicksOn(combat, [HERO, THIRD]),
        { id: HERO, name: "H" },
        { lookup: () => REF },
      );
    const says =
      (mate: Said): Force =>
      (id, unitId) =>
        id === BARK
          ? "down"
          : id !== KICK_ID
            ? undefined
            : unitId === HERO
              ? "ready"
              : mate;
    const got = ruled(says("unknown"), read, combat);
    expect(got.accuse[0]!.facts.othersFeasible).toBe("Mate-R-US");
    expect(got.reports).toEqual([]);
    expect(got.drop[0]!.facts.othersFeasible).toBeUndefined();
    expect(got.drop[0]!.factParts?.othersFeasible).toBeUndefined();
    expect(got.demote[0]!.unverified).toEqual({
      buttons: [],
      facts: ["othersFeasible"],
    });
    expect(
      ruled(says("ready"), read, combat).drop[0]!.facts.othersFeasible,
    ).toBe("Mate-R-US");
  });
});

describe("P1-7 该换目标:徽章有没有,选目标时就问", () => {
  const read = (combat: AtomicArenaCombat) =>
    ofType(combat, "burst-into-mitigation");
  const says =
    (trinket: Said): Force =>
    (id) =>
      id === TRINKET ? trinket : id === "104773" ? "ready" : undefined;
  it("两人的徽章都有证据在手:没有更软的目标,没有卡", () => {
    const combat = switchRound();
    const got = ruled(says("ready"), read(combat), combat);
    expect(got.reports).toEqual([]);
    expect(got.accuse).toEqual([]);
    const gone = ruled(says("down"), read(combat), combat);
    expect(gone.reports).toEqual([]);
    expect(gone.drop).toHaveLength(1);
  });
  it("种族技能的共用锁不算徽章没了(P-b7)", () => {
    const combat = switchRound();
    // the softer one has a trinket only his racial's lock holds
    Object.assign(combat.units[MATE]!, {
      spellCastEvents: [press("59752", 60, MATE)],
    });
    const locked: Force = (id, unitId) =>
      id === TRINKET
        ? "down"
        : id === "104773" && unitId === FOE
          ? "ready"
          : undefined;
    expect(ruled(locked, read(combat), combat).accuse).toEqual([]);
  });
});

describe("全部答「不明」时,读数一字不差就是关栈那份", () => {
  const plain = (value: unknown) =>
    JSON.parse(
      JSON.stringify(value, (k, v) =>
        k === "defensesDown" || k === "backAtEnd" ? undefined : v,
      ),
    );
  const sameAsOff = (read: () => unknown, combat: AtomicArenaCombat) => {
    const off = plain(read());
    forced(() => "unknown", "accuse");
    attachStackRound(combat, undefined);
    expect(plain(read())).toEqual(off);
    return off;
  };

  it("该换目标:选了谁、几张墙、徽章", () => {
    const combat = switchRound();
    const off = sameAsOff(
      () =>
        analyzeKillWindowTargetSelection(
          [{ targetUnitId: FOE, fromSeconds: 70, toSeconds: 76, durationSeconds: 6 }],
          [combat.units[FOE]!, combat.units[MATE]!],
          combat,
        ),
      combat,
    );
    expect(off[0].betterTargetExists).toBe(true);
  });
  it.each([50, 81.141])("易伤窗的两端(树皮术按在 %s 秒)", (barkS) => {
    const combat = healedDruid({}, barkS);
    // the round goes on past the button's return
    Object.assign(combat, { endTime: START + 200_000 });
    const off = sameAsOff(
      () =>
        computeOffensiveWindowsUncached(
          [combat.units[FOE]!, combat.units[MATE]!],
          [combat.units[HERO]!],
          combat,
        ),
      combat,
    );
    expect(off.some((w: { targetUnitId: string }) => w.targetUnitId === FOE)).toBe(true);
  });
});
