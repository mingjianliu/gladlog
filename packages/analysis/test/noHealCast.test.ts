import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { emitNoHealCastEntries } from "../src/context/timelineSections/noHealCast";
import { noHealStretchesBeforeFirstDeath } from "../src/utils/noHealCast";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_700_000_000_000;
const at = (s: number) => T0 + s * 1000;
const REJUV = "774";

/** a position sample every second for 31 s; `farFrom`..`farTo` puts the unit
 * 80 yd away */
const positions = (x: number, far?: [number, number], flatHp = false) =>
  Array.from({ length: 32 }, (_, s) =>
    makeAdvancedAction(
      at(s),
      far && s >= far[0] && s <= far[1] ? x + 80 : x,
      0,
      100,
      flatHp ? 80 : 100 - s,
    ),
  );

function roundParams(
  opts: {
    healerAuras?: ReturnType<typeof makeAuraEvent>[];
    mateFar?: [number, number];
    enemyDiesAt?: number;
    presses?: number[];
    /** [spell id, second, target unit id (the enemy when left out)] */
    otherPresses?: Array<[string, number, string?]>;
    flatHp?: boolean;
    /** direct heal rows of the healer under another id: [id, second, dest] */
    effectHeals?: Array<[string, number, string]>;
    /** a spell id with one heal row on the healer itself */
    selfHeal?: string;
    /** absorb rows of the healer's own shields: [shield id, second] */
    absorbsOut?: Array<[string, number]>;
    /** cast-bar START rows of the healer: [spell id, second] */
    castStarts?: Array<[string, number]>;
    /** SPELL_INTERRUPT rows on the healer: [interrupted spell id, second] */
    interruptsIn?: Array<[string, number]>;
    rawStreams?: Parameters<
      typeof noHealStretchesBeforeFirstDeath
    >[0]["rawStreams"];
  } = {},
) {
  const presses = opts.presses ?? [15, 21, 28];
  const heal = (s: number) => ({
    ...makeHealEvent(at(s), "healer", 1000),
    destUnitId: "mate",
    spellId: REJUV,
    spellName: "Rejuvenation",
  });
  const owner = makeUnit("healer", {
    name: "Healer",
    // in time order, as the log writes them
    spellCastEvents: [
      ...presses.map((s) =>
        makeSpellCastEvent(REJUV, at(s), "mate", "Mate", "healer", "Healer"),
      ),
      ...(opts.otherPresses ?? []).map(([id, s, dest]) =>
        makeSpellCastEvent(
          id,
          at(s),
          dest ?? "enemy-1",
          dest ? "Mate" : "Enemy",
          "healer",
          "Healer",
        ),
      ),
    ].sort((a, b) => a.timestamp - b.timestamp),
    healOut: [
      ...presses.map(heal),
      ...(opts.effectHeals ?? []).map(([id, sec, dest]) => ({
        ...makeHealEvent(at(sec), "healer", 1000),
        destUnitId: dest,
        spellId: id,
        spellName: "",
      })),
      ...(opts.selfHeal
        ? [
            {
              ...makeHealEvent(at(24.5), "healer", 1000),
              destUnitId: "healer",
              spellId: opts.selfHeal,
              spellName: "Flash of Light",
            },
          ]
        : []),
    ],
    auraEvents: opts.healerAuras ?? [],
    actionIn: (opts.interruptsIn ?? []).map(([id, sec]) => ({
      ...makeSpellCastEvent(
        "57994",
        at(sec),
        "healer",
        "Healer",
        "enemy-1",
        "Enemy",
      ),
      logLine: {
        event: LogEvent.SPELL_INTERRUPT,
        timestamp: at(sec),
        parameters: [],
      },
      extraSpellId: id,
      extraSpellName: "",
    })),
    advancedActions: positions(0),
    castStartEvents: (opts.castStarts ?? []).map(([id, sec]) => ({
      ...makeSpellCastEvent(
        id,
        at(sec),
        "enemy-1",
        "Enemy",
        "healer",
        "Healer",
      ),
      logLine: {
        event: LogEvent.SPELL_CAST_START,
        timestamp: at(sec),
        parameters: [],
      },
    })),
  });
  // makeUnit leaves absorbsOut empty
  (owner as { absorbsOut: unknown[] }).absorbsOut = (opts.absorbsOut ?? []).map(
    ([id, sec]) => ({
      timestamp: at(sec),
      absorbedAmount: 1000,
      spellId: id,
      spellName: "",
      srcUnitId: "healer",
      // the parser's absorbsOut row names the ATTACKER as its destination
      // (codex 85-tk-L1-T303-1b #1: fedec810, 60 of 89 brew rows)
      destUnitId: "enemy-1",
      logLine: { event: "SPELL_ABSORBED", timestamp: at(sec), parameters: [] },
    }),
  );
  const mate = makeUnit("mate", {
    name: "Mate",
    advancedActions: positions(10, opts.mateFar, opts.flatHp),
  });
  const enemy = makeUnit("enemy-1", {
    name: "Enemy",
    reaction: CombatUnitReaction.Hostile,
  });
  return {
    owner,
    friends: [owner, mate],
    enemies: [enemy],
    allUnits: [owner, mate, enemy],
    startMs: T0,
    friendlyDeaths: [{ name: "Mate", atSeconds: 30 }],
    enemyDeaths:
      opts.enemyDiesAt === undefined
        ? []
        : [{ name: "Enemy", atSeconds: opts.enemyDiesAt }],
    zoneId: undefined,
    rawStreams: opts.rawStreams,
    lowManaPct: 15,
  };
}
const round = (opts?: Parameters<typeof roundParams>[0]) =>
  noHealStretchesBeforeFirstDeath(roundParams(opts));

