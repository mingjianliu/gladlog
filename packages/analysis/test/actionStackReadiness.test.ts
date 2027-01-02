/**
 * The cooldown ledger's readers on the action stack (rehearsal, ruling
 * 2026-12-30): what each switch does, who gets the ledger's answer when the
 * stack has none, and what an unknown may and may not do.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import {
  RECHARGE_MECHANISMS,
  type RechargeMechanism,
  type RechargeQuery,
} from "../src/actionWindows/rechargeMechanisms";
import { applyUnknownPolicy } from "../src/analysis/accusedButtons";
import { refusedNeverWentOut } from "../src/analysis/candidateFindings";
import { backlashDispelDecisionPoints } from "../src/analysis/candidates/backlashDispel";
import { cdHoardedEvents } from "../src/analysis/candidates/cooldownTiming";
import { filterIntentGuardEvidence } from "../src/analysis/candidates/shared";
import { channelInterruptFacts } from "../src/analysis/channelNote";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import { prepareAnalysedRound } from "../src/utils/arenaLeave";
import {
  actWindowFor,
  cannotCastIntervalsForSpells,
} from "../src/utils/cannotCastIntervals";
import { combatMemo } from "../src/utils/combatMemo";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  cdEverReady,
  cdReadiness,
  unitCooldownEntry,
  unitCooldownReadiness,
  unitCooldownThroughout,
} from "../src/utils/cooldowns";
import {
  buildDeathOutcomeSummary,
  freeToPressMsBefore,
  lastPressBehindAvailability,
  wasSpellLockedOutThroughWindow,
} from "../src/utils/deathOutcomeAnalysis";
import { interruptCooldownRemainingMs } from "../src/utils/enemyInterrupts";
import { killOpportunityAt } from "../src/utils/killWindowTargetSelection";
import { historyClock, openingHistory } from "../src/utils/openingHistory";
import {
  parseRawStreams,
  type RawStreams,
} from "../src/utils/rawStreams";
import { roundLinesOf, withRoundLines } from "../src/utils/roundLines";
import {
  ACTION_STACK_FLAGS,
  both,
  gcdReading,
  ledgerSays,
  onStackError,
  pressReadiness,
  PROVEN,
  reachReading,
  type Readiness,
  reading,
  registerStackProvider,
  returnToSay,
  type Say,
  type StackAnswer,
  type StackAsk,
  stackCounts,
  type StackCut,
  stackHolds,
  STATED_PRICE,
  stackProvider,
  stackRoundOf,
  stackRoundOfUnit,
  STANDING,
  unlessDown,
  untold,
} from "../src/utils/stackReadiness";
import {
  makeAuraEvent,
  makeDispelAction,
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";
import {
  CALL,
  cast,
  entryOf,
  FOE,
  HERO,
  KICK,
  lines,
  MATE,
  PET,
  rogue,
  round,
  stamp,
  START,
  VIAL,
  witnessed,
} from "./support/stackRounds";

let restore = () => {};
const use = (...args: Parameters<typeof setActionStack>) => {
  restore();
  restore = setActionStack(...args);
};
beforeAll(() => ensureAnalysisData());
beforeEach(() => {
  for (const m of Object.values(stackCounts)) m.clear();
});
afterEach(() => {
  restore();
  restore = () => {};
});

/** "in hand" with an unknown read as the ledger reads it */
const inHand = (...ask: Parameters<typeof cdReadiness>) =>
  STANDING.ready(cdReadiness(...ask));
/** …and by the stack's word alone */
const proven = (...ask: Parameters<typeof cdReadiness>) =>
  PROVEN.ready(cdReadiness(...ask));

describe("开关与未知处理", () => {
  it("默认全关:读者不问行动栈", () => {
    expect(ACTION_STACK_FLAGS).toEqual({
      cooldown: false,
      control: false,
      gcd: false,
      reach: false,
      foeOpening: false,
      unknown: "accuse",
    });
    const combat = round(rogue);
    expect(cdReadiness(entryOf(combat), 3)).toEqual(ledgerSays(true));
    expect(stackCounts.readings.size).toBe(0);
  });

  const unknown: StackAnswer = { state: "unknown", code: "x" };
  const say = (today: boolean, stack: StackAnswer): Readiness =>
    reading("cooldown", today, stack, HERO, `${today}|${stack.state}`);
  it("未知沿用旧值;只认证实时两头都不算", () => {
    for (const today of [true, false]) {
      const r = say(today, unknown);
      expect([STANDING.ready(r), STANDING.down(r)]).toEqual([today, !today]);
      expect([PROVEN.ready(r), PROVEN.down(r)]).toEqual([false, false]);
      // a rule that needs the button gone: it may still be in hand
      expect(unlessDown(PROVEN).ready(r)).toBe(true);
      expect(unlessDown(STANDING).ready(r)).toBe(today);
    }
  });
  it("有答案就是那个答案,不管旧台账怎么说、怎么问", () => {
    for (const today of [true, false])
      for (const state of ["ready", "down"] as const)
        for (const by of [STANDING, PROVEN, unlessDown(PROVEN)]) {
          const r = say(today, { state, code: "x" });
          expect([by.ready(r), by.down(r)]).toEqual([
            state === "ready",
            state === "down",
          ]);
        }
  });
  it("两个读数合成一个:一个没好就是没好,没有没好的才轮到未知", () => {
    const [up, down, open] = (["ready", "down", "unknown"] as const).map(
      (state) => say(true, { state, code: state }),
    ) as [Readiness, Readiness, Readiness];
    expect(both(up, up).said).toBe("ready");
    expect([both(up, open).said, both(open, up).said]).toEqual(["unknown", "unknown"]);
    expect([both(open, down).said, both(down, open).said]).toEqual(["down", "down"]);
    expect(both(open, ledgerSays(false)).today).toBe(false);
  });

  it("行动栈抛错:记数并沿用旧值,不把异常漏给候选层", () => {
    use("A");
    const real = stackProvider();
    registerStackProvider({
      ...real,
      cooldown: () => ({ state: "unknown", code: "stack-error" }),
    });
    try {
      const combat = round(rogue);
      const r = pressReadiness(true, combat.units[HERO]!, VIAL, START + 3000);
      expect([STANDING.ready(r), PROVEN.ready(r)]).toEqual([true, false]);
      expect(stackCounts.unknown.get("cooldown|stack-error")).toBe(1);
    } finally {
      registerStackProvider(real);
    }
  });
});

