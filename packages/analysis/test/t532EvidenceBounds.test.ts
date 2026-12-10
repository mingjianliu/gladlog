/**
 * Pipeline T532 (GH #238 items 1, 6, 13): three ends the log never showed,
 * read from the rows it does show.
 *  - Volley 260243: the hunter's own pulse damage 260247 past the 6 s cap;
 *  - Duplicate 1259171: a cast by the creature the application summoned,
 *    past the 20 s cap;
 *  - Eclipse 48517 / 48518 granted by Incarnation: listed again by a
 *    re-stating batch inside Incarnation's 20 s, it is one run.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import {
  APPLICATION_ROW_PAIR_MS,
  appliedRestatesRun,
  buildAuraIntervals,
  GRANTED_AURA_BUDGETS,
  grantedBudgetRestatement,
  officialDurationS,
  OWN_EFFECT_END_EVIDENCE,
} from "../src/utils/auraIntervals";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const buff = (event: LogEvent, id: string, s: number, who: string) =>
  makeAuraEvent(event, id, at(s), who, who, "BUFF");
/** six other auras listed in one instant: a re-stating batch */
const batch = (s: number, who: string) =>
  ["1", "2", "3", "4", "5", "6"].map((n) =>
    buff(LogEvent.SPELL_AURA_APPLIED, `99990${n}`, s, who),
  );
const span = (ivs: ReturnType<typeof buildAuraIntervals>, id: string) =>
  ivs
    .filter((iv) => iv.spellId === id)
    .map((iv) => [iv.fromS, iv.toS, iv.inferredEnd]);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T532 — the tables", () => {
  it("Volley reads its pulses, Duplicate its creature's casts", () => {
    expect(OWN_EFFECT_END_EVIDENCE).toEqual({
      "260243": { ownDamageIds: ["260247"] },
      "1259171": { summonCasts: true },
    });
    expect(APPLICATION_ROW_PAIR_MS).toBe(150);
  });
  it("both Eclipses run on the granting cast's length, and know their own button", () => {
    expect(GRANTED_AURA_BUDGETS).toEqual({
      "48517": {
        castIds: ["102560", "390414", "383410"],
        ownPressIds: ["1233346"],
      },
      "48518": {
        castIds: ["102560", "390414", "383410"],
        ownPressIds: ["1233272"],
      },
    });
    expect(officialDurationS("102560", undefined)).toBe(20);
    expect(officialDurationS("383410", undefined)).toBe(15);
  });
});

