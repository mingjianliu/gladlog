import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionChannel } from "../scripts/roundState/actionChannel";

const actor = "monk",
  ally = "ally",
  mist = "115175",
  gift = "399491",
  vivify = "116670",
  envelop = "124682";
const at = 1000;
const active = { id: mist, basis: "channel", from: at, line: 13271 };
function row(
  event: LogEvent,
  spellId: string,
  timestamp: number,
  lineIndex: number,
  destUnitId = ally,
  srcUnitId = actor,
) {
  return {
    spellId,
    timestamp,
    srcUnitId,
    destUnitId,
    logLine: { event, timestamp, lineIndex },
  } as unknown as ISpellEvent;
}
const success = (id: string, t: number, line: number, dest = ally) =>
  row(LogEvent.SPELL_CAST_SUCCESS, id, t, line, dest);
const start = (id: string, t: number, line: number) =>
  row(LogEvent.SPELL_CAST_START, id, t, line, "000");
const aura = (target: string, t: number, line: number, source = actor) =>
  row(LogEvent.SPELL_AURA_APPLIED, mist, t, line, target, source);
const close = (target: string, t: number, line: number) =>
  row(LogEvent.SPELL_AURA_REMOVED, mist, t, line, target);
const opened = success(mist, at, 13271);
const primary = aura(actor, at, 13270),
  recipient = aura(ally, at + 10, 13274);
