/**
 * FIX-CCENEMY (2026-12-27; user rulings C and B, "unify the two sides" /
 * "take the one explicit effect id, infer nothing when the families clash"):
 * the DR family our own control's IMMUNE row stands for on an ENEMY player is
 * read as `[CC AVOIDED?]` reads it on ours (`failedControlDrCategory`), at all
 * three places that print it: a cast line's `[IMMUNE — DR: …]`,
 * `[CC NOT LANDED] … (DR: …)` and `[DR CLASH] … was IMMUNE (… DR)`.
 *
 * Every case here is constructed. The product used to look the row's id up
 * directly, so a row under Holy Word: Chastise's cast id 88625 (filed as its
 * incapacitate) stated a family, two failed effects of two families each
 * stated their own, and the cast line depended on which row came first.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import generated from "../src/data/castEffectAuraGenerated.json";
import {
  castAndEffectIds,
  castsOfEffectAura,
  effectAurasOfCast,
} from "../src/data/castEffectAuras";
import { ensureAnalysisData } from "../src/data/ensure";
import { getEnglishSpellName } from "../src/data/spellEffectData";
import { missReportsControl } from "../src/utils/castMissRows";
import {
  DR_RESET_CUTOVER_EPOCH_MS,
  drEffectAurasOfCast,
  getDRCategory,
} from "../src/utils/drAnalysis";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = DR_RESET_CUTOVER_EPOCH_MS + 86_400_000;
/** the refused control's instant, s */
const AT = 60;

const CHASTISE = "88625";
const CHASTISE_STUN = "200200";
const CHASTISE_INCAP = "200196";
const FEAR = "5782";
const FEAR_AURA = "118699";
const STORM_BOLT = "107570";
const STORM_BOLT_STUN = "132169";
const HOJ = "853";
const HEX = "51514";
const PSYCHIC_SCREAM = "8122";
const FAERIE_SWARM = "209749";
const DISMANTLE = "207777";
/** the storm, its pulse (a slow under that id) and its stun */
const SNOWDRIFT = "389794";
const SNOWDRIFT_PULSE = "389823";
const SNOWDRIFT_STUN = "389831";
/** a stun that shares no family (`SELF_DR_SPELL_IDS`) */
const INFERNAL_AWAKENING = "22703";
/** one trap, two variants of its incapacitate (the second: Diamond Ice) */
const FREEZING_TRAP = "187650";
const TRAP_VARIANTS = ["3355", "203337"];
/** one stun that two casts bring which know nothing of each other */
const INTIMIDATION = "19577";
const INTIMIDATION_2 = "474421";
const INTIMIDATION_STUN = "24394";
/** an aura that stops stuns by mechanic, read after the DR family */
const WILL_TO_SURVIVE = "59752";

const permutations = <T>(xs: T[]): T[][] =>
  xs.length < 2
    ? [xs]
    : xs.flatMap((x, i) =>
        permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [
          x,
          ...p,
        ]),
      );

/** a refused row: its id, or the id with another miss type / ms offset */
type Row = string | { id: string; missType?: string; dms?: number };

type Family = "Stun" | "Incapacitate" | "Disorient" | "Disarm";
/** two landed controls of the family by the MATE: the next one is Immune */
const TWICE: Record<Family, [string, string]> = {
  Stun: [HOJ, STORM_BOLT_STUN],
  Incapacitate: [HEX, CHASTISE_INCAP],
  Disorient: [PSYCHIC_SCREAM, FEAR_AURA],
  Disarm: [DISMANTLE, FAERIE_SWARM],
};

