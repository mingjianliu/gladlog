import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";

const actor = "Player-one";
const heal = "77472";
const bar = (
  t: number,
  line: number,
  spellId = heal,
  event = LogEvent.SPELL_CAST_START,
) =>
  ({
    srcUnitId: actor,
    destUnitId: actor,
    spellId,
    timestamp: t,
    logLine: { timestamp: t, lineIndex: line, event },
  }) as ISpellEvent;
const cast = (t: number, line: number, spellId = heal) =>
  bar(t, line, spellId, LogEvent.SPELL_CAST_SUCCESS);
const failure = (
  t: number,
  reason = "Interrupted",
  unitGuid = actor,
): CastFailedEvent => ({
  unitGuid,
  spellId: Number(heal),
  spellName: "Healing Wave",
  reason,
  tSeconds: t / 1000,
});
const kick = (t: number, line: number) => ({
  ...bar(t, line, "1766", LogEvent.SPELL_INTERRUPT),
  srcUnitId: "other",
  extraSpellId: heal,
});
function reader(
  starts: ISpellEvent[],
  success: ISpellEvent[],
  failed: CastFailedEvent[] | null = [],
  kicks: ISpellEvent[] = [],
) {
  const unit = {
    id: actor,
    spellCastEvents: success,
    castStartEvents: starts,
    actionIn: kicks,
    auraEvents: [],
    healOut: [],
    advancedActions: [2000, 3500, 4500, 5500, 6500, 7500, 8500].map(
      (timestamp, i) => ({
        advancedActorId: actor,
        logLine: { timestamp, lineIndex: 100 + i },
      }),
    ),
  } as unknown as ICombatUnit;
  return buildActionGcd(unit, 0, 10000, failed);
}

describe("GCD ownership across cast endings", () => {
  it("keeps the initial GCD and does not charge a subsequent instant to a stopped bar", () => {
    // Shifted 12.1.7 owner log. Start, stop, another press, instant success.
    const q = reader(
      [bar(3036, 1)],
      [cast(6283, 3, "61295"), cast(7635, 4)],
      [failure(3811)],
    );
    expect(q(heal, 3900, 0)).toMatchObject({
      state: "unknown",
      refs: expect.arrayContaining(["L1"]),
    });
    expect(q(heal, 5100, 0).state).toBe("supported");
    expect(q(heal, 8000, 0)).toMatchObject({
      state: "unknown",
      required: true,
      refs: expect.arrayContaining(["L4"]),
    });
    expect(q(heal, 9235, 0).state).toBe("unknown");
    expect(q(heal, 9236, 0).state).toBe("supported");
  });

  it("needs the stop stream to assign a later success to a bar", () => {
    const read = (failed: CastFailedEvent[] | null) =>
      reader([bar(3000, 1)], [cast(4700, 4)], failed);
    expect(read([])(heal, 4900, 0).state).toBe("supported");
    for (const q of [read(null), read([failure(3150)])]) {
      expect(q(heal, 3900, 0).state).toBe("unknown");
      expect(q(heal, 4900, 0)).toMatchObject({
        state: "unknown",
        refs: expect.arrayContaining(["L4"]),
      });
      expect(q(heal, 6301, 0).state).toBe("supported");
    }
  });

  it("respects the outcome language, unit, and prefix of a stop", () => {
    const read = (f: CastFailedEvent) =>
      reader([bar(3000, 1)], [cast(4700, 4)], [f])(heal, 4900, 0);
    expect(read(failure(3150, "被打断")).state).toBe("unknown");
    expect(read(failure(3150, "Interrupted", "other")).state).toBe("supported");
    expect(read(failure(3150, "Not yet recovered")).state).toBe("supported");
    expect(read(failure(4800)).state).toBe("supported");
  });

  it("an earlier interrupt invalidates a pairing without erasing the original start", () => {
    const q = reader([bar(3000, 1)], [cast(4700, 4)], [], [kick(3500, 2)]);
    expect(q(heal, 3600, 0)).toMatchObject({
      state: "unknown",
      refs: expect.arrayContaining(["L1", "L2"]),
    });
    expect(q(heal, 4700, 0, 3).state).toBe("supported");
    expect(q(heal, 4700, 0, 4)).toMatchObject({
      state: "unknown",
      refs: expect.arrayContaining(["L4"]),
    });
    const later = reader([bar(3000, 1)], [cast(4700, 4)], [], [kick(4700, 5)]);
    expect(later(heal, 4800, 0).state).toBe("supported");
  });

  it("does not pair a distant success through another cast-ending button", () => {
    expect(
      reader([bar(3000, 1)], [cast(5500, 2, "61295"), cast(7800, 3)])(
        heal,
        8000,
        0,
      ).state,
    ).toBe("unknown");
    expect(reader([bar(3000, 1)], [cast(7800, 3)])(heal, 8000, 0).state).toBe(
      "supported",
    );
  });

  it("does not charge a queued completion a second time or reuse its owner", () => {
    const starts = [bar(3000, 1), bar(4300, 2, "2061")];
    const q = reader(starts, [cast(4520, 3)]);
    expect(q(heal, 5900, 0).state).toBe("unknown");
    expect(q(heal, 5901, 0).state).toBe("supported");
    expect(
      reader(starts, [cast(4520, 3), cast(4660, 4)])(heal, 5901, 0).state,
    ).toBe("unknown");
    expect(reader(starts, [cast(4701, 3)])(heal, 5901, 0).state).toBe(
      "unknown",
    );
  });
});