describe("冷却(A 臂)", () => {
  it("开场见证齐全:没按过的自疗可用;没有原始行:未知,沿用旧值但不算证实", () => {
    use("A");
    expect(proven(entryOf(round(rogue)), 3)).toBe(true);
    const blind = entryOf(round(rogue, { streams: undefined }));
    for (const r of [cdReadiness(blind, 3), cdEverReady(blind)])
      expect([r.said, r.today]).toEqual(["unknown", true]);
  });
  it("台账自己的函数不问行动栈,开着栈也一样", () => {
    use("A");
    const real = stackProvider();
    registerStackProvider({ ...real, cooldown: () => ({ state: "down", code: "x" }) });
    try {
      const cd = entryOf(round(rogue));
      expect(cdAvailableAt(cd, 3)).toBe(true);
      expect(stackCounts.readings.size).toBe(0);
      expect(inHand(cd, 3)).toBe(false);
    } finally {
      registerStackProvider(real);
    }
  });

  it("同一显示秒里按掉的按钮已经花掉;回转边上留 0.5 s", () => {
    use("A");
    const combat = round({ ...rogue, spellCastEvents: [cast(VIAL, 10.4)] });
    const cd = entryOf(combat);
    expect(inHand(cd, 9)).toBe(true);
    expect(inHand(cd, 10, { printedSecond: true })).toBe(false);
    // the press comes 0.4 s after the instant asked about
    expect(inHand(cd, 10)).toBe(true);
    const back = 10.4 + cd.cooldownSeconds;
    expect(back).toBeLessThan(60);
    expect(inHand(cd, back - CD_INSTANT_SLACK_S - 0.1)).toBe(false);
    expect(inHand(cd, back - CD_INSTANT_SLACK_S + 0.1)).toBe(true);
  });

  it("自律只挡挂着它的目标(保护祝福)", () => {
    use("A");
    const paladin = {
      spec: CombatUnitSpec.Paladin_Holy,
      class: CombatUnitClass.Paladin,
      // Blessing of Protection picked
      info: { talents: [{ id1: 81616, id2: 102604, count: 1 }] },
    };
    const combat = round(paladin, {
      mate: {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "25771",
            START + 5000,
            FOE,
            MATE,
            "DEBUFF",
          ),
        ],
      },
    });
    const hero = combat.units[HERO]!;
    const can = (target: string) =>
      STANDING.ready(pressReadiness(true, hero, "1022", START + 8000, { target }));
    expect(can(MATE)).toBe(false);
    expect(can(FOE)).toBe(true); // no lockout there: unknown keeps the ledger
  });
  // One target from the readiness to the seconds printed beside it (STEP2
  // review): the paladin carries Forbearance, the dying mate does not.
  it("问的是队友:可用、可用了多久、是不是按过又好了,都按队友问", () => {
    use("A");
    const combat = round(
      {
        spec: CombatUnitSpec.Paladin_Holy,
        class: CombatUnitClass.Paladin,
        info: { teamId: "0", talents: [{ id1: 81616, id2: 102604, count: 1 }] },
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "25771", START + 30_000, HERO, HERO, "DEBUFF"),
        ],
      },
      { mate: { deathRecords: [{ timestamp: START + 40_000 }] as never } },
    );
    const [hero, mate] = [combat.units[HERO]!, combat.units[MATE]!];
    const bop = entryOf(combat, "1022");
    expect(inHand(bop, 40)).toBe(false);
    expect(inHand(bop, 40, { button: true })).toBe(true);
    const at = { target: MATE };
    expect(freeToPressMsBefore(8000, bop, 40)).toBe(0);
    expect(freeToPressMsBefore(8000, bop, 40, at)).toBe(8000);
    const pressed = { ...bop, casts: [{ timeSeconds: 32 }] };
    expect(lastPressBehindAvailability(pressed, 40)).toBeUndefined();
    const lets = () => false;
    const summary = { playerName: hero.name, ccInstances: [] };
    const shut = (ask?: StackAsk) =>
      wasSpellLockedOutThroughWindow(summary, 40, lets, 5, bop, [{ fromS: 30, toS: 38 }], ask);
    expect(shut()).toBe(true);
    expect(shut(at)).toBe(false);
    const [event] = buildDeathOutcomeSummary(
      combat as never,
      [hero, mate],
      [hero, mate].map((u) => ({ playerName: u.name, ccInstances: [] })) as never,
    ).events;
    const row = event!.missedExternals.find((e) => e.spellId === "1022")!;
    expect([row.offCooldownForLastS, row.offCooldownSinceS]).toEqual([undefined, undefined]);
  });
  const ask = (combat: AtomicArenaCombat, id: string, s: number) => {
    const unit = combat.units[HERO]!;
    return stackProvider().cooldown(
      stackRoundOfUnit(unit)!,
      HERO,
      id,
      START + s * 1000,
      HERO,
    )!;
  };
  // e36fa9f8 r0 5:01: 78 s after Blessing of Spellwarding the stack had
  // Protection "elapsed, ready"; the two are one 300 s charge
  it("共用冷却的另一个按钮按过:满一个冷却之前不算好了", () => {
    use("A");
    const paladin = {
      spec: CombatUnitSpec.Paladin_Holy,
      class: CombatUnitClass.Paladin,
      info: { teamId: "0", talents: [{ id1: 81616, id2: 102604, count: 1 }] },
      spellCastEvents: [cast("204018", 223)],
    };
    const combat = round(paladin, { endS: 700 });
    expect([222, 301, 522, 524].map((s) => ask(combat, "1022", s).state)).toEqual(["ready", "down", "down", "ready"]);
  });
  // Leap of Faith comes back sooner only under an evoker's Blessing of the Bronze
  it("会缩短冷却的增益整回合没出现过:照固定冷却算", () => {
    use("A");
    const priest = {
      spec: CombatUnitSpec.Priest_Holy,
      class: CombatUnitClass.Priest,
      info: { teamId: "0", talents: [{ id1: 82640, id2: 103777, count: 1 }] },
      spellCastEvents: [cast("73325", 10)],
    };
    const bronze = (src: string) =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, src, START + 50_000, MATE, HERO, "BUFF");
    const at = (auraId?: string) =>
      ask(round({ ...priest, auraEvents: auraId ? [bronze(auraId)] : [] }), "73325", 40);
    expect(at().state).toBe("down");
    // (a buff that has no say in this cooldown)
    expect(at("17")).toEqual(at());
    // the same round with the buff on the priest at some time
    expect(at("381753").code).not.toBe(at().code);
  });
  // 601bb64a r3: asked as 372048, pressed as 406971 at 15.6 s; the stack said
  // "never pressed, ready" for the 85 s after it
  it("按钮按出来是变体编号:按过就是花掉了", () => {
    use("A");
    const evoker = {
      spec: CombatUnitSpec.Evoker_Preservation,
      class: CombatUnitClass.Evoker,
      info: { teamId: "0", talents: [{ id1: 93298, id2: 115607, count: 1 }] },
      spellCastEvents: [cast("406971", 10)],
    };
    const combat = round(evoker);
    expect(ask(combat, "372048", 9).state).not.toBe("down");
    expect(ask(combat, "372048", 20)).toEqual(ask(combat, "406971", 20));
    expect(ask(combat, "406971", 20).code).not.toBe("unseen");
  });
  // aff88ef9 r0 2:05.6: Holy Fire 1.1 s after the last one, whose Empyreal
  // Blaze kept it off its 10 s cooldown
  it("旧台账不追踪的按钮,行动栈的「没好」不算证据:答未知", () => {
    use("A");
    const priest = {
      spec: CombatUnitSpec.Priest_Holy,
      class: CombatUnitClass.Priest,
      info: { teamId: "0", talents: [{ id1: 82640, id2: 103777, count: 1 }] },
      spellCastEvents: [cast("14914", 10), cast("14914", 11.1)],
    };
    const combat = round(priest);
    expect(ask(combat, "14914", 11.05)).toEqual({
      state: "unknown",
      code: "recharge-untracked",
    });
    // the ledger's own are untouched
    const own = { ...rogue, spellCastEvents: [cast(VIAL, 10)] };
    expect(ask(round(own), VIAL, 20).state).toBe("down");
  });
  // Shroud of Concealment: nothing tracks it, a [PRESS] line dates it (ruling 39)
  it("不追踪、但 [PRESS] 会印转好时刻的固定冷却:按下后就是没好", () => {
    use("A");
    const combat = round({ ...rogue, spellCastEvents: [cast("114018", 10)] });
    expect(ask(combat, "114018", 10.001).state).toBe("down");
    expect(ask(combat, "114018", 60).state).toBe("down");
  });
  // Outlaw: Killing Spree is dated by a [PRESS] line; so is Sprint, but its
  // price is known to be off; Blade Flurry is printed nowhere
  it("会变的冷却刚按下那一刻:[PRESS] 会印的说没好并带时刻,名单内和不印的照旧不知道", () => {
    use("A");
    const outlaw = (id: string) =>
      ask(
        round({
          ...rogue,
          spec: CombatUnitSpec.Rogue_Outlaw,
          spellCastEvents: [cast(id, 10)],
        }),
        id,
        10.001,
      );
    expect(outlaw("51690")).toEqual({
      state: "down",
      code: "priced-return",
      readyMs: expect.any(Number),
    });
    // (an interrupt and Death Grip are on [RES] beside the ledger's own)
    const knight = round({
      spec: CombatUnitSpec.DeathKnight_Unholy,
      class: CombatUnitClass.DeathKnight,
      info: { teamId: "0", talents: [{ id1: 76044, id2: 96172, count: 1 }] },
      spellCastEvents: [cast("49576", 10)],
    });
    expect(ask(knight, "49576", 12).state).toBe("down");
    for (const id of ["2983", "13877"])
      expect(outlaw(id)).toEqual({
        state: "unknown",
        code: "variable-just-pressed",
      });
  });
  describe("「会印」和渲染端同一个判据", () => {
    const said = (id: string) => {
      const monk = {
        spec: CombatUnitSpec.Monk_Mistweaver,
        class: CombatUnitClass.Monk,
        info: { teamId: "0", talents: [{ id1: 101089, id2: 124866, count: 1 }] },
        spellCastEvents: [cast(id, 19)],
      };
      return ask(round(monk), id, 20);
    };
    // 55b830df r2 2:19: a [CC] line states it, no line dates its return
    it("种族控制(蛮牛冲撞)没有 [PRESS] 行,答案照旧不知道", () => {
      use("A");
      expect(said("255654")).toEqual({
        state: "unknown",
        code: "recharge-untracked",
      });
    });
    it("名册回退的(织雾没点相关天赋的魂体双分:转移)有 [PRESS] 行,说没好", () => {
      use("A");
      expect(said("119996").state).toBe("down");
    });
  });
  it("反推出来的打断返还不给追责的读者,只给印实际时刻的行", () => {
    use("D", { unknown: "drop" });
    const FREEZE = "47528";
    const knight = (presses: number[]) =>
      round({
        spec: CombatUnitSpec.DeathKnight_Unholy,
        class: CombatUnitClass.DeathKnight,
        info: { teamId: "0", talents: [{ id1: 76083, id2: 96212, count: 1 }] },
        spellCastEvents: presses.map((s) => cast(FREEZE, s, HERO, FOE)),
      });
    const [once, twice] = [knight([10]), knight([10, 23])];
    for (const combat of [once, twice])
      expect(ask(combat, FREEZE, 10.001).state).toBe("unknown");
    const PRESS = START + 10_000;
    const says = (combat: AtomicArenaCombat) =>
      returnToSay(PRESS + 12_000, combat.units[HERO]!, FREEZE, PRESS);
    expect(says(twice)).toBe(PRESS + 12_000);
    expect(says(once)).toBeNull();
  });
  // 42 logs' [KICK] lines: a Solar Beam that landed has no cast row, and the
  // line read "back" at the kick's own second; Voidblade is reset right after
  it("「back m:ss」:行动栈没看见那次按键就不说;随后重置了用台账整回合的时刻", () => {
    use("D", { unknown: "drop" });
    const real = stackProvider();
    const unit = round({ ...rogue, spellCastEvents: [cast(VIAL, 10)] }).units[HERO]!;
    const PRESS = START + 10_000;
    const says = (a: StackAnswer, ledgerBackMs: number) => {
      registerStackProvider({ ...real, cooldown: () => a });
      try {
        return returnToSay(ledgerBackMs, unit, VIAL, PRESS);
      } finally {
        registerStackProvider(real);
      }
    };
    const ready = { state: "ready", code: "x" } as const;
    expect(says(ready, PRESS + 60_000)).toBeNull();
    expect(says(ready, PRESS)).toBe(PRESS);
    const priced = { state: "down", code: STATED_PRICE, readyMs: PRESS + 30_000 } as const;
    expect(says(priced, PRESS)).toBe(PRESS);
    expect(says({ state: "unknown", code: "x" }, PRESS + 60_000)).toBeNull();
  });
  // 687 logs, 2,402 pairs of presses: never sooner than this inside a round
  it("徽章不在旧台账里,但冷却对过日志:没好就是没好,治疗 90 秒、输出 120 秒", () => {
    use("A");
    const healer = { spec: CombatUnitSpec.Priest_Holy, class: CombatUnitClass.Priest };
    for (const [who, backS] of [[rogue, 120], [{ ...rogue, ...healer }, 90]] as const) {
      const combat = round({ ...who, spellCastEvents: [cast("336126", 10)] });
      const said = [12, 9 + backS, 11 + backS].map((s) => ask(combat, "336126", s));
      expect(said.map((a) => a.state)).toEqual(["down", "down", "ready"]);
    }
  });
  it("有机制的按钮由机制说了算,包括仍没好;机制不答就照旧", () => {
    use("A");
    const mechanisms = RECHARGE_MECHANISMS as Record<string, RechargeMechanism>;
    const asked: RechargeQuery[] = [];
    const answers = (verdict: ReturnType<RechargeMechanism>, id: string) => {
      const priest = {
        spec: CombatUnitSpec.Priest_Holy,
        class: CombatUnitClass.Priest,
        info: { teamId: "0", talents: [{ id1: 82640, id2: 103777, count: 1 }] },
        spellCastEvents: [cast("14914", 10), cast("14914", 13)],
      };
      const combat = round(id === VIAL ? { ...rogue, spellCastEvents: [cast(VIAL, 10)] } : priest);
      mechanisms[id] = (q) => {
        asked.push(q);
        return verdict;
      };
      try {
        return [9, 12].map((s) => ask(combat, id, s));
      } finally {
        delete mechanisms[id];
      }
    };
    const untracked = { state: "unknown", code: "recharge-untracked" };
    expect(answers(undefined, "14914")[1]).toEqual(untracked);
    for (const verdict of [
      { state: "ready", code: "given-back" },
      { state: "unknown", code: "may-be-given-back" },
      { state: "down", code: "not-given-back", readyMs: START + 20_000 },
    ] as const)
      expect(answers(verdict, "14914")[1]).toEqual(verdict);
    // a button the ledger tracks is asked about too
    expect(answers({ state: "ready", code: "given-back" }, VIAL)[1]!.state).toBe("ready");
    expect(answers(undefined, VIAL)[1]!.state).toBe("down");
    // only where the replay says down, and with the last press by then
    expect(new Set(asked.map((q) => q.ms))).toEqual(new Set([START + 11_999.5]));
    for (const q of asked) {
      expect(q.past?.logLine.timestamp).toBe(START + 10_000);
      expect(q.said.state).toBe("down");
    }
  });
  // aff88ef9: Storm Bolt back at 2:28.8 and pressed at 2:31.3
  it("转好之后才按的那段是「可用」", () => {
    use("A");
    const shaman = {
      spec: CombatUnitSpec.Shaman_Elemental,
      class: CombatUnitClass.Shaman,
      info: { teamId: "0", talents: [{ id1: 103615, id2: 127892, count: 1 }] },
      // Wind Shear, 12 s
      spellCastEvents: [cast("57994", 5), cast("57994", 19)],
    };
    const combat = round(shaman);
    const at = (s: number) => ask(combat, "57994", s).state;
    expect([at(10), at(18), at(20)]).toEqual(["down", "ready", "down"]);
  });
  // aff88ef9 r3 0:35: Silence's SUCCESS row is missing, its debuff is there
  it("台账靠光环知道的按键、日志没有按键行:不答「可用」", () => {
    use("A");
    const priest = {
      spec: CombatUnitSpec.Priest_Shadow,
      class: CombatUnitClass.Priest,
      info: { teamId: "0", talents: [{ id1: 82665, id2: 103808, count: 1 }] },
    };
    const combat = round(priest, {
      mate: {
        reaction: CombatUnitReaction.Hostile,
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "15487",
            START + 10_000,
            HERO,
            MATE,
            "DEBUFF",
          ),
        ],
      },
    });
    const pressed = unitCooldownEntry(combat.units[HERO]!, combat, "15487")!;
    expect(pressed.casts.map((c) => c.timeSeconds)).toEqual([10]);
    expect(ask(combat, "15487", 9).code).not.toBe("press-without-row");
    expect(ask(combat, "15487", 12)).toEqual({
      state: "unknown",
      code: "press-without-row",
    });
  });
  // 9af1eba3 r5 0:55: Forbearance sat on the paladin, not on the rogue dying
  // beside him; asked at himself, Spellwarding read as "not ready"
  it.each([
    ["圣骑士自己", HERO, ["1022"]],
    ["濒死的队友", MATE, []],
  ] as const)(
    "cd-hoarded 按濒死的队友问:自律在%s身上",
    (_who, held, named) => {
      use("A");
      const forbearance = {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "25771",
            START + 5000,
            FOE,
            held,
            "DEBUFF",
          ),
        ],
      };
      const combat = round(
        {
          spec: CombatUnitSpec.Paladin_Holy,
          class: CombatUnitClass.Paladin,
          info: { talents: [{ id1: 81616, id2: 102604, count: 1 }] },
          // any cast: the walk asks again after one
          spellCastEvents: [cast("20473", 6)],
          ...(held === HERO && forbearance),
        },
        { mate: held === MATE ? forbearance : {} },
      );
      const cd = entryOf(combat, "1022");
      const ready = cdHoardedEvents(
        [
          {
            crisisUnit: { id: MATE, name: MATE },
            own: false,
            points: [
              {
                tSec: 20,
                hpPct: 30,
                dmg2s: 0.3,
                attackers2s: 1,
                enemyBurst: false,
                inCC: false,
                dangerous: true,
              },
            ],
          },
        ] as never,
        [cd],
        combat.units[HERO]!,
      );
      expect(ready.map((e) => e.spellId ?? cd.spellId)).toEqual(named);
      // "in hand" is the button's own state: the lockout stops it at one unit
      for (const s of [4, 8, 20])
        expect(
          stackProvider().cooldown(
            stackRoundOfUnit(combat.units[HERO]!)!,
            HERO,
            "1022",
            START + s * 1000,
            undefined,
          )!.code,
        ).not.toBe("forbearance-active");
    },
  );
});

