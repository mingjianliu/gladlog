import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import {
  CombatUnitPowerType,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";
import { actionSamples } from "../scripts/roundState/alternatives";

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
  since = start,
  stats = 22,
  talents = [] as { id1: number; id2: number; count: number }[],
  offset = 0,
  starts = [] as ISpellEvent[],
  failed = [] as CastFailedEvent[] | null,
  incoming = [] as ISpellEvent[],
  damage = [] as ISpellEvent[],
  auras = [] as ISpellEvent[],
  end = start + 10000,
} = {}) {
  const statValues = Array<number>(stats).fill(0);
  statValues[15] = rating;
  return buildActionGcd(
    {
      id: actor,
      spec,
      logClockOffsetMs: offset,
      info: { statValues, talents },
      spellCastEvents: rows,
      castStartEvents: starts,
      actionIn: incoming,
      damageOut: damage,
      auraEvents: auras,
      healOut: [],
      advancedActions: [
        {
          advancedActorId: actor,
          logLine: { lineIndex: 2, timestamp: sample },
        },
      ],
    } as unknown as ICombatUnit,
    since,
    end,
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

describe("limits on opening haste evidence", () => {
  const talents = [{ id1: 109750, id2: 136008, count: 1 }];
  it("preserves the rating schedule and applies the shared spec-adjusted passive", () => {
    for (const spec of ["65", "70"]) {
      const q = make({ talents, spec });
      const ready = press + (spec === "65" ? 1292 : 1327);
      expect(q("774", ready - 1, start).state).toBe("unknown");
      const read = q("774", ready, start);
      expect(read.state).toBe("supported");
      expect(read.refs.includes("DB2:SpellEffect/1300726")).toBe(spec === "70");
      expect(q("774", press + 1351, start).state).toBe("supported");
      expect(q.nextHasteCheckMs(press + 1)).toBe(press + 1351);
      const option = { actorId: actor, targetId: "ally", kind: "heal" as const, spellId: "774", label: "" };
      const times = actionSamples([press + 1], press + 1800, option, [option], () => [],
        q.nextCheckMs, undefined, undefined, q.nextHasteCheckMs);
      expect(times).toEqual([press + 1, press + 1351, press + 1601]);
    }
  });
  it("keeps unconfirmed starts and missing line numbers out of the haste estimate", () => {
    const row = cast("20271");
    const open = { ...row, logLine: { ...row.logLine, event: LogEvent.SPELL_CAST_START } } as ISpellEvent;
    const unnumbered = { ...row, logLine: { ...row.logLine } };
    Reflect.deleteProperty(unnumbered.logLine, "lineIndex");
    for (const q of [
      make({ talents, rows: [], starts: [open] }),
      make({ talents, rows: [unnumbered] }),
    ]) {
      expect(q("774", press + 1351, start).state).toBe("unknown");
      expect(q.nextHasteCheckMs(press + 1)).toBeNull();
    }
  });
  it("does not reprice a shorter native timer as a 1500 ms trigger", () => {
    const q = make({ talents, rows: [cast("343527")] });
    expect(q.nextCheckMs(press + 1)).toBe(press + 851);
    expect(q.nextHasteCheckMs(press + 1)).toBeNull();
  });
});

describe("Rush of Light on a confirmed instant", () => {
  const ready = press + 1292; // ceil(1500 / 1.20 / 1.05) + 101
  const button = cast("20271", press, 10);
  const aura = (ms = press - 500, event = LogEvent.SPELL_AURA_APPLIED, lineIndex = 3) => ({
    ...cast("407065", ms, lineIndex),
    destUnitId: actor, auraType: "BUFF",
    logLine: { timestamp: ms, event, lineIndex, parameters: [] },
  });
  const refresh = LogEvent.SPELL_AURA_REFRESH;
  const removed = LogEvent.SPELL_AURA_REMOVED;
  const read = (auras: ISpellEvent[] = [aura()], inputs: Parameters<typeof make>[0] = {}) =>
    make({ rows: [button], auras, ...inputs });
  it("keeps independent checks when the opening passive and visible haste overlap", () => {
    const talents = [{ id1: 109750, id2: 136008, count: 1 }];
    const both = press + 1269; // ceil(1500 / 1.20 / 1.02 / 1.05) + 101
    const q = read([aura()], { talents });
    expect(q.passiveChecksMs(press + 1)).toEqual([both, press + 1327]);
    expect(q("774", both - 1, start).state).toBe("unknown");
    expect(q("774", both, start)).toMatchObject({
      state: "supported",
      refs: expect.arrayContaining(["DB2:SpellEffect/1300726", "DB2:SpellEffect/1070296", "L3", "L10"]),
    });
    const option = { actorId: actor, targetId: "ally", kind: "heal" as const, spellId: "774", label: "" };
    const samples = actionSamples([press + 1], press + 1800, option, [option], () => [],
      q.nextCheckMs, undefined, undefined, q.nextHasteCheckMs, undefined, q.nextActiveCheckMs, q.passiveChecksMs);
    expect(samples).toEqual([press + 1, both, ready, press + 1327, press + 1351, press + 1601]);
    expect(read([aura(), aura(both, removed, 11)], { talents })("774", both, start, 11).state).toBe("unknown");
    expect(read([aura(), aura(press + 10, refresh, 11)], { talents })("774", both, start).state).toBe("unknown");
    expect(read([aura()], { talents, failed: null })("774", both, start).state).toBe("unknown");
    expect(read([aura()], { talents, failed: [{
      unitGuid: actor, spellId: 774, reason: "Not yet recovered", spellName: "Rejuvenation",
      tSeconds: (both - 1 - start) / 1000,
    }] })("774", both, start).state).toBe("unknown");
  });
  it("keeps the rating and native boundaries, allowing a separate timed recheck", () => {
    const q = read([aura(), aura(press - 101, refresh, 4)]);
    expect(q("774", ready - 1, start).state).toBe("unknown");
    expect(q("774", ready, start)).toMatchObject({
      state: "supported", code: "gcd-hasted-recorded-history",
      refs: expect.arrayContaining(["DB2:SpellEffect/1070296", "DB2:SpellEffect/1266226", "L3", "L4", "L10"]),
    });
    expect(q.nextActiveCheckMs(press)).toBeNull();
    expect(q.nextActiveCheckMs(press + 1)).toBe(ready);
    expect(q.nextActiveCheckMs(ready)).toBeNull();
    expect(q.nextHasteCheckMs(press + 1)).toBe(press + 1351);
    expect(q("774", press + 1351, start)).toEqual(read([])("774", press + 1351, start));
    const option = { actorId: actor, targetId: "ally", kind: "heal" as const, spellId: "774", label: "" };
    const samples = actionSamples([press + 1], press + 1800, option, [option], () => [],
      q.nextCheckMs, undefined, undefined, q.nextHasteCheckMs, q.confirmedHasteChecks, q.nextActiveCheckMs);
    expect(samples).toEqual([press + 1, ready, press + 1351, press + 1601]);
  });
  it("requires the attempt stream for Rush while keeping the independent rating check", () => {
    const q = read([aura()], { failed: null });
    expect(q("774", ready, start).state).toBe("unknown");
    expect(q.nextActiveCheckMs(press + 1)).toBeNull();
    expect(q.nextHasteCheckMs(press + 1)).toBe(press + 1351);
    expect(q("774", press + 1351, start).state).toBe("supported");
  });
  it("reads only the visible prefix and rechecks after a removal or refusal", () => {
    const q = read([aura(), aura(ready, removed, 11)]);
    expect(q("774", ready, start)).toEqual(read()("774", ready, start));
    expect(q("774", ready, start, 11).state).toBe("unknown");
    expect(q("774", ready + 1, start).state).toBe("unknown");
    const refused = (ms: number, unitGuid = actor) => read([aura()], { failed: [{
      unitGuid, spellId: 774, reason: "Not yet recovered", spellName: "Rejuvenation",
      tSeconds: (ms - start) / 1000,
    }] })("774", ready, start).state;
    expect(refused(ready - 1)).toBe("unknown");
    expect(refused(ready)).toBe("supported");
    expect(refused(ready - 1, "ally")).toBe("supported");
  });
  it("rejects a missing, foreign, re-stated, interrupted or misordered grant", () => {
    const unnumbered = aura();
    Reflect.deleteProperty(unnumbered.logLine, "lineIndex");
    const batch = Array.from({ length: 5 }, (_, i) =>
      ({ ...aura(press - 498, LogEvent.SPELL_AURA_APPLIED, 4 + i), spellId: String(333 + i) }));
    for (const rows of [
      [], [unnumbered], [aura(press - 100)], [aura(press - 500, refresh)],
      [aura(), aura(press - 101, refresh, 2)], [aura(), aura(press + 1, removed, 11)],
      [aura(press - 500, removed, 2), aura(press - 500)],
      [aura(), ...batch], [{ ...aura(), srcUnitId: "ally" }], [{ ...aura(), destUnitId: "ally" }],
      [aura(press - 500, LogEvent.SPELL_AURA_APPLIED, 10)], [aura(), aura(press, refresh, 9)],
    ]) expect(read(rows)("774", ready, start).state).toBe("unknown");
    expect(read()("774", ready, null).state).toBe("unknown");
    expect(read([aura(start + 1)])("774", ready, start + 2).state).toBe("unknown");
  });
  it("withholds active haste for dose changes or a later refresh", () => {
    for (const event of [LogEvent.SPELL_AURA_APPLIED_DOSE, LogEvent.SPELL_AURA_REMOVED_DOSE, refresh]) {
      const q = read([aura(), aura(press + 300, event, 11)]);
      expect(q("774", ready, start).state).toBe("unknown");
    }
  });
  it("does not add a haste sample for a button off the global clock", () => {
    const option = { actorId: actor, targetId: actor, kind: "defensive" as const, spellId: "122470", label: "" };
    const ticks = actionSamples([press + 1], press + 1800, option, [option], () => [],
      () => null, undefined, undefined, undefined, undefined, read().nextActiveCheckMs);
    expect(ticks).toEqual([press + 1]);
  });
  it("does not extend the base duration through a gap between refreshes", () => {
    const at = start + 15000;
    const when = at + 1292;
    const test = (rows: ISpellEvent[]) => read(rows, {
      rows: [cast("20271", at, 10)], sample: at, end: at + 2000,
    })("774", when, start).state;
    expect(test([aura(when - 9899)])).toBe("supported");
    expect(test([aura(when - 9900)])).toBe("unknown");
    expect(test([aura(at - 10999), aura(at - 1000, refresh, 4)])).toBe("supported");
    expect(test([aura(at - 11000), aura(at - 1000, refresh, 4)])).toBe("unknown");
  });
  it("requires a confirmed instant with its own mask and native timer", () => {
    const bar = { ...button, logLine: { ...button.logLine, event: LogEvent.SPELL_CAST_START } };
    for (const q of [
      read([aura()], { rows: [], starts: [bar] }),
      read([aura()], { rows: [cast("774", press, 10)] }),
      read([aura()], { spec: "65" }), read([aura()], { rating: 0 }),
    ]) expect(q("774", ready, start).state).toBe("unknown");
    expect(read([aura()], { rows: [cast("343527", press, 10)] }).nextActiveCheckMs(press + 1)).toBeNull();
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
  it("requires the attempt stream before using a prior interval", () => {
    const q = make({ spec: "257", rows: rows(), failed: null });
    expect(q("17", ready, start).state).toBe("unknown");
    expect(q.nextHasteCheckMs(press + 1)).toBeNull();
    expect(q.nextCheckMs(press + 1)).toBe(press + 1601);
    expect(q("17", press + 1601, start).state).toBe("supported");
  });
  it("keeps consecutive global instants across proven off-global and non-press rows", () => {
    const from = cast("33076", start + 100, 10);
    const middle = cast("586", start + 700, 11);
    const end = cast("2050", start + 1400, 12);
    const next = cast("33076", press, 13);
    const read = (between: ISpellEvent, starts: ISpellEvent[] = []) =>
      make({ spec: "257", rows: [from, between, end, next], starts });
    const q = read(middle);
    expect(q.nextHasteCheckMs(press + 1)).toBe(ready);
    expect(q("17", ready - 1, start).state).toBe("unknown");
    expect(q("17", ready, start)).toMatchObject({
      state: "supported",
      refs: expect.arrayContaining(["L10", "L11", "L12", "L13", "off-global:586"]),
    });
    expect(q("17", ready, start + 101).state).toBe("unknown");
    expect(read(cast("289655", middle.timestamp, 11))("17", ready, start)).toMatchObject({
      state: "supported", refs: expect.arrayContaining(["non-press:289655", "L11"]),
    });
    const bar = cast("2061", start + 500, 11);
    bar.logLine.event = LogEvent.SPELL_CAST_START;
    for (const invalid of [
      read(cast("17", middle.timestamp, 11)),
      read(cast("999999999", middle.timestamp, 11)),
      read(cast("586", middle.timestamp, 14)),
      read(middle, [bar]),
    ]) expect(invalid("17", ready, start).state).toBe("unknown");
  });
  it("uses the start of an already completed bar as the second global press", () => {
    const from = cast("33076", start + 100, 10);
    const bar = cast("2061", start + 1400, 11);
    bar.logLine.event = LogEvent.SPELL_CAST_START;
    const done = cast("2061", start + 2500, 12);
    const next = cast("33076", press, 13);
    const read = (rows: ISpellEvent[], starts = [bar]) =>
      make({ spec: "257", rows, starts });
    const q = read([from, done, next]);
    expect(q.nextHasteCheckMs(press + 1)).toBe(ready);
    expect(q("17", ready - 1, start).state).toBe("unknown");
    expect(q("17", ready, start)).toMatchObject({
      state: "supported", code: "gcd-observed-spell-cadence",
      refs: expect.arrayContaining(["L10", "L11", "L12", "L13"]),
    });
    expect(q("17", ready, start + 101).state).toBe("unknown");
    const other = cast("2061", start + 1590, 12);
    other.logLine.event = LogEvent.SPELL_CAST_START;
    for (const invalid of [
      read([from, next]),
      read([from, done, next], []),
      read([from, done, next], [bar, other]),
      read([from, cast("19750", done.timestamp, 12), next]),
      read([from, cast("2061", done.timestamp, 14), next]),
      read([from, cast("2061", press + 15, 14), next]),
      read([from, cast("17", start + 600, 11), done, next]),
    ]) expect(invalid("17", ready, start).state).toBe("unknown");
  });
  it("prices repeated confirmed bars from the prior start to a direct press", () => {
    const bar = (ms: number, line: number) => {
      const row = cast("2061", ms, line);
      row.logLine.event = LogEvent.SPELL_CAST_START;
      return row;
    };
    const first = bar(start + 100, 10);
    const done = cast("2061", start + 1250, 11);
    const instant = cast("2050", start + 1400, 12);
    const next = bar(press, 13);
    const end = cast("2061", press + 1250, 14);
    const read = (rows: ISpellEvent[], starts = [first, next]) =>
      make({ spec: "257", rows, starts });
    const q = read([done, instant, end]);
    expect(q.nextHasteCheckMs(end.timestamp)).toBeNull();
    expect(q.nextHasteCheckMs(end.timestamp + 1)).toBe(ready);
    expect(q.confirmedHasteChecks(press, press + 1601)).toEqual([ready]);
    expect(q("17", ready - 1, start).state).toBe("unknown");
    expect(q("17", ready, start)).toMatchObject({
      code: "gcd-observed-spell-cadence",
      refs: expect.arrayContaining(["L10", "L11", "L12", "L13", "L14"]),
    });
    expect(q("17", ready, start + 101).state).toBe("unknown");
    for (const invalid of [
      read([instant, end]),
      read([done, instant]),
      read([done, instant, end], [next]),
      read([cast("2061", start + 101, 11), instant, end]),
      read([cast("2061", start + 1400, 11), instant, end]),
      read([cast("2061", start + 1399, 11), instant, end]),
      read([done, instant, cast("2061", press + 1, 14)]),
      read([done, instant, cast("2061", press + 1500, 14)]),
      read([done, cast("17", start + 700, 11), instant, end]),
      read([done, cast("2050", start + 1400, 15), end]),
    ]) expect(invalid("17", ready, start).state).toBe("unknown");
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

describe("strict-prefix GCD sample scheduling", () => {
  const bar = {
    ...cast("473662", press, 10718),
    logLine: {
      ...cast("473662", press, 10718).logLine,
      event: LogEvent.SPELL_CAST_START,
    },
  };
  function interrupted(offset: number, spell = "473662") {
    const row = cast("2139", press + offset, 10844);
    return {
      ...row,
      extraSpellId: spell,
      srcUnitId: "enemy",
      destUnitId: actor,
      logLine: { ...row.logLine, event: LogEvent.SPELL_INTERRUPT },
    };
  }
  const read = (incoming: ISpellEvent[] = [], rows: ISpellEvent[] = []) =>
    make({
      spec: "1480",
      rating: 250,
      starts: [bar],
      rows,
      incoming,
      sample: press + 1100,
    });
  it("finds a hasted recovery between a kick on a grid point and the next scan", () => {
    // 12.1.7. Start +133878, kick +135128, nominal +135479.
    const q = read([interrupted(1250)]);
    const t = press + 1521;
    expect(q.nextHasteCheckMs(press + 1250)).toBeNull();
    expect(q.nextCheckMs(press + 1250)).toBe(press + 1601);
    expect(q.confirmedHasteChecks(press + 622, press + 1601)).toEqual([t]);
    expect(q.confirmedHasteChecks(press + 622, t)).toEqual([]);
    expect(q("196718", t - 1, start).state).toBe("unknown");
    expect(q("196718", t, start)).toMatchObject({
      state: "supported",
      refs: expect.arrayContaining([
        "L10718",
        "L10844",
        "DB2:SpellEffect/1195346",
      ]),
    });
  });
  it("never schedules before a late confirmation or without one", () => {
    const to = press + 2000;
    const q = read([interrupted(1550)]);
    expect(q.confirmedHasteChecks(press, press + 1551)).toEqual([]);
    expect(q.confirmedHasteChecks(press, to)).toEqual([press + 1551]);
    expect(q("196718", press + 1550, start).state).toBe("unknown");
    expect(q("196718", press + 1551, start).state).toBe("supported");
    for (const other of [
      read(),
      read([interrupted(1250, "2061")]),
      read([interrupted(1600)]),
    ])
      expect(other.confirmedHasteChecks(press, to)).toEqual([]);
    expect(
      read([], [cast("473662", press + 1250, 10844)]).confirmedHasteChecks(
        press,
        to,
      ),
    ).toEqual([press + 1521]);
  });
  it("rechecks instead of granting the slot when another press intervenes", () => {
    const q = read([interrupted(1250)], [cast("17", press + 1510, 10900)]);
    expect(q.confirmedHasteChecks(press, press + 1601)).toEqual([press + 1521]);
    expect(q("196718", press + 1521, start).state).toBe("unknown");
  });
  it("already samples a 42ms Riptide gap from a normal 500ms grid", () => {
    // 12.1.7. Earlier 1414ms pair, rating 229, 61295 +153925,
    // later 77130 +155494. Compress the idle time between pairs.
    const q = make({
      spec: "264",
      rating: 229,
      rows: [
        cast("61295", start + 100, 14919),
        cast("5394", start + 1514, 15162),
        cast("61295", press, 19294),
        cast("77130", press + 1569, 19545),
      ],
      sample: press + 400,
    });
    const grid = [75, 575, 1075, 1575].map((x) => press + x);
    const option = {
      actorId: actor,
      targetId: "ally",
      kind: "defensive" as const,
      spellId: "98008",
      label: "Spirit Link Totem",
    };
    const base = actionSamples(
      grid,
      press + 1800,
      option,
      [option],
      () => [],
      q.nextCheckMs,
      undefined,
      undefined,
      q.nextHasteCheckMs,
    );
    expect(base).toContain(press + 1601);
    expect(
      base.filter((ms) => q("98008", ms, start).state === "supported"),
    ).toEqual([press + 1527]);
    expect(q.confirmedHasteChecks(press, press + 1800)).toEqual([]);
  });
});

describe("paid damage spell cadence", () => {
  const ready = press + 1401;
  it("requires consecutive paid Madness presses before using a repeat interval", () => {
    const paid = (at: number, line: number) => ({
      ...cast("335467", at, line), destUnitId: "Player-enemy",
      powerCosts: [{ type: CombatUnitPowerType.Insanity, cost: 5000 }],
    });
    const first = paid(start + 100, 10);
    const last = paid(start + 1400, 12);
    const trigger = paid(press, 13);
    const check = (rows: typeof first[]) => make({ spec: "258", rows })("17", ready, start);
    expect(check([first, last, trigger])).toMatchObject({
      code: "gcd-observed-spell-cadence", refs: expect.arrayContaining(["L10", "L12", "L13"]),
    });
    expect(check([first, { ...last, powerCosts: [] }, trigger]).state).toBe("unknown");
    const apparition = { ...paid(start + 121, 11), spellId: "341263", powerCosts: [] };
    expect(check([first, apparition, last, trigger]).state).toBe("unknown");
    // Raw line 11 lies inside the pair even if its timestamp sorts past line 12.
    const late = { ...paid(start + 1430, 11), spellId: "341263", powerCosts: [] };
    expect(check([first, last, late, trigger]).state).toBe("unknown");
  });

  for (const [spec, id, type, cost, effect, power] of [
    ["258", "335467", CombatUnitPowerType.Insanity, 5000, "832086", "215233"],
    ["102", "78674", CombatUnitPowerType.LunarPower, 400, "68268", "10676"],
    ["105", "197626", CombatUnitPowerType.Mana, 1500, "290376", "10706"],
  ] as const) {
    const paid = (at: number, line: number) => ({
      ...cast(id, at, line), destUnitId: "Player-enemy", powerCosts: [{ type, cost }],
    });
    const earlier = paid(start + 100, 10);
    const second = cast("8921", start + 1400, 11);
    const trigger = paid(press, 12);
    const rows = [earlier, second, trigger];
    it("rechecks " + id + " with its own paid timing and preserves native probes", () => {
      const q = make({ spec, rows });
      const missing = make({ spec, rows, failed: null });
      const option = { actorId: actor, targetId: "ally", kind: "heal" as const, spellId: "774", label: "" };
      const samples = actionSamples([press + 1], press + 1800, option, [option], () => [],
        missing.nextCheckMs, undefined, undefined, missing.nextHasteCheckMs, missing.confirmedHasteChecks,
        missing.nextActiveCheckMs);
      expect(samples).toEqual([press + 1, press + 1601]);
      expect(q.nextActiveCheckMs(press)).toBeNull();
      expect(q.nextActiveCheckMs(press + 1)).toBe(ready);
      expect(q.nextHasteCheckMs(press + 1)).toBeNull();
      expect(q.nextCheckMs(press + 1)).toBe(press + 1601);
      expect(q("774", ready - 1, start).state).toBe("unknown");
      expect(q("774", ready, start)).toMatchObject({
        state: "supported", code: "gcd-observed-spell-cadence",
        refs: expect.arrayContaining(["L10", "L11", "L12",
          "DB2:SpellEffect/" + effect, "DB2:SpellPower/" + power]),
      });
      expect(q("774", ready, start + 101).state).toBe("unknown");
      const failed = [{ unitGuid: actor, spellId: 774, reason: "Not yet recovered",
        spellName: "Rejuvenation", tSeconds: (ready - 1 - start) / 1000 }];
      expect(make({ spec, rows, failed })("774", ready, start).state).toBe("unknown");
    });
    it("rejects a raw intervening press sorted outside the " + id + " pair", () => {
      const next = cast("8921", start + 1400, 13);
      const last = paid(press, 14);
      for (const ms of [start + 62, start + 1431]) {
        const other = cast("8921", ms, 11);
        const q = make({ spec, rows: [earlier, other, next, last] });
        expect(q("774", ready, start).state).toBe("unknown");
        expect(q.nextActiveCheckMs(press + 1)).toBeNull();
      }
      // The visible timestamps are identical, but the extra press is
      // genuinely before the pair in the raw stream.
      const prior = cast("8921", start + 62, 9);
      expect(make({ spec, rows: [prior, earlier, next, last] })("774", ready, start).state).toBe("supported");
    });
    it("does not count a free, unconfirmed or incompatible press for " + id, () => {
      const free = { powerCosts: [{ type, cost: 0 }] };
      for (const options of [
        { rows: [trigger] },
        { rows, failed: null },
        { rows: [earlier, cast("586", start + 700, 11), cast("8921", start + 1400, 12), paid(press, 13)] },
        { rows: [earlier, second, { ...trigger, powerCosts: [{ type, cost }, { type: CombatUnitPowerType.Mana, cost: 0 }] }] },
        { rows, spec: spec === "102" ? "105" : "102" },
        { rows: [{ ...earlier, ...free }, second, trigger] },
        { rows: [earlier, cast("774", start + 1400, 11), trigger] },
        { rows: [earlier, { ...paid(start + 1400, 11), ...free }, trigger] },
        { rows: [earlier, second, { ...trigger, ...free }] },
        { rows: [earlier, second, { ...trigger, destUnitId: actor }] },
        { rows: [earlier, second, { ...trigger, destUnitId: "Creature-1" }] },
        { rows: [earlier, second, { ...trigger, powerCosts: [{ type: CombatUnitPowerType.Rage, cost }] }] },
        { rows: [earlier, second, { ...trigger, powerCosts: [] }] },
        { rows: [earlier, second, { ...trigger, spellId: "589" }] },
      ]) {
        const q = make({ spec, ...options });
        expect(q("774", ready, start).state).toBe("unknown");
        expect(q.nextActiveCheckMs(press + 1)).toBeNull();
      }
    });
  }
});

describe("paid Holy Shock timing", () => {
  // Earlier gap 1280 ms, opening rating 518, independent GCD 1343 ms.
  const ready = press + 1444;
  const shock = (at: number, line: number, cost = 5000) => ({
    ...cast("20473", at, line), destUnitId: "Player-other",
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost }],
  });
  const earlier = shock(start + 100, 10);
  const refund = cast("415388", start + 112, 11);
  const second = cast("156322", start + 1380, 13);
  const trigger = shock(press, 14);
  const rows = [earlier, refund, second, trigger];
  const read = (events: ISpellEvent[], spec = "65") => make({ rows: events, spec, rating: 518 });
  it("permits one adjacent passive refund without assuming a heal or damage", () => {
    for (const events of [rows, [earlier, cast("415388", start + 200, 11), second, trigger]]) {
      const q = read(events);
      expect(q.nextActiveCheckMs(press + 1)).toBe(ready);
      expect(q.nextHasteCheckMs(press + 1)).toBeNull();
      expect(q.nextCheckMs(press + 1)).toBe(press + 1601);
      expect(q("156322", ready - 1, start).state).toBe("unknown");
      expect(q("156322", ready, start)).toMatchObject({
        code: "gcd-observed-spell-cadence", state: "supported",
        refs: expect.arrayContaining(["DB2:SpellEffect/11465", "DB2:SpellPower/836",
          "non-press:415388", "L10", "L11", "L13", "L14"]),
      });
    }
    const direct = read([earlier, second, trigger])("156322", ready, start);
    expect(direct.state).toBe("supported");
    expect(direct.refs).not.toContain("non-press:415388");
  });
  it("does not bridge ambiguous rows or use a free, copied or self-targeted trigger", () => {
    for (const q of [
      read(rows, "252"),
      read([earlier, refund, second, shock(press, 14, 0)]),
      read([earlier, refund, second, { ...trigger, destUnitId: actor }]),
      read([shock(start + 100, 10, 0), refund, second, trigger]),
      read([earlier, { ...refund, logLine: { ...refund.logLine, timestamp: start + 300 } }, second, trigger]),
      read([earlier, cast("415388", start + 99, 11), second, trigger]),
      read([earlier, refund, cast("586", start + 1390, 12), second, trigger]),
      read([earlier, cast("415388", start + 201, 11), second, trigger]),
      read([earlier, cast("415388", start + 112, 10), second, trigger]),
      read([earlier, cast("415388", start + 112, 13), second, trigger]),
      read([earlier, refund, cast("415388", start + 120, 12), second, trigger]),
      read([earlier, cast("586", start + 112, 11), second, trigger]),
      make({ spec: "65", rows, rating: 518, failed: null }),
      make({ spec: "65", rows, rating: 518, failed: [{
        unitGuid: actor, spellId: 156322, reason: "Not yet recovered", spellName: "Eternal Flame",
        tSeconds: (ready - 1 - start) / 1000,
      }] }),
    ]) expect(q("156322", ready, start).state).toBe("unknown");
  });
});

describe("Warrior class passive on a paid global instant", () => {
  const strike = {
    ...cast("12294", press, 3423),
    powerCosts: [{ type: CombatUnitPowerType.Rage, cost: 300 }],
  };
  const spec = "71";
  const ready = press + 1351;
  const fail = {
    unitGuid: actor, spellId: 281000, spellName: "Execute",
    reason: "You can't do that yet", tSeconds: 3.2,
  };

  it("applies the Warrior mask only to the trigger and retains the native probe", () => {
    const q = make({ spec, rows: [strike] });
    expect(q.nextActiveCheckMs(press)).toBeNull();
    expect(q.nextActiveCheckMs(press + 1)).toBe(ready);
    expect(q.nextHasteCheckMs(press + 1)).toBeNull();
    expect(q.nextCheckMs(press + 1)).toBe(press + 1601);
    expect(q("97462", ready - 1, start).state).toBe("unknown");
    expect(q("97462", ready, start)).toMatchObject({
      state: "supported", code: "gcd-hasted-recorded-history",
      refs: expect.arrayContaining(["DB2:SkillLineAbility/31155", "DB2:SpellEffect/188987", "L3423"]),
    });
    expect(q("97462", ready, press + 1).state).toBe("unknown");
    const future = make({ spec, rows: [strike], failed: [{ ...fail, tSeconds: 4.4 }] });
    expect(future("97462", ready, start)).toEqual(q("97462", ready, start));
    expect(future("97462", press + 1401, start).state).toBe("unknown");
  });

  it("requires a single confirmed timer, matching class, paid rage and a clean attempt history", () => {
    const rows = [strike];
    for (const q of [
      make({ spec: "252", rows }),
      make({ spec, rows, failed: null }),
      make({ spec, rows, failed: [fail] }),
      make({ spec, rows: [cast("12294")] }),
      make({ spec, rows: [{ ...strike, powerCosts: [{ type: CombatUnitPowerType.Rage, cost: 0 }] }] }),
      make({ spec, rows: [{ ...strike, powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 300 }] }] }),
      make({ spec, rows: [{ ...strike, powerCosts: [...strike.powerCosts, ...strike.powerCosts] }] }),
      make({ spec, rows: [{ ...strike, timestamp: press + 1 }] }),
      make({ spec, rows: [{ ...strike, spellId: "774" }] }),
      make({ spec, rows: [cast("774", press - 50), strike] }),
    ]) expect(q("97462", ready, start).state).toBe("unknown");
  });
});

describe("class-specific power spends", () => {
  it.each([
    ["252", "49998", CombatUnitPowerType.RunicPower, 450, "188986", "51052"],
    ["263", "17364", CombatUnitPowerType.Mana, 1000, "190241", "8004"],
  ] as const)("checks the signed class mask and resource type for %s", (spec, id, type, cost, effect, next) => {
    const row = { ...cast(id), powerCosts: [{ type, cost }] };
    const q = make({ spec, rows: [row] });
    expect(q.nextActiveCheckMs(press + 1)).toBe(press + 1351);
    expect(q(next, press + 1350, start).state).toBe("unknown");
    expect(q(next, press + 1351, start)).toMatchObject({
      state: "supported", refs: expect.arrayContaining(["DB2:SpellEffect/" + effect]),
    });
    for (const read of [
      make({ spec, rows: [row], failed: null }),
      make({ spec, rows: [{ ...row, powerCosts: [{ type, cost: 0 }] }] }),
      make({ spec, rows: [{ ...row, powerCosts: [{ type: CombatUnitPowerType.Runes, cost: 1 }] }] }),
      make({ spec: "264", rows: [row] }),
      make({ spec, rows: [row], failed: [{
        unitGuid: actor, spellId: 55090, spellName: "Scourge Strike", reason: "Not enough runes", tSeconds: 3.1,
      }] }),
    ]) {
      expect(read.nextActiveCheckMs(press + 200)).toBeNull();
      expect(read(next, press + 1351, start).state).toBe("unknown");
    }
  });
});

describe("Merithra's Blessing paid global cadence", () => {
  const ready = press + 1444;
  const blessing = (at: number, line: number, cost = 3850) => ({
    ...cast("1256581", at, line), destUnitId: "Player-other",
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost }],
  });
  const earlier = blessing(start + 100, 10);
  const second = cast("360823", start + 1380, 11);
  const trigger = blessing(press, 12);
  const rows = [earlier, second, trigger];
  const read = (events: ISpellEvent[], spec = "1468") => make({ rows: events, spec, rating: 518 });
  it("uses only a previous paid pair and does not infer a recipient", () => {
    const q = read(rows);
    expect(q.nextActiveCheckMs(press + 1)).toBe(ready);
    expect(q.nextHasteCheckMs(press + 1)).toBeNull();
    expect(q.nextCheckMs(press + 1)).toBe(press + 1601);
    expect(q("366155", ready - 1, start).state).toBe("unknown");
    expect(q("366155", ready, start)).toMatchObject({
      code: "gcd-observed-spell-cadence", state: "supported",
      refs: expect.arrayContaining(["DB2:SpellEffect/1264152", "DB2:SpellPower/313278",
        "DB2:StartRecoveryCategory/360823/133", "L10", "L11", "L12"]),
    });
  });
  it("rejects a free copy, self, missing payment or attempts and intervening non-presses", () => {
    for (const q of [
      read(rows, "1467"), read([trigger]), read([earlier, second, blessing(press, 12, 0)]),
      read([blessing(start + 100, 10, 0), second, trigger]),
      read([earlier, second, { ...trigger, destUnitId: actor }]),
      read([earlier, second, { ...trigger, powerCosts: [] }]),
      read([earlier, second, { ...trigger, powerCosts: [...trigger.powerCosts, ...trigger.powerCosts] }]),
      read([earlier, cast("1265991", start + 199, 11), cast("360823", start + 1380, 12), blessing(press, 13)]),
      make({ spec: "1468", rows, rating: 518, failed: null }),
      make({ spec: "1468", rows, rating: 518, failed: [{
        unitGuid: actor, spellId: 366155, reason: "Not yet recovered", spellName: "Reversion",
        tSeconds: (ready - 1 - start) / 1000,
      }] }),
    ]) expect(q("366155", ready, start).state).toBe("unknown");
  });
});

describe("Psychic Scream caster timing", () => {
  const scream = (at: number, line: number) => ({
    ...cast("8122", at, line), destUnitId: "0000000000000000",
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 3000 }],
  });
  const first = scream(start + 100, 10);
  const next = cast("17", start + 1400, 11);
  const trigger = scream(press, 12);
  const ready = press + 1401;
  const rows = [first, next, trigger];

  it.each(["256", "257", "258"])("times %s only after an earlier paid interval", (spec) => {
    const q = make({ spec, rows });
    expect(q.nextHasteCheckMs(press + 1)).toBeNull();
    expect(q.nextCheckMs(press + 1)).toBe(press + 1601);
    expect(q.nextActiveCheckMs(press + 1)).toBe(ready);
    expect(q("17", ready - 1, start).state).toBe("unknown");
    expect(q("17", ready, start)).toMatchObject({
      state: "supported", code: "gcd-observed-spell-cadence",
      refs: expect.arrayContaining(["L10", "L11", "L12", "DB2:SpellEffect/3304", "DB2:SpellPower/328"]),
    });
    expect(q("17", ready, start + 101).state).toBe("unknown");
  });

  it("does not substitute a target, a free cast or missing attempts", () => {
    for (const destUnitId of [actor, "Player-enemy", "Creature-1", ""]) {
      for (const i of [0, 2]) {
        const changed = rows.map((row, j) => j === i ? { ...row, destUnitId } : row);
        expect(make({ spec: "258", rows: changed })("17", ready, start).state).toBe("unknown");
      }
    }
    for (const options of [
      { rows, spec: "65" },
      { rows, failed: null },
      { rows: [trigger] },
      { rows: [{ ...first, powerCosts: [] }, next, trigger] },
      { rows: [first, next, { ...trigger, powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 0 }] }] },
      { rows: [first, next, { ...trigger, powerCosts: [{ type: CombatUnitPowerType.Insanity, cost: 3000 }] }] },
      { rows, failed: [{ unitGuid: actor, spellId: 17, spellName: "Power Word: Shield",
        reason: "Not yet recovered", tSeconds: (ready - 1 - start) / 1000 }] },
    ]) expect(make({ spec: "256", ...options })("17", ready, start).state).toBe("unknown");
  });
});

