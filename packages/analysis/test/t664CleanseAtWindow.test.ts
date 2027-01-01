/**
 * Pipeline T664: the owner's [UNCLEANSED DEBUFF] line reads the
 * missed-cleanse menu's at-the-moment capability (`canRemoveAtWindow`, the
 * menu's own predicate since T631) — codex 85-tk-L13-T631-2, 7397c44e r4
 * 2:04 Frost Nova: the menu dropped the Shadow owner's spent Mass Dispel,
 * the line stayed.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { emitCleanseEntries } from "../src/context/timelineSections/cleanse";
import { prepareStateInputs } from "../src/context/timelineSections/stateInputs";
import {
  canRemoveAtWindow,
  type IMissedCleanseWindow,
} from "../src/utils/dispelAnalysis";
import { makeUnit } from "./ported/testHelpers";

const START = 1_000_000;
const MASS_DISPEL = "32375";

/** a Shadow Priest who pressed Mass Dispel 90.758 s into the round (with
 * COMBATANT_INFO and no parsed talents, the press is the talent's evidence) */
const shadow = () => {
  const p = makeUnit("p", {
    name: "Priest",
    spec: CombatUnitSpec.Priest_Shadow,
    info: {},
  });
  Object.assign(p, {
    spellCastEvents: [
      {
        logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: START + 90_758 },
        timestamp: START + 90_758,
        srcUnitId: "p",
        spellId: MASS_DISPEL,
        spellName: "Mass Dispel",
      },
    ] as never,
  });
  return p;
};

/** a Magic debuff on a teammate at `atS` for 6 s */
const windowAt = (atS: number): IMissedCleanseWindow =>
  ({
  timeSeconds: atS,
  durationSeconds: 6,
  targetName: "Mate",
  targetSpec: "Warrior",
  spellName: "Frost Nova",
  spellId: "122",
  priority: "High",
  dispelType: "Magic",
  postCcDamage: 120_000,
  cleanseWasOnCD: false,
}) as unknown as IMissedCleanseWindow;

describe("T664 [UNCLEANSED DEBUFF] 读漏驱散菜单的「当时」能力", () => {
  it("canRemoveAtWindow:群体驱散冷却中不在手里,转好后在;没给对局时钟时按能力读", () => {
    const p = shadow();
    const round = { matchStartMs: START, units: [p] };
    expect(canRemoveAtWindow(p, windowAt(124.506), round)).toBe(false);
    expect(canRemoveAtWindow(p, windowAt(211), round)).toBe(true);
    expect(canRemoveAtWindow(p, windowAt(124.506), {})).toBe(true);
  });

  it("时间线:本人的群体驱散用掉了就不出这一行,转好后照出", () => {
    const lines = (atS: number, actionableRemovals?: IMissedCleanseWindow["actionableRemovals"]): string[] => {
      const p = shadow();
      const out: string[] = [];
      emitCleanseEntries({
        dispelSummary: {
          missedCleanseWindows: [{ ...windowAt(atS), actionableRemovals }],
          ourPurges: [],
          allyCleanse: [],
        } as never,
        owner: p,
        addEntry: (_t: number, text: string) => void out.push(text),
        pid: (n: string) => n,
        qualifyingMissedPurges: [],
        consumedMissedPurges: new Set(),
        enemyPid: (n: string) => n,
        enemies: [],
        matchStartMs: START,
        allUnits: [p],
        roundEndAtMs: START + 300_000,
      } as never);
      return out.filter((l) => l.includes("[UNCLEANSED DEBUFF]"));
    };
    expect(lines(124.506)).toEqual([]);
    expect(lines(211)).toHaveLength(1);
    expect(lines(211, [])).toEqual([]);
    expect(lines(211, [{ unitId: "other", spellId: MASS_DISPEL, fromMs: START + 211000 }])).toEqual([]);
    expect(lines(211, [{ unitId: "p", spellId: MASS_DISPEL, fromMs: START + 211000 }])).toHaveLength(1);
  });

  it("[STATE] 的关键秒:不出那一行的窗口不再占一个关键秒(审查 T664-1 #2)", () => {
    const keySeconds = (atS: number, actionableRemovals?: IMissedCleanseWindow["actionableRemovals"]): Set<number> => {
      const p = shadow();
      return prepareStateInputs({
        friendlyDeaths: [],
        enemyDeaths: [],
        ownerCDs: [],
        teammateCDs: [],
        enemyCDTimeline: { players: [] },
        ccTrinketSummaries: [],
        pressureWindows: [],
        dispelSummary: {
          missedCleanseWindows: [{ ...windowAt(atS), actionableRemovals }],
          allyCleanse: [],
        },
        allUnits: [p],
        roundEndAtMs: START + 300_000,
        matchStartMs: START,
        owner: p,
        outgoingCCChains: [],
        friends: [p],
        pid: (n: string) => n,
        enemies: [],
        enemyPid: (n: string) => n,
      } as never).keyMomentSeconds;
    };
    expect(keySeconds(124.506).has(124)).toBe(false);
    expect(keySeconds(211).has(211)).toBe(true);
    expect(keySeconds(211, []).has(211)).toBe(false);
  });
});
