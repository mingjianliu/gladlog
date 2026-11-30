import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import {
  castBarsOfCooldown,
  castBarStartsInRound,
  castBarStartsOf,
  ownerCastCancels,
} from "../src/utils/castCancels";
import { analyzeKickAudit } from "../src/utils/kickAudit";
import type { RawStreams } from "../src/utils/rawStreams";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const start = (spellId: string, s: number) => ({
  ...makeSpellCastEvent(spellId, at(s), "e1", "Enemy", "p1", "Me"),
  logLine: {
    event: LogEvent.SPELL_CAST_START,
    timestamp: at(s),
    parameters: [],
  },
});
const fail = (spellId: string, s: number, reason: string) => ({
  tSeconds: s,
  unitGuid: "p1",
  spellId: Number(spellId),
  spellName: spellId,
  reason,
});

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("ownerCastCancels", () => {
  // Flash Heal 2061: completes in 1.5 s twice (median 1.5 s), then
  //  10 s start → "Interrupted" at 10.6 s            → cancel, 40 %
  //  20 s start → "被打断\r" at 20.9 s (CRLF log)      → cancel, 60 %
  //  30 s start → "Interrupted" at 30.5 s, stunned    → CC, not a cancel
  //  40 s start → "Target not in line of sight"       → not a cancel
  //  50 s start → cancelled at 50.3 s, then an enemy Kick at 50.6 s that hit
  //               nothing → a baited kick
  const owner = makeUnit("p1", {
    name: "Me",
    reaction: CombatUnitReaction.Friendly,
    info: {}, // a real player: kickAudit only audits kicks on players
    castStartEvents: [0, 4, 10, 20, 30, 40, 50].map((s) => start("2061", s)),
    spellCastEvents: [
      makeSpellCastEvent("2061", at(1.5), "p1", "Me", "p1", "Me"),
      makeSpellCastEvent("2061", at(5.5), "p1", "Me", "p1", "Me"),
    ],
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", at(30.5), "e1", "p1"),
    ],
  });
  const enemy = makeUnit("e1", {
    name: "Enemy",
    reaction: CombatUnitReaction.Hostile,
    info: {},
    spellCastEvents: [
      makeSpellCastEvent("1766", at(50.6), "p1", "Me", "e1", "Enemy"),
    ],
  });
  const combat: any = {
    startTime: T0,
    endTime: at(120),
    units: { p1: owner, e1: enemy },
  };
  const streams: RawStreams = {
    available: true,
    manaSamples: [],
    castFailed: [
      fail("2061", 10.6, "Interrupted"),
      fail("2061", 20.9, "被打断\r"),
      fail("2061", 30.5, "Interrupted"),
      fail("2061", 40.9, "Target not in line of sight"),
      fail("2061", 50.3, "Interrupted"),
    ],
  };

  // pipeline T194 (review 85-tk-L5-T194-1 #2): the kick audit reads a
  // stopped bar's own stop instant through the cast-bar reader, as this
  // ledger does — a Shadowmeld of the kicker's side at the stop is the
  // target going away for both readers: no cancel counted, no baited kick.
  // One away from the stop (here before the bar) changes neither.
  it("a target-drop press at the stop: the ledger and the kick audit agree it was no fake", () => {
    const withMeld = (atS: number) => {
      const mate = makeUnit("e2", {
        name: "Mate",
        reaction: CombatUnitReaction.Hostile,
        info: {},
        spellCastEvents: [
          makeSpellCastEvent("58984", at(atS), "e2", "Mate", "e2", "Mate"),
        ],
      });
      return ownerCastCancels({
        owner,
        friends: [owner],
        enemies: [enemy, mate],
        combat: { ...combat, units: { p1: owner, e1: enemy, e2: mate } },
        rawStreams: streams,
      })!;
    };
    // the bar began at 50 s, was stopped at 50.3 s, the kick came at 50.6 s
    const away = withMeld(49);
    expect(away.baitedKicks.map((b) => b.atSeconds)).toEqual([50.6]);
    const atStop = withMeld(50.3);
    expect(atStop.baitedKicks).toEqual([]);
    expect(atStop.cancels.length).toBe(away.cancels.length - 1);
  });

  it("counts self-cancels with progress, skips CC / other reasons, finds the baited kick", () => {
    const r = ownerCastCancels({
      owner,
      friends: [owner],
      enemies: [enemy],
      combat,
      rawStreams: streams,
    })!;
    expect(r.hardcasts).toBe(7);
    // the shared cast-bar reading (CC USE's `cast bar started N×` and the
    // kit's `[UNUSED — started N×, never finished]` count the same rows)
    const bars = castBarStartsOf(owner, T0);
    expect(bars.map((s) => [s.id, s.t])).toEqual(
      [0, 4, 10, 20, 30, 40, 50].map((s) => ["2061", s]),
    );
    // inside a round only, both ends included, in seconds since its start
    expect(
      castBarStartsInRound(owner, { startTime: at(4), endTime: at(30) }).map(
        (s) => s.t,
      ),
    ).toEqual([0, 6, 16, 26]);
    // a bar is a cooldown's when its completed cast would be a press of it
    expect(
      castBarsOfCooldown(bars, owner, {
        spellId: "2061",
        spellName: "Flash Heal",
      }),
    ).toHaveLength(7);
    expect(
      castBarsOfCooldown(bars, owner, { spellId: "51514", spellName: "Hex" }),
    ).toHaveLength(0);
    expect(r.cancels.map((c) => [c.startS, c.progressPct])).toEqual([
      [10, 40],
      [20, 60],
      [50, 20],
    ]);
    expect(r.baitedKicks.map((b) => b.atSeconds)).toEqual([50.6]);
  });

  // GH #225 B3 (pipeline T375, 3c8cd2a3 r0 2:33.46): a Solar Beam the log
  // writes no aura for, sent after the owner stopped a bar, silenced them —
  // their next press was refused as silenced. The kick landed: the audit
  // says so, and it is no baited kick.
  it("a kick whose aura-less silence the owner's refusal proves is no bait", () => {
    const druid = makeUnit("e1", {
      name: "Enemy",
      reaction: CombatUnitReaction.Hostile,
      info: {},
      spellCastEvents: [
        makeSpellCastEvent("78675", at(50.6), "p1", "Me", "e1", "Enemy"),
      ],
    });
    const run = (refused: boolean) => {
      const rawStreams: RawStreams = {
        ...streams,
        castFailed: [
          ...streams.castFailed,
          ...(refused
            ? [fail("2061", 51.2, "Can't do that while silenced")]
            : []),
        ],
      };
      const c = { ...combat, units: { p1: owner, e1: druid } };
      return {
        audit: analyzeKickAudit(druid, [owner], c, rawStreams).map(
          (k) => k.result,
        ),
        baited: ownerCastCancels({
          owner,
          friends: [owner],
          enemies: [druid],
          combat: c,
          rawStreams,
        })!.baitedKicks.map((b) => b.atSeconds),
      };
    };
    expect(run(true)).toEqual({ audit: ["silenced"], baited: [] });
    // no refusal: nothing proves the silence, the stopped bar makes a juke
    expect(run(false)).toEqual({ audit: ["juked"], baited: [50.6] });
  });

  // codex 85-tk-L7-T375-1 #3: a Wailing Arrow pressed in the Counter Shot's
  // ms proves its own silence, not the kick's
  it("B3:同一毫秒另一个技能的沉默不算这次打断命中", () => {
    const hunter = makeUnit("e1", {
      name: "Enemy",
      reaction: CombatUnitReaction.Hostile,
      info: {},
      spellCastEvents: [
        makeSpellCastEvent("147362", at(50.6), "p1", "Me", "e1", "Enemy"),
        makeSpellCastEvent("392060", at(50.6), "p1", "Me", "e1", "Enemy"),
      ],
    });
    const rawStreams: RawStreams = {
      ...streams,
      castFailed: [
        ...streams.castFailed,
        fail("2061", 51.2, "Can't do that while silenced"),
      ],
    };
    const c = { ...combat, units: { p1: owner, e1: hunter } };
    expect(
      analyzeKickAudit(hunter, [owner], c, rawStreams)
        .filter((k) => k.kickSpellId === "147362")
        .map((k) => k.result),
    ).toEqual(["juked"]);
  });

  it("does not credit a juked kick that followed a CC'd or line-of-sight-failed cast", () => {
    // Kicks right after the stunned (30.5 s) and LoS-failed (40.9 s) casts:
    // kickAudit calls both "juked", neither follows a cancel.
    const e2 = {
      ...enemy,
      spellCastEvents: [
        makeSpellCastEvent("1766", at(30.8), "p1", "Me", "e1", "Enemy"),
        makeSpellCastEvent("1766", at(41.2), "p1", "Me", "e1", "Enemy"),
      ],
    };
    const r = ownerCastCancels({
      owner,
      friends: [owner],
      enemies: [e2 as never],
      combat: { ...combat, units: { p1: owner, e1: e2 } },
      rawStreams: streams,
    })!;
    expect(r.baitedKicks).toEqual([]);
  });

  // codex review 2026-09-26: each fixture below fails on the pre-fix code.
  const run = (o: any, e: any[], failed: any[]) =>
    ownerCastCancels({
      owner: o,
      friends: [o],
      enemies: e,
      combat: {
        ...combat,
        units: Object.fromEntries([o, ...e].map((u) => [u.id, u])),
      },
      rawStreams: { ...streams, castFailed: failed },
    })!;

  // Triage 2026-09-29 kick-eaten F-K10b, user ruling A′17.
  it("a cast broken by a landed enemy displacement is not the owner's own stop (138e632d @116.9, Typhoon)", () => {
    // one completed bar (1.5 s), then a bar stopped at 10.6 s
    const base = {
      ...owner,
      castStartEvents: [0, 10].map((s) => start("2061", s)),
      spellCastEvents: [
        makeSpellCastEvent("2061", at(1.5), "p1", "Me", "p1", "Me"),
      ],
      auraEvents: [],
    };
    const failed = [fail("2061", 10.6, "Interrupted")];
    // control: nothing around it → a cancel
    expect(run(base, [enemy], failed).cancels).toHaveLength(1);
    // the Typhoon daze aura lands on the owner at the same instant
    const dazed = {
      ...base,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "61391",
          at(10.6),
          "e1",
          "p1",
        ),
      ],
    };
    expect(run(dazed, [enemy], failed).cancels).toHaveLength(0);
    // damage of a knockback (Thunderstorm 51490) taken by the owner
    const knocked = {
      ...base,
      damageIn: [
        {
          timestamp: at(10.5),
          spellId: "51490",
          srcUnitId: "e1",
          destUnitId: "p1",
        },
      ],
    };
    expect(run(knocked as never, [enemy], failed).cancels).toHaveLength(0);
    // a displacement outside CANCEL_CC_NEAR_S does not explain the stop
    const late = {
      ...base,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "61391",
          at(11.2),
          "e1",
          "p1",
        ),
      ],
    };
    expect(run(late, [enemy], failed).cancels).toHaveLength(1);
  });

  it("a displacement that MISSED the owner does not excuse the stop — the owner was not moved (codex fixture)", () => {
    const immune = {
      ...owner,
      castStartEvents: [0, 10].map((s) => start("2061", s)),
      spellCastEvents: [
        makeSpellCastEvent("2061", at(1.5), "p1", "Me", "p1", "Me"),
      ],
      auraEvents: [],
      // Typhoon 132469 logged as SPELL_MISSED IMMUNE on the owner
      missesIn: [
        {
          timestamp: at(10.6),
          spellId: "132469",
          srcUnitId: "e1",
          destUnitId: "p1",
          missType: "IMMUNE",
          amount: 0,
        },
      ],
    };
    expect(
      run(immune as never, [enemy], [fail("2061", 10.6, "Interrupted")])
        .cancels,
    ).toHaveLength(1);
  });

  describe("a bar stopped by an enemy's Feign Death is no cancel (fact7 D31)", () => {
    const FEIGN_AURA = "202748";
    const CYCLONE = "33786";
    const run = (enemyOverrides: Record<string, unknown>) => {
      const me = makeUnit("p1", {
        name: "Me",
        reaction: CombatUnitReaction.Friendly,
        info: {},
        castStartEvents: [start(CYCLONE, 10)],
      });
      const hunter = Object.assign(
        makeUnit("e1", {
          name: "Hunter",
          reaction: CombatUnitReaction.Hostile,
          info: {},
        }),
        enemyOverrides,
      );
      return ownerCastCancels({
        owner: me,
        friends: [me],
        enemies: [hunter],
        combat: {
          startTime: T0,
          endTime: at(120),
          units: { p1: me, e1: hunter },
        } as never,
        rawStreams: {
          available: true,
          manaSamples: [],
          castFailed: [fail(CYCLONE, 10.9, "Interrupted")],
        },
      })!;
    };

    it("163de8f1 1:48: the Survival Tactics aura in the stop's millisecond", () => {
      expect(
        run({
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              FEIGN_AURA,
              at(10.9),
              "e1",
              "e1",
            ),
          ],
        }).cancels,
      ).toEqual([]);
    });

    it("a hunter without the talent: only the unconscious UNIT_DIED row", () => {
      expect(
        run({
          unconsciousRecords: [
            {
              event: LogEvent.UNIT_DIED,
              timestamp: at(10.92),
              parameters: [],
            },
          ],
        }).cancels,
      ).toEqual([]);
    });

    it("a feign farther off than CANCEL_CC_NEAR_S leaves the cancel alone", () => {
      expect(
        run({
          unconsciousRecords: [
            { event: LogEvent.UNIT_DIED, timestamp: at(11.3), parameters: [] },
          ],
        }).cancels.map((c) => c.spellId),
      ).toEqual([CYCLONE]);
    });

    it("the aura's REMOVED is no feign", () => {
      expect(
        run({
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              FEIGN_AURA,
              at(10.9),
              "e1",
              "e1",
            ),
          ],
        }).cancels.map((c) => c.spellId),
      ).toEqual([CYCLONE]);
    });
  });

  it("pairs a success only inside its own start window", () => {
    // Starts at 0 and 1 s, one success at 2 s: only the 1 s start completed
    // (1.0 s), so a 0.5 s cancel at 10 s is 50 % — not 25 % (the old lookup
    // let the 0 s start claim the same success as a 2.0 s bar).
    // The 0 s bar itself, replaced by the 1 s one with no row of its own,
    // is a stop the log wrote no row for (T47): a cancel with no progress.
    const o2 = {
      ...owner,
      castStartEvents: [0, 1, 10].map((s) => start("2061", s)),
      spellCastEvents: [
        makeSpellCastEvent("2061", at(2), "p1", "Me", "p1", "Me"),
      ],
      auraEvents: [],
    };
    expect(
      run(o2, [], [fail("2061", 10.5, "Interrupted")]).cancels.map((c) => [
        c.startS,
        c.progressPct,
      ]),
    ).toEqual([
      [0, null],
      [10, 50],
    ]);
  });

  it("drops a progress estimate above 100 %", () => {
    const o2 = {
      ...owner,
      castStartEvents: [0, 10].map((s) => start("2061", s)),
      spellCastEvents: [
        makeSpellCastEvent("2061", at(1), "p1", "Me", "p1", "Me"),
      ],
      auraEvents: [],
    };
    expect(
      run(o2, [], [fail("2061", 11.5, "Interrupted")]).cancels[0]!.progressPct,
    ).toBeNull();
  });

  it("never credits a kick to a cast that started after it", () => {
    // A starts 60, fails on line of sight 60.5; the kick misses at 60.8; B
    // starts 60.9 and is cancelled at 61.0 — the kick was not aimed at B.
    const o2 = {
      ...owner,
      castStartEvents: [start("2061", 60), start("2061", 60.9)],
      spellCastEvents: [],
      auraEvents: [],
    };
    const e2 = {
      ...enemy,
      spellCastEvents: [
        makeSpellCastEvent("1766", at(60.8), "p1", "Me", "e1", "Enemy"),
      ],
    };
    const r = run(
      o2,
      [e2],
      [
        fail("2061", 60.5, "Target not in line of sight"),
        fail("2061", 61.0, "Interrupted"),
      ],
    );
    expect(r.cancels.map((c) => c.startS)).toEqual([60.9]);
    expect(r.baitedKicks).toEqual([]);
  });

  it("joins a juked kick by GUID, not by name", () => {
    // The kick targets p2, a different unit with the owner's name.
    const e2 = {
      ...enemy,
      spellCastEvents: [
        makeSpellCastEvent("1766", at(50.6), "p2", "Me", "e1", "Enemy"),
      ],
    };
    const twin = { ...owner, id: "p2", castStartEvents: [start("2061", 50)] };
    const r = ownerCastCancels({
      owner,
      friends: [owner, twin as never],
      enemies: [e2 as never],
      combat: { ...combat, units: { p1: owner, p2: twin, e1: e2 } },
      rawStreams: streams,
    })!;
    expect(r.baitedKicks).toEqual([]);
  });

  // FT I11 (b): stops the player did not choose.
  it('a cast bar the owner\'s own death ended is not a cancel (0fe0e2e2 0:43: the "Interrupted" row 24 ms before UNIT_DIED)', () => {
    const base = {
      ...owner,
      castStartEvents: [0, 43.158].map((s) => start("2061", s)),
      spellCastEvents: [
        makeSpellCastEvent("2061", at(1.5), "p1", "Me", "p1", "Me"),
      ],
      auraEvents: [],
    };
    const failed = [fail("2061", 43.715, "Interrupted")];
    // control: the owner lives → a cancel
    expect(run(base, [enemy], failed).cancels).toHaveLength(1);
    const died = { ...base, deathRecords: [{ timestamp: at(43.739) }] };
    expect(run(died as never, [enemy], failed).cancels).toHaveLength(0);
    // a death outside CANCEL_CC_NEAR_S of the stop row does not explain it
    const later = { ...base, deathRecords: [{ timestamp: at(44.1) }] };
    expect(run(later as never, [enemy], failed).cancels).toHaveLength(1);
    // and an enemy kick that went out at the dead player's bar baited nothing
    const kicker = {
      ...enemy,
      spellCastEvents: [
        makeSpellCastEvent("1766", at(43.8), "p1", "Me", "e1", "Enemy"),
      ],
    };
    expect(run(died as never, [kicker], failed).baitedKicks).toEqual([]);
    expect(run(base, [kicker], failed).baitedKicks).toHaveLength(1);
  });

  it("a cast bar stopped at or after the round's end is not a cancel — a Solo Shuffle round is over at its first death (f0a10402 round 3)", () => {
    // the round-ending death (an enemy's) at 103.983; a bar stopped before
    // it, one stopped across it, one begun after it
    const o2 = {
      ...owner,
      castStartEvents: [0, 100, 103.5, 104.062].map((s) => start("2061", s)),
      spellCastEvents: [
        makeSpellCastEvent("2061", at(1.5), "p1", "Me", "p1", "Me"),
      ],
      auraEvents: [],
    };
    const dead = { ...enemy, deathRecords: [{ timestamp: at(103.983) }] };
    const failed = [
      fail("2061", 100.6, "Interrupted"),
      fail("2061", 104.0, "Interrupted"),
      fail("2061", 104.602, "Interrupted"),
    ];
    const of = (bracket: string) =>
      ownerCastCancels({
        owner: o2 as never,
        friends: [o2 as never],
        enemies: [dead as never],
        combat: {
          ...combat,
          startInfo: { bracket },
          units: { p1: o2, e1: dead },
        },
        rawStreams: { ...streams, castFailed: failed },
      })!.cancels.map((c) => c.startS);
    expect(of("Rated Solo Shuffle")).toEqual([100]);
    // in a 3v3 an enemy's death ends nothing: the round runs to the log's end
    expect(of("3v3")).toEqual([100, 103.5, 104.062]);
  });

  it("is null for a player who did not record the log (no SPELL_CAST_FAILED)", () => {
    expect(
      ownerCastCancels({
        owner,
        friends: [owner],
        enemies: [enemy],
        combat,
        rawStreams: { ...streams, castFailed: [] },
      }),
    ).toBeNull();
    expect(
      ownerCastCancels({ owner, friends: [owner], enemies: [enemy], combat }),
    ).toBeNull();
  });
});

