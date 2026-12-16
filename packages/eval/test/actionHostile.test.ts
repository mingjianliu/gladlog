import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildHostileAnchor } from "../scripts/roundState/actionHostile";

const time = "11/30/2026 20:10:00.000-8";
const start = parseRawTimestamp(time)!;
const actor = "Player-1",
  enemy = "Player-2";
const batch = start + 2000,
  ms = batch + 1,
  karma = "122470";
const raw = [
  time + "  ARENA_MATCH_START,1505,42,3v3,0",
  time + "  COMBATANT_INFO," + actor + ",0",
  time + "  COMBATANT_INFO," + enemy + ",1",
];
function point(id: string, x: number, t = batch, hp = 500, y = 6655) {
  const row = makeAdvancedAction(t, -2060 + x, y, 500, hp);
  return {
    ...row,
    advancedActorId: id,
    logLine: { ...row.logLine, lineIndex: id === actor ? 11 : 12 },
  };
}
const press = (id = "100780", t = batch) =>
  makeSpellCastEvent(id, t, enemy, "Enemy", actor);
const hit = (id = "100780", t = batch) => ({
  ...makeDamageEvent(t, 12, enemy),
  srcUnitId: actor,
  spellId: id,
});
type Overrides = NonNullable<Parameters<typeof makeUnit>[1]>;
function read(a: Overrides = {}, b: Overrides = {}, rawLines = raw, failures: CastFailedEvent[] | null = []) {
  const monk = makeUnit(actor, {
    spec: CombatUnitSpec.Monk_Windwalker,
    info: { teamId: "0" },
    advancedActions: [point(actor, 0)],
    spellCastEvents: [press()],
    ...a,
  });
  const foe = makeUnit(enemy, {
    info: { teamId: "1" },
    advancedActions: [point(enemy, 5)],
    damageIn: [hit()],
    ...b,
  });
  const combat = {
    rawLines,
    startTime: start,
    endTime: start + 20000,
    startInfo: { zoneId: "1505" },
    units: { [actor]: monk, [enemy]: foe },
  } as unknown as AtomicArenaCombat;
  return buildHostileAnchor(combat, monk, failures);
}
it("offers just the next millisecond of the witnessed target batch for Karma", () => {
  const probe = read();
  expect(probe.times(karma, start, ms)).toEqual([]);
  expect(probe.times(karma, ms, ms + 1)).toEqual([ms]);
  expect(probe.times("115203", start, ms + 1)).toEqual([]);
  expect(probe.at(karma, batch)).toBeUndefined();
  expect(probe.at(karma, ms + 1)).toBeUndefined();
  expect(probe.at("115203", ms)).toBeUndefined();
  expect(probe.at(karma, ms)).toMatchObject({
    key: "target",
    code: "hostile-selection",
    state: "supported",
    refs: expect.arrayContaining([
      "roster-relative-line:2",
      "opponent-relative-line:3:" + enemy,
      "L11",
      "L12",
    ]),
  });
  for (const [button, effect] of [
    ["100784", "100784"],
    ["107428", "185099"],
  ])
    expect(
      read(
        { spellCastEvents: [press(button)] },
        { damageIn: [hit(effect)] },
      ).at(karma, ms)?.state,
    ).toBe("supported");
});
it("requires a single selected enemy, a matching direct hit and a continuous roster", () => {
  for (const spellCastEvents of [
    [],
    [press(karma)],
    [press("113656")],
    [press(), press()],
    [press("107428")],
    [press("100780", ms + 1)],
  ])
    expect(read({ spellCastEvents }).at(karma, ms)).toBeUndefined();
  for (const damageIn of [
    [],
    [hit("100780", ms + 1)],
    [{ ...hit(), srcUnitId: "other" }],
    [{ ...hit(), overkill: 1 }],
  ])
    expect(read({}, { damageIn }).at(karma, ms)).toBeUndefined();
  expect(
    read({}, { info: { teamId: "0" } }, [
      raw[0],
      raw[1],
      time + "  COMBATANT_INFO," + enemy + ",0",
    ]).at(karma, ms),
  ).toBeUndefined();
  expect(read({}, {}, raw.slice(0, 2)).at(karma, ms)).toBeUndefined();
  expect(
    read(
      {
        spellCastEvents: [press("100780", start + 7000)],
        advancedActions: [point(actor, 0, start + 7000)],
      },
      {
        advancedActions: [point(enemy, 5, start + 7000)],
        damageIn: [hit("100780", start + 7000)],
      },
    ).at(karma, start + 7001),
  ).toBeUndefined();
});
it("rejects stale, conflicting, distant, blocked, dead and immune targets", () => {
  for (const advancedActions of [
    [],
    [point(enemy, 3, batch - 1)],
    [point(enemy, 3), point(enemy, 4)],
    [point(enemy, 21)],
    [point(enemy, 4, batch, 0)],
  ])
    expect(read({}, { advancedActions }).at(karma, ms)).toBeUndefined();
  expect(
    read(
      { advancedActions: [point(actor, 0, batch, 500, 6623.5)] },
      { advancedActions: [point(enemy, 19, batch, 500, 6623.5)] },
    ).at(karma, ms),
  ).toBeUndefined();
  const bubble = (t: number) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "642", t, enemy, enemy);
  expect(
    read({}, { auraEvents: [bubble(batch)] }).at(karma, ms),
  ).toBeUndefined();
  expect(read({}, { auraEvents: [bubble(ms + 1)] }).at(karma, ms)?.state).toBe(
    "supported",
  );
});

