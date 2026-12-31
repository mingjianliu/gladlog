/**
 * The cooldown ledger's readers on the action stack (rehearsal, ruling
 * 2026-12-30): what each switch does, who gets the ledger's answer when the
 * stack has none, and the questions asked the other way round.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import { markUnverified } from "../src/analysis/accusedButtons";
import { refusedNeverWentOut } from "../src/analysis/candidateFindings";
import { backlashDispelDecisionPoints } from "../src/analysis/candidates/backlashDispel";
import { cdHoardedEvents } from "../src/analysis/candidates/cooldownTiming";
import { filterIntentGuardEvidence } from "../src/analysis/candidates/shared";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import { prepareAnalysedRound } from "../src/utils/arenaLeave";
import { actWindowFor } from "../src/utils/cannotCastIntervals";
import { combatMemo } from "../src/utils/combatMemo";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  cdEverReady,
  unitCooldownAvailableAt,
  unitCooldownDownThrough,
  unitCooldownEntry,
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
  parseRawTimestamp,
  type RawStreams,
} from "../src/utils/rawStreams";
import { roundLinesOf, withRoundLines } from "../src/utils/roundLines";
import {
  ACTION_STACK_FLAGS,
  asAccusation,
  holdEntry,
  registerStackProvider,
  settle,
  settleGcdFree,
  settlePress,
  settleReach,
  type StackAnswer,
  type StackAsk,
  stackCounts,
  type StackCut,
  stackProvider,
  stackRoundOfUnit,
} from "../src/utils/stackReadiness";
import {
  makeAuraEvent,
  makeDispelAction,
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const HERO = "Player-1-00000001";
const MATE = "Player-1-00000002";
const FOE = "Player-1-00000003";
const PET = "Pet-0-1-1-1-165189-0000000001";
const VIAL = "185311";
const KICK = "1766";
const CALL = "272682";

const two = (n: number) => String(n).padStart(2, "0");
/** the log's own date prefix `s` seconds into the fixture's hour */
const stamp = (s: number, ms = 0) =>
  `11/30/2026 20:${two(10 + Math.floor(s / 60))}:${two(s % 60)}.${String(ms).padStart(3, "0")}-8`;
const START = parseRawTimestamp(stamp(0))!;

/** A round's lines: gate, roster, then one row every 2 s (no gap). */
function lines(fromS = 0, toS = 60): string[] {
  const out = [
    `${stamp(fromS)}  ARENA_MATCH_START,572,42,Rated Solo Shuffle,0`,
    ...[HERO, MATE, FOE].map((id) => `${stamp(fromS, 1)}  COMBATANT_INFO,${id},0`),
  ];
  for (let s = fromS + 2; s <= toS; s += 2)
    out.push(`${stamp(s)}  SPELL_ENERGIZE,${FOE},"F",0x548,0x0,${FOE}`);
  return out;
}

const rogue = {
  spec: CombatUnitSpec.Rogue_Assassination,
  class: CombatUnitClass.Rogue,
  info: { teamId: "0", talents: [{ id1: 90740, id2: 112630, count: 1 }] },
};
const cast = (id: string, s: number, src = HERO, dest = src) =>
  makeSpellCastEvent(id, START + s * 1000, dest, dest, src, src);

function round(
  hero: Parameters<typeof makeUnit>[1],
  opts: {
    streams?: RawStreams | undefined;
    mate?: Parameters<typeof makeUnit>[1];
    startS?: number;
    endS?: number;
  } = {},
) {
  const { startS = 0, endS = 60 } = opts;
  const units = {
    [HERO]: makeUnit(HERO, hero),
    [MATE]: makeUnit(MATE, { ...rogue, ...opts.mate }),
    [FOE]: makeUnit(FOE, { ...rogue, reaction: CombatUnitReaction.Hostile }),
  } as Record<string, ICombatUnit>;
  const logged = {
    units,
    startTime: START + startS * 1000,
    endTime: START + endS * 1000,
    startInfo: { zoneId: "572" },
  } as unknown as AtomicArenaCombat;
  const streams =
    "streams" in opts
      ? opts.streams
      : witnessed(lines(startS, endS).join("\n"), logged.startTime);
  const { combat } = prepareAnalysedRound(logged as never, streams);
  return combat as unknown as AtomicArenaCombat;
}
/** the raw streams as the rehearsal's entries read them */
const witnessed = (text: string | null, baseMs: number) =>
  parseRawStreams(text, baseMs, undefined, { roundLines: true });
