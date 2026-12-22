import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitPowerType,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";

const start = Date.parse("2026-12-10T00:00:00Z");
const stamp = "12/09/2026 16:00:00.000-8";
const press = start + 6000;
const ready = press + 1435;
const actor = "Player-1-0001";
const target = "Player-2-0002";
const selection = "(101120,124904,1),(101118,128344,1)";

function failedAt(at: number, id = 399491): CastFailedEvent {
  return {
    unitGuid: actor, spellId: id, reason: "尚未恢复",
    spellName: "", tSeconds: (at - start) / 1000,
  };
}

function make({
  talents = selection,
  cost = 7500,
  failed = [] as CastFailedEvent[] | null,
  earlierGap = 1334,
  otherPress = false,
  receiptGap = 0,
  reversedSample = false,
} = {}) {
  const starts = [start + 1600, start + 1600 + earlierGap, press].map(
    (timestamp, i) => ({
      srcUnitId: actor, destUnitId: target, timestamp, spellId: "399491",
      logLine: { timestamp, lineIndex: 10 + 4 * i, event: LogEvent.SPELL_CAST_START },
    }) as ISpellEvent,
  );
  const casts = starts.map((row, i) => {
    const timestamp = row.timestamp + (i === 2 ? receiptGap : 0);
    return {
      ...row, timestamp,
      powerCosts: [{ type: CombatUnitPowerType.Mana, cost: i === 0 ? cost : 7500 }],
      logLine: { timestamp, lineIndex: row.logLine.lineIndex! + 1, event: LogEvent.SPELL_CAST_SUCCESS },
    } as ISpellEvent;
  });
  if (otherPress) {
    const timestamp = start + 2400;
    casts.splice(1, 0, {
      ...casts[0]!, timestamp, spellId: "115151",
      logLine: { timestamp, lineIndex: 12, event: LogEvent.SPELL_CAST_SUCCESS },
    } as ISpellEvent);
  }
  const sample = { advancedActorId: actor, logLine: { timestamp: press, lineIndex: 20 } };
  const unit = {
    id: actor, spec: "270",
    info: {
      teamId: "0", talents: [],
      statValues: Array.from({ length: 22 }, (_, i) => i === 15 ? 550 : 0),
    },
    spellCastEvents: casts, castStartEvents: starts, actionIn: [],
    auraEvents: [], healOut: [], damageOut: [],
    advancedActions: reversedSample
      ? [sample, { ...sample, logLine: { timestamp: ready - 1, lineIndex: 99 } }]
      : [sample],
  } as unknown as ICombatUnit;
  const row = stamp + "  COMBATANT_INFO," + actor + ",0," + Array(22).fill(0).join(",") +
    ",270,[" + talents + "],(),[],[],0,0";
  const end = start + 10_000;
  const combat = {
    startTime: start, endTime: end, units: { [actor]: unit },
    rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0", row],
  } as unknown as AtomicArenaCombat;
  return buildActionGcd(unit, start, end, failed, combat);
}

describe("神龙之赐的已付费瞬发重复", () => {
  it("只用当前施法以前的成对按键校准，并保留原生计时及行滞后边界", () => {
    const q = make();
    expect(q.passiveChecksMs(press + 2)).toEqual([ready]);
    expect(q.nextCheckMs(press + 2)).toBe(press + 1601);
    expect(q("115175", ready - 1, start).state).toBe("unknown");
    expect(q("115175", ready, start)).toMatchObject({
      state: "supported", code: "gcd-observed-spell-cadence",
      refs: expect.arrayContaining([
        "L10", "L11", "L14", "L15", "L18", "L19",
        "talent:471761", "DB2:SpellEffect/1189515", "roster-relative-line:2",
      ]),
    });
  });

  it("缺开场选择、费用、干净的历史按键或确认时保留未知", () => {
    for (const opts of [
      { talents: "(101120,124904,1)" },
      { cost: 0 }, { cost: 7499 },
      { earlierGap: 1100 }, { otherPress: true }, { receiptGap: 2 },
      { failed: null },
      { failed: [failedAt(start + 2300)] },
      { failed: [failedAt(press + 1200, 115175)] },
    ]) expect(make(opts)("115175", ready, start).state).toBe("unknown");
    expect(make({ failed: [failedAt(press + 1900, 115175)] })("115175", ready, start))
      .toEqual(make()("115175", ready, start));
  });

  it("可信截断发生逆序时不使用全量开场计时，同毫秒拒绝也否决", () => {
    const q = make({ reversedSample: true });
    expect(q("115175", ready, start).state).toBe("supported");
    expect(q("115175", ready, start, 20).state).toBe("unknown");
    expect(q("115175", ready, start, 17).refs).not.toContain("L19");
    expect(make({ failed: [failedAt(ready, 115175)] })("115175", ready, start, 20).state)
      .toBe("unknown");
  });
});