/** the lines the timeline prints for the round */
function printed(opts?: Parameters<typeof roundParams>[0]): string[] {
  const p = roundParams(opts);
  const out: string[] = [];
  emitNoHealCastEntries({
    isHealer: true,
    owner: p.owner,
    friends: p.friends,
    enemies: p.enemies,
    _allUnits: p.allUnits,
    matchStartMs: p.startMs,
    friendlyDeaths: p.friendlyDeaths,
    enemyDeaths: p.enemyDeaths,
    zoneId: p.zoneId,
    rawStreams: p.rawStreams,
    addEntry: (_s: number, l: string) => out.push(l),
    pid: (n: string) => n,
  } as unknown as Parameters<typeof emitNoHealCastEntries>[0]);
  return out;
}

describe("T88: the no-heal stretch before a teammate's first death", () => {
  it("两次治疗按键之间的 7 秒是一段,窗口之外的不算", () => {
    const out = round();
    expect(out.map((s) => [s.fromMs - T0, s.toMs - T0])).toEqual([
      [21_000, 28_000],
    ]);
    expect(out[0]!.targetName).toBe("Mate");
    expect(out[0]!.hpFromPct).toBe(79);
    expect(out[0]!.hpToPct).toBe(72);
    expect(out[0]!.form).toBeUndefined();
    expect(out[0]!.pressed).toEqual([]);
  });

  it("敌人先死的回合不出行", () => {
    expect(round({ enemyDiesAt: 12 })).toEqual([]);
  });

  it("被控的时间不算空档,剩下的不足最短长度", () => {
    const stun = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "408",
        at(22),
        "enemy-1",
        "healer",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "408",
        at(27),
        "enemy-1",
        "healer",
      ),
    ];
    expect(round({ healerAuras: stun })).toEqual([]);
  });

  it("队友不在治疗距离内的秒数不算", () => {
    expect(round({ mateFar: [23, 26] })).toEqual([]);
  });

  // pipeline T242: Living Flame's heal id 361509 carries DB2's 100 yd
  // placeholder; pressed once, it made a teammate 90 yd away "in reach"
  it("占位射程的治疗 id 不决定治疗距离(T242)", () => {
    expect(
      round({
        mateFar: [23, 26],
        otherPresses: [["361509", 10, "mate"]],
        effectHeals: [["361509", 10, "mate"]],
      }),
    ).toEqual([]);
  });

  it("空档里处在猎豹形态时带上形态和它的起点", () => {
    const cat = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "768",
        at(21.5),
        "healer",
        "healer",
        "BUFF",
      ),
    ];
    const out = round({ healerAuras: cat });
    expect(out[0]!.form).toEqual({ name: "Cat Form", fromMs: at(21.5) });
  });

  it("窗口只有死亡前 10 秒", () => {
    const out = round({ presses: [5, 29] });
    expect(out.map((s) => [s.fromMs - T0, s.toMs - T0])).toEqual([
      [20_000, 29_000],
    ]);
  });

  it("队友死前已进救赎之魂:治疗者先死,不出行", () => {
    const spirit = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "27827",
        at(24),
        "healer",
        "healer",
        "BUFF",
      ),
    ];
    expect(round({ healerAuras: spirit })).toEqual([]);
  });

  it("被拒的治疗按键切开空档;蓝量见底时这一段不算空档", () => {
    const refused = (mana: number) => ({
      available: true,
      manaSamples: [{ tSeconds: 20, unitGuid: "healer", mana, manaMax: 100 }],
      castFailed: [
        {
          tSeconds: 24.5,
          unitGuid: "healer",
          spellId: 774,
          spellName: "Rejuvenation",
          reason: "x",
        },
      ],
    });
    // 21 → 24.5 → 28: two stretches of 3.5 s with mana in hand
    expect(
      round({ rawStreams: refused(60) }).map((s) => [
        s.fromMs - T0,
        s.toMs - T0,
      ]),
    ).toEqual([
      [21_000, 24_500],
      [24_500, 28_000],
    ]);
    expect(round({ rawStreams: refused(5) })).toEqual([]);
  });

  // codex 85-tk-L4-T373-3 #1: a Cyclone bar over at Moonfire (20.7) ends
  // there — kept to its 4 s cap it buried the refused Rejuvenation at 22.0
  // (no mana), and 24.1 → 29 printed as a stretch with no heal pressed
  it("被按键顶掉的读条在那一刻就结束,不把之后被拒的治疗按键埋进占用里(T373)", () => {
    const rawStreams = {
      available: true,
      manaSamples: [
        { tSeconds: 20, unitGuid: "healer", mana: 1, manaMax: 100 },
      ],
      castFailed: [
        {
          tSeconds: 21,
          unitGuid: "healer",
          spellId: 33786,
          spellName: "Cyclone",
          reason: "Target not in line of sight",
        },
        {
          tSeconds: 22,
          unitGuid: "healer",
          spellId: 774,
          spellName: "Rejuvenation",
          reason: "Not enough mana",
        },
      ],
    };
    expect(
      round({
        presses: [29],
        castStarts: [["33786", 20.1]],
        otherPresses: [["8921", 20.7]],
        rawStreams,
      }),
    ).toEqual([]);
  });

  // codex 85-tk-L4-T373-4 #3: a "Not yet recovered" row before the press
  // keeps the bar from `superseded`, but the row after it is still set aside
  it("按键前有「尚未恢复」行时,被搁置的那次按键照样是读条的终点(T373)", () => {
    const busy = {
      available: true,
      manaSamples: [
        { tSeconds: 20, unitGuid: "healer", mana: 1, manaMax: 100 },
      ],
      castFailed: [
        {
          tSeconds: 20.4,
          unitGuid: "healer",
          spellId: 33786,
          spellName: "Cyclone",
          reason: "Not yet recovered",
        },
        {
          tSeconds: 21,
          unitGuid: "healer",
          spellId: 33786,
          spellName: "Cyclone",
          reason: "Target not in line of sight",
        },
        {
          tSeconds: 22,
          unitGuid: "healer",
          spellId: 774,
          spellName: "Rejuvenation",
          reason: "Not enough mana",
        },
      ],
    };
    expect(
      round({
        presses: [29],
        castStarts: [["33786", 20.1]],
        otherPresses: [["8921", 20.7]],
        rawStreams: busy,
      }),
    ).toEqual([]);
  });

  // codex 85-tk-L4-T373-6: a set-aside bar reads as before T373 here, so
  // the spell's later channel stays occupied — Mind Control 20.1, Skull
  // Bash 20.7, a refused retry 22.0, the channel 24.5 → Wind Shear 28.3
  // (with Rejuvenation refused at 24.5, line of sight)
  it("被搁置的读条按 T373 之前的读法算,同一技能之后的引导仍算占用(T373)", () => {
    const rawStreams = {
      available: true,
      manaSamples: [],
      castFailed: [
        {
          tSeconds: 22,
          unitGuid: "healer",
          spellId: 605,
          spellName: "Mind Control",
          reason: "Target not in line of sight",
        },
        {
          tSeconds: 24.5,
          unitGuid: "healer",
          spellId: 774,
          spellName: "Rejuvenation",
          reason: "Target not in line of sight",
        },
      ],
    };
    expect(
      round({
        presses: [29],
        castStarts: [["605", 20.1]],
        otherPresses: [
          ["106839", 20.7],
          ["605", 24.5],
        ],
        interruptsIn: [["605", 28.3]],
        rawStreams,
      }),
    ).toEqual([]);
  });

  // codex 85-tk-L4-T373-9: two refusal rows written out of time order
  // (22.001 then 21.999) — the bar ends at the first in log order across
  // its window, as before T373, not at the first one before the press
  it("时间倒序写出的两条被拒行,读条按日志顺序的第一条结束,和 T373 之前一样(T373)", () => {
    const los = (tSeconds: number) => ({
      tSeconds,
      unitGuid: "healer",
      spellId: 33786,
      spellName: "Cyclone",
      reason: "Target not in line of sight",
    });
    expect(
      round({
        presses: [25, 27, 29],
        castStarts: [["33786", 21]],
        otherPresses: [["8921", 22]],
        rawStreams: {
          available: true,
          manaSamples: [],
          castFailed: [los(22.001), los(21.999)],
        },
      }),
    ).toEqual([]);
  });

  it("空档里按的别的键按顺序列出来,治疗按键不在其中", () => {
    const out = round({
      otherPresses: [
        ["8921", 22],
        ["33786", 24],
        ["8921", 26],
      ],
    });
    expect(out[0]!.pressed).toEqual(["Moonfire", "Cyclone", "Moonfire"]);
  });

  it("T303:Fortifying Brew 的延后吸收行不让这次按键变成治疗按键", () => {
    const out = round({
      otherPresses: [["115203", 24, "healer"]],
      absorbsOut: [["120954", 24.5]],
    });
    expect(out.map((s) => [s.fromMs - T0, s.toMs - T0])).toEqual([
      [21_000, 28_000],
    ]);
    expect(out[0]!.pressed).toEqual(["Fortifying Brew"]);
  });

  it("一次按键写两行(给队友和自己各一行)只算一次(codex 80-PIPE-49-B49-v1-T88)", () => {
    // 10060 Power Infusion: one row on its target, one on the priest 1 ms on
    const out = round({
      otherPresses: [
        ["10060", 22],
        ["10060", 22.001],
        ["8921", 24],
      ],
    });
    expect(out[0]!.pressed).toEqual(["Power Infusion", "Moonfire"]);
  });

  it("自己那一行晚到 56 毫秒的 Power Infusion 仍是一次按键(codex 85-tk-J-T88-2c)", () => {
    // 648ca403 r3: the teammate's row at 130.103 s, the priest's at 130.159 s
    const out = round({
      otherPresses: [
        ["10060", 22.103, "mate"],
        ["10060", 22.159, "healer"],
      ],
    });
    expect(out[0]!.pressed).toEqual(["Power Infusion"]);
  });

  it("同名的两次施法相隔不到公共冷却也各算一次(读条 + 瞬发,codex 85-tk-J-T88-2d)", () => {
    // 18703d63 r1: a Lightning Bolt lands its bar, an instant one 617 ms on;
    // 86b19ba2 r0: two Cyclones 342 ms apart on two targets
    const out = round({
      otherPresses: [
        ["188196", 22.261],
        ["188196", 22.878],
        ["33786", 24.093],
        ["33786", 24.435, "enemy-2"],
      ],
    });
    expect(out[0]!.pressed).toEqual([
      "Lightning Bolt",
      "Lightning Bolt",
      "Cyclone",
      "Cyclone",
    ]);
  });

  it("加速后相隔 0.72 秒的两次同名按键各算一次", () => {
    const out = round({
      otherPresses: [
        ["585", 22],
        ["585", 22.72],
      ],
    });
    expect(out[0]!.pressed).toEqual(["Smite", "Smite"]);
  });

  it("隔一个公共冷却的同名按键各算一次(Swipe 每秒一按)", () => {
    const out = round({
      otherPresses: [
        ["106785", 22],
        ["106785", 23],
        ["106785", 24],
      ],
    });
    expect(out[0]!.pressed).toEqual(["Swipe", "Swipe", "Swipe"]);
  });

  it("R38:治疗记在别的名字下的按键,同一刻有治疗行落在它所指的队友身上就是治疗按键", () => {
    // 375576 Divine Toll pressed at 24.5 s; its heal logs as 20473 Holy Shock
    const out = round({
      otherPresses: [["375576", 24.5, "mate"]],
      effectHeals: [["20473", 24.556, "mate"]],
    });
    expect(out.map((s) => [s.fromMs - T0, s.toMs - T0])).toEqual([
      [21_000, 24_500],
      [24_500, 28_000],
    ]);
    expect(out.every((s) => s.pressed.length === 0)).toBe(true);
  });

  it("R38:那条治疗行只落在治疗者自己身上、离按键太远、或按键指的不是那个队友,不算", () => {
    // pressed on the enemy; a heal of something else lands on the mate
    const elsewhere = round({
      otherPresses: [["375576", 24.5]],
      effectHeals: [["20473", 24.52, "mate"]],
    });
    expect(elsewhere.map((s) => s.pressed)).toEqual([["Divine Toll"]]);
    const self = round({
      otherPresses: [["375576", 24.5, "mate"]],
      effectHeals: [["20473", 24.52, "healer"]],
    });
    expect(self.map((s) => s.pressed)).toEqual([["Divine Toll"]]);
    const late = round({
      otherPresses: [["375576", 24.5, "mate"]],
      effectHeals: [["20473", 24.65, "mate"]],
    });
    expect(late.map((s) => s.pressed)).toEqual([["Divine Toll"]]);
  });

  it("R30:队友在空档里没掉血,不出行", () => {
    expect(round({ flatHp: true })).toEqual([]);
  });

  it("只奶过自己的治疗也是一次治疗按键,切开空档", () => {
    // 19750 Flash of Light: its only heal row this round is on the healer
    const out = round({ otherPresses: [["19750", 24.5]], selfHeal: "19750" });
    expect(out.map((s) => [s.fromMs - T0, s.toMs - T0])).toEqual([
      [21_000, 24_500],
      [24_500, 28_000],
    ]);
    expect(out.every((s) => s.pressed.length === 0)).toBe(true);
  });
  it("主动按的救赎之魂不是治疗者先死(codex 85-tk-J-T88-2 #4)", () => {
    const pressedForm = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "215769",
        at(5),
        "healer",
        "healer",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "215769",
        at(11),
        "healer",
        "healer",
        "BUFF",
      ),
    ];
    expect(round({ healerAuras: pressedForm })).toHaveLength(1);
  });

  it("两端的血量读的是行上印出的那一秒(codex #3)", () => {
    const out = round({ presses: [15, 21.9, 28.1] });
    expect(out).toHaveLength(1);
    expect([out[0]!.hpFromPct, out[0]!.hpToPct]).toEqual([79, 72]);
  });
});

