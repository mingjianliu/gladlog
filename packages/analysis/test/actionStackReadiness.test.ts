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
import { refusedNeverWentOut } from "../src/analysis/candidateFindings";
import { ensureAnalysisData } from "../src/data/ensure";
import { prepareAnalysedRound } from "../src/utils/arenaLeave";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  cdEverReady,
  unitCooldownAvailableAt,
  unitCooldownDownThrough,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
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
  registerStackProvider,
  settle,
  settleGcdFree,
  settlePress,
  settleReach,
  type StackAnswer,
  stackCounts,
  stackProvider,
} from "../src/utils/stackReadiness";
import { makeAuraEvent, makeInterruptEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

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
      : parseRawStreams(lines(startS, endS).join("\n"), logged.startTime);
  const { combat } = prepareAnalysedRound(logged as never, streams);
  return combat as unknown as AtomicArenaCombat;
}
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
    const streams = parseRawStreams(all, START + 60_000);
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
    const wrong = parseRawStreams(lines(0, 58).join("\n"), START + 60_000);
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
    const evidence = parseRawStreams(raw.join("\r\n"), START).roundLines!;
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
  it("文件里没有这一回合的开场:字段缺席,不造一个", () => {
    expect(parseRawStreams(lines().slice(1).join("\n"), START).roundLines).toBeUndefined();
    expect(parseRawStreams(null, START).roundLines).toBeUndefined();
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