describe("paid Cyclone start cadence", () => {
  const bar = (at: number, line: number) => {
    const row = cast("33786", at, line);
    row.logLine.event = LogEvent.SPELL_CAST_START;
    return row;
  };
  const paid = (at: number, line: number) => ({
    ...cast("33786", at, line), destUnitId: "Player-enemy",
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 3000 }],
  });
  const starts = [bar(start + 100, 10), bar(press, 14)];
  const earlier = paid(start + 1000, 11);
  const follow = cast("93402", start + 1400, 13);
  const last = paid(press + 900, 15);
  const rows = [earlier, follow, last];
  const ready = press + 1401;
  it.each(["102", "105"])("uses completed bars for %s, never the completion as a new start", (spec) => {
    const q = make({ spec, starts, rows });
    expect(q.nextActiveCheckMs(last.timestamp)).toBeNull();
    expect(q.nextActiveCheckMs(last.timestamp + 1)).toBe(ready);
    expect(q.nextHasteCheckMs(last.timestamp + 1)).toBeNull();
    expect(q.nextCheckMs(last.timestamp + 1)).toBe(press + 1601);
    expect(q("5487", ready - 1, start).state).toBe("unknown");
    expect(q("5487", ready, start)).toMatchObject({
      code: "gcd-observed-spell-cadence",
      refs: expect.arrayContaining(["L10", "L11", "L13", "L14", "L15",
        "DB2:SpellEffect/23666", "DB2:SpellPower/1450"]),
    });
    expect(q("5487", ready, start + 101).state).toBe("unknown");
  });

  it("does not extend a Cyclone estimate across a subsequent action", () => {
    const after = make({ spec: "102", starts, rows: [...rows, cast("1233346", ready - 110, 16)] });
    expect(after("1233346", ready, start).state).not.toBe("supported");
    const off = make({ spec: "102", starts, rows: [...rows, cast("586", ready - 110, 16)] });
    expect(off("5487", ready, start).state).toBe("unknown");
    expect(off.nextActiveCheckMs(ready - 1)).toBeNull();
  });

  it("rejects missing payments or ownership, non-player targets and a raw intervening press", () => {
    const free = { powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 0 }] };
    for (const variant of [
      { spec: "103" }, { failed: null }, { starts: starts.slice(1) },
      { rows: [earlier, follow] },
      { rows: [{ ...earlier, ...free }, follow, last] },
      { rows: [earlier, follow, { ...last, ...free }] },
      { rows: [earlier, follow, { ...last, destUnitId: "Creature-1" }] },
      { rows: [{ ...earlier, destUnitId: actor }, follow, last] },
      { rows: [earlier, follow, cast("586", start + 1430, 12), last] },
      { rows: [...rows, cast("1233346", ready - 110, 16)] },
      { starts: [...starts, bar(ready - 110, 16)] },
      { failed: [{ unitGuid: actor, spellId: 5487, spellName: "Bear Form",
        reason: "Not yet recovered", tSeconds: (ready - 1 - start) / 1000 }] },
    ]) expect(make({ spec: "102", starts, rows, ...variant })("5487", ready, start).state).toBe("unknown");
  });
});