describe("T532 — Volley's unlogged end follows the hunter's own pulses", () => {
  const VOLLEY = "260243";
  const round = (
    pulses: number[],
    applied: number[],
    opts: {
      removed?: number;
      pulseId?: string;
      src?: string;
      casts?: number[];
      endS?: number;
      deathS?: number;
    } = {},
  ) => {
    const hunter = makeUnit("h", {
      auraEvents: [
        ...applied.map((s) =>
          buff(LogEvent.SPELL_AURA_APPLIED, VOLLEY, s, "h"),
        ),
        ...(opts.removed === undefined
          ? []
          : [buff(LogEvent.SPELL_AURA_REMOVED, VOLLEY, opts.removed, "h")]),
      ],
      damageOut: pulses.map((s) => ({
        ...makeDamageEvent(at(s), 100, "t1"),
        spellId: opts.pulseId ?? "260247",
        srcUnitId: opts.src ?? "h",
      })),
      spellCastEvents: (opts.casts ?? []).map((s) =>
        makeSpellCastEvent(VOLLEY, at(s), "t1", "Target", "h"),
      ),
    });
    // a Solo Shuffle round ends at its first player death
    const dead = makeUnit("x", {
      info: {} as never,
      deathRecords:
        opts.deathS === undefined
          ? []
          : ([{ timestamp: at(opts.deathS) }] as never),
    });
    const combat = {
      startTime: T0,
      endTime: at(opts.endS ?? 120),
      startInfo: { bracket: "Rated Solo Shuffle" },
      units: { h: hunter, x: dead },
    };
    return span(buildAuraIntervals(hunter, combat), VOLLEY);
  };
  it("no pulse past the cap: 6 s as before", () => {
    expect(round([97, 98, 102.5], [96.914])).toEqual([[96.914, 102.914, true]]);
  });
  it("a pulse 7.512 s in: the end is that pulse, still inferred", () => {
    expect(round([98, 103.4, 104.426], [96.914])).toEqual([
      [96.914, 104.426, true],
    ]);
  });
  it("another spell's damage is no pulse", () => {
    expect(round([104.426], [96.914], { pulseId: "257045" })).toEqual([
      [96.914, 102.914, true],
    ]);
  });
  it("a logged end stands, whatever pulses follow it", () => {
    expect(round([62.046], [55.536], { removed: 58.638 })).toEqual([
      [55.536, 58.638, false],
    ]);
  });
  it("the next Volley's pulses are its own", () => {
    expect(round([24, 25], [10, 23.5])).toEqual([
      [10, 16, true],
      [23.5, 29.5, true],
    ]);
  });
  it("a pulse logged after the round's end is no evidence inside it", () => {
    // 3ba337c9 r5: the deciding death 104.098 s, the log running on to
    // 104.775 s, the last pulse inside the round 103.929 s, one more at
    // 104.426 s
    expect(
      round([103.929, 104.426], [96.914], { endS: 104.775, deathS: 104.098 }),
    ).toEqual([[96.914, 103.929, true]]);
    // a combat that ends there itself
    expect(round([103.929, 104.426], [96.914], { endS: 104.098 })).toEqual([
      [96.914, 103.929, true],
    ]);
  });
  it("the holder gaining a cast is not answered from the cache", () => {
    const hunter = makeUnit("h", {
      auraEvents: [buff(LogEvent.SPELL_AURA_APPLIED, VOLLEY, 10, "h")],
      damageOut: [
        {
          ...makeDamageEvent(at(56), 100, "t1"),
          spellId: "260247",
          srcUnitId: "h",
        },
      ],
      spellCastEvents: [],
    });
    const combat = { startTime: T0, endTime: at(120) };
    expect(span(buildAuraIntervals(hunter, combat), VOLLEY)).toEqual([
      [10, 56, true],
    ]);
    hunter.spellCastEvents.push(
      makeSpellCastEvent(VOLLEY, at(55), "t1", "Target", "h") as never,
    );
    expect(span(buildAuraIntervals(hunter, combat), VOLLEY)).toEqual([
      [10, 16, true],
    ]);
  });
  it("a later Volley cast whose APPLIED the log lacks bounds the first run", () => {
    expect(round([56], [10], { casts: [10, 55] })).toEqual([[10, 16, true]]);
  });
  it("a summon's row under the pulse's id is not the hunter's pulse", () => {
    expect(round([24], [10], { src: "pet" })).toEqual([[10, 16, true]]);
  });
});

