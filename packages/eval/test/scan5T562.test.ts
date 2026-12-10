/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t562 `karmaFedFromAura` (T562, codex 85-tk-L11-T562-1): a named
 * player's printed fed amount is checked against the hits pressed 1 s or
 * more after the aura (#1), and `checked` counts only lines whose aura led
 * the cast row (#2).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t562";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const AIMED = "19434";

const hunter = {
  id: "h",
  name: "Hunter-Realm",
  reaction: 1,
  damageOut: [],
  spellCastEvents: [
    {
      spellId: AIMED,
      spellName: "Aimed Shot",
      timestamp: at(56.503),
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(56.503) },
    },
  ],
};
const monk = (auraLeads: boolean) => ({
  id: "m",
  name: "Monk-Realm",
  reaction: 2,
  damageOut: [],
  spellCastEvents: [
    {
      spellId: "122470",
      spellName: "Touch of Karma",
      timestamp: at(55.504),
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(55.504) },
    },
  ],
  auraEvents: auraLeads
    ? [
        {
          spellId: "125174",
          srcUnitId: "m",
          destUnitId: "m",
          timestamp: at(55.503),
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: at(55.503),
          },
        },
      ]
    : [],
  absorbsIn: [
    {
      spellId: "122470",
      timestamp: at(56.584),
      attackerId: "h",
      absorbedAmount: 92_682,
      attackSpellId: AIMED,
      attackSpellName: "Aimed Shot",
    },
  ],
});

function scan(line: string, auraLeads = true) {
  const kinds: string[] = [];
  let checked = 0;
  const m = monk(auraLeads);
  run({
    lines: [line],
    players: [hunter, m],
    units: [hunter, m],
    start: START,
    unitOfPid: (pid: string) =>
      pid === "4" ? m : pid === "1" ? hunter : undefined,
    bump: () => checked++,
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as any);
  return { kinds, checked };
}

const line = (fed: string) =>
  `0:55  [ENEMY DEF]  4(WMonk): Touch of Karma (absorb) | fed by (pressed 1 s or more after it went up): ${fed} · absorbed 93k in all by 0:56 · sent back: 0`;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 karmaFedFromAura (T562)", () => {
  it("the right amount is clean", () => {
    expect(scan(line("1(MHunter) 93k")).kinds).toEqual([]);
  });
  it("a named player at the wrong amount is flagged (codex -1 #1)", () => {
    expect(scan(line("1(MHunter) 7k")).kinds).toEqual(["fed amount"]);
  });
  it("a line whose aura did not lead its cast row is not counted (codex -1 #2)", () => {
    expect(scan(line("1(MHunter) 93k"), false).checked).toBe(0);
    expect(scan(line("1(MHunter) 93k")).checked).toBe(1);
  });
});
