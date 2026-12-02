/**
 * Pipeline T372 (GH #225 comment D, Fable deep audit 2026-11-28): a bait the
 * player drew from an enemy's PET is that kicker's bait on the pet's own
 * kick-eaten line. The ledger stored the bait under the enemy player's name
 * while the line's kicker is the interrupt row's own source (the pet), so
 * `baitedThisKickerT` was never set for a pet (605: 0 of 196 pet-source
 * kick-eaten rows). Shape of 2c47e3d5: a Felhunter's Spell Lock 39 ms after
 * the owner's Polymorph bar ended "Interrupted", and a later Spell Lock of
 * the same pet that landed. The key is the unit that threw the kick (codex
 * 85-tk-L4-T372-1 #1: an owner key also gave the pet's line the warlock's
 * own Spell Lock after the pet was sacrificed, be070452 r4).
 */
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { kickEatenEvents } from "../src/analysis/candidateFindings";
import { ownerCastCancels } from "../src/utils/castCancels";
import { isPetCommandKickId } from "../src/utils/enemyInterrupts";
import { analyzeKickAudit } from "../src/utils/kickAudit";
import type { RawStreams } from "../src/utils/rawStreams";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const start = (spellId: string, s: number) => ({
  ...makeSpellCastEvent(spellId, at(s), "e1", "Lock", "p1", "Me"),
  logLine: {
    event: LogEvent.SPELL_CAST_START,
    timestamp: at(s),
    parameters: [],
  },
});

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T372: a baited kick is its line's when the same unit threw it", () => {
  // Polymorph 118: completes twice in 1.4 s, then 28.7 s start → stopped
  // ("Interrupted", no SPELL_INTERRUPT) at 29.57 s, and the warlock's
  // Felhunter throws Spell Lock 19647 at 29.609 s into nothing.
  const owner = makeUnit("p1", {
    name: "Me",
    reaction: CombatUnitReaction.Friendly,
    info: {},
    castStartEvents: [0, 10, 28.7].map((s) => start("118", s)),
    spellCastEvents: [
      makeSpellCastEvent("118", at(1.4), "e1", "Lock", "p1", "Me"),
      makeSpellCastEvent("118", at(11.4), "e1", "Lock", "p1", "Me"),
    ],
  });
  const warlock = makeUnit("e1", {
    name: "Lock",
    reaction: CombatUnitReaction.Hostile,
    info: {},
  });
  const pet = makeUnit("pet1", {
    name: "Khuugrom",
    reaction: CombatUnitReaction.Hostile,
    ownerId: "e1",
    spellCastEvents: [
      makeSpellCastEvent("19647", at(29.609), "p1", "Me", "pet1", "Khuugrom"),
    ],
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const combat: any = {
    startTime: T0,
    endTime: at(120),
    units: { p1: owner, e1: warlock, pet1: pet },
  };
  const streams: RawStreams = {
    available: true,
    manaSamples: [],
    castFailed: [
      {
        tSeconds: 29.57,
        unitGuid: "p1",
        spellId: 118,
        spellName: "Polymorph",
        reason: "Interrupted",
      },
    ],
  };
  const ledger = () =>
    ownerCastCancels({
      owner,
      friends: [owner],
      enemies: [warlock],
      combat,
      rawStreams: streams,
    })!;

  it("the ledger keys the pet's bait by the pet, the unit that threw it", () => {
    expect(
      ledger().baitedKicks.map((b) => [
        b.atSeconds,
        b.kickerId,
        b.kickerName,
        b.kickSpellName,
      ]),
    ).toEqual([[29.609, "pet1", "Lock", "Spell Lock"]]);
  });

  const kick = (over: Record<string, unknown>) => ({
    atSeconds: 106.9,
    lockoutDurationSeconds: 6,
    kickSpellName: "Spell Lock",
    interruptedSpellName: "Polymorph",
    sourceName: "Khuugrom",
    sourceLabel: "Lock's pet",
    postKick: "idle" as const,
    firstActionDelayS: null as number | null,
    switchSpellName: null,
    switchDelayS: null,
    switchWasHardCast: null,
    ...over,
  });
  const facts = (k: ReturnType<typeof kick>) =>
    kickEatenEvents(
      [k],
      { id: "p1", name: "Me" },
      undefined,
      undefined,
      undefined,
      ledger(),
    )[0]!.facts;

  it("the pet's kick-eaten line names its baited kick", () => {
    const f = facts(kick({ sourceId: "pet1" }));
    expect(f.baitedKicks).toBe("1");
    expect(f.baitedThisKickerT).toBe("29.6");
  });

  it("the owner's own line does not take the pet's bait", () => {
    const f = facts(kick({ sourceId: "e1", sourceName: "Lock" }));
    expect(f.baitedKicks).toBe("1");
    expect(f.baitedThisKickerT).toBeUndefined();
  });

  // codex 85-tk-L4-T372-1 #1 (be070452 r4): the pet sacrificed, the warlock
  // throws its own Spell Lock (132409) into a stopped bar — the pet's line
  // must not take that bait
  it("the owner's own Spell Lock is the owner's bait, not the pet's", () => {
    const own = makeUnit("e1", {
      name: "Lock",
      reaction: CombatUnitReaction.Hostile,
      info: {},
      spellCastEvents: [
        makeSpellCastEvent("132409", at(29.609), "p1", "Me", "e1", "Lock"),
      ],
    });
    const quiet = makeUnit("pet1", {
      name: "Khuugrom",
      reaction: CombatUnitReaction.Hostile,
      ownerId: "e1",
    });
    const led = ownerCastCancels({
      owner,
      friends: [owner],
      enemies: [own],
      combat: { ...combat, units: { p1: owner, e1: own, pet1: quiet } },
      rawStreams: streams,
    })!;
    expect(led.baitedKicks.map((b) => b.kickerId)).toEqual(["e1"]);
    const on = (k: ReturnType<typeof kick>) =>
      kickEatenEvents(
        [k],
        { id: "p1", name: "Me" },
        undefined,
        undefined,
        undefined,
        led,
      )[0]!.facts;
    expect(on(kick({ sourceId: "pet1" })).baitedThisKickerT).toBeUndefined();
    expect(
      on(kick({ sourceId: "e1", sourceName: "Lock" })).baitedThisKickerT,
    ).toBe("29.6");
  });

  // codex 85-tk-L4-T372-2 (285aa6d2 r1 shape): the warlock's Command Demon
  // press with no SUCCESS row of the pet — the pet's MISS row names the
  // executor; with no row of the pet at all, the executor is unknown and no
  // line takes the bait
  describe("an owner's command no pet SUCCESS row carried out", () => {
    // a `Pet-` GUID: what `petCommands` reads as a pet
    const PET = "Pet-0-1-1-1-417-0000000001";
    const units = (petMiss: boolean) => {
      // an earlier command the pet carried out: the match establishes 119910
      // as a command of Spell Lock (`petCommands`)
      const lock = makeUnit("e1", {
        name: "Lock",
        reaction: CombatUnitReaction.Hostile,
        info: {},
        spellCastEvents: [
          makeSpellCastEvent("119910", at(5), "p1", "Me", "e1", "Lock"),
          makeSpellCastEvent("119910", at(29.609), "p1", "Me", "e1", "Lock"),
        ],
      });
      const fh = makeUnit(PET, {
        name: "Khuugrom",
        reaction: CombatUnitReaction.Hostile,
        ownerId: "e1",
        spellCastEvents: [
          makeSpellCastEvent("19647", at(5.2), "p1", "Me", PET, "Khuugrom"),
        ],
      });
      // `makeUnit` always starts `missesOut` empty
      fh.missesOut = petMiss
        ? [
            {
              ...makeSpellCastEvent(
                "19647",
                at(29.621),
                "p1",
                "Me",
                PET,
                "Khuugrom",
              ),
              logLine: {
                event: LogEvent.SPELL_MISSED,
                timestamp: at(29.621),
                parameters: [],
              },
              missType: "MISS",
              amount: 0,
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } as any,
          ]
        : [];
      return { lock, fh };
    };
    const withPetRows = (petMiss: boolean) => {
      const { lock, fh } = units(petMiss);
      return ownerCastCancels({
        owner,
        friends: [owner],
        enemies: [lock],
        combat: { ...combat, units: { p1: owner, e1: lock, [PET]: fh } },
        rawStreams: streams,
      })!;
    };
    it("the pet's miss row names the pet as the kick's executor", () => {
      const { lock, fh } = units(true);
      const e = analyzeKickAudit(lock, [owner], {
        ...combat,
        units: { p1: owner, e1: lock, [PET]: fh },
      }).find((x) => Math.abs(x.atSeconds - 29.609) < 0.001);
      expect(e?.kickerUnitId).toBe(PET);
      expect(e?.kickMiss?.missType).toBe("MISS");
    });
    it("a landed command names the interrupt row's own source (285aa6d2 r1)", () => {
      const { lock, fh } = units(false);
      const victim = makeUnit("p1", {
        name: "Me",
        reaction: CombatUnitReaction.Friendly,
        info: {},
        actionIn: [
          {
            ...makeSpellCastEvent(
              "19647",
              at(29.61),
              "p1",
              "Me",
              PET,
              "Khuugrom",
            ),
            logLine: {
              event: LogEvent.SPELL_INTERRUPT,
              timestamp: at(29.61),
              parameters: [],
            },
            extraSpellId: "118",
            extraSpellName: "Polymorph",
          },
        ],
      });
      // the parser writes the row on both sides: the pet's own actionOut is
      // what `kickPressRows` (T279) reads for a command with no pet cast row
      fh.actionOut = [victim.actionIn[0]!];
      const e = analyzeKickAudit(lock, [victim], {
        ...combat,
        units: { p1: victim, e1: lock, [PET]: fh },
      }).find((x) => Math.abs(x.atSeconds - 29.609) < 0.001);
      expect(e?.result).toBe("landed");
      expect(e?.kickerUnitId).toBe(PET);
    });

    // codex 85-tk-L4-T372-5 #1: pet A's IMMUNE on the commanded target
    // 150 ms before the press (the shared matcher's pick) outranks pet B's
    // miss on another target inside the kick's own miss pairing
    it("命令目标上的宠物行先于另一只宠物打在别的目标上的未命中行", () => {
      const PET2 = "Pet-0-1-1-1-417-0000000002";
      const { lock, fh } = units(false);
      const missRow = (
        id: string,
        s: number,
        dest: string,
        destName: string,
        src: string,
        srcName: string,
        missType: string,
      ) =>
        ({
          ...makeSpellCastEvent(id, at(s), dest, destName, src, srcName),
          logLine: {
            event: LogEvent.SPELL_MISSED,
            timestamp: at(s),
            parameters: [],
          },
          missType,
          amount: 0,
        }) as unknown as NonNullable<typeof fh.missesOut>[number];
      fh.missesOut = [
        missRow("19647", 29.459, "p1", "Me", PET, "Khuugrom", "IMMUNE"),
      ];
      lock.missesOut = [
        missRow("119910", 29.61, "p1", "Me", "e1", "Lock", "IMMUNE"),
      ];
      const fh2 = makeUnit(PET2, {
        name: "Zhaagrym",
        reaction: CombatUnitReaction.Hostile,
        ownerId: "e1",
        spellCastEvents: [],
      });
      fh2.missesOut = [
        missRow("19647", 29.7, "p2", "Mate", PET2, "Zhaagrym", "MISS"),
      ];
      const mate = makeUnit("p2", {
        name: "Mate",
        reaction: CombatUnitReaction.Friendly,
        info: {},
      });
      const e = analyzeKickAudit(lock, [owner, mate], {
        ...combat,
        units: { p1: owner, p2: mate, e1: lock, [PET]: fh, [PET2]: fh2 },
      }).find((x) => Math.abs(x.atSeconds - 29.609) < 0.001);
      expect(e?.kickerUnitId).toBe(PET);
    });

    // T279: a command no row of the pet answered, in a round where the pet
    // casts Spell Lock, sent no kick (`kickPressRows`) — no bait at all
    it("no row of the pet: no kick, the owner's line does not take a bait", () => {
      const led = withPetRows(false);
      expect(
        led.baitedKicks.find((x) => Math.abs(x.atSeconds - 29.609) < 0.001),
      ).toBeUndefined();
      const f = kickEatenEvents(
        [kick({ sourceId: "e1", sourceName: "Lock" })],
        { id: "p1", name: "Me" },
        undefined,
        undefined,
        undefined,
        led,
      )[0]!.facts;
      expect(f.baitedThisKickerT).toBeUndefined();
    });

    // codex 85-tk-L4-T372-7 #1: one pet miss answers one command — a second
    // command beside it (no pet Spell Lock cast this round) keeps an unknown
    // executor, and a later pet line does not take its bait
    it("一条宠物未命中行只认一次命令:第二次命令的执行者未知", () => {
      const { lock, fh } = units(false);
      fh.spellCastEvents = [];
      lock.spellCastEvents = [
        makeSpellCastEvent("119910", at(29.309), "p2", "Mate", "e1", "Lock"),
        makeSpellCastEvent("119910", at(29.609), "p1", "Me", "e1", "Lock"),
      ] as unknown as typeof lock.spellCastEvents;
      fh.missesOut = [
        {
          ...makeSpellCastEvent(
            "19647",
            at(29.31),
            "p2",
            "Mate",
            PET,
            "Khuugrom",
          ),
          logLine: {
            event: LogEvent.SPELL_MISSED,
            timestamp: at(29.31),
            parameters: [],
          },
          missType: "MISS",
          amount: 0,
        } as unknown as NonNullable<typeof fh.missesOut>[number],
      ];
      const mate = makeUnit("p2", {
        name: "Mate",
        reaction: CombatUnitReaction.Friendly,
        info: {},
      });
      const entries = analyzeKickAudit(lock, [owner, mate], {
        ...combat,
        units: { p1: owner, p2: mate, e1: lock, [PET]: fh },
      });
      const first = entries.find((x) => Math.abs(x.atSeconds - 29.309) < 0.001);
      const second = entries.find(
        (x) => Math.abs(x.atSeconds - 29.609) < 0.001,
      );
      expect(first?.kickerUnitId).toBe(PET);
      expect(second).toBeDefined();
      expect(second!.kickerUnitId).toBeUndefined();
    });

    // a round where no pet of the owner casts Spell Lock keeps the command
    // (`kickPressRows`, T279); no row names who carried it out: unknown
    it("a kept command no pet row names: executor unknown, no line takes it", () => {
      const { lock, fh } = units(false);
      fh.spellCastEvents = [];
      const led = ownerCastCancels({
        owner,
        friends: [owner],
        enemies: [lock],
        combat: { ...combat, units: { p1: owner, e1: lock, [PET]: fh } },
        rawStreams: streams,
      })!;
      const b = led.baitedKicks.find(
        (x) => Math.abs(x.atSeconds - 29.609) < 0.001,
      );
      expect(b).toBeDefined();
      expect(b!.kickerId).toBeUndefined();
      const f = kickEatenEvents(
        [kick({ sourceId: "e1", sourceName: "Lock" })],
        { id: "p1", name: "Me" },
        undefined,
        undefined,
        undefined,
        led,
      )[0]!.facts;
      expect(f.baitedThisKickerT).toBeUndefined();
    });
  });

  // codex 85-tk-L4-T372-3: the command button is known by the data, not by a
  // pairing the round happens to show
  it("by the data, only Command Demon's Spell Lock button is a pet command", () => {
    expect(isPetCommandKickId("119910")).toBe(true);
    // the warlock's own Spell Lock (Grimoire of Sacrifice), the pet's, and
    // the other effect-only kit rows
    for (const id of ["132409", "19647", "93985", "97547", "347008", "1766"])
      expect([id, isPetCommandKickId(id)]).toEqual([id, false]);
  });

  describe("the warlock's own Spell Lock beside a pet row stays the warlock's (codex -3 #2)", () => {
    const PET = "Pet-0-1-1-1-417-0000000002";
    const run = (petRows: "miss-elsewhere" | "success-early") => {
      const lock = makeUnit("e1", {
        name: "Lock",
        reaction: CombatUnitReaction.Hostile,
        info: {},
        spellCastEvents: [
          ...(petRows === "success-early"
            ? [makeSpellCastEvent("132409", at(3), "p1", "Me", "e1", "Lock")]
            : []),
          makeSpellCastEvent("132409", at(29.609), "p1", "Me", "e1", "Lock"),
        ],
      });
      const fh = makeUnit(PET, {
        name: "Khuugrom",
        reaction: CombatUnitReaction.Hostile,
        ownerId: "e1",
        spellCastEvents:
          petRows === "success-early"
            ? [
                makeSpellCastEvent(
                  "19647",
                  at(2.75),
                  "p1",
                  "Me",
                  PET,
                  "Khuugrom",
                ),
              ]
            : [],
      });
      if (petRows === "miss-elsewhere")
        fh.missesOut = [
          {
            ...makeSpellCastEvent(
              "19647",
              at(29.25),
              "x9",
              "Other",
              PET,
              "Khuugrom",
            ),
            logLine: {
              event: LogEvent.SPELL_MISSED,
              timestamp: at(29.25),
              parameters: [],
            },
            missType: "MISS",
            amount: 0,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          } as any,
        ];
      return ownerCastCancels({
        owner,
        friends: [owner],
        enemies: [lock],
        combat: { ...combat, units: { p1: owner, e1: lock, [PET]: fh } },
        rawStreams: streams,
      })!.baitedKicks.find((b) => Math.abs(b.atSeconds - 29.609) < 0.001)
        ?.kickerId;
    };
    it("a pet's miss on another target 359 ms earlier", () => {
      expect(run("miss-elsewhere")).toBe("e1");
    });
    it("a pet row beside an earlier 132409 of the round", () => {
      expect(run("success-early")).toBe("e1");
    });
    // codex -4 #2: a pet's own Spell Lock 250 ms before the warlock's 132409
    it("a pet's success 250 ms before the warlock's own Spell Lock", () => {
      const lock = makeUnit("e1", {
        name: "Lock",
        reaction: CombatUnitReaction.Hostile,
        info: {},
        spellCastEvents: [
          makeSpellCastEvent("132409", at(29.609), "p1", "Me", "e1", "Lock"),
        ],
      });
      const fh = makeUnit(PET, {
        name: "Khuugrom",
        reaction: CombatUnitReaction.Hostile,
        ownerId: "e1",
        spellCastEvents: [
          makeSpellCastEvent(
            "19647",
            at(29.359),
            "x9",
            "Other",
            PET,
            "Khuugrom",
          ),
        ],
      });
      const led = ownerCastCancels({
        owner,
        friends: [owner],
        enemies: [lock],
        combat: { ...combat, units: { p1: owner, e1: lock, [PET]: fh } },
        rawStreams: streams,
      })!;
      expect(
        led.baitedKicks.find((b) => Math.abs(b.atSeconds - 29.609) < 0.001)
          ?.kickerId,
      ).toBe("e1");
    });
  });

  it("db71ab33 r1 shape: a command button no press of the round paired with a pet row — executor unknown", () => {
    const lock = makeUnit("e1", {
      name: "Lock",
      reaction: CombatUnitReaction.Hostile,
      info: {},
      spellCastEvents: [
        makeSpellCastEvent("119910", at(29.609), "p1", "Me", "e1", "Lock"),
      ],
    });
    const quiet = makeUnit("Pet-0-1-1-1-417-0000000003", {
      name: "Khuugrom",
      reaction: CombatUnitReaction.Hostile,
      ownerId: "e1",
    });
    const led = ownerCastCancels({
      owner,
      friends: [owner],
      enemies: [lock],
      combat: {
        ...combat,
        units: { p1: owner, e1: lock, [quiet.id]: quiet },
      },
      rawStreams: streams,
    })!;
    expect(led.baitedKicks.map((b) => b.kickerId)).toEqual([undefined]);
    const on = (k: ReturnType<typeof kick>) =>
      kickEatenEvents(
        [k],
        { id: "p1", name: "Me" },
        undefined,
        undefined,
        undefined,
        led,
      )[0]!.facts;
    expect(
      on(kick({ sourceId: "e1", sourceName: "Lock" })).baitedThisKickerT,
    ).toBeUndefined();
    // codex -3 #4: nor through the name comparison of a hand-built kick
    expect(on(kick({ sourceName: "Lock" })).baitedThisKickerT).toBeUndefined();
  });

  it("another enemy's line does not", () => {
    const f = facts(kick({ sourceId: "e2", sourceName: "Other" }));
    expect(f.baitedKicks).toBe("1");
    expect(f.baitedThisKickerT).toBeUndefined();
  });

  it("a hand-built kick with no source id keeps the name comparison", () => {
    expect(facts(kick({ sourceName: "Lock" })).baitedThisKickerT).toBe("29.6");
    expect(facts(kick({})).baitedThisKickerT).toBeUndefined();
  });
});
