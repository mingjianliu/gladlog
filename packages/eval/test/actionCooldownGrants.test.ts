import { ensureAnalysisData } from "@gladlog/analysis";
import { buildActionCooldown } from "@gladlog/analysis/src/actionWindows/actionCooldown";
import { type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";

beforeAll(ensureAnalysisData);
const start = Date.UTC(2026, 11, 13);
const actor = "Player-1";

it.each([
  ["703", "392403", CombatUnitSpec.Rogue_Assassination, CombatUnitClass.Rogue, 90625, 112510],
  ["14914", "372617", CombatUnitSpec.Priest_Holy, CombatUnitClass.Priest, 82640, 103777],
  ["198793", "1223157", CombatUnitSpec.DemonHunter_Devourer, CombatUnitClass.DemonHunter, 108136, 133531],
  ["198793", "444929", CombatUnitSpec.DemonHunter_Havoc, CombatUnitClass.DemonHunter, 94911, 117508],
  ["466930", "378770", CombatUnitSpec.Hunter_Marksmanship, CombatUnitClass.Hunter, 109491, 135714],
  ["1833", "257506", CombatUnitSpec.Rogue_Subtlety, CombatUnitClass.Rogue, 90701, 112589],
] as const)("固定冷却直接核查 %s 的授权", (id, aura, spec, cls, id1, id2) => {
  const mark = (event: LogEvent, at: number, spell = aura as string) =>
    makeAuraEvent(event, spell, start + at, actor, actor, "BUFF");
  const gain = mark(LogEvent.SPELL_AURA_APPLIED, id === "466930" || aura === "444929" ? 5100 : 4900);
  const cast = makeSpellCastEvent(id, start + 5000, actor, "self", actor);
  const rows = id === "703" ? [mark(LogEvent.SPELL_AURA_APPLIED, 5000, "392401"),
    mark(LogEvent.SPELL_AURA_REMOVED, 5060)] : [];
  function read(active: boolean) {
    const unit = makeUnit(actor, {
      spec, class: cls, info: { talents: [{ id1, id2, count: 1 }], pvpTalents: [] },
      spellCastEvents: [cast], auraEvents: active ? [gain, ...rows] : rows,
    });
    const combat = { startTime: start, endTime: start + 60000, units: { [actor]: unit },
      rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
    return buildActionCooldown(combat, unit, () => start)(id, start + 7046, undefined, unit.spellCastEvents[0]);
  }
  expect(read(false)).toMatchObject({ state: "restricted", code: "fixed-recharge" });
  expect(read(true)).toMatchObject({ state: "unknown", code: "temporary-charge" });
});

it("替代键消耗共享池后仍检查死亡一击", () => {
  const cast = (id: string, ms: number) => makeSpellCastEvent(id, start + ms, actor, "self", actor);
  const events = [cast("466930", 1000), cast("53351", 4000)];
  function read(at: number) {
    const unit = makeUnit(actor, {
      spec: CombatUnitSpec.Hunter_Marksmanship, class: CombatUnitClass.Hunter,
      info: { talents: [{ id1: 109491, id2: 135714, count: 1 }, { id1: 110688, id2: 128715, count: 1 }] },
      spellCastEvents: events,
      auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "378770", start + at, actor, actor, "BUFF")],
    });
    const combat = { startTime: start, endTime: start + 60000, units: { [actor]: unit },
      rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
    return buildActionCooldown(combat, unit, () => start)("466930", start + 7000, undefined, unit.spellCastEvents[0]);
  }
  expect(read(7000)).toMatchObject({ state: "restricted", code: "fixed-recharge" });
  expect(read(5000)).toMatchObject({ state: "unknown", code: "temporary-charge" });
  expect(read(2000)).toMatchObject({ state: "unknown", code: "temporary-charge" });
});

function readShot(times: number[], off: number, query: number, clean = 0) {
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.Rogue_Subtlety, class: CombatUnitClass.Rogue,
    info: { talents: [{ id1: 90701, id2: 112589, count: 1 }] },
    spellCastEvents: times.map(t => makeSpellCastEvent("1833", start + t, actor, "self", actor)),
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "257506", start + 7000, actor, actor, "BUFF"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "257506", start + off, actor, actor, "BUFF"),
    ],
  });
  const combat = { startTime: start, endTime: start + 60000, units: { [actor]: unit },
    rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
  return buildActionCooldown(combat, unit, () => start + clean)("1833", start + query, undefined, unit.spellCastEvents.at(-1)).state;
}