describe("要求按钮已经没有的规则", () => {
  // the stack cannot say; the ledger says "spent" (pressed 5 s ago)
  const forced = <T,>(answer: StackAnswer, read: () => T): T => {
    const real = stackProvider();
    registerStackProvider({
      ...real,
      cooldown: () => answer,
    });
    try {
      return read();
    } finally {
      registerStackProvider(real);
    }
  };
  const WALL = "498"; // Divine Protection
  const foeRound = () =>
    round({
      spec: CombatUnitSpec.Paladin_Holy,
      class: CombatUnitClass.Paladin,
      reaction: CombatUnitReaction.Hostile,
      info: { talents: [{ id1: 81616, id2: 102604, count: 1 }] },
      spellCastEvents: [cast(WALL, 5), cast("642", 5)],
    });
  it.each([
    ["unknown", true],
    ["down", false],
  ] as const)(
    "burst-into-mitigation / md-cyclone:对面的墙 %s → 仍可能在手 %s",
    (state, mayHold) => {
      use("A");
      const combat = foeRound();
      const foe = combat.units[HERO]!;
      const answer = { state, code: "x" };
      // the wall in the enemy's hand when the burst began
      expect(
        forced(answer, () =>
          unlessDown(PROVEN).ready(
            unitCooldownReadiness(foe, combat, WALL, 20, { before: true })!,
          ),
        ),
      ).toBe(mayHold);
      // "his immunity was down through the window, so hold nothing for it"
      expect(
        forced(answer, () =>
          PROVEN.down(unitCooldownThroughout(foe, combat, "642", 20, 30)!),
        ),
      ).toBe(!mayHold);
    },
  );
});

