import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildMatchTimeline } from "../src/context/matchTimeline";
import {
  EVASION_RANGED_MIN_CASTS,
  type IShotRow,
  RANGED_INTO_EVASION_LEGEND,
  rangedIntoEvasionClause,
  rangedShotOutcome,
  readRangedIntoEvasionClauses,
} from "../src/utils/evasionRangedShots";
import {
  buildOffensiveWasteSummary,
  HIGH_VALUE_DAMAGE_SHARE,
  WASTE_MIN_CASTS,
} from "../src/utils/offensiveWasteAnalysis";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

/**
 * FIX-EVASION-RANGED (user ruling C, 2026-12-26): what became of our ranged
 * attacks fired into an Evasion is a fact on its `[ENEMY DEF]` line, and
 * still no "wasted" verdict. Regression rounds (raw rows, no player names):
 *  - full285 round 2: three shots fired inside it, all three dodged;
 *  - full209 round 5: four, three dodged and one hit.
 */
beforeAll(() => ensureAnalysisData());

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const EVASION = "5277";
const AIMED = "19434"; // ranged class
const STEADY = "56641"; // ranged class
const RAPID_FIRE = "257044"; // ranged class, a channel
const NAMES: Record<string, string> = {
  [AIMED]: "Aimed Shot",
  [STEADY]: "Steady Shot",
  [RAPID_FIRE]: "Rapid Fire",
  "100130": "Fury of the Eagle",
};

type Out = "DODGE" | "ABSORB" | "HIT" | "MISS" | "NONE";
interface Shot {
  at: number;
  out: Out | Out[];
  id?: string;
  lag?: number;
  /** the row's source, when not the hunter */
  src?: string;
}

/** An Evasion 40–50 s, the hunter's shots, and a filler hit that sets each
 * spell's share of the damage. */
function round(
  shots: Shot[],
  over: { filler?: number; /** Evasion's cast row */ press?: number } = {},
) {
  const evasion = [
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      EVASION,
      at(40),
      "E1",
      "E1",
      "BUFF",
    ),
    makeAuraEvent(
      LogEvent.SPELL_AURA_REMOVED,
      EVASION,
      at(50),
      "E1",
      "E1",
      "BUFF",
    ),
  ].map((a) => ({ ...a, spellName: "Evasion" }));
  const rogue = makeUnit("E1", {
    name: "Rogue",
    spec: CombatUnitSpec.Rogue_Subtlety,
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: [
      makeSpellCastEvent(
        EVASION,
        at(over.press ?? 40),
        "E1",
        "Rogue",
        "E1",
        "Rogue",
        0,
        "Evasion",
      ),
    ],
    auraEvents: evasion,
  });
  const casts: unknown[] = [];
  const hits: unknown[] = [];
  const misses: unknown[] = [];
  const hit = (id: string, s: number, amount: number, src = "F1") =>
    hits.push({
      ...makeDamageEvent(at(s), amount, "E1"),
      srcUnitId: src,
      spellId: id,
      spellName: NAMES[id] ?? id,
    });
  // each spell used here is a large share of the damage before the window
  for (const id of [AIMED, STEADY, RAPID_FIRE])
    hit(id, 5, id === STEADY ? (over.filler ?? 100_000) : 100_000);
  for (const s of shots) {
    const id = s.id ?? AIMED;
    casts.push(
      makeSpellCastEvent(
        id,
        at(s.at),
        "E1",
        "Rogue",
        "F1",
        "Hunter",
        0,
        NAMES[id],
      ),
    );
    const rowAt = s.at + (s.lag ?? 0.4);
    for (const out of Array.isArray(s.out) ? s.out : [s.out]) {
      if (out === "NONE") continue;
      if (out === "HIT") hit(id, rowAt, 50_000, s.src);
      else
        misses.push({
          spellId: id,
          spellName: NAMES[id],
          missType: out,
          srcUnitId: s.src ?? "F1",
          destUnitId: "E1",
          timestamp: at(rowAt),
          logLine: {
            event: LogEvent.SPELL_MISSED,
            timestamp: at(rowAt),
            parameters: [],
            lineIndex: 1_000_000 + misses.length,
          },
        });
    }
  }
  const hunter = Object.assign(
    makeUnit("F1", {
      name: "Hunter",
      spec: CombatUnitSpec.Hunter_Marksmanship,
      spellCastEvents: casts as never,
      damageOut: hits as never,
    }),
    { missesOut: misses },
  );
  const combat = {
    startTime: T0,
    endTime: at(120),
    units: { E1: rogue, F1: hunter },
  };
  return { hunter, rogue, combat };
}
const summaryOf = (r: ReturnType<typeof round>) =>
  buildOffensiveWasteSummary(r.combat as never, [r.hunter], [r.rogue]);
