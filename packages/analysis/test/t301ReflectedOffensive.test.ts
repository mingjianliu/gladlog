/**
 * pipeline T301: an offensive cooldown's DEBUFF reflected back onto its own
 * caster (a REFLECT miss row of the caster's, then the copy on him, source
 * and target both him) is not his cooldown running — for the active reader
 * (`[friendly offensive CD active]`), the enemy-CD timeline and the aura
 * occurrences alike (`reflectedOffensiveAuraRuns`). Timings: be070452 r3
 * (The Hunt).
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import {
  friendlyOffensiveCdActiveAt,
  reflectedOffensiveAuraRuns,
  withoutReflectedOffensiveRows,
} from "../src/utils/cooldowns";
import {
  copyRunInPressWindow,
  pressRefusalMissRow,
  reconstructEnemyCDTimeline,
  reflectedCopyRowsOfPress,
} from "../src/utils/enemyCDs";
import { auraOffensiveOccurrences } from "../src/utils/offensiveAuraOccurrences";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

/** a test unit: the parse type the fixtures build (`makeUnit`) */
type TUnit = ReturnType<typeof makeUnit>;

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const round = { startTime: T0, endTime: at(120) };
const reflect = (spellId: string, s: number) => ({
  spellId,
  spellName: "x",
  missType: "REFLECT",
  srcUnitId: "f1",
  destUnitId: "e1",
  logLine: { timestamp: at(s) },
});
// makeUnit sets missesOut to []: the rows go on after
const withMisses = (u: object, missesOut: object[]): never =>
  Object.assign(u, { missesOut }) as never;
const hunter = (missesOut: object[]) =>
  withMisses(
    makeUnit("f1", {
      spec: CombatUnitSpec.DemonHunter_Havoc,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "370965",
          at(17.488),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "370969",
          at(17.939),
          "f1",
          "f1",
          "DEBUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "370965",
          at(17.94),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "370969",
          at(25.939),
          "f1",
          "f1",
          "DEBUFF",
        ),
      ],
      spellCastEvents: [
        makeSpellCastEvent("370965", at(17.488), "e1", "E", "f1", "F"),
      ],
    }),
    missesOut,
  );
/** the 370969 intervals an interval reader reads off the unit: [from s, to s, source] */
const ivs = (u: object) =>
  buildAuraIntervals(withoutReflectedOffensiveRows(u as never), round as never)
    .filter((iv) => iv.spellId === "370969")
    .map((iv) => [iv.fromS, iv.toS, iv.srcUnitId]);
const ask = (unit: never, s: number) =>
  friendlyOffensiveCdActiveAt([unit], [], new Set(["f1"]), at(s), round);

