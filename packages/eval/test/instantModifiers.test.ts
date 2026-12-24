import { ensureAnalysisData } from "@gladlog/analysis";
import procs from "@gladlog/analysis/src/actionWindows/instantProcs.json";
import { type AtomicArenaCombat, CombatUnitPowerType, type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildActionTiming } from "../scripts/roundState/actionTiming";
import { nextUseFixture, shamanSwift } from "./shamanSwiftFixture";

const start = Date.UTC(2026, 11, 10), who = "Player-1";
beforeAll(async () => { await ensureAnalysisData(); }, 60000);
const gain = (aura = "114255", t = 2000, line = 10, source = who, event = LogEvent.SPELL_AURA_APPLIED) => {
  const a = makeAuraEvent(event, aura, start + t, source, who, "BUFF");
  a.logLine.lineIndex = line;
  return a;
};
const press = (id: string, t = 2200) => makeSpellCastEvent(id, start+t, "Player-2", "recipient", who);
function fixture(spec = "256", auras = [gain()], casts: ReturnType<typeof press>[] = [], since: number | null = start, actionIn: ReturnType<typeof press>[] = []) {
  const unit = makeUnit(who, {
    spec: spec as CombatUnitSpec, auraEvents: auras, spellCastEvents: casts, actionIn,
  });
  const combat = { startTime: start, endTime: start+60000, units: { [who]: unit } } as unknown as AtomicArenaCombat;
  return buildActionTiming(combat, unit, () => since);
}
it("每个瞬发补充关系均要求本专精、实得增益和独立的版本证据", () => {
  expect(procs.sources.length).toBeGreaterThan(0);
  for (const source of procs.sources) {
    for (const b of source.buttons) for (const spec of b.specs) {
      const auraOnly = fixture(spec, [gain(source.aura)]);
      const nextUse = source.nextUse !== undefined;
      // Unlimited-duration grants require their own observed activation.
      // Test loss by actual consumption instead of treating -1 as an expiry.
      const q = nextUse ? shamanSwift([
        [2000, "SPELL_AURA_APPLIED", source.aura],
        [2001, "SPELL_CAST_SUCCESS", source.aura],
        [2500, "SPELL_CAST_SUCCESS", b.spell],
      ], { spec }) : auraOnly;
      const result = q(b.spell, start+2400, start+2700);
      expect(result, source.aura + "/" + b.spell + "/" + spec).toMatchObject({
        code: "witnessed-instant-proc", earliestFinishMs: start+2400, latestFinishMs: start+2400,
      });
      const effect = "DB2:SpellEffect/"+b.effect;
      expect(result.refs).toEqual(expect.arrayContaining([nextUse ? "L2" : "L10", effect]));
      if (nextUse) {
        expect(source.ms).toBe(-1);
        expect(result.refs).toEqual(expect.arrayContaining(["L3", "roster-relative-line:2"]));
        expect(auraOnly(b.spell, start+2400, start+2700).refs).not.toContain(effect);
        expect(q(b.spell, start+2500, start+2700).refs).not.toContain(effect);
      } else {
        expect(source.ms).toBeGreaterThan(0);
        expect(q(b.spell, start+2000+source.ms, start+55000).refs).not.toContain(effect);
      }
    }
  }
});
it("圣光涌动不追溯读条，等重报批闭合后始可独立重采", () => {
  const q = fixture();
  expect(q("2061", start+1999, start+2600).code).not.toBe("witnessed-instant-proc");
  expect(q("2061", start+2005, start+2600).code).not.toBe("witnessed-instant-proc");
  expect(q("2061", start+2006, start+2600).code).toBe("witnessed-instant-proc");
  expect(q.procTimes("2061", start, start+2200)).toEqual([start+2006]);
  expect(q.hasPriorOpening("2061", start+2005)).toBe(false);
  expect(q.hasPriorOpening("2061", start+2006)).toBe(true);
  expect(q("194509", start+2400, start+2600).code).not.toBe("witnessed-instant-proc");
});
it("拒绝错源、另一专精、重述、失去连续性、孤立刷新、消耗和末端移除", () => {
  const cluster = Array.from({length:5}, (_,i) => gain(String(80000+i),2005,11+i));
  for (const q of [
    fixture("256", [gain("114255", 2000, 10, "Player-2")]),
    fixture("65"), fixture("256", [gain(), ...cluster]),
    fixture("256", [gain()], [], null), fixture("256", [gain()], [], start+2100),
    fixture("256", [gain("114255",2000,10,who,LogEvent.SPELL_AURA_REFRESH)]),
    fixture("256", [gain()], [press("186263")]),
    fixture("256", [gain(),gain("114255",2399,12,who,LogEvent.SPELL_AURA_REMOVED)]),
  ]) expect(q("2061", start+2400, start+2600).code).not.toBe("witnessed-instant-proc");
});