const entryOf = (combat: AtomicArenaCombat, id = VIAL) =>
  unitCooldownEntry(combat.units[HERO]!, combat, id)!;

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
    expect(cdAvailableAt(entryOf(combat), 3)).toBe(true);
    expect(stackCounts.readings.size).toBe(0);
  });

  const unknown: StackAnswer = { state: "unknown", code: "x" };
  it.each(["accuse", "demote", "drop"] as const)(
    "事实行的未知沿用旧值,指控按 %s 处理",
    (policy) => {
      use("A", { unknown: policy });
      for (const ledger of [true, false]) {
        expect(settle("cooldown", ledger, unknown)).toBe(ledger);
        expect(asAccusation(() => settle("cooldown", ledger, unknown))).toBe(
          policy === "drop" ? false : ledger,
        );
      }
    },
  );

  it.each(["accuse", "demote", "drop"] as const)(
    "反向问法(%s):指控里的未知不折成「没好」",
    (policy) => {
      use("A", { unknown: policy });
      const ask = { reverse: true } as const;
      expect(asAccusation(() => settle("cooldown", false, unknown, ask))).toBe(true);
      // a known answer is the answer, whichever way it was asked
      expect(
        asAccusation(() =>
          settle("cooldown", true, { state: "down", code: "x" }, ask),
        ),
      ).toBe(false);
      expect(settle("cooldown", false, unknown, ask)).toBe(false);
    },
  );

  it("行动栈抛错:记数并沿用旧值,不把异常漏给候选层", () => {
    use("A");
    const real = stackProvider();
    registerStackProvider({
      ...real,
      cooldown: () => ({ state: "unknown", code: "stack-error" }),
    });
    try {
      const combat = round(rogue);
      expect(settlePress(true, combat.units[HERO]!, VIAL, START + 3000)).toBe(true);
      expect(stackCounts.unknown.get("cooldown|stack-error")).toBe(1);
    } finally {
      registerStackProvider(real);
    }
  });
});