describe("Solar Grace on a confirmed instant", () => {
  const pick = { id1: 109750, id2: 136008, count: 1 };
  const talents = [pick];
  // ceil(1500 / (1.20 * 1.02)) + 100 ms inclusive lag.
  const ready = press + 1327;
  it("retains both older boundaries and rechecks the whole prefix", () => {
    const q = make({ talents });
    expect(q("774", ready - 1, start).state).toBe("unknown");
    expect(q("774", ready, start)).toMatchObject({
      code: "gcd-hasted-recorded-history", state: "supported",
      refs: expect.arrayContaining(["DB2:SpellEffect/1119163", "DB2:SpellEffect/1266226",
        "DB2:SpellEffect/1300726", "passive-talent:431404", "L1", "L2"]),
    });
    expect(q.passiveChecksMs(press)).toEqual([]);
    expect(q.passiveChecksMs(press + 1)).toEqual([ready]);
    expect(q.passiveChecksMs(ready)).toEqual([]);
    expect(q.nextHasteCheckMs(press + 1)).toBe(press + 1351);
    expect(q("774", press + 1351, start)).toEqual(make()("774", press + 1351, start));
    expect(q("774", ready, null).state).toBe("unknown");
    expect(make({ talents, sample: ready })("774", ready, start).state).toBe("unknown");
    const newer = cast("774", ready - 1, 3);
    expect(make({ talents, rows: [cast("20271"), newer] })("774", ready, start).state)
      .toBe("unknown");
    const later = cast("774", ready, 3);
    expect(make({ talents, rows: [cast("20271"), later] })("774", ready, start))
      .toEqual(q("774", ready, start));
    const option = { actorId: actor, targetId: "ally", kind: "heal" as const, spellId: "774", label: "" };
    const times = actionSamples([press + 1], press + 1800, option, [option], () => [],
      q.nextCheckMs, undefined, undefined, q.nextHasteCheckMs, undefined, undefined, q.passiveChecksMs);
    expect(times).toEqual([press + 1, ready, press + 1351, press + 1601]);
  });
  it("rejects absent streams, ambiguous triggers, missing lines and other timers", () => {
    const missing = cast("20271");
    for (const options of [
      { failed: null }, { rows: [{ ...missing, logLine: { ...missing.logLine, lineIndex: undefined } }] },
      { rows: [], starts: [{ ...missing, logLine: { ...missing.logLine, event: LogEvent.SPELL_CAST_START } }] },
      { rows: [cast("1715")] }, { rows: [cast("195072")] },
    ]) {
      const q = make({ talents, ...options });
      expect(q.passiveChecksMs(press + 1)).toEqual([]);
      expect(q("774", ready, start).refs).not.toContain("passive-talent:431404");
    }
  });
  it("keeps a mixed prefix unresolved and leaves unrelated passive talents alone", () => {
    const next = cast("19750", press + 1100, 3);
    const q = make({ talents, starts: [{
      ...next, logLine: { ...next.logLine, event: LogEvent.SPELL_CAST_START },
    }] });
    expect(q.passiveChecksMs(press + 1101)).toEqual([]);
    expect(q("774", ready, start).state).toBe("unknown");

    const monk = { spec: "269", rows: [cast("100784")] };
    const veteran = make({ ...monk, talents: [{ id1: 101249, id2: 125070, count: 1 }] });
    expect(veteran.passiveChecksMs(press + 1)).toEqual([]);
    expect(veteran("774", ready, start)).toEqual(make(monk)("774", ready, start));
    expect(make({ talents })("774", ready, start).refs).toContain("passive-talent:431404");
    expect(make({ talents })("774", press + 1351, start).refs).not.toContain("passive-talent:431404");
  });
  it("requires the matching purchased passive, spec mask, and known rate", () => {
    for (const params of [
      { talents: [] }, { talents: [pick, pick] }, { talents: [{ ...pick, id2: 0 }] },
      { talents: [{ ...pick, count: 0 }] }, { talents: [{ ...pick, count: 2 }] },
      { talents: [pick, { ...pick, id1: 9999999 }] },
      { talents, spec: "66" }, { talents, spec: "257" }, { talents, rating: 0 },
      { talents, rows: [cast("774")] },
    ]) {
      const q = make(params);
      expect(q.passiveChecksMs(press + 1)).toEqual([]);
      expect(q("20271", ready, start).state).toBe("unknown");
    }
  });
  it("does not accelerate past earlier not-ready evidence on the same actor", () => {
    const replay = (at: number, unitGuid = actor) => make({ talents, failed: [
      { unitGuid, spellId: 19750, spellName: "Flash of Light",
        reason: "Not yet recovered", tSeconds: (at - start) / 1000 },
    ] });
    const denied = replay(ready - 1);
    expect(denied("774", ready, start).state).toBe("unknown");
    expect(denied.passiveChecksMs(ready)).toEqual([]);
    expect(denied("774", press + 1351, start)).toEqual(make()("774", press + 1351, start));
    expect(replay(press)("774", ready, start).state).toBe("unknown");
    expect(replay(press - 1)("774", ready, start).state).toBe("supported");
    expect(replay(ready)("774", ready, start).state).toBe("supported");
    expect(replay(ready - 1, "other")("774", ready, start).state).toBe("supported");
  });
});

