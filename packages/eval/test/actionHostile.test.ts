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
function read(a: Overrides = {}, b: Overrides = {}, rawLines = raw) {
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
  return buildHostileAnchor(combat, monk);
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