function timeline(opts: {
  /** undefined: the log has the miss rows and no cast */
  cast: string | undefined;
  name: string;
  /** the refused rows, in log order; one millisecond and IMMUNE unless said */
  rows: Row[];
  history: Family;
  /** a buff E1 holds from 1 s before the refusal to 1 s after */
  aura?: string;
  /** the press is on the owner's cooldown ledger: it has a cast line */
  onLedger?: boolean;
  /** a second family the enemies are Immune in */
  alsoHistory?: Family;
  /** more refused rows of the same source in the same millisecond */
  also?: Array<{
    spellId: string;
    name: string;
    target: "E1" | "E2";
    cast?: string;
    /** the row is the caster's pet's */
    pet?: boolean;
    /** ms after the others */
    dms?: number;
  }>;
}): string {
  const spans = [opts.history, opts.alsoHistory].flatMap(
    (family): Array<[string, number, number]> =>
      family
        ? [
            [TWICE[family][0], 45, 48],
            [TWICE[family][1], 51, 53],
          ]
        : [],
  );
  const also = opts.also ?? [];
  const misses = [
    ...opts.rows
      .map((x) => (typeof x === "string" ? { id: x } : x))
      .map((x) => ({
        spellId: x.id,
        name: opts.name,
        target: "E1",
        pet: false,
        missType: x.missType,
        dms: x.dms,
      })),
    ...also.map((x) => ({ missType: undefined, dms: undefined, ...x })),
  ].map((r, i) => ({
    spellId: r.spellId,
    spellName: r.name,
    srcUnitId: r.pet ? "PET" : "P1",
    srcUnitName: r.pet ? "Pet" : "Caster",
    destUnitId: r.target,
    destUnitName: r.target === "E1" ? "Enemy" : "Enemy2",
    missType: r.missType ?? "IMMUNE",
    timestamp: T0 + AT * 1000 + (r.dms ?? 0),
    logLine: {
      event: LogEvent.SPELL_MISSED,
      timestamp: T0 + AT * 1000 + (r.dms ?? 0),
      lineIndex: 900 + i,
    },
  }));
  const enemies = (["E1", "E2"] as const).map((id) => {
    const u = makeUnit(id, {
      name: id === "E1" ? "Enemy" : "Enemy2",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [
        ...(opts.aura && id === "E1"
          ? [
              makeAuraEvent(
                LogEvent.SPELL_AURA_APPLIED,
                opts.aura,
                T0 + (AT - 1) * 1000,
                id,
                id,
                "BUFF",
              ),
              makeAuraEvent(
                LogEvent.SPELL_AURA_REMOVED,
                opts.aura,
                T0 + (AT + 1) * 1000,
                id,
                id,
                "BUFF",
              ),
            ]
          : []),
        ...spans.flatMap(([aura, from, to]) => [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            aura,
            T0 + from * 1000,
            "P2",
            id,
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            aura,
            T0 + to * 1000,
            "P2",
            id,
          ),
        ]),
      ],
    });
    (u as unknown as { missesIn: unknown[] }).missesIn = misses.filter(
      (m) => m.destUnitId === id,
    );
    return u;
  });
  const caster = makeUnit("P1", {
    name: "Caster",
    spec: CombatUnitSpec.Priest_Holy,
    reaction: CombatUnitReaction.Friendly,
    spellCastEvents: [opts.cast, ...also.map((r) => r.cast)]
      .filter((id): id is string => !!id)
      .map((id) =>
        makeSpellCastEvent(id, T0 + AT * 1000, "E1", "Enemy", "P1", "Caster"),
      ),
  });
  (caster as unknown as { missesOut: unknown[] }).missesOut = misses.filter(
    (m) => m.srcUnitId === "P1",
  );
  const pet = makeUnit("PET", {
    name: "Pet",
    reaction: CombatUnitReaction.Friendly,
    ownerId: "P1",
  });
  (pet as unknown as { missesOut: unknown[] }).missesOut = misses.filter(
    (m) => m.srcUnitId === "PET",
  );
  const mate = makeUnit("P2", {
    name: "Mate",
    spec: CombatUnitSpec.Paladin_Retribution,
    reaction: CombatUnitReaction.Friendly,
  });
  const friends = [caster, mate];
  const dispel = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  };
  return buildMatchTimeline({
    owner: caster,
    ownerSpec: "Holy Priest",
    friends,
    enemies,
    allUnits: [...friends, ...enemies, pet],
    playerIdMap: new Map([
      ["Caster", 1],
      ["Mate", 2],
    ]),
    enemyIdMap: new Map([
      ["Enemy", 4],
      ["Enemy2", 5],
    ]),
    matchStartMs: T0,
    matchEndMs: T0 + 120_000,
    isHealer: false,
    ownerCDs: opts.onLedger
      ? [
          {
            spellId: opts.cast!,
            spellName: opts.name,
            tag: "CC",
            cooldownSeconds: 60,
            maxChargesDetected: 1,
            casts: [{ timeSeconds: AT, targetName: "Enemy" }],
            availableWindows: [],
            neverUsed: false,
          },
        ]
      : [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [],
    enemyCCSummaries: [],
    dispelSummary: dispel as never,
    enemyDispelSummary: dispel as never,
    pressureWindows: [],
    healingGaps: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    criticalWindowSeconds: new Set(),
    outgoingCCChains: ["Enemy", "Enemy2"].map((targetName) => ({
      targetName,
      targetSpec: "Restoration Shaman",
      applications: spans.map(([id, from, to], i) => ({
        atSeconds: from,
        durationSeconds: to - from,
        spellId: id,
        spellName: "Prior",
        casterName: "Mate",
        casterSpec: "Retribution Paladin",
        drInfo: {
          category: getDRCategory(id),
          level: i % 2 === 0 ? "Full" : "50%",
          sequenceIndex: i % 2,
        },
      })),
    })),
  } as never);
}