describe("rapid paid bars on the global clock", () => {
  const bar = (at: number, line: number) => {
    const row = cast("2061", at, line);
    row.logLine.event = LogEvent.SPELL_CAST_START;
    return row;
  };
  const paid = (at: number, line: number) => ({
    ...cast("2061", at, line), destUnitId: "Player-two",
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 4500 }],
  });
  const first = bar(start + 100, 10);
  const done = paid(first.timestamp, 11);
  const next = cast("2050", start + 1400, 12);
  const again = bar(press, 13);
  const end = paid(press + 100, 14);
  const args = { spec: "257", rows: [done, next, end], starts: [first, again] };
  const ready = press + 100 + 1300 + 101;
  it("keeps the slower historical pace, latest completion and inclusive lag", () => {
    const q = make(args);
    expect(q.confirmedHasteChecks(press, ready + 1)).toEqual([ready]);
    expect(q.confirmedHasteChecks(press, ready)).toEqual([]);
    expect(q.passiveChecksMs(end.timestamp)).toEqual([]);
    expect(q.passiveChecksMs(end.timestamp + 1)).toContain(ready);
    expect(q.nextCheckMs(end.timestamp + 1)).toBe(press + 1601);
    expect(q("17", ready - 1, start).state).toBe("unknown");
    expect(q("17", ready, start)).toMatchObject({
      state: "supported", code: "gcd-observed-spell-cadence",
      refs: expect.arrayContaining(["L10", "L11", "L12", "L13", "L14"]),
    });
    expect(q("17", ready, start + 101).state).toBe("unknown");
    const same = make({ ...args, rows: [done, next, paid(press, 14)] });
    expect(same("17", ready - 100, start).state).toBe("supported");
  });
  it("requires both debits, ordered starts, an isolated pair and no intervening failure", () => {
    const failed = (tSeconds: number) => [{ unitGuid: actor, spellId: 17,
      spellName: "Shield", reason: "Not yet recovered", tSeconds }];
    for (const options of [
      { starts: [again] }, { starts: [first] }, { failed: null },
      { failed: failed(0.5) }, { failed: failed(3.5) },
      { rows: [done, end] }, { rows: [done, next] },
      { rows: [paid(first.timestamp + 101, 11), next, end] },
      { rows: [done, cast("2050", start + 1451, 12), end] },
      { rows: [done, next, { ...end, powerCosts: [{ type: CombatUnitPowerType.Rage, cost: 1 }] }] },
      { rows: [done, next, { ...end, powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 0 }] }] },
      { rows: [{ ...done, powerCosts: [] }, next, end] },
      { rows: [done, next, { ...end, powerCosts: [] }] },
      { rows: [done, next, { ...end, destUnitId: "Creature-1" }] },
      { rows: [done, next, paid(press, 12)] },
      { rows: [done, next, end, paid(press + 125, 15)] },
      { rows: [done, next, end, cast("336126", press + 125, 15)] },
      { rows: [done, next, end], starts: [first, again, bar(press + 125, 15)] },
    ]) expect(make({ ...args, ...options })("17", ready, start).state).toBe("unknown");
    expect(make({ ...args, failed: failed(4.7) })("17", ready, start).state).toBe("supported");
  });
  it("rejects raw starts and successes sorted past the corroborating instant", () => {
    const instant = cast("2050", start + 1400, 13);
    const second = bar(press, 14);
    const last = paid(press + 100, 15);
    const pair = { spec: "257", rows: [done, instant, last], starts: [first, second] };
    expect(make(pair)("17", ready, start).state).toBe("supported");
    for (const at of [start + 800, start + 2000]) {
      const extra = cast("336126", at, 12);
      const withSuccess = make({ ...pair, rows: [...pair.rows, extra] });
      const withStart = make({ ...pair, starts: [...pair.starts, bar(at, 12)] });
      expect(withSuccess("17", ready, start).state).toBe("unknown");
      expect(withStart("17", ready, start).state).toBe("unknown");
    }
    const early = cast("336126", press - 50, 16);
    expect(make({ ...pair, rows: [...pair.rows, early] })("17", ready, start).state).toBe("unknown");
  });
  it("reads a concurrent intervening action only through the supplied line", () => {
    const extra = cast("336126", ready, 16);
    const q = make({ ...args, rows: [...args.rows, extra] });
    expect(q("17", ready, start, 15).state).toBe("supported");
    expect(q("17", ready, start, 16).state).toBe("unknown");
    expect(q("17", ready, start).state).toBe("supported");
  });
});

