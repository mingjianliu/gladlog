import { ensureAnalysisData } from "@gladlog/analysis";
import { buildActionCooldown } from "@gladlog/analysis/src/actionWindows/actionCooldown";
import { temporaryCharge } from "@gladlog/analysis/src/actionWindows/temporaryCharge";
import { type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { verifyActualPresses } from "../scripts/roundState/alternatives";

beforeAll(ensureAnalysisData);
const start = Date.UTC(2026, 11, 13);
const actor = "Player-1";
const cases = [
  ["703", "392401", CombatUnitSpec.Rogue_Assassination, CombatUnitClass.Rogue, 90625, 112510],
  ["14914", "372617", CombatUnitSpec.Priest_Holy, CombatUnitClass.Priest, 82640, 103777],
  ["198793", "1223157", CombatUnitSpec.DemonHunter_Devourer, CombatUnitClass.DemonHunter, 108136, 133531],
  ["466930", "378770", CombatUnitSpec.Hunter_Marksmanship, CombatUnitClass.Hunter, 109491, 135714],
  ["1833", "257506", CombatUnitSpec.Rogue_Subtlety, CombatUnitClass.Rogue, 90701, 112589],
] as const;

it.each(cases)("临时授权按行序核对 %s 的前次消费与当前机会", (id, aura, spec, cls, id1, id2) => {
  function check(gain: number, end?: number, source = actor) {
    const on = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, aura, start + gain, source, actor, "BUFF");
    const past = makeSpellCastEvent(id, start + 5000, actor, "self", actor);
    const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, aura, start + (end ?? 12000), source, actor, "BUFF");
    const u = makeUnit(actor, {
      spec, class: cls, info: { talents: [{ id1, id2, count: 1 }], pvpTalents: [] },
      spellCastEvents: [past], auraEvents: [on, off],
    });
    const combat = { startTime: start, endTime: start + 60000, units: { [actor]: u },
      rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
    const ms = start + 9000;
    const original = buildActionCooldown(combat, u, () => start)(id, ms, undefined, u.spellCastEvents[0]);
    if (original.code !== "fixed-recharge") return original.state;
    return temporaryCharge(u, id, u.spellCastEvents[0], ms)?.state ?? original.state;
  }
  expect(check(9000)).toBe("restricted");
  expect(check(3000, 4000)).toBe("restricted");
  expect(check(7000, undefined, "other")).toBe("restricted");
  if (id !== "466930") expect(check(4000, 5000)).toBe("unknown");
  expect(check(7000)).toBe(id === "703" ? "restricted" : "unknown");
});

it("黑蚀箭与替代键连续消耗后仍核查更早的死亡一击，完整空档后不继承", () => {
  const cast = (id: string, at: number) => makeSpellCastEvent(id, start + at, actor, "self", actor);
  const events = [cast("466930", 1000), cast("53351", 6000), cast("466930", 10000), cast("466930", 14000)];
  const on = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "378770", start + 3000, actor, actor, "BUFF");
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.Hunter_Marksmanship, class: CombatUnitClass.Hunter,
    info: { talents: [{ id1: 109491, id2: 135714, count: 1 }, { id1: 110688, id2: 128715, count: 1 }] },
    spellCastEvents: events, auraEvents: [on],
  });
  expect(temporaryCharge(unit, "466930", unit.spellCastEvents.at(-1), start + 15000)?.state).toBe("unknown");
  const late = cast("466930", 32000);
  unit.spellCastEvents.push(late as ISpellEvent);
  expect(temporaryCharge(unit, "466930", unit.spellCastEvents.at(-1), start + 33000)).toBeUndefined();
});