describe("净化「在转」", () => {
  // 601bb64a r3 0:22: Purify just spent, and a Howl of Terror lands. With the
  // one cleanse unknown the line may not blame the dispel for it; Mass Dispel
  // is no answer either way (user ruling 37)
  it.each(["accuse", "drop"] as const)(
    "backlash-dispel(%s):净化未知,「控制来时净化都在转」没有实据;群体驱散不在其列",
    (unknown) => {
      use("A", { unknown });
      const at = (s: number) => START + s * 1000;
      const aura = (
        event: LogEvent.SPELL_AURA_APPLIED | LogEvent.SPELL_AURA_REMOVED,
        id: string,
        s: number,
      ) => makeAuraEvent(event, id, at(s), FOE, MATE, "DEBUFF");
      const combat = round(
        {
          spec: CombatUnitSpec.Priest_Holy,
          class: CombatUnitClass.Priest,
          info: { teamId: "0", talents: [{ id1: 109890, id2: 136157, count: 1 }] },
          spellCastEvents: [cast("527", 20, HERO, MATE)],
          actionOut: [
            makeDispelAction(
              at(20),
              HERO,
              MATE,
              "527",
              "34914",
              "Vampiric Touch",
              MATE,
              HERO,
            ),
          ],
        },
        {
          mate: {
            auraEvents: [
              aura(LogEvent.SPELL_AURA_APPLIED, "34914", 15),
              aura(LogEvent.SPELL_AURA_REMOVED, "34914", 20),
              aura(LogEvent.SPELL_AURA_APPLIED, "5484", 22),
              aura(LogEvent.SPELL_AURA_REMOVED, "5484", 25),
            ],
          },
        },
      );
      const real = stackProvider();
      registerStackProvider({
        ...real,
        cooldown: (r, u, id, ...rest) =>
          id === "527"
            ? { state: "unknown", code: "x" }
            : real.cooldown(r, u, id, ...rest),
      });
      try {
        const points = backlashDispelDecisionPoints(
          [combat.units[HERO], combat.units[MATE]],
          [combat.units[FOE]],
          combat as never,
        );
        expect(points).toHaveLength(1);
        // (an unproven button takes the facts off the card: accusedButtons.ts)
        expect(
          points[0]!.cdCcHit!.cleansesDown!.map((b) => [b.spellId, b.proven]),
        ).toEqual([["527", false]]);
      } finally {
        registerStackProvider(real);
      }
    },
  );
});

describe("宠物代按(裁决 ④)", () => {
  const press = (s: number) => [
    makeSpellCastEvent("53271", START + s * 1000, HERO, HERO, PET, "Pet"),
    makeSpellCastEvent("54216", START + s * 1000 + 2, HERO, HERO, PET, "Pet"),
  ];
  it.each([CombatUnitReaction.Friendly, CombatUnitReaction.Hostile])(
    "主人的召唤由宠物施放,算主人按过一次(阵营 %s;bdce91c4 3:46.535)",
    (reaction) => {
      use("A");
      const combat = round({
        spec: CombatUnitSpec.Hunter_BeastMastery,
        class: CombatUnitClass.Hunter,
        info: { talents: [{ id1: 102397, id2: 126461, count: 1 }] },
        reaction,
        petSpellCastEvents: press(16.535),
      });
      const hero = combat.units[HERO]!;
      for (const today of [true, false])
        expect(
          PROVEN.down(pressReadiness(today, hero, CALL, START + 17_000)),
        ).toBe(true);
      expect(stackCounts.readings.get("cooldown|ready→down")).toBe(1);
    },
  );
  it("宠物替按的那次也算放出去了:同一窗口里被拒的按键不再说成没放出来", () => {
    const hunter = makeUnit(HERO, { petSpellCastEvents: press(16.535) });
    const refused = [
      { tSeconds: 16.3, unitGuid: HERO, spellId: Number(CALL), spellName: "", reason: "" },
    ];
    expect(refusedNeverWentOut(hunter, refused, START, 15, 20)).toEqual([]);
  });
});

describe("对敌开场证明", () => {
  const kickAt = (combat: AtomicArenaCombat, s: number) =>
    PROVEN.ready(
      pressReadiness(true, combat.units[HERO]!, KICK, combat.startTime + s * 1000),
    );
  it("开关单独:关着未知,开着由 foe-opening 回答;拥有依据不全时仍未知", () => {
    use("A", { unknown: "drop", foeOpening: false });
    expect(kickAt(round(rogue), 3)).toBe(false);
    expect(stackCounts.unknown.get("cooldown|unseen")).toBe(1);
    use("A", { unknown: "drop", foeOpening: true });
    expect(kickAt(round(rogue), 3)).toBe(true);
    // …but not once the button went out
    const pressed = round({
      ...rogue,
      spellCastEvents: [cast(KICK, 2, HERO, FOE)],
    });
    expect(kickAt(pressed, 3)).toBe(false);
    // …nor after its interrupt row alone (the cast row was never logged)
    const traced = round({
      ...rogue,
      actionOut: [
        makeInterruptEvent(KICK, "Kick", "2061", "Flash Heal", START + 2000, HERO),
      ],
    });
    expect(kickAt(traced, 1.5)).toBe(true);
    expect(kickAt(traced, 3)).toBe(false);
    expect(kickAt(round({ ...rogue, info: { teamId: "0", talents: [] } }), 3)).toBe(false);
  });

  it("单排第二回合从自己的开场门算起,上一回合的按键不算数", () => {
    const all = [...lines(0, 58), ...lines(60, 118)].join("\n");
    const streams = witnessed(all, START + 60_000);
    const combat = round(
      { ...rogue, spellCastEvents: [cast(VIAL, 59)] },
      { startS: 60, endS: 118, streams },
    );
    use("A", { unknown: "drop" });
    const again = round(
      { ...rogue, spellCastEvents: [] },
      { startS: 60, endS: 118, streams },
    );
    expect(proven(entryOf(again), 3)).toBe(true);
    // evidence of the first round only: this round's gate was not witnessed
    const wrong = witnessed(lines(0, 58).join("\n"), START + 60_000);
    expect(wrong.roundLines).toBeUndefined();
    const blind = round(rogue, { startS: 60, endS: 118, streams: wrong });
    expect(proven(entryOf(blind), 3)).toBe(false);
    expect(combat.startTime).toBe(START + 60_000);
  });
});

describe("开场证据字段", () => {
  it("证据包与整份原始行给出同一份开场、同一只时钟", () => {
    const raw = lines();
    const base = {
      units: {},
      startTime: START,
      endTime: START + 60_000,
    } as unknown as AtomicArenaCombat;
    const whole = { ...base, rawLines: raw } as AtomicArenaCombat;
    const evidence = witnessed(raw.join("\r\n"), START).roundLines!;
    const cut = withRoundLines(base, evidence);
    expect(openingHistory(cut)).toEqual(openingHistory(whole));
    const [a, b] = [whole, cut].map((c) => historyClock(START, roundLinesOf(c)));
    for (let ms = START; ms <= START + 60_000; ms += 500)
      expect(b!(ms)).toBe(a!(ms));
    // the text kept is the lines' own; the filler rows keep only their instant
    for (const [i, text] of evidence.rows) expect(text).toBe(raw[i]);
    expect(evidence.stamps).toHaveLength(raw.length);
    expect(evidence.rows).toHaveLength(4);
  });
  it("关栈时打断冷却的剩余毫秒原样返回,不经一加一减", () => {
    const combat = round({ spellCastEvents: [cast(KICK, 2, HERO, FOE)] });
    const hero = combat.units[HERO]!;
    // a quarter of a millisecond: the model's seconds × 1000 carry float
    // noise that a trip through the epoch clock would round away
    const left = [5, 6, 7, 8, 9].map((t) => {
      const at = START + t * 1000 + 0.25;
      const noise = interruptCooldownRemainingMs(hero, KICK, at, { combat });
      return noise - (at + noise - at);
    });
    expect(left.some((off) => off !== 0)).toBe(true);
  });
  it("没人要就不收集:与加这份证据之前同样的字段,被拒行不带行号", () => {
    const failed = `${stamp(2, 500)}  SPELL_CAST_FAILED,${HERO},"h",0x511,0x0,0000000000000000,nil,0x80000000,0x80000000,20473,"x",0x2,"x"`;
    const text = [...lines(0, 2), failed].join("\n");
    const plain = parseRawStreams(text, START);
    expect(Object.keys(plain)).toEqual([
      "available",
      "manaSamples",
      "castFailed",
    ]);
    expect(Object.keys(plain.castFailed[0]!)).toEqual([
      "tSeconds",
      "rawLineNumber",
      "unitGuid",
      "spellId",
      "spellName",
      "reason",
    ]);
    expect(witnessed(text, START).castFailed[0]!.lineIndex).toBeGreaterThan(0);
  });
  it("文件里没有这一回合的开场:字段缺席,不造一个", () => {
    expect(witnessed(lines().slice(1).join("\n"), START).roundLines).toBeUndefined();
    expect(witnessed(null, START).roundLines).toBeUndefined();
  });
});