const parallel = success(gift, 1956, 13452);
const began = start(gift, 1956, 13451);
const failure: CastFailedEvent = {
  unitGuid: actor,
  spellId: Number(mist),
  spellName: "Soothing Mist",
  reason: "Interrupted",
  tSeconds: 2,
};
function reader({
  casts = [opened],
  starts = [] as ISpellEvent[],
  mine = [primary],
  theirs = [recipient],
  kicks = [] as ISpellEvent[],
  failed = [] as CastFailedEvent[] | null,
  since = 0 as number | null,
} = {}) {
  const unit = {
    id: actor,
    spellCastEvents: casts,
    castStartEvents: starts,
    actionIn: kicks,
    auraEvents: mine,
  } as unknown as ICombatUnit;
  const combat = {
    startTime: 0,
    endTime: 14000,
    units: { [actor]: unit, [ally]: { id: ally, auraEvents: theirs } },
  } as unknown as AtomicArenaCombat;
  return buildActionChannel(combat, unit, failed, () => since);
}
describe("Soothing Mist channel commitment in the recorded prefix", () => {
  it("does not grant a parallel press without the interruption stream", () => {
    const q = reader({ failed: null });
    const continued = reader({ failed: null, casts: [opened, parallel], starts: [began] });
    for (const id of [vivify, gift, mist]) {
      for (const result of [
        q(id, ally, 1800, 2200, active),
        continued(id, ally, 2057, 5000, null),
      ]) {
        expect(result.commitment).toMatchObject({
          state: "unknown", code: "soothing-channel-history-missing",
        });
        expect(result.timing).toBeUndefined();
      }
    }
    expect(q(vivify, ally, 9000, 10000, null).commitment.state).toBe("supported");
  });

  it("gives instant timing only to the two named heals on the channel recipient", () => {
    const q = reader();
    for (const id of [vivify, envelop]) {
      expect(q(id, ally, 1800, 1801, active)).toMatchObject({
        commitment: {
          state: "supported",
          code: "soothing-channel-parallel",
          refs: expect.arrayContaining(["L13270", "L13271", "L13274"]),
        },
        timing: {
          code: "soothing-target-instant",
          earliestFinishMs: 1800,
          latestFinishMs: 1800,
        },
      });
      expect(q(id, actor, 1800, 2200, active).commitment.state).toBe("unknown");
      expect(q(id, ally, 1800, 1800, active).timing).toBeUndefined();
    }
    expect(q(gift, ally, 1800, 2100, active).commitment.state).toBe(
      "supported",
    );
    expect(q(gift, ally, 1800, 2100, active).timing).toBeUndefined();
    expect(q("116849", ally, 1800, 2200, active).commitment.state).toBe(
      "supported",
    );
    expect(q("336126", actor, 1800, 2200, active).commitment.state).toBe(
      "unknown",
    );
  });
  it("requires the actual actor, both live auras, correct press and opening clock", () => {
    for (const q of [
      reader({ mine: [] }),
      reader({ theirs: [] }),
      reader({ theirs: [aura(ally, 1010, 13274, "foreign")] }),
      reader({ casts: [success(mist, at, 13271, actor)] }),
      reader({ casts: [success(mist, at, 13271, "missing")] }),
      reader({ since: null }),
      reader({ since: 1001 }),
      reader({ theirs: [aura(ally, 1101, 13274)] }),
    ]) {
      expect(q(vivify, ally, 1500, 1800, active).commitment.state).toBe(
        "unknown",
      );
    }
    expect(reader()(vivify, ally, 1009, 1800, active).commitment.state).toBe(
      "unknown",
    );
    expect(
      reader()(vivify, ally, 1500, 1800, { ...active, line: 3 }).commitment
        .state,
    ).toBe("unknown");
    expect(
      reader()(vivify, ally, 1500, 1800, { ...active, basis: "bar" }).commitment
        .state,
    ).toBe("unknown");
  });
  it("retains a channel after a same-millisecond parallel START and SUCCESS without reading a future tick", () => {
    // 12.1.7 raw line sequence. The next Soothing Mist tick at +823ms
    // after this Gift is deliberately absent from both fixtures.
    const q = reader({ casts: [opened, parallel], starts: [began] });
    const later = reader({
      casts: [opened, parallel, success(gift, 3365, 13669)],
      starts: [began, start(gift, 3365, 13668)],
      mine: [primary, close(actor, 4689, 13837)],
    });
    const got = q(mist, ally, 2057, 5000, null);
    expect(got.commitment).toMatchObject({
      state: "unknown",
      code: "soothing-channel-continued",
      refs: expect.arrayContaining(["L13452"]),
    });
    expect(later(mist, ally, 2057, 5000, null)).toEqual(got);
    expect(later(mist, ally, 4689, 5000, null).commitment.code).toBeUndefined();
    expect(q(vivify, ally, 2057, 5000, null).timing?.latestFinishMs).toBe(2057);
    expect(q(mist, ally, 1955, 5000, null).commitment.code).toBeUndefined();
    expect(q(mist, ally, 9000, 10000, null).commitment.code).toBeUndefined();
  });
  it("allows a one-ms adjacent pair and a refresh but never crosses a close or a reapplication", () => {
    const next = success(envelop, 2065, 6057);
    const first = start(envelop, 2064, 6056);
    const refresh = row(LogEvent.SPELL_AURA_REFRESH, mist, 2079, 6060);
    const common = {
      casts: [success(mist, at, 5947), next],
      starts: [first],
      mine: [aura(actor, at, 5946)],
      theirs: [aura(ally, at + 1, 5950), refresh],
    };
    const q = reader(common);
    expect(q(mist, ally, 2064, 5000, null).commitment.code).toBeUndefined();
    expect(q(mist, ally, 2065, 5000, null).commitment.refs).not.toContain(
      "L6060",
    );
    expect(q(mist, ally, 2166, 5000, null).commitment).toMatchObject({
      code: "soothing-channel-continued",
      refs: expect.arrayContaining(["L6056", "L6057", "L6060"]),
    });
    for (const bad of [
      reader({ ...common, starts: [first, first] }),
      reader({ ...common, starts: [start(envelop, 2063, 6056)] }),
      reader({ ...common, starts: [start(envelop, 2064, 6055)] }),
      reader({
        ...common,
        theirs: [common.theirs[0]!, close(ally, 2070, 6058), refresh],
      }),
      reader({
        ...common,
        theirs: [common.theirs[0]!, aura(ally, 2070, 6058), refresh],
      }),
      reader({ ...common, theirs: [refresh] }),
    ])
      expect(bad(mist, ally, 2166, 5000, null).commitment.code).toBeUndefined();
  });
  it("waits for a resync witness and rejects a stale channel after it", () => {
    const mine = [
      primary,
      ...Array.from({ length: 5 }, (_, j) =>
        row(LogEvent.SPELL_AURA_APPLIED, String(j), 1005, 13280 + j, actor),
      ),
    ];
    const q = reader({ mine, casts: [success(mist, at, 13271, actor)] });
    expect(q(vivify, actor, 1004, 2000, active).timing).toBeDefined();
    expect(q(vivify, actor, 1005, 2000, active).timing).toBeUndefined();
  });
  it("binds a fresh aura after an earlier close in the same batch and rejects ambiguous restarts", () => {
    const closed = close(actor, at, 13269);
    const q = reader({ mine: [closed, primary] });
    expect(q(vivify, ally, 1400, 2000, active).commitment).toMatchObject({
      code: "soothing-channel-parallel",
      refs: expect.arrayContaining(["L13269", "L13270", "L13271", "L13274"]),
    });
    for (const bad of [
      reader({ mine: [closed] }),
      reader({
        mine: [
          closed,
          row(LogEvent.SPELL_AURA_REFRESH, mist, at, 13270, actor),
        ],
      }),
      reader({ mine: [close(actor, at, 13272), aura(actor, at, 13273)] }),
      reader({ mine: [closed, aura(actor, at, 13269)] }),
      reader({ mine: [closed, primary], since: at + 1 }),
    ])
      expect(bad(vivify, ally, 1400, 2000, active).commitment.state).toBe(
        "unknown",
      );
  });
  it("stops on a real end, a new cast, a different recipient or an interrupted channel", () => {
    const common = { casts: [opened, parallel], starts: [began] };
    const kick = {
      ...row(LogEvent.SPELL_INTERRUPT, "2139", 2000, 13480, actor, "enemy"),
      extraSpellId: mist,
    };
    for (const q of [
      reader({ ...common, mine: [primary, close(actor, 2000, 13480)] }),
      reader({ ...common, theirs: [recipient, close(ally, 2000, 13480)] }),
      reader({ ...common, kicks: [kick] }),
      reader({ ...common, failed: [failure] }),
      reader({
        ...common,
        casts: [opened, parallel, success("467307", 2000, 13480)],
      }),
      reader({
        ...common,
        casts: [opened, parallel, success(envelop, 2000, 13480, actor)],
      }),
      reader({ ...common, starts: [began, start(vivify, 2000, 13480)] }),
      reader({ ...common, starts: [start(gift, 1350, 13350)] }),
    ])
      expect(q(mist, ally, 2057, 5000, null).commitment.code).toBeUndefined();
    expect(
      reader({ ...common, failed: [{ ...failure, unitGuid: "enemy" }] })(
        mist,
        ally,
        2057,
        5000,
        null,
      ).commitment.state,
    ).toBe("unknown");
  });
  it("keeps the normal answer for an unrelated channel or no commitment", () => {
    const q = reader({ casts: [], mine: [] });
    expect(q(vivify, ally, 1800, 3000, null).commitment).toEqual({
      key: "commitment",
      state: "supported",
      required: true,
      reason: "No modeled active cast commitment",
      refs: [actor + "@1800/" + vivify],
    });
    expect(
      q(vivify, ally, 1800, 3000, { ...active, id: "115294" }).commitment.state,
    ).toBe("unknown");
  });
});

it("does not rebuild a parallel heal from residual Soothing Mist auras after Cheap Shot", () => {
  const stun = { ...row(LogEvent.SPELL_AURA_APPLIED, "1833", 2100, 13500, actor, "rogue"), auraType: "DEBUFF" };
  const q = reader({ casts: [opened, parallel], starts: [began], mine: [primary, stun] });
  expect(q(vivify, ally, 2057, 5000, null).timing).toBeDefined();
  expect(q(vivify, ally, 2101, 5000, null).timing).toBeUndefined();
  expect(q(vivify, ally, 2101, 5000, null).commitment.state).toBe("supported");
  expect(reader({ casts: [opened, parallel], starts: [began], mine: [primary, { ...stun, spellId: "122" }] })(vivify, ally, 2101, 5000, null).timing).toBeDefined();
});
