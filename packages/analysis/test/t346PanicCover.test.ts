/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T346 (user ruling 2026-11-28): a major defensive pressed with no
 * threat on its recipient is no panic press when it was covering something —
 * a control on the presser, an enemy ability an immunity stopped, a teammate
 * under pressure — and an invisibility is never judged.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";

import { ensureAnalysisData } from "../src";
import { MITIGATION_TABLE } from "../src/data/mitigationData";
import {
  detectPanicDefensives,
  panicImmunityStopsSpell,
  panicPressVerdicts,
} from "../src/utils/cooldowns";
import { immunityStopsSpellSchool } from "../src/utils/enemyDefensives";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeDispelAction,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const START = 1_000_000;
const combat = { startTime: START, endTime: START + 300_000 };
const at = (sec: number) => START + sec * 1000;
const DIVINE_SHIELD = "642";
const BARKSKIN = "22812";
const HAMMER_OF_JUSTICE = "853";
const GREATER_INVISIBILITY = "110959";

const enemy = () =>
  makeUnit("enemy-1", { reaction: CombatUnitReaction.Hostile });
const self = (id: string, sec: number) =>
  makeSpellCastEvent(id, at(sec), "player-1", "player-1", "player-1");
const stun = (from: number, to: number) => [
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    HAMMER_OF_JUSTICE,
    at(from),
    "enemy-1",
    "player-1",
  ),
  makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    HAMMER_OF_JUSTICE,
    at(to),
    "enemy-1",
    "player-1",
  ),
];
const ownBuff = (id: string, from: number, to: number) => [
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    id,
    at(from),
    "player-1",
    "player-1",
    "BUFF",
  ),
  makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    id,
    at(to),
    "player-1",
    "player-1",
    "BUFF",
  ),
];
const miss = (
  sec: number,
  missType: string,
  srcUnitId = "enemy-1",
  lineIndex?: number,
  spellId = "116",
) => ({
  spellId,
  spellName: "Frostbolt",
  timestamp: at(sec),
  srcUnitId,
  destUnitId: "player-1",
  missType,
  amount: 0,
  logLine: {
    event: LogEvent.SPELL_MISSED,
    timestamp: at(sec),
    parameters: [],
    ...(lineIndex !== undefined ? { lineIndex } : {}),
  },
});
/** `row` with its place in the log. */
const lined = <T>(row: T, lineIndex: number): T => {
  (row as any).logLine.lineIndex = lineIndex;
  return row;
};
const presser = (o: {
  spec?: CombatUnitSpec;
  casts: any[];
  auras?: any[];
  misses?: any[];
}) => {
  const u = makeUnit("player-1", {
    spec: o.spec ?? CombatUnitSpec.Paladin_Holy,
    spellCastEvents: o.casts,
    auraEvents: o.auras ?? [],
  });
  (u as any).missesIn = o.misses ?? [];
  return u;
};
/** The detector's own answer: the presses still called a panic press. */
const panics = (friends: any[], c: any = combat) =>
  detectPanicDefensives(friends, [enemy()], c);
const coverOf = (friends: any[]) =>
  panicPressVerdicts(friends, [enemy()], combat)[0]?.cover;