// pipeline T194 (codex 85-tk-L5-T194-1b): the kick audit itself, on a bar
// with a stop row. One Flash Heal bar from 50.0 s; the kicker's teammate
// Shadowmelds; the kicker's Kick names the caster.
describe("analyzeKickAudit — a stopped bar and a target-drop press (T194)", () => {
  const audit = (o: { meldS: number; stopS: number; kickS: number }) => {
    const caster = makeUnit("p1", {
      name: "Me",
      reaction: CombatUnitReaction.Friendly,
      info: {},
      castStartEvents: [0, 4, 50].map((s) => start("2061", s)),
      spellCastEvents: [
        makeSpellCastEvent("2061", at(1.5), "p1", "Me", "p1", "Me"),
        makeSpellCastEvent("2061", at(5.5), "p1", "Me", "p1", "Me"),
      ],
    });
    const kicker = makeUnit("e1", {
      name: "Enemy",
      reaction: CombatUnitReaction.Hostile,
      info: {},
      spellCastEvents: [
        makeSpellCastEvent("1766", at(o.kickS), "p1", "Me", "e1", "Enemy"),
      ],
    });
    const mate = makeUnit("e2", {
      name: "Mate",
      reaction: CombatUnitReaction.Hostile,
      info: {},
      spellCastEvents: [
        makeSpellCastEvent("58984", at(o.meldS), "e2", "Mate", "e2", "Mate"),
      ],
    });
    return analyzeKickAudit(
      kicker,
      [caster],
      {
        startTime: T0,
        endTime: at(120),
        units: { p1: caster, e1: kicker, e2: mate },
      } as never,
      {
        available: true,
        manaSamples: [],
        castFailed: [fail("2061", o.stopS, "Interrupted")],
      },
    )[0]!.result;
  };

  it("a drop early in the bar, a stop of the caster's own later, then the kick: a juke (the stop instant decides, not the stretch)", () => {
    expect(audit({ meldS: 50.1, stopS: 50.8, kickS: 50.9 })).toBe("juked");
  });
  it("a drop at the stop: the target went away — missed", () => {
    expect(audit({ meldS: 50.8, stopS: 50.8, kickS: 50.9 })).toBe("missed");
  });
  it("a stop logged well after the kick is no fake the kick was sent into: missed", () => {
    expect(audit({ meldS: 50.3, stopS: 51.8, kickS: 50.6 })).toBe("missed");
    // …inside the stop reader's tolerance it still is one
    expect(audit({ meldS: 49, stopS: 50.8, kickS: 50.6 })).toBe("juked");
  });
  it("the tolerance is counted in whole ms: the same 300 ms delay reads the same at any instant (codex 85-tk-L5-T194-1c #2)", () => {
    expect(audit({ meldS: 49, stopS: 50.3, kickS: 50.0 })).toBe("juked");
    expect(audit({ meldS: 49, stopS: 50.301, kickS: 50.001 })).toBe("juked");
    expect(audit({ meldS: 49, stopS: 50.302, kickS: 50.001 })).toBe("missed");
  });
});
