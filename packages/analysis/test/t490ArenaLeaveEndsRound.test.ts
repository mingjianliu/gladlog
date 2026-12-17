/**
 * Pipeline T490 (GH #258 A4, GH #225 R6; user ruling R125, 2026-12-02): a
 * player leaving the arena ends the analysed span at that instant, like the
 * round's end. 51cdd502: our Holy Priest left at 3:44.5 (Dampening off), the
 * teammate died at 3:50.5 and the priest was read as present.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { ARENA_LEAVE_AURA_ID } from "../src/utils/advancedActions";
import {
  ARENA_LEAVE_BEFORE_END_MS,
  arenaLeave,
  arenaLeaveOfRound,
  combatUpToRoundOver,
  cutOfRound,
  loggedRoundForEffectLength,
  prepareAnalysedRound,
  rawStreamsInRound,
  roundOver,
  roundOverAmong,
  TRADE_WINDOW_MS,
  unitInRound,
} from "../src/utils/arenaLeave";
import {
  enemyEffectOwnEndSeconds,
  reconstructEnemyCDTimeline,
} from "../src/utils/enemyCDs";
import { playableEndMs } from "../src/utils/roundEnd";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const off = (id: string, s: number) =>
  makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    ARENA_LEAVE_AURA_ID,
    at(s),
    id,
    id,
  );
const player = (
  id: string,
  extra: Record<string, unknown> = {},
): ReturnType<typeof makeUnit> =>
  makeUnit(id, {
    name: id,
    info: { talents: [], pvpTalents: [] },
    ...extra,
  } as unknown as Parameters<typeof makeUnit>[1]);

function round(units: ReturnType<typeof makeUnit>[], endS = 60) {
  return {
    startTime: T0,
    endTime: at(endS),
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  };
}

describe("a player leaving the arena ends the round (T490)", () => {
  it("the first living player's Dampening removal, further than the end's own batch", () => {
    const priest = player("priest", { auraEvents: [off("priest", 44.5)] });
    const mate = player("mate", {
      auraEvents: [off("mate", 59.8)],
      deathRecords: [{ timestamp: at(50.5) }],
    });
    const combat = round([priest, mate]);
    expect(arenaLeave(combat)).toEqual({ unitId: "priest", atMs: at(44.5) });
    const cut = combatUpToRoundOver(combat);
    expect(cut.endTime).toBe(at(44.5));
    expect(arenaLeaveOfRound(cut)).toEqual({
      unitId: "priest",
      atMs: at(44.5),
    });
    // the teammate's death is after the leave: not in the round read
    expect(unitInRound(cut, mate).deathRecords).toEqual([]);
    expect(unitInRound(cut, priest).auraEvents).toHaveLength(1);
    // asked again, the same copy; the copy asked is itself
    expect(combatUpToRoundOver(combat)).toBe(cut);
    expect(combatUpToRoundOver(cut)).toBe(cut);
    // the log's round is untouched
    expect(combat.endTime).toBe(at(60));
    expect(mate.deathRecords).toHaveLength(1);
  });

  it("the round's own end, and a death's removal, are no leave", () => {
    const endS = 60;
    const a = player("a", {
      auraEvents: [off("a", endS - ARENA_LEAVE_BEFORE_END_MS / 1000)],
    });
    const combat = round([a], endS);
    expect(arenaLeave(combat)).toBeUndefined();
    expect(roundOver(combat)).toBeUndefined();
    expect(combatUpToRoundOver(combat)).toBe(combat);
    expect(arenaLeaveOfRound(combat)).toBeUndefined();
    // died at 30 s: its Dampening comes off just before the death row —
    // the death ends the round, no leave does
    const b = player("b", {
      auraEvents: [off("b", 29.95)],
      deathRecords: [{ timestamp: at(30) }],
    });
    const withDeath = round([a, b], endS);
    expect(arenaLeave(withDeath)).toBeUndefined();
    expect(roundOver(withDeath)).toEqual({
      atMs: at(30),
      why: "death",
      unitId: "b",
      deathMs: at(30),
      trades: 0,
    });
  });

  it("the first death of any player ends the round, in every bracket (widened 2026-12-03)", () => {
    // an enemy dies at 30 s, a friendly at 45 s; the log runs to 60 s
    const enemy = player("e", { deathRecords: [{ timestamp: at(30) }] });
    const mate = player("m", { deathRecords: [{ timestamp: at(45) }] });
    const combat = round([enemy, mate]);
    const cut = combatUpToRoundOver(combat);
    expect(cut.endTime).toBe(at(30));
    // the death row itself stays; the later death is not in the round
    expect(unitInRound(cut, enemy).deathRecords).toHaveLength(1);
    expect(unitInRound(cut, mate).deathRecords).toEqual([]);
    expect(arenaLeaveOfRound(cut)).toBeUndefined();
    // one instant: the playable end, on the logged round and on the cut one
    const all = (c: typeof combat) => Object.values(c.units);
    expect(playableEndMs(combat, all(combat))).toBe(at(30));
    expect(playableEndMs(cut, all(cut))).toBe(at(30));
    expect(combatUpToRoundOver(cut)).toBe(cut);
  });

  it("a leave before the first death ends it there, and the playable end follows", () => {
    const priest = player("priest", { auraEvents: [off("priest", 44.5)] });
    const mate = player("mate", { deathRecords: [{ timestamp: at(50.5) }] });
    const combat = round([priest, mate]);
    const cut = combatUpToRoundOver(combat);
    expect(roundOver(combat)?.why).toBe("leave");
    expect(playableEndMs(combat, Object.values(combat.units))).toBe(at(44.5));
    expect(playableEndMs(cut, Object.values(cut.units))).toBe(at(44.5));
  });

  it("a pet's removal is no leave; the raw streams stop with the round", () => {
    const pet = makeUnit("pet", { auraEvents: [off("pet", 10)] });
    const p = player("p", { auraEvents: [off("p", 40)] });
    const combat = round([pet, p]);
    expect(arenaLeave(combat)?.unitId).toBe("p");
    const cut = combatUpToRoundOver(combat);
    const streams = {
      available: true,
      manaSamples: [{ tSeconds: 39 }, { tSeconds: 41 }],
      castFailed: [{ tSeconds: 40 }, { tSeconds: 40.5 }],
    };
    expect(rawStreamsInRound(streams, cut)).toEqual({
      available: true,
      manaSamples: [{ tSeconds: 39 }],
      castFailed: [{ tSeconds: 40 }],
    });
    expect(rawStreamsInRound(streams, combat)).toBe(streams);
    const prepared = prepareAnalysedRound(combat, streams);
    expect(prepared.combat).toBe(cut);
    expect(prepared.rawStreams).toEqual(rawStreamsInRound(streams, cut));
    expect(prepareAnalysedRound(cut, streams)).toEqual(prepared);
    expect(prepareAnalysedRound(combat, undefined).rawStreams).toBeUndefined();
    expect(streams.castFailed).toHaveLength(2);
  });

  // user ruling R131 (2026-12-03): 「互换不截止」, 「5 秒内」
  describe("a trade does not end the round (R131)", () => {
    const d = (s: number, side: "A" | "B", id = `${side}${s}`) => ({
      ms: at(s),
      unitId: id,
      side,
    });
    const over = (
      deaths: ReturnType<typeof d>[],
      leave?: { unitId: string; atMs: number },
      shuffle = false,
    ) => {
      const o = roundOverAmong(deaths, leave, shuffle);
      return o && [(o.atMs - T0) / 1000, o.why, o.trades];
    };

    it("a death on each side within 5 s is a trade; the next lone death ends it", () => {
      // the ruled example: 2:00.2 and 2:00.7, then 9:27 and 9:40 on one side
      expect(
        over([d(120.2, "B"), d(120.7, "A"), d(567, "A"), d(580, "A")]),
      ).toEqual([567, "death", 1]);
      // a chain of trades carries on; with no lone death the log's end is it
      expect(over([d(10, "A"), d(12, "B"), d(40, "B"), d(44.9, "A")])).toBe(
        undefined,
      );
      // just outside the window: the first death is lone
      expect(
        over([d(10, "A"), d(10 + TRADE_WINDOW_MS / 1000 + 0.001, "B")]),
      ).toEqual([10, "death", 0]);
    });

    it("one for one: two deaths on a side with one on the other leave the second lone", () => {
      expect(over([d(10, "A"), d(11, "B"), d(13, "A")])).toEqual([
        13,
        "death",
        1,
      ]);
      // …and the round never ends before the second death of a trade it
      // holds: A at 10 and 11, B at 14 — A@11 is lone, the trade closes at 14
      expect(over([d(10, "A"), d(11, "A"), d(14, "B")])).toEqual([
        14,
        "death",
        1,
      ]);
    });

    it("deaths in one millisecond: a trade across sides, each its own on one side", () => {
      expect(over([d(10, "A"), d(10, "B")])).toBe(undefined);
      expect(over([d(10, "A", "a1"), d(10, "A", "a2")])).toEqual([
        10,
        "death",
        0,
      ]);
    });

    it("a leave ends it at once, a death still waiting for its partner stays in", () => {
      const leave = { unitId: "x", atMs: at(12) };
      // the partner dies at 13, after the leave: not read
      expect(over([d(10, "A"), d(13, "B")], leave)).toEqual([12, "leave", 0]);
      // the death's window had run out before the leave: it ended the round
      expect(over([d(5, "A")], leave)).toEqual([5, "death", 0]);
      expect(over([], leave)).toEqual([12, "leave", 0]);
    });

    it("Solo Shuffle is unchanged: its first death, and the round is not cut there", () => {
      expect(over([d(10, "A"), d(12, "B")], undefined, true)).toEqual([
        10,
        "death",
        0,
      ]);
      const a = player("a", { deathRecords: [{ timestamp: at(30) }] });
      const shuffle = {
        ...round([a, player("b")]),
        startInfo: { bracket: "Rated Solo Shuffle" },
      };
      expect(roundOver(shuffle)?.atMs).toBe(at(30));
      expect(combatUpToRoundOver(shuffle)).toBe(shuffle);
    });

    it("the cut round keeps both deaths of its trades and says where its log ended", () => {
      const enemy = player("e", {
        reaction: 2,
        deathRecords: [{ timestamp: at(20.2) }],
      });
      const priest = player("p", {
        reaction: 1,
        deathRecords: [{ timestamp: at(20.7) }],
      });
      const hunter = player("h", {
        reaction: 1,
        deathRecords: [{ timestamp: at(47) }],
      });
      const paladin = player("pal", {
        reaction: 1,
        deathRecords: [{ timestamp: at(58) }],
      });
      const combat = round([enemy, priest, hunter, paladin]);
      const cut = combatUpToRoundOver(combat);
      expect(cut.endTime).toBe(at(47));
      expect(unitInRound(cut, priest).deathRecords).toHaveLength(1);
      expect(unitInRound(cut, paladin).deathRecords).toEqual([]);
      expect(cutOfRound(cut)).toEqual({
        atMs: at(47),
        why: "death",
        unitId: "h",
        deathMs: at(47),
        trades: 1,
        loggedEndMs: at(60),
      });
      expect(playableEndMs(cut, Object.values(cut.units))).toBe(at(47));
      expect(playableEndMs(combat, Object.values(combat.units))).toBe(at(47));
    });
  });

  // branch review 85-tk-L3-T490-2 #2 #5 #6
  it("a removal inside a death's teardown is no leave; a Shuffle end batch in the death's ms neither", () => {
    // the lethal hit and the removal at 40.000 s, UNIT_DIED 125 ms later
    const victim = player("v", {
      auraEvents: [off("v", 40)],
      deathRecords: [{ timestamp: at(40.125) }],
      damageIn: [
        {
          logLine: { timestamp: at(40), parameters: [] },
          timestamp: at(40),
          overkill: 500,
          amount: 900,
        },
      ],
    });
    const combat = round([victim, player("other")]);
    expect(arenaLeave(combat)).toBe(undefined);
    expect(roundOver(combat)).toMatchObject({ atMs: at(40.125), why: "death" });
    // …also a removal logged just before the lethal hit (review -3 #1)
    const early = player("v", {
      ...victim,
      auraEvents: [off("v", 39.99)],
    });
    expect(arenaLeave(round([early, player("other")]))).toBe(undefined);
    // Solo Shuffle: a survivor's removal in the death's own millisecond
    expect(
      roundOverAmong(
        [{ ms: at(40), unitId: "d", side: 1 }],
        { unitId: "s", atMs: at(40) },
        true,
      ),
    ).toMatchObject({ atMs: at(40), why: "death" });
  });

  it("a summon whose only row past the end is the arena's Dampening is no unit of the round", () => {
    const dead = player("d", { deathRecords: [{ timestamp: at(40) }] });
    const pet = makeUnit("pet", {
      name: "Felhunter",
      auraEvents: [off("pet", 41)],
    });
    const cut = combatUpToRoundOver(round([dead, player("o"), pet]));
    expect(cut.endTime).toBe(at(40));
    expect(Object.keys(cut.units)).not.toContain("pet");
  });

  // pipeline T507, branch review 85-tk-L3-T490-1 #5
  it("a row of the end's own millisecond logged after the ending row is past the end", () => {
    const line = <T>(row: T, n: number): T => {
      (row as { logLine: { lineIndex?: number } }).logLine.lineIndex = n;
      return row;
    };
    const cast = (s: number, n: number) =>
      line(
        {
          logLine: { event: "SPELL_CAST_SUCCESS", timestamp: at(s) },
          timestamp: at(s),
          spellId: "8936",
        },
        n,
      );
    const leaver = player("l", {
      auraEvents: [line(off("l", 30), 10)],
      spellCastEvents: [cast(30, 9), cast(30, 13)],
    });
    const stayer = player("s", { spellCastEvents: [cast(30, 12)] });
    const cut = combatUpToRoundOver(round([leaver, stayer]));
    expect(cut.endTime).toBe(at(30));
    // before the removal's line: in; after it, in the same millisecond: out
    expect(unitInRound(cut, leaver).spellCastEvents).toHaveLength(1);
    expect(unitInRound(cut, stayer).spellCastEvents).toHaveLength(0);
    // the removal itself stays
    expect(unitInRound(cut, leaver).auraEvents).toHaveLength(1);
  });

  // branch review 85-tk-L3-T507-1 #1 #7 #16
  it("the ending row of a millisecond: the deciding death's own, and the first of two leaves", () => {
    const dead = (id: string, reaction: number, s: number, n: number) =>
      player(id, {
        reaction,
        deathRecords: [{ timestamp: at(s), lineIndex: n }],
      });
    // an enemy at 29 s; allies A (line 10) and B (line 12) at 30 s: A is
    // traded, B is the death that ends the round and stays in it
    const cut = combatUpToRoundOver({
      ...round([
        dead("e", 2, 29, 5),
        dead("a", 1, 30, 10),
        dead("b", 1, 30, 12),
      ]),
      durationInSeconds: 60,
    });
    expect(cut.endTime).toBe(at(30));
    expect(cut.units["b"]!.deathRecords).toHaveLength(1);
    expect(cut.units["a"]!.deathRecords).toHaveLength(1);
    expect((cut as { durationInSeconds?: number }).durationInSeconds).toBe(30);
    // two players leave in one millisecond, rows 10 and 20: a cast on row 15
    // is after the first leave
    const row = (n: number, e: ReturnType<typeof off>) => {
      (e.logLine as { lineIndex?: number }).lineIndex = n;
      return e;
    };
    const late = player("l2", { auraEvents: [row(20, off("l2", 30))] });
    const early = player("l1", { auraEvents: [row(10, off("l1", 30))] });
    const caster = player("c", {
      spellCastEvents: [
        {
          logLine: {
            event: "SPELL_CAST_SUCCESS",
            timestamp: at(30),
            lineIndex: 15,
          },
          timestamp: at(30),
          spellId: "8936",
        },
      ],
    });
    const left = combatUpToRoundOver(round([late, early, caster]));
    expect(left.endTime).toBe(at(30));
    expect(unitInRound(left, caster).spellCastEvents).toHaveLength(0);
  });

  // branch review 85-tk-L3-T507-2 #1 #2
  it("two deaths of one millisecond are ordered by their log line; a dying player's removal is not the leave's row", () => {
    const dead = (id: string, n: number) =>
      player(id, {
        reaction: 1,
        deathRecords: [{ timestamp: at(30), lineIndex: n }],
      });
    const cast = (s: number, n: number) => ({
      logLine: { event: "SPELL_CAST_SUCCESS", timestamp: at(s), lineIndex: n },
      timestamp: at(s),
      spellId: "8936",
    });
    // no trade: the death on line 10 ends the round whichever unit is first
    const caster = player("c", { spellCastEvents: [cast(30, 11)] });
    for (const order of [
      [dead("late", 12), dead("early", 10), caster],
      [dead("early", 10), dead("late", 12), caster],
    ]) {
      const cut = combatUpToRoundOver(round(order));
      expect(roundOver(round(order))?.unitId).toBe("early");
      expect(cut.units["early"]!.deathRecords).toHaveLength(1);
      expect(cut.units["late"]!.deathRecords).toHaveLength(0);
      expect(unitInRound(cut, caster).spellCastEvents).toHaveLength(0);
    }
    // A loses Dampening on line 8 and dies on line 10; B leaves on line 12,
    // all in one millisecond: the cast on line 9 and A's death are before
    // the leave
    const line = (n: number, e: ReturnType<typeof off>) => {
      (e.logLine as { lineIndex?: number }).lineIndex = n;
      return e;
    };
    const dying = player("a", {
      reaction: 1,
      auraEvents: [line(8, off("a", 20))],
      deathRecords: [{ timestamp: at(20), lineIndex: 10 }],
    });
    const leaver = player("b", {
      reaction: 2,
      auraEvents: [line(12, off("b", 20))],
    });
    const mid = player("m", { spellCastEvents: [cast(20, 9), cast(20, 13)] });
    const left = combatUpToRoundOver(round([dying, leaver, mid]));
    expect(roundOver(round([dying, leaver, mid]))?.why).toBe("leave");
    expect(left.units["a"]!.deathRecords).toHaveLength(1);
    expect(unitInRound(left, mid).spellCastEvents).toHaveLength(1);
  });

  // user ruling R148 (2026-12-04, supersedes R142's wording): a [RES] row
  // before the analysed end prints the time left the full log shows
  it("a press still running past the round's end takes its own end from the full log's timeline (R148)", async () => {
    await ensureAnalysisData();
    const AVATAR = "107574";
    const aura = (event: LogEvent, s: number) => ({
      ...makeAuraEvent(event, AVATAR, at(s), "war", "war", "BUFF"),
      srcUnitName: "war",
    });
    const { SPELL_AURA_APPLIED: ON, SPELL_AURA_REMOVED: OFF } = LogEvent;
    const dead = player("mate", {
      reaction: 1,
      deathRecords: [{ timestamp: at(25) }],
    });
    const timelines = (rows: ReturnType<typeof aura>[], presses = [20]) => {
      const war = player("war", {
        reaction: 2,
        spec: "71",
        spellCastEvents: presses.map((s) =>
          makeSpellCastEvent(AVATAR, at(s), "war", "war", "war"),
        ),
        auraEvents: rows,
      });
      const logged = round([war, dead]);
      const cut = combatUpToRoundOver(logged);
      expect(cut.endTime).toBe(at(25));
      expect(loggedRoundForEffectLength(cut)).toBe(logged);
      expect(loggedRoundForEffectLength(logged)).toBe(logged);
      const of = (c: typeof logged, u: unknown) =>
        reconstructEnemyCDTimeline([u as never], c as never).players[0]
          ?.offensiveCDs ?? [];
      return {
        full: of(logged, war),
        cut: of(cut, unitInRound(cut, war)),
      };
    };
    // open at the end, closed 5 s past it: the log's 10 s, not the table's
    const a = timelines([aura(ON, 20), aura(OFF, 30)]);
    expect(a.full).toHaveLength(1);
    expect(a.cut).toHaveLength(1);
    expect(enemyEffectOwnEndSeconds(a.cut[0]!)).toBe(
      enemyEffectOwnEndSeconds(a.full[0]!),
    );
    expect(enemyEffectOwnEndSeconds(a.cut[0]!)).toBe(30);
    // R149: with the own end known, the burst span ends there too — not at
    // the table's 20 s the cut round, with no REMOVED row, had given it
    expect(a.cut[0]!.buffEndSeconds).toBe(30);
    // …and is never lengthened: the log shows 30 s, the table says 20
    const long = timelines([aura(ON, 20), aura(OFF, 50)]);
    expect(enemyEffectOwnEndSeconds(long.cut[0]!)).toBe(50);
    expect(long.cut[0]!.buffEndSeconds).toBeLessThanOrEqual(40);
    // an earlier press that ended inside the round keeps its own end when a
    // later one runs past it (branch review 85-tk-L3-T507-5 #1)
    const b = timelines(
      [aura(ON, 5), aura(OFF, 11), aura(ON, 20), aura(OFF, 30)],
      [5, 20],
    );
    expect(b.cut.map(enemyEffectOwnEndSeconds)).toEqual(
      b.full.map(enemyEffectOwnEndSeconds),
    );
    expect(enemyEffectOwnEndSeconds(b.cut[0]!)).toBe(11);
    // R151 (branch review 85-tk-L3-T507-6 #4): the only REMOVED in the
    // end's own millisecond counts (≥ the end)
    const c = timelines([aura(ON, 20), aura(OFF, 25)]);
    expect(enemyEffectOwnEndSeconds(c.cut[0]!)).toBe(
      enemyEffectOwnEndSeconds(c.full[0]!),
    );
  });
});
