/**
 * [SHIELD ON ENEMY] (user ruling 2026-12-31). Times and amounts are those of
 * four logged rounds, the players made up:
 *  - aimed: 17e20fe0 round 3 (archive full280) 2:39, Power Word: Shield
 *  - group: fresh139 round 2 1:07, Void Shield
 *  - jump:  full8 round 17 1:01, Void Shield (Unfolding Vision)
 *  - rider: live0 round 4 1:04, Lesser Bulwark and Veneration — no line
 */
import {
  CombatUnitReaction,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import {
  SHIELD_ON_ENEMY_LEGEND,
  shieldOnEnemyText,
} from "../src/context/timelineSections/shieldOnEnemy";
import { castsNominatingAuraByName } from "../src/data/castEffectAuras";
import { ensureAnalysisData } from "../src/data/ensure";
import { charmHolderAt } from "../src/utils/charmedPlayer";
import {
  isShieldSpellAura,
  shieldsOnCharmedEnemies,
} from "../src/utils/shieldOnCharmedEnemy";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";
import {
  type LogShape,
  lostRemoved,
  NEUTRAL_SHAPES,
} from "./support/logShapes";

beforeAll(async () => {
  await ensureAnalysisData();
});

const [PRIEST, MAGE, FOE] = ["Player-1-P", "Player-1-M", "Player-2-F"];
const PET = "Pet-0-1";
const NOBODY = "0000000000000000";
const OURS = 0x1112; // the charmed enemy, flagged as a pet of our side
const THEIRS = 0x548;
const {
  SPELL_AURA_APPLIED: UP,
  SPELL_AURA_REFRESH: AGAIN,
  SPELL_AURA_REMOVED: OFF,
} = LogEvent;

type Aura = {
  logLine: { event: LogEvent };
  timestamp: number;
  spellId: string;
  destUnitFlags: number;
  amount?: number;
};
const aura = (
  event: LogEvent,
  id: string,
  ms: number,
  src: string,
  dest: string,
  amount?: number,
  flags = dest === FOE ? OURS : 0x512,
) =>
  ({
    ...makeAuraEvent(
      event,
      id,
      ms,
      src,
      dest,
      amount === undefined ? "DEBUFF" : "BUFF",
    ),
    destUnitFlags: flags,
    amount,
  }) as Aura;
const ate = (id: string, ms: number, amount: number, attackerId = MAGE) => ({
  logLine: { event: LogEvent.SPELL_ABSORBED, timestamp: ms, parameters: [] },
  timestamp: ms,
  spellId: id,
  srcUnitId: PRIEST,
  destUnitId: FOE,
  attackerId,
  absorbedAmount: amount,
});
const MC = "605";
const held = (from: number, to: number) => [
  aura(UP, MC, from, PRIEST, FOE),
  aura(OFF, MC, to, PRIEST, FOE),
];
const free = (ms: number) => aura(UP, "1", ms, FOE, FOE, undefined, THEIRS);

type Round = {
  foe: Aura[];
  absorbs?: object[];
  casts?: object[];
  priest?: object[];
  mage?: object[];
  /** what was done to the priest: a dispel of the old shield */
  onPriest?: object[];
  priestDied?: object[];
  foeActions?: object[];
  roundEnd?: number;
};
function unitsOf(o: Round) {
  const unit = (id: string, name: string, more: object) =>
    makeUnit(id, { name, ...more } as never) as unknown as ICombatUnit;
  const friends = [
    unit(PRIEST, "Priest", {
      spellCastEvents: o.casts,
      auraEvents: o.priest,
      actionIn: o.onPriest,
      deathRecords: o.priestDied,
    }),
    unit(MAGE, "Mage", { auraEvents: o.mage }),
  ];
  const foe = unit(FOE, "Foe", {
    reaction: CombatUnitReaction.Hostile,
    auraEvents: [...o.foe].sort((a, b) => a.timestamp - b.timestamp),
    absorbsIn: o.absorbs,
    actionOut: o.foeActions,
  });
  const pet = { ...unit(PET, "Pet", {}), ownerId: MAGE } as ICombatUnit;
  return { friends, foe, all: [...friends, foe, pet] };
}
function read(o: Round) {
  const { friends, foe, all } = unitsOf(o);
  return shieldsOnCharmedEnemies(friends, [foe], o.roundEnd ?? 400_000, all);
}
const text = (s: ReturnType<typeof read>[number]) =>
  shieldOnEnemyText(s, (name) => name, "Priest");
const press = (id: string, ms: number, at = NOBODY) =>
  makeSpellCastEvent(id, ms, at, "", PRIEST, "Priest");

const aimed = () => ({
  casts: [press("17", 159_835, FOE)],
  foe: [
    ...held(156_998, 159_837),
    aura(UP, "17", 159_837, PRIEST, FOE, 49_973),
    aura(OFF, "17", 160_691, PRIEST, FOE, 0),
    free(161_000),
  ],
  absorbs: [ate("17", 160_106, 30_000), ate("17", 160_691, 19_973)],
});
const group = () => ({
  casts: [press("1253593", 67_389)],
  foe: [
    ...held(64_313, 67_391),
    aura(UP, "1253593", 67_391, PRIEST, FOE, 133_919),
    aura(OFF, "1253593", 87_389, PRIEST, FOE, 6_255),
    free(68_000),
  ],
  mage: [aura(UP, "1253593", 67_391, PRIEST, MAGE, 215_100)],
  absorbs: [ate("1253593", 70_000, 127_664)],
});
const jump = () => ({
  foe: [
    ...held(56_916, 62_918),
    aura(UP, "1300009", 61_338, PRIEST, FOE, 342_687),
    aura(OFF, "1300009", 81_399, PRIEST, FOE, 147_902),
    free(63_000),
  ],
  priest: [aura(OFF, "1253593", 61_331, PRIEST, PRIEST, 342_687)],
  absorbs: [
    ate("1300009", 65_000, 100_000),
    ate("1300009", 66_000, 94_785, PET),
  ],
});

describe("盾落到心控中的敌人身上", () => {
  it("单体盾点到他", () => {
    const [s, ...rest] = read(aimed());
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ atMs: 159_837, press: { kind: "aimed" } });
    expect(text(s!)).toBe(
      "pressed while Priest's Mind Control was on them | absorbed 50k of your team's damage, used up after 0.9s",
    );
  });

  it("群体盾,没选目标:说明还罩到谁", () => {
    expect(text(read(group())[0]!)).toBe(
      "group shield, no target chosen: it also landed on 1 teammate; Priest's Mind Control was on them when the shield was pressed | absorbed 128k of your team's damage, lasted 20s",
    );
    const own = { priest: [aura(UP, "1253593", 67_391, PRIEST, PRIEST, 9)] };
    expect(text(read({ ...group(), ...own })[0]!)).toContain(
      "it also landed on its caster and 1 teammate;",
    );
    expect(text(read({ ...group(), mage: [] })[0]!)).toContain(
      "no target chosen; Priest's",
    );
  });

  it("上身那一毫秒里吃掉的也是它的", () => {
    const o = aimed();
    expect(
      read({ ...o, absorbs: [...o.absorbs, ate("17", 159_837, 7)] })[0]!
        .absorbedOwnTeam,
    ).toBe(49_980);
  });

  it("按下时还没被心控、上身时已经是:点到他的盾不写,没选目标的写落到他身上时", () => {
    const late = (id: string, at?: string) => ({
      casts: [press(id, 3_000, at)],
      foe: [
        aura(UP, MC, 3_100, PRIEST, FOE),
        aura(UP, id, 3_200, PRIEST, FOE, 9),
      ],
    });
    expect(read(late("17", FOE))).toEqual([]);
    expect(read(late("1253593"))[0]!.charm.at).toBe("landing");
  });

  it("没有按键、旧盾结束时转过去:照实说;召唤物打掉的也算己方伤害", () => {
    expect(text(read(jump())[0]!)).toBe(
      "no press of its own: it came when an earlier Void Shield of Priest ended; Priest's Mind Control was on them | absorbed 195k of your team's damage, lasted 20s",
    );
  });

  it("日志重报他身上的全部光环时列出来的:不是这时上的盾", () => {
    const relisted = (o: { foe: Aura[] }, ms: number) => ({
      ...o,
      foe: [
        ...o.foe,
        ...[1, 2, 3, 4, 5].map((n) => aura(UP, `${n}`, ms, FOE, FOE)),
      ],
    });
    expect(read(relisted(jump(), 61_338))).toEqual([]);
    expect(read(relisted(aimed(), 159_837))).toHaveLength(1); // pressed
  });

  it("旧盾被打光、隔太久、或不是这个牧师的:不说从它来", () => {
    for (const old of [
      aura(OFF, "1253593", 61_331, PRIEST, PRIEST, 0),
      aura(OFF, "1253593", 61_100, PRIEST, PRIEST, 5),
      aura(OFF, "1253593", 61_331, MAGE, PRIEST, 5),
      aura(OFF, "11426", 61_331, PRIEST, PRIEST, 5),
    ])
      expect(text(read({ ...jump(), priest: [old] })[0]!)).toMatch(
        /^no press of its own in the log; Priest's Mind Control was on them \|/,
      );
  });

  it("转过去的盾只从同名的旧盾来", () => {
    const pws = aura(OFF, "17", 61_320, PRIEST, PRIEST, 9);
    const vs = aura(OFF, "1253593", 61_331, PRIEST, PRIEST, 9);
    // both end just before a Void Shield copy (codex t4r1 #6)
    expect(text(read({ ...jump(), priest: [pws, vs] })[0]!)).toContain(
      "an earlier Void Shield of Priest ended",
    );
    expect(text(read({ ...jump(), priest: [pws] })[0]!)).toMatch(
      /^no press of its own in the log;/,
    );
    // two of one group shield at once: the same words for either
    const other = aura(OFF, "1253593", 61_333, PRIEST, MAGE, 9);
    expect(text(read({ ...jump(), mage: [other] })[0]!)).toContain(
      "an earlier Void Shield of Priest ended",
    );
  });

  it("旧盾是被驱散的、或随主人死亡没的:不是转过去的", () => {
    const taken = {
      logLine: {
        event: LogEvent.SPELL_DISPEL,
        timestamp: 61_331,
        parameters: [],
      },
      timestamp: 61_331,
      srcUnitId: FOE,
      srcUnitName: "Foe",
      destUnitId: PRIEST,
      spellId: "528",
      extraSpellId: "1253593",
    };
    const died = {
      logLine: { event: LogEvent.UNIT_DIED, timestamp: 61_335, parameters: [] },
      timestamp: 61_335,
    };
    for (const more of [{ onPriest: [taken] }, { priestDied: [died] }])
      expect(text(read({ ...jump(), ...more })[0]!)).toMatch(
        /^no press of its own in the log;/,
      );
  });

  it("圣骑士治疗附带的小盾不写", () => {
    for (const id of ["1239002", "414407"])
      expect(
        read({
          foe: [
            ...held(61_334, 67_335),
            aura(UP, id, 64_076, PRIEST, FOE, 18_920),
            free(68_000),
          ],
        }),
      ).toEqual([]);
  });

  it("不在心控里、没有盾量、偷来的、回合结束后的:都不写", () => {
    const shift = (o: ReturnType<typeof aimed>, foe: Aura[]) => ({
      ...o,
      foe,
    });
    const [on, off, up, down] = aimed().foe;
    // Mind Control over before it, or another team's
    expect(
      read(
        shift(aimed(), [
          on!,
          aura(OFF, MC, 159_000, PRIEST, FOE),
          up!,
          down!,
          free(159_100),
        ]),
      ),
    ).toEqual([]);
    expect(
      read(
        shift(aimed(), [
          aura(UP, MC, 156_998, FOE, FOE),
          up!,
          down!,
          free(161_000),
        ]),
      ),
    ).toEqual([]);
    // the aura says Mind Control, the flags do not
    expect(
      read(
        shift(
          aimed(),
          [on!, off!, up!, down!].map((a) => ({ ...a, destUnitFlags: THEIRS })),
        ),
      ),
    ).toEqual([]);
    expect(
      read(shift(aimed(), [on!, off!, { ...up!, amount: 0 }, free(161_000)])),
    ).toEqual([]);
    expect(read({ ...aimed(), roundEnd: 159_000 })).toEqual([]);
    const theft = {
      logLine: {
        event: LogEvent.SPELL_STOLEN,
        timestamp: 159_837,
        parameters: [],
      },
      timestamp: 159_837,
      srcUnitId: FOE,
      destUnitId: MAGE,
      extraSpellId: "17",
    };
    expect(read({ ...aimed(), foeActions: [theft] })).toEqual([]);
  });

  it("没吃到己方伤害、日志没有结束:照实说", () => {
    const o = aimed();
    expect(
      text(
        read({
          ...o,
          foe: o.foe.filter((a) => a.amount !== 0),
          absorbs: [ate("17", 160_106, 9, FOE)],
        })[0]!,
      ),
    ).toMatch(/\| absorbed none of your team's damage, no end in the log$/);
    expect(
      text(read({ ...o, absorbs: [ate("17", 160_106, 400)] })[0]!),
    ).toContain("| absorbed under 1k of your team's damage");
  });
});