describe("paid Rejuvenation with or without a Germination companion", () => {
  const hot = (id: string, t: number, line: number, cost: number) => ({
    ...cast(id, t, line), destUnitId: "Player-ally",
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost }],
  });
  const first = hot("155777", start + 99, 10, 0);
  const paid = hot("774", start + 100, 11, 4725);
  const follow = cast("18562", start + 1400, 13);
  const second = hot("155777", press - 1, 19, 0);
  const last = hot("774", press, 20, 4725);
  const rows = [first, paid, follow, second, last];
  const ready = press + 1401;
  const read = (casts: ISpellEvent[]) => make({ spec: "105", rows: casts });

  it("waits from the paid row for the slower interval plus inclusive lag and rechecks the whole prefix", () => {
    for (const same of [rows, [paid, follow, last]]) {
      const q = read(same);
      expect(q("33763", ready - 1, start).state).toBe("unknown");
      expect(q("33763", ready, start)).toMatchObject({
        state: "supported", code: "gcd-observed-spell-cadence",
        refs: expect.arrayContaining(["L11", "L13", "L20", "paid-renewal"]),
      });
      expect(q("33763", ready, start + 101).state).toBe("unknown");
      expect(q.confirmedHasteChecks(press, ready + 1)).toContain(ready);
      expect(q.confirmedHasteChecks(press, ready)).toEqual([]);
      expect(q.passiveChecksMs(press + 100)).not.toContain(ready);
      expect(q.passiveChecksMs(press + 101)).toContain(ready);
    }
    expect(read(rows)("33763", ready, start).refs).toEqual(expect.arrayContaining(["L10", "L19"]));
    const batch = read([first, paid, follow, hot("155777", press, 19, 0), last]);
    expect(batch("33763", ready, start).state).toBe("supported");
    const later = read([...rows, cast("336126", ready, 22)]);
    expect(later("33763", ready, start, 21).state).toBe("supported");
    expect(later("33763", ready, start, 22).state).toBe("unknown");
  });

  it("rejects a stray Germination even when both paid witnesses otherwise stand alone", () => {
    const q = read([paid, follow, { ...second, destUnitId: "Player-other" }, last]);
    expect(q("33763", ready, start).state).toBe("unknown");
    expect(q.confirmedHasteChecks(press, ready + 1)).not.toContain(ready);
  });

  it("retains the slower opening estimate and rejects intervals beyond inclusive lag", () => {
    const after = (gap: number) => read([paid, cast("18562", paid.timestamp + gap, 13), last]);
    for (const gap of [1150, 1160]) {
      const q = after(gap);
      expect(q("33763", press + 1350, start).state).toBe("unknown");
      expect(q("33763", press + 1351, start).refs).toContain("paid-renewal");
    }
    for (const gap of [1149, 1351, 1500]) {
      expect(after(gap)("33763", press + 1599, start).refs).not.toContain("paid-renewal");
    }
  });

  it("keeps missing, mixed, reversed, extra and wrong-target rows unresolved", () => {
    for (const invalid of [
      [first, paid, follow, last], [paid, follow, second, last],
      [first, paid, second, last],
      [first, paid, follow, second, { ...last, powerCosts: [] }],
      [first, paid, follow, second, hot("774", press, 20, 0)],
      [first, paid, follow, hot("155777", press, 19, 1), last],
      [first, paid, follow, { ...second, powerCosts: [] }, last],
      [first, paid, follow, { ...second, destUnitId: actor }, last],
      [first, paid, follow, hot("155777", press, 21, 0), last],
      [first, paid, follow, second, hot("155777", press, 18, 0), last],
      [first, paid, cast("336126", start + 1800, 12), follow, second, last],
      [...rows, cast("336126", press + 99, 21)],
    ]) expect(read(invalid)("33763", ready, start).state).toBe("unknown");
    expect(read([first, paid, follow, second])("33763", ready, start).refs).not.toContain("paid-renewal");
    for (const tSeconds of [0.7, 3.4]) {
      const failed = [{ unitGuid: actor, spellId: 774, spellName: "Rejuvenation",
        reason: "Not yet recovered", tSeconds }];
      expect(make({ spec: "105", rows, failed })("33763", ready, start).state).toBe("unknown");
    }
    expect(make({ spec: "105", rows, failed: null })("33763", ready, start).state).toBe("unknown");
  });

  it("confirms a paid standalone follow-up later but retains the original press gap", () => {
    const swift = hot("18562", start + 100, 10, 3500);
    const next = hot("774", start + 1400, 11, 4725);
    const now = hot("18562", press, 20, 3500);
    const q = read([swift, next, now]);
    expect(q("33763", ready - 1, start).state).toBe("unknown");
    expect(q("33763", ready, start)).toMatchObject({
      state: "supported", code: "gcd-observed-spell-cadence",
      refs: expect.arrayContaining(["L10", "L11", "L20", "paid-renewal-follow-up"]),
    });
    expect(q.passiveChecksMs(press + 101)).toContain(ready);
    expect(q("33763", ready, swift.timestamp + 1).state).toBe("unknown");
    const later = hot("774", ready + 1, 30, 4725);
    expect(read([swift, next, now, later])("33763", ready, start)).toEqual(q("33763", ready, start));
    const long = hot("774", start + 1451, 11, 4725);
    expect(read([swift, long, now])("33763", ready + 51, start).state).toBe("unknown");
  });

  it("respects the raw cutoff when a later row is stamped inside the historical pair", () => {
    const swift = hot("18562", start + 100, 10, 3500);
    const next = hot("774", start + 1400, 11, 4725);
    const now = hot("18562", press, 20, 3500);
    const rows = [swift, next, now];
    const shift = { ...cast("378989", swift.timestamp, 25), destUnitId: actor };
    shift.logLine.event = LogEvent.SPELL_AURA_APPLIED;
    const expected = read(rows)("33763", ready, start, 24);
    expect(expected.state).toBe("supported");
    for (const args of [{ rows: [...rows, cast("336126", start + 110, 25)] },
      { rows, auras: [shift] }]) {
      const q = make({ spec: "105", failed: [], ...args });
      expect(q("33763", ready, start, 25).state).toBe("unknown");
      expect(q("33763", ready, start, 24)).toEqual(expected);
      expect(q("33763", ready, start, 25).state).toBe("unknown");
    }
  });

  it("keeps ambiguous Rejuvenation follow-ups, competing starts and rejected attempts out", () => {
    const swift = hot("18562", start + 100, 10, 3500);
    const next = hot("774", start + 1400, 12, 4725);
    const now = hot("18562", press, 20, 3500);
    const base = [swift, next, now];
    const germ = hot("155777", next.timestamp - 1, 11, 0);
    const denied = (events: ISpellEvent[]) => expect(read(events)("33763", ready, start).state).toBe("unknown");
    for (const rows of [
      [swift, germ, next, now],
      [swift, { ...germ, destUnitId: "Pet-2" }, next, now],
      [swift, next, hot("155777", next.timestamp + 100, 13, 0), now],
      [swift, next, cast("336126", next.timestamp + 1, 13), now],
      [swift, cast("336126", start + 99, 11), next, now],
      [swift, { ...next, powerCosts: [] }, now],
      [swift, { ...next, destUnitId: "Pet-1" }, now],
      [{ ...swift, powerCosts: [] }, next, now],
      [swift, next, { ...now, powerCosts: [] }],
      [swift, next, now, cast("336126", press + 1, 21)],
    ]) denied(rows);
    const bar = cast("2061", start + 300, 11);
    bar.logLine.event = LogEvent.SPELL_CAST_START;
    const shift = { ...cast("378989", press, 21), destUnitId: actor };
    shift.logLine.event = LogEvent.SPELL_AURA_APPLIED;
    for (const args of [{ failed: null }, { starts: [bar] }, { auras: [shift] },
      ...[0.75, 1.5, 3.2].map(tSeconds => ({ failed: [{ unitGuid: actor,
        spellId: 774, spellName: "Rejuvenation", reason: "Not yet recovered", tSeconds }] })),
    ]) expect(make({ rows: base, spec: "105", ...args })("33763", ready, start).state).toBe("unknown");
  });
});

