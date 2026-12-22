import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import {
  CombatUnitPowerType,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";

const start = 1796097478343;
const press = start + 3000;
const actor = "Player-one";
const cast = (
  spellId: string,
  timestamp = press,
  lineIndex: number | undefined = 1,
) =>
  ({
    srcUnitId: actor,
    destUnitId: "other",
    spellId,
    timestamp,
    logLine: { timestamp, lineIndex, event: LogEvent.SPELL_CAST_SUCCESS },
  }) as ISpellEvent;

function make({
  spec = "65",
  rows,
  heals,
  failed = [] as CastFailedEvent[] | null,
}: {
  spec?: string;
  rows: ISpellEvent[];
  heals: ISpellEvent[];
  failed?: CastFailedEvent[] | null;
}) {
  const statValues = Array<number>(22).fill(0);
  statValues[15] = 518;
  return buildActionGcd({
    id: actor,
    spec,
    info: { statValues, talents: [] },
    spellCastEvents: rows,
    castStartEvents: [],
    actionIn: [],
    auraEvents: [],
    healOut: heals,
    advancedActions: [{
      advancedActorId: actor,
      logLine: { lineIndex: 18, timestamp: press },
    }],
  } as unknown as ICombatUnit, start, start + 10_000, failed);
}

describe("paid Holy Shock on the caster", () => {
  const earlierMs = start + 100;
  const ready = press + 1444;
  const shock = (at: number, line: number, cost = 5000) => ({
    ...cast("20473", at, line), destUnitId: actor,
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost }],
  });
  const heal = (at: number, line: number) => ({
    ...cast("25914", at, line), destUnitId: actor,
    logLine: { timestamp: at, lineIndex: line, event: LogEvent.SPELL_HEAL },
  }) as ISpellEvent;
  const earlier = shock(earlierMs, 10);
  const second = cast("156322", start + 1380, 13);
  const trigger = shock(press, 16);
  const heals = [heal(earlierMs, 8), heal(press, 14)];
  const rows = [earlier, second, trigger];

  it("retains both direct effect lines and the inclusive lag boundary", () => {
    const q = make({ rows, heals });
    expect(q.nextActiveCheckMs(press + 1)).toBe(ready);
    expect(q("156322", ready - 1, start).state).toBe("unknown");
    expect(q("156322", ready, start)).toMatchObject({
      state: "supported", code: "gcd-observed-spell-cadence",
      refs: expect.arrayContaining(["L8", "L10", "L13", "L14", "L16"]),
    });
  });

  it("does not use a reversed-time heal outside the trusted line cut", () => {
    const q = make({
      rows: [earlier, second, shock(press, 21)],
      heals: [heal(earlierMs, 8), heal(press, 19)],
    });
    expect(q("156322", ready, start).code).toBe("gcd-observed-spell-cadence");
    expect(q("156322", ready, start, 18).refs).not.toContain("L19");
  });

  it("requires prior paid self-heal evidence on both casts", () => {
    for (const changes of [
      { heals: heals.slice(1) },
      { heals: [heals[0]!, heal(press, 17)] },
      { heals: [heals[0]!, heal(press + 1, 14)] },
      { heals: [heals[0]!, { ...heals[1]!, destUnitId: "Player-other" }] },
      { heals: [...heals, heal(press, 15)] },
      { rows: [earlier, second, shock(press, 16, 0)] },
      { rows: [earlier, second, shock(press, 16, 4999)] },
      { spec: "70" },
      { failed: null },
      { failed: [{
        unitGuid: actor,
        spellId: 156322,
        spellName: "Eternal Flame",
        reason: "Not yet recovered",
        tSeconds: (ready - 1 - start) / 1000,
      }] },
    ]) {
      const q = make({ rows, heals, ...changes });
      expect(q("156322", ready, start).state).toBe("unknown");
    }
  });
});