const grep = (t: string, tag: string) =>
  t.split("\n").filter((l) => /^\s*\d+:\d\d\s/.test(l) && l.includes(tag));

/** The family a line states: `null` ONLY for the bare form (group 1 matched
 * nothing). A line of any other shape — the IMMUNE word lost, another cause —
 * comes back whole, so no expectation of "no family" can pass on it. */
const familyOn = (l: string, form: RegExp): string | null => {
  const m = form.exec(l);
  return m ? (m[1] ?? null) : l.trim();
};
/** what each of the three places states, `null` = a bare IMMUNE */
function stated(o: Omit<Parameters<typeof timeline>[0], "onLedger">) {
  const castLine = o.cast
    ? grep(timeline({ ...o, onLedger: true }), "[YOU] [CC]")
    : [];
  const bare = timeline(o);
  const notLanded = grep(bare, "[CC NOT LANDED]");
  return {
    castLine: castLine.map((l) =>
      familyOn(l, /\[IMMUNE(?: — DR: (\w+) Immune)?\]/),
    ),
    notLanded: notLanded.map((l) =>
      familyOn(l, /logged IMMUNE(?: \(DR: (\w+) Immune\))?$/),
    ),
    clash: grep(bare, "[DR CLASH]").flatMap(
      (l) => /was IMMUNE \((\w+) DR\)/.exec(l)?.[1] ?? [],
    ),
  };
}
/** the `[DR CLASH]` lines about a refused control */
const clashes = (t: string) =>
  grep(t, "[DR CLASH]").filter((l) => l.includes("was IMMUNE ("));
const chastise = (rows: Row[], history: Family) =>
  stated({ cast: CHASTISE, name: "Holy Word: Chastise", rows, history });
const everywhere = (family: Family | null) => ({
  castLine: [family],
  notLanded: [family],
  clash: family ? [family] : [],
});