it("withholds an anchor for death or Vanish in the same batch", () => {
  expect(
    read(
      {},
      { deathRecords: [{ timestamp: batch, event: LogEvent.UNIT_DIED }] },
    ).at(karma, ms),
  ).toBeUndefined();
  expect(
    read(
      {},
      {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "11327",
            batch,
            enemy,
            enemy,
          ),
        ],
      },
    ).at(karma, ms),
  ).toBeUndefined();
  const refs = read().at(karma, ms)!.refs;
  expect(new Set(refs).size).toBe(refs.length);
});

function delayed(lag = 14) {
  const at = batch + lag;
  const cast = press("107428");
  const damage = {
    ...hit("185099", at),
    logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at, lineIndex: 15, parameters: [] },
  };
  const origin = point(actor, 0);
  const latest = point(actor, 1, at);
  const victim = point(enemy, 5, at);
  cast.logLine.lineIndex = 11;
  latest.logLine.lineIndex = 14;
  victim.logLine.lineIndex = 15;
  const test = (a: Overrides = {}, b: Overrides = {}, failures: CastFailedEvent[] | null = []) =>
    read(
      { spellCastEvents: [cast], advancedActions: [origin, latest], ...a },
      { damageIn: [damage], advancedActions: [victim], ...b },
      raw,
      failures,
    );
  return { at, cast, damage, origin, latest, victim, test };
}

it("only samples after both the selected strike and a matching delayed hit", () => {
  for (const lag of [1, 14, 100]) {
    const { at, test } = delayed(lag);
    const probe = test();
    expect(probe.at(karma, ms)).toBeUndefined();
    expect(probe.at(karma, at)).toBeUndefined();
    expect(probe.at(karma, at + 2)).toBeUndefined();
    // The existing press + 1 sample stays on the calendar even when
    // that sample has no impact evidence yet.
    expect(probe.times(karma, at, at + 1)).toEqual(lag === 1 ? [ms] : []);
    expect(probe.times(karma, at + 1, at + 2)).toEqual([at + 1]);
    expect(probe.at(karma, at + 1)).toMatchObject({
      key: "target", code: "hostile-selection", state: "supported",
      refs: expect.arrayContaining(["L11", "L14", "L15", "hostile:" + enemy]),
    });
  }
  const { at, test } = delayed(101);
  expect(test().at(karma, at + 1)).toBeUndefined();
});

