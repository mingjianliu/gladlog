/* eslint-disable @typescript-eslint/no-explicit-any -- test fixtures */
import { CombatUnitType, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  AURA_SURELY_UP_NEXT_PRESS_LEAD_MS,
  auraRunCapAt,
  auraSurelyUpPastMs,
  auraSurelyUpUntilMs,
} from "../src/utils/auraSurelyUp";
import {
  EFFECT_CHAIN_GAP_S,
  observedEffectEndSeconds,
} from "../src/utils/enemyCDs";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

/**
 * The observed-chain half of ruling A14 = B (triage kick-eaten F-K1): a
 * cast's span ends where its effect aura was seen to end. Avatar 107574
 * (20 s) on its caster.
 */
const T0 = 1_000_000;
const AVATAR = "107574";

function scene(auras: Array<[LogEvent, number, string?]>): {
  caster: ReturnType<typeof makeUnit>;
  combat: never;
} {
  const caster = makeUnit("c1", {
    name: "Caster",
    auraEvents: auras.map(([ev, s, src]) => ({
      ...makeAuraEvent(ev, AVATAR, T0 + s * 1000, "c1", "c1", "BUFF"),
      srcUnitName: src ?? "Caster",
    })),
  } as never);
  const combat = {
    startTime: T0,
    endTime: T0 + 200_000,
    units: { c1: caster },
  } as never;
  return { caster, combat };
}