it("移除稍早于输入或历史消耗，保留授权歧义", () => {
  expect(readShot([5000], 7989, 7999)).toBe("unknown");
  for (const at of [11000, 14000, 19000]) expect(readShot([8000], 7900, at)).toBe("unknown");
  expect(readShot([8000], 7899, 11000)).toBe("restricted");
});

it("免费施放不重置较早的付费时钟", () => {
  expect(readShot([5000, 8000], 8001, 10000)).toBe("restricted");
  expect(readShot([5000, 8000], 8001, 10000, 6000)).toBe("unknown");
  expect(readShot([5000, 8000], 8001, 16500)).toBe("unknown");
});

it("授权不消除独立短锁", () => {
  expect(readShot([8000], 10000, 8800)).toBe("restricted");
  expect(readShot([8000], 10000, 8900)).toBe("unknown");
});

it("死亡一击按返满上界仍耗尽两层", () => {
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.Hunter_Marksmanship, class: CombatUnitClass.Hunter,
    info: { talents: [{ id1: 109491, id2: 135714, count: 1 }, { id1: 110688, id2: 128715, count: 1 }] },
    spellCastEvents: [1000, 4000, 6000].map(t => makeSpellCastEvent("466930", start + t, actor, "self", actor)),
    auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "378770", start + 2000, actor, actor, "BUFF")],
  });
  const combat = { startTime: start, endTime: start + 60000, units: { [actor]: unit },
    rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
  expect(buildActionCooldown(combat, unit, () => start)("466930", start + 8000, undefined,
    unit.spellCastEvents.at(-1)).state).toBe("restricted");
});

it.each([
  ["703", "392401", CombatUnitSpec.Rogue_Assassination, CombatUnitClass.Rogue, 90625, 112510],
  ["703", "392403", CombatUnitSpec.Rogue_Assassination, CombatUnitClass.Rogue, 90625, 112510],
  ["198793", "1223157", CombatUnitSpec.DemonHunter_Devourer, CombatUnitClass.DemonHunter, 108136, 133531],
] as const)("提前移除 %s 的 %s 不能证明付费", (id, aura, spec, cls, id1, id2) => {
  function read(off: number, spend: number, at: number) {
    const unit = makeUnit(actor, {
      spec, class: cls, info: { talents: [{ id1, id2, count: 1 }] },
      spellCastEvents: [makeSpellCastEvent(id, start + spend, actor, "self", actor)],
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, aura, start + 4900, actor, actor, "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, aura, start + off, actor, actor, "BUFF"),
      ],
    });
    const combat = { startTime: start, endTime: start + 60000, units: { [actor]: unit },
      rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
    return buildActionCooldown(combat, unit, () => start)(id, start + at, undefined, unit.spellCastEvents[0]).state;
  }
  expect(read(4999, 5000, 7000)).toBe("unknown");
  expect(read(6999, 4000, 7000)).toBe("unknown");
  if (id === "198793") {
    expect(read(7000, 5000, 5649)).toBe("restricted");
    expect(read(7000, 5000, 5650)).toBe("unknown");
  }
});

it("两次可能免耗的偷袭均不能作为付费起点", () => {
  expect(readShot([8000, 9500], 9501, 11000)).toBe("unknown");
});

it("当前授权优先于更早的付费恢复", () => {
  expect(readShot([5000, 8000], 12000, 10000)).toBe("unknown");
});

function deathblowRead(gains: number[], query: number) {
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.Hunter_Marksmanship, class: CombatUnitClass.Hunter,
    info: { talents: [{ id1: 109491, id2: 135714, count: 1 }, { id1: 110688, id2: 128715, count: 1 }] },
    spellCastEvents: [1000, 4000, 6000].map(t => makeSpellCastEvent("466930", start + t, actor, "self", actor)),
    auraEvents: gains.map(t => makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "378770", start + t, actor, actor, "BUFF")),
  });
  const combat = { startTime: start, endTime: start + 60000, units: { [actor]: unit },
    rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
  return buildActionCooldown(combat, unit, () => start)("466930", start + query, undefined,
    unit.spellCastEvents.at(-1));
}

it("死亡一击返满上界保留显示余量", () => {
  expect(deathblowRead([2000], 11499).state).toBe("restricted");
  expect(deathblowRead([2000], 11500)).toMatchObject({ state: "unknown", code: "temporary-charge" });
});

it("死亡一击新获得同毫秒的消耗不扣层", () => {
  expect(deathblowRead([4000], 8000)).toMatchObject({ state: "unknown", code: "temporary-charge" });
});

it("死亡一击从末次新获得追溯", () => {
  expect(deathblowRead([2000, 5000], 8000)).toMatchObject({ state: "unknown", code: "temporary-charge" });
});