describe("our control IMMUNE on an enemy: the DR family is the failed effect's own", () => {
  it.each([
    ["200200 单独,昏迷史", [CHASTISE_STUN], "Stun", "Stun"],
    ["200196 单独,瘫痪史", [CHASTISE_INCAP], "Incapacitate", "Incapacitate"],
    ["200200 单独,瘫痪史:别的类别不算", [CHASTISE_STUN], "Incapacitate", null],
    ["88625 单独,瘫痪史:日志没写是哪个效果", [CHASTISE], "Incapacitate", null],
    ["88625 → 200200,昏迷史", [CHASTISE, CHASTISE_STUN], "Stun", "Stun"],
    ["200200 → 88625,昏迷史", [CHASTISE_STUN, CHASTISE], "Stun", "Stun"],
    ["88625 → 200200,瘫痪史", [CHASTISE, CHASTISE_STUN], "Incapacitate", null],
    ["200200 → 88625,瘫痪史", [CHASTISE_STUN, CHASTISE], "Incapacitate", null],
    ["200196 → 200200 冲突", [CHASTISE_INCAP, CHASTISE_STUN], "Stun", null],
    ["200200 → 200196 冲突", [CHASTISE_STUN, CHASTISE_INCAP], "Stun", null],
  ] as Array<[string, string[], Family, Family | null]>)(
    "圣言术:罚 %s",
    (_n, rows, history, family) => {
      expect(chastise(rows, history)).toEqual(everywhere(family));
    },
  );

  it.each([
    ["5782 单独", [FEAR], null],
    ["118699 单独", [FEAR_AURA], "Disorient"],
    ["5782 → 118699", [FEAR, FEAR_AURA], "Disorient"],
    ["118699 → 5782", [FEAR_AURA, FEAR], "Disorient"],
  ] as Array<[string, string[], Family | null]>)(
    "恐惧 %s(没有冷却,没有施法行)",
    (_n, rows, family) => {
      const { notLanded, clash } = stated({
        cast: FEAR,
        name: "Fear",
        rows,
        history: "Disorient",
      });
      expect({ notLanded, clash }).toEqual({
        notLanded: [family],
        clash: family ? [family] : [],
      });
    },
  );

  it.each([
    [[STORM_BOLT], null],
    [[STORM_BOLT_STUN], "Stun"],
    [[STORM_BOLT, STORM_BOLT_STUN], "Stun"],
    [[STORM_BOLT_STUN, STORM_BOLT], "Stun"],
  ] as Array<[string[], Family | null]>)(
    "风暴之锤 %j:施放编号自己在递减表里,单独出现也不写",
    (rows, family) => {
      expect(
        stated({
          cast: STORM_BOLT,
          name: "Storm Bolt",
          rows,
          history: "Stun",
        }),
      ).toEqual(everywhere(family));
    },
  );

  it("缴械:编号就是效果自己,施法行照旧写", () => {
    const t = timeline({
      cast: FAERIE_SWARM,
      name: "Faerie Swarm",
      rows: [FAERIE_SWARM],
      history: "Disarm",
      onLedger: true,
    });
    expect(grep(t, "[IMMUNE — DR: Disarm Immune]")).toHaveLength(1);
  });

  it.each([[[FEAR, FEAR_AURA]], [[FEAR_AURA, FEAR]]])(
    "日志里没有施放行、两行并存 %j:[DR CLASH] 只记一次",
    (rows) => {
      const { clash } = stated({
        cast: undefined,
        name: "Fear",
        rows,
        history: "Disorient",
      });
      expect(clash).toEqual(["Disorient"]);
    },
  );

  it("[DR CLASH] 去重:没有施放行时,同一毫秒不同目标各记一次", () => {
    const t = timeline({
      cast: undefined,
      name: "Fear",
      rows: [FEAR_AURA],
      history: "Disorient",
      also: [{ spellId: FEAR_AURA, name: "Fear", target: "E2" }],
    });
    expect(clashes(t)).toHaveLength(2);
  });

  it("[DR CLASH] 去重:没有施放行时,同一毫秒不同类别各记一次", () => {
    const t = timeline({
      cast: undefined,
      name: "Fear",
      rows: [FEAR_AURA],
      history: "Disorient",
      alsoHistory: "Stun",
      also: [{ spellId: HOJ, name: "Hammer of Justice", target: "E1" }],
    });
    expect(
      clashes(t).map((l) => /was IMMUNE \((\w+) DR\)/.exec(l)?.[1]),
    ).toEqual(["Disorient", "Stun"]);
  });

  it("[DR CLASH] 去重:有施放行时不受影响,同一毫秒两次按键各记一次", () => {
    const t = timeline({
      cast: STORM_BOLT,
      name: "Storm Bolt",
      rows: [STORM_BOLT_STUN],
      history: "Stun",
      also: [
        { spellId: HOJ, name: "Hammer of Justice", target: "E1", cast: HOJ },
      ],
    });
    expect(clashes(t)).toHaveLength(2);
  });

  // independent review of the fix, 2026-12-27: a family is no identity
  it.each([
    [FEAR_AURA, "Fear", PSYCHIC_SCREAM, "Psychic Scream"],
    [PSYCHIC_SCREAM, "Psychic Scream", FEAR_AURA, "Fear"],
  ])(
    "[DR CLASH] 去重:没有施放行时,同类别的两个无关控制各记一次(%s %s、%s %s)",
    (a, aName, b, bName) => {
      const t = timeline({
        cast: undefined,
        name: aName,
        rows: [a],
        history: "Disorient",
        also: [{ spellId: b, name: bName, target: "E1" }],
      });
      expect(clashes(t)).toHaveLength(2);
    },
  );

  it("[DR CLASH] 去重:没有施放行时,同一控制的两行只记一次,旁边同类别的无关控制另记一次", () => {
    const t = timeline({
      cast: undefined,
      name: "Fear",
      rows: [FEAR, FEAR_AURA],
      history: "Disorient",
      also: [{ spellId: PSYCHIC_SCREAM, name: "Psychic Scream", target: "E1" }],
    });
    expect(clashes(t)).toHaveLength(2);
  });

  it.each([
    [[SNOWDRIFT, SNOWDRIFT_PULSE, SNOWDRIFT_STUN]],
    [[SNOWDRIFT_STUN, SNOWDRIFT_PULSE, SNOWDRIFT]],
    [[SNOWDRIFT_PULSE, SNOWDRIFT_STUN, SNOWDRIFT]],
  ])("[DR CLASH] 去重:没有施放行时,同一控制的三行 %j 只记一次", (rows) => {
    const { clash } = stated({
      cast: undefined,
      name: "Snowdrift",
      rows,
      history: "Stun",
    });
    expect(clash).toEqual(["Stun"]);
  });

  it.each([[TRAP_VARIANTS], [[...TRAP_VARIANTS].reverse()]])(
    "[DR CLASH] 去重:没有施放行时,同一施放的两个同类别效果 %j 只记一次",
    (rows) => {
      const { clash } = stated({
        cast: undefined,
        name: "Freezing Trap",
        rows,
        history: "Incapacitate",
      });
      expect(clash).toEqual(["Incapacitate"]);
    },
  );

  // second independent review, 2026-12-27: rows are one refusal when ONE cast
  // carries all of them. The shared stun can be either cast's, so it goes
  // with neither: three refusals, whatever the order. (A constructed case:
  // no such three rows are known from a log.)
  it.each(permutations([INTIMIDATION, INTIMIDATION_2, INTIMIDATION_STUN]))(
    "[DR CLASH] 去重:没有施放行时,两个互不关联的施放共享一个效果,归属不明的不合并(%s、%s、%s)",
    (...rows) => {
      const { clash } = stated({
        cast: undefined,
        name: "Intimidation",
        rows,
        history: "Stun",
      });
      expect(clash).toEqual(["Stun", "Stun", "Stun"]);
    },
  );

  it.each(
    [INTIMIDATION, INTIMIDATION_2].flatMap((c) =>
      permutations([c, INTIMIDATION_STUN]),
    ),
  )(
    "[DR CLASH] 去重:只有其中一个施放在场时没有歧义,记一次(%s、%s)",
    (...rows) => {
      const { clash } = stated({
        cast: undefined,
        name: "Intimidation",
        rows,
        history: "Stun",
      });
      expect(clash).toEqual(["Stun"]);
    },
  );

  it.each([
    [[FEAR, FEAR_AURA, PSYCHIC_SCREAM], "Disorient", 2],
    [[SNOWDRIFT, SNOWDRIFT_PULSE, SNOWDRIFT_STUN, HOJ], "Stun", 2],
    [[FREEZING_TRAP, ...TRAP_VARIANTS], "Incapacitate", 1],
  ] as Array<[string[], Family, number]>)(
    "[DR CLASH] 去重:没有施放行时,%j 的全部排列结果相同",
    (rows, history, n) => {
      for (const p of permutations(rows)) {
        const { clash } = stated({
          cast: undefined,
          name: "Control",
          rows: p,
          history,
        });
        expect(clash, p.join(" ")).toHaveLength(n);
      }
    },
  );

  // The pet's row under the cast id would pair with the caster's effect row
  // if the new check went by player: one line instead of two. The pet's own
  // effect row is taken by the older key (player, target, family, id,
  // second), which this check leaves as it was.
  it("[DR CLASH] 去重:新增的去重不跨来源单位(召唤物的施放编号行不并进主人的效果行)", () => {
    const t = timeline({
      cast: undefined,
      name: "Fear",
      rows: [FEAR_AURA],
      history: "Disorient",
      also: [
        { spellId: FEAR, name: "Fear", target: "E1", pet: true },
        { spellId: FEAR_AURA, name: "Fear", target: "E1", pet: true },
      ],
    });
    expect(clashes(t)).toHaveLength(2);
  });

  it("[DR CLASH] 原有的键不变:主人与召唤物同一秒、同一编号的两行仍只记一次", () => {
    const t = timeline({
      cast: undefined,
      name: "Fear",
      rows: [FEAR_AURA],
      history: "Disorient",
      also: [{ spellId: FEAR_AURA, name: "Fear", target: "E1", pet: true }],
    });
    expect(clashes(t)).toHaveLength(1);
  });
});

