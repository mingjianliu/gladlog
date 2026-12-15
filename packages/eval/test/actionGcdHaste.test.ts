import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import {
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
  spec = "70",
  rating = 880,
  rows = [cast("20271")],
  sample = press,
  stats = 22,
  offset = 0,
  starts = [] as ISpellEvent[],
  failed = [] as CastFailedEvent[],
} = {}) {
  const statValues = Array<number>(stats).fill(0);
  statValues[15] = rating;
  return buildActionGcd(
    {
      id: actor,
      spec,
      logClockOffsetMs: offset,
      info: { statValues },
      spellCastEvents: rows,
      castStartEvents: starts,
      actionIn: [],
      auraEvents: [],
      healOut: [],
      advancedActions: [
        {
          advancedActorId: actor,
          logLine: { lineIndex: 2, timestamp: sample },
        },
      ],
    } as unknown as ICombatUnit,
    start,
    start + 10000,
    failed,
  );
}

describe("spec haste on the triggering GCD", () => {
  it("rechecks after a rating-only GCD plus inclusive row lag, preserving the unmodified boundary", () => {
    // 880 rating / 44 = 20%. 1500/1.20 = 1250 ms.
    const q = make();
    expect(q.nextHasteCheckMs(press)).toBeNull();
    expect(q.nextHasteCheckMs(press + 1)).toBe(press + 1351);
    expect(q.nextHasteCheckMs(press + 1351)).toBeNull();
    expect(q.nextCheckMs(press + 1)).toBe(press + 1601);
    expect(q("774", press + 1350, start).state).toBe("unknown");
    expect(q("774", press + 1351, start)).toMatchObject({
      state: "supported",
      code: "gcd-hasted-recorded-history",
      refs: expect.arrayContaining([
        "DB2:SpellEffect/1266226",
        "L1",
        "L2",
        actor + "@" + press + "/20271",
        "opening-haste-rating:" + actor + "@" + start + "/880",
      ]),
    });
  });
  it("does not transfer the candidate's mask or another spec's effect", () => {
    for (const q of [
      make({ spec: "257" }),
      make({ spec: "" }),
      make({ rows: [cast("774")] }),
      make({ rating: 0 }),
      make({ rating: NaN }),
      make({ stats: 23 }),
      make({ offset: -365 * 86400000 }),
    ]) {
      expect(q.nextHasteCheckMs(press + 1)).toBeNull();
      expect(q("20271", press + 1351, start).state).toBe("unknown");
    }
  });
  it("requires recent own evidence and clean history even after the adjusted boundary", () => {
    const ms = press + 1351;
    expect(make({ sample: ms - 2001 })("774", ms, start).state).toBe("unknown");
    expect(make({ sample: ms })("774", ms, start).state).toBe("unknown");
    expect(make({ sample: ms })("774", ms, start, 2).state).toBe("supported");
    expect(make()("774", ms, null).state).toBe("unknown");
    expect(make()("774", ms, ms - 2099).state).toBe("unknown");
    expect(make()("774", ms, ms - 2100).state).toBe("supported");
  });
  it("cannot erase an unpriced timer or use later evidence", () => {
    const ms = press + 1351;
    const prior = cast("774", press - 100, 0);
    const later = cast("774", ms, 3);
    const q = make({ rows: [prior, cast("20271")] });
    expect(q("774", ms, start).state).toBe("unknown");
    expect(q.nextHasteCheckMs(press + 1)).toBe(press + 1501);
    expect(make({ rows: [cast("20271"), later] })("774", ms, start)).toEqual(
      make()("774", ms, start),
    );
    expect(
      make({ rows: [cast("20271"), later] })("774", ms, start, 3).state,
    ).toBe("unknown");
    const unconfirmed = {
      ...cast("20271"),
      logLine: { ...cast("20271").logLine, event: LogEvent.SPELL_CAST_START },
    } as ISpellEvent;
    expect(
      make({ rows: [], starts: [unconfirmed] })("774", ms, start).state,
    ).toBe("unknown");
  });
});

describe("observed spell GCD intervals", () => {
  const rows = (gap = 1300, id = "33076", next = "2050") => [
    cast(id, start + 100, 10),
    cast(next, start + 100 + gap, 11),
    cast(id, press, 12),
  ];
  const ready = press + 1401;
  it("waits for the slower of rating and a prior direct pair, then the full row lag", () => {
    const q = make({ spec: "257", rows: rows() });
    expect(q.nextHasteCheckMs(press + 1)).toBe(ready);
    expect(q.nextCheckMs(press + 1)).toBe(press + 1601);
    expect(q("17", ready - 1, start).state).toBe("unknown");
    expect(q("17", ready, start)).toMatchObject({
      code: "gcd-observed-spell-cadence",
      state: "supported",
      refs: expect.arrayContaining([
        "L10",
        "L11",
        "L12",
        "DB2:SpellMisc/33076",
        "DB2:StartRecoveryCategory/2050/133",
      ]),
    });
    expect(
      make({ spec: "257", rows: rows(1160) }).nextHasteCheckMs(press + 1),
    ).toBe(press + 1351);
    expect(q("17", ready, start + 101).state).toBe("unknown");
  });
  it("never borrows a different spell, unconfirmed, future, or out-of-order interval", () => {
    const [a, b, c] = rows();
    for (const observed of [
      [a!, c!],
      [cast("17", start + 100, 10), b!, c!],
      [a!, cast("2050", start + 1400, 14), c!],
      [a!, { ...b!, srcUnitId: "other" }, c!],
      [c!, cast("33076", press + 2000, 13), cast("2050", press + 3250, 14)],
      rows(1351),
      rows(1149),
      rows(1300, "589"),
      rows(1300, "774"),
      rows(1300, "33076", "264735"),
      rows(1300, "33076", "47540"),
    ]) {
      const q = make({ spec: "257", rows: observed });
      expect(q("17", ready, start).state).toBe("unknown");
      expect(q.nextHasteCheckMs(press + 1)).toBeNull();
    }
  });
  it("keeps ambiguous not-ready refusals unknown and ignores later or foreign refusals", () => {
    const read = (at: number, unitGuid = actor) => {
      const failed = [
        {
          unitGuid,
          spellId: 77472,
          reason: "Not yet recovered",
          spellName: "Healing Wave",
          tSeconds: (at - start) / 1000,
        },
      ];
      return make({ spec: "264", rows: rows(1300, "61295", "73685"), failed })(
        "77472",
        ready,
        start,
      );
    };
    expect(read(press + 463).state).toBe("unknown");
    expect(read(ready).state).toBe("supported");
    expect(read(press + 463, "other").state).toBe("supported");
  });
});