describe("[NO HEAL CAST] 说「没按」要看得见被拒按键(用户 2026-12-31 裁决)", () => {
  const refused = (...rows: [string, number, number][]) =>
    ({
      available: true,
      manaSamples: [],
      castFailed: rows.map(([unitGuid, spellId, tSeconds], i) => ({
        tSeconds,
        rawLineNumber: i,
        unitGuid,
        spellId,
        spellName: "",
        reason: "Not yet recovered",
      })),
    }) as unknown as NonNullable<
      Parameters<typeof roundParams>[0]
    >["rawStreams"];
  const WRATH = 190984;

  it("本人录的、这段里没有被拒行:原话不变", () => {
    const [line, ...more] = printed({
      rawStreams: refused(["healer", WRATH, 2]),
    });
    expect(more).toEqual([]);
    expect(line).toContain(
      "7.0s with no heal pressed (free to cast; nothing else pressed) — Mate",
    );
  });

  it("本人录的、这段里按过别的但被拒:治疗仍是没按,别的只说没有成功施法", () => {
    expect(
      printed({ rawStreams: refused(["healer", WRATH, 24]) })[0],
    ).toContain(
      "with no heal pressed (free to cast; no other successful cast logged)",
    );
  });

  it("别人录的、谁都没有被拒行、没有流:两处都只说没有成功施法", () => {
    for (const rawStreams of [
      refused(["enemy-1", WRATH, 24]),
      refused(),
      undefined,
    ]) {
      const [line] = printed({ rawStreams });
      expect(line).toContain(
        "with no successful heal cast logged (free to cast; no other successful cast logged)",
      );
      expect(line).not.toMatch(/no heal pressed|nothing else pressed/);
    }
  });

  // codex pw2 #1: neither was cast that round, so no heal row names them
  it.each([
    [8936, "Regrowth"],
    [18562, "Swiftmend"],
  ])("被拒的 %i(%s)整回合没成功过,照样是治疗按键:在那一刻切段", (id) => {
    const lines = printed({ rawStreams: refused(["healer", id, 24]) });
    expect(lines.map((l) => l.match(/[\d.]+s with [^(]+/)?.[0])).toEqual([
      "3.0s with no heal pressed ",
      "4.0s with no heal pressed ",
    ]);
    // both ends touch the refused heal: neither says nothing was pressed
    for (const l of lines) expect(l).not.toContain("nothing else pressed");
  });

  it("被拒的键说不清是不是治疗(苦修、徽章):不切段,这一段只说没有成功的治疗", () => {
    for (const id of [47540, 336126]) {
      const lines = printed({ rawStreams: refused(["healer", id, 24]) });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(
        "7.0s with no successful heal cast logged (free to cast; no other successful cast logged)",
      );
      // outside the stretch it says nothing about it
      expect(
        printed({ rawStreams: refused(["healer", id, 20.9]) })[0],
      ).toContain("no heal pressed (free to cast; nothing else pressed)");
    }
  });

  it("说不清的那一次正落在段的起点或终点:也算在这一段里", () => {
    for (const t of [21, 28])
      expect(
        printed({ rawStreams: refused(["healer", 336126, t]) })[0],
      ).toContain("no successful heal cast logged");
  });

  it("说不清的那一次只影响它所在的那一段", () => {
    const lines = printed({
      rawStreams: refused(["healer", 8936, 24], ["healer", 336126, 26]),
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("no heal pressed");
    expect(lines[1]).toContain("no successful heal cast logged");
  });

  it("被拒的是控制或伤害(妖术、愤怒):治疗仍是没按", () => {
    for (const id of [51514, WRATH]) {
      const lines = printed({ rawStreams: refused(["healer", id, 24]) });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("7.0s with no heal pressed");
    }
  });
});
