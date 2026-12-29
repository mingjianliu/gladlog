/**
 * FIX-META-CC, our own side: a control logged IMMUNE on OUR Demon Hunter less
 * than a second after its Metamorphosis / Void Metamorphosis press lists the
 * form's brief immunity on its `[CC AVOIDED?]` line, always as the last item
 * of `Possible explanations include …`. A line no form stands behind is
 * unchanged, character for character.
 *
 * End to end: hand-built rows into the real sweep into the real timeline.
 */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  analyzePlayerCCAndTrinket,
  missRowOf,
} from "../src/utils/ccTrinketAnalysis";
import { DR_RESET_CUTOVER_EPOCH_MS } from "../src/utils/drAnalysis";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = DR_RESET_CUTOVER_EPOCH_MS + 86_400_000;
const NAMES: Record<string, string> = {
  "33786": "Cyclone",
  "5782": "Fear",
  "118699": "Fear",
  "5484": "Howl of Terror",
  "8122": "Psychic Scream",
  "6358": "Seduction",
  "1833": "Cheap Shot",
};
const [CYCLONE, FEAR, FEAR_AURA, HOWL, SCREAM, SEDUCTION, CHEAP_SHOT] = [
  "33786",
  "5782",
  "118699",
  "5484",
  "8122",
  "6358",
  "1833",
] as const;
/** a summon's GUID, as the log writes it: the label goes by its prefix */
const PET = "Pet-0-1-1672-1-17252-0000000001";
const [GLIMPSE, BOP, SHADOWMELD] = ["354610", "1022", "58984"] as const;

/** one row of the round, in log order within its millisecond */
type Row =
  | { ms: number; up: string; by?: string }
  | { ms: number; down: string; by?: string }
  | { ms: number; land: true }
  | { ms: number; press: string; by?: string }
  | { ms: number; refuse: string; by?: string; type?: string }
  | { ms: number; meld: true };

type Form = "Metamorphosis" | "Void Metamorphosis";
const form = (f: Form, ms: number): Row[] =>
  f === "Metamorphosis"
    ? [
        { ms, up: "162264", by: "P1" },
        { ms: ms + 945, land: true },
      ]
    : [
        { ms, down: "1225789", by: "P1" },
        { ms, up: "1217607", by: "P1" },
      ];
/** a control that landed on our Demon Hunter */
const landed = (id: string, from: number, to: number, by = "E1"): Row[] => [
  { ms: from, up: id, by },
  { ms: to, down: id, by },
];
/** cast and refused in one millisecond */
const refused = (ms: number, id: string, by = "E1", type = "IMMUNE"): Row[] => [
  { ms, press: id, by },
  { ms, refuse: id, by, type },
];
const DISORIENTED = [
  ...landed(SCREAM, 40_000, 43_000),
  ...landed(SCREAM, 52_000, 54_000),
];
const STUNNED = [
  ...landed(CHEAP_SHOT, 40_000, 43_000),
  ...landed(CHEAP_SHOT, 52_000, 54_000),
];