it("rejects stale or unrelated points and competing press or hit evidence", () => {
  const { at, cast, damage, origin, latest, victim, test } = delayed();
  const wrong = (p: typeof victim) => ({ ...p, logLine: { ...p.logLine, lineIndex: 16 } });
  for (const probe of [
    test({ advancedActions: [origin] }),
    test({ advancedActions: [latest] }),
    test({ advancedActions: [wrong(origin), latest] }),
    test({}, { advancedActions: [wrong(victim)] }),
    test({}, { advancedActions: [point(enemy, 5)] }),
    test({}, { damageIn: [{ ...damage, srcUnitId: "other" }] }),
    test({}, { damageIn: [{ ...damage, destUnitId: actor }] }),
    test({}, { damageIn: [{ ...damage, spellId: "107428" }] }),
    test({}, { damageIn: [damage, damage] }),
    test({}, { damageIn: [{ ...damage, amount: 0 }] }),
    test({}, { damageIn: [{ ...damage, overkill: 1 }] }),
    test({}, { damageIn: [{ ...damage, logLine: { ...damage.logLine, lineIndex: 10 } }] }),
    test({ spellCastEvents: [cast, press("100780", at - 1)] }),
    test({ spellCastEvents: [press(karma, batch - 50), cast] }),
    test({ damageIn: [{ ...damage, destUnitId: actor }] }),
    test({ deathRecords: [{ timestamp: ms, event: LogEvent.UNIT_DIED }] }),
    test({}, { auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "642", ms, enemy, enemy),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "642", at - 2, enemy, enemy),
    ] }),
  ]) {
    expect(probe.at(karma, at + 1)).toBeUndefined();
    expect(probe.times(karma, at + 1, at + 2)).toEqual([]);
  }
  expect(test({ spellCastEvents: [cast, press("100780", at + 2)] })
    .at(karma, at + 1)?.state).toBe("supported");
});

it("withholds delayed geometry when the monk starts a cast or tries another action", () => {
  const { at, cast, test } = delayed();
  const fail = (t: number, unitGuid = actor): CastFailedEvent => ({
    unitGuid, tSeconds: (t - start) / 1000, spellId: 122470,
    spellName: "Touch of Karma", reason: "No target",
  });
  const started = press("116670", ms);
  started.logLine.event = LogEvent.SPELL_CAST_START;
  for (const probe of [
    test({ spellCastEvents: [cast, press(karma, ms)] }),
    test({ castStartEvents: [started] }),
    test({}, {}, [fail(batch)]),
    test({}, {}, [fail(at)]),
    test({}, {}, [{ ...fail(at - 2), spellId: 107428, reason: "Not yet recovered" }]),
  ]) {
    expect(probe.at(karma, at + 1)).toBeUndefined();
    expect(probe.times(karma, at + 1, at + 2)).toEqual([]);
  }
  for (const failure of [fail(ms, enemy), fail(batch - 1), fail(at + 1)])
    expect(test({}, {}, [failure]).at(karma, at + 1)?.state).toBe("supported");
});

it("schedules from the impact prefix even if a same-ms sample prevents support", () => {
  const { at, test, origin, latest } = delayed();
  const next = at + 1;
  const sample = test({ advancedActions: [origin, latest, point(actor, 2, next)] });
  const immune = test({}, {
    auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "642", next, enemy, enemy)],
  });
  for (const q of [sample, immune]) {
    expect(q.times(karma, next, next + 1)).toEqual([next]);
    expect(q.at(karma, next)).toBeUndefined();
  }
  expect(test().at(karma, next)?.reason).toContain("Current selection and Karma application unverified");
});

it("keeps immediate checks but declines delayed support without a raw attempt stream", () => {
  const { at, test } = delayed();
  expect(read({}, {}, raw, null).at(karma, ms)?.state).toBe("supported");
  const q = test({}, {}, null);
  expect(q.times(karma, at, at + 2)).toEqual([]);
  expect(q.at(karma, at + 1)).toBeUndefined();
});

it("does not use an older delayed hit as fallback for another immediate press", () => {
  const { at, cast, test } = delayed();
  const concurrent = test({ spellCastEvents: [cast, press("100780", at)] });
  expect(concurrent.times(karma, at, at + 2)).toEqual([at + 1]);
  expect(concurrent.at(karma, at + 1)).toBeUndefined();
  const unconscious = test({
    unconsciousRecords: [{ timestamp: ms, event: LogEvent.UNIT_DIED, parameters: [] }],
  });
  expect(unconscious.at(karma, at + 1)).toBeUndefined();
  const other = makeSpellCastEvent("116670", ms, actor, "Actor", enemy);
  other.logLine.event = LogEvent.SPELL_CAST_START;
  expect(test({ castStartEvents: [other] }).at(karma, at + 1)?.state).toBe("supported");
});