describe("rows of one instant: what may and may not be read together", () => {
  it("不在递减表里的控制 22703:裸 IMMUNE", () => {
    const { notLanded, clash } = stated({
      cast: undefined,
      name: "Infernal Awakening",
      rows: [INFERNAL_AWAKENING],
      history: "Stun",
    });
    expect({ notLanded, clash }).toEqual({ notLanded: [null], clash: [] });
  });

  it.each([
    [[{ id: CHASTISE }, { id: CHASTISE_STUN, missType: "MISS" }]],
    [[{ id: CHASTISE_STUN, missType: "MISS" }, { id: CHASTISE }]],
  ])("施放编号行不借用旁边 MISS 效果行的类别 %j", (rows) => {
    const { notLanded, clash } = stated({
      cast: undefined,
      name: "Holy Word: Chastise",
      rows,
      history: "Stun",
    });
    expect(notLanded.filter((x) => x === null)).toHaveLength(1);
    expect(notLanded.filter((x) => x?.endsWith("— logged MISS"))).toHaveLength(
      1,
    );
    expect(clash).toEqual([]);
  });

  // with the family withdrawn, the cause that stands after it can be named
  it.each([
    [[CHASTISE_STUN, { id: CHASTISE_INCAP, missType: "MISS" }]],
    [[{ id: CHASTISE_INCAP, missType: "MISS" }, CHASTISE_STUN]],
  ] as Array<[Row[]]>)(
    "兄弟效果 MISS 撤掉类别后,排在递减之后的机制光环成为原因 %j",
    (rows) => {
      const o = {
        cast: undefined,
        name: "Holy Word: Chastise",
        history: "Stun" as const,
        aura: WILL_TO_SURVIVE,
      };
      const { notLanded, clash } = stated({ ...o, rows });
      expect(notLanded.filter((l) => l?.includes("IMMUNE"))).toEqual([
        expect.stringMatching(/— logged IMMUNE \(Will to Survive was up\)$/),
      ]);
      expect(clash).toEqual([]);
      // the same row and aura without that MISS: the family comes first
      expect(stated({ ...o, rows: [CHASTISE_STUN] })).toMatchObject({
        notLanded: ["Stun"],
        clash: ["Stun"],
      });
    },
  );

  // The later row of one rendered second has no `[CC NOT LANDED]` line of its
  // own (an older key: name, target and second); 1 ms before is the second
  // before, so that one has.
  it.each([
    [-1, [{ id: CHASTISE_STUN, dms: -1 }, CHASTISE], ["Stun", null]],
    [1, [CHASTISE, { id: CHASTISE_STUN, dms: 1 }], [null]],
  ] as Array<[number, Row[], Array<Family | null>]>)(
    "差 %i 毫秒的效果行不是同一刻:施放编号行仍是裸 IMMUNE,不借类别",
    (_dms, rows, family) => {
      const { notLanded, clash } = stated({
        cast: undefined,
        name: "Holy Word: Chastise",
        rows,
        history: "Stun",
      });
      expect({ notLanded, clash }).toEqual({
        notLanded: family,
        clash: ["Stun"],
      });
    },
  );

  it("差 1 毫秒的另一类别效果行不构成冲突", () => {
    const { clash } = stated({
      cast: undefined,
      name: "Holy Word: Chastise",
      rows: [CHASTISE_STUN, { id: CHASTISE_INCAP, dms: 1 }],
      history: "Stun",
    });
    expect(clash).toEqual(["Stun"]);
  });

  it("差 1 毫秒的两个同类别无关控制各记一次", () => {
    const t = timeline({
      cast: undefined,
      name: "Fear",
      rows: [FEAR_AURA],
      history: "Disorient",
      also: [
        {
          spellId: PSYCHIC_SCREAM,
          name: "Psychic Scream",
          target: "E1",
          dms: 1,
        },
      ],
    });
    expect(clashes(t)).toHaveLength(2);
  });

  it.each([
    ["24394(父施放 19577、474421)", "24394", "Intimidation"],
    ["372245(四个父施放)", "372245", "Terror of the Skies"],
  ])("效果 %s 单独出现:不在场的父施放不构成冲突", (_n, id, name) => {
    const { notLanded, clash } = stated({
      cast: undefined,
      name,
      rows: [id],
      history: "Stun",
    });
    expect({ notLanded, clash }).toEqual({
      notLanded: ["Stun"],
      clash: ["Stun"],
    });
  });

  it("同刻两次互不相干的施放各带施放行与效果行:各读各的类别", () => {
    const t = timeline({
      cast: undefined,
      name: "Fear",
      rows: [FEAR, FEAR_AURA],
      history: "Disorient",
      alsoHistory: "Stun",
      also: [
        { spellId: STORM_BOLT, name: "Storm Bolt", target: "E1" },
        { spellId: STORM_BOLT_STUN, name: "Storm Bolt", target: "E1" },
      ],
    });
    expect(
      grep(t, "[CC NOT LANDED]").map((l) =>
        familyOn(
          l,
          /← (\w+(?: \w+)? \(by \S+\) — logged IMMUNE \(DR: \w+ Immune\))$/,
        ),
      ),
    ).toEqual([
      expect.stringMatching(/^Fear .*DR: Disorient Immune\)$/),
      expect.stringMatching(/^Storm Bolt .*DR: Stun Immune\)$/),
    ]);
    expect(clashes(t)).toHaveLength(2);
  });

  it("同刻另一来源的另一类别效果不构成冲突,两边各读各的", () => {
    const t = timeline({
      cast: undefined,
      name: "Holy Word: Chastise",
      rows: [CHASTISE_STUN],
      history: "Stun",
      alsoHistory: "Incapacitate",
      also: [
        {
          spellId: CHASTISE_INCAP,
          name: "Holy Word: Chastise",
          target: "E1",
          pet: true,
        },
      ],
    });
    expect(
      clashes(t)
        .map((l) => /was IMMUNE \((\w+) DR\)/.exec(l)?.[1])
        .sort(),
    ).toEqual(["Incapacitate", "Stun"]);
  });

  it.each([
    [[SNOWDRIFT_PULSE, SNOWDRIFT_STUN]],
    [[SNOWDRIFT_STUN, SNOWDRIFT_PULSE]],
    [["117405", "117526"]],
    [["117526", "117405"]],
  ])("一个效果有类别、一个没有 %j:读有类别的,不算冲突", (rows) => {
    const { clash } = stated({
      cast: undefined,
      name: "Effect",
      rows,
      history: "Stun",
    });
    expect(clash).toEqual(["Stun"]);
  });
});

