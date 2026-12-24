import categories from "@gladlog/analysis/src/actionWindows/actionGcdCategories.json";
import timers from "@gladlog/analysis/src/actionWindows/actionGcdTimers.json";
import {
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";

const actor = "Player-test";
const survival = "264735";
const mark = "257284";
const proc = "199579";

function cast(id: string, t: number, line: number): ISpellEvent {
  return {
    spellId: id,
    timestamp: t,
    srcUnitId: actor,
    destUnitId: actor,
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: t,
      lineIndex: line,
    },
  } as ISpellEvent;
}

function reader(
  casts: ISpellEvent[],
  sample = 3000,
  starts: ISpellEvent[] = [],
  kicks: ISpellEvent[] = [],
) {
  return buildActionGcd(
    {
      id: actor,
      spellCastEvents: casts,
      castStartEvents: starts,
      actionIn: kicks,
      auraEvents: [],
      healOut: [],
      advancedActions: [
        {
          advancedActorId: actor,
          logLine: { timestamp: sample, lineIndex: 10 },
        },
      ],
    } as unknown as ICombatUnit,
    0,
    10000,
  );
}

describe("DB2 recovery categories", () => {
  it("uses category 133 only for the common timer and keeps its own category recent", () => {
    expect(categories.build).toBe(timers.build);
    expect(categories.exceptions[survival]).toBe(1830);
    const query = reader([cast(mark, 3000, 1)]);
    expect(query(survival, 3095, 0)).toMatchObject({
      state: "supported",
      code: "gcd-separate-category",
      refs: expect.arrayContaining([
        "DB2:StartRecoveryCategory/264735/1830",
        "DB2:StartRecoveryCategory/257284/133",
        "L1",
        "L10",
      ]),
    });
    expect(query(mark, 3095, 0)).toMatchObject({
      state: "unknown",
      required: true,
    });
    const inverse = reader([cast(survival, 3000, 1)]);
    expect(inverse(mark, 3095, 0).code).toBe("gcd-separate-category");
    expect(inverse(survival, 3095, 0)).toMatchObject({
      state: "unknown",
      required: true,
    });
  });

  it("a later private timer cannot conceal a recent ordinary press", () => {
    const query = reader([cast(mark, 2850, 1), cast(survival, 3000, 2)]);
    expect(query(mark, 3095, 0)).toMatchObject({
      state: "unknown",
      required: true,
    });
    expect(query(survival, 3095, 0)).toMatchObject({
      state: "unknown",
      required: true,
    });
  });

  it("requires fresh prefix evidence even when categories differ", () => {
    const query = reader([cast(mark, 3000, 1)], 3100);
    expect(query(survival, 3100, 0).state).toBe("unknown");
    expect(query(survival, 3100, 0, 9).state).toBe("unknown");
    expect(query(survival, 3100, 0, 10).state).toBe("supported");
    expect(query(survival, 3101, null).state).toBe("unknown");
    expect(query(survival, 3101, 2900).state).toBe("unknown");
    expect(reader([cast(mark, 3000, 1)], 1000)(survival, 3100, 0).state).toBe(
      "unknown",
    );
    expect(query(proc, 3101, 0).state).toBe("unknown");
  });

  it("prices an interrupted cast with the original bar, not the interrupting spell", () => {
    const bar = cast("2061", 3000, 1);
    bar.logLine.event = LogEvent.SPELL_CAST_START;
    const kick = {
      ...cast("1766", 3050, 2),
      srcUnitId: "enemy",
      extraSpellId: "2061",
    };
    kick.logLine.event = LogEvent.SPELL_INTERRUPT;
    const query = reader([], 3000, [bar], [kick]);
    expect(query(survival, 3100, 0)).toMatchObject({
      state: "supported",
      refs: expect.arrayContaining([
        "DB2:StartRecoveryCategory/2061/133",
        "L1",
        "L2",
      ]),
    });
    expect(query("2061", 3100, 0).state).toBe("unknown");
  });

  it.each(["47568", "1233448"])(
    "keeps the Death Knight %s category separate",
    (id) => {
      const q = reader([cast("47541", 3000, 1)]);
      expect(q(id, 3100, 0).code).toBe("gcd-separate-category");
      expect(reader([cast(id, 3000, 1)])("47541", 3100, 0).code).toBe(
        "gcd-separate-category",
      );
    },
  );
});
