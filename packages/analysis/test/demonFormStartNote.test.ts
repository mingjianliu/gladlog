/**
 * FIX-META-CC (user ruling B, 2026-12-26): a control logged IMMUNE on a Demon
 * Hunter whose Metamorphosis / Void Metamorphosis press put the form up less
 * than a second before carries a note — a possible explanation, never a cause
 * — on `[CC NOT LANDED]` and the cast line on an enemy, and as the last item of
 * the list on our own Demon Hunter's `[CC AVOIDED?]` (`demonFormOwnSide`).
 *
 * Every timeline is built by hand; the ones named after an archive copy its
 * instants, spell ids and rows (no player data).
 */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import { demonFormBegunBefore } from "../src/utils/demonFormStart";
import {
  DR_RESET_CUTOVER_EPOCH_MS,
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
const { SPELL_AURA_APPLIED, SPELL_AURA_REMOVED, SPELL_AURA_REFRESH } = LogEvent;
const [HAVOC_FORM, LANDING, VOID_FORM, STACKS, VENGEANCE_FORM, EYE_BEAM] = [
  "162264",
  "200166",
  "1217607",
  "1225789",
  "187827",
  "198013",
];
const GLIMPSE = "354610";
const MOONFIRE = "8921";
const CYCLONE: [string, string] = ["33786", "Cyclone"];
const FEAR: [string, string] = ["5782", "Fear"];

type Side = "theirs" | "ours";
/** one row on the Demon Hunter: [ms, event, spell id] */
type FormRow = [number, LogEvent | "CAST", string];
const havoc = (upMs: number, landMs = upMs + 945): FormRow[] => [
  [upMs, SPELL_AURA_APPLIED, HAVOC_FORM],
  [landMs, "CAST", LANDING],
];
const devourer = (upMs: number): FormRow[] => [
  [upMs, SPELL_AURA_REMOVED, STACKS],
  [upMs, SPELL_AURA_APPLIED, VOID_FORM],
];

interface Case {
  side: Side;
  form: FormRow[];
  /** the refused control's ms, id and name */
  at: number;
  control?: [string, string];
  missType?: string | null;
  /** the press is on the caster's cooldown ledger (their side only) */
  castLine?: boolean;
  /** an aura on the Demon Hunter: [id, from ms, to ms] */
  aura?: [string, number, number];
  /** landed controls on the Demon Hunter: [id, from ms, to ms] */
  landed?: Array<[string, number, number]>;
  /** the control was refused by the Demon Hunter's teammate */
  onMate?: boolean;
  spec?: CombatUnitSpec;
  /** the log's line numbers: the first form row, the refused control, and a
   * refused damage row of the control's own millisecond */
  order?: { form: number; control?: number; damage?: number };
  /** the same control was refused once before, at this ms */
  earlier?: number;
  /** a Moonfire cast and refused at this ms, on a cast line of its own */
  moonfire?: number;
  /** a second row of the refused control, right behind it: another id */
  effectRow?: string;
  /** every refused row of the press, in the place of the one row at `at`
   * (the press's own ms then): [id, name, ms, on the teammate] */
  parts?: Array<[string, string, number, "mate"?]>;
  /** who cast the landing row, when not the Demon Hunter */
  landingBy?: string;
}
function build(o: Case) {
  const [id, name] = o.control ?? CYCLONE;
  const [dhId, mateId, casterId] =
    o.side === "theirs" ? ["E1", "E2", "P1"] : ["P1", "P2", "E1"];
  const rows = o.form.map(([ms, event, spell]) =>
    event === "CAST"
      ? makeSpellCastEvent(spell, T0 + ms, dhId!, dhId!, dhId!, dhId!)
      : makeAuraEvent(event, spell, T0 + ms, dhId, dhId, "BUFF"),
  );
  // (the rows above took consecutive line numbers, in their order)
  if (o.order)
    rows.forEach((row, i) => (row.logLine.lineIndex = o.order!.form + i));
  if (o.landingBy)
    for (const row of rows)
      if (row.spellId === LANDING) row.srcUnitId = o.landingBy;
  const extra = [
    ...(o.aura
      ? [
          makeAuraEvent(
            SPELL_AURA_APPLIED,
            o.aura[0],
            T0 + o.aura[1],
            dhId,
            dhId,
            "BUFF",
          ),
          makeAuraEvent(
            SPELL_AURA_REMOVED,
            o.aura[0],
            T0 + o.aura[2],
            dhId,
            dhId,
            "BUFF",
          ),
        ]
      : []),
    ...(o.landed ?? []).flatMap(([a, from, to]) => [
      makeAuraEvent(SPELL_AURA_APPLIED, a, T0 + from, casterId, dhId),
      makeAuraEvent(SPELL_AURA_REMOVED, a, T0 + to, casterId, dhId),
    ]),
  ];
  // the caster's name is its id here, as for the units
  for (const r of [...rows, ...extra]) r.srcUnitName = r.srcUnitId;
  const target = o.onMate ? mateId : dhId;
  const press = makeSpellCastEvent(
    id,
    T0 + o.at,
    target,
    target,
    casterId!,
    casterId!,
  );
  const misses =
    o.missType === null
      ? []
      : [
          {
            spellId: id,
            spellName: name,
            srcUnitId: casterId,
            srcUnitName: casterId,
            destUnitId: target,
            destUnitName: target,
            missType: o.missType ?? "IMMUNE",
            timestamp: T0 + o.at,
            logLine: {
              event: LogEvent.SPELL_MISSED,
              timestamp: T0 + o.at,
              lineIndex: o.order ? o.order.control : 1e9,
            },
          },
          ...(o.order?.damage === undefined
            ? []
            : [
                {
                  spellId: "589",
                  spellName: "Shadow Word: Pain",
                  srcUnitId: casterId,
                  srcUnitName: casterId,
                  destUnitId: target,
                  destUnitName: target,
                  missType: "IMMUNE",
                  timestamp: T0 + o.at,
                  logLine: {
                    event: LogEvent.SPELL_MISSED,
                    timestamp: T0 + o.at,
                    lineIndex: o.order.damage,
                  },
                },
              ]),
        ];
  if (o.earlier !== undefined)
    misses.unshift({
      ...misses[0]!,
      timestamp: T0 + o.earlier,
      logLine: { ...misses[0]!.logLine, timestamp: T0 + o.earlier },
    });
  if (o.effectRow)
    misses.push({
      ...misses[0]!,
      spellId: o.effectRow,
      logLine: { ...misses[0]!.logLine, lineIndex: 1e9 + 1 },
    });
  if (o.parts)
    misses.splice(
      0,
      misses.length,
      ...o.parts.map(([spellId, spellName, ms, mate], i) => ({
        ...misses[0]!,
        spellId,
        spellName,
        destUnitId: mate ? mateId : dhId,
        destUnitName: mate ? mateId : dhId,
        timestamp: T0 + ms,
        logLine: {
          event: LogEvent.SPELL_MISSED,
          timestamp: T0 + ms,
          lineIndex: 1e9 + i,
        },
      })),
    );
  const moonfire =
    o.moonfire === undefined
      ? undefined
      : makeSpellCastEvent(
          MOONFIRE,
          T0 + o.moonfire,
          target,
          target,
          casterId!,
          casterId!,
        );
  if (moonfire)
    misses.unshift({
      ...misses[0]!,
      spellId: MOONFIRE,
      spellName: "Moonfire",
      timestamp: T0 + o.moonfire!,
      logLine: { ...misses[0]!.logLine, timestamp: T0 + o.moonfire! },
    });
  const isDh = (r: { logLine?: { event: string } }) =>
    r.logLine?.event === LogEvent.SPELL_CAST_SUCCESS;
  const unit = (uid: string): ICombatUnit => {
    const friendly = uid.startsWith("P");
    const u = makeUnit(uid, {
      name: uid,
      reaction: friendly
        ? CombatUnitReaction.Friendly
        : CombatUnitReaction.Hostile,
      class: uid === dhId ? CombatUnitClass.DemonHunter : CombatUnitClass.None,
      spec:
        uid === dhId
          ? (o.spec ??
            (o.form.some((f) => f[2] === VOID_FORM)
              ? CombatUnitSpec.DemonHunter_Devourer
              : CombatUnitSpec.DemonHunter_Havoc))
          : uid === casterId
            ? CombatUnitSpec.Druid_Balance
            : CombatUnitSpec.Shaman_Restoration,
      auraEvents:
        uid === dhId
          ? [...rows.filter((r) => !isDh(r as never)), ...extra].sort(
              (a, b) => a.timestamp - b.timestamp,
            )
          : [],
      spellCastEvents:
        uid === dhId
          ? rows.filter((r) => isDh(r as never))
          : uid === casterId
            ? [...(moonfire ? [moonfire] : []), press]
            : [],
    });
    const w = u as unknown as { missesIn: unknown[]; missesOut: unknown[] };
    w.missesIn = misses.filter((m) => m.destUnitId === uid);
    w.missesOut = misses.filter((m) => m.srcUnitId === uid);
    return u;
  };
  const friends = ["P1", "P2"].map(unit);
  const enemies = ["E1", "E2"].map(unit);
  const all = [...friends, ...enemies];
  const combat = {
    startTime: T0,
    endTime: T0 + 200_000,
    startInfo: { zoneId: "1672" },
    units: Object.fromEntries(all.map((u) => [u.id, u])),
  };
  const dispel = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  } as never;
  const text = buildMatchTimeline({
    owner: friends[0],
    ownerSpec: "Balance Druid",
    friends,
    enemies,
    allUnits: all,
    playerIdMap: new Map([
      ["P1", 1],
      ["P2", 2],
    ]),
    enemyIdMap: new Map([
      ["E1", 4],
      ["E2", 5],
    ]),
    matchStartMs: T0,
    matchEndMs: T0 + 200_000,
    isHealer: false,
    ownerCDs: [
      ...(o.castLine ? [[id, name, o.at] as const] : []),
      ...(moonfire ? [[MOONFIRE, "Moonfire", o.moonfire!] as const] : []),
    ].map(([spellId, spellName, ms]) => ({
      spellId,
      spellName,
      tag: "CC",
      cooldownSeconds: 30,
      maxChargesDetected: 1,
      casts: [{ timeSeconds: ms / 1000, targetName: target }],
      availableWindows: [],
      neverUsed: false,
    })),
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: friends.map((f) =>
      analyzePlayerCCAndTrinket(f, enemies, combat as never),
    ),
    enemyCCSummaries: [],
    dispelSummary: dispel,
    enemyDispelSummary: dispel,
    pressureWindows: [],
    healingGaps: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    criticalWindowSeconds: new Set(),
    outgoingCCChains:
      o.side === "theirs" && o.landed
        ? [
            {
              targetName: "E1",
              targetSpec: "Havoc Demon Hunter",
              applications: o.landed.map(([a, from, to], i) => ({
                atSeconds: from / 1000,
                durationSeconds: (to - from) / 1000,
                spellId: a,
                spellName: "Prior",
                casterName: "P1",
                casterSpec: "Balance Druid",
                drInfo: {
                  category: getDRCategory(a),
                  level: i === 0 ? "Full" : "50%",
                  sequenceIndex: i,
                },
              })),
            },
          ]
        : [],
  } as never);
  const dh = all.find((u) => u.id === dhId)!;
  return {
    text,
    form: misses[0] && demonFormBegunBefore(dh, misses[0] as never),
  };
}
const timeline = (o: Case): string => build(o).text;