it("神圣之火只认本人罚后的新授予与明确剩余剂量，不用刷新延长", () => {
  const cast = (id: string, at: number) => makeSpellCastEvent(id, start + at, actor, "self", actor);
  const mark = (event: LogEvent, at: number) => makeAuraEvent(event, "372617", start + at, actor, actor, "BUFF");
  const grant = cast("88625", 3000);
  const gain = mark(LogEvent.SPELL_AURA_APPLIED, 3000);
  const first = cast("14914", 5000);
  const dose = mark(LogEvent.SPELL_AURA_REMOVED_DOSE, 5000);
  dose.amount = 1;
  const refresh = mark(LogEvent.SPELL_AURA_REFRESH, 5000);
  const second = cast("14914", 8000);
  const end = mark(LogEvent.SPELL_AURA_REMOVED, 8000);
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.Priest_Holy, class: CombatUnitClass.Priest,
    info: { talents: [{ id1: 82640, id2: 103777, count: 1 }] },
    spellCastEvents: [grant, first, second], auraEvents: [gain, dose, refresh, end],
  });
  const read = (ms: number, i = 1) => temporaryCharge(unit, "14914", unit.spellCastEvents[i], start + ms, start)?.state;
  expect(read(7999)).toBe("supported");
  expect(temporaryCharge(unit, "14914", unit.spellCastEvents[1], start + 7999, start + 3100)?.state)
    .toBe("unknown");
  expect(read(5000)).toBeUndefined();
  expect(read(5001)).toBe("unknown");
  expect(read(8000)).toBe("supported");
  const original = dose.logLine.lineIndex;
  dose.logLine.lineIndex = first.logLine.lineIndex;
  expect(read(7999)).toBe("unknown");
  dose.logLine.lineIndex = original;
  grant.srcUnitId = "other";
  expect(read(7999)).toBe("unknown");
  grant.srcUnitId = actor;
  expect(read(9000, 2)).toBe("unknown");
  dose.amount = 0;
  expect(read(7999)).toBe("unknown");
});

it.each(["1833", "471195"])("反查菜单外 %s 的错误否定会逐条报冲突", (id) => {
  const gain = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "257506", start + 3000, actor, actor, "BUFF");
  const first = makeSpellCastEvent(id, start + 5000, actor, "self", actor);
  const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "257506", start + 4989, actor, actor, "BUFF");
  const second = makeSpellCastEvent(id, start + 9000, actor, "self", actor);
  const unit = makeUnit(actor, {
    spec: id === "1833" ? CombatUnitSpec.Rogue_Subtlety : CombatUnitSpec.Paladin_Holy,
    class: id === "1833" ? CombatUnitClass.Rogue : CombatUnitClass.Paladin,
    info: { talents: id === "1833" ? [{ id1: 90701, id2: 112589, count: 1 }] : [], pvpTalents: [] },
    spellCastEvents: [first, second], auraEvents: id === "1833" ? [gain, off] : [],
  });
  const combat = { startTime: start, endTime: start + 60000, units: { [actor]: unit },
    rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
  const clock = () => start;
  const cooldown = buildActionCooldown(combat, unit, clock);
  const forced = Object.assign((...args: Parameters<typeof cooldown>) => {
    const answer = cooldown(...args);
    return args[3] ? { ...answer, state: "restricted" as const } : answer;
  }, cooldown);
  const { conflicts } = verifyActualPresses(combat, new Map([[actor, {
    unit, presses: unit.spellCastEvents, cooldown: forced, clock,
  }]]), new Set());
  expect(conflicts).toMatchObject([{ spell: id, ms: start + 8999 }]);
  if (id === "1833") expect(conflicts[0]?.context).toBe("temporary-charge");
});

it("追溯潜行期强化锁喉，重复施加不叠层，同毫秒按行截断", () => {
  const mark = (event: LogEvent, ms: number, aura = "392403") =>
    makeAuraEvent(event, aura, start + ms, actor, actor, "BUFF");
  const gain = mark(LogEvent.SPELL_AURA_APPLIED, 4900);
  const repeat = mark(LogEvent.SPELL_AURA_APPLIED, 5000);
  const first = makeSpellCastEvent("703", start + 5000, actor, "self", actor);
  const exit = mark(LogEvent.SPELL_AURA_APPLIED, 5000, "392401");
  const off = mark(LogEvent.SPELL_AURA_REMOVED, 5015);
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.Rogue_Assassination, class: CombatUnitClass.Rogue,
    info: { talents: [{ id1: 90625, id2: 112510, count: 1 }] },
    spellCastEvents: [first], auraEvents: [gain, repeat, exit, off],
  });
  const read = () => temporaryCharge(unit, "703", unit.spellCastEvents[0], start + 7046);
  expect(read()).toMatchObject({ state: "unknown", refs: [actor + "@" + (start + 5000) + "/392403", "L" + repeat.logLine.lineIndex] });
  unit.auraEvents = unit.auraEvents.slice(2);
  expect(read()).toBeUndefined();
  unit.auraEvents.unshift(gain as typeof unit.auraEvents[number]);
  off.timestamp = off.logLine.timestamp = start + 4999;
  expect(read()?.state).toBe("unknown");
  off.timestamp = off.logLine.timestamp = start + 4899;
  unit.auraEvents = unit.auraEvents.filter(a => a !== gain);
  expect(read()).toBeUndefined();
});