describe("T532 — Duplicate's unlogged end follows its creature's casts", () => {
  const DUP = "1259171";
  const round = (
    summons: Array<[number, string]>,
    casts: Record<string, number[]>,
    applied: number[],
    viaMap = false,
  ) => {
    const evoker = makeUnit("e", {
      auraEvents: applied.map((s) =>
        buff(LogEvent.SPELL_AURA_APPLIED, DUP, s, "e"),
      ),
      actionOut: summons.map(([s, creature]) => ({
        logLine: { event: LogEvent.SPELL_SUMMON, timestamp: at(s) },
        timestamp: at(s),
        spellId: DUP,
        srcUnitId: "e",
        destUnitId: creature,
      })),
    } as never);
    const units: Record<string, ReturnType<typeof makeUnit>> = { e: evoker };
    for (const [creature, secs] of Object.entries(casts))
      units[creature] = makeUnit(creature, {
        spellCastEvents: secs.map((s) =>
          makeSpellCastEvent("395160", at(s), "t1", "Target", creature),
        ),
      });
    const combat = { startTime: T0, endTime: at(400), units };
    if (viaMap)
      return span(
        buildAuraIntervals(
          evoker,
          { startTime: T0, endTime: at(400) },
          new Map(Object.entries(units)) as never,
        ),
        DUP,
      );
    return span(buildAuraIntervals(evoker, combat), DUP);
  };
  it("the creature casts 24.014 s in: the end is that cast", () => {
    expect(
      round([[317.602, "c1"]], { c1: [320, 330, 341.616] }, [317.602]),
    ).toEqual([[317.602, 341.616, true]]);
  });
  it("the creature handed over in the casters map alone reads the same", () => {
    expect(
      round([[317.602, "c1"]], { c1: [320, 330, 341.616] }, [317.602], true),
    ).toEqual([[317.602, 341.616, true]]);
  });
  it("a later Duplicate press whose APPLIED the log lacks bounds the first run", () => {
    const evoker = makeUnit("e", {
      auraEvents: [buff(LogEvent.SPELL_AURA_APPLIED, DUP, 10, "e")],
      actionOut: [
        {
          logLine: { event: LogEvent.SPELL_SUMMON, timestamp: at(10) },
          timestamp: at(10),
          spellId: DUP,
          srcUnitId: "e",
          destUnitId: "c1",
        },
      ],
      spellCastEvents: [10, 130].map((s) =>
        makeSpellCastEvent(DUP, at(s), "e", "Evoker", "e"),
      ),
    } as never);
    const c1 = makeUnit("c1", {
      spellCastEvents: [
        makeSpellCastEvent("395160", at(131), "t1", "Target", "c1"),
      ],
    });
    const combat = {
      startTime: T0,
      endTime: at(400),
      units: { e: evoker, c1 },
    };
    expect(span(buildAuraIntervals(evoker, combat), DUP)).toEqual([
      [10, 30, true],
    ]);
  });
  it("no cast past the cap: 20 s as before", () => {
    expect(round([[317.602, "c1"]], { c1: [320, 330] }, [317.602])).toEqual([
      [317.602, 337.602, true],
    ]);
  });
  it("another application's creature proves nothing for this one", () => {
    // c0 belongs to the Duplicate of 250 s and is still casting at 341 s
    expect(
      round(
        [
          [250, "c0"],
          [317.602, "c1"],
        ],
        { c0: [341], c1: [320] },
        [250, 317.602],
      ),
    ).toEqual([
      [250, 270, true],
      [317.602, 337.602, true],
    ]);
  });
  it("a run with no SPELL_SUMMON row at its start reads no creature", () => {
    expect(round([[310, "c1"]], { c1: [341] }, [317.602])).toEqual([
      [317.602, 337.602, true],
    ]);
  });
});