describe("未知只能撤卡,不能拿走免责证据(复核 P1-1、P1-6、P1-7)", () => {
  /** the stack's answer per button; the ledger where it has none */
  const answering = <T,>(
    by: Record<string, StackAnswer["state"]>,
    read: () => T,
  ): T => {
    const real = stackProvider();
    const said = (id: string): StackAnswer | undefined =>
      by[id] && { state: by[id]!, code: "x" };
    registerStackProvider({
      ...real,
      cooldown: (_r, _u, id) => said(id),
    });
    try {
      return read();
    } finally {
      registerStackProvider(real);
    }
  };
  const TURTLE = "186265";
  const EXHILARATION = "109304";
  const FORTITUDE = "48792"; // any second wall the ledger names ready
  // the hunter's own crisis at 20 s; `refused` went into the wall at 24.7 s,
  // 0.3 s before the window closes: too late to try again
  const hoarded = (
    refused: string,
    others: string[],
    by: Record<string, StackAnswer["state"]>,
  ): CandidateEvent[] => {
    const combat = round({
      spec: CombatUnitSpec.Hunter_BeastMastery,
      class: CombatUnitClass.Hunter,
      info: { talents: [{ id1: 102397, id2: 126461, count: 1 }] },
    });
    const hero = combat.units[HERO]!;
    const act = actWindowFor(hero, new Set([FOE]), START);
    return answering(by, () =>
      applyUnknownPolicy(
        cdHoardedEvents(
          [
            {
              crisisUnit: { id: HERO, name: HERO },
              own: true,
              points: [
                {
                  tSec: 20,
                  hpPct: 30,
                  dmg2s: 0.3,
                  attackers2s: 1,
                  enemyBurst: false,
                  inCC: false,
                  dangerous: true,
                },
              ],
            },
          ] as never,
          [TURTLE, ...others].map((id) => ({
            ...entryOf(combat, id),
            // another class's wall carries no tag in a hunter's ledger
            tag: "Defensive" as const,
          })),
          hero,
          undefined,
          {
            available: true,
            manaSamples: [],
            castFailed: [
              {
                tSeconds: 24.7,
                unitGuid: HERO,
                spellId: Number(refused),
                spellName: "x",
                reason: "Can't do that while stunned",
              },
            ],
          },
          [],
          act.couldRespond,
          undefined,
          act.stateIn,
        ),
      ),
    );
  };
  it.each([
    ["治疗", EXHILARATION],
    ["另一道墙", FORTITUDE],
  ])("被拒的那一下是%s、它好没好未知:撤卡不多出一条 cd-hoarded", (_what, id) => {
    const by = { [TURTLE]: "ready", [id]: "unknown" } as const;
    expect(hoarded(id, [id], {})).toEqual([]);
    use("A");
    expect(hoarded(id, [id], by)).toEqual([]);
    use("A", { unknown: "drop" });
    expect(hoarded(id, [id], by)).toEqual([]);
    // with nothing refused the charge stands on the button that was up
    const [left, ...more] = hoarded("1", [id], by);
    expect(more).toEqual([]);
    expect(left!.accused!.map((b) => [b.spellId, b.proven])).toEqual([
      [TURTLE, true],
    ]);
  });

  it("敌人的墙好没好未知:被打的那个按不在手、别的目标按在手,造不出「有更软的目标」", () => {
    const combat = round({ spellCastEvents: [cast("48792", 5)] });
    const walls = (say: Say) =>
      answering(
        { "48792": "unknown" },
        () =>
          killOpportunityAt(combat.units[HERO]!, 40, combat, say).wallsInHand
            .length,
      );
    use("A");
    expect([walls(PROVEN), walls(unlessDown(PROVEN))]).toEqual([0, 1]);
    // the menu itself reads the ledger there: 40 s into a longer cooldown
    expect([walls(STANDING), walls(unlessDown(STANDING))]).toEqual([0, 0]);
  });

  describe("菜单最后一步", () => {
    const button = (name: string, isProven: boolean, over = {}) => ({
      holderId: HERO,
      spellId: `#${name}`,
      name,
      atS: 20,
      proven: isProven,
      ...over,
    });
    const crisis = (...accused: ReturnType<typeof button>[]): CandidateEvent => {
      const items = accused.map((b) => b.name);
      return {
        id: "cd-hoarded:h:m:20",
        type: "cd-hoarded",
        t: 20,
        unitNames: ["h", "m"],
        spell: items[0],
        spellId: accused[0]!.spellId,
        facts: { t: "20", readyCds: items.join("; "), attempted: "x" },
        factParts: { readyCds: { kind: "names", params: { items } } } as never,
        accused,
      };
    };
    const [A, B, C] = [button("A", false), button("B", true), button("C", false)];
    const under = (unknown: "accuse" | "demote" | "drop", c: CandidateEvent) => {
      restore();
      restore = setActionStack("A", { unknown });
      return applyUnknownPolicy([c]);
    };
    it("都证实了、或一个按钮都没点:三种处理一样", () => {
      for (const c of [crisis(B), { ...crisis(B), accused: [] }, { ...crisis(B), accused: undefined }])
        for (const policy of ["accuse", "demote", "drop"] as const)
          expect(under(policy, c)).toEqual([c]);
    });
    it("照旧:一字不动;降级:只点名;撤:少掉的正是未知的", () => {
      const c = crisis(A, B, C);
      expect(under("accuse", c)).toEqual([c]);
      expect(under("demote", c)).toEqual([
        { ...c, readiness: "unverified", unverified: { buttons: ["A", "C"] } },
      ]);
      expect(under("drop", c)).toEqual([crisis(B)]);
    });
    it("最后一个按钮没了,或前提没人证实:整张卡没了", () => {
      expect(under("drop", crisis(A, C))).toEqual([]);
      const wall = button("Wall", false, { holderId: FOE, premise: true });
      expect(under("drop", { ...crisis(B), accused: [B, wall] })).toEqual([]);
      const spent = { ...wall, proven: true };
      expect(under("drop", { ...crisis(A, B), accused: [A, B, spent] })).toEqual([
        { ...crisis(B), accused: [B, spent] },
      ]);
    });
  });
});