describe("observedEffectEndSeconds", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("ends at the logged removal, shorter than the official length", () => {
    const { caster, combat } = scene([
      [LogEvent.SPELL_AURA_APPLIED, 10],
      [LogEvent.SPELL_AURA_REMOVED, 14],
    ]);
    expect(observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat)).toBe(
      14,
    );
  });

  it(`a re-application within ${EFFECT_CHAIN_GAP_S} s continues the chain; a later one does not`, () => {
    // a re-statement at the removal's own instant is no occurrence of its
    // own (`auraOffensiveOccurrences` lists none) — the chain continues
    const kept = scene([
      [LogEvent.SPELL_AURA_APPLIED, 10],
      [LogEvent.SPELL_AURA_REMOVED, 30],
      [LogEvent.SPELL_AURA_APPLIED, 30.001],
      [LogEvent.SPELL_AURA_REMOVED, 41],
    ]);
    expect(
      observedEffectEndSeconds(kept.caster, AVATAR, 10, Infinity, kept.combat),
    ).toBe(41);
    const broken = scene([
      [LogEvent.SPELL_AURA_APPLIED, 10],
      [LogEvent.SPELL_AURA_REMOVED, 30],
      [LogEvent.SPELL_AURA_APPLIED, 30.8],
      [LogEvent.SPELL_AURA_REMOVED, 41],
    ]);
    expect(
      observedEffectEndSeconds(
        broken.caster,
        AVATAR,
        10,
        Infinity,
        broken.combat,
      ),
    ).toBe(30);
  });

  it("a re-application inside the gap that the timeline lists as its own (no press) occurrence ends the press's span (fact11 D24 / D30 / D41)", () => {
    // Soul Immolation's shape: removed, then a cast-less proc 0.26 s later —
    // `auraOffensiveOccurrences` prints it as its own occurrence, so the
    // press's span must not run on into it (the burst ledger credited the
    // proc twice)
    const proc = scene([
      [LogEvent.SPELL_AURA_APPLIED, 10],
      [LogEvent.SPELL_AURA_REMOVED, 30],
      [LogEvent.SPELL_AURA_APPLIED, 30.3],
      [LogEvent.SPELL_AURA_REMOVED, 41],
    ]);
    expect(
      observedEffectEndSeconds(proc.caster, AVATAR, 10, Infinity, proc.combat),
    ).toBe(30);
  });

  it("an application logged up to 0.5 s before the cast's success still starts the chain (Sim R1-A window)", () => {
    const { caster, combat } = scene([
      [LogEvent.SPELL_AURA_APPLIED, 9.6],
      [LogEvent.SPELL_AURA_REMOVED, 14],
    ]);
    expect(observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat)).toBe(
      14,
    );
  });

  it("round-1 retest idx 64: removed after the combat's end and past its official length → still up at the end", () => {
    // Avatar 20 s pressed at 150 s, REMOVED at 201 s (after the 200 s end):
    // the log shows it outliving 170 s, so it ran at least to 200
    const { caster, combat } = scene([
      [LogEvent.SPELL_AURA_APPLIED, 150],
      [LogEvent.SPELL_AURA_REMOVED, 201],
    ]);
    expect(
      observedEffectEndSeconds(caster, AVATAR, 150, Infinity, combat),
    ).toBe(200);
    // control (the Kingsbane case): pressed at 190 s, its official end 210 s
    // lies past the combat's end — the clamp says nothing, the official stands
    const late = scene([
      [LogEvent.SPELL_AURA_APPLIED, 190],
      [LogEvent.SPELL_AURA_REMOVED, 205],
    ]);
    expect(
      observedEffectEndSeconds(late.caster, AVATAR, 190, Infinity, late.combat),
    ).toBeNull();
  });

  it("round-1 retest idx 46: another effect id of the cast on the same unit does not continue the chain (Kingsbane 385627 / 394095)", () => {
    const caster = makeUnit("c1", {
      name: "Caster",
      auraEvents: [
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "385627",
            T0 + 131_000,
            "c1",
            "c1",
            "BUFF",
          ),
          srcUnitName: "Caster",
        },
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "394095",
            T0 + 142_000,
            "c1",
            "c1",
            "BUFF",
          ),
          srcUnitName: "Caster",
        },
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "385627",
            T0 + 145_000,
            "c1",
            "c1",
            "BUFF",
          ),
          srcUnitName: "Caster",
        },
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "394095",
            T0 + 149_700,
            "c1",
            "c1",
            "BUFF",
          ),
          srcUnitName: "Caster",
        },
      ],
    } as never);
    const combat = {
      startTime: T0,
      endTime: T0 + 200_000,
      units: { c1: caster },
    } as never;
    expect(
      observedEffectEndSeconds(caster, "385627", 131, Infinity, combat),
    ).toBe(145);
  });

  it("no logged removal is no observation: null, the official length stands", () => {
    const { caster, combat } = scene([[LogEvent.SPELL_AURA_APPLIED, 10]]);
    expect(
      observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat),
    ).toBeNull();
  });

  it("the chain that ends last decides: a shorter buff's removal does not cut an unclosed effect on another unit (codex review: The Hunt)", () => {
    const caster = makeUnit("c1", {
      name: "Caster",
      auraEvents: [
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            AVATAR,
            T0 + 10_000,
            "c1",
            "c1",
            "BUFF",
          ),
          srcUnitName: "Caster",
        },
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            AVATAR,
            T0 + 10_400,
            "c1",
            "c1",
            "BUFF",
          ),
          srcUnitName: "Caster",
        },
      ],
    } as never);
    const target = makeUnit("t1", {
      name: "Target",
      auraEvents: [
        // applied 0.2 s in, never removed: ends at the official-length cap
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            AVATAR,
            T0 + 10_200,
            "c1",
            "t1",
            "DEBUFF",
          ),
          srcUnitName: "Caster",
        },
      ],
    } as never);
    const combat = {
      startTime: T0,
      endTime: T0 + 200_000,
      units: { c1: caster, t1: target },
    } as never;
    expect(
      observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat),
    ).toBeNull();
  });

  // fact10 D11 / D27 (11890839 1:34): a press whose triggered auras include
  // a root — Predator's Wake 1246167's root 370970 logged 1 ms before its
  // damage aura 1246168 — reads its span from the non-root aura, whatever
  // order the log wrote them in
  describe("a triggered root is no chain head (fact10 D11 / D27)", () => {
    const CAST = "1246167";
    const ROOT = "370970";
    const DOT = "1246168";
    const run = (rootFirst: boolean) => {
      const caster = makeUnit("c1", { name: "Caster" } as never);
      const row = (ev: LogEvent, id: string, s: number) => ({
        ...makeAuraEvent(ev, id, T0 + s * 1000, "c1", "t1", "DEBUFF"),
        srcUnitName: "Caster",
      });
      const applies = rootFirst
        ? [
            row(LogEvent.SPELL_AURA_APPLIED, ROOT, 94.5),
            row(LogEvent.SPELL_AURA_APPLIED, DOT, 94.501),
          ]
        : [
            row(LogEvent.SPELL_AURA_APPLIED, DOT, 94.5),
            row(LogEvent.SPELL_AURA_APPLIED, ROOT, 94.501),
          ];
      const target = makeUnit("t1", {
        name: "Target",
        auraEvents: [
          ...applies,
          row(LogEvent.SPELL_AURA_REMOVED, ROOT, 96.5),
          row(LogEvent.SPELL_AURA_REMOVED, DOT, 101.5),
        ],
      } as never);
      const combat = {
        startTime: T0,
        endTime: T0 + 200_000,
        units: { c1: caster, t1: target },
      } as never;
      return observedEffectEndSeconds(caster, CAST, 94.4, Infinity, combat);
    };
    it("root logged first: the damage aura's end", () => {
      expect(run(true)).toBeCloseTo(101.5, 3);
    });
    it("damage aura logged first: the same end", () => {
      expect(run(false)).toBeCloseTo(101.5, 3);
    });
  });

  // FT F13 (9c6ab747): The Hunt's DoT left its player target at 83.9 and sat
  // on a Jade Serpent Statue until 85.1; a kick at 84.7 read the cooldown as
  // still running.
  describe("an effect on a summon is not the player's cooldown running", () => {
    const debuff = (
      ev: LogEvent,
      s: number,
      dest: string,
    ): Record<string, unknown> => ({
      ...makeAuraEvent(ev, AVATAR, T0 + s * 1000, "c1", dest, "DEBUFF"),
      srcUnitName: "Caster",
    });
    const sceneWithSummon = (
      type: CombatUnitType,
      playerAuras: Array<[LogEvent, number]>,
      summonAuras: Array<[LogEvent, number]>,
    ) => {
      const caster = makeUnit("c1", { name: "Caster" });
      const target = makeUnit("t1", {
        name: "Target",
        auraEvents: playerAuras.map(([ev, s]) => debuff(ev, s, "t1")),
      } as never);
      const summon = {
        ...makeUnit("s1", {
          name: "Statue",
          auraEvents: summonAuras.map(([ev, s]) => debuff(ev, s, "s1")),
        } as never),
        type,
      };
      const combat = {
        startTime: T0,
        endTime: T0 + 200_000,
        units: { c1: caster, t1: target, s1: summon },
      } as never;
      return { caster, combat };
    };

    for (const type of [
      CombatUnitType.Guardian,
      CombatUnitType.Pet,
      CombatUnitType.NPC,
    ])
      it(`a copy that outlasts the player's on a unit of type ${CombatUnitType[type]} does not lengthen the span`, () => {
        const { caster, combat } = sceneWithSummon(
          type,
          [
            [LogEvent.SPELL_AURA_APPLIED, 10],
            [LogEvent.SPELL_AURA_REMOVED, 16],
          ],
          [
            [LogEvent.SPELL_AURA_APPLIED, 11.2],
            [LogEvent.SPELL_AURA_REMOVED, 17.2],
          ],
        );
        expect(
          observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat),
        ).toBe(16);
      });

    it("a summon's unclosed copy does not hide the end the log shows on the player", () => {
      const { caster, combat } = sceneWithSummon(
        CombatUnitType.Pet,
        [
          [LogEvent.SPELL_AURA_APPLIED, 10],
          [LogEvent.SPELL_AURA_REMOVED, 16],
        ],
        [[LogEvent.SPELL_AURA_APPLIED, 10.1]],
      );
      expect(
        observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat),
      ).toBe(16);
    });

    it("an effect seen on a summon only is no observation: null, the official length stands", () => {
      const { caster, combat } = sceneWithSummon(
        CombatUnitType.Guardian,
        [],
        [
          [LogEvent.SPELL_AURA_APPLIED, 10],
          [LogEvent.SPELL_AURA_REMOVED, 13],
        ],
      );
      expect(
        observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat),
      ).toBeNull();
    });
  });

  it("another caster's aura, or one that belongs to the next press, is not this cast's", () => {
    const other = scene([
      [LogEvent.SPELL_AURA_APPLIED, 10, "Someone"],
      [LogEvent.SPELL_AURA_REMOVED, 14, "Someone"],
    ]);
    expect(
      observedEffectEndSeconds(
        other.caster,
        AVATAR,
        10,
        Infinity,
        other.combat,
      ),
    ).toBeNull();
    const next = scene([
      [LogEvent.SPELL_AURA_APPLIED, 40],
      [LogEvent.SPELL_AURA_REMOVED, 44],
    ]);
    // pressed at 39 and again at 40: the aura at 40 is the second press's
    expect(
      observedEffectEndSeconds(next.caster, AVATAR, 39, 40, next.combat),
    ).toBeNull();
  });

  describe("pipeline T122: an effect laid along the press's own flight", () => {
    // Breath of Eons 442204: the flight aura on its caster for 3.75 s, its
    // Temporal Wound 409560 on the players it crosses (5e61152f 0:19: the
    // first one 2.004 s after the press, the last 3.2 s, each on to 0:32+)
    const BOE = "442204";
    const WOUND = "409560";
    function flight(
      woundAtS: number,
      woundEndS: number,
      flightEndS = 13.75,
    ): { caster: ReturnType<typeof makeUnit>; combat: never } {
      const row = (
        ev: LogEvent,
        id: string,
        s: number,
        dest: string,
        type: "BUFF" | "DEBUFF",
      ) => ({
        ...makeAuraEvent(ev, id, T0 + s * 1000, "c1", dest, type),
        srcUnitName: "Caster",
      });
      const caster = makeUnit("c1", {
        name: "Caster",
        auraEvents: [
          row(LogEvent.SPELL_AURA_APPLIED, BOE, 10, "c1", "BUFF"),
          row(LogEvent.SPELL_AURA_REMOVED, BOE, flightEndS, "c1", "BUFF"),
        ],
      } as never);
      const victim = makeUnit("v1", {
        name: "Victim",
        auraEvents: [
          row(LogEvent.SPELL_AURA_APPLIED, WOUND, woundAtS, "v1", "DEBUFF"),
          row(LogEvent.SPELL_AURA_REMOVED, WOUND, woundEndS, "v1", "DEBUFF"),
        ],
      } as never);
      const combat = {
        startTime: T0,
        endTime: T0 + 200_000,
        units: { c1: caster, v1: victim },
      } as never;
      return { caster, combat };
    }

    it("a wound that landed 2.004 s after the press, inside the flight, ends the span", () => {
      const { caster, combat } = flight(12.004, 22.457);
      expect(observedEffectEndSeconds(caster, BOE, 10, Infinity, combat)).toBe(
        22.457,
      );
    });

    it("a wound that landed after the flight ended is not this press's: the flight's end stands", () => {
      const { caster, combat } = flight(14.2, 24.2);
      expect(observedEffectEndSeconds(caster, BOE, 10, Infinity, combat)).toBe(
        13.75,
      );
    });

    it("the cast's own id on another unit gets no flight extension", () => {
      // only an effect aura of the press rides its flight; the cast id's own
      // aura on someone else still has to start in the press's window
      const row = (ev: LogEvent, s: number, dest: string) => ({
        ...makeAuraEvent(ev, BOE, T0 + s * 1000, "c1", dest, "BUFF"),
        srcUnitName: "Caster",
      });
      const caster = makeUnit("c1", {
        name: "Caster",
        auraEvents: [
          row(LogEvent.SPELL_AURA_APPLIED, 10, "c1"),
          row(LogEvent.SPELL_AURA_REMOVED, 13.75, "c1"),
        ],
      } as never);
      const ally = makeUnit("a1", {
        name: "Ally",
        auraEvents: [
          row(LogEvent.SPELL_AURA_APPLIED, 12.5, "a1"),
          row(LogEvent.SPELL_AURA_REMOVED, 30, "a1"),
        ],
      } as never);
      const combat = {
        startTime: T0,
        endTime: T0 + 200_000,
        units: { c1: caster, a1: ally },
      } as never;
      expect(observedEffectEndSeconds(caster, BOE, 10, Infinity, combat)).toBe(
        13.75,
      );
    });
  });
});