function run(rows: Row[], f: Form = "Metamorphosis", noLineIndex = false) {
  const inOrder = rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => a.r.ms - b.r.ms || a.i - b.i);
  const auras: Record<string, unknown>[] = [];
  const casts: Record<string, unknown>[] = [];
  const misses: Record<string, unknown>[] = [];
  inOrder.forEach(({ r }, n) => {
    const at = T0 + r.ms;
    const by = "by" in r && r.by ? r.by : "E1";
    let e: { logLine?: { lineIndex?: number } };
    if ("up" in r || "down" in r) {
      const own = by.startsWith("P");
      const a = makeAuraEvent(
        "up" in r ? LogEvent.SPELL_AURA_APPLIED : LogEvent.SPELL_AURA_REMOVED,
        "up" in r ? r.up : r.down,
        at,
        by,
        "P1",
        own ? "BUFF" : "DEBUFF",
      );
      a.srcUnitName = by;
      auras.push((e = a) as never);
    } else if ("refuse" in r) {
      misses.push(
        (e = {
          spellId: r.refuse,
          spellName: NAMES[r.refuse]!,
          srcUnitId: by,
          srcUnitName: by,
          destUnitId: "P1",
          destUnitName: "P1",
          missType: r.type ?? "IMMUNE",
          timestamp: at,
          logLine: { event: LogEvent.SPELL_MISSED, timestamp: at },
        } as never) as never,
      );
    } else {
      const [id, src, dst] =
        "press" in r
          ? [r.press, by, "P1"]
          : ["land" in r ? "200166" : SHADOWMELD, "P1", "P1"];
      casts.push((e = makeSpellCastEvent(id, at, dst, dst, src, src)) as never);
    }
    e.logLine!.lineIndex = noLineIndex ? undefined : 1000 + n;
  });
  const player = (id: string, spec: CombatUnitSpec, over = {}): ICombatUnit => {
    const u = makeUnit(id, {
      name: id,
      spec,
      reaction: id.startsWith("P")
        ? CombatUnitReaction.Friendly
        : CombatUnitReaction.Hostile,
      spellCastEvents: casts.filter((c) => c.srcUnitId === id) as never,
      auraEvents: id === "P1" ? (auras as never) : [],
      ...over,
    });
    Object.assign(u, {
      missesIn: misses.filter((m) => m.destUnitId === id),
      missesOut: misses.filter((m) => m.srcUnitId === id),
    });
    return u;
  };
  const friends = [
    player(
      "P1",
      f === "Metamorphosis"
        ? CombatUnitSpec.DemonHunter_Havoc
        : CombatUnitSpec.DemonHunter_Devourer,
      { class: CombatUnitClass.DemonHunter },
    ),
    player("P2", CombatUnitSpec.Paladin_Retribution),
  ];
  const enemies = [
    player("E1", CombatUnitSpec.Warlock_Affliction),
    player("E2", CombatUnitSpec.Druid_Balance),
  ];
  const pet = player(PET, CombatUnitSpec.None, {
    ownerId: "E1",
  });
  Object.assign(pet, { type: CombatUnitType.Pet });
  const all = [...friends, ...enemies, pet];
  const combat = {
    startTime: T0,
    endTime: T0 + 120_000,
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
  const summaries = friends.map((u) =>
    analyzePlayerCCAndTrinket(u, enemies, combat as never, [pet]),
  );
  const text = buildMatchTimeline({
    owner: friends[0],
    ownerSpec: "Demon Hunter",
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
    matchEndMs: T0 + 120_000,
    isHealer: false,
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: summaries,
    enemyCCSummaries: [],
    dispelSummary: dispel,
    enemyDispelSummary: dispel,
    pressureWindows: [],
    healingGaps: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    criticalWindowSeconds: new Set(),
    outgoingCCChains: [],
  } as never);
  const all_ = text.split("\n");
  return {
    summary: summaries[0]!,
    misses,
    /** what stands behind the caster on every `[CC AVOIDED?]` line */
    lines: all_
      .filter((l) => /^\d+:\d\d {2}\[CC AVOIDED\?\]/.test(l))
      .map((l) => l.replace(/^.*?\(by .+?\)(?:'s pet)?\) /, "")),
    whole: all_.filter((l) => /^\d+:\d\d {2}\[CC AVOIDED\?\]/.test(l)),
    legend: all_.filter((l) => !/^\s*\d+:\d\d\s/.test(l)).join("\n"),
  };
}
const only = (l: string[]): string => {
  expect(l).toHaveLength(1);
  return l[0]!;
};

const AT = 60_500;
const FORM_AT = 60_100;
const glimpse: Row[] = [
  { ms: 60_050, up: GLIMPSE, by: "P1" },
  { ms: 61_200, down: GLIMPSE, by: "P1" },
];
const LEAD = ". Possible explanations include";
/** each: the round, its line without the form, its line with it (M) */
const SHAPES: Array<[string, Row[], string, (m: string) => string]> = [
  [
    "1 只有变形",
    refused(AT, CYCLONE, "E2"),
    "logged IMMUNE",
    (m) => `logged IMMUNE${LEAD} ${m}`,
  ],
  [
    "2 递减 + 变形",
    [...DISORIENTED, ...refused(AT, HOWL)],
    "logged IMMUNE (DR: Disorient Immune)",
    (m) => `logged IMMUNE${LEAD} DR: Disorient Immune and ${m}`,
  ],
  [
    "3 光环 + 递减 + 变形",
    [
      ...STUNNED,
      // up after the press, before the refusal: the sweep credits nothing
      { ms: AT - 300, press: CHEAP_SHOT },
      { ms: AT - 200, up: BOP, by: "P2" },
      { ms: AT, refuse: CHEAP_SHOT },
      { ms: AT + 1500, down: BOP, by: "P2" },
    ],
    `logged IMMUNE${LEAD} Blessing of Protection (from 2(RPaladin)) and DR: Stun Immune`,
    (m) =>
      `logged IMMUNE${LEAD} Blessing of Protection (from 2(RPaladin)), DR: Stun Immune, and ${m}`,
  ],
  [
    "4 旋风 + 变形",
    [...landed(CYCLONE, 59_000, 63_000, "E2"), ...refused(AT, FEAR)],
    "logged IMMUNE (a Cyclone was on them)",
    (m) => `logged IMMUNE${LEAD} a Cyclone was on them and ${m}`,
  ],
  [
    "5a 已归给规避技能",
    [...glimpse, ...refused(AT, FEAR)],
    "logged IMMUNE; Glimpse (own) active",
    (m) => `logged IMMUNE; Glimpse (own) active${LEAD} ${m}`,
  ],
];
const FORMS: Form[] = ["Metamorphosis", "Void Metamorphosis"];

describe.each(FORMS)("我方 [CC AVOIDED?] 的句式:%s", (f) => {
  const m = `brief immunity at the start of ${f}`;

  it.each(SHAPES)("%s", (_n, rows, without, withForm) => {
    // the form 1 s before: too early, and the line is the one it always was
    expect(only(run([...form(f, AT - 1000), ...rows], f).lines)).toBe(without);
    expect(only(run(rows, f).lines)).toBe(without);
    expect(only(run([...form(f, FORM_AT), ...rows], f).lines)).toBe(
      withForm(m),
    );
  });

  it.each(SHAPES)("%s,重施后缀留在行尾", (_n, rows, without, withForm) => {
    const id = (rows.find((r) => "refuse" in r) as { refuse: string }).refuse;
    const by = (rows.find((r) => "refuse" in r) as { by?: string }).by ?? "E1";
    const again: Row[] = [
      { ms: AT + 900, press: id, by },
      ...landed(id === FEAR ? FEAR_AURA : id, AT + 900, AT + 2000, by),
    ];
    const tail = " — recast landed +0.9s";
    expect(only(run([...rows, ...again], f).lines)).toBe(without + tail);
    expect(only(run([...form(f, FORM_AT), ...rows, ...again], f).lines)).toBe(
      withForm(m) + tail,
    );
  });

  it("5b 免疫之后才按的位移:那条控制没有未命中行,整行不变", () => {
    const rows: Row[] = [
      { ms: AT, press: CYCLONE },
      { ms: AT + 300, meld: true },
    ];
    const before = run(rows, f).lines;
    expect(only(before)).toContain("pressed +0.3s");
    expect(run([...form(f, FORM_AT), ...rows], f).lines).toEqual(before);
    for (const l of before) expect(l).toMatch(/^did not land; /);
  });
});

describe("只看那一行自己", () => {
  const M = "brief immunity at the start of Metamorphosis";
  const meta = form("Metamorphosis", FORM_AT);
  const noted = `logged IMMUNE${LEAD} ${M}`;

  it("同一秒同名两次施法,夹着变形上身:只有后一条写", () => {
    const l = run([
      ...form("Metamorphosis", 60_300),
      ...refused(60_100, CYCLONE, "E1"),
      ...refused(60_700, CYCLONE, "E2"),
    ]).lines;
    expect([...l].sort()).toEqual(["logged IMMUNE", noted]);
    // the other way round: the form over a second before the later one
    const back = run([
      ...form("Metamorphosis", 59_600),
      ...refused(60_100, CYCLONE, "E1"),
      ...refused(60_700, CYCLONE, "E2"),
    ]);
    expect(back.whole.find((x) => x.includes("4(AWarlock)"))).toContain(noted);
    expect(back.whole.find((x) => x.includes("5(BDruid)"))).toMatch(
      /logged IMMUNE$/,
    );
  });

  it("同一毫秒:先变形后免疫 → 写;先免疫后变形 → 不写;没有行号 → 不写", () => {
    const at = (rows: Row[], bare = false) =>
      only(run(rows, "Metamorphosis", bare).lines);
    const on = form("Metamorphosis", AT);
    expect(at([...on, ...refused(AT, CYCLONE)])).toBe(noted);
    expect(at([...refused(AT, CYCLONE), ...on])).toBe("logged IMMUNE");
    expect(at([...on, ...refused(AT, CYCLONE)], true)).toBe("logged IMMUNE");
  });

  it("宠物的控制:行上写主人的宠物,照样写", () => {
    const l = only(run([...meta, ...refused(AT, SEDUCTION, PET)]).whole);
    expect(l).toContain("Seduction (by 4(AWarlock)'s pet) ");
    expect(l).toContain(noted);
  });

  it("同一局另一条递减行没有变形:逐字不变", () => {
    const l = run([
      ...DISORIENTED,
      ...refused(58_000, HOWL),
      ...meta,
      ...refused(AT, HOWL),
    ]).lines;
    expect(l).toEqual([
      "logged IMMUNE (DR: Disorient Immune)",
      `logged IMMUNE${LEAD} DR: Disorient Immune and ${M}`,
    ]);
  });

  it.each(["MISS", "DODGE", "PARRY"])("未命中类型 %s:不写", (type) => {
    expect(
      only(run([...meta, ...refused(AT, CYCLONE, "E1", type)]).lines),
    ).toBe(`logged ${type}`);
  });

  it("1000 毫秒、没有落地行、专精矛盾:不写", () => {
    const c = (ms: number) => refused(ms, CYCLONE);
    expect(only(run([...meta, ...c(61_099)]).lines)).toBe(noted);
    expect(only(run([...meta, ...c(61_100)]).lines)).toBe("logged IMMUNE");
    expect(only(run([meta[0]!, ...c(AT)]).lines)).toBe("logged IMMUNE");
    expect(only(run([...meta, ...c(AT)], "Void Metamorphosis").lines)).toBe(
      "logged IMMUNE",
    );
  });

  it("四处来源的每个条目都查得到自己的那一行;位移那支没有", () => {
    // swept from the cast (credited / not), and rows no cast leads to
    const { summary, misses } = run([
      ...glimpse,
      ...refused(AT, FEAR),
      { ms: 61_000, refuse: SEDUCTION, by: PET },
      ...refused(70_000, CYCLONE, "E2"),
      { ms: 80_000, refuse: SCREAM, by: "E2" },
    ]);
    const entries = [
      ...summary.ccAvoidedInstances,
      ...(summary.ccImmuneUncredited ?? []),
    ];
    expect(summary.ccAvoidedInstances).toHaveLength(2);
    expect(summary.ccImmuneUncredited).toHaveLength(2);
    for (const e of entries)
      expect(missRowOf(e)).toBe(
        misses.find((m) => m.timestamp === T0 + e.atSeconds * 1000),
      );
    // a copy has none: nothing is looked up again by its time
    expect(missRowOf({ ...entries[0]! })).toBeUndefined();
  });
});

describe("图例:只印本局用到的部分,各一份", () => {
  const M = "brief immunity at the start of Metamorphosis";
  const count = (s: string, w: string) => s.split(w).length - 1;
  const legendOf = (i: number, on = true) =>
    run([...(on ? form("Metamorphosis", FORM_AT) : []), ...SHAPES[i]![1]])
      .legend;

  it("变形的解释与禁止语一份;没有变形就没有", () => {
    for (let i = 0; i < SHAPES.length; i++) {
      const g = legendOf(i);
      expect(count(g, M)).toBe(1);
      expect(count(g, "do not praise the Demon Hunter")).toBe(1);
      expect(count(g, "`Possible explanations include …`")).toBe(1);
      expect(g).toContain("never state any of them as the cause");
      expect(g).not.toContain("the brief immunity as");
      expect(legendOf(i, false)).not.toContain("Metamorphosis");
    }
  });

  it("光环、递减两句各自出现才写", () => {
    for (const [i, dr, aura] of [
      [0, false, false],
      [1, true, false],
      [2, true, true],
      [3, false, false],
      [4, false, false],
    ] as const) {
      const g = legendOf(i);
      expect(g.includes("is the computation above"), String(i)).toBe(dr);
      expect(g.includes("`DR: <family> Immune` on a [CC AVOIDED?]")).toBe(dr);
      expect(g.includes("an aura is an immunity"), String(i)).toBe(aura);
    }
  });
});
