/**
 * Pipeline T490 (GH #258 A4, GH #225 R6; user ruling R125, 2026-12-02): a
 * player leaving the arena ends the analysed span at that instant, like the
 * round's end. 51cdd502: our Holy Priest left at 3:44.5 (Dampening off), the
 * teammate died at 3:50.5 and the priest was read as present.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { ARENA_LEAVE_AURA_ID } from "../src/utils/advancedActions";
import {
  ARENA_LEAVE_BEFORE_END_MS,
  arenaLeave,
  arenaLeaveOfRound,
  combatUpToRoundOver,
  rawStreamsInRound,
  roundOver,
  unitInRound,
} from "../src/utils/arenaLeave";
import { playableEndMs } from "../src/utils/roundEnd";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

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
    });
  });

  it("the first death of any player ends the round, in every bracket (widened 2026-12-03)", () => {
    // an enemy dies at 30 s, a friendly at 45 s; the log runs to 60 s
    const enemy = player("e", { deathRecords: [{ timestamp: at(30) }] });
    const mate = player("m", {
      deathRecords: [{ timestamp: at(45) }],
      auraEvents: [off("m", 20), off("m", 31)].slice(1),
    });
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
  });
});