describe("T308: a life the log never closes, shown still up past its official end", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  // Avatar 20 s pressed at 10 s, no REMOVED; the round's log ends at 60 s
  const open = (extra: Array<[LogEvent, number]>, damage: number[] = []) => {
    const { caster, combat } = scene([
      [LogEvent.SPELL_AURA_APPLIED, 10],
      ...extra,
    ]);
    (combat as any).endTime = T0 + 60_000;
    (caster as any).damageOut = damage.map((s) => ({
      srcUnitId: "c1",
      destUnitId: "e1",
      spellId: AVATAR,
      spellName: "Avatar",
      logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T0 + s * 1000 },
    }));
    return { caster, combat };
  };

  it("no evidence past the official end: the official end stands (null)", () => {
    const { caster, combat } = open([]);
    expect(
      observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat),
    ).toBeNull();
  });

  it("its own REFRESH past the official end: it ran on for the length that REFRESH renewed (ruling (B))", () => {
    const { caster, combat } = open([[LogEvent.SPELL_AURA_REFRESH, 33]]);
    expect(observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat)).toBe(
      53,
    );
  });

  it("a row under its name past the official end: to that row (ruling (B)); a next press before it leaves no evidence", () => {
    const { caster, combat } = open([], [35]);
    expect(observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat)).toBe(
      35,
    );
    expect(observedEffectEndSeconds(caster, AVATAR, 10, 50, combat)).toBe(35);
    expect(observedEffectEndSeconds(caster, AVATAR, 10, 34, combat)).toBeNull();
  });

  /** the builder's run of the life applied at 10 s (pipeline T341) */
  const runOf = (u: ReturnType<typeof open>) =>
    auraRunCapAt(u.caster, u.combat, "c1", AVATAR, T0 + 10_000);

  it("evidence inside the cap's own second is none; a re-APPLIED opens the builder's next run — read up to it, nothing past it", () => {
    const none = open([]);
    expect(runOf(none)).toEqual({
      anchors: [{ atMs: T0 + 10_000, capMs: T0 + 30_000 }],
    });
    expect(
      auraSurelyUpPastMs(
        none.caster,
        none.caster,
        AVATAR,
        AVATAR,
        T0 + 30_000,
        T0 + 60_000,
        { run: runOf(none) },
      ),
    ).toBe(false);
    const near = open([], [30.6]);
    expect(
      auraSurelyUpPastMs(
        near.caster,
        near.caster,
        AVATAR,
        AVATAR,
        T0 + 30_000,
        T0 + 60_000,
        { run: runOf(near) },
      ),
    ).toBe(false);
    // the 40 s APPLIED is a run of its own (the builder's split): the caller
    // reads up to it, and the 45 s row is that run's
    const lost = open([[LogEvent.SPELL_AURA_APPLIED, 40]], [45]);
    expect(runOf(lost)?.anchors.at(-1)?.capMs).toBe(T0 + 30_000);
    expect(
      auraSurelyUpPastMs(
        lost.caster,
        lost.caster,
        AVATAR,
        AVATAR,
        T0 + 30_000,
        T0 + 40_000,
        { run: runOf(lost) },
      ),
    ).toBe(false);
    const before = open([[LogEvent.SPELL_AURA_APPLIED, 40]], [35]);
    expect(
      auraSurelyUpPastMs(
        before.caster,
        before.caster,
        AVATAR,
        AVATAR,
        T0 + 30_000,
        T0 + 40_000,
        { run: runOf(before) },
      ),
    ).toBe(true);
  });
});