const outcomes = (shots: Shot[], over?: { filler?: number }) =>
  summaryOf(round(shots, over)).rangedIntoEvasion.map((s) =>
    s.casts.map((c) => c.outcome),
  );

const row = (over: Partial<IShotRow> = {}): IShotRow => ({
  spellId: RAPID_FIRE,
  atMs: at(41),
  ...over,
});

describe("闪避期间的远程攻击:只记结果", () => {
  it("full285 第 2 局的形状:三发全被闪;闪避前就开始的急速射击不算", () => {
    const shots: Shot[] = [
      { at: 39.8, id: RAPID_FIRE, out: "DODGE" },
      { at: 41, out: "DODGE" },
      { at: 43, id: STEADY, out: "DODGE" },
      { at: 45, out: "DODGE" },
    ];
    expect(outcomes(shots)).toEqual([["dodged", "dodged", "dodged"]]);
  });
  it("full209 第 5 局的形状:四发,三闪一中", () => {
    expect(
      outcomes([
        { at: 41, out: "DODGE" },
        { at: 43, out: "HIT" },
        { at: 45, out: "DODGE" },
        { at: 47, out: "DODGE" },
      ]),
    ).toEqual([["dodged", "hit", "dodged", "dodged"]]);
  });
  it("仍然没有「打进减伤」的判断", () => {
    const s = summaryOf(
      round([
        { at: 41, out: "DODGE" },
        { at: 43, out: "DODGE" },
        { at: 45, out: "DODGE" },
      ]),
    );
    expect(s.events).toEqual([]);
    expect(s.rangedIntoEvasion).toHaveLength(1);
  });
  it("整发被吸收单列,不算命中也不算被闪", () => {
    expect(
      outcomes([
        { at: 41, out: "ABSORB" },
        { at: 43, out: "MISS" },
      ]),
    ).toEqual([["absorbed", "missed"]]);
  });
  it("没有结果行、同一发几行结果不一致:不给单一结果", () => {
    expect(
      outcomes([
        { at: 41, out: ["DODGE", "HIT"] },
        { at: 44, out: "NONE" },
      ]),
    ).toEqual([["unread", "unread"]]);
    expect(rangedShotOutcome([])).toBe("unread");
    expect(rangedShotOutcome([row({ missType: "DODGE" }), row()])).toBe(
      "unread",
    );
  });
  it("引导技能:起手就被拒有结果;引导建起来了,或写的是命中,就没有", () => {
    const press = { spellId: RAPID_FIRE, atMs: at(41) };
    const dodge = row({ missType: "DODGE" });
    expect(rangedShotOutcome([dodge], press)).toBe("dodged");
    expect(rangedShotOutcome([row({ aura: true }), dodge], press)).toBe(
      "unread",
    );
    expect(rangedShotOutcome([row({ aura: true })], press)).toBe("unread");
    expect(rangedShotOutcome([row()], press)).toBe("unread");
    expect(rangedShotOutcome([], press)).toBe("unread");
    // a projectile's row, under its own id
    expect(rangedShotOutcome([{ ...dodge, spellId: "257045" }], press)).toBe(
      "unread",
    );
  });
  it("普通射击自己上的光环不影响结果", () => {
    expect(rangedShotOutcome([row(), row({ aura: true })])).toBe("hit");
    expect(rangedShotOutcome([row({ aura: true })])).toBe("unread");
  });
  it("同一发的几行都一样,只算一发", () => {
    expect(
      outcomes([
        { at: 41, out: ["DODGE", "DODGE"] },
        { at: 43, out: "HIT" },
      ]),
    ).toEqual([["dodged", "hit"]]);
  });
  it("飞行时间:闪避结束后才到的不算", () => {
    expect(
      outcomes([
        { at: 41, out: "DODGE" },
        { at: 43, out: "DODGE" },
        { at: 49.8, out: "HIT" },
      ]),
    ).toEqual([["dodged", "dodged"]]);
  });
  it("只有一发不写", () => {
    expect(outcomes([{ at: 41, out: "DODGE" }])).toEqual([]);
  });
  it("伤害占比不到 5% 的技能不算", () => {
    const shots: Shot[] = [
      { at: 41, id: STEADY, out: "DODGE" },
      { at: 43, id: STEADY, out: "DODGE" },
    ];
    expect(outcomes(shots)).toHaveLength(1);
    expect(outcomes(shots, { filler: 100 })).toEqual([]);
  });
  it("宠物写的那一行不是这一发的结果", () => {
    const [o] = outcomes([
      { at: 41, out: "HIT", src: "Pet-1" },
      { at: 43, out: "DODGE" },
    ]);
    expect(o).toEqual(["unread", "dodged"]);
  });
  it("门槛和近战那条、伤害占比和图例都是同一个数", () => {
    expect(EVASION_RANGED_MIN_CASTS).toBe(WASTE_MIN_CASTS.unconditional);
    expect(RANGED_INTO_EVASION_LEGEND.join("\n")).toContain(
      `at least ${HIGH_VALUE_DAMAGE_SHARE * 100}% of X's damage`,
    );
  });
});