describe("整回合读一遍,按那一刻答(复核 P1-2 … P1-5)", () => {
  const ms = (s: number) => Math.round(START + s * 1000);
  const state = (combat: AtomicArenaCombat, id: string, s: number, cut?: StackCut) =>
    stackProvider().cooldown(
      stackRoundOfUnit(combat.units[HERO]!)!,
      HERO,
      id,
      ms(s),
      HERO,
      cut,
    )!.state;

  // P1-2: Hammer of Justice at 3 s, six seconds long
  it("控制区间:以后才写的移除行不改 12 s 的答案", () => {
    use("B");
    const at12 = (removed: boolean) => {
      const combat = round({
        ...rogue,
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", ms(3), FOE, HERO, "DEBUFF"),
          ...(removed
            ? [makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", ms(14), FOE, HERO, "DEBUFF")]
            : []),
        ],
      });
      const holds = stackHolds(
        stackRoundOfUnit(combat.units[HERO]!)!,
        HERO,
        VIAL,
        true,
      )!;
      const said = (s: number) => holds.filter((h) => h.fromMs <= ms(s)).at(-1)!.state;
      return [said(5), said(12)];
    };
    expect(at12(false)).toEqual(["down", "ready"]);
    expect(at12(true)).toEqual(["down", "ready"]);
  });

  // P1-3: the witnessed record stops at 6 s, so the proof ends at 12 s
  it("证据断档落在自己的边界上,后来的按键不把它往后推", () => {
    use("A");
    const read = (presses: number[]) => {
      const combat = round(
        { ...rogue, spellCastEvents: presses.map((s) => cast(VIAL, s)) },
        { streams: witnessed(lines(0, 6).join("\n"), START) },
      );
      return [11.9, 12, 20].map((s) => state(combat, VIAL, s));
    };
    // (12 s is asked before its own rows: the proof still holds)
    expect(read([])).toEqual(["ready", "ready", "unknown"]);
    expect(read([30])).toEqual(["ready", "ready", "unknown"]);
  });

  const hunter = {
    spec: CombatUnitSpec.Hunter_BeastMastery,
    class: CombatUnitClass.Hunter,
    info: { talents: [{ id1: 102397, id2: 126461, count: 1 }] },
  };
  const petRow = (id: string, s: number, line: number) => {
    const row = makeSpellCastEvent(id, ms(s), HERO, HERO, PET, "Pet");
    row.logLine.lineIndex = line;
    return row;
  };
  // P1-4
  it("宠物按键:主人晚 0.1 秒才写的同一次成功还是一次;两行之间不答「能按」", () => {
    use("A");
    const read = (ownerS: number[]) => {
      const combat = round({
        ...hunter,
        spellCastEvents: ownerS.map((s) => cast(CALL, s)),
        petSpellCastEvents: [petRow("53271", 16.535, 100)],
      });
      return [16.6, 16.7, 20].map((s) => state(combat, CALL, s));
    };
    expect(read([])).toEqual(["down", "down", "down"]);
    expect(read([16.65])).toEqual(["unknown", "down", "down"]);
    // the owner's row first: still one press
    expect(read([16.5])).toEqual(["down", "down", "down"]);
  });
  // Blood Fury: a racial, which no loadout names
  it("本回合后来按过:一直有,开场就好;被拒的按键不算用过", () => {
    use("A", { foeOpening: true });
    const FURY = "20572";
    const read = (rows: ReturnType<typeof cast>[]) =>
      [5, 20, 31].map((s) => state(round({ ...rogue, spellCastEvents: rows }), FURY, s));
    const refused = cast(FURY, 8);
    refused.logLine.event = LogEvent.SPELL_CAST_FAILED;
    expect(read([])).toEqual(["unknown", "unknown", "unknown"]);
    expect(read([refused])).toEqual(["unknown", "unknown", "unknown"]);
    expect(read([cast(FURY, 30)]).slice(0, 2)).toEqual(["ready", "ready"]);
    expect(read([refused, cast(FURY, 30)]).slice(0, 2)).toEqual(["ready", "ready"]);
    expect(read([cast(FURY, 30)])[2]).not.toBe("ready");
  });
  it("宠物施法集合:以后才有的宠物施法不把早先的答案改成未知", () => {
    use("A", { foeOpening: true });
    const read = (petS: number[]) => {
      const combat = round({
        ...rogue,
        petSpellCastEvents: petS.map((s, i) => petRow(KICK, s, 100 + i)),
      });
      return state(combat, KICK, 5);
    };
    expect(read([])).toBe("ready");
    expect(read([30])).toBe("ready");
    expect(read([4])).toBe("unknown");
  });

  // P1-5: bdce91c4 lines 26780 (pet's 53271, 226.535) and 26781 (the owner's
  // own 272682 refused in the same millisecond)
  it("同一毫秒:按键前、按键后、被拒行按行序;没有行序时差别单列", () => {
    use("A");
    const combat = round(
      {
        ...hunter,
        petSpellCastEvents: [petRow("53271", 16.535, 100), petRow("54216", 16.536, 104)],
      },
    );
    const at = (cut?: StackCut) => state(combat, CALL, 16.535, cut);
    const before = state(combat, CALL, 16.534);
    expect(before).not.toBe("down");
    expect([at(), at("before"), at({ line: 99 })]).toEqual([before, before, before]);
    expect([at("after"), at({ line: 101 }), state(combat, CALL, 16.536)]).toEqual([
      "down",
      "down",
      "down",
    ]);
    expect(
      stackProvider().cooldown(
        stackRoundOfUnit(combat.units[HERO]!)!,
        HERO,
        CALL,
        ms(16.535),
        HERO,
        {},
      ),
    ).toEqual({ state: "unknown", code: "same-ms-order" });
    // a millisecond with no other row needs no line
    expect(state(combat, CALL, 17, {})).toBe("down");
  });
  it("被拒行带着回合内行号", () => {
    const raw = lines();
    raw.push(
      `${stamp(60, 5)}  SPELL_CAST_FAILED,${HERO},"H",0x511,0x0,0000000000000000,nil,0x80000000,0x80000000,${CALL},"x",0x1,"Not yet recovered"`,
    );
    const streams = witnessed(["", ...raw].join("\n"), START);
    expect(streams.castFailed[0]!.lineIndex).toBe(raw.length - 1);
  });
});

describe("绑定与缓存(复核 P2-1、P2-2)", () => {
  const full = () => witnessed(lines().join("\n"), START);
  const ready = (combat: AtomicArenaCombat) =>
    proven(entryOf(combat), 3);
  /** a whole-round reading kept per round object, as the enemy timelines are */
  const listed = (combat: AtomicArenaCombat) =>
    combatMemo(combat, "t", 1, () => [ready(combat)])[0];

  it("同一个回合对象换证据、撤证据:答案跟着当前这一份走", () => {
    const combat = round(rogue);
    use("A", { unknown: "drop" });
    const at = (streams: RawStreams | undefined) => {
      prepareAnalysedRound(combat as never, streams);
      return [ready(combat), listed(combat)];
    };
    const streams = full();
    expect(at(streams)).toEqual([true, true]);
    expect(at(undefined)).toEqual([false, false]);
    expect(at(streams)).toEqual([true, true]);
  });

  it("同一个条目切换对敌开场证明:答案跟着变", () => {
    const combat = round(rogue);
    use("A", { unknown: "drop", foeOpening: false });
    prepareAnalysedRound(combat as never, full());
    const kick = entryOf(combat, KICK);
    expect(proven(kick, 3)).toBe(false);
    use("A", { unknown: "drop", foeOpening: true });
    expect(proven(kick, 3)).toBe(true);
  });

  it("读者自己带来的、没有证据的回合,不顶掉单位身上已有的证据", () => {
    const combat = round(rogue);
    use("A", { unknown: "drop" });
    prepareAnalysedRound(combat as never, full());
    const other = { ...combat } as AtomicArenaCombat;
    ready(other);
    expect(ready(combat)).toBe(true);
  });

  it.each([
    ["整个回合冻结", (c: AtomicArenaCombat) => void Object.freeze(c)],
    [
      "只有一个单位冻结",
      (c: AtomicArenaCombat) => void Object.freeze(c.units[FOE]),
    ],
  ])("%s:照常回答,不抛错、不留半套绑定", (_what, freeze) => {
    const combat = round(rogue);
    freeze(combat);
    use("A", { unknown: "drop" });
    expect(() => prepareAnalysedRound(combat as never, full())).not.toThrow();
    expect(ready(combat)).toBe(true);
    for (const id of [HERO, MATE, FOE])
      expect(stackRoundOfUnit(combat.units[id]!)?.streams).toBeDefined();
    expect(stackCounts.errors.size).toBe(0);
  });

  it("单位没有准备过的回合:记成报错,答不知道,不拿旧台账的话充数", () => {
    use("A", { unknown: "drop" });
    const r = pressReadiness(true, makeUnit("p9", rogue), KICK, START + 3_000);
    expect([r.said, r.code]).toEqual(["unknown", "no-round"]);
    expect(untold(r)).toBe(true);
    const heard: string[] = [];
    onStackError((what) => heard.push(what));
    try {
      stackCounts.errors.clear();
      for (const s of [3, 4])
        pressReadiness(true, makeUnit("p9", rogue), KICK, START + s * 1000);
      // told once, counted each time
      expect(heard).toEqual(["bind: no round|cooldown"]);
      expect([...stackCounts.errors.values()]).toEqual([2]);
    } finally {
      onStackError(() => {});
      stackCounts.errors.clear();
      pressReadiness(true, makeUnit("p9", rogue), KICK, START + 3_000);
    }
    expect([...stackCounts.errors]).toEqual([["bind: no round|cooldown", 1]]);
  });
  it.each([[[]], [[5]], [[5, 10]]])("…被控时段也一样:哪一刻都不知道,不管它有几行(%j)", (at: number[]) => {
    use("B", { unknown: "drop" });
    const hero = makeUnit("p9", {
      ...rogue,
      spellCastEvents: at.map((s) => cast(VIAL, s, "p9")),
    });
    const shutAt = (say: Say, s: number) =>
      cannotCastIntervalsForSpells(hero, new Set([FOE]), [VIAL], [], undefined, say).some(
        (iv) => iv.from <= START + s * 1000 && START + s * 1000 < iv.to,
      );
    for (const s of [0, 3, 7, 20])
      expect([shutAt(PROVEN, s), shutAt(unlessDown(PROVEN), s)]).toEqual([true, false]);
    expect([...stackCounts.errors.keys()]).toEqual(["bind: no round|control"]);
  });
});