describe("T341: the ledger reads the run that holds the press's application (codex 85-tk-L2-T341-1 #3 / #5)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  // Avatar 20 s pressed at 10 s, no REMOVED, APPLIED again at 35 s
  const twice = (damage: number[]) => {
    const { caster, combat } = scene([
      [LogEvent.SPELL_AURA_APPLIED, 10],
      [LogEvent.SPELL_AURA_APPLIED, 35],
    ]);
    (combat as any).endTime = T0 + 60_000;
    (caster as any).damageOut = damage.map((sec) => ({
      srcUnitId: "c1",
      destUnitId: "e1",
      spellId: AVATAR,
      spellName: "Avatar",
      logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T0 + sec * 1000 },
    }));
    return { caster, combat };
  };
  it("the later run's opening row, and a hit in its own millisecond, prove nothing of the first", () => {
    const none = twice([35]);
    expect(
      observedEffectEndSeconds(none.caster, AVATAR, 10, Infinity, none.combat),
    ).toBeNull();
  });
  it("a hit of the first run before the second opened is evidence, to that hit", () => {
    const one = twice([33]);
    expect(
      observedEffectEndSeconds(one.caster, AVATAR, 10, Infinity, one.combat),
    ).toBe(33);
  });
});

describe("T308: what is and is not evidence (codex 85-tk-L5-T308-1)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const CAP = T0 + 30_000;
  const END = T0 + 60_000;
  const row = (s: number, extra: Record<string, unknown> = {}) => ({
    srcUnitId: "c1",
    destUnitId: "e1",
    spellId: AVATAR,
    spellName: "Avatar",
    logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T0 + s * 1000 },
    ...extra,
  });
  const caster = (rows: unknown[], auras: unknown[] = []) =>
    ({ id: "c1", damageOut: rows, healOut: [], auraEvents: auras }) as never;
  it("#1: a row inside the next press's lead is that press's own", () => {
    const next = T0 + 50_000;
    const lead = AURA_SURELY_UP_NEXT_PRESS_LEAD_MS / 1000;
    expect(
      auraSurelyUpPastMs(
        caster([row(50 - lead / 2)]),
        caster([]),
        AVATAR,
        AVATAR,
        CAP,
        next,
        { run: undefined, nextPressMs: next },
      ),
    ).toBe(false);
    expect(
      auraSurelyUpPastMs(
        caster([row(50 - 2 * lead)]),
        caster([]),
        AVATAR,
        AVATAR,
        CAP,
        next,
        { run: undefined, nextPressMs: next },
      ),
    ).toBe(true);
  });
  it("#2: another unit's copy — only hits on the holder count", () => {
    const holder = { id: "e1", auraEvents: [] } as never;
    const other = { id: "e2", auraEvents: [] } as never;
    const c = caster([row(40)]);
    const none = { run: undefined };
    expect(auraSurelyUpPastMs(c, holder, AVATAR, AVATAR, CAP, END, none)).toBe(
      true,
    );
    expect(auraSurelyUpPastMs(c, other, AVATAR, AVATAR, CAP, END, none)).toBe(
      false,
    );
  });
  it("#8: an absorbed swing names the victim's shield, no row of the caster's", () => {
    const absorbed = row(40, {
      logLine: { event: LogEvent.SPELL_ABSORBED, timestamp: T0 + 40_000 },
    });
    expect(
      auraSurelyUpPastMs(
        caster([absorbed]),
        caster([]),
        AVATAR,
        AVATAR,
        CAP,
        END,
        { run: undefined },
      ),
    ).toBe(false);
  });
  it("#7: a re-broadcast pair mid-life is no lost end — the builder's run, refreshed at 40 s, is the evidence", () => {
    const a = (ev: LogEvent, s: number) => ({
      ...makeAuraEvent(ev, AVATAR, T0 + s * 1000, "c1", "c1", "BUFF"),
      srcUnitName: "Caster",
    });
    const holder = makeUnit("c1", {
      name: "Caster",
      auraEvents: [
        a(LogEvent.SPELL_AURA_APPLIED, 10),
        a(LogEvent.SPELL_AURA_REMOVED, 35),
        a(LogEvent.SPELL_AURA_APPLIED, 35),
        a(LogEvent.SPELL_AURA_REFRESH, 40),
      ],
    } as never);
    const run = auraRunCapAt(
      holder,
      { startTime: T0, endTime: END, units: { c1: holder } },
      "c1",
      AVATAR,
      T0 + 10_000,
    );
    // the re-broadcast pair is no anchor; the 40 s REFRESH is
    expect(run?.anchors).toEqual([
      { atMs: T0 + 10_000, capMs: T0 + 30_000 },
      { atMs: T0 + 40_000, capMs: T0 + 60_000 },
    ]);
    expect(
      auraSurelyUpPastMs(holder, holder, AVATAR, AVATAR, CAP, END, { run }),
    ).toBe(true);
  });
});