// the gate (checkShieldOnEnemyLines) holds what may follow the legend
it("整段时间线里:图例是最后一条,后面只有空行和视角说明", () => {
  const { friends, foe } = unitsOf(group());
  const lines = buildMatchTimeline({
    owner: friends[0],
    ownerSpec: "Discipline Priest",
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [],
    dispelSummary: {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      lateCleanseWindows: [],
      ccEfficiency: [],
      missedPurgeWindows: [],
    },
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends,
    enemies: [foe],
    matchStartMs: 0,
    matchEndMs: 200_000,
    isHealer: true,
    criticalWindowSeconds: new Set<number>(),
  } as never).split("\n");
  const at = lines.indexOf(SHIELD_ON_ENEMY_LEGEND[0]!);
  expect(lines.slice(at, at + 5)).toEqual([...SHIELD_ON_ENEMY_LEGEND, ""]);
  expect(lines[at + 5]).toMatch(/^\[PERSPECTIVE: /);
  expect(
    lines.filter((l) => /^1:07\s+\[SHIELD ON ENEMY\]/.test(l)),
  ).toHaveLength(1);
});

describe("盾还在时又按了一次(REFRESH)", () => {
  // codex t4r1 #1: 30k off the first press, 80k off the second
  const twice = (
    secondPress: object[],
    secondCharm = held(11_000, 13_000),
  ) => ({
    casts: [press("1253593", 3_000), ...secondPress],
    foe: [
      ...held(1_000, 4_000),
      aura(UP, "1253593", 3_000, PRIEST, FOE, 100_000),
      free(5_000),
      ...secondCharm,
      aura(
        AGAIN,
        "1253593",
        12_000,
        PRIEST,
        FOE,
        120_000,
        secondCharm.length > 0 ? OURS : THEIRS,
      ),
      free(14_000),
      aura(OFF, "1253593", 20_000, PRIEST, FOE, 40_000, THEIRS),
    ],
    absorbs: [
      ate("1253593", 6_000, 20_000),
      // the hit of the press's own millisecond: the shield before it
      ate("1253593", 12_000, 10_000),
      ate("1253593", 15_000, 80_000),
    ],
  });
  const lines = (o: Parameters<typeof read>[0]) =>
    read(o).map((s) => `${s.atMs} ${text(s).split(" | ")[1]}`);

  it("各算各的吸收和时长", () => {
    expect(lines(twice([press("1253593", 12_000)]))).toEqual([
      "3000 absorbed 30k of your team's damage, lasted 9.0s",
      "12000 absorbed 80k of your team's damage, lasted 8.0s",
    ]);
  });

  it("没有施放的刷新:还是同一个盾", () => {
    expect(lines(twice([]))).toEqual([
      "3000 absorbed 110k of your team's damage, lasted 17s",
    ]);
    // pressed on a friend, by a spell that shields one ally
    expect(
      lines({
        casts: [press("17", 3_000, FOE), press("17", 12_000, MAGE)],
        foe: twice([]).foe.map((a) =>
          a.spellId === "1253593" ? { ...a, spellId: "17" } : a,
        ),
        absorbs: [ate("17", 6_000, 20_000)],
      }),
    ).toEqual(["3000 absorbed 20k of your team's damage, lasted 17s"]);
  });

  it("日志里先看到的是刷新、又没有施放:这面盾早就在,不写", () => {
    const { foe } = twice([]);
    const seenAgain = foe.filter(
      (a) => a.logLine.event !== UP || a.spellId === MC,
    );
    expect(read({ foe: seenAgain })).toEqual([]);
    expect(
      read({ foe: seenAgain, casts: [press("1253593", 12_000)] }),
    ).toHaveLength(1);
  });

  it("心控资格也各算各的:第二次按下时他已经不在心控里,就只有第一行", () => {
    expect(lines(twice([press("1253593", 12_000)], []))).toEqual([
      "3000 absorbed 30k of your team's damage, lasted 9.0s",
    ]);
  });

  it("第一次在心控之前,第二次在心控里:只有第二行", () => {
    const o = twice([press("1253593", 12_000)]);
    expect(
      lines({
        ...o,
        foe: o.foe
          .slice(2)
          .map((a) =>
            a.timestamp === 3_000 ? { ...a, destUnitFlags: THEIRS } : a,
          ),
      }),
    ).toEqual(["12000 absorbed 80k of your team's damage, lasted 8.0s"]);
  });

  it("重按写成同一毫秒的 REMOVED + APPLIED:也是两个盾;没有施放的只是重播", () => {
    const o = twice([press("1253593", 12_000)]);
    const foe = o.foe.flatMap((a) =>
      a.logLine.event === AGAIN
        ? [
            aura(OFF, "1253593", 12_000, PRIEST, FOE, 70_000),
            aura(UP, "1253593", 12_000, PRIEST, FOE, 120_000),
          ]
        : [a],
    );
    // each amount once, 110k in all (codex t4r2 P1-1)
    expect(lines({ ...o, foe })).toEqual([
      "3000 absorbed 30k of your team's damage, lasted 9.0s",
      "12000 absorbed 80k of your team's damage, lasted 8.0s",
    ]);
    expect(lines({ ...o, casts: o.casts.slice(0, 1), foe })).toEqual([
      "3000 absorbed 110k of your team's damage, lasted 17s",
    ]);
  });

  it("第二个 APPLIED、中间没有 REMOVED:前一个说没有结束", () => {
    const o = twice([press("1253593", 12_000)]);
    const foe = o.foe.map((a) =>
      a.logLine.event === AGAIN
        ? aura(UP, "1253593", 12_000, PRIEST, FOE, 120_000)
        : a,
    );
    expect(lines({ ...o, foe })).toEqual([
      "3000 absorbed 30k of your team's damage, no end in the log",
      "12000 absorbed 80k of your team's damage, lasted 8.0s",
    ]);
    // nobody pressed the second one: a new shield all the same
    expect(lines({ ...o, casts: o.casts.slice(0, 1), foe })).toEqual([
      "3000 absorbed 30k of your team's damage, no end in the log",
      "12000 absorbed 80k of your team's damage, lasted 8.0s",
    ]);
  });

  // the ms the two share, for "used up" too: 40k on, 30k + 10k off by then
  it("第二个盾被打光没有,也不算那一毫秒里前一个盾吃掉的", () => {
    const o = twice([press("1253593", 12_000)]);
    const foe = o.foe.flatMap((a) =>
      a.logLine.event === AGAIN
        ? [
            aura(OFF, "1253593", 12_000, PRIEST, FOE, 0),
            aura(UP, "1253593", 12_000, PRIEST, FOE, 80_000),
          ]
        : a.amount === 40_000
          ? [{ ...a, amount: 0 }]
          : [a],
    );
    expect(lines({ ...o, foe })).toEqual([
      "3000 absorbed 30k of your team's damage, lasted 9.0s",
      "12000 absorbed 80k of your team's damage, used up after 8.0s",
    ]);
  });

  it("那一毫秒的伤害也不让第二个盾算「打光」:它自己没有吃到伤害的记录", () => {
    const o = twice([press("1253593", 12_000)]);
    const foe = o.foe.map((a) =>
      a.amount === 40_000 ? { ...a, amount: 0 } : a,
    );
    expect(lines({ ...o, foe, absorbs: o.absorbs.slice(0, 2) })[1]).toBe(
      lines({ ...o, foe, absorbs: [] })[1],
    );
  });

  it("一下施放够得着两行:算最近的那一行", () => {
    const o = twice([press("1253593", 12_000)]);
    const next = aura(AGAIN, "1253593", 12_900, PRIEST, FOE, 100_000);
    expect(lines({ ...o, foe: [...o.foe, next] })).toEqual([
      "3000 absorbed 30k of your team's damage, lasted 9.0s",
      "12000 absorbed 80k of your team's damage, lasted 8.0s",
    ]);
  });

  // codex t4r2 P1-2: one reading of "whose press", for the cut and the line
  it("施放行晚于刷新:150 毫秒内算这一下,151 就是没有施放的刷新,吸收一点不丢", () => {
    expect(lines(twice([press("1253593", 12_150)]))).toHaveLength(2);
    expect(lines(twice([press("1253593", 12_151)]))).toEqual([
      "3000 absorbed 110k of your team's damage, lasted 17s",
    ]);
  });
});

describe("心控结束的那一毫秒", () => {
  const at = (rows: object[]) => {
    const u = makeUnit(FOE, {
      name: "Foe",
      auraEvents: rows,
    } as never) as unknown as ICombatUnit;
    return u;
  };
  const shield = (flags: number) =>
    aura(UP, "17", 3_000, PRIEST, FOE, 9, flags);
  const on = aura(UP, MC, 1_000, PRIEST, FOE);
  // the rows are numbered as they are built: cast, removal, shield
  const at3 = press("17", 3_000, FOE);
  const off = aura(OFF, MC, 3_000, PRIEST, FOE);

  it.each([
    ["还标着己方控制(full280 0x11111)", 0x11111, 1],
    ["还标着己方控制(fresh139 0x1112)", 0x1112, 1],
    ["已经恢复敌对(0x548)", 0x548, 0],
  ])("按下、心控移除、盾上身,盾那一行%s", (_n, flags, lines) => {
    expect(read({ foe: [on, off, shield(flags)], casts: [at3] })).toHaveLength(
      lines,
    );
  });

  it("移除早 1 毫秒、盾那一行仍受控:算(两局真实对局 98.727 / 98.728);早 2 毫秒不算", () => {
    for (const [ms, lines] of [
      [2_999, 1],
      [2_998, 0],
    ] as const)
      expect(
        read({
          foe: [on, { ...off, timestamp: ms }, shield(OURS)],
          casts: [press("17", 2_998, FOE)],
        }),
      ).toHaveLength(lines);
  });

  // codex t4r2 P2-1: only the flag left says it was ours
  // codex t4r3 P1-2: in one ms, the log's line order
  describe("同一毫秒里看日志的行序", () => {
    type Row = { logLine: { event: LogEvent } };
    /** The rows as logged in this order. */
    const inOrder = (rows: Row[]) =>
      rows.map((r, i) => ({ ...r, logLine: { ...r.logLine, lineIndex: i } }));
    const noLines = (rows: Row[]) =>
      rows.map((r) => ({
        ...r,
        logLine: { ...r.logLine, lineIndex: undefined },
      }));
    const when = (rows: Row[]) => {
      const isCast = (r: Row) =>
        r.logLine.event === LogEvent.SPELL_CAST_SUCCESS;
      return read({
        casts: rows.filter(isCast),
        foe: rows.filter((r) => !isCast(r)) as unknown as Aura[],
      }).map((s) => s.charm.at);
    };
    // Temporal Anomaly: cast at 2 s, the shield at 3 s
    const cast = (id: string, ms: number, at?: string) =>
      press(id, ms, at) as Row;
    const orb = cast("373861", 2_000);
    const orbShield = aura(UP, "373862", 3_000, PRIEST, FOE, 9);
    const mc = (event: LogEvent, ms: number) => aura(event, MC, ms, MAGE, FOE);

    it("心控在按键那一行之前:按下时;之后:落地时;没有行号:只说落地时", () => {
      const before = [mc(UP, 2_000), orb, orbShield];
      expect(when(inOrder(before))).toEqual(["press"]);
      expect(when(inOrder([orb, mc(UP, 2_000), orbShield]))).toEqual([
        "landing",
      ]);
      expect(when(noLines(before))).toEqual(["landing"]);
    });

    it("心控的移除在按键那一行之后:按下时还在;之前:不写", () => {
      const on = mc(UP, 1_000);
      const at3 = cast("1253593", 3_000);
      const shield = aura(UP, "1253593", 3_001, PRIEST, FOE, 9);
      const after = [on, at3, mc(OFF, 3_000), shield];
      expect(when(inOrder(after))).toEqual(["press"]);
      expect(when(inOrder([on, mc(OFF, 3_000), at3, shield]))).toEqual([]);
      expect(when(noLines(after))).toEqual([]);
    });

    it("点到他的也一样:按下以后才心控的不写", () => {
      const at = cast("17", 3_000, FOE);
      const shield = aura(UP, "17", 3_001, PRIEST, FOE, 9);
      expect(when(inOrder([mc(UP, 3_000), at, shield]))).toEqual(["press"]);
      expect(when(inOrder([at, mc(UP, 3_000), shield]))).toEqual([]);
    });

    it("施法行晚于盾那一行(同一毫秒也算):盾那一行之前上的心控算按下时", () => {
      const shield = aura(UP, "17", 3_000, PRIEST, FOE, 9);
      for (const castMs of [3_000, 3_150])
        expect(
          when(inOrder([mc(UP, 3_000), shield, cast("17", castMs, FOE)])),
        ).toEqual(["press"]);
    });

    // codex t4r4 P1-1
    it.each([
      ["时空屏障", "1291636"],
      ["虚空之盾", "1253593"],
      ["点到他的", "17"],
    ])("%s 的施法行晚于盾那一行、心控在盾之前就移除了:不写", (_n, id) => {
      const shield = aura(UP, id, 2_000, PRIEST, FOE, 9);
      for (const castMs of [2_000, 2_001, 2_150]) {
        const rows = [mc(UP, 1_000), mc(OFF, 2_000), shield];
        const late = inOrder([...rows, cast(id, castMs, FOE)]);
        expect(when(late)).toEqual([]);
        // the removal's own line number missing: no order, no claim either
        expect(
          when([late[0]!, ...noLines([late[1]!]), ...late.slice(2)]),
        ).toEqual([]);
        // held through the shield's row: the late cast row changes nothing
        const through = [rows[0]!, shield, cast(id, castMs, FOE)];
        expect(when(inOrder([...through, mc(OFF, 4_000)]))).toEqual(["press"]);
      }
    });

    it("神圣壁垒:按键的行号跟着载体光环走", () => {
      const at = cast("432459", 3_000, FOE);
      const rest = [
        aura(UP, "432496", 3_010, PRIEST, FOE),
        aura(UP, "432607", 9_000, PRIEST, FOE, 50_000),
      ];
      expect(when(inOrder([mc(UP, 3_000), at, ...rest]))).toEqual(["press"]);
      expect(when(inOrder([at, mc(UP, 3_000), ...rest]))).toEqual([]);
    });
  });

  it("按下时心控已经移除的:不写;没有按键的也不写", () => {
    const barrier = (castMs: number) =>
      read({
        foe: [
          on,
          { ...off, timestamp: 2_999 },
          { ...shield(OURS), spellId: "1291636" },
        ],
        casts: [press("1291636", castMs, FOE)],
      });
    expect(barrier(3_000)).toEqual([]);
    expect(barrier(2_998)).toHaveLength(1);
    expect(read({ foe: [on, off, shield(OURS)] })).toEqual([]);
  });

  it("没有按键的盾:上身时心控还没移除才写", () => {
    const o = jump();
    const [mc, , ...rest] = o.foe;
    expect(
      read({ ...o, foe: [mc!, aura(OFF, MC, 61_338, PRIEST, FOE), ...rest] }),
    ).toEqual([]);
  });

  it("另一个人的心控移除了:按下时的这一个还在", () => {
    const other = [aura(UP, MC, 500, MAGE, FOE), aura(OFF, MC, 900, MAGE, FOE)];
    expect(
      read({
        foe: [...other, on, aura(OFF, MC, 1_500, MAGE, FOE), shield(OURS)],
        casts: [press("17", 2_998, FOE)],
      })[0]!.charm,
    ).toMatchObject({ casterId: PRIEST, at: "press" });
  });

  it("没有按键的盾:另一个人的心控移除了,这一个还在", () => {
    const o = jump();
    const other = aura(OFF, MC, 60_000, MAGE, FOE);
    expect(read({ ...o, foe: [...o.foe, other] })[0]!.charm).toMatchObject({
      casterId: PRIEST,
      at: "landing",
    });
  });

  it("上身比心控早一行:那一行还不是受控的,不算;不是他身上的心控也不算", () => {
    const late = aura(UP, MC, 3_000, PRIEST, FOE);
    const row = shield(OURS);
    expect(charmHolderAt(at([row, late]), row as never)).toBeUndefined();
    expect(charmHolderAt(at([late, row]), row as never)).toEqual({
      charm: late,
      at: "landing",
    });
    const mages = { ...on, destUnitId: MAGE };
    expect(charmHolderAt(at([mages, row]), row as never)).toBeUndefined();
  });
});

describe("群体盾点了主目标(Temporal Barrier 1291636)", () => {
  const barrier = (target: string) => ({
    casts: [press("1291636", 5_000, target)],
    foe: [
      ...held(3_000, 9_000),
      aura(UP, "1291636", 5_010, PRIEST, FOE, 50_000),
      free(10_000),
    ],
    priest: [aura(UP, "1291636", 5_010, PRIEST, PRIEST, 50_000)],
    mage: [aura(UP, "1291636", 5_020, PRIEST, MAGE, 50_000)],
  });
  it.each([
    [
      "队友",
      MAGE,
      "group shield, pressed on Mage: it also landed on its caster;",
    ],
    [
      "自己",
      PRIEST,
      "group shield, pressed on Priest: it also landed on 1 teammate;",
    ],
    [
      "这个敌人",
      FOE,
      "group shield, pressed on them: it also landed on its caster and 1 teammate;",
    ],
    [
      "别的单位",
      PET,
      "group shield, pressed on another unit: it also landed on its caster and 1 teammate;",
    ],
    [
      "没选",
      NOBODY,
      "group shield, no target chosen: it also landed on its caster and 1 teammate;",
    ],
  ])("点的是%s", (_n, target, words) => {
    expect(text(read(barrier(target))[0]!)).toContain(
      `${words} Priest's Mind Control was on them when the shield was pressed`,
    );
  });

  it("单体盾按在队友身上:不是这个敌人的按键", () => {
    const o = aimed();
    const [on, , ...rest] = o.foe;
    const foe = [on!, aura(OFF, MC, 160_000, PRIEST, FOE), ...rest];
    expect(
      text(read({ foe, casts: [press("17", 159_835, MAGE)] })[0]!),
    ).toMatch(/^no press of its own in the log;/);
  });
});

// A press puts the carrier 432496 on its target; it lays the shield again
// every 2 s (`allyShieldCarrierSpansMs`), out of reach of the cast row.
describe("神圣壁垒:施放 432459,身上的 432496 每 2 秒再上一次盾 432607", () => {
  const bulwark = (charmMs: number) =>
    read({
      casts: [press("432459", 3_000, FOE)],
      foe: [
        aura(UP, MC, charmMs, PRIEST, FOE),
        aura(UP, "432496", 3_010, PRIEST, FOE),
        aura(UP, "432607", 9_000, PRIEST, FOE, 50_000),
        aura(OFF, "432607", 10_900, PRIEST, FOE, 20_000),
      ],
      absorbs: [ate("432607", 10_000, 30_000)],
    });

  it("后面几次也是点到他的那一下", () => {
    expect(bulwark(1_000).map(text)).toEqual([
      "pressed while Priest's Mind Control was on them | absorbed 30k of your team's damage, lasted 1.9s",
    ]);
  });

  it("那一下按在心控之前:不写", () => {
    expect(bulwark(5_000)).toEqual([]);
  });
});

describe("时空畸体:施放 373861,盾 373862", () => {
  // the pair of a logged round (cast 23:07:43.099, its aura 2 ms on, 13,976)
  const orb = (lagMs: number, casts = [press("373861", 5_000)]) => ({
    casts,
    foe: [
      ...held(1_000, 12_000),
      aura(UP, "373862", 5_000 + lagMs, PRIEST, FOE, 13_976),
      free(13_000),
    ],
    priest: [aura(UP, "373862", 5_002, PRIEST, PRIEST, 13_976)],
  });
  it("球飞过来才上身,施放后 4 秒内都算这一下的", () => {
    for (const lag of [2, 3_900])
      expect(text(read(orb(lag))[0]!)).toMatch(
        /^no target chosen: it also landed on its caster; Priest's Mind Control was on them when the shield was pressed \|/,
      );
  });
  // codex t4r2 P1-2: two orbs, the second's REFRESH up to 4 s after its cast
  const twoOrbs = (lagMs: number, more: Aura[] = []) => ({
    casts: [press("373861", 1_000), press("373861", 16_000)],
    foe: [
      ...held(500, 25_000),
      aura(UP, "373862", 4_900, PRIEST, FOE, 9_000),
      aura(AGAIN, "373862", 16_000 + lagMs, PRIEST, FOE, 9_000),
      ...more,
      aura(OFF, "373862", 22_900, PRIEST, FOE, 1_000),
      free(26_000),
    ],
    absorbs: [ate("373862", 10_000, 3_000), ate("373862", 21_000, 8_000)],
  });
  const ateBy = (o: Parameters<typeof read>[0]) =>
    read(o).map((s) => s.absorbedOwnTeam);
  it.each([2, 1_500, 1_501, 3_000, 4_000])(
    "第二个球晚 %i 毫秒刷新它:另算一个盾",
    (lag) => expect(ateBy(twoOrbs(lag))).toEqual([3_000, 8_000]),
  );
  it("晚过 4 秒的刷新不是这个球的;一个球刷新两次还是一个盾", () => {
    expect(ateBy(twoOrbs(4_001))).toEqual([11_000]);
    expect(
      ateBy(twoOrbs(500, [aura(AGAIN, "373862", 18_000, PRIEST, FOE, 9_000)])),
    ).toEqual([3_000, 8_000]);
  });
  it("球的盾写成同一毫秒的 REMOVED + APPLIED:也另算一个", () => {
    const o = twoOrbs(2_000);
    const foe = o.foe.flatMap((a) =>
      a.logLine.event === AGAIN
        ? [
            aura(OFF, "373862", 18_000, PRIEST, FOE, 6_000),
            aura(UP, "373862", 18_000, PRIEST, FOE, 9_000),
          ]
        : [a],
    );
    expect(ateBy({ ...o, foe })).toEqual([3_000, 8_000]);
  });

  it("按下以后才心控的:写落到他身上时;心控在落地前已经结束的:不写", () => {
    const at = (from: number, to: number) => ({
      ...orb(2_000),
      foe: [
        ...held(from, to),
        aura(UP, "373862", 7_000, PRIEST, FOE, 13_976),
        free(13_000),
      ],
    });
    expect(text(read(at(6_000, 12_000))[0]!)).toMatch(
      /; Priest's Mind Control was on them when it landed \|/,
    );
    expect(read(at(1_000, 6_000))).toEqual([]);
    expect(read(at(6_000, 7_000))).toEqual([]); // removed a row before it
  });

  it("只有 DB2 的关系、日志里没有这一下施放:不写", () => {
    expect(read(orb(2, []))).toEqual([]);
    expect(read(orb(4_100))).toEqual([]);
  });
});

describe("日志形态矩阵", () => {
  const units = (o: ReturnType<typeof group>) =>
    [
      makeUnit(PRIEST, { name: "Priest", spellCastEvents: o.casts } as never),
      makeUnit(MAGE, { name: "Mage", auraEvents: o.mage } as never),
      makeUnit(FOE, {
        name: "Foe",
        reaction: CombatUnitReaction.Hostile,
        auraEvents: [...o.foe].sort((a, b) => a.timestamp - b.timestamp),
        absorbsIn: o.absorbs,
      } as never),
    ] as unknown as ICombatUnit[];
  const under = (shape?: LogShape) => {
    const u = shape ? shape.apply(units(group())) : units(group());
    return shieldsOnCharmedEnemies(u.slice(0, 2), [u[2]!], 400_000).map(text);
  };

  const isLateCast = (s: LogShape) => s.name.startsWith("castRowLag");
  it.each(
    NEUTRAL_SHAPES.filter((s) => !isLateCast(s)).map(
      (s) => [s.name, s] as const,
    ),
  )("%s:同一行", (_n, shape) => expect(under(shape)).toEqual(under()));

  // here the removal stands before the shield: with the cast row after both,
  // nothing shows that the control still held at the press (codex t4r4 P1-1)
  it("施法行晚到:看不出按下时还在心控,不写", () => {
    expect(under(NEUTRAL_SHAPES.find(isLateCast))).toEqual([]);
  });

  it("丢了心控的 REMOVED:标记变回来就不再算心控;丢了盾的:说没有结束", () => {
    expect(under(lostRemoved(["605"]))).toEqual(under());
    expect(under(lostRemoved(["1253593"]))[0]).toMatch(
      /absorbed 128k of your team's damage, no end in the log$/,
    );
  });
});

describe("哪些光环算盾技能(DB2)", () => {
  it.each([
    "17",
    "1253593",
    "1300008",
    "1300009",
    "116849",
    "432607",
    "1291636",
    "373862",
  ])("%s 算", (id) => expect(isShieldSpellAura(id)).toBe(true));
  it.each([
    ["1239002", "随神圣震击"],
    ["414407", "无冷却的触发"],
    ["47753", "治疗暴击的触发"],
    ["1246768", "随愈合祷言"],
    ["1260681", "随氤氲之雾"],
    ["366155", "带治疗"],
    ["740", "带治疗"],
    ["357170", "只推迟伤害"],
    ["1245369", "同名的施放没有冷却"],
    ["1", "不是盾"],
    ["414019", "吃在攻击者身上"],
    ["443113", "没有施放连着它"],
    ["454863", "没有施放连着它"],
    ["10060", "有冷却的增益,不吸收"],
  ])("%s 不算:%s", (id) => expect(isShieldSpellAura(id)).toBe(false));
});

it("DB2 的同名关系只取职业技能、只取同名的", () => {
  expect(castsNominatingAuraByName("373862")).toEqual(["373861"]);
  expect(castsNominatingAuraByName("1255200")).toEqual([]); // a trinket
  expect(castsNominatingAuraByName("378760")).toEqual([]); // a talent's
});
