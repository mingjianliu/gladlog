/**
 * Pipeline T516, user ruling R155 (2026-12-04): the owner's buff window a
 * `[HEALING]` block and a `[MANA]` line read ends where the round as logged
 * closes the buff — in a round cut at its end the closing row can lie after
 * the end, and the cut round fell back to the table length. Only the end:
 * what the window sums stays the cut round's.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { combatUpToRoundOver, unitInRound } from "../src/utils/arenaLeave";
import { buffWindowEndMs, observedCastEndMs } from "../src/utils/enemyCDs";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const { SPELL_AURA_APPLIED: ON, SPELL_AURA_REMOVED: OFF } = LogEvent;
const POWER_INFUSION = "10060";
const TABLE_S = 15;

type Unit = ReturnType<typeof makeUnit>;
const player = (id: string, reaction: number, extra: object = {}): Unit =>
  makeUnit(id, {
    name: id,
    reaction,
    info: { talents: [], pvpTalents: [] },
    ...extra,
  } as unknown as Parameters<typeof makeUnit>[1]);

const PRIEST = "Player-1-priest";
const buff = (event: LogEvent, s: number) => ({
  ...makeAuraEvent(event, POWER_INFUSION, at(s), PRIEST, PRIEST, "BUFF"),
  srcUnitName: PRIEST,
});

/** a priest presses Power Infusion on itself at 20 s; the log closes it at
 * `offS`; a teammate dies untraded at `deathS`, which ends the round */
function round(offS: number, deathS: number) {
  const priest = player(PRIEST, 1, {
    spellCastEvents: [
      makeSpellCastEvent(
        POWER_INFUSION,
        at(20),
        PRIEST,
        PRIEST,
        PRIEST,
        PRIEST,
      ),
    ],
    auraEvents: [buff(ON, 20), buff(OFF, offS)],
  });
  const mate = player("Player-1-mate", 1, {
    deathRecords: [{ timestamp: at(deathS) }],
  });
  const foe = player("Player-1-foe", 2);
  const logged = {
    startTime: T0,
    endTime: at(60),
    units: Object.fromEntries([priest, mate, foe].map((u) => [u.id, u])),
  };
  const cut = combatUpToRoundOver(logged as never) as typeof logged;
  const players = [priest, mate, foe].map((u) => unitInRound(cut as never, u));
  const end = (combat?: object) =>
    buffWindowEndMs(
      players[0]!,
      POWER_INFUSION,
      at(20),
      TABLE_S,
      players,
      T0,
      cut.endTime,
      combat,
    );
  return { cut, players, end };
}

describe("the buff window's end is the round as logged's (T516, R155)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("a closing row after the analysed end: the log's end, not the table's", () => {
    const { cut, players, end } = round(35.014, 30);
    expect(cut.endTime).toBe(at(30));
    // the cut round has no closing row: the table length
    expect(
      observedCastEndMs(
        players[0]!,
        POWER_INFUSION,
        at(20),
        players,
        T0,
        cut.endTime,
      ),
    ).toBeNull();
    expect(end()).toBe(at(20 + TABLE_S));
    // read as logged: where the log closes it
    expect(end(cut)).toBe(at(35.014));
  });

  it("a closing row before the end: both readings are the log's", () => {
    const { cut, end } = round(34.5, 40);
    expect(cut.endTime).toBe(at(40));
    expect(end(cut)).toBe(at(34.5));
    expect(end()).toBe(at(34.5));
  });
});