describe("T308: a copy shown still up outranks a closed one (codex 85-tk-L5-T308-1 #5)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  it("the caster's unclosed copy, refreshed past its cap, beats another copy's REMOVED", () => {
    const a = (ev: LogEvent, s: number, dest: string) => ({
      ...makeAuraEvent(ev, AVATAR, T0 + s * 1000, "c1", dest, "BUFF"),
      srcUnitName: "Caster",
    });
    const caster = makeUnit("c1", {
      name: "Caster",
      auraEvents: [
        a(LogEvent.SPELL_AURA_APPLIED, 10, "c1"),
        a(LogEvent.SPELL_AURA_REFRESH, 33, "c1"),
      ],
    } as never);
    const mate = makeUnit("c2", {
      name: "Mate",
      auraEvents: [
        a(LogEvent.SPELL_AURA_APPLIED, 10.5, "c2"),
        // closed at 50 s, before the caster's copy's evidence end (its
        // REFRESH at 33 s + 20 s): the closed copy outranked it before the fix
        a(LogEvent.SPELL_AURA_REMOVED, 50, "c2"),
      ],
    } as never);
    const combat = {
      startTime: T0,
      endTime: T0 + 60_000,
      units: { c1: caster, c2: mate },
    } as never;
    expect(observedEffectEndSeconds(caster, AVATAR, 10, Infinity, combat)).toBe(
      53,
    );
  });
});