describe("冷却(A 臂)", () => {
  it("开场见证齐全:没按过的自疗可用;没有原始行:未知,drop 时不算就绪", () => {
    use("A", { unknown: "drop" });
    const seen = entryOf(round(rogue));
    expect(asAccusation(() => cdAvailableAt(seen, 3))).toBe(true);
    const blind = entryOf(round(rogue, { streams: undefined }));
    expect(asAccusation(() => cdAvailableAt(blind, 3))).toBe(false);
    expect(asAccusation(() => cdEverReady(blind))).toBe(false);
    // a fact line keeps what it printed before
    expect(cdAvailableAt(blind, 3)).toBe(true);
    use("A");
    expect(
      asAccusation(() =>
        cdAvailableAt(entryOf(round(rogue, { streams: undefined })), 3),
      ),
    ).toBe(true);
  });

  it("同一显示秒里按掉的按钮已经花掉;回转边上留 0.5 s", () => {
    use("A");
    const combat = round({ ...rogue, spellCastEvents: [cast(VIAL, 10.4)] });
    const cd = entryOf(combat);
    expect(cdAvailableAt(cd, 9)).toBe(true);
    expect(cdAvailableAt(cd, 10)).toBe(false);
    const back = 10.4 + cd.cooldownSeconds;
    expect(back).toBeLessThan(60);
    expect(cdAvailableAt(cd, back - CD_INSTANT_SLACK_S - 0.1)).toBe(false);
    expect(cdAvailableAt(cd, back - CD_INSTANT_SLACK_S + 0.1)).toBe(true);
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
      settlePress(true, hero, "1022", START + 8000, { target });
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
    expect(cdAvailableAt(bop, 40)).toBe(false);
    expect(cdAvailableAt(bop, 40, { button: true })).toBe(true);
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
  // aff88ef9: Storm Bolt back at 2:28.8 and pressed at 2:31.3 read "down" up to
  // the press, because the walk stepped from the wait straight past it
  it("整回合区间:转好之后才按的那段是「可用」", () => {
    use("A");
    const shaman = {
      spec: CombatUnitSpec.Shaman_Elemental,
      class: CombatUnitClass.Shaman,
      info: { teamId: "0", talents: [{ id1: 103615, id2: 127892, count: 1 }] },
      // Wind Shear, 12 s
      spellCastEvents: [cast("57994", 5), cast("57994", 19)],
    };
    const combat = round(shaman);
    const unit = combat.units[HERO]!;
    const spans = stackProvider().spans(
      stackRoundOfUnit(unit)!,
      HERO,
      "57994",
    )!;
    const at = (s: number) =>
      spans.filter((x) => x.fromMs <= START + s * 1000).at(-1)!.state;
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
      const spans = stackProvider().spans(
        stackRoundOfUnit(combat.units[HERO]!)!,
        HERO,
        "1022",
      )!;
      expect(spans.map((x) => x.code)).not.toContain("forbearance-active");
    },
  );
});

describe("候选里两处反向问法", () => {
  // the stack cannot say; the ledger says "spent" (pressed 5 s ago)
  const forced = <T,>(answer: StackAnswer, read: () => T): T => {
    const real = stackProvider();
    registerStackProvider({
      ...real,
      cooldown: () => answer,
      // down at the window's start; the answer under test from 25 s on
      spans: () => [
        { fromMs: START, state: "down", code: "x" },
        { fromMs: START + 25_000, ...answer },
      ],
    });
    try {
      return asAccusation(read);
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
    (state, inHand) => {
      use("A", { unknown: "drop" });
      const combat = foeRound();
      const foe = combat.units[HERO]!;
      const answer = { state, code: "x" };
      // the wall in the enemy's hand when the burst began
      expect(
        forced(answer, () =>
          unitCooldownAvailableAt(foe, combat, WALL, 20, {
            before: true,
            reverse: true,
          }),
        ),
      ).toBe(inHand);
      // "his immunity was down through the window, so hold nothing for it"
      expect(
        forced(answer, () => unitCooldownDownThrough(foe, combat, "642", 20, 30)),
      ).toBe(!inHand);
    },
  );
});

describe("净化「在转」也是反向问法", () => {
  // 601bb64a r3 0:22: Purify just spent, Mass Dispel's state unknown; under
  // `drop` the line blamed the dispel for a Howl of Terror nobody could answer
  it.each(["accuse", "drop"] as const)(
    "backlash-dispel(%s):群体驱散未知,不写「控制来时净化都在转」",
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
          id === "32375"
            ? { state: "unknown", code: "x" }
            : real.cooldown(r, u, id, ...rest),
      });
      try {
        const points = asAccusation(() =>
          backlashDispelDecisionPoints(
            [combat.units[HERO], combat.units[MATE]],
            [combat.units[FOE]],
            combat as never,
          ),
        );
        expect(points).toHaveLength(1);
        expect(points[0]!.cdCcHit).toBeNull();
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
      expect(settlePress(true, hero, CALL, START + 17_000)).toBe(false);
      expect(settlePress(false, hero, CALL, START + 17_000)).toBe(false);
      expect(stackCounts.readings.get("fact|cooldown|ready→down")).toBe(1);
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
    asAccusation(() =>
      settlePress(true, combat.units[HERO]!, KICK, combat.startTime + s * 1000),
    );
  it("开关单独:关着未知,开着由 foe-opening 回答;拥有依据不全时仍未知", () => {
    use("A", { unknown: "drop" });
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
    expect(asAccusation(() => cdAvailableAt(entryOf(again), 3))).toBe(true);
    // evidence of the first round only: this round's gate was not witnessed
    const wrong = witnessed(lines(0, 58).join("\n"), START + 60_000);
    expect(wrong.roundLines).toBeUndefined();
    const blind = round(rogue, { startS: 60, endS: 118, streams: wrong });
    expect(asAccusation(() => cdAvailableAt(entryOf(blind), 3))).toBe(false);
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
      spans: (r, _u, id) => {
        const s = said(id);
        return s && [{ fromMs: r.combat.startTime, ...s }];
      },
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
  ) => {
    const combat = round({
      spec: CombatUnitSpec.Hunter_BeastMastery,
      class: CombatUnitClass.Hunter,
      info: { talents: [{ id1: 102397, id2: 126461, count: 1 }] },
    });
    const hero = combat.units[HERO]!;
    const act = actWindowFor(hero, new Set([FOE]), START);
    return answering(by, () =>
      asAccusation(() =>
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
    ).length;
  };
  it.each([
    ["治疗", EXHILARATION],
    ["另一道墙", FORTITUDE],
  ])("被拒的那一下是%s、它好没好未知:撤卡不多出一条 cd-hoarded", (_what, id) => {
    const by = { [TURTLE]: "ready", [id]: "unknown" } as const;
    expect(hoarded(id, [id], {})).toBe(0);
    use("A");
    expect(hoarded(id, [id], by)).toBe(0);
    use("A", { unknown: "drop" });
    expect(hoarded(id, [id], by)).toBe(0);
    // with nothing refused the charge stands on the button that was up
    expect(hoarded("1", [id], by)).toBe(1);
  });

  it("敌人的墙好没好未知:被打的那个按不在手、别的目标按在手,造不出「有更软的目标」", () => {
    const combat = round({ spellCastEvents: [cast("48792", 5)] });
    const walls = (attacked: boolean) =>
      answering({ "48792": "unknown" }, () =>
        asAccusation(
          () =>
            killOpportunityAt(combat.units[HERO]!, 40, combat, attacked)
              .wallsInHand.length,
        ),
      );
    use("A", { unknown: "drop" });
    expect([walls(true), walls(false)]).toEqual([0, 1]);
  });

  it("降级:事件 id 相同、换成了另一个技能,不算证实", () => {
    const external = (spellId: string, freeGapS: string) =>
      ({
        id: "external-unused:h:m:20",
        type: "external-unused",
        t: 20,
        unitNames: ["h", "m"],
        spell: spellId,
        spellId,
        facts: { t: "20", external: spellId, freeGapS },
      }) as CandidateEvent;
    const mark = (kept: CandidateEvent, proven: CandidateEvent[]) =>
      markUnverified([kept], proven, HERO)[0]!;
    const pain = external("33206", "4.0");
    expect(mark(pain, [pain]).readiness).toBeUndefined();
    expect(mark(pain, []).unverified).toEqual({ buttons: ["33206"], facts: [] });
    expect(mark(pain, [external("47788", "4.0")])).toMatchObject({
      readiness: "unverified",
      unverified: { buttons: ["33206"], facts: ["external"] },
    });
    expect(mark(pain, [external("33206", "2.0")])).toMatchObject({
      readiness: "unverified",
      unverified: { buttons: [], facts: ["freeGapS"] },
    });
    const crisis = (readyCds: string) =>
      ({ ...pain, type: "cd-hoarded", facts: { readyCds } }) as CandidateEvent;
    expect(mark(crisis("A; B; C"), [crisis("B")]).unverified!.buttons).toEqual([
      "A",
      "C",
    ]);
  });

  it("窗口里的未知也计数:次数和时长分开,不混进点查询", () => {
    use("A");
    const cd = entryOf(round(rogue, { streams: undefined }));
    expect(asAccusation(() => cd.readyWindows)).toHaveLength(1);
    expect([...stackCounts.spans]).toEqual([
      ["accusation|cooldown|ready→unknown:unseen", 1],
    ]);
    expect([...stackCounts.spanMs]).toEqual([
      ["accusation|cooldown|ready→unknown:unseen", 60_000],
    ]);
    expect(stackCounts.readings.size).toBe(0);
  });
  it("未知区间里旧台账的两段窗口仍是两段", () => {
    const shaman = (streams?: RawStreams) =>
      round(
        {
          spec: CombatUnitSpec.Hunter_BeastMastery,
          class: CombatUnitClass.Hunter,
          info: { talents: [{ id1: 102397, id2: 126461, count: 1 }] },
          spellCastEvents: [cast("259489", 10), cast(TURTLE, 20)],
        },
        { streams },
      );
    const off = entryOf(shaman(), TURTLE).readyWindows!;
    use("A");
    const combat = shaman();
    const kept = answering({ [TURTLE]: "unknown" }, () =>
      asAccusation(() => entryOf(combat, TURTLE).readyWindows!),
    );
    expect(kept).toEqual(off);
  });
});

describe("只读问的那一刻以前(复核 P1-2 … P1-5)", () => {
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
      const holds = stackProvider().control(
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
  it("冷却区间:证据断档落在自己的边界上,后来的按键不把它往后推", () => {
    use("A", { unknown: "drop" });
    const windows = (presses: number[]) => {
      const combat = round(
        { ...rogue, spellCastEvents: presses.map((s) => cast(VIAL, s)) },
        { streams: witnessed(lines(0, 6).join("\n"), START) },
      );
      expect(state(combat, VIAL, 20)).toBe("unknown");
      return asAccusation(() =>
        entryOf(combat).readyWindows!.map((w) => [
          Math.round(w.fromSeconds),
          Math.round(w.toSeconds),
        ]),
      );
    };
    expect(windows([])).toEqual([[0, 12]]);
    expect(windows([30])[0]).toEqual([0, 12]);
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
  it("宠物按键:主人以后才写的同一次成功不删已经看见的消耗", () => {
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
    expect(read([16.65])).toEqual(["down", "down", "down"]);
    // the owner's row first: still one press
    expect(read([16.5])).toEqual(["down", "down", "down"]);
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
    asAccusation(() => cdAvailableAt(entryOf(combat), 3));
  const windows = (combat: AtomicArenaCombat, id = VIAL) =>
    asAccusation(() => entryOf(combat, id).readyWindows!.length);
  /** a whole-round reading kept per round object, as the enemy timelines are */
  const listed = (combat: AtomicArenaCombat) =>
    asAccusation(() => combatMemo(combat, "t", 1, () => [ready(combat)])[0]);

  it("同一个回合对象换证据、撤证据:答案跟着当前这一份走", () => {
    const combat = round(rogue);
    use("A", { unknown: "drop" });
    const at = (streams: RawStreams | undefined) => {
      prepareAnalysedRound(combat as never, streams);
      return [ready(combat), windows(combat) > 0, listed(combat)];
    };
    const streams = full();
    expect(at(streams)).toEqual([true, true, true]);
    expect(at(undefined)).toEqual([false, false, false]);
    expect(at(streams)).toEqual([true, true, true]);
  });

  it("同一个条目切换对敌开场证明:窗口跟着变", () => {
    const combat = round(rogue);
    use("A", { unknown: "drop" });
    prepareAnalysedRound(combat as never, full());
    const kick = entryOf(combat, KICK);
    const count = () => asAccusation(() => kick.readyWindows!.length);
    expect(count()).toBe(0);
    use("A", { unknown: "drop", foeOpening: true });
    expect(count()).toBeGreaterThan(0);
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

  it("绑定失败要计数,读者退回旧台账", () => {
    const combat = round(rogue);
    const entry = entryOf(combat);
    use("A", { unknown: "drop" });
    holdEntry(Object.freeze({ ...entry }), combat.units[HERO]!, combat, []);
    expect([...stackCounts.errors.keys()]).toEqual([
      expect.stringMatching(/^bind: /),
    ]);
    stackCounts.errors.clear();
    // a unit nobody prepared a round for
    expect(
      asAccusation(() =>
        settlePress(true, makeUnit("p9", rogue), KICK, START + 3_000),
      ),
    ).toBe(true);
    expect([...stackCounts.errors]).toEqual([["bind: no round|cooldown", 1]]);
  });
});

describe("公共冷却与距离(C / D 臂)", () => {
  it("只在各自的臂里问;读者的单位没有回合时用旧答案", () => {
    use("B");
    const hero = round(rogue).units[HERO]!;
    expect(settleGcdFree(true, hero, VIAL, 3)).toBe(true);
    expect(settleReach(false, hero, VIAL, MATE, START + 3000)).toBe(false);
    expect([...stackCounts.readings.keys()].some((k) => /gcd|reach/.test(k))).toBe(false);
    use("D");
    expect(settleGcdFree(false, { id: HERO }, VIAL, 3)).toBe(false);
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
  it("被拒按键在公共冷却未知时:drop 保留它作为「尝试过」的证据", () => {
    use("C", { unknown: "drop" });
    const real = stackProvider();
    registerStackProvider({
      ...real,
      gcd: () => ({ state: "unknown", code: "gcd-x" }),
    });
    try {
      const hero = round(rogue).units[HERO]!;
      const free = (is?: "free") =>
        asAccusation(() => settleGcdFree(false, hero, VIAL, 3, is));
      expect(free("free")).toBe(true);
      expect(free()).toBe(false);
    } finally {
      registerStackProvider(real);
    }
  });
});