/** the refused control's line, whole */
const refusal = (t: string): string => {
  const l = t
    .split("\n")
    .filter((x) =>
      /^\s*\d+:\d\d\s+(?:\[CC NOT LANDED\]|\[CC AVOIDED\?\]|\[YOU\] \[CC\])/.test(
        x,
      ),
    );
  expect(l).toHaveLength(1);
  return l[0]!;
};
const mentions = (t: string) =>
  t.split("\n").filter((l) => l.includes("brief immunity as"));

const NOTE = {
  havoc: ". The brief immunity as Metamorphosis began may explain this.",
};
const DISORIENTED: Array<[string, number, number]> = [
  ["5246", 45_000, 48_000],
  ["8122", 55_000, 57_000],
];

describe("真实样例的时刻与行(构造事件):两个方向", () => {
  it("full188 第 1 局 0:19:敌方浩劫,旋风 → 加说明", () => {
    const t = timeline({
      side: "theirs",
      form: [
        [18_638, SPELL_AURA_REMOVED, HAVOC_FORM],
        ...havoc(18_638, 19_583),
      ],
      at: 19_062,
    });
    expect(refusal(t)).toBe(
      `0:19  [CC NOT LANDED]   4(HDHunter) ← Cyclone (by 1(BDruid)) — logged IMMUNE${NOTE.havoc}`,
    );
  });

  it("full377 第 1 局 1:45:敌方噬灭,施法行与 [CC NOT LANDED] 都加", () => {
    const o = {
      side: "theirs" as const,
      form: devourer(104_965),
      at: 105_324,
      spec: CombatUnitSpec.DemonHunter_Devourer,
    };
    expect(refusal(timeline(o))).toMatch(
      /— logged IMMUNE\. The brief immunity as Void Metamorphosis began may explain this\.$/,
    );
    expect(refusal(timeline({ ...o, castLine: true }))).toContain(
      "[IMMUNE] [the brief immunity as Void Metamorphosis began may explain this]",
    );
  });

  it("full380 第 6 局 0:28:敌方浩劫,Glimpse 原文不动,说明另起短句", () => {
    const t = timeline({
      side: "theirs",
      form: havoc(27_882, 28_857),
      at: 28_247,
      control: FEAR,
      aura: [GLIMPSE, 27_880, 28_900],
    });
    expect(refusal(t)).toMatch(
      /— logged IMMUNE \(Glimpse was up\)\. The brief immunity as Metamorphosis began may also explain this\.$/,
    );
  });
});