describe("闪避那一行怎么写", () => {
  const noDispels = {
    missedPurges: [],
    ccEfficiency: [],
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  };
  const render = (shots: Shot[], press?: number) => {
    const r = round(shots, { press });
    return buildMatchTimeline({
      owner: r.hunter,
      ownerSpec: "Marksmanship Hunter",
      ownerCDs: [],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      dispelSummary: noDispels,
      enemyDispelSummary: noDispels,
      outgoingCCChains: [],
      criticalWindowSeconds: new Set(),
      allUnits: [r.hunter, r.rogue],
      friendlyDeaths: [],
      enemyDeaths: [],
      pressureWindows: [],
      healingGaps: [],
      friends: [r.hunter],
      enemies: [r.rogue],
      matchStartMs: T0,
      matchEndMs: at(120),
      isHealer: false,
      enemyHealerCcWindows: [],
      playerIdMap: new Map([["Hunter", 1]]),
      enemyIdMap: new Map([["Rogue", 4]]),
      rangedIntoEvasion: summaryOf(r).rangedIntoEvasion,
    } as never).split("\n");
  };
  it("一行事实加图例;没有可写的就两样都没有", () => {
    const lines = render([
      { at: 41, out: "DODGE" },
      { at: 43, out: "HIT" },
      { at: 45, out: "DODGE" },
      { at: 47, out: "DODGE" },
    ]);
    const line = lines.find((l) => l.includes("[ENEMY DEF]   "))!;
    expect(line).toMatch(
      / \| 4 ranged attacks fired into it by 1(\(\w+\))?: 3 dodged, 1 hit$/,
    );
    expect(readRangedIntoEvasionClauses(line)).toEqual([
      {
        who: expect.stringMatching(/^1(\(\w+\))?$/),
        total: 4,
        listed: 4,
        counts: { dodged: 3, hit: 1, absorbed: 0, missed: 0, unread: 0 },
      },
    ]);
    for (const l of RANGED_INTO_EVASION_LEGEND) expect(lines).toContain(l);

    const none = render([{ at: 41, out: "DODGE" }]).join("\n");
    expect(none).toContain("Evasion (");
    expect(none).not.toContain("ranged attacks fired into it");
  });
  // fresh184 round 6, 1:21: Evasion's aura row at .120, its cast row at .121
  it("闪避的光环行早于或晚于按键行几毫秒,这一段照样写在那一行上", () => {
    const shots: Shot[] = [
      { at: 41, out: "DODGE" },
      { at: 43, out: "HIT" },
    ];
    for (const press of [39.95, 39.999, 40, 40.001, 40.05]) {
      const lines = render(shots, press);
      expect(
        lines.filter((l) => l.includes(": 1 dodged, 1 hit")),
        `press ${press}`,
      ).toHaveLength(1);
      for (const l of RANGED_INTO_EVASION_LEGEND) expect(lines).toContain(l);
    }
  });
  it("两名队友各写一段,读回来各自对得上", () => {
    const one = (casterName: string, o: ("dodged" | "hit" | "unread")[]) => ({
      casterName,
      targetId: "E1",
      fromSeconds: 40,
      casts: o.map((outcome) => ({
        spellId: AIMED,
        firedAtSeconds: 41,
        outcome,
      })),
    });
    const clause = rangedIntoEvasionClause(
      [one("a", ["dodged", "unread"]), one("b", ["hit", "hit", "dodged"])],
      (n) => (n === "a" ? "1(MHunter)" : "2(Hunter)"),
    );
    expect(clause).toBe(
      " | 2 ranged attacks fired into it by 1(MHunter): 1 dodged, 1 with no single result logged; 3 ranged attacks fired into it by 2(Hunter): 1 dodged, 2 hit",
    );
    expect(readRangedIntoEvasionClauses(clause)).toMatchObject([
      {
        who: "1(MHunter)",
        total: 2,
        listed: 2,
        counts: { dodged: 1, unread: 1 },
      },
      { who: "2(Hunter)", total: 3, listed: 3, counts: { dodged: 1, hit: 2 } },
    ]);
  });
  it("读回时认不出的词不当作对得上", () => {
    expect(
      readRangedIntoEvasionClauses(
        "x | 2 ranged attacks fired into it by 1: 2 wasted",
      )[0]!.listed,
    ).toBeNaN();
  });
});
