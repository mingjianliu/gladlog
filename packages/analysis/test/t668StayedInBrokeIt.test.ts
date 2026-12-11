/* eslint-disable @typescript-eslint/no-explicit-any -- hand-built parse fixtures */
/**
 * Pipeline T668 (ruling R222, 2026-12-10; T656 codex #1): R214 keeps Divine
 * Shield / Ice Block / Turtle out of every judgment's way out of a control,
 * so STAYED IN's "(you could not cast for Ns of it)" counts a stun the owner
 * could have shielded out of. When the owner did break a control with one of
 * them in the span, the clause says so ("broke it with Divine Shield at
 * 1:51"); otherwise, where R214 moved the number, it carries the note. The
 * [CC BOOKMARK] legend carries the note too.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { CC_USE_SECTION_HEADER } from "../src/context/ccUse";
import {
  computeOwnerPositionEvents,
  formatPositionEventsForContext,
  LIFE_SAVING_NOT_A_WAY_OUT_NOTE,
  printedCannotCastSeconds,
  stayedInCannotCastClause,
} from "../src/utils/positionAnalysis";

const T0 = 1_000_000;
const END = T0 + 60_000;

function unit(id: string, name: string, spec: CombatUnitSpec, x: number): any {
  const advancedActions = [];
  for (let ms = 0; ms <= 60_000; ms += 500)
    advancedActions.push({
      timestamp: T0 + ms,
      logLine: { timestamp: T0 + ms },
      advanced: true,
      advancedActorCurrentHp: 50,
      advancedActorMaxHp: 100,
      advancedActorPositionX: x,
      advancedActorPositionY: 0,
      advancedActorPowers: [],
    });
  return {
    id,
    name,
    spec,
    advancedActions,
    deathRecords: [],
    damageOut: [],
    damageIn: [],
    auraEvents: [],
    spellCastEvents: [],
    actionIn: [],
  };
}

const burst = (from: number, to: number): any => ({
  fromSeconds: from,
  toSeconds: to,
  activeCDs: [],
  threatScore: 1,
  threatLabel: "High",
  dangerScore: 1,
  dangerLabel: "High",
  dampeningPct: 0,
  damageInWindow: 0,
  damageRatio: 0,
  healerCCed: false,
  mostPressuredTarget: {
    unitName: "Owner-R-US",
    startHpPct: 100,
    midHpPct: 50,
    endHpPct: 30,
  },
});

const DIVINE_SHIELD = {
  spellId: "642",
  spellName: "Divine Shield",
  tag: "Defensive",
  cooldownSeconds: 300,
  casts: [],
  neverUsed: true,
  availableWindows: [{ fromSeconds: 0, toSeconds: 300 }],
};

const aura = (event: LogEvent, ms: number) => ({
  spellId: "853", // Hammer of Justice
  spellName: "Hammer of Justice",
  srcUnitId: "e1",
  srcUnitName: "Dk-R-US",
  destUnitId: "o",
  destUnitName: "Owner-R-US",
  auraType: "DEBUFF",
  timestamp: T0 + ms,
  logLine: { event, timestamp: T0 + ms },
});

/** a Hammer of Justice on the owner from 12 s to `removedMs`; Divine Shield
 * pressed at `shieldMs` when given */
function stayedLine(removedMs: number, shieldMs?: number, expectedS = 6) {
  const owner = unit("o", "Owner-R-US", CombatUnitSpec.Paladin_Holy, 0);
  owner.auraEvents = [
    aura(LogEvent.SPELL_AURA_APPLIED, 12_000),
    aura(LogEvent.SPELL_AURA_REMOVED, removedMs),
  ];
  if (shieldMs !== undefined)
    owner.spellCastEvents = [
      {
        spellId: "642",
        spellName: "Divine Shield",
        srcUnitId: "o",
        destUnitId: "o",
        timestamp: T0 + shieldMs,
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: T0 + shieldMs,
        },
      },
    ];
  const enemy = unit("e1", "Dk-R-US", CombatUnitSpec.DeathKnight_Unholy, 3);
  const evs = computeOwnerPositionEvents({
    owner,
    enemies: [enemy],
    combat: { startTime: T0, endTime: END } as never,
    burstWindows: [burst(10, 20)],
    ownerCooldowns: [DIVINE_SHIELD] as never,
    ownerCCSummary: {
      ccInstances: [
        {
          spellId: "853",
          atSeconds: 12,
          durationSeconds: (removedMs - 12_000) / 1000,
          expectedDurationSeconds: expectedS,
          sourceId: "e1",
        },
      ] as never,
    },
    isHealer: true,
    ownerIsMelee: false,
    friends: [owner],
  });
  const e = evs.find((x) => x.type === "STAYED_IN");
  return {
    e,
    line: formatPositionEventsForContext(evs).find((l) =>
      /a defensive CD was available/.test(l),
    ),
  };
}