/** FIX-CCENEMY reads the DR family off the failed effect: it takes a cause off
 * one of these lines and puts one on the other; the note's wording follows. */
describe("递减原因按失败效果定,短句的 also 跟着它", () => {
  const CHASTISE: [string, string] = ["88625", "Holy Word: Chastise"];
  const [CHASTISE_STUN, HAMMER, STORM_BOLT] = ["200200", "853", "132169"];
  const [CHASTISE_INCAP, HEX] = ["200196", "51514"];
  const of = (landed: [string, string], effectRow?: string) => {
    const o: Case = {
      side: "theirs",
      form: havoc(59_700),
      at: 60_000,
      control: CHASTISE,
      effectRow,
      landed: [
        [landed[0], 45_000, 48_000],
        [landed[1], 51_000, 53_000],
      ],
    };
    const tail = (t: string) => refusal(t).split("— logged ")[1];
    for (const castLine of [false, true])
      expect(mentions(timeline({ ...o, castLine }))).toHaveLength(2);
    const bare = timeline({ ...o, form: [] });
    expect(mentions(bare)).toHaveLength(0);
    return [tail(bare), tail(timeline(o))];
  };

  it("只有施放编号那一行:原因撤回,写 may", () => {
    expect(of([HEX, CHASTISE_INCAP])).toEqual([
      "IMMUNE",
      "IMMUNE. The brief immunity as Metamorphosis began may explain this.",
    ]);
  });

  it("后面跟着昏迷效果那一行:原因新增,写 may also", () => {
    expect(of([HAMMER, STORM_BOLT], CHASTISE_STUN)).toEqual([
      "IMMUNE (DR: Stun Immune)",
      "IMMUNE (DR: Stun Immune). The brief immunity as Metamorphosis began may also explain this.",
    ]);
  });
});