describe("T308 round 2: the predicate's own limits (codex 85-tk-L5-T308-1b)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  it("#1: a row of the press's OTHER effect aura says nothing of this one", () => {
    const c = {
      id: "c1",
      damageOut: [
        {
          srcUnitId: "c1",
          destUnitId: "e1",
          spellId: "274838",
          spellName: "Feral Frenzy",
          logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T0 + 14_000 },
        },
      ],
      healOut: [],
      auraEvents: [],
    } as never;
    const read = (other?: ReadonlySet<string>) =>
      auraSurelyUpPastMs(c, c, "274837", "274837", T0 + 11_000, T0 + 60_000, {
        run: undefined,
        otherAuraIds: other,
      });
    expect(read()).toBe(true);
    expect(read(new Set(["274838"]))).toBe(false);
  });
  it("#4: the run-on stops at the holder's first death after the cap", () => {
    const holder = {
      deathRecords: [{ timestamp: T0 + 5_000 }, { timestamp: T0 + 40_000 }],
    } as never;
    expect(auraSurelyUpUntilMs(holder, T0 + 30_000, T0 + 60_000)).toBe(
      T0 + 40_000,
    );
    expect(auraSurelyUpUntilMs({}, T0 + 30_000, T0 + 60_000)).toBe(T0 + 60_000);
  });
});