describe("T668: STAYED IN's cannot-cast clause under R214 (ruling R222)", () => {
  it("a stun Divine Shield could have left, not left: the R214 number with the note", () => {
    const { e, line } = stayedLine(15_000);
    expect(e!.ownerCannotCastLifeSavingExcluded).toBe(true);
    expect(e!.ownerBrokeControlWith).toBeUndefined();
    expect(line).toContain(
      `(you could not cast for 3s of it; ${LIFE_SAVING_NOT_A_WAY_OUT_NOTE})`,
    );
  });

  it("the stun broken by Divine Shield: the number, then 'broke it with Divine Shield at m:ss'", () => {
    const { e, line } = stayedLine(13_400, 13_400);
    expect(e!.ownerBrokeControlWith).toEqual({
      spellName: "Divine Shield",
      atSeconds: 13.4,
    });
    expect(line).toContain(
      "(you could not cast for 1s of it; broke it with Divine Shield at 0:13)",
    );
    expect(line).not.toContain(LIFE_SAVING_NOT_A_WAY_OUT_NOTE);
  });

  it("a Divine Shield pressed inside a stun that ran on is no break (codex 85-tk-L2-T668-1 #1)", () => {
    const { e, line } = stayedLine(15_000, 13_400);
    expect(e!.ownerBrokeControlWith).toBeUndefined();
    expect(line).not.toContain("broke it with");
  });

  it("the note rides only where R214 moved the printed number (codex 85-tk-L2-T668-1 #3, 605 a934b1af 0:09–0:19)", () => {
    // 2.6 s and 3.2 s both print "3s": R214 moved nothing the reader sees
    expect(printedCannotCastSeconds(2.6)).toBe(printedCannotCastSeconds(3.2));
    expect(printedCannotCastSeconds(0.7)).toBe(0);
    expect(printedCannotCastSeconds(1.4)).toBe(1);
  });

  it("a stun that ran its full length is not broken by a Divine Shield in the same ms", () => {
    const { e } = stayedLine(13_400, 13_400, 1.4);
    expect(e!.ownerBrokeControlWith).toBeUndefined();
  });

  it("formatter: no blocked second and no break prints nothing; a break alone still prints", () => {
    expect(stayedInCannotCastClause({ ownerCannotCastSeconds: 0.4 })).toBe("");
    expect(
      stayedInCannotCastClause({
        ownerCannotCastSeconds: 0.4,
        ownerCannotCastLifeSavingExcluded: true,
      }),
    ).toBe("");
    expect(
      stayedInCannotCastClause({
        ownerCannotCastSeconds: 0.4,
        ownerBrokeControlWith: { spellName: "Ice Block", atSeconds: 71.9 },
      }),
    ).toBe(" (broke it with Ice Block at 1:11)");
    // no R214 move, no note (a Warrior's clause)
    expect(stayedInCannotCastClause({ ownerCannotCastSeconds: 4 })).toBe(
      " (you could not cast for 4s of it)",
    );
  });

  it("the [CC BOOKMARK] legend says the three are not counted as a target's way out", () => {
    expect(CC_USE_SECTION_HEADER).toContain(
      `no known ready self-breaker of their own (${LIFE_SAVING_NOT_A_WAY_OUT_NOTE})`,
    );
  });
});