// `ccImmuneCauseOf` hands over no cast, so an effect that belongs to two casts
// is compared with the failed effects of both. That equals the reading with
// the cast only while the generated table holds no such cross-family pair.
describe("cast → effect table: what the reading without a cast rests on", () => {
  const casts = Object.keys(generated.casts);
  const familiesOf = (cast: string) => [
    ...new Set(drEffectAurasOfCast(cast).map((a) => getDRCategory(a))),
  ];

  it("没有「一个效果属于两个施放、其中一个施放跨类别」;出现了就要复查 ccImmuneCauseOf 不传施放", () => {
    expect(casts.length).toBeGreaterThan(100);
    // positive control: the one cast of two families is seen
    expect(casts.filter((c) => familiesOf(c).length > 1)).toEqual([CHASTISE]);
    const shared = casts
      .filter((c) => familiesOf(c).length > 1)
      .flatMap((c) =>
        drEffectAurasOfCast(c).filter((a) => castsOfEffectAura(a).length > 1),
      );
    expect(shared).toEqual([]);
  });

  it("一个施放带两个同类别的递减效果:只有冰冻陷阱的两个变体;变了就要复查 [DR CLASH] 的去重", () => {
    expect(
      casts.filter((c) => drEffectAurasOfCast(c).length > familiesOf(c).length),
    ).toEqual([FREEZING_TRAP]);
    expect([...drEffectAurasOfCast(FREEZING_TRAP)].sort()).toEqual(
      [...TRAP_VARIANTS].sort(),
    );
  });

  it("一个施放带出的控制行名字都相同:哪一行代表 [DR CLASH] 不影响输出;变了就要复查 drImmuneAttempts", () => {
    expect(
      casts.filter(
        (c) =>
          new Set(
            [...castAndEffectIds(c)]
              .filter(missReportsControl)
              .map((id) => getEnglishSpellName(id, id)),
          ).size > 1,
      ),
    ).toEqual([]);
  });

  it("两个互不关联的控制施放共享的控制效果只有胁迫 24394;变了就要复查 [DR CLASH] 的归属不明", () => {
    const shared = [
      ...new Set(casts.flatMap((c) => effectAurasOfCast(c))),
    ].filter((a) => {
      const parents = castsOfEffectAura(a).filter(missReportsControl);
      return (
        missReportsControl(a) &&
        parents.length > 1 &&
        !casts.some((c) =>
          [a, ...parents].every((id) => castAndEffectIds(c).has(id)),
        )
      );
    });
    expect(shared).toEqual([INTIMIDATION_STUN]);
  });
});