describe("T532 — an Eclipse granted by Incarnation is one run inside its 20 s", () => {
  const SOLAR = "48517";
  const INCARNATION = "102560";
  const round = (o: {
    cast?: [string, number];
    press?: [string, number];
    restated?: number;
    batchAt?: number;
    removed?: number;
  }) => {
    const druid = makeUnit("d", {
      spellCastEvents: [o.cast, o.press]
        .filter((c): c is [string, number] => !!c)
        .map(([id, s]) => makeSpellCastEvent(id, at(s), "d", "Druid", "d")),
      auraEvents: [
        buff(LogEvent.SPELL_AURA_APPLIED, SOLAR, 20.973, "d"),
        ...(o.batchAt === undefined ? [] : batch(o.batchAt, "d")),
        ...(o.restated === undefined
          ? []
          : [buff(LogEvent.SPELL_AURA_APPLIED, SOLAR, o.restated, "d")]),
        ...(o.removed === undefined
          ? []
          : [buff(LogEvent.SPELL_AURA_REMOVED, SOLAR, o.removed, "d")]),
      ],
    });
    const combat = { startTime: T0, endTime: at(120), units: { d: druid } };
    return span(buildAuraIntervals(druid, combat), SOLAR);
  };
  it("listed again 18.2 s in by a batch, removed at 20 s: one run with a logged end", () => {
    expect(
      round({
        cast: [INCARNATION, 20.973],
        restated: 39.196,
        batchAt: 39.196,
        removed: 40.97,
      }),
    ).toEqual([[20.973, 40.97, false]]);
  });
  it("no Incarnation cast at its start: the run ends at 15 s and a new one starts", () => {
    expect(
      round({ restated: 39.196, batchAt: 39.196, removed: 40.97 }),
    ).toEqual([
      [20.973, 35.973, true],
      [39.196, 40.97, false],
    ]);
    // the Eclipse button is no grant
    expect(
      round({
        cast: ["1233346", 20.973],
        restated: 39.196,
        batchAt: 39.196,
        removed: 40.97,
      }),
    ).toEqual([
      [20.973, 35.973, true],
      [39.196, 40.97, false],
    ]);
  });
  it("a lone APPLIED, no batch around it: a new run", () => {
    expect(
      round({ cast: [INCARNATION, 20.973], restated: 39.196, removed: 40.97 }),
    ).toEqual([
      [20.973, 35.973, true],
      [39.196, 40.97, false],
    ]);
  });
  it("listed again past Incarnation's 20 s: a new run", () => {
    expect(
      round({
        cast: [INCARNATION, 20.973],
        restated: 41.5,
        batchAt: 41.5,
        removed: 43,
      }),
    ).toEqual([
      [20.973, 35.973, true],
      [41.5, 43, false],
    ]);
  });
  it("Celestial Alignment grants for its own 15 s, not Incarnation's 20", () => {
    expect(
      round({
        cast: ["383410", 20.973],
        restated: 39.196,
        batchAt: 39.196,
        removed: 40.97,
      }),
    ).toEqual([
      [20.973, 35.973, true],
      [39.196, 40.97, false],
    ]);
  });
  it("the Eclipse button pressed beside the batch row: a new run", () => {
    expect(
      round({
        cast: [INCARNATION, 20.973],
        press: ["1233346", 39.196],
        restated: 39.196,
        batchAt: 39.196,
        removed: 40.97,
      }),
    ).toEqual([
      [20.973, 35.973, true],
      [39.196, 40.97, false],
    ]);
  });
  it("not listed again: the Eclipse still ends at its own 15 s", () => {
    expect(round({ cast: [INCARNATION, 20.973] })).toEqual([
      [20.973, 35.973, true],
    ]);
  });
  it("the outside readers' predicate answers the same", () => {
    const casts = [
      makeSpellCastEvent(INCARNATION, at(20.973), "d", "Druid", "d"),
    ] as never[];
    const holder = {
      id: "d",
      auraEvents: [
        ...batch(39.196, "d"),
        buff(LogEvent.SPELL_AURA_APPLIED, SOLAR, 39.196, "d"),
      ],
    };
    const inBatch = () => true;
    expect(
      grantedBudgetRestatement(casts, SOLAR, at(39.196), at(20.973), inBatch),
    ).toBe(true);
    expect(
      grantedBudgetRestatement(
        casts,
        SOLAR,
        at(39.196),
        at(20.973),
        () => false,
      ),
    ).toBe(false);
    expect(
      grantedBudgetRestatement(
        casts,
        "191587",
        at(39.196),
        at(20.973),
        inBatch,
      ),
    ).toBe(false);
    expect(
      appliedRestatesRun(
        casts,
        holder as never,
        SOLAR,
        "d",
        at(39.196),
        at(20.973),
        15,
      ),
    ).toBe(true);
    expect(
      appliedRestatesRun(
        [],
        holder as never,
        SOLAR,
        "d",
        at(39.196),
        at(20.973),
        15,
      ),
    ).toBe(false);
  });
});