describe("被控时段", () => {
  it("学派锁里,官方表没有记录的技能答未知,不答能按;有记录的照记录", () => {
    use("B");
    const combat = round({
      ...rogue,
      actionIn: [
        {
          ...makeInterruptEvent("1766", "Kick", "8092", "Mind Blast", START + 10_000, FOE),
          destUnitId: HERO,
        } as never,
      ],
    });
    const at = (spellId: string, s: number) =>
      stackProvider().control(
        stackRoundOf(combat),
        HERO,
        spellId,
        true,
        START + s * 1000,
        "after",
      );
    // Voidform (Shadow, no SpellCategories row), Mind Blast, Barkskin
    expect(at("194249", 11)).toMatchObject({
      state: "unknown",
      code: "lock-prevention-unknown",
      by: { spellId: "1766", lockout: true },
    });
    expect(at("8092", 11)).toMatchObject({ state: "down", code: "school-lock" });
    expect(at("22812", 11)?.state).toBe("ready");
    expect(at("194249", 20)?.state).toBe("ready");
  });
  it("踢断的法术查不到学派:锁着哪一系不知道,答未知,台账的锁不被拿掉", () => {
    use("B");
    const kicked = (extra: string) =>
      round({
        ...rogue,
        actionIn: [
          {
            ...makeInterruptEvent("1766", "Kick", extra, "?", START + 10_000, FOE),
            destUnitId: HERO,
          } as never,
        ],
      });
    const at = (combat: AtomicArenaCombat, s: number, spellId = "8092") => {
      const a = stackProvider().control(stackRoundOf(combat), HERO, spellId, true, START + s * 1000)!;
      return `${a.state}/${a.code}`;
    };
    const blind = kicked("99999999");
    expect([9, 11, 20].map((s) => at(blind, s))).toEqual([
      "ready/no-control",
      "unknown/school-unknown",
      "ready/no-control",
    ]);
    // Barkskin: no lock stops it
    expect(at(blind, 11, "22812")).toBe("ready/no-control");
    const blocked = (combat: AtomicArenaCombat) =>
      cannotCastIntervalsForSpells(combat.units[HERO]!, new Set([FOE]), ["8092"], []).map(
        (iv) => [iv.from - START, iv.to - START],
      );
    const on = blocked(blind);
    use("off");
    expect(on).toEqual(blocked(kicked("99999999")));
  });
  it("控制查不到时长:移除行写出来以前答未知,不是一毫秒就好了", () => {
    use("B");
    const MAIM = "203123";
    const row = (event: LogEvent, ms: number) =>
      makeAuraEvent(event, MAIM, START + ms, FOE, HERO, "DEBUFF");
    const combat = round({
      ...rogue,
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 10_000),
        row(LogEvent.SPELL_AURA_REMOVED, 14_000),
      ],
    });
    expect(
      [9999, 10_000, 10_001, 13_999, 14_000].map(
        (ms) => stackProvider().control(stackRoundOf(combat), HERO, VIAL, true, START + ms)!.state,
      ),
    ).toEqual(["ready", "unknown", "unknown", "unknown", "ready"]);
    expect(
      cannotCastIntervalsForSpells(combat.units[HERO]!, new Set([FOE]), [VIAL], []).map((iv) => [
        iv.from - START,
        iv.to - START,
      ]),
    ).toEqual([[10_000, 14_000]]);
  });
  it("移除行比标称时长晚 14 毫秒:到移除行为止都在控制里;没有移除行才是未知", () => {
    use("B");
    const at = (removedMs: number | undefined) => {
      const combat = round({
        ...rogue,
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", START + 3000, FOE, HERO, "DEBUFF"),
          ...(removedMs === undefined
            ? []
            : [makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", START + removedMs, FOE, HERO, "DEBUFF")]),
        ],
      });
      const hero = combat.units[HERO]!;
      return {
        said: [7999, 8001, 8013, 8014, 8101].map(
          (ms) =>
            stackProvider().control(stackRoundOf(combat), HERO, VIAL, true, START + ms)!
              .state,
        ),
        ends: cannotCastIntervalsForSpells(hero, new Set([FOE]), [VIAL], []).map(
          (iv) => iv.to - START,
        ),
      };
    };
    expect(at(8014)).toEqual({
      said: ["down", "down", "down", "ready", "ready"],
      ends: [8014],
    });
    // with none the length stands, and past it nobody knows
    expect(at(undefined).said).toEqual([
      "down",
      "unknown",
      "unknown",
      "unknown",
      "ready",
    ]);
    // a removal before the full length ends it there, as before
    expect(at(7000)).toMatchObject({ ends: [7000] });
  });
  it("旧档的行没有行号:晚到的移除行照样算数", () => {
    use("B");
    const row = (event: LogEvent, ms: number) => {
      const r = makeAuraEvent(event, "853", START + ms, FOE, HERO, "DEBUFF");
      r.logLine.lineIndex = undefined;
      return r;
    };
    const combat = round({
      ...rogue,
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 3000),
        row(LogEvent.SPELL_AURA_REMOVED, 8014),
      ],
    });
    expect(
      [7999, 8001, 8013, 8015].map(
        (ms) =>
          stackProvider().control(stackRoundOf(combat), HERO, VIAL, true, START + ms)!
            .state,
      ),
    ).toEqual(["down", "down", "down", "ready"]);
    expect(
      cannotCastIntervalsForSpells(combat.units[HERO]!, new Set([FOE]), [VIAL], []).map(
        (iv) => iv.to - START,
      ),
    ).toEqual([8014]);
  });
  it.each([8000, 8014, 8099, 8100, 8101, 8103, 10_000])(
    "点答案和一段的边界是同一处:标称 8000、满 100 毫秒,移除行在 %i",
    (removedMs) => {
      use("B");
      const combat = round({
        ...rogue,
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", START + 3000, FOE, HERO, "DEBUFF"),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", START + removedMs, FOE, HERO, "DEBUFF"),
        ],
      });
      const held = stackRoundOf(combat);
      const holds = stackHolds(held, HERO, VIAL, true)!;
      const spanAt = (ms: number) =>
        [...holds].reverse().find((h) => h.fromMs <= START + ms)!.state;
      const asked = [7999, 8000, 8001, 8013, 8014, 8015, 8098, 8099, 8100, 8101, 8102, 8103, 8104];
      expect(asked.map((ms) => [ms, spanAt(ms)])).toEqual(
        asked.map((ms) => [
          ms,
          stackProvider().control(held, HERO, VIAL, true, START + ms)!.state,
        ]),
      );
    },
  );
  it("无关的、早已结束的控制多插一条边:一段到哪里、下一个空档多长都不变", () => {
    use("B");
    const debuff = (event: LogEvent, id: string, ms: number) =>
      makeAuraEvent(event, id, START + ms, FOE, HERO, "DEBUFF");
    // Hammer of Justice is over by 8100 at the latest; its row is at 8103.
    // Sleep Walk's unused full length ends at 8101.
    const read = (irrelevant: boolean) =>
      cannotCastIntervalsForSpells(
        round({
          ...rogue,
          auraEvents: [
            ...(irrelevant
              ? [
                  debuff(LogEvent.SPELL_AURA_APPLIED, "360806", 2101),
                  debuff(LogEvent.SPELL_AURA_REMOVED, "360806", 2200),
                ]
              : []),
            debuff(LogEvent.SPELL_AURA_APPLIED, "853", 3000),
            debuff(LogEvent.SPELL_AURA_REMOVED, "853", 8103),
          ],
        }).units[HERO]!,
        new Set([FOE]),
        [VIAL],
        [],
      )
        .filter((iv) => iv.spellId === "853")
        .map((iv) => ({ ...iv, from: iv.from - START, to: iv.to - START }));
    expect(read(false)).toMatchObject([{ from: 3000, to: 8100 }]);
    expect(read(true)).toEqual(read(false));
  });
  it("新栈截短的一段不说自己止于移除行;止于移除行的照说", () => {
    use("B");
    const end = (removedMs: number) => {
      const [iv] = cannotCastIntervalsForSpells(
        round({
          ...rogue,
          auraEvents: [
            makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", START + 3000, FOE, HERO, "DEBUFF"),
            makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", START + removedMs, FOE, HERO, "DEBUFF"),
          ],
        }).units[HERO]!,
        new Set([FOE]),
        [VIAL],
        [],
      );
      return [iv!.to - START, iv!.endLogged, iv!.workedOutEnd];
    };
    expect(end(8103)).toEqual([8100, undefined, true]);
    expect(end(8014)).toEqual([8014, true, undefined]);
    expect(end(6000)).toEqual([6000, true, undefined]);
  });
  describe("一段止于谁的哪一行:只认同一次施加自己的", () => {
    const OTHER = "Player-1-00000009";
    const hammer = (event: LogEvent, ms: number, by = FOE) =>
      makeAuraEvent(event, "853", START + ms, by, HERO, "DEBUFF");
    const { SPELL_AURA_APPLIED: ON, SPELL_AURA_REMOVED: OFF } = LogEvent;
    const read = (
      auraEvents: ReturnType<typeof hammer>[],
      actionIn: unknown[] = [],
      asked = [VIAL],
    ) =>
      cannotCastIntervalsForSpells(
        round({ ...rogue, auraEvents, actionIn: actionIn as never }).units[HERO]!,
        new Set([FOE, OTHER]),
        asked,
        [],
      ).map((iv) => [
        iv.from - START,
        iv.to - START,
        iv.endLogged ? "logged" : iv.workedOutEnd ? "worked out" : "assumed",
      ]);
    it.each([8100, 8099])("两个圣骑:乙的移除在 %i,不借给甲", (theirs) => {
      use("B");
      expect(
        read([hammer(ON, 3000), hammer(ON, 7000, OTHER), hammer(OFF, theirs, OTHER), hammer(OFF, 8200)]),
      ).toEqual([
        [3000, 8100, "worked out"],
        [7000, theirs, "logged"],
      ]);
    });
    it("驱散写明解掉的是哪个光环:那就是有记录的解除", () => {
      use("B");
      expect(
        read(
          [hammer(ON, 3000)],
          [makeDispelAction(START + 7600, MATE, HERO, "4987", "853", "Hammer of Justice")],
        ),
      ).toEqual([[3000, 7600, "logged"]]);
    });
    // the ledger reads no dispel: it runs on to the full length at 8000
    it.each([7600, 7997, 7999, 8000])("驱散在 %i:照那一行的时刻,不说成假定的标称时长", (ms) => {
      use("B");
      const dispel = [makeDispelAction(START + ms, MATE, HERO, "4987", "853", "Hammer of Justice")];
      expect(read([hammer(ON, 3000)], dispel)).toEqual([[3000, ms, "logged"]]);
      use("off");
      expect(read([hammer(ON, 3000)], dispel)).toEqual([[3000, 8000, "assumed"]]);
    });
    it("同一毫秒两个圣骑:各认各的那一次", () => {
      use("B");
      expect(
        read(
          [hammer(ON, 3000), hammer(ON, 3000, OTHER), hammer(OFF, 6800, OTHER)],
          [makeDispelAction(START + 7600, MATE, HERO, "4987", "853", "Hammer of Justice")],
        ),
      ).toEqual([
        [3000, 6800, "logged"],
        [3000, 7600, "logged"],
      ]);
    });
    it("只有刷新行的两次:早先一次没有结尾,不连累后一次", () => {
      use("B");
      const REFRESH = LogEvent.SPELL_AURA_REFRESH;
      const late = [hammer(REFRESH, 14_000, OTHER), hammer(OFF, 17_200, OTHER)];
      expect(read(late)).toEqual([[14_000, 17_200, "logged"]]);
      expect(read([hammer(REFRESH, 3000), ...late]).at(-1)).toEqual([14_000, 17_200, "logged"]);
    });
    describe("另一个控制还压着的时候驱散:中间没有空档,驱散那一段照说止于哪一行", () => {
      const debuff = (event: LogEvent, id: string, ms: number) =>
        makeAuraEvent(event, id, START + ms, OTHER, HERO, "DEBUFF");
      const cleansed = (ms: number) => [
        makeDispelAction(START + ms, MATE, HERO, "4987", "853", "Hammer of Justice"),
      ];
      const { SPELL_AURA_REFRESH: AGAIN } = LogEvent;
      // Rake's stun is known by a refresh row only: the ledger has nothing for it
      const rake = [debuff(AGAIN, "163505", 7500), debuff(OFF, "163505", 9000)];
      it.each([7600, 7997, 7998, 7999, 8000])("斜掠只有刷新行,驱散在 %i", (ms) => {
        use("B");
        const said = read([hammer(ON, 3000), ...rake], cleansed(ms), ["1766"]);
        expect(said).toEqual([
          [3000, ms, "logged"],
          [expect.any(Number), 9000, "logged"],
        ]);
        expect(said[1]![0]).toBeLessThanOrEqual(ms);
      });
      it("肾击 7000–9000,驱散在 7600", () => {
        use("B");
        const kidney = [debuff(ON, "408", 7000), debuff(OFF, "408", 9000)];
        expect(read([hammer(ON, 3000), ...kidney], cleansed(7600), ["1766"])).toEqual([
          [3000, 7600, "logged"],
          [7000, 9000, "logged"],
        ]);
      });
    });
    it.each([8101, 8102, 8103])("制裁的移除行在 %i:满 100 毫秒就好了,段也止于 8100", (off) => {
      use("B");
      expect(read([hammer(ON, 3000), hammer(OFF, off)], [], ["1766"])).toEqual([
        [3000, 8100, "worked out"],
      ]);
    });
    it("关着栈:几个技能一起问,截出来的段照旧带着原来的标记", () => {
      const silence = (event: LogEvent, ms: number) =>
        makeAuraEvent(event, "1330", START + ms, FOE, HERO, "DEBUFF");
      const said = read(
        [silence(ON, 2000), hammer(ON, 3000), hammer(OFF, 4000), silence(OFF, 5000)],
        [],
        ["85673", "85256"],
      );
      expect(said).toEqual([
        [3000, 4000, "logged"],
        [3000, 4000, "logged"],
      ]);
    });
  });
  it("打断说明把推出来的解控照推出来的写,不写成量到的", () => {
    use("B");
    const said = (removedMs: number) => {
      const combat = round({
        ...rogue,
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", START + 3000, FOE, HERO, "DEBUFF"),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", START + removedMs, FOE, HERO, "DEBUFF"),
        ],
      });
      return channelInterruptFacts(
        combat,
        combat.units[HERO]!,
        combat.units[FOE]!,
        START + 7500,
        START + 9000,
        START + 9000,
      ).ownerBlocked;
    };
    expect(said(8103)).toMatchObject([{ toS: 8.1, workedOutEnd: true }]);
    expect(said(8103)[0]).not.toHaveProperty("assumedEnd");
    expect(said(8014)).toEqual([{ fromS: 7.5, toS: 8.014, spell: "Hammer of Justice" }]);
  });
  it("新栈在一段控制中间问了几处:读者拿到的还是一段", () => {
    use("B");
    const real = stackProvider();
    registerStackProvider({
      ...real,
      controlPlaces: () => [1000, 2000, 2001, 3000, 5000].map((ms) => START + ms),
      control: (_round, _unit, _spell, _self, ms) =>
        ms < START + 3000
          ? {
              state: "down",
              code: "control",
              by: { spellId: "118", lockout: false },
            }
          : { state: "ready", code: "x" },
    });
    try {
      const hero = round(rogue).units[HERO]!;
      expect(
        cannotCastIntervalsForSpells(hero, new Set([FOE]), [VIAL], []).map((iv) => [
          iv.spellId,
          iv.from - START,
          iv.to - START,
        ]),
      ).toEqual([["118", 1000, 3000]]);
    } finally {
      registerStackProvider(real);
    }
  });
});
describe("公共冷却与距离(C / D 臂)", () => {
  it("只在各自的臂里问;读者的单位没有回合:记成报错,答不知道", () => {
    use("B");
    const hero = round(rogue).units[HERO]!;
    expect(gcdReading(true, hero, VIAL, 3)).toEqual(ledgerSays(true));
    expect(reachReading(false, hero, VIAL, MATE, START + 3000)).toEqual(ledgerSays(false));
    expect([...stackCounts.readings.keys()].some((k) => /gcd|reach/.test(k))).toBe(false);
    use("D");
    expect(gcdReading(false, { id: HERO }, VIAL, 3)).toMatchObject({
      said: "unknown",
      code: "no-round",
      today: false,
    });
    expect([...stackCounts.errors]).toEqual([["bind: no round|gcd", 1]]);
  });
  it("单排里问到队友倒下的那一毫秒:照答距离,不因回合到此为止而抛错", () => {
    use("D");
    const died = START + 30000;
    const { units } = round(rogue, {
      bracket: "Rated Solo Shuffle",
      mate: { deathRecords: [{ timestamp: died }] },
    });
    const at = (ms: number) => reachReading(true, units[HERO]!, VIAL, MATE, ms);
    expect(at(died).code).toBe(at(died - 1).code);
    expect(at(died + 1500).code).toBe(at(died - 1).code);
    expect([...stackCounts.errors.keys()]).toEqual([]);
  });
  it("新栈说公共冷却已空、按钮自己刚花掉:被拒的连按不算「尝试过」", () => {
    use("C");
    const real = stackProvider();
    registerStackProvider({
      ...real,
      gcd: () => ({ state: "ready", code: "gcd-x" }),
    });
    try {
      const presser = round(rogue).units[HERO]!;
      const kept = (ready: boolean) =>
        filterIntentGuardEvidence(
          [
            {
              tSeconds: 3.08,
              unitGuid: HERO,
              spellId: Number(VIAL),
              spellName: "x",
              reason: "Not yet recovered",
            },
          ],
          [3],
          { presser, ownCastSuccessSeconds: [3], readyAt: () => ready },
        ).length;
      expect(kept(false)).toBe(0);
      expect(kept(true)).toBe(1);
    } finally {
      registerStackProvider(real);
    }
  });
  it.each(["accuse", "drop"] as const)("公共冷却未知(%s):被拒的连按算不算「尝试过」照旧台账", (unknown) => {
    use("C", { unknown });
    const real = stackProvider();
    registerStackProvider({
      ...real,
      gcd: () => ({ state: "unknown", code: "gcd-x" }),
    });
    try {
      const presser = round(rogue).units[HERO]!;
      const refused = [
        {
          tSeconds: 3.08,
          unitGuid: HERO,
          spellId: Number(VIAL),
          spellName: "x",
          reason: "Not yet recovered",
        },
      ];
      const kept = (ownCastSuccessSeconds: number[]) =>
        filterIntentGuardEvidence(refused, [], {
          presser,
          ownCastSuccessSeconds,
          readyAt: () => false,
        }).length;
      // a press just before it, and none
      expect([kept([3]), kept([])]).toEqual([0, 1]);
    } finally {
      registerStackProvider(real);
    }
  });
});
