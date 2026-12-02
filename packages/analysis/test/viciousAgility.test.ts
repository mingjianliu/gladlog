/**
 * Pipeline T361 (the T359 gap-closer residue): Vicious Agility 444777 —
 * 「Heroic Leap reduces the cooldown of Charge by 5 sec and Charge reduces
 * the cooldown of Heroic Leap by 2 sec」 (`EVENT_COOLDOWN_REDUCTIONS`
 * "444777" / "444777:leap"). Heroic Leap logs its cast as 52174, priced on
 * its 6544 entry since T359's alias (codex T361-1b #1).
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { EVENT_COOLDOWN_REDUCTIONS } from "../src/data/talentScriptedCooldowns";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const cast = (spellId: string, s: number) => ({
  spellId,
  spellName: "x",
  srcUnitId: "W",
  timestamp: T0 + s * 1000,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: T0 + s * 1000,
    parameters: [],
  },
});
// Slayer's choice node 94795, entry 123408 = Vicious Agility
const VICIOUS_AGILITY = { id1: 94795, id2: 123408, count: 1 };
const warrior = (holder: boolean, casts: Array<[string, number]>) =>
  makeUnit("W", {
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
    info: { talents: holder ? [VICIOUS_AGILITY] : [], pvpTalents: [] } as never,
    spellCastEvents: casts.map(([id, s]) => cast(id, s)) as never,
  });
const combatOf = (u: unknown) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: { W: u },
  }) as unknown as AtomicArenaCombat;
const readyAt = (
  holder: boolean,
  casts: Array<[string, number]>,
  id: string,
  q: number,
) => {
  const u = warrior(holder, casts);
  const e = unitCooldownEntry(u, combatOf(u), id)!;
  return cdAvailableAt(
    { ...e, casts: e.casts.filter((c) => c.timeSeconds <= q) },
    q - CD_INSTANT_SLACK_S,
  );
};

describe("Vicious Agility (T361)", () => {
  it("a Heroic Leap takes 5 s off Charge — for a holder only", () => {
    const u = warrior(false, [["100", 10]]);
    const cd = unitCooldownEntry(u, combatOf(u), "100")!.cooldownSeconds;
    const casts: Array<[string, number]> = [
      ["100", 10],
      ["52174", 12],
    ];
    const q = 10 + cd - 5 + 0.2;
    expect(readyAt(true, casts, "100", q)).toBe(true);
    expect(readyAt(false, casts, "100", q)).toBe(false);
    expect(readyAt(true, casts, "100", q - 0.4)).toBe(false);
  });

  it("the trigger is Heroic Leap's logged 52174 alone", () => {
    // 6544 never logs a cast success (605 / 1215: 0 of 689 / 612 leap
    // rows); listing both would credit a leap twice if it did (codex
    // T361-1 #4)
    expect(EVENT_COOLDOWN_REDUCTIONS["444777"]!.triggerCastIds).toEqual([
      "52174",
    ]);
  });

  it("a Charge takes 2 s off Heroic Leap's 6544 entry — for a holder only (codex T361-1b #1)", () => {
    const u = warrior(false, [["52174", 10]]);
    const e = unitCooldownEntry(u, combatOf(u), "6544")!;
    expect(e.casts.map((c) => c.timeSeconds)).toEqual([10]);
    const cd = e.cooldownSeconds;
    const casts: Array<[string, number]> = [
      ["52174", 10],
      ["100", 12],
    ];
    const q = 10 + cd - 2 + 0.2;
    expect(readyAt(true, casts, "6544", q)).toBe(true);
    expect(readyAt(false, casts, "6544", q)).toBe(false);
    expect(readyAt(true, casts, "6544", q - 0.4)).toBe(false);
  });

  it("one Charge credits Heroic Leap once; a Leap with no Charge after it gets nothing", () => {
    const cd = (() => {
      const u = warrior(true, [["52174", 10]]);
      return unitCooldownEntry(u, combatOf(u), "6544")!.cooldownSeconds;
    })();
    expect(readyAt(true, [["52174", 10]], "6544", 10 + cd - 0.3)).toBe(false);
    expect(
      readyAt(
        true,
        [
          ["100", 5],
          ["52174", 10],
        ],
        "6544",
        10 + cd - 0.3,
      ),
    ).toBe(false);
  });
});
