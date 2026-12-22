import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitPowerType,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";

const start = 1796097478343;
const press = start + 30000;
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
  }) as unknown as ISpellEvent;

it("uses Dark Enlightenment only after a priced priest instant with matching opening evidence", () => {
  const at = press + Math.ceil(1500 / (1 + 1118 / 4400) / 1.03) + 101;
  const stamp = "11/30/2026 19:57:58.343-8";
  const read = ({
    spell = "17", spec = "256", cost = 6500, node = 109020, entry = 134859,
    rank = 1, aura = 373456, owner = actor, roster = true, rating = 1118,
    previous = [] as ISpellEvent[], starts = [] as ISpellEvent[],
    power = CombatUnitPowerType.Mana, destUnitId = "other",
    failed = [] as CastFailedEvent[] | null, auraEvents = [] as ISpellEvent[],
  } = {}) => {
    const stats = Array<number>(22).fill(0);
    stats[13] = stats[14] = stats[15] = 1118;
    const unit = {
      id: actor, spec, logClockOffsetMs: 0,
      info: { teamId: "0", statValues: stats, talents: [{ id1: node, id2: entry, count: rank }] },
      spellCastEvents: [...previous, { ...cast(spell, press, 6), destUnitId, powerCosts: [{ type: power, cost }] }],
      castStartEvents: starts, auraEvents, actionIn: [], healOut: [],
      advancedActions: [{ advancedActorId: actor, logLine: { timestamp: press, lineIndex: 7 } }],
    } as unknown as ICombatUnit;
    const raw = [...stats];
    raw[15] = rating;
    const combat = {
      startTime: start, units: { [actor]: unit },
      rawLines: [
        stamp + "  ARENA_MATCH_START,572,42,3v3,0",
        ...(roster ? [stamp + "  COMBATANT_INFO," + actor + ",0," + raw.join(",") +
          "," + spec + ",[(" + [node, entry, rank].join(",") + ")],(),[],[" + owner + "," + aura + ",1],0,0"] : []),
      ],
    } as unknown as AtomicArenaCombat;
    return buildActionGcd(unit, start, start + 60000, failed, combat);
  };
  for (const [spec, spell, cost] of [
    ["256", "17", 6500], ["256", "1253593", 6500], ["256", "589", 4500],
    ["256", "8122", 3000], ["256", "32379", 1250], ["257", "8122", 3000],
    ["257", "32379", 1250], ["258", "8122", 3000],
  ] as const) {
    const priced = read({ spec, spell, cost });
    expect(priced("2061", at - 1, start).state, spec + "/" + spell).toBe("unknown");
    expect(priced("2061", at, start).state, spec + "/" + spell).toBe("supported");
    expect(read({ spec, spell, cost: cost + 1 })("2061", at, start).state).toBe("unknown");
  }
  const chastise = { spell: "88625", spec: "257", cost: 1500 };
  const first = { ...cast("88625", press - 7000, 3),
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost: 1500 }] };
  const next = cast("33076", first.timestamp + 1201, 4);
  const current = read({ ...chastise, previous: [first, next] });
  const edge = press + 1201 + 101;
  expect(current("2061", edge - 1, start).state).toBe("unknown");
  expect(current("2061", edge, start).refs).toEqual(expect.arrayContaining([
    "DB2:SpellClassOptions/12196", "L3", "L4", "L6",
  ]));
  expect(current("2061", edge, start).state).toBe("supported");
  expect(current.passiveChecksMs(press + 1)).toContain(edge);
  for (const previous of [
    [], [first], [first, cast("88625", next.timestamp, 4)],
    [{ ...first, powerCosts: [] }, next], [first, cast("33076", next.timestamp, 9)],
    [first, cast("33076", first.timestamp + 1400, 4)],
  ]) expect(read({ ...chastise, previous })("2061", edge, start).state).toBe("unknown");
  for (const change of [{ spec: "256" }, { cost: 0 }, { failed: null }, { rank: 0 }])
    expect(read({ ...chastise, previous: [first, next], ...change })("2061", edge, start).state).toBe("unknown");
  const pair = [first, next];
  const later = cast("33076", next.timestamp, 5);
  const paidAt = (type: CombatUnitPowerType, cost: number) =>
    ({ ...first, powerCosts: [{ type, cost }] });
  for (const previous of [
    [{ ...first, powerCosts: [...first.powerCosts, ...first.powerCosts] }, next],
    [paidAt(CombatUnitPowerType.Mana, 1499), next],
    [paidAt(CombatUnitPowerType.Mana, 1501), next],
    [paidAt(CombatUnitPowerType.Rage, 1500), next],
    [first, cast("586", first.timestamp + 300, 4), later],
    [cast("586", first.timestamp - 300, 4), first, later],
  ]) expect(read({ ...chastise, previous })("2061", edge, start).state).toBe("unknown");
  const before = cast("2061", first.timestamp - 300, 4);
  const bars = (timestamp: number, lineIndex: number) => ({
    ...before, timestamp, logLine: { ...before.logLine, event: LogEvent.SPELL_CAST_START, timestamp, lineIndex },
  });
  for (const bar of [bars(before.timestamp, 4), bars(press + 300, 4)]) {
    const withBar = read({ ...chastise, previous: [first, later], starts: [bar] });
    expect(withBar("2061", edge, start).state).toBe("unknown");
  }
  const outside = read({ ...chastise, previous: [first, later], starts: [bars(press + 3000, 8)] });
  expect(outside("2061", edge, start).state).toBe("supported");
  for (const previous of [
    [first, later, cast("586", press + 3000, 4)],
    [{ ...first, timestamp: first.timestamp + 1 }, next],
    [first, { ...next, timestamp: next.timestamp + 1 }],
    [first, cast("2061", next.timestamp, 4)],
  ]) expect(read({ ...chastise, previous })("2061", edge, start).state).toBe("unknown");
  const formula = at - press - 101;
  expect(formula).toBe(1162);
  for (const gap of [1061, 1062, 1262, 1263]) {
    const previous = [first, cast("33076", first.timestamp + gap, 4)];
    const clock = read({ ...chastise, previous });
    const when = press + Math.max(gap, formula) + 101;
    expect(clock("2061", when - 1, start).state).toBe("unknown");
    expect(clock("2061", when, start).state).toBe(Math.abs(gap - formula) <= 100 ? "supported" : "unknown");
  }
  expect(read(chastise).passiveChecksMs(press + 1)).not.toContain(at);
  const withFailure = (ms: number) => read({ ...chastise, previous: pair, failed: [{
    tSeconds: (ms - start) / 1000, unitGuid: actor, spellId: 33076, reason: "Not yet recovered",
  }] as CastFailedEvent[] });
  expect(withFailure(edge - 1)("2061", edge, start).state).toBe("unknown");
  expect(withFailure(edge)("2061", edge, start, 7).state).toBe("unknown");
  expect(withFailure(edge + 1)("2061", edge, start).state).toBe("supported");
  for (const [spell, power, cost, classRow] of [
    ["589", CombatUnitPowerType.Mana, 750, "60"],
    ["335467", CombatUnitPowerType.Insanity, 5000, "56175"],
  ] as const) {
    const shadow = { spec: "258", spell, power, cost, destUnitId: "Player-two" };
    const priced = read(shadow);
    expect(priced("2061", at - 1, start).state).toBe("unknown");
    expect(priced("2061", at, start)).toMatchObject({
      state: "supported", refs: expect.arrayContaining(["DB2:SpellClassOptions/" + classRow, "L6"]),
    });
    expect(priced.passiveChecksMs(press + 1)).toContain(at);
    for (const change of [
      { cost: 0 }, { cost: cost + 1 }, { power: CombatUnitPowerType.Rage },
      { destUnitId: actor }, { destUnitId: "" }, { destUnitId: "Creature-1" },
      { rank: 0 }, { spec: "256" }, { failed: null }, { roster: false }, { aura: 1714 },
    ]) expect(read({ ...shadow, ...change })("2061", at, start).state).toBe("unknown");
    const failed = [{
      tSeconds: (at - start) / 1000, unitGuid: actor, spellId: 1227280, reason: "Not yet recovered",
    }] as CastFailedEvent[];
    const check = read({ ...shadow, failed });
    expect(check("1227280", at, start, 7).state).toBe("unknown");
    expect(check("1227280", at + 1, start).state).toBe("unknown");
  }
  const normal = read();
  expect(normal("2061", at - 1, start).state).toBe("unknown");
  expect(normal("2061", at, start).refs).toEqual(expect.arrayContaining([
    "L6", "passive-talent:1250835", "DB2:SpellEffect/998680",
  ]));
  expect(normal("2061", at, start).state).toBe("supported");
  expect(normal.passiveChecksMs(press + 1)).toContain(at);
  expect(normal("2061", at, start + 1).state).toBe("unknown");
  expect(normal("2061", at, start, 5).state).toBe("unknown");
  for (const change of [
    { roster: false }, { cost: 6499 }, { node: 109021 }, { entry: 134858 }, { rank: 2 },
    { rating: 1117 }, { owner: "Player-other" }, { aura: 1714 }, { spec: "257" },
    { spell: "585" }, { failed: null },
  ]) expect(read(change)("2061", at, start).state, JSON.stringify(change)).toBe("unknown");
  const slow = (offset: number, lineIndex: number, event = LogEvent.SPELL_AURA_APPLIED) => ({
    srcUnitId: "Player-other", destUnitId: actor, spellId: "1714", auraType: "DEBUFF",
    timestamp: press + offset, logLine: { timestamp: press + offset, lineIndex, event },
  }) as unknown as ISpellEvent;
  const active = slow(-700, 3);
  for (const auraEvents of [[active], [slow(-50, 4)], [slow(100, 8)]])
    expect(read({ auraEvents })("2061", at, start).state).toBe("unknown");
  const removed = slow(-300, 4, LogEvent.SPELL_AURA_REMOVED);
  expect(read({ auraEvents: [active, removed] })("2061", at, start).state).toBe("supported");
  expect(normal.passiveChecksMs(at)).not.toContain(at);
  expect(normal.passiveChecksMs(press + 2000)).not.toContain(at);
  const refused = (ms: number) => read({ failed: [{
    tSeconds: (ms - start) / 1000, unitGuid: actor, spellId: 2061, reason: "Not yet recovered",
  }] as CastFailedEvent[] });
  expect(refused(at - 1)("2061", at, start).state).toBe("unknown");
  expect(refused(at)("2061", at, start).state).toBe("supported");
  expect(refused(at)("2061", at, start, 7).state).toBe("unknown");
  expect(refused(at + 1)("2061", at, start).state).toBe("supported");
});