describe("what a no-threat defensive press was covering (T346)", () => {
  it("nothing: still a panic press", () => {
    expect(panics([presser({ casts: [self(BARKSKIN, 60)] })])).toHaveLength(1);
  });

  it("pressed inside an enemy's stun: no panic press", () => {
    expect(
      panics([presser({ casts: [self(BARKSKIN, 60)], auras: stun(58, 62) })]),
    ).toHaveLength(0);
  });

  it("the press that ends the stun in its own millisecond: no panic press", () => {
    expect(
      panics([
        presser({
          casts: [self(DIVINE_SHIELD, 60)],
          auras: [...stun(58, 60), ...ownBuff(DIVINE_SHIELD, 60, 68)],
        }),
      ]),
    ).toHaveLength(0);
  });

  it("a stun whose removal is logged just before the cast row was broken by the press", () => {
    expect(
      panics([
        presser({
          casts: [self(DIVINE_SHIELD, 60)],
          auras: [...stun(58, 59.94), ...ownBuff(DIVINE_SHIELD, 59.94, 68)],
        }),
      ]),
    ).toHaveLength(0);
  });

  it("a stun that ended before the press, or began after it, is no cover", () => {
    for (const [from, to] of [
      [50, 59],
      [60.5, 63],
    ] as const)
      expect(
        panics([
          presser({ casts: [self(BARKSKIN, 60)], auras: stun(from, to) }),
        ]),
      ).toHaveLength(1);
  });

  it("a stun put on in the press's own millisecond counts by row order (codex -1 #4)", () => {
    const at60 = (stunLine: number, castLine: number) =>
      panics([
        presser({
          casts: [lined(self(BARKSKIN, 60), castLine)],
          auras: [
            lined(
              makeAuraEvent(
                LogEvent.SPELL_AURA_APPLIED,
                HAMMER_OF_JUSTICE,
                at(60),
                "enemy-1",
                "player-1",
              ),
              stunLine,
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              HAMMER_OF_JUSTICE,
              at(63),
              "enemy-1",
              "player-1",
            ),
          ],
        }),
      ]);
    // the stun's row first: pressed inside it
    expect(at60(10, 11)).toHaveLength(0);
    // the press first: the stun came after
    expect(at60(11, 10)).toHaveLength(1);
  });

  it("a control with no logged end gets no allowance past its inferred end (codex -1 #4)", () => {
    const open = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        HAMMER_OF_JUSTICE,
        at(40),
        "enemy-1",
        "player-1",
      ),
    ];
    // long after any stun's length: over, with no removal row to say so
    expect(
      panics([presser({ casts: [self(BARKSKIN, 60)], auras: open })]),
    ).toHaveLength(1);
  });

  it("an immunity that stopped an enemy ability while up: no panic press", () => {
    expect(
      panics([
        presser({
          casts: [self(DIVINE_SHIELD, 60)],
          auras: ownBuff(DIVINE_SHIELD, 60, 68),
          misses: [miss(63, "IMMUNE")],
        }),
      ]),
    ).toHaveLength(0);
  });

  it("an IMMUNE row after the immunity ended, from a friend, or of another kind is no cover", () => {
    for (const misses of [
      [miss(70, "IMMUNE")],
      [miss(63, "IMMUNE", "player-2")],
      [miss(63, "MISS")],
    ])
      expect(
        panics([
          presser({
            casts: [self(DIVINE_SHIELD, 60)],
            auras: ownBuff(DIVINE_SHIELD, 60, 68),
            misses,
          }),
        ]),
      ).toHaveLength(1);
  });

  it("the boundary milliseconds go by row order (codex -1 #3)", () => {
    const shield = () => {
      const [on, off] = ownBuff(DIVINE_SHIELD, 60, 68);
      return [lined(on!, 20), lined(off!, 40)];
    };
    const withMiss = (m: any) =>
      panics([
        presser({
          casts: [self(DIVINE_SHIELD, 60)],
          auras: shield(),
          misses: [m],
        }),
      ]);
    // logged before the shield went up, after it came off: not its doing
    expect(withMiss(miss(60, "IMMUNE", "enemy-1", 19))).toHaveLength(1);
    expect(withMiss(miss(68, "IMMUNE", "enemy-1", 41))).toHaveLength(1);
    // inside those milliseconds, under the shield
    expect(withMiss(miss(60, "IMMUNE", "enemy-1", 21))).toHaveLength(0);
    expect(withMiss(miss(68, "IMMUNE", "enemy-1", 39))).toHaveLength(0);
  });

  it("a later press's immunity does not cover an earlier press whose removal was lost (codex -1 #2)", () => {
    const [on1] = ownBuff(DIVINE_SHIELD, 10, 18);
    const left = panics([
      presser({
        casts: [self(DIVINE_SHIELD, 10), self(DIVINE_SHIELD, 230)],
        auras: [on1!, ...ownBuff(DIVINE_SHIELD, 230, 238)],
        misses: [miss(232, "IMMUNE")],
      }),
    ]);
    expect(left.map((p) => Math.round(p.timeSeconds))).toEqual([10]);
  });

  it("an external immunity applied a moment after its cast row is the press's own (codex -1 #5)", () => {
    const BOP = "1022";
    const paladin = makeUnit("player-2", {
      spec: CombatUnitSpec.Paladin_Holy,
      spellCastEvents: [
        makeSpellCastEvent(BOP, at(60), "player-1", "player-1", "player-2"),
      ],
    });
    const ally = makeUnit("player-1", {
      spec: CombatUnitSpec.Mage_Frost,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          BOP,
          at(60.25),
          "player-2",
          "player-1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          BOP,
          at(70),
          "player-2",
          "player-1",
          "BUFF",
        ),
      ],
    });
    // a physical hit (Mortal Strike) stopped by the physical immunity
    (ally as any).missesIn = [
      miss(61, "IMMUNE", "enemy-1", undefined, "12294"),
    ];
    expect(panics([paladin, ally])).toHaveLength(0);
    (ally as any).missesIn = [];
    expect(panics([paladin, ally])).toHaveLength(1);
    // a Frostbolt IMMUNE beside it is some other protection's doing
    // (codex -2 #1)
    (ally as any).missesIn = [miss(61, "IMMUNE")];
    expect(panics([paladin, ally])).toHaveLength(1);
  });

  it("the school reading is immunityStopsSpellSchool's, row for row (codex -2 #1)", () => {
    const immunities = Object.entries(MITIGATION_TABLE)
      .filter(([, e]) => e.pct === 100)
      .map(([id]) => id);
    expect(immunities.length).toBeGreaterThan(3);
    // physical, frost, holy, shadow, a multi-school one, nature
    for (const id of immunities)
      for (const spell of ["12294", "116", "20271", "589", "179057", "5176"])
        expect([id, spell, panicImmunityStopsSpell(id, spell)]).toEqual([
          id,
          spell,
          immunityStopsSpellSchool(id, spell) ?? true,
        ]);
  });

  it("a control something else broke just before the press is no cover (codex -2 #4)", () => {
    const POLYMORPH = "118";
    const rows = (broken: boolean) => [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        POLYMORPH,
        at(58),
        "enemy-1",
        "player-1",
      ),
      ...(broken
        ? [
            makeAuraEvent(
              LogEvent.SPELL_AURA_BROKEN_SPELL,
              POLYMORPH,
              at(59.94),
              "enemy-1",
              "player-1",
            ),
          ]
        : []),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        POLYMORPH,
        at(59.94),
        "enemy-1",
        "player-1",
      ),
    ];
    const press = (broken: boolean, dispelled = false) => {
      const druid = presser({
        spec: CombatUnitSpec.Druid_Balance,
        casts: [self(BARKSKIN, 60)],
        auras: rows(broken),
      });
      if (dispelled)
        (druid as any).actionIn = [
          makeDispelAction(
            at(59.94),
            "player-2",
            "player-1",
            "527",
            POLYMORPH,
            "Polymorph",
          ),
        ];
      return panics([druid]);
    };
    expect(press(true)).toHaveLength(1);
    // a teammate's dispel took it off (codex -3 #2)
    expect(press(false, true)).toHaveLength(1);
    // a plain removal just ahead of the cast row: the press's
    expect(press(false)).toHaveLength(0);
  });

  it("a hit after the round is not the round's (codex -2 #3), and a caller with no end still reads the run (-2 #5)", () => {
    const fs = () => [
      presser({
        casts: [self(DIVINE_SHIELD, 60)],
        auras: ownBuff(DIVINE_SHIELD, 60, 68),
        misses: [miss(67, "IMMUNE")],
      }),
    ];
    expect(panics(fs(), { startTime: START, endTime: at(64) })).toHaveLength(1);
    expect(panics(fs(), { startTime: START })).toHaveLength(0);
  });

  it("an enemy pet's stopped hit counts when the round's units are handed in (codex -1 #1)", () => {
    const pet = makeUnit("pet-1", { ownerId: "enemy-1" });
    const friends = () => [
      presser({
        casts: [self(DIVINE_SHIELD, 60)],
        auras: ownBuff(DIVINE_SHIELD, 60, 68),
        misses: [miss(62, "IMMUNE", "pet-1")],
      }),
    ];
    const units = (fs: any[]) =>
      Object.fromEntries([...fs, enemy(), pet].map((u) => [u.id, u]));
    const fs = friends();
    expect(panics(fs, { ...combat, units: units(fs) })).toHaveLength(0);
  });

  it("a mitigation wall's IMMUNE row is not its doing: still a panic press", () => {
    expect(
      panics([
        presser({
          spec: CombatUnitSpec.Druid_Balance,
          casts: [self(BARKSKIN, 60)],
          auras: ownBuff(BARKSKIN, 60, 68),
          misses: [miss(63, "IMMUNE")],
        }),
      ]),
    ).toHaveLength(1);
  });

  it("a teammate over its pressure threshold around the press: no panic press", () => {
    const mate = (sec: number) =>
      makeUnit("player-2", {
        spec: CombatUnitSpec.Mage_Frost,
        damageIn: [makeDamageEvent(at(sec), 500_000, "player-2")],
      });
    expect(
      panics([presser({ casts: [self(BARKSKIN, 60)] }), mate(59)]),
    ).toHaveLength(0);
    // …and a teammate hit long before is not
    expect(
      panics([presser({ casts: [self(BARKSKIN, 60)] }), mate(40)]),
    ).toHaveLength(1);
  });

  it("an invisibility is never judged", () => {
    expect(
      panics([
        presser({
          spec: CombatUnitSpec.Mage_Frost,
          casts: [self(GREATER_INVISIBILITY, 60)],
        }),
      ]),
    ).toHaveLength(0);
  });

  it("a press after the round's end is not judged at all (T353, codex 85-tk-L6-T346-4 #2)", () => {
    // the round ends at 60 s; a teammate takes a big hit at 60.3 s and the
    // presser presses Barkskin at 60.6 s — neither a panic press nor a
    // "teammate" cover: the round is over
    const fs = () => [
      presser({ casts: [self(BARKSKIN, 60.6)] }),
      makeUnit("player-2", {
        spec: CombatUnitSpec.Mage_Frost,
        damageIn: [makeDamageEvent(at(60.3), 500_000, "player-2")],
      }),
    ];
    const round = { startTime: START, endTime: at(60) };
    expect(panicPressVerdicts(fs(), [enemy()], round)).toHaveLength(0);
    expect(
      panics([presser({ casts: [self(BARKSKIN, 60.6)] })], round),
    ).toHaveLength(0);
    // a press in the round's last millisecond is still judged
    expect(
      panics([presser({ casts: [self(BARKSKIN, 60)] })], round),
    ).toHaveLength(1);
    // a caller with no end judges every press, as before
    expect(
      panics([presser({ casts: [self(BARKSKIN, 60.6)] })], {
        startTime: START,
      }),
    ).toHaveLength(1);
  });

  it("a Solo Shuffle round ends at its deciding death, not at the log's end (codex 85-claude-b-T353-1 #2)", () => {
    const dead = makeUnit("player-3", {
      spec: CombatUnitSpec.Mage_Frost,
      reaction: CombatUnitReaction.Hostile,
    });
    (dead as any).info = {};
    (dead as any).deathRecords = [{ timestamp: at(60) }];
    const round = {
      startTime: START,
      endTime: at(62),
      startInfo: { bracket: "Rated Solo Shuffle" },
      units: { "player-3": dead },
    };
    // pressed after the death, before the log ends: not judged
    expect(
      panicPressVerdicts(
        [presser({ casts: [self(BARKSKIN, 60.6)] })],
        [enemy()],
        round,
      ),
    ).toHaveLength(0);
    // a press before the death is judged; a hit on it after the death is no
    // threat (codex -1 #1)
    const hitAfter = presser({ casts: [self(BARKSKIN, 58)] });
    (hitAfter as any).damageIn = [
      makeDamageEvent(at(61), 5_000_000, "player-1"),
    ];
    expect(
      panicPressVerdicts([hitAfter], [enemy()], round).map((v) => v.cover),
    ).toEqual([undefined]);
  });

  it("panicPressVerdicts names what each press covered", () => {
    expect(coverOf([presser({ casts: [self(BARKSKIN, 60)] })])).toBeUndefined();
    expect(
      coverOf([presser({ casts: [self(BARKSKIN, 60)], auras: stun(58, 62) })]),
    ).toBe("control");
    expect(
      coverOf([
        presser({
          casts: [self(DIVINE_SHIELD, 60)],
          auras: ownBuff(DIVINE_SHIELD, 60, 68),
          misses: [miss(63, "IMMUNE")],
        }),
      ]),
    ).toBe("blocked");
    expect(
      coverOf([
        presser({ casts: [self(BARKSKIN, 60)] }),
        makeUnit("player-2", {
          spec: CombatUnitSpec.Mage_Frost,
          damageIn: [makeDamageEvent(at(59), 500_000, "player-2")],
        }),
      ]),
    ).toBe("teammate");
  });
});