describe("Unhinged and Rallying Cry", () => {
  const talents = [{ id1: 109815, id2: 136074, count: 1 }];
  const blade = cast("446035", press - 2200, 5);
  const state = (event: LogEvent, at: number, line: number) => ({
    ...cast("446035", at, line), destUnitId: actor,
    logLine: { parameters: [], event, timestamp: at, lineIndex: line },
  });
  const aura = state(LogEvent.SPELL_AURA_APPLIED, blade.timestamp, 4);
  const strike = { ...cast("12294", press, 20),
    powerCosts: [{ type: CombatUnitPowerType.Rage, cost: 0 }] };
  const setup = { spec: "71", talents, rows: [blade, strike], auras: [aura] };
  const check = press + 500;

  it("keeps the automatic strike out of Rallying Cry only after the self evidence", () => {
    const q = make(setup);
    expect(q("97462", press, start, 19).refs).not.toContain("L20");
    expect(q("97462", check, start)).toMatchObject({
      state: "supported",
      refs: expect.arrayContaining(["DB2:Spell/386628", "L4", "L5", "L20"]),
    });
    expect(q("774", check, start).state).toBe("unknown");
    expect(q("97462", check, null).state).toBe("unknown");
    const after = state(LogEvent.SPELL_AURA_REMOVED, press, 21);
    expect(make({ ...setup, auras: [aura, after] })("97462", check, start).state).toBe("supported");
  });

  it("does not clear a competing action hidden by a resync batch", () => {
    const other = cast("202168", press + 100, 35);
    const burst = Array.from({ length: 6 }, (_, i) => ({
      ...state(LogEvent.SPELL_AURA_APPLIED, other.timestamp, 40 + i), spellId: String(800000 + i),
    }));
    const hidden = make({ ...setup, sample: check, auras: [aura, ...burst] });
    expect(hidden("97462", check + 1, start).state).toBe("unknown");
    const q = make({ ...setup, sample: check, rows: [blade, strike, other], auras: [aura, ...burst] });
    expect(q("97462", check + 1, start).state).toBe("unknown");
    expect(q("97462", other.timestamp, start, 46).state).toBe("unknown");
  });

  it("retains uncertainty after a refusal or without an attempt stream", () => {
    const failed = [{ unitGuid: actor, spellId: 97462, spellName: "Rallying Cry",
      reason: "Not yet recovered", tSeconds: 3.498 }];
    expect(make({ ...setup, failed })("97462", check, start).state).toBe("unknown");
    expect(make({ ...setup, failed: null })("97462", check, start).state).toBe("unknown");
  });

  it("does not extend an unclosed aura beyond the six-second base duration", () => {
    const at = blade.timestamp + 6000;
    const late = { ...strike, ...cast("12294", at, 20) };
    const q = make({ ...setup, sample: at, rows: [blade, late] });
    expect(q("97462", at + 1, start).state).toBe("unknown");
  });

  it("keeps uncertain and paid strikes and other recent actions on the clock", () => {
    const paid = { ...strike, powerCosts: [{ type: CombatUnitPowerType.Rage, cost: 30 }] };
    for (const override of [
      { spec: "72" }, { talents: [] }, { rows: [strike] }, { auras: [] },
      { auras: [{ ...aura, srcUnitId: "other" }] },
      { auras: [aura, state(LogEvent.SPELL_AURA_REMOVED, press, 19)] },
      { rows: [blade, paid] }, { rows: [blade, cast("12294", press, 20)] },
      { rows: [blade, strike, cast("774", press + 1, 21)] },
      { rows: [blade, strike, { ...paid, ...cast("12294", press + 1, 21) }] },
      { rows: [cast("446035", blade.timestamp, 21), strike] },
      { rows: [cast("446035", blade.timestamp + 101, 5), strike] },
      { rows: [blade, { ...strike, powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 0 }] }] },
    ]) expect(make({ ...setup, ...override })("97462", check, start).state).toBe("unknown");
  });
});

