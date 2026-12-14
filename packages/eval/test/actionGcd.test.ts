import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";

const actor = "Player-test";
const ally = "Player-ally";
const rejuvenation = "774";
const germination = "155777";
const flashHeal = "2061";

function cast(
  spellId: string, timestamp: number, lineIndex: number,
  event = LogEvent.SPELL_CAST_SUCCESS, destUnitId = ally,
): ISpellEvent {
  return {
    spellId, timestamp, srcUnitId: actor, destUnitId,
    logLine: { event, timestamp, lineIndex },
  } as ISpellEvent;
}

function read(successes: ISpellEvent[], starts: ISpellEvent[] = [], sampledAt?: number) {
  const advancedActions = sampledAt === undefined ? [] : [{
    advancedActorId: actor,
    logLine: { timestamp: sampledAt, lineIndex: 80 },
  } as ICombatUnit["advancedActions"][number]];
  return buildActionGcd({
    id: actor, spellCastEvents: successes, castStartEvents: starts,
    actionIn: [], auraEvents: [], healOut: [], advancedActions,
  } as unknown as ICombatUnit, 0, 10_000);
}

describe("causal log GCD evidence", () => {
  it("bounds a logged instant press and honors same-millisecond line order", () => {
    const query = read([cast(rejuvenation, 3_000, 10)]);
    expect(query(rejuvenation, 3_000, 0, 10)).toMatchObject({ state: "unknown" });
    // 774 also has a millisecond-wide companion ambiguity.
    expect(query(rejuvenation, 3_020, 0)).toMatchObject({
      state: "unknown", code: "gcd-recent-confirmed-press", required: true,
      refs: expect.arrayContaining(["L10"]),
    });
    expect(query(rejuvenation, 3_149, 0).code).toBe("gcd-recent-confirmed-press");
    expect(query(rejuvenation, 3_150, 0).code).toBe("gcd-recent-press");
    expect(query(rejuvenation, 3_020, 3_010).state).toBe("unknown");
    expect(query(rejuvenation, 3_000, 0, 9).code).toBe("gcd-missing-history");
    expect(query(rejuvenation, 3_000, 0).code).toBe("gcd-missing-history");
  });

  it("attributes the paired Germination row only once the same-target rows are visible", () => {
    const rows = [cast(germination, 3_000, 10), cast(rejuvenation, 3_000, 11)];
    const query = read(rows);
    expect(query(germination, 3_000, 0, 10).code).toBe("gcd-unknown-button");
    expect(query(germination, 3_000, 0, 11)).toMatchObject({
      state: "unknown", code: "gcd-recent-confirmed-press",
      refs: expect.arrayContaining(["L10", "L11"]),
    });
    expect(read([rows[0]!, cast(rejuvenation, 3_000, 11, LogEvent.SPELL_CAST_SUCCESS, actor)])(
      germination, 3_025, 0,
    ).code).toBe("gcd-unknown-button");
  });

  it("uses a hard cast start only after a matching result and does not restart at completion", () => {
    const query = read(
      [cast(flashHeal, 4_700, 11)],
      [cast(flashHeal, 3_000, 10, LogEvent.SPELL_CAST_START)],
      4_800,
    );
    expect(query(rejuvenation, 3_100, 0).state).toBe("unknown");
    expect(query(rejuvenation, 4_801, 0).code).toBe("gcd-clear-recorded-history");
    const withNewInstant = read(
      [cast(flashHeal, 4_700, 11), cast(flashHeal, 5_100, 12)],
      [cast(flashHeal, 3_000, 10, LogEvent.SPELL_CAST_START)],
      5_050,
    );
    expect(withNewInstant(rejuvenation, 5_101, 0).code).toBe("gcd-recent-press");
  });

  it("uses per-button upper timing, leaving late or broken history unknown", () => {
    const query = read([cast(rejuvenation, 3_000, 10)], [], 4_500);
    expect(query(rejuvenation, 4_599, 0)).toMatchObject({ state: "unknown", required: true });
    expect(query(rejuvenation, 4_601, 0).code).toBe("gcd-clear-recorded-history");
    expect(query(rejuvenation, 4_601, 4_500).code).toBe("gcd-missing-history");
    expect(read([])(rejuvenation, 4_601, null).state).toBe("unknown");
  });

  it("retains catalogue relations and does not let disputed defensive rows deny another press", () => {
    const query = read([cast("264735", 3_000, 10)]);
    expect(query("336126", 3_050, null)).toMatchObject({ state: "supported", code: "gcd-off" });
    expect(query("264735", 3_050, 0).code).toBe("gcd-disputed-button");
    expect(query(rejuvenation, 3_050, 0).state).toBe("unknown");
    expect(query("missing", 3_050, 0).code).toBe("gcd-unknown-button");
  });
});