it("浩劫复仇回避为本人规避行动保留移除延迟", () => {
  const first = makeSpellCastEvent("198793", start + 5000, actor, "self", actor);
  const gain = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "444929", start + 5000, actor, actor, "BUFF");
  const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "444929", start + 6144, actor, actor, "BUFF");
  function read(ms: number, selected = true, removed = true) {
    const unit = makeUnit(actor, {
      spec: CombatUnitSpec.DemonHunter_Havoc, class: CombatUnitClass.DemonHunter,
      info: { talents: selected ? [{ id1: 94911, id2: 117508, count: 1 }] : [] },
      spellCastEvents: [first], auraEvents: removed ? [gain, off] : [gain],
    });
    return temporaryCharge(unit, "198793", unit.spellCastEvents[0], start + ms);
  }
  expect(read(6143)?.state).toBe("unknown");
  expect(read(6144)?.state).toBe("unknown");
  expect(read(6244)?.state).toBe("unknown");
  expect(read(6245)).toBeUndefined();
  expect(read(6143, false)).toBeUndefined();
  expect(read(8016, true, false)?.state).toBe("unknown");
  expect(read(8017, true, false)).toBeUndefined();
  gain.srcUnitId = "other";
  expect(read(6143)).toBeUndefined();
});

it.each([
  [160058, 166258, 173534],
  [160983, 169923, 176282],
  [67995, 69404, 75753],
])("虚空步移除前仍保留授权，前次消耗 %i", (spent, gained, query) => {
  const mark = (event: LogEvent, at: number) =>
    makeAuraEvent(event, "1223157", start + at, actor, actor, "BUFF");
  const cast = (at: number) => makeSpellCastEvent("198793", start + at, actor, "self", actor);
  const chained = spent === 67995;
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.DemonHunter_Devourer, class: CombatUnitClass.DemonHunter,
    info: { talents: [{ id1: 108136, id2: 133531, count: 1 }] },
    spellCastEvents: chained ? [cast(65346), cast(spent)] : [cast(spent)],
    auraEvents: [
      ...(chained ? [mark(LogEvent.SPELL_AURA_APPLIED, 67804), mark(LogEvent.SPELL_AURA_REMOVED, 68011)] : []),
      mark(LogEvent.SPELL_AURA_APPLIED, gained),
    ],
  });
  const read = (at: number) =>
    temporaryCharge(unit, "198793", unit.spellCastEvents.at(-1), start + at, start)?.state;
  for (const at of [query, gained + 5999, gained + 6000, gained + 6001, gained + 7277]) {
    expect(read(at)).toBe("unknown");
  }
  expect(read(gained + 7278)).toBe(chained ? "restricted" : undefined);
  unit.auraEvents.push(mark(LogEvent.SPELL_AURA_REMOVED, query + 1) as typeof unit.auraEvents[number]);
  expect(read(query + 1)).toBe("unknown");
  const combat = { startTime: start, endTime: start + 200000, units: { [actor]: unit },
    rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
  const clock = () => start;
  const cooldown = buildActionCooldown(combat, unit, clock);
  const forced = Object.assign((...args: Parameters<typeof cooldown>) => ({
    ...cooldown(...args), state: "restricted" as const,
  }), cooldown);
  const presses = [...unit.spellCastEvents, cast(query + 1) as ISpellEvent];
  const { conflicts } = verifyActualPresses(combat, new Map([[actor, {
    unit, presses, cooldown: forced, clock,
  }]]), new Set());
  expect(conflicts.at(-1)).toMatchObject({ ms: start + query, context: "temporary-charge" });
  expect(read(query + 102)).toBe(chained ? "restricted" : undefined);
});

it.each([
  cases[0],
  cases[1],
])("免耗只在实测延迟上界内保留歧义 %s", (id, aura, spec, cls, id1, id2) => {
  const read = (age: number) => {
    const gain = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, aura, start + 1000, actor, actor, "BUFF");
    const past = makeSpellCastEvent(id, start + 1000 + age, actor, "self", actor);
    const unit = makeUnit(actor, {
      spec, class: cls, info: { talents: [{ id1, id2, count: 1 }] },
      spellCastEvents: [past], auraEvents: [gain],
    });
    return temporaryCharge(unit, id, unit.spellCastEvents[0], past.timestamp + 2000);
  };
  const limit = id === "703" ? 6247 : 30545;
  expect(read(limit)?.state).toBe("unknown");
  expect(read(limit + 1)).toBeUndefined();
});