describe("Sudden Death pays for an Arms Execute", () => {
  const victim = "Player-two";
  const ready = press + 1351;
  const row = { ...cast("281000", press, 10), destUnitId: victim,
    powerCosts: [{ type: CombatUnitPowerType.Rage, cost: 0 }] };
  const event = (id: string, at: number, lineIndex: number, kind: LogEvent) => ({
    ...cast(id, at, lineIndex), destUnitId: actor, auraType: "BUFF" as const,
    logLine: { timestamp: at, lineIndex, event: kind, parameters: [] },
  });
  const open = event("52437", press - 1000, 4, LogEvent.SPELL_AURA_APPLIED);
  const spent = event("52437", press + 150, 12, LogEvent.SPELL_AURA_REMOVED);
  const hit = { ...event("260798", press + 100, 11, LogEvent.SPELL_DAMAGE), destUnitId: victim };
  const good = { spec: "71", rows: [row], auras: [open, spent], damage: [hit] };

  it("vetoes reversed raw rows inside either proc receipt chain", () => {
    const two = { ...event("52437", press - 500, 7, LogEvent.SPELL_AURA_APPLIED_DOSE), amount: 2 };
    const one = { ...event("52437", press + 10, 14, LogEvent.SPELL_AURA_REMOVED_DOSE), amount: 1 };
    const refresh = event("52437", press + 10, 15, LogEvent.SPELL_AURA_REFRESH);
    for (const chain of [[open, spent], [open, two, one, refresh]]) {
      for (const at of [press - 2000, ready + 50]) {
        const auras = [...chain, event("52437", at, 5, LogEvent.SPELL_AURA_REMOVED)];
        expect(make({ ...good, auras })("97462", ready, start).state).toBe("unknown");
        const rows = [row, cast("163201", at, 8)];
        expect(make({ ...good, rows, auras: chain })("97462", ready, start).state).toBe("unknown");
      }
    }
  });

  it("binds exactly one charge of a witnessed two-stack proc to the same Execute", () => {
    const two = { ...event("52437", press - 500, 7, LogEvent.SPELL_AURA_APPLIED_DOSE), amount: 2 };
    const one = { ...event("52437", press + 10, 14, LogEvent.SPELL_AURA_REMOVED_DOSE), amount: 1 };
    const refresh = event("52437", press + 10, 15, LogEvent.SPELL_AURA_REFRESH);
    const damage = [{ ...event("260798", press + 1, 11, LogEvent.SPELL_DAMAGE), destUnitId: victim }];
    const q = make({ ...good, damage, auras: [open, two, one, refresh] });
    expect(q("97462", ready - 1, start).state).toBe("unknown");
    expect(q("97462", ready, start, 14).state).toBe("unknown");
    expect(q("97462", ready, start, 15)).toMatchObject({
      state: "supported", refs: expect.arrayContaining(["L4", "L7", "L10", "L11", "L14", "L15"]),
    });
    expect(q.nextActiveCheckMs(press + 300)).toBeNull();
    expect(q.nextActiveCheckMs(press + 301)).toBe(ready);
    const rival = make({ ...good, damage, rows: [cast("163201", press - 250, 8), row],
      auras: [open, two, one, refresh] });
    expect(rival("97462", ready, start).state).toBe("unknown");
    const restated = Array.from({ length: 5 }, (_, i) =>
      event(String(9000 + i), open.timestamp + 1, 20 + i, LogEvent.SPELL_AURA_APPLIED));
    for (const auras of [
      [{ ...open, logLine: { ...open.logLine, lineIndex: 8 } }, two, one, refresh],
      [open, ...restated, two, one, refresh],
      [{ ...open, srcUnitId: victim }, two, one, refresh],
      [event("52437", open.timestamp, 4, LogEvent.SPELL_AURA_REFRESH), two, one, refresh],
      [open, { ...open, logLine: { ...open.logLine, lineIndex: 5 } }, two, one, refresh],
      [two, one, refresh], [open, two, one], [open, two, refresh],
      [open, { ...two, amount: 1 }, one, refresh],
      [open, two, { ...one, amount: 2 }, refresh],
      [open, two, one, { ...refresh, srcUnitId: victim }],
      [open, two, one, event("52437", press + 11, 15, LogEvent.SPELL_AURA_REFRESH)],
      [open, two, one, event("52437", press + 10, 13, LogEvent.SPELL_AURA_REFRESH)],
      [event("52437", press - 12500, 4, LogEvent.SPELL_AURA_APPLIED), two, one, refresh],
      [open, two, one, refresh, spent],
    ]) expect(make({ ...good, damage, auras })("97462", ready, start).state).toBe("unknown");
  });

  it("times the witnessed two-stack gain and withdrawal separately from the initial application", () => {
    const since = start - 20000;
    const dose = (at: number, line: number, kind: LogEvent, amount: number) =>
      ({ ...event("52437", at, line, kind), amount });
    const price = (age: number, delay: number, rival?: number, rivalLine = 5) => make({ ...good, since,
      rows: rival == null ? [row] : [cast("163201", press - rival, rivalLine), row],
      damage: [{ ...event("260798", press + 1, 11, LogEvent.SPELL_DAMAGE), destUnitId: victim }],
      auras: [
        event("52437", press - 21223, 4, LogEvent.SPELL_AURA_APPLIED),
        dose(press - age, 7, LogEvent.SPELL_AURA_APPLIED_DOSE, 2),
        dose(press + delay, 12, LogEvent.SPELL_AURA_REMOVED_DOSE, 1),
        event("52437", press + delay, 13, LogEvent.SPELL_AURA_REFRESH),
        event("52437", press + 606, 14, LogEvent.SPELL_AURA_REMOVED),
      ],
    })("97462", ready, since).state;
    expect(price(11404, 14)).toBe("supported");
    expect(price(11849, 150)).toBe("supported");
    expect(price(11850, 150)).toBe("unknown");
    expect(price(11404, 14, 21223)).toBe("unknown");
    expect(price(11404, 14, 16000)).toBe("unknown");
    expect(price(11404, 14, 21224)).toBe("unknown");
    expect(price(11404, 14, 21224, 3)).toBe("supported");
    expect(price(11404, 14, -1500, 8)).toBe("unknown");
    expect(price(11404, 14, -1500, 16)).toBe("supported");
    expect(price(9224, 14)).toBe("supported");
    expect(price(9223, 14)).toBe("unknown");
  });

  it("waits for both receipts and the full rival window before scheduling the class clock", () => {
    const q = make(good);
    expect(q.nextActiveCheckMs(press + 300)).toBeNull();
    expect(q.nextActiveCheckMs(press + 301)).toBe(ready);
    expect(q.nextCheckMs(press + 301)).toBe(press + 1601);
    expect(q("97462", ready - 1, start).state).toBe("unknown");
    expect(q("97462", ready, start, 11).state).toBe("unknown");
    expect(q("97462", ready, start, 12)).toMatchObject({
      state: "supported", refs: expect.arrayContaining(["proc:52437", "L4", "L10", "L11", "L12"]),
    });
  });

  it("withholds the new clock for missing, ambiguous or unrelated receipts", () => {
    for (const q of [
      make({ ...good, damage: [] }),
      make({ ...good, damage: [hit, hit] }),
      make({ ...good, damage: [{ ...hit, destUnitId: actor }] }),
      make({ ...good, damage: [{ ...hit, srcUnitId: victim }] }),
      make({ ...good, auras: [spent] }),
      make({ ...good, auras: [open] }),
      make({ ...good, auras: [open, open, spent] }),
      make({ ...good, auras: [{ ...open, srcUnitId: victim }, spent] }),
      make({ ...good, auras: [open, event("52437", press + 151, 12, LogEvent.SPELL_AURA_REMOVED)] }),
      make({ ...good, rows: [row, cast("163201", press + 300, 13)] }),
      make({ ...good, failed: null }),
      make({ ...good, failed: [{ unitGuid: actor, spellId: 7384, spellName: "Overpower",
        reason: "Not yet recovered", tSeconds: 3.25 }] }),
      make({ ...good, spec: "72" }),
      make({ ...good, damage: [{ ...hit, spellId: "281000" }] }),
      make({ ...good, damage: [{ ...hit, logLine: { ...hit.logLine, event: LogEvent.SPELL_MISSED } }] }),
      make({ ...good, damage: [{ ...event("260798", press + 101, 11, LogEvent.SPELL_DAMAGE), destUnitId: victim }] }),
      make({ ...good, damage: [{ ...event("260798", press, 9, LogEvent.SPELL_DAMAGE), destUnitId: victim }] }),
      make({ ...good, auras: [open, event("52437", press, 9, LogEvent.SPELL_AURA_REMOVED)] }),
      make({ ...good, auras: [event("52437", open.timestamp, 4, LogEvent.SPELL_AURA_REFRESH), spent] }),
      ...[LogEvent.SPELL_AURA_APPLIED_DOSE, LogEvent.SPELL_AURA_REMOVED_DOSE].map((op) =>
        make({ ...good, auras: [open, event("52437", press + 20, 11, op), spent] })),
      ...[actor, "Creature-one"].map((destUnitId) =>
        make({ ...good, rows: [{ ...row, destUnitId }], damage: [{ ...hit, destUnitId }] })),
      ...[open, spent].map((at) => make({ ...good, auras: [open, spent, ...Array.from({ length: 6 }, (_, i) =>
        event(String(500 + i), at.timestamp + 5, 20 + i, LogEvent.SPELL_AURA_APPLIED))] })),
    ]) {
      expect(q("97462", ready, start).state).toBe("unknown");
      expect(q.nextActiveCheckMs(press + 301)).toBeNull();
    }
  });

  it("rejects a rival even after its own global has expired", () => {
    for (const ms of [open.timestamp, press - 500]) {
      const earlier = { ...cast("163201", ms, 6), powerCosts: [{ type: CombatUnitPowerType.Rage, cost: 300 }] };
      const q = make({ ...good, rows: [earlier, row] });
      expect(q("97462", ready, start).state).toBe("unknown");
      expect(q.nextActiveCheckMs(ready - 1)).toBeNull();
    }
  });

  it("respects the buff duration and keeps the normal price for a paid Execute", () => {
    const withAge = (age: number) => make({ ...good, since: start - 10000,
      auras: [event("52437", press - age, 4, LogEvent.SPELL_AURA_APPLIED), spent] });
    expect(withAge(11849)("97462", ready, start - 10000).state).toBe("supported");
    expect(withAge(11850)("97462", ready, start - 10000).state).toBe("unknown");
    const paid = { ...row, powerCosts: [{ type: CombatUnitPowerType.Rage, cost: 300 }] };
    const read = make({ ...good, rows: [paid] })("97462", ready, start);
    expect(read.state).toBe("supported");
    expect(read.refs).not.toContain("proc:52437");
  });

  it("does not borrow a future hit and withholds the interval on a reversed stream or a same-tick failure", () => {
    const later = { ...hit, logLine: { ...hit.logLine, lineIndex: 25 } };
    const q = make({ ...good, damage: [hit, later] });
    expect(q("97462", ready, start, 12).state).toBe("unknown");
    expect(q("97462", ready, start, 25).state).toBe("unknown");
    const reversal = event("999", press + 200, 25, LogEvent.SPELL_AURA_APPLIED);
    const reversed = make({ ...good, auras: [open, spent, reversal] });
    expect(reversed("97462", ready, start, 12).state).toBe("unknown");
    const fail = make({ ...good, failed: [{ unitGuid: actor, spellId: 7384, spellName: "Overpower",
      reason: "Not yet recovered", tSeconds: (ready - start) / 1000 }] });
    expect(fail("97462", ready, start, 12).state).toBe("unknown");
    expect(fail("97462", ready, start).state).toBe("supported");
  });

  it("rejects same-instant competing Executes and unpositioned prefix aura rows", () => {
    const rival = make({ ...good, rows: [row, cast("163201", press, 11)] });
    expect(rival("97462", ready, start).state).toBe("unknown");
    const near = event("999", press + 20, 8, LogEvent.SPELL_AURA_APPLIED);
    const unplaced = { ...near, logLine: { ...near.logLine, lineIndex: undefined } };
    const q = make({ ...good, auras: [open, unplaced, spent] });
    expect(q("97462", ready, start, 12).state).toBe("unknown");
    expect(q("97462", ready, start).state).toBe("supported");
  });

  it("finds the class interval from the regular half-second grid", () => {
    const q = make(good);
    const option = { actorId: actor, targetId: actor, kind: "defensive" as const, spellId: "97462", label: "" };
    const times = actionSamples([press, press + 500, press + 1000, press + 1500], press + 1800, option, [option],
      () => [], q.nextCheckMs, undefined, undefined, q.nextHasteCheckMs, undefined, q.nextActiveCheckMs, q.passiveChecksMs);
    expect(times).toContain(ready);
    expect(q("97462", ready, start).state).toBe("supported");
  });
});