describe("我方恶魔猎手:同一判定,[CC AVOIDED?] 行列举,变形排最后", () => {
  it.each([
    [
      "full344 第 6 局 2:23:浩劫,旋风",
      {
        form: [
          [140_860, SPELL_AURA_REMOVED, HAVOC_FORM],
          ...havoc(143_412, 144_349),
        ],
        at: 143_855,
      },
      "Metamorphosis",
      "2:23  [CC AVOIDED?]   1(HDHunter): Cyclone (by 4(BDruid)) logged IMMUNE. Possible explanations include brief immunity at the start of Metamorphosis",
    ],
    [
      "full314 第 3 局 1:25:噬灭,有递减",
      {
        form: devourer(85_545),
        at: 85_618,
        control: ["5484", "Howl of Terror"],
        landed: DISORIENTED.map(([a, f, u]) => [a, f + 15_000, u + 15_000]),
        spec: CombatUnitSpec.DemonHunter_Devourer,
      },
      "Void Metamorphosis",
      "1:25  [CC AVOIDED?]   1(DDHunter): Howl of Terror (by 4(BDruid)) logged IMMUNE. Possible explanations include DR: Disorient Immune and brief immunity at the start of Void Metamorphosis",
    ],
    [
      "full236 第 6 局 0:28:浩劫,Glimpse",
      {
        form: havoc(27_890, 28_871),
        at: 28_251,
        control: FEAR,
        aura: [GLIMPSE, 27_880, 28_900],
      },
      "Metamorphosis",
      "0:28  [CC AVOIDED?]   1(HDHunter): Fear (by 4(BDruid)) logged IMMUNE; Glimpse (own) active. Possible explanations include brief immunity at the start of Metamorphosis",
    ],
  ] as Array<[string, Omit<Case, "side">, string, string]>)(
    "%s",
    (_name, o, form, line) => {
      const b = build({ side: "ours", ...o });
      expect(b.form).toBe(form);
      expect(refusal(b.text)).toBe(line);
    },
  );
});