it("补充瞬发在可见重报或驱散后失效，未来移除不能改写历史", () => {
  const cluster = Array.from({length:6}, (_,i) => gain(String(80000+i),2200,11+i));
  const q = fixture("256", [gain(), ...cluster]);
  expect(q("2061", start+2150, start+2500).code).toBe("witnessed-instant-proc");
  expect(q("2061", start+2400, start+2500).code).not.toBe("witnessed-instant-proc");
  for (const event of [LogEvent.SPELL_STOLEN, LogEvent.SPELL_DISPEL]) {
    const dispel = makeSpellCastEvent("30449", start+2250, who, "recipient", "foreign");
    dispel.extraSpellId = "114255";
    dispel.logLine.event = event;
    const read = fixture("256", [gain()], [], start, [dispel]);
    expect(read("2061", start+2249, start+2500).code).toBe("witnessed-instant-proc");
    expect(read("2061", start+2251, start+2500).code).not.toBe("witnessed-instant-proc");
  }
});
it("吸魂虽为引导仍会消耗夜幕，不留给下一次暗影箭", () => {
  const q = fixture("265", [gain("264571")], [press("198590")]);
  expect(q("686", start+2100, start+2700).code).toBe("witnessed-instant-proc");
  expect(q("686", start+2300, start+2700).code).not.toBe("witnessed-instant-proc");
});
it("枭兽狂怒的 PvP 条件消费者不能获得星火的零读条", () => {
  for (const spell of ["33786","339"]) {
    const q = fixture("102", [gain("157228")], [press(spell)]);
    expect(q("194153", start+2100, start+2700).code).toBe("witnessed-instant-proc");
    expect(q(spell, start+2100, start+2700).code).not.toBe("witnessed-instant-proc");
    expect(q("194153", start+2300, start+2700).code).not.toBe("witnessed-instant-proc");
  }
});