describe("T301 — a reflected offensive debuff on its own caster", () => {
  it("The Hunt's 370969 reflected back: no [friendly offensive CD active] after 370965 ended", () => {
    const u = hunter([reflect("370969", 17.938)]);
    expect(
      reflectedOffensiveAuraRuns(u).map((r) => [r.spellId, r.cdId]),
    ).toEqual([["370969", "370965"]]);
    expect(ivs(u)).toEqual([]);
    expect([ask(u, 17.7), ask(u, 20.346)]).toEqual([true, false]);
  });
  it("the same rows with no REFLECT row are left as they are", () => {
    const u = hunter([]);
    expect(reflectedOffensiveAuraRuns(u)).toEqual([]);
    expect(ask(u, 20.346)).toBe(true);
  });
  it("a REFLECT row more than REFLECTED_AURA_AFTER_ROW_MS before the copy keys nothing", () => {
    const u = hunter([reflect("370969", 16.9)]);
    expect(reflectedOffensiveAuraRuns(u)).toEqual([]);
  });
  it("another caster's copy of the spell is its own (codex T301-1 #2)", () => {
    const u = hunter([reflect("370969", 17.938)]) as TUnit;
    (u.auraEvents as object[]).push(
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "370969",
        at(18.4),
        "f2",
        "f1",
        "DEBUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "370969",
        at(19.9),
        "f2",
        "f1",
        "DEBUFF",
      ),
    );
    u.auraEvents.sort((a, b) => a.timestamp - b.timestamp);
    expect(ivs(u)).toEqual([[18.4, 19.9, "f2"]]);
  });
  it("a same-millisecond REMOVED + APPLIED re-listing keeps the run (codex T301-1 #3)", () => {
    const u = hunter([reflect("370969", 17.938)]) as TUnit;
    (u.auraEvents as object[]).splice(
      3,
      0,
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "370969",
        at(20),
        "f1",
        "f1",
        "DEBUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "370969",
        at(20),
        "f1",
        "f1",
        "DEBUFF",
      ),
    );
    expect(
      reflectedOffensiveAuraRuns(u).map((r) => [r.fromMs, r.toMs]),
    ).toEqual([[at(17.939), at(25.939)]]);
    expect(ask(u as never, 21)).toBe(false);
  });
  it("an APPLIED in an open run (REMOVED lost) is asked on its own (codex T301-1 #3)", () => {
    const u = hunter([reflect("370969", 17.938)]) as TUnit;
    u.auraEvents.pop(); // the REMOVED at 25.939 lost
    (u.auraEvents as object[]).push(
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "370969",
        at(80),
        "f1",
        "f1",
        "DEBUFF",
      ),
    );
    expect(
      reflectedOffensiveAuraRuns(u).map((r) => [r.fromMs, r.toMs]),
    ).toEqual([[at(17.939), at(80) - 1]]);
  });
  it("rows appended after a first read are read again (codex T301-1 #6)", () => {
    const u = hunter([]) as TUnit;
    expect(reflectedOffensiveAuraRuns(u)).toEqual([]);
    expect(ask(u as never, 20.346)).toBe(true);
    (u.missesOut as object[]).push(reflect("370969", 17.938));
    expect(reflectedOffensiveAuraRuns(u)).toHaveLength(1);
    expect(ask(u as never, 20.346)).toBe(false);
  });
  it("a press's start window: 1 ms before it to 2 s + the reflect tolerance after, before its next press (codex 85-tk-L4-T301-bwb-1 #1)", () => {
    const press = at(10);
    expect(copyRunInPressWindow(press - 1, press)).toBe(true);
    expect(copyRunInPressWindow(press - 2, press)).toBe(false);
    expect(copyRunInPressWindow(at(13), press)).toBe(true);
    expect(copyRunInPressWindow(at(13) + 1, press)).toBe(false);
    // the next press of the spell claims a run from 1 ms before it
    expect(copyRunInPressWindow(at(12) - 2, press, at(12))).toBe(true);
    expect(copyRunInPressWindow(at(12) - 1, press, at(12))).toBe(false);
  });
  it("a REFLECT row appended after a first occurrence read is read again (codex 80-WSL-BWB-1 #3)", () => {
    // the copy alone, no press: an aura with no cast is an occurrence of its
    // own ("no press") until the REFLECT row keys it as the reflected copy
    const u = hunter([]) as TUnit;
    u.spellCastEvents = [];
    const names = () =>
      auraOffensiveOccurrences(u as never, round as never).occurrences.map(
        (o) => `${o.spellId}@${o.startMs}`,
      );
    const before = names();
    expect(before.length).toBeGreaterThan(0);
    (u.missesOut as object[]).push(reflect("370969", 17.938));
    const fresh = hunter([reflect("370969", 17.938)]) as TUnit;
    fresh.spellCastEvents = [];
    expect(names()).toEqual(
      auraOffensiveOccurrences(fresh as never, round as never).occurrences.map(
        (o) => `${o.spellId}@${o.startMs}`,
      ),
    );
    expect(names()).not.toEqual(before);
  });
  it("a press reflected back is refused: its copy on its caster is no landing (codex T301-1 #1)", () => {
    // fc0bed09 r5: Mindgames reflected at 107.691, its copy on the priest
    const priest = (dest: string) =>
      withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Priest_Discipline,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "375901",
              at(107.692),
              "p1",
              dest,
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("375901", at(107.691), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("375901", 107.691), srcUnitId: "p1" }],
      ) as TUnit;
    const reflected = priest("p1");
    expect(
      pressRefusalMissRow(reflected, "375901", at(107.691), Infinity, {
        units: { p1: reflected },
      })?.missType,
    ).toBe("REFLECT");
    // the same press with the aura on its target landed
    const landed = priest("e1");
    expect(
      pressRefusalMissRow(landed, "375901", at(107.691), Infinity, {
        units: { p1: landed },
      }),
    ).toBeUndefined();
  });
  it("an interval opened by the APPLIED after a lost REMOVED is not the run's (codex T301-1b #3 / 1c #4)", () => {
    const u = hunter([reflect("370969", 17.938)]) as TUnit;
    u.auraEvents.pop();
    (u.auraEvents as object[]).push(
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "370969",
        at(80),
        "f1",
        "f1",
        "DEBUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "370969",
        at(84),
        "f1",
        "f1",
        "DEBUFF",
      ),
    );
    // the interval reader no longer merges the run and the later application
    // (codex T301-1c #4)
    expect(ivs(u)).toEqual([[80, 84, "f1"]]);
  });
  it("an APPLIED then a REMOVED in one millisecond is an immediate removal, not a re-listing (codex T301-1b #6)", () => {
    const u = withMisses(
      makeUnit("f1", {
        spec: CombatUnitSpec.DemonHunter_Havoc,
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "370969",
            at(10),
            "f1",
            "f1",
            "DEBUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "370969",
            at(10),
            "f1",
            "f1",
            "DEBUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REFRESH,
            "370969",
            at(80),
            "f1",
            "f1",
            "DEBUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "370969",
            at(85),
            "f1",
            "f1",
            "DEBUFF",
          ),
        ],
      }),
      [reflect("370969", 9.999)],
    ) as TUnit;
    const runs = reflectedOffensiveAuraRuns(u);
    expect(runs.map((r) => [r.fromMs, r.toMs, r.rows.length])).toEqual([
      [at(10), at(10), 2],
    ]);
  });
  describe("a reflected press: which rows are a landing (codex T301-1b #1 / #2)", () => {
    // shapes from the 30 corpus presses (probe over 605 + 1215)
    const press = (
      spec: CombatUnitSpec,
      castId: string,
      auras: object[],
      rows: { damageOut?: object[]; healOut?: object[] } = {},
    ) => {
      const u = withMisses(
        makeUnit("p1", {
          spec,
          auraEvents: auras as never,
          spellCastEvents: [
            makeSpellCastEvent(castId, at(10), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect(castId, 10), srcUnitId: "p1" }],
      ) as TUnit;
      Object.assign(u, rows);
      return pressRefusalMissRow(u, castId, at(10), Infinity, {
        units: { p1: u },
      })?.missType;
    };
    const heal = (spellId: string, s: number, dest: string) => ({
      spellId,
      spellName: "x",
      srcUnitId: "p1",
      destUnitId: dest,
      amount: 1000,
      effectiveAmount: 1000,
      logLine: { timestamp: at(s) },
    });
    it("Mindgames: its copy's reversal heal on the target (name only) is the copy's — refused", () => {
      expect(
        press(
          CombatUnitSpec.Priest_Discipline,
          "375901",
          [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "375901",
              at(10),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "375901",
              at(13.283),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          { healOut: [heal("375904", 10.579, "e1")] },
        ),
      ).toBe("REFLECT");
    });
    it("Execution Sentence: its 1234189 buff on the paladin landed — not refused", () => {
      expect(
        press(CombatUnitSpec.Paladin_Retribution, "343527", [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "1234189",
            at(10),
            "p1",
            "p1",
            "BUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "343527",
            at(10.001),
            "p1",
            "p1",
            "DEBUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "1234189",
            at(20),
            "p1",
            "p1",
            "BUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "343527",
            at(20),
            "p1",
            "p1",
            "DEBUFF",
          ),
        ]),
      ).toBeUndefined();
    });
    it("Ray of Frost: the copy's damage on the mage under its id — refused", () => {
      expect(
        press(
          CombatUnitSpec.Mage_Frost,
          "205021",
          [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "205021",
              at(10),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "205021",
              at(11.129),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          { damageOut: [heal("205021", 10.372, "p1")] },
        ),
      ).toBe("REFLECT");
    });
  });
  it("a re-listing across adjacent milliseconds keeps the run (the shared re-broadcast gap; codex T301-1c #5)", () => {
    const u = hunter([reflect("370969", 17.938)]) as TUnit;
    (u.auraEvents as object[]).splice(
      3,
      0,
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "370969",
        at(20),
        "f1",
        "f1",
        "DEBUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "370969",
        at(20.001),
        "f1",
        "f1",
        "DEBUFF",
      ),
    );
    expect(
      reflectedOffensiveAuraRuns(u).map((r) => [r.fromMs, r.toMs]),
    ).toEqual([[at(17.939), at(25.939)]]);
    expect(ask(u as never, 21)).toBe(false);
  });
  describe("the copy belongs to the press (codex T301-1c #2 / #3 / #7)", () => {
    const mage = (auras: object[], damageOut: object[]) => {
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Mage_Frost,
          auraEvents: auras as never,
          spellCastEvents: [
            makeSpellCastEvent("205021", at(10), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("205021", 10), srcUnitId: "p1" }],
      ) as TUnit;
      u.damageOut = damageOut as never;
      return u;
    };
    const hit = (spellId: string, s: number, dest: string) => ({
      spellId,
      spellName: "x",
      srcUnitId: "p1",
      destUnitId: dest,
      amount: 1000,
      logLine: { timestamp: at(s) },
    });
    const rof = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "205021",
        at(10),
        "p1",
        "p1",
        "DEBUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "205021",
        at(11),
        "p1",
        "p1",
        "DEBUFF",
      ),
    ];
    it("a fresh self-application of the spell inside the copy's 1 s tail is no copy row — a landing", () => {
      const u = mage(
        [
          ...rof,
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "205021",
            at(11.5),
            "p1",
            "p1",
            "DEBUFF",
          ),
        ],
        [],
      );
      expect(
        pressRefusalMissRow(u, "205021", at(10), Infinity, {
          units: { p1: u },
        }),
      ).toBeUndefined();
    });
    it("a caster passed without its aura rows reads them off the combat", () => {
      const u = mage(rof, [hit("205021", 10.372, "p1")]);
      const bare = { ...u, auraEvents: undefined };
      expect(
        pressRefusalMissRow(bare, "205021", at(10), Infinity, {
          units: { p1: u },
        })?.missType,
      ).toBe("REFLECT");
    });
    it("another spell's copy on the caster does not take this press's landing", () => {
      // Frozen Orb reflected at 10 s; a Ray of Frost copy from 11.5 s; the
      // Orb's 84721 hits the enemy at 13 s
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Mage_Frost,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "205021",
              at(11.501),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "205021",
              at(15),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("84714", at(10), "e1", "E", "p1", "P"),
            makeSpellCastEvent("205021", at(11.5), "e1", "E", "p1", "P"),
          ],
        }),
        [
          { ...reflect("84714", 10), srcUnitId: "p1" },
          { ...reflect("205021", 11.5), srcUnitId: "p1" },
        ],
      ) as TUnit;
      u.damageOut = [hit("84721", 13, "e1")] as never;
      expect(
        pressRefusalMissRow(u, "84714", at(10), Infinity, { units: { p1: u } }),
      ).toBeUndefined();
    });
  });
  it("a reflected channel's intent window ends where its copy (the channel) did (codex T301-1d #1)", () => {
    // 2cd6b75d r1: Ray of Frost 274.654, the copy and its channel buff off
    // at 275.783; the refused press kept the official 4 s as its intent end
    const enemy = withMisses(
      makeUnit("e1", {
        spec: CombatUnitSpec.Mage_Frost,
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "205021",
            at(10),
            "e1",
            "e1",
            "DEBUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "205021",
            at(11.129),
            "e1",
            "e1",
            "DEBUFF",
          ),
        ],
        spellCastEvents: [
          makeSpellCastEvent("205021", at(10), "f1", "F", "e1", "E"),
        ],
      }),
      [{ ...reflect("205021", 10), srcUnitId: "e1", destUnitId: "f1" }],
    ) as TUnit;
    enemy.damageOut = [
      {
        spellId: "205021",
        spellName: "x",
        srcUnitId: "e1",
        destUnitId: "e1",
        amount: 1000,
        timestamp: at(10.372),
        logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(10.372) },
      },
    ] as never;
    const friend = makeUnit("f1", { spec: CombatUnitSpec.Warrior_Arms });
    const combat = {
      startTime: T0,
      endTime: at(120),
      units: { e1: enemy, f1: friend },
    } as never;
    const ray = reconstructEnemyCDTimeline(
      [enemy],
      combat,
    ).players[0]?.offensiveCDs.find((c) => c.spellId === "205021");
    expect(ray?.refusedAtPress).toBe(true);
    expect(ray?.buffEndSeconds).toBe(10);
    expect(ray?.refusedOfficialEndSeconds).toBeCloseTo(11.129, 3);
  });
  describe("the copy's rows (codex T301-1d #2 / #3 / #5)", () => {
    const huntCopy = (
      misses: object[],
      extra: Record<string, object[]> = {},
    ) => {
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.DemonHunter_Havoc,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "370969",
              at(10.002),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "370969",
              at(16),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("370965", at(10), "e1", "E", "p1", "P"),
          ],
        }),
        misses,
      ) as TUnit;
      Object.assign(u, extra);
      return u;
    };
    it("only a component came back: the press's own impact by name landed (be070452 r1)", () => {
      const impact = {
        spellId: "370966",
        spellName: "The Hunt",
        missType: "ABSORB",
        srcUnitId: "p1",
        destUnitId: "e1",
        logLine: { timestamp: at(10.011) },
      };
      const u = huntCopy([
        { ...reflect("370969", 10.001), srcUnitId: "p1" },
        impact,
      ]);
      expect(reflectedCopyRowsOfPress(u, "370965", at(10)).has(impact)).toBe(
        false,
      );
    });
    it("an absorbed tick of the copy is read by its attacking spell (f9db22a8 r4)", () => {
      const absorbed = {
        spellId: "11426",
        spellName: "Ice Barrier",
        attackSpellId: "205021",
        attackSpellName: "Ray of Frost",
        srcUnitId: "p1",
        destUnitId: "p1",
        amount: 0,
        logLine: { timestamp: at(10.706) },
      };
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Mage_Frost,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "205021",
              at(10),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "205021",
              at(11.5),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("205021", at(10), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("205021", 10), srcUnitId: "p1" }],
      ) as TUnit;
      u.damageOut = [absorbed] as never;
      expect(reflectedCopyRowsOfPress(u, "205021", at(10)).has(absorbed)).toBe(
        true,
      );
    });
    it("an earlier IMMUNE on a component does not make the copy a landing", () => {
      const u = huntCopy([
        {
          spellId: "370970",
          spellName: "x",
          missType: "IMMUNE",
          srcUnitId: "p1",
          destUnitId: "e1",
          logLine: { timestamp: at(10.001) },
        },
        { ...reflect("370969", 10.002), srcUnitId: "p1" },
      ]);
      expect(
        pressRefusalMissRow(u, "370965", at(10), Infinity, {
          units: { p1: u },
        }),
      ).toBeDefined();
    });
  });
  describe("a fully reflected press (codex T301-1e)", () => {
    const row = (spellId: string, s: number, dest: string, extra = {}) => ({
      spellId,
      spellName: "x",
      srcUnitId: "p1",
      destUnitId: dest,
      amount: 1000,
      logLine: { timestamp: at(s) },
      ...extra,
    });
    const priest = (rows: { healOut?: object[]; damageOut?: object[] }) => {
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Priest_Discipline,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "375901",
              at(10),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "375901",
              at(15.296),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("375901", at(10), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("375901", 10), srcUnitId: "p1" }],
      ) as TUnit;
      return Object.assign(u, rows);
    };
    const refused = (u: TUnit) =>
      pressRefusalMissRow(u, "375901", at(10), Infinity, { units: { p1: u } })
        ?.missType;
    it("the copy's shield eating a hit on the priest is the copy's (#1, fc0bed09 r5)", () => {
      // an absorbed row: the shield is Mindgames' 375902, the attack another spell
      const u = priest({
        healOut: [
          row("375902", 10.579, "p1", {
            attackSpellId: "1287663",
            attackSpellName: "Rune",
          }),
        ],
      });
      expect(refused(u)).toBe("REFLECT");
    });
    it("a reversal heal 8 ms after the copy ended is the copy's (#3, 2202981c r6)", () => {
      const u = priest({ healOut: [row("375904", 15.304, "e1")] });
      expect(refused(u)).toBe("REFLECT");
    });
    it("Ray of Frost's own channel buff on the mage is no landing (#2, 2cd6b75d r1)", () => {
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Mage_Frost,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "269748",
              at(10),
              "p1",
              "p1",
              "BUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "205021",
              at(10),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "269748",
              at(11.129),
              "p1",
              "p1",
              "BUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "205021",
              at(11.129),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("205021", at(10), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("205021", 10), srcUnitId: "p1" }],
      ) as TUnit;
      u.auraEvents[0]!.spellName = "Ray of Frost";
      u.auraEvents[2]!.spellName = "Ray of Frost";
      expect(
        pressRefusalMissRow(u, "205021", at(10), Infinity, { units: { p1: u } })
          ?.missType,
      ).toBe("REFLECT");
    });
    it("a press whose component landed elsewhere keeps its hits by name (#5, 0cfef4d1 r3)", () => {
      const hit = row("387113", 18, "e1");
      const target = makeUnit("e1", {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "1260251",
            at(10.001),
            "p1",
            "e1",
            "DEBUFF",
          ),
        ],
      });
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Paladin_Retribution,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "343527",
              at(10),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "343527",
              at(20),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("343527", at(10), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("343527", 10), srcUnitId: "p1" }],
      ) as TUnit;
      u.damageOut = [hit] as never;
      expect(
        reflectedCopyRowsOfPress(u, "343527", at(10), Infinity, {
          p1: u,
          e1: target,
        } as never).has(hit),
      ).toBe(false);
    });
    it("a copy opening 1 ms before the next press is that press's (#7)", () => {
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Mage_Frost,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "205021",
              at(12.167),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "205021",
              at(13.168),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("205021", at(10), "e1", "E", "p1", "P"),
            makeSpellCastEvent("205021", at(12.168), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("205021", 12.167), srcUnitId: "p1" }],
      ) as TUnit;
      expect(
        reflectedCopyRowsOfPress(u, "205021", at(10), at(12.168)).size,
      ).toBe(0);
      expect(
        reflectedCopyRowsOfPress(u, "205021", at(12.168)).size,
      ).toBeGreaterThan(0);
    });
  });
  describe("nothing at or after the next press is this press's (codex T301-1f #3 / #4)", () => {
    it("the next Ray's landing does not make the reflected one a landing", () => {
      const buff = makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "269748",
        at(10),
        "p1",
        "p1",
        "BUFF",
      );
      (buff as { spellName?: string }).spellName = "Ray of Frost";
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Mage_Frost,
          auraEvents: [
            buff,
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "205021",
              at(10),
              "p1",
              "p1",
              "DEBUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "205021",
              at(11.5),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("205021", at(10), "e1", "E", "p1", "P"),
            makeSpellCastEvent("205021", at(12.168), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("205021", 10), srcUnitId: "p1" }],
      ) as TUnit;
      const target = makeUnit("e1", {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "205021",
            at(12.168),
            "p1",
            "e1",
            "DEBUFF",
          ),
        ],
      });
      expect(
        reflectedCopyRowsOfPress(u, "205021", at(10), at(12.168), {
          p1: u,
          e1: target,
        } as never).has(buff),
      ).toBe(true);
    });
    it("an open run (REMOVED lost) does not reach a later press's heal", () => {
      const heal = {
        spellId: "375904",
        spellName: "x",
        srcUnitId: "p1",
        destUnitId: "e1",
        amount: 1000,
        logLine: { timestamp: at(101) },
      };
      const u = withMisses(
        makeUnit("p1", {
          spec: CombatUnitSpec.Priest_Discipline,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "375901",
              at(10),
              "p1",
              "p1",
              "DEBUFF",
            ),
          ],
          spellCastEvents: [
            makeSpellCastEvent("375901", at(10), "e1", "E", "p1", "P"),
          ],
        }),
        [{ ...reflect("375901", 10), srcUnitId: "p1" }],
      ) as TUnit;
      u.healOut = [heal] as never;
      expect(
        reflectedCopyRowsOfPress(u, "375901", at(10), at(100)).has(heal),
      ).toBe(false);
    });
  });
});