describe("反例:不加说明", () => {
  const side = "theirs";
  const AT = 60_500;
  const none = (o: Partial<Parameters<typeof timeline>[0]>) => {
    const t = timeline({ side, form: havoc(60_000), at: AT, ...o });
    expect(mentions(t)).toEqual([]);
    return t;
  };

  it("正对照:同一构造、浩劫主动变形 → 有说明", () => {
    expect(
      mentions(timeline({ side, form: havoc(60_000), at: AT })),
    ).not.toEqual([]);
  });

  it("同一秒两次被免疫夹着变形上身:只印一行,看先记录的那一次", () => {
    // 60.700 meets the form, but the line of 1:00 is the row of 60.100
    const before = none({ form: havoc(60_300), at: 60_700, earlier: 60_100 });
    expect(refusal(before)).toMatch(/logged IMMUNE$/);
    // the other way round: the first row meets it, the second is too late
    const after = timeline({
      side,
      form: havoc(59_600),
      at: 60_700,
      earlier: 60_100,
    });
    expect(refusal(after)).toContain(NOTE.havoc);
  });

  it("先记录的那一次是别的施法行上那次免疫的重复行:单列行看下一次", () => {
    // 60.100 is 50 ms behind the Moonfire's refusal, which has its own line
    const o = { moonfire: 60_050, earlier: 60_100, at: 60_700, side } as const;
    const lines = (t: string, tag: string) =>
      t.split("\n").filter((l) => /^\s*1:00/.test(l) && l.includes(tag));
    const after = timeline({ ...o, form: havoc(60_300) });
    expect(lines(after, "Moonfire")[0]).toMatch(/\[IMMUNE\]/);
    expect(lines(after, "[CC NOT LANDED]")).toEqual([
      expect.stringContaining(NOTE.havoc),
    ]);
    // the other way round: 60.100 met the form, 60.700 is too late
    const before = timeline({ ...o, form: havoc(59_600) });
    expect(lines(before, "[CC NOT LANDED]")).toEqual([
      expect.stringMatching(/logged IMMUNE$/),
    ]);
  });

  it("复仇变形 187827", () => {
    none({
      form: [
        [60_000, SPELL_AURA_APPLIED, VENGEANCE_FORM],
        [60_900, "CAST", LANDING],
      ],
    });
  });

  it("浩劫变形之后没有落地行(天赋触发,或跳跃中断)", () => {
    none({ form: [[60_000, SPELL_AURA_APPLIED, HAVOC_FORM]] });
    none({
      form: [
        [59_900, "CAST", EYE_BEAM],
        [60_000, SPELL_AURA_APPLIED, HAVOC_FORM],
      ],
    });
  });

  it("变形光环刷新:不是上身", () => {
    none({
      form: [
        [50_000, SPELL_AURA_APPLIED, HAVOC_FORM],
        [60_000, SPELL_AURA_REFRESH, HAVOC_FORM],
        [60_945, "CAST", LANDING],
      ],
    });
    none({
      form: [
        [60_000, SPELL_AURA_REMOVED, STACKS],
        [60_000, SPELL_AURA_REFRESH, VOID_FORM],
      ],
    });
  });

  it("噬灭变形重登记:没有层数移除", () => {
    none({ form: [[60_000, SPELL_AURA_APPLIED, VOID_FORM]] });
  });

  it("噬灭层数移除早 1 毫秒,或中间夹了别的行:未匹配", () => {
    none({
      form: [
        [59_999, SPELL_AURA_REMOVED, STACKS],
        [60_000, SPELL_AURA_APPLIED, VOID_FORM],
      ],
    });
    none({
      form: [
        [60_000, SPELL_AURA_REMOVED, STACKS],
        [60_000, SPELL_AURA_APPLIED, "910001"],
        [60_000, SPELL_AURA_APPLIED, VOID_FORM],
      ],
    });
  });

  it.each(["MISS", "DODGE", "PARRY"])("未命中类型 %s", (missType) => {
    refusal(none({ missType }));
  });

  it("没有未命中行", () => {
    none({ missType: null });
  });

  it("免疫落在变形之前", () => {
    none({ at: 59_999 });
  });

  it("上身后 999 毫秒写,1000 毫秒不写", () => {
    for (const form of [havoc(60_000), devourer(60_000)]) {
      expect(mentions(timeline({ side, form, at: 60_999 }))).not.toEqual([]);
      none({ form, at: 61_000 });
    }
  });

  it("同一毫秒:免疫在变形之后的行才算,看的是这条控制自己的行号", () => {
    for (const form of [havoc(60_000), devourer(60_000)]) {
      const o = { side, form, at: 60_000 } as const;
      // 正对照:变形两行之后才是控制的免疫
      expect(
        mentions(timeline({ ...o, order: { form: 11, control: 13 } })),
      ).not.toEqual([]);
      // 控制先被免疫,变形后上身;之后还有一条伤害的免疫,与这条控制无关
      none({ ...o, order: { form: 11, control: 10 } });
      none({ ...o, order: { form: 11, control: 10, damage: 14 } });
      none({
        ...o,
        castLine: true,
        order: { form: 11, control: 10, damage: 14 },
      });
      // 没有行号:先后不明,不写
      none({ ...o, order: { form: 11 } });
      none({ ...o, order: { form: 11, damage: 14 } });
    }
  });

  it("没有行号但晚于变形:时刻已经分得出先后,照写", () => {
    expect(
      mentions(
        timeline({ side, form: havoc(60_000), at: AT, order: { form: 11 } }),
      ),
    ).not.toEqual([]);
  });

  it("落地行是别人的:不是他的按键", () => {
    none({ landingBy: "E2" });
  });

  it("专精与变形矛盾", () => {
    none({ spec: CombatUnitSpec.DemonHunter_Vengeance });
    none({ spec: CombatUnitSpec.DemonHunter_Devourer });
    none({ form: devourer(60_000), spec: CombatUnitSpec.DemonHunter_Havoc });
  });

  it("眼棱已经解释了这次上身;上身后、落地前变形被移除", () => {
    none({ form: [[59_900, "CAST", EYE_BEAM], ...havoc(60_000)] });
    none({
      form: [
        [60_000, SPELL_AURA_APPLIED, HAVOC_FORM],
        [60_700, SPELL_AURA_REMOVED, HAVOC_FORM],
        [60_945, "CAST", LANDING],
      ],
    });
  });

  it("被免疫的是恶魔猎手的队友", () => {
    refusal(none({ onMate: true }));
  });
});