function surgeHistory() {
  const second = gain("114255", 3000, 11, who, LogEvent.SPELL_AURA_APPLIED_DOSE);
  second.amount = 2;
  const spent = gain("114255", 4001, 15, who, LogEvent.SPELL_AURA_REMOVED_DOSE);
  spent.amount = 1;
  const refresh = gain("114255", 4001, 16, who, LogEvent.SPELL_AURA_REFRESH);
  const cast = press("1262763", 4000);
  cast.logLine.lineIndex = 14;
  cast.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 5075 }];
  const bar = press("1262763", 4000);
  bar.logLine.event = LogEvent.SPELL_CAST_START;
  bar.logLine.lineIndex = 13;
  return { auras: [gain(), second, spent, refresh], casts: [cast], starts: [bar] };
}
function readSurge({ auras, casts, starts } = surgeHistory()) {
  const unit = makeUnit(who, {
    spec: "257" as CombatUnitSpec, auraEvents: auras, spellCastEvents: casts, castStartEvents: starts,
  });
  const combat = { startTime: start, endTime: start+60000, units: { [who]: unit } } as unknown as AtomicArenaCombat;
  return buildActionTiming(combat, unit, () => start);
}
it("圣光涌动两层及快速交付后的一层均可支持新起手，刷新不延长证明", () => {
  const read = readSurge();
  const at = (t: number) => read("2061", start+t, start+25000);
  expect(at(3005).code).not.toBe("witnessed-instant-proc");
  expect(at(3006).refs).toEqual(expect.arrayContaining(["L10", "L11", "DB2:SpellEffect/127455"]));
  expect(at(4000).code).not.toBe("witnessed-instant-proc");
  expect(at(4006).code).not.toBe("witnessed-instant-proc");
  expect(at(4007)).toMatchObject({ code: "witnessed-instant-proc", latestFinishMs: start+4007 });
  expect(at(4007).refs).toEqual(expect.arrayContaining(["L10", "L11", "L13", "L14", "L15", "L16"]));
  expect(read.procTimes("2061", start, start+5000)).toEqual([start+2006, start+3006, start+4007]);
  expect(at(22000).code).not.toBe("witnessed-instant-proc");
});
it("光涌层数不完整、实按错序、再消费、同毫秒抢占、重报都不能证明余层", () => {
  for (const alter of [
    ({auras}) => auras.shift(),
    ({auras}) => { auras[1].amount = 1; },
    ({auras}) => { auras[2].amount = 2; },
    ({auras}) => { auras[2].srcUnitId = "other"; },
    ({casts}) => casts.pop(),
    ({casts}) => { casts[0].powerCosts[0].cost = 0; },
    ({casts}) => { casts[0].powerCosts = []; },
    ({casts}) => { casts[0].logLine.lineIndex = 16; },
    ({casts}) => casts.push(press("2061", 5000)),
    ({casts}) => casts.push(press("2061", 3000)),
    ({starts}) => { starts[0].spellId = "2061"; },
    ({starts}) => { starts[0].timestamp = starts[0].logLine.timestamp = start+3500; },
    ({auras}) => auras.push(gain("114255", 5000, 20, who, LogEvent.SPELL_AURA_REMOVED)),
    ({auras}) => auras.push(...Array.from({length:6}, (_,i) => gain(String(80000+i),4500,20+i))),
  ] as ((history: ReturnType<typeof surgeHistory>) => void)[]) {
    const history = surgeHistory();
    alter(history);
    expect(readSurge(history)("2061", start+5000, start+6500).code).not.toBe("witnessed-instant-proc");
  }
});

it("自然迅捷仅在本人激活且未消耗时延续愈合瞬发，法力与旧读条独立", () => {
  const options = { spec: "105", talents: "[(82050,103101,1)]", auraId: "132158" };
  const opened: [number,string,string?][] = [[2000, "SPELL_AURA_APPLIED"], [2001, "SPELL_CAST_SUCCESS"]];
  const effect = "DB2:SpellEffect/170811";
  const live = nextUseFixture([...opened, [18000, "SPELL_CAST_SUCCESS", "8936"]], options);
  expect(live("8936", start+2005, start+2006).refs).not.toContain(effect);
  expect(live.procTimes("8936", start, start+2500)).toContain(start+2006);
  expect(live("8936", start+17999, start+18000)).toMatchObject({
    code: "witnessed-instant-proc", latestFinishMs: start+17999,
    refs: expect.arrayContaining([effect, "L2", "L3", "roster-relative-line:2"]),
  });
  expect(live("8936", start+18000, start+18001).refs).not.toContain(effect);
  expect(live("33786", start+2500, start+2501).refs).not.toContain(effect);
  const ambiguous: typeof opened[] = [
    [opened[0]!], [...opened, [2003, "SPELL_CAST_SUCCESS"]],
    [[1998, "SPELL_CAST_START", "8936"], ...opened],
    [...opened, [2400, "SPELL_CAST_START", "33786"]],
    [...opened, [2400, "SPELL_CAST_SUCCESS", "339"]],
    [...opened, [2400, "SPELL_CAST_SUCCESS", "1264664"]],
    [...opened, [2400, "SPELL_DISPEL"]], [...opened, [2400, "UNIT_DIED"]],
    [...opened, [2400, "SPELL_AURA_REFRESH"]], [...opened, [2500, "SPELL_AURA_REMOVED"]],
    [...opened, [2500, "SPELL_CAST_FAILED", "8936"]],
    [...opened, [2200, "PLAYER_REGEN_ENABLED"]],
  ];
  for (const rows of ambiguous)
    expect(nextUseFixture(rows, options)("8936", start+2500, start+2501).refs, JSON.stringify(rows)).not.toContain(effect);
  for (const change of [{ talents: "[]" }, { spec: "103" }, { clock: () => start+2001 }])
    expect(nextUseFixture(opened, { ...options, ...change })("8936", start+2500, start+2501).refs).not.toContain(effect);
});