/** One press refused in two parts: Binding Shot's tether 117405 is no control,
 * its stun 117526 is. The cast line takes the first row; the note reads the
 * control that has no line of its own. */
describe("同一次施法先有非控制的免疫:施法行按它后面那条控制判说明", () => {
  const TETHER = ["117405", "Binding Shot"] as const;
  const STUN = ["117526", "Binding Shot"] as const;
  /** full415 round 1 */
  const shot: Case = {
    side: "theirs",
    form: devourer(17_335),
    control: ["109248", "Binding Shot"],
    spec: CombatUnitSpec.DemonHunter_Devourer,
    at: 17_400,
    castLine: true,
    parts: [
      [...TETHER, 17_511],
      [...STUN, 17_717],
    ],
  };
  const VOID =
    " [the brief immunity as Void Metamorphosis began may explain this]";
  const data = (o: Partial<Case> = {}) =>
    timeline({ ...shot, ...o })
      .split("\n")
      .filter((l) => /^\s*0:1\d\s/.test(l) && /IMMUNE/.test(l));

  it("full415 第 1 局 0:17:牵引在前、昏迷在后 → 说明补在施法行,行数和其余文字不变", () => {
    const [line, ...more] = data();
    expect(more).toEqual([]);
    expect(line).toContain(`[IMMUNE]${VOID}`);
    expect(data({ form: [] })).toEqual([line!.replace(VOID, "")]);
  });

  it("后面那条正好在 999 毫秒写,1000 毫秒不写", () => {
    expect(data({ form: devourer(16_718) }).join()).toContain(VOID);
    expect(data({ form: devourer(16_717) }).join()).not.toContain(VOID);
  });

  it("后面没有控制被免疫:不写", () => {
    expect(data({ parts: [[...TETHER, 17_511]] }).join()).toMatch(
      /\[IMMUNE\]$/,
    );
    expect(
      data({
        parts: [
          [...TETHER, 17_511],
          [...TETHER, 17_717],
        ],
      }).join(),
    ).toMatch(/\[IMMUNE\]$/);
  });

  it("控制落在另一个目标上:不串", () => {
    const l = data({
      parts: [
        [...TETHER, 17_511],
        [...STUN, 17_717, "mate"],
      ],
    });
    expect(l.filter((x) => x.includes("[YOU]"))).toHaveLength(1);
    expect(l.join()).not.toContain("brief immunity");
  });

  it("控制在下一秒,自己有一行:说明只写在那一行", () => {
    const l = data({
      form: devourer(17_600),
      parts: [
        [...TETHER, 17_900],
        [...STUN, 18_100],
      ],
    });
    expect(l).toEqual([
      expect.stringMatching(/\[YOU\].*\[IMMUNE\]$/),
      expect.stringMatching(/\[CC NOT LANDED\].*began may explain this\.$/),
    ]);
  });

  it("第一条本身是控制:仍只看第一条,不借后面的", () => {
    const o = {
      parts: [
        [...STUN, 17_511],
        [...STUN, 17_717],
      ] as Case["parts"],
    };
    expect(data(o)).toEqual([expect.stringContaining(`[IMMUNE]${VOID}`)]);
    // the form goes up between the two
    expect(data({ ...o, form: devourer(17_600) })).toEqual([
      expect.stringMatching(/\[IMMUNE\]$/),
    ]);
  });
});

describe("图例与禁止语", () => {
  const AT = 60_500;
  const legendOf = (o: Partial<Parameters<typeof timeline>[0]>) =>
    timeline({ side: "theirs", form: havoc(60_000), at: AT, ...o })
      .split("\n")
      .filter((l) => !/^\s*\d+:\d\d\s/.test(l))
      .join("\n");

  it("有说明才印,只印一次,写明不得据此评判任何一方", () => {
    const g = legendOf({});
    expect(g.match(/brief immunity as Metamorphosis began/g)).toHaveLength(1);
    expect(g).toContain("within about a second before");
    expect(g).toContain("the log does not confirm the cause");
    expect(g).toContain("Do not call that control avoidable or a mistake");
    expect(g).toContain("do not praise the Demon Hunter");
    expect(legendOf({ form: [] })).not.toContain("do not praise");
  });

  it("只写本局出现的变形;只有噬灭才说明按键不进日志", () => {
    expect(legendOf({})).not.toContain("Void Metamorphosis");
    const g = legendOf({ form: devourer(60_000) });
    expect(g).toContain("brief immunity as Void Metamorphosis began");
    expect(g).not.toContain("as Metamorphosis began");
    expect(g).toContain("recognized from the aura changes");
  });
});
